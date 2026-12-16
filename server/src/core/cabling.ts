/**
 * Cable runs on the floor plan, server side. A run is a link with a route; its ends are wherever the
 * two devices are (their own position, or their rack's). From those this module works out each run's
 * computed length, the conduits and risers it passes through, and how far it travels next to power.
 *
 * `recomputeRuns` keeps links.computed_length_mm in step with the plan. It runs inside the same
 * transaction as any write that can change a length (a route, a device or rack position, a floor or room
 * height, the cabling settings), and only writes rows whose values actually changed, so the audit log
 * shows real changes and nothing else.
 */
import { and, eq } from 'drizzle-orm';
import {
  alongsidePowerMm,
  conduitsUsed,
  defaultMountHeight,
  pointInPolygon,
  polygonArea,
  rackHeightMm,
  risersUsed,
  runLength,
  runPath,
  zCablingSettings,
  type CablingSettings,
  type DeviceType,
  type FloorLevel,
  type Point,
  type RunEnd,
  type RunLength,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { getSetting } from '../modules/misc.js';
import type { DbTx, Mutator } from './mutate.js';
import { loadSnapshot, type LinkRow, type RouteRow, type SiteSnapshot } from './snapshot.js';

export function cablingSettings(db: Db | DbTx): CablingSettings {
  return zCablingSettings.parse(getSetting(db as Db, 'global', 'cabling') ?? {});
}

export interface DeviceSpot {
  floorId: string;
  roomId: string;
  at: Point | null;
  end: RunEnd | null;
}

/** Where a device is on the plan: its room's floor, its own (or its rack's) position and mount height. */
export function deviceSpot(snap: SiteSnapshot, deviceId: string): DeviceSpot | null {
  const d = snap.device.get(deviceId);
  if (!d) return null;
  const rack = d.rackId ? snap.rack.get(d.rackId) : undefined;
  const room = snap.room.get(d.roomId ?? rack?.roomId ?? '');
  if (!room) return null;
  const at: Point | null =
    d.posX != null && d.posY != null
      ? [d.posX, d.posY]
      : rack && rack.posX != null && rack.posY != null
        ? [rack.posX, rack.posY]
        : null;
  const heightMm: number | 'ceiling' =
    d.mountHeightMm ?? (rack && d.rackU ? rackHeightMm(d.rackU) : defaultMountHeight(d.type as DeviceType));
  return {
    floorId: room.floorId,
    roomId: room.id,
    at,
    end: at ? { floorId: room.floorId, at, heightMm, roomCeilingMm: room.ceilingHeightMm } : null,
  };
}

export interface RunFacts {
  link: LinkRow;
  route: RouteRow | null;
  aDeviceId: string | null;
  bDeviceId: string | null;
  length: RunLength | null;
  conduitIds: string[];
  powerOverlapMm: number;
}

export function floorLevels(snap: SiteSnapshot): Map<string, FloorLevel> {
  return new Map(
    snap.floors.map((f) => [f.id, { elevationMm: f.elevationMm, ceilingHeightMm: f.ceilingHeightMm }]),
  );
}

/** Everything the plan says about one cable. */
export function runFacts(
  snap: SiteSnapshot,
  link: LinkRow,
  settings: CablingSettings,
  levels = floorLevels(snap),
): RunFacts {
  const route = link.routeId ? (snap.route.get(link.routeId) ?? null) : null;
  const aDeviceId = snap.iface.get(link.aInterfaceId)?.deviceId ?? null;
  const bDeviceId = snap.iface.get(link.bInterfaceId)?.deviceId ?? null;
  const facts: RunFacts = {
    link,
    route,
    aDeviceId,
    bDeviceId,
    length: null,
    conduitIds: [],
    powerOverlapMm: 0,
  };
  if (!route || !aDeviceId || !bDeviceId) return facts;
  const a = deviceSpot(snap, aDeviceId)?.end;
  const b = deviceSpot(snap, bDeviceId)?.end;
  if (!a || !b) return facts;
  const geometry = { a, b, segments: route.segments.map((x) => ({ floorId: x.floorId, points: x.points })) };
  facts.length = runLength(
    {
      ...geometry,
      runHeightMm: route.runHeightMm,
      slackMm: route.slackMm,
      terminationMm: route.terminationMm,
    },
    levels,
    settings.roundUpMm,
  );
  const path = runPath(geometry);
  facts.conduitIds = [...conduitsUsed(path, snap.conduits), ...risersUsed(path, snap.risers)];
  facts.powerOverlapMm = alongsidePowerMm(
    path,
    snap.planPaths.filter((p) => p.kind === 'power'),
  );
  return facts;
}

/** Bring computed lengths and conduit membership up to date for every routed cable on the site. */
export function recomputeRuns(m: Mutator, siteId: string): number {
  const snap = loadSnapshot(m.tx, siteId);
  const settings = cablingSettings(m.tx);
  const levels = floorLevels(snap);
  let changed = 0;
  for (const link of snap.links) {
    if (!link.routeId) continue;
    const f = runFacts(snap, link, settings, levels);
    if (!f.route) continue;
    const total = f.length?.totalMm ?? null;
    // An end that's off the plan keeps the last computed length rather than erasing it.
    if (total != null && total !== link.computedLengthMm) {
      m.update('link', link.id, { computedLengthMm: total });
      changed++;
    }
    if (f.length && !sameSet(f.conduitIds, f.route.conduitIds)) {
      m.update('cable_route', f.route.id, { conduitIds: f.conduitIds });
    }
  }
  return changed;
}

/** Recompute every site (after the global cabling settings change). */
export function recomputeAllSites(m: Mutator): void {
  for (const site of m.tx.select({ id: s.sites.id }).from(s.sites).all()) recomputeRuns(m, site.id);
}

export const NOT_IN_A_ROOM = 'Put it inside a room: draw the room outline first, or use an "outdoor" area';

/** The room on a floor whose outline contains the point (the smallest, if outlines nest). */
export function roomAt(
  tx: DbTx,
  siteId: string,
  floorId: string,
  p: Point,
): { id: string; name: string } | null {
  const rooms = tx
    .select({ id: s.rooms.id, name: s.rooms.name, polygon: s.rooms.polygon })
    .from(s.rooms)
    .where(and(eq(s.rooms.siteId, siteId), eq(s.rooms.floorId, floorId)))
    .all()
    .filter((r) => r.polygon && r.polygon.length >= 3 && pointInPolygon(p, r.polygon))
    .sort((a, b) => polygonArea(a.polygon!) - polygonArea(b.polygon!));
  return rooms[0] ? { id: rooms[0].id, name: rooms[0].name } : null;
}

/** Delete a cable and its route (a route belongs to one cable). */
export function deleteLink(m: Mutator, linkId: string): void {
  const link = m.require<LinkRow>('link', linkId);
  m.delete('link', linkId);
  if (link.routeId && m.get('cable_route', link.routeId)) m.delete('cable_route', link.routeId);
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
