/**
 * Power & UPS, Spares and Lifecycle (§8.4–8.6). Power numbers are estimates from device and
 * catalog specs (live UPS readings arrive with NUT in Phase 16); energy cost uses the display
 * price per kWh, blended with a time-of-use tariff when one is set.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  downstreamLoad,
  lifecycleStatus,
  monthlyCostCents,
  monthlyKwh,
  spareState,
  toPatch,
  typicalW,
  zDisplaySettings,
  zId,
  zIdParams,
  zOutletBatch,
  zPowerSettings,
  zReplacementToProject,
  zSpareCreate,
  zSpareAdjust,
  zSpareUpdate,
  zUpsUpsert,
  type DeviceType,
  type EnergyGroup,
  type LifecycleRow,
  type OutletView,
  type PowerSettings,
  type PowerSummary,
  type SpareView,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { registerCrud } from '../core/crud.js';
import { badRequest } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type DeviceRow, type SiteSnapshot } from '../core/snapshot.js';
import { deviceVlans } from '../core/access.js';
import {
  deviceSpec,
  drawFn,
  needsUps,
  poeSources,
  powerFeeds,
  pricePerKwh,
  protectedBy,
  upsSummaries,
} from '../core/rackpower.js';
import { getSetting, putSetting } from './misc.js';
import { REPLACE_KEY } from './floorplan.js';
import { latestPrices } from './catalog.js';
import { assertInSite } from './place.js';

const tags = ['Power & lifecycle'];

export const powerSettings = (db: Db): PowerSettings =>
  zPowerSettings.parse(getSetting(db, 'global', 'power') ?? {});

// ---------------------------------------------------------------- power summary

export function powerSummary(db: Db, siteId: string): PowerSummary {
  const snap = loadSnapshot(db, siteId);
  const display = zDisplaySettings.parse(getSetting(db, 'global', 'display') ?? {});
  const price = pricePerKwh(snap, display.energyPricePerKwh);
  const feeds = powerFeeds(snap);
  const own = drawFn(snap);
  const ups = protectedBy(snap);
  const live = snap.devices.filter((d) => d.status !== 'retired');

  const outletView = (o: (typeof snap.outlets)[number]): OutletView => ({
    ...(o as unknown as OutletView),
    deviceName: o.deviceId ? (snap.device.get(o.deviceId)?.name ?? null) : null,
  });
  const outletsOf = (deviceId: string) =>
    snap.outlets
      .filter((o) => o.sourceType !== 'wall' && o.sourceId === deviceId)
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
      .map(outletView);

  const poeSource = poeSources(snap);
  const devices = live.map((d) => {
    const sp = deviceSpec(snap, d);
    const outlet = snap.outletsByDevice.get(d.id)?.[0] ?? null;
    const pse = poeSource.get(d.id) ?? null;
    const idleW = typicalW(sp);
    return {
      id: d.id,
      name: d.name,
      type: d.type as DeviceType,
      status: d.status as PowerSummary['devices'][number]['status'],
      critical: d.critical,
      rackId: d.rackId,
      idleW,
      maxW: sp.powerMaxW ?? idleW,
      poeFed: pse != null,
      outletId: outlet?.id ?? null,
      outletLabel: outlet?.label ?? null,
      protectedBy: ups(d.id),
      monthlyKwh: Math.round(monthlyKwh(idleW) * 10) / 10,
      monthlyCents: monthlyCostCents(idleW, price),
    };
  });
  const byId = new Map(devices.map((d) => [d.id, d]));

  const group = (rows: Array<{ id: string | null; label: string; deviceIds: string[]; extraW?: number }>) =>
    rows
      .map((g): EnergyGroup => {
        const watts = g.deviceIds.reduce((t, id) => t + (byId.get(id)?.idleW ?? 0), 0) + (g.extraW ?? 0);
        return {
          id: g.id,
          label: g.label,
          watts: Math.round(watts * 10) / 10,
          monthlyCents: monthlyCostCents(watts, price),
        };
      })
      .filter((g) => g.watts > 0)
      .sort((a, b) => b.watts - a.watts);

  const byVlan = new Map<string, { label: string; ids: string[] }>();
  for (const d of live) {
    const v = deviceVlans(snap, d.id)[0];
    const key = v?.id ?? '';
    const entry = byVlan.get(key) ?? { label: v ? `VLAN ${v.vid} ${v.name}` : 'No VLAN', ids: [] };
    entry.ids.push(d.id);
    byVlan.set(key, entry);
  }

  const total = live.reduce((t, d) => t + (byId.get(d.id)?.idleW ?? 0), 0);
  return {
    currency: display.currency,
    basePricePerKwh: display.energyPricePerKwh,
    pricePerKwh: Math.round(price * 10_000) / 10_000,
    upses: upsSummaries(snap).map((u) => ({
      ...u,
      rackId: snap.device.get(u.deviceId)?.rackId ?? null,
      outlets: outletsOf(u.deviceId),
    })),
    pdus: live
      .filter((d) => d.type === 'pdu')
      .map((d) => {
        const row = db.select().from(s.pdus).where(eq(s.pdus.deviceId, d.id)).get();
        return {
          deviceId: d.id,
          name: d.name,
          rackId: d.rackId,
          outletCount: row?.outletCount ?? outletsOf(d.id).length,
          maxAmps: row?.maxAmps ?? null,
          load: downstreamLoad(d.id, feeds, own, { includeSelf: false }),
          protectedBy: ups(d.id),
          outlets: outletsOf(d.id),
        };
      }),
    wallOutlets: snap.outlets.filter((o) => o.sourceType === 'wall').map(outletView),
    devices,
    unprotected: devices.filter((d) => needsUps(snap.device.get(d.id)!) && !d.protectedBy).map((d) => d.id),
    energy: {
      total: {
        id: null,
        label: 'All devices',
        watts: Math.round(total * 10) / 10,
        monthlyCents: monthlyCostCents(total, price),
      },
      byRack: group([
        ...snap.racks.map((r) => ({
          id: r.id,
          label: r.name,
          deviceIds: live.filter((d) => d.rackId === r.id).map((d) => d.id),
        })),
        { id: null, label: 'Not in a rack', deviceIds: live.filter((d) => !d.rackId).map((d) => d.id) },
      ]),
      byVlan: group([...byVlan].map(([id, v]) => ({ id: id || null, label: v.label, deviceIds: v.ids }))),
      byProject: projectEnergy(db, snap, siteId).map((p) => ({
        ...p,
        monthlyCents: monthlyCostCents(p.watts, price),
      })),
    },
  };
}

/**
 * A project's energy: the devices it installed plus what's still to come (planned lines, from the
 * catalog's idle draw × units not yet installed).
 */
function projectEnergy(db: Db, snap: SiteSnapshot, siteId: string): EnergyGroup[] {
  const projects = db.select().from(s.projects).where(eq(s.projects.siteId, siteId)).all();
  const out: EnergyGroup[] = [];
  for (const p of projects) {
    const lines = db.select().from(s.bomLines).where(eq(s.bomLines.projectId, p.id)).all();
    let watts = 0;
    const items = new Map(
      lines
        .map((l) => l.catalogItemId)
        .filter((x): x is string => !!x)
        .map((id) => [id, db.select().from(s.catalogItems).where(eq(s.catalogItems.id, id)).get()]),
    );
    for (const l of lines) {
      if (l.status === 'returned') continue;
      for (const id of l.installedDeviceIds) {
        const d = snap.device.get(id);
        if (d && d.status !== 'retired') watts += typicalW(deviceSpec(snap, d));
      }
      const left = Math.max(0, l.qty - l.installedQty - l.sparesQty);
      const specs = l.catalogItemId ? items.get(l.catalogItemId)?.specs : undefined;
      if (left && specs) watts += left * typicalW(specs as { powerIdleW?: number; powerMaxW?: number });
    }
    if (watts > 0) out.push({ id: p.id, label: p.name, watts: Math.round(watts * 10) / 10, monthlyCents: 0 });
  }
  return out.sort((a, b) => b.watts - a.watts);
}

// ---------------------------------------------------------------- lifecycle

export function lifecycleRows(db: Db, siteId: string): LifecycleRow[] {
  const snap = loadSnapshot(db, siteId);
  const days = snap.power.reminderDays;
  return snap.devices
    .filter((d) => d.status !== 'retired')
    .map((d) => ({
      device: {
        id: d.id,
        name: d.name,
        type: d.type as DeviceType,
        status: d.status as LifecycleRow['device']['status'],
        vendor: d.vendor,
        model: d.model,
        catalogItemId: d.catalogItemId,
        purchaseDate: d.purchaseDate,
        purchasePriceCents: d.purchasePriceCents,
        warrantyUntil: d.warrantyUntil,
        eolDate: d.eolDate,
        replaceOn: d.replaceOn,
      },
      status: lifecycleStatus(d, snap.today, days),
      sparesOnHand: snap.spares
        .filter((x) => x.replacesDeviceIds.includes(d.id))
        .reduce((t, x) => t + x.qty, 0),
    }))
    .sort((a, b) => a.device.name.localeCompare(b.device.name, undefined, { numeric: true }));
}

/**
 * Add like-for-like replacements to a project's BOM: the device's catalog item (or a described
 * line), priced at the latest catalog price or what was paid. One line per device; adding the
 * same device again is a no-op while its line exists.
 */
export function addReplacements(m: Mutator, projectId: string, deviceIds: string[]) {
  const project = m.require<{ id: string; siteId: string; name: string }>('project', projectId);
  const existing = new Set(
    m.tx
      .select({ key: s.bomLines.takeoffKey })
      .from(s.bomLines)
      .where(eq(s.bomLines.projectId, projectId))
      .all()
      .map((l) => l.key),
  );
  const devices = deviceIds.map(
    (id) => assertInSite(m, 'device', id, project.siteId) as unknown as DeviceRow,
  );
  const prices = latestPrices(
    m.tx as unknown as Db,
    devices.map((d) => d.catalogItemId).filter((x): x is string => !!x),
  );
  let added = 0;
  let skipped = 0;
  for (const d of devices) {
    const key = `${REPLACE_KEY}${d.id}`;
    if (existing.has(key)) {
      skipped++;
      continue;
    }
    const label = [d.vendor, d.model].filter(Boolean).join(' ') || d.name;
    m.create('bom_line', {
      projectId,
      catalogItemId: d.catalogItemId,
      description: d.catalogItemId ? null : `Replacement for ${d.name} (${label})`,
      qty: 1,
      estCostCents:
        (d.catalogItemId ? prices.get(d.catalogItemId)?.priceCents : undefined) ?? d.purchasePriceCents,
      status: 'planned',
      roomId: d.roomId,
      rackId: d.rackId,
      takeoffKey: key,
      notes: `Replaces ${d.name}.`,
    });
    added++;
  }
  return { added, skipped };
}

// ---------------------------------------------------------------- spares

export function spareViews(db: Db, siteId: string): SpareView[] {
  const snap = loadSnapshot(db, siteId);
  return snap.spares
    .map((x) => ({
      ...(x as unknown as SpareView),
      state: spareState(x.qty, x.minQty),
      catalogName: x.catalogItemId ? (snap.catalog.get(x.catalogItemId)?.name ?? null) : null,
      replaces: x.replacesDeviceIds
        .map((id) => snap.device.get(id))
        .filter((d): d is DeviceRow => !!d)
        .map((d) => ({ id: d.id, name: d.name })),
    }))
    .sort((a, b) => a.description.localeCompare(b.description));
}

function checkSpare(
  m: Mutator,
  siteId: string,
  d: { catalogItemId?: string | null; replacesDeviceIds?: string[] },
) {
  if (d.catalogItemId) m.require('catalog_item', d.catalogItemId);
  for (const id of d.replacesDeviceIds ?? []) assertInSite(m, 'device', id, siteId);
}

// ---------------------------------------------------------------- routes

export async function powerRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const siteQuery = z.object({ siteId: zId });

  r.get('/power', { schema: { tags, querystring: siteQuery } }, async (req) =>
    powerSummary(app.db, req.query.siteId),
  );

  r.get('/settings/power', { schema: { tags: ['Settings'] } }, async () => powerSettings(app.db));
  r.put(
    '/settings/power',
    { config: { role: 'owner' }, schema: { tags: ['Settings'], body: toPatch(zPowerSettings) } },
    async (req) => {
      const cur = powerSettings(app.db);
      const next = zPowerSettings.parse({
        ...cur,
        ...req.body,
        tou: { ...cur.tou, ...(req.body.tou ?? {}) },
      });
      putSetting(app.db, 'global', 'power', next);
      app.lint.refreshAll();
      return next;
    },
  );

  /** Battery and rating details of a UPS device; creates the row on first save. */
  r.put('/ups/:id', { schema: { tags, params: zIdParams, body: zUpsUpsert } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const d = m.require<DeviceRow>('device', req.params.id);
      if (d.type !== 'ups') throw badRequest(`${d.name} isn't a UPS`);
      const row = m.tx.select().from(s.upses).where(eq(s.upses.deviceId, d.id)).get();
      return row
        ? m.update('ups', row.id, req.body)
        : m.create('ups', { siteId: d.siteId, deviceId: d.id, ...req.body });
    }),
  );

  /** Add numbered outlets to a UPS or PDU ("UPS-1" … ), continuing after existing ones. */
  r.post('/outlets/batch', { schema: { tags, body: zOutletBatch } }, async (req, reply) => {
    const rows = mutate(app.db, { actor: req.actor }, (m) => {
      const b = req.body;
      const d = assertInSite(m, 'device', b.sourceDeviceId, b.siteId) as unknown as DeviceRow;
      if (d.type !== 'ups' && d.type !== 'pdu') throw badRequest(`${d.name} isn't a UPS or PDU`);
      if (b.surgeOnly > b.count) throw badRequest('More surge-only outlets than outlets');
      const have = m.tx.select().from(s.outlets).where(eq(s.outlets.sourceId, d.id)).all().length;
      return Array.from({ length: b.count }, (_, i) =>
        m.create('outlet', {
          siteId: b.siteId,
          sourceType: d.type,
          sourceId: d.id,
          label: `${d.name}-${have + i + 1}`,
          battery: d.type === 'pdu' || i < b.count - b.surgeOnly,
          roomId: d.roomId,
        }),
      );
    });
    return reply.code(201).send(rows);
  });

  registerCrud(app, {
    entity: 'spare',
    path: '/spares',
    tag: tags[0]!,
    create: zSpareCreate,
    update: zSpareUpdate,
    listQuery: siteQuery,
    listWhere: (q) => eq(s.spares.siteId, q.siteId),
    orderBy: asc(s.spares.description),
    beforeCreate: (m, d) => {
      checkSpare(m, d.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      checkSpare(m, m.require<{ siteId: string }>('spare', id).siteId, d);
      return d;
    },
  });
  r.post('/spares/:id/adjust', { schema: { tags, params: zIdParams, body: zSpareAdjust } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      // Read and write in one transaction; never below zero.
      const row = m.require<{ qty: number }>('spare', req.params.id);
      return m.update('spare', req.params.id, { qty: Math.max(0, row.qty + req.body.delta) });
    }),
  );
  r.get('/spares/view', { schema: { tags, querystring: siteQuery } }, async (req) =>
    spareViews(app.db, req.query.siteId),
  );

  r.get('/lifecycle', { schema: { tags, querystring: siteQuery } }, async (req) =>
    lifecycleRows(app.db, req.query.siteId),
  );
  r.post('/lifecycle/replacements', { schema: { tags, body: zReplacementToProject } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => addReplacements(m, req.body.projectId, req.body.deviceIds)),
  );
}
