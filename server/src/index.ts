/** Process entry: load config, guard the network, open + migrate the DB, seed, listen. */
import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { countRows } from './db/count.js';
import * as s from './db/schema/index.js';
import { seedDemo, seedMinimal } from './db/seed/demo.js';
import { installNetGuard } from './core/net-guard.js';
import { buildApp } from './app.js';

const config = loadConfig();
installNetGuard();

const db = openDb(config.dbFile, config.migrationsDir);
if (countRows(db, s.sites) === 0) {
  if (config.seedDemo) seedDemo(db);
  else seedMinimal(db);
}

const app = await buildApp(config, db);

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
