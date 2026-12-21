/**
 * Device › Live data (Phase 16): what integrations say about this device (online, firmware,
 * battery, where it's plugged in, mesh neighbours, DNS use, UPS readings, monitors, automations),
 * and its blast radius.
 */
import { Link } from '@tanstack/react-router';
import {
  formatBps,
  type DeviceDetail,
  type DeviceIntegrationFacts,
  type MeshLinkHistory,
  type MeshProtocol,
} from '@homenet/shared';
import { useDeviceFacts, useMeshHistory } from '@/lib/integrations';
import { relativeTime } from '@/lib/utils';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, KeyValue, Mono } from '@/components/common/common';
import { BlastList } from '@/workspaces/network/map/overlays';

const MESH_LABEL: Record<MeshProtocol, string> = { zigbee: 'Zigbee', zwave: 'Z-Wave', thread: 'Thread' };

const MESH_UNIT: Record<MeshProtocol, string> = { zigbee: 'LQI', zwave: 'dBm', thread: 'LQ' };
const TREND_TONE = { worse: 'danger', better: 'ok', steady: 'neutral', unknown: 'neutral' } as const;

function fmtLink(protocol: MeshProtocol, v: number | null): string {
  if (v == null) return '—';
  const n = Math.round(v * 10) / 10;
  return protocol === 'zwave' ? `${n} dBm` : `${MESH_UNIT[protocol]} ${n}`;
}

/** A tiny line of the link's values; higher is better in every mesh's unit. */
function Sparkline({ points }: { points: Array<[string, number]> }) {
  if (points.length < 2) return <span className="text-xs text-muted">not enough history</span>;
  const w = 160;
  const h = 32;
  const ts = points.map(([at]) => Date.parse(at));
  const vs = points.map(([, v]) => v);
  const [t0, t1] = [Math.min(...ts), Math.max(...ts)];
  const [lo, hi] = [Math.min(...vs), Math.max(...vs)];
  const x = (t: number) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * w);
  const y = (v: number) => (hi === lo ? h / 2 : h - 2 - ((v - lo) / (hi - lo)) * (h - 4));
  const d = points.map(([, v], i) => `${i ? 'L' : 'M'}${x(ts[i]!).toFixed(1)},${y(v).toFixed(1)}`).join('');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="link quality over time">
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} className="text-accent" />
    </svg>
  );
}

/** Each radio link this device has, and whether it has been getting worse this week. */
function RadioLinksCard({ deviceId }: { deviceId: string }) {
  const hist = useMeshHistory(deviceId);
  if (!hist.data?.length) return null;
  return (
    <Card data-testid="radio-links">
      <CardHeader
        title="Radio links"
        action={<span className="text-xs text-muted">quality from each sync, last 7 days</span>}
      />
      <Table>
        <thead>
          <tr>
            <Th>Neighbour</Th>
            <Th>Mesh</Th>
            <Th>Week</Th>
            <Th>Now</Th>
            <Th>Trend</Th>
          </tr>
        </thead>
        <tbody>
          {hist.data.map((l: MeshLinkHistory) => (
            <tr key={`${l.protocol}:${l.peerDeviceId}`}>
              <Td>
                <Link
                  to="/inventory/devices/$deviceId"
                  params={{ deviceId: l.peerDeviceId }}
                  className="text-accent"
                >
                  {l.peerName}
                </Link>
              </Td>
              <Td>{MESH_LABEL[l.protocol]}</Td>
              <Td>
                <Sparkline points={l.points} />
              </Td>
              <Td>
                <Mono>{fmtLink(l.protocol, l.trend.now)}</Mono>
              </Td>
              <Td>
                <Badge tone={TREND_TONE[l.trend.trend]}>
                  {l.trend.trend === 'unknown' ? 'too new' : l.trend.trend}
                </Badge>
                {l.trend.trend === 'worse' || l.trend.trend === 'better' ? (
                  <span className="ml-2 text-xs text-muted">from {fmtLink(l.protocol, l.trend.before)}</span>
                ) : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function FactsCard({ f }: { f: DeviceIntegrationFacts }) {
  const kv: Array<[string, React.ReactNode]> = [];
  if (f.online != null)
    kv.push(['Status', <Badge tone={f.online ? 'ok' : 'danger'}>{f.online ? 'online' : 'offline'}</Badge>]);
  if (f.firmware) kv.push(['Firmware', <Mono>{f.firmware}</Mono>]);
  if (f.batteryPct != null) kv.push(['Battery', `${Math.round(f.batteryPct)}%`]);
  for (const s of f.seenOn)
    kv.push([
      s.wireless ? 'Associated to' : 'Plugged into',
      <span>
        {s.deviceId ? (
          <Link to="/inventory/devices/$deviceId" params={{ deviceId: s.deviceId }} className="text-accent">
            {s.deviceName}
          </Link>
        ) : (
          s.deviceName
        )}
        {s.port ? (
          <>
            {' '}
            port <Mono>{s.port}</Mono>
          </>
        ) : null}
      </span>,
    ]);
  if (f.mesh.length)
    kv.push([
      'Mesh neighbours',
      f.mesh
        .map((m) => `${m.peerName} (${[MESH_LABEL[m.protocol], m.quality].filter(Boolean).join(', ')})`)
        .join(', '),
    ]);
  if (f.dns)
    kv.push(['DNS', `${f.dns.queries} queries${f.dns.blocked != null ? `, ${f.dns.blocked} blocked` : ''}`]);
  if (f.ups)
    kv.push([
      'UPS',
      <span>
        <Badge tone={/\bOB\b|LB/.test(f.ups.status) ? 'danger' : 'ok'}>{f.ups.status}</Badge>
        {f.ups.chargePct != null ? ` ${f.ups.chargePct}%` : ''}
        {f.ups.runtimeSec != null ? `, ${Math.round(f.ups.runtimeSec / 60)} min left` : ''}
        {f.ups.loadPct != null ? `, ${f.ups.loadPct}% load` : ''}
      </span>,
    ]);
  for (const m of f.monitors)
    kv.push([
      `Monitor ${m.name}`,
      <Badge tone={m.status === 'up' ? 'ok' : m.status === 'down' ? 'danger' : 'neutral'}>{m.status}</Badge>,
    ]);
  if (f.services.length)
    kv.push(['Services', f.services.map((s) => `${s.name}${s.status ? ` (${s.status})` : ''}`).join(', ')]);
  if (f.automations.length)
    kv.push(['Automations', f.automations.map((a) => a.name + (a.enabled ? '' : ' (off)')).join(', ')]);

  return (
    <Card data-testid="device-integration-facts">
      <CardHeader
        title={
          <Link
            to="/connect/integrations"
            search={{ integration: f.integrationId }}
            className="hover:underline"
          >
            {f.integrationName}
          </Link>
        }
        action={<span className="text-xs text-muted">{f.at ? relativeTime(f.at) : ''}</span>}
      />
      <div className="space-y-3 p-4">
        {kv.length ? (
          <KeyValue items={kv} />
        ) : (
          <p className="text-sm text-muted">Seen, nothing more to show.</p>
        )}
        {f.ports.length ? (
          <Table>
            <thead>
              <tr>
                <Th>Port</Th>
                <Th>Link</Th>
                <Th>Speed</Th>
                <Th>In</Th>
                <Th>Out</Th>
                <Th>Errors</Th>
                <Th>PoE</Th>
              </tr>
            </thead>
            <tbody>
              {f.ports.map((p) => (
                <tr key={p.index}>
                  <Td>
                    <Mono>{p.name}</Mono>
                    {p.alias ? <span className="text-xs text-muted"> {p.alias}</span> : null}
                  </Td>
                  <Td>
                    <Badge tone={p.up ? 'ok' : p.adminUp ? 'neutral' : 'warn'}>
                      {p.up ? 'up' : p.adminUp ? 'down' : 'disabled'}
                    </Badge>
                  </Td>
                  <Td className="text-xs">{p.speedMbps ? `${p.speedMbps} Mb/s` : '—'}</Td>
                  <Td className="text-xs">{p.inBps != null ? formatBps(p.inBps) : '—'}</Td>
                  <Td className="text-xs">{p.outBps != null ? formatBps(p.outBps) : '—'}</Td>
                  <Td className="text-xs">{(p.inErrors ?? 0) + (p.outErrors ?? 0) || '—'}</Td>
                  <Td className="text-xs">{p.poeW != null ? `${p.poeW} W` : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
      </div>
    </Card>
  );
}

export function DeviceIntegrationsTab({ detail }: { detail: DeviceDetail }) {
  const id = detail.device.id;
  const facts = useDeviceFacts(id);
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <div className="space-y-4">
        <ErrorBox error={facts.error} />
        {facts.isLoading ? (
          <Spinner />
        ) : facts.data?.length ? (
          <>
            {facts.data.map((f) => (
              <FactsCard key={f.integrationId} f={f} />
            ))}
            <RadioLinksCard deviceId={id} />
          </>
        ) : (
          <EmptyState title="No integration sees this device">
            Add an integration under Connect › Integrations: a controller, switch, Home Assistant or DNS
            filter that knows it.
          </EmptyState>
        )}
      </div>
      <Card>
        <CardHeader title="Blast radius" />
        <div className="p-4">
          <BlastList deviceId={id} />
        </div>
      </Card>
    </div>
  );
}
