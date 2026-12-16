/** Part Picker builds (§6.2): builds, their lines, clone, the live report and exports. */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  buildToCsv,
  buildToMarkdown,
  zBuildClone,
  zBuildCreate,
  zBuildItemCreate,
  zBuildItemUpdate,
  zBuildQuery,
  zBuildUpdate,
  zDisplaySettings,
  zIdParams,
  zSiteQuery,
  type Build,
  type BuildListItem,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { getOrThrow, registerCrud } from '../core/crud.js';
import { badRequest } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { buildReport } from '../core/build-report.js';
import { latestPrices } from './catalog.js';
import { getSetting } from './misc.js';

type BuildItemRow = typeof s.buildItems.$inferSelect;

/** Room, rack, VLAN and replaced device must belong to the build's site. */
function checkRefs(m: Mutator, siteId: string, d: Record<string, unknown>) {
  const pairs: Array<[string, 'room' | 'rack' | 'vlan' | 'device']> = [
    ['roomId', 'room'],
    ['rackId', 'rack'],
    ['vlanId', 'vlan'],
    ['replacesDeviceId', 'device'],
  ];
  for (const [key, type] of pairs) {
    const id = d[key];
    if (typeof id === 'string' && m.require<{ siteId: string }>(type, id).siteId !== siteId)
      throw badRequest(`That ${type} is on another site`);
  }
}

function deleteBuild(m: Mutator, id: string) {
  for (const it of m.tx
    .select({ id: s.buildItems.id })
    .from(s.buildItems)
    .where(eq(s.buildItems.buildId, id))
    .all())
    m.delete('build_item', it.id);
  m.delete('build', id);
}

export async function buildRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/builds', { schema: { tags: ['Builds'], querystring: zSiteQuery } }, async (req) => {
    const builds = app.db
      .select()
      .from(s.builds)
      .where(eq(s.builds.siteId, req.query.siteId))
      .orderBy(asc(s.builds.createdAt))
      .all();
    const items = app.db.select().from(s.buildItems).all();
    const prices = latestPrices(app.db);
    return builds.map((b): BuildListItem => {
      const mine = items.filter((i) => i.buildId === b.id);
      return {
        ...(b as Build),
        itemCount: mine.reduce((sum, i) => sum + i.qty, 0),
        costCents: mine.reduce((sum, i) => sum + (prices.get(i.catalogItemId)?.priceCents ?? 0) * i.qty, 0),
      };
    });
  });

  r.get('/builds/:id', { schema: { tags: ['Builds'], params: zIdParams } }, async (req) =>
    getOrThrow(app.db, 'build', req.params.id),
  );

  r.post('/builds', { schema: { tags: ['Builds'], body: zBuildCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('site', req.body.siteId);
      return m.create('build', { ...req.body, options: req.body.options ?? null, shareToken: null });
    });
    return reply.code(201).send(row);
  });

  r.patch(
    '/builds/:id',
    { schema: { tags: ['Builds'], params: zIdParams, body: zBuildUpdate } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => {
        const cur = m.require<Build>('build', req.params.id);
        const patch: Record<string, unknown> = { ...req.body };
        if (req.body.options !== undefined)
          patch.options = req.body.options ? { ...(cur.options ?? {}), ...req.body.options } : null;
        return m.update('build', req.params.id, patch);
      }),
  );

  r.delete('/builds/:id', { schema: { tags: ['Builds'], params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => {
      m.require('build', req.params.id);
      deleteBuild(m, req.params.id);
    });
    return reply.code(204).send();
  });

  r.post(
    '/builds/:id/clone',
    { schema: { tags: ['Builds'], params: zIdParams, body: zBuildClone } },
    async (req, reply) => {
      const row = mutate(app.db, { actor: req.actor }, (m) => {
        const src = m.require<Build>('build', req.params.id);
        const copy = m.create<Build>('build', {
          siteId: src.siteId,
          name: req.body.name ?? `${src.name} (copy)`,
          kind: src.kind,
          notes: src.notes,
          options: src.options,
          shareToken: null,
        });
        for (const it of m.tx
          .select()
          .from(s.buildItems)
          .where(eq(s.buildItems.buildId, src.id))
          .orderBy(asc(s.buildItems.createdAt))
          .all()) {
          const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = it;
          m.create('build_item', { ...rest, buildId: copy.id });
        }
        return copy;
      });
      return reply.code(201).send(row);
    },
  );

  r.get('/builds/:id/report', { schema: { tags: ['Builds'], params: zIdParams } }, async (req) =>
    buildReport(app.db, req.params.id),
  );

  r.get(
    '/builds/:id/export',
    {
      schema: {
        tags: ['Builds'],
        params: zIdParams,
        querystring: z.object({ format: z.enum(['md', 'csv']).default('md') }),
      },
    },
    async (req, reply) => {
      const report = buildReport(app.db, req.params.id);
      const { currency } = zDisplaySettings.parse(getSetting(app.db, 'global', 'display') ?? {});
      const csv = req.query.format === 'csv';
      const slug =
        report.build.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'build';
      return reply
        .type(csv ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8')
        .header('content-disposition', `attachment; filename="${slug}.${req.query.format}"`)
        .send(csv ? buildToCsv(report, currency) : buildToMarkdown(report, currency));
    },
  );

  registerCrud(app, {
    entity: 'build_item',
    path: '/build-items',
    tag: 'Builds',
    create: zBuildItemCreate,
    update: zBuildItemUpdate,
    listQuery: zBuildQuery,
    listWhere: (q) => eq(s.buildItems.buildId, q.buildId),
    beforeCreate: (m, d) => {
      const b = m.require<Build>('build', d.buildId);
      m.require('catalog_item', d.catalogItemId);
      checkRefs(m, b.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const it = m.require<BuildItemRow>('build_item', id);
      const b = m.require<Build>('build', it.buildId);
      checkRefs(m, b.siteId, d);
      return d;
    },
  });
}
