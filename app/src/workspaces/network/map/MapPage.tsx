/**
 * Network → Map (§7.1). The server sends a semantic graph per view; this page filters it,
 * collapses containers, lays it out with ELK, renders it with React Flow and exports it.
 *
 * State: the view, filters, overlay and path ends live in the URL (shareable); dragged positions
 * and collapsed containers are saved per site and view on the server (Editors), so everyone sees
 * the same arranged map. Overlays come from `registries.mapOverlays`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type NodeMouseHandler,
  type OnNodeDrag,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  ExternalLink,
  Network,
  Printer,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  DEVICE_TYPE_LABELS,
  MAP_VIEW_LABELS,
  MAP_VIEWS,
  collapseMapGraph,
  filterMapGraph,
  toDrawio,
  toMermaid,
  toSvg,
  type DeviceType,
  type LaidOutNode,
  type MapEdge,
  type MapFilter,
  type MapGraph,
  type MapLayout,
  type MapView,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { qk, useFloors, useMapGraph, useMapLayout, useRooms, useVlans } from '@/lib/queries';
import { registries, useRegistry, type MapHighlight } from '@/lib/registry';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Select } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Mono, PageHeader } from '@/components/common/common';
import { edgeTypes, nodeTypes, type MapRfEdge, type MapRfNode } from './elements';
import { PrintDialog as PresetPrintDialog } from '@/components/common/PrintDialog';
import { PAPER_SIZES, download, printSvg, slug, svgToPng, type PaperSize } from './exporting';
import { layoutMap, applySaved, type LayoutResult } from './layout';
import { registerMapOverlays } from './overlays';

registerMapOverlays();

/** Policy arrows default to on in the logical view (where they're the point) and off elsewhere. */
const showPolicy = (param: unknown, view: MapView) =>
  param === undefined || param === '' ? view === 'logical' : String(param) === '1';

const csv = (v: unknown) => (v ? String(v).split(',').filter(Boolean) : undefined);

export default function MapPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const view: MapView = MAP_VIEWS.includes(url.view as MapView) ? (url.view as MapView) : 'topdown';
  return (
    <div>
      <PageHeader
        title="Map"
        icon={Network}
        description="Your network from the internet down to each device. Drag to arrange (saved for everyone), collapse containers, filter, and export."
      />
      <Tabs
        value={view}
        onValueChange={(v) =>
          setUrl({ view: v === 'topdown' ? undefined : v, from: undefined, to: undefined })
        }
      >
        <TabsList className="mb-3">
          {MAP_VIEWS.map((v) => (
            <TabsTrigger key={v} value={v}>
              {MAP_VIEW_LABELS[v]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {siteId ? (
        <ReactFlowProvider key={`${siteId}:${view}`}>
          <MapWorkspace siteId={siteId} view={view} />
        </ReactFlowProvider>
      ) : null}
    </div>
  );
}

interface Laid {
  graph: MapGraph;
  boxes: LayoutResult;
}

function MapWorkspace({ siteId, view }: { siteId: string; view: MapView }) {
  const { can, site, share } = useApp();
  const canEdit = can('editor');
  const [url, setUrl] = useUrlState();
  const graphQ = useMapGraph(siteId, view);
  const layoutQ = useMapLayout(siteId, view);
  const qc = useQueryClient();
  const rf = useReactFlow<MapRfNode, MapRfEdge>();
  const navigate = useNavigate();

  // ---- saved layout (positions + collapsed), loaded once per site/view
  const positions = useRef<MapLayout['positions']>({});
  const [collapsed, setCollapsed] = useState<Set<string> | null>(null);
  const [relayout, setRelayout] = useState(0);
  useEffect(() => {
    if (layoutQ.data && collapsed === null) {
      positions.current = { ...layoutQ.data.positions };
      setCollapsed(new Set(layoutQ.data.collapsed));
    }
  }, [layoutQ.data, collapsed]);

  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [saveError, setSaveError] = useState<string | null>(null);
  const save = useCallback(
    (closed: Set<string>) => {
      const value: MapLayout = { positions: { ...positions.current }, collapsed: [...closed] };
      qc.setQueryData(qk.mapLayout(siteId, view), value);
      if (!canEdit) return;
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        api
          .put('/map/layout', { siteId, view, ...value })
          .then(() => setSaveError(null))
          .catch((e: unknown) => setSaveError(errorMessage(e)));
      }, 600);
    },
    [canEdit, qc, siteId, view],
  );
  useEffect(() => () => clearTimeout(saveTimer.current), []);

  // ---- filters (URL) → displayed graph
  const filter: MapFilter = useMemo(() => {
    const loc = String(url.loc ?? '');
    return {
      vlanIds: csv(url.vlan),
      deviceTypes: csv(url.type),
      roomIds: loc.startsWith('room:') ? [loc.slice(5)] : undefined,
      floorIds: loc.startsWith('floor:') ? [loc.slice(6)] : undefined,
      tags: csv(url.tag),
      showInactive: url.inactive === '1' || url.inactive === 1,
      hideEdgeKinds: showPolicy(url.policy, view) ? [] : ['policy'],
    };
  }, [url.vlan, url.type, url.loc, url.tag, url.inactive, url.policy, view]);
  const filtered = useMemo(
    () => (graphQ.data ? filterMapGraph(graphQ.data, filter) : null),
    [graphQ.data, filter],
  );
  const containers = useMemo(
    () => new Set((filtered?.nodes ?? []).map((n) => n.parentId).filter((p): p is string => !!p)),
    [filtered],
  );
  const displayed = useMemo(
    () => (filtered && collapsed ? collapseMapGraph(filtered, collapsed) : null),
    [filtered, collapsed],
  );

  // ---- layout (async, in the ELK worker); `laid` always pairs boxes with the graph they fit
  const [laid, setLaid] = useState<Laid | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const runId = useRef(0);
  useEffect(() => {
    if (!displayed || !collapsed) return;
    const id = ++runId.current;
    layoutMap(displayed, { positions: positions.current, collapsed: [...collapsed] }, collapsed)
      .then((boxes) => {
        if (id !== runId.current) return;
        setLayoutError(null);
        setLaid({ graph: displayed, boxes });
      })
      .catch((e: unknown) => id === runId.current && setLayoutError(errorMessage(e)));
  }, [displayed, collapsed, relayout]);
  const layingOut = !!displayed && laid?.graph !== displayed && !layoutError;

  // ---- overlays
  const overlays = useRegistry(registries.mapOverlays);
  const overlayId = String(url.overlay ?? '');
  const overlay = overlays.find((o) => o.id === overlayId && o.component);
  const [highlight, setHighlight] = useState<MapHighlight | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  // ---- React Flow nodes and edges
  const [nodes, setNodes, onNodesChange] = useNodesState<MapRfNode>([]);
  const toggle = useCallback(
    (id: string) =>
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        save(next);
        return next;
      }),
    [save],
  );

  useEffect(() => {
    if (!laid || !collapsed) return;
    const g = laid.graph;
    const depth = (id: string, d = 0): number => {
      const p = g.nodes.find((n) => n.id === id)?.parentId;
      return p && d < 32 ? depth(p, d + 1) : d;
    };
    const kids = new Set(g.nodes.map((n) => n.parentId).filter(Boolean));
    const dimOthers = !!highlight?.dimOthers;
    const ordered = [...g.nodes].sort((a, b) => depth(a.id) - depth(b.id));
    setNodes(
      ordered.map((n) => {
        const box = laid.boxes.get(n.id) ?? { x: 0, y: 0, width: 190, height: 56 };
        const isGroup = n.kind === 'group' || kids.has(n.id) || collapsed.has(n.id);
        const tone = highlight?.nodes?.[n.id];
        return {
          id: n.id,
          type:
            n.kind === 'internet'
              ? 'internet'
              : isGroup
                ? 'container'
                : n.kind === 'vlan'
                  ? 'vlan'
                  : 'device',
          position: { x: box.x, y: box.y },
          width: box.width,
          height: box.height,
          parentId: n.parentId ?? undefined,
          expandParent: true,
          draggable: canEdit,
          selected: n.id === selected,
          zIndex: isGroup ? depth(n.id) : 100 + depth(n.id),
          data: {
            node: n,
            collapsed: collapsed.has(n.id),
            container: containers.has(n.id) || collapsed.has(n.id),
            tone,
            dim: dimOthers && !tone,
            extraBadge: highlight?.badges?.[n.id],
            onToggle: toggle,
          },
        };
      }),
    );
  }, [laid, collapsed, containers, highlight, selected, canEdit, toggle, setNodes]);

  const edges: MapRfEdge[] = useMemo(() => {
    if (!laid) return [];
    const dimOthers = !!highlight?.dimOthers;
    return laid.graph.edges.map((e) => {
      const tone = highlight?.edges?.[e.id];
      const directed = e.kind === 'policy' || e.kind === 'route';
      const color = e.color ?? '#8b95a7';
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'floating',
        zIndex: tone ? 90 : 50,
        markerEnd: directed ? { type: MarkerType.ArrowClosed, color, width: 14, height: 14 } : undefined,
        data: { edge: e, label: e.label, tone, dim: dimOthers && !tone },
      };
    });
  }, [laid, highlight]);

  // Fit the view once per layout of a new graph (not after drags).
  // React Flow can only fit what it has measured, so wait until every node is initialized.
  const fittedFor = useRef<MapGraph | null>(null);
  const initialized = useNodesInitialized();
  useEffect(() => {
    if (!laid || !initialized || fittedFor.current === laid.graph) return;
    if (nodes.some((n) => !laid.boxes.has(n.id)) || nodes.length !== laid.graph.nodes.length) return;
    fittedFor.current = laid.graph;
    void rf.fitView({ padding: '32px', duration: 0 });
  }, [laid, initialized, nodes, rf]);

  const onDragStop: OnNodeDrag<MapRfNode> = useCallback(
    (_e, _node, dragged) => {
      if (!laid || !collapsed) return;
      const boxes: LayoutResult = new Map([...laid.boxes].map(([k, v]) => [k, { ...v }]));
      for (const d of dragged) {
        positions.current[d.id] = { x: Math.round(d.position.x), y: Math.round(d.position.y) };
      }
      applySaved(laid.graph, boxes, { positions: positions.current, collapsed: [] });
      setLaid({ graph: laid.graph, boxes });
      save(collapsed);
    },
    [laid, collapsed, save],
  );

  const onNodeClick: NodeMouseHandler<MapRfNode> = useCallback((_e, n) => setSelected(n.id), []);
  const onNodeDoubleClick: NodeMouseHandler<MapRfNode> = useCallback(
    (_e, n) => {
      const deviceId = n.data.node.deviceId;
      if (deviceId) void navigate({ to: '/inventory/devices/$deviceId', params: { deviceId } });
      else if (n.data.container) toggle(n.id);
    },
    [navigate, toggle],
  );

  // ---- actions
  const expandAll = () => {
    const next = new Set<string>();
    setCollapsed(next);
    save(next);
  };
  const collapseAll = () => {
    const next = new Set(containers);
    setCollapsed(next);
    save(next);
  };
  const resetLayout = () => {
    positions.current = {};
    fittedFor.current = null;
    setRelayout((n) => n + 1);
    save(collapsed ?? new Set());
  };

  // ---- export
  const title = `${site?.name ?? 'Network'} — ${MAP_VIEW_LABELS[view]} map`;
  const laidOut = useCallback(() => {
    if (!laid) return null;
    const byId = new Map(laid.graph.nodes.map((n) => [n.id, n]));
    const abs = (id: string): { x: number; y: number } => {
      const b = laid.boxes.get(id) ?? { x: 0, y: 0 };
      const p = byId.get(id)?.parentId;
      if (!p || !byId.has(p)) return { x: b.x, y: b.y };
      const pa = abs(p);
      return { x: pa.x + b.x, y: pa.y + b.y };
    };
    const out: LaidOutNode[] = laid.graph.nodes.map((n) => {
      const b = laid.boxes.get(n.id) ?? { x: 0, y: 0, width: 190, height: 56 };
      return { ...n, ...abs(n.id), width: b.width, height: b.height };
    });
    return { title, nodes: out, edges: laid.graph.edges };
  }, [laid, title]);

  const [printOpen, setPrintOpen] = useState(false);
  const [pendingPrint, setPendingPrint] = useState<PaperSize | 'pdf' | null>(null);
  const [pdfSvg, setPdfSvg] = useState<string | null>(null);
  useEffect(() => {
    // Printing expands everything first, then prints once that layout is ready.
    if (!pendingPrint || !laid || collapsed?.size || laid.graph !== displayed) return;
    const m = laidOut();
    if (m) {
      if (pendingPrint === 'pdf') setPdfSvg(toSvg(m, { theme: 'light' }));
      else printSvg(toSvg(m, { theme: 'light' }), title, pendingPrint);
    }
    setPendingPrint(null);
  }, [pendingPrint, laid, collapsed, displayed, laidOut, title]);

  const exportAs = async (kind: 'svg' | 'png' | 'drawio' | 'mermaid') => {
    const m = laidOut();
    if (!m) return;
    const base = slug(`${site?.name ?? 'network'}-${view}-map`);
    if (kind === 'mermaid') download(`${base}.mmd`, toMermaid(m), 'text/plain');
    else if (kind === 'drawio') download(`${base}.drawio`, toDrawio(m), 'application/xml');
    else if (kind === 'svg') download(`${base}.svg`, toSvg(m, { theme: 'light' }), 'image/svg+xml');
    else download(`${base}.png`, await svgToPng(toSvg(m, { theme: 'light' }), 2));
  };

  if (graphQ.error) return <ErrorBox error={graphQ.error} />;
  const selectedNode = laid?.graph.nodes.find((n) => n.id === selected) ?? null;

  return (
    <div className="space-y-3">
      <Toolbar siteId={siteId} view={view} graph={graphQ.data ?? null} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={expandAll} disabled={!collapsed?.size}>
          <ChevronsUpDown /> Expand all
        </Button>
        <Button size="sm" variant="secondary" onClick={collapseAll} disabled={!containers.size}>
          <ChevronsDownUp /> Collapse all
        </Button>
        {canEdit ? (
          <Button size="sm" variant="ghost" onClick={resetLayout}>
            <RotateCcw /> Auto-arrange
          </Button>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {layingOut ? <Spinner /> : null}
          {saveError ? <span className="text-xs text-danger">Layout not saved: {saveError}</span> : null}
          <Menu>
            <MenuTrigger asChild>
              <Button size="sm" variant="secondary" disabled={!laid}>
                <Download /> Export
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Image</MenuLabel>
              <MenuItem onSelect={() => void exportAs('svg')}>SVG</MenuItem>
              <MenuItem onSelect={() => void exportAs('png')}>PNG (2×)</MenuItem>
              <MenuSeparator />
              <MenuLabel>Diagram source</MenuLabel>
              <MenuItem onSelect={() => void exportAs('drawio')}>draw.io (.drawio)</MenuItem>
              <MenuItem onSelect={() => void exportAs('mermaid')}>Mermaid (.mmd)</MenuItem>
              <MenuSeparator />
              {/* Server-side PDF printing is a POST, which a share link may not make. */}
              {share ? null : (
                <MenuItem
                  onSelect={() => {
                    if (collapsed?.size) expandAll();
                    setPendingPrint('pdf');
                  }}
                >
                  <Printer /> Print to PDF…
                </MenuItem>
              )}
              <MenuItem onSelect={() => setPrintOpen(true)}>
                <Printer /> Print large format…
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>
      {graphQ.data?.notes.length ? <p className="text-xs text-muted">{graphQ.data.notes.join(' ')}</p> : null}
      {layoutError ? <ErrorBox error={new Error(`Layout failed: ${layoutError}`)} /> : null}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div
          data-testid="map-canvas"
          className="relative h-[calc(100dvh-23rem)] min-h-[480px] overflow-hidden rounded-lg border border-border bg-bg"
        >
          {!graphQ.data || !laid ? (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          ) : laid.graph.nodes.length <= 1 ? (
            <div className="p-6">
              <EmptyState title="Nothing to show" icon={Network}>
                {graphQ.data.nodes.length <= 1
                  ? 'Add devices and cable them in Inventory to see them here.'
                  : 'No devices match these filters.'}
              </EmptyState>
            </div>
          ) : (
            <ReactFlow<MapRfNode, MapRfEdge>
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onNodeDragStop={onDragStop}
              onNodeClick={onNodeClick}
              onNodeDoubleClick={onNodeDoubleClick}
              onPaneClick={() => setSelected(null)}
              nodesConnectable={false}
              edgesFocusable={false}
              deleteKeyCode={null}
              minZoom={0.05}
              maxZoom={2.5}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--hn-border)" />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                position="top-right"
                style={{ width: 150, height: 100 }}
                nodeColor={(n) => (n.data as MapRfNode['data']).node.color ?? 'var(--hn-muted)'}
                maskColor="rgb(0 0 0 / 0.35)"
                className="!bg-panel"
              />
            </ReactFlow>
          )}
        </div>

        <aside className="space-y-3">
          {selectedNode ? (
            <NodeDetails
              node={selectedNode}
              graph={laid!.graph}
              onClose={() => setSelected(null)}
              onPick={(id) => setSelected(id)}
            />
          ) : null}
          <Card>
            <CardHeader title="Overlays" />
            <div className="space-y-1 p-2">
              {overlays.map((o) => {
                const Icon = o.icon;
                const active = o.id === overlay?.id;
                return (
                  <button
                    key={o.id}
                    type="button"
                    disabled={!o.component}
                    aria-pressed={active}
                    title={o.description}
                    onClick={() =>
                      setUrl({ overlay: active ? undefined : o.id, from: undefined, to: undefined })
                    }
                    className={cn(
                      'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm',
                      active ? 'bg-accent/15 text-accent' : 'hover:bg-panel-2',
                      !o.component && 'cursor-not-allowed opacity-60 hover:bg-transparent',
                    )}
                  >
                    {Icon ? <Icon className="size-4 shrink-0" /> : null}
                    <span className="flex-1">{o.label}</span>
                    {o.phase ? <Badge>Phase {o.phase}</Badge> : null}
                  </button>
                );
              })}
            </div>
            {overlay?.component && laid ? (
              <div className="border-t border-border p-3">
                <overlay.component
                  siteId={siteId}
                  view={view}
                  graph={laid.graph}
                  setHighlight={setHighlight}
                />
              </div>
            ) : null}
          </Card>
          {laid ? <Legend graph={laid.graph} /> : null}
        </aside>
      </div>

      {pdfSvg ? (
        <PresetPrintDialog
          title={title}
          source={{ kind: 'svg', svg: () => pdfSvg }}
          onClose={() => setPdfSvg(null)}
        />
      ) : null}
      <Dialog open={printOpen} onOpenChange={setPrintOpen}>
        <PrintDialog
          collapsedCount={collapsed?.size ?? 0}
          onPrint={(paper) => {
            setPrintOpen(false);
            if (collapsed?.size) expandAll();
            setPendingPrint(paper);
          }}
        />
      </Dialog>
    </div>
  );
}

// ------------------------------------------------------------------------------------ toolbar

function Toolbar({ siteId, view, graph }: { siteId: string; view: MapView; graph: MapGraph | null }) {
  const [url, setUrl] = useUrlState();
  const vlans = useVlans(siteId);
  const floors = useFloors(siteId);
  const rooms = useRooms(siteId);
  const types = useMemo(
    () =>
      [...new Set((graph?.nodes ?? []).map((n) => n.deviceType).filter((t): t is string => !!t))].sort(
        (a, b) =>
          (DEVICE_TYPE_LABELS[a as DeviceType] ?? a).localeCompare(DEVICE_TYPE_LABELS[b as DeviceType] ?? b),
      ),
    [graph],
  );
  const tags = useMemo(() => [...new Set((graph?.nodes ?? []).flatMap((n) => n.tags))].sort(), [graph]);
  const active = ['vlan', 'type', 'loc', 'tag'].some((k) => url[k]) || url.inactive || url.policy;

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Select
        aria-label="Filter by VLAN"
        className="w-40"
        value={String(url.vlan ?? '')}
        onChange={(e) => setUrl({ vlan: e.target.value })}
      >
        <option value="">All VLANs</option>
        {(vlans.data ?? []).map((v) => (
          <option key={v.id} value={v.id}>
            {v.vid} {v.name}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Filter by type"
        className="w-40"
        value={String(url.type ?? '')}
        onChange={(e) => setUrl({ type: e.target.value })}
      >
        <option value="">All types</option>
        {types.map((t) => (
          <option key={t} value={t}>
            {DEVICE_TYPE_LABELS[t as DeviceType] ?? t}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Filter by location"
        className="w-44"
        value={String(url.loc ?? '')}
        onChange={(e) => setUrl({ loc: e.target.value })}
      >
        <option value="">All locations</option>
        {(floors.data ?? []).map((f) => (
          <optgroup key={f.id} label={f.name}>
            <option value={`floor:${f.id}`}>All of {f.name}</option>
            {(rooms.data ?? [])
              .filter((r) => r.floorId === f.id)
              .map((r) => (
                <option key={r.id} value={`room:${r.id}`}>
                  {r.name}
                </option>
              ))}
          </optgroup>
        ))}
      </Select>
      {tags.length ? (
        <Select
          aria-label="Filter by tag"
          className="w-36"
          value={String(url.tag ?? '')}
          onChange={(e) => setUrl({ tag: e.target.value })}
        >
          <option value="">All tags</option>
          {tags.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </Select>
      ) : null}
      <label className="flex items-center gap-1.5 text-muted">
        <Checkbox
          checked={showPolicy(url.policy, view)}
          onChange={(e) =>
            setUrl({
              policy: e.target.checked === (view === 'logical') ? undefined : e.target.checked ? '1' : '0',
            })
          }
        />
        Allowed inter-VLAN paths
      </label>
      <label className="flex items-center gap-1.5 text-muted">
        <Checkbox
          checked={url.inactive === '1' || url.inactive === 1}
          onChange={(e) => setUrl({ inactive: e.target.checked ? '1' : undefined })}
        />
        Spare &amp; retired
      </label>
      {active ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            setUrl({
              vlan: undefined,
              type: undefined,
              loc: undefined,
              tag: undefined,
              inactive: undefined,
              policy: undefined,
            })
          }
        >
          <X /> Clear
        </Button>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------ side panel

function NodeDetails({
  node,
  graph,
  onClose,
  onPick,
}: {
  node: MapGraph['nodes'][number];
  graph: MapGraph;
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const links = graph.edges.filter((e) => e.source === node.id || e.target === node.id);
  return (
    <Card data-testid="map-details">
      <CardHeader
        title={node.label}
        action={
          <button
            type="button"
            aria-label="Close details"
            onClick={onClose}
            className="text-muted hover:text-fg"
          >
            <X className="size-4" />
          </button>
        }
      />
      <div className="space-y-2 p-3 text-sm">
        {node.sublabel ? <Mono className="text-xs">{node.sublabel}</Mono> : null}
        {node.details.length ? (
          <ul className="space-y-0.5 font-mono text-xs text-muted">
            {node.details.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        ) : null}
        {node.badges.length ? (
          <div className="flex flex-wrap gap-1">
            {node.badges.map((b) => (
              <Badge key={b}>{b}</Badge>
            ))}
          </div>
        ) : null}
        {links.length ? (
          <div>
            <div className="mb-1 text-xs font-medium text-muted">Connections</div>
            <ul className="space-y-1 text-xs">
              {links.map((e) => {
                const other = byId.get(e.source === node.id ? e.target : e.source);
                return (
                  <li key={e.id}>
                    <button
                      type="button"
                      className="font-medium hover:text-accent"
                      onClick={() => other && onPick(other.id)}
                    >
                      {other?.label ?? '?'}
                    </button>{' '}
                    <span className="text-muted">
                      {EDGE_LABELS[e.kind]}
                      {e.label ? ` · ${e.label}` : ''}
                    </span>
                    {e.via.length ? (
                      <div className="pl-2 font-mono text-[10px] text-muted">via {e.via.join(', ')}</div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        {node.deviceId ? (
          <Link
            to="/inventory/devices/$deviceId"
            params={{ deviceId: node.deviceId }}
            className="inline-flex items-center gap-1 text-accent hover:underline"
          >
            Open device <ExternalLink className="size-3.5" />
          </Link>
        ) : null}
      </div>
    </Card>
  );
}

const EDGE_LABELS: Record<MapEdge['kind'], string> = {
  wan: 'WAN uplink',
  access: 'Access link',
  trunk: 'Trunk',
  cable: 'Cable',
  route: 'Gateway',
  policy: 'Allowed by policy',
  mesh: 'Mesh pairing',
  radio: 'Radio link (reported)',
};
const EDGE_SAMPLE: Record<MapEdge['kind'], { width: number; dash?: string; arrow?: boolean }> = {
  wan: { width: 2.5 },
  trunk: { width: 3 },
  access: { width: 1.5 },
  cable: { width: 1.5 },
  route: { width: 1.5, dash: '2 4', arrow: true },
  policy: { width: 1.5, dash: '6 4', arrow: true },
  mesh: { width: 1.5, dash: '4 3' },
  radio: { width: 1, dash: '1 3' },
};

function Legend({ graph }: { graph: MapGraph }) {
  const kinds = [...new Set(graph.edges.map((e) => e.kind))];
  const colored = graph.nodes.filter((n) => n.kind !== 'device' && n.color && n.parentId === null);
  return (
    <Card>
      <CardHeader title="Legend" />
      <div className="space-y-1.5 p-3 text-xs">
        {kinds.map((k) => {
          const s = EDGE_SAMPLE[k];
          return (
            <div key={k} className="flex items-center gap-2">
              <svg width="36" height="10" aria-hidden>
                <line
                  x1="2"
                  y1="5"
                  x2={s.arrow ? 28 : 34}
                  y2="5"
                  stroke="var(--hn-muted)"
                  strokeWidth={s.width}
                  strokeDasharray={s.dash}
                />
                {s.arrow ? <path d="M28,1 L35,5 L28,9 z" fill="var(--hn-muted)" /> : null}
              </svg>
              {EDGE_LABELS[k]}
            </div>
          );
        })}
        <div className="flex items-center gap-2">
          <svg width="36" height="10" aria-hidden>
            <line
              x1="2"
              y1="5"
              x2="34"
              y2="5"
              stroke="var(--hn-muted)"
              strokeWidth="1.5"
              strokeDasharray="6 4"
            />
          </svg>
          Planned (any kind)
        </div>
        {colored.length ? (
          <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-border pt-2">
            {colored.map((n) => (
              <span key={n.id} className="flex items-center gap-1">
                <span className="size-2.5 rounded-sm" style={{ background: n.color! }} />
                {n.label}
              </span>
            ))}
          </div>
        ) : null}
        <p className="border-t border-border pt-2 text-muted">
          Click for details · double-click a device to open it · drag to arrange
        </p>
      </div>
    </Card>
  );
}

function PrintDialog({
  collapsedCount,
  onPrint,
}: {
  collapsedCount: number;
  onPrint: (p: PaperSize) => void;
}) {
  const [paper, setPaper] = useState<PaperSize>('A1');
  return (
    <DialogContent
      title="Print large format"
      description="Prints the whole map on one landscape sheet, for a plotter or print shop."
      footer={
        <Button onClick={() => onPrint(paper)}>
          <Printer /> Print
        </Button>
      }
    >
      <label className="block text-sm">
        <span className="text-xs text-muted">Paper</span>
        <Select value={paper} onChange={(e) => setPaper(e.target.value as PaperSize)}>
          {Object.entries(PAPER_SIZES).map(([k, v]) => (
            <option key={k} value={k}>
              {k} ({v.replace(' ', ' × ')})
            </option>
          ))}
        </Select>
      </label>
      {collapsedCount ? (
        <p className="mt-2 text-sm text-muted">
          {collapsedCount} collapsed container{collapsedCount === 1 ? '' : 's'} will be expanded first.
        </p>
      ) : null}
    </DialogContent>
  );
}
