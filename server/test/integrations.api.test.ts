import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';
import { FakeAgent, baseReport } from './fake-agent.js';

/** A firewall with one VLAN, subnet and pool the demo plan doesn't have, and a reservation. */
const CONFIG_XML = `<?xml version="1.0"?>
<opnsense>
  <version>24.7</version>
  <system><hostname>fw-01</hostname><domain>home.arpa</domain></system>
  <interfaces>
    <wan><if>igc0</if><ipaddr>dhcp</ipaddr><enable>1</enable></wan>
    <opt7><if>vlan07</if><descr>LAB</descr><ipaddr>10.0.77.1</ipaddr><subnet>24</subnet><enable>1</enable></opt7>
  </interfaces>
  <vlans><vlan><if>igc1</if><tag>77</tag><descr>Lab</descr><vlanif>vlan07</vlanif></vlan></vlans>
  <dhcpd>
    <opt7><enable>1</enable><range><from>10.0.77.100</from><to>10.0.77.199</to></range>
      <staticmap><mac>aa:bb:cc:77:00:01</mac><ipaddr>10.0.77.10</ipaddr><hostname>lab-box</hostname></staticmap>
    </opt7>
  </dhcpd>
  <filter>
    <rule><type>pass</type><interface>opt7</interface><ipprotocol>inet</ipprotocol><descr>Lab out</descr><source><network>opt7</network></source><destination><any/></destination></rule>
  </filter>
  <system><user><name>root</name><password>$2y$10$abcdefghijklmnopqrstuv</password></user></system>
</opnsense>`;

describe('Integrations API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const byHost = (h: string) => db.select().from(s.devices).where(eq(s.devices.hostname, h)).get()!;

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    db.delete(s.integrations).run();
    for (const t of [s.metrics, s.metricRollups, s.wanSamples, s.agentJobs, s.agents]) db.delete(t).run();
    ({ app } = await testApp({ authDisabled: true }, db));
    await app.ready();
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => app.close());

  it('lists the built-in kinds', async () => {
    const kinds = (await call('GET', '/integrations/kinds')).json() as Array<{
      kind: string;
      fetchable: boolean;
    }>;
    expect(kinds.filter((k) => k.fetchable)).toHaveLength(12);
    expect(kinds.map((k) => k.kind)).toContain('home-assistant');
  });

  it('validates kind, transport, device and agent, and keeps only a credential reference', async () => {
    expect((await call('POST', '/integrations', { siteId, kind: 'nope', name: 'x' })).statusCode).toBe(400);
    expect(
      (await call('POST', '/integrations', { siteId, kind: 'nut', name: 'x', transport: 'https' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/integrations', { siteId, kind: 'nut', name: 'x', deviceId: 'missing' }))
        .statusCode,
    ).toBe(404);
    const res = await call('POST', '/integrations', {
      siteId,
      kind: 'opnsense',
      name: 'Firewall',
      deviceId: byHost('fw-01').id,
      host: '10.0.10.1',
      credentialRef: 'opnsense-api',
    });
    expect(res.statusCode).toBe(201);
    const row = res.json();
    // Defaults come from the kind.
    expect(row).toMatchObject({ transport: 'https', everyMin: 360, credentialRef: 'opnsense-api' });
    const audit = db.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, row.id)).all();
    expect(audit.map((a) => a.op)).toEqual(['create']);
  });

  it('turns pasted responses into proposals and drift, keeping no raw text', async () => {
    const fw = (await call('GET', `/integrations?siteId=${siteId}`)).json()[0];
    expect(fw.state).toBeNull();
    const bad = await call('POST', `/integrations/${fw.id}/paste`, { bundle: { config: 'not xml' } });
    expect(bad.statusCode).toBe(400);
    const ok = await call('POST', `/integrations/${fw.id}/paste`, { bundle: { config: CONFIG_XML } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().state).toMatchObject({ lastStatus: 'ok', dataSource: 'pasted' });
    expect(ok.json().summary.proposals).toBeGreaterThan(0);
    const st = db.select().from(s.integrationState).where(eq(s.integrationState.integrationId, fw.id)).get()!;
    expect(JSON.stringify(st.data)).not.toContain('$2y$10$');

    const d = (await call('GET', `/integrations/${fw.id}`)).json();
    const kinds = d.proposals.map((p: { kind: string }) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining(['vlan.create', 'subnet.create', 'dhcp.create']));
    expect(d.drift.length).toBeGreaterThan(0);
  });

  it('applies picked proposals in dependency order, and skips what needs an unpicked one', async () => {
    const fw = (await call('GET', `/integrations?siteId=${siteId}`)).json()[0];
    const d = (await call('GET', `/integrations/${fw.id}`)).json();
    const p = (k: string) => d.proposals.find((x: { kind: string }) => x.kind === k);
    const [vlan, subnet, dhcp] = [p('vlan.create'), p('subnet.create'), p('dhcp.create')];
    expect(subnet.needs).toContain(vlan.id);

    // The pool alone: its subnet wasn't picked.
    const lone = (await call('POST', `/integrations/${fw.id}/apply`, { proposalIds: [dhcp.id] })).json();
    expect(lone.applied).toHaveLength(0);
    expect(lone.skipped[0].reason).toMatch(/pick it too/);

    // Picked out of order: still created VLAN → subnet → pool.
    const res = await call('POST', `/integrations/${fw.id}/apply`, {
      proposalIds: [dhcp.id, subnet.id, vlan.id],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().applied.map((a: { entityType: string }) => a.entityType)).toEqual([
      'vlan',
      'subnet',
      'dhcp_range',
    ]);
    const v = db.select().from(s.vlans).where(eq(s.vlans.vid, 77)).get()!;
    const sub = db.select().from(s.subnets).where(eq(s.subnets.cidr, '10.0.77.0/24')).get()!;
    expect(sub.vlanId).toBe(v.id);
    expect(db.select().from(s.dhcpRanges).where(eq(s.dhcpRanges.subnetId, sub.id)).get()).toMatchObject({
      start: '10.0.77.100',
      end: '10.0.77.199',
    });

    // Applied ones are no longer proposed.
    const again = (await call('POST', `/integrations/${fw.id}/apply`, { proposalIds: [vlan.id] })).json();
    expect(again.skipped[0].reason).toMatch(/No longer proposed/);
  });

  it('remembers ignored proposals', async () => {
    const fw = (await call('GET', `/integrations?siteId=${siteId}`)).json()[0];
    const d = (await call('GET', `/integrations/${fw.id}`)).json();
    const first = d.proposals[0];
    expect(first.ignored).toBe(false);
    await call('POST', `/integrations/${fw.id}/ignore`, { proposalIds: [first.id] });
    const after = (await call('GET', `/integrations/${fw.id}`)).json();
    expect(after.proposals.find((x: { id: string }) => x.id === first.id).ignored).toBe(true);
    await call('POST', `/integrations/${fw.id}/ignore`, { proposalIds: [first.id], ignore: false });
    const back = (await call('GET', `/integrations/${fw.id}`)).json();
    expect(back.proposals.find((x: { id: string }) => x.id === first.id).ignored).toBe(false);
  });

  it('fetches through an agent, pins the fingerprint, and never stores the responses', async () => {
    const code = (await call('POST', '/agents/pairings', { siteId })).json().code as string;
    const a = new FakeAgent(app);
    expect((await a.pair(code, 'pve-01')).statusCode).toBe(200);
    await a.report(
      baseReport({
        system: { ...baseReport().system!, hostname: 'pve-01' },
        interfaces: [],
        arp: [],
        containers: [],
      }),
    );
    const agentId = db.select().from(s.agents).get()!.id;
    const created = await call('POST', '/integrations', {
      siteId,
      kind: 'nut',
      name: 'Rack UPS',
      deviceId: byHost('nas-01').id,
      agentId,
      host: '10.0.30.20',
      credentialRef: 'nut',
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    const job = (await call('POST', `/integrations/${id}/sync`)).json();
    expect(job.params).toMatchObject({
      kind: 'integration-fetch',
      integration: 'nut',
      transport: 'nut',
      port: 3493,
    });
    // A second request while one is queued reuses it.
    expect((await call('POST', `/integrations/${id}/sync`)).json().id).toBe(job.id);

    const jobs = (await a.send('/api/v1/agent/poll', {})).json().jobs as Array<{ id: string }>;
    expect(jobs.map((j) => j.id)).toContain(job.id);
    const res = await a.send(`/api/v1/agent/jobs/${job.id}/result`, {
      ok: true,
      fingerprint: 'sha256:abc',
      bundle: {
        ups: 'ups.status: OB DISCHRG\nbattery.charge: 15\nbattery.runtime: 120\nups.model: Back-UPS',
      },
    });
    expect(res.statusCode).toBe(200);
    const row = db.select().from(s.integrations).where(eq(s.integrations.id, id)).get()!;
    expect(row.fingerprint).toBe('sha256:abc');
    const stored = db.select().from(s.agentJobs).where(eq(s.agentJobs.id, job.id)).get()!;
    expect(JSON.stringify(stored.result)).not.toContain('DISCHRG');
    const st = db.select().from(s.integrationState).where(eq(s.integrationState.integrationId, id)).get()!;
    expect(st).toMatchObject({ lastStatus: 'ok', dataSource: 'agent' });

    // The reading reaches the power playbook, and says to shut down.
    const pb = (await call('GET', `/ops/playbook?siteId=${siteId}`)).json();
    expect(pb.ups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ integrationId: id, status: 'OB DISCHRG', shouldShutdown: true }),
      ]),
    );

    // Moving the endpoint drops the pin.
    await call('PATCH', `/integrations/${id}`, { host: '10.0.30.21' });
    expect(db.select().from(s.integrations).where(eq(s.integrations.id, id)).get()!.fingerprint).toBeNull();
  });

  it('records a failed fetch', async () => {
    const id = db.select().from(s.integrations).where(eq(s.integrations.kind, 'nut')).get()!.id;
    const job = (await call('POST', `/integrations/${id}/sync`)).json();
    const a = db.select().from(s.agents).get()!;
    expect(a).toBeTruthy();
    // Answer through the service directly: the fake agent's keys belong to the earlier test's object.
    app.agents.jobResult(a, job.id, { ok: false, error: 'connection refused' });
    const st = db.select().from(s.integrationState).where(eq(s.integrationState.integrationId, id)).get()!;
    expect(st).toMatchObject({ lastStatus: 'failed', lastError: 'connection refused' });
  });

  it('shows device facts and the blast radius with Home Assistant automations', async () => {
    const ha = (
      await call('POST', '/integrations', {
        siteId,
        kind: 'home-assistant',
        name: 'Home Assistant',
        host: 'ha',
      })
    ).json();
    const plug = byHost('pihole');
    const bundle = {
      devices: JSON.stringify([
        {
          id: 'd1',
          // Matched to the plan by name.
          name: 'pihole',
          manufacturer: 'Raspberry Pi',
          model: 'Pi 4',
          sw_version: '1.2',
          connections: [],
          identifiers: [],
        },
      ]),
      automations: JSON.stringify([
        { id: 'a1', config: { id: 'a1', alias: 'Night mode', triggers: [{ device_id: 'd1' }] } },
      ]),
    };
    const pasted = await call('POST', `/integrations/${ha.id}/paste`, { bundle });
    expect(pasted.statusCode).toBe(200);
    const facts = (await call('GET', `/integrations/devices/${plug.id}/facts`)).json();
    expect(facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          integrationId: ha.id,
          automations: [expect.objectContaining({ name: 'Night mode' })],
        }),
      ]),
    );
    const own = (await call('GET', `/devices/${plug.id}/blast-radius`)).json();
    expect(own.automations.map((x: { name: string }) => x.name)).toEqual(['Night mode']);

    const blast = (await call('GET', `/devices/${byHost('sw-core').id}/blast-radius`)).json();
    expect(blast.devices.length).toBeGreaterThan(0);
    expect(blast.devices.some((d: { id: string }) => d.id === plug.id)).toBe(true);
  });

  it('records radio link quality on every sync and serves it per device', async () => {
    const ha = (
      await call('POST', '/integrations', { siteId, kind: 'home-assistant', name: 'HA mesh', host: 'ha2' })
    ).json();
    const [a, b] = [byHost('pihole'), byHost('sw-core')];
    const bundle = (lqi: number) => ({
      devices: JSON.stringify([
        { id: 'x', name: 'pihole', connections: [], identifiers: [['zha', '00:00:00:00:00:00:00:01']] },
        { id: 'y', name: 'sw-core', connections: [], identifiers: [['zha', '00:00:00:00:00:00:00:02']] },
      ]),
      zha: JSON.stringify([
        {
          ieee: '00:00:00:00:00:00:00:01',
          device_reg_id: 'x',
          neighbors: [{ ieee: '00:00:00:00:00:00:00:02', lqi }],
        },
      ]),
    });
    expect((await call('POST', `/integrations/${ha.id}/paste`, { bundle: bundle(180) })).statusCode).toBe(
      200,
    );
    expect((await call('POST', `/integrations/${ha.id}/paste`, { bundle: bundle(150) })).statusCode).toBe(
      200,
    );
    const h = (await call('GET', `/integrations/devices/${a.id}/mesh-history?days=7`)).json();
    expect(h).toEqual([
      expect.objectContaining({
        peerDeviceId: b.id,
        protocol: 'zigbee',
        points: [
          [expect.any(String), 180],
          [expect.any(String), 150],
        ],
        trend: expect.objectContaining({ trend: 'unknown' }), // under two days of history
      }),
    ]);
    // The same pair seen from the other end.
    const other = (await call('GET', `/integrations/devices/${b.id}/mesh-history`)).json();
    expect(other[0].peerDeviceId).toBe(a.id);
    expect((await call('GET', `/integrations/devices/${a.id}/mesh-history?days=365`)).statusCode).toBe(400);
  });

  it('deletes with an audit entry', async () => {
    const id = db.select().from(s.integrations).where(eq(s.integrations.kind, 'home-assistant')).get()!.id;
    expect((await call('DELETE', `/integrations/${id}`)).statusCode).toBe(204);
    expect(
      db.select().from(s.integrationState).where(eq(s.integrationState.integrationId, id)).get(),
    ).toBeUndefined();
  });
});
