import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { catalogItems } from './catalog.js';
import { racks, rooms, sites } from './place.js';
import { vlans } from './network.js';
import { json, pk, tags, timestamps } from './_helpers.js';

export const builds = sqliteTable(
  'builds',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** "design" = from scratch, "upgrade" = diffed against current inventory. */
    kind: text().notNull().default('design'),
    shareToken: text(),
    notes: text(),
    /** Per-build compatibility options (UPS runtime target, PoE warning threshold). */
    options: json<Record<string, unknown>>(),
    ...timestamps,
  },
  (t) => [index('builds_site_idx').on(t.siteId)],
);

export const buildItems = sqliteTable(
  'build_items',
  {
    id: pk(),
    buildId: text()
      .notNull()
      .references(() => builds.id, { onDelete: 'cascade' }),
    catalogItemId: text()
      .notNull()
      .references(() => catalogItems.id),
    qty: integer().notNull().default(1),
    roomId: text().references(() => rooms.id, { onDelete: 'set null' }),
    rackId: text().references(() => racks.id, { onDelete: 'set null' }),
    vlanId: text().references(() => vlans.id, { onDelete: 'set null' }),
    /** Cable lines: run length, overriding the catalog item's length. */
    lengthMm: integer(),
    /** For upgrade builds: the existing device this item replaces. */
    replacesDeviceId: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('build_items_build_idx').on(t.buildId)],
);

export const projects = sqliteTable(
  'projects',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    goal: text(),
    status: text().notNull().default('idea'),
    startDate: text(),
    dueDate: text(),
    budgetCents: integer(),
    branchId: text(),
    tags: tags(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('projects_site_idx').on(t.siteId)],
);

export const projectBuilds = sqliteTable(
  'project_builds',
  {
    projectId: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    buildId: text()
      .notNull()
      .references(() => builds.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.buildId] })],
);

export const bomLines = sqliteTable(
  'bom_lines',
  {
    id: pk(),
    projectId: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    catalogItemId: text().references(() => catalogItems.id),
    description: text(),
    qty: integer().notNull().default(1),
    estCostCents: integer(),
    actualCostCents: integer(),
    vendor: text(),
    orderNo: text(),
    url: text(),
    /** planned | ordered | shipped | received | installed | returned */
    status: text().notNull().default('planned'),
    roomId: text(),
    rackId: text(),
    /** The build this line was sent from, if any. */
    buildId: text().references(() => builds.id, { onDelete: 'set null' }),
    orderedAt: text(),
    expectedAt: text(),
    receivedAt: text(),
    /** Install flow: units turned into devices (or used) and units moved to Spares. Receipts are attachments. */
    installedQty: integer().notNull().default(0),
    sparesQty: integer().notNull().default(0),
    installedDeviceIds: json<string[]>().notNull().default([]),
    /** Set on lines pushed from the floor plan's materials take-off, so pushing again updates them. */
    takeoffKey: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('bom_lines_project_idx').on(t.projectId)],
);

export const projectTasks = sqliteTable(
  'project_tasks',
  {
    id: pk(),
    projectId: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    status: text().notNull().default('todo'),
    assigneeUserId: text(),
    startDate: text(),
    dueDate: text(),
    sort: integer().notNull().default(0),
    rollback: text(),
    /** Links to devices/rooms/cables: [{ entityType, entityId }] */
    links: text({ mode: 'json' })
      .$type<Array<{ entityType: string; entityId: string }>>()
      .notNull()
      .default([]),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('project_tasks_project_idx').on(t.projectId)],
);

export const taskDeps = sqliteTable(
  'task_deps',
  {
    taskId: text()
      .notNull()
      .references(() => projectTasks.id, { onDelete: 'cascade' }),
    dependsOnTaskId: text()
      .notNull()
      .references(() => projectTasks.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.dependsOnTaskId] })],
);

/** Files in the data volume (floor plans, photos, receipts), owned polymorphically. */
export const attachments = sqliteTable(
  'attachments',
  {
    id: pk(),
    siteId: text().references(() => sites.id, { onDelete: 'cascade' }),
    ownerType: text().notNull(),
    ownerId: text().notNull(),
    filename: text().notNull(),
    mime: text().notNull(),
    sizeBytes: integer().notNull(),
    path: text().notNull(),
    ...timestamps,
  },
  (t) => [index('attachments_owner_idx').on(t.ownerType, t.ownerId)],
);
