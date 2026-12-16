/**
 * Build report: gathers everything the compatibility engine needs (build lines with their latest
 * prices, the site's racks and VLANs, the energy price and, for upgrade builds, what's already
 * owned) and runs it. The engine itself is pure and lives in @homenet/shared.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import {
  DEFAULT_COMPAT_OPTIONS,
  analyze,
  checkBuild,
  computeTotals,
  ownedToCompatItem,
  zDisplaySettings,
  type Build,
  type BuildLine,
  type BuildReport,
  type CatalogSpecs,
  type CompatContext,
  type CompatItem,
  type CompatRack,
  type DeviceType,
  type OwnedLine,
  type PoeStandard,
  type PortMedia,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { getOrThrow } from './crud.js';
import { deviceVlans } from './access.js';
import { loadSnapshot, type SiteSnapshot } from './snapshot.js';
import { getSetting } from '../modules/misc.js';
import { latestPrices } from '../modules/catalog.js';

/** Statuses that count as "owned and in service" for upgrade builds. */
const OWNED = new Set(['active']);

function siteRacks(snap: SiteSnapshot, countInstalled: boolean): CompatRack[] {
  return snap.racks.map((r) => ({
    id: r.id,
    name: r.name,
    uHeight: r.uHeight,
    depthMm: r.depthMm,
    rackWidth: r.widthIn === 10 ? '10in' : '19in',
    maxLoadG: r.maxWeightG,
    usedU: countInstalled
      ? snap.devices
          .filter((d) => d.rackId === r.id && d.status !== 'retired')
          .reduce((sum, d) => sum + (d.rackUnits ?? 0), 0)
      : 0,
  }));
}

function ownedItems(db: Db, snap: SiteSnapshot): CompatItem[] {
  const catIds = [...new Set(snap.devices.map((d) => d.catalogItemId).filter((x): x is string => !!x))];
  const catSpecs = new Map(
    catIds.length
      ? db
          .select({ id: s.catalogItems.id, specs: s.catalogItems.specs })
          .from(s.catalogItems)
          .where(inArray(s.catalogItems.id, catIds))
          .all()
          .map((c) => [c.id, c.specs as CatalogSpecs])
      : [],
  );
  const children = new Map<string, string[]>();
  for (const i of snap.iot)
    if (i.parentDeviceId)
      children.set(i.parentDeviceId, [...(children.get(i.parentDeviceId) ?? []), i.protocol]);
  return snap.devices
    .filter((d) => OWNED.has(d.status))
    .map((d) => {
      const iot = snap.iotByDevice.get(d.id);
      return ownedToCompatItem({
        ...d,
        type: d.type as DeviceType,
        catalogSpecs: d.catalogItemId ? (catSpecs.get(d.catalogItemId) ?? null) : null,
        interfaces: (snap.ifacesByDevice.get(d.id) ?? []).map((i) => ({
          name: i.name,
          speedMbps: i.speedMbps,
          media: i.media as PortMedia,
          poeStandard: i.poeStandard as PoeStandard,
        })),
        iot: iot ? { protocol: iot.protocol, cloudDependency: iot.cloudDependency } : null,
        childProtocols: children.get(d.id) ?? [],
        vlanId: deviceVlans(snap, d.id)[0]?.id ?? null,
      });
    });
}

export function buildReport(db: Db, buildId: string): BuildReport {
  const build = getOrThrow<Build>(db, 'build', buildId);
  const display = zDisplaySettings.parse(getSetting(db, 'global', 'display') ?? {});
  const rows = db
    .select({ bi: s.buildItems, item: s.catalogItems })
    .from(s.buildItems)
    .innerJoin(s.catalogItems, eq(s.catalogItems.id, s.buildItems.catalogItemId))
    .where(eq(s.buildItems.buildId, buildId))
    .orderBy(asc(s.catalogItems.category), asc(s.buildItems.createdAt))
    .all();
  const prices = latestPrices(
    db,
    rows.map((r) => r.item.id),
  );
  const lines: BuildLine[] = rows.map(({ bi, item }) => ({
    ...(bi as BuildLine),
    item: {
      id: item.id,
      name: item.name,
      category: item.category,
      vendor: item.vendor,
      model: item.model,
      specs: item.specs as CatalogSpecs,
      verifySpecs: item.verifySpecs,
    },
    unitPriceCents: prices.get(item.id)?.priceCents ?? null,
  }));
  const buildItems: CompatItem[] = lines.map((l) => ({
    id: l.id,
    source: 'build',
    name: l.item.name,
    category: l.item.category,
    qty: l.qty,
    specs: l.item.specs,
    rackId: l.rackId,
    roomId: l.roomId,
    vlanId: l.vlanId,
    lengthMm: l.lengthMm,
    priceCents: l.unitPriceCents,
  }));

  const snap = loadSnapshot(db, build.siteId);
  const upgrade = build.kind === 'upgrade';
  const options = {
    ...DEFAULT_COMPAT_OPTIONS,
    ...(build.options ?? {}),
    energyPricePerKwh: display.energyPricePerKwh,
  };
  const vlans = snap.vlans.map((v) => ({
    id: v.id,
    name: v.name,
    vid: v.vid,
    internet: v.internet !== 'deny',
  }));

  let owned: OwnedLine[] = [];
  let existing: CompatItem[] = [];
  let baseline = null;
  if (upgrade) {
    const all = ownedItems(db, snap);
    const replacedBy = new Map(
      lines.filter((l) => l.replacesDeviceId).map((l) => [l.replacesDeviceId!, l.id]),
    );
    owned = all.map((i) => ({
      deviceId: i.id.slice(4),
      name: i.name,
      category: i.category,
      replacedBy: replacedBy.get(i.id.slice(4)) ?? null,
    }));
    existing = all.filter((i) => !replacedBy.has(i.id.slice(4)));
    const racks = siteRacks(snap, false);
    baseline = computeTotals(analyze({ items: all, racks, vlans, options }));
  }

  const ctx: CompatContext = {
    items: [...existing, ...buildItems],
    racks: siteRacks(snap, !upgrade),
    vlans,
    options,
  };
  const { totals, findings } = checkBuild(ctx);
  return { build, lines, owned, totals, findings, baseline, projects: sentTo(db, build.id) };
}

/** Projects this build was sent to, with what has actually been spent on its lines there. */
function sentTo(db: Db, buildId: string): BuildReport['projects'] {
  const rows = db
    .select({
      id: s.projects.id,
      name: s.projects.name,
      qty: s.bomLines.qty,
      actual: s.bomLines.actualCostCents,
      status: s.bomLines.status,
    })
    .from(s.bomLines)
    .innerJoin(s.projects, eq(s.projects.id, s.bomLines.projectId))
    .where(eq(s.bomLines.buildId, buildId))
    .all();
  const out = new Map<string, BuildReport['projects'][number]>();
  for (const r of rows) {
    const p = out.get(r.id) ?? { id: r.id, name: r.name, actualCents: 0, pricedLines: 0, lines: 0 };
    if (r.status !== 'returned') {
      p.lines += 1;
      if (r.actual != null) {
        p.actualCents += r.actual * r.qty;
        p.pricedLines += 1;
      }
    }
    out.set(r.id, p);
  }
  return [...out.values()];
}
