/**
 * Bandwidth: how busy the internet connection, each cable and each access point get at the busiest
 * time of the evening, and which one runs out first. Demand comes from a profile per device type
 * (editable here), camera streams from the camera plan, and the household's phones and laptops that
 * aren't in the inventory.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Gauge, Globe, RotateCcw, Wifi } from 'lucide-react';
import {
  DEFAULT_DEMAND,
  DEVICE_TYPE_LABELS,
  WARN_PCT,
  round,
  type BandwidthPlan,
  type DemandProfiles,
  type DeviceType,
  type LinkLoad,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { ErrorBox, PageHeader } from '@/components/common/common';
import { cn } from '@/lib/utils';

interface Settings {
  profiles: DemandProfiles;
  apCapacityMbps: number;
  extras: Record<string, number>;
}
type Plan = BandwidthPlan & { settings: Settings };

const KEYS = [['bandwidth']];
const EXTRAS = [
  ['phone', 'Phones'],
  ['laptop', 'Laptops'],
  ['tablet', 'Tablets'],
  ['tv', 'TVs'],
] as const;

const mbps = (n: number | null) =>
  n == null ? '?' : n >= 1000 ? `${round(n / 1000, 2)} Gbps` : `${round(n, 1)} Mbps`;
const typeLabel = (t: string) => DEVICE_TYPE_LABELS[t as DeviceType] ?? t;

/** A bar coloured by how full it is. */
function Meter({ pct, label }: { pct: number | null; label?: string }) {
  const p = pct ?? 0;
  return (
    <div className="flex items-center gap-2" aria-label={label}>
      <div className="h-2 min-w-24 flex-1 rounded bg-panel-2">
        <div
          className={cn('h-2 rounded', p >= 100 ? 'bg-danger' : p >= WARN_PCT ? 'bg-warn' : 'bg-ok')}
          style={{ width: `${Math.min(100, p)}%` }}
        />
      </div>
      <span
        className={cn(
          'w-12 text-right text-xs',
          p >= 100 ? 'text-danger' : p >= WARN_PCT ? 'text-warn' : 'text-muted',
        )}
      >
        {pct == null ? '—' : `${pct}%`}
      </span>
    </div>
  );
}

function WanCard({ wan }: { wan: LinkLoad }) {
  const pct = (v: number, c: number | null) => (c ? Math.round((v / c) * 100) : null);
  return (
    <Card className="space-y-3 p-4" data-testid="bandwidth-wan">
      <div className="flex items-center gap-2 font-semibold">
        <Globe className="size-4 text-muted" /> Internet: {wan.parent.name}
        <span className="text-xs font-normal text-muted">
          {wan.capacityDownMbps
            ? `${mbps(wan.capacityDownMbps)} down / ${mbps(wan.capacityUpMbps)} up`
            : 'speed not recorded'}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <div className="mb-1 text-xs text-muted">Download at the busiest time: {mbps(wan.downMbps)}</div>
          <Meter pct={pct(wan.downMbps, wan.capacityDownMbps)} label="Download" />
        </div>
        <div>
          <div className="mb-1 text-xs text-muted">Upload at the busiest time: {mbps(wan.upMbps)}</div>
          <Meter pct={pct(wan.upMbps, wan.capacityUpMbps)} label="Upload" />
        </div>
      </div>
      {wan.capacityDownMbps == null ? (
        <p className="text-xs text-muted">
          Add the plan's speeds to the ISP in{' '}
          <Link to="/docs/contacts" className="underline">
            Contacts
          </Link>{' '}
          to check it.
        </p>
      ) : null}
    </Card>
  );
}

function SettingsCard({ settings, siteId }: { settings: Settings; siteId: string }) {
  const { can } = useApp();
  const [draft, setDraft] = useState<Settings>(settings);
  useEffect(() => setDraft(settings), [settings]);
  const save = useApiMutation(
    (body: Settings) => api.put(`/bandwidth/settings?siteId=${encodeURIComponent(siteId)}`, body),
    KEYS,
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const n = (v: string) => Math.max(0, Number(v) || 0);
  const setProfile = (type: string, k: 'downMbps' | 'upMbps' | 'activePct', v: string) =>
    setDraft((d) => ({
      ...d,
      profiles: {
        ...d.profiles,
        [type]: { ...d.profiles[type]!, [k]: Math.min(k === 'activePct' ? 100 : 100_000, n(v)) },
      },
    }));
  const editable = can('editor');

  return (
    <Card>
      <CardHeader
        title="Assumptions"
        action={
          editable ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDraft({ ...draft, profiles: DEFAULT_DEMAND })}
                title="Put the device profiles back to the defaults"
              >
                <RotateCcw /> Defaults
              </Button>
              <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>
                Save
              </Button>
            </div>
          ) : null
        }
      />
      <div className="space-y-4 p-4 text-sm">
        {save.error ? <ErrorBox error={save.error} /> : null}
        <div>
          <div className="mb-2 font-medium">Wi-Fi devices not in the inventory</div>
          <div className="flex flex-wrap gap-3">
            {EXTRAS.map(([t, plural]) => (
              <label key={t} className="flex items-center gap-2">
                <span className="w-16 text-muted">{plural}</span>
                <Input
                  type="number"
                  min={0}
                  max={200}
                  className="w-20"
                  aria-label={`${plural} not in the inventory`}
                  disabled={!editable}
                  value={draft.extras[t] ?? 0}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      extras: { ...d.extras, [t]: Math.min(200, n(e.target.value)) },
                    }))
                  }
                />
              </label>
            ))}
            <label className="flex items-center gap-2">
              <span className="text-muted">One AP delivers (Mbps)</span>
              <Input
                type="number"
                min={50}
                className="w-24"
                aria-label="One AP delivers (Mbps)"
                disabled={!editable}
                value={draft.apCapacityMbps}
                onChange={(e) => setDraft((d) => ({ ...d, apCapacityMbps: Math.max(50, n(e.target.value)) }))}
              />
            </label>
          </div>
        </div>
        <Table>
          <thead>
            <tr>
              <Th>Device type</Th>
              <Th>Peak down (Mbps)</Th>
              <Th>Peak up (Mbps)</Th>
              <Th>Busy (% of the evening)</Th>
            </tr>
          </thead>
          <tbody>
            {Object.keys(draft.profiles).map((t) => (
              <tr key={t} data-profile={t}>
                <Td>{typeLabel(t)}</Td>
                {(['downMbps', 'upMbps', 'activePct'] as const).map((k) => (
                  <Td key={k}>
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      className="w-24"
                      aria-label={`${typeLabel(t)} ${k === 'downMbps' ? 'peak down' : k === 'upMbps' ? 'peak up' : 'busy %'}`}
                      disabled={!editable}
                      value={draft.profiles[t]![k]}
                      onChange={(e) => setProfile(t, k, e.target.value)}
                    />
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
        <p className="text-xs text-muted">
          A link's load is each device's peak times how much of the evening it's busy, added up, but never
          less than the single biggest device behind it, so one 4K stream counts in full. Camera streams to
          their recorder are always on.
        </p>
      </div>
    </Card>
  );
}

export default function BandwidthPage() {
  const siteId = useSiteId();
  const q = useQuery({
    queryKey: ['bandwidth', siteId],
    queryFn: () => api.get<Plan>('/bandwidth', { siteId }),
    enabled: !!siteId,
  });
  const p = q.data;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Gauge}
        title="Bandwidth"
        description="How busy the internet connection, each cable and each access point get at the busiest time of the evening, and which one runs out first."
      />
      {q.error ? <ErrorBox error={q.error} /> : null}
      {q.isLoading ? <Spinner /> : null}
      {p ? (
        <>
          {p.wan ? <WanCard wan={p.wan} /> : null}

          {p.warnings.length ? (
            <Card className="space-y-1 p-4 text-sm" data-testid="bandwidth-warnings">
              {p.warnings.map((w, i) => (
                <div
                  key={i}
                  className={cn('flex items-start gap-2', w.level === 'over' ? 'text-danger' : 'text-warn')}
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {w.message}
                </div>
              ))}
            </Card>
          ) : (
            <Card className="p-4 text-sm text-ok">
              No bottlenecks: every link has room to spare at the busiest time.
            </Card>
          )}

          <Card>
            <CardHeader title="Cables" />
            <Table data-testid="bandwidth-links">
              <thead>
                <tr>
                  <Th>From</Th>
                  <Th>To</Th>
                  <Th>Speed</Th>
                  <Th>Busiest time</Th>
                  <Th className="w-64">Use</Th>
                </tr>
              </thead>
              <tbody>
                {p.links.map((l) => (
                  <tr key={l.id} data-link={l.child.name}>
                    <Td>
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: l.parent.deviceId }}
                        className="hover:underline"
                      >
                        {l.parent.name}
                      </Link>
                      <span className="text-xs text-muted"> {l.parent.port}</span>
                    </Td>
                    <Td>
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: l.child.deviceId }}
                        className="hover:underline"
                      >
                        {l.child.name}
                      </Link>
                      <span className="text-xs text-muted">
                        {' '}
                        {l.devicesBehind > 1 ? `+${l.devicesBehind - 1} behind` : ''}
                      </span>
                    </Td>
                    <Td className="text-xs whitespace-nowrap">
                      {mbps(l.capacityDownMbps)}
                      {l.speedKnown ? '' : ' (assumed)'}
                    </Td>
                    <Td className="text-xs whitespace-nowrap">
                      ↓ {mbps(l.downMbps)} · ↑ {mbps(l.upMbps)}
                    </Td>
                    <Td>
                      <Meter pct={l.pct} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>

          {p.aps.length ? (
            <Card>
              <CardHeader title="Access points" />
              <Table data-testid="bandwidth-aps">
                <thead>
                  <tr>
                    <Th>Access point</Th>
                    <Th>Wi-Fi devices</Th>
                    <Th>Busiest time</Th>
                    <Th className="w-64">Airtime</Th>
                  </tr>
                </thead>
                <tbody>
                  {p.aps.map((a) => (
                    <tr key={a.id} data-ap={a.name}>
                      <Td>
                        <span className="flex items-center gap-1">
                          <Wifi className="size-3 text-muted" /> {a.name}
                        </span>
                      </Td>
                      <Td>{a.clients}</Td>
                      <Td className="text-xs whitespace-nowrap">
                        ↓ {mbps(a.downMbps)} · ↑ {mbps(a.upMbps)} of ~{mbps(a.capacityMbps)}
                      </Td>
                      <Td>
                        <Meter pct={a.pct} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <p className="px-4 pb-4 text-xs text-muted">
                Devices without a cable are put on the nearest access point on their floor; those not in the
                inventory are shared out evenly.
              </p>
            </Card>
          ) : null}

          {p.unconnected.length ? (
            <Card className="p-4 text-sm">
              <div className="mb-1 font-medium">Not connected in the plan</div>
              <p className="text-muted">
                {p.unconnected.map((u) => u.name).join(', ')}: add their cable to count them.
              </p>
            </Card>
          ) : null}

          {siteId ? <SettingsCard settings={p.settings} siteId={siteId} /> : null}
        </>
      ) : null}
    </div>
  );
}
