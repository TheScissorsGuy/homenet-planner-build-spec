/**
 * Contacts & Vendors (§12): who to call — internet provider, vendors, support — with account or
 * contract references (never passwords), plan speeds and renewal dates. A renewal inside its
 * reminder window raises a warning on the Issues page and an alert.
 */
import { useState } from 'react';
import { Contact, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  CONTACT_KINDS,
  CONTACT_KIND_LABELS,
  daysBetween,
  renewalState,
  todayIso,
  type ContactKind,
} from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useUrlState } from '@/lib/url-state';
import { useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { DOCS_KEYS, useContacts, type ContactRow } from './data';

function Renewal({ c }: { c: ContactRow }) {
  if (!c.renewalDate) return <span className="text-muted">—</span>;
  const today = todayIso();
  const state = renewalState(c.renewalDate, today, c.remindDays);
  const days = daysBetween(today, c.renewalDate);
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <span className="font-mono">{c.renewalDate}</span>
      {state === 'past' ? <Badge tone="danger">passed</Badge> : null}
      {state === 'soon' ? <Badge tone="warn">in {days} d</Badge> : null}
    </span>
  );
}

export default function ContactsPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const [url] = useUrlState();
  const q = useContacts(siteId);
  const [editing, setEditing] = useState<ContactRow | 'new' | null>(null);
  const remove = useApiMutation((id: string) => api.del(`/contacts/${id}`), DOCS_KEYS);
  return (
    <div>
      <PageHeader
        title="Contacts"
        icon={Contact}
        description="Internet provider, vendors and support: phone numbers, account references, plan speeds and renewal dates. Never store passwords here."
        actions={
          can('editor') ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Add contact
            </Button>
          ) : null
        }
      />
      <ErrorBox error={q.error ?? remove.error} />
      {!q.data ? (
        <Spinner />
      ) : !q.data.length ? (
        <EmptyState title="No contacts yet" icon={Contact}>
          Add your internet provider first: it heads the “Who to call” page of the Network Bible.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <Table data-testid="contacts-table">
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>For</Th>
                <Th>Phone / email / web</Th>
                <Th>Account / plan</Th>
                <Th>Renews</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {q.data.map((c) => (
                <tr
                  key={c.id}
                  data-contact={c.name}
                  className={url.focus === c.id ? 'bg-panel-2' : undefined}
                >
                  <Td className="font-medium">{c.name}</Td>
                  <Td>{CONTACT_KIND_LABELS[c.kind] ?? c.kind}</Td>
                  <Td className="text-xs">
                    {c.phone ? <div>{c.phone}</div> : null}
                    {c.email ? <div>{c.email}</div> : null}
                    {c.url ? <div className="truncate text-muted">{c.url}</div> : null}
                  </Td>
                  <Td className="text-xs">
                    {c.accountRef ? <div className="font-mono">{c.accountRef}</div> : null}
                    {c.plan ? <div>{c.plan}</div> : null}
                    {c.downMbps || c.upMbps ? (
                      <div className="text-muted">
                        {c.downMbps ?? '?'}↓ / {c.upMbps ?? '?'}↑ Mbps
                      </div>
                    ) : null}
                  </Td>
                  <Td>
                    <Renewal c={c} />
                  </Td>
                  <Td className="text-right whitespace-nowrap">
                    {can('editor') ? (
                      <>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Edit ${c.name}`}
                          onClick={() => setEditing(c)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Delete ${c.name}`}
                          onClick={() => confirm(`Delete ${c.name}?`) && remove.mutate(c.id)}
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
      {editing ? (
        <ContactDialog
          siteId={siteId}
          contact={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

const num = (s: string) => (s.trim() === '' ? null : Number(s));

function ContactDialog({
  siteId,
  contact,
  onClose,
}: {
  siteId: string;
  contact: ContactRow | null;
  onClose: () => void;
}) {
  const [f, setF] = useState({
    kind: contact?.kind ?? ('isp' as ContactKind),
    name: contact?.name ?? '',
    phone: contact?.phone ?? '',
    email: contact?.email ?? '',
    url: contact?.url ?? '',
    accountRef: contact?.accountRef ?? '',
    plan: contact?.plan ?? '',
    downMbps: contact?.downMbps?.toString() ?? '',
    upMbps: contact?.upMbps?.toString() ?? '',
    renewalDate: contact?.renewalDate ?? '',
    remindDays: String(contact?.remindDays ?? 30),
    callOrder: String(contact?.callOrder ?? 100),
    notes: contact?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useApiMutation(async () => {
    const body = {
      kind: f.kind,
      name: f.name.trim(),
      phone: f.phone || null,
      email: f.email || null,
      url: f.url || null,
      accountRef: f.accountRef || null,
      plan: f.plan || null,
      downMbps: num(f.downMbps),
      upMbps: num(f.upMbps),
      renewalDate: f.renewalDate || null,
      remindDays: Number(f.remindDays) || 0,
      callOrder: Number(f.callOrder) || 0,
      notes: f.notes || null,
    };
    if (contact) await api.patch(`/contacts/${contact.id}`, body);
    else await api.post('/contacts', { siteId, ...body });
    onClose();
  }, DOCS_KEYS);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={contact ? `Edit ${contact.name}` : 'Add contact'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!f.name.trim() || save.isPending} onClick={() => save.mutate(undefined)}>
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="ct-name">
            <Input id="ct-name" value={f.name} onChange={set('name')} autoFocus />
          </Field>
          <Field label="For" htmlFor="ct-kind">
            <Select id="ct-kind" value={f.kind} onChange={set('kind')}>
              {CONTACT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {CONTACT_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Phone" htmlFor="ct-phone">
            <Input id="ct-phone" value={f.phone} onChange={set('phone')} />
          </Field>
          <Field label="Email" htmlFor="ct-email">
            <Input id="ct-email" value={f.email} onChange={set('email')} />
          </Field>
          <Field label="Website / support page" htmlFor="ct-url" className="sm:col-span-2">
            <Input id="ct-url" value={f.url} onChange={set('url')} />
          </Field>
          <Field
            label="Account / contract reference"
            htmlFor="ct-acct"
            hint="A number or id. Never a password."
          >
            <Input id="ct-acct" value={f.accountRef} onChange={set('accountRef')} autoComplete="off" />
          </Field>
          <Field label="Plan" htmlFor="ct-plan">
            <Input id="ct-plan" value={f.plan} onChange={set('plan')} placeholder="Fibre 1 Gbps" />
          </Field>
          <Field label="Download (Mbps)" htmlFor="ct-down">
            <Input id="ct-down" inputMode="decimal" value={f.downMbps} onChange={set('downMbps')} />
          </Field>
          <Field label="Upload (Mbps)" htmlFor="ct-up">
            <Input id="ct-up" inputMode="decimal" value={f.upMbps} onChange={set('upMbps')} />
          </Field>
          <Field label="Renewal date" htmlFor="ct-renew">
            <Input id="ct-renew" type="date" value={f.renewalDate} onChange={set('renewalDate')} />
          </Field>
          <Field label="Remind days before" htmlFor="ct-remind">
            <Input id="ct-remind" inputMode="numeric" value={f.remindDays} onChange={set('remindDays')} />
          </Field>
          <Field label="Call order" htmlFor="ct-order" hint="Lower is listed first in the Network Bible.">
            <Input id="ct-order" inputMode="numeric" value={f.callOrder} onChange={set('callOrder')} />
          </Field>
          <Field label="Notes" htmlFor="ct-notes" className="sm:col-span-2">
            <Textarea id="ct-notes" rows={2} value={f.notes} onChange={set('notes')} />
          </Field>
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
