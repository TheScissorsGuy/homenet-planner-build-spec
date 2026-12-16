/**
 * Dialogs that finish a drawing gesture: name a room outline, size a conduit or riser, pick the
 * ports of a new cable run, calibrate the trace image, and name a device dropped from a BOM line.
 */
import { useMemo, useState, type ReactNode } from 'react';
import {
  cableLabel,
  CABLE_TYPES,
  CONDUIT_KINDS,
  dist,
  displayToMm,
  formatLength,
  isPassiveType,
  lengthUnitLabel,
  nameBase,
  RISER_KINDS,
  ROOM_KINDS,
  suggestDeviceNames,
  type CableType,
  type FloorPlan,
  type PlanDevice,
  type Point,
  type RouteSegment,
} from '@homenet/shared';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-state';
import { FLOORPLAN_KEYS, PROJECT_KEYS, useApiMutation } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { ErrorBox, Field } from '@/components/common/common';
import { calibratedScale } from './trace';
import type { FloorView, Sel } from './model';

export type PlanDialog =
  | { kind: 'room'; points: Point[] }
  | { kind: 'conduit'; points: Point[] }
  | { kind: 'riser'; p: Point }
  | { kind: 'calibrate'; a: Point; b: Point }
  | { kind: 'cable'; a: Sel; b: Sel; segments: RouteSegment[] }
  | { kind: 'bom'; lineId: string; label: string; floorId: string; p: Point };

interface Ctx {
  plan: FloorPlan;
  v: FloorView;
  siteId: string;
  imageSize: { w: number; h: number } | null;
  close: () => void;
  setSel: (s: Sel | null) => void;
}

export function PlanDialogs({ dialog, ...ctx }: Ctx & { dialog: PlanDialog | null }) {
  if (!dialog) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && ctx.close()}>
      {dialog.kind === 'room' ? <RoomDialog d={dialog} {...ctx} /> : null}
      {dialog.kind === 'conduit' ? <ConduitDialog d={dialog} {...ctx} /> : null}
      {dialog.kind === 'riser' ? <RiserDialog d={dialog} {...ctx} /> : null}
      {dialog.kind === 'calibrate' ? <CalibrateDialog d={dialog} {...ctx} /> : null}
      {dialog.kind === 'cable' ? <CableDialog d={dialog} {...ctx} /> : null}
      {dialog.kind === 'bom' ? <BomDialog d={dialog} {...ctx} /> : null}
    </Dialog>
  );
}

/** Shared shell: form, error, Cancel/Save. */
function Form({
  title,
  description,
  children,
  onSubmit,
  pending,
  error,
  close,
  submit = 'Save',
  disabled,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  onSubmit: () => void;
  pending: boolean;
  error: unknown;
  close: () => void;
  submit?: string;
  disabled?: boolean;
}) {
  return (
    <DialogContent
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="plan-dialog" disabled={pending || disabled}>
            {submit}
          </Button>
        </>
      }
    >
      <form
        id="plan-dialog"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {children}
        <ErrorBox error={error ? errorMessage(error) : null} />
      </form>
    </DialogContent>
  );
}

const useWrite = <T,>(fn: () => Promise<T>, extra: string[][] = []) =>
  useApiMutation(fn, [...FLOORPLAN_KEYS, ...extra]);

// ---------------------------------------------------------------- room outline

function RoomDialog({ d, v, siteId, close, setSel }: Ctx & { d: Extract<PlanDialog, { kind: 'room' }> }) {
  // Prefer rooms on this floor that have no outline yet.
  const candidates = [...v.rooms].sort((a, b) => Number(!!a.polygon) - Number(!!b.polygon));
  const [roomId, setRoomId] = useState(candidates.find((r) => !r.polygon)?.id ?? '');
  const [name, setName] = useState('');
  const [kind, setKind] = useState('room');
  const m = useWrite(async () =>
    roomId
      ? api.patch<{ id: string }>(`/rooms/${roomId}`, { polygon: d.points })
      : api.post<{ id: string }>('/rooms', {
          siteId,
          floorId: v.floor.id,
          name: name.trim(),
          kind,
          polygon: d.points,
        }),
  );
  return (
    <Form
      title="Room outline"
      description="Which room is this?"
      pending={m.isPending}
      error={m.error}
      close={close}
      disabled={!roomId && !name.trim()}
      onSubmit={() =>
        m.mutate(undefined, {
          onSuccess: (r) => {
            setSel({ kind: 'room', id: r.id });
            close();
          },
        })
      }
    >
      <Field label="Room">
        <Select value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="Room">
          {candidates.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.polygon ? ' (replace outline)' : ''}
            </option>
          ))}
          <option value="">New room…</option>
        </Select>
      </Field>
      {!roomId ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Room name" />
          </Field>
          <Field label="Kind">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              {ROOM_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      ) : null}
      <p className="text-xs text-muted">
        {d.points.length} corners. Devices dropped inside it are put in this room.
      </p>
    </Form>
  );
}

// ---------------------------------------------------------------- conduit / riser

function ConduitDialog({
  d,
  plan,
  v,
  siteId,
  close,
  setSel,
}: Ctx & { d: Extract<PlanDialog, { kind: 'conduit' }> }) {
  const { units } = useApp();
  const [name, setName] = useState(`Conduit ${plan.conduits.length + 1}`);
  const [kind, setKind] = useState<string>('conduit');
  const [dia, setDia] = useState('');
  const m = useWrite(() =>
    api.post<{ id: string }>('/conduits', {
      siteId,
      floorId: v.floor.id,
      name: name.trim(),
      kind,
      path: d.points,
      innerDiameterMm: dia ? displayToMm(Number(dia), units, 'short') : null,
    }),
  );
  let length = 0;
  for (let i = 1; i < d.points.length; i++) length += dist(d.points[i - 1]!, d.points[i]!);
  return (
    <Form
      title="Conduit or raceway"
      description={`${formatLength(length, units)} long. Cables routed along it are counted for the fill check.`}
      pending={m.isPending}
      error={m.error}
      close={close}
      disabled={!name.trim()}
      onSubmit={() =>
        m.mutate(undefined, { onSuccess: (r) => (setSel({ kind: 'conduit', id: r.id }), close()) })
      }
    >
      <div className="grid grid-cols-3 gap-3">
        <Field label="Name" className="col-span-1">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Conduit name" />
        </Field>
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            {CONDUIT_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Inner diameter (${lengthUnitLabel(units, 'short')})`}>
          <Input
            type="number"
            step="any"
            min={0}
            value={dia}
            onChange={(e) => setDia(e.target.value)}
            aria-label="Inner diameter"
          />
        </Field>
      </div>
    </Form>
  );
}

function RiserDialog({
  d,
  plan,
  v,
  siteId,
  close,
  setSel,
}: Ctx & { d: Extract<PlanDialog, { kind: 'riser' }> }) {
  const { units } = useApp();
  const others = plan.floors.filter((f) => f.id !== v.floor.id).sort((a, b) => a.level - b.level);
  const [name, setName] = useState(`Riser ${plan.risers.length + 1}`);
  const [kind, setKind] = useState<string>('riser');
  const [other, setOther] = useState(others.find((f) => f.level > v.floor.level)?.id ?? others[0]?.id ?? '');
  const [dia, setDia] = useState('');
  const o = plan.floors.find((f) => f.id === other);
  const up = o ? o.level > v.floor.level : true;
  const m = useWrite(() =>
    api.post<{ id: string }>('/risers', {
      siteId,
      name: name.trim(),
      kind,
      x: d.p[0],
      y: d.p[1],
      bottomFloorId: up ? v.floor.id : other,
      topFloorId: up ? other : v.floor.id,
      innerDiameterMm: dia ? displayToMm(Number(dia), units, 'short') : null,
    }),
  );
  return (
    <Form
      title="Riser or chase"
      description="A vertical path between floors. Route a cable through it by clicking it, then switching floors."
      pending={m.isPending}
      error={m.error}
      close={close}
      disabled={!name.trim() || !other}
      onSubmit={() =>
        m.mutate(undefined, { onSuccess: (r) => (setSel({ kind: 'riser', id: r.id }), close()) })
      }
    >
      {!others.length ? (
        <p className="text-sm text-warn">Add another floor first (Settings → Sites).</p>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Riser name" />
        </Field>
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            {RISER_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Connects ${v.floor.name} to`}>
          <Select value={other} onChange={(e) => setOther(e.target.value)} aria-label="Other floor">
            {others.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Inner diameter (${lengthUnitLabel(units, 'short')})`}>
          <Input
            type="number"
            step="any"
            min={0}
            value={dia}
            onChange={(e) => setDia(e.target.value)}
            aria-label="Inner diameter"
          />
        </Field>
      </div>
    </Form>
  );
}

// ---------------------------------------------------------------- calibrate

function CalibrateDialog({ d, v, close }: Ctx & { d: Extract<PlanDialog, { kind: 'calibrate' }> }) {
  const { units } = useApp();
  const measured = dist(d.a, d.b);
  const [real, setReal] = useState('');
  const realMm = displayToMm(Number(real), units);
  const m = useWrite(() =>
    api.patch(`/floors/${v.floor.id}`, {
      scalePxPerM: calibratedScale(v.floor.scalePxPerM ?? 50, measured, realMm),
    }),
  );
  return (
    <Form
      title="Calibrate the trace image"
      description={`The two points are ${formatLength(measured, units, 'long', 2)} apart at the current scale. How far apart are they really?`}
      pending={m.isPending}
      error={m.error}
      close={close}
      submit="Calibrate"
      disabled={!(realMm > 0) || measured < 1}
      onSubmit={() => m.mutate(undefined, { onSuccess: close })}
    >
      <Field
        label={`Real distance (${lengthUnitLabel(units)})`}
        hint="Use the longest dimension you can find on the drawing for the best accuracy."
      >
        <Input
          autoFocus
          type="number"
          step="any"
          min={0}
          value={real}
          onChange={(e) => setReal(e.target.value)}
          aria-label="Real distance"
        />
      </Field>
    </Form>
  );
}

// ---------------------------------------------------------------- cable run

interface PortChoice {
  value: string;
  label: string;
  free: boolean;
}

function portChoices(devices: PlanDevice[]): PortChoice[] {
  const out: PortChoice[] = [];
  for (const d of devices) {
    const multi = devices.length > 1;
    for (const p of d.ports) {
      const name = `${multi ? `${d.name} · ` : ''}${p.name}`;
      if (isPassiveType(d.type)) {
        // In-wall runs land on the back of a panel or plate; list the rear first.
        for (const face of ['rear', 'front'] as const)
          out.push({ value: `${p.id}|${face}`, label: `${name} (${face})`, free: !p.used.includes(face) });
      } else out.push({ value: `${p.id}|`, label: name, free: p.used.length === 0 });
    }
  }
  return out;
}

function nextLabel(plan: FloorPlan): string {
  let max = 0;
  for (const r of plan.runs) {
    const m = /^R-(\d+)$/.exec(r.label ?? '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `R-${String(max + 1).padStart(2, '0')}`;
}

function CableDialog({
  d,
  plan,
  siteId,
  close,
  setSel,
}: Ctx & { d: Extract<PlanDialog, { kind: 'cable' }> }) {
  const { units } = useApp();
  const endDevices = (s: Sel) =>
    s.kind === 'rack'
      ? plan.devices.filter((x) => x.rackId === s.id)
      : plan.devices.filter((x) => x.id === s.id);
  const aChoices = useMemo(() => portChoices(endDevices(d.a)), [d.a, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const bChoices = useMemo(() => portChoices(endDevices(d.b)), [d.b, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const [a, setA] = useState(aChoices.find((c) => c.free)?.value ?? '');
  const [b, setB] = useState(bChoices.find((c) => c.free)?.value ?? '');
  const [cableType, setCableType] = useState<CableType>('cat6');
  const [label, setLabel] = useState(nextLabel(plan));
  const [color, setColor] = useState('');
  const bends = d.segments.reduce((n, s) => n + s.points.length, 0);
  const m = useWrite(() => {
    const [aId, aFace] = a.split('|');
    const [bId, bFace] = b.split('|');
    return api.post<{ id: string }>('/cable-runs', {
      siteId,
      aInterfaceId: aId,
      aFace: aFace || null,
      bInterfaceId: bId,
      bFace: bFace || null,
      cableType,
      label: label.trim() || null,
      color: color.trim() || null,
      status: 'planned',
      segments: d.segments,
    });
  });
  const select = (value: string, set: (v: string) => void, choices: PortChoice[], aria: string) => (
    <Select value={value} onChange={(e) => set(e.target.value)} aria-label={aria}>
      {!choices.some((c) => c.free) ? <option value="">No free ports</option> : null}
      {choices.map((c) => (
        <option key={c.value} value={c.value} disabled={!c.free}>
          {c.label}
          {c.free ? '' : ' — in use'}
        </option>
      ))}
    </Select>
  );
  const name = (s: Sel) =>
    s.kind === 'rack'
      ? plan.racks.find((r) => r.id === s.id)?.name
      : plan.devices.find((x) => x.id === s.id)?.name;
  return (
    <Form
      title="New cable run"
      description={`${name(d.a)} → ${name(d.b)} · ${bends} bend${bends === 1 ? '' : 's'}${d.segments.length > 1 ? ` across ${d.segments.length} floors` : ''}. The length is worked out from the route, drops, slack and termination (${lengthUnitLabel(units)}).`}
      pending={m.isPending}
      error={m.error}
      close={close}
      submit="Add run"
      disabled={!a || !b}
      onSubmit={() => m.mutate(undefined, { onSuccess: (r) => (setSel({ kind: 'run', id: r.id }), close()) })}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label={`From: ${name(d.a)}`}>{select(a, setA, aChoices, 'From port')}</Field>
        <Field label={`To: ${name(d.b)}`}>{select(b, setB, bChoices, 'To port')}</Field>
        <Field label="Cable">
          <Select
            value={cableType}
            onChange={(e) => setCableType(e.target.value as CableType)}
            aria-label="Cable type"
          >
            {CABLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {cableLabel(t)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Label">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Cable label" />
        </Field>
        <Field label="Colour" hint="blue, white, yellow…">
          <Input value={color} onChange={(e) => setColor(e.target.value)} aria-label="Cable colour" />
        </Field>
      </div>
    </Form>
  );
}

// ---------------------------------------------------------------- BOM line → device on the plan

function BomDialog({ d, plan, close, setSel }: Ctx & { d: Extract<PlanDialog, { kind: 'bom' }> }) {
  const suggested =
    suggestDeviceNames(
      nameBase(d.label),
      1,
      plan.devices.map((x) => x.name),
    )[0] ?? '';
  const [name, setName] = useState(suggested);
  const m = useWrite(
    () =>
      api.post<{ deviceIds: string[] }>(`/bom-lines/${d.lineId}/install`, {
        qty: 1,
        names: [name.trim()],
        status: 'planned',
        floorId: d.floorId,
        posX: d.p[0],
        posY: d.p[1],
      }),
    PROJECT_KEYS as string[][],
  );
  return (
    <Form
      title={`Place ${d.label}`}
      description="Adds one unit from the BOM line to Inventory as a planned device, at this spot. Mark it installed later from the project."
      pending={m.isPending}
      error={m.error}
      close={close}
      submit="Place"
      disabled={!name.trim()}
      onSubmit={() =>
        m.mutate(undefined, {
          onSuccess: (r) => {
            if (r.deviceIds[0]) setSel({ kind: 'device', id: r.deviceIds[0] });
            close();
          },
        })
      }
    >
      <Field label="Device name">
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Device name" />
      </Field>
    </Form>
  );
}
