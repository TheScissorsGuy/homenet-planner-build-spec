/** Enumerations shared by client, server and (later) extensions. */

export const ROLES = ['viewer', 'editor', 'owner'] as const;
export type Role = (typeof ROLES)[number];

/** True when `actual` meets or exceeds `required` (viewer < editor < owner). */
export function hasRole(actual: Role | null | undefined, required: Role): boolean {
  if (!actual) return false;
  return ROLES.indexOf(actual) >= ROLES.indexOf(required);
}

export const DEVICE_TYPES = [
  'modem',
  'ont',
  'router',
  'firewall',
  'switch',
  'access_point',
  'server',
  'nas',
  'hypervisor',
  'sbc',
  'mini_pc',
  'desktop',
  'laptop',
  'phone',
  'tablet',
  'tv',
  'printer',
  'camera',
  'nvr',
  'iot_hub',
  'iot_device',
  'ups',
  'pdu',
  'patch_panel',
  'wall_plate',
  'keystone',
  'other',
] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export const DEVICE_TYPE_LABELS: Record<DeviceType, string> = {
  modem: 'Modem',
  ont: 'ONT',
  router: 'Router',
  firewall: 'Firewall',
  switch: 'Switch',
  access_point: 'Access point',
  server: 'Server',
  nas: 'NAS',
  hypervisor: 'Hypervisor',
  sbc: 'SBC',
  mini_pc: 'Mini PC',
  desktop: 'Desktop',
  laptop: 'Laptop',
  phone: 'Phone',
  tablet: 'Tablet',
  tv: 'TV / Media',
  printer: 'Printer',
  camera: 'Camera',
  nvr: 'NVR',
  iot_hub: 'IoT hub',
  iot_device: 'IoT device',
  ups: 'UPS',
  pdu: 'PDU',
  patch_panel: 'Patch panel',
  wall_plate: 'Wall plate',
  keystone: 'Keystone',
  other: 'Other',
};

/** Passive termination points: modelled as devices with ports so links are always port↔port. */
export const PASSIVE_DEVICE_TYPES: readonly DeviceType[] = ['patch_panel', 'wall_plate', 'keystone'];

export const DEVICE_STATUSES = ['planned', 'active', 'spare', 'retired'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export const RACK_FACES = ['front', 'rear'] as const;

export const PORT_MEDIA = ['rj45', 'sfp', 'sfp_plus', 'sfp28', 'qsfp', 'wifi', 'usb', 'other'] as const;
export type PortMedia = (typeof PORT_MEDIA)[number];

export const POE_STANDARDS = ['none', 'af', 'at', 'bt3', 'bt4', 'passive24', 'passive48'] as const;
export type PoeStandard = (typeof POE_STANDARDS)[number];

/** A passive port has a front (patch cord) and a rear (in-wall/punch-down) side. */
export const PORT_FACES = ['front', 'rear'] as const;
export type PortFace = (typeof PORT_FACES)[number];

export const PORT_MODES = ['access', 'trunk', 'routed', 'none'] as const;

export const CABLE_TYPES = [
  'cat5e',
  'cat6',
  'cat6a',
  'cat8',
  'fiber_om3',
  'fiber_om4',
  'fiber_os2',
  'dac',
  'aoc',
  'coax',
  'other',
] as const;
export type CableType = (typeof CABLE_TYPES)[number];

export const LINK_STATUSES = ['planned', 'installed', 'faulty', 'removed'] as const;

export const SERVICE_KINDS = ['os', 'vm', 'container', 'app', 'service'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

export const EXPOSURE_LEVELS = ['local', 'lan', 'vlan', 'internet'] as const;
export type Exposure = (typeof EXPOSURE_LEVELS)[number];
export const EXPOSURE_LABELS: Record<Exposure, string> = {
  local: 'Local only',
  lan: 'LAN',
  vlan: 'VLAN-wide',
  internet: 'Internet',
};

export const IOT_PROTOCOLS = [
  'wifi',
  'zigbee',
  'zwave',
  'thread',
  'matter',
  'ble',
  'rf433',
  'ethernet',
] as const;
export const CLOUD_DEPENDENCY = ['none', 'optional', 'required'] as const;

export const IP_ASSIGNMENT_KINDS = ['static', 'reservation', 'dynamic'] as const;

export const ROOM_KINDS = [
  'room',
  'closet',
  'garage',
  'outdoor',
  'hallway',
  'attic',
  'basement',
  'other',
] as const;

export const AUDIT_OPS = ['create', 'update', 'delete'] as const;
export type AuditOp = (typeof AUDIT_OPS)[number];

export const MAIN_BRANCH = 'main';

// ---------------------------------------------------------------- network (Phase 2)

export type IpAssignmentKind = (typeof IP_ASSIGNMENT_KINDS)[number];

/** Matrix cell and per-VLAN internet access. "limited" allows only the listed ports. */
export const POLICY_ACTIONS = ['allow', 'limited', 'deny'] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];

/** What a VLAN is for. Lets lint rules reason about placement ("IoT on the trusted VLAN"). */
export const VLAN_ROLES = [
  'management',
  'trusted',
  'servers',
  'iot',
  'iot_isolated',
  'cameras',
  'guest',
  'dmz',
  'other',
] as const;
export type VlanRole = (typeof VLAN_ROLES)[number];
export const VLAN_ROLE_LABELS: Record<VlanRole, string> = {
  management: 'Management',
  trusted: 'Trusted',
  servers: 'Servers',
  iot: 'IoT',
  iot_isolated: 'IoT (no internet)',
  cameras: 'Cameras',
  guest: 'Guest',
  dmz: 'DMZ',
  other: 'Other',
};
/** Roles whose devices shouldn't be able to start connections into the sensitive ones. */
export const UNTRUSTED_VLAN_ROLES: readonly VlanRole[] = ['iot', 'iot_isolated', 'cameras', 'guest', 'dmz'];
export const SENSITIVE_VLAN_ROLES: readonly VlanRole[] = ['management', 'trusted', 'servers'];

export interface VlanTemplateEntry {
  vid: number;
  name: string;
  role: VlanRole;
  purpose: string;
  color: string;
  internet: PolicyAction;
}

/** The §7.3 starter template. Colors are fixed so a VLAN looks the same everywhere. */
export const VLAN_TEMPLATE: readonly VlanTemplateEntry[] = [
  {
    vid: 10,
    name: 'Management',
    role: 'management',
    purpose: 'Switch, AP and firewall management',
    color: '#64748b',
    internet: 'limited',
  },
  {
    vid: 20,
    name: 'Trusted',
    role: 'trusted',
    purpose: 'Family laptops, phones and desktops',
    color: '#22c55e',
    internet: 'allow',
  },
  {
    vid: 30,
    name: 'Servers',
    role: 'servers',
    purpose: 'NAS, hypervisors and self-hosted apps',
    color: '#3b82f6',
    internet: 'allow',
  },
  {
    vid: 40,
    name: 'IoT',
    role: 'iot',
    purpose: 'Smart devices that need the internet',
    color: '#f59e0b',
    internet: 'allow',
  },
  {
    vid: 41,
    name: 'IoT-NoInternet',
    role: 'iot_isolated',
    purpose: 'Local-only smart devices',
    color: '#eab308',
    internet: 'deny',
  },
  {
    vid: 50,
    name: 'Cameras',
    role: 'cameras',
    purpose: 'PoE cameras, recorded locally',
    color: '#ef4444',
    internet: 'deny',
  },
  {
    vid: 60,
    name: 'Guest',
    role: 'guest',
    purpose: 'Guest Wi-Fi, internet only',
    color: '#a855f7',
    internet: 'allow',
  },
  {
    vid: 70,
    name: 'DMZ',
    role: 'dmz',
    purpose: 'Internet-facing services',
    color: '#ec4899',
    internet: 'allow',
  },
];

/**
 * Starter matrix for the template, by role: [from, to, action, ports]. Anything not listed falls
 * back to the default (allow inside a VLAN, deny between VLANs).
 */
export const POLICY_TEMPLATE: ReadonlyArray<[VlanRole, VlanRole, PolicyAction, string[]]> = [
  ['management', 'trusted', 'allow', []],
  ['management', 'servers', 'allow', []],
  ['management', 'iot', 'allow', []],
  ['management', 'cameras', 'allow', []],
  ['trusted', 'management', 'limited', ['443/tcp', '22/tcp']],
  ['trusted', 'servers', 'allow', []],
  ['trusted', 'iot', 'allow', []],
  ['trusted', 'iot_isolated', 'allow', []],
  ['trusted', 'cameras', 'limited', ['443/tcp', '554/tcp']],
  ['servers', 'iot', 'allow', []],
  ['servers', 'iot_isolated', 'allow', []],
  ['servers', 'cameras', 'allow', []],
  ['iot', 'servers', 'limited', ['53/udp', '8123/tcp']],
  ['iot_isolated', 'servers', 'limited', ['53/udp', '8123/tcp']],
  ['cameras', 'servers', 'limited', ['53/udp']],
  ['guest', 'guest', 'deny', []],
  ['dmz', 'servers', 'limited', ['8096/tcp']],
];

/** Neutral fallback palette for VLANs without a chosen color, picked by VID. */
export const VLAN_PALETTE = [
  '#64748b',
  '#22c55e',
  '#3b82f6',
  '#f59e0b',
  '#ef4444',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#eab308',
  '#6366f1',
  '#84cc16',
  '#f97316',
] as const;
export const vlanColor = (vid: number, color?: string | null): string =>
  color || VLAN_PALETTE[Math.abs(vid) % VLAN_PALETTE.length]!;

export const EXCEPTION_DIRECTIONS = ['outbound', 'inbound'] as const;
export type ExceptionDirection = (typeof EXCEPTION_DIRECTIONS)[number];
export const EXCEPTION_TARGETS = ['vlan', 'device', 'internet', 'cidr'] as const;
export type ExceptionTarget = (typeof EXCEPTION_TARGETS)[number];

export const INTERNET_OVERRIDES = ['inherit', 'allow', 'limited', 'deny', 'scheduled'] as const;
export type InternetOverride = (typeof INTERNET_OVERRIDES)[number];
export const REMOTE_ACCESS = ['none', 'vpn', 'port_forward', 'tunnel'] as const;
export type RemoteAccess = (typeof REMOTE_ACCESS)[number];

export const LINT_SEVERITIES = ['error', 'warning', 'info'] as const;
export type LintSeverity = (typeof LINT_SEVERITIES)[number];

/** PoE standards that can power a device of the given class (802.3af/at/bt). */
export const POE_RANK: Record<string, number> = {
  none: 0,
  passive24: 0,
  passive48: 0,
  af: 1,
  at: 2,
  bt3: 3,
  bt4: 4,
};
export const poeRankForClass = (cls: number): number => (cls <= 3 ? 1 : cls === 4 ? 2 : cls <= 6 ? 3 : 4);
