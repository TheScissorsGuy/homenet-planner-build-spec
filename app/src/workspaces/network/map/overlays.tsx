/**
 * Built-in map overlays, registered through `registries.mapOverlays` like an extension would.
 * Issues and Path work on plan data; live status, utilization, throughput and traceroute come from
 * monitoring agents (Phase 14); blast radius walks cables, power, hubs and services, plus Home
 * Assistant automations from integrations (Phase 16).
 */
import { useEffect, useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { Activity, Bomb, Gauge, ListChecks, Route, Waypoints, Zap } from 'lucide-react';
import {
  findMapPath,
  formatBps,
  utilizationTone,
  type AgentJobView,
  type LintSeverity,
  type MapGraph,
} from '@homenet/shared';
import { useAgentJobs, useMonitorLive } from '@/lib/monitor';
import { useBlastRadius } from '@/lib/integrations';
import { useLint } from '@/lib/queries';
import { relativeTime } from '@/lib/utils';
import { registries, type MapOverlayProps, type MapTone } from '@/lib/registry';
import { useUrlState } from '@/lib/url-state';
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';

const SEVERITY_TONE: Record<LintSeverity, MapTone> = { error: 'danger', warning: 'warn', info: 'info' };
const RANK: Record<MapTone, number> = { danger: 3, warn: 2, info: 1, ok: 0, path: 0 };

const REASON_LABEL: Record<string, string> = {
  network: 'no path out',
  power: 'loses power',
  hub: 'hub down',
};

/** Pick a device: what fails with it lights up (it red, the rest amber), with services and automations. */
export function BlastList({
  deviceId,
  label,
}: {
  deviceId: string;
  label?: (id: string) => string | undefined;
}) {
  const q = useBlastRadius(deviceId);
  const r = q.data;
  if (q.isLoading) return <p className="text-xs text-muted">Working it out…</p>;
  if (!r) return null;
  const name = (id: string, fallback: string) => label?.(id) ?? fallback;
  return (
    <div className="space-y-2 text-sm" data-testid="blast-radius">
      {r.noEdge ? (
        <p className="text-xs text-warn">
          No modem, ONT or router is cabled in, so network reach isn't counted.
        </p>
      ) : null}
      {!r.devices.length && !r.services.length && !r.automations.length ? (
        <p className="text-xs text-muted">Nothing else depends on it.</p>
      ) : null}
      {r.devices.length ? (
        <div>
          <div className="text-xs font-medium text-muted">Devices ({r.devices.length})</div>
          <ul className="space-y-0.5">
            {r.devices.map((d) => (
              <li key={d.id}>
                <Link to="/inventory/devices/$deviceId" params={{ deviceId: d.id }} className="text-accent">
                  {name(d.id, d.name)}
                </Link>{' '}
                <span className="text-xs text-muted">
                  {d.reasons.map((x) => REASON_LABEL[x] ?? x).join(', ')}
                  {d.via ? ` (via ${d.via})` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {r.services.length ? (
        <div>
          <div className="text-xs font-medium text-muted">Services ({r.services.length})</div>
          <ul className="space-y-0.5">
            {r.services.map((s) => (
              <li key={s.id}>
                {s.name}{' '}
                <span className="text-xs text-muted">
                  {s.reason === 'dependency' ? 'needs' : s.reason === 'parent' ? 'inside' : 'runs on'} {s.via}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {r.automations.length ? (
        <div>
          <div className="text-xs font-medium text-muted">Automations ({r.automations.length})</div>
          <ul className="space-y-0.5">
            {r.automations.map((a) => (
              <li key={a.id}>
                {a.name}{' '}
                <span className="text-xs text-muted">
                  ({a.source}: {a.devices.join(', ')})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function BlastOverlay({ graph, setHighlight }: MapOverlayProps) {
  const [url, setUrl] = useUrlState();
  const target = String(url.blast ?? '');
  const choices = useMemo(
    () => graph.nodes.filter((n) => n.kind === 'device').sort((a, b) => a.label.localeCompare(b.label)),
    [graph],
  );
  const q = useBlastRadius(target || null);
  useEffect(() => {
    if (!target || !q.data) {
      setHighlight(null);
      return;
    }
    const nodes: Record<string, MapTone> = { [target]: 'danger' };
    for (const d of q.data.devices) nodes[d.id] = 'warn';
    setHighlight({ dimOthers: true, nodes });
    return () => setHighlight(null);
  }, [target, q.data, setHighlight]);
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label;
  return (
    <div className="space-y-2 text-sm">
      <label className="block text-xs text-muted">
        If this fails
        <Select
          aria-label="Blast radius device"
          value={target}
          onChange={(e) => setUrl({ blast: e.target.value })}
        >
          <option value="">Pick a device…</option>
          {choices.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
        </Select>
      </label>
      {target ? (
        <BlastList deviceId={target} label={label} />
      ) : (
        <p className="text-xs text-muted">
          Follows cables to the edge, UPS and PDU outlets, IoT hubs, service hosts and dependencies, and Home
          Assistant automations.
        </p>
      )}
    </div>
  );
}

/** Lint findings on the map: devices and VLANs with problems get a coloured ring and a count. */
function IssuesOverlay({ siteId, graph, setHighlight }: MapOverlayProps) {
  const lint = useLint(siteId);
  const hits = useMemo(() => {
    const ids = new Set(graph.nodes.map((n) => n.id));
    const nodeFor = (type: string, id: string) =>
      type === 'device' && ids.has(id) ? id : type === 'vlan' && ids.has(`vlan:${id}`) ? `vlan:${id}` : null;
    const out = new Map<string, { tone: MapTone; count: number; messages: string[] }>();
    for (const f of lint.data?.findings ?? []) {
      if (f.suppressed) continue;
      const tone = SEVERITY_TONE[f.severity];
      const targets = new Set(
        [f.entity, ...f.related].flatMap((r) => (r ? [nodeFor(r.type, r.id)] : [])).filter(Boolean),
      );
      for (const id of targets as Set<string>) {
        const cur = out.get(id) ?? { tone, count: 0, messages: [] };
        if (RANK[tone] > RANK[cur.tone]) cur.tone = tone;
        cur.count++;
        cur.messages.push(f.message);
        out.set(id, cur);
      }
    }
    return out;
  }, [lint.data, graph]);

  useEffect(() => {
    setHighlight({
      nodes: Object.fromEntries([...hits].map(([id, h]) => [id, h.tone])),
      badges: Object.fromEntries(
        [...hits].map(([id, h]) => [id, `${h.count} issue${h.count === 1 ? '' : 's'}`]),
      ),
    });
    return () => setHighlight(null);
  }, [hits, setHighlight]);

  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  if (!hits.size) return <p className="text-sm text-muted">No open issues on the objects in this view.</p>;
  return (
    <ul className="space-y-2 text-sm" data-testid="map-issues">
      {[...hits].map(([id, h]) => (
        <li key={id}>
          <div className="flex items-center gap-2 font-medium">
            <Badge tone={h.tone === 'danger' ? 'danger' : h.tone === 'warn' ? 'warn' : 'info'}>
              {h.count}
            </Badge>
            {label(id)}
          </div>
          <ul className="mt-0.5 ml-1 list-inside list-disc text-xs text-muted">
            {h.messages.slice(0, 3).map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** The cable path between two devices (the planned route; Phase 14 adds measured traceroutes). */
function PathOverlay({ graph, setHighlight }: MapOverlayProps) {
  const [url, setUrl] = useUrlState();
  const from = String(url.from ?? '');
  const to = String(url.to ?? '');
  const choices = useMemo(
    () =>
      graph.nodes
        .filter((n) => n.kind === 'device' || n.kind === 'internet')
        .sort((a, b) => a.label.localeCompare(b.label)),
    [graph],
  );
  const path = useMemo(() => (from && to ? findMapPath(graph, from, to) : null), [graph, from, to]);

  useEffect(() => {
    if (!path) setHighlight(from && to ? { dimOthers: true } : null);
    else
      setHighlight({
        dimOthers: true,
        nodes: Object.fromEntries(path.nodes.map((id) => [id, 'path' as const])),
        edges: Object.fromEntries(path.edges.map((id) => [id, 'path' as const])),
      });
    return () => setHighlight(null);
  }, [path, from, to, setHighlight]);

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const edgeById = new Map(graph.edges.map((e) => [e.id, e]));
  return (
    <div className="space-y-2 text-sm">
      <label className="block text-xs text-muted">
        From
        <Select aria-label="Path from" value={from} onChange={(e) => setUrl({ from: e.target.value })}>
          <option value="">Pick a device…</option>
          {choices.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
        </Select>
      </label>
      <label className="block text-xs text-muted">
        To
        <Select aria-label="Path to" value={to} onChange={(e) => setUrl({ to: e.target.value })}>
          <option value="">Pick a device…</option>
          {choices.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
        </Select>
      </label>
      {from && to ? (
        path ? (
          <ol className="space-y-1" data-testid="map-path">
            {path.nodes.map((id, i) => {
              const e = i > 0 ? edgeById.get(path.edges[i - 1]!) : null;
              return (
                <li key={id}>
                  {e?.label ? <div className="pl-3 font-mono text-[10px] text-muted">↓ {e.label}</div> : null}
                  <span className="font-medium">{byId.get(id)?.label ?? id}</span>
                </li>
              );
            })}
            <li className="pt-1 text-xs text-muted">
              {path.edges.length} hop{path.edges.length === 1 ? '' : 's'}
            </li>
          </ol>
        ) : (
          <p className="text-warn">
            These aren't connected on this view (check cabling, or try the Physical view).
          </p>
        )
      ) : (
        <p className="text-xs text-muted">
          Shows the cable path a packet would take, through switches and patch panels.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------- monitoring overlays

function NoAgents() {
  return (
    <p className="text-xs text-muted">
      Needs a monitoring agent.{' '}
      <Link to="/connect/agents" className="text-accent">
        Pair one
      </Link>
      .
    </p>
  );
}

/** Up/down per device, from its own agent or from another agent's reachability pings. */
function StatusOverlay({ siteId, graph, setHighlight }: MapOverlayProps) {
  const live = useMonitorLive(siteId);
  const hits = useMemo(() => {
    const ids = new Set(graph.nodes.map((n) => n.id));
    return Object.entries(live.data?.devices ?? {}).filter(([id]) => ids.has(id));
  }, [live.data, graph]);
  useEffect(() => {
    setHighlight({
      nodes: Object.fromEntries(hits.map(([id, s]) => [id, s.state === 'up' ? 'ok' : 'danger'] as const)),
      badges: Object.fromEntries(
        hits
          .filter(([, s]) => s.state === 'down' || s.rttMs != null)
          .map(([id, s]) => [id, s.state === 'down' ? 'down' : `${Math.round(s.rttMs!)} ms`]),
      ),
    });
    return () => setHighlight(null);
  }, [hits, setHighlight]);
  if (!live.data?.agents) return <NoAgents />;
  const down = hits.filter(([, s]) => s.state === 'down');
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div className="space-y-2 text-sm" data-testid="map-status">
      <p>
        <span className="text-ok">{hits.length - down.length} up</span> ·{' '}
        <span className={down.length ? 'text-danger' : ''}>{down.length} down</span> ·{' '}
        <span className="text-muted">
          {graph.nodes.filter((n) => n.kind === 'device').length - hits.length} not monitored
        </span>
      </p>
      {down.map(([id, s]) => (
        <p key={id} className="text-xs">
          <span className="font-medium text-danger">{label(id)}</span>{' '}
          <span className="text-muted">{s.source === 'agent' ? 'agent silent' : `no reply to ${s.by}`}</span>
        </p>
      ))}
      <p className="text-xs text-muted">
        Updated {live.data.at ? relativeTime(live.data.at) : '—'}. Turn on "Reachability" on an agent to watch
        devices that have no agent.
      </p>
    </div>
  );
}

/** Link ids a map edge stands for: a cable, or a chain of cables through patch panels. */
export function edgeLinkIds(edgeId: string): string[] {
  if (edgeId.startsWith('cab:')) return [edgeId.slice(4)];
  if (edgeId.startsWith('ch:')) return edgeId.slice(3).split('+');
  return [];
}

const UTIL_TONE = { idle: 'ok', ok: 'ok', busy: 'warn', hot: 'danger', unknown: null } as const;

/** Colour cables by the load an agent measured on the port at either end. */
function UtilizationOverlay({ siteId, graph, setHighlight }: MapOverlayProps) {
  const live = useMonitorLive(siteId);
  const rows = useMemo(() => {
    const links = live.data?.links ?? {};
    const out: Array<{ edge: MapGraph['edges'][number]; pct: number | null; bps: number; via: string }> = [];
    for (const e of graph.edges) {
      const hits = edgeLinkIds(e.id)
        .map((id) => links[id])
        .filter((x): x is NonNullable<typeof x> => !!x);
      if (!hits.length) continue;
      const top = hits.reduce((a, b) => ((b.pct ?? -1) > (a.pct ?? -1) ? b : a));
      out.push({ edge: e, pct: top.pct, bps: Math.max(top.rxBps, top.txBps), via: top.via });
    }
    return out.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.bps - a.bps);
  }, [live.data, graph]);
  useEffect(() => {
    const edges: Record<string, MapTone> = {};
    for (const r of rows) {
      const tone = UTIL_TONE[utilizationTone(r.pct)];
      if (tone) edges[r.edge.id] = tone;
    }
    setHighlight({ edges });
    return () => setHighlight(null);
  }, [rows, setHighlight]);
  if (!live.data?.agents) return <NoAgents />;
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div className="space-y-2 text-sm" data-testid="map-utilization">
      {rows.length ? (
        <ul className="space-y-1">
          {rows.slice(0, 12).map((r) => (
            <li key={r.edge.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate">
                {label(r.edge.source)} ↔ {label(r.edge.target)}
              </span>
              <span className="shrink-0 font-mono">
                {r.pct == null ? formatBps(r.bps) : `${Math.round(r.pct)}%`}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">
          No measured cables here. Utilization shows on cables plugged into a host that runs an agent, matched
          by port name.
        </p>
      )}
      <p className="text-xs text-muted">Green under 50%, amber to 80%, red above (busier direction).</p>
    </div>
  );
}

/** Nodes and edges along consecutive known stops, using the map's own cable paths between them. */
function pathThrough(graph: MapGraph, stops: string[]) {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const known = stops.filter((id, i) => ids.has(id) && stops.indexOf(id) === i);
  const nodes: Record<string, MapTone> = {};
  const edges: Record<string, MapTone> = {};
  for (const id of known) nodes[id] = 'path';
  for (let i = 1; i < known.length; i++) {
    const p = findMapPath(graph, known[i - 1]!, known[i]!);
    for (const n of p?.nodes ?? []) nodes[n] = 'path';
    for (const e of p?.edges ?? []) edges[e] = 'path';
  }
  return { nodes, edges, known };
}

function JobPicker({
  jobs,
  value,
  onChange,
  describe,
  label,
}: {
  jobs: AgentJobView[];
  value: string;
  onChange: (id: string) => void;
  describe: (j: AgentJobView) => string;
  label: string;
}) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Pick a test…</option>
      {jobs.map((j) => (
        <option key={j.id} value={j.id}>
          {describe(j)} · {relativeTime(j.createdAt)}
        </option>
      ))}
    </Select>
  );
}

/** A measured path: the hops an agent's traceroute saw, matched to devices by IP. */
function TracerouteOverlay({ siteId, graph, setHighlight }: MapOverlayProps) {
  const jobs = useAgentJobs(siteId, 'traceroute', 30);
  const [url, setUrl] = useUrlState();
  const done = (jobs.data ?? []).filter((j) => j.status === 'done');
  const job = done.find((j) => j.id === url.job) ?? done[0];
  const route = useMemo(() => {
    if (!job) return null;
    const stops = [job.deviceId, ...(job.hops ?? []).map((h) => h.deviceId), job.peerDeviceId].filter(
      (x): x is string => !!x,
    );
    return pathThrough(graph, stops);
  }, [job, graph]);
  useEffect(() => {
    if (!route || !job) {
      setHighlight(null);
      return;
    }
    const badges: Record<string, string> = {};
    (job.hops ?? []).forEach((h) => {
      if (h.deviceId && route.nodes[h.deviceId])
        badges[h.deviceId] = `hop ${h.hop}${h.rttMs != null ? ` · ${Math.round(h.rttMs)} ms` : ''}`;
    });
    setHighlight({ dimOthers: true, nodes: route.nodes, edges: route.edges, badges });
    return () => setHighlight(null);
  }, [route, job, setHighlight]);
  const target = (j: AgentJobView) => (j.params.kind === 'traceroute' ? j.params.target : '');
  if (!jobs.data?.length)
    return (
      <p className="text-xs text-muted">
        No traceroutes yet. Run one from an agent's Tests tab on{' '}
        <Link to="/connect/agents" className="text-accent">
          Connect › Agents
        </Link>
        .
      </p>
    );
  return (
    <div className="space-y-2 text-sm" data-testid="map-traceroute">
      <JobPicker
        jobs={done}
        value={job?.id ?? ''}
        onChange={(id) => setUrl({ job: id })}
        describe={(j) => `${j.agentName} → ${target(j)}`}
        label="Traceroute"
      />
      {job ? (
        <ol className="space-y-0.5 font-mono text-xs">
          {(job.hops ?? []).map((h) => (
            <li key={h.hop} className={h.deviceId ? '' : 'text-muted'}>
              {h.hop}. {h.ip ?? '*'} {h.name ? <span className="font-sans text-accent">{h.name}</span> : null}
              {h.rttMs != null ? ` ${Math.round(h.rttMs)} ms` : ''}
            </li>
          ))}
        </ol>
      ) : null}
      <p className="text-xs text-muted">Hops that match a device's IP are drawn along the map's cables.</p>
    </div>
  );
}

/** iperf3 results between two agents, drawn along the cable path between their devices. */
function ThroughputOverlay({ siteId, graph, setHighlight }: MapOverlayProps) {
  const jobs = useAgentJobs(siteId, 'iperf3', 30);
  const [url, setUrl] = useUrlState();
  const done = (jobs.data ?? []).filter((j) => j.status === 'done');
  const job = done.find((j) => j.id === url.job) ?? done[0];
  const route = useMemo(
    () =>
      job
        ? pathThrough(
            graph,
            [job.deviceId, job.peerDeviceId].filter((x): x is string => !!x),
          )
        : null,
    [job, graph],
  );
  useEffect(() => {
    if (!route || !job) {
      setHighlight(null);
      return;
    }
    const rate = formatBps(job.result?.receivedBps ?? job.result?.sentBps);
    setHighlight({
      dimOthers: true,
      nodes: route.nodes,
      edges: route.edges,
      badges: Object.fromEntries(route.known.map((id) => [id, rate])),
    });
    return () => setHighlight(null);
  }, [route, job, setHighlight]);
  if (!jobs.data?.length)
    return (
      <p className="text-xs text-muted">
        No throughput tests yet. Run one from an agent's Tests tab on{' '}
        <Link to="/connect/agents" className="text-accent">
          Connect › Agents
        </Link>
        .
      </p>
    );
  return (
    <div className="space-y-2 text-sm" data-testid="map-throughput">
      <JobPicker
        jobs={done}
        value={job?.id ?? ''}
        onChange={(id) => setUrl({ job: id })}
        describe={(j) => `${j.agentName} → ${j.peerName} ${formatBps(j.result?.receivedBps)}`}
        label="Throughput test"
      />
      {job?.result ? (
        <p className="text-xs">
          Received <span className="font-mono">{formatBps(job.result.receivedBps)}</span>, sent{' '}
          <span className="font-mono">{formatBps(job.result.sentBps)}</span>
          {job.result.retransmits != null ? `, ${job.result.retransmits} retransmits` : ''}.
        </p>
      ) : null}
      {route && route.known.length < 2 ? (
        <p className="text-xs text-warn">Link both agents to devices to draw the path.</p>
      ) : null}
    </div>
  );
}

let done = false;
export function registerMapOverlays(): void {
  if (done) return;
  done = true;
  const O = registries.mapOverlays;
  O.register({
    id: 'issues',
    order: 10,
    label: 'Issues',
    icon: ListChecks,
    description: 'Lint findings on devices and VLANs.',
    component: IssuesOverlay,
  });
  O.register({
    id: 'path',
    order: 20,
    label: 'Path',
    icon: Route,
    description: 'The cable path between two devices.',
    component: PathOverlay,
  });
  O.register({
    id: 'status',
    order: 30,
    label: 'Live status',
    icon: Activity,
    description: 'Up/down from the monitoring agent.',
    component: StatusOverlay,
  });
  O.register({
    id: 'utilization',
    order: 40,
    label: 'Link utilization',
    icon: Gauge,
    description: 'Colour links by measured load.',
    component: UtilizationOverlay,
  });
  O.register({
    id: 'traceroute',
    order: 50,
    label: 'Traceroute',
    icon: Waypoints,
    description: 'A measured path between two devices.',
    component: TracerouteOverlay,
  });
  O.register({
    id: 'throughput',
    order: 60,
    label: 'LAN throughput',
    icon: Zap,
    description: 'iperf3 results between agents.',
    component: ThroughputOverlay,
  });
  O.register({
    id: 'blast',
    order: 70,
    label: 'Blast radius',
    icon: Bomb,
    component: BlastOverlay,
    description: 'Everything downstream of a device: network, power, hubs, services and automations.',
  });
}
