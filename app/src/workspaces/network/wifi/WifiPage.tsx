/**
 * Wi-Fi (§7.4): SSIDs and the VLANs they land on, each AP's radios (channel, width, power), channel
 * conflicts between APs that hear each other with a one-click channel plan, the site's Wi-Fi settings,
 * and the guest QR card. Coverage (the heatmap) lives in the Floor Planner; this page links there.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Pencil, Plus, Printer, QrCode, Radio, Trash2, Wand2, Wifi } from 'lucide-react';
import {
  BAND_WIDTHS,
  CHANNELS,
  REG_DOMAINS,
  SSID_SECURITY,
  SSID_SECURITY_LABELS,
  WIFI_BANDS,
  WIFI_BAND_LABELS,
  displayToMm,
  isDfs,
  lengthUnitLabel,
  mmToDisplay,
  validPrimaries,
  type ApView,
  type RadioInput,
  type SsidSecurity,
  type SsidView,
  type WifiBand,
  type WifiSettings,
  type WifiView,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { WIFI_KEYS, qk, useApiMutation, useChannelPlan, useVlans, useWifi } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, Field, PageHeader, StatusBadge } from '@/components/common/common';
import { CARD_H, CARD_W, guestCardSvg, printCard } from './qrcard';
import { SurveyTab } from './SurveyTab';

export default function WifiPage() {
  const siteId = useSiteId();
  const q = useWifi(siteId);
  const [url, setUrl] = useUrlState();
  const [qr, setQr] = useState(false);
  const tab = (url.tab as string | undefined) ?? 'networks';
  return (
    <div>
      <PageHeader
        title="Wi-Fi"
        icon={Wifi}
        description="Which networks go out on which APs and VLANs, each radio's channel and power, and APs that talk over each other. Coverage is on the Floor Planner's heatmap."
        actions={
          <>
            <Button variant="secondary" asChild>
              <Link to="/build/floor-planner" search={{ heatmap: '5' }}>
                <Radio /> Coverage heatmap
              </Link>
            </Button>
            <Button variant="secondary" onClick={() => setQr(true)} disabled={!q.data?.ssids.length}>
              <QrCode /> Guest QR card
            </Button>
          </>
        }
      />
      <ErrorBox error={q.error} />
      {!q.data ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <Conflicts v={q.data} onPlan={() => setUrl({ tab: 'aps', plan: '5' })} />
          <Tabs value={tab} onValueChange={(t) => setUrl({ tab: t === 'networks' ? undefined : t })}>
            <TabsList className="mb-3">
              <TabsTrigger value="networks">Networks {q.data.ssids.length}</TabsTrigger>
              <TabsTrigger value="aps">Access points {q.data.aps.length}</TabsTrigger>
              <TabsTrigger value="survey">Survey {q.data.readings.length}</TabsTrigger>
              <TabsTrigger value="settings">Settings</TabsTrigger>
            </TabsList>
            <TabsContent value="networks">
              <Networks v={q.data} />
            </TabsContent>
            <TabsContent value="aps">
              <AccessPoints v={q.data} />
            </TabsContent>
            <TabsContent value="survey">
              <SurveyTab v={q.data} />
            </TabsContent>
            <TabsContent value="settings">
              <SettingsCard s={q.data.settings} />
            </TabsContent>
          </Tabs>
        </div>
      )}
      {qr && q.data ? <QrDialog ssids={q.data.ssids} onClose={() => setQr(false)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- conflicts

function Conflicts({ v, onPlan }: { v: WifiView; onPlan: () => void }) {
  const { can } = useApp();
  const name = (id: string) => v.aps.find((a) => a.id === id)?.name ?? '?';
  const missing = v.ssids.filter((x) => x.vlanMissingOn.length);
  if (!v.conflicts.length && !missing.length) return null;
  return (
    <Card className="border-warn/50" data-testid="wifi-conflicts">
      <CardHeader
        title={
          <span className="flex items-center gap-2 text-warn">
            <AlertTriangle className="size-4" /> Needs attention
          </span>
        }
        action={
          can('editor') && v.conflicts.length ? (
            <Button size="sm" variant="secondary" onClick={onPlan}>
              <Wand2 /> Plan channels
            </Button>
          ) : null
        }
      />
      <ul className="space-y-1 px-4 pb-3 text-sm">
        {v.conflicts.map((c) => (
          <li key={`${c.a}-${c.b}-${c.band}`}>
            <b>{name(c.a)}</b> and <b>{name(c.b)}</b>{' '}
            {c.kind === 'co' ? 'share a channel' : `overlap by ${c.overlapMhz} MHz`} on{' '}
            {WIFI_BAND_LABELS[c.band]}{' '}
            <span className="text-muted">(they hear each other at {c.dbm} dBm)</span>
          </li>
        ))}
        {missing.map((x) => (
          <li key={x.id}>
            <b>{x.name}</b> is on {x.vlanMissingOn.map(name).join(', ')}, but{' '}
            {x.vlanMissingOn.length === 1 ? 'its uplink doesn’t' : 'their uplinks don’t'} carry VLAN{' '}
            {x.vlan?.vid}{' '}
            <Link to="/network/vlans" search={{ tab: 'ports' }} className="text-accent">
              Fix on Ports
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------- networks (SSIDs)

function Networks({ v }: { v: WifiView }) {
  const { can } = useApp();
  const [editing, setEditing] = useState<SsidView | 'new' | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/ssids/${id}`), WIFI_KEYS);
  const apName = (id: string) => v.aps.find((a) => a.id === id)?.name ?? '?';
  return (
    <Card>
      <CardHeader
        title="Networks"
        action={
          can('editor') ? (
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus /> Add SSID
            </Button>
          ) : null
        }
      />
      {!v.ssids.length ? (
        <div className="p-4">
          <EmptyState title="No SSIDs yet" icon={Wifi}>
            Add the networks your APs broadcast and the VLAN each one lands on.
          </EmptyState>
        </div>
      ) : (
        <Table data-testid="ssid-table">
          <thead>
            <tr>
              <Th>SSID</Th>
              <Th>VLAN</Th>
              <Th>Bands</Th>
              <Th>Security</Th>
              <Th>APs</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {v.ssids.map((x) => (
              <tr key={x.id} data-ssid={x.name}>
                <Td>
                  <div className="font-medium">{x.name}</div>
                  <div className="flex gap-1">
                    {x.clientIsolation ? <Badge tone="info">client isolation</Badge> : null}
                    {x.hidden ? <Badge>hidden</Badge> : null}
                  </div>
                </Td>
                <Td>{x.vlan ? `${x.vlan.vid} ${x.vlan.name}` : <Badge tone="warn">no VLAN</Badge>}</Td>
                <Td>{x.bands.map((b) => WIFI_BAND_LABELS[b]).join(', ')}</Td>
                <Td>
                  <Badge
                    tone={x.security === 'open' ? 'danger' : x.security.startsWith('wpa3') ? 'ok' : 'neutral'}
                  >
                    {SSID_SECURITY_LABELS[x.security]}
                  </Badge>
                </Td>
                <Td className="text-xs">
                  {x.apIds.map((id) => (
                    <span key={id} className={x.vlanMissingOn.includes(id) ? 'text-warn' : undefined}>
                      {apName(id)}
                      {x.vlanMissingOn.includes(id) ? ' (VLAN missing)' : ''}
                      <br />
                    </span>
                  ))}
                </Td>
                <Td className="text-right whitespace-nowrap">
                  {can('editor') ? (
                    <>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Edit ${x.name}`}
                        onClick={() => setEditing(x)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete ${x.name}`}
                        onClick={() => confirm(`Delete the SSID ${x.name}?`) && remove.mutate(x.id)}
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
      )}
      <ErrorBox error={remove.error} />
      {editing ? (
        <SsidDialog v={v} ssid={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </Card>
  );
}

function SsidDialog({ v, ssid, onClose }: { v: WifiView; ssid: SsidView | null; onClose: () => void }) {
  const siteId = useSiteId();
  const vlans = useVlans(siteId);
  const [name, setName] = useState(ssid?.name ?? '');
  const [security, setSecurity] = useState<SsidSecurity>(ssid?.security ?? 'wpa3');
  const [vlanId, setVlanId] = useState(ssid?.vlanId ?? '');
  const [bands, setBands] = useState<WifiBand[]>(ssid?.bands ?? ['2.4', '5']);
  const [isolation, setIsolation] = useState(ssid?.clientIsolation ?? false);
  const [hidden, setHidden] = useState(ssid?.hidden ?? false);
  const [apIds, setApIds] = useState<string[]>(ssid?.apIds ?? v.aps.map((a) => a.id));
  const save = useApiMutation(() => {
    const body = { name, security, vlanId: vlanId || null, bands, clientIsolation: isolation, hidden, apIds };
    return ssid ? api.patch(`/ssids/${ssid.id}`, body) : api.post('/ssids', { siteId, ...body });
  }, WIFI_KEYS);
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={ssid ? `Edit ${ssid.name}` : 'Add SSID'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || !bands.length || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name (SSID)" htmlFor="ssid-name">
            <Input id="ssid-name" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Security" htmlFor="ssid-security">
            <Select
              id="ssid-security"
              value={security}
              onChange={(e) => setSecurity(e.target.value as SsidSecurity)}
            >
              {SSID_SECURITY.map((s) => (
                <option key={s} value={s}>
                  {SSID_SECURITY_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="VLAN" htmlFor="ssid-vlan">
            <Select id="ssid-vlan" value={vlanId} onChange={(e) => setVlanId(e.target.value)}>
              <option value="">— none (default network) —</option>
              {(vlans.data ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.vid} {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Bands">
            <div className="flex gap-3 pt-1 text-sm">
              {WIFI_BANDS.map((b) => (
                <label key={b} className="flex items-center gap-1.5">
                  <Checkbox checked={bands.includes(b)} onChange={() => setBands(toggle(bands, b))} />
                  {WIFI_BAND_LABELS[b]}
                </label>
              ))}
            </div>
          </Field>
        </div>
        <div className="mt-3 flex gap-4 text-sm">
          <label className="flex items-center gap-1.5">
            <Checkbox checked={isolation} onChange={(e) => setIsolation(e.target.checked)} />
            Client isolation (guests can't see each other)
          </label>
          <label className="flex items-center gap-1.5">
            <Checkbox checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
            Hidden
          </label>
        </div>
        <Field label="Broadcast from" className="mt-3">
          <div className="grid grid-cols-2 gap-1 text-sm">
            {v.aps.map((a) => (
              <label key={a.id} className="flex items-center gap-1.5">
                <Checkbox checked={apIds.includes(a.id)} onChange={() => setApIds(toggle(apIds, a.id))} />
                {a.name}
              </label>
            ))}
          </div>
        </Field>
        <p className="mt-3 text-xs text-muted">
          The passphrase isn't stored here. Keep it in your password manager; the guest QR card asks for it
          when you print.
        </p>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- access points and radios

function AccessPoints({ v }: { v: WifiView }) {
  const { can } = useApp();
  const [url, setUrl] = useUrlState();
  // The router parses `?plan=5` as a number, so compare as strings.
  const plan = WIFI_BANDS.find((b) => b === String(url.plan ?? ''));
  if (!v.aps.length)
    return (
      <EmptyState title="No access points" icon={Radio}>
        Add an access point in Inventory → Devices.
      </EmptyState>
    );
  return (
    <div className="space-y-3">
      {can('editor') ? (
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => setUrl({ plan: '5' })}>
            <Wand2 /> Plan channels
          </Button>
        </div>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2" data-testid="ap-radios">
        {v.aps.map((a) => (
          <ApCard key={a.id} ap={a} settings={v.settings} />
        ))}
      </div>
      {plan ? <PlanDialog band={plan} v={v} onClose={() => setUrl({ plan: undefined })} /> : null}
    </div>
  );
}

const toInput = (r: ApView['radios'][number]): RadioInput => ({
  band: r.band,
  enabled: r.enabled,
  channel: r.channel,
  widthMhz: r.widthMhz as RadioInput['widthMhz'],
  txPowerDbm: r.txPowerDbm,
});

function ApCard({ ap, settings }: { ap: ApView; settings: WifiSettings }) {
  const { can } = useApp();
  const [radios, setRadios] = useState<RadioInput[]>(() => ap.radios.map(toInput));
  const key = JSON.stringify(ap.radios);
  useEffect(() => setRadios(ap.radios.map(toInput)), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(radios) !== JSON.stringify(ap.radios.map(toInput));
  const save = useApiMutation(() => api.put(`/wifi/aps/${ap.id}/radios`, { radios }), WIFI_KEYS);
  const set = (band: WifiBand, patch: Partial<RadioInput>) =>
    setRadios((rs) => rs.map((r) => (r.band === band ? { ...r, ...patch } : r)));
  return (
    <Card data-ap={ap.name}>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Link to="/inventory/devices/$deviceId" params={{ deviceId: ap.id }} className="hover:underline">
              {ap.name}
            </Link>
            <StatusBadge status={ap.status} />
          </span>
        }
        action={
          can('editor') && dirty ? (
            <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(undefined)}>
              Save radios
            </Button>
          ) : null
        }
      />
      <div className="px-4 pb-1 text-xs text-muted">
        {ap.model ?? 'Unknown model'} · {ap.roomName ?? 'no room'}
        {ap.floorId ? '' : ' · not on the floor plan, so no coverage or conflict checks'}
      </div>
      <Table>
        <thead>
          <tr>
            <Th>Band</Th>
            <Th>On</Th>
            <Th>Channel</Th>
            <Th>Width</Th>
            <Th>Power (dBm)</Th>
          </tr>
        </thead>
        <tbody>
          {radios.map((r) => {
            const primaries = new Set(validPrimaries(r.band, r.widthMhz, settings.regDomain, true));
            const channels = CHANNELS[settings.regDomain][r.band].filter(
              (c) => primaries.has(c) && (settings.allowDfs || !isDfs(r.band, c) || c === r.channel),
            );
            return (
              <tr key={r.band} data-band={r.band}>
                <Td>{WIFI_BAND_LABELS[r.band]}</Td>
                <Td>
                  <Checkbox
                    aria-label={`${ap.name} ${r.band} GHz on`}
                    checked={r.enabled}
                    disabled={!can('editor')}
                    onChange={(e) => set(r.band, { enabled: e.target.checked })}
                  />
                </Td>
                <Td>
                  <Select
                    className="h-7 w-28"
                    aria-label={`${ap.name} ${r.band} GHz channel`}
                    disabled={!can('editor')}
                    value={r.channel ?? ''}
                    onChange={(e) => set(r.band, { channel: e.target.value ? Number(e.target.value) : null })}
                  >
                    <option value="">Auto</option>
                    {r.channel != null && !channels.includes(r.channel) ? (
                      <option value={r.channel}>{r.channel} (not valid)</option>
                    ) : null}
                    {channels.map((c) => (
                      <option key={c} value={c}>
                        {c}
                        {isDfs(r.band, c) ? ' (DFS)' : ''}
                      </option>
                    ))}
                  </Select>
                </Td>
                <Td>
                  <Select
                    className="h-7 w-24"
                    aria-label={`${ap.name} ${r.band} GHz width`}
                    disabled={!can('editor')}
                    value={r.widthMhz}
                    onChange={(e) =>
                      set(r.band, { widthMhz: Number(e.target.value) as RadioInput['widthMhz'] })
                    }
                  >
                    {BAND_WIDTHS[r.band].map((w) => (
                      <option key={w} value={w}>
                        {w} MHz
                      </option>
                    ))}
                  </Select>
                </Td>
                <Td>
                  <Input
                    className="h-7 w-20"
                    inputMode="numeric"
                    aria-label={`${ap.name} ${r.band} GHz power`}
                    disabled={!can('editor')}
                    placeholder="default"
                    value={r.txPowerDbm ?? ''}
                    onChange={(e) =>
                      set(r.band, { txPowerDbm: e.target.value.trim() ? Number(e.target.value) : null })
                    }
                  />
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <ErrorBox error={save.error} />
    </Card>
  );
}

function PlanDialog({ band, v, onClose }: { band: WifiBand; v: WifiView; onClose: () => void }) {
  const siteId = useSiteId();
  const [, setUrl] = useUrlState();
  const plan = useChannelPlan(siteId, band, true);
  const apply = useApiMutation(
    () =>
      api.post('/wifi/channel-plan/apply', {
        changes: (plan.data ?? []).map((c) => ({
          deviceId: c.deviceId,
          band: c.band,
          channel: c.to,
          widthMhz: c.widthMhz,
        })),
      }),
    WIFI_KEYS,
  );
  const placed = v.aps.filter((a) => a.floorId && a.radios.some((r) => r.band === band && r.enabled));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Plan channels"
        description="Keeps APs that hear each other on separate channels. Uses the floor plan to work out who hears whom; APs not on the plan are left alone."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              disabled={!plan.data?.length || apply.isPending}
              onClick={() => apply.mutate(undefined, { onSuccess: onClose })}
            >
              Apply {plan.data?.length ?? 0} change{plan.data?.length === 1 ? '' : 's'}
            </Button>
          </>
        }
      >
        <Tabs value={band} onValueChange={(b) => setUrl({ plan: b })}>
          <TabsList className="mb-3">
            {WIFI_BANDS.map((b) => (
              <TabsTrigger key={b} value={b}>
                {WIFI_BAND_LABELS[b]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <ErrorBox error={plan.error ?? apply.error} />
        {!plan.data ? (
          <Spinner />
        ) : !placed.length ? (
          <p className="text-sm text-muted">No AP on the floor plan uses this band.</p>
        ) : !plan.data.length ? (
          <p className="text-sm" data-testid="channel-plan">
            The current channels are already the best plan for {WIFI_BAND_LABELS[band]}.
          </p>
        ) : (
          <Table data-testid="channel-plan">
            <thead>
              <tr>
                <Th>AP</Th>
                <Th>Now</Th>
                <Th>Suggested</Th>
              </tr>
            </thead>
            <tbody>
              {plan.data.map((c) => (
                <tr key={c.deviceId} data-ap={c.apName}>
                  <Td>{c.apName}</Td>
                  <Td>
                    {c.from ?? 'Auto'} · {c.fromWidth} MHz
                  </Td>
                  <Td className="font-medium">
                    {c.to} · {c.widthMhz} MHz
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {band === '5' && !v.settings.allowDfs ? (
          <p className="mt-3 text-xs text-muted">
            DFS channels (52–144) are off in Settings. Allowing them gives 5 GHz more room for wide channels,
            but an AP must leave them when it detects radar.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- settings

function SettingsCard({ s }: { s: WifiSettings }) {
  const { can, units } = useApp();
  const [f, setF] = useState(s);
  const [height, setHeight] = useState(String(Math.round(mmToDisplay(s.clientHeightMm, units, 'short'))));
  useEffect(() => setF(s), [s]);
  const save = useApiMutation(
    () =>
      api.put('/settings/wifi', {
        ...f,
        clientHeightMm: Math.round(displayToMm(Number(height) || 0, units, 'short')),
      }),
    [...WIFI_KEYS, qk.wifiSettings],
  );
  const owner = can('owner');
  return (
    <Card className="max-w-2xl">
      <CardHeader title="Settings" />
      <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2">
        <Field label="Country rules" htmlFor="wifi-reg" hint="Which channels are allowed.">
          <Select
            id="wifi-reg"
            disabled={!owner}
            value={f.regDomain}
            onChange={(e) => setF({ ...f, regDomain: e.target.value as WifiSettings['regDomain'] })}
          >
            {REG_DOMAINS.map((r) => (
              <option key={r} value={r}>
                {r === 'us' ? 'United States (FCC)' : 'Europe (ETSI)'}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="DFS channels" hint="5 GHz 52–144: more room, but the AP must move off them for radar.">
          <label className="flex items-center gap-2 pt-1 text-sm">
            <Checkbox
              disabled={!owner}
              checked={f.allowDfs}
              onChange={(e) => setF({ ...f, allowDfs: e.target.checked })}
            />
            Use them in channel planning
          </label>
        </Field>
        <Field label="Good signal (dBm)" htmlFor="wifi-target" hint="Calls and video need about −67 dBm.">
          <Input
            id="wifi-target"
            type="number"
            disabled={!owner}
            value={f.targetDbm}
            onChange={(e) => setF({ ...f, targetDbm: Number(e.target.value) })}
          />
        </Field>
        <Field
          label="APs hear each other at (dBm)"
          htmlFor="wifi-hear"
          hint="Above this, two APs on one channel take turns (−82 dBm is the usual threshold)."
        >
          <Input
            id="wifi-hear"
            type="number"
            disabled={!owner}
            value={f.hearDbm}
            onChange={(e) => setF({ ...f, hearDbm: Number(e.target.value) })}
          />
        </Field>
        <Field label={`Device height (${lengthUnitLabel(units, 'short')})`} htmlFor="wifi-height">
          <Input
            id="wifi-height"
            inputMode="decimal"
            disabled={!owner}
            value={height}
            onChange={(e) => setHeight(e.target.value)}
          />
        </Field>
      </div>
      {owner ? (
        <div className="flex justify-end gap-2 px-4 pb-4">
          <Button disabled={save.isPending} onClick={() => save.mutate(undefined)}>
            Save settings
          </Button>
        </div>
      ) : (
        <p className="px-4 pb-4 text-xs text-muted">Only the owner can change these.</p>
      )}
      <ErrorBox error={save.error} />
    </Card>
  );
}

// ---------------------------------------------------------------- guest QR card

function QrDialog({ ssids, onClose }: { ssids: SsidView[]; onClose: () => void }) {
  const joinable = ssids.filter((x) => !x.security.endsWith('enterprise'));
  const guest = joinable.find((x) => x.clientIsolation) ?? joinable[0];
  const [ssidId, setSsidId] = useState(guest?.id ?? '');
  // Kept in component state only: never sent anywhere, gone when the dialog closes.
  const [passphrase, setPassphrase] = useState('');
  const [show, setShow] = useState(true);
  const [title, setTitle] = useState('Wi-Fi for guests');
  const [svg, setSvg] = useState<string | null>(null);
  const ssid = joinable.find((x) => x.id === ssidId);
  const needsPass = !!ssid && ssid.security !== 'open' && ssid.security !== 'owe';
  const input = useMemo(
    () =>
      ssid
        ? {
            ssid: ssid.name,
            security: ssid.security,
            hidden: ssid.hidden,
            passphrase,
            showPassphrase: show,
            title,
          }
        : null,
    [ssid, passphrase, show, title],
  );
  useEffect(() => {
    let live = true;
    if (!input) return setSvg(null);
    void guestCardSvg(input).then((s) => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [input]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Guest Wi-Fi QR card"
        description="Made in your browser. The password is used for this card only: it isn't saved or sent to the server."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button disabled={!svg || (needsPass && !passphrase)} onClick={() => svg && printCard(svg)}>
              <Printer /> Print
            </Button>
          </>
        }
      >
        {!joinable.length ? (
          <p className="text-sm text-muted">Enterprise networks can't be joined from a QR code.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <div className="space-y-3">
              <Field label="Network" htmlFor="qr-ssid">
                <Select id="qr-ssid" value={ssidId} onChange={(e) => setSsidId(e.target.value)}>
                  {joinable.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {needsPass ? (
                <Field label="Password" htmlFor="qr-pass">
                  <Input
                    id="qr-pass"
                    type="password"
                    autoComplete="off"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                </Field>
              ) : null}
              <Field label="Heading" htmlFor="qr-title">
                <Input
                  id="qr-title"
                  value={title}
                  maxLength={40}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
              {needsPass ? (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={show} onChange={(e) => setShow(e.target.checked)} />
                  Print the password on the card too
                </label>
              ) : null}
            </div>
            <div
              data-testid="qr-card"
              className="rounded-md bg-white p-1"
              style={{ width: `${CARD_W * 3.2}px`, height: `${CARD_H * 3.2}px` }}
              // The SVG is generated locally from escaped text and the qrcode library's own markup.
              dangerouslySetInnerHTML={
                svg
                  ? {
                      __html: svg.replace(/width="[\d.]+mm" height="[\d.]+mm"/, 'width="100%" height="100%"'),
                    }
                  : undefined
              }
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
