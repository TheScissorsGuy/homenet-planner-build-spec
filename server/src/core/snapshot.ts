/**
 * An in-memory, indexed copy of one site's plan. Home networks are small (hundreds of rows), so
 * loading a whole site is a few milliseconds and lets the lint rules, cable tracing, faceplates
 * and access profiles work on plain maps instead of issuing many little queries.
 */
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { DbTx } from './mutate.js';
import * as s from '../db/schema/index.js';
import {
  todayIso,
  zPowerSettings,
  zSecuritySettings,
  zStandards,
  zWifiSettings,
  type PowerSettings,
  type SecuritySettings,
  type Standards,
  type WifiSettings,
  type WifiCalibration,
} from '@homenet/shared';
import { getSetting } from '../modules/misc.js';

export type DeviceRow = typeof s.devices.$inferSelect;
export type InterfaceRow = typeof s.interfaces.$inferSelect;
export type LinkRow = typeof s.links.$inferSelect;
export type VlanRow = typeof s.vlans.$inferSelect;
export type SubnetRow = typeof s.subnets.$inferSelect;
export type DhcpRangeRow = typeof s.dhcpRanges.$inferSelect;
export type IpRowDb = typeof s.ipAssignments.$inferSelect;
export type ServiceRow = typeof s.services.$inferSelect;
export type IotRow = typeof s.iotDetails.$inferSelect;
export type OutletRow = typeof s.outlets.$inferSelect;
export type RackRow = typeof s.racks.$inferSelect;
export type PolicyRow = typeof s.firewallPolicies.$inferSelect;
export type ExceptionRow = typeof s.policyExceptions.$inferSelect;
export type ScheduleRow = typeof s.schedules.$inferSelect;
export type AccessProfileRow = typeof s.accessProfiles.$inferSelect;
export type RoomRow = typeof s.rooms.$inferSelect;
export type FloorRow = typeof s.floors.$inferSelect;
export type RouteRow = typeof s.cableRoutes.$inferSelect;
export type ConduitRow = typeof s.conduits.$inferSelect;
export type RiserRow = typeof s.risers.$inferSelect;
export type PlanPathRow = typeof s.planPaths.$inferSelect;
export type RackItemRow = typeof s.rackItems.$inferSelect;
export type SpareRow = typeof s.spares.$inferSelect;
export type UpsRow = typeof s.upses.$inferSelect;
export type WallRow = typeof s.walls.$inferSelect;
export type OpeningRow = typeof s.openings.$inferSelect;
export type SsidRow = typeof s.ssids.$inferSelect;
export type RadioRow = typeof s.wifiRadios.$inferSelect;
export type WifiReadingRow = typeof s.wifiReadings.$inferSelect;
export type ExposureRow = typeof s.natRules.$inferSelect;
export type VpnTunnelRow = typeof s.vpnTunnels.$inferSelect;
export type VpnPeerRow = typeof s.vpnPeers.$inferSelect;
export type CertificateRow = typeof s.certificates.$inferSelect;
export type FirmwareRecordRow = typeof s.firmwareRecords.$inferSelect;
export type HardeningRow = typeof s.hardeningChecks.$inferSelect;
export type ContactRow = typeof s.contacts.$inferSelect;
export type SubscriptionDbRow = typeof s.subscriptions.$inferSelect;
/** The catalog fields the snapshot needs for devices that reference an item. */
export type CatalogRef = Pick<
  typeof s.catalogItems.$inferSelect,
  'id' | 'category' | 'name' | 'vendor' | 'model' | 'specs'
>;

export interface SiteSnapshot {
  siteId: string;
  devices: DeviceRow[];
  interfaces: InterfaceRow[];
  links: LinkRow[];
  vlans: VlanRow[];
  subnets: SubnetRow[];
  ranges: DhcpRangeRow[];
  ips: IpRowDb[];
  services: ServiceRow[];
  iot: IotRow[];
  outlets: OutletRow[];
  racks: RackRow[];
  policies: PolicyRow[];
  exceptions: ExceptionRow[];
  schedules: ScheduleRow[];
  profiles: AccessProfileRow[];
  rooms: RoomRow[];
  floors: FloorRow[];
  routes: RouteRow[];
  conduits: ConduitRow[];
  risers: RiserRow[];
  planPaths: PlanPathRow[];
  rackItems: RackItemRow[];
  spares: SpareRow[];
  upses: UpsRow[];
  /** Catalog items referenced by the site's devices, rack items and spares. */
  catalog: Map<string, CatalogRef>;
  power: PowerSettings;
  /** Today's date (YYYY-MM-DD), fixed for one snapshot so lifecycle rules are consistent. */
  today: string;
  walls: WallRow[];
  openings: OpeningRow[];
  ssids: SsidRow[];
  radios: RadioRow[];
  wifi: WifiSettings;
  wifiReadings: WifiReadingRow[];
  /** The site's applied survey calibration, or null for the table wall losses. */
  wifiCalibration: WifiCalibration | null;
  exposures: ExposureRow[];
  vpnTunnels: VpnTunnelRow[];
  vpnPeers: VpnPeerRow[];
  certificates: CertificateRow[];
  firmware: FirmwareRecordRow[];
  hardening: HardeningRow[];
  security: SecuritySettings;
  contacts: ContactRow[];
  subscriptions: SubscriptionDbRow[];
  standards: Standards;

  device: Map<string, DeviceRow>;
  iface: Map<string, InterfaceRow>;
  vlan: Map<string, VlanRow>;
  subnet: Map<string, SubnetRow>;
  rack: Map<string, RackRow>;
  room: Map<string, RoomRow>;
  floor: Map<string, FloorRow>;
  route: Map<string, RouteRow>;
  ifacesByDevice: Map<string, InterfaceRow[]>;
  linksByIface: Map<string, LinkRow[]>;
  rangesBySubnet: Map<string, DhcpRangeRow[]>;
  ipsByDevice: Map<string, IpRowDb[]>;
  ipsBySubnet: Map<string, IpRowDb[]>;
  iotByDevice: Map<string, IotRow>;
  outletsByDevice: Map<string, OutletRow[]>;
  profileByDevice: Map<string, AccessProfileRow>;
}

const groupBy = <T, K>(rows: T[], key: (r: T) => K | null | undefined): Map<K, T[]> => {
  const m = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (k == null) continue;
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
};

export function loadSnapshot(db: Db | DbTx, siteId: string): SiteSnapshot {
  const devices = db.select().from(s.devices).where(eq(s.devices.siteId, siteId)).all();
  const deviceIds = devices.map((d) => d.id);
  const interfaces = deviceIds.length
    ? db.select().from(s.interfaces).where(inArray(s.interfaces.deviceId, deviceIds)).all()
    : [];
  const subnets = db.select().from(s.subnets).where(eq(s.subnets.siteId, siteId)).all();
  const subnetIds = subnets.map((x) => x.id);
  const ranges = subnetIds.length
    ? db.select().from(s.dhcpRanges).where(inArray(s.dhcpRanges.subnetId, subnetIds)).all()
    : [];
  const iot = deviceIds.length
    ? db.select().from(s.iotDetails).where(inArray(s.iotDetails.deviceId, deviceIds)).all()
    : [];
  const profiles = deviceIds.length
    ? db.select().from(s.accessProfiles).where(inArray(s.accessProfiles.deviceId, deviceIds)).all()
    : [];
  return buildSnapshot({
    siteId,
    devices,
    interfaces,
    links: db.select().from(s.links).where(eq(s.links.siteId, siteId)).all(),
    vlans: db.select().from(s.vlans).where(eq(s.vlans.siteId, siteId)).all(),
    subnets,
    ranges,
    ips: db.select().from(s.ipAssignments).where(eq(s.ipAssignments.siteId, siteId)).all(),
    services: db.select().from(s.services).where(eq(s.services.siteId, siteId)).all(),
    iot,
    outlets: db.select().from(s.outlets).where(eq(s.outlets.siteId, siteId)).all(),
    racks: db.select().from(s.racks).where(eq(s.racks.siteId, siteId)).all(),
    policies: db.select().from(s.firewallPolicies).where(eq(s.firewallPolicies.siteId, siteId)).all(),
    exceptions: db.select().from(s.policyExceptions).where(eq(s.policyExceptions.siteId, siteId)).all(),
    schedules: db.select().from(s.schedules).where(eq(s.schedules.siteId, siteId)).all(),
    profiles,
    rooms: db.select().from(s.rooms).where(eq(s.rooms.siteId, siteId)).all(),
    floors: db.select().from(s.floors).where(eq(s.floors.siteId, siteId)).all(),
    routes: db.select().from(s.cableRoutes).where(eq(s.cableRoutes.siteId, siteId)).all(),
    conduits: db.select().from(s.conduits).where(eq(s.conduits.siteId, siteId)).all(),
    risers: db.select().from(s.risers).where(eq(s.risers.siteId, siteId)).all(),
    planPaths: db.select().from(s.planPaths).where(eq(s.planPaths.siteId, siteId)).all(),
    ...phase7Rows(db, siteId, devices),
    walls: db.select().from(s.walls).where(eq(s.walls.siteId, siteId)).all(),
    openings: db.select().from(s.openings).where(eq(s.openings.siteId, siteId)).all(),
    ssids: db.select().from(s.ssids).where(eq(s.ssids.siteId, siteId)).all(),
    radios: db.select().from(s.wifiRadios).where(eq(s.wifiRadios.siteId, siteId)).all(),
    wifi: zWifiSettings.parse(getSetting(db as Db, 'global', 'wifi') ?? {}),
    wifiReadings: db.select().from(s.wifiReadings).where(eq(s.wifiReadings.siteId, siteId)).all(),
    wifiCalibration: (getSetting(db as Db, siteId, 'wifi-calibration') as WifiCalibration | null) ?? null,
    exposures: db.select().from(s.natRules).where(eq(s.natRules.siteId, siteId)).all(),
    vpnTunnels: db.select().from(s.vpnTunnels).where(eq(s.vpnTunnels.siteId, siteId)).all(),
    vpnPeers: db.select().from(s.vpnPeers).where(eq(s.vpnPeers.siteId, siteId)).all(),
    certificates: db.select().from(s.certificates).where(eq(s.certificates.siteId, siteId)).all(),
    firmware: deviceIds.length
      ? db.select().from(s.firmwareRecords).where(inArray(s.firmwareRecords.deviceId, deviceIds)).all()
      : [],
    hardening: deviceIds.length
      ? db.select().from(s.hardeningChecks).where(inArray(s.hardeningChecks.deviceId, deviceIds)).all()
      : [],
    security: zSecuritySettings.parse(getSetting(db as Db, 'global', 'security') ?? {}),
    contacts: db.select().from(s.contacts).where(eq(s.contacts.siteId, siteId)).all(),
    subscriptions: db.select().from(s.subscriptions).where(eq(s.subscriptions.siteId, siteId)).all(),
    standards: zStandards.parse(getSetting(db as Db, 'global', 'standards') ?? {}),
  });
}

function phase7Rows(db: Db | DbTx, siteId: string, devices: DeviceRow[]) {
  const rackItems = db.select().from(s.rackItems).where(eq(s.rackItems.siteId, siteId)).all();
  const spares = db.select().from(s.spares).where(eq(s.spares.siteId, siteId)).all();
  const upses = db.select().from(s.upses).where(eq(s.upses.siteId, siteId)).all();
  const ids = [
    ...new Set(
      [...devices, ...rackItems, ...spares].map((r) => r.catalogItemId).filter((x): x is string => !!x),
    ),
  ];
  const catalog = ids.length
    ? db
        .select({
          id: s.catalogItems.id,
          category: s.catalogItems.category,
          name: s.catalogItems.name,
          vendor: s.catalogItems.vendor,
          model: s.catalogItems.model,
          specs: s.catalogItems.specs,
        })
        .from(s.catalogItems)
        .where(inArray(s.catalogItems.id, ids))
        .all()
    : [];
  return {
    rackItems,
    spares,
    upses,
    catalogRows: catalog,
    power: zPowerSettings.parse(getSetting(db as Db, 'global', 'power') ?? {}),
    today: todayIso(),
  };
}

type SnapshotRows = Pick<
  SiteSnapshot,
  | 'siteId'
  | 'devices'
  | 'interfaces'
  | 'links'
  | 'vlans'
  | 'subnets'
  | 'ranges'
  | 'ips'
  | 'services'
  | 'iot'
  | 'outlets'
  | 'racks'
  | 'policies'
  | 'exceptions'
  | 'schedules'
  | 'profiles'
  | 'rooms'
  | 'floors'
> &
  Partial<
    Pick<
      SiteSnapshot,
      | 'routes'
      | 'conduits'
      | 'risers'
      | 'planPaths'
      | 'rackItems'
      | 'spares'
      | 'upses'
      | 'power'
      | 'today'
      | 'walls'
      | 'openings'
      | 'ssids'
      | 'radios'
      | 'wifi'
      | 'wifiReadings'
      | 'wifiCalibration'
      | 'exposures'
      | 'vpnTunnels'
      | 'vpnPeers'
      | 'certificates'
      | 'firmware'
      | 'hardening'
      | 'security'
      | 'contacts'
      | 'subscriptions'
      | 'standards'
    >
  > & { catalogRows?: CatalogRef[] };

/** Index raw rows. Exported so tests can build a snapshot without a database. */
export function buildSnapshot(rows: SnapshotRows): SiteSnapshot {
  const linksByIface = new Map<string, LinkRow[]>();
  for (const l of rows.links) {
    for (const id of [l.aInterfaceId, l.bInterfaceId]) {
      const list = linksByIface.get(id);
      if (list) list.push(l);
      else linksByIface.set(id, [l]);
    }
  }
  const routes = rows.routes ?? [];
  const { catalogRows, ...rest } = rows;
  return {
    ...rest,
    routes,
    rackItems: rows.rackItems ?? [],
    spares: rows.spares ?? [],
    upses: rows.upses ?? [],
    catalog: new Map((catalogRows ?? []).map((c) => [c.id, c])),
    power: rows.power ?? zPowerSettings.parse({}),
    today: rows.today ?? todayIso(),
    walls: rows.walls ?? [],
    openings: rows.openings ?? [],
    ssids: rows.ssids ?? [],
    radios: rows.radios ?? [],
    wifi: rows.wifi ?? zWifiSettings.parse({}),
    wifiReadings: rows.wifiReadings ?? [],
    wifiCalibration: rows.wifiCalibration ?? null,
    exposures: rows.exposures ?? [],
    vpnTunnels: rows.vpnTunnels ?? [],
    vpnPeers: rows.vpnPeers ?? [],
    certificates: rows.certificates ?? [],
    firmware: rows.firmware ?? [],
    hardening: rows.hardening ?? [],
    security: rows.security ?? zSecuritySettings.parse({}),
    contacts: rows.contacts ?? [],
    subscriptions: rows.subscriptions ?? [],
    standards: rows.standards ?? zStandards.parse({}),
    conduits: rows.conduits ?? [],
    risers: rows.risers ?? [],
    planPaths: rows.planPaths ?? [],
    route: new Map(routes.map((r) => [r.id, r])),
    device: new Map(rows.devices.map((d) => [d.id, d])),
    iface: new Map(rows.interfaces.map((i) => [i.id, i])),
    vlan: new Map(rows.vlans.map((v) => [v.id, v])),
    subnet: new Map(rows.subnets.map((x) => [x.id, x])),
    rack: new Map(rows.racks.map((r) => [r.id, r])),
    room: new Map(rows.rooms.map((r) => [r.id, r])),
    floor: new Map(rows.floors.map((f) => [f.id, f])),
    ifacesByDevice: groupBy(rows.interfaces, (i) => i.deviceId),
    linksByIface,
    rangesBySubnet: groupBy(rows.ranges, (r) => r.subnetId),
    ipsByDevice: groupBy(rows.ips, (i) => i.deviceId),
    ipsBySubnet: groupBy(rows.ips, (i) => i.subnetId),
    iotByDevice: new Map(rows.iot.map((i) => [i.deviceId, i])),
    outletsByDevice: groupBy(rows.outlets, (o) => o.deviceId),
    profileByDevice: new Map(rows.profiles.map((p) => [p.deviceId, p])),
  };
}
