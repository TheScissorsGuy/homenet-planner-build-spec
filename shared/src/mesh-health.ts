/**
 * Mesh health: what the reported radio links (Zigbee, Z-Wave, Thread) say about the IoT plan.
 *
 * Pure functions over plan device ids, so the server's lint rules and the tests share them:
 * - weak links (each mesh in its own unit), and whether a weak link is someone's only path;
 * - chokepoints: a router whose loss cuts devices off from the hub;
 * - battery devices whose only way out runs through a bulb (a wall switch cuts it) or a router
 *   that's unavailable right now;
 * - disagreements with the plan: another protocol, mesh devices without IoT details, and a planned
 *   hub that the device can't reach over the reported links.
 *
 * Hubs are the roots of the plan's pairing chains (coordinator, controller, border router) and
 * devices of type iot_hub. A mesh with no hub among its reported devices is skipped for the reach
 * checks rather than guessed at.
 */
import type { MeshProtocol, PlanMeshLink } from './integrations.js';

export const MESH_PROTOCOLS: readonly MeshProtocol[] = ['zigbee', 'zwave', 'thread'];

/** Below these a link is weak. Zigbee LQI 0–255, Z-Wave RSSI in dBm, Thread link quality 0–3. */
export const WEAK_LINK = { zigbeeLqi: 80, zwaveRssi: -85, threadLq: 1 } as const;

export function isWeakLink(l: Pick<PlanMeshLink, 'protocol' | 'lqi' | 'rssi' | 'lq'>): boolean {
  if (l.protocol === 'zigbee') return l.lqi != null && l.lqi < WEAK_LINK.zigbeeLqi;
  if (l.protocol === 'zwave') return l.rssi != null && l.rssi < WEAK_LINK.zwaveRssi;
  return l.lq != null && l.lq <= WEAK_LINK.threadLq;
}

export interface MeshHealthInput {
  links: readonly PlanMeshLink[];
  /** The plan's IoT details of live devices. */
  plan: ReadonlyArray<{ deviceId: string; protocol: string; parentDeviceId: string | null }>;
  /** Live devices of type iot_hub. */
  hubDevices: ReadonlySet<string>;
  /** What the integrations know about each plan device. */
  facts: ReadonlyMap<string, { battery: boolean; online: boolean | null; light: boolean }>;
}

export interface WeakLinkFinding {
  aDeviceId: string;
  bDeviceId: string;
  protocol: MeshProtocol;
  quality: string | null;
  /** Devices that reach the hub only over this link. */
  onlyPathFor: string[];
}
export interface ChokepointFinding {
  deviceId: string;
  protocol: MeshProtocol;
  /** Devices that would lose the hub without it. */
  cutOff: string[];
}
export interface BatteryRiskFinding {
  deviceId: string;
  protocol: MeshProtocol;
  viaDeviceId: string;
  reason: 'light' | 'offline';
}
export interface MeshMismatchFinding {
  deviceId: string;
  kind: 'protocol' | 'unplanned' | 'parent-unreachable';
  protocol: MeshProtocol;
  plannedProtocol: string | null;
  parentDeviceId: string | null;
}
export interface MeshHealth {
  weak: WeakLinkFinding[];
  chokepoints: ChokepointFinding[];
  battery: BatteryRiskFinding[];
  mismatches: MeshMismatchFinding[];
}

type Graph = Map<string, Set<string>>;

function graphOf(links: readonly PlanMeshLink[]): Graph {
  const g: Graph = new Map();
  for (const l of links) {
    if (!g.has(l.aDeviceId)) g.set(l.aDeviceId, new Set());
    if (!g.has(l.bDeviceId)) g.set(l.bDeviceId, new Set());
    g.get(l.aDeviceId)!.add(l.bDeviceId);
    g.get(l.bDeviceId)!.add(l.aDeviceId);
  }
  return g;
}

/** Nodes reachable from `from`, never stepping on `skip` nor over the edge `cut`. */
function reach(g: Graph, from: Iterable<string>, skip?: string, cut?: [string, string]): Set<string> {
  const seen = new Set<string>();
  const todo = [...from].filter((x) => x !== skip && g.has(x));
  for (const x of todo) seen.add(x);
  while (todo.length) {
    const x = todo.pop()!;
    for (const y of g.get(x) ?? []) {
      if (y === skip || seen.has(y)) continue;
      if (cut && ((x === cut[0] && y === cut[1]) || (x === cut[1] && y === cut[0]))) continue;
      seen.add(y);
      todo.push(y);
    }
  }
  return seen;
}

const sorted = (xs: Iterable<string>) => [...xs].sort();

export function meshHealth(input: MeshHealthInput): MeshHealth {
  const out: MeshHealth = { weak: [], chokepoints: [], battery: [], mismatches: [] };
  const planOf = new Map(input.plan.map((p) => [p.deviceId, p]));
  const parents = new Set(input.plan.map((p) => p.parentDeviceId).filter((x): x is string => !!x));
  const root = (id: string) => {
    const seen = new Set<string>();
    let cur = id;
    while (planOf.get(cur)?.parentDeviceId && !seen.has(cur)) {
      seen.add(cur);
      cur = planOf.get(cur)!.parentDeviceId!;
    }
    return cur;
  };
  const roots = new Set(input.plan.filter((p) => p.parentDeviceId).map((p) => root(p.deviceId)));
  const reportedIn = new Map<string, Set<MeshProtocol>>();

  for (const protocol of MESH_PROTOCOLS) {
    const links = input.links.filter((l) => l.protocol === protocol);
    if (!links.length) continue;
    const g = graphOf(links);
    for (const id of g.keys()) reportedIn.set(id, (reportedIn.get(id) ?? new Set()).add(protocol));
    const hubs = [...g.keys()].filter((id) => roots.has(id) || input.hubDevices.has(id));
    const all = reach(g, hubs);

    // Weak links, and who has no other way out.
    for (const l of links) {
      if (!isWeakLink(l)) continue;
      const without = hubs.length ? reach(g, hubs, undefined, [l.aDeviceId, l.bDeviceId]) : all;
      out.weak.push({
        aDeviceId: l.aDeviceId,
        bDeviceId: l.bDeviceId,
        protocol,
        quality: l.quality,
        onlyPathFor: sorted([...all].filter((x) => !without.has(x))),
      });
    }

    // Chokepoints: removing one router cuts others off from every hub.
    if (hubs.length)
      for (const v of g.keys()) {
        if (hubs.includes(v) || !all.has(v)) continue;
        const without = reach(g, hubs, v);
        const cutOff = sorted([...all].filter((x) => x !== v && !without.has(x)));
        if (!cutOff.length) continue;
        out.chokepoints.push({ deviceId: v, protocol, cutOff });
        const f = input.facts.get(v);
        const reason = f?.light ? 'light' : f?.online === false ? 'offline' : null;
        if (reason)
          for (const c of cutOff)
            if (input.facts.get(c)?.battery)
              out.battery.push({ deviceId: c, protocol, viaDeviceId: v, reason });
      }

    // A planned hub the device can't reach over this mesh (when both are in it).
    for (const id of g.keys()) {
      const p = planOf.get(id);
      if (!p?.parentDeviceId || p.protocol !== protocol || !g.has(p.parentDeviceId)) continue;
      if (!reach(g, [id]).has(p.parentDeviceId))
        out.mismatches.push({
          deviceId: id,
          kind: 'parent-unreachable',
          protocol,
          plannedProtocol: p.protocol,
          parentDeviceId: p.parentDeviceId,
        });
    }
  }

  // Reported on a mesh the plan doesn't have for it, or not planned as IoT at all.
  for (const [id, protos] of reportedIn) {
    const p = planOf.get(id);
    if (!p) {
      if (parents.has(id) || input.hubDevices.has(id)) continue; // hubs carry no IoT details of their own
      out.mismatches.push({
        deviceId: id,
        kind: 'unplanned',
        protocol: [...protos][0]!,
        plannedProtocol: null,
        parentDeviceId: null,
      });
    } else if (!protos.has(p.protocol as MeshProtocol))
      out.mismatches.push({
        deviceId: id,
        kind: 'protocol',
        protocol: [...protos][0]!,
        plannedProtocol: p.protocol,
        parentDeviceId: p.parentDeviceId,
      });
  }
  return out;
}

// ------------------------------------------------------------------------------- link history

/** The figure a link is judged by, in its mesh's own unit (higher is better in all three). */
export function linkValue(l: Pick<PlanMeshLink, 'protocol' | 'lqi' | 'rssi' | 'lq'>): number | null {
  const v = l.protocol === 'zigbee' ? l.lqi : l.protocol === 'zwave' ? l.rssi : l.lq;
  return v ?? null;
}

/** How far a link must fall before it counts as getting worse. */
export const LINK_TREND_DROP: Record<MeshProtocol, number> = { zigbee: 30, zwave: 6, thread: 1 };

export interface LinkTrend {
  /** Median over the last day. */
  now: number | null;
  /** Median over the first day of the window (about `days` ago). */
  before: number | null;
  change: number | null;
  trend: 'worse' | 'better' | 'steady' | 'unknown';
}

const DAY = 86_400_000;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Compare the last day with the first day of the window. Medians, so one bad sync (a microwave,
 * a door closed) doesn't make a trend. Under two days of history there's nothing to compare.
 */
export function linkTrend(
  points: ReadonlyArray<readonly [string, number]>,
  protocol: MeshProtocol,
  nowMs: number,
  days = 7,
): LinkTrend {
  const t = points
    .map(([at, v]) => [Date.parse(at), v] as const)
    .filter(([ms]) => ms <= nowMs && ms >= nowMs - days * DAY);
  if (!t.length) return { now: null, before: null, change: null, trend: 'unknown' };
  const first = Math.min(...t.map(([ms]) => ms));
  const now = median(t.filter(([ms]) => ms >= nowMs - DAY).map(([, v]) => v));
  if (nowMs - first < 2 * DAY) return { now, before: null, change: null, trend: 'unknown' };
  const before = median(t.filter(([ms]) => ms < first + DAY).map(([, v]) => v));
  if (now == null || before == null) return { now, before, change: null, trend: 'unknown' };
  const change = now - before;
  const drop = LINK_TREND_DROP[protocol];
  return { now, before, change, trend: change <= -drop ? 'worse' : change >= drop ? 'better' : 'steady' };
}

/** One radio link of a device, with its recent quality, for the device page. */
export interface MeshLinkHistory {
  peerDeviceId: string;
  peerName: string;
  protocol: MeshProtocol;
  /** [time, value in the mesh's own unit], oldest first. */
  points: Array<[string, number]>;
  trend: LinkTrend;
}
