import { describe, expect, it } from 'vitest';
import { analyzeRack, canPlace, firstFreeU, occupantTop, type RackInput, type RackOccupant } from './rack.js';
import {
  blendedPricePerKwh,
  downstreamLoad,
  monthlyCostCents,
  monthlyKwh,
  peakHours,
  protectingUps,
  upsReport,
  type PowerFeed,
} from './power.js';
import { addDays, ageMonths, daysBetween, formatAge, lifecycleStatus, spareState } from './lifecycle.js';

const rack: RackInput = { id: 'r', name: 'Rack', uHeight: 12, depthMm: 450, maxWeightG: 30_000 };
const occ = (id: string, u: number, extra: Partial<RackOccupant> = {}): RackOccupant => ({
  id,
  kind: 'device',
  name: id,
  u,
  units: 1,
  face: 'front',
  depthMm: 200,
  weightG: 2000,
  powerIdleW: 10,
  powerMaxW: 20,
  ...extra,
});

describe('rack analysis', () => {
  it('totals U, weight, power and heat', () => {
    const a = analyzeRack(rack, [
      occ('a', 1, { units: 2 }),
      occ('b', 5, { weightG: null, powerIdleW: null }),
    ]);
    expect(a.totals).toMatchObject({ uUsed: 3, uFree: 9, weightG: 2000, unknownWeight: 1 });
    expect(a.totals.powerIdleW).toBe(30); // b falls back to its max
    expect(a.totals.powerMaxW).toBe(40);
    expect(a.totals.btuHrIdle).toBe(102);
    expect(a.issues).toEqual([]);
  });

  it('finds overlaps on one face only', () => {
    const a = analyzeRack(rack, [
      occ('a', 3, { units: 2 }),
      occ('b', 4),
      occ('c', 3, { face: 'rear', depthMm: 100 }),
    ]);
    expect(a.issues.map((i) => [i.code, i.ids])).toEqual([['overlap', ['a', 'b']]]);
  });

  it('flags overflow, too-deep gear and front/rear clashes', () => {
    const a = analyzeRack(rack, [
      occ('top', 12, { units: 2 }),
      occ('deep', 1, { depthMm: 500 }),
      occ('f', 6, { depthMm: 300 }),
      occ('r', 6, { face: 'rear', depthMm: 200 }),
    ]);
    expect(a.issues.map((i) => i.code).sort()).toEqual(['depth', 'depth-clash', 'overflow']);
    expect(a.issues.find((i) => i.code === 'depth-clash')!.message).toContain('500 mm');
  });

  it('checks the weight rating', () => {
    const a = analyzeRack(rack, [occ('a', 1, { weightG: 25_000 }), occ('b', 2, { weightG: 6_000 })]);
    expect(a.issues).toEqual([expect.objectContaining({ code: 'weight', ids: ['r'] })]);
    expect(analyzeRack({ ...rack, maxWeightG: null }, [occ('a', 1, { weightG: 99_000 })]).issues).toEqual([]);
  });

  it('lists free front ranges and the first slot that fits', () => {
    const a = analyzeRack(rack, [
      occ('a', 1, { units: 2 }),
      occ('b', 5),
      occ('c', 8, { face: 'rear', depthMm: 50 }),
    ]);
    expect(a.freeFront).toEqual([
      { u: 3, units: 2 },
      { u: 6, units: 7 },
    ]);
    expect(firstFreeU(a, 3)).toBe(6);
    expect(firstFreeU(a, 8)).toBeNull();
    expect(occupantTop({ u: 4, units: 3 })).toBe(6);
  });

  it('checks a move without colliding with itself', () => {
    const list = [occ('a', 1, { units: 2 }), occ('b', 4)];
    expect(canPlace(rack, list, { ...list[0]!, u: 2 })).toEqual([]);
    expect(canPlace(rack, list, { ...list[0]!, u: 3 }).map((i) => i.code)).toEqual(['overlap']);
  });
});

describe('power', () => {
  const draw: Record<string, { idleW: number; maxW: number }> = {
    ups: { idleW: 10, maxW: 10 },
    pdu: { idleW: 0, maxW: 0 },
    fw: { idleW: 15, maxW: 25 },
    sw: { idleW: 30, maxW: 60 },
    pi: { idleW: 4, maxW: 6 },
  };
  const own = (id: string) => draw[id] ?? { idleW: 0, maxW: 0 };
  const feeds: PowerFeed[] = [
    { outletId: 'w1', sourceType: 'wall', sourceDeviceId: null, deviceId: 'ups', battery: true },
    { outletId: 'u1', sourceType: 'ups', sourceDeviceId: 'ups', deviceId: 'fw', battery: true },
    { outletId: 'u2', sourceType: 'ups', sourceDeviceId: 'ups', deviceId: 'pdu', battery: true },
    { outletId: 'u3', sourceType: 'ups', sourceDeviceId: 'ups', deviceId: 'pi', battery: false },
    { outletId: 'p1', sourceType: 'pdu', sourceDeviceId: 'pdu', deviceId: 'sw', battery: true },
  ];

  it('sums what a UPS feeds, through PDUs, with or without surge outlets', () => {
    expect(downstreamLoad('ups', feeds, own, { includeSelf: false, batteryOnly: true })).toEqual({
      idleW: 45,
      maxW: 85,
    });
    expect(downstreamLoad('ups', feeds, own, { includeSelf: false })).toEqual({ idleW: 49, maxW: 91 });
  });

  it('survives a feed loop', () => {
    const loop: PowerFeed[] = [
      { outletId: 'a', sourceType: 'pdu', sourceDeviceId: 'pdu', deviceId: 'sw', battery: true },
      { outletId: 'b', sourceType: 'pdu', sourceDeviceId: 'sw', deviceId: 'pdu', battery: true },
    ];
    expect(downstreamLoad('pdu', loop, own)).toEqual({ idleW: 30, maxW: 60 });
    expect(protectingUps('sw', loop)).toBeNull();
  });

  it('finds the UPS that protects a device', () => {
    expect(protectingUps('fw', feeds)).toBe('ups');
    expect(protectingUps('sw', feeds)).toBe('ups');
    expect(protectingUps('pi', feeds)).toBeNull(); // surge-only
    expect(protectingUps('ups', feeds)).toBeNull(); // on the wall
    expect(protectingUps('nothing', feeds)).toBeNull();
  });

  it('reports UPS load and runtime', () => {
    const r = upsReport(
      { watts: 900, va: 1500, batteryWh: 200, runtimeTargetMin: 30 },
      { idleW: 100, maxW: 300 },
    );
    expect(r.loadPct).toBe(33);
    expect(r.overloaded).toBe(false);
    expect(r.runtimeIdleMin).toBe(92); // 200 × 0.85 × 0.9 × 60 / 100
    expect(r.runtimeMaxMin).toBe(31);
    expect(r.belowTarget).toBe(false);
    const over = upsReport(
      { watts: 200, va: null, batteryWh: null, runtimeTargetMin: 10 },
      { idleW: 150, maxW: 250 },
    );
    expect(over).toMatchObject({ overloaded: true, loadPct: 125, runtimeIdleMin: null, belowTarget: false });
  });

  it('prices energy with or without time-of-use', () => {
    expect(monthlyKwh(100)).toBe(73);
    expect(monthlyCostCents(100, 0.15)).toBe(1095);
    expect(peakHours({ peakStartHour: 16, peakEndHour: 21 })).toBe(5);
    expect(peakHours({ peakStartHour: 22, peakEndHour: 6 })).toBe(8);
    expect(blendedPricePerKwh(0.12, null)).toBe(0.12);
    const tou = { enabled: true, peakPricePerKwh: 0.36, peakStartHour: 16, peakEndHour: 22 };
    expect(blendedPricePerKwh(0.12, tou)).toBeCloseTo(0.18); // 6 h at 0.36, 18 h at 0.12
    expect(blendedPricePerKwh(0.12, { ...tou, enabled: false })).toBe(0.12);
  });
});

describe('lifecycle and spares', () => {
  const today = '2026-12-16';

  it('does date arithmetic in whole days', () => {
    expect(daysBetween('2026-12-16', '2027-01-15')).toBe(30);
    expect(daysBetween('2024-03-01', '2024-02-28')).toBe(-2); // leap year
    expect(addDays('2026-12-30', 5)).toBe('2027-01-04');
  });

  it('computes age in whole months', () => {
    expect(ageMonths('2024-12-17', today)).toBe(23);
    expect(ageMonths('2024-12-16', today)).toBe(24);
    expect(ageMonths(null, today)).toBeNull();
    expect(ageMonths('2027-01-01', today)).toBe(0);
    expect(formatAge(24)).toBe('2 y');
    expect(formatAge(29)).toBe('2 y 5 mo');
    expect(formatAge(5)).toBe('5 mo');
  });

  it('raises reminders inside the window', () => {
    const s = lifecycleStatus(
      {
        purchaseDate: '2022-01-10',
        warrantyUntil: '2027-01-15',
        eolDate: '2026-11-01',
        replaceOn: '2028-01-01',
      },
      today,
      60,
    );
    expect(s).toMatchObject({ ageMonths: 59, warranty: 'soon', eol: 'past', replace: 'ok' });
    expect(s.reminders.map((r) => [r.kind, r.days])).toEqual([
      ['warranty', 30],
      ['eol', -45],
    ]);
    expect(s.reminders[0]!.message).toBe('Warranty ends in 30 days');
    expect(s.reminders[1]!.message).toContain('Out of vendor support since 2026-11-01');
  });

  it('keeps an expired warranty as a state, not a reminder', () => {
    const s = lifecycleStatus({ warrantyUntil: '2025-01-01', replaceOn: today }, today, 30);
    expect(s.warranty).toBe('past');
    expect(s.reminders).toEqual([expect.objectContaining({ kind: 'replace', state: 'soon', days: 0 })]);
    expect(s.reminders[0]!.message).toBe('Planned replacement today');
    expect(lifecycleStatus({}, today, 30)).toMatchObject({ warranty: 'none', eol: 'none', reminders: [] });
  });

  it('grades spare stock', () => {
    expect(spareState(0, 1)).toBe('out');
    expect(spareState(1, 2)).toBe('low');
    expect(spareState(2, 2)).toBe('ok');
    expect(spareState(0, 0)).toBe('ok');
  });
});
