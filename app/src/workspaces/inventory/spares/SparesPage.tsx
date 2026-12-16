/**
 * Spares (§8.5): spare SFPs, cables, PSUs, Pis, drives… with how many are on hand, the minimum to
 * keep, where they are and which devices they'd replace. Below the minimum shows "Low spares"
 * here and on the Issues page.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Minus, Package, Pencil, Plus, Trash2 } from 'lucide-react';
import type { SpareView } from '@homenet/shared';
import { api } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { OPS_KEYS, useApiMutation, useDevices, useSpares } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Textarea } from '@/components/ui/input';
import { Badge, Card, Spinner, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';

const STATE = { ok: ['ok', 'ok'], low: ['warn', 'low'], out: ['danger', 'out'] } as const;

export default function SparesPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const q = useSpares(siteId);
  const [editing, setEditing] = useState<SpareView | 'new' | null>(null);
  const qty = useApiMutation(
    ({ id, delta }: { id: string; delta: number }) => api.post(`/spares/${id}/adjust`, { delta }),
    OPS_KEYS,
  );
  const remove = useApiMutation((id: string) => api.del(`/spares/${id}`), OPS_KEYS);
  const low = (q.data ?? []).filter((s) => s.state !== 'ok').length;
  return (
    <div>
      <PageHeader
        title="Spares"
        icon={Package}
        description="What you keep on the shelf so a failure is a swap, not a shopping trip. Set a minimum to get a “Low spares” warning."
        actions={
          can('editor') ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> Add spare
            </Button>
          ) : null
        }
      />
      <ErrorBox error={q.error ?? qty.error ?? remove.error} />
      {!q.data ? (
        <Spinner />
      ) : !q.data.length ? (
        <EmptyState title="No spares yet" icon={Package}>
          Add what you keep on hand, or install a project line with “leftovers to spares”.
        </EmptyState>
      ) : (
        <>
          {low ? <p className="mb-2 text-sm text-warn">{low} below the minimum.</p> : null}
          <Card className="overflow-x-auto">
            <Table data-testid="spares-table">
              <thead>
                <tr>
                  <Th>Item</Th>
                  <Th className="text-center">On hand</Th>
                  <Th className="text-center">Minimum</Th>
                  <Th>Location</Th>
                  <Th>Replaces</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {q.data.map((s) => (
                  <tr key={s.id} data-spare={s.description}>
                    <Td>
                      <div className="font-medium">{s.description}</div>
                      {s.catalogName && s.catalogName !== s.description ? (
                        <div className="text-xs text-muted">{s.catalogName}</div>
                      ) : null}
                    </Td>
                    <Td className="text-center whitespace-nowrap">
                      {can('editor') ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`One fewer ${s.description}`}
                          disabled={s.qty <= 0}
                          onClick={() => qty.mutate({ id: s.id, delta: -1 })}
                        >
                          <Minus />
                        </Button>
                      ) : null}
                      <span className="inline-block w-8 font-semibold" data-testid="spare-qty">
                        {s.qty}
                      </span>
                      {can('editor') ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`One more ${s.description}`}
                          onClick={() => qty.mutate({ id: s.id, delta: 1 })}
                        >
                          <Plus />
                        </Button>
                      ) : null}
                    </Td>
                    <Td className="text-center">
                      {s.minQty}{' '}
                      {s.state !== 'ok' ? <Badge tone={STATE[s.state][0]}>{STATE[s.state][1]}</Badge> : null}
                    </Td>
                    <Td>{s.location ?? <span className="text-muted">—</span>}</Td>
                    <Td>
                      {s.replaces.map((d, i) => (
                        <span key={d.id}>
                          {i ? ', ' : ''}
                          <Link
                            to="/inventory/devices/$deviceId"
                            params={{ deviceId: d.id }}
                            className="hover:text-accent"
                          >
                            {d.name}
                          </Link>
                        </span>
                      ))}
                    </Td>
                    <Td className="text-right whitespace-nowrap">
                      {can('editor') ? (
                        <>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Edit ${s.description}`}
                            onClick={() => setEditing(s)}
                          >
                            <Pencil />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Delete ${s.description}`}
                            onClick={() => confirm(`Delete “${s.description}”?`) && remove.mutate(s.id)}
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
        </>
      )}
      {editing ? (
        <SpareDialog spare={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function SpareDialog({ spare, onClose }: { spare: SpareView | null; onClose: () => void }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [description, setDescription] = useState(spare?.description ?? '');
  const [qty, setQty] = useState(String(spare?.qty ?? 1));
  const [minQty, setMinQty] = useState(String(spare?.minQty ?? 0));
  const [location, setLocation] = useState(spare?.location ?? '');
  const [replaces, setReplaces] = useState<Set<string>>(new Set(spare?.replacesDeviceIds ?? []));
  const [notes, setNotes] = useState(spare?.notes ?? '');
  const [filter, setFilter] = useState('');
  const body = {
    description: description.trim(),
    qty: Number(qty) || 0,
    minQty: Number(minQty) || 0,
    location: location.trim() || null,
    replacesDeviceIds: [...replaces],
    notes: notes.trim() || null,
  };
  const save = useApiMutation(
    () => (spare ? api.patch(`/spares/${spare.id}`, body) : api.post('/spares', { siteId, ...body })),
    OPS_KEYS,
  );
  const list = (devices.data ?? []).filter(
    (d) => d.status !== 'retired' && (!filter || d.name.toLowerCase().includes(filter.toLowerCase())),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={spare ? `Edit ${spare.description}` : 'Add spare'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!body.description || save.isPending}
              onClick={() => save.mutate(undefined, { onSuccess: onClose })}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="What" htmlFor="spare-desc" className="sm:col-span-3">
            <Input
              id="spare-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              autoFocus
            />
          </Field>
          <Field label="On hand" htmlFor="spare-qty">
            <Input id="spare-qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          <Field label="Keep at least" htmlFor="spare-min">
            <Input
              id="spare-min"
              inputMode="numeric"
              value={minQty}
              onChange={(e) => setMinQty(e.target.value)}
            />
          </Field>
          <Field label="Location" htmlFor="spare-loc">
            <Input
              id="spare-loc"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Closet bin A"
            />
          </Field>
          <Field label="Would replace" className="sm:col-span-3">
            <Input
              className="mb-1 h-8"
              placeholder="Filter devices"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter devices"
            />
            <div className="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto rounded border border-border p-2 text-sm">
              {list.map((d) => (
                <label key={d.id} className="flex items-center gap-2">
                  <Checkbox
                    checked={replaces.has(d.id)}
                    onChange={(e) =>
                      setReplaces((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(d.id);
                        else n.delete(d.id);
                        return n;
                      })
                    }
                  />
                  {d.name}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Notes" htmlFor="spare-notes" className="sm:col-span-3">
            <Textarea id="spare-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <ErrorBox error={save.error} />
      </DialogContent>
    </Dialog>
  );
}
