/**
 * Phase 17: API tokens, webhooks, read-only share links, the kiosk and family status pages, app
 * backups, and the plan tools that both the MCP server and the local AI assistant use.
 *
 * Everything here is pure (no I/O) so it can be unit-tested and shared by server and app.
 */
import { z } from 'zod';
import type { Role } from './enums.js';
import { toPatch } from './schemas/common.js';

// =============================================================================== API tokens

/** Tokens look like `hnp_<43 base64url chars>`; the server keeps only their SHA-256. */
export const TOKEN_PREFIX = 'hnp_';

export const TOKEN_SCOPES = ['read', 'write', 'admin', 'mcp'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const TOKEN_SCOPE_INFO: Record<TokenScope, { label: string; description: string }> = {
  read: { label: 'Read', description: 'GET requests on the API (Viewer).' },
  write: { label: 'Write', description: 'Create, edit and delete plan data (Editor).' },
  admin: { label: 'Admin', description: 'Owner-only routes: users, settings, backups (Owner).' },
  mcp: { label: 'MCP', description: 'Use the /mcp endpoint. Writes from MCP only ever go to a branch.' },
};

const SCOPE_ROLE: Partial<Record<TokenScope, Role>> = { read: 'viewer', write: 'editor', admin: 'owner' };
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

/**
 * The role a token acts with: the highest its scopes grant, never above its user's own role.
 * Null when it grants no API role at all (an MCP-only token).
 */
export function tokenRole(userRole: Role, scopes: readonly string[]): Role | null {
  let best: Role | null = null;
  for (const sc of scopes) {
    const r = SCOPE_ROLE[sc as TokenScope];
    if (r && (!best || RANK[r] > RANK[best])) best = r;
  }
  if (!best) return null;
  return RANK[best] > RANK[userRole] ? userRole : best;
}

export const zApiTokenCreate = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(TOKEN_SCOPES)).min(1).max(TOKEN_SCOPES.length),
  /** Null = never expires. */
  expiresInDays: z.number().int().min(1).max(3650).nullable().default(90),
});
export type ApiTokenCreate = z.infer<typeof zApiTokenCreate>;

export interface ApiTokenView {
  id: string;
  name: string;
  scopes: TokenScope[];
  /** The first characters of the token, to tell them apart. */
  prefix: string;
  userId: string;
  userName: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  expired: boolean;
}

// =============================================================================== webhooks

export const WEBHOOK_EVENTS = [
  'device.created',
  'device.updated',
  'device.deleted',
  'alert.raised',
  'alert.resolved',
  'lint.changed',
  'project.status',
  'branch.merged',
  'backup.finished',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_EVENT_INFO: Record<WebhookEvent, string> = {
  'device.created': 'A device was added (on main)',
  'device.updated': 'A device was edited (on main)',
  'device.deleted': 'A device was deleted (on main)',
  'alert.raised': 'An alert was raised',
  'alert.resolved': 'An alert was resolved',
  'lint.changed': "A site's lint error or warning count changed",
  'project.status': "A project's status changed",
  'branch.merged': 'A plan branch was merged into main',
  'backup.finished': 'An app backup finished (ok or failed)',
};

const zHttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => {
    try {
      const p = new URL(u).protocol;
      return p === 'http:' || p === 'https:';
    } catch {
      return false;
    }
  }, 'Use an http:// or https:// URL');

export const zWebhookCreate = z.object({
  name: z.string().trim().min(1).max(80),
  url: zHttpUrl,
  /** `*` = every event. */
  events: z.array(z.union([z.enum(WEBHOOK_EVENTS), z.literal('*')])).min(1),
  /** Null = events from every site. */
  siteId: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
});
export type WebhookCreate = z.infer<typeof zWebhookCreate>;
export const zWebhookUpdate = toPatch(zWebhookCreate);

export interface WebhookView {
  id: string;
  name: string;
  url: string;
  events: Array<WebhookEvent | '*'>;
  siteId: string | null;
  enabled: boolean;
  lastStatus: 'ok' | 'failed' | null;
  lastAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface WebhookDeliveryView {
  id: string;
  webhookId: string;
  event: string;
  status: 'pending' | 'ok' | 'failed';
  attempts: number;
  responseCode: number | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Waits before the 2nd, 3rd and 4th attempt. After the last, the delivery is failed. */
export const WEBHOOK_RETRY_MS = [10_000, 60_000, 300_000] as const;

export function webhookWants(
  hook: { events: readonly string[]; siteId: string | null; enabled: boolean },
  event: string,
  siteId: string | null,
): boolean {
  if (!hook.enabled) return false;
  if (hook.siteId && siteId && hook.siteId !== siteId) return false;
  return hook.events.includes('*') || hook.events.includes(event);
}

/**
 * The webhook event (if any) for one committed change on main. `before`/`after` are the audit
 * rows (null on create / delete). Returns null for changes webhooks don't announce.
 */
export function webhookEventFor(
  entityType: string,
  op: 'create' | 'update' | 'delete',
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): WebhookEvent | null {
  if (entityType === 'device')
    return `device.${op === 'create' ? 'created' : op === 'update' ? 'updated' : 'deleted'}`;
  if (entityType === 'alert') {
    if (op === 'create' && after?.status !== 'resolved') return 'alert.raised';
    if (op === 'update' && after?.status === 'resolved' && before?.status !== 'resolved')
      return 'alert.resolved';
    return null;
  }
  if (entityType === 'project' && op === 'update' && before && after && before.status !== after.status)
    return 'project.status';
  if (
    entityType === 'plan_branch' &&
    op === 'update' &&
    after?.status === 'merged' &&
    before?.status !== 'merged'
  )
    return 'branch.merged';
  return null;
}

/** lint.changed fires only when errors or warnings move, not on every re-run. */
export function lintChanged(
  prev: { error: number; warning: number } | undefined,
  next: { error: number; warning: number },
): boolean {
  return !prev || prev.error !== next.error || prev.warning !== next.warning;
}

// =============================================================================== share links

export const SHARE_SCOPES = ['site', 'view', 'kiosk'] as const;
export type ShareScope = (typeof SHARE_SCOPES)[number];

/**
 * The views a link can be scoped to: the app page it opens and the API prefixes that page reads.
 * A view link can call only these (GET), plus the few every page needs (SHARE_COMMON_API).
 */
export const SHARE_VIEWS = {
  map: {
    label: 'Network map',
    path: '/network/map',
    api: ['/map', '/devices', '/vlans', '/subnets', '/links', '/interfaces', '/services', '/monitor'],
  },
  racks: {
    label: 'Racks',
    path: '/build/racks',
    api: [
      '/racks',
      '/rack-items',
      '/devices',
      '/interfaces',
      '/links',
      '/patch-panels',
      '/power',
      '/outlets',
      '/ups',
    ],
  },
  floorplan: {
    label: 'Floor plan',
    path: '/build/floor-planner',
    api: [
      '/floorplan',
      '/floors',
      '/rooms',
      '/walls',
      '/openings',
      '/cable-runs',
      '/cable-routes',
      '/devices',
      '/wifi',
    ],
  },
  devices: {
    label: 'Device list',
    path: '/inventory/devices',
    api: ['/devices', '/interfaces', '/links', '/ips', '/services', '/rooms', '/racks'],
  },
  ipplan: {
    label: 'IP plan',
    path: '/network/ip-plan',
    api: ['/subnets', '/ips', '/vlans', '/dhcp-ranges', '/devices', '/ipv6-readiness'],
  },
} as const;
export type ShareView = keyof typeof SHARE_VIEWS;
export const SHARE_VIEW_IDS = Object.keys(SHARE_VIEWS) as ShareView[];

/** Every shared page needs these to draw its shell. */
export const SHARE_COMMON_API = [
  '/sites',
  '/floors',
  '/settings/display',
  // Read-only length defaults the floor plan's Cabling defaults dialog and take-off show.
  '/settings/cabling',
  '/health',
  '/share/me',
  '/catalog',
];

/** Never readable through a share link, whatever its scope. */
export const SHARE_DENIED_API = [
  '/users',
  '/auth',
  '/tokens',
  '/webhooks',
  '/share-links',
  // Saved views belong to a user; a guest has none and mustn't list everyone's.
  '/views',
  '/settings',
  '/audit',
  '/agents',
  '/agent',
  '/app-backups',
  '/assistant',
  '/extensions',
  '/integrations',
  '/ops',
  '/io',
  '/branches',
  '/templates',
  '/attachments',
  '/search',
];
/** Kiosk links read only the status summary. */
export const KIOSK_API = ['/kiosk', '/health', '/share/me', '/settings/display'];

export const zShareLinkCreate = z
  .object({
    siteId: z.string().min(1),
    name: z.string().trim().min(1).max(80),
    scope: z.enum(SHARE_SCOPES),
    view: z
      .enum(SHARE_VIEW_IDS as [ShareView, ...ShareView[]])
      .nullable()
      .default(null),
    expiresInDays: z.number().int().min(1).max(365).default(7),
  })
  .refine((v) => (v.scope === 'view') === !!v.view, {
    message: 'A view link needs a view; other links take none',
    path: ['view'],
  });
export type ShareLinkCreate = z.infer<typeof zShareLinkCreate>;

export interface ShareLinkView {
  id: string;
  siteId: string;
  name: string;
  scope: ShareScope;
  view: ShareView | null;
  prefix: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  uses: number;
  createdAt: string;
  createdBy: string | null;
  active: boolean;
}

/** What an anonymous visitor with a share token learns about it (GET /share/me). */
export interface ShareMe {
  siteId: string;
  siteName: string;
  name: string;
  scope: ShareScope;
  view: ShareView | null;
  path: string;
  expiresAt: string;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * Whether a share link lets its holder make this request. `path` is relative to /api/v1 and
 * without a query string. Share links are read-only, so anything but GET/HEAD is refused.
 */
export function shareAllows(
  link: { scope: ShareScope; view: ShareView | null },
  method: string,
  path: string,
): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (link.scope === 'kiosk') return KIOSK_API.some((p) => under(path, p));
  if (SHARE_COMMON_API.some((p) => under(path, p))) return true;
  if (SHARE_DENIED_API.some((p) => under(path, p))) return false;
  if (link.scope === 'site') return true;
  const v = link.view ? SHARE_VIEWS[link.view] : null;
  return !!v && v.api.some((p) => under(path, p));
}

// =============================================================================== kiosk & family

export const zStatusPageSettings = z.object({
  /** The family page at /status answers anyone on the LAN without a login. Off by default. */
  familyEnabled: z.boolean().default(false),
  familySiteId: z.string().nullable().default(null),
  /** Shown on the family page: who to ask. */
  contact: z.string().trim().max(120).default(''),
  /** "Something not working?" on the family page: reports become incidents (and an alert). */
  familyReports: z.boolean().default(true),
  /** Seconds between refreshes on kiosk and family pages. */
  refreshSec: z.number().int().min(10).max(3600).default(60),
});
export type StatusPageSettings = z.infer<typeof zStatusPageSettings>;

export type FamilyState = 'ok' | 'problem' | 'unknown';
export type FamilyOverall =
  'ok' | 'internet_down' | 'internet_slow' | 'wifi_issue' | 'device_issue' | 'unknown';

export interface FamilyInputs {
  /** The WAN monitor's view, or null with no WAN probe. */
  wan: {
    state: 'up' | 'down' | 'degraded' | 'unknown';
    since: string | null;
    latencyMs: number | null;
  } | null;
  /** Access points in the plan that something monitors (online null = no data). */
  aps: Array<{ name: string; online: boolean | null }>;
  /** The visitor's own device, matched by their IP. */
  device: { name: string; online: boolean | null; problems: string[] } | null;
}

export interface FamilyLine {
  key: 'internet' | 'wifi' | 'device';
  state: FamilyState;
  text: string;
}

export interface FamilyStatus {
  overall: FamilyOverall;
  headline: string;
  lines: FamilyLine[];
}

/**
 * The family page's plain-language answer: Internet OK / ISP down / Wi-Fi issue / your device.
 * The most important problem wins the headline.
 */
export function familyStatus(i: FamilyInputs): FamilyStatus {
  const lines: FamilyLine[] = [];
  const wan = i.wan;
  if (!wan || wan.state === 'unknown')
    lines.push({ key: 'internet', state: 'unknown', text: "We can't tell whether the internet is up." });
  else if (wan.state === 'down')
    lines.push({
      key: 'internet',
      state: 'problem',
      text: 'The internet is down. The provider (ISP) has a problem.',
    });
  else if (wan.state === 'degraded')
    lines.push({
      key: 'internet',
      state: 'problem',
      text: 'The internet is up but slow or dropping some traffic.',
    });
  else lines.push({ key: 'internet', state: 'ok', text: 'The internet is working.' });

  const known = i.aps.filter((a) => a.online !== null);
  const down = known.filter((a) => a.online === false);
  if (!known.length)
    lines.push({ key: 'wifi', state: 'unknown', text: "We can't see the Wi-Fi access points." });
  else if (down.length)
    lines.push({
      key: 'wifi',
      state: 'problem',
      text: `Wi-Fi is down near ${down.map((a) => a.name).join(', ')}. Other rooms may be fine.`,
    });
  else lines.push({ key: 'wifi', state: 'ok', text: 'Wi-Fi is working.' });

  if (i.device) {
    const bad = i.device.online === false || i.device.problems.length > 0;
    lines.push({
      key: 'device',
      state: bad ? 'problem' : i.device.online === null ? 'unknown' : 'ok',
      text: bad
        ? `${i.device.name}: ${i.device.problems[0] ?? 'it looks offline'}.`
        : `This device (${i.device.name}) looks fine.`,
    });
  }

  const st = (k: FamilyLine['key']) => lines.find((l) => l.key === k)?.state;
  let overall: FamilyOverall;
  let headline: string;
  if (wan?.state === 'down') {
    overall = 'internet_down';
    headline = 'Internet is down (ISP problem)';
  } else if (st('wifi') === 'problem') {
    overall = 'wifi_issue';
    headline = 'Wi-Fi problem in part of the house';
  } else if (wan?.state === 'degraded') {
    overall = 'internet_slow';
    headline = 'Internet is slow';
  } else if (st('device') === 'problem') {
    overall = 'device_issue';
    headline = 'The network is fine; the problem is this device';
  } else if (st('internet') === 'ok') {
    overall = 'ok';
    headline = 'Internet OK';
  } else {
    overall = 'unknown';
    headline = "We can't tell right now";
  }
  return { overall, headline, lines };
}

/** The kiosk page: a read-only, glanceable status board. */
export interface KioskStatus {
  siteName: string;
  at: string;
  family: FamilyStatus;
  health: { score: number | null; grade: string | null };
  devices: { online: number; offline: number; unknown: number };
  alerts: Array<{ title: string; severity: string; since: string }>;
  wan: {
    state: string;
    latencyMs: number | null;
    lossPct: number | null;
    uptimePct24h: number | null;
  } | null;
  ups: Array<{ name: string; status: string; chargePct: number | null; runtimeMin: number | null }>;
}

// =============================================================================== app backups

export const zAppBackupSettings = z.object({
  enabled: z.boolean().default(false),
  /** Folder inside the container (mount a NAS share there). Empty = DATA_DIR/backups. */
  dir: z.string().trim().max(400).default(''),
  schedule: z.enum(['daily', 'weekly']).default('daily'),
  /** Local hour (0–23) the scheduled backup runs at or after. */
  hour: z.number().int().min(0).max(23).default(3),
  /** How many successful backups to keep. */
  keep: z.number().int().min(1).max(365).default(7),
  includeUploads: z.boolean().default(true),
  /** Run a restore test after every scheduled backup. */
  testAfterBackup: z.boolean().default(true),
  /** Encrypt backups with the BACKUP_PASSPHRASE env var (AES-256-GCM); the passphrase is never stored. */
  encrypt: z.boolean().default(false),
});
export type AppBackupSettings = z.infer<typeof zAppBackupSettings>;

export interface AppBackupView {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'ok' | 'failed';
  trigger: 'manual' | 'scheduled';
  file: string | null;
  bytes: number | null;
  error: string | null;
  test: RestoreTestResult | null;
  /** The file is still on disk. */
  present: boolean;
  /** The file is encrypted (it needs BACKUP_PASSPHRASE to test or restore). */
  encrypted: boolean;
}

export interface RestoreTestResult {
  ok: boolean;
  at: string;
  durationMs: number;
  integrity: string;
  migrationsOk: boolean;
  /** Rows per table in the backup vs. the live database when the backup was taken. */
  tables: Array<{ table: string; backup: number; expected: number }>;
  uploads: { files: number; ok: boolean } | null;
  problems: string[];
}

/** Whether a scheduled backup is due: after `hour` local time, once per day or per week. */
export function backupDue(s: AppBackupSettings, lastAt: string | null, now: Date): boolean {
  if (!s.enabled) return false;
  const slot = new Date(now);
  slot.setHours(s.hour, 0, 0, 0);
  if (now < slot) slot.setDate(slot.getDate() - 1);
  if (s.schedule === 'weekly') {
    // The weekly slot is Sunday at `hour`.
    while (slot.getDay() !== 0) slot.setDate(slot.getDate() - 1);
  }
  return !lastAt || Date.parse(lastAt) < slot.getTime();
}

/** Ids of backups to delete: keep the newest `keep` successful ones and anything still running. */
export function backupsToPrune(
  list: ReadonlyArray<{ id: string; status: string; startedAt: string }>,
  keep: number,
): string[] {
  const ok = list.filter((b) => b.status === 'ok').sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const keepIds = new Set(ok.slice(0, Math.max(1, keep)).map((b) => b.id));
  const newestOk = ok[0]?.startedAt ?? '';
  return (
    list
      .filter((b) => b.status !== 'running' && !keepIds.has(b.id))
      // A failed run older than the newest good one is noise; newer failures stay until a good run.
      .filter((b) => b.status === 'ok' || b.startedAt < newestOk)
      .map((b) => b.id)
  );
}

// =============================================================================== plan tools (MCP + assistant)

/** Entity types the assistant and MCP may propose changes to (always on a branch). */
export const PROPOSABLE_TYPES = [
  'device',
  'interface',
  'link',
  'service',
  'vlan',
  'subnet',
  'dhcp_range',
  'ip_assignment',
  'firewall_policy',
  'ssid',
  'project',
  'bom_line',
  'project_task',
  'wiki_page',
] as const;
export type ProposableType = (typeof PROPOSABLE_TYPES)[number];

/** A value of `"$ref:<name>"` in `values` is replaced with the id of the create that set `ref: <name>`. */
export const zPlanChange = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create'),
    type: z.enum(PROPOSABLE_TYPES),
    ref: z.string().min(1).max(40).optional(),
    values: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal('update'),
    type: z.enum(PROPOSABLE_TYPES),
    id: z.string().min(1),
    values: z.record(z.string(), z.unknown()),
  }),
  z.object({ op: z.literal('delete'), type: z.enum(PROPOSABLE_TYPES), id: z.string().min(1) }),
]);
export type PlanChange = z.infer<typeof zPlanChange>;

const REF = /^\$ref:(.+)$/;

/** Replace `$ref:` values with created ids. Throws on a ref that isn't defined (yet). */
export function resolveRefs(
  values: Record<string, unknown>,
  refs: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const fix = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const m = REF.exec(v);
      if (!m) return v;
      const id = refs.get(m[1]!);
      if (!id) throw new Error(`Unknown reference "${m[1]}" (create it earlier in the list)`);
      return id;
    }
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]));
    return v;
  };
  return fix(values) as Record<string, unknown>;
}

const zSite = { siteId: z.string().optional().describe('Site id; defaults to the only or first site') };

export const PLAN_TOOLS = {
  search_plan: {
    description:
      'Full-text search across devices, services, VLANs, subnets, rooms, projects and docs. Use it to find ids.',
    input: z.object({
      query: z.string().min(1).max(200),
      limit: z.number().int().min(1).max(50).optional(),
      ...zSite,
    }),
    write: false,
  },
  list_devices: {
    description:
      'List devices with type, status, room, VLANs and IPs. Filter by type (e.g. iot_device, camera, access_point), VLAN id or name, or status.',
    input: z.object({
      type: z.string().optional(),
      vlan: z.string().optional(),
      status: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional(),
      ...zSite,
    }),
    write: false,
  },
  get_device: {
    description: 'One device in full: ports and what they connect to, IPs, services it hosts, power, notes.',
    input: z.object({ device: z.string().min(1).describe('Device id or exact name'), ...zSite }),
    write: false,
  },
  network_summary: {
    description:
      'VLANs with their subnets, DHCP pools and utilization, SSIDs, and the inter-VLAN policy matrix.',
    input: z.object({ ...zSite }),
    write: false,
  },
  access_paths: {
    description:
      "Who can reach whom: a device's effective access (VLAN policy, overrides, exceptions), or every device that can reach the internet or a given device.",
    input: z.object({
      device: z.string().optional().describe('Device id or name: what can it reach, and what can reach it'),
      internet: z.boolean().optional().describe('List devices allowed to reach the internet'),
      ...zSite,
    }),
    write: false,
  },
  blast_radius: {
    description:
      'What breaks if a device fails: devices behind it (cables, power, hubs), services and dependants, and Home Assistant automations.',
    input: z.object({ device: z.string().min(1).describe('Device id or name'), ...zSite }),
    write: false,
  },
  lint_issues: {
    description:
      'Current plan problems from the linter (errors, warnings, info), optionally filtered by severity.',
    input: z.object({ severity: z.enum(['error', 'warning', 'info']).optional(), ...zSite }),
    write: false,
  },
  search_catalog: {
    description: 'Search the parts catalog (switches, cameras, APs, cables…) with prices, for parts lists.',
    input: z.object({ query: z.string().min(1).max(200), category: z.string().optional() }),
    write: false,
  },
  propose_changes: {
    description:
      'Propose plan changes. They are written to a NEW plan branch (never main) for a person to review and merge. ' +
      'Each change is create/update/delete of one entity. In create, set `ref` and use "$ref:<ref>" in later values to point at it.',
    input: z.object({
      title: z.string().min(1).max(80).describe('Short branch name, e.g. "Camera VLAN"'),
      summary: z.string().max(2000).describe('What the change does and why'),
      changes: z.array(zPlanChange).min(1).max(100),
      ...zSite,
    }),
    write: true,
  },
} as const;
export type PlanToolName = keyof typeof PLAN_TOOLS;
export const PLAN_TOOL_NAMES = Object.keys(PLAN_TOOLS) as PlanToolName[];

/** JSON Schema of a tool's input, for MCP `tools/list` and OpenAI `tools`. */
export function toolInputSchema(name: PlanToolName): Record<string, unknown> {
  const js = z.toJSONSchema(PLAN_TOOLS[name].input, { target: 'draft-7', io: 'input' }) as Record<
    string,
    unknown
  >;
  delete js.$schema;
  return js;
}

/** An object a tool returned, which answers cite. */
export interface Citation {
  type: string;
  id: string;
  name: string;
  url: string | null;
}

export interface ToolResult {
  /** JSON-able result shown to the model. */
  data: unknown;
  citations: Citation[];
  /** Set by propose_changes. */
  branch?: { id: string; name: string; changes: number } | null;
}

// =============================================================================== assistant

export const zAssistantSettings = z.object({
  enabled: z.boolean().default(false),
  /** An OpenAI-compatible base URL on the LAN, e.g. http://ollama.lan:11434/v1 */
  baseUrl: z.string().trim().max(400).default(''),
  model: z.string().trim().max(120).default(''),
  /** Name of an environment variable holding an API key, if the endpoint wants one. Never the key. */
  apiKeyEnv: z
    .string()
    .trim()
    .max(80)
    .regex(/^[A-Z_][A-Z0-9_]*$|^$/, 'An environment variable name (A–Z, 0–9, _)')
    .default(''),
  /** auto: tools, falling back to a packed plan summary for models without tool support. */
  mode: z.enum(['auto', 'tools', 'context']).default('auto'),
  maxToolCalls: z.number().int().min(1).max(20).default(8),
  temperature: z.number().min(0).max(2).default(0.2),
  timeoutSec: z.number().int().min(10).max(600).default(120),
});
export type AssistantSettings = z.infer<typeof zAssistantSettings>;

export const zAssistantChat = z.object({
  siteId: z.string().min(1),
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(20_000) }))
    .min(1)
    .max(40),
});
export type AssistantChat = z.infer<typeof zAssistantChat>;

export interface AssistantReply {
  content: string;
  mode: 'tools' | 'context';
  /** Why it fell back to context mode, if it did. */
  note: string | null;
  citations: Citation[];
  toolCalls: Array<{ name: string; ok: boolean; error?: string }>;
  branch: { id: string; name: string; changes: number } | null;
  model: string;
}

/** Errors that mean "this model can't do tools", across Ollama, llama.cpp, vLLM and LM Studio. */
export function isNoToolsError(status: number, body: string): boolean {
  if (status < 400 || status >= 500) return false;
  return /does not support tools|tools? (are|is) not supported|tool_choice|unsupported.*tool|function calling is not/i.test(
    body,
  );
}

/** The plan in brief, for models that can't call tools (context mode). */
export interface PlanDigest {
  siteName: string;
  vlans: Array<{ vid: number; name: string; role: string; cidrs: string[] }>;
  policies: Array<{ from: string; to: string; action: string; ports: string[] }>;
  devices: Array<{
    id: string;
    name: string;
    type: string;
    status: string;
    room: string | null;
    vlans: string[];
    ips: string[];
    internet: boolean | null;
    uplink: string | null;
  }>;
  services: Array<{ id: string; name: string; host: string | null; exposure: string; requires: string[] }>;
  issues: Array<{ severity: string; message: string }>;
}

/**
 * Pack a digest into at most `budget` characters: VLANs and policy first (small, always useful),
 * then devices, services and issues, trimmed with a note of how many were left out.
 */
export function packPlanContext(d: PlanDigest, budget = 24_000): string {
  const out: string[] = [];
  let used = 0;
  const push = (line: string) => {
    if (used + line.length + 1 > budget) return false;
    out.push(line);
    used += line.length + 1;
    return true;
  };
  push(`# Plan for site "${d.siteName}"`);
  push('## VLANs (vid name role: subnets)');
  for (const v of d.vlans) push(`- ${v.vid} ${v.name} ${v.role}: ${v.cidrs.join(', ') || '-'}`);
  push('## Inter-VLAN policy (from → to: action [ports]); anything not listed is denied');
  for (const p of d.policies)
    push(`- ${p.from} → ${p.to}: ${p.action}${p.ports.length ? ` [${p.ports.join(', ')}]` : ''}`);
  const section = <T>(title: string, rows: T[], fmt: (r: T) => string) => {
    if (!push(title)) return;
    let n = 0;
    for (const r of rows) {
      if (!push(fmt(r))) break;
      n++;
    }
    if (n < rows.length) {
      const note = `- … ${rows.length - n} more not shown`;
      if (used + note.length + 1 <= budget + 200) out.push(note);
    }
  };
  section(
    '## Devices (id | name | type | status | room | VLANs | IPs | internet | uplink)',
    d.devices,
    (x) =>
      `- ${x.id} | ${x.name} | ${x.type} | ${x.status} | ${x.room ?? '-'} | ${x.vlans.join(',') || '-'} | ${
        x.ips.join(',') || '-'
      } | ${x.internet === null ? '?' : x.internet ? 'yes' : 'no'} | ${x.uplink ?? '-'}`,
  );
  section(
    '## Services (id | name | host | exposure | requires)',
    d.services,
    (x) => `- ${x.id} | ${x.name} | ${x.host ?? '-'} | ${x.exposure} | ${x.requires.join(',') || '-'}`,
  );
  section('## Lint issues', d.issues, (x) => `- [${x.severity}] ${x.message}`);
  return out.join('\n');
}

export const ASSISTANT_SYSTEM_PROMPT = `You are the HomeNet Planner assistant. You answer questions about the user's home network plan.
Rules:
- Base every statement on data from the tools (or the plan summary). If the data doesn't say, say you don't know.
- Name the devices, services and VLANs you used, by name, so the user can check them.
- Never claim to have changed anything unless propose_changes returned a branch. Changes only ever go to a new plan branch that the user reviews and merges.
- Keep answers short and practical. Use lists for several items.`;

// =============================================================================== closet mode

/**
 * The device id in an asset label's QR code. Labels encode `<base url>/inventory/devices/<id>`
 * (see Docs › Labels); anything else (a Wi-Fi QR, a product barcode) is not ours: null.
 */
export function deviceIdFromQr(text: string): string | null {
  const m = /\/inventory\/devices\/([A-Za-z0-9-]{1,64})(?:[/?#]|$)/.exec(text.trim());
  return m ? m[1]! : null;
}
