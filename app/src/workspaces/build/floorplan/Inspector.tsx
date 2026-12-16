/**
 * Right-hand panel: details and edits for the selection, or the floor itself (heights, trace image,
 * calibration) when nothing is selected. Lengths are shown and typed in the user's units.
 */
import { useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Trash2, Unplug, Upload } from 'lucide-react';
import {
  cableLabel,
  CABLE_TYPES,
  CONDUIT_KINDS,
  dist,
  displayToMm,
  formatLength,
  lengthUnitLabel,
  LINK_STATUSES,
  mmToDisplay,
  OPENING_KINDS,
  polygonArea,
  ROOM_KINDS,
  round,
  WALL_MATERIAL_LABELS,
  WALL_MATERIALS,
  type FloorPlan,
  type LengthScale,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { ErrorBox, typeLabel } from '@/components/common/common';
import { pdfFirstPageToPng } from './trace';
import type { FloorView, Sel } from './model';

type Go = <T>(fn: () => Promise<T>, after?: (r: T) => void) => void;

interface Props {
  plan: FloorPlan;
  v: FloorView;
  siteId: string;
  sel: Sel | null;
  setSel: (s: Sel | null) => void;
  editable: boolean;
  go: Go;
  busy: boolean;
  imageLoaded: boolean;
  onCalibrate: () => void;
}

export function Inspector(props: Props) {
  return (
    <aside
      className="w-72 shrink-0 overflow-y-auto rounded-md border border-border bg-panel p-3 text-sm"
      aria-label="Inspector"
      data-testid="inspector"
    >
      <Body {...props} />
    </aside>
  );
}

function Body(p: Props) {
  const { plan, v, sel, go, editable } = p;
  const { units } = useApp();
  const len = (mm: number | null | undefined, scale: LengthScale = 'long') => formatLength(mm, units, scale);
  const patch = (path: string) => (body: object) => go(() => api.patch(path, body));
  const del = (path: string) =>
    go(
      () => api.del(path),
      () => p.setSel(null),
    );
  if (!sel) return <FloorPanel {...p} />;

  switch (sel.kind) {
    case 'device': {
      const d = plan.devices.find((x) => x.id === sel.id);
      if (!d) return <Gone />;
      const room = plan.rooms.find((r) => r.id === d.roomId);
      const rack = plan.racks.find((r) => r.id === d.rackId);
      const runs = plan.runs.filter((r) => r.a.deviceId === d.id || r.b.deviceId === d.id);
      return (
        <Panel title={d.name} kind={typeLabel(d.type)}>
          <Link
            to="/inventory/devices/$deviceId"
            params={{ deviceId: d.id }}
            className="text-xs text-accent hover:underline"
          >
            Open device page
          </Link>
          <Row label="Room">{room?.name ?? '—'}</Row>
          {rack ? <Row label="Rack">{rack.name} (moves with the rack)</Row> : null}
          {!rack ? (
            <LengthField
              label="Mount height"
              scale="short"
              valueMm={d.mountHeightMm}
              placeholder="default for its type"
              disabled={!editable}
              onCommit={(mountHeightMm) => patch(`/devices/${d.id}`)({ mountHeightMm })}
              allowEmpty
            />
          ) : null}
          <Row label="Ports">
            {d.ports.length} ({d.ports.filter((x) => x.used.length).length} in use)
          </Row>
          <Runs runs={runs} setSel={p.setSel} />
          {editable && !rack ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                go(
                  () => api.post('/floorplan/place', { kind: 'device', id: d.id, clear: true }),
                  () => p.setSel(null),
                )
              }
            >
              <Unplug /> Take off the plan
            </Button>
          ) : null}
        </Panel>
      );
    }
    case 'rack': {
      const r = plan.racks.find((x) => x.id === sel.id);
      if (!r) return <Gone />;
      const inRack = plan.devices.filter((d) => d.rackId === r.id);
      return (
        <Panel title={r.name} kind={`Rack · ${r.uHeight}U`}>
          <Row label="Room">{plan.rooms.find((x) => x.id === r.roomId)?.name ?? '—'}</Row>
          <p className="text-xs text-muted">Cables from devices in this rack start here.</p>
          <ul className="text-xs">
            {inRack.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => p.setSel({ kind: 'device', id: d.id })}
                >
                  {d.name}
                </button>
              </li>
            ))}
          </ul>
          {editable ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                go(
                  () => api.post('/floorplan/place', { kind: 'rack', id: r.id, clear: true }),
                  () => p.setSel(null),
                )
              }
            >
              <Unplug /> Take off the plan
            </Button>
          ) : null}
        </Panel>
      );
    }
    case 'outlet': {
      const o = plan.outlets.find((x) => x.id === sel.id);
      if (!o) return <Gone />;
      return (
        <Panel title={o.label} kind="Outlet">
          <TextField
            label="Label"
            value={o.label}
            disabled={!editable}
            onCommit={(label) => label && patch(`/outlets/${o.id}`)({ label })}
          />
          <Row label="Room">{plan.rooms.find((x) => x.id === o.roomId)?.name ?? '—'}</Row>
          <Row label="Feeds">{plan.devices.find((d) => d.id === o.deviceId)?.name ?? '—'}</Row>
          <p className="text-xs text-muted">
            UPS and PDU outlets, and what plugs in where, are on Inventory → Power.
          </p>
          {editable ? <DeleteButton onClick={() => del(`/outlets/${o.id}`)} /> : null}
        </Panel>
      );
    }
    case 'wall': {
      const w = v.walls.find((x) => x.id === sel.id);
      if (!w) return <Gone />;
      return (
        <Panel title="Wall" kind={WALL_MATERIAL_LABELS[w.material]}>
          <Row label="Length">{len(dist(w.a, w.b))}</Row>
          <Field label="Material">
            <Select
              value={w.material}
              disabled={!editable}
              onChange={(e) => patch(`/walls/${w.id}`)({ material: e.target.value })}
            >
              {WALL_MATERIALS.map((m) => (
                <option key={m} value={m}>
                  {WALL_MATERIAL_LABELS[m]}
                </option>
              ))}
            </Select>
          </Field>
          <LengthField
            label="Thickness"
            scale="short"
            valueMm={w.thicknessMm}
            disabled={!editable}
            onCommit={(thicknessMm) => thicknessMm && patch(`/walls/${w.id}`)({ thicknessMm })}
          />
          <p className="text-xs text-muted">
            Material is used by the Wi-Fi coverage model (Phase 8). Drag the square handles to move an end.
          </p>
          {editable ? <DeleteButton onClick={() => del(`/walls/${w.id}`)} label="Delete wall (Del)" /> : null}
        </Panel>
      );
    }
    case 'opening': {
      const o = v.openings.find((x) => x.id === sel.id);
      if (!o) return <Gone />;
      return (
        <Panel title={o.kind[0]!.toUpperCase() + o.kind.slice(1)} kind="Opening">
          <Field label="Kind">
            <Select
              value={o.kind}
              disabled={!editable}
              onChange={(e) => patch(`/openings/${o.id}`)({ kind: e.target.value })}
            >
              {OPENING_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
          <LengthField
            label="Width"
            scale="short"
            valueMm={o.widthMm}
            disabled={!editable}
            onCommit={(widthMm) => widthMm && patch(`/openings/${o.id}`)({ widthMm })}
          />
          {editable ? <DeleteButton onClick={() => del(`/openings/${o.id}`)} /> : null}
        </Panel>
      );
    }
    case 'room': {
      const r = plan.rooms.find((x) => x.id === sel.id);
      if (!r) return <Gone />;
      const area = r.polygon ? polygonArea(r.polygon) : 0;
      const areaText =
        units === 'metric' ? `${round(area / 1e6, 1)} m²` : `${round(area / (304.8 * 304.8), 0)} ft²`;
      return (
        <Panel title={r.name} kind="Room">
          <TextField
            label="Name"
            value={r.name}
            disabled={!editable}
            onCommit={(name) => name && patch(`/rooms/${r.id}`)({ name })}
          />
          <Field label="Kind">
            <Select
              value={r.kind}
              disabled={!editable}
              onChange={(e) => patch(`/rooms/${r.id}`)({ kind: e.target.value })}
            >
              {ROOM_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
          <LengthField
            label="Ceiling height"
            scale="short"
            valueMm={r.ceilingHeightMm}
            placeholder={`floor default (${len(v.floor.ceilingHeightMm, 'short')})`}
            allowEmpty
            disabled={!editable}
            onCommit={(ceilingHeightMm) => patch(`/rooms/${r.id}`)({ ceilingHeightMm })}
          />
          <Row label="Area">{areaText}</Row>
          {editable ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                go(
                  () => api.patch(`/rooms/${r.id}`, { polygon: null }),
                  () => p.setSel(null),
                )
              }
            >
              Remove outline
            </Button>
          ) : null}
        </Panel>
      );
    }
    case 'riser': {
      const r = plan.risers.find((x) => x.id === sel.id);
      if (!r) return <Gone />;
      const fname = (id: string) => plan.floors.find((f) => f.id === id)?.name ?? '?';
      return (
        <Panel title={r.name} kind={r.kind === 'chase' ? 'Chase' : 'Riser'}>
          <TextField
            label="Name"
            value={r.name}
            disabled={!editable}
            onCommit={(name) => name && patch(`/risers/${r.id}`)({ name })}
          />
          <Row label="Floors">
            {fname(r.bottomFloorId)} → {fname(r.topFloorId)}
          </Row>
          <LengthField
            label="Inner diameter"
            scale="short"
            valueMm={r.innerDiameterMm}
            allowEmpty
            disabled={!editable}
            onCommit={(innerDiameterMm) => patch(`/risers/${r.id}`)({ innerDiameterMm })}
          />
          <FillRow fill={r.fill} count={r.cableCount} />
          {editable ? <DeleteButton onClick={() => del(`/risers/${r.id}`)} /> : null}
        </Panel>
      );
    }
    case 'conduit': {
      const c = plan.conduits.find((x) => x.id === sel.id);
      if (!c) return <Gone />;
      let total = 0;
      for (let i = 1; i < c.path.length; i++) total += dist(c.path[i - 1]!, c.path[i]!);
      return (
        <Panel title={c.name} kind={c.kind}>
          <TextField
            label="Name"
            value={c.name}
            disabled={!editable}
            onCommit={(name) => name && patch(`/conduits/${c.id}`)({ name })}
          />
          <Field label="Kind">
            <Select
              value={c.kind}
              disabled={!editable}
              onChange={(e) => patch(`/conduits/${c.id}`)({ kind: e.target.value })}
            >
              {CONDUIT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
          <Row label="Length">{len(total)}</Row>
          <LengthField
            label="Inner diameter"
            scale="short"
            valueMm={c.innerDiameterMm}
            allowEmpty
            disabled={!editable}
            onCommit={(innerDiameterMm) => patch(`/conduits/${c.id}`)({ innerDiameterMm })}
          />
          <FillRow fill={c.fill} count={c.cableCount} />
          {editable ? <DeleteButton onClick={() => del(`/conduits/${c.id}`)} /> : null}
        </Panel>
      );
    }
    case 'path': {
      const pa = plan.paths.find((x) => x.id === sel.id);
      if (!pa) return <Gone />;
      return (
        <Panel
          title={pa.name ?? (pa.kind === 'power' ? 'Power line' : 'Ceiling path')}
          kind={pa.kind === 'power' ? 'Power line' : 'Ceiling path'}
        >
          <TextField
            label="Name"
            value={pa.name ?? ''}
            disabled={!editable}
            onCommit={(name) => patch(`/plan-paths/${pa.id}`)({ name: name || null })}
          />
          <p className="text-xs text-muted">
            {pa.kind === 'power'
              ? 'Cables running parallel within 15 cm of this for 1 m or more get a warning.'
              : 'Cable bends snap onto ceiling paths, so runs follow the same route.'}
          </p>
          {editable ? <DeleteButton onClick={() => del(`/plan-paths/${pa.id}`)} /> : null}
        </Panel>
      );
    }
    case 'run': {
      const r = plan.runs.find((x) => x.linkId === sel.id);
      if (!r) return <Gone />;
      const route = r.route;
      const conduitNames = (route?.conduitIds ?? []).map(
        (id) =>
          plan.conduits.find((c) => c.id === id)?.name ?? plan.risers.find((x) => x.id === id)?.name ?? '?',
      );
      const link = patch(`/links/${r.linkId}`);
      return (
        <Panel title={r.label || 'Cable'} kind={cableLabel(r.cableType)}>
          <Row label="From">
            {r.a.deviceName} {r.a.interfaceName}
            {r.a.face ? ` (${r.a.face})` : ''}
          </Row>
          <Row label="To">
            {r.b.deviceName} {r.b.interfaceName}
            {r.b.face ? ` (${r.b.face})` : ''}
          </Row>
          <TextField
            label="Label"
            value={r.label ?? ''}
            disabled={!editable}
            onCommit={(label) => link({ label: label || null })}
          />
          <div className="grid grid-cols-2 gap-2">
            <Field label="Cable">
              <Select
                value={r.cableType}
                disabled={!editable}
                onChange={(e) => link({ cableType: e.target.value })}
              >
                {CABLE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {cableLabel(t)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Status">
              <Select
                value={r.status}
                disabled={!editable}
                onChange={(e) => link({ status: e.target.value })}
              >
                {LINK_STATUSES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <TextField
            label="Colour"
            value={r.color ?? ''}
            disabled={!editable}
            onCommit={(color) => link({ color: color || null })}
          />
          <div className="rounded-md border border-border p-2" data-testid="run-length">
            <Row label="Computed">
              <strong>{len(r.computedLengthMm)}</strong>
            </Row>
            {r.length ? (
              <ul className="mt-1 space-y-0.5 text-xs text-muted">
                <li>Path {len(r.length.horizontalMm)}</li>
                <li>Drops {len(r.length.dropsMm)}</li>
                {r.length.climbMm ? <li>Climb between floors {len(r.length.climbMm)}</li> : null}
                <li>Slack {len(r.length.slackMm)}</li>
                <li>Termination {len(r.length.terminationMm)}</li>
                <li>Rounded up from {len(r.length.rawMm)}</li>
              </ul>
            ) : (
              <p className="text-xs text-muted">
                {route ? 'An end is not on the plan.' : 'Not routed: draw it with the Cable tool.'}
              </p>
            )}
          </div>
          <LengthField
            label="Actual (measured)"
            valueMm={r.actualLengthMm}
            allowEmpty
            disabled={!editable}
            onCommit={(actualLengthMm) => link({ actualLengthMm })}
          />
          {route ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <LengthField
                  label="Slack"
                  valueMm={route.slackMm}
                  disabled={!editable}
                  onCommit={(slackMm) => patch(`/cable-routes/${route.id}`)({ slackMm: slackMm ?? 0 })}
                />
                <LengthField
                  label="Termination"
                  scale="short"
                  valueMm={route.terminationMm}
                  disabled={!editable}
                  onCommit={(terminationMm) =>
                    patch(`/cable-routes/${route.id}`)({ terminationMm: terminationMm ?? 0 })
                  }
                />
              </div>
              <LengthField
                label="Run height above floor"
                scale="short"
                valueMm={route.runHeightMm}
                allowEmpty
                placeholder="at the ceiling"
                disabled={!editable}
                onCommit={(runHeightMm) => patch(`/cable-routes/${route.id}`)({ runHeightMm })}
              />
              {conduitNames.length ? <Row label="Through">{conduitNames.join(', ')}</Row> : null}
            </>
          ) : null}
          {r.warnings.map((w) => (
            <p key={w} className="flex items-start gap-1 text-xs text-warn">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {w}
            </p>
          ))}
          {editable ? (
            <div className="flex flex-wrap gap-2">
              {route ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => go(() => api.del(`/cable-routes/${route.id}`))}
                >
                  Unroute
                </Button>
              ) : null}
              <DeleteButton
                label="Delete cable"
                onClick={() => {
                  if (confirm(`Delete this cable (${r.a.deviceName} ↔ ${r.b.deviceName})?`))
                    del(`/links/${r.linkId}`);
                }}
              />
            </div>
          ) : null}
        </Panel>
      );
    }
  }
}

// ---------------------------------------------------------------- floor panel

function FloorPanel({ v, editable, go, imageLoaded, onCalibrate, plan }: Props) {
  const f = v.floor;
  const { units } = useApp();
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const counts: Array<[string, number]> = [
    ['Rooms outlined', v.rooms.filter((r) => r.polygon).length],
    ['Walls', v.walls.length],
    ['Devices placed', v.devices.length],
    ['Cable runs', v.runs.length],
  ];
  const unplacedRooms = v.rooms.filter((r) => !r.polygon);

  const upload = async (picked: File) => {
    setErr(null);
    setBusy(true);
    try {
      const img =
        /pdf$/i.test(picked.type) || /\.pdf$/i.test(picked.name) ? await pdfFirstPageToPng(picked) : picked;
      if (!img.type.startsWith('image/')) throw new Error('Choose an image (PNG, JPEG, SVG) or a PDF');
      const a = await api.upload<{ id: string }>('/attachments', img, { ownerType: 'floor', ownerId: f.id });
      // Start at 50 px per metre (1 px = 2 cm); calibrate to fix it.
      go(
        () =>
          api.patch(`/floors/${f.id}`, {
            planImage: a.id,
            planImageXMm: 0,
            planImageYMm: 0,
            scalePxPerM: f.scalePxPerM ?? 50,
          }),
        onCalibrate,
      );
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title={f.name} kind="Floor">
      <div className="grid grid-cols-2 gap-2">
        <LengthField
          label="Elevation"
          scale="short"
          valueMm={f.elevationMm}
          disabled={!editable}
          onCommit={(elevationMm) =>
            go(() => api.patch(`/floors/${f.id}`, { elevationMm: elevationMm ?? 0 }))
          }
        />
        <LengthField
          label="Ceiling"
          scale="short"
          valueMm={f.ceilingHeightMm}
          disabled={!editable}
          onCommit={(ceilingHeightMm) =>
            ceilingHeightMm && go(() => api.patch(`/floors/${f.id}`, { ceilingHeightMm }))
          }
        />
      </div>
      <ul className="space-y-0.5 text-xs text-muted">
        {counts.map(([k, n]) => (
          <li key={k}>
            {k}: <span className="text-fg">{n}</span>
          </li>
        ))}
      </ul>
      {unplacedRooms.length ? (
        <p className="text-xs text-muted">
          Rooms without an outline: {unplacedRooms.map((r) => r.name).join(', ')}. Draw them with the Room
          tool (R) so devices dropped there land in the right room.
        </p>
      ) : null}

      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-xs font-medium">Trace image</p>
        <p className="text-xs text-muted">
          Upload a scan or PDF of the floor plan, then calibrate by marking a distance you know.
        </p>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <input
              ref={file}
              type="file"
              accept="image/*,application/pdf,.pdf"
              className="hidden"
              data-testid="trace-upload"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                e.target.value = '';
                if (picked) void upload(picked);
              }}
            />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => file.current?.click()}>
              <Upload /> {f.planImage ? 'Replace' : 'Upload'}
            </Button>
            {f.planImage ? (
              <>
                <Button size="sm" variant="outline" disabled={!imageLoaded} onClick={onCalibrate}>
                  Calibrate
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => go(() => api.patch(`/floors/${f.id}`, { planImage: null }))}
                >
                  Remove
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
        {f.planImage && f.scalePxPerM ? (
          <p className="text-xs text-muted">
            Scale: {round(f.scalePxPerM, 1)} px per metre (
            {formatLength(1000 / f.scalePxPerM, units, 'short')} per px)
          </p>
        ) : null}
        <ErrorBox error={err} />
      </div>
      <p className="border-t border-border pt-3 text-xs text-muted">
        The site has {plan.runs.length} cable runs on {plan.floors.length} floors.
      </p>
    </Panel>
  );
}

// ---------------------------------------------------------------- pieces

function Panel({ title, kind, children }: { title: string; kind: string; children: ReactNode }) {
  return (
    <div className="space-y-3">
      <div>
        <p className="text-[11px] tracking-wide text-muted uppercase">{kind}</p>
        <h2 className="truncate text-base font-semibold" data-testid="inspector-title">
          {title}
        </h2>
      </div>
      {children}
    </div>
  );
}

const Gone = () => <p className="text-xs text-muted">This item is no longer on the plan.</p>;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2 text-xs">
      <span className="text-muted">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted">{label}</span>
      {children}
    </label>
  );
}

function DeleteButton({ onClick, label = 'Delete' }: { onClick: () => void; label?: string }) {
  return (
    <Button size="sm" variant="outline" className="text-danger" onClick={onClick}>
      <Trash2 /> {label}
    </Button>
  );
}

function FillRow({
  fill,
  count,
}: {
  fill: { pct: number; limitPct: number; over: boolean } | null;
  count: number;
}) {
  return (
    <Row label="Fill">
      {fill ? (
        <Badge tone={fill.over ? 'danger' : 'ok'}>
          {fill.pct}% of {fill.limitPct}% · {count} cable{count === 1 ? '' : 's'}
        </Badge>
      ) : (
        <span className="text-muted">{count} cables · set a size to check fill</span>
      )}
    </Row>
  );
}

function Runs({ runs, setSel }: { runs: FloorPlan['runs']; setSel: (s: Sel) => void }) {
  if (!runs.length) return null;
  return (
    <div>
      <p className="mb-1 text-xs text-muted">Cables</p>
      <ul className="space-y-0.5 text-xs">
        {runs.map((r) => (
          <li key={r.linkId}>
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => setSel({ kind: 'run', id: r.linkId })}
            >
              {r.label || `${r.a.deviceName} ↔ ${r.b.deviceName}`}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TextField({
  label,
  value,
  onCommit,
  disabled,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field label={label}>
      <Input
        key={value}
        defaultValue={value}
        disabled={disabled}
        onBlur={(e) => e.target.value.trim() !== value && onCommit(e.target.value.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </Field>
  );
}

/** A length typed in display units and stored in mm. Commits on blur or Enter. */
function LengthField({
  label,
  valueMm,
  onCommit,
  scale = 'long',
  allowEmpty,
  placeholder,
  disabled,
}: {
  label: string;
  valueMm: number | null | undefined;
  onCommit: (mm: number | null) => void;
  scale?: LengthScale;
  allowEmpty?: boolean;
  placeholder?: string;
  disabled?: boolean;
}) {
  const { units } = useApp();
  const shown = valueMm == null ? '' : String(round(mmToDisplay(valueMm, units, scale), 2));
  return (
    <Field label={`${label} (${lengthUnitLabel(units, scale)})`}>
      <Input
        key={`${shown}-${units}`}
        type="number"
        step="any"
        min={0}
        aria-label={label}
        defaultValue={shown}
        placeholder={placeholder}
        disabled={disabled}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          if (raw === shown) return;
          if (raw === '') return allowEmpty ? onCommit(null) : undefined;
          const n = Number(raw);
          if (Number.isFinite(n) && n >= 0) onCommit(displayToMm(n, units, scale));
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </Field>
  );
}
