/**
 * Backup internet planner: the site's internet connections (CRUD) and the outage outlook built
 * from them, the UPS runtimes, where DNS runs, the busy-time demand and which devices need the
 * cloud (shared/backupnet.ts does the reasoning).
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  planBackupNet,
  zId,
  zWanLinkCreate,
  zWanLinkUpdate,
  type BackupNetPlan,
  type PoweredDevice,
  type WanInput,
  type WanKind,
} from '@homenet/shared';
import { registerCrud } from '../core/crud.js';
import { badRequest, notFound } from '../core/errors.js';
import { coreReport } from '../core/exportplan.js';
import type { Mutator } from '../core/mutate.js';
import { needsUps, protectedBy, upsSummaries } from '../core/rackpower.js';
import { loadSnapshot, type DeviceRow } from '../core/snapshot.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { bandwidthPlan } from './bandwidth.js';

const LIVE = new Set(['active', 'planned']);
const PATH_TYPES = new Set(['router', 'firewall', 'switch', 'access_point']);
const WAN_DEVICE_TYPES = new Set(['modem', 'ont', 'router', 'firewall', 'other']);

/** Guess the kind of the ISP's line from its plan text, for a connection made from the contact. */
const kindFromPlan = (plan: string | null): WanKind => {
  const p = (plan ?? '').toLowerCase();
  if (/fib|fttp|ftth/.test(p)) return 'fiber';
  if (/cable|docsis|coax/.test(p)) return 'cable';
  if (/dsl|vdsl|adsl/.test(p)) return 'dsl';
  if (/5g/.test(p)) return '5g';
  if (/lte|4g/.test(p)) return '4g';
  if (/starlink|satellite/.test(p)) return 'satellite';
  return 'other';
};

export function backupNetPlan(db: Db, siteId: string): BackupNetPlan & { derived: boolean } {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  const snap = loadSnapshot(db, siteId);
  const protect = protectedBy(snap);
  const ups = new Map(upsSummaries(snap).map((u) => [u.deviceId, u]));
  const powered = (d: DeviceRow): PoweredDevice => {
    const upsId = protect(d.id);
    const u = upsId ? ups.get(upsId) : undefined;
    return {
      id: d.id,
      name: d.name,
      type: d.type,
      upsId,
      upsName: u?.name ?? null,
      runtimeMin: u?.report.runtimeIdleMin ?? null,
    };
  };
  const live = snap.devices.filter((d) => LIVE.has(d.status));
  const contacts = new Map(snap.contacts.map((c) => [c.id, c]));

  const rows = db
    .select()
    .from(s.wanLinks)
    .where(eq(s.wanLinks.siteId, siteId))
    .orderBy(asc(s.wanLinks.createdAt))
    .all();
  const toInput = (r: typeof s.wanLinks.$inferSelect): WanInput => {
    const dev = r.deviceId ? snap.device.get(r.deviceId) : undefined;
    return {
      id: r.id,
      name: r.name,
      role: r.role as WanInput['role'],
      kind: r.kind as WanKind,
      contactId: r.contactId,
      contactName: r.contactId ? (contacts.get(r.contactId)?.name ?? null) : null,
      deviceId: r.deviceId,
      device: dev ? powered(dev) : null,
      downMbps: r.downMbps,
      upMbps: r.upMbps,
      dataCapGb: r.dataCapGb,
      usageGb: r.usageGb,
      monthlyCostCents: r.monthlyCostCents,
      failover: r.failover as WanInput['failover'],
      notes: r.notes,
    };
  };
  let links = rows.map(toInput);

  // Nothing set up yet: start from the ISP contact and the modem/ONT, so the page is useful at once.
  let derived = false;
  if (!links.length) {
    const isp = [...snap.contacts]
      .filter((c) => c.kind === 'isp')
      .sort((a, b) => a.callOrder - b.callOrder)[0];
    const modem = live.find((d) => d.type === 'ont' || d.type === 'modem');
    if (isp || modem) {
      derived = true;
      links = [
        {
          id: 'derived',
          name: isp?.name ?? 'Internet',
          role: 'primary',
          kind: kindFromPlan(isp?.plan ?? null),
          contactId: isp?.id ?? null,
          contactName: isp?.name ?? null,
          deviceId: modem?.id ?? null,
          device: modem ? powered(modem) : null,
          downMbps: isp?.downMbps ?? null,
          upMbps: isp?.upMbps ?? null,
          dataCapGb: null,
          usageGb: null,
          monthlyCostCents: null,
          failover: 'automatic',
          notes: null,
        },
      ];
    }
  }

  const dnsDevices = new Set(
    coreReport(db, snap)
      .providers.filter((p) => p.roles.includes('dns') && p.deviceId)
      .map((p) => p.deviceId!),
  );
  const bw = bandwidthPlan(db, siteId);
  const iot = snap.iot.filter(
    (i) => snap.device.has(i.deviceId) && LIVE.has(snap.device.get(i.deviceId)!.status),
  );
  const named = (ids: string[]) => ids.map((id) => ({ id, name: snap.device.get(id)!.name }));

  const plan = planBackupNet({
    links,
    path: live.filter((d) => d.status === 'active' && PATH_TYPES.has(d.type)).map(powered),
    dns: live.filter((d) => dnsDevices.has(d.id)).map(powered),
    demand: { downMbps: bw.totals.internetDownMbps, upMbps: bw.totals.internetUpMbps },
    cloudOnly: named(iot.filter((i) => i.cloudDependency === 'required').map((i) => i.deviceId)),
    cloudPartly: named(iot.filter((i) => i.cloudDependency === 'optional').map((i) => i.deviceId)),
    important: live.filter((d) => needsUps(d) || d.type === 'nvr').map(powered),
  });
  return { ...plan, derived };
}

/** Its device and contact must be on the same site, and the device something a line comes in on. */
function checkRefs(m: Mutator, siteId: string, d: { deviceId?: string | null; contactId?: string | null }) {
  if (d.deviceId) {
    const dev = m.require<{ siteId: string; type: string }>('device', d.deviceId);
    if (dev.siteId !== siteId) throw badRequest('The device is on another site');
    if (!WAN_DEVICE_TYPES.has(dev.type))
      throw badRequest('Pick the modem, ONT or router the connection comes in on');
  }
  if (d.contactId) {
    const c = m.require<{ siteId: string }>('contact', d.contactId);
    if (c.siteId !== siteId) throw badRequest('The contact is on another site');
  }
}

export async function backupNetRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/backup-internet',
    { schema: { tags: ['Network'], querystring: z.object({ siteId: zId }) } },
    async (req) => backupNetPlan(app.db, req.query.siteId),
  );

  registerCrud(app, {
    entity: 'wan_link',
    path: '/wan-links',
    tag: 'Network',
    create: zWanLinkCreate,
    update: zWanLinkUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.wanLinks.siteId, q.siteId),
    orderBy: asc(s.wanLinks.createdAt),
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      checkRefs(m, d.siteId, d);
      return {
        contactId: null,
        deviceId: null,
        downMbps: null,
        upMbps: null,
        dataCapGb: null,
        usageGb: null,
        monthlyCostCents: null,
        failover: 'automatic',
        notes: null,
        ...d,
      };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string }>('wan_link', id);
      checkRefs(m, cur.siteId, d);
      return d;
    },
  });
}
