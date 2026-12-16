import { describe, expect, it } from 'vitest';
import type { CatalogListItem } from './build.js';
import {
  alongsidePowerMm,
  conduitFill,
  conduitsUsed,
  constrainAngle,
  defaultMountHeight,
  innerArea,
  materialsTakeoff,
  parallelOverlapMm,
  pointInPolygon,
  polygonArea,
  polygonCentroid,
  projectOnSegment,
  rackHeightMm,
  risersUsed,
  runLength,
  runPath,
  runWarnings,
  scheduleRows,
  scheduleToCsv,
  snapPoint,
  type FloorLevel,
  type PlanRun,
  type TakeoffRunInput,
} from './floorplan.js';
import { zCablingSettings, type Point } from './schemas/floorplan.js';

const settings = zCablingSettings.parse({});
const square: Point[] = [
  [0, 0],
  [4000, 0],
  [4000, 3000],
  [0, 3000],
];

describe('geometry', () => {
  it('measures polygons', () => {
    expect(polygonArea(square)).toBe(12_000_000);
    expect(polygonCentroid(square)).toEqual([2000, 1500]);
    expect(pointInPolygon([1000, 1000], square)).toBe(true);
    expect(pointInPolygon([4000, 1500], square)).toBe(true); // on the edge
    expect(pointInPolygon([5000, 1000], square)).toBe(false);
  });

  it('projects onto a segment, clamped to its ends', () => {
    expect(projectOnSegment([500, 300], [0, 0], [1000, 0])).toEqual({ point: [500, 0], t: 0.5, dist: 300 });
    expect(projectOnSegment([-200, 0], [0, 0], [1000, 0]).point).toEqual([0, 0]);
  });

  it('snaps to a point first, then a segment, then the grid', () => {
    const t = {
      grid: 100,
      points: [[1000, 1000]] as Point[],
      segments: [
        [
          [0, 0],
          [0, 5000],
        ],
      ] as Array<[Point, Point]>,
      tolerance: 80,
    };
    expect(snapPoint([1050, 1020], t)).toEqual({ point: [1000, 1000], kind: 'point' });
    expect(snapPoint([60, 2345], t)).toEqual({ point: [0, 2345], kind: 'segment' });
    expect(snapPoint([333, 2345], t)).toEqual({ point: [300, 2300], kind: 'grid' });
    expect(snapPoint([333, 2345], { ...t, grid: 0 }).kind).toBe('none');
  });

  it('constrains drawing to 45° steps', () => {
    const [x, y] = constrainAngle([0, 0], [1000, 80]);
    expect(Math.round(x)).toBe(1003);
    expect(Math.round(y)).toBe(0);
  });
});

describe('run length', () => {
  const floors = new Map<string, FloorLevel>([
    ['g', { elevationMm: 0, ceilingHeightMm: 2740 }],
    ['u', { elevationMm: 3050, ceilingHeightMm: 2440 }],
  ]);

  it('adds path, drops, slack and termination, then rounds up', () => {
    const r = runLength(
      {
        a: { floorId: 'g', at: [0, 0], heightMm: 300 },
        b: { floorId: 'g', at: [10_000, 0], heightMm: 'ceiling' },
        segments: [{ floorId: 'g', points: [] }],
        runHeightMm: null,
        slackMm: 1200,
        terminationMm: 300,
      },
      floors,
      305,
    )!;
    // 10 000 along the ceiling + (2740 − 300) drop at A + 0 at the ceiling AP + 1200 + 300 = 13 940.
    expect(r).toMatchObject({ horizontalMm: 10_000, dropsMm: 2440, climbMm: 0, rawMm: 13_940 });
    expect(r.totalMm).toBe(46 * 305);
  });

  it('climbs between floors through a riser', () => {
    const r = runLength(
      {
        a: { floorId: 'g', at: [0, 0], heightMm: 300 },
        b: { floorId: 'u', at: [5000, 4000], heightMm: 300 },
        segments: [
          { floorId: 'g', points: [[5000, 0]] },
          { floorId: 'u', points: [[5000, 0]] },
        ],
        runHeightMm: null,
        slackMm: 0,
        terminationMm: 0,
      },
      floors,
      1,
    )!;
    // Run heights: ground 2740, upstairs 3050 + 2440 = 5490 → climb 2750.
    // Drops: 2740 − 300 = 2440 and 5490 − 3350 = 2140.
    expect(r).toMatchObject({ horizontalMm: 9000, climbMm: 2750, dropsMm: 4580, totalMm: 16_330 });
  });

  it('uses the route height and room ceilings when given', () => {
    const base = {
      a: { floorId: 'g', at: [0, 0] as Point, heightMm: 300 },
      b: { floorId: 'g', at: [2000, 0] as Point, heightMm: 1200, roomCeilingMm: 3500 },
      segments: [],
      slackMm: 0,
      terminationMm: 0,
    };
    // Under the floor (run height 0): the drops are just the two mount heights.
    expect(runLength({ ...base, runHeightMm: 0 }, floors, 1)!.dropsMm).toBe(1500);
    // At the ceiling: B's room has a 3.5 m ceiling.
    expect(runLength({ ...base, runHeightMm: null }, floors, 1)!.dropsMm).toBe(2440 + 2300);
    expect(runLength({ ...base, a: { ...base.a, floorId: 'x' }, runHeightMm: null }, floors, 1)).toBeNull();
  });

  it('has sensible default heights', () => {
    expect(defaultMountHeight('access_point')).toBe('ceiling');
    expect(defaultMountHeight('desktop')).toBe(750);
    expect(defaultMountHeight('wall_plate')).toBe(300);
    expect(rackHeightMm(1)).toBe(22);
    expect(rackHeightMm(10)).toBe(422);
  });
});

describe('fill, containment and proximity', () => {
  it('applies the NEC fill limits', () => {
    const area = innerArea({ innerDiameterMm: 21 })!; // ~346 mm² (½" EMT)
    const three = conduitFill(area, 'conduit', ['cat6', 'cat6', 'cat6'])!;
    expect(three).toMatchObject({ limitPct: 40, over: false });
    expect(three.pct).toBeCloseTo(26.2, 0);
    expect(conduitFill(innerArea({ innerDiameterMm: 16 }), 'conduit', ['cat6a', 'cat6a'])!).toMatchObject({
      limitPct: 31,
      over: true,
    });
    expect(conduitFill(area, 'conduit', ['cat6'])!.limitPct).toBe(53);
    expect(conduitFill(null, 'conduit', ['cat6'])).toBeNull();
    expect(innerArea({ innerAreaMm2: 500, innerDiameterMm: 21 })).toBe(500);
  });

  const path = runPath({
    a: { floorId: 'g', at: [0, 0], heightMm: 300 },
    b: { floorId: 'u', at: [6000, 2000], heightMm: 300 },
    segments: [
      {
        floorId: 'g',
        points: [
          [0, 1000],
          [6000, 1000],
        ],
      },
      { floorId: 'u', points: [[6000, 1000]] },
    ],
  });

  it('finds the conduits a run follows and the risers it climbs', () => {
    const conduits = [
      {
        id: 'along',
        floorId: 'g',
        path: [
          [-100, 1000],
          [7000, 1000],
        ] as Point[],
      },
      {
        id: 'crossing',
        floorId: 'g',
        path: [
          [3000, -500],
          [3000, 2500],
        ] as Point[],
      },
      {
        id: 'other-floor',
        floorId: 'u',
        path: [
          [-100, 1000],
          [7000, 1000],
        ] as Point[],
      },
    ];
    expect(conduitsUsed(path, conduits)).toEqual(['along']);
    expect(
      risersUsed(path, [
        { id: 'r1', x: 6010, y: 990 },
        { id: 'far', x: 0, y: 0 },
      ]),
    ).toEqual(['r1']);
  });

  it('measures how far a run follows a power line', () => {
    expect(
      parallelOverlapMm(
        [
          [0, 0],
          [2000, 0],
        ],
        [
          [0, 100],
          [2000, 100],
        ],
        150,
        20,
      ),
    ).toBeCloseTo(2000);
    expect(
      parallelOverlapMm(
        [
          [0, 0],
          [2000, 0],
        ],
        [
          [0, 400],
          [2000, 400],
        ],
        150,
        20,
      ),
    ).toBe(0);
    expect(
      parallelOverlapMm(
        [
          [0, 0],
          [2000, 0],
        ],
        [
          [1000, -500],
          [1000, 500],
        ],
        150,
        20,
      ),
    ).toBe(0);
    expect(
      parallelOverlapMm(
        [
          [0, 0],
          [2000, 0],
        ],
        [
          [1500, 50],
          [4000, 50],
        ],
        150,
        20,
      ),
    ).toBeCloseTo(500);
    const power = [
      {
        floorId: 'g',
        points: [
          [1000, 1080],
          [4000, 1080],
        ] as Point[],
      },
    ];
    expect(alongsidePowerMm(path, power)).toBe(3000);
    expect(alongsidePowerMm(path, [{ ...power[0]!, floorId: 'u' }])).toBe(0);
  });

  it('warns about reach and power', () => {
    expect(runWarnings({ cableType: 'cat6', lengthMm: 101_000, powerOverlapMm: 0 }, 'metric')).toEqual([
      'Longer than 100 m, the reach for this cable type',
    ]);
    expect(
      runWarnings({ cableType: 'fiber_om4', lengthMm: 101_000, powerOverlapMm: 1500 }, 'metric'),
    ).toEqual(['Runs alongside a power line for 1.5 m']);
  });
});

describe('materials take-off', () => {
  const cat = (id: string, category: string, name: string, specs: object, cents: number | null = null) =>
    ({ id, category, name, specs, latestPriceCents: cents }) as unknown as CatalogListItem;
  const catalog = [
    cat(
      'bulk6',
      'cable',
      'Cat6 bulk cable, 305 m box (CMR)',
      { cableKind: 'bulk', cableType: 'cat6', lengthMm: 305_000 },
      16_000,
    ),
    cat('ks6', 'passive', 'Cat6 keystone jack', { passiveKind: 'keystone', cableType: 'cat6' }, 400),
    cat('wp2', 'passive', 'Wall plate, 2 ports', { passiveKind: 'wall_plate', portCount: 2 }),
    cat('p1m', 'cable', 'Cat6 patch cable, 1 m', { cableKind: 'patch', cableType: 'cat6', lengthMm: 1000 }),
    cat('c1in', 'conduit', '1" flexible conduit (per 30 m)', {
      conduitKind: 'conduit',
      diameterMm: 25,
      lengthMm: 30_000,
    }),
    cat('ties', 'tool', 'Hook-and-loop cable ties (100)', { toolKind: 'ties' }),
  ];
  const plateRun = (plate: string, len: number | null): TakeoffRunInput => ({
    cableType: 'cat6',
    lengthMm: len,
    ends: [
      { deviceId: plate, deviceType: 'wall_plate', face: 'rear', plateGangs: 2 },
      { deviceId: 'pp', deviceType: 'patch_panel', face: 'rear' },
    ],
  });
  const runs: TakeoffRunInput[] = [
    plateRun('wp-a', 20_000),
    plateRun('wp-a', 22_000),
    plateRun('wp-b', 18_000),
    plateRun('wp-c', null), // unrouted: terminations still count, cable doesn't
    {
      cableType: 'cat6',
      lengthMm: 30_000,
      ends: [
        { deviceId: 'cam', deviceType: 'camera', face: null },
        { deviceId: 'pp', deviceType: 'patch_panel', face: 'rear' },
      ],
    },
    { cableType: 'dac', lengthMm: 2400, ends: [] },
  ];
  const t = materialsTakeoff(
    runs,
    [{ kind: 'conduit', innerDiameterMm: 25, lengthMm: 45_000 }],
    settings,
    catalog,
    'metric',
  );
  const line = (key: string) => t.lines.find((l) => l.key === key);

  it('buys bulk cable by the box with waste', () => {
    expect(t.unmeasured).toBe(1);
    expect(t.cableByType.find((c) => c.cableType === 'cat6')).toEqual({
      cableType: 'cat6',
      runs: 4,
      lengthMm: 90_000,
      withWasteMm: 99_000,
    });
    expect(line('cable:cat6')).toMatchObject({ qty: 1, catalogItemId: 'bulk6', estUnitCents: 16_000 });
    expect(line('cable:cat6')!.detail).toContain('206 m left over');
    expect(line('assembly:dac:3000')).toMatchObject({ qty: 1, label: 'DAC 3 m' });
  });

  it('counts terminations and cords per end', () => {
    expect(line('keystone:cat6')).toMatchObject({ qty: 4, catalogItemId: 'ks6' });
    expect(line('wallplate:2')).toMatchObject({ qty: 3, catalogItemId: 'wp2' });
    expect(line('panel-ports')!.qty).toBe(5);
    expect(line('rj45-plugs')!.qty).toBe(2); // one camera end, +20 % rounded up
    expect(line(`cord:copper:${settings.rackCordMm}`)).toMatchObject({ qty: 5, catalogItemId: 'p1m' });
    // Desk cords (2.1 m) are longer than the only patch cord in the catalog, so no match.
    expect(line(`cord:copper:${settings.deskCordMm}`)).toMatchObject({ qty: 4, catalogItemId: null });
  });

  it('adds conduit and supplies', () => {
    expect(line('conduit:conduit:25')).toMatchObject({ qty: 2, catalogItemId: 'c1in' });
    expect(line('ties')).toMatchObject({ qty: 2, catalogItemId: 'ties' });
  });
});

describe('cable schedule', () => {
  const end = (name: string, port: string) => ({
    deviceId: name,
    deviceName: name,
    deviceType: 'switch' as const,
    interfaceId: `${name}-${port}`,
    interfaceName: port,
    face: null,
    roomName: 'Closet',
  });
  const run = (label: string | null): PlanRun => ({
    linkId: 'l',
    label,
    color: 'blue',
    cableType: 'cat6',
    status: 'planned',
    computedLengthMm: 15_240,
    actualLengthMm: null,
    a: end('sw', '1'),
    b: end('ap', 'eth0'),
    route: null,
    length: null,
    warnings: ['Runs alongside a power line for 2 ft'],
  });

  it('numbers unlabeled runs and exports CSV', () => {
    const rows = scheduleRows([run('LR-1'), run(null)], new Map());
    expect(rows.map((r) => r.runId)).toEqual(['LR-1', 'C-002']);
    const csv = scheduleToCsv(rows, 'imperial');
    expect(csv.split('\n')[0]).toBe(
      'Run,From,To,Type,Computed (ft),Actual (ft),Label,Color,Status,Conduit,Warnings',
    );
    expect(csv.split('\n')[1]).toBe(
      'LR-1,sw 1 · Closet,ap eth0 · Closet,cat6,50,,LR-1,blue,planned,,Runs alongside a power line for 2 ft',
    );
  });
});
