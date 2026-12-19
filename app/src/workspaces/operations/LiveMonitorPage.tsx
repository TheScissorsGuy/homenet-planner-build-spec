/**
 * Operations › Live Monitor (§11): agent status, live device up/down, metric charts per agent,
 * monitoring alerts and recent tests. Everything here comes from paired agents.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Activity, BellRing, Map as MapIcon, RadioTower } from 'lucide-react';
import { formatBps, type AgentJobView } from '@homenet/shared';
import { useSiteId } from '@/lib/app-state';
import { useAgentJobs, useAgents, useMonitorLive } from '@/lib/monitor';
import { useAlerts, useDevices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { relativeTime } from '@/lib/utils';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Select } from '@/components/ui/input';
import { EmptyState, ErrorBox, PageHeader } from '@/components/common/common';
import { AgentCharts, AgentStatusBadge, MetricSummary, RangeSelect } from './AgentParts';

const JOB_TONE = { queued: 'neutral', sent: 'info', done: 'ok', failed: 'danger', expired: 'warn' } as const;

/** A job's state and, when it's done, its headline result. */
export function JobStatus({ job }: { job: AgentJobView }) {
  const r = job.result;
  let text = '';
  if (job.status === 'done' && r) {
    if (job.kind === 'iperf3') text = formatBps(r.receivedBps ?? r.sentBps);
    else if (job.kind === 'speedtest') text = `↓ ${formatBps(r.downBps)}`;
    else if (job.kind === 'traceroute') text = `${r.hops?.length ?? 0} hops`;
    else if (job.kind === 'discovery') text = `${r.hosts?.length ?? 0} hosts`;
    else if (job.kind === 'action' && r.output) text = r.output.slice(0, 120);
  }
  return (
    <span className="inline-flex items-center gap-2" data-testid="job-status">
      <Badge tone={JOB_TONE[job.status]}>{job.status}</Badge>
      {text ? <span className="font-mono text-xs">{text}</span> : null}
      {job.status === 'failed' && r?.error ? <span className="text-xs text-danger">{r.error}</span> : null}
    </span>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <Card className="px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</div>
    </Card>
  );
}

export default function LiveMonitorPage() {
  const siteId = useSiteId();
  const agents = useAgents(siteId);
  const live = useMonitorLive(siteId);
  const alerts = useAlerts(siteId);
  const devices = useDevices(siteId);
  const jobs = useAgentJobs(siteId, undefined, 15);
  const [url, setUrl] = useUrlState();
  const [hours, setHours] = useState(6);
  const list = agents.data ?? [];
  const chartAgent = String(url.agent ?? list.find((a) => a.status === 'online')?.id ?? '');

  const monitorAlerts = (alerts.data ?? []).filter((a) => a.source === 'agent' || a.source === 'wan');
  const deviceName = useMemo(() => new Map((devices.data ?? []).map((d) => [d.id, d.name])), [devices.data]);
  const states = Object.entries(live.data?.devices ?? {});
  const down = states.filter(([, s]) => s.state === 'down');

  if (agents.isLoading) return <Spinner />;
  return (
    <div>
      <PageHeader
        title="Live Monitor"
        icon={Activity}
        description="Status, metrics and alerts from your agents. Data stays on this server."
        actions={
          <>
            <Link to="/network/map" search={{ overlay: 'status' } as never} className="text-sm text-accent">
              <MapIcon className="mr-1 inline size-4" />
              Status on the map
            </Link>
            <Link to="/connect/agents" className="text-sm text-accent">
              <RadioTower className="mr-1 inline size-4" />
              Agents
            </Link>
          </>
        }
      />
      <ErrorBox error={agents.error ?? live.error} />
      {!list.length ? (
        <EmptyState title="No agents paired" icon={RadioTower}>
          <Link to="/connect/agents" className="text-accent">
            Pair an agent
          </Link>{' '}
          to see live status and metrics.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="monitor-stats">
            <Stat
              label="Agents online"
              value={`${list.filter((a) => a.status === 'online').length} / ${list.filter((a) => a.status !== 'revoked').length}`}
            />
            <Stat label="Devices up" value={String(states.length - down.length)} tone="text-ok" />
            <Stat label="Devices down" value={String(down.length)} tone={down.length ? 'text-danger' : ''} />
            <Stat
              label="Open monitoring alerts"
              value={String(monitorAlerts.length)}
              tone={monitorAlerts.length ? 'text-warn' : ''}
            />
          </div>

          <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
            <Card>
              <CardHeader title="Agents" />
              <Table>
                <thead>
                  <tr>
                    <Th>Agent</Th>
                    <Th>Status</Th>
                    <Th>Now</Th>
                    <Th>Last seen</Th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((a) => (
                    <tr
                      key={a.id}
                      className={`cursor-pointer hover:bg-panel-2 ${chartAgent === a.id ? 'bg-panel-2' : ''}`}
                      onClick={() => setUrl({ agent: a.id })}
                      data-testid="monitor-agent"
                    >
                      <Td className="font-medium">
                        {a.name}
                        {a.deviceName && a.deviceName !== a.name ? (
                          <span className="ml-1 text-xs font-normal text-muted">{a.deviceName}</span>
                        ) : null}
                      </Td>
                      <Td>
                        <AgentStatusBadge status={a.status} />
                      </Td>
                      <Td>
                        <MetricSummary s={a.status === 'online' ? a.summary : null} />
                      </Td>
                      <Td className="text-xs text-muted">
                        {a.lastSeen ? relativeTime(a.lastSeen) : 'never'}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>

            <Card>
              <CardHeader
                title={
                  <span className="flex items-center gap-2">
                    <BellRing className="size-4" /> Alerts
                  </span>
                }
              />
              {monitorAlerts.length ? (
                <ul className="divide-y divide-border text-sm" data-testid="monitor-alerts">
                  {monitorAlerts.map((al) => (
                    <li key={al.id} className="flex items-start gap-2 px-4 py-2">
                      <Badge
                        tone={
                          al.severity === 'error' ? 'danger' : al.severity === 'warning' ? 'warn' : 'info'
                        }
                      >
                        {al.severity}
                      </Badge>
                      <div className="min-w-0">
                        <p>{al.message}</p>
                        <p className="text-xs text-muted">
                          {relativeTime(al.createdAt)}
                          {al.status === 'acknowledged' ? ' · acknowledged' : ''}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="p-4 text-sm text-muted">All quiet.</p>
              )}
            </Card>
          </div>

          {down.length ? (
            <Card>
              <CardHeader title="Down right now" />
              <ul className="divide-y divide-border text-sm" data-testid="devices-down">
                {down.map(([id, s]) => (
                  <li key={id} className="flex items-center justify-between px-4 py-2">
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: id }}
                      className="font-medium hover:underline"
                    >
                      {deviceName.get(id) ?? id}
                    </Link>
                    <span className="text-xs text-muted">
                      {s.source === 'agent' ? 'its agent stopped reporting' : `no answer to ${s.by}`}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <Card>
            <CardHeader
              title="Metrics"
              action={
                <div className="flex gap-2">
                  <Select
                    aria-label="Agent"
                    className="h-8 w-48 text-xs"
                    value={chartAgent}
                    onChange={(e) => setUrl({ agent: e.target.value })}
                  >
                    {list.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                  <RangeSelect hours={hours} onChange={setHours} />
                </div>
              }
            />
            <div className="p-3">
              {chartAgent ? <AgentCharts agentId={chartAgent} hours={hours} /> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Recent tests" />
            {jobs.data?.length ? (
              <Table>
                <thead>
                  <tr>
                    <Th>Test</Th>
                    <Th>Between</Th>
                    <Th>Result</Th>
                    <Th>When</Th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.data.map((j) => (
                    <tr key={j.id}>
                      <Td>
                        <Badge>{j.kind}</Badge>
                      </Td>
                      <Td className="text-sm">
                        {j.agentName}
                        {j.peerName ? ` → ${j.peerName}` : ''}
                        {j.kind === 'traceroute' && j.params.kind === 'traceroute'
                          ? ` → ${(j.peerDeviceId && deviceName.get(j.peerDeviceId)) || j.params.target}`
                          : ''}
                      </Td>
                      <Td>
                        <JobStatus job={j} />
                      </Td>
                      <Td className="text-xs text-muted">{relativeTime(j.createdAt)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <p className="p-4 text-sm text-muted">
                No tests yet. Run throughput, traceroute or speed tests from an agent's Tests tab.
              </p>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
