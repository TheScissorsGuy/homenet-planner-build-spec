/**
 * Demo floor plan for the seeded house: room outlines, walls with doors and windows, positions for
 * the gear, a riser from the closet to the upstairs hallway, a conduit into the garage, a ceiling path
 * down the hall, one lighting circuit that runs too close to a cable (a deliberate warning), and routes
 * for the in-wall runs so their lengths are computed rather than typed. Coordinates are mm, y down.
 *
 * Ground floor (11 m × 9 m, porch below):     Upstairs (over the house part):
 *   Garage | Closet | Office                    Hall | Primary bedroom
 *          | Hall   | Living                         | Bedroom 2
 *   Kitchen         | Living
 */
import { runDefaults, zCablingSettings, type Point, type RouteSegment } from '@homenet/shared';
import { and, eq } from 'drizzle-orm';
import type { Mutator } from '../../core/mutate.js';
import { recomputeRuns } from '../../core/cabling.js';
import * as s from '../schema/index.js';

type RoomKey = 'closet' | 'living' | 'kitchen' | 'office' | 'garage' | 'porch' | 'primary' | 'bed2' | 'hall';

const rect = (x1: number, y1: number, x2: number, y2: number): Point[] => [
  [x1, y1],
  [x2, y1],
  [x2, y2],
  [x1, y2],
];

export function seedDemoPlan(
  m: Mutator,
  ctx: { siteId: string; ground: string; upstairs: string; rackId: string; rooms: Record<RoomKey, string> },
): void {
  const { siteId, ground, upstairs, rooms: R } = ctx;

  // ---- rooms
  const outline: Record<RoomKey, Point[]> = {
    garage: rect(0, 0, 5500, 6000),
    closet: rect(5500, 0, 7000, 1800),
    office: rect(7000, 0, 11000, 3800),
    living: rect(7000, 3800, 11000, 9000),
    kitchen: rect(2500, 6000, 7000, 9000),
    porch: rect(7000, 9000, 11000, 10800),
    hall: rect(5500, 0, 7000, 6000),
    primary: rect(7000, 0, 11000, 4500),
    bed2: rect(7000, 4500, 11000, 9000),
  };
  for (const [k, polygon] of Object.entries(outline)) m.update('room', R[k as RoomKey], { polygon });
  m.update('room', R.garage, { ceilingHeightMm: 3000 });

  // ---- walls (exterior 200 mm, interior 120 mm), doors and windows
  const wall = (floorId: string, a: Point, b: Point, material = 'drywall', thicknessMm = 120) =>
    m.create<{ id: string }>('wall', { siteId, floorId, a, b, thicknessMm, material, heightMm: null }).id;
  const opening = (wallId: string, kind: string, offsetMm: number, widthMm: number) =>
    m.create('opening', { siteId, wallId, kind, offsetMm, widthMm });
  const exterior = (floorId: string, pts: Point[]) =>
    pts.map((a, i) => wall(floorId, a, pts[(i + 1) % pts.length]!, 'exterior', 200));

  const [north, east, south] = exterior(ground, [
    [0, 0],
    [11000, 0],
    [11000, 9000],
    [2500, 9000],
    [2500, 6000],
    [0, 6000],
  ]);
  opening(north!, 'window', 9000, 1500); // office
  opening(east!, 'window', 6500, 1800); // living
  opening(south!, 'door', 2000, 910); // front door, onto the porch
  opening(south!, 'window', 6200, 1200); // kitchen
  const garageWall = wall(ground, [5500, 0], [5500, 6000], 'concrete', 150);
  opening(garageWall, 'door', 4500, 810);
  const closetFront = wall(ground, [5500, 1800], [7000, 1800]);
  opening(closetFront, 'door', 750, 760);
  const hallEast = wall(ground, [7000, 0], [7000, 9000]);
  opening(hallEast, 'door', 2600, 810); // office
  opening(hallEast, 'opening', 5200, 1200); // living
  wall(ground, [7000, 3800], [11000, 3800]);
  wall(ground, [2500, 6000], [5500, 6000]);

  exterior(upstairs, rect(5500, 0, 11000, 9000));
  const upHall = wall(upstairs, [7000, 0], [7000, 9000]);
  opening(upHall, 'door', 2000, 810);
  opening(upHall, 'door', 5200, 810);
  wall(upstairs, [7000, 4500], [11000, 4500]);
  wall(upstairs, [5500, 6000], [7000, 6000]);

  // ---- positions
  const deviceId = (name: string) =>
    m.tx
      .select({ id: s.devices.id })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
      .get()?.id;
  const at = (name: string, x: number, y: number) => {
    const id = deviceId(name);
    if (id) m.update('device', id, { posX: x, posY: y });
  };
  m.update('rack', ctx.rackId, { posX: 6250, posY: 700 });
  at('ISP modem', 6800, 300);
  at('pihole', 5800, 1500);
  at('ha-green', 6150, 1500);
  at('ap-garage', 2750, 3000);
  at('cam-driveway', 1250, 5850);
  at('wp-office', 10850, 2000);
  at('office-desktop', 10300, 2000);
  at('office-printer', 10400, 3300);
  at('eve-energy-office', 8000, 400);
  at('ap-living', 9000, 6400);
  at('wp-living', 7150, 7500);
  at('living-tv', 7500, 7500);
  at('nanoleaf-living', 10000, 8600);
  at('plug-coffee', 4000, 8700);
  at('cam-porch', 10700, 9200);
  at('sensor-front-door', 9000, 9300);
  at('ap-upstairs', 6250, 3000);
  at('thermostat', 5650, 4500);
  at('wp-bedroom2', 10850, 6500);
  at('bedroom-lamp', 10500, 600);
  // ---- camera views: both record to the NAS; the porch one only on motion.
  const nasId = deviceId('nas-01');
  const view = (name: string, v: Record<string, unknown>) => {
    const id = deviceId(name);
    if (id)
      m.create('camera_view', {
        deviceId: id,
        fovDeg: 100,
        rangeMm: 12_000,
        resolutionMp: 8,
        codec: 'h265',
        fps: 15,
        bitrateKbps: null,
        recordMode: 'continuous',
        motionPct: 20,
        retentionDays: 30,
        recorderDeviceId: nasId ?? null,
        ...v,
      });
  };
  view('cam-driveway', { headingDeg: 20 });
  view('cam-porch', { headingDeg: 255, recordMode: 'motion', motionPct: 30, rangeMm: 9000 });

  for (const [label, x, y] of [
    ['Closet wall', 5600, 300],
    ['Living room TV wall', 7150, 7900],
    ['Office desk', 10850, 2600],
  ] as const) {
    const o = m.tx.select({ id: s.outlets.id }).from(s.outlets).where(eq(s.outlets.label, label)).get();
    if (o) m.update('outlet', o.id, { posX: x, posY: y });
  }

  // ---- pathways
  m.create('riser', {
    siteId,
    name: 'Closet riser',
    kind: 'riser',
    x: 5800,
    y: 400,
    bottomFloorId: ground,
    topFloorId: upstairs,
    innerDiameterMm: 53, // 2" conduit
    notes: 'Up through the closet ceiling into the hall cupboard.',
  });
  m.create('conduit', {
    siteId,
    floorId: ground,
    name: 'Garage conduit',
    kind: 'conduit',
    innerDiameterMm: 21, // 3/4" EMT
    innerAreaMm2: null,
    path: [
      [5400, 1000],
      [1250, 1000],
      [1250, 5600],
    ],
    notes: 'Surface EMT along the garage ceiling.',
  });
  m.create('plan_path', {
    siteId,
    floorId: ground,
    kind: 'ceiling',
    name: 'Hall ceiling',
    points: [
      [6250, 1900],
      [6250, 8800],
    ],
    notes: null,
  });
  m.create('plan_path', {
    siteId,
    floorId: ground,
    kind: 'power',
    name: 'Office lighting',
    points: [
      [8000, 780],
      [9800, 780],
    ],
    notes: 'Runs within 8 cm of R-01 for 1.8 m: the planner flags it.',
  });

  // ---- routes for the in-wall runs (the panel end sits at the rack)
  const g = (...points: Point[]): RouteSegment => ({ floorId: ground, points });
  const u = (...points: Point[]): RouteSegment => ({ floorId: upstairs, points });
  const routes: Record<string, RouteSegment[]> = {
    'R-01': [g([10850, 700])],
    'R-02': [g([10750, 1100])],
    'R-03': [g([6250, 2500], [6250, 7500])],
    'R-04': [g([6250, 2500], [6250, 6400])],
    'R-05': [g([5800, 400]), u([5800, 400], [6250, 1500])],
    'R-06': [g([5400, 1000], [1250, 1000])],
    'R-07': [g([6250, 2500], [6250, 8800], [10700, 8800])],
    'R-08': [g([5800, 400]), u([5800, 400], [6250, 6500], [10850, 6500])],
    'R-09': [g([5400, 1000], [2750, 1000])],
  };
  const d = runDefaults(zCablingSettings.parse({}));
  for (const [label, segments] of Object.entries(routes)) {
    const link = m.tx
      .select({ id: s.links.id })
      .from(s.links)
      .where(and(eq(s.links.siteId, siteId), eq(s.links.label, label)))
      .get();
    if (!link) continue;
    const route = m.create<{ id: string }>('cable_route', {
      siteId,
      segments,
      runHeightMm: null,
      slackMm: d.slackMm,
      terminationMm: d.terminationMm,
      conduitIds: [],
    });
    m.update('link', link.id, { routeId: route.id });
  }
  recomputeRuns(m, siteId);

  // Two runs were measured after they were pulled.
  for (const [label, mm] of [
    ['R-01', 13_716],
    ['R-03', 11_887],
  ] as const) {
    const link = m.tx.select({ id: s.links.id }).from(s.links).where(eq(s.links.label, label)).get();
    if (link) m.update('link', link.id, { actualLengthMm: mm });
  }
}
