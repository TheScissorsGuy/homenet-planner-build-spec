/**
 * Operations routes (Phase 15). All on main (see MAIN_ONLY in app.ts): they describe the real
 * network, not a plan branch.
 *
 *  - /agents/:id/actions, /agents/discovery   control actions and discovery sweeps (owner / editor)
 *  - /ops/discovery                           the approval queue for found hosts
 *  - /ops/config-targets, /ops/config-versions  config backups: targets, pulls, versions, diffs
 *  - /ops/incidents, /ops/maintenance          outage log and maintenance windows (CRUD, audited)
 *  - /ops/backup-plans, /ops/backups/coverage  where backups go, and 3-2-1 coverage
 *  - /ops/playbook                             the power-loss plan, its settings and runs
 */
import { asc, desc, eq, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CONFIG_PRESETS,
  PLAYBOOK_RUN_KINDS,
  PLAYBOOK_RUN_MODES,
  checkConfigTarget,
  toPatch,
  unifiedDiff,
  diffLines,
  zActionRequest,
  zBackupPlanCreate,
  zBackupPlanUpdate,
  zConfigTargetCreate,
  zConfigTargetUpdate,
  zDiscoveryApprove,
  zDiscoveryRequest,
  zId,
  zIdParams,
  zIncidentCreate,
  zIncidentUpdate,
  zMaintenanceCreate,
  zMaintenanceUpdate,
  zPlaybookSettings,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { registerCrud } from '../core/crud.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { badRequest, notFound } from '../core/errors.js';
import type { Row } from '../core/entities.js';
import { resolveFamilyAlerts } from './familyreports.js';

const tags = ['Operations'];
const owner = { role: 'owner' as const };
const siteQuery = z.object({ siteId: zId });

const requireSiteRow = (m: Mutator, siteId: string) => {
  if (!m.tx.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
};

export async function opsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const ops = app.ops;

  // ---------------------------------------------------------------- control & discovery

  r.post(
    '/agents/:id/actions',
    { config: owner, schema: { tags, params: zIdParams, body: zActionRequest } },
    async (req, reply) => reply.code(202).send(ops.requestAction(req.params.id, req.body, req.actor)),
  );
  r.post('/agents/discovery', { schema: { tags, body: zDiscoveryRequest } }, async (req, reply) =>
    reply.code(202).send(ops.requestDiscovery(req.body, req.actor)),
  );

  r.get(
    '/ops/discovery',
    {
      schema: {
        tags,
        querystring: siteQuery.extend({ status: z.enum(['new', 'approved', 'ignored']).optional() }),
      },
    },
    async (req) => ops.discoveryQueue(req.query.siteId, req.query.status),
  );
  r.post(
    '/ops/discovery/:id/approve',
    { schema: { tags, params: zIdParams, body: zDiscoveryApprove } },
    async (req) => ops.approveHost(req.params.id, req.body, req.actor),
  );
  r.post('/ops/discovery/:id/ignore', { schema: { tags, params: zIdParams } }, async (req) =>
    ops.setHostStatus(req.params.id, 'ignored'),
  );
  r.post('/ops/discovery/:id/restore', { schema: { tags, params: zIdParams } }, async (req) =>
    ops.setHostStatus(req.params.id, 'new'),
  );

  // ---------------------------------------------------------------- config backups

  r.get('/ops/config-presets', { schema: { tags } }, async () => CONFIG_PRESETS);
  r.get(
    '/ops/config-targets',
    { schema: { tags, querystring: siteQuery.extend({ deviceId: zId.optional() }) } },
    async (req) => ops.targets(req.query.siteId, req.query.deviceId),
  );
  r.post('/ops/config-targets', { schema: { tags, body: zConfigTargetCreate } }, async (req, reply) => {
    ops.checkTargetRefs(req.body);
    const row = mutate(app.mainDb, { actor: req.actor }, (m) => {
      requireSiteRow(m, req.body.siteId);
      return m.create<Row>('config_target', { ...req.body });
    });
    return reply.code(201).send(row);
  });
  r.patch(
    '/ops/config-targets/:id',
    { schema: { tags, params: zIdParams, body: zConfigTargetUpdate } },
    async (req) => {
      const cur = ops.target(req.params.id);
      const merged = { ...cur, ...req.body } as typeof cur;
      const check = checkConfigTarget({
        ...merged,
        method: merged.method as 'ssh' | 'https' | 'file',
        agentId: merged.agentId ?? '',
        notes: merged.notes,
      });
      if (!check.success) throw badRequest(check.error.issues.map((i) => i.message).join('; '));
      ops.checkTargetRefs(merged);
      // A different endpoint means a different host key: pin afresh on the next pull.
      const moved = merged.host !== cur.host || merged.port !== cur.port || merged.method !== cur.method;
      return mutate(app.mainDb, { actor: req.actor }, (m) =>
        m.update<Row>('config_target', cur.id, { ...req.body, ...(moved ? { fingerprint: null } : {}) }),
      );
    },
  );
  r.delete('/ops/config-targets/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    mutate(app.mainDb, { actor: req.actor }, (m) => m.delete('config_target', req.params.id));
    return reply.code(204).send();
  });
  r.post('/ops/config-targets/:id/pull', { schema: { tags, params: zIdParams } }, async (req, reply) =>
    reply.code(202).send(ops.pull(req.params.id, req.actor.name)),
  );
  r.post(
    '/ops/config-targets/:id/unpin',
    { config: owner, schema: { tags, params: zIdParams } },
    async (req) =>
      mutate(app.mainDb, { actor: req.actor }, (m) =>
        m.update<Row>('config_target', ops.target(req.params.id).id, { fingerprint: null }),
      ),
  );
  r.get('/ops/config-targets/:id/versions', { schema: { tags, params: zIdParams } }, async (req) =>
    ops.versions(req.params.id),
  );
  r.get('/ops/config-versions/:id', { schema: { tags, params: zIdParams } }, async (req) =>
    ops.version(req.params.id),
  );
  r.get('/ops/config-versions/:id/raw', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const v = ops.version(req.params.id);
    const t = ops.target(v.targetId);
    const name = `${t.name}-${v.pulledAt.replace(/[:.]/g, '-')}.txt`.replace(/[^\w.@-]+/g, '-');
    return reply
      .type('text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="${name}"`)
      .send(v.content);
  });
  r.get(
    '/ops/config-versions/:id/diff',
    {
      schema: {
        tags,
        params: zIdParams,
        querystring: z.object({ from: zId.optional(), format: z.enum(['json', 'unified']).default('json') }),
      },
    },
    async (req, reply) => {
      if (req.query.format === 'unified') {
        const to = ops.version(req.params.id);
        const d = ops.diff(req.params.id, req.query.from);
        const from = d.from ? ops.version(d.from.id) : null;
        return reply
          .type('text/plain; charset=utf-8')
          .send(
            unifiedDiff(
              diffLines(from?.content ?? '', to.content),
              from ? `a/${from.pulledAt}` : '/dev/null',
              `b/${to.pulledAt}`,
            ),
          );
      }
      return ops.diff(req.params.id, req.query.from);
    },
  );

  // ---------------------------------------------------------------- incidents & maintenance

  const bySite =
    <T extends { siteId: unknown }>(table: T) =>
    (q: { siteId: string }): SQL | undefined =>
      eq(table.siteId as Parameters<typeof eq>[0], q.siteId);

  registerCrud(app, {
    entity: 'incident',
    path: '/ops/incidents',
    tag: 'Operations',
    create: zIncidentCreate,
    update: zIncidentUpdate,
    listQuery: siteQuery,
    listWhere: bySite(s.incidents),
    orderBy: desc(s.incidents.startedAt),
    beforeCreate: (m, data) => {
      requireSiteRow(m, data.siteId);
      return data as Row;
    },
    // A family report's alert goes once the incident it opened is closed.
    afterWrite: (m, row, op) => {
      if (op === 'update') resolveFamilyAlerts(m, row as { id: string; endedAt: string | null });
    },
  });
  registerCrud(app, {
    entity: 'maintenance_window',
    path: '/ops/maintenance',
    tag: 'Operations',
    create: zMaintenanceCreate,
    update: zMaintenanceUpdate,
    listQuery: siteQuery,
    listWhere: bySite(s.maintenanceWindows),
    orderBy: desc(s.maintenanceWindows.startsAt),
    beforeCreate: (m, data) => {
      requireSiteRow(m, data.siteId);
      return data as Row;
    },
    beforeUpdate: (m, id, data) => {
      const cur = m.require<Row>('maintenance_window', id);
      const starts = (data.startsAt ?? cur.startsAt) as string;
      const ends = (data.endsAt ?? cur.endsAt) as string;
      if (Date.parse(ends) <= Date.parse(starts)) throw badRequest('Ends before it starts');
      return data as Row;
    },
  });

  // ---------------------------------------------------------------- backups

  const checkSubject = (m: Mutator, siteId: string, type: string, id: string) => {
    const table = type === 'device' ? s.devices : s.services;
    const row = m.tx.select({ siteId: table.siteId }).from(table).where(eq(table.id, id)).get();
    if (!row || row.siteId !== siteId) throw notFound(type, id);
  };
  registerCrud(app, {
    entity: 'backup_plan',
    path: '/ops/backup-plans',
    tag: 'Operations',
    create: zBackupPlanCreate,
    update: zBackupPlanUpdate,
    listQuery: siteQuery,
    listWhere: bySite(s.backupPlans),
    orderBy: asc(s.backupPlans.name),
    beforeCreate: (m, data) => {
      requireSiteRow(m, data.siteId);
      checkSubject(m, data.siteId, data.subjectType, data.subjectId);
      return data as Row;
    },
    beforeUpdate: (m, id, data) => {
      const cur = m.require<Row>('backup_plan', id);
      if (data.subjectType || data.subjectId)
        checkSubject(
          m,
          cur.siteId as string,
          (data.subjectType ?? cur.subjectType) as string,
          (data.subjectId ?? cur.subjectId) as string,
        );
      return data as Row;
    },
  });
  r.get('/ops/backups/coverage', { schema: { tags, querystring: siteQuery } }, async (req) =>
    ops.coverage(req.query.siteId),
  );

  // ---------------------------------------------------------------- power-loss playbook

  r.get('/ops/playbook', { schema: { tags, querystring: siteQuery } }, async (req) =>
    ops.playbook(req.query.siteId),
  );
  r.put(
    '/ops/playbook/settings',
    { config: owner, schema: { tags, querystring: siteQuery, body: toPatch(zPlaybookSettings) } },
    async (req) => ops.putPlaybookSettings(req.query.siteId, req.body, req.actor),
  );
  r.post(
    '/ops/playbook/runs',
    {
      config: owner,
      schema: {
        tags,
        body: z.object({
          siteId: zId,
          kind: z.enum(PLAYBOOK_RUN_KINDS),
          mode: z.enum(PLAYBOOK_RUN_MODES).default('checklist'),
        }),
      },
    },
    async (req, reply) =>
      reply.code(201).send(ops.startRun(req.body.siteId, req.body.kind, req.body.mode, req.actor)),
  );
  r.post(
    '/ops/playbook/runs/:id/cancel',
    { config: owner, schema: { tags, params: zIdParams } },
    async (req) => ops.cancelRun(req.params.id, req.actor),
  );
  r.post(
    '/ops/playbook/runs/:id/steps',
    {
      schema: {
        tags,
        params: zIdParams,
        body: z.object({ deviceId: zId, status: z.enum(['done', 'skipped', 'failed']) }),
      },
    },
    async (req) => ops.markRunStep(req.params.id, req.body.deviceId, req.body.status, req.actor),
  );
}
