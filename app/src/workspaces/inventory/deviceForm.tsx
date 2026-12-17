/**
 * Device form state + field groups, shared by the add-device wizard and the edit dialog.
 * Inputs hold strings; toPayload() converts to the API's typed shape (cents, numbers, nulls).
 */
import type { ReactNode } from 'react';
import {
  DEVICE_STATUSES,
  DEVICE_TYPES,
  PORT_MEDIA,
  POE_STANDARDS,
  type Device,
  type DeviceType,
  type InterfaceInput,
} from '@homenet/shared';
import { useApp } from '@/lib/app-state';
import { useRacks, useRooms, useFloors } from '@/lib/queries';
import { blankToNull, numOrNull } from '@/lib/utils';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { Field, typeLabel } from '@/components/common/common';

export interface DeviceFormState {
  name: string;
  type: DeviceType;
  status: string;
  vendor: string;
  model: string;
  serial: string;
  hostname: string;
  os: string;
  firmware: string;
  macs: string;
  tags: string;
  roomId: string;
  rackId: string;
  rackU: string;
  rackUnits: string;
  powerIdleW: string;
  powerMaxW: string;
  poeClass: string;
  poeDrawW: string;
  purchaseDate: string;
  purchasePrice: string;
  warrantyUntil: string;
  eolDate: string;
  credentialRef: string;
  notes: string;
}

export interface PortsConfig {
  count: string;
  prefix: string;
  start: string;
  speedMbps: string;
  media: (typeof PORT_MEDIA)[number];
  poe: (typeof POE_STANDARDS)[number];
  extraSfp: string;
}

export const defaultPorts = (type: DeviceType): PortsConfig => {
  const n: Partial<Record<DeviceType, number>> = {
    switch: 8,
    router: 4,
    firewall: 4,
    patch_panel: 24,
    wall_plate: 2,
    keystone: 1,
    access_point: 1,
    camera: 1,
    nas: 2,
  };
  const prefix: Partial<Record<DeviceType, string>> = {
    switch: 'port',
    patch_panel: '',
    wall_plate: '',
    keystone: '',
  };
  return {
    count: String(n[type] ?? 1),
    prefix: prefix[type] ?? 'eth',
    start: type === 'switch' || type === 'patch_panel' || type === 'wall_plate' ? '1' : '0',
    speedMbps: type === 'patch_panel' || type === 'wall_plate' || type === 'keystone' ? '' : '1000',
    media: 'rj45',
    poe: type === 'switch' ? 'at' : 'none',
    extraSfp: type === 'switch' ? '2' : '0',
  };
};

export function buildPorts(c: PortsConfig): InterfaceInput[] {
  const count = Math.max(0, Math.min(128, Number(c.count) || 0));
  const start = Number(c.start) || 0;
  const pad = c.prefix === '' ? String(start + count - 1).length : 0;
  const ports: InterfaceInput[] = Array.from({ length: count }, (_, i) => ({
    name: `${c.prefix}${String(start + i).padStart(pad, '0')}`,
    speedMbps: numOrNull(c.speedMbps),
    media: c.media,
    poeCapable: c.poe !== 'none',
    poeStandard: c.poe,
    mode: 'access',
  }));
  const sfp = Math.max(0, Math.min(8, Number(c.extraSfp) || 0));
  for (let i = 0; i < sfp; i++) {
    ports.push({
      name: `sfp${i + 1}`,
      speedMbps: 10000,
      media: 'sfp_plus',
      poeCapable: false,
      poeStandard: 'none',
      mode: 'trunk',
    });
  }
  return ports;
}

export const emptyForm = (type: DeviceType = 'switch'): DeviceFormState => ({
  name: '',
  type,
  status: 'active',
  vendor: '',
  model: '',
  serial: '',
  hostname: '',
  os: '',
  firmware: '',
  macs: '',
  tags: '',
  roomId: '',
  rackId: '',
  rackU: '',
  rackUnits: '',
  powerIdleW: '',
  powerMaxW: '',
  poeClass: '',
  poeDrawW: '',
  purchaseDate: '',
  purchasePrice: '',
  warrantyUntil: '',
  eolDate: '',
  credentialRef: '',
  notes: '',
});

const s = (v: unknown) => (v == null ? '' : String(v));

export const fromDevice = (d: Device): DeviceFormState => ({
  name: d.name,
  type: d.type,
  status: d.status,
  vendor: s(d.vendor),
  model: s(d.model),
  serial: s(d.serial),
  hostname: s(d.hostname),
  os: s(d.os),
  firmware: s(d.firmware),
  macs: d.macs.join(', '),
  tags: d.tags.join(', '),
  roomId: s(d.roomId),
  rackId: s(d.rackId),
  rackU: s(d.rackU),
  rackUnits: s(d.rackUnits),
  powerIdleW: s(d.powerIdleW),
  powerMaxW: s(d.powerMaxW),
  poeClass: s(d.poeClass),
  poeDrawW: s(d.poeDrawW),
  purchaseDate: s(d.purchaseDate),
  purchasePrice: d.purchasePriceCents == null ? '' : (d.purchasePriceCents / 100).toFixed(2),
  warrantyUntil: s(d.warrantyUntil),
  eolDate: s(d.eolDate),
  credentialRef: s(d.credentialRef),
  notes: s(d.notes),
});

const list = (v: string) =>
  v
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Convert form strings into the API payload (shared Zod schemas do the final validation server-side). */
export function toPayload(f: DeviceFormState) {
  const price = numOrNull(f.purchasePrice);
  return {
    name: f.name.trim(),
    type: f.type,
    status: f.status as Device['status'],
    vendor: blankToNull(f.vendor),
    model: blankToNull(f.model),
    serial: blankToNull(f.serial),
    hostname: blankToNull(f.hostname),
    os: blankToNull(f.os),
    firmware: blankToNull(f.firmware),
    macs: list(f.macs),
    tags: list(f.tags),
    roomId: blankToNull(f.roomId),
    rackId: blankToNull(f.rackId),
    rackU: f.rackId ? numOrNull(f.rackU) : null,
    rackUnits: numOrNull(f.rackUnits),
    powerIdleW: numOrNull(f.powerIdleW),
    powerMaxW: numOrNull(f.powerMaxW),
    poeClass: numOrNull(f.poeClass),
    poeDrawW: numOrNull(f.poeDrawW),
    purchaseDate: blankToNull(f.purchaseDate),
    purchasePriceCents: price == null ? null : Math.round(price * 100),
    warrantyUntil: blankToNull(f.warrantyUntil),
    eolDate: blankToNull(f.eolDate),
    credentialRef: blankToNull(f.credentialRef),
    notes: blankToNull(f.notes),
  };
}

type FieldsProps = { f: DeviceFormState; set: (patch: Partial<DeviceFormState>) => void };

/** `nameAction` sits beside the name box (the wizard's "Suggest a name"). */
export function IdentityFields({ f, set, nameAction }: FieldsProps & { nameAction?: ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Name *" htmlFor="dev-name">
        <div className="flex gap-1">
          <Input
            id="dev-name"
            value={f.name}
            onChange={(e) => set({ name: e.target.value })}
            autoFocus
            required
          />
          {nameAction}
        </div>
      </Field>
      <Field label="Type">
        <Select
          value={f.type}
          onChange={(e) => set({ type: e.target.value as DeviceType })}
          aria-label="Type"
        >
          {DEVICE_TYPES.map((t) => (
            <option key={t} value={t}>
              {typeLabel(t)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Status">
        <Select value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
          {DEVICE_STATUSES.map((st) => (
            <option key={st}>{st}</option>
          ))}
        </Select>
      </Field>
      <Field label="Hostname" htmlFor="dev-host">
        <Input
          id="dev-host"
          value={f.hostname}
          onChange={(e) => set({ hostname: e.target.value })}
          placeholder="sw-core"
        />
      </Field>
      <Field label="Vendor">
        <Input value={f.vendor} onChange={(e) => set({ vendor: e.target.value })} aria-label="Vendor" />
      </Field>
      <Field label="Model">
        <Input value={f.model} onChange={(e) => set({ model: e.target.value })} aria-label="Model" />
      </Field>
      <Field label="Serial">
        <Input value={f.serial} onChange={(e) => set({ serial: e.target.value })} aria-label="Serial" />
      </Field>
      <Field label="OS / firmware">
        <div className="flex gap-2">
          <Input
            value={f.os}
            onChange={(e) => set({ os: e.target.value })}
            placeholder="OS"
            aria-label="OS"
          />
          <Input
            value={f.firmware}
            onChange={(e) => set({ firmware: e.target.value })}
            placeholder="Firmware"
            aria-label="Firmware"
          />
        </div>
      </Field>
      <Field label="Tags" hint="Comma-separated" className="sm:col-span-2">
        <Input
          value={f.tags}
          onChange={(e) => set({ tags: e.target.value })}
          placeholder="core, poe"
          aria-label="Tags"
        />
      </Field>
    </div>
  );
}

export function LocationFields({ f, set }: FieldsProps) {
  const siteId = useApp().site?.id;
  const rooms = useRooms(siteId);
  const floors = useFloors(siteId);
  const racks = useRacks(siteId);
  const floorName = (id: string) => floors.data?.find((x) => x.id === id)?.name ?? '';
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Room">
        <Select
          value={f.roomId}
          onChange={(e) => set({ roomId: e.target.value })}
          aria-label="Room"
          disabled={!!f.rackId}
        >
          <option value="">— none —</option>
          {rooms.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} ({floorName(r.floorId)})
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Rack" hint={f.rackId ? 'The device takes the rack’s room.' : undefined}>
        <Select value={f.rackId} onChange={(e) => set({ rackId: e.target.value })} aria-label="Rack">
          <option value="">— not racked —</option>
          {racks.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} ({r.uHeight}U)
            </option>
          ))}
        </Select>
      </Field>
      {f.rackId ? (
        <>
          <Field label="Bottom U position">
            <Input
              type="number"
              min={1}
              value={f.rackU}
              onChange={(e) => set({ rackU: e.target.value })}
              aria-label="Rack U"
            />
          </Field>
          <Field label="Height (U)">
            <Input
              type="number"
              min={1}
              value={f.rackUnits}
              onChange={(e) => set({ rackUnits: e.target.value })}
              placeholder="1"
              aria-label="Rack units"
            />
          </Field>
        </>
      ) : null}
      <p className="text-xs text-muted sm:col-span-2">
        Exact placement on the floor plan comes with the Floor Planner (Phase 6).
      </p>
    </div>
  );
}

export function PowerFields({ f, set }: FieldsProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Power idle (W)">
        <Input
          type="number"
          min={0}
          step="0.1"
          value={f.powerIdleW}
          onChange={(e) => set({ powerIdleW: e.target.value })}
          aria-label="Power idle"
        />
      </Field>
      <Field label="Power max (W)">
        <Input
          type="number"
          min={0}
          step="0.1"
          value={f.powerMaxW}
          onChange={(e) => set({ powerMaxW: e.target.value })}
          aria-label="Power max"
        />
      </Field>
      <Field label="PoE class (if powered by PoE)">
        <Input
          type="number"
          min={0}
          max={8}
          value={f.poeClass}
          onChange={(e) => set({ poeClass: e.target.value })}
          aria-label="PoE class"
        />
      </Field>
      <Field label="PoE draw (W)">
        <Input
          type="number"
          min={0}
          step="0.1"
          value={f.poeDrawW}
          onChange={(e) => set({ poeDrawW: e.target.value })}
          aria-label="PoE draw"
        />
      </Field>
      <Field label="Purchase date">
        <Input
          type="date"
          value={f.purchaseDate}
          onChange={(e) => set({ purchaseDate: e.target.value })}
          aria-label="Purchase date"
        />
      </Field>
      <Field label="Purchase price">
        <Input
          type="number"
          min={0}
          step="0.01"
          value={f.purchasePrice}
          onChange={(e) => set({ purchasePrice: e.target.value })}
          aria-label="Purchase price"
        />
      </Field>
      <Field label="Warranty until">
        <Input
          type="date"
          value={f.warrantyUntil}
          onChange={(e) => set({ warrantyUntil: e.target.value })}
          aria-label="Warranty until"
        />
      </Field>
      <Field label="Vendor EOL">
        <Input
          type="date"
          value={f.eolDate}
          onChange={(e) => set({ eolDate: e.target.value })}
          aria-label="EOL date"
        />
      </Field>
      <Field
        label="Credential reference"
        className="sm:col-span-2"
        hint="Where the login lives, e.g. “Vaultwarden: Switch-Core”. Never the password itself; HomeNet doesn't store secrets."
      >
        <Input
          value={f.credentialRef}
          onChange={(e) => set({ credentialRef: e.target.value })}
          aria-label="Credential reference"
        />
      </Field>
      <Field label="MAC addresses" hint="Comma-separated" className="sm:col-span-2">
        <Input
          value={f.macs}
          onChange={(e) => set({ macs: e.target.value })}
          placeholder="aa:bb:cc:dd:ee:ff"
          aria-label="MAC addresses"
        />
      </Field>
      <Field label="Notes" className="sm:col-span-2">
        <Textarea value={f.notes} onChange={(e) => set({ notes: e.target.value })} aria-label="Notes" />
      </Field>
    </div>
  );
}

export function PortsFields({ c, set }: { c: PortsConfig; set: (p: Partial<PortsConfig>) => void }) {
  const ports = buildPorts(c);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Number of ports">
          <Input
            type="number"
            min={0}
            max={128}
            value={c.count}
            onChange={(e) => set({ count: e.target.value })}
            aria-label="Number of ports"
          />
        </Field>
        <Field label="Name prefix" hint='e.g. "port", "eth", or blank for 01, 02…'>
          <Input
            value={c.prefix}
            onChange={(e) => set({ prefix: e.target.value })}
            aria-label="Port name prefix"
          />
        </Field>
        <Field label="First number">
          <Input
            type="number"
            min={0}
            value={c.start}
            onChange={(e) => set({ start: e.target.value })}
            aria-label="First port number"
          />
        </Field>
        <Field label="Speed (Mbps)">
          <Select
            value={c.speedMbps}
            onChange={(e) => set({ speedMbps: e.target.value })}
            aria-label="Port speed"
          >
            <option value="">n/a (passive)</option>
            {[100, 1000, 2500, 5000, 10000, 25000].map((x) => (
              <option key={x} value={x}>
                {x >= 1000 ? `${x / 1000} G` : `${x} M`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Media">
          <Select
            value={c.media}
            onChange={(e) => set({ media: e.target.value as PortsConfig['media'] })}
            aria-label="Port media"
          >
            {PORT_MEDIA.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </Select>
        </Field>
        <Field label="PoE">
          <Select
            value={c.poe}
            onChange={(e) => set({ poe: e.target.value as PortsConfig['poe'] })}
            aria-label="PoE standard"
          >
            {POE_STANDARDS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </Select>
        </Field>
        <Field label="Extra SFP+ uplinks">
          <Input
            type="number"
            min={0}
            max={8}
            value={c.extraSfp}
            onChange={(e) => set({ extraSfp: e.target.value })}
            aria-label="Extra SFP uplinks"
          />
        </Field>
      </div>
      <p className="text-xs text-muted">
        Will create {ports.length} port(s):{' '}
        <span className="font-mono">
          {ports
            .slice(0, 6)
            .map((p) => p.name)
            .join(', ')}
          {ports.length > 6 ? ', …' : ''}
        </span>
      </p>
    </div>
  );
}

export function YesNo({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <Checkbox checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
