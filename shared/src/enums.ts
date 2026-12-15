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
