/**
 * Wi-Fi planning (§6.4, §7.4): pure functions the Floor Planner, the Wi-Fi page and the linter share.
 *
 * - Channels: the 20 MHz channel lists per band and regulatory domain, the frequency span a radio
 *   occupies at a given width (bonded blocks on 5/6 GHz, secondary above/below on 2.4 GHz), and
 *   overlap between two radios.
 * - Signal: a log-distance path-loss model (free-space loss at 1 m, exponent 2.2) plus the loss of
 *   every wall the straight line crosses (by material and band; doors and windows in the wall are
 *   cheaper) and a fixed loss per floor slab. It is an estimate for placement decisions, not a survey.
 * - Coverage: a grid of best signal per floor, per-room coverage against a target, and AP moves to
 *   room centres that would cover the most floor area.
 * - Channel conflicts between APs that can hear each other, and a greedy channel planner.
 * - The `WIFI:` payload for guest QR cards.
 */
import type { OpeningKind, Point, WallMaterial } from './schemas/floorplan.js';
import type { RegDomain, SsidSecurity, WifiBand, WifiSettings } from './schemas/wifi.js';

// ---------------------------------------------------------------- channels

const range = (from: number, to: number, step: number) => {
  const out: number[] = [];
  for (let c = from; c <= to; c += step) out.push(c);
  return out;
};

/** 20 MHz channels each band may use, per regulatory domain (simplified: indoor, standard power). */
export const CHANNELS: Record<RegDomain, Record<WifiBand, number[]>> = {
  us: {
    '2.4': range(1, 11, 1),
    '5': [...range(36, 64, 4), ...range(100, 144, 4), ...range(149, 165, 4)],
    '6': range(1, 233, 4),
  },
  eu: {
    '2.4': range(1, 13, 1),
    '5': [...range(36, 64, 4), ...range(100, 140, 4)],
    '6': range(1, 93, 4),
  },
};

/** 5 GHz channels that need radar detection (DFS): the AP may have to move off them at any time. */
export const isDfs = (band: WifiBand, ch: number) => band === '5' && ch >= 52 && ch <= 144;

/** 6 GHz preferred scanning channels: clients find APs fastest here. */
export const PSC_CHANNELS = range(5, 229, 16);

/** Widths a band supports (2.4 GHz realistically 20, sometimes 40). */
export const BAND_WIDTHS: Record<WifiBand, number[]> = {
  '2.4': [20, 40],
  '5': [20, 40, 80, 160],
  '6': [20, 40, 80, 160, 320],
};

export function centerMhz(band: WifiBand, ch: number): number {
  if (band === '2.4') return ch === 14 ? 2484 : 2407 + 5 * ch;
  if (band === '5') return 5000 + 5 * ch;
  return 5950 + 5 * ch;
}

/** First 20 MHz channel of the bonded block a primary channel belongs to (5/6 GHz). */
export function blockStart(band: WifiBand, ch: number, widthMhz: number): number {
  if (band === '2.4' || widthMhz <= 20) return ch;
  const k = widthMhz / 20; // channels in the block
  const base = band === '6' ? 1 : ch >= 149 ? 149 : 36;
  return base + Math.floor((ch - base) / (4 * k)) * 4 * k;
}

/** The frequency range [lo, hi] in MHz a radio occupies. */
export function channelSpan(band: WifiBand, ch: number, widthMhz: number): [number, number] {
  const c = centerMhz(band, ch);
  if (widthMhz <= 20) return [c - 10, c + 10];
  if (band === '2.4') return ch <= 7 ? [c - 10, c + 30] : [c - 30, c + 10]; // secondary above / below
  const lo = centerMhz(band, blockStart(band, ch, widthMhz)) - 10;
  return [lo, lo + widthMhz];
}

export function overlapMhz(a: [number, number], b: [number, number]): number {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

/** Primary channels usable at a width: the whole block must be allowed (and DFS-free unless allowed). */
export function validPrimaries(
  band: WifiBand,
  widthMhz: number,
  reg: RegDomain,
  allowDfs: boolean,
): number[] {
  const allowed = new Set(CHANNELS[reg][band].filter((c) => allowDfs || !isDfs(band, c)));
  if (band === '2.4') return widthMhz <= 40 ? [...allowed] : [];
  return [...allowed].filter((c) => {
    const start = blockStart(band, c, widthMhz);
    for (let i = 0; i < widthMhz / 20; i++) if (!allowed.has(start + 4 * i)) return false;
    return true;
  });
}

// ---------------------------------------------------------------- signal model

export interface WifiRadio {
  band: WifiBand;
  enabled: boolean;
  /** Null = automatic (the AP picks; ignored by conflict checks, planned by the channel planner). */
  channel: number | null;
  widthMhz: number;
  /** EIRP in dBm; null = the band default. */
  txPowerDbm: number | null;
}

export interface WifiAp {
  id: string;
  name: string;
  floorId: string;
  at: Point;
  /** Antenna height above its floor. */
  heightMm: number;
  radios: WifiRadio[];
}

export interface WifiWall {
  floorId: string;
  a: Point;
  b: Point;
  material: WallMaterial;
  /** Doors, windows and plain openings, as distances along the wall from `a`. */
  openings: Array<{ kind: OpeningKind; fromMm: number; toMm: number }>;
}

export interface WifiFloor {
  id: string;
  level: number;
  elevationMm: number;
}

export interface WifiRoom {
  id: string;
  name: string;
  floorId: string;
  polygon: Point[];
}

/**
 * Learned from a Wi-Fi survey: how much more (or less) each wall material blocks than the table says,
 * as a factor (0.3 = 30% more loss), and a per-band offset for what walls don't explain (the AP's real
 * power and antennas, the phone's radio). Applied wherever the signal is predicted.
 */
export interface WifiCalibration {
  wallFactor: Partial<Record<WallMaterial, number>>;
  offsetDb: Partial<Record<WifiBand, number>>;
  fittedAt: string;
  readings: number;
  rmsBefore: number;
  rmsAfter: number;
}

export interface WifiScene {
  floors: WifiFloor[];
  walls: WifiWall[];
  rooms: WifiRoom[];
  aps: WifiAp[];
  /** Null or missing: the published wall losses as they are. */
  calibration?: WifiCalibration | null;
}

/** Typical EIRP of a home AP per band, in dBm. */
export const DEFAULT_TX_DBM: Record<WifiBand, number> = { '2.4': 20, '5': 23, '6': 23 };

/** Indoor log-distance exponent once walls are counted separately. */
export const PATH_LOSS_EXPONENT = 2.2;

/** Loss of one wall crossing, in dB, at 2.4 / 5 / 6 GHz. Rough published averages. */
export const WALL_LOSS_DB: Record<WallMaterial, [number, number, number]> = {
  drywall: [3, 4, 5],
  wood: [4, 6, 7],
  glass: [2, 4, 5],
  brick: [8, 12, 14],
  exterior: [10, 15, 18],
  concrete: [12, 18, 22],
  metal: [20, 26, 30],
};
/** Crossing a wall through a door, window or open doorway instead. */
export const OPENING_LOSS_DB: Record<OpeningKind, [number, number, number]> = {
  door: [3, 4, 5],
  window: [2, 4, 5],
  opening: [0, 0, 0],
};
/** One floor/ceiling slab (wood joists with a ceiling below). */
export const FLOOR_LOSS_DB: [number, number, number] = [12, 15, 18];

const bandIdx = (band: WifiBand) => (band === '2.4' ? 0 : band === '5' ? 1 : 2);
const BAND_CENTER_MHZ: Record<WifiBand, number> = { '2.4': 2437, '5': 5500, '6': 6475 };

/** Free-space loss over the first metre. */
export const fspl1m = (band: WifiBand) => 20 * Math.log10(BAND_CENTER_MHZ[band]) - 27.55;

/** Where segment p→q crosses segment a→b, as the fraction along a→b; null if they don't cross. */
function crossAt(p: Point, q: Point, a: Point, b: Point): number | null {
  const rx = q[0] - p[0];
  const ry = q[1] - p[1];
  const sx = b[0] - a[0];
  const sy = b[1] - a[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null; // parallel
  const ax = a[0] - p[0];
  const ay = a[1] - p[1];
  const t = (ax * sy - ay * sx) / den; // along p→q
  const u = (ax * ry - ay * rx) / den; // along a→b
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? u : null;
}

/**
 * The table loss of each wall material the straight line p→q crosses on a floor (summed per
 * material), and of the doors, windows and openings it passes through instead.
 */
export function wallCrossings(
  walls: WifiWall[],
  floorId: string,
  p: Point,
  q: Point,
  band: WifiBand,
): { byMaterial: Partial<Record<WallMaterial, number>>; openingsDb: number } {
  const i = bandIdx(band);
  const byMaterial: Partial<Record<WallMaterial, number>> = {};
  let openingsDb = 0;
  for (const w of walls) {
    if (w.floorId !== floorId) continue;
    const u = crossAt(p, q, w.a, w.b);
    if (u === null) continue;
    const along = u * Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
    const gap = w.openings.find((o) => along >= o.fromMm && along <= o.toMm);
    if (gap) openingsDb += OPENING_LOSS_DB[gap.kind][i];
    else byMaterial[w.material] = (byMaterial[w.material] ?? 0) + WALL_LOSS_DB[w.material][i];
  }
  return { byMaterial, openingsDb };
}

/** Loss of every wall on a floor that the straight line p→q crosses, with any survey calibration. */
export function wallLossDb(
  walls: WifiWall[],
  floorId: string,
  p: Point,
  q: Point,
  band: WifiBand,
  calibration?: WifiCalibration | null,
): number {
  const c = wallCrossings(walls, floorId, p, q, band);
  let loss = c.openingsDb;
  for (const [m, db] of Object.entries(c.byMaterial) as Array<[WallMaterial, number]>)
    loss += db * (1 + (calibration?.wallFactor[m] ?? 0));
  return loss;
}

export interface SignalOptions {
  clientHeightMm: number;
}

/**
 * Estimated signal (dBm) from one AP radio at a point on a floor. Between floors the line goes
 * through each slab in between and the walls of the target floor (the AP floor's walls are mostly
 * above or below the line's path through the slab).
 */
export function rssiAt(
  scene: WifiScene,
  ap: WifiAp,
  radio: WifiRadio,
  floorId: string,
  p: Point,
  heightMm: number,
): number {
  const from = scene.floors.find((f) => f.id === ap.floorId);
  const to = scene.floors.find((f) => f.id === floorId);
  if (!from || !to) return -Infinity;
  const dz = to.elevationMm + heightMm - (from.elevationMm + ap.heightMm);
  const d = Math.max(0.5, Math.hypot(p[0] - ap.at[0], p[1] - ap.at[1], dz) / 1000);
  const slabs = Math.abs(to.level - from.level) * FLOOR_LOSS_DB[bandIdx(radio.band)];
  const loss =
    fspl1m(radio.band) +
    10 * PATH_LOSS_EXPONENT * Math.log10(d) +
    slabs +
    wallLossDb(scene.walls, floorId, ap.at, p, radio.band, scene.calibration);
  return (
    (radio.txPowerDbm ?? DEFAULT_TX_DBM[radio.band]) - loss + (scene.calibration?.offsetDb[radio.band] ?? 0)
  );
}

export const radioOn = (ap: WifiAp, band: WifiBand) => ap.radios.find((r) => r.band === band && r.enabled);

// ---------------------------------------------------------------- coverage

export type SignalClass = 'excellent' | 'good' | 'fair' | 'weak' | 'none';
export const SIGNAL_CLASSES: Array<{ cls: SignalClass; min: number; label: string }> = [
  { cls: 'excellent', min: -60, label: '≥ −60 dBm' },
  { cls: 'good', min: -67, label: '−60 to −67' },
  { cls: 'fair', min: -75, label: '−67 to −75' },
  { cls: 'weak', min: -85, label: '−75 to −85' },
  { cls: 'none', min: -Infinity, label: '< −85' },
];
export const signalClass = (dbm: number): SignalClass => SIGNAL_CLASSES.find((c) => dbm >= c.min)!.cls;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The area to simulate on a floor: its walls and room outlines, plus a margin. */
export function floorBounds(scene: WifiScene, floorId: string, marginMm = 1000): Bounds | null {
  const pts: Point[] = [
    ...scene.walls.filter((w) => w.floorId === floorId).flatMap((w) => [w.a, w.b]),
    ...scene.rooms.filter((r) => r.floorId === floorId).flatMap((r) => r.polygon),
  ];
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return {
    minX: Math.min(...xs) - marginMm,
    minY: Math.min(...ys) - marginMm,
    maxX: Math.max(...xs) + marginMm,
    maxY: Math.max(...ys) + marginMm,
  };
}

export interface CoverageGrid {
  floorId: string;
  band: WifiBand;
  x0: number;
  y0: number;
  cellMm: number;
  cols: number;
  rows: number;
  /** Best signal per cell (row-major), -Infinity where no AP reaches. */
  dbm: Float32Array;
  /** Index into `aps` of the strongest AP per cell, -1 for none. */
  best: Int16Array;
  aps: string[];
}

export const cellCenter = (g: CoverageGrid, i: number): Point => [
  g.x0 + ((i % g.cols) + 0.5) * g.cellMm,
  g.y0 + (Math.floor(i / g.cols) + 0.5) * g.cellMm,
];

/** Best signal over a floor for a band, from every AP on the site with that band enabled. */
export function coverageGrid(
  scene: WifiScene,
  floorId: string,
  band: WifiBand,
  opts: SignalOptions & { cellMm?: number; bounds?: Bounds | null },
): CoverageGrid | null {
  const b = opts.bounds ?? floorBounds(scene, floorId);
  if (!b) return null;
  const cellMm = opts.cellMm ?? 250;
  const cols = Math.max(1, Math.ceil((b.maxX - b.minX) / cellMm));
  const rows = Math.max(1, Math.ceil((b.maxY - b.minY) / cellMm));
  const aps = scene.aps.filter((a) => radioOn(a, band));
  const g: CoverageGrid = {
    floorId,
    band,
    x0: b.minX,
    y0: b.minY,
    cellMm,
    cols,
    rows,
    dbm: new Float32Array(cols * rows).fill(-Infinity),
    best: new Int16Array(cols * rows).fill(-1),
    aps: aps.map((a) => a.id),
  };
  aps.forEach((ap, k) => {
    const radio = radioOn(ap, band)!;
    for (let i = 0; i < g.dbm.length; i++) {
      const v = rssiAt(scene, ap, radio, floorId, cellCenter(g, i), opts.clientHeightMm);
      if (v > g.dbm[i]!) {
        g.dbm[i] = v;
        g.best[i] = k;
      }
    }
  });
  return g;
}

/** Ray casting point-in-polygon. */
function inside(p: Point, poly: Point[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export interface RoomCoverage {
  roomId: string;
  name: string;
  floorId: string;
  /** Share of the room at or above the target, 0–1. */
  covered: number;
  medianDbm: number;
  worstDbm: number;
}

/** Coverage per room with an outline on the grid's floor. */
export function roomCoverage(scene: WifiScene, g: CoverageGrid, targetDbm: number): RoomCoverage[] {
  const out: RoomCoverage[] = [];
  for (const r of scene.rooms) {
    if (r.floorId !== g.floorId || r.polygon.length < 3) continue;
    const vals: number[] = [];
    for (let i = 0; i < g.dbm.length; i++) if (inside(cellCenter(g, i), r.polygon)) vals.push(g.dbm[i]!);
    if (!vals.length) continue;
    vals.sort((a, b) => a - b);
    out.push({
      roomId: r.id,
      name: r.name,
      floorId: r.floorId,
      covered: vals.filter((v) => v >= targetDbm).length / vals.length,
      medianDbm: vals[Math.floor(vals.length / 2)]!,
      worstDbm: vals[0]!,
    });
  }
  return out;
}

/** A room counts as a weak spot when less than this share of it reaches the target. */
export const WEAK_ROOM_SHARE = 0.8;

function centroid(poly: Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
}

export interface ApMove {
  apId: string;
  apName: string;
  floorId: string;
  from: Point;
  to: Point;
  toRoom: string;
  /** Floor area (all floors, inside rooms) that reaches the target, before and after, in m². */
  beforeM2: number;
  afterM2: number;
}

/**
 * For each AP with the band, the room centre on its floor that would cover the most room area across
 * all floors (others staying put). Only moves that add at least `minGainM2` are returned, best first.
 */
export function suggestApMoves(
  scene: WifiScene,
  band: WifiBand,
  opts: SignalOptions & { targetDbm: number; cellMm?: number; minGainM2?: number },
): ApMove[] {
  const cellMm = opts.cellMm ?? 600;
  const cellM2 = (cellMm / 1000) ** 2;
  const aps = scene.aps.filter((a) => radioOn(a, band));
  if (!aps.length) return [];
  // Sample points: cell centres inside a room, on every floor.
  const samples: Array<{ floorId: string; p: Point }> = [];
  for (const f of scene.floors) {
    const b = floorBounds(scene, f.id, 0);
    if (!b) continue;
    const rooms = scene.rooms.filter((r) => r.floorId === f.id && r.polygon.length >= 3);
    for (let y = b.minY + cellMm / 2; y < b.maxY; y += cellMm)
      for (let x = b.minX + cellMm / 2; x < b.maxX; x += cellMm)
        if (rooms.some((r) => inside([x, y], r.polygon))) samples.push({ floorId: f.id, p: [x, y] });
  }
  if (!samples.length) return [];
  const field = (ap: WifiAp) =>
    samples.map((s) => rssiAt(scene, ap, radioOn(ap, band)!, s.floorId, s.p, opts.clientHeightMm));
  const fields = aps.map(field);
  const score = (fs: number[][]) => {
    let n = 0;
    for (let i = 0; i < samples.length; i++) {
      let best = -Infinity;
      for (const f of fs) if (f[i]! > best) best = f[i]!;
      if (best >= opts.targetDbm) n++;
    }
    return n;
  };
  const base = score(fields);
  const minGain = Math.max(1, Math.round((opts.minGainM2 ?? 4) / cellM2));
  const moves: ApMove[] = [];
  aps.forEach((ap, k) => {
    let best: { n: number; to: Point; room: string } | null = null;
    for (const r of scene.rooms) {
      if (r.floorId !== ap.floorId || r.polygon.length < 3) continue;
      const to = centroid(r.polygon);
      if (Math.hypot(to[0] - ap.at[0], to[1] - ap.at[1]) < 1000) continue; // already there
      const moved = field({ ...ap, at: to });
      const n = score(fields.map((f, j) => (j === k ? moved : f)));
      if (!best || n > best.n) best = { n, to, room: r.name };
    }
    if (best && best.n - base >= minGain)
      moves.push({
        apId: ap.id,
        apName: ap.name,
        floorId: ap.floorId,
        from: ap.at,
        to: [Math.round(best.to[0]), Math.round(best.to[1])],
        toRoom: best.room,
        beforeM2: Math.round(base * cellM2),
        afterM2: Math.round(best.n * cellM2),
      });
  });
  return moves.sort((a, b) => b.afterM2 - a.afterM2);
}

// ---------------------------------------------------------------- channel conflicts and planning

export interface HearingPair {
  a: string;
  b: string;
  band: WifiBand;
  /** The stronger of the two directions. */
  dbm: number;
}

/** AP pairs that hear each other on a band at or above the CCA threshold (so they share airtime). */
export function hearingPairs(scene: WifiScene, hearDbm: number): HearingPair[] {
  const out: HearingPair[] = [];
  for (let i = 0; i < scene.aps.length; i++)
    for (let j = i + 1; j < scene.aps.length; j++) {
      const a = scene.aps[i]!;
      const b = scene.aps[j]!;
      for (const band of ['2.4', '5', '6'] as const) {
        const ra = radioOn(a, band);
        const rb = radioOn(b, band);
        if (!ra || !rb) continue;
        const dbm = Math.max(
          rssiAt(scene, a, ra, b.floorId, b.at, b.heightMm),
          rssiAt(scene, b, rb, a.floorId, a.at, a.heightMm),
        );
        if (dbm >= hearDbm) out.push({ a: a.id, b: b.id, band, dbm: Math.round(dbm) });
      }
    }
  return out;
}

export interface ChannelConflict extends HearingPair {
  /** co: same channel block (they take turns); partial: overlapping blocks (they corrupt each other). */
  kind: 'co' | 'partial';
  overlapMhz: number;
}

export function channelConflicts(scene: WifiScene, hearDbm: number): ChannelConflict[] {
  const ap = new Map(scene.aps.map((a) => [a.id, a]));
  const out: ChannelConflict[] = [];
  for (const h of hearingPairs(scene, hearDbm)) {
    const ra = radioOn(ap.get(h.a)!, h.band)!;
    const rb = radioOn(ap.get(h.b)!, h.band)!;
    if (ra.channel == null || rb.channel == null) continue;
    const sa = channelSpan(h.band, ra.channel, ra.widthMhz);
    const sb = channelSpan(h.band, rb.channel, rb.widthMhz);
    const o = overlapMhz(sa, sb);
    if (o <= 0) continue;
    // Same primary, or the same block at the same width, is co-channel (the APs take turns);
    // anything else (say a 20 MHz AP on another's secondary channel) is a partial overlap.
    const co = ra.channel === rb.channel || (ra.widthMhz === rb.widthMhz && sa[0] === sb[0]);
    out.push({ ...h, kind: co ? 'co' : 'partial', overlapMhz: o });
  }
  return out;
}

export interface ChannelChange {
  deviceId: string;
  apName: string;
  band: WifiBand;
  from: number | null;
  to: number;
  fromWidth: number;
  widthMhz: number;
}

/** Channels the planner tries on a band at a width: one primary per non-overlapping block. */
export function candidateChannels(
  band: WifiBand,
  widthMhz: number,
  reg: RegDomain,
  allowDfs: boolean,
): number[] {
  if (band === '2.4') return (reg === 'eu' ? [1, 5, 9, 13] : [1, 6, 11]).filter((c) => c <= 13);
  const valid = validPrimaries(band, widthMhz, reg, allowDfs);
  const seen = new Set<number>();
  const out: number[] = [];
  // 6 GHz: prefer a PSC channel inside each block, so clients find the AP quickly.
  const ordered = band === '6' ? [...valid.filter((c) => PSC_CHANNELS.includes(c)), ...valid] : valid;
  for (const c of ordered) {
    const s = blockStart(band, c, widthMhz);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(c);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Greedy channel plan for one band: APs with the most neighbours pick first, each taking the candidate
 * with the least overlap (weighted by how loudly they hear each other) with neighbours already placed;
 * ties keep the current channel. 2.4 GHz is planned at 20 MHz. On 5/6 GHz, if the APs' widths leave
 * overlaps that can't be planned away, narrower widths are tried for the whole band and the widest
 * width that leaves none (else the least overlap) wins. Returns only the radios that change.
 */
export function planChannels(
  scene: WifiScene,
  band: WifiBand,
  settings: Pick<WifiSettings, 'regDomain' | 'allowDfs' | 'hearDbm'>,
): ChannelChange[] {
  const aps = scene.aps.filter((a) => radioOn(a, band));
  if (!aps.length) return [];
  const pairs = hearingPairs(scene, settings.hearDbm).filter((p) => p.band === band);
  const neighbours = new Map<string, Array<{ id: string; dbm: number }>>();
  for (const p of pairs) {
    neighbours.set(p.a, [...(neighbours.get(p.a) ?? []), { id: p.b, dbm: p.dbm }]);
    neighbours.set(p.b, [...(neighbours.get(p.b) ?? []), { id: p.a, dbm: p.dbm }]);
  }
  const order = [...aps].sort(
    (x, y) =>
      (neighbours.get(y.id)?.length ?? 0) - (neighbours.get(x.id)?.length ?? 0) ||
      x.name.localeCompare(y.name),
  );

  /** One greedy pass with every radio at most `cap` MHz wide. */
  const pass = (cap: number) => {
    const placed = new Map<string, [number, number]>();
    const picks = new Map<string, { ch: number; width: number }>();
    let total = 0;
    for (const ap of order) {
      const r = radioOn(ap, band)!;
      // An AP no one hears keeps its full width.
      const own = band === '2.4' ? 20 : r.widthMhz;
      let width = neighbours.has(ap.id) ? Math.min(own, cap) : own;
      let cands = candidateChannels(band, width, settings.regDomain, settings.allowDfs);
      while (!cands.length && width > 20) {
        width /= 2;
        cands = candidateChannels(band, width, settings.regDomain, settings.allowDfs);
      }
      let best = { ch: cands[0] ?? r.channel ?? 1, cost: Infinity };
      for (const ch of cands) {
        const span = channelSpan(band, ch, width);
        let cost = 0;
        for (const n of neighbours.get(ap.id) ?? []) {
          const s = placed.get(n.id);
          if (s) cost += overlapMhz(span, s) * (n.dbm - settings.hearDbm + 1);
        }
        const keep = r.channel === ch && r.widthMhz === width;
        if (cost < best.cost || (cost === best.cost && keep)) best = { ch, cost };
      }
      placed.set(ap.id, channelSpan(band, best.ch, width));
      picks.set(ap.id, { ch: best.ch, width });
      total += best.cost === Infinity ? 0 : best.cost;
    }
    return { picks, total };
  };

  const widest = Math.max(...aps.map((a) => (band === '2.4' ? 20 : radioOn(a, band)!.widthMhz)));
  let chosen = pass(widest);
  for (let cap = widest / 2; chosen.total > 0 && cap >= 20; cap /= 2) {
    const next = pass(cap);
    if (next.total < chosen.total) chosen = next;
  }

  const changes: ChannelChange[] = [];
  for (const ap of aps) {
    const r = radioOn(ap, band)!;
    const p = chosen.picks.get(ap.id)!;
    if (p.ch !== r.channel || p.width !== r.widthMhz)
      changes.push({
        deviceId: ap.id,
        apName: ap.name,
        band,
        from: r.channel,
        to: p.ch,
        fromWidth: r.widthMhz,
        widthMhz: p.width,
      });
  }
  return changes.sort((a, b) => a.apName.localeCompare(b.apName));
}

// ---------------------------------------------------------------- guest QR card

const qrEscape = (s: string) => s.replace(/([\\;,:"])/g, '\\$1');

/**
 * The `WIFI:` string phones read from a QR code. Enterprise networks can't be joined this way
 * (null). The passphrase comes from the person printing the card and is never stored.
 */
export function wifiQrPayload(o: {
  ssid: string;
  security: SsidSecurity;
  passphrase?: string;
  hidden?: boolean;
}): string | null {
  if (o.security === 'wpa2_enterprise' || o.security === 'wpa3_enterprise') return null;
  const open = o.security === 'open' || o.security === 'owe';
  const parts = [`T:${open ? 'nopass' : 'WPA'}`, `S:${qrEscape(o.ssid)}`];
  if (!open) parts.push(`P:${qrEscape(o.passphrase ?? '')}`);
  if (o.hidden) parts.push('H:true');
  return `WIFI:${parts.join(';')};;`;
}

// ---------------------------------------------------------------- API views

export interface SsidView {
  id: string;
  siteId: string;
  name: string;
  bands: WifiBand[];
  security: SsidSecurity;
  vlanId: string | null;
  vlan: { vid: number; name: string } | null;
  clientIsolation: boolean;
  hidden: boolean;
  apIds: string[];
  notes: string | null;
  /** APs that broadcast it but whose uplink doesn't carry its VLAN. */
  vlanMissingOn: string[];
}

export interface ApView {
  id: string;
  name: string;
  status: string;
  model: string | null;
  bands: WifiBand[];
  radios: Array<WifiRadio & { id: string | null }>;
  /** Null when it isn't on the floor plan (no simulation for it). */
  floorId: string | null;
  roomName: string | null;
  ssidIds: string[];
}

export interface WifiView {
  settings: WifiSettings;
  ssids: SsidView[];
  aps: ApView[];
  conflicts: ChannelConflict[];
  /** Everything the heatmap needs, built once on the server. */
  scene: WifiScene;
  /** Survey readings, drawn on the floor plan next to the prediction. */
  readings: Array<{
    id: string;
    floorId: string;
    at: Point;
    band: WifiBand;
    dbm: number;
    apId: string | null;
  }>;
}
