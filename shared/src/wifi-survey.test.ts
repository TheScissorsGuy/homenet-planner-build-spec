import { describe, expect, it } from 'vitest';
import { checkReadings, fitCalibration, parseSurveyCsv, type WifiReading } from './wifi-survey.js';
import { rssiAt, wallLossDb, type WifiCalibration, type WifiScene } from './wifi.js';
import type { Point } from './schemas/floorplan.js';

/** One floor, an AP in the corner, a brick wall at x = 4 m and drywall at y = 4 m. */
const scene: WifiScene = {
  floors: [{ id: 'f1', level: 0, elevationMm: 0 }],
  walls: [
    { floorId: 'f1', a: [4000, -1000], b: [4000, 12000], material: 'brick', openings: [] },
    { floorId: 'f1', a: [-1000, 4000], b: [12000, 4000], material: 'drywall', openings: [] },
  ],
  rooms: [
    {
      id: 'r1',
      name: 'Office',
      floorId: 'f1',
      polygon: [
        [0, 0],
        [3000, 0],
        [3000, 3000],
        [0, 3000],
      ],
    },
    {
      id: 'r2',
      name: 'Living room',
      floorId: 'f1',
      polygon: [
        [5000, 0],
        [9000, 0],
        [9000, 3000],
        [5000, 3000],
      ],
    },
  ],
  aps: [
    {
      id: 'ap1',
      name: 'ap-office',
      floorId: 'f1',
      at: [1000, 1000],
      heightMm: 2400,
      radios: [
        { band: '5', enabled: true, channel: 36, widthMhz: 80, txPowerDbm: null },
        { band: '2.4', enabled: true, channel: 1, widthMhz: 20, txPowerDbm: null },
      ],
    },
  ],
};

const truth: WifiCalibration = {
  wallFactor: { brick: 0.6 },
  offsetDb: { '5': -3, '2.4': -1 },
  fittedAt: 'x',
  readings: 0,
  rmsBefore: 0,
  rmsAfter: 0,
};

/** Readings as a phone would see them if brick blocked 60% more than the table, with a little noise. */
function survey(): WifiReading[] {
  const pts: Point[] = [];
  for (let x = 500; x <= 10_000; x += 1500) for (let y = 500; y <= 10_000; y += 1500) pts.push([x, y]);
  const real = { ...scene, calibration: truth };
  return pts.flatMap((at, i) =>
    (['5', '2.4'] as const).map((band, j) => {
      const radio = scene.aps[0]!.radios.find((r) => r.band === band)!;
      const noise = (((i * 7 + j * 3) % 5) - 2) * 0.4; // −0.8 … +0.8 dB, deterministic
      return {
        id: `r${i}-${band}`,
        floorId: 'f1',
        roomId: null,
        at,
        band,
        dbm: Math.round((rssiAt(real, scene.aps[0]!, radio, 'f1', at, 1000) + noise) * 10) / 10,
        apId: null,
        label: 'test',
      };
    }),
  );
}

describe('wall losses with a calibration', () => {
  it('scales each material and leaves the table alone without one', () => {
    expect(wallLossDb(scene.walls, 'f1', [1000, 1000], [6000, 1000], '5')).toBe(12);
    expect(wallLossDb(scene.walls, 'f1', [1000, 1000], [6000, 1000], '5', truth)).toBeCloseTo(19.2);
    // Drywall has no factor: unchanged.
    expect(wallLossDb(scene.walls, 'f1', [1000, 1000], [1000, 6000], '5', truth)).toBe(4);
  });
});

describe('survey fit', () => {
  it('learns that brick blocks more than the table says, and gets predictions closer', () => {
    const readings = survey();
    const fit = fitCalibration(scene, readings, 1000, '2026-12-21T00:00:00Z');
    const c = fit.calibration!;
    expect(fit.reason).toBeNull();
    expect(c.readings).toBe(readings.length);
    expect(c.wallFactor.brick).toBeGreaterThan(0.45);
    expect(c.wallFactor.brick).toBeLessThan(0.75);
    expect(Math.abs(c.wallFactor.drywall ?? 0)).toBeLessThan(0.15);
    expect(c.offsetDb['5']).toBeCloseTo(-3, 0);
    expect(c.rmsBefore).toBeGreaterThan(3);
    expect(c.rmsAfter).toBeLessThan(1.2);
    // Predictions with the fit applied match the readings.
    const checked = checkReadings({ ...scene, calibration: c }, readings, 1000);
    const worst = Math.max(...checked.map((x) => Math.abs(x.measured - x.predicted!)));
    expect(worst).toBeLessThan(2.5);
  });

  it('fits from the table even when a calibration is already applied', () => {
    const readings = survey();
    const once = fitCalibration(scene, readings, 1000, 't').calibration!;
    const again = fitCalibration({ ...scene, calibration: once }, readings, 1000, 't').calibration!;
    expect(again.wallFactor).toEqual(once.wallFactor);
  });

  it('needs a few readings, and keeps factors within believable limits', () => {
    expect(fitCalibration(scene, survey().slice(0, 2), 1000).reason).toBe(
      'Needs at least 3 readings an AP on the plan can reach (has 2)',
    );
    // Everything 40 dB worse behind the brick: clamped, not a 20× wall.
    const harsh = survey().map((r) => (r.at[0] > 4000 ? { ...r, dbm: r.dbm - 40 } : r));
    const c = fitCalibration(scene, harsh, 1000).calibration!;
    expect(c.wallFactor.brick).toBe(1.5);
  });

  it('leaves materials with too little evidence alone', () => {
    // Only readings on the AP's side of both walls: nothing to learn about walls, only the offset.
    const near = survey().filter((r) => r.at[0] < 4000 && r.at[1] < 4000);
    const c = fitCalibration(scene, near, 1000).calibration!;
    expect(c.wallFactor).toEqual({});
    expect(c.offsetDb['5']).toBeLessThan(0);
  });
});

describe('survey CSV', () => {
  const ctx = {
    floors: [{ id: 'f1', name: 'Ground floor', level: 0 }],
    rooms: scene.rooms.map((r) => ({ ...r, polygon: r.polygon })),
    aps: [{ id: 'ap1', name: 'ap-office', macs: ['24:5A:4C:11:22:30'] }],
  };

  it('reads a WiFiman-style export by room, matching the AP by BSSID', () => {
    const csv = [
      'Location,SSID,BSSID,Signal (dBm),Channel,Frequency (MHz),Timestamp',
      'Office,Home,24:5a:4c:11:22:33,-48,36,5180,2026-12-20 10:00',
      'Living Room,Home,24:5a:4c:11:22:34,-71,6,2437,2026-12-20 10:02',
      'Garage,Home,aa:bb:cc:dd:ee:ff,-80,36,5180,',
      'Office,Home,,n/a,,,',
    ].join('\n');
    const p = parseSurveyCsv(csv, ctx, 'f1');
    expect(p.columns).toMatchObject({
      room: 'Location',
      signal: 'Signal (dBm)',
      bssid: 'BSSID',
      frequency: 'Frequency (MHz)',
    });
    expect(p.rows[0]).toMatchObject({
      line: 2,
      roomId: 'r1',
      x: 1500,
      y: 1500,
      band: '5',
      dbm: -48,
      apId: 'ap1',
      problems: [],
    });
    expect(p.rows[1]).toMatchObject({ roomId: 'r2', band: '2.4', dbm: -71, apId: 'ap1' });
    expect(p.rows[2]!.problems).toEqual(['No room called “Garage”']);
    expect(p.rows[3]!.problems).toEqual(['No signal in dBm', 'No band, frequency or channel']);
  });

  it('reads positions in metres or feet, a floor column and positive signal values', () => {
    const csv = 'x_m;y_m;floor;rssi;band\n2.5;1.25;Ground floor;62;5 GHz\n';
    expect(parseSurveyCsv(csv, ctx, null).rows[0]).toMatchObject({
      x: 2500,
      y: 1250,
      floorId: 'f1',
      dbm: -62,
      band: '5',
    });
    const ft = parseSurveyCsv('x_ft,y_ft,signal,channel\n10,5,-55,149\n', ctx, 'f1');
    expect(ft.units).toBe('ft');
    expect(ft.rows[0]).toMatchObject({ x: 3048, y: 1524, band: '5' });
  });
});
