/** Firewall policy matrix, per-device exceptions, schedules and access profiles (§7.3). */
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  PASSIVE_DEVICE_TYPES,
  isCidr,
  normalizeCidr,
  zAccessOverrides,
  zIdParams,
  zPolicyCellPut,
  zPolicyExceptionCreate,
  zPolicyExceptionUpdate,
  zScheduleCreate,
  zScheduleUpdate,
  zSiteQuery,
  type DeviceType,
  type PolicyMatrix,
} from '@homenet/shared';
import * as s from '../../db/schema/index.js';
import { registerCrud } from '../../core/crud.js';
import { badRequest, notFound } from '../../core/errors.js';
import { mutate, type Mutator } from '../../core/mutate.js';
import { loadSnapshot } from '../../core/snapshot.js';
import { effectiveAccess } from '../../core/access.js';

function checkTarget(m: Mutator, siteId: string, targetType: string, target: string): string {
  if (targetType === 'internet') return 'internet';
  if (targetType === 'cidr') {
    if (!isCidr(target)) throw badRequest('Target must be a CIDR such as 192.168.1.0/24 or 1.1.1.1/32');
    return normalizeCidr(target)!;
  }
  const row = m.require<{ siteId: string }>(targetType === 'vlan' ? 'vlan' : 'device', target);
  if (row.siteId !== siteId) throw badRequest(`That ${targetType} belongs to a different site`);
  return target;
}

export async function policyRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/policy',
    { schema: { tags: ['Policy'], querystring: zSiteQuery } },
    async (req): Promise<PolicyMatrix> => {
      const snap = loadSnapshot(app.db, req.query.siteId);
      return {
        vlans: snap.vlans.slice().sort((a, b) => a.vid - b.vid) as unknown as PolicyMatrix['vlans'],
        cells: snap.policies as unknown as PolicyMatrix['cells'],
        exceptions: snap.exceptions as unknown as PolicyMatrix['exceptions'],
        schedules: snap.schedules as unknown as PolicyMatrix['schedules'],
      };
    },
  );

  /** Set one matrix cell, or clear it (action null) so the default applies again. */
  r.put('/policy/cells', { schema: { tags: ['Policy'], body: zPolicyCellPut } }, async (req) => {
    const { siteId, srcVlanId, dstVlanId, action, ports, notes } = req.body;
    return mutate(app.db, { actor: req.actor }, (m) => {
      for (const id of [srcVlanId, dstVlanId]) {
        if (m.require<{ siteId: string }>('vlan', id).siteId !== siteId)
          throw badRequest('VLAN belongs to a different site');
      }
      if (action !== 'limited' && ports.length) throw badRequest('Ports only apply to "limited" cells');
      const cell = m.tx
        .select({ id: s.firewallPolicies.id })
        .from(s.firewallPolicies)
        .where(and(eq(s.firewallPolicies.srcVlanId, srcVlanId), eq(s.firewallPolicies.dstVlanId, dstVlanId)))
        .get();
      if (action == null) {
        if (cell) m.delete('firewall_policy', cell.id);
        return null;
      }
      return cell
        ? m.update('firewall_policy', cell.id, { action, ports, notes: notes ?? null })
        : m.create('firewall_policy', { siteId, srcVlanId, dstVlanId, action, ports, notes: notes ?? null });
    });
  });

  registerCrud(app, {
    entity: 'policy_exception',
    path: '/policy-exceptions',
    tag: 'Policy',
    create: zPolicyExceptionCreate,
    update: zPolicyExceptionUpdate,
    listQuery: z.object({ siteId: z.string(), deviceId: z.string().optional() }),
    listWhere: (q) =>
      q.deviceId
        ? and(eq(s.policyExceptions.siteId, q.siteId), eq(s.policyExceptions.deviceId, q.deviceId))
        : eq(s.policyExceptions.siteId, q.siteId),
    beforeCreate: (m, d) => {
      const dev = m.require<{ siteId: string }>('device', d.deviceId);
      if (dev.siteId !== d.siteId) throw badRequest('That device belongs to a different site');
      return { ...d, target: checkTarget(m, d.siteId, d.targetType, d.target) };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string; targetType: string; target: string }>('policy_exception', id);
      const type = d.targetType ?? cur.targetType;
      return { ...d, target: checkTarget(m, cur.siteId, type, d.target ?? cur.target) };
    },
  });

  registerCrud(app, {
    entity: 'schedule',
    path: '/schedules',
    tag: 'Policy',
    create: zScheduleCreate,
    update: zScheduleUpdate,
    listQuery: zSiteQuery,
    listWhere: (q) => eq(s.schedules.siteId, q.siteId),
    orderBy: asc(s.schedules.name),
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      return { ...d, targetType: 'device', targetIds: [] };
    },
    beforeDelete: (m, id) => {
      // Devices whose internet followed this schedule fall back to their VLAN's setting.
      for (const p of m.tx.select().from(s.accessProfiles).all()) {
        const o = p.overrides as { scheduleId?: string; internet?: string };
        if (o.scheduleId === id) {
          m.update('access_profile', p.deviceId, {
            overrides: {
              ...o,
              scheduleId: null,
              internet: o.internet === 'scheduled' ? 'inherit' : o.internet,
            },
          });
        }
      }
    },
  });

  r.get('/access', { schema: { tags: ['Policy'], querystring: zSiteQuery } }, async (req) => {
    const snap = loadSnapshot(app.db, req.query.siteId);
    return snap.devices
      .filter((d) => d.status !== 'retired' && !PASSIVE_DEVICE_TYPES.includes(d.type as DeviceType))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => effectiveAccess(snap, d.id)!);
  });

  r.get('/devices/:id/access', { schema: { tags: ['Policy'], params: zIdParams } }, async (req) => {
    const dev = app.db
      .select({ siteId: s.devices.siteId })
      .from(s.devices)
      .where(eq(s.devices.id, req.params.id))
      .get();
    if (!dev) throw notFound('device', req.params.id);
    return effectiveAccess(loadSnapshot(app.db, dev.siteId), req.params.id);
  });

  r.put(
    '/devices/:id/access',
    { schema: { tags: ['Policy'], params: zIdParams, body: zAccessOverrides } },
    async (req) => {
      const siteId = mutate(app.db, { actor: req.actor }, (m) => {
        const dev = m.require<{ siteId: string }>('device', req.params.id);
        const o = req.body;
        if (o.scheduleId) {
          const sch = m.require<{ siteId: string }>('schedule', o.scheduleId);
          if (sch.siteId !== dev.siteId) throw badRequest('That schedule belongs to a different site');
        }
        if (o.internet === 'scheduled' && !o.scheduleId)
          throw badRequest('Pick a schedule for scheduled internet access');
        const existing = m.get('access_profile', req.params.id);
        if (existing) m.update('access_profile', req.params.id, { overrides: o });
        else m.create('access_profile', { deviceId: req.params.id, overrides: o });
        return dev.siteId;
      });
      return effectiveAccess(loadSnapshot(app.db, siteId), req.params.id);
    },
  );
}
