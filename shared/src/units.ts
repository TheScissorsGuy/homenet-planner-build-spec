/**
 * Unit handling. Everything is STORED in metric base units (mm, g, W) and converted only
 * for display/input, so the imperial/metric toggle is purely presentational and never
 * causes rounding drift in stored data.
 */
export type UnitSystem = 'metric' | 'imperial';

const MM_PER_INCH = 25.4;
const MM_PER_FOOT = 304.8;
const G_PER_LB = 453.59237;

export type LengthScale = 'short' | 'long'; // short: cm/in (rack depth), long: m/ft (cable runs)

/** Convert a stored millimetre value into the display unit's number. */
export function mmToDisplay(mm: number, system: UnitSystem, scale: LengthScale = 'long'): number {
  if (system === 'metric') return scale === 'long' ? mm / 1000 : mm / 10;
  return scale === 'long' ? mm / MM_PER_FOOT : mm / MM_PER_INCH;
}

/** Convert a user-entered display value back into stored millimetres (rounded to whole mm). */
export function displayToMm(value: number, system: UnitSystem, scale: LengthScale = 'long'): number {
  if (system === 'metric') return Math.round(scale === 'long' ? value * 1000 : value * 10);
  return Math.round(scale === 'long' ? value * MM_PER_FOOT : value * MM_PER_INCH);
}

export function lengthUnitLabel(system: UnitSystem, scale: LengthScale = 'long'): string {
  if (system === 'metric') return scale === 'long' ? 'm' : 'cm';
  return scale === 'long' ? 'ft' : 'in';
}

export function formatLength(
  mm: number | null | undefined,
  system: UnitSystem,
  scale: LengthScale = 'long',
  digits = 1,
): string {
  if (mm == null) return '—';
  return `${round(mmToDisplay(mm, system, scale), digits)} ${lengthUnitLabel(system, scale)}`;
}

export function gramsToDisplay(g: number, system: UnitSystem): number {
  return system === 'metric' ? g / 1000 : g / G_PER_LB;
}

export function displayToGrams(value: number, system: UnitSystem): number {
  return Math.round(system === 'metric' ? value * 1000 : value * G_PER_LB);
}

export function formatWeight(g: number | null | undefined, system: UnitSystem, digits = 1): string {
  if (g == null) return '—';
  return `${round(gramsToDisplay(g, system), digits)} ${system === 'metric' ? 'kg' : 'lb'}`;
}

/** Watts → BTU/hr, used for rack heat totals. */
export const wattsToBtuHr = (w: number): number => w * 3.412142;

export function round(n: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function formatMoney(cents: number | null | undefined, currency = 'USD'): string {
  if (cents == null) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
}
