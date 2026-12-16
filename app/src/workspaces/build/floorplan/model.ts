/**
 * View model for the Floor Planner: what is on the current floor, the layers, the tools, the
 * colours (explicit values, so an exported SVG looks the same as the screen) and snapping.
 * Coordinates are millimetres in a per-site plan space shared by every floor; y points down.
 */
import {
  pointInPolygon,
  type DeviceType,
  type FloorPlan,
  type PlanDevice,
  type PlanFloor,
  type PlanRun,
  type Point,
  type SnapTargets,
  type UnitSystem,
} from '@homenet/shared';

// ---------------------------------------------------------------- selection

export type SelKind =
  'device' | 'rack' | 'outlet' | 'wall' | 'opening' | 'room' | 'riser' | 'conduit' | 'path' | 'run';
export interface Sel {
  kind: SelKind;
  id: string;
}
export const selKey = (s: Sel | null) => (s ? `${s.kind}:${s.id}` : undefined);
export function parseSel(v: unknown): Sel | null {
  if (typeof v !== 'string') return null;
  const i = v.indexOf(':');
  return i > 0 ? { kind: v.slice(0, i) as SelKind, id: v.slice(i + 1) } : null;
}

// ---------------------------------------------------------------- layers

export const LAYERS = [
  { id: 'network', label: 'Network' },
  { id: 'power', label: 'Power' },
  { id: 'iot', label: 'IoT mesh' },
  { id: 'cameras', label: 'Cameras' },
  { id: 'cabling', label: 'Cabling' },
  { id: 'labels', label: 'Labels' },
  { id: 'trace', label: 'Trace image' },
  { id: 'below', label: 'Floor below' },
] as const;
export type LayerId = (typeof LAYERS)[number]['id'];
export const ALL_LAYERS: LayerId[] = LAYERS.map((l) => l.id);

const IOT_TYPES: ReadonlySet<DeviceType> = new Set(['iot_device', 'iot_hub']);
export function deviceLayer(d: Pick<PlanDevice, 'type' | 'iot'>): LayerId {
  if (d.type === 'camera' || d.type === 'nvr') return 'cameras';
  if (d.iot || IOT_TYPES.has(d.type)) return 'iot';
  if (d.type === 'ups' || d.type === 'pdu') return 'power';
  return 'network';
}

// ---------------------------------------------------------------- tools

export const TOOLS = [
  { id: 'select', label: 'Select & move', key: 'v' },
  { id: 'wall', label: 'Wall', key: 'w' },
  { id: 'room', label: 'Room outline', key: 'r' },
  { id: 'door', label: 'Door', key: 'd' },
  { id: 'window', label: 'Window', key: 'n' },
  { id: 'cable', label: 'Cable run', key: 'c' },
  { id: 'conduit', label: 'Conduit / raceway', key: 'u' },
  { id: 'riser', label: 'Riser / chase', key: 'i' },
  { id: 'power', label: 'Power line', key: 'p' },
  { id: 'ceiling', label: 'Ceiling path', key: 'e' },
  { id: 'outlet', label: 'Outlet', key: 'o' },
  { id: 'calibrate', label: 'Calibrate trace image', key: 'k' },
] as const;
export type ToolId = (typeof TOOLS)[number]['id'];
/** Tools that draw a polyline (click points, double-click or Enter to finish). */
export const POLY_TOOLS: ReadonlySet<ToolId> = new Set(['wall', 'room', 'conduit', 'power', 'ceiling']);

// ---------------------------------------------------------------- colours

export interface Palette {
  bg: string;
  grid: string;
  wall: string;
  roomFill: string;
  roomLine: string;
  text: string;
  muted: string;
  accent: string;
  device: Record<LayerId, string>;
  run: string;
  runPlanned: string;
  warn: string;
  danger: string;
  conduit: string;
  power: string;
  ceiling: string;
  ghost: string;
  select: string;
}

export const PALETTES: Record<'dark' | 'light', Palette> = {
  dark: {
    bg: '#0d1117',
    grid: '#1c2330',
    wall: '#c9d1d9',
    roomFill: 'rgba(56,139,253,0.06)',
    roomLine: '#30363d',
    text: '#e6edf3',
    muted: '#8b949e',
    accent: '#58a6ff',
    device: {
      network: '#58a6ff',
      power: '#f0883e',
      iot: '#3fb950',
      cameras: '#d2a8ff',
      cabling: '#58a6ff',
      labels: '#e6edf3',
      trace: '#8b949e',
      below: '#8b949e',
    },
    run: '#39c5cf',
    runPlanned: '#39c5cf',
    warn: '#d29922',
    danger: '#f85149',
    conduit: '#a371f7',
    power: '#f0883e',
    ceiling: '#6e7681',
    ghost: '#30363d',
    select: '#f2cc60',
  },
  light: {
    bg: '#ffffff',
    grid: '#eef1f4',
    wall: '#24292f',
    roomFill: 'rgba(9,105,218,0.05)',
    roomLine: '#d0d7de',
    text: '#1f2328',
    muted: '#656d76',
    accent: '#0969da',
    device: {
      network: '#0969da',
      power: '#bc4c00',
      iot: '#1a7f37',
      cameras: '#8250df',
      cabling: '#0969da',
      labels: '#1f2328',
      trace: '#656d76',
      below: '#656d76',
    },
    run: '#0e7c86',
    runPlanned: '#0e7c86',
    warn: '#9a6700',
    danger: '#cf222e',
    conduit: '#8250df',
    power: '#bc4c00',
    ceiling: '#8c959f',
    ghost: '#d8dee4',
    select: '#bf8700',
  },
};

/** Colour names a cable can be labelled with, mapped to something drawable. */
const CABLE_COLORS: Record<string, string> = {
  blue: '#3b82f6',
  white: '#e5e7eb',
  grey: '#9ca3af',
  gray: '#9ca3af',
  black: '#4b5563',
  red: '#ef4444',
  green: '#22c55e',
  yellow: '#eab308',
  orange: '#f97316',
  purple: '#a855f7',
  pink: '#ec4899',
  aqua: '#06b6d4',
};
export const runColor = (r: Pick<PlanRun, 'color'>, p: Palette) =>
  (r.color && CABLE_COLORS[r.color.trim().toLowerCase()]) || p.run;

// ---------------------------------------------------------------- per-floor view

/** A run's drawn polyline on one floor (ends included when they're on this floor). */
export interface RunDrawing {
  run: PlanRun;
  points: Point[];
}

export interface FloorView {
  floor: PlanFloor;
  below: PlanFloor | null;
  rooms: FloorPlan['rooms'];
  walls: FloorPlan['walls'];
  openings: FloorPlan['openings'];
  risers: FloorPlan['risers'];
  paths: FloorPlan['paths'];
  conduits: FloorPlan['conduits'];
  devices: Array<PlanDevice & { at: Point }>;
  racks: Array<FloorPlan['racks'][number] & { posX: number; posY: number }>;
  outlets: Array<FloorPlan['outlets'][number] & { posX: number; posY: number }>;
  runs: RunDrawing[];
  belowWalls: FloorPlan['walls'];
}

export function floorView(plan: FloorPlan, floorId: string): FloorView | null {
  const floor = plan.floors.find((f) => f.id === floorId);
  if (!floor) return null;
  const sorted = [...plan.floors].sort((a, b) => a.level - b.level);
  const below = sorted.filter((f) => f.level < floor.level).at(-1) ?? null;
  const wallIds = new Set(plan.walls.filter((w) => w.floorId === floorId).map((w) => w.id));
  const deviceAt = new Map(plan.devices.map((d) => [d.id, d]));
  return {
    floor,
    below,
    rooms: plan.rooms.filter((r) => r.floorId === floorId),
    walls: plan.walls.filter((w) => w.floorId === floorId),
    openings: plan.openings.filter((o) => wallIds.has(o.wallId)),
    risers: plan.risers.filter(
      (r) => r.bottomFloorId === floorId || r.topFloorId === floorId || spans(plan, r, floor),
    ),
    paths: plan.paths.filter((p) => p.floorId === floorId),
    conduits: plan.conduits.filter((c) => c.floorId === floorId),
    devices: plan.devices.filter(
      (d): d is PlanDevice & { at: Point } => d.floorId === floorId && d.at != null,
    ),
    racks: plan.racks.filter(
      (r): r is FloorView['racks'][number] => r.floorId === floorId && r.posX != null && r.posY != null,
    ),
    outlets: plan.outlets.filter(
      (o): o is FloorView['outlets'][number] => o.floorId === floorId && o.posX != null && o.posY != null,
    ),
    runs: plan.runs.flatMap((run) => {
      const d = runOnFloor(run, floorId, deviceAt);
      return d.length >= 2 ? [{ run, points: d }] : [];
    }),
    belowWalls: below ? plan.walls.filter((w) => w.floorId === below.id) : [],
  };
}

/** A riser also passes through floors between its bottom and top. */
function spans(plan: FloorPlan, r: FloorPlan['risers'][number], floor: PlanFloor): boolean {
  const lv = (id: string) => plan.floors.find((f) => f.id === id)?.level ?? NaN;
  return lv(r.bottomFloorId) < floor.level && floor.level < lv(r.topFloorId);
}

function runOnFloor(run: PlanRun, floorId: string, devices: Map<string, PlanDevice>): Point[] {
  if (!run.route) return [];
  const segs = run.route.segments;
  const pts: Point[] = [];
  const a = devices.get(run.a.deviceId);
  const b = devices.get(run.b.deviceId);
  segs.forEach((seg, i) => {
    if (seg.floorId !== floorId) return;
    if (i === 0 && a?.at && a.floorId === floorId) pts.push(a.at);
    pts.push(...seg.points);
    if (i === segs.length - 1 && b?.at && b.floorId === floorId) pts.push(b.at);
  });
  return pts;
}

/** Extent of everything on a floor, for "fit to view" and exports. */
export function floorBounds(v: FloorView, image?: { x: number; y: number; w: number; h: number } | null) {
  const pts: Point[] = [];
  for (const w of v.walls) pts.push(w.a, w.b);
  for (const r of v.rooms) if (r.polygon) pts.push(...r.polygon);
  for (const d of v.devices) pts.push(d.at);
  for (const r of v.racks) pts.push([r.posX, r.posY]);
  for (const o of v.outlets) pts.push([o.posX, o.posY]);
  for (const c of v.conduits) pts.push(...c.path);
  for (const p of v.paths) pts.push(...p.points);
  for (const r of v.risers) pts.push([r.x, r.y]);
  for (const r of v.runs) pts.push(...r.points);
  if (image) pts.push([image.x, image.y], [image.x + image.w, image.y + image.h]);
  if (!pts.length) return { x: -1000, y: -1000, w: 12_000, h: 9_000 };
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(Math.max(...xs) - x, 2000), h: Math.max(Math.max(...ys) - y, 2000) };
}

/** The room whose outline contains the point (smallest first, like the server). */
export function roomAt(v: FloorView, p: Point) {
  return (
    v.rooms
      .filter((r) => r.polygon && pointInPolygon(p, r.polygon))
      .sort((a, b) => area(a.polygon!) - area(b.polygon!))[0] ?? null
  );
}
const area = (poly: Point[]) =>
  Math.abs(
    poly.reduce(
      (s, p, i) => s + p[0] * poly[(i + 1) % poly.length]![1] - poly[(i + 1) % poly.length]![0] * p[1],
      0,
    ),
  ) / 2;

// ---------------------------------------------------------------- snapping

/** Grid: 10 cm metric, 6 in imperial. */
export const gridMm = (units: UnitSystem) => (units === 'metric' ? 100 : 152.4);

export function snapTargets(v: FloorView, units: UnitSystem, pxPerMm: number, grid: boolean): SnapTargets {
  const points: Point[] = [];
  const segments: Array<[Point, Point]> = [];
  for (const w of v.walls) {
    points.push(w.a, w.b);
    segments.push([w.a, w.b]);
  }
  for (const r of v.rooms) if (r.polygon) points.push(...r.polygon);
  for (const d of v.devices) points.push(d.at);
  for (const r of v.racks) points.push([r.posX, r.posY]);
  for (const r of v.risers) points.push([r.x, r.y]);
  for (const c of v.conduits) {
    points.push(...c.path);
    for (let i = 1; i < c.path.length; i++) segments.push([c.path[i - 1]!, c.path[i]!]);
  }
  for (const p of v.paths)
    if (p.kind === 'ceiling')
      for (let i = 1; i < p.points.length; i++) segments.push([p.points[i - 1]!, p.points[i]!]);
  return { grid: grid ? gridMm(units) : 0, points, segments, tolerance: 10 / pxPerMm };
}

/** Round to whole millimetres for storage. */
export const mm = (p: Point): Point => [Math.round(p[0]), Math.round(p[1])];
