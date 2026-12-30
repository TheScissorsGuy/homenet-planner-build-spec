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

/**
 * Price watch (Deals): a shop page for a catalog item whose price is checked now and then, when
 * the owner has turned price checks on (they're off by default: the only outbound calls the
 * server makes on its own). A changed price is added to catalog_prices, so the item's price
 * history is the watch's history.
 */
export const priceWatches = sqliteTable(
  'price_watches',
  {
    id: pk(),
    itemId: text()
      .notNull()
      .references(() => catalogItems.id, { onDelete: 'cascade' }),
    store: text().notNull(),
    url: text().notNull(),
    /** Alert when the price is at or below this; null = just keep the history. */
    targetCents: integer(),
    enabled: integer({ mode: 'boolean' }).notNull().default(true),
    lastCheckedAt: text(),
    lastPriceCents: integer(),
    /** ok | error; null before the first check. */
    lastStatus: text(),
    lastError: text(),
    ...timestamps,
  },
  (t) => [index('price_watches_item_idx').on(t.itemId)],
);
