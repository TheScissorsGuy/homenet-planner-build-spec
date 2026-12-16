/**
 * Pure SVG drawing of one floor. The interactive canvas wraps it, and the exporter renders it to a
 * standalone SVG, so the export matches the screen. Sizes that should stay constant on screen
 * (markers, text, line widths) are multiplied by `k` = millimetres per screen pixel.
 * Elements a user can pick carry data-sel="kind:id"; the canvas reads it to hit-test.
 */
import { Fragment } from 'react';
import { dist, formatLength, polygonCentroid, type Point, type UnitSystem } from '@homenet/shared';
import {
  deviceLayer,
  gridMm,
  runColor,
  selKey,
  type FloorView,
  type LayerId,
  type Palette,
  type Sel,
} from './model';

export interface TraceImage {
  href: string;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
}

export interface PlanLayersProps {
  v: FloorView;
  p: Palette;
  layers: ReadonlySet<LayerId>;
  k: number;
  units: UnitSystem;
  sel?: Sel | null;
  image?: TraceImage | null;
  /** Grid extent (screen only). */
  grid?: { x: number; y: number; w: number; h: number } | null;
  /** Hide warnings and selection (exports). */
  clean?: boolean;
  /** Wi-Fi heatmap, drawn above the trace image and under everything else. */
  heat?: { href: string; x: number; y: number; w: number; h: number } | null;
}

const poly = (pts: Point[]) => pts.map((q) => `${q[0]},${q[1]}`).join(' ');

export function PlanLayers({ v, p, layers, k, units, sel, image, grid, clean, heat }: PlanLayersProps) {
  const on = (l: LayerId) => layers.has(l);
  const selected = selKey(sel ?? null);
  const isSel = (kind: Sel['kind'], id: string) => !clean && selected === `${kind}:${id}`;
  const font = 11 * k;
  const label = (x: number, y: number, text: string, color = p.text, size = font) =>
    on('labels') ? (
      <text
        x={x}
        y={y}
        fontSize={size}
        fill={color}
        textAnchor="middle"
        fontFamily="Inter, system-ui, sans-serif"
        style={{ pointerEvents: 'none', paintOrder: 'stroke' }}
        stroke={p.bg}
        strokeWidth={3 * k}
      >
        {text}
      </text>
    ) : null;

  return (
    <g>
      {grid ? <Grid g={grid} step={gridMm(units)} k={k} color={p.grid} /> : null}

      {image && on('trace') ? (
        <image
          href={image.href}
          x={image.x}
          y={image.y}
          width={image.w}
          height={image.h}
          opacity={image.opacity}
          preserveAspectRatio="none"
          style={{ pointerEvents: 'none' }}
        />
      ) : null}

      {heat ? (
        <image
          data-testid="heatmap"
          href={heat.href}
          x={heat.x}
          y={heat.y}
          width={heat.w}
          height={heat.h}
          preserveAspectRatio="none"
          style={{ pointerEvents: 'none' }}
        />
      ) : null}

      {on('below')
        ? v.belowWalls.map((w) => (
            <line
              key={w.id}
              x1={w.a[0]}
              y1={w.a[1]}
              x2={w.b[0]}
              y2={w.b[1]}
              stroke={p.ghost}
              strokeWidth={2 * k}
              strokeDasharray={`${6 * k} ${4 * k}`}
              style={{ pointerEvents: 'none' }}
            />
          ))
        : null}

      {/* rooms */}
      {v.rooms.map((r) =>
        r.polygon ? (
          <g key={r.id}>
            <polygon
              data-sel={`room:${r.id}`}
              points={poly(r.polygon)}
              fill={isSel('room', r.id) ? 'rgba(242,204,96,0.12)' : p.roomFill}
              stroke={isSel('room', r.id) ? p.select : p.roomLine}
              strokeWidth={1.5 * k}
            />
            {(() => {
              const c = polygonCentroid(r.polygon);
              return label(c[0], c[1], r.name, p.muted, 12 * k);
            })()}
          </g>
        ) : null,
      )}

      {/* walls, with openings cut out */}
      {v.walls.map((w) => {
        const len = dist(w.a, w.b);
        const ux = (w.b[0] - w.a[0]) / len;
        const uy = (w.b[1] - w.a[1]) / len;
        const at = (t: number): Point => [w.a[0] + ux * t, w.a[1] + uy * t];
        const ops = v.openings
          .filter((o) => o.wallId === w.id)
          .map((o) => ({
            o,
            s: Math.max(0, o.offsetMm - o.widthMm / 2),
            e: Math.min(len, o.offsetMm + o.widthMm / 2),
          }))
          .sort((a, b) => a.s - b.s);
        const pieces: Array<[number, number]> = [];
        let t = 0;
        for (const { s, e } of ops) {
          if (s > t) pieces.push([t, s]);
          t = Math.max(t, e);
        }
        if (t < len) pieces.push([t, len]);
        const selW = isSel('wall', w.id);
        return (
          <g key={w.id}>
            {pieces.map(([s, e], i) => {
              const a = at(s);
              const b = at(e);
              return (
                <line
                  key={i}
                  data-sel={`wall:${w.id}`}
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke={selW ? p.select : p.wall}
                  strokeWidth={w.thicknessMm}
                  strokeLinecap="square"
                  opacity={w.material === 'glass' ? 0.5 : 1}
                />
              );
            })}
            {ops.map(({ o, s, e }) => {
              const a = at(s);
              const b = at(e);
              const selO = isSel('opening', o.id);
              const c = selO ? p.select : o.kind === 'window' ? p.accent : p.muted;
              return (
                <g key={o.id} data-sel={`opening:${o.id}`}>
                  {/* invisible fat hit area */}
                  <line
                    x1={a[0]}
                    y1={a[1]}
                    x2={b[0]}
                    y2={b[1]}
                    stroke="transparent"
                    strokeWidth={Math.max(w.thicknessMm, 10 * k)}
                  />
                  {o.kind === 'window' ? (
                    <line
                      x1={a[0]}
                      y1={a[1]}
                      x2={b[0]}
                      y2={b[1]}
                      stroke={c}
                      strokeWidth={Math.max(w.thicknessMm / 3, 2 * k)}
                    />
                  ) : o.kind === 'door' ? (
                    <path
                      d={`M${a[0]},${a[1]} L${a[0] - uy * (e - s)},${a[1] + ux * (e - s)} A${e - s},${e - s} 0 0 0 ${b[0]},${b[1]}`}
                      fill="none"
                      stroke={c}
                      strokeWidth={1.2 * k}
                    />
                  ) : (
                    <line
                      x1={a[0]}
                      y1={a[1]}
                      x2={b[0]}
                      y2={b[1]}
                      stroke={c}
                      strokeWidth={1 * k}
                      strokeDasharray={`${3 * k} ${3 * k}`}
                    />
                  )}
                </g>
              );
            })}
          </g>
        );
      })}

      {/* ceiling paths and power lines */}
      {v.paths.map((pa) =>
        (pa.kind === 'power' && on('power')) || (pa.kind === 'ceiling' && on('cabling')) ? (
          <g key={pa.id}>
            <polyline
              data-sel={`path:${pa.id}`}
              points={poly(pa.points)}
              fill="none"
              stroke={isSel('path', pa.id) ? p.select : pa.kind === 'power' ? p.power : p.ceiling}
              strokeWidth={(pa.kind === 'power' ? 2.5 : 6) * k}
              strokeDasharray={pa.kind === 'power' ? `${10 * k} ${4 * k} ${2 * k} ${4 * k}` : undefined}
              strokeOpacity={pa.kind === 'ceiling' ? 0.5 : 1}
              strokeLinejoin="round"
            />
            {pa.name
              ? label(
                  pa.points[0]![0],
                  pa.points[0]![1] - 6 * k,
                  pa.name,
                  pa.kind === 'power' ? p.power : p.muted,
                )
              : null}
          </g>
        ) : null,
      )}

      {/* conduits */}
      {on('cabling')
        ? v.conduits.map((c) => {
            const over = c.fill?.over;
            return (
              <g key={c.id}>
                <polyline
                  data-sel={`conduit:${c.id}`}
                  points={poly(c.path)}
                  fill="none"
                  stroke={isSel('conduit', c.id) ? p.select : over && !clean ? p.danger : p.conduit}
                  strokeWidth={(c.kind === 'tray' ? 10 : 6) * k}
                  strokeOpacity={0.55}
                  strokeLinejoin="round"
                />
                {(() => {
                  const m = midpoint(c.path);
                  return label(m[0], m[1] - 8 * k, c.fill ? `${c.name} · ${c.fill.pct}%` : c.name, p.conduit);
                })()}
              </g>
            );
          })
        : null}

      {/* cable runs */}
      {on('cabling')
        ? v.runs.map(({ run, points }) => {
            const selR = isSel('run', run.linkId);
            const warn = run.warnings.length > 0 && !clean;
            return (
              <g key={run.linkId} data-sel={`run:${run.linkId}`}>
                <polyline points={poly(points)} fill="none" stroke="transparent" strokeWidth={10 * k} />
                <polyline
                  points={poly(points)}
                  fill="none"
                  stroke={p.bg}
                  strokeWidth={5 * k}
                  strokeLinejoin="round"
                />
                <polyline
                  points={poly(points)}
                  fill="none"
                  stroke={selR ? p.select : warn ? p.warn : runColor(run, p)}
                  strokeWidth={(selR ? 3 : 2) * k}
                  strokeDasharray={run.status === 'planned' ? `${6 * k} ${3 * k}` : undefined}
                  strokeLinejoin="round"
                />
                {on('labels') && points.length >= 2
                  ? (() => {
                      const m = midpoint(points);
                      const len = run.actualLengthMm ?? run.computedLengthMm;
                      return label(
                        m[0],
                        m[1] - 4 * k,
                        `${run.label ?? ''} ${len ? formatLength(len, units, 'long', 0) : ''}`.trim(),
                        selR ? p.select : p.muted,
                        10 * k,
                      );
                    })()
                  : null}
              </g>
            );
          })
        : null}

      {/* risers */}
      {on('cabling')
        ? v.risers.map((r) => {
            const s = 9 * k;
            const selR = isSel('riser', r.id);
            return (
              <g key={r.id} data-sel={`riser:${r.id}`}>
                <rect
                  x={r.x - s}
                  y={r.y - s}
                  width={2 * s}
                  height={2 * s}
                  fill={p.bg}
                  stroke={selR ? p.select : p.conduit}
                  strokeWidth={2 * k}
                />
                <line
                  x1={r.x - s}
                  y1={r.y - s}
                  x2={r.x + s}
                  y2={r.y + s}
                  stroke={p.conduit}
                  strokeWidth={1 * k}
                />
                <line
                  x1={r.x - s}
                  y1={r.y + s}
                  x2={r.x + s}
                  y2={r.y - s}
                  stroke={p.conduit}
                  strokeWidth={1 * k}
                />
                {label(r.x, r.y + s + font * 1.2, r.name, p.conduit)}
              </g>
            );
          })
        : null}

      {/* outlets */}
      {on('power')
        ? v.outlets.map((o) => {
            const s = 6 * k;
            return (
              <g key={o.id} data-sel={`outlet:${o.id}`}>
                <circle
                  cx={o.posX}
                  cy={o.posY}
                  r={s}
                  fill={p.bg}
                  stroke={isSel('outlet', o.id) ? p.select : p.power}
                  strokeWidth={2 * k}
                />
                <line
                  x1={o.posX - s / 2.5}
                  y1={o.posY - s / 2}
                  x2={o.posX - s / 2.5}
                  y2={o.posY + s / 2}
                  stroke={p.power}
                  strokeWidth={1.2 * k}
                />
                <line
                  x1={o.posX + s / 2.5}
                  y1={o.posY - s / 2}
                  x2={o.posX + s / 2.5}
                  y2={o.posY + s / 2}
                  stroke={p.power}
                  strokeWidth={1.2 * k}
                />
                {label(o.posX, o.posY + s + font * 1.1, o.label, p.power, 9 * k)}
              </g>
            );
          })
        : null}

      {/* racks */}
      {on('network')
        ? v.racks.map((r) => {
            const w = 600;
            const h = 600;
            const selR = isSel('rack', r.id);
            return (
              <g key={r.id} data-sel={`rack:${r.id}`}>
                <rect
                  x={r.posX - w / 2}
                  y={r.posY - h / 2}
                  width={w}
                  height={h}
                  fill={p.bg}
                  stroke={selR ? p.select : p.device.network}
                  strokeWidth={2 * k}
                />
                <line
                  x1={r.posX - w / 2}
                  y1={r.posY - h / 2}
                  x2={r.posX + w / 2}
                  y2={r.posY + h / 2}
                  stroke={p.device.network}
                  strokeWidth={1 * k}
                  opacity={0.5}
                />
                {label(r.posX, r.posY + h / 2 + font * 1.2, r.name, p.device.network)}
              </g>
            );
          })
        : null}

      {/* IoT mesh: each mesh device to its parent (hub, router or repeater) */}
      {on('iot')
        ? v.devices.map((d) => {
            const parent = d.iot?.parentDeviceId
              ? v.devices.find((x) => x.id === d.iot!.parentDeviceId)
              : null;
            return parent ? (
              <line
                key={`mesh-${d.id}`}
                x1={d.at[0]}
                y1={d.at[1]}
                x2={parent.at[0]}
                y2={parent.at[1]}
                stroke={p.device.iot}
                strokeWidth={1 * k}
                strokeDasharray={`${2 * k} ${3 * k}`}
                style={{ pointerEvents: 'none' }}
              />
            ) : null;
          })
        : null}

      {/* devices (racked ones are drawn by their rack) */}
      {v.devices.map((d) => {
        if (d.rackId) return null;
        const layer = deviceLayer(d);
        if (!on(layer)) return null;
        const c = p.device[layer];
        const r = (d.type === 'access_point' ? 8 : 6) * k;
        const selD = isSel('device', d.id);
        return (
          <g key={d.id} data-sel={`device:${d.id}`} opacity={d.status === 'planned' ? 0.75 : 1}>
            {selD ? (
              <circle
                cx={d.at[0]}
                cy={d.at[1]}
                r={r + 4 * k}
                fill="none"
                stroke={p.select}
                strokeWidth={2 * k}
              />
            ) : null}
            <Marker type={d.type} x={d.at[0]} y={d.at[1]} r={r} color={c} bg={p.bg} k={k} />
            {label(d.at[0], d.at[1] + r + font * 1.1, d.name, c)}
          </g>
        );
      })}
    </g>
  );
}

function Marker({
  type,
  x,
  y,
  r,
  color,
  bg,
  k,
}: {
  type: string;
  x: number;
  y: number;
  r: number;
  color: string;
  bg: string;
  k: number;
}) {
  if (type === 'wall_plate' || type === 'keystone')
    return (
      <rect
        x={x - r}
        y={y - r * 0.7}
        width={2 * r}
        height={1.4 * r}
        rx={1.5 * k}
        fill={bg}
        stroke={color}
        strokeWidth={2 * k}
      />
    );
  if (type === 'camera')
    return (
      <path
        d={`M${x - r},${y - r * 0.7} h${1.4 * r} l${0.6 * r},${0.7 * r} l${-0.6 * r},${0.7 * r} h${-1.4 * r}z`}
        fill={bg}
        stroke={color}
        strokeWidth={2 * k}
      />
    );
  if (type === 'access_point')
    return (
      <Fragment>
        <circle cx={x} cy={y} r={r} fill={bg} stroke={color} strokeWidth={2 * k} />
        <circle cx={x} cy={y} r={r * 0.35} fill={color} />
      </Fragment>
    );
  return <circle cx={x} cy={y} r={r} fill={color} stroke={bg} strokeWidth={1.5 * k} />;
}

function Grid({
  g,
  step,
  k,
  color,
}: {
  g: { x: number; y: number; w: number; h: number };
  step: number;
  k: number;
  color: string;
}) {
  // Coarsen the grid when zoomed out so lines stay at least ~8 px apart.
  let s = step;
  while (s / k < 8) s *= 5;
  const lines: string[] = [];
  const x0 = Math.floor(g.x / s) * s;
  const y0 = Math.floor(g.y / s) * s;
  for (let x = x0; x <= g.x + g.w; x += s) lines.push(`M${x},${g.y}V${g.y + g.h}`);
  for (let y = y0; y <= g.y + g.h; y += s) lines.push(`M${g.x},${y}H${g.x + g.w}`);
  return (
    <path d={lines.join('')} stroke={color} strokeWidth={k} fill="none" style={{ pointerEvents: 'none' }} />
  );
}

/** The point halfway along a polyline. */
function midpoint(pts: Point[]): Point {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1]!, pts[i]!);
  let left = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1]!, pts[i]!);
    if (d >= left && d > 0) {
      const t = left / d;
      return [
        pts[i - 1]![0] + (pts[i]![0] - pts[i - 1]![0]) * t,
        pts[i - 1]![1] + (pts[i]![1] - pts[i - 1]![1]) * t,
      ];
    }
    left -= d;
  }
  return pts[0]!;
}
