/**
 * Templates (§10.4): save a device with its ports, a site's VLAN set with its policy matrix, a rack
 * with its accessories, a build with its lines, or a project with its tasks and BOM, and make new
 * ones from them. Instance details (names, serials, MACs, places, dates, purchase state) are left
 * out. Templates are a library kept on main; applying one writes to the current branch.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { asc, eq } from 'drizzle-orm';
import {
  TEMPLATE_KIND_LABELS,
  zIdParams,
  zTemplateApply,
  zTemplateCreate,
  zTemplateUpdate,
  type TemplateKind,
  type TemplateView,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { badRequest, notFound } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import type { Row } from '../core/entities.js';

const tags = ['Templates'];

const omit = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));

const COMMON = ['id', 'siteId', 'createdAt', 'updatedAt'];
const DEVICE_INSTANCE = [
  ...COMMON,
  'name',
  'status',
  'serial',
  'hostname',
  'firmware',
  'macs',
  'roomId',
  'posX',
  'posY',
  'rackId',
  'rackU',
  'purchaseDate',
  'purchasePriceCents',
  'warrantyUntil',
  'eolDate',
  'replaceOn',
  'photo',
  'credentialRef',
];
const PORT_INSTANCE = ['id', 'deviceId', 'mac', 'nativeVlanId', 'taggedVlanIds', 'createdAt', 'updatedAt'];
const BOM_INSTANCE = [
  'id',
  'projectId',
  'actualCostCents',
  'orderNo',
  'status',
  'roomId',
  'rackId',
  'buildId',
  'orderedAt',
  'expectedAt',
  'receivedAt',
  'installedQty',
  'sparesQty',
  'installedDeviceIds',
  'takeoffKey',
  'createdAt',
  'updatedAt',
];

interface TemplateData {
  [k: string]: unknown;
}

function summary(kind: TemplateKind, d: TemplateData): string {
  const n = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).length : 0);
  const plural = (x: number, w: string) => `${x} ${w}${x === 1 ? '' : 's'}`;
  switch (kind) {
    case 'device':
      return `${String((d.device as Row).type).replace(/_/g, ' ')}, ${plural(n('ports'), 'port')}`;
    case 'vlan_set':
      return `${plural(n('vlans'), 'VLAN')}, ${plural(n('policies'), 'policy rule')}`;
    case 'rack':
      return `${String((d.rack as Row).uHeight)}U, ${plural(n('items'), 'accessory')}`;
    case 'build':
      return plural(n('lines'), 'line');
    case 'project':
      return `${plural(n('tasks'), 'task')}, ${plural(n('bom'), 'BOM line')}`;
  }
}

function view(row: typeof s.templates.$inferSelect): TemplateView {
  const kind = row.kind as TemplateKind;
  return {
    id: row.id,
    kind,
    name: row.name,
    description: row.description,
    summary: summary(kind, row.data),
    createdAt: row.createdAt,
  };
}

/** Read what a template keeps from the source (on the current branch). */
export function capture(m: Mutator, kind: TemplateKind, id: string): TemplateData {
  const tx = m.tx;
  switch (kind) {
    case 'device': {
      const d = m.require<Row>('device', id);
      const ports = tx
        .select()
        .from(s.interfaces)
        .where(eq(s.interfaces.deviceId, id))
        .orderBy(asc(s.interfaces.sort))
        .all();
      return { device: omit(d, DEVICE_INSTANCE), ports: ports.map((p) => omit(p, PORT_INSTANCE)) };
    }
    case 'vlan_set': {
      m.require('site', id);
      const vlans = tx.select().from(s.vlans).where(eq(s.vlans.siteId, id)).orderBy(asc(s.vlans.vid)).all();
      const vid = new Map(vlans.map((v) => [v.id, v.vid]));
      const policies = tx.select().from(s.firewallPolicies).where(eq(s.firewallPolicies.siteId, id)).all();
      return {
        vlans: vlans.map((v) => omit(v, COMMON)),
        policies: policies.map((p) => ({
          src: vid.get(p.srcVlanId),
          dst: vid.get(p.dstVlanId),
          action: p.action,
          ports: p.ports,
          notes: p.notes,
        })),
      };
    }
    case 'rack': {
      const rack = m.require<Row>('rack', id);
      const items = tx.select().from(s.rackItems).where(eq(s.rackItems.rackId, id)).all();
      return {
        rack: omit(rack, [...COMMON, 'name', 'roomId', 'posX', 'posY']),
        items: items.map((x) => omit(x, [...COMMON, 'rackId'])),
      };
    }
    case 'build': {
      const b = m.require<Row>('build', id);
      const lines = tx.select().from(s.buildItems).where(eq(s.buildItems.buildId, id)).all();
      return {
        build: omit(b, [...COMMON, 'name', 'shareToken']),
        lines: lines.map((l) =>
          omit(l, [
            'id',
            'buildId',
            'roomId',
            'rackId',
            'vlanId',
            'replacesDeviceId',
            'createdAt',
            'updatedAt',
          ]),
        ),
      };
    }
    case 'project': {
      const p = m.require<Row>('project', id);
      const tasks = tx
        .select()
        .from(s.projectTasks)
        .where(eq(s.projectTasks.projectId, id))
        .orderBy(asc(s.projectTasks.sort))
        .all();
      const index = new Map(tasks.map((t, i) => [t.id, i]));
      const deps = tx
        .select()
        .from(s.taskDeps)
        .all()
        .filter((d) => index.has(d.taskId) && index.has(d.dependsOnTaskId));
      const bom = tx.select().from(s.bomLines).where(eq(s.bomLines.projectId, id)).all();
      return {
        project: omit(p, [...COMMON, 'name', 'status', 'startDate', 'dueDate', 'branchId']),
        tasks: tasks.map((t) => ({ title: t.title, rollback: t.rollback, notes: t.notes })),
        deps: deps.map((d) => [index.get(d.taskId), index.get(d.dependsOnTaskId)]),
        bom: bom.map((l) => omit(l, BOM_INSTANCE)),
      };
    }
  }
}

/** A catalog item reference only if the item still exists. */
function catalogRef(m: Mutator, id: unknown): string | null {
  return typeof id === 'string' && m.get('catalog_item', id) ? id : null;
}

/** Make the new thing; returns where to open it. */
function instantiate(
  m: Mutator,
  kind: TemplateKind,
  d: TemplateData,
  siteId: string,
  name: string,
): { id: string; url: string; created: number } {
  switch (kind) {
    case 'device': {
      const dev = m.create<{ id: string }>('device', {
        ...(d.device as Row),
        catalogItemId: catalogRef(m, (d.device as Row).catalogItemId),
        siteId,
        name,
        status: 'planned',
      });
      for (const p of d.ports as Row[]) m.create('interface', { ...p, deviceId: dev.id });
      return { id: dev.id, url: `/inventory/devices/${dev.id}`, created: 1 + (d.ports as Row[]).length };
    }
    case 'vlan_set': {
      // Add the VLANs this site doesn't have yet (by number); keep the ones it does.
      const have = new Map(
        m.tx
          .select()
          .from(s.vlans)
          .where(eq(s.vlans.siteId, siteId))
          .all()
          .map((v) => [v.vid, v.id]),
      );
      let created = 0;
      for (const v of d.vlans as Row[]) {
        if (have.has(v.vid as number)) continue;
        have.set(v.vid as number, m.create<{ id: string }>('vlan', { ...v, siteId }).id);
        created++;
      }
      const existing = new Set(
        m.tx
          .select()
          .from(s.firewallPolicies)
          .where(eq(s.firewallPolicies.siteId, siteId))
          .all()
          .map((p) => `${p.srcVlanId}>${p.dstVlanId}`),
      );
      for (const p of d.policies as Array<{
        src: number;
        dst: number;
        action: string;
        ports: unknown;
        notes: unknown;
      }>) {
        const src = have.get(p.src);
        const dst = have.get(p.dst);
        if (!src || !dst || existing.has(`${src}>${dst}`)) continue;
        m.create('firewall_policy', {
          siteId,
          srcVlanId: src,
          dstVlanId: dst,
          action: p.action,
          ports: p.ports,
          notes: p.notes,
        });
        created++;
      }
      return { id: siteId, url: '/network/vlans', created };
    }
    case 'rack': {
      const rack = m.create<{ id: string }>('rack', { ...(d.rack as Row), siteId, name });
      for (const x of d.items as Row[])
        m.create('rack_item', {
          ...x,
          catalogItemId: catalogRef(m, x.catalogItemId),
          siteId,
          rackId: rack.id,
        });
      return { id: rack.id, url: `/build/racks?rack=${rack.id}`, created: 1 + (d.items as Row[]).length };
    }
    case 'build': {
      const b = m.create<{ id: string }>('build', { ...(d.build as Row), siteId, name });
      let created = 1;
      for (const l of d.lines as Row[]) {
        const item = catalogRef(m, l.catalogItemId);
        if (!item) continue; // build lines need a catalog item
        m.create('build_item', { ...l, catalogItemId: item, buildId: b.id });
        created++;
      }
      return { id: b.id, url: `/build/part-picker?build=${b.id}`, created };
    }
    case 'project': {
      const p = m.create<{ id: string }>('project', {
        ...(d.project as Row),
        siteId,
        name,
        status: 'idea',
        branchId: null,
      });
      const ids = (d.tasks as Row[]).map(
        (t, i) => m.create<{ id: string }>('project_task', { ...t, projectId: p.id, sort: i }).id,
      );
      for (const [a, b] of d.deps as Array<[number, number]>) {
        if (ids[a] == null || ids[b] == null) continue;
        m.tx.insert(s.taskDeps).values({ taskId: ids[a]!, dependsOnTaskId: ids[b]! }).run();
        m.recordRaw({
          entityType: 'task_dep',
          entityId: `${ids[a]}:${ids[b]}`,
          op: 'create',
          siteId,
          before: null,
          after: { taskId: ids[a], dependsOnTaskId: ids[b] },
          label: 'task dependency',
        });
      }
      for (const l of d.bom as Row[])
        m.create('bom_line', {
          ...l,
          catalogItemId: catalogRef(m, l.catalogItemId),
          projectId: p.id,
          status: 'planned',
        });
      return {
        id: p.id,
        url: `/build/projects?project=${p.id}`,
        created: 1 + ids.length + (d.bom as Row[]).length,
      };
    }
  }
}

export async function templateRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const main = app.mainDb;
  const requireTemplate = (id: string) => {
    const t = main.select().from(s.templates).where(eq(s.templates.id, id)).get();
    if (!t) throw notFound('template', id);
    return t;
  };

  r.get('/templates', { schema: { tags } }, async () =>
    main.select().from(s.templates).orderBy(asc(s.templates.kind), asc(s.templates.name)).all().map(view),
  );

  /** Save something as a template (read from the current branch, stored on main). */
  r.post('/templates', { schema: { tags, body: zTemplateCreate } }, async (req, reply) => {
    const data = mutate(app.db, { actor: req.actor }, (m) => capture(m, req.body.kind, req.body.sourceId));
    const row = mutate(main, { actor: req.actor }, (m) =>
      m.create<typeof s.templates.$inferSelect>('template', {
        kind: req.body.kind,
        name: req.body.name,
        description: req.body.description ?? null,
        data,
      }),
    );
    return reply.code(201).send(view(row));
  });

  r.patch('/templates/:id', { schema: { tags, params: zIdParams, body: zTemplateUpdate } }, async (req) => {
    requireTemplate(req.params.id);
    return view(
      mutate(main, { actor: req.actor }, (m) =>
        m.update<typeof s.templates.$inferSelect>('template', req.params.id, req.body),
      ),
    );
  });

  r.delete('/templates/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    requireTemplate(req.params.id);
    mutate(main, { actor: req.actor }, (m) => m.delete('template', req.params.id));
    return reply.code(204).send();
  });

  /** Make a new device, rack, build or project (or add a VLAN set) from a template. */
  r.post(
    '/templates/:id/apply',
    { schema: { tags, params: zIdParams, body: zTemplateApply } },
    async (req, reply) => {
      const t = requireTemplate(req.params.id);
      const kind = t.kind as TemplateKind;
      if (kind !== 'vlan_set' && !req.body.name)
        throw badRequest(`Name the new ${TEMPLATE_KIND_LABELS[kind].toLowerCase()}`);
      const out = mutate(app.db, { actor: req.actor }, (m) => {
        m.require('site', req.body.siteId);
        return instantiate(m, kind, t.data, req.body.siteId, req.body.name ?? t.name);
      });
      return reply.code(201).send(out);
    },
  );
}
