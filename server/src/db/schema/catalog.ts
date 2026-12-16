import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { json, pk, tags, timestamps } from './_helpers.js';

/** Global (not per-site) component catalog. `specs` is validated per category by shared Zod schemas. */
export const catalogItems = sqliteTable(
  'catalog_items',
  {
    id: pk(),
    category: text().notNull(),
    vendor: text(),
    model: text(),
    name: text().notNull(),
    isGeneric: integer({ mode: 'boolean' }).notNull().default(false),
    verifySpecs: integer({ mode: 'boolean' }).notNull().default(false),
    specs: json<Record<string, unknown>>().notNull().default({}),
    rating: integer(),
    image: text(),
    packId: text(),
    /** The item's key inside its pack, so re-importing a pack updates instead of duplicating. */
    packItemKey: text(),
    tags: tags(),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index('catalog_category_idx').on(t.category),
    uniqueIndex('catalog_pack_key_idx').on(t.packId, t.packItemKey),
  ],
);

export const catalogPrices = sqliteTable(
  'catalog_prices',
  {
    id: pk(),
    itemId: text()
      .notNull()
      .references(() => catalogItems.id, { onDelete: 'cascade' }),
    store: text().notNull(),
    priceCents: integer().notNull(),
    currency: text().notNull().default('USD'),
    observedAt: text().notNull(),
    url: text(),
    ...timestamps,
  },
  (t) => [index('catalog_prices_item_idx').on(t.itemId)],
);

export const catalogPacks = sqliteTable('catalog_packs', {
  id: pk(),
  name: text().notNull(),
  version: text(),
  source: text(),
  importedAt: text().notNull(),
  ...timestamps,
});
