/**
 * BOM tab: lines from builds or added by hand, each with purchase status, vendor, order number, estimated vs
 * actual unit cost and receipts. "Install" turns received units into Inventory devices pre-filled from the
 * catalog (or uses them up, for cable and consumables), with any leftovers moved to Spares.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Boxes, PackageCheck, Paperclip, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  BOM_STATUSES,
  BOM_STATUS_LABELS,
  categoryLabel,
  formatMoney,
  nameBase,
  remainingQty,
  suggestDeviceNames,
  type BomLineView,
  type BomStatus,
  type CatalogListItem,
  type InstallResult,
  type ProjectDetail,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { useBuilds, useDevices, useRacks, useRooms } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Badge, Card, Table, Td, Th } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field } from '@/components/common/common';
import { CatalogPicker } from '../CatalogDialogs';
import { Attachments, BomStatusBadge, MoneyInput, useProjectMutation } from './common';

type Panel =
  | { kind: 'pick' }
  | { kind: 'hand' }
  | { kind: 'build' }
  | { kind: 'edit'; id: string }
  | { kind: 'install'; id: string }
  | null;

export function BomTab({ d }: { d: ProjectDetail }) {
  const { can, display } = useApp();
  const editable = can('editor');
  const [panel, setPanel] = useState<Panel>(null);
  const cur = display?.currency;
  const pid = d.project.id;
  const add = useProjectMutation((item: CatalogListItem) =>
    api.post('/bom-lines', {
      projectId: pid,
      catalogItemId: item.id,
      qty: 1,
      estCostCents: item.latestPriceCents,
    }),
  );
  const setStatus = useProjectMutation(({ id, status }: { id: string; status: BomStatus }) =>
    api.patch(`/bom-lines/${id}`, { status }),
  );
  const remove = useProjectMutation((id: string) => api.del(`/bom-lines/${id}`));
  const line = (id: string) => d.lines.find((l) => l.id === id);
  const live = d.lines.filter((l) => l.status !== 'returned');
  const est = live.reduce((s, l) => s + (l.estCostCents ?? 0) * l.qty, 0);
  const act = live.reduce((s, l) => s + (l.actualCostCents ?? 0) * l.qty, 0);

  return (
    <div className="space-y-3">
      {editable ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setPanel({ kind: 'pick' })}>
            <Plus /> Add from catalog
          </Button>
          <Button variant="secondary" onClick={() => setPanel({ kind: 'hand' })}>
            <Plus /> Add a line by hand
          </Button>
          <Button variant="secondary" onClick={() => setPanel({ kind: 'build' })}>
            <Boxes /> Add from a build
          </Button>
        </div>
      ) : null}
      <ErrorBox
        error={
          add.error || setStatus.error || remove.error
            ? errorMessage(add.error ?? setStatus.error ?? remove.error)
            : null
        }
      />
      {!d.lines.length ? (
        <EmptyState title="Nothing to buy yet" icon={Boxes}>
          Add parts from the catalog, type in anything else, or bring in a Part Picker build.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <Table aria-label="BOM">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th className="text-right">Qty</Th>
                <Th>Status</Th>
                <Th>Vendor / order</Th>
                <Th className="text-right">Est. each</Th>
                <Th className="text-right">Actual each</Th>
                <Th className="text-right">Line total</Th>
                <Th>Dates</Th>
                <Th className="w-0" />
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => {
                const left = remainingQty(l);
                const unit = l.actualCostCents ?? l.estCostCents;
                return (
                  <tr
                    key={l.id}
                    data-line={l.label}
                    className={l.status === 'returned' ? 'opacity-60' : undefined}
                  >
                    <Td>
                      <div className="font-medium">{l.label}</div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                        {l.item ? categoryLabel(l.category) : 'Added by hand'}
                        {l.buildId ? <Badge>from build</Badge> : null}
                        {l.installedQty ? (
                          <Badge tone="ok">
                            {l.installedQty}/{l.qty} installed
                          </Badge>
                        ) : null}
                        {l.sparesQty ? <Badge tone="info">{l.sparesQty} to spares</Badge> : null}
                        {l.attachmentCount ? (
                          <span className="inline-flex items-center gap-0.5">
                            <Paperclip className="size-3" />
                            {l.attachmentCount}
                          </span>
                        ) : null}
                      </div>
                    </Td>
                    <Td className="text-right tabular-nums">{l.qty}</Td>
                    <Td>
                      {editable ? (
                        <Select
                          aria-label={`Status of ${l.label}`}
                          className="h-7 w-32 text-xs"
                          value={l.status}
                          onChange={(e) => {
                            const s = e.target.value as BomStatus;
                            if (s === 'installed' && l.becomesDevice && left > 0)
                              setPanel({ kind: 'install', id: l.id });
                            else setStatus.mutate({ id: l.id, status: s });
                          }}
                        >
                          {BOM_STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {BOM_STATUS_LABELS[s]}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <BomStatusBadge status={l.status} />
                      )}
                    </Td>
                    <Td className="text-xs">
                      <div>{l.vendor ?? '—'}</div>
                      {l.orderNo ? <div className="text-muted">#{l.orderNo}</div> : null}
                    </Td>
                    <Td className="text-right tabular-nums">{formatMoney(l.estCostCents, cur)}</Td>
                    <Td className="text-right tabular-nums">{formatMoney(l.actualCostCents, cur)}</Td>
                    <Td className="text-right tabular-nums">
                      {formatMoney(unit == null ? null : unit * l.qty, cur)}
                    </Td>
                    <Td className="text-xs whitespace-nowrap text-muted">
                      {l.receivedAt
                        ? `received ${l.receivedAt}`
                        : l.expectedAt
                          ? `expected ${l.expectedAt}`
                          : l.orderedAt
                            ? `ordered ${l.orderedAt}`
                            : '—'}
                    </Td>
                    <Td>
                      <div className="flex justify-end gap-1">
                        {editable && left > 0 && l.status !== 'returned' ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setPanel({ kind: 'install', id: l.id })}
                          >
                            <PackageCheck /> Install
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Edit ${l.label}`}
                          onClick={() => setPanel({ kind: 'edit', id: l.id })}
                        >
                          <Pencil />
                        </Button>
                        {editable ? (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remove ${l.label}`}
                            onClick={() => remove.mutate(l.id)}
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <Td colSpan={4}>Total (returned lines excluded)</Td>
                <Td className="text-right tabular-nums" colSpan={2}>
                  <span className="text-xs font-normal text-muted">est.</span> {formatMoney(est, cur)}
                </Td>
                <Td className="text-right tabular-nums">
                  <span className="text-xs font-normal text-muted">actual</span> {formatMoney(act, cur)}
                </Td>
                <Td colSpan={2} />
              </tr>
            </tfoot>
          </Table>
        </Card>
      )}
      {panel?.kind === 'pick' ? (
        <CatalogPicker
          title="Add to the BOM"
          onPick={(item) => add.mutate(item, { onSuccess: () => setPanel(null) })}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel?.kind === 'hand' ? (
        <LineDialog projectId={pid} line={null} onClose={() => setPanel(null)} />
      ) : null}
      {panel?.kind === 'edit' && line(panel.id) ? (
        <LineDialog projectId={pid} line={line(panel.id)!} onClose={() => setPanel(null)} />
      ) : null}
      {panel?.kind === 'install' && line(panel.id) ? (
        <InstallDialog line={line(panel.id)!} onClose={() => setPanel(null)} />
      ) : null}
      {panel?.kind === 'build' ? <FromBuildDialog d={d} onClose={() => setPanel(null)} /> : null}
    </div>
  );
}

function LineDialog({
  projectId,
  line,
  onClose,
}: {
  projectId: string;
  line: BomLineView | null;
  onClose: () => void;
}) {
  const siteId = useSiteId();
  const { can, display } = useApp();
  const editable = can('editor');
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const [f, setF] = useState({
    description: line?.description ?? '',
    qty: line?.qty ?? 1,
    status: line?.status ?? ('planned' as BomStatus),
    vendor: line?.vendor ?? '',
    orderNo: line?.orderNo ?? '',
    url: line?.url ?? '',
    estCostCents: line?.estCostCents ?? null,
    actualCostCents: line?.actualCostCents ?? null,
    orderedAt: line?.orderedAt ?? '',
    expectedAt: line?.expectedAt ?? '',
    receivedAt: line?.receivedAt ?? '',
    roomId: line?.roomId ?? '',
    rackId: line?.rackId ?? '',
    notes: line?.notes ?? '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useProjectMutation(() => {
    const body = {
      ...f,
      description: f.description || null,
      vendor: f.vendor || null,
      orderNo: f.orderNo || null,
      url: f.url || null,
      orderedAt: f.orderedAt || null,
      expectedAt: f.expectedAt || null,
      receivedAt: f.receivedAt || null,
      roomId: f.roomId || null,
      rackId: f.rackId || null,
      notes: f.notes || null,
    };
    return line ? api.patch(`/bom-lines/${line.id}`, body) : api.post('/bom-lines', { ...body, projectId });
  });
  const cur = display?.currency ?? 'USD';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={line ? line.label : 'Add a line'}
        description={
          line?.item
            ? `${categoryLabel(line.category)} from the catalog. Costs are per unit.`
            : 'Costs are per unit.'
        }
        className="w-[min(760px,calc(100vw-2rem))]"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {editable ? 'Cancel' : 'Close'}
            </Button>
            {editable ? (
              <Button
                disabled={(!line?.item && !f.description.trim()) || save.isPending}
                onClick={() => save.mutate(undefined, { onSuccess: onClose })}
              >
                Save
              </Button>
            ) : null}
          </>
        }
      >
        <fieldset disabled={!editable} className="grid gap-3 sm:grid-cols-3">
          <Field
            label={line?.item ? 'Description (overrides the name)' : 'Description'}
            htmlFor="bl-desc"
            className="sm:col-span-2"
          >
            <Input id="bl-desc" value={f.description} onChange={(e) => set('description', e.target.value)} />
          </Field>
          <Field label="Qty" htmlFor="bl-qty">
            <Input
              id="bl-qty"
              type="number"
              min={1}
              value={f.qty}
              onChange={(e) => set('qty', Math.max(1, Number(e.target.value) || 1))}
            />
          </Field>
          <Field label="Status" htmlFor="bl-status">
            <Select
              id="bl-status"
              value={f.status}
              onChange={(e) => set('status', e.target.value as BomStatus)}
            >
              {BOM_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {BOM_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Estimated each (${cur})`} htmlFor="bl-est">
            <MoneyInput id="bl-est" value={f.estCostCents} onChange={(v) => set('estCostCents', v)} />
          </Field>
          <Field label={`Actual each (${cur})`} htmlFor="bl-act">
            <MoneyInput id="bl-act" value={f.actualCostCents} onChange={(v) => set('actualCostCents', v)} />
          </Field>
          <Field label="Vendor" htmlFor="bl-vendor">
            <Input id="bl-vendor" value={f.vendor} onChange={(e) => set('vendor', e.target.value)} />
          </Field>
          <Field label="Order #" htmlFor="bl-order">
            <Input id="bl-order" value={f.orderNo} onChange={(e) => set('orderNo', e.target.value)} />
          </Field>
          <Field label="Product link" htmlFor="bl-url">
            <Input id="bl-url" value={f.url} onChange={(e) => set('url', e.target.value)} />
          </Field>
          <Field label="Ordered" htmlFor="bl-ord">
            <Input
              id="bl-ord"
              type="date"
              value={f.orderedAt}
              onChange={(e) => set('orderedAt', e.target.value)}
            />
          </Field>
          <Field label="Expected" htmlFor="bl-exp">
            <Input
              id="bl-exp"
              type="date"
              value={f.expectedAt}
              onChange={(e) => set('expectedAt', e.target.value)}
            />
          </Field>
          <Field label="Received" htmlFor="bl-rec">
            <Input
              id="bl-rec"
              type="date"
              value={f.receivedAt}
              onChange={(e) => set('receivedAt', e.target.value)}
            />
          </Field>
          <Field label="Room" htmlFor="bl-room">
            <Select id="bl-room" value={f.roomId} onChange={(e) => set('roomId', e.target.value)}>
              <option value="">—</option>
              {(rooms.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Rack" htmlFor="bl-rack">
            <Select id="bl-rack" value={f.rackId} onChange={(e) => set('rackId', e.target.value)}>
              <option value="">—</option>
              {(racks.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Notes" htmlFor="bl-notes" className="sm:col-span-3">
            <Textarea id="bl-notes" rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
          </Field>
        </fieldset>
        {line ? (
          <section aria-label="Receipts" className="mt-4">
            <h4 className="mb-2 text-sm font-semibold">Receipts and files</h4>
            <Attachments ownerType="bom_line" ownerId={line.id} label="Attach a receipt" />
          </section>
        ) : null}
        <ErrorBox error={save.error ? errorMessage(save.error) : null} />
      </DialogContent>
    </Dialog>
  );
}

function InstallDialog({ line, onClose }: { line: BomLineView; onClose: () => void }) {
  const siteId = useSiteId();
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const devices = useDevices(siteId);
  const left = remainingQty(line);
  const [qty, setQty] = useState(left);
  const suggested = useMemo(
    () =>
      suggestDeviceNames(
        nameBase(line.label),
        left,
        (devices.data ?? []).map((x) => x.name),
      ),
    [line.label, left, devices.data],
  );
  const [names, setNames] = useState<string[] | null>(null);
  const shownNames = (names ?? suggested).slice(0, qty);
  const [roomId, setRoom] = useState(line.roomId ?? '');
  const [rackId, setRack] = useState(line.rackId ?? '');
  const [rackU, setRackU] = useState('');
  const [status, setStatus] = useState<'active' | 'planned'>('active');
  const [leftovers, setLeftovers] = useState<'keep' | 'spares'>('keep');
  const [location, setLocation] = useState('');
  const [done, setDone] = useState<InstallResult | null>(null);
  const install = useProjectMutation(() =>
    api.post<InstallResult>(`/bom-lines/${line.id}/install`, {
      qty,
      names: line.becomesDevice ? shownNames : [],
      status,
      roomId: roomId || null,
      rackId: rackId || null,
      rackU: qty === 1 && rackU ? Number(rackU) : null,
      leftovers,
      sparesLocation: location || null,
    }),
  );
  const rest = left - qty;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Install: ${line.label}`}
        description={
          line.becomesDevice
            ? 'Each unit becomes an Inventory device, pre-filled from the catalog (type, vendor, model, power, PoE, ports, rack units).'
            : 'This item doesn’t become a device; installing records how much was used.'
        }
        className="w-[min(680px,calc(100vw-2rem))]"
        footer={
          done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                disabled={
                  qty < 1 || install.isPending || (line.becomesDevice && shownNames.some((n) => !n.trim()))
                }
                onClick={() => install.mutate(undefined, { onSuccess: setDone })}
              >
                Install {qty}
              </Button>
            </>
          )
        }
      >
        {done ? (
          <div className="space-y-2 text-sm" data-testid="install-result">
            <p>
              {done.deviceIds.length
                ? `Added ${done.deviceIds.length} device(s) to Inventory.`
                : `Marked ${qty} as used.`}
              {done.spareId ? ` ${done.line.sparesQty} moved to Spares.` : ''}
            </p>
            {done.deviceIds.length ? (
              <ul className="flex flex-wrap gap-2">
                {done.deviceIds.map((id, i) => (
                  <li key={id}>
                    <Link
                      to="/inventory/devices/$deviceId"
                      params={{ deviceId: id }}
                      className="text-accent hover:underline"
                    >
                      {shownNames[i] ?? 'device'}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={`How many (of ${left} left)`} htmlFor="in-qty">
                <Input
                  id="in-qty"
                  type="number"
                  min={1}
                  max={left}
                  value={qty}
                  onChange={(e) => setQty(Math.min(left, Math.max(1, Number(e.target.value) || 1)))}
                />
              </Field>
              {line.becomesDevice ? (
                <>
                  <Field label="Device status" htmlFor="in-status">
                    <Select
                      id="in-status"
                      value={status}
                      onChange={(e) => setStatus(e.target.value as 'active' | 'planned')}
                    >
                      <option value="active">Active (in service)</option>
                      <option value="planned">Planned (not live yet)</option>
                    </Select>
                  </Field>
                  <div />
                  <Field label="Room" htmlFor="in-room">
                    <Select id="in-room" value={roomId} onChange={(e) => setRoom(e.target.value)}>
                      <option value="">—</option>
                      {(rooms.data ?? []).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Rack" htmlFor="in-rack">
                    <Select id="in-rack" value={rackId} onChange={(e) => setRack(e.target.value)}>
                      <option value="">—</option>
                      {(racks.data ?? []).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {qty === 1 && rackId ? (
                    <Field label="Rack U (bottom)" htmlFor="in-u">
                      <Input
                        id="in-u"
                        type="number"
                        min={1}
                        value={rackU}
                        onChange={(e) => setRackU(e.target.value)}
                      />
                    </Field>
                  ) : null}
                </>
              ) : null}
            </div>
            {line.becomesDevice ? (
              <Field label="Device names">
                <div className="grid gap-2 sm:grid-cols-2">
                  {shownNames.map((n, i) => (
                    <Input
                      key={i}
                      aria-label={`Name of device ${i + 1}`}
                      value={n}
                      onChange={(e) => {
                        const next = [...(names ?? suggested)];
                        next[i] = e.target.value;
                        setNames(next);
                      }}
                    />
                  ))}
                </div>
              </Field>
            ) : null}
            {rest > 0 ? (
              <fieldset className="space-y-1.5 text-sm">
                <legend className="mb-1 text-xs font-medium text-muted">The other {rest}</legend>
                <label className="flex items-center gap-2">
                  <input type="radio" checked={leftovers === 'keep'} onChange={() => setLeftovers('keep')} />{' '}
                  Keep on this line to install later
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    checked={leftovers === 'spares'}
                    onChange={() => setLeftovers('spares')}
                  />{' '}
                  Move to Spares
                </label>
                {leftovers === 'spares' ? (
                  <Input
                    aria-label="Spares location"
                    placeholder="Where they're kept (optional)"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                  />
                ) : null}
              </fieldset>
            ) : null}
            <ErrorBox error={install.error ? errorMessage(install.error) : null} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FromBuildDialog({ d, onClose }: { d: ProjectDetail; onClose: () => void }) {
  const siteId = useSiteId();
  const builds = useBuilds(siteId);
  const [buildId, setBuildId] = useState('');
  const linked = d.builds.some((b) => b.id === buildId);
  const [mode, setMode] = useState<'replace' | 'append'>('replace');
  const send = useProjectMutation(() =>
    api.post<{ added: number; removed: number }>(`/projects/${d.project.id}/from-build`, { buildId, mode }),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Add from a build"
        description="Each part of the build becomes a planned BOM line, priced at the catalog's latest price."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!buildId || send.isPending}
              onClick={() => send.mutate(undefined, { onSuccess: onClose })}
            >
              Add lines
            </Button>
          </>
        }
      >
        <Field label="Build" htmlFor="fb-build">
          <Select id="fb-build" value={buildId} onChange={(e) => setBuildId(e.target.value)}>
            <option value="">Choose a build…</option>
            {(builds.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.itemCount} parts)
              </option>
            ))}
          </Select>
        </Field>
        {linked ? (
          <fieldset className="mt-3 space-y-1.5 text-sm">
            <legend className="mb-1 text-xs font-medium text-muted">This build was added before</legend>
            <label className="flex items-center gap-2">
              <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} /> Replace
              its still-planned lines (ordered or installed lines are kept)
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} /> Add its
              lines again
            </label>
          </fieldset>
        ) : null}
        <ErrorBox error={send.error ? errorMessage(send.error) : null} />
      </DialogContent>
    </Dialog>
  );
}
