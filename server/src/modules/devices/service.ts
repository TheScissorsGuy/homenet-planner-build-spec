/** Device data access and multi-row flows (create with ports, clone, move, decommission, delete). */
import { asc, eq, inArray, or } from 'drizzle-orm';
import type {
  Device,
  DeviceConnection,
  DeviceDetail,
  DeviceOnboarding,
  Interface,
  IotDetails,
  IpAssignment,
  Link,
  Outlet,
  Service,
} from '@homenet/shared';
import {
  type zDeviceCreate,
  type zDeviceDecommission,
  type zDeviceMove,
  type zDeviceUpdate,
} from '@homenet/shared';
import type { z } from 'zod';
import type { Db } from '../../db/client.js';
import * as s from '../../db/schema/index.js';
import { conflict } from '../../core/errors.js';
import type { Mutator } from '../../core/mutate.js';
import { assertInSite } from '../place.js';
import { computeDecommissionImpact, computeMoveImpact, type ImpactInput, type MoveTarget } from './impact.js';
import { normalizePortVlans } from '../network/ports.js';
import { deleteLink, recomputeRuns } from '../../core/cabling.js';

type Reader = Db | Mutator['tx'];

export function listDevices(db: Db, siteId: string): Device[] {
  return db
    .select()
    .from(s.devices)
    .where(eq(s.devices.siteId, siteId))
    .orderBy(asc(s.devices.name))
    .all() as Device[];
}

/** All services hosted on a device plus their nested descendants (VM → container …). */
export function hostedServiceTree(db: Reader, deviceId: string): Service[] {
  const direct = db.select().from(s.services).where(eq(s.services.hostDeviceId, deviceId)).all() as Service[];
  const out = [...direct];
  const seen = new Set(out.map((x) => x.id));
  let frontier = out.map((x) => x.id);
  while (frontier.length) {
    const kids = db
      .select()
      .from(s.services)
      .where(inArray(s.services.parentServiceId, frontier))
      .all() as Service[];
    frontier = [];
    for (const k of kids) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      out.push(k);
      frontier.push(k.id);
    }
  }
  return out;
}

export function deviceConnections(db: Reader, deviceId: string): DeviceConnection[] {
  const ifaces = db
    .select()
    .from(s.interfaces)
    .where(eq(s.interfaces.deviceId, deviceId))
    .all() as Interface[];
  if (!ifaces.length) return [];
  const ids = ifaces.map((i) => i.id);
  const links = db
    .select()
    .from(s.links)
    .where(or(inArray(s.links.aInterfaceId, ids), inArray(s.links.bInterfaceId, ids)))
    .all() as Link[];
  if (!links.length) return [];
  const byId = new Map(ifaces.map((i) => [i.id, i]));
  const remoteIds = links.map((l) => (byId.has(l.aInterfaceId) ? l.bInterfaceId : l.aInterfaceId));
  const remotes = db
    .select({ iface: s.interfaces, dev: { id: s.devices.id, name: s.devices.name, type: s.devices.type } })
    .from(s.interfaces)
    .innerJoin(s.devices, eq(s.devices.id, s.interfaces.deviceId))
    .where(inArray(s.interfaces.id, remoteIds))
    .all();
  const remoteById = new Map(remotes.map((r) => [r.iface.id, r]));
  return links.flatMap((link) => {
    const localId = byId.has(link.aInterfaceId) ? link.aInterfaceId : link.bInterfaceId;
    const remoteId = localId === link.aInterfaceId ? link.bInterfaceId : link.aInterfaceId;
    const remote = remoteById.get(remoteId);
    if (!remote) return [];
    return [
      {
        link,
        localInterface: byId.get(localId)!,
        remoteInterface: remote.iface as Interface,
        remoteDevice: remote.dev as DeviceConnection['remoteDevice'],
      },
    ];
  });
}

export function getDeviceDetail(db: Db, id: string, device: Device): DeviceDetail {
  return {
    device,
    interfaces: db
      .select()
      .from(s.interfaces)
      .where(eq(s.interfaces.deviceId, id))
      .orderBy(asc(s.interfaces.sort), asc(s.interfaces.name))
      .all() as Interface[],
    connections: deviceConnections(db, id),
    ips: db.select().from(s.ipAssignments).where(eq(s.ipAssignments.deviceId, id)).all() as IpAssignment[],
    services: hostedServiceTree(db, id),
    outlets: db.select().from(s.outlets).where(eq(s.outlets.deviceId, id)).all() as Outlet[],
    iot:
      (db.select().from(s.iotDetails).where(eq(s.iotDetails.deviceId, id)).get() as IotDetails | undefined) ??
      null,
    iotChildren: db
      .select({ id: s.devices.id, name: s.devices.name, type: s.devices.type })
      .from(s.iotDetails)
      .innerJoin(s.devices, eq(s.devices.id, s.iotDetails.deviceId))
      .where(eq(s.iotDetails.parentDeviceId, id))
      .all() as DeviceDetail['iotChildren'],
  };
}

/** Gather everything the pure impact functions need. */
export function gatherImpactInput(db: Reader, device: Device): ImpactInput {
  const connections = deviceConnections(db, device.id);
  const remoteDeviceIds = [...new Set(connections.map((c) => c.remoteDevice.id))];
  const remoteRooms = remoteDeviceIds.length
    ? db
        .select({ id: s.devices.id, roomId: s.devices.roomId })
        .from(s.devices)
        .where(inArray(s.devices.id, remoteDeviceIds))
        .all()
    : [];
  const roomOf = new Map(remoteRooms.map((r) => [r.id, r.roomId]));
  const services = hostedServiceTree(db, device.id);
  const serviceIds = services.map((x) => x.id);
  const svcName = new Map(services.map((x) => [x.id, x.name]));
  const dependents = serviceIds.length
    ? db
        .select({ id: s.services.id, name: s.services.name, dependsOn: s.serviceDeps.dependsOnServiceId })
        .from(s.serviceDeps)
        .innerJoin(s.services, eq(s.services.id, s.serviceDeps.serviceId))
        .where(inArray(s.serviceDeps.dependsOnServiceId, serviceIds))
        .all()
        .filter((d) => !svcName.has(d.id)) // dependents that go down with the device aren't "elsewhere"
        .map((d) => ({ id: d.id, name: d.name, dependsOnName: svcName.get(d.dependsOn) ?? '?' }))
    : [];
  const rooms = db
    .select({ id: s.rooms.id, name: s.rooms.name })
    .from(s.rooms)
    .where(eq(s.rooms.siteId, device.siteId))
    .all();
  const rack = device.rackId
    ? db.select({ name: s.racks.name }).from(s.racks).where(eq(s.racks.id, device.rackId)).get()
    : undefined;
  return {
    device,
    roomNames: Object.fromEntries(rooms.map((r) => [r.id, r.name])),
    connections: connections.map((c) => ({
      linkId: c.link.id,
      label: c.link.label,
      localPort: c.localInterface.name,
      remoteDeviceId: c.remoteDevice.id,
      remoteDeviceName: c.remoteDevice.name,
      remotePort: c.remoteInterface.name,
      remoteRoomId: roomOf.get(c.remoteDevice.id) ?? null,
    })),
    ips: db
      .select({ id: s.ipAssignments.id, address: s.ipAssignments.address, kind: s.ipAssignments.kind })
      .from(s.ipAssignments)
      .where(eq(s.ipAssignments.deviceId, device.id))
      .all(),
    services: services.map((x) => ({ id: x.id, name: x.name, kind: x.kind })),
    dependents,
    outlets: db
      .select({ id: s.outlets.id, label: s.outlets.label, roomId: s.outlets.roomId })
      .from(s.outlets)
      .where(eq(s.outlets.deviceId, device.id))
      .all(),
    iotChildren: db
      .select({ id: s.devices.id, name: s.devices.name, protocol: s.iotDetails.protocol })
      .from(s.iotDetails)
      .innerJoin(s.devices, eq(s.devices.id, s.iotDetails.deviceId))
      .where(eq(s.iotDetails.parentDeviceId, device.id))
      .all(),
    rackName: rack?.name ?? null,
  };
}

export function buildMoveTarget(
  db: Reader,
  device: Device,
  t: { roomId?: string | null; rackId?: string | null; rackU?: number | null },
): MoveTarget {
  const rackId = t.rackId ?? null;
  const rack = rackId
    ? (db
        .select({
          name: s.racks.name,
          uHeight: s.racks.uHeight,
          roomId: s.racks.roomId,
          siteId: s.racks.siteId,
        })
        .from(s.racks)
        .where(eq(s.racks.id, rackId))
        .get() ?? null)
    : null;
  return {
    roomId: t.roomId ?? null,
    rackId,
    rackU: t.rackU ?? null,
    rack: rack && rack.siteId === device.siteId ? rack : null,
    rackOccupants: rackId
      ? db
          .select({
            id: s.devices.id,
            name: s.devices.name,
            rackU: s.devices.rackU,
            rackUnits: s.devices.rackUnits,
          })
          .from(s.devices)
          .where(eq(s.devices.rackId, rackId))
          .all()
      : [],
  };
}

export const moveImpact = (db: Reader, device: Device, t: Parameters<typeof buildMoveTarget>[2]) =>
  computeMoveImpact(gatherImpactInput(db, device), buildMoveTarget(db, device, t));

export const decommissionImpact = (db: Reader, device: Device) =>
  computeDecommissionImpact(gatherImpactInput(db, device));

// ---------- writes (all inside a Mutator) ----------

function checkRefs(
  m: Mutator,
  siteId: string,
  d: { roomId?: string | null; rackId?: string | null; catalogItemId?: string | null },
) {
  if (d.roomId) assertInSite(m, 'room', d.roomId, siteId);
  if (d.rackId) assertInSite(m, 'rack', d.rackId, siteId);
}

/** When placed in a rack, the device's room follows the rack's room. */
function rackRoom(m: Mutator, rackId: string | null | undefined): string | null | undefined {
  if (!rackId) return undefined;
  return m.require<{ roomId: string | null }>('rack', rackId).roomId ?? undefined;
}

/** `extra` carries server-set fields the create schema doesn't take (an open new-device checklist). */
export function createDevice(
  m: Mutator,
  input: z.output<typeof zDeviceCreate>,
  extra: { onboarding?: DeviceOnboarding } = {},
): Device {
  const { interfaces: ports, ...data } = input;
  m.require('site', data.siteId);
  checkRefs(m, data.siteId, data);
  const roomId = rackRoom(m, data.rackId) ?? data.roomId ?? null;
  const device = m.create<Device>('device', { ...data, roomId, ...extra });
  ports.forEach((p, i) =>
    m.create('interface', {
      ...p,
      ...normalizePortVlans(m, device.id, { mode: p.mode, nativeVlanId: null, taggedVlanIds: [] }, p),
      deviceId: device.id,
      sort: i,
    }),
  );
  return device;
}

export function updateDevice(m: Mutator, id: string, patch: z.output<typeof zDeviceUpdate>): Device {
  const current = m.require<Device>('device', id);
  checkRefs(m, current.siteId, patch);
  const roomFromRack = rackRoom(m, patch.rackId);
  const updated = m.update<Device>('device', id, roomFromRack ? { ...patch, roomId: roomFromRack } : patch);
  if (PLACEMENT_KEYS.some((k) => k in patch)) recomputeRuns(m, current.siteId);
  return updated;
}

/** Fields that move a device on the floor plan (and so can change its cables' lengths). */
const PLACEMENT_KEYS = ['roomId', 'posX', 'posY', 'rackId', 'rackU', 'mountHeightMm'] as const;

export function cloneDevice(m: Mutator, id: string, name: string, includeInterfaces: boolean): Device {
  const src = m.require<Device>('device', id);
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = src;
  const copy = m.create<Device>('device', {
    ...rest,
    name,
    status: 'planned',
    serial: null,
    hostname: null,
    macs: [],
    rackId: null,
    rackU: null,
    photo: null,
    purchaseDate: null,
    purchasePriceCents: null,
  });
  if (includeInterfaces) {
    const ports = m.tx
      .select()
      .from(s.interfaces)
      .where(eq(s.interfaces.deviceId, id))
      .orderBy(asc(s.interfaces.sort))
      .all();
    for (const p of ports) {
      const { id: _pid, createdAt: _pc, updatedAt: _pu, ...pr } = p;
      m.create('interface', { ...pr, deviceId: copy.id, mac: null });
    }
  }
  return copy;
}

export function moveDevice(m: Mutator, id: string, input: z.output<typeof zDeviceMove>): Device {
  const device = m.require<Device>('device', id);
  checkRefs(m, device.siteId, input);
  const report = moveImpact(m.tx, device, input);
  if (report.blocking) throw conflict('This move is blocked by rack conflicts', report);
  const destRoom = rackRoom(m, input.rackId) ?? input.roomId ?? null;

  if (destRoom !== device.roomId) {
    if (input.flagLinksForRecheck) {
      for (const c of deviceConnections(m.tx, id)) {
        const remote = m.require<Device>('device', c.remoteDevice.id);
        if (remote.roomId !== destRoom)
          m.update('link', c.link.id, { status: 'planned', actualLengthMm: null });
      }
    }
    if (input.unplugRemoteOutlets) {
      const outs = m.tx.select().from(s.outlets).where(eq(s.outlets.deviceId, id)).all();
      for (const o of outs)
        if (o.roomId && o.roomId !== destRoom) m.update('outlet', o.id, { deviceId: null });
    }
  }
  const moved = m.update<Device>('device', id, {
    roomId: destRoom,
    rackId: input.rackId ?? null,
    rackU: input.rackId ? (input.rackU ?? null) : null,
    rackFace: input.rackId ? (input.rackFace ?? 'front') : null,
    posX: input.posX ?? (destRoom === device.roomId ? device.posX : null),
    posY: input.posY ?? (destRoom === device.roomId ? device.posY : null),
  });
  recomputeRuns(m, device.siteId);
  return moved;
}

/** Delete services children-first so each deletion is audited and no FK is left dangling. */
function deleteServices(m: Mutator, services: Service[]): void {
  const ids = new Set(services.map((x) => x.id));
  const depth = (svc: Service): number => {
    let d = 0;
    let cur: Service | undefined = svc;
    while (cur?.parentServiceId && ids.has(cur.parentServiceId) && d < 50) {
      cur = services.find((x) => x.id === cur!.parentServiceId);
      d++;
    }
    return d;
  };
  for (const svc of [...services].sort((a, b) => depth(b) - depth(a))) {
    m.tx
      .delete(s.serviceDeps)
      .where(or(eq(s.serviceDeps.serviceId, svc.id), eq(s.serviceDeps.dependsOnServiceId, svc.id)))
      .run();
    m.delete('service', svc.id);
  }
}

function unlinkAll(m: Mutator, id: string): void {
  for (const c of deviceConnections(m.tx, id)) deleteLink(m, c.link.id);
}

export function decommissionDevice(m: Mutator, id: string, o: z.output<typeof zDeviceDecommission>): Device {
  const device = m.require<Device>('device', id);
  if (o.unlinkCables) unlinkAll(m, id);
  if (o.releaseIps) {
    const ips = m.tx
      .select({ id: s.ipAssignments.id })
      .from(s.ipAssignments)
      .where(eq(s.ipAssignments.deviceId, id))
      .all();
    for (const ip of ips) m.delete('ip_assignment', ip.id);
  }
  if (o.unplugOutlets) {
    const outs = m.tx.select({ id: s.outlets.id }).from(s.outlets).where(eq(s.outlets.deviceId, id)).all();
    for (const out of outs) m.update('outlet', out.id, { deviceId: null });
  }
  if (o.services === 'delete') deleteServices(m, hostedServiceTree(m.tx, id));
  const stamp = new Date().toISOString().slice(0, 10);
  const note = `Decommissioned to ${o.to} on ${stamp}${o.note ? `: ${o.note}` : ''}`;
  return m.update<Device>('device', id, {
    status: o.to,
    ...(o.removeFromRack ? { rackId: null, rackU: null, rackFace: null } : {}),
    notes: device.notes ? `${device.notes}\n\n${note}` : note,
  });
}

/** Hard delete. Dependents are removed or detached explicitly so every change is audited. */
export function deleteDevice(m: Mutator, id: string): void {
  m.require<Device>('device', id);
  unlinkAll(m, id);
  for (const ip of m.tx
    .select({ id: s.ipAssignments.id })
    .from(s.ipAssignments)
    .where(eq(s.ipAssignments.deviceId, id))
    .all()) {
    m.delete('ip_assignment', ip.id);
  }
  for (const svc of m.tx
    .select({ id: s.services.id })
    .from(s.services)
    .where(eq(s.services.hostDeviceId, id))
    .all()) {
    m.update('service', svc.id, { hostDeviceId: null });
  }
  for (const o of m.tx.select({ id: s.outlets.id }).from(s.outlets).where(eq(s.outlets.deviceId, id)).all()) {
    m.update('outlet', o.id, { deviceId: null });
  }
  for (const c of m.tx
    .select({ id: s.iotDetails.deviceId })
    .from(s.iotDetails)
    .where(eq(s.iotDetails.parentDeviceId, id))
    .all()) {
    m.update('iot_details', c.id, { parentDeviceId: null });
  }
  if (m.get('iot_details', id)) m.delete('iot_details', id);
  for (const p of m.tx
    .select({ id: s.interfaces.id })
    .from(s.interfaces)
    .where(eq(s.interfaces.deviceId, id))
    .all()) {
    m.delete('interface', p.id);
  }
  m.delete('device', id);
}

export function bulkUpdate(
  m: Mutator,
  ids: string[],
  patch: { status?: string; roomId?: string | null; addTags?: string[]; removeTags?: string[] },
): number {
  let n = 0;
  for (const id of ids) {
    const d = m.require<Device>('device', id);
    if (patch.roomId) assertInSite(m, 'room', patch.roomId, d.siteId);
    let tags = d.tags;
    if (patch.addTags?.length) tags = [...new Set([...tags, ...patch.addTags])];
    if (patch.removeTags?.length) tags = tags.filter((t) => !patch.removeTags!.includes(t));
    const upd: Record<string, unknown> = { tags };
    if (patch.status) upd.status = patch.status;
    if (patch.roomId !== undefined && patch.roomId !== d.roomId) {
      // A position only means something inside its room, as in the move flow.
      Object.assign(upd, { roomId: patch.roomId, posX: null, posY: null });
    }
    m.update('device', id, upd);
    n++;
  }
  if (patch.roomId !== undefined && ids.length) {
    recomputeRuns(m, m.require<Device>('device', ids[0]!).siteId);
  }
  return n;
}
