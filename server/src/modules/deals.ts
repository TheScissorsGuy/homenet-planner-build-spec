/**
 * Deals: price watches on catalog items (with their price history and stats), the price-check
 * setting (owner only, off by default), and the bill check of typed-in offers against what the
 * household pays now. All under /api/v1/deals, on main only: prices and offers are facts about
 * the real world, not part of a plan branch.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  DEAL_SETTINGS_KEY,
  OFFER_DEFAULTS,
  billCheck,
  priceStats,
  todayIso,
  zDealSettings,
  zDealSettingsPatch,
  zId,
  zIdParams,
  zOfferCreate,
  zOfferUpdate,
  zPriceWatchCreate,
  zPriceWatchUpdate,
  type BillCheck,
  type CurrentBill,
  type OfferCategory,
  type OfferInput,
  type PriceStats,
} from '@homenet/shared';
import { registerCrud } from '../core/crud.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import type { Mutator } from '../core/mutate.js';
import { dealSettings, PriceCheckError } from '../core/pricewatch.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { putSetting } from './misc.js';
import { subscriptionsPlan } from './subscriptions.js';

const tags = ['Deals'];

export interface WatchView {
  id: string;
  itemId: string;
  itemName: string;
  category: string;
  store: string;
  url: string;
  targetCents: number | null;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  history: Array<{ priceCents: number; observedAt: string }>;
  stats: PriceStats;
}

/** Each watch with its store's price history for the item, and what that history says. */
export function watchViews(db: Db, today = todayIso()): WatchView[] {
  const watches = db.select().from(s.priceWatches).orderBy(asc(s.priceWatches.createdAt)).all();
  if (!watches.length) return [];
  const itemIds = [...new Set(watches.map((w) => w.itemId))];
  const items = new Map(
    db
      .select({ id: s.catalogItems.id, name: s.catalogItems.name, category: s.catalogItems.category })
      .from(s.catalogItems)
      .where(inArray(s.catalogItems.id, itemIds))
      .all()
      .map((i) => [i.id, i]),
  );
  const prices = db
    .select()
    .from(s.catalogPrices)
    .where(and(inArray(s.catalogPrices.itemId, itemIds), eq(s.catalogPrices.currency, 'USD')))
    .orderBy(asc(s.catalogPrices.observedAt), asc(s.catalogPrices.createdAt))
    .all();
  return watches.map((w) => {
    const history = prices
      .filter((p) => p.itemId === w.itemId && p.store === w.store)
      .map((p) => ({ priceCents: p.priceCents, observedAt: p.observedAt }));
    return {
      id: w.id,
      itemId: w.itemId,
      itemName: items.get(w.itemId)?.name ?? '?',
      category: items.get(w.itemId)?.category ?? 'other',
      store: w.store,
      url: w.url,
      targetCents: w.targetCents,
      enabled: w.enabled,
      lastCheckedAt: w.lastCheckedAt,
      lastStatus: w.lastStatus,
      lastError: w.lastError,
      history,
      stats: priceStats(history, today, w.targetCents),
    };
  });
}

/** Offers against the active subscriptions and paid internet connections. */
export function siteBillCheck(
  db: Db,
  siteId: string,
  today = todayIso(),
): BillCheck & { offerCount: number } {
  const plan = subscriptionsPlan(db, siteId, today); // also 404s an unknown site
  const speeds = new Map(
    db
      .select({ id: s.wanLinks.id, down: s.wanLinks.downMbps })
      .from(s.wanLinks)
      .where(eq(s.wanLinks.siteId, siteId))
      .all()
      .map((w) => [w.id, w.down]),
  );
  const bills: CurrentBill[] = plan.rows
    .filter((r) => r.status === 'active' && r.monthlyCents != null)
    .map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category as OfferCategory,
      monthlyCents: r.monthlyCents!,
      downMbps: r.source === 'internet' ? (speeds.get(r.id) ?? null) : null,
    }));
  const offers = db
    .select()
    .from(s.offers)
    .where(eq(s.offers.siteId, siteId))
    .orderBy(asc(s.offers.createdAt))
    .all() as unknown as OfferInput[]; // the row's columns are the input's fields
  return { ...billCheck(bills, offers, today), offerCount: offers.length };
}

function checkOfferRefs(m: Mutator, siteId: string, d: { subscriptionId?: string | null }) {
  if (d.subscriptionId && m.require<{ siteId: string }>('subscription', d.subscriptionId).siteId !== siteId)
    throw badRequest('That subscription is on another site');
}

export async function dealRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/deals/settings', { schema: { tags } }, async () => dealSettings(app.db));
  r.put(
    '/deals/settings',
    { config: { role: 'owner' }, schema: { tags, body: zDealSettingsPatch } },
    async (req) => {
      const next = zDealSettings.parse({ ...dealSettings(app.db), ...req.body });
      putSetting(app.db, 'global', DEAL_SETTINGS_KEY, next);
      return next;
    },
  );

  r.get('/deals/watches', { schema: { tags } }, async () => watchViews(app.db));

  r.post('/deals/watches/:id/check', { schema: { tags, params: zIdParams } }, async (req) => {
    try {
      await app.priceWatch.check(req.params.id, req.actor);
    } catch (e) {
      if (e instanceof PriceCheckError)
        throw e.message === 'No such price watch'
          ? notFound('price_watch', req.params.id)
          : conflict(e.message);
      throw e;
    }
    return watchViews(app.db).find((w) => w.id === req.params.id)!;
  });

  registerCrud(app, {
    entity: 'price_watch',
    path: '/deals/price-watches',
    tag: tags[0]!,
    create: zPriceWatchCreate,
    update: zPriceWatchUpdate,
    listQuery: z.object({}),
    listWhere: () => undefined,
    orderBy: asc(s.priceWatches.createdAt),
    beforeCreate: (m, d) => {
      m.require('catalog_item', d.itemId);
      return { targetCents: null, enabled: true, ...d };
    },
    // A new address or target starts afresh: the last check said nothing about it.
    beforeUpdate: (m, id, d) => {
      m.require('price_watch', id);
      return d.url ? { ...d, lastStatus: null, lastError: null, lastCheckedAt: null } : d;
    },
    afterWrite: (m, row, op) => {
      if (op === 'delete') {
        for (const a of m.tx
          .select()
          .from(s.alerts)
          .where(eq(s.alerts.entityId, String(row.id)))
          .all())
          if (a.source === 'deals:target' && a.status !== 'resolved')
            m.update('alert', a.id, { status: 'resolved' });
      } else app.priceWatch.syncAlert(m, row as typeof s.priceWatches.$inferSelect);
    },
  });

  r.get('/deals/bill-check', { schema: { tags, querystring: z.object({ siteId: zId }) } }, async (req) =>
    siteBillCheck(app.db, req.query.siteId),
  );

  registerCrud(app, {
    entity: 'offer',
    path: '/deals/offers',
    tag: tags[0]!,
    create: zOfferCreate,
    update: zOfferUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.offers.siteId, q.siteId),
    orderBy: asc(s.offers.createdAt),
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      checkOfferRefs(m, d.siteId, d);
      return { ...OFFER_DEFAULTS, ...d };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string }>('offer', id);
      checkOfferRefs(m, cur.siteId, d);
      return d;
    },
  });
}
