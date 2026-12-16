/**
 * Lifecycle and spares (§8.5, §8.6): age, warranty and end-of-life status, planned replacement and
 * low-stock spares. Dates are ISO calendar dates (YYYY-MM-DD) compared as whole days in UTC, so a
 * result doesn't depend on the server's time zone.
 */

const DAY_MS = 86_400_000;

const dayNumber = (iso: string): number => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Math.floor(Date.UTC(y!, (m ?? 1) - 1, d ?? 1) / DAY_MS);
};

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: string, to: string): number => dayNumber(to) - dayNumber(from);

export const todayIso = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

export const addDays = (iso: string, days: number): string =>
  new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);

/** Whole months from purchase to today; null without a purchase date. */
export function ageMonths(purchaseDate: string | null | undefined, today: string): number | null {
  if (!purchaseDate) return null;
  const [py, pm, pd] = purchaseDate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  let months = (ty! - py!) * 12 + (tm! - pm!);
  if (td! < pd!) months -= 1;
  return Math.max(0, months);
}

export const formatAge = (months: number | null): string => {
  if (months == null) return '—';
  if (months < 12) return `${months} mo`;
  const y = Math.floor(months / 12);
  const m = months % 12;
  return m ? `${y} y ${m} mo` : `${y} y`;
};

/** none: no date; ok: well ahead; soon: within the reminder window; past: the date has gone by. */
export type DateState = 'none' | 'ok' | 'soon' | 'past';

export function dateState(date: string | null | undefined, today: string, reminderDays: number): DateState {
  if (!date) return 'none';
  const left = daysBetween(today, date);
  if (left < 0) return 'past';
  return left <= reminderDays ? 'soon' : 'ok';
}

export interface LifecycleInput {
  purchaseDate?: string | null;
  warrantyUntil?: string | null;
  eolDate?: string | null;
  replaceOn?: string | null;
}

export type LifecycleKind = 'warranty' | 'eol' | 'replace';

export interface LifecycleReminder {
  kind: LifecycleKind;
  date: string;
  state: 'soon' | 'past';
  /** Days until (positive) or since (negative). */
  days: number;
  message: string;
}

export interface LifecycleStatus {
  ageMonths: number | null;
  warranty: DateState;
  eol: DateState;
  replace: DateState;
  reminders: LifecycleReminder[];
}

const when = (days: number) =>
  days === 0
    ? 'today'
    : days > 0
      ? `in ${days} day${days === 1 ? '' : 's'}`
      : `${-days} day${days === -1 ? '' : 's'} ago`;

/**
 * Reminders: a warranty ending soon (once it has ended there's nothing left to act on, so a past
 * warranty is a state but not a reminder), end of vendor support soon or past, and a planned
 * replacement coming up or overdue.
 */
export function lifecycleStatus(d: LifecycleInput, today: string, reminderDays: number): LifecycleStatus {
  const warranty = dateState(d.warrantyUntil, today, reminderDays);
  const eol = dateState(d.eolDate, today, reminderDays);
  const replace = dateState(d.replaceOn, today, reminderDays);
  const reminders: LifecycleReminder[] = [];
  const push = (kind: LifecycleKind, date: string, state: DateState, text: (w: string) => string) => {
    if (state !== 'soon' && state !== 'past') return;
    const days = daysBetween(today, date);
    reminders.push({ kind, date, state, days, message: text(when(days)) });
  };
  if (warranty === 'soon') push('warranty', d.warrantyUntil!, warranty, (w) => `Warranty ends ${w}`);
  push('eol', d.eolDate ?? '', eol, (w) =>
    eol === 'past' ? `Out of vendor support since ${d.eolDate} (${w})` : `Vendor support ends ${w}`,
  );
  push('replace', d.replaceOn ?? '', replace, (w) =>
    replace === 'past' ? `Planned replacement is overdue (${w})` : `Planned replacement ${w}`,
  );
  return { ageMonths: ageMonths(d.purchaseDate, today), warranty, eol, replace, reminders };
}

// ------------------------------------------------------------------------------- spares

export type SpareState = 'out' | 'low' | 'ok';

/** out: none left but some are wanted; low: fewer than the minimum; ok otherwise. */
export function spareState(qty: number, minQty: number): SpareState {
  if (minQty > 0 && qty <= 0) return 'out';
  return qty < minQty ? 'low' : 'ok';
}
