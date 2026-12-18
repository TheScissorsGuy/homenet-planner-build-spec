/**
 * Demo monitoring data (Phase 14): two agents on pve-01 and the Pi-hole, a day of metrics, a week
 * of hourly rollups, WAN probe samples with a short outage, and finished throughput, traceroute and
 * speed tests. No real host runs these agents, so they go "offline" a few minutes after first start
 * (which shows the offline alert). Their public keys are random, with no private key anywhere.
 */
import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { uuidv7, zAgentConfig, zAgentReport, type AgentReportInput } from '@homenet/shared';
import type { Db } from '../client.js';
import * as s from '../schema/index.js';

const MIN = 60_000;

/** Deterministic noise so the demo looks the same on every first run. */
function rng(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2 ** 31;
    return x / 2 ** 31;
  };
}

function randomPublicKey(): string {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  return publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
}

export function seedDemoAgents(db: Db, now = Date.now()): void {
  const site = db.select().from(s.sites).get();
  if (!site) return;
  const device = (hostname: string) =>
    db
      .select()
      .from(s.devices)
      .where(and(eq(s.devices.siteId, site.id), eq(s.devices.hostname, hostname)))
      .get();
  const pve = device('pve-01');
  const pi = device('pihole');
  const ha = device('homeassistant');
  if (!pve || !pi) return;
  const iso = (t: number) => new Date(t).toISOString();
  const nowIso = iso(now);

  const agent = (deviceId: string, name: string, hostname: string, arch: string, config: object): string => {
    const id = uuidv7();
    db.insert(s.agents)
      .values({
        id,
        siteId: site.id,
        deviceId,
        name,
        status: 'active',
        version: '0.1.0',
        lastSeen: nowIso,
        publicKey: randomPublicKey(),
        hostname,
        platform: 'linux',
        arch,
        config: zAgentConfig.parse(config),
        createdAt: iso(now - 9 * 86_400_000),
        updatedAt: nowIso,
      })
      .run();
    return id;
  };
  const pveAgent = agent(pve.id, 'pve-01', 'pve-01', 'amd64', {
    nut: true,
    nutUps: 'ups@localhost',
    wanProbe: true,
    iperfServer: true,
    speedTestUrl: 'https://speedtest.example.net/100MB.bin',
    backups: [{ name: 'Proxmox vzdump', path: '/var/lib/vz/dump', maxAgeHours: 26 }],
  });
  const piAgent = agent(pi.id, 'pihole', 'pihole', 'arm64', { reachability: true, iperfServer: true });

  // ---- latest reports (what the System tab and auto-fill read) ----
  const boot = iso(now - 12 * 86_400_000);
  const pveReport: AgentReportInput = {
    ts: nowIso,
    system: {
      hostname: 'pve-01',
      os: 'Proxmox VE',
      osVersion: '8.4',
      kernel: '6.8.12-9-pve',
      platform: 'linux',
      arch: 'amd64',
      vendor: 'Minisforum',
      model: 'MS-01',
      serial: 'MS01-DEMO-0001',
      cpuModel: 'Intel Core i9-13900H',
      cpuCores: 20,
      memTotalBytes: 96 * 2 ** 30,
      bootTime: boot,
      agentVersion: '0.1.0',
    },
    metrics: {
      cpuPct: 23,
      memUsedPct: 61,
      memUsedBytes: 58 * 2 ** 30,
      load1: 2.4,
      tempC: 58,
      disks: [
        { mount: '/', totalBytes: 94 * 2 ** 30, usedBytes: 21 * 2 ** 30 },
        { mount: '/var/lib/vz', totalBytes: 1800 * 2 ** 30, usedBytes: 1170 * 2 ** 30 },
      ],
      nets: [
        { name: 'enp2s0f0np0', rxBps: 1.84e9, txBps: 0.62e9 },
        { name: 'enp87s0', rxBps: 2.1e6, txBps: 0.8e6 },
      ],
    },
    interfaces: [
      {
        name: 'enp2s0f0np0',
        mac: '58:47:ca:70:1a:20',
        mtu: 9000,
        up: true,
        speedMbps: 10000,
        addrs: ['10.0.30.10/24'],
      },
      { name: 'enp87s0', mac: '58:47:ca:70:1a:22', mtu: 1500, up: true, speedMbps: 2500, addrs: [] },
      // Not in the plan: the second SFP+ port is cabled but undocumented (an auto-fill item).
      { name: 'enp2s0f1np1', mac: '58:47:ca:70:1a:21', mtu: 1500, up: true, speedMbps: 10000, addrs: [] },
    ],
    listening: [
      { proto: 'tcp', port: 22, address: '0.0.0.0', process: 'sshd' },
      { proto: 'tcp', port: 8006, address: '0.0.0.0', process: 'pveproxy' },
      { proto: 'tcp', port: 3128, address: '0.0.0.0', process: 'spiceproxy' },
      { proto: 'tcp', port: 5201, address: '0.0.0.0', process: 'iperf3' },
    ],
    services: [
      { name: 'pveproxy', state: 'running' },
      { name: 'pvedaemon', state: 'running' },
      { name: 'nut-monitor', state: 'running' },
    ],
    containers: [],
    certs: [
      {
        port: 8006,
        commonName: 'pve-01.home.arpa',
        sans: ['pve-01.home.arpa', 'pve-01'],
        issuer: 'Proxmox Virtual Environment',
        notBefore: iso(now - 300 * 86_400_000),
        notAfter: iso(now + 65 * 86_400_000),
        fingerprint: 'sha256:4f:2a:9c:81:demo:pve',
      },
    ],
    ups: { name: 'ups@localhost', status: 'OL', chargePct: 100, runtimeSec: 2460, loadPct: 31 },
    backups: [{ name: 'Proxmox vzdump', path: '/var/lib/vz/dump', lastModified: iso(now - 7 * 3_600_000) }],
    wan: [
      { target: '1.1.1.1:53', ok: true, rttMs: 11.8 },
      { target: '9.9.9.9:53', ok: true, rttMs: 14.2 },
    ],
  };
  const piReport: AgentReportInput = {
    ts: nowIso,
    system: {
      hostname: 'pihole',
      os: 'Debian GNU/Linux',
      osVersion: '12 (bookworm)',
      kernel: '6.6.51+rpt-rpi-v8',
      platform: 'linux',
      arch: 'arm64',
      vendor: 'Raspberry Pi',
      model: 'Raspberry Pi 4 Model B Rev 1.5',
      serial: '10000000demo4b',
      cpuModel: 'Cortex-A72',
      cpuCores: 4,
      memTotalBytes: 4 * 2 ** 30,
      bootTime: iso(now - 33 * 86_400_000),
      agentVersion: '0.1.0',
    },
    metrics: {
      cpuPct: 4,
      memUsedPct: 38,
      load1: 0.12,
      tempC: 47,
      disks: [{ mount: '/', totalBytes: 29 * 2 ** 30, usedBytes: 7 * 2 ** 30 }],
      nets: [{ name: 'eth0', rxBps: 410_000, txBps: 380_000 }],
    },
    interfaces: [
      {
        name: 'eth0',
        mac: 'dc:a6:32:10:53:00',
        mtu: 1500,
        up: true,
        speedMbps: 1000,
        addrs: ['10.0.30.53/24'],
      },
      { name: 'wlan0', mac: 'dc:a6:32:10:53:01', mtu: 1500, up: false, addrs: [] },
    ],
    listening: [
      { proto: 'tcp', port: 22, address: '0.0.0.0', process: 'sshd' },
      { proto: 'tcp', port: 53, address: '0.0.0.0', process: 'pihole-FTL' },
      { proto: 'udp', port: 53, address: '0.0.0.0', process: 'pihole-FTL' },
      { proto: 'tcp', port: 80, address: '0.0.0.0', process: 'pihole-FTL' },
      { proto: 'tcp', port: 443, address: '0.0.0.0', process: 'pihole-FTL' },
    ],
    containers: [],
    // Reachability pings: the devices without an agent show up/down on the live status overlay.
    reach: [
      { target: '10.0.30.1', ok: true, rttMs: 0.4 },
      { target: '10.0.30.20', ok: true, rttMs: 0.6 },
      { target: '10.0.10.2', ok: true, rttMs: 0.5 },
    ],
  };
  const putState = (agentId: string, r: AgentReportInput) =>
    db
      .insert(s.agentState)
      .values({ agentId, report: zAgentReport.parse(r), reportAt: nowIso })
      .run();
  putState(pveAgent, pveReport);
  putState(piAgent, piReport);

  // ---- a day of 5-minute samples, and a week of hourly rollups ----
  const series: Array<{
    agentId: string;
    deviceId: string;
    metric: string;
    f: (t: number, r: () => number) => number;
  }> = [];
  const daily = (t: number) => Math.sin((((t / 3_600_000) % 24) / 24) * 2 * Math.PI - Math.PI / 2); // -1 at midnight
  const add = (
    agentId: string,
    deviceId: string,
    metric: string,
    f: (t: number, r: () => number) => number,
  ) => series.push({ agentId, deviceId, metric, f });
  add(pveAgent, pve.id, 'cpu_pct', (t, r) => 18 + 10 * daily(t) + 8 * r() + (r() > 0.97 ? 40 : 0));
  add(pveAgent, pve.id, 'mem_pct', (t, r) => 58 + 4 * daily(t) + 2 * r());
  add(pveAgent, pve.id, 'load1', (t, r) => 1.5 + daily(t) + r());
  add(pveAgent, pve.id, 'temp_c', (t, r) => 52 + 6 * daily(t) + 3 * r());
  add(pveAgent, pve.id, 'disk_pct:/', () => 22.3);
  add(pveAgent, pve.id, 'disk_pct:/var/lib/vz', (t) => 64 + ((t - now) / 86_400_000) * 0.4);
  add(pveAgent, pve.id, 'net_rx_bps:enp2s0f0np0', (t, r) => (0.4 + 0.3 * daily(t) + 0.5 * r() ** 4) * 2e9);
  add(pveAgent, pve.id, 'net_tx_bps:enp2s0f0np0', (t, r) => (0.2 + 0.1 * daily(t) + 0.2 * r()) * 1e9);
  add(pveAgent, pve.id, 'ups_charge_pct', () => 100);
  add(pveAgent, pve.id, 'ups_load_pct', (t, r) => 28 + 4 * daily(t) + 2 * r());
  add(piAgent, pi.id, 'cpu_pct', (t, r) => 4 + 2 * daily(t) + 3 * r());
  add(piAgent, pi.id, 'mem_pct', (_t, r) => 37 + r());
  add(piAgent, pi.id, 'temp_c', (t, r) => 45 + 3 * daily(t) + r());
  add(piAgent, pi.id, 'disk_pct:/', () => 24.1);
  add(piAgent, pi.id, 'net_rx_bps:eth0', (t, r) => (300 + 200 * daily(t) + 300 * r()) * 1000);
  add(piAgent, pi.id, 'net_tx_bps:eth0', (t, r) => (280 + 180 * daily(t) + 250 * r()) * 1000);

  const r = rng(14);
  const metricRows: Array<typeof s.metrics.$inferInsert> = [];
  for (const x of series)
    for (let t = now - 24 * 3_600_000; t <= now; t += 5 * MIN)
      metricRows.push({
        agentId: x.agentId,
        deviceId: x.deviceId,
        metric: x.metric,
        ts: iso(t),
        value: Math.max(0, x.f(t, r)),
      });
  const rollups: Array<typeof s.metricRollups.$inferInsert> = [];
  const hour0 = Math.floor(now / 3_600_000) * 3_600_000;
  for (const x of series)
    for (let h = hour0 - 7 * 24 * 3_600_000; h < hour0; h += 3_600_000) {
      const vals = Array.from({ length: 12 }, (_, i) => Math.max(0, x.f(h + i * 5 * MIN, r)));
      rollups.push({
        agentId: x.agentId,
        deviceId: x.deviceId,
        metric: x.metric,
        hour: iso(h),
        avg: vals.reduce((a, b) => a + b, 0) / vals.length,
        min: Math.min(...vals),
        max: Math.max(...vals),
        count: vals.length,
      });
    }

  // ---- WAN: a sample a minute for a day, some jitter, a 9-minute outage 5 hours ago ----
  const wan: Array<typeof s.wanSamples.$inferInsert> = [];
  const outStart = now - 5 * 3_600_000;
  for (let t = now - 24 * 3_600_000; t <= now; t += MIN) {
    const down = t >= outStart && t < outStart + 9 * MIN;
    const busy = r() > 0.98;
    wan.push({
      siteId: site.id,
      agentId: pveAgent,
      ts: iso(t),
      loss: down ? 1 : busy ? 0.5 : 0,
      rttMs: down ? null : 11 + 3 * r() + 4 * Math.max(0, daily(t)) + (busy ? 60 : 0),
    });
  }

  // ---- finished tests ----
  const job = (
    v: Partial<typeof s.agentJobs.$inferInsert> &
      Pick<typeof s.agentJobs.$inferInsert, 'agentId' | 'kind' | 'params'>,
    agoMin: number,
  ) =>
    db
      .insert(s.agentJobs)
      .values({
        id: uuidv7(),
        siteId: site.id,
        status: 'done',
        requestedBy: 'Demo',
        createdAt: iso(now - agoMin * MIN),
        sentAt: iso(now - agoMin * MIN + 5000),
        finishedAt: iso(now - agoMin * MIN + 15000),
        updatedAt: iso(now - agoMin * MIN + 15000),
        ...v,
      })
      .run();
  const group = uuidv7();
  job(
    {
      agentId: piAgent,
      kind: 'iperf3-server',
      params: { kind: 'iperf3-server', port: 5201 },
      groupId: group,
      result: { ok: true },
    },
    90,
  );
  job(
    {
      agentId: pveAgent,
      kind: 'iperf3',
      params: { kind: 'iperf3', host: '10.0.30.53', port: 5201, seconds: 10, reverse: false },
      groupId: group,
      peerAgentId: piAgent,
      result: { ok: true, receivedBps: 941_000_000, sentBps: 943_500_000, retransmits: 12 },
    },
    90,
  );
  if (ha) {
    const haIp = db
      .select({ address: s.ipAssignments.address })
      .from(s.ipAssignments)
      .where(eq(s.ipAssignments.deviceId, ha.id))
      .get();
    if (haIp)
      job(
        {
          agentId: piAgent,
          kind: 'traceroute',
          params: { kind: 'traceroute', target: haIp.address, maxHops: 20 },
          peerAgentId: ha.id,
          result: {
            ok: true,
            hops: [
              { hop: 1, ip: '10.0.30.1', rttMs: 0.5 },
              { hop: 2, ip: haIp.address, rttMs: 1.1 },
            ],
          },
        },
        40,
      );
  }
  for (const [ago, mbps] of [
    [60 * 20, 912],
    [60 * 14, 887],
    [60 * 8, 404],
    [60 * 2, 905],
  ] as const)
    job(
      {
        agentId: pveAgent,
        kind: 'speedtest',
        params: { kind: 'speedtest', url: 'https://speedtest.example.net/100MB.bin' },
        result: { ok: true, downBps: mbps * 1e6, bytes: 100 * 2 ** 20 },
      },
      ago,
    );

  db.transaction((tx) => {
    for (let i = 0; i < metricRows.length; i += 500)
      tx.insert(s.metrics)
        .values(metricRows.slice(i, i + 500))
        .run();
    for (let i = 0; i < rollups.length; i += 500)
      tx.insert(s.metricRollups)
        .values(rollups.slice(i, i + 500))
        .run();
    for (let i = 0; i < wan.length; i += 500)
      tx.insert(s.wanSamples)
        .values(wan.slice(i, i + 500))
        .run();
  });
}
