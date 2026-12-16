/**
 * Pure SVG drawing of a rack: front and rear elevations with numbered U, plus a side view that
 * shows how deep each thing reaches from its rail. No hooks, so the same component draws the screen
 * and (through renderToStaticMarkup) the SVG/PNG/PDF export.
 */
import type { PointerEvent } from 'react';
import type { RackElevation, RackElevationOccupant } from '@homenet/shared';
import { RACK_ITEM_LABELS, formatLength, formatWeight, type UnitSystem } from '@homenet/shared';
import { typeLabel } from '@/components/common/common';

export const UH = 26; // px per U
export const FACE_W = 250;
const NUM_W = 30;
const GAP = 36;
const SIDE_W = 150;
const HEAD = 34;

export interface RackPalette {
  bg: string;
  frame: string;
  rail: string;
  text: string;
  muted: string;
  slot: string;
  device: string;
  item: string;
  planned: string;
  issue: string;
  select: string;
  ghost: string;
  ghostBad: string;
}

export const RACK_PALETTES: Record<'dark' | 'light', RackPalette> = {
  dark: {
    bg: 'transparent',
    frame: '#3a4150',
    rail: '#262b36',
    text: '#e6e9ef',
    muted: '#8a93a6',
    slot: '#1b1f27',
    device: '#2d5b8a',
    item: '#3b4252',
    planned: '#6b5a2a',
    issue: '#e05252',
    select: '#f0b429',
    ghost: 'rgba(80,200,120,0.35)',
    ghostBad: 'rgba(224,82,82,0.4)',
  },
  light: {
    bg: '#ffffff',
    frame: '#555b66',
    rail: '#d9dce2',
    text: '#111418',
    muted: '#5b6372',
    slot: '#f4f5f7',
    device: '#a9c8ea',
    item: '#d5d8de',
    planned: '#f1dc9c',
    issue: '#c62828',
    select: '#d48806',
    ghost: 'rgba(46,160,90,0.35)',
    ghostBad: 'rgba(198,40,40,0.35)',
  },
};

export type Face = 'front' | 'rear';

export interface Ghost {
  face: Face;
  u: number;
  units: number;
  ok: boolean;
}

export const faceX = (face: Face) => (face === 'front' ? NUM_W : NUM_W + FACE_W + GAP + NUM_W);
export const rackSize = (uHeight: number) => ({
  w: 2 * (NUM_W + FACE_W) + GAP * 2 + SIDE_W + 8,
  h: HEAD + uHeight * UH + 16,
});
/** Top y of a U range (bottom U `u`, `units` tall). U1 is at the bottom. */
export const uTop = (uHeight: number, u: number, units: number) => HEAD + (uHeight - (u + units - 1)) * UH;
/** The U under a y coordinate (clamped to the rack). */
export const uAt = (uHeight: number, y: number) =>
  Math.min(uHeight, Math.max(1, uHeight - Math.floor((y - HEAD) / UH)));

const label = (o: RackElevationOccupant) =>
  o.kind === 'item' ? o.name : `${o.name}${o.ports ? `  ${o.portsUsed}/${o.ports}` : ''}`;
const subLabel = (o: RackElevationOccupant, units: UnitSystem) =>
  o.kind === 'item'
    ? RACK_ITEM_LABELS[o.itemKind ?? 'other']
    : `${o.deviceType ? typeLabel(o.deviceType) : ''}${o.depthMm ? ` · ${formatLength(o.depthMm, units, 'short')}` : ''}`;

export function RackSvg({
  e,
  p,
  units = 'metric',
  selectedId,
  highlight,
  ghost,
  interactive = false,
  onSelect,
}: {
  e: RackElevation;
  p: RackPalette;
  units?: UnitSystem;
  selectedId?: string | null;
  /** Occupants to outline (e.g. a project's devices). */
  highlight?: ReadonlySet<string>;
  ghost?: Ghost | null;
  interactive?: boolean;
  onSelect?: (o: RackElevationOccupant, ev: PointerEvent) => void;
}) {
  const H = e.rack.uHeight;
  const { w, h } = rackSize(H);
  const bad = new Set(e.analysis.issues.flatMap((i) => (i.code === 'weight' ? [] : i.ids)));
  const sideX = faceX('rear') + FACE_W + GAP;

  const face = (f: Face) => {
    const x = faceX(f);
    return (
      <g key={f} data-face={f}>
        <text x={x + FACE_W / 2} y={18} textAnchor="middle" fontSize={13} fontWeight={600} fill={p.text}>
          {f === 'front' ? 'Front' : 'Rear'}
        </text>
        <rect x={x - 4} y={HEAD - 4} width={FACE_W + 8} height={H * UH + 8} rx={3} fill={p.frame} />
        {Array.from({ length: H }, (_, i) => {
          const u = H - i;
          return (
            <g key={u}>
              <rect x={x} y={HEAD + i * UH} width={FACE_W} height={UH - 1} fill={p.slot} />
              <text
                x={x - 8}
                y={HEAD + i * UH + UH / 2 + 4}
                textAnchor="end"
                fontSize={10}
                fill={p.muted}
                fontFamily="monospace"
              >
                {u}
              </text>
            </g>
          );
        })}
        {/* Deep gear mounted on the other face shows through as an outline. */}
        {e.occupants
          .filter((o) => o.face !== f && (o.depthMm ?? 0) * 2 > e.rack.depthMm)
          .map((o) => (
            <rect
              key={`through-${o.id}`}
              x={x + 3}
              y={uTop(H, o.u, o.units) + 2}
              width={FACE_W - 6}
              height={o.units * UH - 5}
              fill="none"
              stroke={p.muted}
              strokeDasharray="4 3"
            >
              <title>{`${o.name} (${o.face}, ${formatLength(o.depthMm, units, 'short')} deep)`}</title>
            </rect>
          ))}
        {e.occupants
          .filter((o) => o.face === f)
          .map((o) => {
            const y = uTop(H, o.u, o.units);
            const fill = o.kind === 'item' ? p.item : o.status === 'planned' ? p.planned : p.device;
            const sel = o.id === selectedId || !!highlight?.has(o.id);
            return (
              <g
                key={o.id}
                data-occupant={o.id}
                style={interactive ? { cursor: 'grab' } : undefined}
                onPointerDown={onSelect ? (ev) => onSelect(o, ev) : undefined}
              >
                <rect
                  x={x + 1}
                  y={y + 1}
                  width={FACE_W - 2}
                  height={o.units * UH - 3}
                  rx={3}
                  fill={fill}
                  stroke={bad.has(o.id) ? p.issue : sel ? p.select : 'none'}
                  strokeWidth={bad.has(o.id) || sel ? 2 : 0}
                />
                <text x={x + 10} y={y + (o.units > 1 ? 16 : UH / 2 + 4)} fontSize={11.5} fill={p.text}>
                  {label(o)}
                </text>
                {o.units > 1 ? (
                  <text x={x + 10} y={y + 30} fontSize={10} fill={p.muted}>
                    {subLabel(o, units)}
                  </text>
                ) : null}
              </g>
            );
          })}
        {ghost && ghost.face === f ? (
          <rect
            x={x + 1}
            y={uTop(H, ghost.u, ghost.units) + 1}
            width={FACE_W - 2}
            height={ghost.units * UH - 3}
            rx={3}
            fill={ghost.ok ? p.ghost : p.ghostBad}
            pointerEvents="none"
          />
        ) : null}
      </g>
    );
  };

  // Side view: the rack's depth left (front rail) to right (rear rail), each occupant drawn from its rail.
  const scale = SIDE_W / Math.max(e.rack.depthMm, 1);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      fontFamily="Inter, system-ui, sans-serif"
      role="img"
      aria-label={`${e.rack.name} elevation`}
    >
      <rect width={w} height={h} fill={p.bg} />
      {face('front')}
      {face('rear')}
      <g data-face="side">
        <text x={sideX + SIDE_W / 2} y={18} textAnchor="middle" fontSize={13} fontWeight={600} fill={p.text}>
          Side · {formatLength(e.rack.depthMm, units, 'short')}
        </text>
        <rect x={sideX} y={HEAD} width={SIDE_W} height={H * UH} fill={p.rail} />
        <line x1={sideX} y1={HEAD} x2={sideX} y2={HEAD + H * UH} stroke={p.frame} strokeWidth={3} />
        <line
          x1={sideX + SIDE_W}
          y1={HEAD}
          x2={sideX + SIDE_W}
          y2={HEAD + H * UH}
          stroke={p.frame}
          strokeWidth={3}
        />
        {e.occupants.map((o) => {
          const d = Math.min(o.depthMm ?? 20, e.rack.depthMm * 1.3) * scale;
          const x = o.face === 'front' ? sideX : sideX + SIDE_W - d;
          const fill = o.kind === 'item' ? p.item : o.status === 'planned' ? p.planned : p.device;
          return (
            <rect
              key={o.id}
              x={x}
              y={uTop(H, o.u, o.units) + 2}
              width={d}
              height={o.units * UH - 5}
              fill={fill}
              opacity={0.85}
              stroke={bad.has(o.id) ? p.issue : 'none'}
              strokeWidth={2}
            >
              <title>{`${o.name}: ${o.depthMm != null ? formatLength(o.depthMm, units, 'short') : '?'} from the ${o.face}`}</title>
            </rect>
          );
        })}
      </g>
    </svg>
  );
}

export async function exportRackSvg(e: RackElevation, units: UnitSystem): Promise<string> {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const t = e.analysis.totals;
  const svg = renderToStaticMarkup(createElement(RackSvg, { e, p: RACK_PALETTES.light, units }));
  const { w, h } = rackSize(e.rack.uHeight);
  const esc = (s: string) => s.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'));
  const foot = `${e.rack.name} · ${e.rack.uHeight}U · ${t.uUsed}U used · ${formatWeight(t.weightG, units)} · ${t.powerIdleW}–${t.powerMaxW} W · ${t.btuHrIdle}–${t.btuHrMax} BTU/hr`;
  // Wrap with a caption row under the drawing.
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h + 28}" viewBox="0 0 ${w} ${h + 28}">` +
    `<title>${esc(e.rack.name)}</title><rect width="${w}" height="${h + 28}" fill="#fff"/>${svg}` +
    `<text x="8" y="${h + 18}" font-size="12" font-family="Inter, system-ui, sans-serif" fill="#333">${esc(foot)}</text></svg>`
  );
}
