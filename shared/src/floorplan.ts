/**
 * Floor Planner (§6.4): DTOs plus the pure logic the server and the app share.
 *
 * - Geometry on the plan (mm, y down): distances, polygons, projection and snapping.
 * - Cable run length: path along the run height + drops to each end + climbs between floors + service
 *   loops + termination allowance, rounded up. The server stores the result as the link's computed
 *   length, so every other feature (lint, map, build totals) reads one number.
 * - Conduit/riser fill (NEC chapter 9 limits), cable reach limits, runs alongside power lines.
 * - The cable schedule and the materials take-off (with catalog matching for "push to BOM").
 */
import type { CatalogListItem } from './build.js';
import { PASSIVE_DEVICE_TYPES, type CableType, type DeviceType } from './enums.js';
import type {
  CablingSettings,
  ConduitKind,
  OpeningKind,
  PlanPathKind,
  Point,
  RiserKind,
  RouteSegment,
  WallMaterial,
} from './schemas/floorplan.js';
import type { Timestamps } from './types.js';
import { formatLength, type UnitSystem } from './units.js';

// ---------------------------------------------------------------- DTOs

export interface Wall extends Timestamps {
  id: string;
  siteId: string;
  floorId: string;
  a: Point;
  b: Point;
  thicknessMm: number;
  material: WallMaterial;
  heightMm: number | null;
}

export interface Opening extends Timestamps {
  id: string;
  siteId: string;
  wallId: string;
  kind: OpeningKind;
  offsetMm: number;
  widthMm: number;
}

export interface Riser extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  kind: RiserKind;
  x: number;
  y: number;
  bottomFloorId: string;
  topFloorId: string;
  innerDiameterMm: number | null;
  notes: string | null;
}

export interface PlanPath extends Timestamps {
  id: string;
  siteId: string;
  floorId: string;
  kind: PlanPathKind;
  name: string | null;
  points: Point[];
  notes: string | null;
}

export interface Conduit extends Timestamps {
  id: string;
  siteId: string;
  floorId: string | null;
  name: string;
  kind: ConduitKind;
  innerDiameterMm: number | null;
  innerAreaMm2: number | null;
  path: Point[];
  notes: string | null;
}

export interface CableRoute extends Timestamps {
  id: string;
  siteId: string;
  segments: RouteSegment[];
  runHeightMm: number | null;
  slackMm: number;
  terminationMm: number;
  conduitIds: string[];
}

export interface PlanFloor {
  id: string;
  name: string;
  level: number;
  elevationMm: number;
  ceilingHeightMm: number;
  planImage: string | null;
  planImageXMm: number | null;
  planImageYMm: number | null;
  scalePxPerM: number | null;
}

export interface PlanRoom {
  id: string;
  floorId: string;
  name: string;
  kind: string;
  ceilingHeightMm: number | null;
  polygon: Point[] | null;
}

export interface PlanPort {
  id: string;
  name: string;
  media: string;
  /** Faces already taken by a cable ('any' for an active port). */
  used: Array<'front' | 'rear' | 'any'>;
}

export interface PlanDevice {
  id: string;
  name: string;
  type: DeviceType;
  status: string;
  roomId: string | null;
  rackId: string | null;
  /** The floor the device is on (from its room, or its rack's room). */
  floorId: string | null;
  posX: number | null;
  posY: number | null;
  /** Where it is drawn: its own position, else its rack's. Null when not on the plan. */
  at: Point | null;
  mountHeightMm: number | null;
  catalogItemId: string | null;
  iot: { protocol: string; parentDeviceId: string | null } | null;
  ports: PlanPort[];
}

export interface PlanRack {
  id: string;
  name: string;
  roomId: string | null;
  floorId: string | null;
  posX: number | null;
  posY: number | null;
  uHeight: number;
}

export interface PlanOutlet {
  id: string;
  label: string;
  sourceType: string;
  roomId: string | null;
  floorId: string | null;
  posX: number | null;
  posY: number | null;
  deviceId: string | null;
}

export interface RunEndView {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  interfaceId: string;
  interfaceName: string;
  face: 'front' | 'rear' | null;
  roomName: string | null;
}

export interface PlanRun {
  linkId: string;
  label: string | null;
  color: string | null;
  cableType: CableType;
  status: string;
  computedLengthMm: number | null;
  actualLengthMm: number | null;
  a: RunEndView;
  b: RunEndView;
  route: CableRoute | null;
  /** Breakdown of the computed length; null when unrouted or an end isn't on the plan. */
  length: RunLength | null;
  warnings: string[];
}

export interface ConduitView extends Conduit {
  fill: Fill | null;
  cableCount: number;
}

export interface RiserView extends Riser {
  fill: Fill | null;
  cableCount: number;
}

export interface FloorPlan {
  floors: PlanFloor[];
  rooms: PlanRoom[];
  walls: Wall[];
  openings: Opening[];
  risers: RiserView[];
  paths: PlanPath[];
  conduits: ConduitView[];
  devices: PlanDevice[];
  racks: PlanRack[];
  outlets: PlanOutlet[];
  runs: PlanRun[];
  cabling: CablingSettings;
}

// ---------------------------------------------------------------- geometry

export const dist = (a: Point, b: Point): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function polylineLength(points: Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1]!, points[i]!);
  return total;
}

/** Ray casting; points on the edge count as inside for practical purposes. */
export function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside || polygonEdgeDistance(p, poly) < 1;
}

function polygonEdgeDistance(p: Point, poly: Point[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    best = Math.min(best, projectOnSegment(p, poly[i]!, poly[(i + 1) % poly.length]!).dist);
  }
  return best;
}

/** Shoelace area (mm², always positive). */
export function polygonArea(poly: Point[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

/** Area-weighted centroid, falling back to the vertex average for degenerate polygons. */
export function polygonCentroid(poly: Point[]): Point {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = poly.length || 1;
    return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/** Closest point on segment ab to p; t is the position along ab (0..1). */
export function projectOnSegment(p: Point, a: Point, b: Point): { point: Point; t: number; dist: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  const point: Point = [a[0] + t * dx, a[1] + t * dy];
  return { point, t, dist: dist(p, point) };
}

/** Distance from p to a polyline. */
export function distanceToPolyline(p: Point, line: Point[]): number {
  if (line.length === 1) return dist(p, line[0]!);
  let best = Infinity;
  for (let i = 1; i < line.length; i++)
    best = Math.min(best, projectOnSegment(p, line[i - 1]!, line[i]!).dist);
  return best;
}

export interface SnapTargets {
  /** Grid spacing in mm (0 = no grid). */
  grid: number;
  /** Points to snap to (wall ends, device positions, conduit vertices, risers). */
  points: Point[];
  /** Segments to snap onto (walls, conduits, ceiling paths). */
  segments: Array<[Point, Point]>;
  /** Snap radius in mm (depends on zoom). */
  tolerance: number;
}

export type SnapKind = 'point' | 'segment' | 'grid' | 'none';

/** Snap priority: a nearby point, then a nearby segment, then the grid. */
export function snapPoint(p: Point, t: SnapTargets): { point: Point; kind: SnapKind } {
  let best: Point | null = null;
  let bestD = t.tolerance;
  for (const q of t.points) {
    const d = dist(p, q);
    if (d <= bestD) {
      best = q;
      bestD = d;
    }
  }
  if (best) return { point: [best[0], best[1]], kind: 'point' };
  bestD = t.tolerance;
  for (const [a, b] of t.segments) {
    const pr = projectOnSegment(p, a, b);
    if (pr.dist <= bestD) {
      best = pr.point;
      bestD = pr.dist;
    }
  }
  if (best) return { point: best, kind: 'segment' };
  if (t.grid > 0)
    return { point: [Math.round(p[0] / t.grid) * t.grid, Math.round(p[1] / t.grid) * t.grid], kind: 'grid' };
  return { point: p, kind: 'none' };
}

/** Constrain b so ab is horizontal, vertical or 45° (shift-drawing). */
export function constrainAngle(a: Point, b: Point): Point {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const ang = Math.atan2(dy, dx);
  const step = Math.PI / 4;
  const snapped = Math.round(ang / step) * step;
  const len = Math.hypot(dx, dy);
  return [a[0] + Math.cos(snapped) * len, a[1] + Math.sin(snapped) * len];
}

/**
 * Length over which segments s and t run side by side: both roughly parallel (within maxAngleDeg) and
 * closer than maxGapMm. Crossings at an angle don't count, which matches the guidance that data cable
 * may cross power at right angles but shouldn't run alongside it.
 */
export function parallelOverlapMm(
  s: [Point, Point],
  t: [Point, Point],
  maxGapMm: number,
  maxAngleDeg: number,
): number {
  const ls = dist(s[0], s[1]);
  const lt = dist(t[0], t[1]);
  if (ls < 1 || lt < 1) return 0;
  const ux = (s[1][0] - s[0][0]) / ls;
  const uy = (s[1][1] - s[0][1]) / ls;
  const vx = (t[1][0] - t[0][0]) / lt;
  const vy = (t[1][1] - t[0][1]) / lt;
  const cos = Math.abs(ux * vx + uy * vy);
  if (cos < Math.cos((maxAngleDeg * Math.PI) / 180)) return 0;
  // Project t's ends onto s's line; keep the shared interval within s.
  const along = (p: Point) => (p[0] - s[0][0]) * ux + (p[1] - s[0][1]) * uy;
  const lo = Math.max(0, Math.min(along(t[0]), along(t[1])));
  const hi = Math.min(ls, Math.max(along(t[0]), along(t[1])));
  if (hi <= lo) return 0;
  // Sample the shared stretch to make sure it really is within the gap the whole way.
  let inside = 0;
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const k = lo + ((hi - lo) * i) / steps;
    const p: Point = [s[0][0] + ux * k, s[0][1] + uy * k];
    if (projectOnSegment(p, t[0], t[1]).dist <= maxGapMm) inside++;
  }
  return ((hi - lo) * inside) / (steps + 1);
}

// ---------------------------------------------------------------- heights

/** Device types usually mounted on (or just below) the ceiling: no drop needed at that end. */
const CEILING_TYPES: ReadonlySet<DeviceType> = new Set(['access_point', 'camera']);
/** Desk-height devices. */
const DESK_TYPES: ReadonlySet<DeviceType> = new Set(['desktop', 'laptop', 'printer', 'phone', 'tablet']);
export const RACK_UNIT_MM = 44.45;

/** Typical jack/mount height above the floor when the device doesn't set one. 'ceiling' = at the run. */
export function defaultMountHeight(type: DeviceType): number | 'ceiling' {
  if (CEILING_TYPES.has(type)) return 'ceiling';
  if (DESK_TYPES.has(type)) return 750;
  if (type === 'iot_device' || type === 'iot_hub') return 1200;
  return 300; // wall plates, keystones, TVs, floor-standing gear: a standard outlet-height jack
}

/** Height of a racked device: rack bottom plus its U position (rack base assumed at floor level). */
export const rackHeightMm = (rackU: number): number =>
  Math.round((rackU - 1) * RACK_UNIT_MM + RACK_UNIT_MM / 2);

// ---------------------------------------------------------------- run length

export interface RunEnd {
  floorId: string;
  at: Point;
  /** Height above its floor, or 'ceiling' (no drop when the run is at the ceiling). */
  heightMm: number | 'ceiling';
  /** Ceiling of the end's room, when it differs from the floor's. */
  roomCeilingMm?: number | null;
}

export interface FloorLevel {
  elevationMm: number;
  ceilingHeightMm: number;
}

export interface RunLength {
  horizontalMm: number;
  dropsMm: number;
  climbMm: number;
  slackMm: number;
  terminationMm: number;
  rawMm: number;
  /** Rounded up to the settings' increment; this is the computed length. */
  totalMm: number;
}

export interface RunGeometryInput {
  a: RunEnd;
  b: RunEnd;
  segments: RouteSegment[];
  runHeightMm: number | null;
  slackMm: number;
  terminationMm: number;
}

/** Every point the run passes through, in travel order, with its floor. */
export function runPath(g: {
  a: RunEnd;
  b: RunEnd;
  segments: RouteSegment[];
}): Array<{ floorId: string; p: Point }> {
  const out: Array<{ floorId: string; p: Point }> = [{ floorId: g.a.floorId, p: g.a.at }];
  for (const seg of g.segments) for (const p of seg.points) out.push({ floorId: seg.floorId, p });
  out.push({ floorId: g.b.floorId, p: g.b.at });
  return out;
}

/**
 * Computed length of a run. Horizontal stretches lie at the run height (the ceiling unless the route
 * says otherwise); each end drops from there to its mount height; changing floor climbs between the two
 * floors' run heights. Slack and termination are totals for the run. The raw sum rounds up to roundUpMm.
 */
export function runLength(
  g: RunGeometryInput,
  floors: Map<string, FloorLevel>,
  roundUpMm: number,
): RunLength | null {
  const fa = floors.get(g.a.floorId);
  const fb = floors.get(g.b.floorId);
  if (!fa || !fb) return null;
  const runZ = (f: FloorLevel, roomCeiling?: number | null) =>
    f.elevationMm + (g.runHeightMm ?? roomCeiling ?? f.ceilingHeightMm);
  const endDrop = (end: RunEnd, f: FloorLevel) => {
    const z = runZ(f, end.roomCeilingMm);
    const at = end.heightMm === 'ceiling' ? z : f.elevationMm + end.heightMm;
    return Math.abs(z - at);
  };

  const path = runPath(g);
  let horizontal = 0;
  let climb = 0;
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1]!;
    const cur = path[i]!;
    horizontal += dist(prev.p, cur.p);
    if (prev.floorId !== cur.floorId) {
      const f1 = floors.get(prev.floorId);
      const f2 = floors.get(cur.floorId);
      if (!f1 || !f2) return null;
      climb += Math.abs(runZ(f2) - runZ(f1));
    }
  }
  const drops = endDrop(g.a, fa) + endDrop(g.b, fb);
  const raw = horizontal + drops + climb + g.slackMm + g.terminationMm;
  const step = Math.max(1, roundUpMm);
  return {
    horizontalMm: Math.round(horizontal),
    dropsMm: Math.round(drops),
    climbMm: Math.round(climb),
    slackMm: g.slackMm,
    terminationMm: g.terminationMm,
    rawMm: Math.round(raw),
    totalMm: Math.ceil(Math.round(raw) / step) * step,
  };
}

/** Default slack and termination for a new run (two ends). */
export const runDefaults = (c: CablingSettings) => ({
  slackMm: c.serviceLoopMm * 2,
  terminationMm: c.terminationMm * 2,
});

// ---------------------------------------------------------------- cable facts

/** Typical outside diameters, used for conduit fill. */
export const CABLE_OD_MM: Record<CableType, number> = {
  cat5e: 5.2,
  cat6: 6.2,
  cat6a: 7.6,
  cat8: 8.0,
  fiber_om3: 3.0,
  fiber_om4: 3.0,
  fiber_os2: 3.0,
  dac: 4.5,
  aoc: 3.0,
  coax: 6.9,
  other: 6.0,
};

export const COPPER_CABLES: ReadonlySet<CableType> = new Set(['cat5e', 'cat6', 'cat6a', 'cat8']);
export const FIBER_CABLES: ReadonlySet<CableType> = new Set(['fiber_om3', 'fiber_om4', 'fiber_os2']);

/**
 * Practical end-to-end reach. Copper: 100 m channel (Cat8: 30 m). Multimode at 10G: OM3 300 m, OM4
 * 400 m. Single-mode 10 km (10GBASE-LR). Passive DAC 7 m, AOC ~100 m.
 */
export const CABLE_REACH_MM: Partial<Record<CableType, number>> = {
  cat5e: 100_000,
  cat6: 100_000,
  cat6a: 100_000,
  cat8: 30_000,
  fiber_om3: 300_000,
  fiber_om4: 400_000,
  fiber_os2: 10_000_000,
  dac: 7_000,
  aoc: 100_000,
};

export interface Fill {
  areaMm2: number;
  usedMm2: number;
  pct: number;
  limitPct: number;
  over: boolean;
}

/** NEC chapter 9 table 1: one cable 53 %, two 31 %, three or more 40 %. Raceways 40 %, trays 50 %. */
export function fillLimitPct(kind: ConduitKind | 'riser', cables: number): number {
  if (kind === 'tray') return 50;
  if (kind === 'raceway') return 40;
  if (cables <= 1) return 53;
  if (cables === 2) return 31;
  return 40;
}

export function innerArea(c: {
  innerAreaMm2?: number | null;
  innerDiameterMm?: number | null;
}): number | null {
  if (c.innerAreaMm2) return c.innerAreaMm2;
  if (c.innerDiameterMm) return (Math.PI * c.innerDiameterMm ** 2) / 4;
  return null;
}

export function conduitFill(
  areaMm2: number | null,
  kind: ConduitKind | 'riser',
  cables: CableType[],
): Fill | null {
  if (!areaMm2) return null;
  const used = cables.reduce((s, t) => s + (Math.PI * CABLE_OD_MM[t] ** 2) / 4, 0);
  const limitPct = fillLimitPct(kind, cables.length);
  const pct = Math.round((used / areaMm2) * 1000) / 10;
  return { areaMm2: Math.round(areaMm2), usedMm2: Math.round(used), pct, limitPct, over: pct > limitPct };
}

// ---------------------------------------------------------------- containment & proximity

/** Within this distance a run counts as following a conduit or passing through a riser. */
export const ON_PATH_TOLERANCE_MM = 100;

/** Conduits a run follows: some stretch of the run (both ends and middle) lies on the conduit's path. */
export function conduitsUsed(
  path: Array<{ floorId: string; p: Point }>,
  conduits: Array<{ id: string; floorId: string | null; path: Point[] }>,
): string[] {
  const used: string[] = [];
  for (const c of conduits) {
    if (c.path.length < 2) continue;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      if (a.floorId !== b.floorId || (c.floorId && c.floorId !== a.floorId)) continue;
      if (dist(a.p, b.p) < 1) continue;
      const mid: Point = [(a.p[0] + b.p[0]) / 2, (a.p[1] + b.p[1]) / 2];
      if ([a.p, mid, b.p].every((p) => distanceToPolyline(p, c.path) <= ON_PATH_TOLERANCE_MM)) {
        used.push(c.id);
        break;
      }
    }
  }
  return used;
}

/** Risers a run climbs through: a floor change at (or very near) the riser's position. */
export function risersUsed(
  path: Array<{ floorId: string; p: Point }>,
  risers: Array<{ id: string; x: number; y: number }>,
): string[] {
  const used = new Set<string>();
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    if (a.floorId === b.floorId) continue;
    for (const r of risers) {
      const at: Point = [r.x, r.y];
      if (dist(a.p, at) <= ON_PATH_TOLERANCE_MM * 3 && dist(b.p, at) <= ON_PATH_TOLERANCE_MM * 3)
        used.add(r.id);
    }
  }
  return [...used];
}

/** Within this gap (and roughly parallel) a data run counts as "alongside" a power line. */
export const POWER_GAP_MM = 150;
export const POWER_MIN_OVERLAP_MM = 1000;

/** How far the run travels alongside power lines on the same floor (mm). */
export function alongsidePowerMm(
  path: Array<{ floorId: string; p: Point }>,
  power: Array<{ floorId: string; points: Point[] }>,
): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    if (a.floorId !== b.floorId) continue;
    for (const pw of power) {
      if (pw.floorId !== a.floorId) continue;
      for (let j = 1; j < pw.points.length; j++) {
        total += parallelOverlapMm([a.p, b.p], [pw.points[j - 1]!, pw.points[j]!], POWER_GAP_MM, 20);
      }
    }
  }
  return Math.round(total);
}

/** Per-run warnings shown in the planner and schedule (lint reports the same facts site-wide). */
export function runWarnings(
  run: { cableType: CableType; lengthMm: number | null; powerOverlapMm: number },
  units: UnitSystem,
): string[] {
  const out: string[] = [];
  const reach = CABLE_REACH_MM[run.cableType];
  if (reach && run.lengthMm != null && run.lengthMm > reach) {
    out.push(`Longer than ${formatLength(reach, units, 'long', 0)}, the reach for this cable type`);
  }
  if (run.powerOverlapMm >= POWER_MIN_OVERLAP_MM) {
    out.push(`Runs alongside a power line for ${formatLength(run.powerOverlapMm, units)}`);
  }
  return out;
}

// ---------------------------------------------------------------- cable schedule

export interface ScheduleRow {
  runId: string;
  from: string;
  to: string;
  cableType: CableType;
  computedMm: number | null;
  actualMm: number | null;
  label: string;
  color: string;
  status: string;
  conduits: string;
  warnings: string[];
}

/** Stable run ids: the cable's label when set, else C-001… in creation order. */
export function scheduleRows(runs: PlanRun[], conduitNames: Map<string, string>): ScheduleRow[] {
  return runs.map((r, i) => ({
    runId: r.label?.trim() || `C-${String(i + 1).padStart(3, '0')}`,
    from: endText(r.a),
    to: endText(r.b),
    cableType: r.cableType,
    computedMm: r.computedLengthMm,
    actualMm: r.actualLengthMm,
    label: r.label ?? '',
    color: r.color ?? '',
    status: r.status,
    conduits: (r.route?.conduitIds ?? []).map((id) => conduitNames.get(id) ?? '?').join(', '),
    warnings: r.warnings,
  }));
}

const endText = (e: RunEndView) =>
  `${e.deviceName} ${e.interfaceName}${e.face ? ` (${e.face})` : ''}${e.roomName ? ` · ${e.roomName}` : ''}`;

const csvCell = (v: string | number | null | undefined): string => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function scheduleToCsv(rows: ScheduleRow[], units: UnitSystem): string {
  const unit = units === 'metric' ? 'm' : 'ft';
  const len = (mm: number | null) =>
    mm == null ? '' : String(Math.round((units === 'metric' ? mm / 1000 : mm / 304.8) * 10) / 10);
  const head = [
    'Run',
    'From',
    'To',
    'Type',
    `Computed (${unit})`,
    `Actual (${unit})`,
    'Label',
    'Color',
    'Status',
    'Conduit',
    'Warnings',
  ];
  const body = rows.map((r) =>
    [
      r.runId,
      r.from,
      r.to,
      r.cableType,
      len(r.computedMm),
      len(r.actualMm),
      r.label,
      r.color,
      r.status,
      r.conduits,
      r.warnings.join('; '),
    ]
      .map(csvCell)
      .join(','),
  );
  return [head.join(','), ...body].join('\n') + '\n';
}

// ---------------------------------------------------------------- materials take-off

export interface TakeoffRunInput {
  cableType: CableType;
  /** Computed length (actual when measured); null = not routed yet. */
  lengthMm: number | null;
  ends: Array<{
    deviceId: string;
    deviceType: DeviceType;
    face: 'front' | 'rear' | null;
    plateGangs?: number;
  }>;
}

export interface TakeoffConduitInput {
  kind: ConduitKind;
  innerDiameterMm: number | null;
  lengthMm: number;
}

export interface TakeoffPanelInput {
  name: string;
  ports: number;
  /** Ports with a cable on their rear (runs already drawn count here). */
  rearUsed: number;
}

export type TakeoffGroup = 'cable' | 'termination' | 'cord' | 'conduit' | 'supplies';

export interface TakeoffLine {
  /** Stable key, so pushing to a BOM again updates the same lines. */
  key: string;
  group: TakeoffGroup;
  label: string;
  qty: number;
  unit: 'box' | 'each' | 'pack' | 'stick' | 'assembly';
  detail: string;
  /** Matching catalog item (generic or exact), for pricing on the BOM. */
  catalogItemId: string | null;
  estUnitCents: number | null;
}

export interface Takeoff {
  lines: TakeoffLine[];
  cableByType: Array<{ cableType: CableType; runs: number; lengthMm: number; withWasteMm: number }>;
  /** Runs that couldn't be measured (unrouted, or an end not on the plan). */
  unmeasured: number;
}

const CABLE_LABEL: Record<CableType, string> = {
  cat5e: 'Cat5e',
  cat6: 'Cat6',
  cat6a: 'Cat6a',
  cat8: 'Cat8',
  fiber_om3: 'OM3 fiber',
  fiber_om4: 'OM4 fiber',
  fiber_os2: 'OS2 fiber',
  dac: 'DAC',
  aoc: 'AOC',
  coax: 'Coax',
  other: 'Cable',
};
export const cableLabel = (t: CableType) => CABLE_LABEL[t];

/** Standard lengths assemblies (DAC/AOC) come in. */
const ASSEMBLY_LENGTHS_MM = [
  500, 1000, 2000, 3000, 5000, 7000, 10_000, 15_000, 20_000, 30_000, 50_000, 100_000,
];

const isAssembly = (t: CableType) => t === 'dac' || t === 'aoc';

/**
 * What to buy for the given runs and conduits. Bulk cable gets the waste allowance and rounds up to
 * whole boxes (box size from the matching catalog item, else settings). Each end adds what it needs:
 * a keystone at a wall plate or keystone, a patch panel port plus a rack-side cord at a panel, a field
 * plug when the run lands straight on a device. Wall-plate ends add a desk-side cord.
 */
export function materialsTakeoff(
  runs: TakeoffRunInput[],
  conduits: TakeoffConduitInput[],
  settings: CablingSettings,
  catalog: CatalogListItem[] = [],
  units: UnitSystem = 'imperial',
  /** Fill of the patch panels the runs land on, for the panel-ports line. */
  panels: TakeoffPanelInput[] = [],
): Takeoff {
  const lines: TakeoffLine[] = [];
  const fmt = (mm: number) => formatLength(mm, units, 'long', 0);
  const add = (
    l: Omit<TakeoffLine, 'catalogItemId' | 'estUnitCents'>,
    match: CatalogListItem | null = null,
  ) => {
    if (l.qty <= 0) return;
    lines.push({ ...l, catalogItemId: match?.id ?? null, estUnitCents: match?.latestPriceCents ?? null });
  };
  const specs = (i: CatalogListItem) => i.specs as Record<string, unknown>;
  const find = (pred: (i: CatalogListItem) => boolean) => catalog.find(pred) ?? null;

  const measured = runs.filter((r) => r.lengthMm != null);
  const byType = new Map<CableType, { runs: number; lengthMm: number }>();
  for (const r of measured) {
    const e = byType.get(r.cableType) ?? { runs: 0, lengthMm: 0 };
    e.runs++;
    e.lengthMm += r.lengthMm!;
    byType.set(r.cableType, e);
  }
  const cableByType = [...byType.entries()].map(([cableType, v]) => ({
    cableType,
    ...v,
    // Multiply before dividing so 90 000 × 110 % is exactly 99 000 (1.1 isn't exact in floating point).
    withWasteMm: Math.ceil((v.lengthMm * (100 + settings.wastePct)) / 100),
  }));

  // Bulk cable by the box; DAC/AOC as assemblies at the next standard length.
  for (const c of cableByType) {
    if (isAssembly(c.cableType)) continue;
    const item = find(
      (i) => i.category === 'cable' && specs(i).cableKind === 'bulk' && specs(i).cableType === c.cableType,
    );
    const box = Number(item ? specs(item).lengthMm : 0) || settings.boxLengthMm;
    const boxes = Math.ceil(c.withWasteMm / box);
    add(
      {
        key: `cable:${c.cableType}`,
        group: 'cable',
        label: item?.name ?? `${cableLabel(c.cableType)} bulk cable, ${fmt(box)} box`,
        qty: boxes,
        unit: 'box',
        detail: `${c.runs} run${c.runs === 1 ? '' : 's'}, ${fmt(c.lengthMm)} + ${settings.wastePct}% waste = ${fmt(c.withWasteMm)}; ${fmt(boxes * box - c.withWasteMm)} left over`,
      },
      item,
    );
  }
  const assemblies = new Map<string, { t: CableType; len: number; n: number }>();
  for (const r of measured) {
    if (!isAssembly(r.cableType)) continue;
    const len = ASSEMBLY_LENGTHS_MM.find((l) => l >= r.lengthMm!) ?? r.lengthMm!;
    const k = `${r.cableType}:${len}`;
    const e = assemblies.get(k) ?? { t: r.cableType, len, n: 0 };
    e.n++;
    assemblies.set(k, e);
  }
  for (const [k, a] of assemblies) {
    add({
      key: `assembly:${k}`,
      group: 'cable',
      label: `${cableLabel(a.t)} ${fmt(a.len)}`,
      qty: a.n,
      unit: 'assembly',
      detail: 'Factory-terminated, bought by length',
    });
  }

  // Terminations, per end.
  const keystones = new Map<CableType, number>();
  const plates = new Map<string, number>(); // deviceId → gangs
  let panelPorts = 0;
  let plugs = 0;
  let fiberEnds = 0;
  const cords = new Map<string, { family: 'copper' | 'fiber'; len: number; n: number }>();
  const cord = (family: 'copper' | 'fiber', len: number) => {
    const k = `${family}:${len}`;
    const e = cords.get(k) ?? { family, len, n: 0 };
    e.n++;
    cords.set(k, e);
  };
  for (const r of runs) {
    if (isAssembly(r.cableType)) continue;
    const fiber = FIBER_CABLES.has(r.cableType);
    const family = fiber ? 'fiber' : 'copper';
    for (const e of r.ends) {
      if (e.deviceType === 'wall_plate' || e.deviceType === 'keystone') {
        keystones.set(r.cableType, (keystones.get(r.cableType) ?? 0) + 1);
        if (e.deviceType === 'wall_plate') plates.set(e.deviceId, e.plateGangs ?? 1);
        cord(family, settings.deskCordMm);
      } else if (e.deviceType === 'patch_panel') {
        panelPorts++;
        cord(family, settings.rackCordMm);
      } else if (fiber) {
        fiberEnds++;
      } else if (r.cableType !== 'coax') {
        plugs++;
      }
    }
  }
  for (const [t, n] of keystones) {
    const item = find(
      (i) => i.category === 'passive' && specs(i).passiveKind === 'keystone' && specs(i).cableType === t,
    );
    add(
      {
        key: `keystone:${t}`,
        group: 'termination',
        label:
          item?.name ??
          (FIBER_CABLES.has(t) ? 'LC duplex keystone coupler' : `${cableLabel(t)} keystone jack`),
        qty: n,
        unit: 'each',
        detail: 'One per run end at a wall plate or keystone',
      },
      item,
    );
  }
  const plateCounts = new Map<number, number>();
  for (const gangs of plates.values()) plateCounts.set(gangs, (plateCounts.get(gangs) ?? 0) + 1);
  for (const [gangs, n] of plateCounts) {
    const item = find(
      (i) =>
        i.category === 'passive' &&
        specs(i).passiveKind === 'wall_plate' &&
        Number(specs(i).portCount) === gangs,
    );
    add(
      {
        key: `wallplate:${gangs}`,
        group: 'termination',
        label: item?.name ?? `Wall plate, ${gangs} port${gangs === 1 ? '' : 's'}`,
        qty: n,
        unit: 'each',
        detail: 'Planned wall plates the runs land on',
      },
      item,
    );
  }
  add({
    key: 'panel-ports',
    group: 'termination',
    label: 'Patch panel ports used',
    qty: panelPorts,
    unit: 'each',
    detail: panels.length
      ? panels.map((p) => `${p.name}: ${Math.max(0, p.ports - p.rearUsed)} of ${p.ports} free`).join('; ')
      : 'Runs land on panel ports; see Cabling → Patch panels for fill',
  });
  add({
    key: 'rj45-plugs',
    group: 'termination',
    label: 'RJ45 plugs (field termination)',
    qty: Math.ceil(plugs * 1.2),
    unit: 'each',
    detail: `${plugs} end${plugs === 1 ? ' lands' : 's land'} straight on a device; +20% for mistakes`,
  });
  add({
    key: 'lc-connectors',
    group: 'termination',
    label: 'LC duplex connectors',
    qty: fiberEnds,
    unit: 'each',
    detail: 'Fiber ends landing straight on a device',
  });
  for (const c of [...cords.values()].sort((x, y) => x.len - y.len)) {
    const item = find(
      (i) =>
        i.category === 'cable' &&
        specs(i).cableKind === 'patch' &&
        Number(specs(i).lengthMm) >= c.len &&
        (c.family === 'fiber'
          ? FIBER_CABLES.has(specs(i).cableType as CableType)
          : COPPER_CABLES.has(specs(i).cableType as CableType)),
    );
    add(
      {
        key: `cord:${c.family}:${c.len}`,
        group: 'cord',
        label: item?.name ?? `${c.family === 'fiber' ? 'Fiber LC-LC' : 'Copper'} patch cord, ${fmt(c.len)}`,
        qty: c.n,
        unit: 'each',
        detail: c.len === settings.rackCordMm ? 'Patch panel to switch' : 'Wall plate to device',
      },
      item,
    );
  }

  // Conduit by kind and size, in 10 ft / 3 m sticks.
  const stick = units === 'metric' ? 3000 : 3048;
  const conduitGroups = new Map<string, { kind: ConduitKind; d: number | null; len: number }>();
  for (const c of conduits) {
    const k = `${c.kind}:${c.innerDiameterMm ?? '-'}`;
    const e = conduitGroups.get(k) ?? { kind: c.kind, d: c.innerDiameterMm, len: 0 };
    e.len += c.lengthMm;
    conduitGroups.set(k, e);
  }
  for (const [k, g] of conduitGroups) {
    if (g.kind === 'tray') continue;
    const item =
      g.kind === 'conduit'
        ? find(
            (i) =>
              i.category === 'conduit' && g.d != null && Math.abs(Number(specs(i).diameterMm) - g.d) <= 3,
          )
        : null;
    const per = Number(item?.specs.lengthMm) || stick;
    add(
      {
        key: `conduit:${k}`,
        group: 'conduit',
        label:
          item?.name ??
          `${g.kind === 'raceway' ? 'Surface raceway' : 'Conduit'}${g.d ? `, ${formatLength(g.d, units, 'short', 1)}` : ''}, ${fmt(per)} length`,
        qty: Math.ceil(g.len / per),
        unit: 'stick',
        detail: `${fmt(g.len)} drawn on the plan`,
      },
      item,
    );
  }

  // Supplies: hook-and-loop ties, roughly one every 0.5 m of cable.
  const totalCable = cableByType.reduce((s, c) => s + c.lengthMm, 0);
  if (totalCable > 0) {
    const ties = find((i) => i.category === 'tool' && specs(i).toolKind === 'ties');
    add(
      {
        key: 'ties',
        group: 'supplies',
        label: ties?.name ?? 'Hook-and-loop cable ties (100)',
        qty: Math.max(1, Math.ceil(totalCable / 500 / 100)),
        unit: 'pack',
        detail: 'About one tie every half metre',
      },
      ties,
    );
  }

  return { lines, cableByType, unmeasured: runs.length - measured.length };
}

/** True for device types a cable run can't land on directly as an "active" end. */
export const isPassiveType = (t: DeviceType) => PASSIVE_DEVICE_TYPES.includes(t);
