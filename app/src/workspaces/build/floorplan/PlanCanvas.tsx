/**
 * The interactive plan: pan (drag empty space, middle button or Space+drag), zoom (wheel, around the
 * cursor), snapping (points, then walls/conduits/ceiling paths, then the grid; hold Alt to turn it
 * off, Shift to keep lines at 45° steps), the drawing tools, dragging things to move them and
 * vertex handles on the selected shape. It only reports what the user did through `onAction`; the
 * page turns that into API calls, so this file has no knowledge of the server.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  constrainAngle,
  dist,
  projectOnSegment,
  snapPoint,
  type Point,
  type UnitSystem,
} from '@homenet/shared';
import { PlanLayers, type PlanLayersProps, type TraceImage } from './PlanLayers';
import {
  floorBounds,
  mm,
  parseSel,
  POLY_TOOLS,
  snapTargets,
  type FloorView,
  type LayerId,
  type Palette,
  type Sel,
  type ToolId,
} from './model';

export type PolyTool = 'wall' | 'room' | 'conduit' | 'power' | 'ceiling';
export type CanvasAction =
  | { type: 'poly'; tool: PolyTool; points: Point[]; closed: boolean }
  | { type: 'opening'; kind: 'door' | 'window'; wallId: string; p: Point }
  | { type: 'riser' | 'outlet'; p: Point }
  | { type: 'calibrate'; a: Point; b: Point }
  | { type: 'move'; sel: Sel; p: Point }
  | { type: 'handle'; sel: Sel; idx: number; p: Point }
  | { type: 'cable-end'; end: Sel; p: Point }
  | { type: 'cable-point'; p: Point }
  | { type: 'cable-undo' }
  | { type: 'cancel' }
  | { type: 'drop'; data: string; p: Point };

/** The cable being drawn: its waypoints so far, grouped by floor. */
export interface CableDraft {
  start: Sel;
  segments: Array<{ floorId: string; points: Point[] }>;
}

interface ViewXf {
  tx: number;
  ty: number;
  s: number; // screen px per mm
}

interface Handle {
  idx: number;
  p: Point;
  neighbours: Point[];
}

type Drag =
  | { kind: 'pan'; x: number; y: number; xf: ViewXf; moved: boolean }
  | { kind: 'move'; sel: Sel; from: Point; at: Point; moved: boolean; sx: number; sy: number }
  | { kind: 'handle'; sel: Sel; h: Handle; at: Point; moved: boolean; sx: number; sy: number };

const MOVABLE = new Set(['device', 'rack', 'outlet', 'riser']);

export function PlanCanvas({
  v,
  p,
  layers,
  units,
  tool,
  editable,
  sel,
  onSelect,
  image,
  cableDraft,
  onAction,
  fitKey,
  svgRef,
  heat,
  overlay,
}: {
  v: FloorView;
  p: Palette;
  layers: ReadonlySet<LayerId>;
  units: UnitSystem;
  tool: ToolId;
  editable: boolean;
  sel: Sel | null;
  onSelect: (s: Sel | null) => void;
  image: TraceImage | null;
  cableDraft: CableDraft | null;
  onAction: (a: CanvasAction) => void;
  /** Change it to re-fit the view (a new floor). */
  fitKey: string;
  svgRef?: React.RefObject<SVGSVGElement | null>;
  heat?: PlanLayersProps['heat'];
  /** Extra drawing in plan coordinates (given k, mm per screen pixel), above the plan. */
  overlay?: (k: number) => React.ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [xf, setXf] = useState<ViewXf>({ tx: 40, ty: 40, s: 0.05 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [draft, setDraft] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<{ p: Point; kind: string } | null>(null);
  const [space, setSpace] = useState(false);
  const k = 1 / xf.s;

  // ---- size & fit
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    const b = floorBounds(v, image);
    const s = Math.min(size.w / (b.w * 1.15), size.h / (b.h * 1.15));
    setXf({ s, tx: (size.w - b.w * s) / 2 - b.x * s, ty: (size.h - b.h * s) / 2 - b.y * s });
    // Only re-fit when asked (fitKey) or the canvas is first measured, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, size.w > 0, size.h > 0]);
  useEffect(() => {
    if (size.w > 0) fit();
  }, [fit, size.w]);

  // Drafts belong to one tool on one floor.
  useEffect(() => setDraft([]), [tool, v.floor.id]);

  const toWorld = useCallback(
    (e: { clientX: number; clientY: number }): Point => {
      const r = wrap.current!.getBoundingClientRect();
      return [(e.clientX - r.left - xf.tx) / xf.s, (e.clientY - r.top - xf.ty) / xf.s];
    },
    [xf],
  );

  const targets = useMemo(() => snapTargets(v, units, xf.s, true), [v, units, xf.s]);
  const snap = useCallback(
    (raw: Point, e: { altKey: boolean; shiftKey: boolean }, from?: Point) => {
      if (e.shiftKey && from) return { p: mm(constrainAngle(from, raw)), kind: 'angle' };
      if (e.altKey) return { p: mm(raw), kind: 'none' };
      const r = snapPoint(raw, targets);
      return { p: mm(r.point), kind: r.kind };
    },
    [targets],
  );

  // ---- handles on the selected shape
  const handles = useMemo<Handle[]>(() => {
    if (!sel || !editable || tool !== 'select') return [];
    const list = (pts: Point[], closed: boolean): Handle[] =>
      pts.map((q, i) => ({
        idx: i,
        p: q,
        neighbours: [
          ...(i > 0 ? [pts[i - 1]!] : closed ? [pts[pts.length - 1]!] : []),
          ...(i < pts.length - 1 ? [pts[i + 1]!] : closed ? [pts[0]!] : []),
        ],
      }));
    if (sel.kind === 'wall') {
      const w = v.walls.find((x) => x.id === sel.id);
      return w ? list([w.a, w.b], false) : [];
    }
    if (sel.kind === 'room') {
      const r = v.rooms.find((x) => x.id === sel.id);
      return r?.polygon ? list(r.polygon, true) : [];
    }
    if (sel.kind === 'conduit') {
      const c = v.conduits.find((x) => x.id === sel.id);
      return c ? list(c.path, false) : [];
    }
    if (sel.kind === 'path') {
      const c = v.paths.find((x) => x.id === sel.id);
      return c ? list(c.points, false) : [];
    }
    if (sel.kind === 'run') {
      const r = v.runs.find((x) => x.run.linkId === sel.id)?.run.route;
      if (!r) return [];
      // Index = segment × 1000 + point, so the page can find it again.
      return r.segments.flatMap((seg, si) =>
        seg.floorId === v.floor.id
          ? seg.points.map((q, pi) => ({
              idx: si * 1000 + pi,
              p: q,
              neighbours: [seg.points[pi - 1], seg.points[pi + 1]].filter((x): x is Point => !!x),
            }))
          : [],
      );
    }
    return [];
  }, [sel, editable, tool, v]);

  // ---- keyboard
  const finishPoly = useCallback(
    (pts: Point[], closed = false) => {
      if (!POLY_TOOLS.has(tool)) return;
      const need = tool === 'room' ? 3 : 2;
      if (pts.length >= need)
        onAction({ type: 'poly', tool: tool as PolyTool, points: pts, closed: closed || tool === 'room' });
      setDraft([]);
    },
    [tool, onAction],
  );
  useEffect(() => {
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
    const down = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (e.key === ' ') setSpace(true);
      if (e.key === 'Escape') {
        if (draft.length) setDraft([]);
        else onAction({ type: 'cancel' });
      }
      if (e.key === 'Enter') finishPoly(draft);
      if (e.key === 'Backspace') {
        if (draft.length) setDraft((d) => d.slice(0, -1));
        else if (cableDraft) onAction({ type: 'cable-undo' });
      }
    };
    const up = (e: KeyboardEvent) => e.key === ' ' && setSpace(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [draft, finishPoly, onAction, cableDraft]);

  // ---- zoom (non-passive so the page doesn't scroll)
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const sx = e.clientX - r.left;
      const sy = e.clientY - r.top;
      setXf((x) => {
        const s = Math.min(2, Math.max(0.002, x.s * Math.exp(-e.deltaY * 0.0015)));
        return { s, tx: sx - ((sx - x.tx) / x.s) * s, ty: sy - ((sy - x.ty) / x.s) * s };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const zoomBy = (f: number) =>
    setXf((x) => {
      const s = Math.min(2, Math.max(0.002, x.s * f));
      const cx = size.w / 2;
      const cy = size.h / 2;
      return { s, tx: cx - ((cx - x.tx) / x.s) * s, ty: cy - ((cy - x.ty) / x.s) * s };
    });

  // ---- pointer
  const hitAt = (e: PointerEvent | React.MouseEvent): Sel | null => {
    const el = (e.target as Element).closest('[data-sel]');
    return el ? parseSel(el.getAttribute('data-sel')) : null;
  };
  const lastPoint = (): Point | undefined => {
    if (draft.length) return draft[draft.length - 1];
    const seg = cableDraft?.segments.at(-1);
    return seg?.floorId === v.floor.id ? seg.points.at(-1) : undefined;
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    const raw = toWorld(e);
    if (e.button === 1 || space || (e.button === 0 && tool === 'select' && !hitAt(e) && !handleAt(e))) {
      setDrag({ kind: 'pan', x: e.clientX, y: e.clientY, xf, moved: false });
      return;
    }
    if (e.button !== 0) return;
    const hIdx = handleAt(e);
    if (hIdx != null && sel) {
      const h = handles.find((x) => x.idx === hIdx)!;
      setDrag({ kind: 'handle', sel, h, at: h.p, moved: false, sx: e.clientX, sy: e.clientY });
      return;
    }
    const hit = hitAt(e);
    if (tool === 'select') {
      if (!hit) return;
      onSelect(hit);
      let target: Sel = hit;
      // A racked device moves with its rack.
      if (hit.kind === 'device') {
        const d = v.devices.find((x) => x.id === hit.id);
        if (d?.rackId) target = { kind: 'rack', id: d.rackId };
      }
      if (editable && MOVABLE.has(target.kind)) {
        const from = positionOf(v, target) ?? raw;
        setDrag({ kind: 'move', sel: target, from, at: from, moved: false, sx: e.clientX, sy: e.clientY });
      }
      return;
    }
    if (!editable) return;
    const s = snap(raw, e, lastPoint());
    if (POLY_TOOLS.has(tool)) {
      // Clicking the first point again closes the shape.
      if (draft.length >= 2 && dist(s.p, draft[0]!) < 10 * k) return finishPoly(draft, true);
      setDraft((d) => [...d, s.p]);
      return;
    }
    if (tool === 'door' || tool === 'window') {
      const w = nearestWall(v, raw, 15 * k);
      if (w) onAction({ type: 'opening', kind: tool, wallId: w, p: raw });
      return;
    }
    if (tool === 'riser' || tool === 'outlet') return onAction({ type: tool, p: s.p });
    if (tool === 'calibrate') {
      if (draft.length === 1) {
        onAction({ type: 'calibrate', a: draft[0]!, b: s.p });
        setDraft([]);
      } else setDraft([s.p]);
      return;
    }
    if (tool === 'cable') {
      const end = hit && (hit.kind === 'device' || hit.kind === 'rack') ? hit : null;
      if (end) return onAction({ type: 'cable-end', end, p: s.p });
      if (cableDraft) {
        // A click on a riser lands exactly on it, so the climb is counted through it.
        const riser = hit?.kind === 'riser' ? v.risers.find((r) => r.id === hit.id) : null;
        onAction({ type: 'cable-point', p: riser ? [riser.x, riser.y] : s.p });
      }
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const raw = toWorld(e);
    if (drag?.kind === 'pan') {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      setXf({ ...drag.xf, tx: drag.xf.tx + dx, ty: drag.xf.ty + dy });
      if (!drag.moved && Math.hypot(dx, dy) > 3) setDrag({ ...drag, moved: true });
      return;
    }
    if (drag?.kind === 'move' || drag?.kind === 'handle') {
      const moved = drag.moved || Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3;
      const s = snap(raw, e, drag.kind === 'handle' ? drag.h.neighbours[0] : undefined);
      setDrag({ ...drag, at: s.p, moved });
      setCursor({ p: s.p, kind: s.kind });
      return;
    }
    if (tool !== 'select') {
      const s = snap(raw, e, lastPoint());
      setCursor({ p: s.p, kind: s.kind });
    } else if (cursor) setCursor(null);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.kind === 'pan' && !d.moved && tool === 'select' && !space) onSelect(null);
    if (d.kind === 'move' && d.moved) onAction({ type: 'move', sel: d.sel, p: d.at });
    if (d.kind === 'handle' && d.moved) onAction({ type: 'handle', sel: d.sel, idx: d.h.idx, p: d.at });
  };

  const handleAt = (e: PointerEvent | React.MouseEvent): number | null => {
    const el = (e.target as Element).closest('[data-handle]');
    return el ? Number(el.getAttribute('data-handle')) : null;
  };

  // ---- drawing helpers for the overlay
  const preview = (() => {
    if (!cursor) return null;
    const pts: Point[] = [];
    if (draft.length) pts.push(...draft, cursor.p);
    else if (tool === 'cable' && cableDraft) {
      const seg = cableDraft.segments.at(-1)!;
      const startDev = positionOf(v, cableDraft.start);
      const onThis = cableDraft.segments.filter((x) => x.floorId === v.floor.id).flatMap((x) => x.points);
      if (cableDraft.segments.length === 1 && seg.floorId === v.floor.id && startDev) pts.push(startDev);
      pts.push(...onThis, cursor.p);
    }
    return pts.length >= 2 ? pts : null;
  })();

  const gridBox = {
    x: -xf.tx / xf.s,
    y: -xf.ty / xf.s,
    w: size.w / xf.s,
    h: size.h / xf.s,
  };
  const cursorStyle =
    drag?.kind === 'pan' ? 'grabbing' : space ? 'grab' : tool === 'select' ? 'default' : 'crosshair';

  return (
    <div
      ref={wrap}
      className="relative h-full w-full touch-none overflow-hidden select-none"
      style={{ background: p.bg, cursor: cursorStyle }}
      data-testid="plan-canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setCursor(null)}
      onDoubleClick={() => finishPoly(draft.slice(0, -1).length >= 2 ? dedupe(draft) : draft)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-homenet-place')) e.preventDefault();
      }}
      onDrop={(e) => {
        const data = e.dataTransfer.getData('application/x-homenet-place');
        if (!data) return;
        e.preventDefault();
        onAction({ type: 'drop', data, p: snap(toWorld(e), { altKey: e.altKey, shiftKey: false }).p });
      }}
    >
      <svg ref={svgRef} width={size.w} height={size.h} className="block">
        <g transform={`translate(${xf.tx} ${xf.ty}) scale(${xf.s})`}>
          <PlanLayers
            v={v}
            p={p}
            layers={layers}
            k={k}
            units={units}
            sel={sel}
            image={image}
            grid={gridBox}
            heat={heat}
          />
          {overlay?.(k)}

          {/* overlay: things being dragged or drawn */}
          {drag?.kind === 'move' && drag.moved ? (
            <g style={{ pointerEvents: 'none' }}>
              <line
                x1={drag.from[0]}
                y1={drag.from[1]}
                x2={drag.at[0]}
                y2={drag.at[1]}
                stroke={p.select}
                strokeWidth={k}
                strokeDasharray={`${4 * k} ${3 * k}`}
              />
              <circle
                cx={drag.at[0]}
                cy={drag.at[1]}
                r={8 * k}
                fill="none"
                stroke={p.select}
                strokeWidth={2 * k}
              />
            </g>
          ) : null}
          {drag?.kind === 'handle' && drag.moved ? (
            <g style={{ pointerEvents: 'none' }}>
              {drag.h.neighbours.map((n, i) => (
                <line
                  key={i}
                  x1={n[0]}
                  y1={n[1]}
                  x2={drag.at[0]}
                  y2={drag.at[1]}
                  stroke={p.select}
                  strokeWidth={2 * k}
                  strokeDasharray={`${4 * k} ${3 * k}`}
                />
              ))}
            </g>
          ) : null}
          {handles.map((h) => {
            const at = drag?.kind === 'handle' && drag.h.idx === h.idx ? drag.at : h.p;
            return (
              <rect
                key={h.idx}
                data-handle={h.idx}
                x={at[0] - 4 * k}
                y={at[1] - 4 * k}
                width={8 * k}
                height={8 * k}
                fill={p.bg}
                stroke={p.select}
                strokeWidth={2 * k}
                style={{ cursor: 'move' }}
              />
            );
          })}
          {preview ? (
            <polyline
              points={preview.map((q) => q.join(',')).join(' ')}
              fill="none"
              stroke={tool === 'cable' ? p.run : tool === 'power' ? p.power : p.select}
              strokeWidth={2 * k}
              strokeDasharray={`${5 * k} ${3 * k}`}
              style={{ pointerEvents: 'none' }}
            />
          ) : null}
          {draft.map((q, i) => (
            <circle key={i} cx={q[0]} cy={q[1]} r={3 * k} fill={p.select} style={{ pointerEvents: 'none' }} />
          ))}
          {cursor && tool !== 'select' ? (
            <g style={{ pointerEvents: 'none' }}>
              <circle
                cx={cursor.p[0]}
                cy={cursor.p[1]}
                r={(cursor.kind === 'point' ? 6 : 4) * k}
                fill="none"
                stroke={cursor.kind === 'grid' || cursor.kind === 'none' ? p.muted : p.select}
                strokeWidth={1.5 * k}
              />
            </g>
          ) : null}
        </g>
      </svg>

      <div className="absolute right-3 bottom-3 flex items-center gap-1 rounded-md border border-border bg-panel/90 p-1 text-xs shadow">
        <button
          type="button"
          className="rounded px-2 py-1 hover:bg-elevated"
          onClick={() => zoomBy(1 / 1.25)}
          aria-label="Zoom out"
        >
          −
        </button>
        <button
          type="button"
          className="rounded px-2 py-1 hover:bg-elevated"
          onClick={fit}
          aria-label="Fit to view"
        >
          Fit
        </button>
        <button
          type="button"
          className="rounded px-2 py-1 hover:bg-elevated"
          onClick={() => zoomBy(1.25)}
          aria-label="Zoom in"
        >
          +
        </button>
      </div>
      {cursor && tool !== 'select' ? (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded bg-panel/90 px-2 py-1 font-mono text-[11px] text-muted shadow">
          {hint(tool, draft.length, !!cableDraft)}
        </div>
      ) : null}
    </div>
  );
}

/** Where a movable thing is now. */
export function positionOf(v: FloorView, s: Sel): Point | null {
  if (s.kind === 'device') return v.devices.find((d) => d.id === s.id)?.at ?? null;
  if (s.kind === 'rack') {
    const r = v.racks.find((x) => x.id === s.id);
    return r ? [r.posX, r.posY] : null;
  }
  if (s.kind === 'outlet') {
    const o = v.outlets.find((x) => x.id === s.id);
    return o ? [o.posX, o.posY] : null;
  }
  if (s.kind === 'riser') {
    const r = v.risers.find((x) => x.id === s.id);
    return r ? [r.x, r.y] : null;
  }
  return null;
}

function nearestWall(v: FloorView, p: Point, tol: number): string | null {
  let best: string | null = null;
  let bestD = tol;
  for (const w of v.walls) {
    const d = projectOnSegment(p, w.a, w.b).dist - w.thicknessMm / 2;
    if (d <= bestD) {
      best = w.id;
      bestD = d;
    }
  }
  return best;
}

/** A double-click also fires two clicks: drop the repeated last point. */
function dedupe(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const q of pts) if (!out.length || dist(out[out.length - 1]!, q) > 1) out.push(q);
  return out;
}

function hint(tool: ToolId, n: number, cable: boolean): string {
  switch (tool) {
    case 'wall':
    case 'conduit':
    case 'power':
    case 'ceiling':
      return n
        ? 'Click to add · double-click or Enter to finish · Shift: 45° · Alt: no snap · Esc'
        : 'Click to start';
    case 'room':
      return n ? 'Click corners · click the first corner or Enter to close · Esc' : 'Click the first corner';
    case 'door':
    case 'window':
      return 'Click on a wall';
    case 'cable':
      return cable
        ? 'Click to add bends · click a riser to climb, then switch floor · click the far device to finish · Backspace · Esc'
        : 'Click the device or rack where the cable starts';
    case 'calibrate':
      return n
        ? 'Click the other end of a distance you know'
        : 'Click one end of a distance you know (e.g. a wall)';
    case 'riser':
      return 'Click where the riser goes up';
    case 'outlet':
      return 'Click where the outlet is';
    default:
      return '';
  }
}
