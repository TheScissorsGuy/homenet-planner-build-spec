import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { devices } from './inventory.js';
import { sites } from './place.js';
import type { FamilyReport } from '@homenet/shared';
import { json, pk, tags, timestamps } from './_helpers.js';

type FamilyReportStatus = NonNullable<FamilyReport['status']>;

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

/** "Something not working?" from the family status page; several can share one incident. */
export const familyReports = sqliteTable(
  'family_reports',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    incidentId: text().references(() => incidents.id, { onDelete: 'set null' }),
    problem: text().notNull(),
    who: text(),
    place: text(),
    note: text(),
    /** The device the report came from, matched by its address. */
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    /** What the family page showed at the time. */
    status: json<FamilyReportStatus>(),
    ...timestamps,
  },
  (t) => [
    index('family_reports_site_idx').on(t.siteId),
    index('family_reports_incident_idx').on(t.incidentId),
  ],
);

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

/**
 * Internet connections (backup internet planner): the main one and any backups, what each comes in
 * on, its speed, data allowance and cost, and whether the router fails over to it by itself.
 */
export const wanLinks = sqliteTable(
  'wan_links',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    role: text().notNull().default('primary'),
    kind: text().notNull().default('other'),
    contactId: text().references(() => contacts.id, { onDelete: 'set null' }),
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    downMbps: real(),
    upMbps: real(),
    dataCapGb: real(),
    /** Data used in a month (from the ISP's app), for how long a backup's allowance lasts. */
    usageGb: real(),
    monthlyCostCents: integer(),
    failover: text().notNull().default('automatic'),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('wan_links_site_idx').on(t.siteId)],
);

/**
 * Subscriptions and recurring bills (streaming, cloud storage, camera plans, domains, phone plans):
 * what it costs, how often, when it next renews, who it's with and what it's for. Internet
 * connections keep their cost on wan_links and are counted from there.
 */
export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    category: text().notNull().default('other'),
    status: text().notNull().default('active'),
    contactId: text().references(() => contacts.id, { onDelete: 'set null' }),
    /** The device it's for (a camera's cloud plan, a NAS licence); null if it isn't for one. */
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    costCents: integer(),
    cycle: text().notNull().default('monthly'),
    /** Next renewal, charge or trial end (YYYY-MM-DD). */
    renewsOn: text(),
    autoRenew: integer({ mode: 'boolean' }).notNull().default(true),
    remindDays: integer().notNull().default(7),
    /** How it's paid, as a name ("Joint Visa") — never a card or account number. */
    paidWith: text(),
    /** Where to manage or cancel it. */
    manageUrl: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('subscriptions_site_idx').on(t.siteId)],
);

/**
 * Offers seen for services the household pays for (a carrier's 4-line deal, the ISP's loyalty
 * price, a competitor's flyer), typed in by hand, for the bill check against what's paid now.
 */
export const offers = sqliteTable(
  'offers',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    provider: text(),
    /** A subscription category, or internet. */
    category: text().notNull().default('other'),
    monthlyCents: integer().notNull(),
    /** Activation, installation or equipment cost. */
    upfrontCents: integer(),
    /** How long the offer price lasts (a promo or contract); null = ongoing. */
    termMonths: integer(),
    /** For internet offers: the download speed, to compare with the current plan. */
    downMbps: real(),
    /** The subscription it would replace; null = compare with everything in its category. */
    subscriptionId: text().references(() => subscriptions.id, { onDelete: 'set null' }),
    url: text(),
    validUntil: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('offers_site_idx').on(t.siteId)],
);
