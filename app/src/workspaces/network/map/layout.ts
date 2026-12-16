/**
 * Auto-layout with ELK (layered, top to bottom), run in a Web Worker so a big map never blocks
 * the UI. The worker script ships with the app (Vite emits it as an asset), so nothing is
 * fetched from outside. Containers are laid out together with their children
 * (`INCLUDE_CHILDREN`), then saved manual positions are applied on top and containers grow to
 * fit whatever was dragged into them.
 */
import ELK, { type ElkExtendedEdge, type ElkNode } from 'elkjs/lib/elk-api.js';
import elkWorkerUrl from 'elkjs/lib/elk-worker.min.js?url';
import type { MapGraph, MapLayout, MapNode } from '@homenet/shared';

let elk: InstanceType<typeof ELK> | null = null;
const engine = () => (elk ??= new ELK({ workerUrl: elkWorkerUrl }));

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Positions relative to the parent container (what React Flow wants) plus each box's size. */
export type LayoutResult = Map<string, Box>;

// Sizes are fixed per kind so the layout doesn't depend on the DOM having been measured.
export const DEVICE_W = 190;
export const GROUP_HEADER = 58;
const GROUP_PAD = 16;
const GROUP_MIN_W = 260;

export function leafSize(n: MapNode, collapsed: boolean): { width: number; height: number } {
  if (n.kind === 'internet') return { width: 150, height: 64 };
  if (collapsed || n.kind === 'group') return { width: GROUP_MIN_W, height: GROUP_HEADER + 34 };
  if (n.kind === 'vlan') return { width: 220, height: 50 + Math.min(n.details.length, 4) * 15 };
  return { width: DEVICE_W, height: n.badges.length ? 74 : 56 };
}

export async function layoutMap(
  g: MapGraph,
  saved: MapLayout,
  collapsed: Set<string>,
): Promise<LayoutResult> {
  const children = new Map<string | null, MapNode[]>();
  const ids = new Set(g.nodes.map((n) => n.id));
  for (const n of g.nodes) {
    const p = n.parentId && ids.has(n.parentId) ? n.parentId : null;
    children.set(p, [...(children.get(p) ?? []), n]);
  }
  const toElk = (n: MapNode): ElkNode => {
    const kids = children.get(n.id);
    if (kids?.length) {
      return {
        id: n.id,
        layoutOptions: {
          'elk.padding': `[top=${GROUP_HEADER},left=${GROUP_PAD},bottom=${GROUP_PAD},right=${GROUP_PAD}]`,
          'elk.nodeSize.constraints': 'MINIMUM_SIZE',
          'elk.nodeSize.minimum': `(${GROUP_MIN_W},${GROUP_HEADER + 40})`,
        },
        children: kids.map(toElk),
      };
    }
    return { id: n.id, ...leafSize(n, collapsed.has(n.id)) };
  };
  const edges: ElkExtendedEdge[] = g.edges
    .filter((e) => e.layout && e.source !== e.target)
    // Mesh pairings point child → hub; reversed for layout so hubs sit above what pairs to them.
    .map((e) =>
      e.kind === 'mesh'
        ? { id: e.id, sources: [e.target], targets: [e.source] }
        : { id: e.id, sources: [e.source], targets: [e.target] },
    );
  const root: ElkNode = {
    id: '__root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.spacing.nodeNode': '28',
      'elk.layered.spacing.nodeNodeBetweenLayers': '56',
      'elk.spacing.componentComponent': '48',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    },
    children: (children.get(null) ?? []).map(toElk),
    edges,
  };
  const out = await engine().layout(root);

  const result: LayoutResult = new Map();
  const walk = (n: ElkNode) => {
    for (const c of n.children ?? []) {
      result.set(c.id, { x: c.x ?? 0, y: c.y ?? 0, width: c.width ?? DEVICE_W, height: c.height ?? 56 });
      walk(c);
    }
  };
  walk(out);
  applySaved(g, result, saved);
  return result;
}

/** Put dragged nodes back where the user left them, then grow containers to fit (innermost first). */
export function applySaved(g: MapGraph, result: LayoutResult, saved: MapLayout): void {
  for (const [id, p] of Object.entries(saved.positions)) {
    const box = result.get(id);
    if (box) Object.assign(box, { x: p.x, y: p.y });
  }
  const parentOf = new Map(g.nodes.map((n) => [n.id, n.parentId]));
  const depth = (id: string) => {
    let d = 0;
    for (let p = parentOf.get(id); p && d < 32; p = parentOf.get(p)) d++;
    return d;
  };
  const groups = [
    ...new Set(g.nodes.map((n) => n.parentId).filter((p): p is string => !!p && result.has(p))),
  ];
  groups.sort((a, b) => depth(b) - depth(a));
  for (const gid of groups) {
    const box = result.get(gid)!;
    for (const n of g.nodes) {
      if (n.parentId !== gid) continue;
      const c = result.get(n.id);
      if (!c) continue;
      box.width = Math.max(box.width, c.x + c.width + GROUP_PAD);
      box.height = Math.max(box.height, c.y + c.height + GROUP_PAD);
    }
  }
}
