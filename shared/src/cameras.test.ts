import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAMERA_VIEW,
  blockingSegments,
  coverage,
  estimateBitrateKbps,
  headingVector,
  hoursPerDay,
  planCameras,
  storageGb,
  visibilityPolygon,
  zCameraViewFields,
  type CameraInput,
} from './cameras.js';
import { pointInPolygon } from './floorplan.js';
import type { Point } from './schemas/floorplan.js';

const square = (x1: number, y1: number, x2: number, y2: number): Point[] => [
  [x1, y1],
  [x2, y1],
  [x2, y2],
  [x1, y2],
];

describe('bitrate and storage', () => {
  it('estimates about 1 Mbps per megapixel at 15 fps H.265, more for H.264 and higher frame rates', () => {
    expect(estimateBitrateKbps(4, 'h265', 15)).toBe(4000);
    expect(estimateBitrateKbps(4, 'h264', 15)).toBe(6800);
    expect(estimateBitrateKbps(4, 'h265', 30)).toBeGreaterThan(6000);
    expect(estimateBitrateKbps(4, 'h265', 30)).toBeLessThan(8000);
  });

  it('works out storage from bitrate, hours a day and days kept', () => {
    // 4 Mbps for a day = 4e6/8 × 86400 = 43.2 GB
    expect(storageGb(4000, 24, 1)).toBeCloseTo(43.2, 5);
    expect(storageGb(4000, 24, 30)).toBeCloseTo(1296, 5);
  });

  it('records a share of the day on motion only', () => {
    expect(hoursPerDay(DEFAULT_CAMERA_VIEW)).toBe(24);
    expect(hoursPerDay({ ...DEFAULT_CAMERA_VIEW, recordMode: 'motion', motionPct: 25 })).toBe(6);
  });

  it('normalises headings to 0–360', () => {
    expect(zCameraViewFields.shape.headingDeg.parse(-90)).toBe(270);
    expect(zCameraViewFields.shape.headingDeg.parse(450)).toBe(90);
  });
});

describe('sight lines', () => {
  it('points 0° up the plan and 90° to the right', () => {
    const [ux, uy] = headingVector(0);
    expect(ux).toBeCloseTo(0);
    expect(uy).toBeCloseTo(-1);
    const [rx, ry] = headingVector(90);
    expect(rx).toBeCloseTo(1);
    expect(ry).toBeCloseTo(0);
  });

  it('cuts doors and windows out of walls', () => {
    const segs = blockingSegments([{ a: [0, 0], b: [10000, 0], gaps: [{ offsetMm: 4000, widthMm: 1000 }] }]);
    expect(segs).toEqual([
      [
        [0, 0],
        [4000, 0],
      ],
      [
        [5000, 0],
        [10000, 0],
      ],
    ]);
  });

  it('stops the view at a wall and sees through a door in it', () => {
    // Camera at (5000, 9000) looking up; wall across at y = 5000 with a door from x 4500 to 5500.
    const blocks = blockingSegments([
      { a: [0, 5000], b: [10000, 5000], gaps: [{ offsetMm: 4500, widthMm: 1000 }] },
    ]);
    const poly = visibilityPolygon([5000, 9000], { headingDeg: 0, fovDeg: 90, rangeMm: 8000 }, blocks);
    expect(poly[0]).toEqual([5000, 9000]);
    // Straight ahead goes through the door to full range; off to the side stops at the wall.
    expect(pointInPolygon([5000, 2000], poly)).toBe(true);
    expect(pointInPolygon([2500, 4000], poly)).toBe(false);
    expect(pointInPolygon([3000, 6000], poly)).toBe(true);
  });

  it('ignores the wall the camera is mounted on', () => {
    const blocks = blockingSegments([{ a: [0, 0], b: [10000, 0], gaps: [] }]);
    const poly = visibilityPolygon([5000, 50], { headingDeg: 180, fovDeg: 60, rangeMm: 5000 }, blocks);
    expect(pointInPolygon([5000, 4000], poly)).toBe(true);
  });

  it('draws a full circle for a 360° camera', () => {
    const poly = visibilityPolygon([0, 0], { headingDeg: 0, fovDeg: 360, rangeMm: 3000 }, []);
    expect(pointInPolygon([0, 0], poly)).toBe(true);
    expect(pointInPolygon([2000, 2000], poly)).toBe(true);
    expect(pointInPolygon([0, -2900], poly)).toBe(true);
  });
});

describe('coverage', () => {
  const room = { id: 'r1', name: 'Room', kind: 'room', polygon: square(0, 0, 4000, 4000) };

  it('reports the share of a room seen and its blind spots', () => {
    const half = { polygon: square(0, 0, 2000, 4000) };
    const c = coverage([room], [half]);
    expect(c.rooms[0]).toMatchObject({ roomId: 'r1', pct: 50, cameras: 1 });
    expect(c.blind.length).toBe(32);
    expect(c.blind.every(([x]) => x > 2000)).toBe(true);
  });

  it('marks unwatched outdoor areas as blind, but not unwatched indoor rooms', () => {
    const porch = { id: 'p', name: 'Porch', kind: 'outdoor', polygon: square(0, 0, 1000, 1000) };
    const c = coverage([room, porch], []);
    expect(c.rooms.map((r) => r.pct)).toEqual([0, 0]);
    expect(c.blind.length).toBe(4);
  });
});

describe('planCameras', () => {
  const cam = (over: Partial<CameraInput> = {}): CameraInput => ({
    id: 'c1',
    name: 'cam-1',
    status: 'active',
    model: null,
    floorId: 'f1',
    roomName: 'Room',
    pos: [2000, 3900],
    view: { ...DEFAULT_CAMERA_VIEW, recorderDeviceId: 'nvr' },
    vlan: { vid: 50, name: 'Cameras', role: 'cameras', internet: 'deny' },
    poeDrawW: 6,
    feed: { device: 'sw', port: 'p1', poe: true },
    ...over,
  });
  const floors = [
    {
      id: 'f1',
      rooms: [{ id: 'r1', name: 'Room', kind: 'room', polygon: square(0, 0, 4000, 4000) }],
      walls: [],
    },
  ];
  const nvr = { id: 'nvr', name: 'nvr-1', type: 'nvr', channels: 1, bays: 1 };

  it('adds up storage and bandwidth per recorder', () => {
    const p = planCameras({ cameras: [cam()], recorders: [nvr], floors });
    expect(p.cameras[0]!.warnings).toEqual([]);
    expect(p.recorders[0]).toMatchObject({ cameras: 1, ingestMbps: 4, storageGb: 1296, drives: 1 });
    expect(p.totals).toMatchObject({ cameras: 1, ingestMbps: 4, poeW: 6 });
    expect(p.floors[0]!.rooms[0]!.pct).toBeGreaterThan(50);
  });

  it('warns about channels and drive bays on the recorder', () => {
    const big = { ...DEFAULT_CAMERA_VIEW, recorderDeviceId: 'nvr', resolutionMp: 8, retentionDays: 90 };
    const p = planCameras({
      cameras: [cam({ view: big }), cam({ id: 'c2', name: 'cam-2', view: big })],
      recorders: [nvr],
      floors,
    });
    expect(p.recorders[0]!.warnings.join(' ')).toMatch(/2 cameras on a 1-channel/);
    expect(p.recorders[0]!.warnings.join(' ')).toMatch(/drives but has 1 bay/);
  });

  it('flags the wrong VLAN, internet access, no PoE, no recorder, and no position', () => {
    const p = planCameras({
      cameras: [
        cam({
          view: null,
          pos: null,
          vlan: { vid: 20, name: 'Trusted', role: 'trusted', internet: 'allow' },
          feed: { device: 'sw', port: 'p2', poe: false },
        }),
      ],
      recorders: [nvr],
      floors,
    });
    expect(p.cameras[0]!.warnings.map((w) => w.code).sort()).toEqual(
      ['no_poe_port', 'no_recorder', 'no_view', 'not_camera_vlan', 'not_placed', 'vlan_internet'].sort(),
    );
    expect(p.unassigned.cameras).toBe(1);
    expect(p.cameras[0]!.polygon).toEqual([]);
  });

  it('uses the catalog resolution until a view is saved, and skips retired cameras', () => {
    const p = planCameras({
      cameras: [cam({ view: null, defaultMp: 8 }), cam({ id: 'old', status: 'retired' })],
      recorders: [],
      floors,
    });
    expect(p.cameras).toHaveLength(1);
    expect(p.cameras[0]!.bitrateKbps).toBe(8000);
  });
});
