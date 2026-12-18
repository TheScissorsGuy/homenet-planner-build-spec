import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db/client.js';
import { buildApp } from '../src/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = path.resolve(here, '..', 'drizzle');

export function memDb(): Db {
  return openDb(':memory:', MIGRATIONS);
}

export async function testApp(overrides: Partial<Config> = {}, db: Db = memDb()) {
  const config = loadConfig(
    {},
    {
      logLevel: 'silent',
      migrationsDir: MIGRATIONS,
      dbFile: ':memory:',
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'hn-test-')),
      monitorIntervalMs: 0,
      ...overrides,
    },
  );
  const app = await buildApp(config, db);
  return { app, db, config };
}
