/**
 * Subscriptions & renewals: everything the household pays for regularly, what it comes to a month
 * and a year, what's charged in the next 30 days, reminders (trials ending, yearly renewals,
 * a domain about to lapse) and plans that look unneeded. Internet connections are counted from
 * Network › Backup Internet and edited there.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BellRing, ExternalLink, Pencil, Plus, Receipt, Search, Trash2 } from 'lucide-react';
import {
  BILLING_CYCLES,
  BILLING_CYCLE_LABELS,
  SUBSCRIPTION_CATEGORIES,
  SUBSCRIPTION_CATEGORY_LABELS,
  SUBSCRIPTION_DEFAULTS,
  SUBSCRIPTION_STATUSES,
  formatMoney,
  type SubscriptionFields,
  type SubscriptionRow,
  type SubscriptionsPlan,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useApiMutation, useDevices } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Badge, Card, CardHeader, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { useContacts } from './data';

const KEYS = [['subscriptions'], ['alerts'], ['lint']];
const STATUS_LABELS: Record<SubscriptionRow['status'], string> = {
  active: 'Active',
  trial: 'Free trial',
  paused: 'Paused',
  cancelled: 'Cancelled',
};
const PER = { weekly: '/wk', monthly: '/mo', quarterly: '/qtr', yearly: '/yr' } as const;
const KIND_LABELS = { charge: '', trial_ends: 'trial ends', expires: 'expires' } as const;

type Editing = { id: string | null; fields: SubscriptionFields };
const blank = (): SubscriptionFields => ({ ...SUBSCRIPTION_DEFAULTS, name: '', category: 'streaming' });

function SubscriptionDialog({
  siteId,
  editing,
  onClose,
}: {
  siteId: string;
  editing: Editing;
  onClose: () => void;
}) {
  const [v, setV] = useState<SubscriptionFields>(editing.fields);
  const devices = useDevices(siteId).data ?? [];
  const contacts = useContacts(siteId).data ?? [];
  const save = useApiMutation(
    (body: SubscriptionFields) =>
      editing.id
        ? api.patch(`/subscriptions/${editing.id}`, body)
        : api.post('/subscriptions', { ...body, siteId }),
    KEYS,
  );
  const set = <K extends keyof SubscriptionFields>(k: K, val: SubscriptionFields[K]) =>
    setV((x) => ({ ...x, [k]: val }));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={editing.id ? `Edit ${editing.fields.name}` : 'Add a subscription'}
        className="w-[min(680px,calc(100vw-2rem))]"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="sub-name">
            <Input
              id="sub-name"
              value={v.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="Music family plan"
            />
          </Field>
          <Field
            label="Category"
            htmlFor="sub-category"
            hint="Internet plans go on Network › Backup Internet"
          >
            <Select
              id="sub-category"
              value={v.category}
              onChange={(e) => set('category', e.target.value as SubscriptionFields['category'])}
            >
              {SUBSCRIPTION_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {SUBSCRIPTION_CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Cost (USD)" htmlFor="sub-cost">
            <Input
              id="sub-cost"
              type="number"
              min={0}
              step="0.01"
              value={v.costCents == null ? '' : v.costCents / 100}
              onChange={(e) =>
                set(
                  'costCents',
                  e.target.value === '' ? null : Math.round((Number(e.target.value) || 0) * 100),
                )
              }
            />
          </Field>
          <Field label="Charged" htmlFor="sub-cycle">
            <Select
              id="sub-cycle"
              value={v.cycle}
              onChange={(e) => set('cycle', e.target.value as SubscriptionFields['cycle'])}
            >
              {BILLING_CYCLES.map((c) => (
                <option key={c} value={c}>
                  Once {BILLING_CYCLE_LABELS[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status" htmlFor="sub-status">
            <Select
              id="sub-status"
              value={v.status}
              onChange={(e) => set('status', e.target.value as SubscriptionFields['status'])}
            >
              {SUBSCRIPTION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_LABELS[st]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={v.status === 'trial' ? 'Trial ends' : 'Next renewal'} htmlFor="sub-renews">
            <Input
              id="sub-renews"
              type="date"
              value={v.renewsOn ?? ''}
              onChange={(e) => set('renewsOn', e.target.value || null)}
            />
          </Field>
          <Field label="Remind (days before)" htmlFor="sub-remind">
            <Input
              id="sub-remind"
              type="number"
              min={0}
              max={365}
              value={v.remindDays}
              onChange={(e) => set('remindDays', Math.max(0, Math.min(365, Number(e.target.value) || 0)))}
            />
          </Field>
          <Field label="Renews by itself" htmlFor="sub-auto">
            <label className="flex h-9 items-center gap-2 text-sm">
              <Checkbox
                id="sub-auto"
                checked={v.autoRenew}
                onChange={(e) => set('autoRenew', e.target.checked)}
              />
              {v.autoRenew ? 'Yes, it charges again automatically' : 'No, it lapses unless renewed'}
            </label>
          </Field>
          <Field label="For a device" htmlFor="sub-device" hint="A camera's cloud plan, a NAS licence">
            <Select
              id="sub-device"
              value={v.deviceId ?? ''}
              onChange={(e) => set('deviceId', e.target.value || null)}
            >
              <option value="">None</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.status !== 'active' ? ` (${d.status})` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="With (contact)" htmlFor="sub-contact">
            <Select
              id="sub-contact"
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
          <Field label="Paid with" htmlFor="sub-paid" hint="A name like “Joint Visa”, never a card number">
            <Input
              id="sub-paid"
              value={v.paidWith ?? ''}
              onChange={(e) => set('paidWith', e.target.value || null)}
            />
          </Field>
          <Field label="Manage or cancel at" htmlFor="sub-url">
            <Input
              id="sub-url"
              type="url"
              placeholder="https://"
              value={v.manageUrl ?? ''}
              onChange={(e) => set('manageUrl', e.target.value || null)}
            />
          </Field>
          <Field label="Notes" htmlFor="sub-notes" className="sm:col-span-2">
            <Textarea
              id="sub-notes"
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

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-muted">{hint}</div> : null}
    </Card>
  );
}

function NextCell({ r }: { r: SubscriptionRow }) {
  if (!r.nextDate || (r.status !== 'active' && r.status !== 'trial'))
    return <span className="text-muted">—</span>;
  const left = r.daysLeft ?? 0;
  const label =
    left < 0 ? `${-left} days ago` : left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`;
  return (
    <div>
      <span className="font-mono text-xs">{r.nextDate}</span>{' '}
      <span
        className={cn(
          'text-xs',
          r.state === 'past' ? 'text-danger' : r.state === 'soon' ? 'text-warn' : 'text-muted',
        )}
      >
        {label}
      </span>
      {r.status === 'trial' ? <div className="text-xs text-muted">trial ends</div> : null}
      {r.status === 'active' && !r.autoRenew ? (
        <div className="text-xs text-muted">lapses unless renewed</div>
      ) : null}
    </div>
  );
}

export default function SubscriptionsPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const editable = can('editor');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [q, setQ] = useState('');
  const plan = useQuery({
    queryKey: ['subscriptions', 'plan', siteId],
    queryFn: () => api.get<SubscriptionsPlan>('/subscriptions/plan', { siteId }),
    enabled: !!siteId,
  });
  const raw = useQuery({
    queryKey: ['subscriptions', 'list', siteId],
    queryFn: () => api.get<Array<SubscriptionFields & { id: string }>>('/subscriptions', { siteId }),
    enabled: !!siteId && editable,
  });
  const del = useApiMutation((id: string) => api.del(`/subscriptions/${id}`), KEYS);
  const p = plan.data;
  const needle = q.trim().toLowerCase();
  const rows = (p?.rows ?? []).filter(
    (r) =>
      !needle ||
      r.name.toLowerCase().includes(needle) ||
      SUBSCRIPTION_CATEGORY_LABELS[r.category].toLowerCase().includes(needle) ||
      (r.paidWith ?? '').toLowerCase().includes(needle),
  );
  const edit = (id: string) => {
    const row = raw.data?.find((x) => x.id === id);
    if (!row) return;
    const fields = Object.fromEntries(
      Object.keys(blank()).map((k) => [k, row[k as keyof SubscriptionFields]]),
    );
    setEditing({ id, fields: fields as SubscriptionFields });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Receipt}
        title="Subscriptions"
        description="Everything paid for regularly: what it comes to, what's charged next, and what to cancel or renew."
        actions={
          editable ? (
            <Button onClick={() => setEditing({ id: null, fields: blank() })}>
              <Plus /> Add a subscription
            </Button>
          ) : null
        }
      />
      {plan.error ? <ErrorBox error={plan.error} /> : null}
      {del.error ? <ErrorBox error={del.error} /> : null}
      {plan.isLoading ? <Spinner /> : null}
      {p ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="sub-totals">
            <Stat
              label="A month"
              value={formatMoney(p.totals.monthlyCents)}
              hint={`${p.totals.activeCount} active`}
            />
            <Stat label="A year" value={formatMoney(p.totals.yearlyCents)} />
            <Stat
              label="Next 30 days"
              value={formatMoney(p.totals.next30Cents)}
              hint="Charges with a date on record"
            />
            <Stat
              label="Trials would add"
              value={formatMoney(p.totals.trialMonthlyCents)}
              hint={p.totals.trialMonthlyCents ? 'a month, if kept' : 'No free trials running'}
            />
          </div>

          {p.reminders.length || p.checks.length ? (
            <Card>
              <CardHeader title="Worth a look" />
              <ul className="space-y-2 p-4 text-sm" data-testid="sub-attention">
                {p.reminders.map((r) => (
                  <li key={`r-${r.id}`} className="flex items-start gap-2">
                    <BellRing className="mt-0.5 size-4 shrink-0 text-warn" /> {r.message}
                  </li>
                ))}
                {p.checks.map((c) => (
                  <li key={`${c.code}-${c.ids.join()}`} className="flex items-start gap-2">
                    <Search className="mt-0.5 size-4 shrink-0 text-info" /> {c.message}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
            <Card>
              <CardHeader
                title="All subscriptions"
                action={
                  <Input
                    aria-label="Filter subscriptions"
                    placeholder="Filter"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    className="h-8 w-44"
                  />
                }
              />
              {!p.rows.length ? (
                <EmptyState icon={Receipt} title="No subscriptions yet">
                  Add the streaming, cloud, phone and smart-home plans you pay for.
                </EmptyState>
              ) : (
                <Table data-testid="sub-rows">
                  <thead>
                    <tr>
                      <Th>Name</Th>
                      <Th className="text-right">Cost</Th>
                      <Th>Next</Th>
                      <Th>Paid with</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr
                        key={r.id}
                        data-sub={r.name}
                        className={cn(r.status === 'cancelled' && 'opacity-60')}
                      >
                        <Td>
                          <div className="flex flex-wrap items-center gap-1.5 font-medium">
                            {r.name}
                            <Badge tone="neutral">{SUBSCRIPTION_CATEGORY_LABELS[r.category]}</Badge>
                            {r.status !== 'active' ? (
                              <Badge tone={r.status === 'trial' ? 'info' : 'neutral'}>
                                {STATUS_LABELS[r.status]}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="text-xs text-muted">
                            {r.device ? (
                              <>
                                For{' '}
                                <Link
                                  to="/inventory/devices/$deviceId"
                                  params={{ deviceId: r.device.id }}
                                  className="underline"
                                >
                                  {r.device.name}
                                </Link>
                                {r.device.status !== 'active' ? ` (${r.device.status})` : ''}
                              </>
                            ) : null}
                            {r.device && r.contactName ? ' · ' : null}
                            {r.contactName ? `With ${r.contactName}` : null}
                          </div>
                        </Td>
                        <Td className="text-right tabular-nums">
                          {r.costCents != null ? (
                            `${formatMoney(r.costCents)}${PER[r.cycle]}`
                          ) : (
                            <span className="text-muted">?</span>
                          )}
                          {r.cycle !== 'monthly' && r.monthlyCents != null ? (
                            <div className="text-xs text-muted">{formatMoney(r.monthlyCents)}/mo</div>
                          ) : null}
                        </Td>
                        <Td>
                          <NextCell r={r} />
                        </Td>
                        <Td className="text-xs text-muted">{r.paidWith ?? '—'}</Td>
                        <Td className="whitespace-nowrap text-right">
                          {r.manageUrl ? (
                            <Button size="sm" variant="ghost" asChild>
                              <a
                                href={r.manageUrl}
                                target="_blank"
                                rel="noreferrer noopener"
                                aria-label={`Manage ${r.name}`}
                              >
                                <ExternalLink />
                              </a>
                            </Button>
                          ) : null}
                          {r.source === 'internet' ? (
                            <Link to="/network/backup-internet" className="text-xs underline">
                              Backup Internet
                            </Link>
                          ) : editable ? (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Edit ${r.name}`}
                                onClick={() => edit(r.id)}
                              >
                                <Pencil />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Delete ${r.name}`}
                                onClick={() =>
                                  confirm(
                                    `Delete ${r.name}? Marking it cancelled keeps it for the record.`,
                                  ) && del.mutate(r.id)
                                }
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
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader title="Next 30 days" />
                {p.upcoming.length ? (
                  <ul className="divide-y divide-border text-sm" data-testid="sub-upcoming">
                    {p.upcoming.map((u) => (
                      <li
                        key={`${u.id}-${u.date}`}
                        className="flex items-center justify-between gap-2 px-4 py-2"
                      >
                        <div>
                          <span className="font-mono text-xs text-muted">{u.date}</span> {u.name}
                          {KIND_LABELS[u.kind] ? (
                            <span className="text-xs text-muted"> · {KIND_LABELS[u.kind]}</span>
                          ) : null}
                        </div>
                        <span className="tabular-nums">{u.cents != null ? formatMoney(u.cents) : ''}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="p-4 text-sm text-muted">Nothing with a date in the next 30 days.</p>
                )}
              </Card>
              <Card>
                <CardHeader title="By category" />
                <ul className="space-y-2 p-4 text-sm" data-testid="sub-categories">
                  {p.byCategory.map((c) => (
                    <li key={c.category}>
                      <div className="flex justify-between">
                        <span>
                          {SUBSCRIPTION_CATEGORY_LABELS[c.category]}
                          {c.count > 1 ? <span className="text-muted"> ×{c.count}</span> : null}
                        </span>
                        <span className="tabular-nums">{formatMoney(c.monthlyCents)}/mo</span>
                      </div>
                      <div className="mt-1 h-1.5 rounded bg-panel-2">
                        <div
                          className="h-1.5 rounded bg-accent"
                          style={{
                            width: `${p.totals.monthlyCents ? (100 * c.monthlyCents) / p.totals.monthlyCents : 0}%`,
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        </>
      ) : null}
      {editing && siteId ? (
        <SubscriptionDialog siteId={siteId} editing={editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}
