/**
 * React Flow node and edge renderers for the map. Nodes carry the semantic MapNode in `data`;
 * edges are "floating": a straight line between the two boxes' borders, so the layout never
 * has to pick handle sides and lines stay readable whichever way a node is dragged.
 */
import { memo, type CSSProperties } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  useInternalNode,
  useViewportStore,
  type Edge,
  type EdgeProps,
  type InternalNode,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { ChevronDown, ChevronRight, Cloud } from 'lucide-react';
import type { MapEdge, MapNode } from '@homenet/shared';
import type { MapTone } from '@/lib/registry';
import { cn } from '@/lib/utils';
import { DeviceIcon } from '@/components/common/common';

export interface MapNodeData extends Record<string, unknown> {
  node: MapNode;
  collapsed: boolean;
  /** Has children (expanded or not): shows the collapse toggle. */
  container: boolean;
  tone?: MapTone;
  dim?: boolean;
  extraBadge?: string;
  onToggle?: (id: string) => void;
}
export type MapRfNode = Node<MapNodeData>;

export interface MapEdgeData extends Record<string, unknown> {
  edge: MapEdge;
  label: string | null;
  tone?: MapTone;
  dim?: boolean;
}
export type MapRfEdge = Edge<MapEdgeData>;

const TONE_RING: Record<MapTone, string> = {
  ok: 'ring-2 ring-ok',
  warn: 'ring-2 ring-warn',
  danger: 'ring-2 ring-danger',
  info: 'ring-2 ring-info',
  path: 'ring-2 ring-accent shadow-[0_0_14px_var(--hn-accent)]',
};
const TONE_STROKE: Record<MapTone, string> = {
  ok: '#22c55e',
  warn: '#f59e0b',
  danger: '#ef4444',
  info: '#38bdf8',
  path: 'var(--hn-accent)',
};

/** Invisible, non-connectable handles: React Flow needs them to draw edges. */
function Anchors() {
  const style: CSSProperties = { opacity: 0, pointerEvents: 'none', top: '50%', left: '50%' };
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} style={style} />
      <Handle type="source" position={Position.Bottom} isConnectable={false} style={style} />
    </>
  );
}

function Badges({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {list.map((b) => (
        <span
          key={b}
          className="rounded bg-panel-2 px-1 py-px text-[10px] leading-tight text-muted ring-1 ring-border"
        >
          {b}
        </span>
      ))}
    </div>
  );
}

export const DeviceNode = memo(function DeviceNode({ data, selected }: NodeProps<MapRfNode>) {
  const n = data.node;
  const badges = data.extraBadge ? [data.extraBadge, ...n.badges] : n.badges;
  return (
    <div
      data-testid="map-node"
      data-node={n.label}
      className={cn(
        'h-full w-full overflow-hidden rounded-md border bg-panel px-2.5 py-1.5 text-left shadow-sm transition-opacity',
        n.status === 'planned' ? 'border-dashed' : '',
        selected ? 'ring-2 ring-accent' : data.tone ? TONE_RING[data.tone] : '',
        data.dim ? 'opacity-25' : '',
      )}
      style={{ borderColor: n.color ?? 'var(--hn-border)', borderLeftWidth: 4 }}
    >
      <Anchors />
      <div className="flex items-center gap-1.5">
        <DeviceIcon type={n.deviceType ?? ''} className="size-3.5 shrink-0" />
        <span className="truncate text-xs font-semibold">{n.label}</span>
      </div>
      {n.sublabel ? <div className="truncate font-mono text-[10px] text-muted">{n.sublabel}</div> : null}
      <Badges list={badges} />
    </div>
  );
});

export const InternetNode = memo(function InternetNode({ data, selected }: NodeProps<MapRfNode>) {
  return (
    <div
      data-testid="map-node"
      data-node={data.node.label}
      className={cn(
        'flex h-full w-full items-center justify-center gap-2 rounded-[50%] border border-info/70 bg-panel text-sm font-semibold',
        selected ? 'ring-2 ring-accent' : data.tone ? TONE_RING[data.tone] : '',
        data.dim ? 'opacity-25' : '',
      )}
    >
      <Anchors />
      <Cloud className="size-4 text-info" />
      {data.node.label}
    </div>
  );
});

/** A VLAN as a single node (logical view). */
export const VlanNode = memo(function VlanNode({ data, selected }: NodeProps<MapRfNode>) {
  const n = data.node;
  return (
    <div
      data-testid="map-node"
      data-node={n.label}
      className={cn(
        'h-full w-full overflow-hidden rounded-lg border-2 bg-panel px-2.5 py-1.5',
        selected ? 'ring-2 ring-accent' : data.tone ? TONE_RING[data.tone] : '',
        data.dim ? 'opacity-25' : '',
      )}
      style={{ borderColor: n.color ?? 'var(--hn-border)' }}
    >
      <Anchors />
      <div className="truncate text-xs font-semibold">{n.label}</div>
      {n.sublabel ? <div className="truncate font-mono text-[10px]">{n.sublabel}</div> : null}
      {n.details.slice(0, 4).map((d) => (
        <div key={d} className="truncate font-mono text-[10px] text-muted">
          {d}
        </div>
      ))}
    </div>
  );
});

/** A container: VLAN (top-down), room/rack (physical), protocol (IoT). Collapsible. */
export const GroupNode = memo(function GroupNode({ id, data, selected }: NodeProps<MapRfNode>) {
  const n = data.node;
  const color = n.color ?? '#64748b';
  const badges = data.extraBadge ? [data.extraBadge, ...n.badges] : n.badges;
  return (
    <div
      data-testid="map-group"
      data-node={n.label}
      className={cn(
        'h-full w-full rounded-xl border transition-opacity',
        selected ? 'ring-2 ring-accent' : data.tone ? TONE_RING[data.tone] : '',
        data.dim ? 'opacity-40' : '',
      )}
      style={{ borderColor: `${color}b3`, background: `${color}14` }}
    >
      <Anchors />
      <div className="flex items-start gap-1 px-2.5 pt-2">
        {data.container ? (
          <button
            type="button"
            className="nodrag -ml-1 rounded p-0.5 text-muted hover:bg-panel-2 hover:text-fg"
            aria-label={data.collapsed ? `Expand ${n.label}` : `Collapse ${n.label}`}
            aria-expanded={!data.collapsed}
            onClick={(e) => {
              e.stopPropagation();
              data.onToggle?.(id);
            }}
          >
            {data.collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </button>
        ) : null}
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold" style={{ color }}>
            {n.label}
          </div>
          {n.details.length ? (
            <div className="line-clamp-2 font-mono text-[10px] leading-snug text-muted">
              {n.details.join(' · ')}
            </div>
          ) : null}
          <Badges list={badges} />
        </div>
      </div>
    </div>
  );
});

export const nodeTypes = { device: DeviceNode, internet: InternetNode, vlan: VlanNode, container: GroupNode };

// ------------------------------------------------------------------------------------ edges

function center(n: InternalNode) {
  const w = n.measured.width ?? 0;
  const h = n.measured.height ?? 0;
  return { x: n.internals.positionAbsolute.x + w / 2, y: n.internals.positionAbsolute.y + h / 2, w, h };
}

/** Where the line from a box's centre towards (tx, ty) leaves the box. */
function border(n: InternalNode, tx: number, ty: number) {
  const c = center(n);
  const dx = tx - c.x;
  const dy = ty - c.y;
  if (!dx && !dy) return c;
  const sx = dx ? c.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy ? c.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

/**
 * The visible part of the line between two boxes. When one box contains the other (a gateway
 * arrow into its VLAN container), the line ends at the container's top edge instead.
 */
export function edgeEnds(a: InternalNode, b: InternalNode) {
  const ca = center(a);
  const cb = center(b);
  return { s: border(a, cb.x, cb.y), t: border(b, ca.x, ca.y) };
}

const STROKE: Record<MapEdge['kind'], { width: number; dash?: string }> = {
  wan: { width: 2.5 },
  access: { width: 1.5 },
  trunk: { width: 3 },
  cable: { width: 1.5 },
  route: { width: 1.5, dash: '2 4' },
  policy: { width: 1.5, dash: '6 4' },
  mesh: { width: 1.5, dash: '4 3' },
  radio: { width: 1, dash: '1 3' },
};

export const FloatingEdge = memo(function FloatingEdge({
  id,
  source,
  target,
  data,
  markerEnd,
  selected,
}: EdgeProps<MapRfEdge>) {
  const a = useInternalNode(source);
  const b = useInternalNode(target);
  // Labels only once they're readable; highlighted edges (a path) always show theirs.
  const readable = useViewportStore((s) => s.transform[2] >= 0.7);
  if (!a || !b || !data) return null;
  const e = data.edge;
  const { s, t } = edgeEnds(a, b);
  const st = STROKE[e.kind];
  const color = data.tone ? TONE_STROKE[data.tone] : (e.color ?? 'var(--hn-muted)');
  const dash = e.state !== 'installed' ? '6 4' : st.dash;
  const path = `M ${s.x},${s.y} L ${t.x},${t.y}`;
  const lx = (s.x + t.x) / 2;
  const ly = (s.y + t.y) / 2;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={12}
        style={{
          stroke: color,
          strokeWidth: st.width + (selected || data.tone ? 1 : 0),
          strokeDasharray: dash,
          opacity: data.dim ? 0.12 : e.kind === 'policy' ? 0.75 : 1,
        }}
      />
      {data.label && !data.dim && (readable || data.tone) ? (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-none absolute rounded bg-bg/90 px-1 font-mono text-[9px] leading-tight text-muted"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});

export const edgeTypes = { floating: FloatingEdge };
