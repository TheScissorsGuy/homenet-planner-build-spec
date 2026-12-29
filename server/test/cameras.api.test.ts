import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CameraPlan } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('camera planner', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const dev = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get()!;
  const plan = async () =>
    (await app.inject({ method: 'GET', url: `/api/v1/cameras?siteId=${siteId}` })).json<
      CameraPlan & { recorderNames: Record<string, string> }
    >();

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('plans the demo cameras: views, recorder, VLAN, PoE and coverage', async () => {
    const p = await plan();
    const drive = p.cameras.find((c) => c.name === 'cam-driveway')!;
    expect(drive.hasView).toBe(true);
    expect(drive.polygon.length).toBeGreaterThan(10);
    expect(drive.vlan?.role).toBe('cameras');
    expect(drive.feed?.poe).toBe(true);
    expect(drive.warnings).toEqual([]);
    expect(p.recorderNames[drive.recorderId!]).toBe('nas-01');
    const nas = p.recorders.find((r) => r.name === 'nas-01')!;
    expect(nas.cameras).toBe(2);
    expect(nas.storageGb).toBeGreaterThan(3000);
    const garage = p.floors.flatMap((f) => f.rooms).find((r) => r.name === 'Garage')!;
    expect(garage.pct).toBeGreaterThan(50);
    // The planned backyard camera isn't placed or recorded yet.
    const back = p.cameras.find((c) => c.name === 'cam-backyard');
    if (back) expect(back.warnings.map((w) => w.code)).toContain('no_recorder');
  });

  it('saves a view and recomputes', async () => {
    const id = dev('cam-porch').id;
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/cameras/${id}/view`,
      payload: { retentionDays: 7, recordMode: 'continuous', headingDeg: -90 },
    });
    expect(res.statusCode).toBe(200);
    const porch = (await plan()).cameras.find((c) => c.id === id)!;
    expect(porch.view.retentionDays).toBe(7);
    expect(porch.view.headingDeg).toBe(270);
    expect(porch.storageGb).toBeCloseTo(604.8, 1);
  });

  it('creates a view for a camera without one', async () => {
    const back = db.select().from(s.devices).where(eq(s.devices.name, 'cam-backyard')).get();
    if (!back) return;
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/cameras/${back.id}/view`,
      payload: { recorderDeviceId: dev('nas-01').id },
    });
    expect(res.statusCode).toBe(200);
    const row = (await plan()).cameras.find((c) => c.id === back.id)!;
    expect(row.hasView).toBe(true);
    expect(row.warnings.map((w) => w.code)).not.toContain('no_recorder');
  });

  it('refuses non-cameras and bad recorders', async () => {
    const cam = dev('cam-driveway').id;
    const notCam = await app.inject({
      method: 'PUT',
      url: `/api/v1/cameras/${dev('nas-01').id}/view`,
      payload: { fovDeg: 90 },
    });
    expect(notCam.statusCode).toBe(400);
    const badRec = await app.inject({
      method: 'PUT',
      url: `/api/v1/cameras/${cam}/view`,
      payload: { recorderDeviceId: dev('sw-poe').id },
    });
    expect(badRec.statusCode).toBe(400);
    const badFov = await app.inject({
      method: 'PUT',
      url: `/api/v1/cameras/${cam}/view`,
      payload: { fovDeg: 2 },
    });
    expect(badFov.statusCode).toBe(400);
  });

  it('removes the view with the camera', async () => {
    const id = dev('cam-driveway').id;
    db.delete(s.devices).where(eq(s.devices.id, id)).run();
    expect(db.select().from(s.cameraViews).where(eq(s.cameraViews.deviceId, id)).get()).toBeUndefined();
  });

  it('404s an unknown site', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/cameras?siteId=nope` });
    expect(res.statusCode).toBe(404);
  });
});
