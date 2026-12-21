import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ParsedSurvey, SurveyView, WifiView } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('Wi-Fi survey', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, payload: payload as object });
  const survey = async () => (await call('GET', `/wifi/survey?siteId=${siteId}`)).json<SurveyView>();

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('shows the seeded walkthrough against the prediction and a fit that improves it', async () => {
    const v = await survey();
    expect(v.readings.length).toBe(18);
    expect(v.labels).toEqual(['Walkthrough 2026-12-14']);
    expect(v.calibration).toBeNull();
    const living = v.readings.find((r) => r.roomName === 'Living room' && r.band === '5')!;
    expect(living).toMatchObject({ apName: 'ap-living', predicted: expect.any(Number) });
    const fit = v.fit.calibration!;
    expect(fit.wallFactor.drywall).toBeGreaterThan(0.2);
    expect(fit.rmsAfter).toBeLessThan(fit.rmsBefore);
    // The floor plan gets the readings to draw.
    const wifi = (await call('GET', `/wifi?siteId=${siteId}`)).json<WifiView>();
    expect(wifi.readings).toHaveLength(18);
  });

  it('applies the fit to every prediction, and resets it', async () => {
    const before = (await survey()).readings;
    const applied = (await call('PUT', `/wifi/calibration?siteId=${siteId}`)).json<SurveyView>();
    expect(applied.calibration?.readings).toBe(18);
    const wifi = (await call('GET', `/wifi?siteId=${siteId}`)).json<WifiView>();
    expect(wifi.scene.calibration?.wallFactor.drywall).toBe(applied.calibration!.wallFactor.drywall);
    const err = (rs: SurveyView['readings']) =>
      Math.sqrt(rs.reduce((t, r) => t + (r.dbm - r.predicted!) ** 2, 0) / rs.length);
    expect(err(applied.readings)).toBeLessThan(err(before));
    const reset = (await call('DELETE', `/wifi/calibration?siteId=${siteId}`)).json<SurveyView>();
    expect(reset.calibration).toBeNull();
    expect(reset.readings.map((r) => r.predicted)).toEqual(before.map((r) => r.predicted));
  });

  it('reads a CSV, imports it as a survey, and clears it', async () => {
    const csv =
      'Location,SSID,Signal (dBm),Frequency (MHz)\nOffice,Home,-58,5180\nKitchen,Home,-66,2437\nAttic,Home,-70,5180\n';
    const parsed = (await call('POST', '/wifi/survey/parse', { siteId, csv })).json<ParsedSurvey>();
    expect(parsed.rows.map((r) => r.problems)).toEqual([[], [], ['No room called “Attic”']]);
    const ok = parsed.rows.filter((r) => !r.problems.length);
    const res = await call('POST', '/wifi/survey/import', {
      siteId,
      label: 'Phone check',
      readings: ok.map((r) => ({
        floorId: r.floorId,
        roomId: r.roomId,
        x: r.x,
        y: r.y,
        band: r.band,
        dbm: r.dbm,
        ssid: r.ssid,
        source: 'csv',
      })),
    });
    expect(res.json()).toEqual({ created: 2 });
    expect((await survey()).labels).toEqual(['Phone check', 'Walkthrough 2026-12-14']);
    // Readings are audited plan rows.
    expect(
      db.select().from(s.auditEvents).where(eq(s.auditEvents.entityType, 'wifi_reading')).all().length,
    ).toBeGreaterThanOrEqual(20);
    expect((await call('POST', '/wifi/survey/clear', { siteId, label: 'Phone check' })).json()).toEqual({
      deleted: 2,
    });
  });

  it('takes a reading typed in for a room, and refuses one from another floor', async () => {
    const office = db.select().from(s.rooms).where(eq(s.rooms.name, 'Office')).get()!;
    const other = db
      .select()
      .from(s.floors)
      .all()
      .find((f) => f.id !== office.floorId)!;
    const ok = await call('POST', '/wifi/readings', {
      siteId,
      floorId: office.floorId,
      roomId: office.id,
      x: 1000,
      y: 1000,
      band: '5',
      dbm: -60,
    });
    expect(ok.statusCode).toBe(201);
    const bad = await call('POST', '/wifi/readings', {
      siteId,
      floorId: other.id,
      roomId: office.id,
      x: 1000,
      y: 1000,
      band: '5',
      dbm: -60,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toBe('That room is on another floor');
  });
});
