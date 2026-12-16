/**
 * Budget (budget vs estimate vs actual, spend by category and vendor), Timeline (a simple Gantt of tasks
 * and deliveries) and Floor plan & racks (what the project touches, with its racks drawn and its devices outlined).
 *
 * Charts follow one encoding throughout: actual spend is the filled accent bar, the estimate a neutral
 * track behind it, and every value is also printed as text, so colour is never the only cue.
 */
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, CalendarRange, Layers, Server } from 'lucide-react';
import {
  budgetSummary,
  buildTimeline,
  dayIso,
  formatMoney,
  isoDay,
  type BudgetBucket,
  type ProjectDetail,
} from '@homenet/shared';
import { useApp } from '@/lib/app-state';
import { useRackElevation } from '@/lib/queries';
import { RACK_PALETTES, RackSvg } from '../racks/RackSvg';
import { cn } from '@/lib/utils';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState } from '@/components/common/common';
import { todayIso } from './common';

// ---------------------------------------------------------------- budget

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'danger' | 'ok';
}) {
  return (
    <div className="rounded-lg border border-border bg-panel px-3 py-2">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={cn('text-lg font-semibold tabular-nums', tone === 'danger' && 'text-danger')}>
        {value}
      </div>
      {sub ? <div className="text-[11px] text-muted">{sub}</div> : null}
    </div>
  );
}

export function BudgetTab({ d }: { d: ProjectDetail }) {
  const { display } = useApp();
  const cur = display?.currency;
  const b = budgetSummary(
    d.lines.map((l) => ({ ...l, category: l.item ? l.category : 'other' })),
    d.project.budgetCents,
  );
  const m = (c: number | null) => formatMoney(c, cur);
  const scale = Math.max(b.budgetCents ?? 0, b.forecastCents, b.estimateCents, 1);
  const pct = (c: number) => `${Math.min(100, (c / scale) * 100)}%`;
  const over = b.remainingCents != null && b.remainingCents < 0;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label="Budget summary">
        <Stat label="Budget" value={b.budgetCents == null ? 'Not set' : m(b.budgetCents)} />
        <Stat
          label="Estimate"
          value={m(b.estimateCents)}
          sub={b.unpricedLines ? `${b.unpricedLines} line(s) without a price` : undefined}
        />
        <Stat label="Actual so far" value={m(b.actualCents)} />
        <Stat label="Forecast" value={m(b.forecastCents)} sub="actual where known, else estimate" />
        <Stat
          label="Remaining"
          value={b.remainingCents == null ? '—' : m(b.remainingCents)}
          sub={over ? 'over budget' : undefined}
          tone={over ? 'danger' : undefined}
        />
      </div>
      <Card className="p-4">
        <div className="mb-2 flex items-center justify-between text-xs text-muted">
          <span>Spend against budget</span>
          <Legend />
        </div>
        <div
          className="relative h-4 rounded bg-panel-2"
          title={`Actual ${m(b.actualCents)} · forecast ${m(b.forecastCents)}${b.budgetCents != null ? ` · budget ${m(b.budgetCents)}` : ''}`}
        >
          <div
            className="absolute inset-y-0 left-0 rounded border border-border bg-muted/25"
            style={{ width: pct(b.forecastCents) }}
          />
          <div
            className="absolute inset-y-0 left-0 rounded bg-accent"
            style={{ width: pct(b.actualCents) }}
          />
          {b.budgetCents != null ? (
            <div
              className="absolute -inset-y-1 w-0.5 bg-fg"
              style={{ left: pct(b.budgetCents) }}
              aria-hidden
            />
          ) : null}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted tabular-nums">
          <span>{m(0)}</span>
          {b.budgetCents != null ? <span>budget line at {m(b.budgetCents)}</span> : null}
          <span>{m(scale)}</span>
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Buckets title="By category" rows={b.byCategory} currency={cur} />
        <Buckets title="By vendor" rows={b.byVendor} currency={cur} />
      </div>
    </div>
  );
}

const Legend = () => (
  <span className="flex items-center gap-3">
    <span className="flex items-center gap-1">
      <span className="inline-block size-2.5 rounded-sm bg-accent" /> Actual
    </span>
    <span className="flex items-center gap-1">
      <span className="inline-block size-2.5 rounded-sm border border-border bg-muted/25" /> Estimate
    </span>
  </span>
);

function Buckets({ title, rows, currency }: { title: string; rows: BudgetBucket[]; currency?: string }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.actualCents, r.estimateCents)));
  return (
    <Card>
      <CardHeader
        title={title}
        action={
          <span className="text-xs text-muted">
            <Legend />
          </span>
        }
      />
      {!rows.length ? (
        <p className="px-4 py-3 text-sm text-muted">No priced lines yet.</p>
      ) : (
        <ul className="space-y-2.5 p-4" aria-label={title}>
          {rows.map((r) => (
            <li
              key={r.key}
              title={`${r.label}: actual ${formatMoney(r.actualCents, currency)}, estimate ${formatMoney(r.estimateCents, currency)}`}
            >
              <div className="mb-1 flex justify-between gap-2 text-xs">
                <span className="truncate">{r.label}</span>
                <span className="text-muted tabular-nums">
                  {formatMoney(r.actualCents, currency)}{' '}
                  <span className="text-muted/70">of {formatMoney(r.estimateCents, currency)} est.</span>
                </span>
              </div>
              <div className="relative h-2 rounded bg-panel-2">
                <div
                  className="absolute inset-y-0 left-0 rounded bg-muted/25"
                  style={{ width: `${(r.estimateCents / max) * 100}%` }}
                />
                <div
                  className="absolute inset-y-0 left-0 rounded bg-accent"
                  style={{ width: `${(r.actualCents / max) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- timeline

const ROW = 30;
const LABEL_W = 240;

export function TimelineTab({ d }: { d: ProjectDetail }) {
  const tl = buildTimeline(d.tasks, d.lines, todayIso());
  if (!tl) {
    return (
      <EmptyState title="Nothing on the timeline yet" icon={CalendarRange}>
        Give tasks a start or due date, or BOM lines an expected delivery date, and they appear here.
      </EmptyState>
    );
  }
  const dayW = Math.max(14, Math.min(40, Math.floor(900 / tl.days)));
  const width = tl.days * dayW;
  const start = isoDay(tl.startDate);
  const rowIndex = new Map(tl.rows.map((r, i) => [r.id, i]));
  // A tick each Monday (or every day on short ranges).
  const ticks = Array.from({ length: tl.days }, (_, i) => i).filter(
    (i) => tl.days <= 14 || new Date((start + i) * 86_400_000).getUTCDay() === 1,
  );
  return (
    <Card className="overflow-x-auto" data-testid="timeline">
      <div className="flex min-w-max">
        <ul className="shrink-0 border-r border-border" style={{ width: LABEL_W, paddingTop: ROW }}>
          {tl.rows.map((r) => (
            <li
              key={r.id}
              className="flex items-center gap-1.5 truncate px-3 text-xs"
              style={{ height: ROW }}
            >
              {r.kind === 'delivery' ? <span aria-hidden>◆</span> : null}
              <span className="truncate">{r.label}</span>
              {r.late ? <Badge tone="danger">late</Badge> : null}
              {r.conflict ? (
                <span title="Starts before a task it depends on is due">
                  <AlertTriangle
                    className="size-3.5 text-warn"
                    aria-label="Starts before a dependency is due"
                  />
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        <div className="relative" style={{ width, height: ROW * (tl.rows.length + 1) }}>
          {ticks.map((i) => (
            <div
              key={i}
              className="absolute top-0 bottom-0 border-l border-border/50"
              style={{ left: i * dayW }}
            >
              <span className="ml-1 text-[10px] whitespace-nowrap text-muted">
                {dayIso(start + i).slice(5)}
              </span>
            </div>
          ))}
          {tl.today != null ? (
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-danger/70"
              style={{ left: tl.today * dayW + dayW / 2 }}
              title="Today"
            />
          ) : null}
          <svg
            className="pointer-events-none absolute inset-0"
            width={width}
            height={ROW * (tl.rows.length + 1)}
            aria-hidden
          >
            {tl.arrows.map((a) => {
              const from = tl.rows[rowIndex.get(a.from)!]!;
              const to = tl.rows[rowIndex.get(a.to)!]!;
              const x1 = (from.end + 1) * dayW;
              const y1 = ROW * (rowIndex.get(a.from)! + 1) + ROW / 2;
              const x2 = to.start * dayW;
              const y2 = ROW * (rowIndex.get(a.to)! + 1) + ROW / 2;
              const mid = Math.max(x1 + 6, Math.min(x2 - 6, x1 + 6));
              return (
                <path
                  key={`${a.from}-${a.to}`}
                  d={`M${x1},${y1} H${mid} V${y2} H${x2}`}
                  fill="none"
                  className="stroke-muted"
                  strokeWidth={1.5}
                />
              );
            })}
          </svg>
          {tl.rows.map((r, i) =>
            r.kind === 'task' ? (
              <div
                key={r.id}
                className={cn(
                  'absolute rounded',
                  r.status === 'done' ? 'bg-ok/70' : r.status === 'doing' ? 'bg-accent' : 'bg-accent/40',
                  r.late && 'ring-2 ring-danger',
                )}
                style={{
                  left: r.start * dayW + 1,
                  width: (r.end - r.start + 1) * dayW - 2,
                  top: ROW * (i + 1) + 7,
                  height: ROW - 14,
                }}
                title={`${r.label}: ${dayIso(start + r.start)} → ${dayIso(start + r.end)} (${r.status})`}
              />
            ) : (
              <div
                key={r.id}
                className={cn(
                  'absolute rotate-45',
                  ['received', 'installed'].includes(r.status) ? 'bg-ok' : 'bg-info',
                  r.late && 'bg-danger',
                )}
                style={{
                  left: r.start * dayW + dayW / 2 - 6,
                  top: ROW * (i + 1) + ROW / 2 - 6,
                  width: 12,
                  height: 12,
                }}
                title={`${r.label}: ${dayIso(start + r.start)} (${r.status})`}
              />
            ),
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-4 border-t border-border px-3 py-2 text-[11px] text-muted">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-4 rounded bg-accent/40" /> To do
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-4 rounded bg-accent" /> Doing
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-4 rounded bg-ok/70" /> Done
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block size-2.5 rotate-45 bg-info" /> Delivery expected
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block size-2.5 rotate-45 bg-ok" /> Delivered
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-0.5 bg-danger/70" /> Today
        </span>
        {tl.unscheduled.length ? (
          <span>Not scheduled: {tl.unscheduled.map((t) => t.title).join(', ')}</span>
        ) : null}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- floor plan & racks

export function PlacesTab({ d }: { d: ProjectDetail }) {
  const { rooms, racks, devices } = d.touches;
  const mine = new Set(devices.map((x) => x.id));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-1.5">
              <Layers className="size-4" /> Rooms
            </span>
          }
        />
        <p className="px-4 pt-3 text-xs text-muted">
          Drop this project's BOM lines onto the{' '}
          <Link to="/build/floor-planner" className="text-accent hover:underline">
            Floor Planner
          </Link>{' '}
          to place them; its take-off can feed a cabling BOM.
        </p>
        <List items={rooms} empty="No rooms yet: place BOM lines or link tasks to rooms." />
      </Card>
      <Card>
        <CardHeader title="Devices" />
        <p className="px-4 pt-3 text-xs text-muted">Installed by this project or linked from its tasks.</p>
        <ul className="space-y-1 p-4 text-sm">
          {devices.length ? (
            devices.map((x) => (
              <li key={x.id}>
                <Link
                  to="/inventory/devices/$deviceId"
                  params={{ deviceId: x.id }}
                  className="text-accent hover:underline"
                >
                  {x.name}
                </Link>
              </li>
            ))
          ) : (
            <li className="text-muted">None yet.</li>
          )}
        </ul>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader
          title={
            <span className="flex items-center gap-1.5">
              <Server className="size-4" /> Racks
            </span>
          }
          action={
            <Link to="/build/racks" className="text-xs text-accent hover:underline">
              Rack Builder
            </Link>
          }
        />
        {racks.length ? (
          <div className="flex flex-wrap gap-4 overflow-x-auto p-4" data-testid="project-racks">
            {racks.map((r) => (
              <ProjectRack key={r.id} rackId={r.id} highlight={mine} />
            ))}
          </div>
        ) : (
          <p className="p-4 text-sm text-muted">No racks yet: give BOM lines a rack, or install into one.</p>
        )}
      </Card>
    </div>
  );
}

/** A rack's elevation with this project's devices outlined. */
function ProjectRack({ rackId, highlight }: { rackId: string; highlight: ReadonlySet<string> }) {
  const q = useRackElevation(rackId);
  const { display, units } = useApp();
  if (!q.data) return <Spinner />;
  return (
    <div>
      <Link
        to="/build/racks"
        search={{ rack: rackId }}
        className="mb-1 block text-sm font-medium hover:text-accent"
      >
        {q.data.rack.name}
      </Link>
      <div className="[&_svg]:h-auto [&_svg]:w-[540px] [&_svg]:max-w-full">
        <RackSvg e={q.data} p={RACK_PALETTES[display?.theme ?? 'dark']} units={units} highlight={highlight} />
      </div>
    </div>
  );
}

const List = ({ items, empty }: { items: Array<{ id: string; name: string }>; empty: string }) => (
  <ul className="space-y-1 p-4 text-sm">
    {items.length ? items.map((x) => <li key={x.id}>{x.name}</li>) : <li className="text-muted">{empty}</li>}
  </ul>
);
