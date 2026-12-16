/**
 * Lifecycle (§8.6): age, warranty, vendor end-of-life and planned replacement for each device,
 * with reminders inside the window set on Power & UPS. Pick devices and add like-for-like
 * replacements to a project's BOM in one go.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { CalendarClock, Pencil, Replace } from 'lucide-react';
import { formatAge, formatMoney, type DateState, type LifecycleRow } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { OPS_KEYS, PROJECT_KEYS, useApiMutation, useLifecycle, useProjects } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { DeviceIcon, EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

const TONE: Record<DateState, 'neutral' | 'ok' | 'warn' | 'danger'> = {
  none: 'neutral',
  ok: 'ok',
  soon: 'warn',
  past: 'danger',
};

function DateCell({ date, state, pastText }: { date: string | null; state: DateState; pastText: string }) {
  if (!date) return <span className="text-muted">—</span>;
  return (
    <span className="whitespace-nowrap">
      {date}{' '}
      {state === 'soon' ? (
        <Badge tone="warn">soon</Badge>
      ) : state === 'past' ? (
        <Badge tone={TONE.past}>{pastText}</Badge>
      ) : null}
    </span>
  );
}

export default function LifecyclePage() {
  const siteId = useSiteId();
  const { can, display } = useApp();
  const q = useLifecycle(siteId);
  const [show, setShow] = useState<'all' | 'reminders' | 'dated'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [toProject, setToProject] = useState(false);
  const [editing, setEditing] = useState<LifecycleRow | null>(null);
  const rows = (q.data ?? []).filter((r) =>
    show === 'reminders'
      ? r.status.reminders.length > 0
      : show === 'dated'
        ? !!(r.device.purchaseDate || r.device.warrantyUntil || r.device.eolDate || r.device.replaceOn)
        : true,
  );
  const due = (q.data ?? []).filter((r) => r.status.reminders.length).length;
  return (
    <div>
      <PageHeader
        title="Lifecycle"
        icon={CalendarClock}
        description="How old everything is, when warranties and vendor support end, and what you plan to replace. Add replacements to a project as a BOM."
        actions={
          can('editor') ? (
            <Button disabled={!picked.size} onClick={() => setToProject(true)}>
              <Replace /> Add {picked.size || ''} to a project
            </Button>
          ) : null
        }
      />
      <ErrorBox error={q.error} />
      <div className="mb-3 flex items-center gap-2">
        <Select
          className="h-8 w-56"
          value={show}
          onChange={(e) => setShow(e.target.value as typeof show)}
          aria-label="Show"
        >
          <option value="all">All devices</option>
          <option value="reminders">With reminders ({due})</option>
          <option value="dated">With any dates</option>
        </Select>
      </div>
      {!q.data ? (
        <Spinner />
      ) : !rows.length ? (
        <EmptyState title="Nothing to show" icon={CalendarClock} />
      ) : (
        <Card className="overflow-x-auto">
          <Table data-testid="lifecycle-table">
            <thead>
              <tr>
                <Th className="w-8" />
                <Th>Device</Th>
                <Th>Age</Th>
                <Th>Paid</Th>
                <Th>Warranty</Th>
                <Th>Vendor support</Th>
                <Th>Replace by</Th>
                <Th>Spares</Th>
                <Th>Reminders</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const d = r.device;
                return (
                  <tr key={d.id} data-device={d.name}>
                    <Td>
                      <Checkbox
                        aria-label={`Select ${d.name}`}
                        checked={picked.has(d.id)}
                        onChange={(e) =>
                          setPicked((s) => {
                            const n = new Set(s);
                            if (e.target.checked) n.add(d.id);
                            else n.delete(d.id);
                            return n;
                          })
                        }
                      />
                    </Td>
                    <Td>
                      <Link
                        to="/inventory/devices/$deviceId"
                        params={{ deviceId: d.id }}
                        className="flex items-center gap-2 hover:text-accent"
                      >
                        <DeviceIcon type={d.type} className="size-4 text-muted" />
                        {d.name}
                      </Link>
                      {d.vendor || d.model ? (
                        <div className="text-xs text-muted">
                          {[d.vendor, d.model].filter(Boolean).join(' ')}
                        </div>
                      ) : null}
                    </Td>
                    <Td className="whitespace-nowrap">{formatAge(r.status.ageMonths)}</Td>
                    <Td className="whitespace-nowrap">
                      {d.purchasePriceCents != null
                        ? formatMoney(d.purchasePriceCents, display?.currency)
                        : ''}
                    </Td>
                    <Td>
                      <DateCell date={d.warrantyUntil} state={r.status.warranty} pastText="ended" />
                    </Td>
                    <Td>
                      <DateCell date={d.eolDate} state={r.status.eol} pastText="EOL" />
                    </Td>
                    <Td>
                      <DateCell date={d.replaceOn} state={r.status.replace} pastText="overdue" />
                    </Td>
                    <Td>{r.sparesOnHand ? <Badge tone="ok">{r.sparesOnHand}</Badge> : null}</Td>
                    <Td className="max-w-72 text-xs">
                      {r.status.reminders.map((x) => (
                        <div key={x.kind} className={x.state === 'past' ? 'text-danger' : 'text-warn'}>
                          {x.message}
                        </div>
                      ))}
                    </Td>
                    <Td>
                      {can('editor') ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Edit dates of ${d.name}`}
                          onClick={() => setEditing(r)}
                        >
                          <Pencil />
                        </Button>
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
      {toProject ? (
        <ReplaceDialog
          ids={[...picked]}
          onClose={(done) => {
            setToProject(false);
            if (done) setPicked(new Set());
          }}
        />
      ) : null}
      {editing ? <DatesDialog row={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function ReplaceDialog({ ids, onClose }: { ids: string[]; onClose: (done: boolean) => void }) {
  const siteId = useSiteId();
  const projects = useProjects(siteId);
  const [projectId, setProjectId] = useState('');
  const add = useApiMutation(
    () =>
      api.post<{ added: number; skipped: number }>('/lifecycle/replacements', { projectId, deviceIds: ids }),
    [...OPS_KEYS, ...PROJECT_KEYS],
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose(false)}>
      <DialogContent
        title={`Replace ${ids.length} device${ids.length === 1 ? '' : 's'}`}
        description="Adds one planned BOM line per device: the same catalog item (or a described line), priced from the catalog or what you paid."
        footer={
          add.data ? (
            <Button onClick={() => onClose(true)}>Done</Button>
          ) : (
            <Button disabled={!projectId || add.isPending} onClick={() => add.mutate()}>
              Add to BOM
            </Button>
          )
        }
      >
        <Field label="Project" htmlFor="replace-project">
          <Select id="replace-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Choose…</option>
            {(projects.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        {add.data ? (
          <p className="mt-3 text-sm" role="status">
            {add.data.added} added, {add.data.skipped} already on that BOM.{' '}
            <Link to="/build/projects" search={{ project: projectId }} className="text-accent">
              Open the BOM
            </Link>
          </p>
        ) : null}
        <ErrorBox error={add.error} />
      </DialogContent>
    </Dialog>
  );
}

function DatesDialog({ row, onClose }: { row: LifecycleRow; onClose: () => void }) {
  const d = row.device;
  const [v, setV] = useState({
    purchaseDate: d.purchaseDate ?? '',
    warrantyUntil: d.warrantyUntil ?? '',
    eolDate: d.eolDate ?? '',
    replaceOn: d.replaceOn ?? '',
  });
  const save = useApiMutation(
    () =>
      api.patch(`/devices/${d.id}`, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x || null]))),
    OPS_KEYS,
  );
  const field = (k: keyof typeof v, label: string) => (
    <Field label={label} htmlFor={`lc-${k}`}>
      <Input id={`lc-${k}`} type="date" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`${d.name}: lifecycle dates`}
        footer={
          <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
            Save
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {field('purchaseDate', 'Purchased')}
          {field('warrantyUntil', 'Warranty until')}
          {field('eolDate', 'Vendor end of life')}
          {field('replaceOn', 'Plan to replace by')}
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
