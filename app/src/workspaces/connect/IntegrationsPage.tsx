/**
 * Connect › Integrations (§13.1, Phase 16). Each integration reads one system on the LAN — Home
 * Assistant, a firewall, a controller, a hypervisor, a switch over SNMP, a DNS filter, a UPS, an
 * uptime monitor — either through an agent (credentials stay in that host's credentials.json) or
 * from pasted responses. What it finds becomes proposals someone approves, drift against the
 * plan, and live facts on device pages. Nothing is written to the plan without a click.
 */
import { useMemo, useState, type ChangeEvent } from 'react';
import { Link } from '@tanstack/react-router';
import {
  CheckCheck,
  ClipboardPaste,
  EyeOff,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AgentView, Proposal } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useAgents } from '@/lib/monitor';
import {
  INTEGRATION_KEYS,
  useIntegration,
  useIntegrationKinds,
  useIntegrations,
  type ApplyResult,
  type IntegrationDetail,
  type IntegrationKindInfo,
  type IntegrationView,
} from '@/lib/integrations';
import { useApiMutation, useDevices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';

/** Applying proposals changes the plan: refresh what it shows as well. */
const APPLY_KEYS = [
  ...INTEGRATION_KEYS,
  ['devices'],
  ['device'],
  ['services'],
  ['vlans'],
  ['subnets'],
  ['ips'],
  ['wifi'],
  ['map'],
];

// ---------------------------------------------------------------------------------- the editor

interface Draft {
  kind: string;
  name: string;
  deviceId: string;
  agentId: string;
  transport: string;
  host: string;
  port: string;
  credentialRef: string;
  options: Record<string, string>;
  everyMin: string;
  enabled: boolean;
  notes: string;
}

function draftOf(t: IntegrationView | null): Draft {
  return {
    kind: t?.kind ?? '',
    name: t?.name ?? '',
    deviceId: t?.deviceId ?? '',
    agentId: t?.agentId ?? '',
    transport: t?.transport ?? '',
    host: t?.host ?? '',
    port: t?.port ? String(t.port) : '',
    credentialRef: t?.credentialRef ?? '',
    options: t?.options ?? {},
    everyMin: t ? String(t.everyMin) : '',
    enabled: t?.enabled ?? true,
    notes: t?.notes ?? '',
  };
}

function IntegrationDialog({ item, onClose }: { item: IntegrationView | null; onClose: () => void }) {
  const siteId = useSiteId();
  const kinds = useIntegrationKinds();
  const devices = useDevices(siteId);
  const agents = useAgents(siteId);
  const [d, setD] = useState<Draft>(() => draftOf(item));
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const kind = kinds.data?.find((k) => k.kind === d.kind);
  const agent: AgentView | undefined = agents.data?.find((a) => a.id === d.agentId);
  const creds = agent?.controls?.credentials ?? [];
  const save = useApiMutation(
    (body: object) =>
      item ? api.patch(`/integrations/${item.id}`, body) : api.post('/integrations', { siteId, ...body }),
    INTEGRATION_KEYS,
  );

  const pickKind = (k: IntegrationKindInfo | undefined) =>
    set({
      kind: k?.kind ?? '',
      name: d.name || k?.label || '',
      transport: k?.defaultTransport ?? '',
      port: k?.defaultPort ? String(k.defaultPort) : '',
      everyMin: String(k?.everyMin ?? 0),
      agentId: k?.fetchable ? d.agentId : '',
    });

  const submit = () => {
    const fetchable = kind?.fetchable ?? false;
    const body = {
      ...(item ? {} : { kind: d.kind }),
      name: d.name.trim(),
      deviceId: d.deviceId || null,
      agentId: fetchable ? d.agentId || null : null,
      transport: fetchable ? d.transport || null : null,
      host: d.host.trim(),
      port: Number(d.port) || 0,
      credentialRef: d.credentialRef.trim(),
      options: Object.fromEntries(Object.entries(d.options).filter(([, v]) => v.trim())),
      everyMin: d.everyMin === '' ? null : Number(d.everyMin) || 0,
      enabled: d.enabled,
      notes: d.notes.trim() || null,
    };
    save.mutate(body, { onSuccess: onClose });
  };

  const builtin = (kinds.data ?? []).filter((k) => !k.extension);
  const ext = (kinds.data ?? []).filter((k) => k.extension);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="w-[min(760px,calc(100vw-2rem))]"
        title={item ? `Edit ${item.name}` : 'Add an integration'}
        description="An agent on your LAN reads the system with a credential kept in that host's credentials.json; here you only name which one. Without an agent, paste the responses instead."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="save-integration"
              disabled={save.isPending || !d.name.trim() || !d.kind}
              onClick={submit}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="System" hint={kind?.description}>
            <Select
              aria-label="Kind"
              value={d.kind}
              disabled={!!item}
              onChange={(e) => pickKind(kinds.data?.find((k) => k.kind === e.target.value))}
            >
              <option value="">Choose…</option>
              <optgroup label="Built in">
                {builtin.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </optgroup>
              {ext.length ? (
                <optgroup label="From extensions (paste only)">
                  {ext.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {k.label} — {k.extension!.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </Select>
          </Field>
          <Field label="Name">
            <Input
              aria-label="Name"
              value={d.name}
              onChange={(e) => set({ name: e.target.value })}
              placeholder="Home Assistant"
            />
          </Field>
          <Field
            label="Plan device"
            hint="The box it runs on or reads (firewall, switch, hypervisor, NUT host…)."
          >
            <Select
              aria-label="Device"
              value={d.deviceId}
              onChange={(e) => set({ deviceId: e.target.value })}
            >
              <option value="">None</option>
              {(devices.data ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          {kind?.fetchable !== false ? (
            <Field label="Fetched by agent" hint="None: paste the responses yourself.">
              <Select aria-label="Agent" value={d.agentId} onChange={(e) => set({ agentId: e.target.value })}>
                <option value="">None (paste)</option>
                {(agents.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} {a.status !== 'online' ? `(${a.status})` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {kind?.fetchable ? (
            <>
              {kind.transports.length > 1 ? (
                <Field label="Protocol">
                  <Select
                    aria-label="Transport"
                    value={d.transport}
                    onChange={(e) => set({ transport: e.target.value })}
                  >
                    {kind.transports.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              {d.transport !== 'socket' ? (
                <>
                  <Field label="Host (LAN address or name)">
                    <Input
                      aria-label="Host"
                      value={d.host}
                      onChange={(e) => set({ host: e.target.value })}
                      placeholder="10.0.30.10"
                    />
                  </Field>
                  <Field label="Port" hint={kind.defaultPort ? `Default ${kind.defaultPort}` : undefined}>
                    <Input
                      aria-label="Port"
                      type="number"
                      value={d.port}
                      onChange={(e) => set({ port: e.target.value })}
                    />
                  </Field>
                </>
              ) : null}
              {kind.credential !== 'none' ? (
                <Field
                  label={`Credential reference${kind.credential === 'optional' ? ' (optional)' : ''}`}
                  className="md:col-span-2"
                  hint={`${kind.credentialHint}${creds.length ? ` This agent has: ${creds.join(', ')}.` : ''} Never a password here.`}
                >
                  <Input
                    aria-label="Credential reference"
                    list="integration-creds"
                    value={d.credentialRef}
                    onChange={(e) => set({ credentialRef: e.target.value })}
                    autoComplete="off"
                  />
                  <datalist id="integration-creds">
                    {creds.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </Field>
              ) : null}
              {kind.options.map((o) => (
                <Field key={o.key} label={o.label}>
                  <Input
                    aria-label={o.label}
                    value={d.options[o.key] ?? ''}
                    placeholder={o.placeholder}
                    onChange={(e) => set({ options: { ...d.options, [o.key]: e.target.value } })}
                  />
                </Field>
              ))}
              <Field label="Sync every (minutes)" hint="0: only when you click Sync.">
                <Input
                  aria-label="Sync every"
                  type="number"
                  min={0}
                  value={d.everyMin}
                  onChange={(e) => set({ everyMin: e.target.value })}
                />
              </Field>
            </>
          ) : null}
          <Field label="Notes" className="md:col-span-2">
            <Textarea rows={2} value={d.notes} onChange={(e) => set({ notes: e.target.value })} />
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

// --------------------------------------------------------------------------------- paste dialog

function PasteDialog({
  item,
  kind,
  onClose,
}: {
  item: IntegrationView;
  kind: IntegrationKindInfo | undefined;
  onClose: () => void;
}) {
  const [bundle, setBundle] = useState<Record<string, string>>({});
  const paste = useApiMutation(
    () =>
      api.post(`/integrations/${item.id}/paste`, {
        bundle: Object.fromEntries(Object.entries(bundle).filter(([, v]) => v.trim())),
      }),
    INTEGRATION_KEYS,
  );
  const load = (id: string) => async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) setBundle((b) => ({ ...b, [id]: '' }));
    if (f) {
      const text = await f.text();
      setBundle((b) => ({ ...b, [id]: text }));
    }
  };
  const requests = kind?.requests ?? [];
  const missing = requests.some((r) => r.required && !bundle[r.id]?.trim());
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="w-[min(860px,calc(100vw-2rem))]"
        title={`Paste ${item.name} responses`}
        description="Paste or upload what each request returns. Secrets are masked on arrival and the raw text isn't kept: only what's parsed from it."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              data-testid="paste-integration-submit"
              disabled={paste.isPending || missing}
              onClick={() => paste.mutate(undefined, { onSuccess: onClose })}
            >
              Read
            </Button>
          </>
        }
      >
        <div className="max-h-[60vh] space-y-3 overflow-y-auto">
          {requests.map((r) => (
            <Field
              key={r.id}
              label={`${r.label}${r.required ? '' : ' (optional)'}`}
              hint={<Mono className="text-[11px]">{r.hint}</Mono>}
            >
              <Textarea
                aria-label={r.label}
                data-testid={`paste-${r.id}`}
                rows={4}
                className="font-mono text-xs"
                value={bundle[r.id] ?? ''}
                onChange={(e) => setBundle((b) => ({ ...b, [r.id]: e.target.value }))}
              />
              <label className="mt-1 inline-flex cursor-pointer items-center gap-1 text-xs text-accent">
                <Upload className="size-3" /> Upload a file
                <input type="file" className="hidden" onChange={load(r.id)} />
              </label>
            </Field>
          ))}
        </div>
        <div className="mt-3">
          <ErrorBox error={paste.error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------- proposals

const KIND_LABEL: Record<string, string> = {
  'device.create': 'New device',
  'device.update': 'Fill in device',
  'iot.update': 'IoT details',
  'vlan.create': 'New VLAN',
  'subnet.create': 'New subnet',
  'dhcp.create': 'DHCP pool',
  'ip.create': 'Address',
  'ssid.create': 'New SSID',
  'service.create': 'New service',
  'service.update': 'Update service',
  'link.create': 'Cable',
};

function ProposalsPane({ detail }: { detail: IntegrationDetail }) {
  const app = useApp();
  const id = detail.integration.id;
  const [showIgnored, setShowIgnored] = useState(false);
  const all = detail.proposals;
  const visible = all.filter((p) => showIgnored || !p.ignored);
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(all.filter((p) => p.suggested && !p.ignored).map((p) => p.id)),
  );
  const [result, setResult] = useState<ApplyResult | null>(null);
  const apply = useApiMutation(
    (ids: string[]) => api.post<ApplyResult>(`/integrations/${id}/apply`, { proposalIds: ids }),
    APPLY_KEYS,
  );
  const ignore = useApiMutation(
    (v: { ids: string[]; ignore: boolean }) =>
      api.post(`/integrations/${id}/ignore`, { proposalIds: v.ids, ignore: v.ignore }),
    INTEGRATION_KEYS,
  );
  const canEdit = app.can('editor');

  // Ticking one ticks what it needs; unticking one unticks what needs it.
  const toggle = (p: Proposal, on: boolean) =>
    setPicked((cur) => {
      const next = new Set(cur);
      const walk = (x: Proposal) => {
        if (on) {
          next.add(x.id);
          for (const n of x.needs) if (!next.has(n) && byId.get(n)) walk(byId.get(n)!);
        } else {
          next.delete(x.id);
          for (const y of all) if (y.needs.includes(x.id) && next.has(y.id)) walk(y);
        }
      };
      walk(p);
      return next;
    });
  const chosen = visible.filter((p) => picked.has(p.id)).map((p) => p.id);

  if (!all.length)
    return (
      <p className="p-4 text-sm text-muted">Nothing to add: the plan already has what this source shows.</p>
    );
  return (
    <div className="space-y-3 p-4" data-testid="integration-proposals">
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            data-testid="apply-proposals"
            disabled={!chosen.length || apply.isPending}
            onClick={() =>
              apply.mutate(chosen, {
                onSuccess: (r) => {
                  setResult(r);
                  setPicked(new Set());
                },
              })
            }
          >
            <CheckCheck /> Apply {chosen.length || ''} selected
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!chosen.length || ignore.isPending}
            onClick={() =>
              ignore.mutate({ ids: chosen, ignore: true }, { onSuccess: () => setPicked(new Set()) })
            }
          >
            <EyeOff /> Ignore selected
          </Button>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted">
            <Checkbox checked={showIgnored} onChange={(e) => setShowIgnored(e.target.checked)} /> Show ignored
            ({all.filter((p) => p.ignored).length})
          </label>
        </div>
      ) : null}
      <ErrorBox error={apply.error ?? ignore.error} />
      {result ? (
        <div
          className="rounded-md border border-border bg-panel-2 px-3 py-2 text-sm"
          data-testid="apply-result"
        >
          Applied {result.applied.length}
          {result.skipped.length ? `, skipped ${result.skipped.length}` : ''}.
          {result.skipped.length ? (
            <ul className="mt-1 list-disc pl-5 text-xs text-muted">
              {result.skipped.map((s) => (
                <li key={s.id}>
                  {s.title}: {s.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="divide-y divide-border rounded-md border border-border">
        {visible.map((p) => (
          <label
            key={p.id}
            data-testid="proposal"
            className={`flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-panel-2 ${p.ignored ? 'opacity-60' : ''}`}
          >
            {canEdit ? (
              <Checkbox
                className="mt-1"
                checked={picked.has(p.id)}
                onChange={(e) => toggle(p, e.target.checked)}
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone="accent">{KIND_LABEL[p.kind] ?? p.kind}</Badge>
                <span className="font-medium">{p.title}</span>
                {p.ignored ? <Badge>ignored</Badge> : null}
                {p.needs.length ? (
                  <span className="text-xs text-muted">
                    needs {p.needs.map((n) => byId.get(n)?.title ?? n).join(', ')}
                  </span>
                ) : null}
              </div>
              {p.detail.length ? (
                <div className="mt-0.5 text-xs text-muted">{p.detail.join(' · ')}</div>
              ) : null}
              {p.warnings.map((w) => (
                <div key={w} className="mt-0.5 text-xs text-warn">
                  {w}
                </div>
              ))}
            </div>
            {canEdit && p.ignored ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Stop ignoring"
                onClick={(e) => {
                  e.preventDefault();
                  ignore.mutate({ ids: [p.id], ignore: false });
                }}
              >
                <RotateCcw />
              </Button>
            ) : null}
          </label>
        ))}
      </div>
    </div>
  );
}

function DriftPane({ detail }: { detail: IntegrationDetail }) {
  if (!detail.drift.length)
    return <p className="p-4 text-sm text-muted">No drift: the source and the plan agree.</p>;
  return (
    <ul className="divide-y divide-border" data-testid="integration-drift">
      {detail.drift.map((d) => (
        <li key={d.id} className="flex items-start gap-3 px-4 py-2 text-sm">
          <Badge tone={d.severity === 'warning' ? 'warn' : 'info'}>{d.area}</Badge>
          <span>{d.message}</span>
          {d.proposalId ? <span className="ml-auto text-xs text-muted">has a proposal</span> : null}
        </li>
      ))}
    </ul>
  );
}

function DataPane({ detail }: { detail: IntegrationDetail }) {
  const data = detail.data;
  if (!data) return null;
  const match = (key: string) => detail.matches[key];
  return (
    <div className="space-y-4 p-4" data-testid="integration-data">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
        {data.source.product ? <span>{data.source.product}</span> : null}
        {data.source.version ? <span>version {data.source.version}</span> : null}
        <span>{data.devices.length} devices</span>
        <span>{data.services.length} services</span>
        <span>{data.networks.length} networks</span>
        <span>{data.clients.length} clients</span>
        {data.ports.length ? <span>{data.ports.length} ports</span> : null}
        {data.automations.length ? <span>{data.automations.length} automations</span> : null}
        {data.monitors.length ? <span>{data.monitors.length} monitors</span> : null}
      </div>
      {data.notes.length ? (
        <ul className="list-disc pl-5 text-xs text-muted">
          {data.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
      {data.devices.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Device</Th>
              <Th>Type</Th>
              <Th>Model</Th>
              <Th>Address</Th>
              <Th>In the plan</Th>
            </tr>
          </thead>
          <tbody>
            {data.devices.slice(0, 300).map((x) => {
              const m = match(x.key);
              return (
                <tr key={x.key}>
                  <Td className="font-medium">
                    {x.name}
                    {x.online === false ? <span className="text-xs text-danger"> offline</span> : null}
                  </Td>
                  <Td className="text-xs">{x.type ?? (x.iot ? `IoT (${x.iot.protocol})` : '—')}</Td>
                  <Td className="text-xs">{[x.vendor, x.model].filter(Boolean).join(' ') || '—'}</Td>
                  <Td className="text-xs">
                    <Mono>{x.ips[0] ?? x.mac ?? ''}</Mono>
                  </Td>
                  <Td className="text-xs">
                    {m ? (
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: m.deviceId }}
                        className="text-accent"
                      >
                        {m.name}
                      </Link>
                    ) : (
                      <span className="text-muted">not matched</span>
                    )}
                    {m ? <span className="text-muted"> (by {m.by})</span> : null}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}
      {data.ups.length ? (
        <Table>
          <thead>
            <tr>
              <Th>UPS</Th>
              <Th>Status</Th>
              <Th>Charge</Th>
              <Th>Runtime</Th>
              <Th>Load</Th>
            </tr>
          </thead>
          <tbody>
            {data.ups.map((u) => (
              <tr key={u.name}>
                <Td className="font-medium">{u.name}</Td>
                <Td>
                  <Badge tone={/\bOB\b|LB/.test(u.status) ? 'danger' : 'ok'}>{u.status}</Badge>
                </Td>
                <Td>{u.chargePct != null ? `${u.chargePct}%` : '—'}</Td>
                <Td>{u.runtimeSec != null ? `${Math.round(u.runtimeSec / 60)} min` : '—'}</Td>
                <Td>{u.loadPct != null ? `${u.loadPct}%` : '—'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {data.monitors.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Monitor</Th>
              <Th>Target</Th>
              <Th>Status</Th>
              <Th>Response</Th>
            </tr>
          </thead>
          <tbody>
            {data.monitors.map((x) => (
              <tr key={x.name}>
                <Td className="font-medium">{x.name}</Td>
                <Td className="text-xs">
                  <Mono>{x.target}</Mono>
                </Td>
                <Td>
                  <Badge tone={x.status === 'up' ? 'ok' : x.status === 'down' ? 'danger' : 'neutral'}>
                    {x.status}
                  </Badge>
                </Td>
                <Td className="text-xs">{x.rttMs != null ? `${Math.round(x.rttMs)} ms` : '—'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {data.dns?.clients.length ? (
        <Table>
          <thead>
            <tr>
              <Th>DNS client</Th>
              <Th>Queries</Th>
              <Th>Blocked</Th>
            </tr>
          </thead>
          <tbody>
            {data.dns.clients.slice(0, 100).map((c, i) => (
              <tr key={c.ip ?? c.mac ?? i}>
                <Td>
                  <Mono>{c.ip}</Mono> {c.name ? <span className="text-xs text-muted">{c.name}</span> : null}
                </Td>
                <Td>{c.queries ?? '—'}</Td>
                <Td>{c.blocked ?? '—'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {data.automations.length ? (
        <div>
          <h3 className="mb-1 text-sm font-medium">Automations</h3>
          <ul className="space-y-0.5 text-sm">
            {data.automations.map((a) => (
              <li key={a.id}>
                {a.name}{' '}
                <span className="text-xs text-muted">
                  {a.deviceKeys.length} device(s){a.enabled ? '' : ', off'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ----------------------------------------------------------------------------------- detail

function StatusCell({ t }: { t: IntegrationView }) {
  const st = t.state;
  if (!t.enabled) return <Badge>paused</Badge>;
  if (!st?.lastStatus) return <span className="text-xs text-muted">never synced</span>;
  if (st.lastStatus === 'pending') return <Badge tone="info">syncing…</Badge>;
  if (st.lastStatus === 'failed')
    return (
      <Badge tone="danger" title={st.lastError ?? undefined}>
        failed
      </Badge>
    );
  return <Badge tone="ok">ok</Badge>;
}

function IntegrationPanel({ id, kinds }: { id: string; kinds: IntegrationKindInfo[] }) {
  const app = useApp();
  const q = useIntegration(id);
  const [pasting, setPasting] = useState(false);
  const [url, setUrl] = useUrlState();
  const sync = useApiMutation(() => api.post(`/integrations/${id}/sync`), INTEGRATION_KEYS);
  const unpin = useApiMutation(() => api.post(`/integrations/${id}/unpin`), INTEGRATION_KEYS);
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <ErrorBox error={q.error} />;
  const d = q.data;
  const t = d.integration;
  const kind = kinds.find((k) => k.kind === t.kind);
  const tab = typeof url.tab === 'string' ? url.tab : 'proposals';
  const open = d.proposals.filter((p) => !p.ignored).length;
  return (
    <Card className="mt-4" data-testid="integration-detail">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {t.name} <StatusCell t={t} />
          </span>
        }
        action={
          app.can('editor') ? (
            <div className="flex gap-1">
              {t.fetchable && t.agentId ? (
                <Button
                  size="sm"
                  data-testid="sync-integration"
                  disabled={sync.isPending || !t.agentOnline || t.state?.lastStatus === 'pending'}
                  title={!t.agentOnline ? 'The agent is offline' : undefined}
                  onClick={() => sync.mutate(undefined)}
                >
                  <RefreshCw /> Sync now
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={t.agentId ? 'ghost' : 'default'}
                data-testid="paste-integration"
                onClick={() => setPasting(true)}
              >
                <ClipboardPaste /> Paste responses
              </Button>
              {app.can('owner') && t.fingerprint ? (
                <Button
                  size="sm"
                  variant="ghost"
                  title="Trust the next certificate or host key seen"
                  onClick={() => unpin.mutate(undefined)}
                >
                  <PinOff /> Unpin
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      <div className="space-y-2 px-4 pt-3">
        <ErrorBox error={sync.error ?? unpin.error} />
        {t.state?.lastStatus === 'failed' && t.state.lastError ? (
          <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
            Last sync failed: {t.state.lastError}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
          <span>{t.label}</span>
          {t.fetchable && t.agentId ? (
            <>
              <span>
                <Mono>{t.transport}</Mono>{' '}
                {t.host ? <Mono>{`${t.host}${t.port ? `:${t.port}` : ''}`}</Mono> : null}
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
                {t.fingerprint ? <Mono>{t.fingerprint}</Mono> : 'pinned on the first sync'}
              </span>
            </>
          ) : (
            <span>Pasted by hand</span>
          )}
          {t.state?.dataAt ? <span>Data from {relativeTime(t.state.dataAt)}</span> : null}
        </div>
      </div>
      {d.data ? (
        <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v })} className="mt-2">
          <TabsList className="px-2">
            <TabsTrigger value="proposals">Proposals ({open})</TabsTrigger>
            <TabsTrigger value="drift">Drift ({d.drift.length})</TabsTrigger>
            <TabsTrigger value="data">Data</TabsTrigger>
          </TabsList>
          <TabsContent value="proposals">
            <ProposalsPane key={`${d.integration.state?.dataAt}`} detail={d} />
          </TabsContent>
          <TabsContent value="drift">
            <DriftPane detail={d} />
          </TabsContent>
          <TabsContent value="data">
            <DataPane detail={d} />
          </TabsContent>
        </Tabs>
      ) : (
        <p className="p-4 text-sm text-muted">
          No data yet. {t.agentId ? 'Sync it, or paste' : 'Paste'} the responses of:{' '}
          {kind?.requests.map((r) => r.label).join(', ')}.
        </p>
      )}
      {pasting ? <PasteDialog item={t} kind={kind} onClose={() => setPasting(false)} /> : null}
    </Card>
  );
}

// --------------------------------------------------------------------------------- the page

export default function IntegrationsPage() {
  const app = useApp();
  const siteId = useSiteId();
  const list = useIntegrations(siteId);
  const kinds = useIntegrationKinds();
  const [url, setUrl] = useUrlState();
  const [editing, setEditing] = useState<IntegrationView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<IntegrationView | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/integrations/${id}`), INTEGRATION_KEYS);
  const rows = list.data ?? [];
  const selected = rows.find((r) => r.id === url.integration) ?? null;
  const canEdit = app.can('editor');

  return (
    <div>
      <PageHeader
        title="Integrations"
        icon={Plug}
        description="Read Home Assistant, your firewall, controllers, hypervisors, switches, DNS filters, UPSes and uptime monitors. What they show becomes proposals you approve, drift against the plan, and live facts on device pages."
        actions={
          canEdit ? (
            <Button size="sm" data-testid="add-integration" onClick={() => setEditing('new')}>
              <Plus /> Add integration
            </Button>
          ) : null
        }
      />
      <ErrorBox error={list.error} />
      {list.isLoading ? (
        <Spinner />
      ) : rows.length ? (
        <Card>
          <Table data-testid="integrations">
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>System</Th>
                <Th>Device</Th>
                <Th>Source</Th>
                <Th>Last good sync</Th>
                <Th>Proposals</Th>
                <Th>Drift</Th>
                <Th>Status</Th>
                {canEdit ? <Th /> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr
                  key={t.id}
                  data-testid="integration-row"
                  className={`cursor-pointer hover:bg-panel-2 ${selected?.id === t.id ? 'bg-panel-2' : ''}`}
                  onClick={() =>
                    setUrl({ integration: selected?.id === t.id ? undefined : t.id, tab: undefined })
                  }
                >
                  <Td className="font-medium">{t.name}</Td>
                  <Td className="text-xs">
                    {t.label}
                    {!t.known ? <span className="text-danger"> (extension off)</span> : null}
                  </Td>
                  <Td className="text-xs">
                    {t.deviceId ? (
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: t.deviceId }}
                        className="text-accent"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {t.deviceName}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td className="text-xs">
                    {t.agentName ? (
                      <>
                        {t.agentName}
                        {!t.agentOnline ? <span className="text-muted"> (offline)</span> : null}
                      </>
                    ) : (
                      <span className="text-muted">paste</span>
                    )}
                  </Td>
                  <Td className="text-xs">
                    {t.state?.lastSuccessAt ? relativeTime(t.state.lastSuccessAt) : '—'}
                  </Td>
                  <Td>{t.summary ? t.summary.proposals : '—'}</Td>
                  <Td>{t.summary ? t.summary.drift : '—'}</Td>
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
        <EmptyState title="No integrations yet" icon={Plug}>
          Add one, pick the agent that reads it and name the credential from that host's credentials.json, or
          paste the responses yourself.
        </EmptyState>
      )}
      {selected ? <IntegrationPanel key={selected.id} id={selected.id} kinds={kinds.data ?? []} /> : null}
      {editing ? (
        <IntegrationDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
      {deleting ? (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent
            title={`Delete ${deleting.name}?`}
            description="Its synced data goes too. Plan rows it created stay."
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
                        setUrl({ integration: undefined });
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
