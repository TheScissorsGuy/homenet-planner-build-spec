import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BuildListItem, BuildReport, CatalogListItem, CatalogPack, CatalogPrice } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');

describe('catalog and builds API', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const byKey = (key: string) =>
    db.select().from(s.catalogItems).where(eq(s.catalogItems.packItemKey, key)).get()!;
  const auditCount = () => db.select().from(s.auditEvents).all().length;

  beforeAll(async () => {
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  describe('packs', () => {
    it('loads the built-in packs once and skips them on the next boot', () => {
      const packs = db.select().from(s.catalogPacks).all();
      expect(packs.map((p) => p.id).sort()).toEqual(['core.generic', 'core.homelab']);
      const before = auditCount();
      expect(loadBuiltinPacks(db, CATALOG)).toEqual([]);
      expect(auditCount()).toBe(before);
    });

    it('imports a newer version in place and reports bad specs', async () => {
      const pack = {
        format: 'homenet-catalog-pack',
        formatVersion: 1,
        pack: { id: 'test.pack', name: 'Test', version: '1' },
        items: [
          { key: 'sw', category: 'switch', name: 'Test switch', specs: { poeBudgetW: 60 } },
          { key: 'bad', category: 'switch', name: 'Bad', specs: { poeBudgetW: -1 } },
        ],
      };
      const r1 = (await call('POST', '/catalog/packs/import', pack)).json();
      expect(r1).toMatchObject({ created: 1, updated: 0 });
      expect(r1.errors[0]).toMatch(/^bad: poeBudgetW/);
      const id = byKey('sw').id;
      pack.pack.version = '2';
      pack.items[0]!.specs = { poeBudgetW: 90 };
      const r2 = (await call('POST', '/catalog/packs/import', pack)).json();
      expect(r2).toMatchObject({ created: 0, updated: 1 });
      expect(byKey('sw')).toMatchObject({ id, specs: { poeBudgetW: 90 } });
      expect((await call('POST', '/catalog/packs/import', { format: 'nope' })).statusCode).toBe(400);
    });

    it('exports a pack that imports cleanly', async () => {
      const res = await call('GET', '/catalog/packs/core.homelab/export');
      expect(res.headers['content-disposition']).toContain('core.homelab.catalog.json');
      const pack = res.json<CatalogPack>();
      expect(pack.items.length).toBe(19);
      expect(pack.items.every((i) => i.verifySpecs)).toBe(true);
      const again = (await call('POST', '/catalog/packs/import', pack)).json();
      expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 19 });
    });

    it('deleting a pack keeps items a build still uses', async () => {
      const sw = byKey('sw');
      const b = (await call('POST', '/builds', { siteId, name: 'Uses test pack' })).json<{ id: string }>();
      await call('POST', '/build-items', { buildId: b.id, catalogItemId: sw.id });
      expect((await call('DELETE', '/catalog/packs/test.pack')).statusCode).toBe(204);
      expect(db.select().from(s.catalogItems).where(eq(s.catalogItems.id, sw.id)).get()).toMatchObject({
        packId: null,
      });
      await call('DELETE', `/builds/${b.id}`);
    });
  });

  describe('items and prices', () => {
    it('lists with filters and the latest price', async () => {
      const sw = (await call('GET', '/catalog/items?category=switch')).json<CatalogListItem[]>();
      expect(sw.every((i) => i.category === 'switch')).toBe(true);
      const poe = sw.find((i) => i.packItemKey === 'switch-8-poe')!;
      expect(poe.latestPriceCents).toBe(15000);
      const q = (await call('GET', '/catalog/items?q=mikrotik')).json<CatalogListItem[]>();
      expect(q.map((i) => i.model)).toEqual(expect.arrayContaining(['CRS305-1G-4S+IN', 'CRS310-8G+2S+IN']));
      const ids = `${poe.id},${q[0]!.id}`;
      expect((await call('GET', `/catalog/items?ids=${ids}`)).json()).toHaveLength(2);
    });

    it('validates specs by category on create and update', async () => {
      const bad = await call('POST', '/catalog/items', {
        category: 'ups',
        name: 'UPS',
        specs: { va: 'lots' },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.message).toMatch(/va/);
      const ok = await call('POST', '/catalog/items', {
        category: 'ups',
        name: 'My UPS',
        specs: { va: 1000, capacityW: 600, batteryWh: '' },
      });
      expect(ok.statusCode).toBe(201);
      const item = ok.json<{ id: string; specs: object }>();
      expect(item.specs).toEqual({ va: 1000, capacityW: 600 });
      expect((await call('PATCH', `/catalog/items/${item.id}`, { specs: { va: -1 } })).statusCode).toBe(400);
      // Changing the category re-validates the existing specs against the new one.
      expect((await call('PATCH', `/catalog/items/${item.id}`, { category: 'nope' })).statusCode).toBe(400);
    });

    it('keeps a price history, newest observation wins', async () => {
      const item = (await call('POST', '/catalog/items', { category: 'tool', name: 'Crimper' })).json<{
        id: string;
      }>();
      await call('POST', '/catalog/prices', {
        itemId: item.id,
        store: 'A',
        priceCents: 3000,
        observedAt: '2026-11-01',
      });
      await call('POST', '/catalog/prices', {
        itemId: item.id,
        store: 'B',
        priceCents: 2500,
        observedAt: '2026-12-01',
      });
      const hist = (await call('GET', `/catalog/prices?itemId=${item.id}`)).json<CatalogPrice[]>();
      expect(hist.map((p) => p.store)).toEqual(['B', 'A']);
      const one = (await call('GET', `/catalog/items/${item.id}`)).json<CatalogListItem>();
      expect(one.latestPriceCents).toBe(2500);
    });

    it('refuses to delete an item a build uses; duplicates detach from the pack', async () => {
      const cam = byKey('cam-poe-4k');
      expect((await call('DELETE', `/catalog/items/${cam.id}`)).statusCode).toBe(409);
      const copy = (await call('POST', `/catalog/items/${cam.id}/duplicate`)).json<CatalogListItem>();
      expect(copy).toMatchObject({ name: `${cam.name} (copy)`, packId: null, specs: cam.specs });
      expect((await call('DELETE', `/catalog/items/${copy.id}`)).statusCode).toBe(204);
    });
  });

  describe('builds', () => {
    const demo = (name: string) => db.select().from(s.builds).where(eq(s.builds.name, name)).get()!;

    it('lists the demo builds with counts and cost', async () => {
      const list = (await call('GET', `/builds?siteId=${siteId}`)).json<BuildListItem[]>();
      const garage = list.find((b) => b.name === 'Garage cameras')!;
      expect(garage.itemCount).toBe(10);
      // 150 + 4×90 + 250 + 2×170 + 160 + 12 (USD)
      expect(garage.costCents).toBe(127200);
    });

    it('reports totals and plain-English findings for a design build', async () => {
      const r = (await call('GET', `/builds/${demo('Garage cameras').id}/report`)).json<BuildReport>();
      expect(r.lines).toHaveLength(6);
      expect(r.owned).toEqual([]);
      expect(r.totals.poe).toMatchObject({ budgetW: 120, drawW: 28, devices: 4 });
      const rules = r.findings.map((f) => f.ruleId);
      expect(rules).toContain('storage.bays'); // 2 drives, 1 NVR bay
      expect(rules).toContain('iot.cloud-vlan'); // cloud plug on the no-internet VLAN
      expect(r.findings.find((f) => f.ruleId === 'iot.cloud-vlan')!.message).toMatch(/VLAN 41/);
      expect(r.findings[0]!.severity).toBe('error');
    });

    it('checks an upgrade build against what is owned, minus what it replaces', async () => {
      const r = (await call('GET', `/builds/${demo('10G core upgrade').id}/report`)).json<BuildReport>();
      const core = r.owned.find((o) => o.name === 'sw-core')!;
      expect(core.replacedBy).not.toBeNull();
      expect(r.owned.filter((o) => o.replacedBy)).toHaveLength(1);
      expect(r.baseline).not.toBeNull();
      // Two DACs need four SFP cages; the aggregation switch, NIC and owned gear have more.
      expect(r.findings.some((f) => f.ruleId === 'sfp.fit' && f.severity !== 'info')).toBe(false);
      // The thermostat on the no-internet VLAN is an existing problem, listed after the new ones.
      const old = r.findings.find((f) => f.ruleId === 'iot.cloud-vlan')!;
      expect(old.preexisting).toBe(true);
      expect(r.findings.at(-1)).toBe(old);
      // The rack UPS carries the rack, not the TV and desktop elsewhere in the house.
      expect(r.totals.ups.loadMaxW).toBeLessThan(r.totals.powerMaxW / 2);
      expect(r.totals.ups.capacityW).toBe(1000);
      expect(r.totals.ups.runtimeMin).toBeGreaterThan(0);
    });

    it('clones a build with its lines, and deleting it removes the lines', async () => {
      const src = demo('Garage cameras');
      const copy = (await call('POST', `/builds/${src.id}/clone`, {})).json<{ id: string; name: string }>();
      expect(copy.name).toBe('Garage cameras (copy)');
      const lines = (await call('GET', `/build-items?buildId=${copy.id}`)).json<unknown[]>();
      expect(lines).toHaveLength(6);
      expect((await call('DELETE', `/builds/${copy.id}`)).statusCode).toBe(204);
      expect(db.select().from(s.buildItems).where(eq(s.buildItems.buildId, copy.id)).all()).toEqual([]);
    });

    it('rejects lines that point at another site', async () => {
      const other = (await call('POST', '/sites', { name: 'Cabin' })).json<{ id: string }>();
      const rack = (await call('POST', '/racks', { siteId: other.id, name: 'Cabin rack', uHeight: 6 })).json<{
        id: string;
      }>();
      const res = await call('POST', '/build-items', {
        buildId: demo('Garage cameras').id,
        catalogItemId: byKey('switch-8-poe').id,
        rackId: rack.id,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toMatch(/rack is on another site/);
    });

    it('merges option patches and exports Markdown and CSV', async () => {
      const b = demo('Garage cameras');
      const p = (await call('PATCH', `/builds/${b.id}`, { options: { poeWarnPct: 70 } })).json();
      expect(p.options).toEqual({ upsRuntimeTargetMin: 10, poeWarnPct: 70 });
      const md = await call('GET', `/builds/${b.id}/export?format=md`);
      expect(md.headers['content-type']).toContain('text/markdown');
      expect(md.body).toContain('# Garage cameras');
      expect(md.body).toContain('## Compatibility');
      const csv = await call('GET', `/builds/${b.id}/export?format=csv`);
      expect(csv.headers['content-disposition']).toContain('garage-cameras.csv');
      expect(csv.body.split('\n')[0]).toBe(
        'Category,Item,Vendor,Model,Qty,Unit price,Line total,Verify specs,Notes',
      );
    });

    it('builds and lines are audited and searchable', async () => {
      const hits = (await call('GET', `/search?siteId=${siteId}&q=Garage`)).json<
        Array<{ entityType: string }>
      >();
      expect(hits.some((h) => h.entityType === 'build')).toBe(true);
      const items = (await call('GET', `/search?siteId=${siteId}&q=MikroTik`)).json<
        Array<{ entityType: string }>
      >();
      expect(items.some((h) => h.entityType === 'catalog_item')).toBe(true);
    });
  });
});
