/**
 * Typed spec editing and display, generated from each catalog category's field list (shared
 * catalog.ts). Values are stored in base units (mm, g, W, Mbps); lengths and weights follow the
 * imperial/metric toggle on screen only.
 */
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  catalogCategories,
  describePorts,
  displayToGrams,
  displayToMm,
  formatLength,
  formatSpeed,
  formatWeight,
  gramsToDisplay,
  lengthUnitLabel,
  mmToDisplay,
  MEDIA_LABELS,
  PORT_MEDIA,
  POE_LABELS,
  POE_STANDARDS,
  round,
  type CatalogSpecs,
  type PoeStandard,
  type PortGroup,
  type PortMedia,
  type SpecField,
  type UnitSystem,
} from '@homenet/shared';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { Field } from '@/components/common/common';
import { cn } from '@/lib/utils';

const SPEEDS = [100, 1000, 2500, 5000, 10000, 25000, 40000, 100000];
const WIFI_LABELS: Record<string, string> = {
  wifi4: 'Wi-Fi 4',
  wifi5: 'Wi-Fi 5',
  wifi6: 'Wi-Fi 6',
  wifi6e: 'Wi-Fi 6E',
  wifi7: 'Wi-Fi 7',
};

/** Option values that don't read well capitalized. */
const OPTION_LABELS: Record<string, string> = {
  rj45: 'RJ45',
  lc: 'LC',
  sc: 'SC',
  f: 'F (coax)',
  sata: 'SATA',
  sas: 'SAS',
  nvme: 'NVMe',
  nvr: 'NVR',
  usb: 'USB',
  m2: 'M.2',
  u2: 'U.2',
  l2: 'Layer 2',
  l3: 'Layer 3',
  cm: 'CM',
  cmr: 'CMR (riser)',
  cmp: 'CMP (plenum)',
  cmx: 'CMX (outdoor)',
  lszh: 'LSZH',
  fiber_om3: 'OM3 fiber',
  fiber_om4: 'OM4 fiber',
  fiber_os2: 'OS2 fiber',
  dac: 'DAC',
  aoc: 'AOC',
  passive_dac: 'Passive DAC',
  active_dac: 'Active DAC',
  mm: 'Multimode',
  sm: 'Single-mode',
  docsis30: 'DOCSIS 3.0',
  docsis31: 'DOCSIS 3.1',
  gpon: 'GPON',
  xgspon: 'XGS-PON',
  dsl: 'DSL',
  lte: 'LTE',
  '5g': '5G',
  pcie_lp: 'PCIe low-profile',
  pcie_fh: 'PCIe full-height',
  open_2post: 'Open 2-post',
  open_4post: 'Open 4-post',
  line_interactive: 'Line-interactive',
  wifi: 'Wi-Fi',
  zwave: 'Z-Wave',
  ble: 'Bluetooth LE',
  rf433: '433 MHz RF',
  in_wall: 'In-wall',
  border_router: 'Border router',
};

/** A readable label for an enum option. */
export function optionLabel(key: string, v: string): string {
  if (key === 'poeIn' || key === 'poe') return POE_LABELS[v as PoeStandard] ?? v;
  if (key === 'wifiStandard') return WIFI_LABELS[v] ?? v;
  if (key === 'formFactor' && MEDIA_LABELS[v]) return MEDIA_LABELS[v];
  if (key === 'formFactor' && (v === '3.5' || v === '2.5')) return `${v}"`;
  if (key === 'rackWidth') return v === '10in' ? '10"' : '19"';
  if (key === 'bands') return `${v} GHz`;
  if (OPTION_LABELS[v]) return OPTION_LABELS[v];
  return v
    .replace(/_/g, ' ')
    .replace(/^m2 /, 'M.2 ')
    .replace(/^(\w)/, (c) => c.toUpperCase());
}

const unitLabel = (f: SpecField, units: UnitSystem) =>
  f.unit === 'mm_short'
    ? lengthUnitLabel(units, 'short')
    : f.unit === 'mm_long'
      ? lengthUnitLabel(units, 'long')
      : f.unit === 'g'
        ? units === 'metric'
          ? 'kg'
          : 'lb'
        : (f.unit ?? '');

const toDisplay = (f: SpecField, v: number, units: UnitSystem) =>
  f.unit === 'mm_short'
    ? round(mmToDisplay(v, units, 'short'), 1)
    : f.unit === 'mm_long'
      ? round(mmToDisplay(v, units, 'long'), 2)
      : f.unit === 'g'
        ? round(gramsToDisplay(v, units), 2)
        : v;

const fromDisplay = (f: SpecField, v: number, units: UnitSystem) =>
  f.unit === 'mm_short'
    ? displayToMm(v, units, 'short')
    : f.unit === 'mm_long'
      ? displayToMm(v, units, 'long')
      : f.unit === 'g'
        ? displayToGrams(v, units)
        : f.kind === 'int'
          ? Math.round(v)
          : v;

/** One spec value as text, in the viewer's units. */
export function formatSpecValue(f: SpecField, v: unknown, units: UnitSystem): string {
  if (v == null || v === '') return '—';
  switch (f.kind) {
    case 'ports':
      return describePorts(v as PortGroup[]) || '—';
    case 'bool':
      return v ? 'Yes' : 'No';
    case 'multi':
      return (v as string[]).map((x) => optionLabel(f.key, x)).join(', ') || '—';
    case 'enum':
      return optionLabel(f.key, String(v));
    case 'text':
      return String(v);
    default: {
      const n = Number(v);
      if (f.unit === 'mm_short' || f.unit === 'mm_long')
        return formatLength(n, units, f.unit === 'mm_short' ? 'short' : 'long');
      if (f.unit === 'g') return formatWeight(n, units);
      if (f.unit === 'Mbps') return formatSpeed(n);
      if (f.unit === 'GB') return n >= 1000 ? `${round(n / 1000, 1)} TB` : `${n} GB`;
      return f.unit ? `${n} ${f.unit}` : String(n);
    }
  }
}

/** The first few filled-in specs of an item, for list rows. */
export function specSummary(category: string, specs: CatalogSpecs, units: UnitSystem, max = 4): string {
  const fields = catalogCategories.get(category)?.fields ?? [];
  const rec = specs as Record<string, unknown>;
  return fields
    .filter((f) => {
      const v = rec[f.key];
      return v != null && v !== '' && !(Array.isArray(v) && v.length === 0);
    })
    .slice(0, max)
    .map((f) =>
      f.kind === 'ports'
        ? formatSpecValue(f, rec[f.key], units)
        : `${f.label}: ${formatSpecValue(f, rec[f.key], units)}`,
    )
    .join(' · ');
}

/** A number box that keeps what's typed ("1.") and reports base units. */
function UnitNumber({
  field,
  value,
  units,
  onChange,
  id,
}: {
  field: SpecField;
  value: number | undefined;
  units: UnitSystem;
  onChange: (v: number | undefined) => void;
  id: string;
}) {
  const shown = value == null ? '' : String(toDisplay(field, value, units));
  const [text, setText] = useState(shown);
  // Follow outside changes (another item, a unit toggle) without clobbering typing.
  useEffect(() => {
    setText((t) => (t !== '' && Number(t) === Number(shown) ? t : shown));
  }, [shown]);
  const unit = unitLabel(field, units);
  return (
    <div className="relative">
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        className={unit ? 'pr-10' : undefined}
        onChange={(e) => {
          setText(e.target.value);
          const raw = e.target.value.trim();
          const n = Number(raw);
          onChange(raw === '' || !Number.isFinite(n) ? undefined : fromDisplay(field, n, units));
        }}
      />
      {unit ? (
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted">
          {unit}
        </span>
      ) : null}
    </div>
  );
}

export function PortsEditor({ value, onChange }: { value: PortGroup[]; onChange: (v: PortGroup[]) => void }) {
  const set = (i: number, patch: Partial<PortGroup>) =>
    onChange(value.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  return (
    <div className="space-y-1.5">
      {value.map((g, i) => (
        <div key={i} className="grid grid-cols-[64px_1fr_1fr_1fr_1fr_auto] items-center gap-1.5">
          <Input
            aria-label="Port count"
            type="number"
            min={1}
            value={g.count}
            onChange={(e) => set(i, { count: Math.max(1, Number(e.target.value) || 1) })}
          />
          <Select
            aria-label="Speed"
            value={g.speedMbps}
            onChange={(e) => set(i, { speedMbps: Number(e.target.value) })}
          >
            {[...new Set([...SPEEDS, g.speedMbps])].map((s) => (
              <option key={s} value={s}>
                {formatSpeed(s)}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Media"
            value={g.media}
            onChange={(e) => set(i, { media: e.target.value as PortMedia })}
          >
            {PORT_MEDIA.map((m) => (
              <option key={m} value={m}>
                {MEDIA_LABELS[m]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="PoE out"
            value={g.poe}
            onChange={(e) => set(i, { poe: e.target.value as PoeStandard })}
          >
            {POE_STANDARDS.map((p) => (
              <option key={p} value={p}>
                {p === 'none' ? 'No PoE' : POE_LABELS[p]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Role"
            value={g.role ?? 'lan'}
            onChange={(e) =>
              set(i, { role: e.target.value === 'lan' ? undefined : (e.target.value as PortGroup['role']) })
            }
          >
            <option value="lan">LAN</option>
            <option value="wan">WAN</option>
            <option value="uplink">Uplink</option>
          </Select>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Remove port group"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() => onChange([...value, { count: 1, speedMbps: 1000, media: 'rj45', poe: 'none' }])}
      >
        <Plus /> Port group
      </Button>
    </div>
  );
}

/** The spec form for one category. Unset fields are left out of `value`. */
export function SpecForm({
  category,
  value,
  onChange,
  units,
}: {
  category: string;
  value: CatalogSpecs;
  onChange: (v: CatalogSpecs) => void;
  units: UnitSystem;
}) {
  const def = catalogCategories.get(category);
  if (!def) return <p className="text-sm text-muted">Pick a category to see its specs.</p>;
  const rec = value as Record<string, unknown>;
  const set = (key: string, v: unknown) => {
    const next = { ...rec };
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete next[key];
    else next[key] = v;
    onChange(next as CatalogSpecs);
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {def.fields.map((f) => {
        const id = `spec-${f.key}`;
        const v = rec[f.key];
        const wide = f.kind === 'ports' || f.kind === 'multi' || f.kind === 'text';
        let input;
        switch (f.kind) {
          case 'ports':
            input = <PortsEditor value={(v as PortGroup[]) ?? []} onChange={(x) => set(f.key, x)} />;
            break;
          case 'bool':
            input = (
              <Select
                id={id}
                value={v == null ? '' : v ? 'yes' : 'no'}
                onChange={(e) => set(f.key, e.target.value === '' ? undefined : e.target.value === 'yes')}
              >
                <option value="">—</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            );
            break;
          case 'enum':
            input = (
              <Select
                id={id}
                value={(v as string) ?? ''}
                onChange={(e) => set(f.key, e.target.value || undefined)}
              >
                <option value="">—</option>
                {f.options?.map((o) => (
                  <option key={o} value={o}>
                    {optionLabel(f.key, o)}
                  </option>
                ))}
              </Select>
            );
            break;
          case 'multi': {
            const list = (v as string[]) ?? [];
            input = (
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 pt-1">
                {f.options?.map((o) => (
                  <label key={o} className="flex items-center gap-1.5 text-sm">
                    <Checkbox
                      checked={list.includes(o)}
                      onChange={(e) =>
                        set(f.key, e.target.checked ? [...list, o] : list.filter((x) => x !== o))
                      }
                    />
                    {optionLabel(f.key, o)}
                  </label>
                ))}
              </div>
            );
            break;
          }
          case 'text':
            input = (
              <Input
                id={id}
                value={(v as string) ?? ''}
                onChange={(e) => set(f.key, e.target.value || undefined)}
              />
            );
            break;
          default:
            input = (
              <UnitNumber
                id={id}
                field={f}
                units={units}
                value={v as number | undefined}
                onChange={(x) => set(f.key, x)}
              />
            );
        }
        return (
          <Field
            key={f.key}
            label={f.label}
            hint={f.help}
            htmlFor={id}
            className={cn(wide && 'sm:col-span-2')}
          >
            {input}
          </Field>
        );
      })}
    </div>
  );
}
