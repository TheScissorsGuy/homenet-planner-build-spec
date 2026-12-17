import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { json, pk, timestamps } from './_helpers.js';

/** A site is an independent plan (home, second home, client). Catalog is shared across sites. */
export const sites = sqliteTable('sites', {
  id: pk(),
  name: text().notNull(),
  address: text(),
  timezone: text(),
  /** Local DNS domain ("lan", "home.arpa"); null = "lan". */
  domain: text(),
  notes: text(),
  ...timestamps,
});

export const floors = sqliteTable(
  'floors',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    level: integer().notNull().default(0),
    elevationMm: integer().notNull().default(0),
    ceilingHeightMm: integer().notNull().default(2440),
    /** Uploaded trace image (path in the data volume) and calibration, used by the floor planner. */
    planImage: text(),
    /** Where the trace image's top-left corner sits on the plan (mm). */
    planImageXMm: real(),
    planImageYMm: real(),
    scalePxPerM: real(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('floors_site_idx').on(t.siteId)],
);

export const rooms = sqliteTable(
  'rooms',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    floorId: text()
      .notNull()
      .references(() => floors.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    kind: text().notNull().default('room'),
    ceilingHeightMm: integer(),
    polygon: json<Array<[number, number]>>(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('rooms_site_idx').on(t.siteId), index('rooms_floor_idx').on(t.floorId)],
);

export const racks = sqliteTable(
  'racks',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    roomId: text().references(() => rooms.id, { onDelete: 'set null' }),
    name: text().notNull(),
    uHeight: integer().notNull().default(12),
    depthMm: integer().notNull().default(600),
    widthIn: integer().notNull().default(19),
    maxWeightG: integer(),
    posX: real(),
    posY: real(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('racks_site_idx').on(t.siteId)],
);
