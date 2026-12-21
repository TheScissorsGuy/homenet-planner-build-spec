/**
 * Wi-Fi survey: readings taken around the house (CSV from a phone app, or typed in per room), how they
 * compare with the prediction, and the wall-loss calibration fitted from them. Readings are plan rows
 * (audited, branch-aware); the calibration is a per-site setting applied to every prediction once
 * someone applies it, and reset the same way.
 *
 *  - GET    /wifi/survey?siteId           readings with predictions, the applied calibration, a fresh fit
 *  - POST   /wifi/survey/parse            read a CSV and show what would be imported (nothing saved)
 *  - POST   /wifi/survey/import           save parsed readings as one survey
 *  - POST   /wifi/survey/clear            delete a survey's readings (or all of them)
 *  - CRUD   /wifi/readings                single readings (typed in per room)
 *  - PUT    /wifi/calibration?siteId      fit the current readings and apply the result
 *  - DELETE /wifi/calibration?siteId      back to the table wall losses
 */
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkReadings,
  fitCalibration,
  parseSurveyCsv,
  zSiteQuery,
  zSurveyImport,
  zWifiReadingCreate,
  type ParsedSurvey,
  type SurveyView,
  type WifiBand,
  type WifiReading,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { registerCrud } from '../core/crud.js';
import { badRequest } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import { wifiScene } from '../core/wifi.js';
import { putSetting } from './misc.js';
import { assertInSite } from './place.js';

const tags = ['Wi-Fi'];

const asReading = (r: SiteSnapshot['wifiReadings'][number]): WifiReading => ({
  id: r.id,
  floorId: r.floorId,
  roomId: r.roomId,
  at: [r.x, r.y],
  band: r.band as WifiBand,
  dbm: r.dbm,
  apId: r.apId,
  label: r.label,
});

export function surveyView(db: Db, siteId: string): SurveyView {
  const snap = loadSnapshot(db, siteId);
  const scene = wifiScene(snap);
  const height = snap.wifi.clientHeightMm;
  const readings = snap.wifiReadings.map(asReading);
  const checks = new Map(checkReadings(scene, readings, height).map((c) => [c.id, c]));
  const rows = snap.wifiReadings
    .slice()
    .sort((a, b) => (a.label ?? '').localeCompare(b.label ?? '') || a.createdAt.localeCompare(b.createdAt));
  return {
    readings: rows.map((r) => {
      const c = checks.get(r.id);
      const apId = r.apId ?? c?.apId ?? null;
      return {
        ...asReading(r),
        roomName: r.roomId ? (snap.room.get(r.roomId)?.name ?? null) : null,
        apName: apId ? (snap.device.get(apId)?.name ?? null) : null,
        ssid: r.ssid,
        takenAt: r.takenAt,
        source: r.source,
        predicted: c?.predicted ?? null,
      };
    }),
    labels: [...new Set(rows.map((r) => r.label).filter((l): l is string => !!l))],
    calibration: snap.wifiCalibration,
    fit: fitCalibration(scene, readings, height),
  };
}

function checkReading(
  m: Mutator,
  siteId: string,
  d: { floorId?: string; roomId?: string | null; apId?: string | null },
) {
  if (d.floorId) assertInSite(m, 'floor', d.floorId, siteId);
  if (d.roomId) {
    const room = assertInSite(m, 'room', d.roomId, siteId) as { floorId?: string };
    if (d.floorId && room.floorId !== d.floorId) throw badRequest('That room is on another floor');
  }
  if (d.apId) assertInSite(m, 'device', d.apId, siteId);
}

export async function wifiSurveyRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/wifi/survey', { schema: { tags, querystring: zSiteQuery } }, async (req) =>
    surveyView(app.db, req.query.siteId),
  );

  r.post(
    '/wifi/survey/parse',
    {
      config: { role: 'viewer' },
      bodyLimit: 5 * 1024 * 1024,
      schema: {
        tags,
        body: z.object({
          siteId: z.string().min(1),
          csv: z.string().max(5_000_000),
          floorId: z.string().nullish(),
        }),
      },
    },
    async (req): Promise<ParsedSurvey> => {
      const snap = loadSnapshot(app.db, req.body.siteId);
      const floors = snap.floors.slice().sort((a, b) => a.level - b.level);
      const ctx = {
        floors: floors.map((f) => ({ id: f.id, name: f.name, level: f.level })),
        rooms: snap.rooms.map((x) => ({
          id: x.id,
          name: x.name,
          floorId: x.floorId,
          polygon: x.polygon ?? null,
        })),
        aps: snap.devices
          .filter((d) => d.type === 'access_point' || d.type === 'router')
          .map((d) => ({ id: d.id, name: d.name, macs: d.macs })),
      };
      const floorId =
        req.body.floorId && snap.floor.has(req.body.floorId) ? req.body.floorId : (floors[0]?.id ?? null);
      return parseSurveyCsv(req.body.csv, ctx, floorId);
    },
  );

  r.post(
    '/wifi/survey/import',
    { bodyLimit: 5 * 1024 * 1024, schema: { tags, body: zSurveyImport } },
    async (req) => {
      const { siteId, label, readings } = req.body;
      const created = mutate(app.db, { actor: req.actor }, (m) =>
        readings.map((x) => {
          checkReading(m, siteId, x);
          return m.create<{ id: string }>('wifi_reading', { ...x, siteId, label, source: x.source ?? 'csv' })
            .id;
        }),
      );
      return { created: created.length };
    },
  );

  r.post(
    '/wifi/survey/clear',
    { schema: { tags, body: z.object({ siteId: z.string().min(1), label: z.string().nullish() }) } },
    async (req) => {
      const { siteId, label } = req.body;
      const ids = app.db
        .select({ id: s.wifiReadings.id })
        .from(s.wifiReadings)
        .where(and(eq(s.wifiReadings.siteId, siteId), label ? eq(s.wifiReadings.label, label) : undefined))
        .all();
      mutate(app.db, { actor: req.actor }, (m) => ids.forEach(({ id }) => m.delete('wifi_reading', id)));
      return { deleted: ids.length };
    },
  );

  registerCrud(app, {
    entity: 'wifi_reading',
    path: '/wifi/readings',
    tag: tags[0]!,
    create: zWifiReadingCreate,
    update: zWifiReadingCreate.omit({ siteId: true }).partial(),
    listQuery: zSiteQuery,
    listWhere: (q) => eq(s.wifiReadings.siteId, q.siteId),
    orderBy: asc(s.wifiReadings.createdAt),
    beforeCreate: (m, d) => {
      checkReading(m, d.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string; floorId: string }>('wifi_reading', id);
      checkReading(m, cur.siteId, { floorId: cur.floorId, ...d });
      return d;
    },
  });

  r.put('/wifi/calibration', { schema: { tags, querystring: zSiteQuery } }, async (req) => {
    const { fit } = surveyView(app.db, req.query.siteId);
    if (!fit.calibration) throw badRequest(fit.reason ?? 'Nothing to fit');
    putSetting(app.db, req.query.siteId, 'wifi-calibration', fit.calibration);
    app.lint.refresh(req.query.siteId);
    return surveyView(app.db, req.query.siteId);
  });

  r.delete('/wifi/calibration', { schema: { tags, querystring: zSiteQuery } }, async (req) => {
    app.db
      .delete(s.settings)
      .where(eq(s.settings.id, `${req.query.siteId}:wifi-calibration`))
      .run();
    app.lint.refresh(req.query.siteId);
    return surveyView(app.db, req.query.siteId);
  });
}
