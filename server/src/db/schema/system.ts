import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { json, pk, timestamps } from './_helpers.js';

export const users = sqliteTable('users', {
  id: pk(),
  username: text().notNull().unique(),
  displayName: text(),
  passwordHash: text().notNull(),
  role: text().notNull().default('viewer'),
  disabled: integer({ mode: 'boolean' }).notNull().default(false),
  ...timestamps,
});

/** Session id is the SHA-256 of the cookie token, so a DB leak can't be replayed. */
export const sessions = sqliteTable('sessions', {
  id: text().primaryKey(),
  userId: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: text().notNull(),
  createdAt: text().notNull(),
});

export const apiTokens = sqliteTable('api_tokens', {
  id: pk(),
  userId: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  tokenHash: text().notNull(),
  scopes: json<string[]>().notNull().default([]),
  lastUsedAt: text(),
  expiresAt: text(),
  ...timestamps,
});

export const webhooks = sqliteTable('webhooks', {
  id: pk(),
  name: text().notNull(),
  url: text().notNull(),
  events: json<string[]>().notNull().default([]),
  enabled: integer({ mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

export const extensions = sqliteTable('extensions', {
  id: text().primaryKey(),
  version: text().notNull(),
  enabled: integer({ mode: 'boolean' }).notNull().default(false),
  manifest: json<Record<string, unknown>>().notNull(),
  settings: json<Record<string, unknown>>().notNull().default({}),
  grantedPermissions: json<string[]>().notNull().default([]),
  /** installed (files copied into the data volume), bundled or dev (used in place from `path`). */
  source: text().notNull().default('installed'),
  /** Folder holding the extension's files. */
  path: text(),
  /** Why it was disabled (a crash, timeouts) or why it can't load. */
  lastError: text(),
  ...timestamps,
});

/** Key/value settings. scope = "global" or a site id. */
export const settings = sqliteTable('settings', {
  id: text().primaryKey(), // `${scope}:${key}`
  scope: text().notNull(),
  key: text().notNull(),
  value: json<unknown>().notNull(),
  updatedAt: text().notNull(),
});

export const savedViews = sqliteTable('saved_views', {
  id: pk(),
  userId: text(),
  page: text().notNull(),
  name: text().notNull(),
  state: json<Record<string, unknown>>().notNull(),
  ...timestamps,
});

/** Every write through mutate() lands here with full before/after rows. */
export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: pk(),
    ts: text().notNull(),
    actorId: text(),
    actorName: text().notNull(),
    siteId: text(),
    branchId: text().notNull().default('main'),
    entityType: text().notNull(),
    entityId: text().notNull(),
    op: text().notNull(),
    before: json<Record<string, unknown>>(),
    after: json<Record<string, unknown>>(),
    changedKeys: json<string[]>().notNull().default([]),
    summary: text().notNull(),
    /** Groups the events of one user action (e.g. a decommission touching many rows). */
    txId: text(),
  },
  (t) => [
    index('audit_entity_idx').on(t.entityType, t.entityId),
    index('audit_ts_idx').on(t.ts),
    index('audit_site_idx').on(t.siteId, t.ts),
  ],
);

export const planBranches = sqliteTable('plan_branches', {
  id: pk(),
  siteId: text().notNull(),
  name: text().notNull(),
  description: text(),
  parentBranchId: text().notNull().default('main'),
  /** Audit event id on the parent at branch time, for three-way merges. */
  baseEventId: text(),
  status: text().notNull().default('open'),
  createdBy: text(),
  mergedAt: text(),
  ...timestamps,
});

export const branchChanges = sqliteTable(
  'branch_changes',
  {
    id: pk(),
    branchId: text()
      .notNull()
      .references(() => planBranches.id, { onDelete: 'cascade' }),
    entityType: text().notNull(),
    entityId: text().notNull(),
    op: text().notNull(),
    patch: json<Record<string, unknown>>(),
    ts: text().notNull(),
  },
  (t) => [index('branch_changes_idx').on(t.branchId, t.entityType, t.entityId)],
);

/** Periodic full-plan snapshots, so the timeline scrubber replays from the nearest one. */
export const snapshots = sqliteTable('snapshots', {
  id: pk(),
  siteId: text().notNull(),
  ts: text().notNull(),
  lastEventId: text(),
  data: json<Record<string, unknown>>().notNull(),
});

/**
 * Reusable templates (§10.4): a device with its ports, a site's VLAN set, a rack with its
 * accessories, a build with its lines, or a project with its tasks and BOM. Always kept on main.
 */
export const templates = sqliteTable('templates', {
  id: pk(),
  kind: text().notNull(),
  name: text().notNull(),
  description: text(),
  data: json<Record<string, unknown>>().notNull(),
  ...timestamps,
});
