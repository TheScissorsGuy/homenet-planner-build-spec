/**
 * Operations › Power-Loss Playbook (§11, Phase 15). The shutdown and boot order worked out from
 * device roles and service dependencies, the UPS readings agents report, and runs: a checklist
 * people tick off, or an automatic run that sends allowlisted shutdown / Wake-on-LAN actions to
 * agents. Automatic runs on UPS thresholds are off unless an owner turns them on.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  BatteryCharging,
  Check,
  Globe,
  Play,
  Power,
  SkipForward,
  Square,
  TriangleAlert,
  X,
} from 'lucide-react';
import { PLAYBOOK_TIERS, type PlaybookSettings, type PlaybookStage, type RunStep } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { formatDuration } from '@/lib/monitor';
import { usePlaybook, type PlaybookRun, type PlaybookView } from '@/lib/ops';
import { useApiMutation } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';

const KEYS = [['playbook'], ['agent-jobs'], ['audit']];

const BOOT_LABEL = { power: 'Powers on by itself', wol: 'Wake-on-LAN', manual: 'Press power' } as const;
const SHUTDOWN_LABEL = {
  agent: 'Agent shuts it down',
  'stay-on': 'Left on',
  manual: 'Shut down by hand',
} as const;
const STEP_TONE: Record<RunStep['status'], 'neutral' | 'info' | 'ok' | 'danger' | 'warn'> = {
  pending: 'neutral',
  sent: 'info',
  done: 'ok',
  failed: 'danger',
  timeout: 'warn',
  skipped: 'neutral',
};
const ACTION_LABEL: Record<RunStep['action'], string> = {
  'agent-shutdown': 'agent shutdown',
  wol: 'Wake-on-LAN',
  power: 'powers on',
  manual: 'by hand',
};

// ------------------------------------------------------------------------------------- plan

function StageList({
  stages,
  kind,
  settings,
  onOverride,
}: {
  stages: PlaybookStage[];
  kind: 'boot' | 'shutdown';
  settings: PlaybookSettings;
  onOverride?: (deviceId: string, v: string) => void;
}) {
  if (!stages.length)
    return <p className="p-4 text-sm text-muted">No active devices with a role in the playbook.</p>;
  return (
    <ol className="space-y-3" data-testid={`playbook-${kind}`}>
      {stages.map((st, i) => (
        <li key={st.key} className="rounded-md border border-border">
          <div className="flex items-center gap-2 border-b border-border bg-panel-2 px-3 py-1.5 text-sm font-medium">
            <span className="flex size-5 items-center justify-center rounded-full bg-accent/20 text-xs text-accent">
              {i + 1}
            </span>
            {st.label}
          </div>
          <Table>
            <tbody>
              {st.steps.map((s) => (
                <tr key={s.deviceId}>
                  <Td className="w-1/3 font-medium">
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: s.deviceId }}
                      className="hover:text-accent"
                    >
                      {s.name}
                    </Link>
                  </Td>
                  <Td className="text-xs">
                    {kind === 'boot' ? (
                      <>
                        {BOOT_LABEL[s.boot]}
                        {s.boot === 'wol' && s.mac ? <Mono className="ml-1">{s.mac}</Mono> : null}
                      </>
                    ) : (
                      SHUTDOWN_LABEL[s.shutdown]
                    )}
                  </Td>
                  <Td className="text-xs text-muted">
                    {s.after.length
                      ? `after ${s.after.length} dependenc${s.after.length === 1 ? 'y' : 'ies'}`
                      : ''}
                  </Td>
                  {onOverride ? (
                    <Td className="w-36">
                      <Select
                        aria-label={`Tier for ${s.name}`}
                        className="h-7 text-xs"
                        value={String(settings.overrides[s.deviceId] ?? '')}
                        onChange={(e) => onOverride(s.deviceId, e.target.value)}
                      >
                        <option value="">Tier: automatic</option>
                        {PLAYBOOK_TIERS.map((t) => (
                          <option key={t.tier} value={t.tier}>
                            {t.tier}: {t.label}
                          </option>
                        ))}
                        <option value="skip">Leave out</option>
                      </Select>
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------------- settings

function SettingsCard({ siteId, settings }: { siteId: string; settings: PlaybookSettings }) {
  const [s, setS] = useState(settings);
  const save = useApiMutation(
    (patch: Partial<PlaybookSettings>) => api.put(`/ops/playbook/settings?siteId=${siteId}`, patch),
    KEYS,
  );
  const num = (k: keyof PlaybookSettings, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input
        aria-label={label}
        type="number"
        value={String(s[k])}
        onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })}
      />
    </Field>
  );
  return (
    <Card>
      <CardHeader
        title="Automation"
        action={
          <Button
            size="sm"
            data-testid="save-playbook-settings"
            disabled={save.isPending}
            onClick={() => save.mutate({ ...s, overrides: undefined })}
          >
            Save
          </Button>
        }
      />
      <div className="space-y-3 p-4">
        <ErrorBox error={save.error} />
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={s.autoShutdown}
            onChange={(e) => setS({ ...s, autoShutdown: e.target.checked })}
            className="mt-0.5"
          />
          <span>
            Shut down automatically when the UPS runs low
            <span className="block text-xs text-muted">
              Sends shutdown actions to agents that allow them in actions.json, stage by stage.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={s.autoBoot}
            onChange={(e) => setS({ ...s, autoBoot: e.target.checked })}
            className="mt-0.5"
          />
          <span>
            Boot automatically when mains returns
            <span className="block text-xs text-muted">Only after an automatic shutdown.</span>
          </span>
        </label>
        <div className="grid grid-cols-2 gap-3">
          {num('chargeBelowPct', 'On battery below (%)')}
          {num('runtimeBelowSec', 'or runtime below (s)')}
          {num('bootDelaySec', 'Boot delay after mains (s)')}
          {num('shutdownWaitSec', 'Wait per shutdown stage (s)')}
          {num('stageTimeoutSec', 'Boot stage timeout (s)')}
        </div>
      </div>
    </Card>
  );
}

// -------------------------------------------------------------------------------------- runs

function RunCard({ run, canRun }: { run: PlaybookRun; canRun: boolean }) {
  const app = useApp();
  const cancel = useApiMutation(() => api.post(`/ops/playbook/runs/${run.id}/cancel`), KEYS);
  const mark = useApiMutation(
    (b: { deviceId: string; status: 'done' | 'skipped' | 'failed' }) =>
      api.post(`/ops/playbook/runs/${run.id}/steps`, b),
    KEYS,
  );
  const st = run.state;
  const running = run.status === 'running';
  return (
    <Card data-testid="playbook-run">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {run.kind === 'boot' ? 'Boot' : 'Shutdown'} · {run.mode === 'auto' ? 'automatic' : 'checklist'}
            <Badge tone={running ? 'warn' : run.status === 'done' ? 'ok' : 'neutral'}>{run.status}</Badge>
            <span className="text-xs font-normal text-muted">
              {run.trigger === 'ups' ? 'started by the UPS' : `by ${run.startedBy ?? '—'}`},{' '}
              {relativeTime(run.startedAt)}
            </span>
          </span>
        }
        action={
          running && canRun ? (
            <Button size="sm" variant="ghost" onClick={() => cancel.mutate(undefined)}>
              <Square /> Cancel
            </Button>
          ) : null
        }
      />
      <div className="space-y-3 p-4">
        <ErrorBox error={cancel.error ?? mark.error} />
        {st.stages.map((stage, i) => {
          const current = running && i === st.stageIndex;
          return (
            <div
              key={i}
              className={`rounded-md border ${current ? 'border-accent' : 'border-border'} ${
                running && i > st.stageIndex ? 'opacity-60' : ''
              }`}
            >
              <div className="border-b border-border px-3 py-1.5 text-sm font-medium">
                {i + 1}. {stage.label} {current ? <Badge tone="accent">now</Badge> : null}
              </div>
              {stage.steps.map((s) => (
                <div
                  key={s.deviceId}
                  data-testid="run-step"
                  className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-sm last:border-0"
                >
                  <span className="min-w-40 font-medium">{s.name}</span>
                  <span className="text-xs text-muted">{ACTION_LABEL[s.action]}</span>
                  <Badge tone={STEP_TONE[s.status]}>{s.status}</Badge>
                  {s.note ? <span className="text-xs text-warn">{s.note}</span> : null}
                  {current && app.can('editor') && ['pending', 'sent', 'timeout'].includes(s.status) ? (
                    <span className="ml-auto flex gap-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="step-done"
                        onClick={() => mark.mutate({ deviceId: s.deviceId, status: 'done' })}
                      >
                        <Check /> Done
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => mark.mutate({ deviceId: s.deviceId, status: 'skipped' })}
                      >
                        <SkipForward /> Skip
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => mark.mutate({ deviceId: s.deviceId, status: 'failed' })}
                      >
                        <X /> Failed
                      </Button>
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function StartRun({ siteId, view }: { siteId: string; view: PlaybookView }) {
  const [kind, setKind] = useState<'shutdown' | 'boot'>('shutdown');
  const [mode, setMode] = useState<'checklist' | 'auto'>('checklist');
  const start = useApiMutation(() => api.post('/ops/playbook/runs', { siteId, kind, mode }), KEYS);
  const busy = view.runs.some((r) => r.status === 'running');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Run kind"
        className="h-8 w-32 text-xs"
        value={kind}
        onChange={(e) => setKind(e.target.value as typeof kind)}
      >
        <option value="shutdown">Shutdown</option>
        <option value="boot">Boot</option>
      </Select>
      <Select
        aria-label="Run mode"
        className="h-8 w-56 text-xs"
        value={mode}
        onChange={(e) => setMode(e.target.value as typeof mode)}
      >
        <option value="checklist">Checklist (send nothing)</option>
        <option value="auto">Automatic (send actions)</option>
      </Select>
      <Button
        size="sm"
        data-testid="start-run"
        variant={mode === 'auto' && kind === 'shutdown' ? 'danger' : 'default'}
        disabled={start.isPending || busy}
        title={busy ? 'A run is in progress' : undefined}
        onClick={() => start.mutate(undefined)}
      >
        <Play /> Start
      </Button>
      <ErrorBox error={start.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------- page

export default function PlaybookPage() {
  const app = useApp();
  const siteId = useSiteId();
  const q = usePlaybook(siteId);
  const owner = app.can('owner');
  const setOverride = useApiMutation(
    (o: PlaybookSettings['overrides']) =>
      api.put(`/ops/playbook/settings?siteId=${siteId}`, { overrides: o }),
    KEYS,
  );
  if (q.isLoading || !siteId) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const v = q.data!;
  const running = v.runs.find((r) => r.status === 'running');
  const past = v.runs.filter((r) => r !== running);
  const override = (deviceId: string, val: string) => {
    const next = { ...v.settings.overrides };
    if (val === '') delete next[deviceId];
    else next[deviceId] = val === 'skip' ? 'skip' : Number(val);
    setOverride.mutate(next);
  };

  return (
    <div>
      <PageHeader
        title="Power-Loss Playbook"
        icon={Power}
        description="What to shut down first when the power fails, and what to start first when it's back: worked out from device roles and service dependencies."
        actions={owner ? <StartRun siteId={siteId} view={v} /> : null}
      />
      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="space-y-4">
          {running ? <RunCard run={running} canRun={owner} /> : null}
          {v.plan.warnings.length ? (
            <div className="space-y-1 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">
              {v.plan.warnings.map((w) => (
                <div key={w} className="flex items-start gap-2">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {w}
                </div>
              ))}
            </div>
          ) : null}
          {v.internet ? (
            <div
              data-testid="playbook-internet"
              className={
                v.internet.status === 'offline'
                  ? 'flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm'
                  : 'flex items-start gap-2 rounded-md border border-border bg-panel-2 px-3 py-2 text-sm'
              }
            >
              <Globe className="mt-0.5 size-4 shrink-0 text-muted" />
              <div>
                <span className="font-medium">Internet during a power cut: </span>
                {v.internet.summary}
                {v.internet.limitedBy ? (
                  <span className="text-muted"> Limited by {v.internet.limitedBy}.</span>
                ) : null}{' '}
                <Link to="/network/backup-internet" className="underline">
                  Backup internet
                </Link>
              </div>
            </div>
          ) : null}
          <Card>
            <Tabs defaultValue="shutdown" className="p-4">
              <TabsList>
                <TabsTrigger value="shutdown">Shutdown order</TabsTrigger>
                <TabsTrigger value="boot">Boot order</TabsTrigger>
              </TabsList>
              <ErrorBox error={setOverride.error} />
              <TabsContent value="shutdown" className="pt-4">
                <StageList
                  stages={v.plan.shutdown}
                  kind="shutdown"
                  settings={v.settings}
                  onOverride={owner ? override : undefined}
                />
              </TabsContent>
              <TabsContent value="boot" className="pt-4">
                <StageList
                  stages={v.plan.boot}
                  kind="boot"
                  settings={v.settings}
                  onOverride={owner ? override : undefined}
                />
              </TabsContent>
            </Tabs>
          </Card>
          {past.length ? (
            <Card>
              <CardHeader title="Past runs" />
              <Table>
                <thead>
                  <tr>
                    <Th>Started</Th>
                    <Th>Kind</Th>
                    <Th>By</Th>
                    <Th>Result</Th>
                  </tr>
                </thead>
                <tbody>
                  {past.map((r) => {
                    const steps = r.state.stages.flatMap((s) => s.steps);
                    const bad = steps.filter((s) => s.status === 'failed' || s.status === 'timeout').length;
                    return (
                      <tr key={r.id}>
                        <Td className="text-xs">{new Date(r.startedAt).toLocaleString()}</Td>
                        <Td>
                          {r.kind} · {r.mode}
                        </Td>
                        <Td className="text-xs">{r.trigger === 'ups' ? 'UPS' : r.startedBy}</Td>
                        <Td>
                          <Badge tone={r.status === 'done' ? (bad ? 'warn' : 'ok') : 'neutral'}>
                            {r.status}
                          </Badge>{' '}
                          {bad ? <span className="text-xs text-warn">{bad} step(s) failed</span> : null}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </Card>
          ) : null}
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader title="UPS" />
            {v.ups.length ? (
              <div className="divide-y divide-border" data-testid="ups-readings">
                {v.ups.map((u) => (
                  <div key={`${u.agentId}:${u.name}`} className="px-4 py-3 text-sm">
                    <div className="flex items-center gap-2 font-medium">
                      <BatteryCharging className="size-4 text-accent" />
                      {u.name}
                      <Badge tone={/OB|LB/.test(u.status) ? 'danger' : 'ok'}>{u.status}</Badge>
                    </div>
                    <div className="mt-1 text-xs text-muted">
                      via {u.agentName} · charge {u.chargePct == null ? '—' : `${Math.round(u.chargePct)}%`} ·
                      runtime {u.runtimeSec == null ? '—' : formatDuration(u.runtimeSec)}
                    </div>
                    {u.shouldShutdown ? (
                      <div className="mt-1 text-xs text-danger">Below the shutdown threshold.</div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No UPS readings" icon={BatteryCharging}>
                An agent on the machine the UPS is plugged into reports it through NUT. Turn on "UPS" in its
                settings on{' '}
                <Link to="/connect/agents" className="text-accent">
                  Connect › Agents
                </Link>
                .
              </EmptyState>
            )}
          </Card>
          {owner ? (
            <SettingsCard key={JSON.stringify(v.settings)} siteId={siteId} settings={v.settings} />
          ) : null}
          <Card className="p-4 text-xs text-muted">
            Automatic steps only use actions the device's own agent allows in its actions.json, and only when
            an owner has turned on "Allow control" for that agent. Everything else stays a checklist item.{' '}
            {v.wolAgents.length} agent(s) can send Wake-on-LAN.
          </Card>
        </div>
      </div>
    </div>
  );
}
