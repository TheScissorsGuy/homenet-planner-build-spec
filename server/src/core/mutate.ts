/**
 * mutate() — the single choke point for every write.
 *
 * Inside one SQLite transaction it:
 *   1. stamps ids/timestamps and writes the row,
 *   2. records an audit_events row with full before/after (→ audit log, timeline scrubber),
 *   3. keeps the FTS search index in sync,
 * and only after COMMIT it publishes live events on the bus (→ WebSocket, lint engine, webhooks).
 *
 * Because everything funnels through here, plan branches (Phase 10) can redirect writes into
 * `branch_changes` by looking at ctx.branchId, without touching any feature code.
 */
import { eq, sql } from 'drizzle-orm';
import { MAIN_BRANCH, nowIso, uuidv7, type AuditOp, type LiveEvent, type Role } from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { changedKeys, summarize } from './audit.js';
import { bus } from './bus.js';
import { entityDef, idColumn, type EntityType, type Row } from './entities.js';
import { AppError, notFound } from './errors.js';

export type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface Actor {
  id: string | null;
  name: string;
  role: Role;
}

export interface MutationCtx {
  actor: Actor;
  branchId?: string;
}

export const SYSTEM_ACTOR: Actor = { id: null, name: 'System', role: 'owner' };

interface RawAuditInput {
  entityType: string;
  entityId: string;
  op: AuditOp;
  siteId: string | null;
  before: Row | null;
  after: Row | null;
  label: string;
}

/** Operations available inside a mutate() callback. All run in the same transaction. */
export class Mutator {
  readonly events: LiveEvent[] = [];
  readonly txId = uuidv7();

  constructor(
    readonly tx: DbTx,
    readonly ctx: MutationCtx,
  ) {}

  get<T = Row>(type: EntityType, id: string): T | undefined {
    const def = entityDef(type);
    return this.tx
      .select()
      .from(def.table)
      .where(eq(idColumn(def), id))
      .get() as T | undefined;
  }

  require<T = Row>(type: EntityType, id: string): T {
    const row = this.get<T>(type, id);
    if (!row) throw notFound(type.replace(/_/g, ' '), id);
    return row;
  }

  create<T = Row>(type: EntityType, data: Row): T {
    const def = entityDef(type);
    const key = def.idKey ?? 'id';
    const now = nowIso();
    const row: Row = { ...(key === 'id' ? { id: uuidv7() } : {}), ...data, createdAt: now, updatedAt: now };
    this.tx.insert(def.table).values(row).run();
    const after = this.require<Row>(type, row[key] as string);
    this.audit(type, 'create', null, after);
    return after as T;
  }

  update<T = Row>(type: EntityType, id: string, patch: Row): T {
    const def = entityDef(type);
    const before = this.require<Row>(type, id);
    const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    delete clean[def.idKey ?? 'id'];
    delete clean.createdAt;
    if (!changedKeys(before, { ...before, ...clean }).length) return before as T;
    this.tx
      .update(def.table)
      .set({ ...clean, updatedAt: nowIso() })
      .where(eq(idColumn(def), id))
      .run();
    const after = this.require<Row>(type, id);
    this.audit(type, 'update', before, after);
    return after as T;
  }

  delete<T = Row>(type: EntityType, id: string): T {
    const def = entityDef(type);
    const before = this.require<Row>(type, id);
    this.tx
      .delete(def.table)
      .where(eq(idColumn(def), id))
      .run();
    this.audit(type, 'delete', before, null);
    return before as T;
  }

  /** Record an audit event for writes that don't fit create/update/delete (e.g. join tables). */
  recordRaw(input: RawAuditInput): void {
    const keys = changedKeys(input.before, input.after);
    this.tx
      .insert(s.auditEvents)
      .values({
        id: uuidv7(),
        ts: nowIso(),
        actorId: this.ctx.actor.id,
        actorName: this.ctx.actor.name,
        siteId: input.siteId,
        branchId: this.ctx.branchId ?? MAIN_BRANCH,
        entityType: input.entityType,
        entityId: input.entityId,
        op: input.op,
        before: input.before,
        after: input.after,
        changedKeys: keys,
        summary: summarize(input.op, input.label, input.entityType, keys),
        txId: this.txId,
      })
      .run();
    this.events.push({
      type: 'entity',
      entityType: input.entityType,
      entityId: input.entityId,
      op: input.op,
      siteId: input.siteId,
    });
  }

  private audit(type: EntityType, op: AuditOp, before: Row | null, after: Row | null): void {
    const def = entityDef(type);
    const row = (after ?? before)!;
    const siteId = def.siteOf ? def.siteOf(row, this.tx) : ((row.siteId as string | undefined) ?? null);
    const id = String(row[def.idKey ?? 'id']);
    this.recordRaw({ entityType: type, entityId: id, op, siteId, before, after, label: def.label(row) });
    if (def.search) {
      const doc = op === 'delete' ? null : { ...def.search(row), url: def.url?.(row) ?? '/' };
      this.reindex(type, id, siteId, doc);
    }
  }

  private reindex(
    type: string,
    id: string,
    siteId: string | null,
    doc: { title: string; body: string; url: string } | null,
  ) {
    this.tx.run(sql`DELETE FROM search_index WHERE entity_type = ${type} AND entity_id = ${id}`);
    if (doc) {
      this.tx.run(
        sql`INSERT INTO search_index (entity_type, entity_id, site_id, url, title, body)
            VALUES (${type}, ${id}, ${siteId}, ${doc.url}, ${doc.title}, ${doc.body})`,
      );
    }
  }
}

/**
 * Run `fn` in a transaction with audit + search side effects; publish live events after commit.
 * Throws (and rolls back everything) if fn throws.
 */
export function mutate<T>(db: Db, ctx: MutationCtx, fn: (m: Mutator) => T): T {
  if (ctx.branchId && ctx.branchId !== MAIN_BRANCH) {
    throw new AppError(501, 'not_implemented', 'Plan branches arrive in Phase 10');
  }
  let m!: Mutator;
  const result = db.transaction((tx) => {
    m = new Mutator(tx, ctx);
    return fn(m);
  });
  bus.publish(m.events);
  return result;
}
