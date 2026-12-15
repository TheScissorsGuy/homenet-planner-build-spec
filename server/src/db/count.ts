import { count, type SQL } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from './client.js';

/** Synchronous row count (drizzle's $count is async-only on better-sqlite3). */
export function countRows(db: Pick<Db, 'select'>, table: SQLiteTable, where?: SQL): number {
  return db.select({ n: count() }).from(table).where(where).get()?.n ?? 0;
}
