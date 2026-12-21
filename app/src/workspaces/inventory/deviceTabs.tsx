/** The live device-page tabs, registered into the same registry extensions will use. */
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  formatLength,
  formatMoney,
  PASSIVE_DEVICE_TYPES,
  type DeviceDetail,
  type IpRow,
  type Service,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { useAudit, useRacks, useRooms } from '@/lib/queries';
import { registries } from '@/lib/registry';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Faceplate } from '@/workspaces/network/Faceplate';
import { IpDialog } from '@/workspaces/network/IpDialog';
import { DeviceAccessTab } from '@/workspaces/network/DeviceAccessTab';
import { DevicePowerTab } from './power/DevicePowerTab';
import { DeviceSecurityTab } from '@/workspaces/security/DeviceSecurityTab';
import { DeviceMonitoringTab } from '@/workspaces/operations/DeviceMonitoringTab';
import { DeviceBackupsTab } from '@/workspaces/operations/BackupsPage';
import { DeviceIntegrationsTab } from '@/workspaces/connect/DeviceIntegrationsTab';
import { DeviceJournalTab, DeviceWikiTab } from '@/workspaces/docs/DeviceDocsTabs';
import { useNetMutation } from '@/workspaces/network/common';
import { AuditTrail } from '@/components/common/AuditTrail';
import {
  DeviceIcon,
  EmptyState,
  ExposureBadge,
  KeyValue,
  Mono,
  StatusBadge,
  typeLabel,
} from '@/components/common/common';

function OverviewTab({ detail }: { detail: DeviceDetail }) {
  const { device: d } = detail;
  const app = useApp();
  const rooms = useRooms(d.siteId);
  const racks = useRacks(d.siteId);
  const room = rooms.data?.find((r) => r.id === d.roomId)?.name;
  const rack = racks.data?.find((r) => r.id === d.rackId)?.name;
  const u = d.rackU
    ? d.rackUnits && d.rackUnits > 1
      ? `U${d.rackU}–U${d.rackU + d.rackUnits - 1}`
      : `U${d.rackU}`
    : null;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Identity" />
        <div className="p-4">
          <KeyValue
            items={[
              ['Type', typeLabel(d.type)],
              ['Status', <StatusBadge key="s" status={d.status} />],
              ['Vendor', d.vendor],
              ['Model', d.model],
              ['Serial', d.serial ? <Mono key="s">{d.serial}</Mono> : null],
              ['Hostname', d.hostname ? <Mono key="h">{d.hostname}</Mono> : null],
              ['OS', d.os],
              ['Firmware', d.firmware],
              ['MACs', d.macs.length ? <Mono key="m">{d.macs.join(', ')}</Mono> : null],
              [
                'Tags',
                d.tags.length ? (
                  <span key="t" className="flex flex-wrap gap-1">
                    {d.tags.map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </span>
                ) : null,
              ],
              ['Credential ref', d.credentialRef],
            ]}
          />
        </div>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader title="Location" />
          <div className="p-4">
            <KeyValue
              items={[
                ['Room', room],
                ['Rack', rack ? `${rack}${u ? ` · ${u}` : ''}` : null],
              ]}
            />
          </div>
        </Card>
        <Card>
          <CardHeader title="Power & lifecycle" />
          <div className="p-4">
            <KeyValue
              items={[
                [
                  'Power',
                  d.powerIdleW != null || d.powerMaxW != null
                    ? `${d.powerIdleW ?? '?'} W idle · ${d.powerMaxW ?? '?'} W max`
                    : null,
                ],
                [
                  'PoE',
                  d.poeClass != null ? `class ${d.poeClass}${d.poeDrawW ? ` · ${d.poeDrawW} W` : ''}` : null,
                ],
                [
                  'Purchased',
                  d.purchaseDate
                    ? `${d.purchaseDate}${d.purchasePriceCents != null ? ` · ${formatMoney(d.purchasePriceCents, app.display?.currency)}` : ''}`
                    : null,
                ],
                ['Warranty until', d.warrantyUntil],
                ['Vendor EOL', d.eolDate],
              ]}
            />
          </div>
        </Card>
        {d.notes ? (
          <Card>
            <CardHeader title="Notes" />
            <p className="p-4 text-sm whitespace-pre-wrap">{d.notes}</p>
          </Card>
        ) : null}
      </div>
    </div>
  );
}

const FACEPLATE_TYPES: string[] = ['switch', 'router', 'firewall', 'access_point'];

function PortsTab({ detail }: { detail: DeviceDetail }) {
  const app = useApp();
  if (!detail.interfaces.length) return <EmptyState title="No ports recorded" />;
  const byLocal = new Map<string, typeof detail.connections>();
  for (const c of detail.connections)
    byLocal.set(c.localInterface.id, [...(byLocal.get(c.localInterface.id) ?? []), c]);
  const faceOf = (c: (typeof detail.connections)[number]) =>
    c.link.aInterfaceId === c.localInterface.id ? c.link.aFace : c.link.bFace;
  const showFaceplate =
    !PASSIVE_DEVICE_TYPES.includes(detail.device.type) &&
    (FACEPLATE_TYPES.includes(detail.device.type) || detail.interfaces.length >= 4);
  return (
    <div className="space-y-4">
      {showFaceplate ? <Faceplate deviceId={detail.device.id} siteId={detail.device.siteId} /> : null}
      <Card className="overflow-x-auto">
        <Table>
          <thead>
            <tr>
              <Th>Port</Th>
              <Th>Media</Th>
              <Th>Speed</Th>
              <Th>PoE</Th>
              <Th>Mode</Th>
              <Th>Connected to</Th>
              <Th>Cable</Th>
            </tr>
          </thead>
          <tbody>
            {detail.interfaces.map((i) => {
              const conns = byLocal.get(i.id) ?? [];
              return (
                <tr key={i.id}>
                  <Td className="font-mono text-xs">{i.name}</Td>
                  <Td className="text-muted">{i.media}</Td>
                  <Td className="text-muted">
                    {i.speedMbps
                      ? i.speedMbps >= 1000
                        ? `${i.speedMbps / 1000} G`
                        : `${i.speedMbps} M`
                      : '—'}
                  </Td>
                  <Td className="text-muted">{i.poeCapable ? i.poeStandard : '—'}</Td>
                  <Td className="text-muted">{i.mode}</Td>
                  <Td>
                    {conns.length ? (
                      conns.map((c) => (
                        <div key={c.link.id} className="flex items-center gap-1.5">
                          {faceOf(c) ? <Badge>{faceOf(c)}</Badge> : null}
                          <Link
                            to="/inventory/devices/$deviceId"
                            params={{ deviceId: c.remoteDevice.id }}
                            className="hover:text-accent"
                          >
                            {c.remoteDevice.name}
                          </Link>
                          <Mono className="text-muted">{c.remoteInterface.name}</Mono>
                        </div>
                      ))
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </Td>
                  <Td className="text-xs text-muted">
                    {conns.map((c) => (
                      <div key={c.link.id}>
                        {[
                          c.link.label,
                          c.link.cableType,
                          formatLength(c.link.actualLengthMm ?? c.link.computedLengthMm, app.units),
                        ]
                          .filter((x) => x && x !== '—')
                          .join(' · ')}
                        {c.link.status !== 'installed' ? (
                          <Badge tone="warn" className="ml-1">
                            {c.link.status}
                          </Badge>
                        ) : null}
                      </div>
                    ))}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}

function ConnectionsTab({ detail }: { detail: DeviceDetail }) {
  if (!detail.connections.length) return <EmptyState title="Nothing is cabled to this device" />;
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {detail.connections.map((c) => (
        <li key={c.link.id}>
          <Card className="flex items-center gap-3 p-3">
            <DeviceIcon type={c.remoteDevice.type} className="size-5" />
            <div className="min-w-0 flex-1">
              <Link
                to="/inventory/devices/$deviceId"
                params={{ deviceId: c.remoteDevice.id }}
                className="font-medium hover:text-accent"
              >
                {c.remoteDevice.name}
              </Link>
              <div className="text-xs text-muted">
                <Mono>{c.localInterface.name}</Mono> → <Mono>{c.remoteInterface.name}</Mono> ·{' '}
                {c.link.cableType}
                {c.link.label ? ` · ${c.link.label}` : ''}
              </div>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

function IpsTab({ detail }: { detail: DeviceDetail }) {
  const app = useApp();
  const [dialog, setDialog] = useState<{ ip?: IpRow } | null>(null);
  const release = useNetMutation((id: string) => api.del(`/ips/${id}`));
  const ifName = new Map(detail.interfaces.map((i) => [i.id, i.name]));
  const editable = app.can('editor');
  return (
    <Card>
      <CardHeader
        title={`IP addresses (${detail.ips.length})`}
        action={
          editable ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog({})}>
              <Plus /> Assign IP
            </Button>
          ) : null
        }
      />
      {detail.ips.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Address</Th>
              <Th>Kind</Th>
              <Th>Interface</Th>
              <Th>DNS name</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {detail.ips.map((ip) => (
              <tr key={ip.id}>
                <Td className="font-mono">{ip.address}</Td>
                <Td>{ip.kind}</Td>
                <Td className="font-mono text-xs text-muted">
                  {ip.interfaceId ? ifName.get(ip.interfaceId) : '—'}
                </Td>
                <Td className="font-mono text-xs">{ip.dnsName ?? '—'}</Td>
                <Td className="text-right whitespace-nowrap">
                  {editable ? (
                    <>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Edit ${ip.address}`}
                        onClick={() =>
                          setDialog({
                            ip: {
                              ...ip,
                              kind: ip.kind as IpRow['kind'],
                              deviceName: detail.device.name,
                              interfaceName: ip.interfaceId ? (ifName.get(ip.interfaceId) ?? null) : null,
                              mac: null,
                            },
                          })
                        }
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Release ${ip.address}`}
                        onClick={() => release.mutate(ip.id)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p className="px-4 py-3 text-sm text-muted">No IP assignments yet.</p>
      )}
      {dialog ? (
        <IpDialog
          siteId={detail.device.siteId}
          ip={dialog.ip}
          defaults={{ deviceId: detail.device.id }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </Card>
  );
}

export function ServiceTree({
  services,
  depth = 0,
  parent = null,
}: {
  services: Service[];
  depth?: number;
  parent?: string | null;
}) {
  const ids = new Set(services.map((s) => s.id));
  const level = services.filter((s) =>
    parent ? s.parentServiceId === parent : !s.parentServiceId || !ids.has(s.parentServiceId),
  );
  return (
    <>
      {level.map((s) => (
        <div key={s.id}>
          <div
            className="flex items-center gap-2 border-b border-border/60 py-1.5 text-sm"
            style={{ paddingLeft: depth * 20 + 8 }}
          >
            <Badge>{s.kind}</Badge>
            <Link to="/inventory/services" search={{ focus: s.id }} className="font-medium hover:text-accent">
              {s.name}
            </Link>
            {s.version ? <span className="text-xs text-muted">{s.version}</span> : null}
            <ExposureBadge exposure={s.exposure} />
            {s.ports.length ? (
              <Mono className="text-muted">{s.ports.map((p) => `${p.port}/${p.protocol}`).join(' ')}</Mono>
            ) : null}
            {s.webUrl ? (
              <a
                href={s.webUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="ml-auto text-muted hover:text-accent"
                aria-label={`Open ${s.name}`}
              >
                <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>
          <ServiceTree services={services} depth={depth + 1} parent={s.id} />
        </div>
      ))}
    </>
  );
}

function ServicesTab({ detail }: { detail: DeviceDetail }) {
  if (!detail.services.length)
    return <EmptyState title="Nothing runs here yet">Add one from Inventory → Services.</EmptyState>;
  return (
    <Card className="p-2">
      <ServiceTree services={detail.services} />
    </Card>
  );
}

function IotTab({ detail }: { detail: DeviceDetail }) {
  const { iot, iotChildren } = detail;
  if (!iot && !iotChildren.length)
    return (
      <EmptyState title="No IoT details">
        Protocol, hub and mesh neighbours come from an integration such as Home Assistant (Connect ›
        Integrations).
      </EmptyState>
    );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {iot ? (
        <Card>
          <CardHeader title="Pairing" />
          <div className="p-4">
            <KeyValue
              items={[
                ['Protocol', iot.protocol],
                [
                  'Paired through',
                  iot.parentDeviceId ? (
                    <Link
                      key="p"
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: iot.parentDeviceId }}
                      className="text-accent"
                    >
                      open hub
                    </Link>
                  ) : null,
                ],
                [
                  'Cloud dependency',
                  <Badge key="c" tone={iot.cloudDependency === 'required' ? 'warn' : 'neutral'}>
                    {iot.cloudDependency}
                  </Badge>,
                ],
                ['Local control', iot.localControl ? 'yes' : 'no'],
                ['Integration', iot.integration],
                ['Battery', iot.batteryPct != null ? `${iot.batteryPct}%` : null],
              ]}
            />
          </div>
        </Card>
      ) : null}
      {iotChildren.length ? (
        <Card>
          <CardHeader title={`Paired devices (${iotChildren.length})`} />
          <ul className="p-2">
            {iotChildren.map((c) => (
              <li key={c.id}>
                <Link
                  to="/inventory/devices/$deviceId"
                  params={{ deviceId: c.id }}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-panel-2"
                >
                  <DeviceIcon type={c.type} /> {c.name}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

function HistoryTab({ detail }: { detail: DeviceDetail }) {
  const q = useAudit({ entityType: 'device', entityId: detail.device.id, limit: 200 });
  if (q.isLoading) return <Spinner />;
  return <AuditTrail events={q.data ?? []} />;
}

let done = false;
export function registerDeviceTabs(): void {
  if (done) return;
  done = true;
  const T = registries.deviceTabs;
  T.register({ id: 'overview', order: 10, label: 'Overview', component: OverviewTab });
  T.register({ id: 'ports', order: 20, label: 'Ports', component: PortsTab });
  T.register({ id: 'ips', order: 30, label: 'IPs', component: IpsTab });
  T.register({ id: 'connections', order: 40, label: 'Connections', component: ConnectionsTab });
  T.register({ id: 'services', order: 50, label: 'Services', component: ServicesTab });
  T.register({ id: 'access', order: 60, label: 'Access', component: DeviceAccessTab });
  T.register({ id: 'power', order: 70, label: 'Power', component: DevicePowerTab });
  T.register({ id: 'iot', order: 80, label: 'IoT', component: IotTab });
  T.register({ id: 'security', order: 90, label: 'Security', component: DeviceSecurityTab });
  T.register({ id: 'monitoring', order: 100, label: 'Monitoring', component: DeviceMonitoringTab });
  T.register({ id: 'live', order: 105, label: 'Live data', component: DeviceIntegrationsTab });
  T.register({ id: 'backups', order: 110, label: 'Backups', component: DeviceBackupsTab });
  T.register({ id: 'wiki', order: 120, label: 'Wiki', component: DeviceWikiTab });
  T.register({ id: 'journal', order: 130, label: 'Journal', component: DeviceJournalTab });
  T.register({ id: 'history', order: 140, label: 'History', component: HistoryTab });
}
