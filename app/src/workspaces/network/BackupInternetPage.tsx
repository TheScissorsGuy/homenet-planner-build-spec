/**
 * Backup internet: the home's internet connections (main and backup), and what happens when the
 * ISP goes down, when the power goes out, and when both happen: are we online, how fast, for how
 * long, what stops working, and what to change. The power-cut outlook also shows on the
 * Power-Loss Playbook.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CloudLightning, Globe, Lightbulb, Pencil, Plus, Trash2, Unplug, Zap } from 'lucide-react';
import {
  FAILOVER_MODES,
  WAN_KINDS,
  WAN_KIND_LABELS,
  formatMoney,
  type BackupNetPlan,
  type Scenario,
  type WanInput,
  type WanKind,
  type WanLinkFields,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

type Plan = BackupNetPlan & { derived: boolean };
const KEYS = [['backup-internet'], ['wan-links'], ['ops']];
const WAN_DEVICE_TYPES = new Set(['modem', 'ont', 'router', 'firewall', 'other']);

const STATUS: Record<Scenario['status'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'info' }> = {
  online: { label: 'Online', tone: 'ok' },
  slow: { label: 'Online, slower', tone: 'warn' },
  manual: { label: 'Needs someone to switch', tone: 'info' },
  offline: { label: 'Offline', tone: 'danger' },
};
const ICONS = { isp: Unplug, power: Zap, both: CloudLightning } as const;

const EMPTY: WanLinkFields = {
  name: '',
  role: 'backup',
  kind: '5g',
  contactId: null,
  deviceId: null,
  downMbps: null,
  upMbps: null,
  dataCapGb: null,
  usageGb: null,
  monthlyCostCents: null,
  failover: 'automatic',
  notes: null,
};

function LinkDialog({
  siteId,
  link,
  onClose,
}: {
  siteId: string;
  link: WanInput | null;
  onClose: () => void;
}) {
  // Only the form's fields: a connection from the plan also carries its device and contact name.
  const [v, setV] = useState<WanLinkFields>(() =>
    link
      ? (Object.fromEntries(
          Object.keys(EMPTY).map((k) => [k, link[k as keyof WanLinkFields]]),
        ) as WanLinkFields)
      : EMPTY,
  );
  const devices = useDevices(siteId).data ?? [];
  const contacts =
    useQuery({
      queryKey: ['contacts', siteId],
      queryFn: () => api.get<Array<{ id: string; name: string; kind: string }>>('/contacts', { siteId }),
    }).data ?? [];
  const editing = link && link.id !== 'derived';
  const save = useApiMutation(
    (body: WanLinkFields) =>
      editing ? api.patch(`/wan-links/${link.id}`, body) : api.post('/wan-links', { ...body, siteId }),
    KEYS,
  );
  const set = <K extends keyof WanLinkFields>(k: K, val: WanLinkFields[K]) =>
    setV((x) => ({ ...x, [k]: val }));
  const num = (s: string) => (s === '' ? null : Math.max(0, Number(s) || 0));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={editing ? `Edit ${link.name}` : 'Add an internet connection'}
        className="w-[min(680px,calc(100vw-2rem))]"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="wl-name">
            <Input
              id="wl-name"
              value={v.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="5G backup"
            />
          </Field>
          <Field label="Role" htmlFor="wl-role">
            <Select
              id="wl-role"
              value={v.role}
              onChange={(e) => set('role', e.target.value as WanLinkFields['role'])}
            >
              <option value="primary">Main connection</option>
              <option value="backup">Backup</option>
            </Select>
          </Field>
          <Field label="Type" htmlFor="wl-kind">
            <Select id="wl-kind" value={v.kind} onChange={(e) => set('kind', e.target.value as WanKind)}>
              {WAN_KINDS.map((k) => (
                <option key={k} value={k}>
                  {WAN_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Comes in on" hint="The modem, ONT or 5G router" htmlFor="wl-device">
            <Select
              id="wl-device"
              value={v.deviceId ?? ''}
              onChange={(e) => set('deviceId', e.target.value || null)}
            >
              <option value="">Not in the plan yet</option>
              {devices
                .filter((d) => WAN_DEVICE_TYPES.has(d.type) && d.status !== 'retired')
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                    {d.status === 'planned' ? ' (planned)' : ''}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Download (Mbps)" htmlFor="wl-down">
            <Input
              id="wl-down"
              type="number"
              min={0}
              value={v.downMbps ?? ''}
              onChange={(e) => set('downMbps', num(e.target.value))}
            />
          </Field>
          <Field label="Upload (Mbps)" htmlFor="wl-up">
            <Input
              id="wl-up"
              type="number"
              min={0}
              value={v.upMbps ?? ''}
              onChange={(e) => set('upMbps', num(e.target.value))}
            />
          </Field>
          <Field label="Data allowance (GB a month)" hint="Empty = unlimited" htmlFor="wl-cap">
            <Input
              id="wl-cap"
              type="number"
              min={0}
              value={v.dataCapGb ?? ''}
              onChange={(e) => set('dataCapGb', num(e.target.value))}
            />
          </Field>
          <Field
            label="Data used (GB a month)"
            hint="From the provider's app; main connection"
            htmlFor="wl-usage"
          >
            <Input
              id="wl-usage"
              type="number"
              min={0}
              value={v.usageGb ?? ''}
              onChange={(e) => set('usageGb', num(e.target.value))}
            />
          </Field>
          <Field label="Cost a month (USD)" htmlFor="wl-cost">
            <Input
              id="wl-cost"
              type="number"
              min={0}
              step="0.01"
              value={v.monthlyCostCents == null ? '' : v.monthlyCostCents / 100}
              onChange={(e) =>
                set(
                  'monthlyCostCents',
                  e.target.value === '' ? null : Math.round((Number(e.target.value) || 0) * 100),
                )
              }
            />
          </Field>
          <Field label="Switching over" htmlFor="wl-failover">
            <Select
              id="wl-failover"
              value={v.failover}
              onChange={(e) => set('failover', e.target.value as WanLinkFields['failover'])}
            >
              {FAILOVER_MODES.map((f) => (
                <option key={f} value={f}>
                  {f === 'automatic' ? 'The router does it by itself' : 'Someone plugs it in or switches it'}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="ISP contact" htmlFor="wl-contact">
            <Select
              id="wl-contact"
              value={v.contactId ?? ''}
              onChange={(e) => set('contactId', e.target.value || null)}
            >
              <option value="">None</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Notes" htmlFor="wl-notes" className="sm:col-span-2">
            <Textarea
              id="wl-notes"
              rows={2}
              value={v.notes ?? ''}
              onChange={(e) => set('notes', e.target.value || null)}
            />
          </Field>
        </div>
        {save.error ? <ErrorBox error={save.error} /> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!v.name.trim() || save.isPending}
            onClick={() => save.mutate(v, { onSuccess: onClose })}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ScenarioCard({ s }: { s: Scenario }) {
  const Icon = ICONS[s.key];
  const st = STATUS[s.status];
  return (
    <Card className="space-y-2 p-4 text-sm" data-scenario={s.key}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold">
          <Icon className="size-4 text-muted" /> {s.title}
        </div>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      <p>{s.summary}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {s.coversPct != null && s.status !== 'offline' ? (
          <span>Covers {s.coversPct}% of a busy evening</span>
        ) : null}
        {s.lastsMin != null && s.lastsMin > 0 ? <span>Lasts ~{s.lastsMin} min on battery</span> : null}
        {s.daysToCap != null ? <span>Allowance lasts ~{s.daysToCap} days</span> : null}
        {s.limitedBy ? <span>Limited by {s.limitedBy}</span> : null}
      </div>
      {s.stopsWorking.length ? (
        <div>
          <div className="text-xs font-medium">Stops working</div>
          <ul className="list-disc pl-5 text-xs text-muted">
            {s.stopsWorking.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {s.details.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
          {s.details.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

export default function BackupInternetPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const editable = can('editor');
  const q = useQuery({
    queryKey: ['backup-internet', siteId],
    queryFn: () => api.get<Plan>('/backup-internet', { siteId }),
    enabled: !!siteId,
  });
  const [editing, setEditing] = useState<WanInput | 'new' | null>(null);
  const del = useApiMutation((id: string) => api.del(`/wan-links/${id}`), KEYS);
  const p = q.data;
  const links = p ? [...(p.primary ? [p.primary] : []), ...p.backups] : [];

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Globe}
        title="Backup Internet"
        description="What happens when the ISP goes down, the power goes out, or both: are you still online, how fast, for how long, and what stops working."
        actions={
          editable ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Add a connection
            </Button>
          ) : null
        }
      />
      {q.error ? <ErrorBox error={q.error} /> : null}
      {del.error ? <ErrorBox error={del.error} /> : null}
      {q.isLoading ? <Spinner /> : null}
      {p ? (
        <>
          {!links.length ? (
            <EmptyState icon={Globe} title="No internet connection on record">
              Add your main connection, and a backup if you have one.
            </EmptyState>
          ) : (
            <div className="grid gap-3 md:grid-cols-2" data-testid="wan-links">
              {links.map((l) => (
                <Card key={l.id} className="space-y-1 p-4 text-sm" data-wan={l.name}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold">
                      {l.name}
                      <Badge tone={l.role === 'primary' ? 'accent' : 'neutral'}>
                        {l.role === 'primary' ? 'Main' : 'Backup'}
                      </Badge>
                    </div>
                    {editable ? (
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Edit ${l.name}`}
                          onClick={() => setEditing(l)}
                        >
                          <Pencil />
                        </Button>
                        {l.id !== 'derived' ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Delete ${l.name}`}
                            onClick={() => confirm(`Delete ${l.name}?`) && del.mutate(l.id)}
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div>
                    {WAN_KIND_LABELS[l.kind]} · {l.downMbps ?? '?'}/{l.upMbps ?? '?'} Mbps
                    {l.dataCapGb != null ? ` · ${l.dataCapGb} GB a month` : ' · unlimited'}
                    {l.monthlyCostCents != null ? ` · ${formatMoney(l.monthlyCostCents)}/mo` : ''}
                  </div>
                  <div className="text-xs text-muted">
                    {l.device ? (
                      <>
                        On{' '}
                        <Link
                          to="/inventory/devices/$deviceId"
                          params={{ deviceId: l.device.id }}
                          className="underline"
                        >
                          {l.device.name}
                        </Link>
                        {l.device.upsName ? `, on ${l.device.upsName}` : ', no UPS'}
                      </>
                    ) : (
                      'No device on record'
                    )}
                    {l.role === 'backup'
                      ? l.failover === 'automatic'
                        ? ' · switches over by itself'
                        : ' · switched by hand'
                      : ''}
                  </div>
                  {l.id === 'derived' ? (
                    <div className="text-xs text-info">From the ISP contact and modem; edit to save it.</div>
                  ) : null}
                </Card>
              ))}
            </div>
          )}

          <div className="grid gap-3 xl:grid-cols-3" data-testid="scenarios">
            {p.scenarios.map((s) => (
              <ScenarioCard key={s.key} s={s} />
            ))}
          </div>

          {p.recommendations.length ? (
            <Card>
              <CardHeader title="What would help" />
              <ul className="space-y-2 p-4 text-sm" data-testid="backup-recommendations">
                {p.recommendations.map((r) => (
                  <li key={r} className="flex items-start gap-2">
                    <Lightbulb className="mt-0.5 size-4 shrink-0 text-warn" /> {r}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <p className="text-xs text-muted">
            Uses the UPS runtimes from Power &amp; UPS, where DNS runs from Core Services, the busy-time
            demand from{' '}
            <Link to="/network/bandwidth" className="underline">
              Bandwidth
            </Link>
            , and ~{p.dailyGb} GB of data a day. Internet costs {formatMoney(p.monthlyCostCents)} a month in
            all.
          </p>
        </>
      ) : null}
      {editing && siteId ? (
        <LinkDialog
          siteId={siteId}
          link={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
