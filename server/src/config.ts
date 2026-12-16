import path from 'node:path';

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
  logLevel: string;
  /** Extra non-LAN hosts the net guard allows (comma-separated). Empty by default. */
  allowOutboundHosts: string[];
}

const bool = (v: string | undefined, dflt: boolean): boolean =>
  v == null || v === '' ? dflt : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  const here = path.dirname(new URL(import.meta.url).pathname);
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
    logLevel: env.LOG_LEVEL ?? 'info',
    allowOutboundHosts: (env.ALLOW_OUTBOUND_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    ...overrides,
  };
}
