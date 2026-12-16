/** Part Picker side panels: live totals, compatibility findings, upgrade diff, sizing and build compare. */
import { useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { AlertTriangle, CircleAlert, CircleCheck, Info, Wand2 } from 'lucide-react';
import {
  DEFAULT_SIZING,
  formatLength,
  formatMoney,
  formatWeight,
  recommendSizing,
  type BuildListItem,
  type BuildReport,
  type BuildTotals,
  type CompatFinding,
  type CompatFix,
  type SizingInput,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { qk } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Field } from '@/components/common/common';

const CABLE_LABELS: Record<string, string> = {
  cat5e: 'Cat5e',
  cat6: 'Cat6',
  cat6a: 'Cat6a',
  cat8: 'Cat8',
  fiber_om3: 'OM3 fiber',
  fiber_om4: 'OM4 fiber',
  fiber_os2: 'OS2 fiber',
  passive_dac: 'Passive DAC',
  active_dac: 'Active DAC',
  aoc: 'AOC',
};

function Meter({ value, max, warnAt = 0.8 }: { value: number; max: number; warnAt?: number }) {
  const pct = max > 0 ? Math.min(1, value / max) : value > 0 ? 1 : 0;
  const tone = value > max ? 'bg-danger' : pct > warnAt ? 'bg-warn' : 'bg-accent';
  return (
    <div className="h-1.5 overflow-hidden rounded bg-panel-2" aria-hidden>
      <div className={cn('h-full rounded', tone)} style={{ width: `${pct * 100}%` }} />
    </div>
  );
}

function Stat({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <div className="text-[11px] text-muted">{label}</div>
      <div className="text-sm font-semibold tabular-nums">{children}</div>
      {sub ? <div className="text-[11px] text-muted">{sub}</div> : null}
    </div>
  );
}

export function TotalsPanel({
  totals: t,
  projects = [],
}: {
  totals: BuildTotals;
  projects?: BuildReport['projects'];
}) {
  const { units, display } = useApp();
  const cur = display?.currency ?? 'USD';
  const actual = projects.reduce((s, p) => s + p.actualCents, 0);
  const priced = projects.reduce((s, p) => s + p.pricedLines, 0);
  return (
    <Card>
      <CardHeader title="Totals" />
      <div className="space-y-4 p-4">
        <div className="grid grid-cols-2 gap-3">
          <Stat
            label="Estimated cost"
            sub={
              t.unpricedLines
                ? `${t.unpricedLines} line(s) without a price`
                : 'Send the build to a project to track actual cost'
            }
          >
            {formatMoney(t.costCents, cur)}
          </Stat>
          {projects.length ? (
            <Stat
              label="Actual cost"
              sub={`${priced} of ${projects.reduce((s, p) => s + p.lines, 0)} BOM line(s) priced in ${projects.map((p) => p.name).join(', ')}`}
            >
              {formatMoney(actual, cur)}
            </Stat>
          ) : null}
          <Stat label="Energy" sub={`at ${display?.energyPricePerKwh ?? 0.15}/kWh, idle load`}>
            {formatMoney(t.energyMonthlyCents, cur)}/mo
          </Stat>
          <Stat label="Power (idle / max)" sub="at the wall, PoE included">
            {t.powerIdleW} / {t.powerMaxW} W
          </Stat>
          <Stat label="Heat (idle / max)">
            {t.btuHrIdle} / {t.btuHrMax} BTU/hr
          </Stat>
        </div>
        <div>
          <div className="mb-1 flex justify-between text-xs">
            <span className="text-muted">PoE draw vs budget</span>
            <span className="tabular-nums">
              {t.poe.drawW} / {t.poe.budgetW} W · {t.poe.devices} device(s), {t.poe.ports} PoE port(s)
            </span>
          </div>
          <Meter value={t.poe.drawW} max={t.poe.budgetW} />
        </div>
        {t.ports.length ? (
          <div className="space-y-2" aria-label="Ports">
            <div className="text-xs text-muted">Switch & router ports used</div>
            {t.ports.map((p) => (
              <div key={p.label}>
                <div className="mb-0.5 flex justify-between text-xs">
                  <span>{p.label}</span>
                  <span className="tabular-nums">
                    {p.used} / {p.available}
                  </span>
                </div>
                <Meter value={p.used} max={p.available} warnAt={0.9} />
              </div>
            ))}
          </div>
        ) : null}
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Rack space">{t.rackU}U</Stat>
          <Stat label="Weight">{formatWeight(t.weightG, units)}</Stat>
          <Stat
            label="Cable"
            sub={Object.entries(t.cableByType)
              .map(([k, mm]) => `${CABLE_LABELS[k] ?? k} ${formatLength(mm, units)}`)
              .join(', ')}
          >
            {formatLength(t.cableMm, units)}
          </Stat>
        </div>
        {t.ups.capacityW || t.ups.va ? (
          <div className="grid grid-cols-3 gap-3 border-t border-border pt-3">
            <Stat label="UPS" sub={`${t.ups.va} VA · ${t.ups.batteryWh || '?'} Wh battery`}>
              {t.ups.capacityW} W
            </Stat>
            <Stat label="UPS load (idle / max)">
              {t.ups.loadIdleW} / {t.ups.loadMaxW} W
            </Stat>
            <Stat label="Runtime at idle">{t.ups.runtimeMin != null ? `~${t.ups.runtimeMin} min` : '—'}</Stat>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

const SEV = {
  error: { icon: CircleAlert, tone: 'text-danger', label: 'Error' },
  warning: { icon: AlertTriangle, tone: 'text-warn', label: 'Warning' },
  info: { icon: Info, tone: 'text-info', label: 'Note' },
} as const;

export function FindingsPanel({
  report,
  onFix,
  onFocus,
}: {
  report: BuildReport;
  onFix: (fix: CompatFix) => void;
  onFocus: (itemId: string) => void;
}) {
  const names = new Map<string, string>([
    ...report.lines.map((l): [string, string] => [l.id, l.item.name]),
    ...report.owned.map((o): [string, string] => [`dev:${o.deviceId}`, o.name]),
  ]);
  const fresh = report.findings.filter((f) => !f.preexisting);
  const old = report.findings.filter((f) => f.preexisting);
  const count = (sev: CompatFinding['severity']) => fresh.filter((f) => f.severity === sev).length;
  const row = (f: CompatFinding, i: number) => {
    const s = SEV[f.severity];
    return (
      <li key={`${f.ruleId}-${i}`} className="flex gap-2 px-4 py-2.5 text-sm">
        <s.icon className={cn('mt-0.5 size-4 shrink-0', s.tone)} aria-label={s.label} />
        <div className="min-w-0 flex-1">
          <p>{f.message}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {f.itemIds.map((id) =>
              id.startsWith('dev:') ? (
                <Badge key={id}>{names.get(id) ?? 'owned device'}</Badge>
              ) : (
                <button key={id} onClick={() => onFocus(id)} className="rounded">
                  <Badge tone="accent">{names.get(id) ?? 'line'}</Badge>
                </button>
              ),
            )}
            {f.fix ? (
              <Button variant="link" size="sm" className="h-auto" onClick={() => onFix(f.fix!)}>
                {f.fix.label}
              </Button>
            ) : null}
          </div>
        </div>
      </li>
    );
  };
  return (
    <Card>
      <CardHeader
        title="Compatibility"
        action={
          <div className="flex gap-1">
            {count('error') ? <Badge tone="danger">{count('error')} errors</Badge> : null}
            {count('warning') ? <Badge tone="warn">{count('warning')} warnings</Badge> : null}
          </div>
        }
      />
      {!fresh.length ? (
        <p className="flex items-center gap-2 px-4 py-3 text-sm text-ok">
          <CircleCheck className="size-4" /> No problems found.
        </p>
      ) : (
        <ul className="divide-y divide-border/60" aria-label="Findings">
          {fresh.map(row)}
        </ul>
      )}
      {old.length ? (
        <details className="border-t border-border">
          <summary className="cursor-pointer px-4 py-2 text-xs text-muted">
            {old.length} issue(s) with what you own today (not caused by this build)
          </summary>
          <ul className="divide-y divide-border/60 opacity-80">{old.map(row)}</ul>
        </details>
      ) : null}
    </Card>
  );
}

/** Upgrade builds: what's owned, what's replaced, and how the totals change. */
export function UpgradePanel({ report }: { report: BuildReport }) {
  const { display } = useApp();
  const b = report.baseline;
  if (!b) return null;
  const t = report.totals;
  const delta = (now: number, was: number, unit = '') => {
    const d = Math.round((now - was) * 10) / 10;
    return (
      <span className={cn('tabular-nums', d > 0 ? 'text-warn' : d < 0 ? 'text-ok' : 'text-muted')}>
        {d > 0 ? '+' : ''}
        {d}
        {unit}
      </span>
    );
  };
  const replaced = report.owned.filter((o) => o.replacedBy);
  return (
    <Card>
      <CardHeader title="Change from today" />
      <div className="p-4">
        <Table>
          <thead>
            <tr>
              <Th className="px-0" />
              <Th className="text-right">Today</Th>
              <Th className="text-right">After</Th>
              <Th className="text-right">Change</Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <Td className="px-0 text-muted">Power, idle</Td>
              <Td className="text-right tabular-nums">{b.powerIdleW} W</Td>
              <Td className="text-right tabular-nums">{t.powerIdleW} W</Td>
              <Td className="text-right">{delta(t.powerIdleW, b.powerIdleW, ' W')}</Td>
            </tr>
            <tr>
              <Td className="px-0 text-muted">Energy / month</Td>
              <Td className="text-right tabular-nums">
                {formatMoney(b.energyMonthlyCents, display?.currency)}
              </Td>
              <Td className="text-right tabular-nums">
                {formatMoney(t.energyMonthlyCents, display?.currency)}
              </Td>
              <Td className="text-right">{delta(t.energyMonthlyCents / 100, b.energyMonthlyCents / 100)}</Td>
            </tr>
            <tr>
              <Td className="px-0 text-muted">PoE budget</Td>
              <Td className="text-right tabular-nums">{b.poe.budgetW} W</Td>
              <Td className="text-right tabular-nums">{t.poe.budgetW} W</Td>
              <Td className="text-right">{delta(t.poe.budgetW, b.poe.budgetW, ' W')}</Td>
            </tr>
            <tr>
              <Td className="px-0 text-muted">Rack space</Td>
              <Td className="text-right tabular-nums">{b.rackU}U</Td>
              <Td className="text-right tabular-nums">{t.rackU}U</Td>
              <Td className="text-right">{delta(t.rackU, b.rackU, 'U')}</Td>
            </tr>
          </tbody>
        </Table>
        <p className="mt-3 text-xs text-muted">
          Checked against {report.owned.length} active device(s) you own.{' '}
          {replaced.length
            ? `Replaced and left out of the checks: ${replaced.map((o) => o.name).join(', ')}.`
            : 'Nothing is marked as replaced yet: set “Replaces” on a line.'}
        </p>
      </div>
    </Card>
  );
}

/** Rough sizing from a few questions: switch ports, PoE budget, APs and UPS. */
export function SizingDialog({
  onClose,
  onFind,
}: {
  onClose: () => void;
  onFind: (category: string) => void;
}) {
  const [input, setInput] = useState<SizingInput>(DEFAULT_SIZING);
  const r = recommendSizing(input);
  const num = (key: keyof SizingInput, label: string, hint?: string) => (
    <Field label={label} hint={hint} htmlFor={`sz-${key}`}>
      <Input
        id={`sz-${key}`}
        type="number"
        min={0}
        value={input[key] as number}
        onChange={(e) => setInput({ ...input, [key]: Math.max(0, Number(e.target.value) || 0) })}
      />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Sizing assistant"
        className="w-[min(820px,calc(100vw-2rem))]"
        description="Rough planning numbers from a few answers. Use them to pick parts, then let the compatibility checks confirm."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          {num('wiredDevices', 'Wired devices', 'PCs, TVs, NAS, consoles…')}
          {num('floors', 'Floors')}
          <Field label="Area per floor (m²)" htmlFor="sz-area">
            <Input
              id="sz-area"
              type="number"
              min={0}
              value={input.areaPerFloorM2}
              onChange={(e) =>
                setInput({ ...input, areaPerFloorM2: Math.max(0, Number(e.target.value) || 0) })
              }
            />
          </Field>
          <Field label="Walls" htmlFor="sz-walls">
            <Select
              id="sz-walls"
              value={input.walls}
              onChange={(e) => setInput({ ...input, walls: e.target.value as SizingInput['walls'] })}
            >
              <option value="open">Open plan</option>
              <option value="drywall">Drywall</option>
              <option value="brick">Brick / concrete</option>
            </Select>
          </Field>
          {num('otherLoadW', 'Other load on UPS (W)', 'Router, NAS, servers')}
          {num('upsRuntimeMin', 'UPS runtime (min)')}
          {num('growthPct', 'Growth headroom (%)')}
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {input.poeDevices.map((d, i) => (
            <Field key={d.label} label={`${d.label} (count × W)`} htmlFor={`sz-poe-${i}`}>
              <div className="flex gap-1.5">
                <Input
                  id={`sz-poe-${i}`}
                  type="number"
                  min={0}
                  value={d.count}
                  onChange={(e) =>
                    setInput({
                      ...input,
                      poeDevices: input.poeDevices.map((x, j) =>
                        j === i ? { ...x, count: Math.max(0, Number(e.target.value) || 0) } : x,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={`${d.label} watts each`}
                  type="number"
                  min={0}
                  value={d.watts}
                  onChange={(e) =>
                    setInput({
                      ...input,
                      poeDevices: input.poeDevices.map((x, j) =>
                        j === i ? { ...x, watts: Math.max(0, Number(e.target.value) || 0) } : x,
                      ),
                    })
                  }
                />
              </div>
            </Field>
          ))}
        </div>
        <div
          className="mt-5 grid gap-3 rounded-lg border border-border bg-panel-2/40 p-4 sm:grid-cols-4"
          aria-label="Recommendation"
        >
          <Stat label="Switch">{r.switchPorts}-port</Stat>
          <Stat label="PoE" sub={`${r.poePorts} PoE ports`}>
            {r.poeBudgetW} W
          </Stat>
          <Stat label="Access points">{r.apCount}</Stat>
          <Stat label="UPS" sub={`~${r.batteryWh} Wh battery`}>
            {r.upsVa} VA / {r.upsW} W
          </Stat>
        </div>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted">
          {r.reasoning.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => onFind('switch')}>
            <Wand2 /> Find a switch
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onFind('access_point')}>
            <Wand2 /> Find access points
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onFind('ups')}>
            <Wand2 /> Find a UPS
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Totals of 2–4 builds side by side. */
export function CompareBuildsDialog({ builds, onClose }: { builds: BuildListItem[]; onClose: () => void }) {
  const { units, display } = useApp();
  const [picked, setPicked] = useState<string[]>(builds.slice(0, 2).map((b) => b.id));
  const reports = useQueries({
    queries: picked.map((id) => ({
      queryKey: qk.buildReport(id),
      queryFn: () => api.get<BuildReport>(`/builds/${id}/report`),
    })),
  });
  const data = reports.map((r) => r.data).filter((r): r is BuildReport => !!r);
  const cur = display?.currency;
  const rows: Array<[string, (r: BuildReport) => string]> = [
    ['Parts', (r) => String(r.lines.reduce((s, l) => s + l.qty, 0))],
    ['Estimated cost', (r) => formatMoney(r.totals.costCents, cur)],
    ['Unpriced lines', (r) => String(r.totals.unpricedLines)],
    ['Power idle / max', (r) => `${r.totals.powerIdleW} / ${r.totals.powerMaxW} W`],
    ['Heat at max', (r) => `${r.totals.btuHrMax} BTU/hr`],
    ['Energy / month', (r) => formatMoney(r.totals.energyMonthlyCents, cur)],
    ['PoE draw / budget', (r) => `${r.totals.poe.drawW} / ${r.totals.poe.budgetW} W`],
    ['Rack space', (r) => `${r.totals.rackU}U`],
    ['Weight', (r) => formatWeight(r.totals.weightG, units)],
    ['Errors', (r) => String(r.findings.filter((f) => f.severity === 'error' && !f.preexisting).length)],
    ['Warnings', (r) => String(r.findings.filter((f) => f.severity === 'warning' && !f.preexisting).length)],
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Compare builds" className="w-[min(960px,calc(100vw-2rem))]">
        <div className="mb-3 flex flex-wrap gap-4 text-sm">
          {builds.map((b) => (
            <label key={b.id} className="flex items-center gap-1.5">
              <Checkbox
                checked={picked.includes(b.id)}
                onChange={(e) =>
                  setPicked(e.target.checked ? [...picked, b.id].slice(-4) : picked.filter((x) => x !== b.id))
                }
              />
              {b.name}
            </label>
          ))}
        </div>
        {reports.some((r) => r.isLoading) ? <Spinner /> : null}
        {data.length ? (
          <Table>
            <thead>
              <tr>
                <Th />
                {data.map((r) => (
                  <Th key={r.build.id} className="text-fg">
                    {r.build.name}
                  </Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, fn]) => (
                <tr key={label}>
                  <Td className="text-xs text-muted">{label}</Td>
                  {data.map((r) => (
                    <Td key={r.build.id} className="tabular-nums">
                      {fn(r)}
                    </Td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
