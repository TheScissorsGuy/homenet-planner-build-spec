import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  EffectiveAccess,
  Faceplate,
  LintReport,
  SubnetDetail,
  SubnetSummary,
  VlanSummary,
} from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo, seedMinimal } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('network API on demo data', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const vlan = (vid: number) => db.select().from(s.vlans).where(eq(s.vlans.vid, vid)).get()!;
  const subnet = (cidr: string) => db.select().from(s.subnets).where(eq(s.subnets.cidr, cidr)).get()!;
  const port = (device: string, name: string) =>
    db
      .select()
      .from(s.interfaces)
      .where(and(eq(s.interfaces.deviceId, dev(device).id), eq(s.interfaces.name, name)))
      .get()!;
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  describe('VLANs', () => {
    it('summarizes usage', async () => {
      const list = (await call('GET', `/vlans/summary?siteId=${siteId}`)).json<VlanSummary[]>();
      expect(list.map((v) => v.vid)).toEqual([10, 20, 30, 40, 41, 50, 60, 70, 80]);
      const servers = list.find((v) => v.vid === 30)!;
      expect(servers).toMatchObject({ role: 'servers', subnets: ['10.0.30.0/24', 'fd42:4e:7a00:30::/64'] });
      expect(servers.accessPorts).toBe(3); // core ether3/4 + sw-poe port1
      expect(servers.devices).toBeGreaterThanOrEqual(3);
    });

    it('rejects a duplicate VID and out-of-range IDs', async () => {
      expect((await call('POST', '/vlans', { siteId, vid: 20, name: 'Again' })).statusCode).toBe(409);
      const bad = await call('POST', '/vlans', { siteId, vid: 4095, name: 'Nope' });
      expect(bad.statusCode).toBe(400);
      expect(JSON.stringify(bad.json())).toContain('VLAN IDs run 1–4094');
    });

    it('deleting a VLAN detaches it from ports and subnets, audited', async () => {
      const v = (await call('POST', '/vlans', { siteId, vid: 99, name: 'Lab' })).json<{ id: string }>();
      await call('PATCH', `/interfaces/${port('sw-poe', 'port16').id}`, {
        mode: 'access',
        nativeVlanId: v.id,
      });
      const del = await call('DELETE', `/vlans/${v.id}`);
      expect(del.statusCode).toBe(204);
      expect(port('sw-poe', 'port16').nativeVlanId).toBeNull();
      const audit = db
        .select()
        .from(s.auditEvents)
        .where(eq(s.auditEvents.entityId, port('sw-poe', 'port16').id))
        .all();
      expect(audit.at(-1)!.changedKeys).toContain('nativeVlanId');
    });

    it('applies the starter template once, with its policy', async () => {
      const db2 = memDb();
      seedMinimal(db2);
      const { app: app2 } = await testApp({ authDisabled: true }, db2);
      try {
        const site2 = db2.select().from(s.sites).get()!.id;
        const first = await app2.inject({
          method: 'POST',
          url: '/api/v1/vlans/template',
          payload: { siteId: site2 },
        });
        expect(first.json()).toEqual({ createdVlans: 8, createdCells: 17 });
        const again = await app2.inject({
          method: 'POST',
          url: '/api/v1/vlans/template',
          payload: { siteId: site2 },
        });
        expect(again.json()).toEqual({ createdVlans: 0, createdCells: 0 });
      } finally {
        await app2.close();
      }
    });
  });

  describe('IPAM', () => {
    it('lists subnets with utilization and next free address', async () => {
      const list = (await call('GET', `/subnets/summary?siteId=${siteId}`)).json<SubnetSummary[]>();
      const trusted = list.find((x) => x.cidr === '10.0.20.0/24')!;
      expect(trusted).toMatchObject({ usable: '254', assigned: 2, pooled: '145', nextFree: '10.0.20.2' });
      expect(trusted.utilization).toBeCloseTo((3 + 145) / 254, 3); // gateway + 2 statics + pool
      expect(list.find((x) => x.family === 6)).toMatchObject({
        usable: (2n ** 64n).toString(),
        utilization: null,
      });
    });

    it('validates subnets', async () => {
      const overlap = await call('POST', '/subnets', { siteId, cidr: '10.0.20.128/25' });
      expect(overlap.statusCode).toBe(409);
      expect(overlap.json().error.message).toBe('10.0.20.128/25 overlaps 10.0.20.0/24');
      const hostBits = await call('POST', '/subnets', { siteId, cidr: '10.9.0.5/24' });
      expect(hostBits.statusCode).toBe(400);
      expect(JSON.stringify(hostBits.json())).toContain('did you mean 10.9.0.0/24');
      const gw = await call('POST', '/subnets', { siteId, cidr: '10.9.0.0/24', gateway: '10.9.1.1' });
      expect(gw.json().error.message).toBe('Gateway 10.9.1.1 is outside 10.9.0.0/24');
    });

    it('assigns IPs: derives the subnet, blocks duplicates and reserved addresses', async () => {
      const created = await call('POST', '/ips', {
        siteId,
        address: '10.0.30.77',
        deviceId: dev('nas-01').id,
      });
      expect(created.statusCode).toBe(201);
      expect(created.json().subnetId).toBe(subnet('10.0.30.0/24').id);
      const dup = await call('POST', '/ips', { siteId, address: '10.0.30.53', deviceId: dev('nas-01').id });
      expect(dup.statusCode).toBe(409);
      expect(dup.json().error.message).toBe('10.0.30.53 is already assigned to pihole');
      const bcast = await call('POST', '/ips', { siteId, address: '10.0.30.255' });
      expect(bcast.json().error.message).toBe(
        '10.0.30.255 is the network or broadcast address of 10.0.30.0/24',
      );
      const v6 = await call('POST', '/ips', {
        siteId,
        address: 'FD42:4E:7A00:30:0::20',
        deviceId: dev('nas-01').id,
      });
      expect(v6.json()).toMatchObject({
        address: 'fd42:4e:7a00:30::20',
        subnetId: subnet('fd42:4e:7a00:30::/64').id,
      });
      const wrongPort = await call('POST', '/ips', {
        siteId,
        address: '10.0.30.78',
        deviceId: dev('nas-01').id,
        interfaceId: port('pihole', 'eth0').id,
      });
      expect(wrongPort.json().error.message).toBe('That port belongs to a different device');
    });

    it('re-derives the subnet when an address moves', async () => {
      const ip = (await call('POST', '/ips', { siteId, address: '10.0.30.79' })).json<{ id: string }>();
      const moved = await call('PATCH', `/ips/${ip.id}`, { address: '10.0.40.79' });
      expect(moved.json().subnetId).toBe(subnet('10.0.40.0/24').id);
    });

    it('finds the next free address around pools and from a starting point', async () => {
      const id = subnet('10.0.20.0/24').id;
      expect((await call('GET', `/subnets/${id}/next-free`)).json()).toEqual({ address: '10.0.20.2' });
      expect((await call('GET', `/subnets/${id}/next-free?from=10.0.20.55`)).json()).toEqual({
        address: '10.0.20.200',
      });
      expect((await call('GET', `/subnets/${id}/next-free?from=10.0.20.55&avoidPools=false`)).json()).toEqual(
        {
          address: '10.0.20.55',
        },
      );
    });

    it('checks DHCP pools', async () => {
      const id = subnet('10.0.20.0/24').id;
      const overlap = await call('POST', '/dhcp-ranges', {
        subnetId: id,
        start: '10.0.20.190',
        end: '10.0.20.210',
      });
      expect(overlap.json().error.message).toBe('Overlaps the pool 10.0.20.55–10.0.20.199');
      const backwards = await call('POST', '/dhcp-ranges', {
        subnetId: id,
        start: '10.0.20.240',
        end: '10.0.20.230',
      });
      expect(backwards.json().error.message).toBe('The pool starts after it ends');
    });

    it('returns subnet detail with joined names', async () => {
      const d = (await call('GET', `/subnets/${subnet('10.0.30.0/24').id}/detail`)).json<SubnetDetail>();
      expect(d.vlan!.vid).toBe(30);
      expect(d.ips.find((x) => x.address === '10.0.30.53')).toMatchObject({
        deviceName: 'pihole',
        interfaceName: 'eth0',
      });
      expect(d.ips.map((x) => x.address)).toEqual(
        [...d.ips.map((x) => x.address)].sort((a, b) => Number(a.split('.')[3]) - Number(b.split('.')[3])),
      );
    });

    it('checks an address as you type', async () => {
      const r = (await call('GET', `/ips/check?siteId=${siteId}&address=10.0.20.60`)).json();
      expect(r).toMatchObject({
        valid: true,
        subnet: '10.0.20.0/24',
        inPool: true,
        takenBy: { deviceName: 'office-printer' },
      });
      expect((await call('GET', `/ips/check?siteId=${siteId}&address=nope`)).json()).toEqual({
        valid: false,
      });
    });

    it('reports IPv6 readiness', async () => {
      const r = (await call('GET', `/ipv6-readiness?siteId=${siteId}`)).json();
      const servers = r.vlans.find((v: { vid: number }) => v.vid === 30);
      expect(servers.ready).toBe(true);
      expect(r.vlans.find((v: { vid: number }) => v.vid === 20).ready).toBe(false);
      expect(r.devices.find((d: { name: string }) => d.name === 'pve-01')).toMatchObject({ ready: true });
    });
  });

  describe('ports', () => {
    it('builds a faceplate traced through panels, with PoE load', async () => {
      const f = (await call('GET', `/devices/${dev('sw-poe').id}/faceplate`)).json<Faceplate>();
      const p9 = f.ports.find((p) => p.name === 'port9')!;
      expect(p9).toMatchObject({
        linkState: 'installed',
        via: ['pp-01 01', 'wp-office A'],
        peer: { deviceName: 'office-desktop' },
      });
      expect(f.ports.find((p) => p.name === 'port16')!.linkState).toBe('none');
      expect(f.poeBudgetW).toBe(150);
      expect(f.poeUsedW).toBeGreaterThan(20);
    });

    it('bulk-sets VLANs and normalizes access ports', async () => {
      const ids = [port('sw-poe', 'port3').id, port('sw-poe', 'port4').id];
      const res = await call('POST', '/interfaces/vlan-bulk', {
        interfaceIds: ids,
        config: { mode: 'access', nativeVlanId: vlan(60).id, taggedVlanIds: [vlan(20).id] },
      });
      expect(res.statusCode).toBe(200);
      expect(port('sw-poe', 'port3')).toMatchObject({
        mode: 'access',
        nativeVlanId: vlan(60).id,
        taggedVlanIds: [],
      });
      const bad = await call('POST', '/interfaces/vlan-bulk', {
        interfaceIds: ids,
        config: { nativeVlanId: 'nope' },
      });
      expect(bad.json().error.message).toBe('Unknown VLAN for this site: nope');
    });
  });

  describe('policy and access', () => {
    it('sets and clears matrix cells', async () => {
      const body = { siteId, srcVlanId: vlan(60).id, dstVlanId: vlan(30).id };
      const set = await call('PUT', '/policy/cells', { ...body, action: 'limited', ports: ['53/udp'] });
      expect(set.json()).toMatchObject({ action: 'limited', ports: ['53/udp'] });
      const portsOnAllow = await call('PUT', '/policy/cells', {
        ...body,
        action: 'allow',
        ports: ['53/udp'],
      });
      expect(portsOnAllow.statusCode).toBe(400);
      expect((await call('PUT', '/policy/cells', { ...body, action: null })).json()).toBeNull();
      const m = (await call('GET', `/policy?siteId=${siteId}`)).json();
      expect(
        m.cells.some(
          (c: { srcVlanId: string; dstVlanId: string }) =>
            c.srcVlanId === body.srcVlanId && c.dstVlanId === body.dstVlanId,
        ),
      ).toBe(false);
    });

    it('validates and applies access overrides', async () => {
      const id = dev('office-desktop').id;
      const noSched = await call('PUT', `/devices/${id}/access`, { internet: 'scheduled' });
      expect(noSched.json().error.message).toBe('Pick a schedule for scheduled internet access');
      const acc = (
        await call('PUT', `/devices/${id}/access`, { internet: 'deny', remoteAccess: 'vpn' })
      ).json<EffectiveAccess>();
      expect(acc.internet).toMatchObject({ action: 'deny', source: 'override' });
      expect(acc.overrides.remoteAccess).toBe('vpn');
      expect(acc.outbound.find((r) => r.peer.label === 'VLAN 10 Management')).toMatchObject({
        action: 'allow',
        source: 'exception',
      });
    });

    it('validates exception targets', async () => {
      const base = { siteId, deviceId: dev('pihole').id, direction: 'outbound' };
      expect(
        (
          await call('POST', '/policy-exceptions', { ...base, targetType: 'cidr', target: 'dns.google' })
        ).json().error.message,
      ).toMatch(/CIDR/);
      expect(
        (await call('POST', '/policy-exceptions', { ...base, targetType: 'vlan', target: 'nope' }))
          .statusCode,
      ).toBe(404);
      // A bare address is read as a /32.
      const ok = await call('POST', '/policy-exceptions', {
        ...base,
        targetType: 'cidr',
        target: '1.1.1.1',
        ports: ['853/tcp'],
      });
      expect(ok.statusCode).toBe(201);
      expect(ok.json().target).toBe('1.1.1.1/32');
      const acc = (await call('GET', `/devices/${dev('pihole').id}/access`)).json<EffectiveAccess>();
      expect(acc.outbound.find((r) => r.peer.id === '1.1.1.1/32')).toMatchObject({
        action: 'limited',
        ports: ['853/tcp'],
      });
    });

    it('lists access profiles for every active, non-passive device', async () => {
      const list = (await call('GET', `/access?siteId=${siteId}`)).json<EffectiveAccess[]>();
      expect(list.some((a) => a.deviceName === 'pp-01')).toBe(false);
      expect(list.some((a) => a.deviceName === 'old-router')).toBe(false);
      expect(list.find((a) => a.deviceName === 'living-tv')!.internet.scheduleName).toBe('School nights');
    });

    it('deleting a schedule falls devices back to their VLAN setting', async () => {
      const sched = db.select().from(s.schedules).get()!;
      expect((await call('DELETE', `/schedules/${sched.id}`)).statusCode).toBe(204);
      const acc = (await call('GET', `/devices/${dev('living-tv').id}/access`)).json<EffectiveAccess>();
      expect(acc.internet).toMatchObject({ action: 'allow', source: 'vlan' });
    });
  });

  describe('lint', () => {
    it('reports, re-runs after a fix, and supports suppression', async () => {
      const r = (await call('GET', `/lint?siteId=${siteId}`)).json<LintReport>();
      const trunk = r.findings.find((f) => f.ruleId === 'trunk.mismatch')!;
      expect(trunk).toBeTruthy();

      const pool = r.findings.find((f) => f.ruleId === 'ip.static-in-pool')!;
      const sup = await call('POST', '/lint/suppress', {
        siteId,
        key: pool.key,
        reason: 'Printer reservation is intended',
      });
      expect(sup.json().suppressed).toBe(1);
      const after = (await call('GET', `/lint?siteId=${siteId}`)).json<LintReport>();
      expect(after.findings.some((f) => f.key === pool.key)).toBe(false);
      const all = (await call('GET', `/lint?siteId=${siteId}&includeSuppressed=true`)).json<LintReport>();
      expect(all.findings.find((f) => f.key === pool.key)!.suppressed).toBe(true);
      await call('DELETE', `/lint/suppress?siteId=${siteId}&key=${encodeURIComponent(pool.key)}`);

      const ap = port('ap-upstairs', 'eth0');
      await call('PATCH', `/interfaces/${ap.id}`, { taggedVlanIds: [...ap.taggedVlanIds, vlan(60).id] });
      const fixed = (await call('GET', `/lint?siteId=${siteId}`)).json<LintReport>();
      expect(fixed.findings.some((f) => f.ruleId === 'trunk.mismatch')).toBe(false);
      expect(fixed.findings.some((f) => f.key === pool.key)).toBe(true);
    });

    it('404s for an unknown site', async () => {
      expect((await call('GET', '/lint?siteId=nope')).statusCode).toBe(404);
    });
  });
});
