/**
 * Turns a site snapshot into the inputs of the shared rack and power math, filling gaps from the
 * catalog: a device with no depth, weight, height or draw of its own takes its catalog item's
 * specs. Lint rules, the rack/power endpoints and the device Power tab all go through here.
 */
import {
  PASSIVE_DEVICE_TYPES,
  RACK_ITEM_DEFAULTS,
  analyzeRack,
  blendedPricePerKwh,
  downstreamLoad,
  monthlyCostCents,
  protectingUps,
  typicalW,
  upsReport,
  type DeviceDraw,
  type DeviceType,
  type PowerFeed,
  type RackAnalysis,
  type RackItemKind,
  type RackOccupant,
  type UpsCapacity,
  type UpsReport,
} from '@homenet/shared';
import type { DeviceRow, LinkRow, RackRow, SiteSnapshot } from './snapshot.js';
import { trace } from './topology.js';
import { poeDemandW } from '../modules/network/ports.js';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A device's spec, preferring its own column over the catalog item's spec of the same meaning. */
export function deviceSpec(snap: SiteSnapshot, d: DeviceRow) {
  const specs = (d.catalogItemId ? snap.catalog.get(d.catalogItemId)?.specs : undefined) ?? {};
  return {
    depthMm: d.depthMm ?? num(specs.depthMm),
    weightG: d.weightG ?? num(specs.weightG),
    units: d.rackUnits ?? num(specs.uHeight) ?? 1,
    powerIdleW: d.powerIdleW ?? num(specs.powerIdleW),
    powerMaxW: d.powerMaxW ?? num(specs.powerMaxW),
  };
}

const live = (d: DeviceRow) => d.status !== 'retired';

export function rackOccupants(snap: SiteSnapshot, rackId: string): RackOccupant[] {
  const devices = snap.devices
    .filter((d) => live(d) && d.rackId === rackId && d.rackU != null)
    .map((d): RackOccupant => {
      const sp = deviceSpec(snap, d);
      return {
        id: d.id,
        kind: 'device',
        name: d.name,
        u: d.rackU!,
        units: sp.units,
        face: d.rackFace === 'rear' ? 'rear' : 'front',
        depthMm: sp.depthMm,
        weightG: sp.weightG,
        powerIdleW: sp.powerIdleW,
        powerMaxW: sp.powerMaxW,
      };
    });
  const items = snap.rackItems
    .filter((i) => i.rackId === rackId)
    .map((i): RackOccupant => {
      const specs = (i.catalogItemId ? snap.catalog.get(i.catalogItemId)?.specs : undefined) ?? {};
      const def = RACK_ITEM_DEFAULTS[i.kind as RackItemKind] ?? RACK_ITEM_DEFAULTS.other;
      return {
        id: i.id,
        kind: 'item',
        name: i.label ?? rackItemName(i.kind),
        u: i.rackU,
        units: i.rackUnits,
        face: i.rackFace === 'rear' ? 'rear' : 'front',
        depthMm: i.depthMm ?? num(specs.depthMm) ?? def.depthMm,
        weightG: i.weightG ?? num(specs.weightG) ?? def.weightG,
        powerIdleW: num(specs.powerIdleW),
        powerMaxW: num(specs.powerMaxW),
      };
    });
  return [...devices, ...items];
}

const rackItemName = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1).replace('_', ' ');

export function rackAnalysisFor(snap: SiteSnapshot, rack: RackRow): RackAnalysis {
  return analyzeRack(
    {
      id: rack.id,
      name: rack.name,
      uHeight: rack.uHeight,
      depthMm: rack.depthMm,
      maxWeightG: rack.maxWeightG,
    },
    rackOccupants(snap, rack.id),
  );
}

// ------------------------------------------------------------------------------- power

export function powerFeeds(snap: SiteSnapshot): PowerFeed[] {
  return snap.outlets.map((o) => ({
    outletId: o.id,
    sourceType: o.sourceType === 'ups' || o.sourceType === 'pdu' ? o.sourceType : 'wall',
    sourceDeviceId: o.sourceType === 'wall' ? null : o.sourceId,
    deviceId: o.deviceId,
    battery: o.battery,
  }));
}

/** For each live, PoE-powered device with an installed cable to a PoE port: the device feeding it. */
export function poeSources(snap: SiteSnapshot): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of snap.devices) {
    if (!live(d) || poeDemandW(d) == null) continue;
    for (const i of snap.ifacesByDevice.get(d.id) ?? []) {
      const t = trace(snap, i.id);
      if (t?.state !== 'installed' || !t.to || !t.to.iface.poeCapable) continue;
      out.set(d.id, t.to.device.id);
      break;
    }
  }
  return out;
}

/**
 * PoE each power-sourcing device delivers: that power comes out of the switch's own outlet, so it
 * counts towards the switch's draw.
 */
export function poeDelivered(snap: SiteSnapshot): Map<string, number> {
  const out = new Map<string, number>();
  for (const [pd, pse] of poeSources(snap))
    out.set(pse, (out.get(pse) ?? 0) + (poeDemandW(snap.device.get(pd)!) ?? 0));
  return out;
}

/**
 * What a device pulls from its outlet: its own idle draw plus the PoE it passes on (the PoE
 * devices have no outlet of their own); max is its rated max or that, whichever is higher.
 */
export function drawFn(snap: SiteSnapshot): (deviceId: string) => DeviceDraw {
  const poe = poeDelivered(snap);
  return (id) => {
    const d = snap.device.get(id);
    if (!d || !live(d)) return { idleW: 0, maxW: 0 };
    const sp = deviceSpec(snap, d);
    const idle = (sp.powerIdleW ?? sp.powerMaxW ?? 0) + (poe.get(id) ?? 0);
    // A PoE switch's rated max usually already includes its PoE budget, so don't add it twice.
    return { idleW: idle, maxW: Math.max(sp.powerMaxW ?? 0, idle) };
  };
}

export function upsCapacity(snap: SiteSnapshot, d: DeviceRow): UpsCapacity {
  const row = snap.upses.find((u) => u.deviceId === d.id);
  const specs = (d.catalogItemId ? snap.catalog.get(d.catalogItemId)?.specs : undefined) ?? {};
  return {
    watts: row?.watts ?? num(specs.watts),
    va: row?.va ?? num(specs.va),
    batteryWh: row?.batteryWh ?? num(specs.batteryWh),
    runtimeTargetMin: row?.runtimeTargetMin ?? snap.power.runtimeTargetMin,
  };
}

export interface UpsSummary {
  deviceId: string;
  name: string;
  capacity: UpsCapacity;
  report: UpsReport;
  /** Everything plugged into it, surge outlets included (W). */
  totalLoad: DeviceDraw;
}

export function upsSummaries(snap: SiteSnapshot): UpsSummary[] {
  const feeds = powerFeeds(snap);
  const own = drawFn(snap);
  return snap.devices
    .filter((d) => live(d) && d.type === 'ups')
    .map((d) => {
      const capacity = upsCapacity(snap, d);
      const battery = downstreamLoad(d.id, feeds, own, { includeSelf: false, batteryOnly: true });
      return {
        deviceId: d.id,
        name: d.name,
        capacity,
        report: upsReport(capacity, battery),
        totalLoad: downstreamLoad(d.id, feeds, own, { includeSelf: false }),
      };
    });
}

/** The UPS keeping a device on battery: through its outlet (and any PDU), or its PoE switch's. */
export function protectedBy(snap: SiteSnapshot): (deviceId: string) => string | null {
  const feeds = powerFeeds(snap);
  const poe = poeSources(snap);
  return (id) => {
    const direct = protectingUps(id, feeds);
    if (direct) return direct;
    const pse = poe.get(id);
    return pse ? protectingUps(pse, feeds) : null;
  };
}

/** Core network gear and anything flagged critical should ride out a power cut. */
export const CORE_POWER_TYPES = new Set([
  'modem',
  'ont',
  'router',
  'firewall',
  'switch',
  'nas',
  'hypervisor',
  'server',
]);
export const needsUps = (d: DeviceRow): boolean =>
  d.status === 'active' && (d.critical || CORE_POWER_TYPES.has(d.type));

export const pricePerKwh = (snap: SiteSnapshot, base: number): number =>
  blendedPricePerKwh(base, snap.power.tou);

/** Monthly energy cost (cents) of a device's own typical draw. */
export function deviceMonthlyCents(snap: SiteSnapshot, d: DeviceRow, price: number): number {
  return monthlyCostCents(typicalW(deviceSpec(snap, d)), price);
}

// ------------------------------------------------------------------------------- passive ports

export const faceOf = (l: LinkRow, ifaceId: string) => (l.aInterfaceId === ifaceId ? l.aFace : l.bFace);
export const linkOn = (snap: SiteSnapshot, ifaceId: string, face: 'front' | 'rear') =>
  (snap.linksByIface.get(ifaceId) ?? []).find((l) => l.status !== 'removed' && faceOf(l, ifaceId) === face) ??
  null;

/**
 * A cable that lands on a passive port with nothing on that port's other side carries no signal
 * anywhere: it's "connected at one end". Returns the open port's name, or null.
 */
export function openEnd(snap: SiteSnapshot, l: LinkRow): string | null {
  for (const [ifaceId, face] of [
    [l.aInterfaceId, l.aFace],
    [l.bInterfaceId, l.bFace],
  ] as const) {
    const iface = snap.iface.get(ifaceId);
    const d = iface && snap.device.get(iface.deviceId);
    if (!iface || !d || !PASSIVE_DEVICE_TYPES.includes(d.type as DeviceType) || !face) continue;
    if (!linkOn(snap, ifaceId, face === 'front' ? 'rear' : 'front')) return `${d.name} ${iface.name}`;
  }
  return null;
}

/** An in-wall run: punched down at either end (rear face), or routed on the floor plan. */
export const isRun = (l: LinkRow): boolean => l.aFace === 'rear' || l.bFace === 'rear' || !!l.routeId;
