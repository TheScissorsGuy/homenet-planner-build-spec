import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { devices } from './inventory.js';
import { sites } from './place.js';
import { pk, timestamps } from './_helpers.js';

export const agents = sqliteTable('agents', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  name: text().notNull(),
  status: text().notNull().default('pending'),
  version: text(),
  lastSeen: text(),
  certFingerprint: text(),
  controlEnabled: integer({ mode: 'boolean' }).notNull().default(false),
  revoked: integer({ mode: 'boolean' }).notNull().default(false),
  ...timestamps,
});

/** Time series. Integer PK (not UUID) since this is high-volume and pruned by retention. */
export const metrics = sqliteTable(
  'metrics',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    deviceId: text().references(() => devices.id, { onDelete: 'cascade' }),
    agentId: text(),
    metric: text().notNull(),
    ts: text().notNull(),
    value: real().notNull(),
  },
  (t) => [index('metrics_lookup_idx').on(t.deviceId, t.metric, t.ts)],
);

export const alerts = sqliteTable(
  'alerts',
  {
    id: pk(),
    siteId: text().references(() => sites.id, { onDelete: 'cascade' }),
    severity: text().notNull().default('warning'),
    source: text().notNull(),
    entityType: text(),
    entityId: text(),
    message: text().notNull(),
    status: text().notNull().default('open'),
    resolvedAt: text(),
    ...timestamps,
  },
  (t) => [index('alerts_status_idx').on(t.status)],
);
