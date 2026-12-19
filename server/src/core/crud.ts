/**
 * Generic CRUD route factory for simple entities. Every write goes through mutate(), so these
 * routes get audit logging, search indexing and live events for free.
 */
import { asc, eq, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { type z } from 'zod';
import { zIdParams, type Role } from '@homenet/shared';
import { entityDef, idColumn, type EntityType, type Row } from './entities.js';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { mutate, type Mutator } from './mutate.js';
import { notFound } from './errors.js';
import type { Db } from '../db/client.js';

export interface CrudOptions<C extends z.ZodType, U extends z.ZodType, Q extends z.ZodType> {
  entity: EntityType;
  path: string;
  tag: string;
  create: C;
  update: U;
  listQuery: Q;
  listWhere: (q: z.infer<Q>, req: FastifyRequest) => SQL | undefined;
  orderBy?: SQL | SQL[];
  deleteRole?: Role;
  /** Validate references / derive fields before insert. */
  beforeCreate?: (m: Mutator, data: z.infer<C>) => Row;
  beforeUpdate?: (m: Mutator, id: string, data: z.infer<U>) => Row;
  /** Clean up dependents (with audit) before the row is deleted. */
  beforeDelete?: (m: Mutator, id: string) => void;
  /** Keep derived data in step after a write, in the same transaction (row = the deleted row on delete). */
  afterWrite?: (m: Mutator, row: Row, op: 'create' | 'update' | 'delete') => void;
}

export function registerCrud<C extends z.ZodType, U extends z.ZodType, Q extends z.ZodType>(
  app: FastifyInstance,
  o: CrudOptions<C, U, Q>,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const def = entityDef(o.entity);
  const { table } = def;
  const createdAt = (table as unknown as Record<string, SQLiteColumn>).createdAt!;

  r.get(o.path, { schema: { tags: [o.tag], querystring: o.listQuery } }, async (req) => {
    const order = o.orderBy ?? asc(createdAt);
    return app.db
      .select()
      .from(table)
      .where(o.listWhere(req.query as z.infer<Q>, req))
      .orderBy(...(Array.isArray(order) ? order : [order]))
      .all();
  });

  r.get(`${o.path}/:id`, { schema: { tags: [o.tag], params: zIdParams } }, async (req) =>
    getOrThrow(app.db, o.entity, req.params.id),
  );

  r.post(`${o.path}`, { schema: { tags: [o.tag], body: o.create } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      const data = o.beforeCreate ? o.beforeCreate(m, req.body as z.infer<C>) : (req.body as Row);
      const row = m.create<Row>(o.entity, data);
      o.afterWrite?.(m, row, 'create');
      return row;
    });
    return reply.code(201).send(row);
  });

  r.patch(`${o.path}/:id`, { schema: { tags: [o.tag], params: zIdParams, body: o.update } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const data = o.beforeUpdate
        ? o.beforeUpdate(m, req.params.id, req.body as z.infer<U>)
        : (req.body as Row);
      const row = m.update<Row>(o.entity, req.params.id, data);
      o.afterWrite?.(m, row, 'update');
      return row;
    }),
  );

  r.delete(
    `${o.path}/:id`,
    { schema: { tags: [o.tag], params: zIdParams }, config: { role: o.deleteRole ?? 'editor' } },
    async (req, reply) => {
      mutate(app.db, { actor: req.actor }, (m) => {
        o.beforeDelete?.(m, req.params.id);
        const row = o.afterWrite ? m.require<Row>(o.entity, req.params.id) : null;
        m.delete(o.entity, req.params.id);
        if (row) o.afterWrite!(m, row, 'delete');
      });
      return reply.code(204).send();
    },
  );
}

/** Read one row by id or throw 404. */
export function getOrThrow<T = Row>(db: Db, entity: EntityType, id: string): T {
  const def = entityDef(entity);
  const row = db
    .select()
    .from(def.table)
    .where(eq(idColumn(def), id))
    .get();
  if (!row) throw notFound(entity.replace(/_/g, ' '), id);
  return row as T;
}
