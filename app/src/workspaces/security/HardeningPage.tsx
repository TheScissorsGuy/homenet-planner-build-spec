/**
 * Hardening (§9): a score per device and per VLAN with the reasons behind it, each device's
 * checklist, the MAC allowlist (paste a DHCP lease or ARP table; unknown MACs raise an alert
 * while allowlist mode is on) and the security settings.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, ShieldCheck, Trash2, Undo2, UserPlus } from 'lucide-react';
import { DEVICE_TYPES, parseSightingsText, type DeviceType, type MacSightingView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import {
  SECURITY_KEYS,
  useApiMutation,
  useDeviceSecurity,
  useMacs,
  useSecuritySettings,
  useSecuritySummary,
} from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DeviceIcon,
  EmptyState,
  ErrorBox,
  Field,
  Mono,
  PageHeader,
  typeLabel,
} from '@/components/common/common';
import { cn } from '@/lib/utils';
import { Checklist } from './Checklist';
import { GradeBadge, ScoreReasons } from './common';

export default function HardeningPage() {
  const [url, setUrl] = useUrlState();
  const tab = String(url.tab ?? 'devices');
  const siteId = useSiteId();
  const summary = useSecuritySummary(siteId);
  return (
    <div>
      <PageHeader
        title="Hardening"
        icon={ShieldCheck}
        description="Checklists per device, scores per device and VLAN with the reasons, and the MAC allowlist."
        actions={
          summary.data?.site ? (
            <span className="flex items-center gap-2 text-sm text-muted" data-testid="site-score">
              Site score <GradeBadge score={summary.data.site} className="text-sm" />
            </span>
          ) : null
        }
      />
      <ErrorBox error={summary.error} />
      <Tabs
        value={tab}
        onValueChange={(v) => setUrl({ tab: v === 'devices' ? undefined : v, device: undefined })}
      >
        <TabsList className="mb-4">
          <TabsTrigger value="devices">Devices</TabsTrigger>
          <TabsTrigger value="vlans">VLANs</TabsTrigger>
          <TabsTrigger value="macs">MAC allowlist</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="devices">
          <DevicesTab />
        </TabsContent>
        <TabsContent value="vlans">
          <VlansTab />
        </TabsContent>
        <TabsContent value="macs">
          <MacsTab />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function DevicesTab() {
  const siteId = useSiteId();
  const summary = useSecuritySummary(siteId);
  const [url, setUrl] = useUrlState();
  const devices = summary.data?.devices ?? [];
  const selected = url.device ? String(url.device) : devices[0]?.deviceId;
  const sec = useDeviceSecurity(selected);
  if (!summary.data) return <Spinner />;
  if (!devices.length) return <EmptyState title="No devices to check" icon={ShieldCheck} />;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_1fr]">
      <Card className="max-h-[70vh] overflow-y-auto">
        <ul data-testid="device-scores">
          {devices.map((d) => (
            <li key={d.deviceId}>
              <button
                type="button"
                onClick={() => setUrl({ device: d.deviceId })}
                className={cn(
                  'flex w-full items-center gap-2 border-b border-border/60 px-3 py-2 text-left text-sm hover:bg-panel-2',
                  d.deviceId === selected && 'bg-panel-2',
                )}
                aria-current={d.deviceId === selected}
                data-device={d.name}
              >
                <DeviceIcon type={d.type} className="size-4 shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{d.name}</span>
                {d.fail ? <Badge tone="danger">{d.fail} not done</Badge> : null}
                {d.todo ? <Badge>{d.todo} to check</Badge> : null}
                <GradeBadge score={d.score} />
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <div className="space-y-4">
        <ErrorBox error={sec.error} />
        {!sec.data ? (
          <Spinner />
        ) : (
          <>
            <Card>
              <CardHeader
                title={
                  <Link
                    to="/inventory/devices/$deviceId"
                    params={{ deviceId: sec.data.deviceId }}
                    search={{ tab: 'security' }}
                    className="hover:text-accent"
                  >
                    {sec.data.name}
                  </Link>
                }
                action={<GradeBadge score={sec.data.score} />}
              />
              <div className="p-4">
                <ScoreReasons score={sec.data.score} limit={8} />
              </div>
            </Card>
            <Card>
              <CardHeader title={`Checklist for ${typeLabel(sec.data.type).toLowerCase()}`} />
              <div className="px-4 pb-2">
                <Checklist sec={sec.data} />
              </div>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}

function VlansTab() {
  const siteId = useSiteId();
  const summary = useSecuritySummary(siteId);
  if (!summary.data) return <Spinner />;
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="vlan-scores">
      {summary.data.vlans.map((v) => (
        <Card key={v.id} data-vlan={v.name}>
          <CardHeader title={`VLAN ${v.vid} · ${v.name}`} action={<GradeBadge score={v.score} />} />
          <div className="space-y-2 p-4">
            <p className="text-xs text-muted">
              {v.role ?? 'no role'} · {v.deviceCount} device{v.deviceCount === 1 ? '' : 's'}
            </p>
            <ScoreReasons score={v.score} limit={5} />
          </div>
        </Card>
      ))}
    </div>
  );
}

function MacsTab() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = useMacs(siteId);
  const settings = useSecuritySettings();
  const [text, setText] = useState('');
  const parsed = useMemo(() => parseSightingsText(text), [text]);
  const [adding, setAdding] = useState<MacSightingView | null>(null);
  const post = useApiMutation(
    () =>
      api.post<{ added: number; updated: number; unknown: number; alertsRaised: number }>('/security/macs', {
        siteId,
        source: 'pasted',
        sightings: parsed,
      }),
    SECURITY_KEYS,
  );
  const approve = useApiMutation((id: string) => api.post(`/security/macs/${id}/approve`, {}), SECURITY_KEYS);
  const unapprove = useApiMutation((id: string) => api.post(`/security/macs/${id}/unapprove`), SECURITY_KEYS);
  const remove = useApiMutation((id: string) => api.del(`/security/macs/${id}`), SECURITY_KEYS);
  const editor = can('editor');
  const unknown = (q.data ?? []).filter((x) => !x.known && !x.approved).length;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Allowlist mode is {settings.data?.macAllowlist ? <Badge tone="ok">on</Badge> : <Badge>off</Badge>}. A
        MAC is allowed when a device in the inventory has it or you approve it.{' '}
        {settings.data?.macAllowlist
          ? 'Anything else raises an alert.'
          : 'Turn the mode on in Settings to get alerts.'}
      </p>
      <ErrorBox error={q.error ?? approve.error ?? unapprove.error ?? remove.error} />
      {editor ? (
        <Card>
          <CardHeader title="Add what the network has seen" />
          <div className="space-y-2 p-4">
            <Textarea
              rows={4}
              className="font-mono text-xs"
              aria-label="Lease or ARP table"
              placeholder={'Paste a DHCP lease list, `arp -a` or `ip neigh` output…'}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="flex items-center gap-3">
              <Button
                disabled={!parsed.length || post.isPending}
                onClick={() => post.mutate(undefined, { onSuccess: () => setText('') })}
              >
                Add {parsed.length || ''} MAC{parsed.length === 1 ? '' : 's'}
              </Button>
              {post.data ? (
                <span className="text-sm text-muted" role="status">
                  {post.data.added} new, {post.data.updated} seen again, {post.data.unknown} unknown
                  {post.data.alertsRaised ? `, ${post.data.alertsRaised} alert(s) raised` : ''}.
                </span>
              ) : text && !parsed.length ? (
                <span className="text-sm text-warn">No MAC addresses found in that text.</span>
              ) : null}
            </div>
            <ErrorBox error={post.error} />
          </div>
        </Card>
      ) : null}
      {!q.data ? (
        <Spinner />
      ) : !q.data.length ? (
        <EmptyState title="No MACs seen yet" />
      ) : (
        <Card className="overflow-x-auto">
          <CardHeader title={`Seen on the network${unknown ? ` · ${unknown} unknown` : ''}`} />
          <Table data-testid="mac-table">
            <thead>
              <tr>
                <Th>MAC</Th>
                <Th>IP</Th>
                <Th>Hostname</Th>
                <Th>Last seen</Th>
                <Th>Status</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {q.data.map((x) => (
                <tr key={x.id} data-mac={x.mac}>
                  <Td>
                    <Mono>{x.mac}</Mono>
                  </Td>
                  <Td>
                    <Mono>{x.ip ?? ''}</Mono>
                  </Td>
                  <Td>{x.hostname ?? <span className="text-muted">—</span>}</Td>
                  <Td className="text-xs whitespace-nowrap text-muted">
                    {x.lastSeen.slice(0, 16).replace('T', ' ')}
                    {x.seenCount > 1 ? ` · ${x.seenCount}×` : ''}
                  </Td>
                  <Td>
                    {x.known ? (
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: x.known.deviceId }}
                        className="hover:text-accent"
                      >
                        <Badge tone="ok">{x.known.name}</Badge>
                      </Link>
                    ) : x.approved ? (
                      <Badge tone="info" title={x.note ?? undefined}>
                        Approved{x.note ? `: ${x.note}` : ''}
                      </Badge>
                    ) : (
                      <Badge tone="danger">Unknown</Badge>
                    )}
                  </Td>
                  <Td className="text-right whitespace-nowrap">
                    {editor ? (
                      <>
                        {!x.known && !x.approved ? (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Approve ${x.mac}`}
                              onClick={() => approve.mutate(x.id)}
                            >
                              <Check /> Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Add ${x.mac} as a device`}
                              onClick={() => setAdding(x)}
                            >
                              <UserPlus /> Add device
                            </Button>
                          </>
                        ) : null}
                        {x.approved && !x.known ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Take back approval of ${x.mac}`}
                            onClick={() => unapprove.mutate(x.id)}
                          >
                            <Undo2 /> Unapprove
                          </Button>
                        ) : null}
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Forget ${x.mac}`}
                          onClick={() => remove.mutate(x.id)}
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
        </Card>
      )}
      {adding ? <AddDeviceDialog sighting={adding} onClose={() => setAdding(null)} /> : null}
    </div>
  );
}

function AddDeviceDialog({ sighting, onClose }: { sighting: MacSightingView; onClose: () => void }) {
  const [name, setName] = useState(sighting.hostname ?? '');
  const [type, setType] = useState<DeviceType>('other');
  const add = useApiMutation(
    () => api.post('/security/macs/' + sighting.id + '/device', { name: name.trim(), type }),
    SECURITY_KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Add ${sighting.mac} to the inventory`}
        description="Creates an active device with this MAC (and hostname). Fill in the rest on its page."
        footer={
          <Button
            disabled={!name.trim() || add.isPending}
            onClick={() => add.mutate(undefined, { onSuccess: onClose })}
          >
            Add device
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="mac-dev-name">
            <Input id="mac-dev-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Type" htmlFor="mac-dev-type">
            <Select id="mac-dev-type" value={type} onChange={(e) => setType(e.target.value as DeviceType)}>
              {DEVICE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {typeLabel(t)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <ErrorBox error={add.error} />
      </DialogContent>
    </Dialog>
  );
}

function SettingsTab() {
  const { can } = useApp();
  const q = useSecuritySettings();
  const save = useApiMutation((patch: object) => api.put('/settings/security', patch), SECURITY_KEYS);
  const owner = can('owner');
  if (!q.data) return <Spinner />;
  const s = q.data;
  return (
    <Card className="max-w-xl">
      <CardHeader title="Security settings" action={owner ? null : <Badge>Owner only</Badge>} />
      <div className="space-y-4 p-4">
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            disabled={!owner || save.isPending}
            checked={s.macAllowlist}
            onChange={(e) => save.mutate({ macAllowlist: e.target.checked })}
          />
          <span>
            MAC allowlist mode
            <span className="block text-xs text-muted">
              Raise an alert for any MAC seen on the network that isn't in the inventory or approved.
            </span>
          </span>
        </label>
        <NumberSetting
          id="sec-review"
          label="Review exposures every (days)"
          value={s.reviewIntervalDays}
          disabled={!owner || save.isPending}
          onSave={(n) => save.mutate({ reviewIntervalDays: n })}
        />
        <NumberSetting
          id="sec-certwarn"
          label="Warn about certificates this many days before expiry"
          value={s.certWarnDays}
          disabled={!owner || save.isPending}
          onSave={(n) => save.mutate({ certWarnDays: n })}
        />
        <p className="text-xs text-muted">
          Firmware "latest" versions are typed in by hand. Nothing here checks vendors online.
        </p>
        <ErrorBox error={save.error} />
      </div>
    </Card>
  );
}

function NumberSetting({
  id,
  label,
  value,
  disabled,
  onSave,
}: {
  id: string;
  label: string;
  value: number;
  disabled: boolean;
  onSave: (n: number) => void;
}) {
  const [v, setV] = useState(String(value));
  return (
    <Field label={label} htmlFor={id}>
      <Input
        id={id}
        className="w-28"
        type="number"
        min={1}
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          const n = Number(v);
          if (Number.isInteger(n) && n > 0 && n !== value) onSave(n);
          else setV(String(value));
        }}
      />
    </Field>
  );
}
