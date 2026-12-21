/**
 * Wi-Fi on the server: turns a site snapshot into the shared `WifiScene` (APs on the plan with their
 * radios, walls with their openings, floors, room outlines), so the API, the Floor Planner heatmap and
 * the linter all simulate the same thing.
 */
import {
  WIFI_BANDS,
  defaultMountHeight,
  type DeviceType,
  type OpeningKind,
  type WallMaterial,
  type WifiAp,
  type WifiBand,
  type WifiRadio,
  type WifiScene,
} from '@homenet/shared';
import type { DeviceRow, SiteSnapshot, SsidRow } from './snapshot.js';

/** APs we plan for: installed or planned (not spares or retired). */
export const isPlannedAp = (d: DeviceRow) =>
  d.type === 'access_point' && (d.status === 'active' || d.status === 'planned');

/** Ceiling-mounted APs hang just below the ceiling. */
const CEILING_DROP_MM = 100;

/** Bands an AP has: its catalog item's, else 2.4 + 5 GHz. */
export function apBands(snap: SiteSnapshot, d: DeviceRow): WifiBand[] {
  const specs = d.catalogItemId ? (snap.catalog.get(d.catalogItemId)?.specs as { bands?: string[] }) : null;
  const bands = (specs?.bands ?? []).filter((b): b is WifiBand =>
    (WIFI_BANDS as readonly string[]).includes(b),
  );
  return bands.length ? bands : ['2.4', '5'];
}

/** Saved radios, else one automatic radio per band (20 MHz on 2.4 GHz, 80 MHz above). */
export function apRadios(snap: SiteSnapshot, d: DeviceRow): Array<WifiRadio & { id: string | null }> {
  const saved = snap.radios.filter((r) => r.deviceId === d.id);
  if (saved.length)
    return saved
      .map((r) => ({
        id: r.id,
        band: r.band as WifiBand,
        enabled: r.enabled,
        channel: r.channel,
        widthMhz: r.widthMhz,
        txPowerDbm: r.txPowerDbm,
      }))
      .sort((a, b) => WIFI_BANDS.indexOf(a.band) - WIFI_BANDS.indexOf(b.band));
  return apBands(snap, d).map((band) => ({
    id: null,
    band,
    enabled: true,
    channel: null,
    widthMhz: band === '2.4' ? 20 : 80,
    txPowerDbm: null,
  }));
}

/** Where an AP is on the plan, or null when it isn't placed (no position or no room on a floor). */
export function apPlacement(snap: SiteSnapshot, d: DeviceRow): { floorId: string; heightMm: number } | null {
  if (d.posX == null || d.posY == null || !d.roomId) return null;
  const room = snap.room.get(d.roomId);
  const floor = room && snap.floor.get(room.floorId);
  if (!room || !floor) return null;
  const mount = d.mountHeightMm ?? defaultMountHeight(d.type as DeviceType);
  const heightMm =
    mount === 'ceiling' ? (room.ceilingHeightMm ?? floor.ceilingHeightMm) - CEILING_DROP_MM : mount;
  return { floorId: floor.id, heightMm };
}

export function wifiScene(snap: SiteSnapshot): WifiScene {
  const aps: WifiAp[] = [];
  for (const d of snap.devices) {
    if (!isPlannedAp(d)) continue;
    const at = apPlacement(snap, d);
    if (!at) continue;
    aps.push({
      id: d.id,
      name: d.name,
      floorId: at.floorId,
      at: [d.posX!, d.posY!],
      heightMm: at.heightMm,
      radios: apRadios(snap, d).map(({ id: _id, ...r }) => r),
    });
  }
  aps.sort((a, b) => a.name.localeCompare(b.name));
  return {
    floors: snap.floors.map((f) => ({ id: f.id, level: f.level, elevationMm: f.elevationMm })),
    walls: snap.walls.map((w) => ({
      floorId: w.floorId,
      a: w.a,
      b: w.b,
      material: w.material as WallMaterial,
      openings: snap.openings
        .filter((o) => o.wallId === w.id)
        .map((o) => ({
          kind: o.kind as OpeningKind,
          fromMm: o.offsetMm - o.widthMm / 2,
          toMm: o.offsetMm + o.widthMm / 2,
        })),
    })),
    rooms: snap.rooms
      .filter((r) => r.polygon && r.polygon.length >= 3)
      .map((r) => ({ id: r.id, name: r.name, floorId: r.floorId, polygon: r.polygon! })),
    aps,
    calibration: snap.wifiCalibration,
  };
}

/** VLANs an interface carries (native + tagged). */
export const portVlans = (i: { nativeVlanId: string | null; taggedVlanIds: string[] }) =>
  new Set([i.nativeVlanId, ...i.taggedVlanIds].filter((x): x is string => !!x));

/**
 * The VLANs an AP's wired uplink carries, or null if unknown (no port has any VLAN set, so we can't
 * tell what's missing).
 */
export function apUplinkVlans(snap: SiteSnapshot, d: DeviceRow): Set<string> | null {
  const ports = snap.ifacesByDevice.get(d.id) ?? [];
  const all = new Set<string>();
  for (const p of ports) for (const v of portVlans(p)) all.add(v);
  return all.size ? all : null;
}

/** APs on an SSID whose uplink doesn't carry the SSID's VLAN (unknown uplinks are skipped). */
export function vlanMissingOn(snap: SiteSnapshot, x: SsidRow): DeviceRow[] {
  if (!x.vlanId) return [];
  return x.apIds
    .map((id) => snap.device.get(id))
    .filter((d): d is DeviceRow => !!d && isPlannedAp(d))
    .filter((d) => {
      const vlans = apUplinkVlans(snap, d);
      return vlans !== null && !vlans.has(x.vlanId!);
    });
}
