/**
 * Plan branches (§10.2) and the timeline (§10.3). These routes always work on main: they manage
 * branches rather than edit through one. Branch files and timeline copies live in BranchStore.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  migrationMarkdown,
  planMigration,
  zBranchCreate,
  zBranchMerge,
  zBranchUpdate,
  zIdParams,
  zMigrationToProject,
  type BranchDiff,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { branchView } from '../core/branches.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { mutate } from '../core/mutate.js';

const tags = ['Branches'];

export async function branchRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const main = app.mainDb;
  const store = app.branches;

  const requireBranch = (id: string) => {
    const row = store.row(id);
    if (!row) throw notFound('branch', id);
    return row;
  };
  const diff = (id: string): BranchDiff => {
    const row = requireBranch(id);
    if (row.status !== 'open')
      throw conflict(`This branch is ${row.status}; there's nothing left to compare`);
    const { changes, mainChanges } = store.changes(id);
    return {
      branch: branchView(store, main, row, false),
      changes,
      mainChanges,
      conflicts: changes.filter((c) => c.conflict).length,
    };
  };

  r.get('/branches', { schema: { tags, querystring: z.object({ siteId: z.string() }) } }, async (req) =>
    main
      .select()
      .from(s.planBranches)
      .where(eq(s.planBranches.siteId, req.query.siteId))
      .orderBy(asc(s.planBranches.status), sql`${s.planBranches.createdAt} desc`)
      .all()
      .map((row) => branchView(store, main, row)),
  );

  r.get('/branches/:id', { schema: { tags, params: zIdParams } }, async (req) =>
    branchView(store, main, requireBranch(req.params.id)),
  );

  /** Make a branch: a copy of the whole plan as it is now. */
  r.post('/branches', { schema: { tags, body: zBranchCreate } }, async (req, reply) => {
    const { projectId, ...data } = req.body;
    const row = mutate(main, { actor: req.actor }, (m) => {
      m.require('site', data.siteId);
      if (projectId) {
        const p = m.require<{ siteId: string; branchId: string | null }>('project', projectId);
        if (p.siteId !== data.siteId) throw badRequest('The project is in another site');
      }
      return m.create<typeof s.planBranches.$inferSelect>('plan_branch', {
        ...data,
        createdBy: req.actor.name,
        status: 'open',
      });
    });
    try {
      store.createFiles(row.id);
    } catch (e) {
      mutate(main, { actor: req.actor }, (m) => m.delete('plan_branch', row.id));
      throw e;
    }
    if (projectId)
      mutate(main, { actor: req.actor }, (m) => m.update('project', projectId, { branchId: row.id }));
    return reply.code(201).send(branchView(store, main, store.row(row.id)!));
  });

  r.patch('/branches/:id', { schema: { tags, params: zIdParams, body: zBranchUpdate } }, async (req) => {
    const cur = requireBranch(req.params.id);
    const { projectId, ...patch } = req.body;
    if (patch.status === 'abandoned' && cur.status !== 'open') throw conflict(`This branch is ${cur.status}`);
    mutate(main, { actor: req.actor }, (m) => {
      if (Object.keys(patch).length) m.update('plan_branch', cur.id, patch);
      if (projectId !== undefined) {
        for (const p of m.tx.select().from(s.projects).where(eq(s.projects.branchId, cur.id)).all())
          m.update('project', p.id, { branchId: null });
        if (projectId) m.update('project', projectId, { branchId: cur.id });
      }
    });
    if (patch.status === 'abandoned') {
      store.removeFiles(cur.id);
      app.lint.dropBranch(cur.id);
    }
    return branchView(store, main, requireBranch(cur.id));
  });

  r.delete('/branches/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const cur = requireBranch(req.params.id);
    store.removeFiles(cur.id);
    app.lint.dropBranch(cur.id);
    mutate(main, { actor: req.actor }, (m) => {
      for (const p of m.tx.select().from(s.projects).where(eq(s.projects.branchId, cur.id)).all())
        m.update('project', p.id, { branchId: null });
      m.delete('plan_branch', cur.id);
    });
    return reply.code(204).send();
  });

  r.get('/branches/:id/diff', { schema: { tags, params: zIdParams } }, async (req) => diff(req.params.id));

  /** Replay the branch on main (conflicts resolved per row; default keeps main). */
  r.post('/branches/:id/merge', { schema: { tags, params: zIdParams, body: zBranchMerge } }, async (req) => {
    const result = store.merge(req.params.id, req.actor, req.body.resolutions);
    app.lint.dropBranch(req.params.id);
    return result;
  });

  // ---- migration planner ----
  r.get('/branches/:id/migration', { schema: { tags, params: zIdParams } }, async (req) =>
    planMigration(diff(req.params.id).changes),
  );

  r.get('/branches/:id/migration.md', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const d = diff(req.params.id);
    const slug = d.branch.name.replace(/[^\w.-]+/g, '-').toLowerCase();
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="migration-${slug}.md"`)
      .send(migrationMarkdown(d.branch.name, planMigration(d.changes)));
  });

  /** Add the plan to a project as tasks, chained by their dependencies, with rollback notes. */
  r.post(
    '/branches/:id/migration/project',
    { schema: { tags, params: zIdParams, body: zMigrationToProject } },
    async (req) => {
      const d = diff(req.params.id);
      const steps = planMigration(d.changes);
      if (!steps.length) throw badRequest('The branch has no changes to plan');
      const refsByRef = new Map(d.changes.map((c) => [c.ref, c]));
      return mutate(main, { actor: req.actor }, (m) => {
        const project = m.require<{ id: string; siteId: string }>('project', req.body.projectId);
        if (project.siteId !== d.branch.siteId) throw badRequest('The project is in another site');
        const last =
          m.tx
            .select({ v: max(s.projectTasks.sort) })
            .from(s.projectTasks)
            .where(eq(s.projectTasks.projectId, project.id))
            .get()?.v ?? -1;
        const taskOf = new Map<string, string>();
        steps.forEach((step, i) => {
          const c = refsByRef.get(step.ref);
          const link =
            c && ['device', 'room', 'rack', 'link'].includes(c.entityType) && c.op !== 'delete' && c.base
              ? [{ entityType: c.entityType, entityId: c.key }]
              : [];
          const t = m.create<{ id: string }>('project_task', {
            projectId: project.id,
            title: `${i + 1}. ${step.title}`,
            notes: [`${step.phase}.`, step.detail].filter(Boolean).join(' '),
            rollback: step.rollback,
            links: link,
            sort: last + 1 + i,
          });
          taskOf.set(step.id, t.id);
        });
        for (const step of steps)
          for (const a of step.after) {
            const taskId = taskOf.get(step.id)!;
            const dep = taskOf.get(a)!;
            m.tx.insert(s.taskDeps).values({ taskId, dependsOnTaskId: dep }).run();
            m.recordRaw({
              entityType: 'task_dep',
              entityId: `${taskId}:${dep}`,
              op: 'create',
              siteId: project.siteId,
              before: null,
              after: { taskId, dependsOnTaskId: dep },
              label: `${step.title} dependency`,
            });
          }
        m.update('project', project.id, { branchId: d.branch.id });
        return { tasks: steps.length };
      });
    },
  );

  // ---- timeline ----
  /** The span the timeline can show, and how many changes happened each day (for tick marks). */
  r.get(
    '/timeline',
    { schema: { tags: ['Timeline'], querystring: z.object({ siteId: z.string() }) } },
    async (req) => {
      const days = main
        .select({ day: sql<string>`substr(${s.auditEvents.ts}, 1, 10)`, n: sql<number>`count(*)` })
        .from(s.auditEvents)
        .where(and(eq(s.auditEvents.siteId, req.query.siteId), inArray(s.auditEvents.branchId, ['main'])))
        .groupBy(sql`1`)
        .orderBy(sql`1`)
        .all();
      return { first: days[0]?.day ?? null, days };
    },
  );
}
