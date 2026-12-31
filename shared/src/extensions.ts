/**
 * Extensions (§16): the manifest format, permissions, settings schema and the messages between
 * the app and an extension's sandboxed UI. Both the server (install, runtime) and the app
 * (management page, iframe bridge) build on these, and the SDK re-exports them for authors.
 *
 * Trust model: an extension's backend runs in its own Node process under the permission model
 * (no file access outside its folder, no child processes, no network); its UI runs in sandboxed
 * iframes with an opaque origin and a CSP that blocks every network request. Everything it can
 * reach goes through the host, which checks the permissions approved at install.
 */
import { z } from 'zod';
import { looksLikeSecret } from './schemas/docs.js';
import { EXPORTER_CATEGORIES, zExporterOption } from './schemas/io.js';
import type {
  Device,
  Floor,
  Interface,
  IpAssignment,
  Link,
  Outlet,
  Rack,
  Room,
  Service,
  Site,
} from './types.js';
import type { DhcpRange, PolicyCell, Subnet, Vlan } from './types-network.js';

export const EXTENSION_MANIFEST_VERSION = 1;

// ---------------------------------------------------------------- permissions

export const EXTENSION_PERMISSIONS = [
  'plan:read',
  'plan:write',
  'catalog:read',
  'catalog:write',
  'alerts',
  'network',
  'location',
] as const;
export type ExtensionPermission = (typeof EXTENSION_PERMISSIONS)[number];

export const EXTENSION_PERMISSION_INFO: Record<
  ExtensionPermission,
  { label: string; description: string; risk: 'low' | 'medium' | 'high' }
> = {
  'plan:read': {
    label: 'Read your plan',
    description:
      'Devices, ports, cabling, VLANs, subnets, addresses, services, rooms and racks of the site in view.',
    risk: 'low',
  },
  'plan:write': {
    label: 'Change your plan',
    description:
      'Create and edit devices, services, journal entries and wiki pages. Every change is in the audit log.',
    risk: 'medium',
  },
  'catalog:read': { label: 'Read the catalog', description: 'Catalog items and their prices.', risk: 'low' },
  'catalog:write': {
    label: 'Add catalog prices',
    description: 'Record prices for catalog items.',
    risk: 'low',
  },
  alerts: { label: 'Raise alerts', description: 'Show alerts in the top bar.', risk: 'low' },
  network: {
    label: 'Reach the internet',
    description:
      'Make web requests, but only to the hosts of the addresses you type into its settings. Nothing else leaves your network.',
    risk: 'high',
  },
  location: {
    label: 'Your location',
    description:
      'Ask the browser where you are, only when you press its button; your browser asks you first. It gets the position rounded to about 100 m.',
    risk: 'medium',
  },
};

/**
 * Credentials an extension uses come from the server's environment, never from its settings: a
 * setting names the variable (which must start with this prefix, so no other server secret can be
 * named) and the server adds it to the request's header itself. The extension never sees it.
 */
export const EXT_CREDENTIAL_ENV = /^HOMENET_EXT_[A-Z0-9_]{1,60}$/;
/** Location given to a frame: rounded to 3 decimal places (about 110 m). */
export const roundCoord = (v: number) => Math.round(v * 1000) / 1000;

/** Plan entities an extension with plan:write may create or update. */
export const EXTENSION_WRITABLE_ENTITIES = ['device', 'service', 'journal_entry', 'wiki_page'] as const;
export type ExtensionWritableEntity = (typeof EXTENSION_WRITABLE_ENTITIES)[number];

// ---------------------------------------------------------------- settings (a JSON Schema subset)

const zSettingBase = {
  title: z.string().trim().min(1).max(80),
  description: z.string().max(400).optional(),
};
export const zSettingDef = z.discriminatedUnion('type', [
  z.object({
    ...zSettingBase,
    type: z.literal('string'),
    default: z.string().max(2000).optional(),
    enum: z.array(z.string()).min(1).max(50).optional(),
    multiline: z.boolean().optional(),
  }),
  z.object({
    ...zSettingBase,
    type: z.literal('number'),
    default: z.number().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
  }),
  z.object({
    ...zSettingBase,
    type: z.literal('integer'),
    default: z.number().int().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
  }),
  z.object({ ...zSettingBase, type: z.literal('boolean'), default: z.boolean().optional() }),
  z.object({
    ...zSettingBase,
    type: z.literal('array'),
    items: z.object({ type: z.literal('string') }),
    default: z.array(z.string().max(2000)).max(500).optional(),
    maxItems: z.number().int().positive().max(500).optional(),
  }),
]);
export type SettingDef = z.infer<typeof zSettingDef>;

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
export const zSettingsSchema = z.object({
  type: z.literal('object').default('object'),
  properties: z
    .record(z.string().regex(KEY, 'setting keys are letters, digits and _'), zSettingDef)
    .refine((p) => Object.keys(p).length <= 40, 'at most 40 settings'),
});
export type SettingsSchema = z.infer<typeof zSettingsSchema>;
export type SettingsValues = Record<string, string | number | boolean | string[]>;

/** Defaults filled in, so an extension always sees every key. */
export function settingsDefaults(schema: SettingsSchema | undefined): SettingsValues {
  const out: SettingsValues = {};
  for (const [k, d] of Object.entries(schema?.properties ?? {})) {
    if (d.default !== undefined) out[k] = d.default;
    else out[k] = d.type === 'boolean' ? false : d.type === 'array' ? [] : d.type === 'string' ? '' : 0;
  }
  return out;
}

/**
 * Validate settings values against the schema. Unknown keys are dropped. Values that read like a
 * password or key are refused: settings are stored in plain text and never hold secrets (§1).
 * `credentialKeys` are the settings that name a credential's environment variable: they take only
 * such a name (HOMENET_EXT_…), so a key pasted there by mistake is refused, not stored.
 */
export function validateSettings(
  schema: SettingsSchema | undefined,
  values: Record<string, unknown>,
  credentialKeys: readonly string[] = [],
): { values: SettingsValues; errors: Array<{ key: string; message: string }> } {
  const out = settingsDefaults(schema);
  const errors: Array<{ key: string; message: string }> = [];
  const secret = (key: string, s: string) => {
    if (looksLikeSecret(s)) {
      errors.push({ key, message: 'Settings are stored in plain text: never a password or key' });
      return true;
    }
    return false;
  };
  for (const [key, d] of Object.entries(schema?.properties ?? {})) {
    if (!(key in values)) continue;
    const v = values[key];
    switch (d.type) {
      case 'string': {
        if (typeof v !== 'string') errors.push({ key, message: 'must be text' });
        else if (v.length > 2000) errors.push({ key, message: 'at most 2000 characters' });
        else if (d.enum && !d.enum.includes(v))
          errors.push({ key, message: `must be one of ${d.enum.join(', ')}` });
        else if (credentialKeys.includes(key) && v.trim() && !EXT_CREDENTIAL_ENV.test(v.trim()))
          errors.push({
            key,
            message:
              'The name of an environment variable starting HOMENET_EXT_ (set on the server), never the key itself',
          });
        else if (credentialKeys.includes(key)) out[key] = v.trim();
        else if (!secret(key, v)) out[key] = v;
        break;
      }
      case 'number':
      case 'integer': {
        const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
        if (typeof n !== 'number' || !Number.isFinite(n)) errors.push({ key, message: 'must be a number' });
        else if (d.type === 'integer' && !Number.isInteger(n))
          errors.push({ key, message: 'must be a whole number' });
        else if (d.minimum != null && n < d.minimum) errors.push({ key, message: `at least ${d.minimum}` });
        else if (d.maximum != null && n > d.maximum) errors.push({ key, message: `at most ${d.maximum}` });
        else out[key] = n;
        break;
      }
      case 'boolean':
        if (typeof v !== 'boolean') errors.push({ key, message: 'must be true or false' });
        else out[key] = v;
        break;
      case 'array': {
        const list = typeof v === 'string' ? v.split('\n') : v;
        if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) {
          errors.push({ key, message: 'must be a list of text' });
          break;
        }
        const clean = (list as string[]).map((x) => x.trim()).filter(Boolean);
        if (clean.length > (d.maxItems ?? 500))
          errors.push({ key, message: `at most ${d.maxItems ?? 500} lines` });
        else if (!clean.some((x) => secret(key, x))) out[key] = clean;
        break;
      }
    }
  }
  return { values: out, errors };
}

// ---------------------------------------------------------------- manifest

const zContribId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'contribution ids are lowercase letters, digits and -');
/** A file inside the extension folder: relative, no "..", no backslashes. */
export const zExtPath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!\/)(?!.*\.\.)(?!.*\\)[A-Za-z0-9._/-]+$/, 'a relative path inside the extension');
const zHtmlEntry = zExtPath.refine((p) => p.endsWith('.html'), 'an .html file');

export const EXTENSION_WORKSPACES = [
  'overview',
  'build',
  'network',
  'inventory',
  'security',
  'operations',
  'docs',
  'connect',
] as const;

export const zContributions = z.object({
  pages: z
    .array(
      z.object({
        id: zContribId,
        workspace: z.enum(EXTENSION_WORKSPACES),
        label: z.string().trim().min(1).max(40),
        description: z.string().max(200).optional(),
        entry: zHtmlEntry,
      }),
    )
    .max(10)
    .default([]),
  deviceTabs: z
    .array(
      z.object({
        id: zContribId,
        label: z.string().trim().min(1).max(30),
        entry: zHtmlEntry,
        /** Only on these device types; all when left out. */
        deviceTypes: z.array(z.string()).optional(),
      }),
    )
    .max(10)
    .default([]),
  widgets: z
    .array(
      z.object({
        id: zContribId,
        title: z.string().trim().min(1).max(40),
        entry: zHtmlEntry,
        span: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
        /** Initial height in pixels; the UI can resize itself. */
        height: z.number().int().min(60).max(800).default(220),
      }),
    )
    .max(10)
    .default([]),
  commands: z
    .array(
      z
        .object({
          id: zContribId,
          label: z.string().trim().min(1).max(60),
          group: z.string().max(30).default('Extensions'),
          keywords: z.array(z.string().max(30)).max(10).default([]),
          /** Open an app page, e.g. "/network/ip-plan". */
          navigate: z
            .string()
            .regex(/^\/[a-z0-9/_-]*$/)
            .optional(),
          /** Or run the backend's `commands[id]` handler. */
          handler: z.boolean().optional(),
        })
        .refine((c) => !!c.navigate !== !!c.handler, 'a command either navigates or runs a handler'),
    )
    .max(20)
    .default([]),
  mapOverlays: z
    .array(
      z.object({
        id: zContribId,
        label: z.string().trim().min(1).max(40),
        description: z.string().max(200).default(''),
      }),
    )
    .max(10)
    .default([]),
  lintRules: z
    .array(
      z.object({
        id: zContribId,
        title: z.string().trim().min(1).max(80),
        category: z.string().trim().min(1).max(30).default('extension'),
        description: z.string().max(400).default(''),
      }),
    )
    .max(50)
    .default([]),
  exporters: z
    .array(
      z.object({
        id: zContribId,
        label: z.string().trim().min(1).max(60),
        description: z.string().max(400).default(''),
        category: z.enum(EXPORTER_CATEGORIES).default('docs'),
        options: z.array(zExporterOption).max(20).default([]),
      }),
    )
    .max(20)
    .default([]),
  /**
   * Integrations (Phase 16) the user feeds by pasting or uploading each request's text; the
   * backend's `integrations[id](bundle)` turns them into IntegrationData. Agents don't fetch
   * these: they only run the built-in kinds.
   */
  integrations: z
    .array(
      z.object({
        id: zContribId,
        label: z.string().trim().min(1).max(60),
        description: z.string().max(400).default(''),
        requests: z
          .array(
            z.object({
              id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,30}$/),
              label: z.string().trim().min(1).max(60),
              hint: z.string().max(300).default(''),
              required: z.boolean().default(false),
            }),
          )
          .min(1)
          .max(10),
      }),
    )
    .max(10)
    .default([]),
  /** Receive change events (which entities changed; read the plan for details). */
  eventHooks: z.boolean().default(false),
  jobs: z
    .array(
      z.object({
        id: zContribId,
        label: z.string().trim().min(1).max(60),
        /** How often, in minutes (at least 5). */
        everyMinutes: z
          .number()
          .int()
          .min(5)
          .max(7 * 24 * 60),
      }),
    )
    .max(10)
    .default([]),
});
export type ExtensionContributions = z.infer<typeof zContributions>;

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const zExtensionManifest = z
  .object({
    manifestVersion: z.literal(EXTENSION_MANIFEST_VERSION),
    id: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9-]{0,30}(\.[a-z0-9][a-z0-9-]{0,30}){1,3}$/,
        'an id like "yourname.my-extension": lowercase, dotted, at least two parts',
      ),
    name: z.string().trim().min(1).max(60),
    version: z.string().regex(SEMVER, 'a semantic version such as 1.2.0'),
    description: z.string().max(500).default(''),
    author: z.string().max(100).optional(),
    /** The lowest app version this works with. */
    minAppVersion: z.string().regex(SEMVER).default('0.1.0'),
    permissions: z.array(z.enum(EXTENSION_PERMISSIONS)).max(EXTENSION_PERMISSIONS.length).default([]),
    /** With the network permission: the setting whose URLs (one per line) say which hosts it may reach. */
    networkSetting: z.string().regex(KEY).optional(),
    settings: zSettingsSchema.optional(),
    /**
     * With the network permission: API keys the server adds to its requests. `envSetting` is the
     * string setting holding the environment variable's name (see EXT_CREDENTIAL_ENV); `header` is
     * where the value goes, after `prefix` (such as "Bearer ") if one is given.
     */
    credentials: z
      .array(
        z.object({
          id: zContribId,
          label: z.string().trim().min(1).max(80),
          envSetting: z.string().regex(KEY),
          header: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9-]{0,39}$/)
            .refine((h) => !/^(cookie|host)$/i.test(h), 'not a cookie or host header'),
          prefix: z.string().max(20).default(''),
        }),
      )
      .max(5)
      .default([]),
    /** The backend module (ESM), run in its own sandboxed process. */
    backend: zExtPath.refine((p) => /\.m?js$/.test(p), 'a .js or .mjs file').optional(),
    contributes: zContributions.prefault({}),
  })
  .superRefine((m, ctx) => {
    const c = m.contributes;
    const needsBackend =
      c.lintRules.length ||
      c.exporters.length ||
      c.mapOverlays.length ||
      c.integrations.length ||
      c.jobs.length ||
      c.eventHooks ||
      c.commands.some((x) => x.handler);
    if (needsBackend && !m.backend)
      ctx.addIssue({
        code: 'custom',
        path: ['backend'],
        message:
          'lint rules, exporters, overlays, integrations, jobs, hooks and command handlers need a backend',
      });
    const needsPlan = c.lintRules.length || c.exporters.length || c.mapOverlays.length || c.eventHooks;
    if (needsPlan && !m.permissions.includes('plan:read'))
      ctx.addIssue({
        code: 'custom',
        path: ['permissions'],
        message: 'lint rules, exporters, overlays and hooks read the plan: add "plan:read"',
      });
    if (m.permissions.includes('network')) {
      const d = m.networkSetting ? m.settings?.properties[m.networkSetting] : undefined;
      if (!d || d.type !== 'array')
        ctx.addIssue({
          code: 'custom',
          path: ['networkSetting'],
          message: 'the network permission needs "networkSetting": a list setting of the URLs it may fetch',
        });
    }
    m.credentials.forEach((cred, i) => {
      if (!m.permissions.includes('network'))
        ctx.addIssue({
          code: 'custom',
          path: ['credentials'],
          message: 'credentials go with the network permission',
        });
      if (m.settings?.properties[cred.envSetting]?.type !== 'string')
        ctx.addIssue({
          code: 'custom',
          path: ['credentials', i, 'envSetting'],
          message: "a text setting holding the environment variable's name",
        });
    });
    if (new Set(m.permissions).size !== m.permissions.length)
      ctx.addIssue({ code: 'custom', path: ['permissions'], message: 'permissions are listed twice' });
    for (const [name, list] of Object.entries(c) as Array<[string, unknown]>) {
      if (!Array.isArray(list)) continue;
      const ids = list.map((x: { id: string }) => x.id);
      if (new Set(ids).size !== ids.length)
        ctx.addIssue({ code: 'custom', path: ['contributes', name], message: 'ids must be unique' });
    }
  });
export type ExtensionManifest = z.infer<typeof zExtensionManifest>;
export type ExtensionManifestInput = z.input<typeof zExtensionManifest>;

/** -1, 0 or 1. Pre-release versions sort before the release ("1.0.0-beta" < "1.0.0"). */
export function compareSemver(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.split('-', 2) as [string, string | undefined];
    return { nums: core.split('.').map(Number), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** Hosts an extension may fetch from: the hosts of the http(s) URLs in its network setting. */
export function allowedHostsOf(manifest: ExtensionManifest, settings: SettingsValues): string[] {
  if (!manifest.permissions.includes('network') || !manifest.networkSetting) return [];
  const raw = settings[manifest.networkSetting];
  const lines = Array.isArray(raw) ? raw : [];
  const hosts = new Set<string>();
  for (const line of lines) {
    const m = line.match(/https?:\/\/[^\s|]+/i);
    if (!m) continue;
    try {
      hosts.add(new URL(m[0]).hostname.toLowerCase());
    } catch {
      // Not a URL: ignored.
    }
  }
  return [...hosts].sort();
}

/** Contribution ids are namespaced by the extension id when registered. */
export const extContribId = (extId: string, id: string) => `${extId}:${id}`;

// ---------------------------------------------------------------- management API shapes

export type ExtensionSource = 'installed' | 'bundled' | 'dev';
export type ExtensionState =
  'enabled' | 'disabled' | 'needs-approval' | 'crashed' | 'incompatible' | 'invalid';

export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string | null;
  source: ExtensionSource;
  installed: boolean;
  enabled: boolean;
  state: ExtensionState;
  /** Why it is disabled, crashed or invalid. */
  error: string | null;
  manifest: ExtensionManifest | null;
  grantedPermissions: ExtensionPermission[];
  /** Permissions the current version asks for that weren't approved yet. */
  pendingPermissions: ExtensionPermission[];
  settings: SettingsValues;
  allowedHosts: string[];
  /** Bumped on every reload; the app adds it to frame URLs so a hot reload shows at once. */
  revision: number;
  /** A newer copy is available from the bundled or dev folder. */
  availableVersion: string | null;
  logs: ExtensionLogLine[];
}

export interface ExtensionLogLine {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface ExtensionStaged {
  token: string;
  manifest: ExtensionManifest;
  files: number;
  bytes: number;
  /** Already installed: this is an update (or a reinstall). */
  installedVersion: string | null;
  /** Permissions not approved before (all of them for a new install). */
  newPermissions: ExtensionPermission[];
  warnings: string[];
}

// ---------------------------------------------------------------- UI bridge (app ⇄ sandboxed iframe)

/** Sent by the app to a frame once it loads, and again when anything in it changes. */
export interface ExtensionUiContext {
  extensionId: string;
  contributionId: string;
  kind: 'page' | 'deviceTab' | 'widget';
  siteId: string;
  /** Set on device tabs. */
  deviceId: string | null;
  /** The plan branch or past moment on screen, for display only (the app applies it). */
  branch: string | null;
  asOf: string | null;
  theme: 'dark' | 'light';
  units: 'metric' | 'imperial';
  settings: SettingsValues;
  permissions: ExtensionPermission[];
}

/** Methods a frame may call through the bridge. */
export const UI_BRIDGE_METHODS = [
  'plan.snapshot',
  'catalog.list',
  'rpc',
  'navigate',
  'resize',
  'settings.get',
  /** location: answered by the app from the browser's Geolocation API, never by the server. */
  'location.get',
] as const;
export type UiBridgeMethod = (typeof UI_BRIDGE_METHODS)[number];

export type UiToApp =
  | { homenet: 1; type: 'ready' }
  | { homenet: 1; type: 'call'; id: number; method: UiBridgeMethod; params?: unknown };
export type AppToUi =
  | { homenet: 1; type: 'context'; context: ExtensionUiContext }
  /** The plan changed (someone saved something): read it again if you show it. */
  | { homenet: 1; type: 'changed' }
  | { homenet: 1; type: 'result'; id: number; ok: true; value: unknown }
  | { homenet: 1; type: 'result'; id: number; ok: false; error: string };

export const zUiMessage = z.discriminatedUnion('type', [
  z.object({ homenet: z.literal(1), type: z.literal('ready') }),
  z.object({
    homenet: z.literal(1),
    type: z.literal('call'),
    id: z.number().int(),
    method: z.enum(UI_BRIDGE_METHODS),
    params: z.unknown().optional(),
  }),
]);

/** What a map overlay handler returns; node ids are the map's (device ids, `vlan:<id>` …). */
export const zExtensionHighlight = z.object({
  nodes: z.record(z.string(), z.enum(['ok', 'warn', 'danger', 'info', 'path'])).optional(),
  edges: z.record(z.string(), z.enum(['ok', 'warn', 'danger', 'info', 'path'])).optional(),
  dimOthers: z.boolean().optional(),
  badges: z.record(z.string(), z.string().max(30)).optional(),
});
export type ExtensionHighlight = z.infer<typeof zExtensionHighlight>;

// ---------------------------------------------------------------- the plan as an extension sees it

/**
 * One site's plan, as plain arrays (what `plan.snapshot` returns to a backend or a frame). Device
 * credential references are left out; Wi-Fi passphrases and passwords are never stored at all.
 */
export interface ExtensionPlanSnapshot {
  site: Site;
  /** The plan branch or past moment this was read from (null for main, now). */
  branch: string | null;
  devices: Array<Omit<Device, 'credentialRef'>>;
  interfaces: Interface[];
  links: Link[];
  vlans: Vlan[];
  subnets: Subnet[];
  dhcpRanges: DhcpRange[];
  ips: IpAssignment[];
  services: Service[];
  rooms: Room[];
  floors: Floor[];
  racks: Rack[];
  outlets: Outlet[];
  policies: PolicyCell[];
}
