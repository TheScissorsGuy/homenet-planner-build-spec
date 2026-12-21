import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type {
  AgentConfig,
  AgentReport,
  BackupCopy,
  JobParams,
  JobResult,
  PlaybookRunState,
} from '@homenet/shared';
import { devices } from './inventory.js';
import { sites } from './place.js';
import { json, pk, timestamps } from './_helpers.js';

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
  /** The agent's Ed25519 public key (base64, raw 32 bytes). The server holds no agent secret. */
  publicKey: text(),
  hostname: text(),
  platform: text(),
  arch: text(),
  config: json<AgentConfig>(),
  /** Auto-fill items the user chose to ignore (their stable keys). */
  autofillIgnored: json<string[]>().notNull().default([]),
  ...timestamps,
});

/**
 * The agent's latest report, kept apart from `agents` so the audited row stays small: reports are
 * observations (like MAC sightings), not plan edits, and aren't audited.
 */
export const agentState = sqliteTable('agent_state', {
  agentId: text()
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  report: json<AgentReport>(),
  reportAt: text(),
});

/** One-time pairing codes. Only a hash of the code is stored. */
export const agentPairings = sqliteTable('agent_pairings', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  name: text(),
  codeHash: text().notNull().unique(),
  expiresAt: text().notNull(),
  usedAt: text(),
  agentId: text(),
  createdBy: text(),
  ...timestamps,
});

/** Work handed to agents: iperf3, traceroute and speed tests. */
export const agentJobs = sqliteTable(
  'agent_jobs',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    agentId: text()
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    kind: text().notNull(),
    params: json<JobParams>().notNull(),
    /** queued → sent → done | failed | expired */
    status: text().notNull().default('queued'),
    result: json<JobResult>(),
    /** Jobs that belong together (an iperf3 server and its client). */
    groupId: text(),
    /** The other end of a throughput test. */
    peerAgentId: text(),
    /** Don't hand out before this (a client waits for its server to start). */
    notBefore: text(),
    requestedBy: text(),
    sentAt: text(),
    finishedAt: text(),
    ...timestamps,
  },
  (t) => [
    index('agent_jobs_agent_idx').on(t.agentId, t.status),
    index('agent_jobs_site_idx').on(t.siteId, t.kind),
  ],
);

/** Hourly rollups of `metrics`, kept longer than the raw samples. */
export const metricRollups = sqliteTable(
  'metric_rollups',
  {
    agentId: text().notNull(),
    deviceId: text(),
    metric: text().notNull(),
    hour: text().notNull(),
    avg: real().notNull(),
    min: real().notNull(),
    max: real().notNull(),
    count: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.metric, t.hour] }),
    index('metric_rollups_device_idx').on(t.deviceId, t.metric, t.hour),
  ],
);

/** WAN probe results, one row per agent report with the probe on. */
export const wanSamples = sqliteTable(
  'wan_samples',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    agentId: text().notNull(),
    ts: text().notNull(),
    loss: real().notNull(),
    rttMs: real(),
  },
  (t) => [index('wan_samples_site_idx').on(t.siteId, t.ts)],
);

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
  (t) => [
    index('metrics_lookup_idx').on(t.deviceId, t.metric, t.ts),
    index('metrics_agent_idx').on(t.agentId, t.metric, t.ts),
    index('metrics_ts_idx').on(t.ts),
  ],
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

// ---------------------------------------------------------------------------------------------
// Phase 15: control & ops
// ---------------------------------------------------------------------------------------------

/**
 * Hosts an active discovery sweep found that the inventory doesn't know: the approval queue.
 * Observations, like MAC sightings: not audited until approved (which creates a device).
 */
export const discoveredHosts = sqliteTable(
  'discovered_hosts',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    /** The MAC, or `ip:<address>` when the sweep saw no MAC (another subnet). */
    key: text().notNull(),
    mac: text(),
    ip: text(),
    hostname: text(),
    services: json<string[]>().notNull().default([]),
    typeHint: text(),
    agentId: text(),
    firstSeen: text().notNull(),
    lastSeen: text().notNull(),
    seenCount: integer().notNull().default(1),
    /** new → approved | ignored */
    status: text().notNull().default('new'),
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('discovered_hosts_site_key_uq').on(t.siteId, t.key),
    index('discovered_hosts_status_idx').on(t.siteId, t.status),
  ],
);

/** What to pull a device's config from, and which agent pulls it. Holds no secret (§1). */
export const configTargets = sqliteTable(
  'config_targets',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    preset: text().notNull().default('ssh'),
    method: text().notNull(),
    /** Not a foreign key: agents aren't in site backups, so a restored target may name none. */
    agentId: text(),
    host: text().notNull().default(''),
    port: integer().notNull().default(22),
    command: text().notNull().default(''),
    path: text().notNull().default(''),
    /** A key in the agent host's credentials file, never the secret itself. */
    credentialRef: text().notNull().default(''),
    everyHours: integer().notNull().default(24),
    ignore: json<string[]>().notNull().default([]),
    mask: json<string[]>().notNull().default([]),
    enabled: integer({ mode: 'boolean' }).notNull().default(true),
    /** SSH host key / TLS certificate SHA-256, pinned on the first successful pull. */
    fingerprint: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('config_targets_site_idx').on(t.siteId), index('config_targets_device_idx').on(t.deviceId)],
);

/**
 * Pull status per target: observations, kept apart from the audited target row (like agent_state).
 */
export const configTargetState = sqliteTable('config_target_state', {
  targetId: text()
    .primaryKey()
    .references(() => configTargets.id, { onDelete: 'cascade' }),
  lastAttemptAt: text(),
  lastSuccessAt: text(),
  lastChangeAt: text(),
  lastJobId: text(),
  /** ok | unchanged | failed | pending */
  lastStatus: text(),
  lastError: text(),
});

/** Stored config versions: one row per change (an unchanged pull only touches the state row). */
export const configVersions = sqliteTable(
  'config_versions',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    targetId: text()
      .notNull()
      .references(() => configTargets.id, { onDelete: 'cascade' }),
    deviceId: text(),
    pulledAt: text().notNull(),
    /** sha256 of the normalized text (volatile lines dropped). */
    hash: text().notNull(),
    /** The masked config as pulled. */
    content: text().notNull(),
    bytes: integer().notNull(),
    lines: integer().notNull(),
    added: integer().notNull().default(0),
    removed: integer().notNull().default(0),
    /** Inside a maintenance window covering the device (so no alert). */
    expected: integer({ mode: 'boolean' }).notNull().default(false),
    windowId: text(),
    jobId: text(),
  },
  (t) => [index('config_versions_target_idx').on(t.targetId, t.pulledAt)],
);

/** Where a device's or service's backups go, for 3-2-1 coverage. */
export const backupPlans = sqliteTable(
  'backup_plans',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    subjectType: text().notNull(),
    subjectId: text().notNull(),
    copies: json<BackupCopy[]>().notNull().default([]),
    schedule: text().notNull().default(''),
    maxAgeHours: integer().notNull().default(26),
    /** Not a foreign key, as for config targets. */
    watchAgentId: text(),
    watchName: text(),
    lastRunAt: text(),
    restoreTestedAt: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('backup_plans_site_idx').on(t.siteId), index('backup_plans_subject_idx').on(t.subjectId)],
);

/** A run of the power-loss playbook (shutdown or boot), advanced by the monitor loop. */
export const playbookRuns = sqliteTable(
  'playbook_runs',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    kind: text().notNull(),
    mode: text().notNull(),
    /** running → done | cancelled */
    status: text().notNull().default('running'),
    /** manual | ups */
    trigger: text().notNull().default('manual'),
    state: json<PlaybookRunState>().notNull(),
    startedBy: text(),
    startedAt: text().notNull(),
    finishedAt: text(),
    ...timestamps,
  },
  (t) => [index('playbook_runs_site_idx').on(t.siteId, t.startedAt)],
);

/**
 * An integration (Phase 16): which system, which agent fetches from it, and the name of the
 * credential in that agent host's credentials.json. Holds no secret (§1).
 */
export const integrations = sqliteTable(
  'integrations',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    /** A built-in kind, or `ext:<extensionId>:<id>` for one an extension contributes. */
    kind: text().notNull(),
    name: text().notNull(),
    /** The plan device it's about (the firewall, switch, hypervisor, NUT host…). */
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    /** Not a foreign key: agents aren't in site backups. */
    agentId: text(),
    transport: text().notNull().default('https'),
    host: text().notNull().default(''),
    port: integer().notNull().default(0),
    /** A key in the agent host's credentials file, never the secret itself. */
    credentialRef: text().notNull().default(''),
    options: json<Record<string, string>>().notNull().default({}),
    /** Minutes between syncs; 0 = on request only. */
    everyMin: integer().notNull().default(60),
    enabled: integer({ mode: 'boolean' }).notNull().default(true),
    /** TLS certificate / SSH host key SHA-256, pinned on the first successful fetch. */
    fingerprint: text(),
    /** Proposal ids someone chose to ignore; they stay hidden on later syncs. */
    ignored: json<string[]>().notNull().default([]),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('integrations_site_idx').on(t.siteId)],
);

/**
 * The latest sync of each integration: status and the normalized data (never the raw responses).
 * Observations, kept apart from the audited row like config_target_state.
 */
export const integrationState = sqliteTable('integration_state', {
  integrationId: text()
    .primaryKey()
    .references(() => integrations.id, { onDelete: 'cascade' }),
  lastAttemptAt: text(),
  lastSuccessAt: text(),
  lastJobId: text(),
  /** ok | failed | pending */
  lastStatus: text(),
  lastError: text(),
  /** IntegrationData from the last successful sync. */
  data: json<unknown>(),
  dataAt: text(),
  /** pasted | agent | extension */
  dataSource: text(),
});

/**
 * Radio link quality per sync (Zigbee LQI, Z-Wave dBm, Thread LQ 0–3: `value` is in the mesh's
 * own unit), for trends on device pages. Kept 90 days; a pair is stored once, a < b.
 */
export const meshLinkSamples = sqliteTable(
  'mesh_link_samples',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    aDeviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    bDeviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    protocol: text().notNull(),
    at: text().notNull(),
    value: real().notNull(),
  },
  (t) => [
    index('mesh_link_samples_a_idx').on(t.aDeviceId, t.at),
    index('mesh_link_samples_b_idx').on(t.bDeviceId, t.at),
    index('mesh_link_samples_at_idx').on(t.at),
  ],
);
