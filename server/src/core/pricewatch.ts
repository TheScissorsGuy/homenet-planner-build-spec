/**
 * Price checks for Deals: the only calls to the internet the server makes by itself, and only
 * once the owner turns them on (Build › Deals; off by default). Each watched shop page is fetched
 * at most once per interval, politely and safely:
 *
 *  - only http(s) pages on the internet: a name or address on the LAN is refused, before and after
 *    DNS, and on every redirect, so a watch can't be used to reach into the home network;
 *  - a 15 s timeout, at most 3 redirects and 3 MB of page, an honest User-Agent, no cookies;
 *  - one page at a time, a few seconds apart.
 *
 * A changed price is added to the item's catalog price history; reaching the target raises an
 * alert (and goes out through the notifiers like any other).
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { and, desc, eq } from 'drizzle-orm';
import {
  extractPrice,
  nowIso,
  watchDue,
  zDealSettings,
  DEAL_SETTINGS_KEY,
  type DealSettings,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { getSetting } from '../modules/misc.js';
import { isAllowedHost, unguardedFetch } from './net-guard.js';
import { mutate, SYSTEM_ACTOR, type Actor, type Mutator } from './mutate.js';

export const USER_AGENT = 'HomeNetPlanner/1 (self-hosted price check; one request per watched page per day)';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TICK_MS = 15 * 60_000;
const GAP_MS = 3_000;
export const ALERT_SOURCE = 'deals:target';

type WatchRow = typeof s.priceWatches.$inferSelect;
export type Resolver = (host: string) => Promise<string[]>;

const defaultResolver: Resolver = async (host) =>
  (await dnsLookup(host, { all: true })).map((a) => a.address);

export function dealSettings(db: Db): DealSettings {
  return zDealSettings.parse(getSetting(db, 'global', DEAL_SETTINGS_KEY) ?? {});
}

export class PriceCheckError extends Error {}

/** True for loopback, private, link-local and similar addresses (by name or after DNS). */
const isLan = (host: string) => isAllowedHost(host, []);

export class PriceWatchService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly log: (m: string) => void = () => {},
    private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (u, i) =>
      unguardedFetch(u, i),
    private readonly resolve: Resolver = defaultResolver,
    private readonly gapMs = GAP_MS,
  ) {}

  start(everyMs = TICK_MS): void {
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Check every enabled watch that's due, if price checks are on. Returns how many were checked. */
  async tick(now = new Date()): Promise<number> {
    const cfg = dealSettings(this.db);
    if (!cfg.priceChecks || this.running) return 0;
    this.running = true;
    try {
      const due = this.db
        .select()
        .from(s.priceWatches)
        .where(eq(s.priceWatches.enabled, true))
        .all()
        .filter((w) => watchDue(w.lastCheckedAt, cfg.everyHours, now));
      let n = 0;
      for (const w of due) {
        if (n++ && this.gapMs) await new Promise((r) => setTimeout(r, this.gapMs));
        await this.check(w.id, SYSTEM_ACTOR).catch((e: Error) =>
          this.log(`price check ${w.store}: ${e.message}`),
        );
      }
      return n;
    } finally {
      this.running = false;
    }
  }

  /** Fetch one watched page now and record what it says. Price checks must be on. */
  async check(id: string, actor: Actor): Promise<WatchRow> {
    if (!dealSettings(this.db).priceChecks)
      throw new PriceCheckError('Price checks are off. Turn them on first.');
    const watch = this.db.select().from(s.priceWatches).where(eq(s.priceWatches.id, id)).get();
    if (!watch) throw new PriceCheckError('No such price watch');

    let result: { priceCents: number } | { error: string };
    try {
      const html = await this.fetchPage(watch.url);
      const p = extractPrice(html);
      result = p.ok
        ? { priceCents: p.priceCents }
        : {
            error:
              p.error === 'not_usd'
                ? `The page gives a price in ${p.currencies?.join(', ')}, not USD.`
                : 'No price found on the page (it has no schema.org product data, or the shop hides it from automated checks).',
          };
    } catch (e) {
      result = { error: e instanceof Error ? e.message : String(e) };
    }
    return this.record(watch, result, actor);
  }

  private record(
    watch: WatchRow,
    result: { priceCents: number } | { error: string },
    actor: Actor,
  ): WatchRow {
    const at = nowIso();
    return mutate(this.db, { actor }, (m) => {
      if ('error' in result) {
        return m.update<WatchRow>('price_watch', watch.id, {
          lastCheckedAt: at,
          lastStatus: 'error',
          lastError: result.error,
        });
      }
      // History holds changes: a new row when the price differs from this store's last one.
      const last = m.tx
        .select({ c: s.catalogPrices.priceCents })
        .from(s.catalogPrices)
        .where(and(eq(s.catalogPrices.itemId, watch.itemId), eq(s.catalogPrices.store, watch.store)))
        .orderBy(desc(s.catalogPrices.observedAt), desc(s.catalogPrices.createdAt))
        .get();
      if (last?.c !== result.priceCents)
        m.create('catalog_price', {
          itemId: watch.itemId,
          store: watch.store,
          priceCents: result.priceCents,
          currency: 'USD',
          observedAt: at.slice(0, 10),
          url: watch.url,
        });
      const updated = m.update<WatchRow>('price_watch', watch.id, {
        lastCheckedAt: at,
        lastStatus: 'ok',
        lastError: null,
        lastPriceCents: result.priceCents,
      });
      this.syncAlert(m, updated);
      return updated;
    });
  }

  /** One alert per watch while it's at or below target; it resolves when the price goes back up. */
  syncAlert(m: Mutator, w: WatchRow): void {
    const item = m.tx
      .select({ name: s.catalogItems.name })
      .from(s.catalogItems)
      .where(eq(s.catalogItems.id, w.itemId))
      .get();
    const at = w.targetCents != null && w.lastPriceCents != null && w.lastPriceCents <= w.targetCents;
    const mine = m.tx
      .select()
      .from(s.alerts)
      .where(and(eq(s.alerts.source, ALERT_SOURCE), eq(s.alerts.entityId, w.id)))
      .all();
    if (!at || !w.enabled) {
      for (const a of mine)
        if (a.status !== 'resolved') m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() });
      return;
    }
    const message = `${item?.name ?? 'A watched item'} is $${(w.lastPriceCents! / 100).toFixed(2)} at ${w.store}, at or below your $${(
      w.targetCents! / 100
    ).toFixed(2)} target.`;
    // Already raised for this price (even if someone resolved it by hand): don't repeat it.
    if (mine.some((a) => a.message === message)) return;
    for (const a of mine)
      if (a.status !== 'resolved') m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() });
    m.create('alert', {
      siteId: null,
      severity: 'info',
      source: ALERT_SOURCE,
      entityType: 'price_watch',
      entityId: w.id,
      message,
      status: 'open',
    });
  }

  /** GET a shop page, refusing anything on the LAN at every step. */
  async fetchPage(raw: string): Promise<string> {
    let url = await this.checkUrl(raw);
    for (let hop = 0; ; hop++) {
      const res = await this.fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US',
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc || hop >= MAX_REDIRECTS) throw new PriceCheckError(`Too many redirects from ${url.host}`);
        url = await this.checkUrl(new URL(loc, url).toString());
        continue;
      }
      if (!res.ok)
        throw new PriceCheckError(
          `${url.host} answered ${res.status}${res.status === 403 ? ' (it blocks automated checks)' : ''}`,
        );
      const type = res.headers.get('content-type') ?? '';
      if (!/html/i.test(type))
        throw new PriceCheckError(`${url.host} sent ${type || 'something'} instead of a web page`);
      return readCapped(res, MAX_BYTES);
    }
  }

  private async checkUrl(raw: string): Promise<URL> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new PriceCheckError('Not a web address');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw new PriceCheckError('Use an http:// or https:// address');
    if (url.username || url.password)
      throw new PriceCheckError('Leave the user name and password out of the address');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isLan(host))
      throw new PriceCheckError(`${host} is on the local network; price watch is for shops on the internet`);
    const addrs = net.isIP(host)
      ? [host]
      : await this.resolve(host).catch(() => {
          throw new PriceCheckError(`Couldn't find ${host}`);
        });
    if (!addrs.length || addrs.some(isLan))
      throw new PriceCheckError(
        `${host} points at a local address; price watch is for shops on the internet`,
      );
    return url;
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      break; // Product data is near the top; the first few MB is plenty.
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
