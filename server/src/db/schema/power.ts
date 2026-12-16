import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { devices } from './inventory.js';
import { rooms, sites } from './place.js';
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
    roomId: text().references(() => rooms.id, { onDelete: 'set null' }),
    /** Position on the room's floor plan (mm). */
    posX: real(),
    posY: real(),
    ...timestamps,
  },
  (t) => [index('outlets_device_idx').on(t.deviceId)],
);
