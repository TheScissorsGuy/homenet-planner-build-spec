/**
 * The three example extensions in extensions/: their logic as plain functions, then installed
 * from the bundled folder and run in their sandboxes.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExtensionInfo, ExtensionStaged, LintReport } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'extensions');
// The examples are plain .mjs (no types): imported by URL.
const load = <T>(rel: string): Promise<T> => import(pathToFileURL(path.join(EXT, rel)).href) as Promise<T>;

type Snap = Record<string, unknown>;
interface Dns {
  validHostname(n: string): boolean;
  findings(snap: Snap, ignore?: string[]): Array<{ severity: string; message: string; keyParts?: string[] }>;
  unbound(snap: Snap, o?: { ptr?: boolean }): string;
  unnamed(snap: Snap): { nodes: Record<string, string> };
}
interface Price {
  parseLines(l: string[]): Array<{ ref: string; url: string }>;
  toCents(v: unknown): number | null;
  extractPrice(html: string): { cents: number; currency: string | null } | null;
  matchItem(
    items: Array<{ id: string; model: string | null; name: string }>,
    ref: string,
  ): { id: string } | null;
}

interface Station {
  id: string;
  name: string;
  miles: number | null;
  prices: Record<string, { price: number; updated: string | null }>;
}
interface Ranked {
  rows: Array<{ id: string; price: number; netSaving: number; reference: boolean; stale: boolean }>;
  reference: { id: string } | null;
}
interface Fuel {
  money(m: unknown): number | null;
  haversineMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number;
  parsePlaces(json: unknown, origin: { lat: number; lng: number } | null): Station[];
  rankStations(s: Station[], grade: string, o: { tankGallons: number; mpg: number }, now?: Date): Ranked;
  parseUsd(v: unknown): number | null;
  logEntry(i: unknown, today: string, id: string): { price: number; date: string };
  cheapestLogged(
    log: Array<{ grade: string; price: number; date: string; station: string }>,
    today: string,
    days?: number,
  ): Record<string, { station: string; price: number }>;
  searchRequest(
    base: string,
    q: { lat?: number; lng?: number; place?: string },
    miles: number,
  ): { url: string; body: Record<string, unknown> };
  parseQuery(p: unknown, fallback?: string): { lat?: number; lng?: number; place?: string };
  apiBase(lines: string[]): string;
  apiError(status: number, text: string): string;
}

/** A Places API (New) answer: three stations, one with no prices. */
const placesJson = (extraName = '') => ({
  places: [
    {
      id: 'near',
      displayName: { text: `Near Gas${extraName}` },
      formattedAddress: '1 Main St',
      location: { latitude: 39.75, longitude: -104.99 },
      fuelOptions: {
        fuelPrices: [
          {
            type: 'REGULAR_UNLEADED',
            price: { currencyCode: 'USD', units: '3', nanos: 499000000 },
            updateTime: '2026-12-30T10:00:00Z',
          },
          {
            type: 'DIESEL',
            price: { currencyCode: 'USD', units: '3', nanos: 899000000 },
            updateTime: '2026-12-30T10:00:00Z',
          },
        ],
      },
    },
    {
      id: 'far',
      displayName: { text: 'Far Fuel' },
      formattedAddress: '9 Long Rd',
      location: { latitude: 39.79, longitude: -104.99 },
      fuelOptions: {
        fuelPrices: [
          {
            type: 'REGULAR_UNLEADED',
            price: { currencyCode: 'USD', units: '3', nanos: 99000000 },
            updateTime: '2026-12-20T10:00:00Z',
          },
        ],
      },
    },
    { id: 'none', displayName: { text: 'No Prices' }, location: { latitude: 39.76, longitude: -104.99 } },
  ],
});

const snap = (): Snap => ({
  site: { id: 's', name: 'Home', domain: 'home.arpa' },
  devices: [
    { id: 'd1', name: 'nas', type: 'nas', status: 'active', hostname: 'nas' },
    { id: 'd2', name: 'cam', type: 'camera', status: 'active', hostname: null },
    { id: 'd3', name: 'nas-2', type: 'nas', status: 'active', hostname: 'NAS' },
    { id: 'd4', name: 'pp', type: 'patch_panel', status: 'active', hostname: null },
    { id: 'd5', name: 'bad', type: 'server', status: 'active', hostname: 'web_01' },
    { id: 'd6', name: 'old', type: 'server', status: 'retired', hostname: null },
  ],
  subnets: [{ id: 'sn', vlanId: null, cidr: '10.0.0.0/24', domain: 'lan' }],
  ips: [
    { id: 'i1', deviceId: 'd1', subnetId: 'sn', address: '10.0.0.10', kind: 'static', dnsName: null },
    { id: 'i1b', deviceId: 'd1', subnetId: 'sn', address: '10.0.0.11', kind: 'static', dnsName: null },
    { id: 'i2', deviceId: 'd2', subnetId: 'sn', address: '10.0.0.20', kind: 'reservation', dnsName: null },
    { id: 'i3', deviceId: 'd3', subnetId: 'sn', address: '10.0.0.30', kind: 'static', dnsName: null },
    { id: 'i4', deviceId: 'd4', subnetId: null, address: '10.0.0.40', kind: 'static', dnsName: null },
    { id: 'i5', deviceId: 'd5', subnetId: null, address: 'fd00::5', kind: 'static', dnsName: null },
    { id: 'i6', deviceId: 'd6', subnetId: null, address: '10.0.0.60', kind: 'static', dnsName: null },
    { id: 'i7', deviceId: 'd2', subnetId: 'sn', address: '10.0.0.21', kind: 'dynamic', dnsName: null },
  ],
});

describe('example: DNS hygiene logic', () => {
  it('validates host names', async () => {
    const dns = await load<Dns>('dns-hygiene/dns.mjs');
    expect(dns.validHostname('nas-01.home.arpa')).toBe(true);
    expect(dns.validHostname('web_01')).toBe(false);
    expect(dns.validHostname('-bad')).toBe(false);
    expect(dns.validHostname('a'.repeat(64))).toBe(false);
  });

  it('finds missing, invalid and duplicate names; skips retired and ignored types', async () => {
    const dns = await load<Dns>('dns-hygiene/dns.mjs');
    const f = dns.findings(snap(), ['patch_panel']);
    const msgs = f.map((x) => x.message);
    expect(msgs).toContain('cam has a fixed address (10.0.0.20) but no DNS name');
    expect(msgs.some((m) => m.includes('"web_01" isn\'t a valid DNS name'))).toBe(true);
    // nas has two addresses (fine); nas-2 is a second device named NAS → nas.lan twice.
    expect(f.find((x) => x.severity === 'error')?.message).toBe('nas.lan is used by 2 devices');
    expect(msgs.some((m) => m.startsWith('pp ') || m.startsWith('old '))).toBe(false);
  });

  it('writes Unbound local-data with A, AAAA and PTR records', async () => {
    const dns = await load<Dns>('dns-hygiene/dns.mjs');
    const out = dns.unbound(snap());
    expect(out).toContain('local-data: "nas.lan. IN A 10.0.0.10"');
    expect(out).toContain('local-data-ptr: "10.0.0.11 nas.lan."');
    expect(out).not.toContain('web_01');
    expect(dns.unbound(snap(), { ptr: false })).not.toContain('local-data-ptr');
    expect(dns.unnamed(snap()).nodes).toEqual({ d2: 'warn', d4: 'warn' });
  });
});

describe('example: price lookup logic', () => {
  it('parses lines and prices in several formats', async () => {
    const p = await load<Price>('price-lookup/price.mjs');
    expect(
      p.parseLines(['# comment', 'USW-8 | https://x.test/a', 'no url | here', ' x|http://y.test/b ']),
    ).toEqual([
      { ref: 'USW-8', url: 'https://x.test/a' },
      { ref: 'x', url: 'http://y.test/b' },
    ]);
    expect(p.toCents('1,299.00')).toBe(129900);
    expect(p.toCents('1.299,50')).toBe(129950);
    expect(p.toCents('1,299')).toBe(129900);
    expect(p.toCents('$19.99')).toBe(1999);
    expect(p.toCents(5)).toBe(500);
    expect(p.toCents('')).toBeNull();
  });

  it('reads JSON-LD, microdata and Open Graph prices', async () => {
    const p = await load<Price>('price-lookup/price.mjs');
    const ld = `<script type="application/ld+json">{"@type":"Product","offers":[{"@type":"Offer","price":"109.00","priceCurrency":"eur"}]}</script>`;
    expect(p.extractPrice(ld)).toEqual({ cents: 10900, currency: 'EUR' });
    expect(p.extractPrice('<span itemprop="price" content="19.99"></span>')).toEqual({
      cents: 1999,
      currency: null,
    });
    expect(
      p.extractPrice(
        '<meta property="og:price:amount" content="7.5"><meta property="og:price:currency" content="GBP">',
      ),
    ).toEqual({ cents: 750, currency: 'GBP' });
    expect(p.extractPrice('<p>no price</p>')).toBeNull();
    const items = [
      { id: 'a', model: 'USW-Lite-8-PoE', name: 'Switch' },
      { id: 'b', model: null, name: 'Patch cable' },
    ];
    expect(p.matchItem(items, 'usw-lite-8-poe')?.id).toBe('a');
    expect(p.matchItem(items, 'patch cable')?.id).toBe('b');
    expect(p.matchItem(items, 'b')?.id).toBe('b');
    expect(p.matchItem(items, 'nope')).toBeNull();
  });
});

describe('example: gas prices logic', () => {
  const origin = { lat: 39.75, lng: -104.99 };
  it('reads Google money, distances and stations', async () => {
    const f = await load<Fuel>('fuel-prices/fuel.mjs');
    expect(f.money({ units: '3', nanos: 299000000 })).toBe(3.299);
    expect(f.money({ nanos: 990000000 })).toBe(0.99);
    expect(f.money(null)).toBeNull();
    // 0.04° of latitude is about 2.76 miles.
    expect(f.haversineMiles(origin, { lat: 39.79, lng: -104.99 })).toBeCloseTo(2.76, 1);
    const st = f.parsePlaces(placesJson(), origin);
    expect(st.map((s) => [s.id, s.miles])).toEqual([
      ['near', 0],
      ['far', 2.8],
      ['none', 0.7],
    ]);
    expect(st[0]!.prices.diesel!.price).toBe(3.899);
    expect(f.parsePlaces(placesJson(), null)[1]!.miles).toBeNull();
  });

  it('ranks by price and takes the drive off the saving', async () => {
    const f = await load<Fuel>('fuel-prices/fuel.mjs');
    const now = new Date('2026-12-31T12:00:00Z');
    const r = f.rankStations(
      f.parsePlaces(placesJson(), origin),
      'regular',
      { tankGallons: 12, mpg: 25 },
      now,
    );
    expect(r.reference?.id).toBe('near');
    expect(r.rows.map((x) => x.id)).toEqual(['far', 'near']);
    // 40¢ × 12 gal = $4.80, less 5.6 extra miles / 25 mpg × $3.099 = $0.69 → $4.11.
    expect(r.rows[0]!.netSaving).toBe(4.11);
    expect(r.rows[0]!.stale).toBe(true);
    expect(r.rows[1]).toMatchObject({ reference: true, netSaving: 0, stale: false });
    // A long way for a small saving comes out negative.
    const thirsty = f.rankStations(
      f.parsePlaces(placesJson(), origin),
      'regular',
      { tankGallons: 2, mpg: 8 },
      now,
    );
    expect(thirsty.rows[0]!.netSaving).toBeLessThan(0);
    // By place there are no distances: compared with the dearest, no driving cost.
    const byPlace = f.rankStations(
      f.parsePlaces(placesJson(), null),
      'regular',
      { tankGallons: 12, mpg: 25 },
      now,
    );
    expect(byPlace.reference?.id).toBe('near');
    expect(byPlace.rows[0]!.netSaving).toBe(4.8);
    expect(
      f.rankStations(f.parsePlaces(placesJson(), origin), 'premium', { tankGallons: 12, mpg: 25 }).rows,
    ).toEqual([]);
  });

  it('builds Nearby and Text searches and checks the query', async () => {
    const f = await load<Fuel>('fuel-prices/fuel.mjs');
    expect(f.apiBase([])).toBe('https://places.googleapis.com/v1/');
    expect(f.apiBase(['http://127.0.0.1:9/v1'])).toBe('http://127.0.0.1:9/v1/');
    const near = f.searchRequest('https://x/v1/', { lat: 39.75, lng: -104.99 }, 5);
    expect(near.url).toBe('https://x/v1/places:searchNearby');
    expect(near.body).toMatchObject({
      includedTypes: ['gas_station'],
      locationRestriction: { circle: { center: { latitude: 39.75, longitude: -104.99 }, radius: 8047 } },
    });
    expect(
      (
        f.searchRequest('https://x/v1/', { lat: 1, lng: 1 }, 100).body as never as {
          locationRestriction: { circle: { radius: number } };
        }
      ).locationRestriction.circle.radius,
    ).toBe(50000);
    const text = f.searchRequest('https://x/v1/', { place: '80202' }, 5);
    expect(text).toMatchObject({
      url: 'https://x/v1/places:searchText',
      body: { textQuery: 'gas stations in 80202' },
    });
    expect(f.parseQuery({ lat: 39.123456, lng: '-104.98765' })).toEqual({ lat: 39.123, lng: -104.988 });
    expect(f.parseQuery({}, 'Denver, CO')).toEqual({ place: 'Denver, CO' });
    expect(() => f.parseQuery({ lat: 91, lng: 0 })).toThrow(/latitude/);
    expect(() => f.parseQuery({})).toThrow(/ZIP/);
    expect(f.apiError(403, '{"error":{"message":"API key not valid"}}')).toMatch(
      /refused the key \(403\): API key not valid/,
    );
  });

  it('logs prices you saw and finds the cheapest this week', async () => {
    const f = await load<Fuel>('fuel-prices/fuel.mjs');
    expect(['$3.29', '3.299', '3.29 9/10', '$ 4.1', '329', '0.10', 'abc'].map(f.parseUsd)).toEqual([
      3.29,
      3.299,
      3.299,
      4.1,
      null,
      null,
      null,
    ]);
    expect(f.logEntry({ station: 'Shell', price: '3.19' }, '2026-12-31', 'a')).toMatchObject({
      price: 3.19,
      date: '2026-12-31',
    });
    expect(() =>
      f.logEntry({ station: 'Shell', price: '3.19', date: '2027-01-02' }, '2026-12-31', 'a'),
    ).toThrow(/date/);
    expect(() => f.logEntry({ station: '', price: '3.19' }, '2026-12-31', 'a')).toThrow(/station/);
    const best = f.cheapestLogged(
      [
        { grade: 'regular', price: 3.29, date: '2026-12-30', station: 'A' },
        { grade: 'regular', price: 2.99, date: '2026-12-01', station: 'Old' },
        { grade: 'regular', price: 3.19, date: '2026-12-28', station: 'B' },
        { grade: 'diesel', price: 3.89, date: '2026-12-31', station: 'C' },
      ],
      '2026-12-31',
    );
    expect(best.regular).toMatchObject({ station: 'B', price: 3.19 });
    expect(best.diesel?.station).toBe('C');
  });
});

describe('examples installed and running', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  let dataDir = '';
  let server: http.Server;
  let pageUrl = '';
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const install = async (id: string) => {
    const st = (await call('POST', `/extensions/${id}/inspect`)).json() as ExtensionStaged;
    const res = await call('POST', '/extensions/install', {
      token: st.token,
      approve: st.manifest.permissions,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as ExtensionInfo;
  };

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, path.resolve(EXT, '..', 'catalog'));
    seedDemo(db);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-ext-ex-'));
    server = http.createServer((_req, res) =>
      res.end(
        `<script type="application/ld+json">{"@type":"Offer","price":"42.50","priceCurrency":"USD"}</script>`,
      ),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/p`;
    ({ app } = await testApp(
      {
        authDisabled: true,
        bundledExtensionsDir: EXT,
        dataDir,
        extensionsDir: path.join(dataDir, 'extensions'),
      },
      db,
    ));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(async () => {
    await app.close();
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('offers all three, none installed', async () => {
    const list = (await call('GET', '/extensions')).json() as ExtensionInfo[];
    expect(list.map((e) => [e.id, e.installed])).toEqual(
      expect.arrayContaining([
        ['homenet.vlan-devices', false],
        ['homenet.dns-hygiene', false],
        ['homenet.price-lookup', false],
        ['homenet.fuel-prices', false],
      ]),
    );
  });

  it('devices per VLAN: a widget frame served sandboxed', async () => {
    const info = await install('homenet.vlan-devices');
    expect(info.manifest?.contributes.widgets[0]?.id).toBe('per-vlan');
    const res = await app.inject({ method: 'GET', url: '/ext/homenet.vlan-devices/ui/widget.html' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect((await app.inject({ method: 'GET', url: '/ext-sdk/homenet-ui.js' })).statusCode).toBe(200);
  });

  it('DNS hygiene: lint rule and Unbound generator on the demo plan', async () => {
    await install('homenet.dns-hygiene');
    await call('GET', `/lint?siteId=${siteId}`);
    await app.extensions.idle();
    const report = (await call('GET', `/lint?siteId=${siteId}`)).json() as LintReport;
    expect(report.rules.some((r) => r.id === 'homenet.dns-hygiene:names')).toBe(true);
    const exp = await call('POST', '/io/export/homenet.dns-hygiene:unbound', { siteId, options: {} });
    expect(exp.statusCode, exp.body).toBe(200);
    expect(exp.json().files[0].content).toMatch(/local-data: ".+\. IN A \d+\.\d+\.\d+\.\d+"/);
    const ov = await call('POST', '/extensions/homenet.dns-hygiene/overlays/unnamed', { siteId });
    expect(ov.statusCode).toBe(200);
  });

  it('price lookup: off until pages are listed, then records prices', async () => {
    await install('homenet.price-lookup');
    const first = await call('POST', '/extensions/homenet.price-lookup/commands/check', { siteId });
    expect(first.json().message).toMatch(/Add product pages/);
    const item = db
      .select()
      .from(s.catalogItems)
      .all()
      .find((i) => i.model)!;
    const set = await call('PUT', '/extensions/homenet.price-lookup/settings', {
      pages: [`${item.model} | ${pageUrl}`],
      store: 'Test shop',
    });
    expect(set.json().allowedHosts).toEqual(['127.0.0.1']);
    const res = await call('POST', '/extensions/homenet.price-lookup/commands/check', { siteId });
    expect(res.json().message).toBe('Recorded 1 of 1 prices');
    const prices = db.select().from(s.catalogPrices).where(eq(s.catalogPrices.itemId, item.id)).all();
    expect(prices.find((p) => p.store === 'Test shop')).toMatchObject({
      priceCents: 4250,
      currency: 'USD',
      url: pageUrl,
    });
  });

  it('gas prices: the key comes from the environment, is never stored and never seen', async () => {
    const KEY = 'test-places-key-123';
    const hits: Array<{ url: string; key: string | undefined; mask: string | undefined; body: string }> = [];
    const google = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        hits.push({
          url: req.url ?? '',
          key: req.headers['x-goog-api-key'] as string | undefined,
          mask: req.headers['x-goog-fieldmask'] as string | undefined,
          body,
        });
        res.setHeader('content-type', 'application/json');
        // A careless API that echoes the key: it must not reach the extension.
        res.end(JSON.stringify(placesJson(` ${req.headers['x-goog-api-key'] ?? ''}`)));
      });
    });
    await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(google.address() as AddressInfo).port}/v1/`;
    const id = 'homenet.fuel-prices';
    const rpc = (method: string, params: unknown) =>
      call('POST', `/extensions/${id}/ui`, { method: 'rpc', params: { method, params }, siteId });
    try {
      const info = await install(id);
      expect(info.grantedPermissions).toEqual(['network', 'location']);
      expect(info.settings.apiKeyEnv).toBe('HOMENET_EXT_GOOGLE_PLACES_KEY');

      // The key itself, or another server variable, is refused as a setting.
      for (const bad of ['AIzaSyFakeKeyPastedByMistake', 'SESSION_SECRET']) {
        const res = await call('PUT', `/extensions/${id}/settings`, { apiKeyEnv: bad });
        expect(res.statusCode).toBe(400);
        expect(JSON.stringify(res.json())).toMatch(/HOMENET_EXT_/);
      }

      const set = await call('PUT', `/extensions/${id}/settings`, {
        apiKeyEnv: 'HOMENET_EXT_TEST_PLACES',
        endpoint: [base],
        cacheMinutes: 30,
      });
      expect(set.statusCode, set.body).toBe(200);
      expect(set.json().allowedHosts).toEqual(['127.0.0.1']);

      // Not set in the environment: a clear message, and nothing is sent.
      delete process.env.HOMENET_EXT_TEST_PLACES;
      const none = await rpc('search', { place: '80202' });
      expect(none.statusCode).toBeGreaterThanOrEqual(400);
      expect(none.json().error.message).toMatch(/set HOMENET_EXT_TEST_PLACES in the server's environment/);
      expect(hits).toHaveLength(0);

      process.env.HOMENET_EXT_TEST_PLACES = KEY;
      const r = await rpc('search', { lat: 39.75, lng: -104.99 });
      expect(r.statusCode, r.body).toBe(200);
      const v = r.json().value;
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ url: '/v1/places:searchNearby', key: KEY });
      expect(hits[0]!.mask).toContain('places.fuelOptions');
      expect(JSON.parse(hits[0]!.body).locationRestriction.circle.center).toEqual({
        latitude: 39.75,
        longitude: -104.99,
      });
      expect(v.rows.map((x: { id: string }) => x.id)).toEqual(['far', 'near']);
      expect(r.body).not.toContain(KEY);
      expect(v.rows[1].name).toBe('Near Gas ***');

      // The same search again is answered from the cache; a grade change too.
      const again = await rpc('search', { lat: 39.75, lng: -104.99, grade: 'diesel' });
      expect(again.json().value).toMatchObject({ cached: true, grade: 'diesel' });
      expect(hits).toHaveLength(1);

      // Nothing about the key is in what the extension stored.
      const stored = db
        .select()
        .from(s.settings)
        .all()
        .filter((x) => x.scope === `ext:${id}` || x.id.startsWith(`ext:${id}`));
      expect(JSON.stringify(stored)).not.toContain(KEY);

      // The log works without any key.
      const add = await rpc('addPrice', { station: 'Corner Shell', grade: 'regular', price: '3.19 9/10' });
      expect(add.statusCode, add.body).toBe(200);
      const st = (await rpc('status', null)).json().value;
      expect(st.cheapest.regular).toMatchObject({ station: 'Corner Shell', price: 3.199 });
      expect((await rpc('addPrice', { station: 'X', price: '99' })).statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      delete process.env.HOMENET_EXT_TEST_PLACES;
      google.close();
    }
  });
});
