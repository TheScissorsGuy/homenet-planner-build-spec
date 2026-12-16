/**
 * An in-memory, indexed copy of one site's plan. Home networks are small (hundreds of rows), so
 * loading a whole site is a few milliseconds and lets the lint rules, cable tracing, faceplates
 * and access profiles work on plain maps instead of issuing many little queries.
 */
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { DbTx } from './mutate.js';
import * as s from '../db/schema/index.js';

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
  });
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
  Partial<Pick<SiteSnapshot, 'routes' | 'conduits' | 'risers' | 'planPaths'>>;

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
  return {
    ...rows,
    routes,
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
