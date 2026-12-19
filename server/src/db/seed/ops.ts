/**
 * Demo operations data (Phase 15). It includes:
 *  - the pve-01 agent's local allowlist, with control turned on;
 *  - config backups of the core switch and firewall, with versions: one changed inside a past
 *    maintenance window (planned), and one changed outside it (an alert);
 *  - maintenance windows, incidents (one matching the demo WAN outage), and backup plans that
 *    leave some 3-2-1 gaps on purpose;
 *  - three unknown hosts in the discovery queue.
 * It holds no credentials: the targets name a credential that would live on the agent host.
 */
import { and, eq } from 'drizzle-orm';
import { diffLines, diffStats, normalizeConfig, uuidv7, zAgentControls, zAgentReport } from '@homenet/shared';
import type { Db } from '../client.js';
import * as s from '../schema/index.js';
import { sha256Hex } from '../../agents/keys.js';

const H = 3_600_000;
const D = 24 * H;

const SWITCH_V1 = `# RouterOS 7.16 sw-core
/interface bridge
add name=bridge vlan-filtering=yes
/interface vlan
add interface=bridge name=vlan10-mgmt vlan-id=10
add interface=bridge name=vlan20-lan vlan-id=20
add interface=bridge name=vlan30-servers vlan-id=30
/interface bridge port
add bridge=bridge interface=ether1 pvid=20
add bridge=bridge interface=ether2 pvid=20
add bridge=bridge interface=sfp-sfpplus1
/ip address
add address=10.0.10.2/24 interface=vlan10-mgmt
/snmp community
set [ find default=yes ] name=<masked>
/system identity
set name=sw-core
/user
add name=backup group=read password=<masked>
`;
// A planned change: VLAN 40 for IoT, during the maintenance window.
const SWITCH_V2 = SWITCH_V1.replace(
  'add interface=bridge name=vlan30-servers vlan-id=30\n',
  'add interface=bridge name=vlan30-servers vlan-id=30\nadd interface=bridge name=vlan40-iot vlan-id=40\n',
).replace(
  'add bridge=bridge interface=sfp-sfpplus1\n',
  'add bridge=bridge interface=sfp-sfpplus1\nadd bridge=bridge interface=ether5 pvid=40\n',
);
// An unplanned change: someone opened winbox to the LAN.
const SWITCH_V3 = SWITCH_V2.replace(
  '/system identity\n',
  '/ip service\nset winbox address=10.0.0.0/8\nset www disabled=no\n/system identity\n',
);

const FW_V1 = `<?xml version="1.0"?>
<opnsense>
  <system>
    <hostname>fw-01</hostname>
    <domain>home.arpa</domain>
    <user><name>root</name><password><masked></password></user>
  </system>
  <interfaces>
    <wan><if>igc0</if><ipaddr>dhcp</ipaddr></wan>
    <lan><if>igc1</if><ipaddr>10.0.10.1</ipaddr><subnet>24</subnet></lan>
  </interfaces>
  <unbound><enable>1</enable></unbound>
</opnsense>
`;

export function seedDemoOps(db: Db, now = Date.now()): void {
  const site = db.select().from(s.sites).get();
  if (!site) return;
  const iso = (t: number) => new Date(t).toISOString();
  const device = (hostname: string) =>
    db
      .select()
      .from(s.devices)
      .where(and(eq(s.devices.siteId, site.id), eq(s.devices.hostname, hostname)))
      .get();
  const service = (name: string) =>
    db
      .select()
      .from(s.services)
      .where(and(eq(s.services.siteId, site.id), eq(s.services.name, name)))
      .get();
  const core = device('sw-core');
  const fw = device('fw-01');
  const nas = device('nas-01');
  const pve = device('pve-01');
  const ha = device('homeassistant');
  const pveAgent = db.select().from(s.agents).where(eq(s.agents.name, 'pve-01')).get();
  if (!core || !fw || !nas || !pve || !pveAgent) return;

  // ---- the pve-01 host's actions.json, as its agent reports it; control on ----
  const state = db.select().from(s.agentState).where(eq(s.agentState.agentId, pveAgent.id)).get();
  if (state?.report) {
    const controls = zAgentControls.parse({
      shutdown: true,
      wol: true,
      services: ['pveproxy', 'nut-monitor'],
      scripts: [{ id: 'vzdump-now', label: 'Back up all guests now' }],
      discovery: true,
      credentials: ['sw-core', 'fw-01'],
    });
    db.update(s.agentState)
      .set({ report: zAgentReport.parse({ ...state.report, controls }) })
      .where(eq(s.agentState.agentId, pveAgent.id))
      .run();
    db.update(s.agents).set({ controlEnabled: true }).where(eq(s.agents.id, pveAgent.id)).run();
  }

  // ---- maintenance windows ----
  const pastWindow = uuidv7();
  const vlanChangeAt = now - 6 * D + 1.5 * H;
  db.insert(s.maintenanceWindows)
    .values([
      {
        id: pastWindow,
        siteId: site.id,
        title: 'Add IoT VLAN 40 on the core switch',
        startsAt: iso(now - 6 * D + H),
        endsAt: iso(now - 6 * D + 3 * H),
        muteAlerts: true,
        deviceIds: [core.id, fw.id],
        notes: 'Done: VLAN 40 trunked to ether5.',
        createdAt: iso(now - 8 * D),
        updatedAt: iso(now - 6 * D),
      },
      {
        id: uuidv7(),
        siteId: site.id,
        title: 'NAS DSM update',
        startsAt: iso(now + 3 * D),
        endsAt: iso(now + 3 * D + 2 * H),
        muteAlerts: true,
        deviceIds: [nas.id],
        notes: null,
        createdAt: iso(now),
        updatedAt: iso(now),
      },
    ])
    .run();

  // ---- config targets and versions ----
  const target = (
    t: Partial<typeof s.configTargets.$inferInsert> & { name: string; deviceId: string; method: string },
  ) => {
    const id = uuidv7();
    db.insert(s.configTargets)
      .values({
        id,
        siteId: site.id,
        agentId: pveAgent.id,
        createdAt: iso(now - 20 * D),
        updatedAt: iso(now),
        ...t,
      })
      .run();
    return id;
  };
  const switchTarget = target({
    name: 'sw-core export',
    deviceId: core.id,
    preset: 'mikrotik',
    method: 'ssh',
    host: '10.0.10.2',
    port: 22,
    command: '/export terse show-sensitive=no',
    credentialRef: 'sw-core',
    everyHours: 24,
    fingerprint: 'SHA256:3m8M0kqWJ0bq2Fh0Lw0DemoDemoDemoDemoDemoQ5Yc',
  });
  const fwTarget = target({
    name: 'fw-01 config.xml',
    deviceId: fw.id,
    preset: 'opnsense',
    method: 'https',
    host: '10.0.10.1',
    port: 443,
    path: '/api/core/backup/download/this',
    credentialRef: 'fw-01',
    everyHours: 24,
    fingerprint: 'SHA256:nT2rVb3d9DemoDemoDemoDemoDemoDemoDemoX0pK1o',
  });

  let alert: { id: string; added: number; removed: number } | null = null;
  const versions = (targetId: string, deviceId: string, list: Array<[number, string, string | null]>) => {
    let prev = '';
    for (const [at, raw, windowId] of list) {
      const content = normalizeConfig(raw, []);
      const stats = prev ? diffStats(diffLines(prev, content)) : { added: 0, removed: 0 };
      const id = uuidv7();
      db.insert(s.configVersions)
        .values({
          id,
          siteId: site.id,
          targetId,
          deviceId,
          pulledAt: iso(at),
          hash: sha256Hex(content),
          content,
          bytes: Buffer.byteLength(content),
          lines: content.split('\n').length,
          ...stats,
          expected: !!windowId,
          windowId,
          jobId: null,
        })
        .run();
      if (prev && !windowId) alert = { id, ...stats };
      prev = content;
    }
    const last = list[list.length - 1]!;
    db.insert(s.configTargetState)
      .values({
        targetId,
        lastAttemptAt: iso(now - 2 * H),
        lastSuccessAt: iso(now - 2 * H),
        lastChangeAt: iso(last[0]),
        lastStatus: 'unchanged',
        lastError: null,
      })
      .run();
  };
  versions(switchTarget, core.id, [
    [now - 19 * D, SWITCH_V1, null],
    [vlanChangeAt, SWITCH_V2, pastWindow],
    [now - 1 * D - 3 * H, SWITCH_V3, null],
  ]);
  versions(fwTarget, fw.id, [[now - 19 * D, FW_V1, null]]);
  const unplanned = alert as { id: string; added: number; removed: number } | null;
  if (unplanned)
    db.insert(s.alerts)
      .values({
        id: uuidv7(),
        siteId: site.id,
        severity: 'warning',
        source: 'config-change',
        entityType: 'config_version',
        entityId: unplanned.id,
        message: `Config of sw-core changed outside a maintenance window (+${unplanned.added} −${unplanned.removed})`,
        status: 'open',
        createdAt: iso(now - 1 * D - 3 * H),
        updatedAt: iso(now - 1 * D - 3 * H),
      })
      .run();

  // ---- incidents ----
  const outStart = now - 5 * H; // matches the demo WAN outage
  db.insert(s.incidents)
    .values([
      {
        id: uuidv7(),
        siteId: site.id,
        title: 'Internet down',
        startedAt: iso(outStart),
        endedAt: iso(outStart + 9 * 60_000),
        cause: 'ISP fault upstream; modem sync lost.',
        fix: 'Recovered by itself. Logged with the ISP for the record.',
        deviceIds: [fw.id],
        createdAt: iso(outStart + 10 * 60_000),
        updatedAt: iso(outStart + 10 * 60_000),
      },
      {
        id: uuidv7(),
        siteId: site.id,
        title: 'NAS volume degraded',
        startedAt: iso(now - 32 * D),
        endedAt: iso(now - 30 * D),
        cause: 'Drive 3 failed SMART checks.',
        fix: 'Replaced the drive from spares; RAID rebuilt in 31 h.',
        deviceIds: [nas.id],
        createdAt: iso(now - 32 * D),
        updatedAt: iso(now - 30 * D),
      },
    ])
    .run();

  // ---- backup plans (some 3-2-1 gaps on purpose) ----
  const plan = (p: Omit<typeof s.backupPlans.$inferInsert, 'id' | 'siteId' | 'createdAt' | 'updatedAt'>) =>
    db
      .insert(s.backupPlans)
      .values({ id: uuidv7(), siteId: site.id, createdAt: iso(now - 30 * D), updatedAt: iso(now), ...p })
      .run();
  plan({
    name: 'NAS Hyper Backup',
    subjectType: 'device',
    subjectId: nas.id,
    copies: [
      { location: 'USB drive in the office', media: 'usb', offsite: false },
      { location: 'Backblaze B2 bucket', media: 'cloud', offsite: true },
    ],
    schedule: 'nightly 02:00',
    maxAgeHours: 26,
    lastRunAt: iso(now - 7 * H),
    restoreTestedAt: iso(now - 40 * D),
  });
  plan({
    name: 'Proxmox vzdump to NAS',
    subjectType: 'device',
    subjectId: pve.id,
    copies: [{ location: 'nas-01 /backups/pve', media: 'nas', offsite: false }],
    schedule: 'nightly 01:00',
    maxAgeHours: 26,
    watchAgentId: pveAgent.id,
    watchName: 'Proxmox vzdump',
  });
  const hass = service('Home Assistant');
  if (hass && ha)
    plan({
      name: 'Home Assistant snapshots',
      subjectType: 'service',
      subjectId: hass.id,
      copies: [{ location: 'nas-01 /backups/hass', media: 'nas', offsite: false }],
      schedule: 'weekly',
      maxAgeHours: 24 * 8,
      lastRunAt: iso(now - 12 * D),
    });

  // ---- discovery queue ----
  const host = (h: Partial<typeof s.discoveredHosts.$inferInsert> & { key: string }) =>
    db
      .insert(s.discoveredHosts)
      .values({
        id: uuidv7(),
        siteId: site.id,
        agentId: pveAgent.id,
        firstSeen: iso(now - 2 * D),
        lastSeen: iso(now - 3 * H),
        status: 'new',
        createdAt: iso(now - 2 * D),
        updatedAt: iso(now - 3 * H),
        ...h,
      })
      .run();
  host({
    key: '3c:2a:f4:11:22:33',
    mac: '3c:2a:f4:11:22:33',
    ip: '10.0.20.57',
    hostname: 'BRW3C2AF4112233.local',
    services: ['_ipp._tcp', '_printer._tcp'],
    typeHint: 'printer',
    seenCount: 3,
  });
  host({
    key: 'f4:f5:d8:aa:bb:cc',
    mac: 'f4:f5:d8:aa:bb:cc',
    ip: '10.0.20.88',
    hostname: 'Living-Room-TV.local',
    services: ['_googlecast._tcp'],
    typeHint: 'tv',
  });
  host({ key: 'da:7e:11:00:00:42', mac: 'da:7e:11:00:00:42', ip: '10.0.20.143', services: [] });
}
