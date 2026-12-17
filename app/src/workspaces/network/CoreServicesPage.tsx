/**
 * Core Services (§7.5): who answers DNS, DHCP, NTP, routing and reverse proxying for each subnet,
 * what each provider runs on, whether it rides out a power cut, and what breaks when it stops.
 * Mark services as providing a role in Inventory › Services; set a subnet's DNS, NTP and DHCP
 * server in Network › IP Plan.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  BatteryCharging,
  BatteryWarning,
  ChevronDown,
  ChevronRight,
  Globe,
  HelpCircle,
  Workflow,
} from 'lucide-react';
import {
  CORE_ROLES,
  CORE_ROLE_LABELS,
  type CoreProvider,
  type CoreReport,
  type CoreRole,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useSiteId } from '@/lib/app-state';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Mono, PageHeader } from '@/components/common/common';

type CoreView = CoreReport & {
  devices: Record<string, { name: string; type: string; status: string }>;
  services: Record<string, { name: string; hostDeviceId: string | null }>;
};

export const useCoreServices = (siteId?: string) =>
  useQuery({
    queryKey: ['core-services', siteId],
    queryFn: () => api.get<CoreView>('/core-services', { siteId }),
    enabled: !!siteId,
  });

function Power({ p }: { p: CoreProvider }) {
  if (p.onUps === null) return null;
  return p.onUps ? (
    <Badge tone="ok" title="Its device is on a UPS-backed outlet">
      <BatteryCharging className="size-3" /> UPS
    </Badge>
  ) : (
    <Badge tone="warn" title="Not on a UPS-backed outlet">
      <BatteryWarning className="size-3" /> no UPS
    </Badge>
  );
}

function ProviderName({ p }: { p: CoreProvider }) {
  const icon =
    p.kind === 'external' ? (
      <Globe className="size-3.5 text-muted" />
    ) : p.kind === 'unknown' ? (
      <HelpCircle className="size-3.5 text-warn" />
    ) : null;
  return (
    <span className="inline-flex items-center gap-1">
      {icon}
      {p.deviceId && p.kind === 'device' ? (
        <Link to="/inventory/devices/$deviceId" params={{ deviceId: p.deviceId }} className="hover:underline">
          {p.name}
        </Link>
      ) : (
        p.name
      )}
    </span>
  );
}

function ProviderRow({ p, data }: { p: CoreProvider; data: CoreView }) {
  const [open, setOpen] = useState(false);
  const affected = p.affectedDeviceIds.length + p.affectedServiceIds.length;
  return (
    <>
      <tr data-testid="core-provider">
        <Td>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center text-muted disabled:cursor-default disabled:opacity-30"
            onClick={() => setOpen(!open)}
            disabled={!affected}
            aria-label="What breaks"
          >
            {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          </button>
        </Td>
        <Td>
          <ProviderName p={p} />
          {p.address ? <Mono className="ml-2 text-xs text-muted">{p.address}</Mono> : null}
        </Td>
        <Td className="text-xs text-muted">{p.runsOn.length ? p.runsOn.join(' › ') : '—'}</Td>
        <Td>
          <div className="flex flex-wrap gap-1">
            {p.roles.map((r) => (
              <Badge key={r} tone="accent">
                {CORE_ROLE_LABELS[r]}
              </Badge>
            ))}
            <Power p={p} />
          </div>
        </Td>
        <Td className="text-right font-mono">{p.subnetIds.length || ''}</Td>
        <Td className="text-right">
          {affected ? (
            <span className="font-mono">
              {p.affectedDeviceIds.length} devices
              {p.affectedServiceIds.length ? `, ${p.affectedServiceIds.length} services` : ''}
            </span>
          ) : (
            <span className="text-muted">—</span>
          )}
        </Td>
        <Td className="text-xs text-warn">
          {p.warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </Td>
      </tr>
      {open ? (
        <tr>
          <Td />
          <Td colSpan={6} className="bg-panel-2/40 text-xs" data-testid="core-breaks">
            <p className="mb-1 font-medium">If {p.name} stops:</p>
            {p.affectedDeviceIds.length ? (
              <p>
                <span className="text-muted">Devices: </span>
                {p.affectedDeviceIds
                  .map((id) => data.devices[id]?.name ?? id)
                  .sort()
                  .join(', ')}
              </p>
            ) : null}
            {p.affectedServiceIds.length ? (
              <p>
                <span className="text-muted">Services: </span>
                {p.affectedServiceIds
                  .map((id) => data.services[id]?.name ?? id)
                  .sort()
                  .join(', ')}
              </p>
            ) : null}
          </Td>
        </tr>
      ) : null}
    </>
  );
}

export default function CoreServicesPage() {
  const siteId = useSiteId();
  const q = useCoreServices(siteId);
  const data = q.data;
  const byKey = new Map(data?.providers.map((p) => [p.key, p]));
  const name = (key: string | null) => (key ? (byKey.get(key)?.name ?? key) : '—');
  const ordered = (data?.providers ?? []).slice().sort((a, b) => {
    const rank = (p: CoreProvider) => Math.min(...p.roles.map((r) => CORE_ROLES.indexOf(r as CoreRole)));
    return rank(a) - rank(b) || b.affectedDeviceIds.length - a.affectedDeviceIds.length;
  });
  return (
    <div>
      <PageHeader
        title="Core Services"
        icon={Workflow}
        description="Who answers DNS, DHCP, NTP and routing for each subnet, what each one runs on, and what breaks when it stops. Mark services as providing a role in Services; set each subnet's DNS, NTP and DHCP server in the IP Plan."
      />
      <ErrorBox error={q.error} />
      {!data ? (
        <Spinner />
      ) : !data.providers.length ? (
        <EmptyState title="No core services yet" icon={Workflow}>
          Add subnets with a gateway and DNS servers in the IP Plan.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <Card className="overflow-x-auto">
            <CardHeader title="Providers" />
            <Table data-testid="core-providers">
              <thead>
                <tr>
                  <Th className="w-6" />
                  <Th>Provider</Th>
                  <Th>Runs on</Th>
                  <Th>Roles</Th>
                  <Th className="text-right">Subnets</Th>
                  <Th className="text-right">Depends on it</Th>
                  <Th>Notes</Th>
                </tr>
              </thead>
              <tbody>
                {ordered.map((p) => (
                  <ProviderRow key={p.key} p={p} data={data} />
                ))}
              </tbody>
            </Table>
          </Card>
          <Card className="overflow-x-auto">
            <CardHeader title="Subnets" />
            <Table data-testid="core-subnets">
              <thead>
                <tr>
                  <Th>Subnet</Th>
                  <Th>Gateway</Th>
                  <Th>DNS</Th>
                  <Th>DHCP</Th>
                  <Th>NTP</Th>
                  <Th className="text-right">Devices</Th>
                  <Th>Problems</Th>
                </tr>
              </thead>
              <tbody>
                {data.subnets.map((s) => (
                  <tr key={s.id}>
                    <Td>
                      <Mono>{s.cidr}</Mono> <span className="text-xs text-muted">{s.label}</span>
                    </Td>
                    <Td>
                      {name(s.gateway)}
                      {s.gatewayAssumed ? (
                        <Badge
                          className="ml-1"
                          title="No device holds the gateway address; the router is assumed"
                        >
                          assumed
                        </Badge>
                      ) : null}
                    </Td>
                    <Td>
                      {s.dns.length ? s.dns.map(name).join(', ') : <span className="text-muted">—</span>}
                    </Td>
                    <Td>
                      {name(s.dhcp)}
                      {s.dhcpAssumed ? <Badge className="ml-1">assumed</Badge> : null}
                    </Td>
                    <Td>
                      {s.ntp.length ? s.ntp.map(name).join(', ') : <span className="text-muted">—</span>}
                    </Td>
                    <Td className="text-right font-mono">{s.deviceCount}</Td>
                    <Td className="text-xs">
                      {s.warnings.map((w) => (
                        <div
                          key={w.code + w.message}
                          className={w.code === 'dns-single' ? 'text-muted' : 'text-warn'}
                        >
                          {w.message}
                        </div>
                      ))}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </div>
      )}
    </div>
  );
}
