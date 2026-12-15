/**
 * Cable tracing. A channel between two active ports can pass through any number of passive
 * points (patch panel, wall plate, keystone): it enters a passive port on one face and leaves on
 * the other (front ↔ rear). Tracing turns that chain back into "switch port 9 ↔ office desktop",
 * which is what VLAN, PoE and length checks need.
 */
import { PASSIVE_DEVICE_TYPES, type DeviceType } from '@homenet/shared';
import type { DeviceRow, InterfaceRow, LinkRow, SiteSnapshot } from './snapshot.js';

export interface TraceHop {
  device: DeviceRow;
  iface: InterfaceRow;
}

export interface Trace {
  from: TraceHop;
  /** Passive ports crossed, in order. */
  via: TraceHop[];
  links: LinkRow[];
  /** The active port at the far end, or null if the channel stops (empty jack, open run). */
  to: TraceHop | null;
  /** none: no cable; planned: some segment is planned; dark: ends at an unpatched passive port. */
  state: 'installed' | 'planned' | 'dark' | 'none';
  /** Sum of segment lengths (actual if measured, else computed), mm; null if any is unknown. */
  lengthMm: number | null;
}

export const isPassive = (d: DeviceRow): boolean => PASSIVE_DEVICE_TYPES.includes(d.type as DeviceType);

const otherFace = (f: string | null): string | null =>
  f === 'front' ? 'rear' : f === 'rear' ? 'front' : null;

/** The link plugged into `ifaceId` on `face` (null face = active port), excluding `except`. */
function linkAt(snap: SiteSnapshot, ifaceId: string, face: string | null, except?: string): LinkRow | null {
  for (const l of snap.linksByIface.get(ifaceId) ?? []) {
    if (l.id === except || l.status === 'removed') continue;
    const myFace = l.aInterfaceId === ifaceId ? l.aFace : l.bFace;
    if (face == null || myFace === face) return l;
  }
  return null;
}

export function trace(snap: SiteSnapshot, ifaceId: string): Trace | null {
  const iface = snap.iface.get(ifaceId);
  const device = iface && snap.device.get(iface.deviceId);
  if (!iface || !device) return null;
  const from: TraceHop = { device, iface };
  const result: Trace = { from, via: [], links: [], to: null, state: 'none', lengthMm: 0 };
  let link = linkAt(snap, ifaceId, null);
  const seen = new Set<string>();
  while (link && !seen.has(link.id)) {
    seen.add(link.id);
    result.links.push(link);
    const len = link.actualLengthMm ?? link.computedLengthMm;
    result.lengthMm = result.lengthMm == null || len == null ? null : result.lengthMm + len;
    // The far end is whichever side isn't where we came from.
    const cameFrom = result.via.length ? result.via.at(-1)!.iface.id : ifaceId;
    const farId = link.aInterfaceId === cameFrom ? link.bInterfaceId : link.aInterfaceId;
    const farFace = link.aInterfaceId === cameFrom ? link.bFace : link.aFace;
    const farIface = snap.iface.get(farId);
    const farDevice = farIface && snap.device.get(farIface.deviceId);
    if (!farIface || !farDevice) break;
    if (!isPassive(farDevice)) {
      result.to = { device: farDevice, iface: farIface };
      break;
    }
    result.via.push({ device: farDevice, iface: farIface });
    link = linkAt(snap, farId, otherFace(farFace), link.id);
  }
  if (!result.links.length) result.state = 'none';
  else if (result.links.some((l) => l.status === 'planned')) result.state = 'planned';
  else result.state = result.to ? 'installed' : 'dark';
  if (!result.links.length) result.lengthMm = null;
  return result;
}

/** Every channel between two active ports, once each (a→b and b→a are the same channel). */
export function allChannels(snap: SiteSnapshot): Trace[] {
  const out: Trace[] = [];
  const done = new Set<string>();
  for (const iface of snap.interfaces) {
    const dev = snap.device.get(iface.deviceId);
    if (!dev || isPassive(dev) || !snap.linksByIface.has(iface.id)) continue;
    const t = trace(snap, iface.id);
    if (!t?.to) continue;
    const key = [iface.id, t.to.iface.id].sort().join('|');
    if (done.has(key)) continue;
    done.add(key);
    out.push(t);
  }
  return out;
}

/** The VLAN a port hands to an untagged client: its native VLAN, for access and trunk ports. */
export const untaggedVlan = (i: InterfaceRow): string | null => (i.mode === 'routed' ? null : i.nativeVlanId);

/** All VLANs a port carries (untagged + tagged). */
export function carriedVlans(i: InterfaceRow): Set<string> {
  const out = new Set<string>();
  if (i.mode === 'access' || i.mode === 'trunk') {
    if (i.nativeVlanId) out.add(i.nativeVlanId);
  }
  if (i.mode === 'trunk') for (const v of i.taggedVlanIds) out.add(v);
  return out;
}

/** A port whose VLAN config we know and should check (switch-like ports with any VLAN set). */
export const hasVlanConfig = (i: InterfaceRow): boolean =>
  (i.mode === 'access' || i.mode === 'trunk') && (i.nativeVlanId != null || i.taggedVlanIds.length > 0);
