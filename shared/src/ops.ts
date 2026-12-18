/**
 * Agent control & operations (Phase 15): the contracts and the pure logic behind
 *
 *  - Control: an allowlist of named actions (restart a service or container, reboot, Wake-on-LAN,
 *    graceful shutdown, pre-approved scripts by id). The agent's own `actions.json` is the
 *    authority; the server checks the same list (as the agent reports it) before queueing a job.
 *  - Discovery: an opt-in ping/ARP/mDNS sweep of private subnets, feeding an approval queue.
 *  - Config backups (Oxidized-style): pull presets, secret masking, normalization and a line diff.
 *  - The power-loss playbook: shutdown and boot order in stages, and its run state machine.
 *  - Backup coverage (3-2-1), maintenance windows and incident helpers.
 *
 * Nothing here holds a secret. Config pulls name a *credential reference*, a key in the agent
 * host's local credentials file; the server never sees the value (§1).
 */
import { z } from 'zod';
import type { DeviceType } from './enums.js';
import type { DiscoveredHost } from './importers.js';
import { addressScope, parseCidr } from './ipam.js';
import { zId, zNullableStr, toPatch } from './schemas/common.js';
import { normalizeMac } from './security.js';

const str = (max = 200) => z.string().max(max);
const zName = z.string().trim().min(1).max(200);
const zIso = z.string().datetime({ offset: true });

// =============================================================================================
// Control: the action allowlist
// =============================================================================================

export const AGENT_ACTIONS = [
  'restart-service',
  'restart-container',
  'reboot',
  'shutdown',
  'wol',
  'script',
] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

export const AGENT_ACTION_LABELS: Record<AgentAction, string> = {
  'restart-service': 'Restart service',
  'restart-container': 'Restart container',
  reboot: 'Reboot',
  shutdown: 'Graceful shutdown',
  wol: 'Wake-on-LAN',
  script: 'Run pre-approved script',
};

/** Script ids and credential names: short, plain identifiers. */
export const zLocalId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'Letters, digits, dot, dash and underscore');

/**
 * What the agent's local `actions.json` allows, as the agent reports it. Names only: script
 * paths and credential values stay on the host. `null` in a report means control isn't set up.
 */
export const zAgentControls = z.object({
  reboot: z.boolean().default(false),
  shutdown: z.boolean().default(false),
  wol: z.boolean().default(false),
  /** Service (systemd unit / Windows service) names; `*` allows any. */
  services: z.array(str(200)).max(200).default([]),
  /** Docker container names; `*` allows any. */
  containers: z.array(str(200)).max(200).default([]),
  scripts: z
    .array(z.object({ id: zLocalId, label: str(120).default('') }))
    .max(64)
    .default([]),
  /** Active discovery sweeps (ping/ARP/mDNS) are allowed from this host. */
  discovery: z.boolean().default(false),
  /** Names (never values) of the credentials in the host's local credentials file. */
  credentials: z.array(zLocalId).max(64).default([]),
});
export type AgentControls = z.infer<typeof zAgentControls>;

export const zActionParams = z.object({
  kind: z.literal('action'),
  action: z.enum(AGENT_ACTIONS),
  /** A service or container name, a MAC for Wake-on-LAN, a script id. Empty for reboot/shutdown. */
  target: str(200).default(''),
  /** Wake-on-LAN only: the broadcast address to send to (default 255.255.255.255). */
  broadcast: str(64).default(''),
  /** Reboot/shutdown: seconds to wait first, so the agent can report the result. */
  delaySec: z.number().int().min(0).max(600).default(5),
});
export type ActionParams = z.infer<typeof zActionParams>;

/** An action as the user asks for it. */
export const zActionRequest = z.object({
  action: z.enum(AGENT_ACTIONS),
  target: z.string().trim().max(200).default(''),
  broadcast: z.string().trim().max(64).default(''),
  delaySec: z.number().int().min(0).max(600).default(5),
});
export type ActionRequest = z.infer<typeof zActionRequest>;

const listed = (list: string[], name: string) => list.includes('*') || list.includes(name);

/**
 * Why an action isn't allowed by an agent's allowlist, or null when it is. The Go agent runs the
 * same check against its local file, which is the authority: this copy lets the server refuse
 * early and the UI show only the actions that will work.
 */
export function checkAction(controls: AgentControls | null | undefined, p: ActionRequest): string | null {
  if (!controls) return 'Control isn’t set up on this agent (no actions.json)';
  const t = p.target.trim();
  switch (p.action) {
    case 'reboot':
    case 'shutdown':
      return controls[p.action] ? null : `${AGENT_ACTION_LABELS[p.action]} isn’t allowed on this agent`;
    case 'wol':
      if (!controls.wol) return 'Wake-on-LAN isn’t allowed on this agent';
      if (!normalizeMac(t)) return 'Wake-on-LAN needs a MAC address';
      if (p.broadcast && !/^\d{1,3}(\.\d{1,3}){3}$/.test(p.broadcast))
        return 'Broadcast must be an IPv4 address';
      return null;
    case 'restart-service':
      if (!t) return 'Name the service';
      return listed(controls.services, t) ? null : `Service “${t}” isn’t in this agent’s allowlist`;
    case 'restart-container':
      if (!t) return 'Name the container';
      return listed(controls.containers, t) ? null : `Container “${t}” isn’t in this agent’s allowlist`;
    case 'script':
      if (!t) return 'Pick a script';
      return controls.scripts.some((s) => s.id === t)
        ? null
        : `Script “${t}” isn’t in this agent’s allowlist`;
  }
}

/** The job an allowed request becomes (MACs normalized). */
export function actionParams(p: ActionRequest): ActionParams {
  const target = p.action === 'wol' ? (normalizeMac(p.target) ?? p.target.trim()) : p.target.trim();
  return zActionParams.parse({ ...p, kind: 'action', target });
}

/** One line for the audit log and the job list. */
export function describeAction(p: Pick<ActionParams, 'action' | 'target'>): string {
  const label = AGENT_ACTION_LABELS[p.action];
  return p.target ? `${label}: ${p.target}` : label;
}

// =============================================================================================
// Discovery
// =============================================================================================

/** The largest sweep per subnet: a /22 (1022 hosts). */
export const DISCOVERY_MIN_PREFIX = 22;

export const zDiscoveryParams = z.object({
  kind: z.literal('discovery'),
  cidrs: z.array(str(64)).min(1).max(8),
  /** ICMP/TCP-ping every address, then read the ARP cache. */
  ping: z.boolean().default(true),
  /** Listen for mDNS answers to a service-browse query. */
  mdns: z.boolean().default(true),
});
export type DiscoveryParams = z.infer<typeof zDiscoveryParams>;

export const zDiscoveryRequest = z.object({
  agentId: zId,
  cidrs: z.array(z.string().trim().min(1).max(64)).min(1).max(8),
  ping: z.boolean().default(true),
  mdns: z.boolean().default(true),
});

/** Why a sweep of these subnets isn't allowed: IPv4, private and no bigger than a /22. */
export function discoveryCidrErrors(cidrs: string[]): string[] {
  const errors: string[] = [];
  for (const raw of cidrs) {
    const c = parseCidr(raw.trim());
    if (!c) errors.push(`${raw}: not a subnet`);
    else if (c.family !== 4) errors.push(`${raw}: only IPv4 subnets can be swept`);
    else if (c.prefix < DISCOVERY_MIN_PREFIX) errors.push(`${raw}: bigger than a /${DISCOVERY_MIN_PREFIX}`);
    else if (addressScope(raw.trim().split('/')[0]!) !== 'private')
      errors.push(`${raw}: not a private subnet`);
  }
  return errors;
}

export const zSweepHost = z.object({
  ip: str(64),
  mac: str(17).nullish(),
  hostname: str(253).nullish(),
  /** mDNS service types seen for this host, e.g. `_ipp._tcp`. */
  services: z.array(str(120)).max(32).default([]),
  rttMs: z.number().min(0).nullish(),
});
export type SweepHost = z.infer<typeof zSweepHost>;

export const DISCOVERY_STATUSES = ['new', 'approved', 'ignored'] as const;
export type DiscoveryStatus = (typeof DISCOVERY_STATUSES)[number];

const TYPE_BY_MDNS: Array<[RegExp, DeviceType]> = [
  [/^_(ipp|ipps|printer|pdl-datastream|scanner|uscan)\./, 'printer'],
  [/^_(googlecast|airplay|raop|spotify-connect|roku)/, 'tv'],
  [/^_home-assistant\./, 'iot_hub'],
  [/^_(hap|hue|matter|matterc|shelly|esphomelib)\./, 'iot_device'],
  [/^_(rtsp|onvif)\./, 'camera'],
  [/^_(adisk|afpovertcp)\./, 'nas'],
];

/** A device type the host's mDNS services point to, or null (then the importer's guess applies). */
export function mdnsTypeHint(services: string[]): DeviceType | null {
  for (const s of services) for (const [re, t] of TYPE_BY_MDNS) if (re.test(s.toLowerCase())) return t;
  return null;
}

/**
 * A sweep result in the shape the Phase 12 discovery import uses, so matching against the plan
 * (by MAC, then IP, then host name) and the proposed name/type are the same code.
 */
export function sweepToDiscovered(h: SweepHost): DiscoveredHost | null {
  const mac = h.mac ? normalizeMac(h.mac) : null;
  const hostname = (h.hostname ?? '').replace(/\.local\.?$/i, '').trim() || null;
  const key = mac ?? h.ip;
  if (!key) return null;
  return { key, mac, ips: [h.ip], hostname, vendor: null, os: null, ports: [], reserved: false };
}

/** Merge sweep results by MAC (or IP when there's none), keeping names and services from any. */
export function mergeSweep(found: SweepHost[]): SweepHost[] {
  const out = new Map<string, SweepHost>();
  for (const h of found) {
    const mac = h.mac ? normalizeMac(h.mac) : null;
    const key = mac ?? `ip:${h.ip}`;
    const prev = out.get(key);
    out.set(key, {
      ...h,
      mac,
      hostname: h.hostname || prev?.hostname || null,
      services: [...new Set([...(prev?.services ?? []), ...(h.services ?? [])])],
      rttMs: h.rttMs ?? prev?.rttMs ?? null,
    });
  }
  return [...out.values()];
}

/** What approving a found host creates. */
export const zDiscoveryApprove = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().min(1).max(40),
  roomId: zId.nullish(),
});

// =============================================================================================
// Config backups
// =============================================================================================

export const CONFIG_METHODS = ['ssh', 'https', 'file'] as const;
export type ConfigMethod = (typeof CONFIG_METHODS)[number];

export interface ConfigPreset {
  id: string;
  label: string;
  method: ConfigMethod;
  port: number;
  /** SSH: the command whose output is the config. */
  command: string;
  /** HTTPS: the URL path. File: the absolute path on the agent's host. */
  path: string;
  /** Lines that change on every pull (timestamps, counters), as regex sources: ignored for diffs. */
  ignore: string[];
  hint: string;
}

export const CONFIG_PRESETS: ConfigPreset[] = [
  {
    id: 'mikrotik',
    label: 'MikroTik RouterOS',
    method: 'ssh',
    port: 22,
    command: '/export terse show-sensitive=no',
    path: '',
    ignore: ['^# \\S+ \\S+ by RouterOS', '^# (software id|model|serial number) ='],
    hint: 'A read-only RouterOS user is enough for /export.',
  },
  {
    id: 'cisco-ios',
    label: 'Cisco IOS / IOS-XE',
    method: 'ssh',
    port: 22,
    command: 'show running-config',
    path: '',
    ignore: [
      '^! (Last configuration change|NVRAM config last updated)',
      '^ntp clock-period',
      '^Building configuration',
      '^Current configuration',
    ],
    hint: 'The user needs privilege 15, or `show running-config` permitted at its level.',
  },
  {
    id: 'opnsense',
    label: 'OPNsense',
    method: 'ssh',
    port: 22,
    command: 'cat /conf/config.xml',
    path: '',
    ignore: ['^\\s*<time>\\d+(\\.\\d+)?</time>', '^\\s*<revision>', '^\\s*</revision>'],
    hint: 'SSH as a user in the admins group (or root).',
  },
  {
    id: 'pfsense',
    label: 'pfSense',
    method: 'ssh',
    port: 22,
    command: 'cat /conf/config.xml',
    path: '',
    ignore: ['^\\s*<time>\\d+(\\.\\d+)?</time>'],
    hint: 'SSH as admin; pick option 8 off, or use a shell account.',
  },
  {
    id: 'openwrt',
    label: 'OpenWrt',
    method: 'ssh',
    port: 22,
    command: 'uci export',
    path: '',
    ignore: [],
    hint: 'Dropbear accepts password or key logins.',
  },
  {
    id: 'edgeos',
    label: 'Ubiquiti EdgeOS / VyOS',
    method: 'ssh',
    port: 22,
    command: 'cat /config/config.boot',
    path: '',
    ignore: ['^/\\* Release version', '^// '],
    hint: 'Any operator account can read config.boot.',
  },
  {
    id: 'ssh',
    label: 'Other (SSH command)',
    method: 'ssh',
    port: 22,
    command: '',
    path: '',
    ignore: [],
    hint: 'Any command that prints the config.',
  },
  {
    id: 'https',
    label: 'Other (HTTPS GET)',
    method: 'https',
    port: 443,
    command: '',
    path: '/',
    ignore: [],
    hint: 'A GET with the credential as a bearer token or basic auth. The certificate is pinned on first use.',
  },
  {
    id: 'file',
    label: 'File on the agent’s host',
    method: 'file',
    port: 0,
    command: '',
    path: '',
    ignore: [],
    hint: 'e.g. /etc/pihole/pihole.toml or a Home Assistant YAML file.',
  },
];
export const configPreset = (id: string): ConfigPreset =>
  CONFIG_PRESETS.find((p) => p.id === id) ?? CONFIG_PRESETS.find((p) => p.id === 'ssh')!;

const zConfigTargetBase = z.object({
  siteId: zId,
  deviceId: zId,
  name: z.string().trim().min(1).max(120),
  preset: z.string().trim().min(1).max(40).default('ssh'),
  method: z.enum(CONFIG_METHODS),
  /** The agent that pulls this config (it must be on the same LAN). */
  agentId: zId,
  host: z.string().trim().max(253).default(''),
  port: z.number().int().min(0).max(65535).default(22),
  command: z.string().trim().max(500).default(''),
  path: z.string().trim().max(500).default(''),
  /** A key in the agent host's local credentials file, e.g. `core-switch`. Never the secret. */
  credentialRef: z.string().trim().max(64).default(''),
  /** Hours between pulls; 0 = only on request. */
  everyHours: z
    .number()
    .int()
    .min(0)
    .max(24 * 30)
    .default(24),
  /** Extra lines to ignore and extra patterns to mask, as regex sources. */
  ignore: z.array(z.string().max(200)).max(32).default([]),
  mask: z.array(z.string().max(200)).max(32).default([]),
  enabled: z.boolean().default(true),
  notes: zNullableStr(2000),
});

function configTargetIssues(v: Partial<z.infer<typeof zConfigTargetBase>>, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (v.method === 'ssh') {
    if (!v.host) issue('host', 'SSH needs a host');
    if (!v.command) issue('command', 'SSH needs a command');
    if (!v.credentialRef) issue('credentialRef', 'SSH needs a credential reference');
  }
  if (v.method === 'https') {
    if (!v.host) issue('host', 'HTTPS needs a host');
    if (!v.path?.startsWith('/')) issue('path', 'The URL path starts with /');
  }
  if (v.method === 'file' && !v.path) issue('path', 'Give the file’s path');
  if (v.credentialRef && !zLocalId.safeParse(v.credentialRef).success)
    issue('credentialRef', 'A credential reference is a name like core-switch, not a secret');
  for (const [field, list] of [
    ['ignore', v.ignore],
    ['mask', v.mask],
  ] as const) {
    for (const src of list ?? []) {
      try {
        new RegExp(src);
      } catch {
        issue(field, `Not a valid pattern: ${src}`);
      }
    }
  }
}

export const zConfigTargetCreate = zConfigTargetBase.superRefine(configTargetIssues);
export const zConfigTargetUpdate = toPatch(zConfigTargetBase.omit({ siteId: true }));
export type ConfigTargetInput = z.infer<typeof zConfigTargetCreate>;
/** Validate a patched target as a whole. */
export const checkConfigTarget = (v: z.infer<typeof zConfigTargetBase>) => zConfigTargetCreate.safeParse(v);

export const zConfigPullParams = z.object({
  kind: z.literal('config-pull'),
  method: z.enum(CONFIG_METHODS),
  host: str(253).default(''),
  port: z.number().int().min(0).max(65535).default(22),
  command: str(500).default(''),
  path: str(500).default(''),
  credentialRef: str(64).default(''),
  /** SSH host key / TLS certificate SHA-256 pinned on the first pull. Empty: trust and report. */
  fingerprint: str(200).default(''),
  /** Extra patterns to mask on the agent, before anything leaves the host. */
  mask: z.array(str(200)).max(32).default([]),
});
export type ConfigPullParams = z.infer<typeof zConfigPullParams>;

export const MASKED = '<masked>';

const STRONG_WORDS =
  'password|passwd|secret|pre-shared-key|wpa2?-psk|psk|passphrase|community|private-key|api[-_]?key|apikey|auth-key|authkey|token|shared-secret|md5-key|sha-key';
const MASK_RULES: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  // PEM private keys, whole blocks.
  [
    /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g,
    (_m, a, b) => `${a}\n${MASKED}\n${b}`,
  ],
  // XML elements: <password>x</password>, <prv>…</prv> (OPNsense/pfSense keys), <bcrypt-hash>.
  [
    /<((?:[\w-]*:)?(?:password|passwd|secret|psk|passphrase|pre-shared-key|apikey|api_key|key|authkey|community|privatekey|prv|private-key|bcrypt-hash|sha512-hash|md5-hash|radius_secret|ipsec_psk))>([^<]+)<\/\1>/gi,
    (_m, tag) => `<${tag}>${MASKED}</${tag}>`,
  ],
  // Unix-style password hashes anywhere.
  [/\$(?:1|2[abxy]?|5|6|7|8|9|y|sha1)\$[^\s"'<>]+/g, MASKED],
  // keyword [type-digit] value, keyword=value, keyword: value — Cisco, MikroTik, uci, YAML, INI.
  [
    new RegExp(`\\b(${STRONG_WORDS})(\\s*[=:]\\s*|\\s+(?:\\d\\s+)?)("[^"]*"|'[^']*'|[^\\s,;]+)`, 'gi'),
    (_m, k, sep) => `${k}${sep}${MASKED}`,
  ],
  // A bare `key` only as key=value / key: value / uci `option key '…'`.
  [/\b(key)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, (_m, k, sep) => `${k}${sep}${MASKED}`],
  [/\b(option\s+key\s+)('[^']*'|"[^"]*"|\S+)/gi, (_m, k) => `${k}'${MASKED}'`],
];

/**
 * Replace secrets in a device config with `<masked>`. The agent masks before upload and the
 * server masks again on arrival, so a missed pattern on an old agent still doesn't get stored.
 * Over-masking is preferred to leaking: diffs stay stable because the same text masks the same way.
 */
export function maskSecrets(text: string, extra: string[] = []): string {
  let out = text;
  for (const [re, rep] of MASK_RULES) {
    out = out.replace(re, rep as (substring: string, ...args: string[]) => string);
  }
  for (const src of extra) {
    let re: RegExp;
    try {
      re = new RegExp(src, 'g');
    } catch {
      continue;
    }
    out = out.replace(re, (m: string, ...groups: unknown[]) => {
      // With a capture group, mask just the group; otherwise the whole match.
      const g = typeof groups[0] === 'string' ? groups[0] : null;
      return g ? m.replace(g, MASKED) : MASKED;
    });
  }
  return out;
}

/** The text a change is judged on: newlines unified, trailing space and volatile lines dropped. */
export function normalizeConfig(text: string, ignore: string[] = []): string {
  const res = ignore.flatMap((src) => {
    try {
      return [new RegExp(src)];
    } catch {
      return [];
    }
  });
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => !res.some((re) => re.test(l)))
    .join('\n')
    .replace(/\n+$/, '');
}

// ---------------------------------------------------------------------------------- line diff

export type DiffOpKind = 'eq' | 'add' | 'del';
export interface DiffLine {
  op: DiffOpKind;
  text: string;
  /** 1-based line numbers in the old and new text. */
  a: number | null;
  b: number | null;
}

/** Past this many edits the diff gives up on finding the shortest script and replaces the block. */
const MAX_EDITS = 2000;

const splitLines = (t: string) => (t === '' ? [] : t.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n'));

/** A line diff (Myers' O(ND) shortest edit script), with common head and tail trimmed first. */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const out: DiffLine[] = [];
  for (let i = 0; i < head; i++) out.push({ op: 'eq', text: a[i]!, a: i + 1, b: i + 1 });
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  for (const d of myers(midA, midB)) {
    out.push({
      op: d.op,
      text: d.text,
      a: d.a == null ? null : d.a + head + 1,
      b: d.b == null ? null : d.b + head + 1,
    });
  }
  for (let i = 0; i < tail; i++) {
    const ai = a.length - tail + i;
    const bi = b.length - tail + i;
    out.push({ op: 'eq', text: a[ai]!, a: ai + 1, b: bi + 1 });
  }
  return out;
}

function myers(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((text, j) => ({ op: 'add', text, a: null, b: j }));
  if (m === 0) return a.map((text, i) => ({ op: 'del', text, a: i, b: null }));
  const max = Math.min(n + m, MAX_EDITS);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d] holds diagonals -d..d of the frontier *before* step d (memory ~ D², not D·N).
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) {
    // Too different to be worth a minimal script: show it as a replaced block.
    return [
      ...a.map((text, i): DiffLine => ({ op: 'del', text, a: i, b: null })),
      ...b.map((text, j): DiffLine => ({ op: 'add', text, a: null, b: j })),
    ];
  }
  const ops: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d]!;
    const at = (k: number) => prev[k + d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ op: 'eq', text: a[x]!, a: x, b: y });
    }
    if (x === prevX) {
      y--;
      ops.push({ op: 'add', text: b[y]!, a: null, b: y });
    } else {
      x--;
      ops.push({ op: 'del', text: a[x]!, a: x, b: null });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    ops.push({ op: 'eq', text: a[x]!, a: x, b: y });
  }
  return ops.reverse();
}

export interface DiffHunk {
  /** 1-based start lines and lengths, as in a unified diff header. */
  aStart: number;
  aLen: number;
  bStart: number;
  bLen: number;
  lines: DiffLine[];
}

/** Group a diff into hunks with `context` unchanged lines around each change. */
export function diffHunks(lines: DiffLine[], context = 3): DiffHunk[] {
  const changed = lines.map((l, i) => (l.op === 'eq' ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return [];
  const ranges: Array<[number, number]> = [];
  for (const i of changed) {
    const lo = Math.max(0, i - context);
    const hi = Math.min(lines.length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else ranges.push([lo, hi]);
  }
  return ranges.map(([lo, hi]) => {
    const slice = lines.slice(lo, hi + 1);
    // The line numbers a hunk starts at: the first a/b number in it, or the one just before.
    const firstA = slice.find((l) => l.a != null)?.a ?? lastBefore(lines, lo, 'a') + 1;
    const firstB = slice.find((l) => l.b != null)?.b ?? lastBefore(lines, lo, 'b') + 1;
    return {
      aStart: firstA,
      aLen: slice.filter((l) => l.op !== 'add').length,
      bStart: firstB,
      bLen: slice.filter((l) => l.op !== 'del').length,
      lines: slice,
    };
  });
}

function lastBefore(lines: DiffLine[], idx: number, side: 'a' | 'b'): number {
  for (let i = idx - 1; i >= 0; i--) {
    const v = lines[i]![side];
    if (v != null) return v;
  }
  return 0;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.op === 'add') added++;
    else if (l.op === 'del') removed++;
  }
  return { added, removed };
}

/** A unified diff, for download. */
export function unifiedDiff(lines: DiffLine[], oldName: string, newName: string, context = 3): string {
  const hunks = diffHunks(lines, context);
  if (!hunks.length) return '';
  const out = [`--- ${oldName}`, `+++ ${newName}`];
  for (const h of hunks) {
    out.push(`@@ -${h.aStart},${h.aLen} +${h.bStart},${h.bLen} @@`);
    for (const l of h.lines) out.push(`${l.op === 'add' ? '+' : l.op === 'del' ? '-' : ' '}${l.text}`);
  }
  return out.join('\n') + '\n';
}

// =============================================================================================
// Maintenance windows and incidents
// =============================================================================================

const zWindowBase = z.object({
  siteId: zId,
  title: zName,
  startsAt: zIso,
  endsAt: zIso,
  muteAlerts: z.boolean().default(true),
  /** Devices the work touches; empty means the whole site. */
  deviceIds: z.array(zId).max(500).default([]),
  notes: zNullableStr(5000),
});
const windowOrder = (v: { startsAt?: string; endsAt?: string }, ctx: z.RefinementCtx) => {
  if (v.startsAt && v.endsAt && Date.parse(v.endsAt) <= Date.parse(v.startsAt))
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Ends before it starts' });
};
export const zMaintenanceCreate = zWindowBase.superRefine(windowOrder);
export const zMaintenanceUpdate = toPatch(zWindowBase.omit({ siteId: true })).superRefine(windowOrder);
export type MaintenanceInput = z.infer<typeof zMaintenanceCreate>;

export interface WindowLike {
  startsAt: string;
  endsAt: string;
  muteAlerts: boolean;
  deviceIds: string[];
}

/** Does the window cover this moment (and this device, when one is given)? */
export function windowCovers(w: WindowLike, at: number, deviceId?: string | null): boolean {
  if (at < Date.parse(w.startsAt) || at >= Date.parse(w.endsAt)) return false;
  // A site-wide window covers everything; a device-scoped one only alerts about its devices.
  if (!w.deviceIds.length) return true;
  return !!deviceId && w.deviceIds.includes(deviceId);
}

/** The first window that mutes alerts for this device at this moment. */
export function mutingWindow<W extends WindowLike>(
  windows: W[],
  at: number,
  deviceId?: string | null,
): W | null {
  return windows.find((w) => w.muteAlerts && windowCovers(w, at, deviceId)) ?? null;
}

export type WindowState = 'upcoming' | 'active' | 'past';
export function windowState(w: Pick<WindowLike, 'startsAt' | 'endsAt'>, now: number): WindowState {
  if (now < Date.parse(w.startsAt)) return 'upcoming';
  return now < Date.parse(w.endsAt) ? 'active' : 'past';
}

const zIncidentBase = z.object({
  siteId: zId,
  title: zName,
  startedAt: zIso,
  endedAt: zIso.nullish(),
  cause: zNullableStr(5000),
  fix: zNullableStr(5000),
  deviceIds: z.array(zId).max(500).default([]),
  journalEntryId: zId.nullish(),
});
const incidentOrder = (v: { startedAt?: string; endedAt?: string | null }, ctx: z.RefinementCtx) => {
  if (v.startedAt && v.endedAt && Date.parse(v.endedAt) < Date.parse(v.startedAt))
    ctx.addIssue({ code: 'custom', path: ['endedAt'], message: 'Ends before it starts' });
};
export const zIncidentCreate = zIncidentBase.superRefine(incidentOrder);
export const zIncidentUpdate = toPatch(zIncidentBase.omit({ siteId: true })).superRefine(incidentOrder);
export type IncidentInput = z.infer<typeof zIncidentCreate>;

export interface IncidentLike {
  startedAt: string;
  endedAt?: string | null;
  cause?: string | null;
}

/** How long it lasted, or has lasted so far. */
export const incidentDurationMs = (i: IncidentLike, now: number): number =>
  Math.max(0, (i.endedAt ? Date.parse(i.endedAt) : now) - Date.parse(i.startedAt));

export interface IncidentStats {
  count: number;
  open: number;
  totalDowntimeMs: number;
  /** Mean time to resolve, over closed incidents. */
  mttrMs: number | null;
  longestMs: number;
}

export function incidentStats(list: IncidentLike[], now: number, sinceMs = 0): IncidentStats {
  const inRange = list.filter((i) => Date.parse(i.startedAt) >= sinceMs || !i.endedAt);
  const closed = inRange.filter((i) => i.endedAt);
  const durations = inRange.map((i) => incidentDurationMs(i, now));
  const closedTotal = closed.reduce((s, i) => s + incidentDurationMs(i, now), 0);
  return {
    count: inRange.length,
    open: inRange.length - closed.length,
    totalDowntimeMs: durations.reduce((s, d) => s + d, 0),
    mttrMs: closed.length ? Math.round(closedTotal / closed.length) : null,
    longestMs: durations.length ? Math.max(...durations) : 0,
  };
}

// =============================================================================================
// Power-loss playbook
// =============================================================================================

export interface PlaybookTier {
  tier: number;
  label: string;
  types: DeviceType[];
}

/** Boot order by role (§11): modem → firewall → switches → DNS/DHCP → NAS → hypervisors → services. */
export const PLAYBOOK_TIERS: PlaybookTier[] = [
  { tier: 0, label: 'Internet edge', types: ['modem', 'ont'] },
  { tier: 1, label: 'Firewall / router', types: ['firewall', 'router'] },
  { tier: 2, label: 'Switches & Wi-Fi', types: ['switch', 'access_point', 'pdu'] },
  { tier: 3, label: 'DNS / DHCP', types: [] },
  { tier: 4, label: 'Storage', types: ['nas'] },
  { tier: 5, label: 'Hypervisors & servers', types: ['hypervisor', 'server', 'mini_pc', 'nvr'] },
  { tier: 6, label: 'Services & the rest', types: ['sbc', 'desktop', 'iot_hub'] },
];
const TIER_BY_TYPE = new Map<string, number>(PLAYBOOK_TIERS.flatMap((t) => t.types.map((x) => [x, t.tier])));
export const DNS_DHCP_TIER = 3;
/** Network gear powers up by itself and is left on during a shutdown until the UPS gives out. */
export const NETWORK_TIERS_MAX = 2;

export const zPlaybookSettings = z.object({
  /** Run the shutdown automatically, through agent actions, when the UPS runs low. Off by default. */
  autoShutdown: z.boolean().default(false),
  /** Start the boot order automatically when mains returns after an automatic shutdown. */
  autoBoot: z.boolean().default(false),
  /** On battery and below this charge… */
  chargeBelowPct: z.number().min(5).max(95).default(40),
  /** …or below this much runtime. */
  runtimeBelowSec: z.number().int().min(60).max(7200).default(600),
  /** Wait this long after mains returns before booting (the UPS recharges a little). */
  bootDelaySec: z.number().int().min(0).max(3600).default(120),
  /** Shutdown: seconds to give a stage's machines to halt. */
  shutdownWaitSec: z.number().int().min(10).max(1800).default(120),
  /** Boot: seconds to wait for a stage to come up before moving on anyway. */
  stageTimeoutSec: z.number().int().min(30).max(3600).default(300),
  /** Per-device tier override, or `skip` to leave a device out. */
  overrides: z.record(z.string(), z.union([z.number().int().min(0).max(9), z.literal('skip')])).default({}),
});
export type PlaybookSettings = z.infer<typeof zPlaybookSettings>;
export const DEFAULT_PLAYBOOK_SETTINGS: PlaybookSettings = zPlaybookSettings.parse({});

export interface PlaybookDevice {
  id: string;
  name: string;
  type: string;
  /** Hosts a DNS or DHCP service (directly or in a VM/container on it). */
  providesDnsDhcp?: boolean;
  /** Its first MAC, for Wake-on-LAN. */
  mac?: string | null;
  /** The agent running on it, with its allowlist, when control is enabled. */
  agentId?: string | null;
  controls?: AgentControls | null;
  /** On the UPS being watched (shutdown only covers these when the UPS is known). */
  onUps?: boolean;
}

export interface PlaybookInput {
  devices: PlaybookDevice[];
  /** deviceId depends on dependsOn (from service dependencies, mapped to their host devices). */
  deps: Array<{ deviceId: string; dependsOn: string }>;
  /** Agents that can send Wake-on-LAN (control enabled and `wol` allowed). */
  wolAgents: string[];
  settings: PlaybookSettings;
}

export type BootAction = 'power' | 'wol' | 'manual';
export type ShutdownAction = 'agent' | 'stay-on' | 'manual';

export interface PlaybookStep {
  deviceId: string;
  name: string;
  type: string;
  tier: number;
  boot: BootAction;
  shutdown: ShutdownAction;
  /** The agent that runs the step: the device's own (shutdown), or a WoL sender (boot). */
  shutdownAgentId: string | null;
  wolAgentId: string | null;
  mac: string | null;
  after: string[];
}

export interface PlaybookStage {
  key: string;
  tier: number;
  label: string;
  steps: PlaybookStep[];
}

export interface PlaybookPlan {
  boot: PlaybookStage[];
  shutdown: PlaybookStage[];
  warnings: string[];
}

function baseTier(d: PlaybookDevice, s: PlaybookSettings): number | null {
  const o = s.overrides[d.id];
  if (o === 'skip') return null;
  if (typeof o === 'number') return o;
  const t = TIER_BY_TYPE.get(d.type);
  if (d.providesDnsDhcp) return Math.min(t ?? DNS_DHCP_TIER, DNS_DHCP_TIER);
  if (t != null) return t;
  // Endpoints (phones, TVs, cameras …) aren't in the playbook unless they run an agent.
  return d.agentId ? 6 : null;
}

const tierLabel = (tier: number) => PLAYBOOK_TIERS.find((t) => t.tier === tier)?.label ?? `Tier ${tier}`;

/**
 * The boot order in stages, and the shutdown order (the reverse, network gear last and left on).
 * A device is never earlier than what it depends on: dependencies lift it to their tier, and
 * within a tier it goes into a later sub-stage. Cycles are broken and reported.
 */
export function planPlaybook(input: PlaybookInput): PlaybookPlan {
  const warnings: string[] = [];
  const tiers = new Map<string, number>();
  const byId = new Map<string, PlaybookDevice>();
  for (const d of input.devices) {
    const t = baseTier(d, input.settings);
    if (t == null) continue;
    tiers.set(d.id, t);
    byId.set(d.id, d);
  }
  const deps = new Map<string, string[]>();
  for (const e of input.deps) {
    if (e.deviceId === e.dependsOn || !byId.has(e.deviceId) || !byId.has(e.dependsOn)) continue;
    const list = deps.get(e.deviceId) ?? [];
    if (!list.includes(e.dependsOn)) list.push(e.dependsOn);
    deps.set(e.deviceId, list);
  }

  // Effective tier: the max over its own and its dependencies' (cycles cut where they close).
  const eff = new Map<string, number>();
  const visiting = new Set<string>();
  const cut = new Set<string>();
  const effOf = (id: string): number => {
    const known = eff.get(id);
    if (known != null) return known;
    visiting.add(id);
    let t = tiers.get(id)!;
    for (const dep of deps.get(id) ?? []) {
      if (visiting.has(dep)) {
        cut.add(`${id}>${dep}`);
        warnings.push(
          `${byId.get(id)!.name} and ${byId.get(dep)!.name} depend on each other; order between them is a guess`,
        );
        continue;
      }
      t = Math.max(t, effOf(dep));
    }
    visiting.delete(id);
    eff.set(id, t);
    return t;
  };
  for (const id of byId.keys()) effOf(id);

  // Sub-stage within a tier: one after the deepest same-tier dependency.
  const sub = new Map<string, number>();
  const subOf = (id: string, seen = new Set<string>()): number => {
    const known = sub.get(id);
    if (known != null) return known;
    seen.add(id);
    let s = 0;
    for (const dep of deps.get(id) ?? []) {
      if (cut.has(`${id}>${dep}`) || seen.has(dep) || eff.get(dep) !== eff.get(id)) continue;
      s = Math.max(s, subOf(dep, seen) + 1);
    }
    sub.set(id, s);
    return s;
  };

  const stages = new Map<string, PlaybookStage>();
  for (const [id, d] of byId) {
    const tier = eff.get(id)!;
    const s = subOf(id);
    const key = `${tier}.${s}`;
    const network = tier <= NETWORK_TIERS_MAX;
    const mac = d.mac ? normalizeMac(d.mac) : null;
    const wolAgentId = !network && mac ? (input.wolAgents.find((a) => a !== d.agentId) ?? null) : null;
    const after = (deps.get(id) ?? []).filter((x) => !cut.has(`${id}>${x}`)).map((x) => byId.get(x)!.name);
    const canShutdown = !!d.agentId && !!d.controls?.shutdown;
    const step: PlaybookStep = {
      deviceId: id,
      name: d.name,
      type: d.type,
      tier,
      boot: network ? 'power' : wolAgentId ? 'wol' : 'manual',
      shutdown: canShutdown ? 'agent' : network ? 'stay-on' : 'manual',
      shutdownAgentId: canShutdown ? d.agentId! : null,
      wolAgentId,
      mac,
      after,
    };
    let stage = stages.get(key);
    if (!stage) {
      stage = { key, tier, label: s ? `${tierLabel(tier)} (then)` : tierLabel(tier), steps: [] };
      stages.set(key, stage);
    }
    stage.steps.push(step);
  }
  const order = [...stages.values()].sort((x, y) =>
    x.tier !== y.tier ? x.tier - y.tier : Number(x.key.split('.')[1]) - Number(y.key.split('.')[1]),
  );
  for (const st of order) st.steps.sort((x, y) => x.name.localeCompare(y.name));

  for (const st of order)
    for (const step of st.steps)
      if (step.boot === 'manual' && st.tier > NETWORK_TIERS_MAX)
        warnings.push(
          `${step.name}: no way to power it on remotely — set “restore on AC power loss” in its BIOS, or add a MAC and an agent that can send Wake-on-LAN`,
        );

  const shutdown = [...order]
    .reverse()
    .map((st) => ({ ...st, steps: st.steps.filter((s) => s.shutdown !== 'stay-on') }))
    .filter((st) => st.steps.length);
  return { boot: order, shutdown, warnings };
}

export interface UpsReading {
  status: string;
  chargePct?: number | null;
  runtimeSec?: number | null;
}

/** NUT status words: OL on line, OB on battery, LB low battery. */
export const upsOnBattery = (u: UpsReading): boolean => /\bOB\b/i.test(u.status);
export const upsOnLine = (u: UpsReading): boolean => /\bOL\b/i.test(u.status) && !upsOnBattery(u);

/** On battery and low enough (NUT's LB flag, charge or runtime) that the shutdown should start. */
export function shouldShutdown(
  u: UpsReading,
  s: Pick<PlaybookSettings, 'chargeBelowPct' | 'runtimeBelowSec'>,
): boolean {
  if (!upsOnBattery(u)) return false;
  if (/\bLB\b/i.test(u.status)) return true;
  if (u.chargePct != null && u.chargePct <= s.chargeBelowPct) return true;
  return u.runtimeSec != null && u.runtimeSec <= s.runtimeBelowSec;
}

// ---------------------------------------------------------------------------- the run itself

export const PLAYBOOK_RUN_KINDS = ['shutdown', 'boot'] as const;
export type PlaybookRunKind = (typeof PLAYBOOK_RUN_KINDS)[number];
/** auto: agent steps are sent as jobs. checklist: nothing is sent, people tick steps off. */
export const PLAYBOOK_RUN_MODES = ['auto', 'checklist'] as const;
export type PlaybookRunMode = (typeof PLAYBOOK_RUN_MODES)[number];
export type RunStatus = 'running' | 'done' | 'cancelled';
export type StepStatus = 'pending' | 'sent' | 'done' | 'failed' | 'timeout' | 'skipped';

export interface RunStep {
  deviceId: string;
  name: string;
  /** What this step does in this run. */
  action: 'agent-shutdown' | 'wol' | 'power' | 'manual';
  agentId: string | null;
  mac: string | null;
  jobId: string | null;
  status: StepStatus;
  note?: string | null;
}

export interface RunStage {
  label: string;
  steps: RunStep[];
}

export interface PlaybookRunState {
  kind: PlaybookRunKind;
  mode: PlaybookRunMode;
  status: RunStatus;
  stages: RunStage[];
  stageIndex: number;
  stageStartedAt: string | null;
}

export function startRun(plan: PlaybookPlan, kind: PlaybookRunKind, mode: PlaybookRunMode): PlaybookRunState {
  const src = kind === 'boot' ? plan.boot : plan.shutdown;
  const stages: RunStage[] = src.map((st) => ({
    label: st.label,
    steps: st.steps.map((s): RunStep => {
      const action: RunStep['action'] =
        kind === 'shutdown'
          ? s.shutdown === 'agent' && mode === 'auto'
            ? 'agent-shutdown'
            : 'manual'
          : s.boot === 'wol' && mode === 'auto'
            ? 'wol'
            : s.boot === 'power'
              ? 'power'
              : 'manual';
      return {
        deviceId: s.deviceId,
        name: s.name,
        action,
        agentId: action === 'agent-shutdown' ? s.shutdownAgentId : action === 'wol' ? s.wolAgentId : null,
        mac: s.mac,
        jobId: null,
        status: 'pending',
      };
    }),
  }));
  return {
    kind,
    mode,
    status: stages.length ? 'running' : 'done',
    stages,
    stageIndex: 0,
    stageStartedAt: null,
  };
}

export interface RunObservation {
  now: number;
  /** Job statuses by job id. */
  jobs: Record<string, 'queued' | 'sent' | 'done' | 'failed' | 'expired'>;
  /** Device up/down by device id, from agents and reachability; missing means unknown. */
  up: Record<string, boolean | undefined>;
  settings: Pick<PlaybookSettings, 'shutdownWaitSec' | 'stageTimeoutSec'>;
}

export interface RunAdvance {
  state: PlaybookRunState;
  /** Steps (stage, step index) whose job should be queued now; the caller sets their jobId. */
  dispatch: Array<{ stage: number; step: number }>;
  changed: boolean;
}

const TERMINAL: StepStatus[] = ['done', 'failed', 'timeout', 'skipped'];
export const stepTerminal = (s: StepStatus) => TERMINAL.includes(s);

/**
 * One tick of a run. A stage starts by dispatching its agent steps; it ends when every step is
 * settled, or when its time is up (steps still open become `timeout`), and the next stage begins
 * on the same tick. Shutdown steps settle when the machine is seen down, or after the halt wait
 * once its job is done; boot steps settle when the device is seen up.
 */
export function advanceRun(prev: PlaybookRunState, obs: RunObservation): RunAdvance {
  if (prev.status !== 'running') return { state: prev, dispatch: [], changed: false };
  const state: PlaybookRunState = structuredClone(prev);
  const dispatch: RunAdvance['dispatch'] = [];
  let changed = false;
  const nowIso = new Date(obs.now).toISOString();

  while (state.stageIndex < state.stages.length) {
    const stage = state.stages[state.stageIndex]!;
    if (!state.stageStartedAt) {
      state.stageStartedAt = nowIso;
      changed = true;
      stage.steps.forEach((s, i) => {
        if ((s.action === 'agent-shutdown' || s.action === 'wol') && s.status === 'pending' && s.agentId)
          dispatch.push({ stage: state.stageIndex, step: i });
      });
    }
    const elapsed = (obs.now - Date.parse(state.stageStartedAt)) / 1000;
    for (const s of stage.steps) {
      if (stepTerminal(s.status)) continue;
      const job = s.jobId ? obs.jobs[s.jobId] : undefined;
      const up = obs.up[s.deviceId];
      let next: StepStatus = s.status;
      if (job === 'failed' || job === 'expired') next = 'failed';
      else if (state.kind === 'shutdown') {
        if (up === false) next = 'done';
        else if (s.action === 'agent-shutdown' && job === 'done' && elapsed >= obs.settings.shutdownWaitSec)
          next = 'done';
        else if (s.jobId && s.status === 'pending') next = 'sent';
      } else {
        if (up === true) next = 'done';
        else if (s.jobId && s.status === 'pending') next = 'sent';
      }
      if (next !== s.status) {
        s.status = next;
        changed = true;
      }
    }
    const limit = state.kind === 'shutdown' ? obs.settings.shutdownWaitSec * 2 : obs.settings.stageTimeoutSec;
    const open = stage.steps.filter((s) => !stepTerminal(s.status));
    if (open.length && elapsed < limit) break;
    for (const s of open) s.status = 'timeout';
    state.stageIndex++;
    state.stageStartedAt = null;
    changed = true;
  }
  if (state.stageIndex >= state.stages.length && state.status === 'running') {
    state.status = 'done';
    changed = true;
  }
  return { state, dispatch, changed };
}

/** Mark one step by hand (checklist runs, or overriding a stuck step). */
export function markStep(
  prev: PlaybookRunState,
  deviceId: string,
  status: Extract<StepStatus, 'done' | 'skipped' | 'failed'>,
): PlaybookRunState {
  const state = structuredClone(prev);
  for (const st of state.stages) for (const s of st.steps) if (s.deviceId === deviceId) s.status = status;
  return state;
}

// =============================================================================================
// Backup coverage (3-2-1)
// =============================================================================================

export const BACKUP_MEDIA = ['disk', 'nas', 'usb', 'tape', 'cloud', 'optical', 'server', 'other'] as const;
export type BackupMedia = (typeof BACKUP_MEDIA)[number];
export const BACKUP_MEDIA_LABELS: Record<BackupMedia, string> = {
  disk: 'Local disk',
  nas: 'NAS',
  usb: 'USB drive',
  tape: 'Tape',
  cloud: 'Cloud',
  optical: 'Optical',
  server: 'Backup server',
  other: 'Other',
};

export const zBackupCopy = z.object({
  /** Where it goes, e.g. "Synology /backups", "B2 bucket", "USB in the safe". */
  location: z.string().trim().min(1).max(200),
  media: z.enum(BACKUP_MEDIA),
  offsite: z.boolean().default(false),
});
export type BackupCopy = z.infer<typeof zBackupCopy>;

const zBackupPlanBase = z.object({
  siteId: zId,
  name: z.string().trim().min(1).max(120),
  subjectType: z.enum(['device', 'service']),
  subjectId: zId,
  /** Where the copies go. The live data is the first of the three copies, so it isn't listed. */
  copies: z.array(zBackupCopy).min(1).max(10),
  /** Free text: "nightly 02:00", "weekly". */
  schedule: z.string().trim().max(120).default(''),
  /** Older than this is stale. */
  maxAgeHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 90)
    .default(26),
  /** Evidence: an agent backup watch, by agent and watch name… */
  watchAgentId: zId.nullish(),
  watchName: z.string().trim().max(80).nullish(),
  /** …or a date entered by hand. */
  lastRunAt: zIso.nullish(),
  restoreTestedAt: zIso.nullish(),
  notes: zNullableStr(5000),
});
const planEvidence = (
  v: { watchAgentId?: string | null; watchName?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (v.watchAgentId && !v.watchName)
    ctx.addIssue({
      code: 'custom',
      path: ['watchName'],
      message: 'Pick which of the agent’s backup watches',
    });
};
export const zBackupPlanCreate = zBackupPlanBase.superRefine(planEvidence);
export const zBackupPlanUpdate = toPatch(zBackupPlanBase.omit({ siteId: true })).superRefine(planEvidence);
export type BackupPlanInput = z.infer<typeof zBackupPlanCreate>;

/** Devices that hold data or config worth backing up, whether or not a plan exists yet. */
export const BACKUP_EXPECTED_TYPES: DeviceType[] = [
  'router',
  'firewall',
  'switch',
  'nas',
  'server',
  'hypervisor',
  'mini_pc',
  'sbc',
  'nvr',
  'iot_hub',
];

export interface CoverageSubject {
  type: 'device' | 'service';
  id: string;
  name: string;
  /** Device type, or service kind. */
  kind: string;
}

export interface CoveragePlan {
  id: string;
  name: string;
  subjectType: 'device' | 'service';
  subjectId: string;
  copies: BackupCopy[];
  maxAgeHours: number;
  /** The newest evidence: agent watch, hand-entered date (the caller picks the newer). */
  lastAt: string | null;
  restoreTestedAt?: string | null;
}

/** Config backups count as one copy on the planner's server. */
export interface CoverageConfig {
  deviceId: string;
  lastAt: string | null;
  everyHours: number;
}

export type CoverageStatus = 'ok' | 'partial' | 'stale' | 'none';

export interface CoverageRow {
  subject: CoverageSubject;
  plans: string[];
  /** The live data plus every backup copy. */
  copies: number;
  media: BackupMedia[];
  offsite: boolean;
  lastAt: string | null;
  status: CoverageStatus;
  gaps: string[];
}

export const RESTORE_TEST_MAX_DAYS = 180;

/**
 * 3-2-1 per subject: at least 3 copies of the data (the live one counts), on 2 kinds of media,
 * with 1 off-site, and the newest backup inside its age limit.
 */
export function backupCoverage(
  subjects: CoverageSubject[],
  plans: CoveragePlan[],
  configs: CoverageConfig[],
  now: number,
): CoverageRow[] {
  return subjects.map((subject) => {
    const mine = plans.filter((p) => p.subjectType === subject.type && p.subjectId === subject.id);
    const cfg = subject.type === 'device' ? configs.filter((c) => c.deviceId === subject.id) : [];
    const copies: BackupCopy[] = mine.flatMap((p) => p.copies);
    if (cfg.length)
      copies.push({ location: 'HomeNet Planner (config backups)', media: 'server', offsite: false });
    // The live data sits on the device itself: a disk of its own kind.
    const media = new Set<BackupMedia>(['disk']);
    for (const c of copies) media.add(c.media);
    const offsite = copies.some((c) => c.offsite);
    const gaps: string[] = [];
    const evidence: Array<{ at: string | null; maxH: number; name: string }> = [
      ...mine.map((p) => ({ at: p.lastAt, maxH: p.maxAgeHours, name: p.name })),
      ...cfg.map((c) => ({ at: c.lastAt, maxH: Math.max(c.everyHours * 2, 26), name: 'Config backup' })),
    ];
    const lastAt =
      evidence
        .map((e) => e.at)
        .filter((x): x is string => !!x)
        .sort()
        .pop() ?? null;
    if (!copies.length) {
      return {
        subject,
        plans: [],
        copies: 1,
        media: ['disk'],
        offsite: false,
        lastAt: null,
        status: 'none',
        gaps: ['No backup'],
      };
    }
    let stale = false;
    for (const e of evidence) {
      if (!e.at) {
        gaps.push(`${e.name}: never ran (no evidence)`);
        stale = true;
      } else {
        const ageH = (now - Date.parse(e.at)) / 3_600_000;
        if (ageH > e.maxH) {
          gaps.push(`${e.name}: last ran ${Math.round(ageH)} h ago (limit ${e.maxH} h)`);
          stale = true;
        }
      }
    }
    const total = 1 + copies.length;
    if (total < 3) gaps.push(`${total} cop${total === 1 ? 'y' : 'ies'} (3-2-1 wants 3)`);
    if (media.size < 2) gaps.push('One kind of media (3-2-1 wants 2)');
    if (!offsite) gaps.push('No off-site copy');
    const tested = mine
      .map((p) => p.restoreTestedAt)
      .filter((x): x is string => !!x)
      .sort()
      .pop();
    if (mine.length && (!tested || now - Date.parse(tested) > RESTORE_TEST_MAX_DAYS * 86_400_000))
      gaps.push(tested ? 'Restore not tested in 6 months' : 'Restore never tested');
    const meets321 = total >= 3 && media.size >= 2 && offsite;
    return {
      subject,
      plans: mine.map((p) => p.id),
      copies: total,
      media: [...media],
      offsite,
      lastAt,
      status: stale ? 'stale' : meets321 ? 'ok' : 'partial',
      gaps,
    };
  });
}

export interface CoverageSummary {
  subjects: number;
  ok: number;
  partial: number;
  stale: number;
  none: number;
  /** Share fully meeting 3-2-1, 0–100. */
  score: number;
}

export function coverageSummary(rows: CoverageRow[]): CoverageSummary {
  const count = (s: CoverageStatus) => rows.filter((r) => r.status === s).length;
  const ok = count('ok');
  return {
    subjects: rows.length,
    ok,
    partial: count('partial'),
    stale: count('stale'),
    none: count('none'),
    score: rows.length ? Math.round((ok / rows.length) * 100) : 100,
  };
}
