import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { devices } from './inventory.js';
import { racks, rooms, sites } from './place.js';
import { catalogItems } from './catalog.js';
import { pk, timestamps } from './_helpers.js';

export const upses = sqliteTable('ups', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  deviceId: text().references(() => devices.id, { onDelete: 'cascade' }),
  va: integer(),
  watts: integer(),
  batteryWh: real(),
  runtimeTargetMin: integer(),
  nutName: text(),
  ...timestamps,
});

export const pdus = sqliteTable('pdus', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  deviceId: text().references(() => devices.id, { onDelete: 'cascade' }),
  outletCount: integer().notNull().default(8),
  maxAmps: real(),
  ...timestamps,
});

/** An outlet on a UPS, PDU or wall; deviceId is what's plugged into it. */
export const outlets = sqliteTable(
  'outlets',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    sourceType: text().notNull().default('wall'),
    sourceId: text(),
    label: text().notNull(),
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    /** UPS outlets: false for surge-only outlets that don't run on battery. */
    battery: integer({ mode: 'boolean' }).notNull().default(true),
    roomId: text().references(() => rooms.id, { onDelete: 'set null' }),
    /** Position on the room's floor plan (mm). */
    posX: real(),
    posY: real(),
    ...timestamps,
  },
  (t) => [index('outlets_device_idx').on(t.deviceId)],
);

/** A rack accessory that takes space but isn't a device: blank, shelf, cable manager, fan tray. */
export const rackItems = sqliteTable(
  'rack_items',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    rackId: text()
      .notNull()
      .references(() => racks.id, { onDelete: 'cascade' }),
    kind: text().notNull().default('blank'),
    label: text(),
    catalogItemId: text().references(() => catalogItems.id, { onDelete: 'set null' }),
    rackU: integer().notNull(),
    rackUnits: integer().notNull().default(1),
    rackFace: text().notNull().default('front'),
    depthMm: integer(),
    weightG: integer(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('rack_items_rack_idx').on(t.rackId)],
);
