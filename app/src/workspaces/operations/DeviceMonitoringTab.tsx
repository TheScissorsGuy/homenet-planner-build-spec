/** Device page › Monitoring: live status, the device's agent, its metric charts and auto-fill review. */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { RadioTower } from 'lucide-react';
import type { DeviceDetail } from '@homenet/shared';
import { useApp } from '@/lib/app-state';
import { useAgent, useAgents, useMonitorLive } from '@/lib/monitor';
import { relativeTime } from '@/lib/utils';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState } from '@/components/common/common';
import { AgentCharts, AgentStatusBadge, AutofillReview, MetricSummary, RangeSelect } from './AgentParts';

export function DeviceMonitoringTab({ detail }: { detail: DeviceDetail }) {
  const app = useApp();
  const d = detail.device;
  const agents = useAgents(d.siteId);
  const live = useMonitorLive(d.siteId);
  const agent = (agents.data ?? []).find((a) => a.deviceId === d.id && a.status !== 'revoked');
  const full = useAgent(agent?.id);
  const [hours, setHours] = useState(24);
  const status = live.data?.devices[d.id];

  if (agents.isLoading) return <Spinner />;
  return (
    <div className="space-y-4" data-testid="device-monitoring">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-muted">Live status</span>
        {status ? (
          <Badge tone={status.state === 'up' ? 'ok' : 'danger'} data-testid="device-live">
            {status.state === 'up' ? 'Up' : 'Down'}
          </Badge>
        ) : (
          <Badge>Not monitored</Badge>
        )}
        {status ? (
          <span className="text-xs text-muted">
            {status.source === 'agent' ? 'from its agent' : `ping from ${status.by}`}
            {status.rttMs != null ? ` · ${Math.round(status.rttMs)} ms` : ''}
          </span>
        ) : null}
      </div>

      {!agent ? (
        <EmptyState title="No agent on this device" icon={RadioTower}>
          {app.can('owner') ? (
            <>
              <Link to="/connect/agents" className="text-accent">
                Pair an agent
              </Link>{' '}
              and link it to {d.name} for metrics and auto-fill. Devices without an agent can still show
              up/down when another agent has "Reachability" on.
            </>
          ) : (
            'An owner can pair an agent for this device in Connect › Agents.'
          )}
        </EmptyState>
      ) : (
        <>
          <Card>
            <CardHeader
              title={
                <span className="flex items-center gap-2">
                  <Link
                    to="/connect/agents"
                    search={{ agent: agent.id } as never}
                    className="hover:underline"
                  >
                    {agent.name}
                  </Link>
                  <AgentStatusBadge status={agent.status} />
                </span>
              }
              action={<RangeSelect hours={hours} onChange={setHours} />}
            />
            <div className="flex flex-wrap items-center gap-4 px-4 py-2 text-sm">
              <MetricSummary s={agent.summary} />
              <span className="text-xs text-muted">
                {agent.summary?.os ?? ''} · last report{' '}
                {agent.lastSeen ? relativeTime(agent.lastSeen) : 'never'}
              </span>
            </div>
          </Card>
          <AgentCharts deviceId={d.id} hours={hours} />
          <Card>
            <CardHeader
              title={
                <span>
                  Auto-fill{' '}
                  {full.data?.autofill.length ? (
                    <Badge tone="accent">{full.data.autofill.length}</Badge>
                  ) : null}
                </span>
              }
            />
            <div className="p-4">
              {full.data ? (
                <AutofillReview
                  key={full.data.reportAt}
                  agentId={agent.id}
                  items={full.data.autofill}
                  canEdit={app.can('editor')}
                />
              ) : (
                <Spinner />
              )}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
