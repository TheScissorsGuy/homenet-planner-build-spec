/** VLANs: CRUD, usage summary, and the starter template (§7.3). */
import { and, asc, eq, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  POLICY_TEMPLATE,
  VLAN_TEMPLATE,
  zSiteQuery,
  zVlanCreate,
  zVlanTemplateApply,
  zVlanUpdate,
  type VlanRole,
  type VlanSummary,
} from '@homenet/shared';
import * as s from '../../db/schema/index.js';
import { registerCrud } from '../../core/crud.js';
import { conflict } from '../../core/errors.js';
import { mutate, type Mutator } from '../../core/mutate.js';
import { loadSnapshot } from '../../core/snapshot.js';
import { deviceVlans } from '../../core/access.js';

export function assertVidFree(m: Mutator, siteId: string, vid: number, exceptId?: string) {
  const clash = m.tx
    .select({ id: s.vlans.id, name: s.vlans.name })
    .from(s.vlans)
    .where(and(eq(s.vlans.siteId, siteId), eq(s.vlans.vid, vid)))
    .get();
  if (clash && clash.id !== exceptId) throw conflict(`VLAN ${vid} already exists (${clash.name})`);
}

/** Remove a VLAN from every port that carries it, with an audit entry per port. */
export function detachVlanFromPorts(m: Mutator, siteId: string, vlanId: string) {
  const ports = m.tx
    .select({
      id: s.interfaces.id,
      nativeVlanId: s.interfaces.nativeVlanId,
      taggedVlanIds: s.interfaces.taggedVlanIds,
    })
    .from(s.interfaces)
    .innerJoin(s.devices, eq(s.devices.id, s.interfaces.deviceId))
    .where(eq(s.devices.siteId, siteId))
    .all()
    .filter((p) => p.nativeVlanId === vlanId || p.taggedVlanIds.includes(vlanId));
  for (const p of ports) {
    m.update('interface', p.id, {
      nativeVlanId: p.nativeVlanId === vlanId ? null : p.nativeVlanId,
      taggedVlanIds: p.taggedVlanIds.filter((v) => v !== vlanId),
    });
  }
}

export async function vlanRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  registerCrud(app, {
    entity: 'vlan',
    path: '/vlans',
    tag: 'VLANs',
    create: zVlanCreate,
    update: zVlanUpdate,
    listQuery: zSiteQuery,
    listWhere: (q) => eq(s.vlans.siteId, q.siteId),
    orderBy: asc(s.vlans.vid),
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      assertVidFree(m, d.siteId, d.vid);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const v = m.require<{ siteId: string }>('vlan', id);
      if (d.vid != null) assertVidFree(m, v.siteId, d.vid, id);
      return d;
    },
    beforeDelete: (m, id) => {
      const v = m.require<{ siteId: string }>('vlan', id);
      detachVlanFromPorts(m, v.siteId, id);
      for (const sub of m.tx
        .select({ id: s.subnets.id })
        .from(s.subnets)
        .where(eq(s.subnets.vlanId, id))
        .all())
        m.update('subnet', sub.id, { vlanId: null });
      for (const cell of m.tx
        .select({ id: s.firewallPolicies.id })
        .from(s.firewallPolicies)
        .where(or(eq(s.firewallPolicies.srcVlanId, id), eq(s.firewallPolicies.dstVlanId, id)))
        .all())
        m.delete('firewall_policy', cell.id);
      for (const ex of m.tx
        .select({ id: s.policyExceptions.id })
        .from(s.policyExceptions)
        .where(and(eq(s.policyExceptions.targetType, 'vlan'), eq(s.policyExceptions.target, id)))
        .all())
        m.delete('policy_exception', ex.id);
    },
  });

  r.get('/vlans/summary', { schema: { tags: ['VLANs'], querystring: zSiteQuery } }, async (req) => {
    const snap = loadSnapshot(app.db, req.query.siteId);
    const deviceCount = new Map<string, number>();
    for (const d of snap.devices) {
      if (d.status === 'retired') continue;
      for (const v of deviceVlans(snap, d.id)) deviceCount.set(v.id, (deviceCount.get(v.id) ?? 0) + 1);
    }
    return snap.vlans
      .slice()
      .sort((a, b) => a.vid - b.vid)
      .map((v): VlanSummary => ({
        ...(v as unknown as VlanSummary),
        subnets: snap.subnets.filter((x) => x.vlanId === v.id).map((x) => x.cidr),
        accessPorts: snap.interfaces.filter((i) => i.mode === 'access' && i.nativeVlanId === v.id).length,
        trunkPorts: snap.interfaces.filter(
          (i) => i.mode === 'trunk' && (i.nativeVlanId === v.id || i.taggedVlanIds.includes(v.id)),
        ).length,
        devices: deviceCount.get(v.id) ?? 0,
      }));
  });

  /**
   * Add the §7.3 starter VLANs that aren't there yet (matched by VID) and, optionally, the starter
   * policy matrix between them. Existing VLANs and cells are left as they are.
   */
  r.post('/vlans/template', { schema: { tags: ['VLANs'], body: zVlanTemplateApply } }, async (req) => {
    const { siteId, withPolicy } = req.body;
    return mutate(app.db, { actor: req.actor }, (m) => {
      m.require('site', siteId);
      const existing = m.tx.select().from(s.vlans).where(eq(s.vlans.siteId, siteId)).all();
      const created: string[] = [];
      const byRole = new Map<VlanRole, string>();
      for (const v of existing)
        if (v.role && !byRole.has(v.role as VlanRole)) byRole.set(v.role as VlanRole, v.id);
      for (const t of VLAN_TEMPLATE) {
        if (existing.some((v) => v.vid === t.vid)) continue;
        const row = m.create<{ id: string }>('vlan', { siteId, ...t, notes: null });
        created.push(row.id);
        if (!byRole.has(t.role)) byRole.set(t.role, row.id);
      }
      let cells = 0;
      if (withPolicy) {
        const have = new Set(
          m.tx
            .select({ a: s.firewallPolicies.srcVlanId, b: s.firewallPolicies.dstVlanId })
            .from(s.firewallPolicies)
            .where(eq(s.firewallPolicies.siteId, siteId))
            .all()
            .map((c) => `${c.a}|${c.b}`),
        );
        for (const [from, to, action, ports] of POLICY_TEMPLATE) {
          const a = byRole.get(from);
          const b = byRole.get(to);
          if (!a || !b || have.has(`${a}|${b}`)) continue;
          m.create('firewall_policy', {
            siteId,
            srcVlanId: a,
            dstVlanId: b,
            action,
            ports,
            notes: 'Starter template',
          });
          have.add(`${a}|${b}`);
          cells++;
        }
      }
      return { createdVlans: created.length, createdCells: cells };
    });
  });
}
