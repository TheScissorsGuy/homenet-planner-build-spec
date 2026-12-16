/** Catalog (§6.1): items with typed specs, manual price history, and pack import/export. */
import { and, asc, desc, eq, inArray, like, or, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  validateSpecs,
  zCatalogItemCreate,
  zCatalogItemUpdate,
  zCatalogPriceCreate,
  zCatalogPriceUpdate,
  zCatalogQuery,
  zIdParams,
  zItemQuery,
  type CatalogListItem,
  type CatalogPackRow,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { registerCrud, getOrThrow } from '../core/crud.js';
import { badRequest, conflict } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { exportPack, importPackJson } from '../core/catalog-packs.js';

type ItemRow = typeof s.catalogItems.$inferSelect;

/** Latest observed price per item (by observedAt, then entry time). */
export function latestPrices(
  db: Db,
  itemIds?: string[],
): Map<string, { priceCents: number; currency: string }> {
  const q = db.select().from(s.catalogPrices);
  const rows = (itemIds ? q.where(inArray(s.catalogPrices.itemId, itemIds)) : q)
    .orderBy(asc(s.catalogPrices.observedAt), asc(s.catalogPrices.createdAt))
    .all();
  const out = new Map<string, { priceCents: number; currency: string }>();
  for (const p of rows) out.set(p.itemId, { priceCents: p.priceCents, currency: p.currency });
  return out;
}

const withPrice = (rows: ItemRow[], prices: ReturnType<typeof latestPrices>): CatalogListItem[] =>
  rows.map((r) => ({
    ...(r as unknown as CatalogListItem),
    latestPriceCents: prices.get(r.id)?.priceCents ?? null,
    latestCurrency: prices.get(r.id)?.currency ?? null,
  }));

function checkSpecs(category: string, specs: unknown) {
  const v = validateSpecs(category, specs);
  if (!v.ok) throw badRequest(`Some specs are invalid: ${v.errors.join('; ')}`, v.errors);
  return v.specs;
}

/** Items in a build or on a BOM can't be deleted; detach them from devices otherwise. */
function assertItemUnused(m: Mutator, id: string) {
  const inBuild = m.tx
    .select({ id: s.buildItems.id })
    .from(s.buildItems)
    .where(eq(s.buildItems.catalogItemId, id))
    .get();
  const onBom = m.tx
    .select({ id: s.bomLines.id })
    .from(s.bomLines)
    .where(eq(s.bomLines.catalogItemId, id))
    .get();
  if (inBuild || onBom) throw conflict('This item is used in a build or project; remove it there first.');
}

function deleteItem(m: Mutator, id: string) {
  assertItemUnused(m, id);
  for (const d of m.tx
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(eq(s.devices.catalogItemId, id))
    .all())
    m.update('device', d.id, { catalogItemId: null });
  for (const p of m.tx
    .select({ id: s.catalogPrices.id })
    .from(s.catalogPrices)
    .where(eq(s.catalogPrices.itemId, id))
    .all())
    m.delete('catalog_price', p.id);
  m.delete('catalog_item', id);
}

export async function catalogRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/catalog/items', { schema: { tags: ['Catalog'], querystring: zCatalogQuery } }, async (req) => {
    const { category, q, packId, ids } = req.query;
    const where: SQL[] = [];
    if (category) where.push(eq(s.catalogItems.category, category));
    if (packId) where.push(eq(s.catalogItems.packId, packId));
    if (ids) where.push(inArray(s.catalogItems.id, ids.split(',').filter(Boolean)));
    if (q?.trim()) {
      const pat = `%${q.trim().replace(/[%_]/g, '')}%`;
      where.push(
        or(
          like(s.catalogItems.name, pat),
          like(s.catalogItems.vendor, pat),
          like(s.catalogItems.model, pat),
        )!,
      );
    }
    const rows = app.db
      .select()
      .from(s.catalogItems)
      .where(where.length ? and(...where) : undefined)
      .orderBy(asc(s.catalogItems.category), desc(s.catalogItems.isGeneric), asc(s.catalogItems.name))
      .all();
    return withPrice(rows, latestPrices(app.db));
  });

  r.get('/catalog/items/:id', { schema: { tags: ['Catalog'], params: zIdParams } }, async (req) => {
    const row = getOrThrow<ItemRow>(app.db, 'catalog_item', req.params.id);
    const usedInBuilds = app.db
      .selectDistinct({ id: s.builds.id, name: s.builds.name })
      .from(s.buildItems)
      .innerJoin(s.builds, eq(s.builds.id, s.buildItems.buildId))
      .where(eq(s.buildItems.catalogItemId, row.id))
      .all();
    const devices = app.db
      .select({ id: s.devices.id, name: s.devices.name })
      .from(s.devices)
      .where(eq(s.devices.catalogItemId, row.id))
      .all();
    return { ...withPrice([row], latestPrices(app.db, [row.id]))[0]!, usedInBuilds, devices };
  });

  r.post(
    '/catalog/items',
    { schema: { tags: ['Catalog'], body: zCatalogItemCreate } },
    async (req, reply) => {
      const body = req.body;
      const specs = checkSpecs(body.category, body.specs);
      const row = mutate(app.db, { actor: req.actor }, (m) =>
        m.create('catalog_item', { ...body, specs, packId: null, packItemKey: null }),
      );
      return reply.code(201).send(row);
    },
  );

  r.patch(
    '/catalog/items/:id',
    { schema: { tags: ['Catalog'], params: zIdParams, body: zCatalogItemUpdate } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => {
        const cur = m.require<ItemRow>('catalog_item', req.params.id);
        const patch: Record<string, unknown> = { ...req.body };
        if (req.body.specs !== undefined || req.body.category !== undefined)
          patch.specs = checkSpecs(req.body.category ?? cur.category, req.body.specs ?? cur.specs);
        return m.update('catalog_item', req.params.id, patch);
      }),
  );

  /** Copy an item as the user's own (no pack), e.g. to tweak a pack item without a re-import undoing it. */
  r.post(
    '/catalog/items/:id/duplicate',
    { schema: { tags: ['Catalog'], params: zIdParams } },
    async (req, reply) => {
      const row = mutate(app.db, { actor: req.actor }, (m) => {
        const cur = m.require<ItemRow>('catalog_item', req.params.id);
        const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = cur;
        return m.create('catalog_item', {
          ...rest,
          name: `${cur.name} (copy)`,
          packId: null,
          packItemKey: null,
        });
      });
      return reply.code(201).send(row);
    },
  );

  r.delete('/catalog/items/:id', { schema: { tags: ['Catalog'], params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => deleteItem(m, req.params.id));
    return reply.code(204).send();
  });

  registerCrud(app, {
    entity: 'catalog_price',
    path: '/catalog/prices',
    tag: 'Catalog',
    create: zCatalogPriceCreate,
    update: zCatalogPriceUpdate,
    listQuery: zItemQuery,
    listWhere: (q) => eq(s.catalogPrices.itemId, q.itemId),
    orderBy: [desc(s.catalogPrices.observedAt), desc(s.catalogPrices.createdAt)],
    beforeCreate: (m, d) => {
      m.require('catalog_item', d.itemId);
      return d;
    },
  });

  // ---- packs ----
  r.get('/catalog/packs', { schema: { tags: ['Catalog'] } }, async () => {
    const counts = new Map<string, number>();
    for (const i of app.db.select({ packId: s.catalogItems.packId }).from(s.catalogItems).all())
      counts.set(i.packId ?? 'local', (counts.get(i.packId ?? 'local') ?? 0) + 1);
    const packs = app.db
      .select()
      .from(s.catalogPacks)
      .orderBy(asc(s.catalogPacks.name))
      .all()
      .map((p): CatalogPackRow => ({ ...p, itemCount: counts.get(p.id) ?? 0 }));
    return { packs, localItems: counts.get('local') ?? 0 };
  });

  r.post('/catalog/packs/import', { schema: { tags: ['Catalog'], body: z.unknown() } }, async (req) =>
    importPackJson(app.db, req.body, req.actor),
  );

  /** Export a pack as JSON; the id "local" exports the items you added yourself. */
  r.get(
    '/catalog/packs/:id/export',
    { schema: { tags: ['Catalog'], params: zIdParams } },
    async (req, reply) => {
      const id = req.params.id === 'local' ? null : req.params.id;
      if (id) getOrThrow(app.db, 'catalog_pack', id);
      const pack = exportPack(app.db, id);
      return reply
        .header('content-disposition', `attachment; filename="${pack.pack.id}.catalog.json"`)
        .send(pack);
    },
  );

  /** Remove a pack: unused items go; items a build still uses stay as your own items. */
  r.delete('/catalog/packs/:id', { schema: { tags: ['Catalog'], params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => {
      m.require('catalog_pack', req.params.id);
      for (const it of m.tx
        .select({ id: s.catalogItems.id })
        .from(s.catalogItems)
        .where(eq(s.catalogItems.packId, req.params.id))
        .all()) {
        try {
          assertItemUnused(m, it.id);
          deleteItem(m, it.id);
        } catch {
          m.update('catalog_item', it.id, { packId: null, packItemKey: null });
        }
      }
      m.delete('catalog_pack', req.params.id);
    });
    return reply.code(204).send();
  });
}
