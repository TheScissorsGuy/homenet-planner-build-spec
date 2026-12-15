import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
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

export const firmwareRecords = sqliteTable('firmware_records', {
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
});

export const hardeningChecks = sqliteTable('hardening_checks', {
  id: pk(),
  deviceId: text()
    .notNull()
    .references(() => devices.id, { onDelete: 'cascade' }),
  checkKey: text().notNull(),
  status: text().notNull().default('todo'),
  notes: text(),
  checkedAt: text(),
  ...timestamps,
});

export const complianceControls = sqliteTable('compliance_controls', {
  id: pk(),
  framework: text().notNull(),
  controlKey: text().notNull(),
  title: text().notNull(),
  description: text(),
  evidenceType: text(),
  status: text().notNull().default('todo'),
  notes: text(),
  ...timestamps,
});
