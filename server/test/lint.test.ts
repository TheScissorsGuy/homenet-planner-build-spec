import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { runLint } from '../src/core/lint.js';
import { mutate, SYSTEM_ACTOR, type Mutator } from '../src/core/mutate.js';
import { loadSnapshot } from '../src/core/snapshot.js';
import { trace } from '../src/core/topology.js';
import { effectiveAccess } from '../src/core/access.js';
import { registerBuiltinLintRules } from '../src/lint/rules.js';
import { seedDemo } from '../src/db/seed/demo.js';
import * as s from '../src/db/schema/index.js';
import type { Db } from '../src/db/client.js';
import { memDb } from './helpers.js';

beforeAll(() => registerBuiltinLintRules());

function demo() {
  const db = memDb();
  seedDemo(db);
  const siteId = db.select().from(s.sites).get()!.id;
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const port = (device: string, name: string) =>
    db
      .select()
      .from(s.interfaces)
      .where(and(eq(s.interfaces.deviceId, dev(device).id), eq(s.interfaces.name, name)))
      .get()!;
  const vlan = (vid: number) => db.select().from(s.vlans).where(eq(s.vlans.vid, vid)).get()!;
  const subnet = (cidr: string) => db.select().from(s.subnets).where(eq(s.subnets.cidr, cidr)).get()!;
  const edit = (fn: (m: Mutator) => void) => mutate(db, { actor: SYSTEM_ACTOR }, fn);
  const lint = () => runLint(db, siteId);
  const ids = () => lint().findings.map((f) => f.ruleId);
  return { db, siteId, dev, port, vlan, subnet, edit, lint, ids };
}

describe('lint on the demo seed', () => {
  it('finds exactly the twenty-nine planted problems', () => {
    const { lint } = demo();
    const r = lint();
    expect(r.findings.map((f) => f.ruleId).sort()).toEqual([
      'cable.near-power',
      'cable.one-ended',
      'core.dns-blocked',
      'core.dns-unknown',
      'docs.contact-renewal',
      'docs.subscription-renewal',
      'docs.subscription-renewal',
      'docs.subscription-renewal',
      'iot.cloud-no-internet',
      'iot.mesh-battery-path',
      'iot.mesh-chokepoint',
      'iot.mesh-chokepoint',
      'iot.mesh-link-worsening',
      'iot.mesh-weak-link',
      'ip.static-in-pool',
      'lifecycle.eol',
      'lifecycle.warranty',
      'power.no-ups',
      'security.cert-expiry',
      'security.exposure-incomplete',
      'security.exposure-review',
      'security.firmware-outdated',
      'spares.low',
      'standards.naming',
      'trunk.mismatch',
      'vpn.policy-reach',
      'vpn.policy-reach',
      'wifi.channel-overlap',
      'wifi.ssid-vlan-missing',
    ]);
    expect(r.counts).toMatchObject({ error: 1, warning: 19, info: 9 });
    expect(r.findings.find((f) => f.ruleId === 'standards.naming')!.message).toMatch(/^ISP modem: /);
    expect(r.findings.find((f) => f.ruleId === 'docs.contact-renewal')!.message).toMatch(
      /^FiberNet \(internet provider\) renews on \d{4}-\d{2}-\d{2}$/,
    );
    const msg = (id: string) => r.findings.find((f) => f.ruleId === id)!.message;
    expect(msg('security.exposure-review')).toMatch(
      /^443\/tcp → pve-01 \(Traefik\): review was due \d{4}-\d{2}-\d{2}$/,
    );
    expect(msg('security.exposure-incomplete')).toBe('UPnP on fw-01: no owner, reason, review date');
    expect(msg('security.cert-expiry')).toMatch(/^Certificate vault\.home\.arpa expires in 12 days/);
    expect(msg('security.firmware-outdated')).toBe('sw-poe: 7.15.3 installed, 7.16.1 available');
    expect(r.findings.find((f) => f.ruleId === 'wifi.channel-overlap')!.message).toMatch(
      /^ap-living and ap-upstairs share 5 GHz channel 36, and hear each other at -\d+ dBm$/,
    );
    expect(r.findings.find((f) => f.ruleId === 'wifi.ssid-vlan-missing')!.message).toBe(
      "ap-upstairs broadcasts Guest but its uplink doesn't carry VLAN 60",
    );
    expect(r.findings.find((f) => f.ruleId === 'power.no-ups')!.message).toBe(
      'ha-green is on UPS-8 (surge), a surge-only outlet',
    );
    expect(r.findings.find((f) => f.ruleId === 'cable.one-ended')!.message).toBe(
      'Cable R-08 stops at pp-01 08',
    );
    expect(r.findings.find((f) => f.ruleId === 'cable.near-power')!.message).toContain('R-01');
    expect(r.rules.length).toBeGreaterThanOrEqual(25);
    const trunk = r.findings.find((f) => f.ruleId === 'trunk.mismatch')!;
    expect(trunk.message).toContain('VLAN 60 only on sw-poe');
    expect(trunk.url).toMatch(/^\/inventory\/devices\//);
  });

  it('clears a finding once it is fixed', () => {
    const t = demo();
    const ap = t.port('ap-upstairs', 'eth0');
    t.edit((m) => m.update('interface', ap.id, { taggedVlanIds: [...ap.taggedVlanIds, t.vlan(60).id] }));
    // One cause, two findings: the trunk mismatch and the Guest SSID's missing VLAN.
    expect(t.ids()).not.toContain('trunk.mismatch');
    expect(t.ids()).not.toContain('wifi.ssid-vlan-missing');
  });

  it('keeps finding keys stable across runs', () => {
    const t = demo();
    expect(t.lint().findings.map((f) => f.key)).toEqual(t.lint().findings.map((f) => f.key));
  });
});

describe('rules', () => {
  const rawIp = (
    t: ReturnType<typeof demo>,
    address: string,
    deviceId: string | null,
    subnetId: string | null = null,
  ) =>
    t.edit((m) =>
      m.create('ip_assignment', { siteId: t.siteId, address, deviceId, subnetId, kind: 'static' }),
    );

  it('duplicate, out-of-subnet, unplanned and reserved addresses', () => {
    const t = demo();
    rawIp(t, '10.0.30.53', t.dev('nas-01').id, t.subnet('10.0.30.0/24').id); // pihole's address
    rawIp(t, '10.0.99.5', t.dev('nas-01').id, t.subnet('10.0.30.0/24').id);
    rawIp(t, '172.16.0.9', t.dev('nas-01').id);
    rawIp(t, '10.0.30.255', t.dev('nas-01').id, t.subnet('10.0.30.0/24').id);
    const f = t.lint().findings;
    expect(f.find((x) => x.ruleId === 'ip.duplicate')).toMatchObject({
      severity: 'error',
      message: '10.0.30.53 is assigned 2 times',
    });
    expect(f.find((x) => x.ruleId === 'ip.duplicate')!.related.map((r) => r.label)).toEqual(['nas-01']);
    expect(f.some((x) => x.ruleId === 'ip.outside-subnet' && x.message.includes('10.0.99.5'))).toBe(true);
    expect(f.some((x) => x.ruleId === 'ip.no-subnet' && x.message.includes('172.16.0.9'))).toBe(true);
    expect(f.some((x) => x.ruleId === 'ip.reserved-address' && x.message.includes('10.0.30.255'))).toBe(true);
  });

  it('overlapping subnets, bad gateways and pools', () => {
    const t = demo();
    t.edit((m) => {
      const sub = m.create<{ id: string }>('subnet', {
        siteId: t.siteId,
        cidr: '10.0.0.0/16',
        family: 4,
        gateway: '10.1.0.1',
        dns: [],
      });
      m.create('dhcp_range', {
        subnetId: t.subnet('10.0.40.0/24').id,
        start: '10.0.40.200',
        end: '10.0.40.254',
      });
      void sub;
    });
    const ids = t.ids();
    expect(ids.filter((x) => x === 'subnet.overlap').length).toBe(9); // the /16 overlaps all nine /24s (eight VLANs and the VPN)
    expect(ids).toContain('subnet.gateway');
    expect(ids).toContain('subnet.no-vlan');
    expect(t.lint().findings.some((x) => x.ruleId === 'dhcp.pool' && x.message.includes('overlap'))).toBe(
      true,
    );
  });

  it('access VLAN that disagrees with the device address', () => {
    const t = demo();
    t.edit((m) => m.update('interface', t.port('sw-poe', 'port1').id, { nativeVlanId: t.vlan(40).id }));
    const f = t.lint().findings.find((x) => x.ruleId === 'port.vlan-vs-ip')!;
    expect(f.message).toBe('pihole has 10.0.30.53 (VLAN 30) but sw-poe port1 puts it on VLAN 40');
  });

  it('access VLAN mismatch across a patch panel is an error', () => {
    const t = demo();
    // Give the desktop's own port an access VLAN that differs from the switch side.
    t.edit((m) =>
      m.update('interface', t.port('office-desktop', 'Ethernet1').id, {
        mode: 'access',
        nativeVlanId: t.vlan(10).id,
      }),
    );
    const f = t.lint().findings.find((x) => x.ruleId === 'trunk.mismatch' && x.severity === 'error')!;
    expect(f.message).toContain('access VLANs differ (VLAN 20 vs VLAN 10)');
  });

  it('PoE: unpowered port and budget', () => {
    const t = demo();
    t.edit((m) =>
      m.update('interface', t.port('sw-poe', 'port14').id, { poeCapable: false, poeStandard: 'none' }),
    );
    expect(t.lint().findings.find((x) => x.ruleId === 'poe.unpowered')!.message).toBe(
      "cam-driveway needs PoE but sw-poe port14 doesn't supply it",
    );
    t.edit((m) => m.update('device', t.dev('sw-poe').id, { poeBudgetW: 10 }));
    expect(t.lint().findings.find((x) => x.ruleId === 'poe.budget')!.severity).toBe('error');
  });

  it('duplicate MAC, hostname and name', () => {
    const t = demo();
    t.edit((m) => {
      m.update('interface', t.port('nas-01', 'LAN 1').id, { mac: 'aa:bb:cc:00:00:01' });
      m.update('interface', t.port('pihole', 'eth0').id, { mac: 'AA:BB:CC:00:00:01' });
      m.update('device', t.dev('office-printer').id, { hostname: 'pihole' });
      m.create('device', { siteId: t.siteId, name: 'nas-01', type: 'nas', status: 'planned' });
    });
    const ids = t.ids();
    expect(ids).toEqual(expect.arrayContaining(['dup.mac', 'dup.hostname', 'dup.name']));
  });

  it('rack overlap and overflow', () => {
    const t = demo();
    const pp = t.dev('pp-01');
    t.edit((m) => {
      m.update('device', t.dev('pihole').id, {
        rackId: pp.rackId,
        rackU: pp.rackU,
        rackUnits: 1,
        rackFace: 'front',
      });
      m.update('device', t.dev('nas-01').id, {
        rackId: pp.rackId,
        rackU: 12,
        rackUnits: 2,
        rackFace: 'front',
      });
    });
    const f = t.lint().findings.filter((x) => x.ruleId === 'rack.fit');
    expect(f.some((x) => x.message.includes('pp-01') && x.message.includes('overlap'))).toBe(true);
    expect(f.some((x) => x.message.startsWith("nas-01 (U12–U13) doesn't fit"))).toBe(true);
  });

  it('IoT placement, untrusted→sensitive policy and missing UPS', () => {
    const t = demo();
    const tvIp = t.db
      .select()
      .from(s.ipAssignments)
      .where(eq(s.ipAssignments.deviceId, t.dev('living-tv').id))
      .get()!;
    t.edit((m) => {
      m.update('ip_assignment', tvIp.id, { address: '10.0.20.77', subnetId: t.subnet('10.0.20.0/24').id });
      m.create('firewall_policy', {
        siteId: t.siteId,
        srcVlanId: t.vlan(40).id,
        dstVlanId: t.vlan(20).id,
        action: 'allow',
        ports: [],
      });
      const ups = t.db
        .select()
        .from(s.outlets)
        .where(eq(s.outlets.deviceId, t.dev('fw-01').id))
        .get()!;
      m.delete('outlet', ups.id);
    });
    const f = t.lint().findings;
    expect(f.find((x) => x.ruleId === 'iot.placement')!.message).toBe('living-tv is on Trusted (Trusted)');
    expect(f.find((x) => x.ruleId === 'policy.untrusted-to-sensitive')!.message).toBe(
      'IoT → Trusted is fully allowed',
    );
    expect(f.find((x) => x.ruleId === 'power.no-ups')!.message).toBe("fw-01 isn't plugged into a UPS");
  });

  it('copper channel length counts every segment through the panels', () => {
    const t = demo();
    const run = t.db.select().from(s.links).where(eq(s.links.label, 'R-01')).get()!;
    // 97 m run + 1 ft patch cord + 6 ft desk cord = 99.1 m: legal, but close.
    t.edit((m) => m.update('link', run.id, { actualLengthMm: 97_000 }));
    let f = t.lint().findings.find((x) => x.ruleId === 'cable.too-long')!;
    expect(f.severity).toBe('warning');
    expect(f.message).toBe('sw-poe port9 ↔ office-desktop Ethernet1 is 99.1 m (limit 100 m)');
    t.edit((m) => m.update('link', run.id, { actualLengthMm: 98_000 }));
    f = t.lint().findings.find((x) => x.ruleId === 'cable.too-long')!;
    expect(f.severity).toBe('error');
    expect(f.message).toContain('100.1 m');
  });

  it('a crashing rule becomes an info finding instead of failing the run', async () => {
    const { serverRegistries } = await import('../src/core/registry.js');
    const t = demo();
    const off = serverRegistries.lintRules.register({
      id: 'test.crash',
      title: 'Crashes',
      category: 'test',
      description: '',
      source: 'test-ext',
      run: () => {
        throw new Error('boom');
      },
    });
    try {
      const f = t.lint().findings.find((x) => x.ruleId === 'test.crash')!;
      expect(f).toMatchObject({ severity: 'info' });
      expect(f.message).toContain('boom');
      expect(t.lint().rules.find((r) => r.id === 'test.crash')!.source).toBe('test-ext');
    } finally {
      off();
    }
  });
});

describe('tracing and access', () => {
  it('traces a channel through patch panel and wall plate', () => {
    const t = demo();
    const snap = loadSnapshot(t.db as Db, t.siteId);
    const tr = trace(snap, t.port('sw-poe', 'port9').id)!;
    expect(tr.to!.device.name).toBe('office-desktop');
    expect(tr.via.map((h) => `${h.device.name} ${h.iface.name}`)).toEqual(['pp-01 01', 'wp-office A']);
    expect(tr.state).toBe('installed');
    // The planned garage AP run shows as planned; the dark bedroom jack as dark.
    expect(trace(snap, t.port('ap-garage', 'eth0').id)!.state).toBe('planned');
    expect(trace(snap, t.port('wp-bedroom2', 'A').id)!.state).toBe('dark');
  });

  it('computes effective access with overrides and exceptions', () => {
    const t = demo();
    const snap = loadSnapshot(t.db as Db, t.siteId);
    const tv = effectiveAccess(snap, t.dev('living-tv').id)!;
    expect(tv.vlans.map((v) => v.vid)).toEqual([40]);
    expect(tv.internet).toMatchObject({
      action: 'scheduled',
      source: 'override',
      scheduleName: 'School nights',
    });
    const thermo = effectiveAccess(snap, t.dev('thermostat').id)!;
    expect(thermo.internet).toMatchObject({ action: 'deny', source: 'vlan' });
    const ha = effectiveAccess(snap, t.dev('ha-green').id)!;
    expect(ha.outbound.find((r) => r.peer.label === 'VLAN 50 Cameras')).toMatchObject({
      action: 'limited',
      source: 'exception',
      ports: ['554/tcp', '443/tcp'],
    });
    expect(ha.outbound.find((r) => r.peer.label === 'VLAN 30 Servers')).toMatchObject({
      action: 'limited',
      source: 'matrix',
    });
    expect(ha.outbound.find((r) => r.peer.label === 'VLAN 20 Trusted')).toMatchObject({
      action: 'deny',
      source: 'default',
    });
    expect(ha.inbound.find((r) => r.peer.label === 'VLAN 20 Trusted')).toMatchObject({
      action: 'allow',
      source: 'matrix',
    });
    // A wall plate (passive) never gets an access profile computed from VLANs.
    const ap = effectiveAccess(snap, t.dev('ap-living').id)!;
    expect(ap.vlans.map((v) => v.vid)).toEqual([10]);
  });
});
