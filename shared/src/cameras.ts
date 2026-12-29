/**
 * Camera and recorder planner: what each camera sees on the floor plan (its field of view cut off
 * by walls, seen through doors and windows), which parts of each room no camera sees, how much
 * storage and bandwidth the recordings need on each recorder, and whether each camera is on the
 * camera VLAN and fed by a PoE port. Pure: the server gathers the input from the plan.
 */
import { z } from 'zod';
import { pointInPolygon } from './floorplan.js';
import type { Point } from './schemas/floorplan.js';

// ---------- settings ----------

export const CAMERA_CODECS = ['h264', 'h265'] as const;
export const RECORD_MODES = ['continuous', 'motion'] as const;
export type CameraCodec = (typeof CAMERA_CODECS)[number];
export type RecordMode = (typeof RECORD_MODES)[number];

export const zCameraViewFields = z.object({
  headingDeg: z
    .number()
    .min(-360)
    .max(720)
    .transform((h) => ((h % 360) + 360) % 360),
  fovDeg: z.number().min(10).max(360),
  rangeMm: z.number().int().min(1000).max(100_000),
  resolutionMp: z.number().min(0.3).max(33),
  codec: z.enum(CAMERA_CODECS),
  fps: z.number().int().min(1).max(60),
  bitrateKbps: z.number().int().min(64).max(100_000).nullable(),
  recordMode: z.enum(RECORD_MODES),
  motionPct: z.number().int().min(1).max(100),
  retentionDays: z.number().int().min(1).max(365),
  recorderDeviceId: z.string().min(1).max(64).nullable(),
});
export const zCameraViewPut = zCameraViewFields.partial();
export type CameraView = z.infer<typeof zCameraViewFields>;

export const DEFAULT_CAMERA_VIEW: CameraView = {
  headingDeg: 0,
  fovDeg: 100,
  rangeMm: 12_000,
  resolutionMp: 4,
  codec: 'h265',
  fps: 15,
  bitrateKbps: null,
  recordMode: 'continuous',
  motionPct: 20,
  retentionDays: 30,
  recorderDeviceId: null,
};

// ---------- storage ----------

/**
 * Typical main-stream bitrate: about 1 Mbps per megapixel at 15 fps in H.265, H.264 about 1.7×
 * that, and frame rate counting a little less than linearly (fewer changes between close frames).
 */
export function estimateBitrateKbps(mp: number, codec: CameraCodec, fps: number): number {
  return Math.round(mp * 1000 * Math.pow(fps / 15, 0.8) * (codec === 'h264' ? 1.7 : 1));
}

export const bitrateOf = (v: CameraView): number =>
  v.bitrateKbps ?? estimateBitrateKbps(v.resolutionMp, v.codec, v.fps);

export const hoursPerDay = (v: CameraView): number =>
  v.recordMode === 'motion' ? (24 * v.motionPct) / 100 : 24;

/** Storage for the retention window, in GB (10⁹ bytes, as drives are sold). */
export function storageGb(bitrateKbps: number, hours: number, days: number): number {
  return (bitrateKbps * 1000 * 3600 * hours * days) / 8 / 1e9;
}

export const DRIVE_TB = 8;

// ---------- sight lines ----------

export type Segment = [Point, Point];

export interface WallInput {
  a: Point;
  b: Point;
  /** Doors, windows and openings along the wall: the camera sees through them. */
  gaps: Array<{ offsetMm: number; widthMm: number }>;
}

/** The parts of each wall that block the view, with doors and windows cut out. */
export function blockingSegments(walls: WallInput[]): Segment[] {
  const out: Segment[] = [];
  for (const w of walls) {
    const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
    if (len < 1) continue;
    const at = (d: number): Point => [
      w.a[0] + ((w.b[0] - w.a[0]) * d) / len,
      w.a[1] + ((w.b[1] - w.a[1]) * d) / len,
    ];
    const gaps = w.gaps
      .map((g) => [Math.max(0, g.offsetMm), Math.min(len, g.offsetMm + g.widthMm)] as const)
      .filter(([s, e]) => e > s)
      .sort((x, y) => x[0] - y[0]);
    let from = 0;
    for (const [s, e] of gaps) {
      if (s > from) out.push([at(from), at(s)]);
      from = Math.max(from, e);
    }
    if (from < len) out.push([at(from), at(len)]);
  }
  return out;
}

/** Distance along a ray (unit direction) to a segment, or null if it misses. */
function rayHit(o: Point, d: Point, s: Segment): number | null {
  const ex = s[1][0] - s[0][0];
  const ey = s[1][1] - s[0][1];
  const den = d[0] * ey - d[1] * ex;
  if (Math.abs(den) < 1e-9) return null;
  const wx = s[0][0] - o[0];
  const wy = s[0][1] - o[1];
  const t = (wx * ey - wy * ex) / den;
  const u = (wx * d[1] - wy * d[0]) / den;
  return t >= 0 && u >= 0 && u <= 1 ? t : null;
}

/** A camera on a wall isn't blocked by that wall: ignore hits closer than this. */
export const MOUNT_CLEARANCE_MM = 150;

/** Compass heading (0 = up the plan, clockwise) to a unit vector in plan coordinates (y down). */
export const headingVector = (deg: number): Point => {
  const r = (deg * Math.PI) / 180;
  return [Math.sin(r), -Math.cos(r)];
};

/**
 * What a camera sees: a fan of rays across its field of view, each stopped by the first wall it
 * meets. Returns the polygon (camera first, then the arc).
 */
export function visibilityPolygon(
  origin: Point,
  v: Pick<CameraView, 'headingDeg' | 'fovDeg' | 'rangeMm'>,
  blocks: Segment[],
  stepDeg = 1,
): Point[] {
  const steps = Math.max(2, Math.ceil(v.fovDeg / stepDeg));
  const pts: Point[] = v.fovDeg >= 360 ? [] : [origin];
  for (let i = 0; i <= steps; i++) {
    if (v.fovDeg >= 360 && i === steps) break;
    const dir = headingVector(v.headingDeg - v.fovDeg / 2 + (v.fovDeg * i) / steps);
    let reach = v.rangeMm;
    for (const s of blocks) {
      const t = rayHit(origin, dir, s);
      if (t != null && t > MOUNT_CLEARANCE_MM && t < reach) reach = t;
    }
    pts.push([Math.round(origin[0] + dir[0] * reach), Math.round(origin[1] + dir[1] * reach)]);
  }
  return pts;
}

// ---------- coverage ----------

export interface CameraCoverageRoom {
  id: string;
  name: string;
  kind: string;
  polygon: Point[];
}

export interface CameraRoomCoverage {
  roomId: string;
  name: string;
  kind: string;
  /** Share of the room's floor some camera sees, 0–100. */
  pct: number;
  cameras: number;
}

export const COVERAGE_CELL_MM = 500;

/**
 * Sample each room on a grid and check which samples some camera sees. Blind spots are the unseen
 * samples in rooms that are partly watched, or outdoors (where people come and go).
 */
export function coverage(
  rooms: CameraCoverageRoom[],
  views: Array<{ polygon: Point[] }>,
  cellMm = COVERAGE_CELL_MM,
): { rooms: CameraRoomCoverage[]; blind: Point[] } {
  const out: CameraRoomCoverage[] = [];
  const blind: Point[] = [];
  for (const r of rooms) {
    if (r.polygon.length < 3) continue;
    const xs = r.polygon.map((p) => p[0]);
    const ys = r.polygon.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    let cells = 0;
    let seen = 0;
    const unseen: Point[] = [];
    const watching = new Set<number>();
    for (let x = x0 + cellMm / 2; x < x1; x += cellMm)
      for (let y = y0 + cellMm / 2; y < y1; y += cellMm) {
        const p: Point = [x, y];
        if (!pointInPolygon(p, r.polygon)) continue;
        cells++;
        let hit = false;
        views.forEach((v, i) => {
          if (v.polygon.length >= 3 && pointInPolygon(p, v.polygon)) {
            hit = true;
            watching.add(i);
          }
        });
        if (hit) seen++;
        else unseen.push(p);
      }
    if (!cells) continue;
    const pct = Math.round((seen / cells) * 100);
    out.push({ roomId: r.id, name: r.name, kind: r.kind, pct, cameras: watching.size });
    if ((pct > 0 && pct < 100) || (r.kind === 'outdoor' && pct < 100)) blind.push(...unseen);
  }
  return { rooms: out, blind };
}

// ---------- the plan ----------

export interface CameraInput {
  id: string;
  name: string;
  status: string;
  model: string | null;
  floorId: string | null;
  roomName: string | null;
  pos: Point | null;
  view: CameraView | null;
  /** Resolution from the catalog, used until a view is saved. */
  defaultMp?: number | null;
  vlan: { vid: number; name: string; role: string | null; internet: string } | null;
  poeDrawW: number | null;
  /** The switch port it plugs into, if cabled. */
  feed: { device: string; port: string; poe: boolean } | null;
}

export interface RecorderInput {
  id: string;
  name: string;
  type: string;
  /** From the catalog, when known. */
  channels: number | null;
  bays: number | null;
}

export type CameraWarningCode =
  | 'no_view'
  | 'not_placed'
  | 'no_recorder'
  | 'not_camera_vlan'
  | 'vlan_internet'
  | 'no_poe_port'
  | 'not_cabled';

export interface CameraRow {
  id: string;
  name: string;
  model: string | null;
  roomName: string | null;
  floorId: string | null;
  pos: Point | null;
  view: CameraView;
  hasView: boolean;
  bitrateKbps: number;
  estimated: boolean;
  storageGb: number;
  recorderId: string | null;
  vlan: CameraInput['vlan'];
  poeDrawW: number | null;
  feed: CameraInput['feed'];
  polygon: Point[];
  warnings: Array<{ code: CameraWarningCode; message: string }>;
}

export interface RecorderRow {
  id: string;
  name: string;
  type: string;
  cameras: number;
  ingestMbps: number;
  storageGb: number;
  drives: number;
  channels: number | null;
  bays: number | null;
  warnings: string[];
}

export interface CameraPlan {
  cameras: CameraRow[];
  recorders: RecorderRow[];
  unassigned: { cameras: number; storageGb: number };
  floors: Array<{ floorId: string; rooms: CameraRoomCoverage[]; blind: Point[] }>;
  totals: { cameras: number; ingestMbps: number; storageGb: number; poeW: number };
}

export interface CameraPlanInput {
  cameras: CameraInput[];
  recorders: RecorderInput[];
  floors: Array<{ id: string; rooms: CameraCoverageRoom[]; walls: WallInput[] }>;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function planCameras(input: CameraPlanInput): CameraPlan {
  const blocksByFloor = new Map(input.floors.map((f) => [f.id, blockingSegments(f.walls)]));
  const recorderIds = new Set(input.recorders.map((r) => r.id));

  const cameras: CameraRow[] = input.cameras
    .filter((c) => c.status === 'active' || c.status === 'planned')
    .map((c) => {
      const view = c.view ?? {
        ...DEFAULT_CAMERA_VIEW,
        resolutionMp: c.defaultMp ?? DEFAULT_CAMERA_VIEW.resolutionMp,
      };
      const bitrate = bitrateOf(view);
      const gb = storageGb(bitrate, hoursPerDay(view), view.retentionDays);
      const blocks = c.floorId ? blocksByFloor.get(c.floorId) : undefined;
      const polygon = c.pos && blocks ? visibilityPolygon(c.pos, view, blocks) : [];
      const recorderId =
        view.recorderDeviceId && recorderIds.has(view.recorderDeviceId) ? view.recorderDeviceId : null;
      const w: CameraRow['warnings'] = [];
      if (!c.view)
        w.push({ code: 'no_view', message: 'Aim not set yet: showing a default view facing up the plan.' });
      if (!c.pos || !c.floorId)
        w.push({ code: 'not_placed', message: 'Not placed on a floor plan, so its view can’t be drawn.' });
      if (!recorderId)
        w.push({ code: 'no_recorder', message: 'Nothing records it: pick an NVR, NAS or server.' });
      if (c.vlan && c.vlan.role !== 'cameras')
        w.push({
          code: 'not_camera_vlan',
          message: `On VLAN ${c.vlan.vid} ${c.vlan.name}; cameras belong on their own VLAN, away from laptops and phones.`,
        });
      if (c.vlan && c.vlan.internet === 'allow')
        w.push({
          code: 'vlan_internet',
          message: `VLAN ${c.vlan.vid} lets it reach the internet; block it unless the camera needs its cloud app.`,
        });
      if (!c.feed) w.push({ code: 'not_cabled', message: 'Not cabled to a switch port yet.' });
      else if (!c.feed.poe)
        w.push({
          code: 'no_poe_port',
          message: `${c.feed.device} ${c.feed.port} doesn’t supply PoE: it needs a PoE port or an injector.`,
        });
      return {
        id: c.id,
        name: c.name,
        model: c.model,
        roomName: c.roomName,
        floorId: c.floorId,
        pos: c.pos,
        view,
        hasView: !!c.view,
        bitrateKbps: bitrate,
        estimated: view.bitrateKbps == null,
        storageGb: r1(gb),
        recorderId,
        vlan: c.vlan,
        poeDrawW: c.poeDrawW,
        feed: c.feed,
        polygon,
        warnings: w,
      };
    });

  const recorders: RecorderRow[] = input.recorders
    .map((r) => {
      const mine = cameras.filter((c) => c.recorderId === r.id);
      const gb = mine.reduce((s, c) => s + c.storageGb, 0);
      const drives = gb > 0 ? Math.ceil(gb / (DRIVE_TB * 1000)) : 0;
      const warnings: string[] = [];
      if (r.channels != null && mine.length > r.channels)
        warnings.push(`${mine.length} cameras on a ${r.channels}-channel recorder.`);
      if (r.bays != null && drives > r.bays)
        warnings.push(
          `Needs ${drives} × ${DRIVE_TB} TB drives but has ${r.bays} bay${r.bays === 1 ? '' : 's'}: keep fewer days or lower the bitrate.`,
        );
      return {
        id: r.id,
        name: r.name,
        type: r.type,
        cameras: mine.length,
        ingestMbps: r1(mine.reduce((s, c) => s + c.bitrateKbps, 0) / 1000),
        storageGb: r1(gb),
        drives,
        channels: r.channels,
        bays: r.bays,
        warnings,
      };
    })
    // Recorders in use first; idle candidates after, so the page can offer them.
    .sort((a, b) => b.cameras - a.cameras || a.name.localeCompare(b.name));

  const floors = input.floors.map((f) => {
    const views = cameras.filter((c) => c.floorId === f.id).map((c) => ({ polygon: c.polygon }));
    return { floorId: f.id, ...coverage(f.rooms, views) };
  });

  const loose = cameras.filter((c) => !c.recorderId);
  return {
    cameras,
    recorders,
    unassigned: { cameras: loose.length, storageGb: r1(loose.reduce((s, c) => s + c.storageGb, 0)) },
    floors,
    totals: {
      cameras: cameras.length,
      ingestMbps: r1(cameras.reduce((s, c) => s + c.bitrateKbps, 0) / 1000),
      storageGb: r1(cameras.reduce((s, c) => s + c.storageGb, 0)),
      poeW: r1(cameras.reduce((s, c) => s + (c.poeDrawW ?? 0), 0)),
    },
  };
}
