/**
 * Insurance asset report: what the household owns on the network, with what was paid, what it
 * would cost to replace, serial numbers and where each thing is: the list an insurer asks for
 * after a fire, flood or burglary. Built from the inventory on every request; nothing here is
 * sent anywhere. Also says what's missing (no serial, no value, no receipt or photo) so the list
 * can be made claim-ready before it's needed.
 */
import { z } from 'zod';
import { DEVICE_TYPE_LABELS, type DeviceType } from './enums.js';
import { daysBetween } from './lifecycle.js';
import type { Bible, BibleBlock } from './docs.js';

export const INSURANCE_SETTINGS_KEY = 'insurance';

const zText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);

export const zInsuranceSettings = z.object({
  /** Whose policy it is, as on the policy ("Alex and Sam Rivera"). */
  holder: zText(120).default(null),
  insurer: zText(120).default(null),
  policyNumber: zText(60).default(null),
  /** Shown on the cover: "Kept at …", "Updated after the move", etc. */
  notes: zText(1000).default(null),
});
export type InsuranceSettings = z.infer<typeof zInsuranceSettings>;
/** A change: only the fields sent (no defaults, so a missing field keeps its value). */
export const zInsuranceSettingsPatch = z.object({
  holder: zText(120).optional(),
  insurer: zText(120).optional(),
  policyNumber: zText(60).optional(),
  notes: zText(1000).optional(),
});

/** Part of the house, not contents: they go with the walls. */
export const INSURANCE_EXCLUDED_TYPES: readonly DeviceType[] = ['patch_panel', 'wall_plate', 'keystone'];

export interface InsuranceDeviceInput {
  id: string;
  name: string;
  type: DeviceType;
  status: string;
  vendor?: string | null;
  model?: string | null;
  serial?: string | null;
  location: string | null;
  purchaseDate?: string | null;
  paidCents?: number | null;
  /** Latest catalog price of the linked item (USD), or null. */
  catalogCents?: number | null;
  warrantyUntil?: string | null;
  hasPhoto: boolean;
  /** Files attached to the device (receipts, photos, manuals). */
  attachments: number;
}

export interface InsuranceSpareInput {
  id: string;
  description: string;
  qty: number;
  location: string | null;
  catalogCents?: number | null;
}

export type InsuranceGap = 'serial' | 'value' | 'date' | 'proof';
export const INSURANCE_GAP_LABELS: Record<InsuranceGap, string> = {
  serial: 'No serial number',
  value: 'No price paid or catalog price',
  date: 'No purchase date',
  proof: 'No receipt or photo',
};

export interface InsuranceItem {
  id: string;
  name: string;
  kind: string;
  make: string | null;
  serial: string | null;
  location: string;
  status: string;
  purchaseDate: string | null;
  ageYears: number | null;
  paidCents: number | null;
  /** Replacement cost: today's catalog price when the item is linked, else what was paid. */
  valueCents: number | null;
  valueSource: 'catalog' | 'paid' | null;
  warranty: 'active' | 'expired' | null;
  proof: number;
  gaps: InsuranceGap[];
}

export interface InsuranceSpare {
  id: string;
  description: string;
  qty: number;
  location: string;
  valueCents: number | null;
}

export interface InsuranceReport {
  generatedOn: string;
  items: InsuranceItem[];
  spares: InsuranceSpare[];
  byLocation: Array<{ location: string; count: number; valueCents: number }>;
  totals: {
    items: number;
    paidCents: number;
    valueCents: number;
    sparesCents: number;
    /** Items with no value at all: the total is low by whatever they're worth. */
    unvalued: number;
  };
  gaps: Record<InsuranceGap, number>;
  /** Share of items with a serial, a value and a receipt or photo (0–100). */
  readyPct: number;
}

export const NOT_PLACED = 'Not placed';

const ageOf = (date: string | null | undefined, today: string) =>
  date ? Math.max(0, Math.round((daysBetween(date, today) / 365.25) * 10) / 10) : null;

export function buildInsuranceReport(
  devices: InsuranceDeviceInput[],
  spares: InsuranceSpareInput[],
  today: string,
): InsuranceReport {
  const items: InsuranceItem[] = devices
    .filter(
      (d) => (d.status === 'active' || d.status === 'spare') && !INSURANCE_EXCLUDED_TYPES.includes(d.type),
    )
    .map((d) => {
      const paid = d.paidCents ?? null;
      const value = d.catalogCents ?? paid;
      const proof = d.attachments + (d.hasPhoto ? 1 : 0);
      const gaps: InsuranceGap[] = [];
      if (!d.serial?.trim()) gaps.push('serial');
      if (value == null) gaps.push('value');
      if (!d.purchaseDate) gaps.push('date');
      if (!proof) gaps.push('proof');
      return {
        id: d.id,
        name: d.name,
        kind: DEVICE_TYPE_LABELS[d.type] ?? d.type,
        make: [d.vendor, d.model].filter(Boolean).join(' ') || null,
        serial: d.serial?.trim() || null,
        location: d.location || NOT_PLACED,
        status: d.status,
        purchaseDate: d.purchaseDate ?? null,
        ageYears: ageOf(d.purchaseDate, today),
        paidCents: paid,
        valueCents: value,
        valueSource: (d.catalogCents != null
          ? 'catalog'
          : paid != null
            ? 'paid'
            : null) as InsuranceItem['valueSource'],
        warranty: (d.warrantyUntil
          ? d.warrantyUntil >= today
            ? 'active'
            : 'expired'
          : null) as InsuranceItem['warranty'],
        proof,
        gaps,
      };
    })
    .sort((a, b) => a.location.localeCompare(b.location) || a.name.localeCompare(b.name));

  const spareRows: InsuranceSpare[] = spares
    .filter((s) => s.qty > 0)
    .map((s) => ({
      id: s.id,
      description: s.description,
      qty: s.qty,
      location: s.location || NOT_PLACED,
      valueCents: s.catalogCents != null ? s.catalogCents * s.qty : null,
    }));

  const locs = new Map<string, { count: number; valueCents: number }>();
  for (const i of items) {
    const l = locs.get(i.location) ?? { count: 0, valueCents: 0 };
    l.count++;
    l.valueCents += i.valueCents ?? 0;
    locs.set(i.location, l);
  }
  const gaps = { serial: 0, value: 0, date: 0, proof: 0 } as Record<InsuranceGap, number>;
  for (const i of items) for (const g of i.gaps) gaps[g]++;
  const ready = items.filter((i) => !i.gaps.some((g) => g !== 'date')).length;

  return {
    generatedOn: today,
    items,
    spares: spareRows,
    byLocation: [...locs]
      .map(([location, v]) => ({ location, ...v }))
      .sort((a, b) => b.valueCents - a.valueCents || a.location.localeCompare(b.location)),
    totals: {
      items: items.length,
      paidCents: items.reduce((a, i) => a + (i.paidCents ?? 0), 0),
      valueCents: items.reduce((a, i) => a + (i.valueCents ?? 0), 0),
      sparesCents: spareRows.reduce((a, s) => a + (s.valueCents ?? 0), 0),
      unvalued: gaps.value,
    },
    gaps,
    readyPct: items.length ? Math.round((ready / items.length) * 100) : 100,
  };
}

/** Column widths as shares of the page (the printed tables take fractions). */
const cols = (...w: number[]) => w.map((x) => x / w.reduce((a, b) => a + b, 0));
const usd = (c: number | null) =>
  c == null
    ? ''
    : `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The same report as a spreadsheet (one row per item, then the spares). */
export function insuranceCsvRows(r: InsuranceReport): Array<Array<string | number | null>> {
  return [
    [
      'Item',
      'Kind',
      'Make and model',
      'Serial number',
      'Location',
      'Purchase date',
      'Price paid (USD)',
      'Replacement cost (USD)',
      'Replacement cost from',
      'Warranty',
      'Receipts and photos',
      'Missing',
    ],
    ...r.items.map((i) => [
      i.name,
      i.kind,
      i.make,
      i.serial,
      i.location,
      i.purchaseDate,
      i.paidCents == null ? null : (i.paidCents / 100).toFixed(2),
      i.valueCents == null ? null : (i.valueCents / 100).toFixed(2),
      i.valueSource === 'catalog' ? 'catalog price' : i.valueSource === 'paid' ? 'price paid' : null,
      i.warranty,
      i.proof,
      i.gaps.map((g) => INSURANCE_GAP_LABELS[g]).join('; '),
    ]),
    ...r.spares.map((s) => [
      `${s.description} (spare × ${s.qty})`,
      'Spare',
      null,
      null,
      s.location,
      null,
      null,
      s.valueCents == null ? null : (s.valueCents / 100).toFixed(2),
      s.valueCents == null ? null : 'catalog price',
      null,
      null,
      null,
    ]),
  ];
}

/** The printable version, in the same layout as the other printed guides. */
export function insuranceBible(
  r: InsuranceReport,
  meta: { siteName: string; address?: string | null; revision: string; settings: InsuranceSettings },
): Bible {
  const s = meta.settings;
  const cover: BibleBlock[] = [
    {
      kind: 'table',
      head: ['Detail', ''],
      widths: cols(1, 2),
      rows: [
        ['Home', [meta.siteName, meta.address].filter(Boolean).join(', ')],
        ...(s.holder ? [['Policy holder', s.holder]] : []),
        ...(s.insurer ? [['Insurer', s.insurer]] : []),
        ...(s.policyNumber ? [['Policy number', s.policyNumber]] : []),
        ['Items', String(r.totals.items)],
        ['Price paid', usd(r.totals.paidCents)],
        ['Replacement cost', usd(r.totals.valueCents)],
        ...(r.totals.sparesCents ? [['Spares (not in use)', usd(r.totals.sparesCents)]] : []),
      ],
    },
    {
      kind: 'para',
      text:
        'Replacement cost is the latest catalog price for the same model where one is known, otherwise the price paid. ' +
        'Patch panels, wall plates and keystones are part of the building and are left out.',
    },
  ];
  if (r.totals.unvalued)
    cover.push({
      kind: 'note',
      text: `${r.totals.unvalued} item(s) have no price, so the totals are low by what they're worth.`,
    });
  if (s.notes) cover.push({ kind: 'para', text: s.notes });

  const sections: Bible['sections'] = [{ title: 'Summary', blocks: cover }];
  sections.push({
    title: 'By room',
    blocks: [
      {
        kind: 'table',
        head: ['Location', 'Items', 'Replacement cost'],
        widths: cols(3, 1, 2),
        rows: r.byLocation.map((l) => [l.location, String(l.count), usd(l.valueCents)]),
      },
    ],
  });
  for (const loc of [...new Set(r.items.map((i) => i.location))]) {
    sections.push({
      title: loc,
      blocks: [
        {
          kind: 'table',
          head: ['Item', 'Make and model', 'Serial', 'Bought', 'Paid', 'Replace'],
          widths: cols(2.2, 2.6, 2, 1.4, 1.2, 1.2),
          rows: r.items
            .filter((i) => i.location === loc)
            .map((i) => [
              `${i.name}\n${i.kind}`,
              i.make ?? '',
              i.serial ?? '(missing)',
              i.purchaseDate ?? '',
              usd(i.paidCents),
              usd(i.valueCents),
            ]),
        },
      ],
    });
  }
  if (r.spares.length)
    sections.push({
      title: 'Spares',
      blocks: [
        {
          kind: 'table',
          head: ['Spare', 'Qty', 'Location', 'Replace'],
          widths: cols(3, 0.8, 2, 1.2),
          rows: r.spares.map((x) => [x.description, String(x.qty), x.location, usd(x.valueCents)]),
        },
      ],
    });
  const missing = r.items.filter((i) => i.gaps.length);
  if (missing.length)
    sections.push({
      title: 'Still to record',
      blocks: [
        {
          kind: 'para',
          text: 'Before a claim is needed: note these, and keep receipts and photos with the plan.',
        },
        {
          kind: 'table',
          head: ['Item', 'Missing'],
          widths: cols(2, 4),
          rows: missing.map((i) => [i.name, i.gaps.map((g) => INSURANCE_GAP_LABELS[g]).join(', ')]),
        },
      ],
    });
  return {
    title: 'Home network: insurance inventory',
    subtitle: meta.siteName,
    revision: meta.revision,
    generatedOn: r.generatedOn,
    sections,
  };
}
