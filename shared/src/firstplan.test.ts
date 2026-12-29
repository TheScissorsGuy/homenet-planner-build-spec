import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FIRST_PLAN,
  apSpots,
  buildFirstPlan,
  chooseVlans,
  runLengthM,
  zFirstPlanAnswers,
  type FirstPlanAnswers,
  type FirstPlanContext,
} from './firstplan.js';

const PRICES: Record<string, number | null> = {
  'modem-docsis31': 17000,
  'ont-xgspon': 0,
  'router-mini-4x25': 28000,
  'router-1u-sfp': 60000,
  'switch-8-poe': 15000,
  'switch-8-25-poe': 30000,
  'switch-24-poe': 45000,
  'switch-8-1g': 2500,
  'ap-wifi6': 13000,
  'ap-wifi7': 19000,
  'ups-1500': 22000,
  'nas-4bay': 55000,
  'hdd-8tb-nas': 17000,
  'minipc-n100': 20000,
  'cam-poe-4k': 9000,
  'doorbell-poe': 12000,
  'nvr-8ch': 25000,
  'zigbee-usb': 3000,
  'zwave-usb': 4000,
  'thread-br': 10000,
  'cat6-bulk-305': 16000,
  'keystone-cat6': 300,
  'wallplate-2': 300,
  'patchpanel-24': 3000,
  'cat6-patch-1m': 400,
  'cat6-patch-3m': 600,
  'rack-12u-wall': 20000,
  'punch-tool': 2000,
  'cable-tester': 3000,
};

const ctx = (over: Partial<FirstPlanContext> = {}): FirstPlanContext => ({
  prices: PRICES,
  floors: [],
  existingVids: [],
  units: 'imperial',
  ...over,
});
const answers = (over: Partial<FirstPlanAnswers> = {}): FirstPlanAnswers =>
  zFirstPlanAnswers.parse({ ...DEFAULT_FIRST_PLAN, ...over });
const part = (plan: ReturnType<typeof buildFirstPlan>, key: string) => plan.parts.find((p) => p.key === key);

describe('chooseVlans', () => {
  it('starts with Management and Trusted, and adds what the answers call for', () => {
    expect(chooseVlans(answers({ smartHome: 'none', guests: false })).map((v) => v.role)).toEqual([
      'management',
      'trusted',
    ]);
    expect(
      chooseVlans(answers({ smartHome: 'lots', guests: true, cameras: 2, selfHost: 'nas' })).map(
        (v) => v.role,
      ),
    ).toEqual(['management', 'trusted', 'servers', 'iot', 'iot_isolated', 'cameras', 'guest']);
    // A doorbell alone is enough for a camera VLAN; local-only devices get the no-internet VLAN.
    const roles = chooseVlans(answers({ doorbell: true, localOnly: true })).map((v) => v.role);
    expect(roles).toContain('cameras');
    expect(roles).toContain('iot_isolated');
  });
});

describe('buildFirstPlan', () => {
  it('gives each VLAN a /24, a gateway and a DHCP pool, and marks ones that exist', () => {
    const plan = buildFirstPlan(answers(), ctx({ existingVids: [20] }));
    const trusted = plan.vlans.find((v) => v.vid === 20)!;
    expect(trusted).toMatchObject({
      cidr: '10.0.20.0/24',
      gateway: '10.0.20.1',
      dhcp: { start: '10.0.20.100', end: '10.0.20.250' },
      exists: true,
    });
    expect(plan.vlans.find((v) => v.vid === 10)!.exists).toBe(false);
  });

  it('sizes the access points from the floor area and walls', () => {
    // 140 m² of drywall per floor at ~90 m² per AP = 2 per floor, × 2 floors.
    const plan = buildFirstPlan(answers({ floors: 2, areaPerFloorM2: 140, walls: 'drywall' }), ctx());
    expect(plan.sizing.apCount).toBe(4);
    expect(plan.aps.map((f) => [f.floor, f.count])).toEqual([
      ['Floor 1', 2],
      ['Floor 2', 2],
    ]);
    expect(part(plan, 'ap-wifi6')!.qty).toBe(4);
    expect(plan.reasoning[0]).toBe(
      'Wi-Fi: 1507 ft² per floor ÷ ~969 ft² per AP with drywall walls = 2 per floor × 2 floor(s) = 4 AP(s).',
    );
    expect(buildFirstPlan(answers({ floors: 2 }), ctx({ units: 'metric' })).reasoning[0]).toContain('140 m²');
  });

  it('picks parts by connection, tier and what is wanted', () => {
    const cable = buildFirstPlan(answers({ connection: 'cable' }), ctx());
    expect(part(cable, 'modem-docsis31')!.optional).toBe(true);
    expect(part(cable, 'router-mini-4x25')).toBeDefined();
    expect(part(cable, 'switch-8-poe')).toBeDefined();
    // 4 wired + 2 APs + uplink = 7, +25% headroom = 9: the desk switch takes the overflow.
    expect(part(cable, 'switch-8-1g')).toMatchObject({ qty: 1, vid: 20 });
    expect(part(buildFirstPlan(answers({ wiredDevices: 1 }), ctx()), 'switch-8-1g')).toBeUndefined();

    const perf = buildFirstPlan(answers({ connection: 'fiber', tier: 'performance' }), ctx());
    expect(part(perf, 'modem-docsis31')).toBeUndefined();
    expect(part(perf, 'ont-xgspon')!.totalCents).toBe(0);
    expect(part(perf, 'router-1u-sfp')).toBeDefined();
    expect(part(perf, 'ap-wifi7')).toBeDefined();

    // Lots of PoE outgrows the 8-port switch.
    const big = buildFirstPlan(answers({ cameras: 8, floors: 3, wiredDevices: 10 }), ctx());
    expect(part(big, 'switch-24-poe')).toBeDefined();
    expect(part(big, 'switch-8-poe')).toBeUndefined();
  });

  it('records cameras on an NVR unless there is a NAS, and merges the drives', () => {
    const nvr = buildFirstPlan(answers({ cameras: 3, doorbell: true }), ctx());
    expect(part(nvr, 'cam-poe-4k')!.qty).toBe(3);
    expect(part(nvr, 'nvr-8ch')!.qty).toBe(1);
    expect(part(nvr, 'hdd-8tb-nas')).toMatchObject({ qty: 1, vid: 50 });

    const nas = buildFirstPlan(answers({ cameras: 3, selfHost: 'homelab' }), ctx());
    expect(part(nas, 'nvr-8ch')).toBeUndefined();
    expect(part(nas, 'nas-4bay')).toMatchObject({ vid: 30, optional: true });
    expect(part(nas, 'minipc-n100')).toBeDefined();
    expect(nas.parts.filter((p) => p.key === 'hdd-8tb-nas')).toHaveLength(1);
  });

  it('works out the cabling from the runs', () => {
    // 2 APs + 0 cameras + 3 of 4 wired devices = 5 runs of ~15 m.
    const plan = buildFirstPlan(
      answers({ floors: 1, areaPerFloorM2: 140, wiredDevices: 4, cameras: 0 }),
      ctx(),
    );
    expect(runLengthM(1)).toBe(15);
    expect(part(plan, 'cat6-bulk-305')!.qty).toBe(1);
    expect(part(plan, 'keystone-cat6')!.qty).toBe(10);
    expect(part(plan, 'wallplate-2')!.qty).toBe(2);
    expect(part(plan, 'patchpanel-24')).toBeUndefined(); // 5 runs: patch cables straight to the switch
    expect(part(plan, 'cat6-patch-1m')!.qty).toBe(5);
  });

  it('adds up the parts and suggests cuts when over budget', () => {
    const plan = buildFirstPlan(answers({ selfHost: 'nas', budgetCents: 100_000 }), ctx());
    expect(plan.totalCents).toBe(plan.parts.reduce((s, p) => s + p.totalCents, 0));
    expect(plan.budget!.diffCents).toBe(100_000 - plan.totalCents);
    expect(plan.budget!.diffCents).toBeLessThan(0);
    // The biggest optional line goes first.
    expect(plan.budget!.cuts[0]).toBe('Leave out the 4-bay nas for now (saves $550).');
    const roomy = buildFirstPlan(answers({ budgetCents: 10_000_000 }), ctx());
    expect(roomy.budget!.cuts).toEqual([]);
    expect(buildFirstPlan(answers(), ctx()).budget).toBeNull();
  });

  it('flags parts missing from the catalog and prices them at zero', () => {
    const { 'ups-1500': _ups, ...rest } = PRICES;
    const plan = buildFirstPlan(answers({ ups: true }), ctx({ prices: rest }));
    expect(part(plan, 'ups-1500')).toMatchObject({ inCatalog: false, unitCents: null, totalCents: 0 });
  });

  it('only ties a part to a VLAN that is in the plan', () => {
    const plan = buildFirstPlan(answers({ selfHost: 'none', radios: ['zigbee'] }), ctx());
    expect(part(plan, 'zigbee-usb')!.vid).toBeNull(); // no Servers VLAN without self-hosting
    expect(part(plan, 'ap-wifi6')!.vid).toBe(10);
  });
});

describe('apSpots', () => {
  const floor = {
    id: 'f1',
    name: 'Ground',
    rooms: [
      {
        id: 'a',
        name: 'Kitchen',
        polygon: [
          [0, 0],
          [6000, 0],
          [6000, 5000],
          [0, 5000],
        ] as [number, number][],
      },
      {
        id: 'b',
        name: 'Living',
        polygon: [
          [6000, 0],
          [12000, 0],
          [12000, 5000],
          [6000, 5000],
        ] as [number, number][],
      },
      { id: 'c', name: 'No shape', polygon: null },
    ],
  };

  it('spreads APs along the longer side, naming the room each lands in', () => {
    expect(apSpots(floor, 2)).toEqual([
      { x: 3000, y: 2500, roomId: 'a', roomName: 'Kitchen' },
      { x: 9000, y: 2500, roomId: 'b', roomName: 'Living' },
    ]);
  });

  it('moves a spot that misses every room to the nearest room', () => {
    const l = {
      ...floor,
      rooms: [
        {
          id: 'a',
          name: 'West',
          polygon: [
            [0, 0],
            [2000, 0],
            [2000, 8000],
            [0, 8000],
          ] as [number, number][],
        },
        {
          id: 'b',
          name: 'East',
          polygon: [
            [8000, 0],
            [10000, 0],
            [10000, 8000],
            [8000, 8000],
          ] as [number, number][],
        },
      ],
    };
    const [spot] = apSpots(l, 1);
    expect(spot!.roomName).toMatch(/West|East/);
  });

  it('returns nothing without drawn rooms', () => {
    expect(apSpots({ id: 'f', name: 'x', rooms: [] }, 2)).toEqual([]);
  });

  it('uses spots in the plan when the floor has rooms', () => {
    const plan = buildFirstPlan(answers({ floors: 1, areaPerFloorM2: 140 }), ctx({ floors: [floor] }));
    expect(plan.aps[0]).toMatchObject({ floor: 'Ground', floorId: 'f1' });
    expect(plan.aps[0]!.spots.map((s) => s.roomName)).toEqual(['Kitchen', 'Living']);
  });
});
