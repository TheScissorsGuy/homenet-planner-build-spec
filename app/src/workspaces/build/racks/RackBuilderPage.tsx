/**
 * Rack Builder (§6.5): front/rear elevations with a side (depth) view, drag-and-drop from
 * inventory, a build, the catalog or the accessory shelf, live U/weight/power/heat totals and fit
 * checks, an inspector for the selection with the patch panel mapper, and SVG/PNG/PDF export.
 *
 * Every drop goes to the server, which refuses collisions; the ghost turns red before you let go
 * when the shared fit check (the same code the server runs) says it won't fit.
 */
import { useMemo, useRef, useState, type DragEvent, type PointerEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { PrintDialog } from '@/components/common/PrintDialog';
import { AlertTriangle, Download, FileDown, Plus, Printer, Server, Trash2 } from 'lucide-react';
import {
  RACK_ITEM_DEFAULTS,
  RACK_ITEM_KINDS,
  RACK_ITEM_LABELS,
  canPlace,
  displayToGrams,
  displayToMm,
  gramsToDisplay,
  lengthUnitLabel,
  mmToDisplay,
  round,
  formatLength,
  formatWeight,
  type Device,
  type RackElevation,
  type RackElevationOccupant,
  type RackItemKind,
  type RackOccupant,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp, useSiteId } from '@/lib/app-state';
import {
  OPS_KEYS,
  useApiMutation,
  useBuildReport,
  useBuilds,
  useCatalog,
  useDevices,
  useRackElevation,
  useRacks,
  useRooms,
} from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DeviceIcon, EmptyState, ErrorBox, Field, PageHeader, typeLabel } from '@/components/common/common';
import { download, printSvg, slug, svgToPng } from '../../network/map/exporting';
import { PatchPanelMapper } from '../../inventory/cabling/PatchPanelMapper';
import { SaveTemplateButton } from '@/components/common/SaveTemplateButton';
import {
  FACE_W,
  RACK_PALETTES,
  RackSvg,
  exportRackSvg,
  faceX,
  rackSize,
  uAt,
  type Face,
  type Ghost,
} from './RackSvg';

/** What's being dragged. Drag events can't read their data until the drop, so it's kept here too. */
type DragItem =
  | { kind: 'device'; id: string; units: number; depthMm: number | null; name: string }
  | { kind: 'catalog'; id: string; units: number; depthMm: number | null; name: string }
  | { kind: 'accessory'; itemKind: RackItemKind; units: number; name: string }
  | { kind: 'item'; id: string; units: number; depthMm: number | null; name: string };
const MIME = 'application/x-homenet-rack';
let dragging: DragItem | null = null;

function startDrag(e: DragEvent, item: DragItem) {
  dragging = item;
  e.dataTransfer.setData(MIME, JSON.stringify(item));
  e.dataTransfer.effectAllowed = 'copyMove';
}

export default function RackBuilderPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const racks = useRacks(siteId);
  const rackId = String(url.rack ?? racks.data?.[0]?.id ?? '');
  const q = useRackElevation(rackId || undefined);
  const [newRack, setNewRack] = useState(false);
  const { can } = useApp();

  return (
    <div>
      <PageHeader
        title="Rack Builder"
        icon={Server}
        description="Lay out each rack front and rear, check it fits (height, depth, weight), see its power and heat, and map patch panels to wall jacks and switch ports."
        actions={
          <>
            {racks.data?.length ? (
              <Select
                aria-label="Rack"
                className="h-9 w-56"
                value={rackId}
                onChange={(e) => setUrl({ rack: e.target.value, sel: undefined })}
              >
                {racks.data.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.uHeight}U)
                  </option>
                ))}
              </Select>
            ) : null}
            {can('editor') ? (
              <Button variant="secondary" onClick={() => setNewRack(true)}>
                <Plus /> New rack
              </Button>
            ) : null}
            {q.data ? (
              <SaveTemplateButton
                kind="rack"
                sourceId={q.data.rack.id}
                defaultName={`${q.data.rack.uHeight}U rack`}
                size="default"
              />
            ) : null}
            {q.data ? <ExportMenu e={q.data} /> : null}
          </>
        }
      />
      <ErrorBox error={racks.error ?? q.error} />
      {racks.data && !racks.data.length ? (
        <EmptyState title="No racks yet" icon={Server}>
          Add one to start laying it out.
        </EmptyState>
      ) : !q.data ? (
        <Spinner />
      ) : (
        <Builder e={q.data} />
      )}
      {newRack ? (
        <NewRackDialog onClose={() => setNewRack(false)} onCreated={(id) => setUrl({ rack: id })} />
      ) : null}
    </div>
  );
}

function Builder({ e }: { e: RackElevation }) {
  const { can, units, display } = useApp();
  const [url, setUrl] = useUrlState();
  const selId = url.sel ? String(url.sel) : null;
  const sel = e.occupants.find((o) => o.id === selId) ?? null;
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const svgWrap = useRef<HTMLDivElement>(null);
  const theme = display?.theme ?? 'dark';
  const palette = RACK_PALETTES[theme];
  const t = e.analysis.totals;

  const place = useApiMutation(async (v: { item: DragItem; u: number; face: Face }) => {
    const { item, u, face } = v;
    if (item.kind === 'device' || item.kind === 'catalog')
      return api.post('/racks/place', {
        rackId: e.rack.id,
        rackU: u,
        rackFace: face,
        ...(item.kind === 'device' ? { deviceId: item.id } : { catalogItemId: item.id }),
      });
    if (item.kind === 'item') return api.patch(`/rack-items/${item.id}`, { rackU: u, rackFace: face });
    return api.post('/rack-items', {
      siteId: e.rack.siteId,
      rackId: e.rack.id,
      kind: item.itemKind,
      rackU: u,
      rackUnits: item.units,
      rackFace: face,
    });
  }, OPS_KEYS);

  /** Where a drag at this point would land, and whether it fits there. */
  const target = (ev: DragEvent): Ghost | null => {
    const box = svgWrap.current?.querySelector('svg')?.getBoundingClientRect();
    if (!box || !dragging) return null;
    const x = ev.clientX - box.left;
    const y = ev.clientY - box.top;
    const face: Face | null =
      x >= faceX('front') && x <= faceX('front') + FACE_W
        ? 'front'
        : x >= faceX('rear') && x <= faceX('rear') + FACE_W
          ? 'rear'
          : null;
    if (!face) return null;
    const top = uAt(e.rack.uHeight, y);
    const u = Math.max(1, top - dragging.units + 1);
    const cand: RackOccupant = {
      id: 'id' in dragging ? dragging.id : 'new',
      kind: dragging.kind === 'item' || dragging.kind === 'accessory' ? 'item' : 'device',
      name: dragging.name,
      u,
      units: dragging.units,
      face,
      depthMm:
        dragging.kind === 'accessory' ? RACK_ITEM_DEFAULTS[dragging.itemKind].depthMm : dragging.depthMm,
      weightG: null,
      powerIdleW: null,
      powerMaxW: null,
    };
    const issues = canPlace({ ...e.rack, maxWeightG: null }, e.occupants, cand);
    return { face, u, units: dragging.units, ok: issues.length === 0 };
  };

  const onPick = (o: RackElevationOccupant, ev: PointerEvent) => {
    ev.stopPropagation();
    setUrl({ sel: o.id }, true);
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2" data-testid="rack-totals">
          <Stat label="Space" value={`${t.uUsed} / ${t.uHeight} U`} sub={`${t.uFree} U free`} />
          <Stat
            label="Weight"
            value={formatWeight(t.weightG, units)}
            sub={
              t.maxWeightG
                ? `of ${formatWeight(t.maxWeightG, units)}${t.unknownWeight ? ` · ${t.unknownWeight} unknown` : ''}`
                : t.unknownWeight
                  ? `${t.unknownWeight} unknown`
                  : 'no rating set'
            }
            bad={t.maxWeightG != null && t.weightG > t.maxWeightG}
          />
          <Stat label="Power" value={`${t.powerIdleW} W`} sub={`up to ${t.powerMaxW} W`} />
          <Stat label="Heat" value={`${t.btuHrIdle} BTU/hr`} sub={`up to ${t.btuHrMax} BTU/hr`} />
          <Stat label="Depth" value={formatLength(e.rack.depthMm, units, 'short')} sub="mounting depth" />
        </div>
        {e.analysis.issues.length ? (
          <Card className="border-danger/40" data-testid="rack-issues">
            <ul className="space-y-1 p-3 text-sm">
              {e.analysis.issues.map((i, n) => (
                <li key={n} className="flex items-start gap-2 text-danger">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {i.message}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        <ErrorBox error={place.error ? new Error(errorMessage(place.error)) : null} />
        <Card className="overflow-x-auto p-3">
          <div
            ref={svgWrap}
            data-testid="rack-elevation"
            style={{ width: rackSize(e.rack.uHeight).w }}
            onPointerDown={() => setUrl({ sel: undefined }, true)}
            onDragOver={(ev) => {
              if (!ev.dataTransfer.types.includes(MIME)) return;
              ev.preventDefault();
              const g = target(ev);
              setGhost(g);
              ev.dataTransfer.dropEffect = g?.ok ? 'move' : 'none';
            }}
            onDragLeave={() => setGhost(null)}
            onDrop={(ev) => {
              const raw = ev.dataTransfer.getData(MIME);
              const g = target(ev);
              setGhost(null);
              dragging = null;
              if (!raw || !g) return;
              ev.preventDefault();
              place.mutate({ item: JSON.parse(raw) as DragItem, u: g.u, face: g.face });
            }}
          >
            <RackSvg
              e={e}
              p={palette}
              units={units}
              selectedId={selId}
              ghost={ghost}
              interactive={can('editor')}
              onSelect={onPick}
            />
          </div>
          {can('editor') ? (
            <p className="mt-2 text-xs text-muted">
              Drag things from the palette onto the front or rear. Drag the name of the selected item in the
              inspector to move it. Planned gear is amber; dashed outlines are deep gear mounted on the other
              face.
            </p>
          ) : null}
        </Card>
        {sel?.deviceType === 'patch_panel' ? (
          <Card>
            <CardHeader
              title="Patch panel map"
              action={
                <Link to="/inventory/cabling" className="text-xs text-accent">
                  Cabling
                </Link>
              }
            />
            <div className="p-3">
              <PatchPanelMapper panelId={sel.id} />
            </div>
          </Card>
        ) : null}
      </div>
      <div className="space-y-4">
        {sel ? <Inspector e={e} o={sel} onClose={() => setUrl({ sel: undefined }, true)} /> : null}
        {can('editor') ? <Palette e={e} /> : null}
      </div>
    </div>
  );
}

function Stat({ label, value, sub, bad }: { label: string; value: string; sub?: string; bad?: boolean }) {
  return (
    <div
      className={`min-w-32 rounded-lg border bg-panel px-3 py-2 ${bad ? 'border-danger/60' : 'border-border'}`}
    >
      <div className="text-[11px] text-muted uppercase">{label}</div>
      <div className={`text-base font-semibold ${bad ? 'text-danger' : ''}`}>{value}</div>
      {sub ? <div className="text-[11px] text-muted">{sub}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- inspector

function Inspector({ e, o, onClose }: { e: RackElevation; o: RackElevationOccupant; onClose: () => void }) {
  const { can, units } = useApp();
  const remove = useApiMutation(
    () =>
      o.kind === 'item'
        ? api.del(`/rack-items/${o.id}`)
        : api.patch(`/devices/${o.id}`, { rackId: null, rackU: null, rackFace: null }),
    OPS_KEYS,
  );
  const save = useApiMutation(
    (patch: Record<string, unknown>) =>
      o.kind === 'item' ? api.patch(`/rack-items/${o.id}`, patch) : api.patch(`/devices/${o.id}`, patch),
    OPS_KEYS,
  );
  const [depth, setDepth] = useState(
    o.depthMm != null ? String(round(mmToDisplay(o.depthMm, units, 'short'), 1)) : '',
  );
  const [weight, setWeight] = useState(
    o.weightG != null ? String(round(gramsToDisplay(o.weightG, units), 1)) : '',
  );
  const issues = e.analysis.issues.filter((i) => i.ids.includes(o.id));
  const drag: DragItem =
    o.kind === 'item'
      ? { kind: 'item', id: o.id, units: o.units, depthMm: o.depthMm, name: o.name }
      : { kind: 'device', id: o.id, units: o.units, depthMm: o.depthMm, name: o.name };
  return (
    <Card data-testid="rack-inspector">
      <CardHeader
        title={
          <span
            className="flex cursor-grab items-center gap-2"
            draggable={can('editor')}
            onDragStart={(ev) => startDrag(ev, drag)}
          >
            {o.deviceType ? <DeviceIcon type={o.deviceType} className="size-4" /> : null}
            {o.name}
          </span>
        }
        action={
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      />
      <div className="space-y-3 p-3 text-sm">
        <div className="flex flex-wrap gap-1">
          <Badge>
            {o.kind === 'item' ? RACK_ITEM_LABELS[o.itemKind ?? 'other'] : typeLabel(o.deviceType ?? '')}
          </Badge>
          <Badge>
            U{o.u}
            {o.units > 1 ? `–U${o.u + o.units - 1}` : ''} · {o.face}
          </Badge>
          {o.status === 'planned' ? <Badge tone="warn">planned</Badge> : null}
          {o.ports ? (
            <Badge tone="info">
              {o.portsUsed}/{o.ports} ports used
            </Badge>
          ) : null}
        </div>
        {issues.map((i, n) => (
          <p key={n} className="text-danger">
            {i.message}
          </p>
        ))}
        {o.powerIdleW != null || o.powerMaxW != null ? (
          <p className="text-muted">
            Power {o.powerIdleW ?? '?'}–{o.powerMaxW ?? '?'} W
          </p>
        ) : null}
        {can('editor') ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label={`Depth (${lengthUnitLabel(units, 'short')})`} htmlFor="insp-depth">
                <Input
                  id="insp-depth"
                  inputMode="numeric"
                  value={depth}
                  onChange={(ev) => setDepth(ev.target.value)}
                />
              </Field>
              <Field label={`Weight (${units === 'metric' ? 'kg' : 'lb'})`} htmlFor="insp-weight">
                <Input
                  id="insp-weight"
                  inputMode="decimal"
                  value={weight}
                  onChange={(ev) => setWeight(ev.target.value)}
                />
              </Field>
            </div>
            <p className="text-[11px] text-muted">Leave empty to use the catalog's figure.</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={save.isPending}
                onClick={() =>
                  save.mutate({
                    depthMm: depth.trim() ? Math.round(displayToMm(Number(depth), units, 'short')) : null,
                    weightG: weight.trim() ? Math.round(displayToGrams(Number(weight), units)) : null,
                  })
                }
              >
                Save
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => save.mutate({ rackFace: o.face === 'front' ? 'rear' : 'front' })}
              >
                Mount on the {o.face === 'front' ? 'rear' : 'front'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
              >
                <Trash2 /> {o.kind === 'item' ? 'Remove' : 'Take out of rack'}
              </Button>
            </div>
            <ErrorBox error={save.error ?? remove.error} />
          </>
        ) : null}
        {o.kind === 'device' ? (
          <Link to="/inventory/devices/$deviceId" params={{ deviceId: o.id }} className="text-xs text-accent">
            Open device
          </Link>
        ) : null}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- palette

function PaletteRow({ item, icon, sub }: { item: DragItem; icon?: React.ReactNode; sub?: string }) {
  return (
    <li
      draggable
      onDragStart={(ev) => startDrag(ev, item)}
      onDragEnd={() => (dragging = null)}
      className="flex cursor-grab items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-panel-2"
      data-palette={item.name}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{item.name}</span>
      <span className="text-xs text-muted">{sub ?? `${item.units}U`}</span>
    </li>
  );
}

const RACKABLE = new Set([
  'router',
  'firewall',
  'switch',
  'server',
  'nas',
  'hypervisor',
  'ups',
  'pdu',
  'patch_panel',
  'mini_pc',
  'modem',
  'nvr',
]);

function Palette({ e }: { e: RackElevation }) {
  const siteId = useSiteId();
  const devices = useDevices(siteId);
  const [tab, setTab] = useState('inventory');
  const [q, setQ] = useState('');
  const catalog = useCatalog({ q: q || undefined }, tab === 'catalog');
  const builds = useBuilds(siteId);
  const [buildId, setBuildId] = useState('');
  const report = useBuildReport(buildId || undefined);
  const match = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());

  const unracked = useMemo(
    () =>
      (devices.data ?? []).filter(
        (d: Device) => d.status !== 'retired' && !d.rackId && RACKABLE.has(d.type) && match(d.name),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [devices.data, q],
  );
  const rackSpecs = (specs: { uHeight?: number; depthMm?: number }) => ({
    units: typeof specs.uHeight === 'number' ? specs.uHeight : 1,
    depthMm: typeof specs.depthMm === 'number' ? specs.depthMm : null,
  });

  return (
    <Card data-testid="rack-palette">
      <CardHeader title="Add to the rack" />
      <div className="p-3">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-2 w-full">
            <TabsTrigger value="inventory">Inventory</TabsTrigger>
            <TabsTrigger value="accessories">Accessories</TabsTrigger>
            <TabsTrigger value="catalog">Catalog</TabsTrigger>
            <TabsTrigger value="build">Build</TabsTrigger>
          </TabsList>
          {tab !== 'accessories' ? (
            <Input
              className="mb-2 h-8"
              placeholder="Filter…"
              value={q}
              onChange={(ev) => setQ(ev.target.value)}
              aria-label="Filter palette"
            />
          ) : null}
          <TabsContent value="inventory">
            {unracked.length ? (
              <ul className="max-h-96 overflow-y-auto">
                {unracked.map((d) => (
                  <PaletteRow
                    key={d.id}
                    item={{
                      kind: 'device',
                      id: d.id,
                      units: d.rackUnits ?? 1,
                      depthMm: d.depthMm,
                      name: d.name,
                    }}
                    icon={<DeviceIcon type={d.type} className="size-4 text-muted" />}
                    sub={`${d.rackUnits ?? 1}U · ${d.status}`}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Every rack-mountable device is already in a rack.</p>
            )}
          </TabsContent>
          <TabsContent value="accessories">
            <ul>
              {RACK_ITEM_KINDS.map((k) => (
                <PaletteRow
                  key={k}
                  item={{ kind: 'accessory', itemKind: k, units: 1, name: RACK_ITEM_LABELS[k] }}
                />
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-muted">
              Accessories are 1U; change height or depth after dropping by editing it.
            </p>
          </TabsContent>
          <TabsContent value="catalog">
            <ul className="max-h-96 overflow-y-auto">
              {(catalog.data ?? [])
                .filter((c) => typeof c.specs.uHeight === 'number' || c.category === 'rack_accessory')
                .filter((c) => c.specs.accessoryKind !== 'rails')
                .slice(0, 60)
                .map((c) => (
                  <PaletteRow
                    key={c.id}
                    item={{ kind: 'catalog', id: c.id, name: c.name, ...rackSpecs(c.specs) }}
                    sub={`${rackSpecs(c.specs).units}U · new`}
                  />
                ))}
            </ul>
            <p className="mt-2 text-[11px] text-muted">Dropping a catalog item adds a planned device.</p>
          </TabsContent>
          <TabsContent value="build">
            <Select
              className="mb-2 h-8"
              value={buildId}
              onChange={(ev) => setBuildId(ev.target.value)}
              aria-label="Build"
            >
              <option value="">Choose a build…</option>
              {(builds.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
            <ul className="max-h-96 overflow-y-auto">
              {(report.data?.lines ?? [])
                .filter((l) => typeof l.item.specs.uHeight === 'number' && match(l.item.name))
                .map((l) => (
                  <PaletteRow
                    key={l.id}
                    item={{ kind: 'catalog', id: l.item.id, name: l.item.name, ...rackSpecs(l.item.specs) }}
                    sub={`${rackSpecs(l.item.specs).units}U${l.qty > 1 ? ` · ×${l.qty}` : ''}`}
                  />
                ))}
            </ul>
          </TabsContent>
        </Tabs>
        <p className="mt-2 text-[11px] text-muted">
          {e.analysis.freeFront.length
            ? `Free on the front: ${e.analysis.freeFront.map((r) => (r.units > 1 ? `U${r.u}–U${r.u + r.units - 1}` : `U${r.u}`)).join(', ')}`
            : 'The front is full.'}
        </p>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- export and new rack

function ExportMenu({ e }: { e: RackElevation }) {
  // A share link may only read, so server-side PDF printing isn't offered to guests.
  const { units, share } = useApp();
  const name = slug(e.rack.name);
  const [printing, setPrinting] = useState(false);
  return (
    <>
      {printing ? (
        <PrintDialog
          title={e.rack.name}
          subtitle="Rack elevation"
          defaultPaper="tape"
          source={{ kind: 'svg', svg: () => exportRackSvg(e, units) }}
          onClose={() => setPrinting(false)}
        />
      ) : null}
      <Menu>
        <MenuTrigger asChild>
          <Button variant="secondary">
            <Download /> Export
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem
            onSelect={async () => download(`${name}.svg`, await exportRackSvg(e, units), 'image/svg+xml')}
          >
            <FileDown /> SVG
          </MenuItem>
          <MenuItem
            onSelect={async () => download(`${name}.png`, await svgToPng(await exportRackSvg(e, units), 2))}
          >
            <FileDown /> PNG
          </MenuItem>
          {share ? null : (
            <MenuItem onSelect={() => setPrinting(true)}>
              <Printer /> Print to PDF…
            </MenuItem>
          )}
          <MenuItem onSelect={async () => printSvg(await exportRackSvg(e, units), e.rack.name, 'Tabloid')}>
            <Printer /> Browser print
          </MenuItem>
        </MenuContent>
      </Menu>
    </>
  );
}

function NewRackDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const siteId = useSiteId();
  const rooms = useRooms(siteId);
  const { units } = useApp();
  const [name, setName] = useState('');
  const [u, setU] = useState('12');
  const [depth, setDepth] = useState(String(round(mmToDisplay(600, units, 'short'), 1)));
  const [kg, setKg] = useState('');
  const [roomId, setRoomId] = useState('');
  const create = useApiMutation(
    () =>
      api.post<{ id: string }>('/racks', {
        siteId,
        name: name.trim(),
        uHeight: Number(u),
        depthMm: Math.round(displayToMm(Number(depth), units, 'short')),
        maxWeightG: kg ? Math.round(displayToGrams(Number(kg), units)) : null,
        roomId: roomId || null,
      }),
    OPS_KEYS,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="New rack"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!name.trim() || create.isPending}
              onClick={() =>
                create.mutate(undefined, {
                  onSuccess: (r) => {
                    onCreated(r.id);
                    onClose();
                  },
                })
              }
            >
              Create
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="rack-name" className="sm:col-span-2">
            <Input id="rack-name" value={name} onChange={(ev) => setName(ev.target.value)} autoFocus />
          </Field>
          <Field label="Height (U)" htmlFor="rack-u">
            <Input id="rack-u" inputMode="numeric" value={u} onChange={(ev) => setU(ev.target.value)} />
          </Field>
          <Field label={`Mounting depth (${lengthUnitLabel(units, 'short')})`} htmlFor="rack-depth">
            <Input
              id="rack-depth"
              inputMode="numeric"
              value={depth}
              onChange={(ev) => setDepth(ev.target.value)}
            />
          </Field>
          <Field
            label={`Weight rating (${units === 'metric' ? 'kg' : 'lb'})`}
            htmlFor="rack-kg"
            hint="Rack or wall-mount rating; optional."
          >
            <Input id="rack-kg" inputMode="decimal" value={kg} onChange={(ev) => setKg(ev.target.value)} />
          </Field>
          <Field label="Room" htmlFor="rack-room">
            <Select id="rack-room" value={roomId} onChange={(ev) => setRoomId(ev.target.value)}>
              <option value="">—</option>
              {(rooms.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <ErrorBox error={create.error} />
      </DialogContent>
    </Dialog>
  );
}
