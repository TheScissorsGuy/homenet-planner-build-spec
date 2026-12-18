/**
 * Operations › WAN / ISP (§11): uptime, latency and loss from agents' opt-in WAN probes, the outage
 * log, and speed tests. With no probing agent it explains how to turn the probe on.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Gauge, Globe } from 'lucide-react';
import { formatBps } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { formatDuration, useAgents, useWan } from '@/lib/monitor';
import { useApiMutation } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Mono, PageHeader } from '@/components/common/common';
import { TimeChart, type TimeSeries } from '@/components/common/TimeChart';
import { JobStatus } from './LiveMonitorPage';

const WAN_RANGES = [
  { hours: 6, label: '6 hours' },
  { hours: 24, label: '24 hours' },
  { hours: 24 * 7, label: '7 days' },
  { hours: 24 * 30, label: '30 days' },
  { hours: 24 * 90, label: '90 days' },
];

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <Card className="px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</div>
      {sub ? <div className="text-xs text-muted">{sub}</div> : null}
    </Card>
  );
}

export default function WanPage() {
  const app = useApp();
  const siteId = useSiteId();
  const [hours, setHours] = useState(24);
  const wan = useWan(siteId, hours);
  const agents = useAgents(siteId);
  const [speedAgent, setSpeedAgent] = useState('');
  const speed = useApiMutation(
    (id: string) => api.post(`/agents/${id}/speedtest`),
    [['monitor'], ['agent-jobs']],
  );
  const w = wan.data;

  const latency: TimeSeries[] = useMemo(
    () => [
      { name: 'Latency', points: (w?.chart ?? []).map((c) => [c.ts, c.rttMs]) },
      { name: 'Loss', points: (w?.chart ?? []).map((c) => [c.ts, c.lossPct]), right: true, type: 'bar' },
    ],
    [w],
  );
  const speeds: TimeSeries[] = useMemo(
    () => [
      {
        name: 'Download',
        points: (w?.speedtests ?? [])
          .filter((j) => j.status === 'done' && j.result?.downBps)
          .map((j) => [j.finishedAt ?? j.createdAt, j.result!.downBps!] as [string, number])
          .reverse(),
      },
    ],
    [w],
  );
  const speedCapable = (agents.data ?? []).filter((a) => a.status === 'online' && a.config.speedTestUrl);

  if (wan.isLoading) return <Spinner />;
  const s = w?.summary;
  return (
    <div>
      <PageHeader
        title="WAN / ISP"
        icon={Globe}
        description="Is the internet up, and how good is it? Measured by your agents' opt-in WAN probe."
        actions={
          <Select
            aria-label="Time range"
            className="h-8 w-32 text-xs"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {WAN_RANGES.map((r) => (
              <option key={r.hours} value={r.hours}>
                {r.label}
              </option>
            ))}
          </Select>
        }
      />
      <ErrorBox error={wan.error} />
      {!w?.probing.length && !s?.samples ? (
        <EmptyState title="The WAN probe is off" icon={Globe}>
          It's off by default because it contacts hosts on the internet. Turn on "WAN probe" in an agent's
          settings on{' '}
          <Link to="/connect/agents" className="text-accent">
            Connect › Agents
          </Link>
          . Each report it makes a TCP connection to a couple of well-known hosts (by default{' '}
          <Mono>1.1.1.1:53</Mono> and <Mono>9.9.9.9:53</Mono>).
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="wan-stats">
            <Stat
              label="Right now"
              value={s?.up == null ? '—' : s.up ? 'Up' : 'Down'}
              tone={s?.up == null ? '' : s.up ? 'text-ok' : 'text-danger'}
              sub={w?.probing.map((p) => p.name).join(', ')}
            />
            <Stat
              label="Uptime"
              value={s?.uptimePct == null ? '—' : `${s.uptimePct.toFixed(s.uptimePct >= 99.95 ? 2 : 1)}%`}
              sub={`${s?.samples ?? 0} samples`}
            />
            <Stat
              label="Latency"
              value={s?.avgRttMs == null ? '—' : `${Math.round(s.avgRttMs)} ms`}
              sub={s?.p95RttMs == null ? undefined : `p95 ${Math.round(s.p95RttMs)} ms`}
            />
            <Stat
              label="Packet loss"
              value={s?.avgLossPct == null ? '—' : `${s.avgLossPct.toFixed(1)}%`}
              tone={s?.avgLossPct && s.avgLossPct > 2 ? 'text-warn' : ''}
            />
          </div>

          <Card>
            <CardHeader title="Latency and loss" />
            <TimeChart
              className="p-2"
              series={latency}
              format={(v) => `${Math.round(v)} ms`}
              formatRight={(v) => `${Math.round(v)}%`}
              min={0}
              height={260}
              testId="wan-chart"
            />
          </Card>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader title={`Outages (${s?.outages.length ?? 0})`} />
              {s?.outages.length ? (
                <Table data-testid="outages">
                  <thead>
                    <tr>
                      <Th>Started</Th>
                      <Th>Lasted</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...s.outages].reverse().map((o) => (
                      <tr key={o.start}>
                        <Td>{new Date(o.start).toLocaleString()}</Td>
                        <Td>
                          {o.end ? (
                            formatDuration(o.durationSec)
                          ) : (
                            <Badge tone="danger">ongoing · {formatDuration(o.durationSec)}</Badge>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="p-4 text-sm text-muted">No outages in this range.</p>
              )}
            </Card>

            <Card>
              <CardHeader
                title="Speed tests"
                action={
                  app.can('editor') && speedCapable.length ? (
                    <div className="flex gap-2">
                      <Select
                        aria-label="Speed test from"
                        className="h-8 w-40 text-xs"
                        value={speedAgent || speedCapable[0]!.id}
                        onChange={(e) => setSpeedAgent(e.target.value)}
                      >
                        {speedCapable.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </Select>
                      <Button
                        size="sm"
                        disabled={speed.isPending}
                        onClick={() => speed.mutate(speedAgent || speedCapable[0]!.id)}
                      >
                        <Gauge /> Run
                      </Button>
                    </div>
                  ) : null
                }
              />
              <ErrorBox error={speed.error} />
              {w?.speedtests.length ? (
                <>
                  <TimeChart className="p-2" series={speeds} format={formatBps} min={0} height={160} />
                  <Table>
                    <thead>
                      <tr>
                        <Th>When</Th>
                        <Th>From</Th>
                        <Th>Result</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {w.speedtests.slice(0, 10).map((j) => (
                        <tr key={j.id}>
                          <Td className="text-xs">{relativeTime(j.createdAt)}</Td>
                          <Td>{j.agentName}</Td>
                          <Td>
                            <JobStatus job={j} />
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </>
              ) : (
                <p className="p-4 text-sm text-muted">
                  No speed tests yet. Set a speed test URL in an agent's settings (a file on a server you
                  choose), then run one here or schedule it there.
                </p>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
