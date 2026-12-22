/**
 * Build → Part Picker (§6.2). A build is a list of catalog parts with quantities and where they
 * go; the server runs the compatibility engine on every change and returns live totals and
 * findings. Upgrade builds start from what's owned and are checked against it.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  Boxes,
  Columns3,
  Copy,
  FileDown,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  Send,
  Settings2,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  catalogCategories,
  categoryLabel,
  formatLength,
  formatMoney,
  formatWeight,
  type BuildReport,
  type UnitSystem,
  displayToMm,
  lengthUnitLabel,
  mmToDisplay,
  round,
  type Build,
  type BuildKind,
  type BuildLine,
  type BuildListItem,
  type CatalogListItem,
  type CompatFix,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import { PrintDialog } from '@/components/common/PrintDialog';
import { useBuildReport, useBuilds, useDevices, useRacks, useRooms, useVlans } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { EmptyState, ErrorBox, Field, PageHeader } from '@/components/common/common';
import { CatalogPicker, ItemBadges, useCatalogMutation } from './CatalogDialogs';
import { SendToProjectDialog } from './projects/SendToProject';
import { CompareBuildsDialog, FindingsPanel, SizingDialog, TotalsPanel, UpgradePanel } from './BuildPanels';
import { SaveTemplateButton } from '@/components/common/SaveTemplateButton';
import { specSummary } from './specs';
import { withBase } from '@/lib/base';

export default function PartPickerPage() {
  const siteId = useSiteId();
  const { can } = useApp();
  const [url, setUrl] = useUrlState();
  const builds = useBuilds(siteId);
  const list = useMemo(() => builds.data ?? [], [builds.data]);
  const buildId = String(url.build ?? '') || list[0]?.id;
  const [dialog, setDialog] = useState<'new' | 'compare' | null>(null);

  return (
    <div>
      <div className="print:hidden">
        <PageHeader
          title="Part Picker"
          icon={Boxes}
          description="Plan a purchase: pick parts, see live cost, power, PoE, ports and rack totals, and get plain-English compatibility checks."
          actions={
            <>
              <Button variant="secondary" disabled={list.length < 2} onClick={() => setDialog('compare')}>
                <Columns3 /> Compare builds
              </Button>
              {can('editor') ? (
                <Button onClick={() => setDialog('new')}>
                  <Plus /> New build
                </Button>
              ) : null}
            </>
          }
        />
      </div>
      {builds.isLoading ? (
        <Spinner />
      ) : !list.length ? (
        <EmptyState title="No builds yet" icon={Boxes}>
          A build is a shopping list that checks itself. Start a design from scratch, or an upgrade that
          starts from what you own.
        </EmptyState>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[220px_1fr]">
          <nav aria-label="Builds" className="space-y-1.5 print:hidden">
            {list.map((b) => (
              <button
                key={b.id}
                onClick={() => setUrl({ build: b.id }, false)}
                className={cn(
                  'w-full rounded-lg border px-3 py-2 text-left hover:bg-panel-2',
                  b.id === buildId ? 'border-accent bg-panel-2' : 'border-border bg-panel',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{b.name}</span>
                  {b.kind === 'upgrade' ? <Badge tone="info">upgrade</Badge> : null}
                </div>
                <div className="text-xs text-muted">
                  {b.itemCount} parts · <BuildCost b={b} />
                </div>
              </button>
            ))}
          </nav>
          {buildId ? <BuildEditor key={buildId} buildId={buildId} /> : null}
        </div>
      )}
      {dialog === 'new' ? (
        <BuildDialog
          build={null}
          onClose={() => setDialog(null)}
          onSaved={(id) => setUrl({ build: id }, false)}
        />
      ) : null}
      {dialog === 'compare' ? <CompareBuildsDialog builds={list} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

function BuildCost({ b }: { b: BuildListItem }) {
  const { display } = useApp();
  return <>{formatMoney(b.costCents, display?.currency)}</>;
}

type Panel =
  | { kind: 'pick'; category?: string }
  | { kind: 'line'; id: string }
  | { kind: 'settings' }
  | { kind: 'sizing' }
  | { kind: 'delete' }
  | { kind: 'send' }
  | { kind: 'print' }
  | null;

function BuildEditor({ buildId }: { buildId: string }) {
  const { can, display, units } = useApp();
  const editable = can('editor');
  const navigate = useNavigate();
  const [, setUrl] = useUrlState();
  const report = useBuildReport(buildId);
  const [panel, setPanel] = useState<Panel>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    document.getElementById(`line-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(() => setFocus(null), 1800);
    return () => clearTimeout(t);
  }, [focus]);

  const addLine = useCatalogMutation((item: CatalogListItem) =>
    api.post<{ id: string }>('/build-items', { buildId, catalogItemId: item.id, qty: 1 }),
  );
  const setQty = useCatalogMutation(({ id, qty }: { id: string; qty: number }) =>
    api.patch(`/build-items/${id}`, { qty }),
  );
  const removeLine = useCatalogMutation((id: string) => api.del(`/build-items/${id}`));
  const clone = useCatalogMutation(() => api.post<Build>(`/builds/${buildId}/clone`, {}));

  if (report.isLoading || !report.data) return report.error ? <ErrorBox error={report.error} /> : <Spinner />;
  const r = report.data;
  const b = r.build;
  const cur = display?.currency;

  const groups = new Map<string, BuildLine[]>();
  for (const l of r.lines) {
    const g = catalogCategories.get(l.item.category)?.group ?? 'Other';
    groups.set(g, [...(groups.get(g) ?? []), l]);
  }
  const GROUPS = ['Network', 'Compute & storage', 'Cabling', 'Rack & power', 'Smart home & cameras', 'Other'];

  const onFix = (fix: CompatFix) => {
    if (fix.kind === 'add') setPanel({ kind: 'pick', category: fix.category });
    else if (fix.kind === 'edit') setPanel({ kind: 'line', id: fix.itemId });
    else void navigate({ to: fix.href });
  };

  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            {b.name}
            <Badge tone={b.kind === 'upgrade' ? 'info' : 'neutral'}>{b.kind}</Badge>
          </h2>
          {b.notes ? <p className="mt-1 max-w-2xl text-sm text-muted">{b.notes}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button variant="secondary" onClick={() => setPanel({ kind: 'sizing' })}>
            <Wand2 /> Sizing assistant
          </Button>
          <SaveTemplateButton kind="build" sourceId={b.id} defaultName={b.name} size="default" />
          {editable ? (
            <Button onClick={() => setPanel({ kind: 'pick' })}>
              <Plus /> Add part
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger asChild>
              <Button variant="secondary" size="icon" aria-label="Build actions">
                <MoreHorizontal />
              </Button>
            </MenuTrigger>
            <MenuContent>
              {editable ? (
                <>
                  <MenuItem onSelect={() => setPanel({ kind: 'settings' })}>
                    <Settings2 /> Name, notes & checks
                  </MenuItem>
                  <MenuItem onSelect={() => setPanel({ kind: 'send' })}>
                    <Send /> Send to a project as BOM
                  </MenuItem>
                  <MenuItem
                    onSelect={() =>
                      clone.mutate(undefined, { onSuccess: (c) => setUrl({ build: c.id }, false) })
                    }
                  >
                    <Copy /> Clone
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem asChild>
                <a href={withBase(`/api/v1/builds/${b.id}/export?format=md`)} download>
                  <FileDown /> Export Markdown
                </a>
              </MenuItem>
              <MenuItem asChild>
                <a href={withBase(`/api/v1/builds/${b.id}/export?format=csv`)} download>
                  <FileDown /> Export CSV
                </a>
              </MenuItem>
              <MenuItem onSelect={() => setPanel({ kind: 'print' })}>
                <Printer /> Print to PDF…
              </MenuItem>
              <MenuItem onSelect={() => setTimeout(() => window.print(), 50)}>
                <Printer /> Browser print
              </MenuItem>
              {editable ? (
                <>
                  <MenuSeparator />
                  <MenuItem className="text-danger" onSelect={() => setPanel({ kind: 'delete' })}>
                    <Trash2 /> Delete build
                  </MenuItem>
                </>
              ) : null}
            </MenuContent>
          </Menu>
        </div>
      </div>
      <ErrorBox
        error={
          addLine.error || setQty.error || removeLine.error || clone.error
            ? errorMessage(addLine.error ?? setQty.error ?? removeLine.error ?? clone.error)
            : null
        }
      />
      <div className="grid gap-5 2xl:grid-cols-[1fr_400px] print:block">
        <div className="space-y-4">
          {!r.lines.length ? (
            <EmptyState title="No parts yet" icon={Boxes}>
              Add parts from the catalog, or open the sizing assistant for a starting point.
            </EmptyState>
          ) : null}
          {GROUPS.filter((g) => groups.has(g)).map((g) => (
            <Card key={g}>
              <CardHeader title={g} />
              <ul className="divide-y divide-border/60">
                {groups.get(g)!.map((l) => (
                  <li
                    key={l.id}
                    id={`line-${l.id}`}
                    className={cn(
                      'grid grid-cols-[1fr_auto] items-start gap-3 px-4 py-2.5 transition-colors sm:grid-cols-[1fr_90px_110px_auto]',
                      focus === l.id && 'bg-accent/10',
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        {l.item.name}
                        <ItemBadges item={{ isGeneric: false, verifySpecs: l.item.verifySpecs }} />
                      </div>
                      <div className="truncate text-xs text-muted">
                        {categoryLabel(l.item.category)} ·{' '}
                        {specSummary(l.item.category, l.item.specs, units, 3) || 'no specs'}
                      </div>
                      <LinePlacement line={l} />
                    </div>
                    <div className="print:hidden">
                      <Input
                        aria-label={`Quantity of ${l.item.name}`}
                        type="number"
                        min={1}
                        max={999}
                        disabled={!editable}
                        defaultValue={l.qty}
                        key={l.qty}
                        onBlur={(e) => {
                          const qty = Math.max(1, Math.min(999, Math.round(Number(e.target.value) || 1)));
                          if (qty !== l.qty) setQty.mutate({ id: l.id, qty });
                        }}
                        className="h-8"
                      />
                    </div>
                    <div className="hidden text-right text-sm tabular-nums sm:block">
                      <span className="hidden print:inline">{l.qty} × </span>
                      {formatMoney(l.unitPriceCents == null ? null : l.unitPriceCents * l.qty, cur)}
                      {l.qty > 1 && l.unitPriceCents != null ? (
                        <div className="text-[11px] text-muted">
                          {formatMoney(l.unitPriceCents, cur)} each
                        </div>
                      ) : null}
                    </div>
                    {editable ? (
                      <div className="flex gap-0.5 print:hidden">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Edit ${l.item.name}`}
                          onClick={() => setPanel({ kind: 'line', id: l.id })}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove ${l.item.name}`}
                          onClick={() => removeLine.mutate(l.id)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Card>
          ))}
          {r.lines.some((l) => l.item.category === 'cable') ? (
            <p className="text-xs text-muted">
              Cable runs use the length on each line ({lengthUnitLabel(units)}). Routed lengths are in the
              Floor Planner&apos;s materials take-off, which can send them to a project BOM.
            </p>
          ) : null}
        </div>
        <div className="space-y-4 print:mt-4 print:break-inside-avoid">
          <FindingsPanel report={r} onFix={onFix} onFocus={setFocus} />
          <TotalsPanel totals={r.totals} projects={r.projects} />
          {b.kind === 'upgrade' ? <UpgradePanel report={r} /> : null}
        </div>
      </div>

      {panel?.kind === 'pick' ? (
        <CatalogPicker
          category={panel.category}
          title={panel.category ? `Add: ${categoryLabel(panel.category)}` : undefined}
          onClose={() => setPanel(null)}
          onPick={(item) =>
            addLine.mutate(item, {
              onSuccess: (row) => {
                setPanel(null);
                setFocus(row.id);
              },
            })
          }
        />
      ) : null}
      {panel?.kind === 'line'
        ? (() => {
            const line = r.lines.find((l) => l.id === panel.id);
            return line ? <LineDialog line={line} kind={b.kind} onClose={() => setPanel(null)} /> : null;
          })()
        : null}
      {panel?.kind === 'settings' ? <BuildDialog build={b} onClose={() => setPanel(null)} /> : null}
      {panel?.kind === 'sizing' ? (
        <SizingDialog
          onClose={() => setPanel(null)}
          onFind={(category) => setPanel({ kind: 'pick', category })}
        />
      ) : null}
      {panel?.kind === 'print' && report.data ? (
        <PrintDialog
          title={b.name}
          subtitle="Build report"
          source={{ kind: 'table', table: () => buildTable(report.data!, units) }}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel?.kind === 'send' ? <SendToProjectDialog build={b} onClose={() => setPanel(null)} /> : null}
      {panel?.kind === 'delete' ? (
        <DeleteBuildDialog
          build={b}
          onClose={() => setPanel(null)}
          onDeleted={() => setUrl({ build: undefined }, false)}
        />
      ) : null}
    </div>
  );
}

/** Room / rack / VLAN / replaces chips under a line. */
function LinePlacement({ line }: { line: BuildLine }) {
  const siteId = useSiteId();
  const { units } = useApp();
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const vlans = useVlans(siteId);
  const devices = useDevices(siteId);
  const chips: string[] = [];
  if (line.roomId) chips.push(`Room: ${rooms.data?.find((x) => x.id === line.roomId)?.name ?? '…'}`);
  if (line.rackId) chips.push(`Rack: ${racks.data?.find((x) => x.id === line.rackId)?.name ?? '…'}`);
  if (line.vlanId) {
    const v = vlans.data?.find((x) => x.id === line.vlanId);
    chips.push(`VLAN ${v ? `${v.vid} ${v.name}` : '…'}`);
  }
  if (line.lengthMm) chips.push(`Run: ${formatLength(line.lengthMm, units)}`);
  if (line.replacesDeviceId)
    chips.push(`Replaces ${devices.data?.find((x) => x.id === line.replacesDeviceId)?.name ?? '…'}`);
  if (!chips.length && !line.notes) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {chips.map((c) => (
        <Badge key={c}>{c}</Badge>
      ))}
      {line.notes ? <span className="text-xs text-muted">{line.notes}</span> : null}
    </div>
  );
}

function LineDialog({ line, kind, onClose }: { line: BuildLine; kind: BuildKind; onClose: () => void }) {
  const siteId = useSiteId();
  const { units } = useApp();
  const rooms = useRooms(siteId);
  const racks = useRacks(siteId);
  const vlans = useVlans(siteId);
  const devices = useDevices(siteId);
  const [roomId, setRoomId] = useState(line.roomId ?? '');
  const [rackId, setRackId] = useState(line.rackId ?? '');
  const [vlanId, setVlanId] = useState(line.vlanId ?? '');
  const [replaces, setReplaces] = useState(line.replacesDeviceId ?? '');
  const [length, setLength] = useState(
    line.lengthMm ? String(round(mmToDisplay(line.lengthMm, units), 1)) : '',
  );
  const [notes, setNotes] = useState(line.notes ?? '');
  const isCable = line.item.category === 'cable';
  const save = useCatalogMutation(() =>
    api.patch(`/build-items/${line.id}`, {
      roomId: roomId || null,
      rackId: rackId || null,
      vlanId: vlanId || null,
      replacesDeviceId: replaces || null,
      lengthMm: length.trim() && Number(length) > 0 ? displayToMm(Number(length), units) : null,
      notes: notes.trim() || null,
    }),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={line.item.name}
        description="Where it goes. Rack, VLAN and length feed the rack-fit, cloud/VLAN and cable checks."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Room" htmlFor="ln-room">
            <Select id="ln-room" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">—</option>
              {rooms.data?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Rack" htmlFor="ln-rack">
            <Select id="ln-rack" value={rackId} onChange={(e) => setRackId(e.target.value)}>
              <option value="">—</option>
              {racks.data?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} ({x.uHeight}U)
                </option>
              ))}
            </Select>
          </Field>
          <Field label="VLAN" htmlFor="ln-vlan">
            <Select id="ln-vlan" value={vlanId} onChange={(e) => setVlanId(e.target.value)}>
              <option value="">—</option>
              {vlans.data?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.vid} {x.name}
                </option>
              ))}
            </Select>
          </Field>
          {isCable ? (
            <Field
              label={`Run length (${lengthUnitLabel(units)})`}
              htmlFor="ln-len"
              hint="Overrides the item's length"
            >
              <Input
                id="ln-len"
                inputMode="decimal"
                value={length}
                onChange={(e) => setLength(e.target.value)}
              />
            </Field>
          ) : null}
          {kind === 'upgrade' ? (
            <Field label="Replaces" htmlFor="ln-repl" hint="The owned device this takes over from">
              <Select id="ln-repl" value={replaces} onChange={(e) => setReplaces(e.target.value)}>
                <option value="">— nothing —</option>
                {devices.data
                  ?.filter((d) => d.status === 'active')
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </Select>
            </Field>
          ) : null}
          <Field label="Notes" htmlFor="ln-notes" className="sm:col-span-2">
            <Textarea id="ln-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <ErrorBox error={save.error ? errorMessage(save.error) : null} />
      </DialogContent>
    </Dialog>
  );
}

function BuildDialog({
  build,
  onClose,
  onSaved,
}: {
  build: Build | null;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const siteId = useSiteId();
  const [name, setName] = useState(build?.name ?? '');
  const [kind, setKind] = useState<BuildKind>(build?.kind ?? 'design');
  const [notes, setNotes] = useState(build?.notes ?? '');
  const [runtime, setRuntime] = useState(String(build?.options?.upsRuntimeTargetMin ?? 10));
  const [poeWarn, setPoeWarn] = useState(String(build?.options?.poeWarnPct ?? 80));
  const save = useCatalogMutation(() => {
    const body = {
      name: name.trim(),
      notes: notes.trim() || null,
      options: { upsRuntimeTargetMin: Number(runtime) || 0, poeWarnPct: Number(poeWarn) || 80 },
    };
    return build
      ? api.patch<Build>(`/builds/${build.id}`, body)
      : api.post<Build>('/builds', { siteId, kind, ...body });
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={build ? 'Build settings' : 'New build'}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || save.isPending}
              onClick={() =>
                save.mutate(undefined, {
                  onSuccess: (b) => {
                    onSaved?.(b.id);
                    onClose();
                  },
                })
              }
            >
              {build ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3">
          <Field label="Name" htmlFor="bd-name">
            <Input id="bd-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {!build ? (
            <Field
              label="Kind"
              htmlFor="bd-kind"
              hint="An upgrade is checked against the devices you own; mark which ones each part replaces."
            >
              <Select id="bd-kind" value={kind} onChange={(e) => setKind(e.target.value as BuildKind)}>
                <option value="design">Design from scratch</option>
                <option value="upgrade">Upgrade what I own</option>
              </Select>
            </Field>
          ) : null}
          <Field label="Notes" htmlFor="bd-notes">
            <Textarea id="bd-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="UPS runtime target (min)" htmlFor="bd-rt">
              <Input
                id="bd-rt"
                type="number"
                min={0}
                value={runtime}
                onChange={(e) => setRuntime(e.target.value)}
              />
            </Field>
            <Field label="Warn above PoE use (%)" htmlFor="bd-poe">
              <Input
                id="bd-poe"
                type="number"
                min={10}
                max={100}
                value={poeWarn}
                onChange={(e) => setPoeWarn(e.target.value)}
              />
            </Field>
          </div>
        </div>
        <ErrorBox error={save.error ? errorMessage(save.error) : null} />
      </DialogContent>
    </Dialog>
  );
}

function DeleteBuildDialog({
  build,
  onClose,
  onDeleted,
}: {
  build: Build;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const del = useCatalogMutation(() => api.del(`/builds/${build.id}`));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Delete “${build.name}”?`}
        description="The build and its lines go; catalog items stay. This is recorded in the audit log."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={del.isPending}
              onClick={() =>
                del.mutate(undefined, {
                  onSuccess: () => {
                    onDeleted();
                    onClose();
                  },
                })
              }
            >
              Delete
            </Button>
          </>
        }
      >
        <ErrorBox error={del.error ? errorMessage(del.error) : null} />
      </DialogContent>
    </Dialog>
  );
}

/** The build as a printable table: one row per line, totals in the footer. */
function buildTable(r: BuildReport, units: UnitSystem) {
  const money = (c: number | null) => (c == null ? '—' : formatMoney(c));
  const t = r.totals;
  return {
    columns: [
      { label: 'Item', width: 4, align: 'left' as const },
      { label: 'Category', width: 2, align: 'left' as const },
      { label: 'Qty', width: 1, align: 'right' as const },
      { label: 'Each', width: 1.5, align: 'right' as const },
      { label: 'Line', width: 1.5, align: 'right' as const },
    ],
    rows: r.lines.map((l) => [
      [l.item.vendor, l.item.name].filter(Boolean).join(' '),
      categoryLabel(l.item.category),
      String(l.qty),
      money(l.unitPriceCents),
      money(l.unitPriceCents == null ? null : l.unitPriceCents * l.qty),
    ]),
    footer: [['Total', '', '', '', `${formatMoney(t.costCents)}${t.unpricedLines ? ' +' : ''}`]],
    notes: [
      t.unpricedLines ? `${t.unpricedLines} line(s) have no price; the total is a lower bound.` : '',
      `Power ${Math.round(t.powerIdleW)}–${Math.round(t.powerMaxW)} W · ${t.rackU}U · ${formatWeight(t.weightG, units)}`,
      r.findings.length ? `${r.findings.length} compatibility note(s) — see the Part Picker.` : '',
    ].filter(Boolean),
  };
}
