import { describe, expect, it } from 'vitest';
import {
  blockStart,
  candidateChannels,
  channelConflicts,
  channelSpan,
  coverageGrid,
  fspl1m,
  hearingPairs,
  overlapMhz,
  planChannels,
  roomCoverage,
  rssiAt,
  signalClass,
  suggestApMoves,
  validPrimaries,
  wallLossDb,
  wifiQrPayload,
  type WifiAp,
  type WifiScene,
} from './wifi.js';
import { DEFAULT_WIFI_SETTINGS } from './schemas/wifi.js';

const radio = (band: '2.4' | '5' | '6', channel: number | null, widthMhz = 20) => ({
  band,
  enabled: true,
  channel,
  widthMhz,
  txPowerDbm: null,
});
const ap = (id: string, at: [number, number], radios: WifiAp['radios'], floorId = 'g'): WifiAp => ({
  id,
  name: id,
  floorId,
  at,
  heightMm: 2400,
  radios,
});
const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

describe('channels', () => {
  it('spans 20 MHz channels and bonded blocks', () => {
    expect(channelSpan('2.4', 1, 20)).toEqual([2402, 2422]);
    expect(channelSpan('2.4', 6, 20)).toEqual([2427, 2447]);
    expect(overlapMhz(channelSpan('2.4', 1, 20), channelSpan('2.4', 6, 20))).toBe(0);
    expect(overlapMhz(channelSpan('2.4', 1, 20), channelSpan('2.4', 3, 20))).toBe(10);
    // 2.4 GHz 40 MHz: secondary above for low channels, below for high ones.
    expect(channelSpan('2.4', 1, 40)).toEqual([2402, 2442]);
    expect(channelSpan('2.4', 11, 40)).toEqual([2432, 2472]);
    // 5 GHz 80 MHz block 36–48, whichever primary.
    expect(blockStart('5', 44, 80)).toBe(36);
    expect(channelSpan('5', 44, 80)).toEqual([5170, 5250]);
    expect(blockStart('5', 157, 80)).toBe(149);
    expect(blockStart('5', 112, 160)).toBe(100);
    expect(blockStart('6', 37, 160)).toBe(33);
  });

  it('only offers primaries whose whole block is allowed', () => {
    const us80 = validPrimaries('5', 80, 'us', false);
    expect(us80).toEqual([36, 40, 44, 48, 149, 153, 157, 161]);
    expect(validPrimaries('5', 80, 'eu', false)).toEqual([36, 40, 44, 48]);
    expect(validPrimaries('5', 160, 'us', false)).toEqual([]);
    expect(validPrimaries('5', 160, 'us', true)).toContain(100);
    expect(candidateChannels('5', 80, 'us', false)).toEqual([36, 149]);
    expect(candidateChannels('2.4', 20, 'us', false)).toEqual([1, 6, 11]);
    expect(candidateChannels('6', 80, 'us', false)[0]).toBe(5); // a PSC channel per block
  });
});

describe('signal model', () => {
  const scene: WifiScene = {
    floors: [
      { id: 'g', level: 0, elevationMm: 0 },
      { id: 'u', level: 1, elevationMm: 3000 },
    ],
    walls: [
      {
        floorId: 'g',
        a: [5000, -5000],
        b: [5000, 5000],
        material: 'brick',
        openings: [{ kind: 'door', fromMm: 4500, toMm: 5500 }],
      },
    ],
    rooms: [],
    aps: [],
  };
  it('adds free-space loss, distance and the walls crossed', () => {
    expect(fspl1m('2.4')).toBeCloseTo(40.2, 1);
    const a = ap('a', [0, 2000], [radio('5', 36)]);
    const at1m = rssiAt(scene, a, a.radios[0]!, 'g', [1000, 2000], 2400);
    expect(at1m).toBeCloseTo(23 - fspl1m('5'), 5);
    const at10m = rssiAt(scene, a, a.radios[0]!, 'g', [10_000, 2000], 2400);
    // 22 dB for ten times the distance, plus 12 dB for the brick wall at 5 GHz.
    expect(at1m - at10m).toBeCloseTo(22 + 12, 5);
    // Through the door (at 4.5–5.5 m along the wall) it's 4 dB instead of 12.
    expect(wallLossDb(scene.walls, 'g', [0, 0], [10_000, 0], '5')).toBe(4);
    // One floor up: a slab (15 dB at 5 GHz) and the 3 m height difference.
    const up = rssiAt(scene, a, a.radios[0]!, 'u', [0, 2000], 2400);
    expect(at1m - up).toBeCloseTo(22 * Math.log10(3) + 15, 5);
  });

  it('classifies signal', () => {
    expect(signalClass(-55)).toBe('excellent');
    expect(signalClass(-67)).toBe('good');
    expect(signalClass(-70)).toBe('fair');
    expect(signalClass(-80)).toBe('weak');
    expect(signalClass(-90)).toBe('none');
  });
});

describe('coverage, weak rooms and AP moves', () => {
  // Two rooms side by side, divided by a concrete wall; the AP sits in the corner of the left one.
  const scene: WifiScene = {
    floors: [{ id: 'g', level: 0, elevationMm: 0 }],
    walls: [
      { floorId: 'g', a: [10_000, 0], b: [10_000, 8000], material: 'concrete', openings: [] },
      { floorId: 'g', a: [0, 0], b: [20_000, 0], material: 'exterior', openings: [] },
    ],
    rooms: [
      { id: 'L', name: 'Left', floorId: 'g', polygon: box(0, 0, 10_000, 8000) },
      { id: 'R', name: 'Right', floorId: 'g', polygon: box(10_000, 0, 20_000, 8000) },
    ],
    aps: [ap('ap1', [1000, 1000], [radio('5', 36, 80)])],
  };
  const opts = { clientHeightMm: 1000 };

  it('grids the best signal and finds the weak room', () => {
    const g = coverageGrid(scene, 'g', '5', { ...opts, cellMm: 500 })!;
    expect(g.cols).toBe(44); // 20 m + 1 m margin each side, 0.5 m cells
    expect(g.best.every((b) => b === 0)).toBe(true);
    const rooms = roomCoverage(scene, g, -67);
    const left = rooms.find((r) => r.roomId === 'L')!;
    const right = rooms.find((r) => r.roomId === 'R')!;
    expect(left.covered).toBeGreaterThan(0.9);
    expect(right.covered).toBeLessThan(0.5);
    expect(right.worstDbm).toBeLessThan(left.worstDbm);
  });

  it('suggests moving the AP where it covers the most', () => {
    const moves = suggestApMoves(scene, '5', { ...opts, targetDbm: -67 });
    expect(moves).toHaveLength(1);
    // From the corner to the middle of the left room, nearer the dividing wall.
    expect(moves[0]).toMatchObject({ apId: 'ap1', toRoom: 'Left', to: [5000, 4000] });
    expect(moves[0]!.afterM2).toBeGreaterThan(moves[0]!.beforeM2);
  });
});

describe('channel conflicts and planning', () => {
  const floors = [{ id: 'g', level: 0, elevationMm: 0 }];
  const scene: WifiScene = {
    floors,
    walls: [],
    rooms: [],
    aps: [
      ap('a', [0, 0], [radio('2.4', 1), radio('5', 36, 80)]),
      ap('b', [8000, 0], [radio('2.4', 3), radio('5', 44, 80)]),
      ap('c', [16_000, 0], [radio('2.4', 6), radio('5', 149, 80)]),
      ap('far', [2_000_000, 0], [radio('5', 36, 80)]),
    ],
  };
  it('finds pairs that hear each other and their overlaps', () => {
    const hear = hearingPairs(scene, -82);
    expect(hear.some((h) => h.a === 'far' || h.b === 'far')).toBe(false);
    const conflicts = channelConflicts(scene, -82);
    const five = conflicts.filter((c) => c.band === '5');
    expect(five).toEqual([expect.objectContaining({ a: 'a', b: 'b', kind: 'co', overlapMhz: 80 })]);
    const two = conflicts.filter((c) => c.band === '2.4').map((c) => `${c.a}-${c.b}:${c.kind}`);
    expect(two).toEqual(['a-b:partial', 'b-c:partial']);
  });

  it('plans non-overlapping channels and keeps good ones', () => {
    const settings = { ...DEFAULT_WIFI_SETTINGS };
    const five = planChannels(scene, '5', settings);
    // Three APs that all hear each other but only two non-DFS 80 MHz blocks: the plan drops them to
    // 40 MHz, where there are four blocks. "far" hears no one and keeps its width and channel.
    expect(five.map((c) => [c.deviceId, c.to, c.widthMhz])).toEqual([
      ['a', 36, 40],
      ['b', 44, 40],
      ['c', 149, 40],
    ]);
    const apply = (changes: typeof five) => ({
      ...scene,
      aps: scene.aps.map((x) => ({
        ...x,
        radios: x.radios.map((r) => {
          const ch = changes.find((c) => c.deviceId === x.id && c.band === r.band);
          return ch ? { ...r, channel: ch.to, widthMhz: ch.widthMhz } : r;
        }),
      })),
    });
    expect(
      channelConflicts(apply(five), -82)
        .filter((c) => c.band === '5')
        .map((c) => `${c.a}-${c.b}`),
    ).toEqual([]);
    // With DFS allowed there are enough 80 MHz blocks, so widths stay.
    const dfs = planChannels(scene, '5', { ...settings, allowDfs: true });
    expect(dfs.every((c) => c.widthMhz === 80)).toBe(true);
    expect(channelConflicts(apply(dfs), -82).filter((c) => c.band === '5')).toEqual([]);
    const two = planChannels(scene, '2.4', settings);
    expect(two.map((c) => [c.deviceId, c.to])).toEqual([
      ['b', 6],
      ['c', 11],
    ]);
    expect(channelConflicts(apply(two), -82).filter((c) => c.band === '2.4')).toEqual([]);
  });
});

describe('guest QR payload', () => {
  it('builds the WIFI: string with escaping', () => {
    expect(wifiQrPayload({ ssid: 'Guest', security: 'wpa3', passphrase: 'p;a:s"s\\' })).toBe(
      'WIFI:T:WPA;S:Guest;P:p\\;a\\:s\\"s\\\\;;',
    );
    expect(wifiQrPayload({ ssid: 'Cafe, free', security: 'owe', hidden: true })).toBe(
      'WIFI:T:nopass;S:Cafe\\, free;H:true;;',
    );
    expect(wifiQrPayload({ ssid: 'Corp', security: 'wpa2_enterprise' })).toBeNull();
  });
});
