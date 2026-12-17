/** Process entry: load config, guard the network, open + migrate the DB, seed, listen. */
import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { countRows } from './db/count.js';
import * as s from './db/schema/index.js';
import { seedDemo, seedMinimal } from './db/seed/demo.js';
import { installNetGuard } from './core/net-guard.js';
import { buildApp } from './app.js';
import { seedDemoBranch } from './db/seed/history.js';
import { loadBuiltinPacks } from './core/catalog-packs.js';

const config = loadConfig();
installNetGuard();

const db = openDb(config.dbFile, config.migrationsDir);
// Built-in catalog packs load before the demo seed, which builds from them.
loadBuiltinPacks(db, config.catalogDir, (msg) => console.warn(msg));
const fresh = countRows(db, s.sites) === 0;
if (fresh) {
  if (config.seedDemo) seedDemo(db);
  else seedMinimal(db);
}

const app = await buildApp(config, db);
// The demo branch needs the app's branch store (its own database file).
if (fresh && config.seedDemo) seedDemoBranch(app.mainDb, app.branches);

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  db.$client.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: config.port, host: config.host });
app.log.info(
  `HomeNet Planner listening on :${config.port} (data: ${config.dataDir}, auth ${config.authDisabled ? 'DISABLED' : 'on'})`,
);
