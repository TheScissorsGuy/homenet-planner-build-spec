import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { SYSTEM_ACTOR } from '../src/core/mutate.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import { ALERT_SOURCE, PriceWatchService, USER_AGENT } from '../src/core/pricewatch.js';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import type { WatchView } from '../src/modules/deals.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');
const page = (price: string) =>
  `<html><script type="application/ld+json">${JSON.stringify({
    '@type': 'Product',
    offers: { '@type': 'Offer', price, priceCurrency: 'USD' },
  })}</script></html>`;
const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });

describe('deals', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let respond: (url: string) => Response = () => html(page('149.99'));
  const dns = new Map<string, string[]>([
    ['shop.example.com', ['93.184.215.14']],
    ['store.example.net', ['93.184.215.15']],
    ['sneaky.example.org', ['10.0.0.5']],
  ]);
  let svc: PriceWatchService;
  const watches = async () =>
    (await app.inject({ method: 'GET', url: '/api/v1/deals/watches' })).json<WatchView[]>();
  const drive = async () => (await watches()).find((w) => w.itemName === 'WD Red Plus 8 TB')!;
  const settings = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: '/api/v1/deals/settings', payload });

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
    svc = new PriceWatchService(
      db,
      () => {},
      async (url, init) => {
        calls.push({ url, init });
        return respond(url);
      },
      async (host) => dns.get(host) ?? [],
      0,
    );
  });
  afterAll(() => app.close());

  it('lists the demo watches with their history; price checks start off', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/deals/settings' })).json()).toEqual({
      priceChecks: false,
      everyHours: 24,
    });
    const w = await drive();
    expect(w).toMatchObject({ store: 'Example Electronics', targetCents: 15000, lastStatus: null });
    expect(w.history.map((h) => h.priceCents)).toEqual([17999, 16999, 18999, 15999]);
    expect(w.stats).toMatchObject({
      latestCents: 15999,
      lowestSeen: true,
      atTarget: false,
      changeCents: -3000,
    });
  });

  it('makes no request while price checks are off', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/deals/watches/${(await drive()).id}/check`,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toMatch(/Price checks are off/);
    expect(await svc.tick()).toBe(0);
    expect(calls).toEqual([]);
  });

  it('checks a page once turned on: adds the new price and raises the target alert once', async () => {
    expect((await settings({ everyHours: 1 })).statusCode).toBe(400);
    expect((await settings({ priceChecks: true })).json()).toEqual({ priceChecks: true, everyHours: 24 });
    // Changing one setting leaves the other alone.
    expect((await settings({ everyHours: 48 })).json()).toEqual({ priceChecks: true, everyHours: 48 });
    expect((await settings({ everyHours: 24 })).json()).toEqual({ priceChecks: true, everyHours: 24 });
    const id = (await drive()).id;
    await svc.check(id, SYSTEM_ACTOR);
    expect(calls[0]!.url).toBe('https://shop.example.com/p/wd-red-plus-8tb');
    expect(calls[0]!.init).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': USER_AGENT },
    });

    const w = await drive();
    expect(w).toMatchObject({ lastStatus: 'ok', lastError: null });
    expect(w.history.at(-1)!.priceCents).toBe(14999);
    expect(w.stats.atTarget).toBe(true);
    const alerts = () =>
      db
        .select()
        .from(s.alerts)
        .where(and(eq(s.alerts.source, ALERT_SOURCE), eq(s.alerts.entityId, id)))
        .all();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ siteId: null, status: 'open' });
    expect(alerts()[0]!.message).toBe(
      'WD Red Plus 8 TB is $149.99 at Example Electronics, at or below your $150.00 target.',
    );

    // The same price again: no new history row, no second alert.
    await svc.check(id, SYSTEM_ACTOR);
    expect((await drive()).history).toHaveLength(5);
    expect(alerts()).toHaveLength(1);

    // Back above target: the alert resolves itself.
    respond = () => html(page('189.99'));
    await svc.check(id, SYSTEM_ACTOR);
    expect((await drive()).history).toHaveLength(6);
    expect(alerts()[0]!.status).toBe('resolved');
  });

  it('checks only what is due on the schedule', async () => {
    calls.length = 0;
    respond = () => html(page('179.00'));
    // The drive was just checked; the access point never was.
    expect(await svc.tick()).toBe(1);
    expect(calls.map((c) => c.url)).toEqual(['https://store.example.net/unifi/u7-pro']);
    expect(await svc.tick()).toBe(0);
    expect(await svc.tick(new Date(Date.now() + 25 * 3_600_000))).toBe(2);
  });

  it('refuses anything on the local network, by name, after DNS, and on a redirect', async () => {
    const id = (await drive()).id;
    const setUrl = (url: string) =>
      app.inject({ method: 'PATCH', url: `/api/v1/deals/price-watches/${id}`, payload: { url } });
    const tryUrl = async (url: string) => {
      expect((await setUrl(url)).statusCode).toBe(200);
      calls.length = 0;
      await svc.check(id, SYSTEM_ACTOR);
      return (await drive()).lastError;
    };
    expect(await tryUrl('http://192.168.1.10/admin')).toMatch(/on the local network/);
    expect(await tryUrl('http://nas/price')).toMatch(/on the local network/);
    expect(await tryUrl('https://sneaky.example.org/p')).toMatch(/points at a local address/);
    expect(calls).toEqual([]);

    respond = (u) =>
      u.includes('shop.example.com')
        ? html('', 302, { location: 'http://127.0.0.1:8080/api/v1/users' })
        : html(page('1'));
    expect(await tryUrl('https://shop.example.com/p/wd-red-plus-8tb')).toMatch(/on the local network/);
    expect(calls).toHaveLength(1);
  });

  it('records why a page could not be read', async () => {
    const id = (await drive()).id;
    const why = async (r: Response) => {
      respond = () => r;
      await svc.check(id, SYSTEM_ACTOR);
      return (await drive()).lastError;
    };
    expect(await why(html('', 403))).toMatch(/answered 403 \(it blocks automated checks\)/);
    expect(await why(new Response('{}', { headers: { 'content-type': 'application/json' } }))).toMatch(
      /instead of a web page/,
    );
    expect(await why(html('<p>no data</p>'))).toMatch(/No price found/);
    expect((await drive()).lastStatus).toBe('error');
  });

  it('compares the offers with what is paid now', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/deals/bill-check?siteId=${siteId}` });
    const b = res.json<{
      bestMonthlySavingsCents: number;
      results: Array<{ offer: { name: string }; against: { name: string } | null; expired: boolean }>;
    }>();
    expect(b.bestMonthlySavingsCents).toBe(8000);
    expect(b.results.map((r) => [r.offer.name, r.against?.name])).toEqual([
      ['4 lines, unlimited data', 'Family phone plan'],
      ['Loyalty price, 1 Gig', 'FiberNet'],
      ['Cable 300 intro deal', 'FiberNet'],
      ['Music duo plan', 'Music family plan'],
    ]);
    expect(b.results.at(-1)!.expired).toBe(true);
  });

  it('adds and edits offers, and keeps them to their own site', async () => {
    const add = await app.inject({
      method: 'POST',
      url: '/api/v1/deals/offers',
      payload: { siteId, name: 'Prepaid 5G', category: 'mobile', monthlyCents: 9000 },
    });
    expect(add.statusCode).toBe(201);
    const id = add.json<{ id: string }>().id;
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/deals/bill-check?siteId=${siteId}` })).json()
        .bestMonthlySavingsCents,
    ).toBe(9000);
    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/v1/deals/offers/${id}`,
      payload: { subscriptionId: 'nope' },
    });
    expect(bad.statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/deals/offers/${id}` })).statusCode).toBe(204);
  });
});
