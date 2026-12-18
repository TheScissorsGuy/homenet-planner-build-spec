import { describe, expect, it } from 'vitest';
import {
  agentSigningString,
  computeAutofill,
  evaluateAgentAlerts,
  evaluateWanAlerts,
  formatBps,
  formatPairingCode,
  formatPrometheus,
  isAgentOnline,
  linkUtilization,
  matchHops,
  normalizePairingCode,
  relevantInterfaces,
  reportMetrics,
  rollupHourly,
  wanSampleFromProbes,
  wanSummary,
  zAgentConfig,
  zAgentReport,
  zAlertThresholds,
  type AgentAlertInput,
  type AutofillContext,
} from './agents.js';

const report = (over: Record<string, unknown> = {}) =>
  zAgentReport.parse({
    ts: '2026-01-01T12:00:00Z',
    system: {
      hostname: 'nas.home.arpa',
      os: 'Debian GNU/Linux',
      osVersion: '12',
      platform: 'linux',
      arch: 'amd64',
      vendor: 'To Be Filled By O.E.M.',
      model: 'N100 Mini',
      serial: 'SN123',
    },
    interfaces: [
      { name: 'lo', mac: '00:00:00:00:00:00', addrs: ['127.0.0.1/8'] },
      {
        name: 'eth0',
        mac: 'AA:BB:CC:00:00:01',
        up: true,
        speedMbps: 2500,
        addrs: ['192.168.20.10/24', 'fe80::1/64'],
      },
      { name: 'eth1', mac: 'aa:bb:cc:00:00:02', addrs: ['192.168.20.11/24'] },
      { name: 'docker0', mac: '02:42:ac:11:00:01', addrs: ['172.17.0.1/16'] },
    ],
    containers: [
      {
        id: '1',
        name: '/jellyfin',
        image: 'jellyfin/jellyfin:10.9',
        state: 'running',
        ports: [{ port: 8096, proto: 'tcp' }],
      },
      { id: '2', name: 'immich', image: 'immich', state: 'running' },
      { id: '3', name: 'old', image: 'x', state: 'exited' },
    ],
    certs: [
      {
        port: 443,
        commonName: 'nas.lan',
        notBefore: '2026-01-01T00:00:00Z',
        notAfter: '2026-04-01T00:00:00Z',
        fingerprint: 'AB:CD',
      },
    ],
    ...over,
  });

const ctx = (over: Partial<AutofillContext> = {}): AutofillContext => ({
  device: { hostname: 'nas', os: null, vendor: null, model: 'Old', serial: null, macs: [] },
  interfaces: [{ id: 'i1', name: 'eth0', mac: null, speedMbps: 1000 }],
  siteIps: [{ address: '192.168.20.11', deviceId: 'other' }],
  subnets: [{ id: 's20', cidr: '192.168.20.0/24' }],
  services: [{ name: 'Immich' }],
  certFingerprints: [],
  ...over,
});

describe('signing', () => {
  it('builds a canonical string', () => {
    expect(agentSigningString('post', '/api/v1/agent/report', '123', 'ab')).toBe(
      'HOMENET-AGENT-1\nPOST\n/api/v1/agent/report\n123\nab',
    );
  });
  it('normalizes pairing codes', () => {
    expect(normalizePairingCode('abcd-2345')).toBe('ABCD2345');
    expect(formatPairingCode('abcd2345')).toBe('ABCD-2345');
  });
  it('fills config defaults with the WAN probe off', () => {
    const c = zAgentConfig.parse({});
    expect(c.wanProbe).toBe(false);
    expect(c.reachability).toBe(false);
    expect(c.reportSec).toBe(60);
  });
});

describe('auto-fill', () => {
  it('skips virtual interfaces', () => {
    expect(relevantInterfaces(report().interfaces).map((i) => i.name)).toEqual(['eth0', 'eth1']);
  });

  it('proposes gaps, corrections and additions, never removals', () => {
    const items = computeAutofill(report(), ctx());
    const keys = items.map((i) => i.key);
    // hostname already matches (FQDN reduced to its first label); vendor placeholder ignored
    expect(keys.some((k) => k.startsWith('field:hostname'))).toBe(false);
    expect(keys.some((k) => k.startsWith('field:vendor'))).toBe(false);
    expect(items.find((i) => i.key.startsWith('field:os'))!.proposed).toBe('Debian GNU/Linux 12');
    expect(items.find((i) => i.key.startsWith('field:model'))).toMatchObject({
      current: 'Old',
      proposed: 'N100 Mini',
    });
    expect(items.find((i) => i.key.startsWith('field:serial'))!.proposed).toBe('SN123');
    // eth0 exists without a MAC → set its MAC; eth1 is new
    expect(items.find((i) => i.key === 'interface-mac:i1:aa:bb:cc:00:00:01')).toBeTruthy();
    expect(items.find((i) => i.key === 'interface:eth1:aa:bb:cc:00:00:02')!.data).toMatchObject({
      name: 'eth1',
    });
    // .10 is free in a planned subnet; .11 is taken; link-local and docker are ignored
    expect(items.filter((i) => i.kind === 'ip').map((i) => i.proposed)).toEqual(['192.168.20.10']);
    // running containers not yet listed (immich is, case-insensitively); exited ignored
    expect(items.filter((i) => i.kind === 'service').map((i) => i.data.name)).toEqual(['jellyfin']);
    expect(items.find((i) => i.kind === 'service')!.data.version).toBe('10.9');
    expect(items.filter((i) => i.kind === 'certificate')).toHaveLength(1);
  });

  it('proposes nothing once the record matches', () => {
    const items = computeAutofill(
      report({
        containers: [],
        certs: [],
        interfaces: [{ name: 'eth0', mac: 'aa:bb:cc:00:00:01', addrs: [] }],
      }),
      ctx({
        device: {
          hostname: 'nas',
          os: 'Debian GNU/Linux 12',
          vendor: null,
          model: 'n100 mini',
          serial: 'SN123',
          macs: [],
        },
        interfaces: [{ id: 'i1', name: 'eth0', mac: 'aa:bb:cc:00:00:01', speedMbps: 1000 }],
      }),
    );
    expect(items).toEqual([]);
  });
});

describe('agent alerts', () => {
  const t = zAlertThresholds.parse({});
  const now = Date.parse('2026-01-01T12:01:00Z');
  const base = (over: Partial<AgentAlertInput> = {}): AgentAlertInput => ({
    agentId: 'a1',
    name: 'NAS',
    deviceId: 'd1',
    reportSec: 60,
    lastSeen: '2026-01-01T12:00:00Z',
    revoked: false,
    report: report({
      metrics: { cpuPct: 10, memUsedPct: 50, disks: [{ mount: '/', totalBytes: 100, usedBytes: 95 }] },
    }),
    cpuSamples: [],
    backupWatches: [],
    ...over,
  });

  it('knows online from the last report', () => {
    expect(isAgentOnline('2026-01-01T12:00:00Z', 60, now)).toBe(true);
    expect(isAgentOnline('2026-01-01T11:50:00Z', 60, now)).toBe(false);
    expect(isAgentOnline(null, 60, now)).toBe(false);
  });

  it('raises disk alerts and an offline alert that hides the rest', () => {
    expect(evaluateAgentAlerts(base(), t, now).map((a) => a.key)).toEqual(['a1:disk:/']);
    expect(evaluateAgentAlerts(base({ lastSeen: '2026-01-01T11:00:00Z' }), t, now).map((a) => a.key)).toEqual(
      ['a1:offline'],
    );
    expect(evaluateAgentAlerts(base({ lastSeen: null }), t, now)).toEqual([]);
    expect(evaluateAgentAlerts(base({ revoked: true }), t, now)).toEqual([]);
  });

  it('needs CPU to stay high for the whole window', () => {
    const hi = report({ metrics: { cpuPct: 99 } });
    const samples = (vals: number[]) =>
      vals.map((v, i) => ({ ts: new Date(now - (vals.length - 1 - i) * 60_000).toISOString(), value: v }));
    const eleven = Array.from({ length: 11 }, () => 99);
    expect(
      evaluateAgentAlerts(base({ report: hi, cpuSamples: samples(eleven) }), t, now).map((a) => a.key),
    ).toContain('a1:cpu');
    const dip = [...eleven];
    dip[5] = 20;
    expect(
      evaluateAgentAlerts(base({ report: hi, cpuSamples: samples(dip) }), t, now).map((a) => a.key),
    ).not.toContain('a1:cpu');
    // only 3 minutes of data: not yet
    expect(
      evaluateAgentAlerts(base({ report: hi, cpuSamples: samples([99, 99, 99]) }), t, now).map((a) => a.key),
    ).not.toContain('a1:cpu');
  });

  it('flags UPS on battery and stale backups', () => {
    const r = report({
      ups: { name: 'ups1', status: 'OB DISCHRG', chargePct: 25 },
      backups: [{ name: 'nightly', path: '/b', lastModified: '2025-12-30T00:00:00Z' }],
    });
    const keys = evaluateAgentAlerts(
      base({
        report: r,
        backupWatches: [
          { name: 'nightly', maxAgeHours: 26 },
          { name: 'missing', maxAgeHours: 26 },
        ],
      }),
      t,
      now,
    ).map((a) => a.key);
    expect(keys).toEqual(['a1:ups:battery', 'a1:ups:low', 'a1:backup:nightly', 'a1:backup:missing']);
  });
});

describe('WAN', () => {
  const at = (min: number) => new Date(Date.parse('2026-01-01T00:00:00Z') + min * 60_000).toISOString();
  const up = (min: number, rtt = 20) => ({ ts: at(min), loss: 0, rttMs: rtt });
  const down = (min: number) => ({ ts: at(min), loss: 1, rttMs: null });

  it('turns probes into samples', () => {
    expect(
      wanSampleFromProbes('t', [
        { target: 'a', ok: true, rttMs: 10 },
        { target: 'b', ok: false },
      ]),
    ).toEqual({ ts: 't', loss: 0.5, rttMs: 10 });
    expect(wanSampleFromProbes('t', [])).toBeNull();
  });

  it('computes uptime and outages', () => {
    const s = wanSummary([up(0), up(1), down(2), down(3), up(4), up(5)], Date.parse(at(6)));
    expect(s.uptimePct).toBeCloseTo(66.67, 1);
    expect(s.outages).toEqual([{ start: at(2), end: at(4), durationSec: 120 }]);
    expect(s.up).toBe(true);
    expect(s.avgRttMs).toBe(20);
  });

  it('keeps an outage open while it lasts, and ends it at a data gap', () => {
    expect(wanSummary([up(0), down(1), down(2)], Date.parse(at(3))).outages).toEqual([
      { start: at(1), end: null, durationSec: 120 },
    ]);
    // agent went away for an hour after going down: outage ends at the last down sample
    expect(wanSummary([down(0), down(1), up(70)], Date.parse(at(71))).outages).toEqual([
      { start: at(0), end: at(1), durationSec: 60 },
    ]);
  });

  it('raises down, loss and latency alerts', () => {
    const t = zAlertThresholds.parse({});
    expect(evaluateWanAlerts([up(0), down(1)], t, 'Home').map((a) => a.key)).toEqual(['wan:down']);
    const lossy = [0, 1, 2, 3].map((m) => ({ ts: at(m), loss: 0.5, rttMs: 300 }));
    expect(evaluateWanAlerts(lossy, t, 'Home').map((a) => a.key)).toEqual(['wan:loss', 'wan:latency']);
    expect(evaluateWanAlerts([up(0), up(1), up(2)], t, 'Home')).toEqual([]);
  });
});

describe('metrics helpers', () => {
  it('computes utilization', () => {
    expect(linkUtilization(500e6, 100e6, 1000)).toBe(50);
    expect(linkUtilization(5e9, 0, 1000)).toBe(100);
    expect(linkUtilization(1, 1, null)).toBeNull();
    expect(formatBps(940_000_000)).toBe('940 Mb/s');
    expect(formatBps(2_500_000_000)).toBe('2.5 Gb/s');
  });

  it('rolls up by hour', () => {
    const r = rollupHourly([
      { metric: 'cpu_pct', ts: '2026-01-01T10:05:00Z', value: 10 },
      { metric: 'cpu_pct', ts: '2026-01-01T10:55:00Z', value: 30 },
      { metric: 'cpu_pct', ts: '2026-01-01T11:00:00Z', value: 5 },
    ]);
    expect(r).toEqual([
      { metric: 'cpu_pct', hour: '2026-01-01T10:00:00.000Z', avg: 20, min: 10, max: 30, count: 2 },
      { metric: 'cpu_pct', hour: '2026-01-01T11:00:00.000Z', avg: 5, min: 5, max: 5, count: 1 },
    ]);
  });

  it('names report metrics and formats Prometheus text', () => {
    const r = report({
      metrics: {
        cpuPct: 12,
        disks: [{ mount: '/', totalBytes: 200, usedBytes: 50 }],
        nets: [{ name: 'eth0', rxBps: 1, txBps: 2 }],
      },
    });
    expect(reportMetrics(r)).toEqual([
      { metric: 'cpu_pct', value: 12 },
      { metric: 'disk_pct:/', value: 25 },
      { metric: 'net_rx_bps:eth0', value: 1 },
      { metric: 'net_tx_bps:eth0', value: 2 },
    ]);
    const text = formatPrometheus([
      { metric: 'cpu_pct', value: 12, labels: { device: 'NAS "1"' } },
      { metric: 'disk_pct:/', value: 25, labels: { device: 'NAS' } },
    ]);
    expect(text).toBe(
      '# TYPE homenet_cpu_pct gauge\nhomenet_cpu_pct{device="NAS \\"1\\""} 12\n# TYPE homenet_disk_pct gauge\nhomenet_disk_pct{device="NAS",key="/"} 25\n',
    );
  });

  it('matches traceroute hops to devices', () => {
    const m = new Map([['192.168.1.1', { deviceId: 'fw', name: 'Firewall' }]]);
    expect(
      matchHops(
        [
          { hop: 1, ip: '192.168.1.1', rttMs: 1 },
          { hop: 2, ip: '', rttMs: null },
        ],
        m,
      ),
    ).toEqual([
      { hop: 1, ip: '192.168.1.1', rttMs: 1, deviceId: 'fw', name: 'Firewall' },
      { hop: 2, ip: '', rttMs: null, deviceId: null, name: null },
    ]);
  });
});
