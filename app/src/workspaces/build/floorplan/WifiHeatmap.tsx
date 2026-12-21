/**
 * Wi-Fi heatmap layer for the Floor Planner (§6.4). Everything is simulated in the browser with the
 * shared model, from the scene the server builds (/wifi): best signal per cell for one band, coverage
 * per room against the target, channel conflicts on this floor, and suggested AP moves.
 *
 * The grid is painted one pixel per cell onto a small canvas and placed on the plan as an <image>;
 * the browser's smoothing turns the cells into a continuous heatmap (and exports keep it).
 */
import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { MoveRight } from 'lucide-react';
import {
  SIGNAL_CLASSES,
  WEAK_ROOM_SHARE,
  WIFI_BANDS,
  WIFI_BAND_LABELS,
  checkReadings,
  coverageGrid,
  roomCoverage,
  suggestApMoves,
  type ApMove,
  type ChannelConflict,
  type CoverageGrid,
  type RoomCoverage,
  type WifiBand,
  type WifiView,
} from '@homenet/shared';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { Palette } from './model';

export interface HeatImage {
  href: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** −90 dBm (red) … −50 dBm (green), on a hue ramp; nothing where no AP reaches. */
export function signalRgb(dbm: number): [number, number, number] | null {
  if (!Number.isFinite(dbm) || dbm < -95) return null;
  const t = Math.max(0, Math.min(1, (dbm + 90) / 40));
  const h = 120 * t; // 0 red → 120 green
  // HSL(h, 85%, 50%) → RGB
  const c = 0.85;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const [r, g, b] = h < 60 ? [c, x, 0] : [x, c, 0];
  const m = 0.5 - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export const CLASS_COLOR = Object.fromEntries(
  SIGNAL_CLASSES.map((c) => {
    const rgb = signalRgb(Number.isFinite(c.min) ? c.min + 2 : -93);
    return [c.cls, rgb ? `rgb(${rgb.join(',')})` : 'transparent'];
  }),
) as Record<(typeof SIGNAL_CLASSES)[number]['cls'], string>;

function paint(g: CoverageGrid): string | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = g.cols;
  canvas.height = g.rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(g.cols, g.rows);
  for (let i = 0; i < g.dbm.length; i++) {
    const rgb = signalRgb(g.dbm[i]!);
    if (!rgb) continue;
    img.data.set([...rgb, 150], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

export interface Heatmap {
  band: WifiBand;
  image: HeatImage | null;
  rooms: RoomCoverage[];
  moves: ApMove[];
  conflicts: ChannelConflict[];
  apCount: number;
  /** Survey readings on this floor and band, with what the model predicts at each spot. */
  readings: Array<{ id: string; at: [number, number]; measured: number; predicted: number | null }>;
}

/** Everything the heatmap shows for one floor and band. */
export function useHeatmap(v: WifiView | undefined, floorId: string, band: WifiBand | null): Heatmap | null {
  return useMemo(() => {
    if (!v || !band) return null;
    const opts = { clientHeightMm: v.settings.clientHeightMm };
    const g = coverageGrid(v.scene, floorId, band, { ...opts, cellMm: 250 });
    const href = g ? paint(g) : null;
    const onFloor = new Set(v.scene.aps.filter((a) => a.floorId === floorId).map((a) => a.id));
    const here = (v.readings ?? [])
      .filter((r) => r.floorId === floorId && r.band === band)
      .map((r) => ({ ...r, roomId: null, label: null }));
    const checked = new Map(checkReadings(v.scene, here, opts.clientHeightMm).map((c) => [c.id, c]));
    return {
      band,
      image: g && href ? { href, x: g.x0, y: g.y0, w: g.cols * g.cellMm, h: g.rows * g.cellMm } : null,
      rooms: g ? roomCoverage(v.scene, g, v.settings.targetDbm).sort((a, b) => a.covered - b.covered) : [],
      moves: suggestApMoves(v.scene, band, { ...opts, targetDbm: v.settings.targetDbm }).filter((m) =>
        onFloor.has(m.apId),
      ),
      conflicts: v.conflicts.filter((c) => c.band === band && (onFloor.has(c.a) || onFloor.has(c.b))),
      apCount: g?.aps.length ?? 0,
      readings: here.map((r) => ({
        id: r.id,
        at: r.at,
        measured: r.dbm,
        predicted: checked.get(r.id)?.predicted ?? null,
      })),
    };
  }, [v, floorId, band]);
}

/** Dashed arrows from each AP to where it would cover more. */
export function MoveArrows({ moves, k, p }: { moves: ApMove[]; k: number; p: Palette }) {
  return (
    <g style={{ pointerEvents: 'none' }} data-testid="ap-moves">
      {moves.map((m) => (
        <g key={m.apId}>
          <line
            x1={m.from[0]}
            y1={m.from[1]}
            x2={m.to[0]}
            y2={m.to[1]}
            stroke={p.accent}
            strokeWidth={2 * k}
            strokeDasharray={`${6 * k} ${4 * k}`}
          />
          <circle cx={m.to[0]} cy={m.to[1]} r={9 * k} fill="none" stroke={p.accent} strokeWidth={2 * k} />
          <circle cx={m.to[0]} cy={m.to[1]} r={2.5 * k} fill={p.accent} />
        </g>
      ))}
    </g>
  );
}

/** Survey readings: a dot in the measured signal's colour, the measured value and the prediction. */
export function ReadingMarkers({ readings, k, p }: { readings: Heatmap['readings']; k: number; p: Palette }) {
  return (
    <g style={{ pointerEvents: 'none' }} data-testid="survey-readings">
      {readings.map((r) => {
        const rgb = signalRgb(r.measured);
        const fs = 11 * k;
        return (
          <g key={r.id} data-reading={r.measured}>
            <circle
              cx={r.at[0]}
              cy={r.at[1]}
              r={7 * k}
              fill={rgb ? `rgb(${rgb.join(',')})` : p.muted}
              stroke={p.text}
              strokeWidth={1.5 * k}
            />
            <text
              x={r.at[0] + 10 * k}
              y={r.at[1] - 2 * k}
              fontSize={fs}
              fill={p.text}
              stroke={p.bg}
              strokeWidth={3 * k}
              paintOrder="stroke"
            >
              {Math.round(r.measured)} dBm
            </text>
            {r.predicted != null ? (
              <text
                x={r.at[0] + 10 * k}
                y={r.at[1] + fs}
                fontSize={fs * 0.85}
                fill={p.muted}
                stroke={p.bg}
                strokeWidth={3 * k}
                paintOrder="stroke"
              >
                predicted {Math.round(r.predicted)}
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
/** Root-mean-square difference between measured and predicted, to one decimal. */
const surveyError = (rs: Heatmap['readings']) => {
  const d = rs.filter((r) => r.predicted != null).map((r) => r.measured - r.predicted!);
  return d.length ? Math.round(Math.sqrt(d.reduce((t, x) => t + x * x, 0) / d.length) * 10) / 10 : 0;
};

/** Band picker, legend, weak rooms, conflicts and suggested moves, floating over the canvas. */
export function HeatmapPanel({
  h,
  apName,
  editable,
  onBand,
  onMove,
  targetDbm,
}: {
  h: Heatmap;
  apName: (id: string) => string;
  editable: boolean;
  onBand: (b: WifiBand | null) => void;
  onMove: (m: ApMove) => void;
  targetDbm: number;
}) {
  const weak = h.rooms.filter((r) => r.covered < WEAK_ROOM_SHARE);
  return (
    <div
      className="absolute top-2 left-2 z-10 max-h-[calc(100%-1rem)] w-72 space-y-2 overflow-y-auto rounded-md border border-border bg-panel/95 p-3 text-xs shadow-lg"
      data-testid="heatmap-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">Wi-Fi coverage</span>
        <div className="flex gap-0.5" role="group" aria-label="Band">
          {WIFI_BANDS.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={h.band === b}
              className={cn(
                'rounded border px-1.5 py-0.5',
                h.band === b ? 'border-accent/50 bg-accent/10' : 'border-border text-muted',
              )}
              onClick={() => onBand(b)}
            >
              {WIFI_BAND_LABELS[b]}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-2 gap-y-1" aria-label="Legend">
        {SIGNAL_CLASSES.map((c) => (
          <span key={c.cls} className="flex items-center gap-1 text-muted">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: CLASS_COLOR[c.cls] }} />
            {c.label}
          </span>
        ))}
      </div>
      {!h.apCount ? (
        <p className="text-muted">No AP on the plan uses {WIFI_BAND_LABELS[h.band]}.</p>
      ) : (
        <>
          <div>
            <div className="mb-1 font-medium">
              Rooms on this floor{' '}
              <span className="font-normal text-muted">(share at {targetDbm} dBm or better)</span>
            </div>
            <ul className="space-y-0.5" data-testid="room-coverage">
              {h.rooms.map((r) => (
                <li key={r.roomId} data-room={r.name} className="flex justify-between gap-2">
                  <span className={r.covered < WEAK_ROOM_SHARE ? 'text-warn' : undefined}>{r.name}</span>
                  <span className={r.covered < WEAK_ROOM_SHARE ? 'text-warn' : 'text-muted'}>
                    {pct(r.covered)} · worst {Math.round(r.worstDbm)} dBm
                  </span>
                </li>
              ))}
            </ul>
            {!weak.length && h.rooms.length ? (
              <p className="mt-1 text-ok">Every room here is covered.</p>
            ) : null}
          </div>
          {h.readings.length ? (
            <p data-testid="survey-summary">
              {h.readings.length} survey reading{h.readings.length === 1 ? '' : 's'} here, predictions off by{' '}
              {surveyError(h.readings)} dB on average.{' '}
              <Link
                className="text-accent hover:underline"
                to="/network/wifi"
                search={{ tab: 'survey' } as never}
              >
                Survey
              </Link>
            </p>
          ) : null}
          {h.conflicts.length ? (
            <div>
              <div className="mb-1 font-medium text-warn">Channel overlap</div>
              {h.conflicts.map((c) => (
                <p key={`${c.a}-${c.b}`}>
                  {apName(c.a)} and {apName(c.b)}{' '}
                  {c.kind === 'co' ? 'share a channel' : `overlap by ${c.overlapMhz} MHz`} ({c.dbm} dBm apart)
                </p>
              ))}
            </div>
          ) : null}
          {h.moves.length ? (
            <div>
              <div className="mb-1 font-medium">Suggested moves</div>
              <ul className="space-y-1" data-testid="move-suggestions">
                {h.moves.map((m) => (
                  <li key={m.apId} data-ap={m.apName} className="flex items-center justify-between gap-2">
                    <span>
                      {m.apName} <MoveRight className="inline size-3" /> {m.toRoom}
                      <span className="block text-muted">
                        covers {m.beforeM2} → {m.afterM2} m² of rooms
                      </span>
                    </span>
                    {editable ? (
                      <Button size="sm" variant="secondary" onClick={() => onMove(m)}>
                        Move
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
      <p className="text-[11px] text-muted">
        An estimate from wall materials and distance, not a survey. Check weak spots with a phone before you
        drill.
      </p>
      <button type="button" className="text-accent" onClick={() => onBand(null)}>
        Hide heatmap
      </button>
    </div>
  );
}
