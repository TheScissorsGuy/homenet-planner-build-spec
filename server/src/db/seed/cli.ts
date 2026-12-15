/** `pnpm seed` — wipe nothing; seed demo data only if the DB has no sites yet. */
import { loadConfig } from '../../config.js';
import { openDb } from '../client.js';
import { countRows } from '../count.js';
import * as s from '../schema/index.js';
import { seedDemo } from './demo.js';

const config = loadConfig();
const db = openDb(config.dbFile, config.migrationsDir);
if (countRows(db, s.sites) > 0) {
  console.log('Database already has sites; not seeding. Delete the data dir for a fresh demo.');
} else {
  seedDemo(db);
  console.log('Seeded demo data into', config.dbFile);
}
