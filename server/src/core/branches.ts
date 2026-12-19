/**
 * Plan branches and the timeline, as SQLite files next to the main database.
 *
 * Making a branch copies main twice with VACUUM INTO: `<id>.base.db` stays as it was (the common
 * ancestor for three-way merges) and `<id>.db` is where the branch's edits go. Requests that carry
 * the branch header run against the branch file (see dbctx.ts), so every feature works on a
 * branch unchanged. Diff compares base, branch and main row by row; merge replays the branch's
 * changes on main through mutate(), parents before children, so the audit log, search and live
 * events all see an ordinary edit.
 *
 * The timeline does the opposite: it copies main into a temporary file and undoes every audited
 * change made after the chosen moment, newest first. Those copies are read-only and a few are
 * kept for reuse.
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, gt, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import {
  entityTypeLabel,
  MAIN_BRANCH,
  mergeOrder,
  mergePatch,
  sideChange,
  threeWay,
  uuidv7,
  type BranchChange,
  type BranchView,
  type MergeResult,
  type PlanRow,
  type Resolution,
} from '@homenet/shared';
import { openDb, type Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import type { Config } from '../config.js';
import { runWithDb } from './dbctx.js';
import { conflict, notFound } from './errors.js';
import { mutate, type Actor, type Mutator } from './mutate.js';
import { rowKey, tableMetas, tableOfEntity, type TableMeta } from './tables.js';
import type { EntityType, Row } from './entities.js';

/** Entity types that aren't part of "the plan": accounts, observations, the template library. */
const NOT_BRANCHED = new Set([
  'user',
  'saved_view',
  'alert',
  'mac_sighting',
  'agent',
  'playbook_run',
  'catalog_price',
  'catalog_pack',
  'template',
  'plan_branch',
  'api_token',
  'webhook',
  'share_link',
]);

/** The tables a branch diff compares (registered entities and join tables). */
export function branchTables(): TableMeta[] {
  return [...tableMetas().values()].filter((m) => m.entityType && !NOT_BRANCHED.has(m.entityType));
}

const MAX_TIMELINE_COPIES = 3;

type BranchRow = typeof s.planBranches.$inferSelect;

function quote(file: string): string {
  return `'${file.replace(/'/g, "''")}'`;
}

function keyWhere(meta: TableMeta, row: Row): SQL {
  const t = meta.table as unknown as Record<string, SQLiteColumn>;
  return and(...meta.key.map((k) => eq(t[k]!, row[k])))!;
}

const strip = (row: Row): Row => {
  const { createdAt: _c, updatedAt: _u, ...rest } = row;
  return rest;
};

export class BranchStore {
  private readonly dir: string;
  private readonly timelineDir: string;
  private readonly dbs = new Map<string, Db>();
  private readonly timeline = new Map<string, { db: Db; file: string }>();

  constructor(
    private readonly main: Db,
    private readonly config: Config,
  ) {
    this.dir = path.join(config.dataDir, 'branches');
    this.timelineDir = path.join(config.dataDir, 'timeline');
    // Copies left behind by a previous run are stale.
    fs.rmSync(this.timelineDir, { recursive: true, force: true });
  }

  private files(id: string) {
    return { branch: path.join(this.dir, `${id}.db`), base: path.join(this.dir, `${id}.base.db`) };
  }

  hasFiles(id: string): boolean {
    return fs.existsSync(this.files(id).branch);
  }

  /** Copy main into a new branch's base and working files. */
  createFiles(id: string): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const f = this.files(id);
    this.main.$client.exec(`VACUUM INTO ${quote(f.base)}`);
    fs.copyFileSync(f.base, f.branch);
  }

  /** The branch's working database (opened once, kept open). */
  db(id: string): Db | null {
    const open = this.dbs.get(id);
    if (open) return open;
    if (!this.hasFiles(id)) return null;
    const db = openDb(this.files(id).branch, this.config.migrationsDir);
    this.dbs.set(id, db);
    return db;
  }

  /** An open branch's database, for routing a request. */
  openBranch(id: string): Db | null {
    const row = this.row(id);
    if (!row || row.status !== 'open') return null;
    return this.db(id);
  }

  private base(id: string): Db {
    return openDb(this.files(id).base, this.config.migrationsDir);
  }

  row(id: string): BranchRow | undefined {
    return this.main.select().from(s.planBranches).where(eq(s.planBranches.id, id)).get();
  }

  /** Close and delete a branch's files (after merging or abandoning it). */
  removeFiles(id: string): void {
    this.dbs.get(id)?.$client.close();
    this.dbs.delete(id);
    const f = this.files(id);
    for (const file of [f.branch, f.base, `${f.branch}-wal`, `${f.branch}-shm`])
      fs.rmSync(file, { force: true });
  }

  close(): void {
    for (const db of this.dbs.values()) db.$client.close();
    this.dbs.clear();
    for (const { db, file } of this.timeline.values()) {
      db.$client.close();
      fs.rmSync(file, { force: true });
    }
    this.timeline.clear();
  }

  // ---------------------------------------------------------------- diff

  /** Every row the branch changed, compared with the base and with main now. */
  changes(id: string): { changes: BranchChange[]; mainChanges: number } {
    const branch = this.db(id);
    if (!branch) throw conflict('This branch has no working copy any more (it was merged or abandoned)');
    const base = this.base(id);
    try {
      const out: BranchChange[] = [];
      let mainChanges = 0;
      for (const meta of branchTables()) {
        const index = (db: Db) =>
          new Map((db.select().from(meta.table).all() as Row[]).map((r) => [rowKey(meta, r), r]));
        const b = index(base);
        const r = index(branch);
        const m = index(this.main);
        for (const key of new Set([...b.keys(), ...m.keys()]))
          if (sideChange(b.get(key) ?? null, m.get(key) ?? null)) mainChanges++;
        for (const key of new Set([...b.keys(), ...r.keys()])) {
          const baseRow = b.get(key) ?? null;
          const branchRow = r.get(key) ?? null;
          const mainRow = m.get(key) ?? null;
          const t = threeWay(baseRow, branchRow, mainRow);
          if (!t.branch) continue;
          const row = (branchRow ?? baseRow)!;
          const type = meta.entityType!;
          out.push({
            ref: `${meta.name}:${key}`,
            table: meta.name,
            entityType: type,
            typeLabel: entityTypeLabel(type),
            key,
            label: meta.def ? meta.def.label(row) : key,
            siteId: this.siteOf(meta, row, branch),
            op: t.branch.op,
            keys: t.branch.keys,
            base: baseRow,
            branch: branchRow,
            main: mainRow,
            conflict: t.conflict,
          });
        }
      }
      out.sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || a.label.localeCompare(b.label));
      return { changes: out, mainChanges };
    } finally {
      base.$client.close();
    }
  }

  private siteOf(meta: TableMeta, row: Row, db: Db): string | null {
    if (typeof row.siteId === 'string') return row.siteId;
    try {
      return meta.def?.siteOf?.(row, db as never) ?? null;
    } catch {
      return null;
    }
  }

  /** Counts for the branch list (null once the files are gone). */
  summary(id: string): { changes: number; conflicts: number } | null {
    if (!this.hasFiles(id)) return null;
    const { changes } = this.changes(id);
    return { changes: changes.length, conflicts: changes.filter((c) => c.conflict).length };
  }

  // ---------------------------------------------------------------- merge

  /**
   * Replay the branch on main in one transaction. Conflicts follow `resolutions` (default: keep
   * main). Rows main has since removed are skipped unless the branch's version is chosen.
   */
  merge(id: string, actor: Actor, resolutions: Record<string, Resolution>): MergeResult {
    const row = this.row(id);
    if (!row) throw notFound('branch', id);
    if (row.status !== 'open') throw conflict(`This branch is ${row.status}`);
    const { changes } = this.changes(id);
    const metas = tableMetas();
    const order = mergeOrder(
      branchTables().map((m) => ({ name: m.name, dependsOn: m.foreignKeys.map((f) => f.table) })),
    );
    const byTable = new Map<string, BranchChange[]>();
    for (const c of changes) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c]);
    const result: MergeResult = { applied: 0, skipped: [] };
    /** Rows main keeps that the branch deleted: what they point at can't be deleted either. */
    const kept: BranchChange[] = [];

    const run = () =>
      mutate(this.main, { actor, branchId: MAIN_BRANCH }, (m) => {
        for (const table of order)
          for (const c of byTable.get(table) ?? [])
            if (c.op !== 'delete')
              this.applyForward(m, metas.get(table)!, c, resolutions[c.ref] ?? 'main', result);
        for (const table of [...order].reverse())
          for (const c of byTable.get(table) ?? [])
            if (c.op === 'delete')
              this.applyDelete(m, metas.get(table)!, c, resolutions[c.ref] ?? 'main', result, kept);
        m.update('plan_branch', id, { status: 'merged', mergedAt: new Date().toISOString() });
      });
    try {
      runWithDb({ db: this.main, branch: MAIN_BRANCH, readOnly: false }, run);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/FOREIGN KEY/i.test(msg))
        throw conflict(
          "Couldn't merge: something the branch uses was removed on main. Resolve the conflicts first.",
        );
      if (/UNIQUE/i.test(msg))
        throw conflict(
          "Couldn't merge: the branch adds something main now has too (a name or number in use).",
        );
      throw e;
    }
    this.removeFiles(id);
    return result;
  }

  private exists(m: Mutator, meta: TableMeta, row: Row): boolean {
    return !!m.tx.select().from(meta.table).where(keyWhere(meta, row)).get();
  }

  private insert(m: Mutator, meta: TableMeta, c: BranchChange, row: Row) {
    if (meta.def) m.create(meta.entityType as EntityType, strip(row));
    else {
      m.tx.insert(meta.table).values(row).run();
      m.recordRaw({
        entityType: meta.entityType!,
        entityId: c.key,
        op: 'create',
        siteId: c.siteId,
        before: null,
        after: row,
        label: c.label,
      });
    }
  }

  private applyForward(m: Mutator, meta: TableMeta, c: BranchChange, res: Resolution, out: MergeResult) {
    const branch = c.branch!;
    const live = this.exists(m, meta, branch)
      ? (m.tx.select().from(meta.table).where(keyWhere(meta, branch)).get() as Row)
      : null;
    if (c.op === 'create' && !live) {
      this.insert(m, meta, c, branch);
      out.applied++;
      return;
    }
    if (!live) {
      // Edited on the branch, removed on main.
      if (res === 'branch') {
        this.insert(m, meta, c, branch);
        out.applied++;
      } else out.skipped.push({ ref: c.ref, reason: 'Removed on main' });
      return;
    }
    const base = c.base ?? live;
    const patch = mergePatch(base, branch, live, res);
    if (c.op === 'create' && res === 'branch')
      for (const k of c.keys) if (JSON.stringify(live[k]) !== JSON.stringify(branch[k])) patch[k] = branch[k];
    if (!Object.keys(patch).length) {
      if (c.conflict) out.skipped.push({ ref: c.ref, reason: "Kept main's version" });
      return;
    }
    if (meta.def) m.update(meta.entityType as EntityType, c.key, patch);
    else m.tx.update(meta.table).set(patch).where(keyWhere(meta, branch)).run();
    out.applied++;
  }

  private applyDelete(
    m: Mutator,
    meta: TableMeta,
    c: BranchChange,
    res: Resolution,
    out: MergeResult,
    kept: BranchChange[],
  ) {
    const base = c.base!;
    if (!this.exists(m, meta, base)) return; // already gone (main removed it, or a cascade did)
    if (c.conflict?.kind === 'deleted-here-edited-on-main' && res === 'main') {
      out.skipped.push({ ref: c.ref, reason: 'Edited on main, kept' });
      kept.push(c);
      return;
    }
    // Deletes run children first, so anything kept that points here is already known. Deleting
    // this row would cascade the kept row away (or orphan it), so keep this one as well.
    const user = kept.find((k) => {
      const child = tableMetas().get(k.table);
      const row = (k.main ?? k.base) as Row | null;
      return child?.foreignKeys.some(
        (fk) =>
          fk.table === meta.name &&
          fk.columns.length === 1 &&
          meta.key.length === 1 &&
          row?.[fk.columns[0]!] === base[meta.key[0]!],
      );
    });
    if (user) {
      out.skipped.push({ ref: c.ref, reason: `Kept: ${user.typeLabel} ${user.label} on main still uses it` });
      kept.push(c);
      return;
    }
    if (meta.def) m.delete(meta.entityType as EntityType, c.key);
    else {
      m.tx.delete(meta.table).where(keyWhere(meta, base)).run();
      m.recordRaw({
        entityType: meta.entityType!,
        entityId: c.key,
        op: 'delete',
        siteId: c.siteId,
        before: base,
        after: null,
        label: c.label,
      });
    }
    out.applied++;
  }

  // ---------------------------------------------------------------- timeline

  /** A read-only copy of main as it was at `at` (an ISO time). */
  asOf(at: string): Db {
    const hit = this.timeline.get(at);
    if (hit) {
      // Most recently used goes last.
      this.timeline.delete(at);
      this.timeline.set(at, hit);
      return hit.db;
    }
    fs.mkdirSync(this.timelineDir, { recursive: true });
    const file = path.join(this.timelineDir, `${uuidv7()}.db`);
    this.main.$client.exec(`VACUUM INTO ${quote(file)}`);
    const db = openDb(file, this.config.migrationsDir);
    db.$client.pragma('foreign_keys = OFF');
    const events = this.main
      .select()
      .from(s.auditEvents)
      .where(gt(s.auditEvents.ts, at))
      .orderBy(desc(s.auditEvents.ts), desc(s.auditEvents.id))
      .all();
    db.transaction((tx) => {
      for (const e of events) {
        const meta = tableOfEntity(e.entityType);
        const row = (e.before ?? e.after) as Row | null;
        if (!meta || !row) continue;
        const where = keyWhere(meta, row);
        if (e.op === 'create') tx.delete(meta.table).where(where).run();
        else if (e.op === 'update' && e.before)
          tx.update(meta.table)
            .set(e.before as PlanRow)
            .where(where)
            .run();
        else if (e.op === 'delete' && e.before)
          tx.insert(meta.table)
            .values(e.before as PlanRow)
            .onConflictDoNothing()
            .run();
      }
      tx.delete(s.auditEvents).where(gt(s.auditEvents.ts, at)).run();
    });
    this.timeline.set(at, { db, file });
    while (this.timeline.size > MAX_TIMELINE_COPIES) {
      const [oldest, v] = this.timeline.entries().next().value!;
      this.timeline.delete(oldest);
      v.db.$client.close();
      fs.rmSync(v.file, { force: true });
    }
    return db;
  }
}

/** The list entry for a branch (the change count needs the files, so it's optional). */
export function branchView(store: BranchStore, main: Db, row: BranchRow, withCounts = true): BranchView {
  const project = main
    .select({ id: s.projects.id, name: s.projects.name })
    .from(s.projects)
    .where(eq(s.projects.branchId, row.id))
    .get();
  let counts: { changes: number; conflicts: number } | null = null;
  if (withCounts && row.status === 'open') {
    try {
      counts = store.summary(row.id);
    } catch {
      counts = null;
    }
  }
  return {
    id: row.id,
    siteId: row.siteId,
    name: row.name,
    description: row.description ?? null,
    status: row.status as BranchView['status'],
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    mergedAt: row.mergedAt,
    changes: counts?.changes ?? null,
    conflicts: counts?.conflicts ?? null,
  };
}
