import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { devices, services } from './inventory.js';
import { sites } from './place.js';
import { json, pk, timestamps } from './_helpers.js';

export const certificates = sqliteTable('certificates', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  commonName: text().notNull(),
  sans: json<string[]>().notNull().default([]),
  issuer: text(),
  notBefore: text(),
  notAfter: text(),
  fingerprint: text(),
  serviceId: text().references(() => services.id, { onDelete: 'set null' }),
  deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  source: text().notNull().default('manual'),
  ...timestamps,
});

/** One row per device: the newest version on offer (the installed one lives on the device). */
export const firmwareRecords = sqliteTable(
  'firmware_records',
  {
    id: pk(),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    current: text(),
    latest: text(),
    checkedAt: text(),
    source: text().notNull().default('manual'),
    notes: text(),
    ...timestamps,
  },
  (t) => [uniqueIndex('firmware_records_device_uq').on(t.deviceId)],
);

/** Manual answers to hardening checks, one per device and check (auto checks aren't stored). */
export const hardeningChecks = sqliteTable(
  'hardening_checks',
  {
    id: pk(),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    checkKey: text().notNull(),
    status: text().notNull().default('todo'),
    notes: text(),
    checkedAt: text(),
    ...timestamps,
  },
  (t) => [uniqueIndex('hardening_checks_device_key_uq').on(t.deviceId, t.checkKey)],
);

/**
 * User-defined controls, plus status/notes rows for the built-in baseline's manual controls
 * (same framework and key as the built-in one).
 */
export const complianceControls = sqliteTable('compliance_controls', {
  id: pk(),
  siteId: text().references(() => sites.id, { onDelete: 'cascade' }),
  framework: text().notNull(),
  controlKey: text().notNull(),
  title: text().notNull(),
  description: text(),
  evidenceType: text(),
  status: text().notNull().default('todo'),
  notes: text(),
  ...timestamps,
});

/** MAC addresses seen on the network (pasted lease tables now; agents and integrations later). */
export const macSightings = sqliteTable(
  'mac_sightings',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    mac: text().notNull(),
    ip: text(),
    hostname: text(),
    source: text().notNull().default('manual'),
    firstSeen: text().notNull(),
    lastSeen: text().notNull(),
    seenCount: integer().notNull().default(1),
    /** Known and fine, though not in the inventory (a guest's phone). */
    approved: integer({ mode: 'boolean' }).notNull().default(false),
    note: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('mac_sightings_site_mac_uq').on(t.siteId, t.mac),
    index('mac_sightings_site_idx').on(t.siteId),
  ],
);
