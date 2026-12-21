/**
 * Wi-Fi survey: real signal readings taken around the house (a CSV from a phone app such as WiFiman,
 * or readings typed in per room), compared with the prediction, and a fit that adjusts the wall
 * losses so later predictions get closer to what was measured.
 *
 * The fit is a small ridge regression. For each reading, the residual (measured − predicted with the
 * table losses) is explained by how much more or less each wall material blocks than the table says
 * (a factor per material, scaling the table loss the line to the AP crosses) plus an offset per band
 * for what walls don't explain (the AP's real power and antennas, the phone's radio). The ridge term
 * keeps materials with few readings near the table, and the result is clamped to believable values.
 */
import { z } from 'zod';
import { parseCsv } from './importers.js';
import { polygonCentroid } from './floorplan.js';
import { normalizeMac } from './security.js';
import { WALL_MATERIALS, type Point, type WallMaterial } from './schemas/floorplan.js';
import { WIFI_BANDS, type WifiBand } from './schemas/wifi.js';
import { radioOn, rssiAt, wallCrossings, type WifiCalibration, type WifiScene } from './wifi.js';

export const READING_SOURCES = ['csv', 'manual'] as const;

export const zWifiReadingCreate = z.object({
  siteId: z.string().min(1),
  floorId: z.string().min(1),
  roomId: z.string().min(1).nullish(),
  /** Where it was taken, in plan mm; the room's middle when only the room is known. */
  x: z.number().finite(),
  y: z.number().finite(),
  band: z.enum(WIFI_BANDS),
  dbm: z.number().min(-110).max(-10),
  /** The AP heard, when known; otherwise the strongest one predicted there. */
  apId: z.string().min(1).nullish(),
  ssid: z.string().trim().max(64).nullish(),
  bssid: z.string().trim().max(32).nullish(),
  label: z.string().trim().max(80).nullish(),
  takenAt: z.string().max(40).nullish(),
  source: z.enum(READING_SOURCES).default('manual'),
});
export type WifiReadingCreate = z.infer<typeof zWifiReadingCreate>;

export const zSurveyImport = z.object({
  siteId: z.string().min(1),
  label: z.string().trim().min(1).max(80),
  readings: z
    .array(zWifiReadingCreate.omit({ siteId: true, label: true }))
    .min(1)
    .max(5000),
});

export interface WifiReading {
  id: string;
  floorId: string;
  roomId: string | null;
  at: Point;
  band: WifiBand;
  dbm: number;
  apId: string | null;
  label: string | null;
}

export interface WifiReadingView extends WifiReading {
  roomName: string | null;
  apName: string | null;
  ssid: string | null;
  takenAt: string | null;
  source: string;
  /** Predicted at that spot, from the AP heard (or the strongest), with the applied calibration. */
  predicted: number | null;
}

export interface SurveyView {
  readings: WifiReadingView[];
  labels: string[];
  /** Applied to every prediction (heatmap, channel checks) until reset. */
  calibration: WifiCalibration | null;
  /** What fitting the current readings would give; applied only when someone says so. */
  fit: CalibrationFit;
}

// ============================================================================== prediction

/** The AP a reading is compared with: the one named, else the strongest predicted on that band. */
function readingAp(scene: WifiScene, r: WifiReading, heightMm: number) {
  const aps = scene.aps.filter((a) => radioOn(a, r.band));
  const named = r.apId ? aps.find((a) => a.id === r.apId) : undefined;
  if (named) return named;
  let best: (typeof aps)[number] | undefined;
  let bestDbm = -Infinity;
  for (const a of aps) {
    const v = rssiAt(scene, a, radioOn(a, r.band)!, r.floorId, r.at, heightMm);
    if (v > bestDbm) {
      bestDbm = v;
      best = a;
    }
  }
  return best;
}

export interface ReadingCheck {
  id: string;
  apId: string | null;
  measured: number;
  /** Predicted with the scene's calibration (if any); null when no AP has the band. */
  predicted: number | null;
}

/** Measured against predicted for each reading, with the scene as it is (calibrated or not). */
export function checkReadings(scene: WifiScene, readings: WifiReading[], heightMm: number): ReadingCheck[] {
  return readings.map((r) => {
    const ap = readingAp(scene, r, heightMm);
    return {
      id: r.id,
      apId: ap?.id ?? null,
      measured: r.dbm,
      predicted: ap ? round1(rssiAt(scene, ap, radioOn(ap, r.band)!, r.floorId, r.at, heightMm)) : null,
    };
  });
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const rms = (xs: number[]) => (xs.length ? Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length) : 0);

// ============================================================================== fit

export interface CalibrationFit {
  /** Null when there's too little to fit; `reason` says why. */
  calibration: WifiCalibration | null;
  reason: string | null;
  /** Table loss crossed, summed over readings, per material: how much evidence each factor has. */
  evidenceDb: Partial<Record<WallMaterial, number>>;
  /** Per reading: predicted with the table, and with the fit. */
  rows: Array<{ id: string; measured: number; before: number; after: number | null }>;
}

export const MIN_READINGS = 3;
/** Clamp limits: a wall can't block less than a fifth of its table value, or over 2.5 times it. */
export const WALL_FACTOR_RANGE: [number, number] = [-0.8, 1.5];
export const OFFSET_RANGE_DB: [number, number] = [-15, 15];
/** Ridge weights: a factor of 0.2 costs about 1 dB², an offset of 1 dB costs 0.5 dB². */
const RIDGE_FACTOR = 25;
const RIDGE_OFFSET = 0.5;
/** A material needs this much table loss crossed across all readings before it's fitted. */
const MIN_EVIDENCE_DB = 10;

/** Solve A·x = b (small, dense) by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-12) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

const clamp = (x: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, x));

/**
 * Fit wall-loss factors and per-band offsets to the readings. Predictions start from the table
 * losses (any calibration already in the scene is ignored), so fitting again doesn't compound.
 */
export function fitCalibration(
  sceneIn: WifiScene,
  readings: WifiReading[],
  heightMm: number,
  now: string = new Date().toISOString(),
): CalibrationFit {
  const scene: WifiScene = { ...sceneIn, calibration: null };
  type Obs = { r: WifiReading; before: number; x: Partial<Record<WallMaterial, number>> };
  const obs: Obs[] = [];
  for (const r of readings) {
    const ap = readingAp(scene, r, heightMm);
    if (!ap) continue;
    const radio = radioOn(ap, r.band)!;
    const before = rssiAt(scene, ap, radio, r.floorId, r.at, heightMm);
    // Walls are counted on the reading's floor, as the prediction does.
    obs.push({ r, before, x: wallCrossings(scene.walls, r.floorId, ap.at, r.at, r.band).byMaterial });
  }
  const evidenceDb: Partial<Record<WallMaterial, number>> = {};
  for (const o of obs)
    for (const [m, db] of Object.entries(o.x) as Array<[WallMaterial, number]>)
      evidenceDb[m] = round1((evidenceDb[m] ?? 0) + db);
  const empty = (reason: string): CalibrationFit => ({
    calibration: null,
    reason,
    evidenceDb,
    rows: obs.map((o) => ({ id: o.r.id, measured: o.r.dbm, before: round1(o.before), after: null })),
  });
  if (obs.length < MIN_READINGS)
    return empty(`Needs at least ${MIN_READINGS} readings an AP on the plan can reach (has ${obs.length})`);

  const materials = WALL_MATERIALS.filter((m) => (evidenceDb[m] ?? 0) >= MIN_EVIDENCE_DB);
  const bands = WIFI_BANDS.filter((b) => obs.some((o) => o.r.band === b));
  // Unknowns: one factor per material, one offset per band. measured − before ≈ −Σ x_m·k_m + c_band.
  const n = materials.length + bands.length;
  const AtA = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const Atb = new Array<number>(n).fill(0);
  for (const o of obs) {
    const row = [...materials.map((m) => -(o.x[m] ?? 0)), ...bands.map((b) => (o.r.band === b ? 1 : 0))];
    const e = o.r.dbm - o.before;
    for (let i = 0; i < n; i++) {
      Atb[i]! += row[i]! * e;
      for (let j = 0; j < n; j++) AtA[i]![j]! += row[i]! * row[j]!;
    }
  }
  materials.forEach((_, i) => (AtA[i]![i]! += RIDGE_FACTOR));
  bands.forEach((_, i) => (AtA[materials.length + i]![materials.length + i]! += RIDGE_OFFSET));
  const theta = solve(AtA, Atb);
  if (!theta) return empty('The readings don’t pin anything down (try readings in more places)');

  const wallFactor: Partial<Record<WallMaterial, number>> = {};
  materials.forEach((m, i) => (wallFactor[m] = Math.round(clamp(theta[i]!, WALL_FACTOR_RANGE) * 100) / 100));
  const offsetDb: Partial<Record<WifiBand, number>> = {};
  bands.forEach((b, i) => (offsetDb[b] = round1(clamp(theta[materials.length + i]!, OFFSET_RANGE_DB))));

  const draft: WifiCalibration = {
    wallFactor,
    offsetDb,
    fittedAt: now,
    readings: obs.length,
    rmsBefore: 0,
    rmsAfter: 0,
  };
  const fitted = { ...scene, calibration: draft };
  const rows = obs.map((o) => {
    const ap = readingAp(fitted, o.r, heightMm)!;
    const after = rssiAt(fitted, ap, radioOn(ap, o.r.band)!, o.r.floorId, o.r.at, heightMm);
    return { id: o.r.id, measured: o.r.dbm, before: round1(o.before), after: round1(after) };
  });
  draft.rmsBefore = round1(rms(rows.map((x) => x.measured - x.before)));
  draft.rmsAfter = round1(rms(rows.map((x) => x.measured - x.after!)));
  return { calibration: draft, reason: null, evidenceDb, rows };
}

// ============================================================================== CSV import

export interface SurveyContext {
  floors: Array<{ id: string; name: string; level: number }>;
  rooms: Array<{ id: string; name: string; floorId: string; polygon: Point[] | null }>;
  aps: Array<{ id: string; name: string; macs: string[] }>;
}

export interface ParsedReading {
  line: number;
  floorId: string | null;
  roomId: string | null;
  x: number | null;
  y: number | null;
  band: WifiBand | null;
  dbm: number | null;
  apId: string | null;
  ssid: string | null;
  bssid: string | null;
  takenAt: string | null;
  /** Why the row can't be imported as it is; empty when it can. */
  problems: string[];
}

export interface ParsedSurvey {
  /** Which CSV column each field was read from (null = not found). */
  columns: Record<
    | 'signal'
    | 'room'
    | 'x'
    | 'y'
    | 'floor'
    | 'band'
    | 'frequency'
    | 'channel'
    | 'ssid'
    | 'bssid'
    | 'ap'
    | 'time',
    string | null
  >;
  rows: ParsedReading[];
  /** "m", "ft" or "mm": how x/y were read. */
  units: 'm' | 'ft' | 'mm' | null;
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Header names phone survey apps use, compared without case, spaces or punctuation. */
const ALIASES: Record<keyof ParsedSurvey['columns'], string[]> = {
  signal: [
    'signal',
    'signaldbm',
    'rssi',
    'rssidbm',
    'dbm',
    'signalstrength',
    'signalstrengthdbm',
    'level',
    'strength',
  ],
  room: ['room', 'location', 'place', 'spot', 'point', 'pointname', 'locationname', 'area', 'name'],
  x: ['x', 'xm', 'xft', 'xmm', 'posx', 'positionx'],
  y: ['y', 'ym', 'yft', 'ymm', 'posy', 'positiony'],
  floor: ['floor', 'level', 'storey', 'story'],
  band: ['band', 'wifiband'],
  frequency: ['frequency', 'freq', 'frequencymhz', 'freqmhz', 'frequencyghz'],
  channel: ['channel', 'ch', 'primarychannel'],
  ssid: ['ssid', 'network', 'networkname', 'wifiname'],
  bssid: ['bssid', 'mac', 'apmac', 'bssidmac', 'macaddress'],
  ap: ['ap', 'apname', 'accesspoint', 'device', 'devicename'],
  time: ['time', 'timestamp', 'date', 'datetime', 'measuredat', 'takenat'],
};

function bandOf(freq: string, channel: string, band: string): WifiBand | null {
  const b = band.trim().toLowerCase().replace(/ghz$/, '').trim();
  if (b === '2.4' || b === '2' || b === '2.4g') return '2.4';
  if (b === '5' || b === '5g') return '5';
  if (b === '6' || b === '6g' || b === '6e') return '6';
  const f = parseFloat(freq.replace(',', '.'));
  if (Number.isFinite(f) && f > 0) {
    const mhz = f < 100 ? f * 1000 : f;
    if (mhz >= 2400 && mhz < 2500) return '2.4';
    if (mhz >= 5150 && mhz < 5925) return '5';
    if (mhz >= 5925 && mhz < 7125) return '6';
  }
  const c = parseInt(channel, 10);
  if (Number.isFinite(c)) {
    if (c >= 1 && c <= 14) return '2.4';
    if (c >= 32 && c <= 177) return '5';
  }
  return null;
}

/** Same AP: the exact MAC, or the same first five octets (APs number their BSSIDs off the base MAC). */
function apByBssid(ctx: SurveyContext, bssid: string): string | null {
  const mac = normalizeMac(bssid);
  if (!mac) return null;
  const exact = ctx.aps.find((a) => a.macs.some((m) => normalizeMac(m) === mac));
  if (exact) return exact.id;
  const stem = mac.slice(0, 14);
  const near = ctx.aps.filter((a) => a.macs.some((m) => normalizeMac(m)?.slice(0, 14) === stem));
  return near.length === 1 ? near[0]!.id : null;
}

/**
 * Read a survey CSV. Columns are found by their header names (WiFiman and similar apps name them
 * differently, and versions change), and each row is placed by its x/y or by its room name, matched
 * against the plan. Nothing is saved: the result is shown first.
 */
export function parseSurveyCsv(
  text: string,
  ctx: SurveyContext,
  defaultFloorId: string | null,
): ParsedSurvey {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((h) => h.trim());
  const keys = header.map(key);
  const find = (aliases: string[]) => {
    for (const a of aliases) {
      const i = keys.indexOf(a);
      if (i >= 0) return i;
    }
    return -1;
  };
  const idx = Object.fromEntries(
    (Object.keys(ALIASES) as Array<keyof ParsedSurvey['columns']>).map((k) => [k, find(ALIASES[k])]),
  ) as Record<keyof ParsedSurvey['columns'], number>;
  // A bare "name" column is the room only if nothing better names the place.
  const columns = Object.fromEntries(
    Object.entries(idx).map(([k, i]) => [k, i >= 0 ? header[i]! : null]),
  ) as ParsedSurvey['columns'];

  const xHeader = idx.x >= 0 ? keys[idx.x]! : '';
  const body = table.slice(1);
  const xs =
    idx.x >= 0
      ? body.map((r) => Math.abs(parseFloat((r[idx.x] ?? '').replace(',', '.')))).filter(Number.isFinite)
      : [];
  // Units: from the header (x_m, x_ft, x_mm), else by size: plans are metres across, not kilometres.
  const units: ParsedSurvey['units'] =
    idx.x < 0
      ? null
      : xHeader.endsWith('mm')
        ? 'mm'
        : xHeader.endsWith('ft')
          ? 'ft'
          : xHeader.endsWith('m')
            ? 'm'
            : xs.length && Math.max(...xs) > 300
              ? 'mm'
              : 'm';
  const toMm = (v: string) => {
    const n = parseFloat(v.replace(',', '.'));
    if (!Number.isFinite(n)) return null;
    return Math.round(units === 'mm' ? n : units === 'ft' ? n * 304.8 : n * 1000);
  };
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  const roomByName = new Map(ctx.rooms.map((r) => [key(r.name), r]));
  const floorByName = new Map(
    ctx.floors.flatMap((f) => [[key(f.name), f] as const, [String(f.level), f] as const]),
  );
  const apByName = new Map(ctx.aps.map((a) => [key(a.name), a.id]));

  const rows = body.map((r, n): ParsedReading => {
    const problems: string[] = [];
    const sig = parseFloat(cell(r, idx.signal).replace(',', '.').replace(/dbm$/i, ''));
    // Some apps export signal as a positive number or a percentage; only dBm is accepted.
    const dbm = Number.isFinite(sig)
      ? sig > 0 && sig <= 110 && !/%/.test(cell(r, idx.signal))
        ? -sig
        : sig
      : null;
    if (dbm === null) problems.push('No signal in dBm');
    else if (dbm < -110 || dbm > -10) problems.push(`${dbm} dBm is out of range`);

    const roomName = cell(r, idx.room);
    const room = roomName ? roomByName.get(key(roomName)) : undefined;
    const floorCell = cell(r, idx.floor);
    const floor = floorCell ? floorByName.get(key(floorCell)) : undefined;
    if (floorCell && !floor) problems.push(`No floor called “${floorCell}”`);
    let x = idx.x >= 0 ? toMm(cell(r, idx.x)) : null;
    let y = idx.y >= 0 ? toMm(cell(r, idx.y)) : null;
    if ((x === null || y === null) && room?.polygon?.length) {
      const [cx, cy] = polygonCentroid(room.polygon);
      x = Math.round(cx);
      y = Math.round(cy);
    }
    if (x === null || y === null)
      problems.push(roomName && !room ? `No room called “${roomName}”` : 'No position or room');
    const floorId = floor?.id ?? room?.floorId ?? defaultFloorId;
    if (!floorId) problems.push('No floor');

    const band = bandOf(cell(r, idx.frequency), cell(r, idx.channel), cell(r, idx.band));
    if (!band) problems.push('No band, frequency or channel');
    const bssid = cell(r, idx.bssid) || null;
    const apName = cell(r, idx.ap);
    const apId =
      (bssid ? apByBssid(ctx, bssid) : null) ?? (apName ? (apByName.get(key(apName)) ?? null) : null);
    return {
      line: n + 2,
      floorId: floorId ?? null,
      roomId: room?.id ?? null,
      x,
      y,
      band,
      dbm,
      apId,
      ssid: cell(r, idx.ssid) || null,
      bssid,
      takenAt: cell(r, idx.time) || null,
      problems,
    };
  });
  return { columns, rows, units };
}
