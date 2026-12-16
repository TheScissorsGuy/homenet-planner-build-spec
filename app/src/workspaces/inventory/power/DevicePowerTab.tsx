/**
 * Device → Power tab: where the device is plugged in, whether a UPS keeps it running, what it
 * draws and costs, and (for a UPS or PDU) its own outlets. Reads the site's power summary so the
 * numbers match the Power & UPS page.
 */
import { Link } from '@tanstack/react-router';
import { formatMoney, type DeviceDetail, type OutletView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { OPS_KEYS, useApiMutation, usePower } from '@/lib/queries';
import { Checkbox, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, KeyValue } from '@/components/common/common';

export function DevicePowerTab({ detail }: { detail: DeviceDetail }) {
  const d = detail.device;
  const { can } = useApp();
  const q = usePower(d.siteId);
  const setCritical = useApiMutation(
    (critical: boolean) => api.patch(`/devices/${d.id}`, { critical }),
    OPS_KEYS,
  );
  const plug = useApiMutation(async ({ from, to }: { from: string | null; to: string | null }) => {
    if (from) await api.patch(`/outlets/${from}`, { deviceId: null });
    if (to) await api.patch(`/outlets/${to}`, { deviceId: d.id });
  }, OPS_KEYS);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const p = q.data;
  const row = p.devices.find((x) => x.id === d.id);
  const ups = p.upses.find((u) => u.deviceId === d.id);
  const pdu = p.pdus.find((x) => x.deviceId === d.id);
  const protector = row?.protectedBy ? p.devices.find((x) => x.id === row.protectedBy)?.name : null;
  const allOutlets: OutletView[] = [
    ...p.upses.flatMap((u) => u.outlets),
    ...p.pdus.flatMap((x) => x.outlets),
    ...p.wallOutlets,
  ].filter((o) => o.sourceId !== d.id);
  const money = (c: number) => formatMoney(c, p.currency);

  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="device-power">
      <Card>
        <CardHeader title="Supply" />
        <div className="space-y-3 p-4 text-sm">
          <KeyValue
            items={[
              [
                'Plugged into',
                row?.poeFed ? (
                  'PoE from its switch port'
                ) : can('editor') ? (
                  <Select
                    key="outlet"
                    className="h-8 w-64"
                    aria-label="Outlet"
                    value={row?.outletId ?? ''}
                    onChange={(e) => plug.mutate({ from: row?.outletId ?? null, to: e.target.value || null })}
                  >
                    <option value="">— not recorded —</option>
                    {allOutlets.map((o) => (
                      <option key={o.id} value={o.id} disabled={!!o.deviceId && o.deviceId !== d.id}>
                        {o.label}
                        {o.sourceType === 'ups' && !o.battery ? ' (surge only)' : ''}
                        {o.deviceName && o.deviceId !== d.id ? ` — ${o.deviceName}` : ''}
                      </option>
                    ))}
                  </Select>
                ) : (
                  (row?.outletLabel ?? '—')
                ),
              ],
              [
                'Battery backup',
                protector ? (
                  <Badge key="ups" tone="ok">
                    {protector}
                  </Badge>
                ) : (
                  <Badge key="ups" tone={p.unprotected.includes(d.id) ? 'warn' : 'neutral'}>
                    none
                  </Badge>
                ),
              ],
              [
                'Critical',
                <label key="crit" className="flex items-center gap-2">
                  <Checkbox
                    checked={d.critical}
                    disabled={!can('editor')}
                    onChange={(e) => setCritical.mutate(e.target.checked)}
                    aria-label="Critical"
                  />
                  <span className="text-muted">must stay up in a power cut</span>
                </label>,
              ],
            ]}
          />
          <ErrorBox error={plug.error ?? setCritical.error} />
        </div>
      </Card>
      <Card>
        <CardHeader title="Draw and cost" />
        <div className="p-4 text-sm">
          {row ? (
            <KeyValue
              items={[
                ['Typical / max', `${row.idleW} W / ${row.maxW} W`],
                ['Energy', `${row.monthlyKwh} kWh a month`],
                ['Cost', `${money(row.monthlyCents)} a month · ${money(row.monthlyCents * 12)} a year`],
              ]}
            />
          ) : (
            <p className="text-muted">Retired devices don't draw power.</p>
          )}
        </div>
      </Card>
      {ups || pdu ? (
        <Card className="lg:col-span-2">
          <CardHeader
            title={ups ? 'UPS load and outlets' : 'PDU outlets'}
            action={
              <Link to="/inventory/power" className="text-xs text-accent">
                Power & UPS
              </Link>
            }
          />
          <div className="space-y-2 p-4 text-sm">
            {ups ? (
              <p>
                {ups.report.loadIdleW} W on battery
                {ups.capacity.watts ? ` (${ups.report.loadPct}% of ${ups.capacity.watts} W)` : ''} · about{' '}
                {ups.report.runtimeIdleMin ?? '?'} min runtime
              </p>
            ) : null}
            <ul className="grid gap-1 sm:grid-cols-2">
              {(ups?.outlets ?? pdu?.outlets ?? []).map((o) => (
                <li key={o.id} className="flex gap-2">
                  <span className="font-mono text-xs">{o.label}</span>
                  <span className="text-muted">{o.deviceName ?? 'empty'}</span>
                  {o.sourceType === 'ups' && !o.battery ? <Badge>surge</Badge> : null}
                </li>
              ))}
            </ul>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
