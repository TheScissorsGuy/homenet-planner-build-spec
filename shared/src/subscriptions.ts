/**
 * Subscriptions & renewals: what the household pays for every month (streaming, cloud storage,
 * camera plans, domains, phone plans, plus the internet connections from the backup internet
 * planner), what that comes to a month and a year, what's charged in the next 30 days, and the
 * reminders worth raising: a free trial about to start charging, a yearly renewal coming up, a
 * domain that lapses unless renewed. Also points out plans that look unneeded (two cloud-storage
 * plans, a camera plan for a camera that's been retired).
 * Pure: the server gathers the input from the plan.
 */
import { z } from 'zod';
import { zIsoDate } from './schemas/common.js';
import { addDays, daysBetween } from './lifecycle.js';

export const SUBSCRIPTION_CATEGORIES = [
  'streaming',
  'music',
  'gaming',
  'cloud_storage',
  'backup',
  'vpn',
  'security',
  'smart_home',
  'software',
  'domain',
  'hosting',
  'mobile',
  'other',
] as const;
export type SubscriptionCategory = (typeof SUBSCRIPTION_CATEGORIES)[number];
export const SUBSCRIPTION_CATEGORY_LABELS: Record<SubscriptionCategory | 'internet', string> = {
  streaming: 'Streaming',
  music: 'Music',
  gaming: 'Gaming',
  cloud_storage: 'Cloud storage',
  backup: 'Backup',
  vpn: 'VPN',
  security: 'Cameras & alarm',
  smart_home: 'Smart home',
  software: 'Software',
  domain: 'Domain',
  hosting: 'Hosting',
  mobile: 'Phone plan',
  other: 'Other',
  internet: 'Internet',
};

export const BILLING_CYCLES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];
export const BILLING_CYCLE_LABELS: Record<BillingCycle, string> = {
  weekly: 'a week',
  monthly: 'a month',
  quarterly: 'a quarter',
  yearly: 'a year',
};

/** active: paying; trial: free until renewsOn; paused: on hold; cancelled: kept for the record. */
export const SUBSCRIPTION_STATUSES = ['active', 'trial', 'paused', 'cancelled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

const zRef = z.string().min(1).max(64).nullable();
export const zSubscriptionFields = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(SUBSCRIPTION_CATEGORIES),
  status: z.enum(SUBSCRIPTION_STATUSES),
  /** Who it's with (phone, account), if that's a contact. */
  contactId: zRef,
  /** The device it's for: a camera's cloud plan, a NAS licence. */
  deviceId: zRef,
  costCents: z.number().int().min(0).max(100_000_000).nullable(),
  cycle: z.enum(BILLING_CYCLES),
  /** Next renewal or charge; for a trial, the day it ends. */
  renewsOn: zIsoDate.nullable(),
  autoRenew: z.boolean(),
  remindDays: z.number().int().min(0).max(365),
  /** A name for how it's paid ("Joint Visa"), never a card or account number. */
  paidWith: z
    .string()
    .trim()
    .max(80)
    .refine((v) => !/\d{6,}/.test(v.replace(/[\s-]/g, '')), 'Use a name, not a card or account number')
    .nullable(),
  manageUrl: z.string().trim().url().max(500).nullable(),
  notes: z.string().max(4000).nullable(),
});
export const zSubscriptionCreate = zSubscriptionFields.extend({ siteId: z.string().min(1).max(64) }).partial({
  status: true,
  contactId: true,
  deviceId: true,
  costCents: true,
  cycle: true,
  renewsOn: true,
  autoRenew: true,
  remindDays: true,
  paidWith: true,
  manageUrl: true,
  notes: true,
});
export const zSubscriptionUpdate = zSubscriptionFields.partial();
export type SubscriptionFields = z.infer<typeof zSubscriptionFields>;

export const SUBSCRIPTION_DEFAULTS: Omit<SubscriptionFields, 'name' | 'category'> = {
  status: 'active',
  contactId: null,
  deviceId: null,
  costCents: null,
  cycle: 'monthly',
  renewsOn: null,
  autoRenew: true,
  remindDays: 7,
  paidWith: null,
  manageUrl: null,
  notes: null,
};

/** Categories where two plans at once usually means one is forgotten. */
export const DUPLICATE_WATCH: ReadonlySet<SubscriptionCategory> = new Set([
  'cloud_storage',
  'backup',
  'vpn',
  'music',
]);

// ------------------------------------------------------------------------------- dates & money

/** The monthly equivalent of a charge (a year's price ÷ 12; a week's × 52 ÷ 12), rounded to cents. */
export function monthlyCents(costCents: number | null, cycle: BillingCycle): number | null {
  if (costCents == null) return null;
  const perMonth = {
    weekly: (52 / 12) * costCents,
    monthly: costCents,
    quarterly: costCents / 3,
    yearly: costCents / 12,
  };
  return Math.round(perMonth[cycle]);
}

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/**
 * Months later, on the anchor day where the month has one: billing on the 31st goes to the 28th or
 * 29th in February and back to the 31st in March.
 */
export function addMonths(iso: string, months: number, anchorDay = Number(iso.slice(8, 10))): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + months;
  const year = y + Math.floor(m / 12);
  const month = ((m % 12) + 12) % 12;
  const day = Math.min(anchorDay, daysInMonth(year, month));
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The charge after `iso`, one cycle on, keeping the billing day. */
export function nextCycle(iso: string, cycle: BillingCycle, anchorDay?: number): string {
  if (cycle === 'weekly') return addDays(iso, 7);
  return addMonths(iso, { monthly: 1, quarterly: 3, yearly: 12 }[cycle], anchorDay);
}

/**
 * The first renewal on or after today. An auto-renewing plan whose stored date has passed has
 * renewed since: roll it on by whole cycles from that date, keeping its billing day.
 */
export function rollForward(renewsOn: string, cycle: BillingCycle, today: string): string {
  const anchor = Number(renewsOn.slice(8, 10));
  let d = renewsOn;
  for (let i = 0; d < today && i < 2000; i++) d = nextCycle(d, cycle, anchor);
  return d;
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const inDays = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const per = (cycle: BillingCycle) =>
  ({ weekly: '/wk', monthly: '/mo', quarterly: '/qtr', yearly: '/yr' })[cycle];

// ------------------------------------------------------------------------------- one subscription

export interface SubscriptionInput extends SubscriptionFields {
  id: string;
}

export type RenewalState = 'none' | 'ok' | 'soon' | 'past';

export interface SubscriptionTiming {
  /** The next renewal, charge, trial end or expiry; null without a date. */
  nextDate: string | null;
  /** True when the stored date had passed and the next one was worked out from it. */
  rolled: boolean;
  daysLeft: number | null;
  state: RenewalState;
  /** Worth raising: a trial ending, a long-cycle renewal, an expiry; null otherwise. */
  reminder: string | null;
}

/**
 * When it next renews and whether that's worth a reminder. Monthly and weekly charges that renew by
 * themselves don't remind (that would be every few weeks for every plan); they show in the next
 * 30 days' charges instead. Reminders go for:
 *  - a free trial ending (it starts charging unless cancelled), or ended without a decision;
 *  - a quarterly or yearly renewal coming up (a big charge, the time to cancel or shop around);
 *  - anything that won't renew by itself coming up, or already lapsed (a domain).
 */
export function subscriptionTiming(sub: SubscriptionInput, today: string): SubscriptionTiming {
  const none: SubscriptionTiming = {
    nextDate: null,
    rolled: false,
    daysLeft: null,
    state: 'none',
    reminder: null,
  };
  if (!sub.renewsOn || sub.status === 'paused') return none;
  const price = sub.costCents != null ? `${money(sub.costCents)}${per(sub.cycle)}` : null;

  if (sub.status === 'cancelled') {
    const left = daysBetween(today, sub.renewsOn);
    return left < 0
      ? none
      : { nextDate: sub.renewsOn, rolled: false, daysLeft: left, state: 'ok', reminder: null };
  }

  if (sub.status === 'trial') {
    const left = daysBetween(today, sub.renewsOn);
    if (left < 0)
      return {
        nextDate: sub.renewsOn,
        rolled: false,
        daysLeft: left,
        state: 'past',
        reminder: `${sub.name}: the free trial ended on ${sub.renewsOn}${
          sub.autoRenew ? ' and it’s probably charging now' : ''
        }. Mark it active or cancelled.`,
      };
    const soon = left <= sub.remindDays;
    return {
      nextDate: sub.renewsOn,
      rolled: false,
      daysLeft: left,
      state: soon ? 'soon' : 'ok',
      reminder: soon
        ? sub.autoRenew
          ? `${sub.name}: the free trial ends ${inDays(left)}; cancel by then or it starts charging${price ? ` ${price}` : ''}.`
          : `${sub.name}: the free trial ends ${inDays(left)}.`
        : null,
    };
  }

  // Active.
  const next = sub.autoRenew ? rollForward(sub.renewsOn, sub.cycle, today) : sub.renewsOn;
  const left = daysBetween(today, next);
  if (left < 0)
    return {
      nextDate: next,
      rolled: false,
      daysLeft: left,
      state: 'past',
      reminder: `${sub.name} expired on ${next}: renew it, or mark it cancelled if that was the plan.`,
    };
  const soon = left <= sub.remindDays;
  const remind = soon && (!sub.autoRenew || sub.cycle === 'quarterly' || sub.cycle === 'yearly');
  return {
    nextDate: next,
    rolled: next !== sub.renewsOn,
    daysLeft: left,
    state: soon ? 'soon' : 'ok',
    reminder: remind
      ? sub.autoRenew
        ? `${sub.name} renews ${inDays(left)}${sub.costCents != null ? ` for ${money(sub.costCents)}` : ''}.`
        : `${sub.name} expires ${inDays(left)} unless it’s renewed.`
      : null,
  };
}

// ------------------------------------------------------------------------------- the household

/** An internet connection with a cost, from the backup internet planner. */
export interface InternetBill {
  id: string;
  name: string;
  monthlyCostCents: number;
  /** The ISP contact's contract renewal date, if any. */
  renewsOn: string | null;
  contactName: string | null;
}

export interface SubscriptionsInput {
  subscriptions: SubscriptionInput[];
  internet: InternetBill[];
  devices: Map<string, { name: string; status: string }>;
  contacts: Map<string, string>;
  today: string;
}

export interface SubscriptionRow extends SubscriptionTiming {
  id: string;
  source: 'subscription' | 'internet';
  name: string;
  category: SubscriptionCategory | 'internet';
  status: SubscriptionStatus;
  costCents: number | null;
  cycle: BillingCycle;
  monthlyCents: number | null;
  autoRenew: boolean;
  contactName: string | null;
  device: { id: string; name: string; status: string } | null;
  paidWith: string | null;
  manageUrl: string | null;
  notes: string | null;
}

export interface UpcomingCharge {
  date: string;
  id: string;
  name: string;
  kind: 'charge' | 'trial_ends' | 'expires';
  cents: number | null;
}

export type SubscriptionCheckCode = 'device_retired' | 'duplicate' | 'no_cost' | 'no_date';

export interface SubscriptionCheck {
  code: SubscriptionCheckCode;
  ids: string[];
  message: string;
}

export interface SubscriptionsPlan {
  rows: SubscriptionRow[];
  totals: {
    /** Active subscriptions and internet connections, as a monthly figure. */
    monthlyCents: number;
    yearlyCents: number;
    /** What the trials would add a month if kept. */
    trialMonthlyCents: number;
    /** Charges due in the next 30 days. */
    next30Cents: number;
    activeCount: number;
  };
  byCategory: Array<{ category: SubscriptionCategory | 'internet'; monthlyCents: number; count: number }>;
  /** Charges, trial ends and expiries in the next 30 days, soonest first. */
  upcoming: UpcomingCharge[];
  /** Things worth checking: plans that look unneeded, missing costs or dates. */
  checks: SubscriptionCheck[];
  reminders: Array<{ id: string; message: string; date: string }>;
}

export const UPCOMING_DAYS = 30;

const ORDER: Record<SubscriptionStatus, number> = { active: 0, trial: 1, paused: 2, cancelled: 3 };

export function planSubscriptions(input: SubscriptionsInput): SubscriptionsPlan {
  const { today } = input;
  const horizon = addDays(today, UPCOMING_DAYS);

  const rows: SubscriptionRow[] = [
    ...input.subscriptions.map((s): SubscriptionRow => {
      const dev = s.deviceId ? input.devices.get(s.deviceId) : undefined;
      return {
        ...subscriptionTiming(s, today),
        id: s.id,
        source: 'subscription',
        name: s.name,
        category: s.category,
        status: s.status,
        costCents: s.costCents,
        cycle: s.cycle,
        monthlyCents: monthlyCents(s.costCents, s.cycle),
        autoRenew: s.autoRenew,
        contactName: s.contactId ? (input.contacts.get(s.contactId) ?? null) : null,
        device: dev && s.deviceId ? { id: s.deviceId, ...dev } : null,
        paidWith: s.paidWith,
        manageUrl: s.manageUrl,
        notes: s.notes,
      };
    }),
    // Contract renewals for the ISP already remind from Docs › Contacts, so no reminder here.
    ...input.internet.map((b): SubscriptionRow => {
      const left = b.renewsOn ? daysBetween(today, b.renewsOn) : null;
      return {
        nextDate: b.renewsOn,
        rolled: false,
        daysLeft: left,
        state: left == null ? 'none' : left < 0 ? 'past' : 'ok',
        reminder: null,
        id: b.id,
        source: 'internet',
        name: b.name,
        category: 'internet',
        status: 'active',
        costCents: b.monthlyCostCents,
        cycle: 'monthly',
        monthlyCents: b.monthlyCostCents,
        autoRenew: true,
        contactName: b.contactName,
        device: null,
        paidWith: null,
        manageUrl: null,
        notes: null,
      };
    }),
  ].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.monthlyCents ?? 0) - (a.monthlyCents ?? 0));

  const active = rows.filter((r) => r.status === 'active');
  const monthly = active.reduce((t, r) => t + (r.monthlyCents ?? 0), 0);
  const trialMonthly = rows
    .filter((r) => r.status === 'trial')
    .reduce((t, r) => t + (r.monthlyCents ?? 0), 0);

  const cats = new Map<SubscriptionRow['category'], { monthlyCents: number; count: number }>();
  for (const r of active) {
    const c = cats.get(r.category) ?? { monthlyCents: 0, count: 0 };
    c.monthlyCents += r.monthlyCents ?? 0;
    c.count += 1;
    cats.set(r.category, c);
  }
  const byCategory = [...cats]
    .map(([category, c]) => ({ category, ...c }))
    .sort((a, b) => b.monthlyCents - a.monthlyCents);

  // The next 30 days: every charge of each auto-renewing plan (a weekly one charges several times),
  // trial ends and expiries. Internet bills have no billing day on record, so they aren't listed.
  const upcoming: UpcomingCharge[] = [];
  for (const s of input.subscriptions) {
    const t = rows.find((r) => r.id === s.id)!;
    if (!t.nextDate || t.nextDate < today || t.nextDate > horizon) continue;
    if (s.status === 'trial') {
      upcoming.push({
        date: t.nextDate,
        id: s.id,
        name: s.name,
        kind: 'trial_ends',
        cents: s.autoRenew ? s.costCents : null,
      });
    } else if (s.status === 'active' && !s.autoRenew) {
      upcoming.push({ date: t.nextDate, id: s.id, name: s.name, kind: 'expires', cents: null });
    } else if (s.status === 'active') {
      const anchor = Number(s.renewsOn!.slice(8, 10));
      for (let d = t.nextDate; d <= horizon; d = nextCycle(d, s.cycle, anchor))
        upcoming.push({ date: d, id: s.id, name: s.name, kind: 'charge', cents: s.costCents });
    }
  }
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const next30 = upcoming.reduce((t, u) => t + (u.kind !== 'expires' ? (u.cents ?? 0) : 0), 0);

  const checks: SubscriptionCheck[] = [];
  for (const r of rows) {
    if (r.source !== 'subscription' || (r.status !== 'active' && r.status !== 'trial')) continue;
    if (r.device && (r.device.status === 'retired' || r.device.status === 'spare'))
      checks.push({
        code: 'device_retired',
        ids: [r.id],
        message: `${r.name} is for ${r.device.name}, which is ${r.device.status === 'retired' ? 'retired' : 'a spare'}: cancel it?`,
      });
    if (r.costCents == null)
      checks.push({
        code: 'no_cost',
        ids: [r.id],
        message: `${r.name} has no cost, so it isn’t in the totals.`,
      });
    if (
      !r.nextDate &&
      r.status === 'active' &&
      (r.cycle === 'yearly' || r.cycle === 'quarterly' || !r.autoRenew)
    )
      checks.push({
        code: 'no_date',
        ids: [r.id],
        message: `${r.name} has no renewal date, so there’s no reminder before it ${r.autoRenew ? 'renews' : 'lapses'}.`,
      });
  }
  for (const cat of DUPLICATE_WATCH) {
    const same = active.filter((r) => r.category === cat);
    if (same.length > 1)
      checks.push({
        code: 'duplicate',
        ids: same.map((r) => r.id),
        message: `${same.length} ${SUBSCRIPTION_CATEGORY_LABELS[cat].toLowerCase()} plans (${same
          .map((r) => r.name)
          .join(', ')}): check you need them all.`,
      });
  }

  return {
    rows,
    totals: {
      monthlyCents: monthly,
      yearlyCents: monthly * 12,
      trialMonthlyCents: trialMonthly,
      next30Cents: next30,
      activeCount: active.length,
    },
    byCategory,
    upcoming,
    checks,
    reminders: rows
      .filter((r) => r.reminder && r.nextDate)
      .map((r) => ({ id: r.id, message: r.reminder!, date: r.nextDate! })),
  };
}
