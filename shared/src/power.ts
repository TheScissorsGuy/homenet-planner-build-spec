/**
 * Power math (§8.4): what each outlet ends up feeding, UPS load and estimated runtime, and energy
 * cost. Pure functions; the server builds the inputs from the outlets table and devices.
 *
 * Model: an outlet belongs to a source (a wall, a UPS device or a PDU device) and feeds at most one
 * device. A device that is itself a PDU (or a UPS plugged into a wall) passes its own outlets' load
 * upstream, so a UPS's load is everything reachable from its battery outlets.
 */
import { upsRuntimeMin } from './compat.js';

/** Average hours in a month (8760 / 12). */
export const HOURS_PER_MONTH = 730;

export interface PowerFeed {
  outletId: string;
  sourceType: 'wall' | 'ups' | 'pdu';
  /** The UPS or PDU device the outlet is on; null for wall outlets. */
  sourceDeviceId: string | null;
  deviceId: string | null;
  /** UPS outlets only: false for surge-only outlets that don't run on battery. */
  battery: boolean;
}

export interface DeviceDraw {
  idleW: number;
  maxW: number;
}

const ZERO: DeviceDraw = { idleW: 0, maxW: 0 };
const add = (a: DeviceDraw, b: DeviceDraw): DeviceDraw => ({
  idleW: a.idleW + b.idleW,
  maxW: a.maxW + b.maxW,
});

/**
 * Total draw of a device plus everything plugged into its outlets (recursively). A UPS passes on
 * only its battery outlets' load when `batteryOnly` is set, which is what runtime depends on.
 */
export function downstreamLoad(
  deviceId: string,
  feeds: PowerFeed[],
  own: (deviceId: string) => DeviceDraw,
  opts: { batteryOnly?: boolean; includeSelf?: boolean } = {},
  seen: Set<string> = new Set(),
): DeviceDraw {
  if (seen.has(deviceId)) return ZERO;
  seen.add(deviceId);
  let total = opts.includeSelf === false ? ZERO : own(deviceId);
  for (const f of feeds) {
    if (f.sourceDeviceId !== deviceId || !f.deviceId) continue;
    if (opts.batteryOnly && f.sourceType === 'ups' && !f.battery) continue;
    total = add(total, downstreamLoad(f.deviceId, feeds, own, { batteryOnly: opts.batteryOnly }, seen));
  }
  return total;
}

/**
 * Which UPS (if any) keeps a device running on battery: walk up through its feed. A device on a
 * PDU that's on a UPS battery outlet is protected; one on a surge-only outlet is not.
 */
export function protectingUps(deviceId: string, feeds: PowerFeed[]): string | null {
  const seen = new Set<string>();
  let current: string | null = deviceId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const feed: PowerFeed | undefined = feeds.find((f) => f.deviceId === current);
    if (!feed?.sourceDeviceId) return null;
    if (feed.sourceType === 'ups') return feed.battery ? feed.sourceDeviceId : null;
    current = feed.sourceDeviceId;
  }
  return null;
}

export interface UpsCapacity {
  watts: number | null;
  va: number | null;
  batteryWh: number | null;
  runtimeTargetMin: number | null;
}

export interface UpsReport {
  loadIdleW: number;
  loadMaxW: number;
  /** Peak load as a share of the UPS's watt rating, 0–100+ (null when the rating is unknown). */
  loadPct: number | null;
  overloaded: boolean;
  runtimeIdleMin: number | null;
  runtimeMaxMin: number | null;
  belowTarget: boolean;
}

/**
 * Runtime is an estimate: usable battery energy (see upsRuntimeMin) over the load. Real batteries
 * lose capacity with age and at high load; live NUT readings replace this later.
 */
export function upsReport(cap: UpsCapacity, load: DeviceDraw): UpsReport {
  const round1 = (x: number) => Math.round(x * 10) / 10;
  const runtime = (w: number) =>
    cap.batteryWh ? Math.round(upsRuntimeMin(cap.batteryWh, Math.max(w, 1))) : null;
  const runtimeIdleMin = runtime(load.idleW);
  return {
    loadIdleW: round1(load.idleW),
    loadMaxW: round1(load.maxW),
    loadPct: cap.watts ? Math.round((load.maxW / cap.watts) * 100) : null,
    overloaded: cap.watts != null && load.maxW > cap.watts,
    runtimeIdleMin,
    runtimeMaxMin: runtime(load.maxW),
    belowTarget:
      cap.runtimeTargetMin != null && runtimeIdleMin != null && runtimeIdleMin < cap.runtimeTargetMin,
  };
}

// ------------------------------------------------------------------------------- energy

export interface TouSettings {
  enabled: boolean;
  peakPricePerKwh: number;
  /** Peak window, local hours [start, end); wraps past midnight when end < start. */
  peakStartHour: number;
  peakEndHour: number;
}

export const peakHours = (t: Pick<TouSettings, 'peakStartHour' | 'peakEndHour'>): number =>
  (((t.peakEndHour - t.peakStartHour) % 24) + 24) % 24;

/**
 * Network gear runs flat out all day, so a time-of-use tariff reduces to a time-weighted average
 * price: peak hours at the peak price, the rest at the base price.
 */
export function blendedPricePerKwh(basePricePerKwh: number, tou?: TouSettings | null): number {
  if (!tou?.enabled) return basePricePerKwh;
  const peak = peakHours(tou);
  return (peak * tou.peakPricePerKwh + (24 - peak) * basePricePerKwh) / 24;
}

export const monthlyKwh = (watts: number): number => (watts * HOURS_PER_MONTH) / 1000;

/** Monthly cost in cents of a constant draw. */
export const monthlyCostCents = (watts: number, pricePerKwh: number): number =>
  Math.round(monthlyKwh(watts) * pricePerKwh * 100);

/** Typical draw used for energy: idle if known, else max, else zero. */
export const typicalW = (d: { powerIdleW?: number | null; powerMaxW?: number | null }): number =>
  d.powerIdleW ?? d.powerMaxW ?? 0;
