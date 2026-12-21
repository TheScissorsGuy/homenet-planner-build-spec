import { describe, expect, it } from 'vitest';
import type { PlanMeshLink } from './integrations.js';
import { isWeakLink, linkTrend, linkValue, meshHealth, type MeshHealthInput } from './mesh-health.js';

const zb = (a: string, b: string, lqi: number): PlanMeshLink => ({
  aDeviceId: a,
  bDeviceId: b,
  protocol: 'zigbee',
  quality: `LQI ${lqi}`,
  lqi,
});
const th = (a: string, b: string, lq: number): PlanMeshLink => ({
  aDeviceId: a,
  bDeviceId: b,
  protocol: 'thread',
  quality: `LQ ${lq}/3`,
  lq,
});
const facts = (o: Record<string, Partial<{ battery: boolean; online: boolean | null; light: boolean }>>) =>
  new Map(Object.entries(o).map(([k, v]) => [k, { battery: false, online: null, light: false, ...v }]));
const input = (p: Partial<MeshHealthInput>): MeshHealthInput => ({
  links: [],
  plan: [],
  hubDevices: new Set(),
  facts: new Map(),
  ...p,
});

describe('mesh health', () => {
  it('judges each mesh in its own unit', () => {
    expect(isWeakLink({ protocol: 'zigbee', lqi: 79 })).toBe(true);
    expect(isWeakLink({ protocol: 'zigbee', lqi: 80 })).toBe(false);
    expect(isWeakLink({ protocol: 'zwave', rssi: -90 })).toBe(true);
    expect(isWeakLink({ protocol: 'zwave', rssi: -70 })).toBe(false);
    expect(isWeakLink({ protocol: 'thread', lq: 1 })).toBe(true);
    expect(isWeakLink({ protocol: 'thread', lq: 2 })).toBe(false);
    expect(isWeakLink({ protocol: 'zigbee', lqi: null })).toBe(false);
  });

  // hub ── lamp ── door (battery)      hub ── plug ── sensor ── leaf
  //                                      └─────── sensor (weak, redundant)
  const plan = [
    { deviceId: 'lamp', protocol: 'zigbee', parentDeviceId: 'hub' },
    { deviceId: 'door', protocol: 'zigbee', parentDeviceId: 'hub' },
    { deviceId: 'plug', protocol: 'zigbee', parentDeviceId: 'hub' },
    { deviceId: 'sensor', protocol: 'zigbee', parentDeviceId: 'hub' },
    { deviceId: 'leaf', protocol: 'zigbee', parentDeviceId: 'hub' },
  ];
  const links = [
    zb('hub', 'lamp', 200),
    zb('lamp', 'door', 60),
    zb('hub', 'plug', 220),
    zb('plug', 'sensor', 150),
    zb('hub', 'sensor', 40),
    zb('sensor', 'leaf', 120),
  ];

  it('finds weak links and whether they are the only path', () => {
    const h = meshHealth(input({ links, plan }));
    expect(h.weak).toEqual([
      expect.objectContaining({ aDeviceId: 'lamp', bDeviceId: 'door', onlyPathFor: ['door'] }),
      expect.objectContaining({ aDeviceId: 'hub', bDeviceId: 'sensor', onlyPathFor: [] }),
    ]);
  });

  it('finds chokepoints, and battery devices behind a bulb or an unavailable router', () => {
    const h = meshHealth(
      input({ links, plan, facts: facts({ lamp: { light: true }, door: { battery: true } }) }),
    );
    expect(h.chokepoints).toEqual([
      { deviceId: 'lamp', protocol: 'zigbee', cutOff: ['door'] },
      { deviceId: 'sensor', protocol: 'zigbee', cutOff: ['leaf'] },
    ]);
    expect(h.battery).toEqual([
      { deviceId: 'door', protocol: 'zigbee', viaDeviceId: 'lamp', reason: 'light' },
    ]);

    const off = meshHealth(
      input({ links, plan, facts: facts({ sensor: { online: false }, leaf: { battery: true } }) }),
    );
    expect(off.battery).toEqual([
      { deviceId: 'leaf', protocol: 'zigbee', viaDeviceId: 'sensor', reason: 'offline' },
    ]);
  });

  it('skips reach checks when no hub is among the reported devices', () => {
    const h = meshHealth(input({ links: [zb('a', 'b', 30), zb('b', 'c', 200)] }));
    expect(h.chokepoints).toEqual([]);
    expect(h.weak).toEqual([expect.objectContaining({ onlyPathFor: [] })]);
  });

  it('uses iot_hub devices as hubs too', () => {
    const h = meshHealth(
      input({ links: [zb('hub', 'r', 200), zb('r', 'x', 200)], hubDevices: new Set(['hub']) }),
    );
    expect(h.chokepoints).toEqual([{ deviceId: 'r', protocol: 'zigbee', cutOff: ['x'] }]);
  });

  it('flags another protocol, unplanned mesh devices and an unreachable planned hub', () => {
    const h = meshHealth(
      input({
        links: [th('br', 'eve', 3), zb('hub', 'bulb', 200), zb('stray', 'other', 200)],
        plan: [
          { deviceId: 'eve', protocol: 'zigbee', parentDeviceId: 'hub' },
          { deviceId: 'other', protocol: 'zigbee', parentDeviceId: 'hub' },
          { deviceId: 'bulb', protocol: 'zigbee', parentDeviceId: 'hub' },
        ],
        hubDevices: new Set(['br']),
      }),
    );
    expect(h.mismatches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: 'eve',
          kind: 'protocol',
          protocol: 'thread',
          plannedProtocol: 'zigbee',
        }),
        expect.objectContaining({ deviceId: 'other', kind: 'parent-unreachable', parentDeviceId: 'hub' }),
        expect.objectContaining({ deviceId: 'stray', kind: 'unplanned' }),
      ]),
    );
    // Hubs (planned parents, iot_hub devices) aren't "unplanned".
    expect(h.mismatches.some((m) => m.deviceId === 'hub' || m.deviceId === 'br')).toBe(false);
    expect(h.mismatches).toHaveLength(3);
  });
});

describe('link trend', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const series = (from: number, to: number) =>
    Array.from(
      { length: 7 * 24 },
      (_, i) => [at(7 * 24 - i), from + ((to - from) * i) / (7 * 24 - 1)] as const,
    );

  it('reads the mesh’s own figure', () => {
    expect(linkValue({ protocol: 'zigbee', lqi: 90, rssi: -50 })).toBe(90);
    expect(linkValue({ protocol: 'zwave', rssi: -70 })).toBe(-70);
    expect(linkValue({ protocol: 'thread', lq: 2 })).toBe(2);
    expect(linkValue({ protocol: 'thread' })).toBeNull();
  });

  it('spots a link getting worse, better or holding', () => {
    expect(linkTrend(series(130, 60), 'zigbee', now)).toMatchObject({ trend: 'worse' });
    expect(linkTrend(series(60, 130), 'zigbee', now)).toMatchObject({ trend: 'better' });
    expect(linkTrend(series(120, 105), 'zigbee', now)).toMatchObject({ trend: 'steady' });
    expect(linkTrend(series(-70, -80), 'zwave', now)).toMatchObject({ trend: 'worse' });
    // Thread link quality is a whole number: it steps from 3 to 2.
    const step = series(3, 3).map(([ts], i) => [ts, i < 84 ? 3 : 2] as const);
    expect(linkTrend(step, 'thread', now)).toMatchObject({ trend: 'worse', before: 3, now: 2 });
  });

  it('uses medians, so one bad sync is not a trend', () => {
    const steady = [...series(120, 120)];
    steady[steady.length - 1] = [steady[steady.length - 1]![0], 10];
    expect(linkTrend(steady, 'zigbee', now)).toMatchObject({ trend: 'steady', now: 120 });
  });

  it('needs two days of history', () => {
    expect(
      linkTrend(
        [
          [at(30), 100],
          [at(1), 20],
        ],
        'zigbee',
        now,
      ),
    ).toMatchObject({ trend: 'unknown', now: 20 });
    expect(linkTrend([], 'zigbee', now).trend).toBe('unknown');
  });
});
