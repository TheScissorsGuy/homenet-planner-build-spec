import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { devices } from './inventory.js';
import { sites } from './place.js';
import { json, pk, tags, timestamps } from './_helpers.js';

export const wikiPages = sqliteTable(
  'wiki_pages',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    slug: text().notNull(),
    body: text().notNull().default(''),
    links: json<Array<{ entityType: string; entityId: string }>>().notNull().default([]),
    tags: tags(),
    ...timestamps,
  },
  (t) => [uniqueIndex('wiki_site_slug_uq').on(t.siteId, t.slug)],
);

export const journalEntries = sqliteTable(
  'journal_entries',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    projectId: text(),
    date: text().notNull(),
    body: text().notNull(),
    ...timestamps,
  },
  (t) => [index('journal_device_idx').on(t.deviceId), index('journal_project_idx').on(t.projectId)],
);

export const incidents = sqliteTable('incidents', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  title: text().notNull(),
  startedAt: text().notNull(),
  endedAt: text(),
  cause: text(),
  fix: text(),
  deviceIds: json<string[]>().notNull().default([]),
  journalEntryId: text(),
  ...timestamps,
});

export const maintenanceWindows = sqliteTable('maintenance_windows', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  title: text().notNull(),
  startsAt: text().notNull(),
  endsAt: text().notNull(),
  muteAlerts: integer({ mode: 'boolean' }).notNull().default(true),
  /** Devices the work touches; empty means the whole site (Phase 15). */
  deviceIds: json<string[]>().notNull().default([]),
  notes: text(),
  ...timestamps,
});

export const contacts = sqliteTable('contacts', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  kind: text().notNull().default('vendor'),
  name: text().notNull(),
  phone: text(),
  email: text(),
  url: text(),
  /** Account/contract reference only — never a password. */
  accountRef: text(),
  plan: text(),
  downMbps: real(),
  upMbps: real(),
  renewalDate: text(),
  remindDays: integer().notNull().default(30),
  callOrder: integer().notNull().default(100),
  notes: text(),
  ...timestamps,
});
