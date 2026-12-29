/**
 * Bandwidth planner: how much traffic each cable, each access point and the internet connection
 * carry at the busiest time of the evening, and which of them become the bottleneck.
 *
 * The network is a tree rooted at the router (cable traces between active ports; Wi-Fi devices hang
 * off the nearest access point). Each device has a busy-time demand from its type's profile.
 * Internet traffic flows between the device and the router; camera streams flow from the camera to
 * its recorder. A link's load is the sum of what crosses it, each device counted at its peak times
 * the share of the time it's busy, but never less than the single biggest device behind it, so one
 * TV streaming 4K is never averaged away. Pure: the server gathers the input from the plan.
 */
import { z } from 'zod';
import type { DeviceType } from './enums.js';
import type { Point } from './schemas/floorplan.js';

// ---------- demand profiles ----------

export const zDemandProfile = z.object({
  /** Peak busy-time demand, Mbps. */
  downMbps: z.number().min(0).max(100_000),
  upMbps: z.number().min(0).max(100_000),
  /** Share of the busy hour it's actually using that, 0–100. */
  activePct: z.number().min(0).max(100),
});
export type DemandProfile = z.infer<typeof zDemandProfile>;

/** Profiles are per device type; types not listed use no bandwidth. */
export const zDemandProfiles = z.record(z.string(), zDemandProfile);
export type DemandProfiles = Record<string, DemandProfile>;

/**
 * Busy-evening defaults for a household: a 4K stream is ~25 Mbps, a video call ~4 Mbps each way, a
 * game download or cloud sync can take whatever it's given (counted as 100 Mbps for a desktop).
 */
export const DEFAULT_DEMAND: DemandProfiles = {
  tv: { downMbps: 25, upMbps: 0.5, activePct: 60 },
  desktop: { downMbps: 100, upMbps: 10, activePct: 40 },
  laptop: { downMbps: 25, upMbps: 5, activePct: 50 },
  phone: { downMbps: 10, upMbps: 2, activePct: 40 },
  tablet: { downMbps: 15, upMbps: 1, activePct: 40 },
  iot_device: { downMbps: 0.2, upMbps: 0.2, activePct: 100 },
  iot_hub: { downMbps: 0.5, upMbps: 0.5, activePct: 100 },
  server: { downMbps: 20, upMbps: 20, activePct: 30 },
  nas: { downMbps: 10, upMbps: 30, activePct: 30 },
  hypervisor: { downMbps: 20, upMbps: 20, activePct: 30 },
  mini_pc: { downMbps: 10, upMbps: 10, activePct: 30 },
  sbc: { downMbps: 1, upMbps: 1, activePct: 100 },
  printer: { downMbps: 0.1, upMbps: 0.1, activePct: 10 },
};

/** Device types that can be on Wi-Fi when they have no cable. */
export const WIRELESS_TYPES = new Set<DeviceType | string>([
  'laptop',
  'phone',
  'tablet',
  'tv',
  'iot_device',
  'camera',
  'printer',
  'desktop',
  'other',
]);

/** What a single access point realistically delivers to all its clients together, Mbps. */
export const DEFAULT_AP_CAPACITY_MBPS = 600;
/** Assumed when a port's speed isn't recorded. */
export const DEFAULT_PORT_MBPS = 1000;

export const WARN_PCT = 70;

// ---------- input ----------

export interface BwDevice {
  id: string;
  name: string;
  type: string;
  floorId: string | null;
  pos: Point | null;
  /** Wi-Fi IoT counts as Wi-Fi; Zigbee, Z-Wave and Thread devices go through their hub. */
  radioOnly: boolean;
}

/** A cable between two active ports (patch panels already traced through). */
export interface BwLink {
  id: string;
  a: { deviceId: string; port: string; speedMbps: number | null };
  b: { deviceId: string; port: string; speedMbps: number | null };
}

export interface BandwidthInput {
  devices: BwDevice[];
  links: BwLink[];
  /** The device that routes to the internet. */
  routerId: string | null;
  isp: { name: string; downMbps: number | null; upMbps: number | null } | null;
  profiles: DemandProfiles;
  /** Camera streams that go to a recorder. */
  streams: Array<{ fromId: string; toId: string; mbps: number }>;
  apCapacityMbps?: number;
  /** Wi-Fi devices nobody lists in the inventory (phones, laptops), by type: shared round the APs. */
  extras?: Record<string, number>;
}

export const zExtraClients = z.record(z.string(), z.number().int().min(0).max(200));

export const EXTRA_PREFIX = 'extra:';

// ---------- output ----------

export interface Load {
  /** Toward the devices (from the internet / router side). */
  downMbps: number;
  /** Toward the router. */
  upMbps: number;
}

export interface LinkLoad extends Load {
  id: string;
  kind: 'cable' | 'wifi' | 'wan';
  /** Router side. */
  parent: { deviceId: string; name: string; port: string | null };
  /** Device side. */
  child: { deviceId: string; name: string; port: string | null };
  capacityDownMbps: number | null;
  capacityUpMbps: number | null;
  speedKnown: boolean;
  /** Busiest direction, 0–100+. */
  pct: number | null;
  devicesBehind: number;
  level: 'ok' | 'warn' | 'over';
}

export interface ApLoad extends Load {
  id: string;
  name: string;
  clients: number;
  capacityMbps: number;
  pct: number;
  level: 'ok' | 'warn' | 'over';
}

export interface DeviceDemand {
  id: string;
  name: string;
  type: string;
  via: 'cable' | 'wifi' | 'none';
  apId: string | null;
  downMbps: number;
  upMbps: number;
  activePct: number;
}

export interface BandwidthPlan {
  wan: LinkLoad | null;
  links: LinkLoad[];
  aps: ApLoad[];
  devices: DeviceDemand[];
  unconnected: Array<{ id: string; name: string; type: string }>;
  warnings: Array<{ level: 'warn' | 'over'; message: string; linkId?: string }>;
  totals: { internetDownMbps: number; internetUpMbps: number; lanMbps: number };
}

// ---------- maths ----------

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Busy-time load from a set of device demands: the sum of peak × share busy, but at least the
 * biggest single peak, and never more than everything at full peak at once.
 */
export function busyLoad(items: Array<{ peak: number; activePct: number }>): number {
  if (!items.length) return 0;
  const expected = items.reduce((s, d) => s + (d.peak * d.activePct) / 100, 0);
  const biggest = Math.max(...items.map((d) => d.peak));
  const all = items.reduce((s, d) => s + d.peak, 0);
  return Math.min(all, Math.max(expected, biggest));
}

const levelOf = (pct: number | null): 'ok' | 'warn' | 'over' =>
  pct == null ? 'ok' : pct >= 100 ? 'over' : pct >= WARN_PCT ? 'warn' : 'ok';

/** Nearest access point on the same floor, else the first AP; null when there are none. */
export function nearestAp(d: BwDevice, aps: BwDevice[]): BwDevice | null {
  const same = aps.filter((a) => d.floorId && a.floorId === d.floorId && a.pos);
  if (d.pos && same.length) {
    const [x, y] = d.pos;
    return same.reduce((best, a) =>
      Math.hypot(a.pos![0] - x, a.pos![1] - y) < Math.hypot(best.pos![0] - x, best.pos![1] - y) ? a : best,
    );
  }
  return same[0] ?? aps[0] ?? null;
}

interface Edge {
  id: string;
  kind: 'cable' | 'wifi';
  parentId: string;
  childId: string;
  parentPort: string | null;
  childPort: string | null;
  speed: number | null;
}

export function planBandwidth(input: BandwidthInput): BandwidthPlan {
  const extras: BwDevice[] = Object.entries(input.extras ?? {}).flatMap(([type, n]) =>
    Array.from({ length: n }, (_, i) => ({
      id: `${EXTRA_PREFIX}${type}:${i + 1}`,
      name: `${(input.profiles[type] ? type : 'device').replace('_', ' ')} ${i + 1} (not in inventory)`,
      type,
      floorId: null,
      pos: null,
      radioOnly: false,
    })),
  );
  input = { ...input, devices: [...input.devices, ...extras] };
  const byId = new Map(input.devices.map((d) => [d.id, d]));
  const name = (id: string) => byId.get(id)?.name ?? '?';
  const warnings: BandwidthPlan['warnings'] = [];

  // ---- the cable graph, as a tree from the router (breadth first; extra links are spares)
  const adj = new Map<
    string,
    Array<{ link: BwLink; other: string; mine: BwLink['a']; theirs: BwLink['a'] }>
  >();
  for (const l of input.links) {
    if (!byId.has(l.a.deviceId) || !byId.has(l.b.deviceId) || l.a.deviceId === l.b.deviceId) continue;
    (adj.get(l.a.deviceId) ?? adj.set(l.a.deviceId, []).get(l.a.deviceId)!).push({
      link: l,
      other: l.b.deviceId,
      mine: l.a,
      theirs: l.b,
    });
    (adj.get(l.b.deviceId) ?? adj.set(l.b.deviceId, []).get(l.b.deviceId)!).push({
      link: l,
      other: l.a.deviceId,
      mine: l.b,
      theirs: l.a,
    });
  }
  const parentEdge = new Map<string, Edge>();
  const root = input.routerId && byId.has(input.routerId) ? input.routerId : null;
  const reached = new Set<string>();
  if (root) {
    reached.add(root);
    const queue = [root];
    while (queue.length) {
      const at = queue.shift()!;
      for (const e of adj.get(at) ?? []) {
        if (reached.has(e.other)) continue;
        reached.add(e.other);
        const speeds = [e.mine.speedMbps, e.theirs.speedMbps].filter((x): x is number => x != null && x > 0);
        parentEdge.set(e.other, {
          id: e.link.id,
          kind: 'cable',
          parentId: at,
          childId: e.other,
          parentPort: e.mine.port,
          childPort: e.theirs.port,
          speed: speeds.length ? Math.min(...speeds) : null,
        });
        queue.push(e.other);
      }
    }
  }

  // ---- Wi-Fi: uncabled devices that can be wireless hang off the nearest reachable AP
  const aps = input.devices.filter((d) => d.type === 'access_point' && reached.has(d.id));
  const wifiOf = new Map<string, string>();
  let turn = 0;
  for (const d of input.devices) {
    const extra = d.id.startsWith(EXTRA_PREFIX);
    if (reached.has(d.id) || adj.has(d.id) || d.radioOnly || (!extra && !WIRELESS_TYPES.has(d.type)))
      continue;
    const ap = extra ? (aps.length ? aps[turn++ % aps.length]! : null) : nearestAp(d, aps);
    if (!ap) continue;
    wifiOf.set(d.id, ap.id);
    reached.add(d.id);
    parentEdge.set(d.id, {
      id: `wifi:${d.id}`,
      kind: 'wifi',
      parentId: ap.id,
      childId: d.id,
      parentPort: null,
      childPort: null,
      speed: null,
    });
  }

  /** Path from a device up to the router: the edges in order. */
  const pathUp = (id: string): Edge[] => {
    const out: Edge[] = [];
    let at = id;
    const seen = new Set<string>();
    while (parentEdge.has(at) && !seen.has(at)) {
      seen.add(at);
      const e = parentEdge.get(at)!;
      out.push(e);
      at = e.parentId;
    }
    return out;
  };

  // ---- demands
  const demands: DeviceDemand[] = input.devices
    .filter((d) => input.profiles[d.type])
    .map((d) => {
      const p = input.profiles[d.type]!;
      return {
        id: d.id,
        name: d.name,
        type: d.type,
        via: wifiOf.has(d.id) ? 'wifi' : reached.has(d.id) ? 'cable' : 'none',
        apId: wifiOf.get(d.id) ?? null,
        downMbps: p.downMbps,
        upMbps: p.upMbps,
        activePct: p.activePct,
      };
    });

  // Per edge, the demands crossing it each way. Internet flows ride the whole path to the router.
  type Item = { peak: number; activePct: number; deviceId: string };
  const down = new Map<string, Item[]>();
  const up = new Map<string, Item[]>();
  const push = (m: Map<string, Item[]>, e: Edge, it: Item) =>
    (m.get(e.id) ?? m.set(e.id, []).get(e.id)!).push(it);
  const wanDown: Item[] = [];
  const wanUp: Item[] = [];
  for (const d of demands) {
    if (d.via === 'none') continue;
    for (const e of pathUp(d.id)) {
      if (d.downMbps) push(down, e, { peak: d.downMbps, activePct: d.activePct, deviceId: d.id });
      if (d.upMbps) push(up, e, { peak: d.upMbps, activePct: d.activePct, deviceId: d.id });
    }
    if (d.downMbps) wanDown.push({ peak: d.downMbps, activePct: d.activePct, deviceId: d.id });
    if (d.upMbps) wanUp.push({ peak: d.upMbps, activePct: d.activePct, deviceId: d.id });
  }
  // Camera streams: up from the camera to where the paths meet, then down to the recorder. Always on.
  let lanMbps = 0;
  for (const s of input.streams) {
    if (!reached.has(s.fromId) || !reached.has(s.toId)) continue;
    const a = pathUp(s.fromId);
    const b = pathUp(s.toId);
    const bIds = new Set(b.map((e) => e.id));
    const aIds = new Set(a.map((e) => e.id));
    for (const e of a) if (!bIds.has(e.id)) push(up, e, { peak: s.mbps, activePct: 100, deviceId: s.fromId });
    for (const e of b)
      if (!aIds.has(e.id)) push(down, e, { peak: s.mbps, activePct: 100, deviceId: s.fromId });
    lanMbps += s.mbps;
  }

  // ---- loads per edge
  const links: LinkLoad[] = [];
  for (const e of parentEdge.values()) {
    if (e.kind === 'wifi') continue;
    const dl = r1(busyLoad(down.get(e.id) ?? []));
    const ul = r1(busyLoad(up.get(e.id) ?? []));
    const cap = e.speed ?? DEFAULT_PORT_MBPS;
    const pct = Math.round((Math.max(dl, ul) / cap) * 100);
    const behind = new Set([...(down.get(e.id) ?? []), ...(up.get(e.id) ?? [])].map((i) => i.deviceId)).size;
    links.push({
      id: e.id,
      kind: 'cable',
      parent: { deviceId: e.parentId, name: name(e.parentId), port: e.parentPort },
      child: { deviceId: e.childId, name: name(e.childId), port: e.childPort },
      capacityDownMbps: cap,
      capacityUpMbps: cap,
      speedKnown: e.speed != null,
      downMbps: dl,
      upMbps: ul,
      pct,
      devicesBehind: behind,
      level: levelOf(pct),
    });
  }
  links.sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0) || a.child.name.localeCompare(b.child.name));

  // ---- access points: everything their Wi-Fi clients send and receive shares the airtime
  const apCap = input.apCapacityMbps ?? DEFAULT_AP_CAPACITY_MBPS;
  const apLoads: ApLoad[] = aps.map((ap) => {
    const clients = [...wifiOf.entries()].filter(([, a]) => a === ap.id).map(([d]) => `wifi:${d}`);
    const dItems = clients.flatMap((id) => down.get(id) ?? []);
    const uItems = clients.flatMap((id) => up.get(id) ?? []);
    const dl = r1(busyLoad(dItems));
    const ul = r1(busyLoad(uItems));
    const pct = Math.round(((dl + ul) / apCap) * 100);
    return {
      id: ap.id,
      name: ap.name,
      clients: clients.length,
      downMbps: dl,
      upMbps: ul,
      capacityMbps: apCap,
      pct,
      level: levelOf(pct),
    };
  });
  apLoads.sort((a, b) => b.pct - a.pct);

  // ---- the internet connection
  let wan: LinkLoad | null = null;
  const internetDown = r1(busyLoad(wanDown));
  const internetUp = r1(busyLoad(wanUp));
  if (root) {
    const capD = input.isp?.downMbps ?? null;
    const capU = input.isp?.upMbps ?? null;
    const pcts = [capD ? internetDown / capD : null, capU ? internetUp / capU : null].filter(
      (x): x is number => x != null,
    );
    const pct = pcts.length ? Math.round(Math.max(...pcts) * 100) : null;
    wan = {
      id: 'wan',
      kind: 'wan',
      parent: { deviceId: '', name: input.isp?.name ?? 'Internet', port: null },
      child: { deviceId: root, name: name(root), port: null },
      capacityDownMbps: capD,
      capacityUpMbps: capU,
      speedKnown: capD != null,
      downMbps: internetDown,
      upMbps: internetUp,
      pct,
      devicesBehind: new Set([...wanDown, ...wanUp].map((i) => i.deviceId)).size,
      level: levelOf(pct),
    };
  }

  // ---- warnings
  if (!root) warnings.push({ level: 'warn', message: 'No router in the plan, so traffic can’t be traced.' });
  if (wan && wan.capacityDownMbps == null)
    warnings.push({
      level: 'warn',
      message: 'Add the internet plan’s speeds to the ISP contact to check the connection.',
    });
  if (wan && wan.level !== 'ok') {
    const dir =
      wan.capacityDownMbps && internetDown / wan.capacityDownMbps >= (wan.pct ?? 0) / 100
        ? 'download'
        : 'upload';
    warnings.push({
      level: wan.level === 'over' ? 'over' : 'warn',
      message: `The internet connection runs at ${wan.pct}% of its ${dir} speed at the busiest time.`,
      linkId: 'wan',
    });
  }
  for (const l of links.filter((x) => x.level !== 'ok'))
    warnings.push({
      level: l.level === 'over' ? 'over' : 'warn',
      message: `${l.parent.name} ${l.parent.port ?? ''} → ${l.child.name} at ${l.pct}% of ${l.capacityDownMbps} Mbps (${l.devicesBehind} devices behind it).`,
      linkId: l.id,
    });
  for (const a of apLoads.filter((x) => x.level !== 'ok'))
    warnings.push({
      level: a.level === 'over' ? 'over' : 'warn',
      message: `${a.name}: ${a.clients} Wi-Fi devices use ${a.pct}% of what one access point delivers; another AP would share the load.`,
    });
  const unknown = links.filter((l) => !l.speedKnown).length;
  if (unknown)
    warnings.push({
      level: 'warn',
      message: `${unknown} link${unknown === 1 ? ' has' : 's have'} no port speed recorded; counted as ${DEFAULT_PORT_MBPS} Mbps.`,
    });

  const unconnected = input.devices
    .filter((d) => !reached.has(d.id) && input.profiles[d.type] && !d.radioOnly)
    .map((d) => ({ id: d.id, name: d.name, type: d.type }));

  return {
    wan,
    links,
    aps: apLoads,
    devices: demands,
    unconnected,
    warnings,
    totals: { internetDownMbps: internetDown, internetUpMbps: internetUp, lanMbps: r1(lanMbps) },
  };
}
