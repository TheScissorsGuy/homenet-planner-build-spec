import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FloorPlan, LintReport, Point, Takeoff } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import { loadBuiltinPacks } from '../src/core/catalog-packs.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

const CATALOG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'catalog');
const rect = (x1: number, y1: number, x2: number, y2: number): Point[] => [
  [x1, y1],
  [x2, y1],
  [x2, y2],
  [x1, y2],
];

describe('floor plan API', () => {
  let app: FastifyInstance;
  let db: Db;
  let uploads = '';
  let siteId = '';
  let ground = '';
  let upstairs = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const plan = async () => (await call('GET', `/floorplan?siteId=${siteId}`)).json<FloorPlan>();
  const byName = <T extends { id: string; name: string }>(rows: T[], name: string) =>
    rows.find((r) => r.name === name)!;
  const room = (name: string) => db.select().from(s.rooms).where(eq(s.rooms.name, name)).get()!;
  const device = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const port = (deviceName: string, name: string) =>
    db
      .select()
      .from(s.interfaces)
      .where(and(eq(s.interfaces.deviceId, device(deviceName).id), eq(s.interfaces.name, name)))
      .get()!.id;
  const link = (id: string) => db.select().from(s.links).where(eq(s.links.id, id)).get()!;
  const place = (kind: string, id: string, floorId: string, x: number, y: number) =>
    call('POST', '/floorplan/place', { kind, id, floorId, x, y });
  const wallPlate = async (name: string, roomName: string) =>
    (
      await call('POST', '/devices', {
        siteId,
        name,
        type: 'wall_plate',
        roomId: room(roomName).id,
        interfaces: [
          { name: 'A', media: 'rj45' },
          { name: 'B', media: 'rj45' },
        ],
      })
    ).json<{ id: string }>().id;

  let runA = '';
  let runB = '';

  beforeAll(async () => {
    uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-fp-'));
    db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true, uploadsDir: uploads }, db));
    siteId = db.select().from(s.sites).get()!.id;
    // These tests draw their own plan and check hand-worked numbers, so start from a blank one
    // (the seeded drawing has its own test below).
    db.update(s.links).set({ routeId: null }).run();
    for (const t of [s.cableRoutes, s.openings, s.walls, s.risers, s.conduits, s.planPaths])
      db.delete(t).run();
    db.update(s.rooms).set({ polygon: null }).run();
    db.update(s.devices).set({ posX: null, posY: null }).run();
    db.update(s.racks).set({ posX: null, posY: null }).run();
    ground = db.select().from(s.floors).where(eq(s.floors.name, 'Ground floor')).get()!.id;
    upstairs = db.select().from(s.floors).where(eq(s.floors.name, 'Upstairs')).get()!.id;
    // Our own outlines, so the test doesn't depend on the seeded drawing.
    const outline = async (name: string, polygon: Point[]) =>
      expect((await call('PATCH', `/rooms/${room(name).id}`, { polygon })).statusCode).toBe(200);
    await outline('Network closet', rect(0, 0, 2000, 2000));
    await outline('Office', rect(2000, 0, 6000, 4000));
    await outline('Upstairs hallway', rect(0, 0, 4000, 3000));
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(uploads, { recursive: true, force: true });
  });

  it('draws walls and keeps openings inside them', async () => {
    const walls = await call('POST', '/walls/batch', {
      siteId,
      floorId: ground,
      points: rect(0, 0, 2000, 2000),
      closed: true,
      material: 'brick',
    });
    expect(walls.statusCode).toBe(201);
    const ws = walls.json<Array<{ id: string; a: Point; b: Point }>>();
    expect(ws).toHaveLength(4);
    const door = await call('POST', '/openings', {
      siteId,
      wallId: ws[0]!.id,
      kind: 'door',
      offsetMm: 50,
      widthMm: 800,
    });
    expect(door.json()).toMatchObject({ offsetMm: 400 }); // pulled in so the door fits
    expect(
      (
        await call('POST', '/openings', {
          siteId,
          wallId: ws[0]!.id,
          kind: 'window',
          offsetMm: 1000,
          widthMm: 3000,
        })
      ).statusCode,
    ).toBe(400);
    expect((await call('DELETE', `/walls/${ws[0]!.id}`)).statusCode).toBe(204);
    expect(db.select().from(s.openings).all()).toHaveLength(0);
  });

  it('places things in the room under the point', async () => {
    const rack = db.select().from(s.racks).get()!;
    expect((await place('rack', rack.id, ground, 1000, 1000)).statusCode).toBe(200);
    const wp = await wallPlate('wp-test', 'Living room');
    const placed = await place('device', wp, ground, 3000, 1000);
    expect(placed.json()).toMatchObject({ roomId: room('Office').id, posX: 3000, posY: 1000 });
    const outside = await place('device', wp, ground, 50_000, 50_000);
    expect(outside.statusCode).toBe(400);
    expect(outside.json().error.message).toMatch(/inside a room/);
    const racked = await place('device', device('pp-01').id, ground, 1500, 1500);
    expect(racked.statusCode).toBe(409);
    expect(racked.json().error.message).toBe('pp-01 is in Closet rack: place the rack instead');

    const p = await plan();
    expect(p.devices.find((d) => d.name === 'pp-01')).toMatchObject({ floorId: ground, at: [1000, 1000] });
    expect(p.devices.find((d) => d.id === wp)).toMatchObject({ floorId: ground, at: [3000, 1000] });
    expect(p.devices.find((d) => d.name === 'pve-01')!.ports.length).toBeGreaterThan(0);
  });

  it('creates a routed run and keeps its length in step with the plan', async () => {
    const res = await call('POST', '/cable-runs', {
      siteId,
      aInterfaceId: port('pp-01', '10'),
      aFace: 'rear',
      bInterfaceId: port('wp-test', 'A'),
      bFace: 'rear',
      cableType: 'cat6',
      label: 'R-10',
      segments: [{ floorId: ground, points: [[1000, 3000]] }],
    });
    expect(res.statusCode).toBe(201);
    runA = res.json<{ id: string }>().id;
    // Path 2000 + dist((1000,3000),(3000,1000)) = 4828; drops: panel at U8 (333 mm) and plate at 300 mm
    // under a 2740 mm ceiling = 2407 + 2440; slack 2 × 600 + termination 2 × 150 = 1500.
    // 11 175 rounds up to 37 × 305 = 11 285.
    expect(link(runA)).toMatchObject({ computedLengthMm: 11_285, status: 'planned' });
    const r = (await plan()).runs.find((x) => x.linkId === runA)!;
    expect(r.length).toMatchObject({ horizontalMm: 4828, dropsMm: 4847, slackMm: 1200, terminationMm: 300 });
    expect(r.a.roomName).toBe('Network closet');

    // A higher ceiling lengthens both drops: 4828 + 2667 + 2700 + 1500 = 11 695 → 39 × 305.
    await call('PATCH', `/floors/${ground}`, { ceilingHeightMm: 3000 });
    expect(link(runA).computedLengthMm).toBe(11_895);
    // Moving the plate drags the run's end with it: 2000 + 4000 + 2667 + 2700 + 1500 = 12 867 → 43 × 305.
    await place('device', device('wp-test').id, ground, 5000, 3000);
    expect(link(runA).computedLengthMm).toBe(13_115);
    // The measured length is the user's and is never overwritten.
    await call('PATCH', `/links/${runA}`, { actualLengthMm: 13_500 });
    await place('device', device('wp-test').id, ground, 3000, 1000);
    expect(link(runA)).toMatchObject({ computedLengthMm: 11_895, actualLengthMm: 13_500 });
  });

  it('climbs through a riser and checks conduit fill and power', async () => {
    const riser = await call('POST', '/risers', {
      siteId,
      name: 'Closet riser',
      x: 1500,
      y: 1500,
      bottomFloorId: ground,
      topFloorId: upstairs,
      innerDiameterMm: 8,
    });
    expect(riser.statusCode).toBe(201);
    expect(
      (
        await call('POST', '/risers', {
          siteId,
          name: 'x',
          x: 0,
          y: 0,
          bottomFloorId: upstairs,
          topFloorId: ground,
        })
      ).statusCode,
    ).toBe(400);
    const wpUp = await wallPlate('wp-upstairs', 'Upstairs hallway');
    await place('device', wpUp, upstairs, 3000, 2000);
    const res = await call('POST', '/cable-runs', {
      siteId,
      aInterfaceId: port('pp-01', '11'),
      aFace: 'rear',
      bInterfaceId: port('wp-upstairs', 'A'),
      bFace: 'rear',
      segments: [
        { floorId: ground, points: [[1500, 1500]] },
        { floorId: upstairs, points: [[1500, 1500]] },
      ],
    });
    runB = res.json<{ id: string }>().id;
    // Path 707 + 1581 = 2288; climb from the ground ceiling (3000) to the upstairs one (5490) = 2490;
    // drops 2667 + 2140; + 1500 = 11 085 → 37 × 305 = 11 285.
    expect(link(runB).computedLengthMm).toBe(11_285);
    const riserId = riser.json<{ id: string }>().id;
    const p = await plan();
    expect(p.runs.find((x) => x.linkId === runB)!.route!.conduitIds).toEqual([riserId]);
    // One Cat6 (30 mm²) in an 8 mm sleeve (50 mm²) is 60 %, over the 53 % single-cable limit.
    expect(byName(p.risers, 'Closet riser')).toMatchObject({
      cableCount: 1,
      fill: { pct: 60.1, limitPct: 53, over: true },
    });

    // A conduit along run A's first leg, and a power line beside it.
    await call('POST', '/conduits', {
      siteId,
      floorId: ground,
      name: 'Closet sleeve',
      innerDiameterMm: 21,
      path: [
        [1000, 500],
        [1000, 3500],
      ],
    });
    await call('POST', '/plan-paths', {
      siteId,
      floorId: ground,
      kind: 'power',
      name: 'Kitchen circuit',
      points: [
        [1080, 800],
        [1080, 3200],
      ],
    });
    const after = await plan();
    const a = after.runs.find((x) => x.linkId === runA)!;
    expect(a.route!.conduitIds).toEqual([byName(after.conduits, 'Closet sleeve').id]);
    expect(a.warnings).toEqual(['Runs alongside a power line for 6.6 ft']);

    const lint = (await call('GET', `/lint?siteId=${siteId}`)).json<LintReport>();
    const ids = (rule: string) => lint.findings.filter((f) => f.ruleId === rule);
    expect(ids('conduit.fill').map((f) => f.entity?.label)).toEqual(['Closet riser']);
    expect(ids('cable.near-power').map((f) => f.entity?.id)).toEqual([runA]);
  });

  it('builds a take-off and pushes it to a project BOM idempotently', async () => {
    const t = (await call('GET', `/floorplan/takeoff?siteId=${siteId}`)).json<Takeoff>();
    // Only planned runs drawn on the plan: A (measured 13 500 wins over 11 895) and B (11 285).
    // The seeded R-09 has no route. Waste: 24 785 × 1.1 = 27 263.5 → 27 264.
    expect(t.cableByType).toEqual([{ cableType: 'cat6', runs: 2, lengthMm: 24_785, withWasteMm: 27_264 }]);
    const key = (k: string) => t.lines.find((l) => l.key === k)!;
    expect(key('cable:cat6')).toMatchObject({ qty: 1, unit: 'box' });
    expect(key('cable:cat6').catalogItemId).not.toBeNull();
    expect(key('keystone:cat6').qty).toBe(2);
    expect(key('wallplate:2').qty).toBe(2);
    expect(key('panel-ports').qty).toBe(2);
    expect(key('panel-ports').detail).toMatch(/^pp-01: \d+ of 24 free/);

    const first = await call('POST', '/floorplan/takeoff/to-project', {
      siteId,
      newProjectName: 'Cabling 2026',
    });
    expect(first.statusCode).toBe(200);
    const { projectId, added } = first.json<{ projectId: string; added: number }>();
    expect(added).toBe(t.lines.length);
    expect((await call('POST', '/floorplan/takeoff/to-project', { siteId, projectId })).json()).toMatchObject(
      { added: 0, updated: 0, removed: 0 },
    );

    // An ordered line is left alone; the rest follow the plan.
    const lines = db.select().from(s.bomLines).where(eq(s.bomLines.projectId, projectId)).all();
    const box = lines.find((l) => l.takeoffKey === 'cable:cat6')!;
    await call('PATCH', `/bom-lines/${box.id}`, { status: 'ordered' });
    expect((await call('DELETE', `/links/${runB}`)).statusCode).toBe(204);
    // Deleting a cable removes its route too.
    expect(db.select().from(s.cableRoutes).all()).toHaveLength(1);
    const again = (await call('POST', '/floorplan/takeoff/to-project', { siteId, projectId })).json();
    expect(again).toMatchObject({ added: 0 });
    expect(again.updated).toBeGreaterThan(0);
    const keystone = db
      .select()
      .from(s.bomLines)
      .where(and(eq(s.bomLines.projectId, projectId), eq(s.bomLines.takeoffKey, 'keystone:cat6')))
      .get()!;
    expect(keystone.qty).toBe(1);
    expect(db.select().from(s.bomLines).where(eq(s.bomLines.id, box.id)).get()!.notes).toBe(box.notes);
  });

  it('unroutes a cable but keeps it and its last length', async () => {
    const routeId = link(runA).routeId!;
    expect((await call('DELETE', `/cable-routes/${routeId}`)).statusCode).toBe(204);
    expect(link(runA)).toMatchObject({ routeId: null, computedLengthMm: 11_895 });
    const again = await call('POST', '/cable-routes', {
      linkId: runA,
      segments: [{ floorId: ground, points: [[1000, 3000]] }],
      slackMm: 0,
      terminationMm: 0,
    });
    expect(again.statusCode).toBe(201);
    // Without slack and termination: 4828 + 5367 = 10 195 → 34 × 305 = 10 370.
    expect(link(runA).computedLengthMm).toBe(10_370);
  });

  it('merges settings instead of resetting them', async () => {
    const put = await call('PUT', '/settings/cabling', { roundUpMm: 1 });
    expect(put.json()).toMatchObject({ roundUpMm: 1, wastePct: 10, serviceLoopMm: 600 });
    expect(link(runA).computedLengthMm).toBe(10_195);
    await call('PUT', '/settings/display', { currency: 'EUR' });
    const display = (await call('PUT', '/settings/display', { units: 'metric' })).json();
    expect(display).toMatchObject({ units: 'metric', currency: 'EUR' });
  });

  it('installs a BOM part straight onto the plan', async () => {
    const cam = db.select().from(s.catalogItems).where(eq(s.catalogItems.category, 'camera')).get()!;
    const project = (await call('POST', '/projects', { siteId, name: 'Office camera' })).json<{
      id: string;
    }>();
    const line = (
      await call('POST', '/bom-lines', { projectId: project.id, catalogItemId: cam.id, qty: 2 })
    ).json<{
      id: string;
    }>();
    const off = await call('POST', `/bom-lines/${line.id}/install`, {
      qty: 1,
      names: ['cam-office'],
      floorId: ground,
      posX: 90_000,
      posY: 0,
    });
    expect(off.statusCode).toBe(400);
    const ok = await call('POST', `/bom-lines/${line.id}/install`, {
      qty: 1,
      names: ['cam-office'],
      status: 'planned',
      floorId: ground,
      posX: 4000,
      posY: 2000,
    });
    expect(ok.statusCode).toBe(201);
    expect(device('cam-office')).toMatchObject({ roomId: room('Office').id, posX: 4000, posY: 2000 });
  });

  it('stores trace images as floor attachments', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const up = await app.inject({
      method: 'POST',
      url: `/api/v1/attachments?ownerType=floor&ownerId=${ground}&filename=plan.png&mime=image/png`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: png,
    });
    expect(up.statusCode).toBe(201);
    const id = up.json<{ id: string }>().id;
    expect(
      (await call('PATCH', `/floors/${ground}`, { planImage: id, scalePxPerM: 50 })).json(),
    ).toMatchObject({
      planImage: id,
      scalePxPerM: 50,
    });
  });
});

describe('seeded floor plan', () => {
  let app: FastifyInstance;
  let siteId = '';
  beforeAll(async () => {
    const db = memDb();
    loadBuiltinPacks(db, CATALOG);
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('draws the house with every in-wall run routed and measured from the plan', async () => {
    const p = (await app.inject({ url: `/api/v1/floorplan?siteId=${siteId}` })).json<FloorPlan>();
    expect(p.floors).toHaveLength(2);
    expect(p.rooms.every((r) => r.polygon && r.polygon.length >= 4)).toBe(true);
    expect(p.walls.length).toBeGreaterThan(15);
    const runs = p.runs.filter((r) => /^R-0\d$/.test(r.label ?? ''));
    expect(runs).toHaveLength(9);
    for (const r of runs) {
      expect(r.route, r.label!).not.toBeNull();
      expect(r.length!.totalMm, r.label!).toBe(r.computedLengthMm);
    }
    const run = (label: string) => runs.find((r) => r.label === label)!;
    const name = (id: string) => [...p.conduits, ...p.risers].find((c) => c.id === id)?.name;
    // Upstairs runs climb through the riser; garage runs go through the conduit.
    for (const l of ['R-05', 'R-08']) {
      expect(run(l).length!.climbMm).toBeGreaterThan(0);
      expect(run(l).route!.conduitIds.map(name)).toEqual(['Closet riser']);
    }
    for (const l of ['R-06', 'R-09']) expect(run(l).route!.conduitIds.map(name)).toEqual(['Garage conduit']);
    // The one deliberate problem: R-01 shares the office ceiling with a lighting circuit.
    expect(runs.filter((r) => r.warnings.length).map((r) => r.label)).toEqual(['R-01']);
    expect(run('R-01').actualLengthMm).toBe(13_716);
    // Gear in the rack is drawn at the rack.
    expect(p.devices.find((d) => d.name === 'sw-core')!.at).toEqual([6250, 700]);
  });

  it('takes off only the planned garage AP run', async () => {
    const t = (await app.inject({ url: `/api/v1/floorplan/takeoff?siteId=${siteId}` })).json<Takeoff>();
    expect(t.cableByType).toEqual([expect.objectContaining({ cableType: 'cat6', runs: 1, lengthMm: 9760 })]);
    expect(t.lines.find((l) => l.key === 'conduit:conduit:21')).toMatchObject({ qty: 3, unit: 'stick' });
    const all = (
      await app.inject({ url: `/api/v1/floorplan/takeoff?siteId=${siteId}&includeInstalled=true` })
    ).json<Takeoff>();
    expect(all.cableByType.reduce((n, c) => n + c.runs, 0)).toBe(9);
    // "false" in a query string means false (not a truthy string).
    const none = (
      await app.inject({ url: `/api/v1/floorplan/takeoff?siteId=${siteId}&includeInstalled=false` })
    ).json<Takeoff>();
    expect(none.cableByType[0]!.runs).toBe(1);
  });
});
