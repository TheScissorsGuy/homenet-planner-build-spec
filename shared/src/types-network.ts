/** Network DTOs (Phase 2): VLANs, IPAM, policy, access profiles, lint. */
import type {
  ExceptionDirection,
  ExceptionTarget,
  InternetOverride,
  IpAssignmentKind,
  LintSeverity,
  PolicyAction,
  RemoteAccess,
  VlanRole,
} from './enums.js';
import type { Timestamps } from './types.js';

export interface Vlan extends Timestamps {
  id: string;
  siteId: string;
  vid: number;
  name: string;
  role: VlanRole | null;
  purpose: string | null;
  color: string | null;
  internet: PolicyAction;
  notes: string | null;
}

/** A VLAN plus where it's used, for the VLAN list. */
export interface VlanSummary extends Vlan {
  subnets: string[];
  accessPorts: number;
  trunkPorts: number;
  devices: number;
}

export interface Subnet extends Timestamps {
  id: string;
  siteId: string;
  vlanId: string | null;
  cidr: string;
  family: number;
  gateway: string | null;
  dns: string[];
  ntp: string[];
  /** The device that serves DHCP here; when empty, Core Services assumes the gateway. */
  dhcpServerId: string | null;
  /** DNS domain for this subnet's hosts; the site's domain when empty. */
  domain: string | null;
  notes: string | null;
}

export interface DhcpRange extends Timestamps {
  id: string;
  subnetId: string;
  start: string;
  end: string;
}

export interface SubnetSummary extends Subnet {
  /** Usable addresses (string: IPv6 counts overflow Number). */
  usable: string;
  /** Assigned addresses (static + reservation + dynamic rows). */
  assigned: number;
  /** Addresses inside DHCP pools. */
  pooled: string;
  /** (assigned + pooled) / usable, 0–1, for IPv4; null for IPv6. */
  utilization: number | null;
  nextFree: string | null;
  ranges: DhcpRange[];
}

export interface IpRow {
  id: string;
  siteId: string;
  subnetId: string | null;
  interfaceId: string | null;
  deviceId: string | null;
  address: string;
  kind: IpAssignmentKind;
  dnsName: string | null;
  createdAt: string;
  updatedAt: string;
  deviceName: string | null;
  interfaceName: string | null;
  mac: string | null;
}

export interface SubnetDetail {
  subnet: SubnetSummary;
  vlan: Vlan | null;
  ips: IpRow[];
}

export interface PolicyCell extends Timestamps {
  id: string;
  siteId: string;
  srcVlanId: string;
  dstVlanId: string;
  action: PolicyAction;
  ports: string[];
  notes: string | null;
}

export interface PolicyException extends Timestamps {
  id: string;
  siteId: string;
  deviceId: string;
  direction: ExceptionDirection;
  targetType: ExceptionTarget;
  target: string;
  ports: string[];
  action: 'allow' | 'deny';
  notes: string | null;
}

export interface Schedule extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  targetType: string;
  targetIds: string[];
  windows: Array<{ days: number[]; start: string; end: string }>;
  enabled: boolean;
}

export interface PolicyMatrix {
  vlans: Vlan[];
  cells: PolicyCell[];
  exceptions: PolicyException[];
  schedules: Schedule[];
}

/** Where an effective decision came from, most specific first. */
export type AccessSource = 'exception' | 'override' | 'matrix' | 'default' | 'vlan';

export interface AccessRule {
  /** The other side: a VLAN, a device, a CIDR or the internet. */
  peer: { type: ExceptionTarget; id: string; label: string };
  action: PolicyAction;
  ports: string[];
  source: AccessSource;
  note: string | null;
}

export interface EffectiveAccess {
  deviceId: string;
  deviceName: string;
  /** VLANs the device sits on, and how we know. */
  vlans: Array<{ id: string; vid: number; name: string; color: string | null; via: 'ip' | 'port' }>;
  internet: {
    action: PolicyAction | 'scheduled';
    source: AccessSource;
    scheduleName: string | null;
    note: string | null;
  };
  outbound: AccessRule[];
  inbound: AccessRule[];
  overrides: {
    internet: InternetOverride;
    scheduleId: string | null;
    remoteAccess: RemoteAccess;
    notes: string | null;
  };
  exceptions: PolicyException[];
  /** Things worth knowing, e.g. "no VLAN known: give it an IP or connect it to a switch port". */
  notes: string[];
}

export interface LintRef {
  type: string;
  id: string;
  label: string;
}

export interface LintFinding {
  /** Stable across runs: the same problem keeps the same key, so it can be suppressed. */
  key: string;
  ruleId: string;
  severity: LintSeverity;
  category: string;
  message: string;
  /** The main object the finding is about, linked in the UI. */
  entity: LintRef | null;
  /** Other objects involved (the other end of a cable, the colliding device …). */
  related: LintRef[];
  fixHint: string | null;
  url: string | null;
  suppressed: boolean;
}

export interface LintRuleInfo {
  id: string;
  title: string;
  category: string;
  description: string;
  source: string;
}

export interface LintReport {
  siteId: string;
  ranAt: string;
  durationMs: number;
  counts: Record<LintSeverity, number> & { suppressed: number };
  findings: LintFinding[];
  rules: LintRuleInfo[];
}

export interface Ipv6CheckItem {
  id: string;
  label: string;
  ok: boolean;
  detail: string | null;
}

export interface Ipv6Readiness {
  vlans: Array<{ vlanId: string; vid: number; name: string; ready: boolean; items: Ipv6CheckItem[] }>;
  devices: Array<{
    deviceId: string;
    name: string;
    v4: string[];
    v6: string[];
    ready: boolean;
    detail: string;
  }>;
}

/** One port on a faceplate: its VLAN config plus what is plugged in, traced through patch panels. */
export interface FaceplatePort {
  interfaceId: string;
  name: string;
  media: string;
  speedMbps: number | null;
  mode: string;
  nativeVlanId: string | null;
  taggedVlanIds: string[];
  poeCapable: boolean;
  poeStandard: string;
  /** installed: cabled to a device; planned: only planned cabling; dark: a run that ends at an empty jack; none. */
  linkState: 'installed' | 'planned' | 'dark' | 'none';
  /** The active device at the far end, if any. */
  peer: { deviceId: string; deviceName: string; interfaceId: string; interfaceName: string } | null;
  /** Patch panel / wall plate hops in between, e.g. ["pp-01 03", "wp-living A"]. */
  via: string[];
  poeDrawW: number | null;
}

export interface Faceplate {
  deviceId: string;
  deviceName: string;
  poeBudgetW: number | null;
  poeUsedW: number;
  ports: FaceplatePort[];
}
