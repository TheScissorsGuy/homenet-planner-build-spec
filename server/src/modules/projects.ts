/**
 * Projects (§6.3): projects, BOM lines with purchase tracking, the install flow into Inventory, tasks with
 * dependencies, journal entries, and sending a Part Picker build to a project as its BOM.
 */
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { type z } from 'zod';
import {
  bomLinesFromBuild,
  bomToCsv,
  deviceFromCatalog,
  deviceTypeFor,
  orderTasks,
  remainingQty,
  spendByYear,
  wouldCreateCycle,
  zBomFromBuild,
  zBomInstall,
  zBomLineCreate,
  zBomLineUpdate,
  zDeviceCreate,
  zIdParams,
  zJournalCreate,
  zJournalUpdate,
  zProjectCreate,
  zProjectUpdate,
  zSiteQuery,
  zTaskCreate,
  zTaskReorder,
  zTaskUpdate,
  type BomLine,
  type BomLineView,
  type BomStatus,
  type Build,
  type CatalogItem,
  type InstallResult,
  type JournalEntry,
  type Project,
  type ProjectDetail,
  type ProjectListItem,
  type ProjectTask,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { buildReport } from '../core/build-report.js';
import { createDevice } from './devices/service.js';
import { NOT_IN_A_ROOM, roomAt } from '../core/cabling.js';
import { deleteAttachments, listAttachments, removeFiles } from './attachments.js';

type Reader = Pick<Db, 'select'>;
const today = (): string => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------- reads

function taskRows(db: Reader, projectIds: string[]): ProjectTask[] {
  if (!projectIds.length) return [];
  const rows = db
    .select()
    .from(s.projectTasks)
    .where(inArray(s.projectTasks.projectId, projectIds))
    .orderBy(asc(s.projectTasks.sort))
    .all();
  const ids = rows.map((t) => t.id);
  const deps = ids.length ? db.select().from(s.taskDeps).where(inArray(s.taskDeps.taskId, ids)).all() : [];
  return rows.map(
    (t) =>
      ({
        ...t,
        dependsOn: deps.filter((d) => d.taskId === t.id).map((d) => d.dependsOnTaskId),
      }) as ProjectTask,
  );
}

function lineViews(db: Reader, projectId: string): BomLineView[] {
  const rows = db
    .select()
    .from(s.bomLines)
    .where(eq(s.bomLines.projectId, projectId))
    .orderBy(asc(s.bomLines.createdAt))
    .all() as BomLine[];
  const itemIds = [...new Set(rows.map((l) => l.catalogItemId).filter((x): x is string => !!x))];
  const items = new Map(
    (itemIds.length
      ? db.select().from(s.catalogItems).where(inArray(s.catalogItems.id, itemIds)).all()
      : []
    ).map((i) => [i.id, i as CatalogItem]),
  );
  const counts = new Map<string, number>();
  for (const a of listAttachments(
    db,
    'bom_line',
    rows.map((l) => l.id),
  ))
    counts.set(a.ownerId, (counts.get(a.ownerId) ?? 0) + 1);
  return rows.map((l) => {
    const item = l.catalogItemId ? items.get(l.catalogItemId) : undefined;
    return {
      ...l,
      item: item
        ? { id: item.id, name: item.name, category: item.category, vendor: item.vendor, model: item.model }
        : null,
      label: l.description || item?.name || 'Unnamed line',
      category: item?.category ?? 'other',
      becomesDevice: item ? deviceTypeFor(item) != null : false,
      attachmentCount: counts.get(l.id) ?? 0,
    };
  });
}

export function projectDetail(db: Reader, id: string): ProjectDetail {
  const project = db.select().from(s.projects).where(eq(s.projects.id, id)).get() as Project | undefined;
  if (!project) throw notFound('project', id);
  const lines = lineViews(db, id);
  const tasks = orderTasks(taskRows(db, [id]));
  const journal = db
    .select()
    .from(s.journalEntries)
    .where(eq(s.journalEntries.projectId, id))
    .orderBy(asc(s.journalEntries.date), asc(s.journalEntries.createdAt))
    .all() as JournalEntry[];
  const builds = db
    .select({ id: s.builds.id, name: s.builds.name })
    .from(s.projectBuilds)
    .innerJoin(s.builds, eq(s.builds.id, s.projectBuilds.buildId))
    .where(eq(s.projectBuilds.projectId, id))
    .all();

  // What the project touches: BOM placements, task links, and devices it installed.
  const roomIds = new Set<string>();
  const rackIds = new Set<string>();
  const deviceIds = new Set<string>();
  for (const l of lines) {
    if (l.roomId) roomIds.add(l.roomId);
    if (l.rackId) rackIds.add(l.rackId);
    l.installedDeviceIds.forEach((d) => deviceIds.add(d));
  }
  for (const t of tasks)
    for (const k of t.links) {
      if (k.entityType === 'room') roomIds.add(k.entityId);
      else if (k.entityType === 'rack') rackIds.add(k.entityId);
      else if (k.entityType === 'device') deviceIds.add(k.entityId);
    }
  const named = <T extends { id: string; name: string }>(rows: T[]) =>
    rows.map(({ id: i, name }) => ({ id: i, name })).sort((a, b) => a.name.localeCompare(b.name));
  const devices = deviceIds.size
    ? db
        .select({
          id: s.devices.id,
          name: s.devices.name,
          rackId: s.devices.rackId,
          roomId: s.devices.roomId,
        })
        .from(s.devices)
        .where(inArray(s.devices.id, [...deviceIds]))
        .all()
    : [];
  for (const d of devices) {
    if (d.rackId) rackIds.add(d.rackId);
    if (d.roomId) roomIds.add(d.roomId);
  }
  return {
    project,
    lines,
    tasks,
    journal,
    attachments: listAttachments(db, 'project', [id]),
    builds,
    touches: {
      rooms: roomIds.size
        ? named(
            db
              .select({ id: s.rooms.id, name: s.rooms.name })
              .from(s.rooms)
              .where(inArray(s.rooms.id, [...roomIds]))
              .all(),
          )
        : [],
      racks: rackIds.size
        ? named(
            db
              .select({ id: s.racks.id, name: s.racks.name })
              .from(s.racks)
              .where(inArray(s.racks.id, [...rackIds]))
              .all(),
          )
        : [],
      devices: named(devices),
    },
  };
}

// ---------------------------------------------------------------- writes

/** Each referenced row must exist and be on the project's site. */
function checkSite(
  m: Mutator,
  siteId: string,
  refs: Array<[string | null | undefined, 'room' | 'rack' | 'device' | 'link' | 'floor']>,
) {
  for (const [id, type] of refs) {
    if (id && m.require<{ siteId: string }>(type, id).siteId !== siteId)
      throw badRequest(`That ${type === 'link' ? 'cable' : type} is on another site`);
  }
}

/** Fill purchase dates when a line moves forward, unless the user set them. */
function autoDates(status: BomStatus | undefined, cur: Partial<BomLine>, patch: Record<string, unknown>) {
  if (!status) return;
  const has = (k: 'orderedAt' | 'receivedAt') => patch[k] !== undefined || cur[k];
  if (['ordered', 'shipped', 'received', 'installed'].includes(status) && !has('orderedAt'))
    patch.orderedAt = today();
  if (['received', 'installed'].includes(status) && !has('receivedAt')) patch.receivedAt = today();
}

function deleteProject(m: Mutator, id: string): string[] {
  const lineIds = m.tx
    .select({ id: s.bomLines.id })
    .from(s.bomLines)
    .where(eq(s.bomLines.projectId, id))
    .all()
    .map((r) => r.id);
  const journalIds = m.tx
    .select({ id: s.journalEntries.id })
    .from(s.journalEntries)
    .where(eq(s.journalEntries.projectId, id))
    .all()
    .map((r) => r.id);
  const files = [
    ...deleteAttachments(m, 'bom_line', lineIds),
    ...deleteAttachments(m, 'journal_entry', journalIds),
    ...deleteAttachments(m, 'project', [id]),
  ];
  for (const t of taskRows(m.tx, [id])) deleteTask(m, t.id);
  for (const l of lineIds) m.delete('bom_line', l);
  for (const j of journalIds) m.delete('journal_entry', j);
  m.tx.delete(s.projectBuilds).where(eq(s.projectBuilds.projectId, id)).run();
  m.delete('project', id);
  return files;
}

function setDeps(m: Mutator, task: ProjectTask, wanted: string[], siteId: string) {
  const siblings = taskRows(m.tx, [task.projectId]);
  const valid = new Set(siblings.map((t) => t.id));
  const want = [...new Set(wanted)];
  for (const d of want) {
    if (!valid.has(d)) throw badRequest('A task can only depend on tasks in the same project');
  }
  // Check cycles against the graph with this task's new dependencies.
  const graph = siblings.map((t) => (t.id === task.id ? { ...t, dependsOn: [] } : t));
  for (const d of want) {
    if (wouldCreateCycle(graph, task.id, d)) {
      const other = siblings.find((t) => t.id === d)!;
      throw conflict(
        d === task.id
          ? 'A task cannot depend on itself'
          : `“${other.title}” already depends on “${task.title}”`,
      );
    }
    graph.find((t) => t.id === task.id)!.dependsOn.push(d);
  }
  const have = new Set(task.dependsOn);
  const label = (d: string) => `${task.title} → ${siblings.find((t) => t.id === d)?.title ?? d}`;
  for (const d of want.filter((x) => !have.has(x))) {
    m.tx.insert(s.taskDeps).values({ taskId: task.id, dependsOnTaskId: d }).run();
    m.recordRaw({
      entityType: 'task_dep',
      entityId: `${task.id}:${d}`,
      op: 'create',
      siteId,
      before: null,
      after: { taskId: task.id, dependsOnTaskId: d },
      label: label(d),
    });
  }
  for (const d of task.dependsOn.filter((x) => !want.includes(x))) {
    m.tx
      .delete(s.taskDeps)
      .where(and(eq(s.taskDeps.taskId, task.id), eq(s.taskDeps.dependsOnTaskId, d)))
      .run();
    m.recordRaw({
      entityType: 'task_dep',
      entityId: `${task.id}:${d}`,
      op: 'delete',
      siteId,
      before: { taskId: task.id, dependsOnTaskId: d },
      after: null,
      label: label(d),
    });
  }
}

function deleteTask(m: Mutator, id: string) {
  const t = m.require<ProjectTask>('project_task', id);
  const siteId = m.require<Project>('project', t.projectId).siteId;
  const deps = m.tx
    .select()
    .from(s.taskDeps)
    .all()
    .filter((d) => d.taskId === id || d.dependsOnTaskId === id);
  for (const d of deps)
    m.recordRaw({
      entityType: 'task_dep',
      entityId: `${d.taskId}:${d.dependsOnTaskId}`,
      op: 'delete',
      siteId,
      before: d,
      after: null,
      label: `${t.title} dependency`,
    });
  m.tx
    .delete(s.taskDeps)
    .where(or(eq(s.taskDeps.taskId, id), eq(s.taskDeps.dependsOnTaskId, id)))
    .run();
  m.delete('project_task', id);
}

function checkTaskRefs(
  m: Mutator,
  siteId: string,
  body: {
    assigneeUserId?: string | null;
    links?: Array<{ entityType: 'device' | 'room' | 'rack' | 'link'; entityId: string }>;
  },
) {
  if (body.assigneeUserId) m.require('user', body.assigneeUserId);
  checkSite(
    m,
    siteId,
    (body.links ?? []).map((k) => [k.entityId, k.entityType]),
  );
}

export function installLine(m: Mutator, lineId: string, input: z.output<typeof zBomInstall>): InstallResult {
  const line = m.require<BomLine>('bom_line', lineId);
  const project = m.require<Project>('project', line.projectId);
  if (line.status === 'returned') throw badRequest('This line was returned');
  const left = remainingQty(line);
  if (input.qty > left) throw badRequest(`Only ${left} left to install on this line`);
  const item = line.catalogItemId ? m.require<CatalogItem>('catalog_item', line.catalogItemId) : null;
  const template = item ? deviceFromCatalog(item) : null;
  let roomId = input.roomId !== undefined ? input.roomId : line.roomId;
  const rackId = input.rackId !== undefined ? input.rackId : line.rackId;
  // Dropped on the floor plan: the point decides the room.
  let pos: [number, number] | null = null;
  if (input.floorId && input.posX != null && input.posY != null) {
    if (input.qty !== 1) throw badRequest('Place one unit at a time on the plan');
    checkSite(m, project.siteId, [[input.floorId, 'floor']]);
    pos = [input.posX, input.posY];
    const room = roomAt(m.tx, project.siteId, input.floorId, pos);
    if (!room) throw badRequest(NOT_IN_A_ROOM);
    roomId = room.id;
  }
  checkSite(m, project.siteId, [
    [roomId, 'room'],
    [rackId, 'rack'],
  ]);

  const deviceIds: string[] = [];
  if (template) {
    const names = input.names.map((n) => n.trim());
    if (names.length !== input.qty) throw badRequest(`Give a name for each of the ${input.qty} devices`);
    const lower = names.map((n) => n.toLowerCase());
    if (new Set(lower).size !== lower.length) throw badRequest('Device names must be different');
    const taken = m.tx
      .select({ name: s.devices.name })
      .from(s.devices)
      .where(eq(s.devices.siteId, project.siteId))
      .all()
      .find((d) => lower.includes(d.name.toLowerCase()));
    if (taken) throw conflict(`A device named “${taken.name}” already exists`);
    for (const name of names) {
      const d = createDevice(
        m,
        zDeviceCreate.parse({
          ...template,
          siteId: project.siteId,
          name,
          status: input.status,
          roomId,
          rackId,
          rackU: input.qty === 1 ? (input.rackU ?? null) : null,
          posX: pos?.[0] ?? null,
          posY: pos?.[1] ?? null,
          purchaseDate: line.orderedAt ?? line.receivedAt ?? today(),
          purchasePriceCents: line.actualCostCents ?? line.estCostCents,
          notes: `Installed from project “${project.name}”.`,
        }),
      );
      deviceIds.push(d.id);
    }
  }

  const patch: Partial<BomLine> = {
    installedQty: line.installedQty + input.qty,
    installedDeviceIds: [...line.installedDeviceIds, ...deviceIds],
  };
  let spareId: string | null = null;
  const after = remainingQty({ ...line, ...patch } as BomLine);
  if (input.leftovers === 'spares' && after > 0) {
    const spare = m.create<{ id: string }>('spare', {
      siteId: project.siteId,
      catalogItemId: line.catalogItemId,
      description: line.description || item?.name || 'Leftover parts',
      qty: after,
      minQty: 0,
      location: input.sparesLocation ?? null,
      replacesDeviceIds: [],
      notes: `Left over from project “${project.name}”.`,
    });
    spareId = spare.id;
    patch.sparesQty = line.sparesQty + after;
  }
  const done = remainingQty({ ...line, ...patch } as BomLine) === 0;
  const status: BomStatus = done
    ? 'installed'
    : ['planned', 'ordered', 'shipped'].includes(line.status)
      ? 'received'
      : line.status;
  const dates: Record<string, unknown> = {};
  autoDates(status, line, dates);
  const updated = m.update<BomLine>('bom_line', line.id, { ...patch, ...dates, status });
  return { line: updated, deviceIds, spareId };
}

// ---------------------------------------------------------------- routes

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['Projects'];

  r.get('/projects', { schema: { tags, querystring: zSiteQuery } }, async (req) => {
    const projects = app.db
      .select()
      .from(s.projects)
      .where(eq(s.projects.siteId, req.query.siteId))
      .orderBy(asc(s.projects.createdAt))
      .all() as Project[];
    const ids = projects.map((p) => p.id);
    const lines = ids.length
      ? (app.db.select().from(s.bomLines).where(inArray(s.bomLines.projectId, ids)).all() as BomLine[])
      : [];
    const tasks = taskRows(app.db, ids);
    return projects.map((p): ProjectListItem => {
      const mine = lines.filter((l) => l.projectId === p.id && l.status !== 'returned');
      const myTasks = tasks.filter((t) => t.projectId === p.id);
      return {
        ...p,
        lineCount: mine.length,
        estimateCents: mine.reduce((sum, l) => sum + (l.estCostCents ?? 0) * l.qty, 0),
        actualCents: mine.reduce((sum, l) => sum + (l.actualCostCents ?? 0) * l.qty, 0),
        taskCount: myTasks.length,
        openTasks: myTasks.filter((t) => t.status !== 'done').length,
      };
    });
  });

  r.get('/projects/spend', { schema: { tags, querystring: zSiteQuery } }, async (req) =>
    spendByYear(
      app.db
        .select({
          qty: s.bomLines.qty,
          actualCostCents: s.bomLines.actualCostCents,
          status: s.bomLines.status,
          orderedAt: s.bomLines.orderedAt,
          receivedAt: s.bomLines.receivedAt,
          updatedAt: s.bomLines.updatedAt,
        })
        .from(s.bomLines)
        .innerJoin(s.projects, eq(s.projects.id, s.bomLines.projectId))
        .where(eq(s.projects.siteId, req.query.siteId))
        .all() as Array<
        Pick<BomLine, 'qty' | 'actualCostCents' | 'status' | 'orderedAt' | 'receivedAt' | 'updatedAt'>
      >,
    ),
  );

  r.get('/projects/:id', { schema: { tags, params: zIdParams } }, async (req) =>
    projectDetail(app.db, req.params.id),
  );

  r.get('/projects/:id/bom.csv', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const d = projectDetail(app.db, req.params.id);
    const file = `${d.project.name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'project'}-bom.csv`;
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${file}"`)
      .send(bomToCsv(d.lines));
  });

  r.post('/projects', { schema: { tags, body: zProjectCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('site', req.body.siteId);
      return m.create('project', { ...req.body, branchId: null });
    });
    return reply.code(201).send(row);
  });

  r.patch('/projects/:id', { schema: { tags, params: zIdParams, body: zProjectUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      m.require('project', req.params.id);
      return m.update('project', req.params.id, req.body);
    }),
  );

  r.delete('/projects/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const files = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('project', req.params.id);
      return deleteProject(m, req.params.id);
    });
    removeFiles(app.config.uploadsDir, files);
    return reply.code(204).send();
  });

  // Send a Part Picker build to the project as BOM lines.
  r.post(
    '/projects/:id/from-build',
    { schema: { tags, params: zIdParams, body: zBomFromBuild } },
    async (req, reply) => {
      const report = buildReport(app.db, req.body.buildId);
      const result = mutate(app.db, { actor: req.actor }, (m) => {
        const project = m.require<Project>('project', req.params.id);
        const build = m.require<Build>('build', req.body.buildId);
        if (build.siteId !== project.siteId) throw badRequest('That build is on another site');
        let removed = 0;
        if (req.body.mode === 'replace') {
          for (const l of m.tx
            .select()
            .from(s.bomLines)
            .where(
              and(
                eq(s.bomLines.projectId, project.id),
                eq(s.bomLines.buildId, build.id),
                eq(s.bomLines.status, 'planned'),
              ),
            )
            .all()) {
            if (l.installedQty || l.sparesQty) continue;
            m.delete('bom_line', l.id);
            removed += 1;
          }
        }
        const added = bomLinesFromBuild(report).map((l) =>
          m.create<BomLine>('bom_line', { ...l, projectId: project.id, status: 'planned' }),
        );
        const linked = m.tx
          .select()
          .from(s.projectBuilds)
          .where(and(eq(s.projectBuilds.projectId, project.id), eq(s.projectBuilds.buildId, build.id)))
          .get();
        if (!linked) {
          m.tx.insert(s.projectBuilds).values({ projectId: project.id, buildId: build.id }).run();
          m.recordRaw({
            entityType: 'project_build',
            entityId: `${project.id}:${build.id}`,
            op: 'create',
            siteId: project.siteId,
            before: null,
            after: { projectId: project.id, buildId: build.id },
            label: `${build.name} → ${project.name}`,
          });
        }
        return { added: added.length, removed };
      });
      return reply.code(201).send(result);
    },
  );

  // ---- BOM lines
  r.post('/bom-lines', { schema: { tags, body: zBomLineCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      const project = m.require<Project>('project', req.body.projectId);
      if (req.body.catalogItemId) m.require('catalog_item', req.body.catalogItemId);
      checkSite(m, project.siteId, [
        [req.body.roomId, 'room'],
        [req.body.rackId, 'rack'],
      ]);
      const data: Record<string, unknown> = { ...req.body };
      autoDates(req.body.status, {}, data);
      return m.create('bom_line', data);
    });
    return reply.code(201).send(row);
  });

  r.patch('/bom-lines/:id', { schema: { tags, params: zIdParams, body: zBomLineUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const cur = m.require<BomLine>('bom_line', req.params.id);
      const project = m.require<Project>('project', cur.projectId);
      if (req.body.catalogItemId) m.require('catalog_item', req.body.catalogItemId);
      checkSite(m, project.siteId, [
        [req.body.roomId, 'room'],
        [req.body.rackId, 'rack'],
      ]);
      if (req.body.qty != null && req.body.qty < cur.installedQty + cur.sparesQty)
        throw badRequest(`${cur.installedQty + cur.sparesQty} of these are already installed or in spares`);
      if (
        req.body.status === 'installed' &&
        remainingQty({ ...cur, ...req.body } as BomLine) > 0 &&
        cur.catalogItemId &&
        deviceTypeFor(m.require<CatalogItem>('catalog_item', cur.catalogItemId))
      )
        throw badRequest('Use Install to turn these into inventory devices');
      const patch: Record<string, unknown> = { ...req.body };
      // Marking a non-device line installed uses up what's left.
      if (req.body.status === 'installed') patch.installedQty = (req.body.qty ?? cur.qty) - cur.sparesQty;
      autoDates(req.body.status, cur, patch);
      return m.update('bom_line', req.params.id, patch);
    }),
  );

  r.delete('/bom-lines/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const files = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('bom_line', req.params.id);
      const f = deleteAttachments(m, 'bom_line', [req.params.id]);
      m.delete('bom_line', req.params.id);
      return f;
    });
    removeFiles(app.config.uploadsDir, files);
    return reply.code(204).send();
  });

  r.post(
    '/bom-lines/:id/install',
    { schema: { tags, params: zIdParams, body: zBomInstall } },
    async (req, reply) =>
      reply
        .code(201)
        .send(mutate(app.db, { actor: req.actor }, (m) => installLine(m, req.params.id, req.body))),
  );

  // ---- tasks
  r.post('/project-tasks', { schema: { tags, body: zTaskCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      const project = m.require<Project>('project', req.body.projectId);
      checkTaskRefs(m, project.siteId, req.body);
      const { dependsOn, ...data } = req.body;
      const last = taskRows(m.tx, [project.id]).reduce((mx, t) => Math.max(mx, t.sort), -1);
      const task = m.create<ProjectTask>('project_task', { ...data, sort: last + 1 });
      setDeps(m, { ...task, dependsOn: [] }, dependsOn, project.siteId);
      return task;
    });
    return reply.code(201).send(row);
  });

  r.patch('/project-tasks/:id', { schema: { tags, params: zIdParams, body: zTaskUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const cur = taskRows(m.tx, [m.require<ProjectTask>('project_task', req.params.id).projectId]).find(
        (t) => t.id === req.params.id,
      )!;
      const siteId = m.require<Project>('project', cur.projectId).siteId;
      checkTaskRefs(m, siteId, req.body);
      const { dependsOn, ...patch } = req.body;
      if (dependsOn) setDeps(m, cur, dependsOn, siteId);
      if (Object.keys(patch).length) m.update('project_task', cur.id, patch);
      // Return the same view as GET (with dependsOn), not the bare row.
      return taskRows(m.tx, [cur.projectId]).find((t) => t.id === cur.id)!;
    }),
  );

  r.delete('/project-tasks/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => deleteTask(m, req.params.id));
    return reply.code(204).send();
  });

  r.post('/project-tasks/reorder', { schema: { tags, body: zTaskReorder } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const tasks = taskRows(m.tx, [req.body.projectId]);
      const known = new Set(tasks.map((t) => t.id));
      if (req.body.ids.some((id) => !known.has(id)))
        throw badRequest('Those tasks are not all in this project');
      req.body.ids.forEach((id, i) => {
        if (tasks.find((t) => t.id === id)!.sort !== i) m.update('project_task', id, { sort: i });
      });
      return { ok: true };
    }),
  );

  // ---- journal
  r.post('/journal', { schema: { tags, body: zJournalCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      const { projectId, deviceId, date, body } = req.body;
      const sites = new Set<string>();
      if (req.body.siteId) sites.add(m.require<{ id: string }>('site', req.body.siteId).id);
      if (projectId) sites.add(m.require<Project>('project', projectId).siteId);
      if (deviceId) sites.add(m.require<{ siteId: string }>('device', deviceId).siteId);
      if (sites.size !== 1) throw badRequest('The project, device and site must be in the same site');
      const [siteId] = sites;
      return m.create('journal_entry', {
        siteId,
        projectId: projectId ?? null,
        deviceId: deviceId ?? null,
        date,
        body,
      });
    });
    return reply.code(201).send(row);
  });

  r.patch('/journal/:id', { schema: { tags, params: zIdParams, body: zJournalUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const entry = m.require<{ siteId: string }>('journal_entry', req.params.id);
      if (
        req.body.deviceId &&
        m.require<{ siteId: string }>('device', req.body.deviceId).siteId !== entry.siteId
      )
        throw badRequest('That device belongs to a different site');
      return m.update('journal_entry', req.params.id, req.body);
    }),
  );

  r.delete('/journal/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    const files = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('journal_entry', req.params.id);
      const f = deleteAttachments(m, 'journal_entry', [req.params.id]);
      m.delete('journal_entry', req.params.id);
      return f;
    });
    removeFiles(app.config.uploadsDir, files);
    return reply.code(204).send();
  });
}
