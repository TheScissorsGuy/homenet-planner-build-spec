import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Runtime configuration, all from env vars so `docker compose` is the only config surface. */
export interface Config {
  port: number;
  host: string;
  dataDir: string;
  dbFile: string;
  uploadsDir: string;
  /** Largest upload accepted, in bytes (UPLOAD_MAX_MB, default 25). */
  uploadMaxBytes: number;
  migrationsDir: string;
  staticDir: string | null;
  /** Folder of built-in catalog packs (*.json), loaded on every boot. */
  catalogDir: string;
  authDisabled: boolean;
  seedDemo: boolean;
  cookieSecure: boolean;
  /**
   * Which proxies may set X-Forwarded-For/-Host/-Proto: false (none, the default), true (any),
   * or a list of proxy IPs/CIDRs. Passed to Fastify's `trustProxy`.
   */
  trustProxy: boolean | string[];
  logLevel: string;
  /** Passphrase for encrypted app backups (BACKUP_PASSPHRASE). Never stored or shown. */
  backupPassphrase: string | null;
  /** Extra non-LAN hosts the net guard allows (comma-separated). Empty by default. */
  allowOutboundHosts: string[];
  /** Where installed extensions are unpacked (DATA_DIR/extensions). */
  extensionsDir: string;
  /** Example extensions shipped with the app, offered on the Extensions page (EXTENSIONS_BUNDLED_DIR). */
  bundledExtensionsDir: string | null;
  /** A folder of extensions under development (EXTENSIONS_DEV_DIR): used in place and hot-reloaded. */
  devExtensionsDir: string | null;
  /** The extension UI kit (homenet-ui.js / .css) served at /ext-sdk/. */
  extSdkDir: string;
  /** Run extension backends at all (EXTENSIONS_ENABLED, default true). */
  extensionsEnabled: boolean;
  /** The agent folder: built binaries in dist/, install scripts in scripts/ (AGENT_DIR). */
  agentDir: string;
  /** Run the monitor loop (alerts, retention); tests turn it off and tick by hand. */
  monitorIntervalMs: number;
  /**
   * The Home Assistant ingress proxy's address (INGRESS_PROXY; the add-on sets 172.30.32.2). Requests
   * from it carrying X-Ingress-Path are served under that path and signed in as the HA user.
   */
  ingressProxy: string | null;
  /** Role for a Home Assistant user the first time they open the sidebar panel (HA_USERS_ROLE). */
  haUsersRole: 'owner' | 'editor' | 'viewer';
  /**
   * How phones, agents, kiosks and share links reach this server directly (PUBLIC_URL), for links
   * made while the app is open in Home Assistant's sidebar. Empty: guessed from the page.
   */
  publicUrl: string | null;
}

const bool = (v: string | undefined, dflt: boolean): boolean =>
  v == null || v === '' ? dflt : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

/** TRUST_PROXY: empty/false → none; true → any; else a comma list of proxy IPs/CIDRs. */
export function parseTrustProxy(v: string | undefined): boolean | string[] {
  const raw = (v ?? '').trim();
  if (raw === '' || ['0', 'false', 'no', 'off'].includes(raw.toLowerCase())) return false;
  if (['true', 'yes', 'on'].includes(raw.toLowerCase())) return true;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  const here = path.dirname(fileURLToPath(import.meta.url));
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    dbFile: env.DB_FILE ?? path.join(dataDir, 'homenet.db'),
    uploadsDir: path.join(dataDir, 'uploads'),
    uploadMaxBytes: Math.max(1, Number(env.UPLOAD_MAX_MB ?? 25) || 25) * 1024 * 1024,
    // In dev this file is src/config.ts; in the bundle it's dist/index.js. Both sit one level below server/.
    migrationsDir: env.MIGRATIONS_DIR ?? path.resolve(here, '..', 'drizzle'),
    // Same depth from src/ (dev), dist/ (local build) and /app/server/dist (image): the repo's catalog/.
    catalogDir: env.CATALOG_DIR ? path.resolve(env.CATALOG_DIR) : path.resolve(here, '..', '..', 'catalog'),
    staticDir: env.STATIC_DIR ? path.resolve(env.STATIC_DIR) : null,
    authDisabled: bool(env.AUTH_DISABLED, false),
    seedDemo: bool(env.SEED_DEMO, true),
    cookieSecure: bool(env.COOKIE_SECURE, false),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    logLevel: env.LOG_LEVEL ?? 'info',
    backupPassphrase: env.BACKUP_PASSPHRASE || null,
    allowOutboundHosts: (env.ALLOW_OUTBOUND_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    extensionsDir: path.join(dataDir, 'extensions'),
    // Same depth trick as the catalog: the repo's extensions/ and sdk/ui.
    bundledExtensionsDir:
      env.EXTENSIONS_BUNDLED_DIR === ''
        ? null
        : path.resolve(env.EXTENSIONS_BUNDLED_DIR ?? path.resolve(here, '..', '..', 'extensions')),
    devExtensionsDir: env.EXTENSIONS_DEV_DIR ? path.resolve(env.EXTENSIONS_DEV_DIR) : null,
    extSdkDir: env.EXT_SDK_DIR
      ? path.resolve(env.EXT_SDK_DIR)
      : ([path.resolve(here, 'ext-sdk'), path.resolve(here, '..', '..', 'sdk', 'ui')].find((d) =>
          fs.existsSync(d),
        ) ?? path.resolve(here, '..', '..', 'sdk', 'ui')),
    extensionsEnabled: bool(env.EXTENSIONS_ENABLED, true),
    agentDir: env.AGENT_DIR ? path.resolve(env.AGENT_DIR) : path.resolve(here, '..', '..', 'agent'),
    monitorIntervalMs: 30_000,
    ingressProxy: env.INGRESS_PROXY?.trim() || null,
    haUsersRole: (['owner', 'editor', 'viewer'] as const).find((r) => r === env.HA_USERS_ROLE) ?? 'owner',
    publicUrl: env.PUBLIC_URL?.trim().replace(/\/+$/, '') || null,
    ...overrides,
  };
}
