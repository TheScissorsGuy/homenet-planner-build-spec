import { describe, expect, it } from 'vitest';
import {
  blockedBy,
  bomToCsv,
  budgetSummary,
  buildTimeline,
  deviceFromCatalog,
  deviceTypeFor,
  interfacesFromSpecs,
  nameBase,
  orderTasks,
  remainingQty,
  spendByYear,
  suggestDeviceNames,
  wouldCreateCycle,
  type BomLineView,
} from './project.js';
import { zBomLineCreate } from './schemas/project.js';

const line = (over: Partial<Parameters<typeof budgetSummary>[0][number]> = {}) => ({
  qty: 1,
  estCostCents: null,
  actualCostCents: null,
  status: 'planned' as const,
  vendor: null,
  ...over,
});

describe('budgetSummary', () => {
  it('totals estimate, actual and forecast per unit × qty, ignoring returned lines', () => {
    const b = budgetSummary(
      [
        line({
          qty: 4,
          estCostCents: 5000,
          actualCostCents: 4500,
          status: 'received',
          vendor: 'Shop A',
          category: 'camera',
        }),
        line({ qty: 1, estCostCents: 12000, status: 'ordered', vendor: 'shop a', category: 'switch' }),
        line({
          qty: 2,
          estCostCents: 999,
          actualCostCents: 999,
          status: 'returned',
          vendor: 'Shop B',
          category: 'cable',
        }),
        line({ qty: 3, category: 'tools' }),
      ],
      50000,
    );
    expect(b.estimateCents).toBe(20000 + 12000);
    expect(b.actualCents).toBe(18000);
    // Actual where known (18000), else the estimate (12000).
    expect(b.forecastCents).toBe(30000);
    expect(b.remainingCents).toBe(20000);
    expect(b.unpricedLines).toBe(1);
    expect(b.byStatus).toMatchObject({ received: 1, ordered: 1, returned: 1, planned: 1 });
    // Vendors merge case-insensitively; returned lines don't appear.
    expect(b.byVendor.map((v) => [v.label, v.estimateCents, v.actualCents])).toEqual([
      ['Shop A', 32000, 18000],
      ['No vendor', 0, 0],
    ]);
    expect(b.byCategory[0]).toMatchObject({ key: 'camera', label: 'Camera / NVR', actualCents: 18000 });
  });

  it('has no remaining without a budget, and goes negative when over', () => {
    expect(budgetSummary([line({ estCostCents: 100 })], null).remainingCents).toBeNull();
    expect(budgetSummary([line({ actualCostCents: 300 })], 200).remainingCents).toBe(-100);
  });
});

describe('spendByYear', () => {
  it('groups actual spend by the order date, falling back to received then updated', () => {
    const base = {
      qty: 1,
      status: 'received' as const,
      orderedAt: null,
      receivedAt: null,
      updatedAt: '2026-03-01T00:00:00Z',
    };
    expect(
      spendByYear([
        { ...base, actualCostCents: 100, orderedAt: '2025-12-30' },
        { ...base, actualCostCents: 200, qty: 2, receivedAt: '2026-01-02' },
        { ...base, actualCostCents: 50 },
        { ...base, actualCostCents: 999, status: 'returned', orderedAt: '2025-01-01' },
        { ...base, actualCostCents: null, orderedAt: '2024-01-01' },
      ]),
    ).toEqual([
      { year: 2026, actualCents: 450 },
      { year: 2025, actualCents: 100 },
    ]);
  });
});

const task = (id: string, dependsOn: string[] = [], over: Record<string, unknown> = {}) => ({
  id,
  title: id,
  status: 'todo' as 'todo' | 'doing' | 'done',
  dependsOn,
  sort: Number(id.replace(/\D/g, '')) || 0,
  startDate: null as string | null,
  dueDate: null as string | null,
  ...over,
});

describe('task graph', () => {
  it('detects cycles, including self-dependencies and long chains', () => {
    const tasks = [task('t1'), task('t2', ['t1']), task('t3', ['t2'])];
    expect(wouldCreateCycle(tasks, 't1', 't1')).toBe(true);
    expect(wouldCreateCycle(tasks, 't1', 't3')).toBe(true);
    expect(wouldCreateCycle(tasks, 't3', 't1')).toBe(false);
  });

  it('marks tasks blocked by unfinished dependencies', () => {
    const tasks = [
      task('t1', [], { status: 'done' }),
      task('t2', ['t1']),
      task('t3', ['t1', 't2']),
      task('t4', ['t3'], { status: 'done' }),
    ];
    const b = blockedBy(tasks);
    expect(b.get('t2')).toBeUndefined();
    expect(b.get('t3')).toEqual(['t2']);
    expect(b.has('t4')).toBe(false);
  });

  it('orders dependencies first and keeps sort order otherwise, even with a cycle', () => {
    expect(orderTasks([task('t1', ['t3']), task('t2'), task('t3')]).map((t) => t.id)).toEqual([
      't2',
      't3',
      't1',
    ]);
    expect(orderTasks([task('t1', ['t2']), task('t2', ['t1']), task('t3')]).map((t) => t.id)).toEqual([
      't3',
      't1',
      't2',
    ]);
  });
});

describe('buildTimeline', () => {
  it('lays out tasks and deliveries in days, flags late, conflicts and unscheduled', () => {
    const tl = buildTimeline(
      [
        task('t1', [], { startDate: '2026-05-01', dueDate: '2026-05-04', status: 'done' }),
        task('t2', ['t1'], { startDate: '2026-05-03', dueDate: '2026-05-06' }),
        task('t3', [], { dueDate: '2026-05-02' }),
        task('t4'),
      ],
      [
        { id: 'l1', label: 'Camera', status: 'ordered', expectedAt: '2026-05-05', receivedAt: null, qty: 4 },
        {
          id: 'l2',
          label: 'Cable',
          status: 'received',
          expectedAt: '2026-05-01',
          receivedAt: '2026-05-02',
          qty: 1,
        },
        { id: 'l3', label: 'Gone', status: 'returned', expectedAt: '2026-05-09', receivedAt: null, qty: 1 },
      ],
      '2026-05-05',
    )!;
    expect(tl.startDate).toBe('2026-04-29');
    expect(tl.endDate).toBe('2026-05-08');
    expect(tl.days).toBe(10);
    expect(tl.today).toBe(6);
    const row = (id: string) => tl.rows.find((r) => r.id === id)!;
    expect(row('t1')).toMatchObject({ start: 2, end: 5, late: false, conflict: false });
    // t2 starts on the 3rd but t1 is only due on the 4th.
    expect(row('t2')).toMatchObject({ start: 4, end: 7, conflict: true, late: false });
    expect(row('t3')).toMatchObject({ start: 3, end: 3, late: true });
    expect(row('l1')).toMatchObject({ kind: 'delivery', label: 'Camera ×4', start: 6, late: false });
    expect(row('l2')).toMatchObject({ start: 3, late: false });
    expect(tl.rows.find((r) => r.id === 'l3')).toBeUndefined();
    expect(tl.unscheduled).toEqual([{ id: 't4', title: 't4' }]);
    expect(tl.arrows).toEqual([{ from: 't1', to: 't2' }]);
  });

  it('is null with nothing dated or undated', () => {
    expect(buildTimeline([], [], '2026-01-01')).toBeNull();
  });
});

describe('install flow helpers', () => {
  const sw = {
    id: 'c1',
    category: 'switch',
    vendor: 'Acme',
    model: 'S8P',
    specs: {
      ports: [
        { count: 8, speedMbps: 1000, media: 'rj45' as const, poe: 'at' as const },
        { count: 2, speedMbps: 10000, media: 'sfp_plus' as const, poe: 'none' as const },
      ],
      poeBudgetW: 120,
      powerIdleW: 10,
      powerMaxW: 150,
      uHeight: 1,
    },
  };

  it('maps catalog categories to device types, refining NVRs and passive kinds', () => {
    expect(deviceTypeFor(sw)).toBe('switch');
    expect(deviceTypeFor({ category: 'camera', specs: { cameraKind: 'nvr' } })).toBe('nvr');
    expect(deviceTypeFor({ category: 'camera', specs: {} })).toBe('camera');
    expect(deviceTypeFor({ category: 'passive', specs: { passiveKind: 'patch_panel' } })).toBe('patch_panel');
    expect(deviceTypeFor({ category: 'passive', specs: { passiveKind: 'coupler' } })).toBeNull();
    expect(deviceTypeFor({ category: 'cable', specs: {} })).toBeNull();
  });

  it('pre-fills a device from the catalog with numbered ports', () => {
    const d = deviceFromCatalog(sw)!;
    expect(d).toMatchObject({
      type: 'switch',
      vendor: 'Acme',
      poeBudgetW: 120,
      rackUnits: 1,
      poeDrawW: null,
      catalogItemId: 'c1',
    });
    expect(d.interfaces.map((i) => i.name)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', 'sfp1', 'sfp2']);
    expect(d.interfaces[0]).toMatchObject({ poeCapable: true, poeStandard: 'at', speedMbps: 1000 });
    expect(deviceFromCatalog({ ...sw, category: 'cable' })).toBeNull();
  });

  it('names router ports eth/wan, skips Wi-Fi radios, and gives patch panels n ports', () => {
    const names = interfacesFromSpecs('firewall', {
      ports: [
        { count: 1, speedMbps: 2500, media: 'rj45', poe: 'none', role: 'wan' },
        { count: 3, speedMbps: 1000, media: 'rj45', poe: 'none' },
        { count: 1, speedMbps: 1200, media: 'wifi', poe: 'none' },
      ],
    }).map((i) => i.name);
    expect(names).toEqual(['wan', 'eth0', 'eth1', 'eth2']);
    expect(interfacesFromSpecs('patch_panel', { passiveKind: 'patch_panel', portCount: 24 })).toHaveLength(
      24,
    );
    expect(interfacesFromSpecs('keystone', { passiveKind: 'keystone' }).map((i) => i.name)).toEqual(['1']);
    const cam = deviceFromCatalog({
      id: 'c2',
      category: 'camera',
      vendor: null,
      model: null,
      specs: { poeIn: 'af', poeInW: 6 },
    })!;
    expect(cam.poeDrawW).toBe(6);
  });

  it('suggests unique names and counts what is left to install', () => {
    expect(nameBase('Managed 8-port 1G PoE+ switch (120 W)')).toBe('managed-8-port-1g-poe-switch');
    expect(suggestDeviceNames('cam', 3, ['CAM-1', 'cam-3'])).toEqual(['cam-2', 'cam-4', 'cam-5']);
    expect(remainingQty({ qty: 5, installedQty: 2, sparesQty: 1 })).toBe(2);
    expect(remainingQty({ qty: 1, installedQty: 1, sparesQty: 1 })).toBe(0);
  });
});

describe('BOM contracts and export', () => {
  it('requires a catalog item or a description', () => {
    expect(zBomLineCreate.safeParse({ projectId: 'p' }).success).toBe(false);
    expect(zBomLineCreate.safeParse({ projectId: 'p', description: 'Velcro' }).success).toBe(true);
  });

  it('exports CSV with unit and line totals, quoting where needed', () => {
    const l = {
      label: 'Cable, Cat6 "riser"',
      category: 'cable',
      qty: 2,
      status: 'ordered',
      vendor: 'Shop',
      orderNo: 'A1',
      estCostCents: 1050,
      actualCostCents: null,
      orderedAt: '2026-01-01',
      expectedAt: null,
      receivedAt: null,
      notes: null,
    } as unknown as BomLineView;
    const csv = bomToCsv([l]).split('\n');
    expect(csv[0]).toMatch(/^Item,Category,Qty,Status/);
    expect(csv[1]).toBe(
      '"Cable, Cat6 ""riser""",Cable (bulk / patch),2,ordered,Shop,A1,10.50,,21.00,,2026-01-01,,,',
    );
  });
});
