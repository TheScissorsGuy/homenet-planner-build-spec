/**
 * The device agent's contract with the server (Phase 14), and the pure logic around it.
 *
 *  - Wire format: pairing, the signed-request scheme, the periodic report, jobs and their results.
 *    The Go agent in agent/ speaks exactly this; the server validates every request with these schemas.
 *  - Auto-fill: what a report says that the device record doesn't (shown as a diff, applied on approval).
 *  - Alert rules: thresholds over the latest report and recent samples.
 *  - WAN: uptime, latency, loss and the outage log, from probe samples.
 *  - Utilization and Prometheus formatting.
 *
 * Everything here is deterministic and unit-tested; I/O lives in the server and the agent.
 */
import { z } from 'zod';
import { cidrContains, normalizeIp, parseCidr } from './ipam.js';
import { zIntegrationBundle, zIntegrationFetchParams } from './integrations.js';
import {
  zActionParams,
  zAgentControls,
  type AgentControls,
  zConfigPullParams,
  zDiscoveryParams,
  zSweepHost,
} from './ops.js';

export const AGENT_PROTOCOL = 1;

/** Headers on every agent request after pairing. */
export const AGENT_HEADERS = {
  id: 'x-homenet-agent',
  ts: 'x-homenet-ts',
  sig: 'x-homenet-sig',
} as const;

/** A signed request older or newer than this (vs the server clock) is refused. */
export const AGENT_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * What the agent signs with its Ed25519 key: the method, the path (with query), the timestamp and
 * the SHA-256 of the body, one per line. The server checks the signature against the public key it
 * stored at pairing, so it never holds a secret that could impersonate an agent.
 */
export function agentSigningString(method: string, pathWithQuery: string, ts: string, bodySha256Hex: string) {
  return `HOMENET-AGENT-${AGENT_PROTOCOL}\n${method.toUpperCase()}\n${pathWithQuery}\n${ts}\n${bodySha256Hex}`;
}

/** And what the server signs on its replies that carry jobs (the agent pins the server key at pairing). */
export function serverSigningString(agentId: string, ts: string, bodySha256Hex: string) {
  return `HOMENET-SERVER-${AGENT_PROTOCOL}\n${agentId}\n${ts}\n${bodySha256Hex}`;
}

// ---------------------------------------------------------------------------------------------
// Config pushed to the agent
// ---------------------------------------------------------------------------------------------

const zHostPort = z.object({
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535),
});

export const zBackupWatch = z.object({
  name: z.string().trim().min(1).max(80),
  /** A file or folder whose modification time says when the backup last ran. */
  path: z.string().trim().min(1).max(500),
  maxAgeHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 90)
    .default(26),
});

export const zAgentConfig = z.object({
  /** Seconds between reports (system info, metrics, ports, services …). */
  reportSec: z.number().int().min(10).max(3600).default(60),
  /** Read the agent host's ARP cache and post MAC sightings (passive; no scanning). */
  arp: z.boolean().default(true),
  /** Read the certificates served on this host's own listening TLS ports (public part only). */
  certs: z.boolean().default(true),
  /** Read a UPS through NUT's `upsc` if it's installed. */
  nut: z.boolean().default(false),
  nutUps: z.string().trim().max(120).default(''),
  /** Backups to watch: a file/folder per job, alerting when it's older than maxAgeHours. */
  backups: z.array(zBackupWatch).max(32).default([]),
  /**
   * WAN probe: TCP connects to internet hosts each report. **Opt-in** (these are outbound calls
   * from the agent), off by default. Targets are plain host:port so no ICMP privilege is needed.
   */
  wanProbe: z.boolean().default(false),
  wanTargets: z
    .array(zHostPort)
    .min(1)
    .max(8)
    .default([
      { host: '1.1.1.1', port: 53 },
      { host: '9.9.9.9', port: 53 },
    ]),
  /** Speed test: download this URL (yours or your ISP's) every N minutes. Off when empty or 0. */
  speedTestUrl: z.string().trim().max(500).default(''),
  speedTestEveryMin: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .default(0),
  /** Ping the site's devices that have no agent, for the live status overlay. */
  reachability: z.boolean().default(false),
  /** Allow iperf3 tests against this host (the agent starts a one-shot `iperf3 -s` on demand). */
  iperfServer: z.boolean().default(false),
});
export type AgentConfig = z.infer<typeof zAgentConfig>;
export const zAgentConfigPatch = zAgentConfig.partial();

// ---------------------------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------------------------

/** One-time pairing codes: 8 characters from an unambiguous alphabet, shown as XXXX-XXXX. */
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_TTL_MIN = 30;

export function normalizePairingCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatPairingCode(code: string): string {
  const c = normalizePairingCode(code);
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

export const AGENT_PLATFORMS = ['linux', 'windows'] as const;
export const AGENT_ARCHES = ['amd64', 'arm64'] as const;

const zB64Key = z.string().regex(/^[A-Za-z0-9+/]{43}=$/, 'An Ed25519 public key, base64 (32 bytes)');

export const zAgentPairRequest = z.object({
  code: z.string().trim().min(8).max(12),
  publicKey: zB64Key,
  hostname: z.string().trim().min(1).max(253),
  platform: z.enum(AGENT_PLATFORMS),
  arch: z.string().trim().min(1).max(20),
  version: z.string().trim().min(1).max(40),
});
export type AgentPairRequest = z.infer<typeof zAgentPairRequest>;

export const zAgentPairResponse = z.object({
  agentId: z.string(),
  siteId: z.string(),
  name: z.string(),
  serverPublicKey: zB64Key,
  config: zAgentConfig,
});

export const zPairingCreate = z.object({
  siteId: z.string().min(1),
  /** Link the agent to this device straight away (else it's matched by hostname/MAC, or chosen later). */
  deviceId: z.string().min(1).nullish(),
  name: z.string().trim().max(80).nullish(),
});

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

const zBytes = z.number().nonnegative().max(1e18);
const zPct = z.number().min(0).max(100);
const str = (max = 200) => z.string().max(max);

export const zAgentSystem = z.object({
  hostname: str(253),
  os: str(120),
  osVersion: str(120).default(''),
  kernel: str(120).default(''),
  platform: z.enum(AGENT_PLATFORMS),
  arch: str(20),
  vendor: str(120).default(''),
  model: str(120).default(''),
  serial: str(120).default(''),
  cpuModel: str(200).default(''),
  cpuCores: z.number().int().min(0).max(4096).default(0),
  memTotalBytes: zBytes.default(0),
  bootTime: str(40).default(''),
  agentVersion: str(40).default(''),
});
export type AgentSystem = z.infer<typeof zAgentSystem>;

export const zAgentMetrics = z.object({
  cpuPct: zPct.nullish(),
  memUsedPct: zPct.nullish(),
  memUsedBytes: zBytes.nullish(),
  load1: z.number().min(0).max(1e6).nullish(),
  tempC: z.number().min(-50).max(200).nullish(),
  disks: z
    .array(z.object({ mount: str(300), totalBytes: zBytes, usedBytes: zBytes }))
    .max(64)
    .default([]),
  nets: z
    .array(
      z.object({
        name: str(80),
        rxBps: z.number().nonnegative(),
        txBps: z.number().nonnegative(),
      }),
    )
    .max(128)
    .default([]),
});
export type AgentMetrics = z.infer<typeof zAgentMetrics>;

export const zAgentInterface = z.object({
  name: str(80),
  mac: str(17).default(''),
  mtu: z.number().int().min(0).max(65536).default(0),
  up: z.boolean().default(false),
  speedMbps: z.number().int().min(0).max(1_000_000).nullish(),
  /** Addresses with prefix length, e.g. 192.168.10.5/24. */
  addrs: z.array(str(64)).max(64).default([]),
});
export type AgentInterface = z.infer<typeof zAgentInterface>;

export const zAgentListening = z.object({
  proto: z.enum(['tcp', 'udp']),
  port: z.number().int().min(1).max(65535),
  address: str(64).default(''),
  process: str(120).default(''),
});

export const zAgentContainer = z.object({
  id: str(80),
  name: str(200),
  image: str(300).default(''),
  state: str(40).default(''),
  ports: z
    .array(z.object({ port: z.number().int().min(1).max(65535), proto: z.enum(['tcp', 'udp']) }))
    .max(64)
    .default([]),
});

export const zAgentCert = z.object({
  port: z.number().int().min(1).max(65535),
  commonName: str(253),
  sans: z.array(str(253)).max(100).default([]),
  issuer: str(300).default(''),
  notBefore: str(40),
  notAfter: str(40),
  fingerprint: str(100),
});
export type AgentCert = z.infer<typeof zAgentCert>;

export const zProbe = z.object({
  target: str(260),
  ok: z.boolean(),
  rttMs: z.number().min(0).max(120_000).nullish(),
});
export type Probe = z.infer<typeof zProbe>;

export const zAgentReport = z.object({
  ts: z.string().datetime({ offset: true }),
  system: zAgentSystem,
  metrics: zAgentMetrics.default({ disks: [], nets: [] }),
  interfaces: z.array(zAgentInterface).max(128).default([]),
  listening: z.array(zAgentListening).max(512).default([]),
  services: z
    .array(z.object({ name: str(200), state: str(40) }))
    .max(1000)
    .default([]),
  containers: z.array(zAgentContainer).max(500).default([]),
  arp: z
    .array(z.object({ ip: str(64), mac: str(17) }))
    .max(4096)
    .default([]),
  certs: z.array(zAgentCert).max(64).default([]),
  ups: z
    .object({
      name: str(120),
      status: str(60),
      chargePct: zPct.nullish(),
      runtimeSec: z.number().min(0).nullish(),
      loadPct: z.number().min(0).max(1000).nullish(),
    })
    .nullish(),
  backups: z
    .array(z.object({ name: str(80), path: str(500), lastModified: str(40).nullish() }))
    .max(32)
    .default([]),
  /** One probe per WAN target per report (opt-in). */
  wan: z.array(zProbe).max(16).default([]),
  /** Reachability of other devices, by IP (opt-in). */
  reach: z.array(zProbe).max(1024).default([]),
  /** What the host's local actions.json allows (Phase 15). Absent/null: control isn't set up. */
  controls: zAgentControls.nullish(),
});
export type AgentReport = z.infer<typeof zAgentReport>;
export type AgentReportInput = z.input<typeof zAgentReport>;

/** What the server sends back to a report or a poll: config changes, check targets and jobs. */
export const zAgentPollResponse = z.object({
  config: zAgentConfig,
  reachTargets: z.array(z.string()).max(1024).default([]),
  jobs: z.array(z.lazy(() => zAgentJob)).default([]),
});

// ---------------------------------------------------------------------------------------------
// Jobs: iperf3, traceroute, speed test
// ---------------------------------------------------------------------------------------------

export const AGENT_JOB_KINDS = [
  'iperf3',
  'iperf3-server',
  'traceroute',
  'speedtest',
  'action',
  'discovery',
  'config-pull',
  'integration-fetch',
] as const;
export type AgentJobKind = (typeof AGENT_JOB_KINDS)[number];

export const zJobParams = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('iperf3'),
    host: str(253),
    port: z.number().int().min(1).max(65535).default(5201),
    seconds: z.number().int().min(1).max(60).default(10),
    reverse: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('iperf3-server'),
    port: z.number().int().min(1).max(65535).default(5201),
  }),
  z.object({
    kind: z.literal('traceroute'),
    target: str(253),
    maxHops: z.number().int().min(1).max(64).default(20),
  }),
  z.object({ kind: z.literal('speedtest'), url: str(500) }),
  // Phase 15: control & ops (see ops.ts).
  zActionParams,
  zDiscoveryParams,
  zConfigPullParams,
  // Phase 16: integrations (see integrations.ts).
  zIntegrationFetchParams,
]);
export type JobParams = z.infer<typeof zJobParams>;

export const zAgentJob = z.object({ id: z.string(), params: zJobParams });
export type AgentJob = z.infer<typeof zAgentJob>;

export const zTraceHop = z.object({
  hop: z.number().int().min(1).max(64),
  ip: str(64).default(''),
  rttMs: z.number().min(0).nullish(),
});
export type TraceHop = z.infer<typeof zTraceHop>;

export const zJobResult = z.object({
  ok: z.boolean(),
  error: str(1000).nullish(),
  /** iperf3 client: bits per second measured at the receiver and the sender. */
  receivedBps: z.number().nonnegative().nullish(),
  sentBps: z.number().nonnegative().nullish(),
  retransmits: z.number().int().nonnegative().nullish(),
  hops: z.array(zTraceHop).max(64).nullish(),
  /** Speed test. */
  downBps: z.number().nonnegative().nullish(),
  bytes: z.number().nonnegative().nullish(),
  /** Action: a short line of output (exit status, `systemctl` message). */
  output: str(2000).nullish(),
  /** Discovery sweep. */
  hosts: z.array(zSweepHost).max(4096).nullish(),
  /** Config pull: the masked config, and the SSH host key / TLS certificate SHA-256 seen. */
  config: z.string().max(4_000_000).nullish(),
  fingerprint: str(200).nullish(),
  /** Integration fetch: each request's response, masked on the host. Not stored with the job. */
  bundle: zIntegrationBundle.nullish(),
});
export type JobResult = z.infer<typeof zJobResult>;

/** A throughput test as the user asks for it: from one agent to another. */
export const zThroughputRequest = z.object({
  fromAgentId: z.string().min(1),
  toAgentId: z.string().min(1),
  seconds: z.number().int().min(1).max(60).default(10),
  reverse: z.boolean().default(false),
});

export const zTracerouteRequest = z.object({
  agentId: z.string().min(1),
  /** A device id (its first IP is used) or an IP/host name. */
  target: z.string().trim().min(1).max(253),
});

// ---------------------------------------------------------------------------------------------
// Auto-fill: report vs device record
// ---------------------------------------------------------------------------------------------

export type AutofillKind = 'field' | 'mac' | 'interface' | 'ip' | 'service' | 'certificate';

export interface AutofillItem {
  /** Stable across reports, so "ignore" sticks until the value itself changes. */
  key: string;
  kind: AutofillKind;
  label: string;
  current: string | null;
  proposed: string;
  /** What applying it writes (interpreted by the server). */
  data: Record<string, unknown>;
}

export interface AutofillDevice {
  hostname: string | null;
  os: string | null;
  vendor: string | null;
  model: string | null;
  serial: string | null;
  macs: string[];
}

export interface AutofillContext {
  device: AutofillDevice;
  interfaces: Array<{ id: string; name: string; mac: string | null; speedMbps: number | null }>;
  /** Addresses already assigned anywhere on the site (so we don't propose a duplicate). */
  siteIps: Array<{ address: string; deviceId: string | null }>;
  subnets: Array<{ id: string; cidr: string }>;
  /** Services hosted on this device, by name (case-insensitive match). */
  services: Array<{ name: string }>;
  /** Certificates by fingerprint already recorded on the site. */
  certFingerprints: string[];
}

const SKIP_IFACE =
  /^(lo|lo\d*|docker\d*|br-[0-9a-f]+|veth.*|virbr\d*|tun\d*|tap.*|wg\d*|zt.*|tailscale\d*|cni\d*|flannel.*|kube.*|vEthernet.*|Loopback.*|isatap.*|Teredo.*)$/i;

/** Interfaces worth recording: physical-looking, with a real MAC. */
export function relevantInterfaces(ifs: AgentInterface[]): AgentInterface[] {
  return ifs.filter(
    (i) =>
      !SKIP_IFACE.test(i.name) &&
      /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(i.mac) &&
      i.mac !== '00:00:00:00:00:00',
  );
}

const clean = (s: string | null | undefined) => (s ?? '').trim();
/** DMI placeholders that mean "unknown". */
const JUNK =
  /^(to be filled.*|default string|system (product|serial|manufacturer).*|none|n\/a|0+|123456789|not specified|o\.e\.m\.)$/i;
const useful = (s: string | null | undefined) => {
  const v = clean(s);
  return v && !JUNK.test(v) ? v : '';
};

function hostnameLabel(h: string): string {
  // Device hostnames are a single label (the FQDN belongs to DNS).
  const first = h.split('.')[0] ?? '';
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(first) && first.length <= 63 ? first : '';
}

export function osLabel(sys: Pick<AgentSystem, 'os' | 'osVersion'>): string {
  const os = clean(sys.os);
  const v = clean(sys.osVersion);
  return (v && !os.includes(v) ? `${os} ${v}` : os).slice(0, 80);
}

/**
 * The differences between what the agent sees and what the plan says, as approvable items. It only
 * proposes filling gaps or adding things, plus a correction when a scalar field disagrees; it never
 * proposes deleting anything (a missing interface might just be down or unplugged).
 */
export function computeAutofill(report: AgentReport, ctx: AutofillContext): AutofillItem[] {
  const out: AutofillItem[] = [];
  const sys = report.system;
  const field = (name: keyof AutofillDevice & string, label: string, value: string) => {
    if (!value) return;
    const cur = (ctx.device[name] as string | null) ?? null;
    if ((cur ?? '').trim().toLowerCase() === value.toLowerCase()) return;
    out.push({
      key: `field:${name}:${value.toLowerCase()}`,
      kind: 'field',
      label,
      current: cur,
      proposed: value,
      data: { field: name, value },
    });
  };
  field('hostname', 'Hostname', hostnameLabel(sys.hostname));
  field('os', 'Operating system', osLabel(sys));
  field('vendor', 'Vendor', useful(sys.vendor).slice(0, 80));
  field('model', 'Model', useful(sys.model).slice(0, 80));
  field('serial', 'Serial', useful(sys.serial).slice(0, 80));

  const ifs = relevantInterfaces(report.interfaces);
  const knownMacs = new Set([
    ...ctx.device.macs.map((m) => m.toLowerCase()),
    ...ctx.interfaces.map((i) => (i.mac ?? '').toLowerCase()).filter(Boolean),
  ]);
  const byName = new Map(ctx.interfaces.map((i) => [i.name.toLowerCase(), i]));
  for (const i of ifs) {
    const mac = i.mac.toLowerCase();
    const existing = byName.get(i.name.toLowerCase());
    if (!existing) {
      out.push({
        key: `interface:${i.name.toLowerCase()}:${mac}`,
        kind: 'interface',
        label: `Port ${i.name}`,
        current: null,
        proposed: [mac, i.speedMbps ? `${i.speedMbps} Mb/s` : ''].filter(Boolean).join(', '),
        data: { name: i.name.slice(0, 40), mac, speedMbps: i.speedMbps || null },
      });
    } else if (!existing.mac || existing.mac.toLowerCase() !== mac) {
      out.push({
        key: `interface-mac:${existing.id}:${mac}`,
        kind: 'interface',
        label: `MAC of ${existing.name}`,
        current: existing.mac,
        proposed: mac,
        data: { interfaceId: existing.id, mac },
      });
    } else if (!knownMacs.has(mac)) {
      out.push({
        key: `mac:${mac}`,
        kind: 'mac',
        label: 'MAC address',
        current: null,
        proposed: mac,
        data: { mac },
      });
    }
  }

  const taken = new Map(ctx.siteIps.map((x) => [normalizeIp(x.address) ?? x.address, x.deviceId]));
  for (const i of ifs) {
    for (const a of i.addrs) {
      const ip = normalizeIp(a.split('/')[0] ?? '');
      if (!ip || (ip.includes(':') && ip.toLowerCase().startsWith('fe80'))) continue;
      if (taken.has(ip)) continue;
      const subnet = ctx.subnets.find((s) => parseCidr(s.cidr) && cidrContains(s.cidr, ip));
      if (!subnet) continue; // only addresses inside a planned subnet are worth recording
      out.push({
        key: `ip:${ip}`,
        kind: 'ip',
        label: `IP on ${i.name}`,
        current: null,
        proposed: ip,
        data: { address: ip, subnetId: subnet.id, interfaceName: i.name },
      });
    }
  }

  const haveSvc = new Set(ctx.services.map((s) => s.name.trim().toLowerCase()));
  for (const c of report.containers) {
    const name = c.name.replace(/^\//, '').slice(0, 80);
    if (!name || haveSvc.has(name.toLowerCase()) || c.state !== 'running') continue;
    out.push({
      key: `service:container:${name.toLowerCase()}`,
      kind: 'service',
      label: 'Container',
      current: null,
      proposed: c.image ? `${name} (${c.image})` : name,
      data: {
        name,
        kind: 'container',
        version: c.image.includes(':') ? c.image.split(':').pop()!.slice(0, 40) : null,
        ports: c.ports.map((p) => ({ port: p.port, protocol: p.proto })),
      },
    });
  }

  const haveFp = new Set(ctx.certFingerprints.map((f) => f.toLowerCase()));
  for (const c of report.certs) {
    if (haveFp.has(c.fingerprint.toLowerCase())) continue;
    out.push({
      key: `cert:${c.fingerprint.toLowerCase()}`,
      kind: 'certificate',
      label: `Certificate on port ${c.port}`,
      current: null,
      proposed: `${c.commonName || c.sans[0] || '(no name)'}, expires ${c.notAfter.slice(0, 10)}`,
      data: { ...c },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Alert rules
// ---------------------------------------------------------------------------------------------

export const zAlertThresholds = z.object({
  /** An agent with no report for this many report intervals is offline (min 3 minutes). */
  offlineIntervals: z.number().int().min(2).max(100).default(3),
  cpuPct: z.number().min(1).max(100).default(90),
  /** CPU must stay high for this long before it alerts. */
  cpuSustainMin: z.number().int().min(0).max(240).default(10),
  memPct: z.number().min(1).max(100).default(95),
  diskPct: z.number().min(1).max(100).default(90),
  tempC: z.number().min(20).max(150).default(85),
  wanLossPct: z.number().min(1).max(100).default(20),
  wanLatencyMs: z.number().min(1).max(10_000).default(150),
  upsChargePct: z.number().min(1).max(100).default(30),
});
export type AlertThresholds = z.infer<typeof zAlertThresholds>;

export interface AgentAlertInput {
  agentId: string;
  name: string;
  deviceId: string | null;
  reportSec: number;
  lastSeen: string | null;
  revoked: boolean;
  report: AgentReport | null;
  /** CPU samples (ts, value) over the sustain window, oldest first. */
  cpuSamples: Array<{ ts: string; value: number }>;
  backupWatches: Array<{ name: string; maxAgeHours: number }>;
}

export interface LiveAlert {
  /** Stable for the condition: the alert resolves when the key stops appearing. */
  key: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  agentId: string;
  deviceId: string | null;
}

export function isAgentOnline(
  lastSeen: string | null,
  reportSec: number,
  now: number,
  intervals = 3,
): boolean {
  if (!lastSeen) return false;
  const limit = Math.max(intervals * reportSec * 1000, 180_000);
  return now - Date.parse(lastSeen) <= limit;
}

const pct = (n: number) => `${Math.round(n)}%`;

/** The live alerts for one agent right now. Offline suppresses the rest (its data is stale). */
export function evaluateAgentAlerts(a: AgentAlertInput, t: AlertThresholds, now: number): LiveAlert[] {
  if (a.revoked) return [];
  const out: LiveAlert[] = [];
  const add = (key: string, severity: LiveAlert['severity'], message: string) =>
    out.push({ key: `${a.agentId}:${key}`, severity, message, agentId: a.agentId, deviceId: a.deviceId });
  if (!a.lastSeen) return out; // never reported: pending, not offline
  if (!isAgentOnline(a.lastSeen, a.reportSec, now, t.offlineIntervals)) {
    add('offline', 'error', `${a.name}: agent offline since ${a.lastSeen.slice(0, 16).replace('T', ' ')}`);
    return out;
  }
  const r = a.report;
  if (!r) return out;
  const m = r.metrics;
  // CPU: every sample in the sustain window above the threshold, and the window actually covered.
  const since = now - t.cpuSustainMin * 60_000;
  const win = a.cpuSamples.filter((s) => Date.parse(s.ts) >= since);
  const covered =
    t.cpuSustainMin === 0 ||
    (a.cpuSamples.length > 0 && Date.parse(a.cpuSamples[0]!.ts) <= since + a.reportSec * 1000);
  if (m.cpuPct != null && m.cpuPct >= t.cpuPct && covered && win.every((s) => s.value >= t.cpuPct))
    add('cpu', 'warning', `${a.name}: CPU at ${pct(m.cpuPct)} for ${t.cpuSustainMin}+ min`);
  if (m.memUsedPct != null && m.memUsedPct >= t.memPct)
    add('mem', 'warning', `${a.name}: memory at ${pct(m.memUsedPct)}`);
  for (const d of m.disks) {
    if (d.totalBytes <= 0) continue;
    const used = (d.usedBytes / d.totalBytes) * 100;
    if (used >= t.diskPct)
      add(
        `disk:${d.mount}`,
        used >= 98 ? 'error' : 'warning',
        `${a.name}: disk ${d.mount} is ${pct(used)} full`,
      );
  }
  if (m.tempC != null && m.tempC >= t.tempC)
    add('temp', 'warning', `${a.name}: temperature ${Math.round(m.tempC)} °C`);
  if (r.ups) {
    const onBatt = /\bOB\b/.test(r.ups.status);
    if (onBatt) add('ups:battery', 'warning', `${r.ups.name}: on battery`);
    if (r.ups.chargePct != null && r.ups.chargePct <= t.upsChargePct)
      add('ups:low', 'error', `${r.ups.name}: battery at ${pct(r.ups.chargePct)}`);
  }
  for (const w of a.backupWatches) {
    const b = r.backups.find((x) => x.name === w.name);
    const last = b?.lastModified ? Date.parse(b.lastModified) : NaN;
    if (Number.isNaN(last)) add(`backup:${w.name}`, 'warning', `${a.name}: backup "${w.name}" not found`);
    else if (now - last > w.maxAgeHours * 3_600_000)
      add(
        `backup:${w.name}`,
        'warning',
        `${a.name}: backup "${w.name}" last ran ${Math.round((now - last) / 3_600_000)} h ago`,
      );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// WAN
// ---------------------------------------------------------------------------------------------

/** One WAN sample: all targets probed once. Up when any target answered. */
export interface WanSample {
  ts: string;
  /** Fraction of targets that failed, 0..1. */
  loss: number;
  /** Mean RTT of the targets that answered (ms), null when none did. */
  rttMs: number | null;
}

export function wanSampleFromProbes(ts: string, probes: Probe[]): WanSample | null {
  if (!probes.length) return null;
  const ok = probes.filter((p) => p.ok);
  const rtts = ok.map((p) => p.rttMs).filter((x): x is number => x != null);
  return {
    ts,
    loss: 1 - ok.length / probes.length,
    rttMs: rtts.length ? rtts.reduce((a, b) => a + b, 0) / rtts.length : null,
  };
}

export interface Outage {
  start: string;
  /** Null while it's still going on. */
  end: string | null;
  durationSec: number;
}

export interface WanSummary {
  samples: number;
  uptimePct: number | null;
  avgRttMs: number | null;
  p95RttMs: number | null;
  avgLossPct: number | null;
  outages: Outage[];
  /** Current state from the newest sample. */
  up: boolean | null;
}

/**
 * Summarise samples (any order). A sample with loss 1 is "down"; consecutive down samples form one
 * outage, which starts at the first down sample and ends at the next up one. A gap longer than
 * `maxGapSec` (no data, e.g. the agent was off) ends an outage at the last down sample instead.
 */
export function wanSummary(input: WanSample[], now: number, maxGapSec = 600): WanSummary {
  const s = [...input].sort((a, b) => a.ts.localeCompare(b.ts));
  if (!s.length)
    return {
      samples: 0,
      uptimePct: null,
      avgRttMs: null,
      p95RttMs: null,
      avgLossPct: null,
      outages: [],
      up: null,
    };
  const up = s.filter((x) => x.loss < 1);
  const rtts = up
    .map((x) => x.rttMs)
    .filter((x): x is number => x != null)
    .sort((a, b) => a - b);
  const outages: Outage[] = [];
  let open: { start: string; last: string } | null = null;
  const close = (end: string, ongoing = false) => {
    if (!open) return;
    const dur = Math.max(0, (Date.parse(end) - Date.parse(open.start)) / 1000);
    outages.push({ start: open.start, end: ongoing ? null : end, durationSec: Math.round(dur) });
    open = null;
  };
  let prev: WanSample | null = null;
  for (const x of s) {
    if (open && prev && (Date.parse(x.ts) - Date.parse(prev.ts)) / 1000 > maxGapSec) close(prev.ts);
    if (x.loss >= 1) {
      if (!open) open = { start: x.ts, last: x.ts };
      else open.last = x.ts;
    } else if (open) close(x.ts);
    prev = x;
  }
  if (open) {
    const o = open as { start: string; last: string };
    const stale = (now - Date.parse(o.last)) / 1000 > maxGapSec;
    if (stale) close(o.last);
    else close(new Date(now).toISOString(), true);
  }
  return {
    samples: s.length,
    uptimePct: (up.length / s.length) * 100,
    avgRttMs: rtts.length ? rtts.reduce((a, b) => a + b, 0) / rtts.length : null,
    p95RttMs: rtts.length ? rtts[Math.min(rtts.length - 1, Math.ceil(rtts.length * 0.95) - 1)]! : null,
    avgLossPct: (s.reduce((a, x) => a + x.loss, 0) / s.length) * 100,
    outages,
    up: s[s.length - 1]!.loss < 1,
  };
}

/** WAN alerts from the newest samples (down now; or loss/latency high over the last few). */
export function evaluateWanAlerts(
  recent: WanSample[],
  t: AlertThresholds,
  siteName: string,
): Array<Omit<LiveAlert, 'agentId' | 'deviceId'>> {
  const s = [...recent].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-5);
  if (!s.length) return [];
  const last = s[s.length - 1]!;
  if (last.loss >= 1) return [{ key: 'wan:down', severity: 'error', message: `${siteName}: internet down` }];
  const out: Array<Omit<LiveAlert, 'agentId' | 'deviceId'>> = [];
  if (s.length >= 3) {
    const loss = (s.reduce((a, x) => a + x.loss, 0) / s.length) * 100;
    if (loss >= t.wanLossPct)
      out.push({
        key: 'wan:loss',
        severity: 'warning',
        message: `${siteName}: ${Math.round(loss)}% packet loss to the internet`,
      });
    const rtts = s.map((x) => x.rttMs).filter((x): x is number => x != null);
    const avg = rtts.length ? rtts.reduce((a, b) => a + b, 0) / rtts.length : 0;
    if (rtts.length >= 3 && avg >= t.wanLatencyMs)
      out.push({
        key: 'wan:latency',
        severity: 'warning',
        message: `${siteName}: internet latency ${Math.round(avg)} ms`,
      });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Utilization, rollups, Prometheus
// ---------------------------------------------------------------------------------------------

/** Link load as a percentage of its speed (max of the two directions). */
export function linkUtilization(
  rxBps: number,
  txBps: number,
  speedMbps: number | null | undefined,
): number | null {
  if (!speedMbps || speedMbps <= 0) return null;
  return Math.min(100, (Math.max(rxBps, txBps) / (speedMbps * 1e6)) * 100);
}

export function utilizationTone(p: number | null): 'idle' | 'ok' | 'busy' | 'hot' | 'unknown' {
  if (p == null) return 'unknown';
  if (p < 1) return 'idle';
  if (p < 50) return 'ok';
  if (p < 80) return 'busy';
  return 'hot';
}

/** Bits per second → "940 Mb/s". */
export function formatBps(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps)) return '—';
  const units = ['b/s', 'kb/s', 'Mb/s', 'Gb/s', 'Tb/s'];
  let v = bps;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Hourly buckets (UTC): the mean, min and max per metric per hour. */
export function rollupHourly(samples: Array<{ metric: string; ts: string; value: number }>) {
  const buckets = new Map<
    string,
    { metric: string; hour: string; sum: number; n: number; min: number; max: number }
  >();
  for (const s of samples) {
    const hour = `${s.ts.slice(0, 13)}:00:00.000Z`;
    const k = `${s.metric}|${hour}`;
    const b = buckets.get(k);
    if (b) {
      b.sum += s.value;
      b.n++;
      b.min = Math.min(b.min, s.value);
      b.max = Math.max(b.max, s.value);
    } else buckets.set(k, { metric: s.metric, hour, sum: s.value, n: 1, min: s.value, max: s.value });
  }
  return [...buckets.values()].map((b) => ({
    metric: b.metric,
    hour: b.hour,
    avg: b.sum / b.n,
    min: b.min,
    max: b.max,
    count: b.n,
  }));
}

/** The metric names the server stores from a report (per-disk and per-NIC ones carry a suffix). */
export function reportMetrics(r: AgentReport): Array<{ metric: string; value: number }> {
  const out: Array<{ metric: string; value: number }> = [];
  const m = r.metrics;
  if (m.cpuPct != null) out.push({ metric: 'cpu_pct', value: m.cpuPct });
  if (m.memUsedPct != null) out.push({ metric: 'mem_pct', value: m.memUsedPct });
  if (m.load1 != null) out.push({ metric: 'load1', value: m.load1 });
  if (m.tempC != null) out.push({ metric: 'temp_c', value: m.tempC });
  for (const d of m.disks)
    if (d.totalBytes > 0)
      out.push({ metric: `disk_pct:${d.mount}`, value: (d.usedBytes / d.totalBytes) * 100 });
  for (const n of m.nets) {
    out.push({ metric: `net_rx_bps:${n.name}`, value: n.rxBps });
    out.push({ metric: `net_tx_bps:${n.name}`, value: n.txBps });
  }
  if (r.ups?.chargePct != null) out.push({ metric: 'ups_charge_pct', value: r.ups.chargePct });
  if (r.ups?.loadPct != null) out.push({ metric: 'ups_load_pct', value: r.ups.loadPct });
  if (r.ups?.runtimeSec != null) out.push({ metric: 'ups_runtime_sec', value: r.ups.runtimeSec });
  return out;
}

const promEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

/**
 * Prometheus text exposition for the latest values. `metric` names like "disk_pct:/var" become
 * homenet_disk_pct{...,key="/var"}.
 */
export function formatPrometheus(
  rows: Array<{ metric: string; value: number; labels: Record<string, string> }>,
): string {
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    const [base, key] = r.metric.split(/:(.*)/s) as [string, string | undefined];
    const name = `homenet_${base.replace(/[^a-zA-Z0-9_]/g, '_')}`;
    const labels = { ...r.labels, ...(key ? { key } : {}) };
    const l = Object.entries(labels)
      .map(([k, v]) => `${k}="${promEscape(v)}"`)
      .join(',');
    const line = `${name}${l ? `{${l}}` : ''} ${Number.isFinite(r.value) ? r.value : 'NaN'}`;
    (groups.get(name) ?? groups.set(name, []).get(name)!).push(line);
  }
  return (
    [...groups.entries()].map(([n, lines]) => `# TYPE ${n} gauge\n${lines.join('\n')}`).join('\n') + '\n'
  );
}

/** Match traceroute hops to planned devices by IP. */
export function matchHops(
  hops: TraceHop[],
  ipToDevice: Map<string, { deviceId: string; name: string }>,
): Array<TraceHop & { deviceId: string | null; name: string | null }> {
  return hops.map((h) => {
    const d = h.ip ? ipToDevice.get(normalizeIp(h.ip) ?? h.ip) : undefined;
    return { ...h, deviceId: d?.deviceId ?? null, name: d?.name ?? null };
  });
}

// ---------------------------------------------------------------------------------------------
// Notifications (alert delivery) — settings shape
// ---------------------------------------------------------------------------------------------

export const NOTIFY_CHANNELS = ['ntfy', 'gotify', 'webhook', 'smtp'] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

/**
 * Where alerts go besides the bell. Every channel is off by default. Tokens/passwords are **not**
 * stored (§1): ntfy/Gotify/webhooks that need a token take it from an environment variable named
 * here (`tokenEnv`), and SMTP auth likewise (`passwordEnv`).
 */
export const zNotifySettings = z.object({
  minSeverity: z.enum(['info', 'warning', 'error']).default('warning'),
  /** Also notify when an alert resolves. */
  resolved: z.boolean().default(true),
  ntfy: z
    .object({
      enabled: z.boolean().default(false),
      url: z.string().trim().max(500).default(''), // e.g. http://ntfy.lan/homenet
      tokenEnv: z.string().trim().max(80).default(''),
    })
    .default({ enabled: false, url: '', tokenEnv: '' }),
  gotify: z
    .object({
      enabled: z.boolean().default(false),
      url: z.string().trim().max(500).default(''), // e.g. http://gotify.lan
      tokenEnv: z.string().trim().max(80).default(''),
    })
    .default({ enabled: false, url: '', tokenEnv: '' }),
  webhook: z
    .object({
      enabled: z.boolean().default(false),
      url: z.string().trim().max(500).default(''),
      tokenEnv: z.string().trim().max(80).default(''),
    })
    .default({ enabled: false, url: '', tokenEnv: '' }),
  smtp: z
    .object({
      enabled: z.boolean().default(false),
      host: z.string().trim().max(253).default(''),
      port: z.number().int().min(1).max(65535).default(587),
      secure: z.boolean().default(false),
      username: z.string().trim().max(200).default(''),
      passwordEnv: z.string().trim().max(80).default(''),
      from: z.string().trim().max(200).default(''),
      to: z.string().trim().max(500).default(''),
    })
    .default({
      enabled: false,
      host: '',
      port: 587,
      secure: false,
      username: '',
      passwordEnv: '',
      from: '',
      to: '',
    }),
});
export type NotifySettings = z.infer<typeof zNotifySettings>;

/** Monitoring settings (global): retention, Prometheus endpoint, thresholds. */
export const zMonitoringSettings = z.object({
  /** Raw samples are kept this many days; hourly rollups for rollupDays. */
  retentionDays: z.number().int().min(1).max(365).default(14),
  rollupDays: z.number().int().min(7).max(3650).default(365),
  /** Serve /metrics for Prometheus. Off by default; unauthenticated when on (LAN scraping). */
  prometheus: z.boolean().default(false),
  thresholds: zAlertThresholds.default(zAlertThresholds.parse({})),
});
export type MonitoringSettings = z.infer<typeof zMonitoringSettings>;

// ---------------------------------------------------------------------------------------------
// API views (what the app reads)
// ---------------------------------------------------------------------------------------------

export type AgentStatus = 'online' | 'offline' | 'pending' | 'revoked';

/** One agent as listed: its row plus a summary of its latest report (never its public key). */
export interface AgentView {
  id: string;
  siteId: string;
  deviceId: string | null;
  deviceName: string | null;
  name: string;
  hostname: string | null;
  platform: string | null;
  arch: string | null;
  version: string | null;
  status: AgentStatus;
  lastSeen: string | null;
  config: AgentConfig;
  /** Control actions are allowed from the server's side (Phase 15; off by default). */
  controlEnabled: boolean;
  /** What the host's actions.json allows, as last reported; null when control isn't set up there. */
  controls: AgentControls | null;
  createdAt: string;
  summary: {
    cpuPct: number | null;
    memPct: number | null;
    diskPct: number | null;
    tempC: number | null;
    uptimeSince: string | null;
    os: string | null;
  } | null;
  autofillCount: number;
}

export interface AgentDetail extends AgentView {
  report: AgentReport | null;
  reportAt: string | null;
  autofill: AutofillItem[];
}

export interface AgentPairing {
  id: string;
  name: string | null;
  deviceId: string | null;
  expiresAt: string;
  createdBy: string | null;
  createdAt: string;
}

export interface AgentPairingCreated {
  id: string;
  code: string;
  expiresAt: string;
}

export interface AgentDownloads {
  binaries: Array<{ name: string; available: boolean; size?: number; sha256?: string; url?: string }>;
  scripts: Array<{ name: string; available: boolean; url: string }>;
}

export interface AgentJobView {
  id: string;
  kind: AgentJobKind;
  status: 'queued' | 'sent' | 'done' | 'failed' | 'expired';
  params: JobParams;
  result: JobResult | null;
  agentId: string;
  agentName: string | null;
  deviceId: string | null;
  peerAgentId: string | null;
  peerName: string | null;
  peerDeviceId: string | null;
  hops: Array<TraceHop & { deviceId: string | null; name: string | null }> | null;
  requestedBy: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface LiveDeviceStatus {
  state: 'up' | 'down';
  source: 'agent' | 'probe';
  rttMs: number | null;
  by: string;
}

export interface LiveLinkUtil {
  pct: number | null;
  rxBps: number;
  txBps: number;
  speedMbps: number | null;
  via: string;
}

export interface MonitorLive {
  devices: Record<string, LiveDeviceStatus>;
  links: Record<string, LiveLinkUtil>;
  agents: number;
  online: number;
  at: string;
}

export interface MetricSeriesResponse {
  resolution: 'raw' | 'hour';
  series: Array<{ metric: string; points: Array<[string, number]> }>;
}

export interface WanView {
  hours: number;
  summary: WanSummary;
  chart: Array<{ ts: string; lossPct: number; rttMs: number | null }>;
  probing: Array<{ id: string; name: string; targets: AgentConfig['wanTargets'] }>;
  speedtests: AgentJobView[];
}
