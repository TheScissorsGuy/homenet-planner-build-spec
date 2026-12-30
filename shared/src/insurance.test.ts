import { describe, expect, it } from 'vitest';
import {
  buildInsuranceReport,
  insuranceBible,
  insuranceCsvRows,
  zInsuranceSettings,
  type InsuranceDeviceInput,
} from './insurance.js';

const TODAY = '2026-06-01';
let n = 0;
const dev = (o: Partial<InsuranceDeviceInput>): InsuranceDeviceInput => ({
  id: `d${++n}`,
  name: `dev-${n}`,
  type: 'switch',
  status: 'active',
  location: 'Closet',
  hasPhoto: false,
  attachments: 0,
  ...o,
});

describe('insurance report', () => {
  it('lists what is owned: active and spare devices, not planned, retired or part of the walls', () => {
    const r = buildInsuranceReport(
      [
        dev({ name: 'a' }),
        dev({ name: 'b', status: 'spare' }),
        dev({ name: 'c', status: 'planned' }),
        dev({ name: 'd', status: 'retired' }),
        dev({ name: 'e', type: 'patch_panel' }),
        dev({ name: 'f', type: 'wall_plate' }),
      ],
      [],
      TODAY,
    );
    expect(r.items.map((i) => i.name)).toEqual(['a', 'b']);
  });

  it('values each item at the catalog price when known, else the price paid', () => {
    const r = buildInsuranceReport(
      [
        dev({ name: 'catalog', paidCents: 20000, catalogCents: 15000 }),
        dev({ name: 'paid', paidCents: 9900 }),
        dev({ name: 'none' }),
      ],
      [],
      TODAY,
    );
    const by = Object.fromEntries(r.items.map((i) => [i.name, i]));
    expect(by.catalog).toMatchObject({ valueCents: 15000, valueSource: 'catalog', paidCents: 20000 });
    expect(by.paid).toMatchObject({ valueCents: 9900, valueSource: 'paid' });
    expect(by.none).toMatchObject({ valueCents: null, valueSource: null });
    expect(r.totals).toEqual({ items: 3, paidCents: 29900, valueCents: 24900, sparesCents: 0, unvalued: 1 });
  });

  it('works out age and warranty, and what is missing for a claim', () => {
    const [i] = buildInsuranceReport(
      [dev({ purchaseDate: '2024-06-01', warrantyUntil: '2026-05-31', paidCents: 100 })],
      [],
      TODAY,
    ).items;
    expect(i).toMatchObject({ ageYears: 2, warranty: 'expired', gaps: ['serial', 'proof'] });
    const [j] = buildInsuranceReport(
      [dev({ serial: ' SN1 ', warrantyUntil: TODAY, attachments: 2, hasPhoto: true })],
      [],
      TODAY,
    ).items;
    expect(j).toMatchObject({ serial: 'SN1', warranty: 'active', proof: 3, gaps: ['value', 'date'] });
  });

  it('counts the gaps, totals by room, and says how claim-ready the list is', () => {
    const r = buildInsuranceReport(
      [
        dev({ location: 'Office', serial: 'x', paidCents: 50000, attachments: 1 }),
        dev({ location: 'Office', paidCents: 1000 }),
        dev({ location: null, serial: 'y', paidCents: 70000, attachments: 1, purchaseDate: '2025-01-01' }),
      ],
      [
        { id: 's1', description: 'SFP module', qty: 2, location: 'Bin', catalogCents: 2500 },
        { id: 's2', description: 'Used up', qty: 0, location: null },
      ],
      TODAY,
    );
    expect(r.gaps).toEqual({ serial: 1, value: 0, date: 2, proof: 1 });
    expect(r.readyPct).toBe(67); // a missing date alone doesn't stop a claim
    expect(r.byLocation).toEqual([
      { location: 'Not placed', count: 1, valueCents: 70000 },
      { location: 'Office', count: 2, valueCents: 51000 },
    ]);
    expect(r.spares).toEqual([
      { id: 's1', description: 'SFP module', qty: 2, location: 'Bin', valueCents: 5000 },
    ]);
    expect(r.totals.sparesCents).toBe(5000);
    expect(buildInsuranceReport([], [], TODAY).readyPct).toBe(100);
  });

  it('makes a spreadsheet and a printable guide from the same numbers', () => {
    const r = buildInsuranceReport(
      [dev({ name: 'nas', vendor: 'Synology', model: 'DS923+', paidCents: 59999, catalogCents: 54999 })],
      [{ id: 's', description: 'Spare drive', qty: 1, location: 'Shelf', catalogCents: 15000 }],
      TODAY,
    );
    const csv = insuranceCsvRows(r);
    expect(csv[0]).toContain('Serial number');
    expect(csv[1]).toEqual([
      'nas',
      'Switch',
      'Synology DS923+',
      null,
      'Closet',
      null,
      '599.99',
      '549.99',
      'catalog price',
      null,
      0,
      'No serial number; No purchase date; No receipt or photo',
    ]);
    expect(csv[2]![0]).toBe('Spare drive (spare × 1)');

    const settings = zInsuranceSettings.parse({
      insurer: 'Example Mutual',
      policyNumber: ' HO-1 ',
      holder: '',
    });
    expect(settings).toEqual({ holder: null, insurer: 'Example Mutual', policyNumber: 'HO-1', notes: null });
    const b = insuranceBible(r, { siteName: 'Home', revision: 'r1', settings });
    expect(b.sections.map((x) => x.title)).toEqual([
      'Summary',
      'By room',
      'Closet',
      'Spares',
      'Still to record',
    ]);
    const cover = b.sections[0]!.blocks[0]!;
    expect(cover.kind === 'table' && cover.rows).toContainEqual(['Policy number', 'HO-1']);
    expect(cover.kind === 'table' && cover.rows).toContainEqual(['Replacement cost', '$549.99']);
    expect(cover.kind === 'table' && cover.widths!.reduce((a, x) => a + x, 0)).toBeCloseTo(1);
  });
});
