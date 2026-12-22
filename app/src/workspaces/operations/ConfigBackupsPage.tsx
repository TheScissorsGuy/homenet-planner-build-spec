/**
 * Operations › Config Backups (§11, Phase 15). A chosen agent on the LAN pulls each device's
 * config with credentials that live only in that host's credentials.json; this server stores a
 * credential *reference* (a name) and the masked config. Each change is a version with a diff;
 * a change outside a maintenance window raises an alert.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Download, FileClock, Pencil, Pin, PinOff, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { AgentView, ConfigPreset, DiffHunk } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useAgents } from '@/lib/monitor';
import {
  CONFIG_KEYS,
  useConfigDiff,
  useConfigPresets,
  useConfigTargets,
  useConfigVersion,
  useConfigVersions,
  type ConfigTargetView,
} from '@/lib/ops';
import { useApiMutation, useDevices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { withBase } from '@/lib/base';

// ------------------------------------------------------------------------------------ diff view

export function DiffView({ hunks, testId }: { hunks: DiffHunk[]; testId?: string }) {
  if (!hunks.length) return <p className="p-4 text-sm text-muted">No differences.</p>;
  return (
    <div className="overflow-x-auto font-mono text-xs" data-testid={testId}>
      {hunks.map((h, i) => (
        <div key={i} className="border-b border-border last:border-0">
          <div className="bg-panel-2 px-3 py-1 text-muted">
            @@ -{h.aStart},{h.aLen} +{h.bStart},{h.bLen} @@
          </div>
          {h.lines.map((l, j) => (
            <div
              key={j}
              className={`flex whitespace-pre ${
                l.op === 'add' ? 'bg-ok/10 text-ok' : l.op === 'del' ? 'bg-danger/10 text-danger' : ''
              }`}
            >
              <span className="w-10 shrink-0 pr-2 text-right text-muted/60 select-none">{l.a ?? ''}</span>
              <span className="w-10 shrink-0 pr-2 text-right text-muted/60 select-none">{l.b ?? ''}</span>
              <span className="w-4 shrink-0 select-none">
                {l.op === 'add' ? '+' : l.op === 'del' ? '−' : ' '}
              </span>
              <span>{l.text}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------- the editor

interface Draft {
  name: string;
  deviceId: string;
  preset: string;
  method: 'ssh' | 'https' | 'file';
  agentId: string;
  host: string;
  port: string;
  command: string;
  path: string;
  credentialRef: string;
  everyHours: string;
  ignore: string;
  mask: string;
  enabled: boolean;
  notes: string;
}

const lines = (s: string) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

function draftOf(t: ConfigTargetView | null, deviceId?: string): Draft {
  return {
    name: t?.name ?? '',
    deviceId: t?.deviceId ?? deviceId ?? '',
    preset: t?.preset ?? 'ssh',
    method: t?.method ?? 'ssh',
    agentId: t?.agentId ?? '',
    host: t?.host ?? '',
    port: String(t?.port ?? 22),
    command: t?.command ?? '',
    path: t?.path ?? '',
    credentialRef: t?.credentialRef ?? '',
    everyHours: String(t?.everyHours ?? 24),
    ignore: (t?.ignore ?? []).join('\n'),
    mask: (t?.mask ?? []).join('\n'),
    enabled: t?.enabled ?? true,
    notes: t?.notes ?? '',
  };
}

function TargetDialog({
  target,
  deviceId,
  onClose,
}: {
  target: ConfigTargetView | null;
  deviceId?: string;
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const agents = useAgents(siteId);
  const presets = useConfigPresets();
  const [d, setD] = useState<Draft>(() => draftOf(target, deviceId));
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const save = useApiMutation((body: object) => {
    return target
      ? api.patch(`/ops/config-targets/${target.id}`, body)
      : api.post('/ops/config-targets', { siteId, ...body });
  }, CONFIG_KEYS);

  const applyPreset = (p: ConfigPreset) =>
    set({ preset: p.id, method: p.method, port: String(p.port), command: p.command, path: p.path });
  const agent: AgentView | undefined = agents.data?.find((a) => a.id === d.agentId);
  const creds = agent?.controls?.credentials ?? [];
  const preset = presets.data?.find((p) => p.id === d.preset);

  const submit = () => {
    const body = {
      name: d.name.trim(),
      ...(target ? {} : { deviceId: d.deviceId }),
      preset: d.preset,
      method: d.method,
      agentId: d.agentId || null,
      host: d.method === 'file' ? '' : d.host.trim(),
      port: Number(d.port) || 0,
      command: d.method === 'ssh' ? d.command.trim() : '',
      path: d.method === 'ssh' ? '' : d.path.trim(),
      credentialRef: d.credentialRef.trim(),
      everyHours: Number(d.everyHours) || 0,
      ignore: lines(d.ignore),
      mask: lines(d.mask),
      enabled: d.enabled,
      notes: d.notes.trim() || null,
    };
    save.mutate(body, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="w-[min(760px,calc(100vw-2rem))]"
        title={target ? `Edit ${target.name}` : 'Add a config backup'}
        description="An agent on your LAN pulls the config. Passwords and keys stay in that host's credentials.json; here you only name which credential to use."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="save-config-target"
              disabled={save.isPending || !d.name.trim() || !d.deviceId}
              onClick={submit}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Name">
            <Input
              aria-label="Name"
              value={d.name}
              onChange={(e) => set({ name: e.target.value })}
              placeholder="Core switch running-config"
            />
          </Field>
          <Field label="Device">
            <Select
              aria-label="Device"
              value={d.deviceId}
              disabled={!!target || !!deviceId}
              onChange={(e) => set({ deviceId: e.target.value })}
            >
              <option value="">Choose…</option>
              {(devices.data ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Kind of device" hint={preset?.hint}>
            <Select
              aria-label="Preset"
              value={d.preset}
              onChange={(e) => {
                const p = presets.data?.find((x) => x.id === e.target.value);
                if (p) applyPreset(p);
              }}
            >
              {(presets.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Pulled by agent"
            hint={
              agent && !agent.controls
                ? 'This agent has no actions.json yet, so it will refuse pulls.'
                : 'Must be on the same LAN as the device.'
            }
          >
            <Select aria-label="Agent" value={d.agentId} onChange={(e) => set({ agentId: e.target.value })}>
              <option value="">None (paused)</option>
              {(agents.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} {a.status !== 'online' ? `(${a.status})` : ''}
                </option>
              ))}
            </Select>
          </Field>
          {d.method !== 'file' ? (
            <>
              <Field label="Host (LAN address or name)">
                <Input
                  aria-label="Host"
                  value={d.host}
                  onChange={(e) => set({ host: e.target.value })}
                  placeholder="10.0.10.2"
                />
              </Field>
              <Field label="Port">
                <Input
                  aria-label="Port"
                  type="number"
                  value={d.port}
                  onChange={(e) => set({ port: e.target.value })}
                />
              </Field>
            </>
          ) : null}
          {d.method === 'ssh' ? (
            <Field label="Command" className="md:col-span-2" hint="Its output is the config.">
              <Input
                aria-label="Command"
                className="font-mono"
                value={d.command}
                onChange={(e) => set({ command: e.target.value })}
              />
            </Field>
          ) : (
            <Field
              label={d.method === 'https' ? 'URL path' : 'File path on the agent host'}
              className="md:col-span-2"
              hint={d.method === 'file' ? 'It must also be listed under "files" in actions.json.' : undefined}
            >
              <Input
                aria-label="Path"
                className="font-mono"
                value={d.path}
                onChange={(e) => set({ path: e.target.value })}
              />
            </Field>
          )}
          <Field
            label="Credential reference"
            hint={
              creds.length
                ? `This agent has: ${creds.join(', ')}`
                : 'A name from credentials.json on the agent host, e.g. core-switch. Never a password.'
            }
          >
            <Input
              aria-label="Credential reference"
              list="cred-names"
              value={d.credentialRef}
              onChange={(e) => set({ credentialRef: e.target.value })}
              placeholder="core-switch"
              autoComplete="off"
            />
            <datalist id="cred-names">
              {creds.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </Field>
          <Field label="Pull every (hours)" hint="0: only when you click Pull.">
            <Input
              aria-label="Pull every"
              type="number"
              min={0}
              value={d.everyHours}
              onChange={(e) => set({ everyHours: e.target.value })}
            />
          </Field>
          <Field
            label="Ignore lines matching (one pattern per line)"
            hint="Timestamps or counters that change on every pull."
          >
            <Textarea
              aria-label="Ignore"
              rows={3}
              className="font-mono text-xs"
              value={d.ignore}
              onChange={(e) => set({ ignore: e.target.value })}
            />
          </Field>
          <Field
            label="Also mask (one pattern per line)"
            hint="Masked on the agent before upload, in addition to the built-in rules."
          >
            <Textarea
              aria-label="Mask"
              rows={3}
              className="font-mono text-xs"
              value={d.mask}
              onChange={(e) => set({ mask: e.target.value })}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={d.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Enabled
          </label>
        </div>
        <div className="mt-3">
          <ErrorBox error={save.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------- one target

function StatusCell({ t }: { t: ConfigTargetView }) {
  const st = t.state;
  if (!t.enabled) return <Badge>paused</Badge>;
  if (!st?.lastStatus) return <span className="text-xs text-muted">never pulled</span>;
  if (st.lastStatus === 'pending') return <Badge tone="info">pulling…</Badge>;
  if (st.lastStatus === 'failed')
    return (
      <Badge tone="danger" title={st.lastError ?? undefined}>
        failed
      </Badge>
    );
  return <Badge tone="ok">ok</Badge>;
}

function TargetDetail({ t }: { t: ConfigTargetView }) {
  const app = useApp();
  const versions = useConfigVersions(t.id);
  const [toId, setToId] = useState<string>('');
  const [fromId, setFromId] = useState<string>('');
  const [showFull, setShowFull] = useState(false);
  const list = versions.data ?? [];
  const to = toId || list[0]?.id || '';
  const diff = useConfigDiff(to || undefined, fromId || undefined);
  const full = useConfigVersion(to || undefined, showFull);
  const pull = useApiMutation(() => api.post(`/ops/config-targets/${t.id}/pull`), CONFIG_KEYS);
  const unpin = useApiMutation(() => api.post(`/ops/config-targets/${t.id}/unpin`), CONFIG_KEYS);

  return (
    <Card className="mt-4" data-testid="config-target-detail">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {t.name}
            <StatusCell t={t} />
          </span>
        }
        action={
          <div className="flex gap-1">
            {app.can('editor') ? (
              <Button
                size="sm"
                data-testid="pull-config"
                disabled={pull.isPending || !t.agentId || !t.agentOnline || t.state?.lastStatus === 'pending'}
                title={!t.agentOnline ? 'The agent is offline' : undefined}
                onClick={() => pull.mutate(undefined)}
              >
                <RefreshCw /> Pull now
              </Button>
            ) : null}
            {app.can('owner') && t.fingerprint ? (
              <Button
                size="sm"
                variant="ghost"
                title="Trust the next host key or certificate seen (after replacing the device or its key)"
                onClick={() => unpin.mutate(undefined)}
              >
                <PinOff /> Unpin
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="space-y-3 p-4">
        <ErrorBox error={pull.error ?? unpin.error} />
        {t.state?.lastStatus === 'failed' && t.state.lastError ? (
          <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
            Last pull failed: {t.state.lastError}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
          <span>
            Method <Mono>{t.method}</Mono>
            {t.method !== 'file' ? (
              <>
                {' '}
                to <Mono>{`${t.host}:${t.port}`}</Mono>
              </>
            ) : null}
          </span>
          <span>
            Agent {t.agentName ?? '—'} {t.agentName && !t.agentOnline ? '(offline)' : ''}
          </span>
          {t.credentialRef ? (
            <span>
              Credential <Mono>{t.credentialRef}</Mono>
            </span>
          ) : null}
          <span className="flex items-center gap-1">
            <Pin className="size-3" />
            {t.fingerprint ? <Mono>{t.fingerprint}</Mono> : 'pinned on the first pull'}
          </span>
        </div>

        {versions.isLoading ? (
          <Spinner />
        ) : list.length ? (
          <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
            <div className="max-h-[480px] overflow-y-auto rounded-md border border-border">
              {list.map((v, i) => (
                <button
                  key={v.id}
                  type="button"
                  data-testid="config-version"
                  className={`flex w-full flex-col items-start gap-0.5 border-b border-border px-3 py-2 text-left text-xs last:border-0 hover:bg-panel-2 ${
                    to === v.id ? 'bg-panel-2' : ''
                  }`}
                  onClick={() => {
                    setToId(v.id);
                    setFromId('');
                  }}
                >
                  <span className="font-medium">{new Date(v.pulledAt).toLocaleString()}</span>
                  <span className="flex items-center gap-1.5 text-muted">
                    {i === list.length - 1 ? (
                      <Badge>first</Badge>
                    ) : (
                      <>
                        <span className="text-ok">+{v.added}</span>
                        <span className="text-danger">−{v.removed}</span>
                        {v.expected ? (
                          <Badge tone="info" title="Inside a maintenance window">
                            planned
                          </Badge>
                        ) : (
                          <Badge tone="warn">unplanned</Badge>
                        )}
                      </>
                    )}
                    <span>{v.lines} lines</span>
                  </span>
                </button>
              ))}
            </div>
            <div className="min-w-0 rounded-md border border-border">
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
                <span className="text-muted">Compare with</span>
                <Select
                  aria-label="Compare with"
                  className="h-7 w-52 text-xs"
                  value={fromId}
                  onChange={(e) => setFromId(e.target.value)}
                >
                  <option value="">the version before</option>
                  {list
                    .filter((v) => v.id !== to)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {new Date(v.pulledAt).toLocaleString()}
                      </option>
                    ))}
                </Select>
                {diff.data ? (
                  <span>
                    <span className="text-ok">+{diff.data.added}</span>{' '}
                    <span className="text-danger">−{diff.data.removed}</span>
                  </span>
                ) : null}
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setShowFull((x) => !x)}>
                    {showFull ? 'Show diff' : 'Show whole config'}
                  </Button>
                  <Button size="sm" variant="ghost" asChild>
                    <a
                      href={withBase(
                        `/api/v1/ops/config-versions/${to}/diff?format=unified${fromId ? `&from=${fromId}` : ''}`,
                      )}
                      download
                    >
                      <Download /> .diff
                    </a>
                  </Button>
                  <Button size="sm" variant="ghost" asChild>
                    <a href={withBase(`/api/v1/ops/config-versions/${to}/raw`)} download>
                      <Download /> Config
                    </a>
                  </Button>
                </span>
              </div>
              {showFull ? (
                full.isLoading ? (
                  <Spinner />
                ) : (
                  <pre className="max-h-[480px] overflow-auto p-3 font-mono text-xs">
                    {full.data?.content}
                  </pre>
                )
              ) : diff.isLoading ? (
                <Spinner />
              ) : (
                <div className="max-h-[480px] overflow-auto">
                  <ErrorBox error={diff.error} />
                  {diff.data ? <DiffView hunks={diff.data.hunks} testId="config-diff" /> : null}
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">No versions yet. Pull to take the first copy.</p>
        )}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------------------ targets table

/** The targets list with its editor and detail; used by the page and the device Backups tab. */
export function ConfigTargetsPanel({ deviceId }: { deviceId?: string }) {
  const app = useApp();
  const siteId = useSiteId();
  const targets = useConfigTargets(siteId, deviceId);
  const [url, setUrl] = useUrlState();
  const [editing, setEditing] = useState<ConfigTargetView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ConfigTargetView | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/ops/config-targets/${id}`), CONFIG_KEYS);
  const list = useMemo(() => targets.data ?? [], [targets.data]);
  const selected = list.find((t) => t.id === url.target) ?? (deviceId && list.length === 1 ? list[0] : null);
  const canEdit = app.can('editor');

  return (
    <div>
      <ErrorBox error={targets.error} />
      {targets.isLoading ? (
        <Spinner />
      ) : list.length ? (
        <Card>
          <CardHeader
            title={`Config backups (${list.length})`}
            action={
              canEdit ? (
                <Button size="sm" data-testid="add-config-target" onClick={() => setEditing('new')}>
                  <Plus /> Add
                </Button>
              ) : null
            }
          />
          <Table data-testid="config-targets">
            <thead>
              <tr>
                <Th>Name</Th>
                {deviceId ? null : <Th>Device</Th>}
                <Th>Method</Th>
                <Th>Agent</Th>
                <Th>Last good pull</Th>
                <Th>Last change</Th>
                <Th>Versions</Th>
                <Th>Status</Th>
                {canEdit ? <Th /> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr
                  key={t.id}
                  data-testid="config-target-row"
                  className={`cursor-pointer hover:bg-panel-2 ${selected?.id === t.id ? 'bg-panel-2' : ''}`}
                  onClick={() => setUrl({ target: selected?.id === t.id ? undefined : t.id })}
                >
                  <Td className="font-medium">{t.name}</Td>
                  {deviceId ? null : (
                    <Td>
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: t.deviceId }}
                        className="text-accent"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {t.deviceName}
                      </Link>
                    </Td>
                  )}
                  <Td>
                    <Mono>{t.method}</Mono>
                  </Td>
                  <Td className="text-xs">
                    {t.agentName ?? <span className="text-muted">none</span>}
                    {t.agentName && !t.agentOnline ? <span className="text-muted"> (offline)</span> : null}
                  </Td>
                  <Td className="text-xs">
                    {t.state?.lastSuccessAt ? relativeTime(t.state.lastSuccessAt) : '—'}
                  </Td>
                  <Td className="text-xs">
                    {t.state?.lastChangeAt ? relativeTime(t.state.lastChangeAt) : '—'}
                  </Td>
                  <Td>{t.versions}</Td>
                  <Td>
                    <StatusCell t={t} />
                  </Td>
                  {canEdit ? (
                    <Td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setEditing(t)}>
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Delete"
                        onClick={() => setDeleting(t)}
                      >
                        <Trash2 />
                      </Button>
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : (
        <EmptyState title="No config backups yet" icon={FileClock}>
          Add a target, pick the agent that pulls it, and name the credential from that host's
          credentials.json.
          {canEdit ? (
            <div className="mt-3">
              <Button size="sm" data-testid="add-config-target" onClick={() => setEditing('new')}>
                <Plus /> Add config backup
              </Button>
            </div>
          ) : null}
        </EmptyState>
      )}
      {selected ? <TargetDetail key={selected.id} t={selected} /> : null}
      {editing ? (
        <TargetDialog
          target={editing === 'new' ? null : editing}
          deviceId={deviceId}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent
            title={`Delete ${deleting.name}?`}
            description="Its stored versions are deleted too."
            footer={
              <>
                <Button variant="ghost" onClick={() => setDeleting(null)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  onClick={() =>
                    remove.mutate(deleting.id, {
                      onSuccess: () => {
                        setDeleting(null);
                        setUrl({ target: undefined });
                      },
                    })
                  }
                >
                  Delete
                </Button>
              </>
            }
          >
            <ErrorBox error={remove.error} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

export default function ConfigBackupsPage() {
  return (
    <div>
      <PageHeader
        title="Config Backups"
        icon={FileClock}
        description="Versioned copies of your routers', switches' and servers' configs, pulled by an agent on your LAN. Secrets are masked before upload, and changes outside a maintenance window raise an alert."
        actions={
          <Link to="/operations/incidents" className="text-sm text-accent">
            Maintenance windows
          </Link>
        }
      />
      <ConfigTargetsPanel />
    </div>
  );
}
