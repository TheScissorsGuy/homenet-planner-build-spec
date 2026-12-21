/**
 * The network map's graph model (Phase 3). The server builds a semantic graph per view (what is
 * connected to what, and why); the browser filters it, collapses containers, lays it out with
 * ELK and renders it. Everything here is pure, so filters, collapsing and path finding behave the
 * same in tests, the UI and the exporters.
 */

export const MAP_VIEWS = ['topdown', 'physical', 'logical', 'iot'] as const;
export type MapView = (typeof MAP_VIEWS)[number];

export const MAP_VIEW_LABELS: Record<MapView, string> = {
  topdown: 'Top-down',
  physical: 'Physical',
  logical: 'Logical L2/L3',
  iot: 'IoT mesh',
};

export type MapNodeKind =
  /** The internet cloud at the top of the top-down view. */
  | 'internet'
  | 'device'
  /** A container: a VLAN (top-down), a room or rack (physical), a protocol group (IoT). */
  | 'group'
  /** A VLAN/subnet as a single node (logical view). */
  | 'vlan';

export interface MapNode {
  /** Device id, or a prefixed id such as `vlan:<id>`, `room:<id>`, `internet`. */
  id: string;
  kind: MapNodeKind;
  label: string;
  /** A second line: hostname, CIDR, model … */
  sublabel: string | null;
  /** Containing group, if any. Containers can nest (room → rack). */
  parentId: string | null;
  /** Header lines for containers (VLAN ID, CIDR, gateway, DHCP range, device count). */
  details: string[];
  /** Small tags shown on the node: "PoE 30 W", "+3 mesh", "cloud required". */
  badges: string[];
  color: string | null;
  /** For devices: the device id, type and status (links, icons, filters). */
  deviceId: string | null;
  deviceType: string | null;
  status: string | null;
  // ---- filter attributes ----
  vlanIds: string[];
  roomId: string | null;
  floorId: string | null;
  tags: string[];
}

export type MapEdgeKind =
  /** Internet ↔ modem/router. */
  | 'wan'
  /** A cable channel between two active ports (through any patch panels). */
  | 'access'
  | 'trunk'
  /** One physical cable segment (physical view, may end at a patch panel). */
  | 'cable'
  /** Router/firewall is the gateway of a VLAN. */
  | 'route'
  /** Inter-VLAN traffic the policy allows (allow or limited). */
  | 'policy'
  /** IoT pairing (Zigbee/Thread/Z-Wave/BLE …). */
  | 'mesh'
  /** A radio link the mesh itself reports (Zigbee neighbours, Z-Wave routes, Thread links). */
  | 'radio';

export interface MapEdge {
  id: string;
  source: string;
  target: string;
  kind: MapEdgeKind;
  label: string | null;
  /** installed, planned (dashed) or dark (ends at an empty jack). */
  state: 'installed' | 'planned' | 'dark';
  color: string | null;
  /** policy edges: allow or limited. */
  action: 'allow' | 'limited' | null;
  /** VLANs carried (trunk/access) — used by the VLAN filter. */
  vlanIds: string[];
  speedMbps: number | null;
  lengthMm: number | null;
  /** Patch panels / wall plates crossed, e.g. ["pp-01 03", "wp-office A"]. */
  via: string[];
  /** Edges that shouldn't influence the layout (policy arrows would tangle it). */
  layout: boolean;
}

export interface MapGraph {
  siteId: string;
  view: MapView;
  nodes: MapNode[];
  edges: MapEdge[];
  /** Short notes about what was left out ("3 mesh devices are on the IoT mesh view"). */
  notes: string[];
}

/** Saved per site and view: dragged positions (relative to the parent container) and collapsed groups. */
export interface MapLayout {
  positions: Record<string, { x: number; y: number }>;
  collapsed: string[];
}

export interface MapFilter {
  vlanIds?: string[];
  deviceTypes?: string[];
  roomIds?: string[];
  floorIds?: string[];
  tags?: string[];
  /** Include retired and spare devices (hidden by default: they aren't part of the running network). */
  showInactive?: boolean;
  /** Edge kinds to hide, e.g. policy arrows. */
  hideEdgeKinds?: MapEdgeKind[];
}

const any = <T>(list: T[] | undefined): list is T[] => !!list && list.length > 0;

/** True for nodes that hold other nodes. */
export const isContainer = (g: MapGraph, id: string): boolean => g.nodes.some((n) => n.parentId === id);

/**
 * Apply filters. Devices that don't match are dropped, then edges whose ends are gone, then
 * containers left empty (unless the container itself is what the filter selected, e.g. a VLAN).
 */
export function filterMapGraph(g: MapGraph, f: MapFilter): MapGraph {
  const deviceOk = (n: MapNode) =>
    (f.showInactive || (n.status !== 'retired' && n.status !== 'spare')) &&
    (!any(f.vlanIds) || n.vlanIds.some((v) => f.vlanIds!.includes(v))) &&
    (!any(f.deviceTypes) || (n.deviceType != null && f.deviceTypes.includes(n.deviceType))) &&
    (!any(f.roomIds) || (n.roomId != null && f.roomIds.includes(n.roomId))) &&
    (!any(f.floorIds) || (n.floorId != null && f.floorIds.includes(n.floorId))) &&
    (!any(f.tags) || n.tags.some((t) => f.tags!.includes(t)));
  // A VLAN node/container passes the VLAN filter on its own id; other filters don't apply to it.
  const vlanNodeOk = (n: MapNode) => !any(f.vlanIds) || n.vlanIds.some((v) => f.vlanIds!.includes(v));

  const keep = new Set(
    g.nodes
      .filter((n) =>
        n.kind === 'device' ? deviceOk(n) : n.kind === 'vlan' ? vlanNodeOk(n) : n.kind === 'internet',
      )
      .map((n) => n.id),
  );
  // Keep the chain of containers above every kept node.
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const id of [...keep]) {
    let p = byId.get(id)?.parentId;
    while (p && !keep.has(p)) {
      keep.add(p);
      p = byId.get(p)?.parentId;
    }
  }
  // Groups that hold nothing are dropped, repeating so a room emptied of racks goes too. A VLAN
  // container stays when the VLAN filter names it, or when it was empty to begin with and no
  // device filter is active (an unused VLAN is still part of the plan).
  const deviceFilter = any(f.deviceTypes) || any(f.roomIds) || any(f.floorIds) || any(f.tags);
  const hadChildren = new Set(g.nodes.map((n) => n.parentId).filter((p): p is string => !!p));
  for (const n of g.nodes) {
    if (n.kind !== 'group' || !n.vlanIds.length) continue;
    const named = any(f.vlanIds) && vlanNodeOk(n);
    if (named || (!hadChildren.has(n.id) && !deviceFilter && vlanNodeOk(n))) keep.add(n.id);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const id of keep) {
      const n = byId.get(id)!;
      if (n.kind !== 'group') continue;
      const hasChild = g.nodes.some((c) => c.parentId === id && keep.has(c.id));
      const named = any(f.vlanIds) && n.vlanIds.some((v) => f.vlanIds!.includes(v));
      const unused = !hadChildren.has(id) && !deviceFilter && n.vlanIds.length > 0;
      if (!hasChild && !named && !unused) {
        keep.delete(id);
        changed = true;
      }
    }
  }
  const nodes = g.nodes.filter((n) => keep.has(n.id));
  const edges = g.edges.filter(
    (e) =>
      keep.has(e.source) &&
      keep.has(e.target) &&
      !f.hideEdgeKinds?.includes(e.kind) &&
      // A VLAN filter also hides trunks/access links that carry none of the chosen VLANs.
      (!any(f.vlanIds) || !e.vlanIds.length || e.vlanIds.some((v) => f.vlanIds!.includes(v))),
  );
  return { ...g, nodes, edges };
}

/**
 * Collapse containers: their descendants are hidden and edges to them are re-pointed at the
 * (outermost) collapsed container. Parallel edges that result are merged, keeping a count.
 */
export function collapseMapGraph(g: MapGraph, collapsed: Iterable<string>): MapGraph {
  const closed = new Set(collapsed);
  if (!closed.size) return g;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  /** The outermost collapsed ancestor of a node (or the node itself if it's visible). */
  const visible = (id: string): string => {
    let out = id;
    let p = byId.get(id)?.parentId ?? null;
    while (p) {
      if (closed.has(p)) out = p;
      p = byId.get(p)?.parentId ?? null;
    }
    return out;
  };
  const nodes = g.nodes
    .filter((n) => visible(n.id) === n.id)
    .map((n) => {
      if (!closed.has(n.id)) return n;
      const hidden = g.nodes.filter(
        (c) => c.kind === 'device' && visible(c.id) === n.id && c.id !== n.id,
      ).length;
      return { ...n, badges: [...n.badges, `${hidden} hidden`] };
    });
  const merged = new Map<string, MapEdge & { count: number }>();
  for (const e of g.edges) {
    const source = visible(e.source);
    const target = visible(e.target);
    if (source === target) continue;
    const key = [e.kind, ...[source, target].sort()].join('|');
    const prev = merged.get(key);
    if (prev) {
      prev.count++;
      prev.label = `${prev.count} links`;
      prev.vlanIds = [...new Set([...prev.vlanIds, ...e.vlanIds])];
    } else merged.set(key, { ...e, id: e.id, source, target, count: 1 });
  }
  const edges = [...merged.values()].map(({ count: _count, ...e }) => e);
  return { ...g, nodes, edges };
}

/** Edge kinds that are real connections (the path overlay ignores policy and gateway arrows). */
export const CONNECTION_EDGE_KINDS: readonly MapEdgeKind[] = ['wan', 'access', 'trunk', 'cable', 'mesh'];

/**
 * Shortest path between two nodes over connection edges (breadth-first, undirected), as the
 * planned route a packet's cable path would take. Null when they aren't connected.
 */
export function findMapPath(
  g: MapGraph,
  from: string,
  to: string,
  kinds: readonly MapEdgeKind[] = CONNECTION_EDGE_KINDS,
): { nodes: string[]; edges: string[] } | null {
  if (from === to) return { nodes: [from], edges: [] };
  const adj = new Map<string, Array<{ to: string; edge: string }>>();
  for (const e of g.edges) {
    if (!kinds.includes(e.kind)) continue;
    (adj.get(e.source) ?? adj.set(e.source, []).get(e.source)!).push({ to: e.target, edge: e.id });
    (adj.get(e.target) ?? adj.set(e.target, []).get(e.target)!).push({ to: e.source, edge: e.id });
  }
  const prev = new Map<string, { node: string; edge: string }>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const cur = queue.shift()!;
    for (const step of adj.get(cur) ?? []) {
      if (seen.has(step.to)) continue;
      seen.add(step.to);
      prev.set(step.to, { node: cur, edge: step.edge });
      if (step.to === to) {
        const nodes = [to];
        const edges: string[] = [];
        let at = to;
        while (at !== from) {
          const p = prev.get(at)!;
          edges.unshift(p.edge);
          nodes.unshift(p.node);
          at = p.node;
        }
        return { nodes, edges };
      }
      queue.push(step.to);
    }
  }
  return null;
}
