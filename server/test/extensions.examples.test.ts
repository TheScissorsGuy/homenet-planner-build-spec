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
});
