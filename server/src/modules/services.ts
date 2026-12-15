/** Services: anything that runs (OS/VM/container/app), nested via parentServiceId, plus dependencies. */
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { zId, zIdParams, zServiceCreate, zServiceDep, zServiceUpdate, type Service } from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { registerCrud } from '../core/crud.js';
import { badRequest, conflict } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { assertInSite } from './place.js';

/** Walk up the parent chain; refuse a parent that would create a cycle. */
function assertNoCycle(m: Mutator, id: string, parentId: string | null | undefined) {
  let cur = parentId;
  for (let i = 0; cur && i < 100; i++) {
    if (cur === id) throw badRequest('A service cannot be nested inside itself');
    cur = m.require<Service>('service', cur).parentServiceId;
  }
}

/** True if `from` already (transitively) depends on `to`. */
function dependsOn(m: Mutator, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of m.tx.select().from(s.serviceDeps).where(eq(s.serviceDeps.serviceId, cur)).all()) {
      stack.push(d.dependsOnServiceId);
    }
  }
  return false;
}

export async function serviceRoutes(app: FastifyInstance): Promise<void> {
  registerCrud(app, {
    entity: 'service',
    path: '/services',
    tag: 'Services',
    create: zServiceCreate,
    update: zServiceUpdate,
    listQuery: z.object({ siteId: zId, hostDeviceId: zId.optional() }),
    listWhere: (q) =>
      and(
        eq(s.services.siteId, q.siteId),
        q.hostDeviceId ? eq(s.services.hostDeviceId, q.hostDeviceId) : undefined,
      ),
    orderBy: asc(s.services.name),
    beforeCreate: (m, d) => {
      if (d.hostDeviceId) assertInSite(m, 'device', d.hostDeviceId, d.siteId);
      if (d.parentServiceId) {
        const parent = m.require<Service>('service', d.parentServiceId);
        if (parent.siteId !== d.siteId) throw badRequest('Parent service is in a different site');
        // A nested service inherits its physical host from the parent.
        return { ...d, hostDeviceId: d.hostDeviceId ?? parent.hostDeviceId };
      }
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<Service>('service', id);
      if (d.hostDeviceId) assertInSite(m, 'device', d.hostDeviceId, cur.siteId);
      if (d.parentServiceId !== undefined) assertNoCycle(m, id, d.parentServiceId);
      return d;
    },
    beforeDelete: (m, id) => {
      const kids = m.tx
        .select({ id: s.services.id })
        .from(s.services)
        .where(eq(s.services.parentServiceId, id))
        .all();
      if (kids.length) throw conflict(`Remove or move its ${kids.length} nested service(s) first`);
      m.tx
        .delete(s.serviceDeps)
        .where(or(eq(s.serviceDeps.serviceId, id), eq(s.serviceDeps.dependsOnServiceId, id)))
        .run();
    },
  });

  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/service-deps',
    { schema: { tags: ['Services'], querystring: z.object({ siteId: zId }) } },
    async (req) => {
      const ids = app.db
        .select({ id: s.services.id })
        .from(s.services)
        .where(eq(s.services.siteId, req.query.siteId))
        .all();
      if (!ids.length) return [];
      return app.db
        .select()
        .from(s.serviceDeps)
        .where(
          inArray(
            s.serviceDeps.serviceId,
            ids.map((x) => x.id),
          ),
        )
        .all();
    },
  );

  r.post(
    '/services/:id/deps',
    { schema: { tags: ['Services'], params: zIdParams, body: zServiceDep } },
    async (req, reply) => {
      mutate(app.db, { actor: req.actor }, (m) => {
        const svc = m.require<Service>('service', req.params.id);
        const target = m.require<Service>('service', req.body.dependsOnServiceId);
        if (svc.id === target.id) throw badRequest('A service cannot depend on itself');
        if (svc.siteId !== target.siteId) throw badRequest('Both services must be in the same site');
        if (dependsOn(m, target.id, svc.id)) throw conflict(`${target.name} already depends on ${svc.name}`);
        m.tx
          .insert(s.serviceDeps)
          .values({ serviceId: svc.id, dependsOnServiceId: target.id, kind: req.body.kind })
          .onConflictDoUpdate({
            target: [s.serviceDeps.serviceId, s.serviceDeps.dependsOnServiceId],
            set: { kind: req.body.kind },
          })
          .run();
        m.recordRaw({
          entityType: 'service_dep',
          entityId: `${svc.id}:${target.id}`,
          op: 'create',
          siteId: svc.siteId,
          before: null,
          after: { serviceId: svc.id, dependsOnServiceId: target.id, kind: req.body.kind },
          label: `${svc.name} → ${target.name}`,
        });
      });
      return reply.code(201).send({ ok: true });
    },
  );

  r.delete(
    '/services/:id/deps/:depId',
    { schema: { tags: ['Services'], params: z.object({ id: zId, depId: zId }) } },
    async (req, reply) => {
      mutate(app.db, { actor: req.actor }, (m) => {
        const svc = m.require<Service>('service', req.params.id);
        const where = and(
          eq(s.serviceDeps.serviceId, svc.id),
          eq(s.serviceDeps.dependsOnServiceId, req.params.depId),
        );
        const before = m.tx.select().from(s.serviceDeps).where(where).get();
        if (!before) return;
        m.tx.delete(s.serviceDeps).where(where).run();
        const target = m.get<Service>('service', req.params.depId);
        m.recordRaw({
          entityType: 'service_dep',
          entityId: `${svc.id}:${req.params.depId}`,
          op: 'delete',
          siteId: svc.siteId,
          before,
          after: null,
          label: `${svc.name} → ${target?.name ?? req.params.depId}`,
        });
      });
      return reply.code(204).send();
    },
  );
}
