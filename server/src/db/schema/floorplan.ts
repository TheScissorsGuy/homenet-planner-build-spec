/**
 * Floor Planner geometry (§6.4). Coordinates are mm on a site-wide plan shared by all floors (y down).
 * Rooms keep their outline on `rooms.polygon`; devices, racks and outlets keep posX/posY in their room's
 * floor coordinates; conduits and cable routes live in inventory.ts.
 */
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { floors, sites } from './place.js';
import { json, pk, timestamps } from './_helpers.js';

type Point = [number, number];

/** A straight wall from a to b. The material drives the Wi-Fi simulation (Phase 8). */
export const walls = sqliteTable(
  'walls',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    floorId: text()
      .notNull()
      .references(() => floors.id, { onDelete: 'cascade' }),
    a: json<Point>().notNull(),
    b: json<Point>().notNull(),
    thicknessMm: integer().notNull().default(120),
    material: text().notNull().default('drywall'),
    heightMm: integer(),
    ...timestamps,
  },
  (t) => [index('walls_floor_idx').on(t.floorId)],
);

/** A door, window or plain opening in a wall, centred offsetMm from the wall's `a` end. */
export const openings = sqliteTable(
  'openings',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    wallId: text()
      .notNull()
      .references(() => walls.id, { onDelete: 'cascade' }),
    kind: text().notNull().default('door'),
    offsetMm: real().notNull(),
    widthMm: integer().notNull().default(810),
    ...timestamps,
  },
  (t) => [index('openings_wall_idx').on(t.wallId)],
);

/** A vertical path between floors (riser sleeve, chase) at one (x, y) on every floor it spans. */
export const risers = sqliteTable(
  'risers',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    kind: text().notNull().default('riser'),
    x: real().notNull(),
    y: real().notNull(),
    bottomFloorId: text()
      .notNull()
      .references(() => floors.id, { onDelete: 'cascade' }),
    topFloorId: text()
      .notNull()
      .references(() => floors.id, { onDelete: 'cascade' }),
    innerDiameterMm: real(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('risers_site_idx').on(t.siteId)],
);

/** Lines drawn on a floor that aren't walls: power runs (to keep data away from) and ceiling paths. */
export const planPaths = sqliteTable(
  'plan_paths',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    floorId: text()
      .notNull()
      .references(() => floors.id, { onDelete: 'cascade' }),
    kind: text().notNull().default('power'),
    name: text(),
    points: json<Point[]>().notNull(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('plan_paths_floor_idx').on(t.floorId)],
);
