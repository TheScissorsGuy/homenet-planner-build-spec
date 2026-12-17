/**
 * Which database a request works on. Main is the real plan; a plan branch is its own SQLite file
 * (a copy of main taken when the branch was made), and the timeline opens a read-only copy of main
 * as it was at a past moment. Routes keep using `app.db`: it's a proxy that forwards to the
 * database chosen for the current request, held in AsyncLocalStorage. So every feature works on a
 * branch or in the past with no change to its code.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { MAIN_BRANCH } from '@homenet/shared';
import type { Db } from '../db/client.js';

export interface DbContext {
  db: Db;
  /** "main", a branch id, or "@<iso time>" for the timeline. */
  branch: string;
  readOnly: boolean;
}

const als = new AsyncLocalStorage<DbContext>();

/** Run fn with a different database as "current" (requests, lint refreshes, merges). */
export function runWithDb<T>(ctx: DbContext, fn: () => T): T {
  return als.run(ctx, fn);
}

/** The current context's branch ("main" outside any request). */
export function currentBranch(): string {
  return als.getStore()?.branch ?? MAIN_BRANCH;
}

export function currentContext(): DbContext | undefined {
  return als.getStore();
}

/**
 * A Db that forwards every property to the current context's database, or to `main` when there
 * is none (startup, timers, tests).
 */
export function routingDb(main: Db): Db {
  return new Proxy(main, {
    get(_target, prop) {
      const db = als.getStore()?.db ?? main;
      const v = Reflect.get(db, prop, db) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(db) : v;
    },
  });
}
