/**
 * Part Picker helpers shared by the server (report endpoint) and the app (exports, upgrade diff):
 * DTO types, turning owned inventory into compat items for upgrade mode, and build exports.
 */
import type { CatalogSpecs, PortGroup } from './catalog.js';
import { categoryLabel, describePorts } from './catalog.js';
import type { CompatFinding, CompatItem, BuildTotals } from './compat.js';
import type { DeviceType, PoeStandard, PortMedia } from './enums.js';
import type { BuildKind, BuildOptions } from './schemas/build.js';
import type { Timestamps } from './types.js';

export interface CatalogItem extends Timestamps {
  id: string;
  category: string;
  vendor: string | null;
  model: string | null;
  name: string;
  isGeneric: boolean;
  verifySpecs: boolean;
  specs: CatalogSpecs;
  rating: number | null;
  image: string | null;
  packId: string | null;
  packItemKey: string | null;
  tags: string[];
  notes: string | null;
}

/** List rows carry the latest observed price, so the picker can show cost without a second call. */
export interface CatalogListItem extends CatalogItem {
  latestPriceCents: number | null;
  latestCurrency: string | null;
}

export interface CatalogPrice extends Timestamps {
  id: string;
  itemId: string;
  store: string;
  priceCents: number;
  currency: string;
  observedAt: string;
  url: string | null;
}

export interface CatalogPackRow extends Timestamps {
  id: string;
  name: string;
  version: string | null;
  source: string | null;
  importedAt: string;
  itemCount: number;
}

export interface Build extends Timestamps {
  id: string;
  siteId: string;
  name: string;
  kind: BuildKind;
  shareToken: string | null;
  notes: string | null;
  options: Partial<BuildOptions> | null;
}

export interface BuildItem extends Timestamps {
  id: string;
  buildId: string;
  catalogItemId: string;
  qty: number;
  roomId: string | null;
  rackId: string | null;
  vlanId: string | null;
  lengthMm: number | null;
  replacesDeviceId: string | null;
  notes: string | null;
}

export interface BuildListItem extends Build {
  itemCount: number;
  costCents: number;
}

/** One line of the build as the report sees it: the build item joined to its catalog item. */
export interface BuildLine extends BuildItem {
  item: Pick<CatalogItem, 'id' | 'name' | 'category' | 'vendor' | 'model' | 'specs' | 'verifySpecs'>;
  unitPriceCents: number | null;
}

/** An owned device in an upgrade build, as fed to the compatibility engine. */
export interface OwnedLine {
  deviceId: string;
  name: string;
  category: string;
  /** Set when a build item replaces this device, so it drops out of the analysis. */
  replacedBy: string | null;
}

export interface BuildReport {
  build: Build;
  lines: BuildLine[];
  owned: OwnedLine[];
  totals: BuildTotals;
  findings: CompatFinding[];
  /** Totals of what's owned today (upgrade builds), to show the change. */
  baseline: BuildTotals | null;
  /** Projects this build was sent to as a BOM, with the actual cost entered there so far. */
  projects: Array<{ id: string; name: string; actualCents: number; pricedLines: number; lines: number }>;
}

// ---------------------------------------------------------------- inventory → compat items

/** The catalog category a device type belongs to; null for plain endpoints (laptops, TVs, …). */
export const DEVICE_TYPE_CATEGORY: Partial<Record<DeviceType, string>> = {
  modem: 'modem',
  ont: 'modem',
  router: 'router',
  firewall: 'router',
  switch: 'switch',
  access_point: 'access_point',
  server: 'server',
  nas: 'server',
  hypervisor: 'server',
  sbc: 'sbc',
  mini_pc: 'mini_pc',
  camera: 'camera',
  nvr: 'camera',
  iot_hub: 'iot_hub',
  iot_device: 'smart_device',
  ups: 'ups',
  pdu: 'pdu',
  patch_panel: 'passive',
  wall_plate: 'passive',
  keystone: 'passive',
};

/** Endpoints with no catalog category still take a switch port. */
export const ENDPOINT_CATEGORY = 'endpoint';

/** IEEE 802.3 PoE class → the standard a powered device needs. */
export function poeStandardForClass(cls: number | null | undefined, drawW?: number | null): PoeStandard {
  if (cls != null) return cls <= 3 ? 'af' : cls === 4 ? 'at' : cls <= 6 ? 'bt3' : 'bt4';
  const w = drawW ?? 0;
  return w <= 12.95 ? 'af' : w <= 25.5 ? 'at' : w <= 51 ? 'bt3' : 'bt4';
}

export interface OwnedDeviceInput {
  id: string;
  name: string;
  type: DeviceType;
  rackId: string | null;
  roomId: string | null;
  rackUnits: number | null;
  powerIdleW: number | null;
  powerMaxW: number | null;
  poeClass: number | null;
  poeDrawW: number | null;
  poeBudgetW: number | null;
  purchasePriceCents: number | null;
  /** Specs of the linked catalog item, if any. Device fields override them. */
  catalogSpecs: CatalogSpecs | null;
  interfaces: Array<{ name: string; speedMbps: number | null; media: PortMedia; poeStandard: PoeStandard }>;
  iot: { protocol: string; cloudDependency: string } | null;
  /** IoT protocols of devices paired to this one (makes it a hub for those protocols). */
  childProtocols: string[];
  vlanId: string | null;
}

/** Group a device's interfaces into port groups (count × speed × media × PoE). */
export function portGroupsOf(ifaces: OwnedDeviceInput['interfaces']): PortGroup[] {
  const groups = new Map<string, PortGroup>();
  for (const i of ifaces) {
    const role = /wan|internet|uplink/i.test(i.name)
      ? /wan|internet/i.test(i.name)
        ? 'wan'
        : 'uplink'
      : undefined;
    const speed = i.speedMbps ?? 1000;
    const key = `${speed}|${i.media}|${i.poeStandard}|${role ?? ''}`;
    const g = groups.get(key);
    if (g) g.count++;
    else
      groups.set(key, {
        count: 1,
        speedMbps: speed,
        media: i.media,
        poe: i.poeStandard,
        ...(role ? { role } : {}),
      });
  }
  return [...groups.values()];
}

/**
 * Turn an owned device into a compat item. Catalog specs are the base; anything recorded on the
 * device itself (measured power, actual interfaces) wins, since it describes this unit.
 */
export function ownedToCompatItem(d: OwnedDeviceInput): CompatItem {
  const base: CatalogSpecs = { ...(d.catalogSpecs ?? {}) };
  const specs: CatalogSpecs = { ...base };
  if (d.powerIdleW != null) specs.powerIdleW = d.powerIdleW;
  if (d.powerMaxW != null) specs.powerMaxW = d.powerMaxW;
  if (d.poeBudgetW != null) specs.poeBudgetW = d.poeBudgetW;
  if (d.rackUnits != null) specs.uHeight = d.rackUnits;
  if (d.poeDrawW != null || d.poeClass != null) {
    specs.poeIn = poeStandardForClass(d.poeClass, d.poeDrawW);
    if (d.poeDrawW != null) specs.poeInW = d.poeDrawW;
  }
  if (d.interfaces.length) specs.ports = portGroupsOf(d.interfaces);
  if (d.iot) {
    specs.protocol = d.iot.protocol;
    if (
      d.iot.cloudDependency === 'none' ||
      d.iot.cloudDependency === 'optional' ||
      d.iot.cloudDependency === 'required'
    )
      specs.cloud = d.iot.cloudDependency;
  }
  if (d.childProtocols.length)
    specs.protocols = [...new Set([...(specs.protocols ?? []), ...d.childProtocols])];
  return {
    id: `dev:${d.id}`,
    source: 'existing',
    name: d.name,
    category: DEVICE_TYPE_CATEGORY[d.type] ?? ENDPOINT_CATEGORY,
    qty: 1,
    specs,
    rackId: d.rackId,
    roomId: d.roomId,
    vlanId: d.vlanId,
    priceCents: null,
  };
}

// ---------------------------------------------------------------- exports

const money = (cents: number | null, currency: string) =>
  cents == null ? '' : `${(cents / 100).toFixed(2)} ${currency}`;

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV bill of materials: one row per build line. */
export function buildToCsv(r: BuildReport, currency = 'USD'): string {
  const rows: unknown[][] = [
    ['Category', 'Item', 'Vendor', 'Model', 'Qty', 'Unit price', 'Line total', 'Verify specs', 'Notes'],
  ];
  for (const l of r.lines)
    rows.push([
      categoryLabel(l.item.category),
      l.item.name,
      l.item.vendor,
      l.item.model,
      l.qty,
      money(l.unitPriceCents, currency),
      money(l.unitPriceCents == null ? null : l.unitPriceCents * l.qty, currency),
      l.item.verifySpecs ? 'yes' : '',
      l.notes,
    ]);
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

const mdCell = (v: unknown) => (v == null ? '' : String(v).replace(/\|/g, '\\|').replace(/\n/g, ' '));

/** Markdown summary: parts table, totals and every finding, ready to paste into a wiki or issue. */
export function buildToMarkdown(r: BuildReport, currency = 'USD'): string {
  const t = r.totals;
  const out: string[] = [`# ${r.build.name}`, ''];
  if (r.build.notes) out.push(r.build.notes, '');
  out.push('| Category | Item | Qty | Unit | Total | Ports |', '|---|---|---:|---:|---:|---|');
  for (const l of r.lines)
    out.push(
      `| ${mdCell(categoryLabel(l.item.category))} | ${mdCell(l.item.name)}${l.item.verifySpecs ? ' ⚠︎' : ''} | ${l.qty} | ${money(l.unitPriceCents, currency)} | ${money(l.unitPriceCents == null ? null : l.unitPriceCents * l.qty, currency)} | ${mdCell(describePorts(l.item.specs.ports ?? []))} |`,
    );
  out.push(
    '',
    '## Totals',
    '',
    `- Estimated cost: ${money(t.costCents, currency)}${t.unpricedLines ? ` (${t.unpricedLines} line(s) without a price)` : ''}`,
    `- Power: ${t.powerIdleW} W idle / ${t.powerMaxW} W max (${t.btuHrMax} BTU/hr at max)`,
    `- Energy: about ${money(t.energyMonthlyCents, currency)} per month`,
    `- PoE: ${t.poe.drawW} W of ${t.poe.budgetW} W across ${t.poe.devices} device(s)`,
    `- Rack: ${t.rackU}U, ${(t.weightG / 1000).toFixed(1)} kg`,
    ...t.ports.map((p) => `- Ports ${p.label}: ${p.used} used of ${p.available}`),
  );
  if (t.cableMm) out.push(`- Cable: ${(t.cableMm / 1000).toFixed(1)} m`);
  out.push('', '## Compatibility', '');
  if (!r.findings.length) out.push('No problems found.');
  for (const f of r.findings) out.push(`- **${f.severity}** ${f.message}`);
  return out.join('\n') + '\n';
}
