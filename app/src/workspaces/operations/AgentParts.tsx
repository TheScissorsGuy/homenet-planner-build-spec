/**
 * Pieces shared by Connect › Agents, Operations › Live Monitor and the device Monitoring tab:
 * metric charts, the agent status badge and the auto-fill review (approve or ignore each change).
 */
import { useMemo, useState } from 'react';
import { Check, EyeOff } from 'lucide-react';
import { formatBps, type AgentStatus, type AutofillItem, type MetricSeriesResponse } from '@homenet/shared';
import { api } from '@/lib/api';
import { AGENT_KEYS, formatPct, useMonitoringSettings, useSeries } from '@/lib/monitor';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Checkbox, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Mono } from '@/components/common/common';
import { TimeChart, type TimeSeries } from '@/components/common/TimeChart';

const STATUS_TONE: Record<AgentStatus, 'ok' | 'danger' | 'neutral' | 'warn'> = {
  online: 'ok',
  offline: 'danger',
  pending: 'warn',
  revoked: 'neutral',
};
const STATUS_LABEL: Record<AgentStatus, string> = {
  online: 'Online',
  offline: 'Offline',
  pending: 'Waiting for first report',
  revoked: 'Revoked',
};
export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  return (
    <Badge tone={STATUS_TONE[status]} data-testid="agent-status">
      {STATUS_LABEL[status]}
    </Badge>
  );
}

export const RANGES = [
  { hours: 1, label: '1 hour' },
  { hours: 6, label: '6 hours' },
  { hours: 24, label: '24 hours' },
  { hours: 24 * 7, label: '7 days' },
  { hours: 24 * 30, label: '30 days' },
];

export function RangeSelect({ hours, onChange }: { hours: number; onChange: (h: number) => void }) {
  return (
    <Select
      aria-label="Time range"
      className="h-8 w-32 text-xs"
      value={hours}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {RANGES.map((r) => (
        <option key={r.hours} value={r.hours}>
          {r.label}
        </option>
      ))}
    </Select>
  );
}

const byPrefix = (data: MetricSeriesResponse | undefined, prefix: string) =>
  (data?.series ?? []).filter((s) => s.metric === prefix || s.metric.startsWith(`${prefix}:`));
const suffix = (metric: string) => metric.split(':').slice(1).join(':') || metric;

/** CPU/memory, network, disk and temperature charts for one agent (or a device's agent). */
export function AgentCharts({
  agentId,
  deviceId,
  hours,
}: {
  agentId?: string;
  deviceId?: string;
  hours: number;
}) {
  const thresholds = useMonitoringSettings().data?.thresholds;
  const q = useSeries({
    agentId,
    deviceId,
    hours,
    metrics: [
      'cpu_pct',
      'mem_pct',
      'temp_c',
      'disk_pct:*',
      'net_rx_bps:*',
      'net_tx_bps:*',
      'ups_charge_pct',
      'ups_load_pct',
    ],
  });
  const charts = useMemo(() => {
    const d = q.data;
    const pts = (m: string) => d?.series.find((s) => s.metric === m)?.points ?? [];
    const cpuMem: TimeSeries[] = [
      { name: 'CPU', points: pts('cpu_pct'), area: true },
      { name: 'Memory', points: pts('mem_pct') },
    ];
    // Busiest interfaces first; at most 3 so the legend stays readable.
    const rx = byPrefix(d, 'net_rx_bps');
    const tx = byPrefix(d, 'net_tx_bps');
    const peak = (p: Array<[string, number]>) => p.reduce((a, [, v]) => Math.max(a, v), 0);
    const nics = [...new Set([...rx, ...tx].map((s) => suffix(s.metric)))]
      .map((n) => ({
        n,
        peak: Math.max(
          peak(rx.find((s) => suffix(s.metric) === n)?.points ?? []),
          peak(tx.find((s) => suffix(s.metric) === n)?.points ?? []),
        ),
      }))
      .sort((a, b) => b.peak - a.peak)
      .slice(0, 3)
      .map((x) => x.n);
    const net: TimeSeries[] = nics.flatMap((n) => [
      { name: `${n} in`, points: rx.find((s) => suffix(s.metric) === n)?.points ?? [] },
      { name: `${n} out`, points: tx.find((s) => suffix(s.metric) === n)?.points ?? [] },
    ]);
    const disk: TimeSeries[] = byPrefix(d, 'disk_pct').map((s) => ({
      name: suffix(s.metric),
      points: s.points,
    }));
    const temp: TimeSeries[] = [{ name: 'Temperature', points: pts('temp_c') }];
    const ups: TimeSeries[] = [
      { name: 'Charge', points: pts('ups_charge_pct') },
      { name: 'Load', points: pts('ups_load_pct') },
    ];
    return { cpuMem, net, disk, temp, ups };
  }, [q.data]);

  const pct = (v: number) => `${Math.round(v)}%`;
  return (
    <div className="space-y-3" data-testid="agent-charts">
      <ErrorBox error={q.error} />
      {q.data?.resolution === 'hour' ? (
        <p className="text-xs text-muted">Hourly averages (raw samples are kept for the retention period).</p>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader title="CPU and memory" />
          <TimeChart
            className="p-2"
            series={charts.cpuMem}
            format={pct}
            min={0}
            max={100}
            threshold={thresholds?.cpuPct}
            testId="chart-cpu"
          />
        </Card>
        <Card>
          <CardHeader title="Network" />
          <TimeChart className="p-2" series={charts.net} format={formatBps} min={0} testId="chart-net" />
        </Card>
        <Card>
          <CardHeader title="Disk used" />
          <TimeChart
            className="p-2"
            series={charts.disk}
            format={pct}
            min={0}
            max={100}
            threshold={thresholds?.diskPct}
          />
        </Card>
        {charts.temp[0]!.points.length ? (
          <Card>
            <CardHeader title="Temperature" />
            <TimeChart
              className="p-2"
              series={charts.temp}
              format={(v) => `${Math.round(v)} °C`}
              threshold={thresholds?.tempC}
            />
          </Card>
        ) : null}
        {charts.ups.some((s) => s.points.length) ? (
          <Card>
            <CardHeader title="UPS" />
            <TimeChart className="p-2" series={charts.ups} format={pct} min={0} max={100} />
          </Card>
        ) : null}
      </div>
    </div>
  );
}

const KIND_LABEL: Record<AutofillItem['kind'], string> = {
  field: 'Field',
  mac: 'MAC',
  interface: 'Port',
  ip: 'IP',
  service: 'Service',
  certificate: 'Certificate',
};

/**
 * What the agent saw that the plan doesn't say. Nothing changes until the user approves; ignored
 * items stay hidden until the reported value changes.
 */
export function AutofillReview({
  agentId,
  items,
  canEdit,
}: {
  agentId: string;
  items: AutofillItem[];
  canEdit: boolean;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(items.map((i) => i.key)));
  const keys = useMemo(() => new Set(items.map((i) => i.key)), [items]);
  const chosen = [...picked].filter((k) => keys.has(k));
  const apply = useApiMutation(
    (body: { apply: string[]; ignore: string[] }) =>
      api.post<{ applied: number; ignored: number }>(`/agents/${agentId}/autofill`, body),
    AGENT_KEYS,
  );
  if (!items.length)
    return (
      <p className="text-sm text-muted" data-testid="autofill-empty">
        The device record matches what the agent sees.
      </p>
    );
  const toggle = (k: string) =>
    setPicked((cur) => {
      const n = new Set(cur);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  return (
    <div className="space-y-3" data-testid="autofill">
      <ErrorBox error={apply.error} />
      <Table>
        <thead>
          <tr>
            {canEdit ? (
              <Th className="w-8">
                <Checkbox
                  aria-label="Select all"
                  checked={chosen.length === items.length}
                  onChange={(e) => setPicked(e.target.checked ? new Set(keys) : new Set())}
                />
              </Th>
            ) : null}
            <Th>What</Th>
            <Th>In the plan</Th>
            <Th>Agent sees</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.key} data-testid="autofill-item">
              {canEdit ? (
                <Td>
                  <Checkbox
                    aria-label={`Apply ${i.label}`}
                    checked={picked.has(i.key)}
                    onChange={() => toggle(i.key)}
                  />
                </Td>
              ) : null}
              <Td>
                <Badge tone="neutral" className="mr-1.5">
                  {KIND_LABEL[i.kind]}
                </Badge>
                {i.label}
              </Td>
              <Td className="text-muted">{i.current ?? '—'}</Td>
              <Td>
                <Mono>{i.proposed}</Mono>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            data-testid="autofill-apply"
            disabled={!chosen.length || apply.isPending}
            onClick={() => apply.mutate({ apply: chosen, ignore: [] })}
          >
            <Check /> Apply {chosen.length} change{chosen.length === 1 ? '' : 's'}
          </Button>
          <Button
            variant="secondary"
            disabled={!chosen.length || apply.isPending}
            onClick={() => apply.mutate({ apply: [], ignore: chosen })}
          >
            <EyeOff /> Ignore selected
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Small "cpu 12% · mem 40% · disk 71%" line for lists. */
export function MetricSummary({
  s,
}: {
  s: { cpuPct: number | null; memPct: number | null; diskPct: number | null; tempC: number | null } | null;
}) {
  if (!s) return <span className="text-muted">—</span>;
  return (
    <span className="font-mono text-xs text-muted">
      cpu {formatPct(s.cpuPct)} · mem {formatPct(s.memPct)} · disk {formatPct(s.diskPct)}
      {s.tempC != null ? ` · ${Math.round(s.tempC)} °C` : ''}
    </span>
  );
}
