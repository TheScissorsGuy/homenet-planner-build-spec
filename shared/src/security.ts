/**
 * Security model (§9): hardening checks per device type, security scores with their reasons,
 * firmware version comparison, port matching for "who can reach X?", certificate and exposure
 * states, MAC parsing for the allowlist, and the built-in home compliance baseline.
 *
 * Everything here is pure so the server (lint, reports) and the browser share one answer.
 */
import type { DeviceType } from './enums.js';
import { dateState } from './lifecycle.js';
import type { CheckStatus, ControlStatus, ExposureKind, ExposureProtocol } from './schemas/security.js';

// ---------------------------------------------------------------- hardening checks

/**
 * How a check is answered. `manual`: the user ticks it. The others are worked out from the plan;
 * an auto check that can't decide (no VLAN known, no latest version entered) falls back to the
 * stored manual answer.
 */
export type CheckAuto =
  | 'manual'
  | 'credential_ref'
  | 'firmware_current'
  | 'admin_not_from_untrusted'
  | 'upnp_listed'
  | 'mgmt_vlan'
  | 'segmented'
  | 'no_internet';

export interface HardeningCheckDef {
  key: string;
  title: string;
  help: string;
  /** 1 = good practice, 2 = important, 3 = critical. */
  weight: 1 | 2 | 3;
  appliesTo: readonly DeviceType[];
  auto: CheckAuto;
}

const NET_GEAR: readonly DeviceType[] = ['router', 'firewall', 'switch', 'access_point'];
const HOSTS: readonly DeviceType[] = ['server', 'nas', 'hypervisor', 'sbc', 'mini_pc'];
/** Devices with an admin login of their own. */
const MANAGED: readonly DeviceType[] = [
  ...NET_GEAR,
  ...HOSTS,
  'camera',
  'nvr',
  'iot_hub',
  'printer',
  'ups',
  'pdu',
];
const CLIENTS: readonly DeviceType[] = ['desktop', 'laptop', 'phone', 'tablet', 'tv'];

export const HARDENING_CHECKS: readonly HardeningCheckDef[] = [
  {
    key: 'default_password',
    title: 'Default admin password changed',
    help: 'Factory passwords are public. Set a unique one for each device.',
    weight: 3,
    appliesTo: [...MANAGED, 'modem'],
    auto: 'manual',
  },
  {
    key: 'credential_ref',
    title: 'Admin login kept in a password manager',
    help: "Set the device's credential reference (where the login is kept). The app never stores the password itself.",
    weight: 1,
    appliesTo: MANAGED,
    auto: 'credential_ref',
  },
  {
    key: 'firmware_current',
    title: 'Firmware is current',
    help: 'The installed version matches the newest one the vendor offers (Certificates & Firmware).',
    weight: 2,
    appliesTo: [...MANAGED, 'modem'],
    auto: 'firmware_current',
  },
  {
    key: 'auto_updates',
    title: 'Automatic security updates on',
    help: "Or a reminder to update by hand, for gear that can't update itself.",
    weight: 2,
    appliesTo: [...HOSTS, 'router', 'firewall', 'access_point', 'camera', 'nvr', 'iot_hub', ...CLIENTS],
    auto: 'manual',
  },
  {
    key: 'admin_not_from_untrusted',
    title: 'Admin interface not reachable from IoT or guest VLANs',
    help: 'Worked out from the policy matrix: no IoT, camera, guest or DMZ VLAN may open connections to it.',
    weight: 3,
    appliesTo: [...NET_GEAR, ...HOSTS, 'nvr', 'ups', 'pdu'],
    auto: 'admin_not_from_untrusted',
  },
  {
    key: 'upnp_off',
    title: 'UPnP off',
    help: 'UPnP lets any device open ports to the internet. Fails while a UPnP entry is listed under Exposure.',
    weight: 3,
    appliesTo: ['router', 'firewall'],
    auto: 'upnp_listed',
  },
  {
    key: 'remote_admin_off',
    title: 'Remote (WAN) admin off',
    help: 'Manage it from inside the network or over a VPN.',
    weight: 3,
    appliesTo: ['router', 'firewall', 'modem'],
    auto: 'manual',
  },
  {
    key: 'wps_off',
    title: 'WPS off',
    help: 'WPS PINs can be brute-forced.',
    weight: 1,
    appliesTo: ['access_point', 'router'],
    auto: 'manual',
  },
  {
    key: 'ssh_keys_only',
    title: 'SSH with keys only (password sign-in off)',
    help: 'Or SSH turned off entirely.',
    weight: 2,
    appliesTo: [...HOSTS, 'router', 'firewall'],
    auto: 'manual',
  },
  {
    key: 'mfa',
    title: 'Two-factor sign-in on',
    help: 'For admin accounts that support it.',
    weight: 1,
    appliesTo: ['nas', 'hypervisor', 'firewall', 'router'],
    auto: 'manual',
  },
  {
    key: 'mgmt_vlan',
    title: 'Managed from the management VLAN',
    help: 'Its management address is on a VLAN with the Management role.',
    weight: 1,
    appliesTo: [...NET_GEAR, 'ups', 'pdu'],
    auto: 'mgmt_vlan',
  },
  {
    key: 'unused_ports_off',
    title: 'Unused ports disabled or on a parking VLAN',
    help: "So a cable plugged into a spare port doesn't land on a trusted network.",
    weight: 1,
    appliesTo: ['switch'],
    auto: 'manual',
  },
  {
    key: 'segmented',
    title: 'On an IoT, camera or guest VLAN',
    help: "Kept off the trusted network, so a compromised device can't reach your computers.",
    weight: 2,
    appliesTo: ['camera', 'iot_device', 'tv', 'printer'],
    auto: 'segmented',
  },
  {
    key: 'no_internet',
    title: 'No internet access',
    help: 'Cameras and recorders rarely need it; their footage stays home.',
    weight: 2,
    appliesTo: ['camera', 'nvr'],
    auto: 'no_internet',
  },
  {
    key: 'backups',
    title: 'Configuration or data backed up',
    help: 'Automatic config backups arrive with the agent (Phase 15); tick this by hand until then.',
    weight: 1,
    appliesTo: ['router', 'firewall', 'switch', 'nas', 'server', 'hypervisor', 'iot_hub'],
    auto: 'manual',
  },
];

export const checksFor = (type: string): HardeningCheckDef[] =>
  HARDENING_CHECKS.filter((c) => (c.appliesTo as readonly string[]).includes(type));

export const hardeningCheck = (key: string): HardeningCheckDef | undefined =>
  HARDENING_CHECKS.find((c) => c.key === key);

// ---------------------------------------------------------------- versions

const vtokens = (v: string): string[] =>
  v
    .trim()
    .toLowerCase()
    .replace(/^v(?=\d)/, '')
    .split(/[.\-_+\s]+/)
    .filter(Boolean)
    // "10a" → "10", "a": numbers and letters compare separately.
    .flatMap((t) => t.match(/\d+|[a-z]+/g) ?? []);

const isNum = (t: string) => /^\d+$/.test(t);

/**
 * Compare two version strings: numeric parts as numbers, text parts as text. A trailing text
 * part marks a pre-release ("2.1-rc1" < "2.1"); extra zero parts don't count ("1.2" = "1.2.0").
 * Returns -1, 0 or 1, or null when either is blank.
 */
export function compareVersions(
  a: string | null | undefined,
  b: string | null | undefined,
): -1 | 0 | 1 | null {
  if (!a?.trim() || !b?.trim()) return null;
  const x = vtokens(a);
  const y = vtokens(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const p = x[i];
    const q = y[i];
    if (p === undefined || q === undefined) {
      const rest = (p === undefined ? y : x).slice(i);
      if (rest.every((t) => t === '0' || /^0+$/.test(t))) return 0;
      // The sign if the longer one is newer, flipped when it continues with text (a pre-release).
      const longerNewer = p === undefined ? -1 : 1;
      return (isNum(rest[0]!) ? longerNewer : -longerNewer) as -1 | 1;
    }
    if (p === q) continue;
    if (isNum(p) && isNum(q)) return Number(p) < Number(q) ? -1 : 1;
    if (isNum(p) !== isNum(q)) return isNum(p) ? 1 : -1; // 1.2.0 > 1.2.rc
    return p < q ? -1 : 1;
  }
  return 0;
}

export type FirmwareState = 'unknown' | 'current' | 'outdated';
export const FIRMWARE_STATE_LABELS: Record<FirmwareState, string> = {
  unknown: 'Unknown',
  current: 'Current',
  outdated: 'Update available',
};

export function firmwareState(
  current: string | null | undefined,
  latest: string | null | undefined,
): FirmwareState {
  const c = compareVersions(current, latest);
  if (c === null) return 'unknown';
  return c < 0 ? 'outdated' : 'current';
}

// ---------------------------------------------------------------- ports

export type L4 = 'tcp' | 'udp';

export interface PortSpec {
  kind: 'any' | 'icmp' | 'range';
  from: number;
  to: number;
  protocol: L4 | null;
}

/** "443/tcp", "8000-8100/udp", "icmp" or "any" (the policy matrix's format). */
export function parsePortSpec(spec: string): PortSpec | null {
  const s = spec.trim().toLowerCase();
  if (s === 'any') return { kind: 'any', from: 1, to: 65535, protocol: null };
  if (s === 'icmp') return { kind: 'icmp', from: 0, to: 0, protocol: null };
  const m = /^(\d{1,5})(?:-(\d{1,5}))?\/(tcp|udp)$/.exec(s);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return { kind: 'range', from: Math.min(from, to), to: Math.max(from, to), protocol: m[3] as L4 };
}

export function portSpecMatches(spec: string, port: number, protocol: L4): boolean {
  const p = parsePortSpec(spec);
  if (!p) return false;
  if (p.kind === 'any') return true;
  if (p.kind === 'icmp') return false;
  return p.protocol === protocol && port >= p.from && port <= p.to;
}

/**
 * Whether traffic under a policy decision reaches a port. Without a port, a "limited" decision
 * reaches "some" ports.
 */
export function reachesPort(
  action: 'allow' | 'limited' | 'deny',
  ports: readonly string[],
  query: { port: number; protocol: L4 } | null,
): 'yes' | 'no' | 'some' {
  if (action === 'deny') return 'no';
  if (action === 'allow') return 'yes';
  if (!query) return ports.length ? 'some' : 'no';
  return ports.some((s) => portSpecMatches(s, query.port, query.protocol)) ? 'yes' : 'no';
}

/** An exposure's ports as policy specs: "443" + tcp → ["443/tcp"]; both → tcp and udp. */
export function exposurePortSpecs(port: string | null | undefined, protocol: ExposureProtocol): string[] {
  if (!port) return ['any'];
  const protos: L4[] = protocol === 'both' ? ['tcp', 'udp'] : [protocol];
  return protos.map((p) => `${port}/${p}`);
}

// ---------------------------------------------------------------- MACs

/** aa:bb:cc:dd:ee:ff from any common spelling (dashes, Cisco dots, bare hex); null if not a MAC. */
export function normalizeMac(raw: string): string | null {
  const hex = raw
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12 || !/^[0-9a-f:.\-\s]+$/.test(raw.trim().toLowerCase())) return null;
  return hex.match(/../g)!.join(':');
}

const MAC_RE =
  /\b([0-9a-f]{2}([:-])(?:[0-9a-f]{2}\2){4}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\b/i;
/** Words in lease and ARP tables that aren't host names. */
const NOT_HOSTNAMES = new Set([
  'at',
  'on',
  'dev',
  'lladdr',
  'ether',
  'static',
  'dynamic',
  'reachable',
  'stale',
  'permanent',
  'delay',
  'probe',
  'failed',
  'incomplete',
  'expires',
  'never',
  'active',
  'lease',
  'leased',
  'reserved',
  'ipv4',
]);
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;

export interface ParsedSighting {
  mac: string;
  ip: string | null;
  hostname: string | null;
}

/**
 * Lines pasted from a router's DHCP lease or ARP table → sightings. Each line needs a MAC; an
 * IPv4 address and a host name (the first other word that looks like one) are picked up if present.
 * Later lines for the same MAC win.
 */
export function parseSightingsText(text: string): ParsedSighting[] {
  const out = new Map<string, ParsedSighting>();
  for (const line of text.split(/\r?\n/)) {
    const m = MAC_RE.exec(line);
    if (!m) continue;
    const mac = normalizeMac(m[1]!);
    if (!mac) continue;
    const ip = IPV4_RE.exec(line)?.[0] ?? null;
    const rest = line.replace(m[0], ' ').replace(ip ?? '\u0000', ' ');
    const hostname =
      rest
        .split(/[\s,;|\t]+/)
        .map((w) => w.replace(/^["'[(]+|["'\])]+$/g, ''))
        .find(
          (w) =>
            /^[a-z0-9][a-z0-9._-]{0,62}$/i.test(w) &&
            /[a-z]/i.test(w) &&
            !/^\d+[smhd]?$/i.test(w) &&
            !NOT_HOSTNAMES.has(w.toLowerCase()) &&
            !/^(eth|en|wl|wlan|br|bond|vlan|igc|ix|em|re)\w*\d$/i.test(w),
        ) ?? null;
    out.set(mac, { mac, ip, hostname });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- certificates and exposure states

export type CertState = 'unknown' | 'valid' | 'expiring' | 'expired';
export const CERT_STATE_LABELS: Record<CertState, string> = {
  unknown: 'No expiry date',
  valid: 'Valid',
  expiring: 'Expiring soon',
  expired: 'Expired',
};

export function certState(notAfter: string | null | undefined, today: string, warnDays: number): CertState {
  const s = dateState(notAfter, today, warnDays);
  return s === 'none' ? 'unknown' : s === 'past' ? 'expired' : s === 'soon' ? 'expiring' : 'valid';
}

export type ExposureState = 'ok' | 'due' | 'overdue' | 'incomplete' | 'disabled';
export const EXPOSURE_STATE_LABELS: Record<ExposureState, string> = {
  ok: 'Reviewed',
  due: 'Review due soon',
  overdue: 'Review overdue',
  incomplete: 'Needs an owner, reason and review date',
  disabled: 'Off',
};

export interface ExposureFacts {
  enabled: boolean;
  owner?: string | null;
  reason?: string | null;
  reviewDate?: string | null;
}

/** Reviews count as "due" within this many days of the date. */
export const REVIEW_SOON_DAYS = 30;

export function exposureState(
  e: ExposureFacts,
  today: string,
): { state: ExposureState; missing: Array<'owner' | 'reason' | 'reviewDate'> } {
  const missing: Array<'owner' | 'reason' | 'reviewDate'> = [];
  if (!e.owner?.trim()) missing.push('owner');
  if (!e.reason?.trim()) missing.push('reason');
  if (!e.reviewDate) missing.push('reviewDate');
  if (!e.enabled) return { state: 'disabled', missing };
  if (missing.length) return { state: 'incomplete', missing };
  const d = dateState(e.reviewDate, today, REVIEW_SOON_DAYS);
  return { state: d === 'past' ? 'overdue' : d === 'soon' ? 'due' : 'ok', missing };
}

export function exposureSummary(e: {
  kind: ExposureKind;
  protocol: ExposureProtocol;
  externalPort?: string | null;
  targetPort?: string | null;
  target: string;
}): string {
  const proto = e.protocol === 'both' ? 'tcp+udp' : e.protocol;
  switch (e.kind) {
    case 'upnp':
      return `UPnP on ${e.target}`;
    case 'dmz':
      return `DMZ → ${e.target}`;
    case 'tunnel':
      return `Tunnel → ${e.target}${e.targetPort ? `:${e.targetPort}` : ''}`;
    case 'public_service':
      return `${e.target}${e.externalPort ? ` (${e.externalPort}/${proto})` : ''}`;
    default: {
      const to = e.targetPort && e.targetPort !== e.externalPort ? `:${e.targetPort}` : '';
      return `${e.externalPort ?? '?'}/${proto} → ${e.target}${to}`;
    }
  }
}

// ---------------------------------------------------------------- scores

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

export const gradeOf = (score: number): Grade =>
  score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';

export interface ScoreReason {
  text: string;
  /** Points taken off (positive). */
  points: number;
  href?: string | null;
}

export interface Score {
  score: number;
  grade: Grade;
  reasons: ScoreReason[];
}

/** Points lost per unit of check weight. */
export const FAIL_POINTS = 8;
export const TODO_POINTS = 3;

export interface ScoreInput {
  checks: ReadonlyArray<{ title: string; weight: number; status: CheckStatus }>;
  exposures: ReadonlyArray<{ label: string; state: ExposureState }>;
  certificates: ReadonlyArray<{ commonName: string; state: CertState }>;
}

const finish = (reasons: ScoreReason[]): Score => {
  const kept = reasons.filter((r) => r.points > 0).sort((a, b) => b.points - a.points);
  const score = Math.max(0, Math.min(100, 100 - kept.reduce((a, r) => a + r.points, 0)));
  return { score, grade: gradeOf(score), reasons: kept };
};

/**
 * 100 minus points: failed checks cost weight × 8, unchecked ones weight × 3; every live internet
 * exposure costs 5 and 10 more while it lacks an owner/reason/review or the review is overdue;
 * expired certificates cost 10 and expiring ones 5. Null when nothing applies to the device.
 */
export function deviceScore(input: ScoreInput): Score | null {
  const applicable = input.checks.filter((c) => c.status !== 'na');
  if (!applicable.length && !input.exposures.length && !input.certificates.length) return null;
  const reasons: ScoreReason[] = [];
  for (const c of applicable) {
    if (c.status === 'fail') reasons.push({ text: `Not done: ${c.title}`, points: c.weight * FAIL_POINTS });
    else if (c.status === 'todo')
      reasons.push({ text: `Not checked: ${c.title}`, points: c.weight * TODO_POINTS });
  }
  for (const e of input.exposures) {
    if (e.state === 'disabled') continue;
    reasons.push({ text: `Open to the internet: ${e.label}`, points: 5 });
    if (e.state === 'overdue') reasons.push({ text: `Review overdue: ${e.label}`, points: 10 });
    if (e.state === 'incomplete')
      reasons.push({ text: `No owner, reason or review date: ${e.label}`, points: 10 });
  }
  for (const c of input.certificates) {
    if (c.state === 'expired') reasons.push({ text: `Certificate expired: ${c.commonName}`, points: 10 });
    if (c.state === 'expiring') reasons.push({ text: `Certificate expiring: ${c.commonName}`, points: 5 });
  }
  return finish(reasons);
}

export interface VlanScoreInput {
  deviceScores: readonly number[];
  /** Policy problems that belong to the VLAN itself (an IoT VLAN allowed into Trusted, …). */
  issues: readonly ScoreReason[];
}

/**
 * The mean of its devices' scores, minus the VLAN's own policy issues. Null for a VLAN with no
 * scored devices and no issues.
 */
export function vlanScore(input: VlanScoreInput): Score | null {
  if (!input.deviceScores.length && !input.issues.length) return null;
  const mean = input.deviceScores.length
    ? input.deviceScores.reduce((a, b) => a + b, 0) / input.deviceScores.length
    : 100;
  const reasons: ScoreReason[] = [];
  if (mean < 100) reasons.push({ text: 'Average of its devices', points: Math.round(100 - mean) });
  return finish([...reasons, ...input.issues]);
}

/** The site: the mean device score, minus every VLAN-level policy issue. */
export function siteScore(deviceScores: readonly number[], vlanIssues: readonly ScoreReason[]): Score | null {
  return vlanScore({ deviceScores, issues: vlanIssues });
}

// ---------------------------------------------------------------- compliance

export const BASELINE_FRAMEWORK = 'Home baseline';

export interface BaselineControl {
  key: string;
  title: string;
  description: string;
  /** Where the evidence lives in the app. */
  href: string;
  /** Worked out from the plan; manual controls are ticked by hand. */
  auto: boolean;
}

/** A CIS-style baseline for a home network, each control mapped to evidence in the app. */
export const HOME_BASELINE: readonly BaselineControl[] = [
  {
    key: 'HB-1',
    title: 'Know what is on the network',
    description: 'Active devices are in the inventory with a room and a MAC or IP address.',
    href: '/inventory/devices',
    auto: true,
  },
  {
    key: 'HB-2',
    title: 'Unknown devices are flagged',
    description: 'MAC allowlist mode is on and no unknown device is waiting for a decision.',
    href: '/security/hardening?tab=macs',
    auto: true,
  },
  {
    key: 'HB-3',
    title: 'IoT, cameras and guests are kept apart',
    description:
      'There is at least one IoT, camera or guest VLAN, and none of them may open connections into Management, Trusted or Servers.',
    href: '/network/vlans?tab=matrix',
    auto: true,
  },
  {
    key: 'HB-4',
    title: 'Guests reach only the internet',
    description: 'Every guest VLAN is denied (or limited) towards every other VLAN.',
    href: '/network/vlans?tab=matrix',
    auto: true,
  },
  {
    key: 'HB-5',
    title: 'Internet exposure is owned and reviewed',
    description:
      "Every port forward, tunnel, UPnP and DMZ entry has an owner, a reason and a review date that hasn't passed.",
    href: '/security/exposure',
    auto: true,
  },
  {
    key: 'HB-6',
    title: 'Default passwords changed',
    description: 'From the hardening checklists.',
    href: '/security/hardening',
    auto: true,
  },
  {
    key: 'HB-7',
    title: 'Admin interfaces are not reachable from IoT or guest',
    description: 'From the policy matrix, for routers, switches, APs, servers and storage.',
    href: '/security/hardening',
    auto: true,
  },
  {
    key: 'HB-8',
    title: 'Firmware is kept current',
    description: 'No device with a newer version available.',
    href: '/security/certificates?tab=firmware',
    auto: true,
  },
  {
    key: 'HB-9',
    title: 'No expired certificates',
    description: 'From the certificate tracker.',
    href: '/security/certificates',
    auto: true,
  },
  {
    key: 'HB-10',
    title: 'Wi-Fi is encrypted',
    description: 'No open SSIDs (Enhanced Open counts as encrypted).',
    href: '/network/wifi',
    auto: true,
  },
  {
    key: 'HB-11',
    title: 'Admin logins are in a password manager',
    description: 'Managed devices have a credential reference.',
    href: '/security/hardening',
    auto: true,
  },
  {
    key: 'HB-12',
    title: 'Critical gear is on battery',
    description: 'No critical or core device without a UPS.',
    href: '/inventory/power',
    auto: true,
  },
  {
    key: 'HB-13',
    title: 'Nothing past end of life',
    description: 'No active device past its vendor end-of-life date.',
    href: '/inventory/lifecycle',
    auto: true,
  },
  {
    key: 'HB-14',
    title: 'Backups exist and a restore has been tested',
    description: 'Checked by hand until backup coverage arrives with the agent (Phase 15).',
    href: '/security/compliance',
    auto: false,
  },
  {
    key: 'HB-15',
    title: 'Someone else can recover the network',
    description: 'A written guide (the Network Bible, Phase 11) and contacts someone else can find.',
    href: '/security/compliance',
    auto: false,
  },
];

/**
 * Roll per-item statuses into one control status: all met → pass, none → fail, some → partial.
 * N/A items don't count; nothing to judge → na; anything unchecked keeps a full pass from
 * being claimed.
 */
export function aggregateStatus(statuses: readonly CheckStatus[]): ControlStatus {
  const judged = statuses.filter((s) => s !== 'na');
  if (!judged.length) return 'na';
  const pass = judged.filter((s) => s === 'pass').length;
  const fail = judged.filter((s) => s === 'fail').length;
  if (pass === judged.length) return 'pass';
  if (!pass && !fail) return 'todo';
  if (!pass) return 'fail';
  return 'partial';
}

/** A share-based control: met at or above `pass`, partly at or above `partial`. */
export const shareStatus = (share: number, pass = 0.9, partial = 0.5): ControlStatus =>
  share >= pass ? 'pass' : share >= partial ? 'partial' : 'fail';

// ---------------------------------------------------------------- views (API responses)

export interface VlanRef {
  id: string;
  vid: number;
  name: string;
  role: string | null;
}

export interface ExposureView {
  id: string;
  kind: ExposureKind;
  protocol: ExposureProtocol;
  externalPort: string | null;
  targetDeviceId: string | null;
  targetDeviceName: string | null;
  targetAddress: string | null;
  targetPort: string | null;
  serviceId: string | null;
  serviceName: string | null;
  owner: string | null;
  reason: string | null;
  reviewDate: string | null;
  enabled: boolean;
  label: string;
  state: ExposureState;
  missing: Array<'owner' | 'reason' | 'reviewDate'>;
}

export interface UnlistedService {
  id: string;
  name: string;
  hostDeviceId: string | null;
  hostName: string | null;
  ports: string[];
}

export interface ExposureReport {
  exposures: ExposureView[];
  /** Services marked "internet" with no exposure entry pointing at them. */
  unlisted: UnlistedService[];
  reviewIntervalDays: number;
}

export interface AccessRuleRef {
  source: 'matrix' | 'default' | 'exception' | 'exposure' | 'same-vlan';
  label: string;
  href: string | null;
}

export interface AccessPathSource {
  kind: 'internet' | 'vlan' | 'device';
  id: string | null;
  label: string;
  role: string | null;
  action: 'allow' | 'limited' | 'deny';
  /** For the queried port; without one, "some" for a limited rule. */
  reaches: 'yes' | 'no' | 'some';
  ports: string[];
  rule: AccessRuleRef;
  /** The way traffic goes, in words: source → gateway → target. */
  hops: string[];
  /** Devices that sit on the source VLAN (or the one device). */
  devices: Array<{ id: string; name: string }>;
}

export interface AccessPathsView {
  target: {
    id: string;
    name: string;
    type: string;
    vlans: VlanRef[];
    services: Array<{ id: string; name: string; ports: string[] }>;
  };
  query: { port: number; protocol: L4 } | null;
  sources: AccessPathSource[];
  summary: { vlans: number; devices: number; internet: boolean };
  notes: string[];
}

export interface CheckResult {
  key: string;
  title: string;
  help: string;
  weight: number;
  status: CheckStatus;
  auto: boolean;
  /** Why an auto check came out the way it did. */
  evidence: string | null;
  notes: string | null;
  checkedAt: string | null;
}

export interface FirmwareRow {
  deviceId: string;
  name: string;
  type: string;
  vendor: string | null;
  model: string | null;
  current: string | null;
  latest: string | null;
  state: FirmwareState;
  checkedAt: string | null;
  notes: string | null;
}

export interface CertificateView {
  id: string;
  commonName: string;
  sans: string[];
  issuer: string | null;
  notBefore: string | null;
  notAfter: string | null;
  fingerprint: string | null;
  deviceId: string | null;
  deviceName: string | null;
  serviceId: string | null;
  serviceName: string | null;
  source: string;
  state: CertState;
  daysLeft: number | null;
}

export interface DeviceSecurity {
  deviceId: string;
  name: string;
  type: string;
  status: string;
  vlans: VlanRef[];
  checks: CheckResult[];
  score: Score | null;
  firmware: FirmwareRow | null;
  certificates: CertificateView[];
  exposures: ExposureView[];
}

export interface VlanSecurity extends VlanRef {
  deviceCount: number;
  score: Score | null;
}

export interface SecuritySummary {
  site: Score | null;
  devices: Array<{
    deviceId: string;
    name: string;
    type: string;
    score: Score | null;
    todo: number;
    fail: number;
  }>;
  vlans: VlanSecurity[];
}

export interface ControlResult {
  framework: string;
  key: string;
  title: string;
  description: string | null;
  status: ControlStatus;
  auto: boolean;
  evidence: string | null;
  href: string | null;
  notes: string | null;
  /** A user-defined control (editable, deletable). */
  custom: boolean;
  id: string | null;
}

export interface ComplianceReport {
  siteName: string;
  generatedAt: string;
  frameworks: string[];
  controls: ControlResult[];
}

export interface MacSightingView {
  id: string;
  mac: string;
  ip: string | null;
  hostname: string | null;
  source: string;
  firstSeen: string;
  lastSeen: string;
  seenCount: number;
  approved: boolean;
  note: string | null;
  /** The inventory device with this MAC, if any. */
  known: { deviceId: string; name: string } | null;
}

// ---------------------------------------------------------------- report export

const CONTROL_LABEL: Record<ControlStatus, string> = {
  todo: 'To do',
  pass: 'Met',
  partial: 'Partly met',
  fail: 'Not met',
  na: 'N/A',
};

const mdCell = (s: string | null | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** The compliance report as Markdown: one table per framework, then a tally. */
export function complianceMarkdown(r: ComplianceReport): string {
  const lines = [
    `# Compliance report: ${r.siteName}`,
    '',
    `Generated ${r.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`,
    '',
  ];
  for (const fw of r.frameworks) {
    const rows = r.controls.filter((c) => c.framework === fw);
    if (!rows.length) continue;
    const met = rows.filter((c) => c.status === 'pass').length;
    const judged = rows.filter((c) => c.status !== 'na').length;
    lines.push(`## ${fw}`, '', `${met} of ${judged} controls met.`, '');
    lines.push('| Control | Title | Status | Evidence | Notes |', '| --- | --- | --- | --- | --- |');
    for (const c of rows)
      lines.push(
        `| ${mdCell(c.key)} | ${mdCell(c.title)} | ${CONTROL_LABEL[c.status]} | ${mdCell(c.evidence)} | ${mdCell(c.notes)} |`,
      );
    lines.push('');
  }
  return lines.join('\n');
}

const csvCell = (s: string | null | undefined) => {
  const v = s ?? '';
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

export function complianceCsv(r: ComplianceReport): string {
  const head = 'framework,control,title,status,automatic,evidence,notes';
  const rows = r.controls.map((c) =>
    [c.framework, c.key, c.title, CONTROL_LABEL[c.status], c.auto ? 'yes' : 'no', c.evidence, c.notes]
      .map(csvCell)
      .join(','),
  );
  return [head, ...rows].join('\r\n') + '\r\n';
}
