/**
 * Builds the network map graph for each view from a site snapshot. This is where the meaning
 * lives (which VLAN a device sits in, which cable channel joins two ports through patch panels,
 * which inter-VLAN paths the policy allows); the browser only filters, lays out and draws it.
 *
 * - topdown:  Internet → modem/ONT → router/firewall → one container per VLAN → devices,
 *             with cable channels, gateway arrows and (optional) allowed inter-VLAN paths.
 * - physical: every device (patch panels and wall plates included) inside its room and rack,
 *             with every cable segment.
 * - logical:  L3 (router → VLAN/subnet nodes, policy arrows between VLANs) plus the L2 trunk
 *             fabric between routers, switches and APs, labeled with the VLANs each trunk carries.
 * - iot:      hubs/coordinators and the devices paired to them, grouped by protocol.
 */
import {
  PASSIVE_DEVICE_TYPES,
  vlanColor,
  type DeviceType,
  type MapEdge,
  type MapGraph,
  type MapNode,
  type MapView,
  type PlanMeshLink,
} from '@homenet/shared';
import { deviceVlans } from './access.js';
import type { DeviceRow, InterfaceRow, SiteSnapshot, VlanRow } from './snapshot.js';
import { allChannels, carriedVlans, isPassive, type Trace } from './topology.js';

const WAN_TYPES = new Set<string>(['modem', 'ont']);
const L3_TYPES = new Set<string>(['router', 'firewall']);
const L2_TYPES = new Set<string>(['router', 'firewall', 'switch', 'access_point']);

export const IOT_PROTOCOL_COLORS: Record<string, string> = {
  zigbee: '#eab308',
  thread: '#a855f7',
  zwave: '#22c55e',
  matter: '#ec4899',
  wifi: '#38bdf8',
  ble: '#3b82f6',
  rf433: '#f97316',
  ethernet: '#64748b',
};
const PROTOCOL_LABELS: Record<string, string> = {
  zigbee: 'Zigbee',
  thread: 'Thread',
  zwave: 'Z-Wave',
  matter: 'Matter',
  wifi: 'Wi-Fi',
  ble: 'Bluetooth LE',
  rf433: '433 MHz',
  ethernet: 'Ethernet',
};

export const formatSpeed = (mbps: number | null | undefined): string | null =>
  mbps == null ? null : mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)}G` : `${mbps}M`;

const vlanLabel = (v: VlanRow) => `VLAN ${v.vid}`;

/** Paired to a hub and reachable only through it: shown on the IoT mesh view, not in the IP views. */
function isMeshOnly(snap: SiteSnapshot, d: DeviceRow): boolean {
  const iot = snap.iotByDevice.get(d.id);
  if (!iot?.parentDeviceId) return false;
  const hasIp = (snap.ipsByDevice.get(d.id) ?? []).length > 0;
  const cabled = (snap.ifacesByDevice.get(d.id) ?? []).some((i) => snap.linksByIface.has(i.id));
  return !hasIp && !cabled;
}

/** The hub at the top of a mesh route (a sensor may hop through a plug to reach it). */
function meshRoot(snap: SiteSnapshot, d: DeviceRow): string | null {
  let cur = snap.iotByDevice.get(d.id)?.parentDeviceId ?? null;
  for (let hops = 0; cur && hops < 16; hops++) {
    const parent = snap.iotByDevice.get(cur)?.parentDeviceId;
    if (!parent) return cur;
    cur = parent;
  }
  return cur;
}

function deviceNode(
  snap: SiteSnapshot,
  d: DeviceRow,
  parentId: string | null,
  color?: string | null,
): MapNode {
  const vlans = deviceVlans(snap, d.id);
  const room = d.roomId ? snap.room.get(d.roomId) : undefined;
  const ips = (snap.ipsByDevice.get(d.id) ?? []).map((ip) => ip.address);
  const firstVlan = vlans[0] ? snap.vlan.get(vlans[0].id) : undefined;
  const badges: string[] = [];
  if (d.poeBudgetW) badges.push(`PoE ${d.poeBudgetW} W`);
  return {
    id: d.id,
    kind: 'device',
    label: d.name,
    sublabel: ips[0] ?? d.hostname ?? ([d.vendor, d.model].filter(Boolean).join(' ') || null),
    parentId,
    details: ips.slice(1),
    badges,
    color: color !== undefined ? color : firstVlan ? vlanColor(firstVlan.vid, firstVlan.color) : null,
    deviceId: d.id,
    deviceType: d.type,
    status: d.status,
    vlanIds: vlans.map((v) => v.id),
    roomId: d.roomId,
    floorId: room?.floorId ?? null,
    tags: d.tags,
  };
}

function groupNode(
  id: string,
  label: string,
  o: Partial<
    Pick<MapNode, 'details' | 'color' | 'parentId' | 'vlanIds' | 'roomId' | 'floorId' | 'badges'>
  > = {},
): MapNode {
  return {
    id,
    kind: 'group',
    label,
    sublabel: null,
    parentId: o.parentId ?? null,
    details: o.details ?? [],
    badges: o.badges ?? [],
    color: o.color ?? null,
    deviceId: null,
    deviceType: null,
    status: null,
    vlanIds: o.vlanIds ?? [],
    roomId: o.roomId ?? null,
    floorId: o.floorId ?? null,
    tags: [],
  };
}

function edge(p: Partial<MapEdge> & Pick<MapEdge, 'id' | 'source' | 'target' | 'kind'>): MapEdge {
  return {
    label: null,
    state: 'installed',
    color: null,
    action: null,
    vlanIds: [],
    speedMbps: null,
    lengthMm: null,
    via: [],
    layout: true,
    ...p,
  };
}

const INTERNET: MapNode = {
  ...groupNode('internet', 'Internet'),
  kind: 'internet',
};

/** Speed of a channel: the slower of its two ports. */
const channelSpeed = (a: InterfaceRow, b: InterfaceRow): number | null => {
  const s = [a.speedMbps, b.speedMbps].filter((x): x is number => x != null);
  return s.length ? Math.min(...s) : null;
};

/** A cable channel between two active devices as a map edge. */
function channelEdge(snap: SiteSnapshot, t: Trace): MapEdge {
  const a = t.from.iface;
  const b = t.to!.iface;
  const trunk = a.mode === 'trunk' || b.mode === 'trunk';
  const vlans = new Set([...carriedVlans(a), ...carriedVlans(b)]);
  const speed = channelSpeed(a, b);
  // An access link takes its VLAN's color; trunks stay neutral (they carry many).
  const native = !trunk ? (a.nativeVlanId ?? b.nativeVlanId) : null;
  const nv = native ? snap.vlan.get(native) : undefined;
  return edge({
    id: `ch:${t.links.map((l) => l.id).join('+')}`,
    source: t.from.device.id,
    target: t.to!.device.id,
    kind: trunk ? 'trunk' : 'access',
    label: [`${a.name} ↔ ${b.name}`, formatSpeed(speed)].filter(Boolean).join(' · '),
    state: t.state === 'planned' ? 'planned' : 'installed',
    color: nv ? vlanColor(nv.vid, nv.color) : null,
    vlanIds: [...vlans],
    speedMbps: speed,
    lengthMm: t.lengthMm,
    via: t.via.map((h) => `${h.device.name} ${h.iface.name}`),
  });
}

/** Active devices with a presence in the VLAN (an address or a port in it), the same in every view. */
const vlanMembers = (snap: SiteSnapshot, v: VlanRow): number =>
  snap.devices.filter(
    (d) =>
      d.status !== 'retired' &&
      d.status !== 'spare' &&
      !isPassive(d) &&
      deviceVlans(snap, d.id).some((x) => x.id === v.id),
  ).length;

function vlanDetails(snap: SiteSnapshot, v: VlanRow): string[] {
  const members = vlanMembers(snap, v);
  const subnets = snap.subnets.filter((x) => x.vlanId === v.id);
  const out = [vlanLabel(v)];
  for (const sn of subnets) {
    out.push(sn.cidr);
    if (sn.gateway) out.push(`gw ${sn.gateway}`);
    for (const r of snap.rangesBySubnet.get(sn.id) ?? []) out.push(`DHCP ${r.start}–${r.end}`);
  }
  out.push(`${members} device${members === 1 ? '' : 's'}`);
  return out;
}

/** The device acting as a VLAN's gateway: whoever holds the gateway address, else the first router. */
function gatewayOf(snap: SiteSnapshot, v: VlanRow): { deviceId: string; address: string | null } | null {
  for (const sn of snap.subnets.filter((x) => x.vlanId === v.id)) {
    if (!sn.gateway) continue;
    const ip = snap.ips.find((i) => i.address === sn.gateway && i.deviceId);
    if (ip?.deviceId) return { deviceId: ip.deviceId, address: sn.gateway };
  }
  const router = snap.devices.find((d) => L3_TYPES.has(d.type) && d.status !== 'retired');
  if (!router) return null;
  const gw = snap.subnets.find((x) => x.vlanId === v.id && x.gateway)?.gateway ?? null;
  return { deviceId: router.id, address: gw };
}

function policyEdges(
  snap: SiteSnapshot,
  nodeId: (vlanId: string) => string,
  present: Set<string>,
): MapEdge[] {
  return snap.policies
    .filter((p) => p.srcVlanId !== p.dstVlanId && p.action !== 'deny')
    .filter((p) => present.has(nodeId(p.srcVlanId)) && present.has(nodeId(p.dstVlanId)))
    .map((p) =>
      edge({
        id: `pol:${p.id}`,
        source: nodeId(p.srcVlanId),
        target: nodeId(p.dstVlanId),
        kind: 'policy',
        action: p.action === 'limited' ? 'limited' : 'allow',
        label: p.action === 'limited' ? p.ports.join(' ') || 'limited' : 'allow',
        color: p.action === 'limited' ? '#f59e0b' : '#22c55e',
        vlanIds: [p.srcVlanId, p.dstVlanId],
        layout: false,
      }),
    );
}

/** Internet → modem/ONT, or straight to the routers when there's no modem on record. */
function wanEdges(snap: SiteSnapshot, present: Set<string>): MapEdge[] {
  const live = snap.devices.filter((d) => d.status !== 'retired' && present.has(d.id));
  const wan = live.filter((d) => WAN_TYPES.has(d.type));
  const targets = wan.length ? wan : live.filter((d) => L3_TYPES.has(d.type));
  return targets.map((d) => edge({ id: `wan:${d.id}`, source: 'internet', target: d.id, kind: 'wan' }));
}

// ------------------------------------------------------------------------------------- views

function topdown(snap: SiteSnapshot): Omit<MapGraph, 'siteId' | 'view'> {
  const nodes: MapNode[] = [INTERNET];
  const notes: string[] = [];
  const meshCount = new Map<string, number>();
  const members = new Map<string, DeviceRow[]>();
  for (const d of snap.devices) {
    if (isPassive(d)) continue;
    if (isMeshOnly(snap, d)) {
      const hub = meshRoot(snap, d);
      if (hub) meshCount.set(hub, (meshCount.get(hub) ?? 0) + 1);
      continue;
    }
    if (WAN_TYPES.has(d.type) || L3_TYPES.has(d.type)) {
      nodes.push(deviceNode(snap, d, null));
      continue;
    }
    const v = deviceVlans(snap, d.id)[0];
    const key = v ? `vlan:${v.id}` : 'vlan:none';
    members.set(key, [...(members.get(key) ?? []), d]);
  }
  const vlans = [...snap.vlans].sort((a, b) => a.vid - b.vid);
  for (const v of vlans) {
    nodes.push(
      groupNode(`vlan:${v.id}`, v.name, {
        details: vlanDetails(snap, v),
        color: vlanColor(v.vid, v.color),
        vlanIds: [v.id],
      }),
    );
    for (const d of members.get(`vlan:${v.id}`) ?? []) nodes.push(deviceNode(snap, d, `vlan:${v.id}`));
  }
  const unassigned = members.get('vlan:none') ?? [];
  if (unassigned.length) {
    nodes.push(
      groupNode('vlan:none', 'No VLAN known', {
        details: ['Give these an IP or cable them to a switch port'],
        color: '#64748b',
      }),
    );
    for (const d of unassigned) nodes.push(deviceNode(snap, d, 'vlan:none', '#64748b'));
  }
  for (const n of nodes) {
    const c = n.deviceId ? meshCount.get(n.deviceId) : undefined;
    if (c) n.badges.push(`+${c} mesh`);
  }
  const meshTotal = [...meshCount.values()].reduce((a, b) => a + b, 0);
  if (meshTotal) notes.push(`${meshTotal} paired IoT device(s) without an IP are on the IoT mesh view.`);

  const present = new Set(nodes.map((n) => n.id));
  const edges: MapEdge[] = [...wanEdges(snap, present)];
  for (const v of vlans) {
    const gw = gatewayOf(snap, v);
    if (gw && present.has(gw.deviceId))
      edges.push(
        edge({
          id: `gw:${v.id}`,
          source: gw.deviceId,
          target: `vlan:${v.id}`,
          kind: 'route',
          label: gw.address ? `gw ${gw.address}` : 'gateway',
          color: vlanColor(v.vid, v.color),
          vlanIds: [v.id],
        }),
      );
  }
  for (const t of allChannels(snap))
    if (present.has(t.from.device.id) && present.has(t.to!.device.id)) edges.push(channelEdge(snap, t));
  edges.push(...policyEdges(snap, (id) => `vlan:${id}`, present));
  return { nodes, edges, notes };
}

function physical(snap: SiteSnapshot): Omit<MapGraph, 'siteId' | 'view'> {
  const nodes: MapNode[] = [INTERNET];
  const floorName = (id: string | null) => (id ? snap.floor.get(id)?.name : undefined);
  const usedRooms = new Set(snap.devices.map((d) => d.roomId).filter(Boolean));
  for (const r of snap.racks) if (r.roomId) usedRooms.add(r.roomId);
  for (const room of snap.rooms.filter((r) => usedRooms.has(r.id)))
    nodes.push(
      groupNode(`room:${room.id}`, room.name, {
        details: [floorName(room.floorId) ?? ''].filter(Boolean),
        roomId: room.id,
        floorId: room.floorId,
      }),
    );
  const usedRacks = new Set(snap.devices.map((d) => d.rackId).filter(Boolean));
  for (const rack of snap.racks.filter((r) => usedRacks.has(r.id))) {
    const room = rack.roomId ? snap.room.get(rack.roomId) : undefined;
    nodes.push(
      groupNode(`rack:${rack.id}`, rack.name, {
        details: [`${rack.uHeight}U rack`],
        parentId: room ? `room:${room.id}` : null,
        roomId: room?.id ?? null,
        floorId: room?.floorId ?? null,
        color: '#94a3b8',
      }),
    );
  }
  let needNoLocation = false;
  for (const d of snap.devices) {
    const parent =
      d.rackId && usedRacks.has(d.rackId) ? `rack:${d.rackId}` : d.roomId ? `room:${d.roomId}` : null;
    if (!parent) needNoLocation = true;
    const passive = PASSIVE_DEVICE_TYPES.includes(d.type as DeviceType);
    nodes.push(deviceNode(snap, d, parent ?? 'loc:none', passive ? '#94a3b8' : undefined));
  }
  if (needNoLocation)
    nodes.push(groupNode('loc:none', 'No location', { details: ['Set a room on these devices'] }));

  const present = new Set(nodes.map((n) => n.id));
  const edges: MapEdge[] = [...wanEdges(snap, present)];
  // One edge per device pair, merging parallel cables (e.g. six patch cords to one panel).
  const pairs = new Map<string, MapEdge & { cables: string[] }>();
  for (const l of snap.links) {
    if (l.status === 'removed') continue;
    const a = snap.iface.get(l.aInterfaceId);
    const b = snap.iface.get(l.bInterfaceId);
    if (!a || !b) continue;
    const name = (i: InterfaceRow, face: string | null) => `${i.name}${face ? ` (${face})` : ''}`;
    const desc = `${name(a, l.aFace)} ↔ ${name(b, l.bFace)}`;
    const key = [a.deviceId, b.deviceId].sort().join('|');
    const len = l.actualLengthMm ?? l.computedLengthMm;
    const prev = pairs.get(key);
    if (prev) {
      prev.cables.push(desc);
      prev.label = `${prev.cables.length} cables`;
      prev.lengthMm = null;
      if (l.status === 'planned') prev.state = 'planned';
    } else
      pairs.set(key, {
        ...edge({
          id: `cab:${l.id}`,
          source: a.deviceId,
          target: b.deviceId,
          kind: 'cable',
          label: [desc, l.cableType].filter(Boolean).join(' · '),
          state: l.status === 'planned' ? 'planned' : 'installed',
          lengthMm: len,
          speedMbps: channelSpeed(a, b),
        }),
        cables: [desc],
      });
  }
  for (const { cables, ...e } of pairs.values()) edges.push({ ...e, via: cables.length > 1 ? cables : [] });
  return { nodes, edges, notes: [] };
}

function logical(snap: SiteSnapshot): Omit<MapGraph, 'siteId' | 'view'> {
  const nodes: MapNode[] = [INTERNET];
  const channels = allChannels(snap);
  // L2 fabric: routers, switches, APs, plus anything with a cabled trunk port (e.g. a hypervisor).
  const l2 = new Set(
    snap.devices.filter((d) => L2_TYPES.has(d.type) && d.status !== 'retired').map((d) => d.id),
  );
  for (const t of channels)
    if (t.from.iface.mode === 'trunk' && t.to!.iface.mode === 'trunk') {
      l2.add(t.from.device.id);
      l2.add(t.to!.device.id);
    }
  for (const d of snap.devices)
    if (l2.has(d.id) || WAN_TYPES.has(d.type)) nodes.push(deviceNode(snap, d, null));
  const vlans = [...snap.vlans].sort((a, b) => a.vid - b.vid);
  for (const v of vlans) {
    const subnets = snap.subnets.filter((x) => x.vlanId === v.id);
    nodes.push({
      ...groupNode(`vlan:${v.id}`, `${v.vid} ${v.name}`, {
        details: vlanDetails(snap, v)
          .slice(1)
          .filter((line) => !subnets.some((x) => x.cidr === line)),
        color: vlanColor(v.vid, v.color),
        vlanIds: [v.id],
      }),
      kind: 'vlan',
      sublabel: subnets.map((x) => x.cidr).join(', ') || 'no subnet',
    });
  }
  const present = new Set(nodes.map((n) => n.id));
  const edges: MapEdge[] = [...wanEdges(snap, present)];
  for (const v of vlans) {
    const gw = gatewayOf(snap, v);
    if (gw && present.has(gw.deviceId))
      edges.push(
        edge({
          id: `gw:${v.id}`,
          source: gw.deviceId,
          target: `vlan:${v.id}`,
          kind: 'route',
          label: gw.address ?? 'gateway',
          color: vlanColor(v.vid, v.color),
          vlanIds: [v.id],
        }),
      );
  }
  const vid = (id: string) => snap.vlan.get(id)?.vid;
  for (const t of channels) {
    if (!present.has(t.from.device.id) || !present.has(t.to!.device.id)) continue;
    const e = channelEdge(snap, t);
    const a = t.from.iface;
    const b = t.to!.iface;
    // Label with what actually crosses the link: VLANs carried at both ends.
    const both = [...carriedVlans(a)].filter((v) => carriedVlans(b).has(v));
    const native = a.nativeVlanId && a.nativeVlanId === b.nativeVlanId ? vid(a.nativeVlanId) : undefined;
    const tagged = both
      .filter((v) => v !== a.nativeVlanId)
      .map(vid)
      .filter((x): x is number => x != null)
      .sort((x, y) => x - y);
    e.label =
      [native != null ? `native ${native}` : null, tagged.length ? `tagged ${tagged.join(',')}` : null]
        .filter(Boolean)
        .join(' · ') || e.label;
    edges.push(e);
  }
  edges.push(...policyEdges(snap, (id) => `vlan:${id}`, present));
  return {
    nodes,
    edges,
    notes: ['Hosts are counted on their VLAN node; open Top-down or Physical to see each one.'],
  };
}

function iot(snap: SiteSnapshot): Omit<MapGraph, 'siteId' | 'view'> {
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  // Hubs: coordinators/border routers that aren't themselves paired to something. A paired
  // device that relays for others (a Zigbee plug) stays in its protocol group.
  const hubs = new Set<string>();
  for (const i of snap.iot)
    if (i.parentDeviceId && !snap.iotByDevice.get(i.parentDeviceId)?.parentDeviceId)
      hubs.add(i.parentDeviceId);
  for (const d of snap.devices)
    if (d.type === 'iot_hub' && !snap.iotByDevice.get(d.id)?.parentDeviceId) hubs.add(d.id);
  const relays = new Set(
    snap.iot.map((i) => i.parentDeviceId).filter((x): x is string => !!x && !hubs.has(x)),
  );
  const byProtocol = new Map<string, DeviceRow[]>();
  for (const i of snap.iot) {
    const d = snap.device.get(i.deviceId);
    if (!d || hubs.has(d.id)) continue;
    byProtocol.set(i.protocol, [...(byProtocol.get(i.protocol) ?? []), d]);
  }
  for (const id of hubs) {
    const d = snap.device.get(id);
    if (!d) continue;
    const n = deviceNode(snap, d, null);
    const children = snap.iot.filter((i) => i.parentDeviceId === id);
    n.badges.push(`${children.length} paired`);
    nodes.push(n);
  }
  for (const [protocol, list] of [...byProtocol.entries()].sort()) {
    const color = IOT_PROTOCOL_COLORS[protocol] ?? '#64748b';
    const live = list.filter((d) => d.status !== 'retired').length;
    nodes.push(
      groupNode(`proto:${protocol}`, PROTOCOL_LABELS[protocol] ?? protocol, {
        details: [`${live} device${live === 1 ? '' : 's'}`],
        color,
      }),
    );
    for (const d of list) {
      const i = snap.iotByDevice.get(d.id)!;
      const n = deviceNode(snap, d, `proto:${protocol}`, color);
      if (i.batteryPct != null) n.badges.push(`battery ${i.batteryPct}%`);
      if (i.cloudDependency === 'required') n.badges.push('cloud required');
      if (!i.localControl) n.badges.push('no local control');
      if (i.integration) n.sublabel = i.integration;
      nodes.push(n);
      if (relays.has(d.id)) n.badges.push('relays for others');
      if (i.parentDeviceId && snap.device.has(i.parentDeviceId))
        edges.push(
          edge({
            id: `mesh:${d.id}`,
            source: d.id,
            target: i.parentDeviceId,
            kind: 'mesh',
            label: PROTOCOL_LABELS[protocol] ?? protocol,
            color,
            state: d.status === 'planned' ? 'planned' : 'installed',
          }),
        );
    }
  }
  return {
    nodes,
    edges,
    notes: nodes.length ? [] : ['No IoT devices yet: add pairing details on a device’s IoT tab.'],
  };
}

/**
 * Overlay the radio links a mesh reports (Zigbee neighbours, Z-Wave routes, Thread links) on the
 * IoT view. Only links between two devices already on the map are drawn, and they don't steer the
 * layout: the plan's pairings decide where things sit, the radio links show how they really talk.
 */
export function addRadioLinks(graph: MapGraph, links: readonly PlanMeshLink[]): MapGraph {
  if (graph.view !== 'iot' || !links.length) return graph;
  const ids = new Set(graph.nodes.filter((n) => n.kind === 'device').map((n) => n.id));
  const extra = links
    .filter((l) => ids.has(l.aDeviceId) && ids.has(l.bDeviceId))
    .map((l) =>
      edge({
        id: `radio:${l.aDeviceId}:${l.bDeviceId}`,
        source: l.aDeviceId,
        target: l.bDeviceId,
        kind: 'radio',
        label: l.quality ?? PROTOCOL_LABELS[l.protocol] ?? l.protocol,
        color: IOT_PROTOCOL_COLORS[l.protocol] ?? null,
        layout: false,
      }),
    );
  return extra.length ? { ...graph, edges: [...graph.edges, ...extra] } : graph;
}

const BUILDERS: Record<MapView, (snap: SiteSnapshot) => Omit<MapGraph, 'siteId' | 'view'>> = {
  topdown,
  physical,
  logical,
  iot,
};

export function buildMapGraph(snap: SiteSnapshot, view: MapView): MapGraph {
  return { siteId: snap.siteId, view, ...BUILDERS[view](snap) };
}
