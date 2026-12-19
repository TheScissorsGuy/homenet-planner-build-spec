/**
 * The agent page's Actions tab (Phase 15). Control needs two switches: the host's own
 * actions.json (what the agent reports here, names only) and "Allow control" set by an owner.
 * Buttons appear only for what both allow; the agent checks every job again before running it.
 */
import { useState } from 'react';
import { Power, RefreshCw, Radar, Send, ShieldAlert } from 'lucide-react';
import {
  AGENT_ACTION_LABELS,
  discoveryCidrErrors,
  type AgentAction,
  type AgentDetail,
  type AgentJobView,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { AGENT_KEYS, useAgentJobs } from '@/lib/monitor';
import { useApiMutation } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Card, CardHeader, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, Field, Mono } from '@/components/common/common';
import { JobStatus } from '@/workspaces/operations/LiveMonitorPage';

const KEYS = [...AGENT_KEYS, ['audit'], ['discovery']];

function describeJob(p: AgentJobView['params']): string {
  if (p.kind === 'action') return `${AGENT_ACTION_LABELS[p.action]}${p.target ? ` ${p.target}` : ''}`;
  if (p.kind === 'discovery') return `Sweep ${p.cidrs.join(', ')}`;
  if (p.kind === 'integration-fetch') return `Integration sync (${p.integration})`;
  return p.kind === 'config-pull' ? 'Config pull' : p.kind;
}

/** Pick a name from an allowlist, or type one when the list allows any (`*`). */
function NamePick({
  label,
  list,
  value,
  onChange,
}: {
  label: string;
  list: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  if (list.includes('*'))
    return (
      <Input aria-label={label} className="h-8" value={value} onChange={(e) => onChange(e.target.value)} />
    );
  return (
    <Select aria-label={label} className="h-8" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose…</option>
      {list.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </Select>
  );
}

export function AgentActionsPane({ a }: { a: AgentDetail }) {
  const app = useApp();
  const siteId = useSiteId();
  const owner = app.can('owner');
  const c = a.controls;
  const online = a.status === 'online';
  const jobs = useAgentJobs(siteId, undefined, 100);
  const mine = (jobs.data ?? [])
    .filter(
      (j) =>
        j.agentId === a.id && ['action', 'discovery', 'config-pull', 'integration-fetch'].includes(j.kind),
    )
    .slice(0, 15);

  const toggle = useApiMutation(
    (controlEnabled: boolean) => api.patch(`/agents/${a.id}`, { controlEnabled }),
    KEYS,
  );
  const act = useApiMutation(
    (body: { action: AgentAction; target?: string; broadcast?: string }) =>
      api.post(`/agents/${a.id}/actions`, body),
    KEYS,
  );
  const sweep = useApiMutation(
    (body: { cidrs: string[]; ping: boolean; mdns: boolean }) =>
      api.post('/agents/discovery', { agentId: a.id, ...body }),
    KEYS,
  );

  const [service, setService] = useState('');
  const [container, setContainer] = useState('');
  const [script, setScript] = useState('');
  const [mac, setMac] = useState('');
  const [broadcast, setBroadcast] = useState('');
  const [cidrs, setCidrs] = useState('');
  const [ping, setPing] = useState(true);
  const [mdns, setMdns] = useState(true);
  const [confirm, setConfirm] = useState<'reboot' | 'shutdown' | null>(null);
  const cidrList = cidrs
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const cidrErrors = cidrList.length ? discoveryCidrErrors(cidrList) : [];
  const can = owner && a.controlEnabled && online;

  return (
    <div className="space-y-4" data-testid="agent-actions">
      <Card>
        <CardHeader title="Control" />
        <div className="space-y-3 p-4 text-sm">
          {owner ? (
            <label className="flex items-start gap-2">
              <Checkbox
                data-testid="control-enabled"
                className="mt-0.5"
                checked={a.controlEnabled}
                disabled={toggle.isPending}
                onChange={(e) => toggle.mutate(e.target.checked)}
              />
              <span>
                Allow control
                <span className="block text-xs text-muted">
                  Lets owners send the actions this host allows. Off by default. Every action is recorded in
                  the audit log.
                </span>
              </span>
            </label>
          ) : (
            <p className="text-muted">
              Control is {a.controlEnabled ? 'on' : 'off'}. Only owners can send actions.
            </p>
          )}
          <ErrorBox error={toggle.error} />
          {c ? (
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted" data-testid="agent-controls">
              <span>Reboot {c.reboot ? 'yes' : 'no'}</span>
              <span>Shutdown {c.shutdown ? 'yes' : 'no'}</span>
              <span>Wake-on-LAN {c.wol ? 'yes' : 'no'}</span>
              <span>Discovery {c.discovery ? 'yes' : 'no'}</span>
              <span>Services {c.services.join(', ') || 'none'}</span>
              <span>Containers {c.containers.join(', ') || 'none'}</span>
              <span>Scripts {c.scripts.map((s) => s.id).join(', ') || 'none'}</span>
              <span>Credentials {c.credentials.join(', ') || 'none'}</span>
            </div>
          ) : (
            <div className="flex items-start gap-2 rounded-md border border-border bg-panel-2 px-3 py-2 text-xs text-muted">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" />
              <span>
                This host has no <Mono>actions.json</Mono>, so it allows nothing. Create one in the agent's
                folder listing what it may do, then run <Mono>homenet-agent controls</Mono> on the host to
                check it. See the agent README.
              </span>
            </div>
          )}
        </div>
      </Card>

      {c && owner && a.controlEnabled ? (
        <Card>
          <CardHeader title="Actions" />
          <div className="space-y-3 p-4">
            {!online ? (
              <p className="text-sm text-warn">The agent is offline; actions wait until it polls.</p>
            ) : null}
            <ErrorBox error={act.error} />
            <div className="flex flex-wrap gap-2">
              {c.reboot ? (
                <Button size="sm" variant="secondary" disabled={!can} onClick={() => setConfirm('reboot')}>
                  <RefreshCw /> Reboot
                </Button>
              ) : null}
              {c.shutdown ? (
                <Button size="sm" variant="secondary" disabled={!can} onClick={() => setConfirm('shutdown')}>
                  <Power /> Shut down
                </Button>
              ) : null}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {c.services.length ? (
                <Field label={AGENT_ACTION_LABELS['restart-service']}>
                  <div className="flex gap-2">
                    <NamePick label="Service" list={c.services} value={service} onChange={setService} />
                    <Button
                      size="sm"
                      disabled={!can || !service}
                      onClick={() => act.mutate({ action: 'restart-service', target: service })}
                    >
                      Restart
                    </Button>
                  </div>
                </Field>
              ) : null}
              {c.containers.length ? (
                <Field label={AGENT_ACTION_LABELS['restart-container']}>
                  <div className="flex gap-2">
                    <NamePick
                      label="Container"
                      list={c.containers}
                      value={container}
                      onChange={setContainer}
                    />
                    <Button
                      size="sm"
                      disabled={!can || !container}
                      onClick={() => act.mutate({ action: 'restart-container', target: container })}
                    >
                      Restart
                    </Button>
                  </div>
                </Field>
              ) : null}
              {c.scripts.length ? (
                <Field label={AGENT_ACTION_LABELS.script}>
                  <div className="flex gap-2">
                    <Select
                      aria-label="Script"
                      className="h-8"
                      value={script}
                      onChange={(e) => setScript(e.target.value)}
                    >
                      <option value="">Choose…</option>
                      {c.scripts.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label || s.id}
                        </option>
                      ))}
                    </Select>
                    <Button
                      size="sm"
                      data-testid="run-script"
                      disabled={!can || !script}
                      onClick={() => act.mutate({ action: 'script', target: script })}
                    >
                      Run
                    </Button>
                  </div>
                </Field>
              ) : null}
              {c.wol ? (
                <Field label="Wake-on-LAN (sent from this host)">
                  <div className="flex gap-2">
                    <Input
                      aria-label="MAC to wake"
                      className="h-8 font-mono"
                      placeholder="aa:bb:cc:dd:ee:ff"
                      value={mac}
                      onChange={(e) => setMac(e.target.value)}
                    />
                    <Input
                      aria-label="Broadcast"
                      className="h-8 w-36 font-mono"
                      placeholder="255.255.255.255"
                      value={broadcast}
                      onChange={(e) => setBroadcast(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={!can || !mac.trim()}
                      onClick={() =>
                        act.mutate({ action: 'wol', target: mac.trim(), broadcast: broadcast.trim() })
                      }
                    >
                      <Send /> Wake
                    </Button>
                  </div>
                </Field>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      {c?.discovery && app.can('editor') && a.controlEnabled ? (
        <Card>
          <CardHeader title="Discovery sweep" />
          <div className="space-y-3 p-4">
            <p className="text-xs text-muted">
              Pings each address, asks for mDNS names and reads the ARP cache, from this host. Private IPv4
              ranges only, /22 at most. Unknown hosts land in the discovery queue for you to approve.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Input
                aria-label="Ranges to sweep"
                data-testid="sweep-cidrs"
                className="h-8 w-72 font-mono"
                placeholder="192.168.1.0/24"
                value={cidrs}
                onChange={(e) => setCidrs(e.target.value)}
              />
              <label className="flex items-center gap-1 text-sm">
                <Checkbox checked={ping} onChange={(e) => setPing(e.target.checked)} /> ping
              </label>
              <label className="flex items-center gap-1 text-sm">
                <Checkbox checked={mdns} onChange={(e) => setMdns(e.target.checked)} /> mDNS
              </label>
              <Button
                size="sm"
                data-testid="start-sweep"
                disabled={!online || !cidrList.length || cidrErrors.length > 0 || sweep.isPending}
                onClick={() => sweep.mutate({ cidrs: cidrList, ping, mdns })}
              >
                <Radar /> Sweep
              </Button>
            </div>
            {cidrErrors.length ? <p className="text-xs text-danger">{cidrErrors.join('; ')}</p> : null}
            <ErrorBox error={sweep.error} />
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Recent actions" />
        {mine.length ? (
          <Table data-testid="action-jobs">
            <thead>
              <tr>
                <Th>When</Th>
                <Th>What</Th>
                <Th>By</Th>
                <Th>Result</Th>
              </tr>
            </thead>
            <tbody>
              {mine.map((j) => (
                <tr key={j.id}>
                  <Td className="text-xs">{relativeTime(j.createdAt)}</Td>
                  <Td className="text-xs">{describeJob(j.params)}</Td>
                  <Td className="text-xs">{j.requestedBy ?? '—'}</Td>
                  <Td>
                    <JobStatus job={j} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className="p-4 text-sm text-muted">No actions yet.</p>
        )}
      </Card>

      {confirm ? (
        <Dialog open onOpenChange={(o) => !o && setConfirm(null)}>
          <DialogContent
            title={`${confirm === 'reboot' ? 'Reboot' : 'Shut down'} ${a.name}?`}
            description={
              confirm === 'shutdown'
                ? 'It stays off until someone powers it on or wakes it.'
                : 'Anything running on it goes down for a minute or two.'
            }
            footer={
              <>
                <Button variant="ghost" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  data-testid="confirm-action"
                  onClick={() => act.mutate({ action: confirm }, { onSettled: () => setConfirm(null) })}
                >
                  {confirm === 'reboot' ? 'Reboot' : 'Shut down'}
                </Button>
              </>
            }
          >
            <ErrorBox error={act.error} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
