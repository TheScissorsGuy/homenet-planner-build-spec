/**
 * The Plan tab: floor switcher, toolbar, layers, palette, canvas and inspector. Canvas gestures
 * arrive as actions and become API calls here; after each write the plan is refetched (and other
 * tabs refresh over the live socket), so the canvas always shows what the server computed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Image as ImageIcon, MousePointer2, Printer, Settings2, Wifi, Cctv } from 'lucide-react';
import {
  dist,
  displayToMm,
  lengthUnitLabel,
  mmToDisplay,
  projectOnSegment,
  round,
  WALL_MATERIAL_LABELS,
  WALL_MATERIALS,
  type FloorPlan,
  type Point,
  type WallMaterial,
  type WifiBand,
  WIFI_BANDS,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { FLOORPLAN_KEYS, useApiMutation, useWifi } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Tip,
} from '@/components/ui/menu';
import { ErrorBox } from '@/components/common/common';
import { PAPER_SIZES, download, printSvg, svgToPng, type PaperSize } from '../../network/map/exporting';
import { PlanCanvas, type CableDraft, type CanvasAction } from './PlanCanvas';
import { Inspector } from './Inspector';
import { HeatmapPanel, MoveArrows, ReadingMarkers, useHeatmap } from './WifiHeatmap';
import { CameraOverlay, useCameraLayer } from './CameraLayer';
import { Palette as PlacePalette } from './Palette';
import { PlanDialogs, type PlanDialog } from './Dialogs';
import { CablingSettingsDialog } from './CablingSettings';
import { exportPlanSvg } from './exporting';
import { PrintDialog } from '@/components/common/PrintDialog';
import { useImageSize } from './trace';
import {
  ALL_LAYERS,
  floorView,
  LAYERS,
  PALETTES,
  parseSel,
  selKey,
  TOOLS,
  type LayerId,
  type Sel,
  type ToolId,
} from './model';
import { ToolIcon } from './icons';
import { withBase } from '@/lib/base';

const LAYER_KEY = 'hn.plan.layers';
const initialLayers = (): Set<LayerId> => {
  try {
    const v = JSON.parse(localStorage.getItem(LAYER_KEY) ?? 'null') as LayerId[] | null;
    if (Array.isArray(v)) return new Set(v.filter((l) => ALL_LAYERS.includes(l)));
  } catch {
    /* fall through */
  }
  return new Set(ALL_LAYERS);
};

export function PlanTab({ plan, siteId }: { plan: FloorPlan; siteId: string }) {
  const { units, can, display, share } = useApp();
  const editable = can('editor');
  const [url, setUrl] = useUrlState();
  const floors = useMemo(() => [...plan.floors].sort((a, b) => a.level - b.level), [plan.floors]);
  const floorId = floors.some((f) => f.id === url.floor)
    ? String(url.floor)
    : (floors.find((f) => f.level === 0) ?? floors[0]!).id;
  const v = useMemo(() => floorView(plan, floorId), [plan, floorId])!;
  const sel = parseSel(url.sel);
  const setSel = useCallback((s: Sel | null) => setUrl({ sel: selKey(s) }), [setUrl]);

  const [tool, setTool] = useState<ToolId>('select');
  const [printing, setPrinting] = useState(false);
  const [layers, setLayers] = useState<Set<LayerId>>(initialLayers);
  const [wall, setWall] = useState<{ material: WallMaterial; thicknessMm: number }>({
    material: 'drywall',
    thicknessMm: 120,
  });
  const [cableDraft, setCableDraft] = useState<CableDraft | null>(null);
  const [dialog, setDialog] = useState<PlanDialog | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [opacity, setOpacity] = useState(0.45);
  const svgRef = useRef<SVGSVGElement>(null);
  const palette = PALETTES[display?.theme === 'light' ? 'light' : 'dark'];

  useEffect(() => localStorage.setItem(LAYER_KEY, JSON.stringify([...layers])), [layers]);

  // ---- Wi-Fi heatmap (?heatmap=2.4|5|6)
  const band = (WIFI_BANDS as readonly string[]).includes(String(url.heatmap ?? ''))
    ? (String(url.heatmap) as WifiBand)
    : null;
  const wifi = useWifi(band ? siteId : undefined);
  const heat = useHeatmap(wifi.data, floorId, band);
  // ---- camera views and blind spots (?cameras=1)
  const showCams = url.cameras === '1' || url.cameras === 1;
  const camPlan = useCameraLayer(siteId, showCams).data;
  const effectiveTool: ToolId = editable ? tool : 'select';

  // ---- writes
  const write = useApiMutation((fn: () => Promise<unknown>) => fn(), FLOORPLAN_KEYS);
  const go = useCallback(
    <T,>(fn: () => Promise<T>, after?: (r: T) => void) =>
      write.mutate(fn, { onSuccess: (r) => after?.(r as T) }),
    [write],
  );
  const place = useCallback(
    (kind: string, id: string, p: Point) =>
      api.post('/floorplan/place', { kind, id, floorId, x: p[0], y: p[1] }),
    [floorId],
  );

  // ---- trace image
  const imgHref = v.floor.planImage ? withBase(`/api/v1/attachments/${v.floor.planImage}/file`) : null;
  const imgSize = useImageSize(imgHref);
  const image =
    imgHref && imgSize
      ? {
          href: imgHref,
          x: v.floor.planImageXMm ?? 0,
          y: v.floor.planImageYMm ?? 0,
          w: (imgSize.w / (v.floor.scalePxPerM ?? 50)) * 1000,
          h: (imgSize.h / (v.floor.scalePxPerM ?? 50)) * 1000,
          opacity,
        }
      : null;

  // ---- canvas actions
  const onAction = useCallback(
    (a: CanvasAction) => {
      switch (a.type) {
        case 'poly':
          if (a.tool === 'wall')
            return go(() =>
              api.post('/walls/batch', { siteId, floorId, points: a.points, closed: a.closed, ...wall }),
            );
          if (a.tool === 'room') return setDialog({ kind: 'room', points: a.points });
          if (a.tool === 'conduit') return setDialog({ kind: 'conduit', points: a.points });
          return go(
            () => api.post('/plan-paths', { siteId, floorId, kind: a.tool, points: a.points }),
            (r) => setSel({ kind: 'path', id: (r as { id: string }).id }),
          );
        case 'opening': {
          const w = v.walls.find((x) => x.id === a.wallId)!;
          const len = dist(w.a, w.b);
          const offsetMm = Math.round(projectOnSegment(a.p, w.a, w.b).t * len);
          return go(
            () =>
              api.post<{ id: string }>('/openings', {
                siteId,
                wallId: w.id,
                kind: a.kind,
                offsetMm,
                widthMm: a.kind === 'door' ? 810 : 1200,
              }),
            (r) => setSel({ kind: 'opening', id: r.id }),
          );
        }
        case 'riser':
          return setDialog({ kind: 'riser', p: a.p });
        case 'outlet': {
          const n = plan.outlets.length + 1;
          return go(
            async () => {
              const o = await api.post<{ id: string }>('/outlets', {
                siteId,
                label: `OUT-${String(n).padStart(2, '0')}`,
              });
              try {
                await place('outlet', o.id, a.p);
              } catch (e) {
                await api.del(`/outlets/${o.id}`);
                throw e;
              }
              return o;
            },
            (o) => setSel({ kind: 'outlet', id: o.id }),
          );
        }
        case 'calibrate':
          setTool('select');
          return setDialog({ kind: 'calibrate', a: a.a, b: a.b });
        case 'move':
          if (a.sel.kind === 'riser')
            return go(() => api.patch(`/risers/${a.sel.id}`, { x: a.p[0], y: a.p[1] }));
          return go(() => place(a.sel.kind, a.sel.id, a.p));
        case 'handle':
          return go(() => handlePatch(plan, a.sel, a.idx, a.p));
        case 'drop': {
          const d = JSON.parse(a.data) as { kind: string; id: string; label?: string };
          if (d.kind === 'bom')
            return setDialog({ kind: 'bom', lineId: d.id, label: d.label ?? '', floorId, p: a.p });
          return go(
            () => place(d.kind, d.id, a.p),
            () => setSel({ kind: d.kind as Sel['kind'], id: d.id }),
          );
        }
        case 'cable-end':
          if (!cableDraft) return setCableDraft({ start: a.end, segments: [{ floorId, points: [] }] });
          if (a.end.kind === cableDraft.start.kind && a.end.id === cableDraft.start.id) return;
          {
            const segs = cableDraft.segments.map((s) => ({ ...s, points: [...s.points] }));
            if (segs.at(-1)!.floorId !== floorId) segs.push({ floorId, points: [] });
            setDialog({ kind: 'cable', a: cableDraft.start, b: a.end, segments: segs });
            setCableDraft(null);
          }
          return;
        case 'cable-point':
          return setCableDraft((d) => {
            if (!d) return d;
            const segs = d.segments.map((s) => ({ ...s, points: [...s.points] }));
            const last = segs.at(-1)!;
            if (last.floorId === floorId) last.points.push(a.p);
            else segs.push({ floorId, points: [a.p] });
            return { ...d, segments: segs };
          });
        case 'cable-undo':
          return setCableDraft((d) => {
            if (!d) return d;
            const segs = d.segments.map((s) => ({ ...s, points: [...s.points] }));
            const last = segs.at(-1)!;
            if (last.points.length) last.points.pop();
            if (!last.points.length && segs.length > 1) segs.pop();
            return { ...d, segments: segs };
          });
        case 'cancel':
          if (cableDraft) return setCableDraft(null);
          if (sel) return setSel(null);
          return setTool('select');
      }
    },
    [go, place, siteId, floorId, wall, v, plan, cableDraft, sel, setSel],
  );

  // ---- keyboard: tool shortcuts and Delete
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (
        t.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      )
        return;
      if (document.querySelector('[role="dialog"]')) return;
      const tl = TOOLS.find((x) => x.key === e.key.toLowerCase());
      if (tl && editable) return setTool(tl.id);
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel && editable && effectiveTool === 'select') {
        const path = DELETABLE[sel.kind];
        if (path)
          go(
            () => api.del(`${path}/${sel.id}`),
            () => setSel(null),
          );
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [editable, sel, effectiveTool, go, setSel]);

  const exportSvg = () =>
    exportPlanSvg({ v, palette: PALETTES.light, layers, units, image, title: `${v.floor.name} floor plan` });
  const fileBase = `floor-plan-${v.floor.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

  return (
    <div className="flex h-[calc(100vh-17rem)] min-h-[520px] flex-col gap-2">
      {/* floors + actions */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-border p-0.5" role="tablist" aria-label="Floors">
          {floors.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={f.id === floorId}
              className={cn(
                'rounded px-3 py-1 text-sm',
                f.id === floorId ? 'bg-elevated font-medium' : 'text-muted hover:text-fg',
              )}
              onClick={() => setUrl({ floor: f.id, sel: undefined })}
            >
              {f.name}
            </button>
          ))}
        </div>
        {cableDraft ? (
          <span className="rounded bg-accent/15 px-2 py-1 text-xs text-accent" data-testid="cable-draft">
            Drawing a cable: {cableDraft.segments.reduce((n, s) => n + s.points.length, 0)} bends
            {cableDraft.segments.length > 1 ? ` on ${cableDraft.segments.length} floors` : ''} · switch floors
            to continue upstairs
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {image ? (
            <label className="flex items-center gap-1 text-xs text-muted">
              <ImageIcon className="size-3.5" /> Trace
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                aria-label="Trace image opacity"
              />
            </label>
          ) : null}
          <Menu>
            <MenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Download /> Export
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem
                onSelect={() => void exportSvg().then((s) => download(`${fileBase}.svg`, s, 'image/svg+xml'))}
              >
                SVG
              </MenuItem>
              <MenuItem
                onSelect={() =>
                  void exportSvg()
                    .then(svgToPng)
                    .then((b) => download(`${fileBase}.png`, b))
                }
              >
                PNG
              </MenuItem>
              <MenuSeparator />
              {/* Server-side PDF printing is a POST, which a share link may not make. */}
              {share ? null : (
                <MenuItem onSelect={() => setPrinting(true)}>
                  <Printer /> Print to PDF…
                </MenuItem>
              )}
              <MenuLabel>Browser print, large format</MenuLabel>
              {(Object.keys(PAPER_SIZES) as PaperSize[]).map((size) => (
                <MenuItem
                  key={size}
                  onSelect={() => void exportSvg().then((s) => printSvg(s, v.floor.name, size))}
                >
                  <Printer /> {size}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
            <Settings2 /> Cabling defaults
          </Button>
        </div>
      </div>
      {printing ? (
        <PrintDialog
          title={v.floor.name}
          subtitle="Floor plan"
          source={{ kind: 'svg', svg: exportSvg }}
          onClose={() => setPrinting(false)}
        />
      ) : null}

      {/* tools + layers */}
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-border bg-panel p-1">
        {TOOLS.map((t) => (
          <Tip key={t.id} content={`${t.label} (${t.key.toUpperCase()})`}>
            <button
              type="button"
              aria-label={t.label}
              aria-pressed={effectiveTool === t.id}
              disabled={!editable && t.id !== 'select'}
              className={cn(
                'flex size-8 items-center justify-center rounded text-muted hover:bg-elevated hover:text-fg disabled:opacity-40',
                effectiveTool === t.id && 'bg-accent/15 text-accent',
              )}
              onClick={() => {
                setTool(t.id);
                if (t.id !== 'cable') setCableDraft(null);
              }}
            >
              {t.id === 'select' ? <MousePointer2 className="size-4" /> : <ToolIcon tool={t.id} />}
            </button>
          </Tip>
        ))}
        {effectiveTool === 'wall' ? (
          <div className="ml-2 flex items-center gap-2 border-l border-border pl-3 text-xs">
            <Select
              aria-label="Wall material"
              className="h-7 w-32 text-xs"
              value={wall.material}
              onChange={(e) => setWall({ ...wall, material: e.target.value as WallMaterial })}
            >
              {WALL_MATERIALS.map((m) => (
                <option key={m} value={m}>
                  {WALL_MATERIAL_LABELS[m]}
                </option>
              ))}
            </Select>
            <Input
              aria-label="Wall thickness"
              className="h-7 w-16 text-xs"
              type="number"
              step="any"
              value={round(mmToDisplay(wall.thicknessMm, units, 'short'), 1)}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (n > 0) setWall({ ...wall, thicknessMm: Math.max(10, displayToMm(n, units, 'short')) });
              }}
            />
            <span className="text-muted">{lengthUnitLabel(units, 'short')} thick</span>
          </div>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-1 text-xs" aria-label="Layers">
          {LAYERS.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={layers.has(l.id)}
              disabled={(l.id === 'trace' && !image) || (l.id === 'below' && !v.below)}
              className={cn(
                'rounded border px-2 py-0.5 disabled:opacity-40',
                layers.has(l.id) ? 'border-accent/50 bg-accent/10 text-fg' : 'border-border text-muted',
              )}
              onClick={() =>
                setLayers((cur) => {
                  const next = new Set(cur);
                  if (next.has(l.id)) next.delete(l.id);
                  else next.add(l.id);
                  return next;
                })
              }
            >
              {l.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={!!band}
            className={cn(
              'flex items-center gap-1 rounded border px-2 py-0.5',
              band ? 'border-accent/50 bg-accent/10 text-fg' : 'border-border text-muted',
            )}
            onClick={() => setUrl({ heatmap: band ? undefined : '5' })}
          >
            <Wifi className="size-3" /> Wi-Fi heatmap
          </button>
          <button
            type="button"
            aria-pressed={showCams}
            className={cn(
              'flex items-center gap-1 rounded border px-2 py-0.5',
              showCams ? 'border-accent/50 bg-accent/10 text-fg' : 'border-border text-muted',
            )}
            onClick={() => setUrl({ cameras: showCams ? undefined : 1 })}
          >
            <Cctv className="size-3" /> Camera views
          </button>
        </div>
      </div>

      {write.error ? (
        <div onClick={() => write.reset()}>
          <ErrorBox error={errorMessage(write.error)} />
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-2">
        {editable ? <PlacePalette plan={plan} siteId={siteId} /> : null}
        <div className="relative min-w-0 flex-1 overflow-hidden rounded-md border border-border">
          {heat ? (
            <HeatmapPanel
              h={heat}
              apName={(id) => wifi.data?.aps.find((a) => a.id === id)?.name ?? '?'}
              editable={editable}
              targetDbm={wifi.data?.settings.targetDbm ?? -67}
              onBand={(b) => setUrl({ heatmap: b ?? undefined })}
              onMove={(m) => go(() => place('device', m.apId, m.to))}
            />
          ) : null}
          <PlanCanvas
            v={v}
            p={palette}
            layers={layers}
            units={units}
            tool={effectiveTool}
            editable={editable}
            sel={sel}
            onSelect={setSel}
            image={image}
            cableDraft={cableDraft}
            onAction={onAction}
            fitKey={floorId}
            svgRef={svgRef}
            heat={heat?.image}
            overlay={
              heat?.moves.length || heat?.readings.length || (showCams && camPlan && floorId)
                ? (k) => (
                    <>
                      {showCams && camPlan && floorId ? (
                        <CameraOverlay plan={camPlan} floorId={floorId} k={k} p={palette} />
                      ) : null}
                      {heat ? <MoveArrows moves={heat.moves} k={k} p={palette} /> : null}
                      {heat ? <ReadingMarkers readings={heat.readings} k={k} p={palette} /> : null}
                    </>
                  )
                : undefined
            }
          />
        </div>
        <Inspector
          plan={plan}
          v={v}
          siteId={siteId}
          sel={sel}
          setSel={setSel}
          editable={editable}
          go={go}
          busy={write.isPending}
          imageLoaded={!!image}
          onCalibrate={() => setTool('calibrate')}
        />
      </div>

      <PlanDialogs
        dialog={dialog}
        close={() => setDialog(null)}
        plan={plan}
        v={v}
        siteId={siteId}
        imageSize={imgSize}
        setSel={setSel}
      />
      <CablingSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}

const DELETABLE: Partial<Record<Sel['kind'], string>> = {
  wall: '/walls',
  opening: '/openings',
  path: '/plan-paths',
  conduit: '/conduits',
  riser: '/risers',
};

/** Turn a dragged vertex into the PATCH for its shape. */
function handlePatch(plan: FloorPlan, s: Sel, idx: number, p: Point): Promise<unknown> {
  const replace = (pts: Point[]) => pts.map((q, i) => (i === idx ? p : q));
  switch (s.kind) {
    case 'wall':
      return api.patch(`/walls/${s.id}`, idx === 0 ? { a: p } : { b: p });
    case 'room':
      return api.patch(`/rooms/${s.id}`, {
        polygon: replace(plan.rooms.find((r) => r.id === s.id)!.polygon!),
      });
    case 'conduit':
      return api.patch(`/conduits/${s.id}`, {
        path: replace(plan.conduits.find((c) => c.id === s.id)!.path),
      });
    case 'path':
      return api.patch(`/plan-paths/${s.id}`, {
        points: replace(plan.paths.find((c) => c.id === s.id)!.points),
      });
    case 'run': {
      const route = plan.runs.find((r) => r.linkId === s.id)!.route!;
      const si = Math.floor(idx / 1000);
      const pi = idx % 1000;
      const segments = route.segments.map((seg, i) =>
        i === si ? { ...seg, points: seg.points.map((q, j) => (j === pi ? p : q)) } : seg,
      );
      return api.patch(`/cable-routes/${route.id}`, { segments });
    }
    default:
      return Promise.resolve();
  }
}
