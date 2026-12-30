/**
 * Deals: two ways to spend less.
 *
 *  - Price watch: shop pages for catalog items, checked now and then when the owner turns price
 *    checks on (off by default; the only calls to the internet the server makes by itself). The
 *    price comes from the schema.org data shops put in their pages for search engines (JSON-LD,
 *    microdata or Open Graph product tags); a changed price joins the item's price history.
 *  - Bill check: offers typed in by hand (a carrier's deal, the ISP's loyalty price) against what
 *    the household pays now for subscriptions and internet: the saving a month and in the first
 *    year after any upfront cost. Nothing is fetched for this.
 *
 * Pure: the server does the fetching and gathers the input.
 */
import { z } from 'zod';
import { zIsoDate } from './schemas/common.js';
import { addDays, daysBetween } from './lifecycle.js';
import { SUBSCRIPTION_CATEGORIES, SUBSCRIPTION_CATEGORY_LABELS } from './subscriptions.js';

// ------------------------------------------------------------------------------- settings

export const DEAL_SETTINGS_KEY = 'deals';
export const zDealSettings = z.object({
  /** Fetch watched shop pages on a schedule. Off until the owner turns it on. */
  priceChecks: z.boolean().default(false),
  /** How often each watch is checked. */
  everyHours: z.number().int().min(6).max(168).default(24),
});
export type DealSettings = z.infer<typeof zDealSettings>;
/** A change: only the fields sent. (`.partial()` would keep the defaults and switch checks off.) */
export const zDealSettingsPatch = z.object({
  priceChecks: z.boolean().optional(),
  everyHours: z.number().int().min(6).max(168).optional(),
});

// ------------------------------------------------------------------------------- price watch

const zWebUrl = z
  .string()
  .trim()
  .url()
  .max(1000)
  .refine((u) => /^https?:\/\//i.test(u), 'Use an http:// or https:// address');

export const zPriceWatchFields = z.object({
  itemId: z.string().min(1).max(64),
  store: z.string().trim().min(1).max(80),
  url: zWebUrl,
  targetCents: z.number().int().min(0).max(100_000_000).nullable(),
  enabled: z.boolean(),
});
export const zPriceWatchCreate = zPriceWatchFields.partial({ targetCents: true, enabled: true });
export const zPriceWatchUpdate = zPriceWatchFields.omit({ itemId: true }).partial();
export type PriceWatchFields = z.infer<typeof zPriceWatchFields>;

export type ExtractedPrice =
  | { ok: true; priceCents: number; currency: string; source: 'json-ld' | 'microdata' | 'meta' }
  | { ok: false; error: 'no_price' | 'not_usd'; currencies?: string[] };

const toCents = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? Math.round(n * 100) : null;
};

const typesOf = (o: Record<string, unknown>): string[] => {
  const t = o['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string');
};

type Candidate = { priceCents: number; currency: string | null; source: 'json-ld' | 'microdata' | 'meta' };

/** Offers inside JSON-LD, wherever they sit (a Product's offers, @graph, nested arrays). */
function jsonLdCandidates(node: unknown, out: Candidate[], depth = 0): void {
  if (depth > 8 || node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) jsonLdCandidates(n, out, depth + 1);
    return;
  }
  const o = node as Record<string, unknown>;
  const types = typesOf(o);
  if (types.includes('Offer') || types.includes('AggregateOffer')) {
    const spec = o.priceSpecification as Record<string, unknown> | undefined;
    const raw = o.price ?? o.lowPrice ?? spec?.price;
    const cents = toCents(raw);
    const currency = (o.priceCurrency ?? spec?.priceCurrency) as unknown;
    if (cents != null)
      out.push({
        priceCents: cents,
        currency: typeof currency === 'string' ? currency.toUpperCase() : null,
        source: 'json-ld',
      });
  }
  for (const key of ['offers', '@graph', 'mainEntity', 'itemOffered', 'hasVariant'])
    jsonLdCandidates(o[key], out, depth + 1);
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? null) : null;
};

/**
 * The price a shop page gives search engines, in USD cents. Looks at JSON-LD Product/Offer data
 * first, then microdata (itemprop="price"), then Open Graph product tags. A price with no currency
 * is taken as USD (US shops often leave it out); a page that only gives another currency is
 * refused rather than converted.
 */
export function extractPrice(html: string): ExtractedPrice {
  const found: Candidate[] = [];
  for (const m of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      jsonLdCandidates(JSON.parse(m[1]!.trim()), found);
    } catch {
      // A broken block on the page: try the others.
    }
  }

  if (!found.length) {
    const tags = [...html.matchAll(/<(?:meta|span|div|data|link)\b[^>]*>/gi)].map((m) => m[0]);
    const itemprop = (name: string) =>
      tags.find((t) => attr(t, 'itemprop')?.toLowerCase() === name.toLowerCase());
    const priceTag = itemprop('price');
    const cents = priceTag ? toCents(attr(priceTag, 'content')) : null;
    if (cents != null) {
      const cur = itemprop('priceCurrency');
      found.push({
        priceCents: cents,
        currency: cur ? (attr(cur, 'content')?.toUpperCase() ?? null) : null,
        source: 'microdata',
      });
    } else {
      const meta = (prop: string) => tags.find((t) => attr(t, 'property')?.toLowerCase() === prop);
      const amount = meta('product:price:amount') ?? meta('og:price:amount');
      const c = amount ? toCents(attr(amount, 'content')) : null;
      if (c != null) {
        const cur = meta('product:price:currency') ?? meta('og:price:currency');
        found.push({
          priceCents: c,
          currency: cur ? (attr(cur, 'content')?.toUpperCase() ?? null) : null,
          source: 'meta',
        });
      }
    }
  }

  if (!found.length) return { ok: false, error: 'no_price' };
  const usd = found.find((c) => c.currency === 'USD') ?? found.find((c) => c.currency == null);
  if (!usd) return { ok: false, error: 'not_usd', currencies: [...new Set(found.map((c) => c.currency!))] };
  return { ok: true, priceCents: usd.priceCents, currency: 'USD', source: usd.source };
}

export interface PricePoint {
  priceCents: number;
  observedAt: string;
}

export interface PriceStats {
  latestCents: number | null;
  latestAt: string | null;
  /** Change from the observation before the latest one. */
  changeCents: number | null;
  lowestCents: number | null;
  /** Highest in the last 90 days. */
  high90Cents: number | null;
  /** Median of the last 180 days: what it usually costs. */
  typicalCents: number | null;
  /** How far below the 90-day high the latest price is, in whole percent. */
  belowHighPct: number | null;
  /** The latest price is the lowest seen (and there's more than one observation). */
  lowestSeen: boolean;
  atTarget: boolean;
}

/** What the price history says: is now a good time? */
export function priceStats(
  history: PricePoint[],
  today: string,
  targetCents: number | null = null,
): PriceStats {
  const h = [...history].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  const latest = h.at(-1);
  if (!latest)
    return {
      latestCents: null,
      latestAt: null,
      changeCents: null,
      lowestCents: null,
      high90Cents: null,
      typicalCents: null,
      belowHighPct: null,
      lowestSeen: false,
      atTarget: false,
    };
  const prev = h.at(-2);
  const within = (days: number) => h.filter((p) => daysBetween(p.observedAt.slice(0, 10), today) <= days);
  const last90 = within(90);
  const high90 = last90.length ? Math.max(...last90.map((p) => p.priceCents)) : latest.priceCents;
  const recent = within(180)
    .map((p) => p.priceCents)
    .sort((a, b) => a - b);
  const mid = recent.length >> 1;
  const typical = recent.length
    ? recent.length % 2
      ? recent[mid]!
      : Math.round((recent[mid - 1]! + recent[mid]!) / 2)
    : null;
  const lowest = Math.min(...h.map((p) => p.priceCents));
  const earlier = h.slice(0, -1);
  return {
    latestCents: latest.priceCents,
    latestAt: latest.observedAt,
    changeCents: prev ? latest.priceCents - prev.priceCents : null,
    lowestCents: lowest,
    high90Cents: high90,
    typicalCents: typical,
    belowHighPct: high90 > 0 ? Math.round((100 * (high90 - latest.priceCents)) / high90) : null,
    lowestSeen: earlier.length > 0 && latest.priceCents <= Math.min(...earlier.map((p) => p.priceCents)),
    atTarget: targetCents != null && latest.priceCents <= targetCents,
  };
}

/** Whether a watch is due for a check. */
export function watchDue(lastCheckedAt: string | null, everyHours: number, now: Date): boolean {
  if (!lastCheckedAt) return true;
  return now.getTime() - new Date(lastCheckedAt).getTime() >= everyHours * 3_600_000;
}

// ------------------------------------------------------------------------------- bill check

export const OFFER_CATEGORIES = ['internet', ...SUBSCRIPTION_CATEGORIES] as const;
export type OfferCategory = (typeof OFFER_CATEGORIES)[number];
export const OFFER_CATEGORY_LABELS: Record<OfferCategory, string> = SUBSCRIPTION_CATEGORY_LABELS;

export const zOfferFields = z.object({
  name: z.string().trim().min(1).max(120),
  provider: z.string().trim().max(80).nullable(),
  category: z.enum(OFFER_CATEGORIES),
  monthlyCents: z.number().int().min(0).max(100_000_000),
  upfrontCents: z.number().int().min(0).max(100_000_000).nullable(),
  termMonths: z.number().int().min(1).max(120).nullable(),
  downMbps: z.number().min(0).max(100_000).nullable(),
  subscriptionId: z.string().min(1).max(64).nullable(),
  url: zWebUrl.nullable(),
  validUntil: zIsoDate.nullable(),
  notes: z.string().max(4000).nullable(),
});
export const zOfferCreate = zOfferFields.extend({ siteId: z.string().min(1).max(64) }).partial({
  provider: true,
  upfrontCents: true,
  termMonths: true,
  downMbps: true,
  subscriptionId: true,
  url: true,
  validUntil: true,
  notes: true,
});
export const zOfferUpdate = zOfferFields.partial();
export type OfferFields = z.infer<typeof zOfferFields>;

export const OFFER_DEFAULTS: Omit<OfferFields, 'name' | 'category' | 'monthlyCents'> = {
  provider: null,
  upfrontCents: null,
  termMonths: null,
  downMbps: null,
  subscriptionId: null,
  url: null,
  validUntil: null,
  notes: null,
};

export interface OfferInput extends OfferFields {
  id: string;
}

/** Something paid now that an offer could replace. */
export interface CurrentBill {
  id: string;
  name: string;
  category: OfferCategory;
  monthlyCents: number;
  downMbps?: number | null;
}

export interface OfferResult {
  offer: OfferInput;
  /** What it's compared with; null if nothing in its category is paid now. */
  against: { id: string; name: string; monthlyCents: number } | null;
  monthlySavingsCents: number | null;
  /** Saving over the first 12 months, less the upfront cost. */
  firstYearSavingsCents: number | null;
  /** Months before the upfront cost is paid back; null without an upfront cost or a saving. */
  breakEvenMonths: number | null;
  expired: boolean;
  notes: string[];
}

export interface BillCheck {
  results: OfferResult[];
  /** Taking the best live offer for each bill: what that would save a month. */
  bestMonthlySavingsCents: number;
  bestYearlySavingsCents: number;
}

/** Days from today that a bill-check note calls "soon".  */
export const OFFER_ENDING_DAYS = 14;
export const offerEndsSoon = (validUntil: string | null, today: string): boolean =>
  validUntil != null && validUntil >= today && validUntil <= addDays(today, OFFER_ENDING_DAYS);

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

/**
 * Each offer against the bill it would replace: the one it names, or else the dearest bill in its
 * category (the one most worth replacing). Expired offers are shown but not counted.
 */
export function billCheck(bills: CurrentBill[], offers: OfferInput[], today: string): BillCheck {
  const results = offers.map((o): OfferResult => {
    const expired = o.validUntil != null && o.validUntil < today;
    const named = o.subscriptionId ? bills.find((b) => b.id === o.subscriptionId) : undefined;
    const against =
      named ??
      bills.filter((b) => b.category === o.category).sort((a, b) => b.monthlyCents - a.monthlyCents)[0] ??
      null;
    const notes: string[] = [];
    if (expired) notes.push(`Expired on ${o.validUntil}.`);
    else if (offerEndsSoon(o.validUntil, today)) notes.push(`Ends on ${o.validUntil}.`);
    if (!against) {
      notes.push(
        `Nothing in ${OFFER_CATEGORY_LABELS[o.category].toLowerCase()} is paid now to compare with.`,
      );
      return {
        offer: o,
        against: null,
        monthlySavingsCents: null,
        firstYearSavingsCents: null,
        breakEvenMonths: null,
        expired,
        notes,
      };
    }
    const monthly = against.monthlyCents - o.monthlyCents;
    const upfront = o.upfrontCents ?? 0;
    // A promo price lasts termMonths; after that, assume it goes back to what's paid now.
    const promoMonths = Math.min(12, o.termMonths ?? 12);
    const firstYear = monthly * promoMonths - upfront;
    if (o.termMonths != null && o.termMonths < 12)
      notes.push(
        `The offer price lasts ${o.termMonths} month${o.termMonths === 1 ? '' : 's'}; the first-year figure assumes today's price after that.`,
      );
    if (o.downMbps != null && against.downMbps != null && o.downMbps < against.downMbps)
      notes.push(`Slower: ${o.downMbps} Mbps against ${against.downMbps} Mbps now.`);
    if (monthly <= 0) notes.push(`Costs ${usd(-monthly)} a month more than ${against.name}.`);
    return {
      offer: o,
      against: { id: against.id, name: against.name, monthlyCents: against.monthlyCents },
      monthlySavingsCents: monthly,
      firstYearSavingsCents: firstYear,
      breakEvenMonths: upfront > 0 && monthly > 0 ? Math.ceil(upfront / monthly) : null,
      expired,
      notes,
    };
  });
  results.sort(
    (a, b) =>
      Number(a.expired) - Number(b.expired) ||
      (b.firstYearSavingsCents ?? -Infinity) - (a.firstYearSavingsCents ?? -Infinity),
  );

  const best = new Map<string, number>();
  for (const r of results)
    if (!r.expired && r.against && (r.monthlySavingsCents ?? 0) > 0)
      best.set(r.against.id, Math.max(best.get(r.against.id) ?? 0, r.monthlySavingsCents!));
  const bestMonthly = [...best.values()].reduce((t, v) => t + v, 0);
  return { results, bestMonthlySavingsCents: bestMonthly, bestYearlySavingsCents: bestMonthly * 12 };
}
