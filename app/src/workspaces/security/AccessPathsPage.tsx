/**
 * "Who can reach X?" (§9): pick a device (and optionally a port) and see every source that can
 * get to it — the internet through recorded exposures, each VLAN through the policy matrix, and
 * single devices through exceptions — with the hops and the rule that allows it. Answers come
 * from the same effective-access model as the device Access tab, so the two always agree.
 */
import { Link } from '@tanstack/react-router';
import { Route as RouteIcon } from 'lucide-react';
import type { AccessPathSource } from '@homenet/shared';
import { useSiteId } from '@/lib/app-state';
import { useAccessPaths, useDevices } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, Mono, PageHeader } from '@/components/common/common';
import { ActionBadge, RefLink } from '@/workspaces/network/common';

const REACH: Record<AccessPathSource['reaches'], { tone: 'danger' | 'warn' | 'neutral'; text: string }> = {
  yes: { tone: 'danger', text: 'Can reach' },
  some: { tone: 'warn', text: 'Some ports' },
  no: { tone: 'neutral', text: 'Blocked' },
};

export default function AccessPathsPage() {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [url, setUrl] = useUrlState();
  const deviceId = url.device ? String(url.device) : undefined;
  const port = url.port ? Number(url.port) : undefined;
  const protocol = url.protocol === 'udp' ? 'udp' : 'tcp';
  const q = useAccessPaths(deviceId, port, protocol);
  const v = q.data;
  const showBlocked = url.blocked === '1' || url.blocked === 1;
  const sources = (v?.sources ?? []).filter((s) => showBlocked || s.reaches !== 'no');
  const blocked = (v?.sources ?? []).length - (v?.sources ?? []).filter((s) => s.reaches !== 'no').length;
  return (
    <div>
      <PageHeader
        title="Access Paths"
        icon={RouteIcon}
        description="Who can reach a device: the internet, each VLAN and single devices, with the path and the rule that lets them through."
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="Device" htmlFor="ap-device">
          <Select
            id="ap-device"
            className="w-64"
            value={deviceId ?? ''}
            onChange={(e) => setUrl({ device: e.target.value || undefined })}
          >
            <option value="">Choose a device…</option>
            {(devices.data ?? [])
              .filter((d) => d.status !== 'retired')
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Port (optional)" htmlFor="ap-port">
          <Input
            id="ap-port"
            className="w-28"
            inputMode="numeric"
            placeholder="any"
            value={port ?? ''}
            onChange={(e) => setUrl({ port: e.target.value.replace(/\D/g, '').slice(0, 5) || undefined })}
          />
        </Field>
        <Field label="Protocol" htmlFor="ap-proto">
          <Select
            id="ap-proto"
            className="w-24"
            value={protocol}
            onChange={(e) => setUrl({ protocol: e.target.value === 'udp' ? 'udp' : undefined })}
          >
            <option value="tcp">TCP</option>
            <option value="udp">UDP</option>
          </Select>
        </Field>
      </div>
      <ErrorBox error={q.error} />
      {!deviceId ? (
        <EmptyState title="Pick a device" icon={RouteIcon}>
          Choose what you want to protect, then see everything that can get to it.
        </EmptyState>
      ) : !v ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <Card>
            <CardHeader
              title={
                <Link
                  to="/inventory/devices/$deviceId"
                  params={{ deviceId: v.target.id }}
                  className="hover:text-accent"
                >
                  {v.target.name}
                </Link>
              }
              action={
                <span className="text-xs text-muted">
                  {v.target.vlans.map((x) => `VLAN ${x.vid} ${x.name}`).join(', ') || 'No VLAN'}
                </span>
              }
            />
            <div className="space-y-2 p-4 text-sm" data-testid="access-summary">
              <p>
                {v.summary.internet ? (
                  <Badge tone="danger">Reachable from the internet</Badge>
                ) : (
                  <Badge tone="ok">Not reachable from the internet</Badge>
                )}{' '}
                {v.summary.vlans} VLAN{v.summary.vlans === 1 ? '' : 's'} and {v.summary.devices} other device
                {v.summary.devices === 1 ? '' : 's'} can reach it
                {v.query ? ` on ${v.query.port}/${v.query.protocol}` : ''}.
              </p>
              {v.target.services.length ? (
                <p className="text-xs text-muted">
                  Services:{' '}
                  {v.target.services.map((s, i) => (
                    <span key={s.id}>
                      {i ? ', ' : ''}
                      {s.name}
                      {s.ports.length ? ` (${s.ports.join(', ')})` : ''}
                    </span>
                  ))}
                </p>
              ) : null}
              {v.notes.map((n) => (
                <p key={n} className="text-xs text-muted">
                  {n}
                </p>
              ))}
            </div>
          </Card>
          <div className="flex items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={showBlocked}
                onChange={(e) => setUrl({ blocked: e.target.checked ? '1' : undefined })}
              />
              Show blocked sources ({blocked})
            </label>
          </div>
          {!sources.length ? (
            <EmptyState title="Nothing else can reach it" icon={RouteIcon} />
          ) : (
            <Card className="overflow-x-auto">
              <Table data-testid="access-paths">
                <thead>
                  <tr>
                    <Th>From</Th>
                    <Th>Result</Th>
                    <Th>Ports</Th>
                    <Th>Path</Th>
                    <Th>Allowed by</Th>
                  </tr>
                </thead>
                <tbody>
                  {sources.map((s, i) => (
                    <tr key={`${s.kind}-${s.id ?? i}`} data-source={s.label}>
                      <Td>
                        <div className="font-medium">{s.label}</div>
                        {s.devices.length ? (
                          <div
                            className="max-w-64 truncate text-xs text-muted"
                            title={s.devices.map((d) => d.name).join(', ')}
                          >
                            {s.devices.map((d) => d.name).join(', ')}
                          </div>
                        ) : null}
                      </Td>
                      <Td className="whitespace-nowrap">
                        <Badge tone={REACH[s.reaches].tone}>{REACH[s.reaches].text}</Badge>{' '}
                        {s.kind !== 'internet' ? <ActionBadge action={s.action} /> : null}
                      </Td>
                      <Td>
                        <Mono className="text-xs">{s.ports.length ? s.ports.join(', ') : 'any'}</Mono>
                      </Td>
                      <Td className="text-xs text-muted">{s.hops.join(' → ')}</Td>
                      <Td className="text-xs">
                        <RefLink url={s.rule.href}>{s.rule.label}</RefLink>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
