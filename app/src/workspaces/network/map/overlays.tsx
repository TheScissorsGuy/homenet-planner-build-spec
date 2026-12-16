/**
 * Built-in map overlays, registered through `registries.mapOverlays` like an extension would.
 * Issues and Path work on plan data today; live status, utilization, throughput and traceroute
 * need the monitoring agent (Phase 14), and blast radius needs power and automations data.
 */
import { useEffect, useMemo } from 'react';
import { Activity, Bomb, Gauge, ListChecks, Route, Waypoints, Zap } from 'lucide-react';
import { findMapPath, type LintSeverity } from '@homenet/shared';
import { useLint } from '@/lib/queries';
import { registries, type MapOverlayProps, type MapTone } from '@/lib/registry';
import { useUrlState } from '@/lib/url-state';
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';

const SEVERITY_TONE: Record<LintSeverity, MapTone> = { error: 'danger', warning: 'warn', info: 'info' };
const RANK: Record<MapTone, number> = { danger: 3, warn: 2, info: 1, ok: 0, path: 0 };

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
    phase: 14,
    description: 'Up/down from the monitoring agent.',
  });
  O.register({
    id: 'utilization',
    order: 40,
    label: 'Link utilization',
    icon: Gauge,
    phase: 14,
    description: 'Colour links by measured load.',
  });
  O.register({
    id: 'traceroute',
    order: 50,
    label: 'Traceroute',
    icon: Waypoints,
    phase: 14,
    description: 'A measured path between two devices.',
  });
  O.register({
    id: 'throughput',
    order: 60,
    label: 'LAN throughput',
    icon: Zap,
    phase: 14,
    description: 'iperf3 results between agents.',
  });
  O.register({
    id: 'blast',
    order: 70,
    label: 'Blast radius',
    icon: Bomb,
    phase: 7,
    description: 'Everything downstream of a device: network, power, services.',
  });
}
