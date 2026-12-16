/**
 * Floor Planner API (§6.4).
 *
 * - GET /floorplan: the whole plan of a site in one read model (floors, rooms, walls, openings, risers,
 *   paths, conduits with fill, placed and unplaced devices with their ports, racks, outlets, and every
 *   cable with its route, computed length breakdown and warnings).
 * - CRUD for walls (plus a batch for drawn polylines), openings, risers, plan paths, conduits, outlets.
 * - POST /floorplan/place: put a device, rack or outlet on the plan; the room comes from the point.
 * - Cable runs: create a cable with its route, give a cable a route, edit or remove a route. Lengths
 *   are recomputed in the same transaction (see core/cabling.ts).
 * - Cabling settings, the materials take-off, and pushing the take-off to a project's BOM.
 */
import { and, eq, inArray, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  conduitFill,
  innerArea,
  materialsTakeoff,
  polylineLength,
  runDefaults,
  runWarnings,
  toPatch,
  zCableRunCreate,
  zCablingSettings,
  zConduitCreate,
  zConduitUpdate,
  zDisplaySettings,
  zId,
  zIdParams,
  zOpeningCreate,
  zOpeningUpdate,
  zOutletCreate,
  zOutletUpdate,
  zPlace,
  zPlanPathCreate,
  zPlanPathUpdate,
  zRiserCreate,
  zRiserUpdate,
  zRouteCreate,
  zRouteUpdate,
  zTakeoffQuery,
  zTakeoffToProject,
  zWallBatch,
  zWallCreate,
  zWallUpdate,
  type CableRoute,
  type CableType,
  type CablingSettings,
  type CatalogListItem,
  type DeviceType,
  type FloorPlan,
  type PlanDevice,
  type PlanRun,
  type Point,
  type RunEndView,
  type Takeoff,
  type TakeoffPanelInput,
  type TakeoffRunInput,
  type UnitSystem,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { registerCrud } from '../core/crud.js';
import { badRequest, conflict } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import {
  NOT_IN_A_ROOM,
  cablingSettings,
  deviceSpot,
  floorLevels,
  recomputeAllSites,
  recomputeRuns,
  roomAt,
  runFacts,
} from '../core/cabling.js';
import { checkNewLink } from './interfaces.js';
import { getSetting, putSetting } from './misc.js';
import { latestPrices } from './catalog.js';

const tags = ['Floor plan'];
type Row = Record<string, unknown>;

const units = (db: Db): UnitSystem => zDisplaySettings.parse(getSetting(db, 'global', 'display') ?? {}).units;

/** A referenced row must exist and belong to the site. */
function inSite(
  m: Mutator,
  type: 'floor' | 'room' | 'device' | 'wall' | 'riser',
  id: string,
  siteId: string,
) {
  const row = m.require<{ siteId: string }>(type, id);
  if (row.siteId !== siteId) throw badRequest(`That ${type} is on another site`);
  return row;
}

// ---------------------------------------------------------------- read model

function endView(snap: SiteSnapshot, interfaceId: string, face: string | null): RunEndView {
  const iface = snap.iface.get(interfaceId);
  const d = iface ? snap.device.get(iface.deviceId) : undefined;
  const spot = d ? deviceSpot(snap, d.id) : null;
  return {
    deviceId: d?.id ?? '',
    deviceName: d?.name ?? '?',
    deviceType: (d?.type ?? 'other') as DeviceType,
    interfaceId,
    interfaceName: iface?.name ?? '?',
    face: (face as 'front' | 'rear' | null) ?? null,
    roomName: spot ? (snap.room.get(spot.roomId)?.name ?? null) : null,
  };
}

export function buildFloorPlan(db: Db, siteId: string): FloorPlan {
  const snap = loadSnapshot(db, siteId);
  const cabling = cablingSettings(db);
  const unitSystem = units(db);
  const levels = floorLevels(snap);
  const walls = db.select().from(s.walls).where(eq(s.walls.siteId, siteId)).all();
  const openings = db.select().from(s.openings).where(eq(s.openings.siteId, siteId)).all();

  const runs: PlanRun[] = snap.links.map((l) => {
    const f = runFacts(snap, l, cabling, levels);
    return {
      linkId: l.id,
      label: l.label,
      color: l.color,
      cableType: l.cableType as CableType,
      status: l.status,
      computedLengthMm: l.computedLengthMm,
      actualLengthMm: l.actualLengthMm,
      a: endView(snap, l.aInterfaceId, l.aFace),
      b: endView(snap, l.bInterfaceId, l.bFace),
      route: f.route as CableRoute | null,
      length: f.length,
      warnings: runWarnings(
        {
          cableType: l.cableType as CableType,
          lengthMm: l.actualLengthMm ?? l.computedLengthMm,
          powerOverlapMm: f.powerOverlapMm,
        },
        unitSystem,
      ),
    };
  });

  // Which cables pass through each conduit and riser (as stored on the routes).
  const through = new Map<string, CableType[]>();
  for (const r of runs) {
    for (const id of r.route?.conduitIds ?? []) through.set(id, [...(through.get(id) ?? []), r.cableType]);
  }

  const devices: PlanDevice[] = snap.devices.map((d) => {
    const spot = deviceSpot(snap, d.id);
    const iot = snap.iotByDevice.get(d.id);
    return {
      id: d.id,
      name: d.name,
      type: d.type as DeviceType,
      status: d.status,
      roomId: d.roomId,
      rackId: d.rackId,
      floorId: spot?.floorId ?? null,
      posX: d.posX,
      posY: d.posY,
      at: spot?.at ?? null,
      mountHeightMm: d.mountHeightMm,
      catalogItemId: d.catalogItemId,
      iot: iot ? { protocol: iot.protocol, parentDeviceId: iot.parentDeviceId } : null,
      ports: (snap.ifacesByDevice.get(d.id) ?? [])
        .slice()
        .sort((a, b) => a.sort - b.sort)
        .map((i) => ({
          id: i.id,
          name: i.name,
          media: i.media,
          used: (snap.linksByIface.get(i.id) ?? []).map(
            (l) => ((l.aInterfaceId === i.id ? l.aFace : l.bFace) ?? 'any') as 'front' | 'rear' | 'any',
          ),
        })),
    };
  });

  return {
    floors: snap.floors
      .slice()
      .sort((a, b) => a.level - b.level)
      .map((f) => ({
        id: f.id,
        name: f.name,
        level: f.level,
        elevationMm: f.elevationMm,
        ceilingHeightMm: f.ceilingHeightMm,
        planImage: f.planImage,
        planImageXMm: f.planImageXMm,
        planImageYMm: f.planImageYMm,
        scalePxPerM: f.scalePxPerM,
      })),
    rooms: snap.rooms.map((r) => ({
      id: r.id,
      floorId: r.floorId,
      name: r.name,
      kind: r.kind,
      ceilingHeightMm: r.ceilingHeightMm,
      polygon: r.polygon ?? null,
    })),
    walls: walls as FloorPlan['walls'],
    openings: openings as FloorPlan['openings'],
    risers: snap.risers.map((r) => ({
      ...(r as unknown as FloorPlan['risers'][number]),
      cableCount: through.get(r.id)?.length ?? 0,
      fill: conduitFill(innerArea(r), 'riser', through.get(r.id) ?? []),
    })),
    paths: snap.planPaths as FloorPlan['paths'],
    conduits: snap.conduits.map((c) => ({
      ...(c as unknown as FloorPlan['conduits'][number]),
      cableCount: through.get(c.id)?.length ?? 0,
      fill: conduitFill(innerArea(c), c.kind as 'conduit', through.get(c.id) ?? []),
    })),
    devices,
    racks: snap.racks.map((r) => ({
      id: r.id,
      name: r.name,
      roomId: r.roomId,
      floorId: r.roomId ? (snap.room.get(r.roomId)?.floorId ?? null) : null,
      posX: r.posX,
      posY: r.posY,
      uHeight: r.uHeight,
    })),
    outlets: snap.outlets.map((o) => ({
      id: o.id,
      label: o.label,
      sourceType: o.sourceType,
      roomId: o.roomId,
      floorId: o.roomId ? (snap.room.get(o.roomId)?.floorId ?? null) : null,
      posX: o.posX,
      posY: o.posY,
      deviceId: o.deviceId,
    })),
    runs,
    cabling,
  };
}

// ---------------------------------------------------------------- take-off

/** Runs drawn on the plan (routed), optionally limited to one floor and to what's still planned. */
export function takeoffFor(
  db: Db,
  q: { siteId: string; floorId?: string | null; includeInstalled: boolean },
): Takeoff {
  const plan = buildFloorPlan(db, q.siteId);
  const touches = (r: PlanRun) =>
    !q.floorId ||
    r.route?.segments.some((x) => x.floorId === q.floorId) ||
    [r.a.deviceId, r.b.deviceId].some((id) => plan.devices.find((d) => d.id === id)?.floorId === q.floorId);
  const portCount = (deviceId: string) => plan.devices.find((d) => d.id === deviceId)?.ports.length ?? 1;
  const runs: TakeoffRunInput[] = plan.runs
    .filter((r) => r.route && (q.includeInstalled || r.status === 'planned') && touches(r))
    .map((r) => ({
      cableType: r.cableType,
      lengthMm: r.length ? (r.actualLengthMm ?? r.computedLengthMm) : null,
      ends: [r.a, r.b].map((e) => ({
        deviceId: e.deviceId,
        deviceType: e.deviceType,
        face: e.face,
        plateGangs: e.deviceType === 'wall_plate' ? portCount(e.deviceId) : undefined,
      })),
    }));
  const conduits = plan.conduits
    .filter((c) => !q.floorId || c.floorId === q.floorId)
    .map((c) => ({
      kind: c.kind,
      innerDiameterMm: c.innerDiameterMm,
      lengthMm: Math.round(polylineLength(c.path)),
    }));
  const items = db.select().from(s.catalogItems).all();
  const prices = latestPrices(
    db,
    items.map((i) => i.id),
  );
  const catalog = items
    // Generic parts first, so a take-off line prices against the everyday part.
    .sort((a, b) => Number(b.isGeneric) - Number(a.isGeneric))
    .map((i) => ({
      ...(i as unknown as CatalogListItem),
      latestPriceCents: prices.get(i.id)?.priceCents ?? null,
      latestCurrency: prices.get(i.id)?.currency ?? null,
    }));
  return materialsTakeoff(runs, conduits, plan.cabling, catalog, units(db), panelFill(db, runs));
}

/** Rear-face fill of the patch panels the runs land on. */
function panelFill(db: Db, runs: TakeoffRunInput[]): TakeoffPanelInput[] {
  const panelIds = [
    ...new Set(
      runs.flatMap((r) => r.ends.filter((e) => e.deviceType === 'patch_panel').map((e) => e.deviceId)),
    ),
  ];
  if (!panelIds.length) return [];
  const devices = db.select().from(s.devices).where(inArray(s.devices.id, panelIds)).all();
  const ifaces = db.select().from(s.interfaces).where(inArray(s.interfaces.deviceId, panelIds)).all();
  const ifaceIds = ifaces.map((i) => i.id);
  const links = db
    .select()
    .from(s.links)
    .where(or(inArray(s.links.aInterfaceId, ifaceIds), inArray(s.links.bInterfaceId, ifaceIds)))
    .all();
  const rear = new Set<string>();
  for (const l of links) {
    if (l.aFace !== 'front') rear.add(l.aInterfaceId);
    if (l.bFace !== 'front') rear.add(l.bInterfaceId);
  }
  return devices
    .map((d) => {
      const mine = ifaces.filter((i) => i.deviceId === d.id);
      return { name: d.name, ports: mine.length, rearUsed: mine.filter((i) => rear.has(i.id)).length };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Push the take-off to a project's BOM. Lines are keyed (bom_lines.takeoff_key): pushing again updates
 * lines that are still planned and untouched, adds new ones, and removes planned ones that dropped out.
 * Lines already ordered or installed are never changed.
 */
/** takeoffKey prefix of BOM lines added from Lifecycle as replacements (see modules/power.ts). */
export const REPLACE_KEY = 'replace:';

function pushTakeoff(m: Mutator, projectId: string, t: Takeoff) {
  const existing = m.tx
    .select()
    .from(s.bomLines)
    .where(eq(s.bomLines.projectId, projectId))
    .all()
    // Replacement lines from Lifecycle reuse the key column with a "replace:" prefix; leave them be.
    .filter((l) => l.takeoffKey && !l.takeoffKey.startsWith(REPLACE_KEY));
  const untouched = (l: (typeof existing)[number]) =>
    l.status === 'planned' && l.installedQty === 0 && l.sparesQty === 0;
  let added = 0;
  let updated = 0;
  let removed = 0;
  for (const line of t.lines) {
    const fields = {
      catalogItemId: line.catalogItemId,
      description: line.catalogItemId ? null : line.label,
      qty: line.qty,
      estCostCents: line.estUnitCents,
      notes: line.detail,
    };
    const cur = existing.find((l) => l.takeoffKey === line.key);
    if (!cur) {
      m.create('bom_line', { projectId, ...fields, status: 'planned', takeoffKey: line.key });
      added++;
    } else if (untouched(cur)) {
      const changed = (Object.keys(fields) as Array<keyof typeof fields>).some((k) => cur[k] !== fields[k]);
      if (changed) {
        m.update('bom_line', cur.id, fields);
        updated++;
      }
    }
  }
  const keys = new Set(t.lines.map((l) => l.key));
  for (const l of existing) {
    if (!keys.has(l.takeoffKey!) && untouched(l)) {
      m.delete('bom_line', l.id);
      removed++;
    }
  }
  return { added, updated, removed };
}

// ---------------------------------------------------------------- routes

function routeRow(
  siteId: string,
  body: {
    segments: CableRoute['segments'];
    runHeightMm?: number | null;
    slackMm?: number | null;
    terminationMm?: number | null;
  },
  c: CablingSettings,
) {
  const d = runDefaults(c);
  return {
    siteId,
    segments: body.segments,
    runHeightMm: body.runHeightMm ?? null,
    slackMm: body.slackMm ?? d.slackMm,
    terminationMm: body.terminationMm ?? d.terminationMm,
    conduitIds: [],
  };
}

function checkSegments(m: Mutator, siteId: string, segments: CableRoute['segments']) {
  for (const seg of segments) inSite(m, 'floor', seg.floorId, siteId);
}

const wallLength = (w: { a: Point; b: Point }) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);

/** A wall split by an opening still reads as one wall; keep openings within it. */
function checkOpening(m: Mutator, wallId: string, offsetMm: number, widthMm: number) {
  const w = m.require<{ a: Point; b: Point }>('wall', wallId);
  const len = wallLength(w);
  if (widthMm > len) throw badRequest('The opening is wider than the wall');
  return Math.min(Math.max(offsetMm, widthMm / 2), len - widthMm / 2);
}

export async function floorPlanRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const recompute = (m: Mutator, row: Row) => recomputeRuns(m, String(row.siteId));

  r.get('/floorplan', { schema: { tags, querystring: z.object({ siteId: zId }) } }, async (req) =>
    buildFloorPlan(app.db, req.query.siteId),
  );

  // ---- walls & openings
  registerCrud(app, {
    entity: 'wall',
    path: '/walls',
    tag: tags[0]!,
    create: zWallCreate,
    update: zWallUpdate,
    listQuery: z.object({ siteId: zId, floorId: zId.optional() }),
    listWhere: (q) =>
      and(eq(s.walls.siteId, q.siteId), q.floorId ? eq(s.walls.floorId, q.floorId) : undefined),
    beforeCreate: (m, d) => {
      inSite(m, 'floor', d.floorId, d.siteId);
      if (wallLength(d) < 10) throw badRequest('A wall needs two different ends');
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ a: Point; b: Point }>('wall', id);
      if (wallLength({ a: d.a ?? cur.a, b: d.b ?? cur.b }) < 10)
        throw badRequest('A wall needs two different ends');
      return d;
    },
    beforeDelete: (m, id) => {
      for (const o of m.tx
        .select({ id: s.openings.id })
        .from(s.openings)
        .where(eq(s.openings.wallId, id))
        .all()) {
        m.delete('opening', o.id);
      }
    },
  });

  r.post('/walls/batch', { schema: { tags, body: zWallBatch } }, async (req, reply) => {
    const rows = mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      inSite(m, 'floor', b.floorId, b.siteId);
      const pts = b.closed ? [...b.points, b.points[0]!] : b.points;
      const out: Row[] = [];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const e = pts[i]!;
        if (Math.hypot(e[0] - a[0], e[1] - a[1]) < 10) continue;
        out.push(
          m.create('wall', {
            siteId: b.siteId,
            floorId: b.floorId,
            a,
            b: e,
            thicknessMm: b.thicknessMm,
            material: b.material,
            heightMm: null,
          }),
        );
      }
      if (!out.length) throw badRequest('Draw at least one wall');
      return out;
    });
    return reply.code(201).send(rows);
  });

  registerCrud(app, {
    entity: 'opening',
    path: '/openings',
    tag: tags[0]!,
    create: zOpeningCreate,
    update: zOpeningUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.openings.siteId, q.siteId),
    beforeCreate: (m, d) => {
      inSite(m, 'wall', d.wallId, d.siteId);
      return { ...d, offsetMm: checkOpening(m, d.wallId, d.offsetMm, d.widthMm) };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ wallId: string; offsetMm: number; widthMm: number }>('opening', id);
      const offsetMm = checkOpening(m, cur.wallId, d.offsetMm ?? cur.offsetMm, d.widthMm ?? cur.widthMm);
      return { ...d, offsetMm };
    },
  });

  // ---- risers, paths, conduits, outlets
  const checkRiser = (m: Mutator, siteId: string, bottomId: string, topId: string) => {
    const bottom = inSite(m, 'floor', bottomId, siteId) as unknown as { elevationMm: number };
    const top = inSite(m, 'floor', topId, siteId) as unknown as { elevationMm: number };
    if (bottomId === topId) throw badRequest('A riser joins two different floors');
    if (bottom.elevationMm >= top.elevationMm)
      throw badRequest('The bottom floor must be below the top floor');
  };
  registerCrud(app, {
    entity: 'riser',
    path: '/risers',
    tag: tags[0]!,
    create: zRiserCreate,
    update: zRiserUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.risers.siteId, q.siteId),
    beforeCreate: (m, d) => {
      checkRiser(m, d.siteId, d.bottomFloorId, d.topFloorId);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string; bottomFloorId: string; topFloorId: string }>('riser', id);
      checkRiser(m, cur.siteId, d.bottomFloorId ?? cur.bottomFloorId, d.topFloorId ?? cur.topFloorId);
      return d;
    },
    afterWrite: (m, row) => recompute(m, row),
  });

  registerCrud(app, {
    entity: 'plan_path',
    path: '/plan-paths',
    tag: tags[0]!,
    create: zPlanPathCreate,
    update: zPlanPathUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.planPaths.siteId, q.siteId),
    beforeCreate: (m, d) => {
      inSite(m, 'floor', d.floorId, d.siteId);
      return d;
    },
  });

  registerCrud(app, {
    entity: 'conduit',
    path: '/conduits',
    tag: tags[0]!,
    create: zConduitCreate,
    update: zConduitUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.conduits.siteId, q.siteId),
    beforeCreate: (m, d) => {
      inSite(m, 'floor', d.floorId, d.siteId);
      return d;
    },
    afterWrite: (m, row) => recompute(m, row),
  });

  registerCrud(app, {
    entity: 'outlet',
    path: '/outlets',
    tag: tags[0]!,
    create: zOutletCreate,
    update: zOutletUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.outlets.siteId, q.siteId),
    beforeCreate: (m, d) => {
      if (d.roomId) inSite(m, 'room', d.roomId, d.siteId);
      if (d.deviceId) inSite(m, 'device', d.deviceId, d.siteId);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const siteId = m.require<{ siteId: string }>('outlet', id).siteId;
      if (d.roomId) inSite(m, 'room', d.roomId, siteId);
      if (d.deviceId) inSite(m, 'device', d.deviceId, siteId);
      return d;
    },
  });

  // ---- placement
  r.post('/floorplan/place', { schema: { tags, body: zPlace } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      const entity = b.kind;
      const row = m.require<{ siteId: string; rackId?: string | null; name?: string }>(entity, b.id);
      if (b.clear) {
        const out = m.update(entity, b.id, { posX: null, posY: null });
        recomputeRuns(m, row.siteId);
        return out;
      }
      if (entity === 'device' && row.rackId) {
        const rack = m.require<{ name: string }>('rack', row.rackId);
        throw conflict(`${row.name} is in ${rack.name}: place the rack instead`);
      }
      inSite(m, 'floor', b.floorId!, row.siteId);
      const room = roomAt(m.tx, row.siteId, b.floorId!, [b.x!, b.y!]);
      if (!room) throw badRequest(NOT_IN_A_ROOM);
      const out = m.update(entity, b.id, { roomId: room.id, posX: b.x, posY: b.y });
      recomputeRuns(m, row.siteId);
      return out;
    }),
  );

  // ---- cable runs and routes
  r.post('/cable-runs', { schema: { tags, body: zCableRunCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      checkNewLink(m, b);
      checkSegments(m, b.siteId, b.segments);
      const route = m.create<{ id: string }>('cable_route', routeRow(b.siteId, b, cablingSettings(m.tx)));
      const link = m.create<{ id: string }>('link', {
        siteId: b.siteId,
        aInterfaceId: b.aInterfaceId,
        bInterfaceId: b.bInterfaceId,
        aFace: b.aFace ?? null,
        bFace: b.bFace ?? null,
        cableType: b.cableType,
        label: b.label ?? null,
        color: b.color ?? null,
        status: b.status,
        routeId: route.id,
        computedLengthMm: null,
        actualLengthMm: null,
        notes: null,
      });
      recomputeRuns(m, b.siteId);
      return m.require('link', link.id);
    });
    return reply.code(201).send(row);
  });

  r.post('/cable-routes', { schema: { tags, body: zRouteCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      const link = m.require<{ siteId: string; routeId: string | null }>('link', b.linkId);
      if (link.routeId) throw conflict('That cable already has a route: edit it instead');
      checkSegments(m, link.siteId, b.segments);
      const route = m.create<{ id: string }>('cable_route', routeRow(link.siteId, b, cablingSettings(m.tx)));
      m.update('link', b.linkId, { routeId: route.id });
      recomputeRuns(m, link.siteId);
      return m.require('cable_route', route.id);
    });
    return reply.code(201).send(row);
  });

  r.patch('/cable-routes/:id', { schema: { tags, params: zIdParams, body: zRouteUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const cur = m.require<{ siteId: string }>('cable_route', req.params.id);
      if (req.body.segments) checkSegments(m, cur.siteId, req.body.segments);
      m.update('cable_route', req.params.id, req.body);
      recomputeRuns(m, cur.siteId);
      return m.require('cable_route', req.params.id);
    }),
  );

  r.delete('/cable-routes/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => {
      m.require('cable_route', req.params.id);
      const links = m.tx
        .select({ id: s.links.id })
        .from(s.links)
        .where(eq(s.links.routeId, req.params.id))
        .all();
      // Unrouting keeps the cable and its last computed length.
      for (const l of links) m.update('link', l.id, { routeId: null });
      m.delete('cable_route', req.params.id);
    });
    return reply.code(204).send();
  });

  // ---- settings
  r.get('/settings/cabling', { schema: { tags: ['Settings'] } }, async () => cablingSettings(app.db));
  r.put(
    '/settings/cabling',
    { config: { role: 'owner' }, schema: { tags: ['Settings'], body: toPatch(zCablingSettings) } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => {
        const next = zCablingSettings.parse({ ...cablingSettings(m.tx), ...req.body });
        putSetting(m.tx as unknown as Db, 'global', 'cabling', next);
        recomputeAllSites(m);
        return next;
      }),
  );

  // ---- take-off
  r.get('/floorplan/takeoff', { schema: { tags, querystring: zTakeoffQuery } }, async (req) =>
    takeoffFor(app.db, req.query),
  );

  r.post('/floorplan/takeoff/to-project', { schema: { tags, body: zTakeoffToProject } }, async (req) => {
    const b = req.body;
    const t = takeoffFor(app.db, {
      siteId: b.siteId,
      floorId: b.floorId,
      includeInstalled: b.includeInstalled,
    });
    if (!t.lines.length) throw badRequest('Nothing to buy: draw some planned runs first');
    return mutate(app.db, { actor: req.actor }, (m) => {
      let projectId = b.projectId ?? null;
      if (projectId) {
        if (m.require<{ siteId: string }>('project', projectId).siteId !== b.siteId)
          throw badRequest('That project is on another site');
      } else {
        if (!b.newProjectName) throw badRequest('Choose a project or name a new one');
        projectId = m.create<{ id: string }>('project', {
          siteId: b.siteId,
          name: b.newProjectName,
          goal: 'Cabling from the floor plan take-off.',
          status: 'planning',
          startDate: null,
          dueDate: null,
          budgetCents: null,
          branchId: null,
          tags: ['cabling'],
          notes: null,
        }).id;
      }
      return { projectId, ...pushTakeoff(m, projectId, t) };
    });
  });
}
