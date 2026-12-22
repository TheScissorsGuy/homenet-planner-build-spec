/** Row/DTO shapes returned by the API. Kept hand-written so the client never imports server code. */
import type { DeviceOnboarding } from './onboarding.js';
import type {
  AuditOp,
  DeviceStatus,
  DeviceType,
  Exposure,
  PoeStandard,
  PortMedia,
  Role,
  ServiceKind,
  CableType,
  PortFace,
} from './enums.js';
import type { ServicePort } from './schemas/service.js';
import type { ServiceProvides } from './coreservices.js';

export interface Timestamps {
  createdAt: string;
  updatedAt: string;
}

export interface Site extends Timestamps {
  id: string;
  name: string;
  address: string | null;
  timezone: string | null;
  /** Local DNS domain for exports and config generators (e.g. home.arpa). */
  domain: string | null;
  notes: string | null;
}

export interface Floor extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  level: number;
  elevationMm: number;
  ceilingHeightMm: number;
  notes: string | null;
}

export interface Room extends Timestamps {
  id: string;
  siteId: string;
  floorId: string;
  name: string;
  kind: string;
  ceilingHeightMm: number | null;
  notes: string | null;
}

export interface Rack extends Timestamps {
  id: string;
  siteId: string;
  roomId: string | null;
  name: string;
  uHeight: number;
  depthMm: number;
  maxWeightG: number | null;
  notes: string | null;
}

export interface Device extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  type: DeviceType;
  status: DeviceStatus;
  catalogItemId: string | null;
  vendor: string | null;
  model: string | null;
  serial: string | null;
  hostname: string | null;
  os: string | null;
  firmware: string | null;
  macs: string[];
  roomId: string | null;
  posX: number | null;
  posY: number | null;
  rackId: string | null;
  rackU: number | null;
  rackUnits: number | null;
  rackFace: 'front' | 'rear' | null;
  depthMm: number | null;
  weightG: number | null;
  critical: boolean;
  powerIdleW: number | null;
  powerMaxW: number | null;
  poeClass: number | null;
  poeDrawW: number | null;
  /** PSE budget for switches/injectors, W. */
  poeBudgetW: number | null;
  purchaseDate: string | null;
  purchasePriceCents: number | null;
  warrantyUntil: string | null;
  eolDate: string | null;
  replaceOn: string | null;
  tags: string[];
  photo: string | null;
  credentialRef: string | null;
  lights: Array<{ light: string; looks: string; means: string; ok: boolean }>;
  /** Open new-device checklist, or null. */
  onboarding: DeviceOnboarding | null;
  notes: string | null;
}

export interface Interface extends Timestamps {
  id: string;
  deviceId: string;
  name: string;
  speedMbps: number | null;
  media: PortMedia;
  poeCapable: boolean;
  poeStandard: PoeStandard;
  mode: string;
  nativeVlanId: string | null;
  taggedVlanIds: string[];
  mac: string | null;
  sort: number;
  notes: string | null;
}

export interface Link extends Timestamps {
  id: string;
  siteId: string;
  aInterfaceId: string;
  bInterfaceId: string;
  aFace: PortFace | null;
  bFace: PortFace | null;
  cableType: CableType;
  computedLengthMm: number | null;
  actualLengthMm: number | null;
  label: string | null;
  color: string | null;
  status: string;
  notes: string | null;
}

export interface IpAssignment extends Timestamps {
  id: string;
  siteId: string;
  subnetId: string | null;
  interfaceId: string | null;
  deviceId: string | null;
  address: string;
  kind: string;
  dnsName: string | null;
}

export interface Service extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  kind: ServiceKind;
  hostDeviceId: string | null;
  parentServiceId: string | null;
  version: string | null;
  ports: ServicePort[];
  exposure: Exposure;
  webUrl: string | null;
  /** Core roles it provides (DNS, DHCP, NTP …), for Core Services and the generators. */
  provides: ServiceProvides[];
  tags: string[];
  notes: string | null;
}

export interface ServiceDep {
  serviceId: string;
  dependsOnServiceId: string;
  kind: string;
}

export interface Outlet extends Timestamps {
  id: string;
  siteId: string;
  sourceType: string;
  sourceId: string | null;
  label: string;
  deviceId: string | null;
  battery: boolean;
  roomId: string | null;
}

/** Link as seen from one device: the remote end resolved. */
export interface DeviceConnection {
  link: Link;
  localInterface: Interface;
  remoteInterface: Interface;
  remoteDevice: Pick<Device, 'id' | 'name' | 'type'>;
}

export interface IotDetails {
  deviceId: string;
  protocol: string;
  parentDeviceId: string | null;
  cloudDependency: string;
  localControl: boolean;
  integration: string | null;
  batteryPct: number | null;
}

export interface DeviceDetail {
  device: Device;
  interfaces: Interface[];
  connections: DeviceConnection[];
  ips: IpAssignment[];
  services: Service[];
  outlets: Outlet[];
  iot: IotDetails | null;
  /** Devices that pair through this one (Zigbee coordinator, Thread border router …). */
  iotChildren: Array<Pick<Device, 'id' | 'name' | 'type'>>;
}

export interface ImpactItem {
  kind: 'link' | 'ip' | 'service' | 'outlet' | 'rack' | 'iot_child' | 'dependent_service' | 'info';
  severity: 'info' | 'warning' | 'error';
  message: string;
  entityType?: string;
  entityId?: string;
}

export interface ImpactReport {
  action: 'move' | 'decommission';
  deviceId: string;
  items: ImpactItem[];
  blocking: boolean;
}

export interface User {
  id: string;
  username: string;
  displayName: string | null;
  role: Role;
  disabled: boolean;
  createdAt: string;
}

export interface MeResponse {
  user: User | null;
  authDisabled: boolean;
  needsSetup: boolean;
  /** Signed in by Home Assistant (the add-on's sidebar panel): there is no HomeNet logout. */
  homeAssistant?: boolean;
  /** How phones, agents, kiosks and share links reach the server directly (PUBLIC_URL), if set. */
  publicUrl?: string | null;
}

export interface AuditEvent {
  id: string;
  ts: string;
  actorId: string | null;
  actorName: string;
  siteId: string | null;
  branchId: string;
  entityType: string;
  entityId: string;
  op: AuditOp;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changedKeys: string[];
  summary: string;
}

export interface SearchHit {
  entityType: string;
  entityId: string;
  title: string;
  snippet: string;
  url: string;
}

export interface SavedView {
  id: string;
  page: string;
  name: string;
  state: Record<string, unknown>;
}

export interface OverviewStats {
  devices: { total: number; byStatus: Record<string, number>; byType: Record<string, number> };
  services: { total: number; byExposure: Record<string, number> };
  rooms: number;
  racks: number;
  links: number;
  powerIdleW: number;
  powerMaxW: number;
  openAlerts: number;
  recent: AuditEvent[];
}

/** Server → client live event over /ws. */
export interface EntityEvent {
  type: 'entity';
  entityType: string;
  entityId: string;
  op: AuditOp;
  siteId: string | null;
  /** The plan branch the change was made on (absent = main). */
  branch?: string;
}

/** The lint engine finished a run for a site (after a write changed it). */
export interface LintEvent {
  type: 'lint';
  siteId: string;
  counts: { error: number; warning: number; info: number; suppressed: number };
  branch?: string;
}

export type LiveEvent = EntityEvent | LintEvent;
