/**
 * Connect › Agents (Phase 14): pair agents with one-time codes, see what each reports, approve
 * auto-fill changes, set what each agent collects, run tests, and revoke or delete agents.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  Activity,
  Ban,
  Copy,
  Download,
  Gauge,
  KeyRound,
  Plus,
  RadioTower,
  Trash2,
  Waypoints,
  Zap,
} from 'lucide-react';
import {
  formatBps,
  PAIRING_TTL_MIN,
  type AgentConfig,
  type AgentDetail,
  type AgentPairingCreated,
  type AgentView,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import {
  AGENT_KEYS,
  formatBytes,
  useAgent,
  useAgentDownloads,
  useAgentJobs,
  useAgents,
  usePairings,
} from '@/lib/monitor';
import { useApiMutation, usePublicOrigin, useDevices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { AgentActionsPane } from './AgentActions';
import { relativeTime } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, KeyValue, Mono, PageHeader } from '@/components/common/common';
import {
  AgentCharts,
  AgentStatusBadge,
  AutofillReview,
  MetricSummary,
  RangeSelect,
} from '@/workspaces/operations/AgentParts';
import { JobStatus } from '@/workspaces/operations/LiveMonitorPage';

/** Copy text; plain-HTTP LAN pages have no Clipboard API, so fall back to a hidden textarea. */
export async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('Copied');
  } catch {
    toast('Copy failed: select the text and copy it yourself', 'error');
  }
}

function CommandBox({ label, text, testId }: { label: string; text: string; testId?: string }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-medium text-muted">{label}</span>
        <Button size="sm" variant="ghost" onClick={() => void copyText(text)} aria-label={`Copy ${label}`}>
          <Copy /> Copy
        </Button>
      </div>
      <pre
        className="overflow-x-auto rounded-md border border-border bg-panel-2 p-2 font-mono text-xs whitespace-pre-wrap break-all select-all"
        data-testid={testId}
      >
        {text}
      </pre>
    </div>
  );
}

/** The install commands for a pairing code, pointed at the address this page was opened on. */
export function installCommands(origin: string, code: string) {
  return {
    linux: `curl -fsSL ${origin}/dl/agent/install.sh | sudo sh -s -- --server ${origin} --code ${code}`,
    windows: [
      `iwr ${origin}/dl/agent/install.ps1 -UseBasicParsing -OutFile $env:TEMP\\hn-install.ps1`,
      `powershell -ExecutionPolicy Bypass -File $env:TEMP\\hn-install.ps1 -Server ${origin} -Code ${code}`,
    ].join('\n'),
    manual: `homenet-agent pair --server ${origin} --code ${code}`,
  };
}

function PairDialog({ onClose }: { onClose: () => void }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [deviceId, setDeviceId] = useState('');
  const [name, setName] = useState('');
  const [created, setCreated] = useState<AgentPairingCreated | null>(null);
  const create = useApiMutation(
    () =>
      api.post<AgentPairingCreated>('/agents/pairings', {
        siteId,
        deviceId: deviceId || null,
        name: name.trim() || null,
      }),
    [['agents']],
  );
  const hosts = useMemo(
    () =>
      (devices.data ?? []).filter((d) => d.status !== 'retired').sort((a, b) => a.name.localeCompare(b.name)),
    [devices.data],
  );
  const origin = usePublicOrigin();
  const cmds = created ? installCommands(origin, created.code) : null;
  const insecure = window.location.protocol === 'https:';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Pair an agent"
        description="Make a one-time code, then run the install command on the host you want to monitor."
        className="w-[min(760px,calc(100vw-2rem))]"
        footer={
          created ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                data-testid="pair-create"
                disabled={create.isPending}
                onClick={() => create.mutate(undefined, { onSuccess: setCreated })}
              >
                <KeyRound /> Make code
              </Button>
            </>
          )
        }
      >
        {!created ? (
          <div className="space-y-4">
            <ErrorBox error={create.error} />
            <Field
              label="Device in the plan (optional)"
              hint="Link the agent to a device so its metrics, live status and auto-fill land there. Leave blank to match by hostname or MAC when it pairs."
            >
              <Select aria-label="Device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                <option value="">Match automatically</option>
                {hosts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Agent name (optional)" hint="Defaults to the device name or the host's hostname.">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. nas-agent" />
            </Field>
            <p className="text-xs text-muted">
              The code works once and expires after {PAIRING_TTL_MIN} minutes. Agents only ever connect to
              this server, and you can revoke one at any time.
            </p>
          </div>
        ) : (
          <div className="space-y-4" data-testid="pair-result">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-muted">Pairing code</span>
              <span className="font-mono text-2xl font-semibold tracking-widest" data-testid="pair-code">
                {created.code}
              </span>
              <span className="text-xs text-muted">
                expires {new Date(created.expiresAt).toLocaleTimeString()}
              </span>
            </div>
            <CommandBox label="Linux / Raspberry Pi (as root)" text={cmds!.linux} testId="cmd-linux" />
            <CommandBox label="Windows (elevated PowerShell)" text={cmds!.windows} testId="cmd-windows" />
            <CommandBox label="Already installed? Pair by hand" text={cmds!.manual} />
            {insecure ? (
              <p className="text-xs text-muted">
                Using a self-signed certificate? Add <Mono>--insecure</Mono> (Linux) or <Mono>-Insecure</Mono>{' '}
                (Windows). Requests are still signed with the agent's key.
              </p>
            ) : null}
            <p className="text-xs text-muted">
              Hosts must reach this server at <Mono>{origin}</Mono>. If you opened the app through another
              name (a reverse proxy or <Mono>localhost</Mono>), use an address the host can reach.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PendingPairings({ siteId }: { siteId: string }) {
  const q = usePairings(siteId, true);
  const cancel = useApiMutation((id: string) => api.del(`/agents/pairings/${id}`), [['agents']]);
  if (!q.data?.length) return null;
  return (
    <Card className="mb-4">
      <CardHeader title="Codes waiting to be used" />
      <ul className="divide-y divide-border text-sm">
        {q.data.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2">
            <span>
              {p.name ?? 'Unnamed'} · expires {relativeTime(p.expiresAt)}
              {p.createdBy ? <span className="text-muted"> · by {p.createdBy}</span> : null}
            </span>
            <Button size="sm" variant="ghost" onClick={() => cancel.mutate(p.id)}>
              Cancel
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Downloads() {
  const q = useAgentDownloads();
  if (!q.data) return null;
  const missing = q.data.binaries.every((b) => !b.available);
  return (
    <Card>
      <CardHeader title="Downloads" />
      <div className="space-y-2 p-4 text-sm">
        {missing ? (
          <p className="text-warn">
            This server has no agent binaries. The Docker image builds them; from source, run{' '}
            <Mono>make all</Mono> in <Mono>agent/</Mono>.
          </p>
        ) : null}
        <ul className="space-y-1" data-testid="agent-downloads">
          {q.data.binaries.map((b) => (
            <li key={b.name} className="flex items-center justify-between gap-2">
              {b.available ? (
                <a className="text-accent hover:underline" href={b.url} download>
                  <Download className="mr-1 inline size-3.5" />
                  {b.name}
                </a>
              ) : (
                <span className="text-muted">{b.name}</span>
              )}
              <span className="text-xs text-muted">{b.available ? formatBytes(b.size) : 'not built'}</span>
            </li>
          ))}
          {q.data.scripts.map((s) => (
            <li key={s.name}>
              {s.available ? (
                <a className="text-accent hover:underline" href={s.url} download>
                  <Download className="mr-1 inline size-3.5" />
                  {s.name}
                </a>
              ) : (
                <span className="text-muted">{s.name} (missing)</span>
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">
          SHA-256 checksums are sent with each download; the install scripts check them.
        </p>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------------------- detail panes

function SystemPane({ a }: { a: AgentDetail }) {
  const r = a.report;
  if (!r) return <p className="text-sm text-muted">No report yet. It arrives within a minute of starting.</p>;
  const s = r.system;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="System" />
        <div className="p-4">
          <KeyValue
            items={[
              ['Hostname', <Mono key="h">{s.hostname}</Mono>],
              ['OS', `${s.os} ${s.osVersion}`.trim()],
              ['Kernel', s.kernel || '—'],
              ['Hardware', [s.vendor, s.model].filter(Boolean).join(' ') || '—'],
              ['Serial', s.serial || '—'],
              ['CPU', `${s.cpuModel || s.arch}${s.cpuCores ? ` · ${s.cpuCores} cores` : ''}`],
              ['Memory', formatBytes(s.memTotalBytes)],
              ['Up since', s.bootTime ? new Date(s.bootTime).toLocaleString() : '—'],
              ['Agent', `${s.agentVersion} · ${s.platform}/${s.arch}`],
              ['Last report', a.reportAt ? relativeTime(a.reportAt) : '—'],
            ]}
          />
        </div>
      </Card>
      <Card>
        <CardHeader title="Disks" />
        <Table>
          <tbody>
            {r.metrics.disks.map((d) => (
              <tr key={d.mount}>
                <Td>
                  <Mono>{d.mount}</Mono>
                </Td>
                <Td className="text-right text-muted">
                  {formatBytes(d.usedBytes)} / {formatBytes(d.totalBytes)}
                </Td>
                <Td className="w-16 text-right">
                  {d.totalBytes ? `${Math.round((d.usedBytes / d.totalBytes) * 100)}%` : '—'}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
      <Card>
        <CardHeader title={`Interfaces (${r.interfaces.length})`} />
        <Table>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>MAC</Th>
              <Th>Addresses</Th>
              <Th className="text-right">Now</Th>
            </tr>
          </thead>
          <tbody>
            {r.interfaces.map((i) => {
              const n = r.metrics.nets.find((x) => x.name === i.name);
              return (
                <tr key={i.name}>
                  <Td>
                    <Mono>{i.name}</Mono> {i.up ? null : <Badge>down</Badge>}
                    {i.speedMbps ? <span className="ml-1 text-xs text-muted">{i.speedMbps} Mb/s</span> : null}
                  </Td>
                  <Td>
                    <Mono>{i.mac || '—'}</Mono>
                  </Td>
                  <Td className="font-mono text-xs">{i.addrs.join(', ') || '—'}</Td>
                  <Td className="text-right text-xs text-muted">
                    {n ? `↓ ${formatBps(n.rxBps)} ↑ ${formatBps(n.txBps)}` : ''}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
      <Card>
        <CardHeader title={`Listening ports (${r.listening.length})`} />
        <div className="max-h-72 overflow-auto">
          <Table>
            <tbody>
              {r.listening.map((l) => (
                <tr key={`${l.proto}${l.address}${l.port}`}>
                  <Td>
                    <Mono>
                      {l.port}/{l.proto}
                    </Mono>
                  </Td>
                  <Td className="font-mono text-xs text-muted">{l.address}</Td>
                  <Td>{l.process || '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </Card>
      {r.containers.length ? (
        <Card>
          <CardHeader title={`Containers (${r.containers.length})`} />
          <Table>
            <tbody>
              {r.containers.map((c) => (
                <tr key={c.id}>
                  <Td>{c.name}</Td>
                  <Td className="font-mono text-xs text-muted">{c.image}</Td>
                  <Td>
                    <Badge tone={c.state === 'running' ? 'ok' : 'neutral'}>{c.state || '?'}</Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}
      {r.certs.length ? (
        <Card>
          <CardHeader title="Certificates on local ports" />
          <Table>
            <tbody>
              {r.certs.map((c) => (
                <tr key={`${c.port}${c.fingerprint}`}>
                  <Td>
                    <Mono>{c.port}</Mono>
                  </Td>
                  <Td>{c.commonName}</Td>
                  <Td className="text-xs text-muted">expires {new Date(c.notAfter).toLocaleDateString()}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}
      {r.ups || r.backups.length ? (
        <Card>
          <CardHeader title="UPS and backups" />
          <div className="space-y-2 p-4 text-sm">
            {r.ups ? (
              <p>
                <span className="font-medium">{r.ups.name}</span>: {r.ups.status}
                {r.ups.chargePct != null ? ` · ${Math.round(r.ups.chargePct)}% charge` : ''}
                {r.ups.runtimeSec != null ? ` · ${Math.round(r.ups.runtimeSec / 60)} min runtime` : ''}
              </p>
            ) : null}
            {r.backups.map((b) => (
              <p key={b.name}>
                <span className="font-medium">{b.name}</span>:{' '}
                {b.lastModified ? `last ran ${relativeTime(b.lastModified)}` : 'not found'}
              </p>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
}

type Draft = Pick<
  AgentConfig,
  | 'reportSec'
  | 'arp'
  | 'certs'
  | 'nut'
  | 'nutUps'
  | 'wanProbe'
  | 'speedTestUrl'
  | 'speedTestEveryMin'
  | 'reachability'
  | 'iperfServer'
> & { wanTargets: string; backups: string };

const toDraft = (c: AgentConfig): Draft => ({
  reportSec: c.reportSec,
  arp: c.arp,
  certs: c.certs,
  nut: c.nut,
  nutUps: c.nutUps,
  wanProbe: c.wanProbe,
  wanTargets: c.wanTargets.map((t) => `${t.host}:${t.port}`).join(', '),
  speedTestUrl: c.speedTestUrl,
  speedTestEveryMin: c.speedTestEveryMin,
  reachability: c.reachability,
  iperfServer: c.iperfServer,
  backups: c.backups.map((b) => `${b.name} | ${b.path} | ${b.maxAgeHours}`).join('\n'),
});

/** "host:port, host:port" → targets; "[v6]:port" works too. */
function parseTargets(s: string): AgentConfig['wanTargets'] {
  return s
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((t) => {
      const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(t);
      if (!m) throw new Error(`"${t}" isn't host:port`);
      return { host: m[1]!, port: Number(m[2]) };
    });
}

function parseBackups(s: string): AgentConfig['backups'] {
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [name, path, hours] = l.split('|').map((x) => x.trim());
      if (!name || !path) throw new Error(`Backup line "${l}" needs "name | path | hours"`);
      return { name, path, maxAgeHours: hours ? Number(hours) : 26 };
    });
}

function SettingsPane({ a }: { a: AgentDetail }) {
  const devices = useDevices(a.siteId);
  const [d, setD] = useState<Draft>(() => toDraft(a.config));
  const [name, setName] = useState(a.name);
  const [deviceId, setDeviceId] = useState(a.deviceId ?? '');
  const [err, setErr] = useState<string | null>(null);
  const save = useApiMutation((body: object) => api.patch<AgentView>(`/agents/${a.id}`, body), AGENT_KEYS);
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }));
  const submit = () => {
    setErr(null);
    try {
      const { wanTargets, backups, ...rest } = d;
      save.mutate(
        {
          name: name.trim(),
          deviceId: deviceId || null,
          config: { ...rest, wanTargets: parseTargets(wanTargets), backups: parseBackups(backups) },
        },
        { onSuccess: () => toast('Saved. The agent picks this up on its next report.') },
      );
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  const box = (key: keyof Draft, label: string, hint?: string) => (
    <label className="flex items-start gap-2 text-sm">
      <Checkbox
        checked={d[key] as boolean}
        onChange={(e) => set({ [key]: e.target.checked } as Partial<Draft>)}
        aria-label={label}
      />
      <span>
        {label}
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
    </label>
  );
  return (
    <div className="max-w-3xl space-y-5" data-testid="agent-settings">
      <ErrorBox error={err ?? save.error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Device in the plan">
          <Select aria-label="Linked device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
            <option value="">Not linked</option>
            {(devices.data ?? []).map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Report every (seconds)">
          <Input
            type="number"
            min={10}
            max={3600}
            value={d.reportSec}
            onChange={(e) => set({ reportSec: Number(e.target.value) })}
          />
        </Field>
      </div>
      <div className="space-y-3">
        <h3 className="text-sm font-semibold">Collect</h3>
        {box('arp', 'ARP cache', 'Passive: "last seen" for other devices from this host\'s neighbour table.')}
        {box('certs', 'Certificates on local TLS ports', 'Public certificate only; checked every 6 hours.')}
        {box('reachability', 'Reachability', "Ping the site's devices that have no agent, for live status.")}
        {box(
          'iperfServer',
          'Can be an iperf3 endpoint',
          'Starts a one-shot iperf3 server only when a test asks.',
        )}
        {box('nut', 'UPS through NUT (upsc)')}
        {d.nut ? (
          <Field label="UPS name" hint="As upsc knows it, e.g. ups@localhost. Blank for the first one.">
            <Input value={d.nutUps} onChange={(e) => set({ nutUps: e.target.value })} />
          </Field>
        ) : null}
        <Field
          label="Backups to watch"
          hint="One per line: name | file or folder | max age in hours. It alerts when the newest file is older."
        >
          <textarea
            className="min-h-16 rounded-md border border-border bg-panel-2 px-2 py-1.5 font-mono text-xs"
            value={d.backups}
            onChange={(e) => set({ backups: e.target.value })}
            placeholder="nas-nightly | /mnt/backup/latest | 26"
          />
        </Field>
      </div>
      <div className="space-y-3 rounded-md border border-warn/30 bg-warn/5 p-3">
        <h3 className="text-sm font-semibold">Internet checks (off by default)</h3>
        <p className="text-xs text-muted">
          These make the agent contact hosts outside your network. Nothing else does.
        </p>
        {box(
          'wanProbe',
          'WAN probe',
          'A TCP connect to each target every report, for uptime, latency and loss.',
        )}
        {d.wanProbe ? (
          <Field label="Targets (host:port)">
            <Input value={d.wanTargets} onChange={(e) => set({ wanTargets: e.target.value })} />
          </Field>
        ) : null}
        <Field
          label="Speed test URL"
          hint="A large file on a server you choose (your ISP's test file, or your own)."
        >
          <Input
            value={d.speedTestUrl}
            onChange={(e) => set({ speedTestUrl: e.target.value })}
            placeholder="https://…"
          />
        </Field>
        <Field label="Run the speed test every (minutes, 0 = only on demand)">
          <Input
            type="number"
            min={0}
            value={d.speedTestEveryMin}
            onChange={(e) => set({ speedTestEveryMin: Number(e.target.value) })}
          />
        </Field>
      </div>
      <Button data-testid="agent-save" disabled={save.isPending} onClick={submit}>
        Save
      </Button>
    </div>
  );
}

function TestsPane({ a, agents }: { a: AgentDetail; agents: AgentView[] }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const jobs = useAgentJobs(siteId);
  const mine = (jobs.data ?? []).filter((j) => j.agentId === a.id || j.peerAgentId === a.id).slice(0, 10);
  const peers = agents.filter((x) => x.id !== a.id && x.config.iperfServer && x.status === 'online');
  const [peer, setPeer] = useState('');
  const [target, setTarget] = useState('');
  const keys = [['agent-jobs']];
  const iperf = useApiMutation(
    () => api.post('/agents/jobs/throughput', { fromAgentId: a.id, toAgentId: peer }),
    keys,
  );
  const trace = useApiMutation(() => api.post('/agents/jobs/traceroute', { agentId: a.id, target }), keys);
  const speed = useApiMutation(() => api.post(`/agents/${a.id}/speedtest`), keys);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="LAN throughput (iperf3)" />
          <div className="space-y-2 p-4">
            <ErrorBox error={iperf.error} />
            <Select aria-label="Test against" value={peer} onChange={(e) => setPeer(e.target.value)}>
              <option value="">Test against…</option>
              {peers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            {!peers.length ? (
              <p className="text-xs text-muted">
                Turn on "Can be an iperf3 endpoint" on another online agent first.
              </p>
            ) : null}
            <Button size="sm" disabled={!peer || iperf.isPending} onClick={() => iperf.mutate(undefined)}>
              <Zap /> Run 10 s test
            </Button>
          </div>
        </Card>
        <Card>
          <CardHeader title="Traceroute" />
          <div className="space-y-2 p-4">
            <ErrorBox error={trace.error} />
            <Input
              list="trace-targets"
              aria-label="Traceroute target"
              placeholder="Device, IP or host name"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
            <datalist id="trace-targets">
              {(devices.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </datalist>
            <Button size="sm" disabled={!target || trace.isPending} onClick={() => trace.mutate(undefined)}>
              <Waypoints /> Trace
            </Button>
          </div>
        </Card>
        <Card>
          <CardHeader title="Speed test" />
          <div className="space-y-2 p-4">
            <ErrorBox error={speed.error} />
            <p className="text-xs text-muted">
              {a.config.speedTestUrl ? (
                <>
                  Downloads <Mono>{a.config.speedTestUrl}</Mono>.
                </>
              ) : (
                'Set a speed test URL in Settings first.'
              )}
            </p>
            <Button
              size="sm"
              disabled={!a.config.speedTestUrl || speed.isPending}
              onClick={() => speed.mutate(undefined)}
            >
              <Gauge /> Run now
            </Button>
          </div>
        </Card>
      </div>
      <Card>
        <CardHeader
          title="Recent tests"
          action={
            <Link
              to="/network/map"
              search={{ overlay: 'traceroute' } as never}
              className="text-xs text-accent"
            >
              Show on the map
            </Link>
          }
        />
        {mine.length ? (
          <Table>
            <tbody>
              {mine.map((j) => (
                <tr key={j.id} data-testid="job-row">
                  <Td>
                    <Badge>{j.kind}</Badge>
                  </Td>
                  <Td>
                    {j.kind === 'iperf3'
                      ? `${j.agentName} → ${j.peerName}`
                      : j.kind === 'traceroute'
                        ? `to ${j.params.kind === 'traceroute' ? j.params.target : ''}`
                        : j.agentName}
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
          <p className="p-4 text-sm text-muted">No tests yet.</p>
        )}
      </Card>
    </div>
  );
}

function AgentDetailPanel({ id, agents }: { id: string; agents: AgentView[] }) {
  const app = useApp();
  const owner = app.can('owner');
  const q = useAgent(id);
  const [, setUrl] = useUrlState();
  const [hours, setHours] = useState(24);
  const [confirm, setConfirm] = useState<'revoke' | 'delete' | null>(null);
  const revoke = useApiMutation(() => api.post(`/agents/${id}/revoke`), AGENT_KEYS);
  const remove = useApiMutation(() => api.del(`/agents/${id}`), AGENT_KEYS);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const a = q.data!;
  return (
    <Card className="mt-4" data-testid="agent-detail">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {a.name} <AgentStatusBadge status={a.status} />
            {a.deviceId ? (
              <Link
                to="/inventory/devices/$deviceId"
                params={{ deviceId: a.deviceId }}
                className="text-xs font-normal text-accent"
              >
                {a.deviceName}
              </Link>
            ) : null}
          </span>
        }
        action={
          owner ? (
            <div className="flex gap-1">
              {a.status !== 'revoked' ? (
                <Button size="sm" variant="ghost" onClick={() => setConfirm('revoke')}>
                  <Ban /> Revoke
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setConfirm('delete')}>
                <Trash2 /> Delete
              </Button>
            </div>
          ) : null
        }
      />
      <Tabs defaultValue={a.autofill.length ? 'autofill' : 'system'} className="p-4">
        <TabsList>
          <TabsTrigger value="system">System</TabsTrigger>
          <TabsTrigger value="metrics">Metrics</TabsTrigger>
          <TabsTrigger value="autofill">
            Auto-fill {a.autofill.length ? <Badge tone="accent">{a.autofill.length}</Badge> : null}
          </TabsTrigger>
          <TabsTrigger value="tests">Tests</TabsTrigger>
          <TabsTrigger value="actions">Actions</TabsTrigger>
          {owner ? <TabsTrigger value="settings">Settings</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="system" className="pt-4">
          <SystemPane a={a} />
        </TabsContent>
        <TabsContent value="metrics" className="pt-4">
          <div className="mb-3 flex justify-end">
            <RangeSelect hours={hours} onChange={setHours} />
          </div>
          <AgentCharts agentId={a.id} hours={hours} />
        </TabsContent>
        <TabsContent value="autofill" className="pt-4">
          {a.deviceId ? (
            <AutofillReview key={a.reportAt} agentId={a.id} items={a.autofill} canEdit={app.can('editor')} />
          ) : (
            <p className="text-sm text-muted">
              Link this agent to a device (Settings) to compare it with the plan.
            </p>
          )}
        </TabsContent>
        <TabsContent value="tests" className="pt-4">
          <TestsPane a={a} agents={agents} />
        </TabsContent>
        <TabsContent value="actions" className="pt-4">
          <AgentActionsPane a={a} />
        </TabsContent>
        {owner ? (
          <TabsContent value="settings" className="pt-4">
            <SettingsPane key={a.id} a={a} />
          </TabsContent>
        ) : null}
      </Tabs>
      {confirm ? (
        <Dialog open onOpenChange={(o) => !o && setConfirm(null)}>
          <DialogContent
            title={confirm === 'revoke' ? `Revoke ${a.name}?` : `Delete ${a.name}?`}
            description={
              confirm === 'revoke'
                ? 'Its key stops working at once and the agent exits on its next poll. Its history stays.'
                : 'Removes the agent, its metrics, WAN samples and tests. The device in the plan is kept.'
            }
            footer={
              <>
                <Button variant="ghost" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  data-testid="confirm-agent"
                  onClick={() =>
                    confirm === 'revoke'
                      ? revoke.mutate(undefined, { onSuccess: () => setConfirm(null) })
                      : remove.mutate(undefined, {
                          onSuccess: () => {
                            setConfirm(null);
                            setUrl({ agent: undefined });
                          },
                        })
                  }
                >
                  {confirm === 'revoke' ? 'Revoke' : 'Delete'}
                </Button>
              </>
            }
          >
            <ErrorBox error={revoke.error ?? remove.error} />
          </DialogContent>
        </Dialog>
      ) : null}
    </Card>
  );
}

export default function AgentsPage() {
  const app = useApp();
  const siteId = useSiteId();
  const owner = app.can('owner');
  const agents = useAgents(siteId);
  const [url, setUrl] = useUrlState();
  const [pairing, setPairing] = useState(false);
  const selected = String(url.agent ?? '');
  const list = agents.data ?? [];
  return (
    <div>
      <PageHeader
        title="Agents"
        icon={RadioTower}
        description="Small programs on your hosts that report metrics, fill in device details and run network tests. They only talk to this server."
        actions={
          <>
            <Link to="/operations/monitor" className="text-sm text-accent">
              <Activity className="mr-1 inline size-4" />
              Live Monitor
            </Link>
            {owner ? (
              <Button data-testid="pair-agent" onClick={() => setPairing(true)}>
                <Plus /> Pair agent
              </Button>
            ) : null}
          </>
        }
      />
      {owner ? <PendingPairings siteId={siteId} /> : null}
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <div>
          <ErrorBox error={agents.error} />
          {agents.isLoading ? (
            <Spinner />
          ) : list.length ? (
            <Card>
              <Table>
                <thead>
                  <tr>
                    <Th>Agent</Th>
                    <Th>Status</Th>
                    <Th>Device</Th>
                    <Th>OS</Th>
                    <Th>Now</Th>
                    <Th>Last seen</Th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((a) => (
                    <tr
                      key={a.id}
                      data-testid="agent-row"
                      className={`cursor-pointer hover:bg-panel-2 ${selected === a.id ? 'bg-panel-2' : ''}`}
                      onClick={() => setUrl({ agent: selected === a.id ? undefined : a.id })}
                    >
                      <Td className="font-medium">
                        {a.name}
                        {a.autofillCount ? (
                          <Badge tone="accent" className="ml-2" title="Auto-fill changes to review">
                            {a.autofillCount} to review
                          </Badge>
                        ) : null}
                      </Td>
                      <Td>
                        <AgentStatusBadge status={a.status} />
                      </Td>
                      <Td>{a.deviceName ?? <span className="text-muted">—</span>}</Td>
                      <Td className="text-xs">{a.summary?.os ?? a.platform ?? '—'}</Td>
                      <Td>
                        <MetricSummary s={a.summary} />
                      </Td>
                      <Td className="text-xs text-muted">
                        {a.lastSeen ? relativeTime(a.lastSeen) : 'never'}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          ) : (
            <EmptyState title="No agents yet" icon={RadioTower}>
              {owner
                ? 'Pair one to see live metrics, keep device details current and test your LAN.'
                : 'An owner can pair agents here.'}
            </EmptyState>
          )}
          {selected && list.some((a) => a.id === selected) ? (
            <AgentDetailPanel key={selected} id={selected} agents={list} />
          ) : null}
        </div>
        <Downloads />
      </div>
      {pairing ? <PairDialog onClose={() => setPairing(false)} /> : null}
    </div>
  );
}
