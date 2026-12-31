/**
 * Security › Advisories. Import a KEV catalog or vendor CSV, see which devices it hits, dismiss
 * what doesn't apply. The KEV download (GET from cisa.gov) is the only outbound request, off until
 * the owner turns it on.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, count, eq, max } from 'drizzle-orm';
import { z } from 'zod';
import {
  ADVISORY_SETTINGS_KEY,
  ADVISORY_SOURCES,
  toPatch,
  zAdvisoryDismiss,
  zAdvisoryImport,
  zAdvisorySettings,
  zId,
  zIdParams,
  type Advisory,
  type AdvisoryMatch,
  type AdvisorySource,
} from '@homenet/shared';
import { advisorySettings, advisoryStatus, siteMatches } from '../core/advisories.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { mutate } from '../core/mutate.js';
import * as s from '../db/schema/index.js';
import { putSetting } from './misc.js';

const tags = ['Security'];

export type AdvisoryRow = AdvisoryMatch & { advisory: Advisory; deviceName: string };

export async function advisoryRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const sources = () =>
    app.db
      .select({ source: s.advisories.source, count: count(), updatedAt: max(s.advisories.updatedAt) })
      .from(s.advisories)
      .groupBy(s.advisories.source)
      .all();

  r.get(
    '/security/advisories',
    { schema: { tags, querystring: z.object({ siteId: zId, deviceId: zId.optional() }) } },
    async (req) => {
      const { matches, advisories, devices } = siteMatches(app.db, req.query.siteId);
      const rows: AdvisoryRow[] = matches
        .filter((m) => !req.query.deviceId || m.deviceId === req.query.deviceId)
        .map((m) => ({
          ...m,
          advisory: advisories.get(m.advisoryId)!,
          deviceName: devices.get(m.deviceId)!.name,
        }));
      const n = (st: AdvisoryMatch['status']) => rows.filter((x) => x.status === st).length;
      return {
        rows,
        counts: {
          affected: n('affected'),
          check: n('check'),
          dismissed: n('dismissed'),
          exploited: rows.filter((x) => x.status !== 'dismissed' && x.advisory.exploited).length,
          devices: new Set(rows.filter((x) => x.status !== 'dismissed').map((x) => x.deviceId)).size,
        },
        sources: sources(),
        settings: advisorySettings(app.db),
        status: advisoryStatus(app.db),
      };
    },
  );

  r.post(
    '/security/advisories/import',
    { bodyLimit: 48 * 1024 * 1024, schema: { tags, body: zAdvisoryImport } },
    async (req) => {
      try {
        return app.advisories.import(req.body.text);
      } catch (e) {
        throw badRequest((e as Error).message);
      }
    },
  );

  r.delete(
    '/security/advisories',
    {
      config: { role: 'owner' },
      schema: { tags, querystring: z.object({ source: z.enum(ADVISORY_SOURCES) }) },
    },
    async (req) => ({ removed: app.advisories.removeSource(req.query.source as AdvisorySource) }),
  );

  r.post('/security/advisories/download', { config: { role: 'owner' }, schema: { tags } }, async () => {
    if (!advisorySettings(app.db).kevDownload)
      throw conflict('Turn on the KEV download first: it fetches the catalog from cisa.gov.');
    try {
      return await app.advisories.downloadKev();
    } catch (e) {
      throw badRequest(`Couldn't download the KEV catalog: ${(e as Error).message}`);
    }
  });

  r.post(
    '/security/advisories/dismissals',
    { schema: { tags, body: zAdvisoryDismiss } },
    async (req, reply) => {
      const b = req.body;
      const device = app.db.select().from(s.devices).where(eq(s.devices.id, b.deviceId)).get();
      if (!device || device.siteId !== b.siteId) throw notFound('device', b.deviceId);
      if (
        !app.db
          .select({ id: s.advisories.id })
          .from(s.advisories)
          .where(eq(s.advisories.id, b.advisoryId))
          .get()
      )
        throw notFound('advisory', b.advisoryId);
      const row = mutate(app.db, { actor: req.actor }, (m) => {
        const cur = m.tx
          .select()
          .from(s.advisoryDismissals)
          .where(
            and(
              eq(s.advisoryDismissals.advisoryId, b.advisoryId),
              eq(s.advisoryDismissals.deviceId, b.deviceId),
            ),
          )
          .get();
        const data = { reason: b.reason, note: b.note ?? null };
        return cur
          ? m.update('advisory_dismissal', cur.id, data)
          : m.create('advisory_dismissal', {
              siteId: b.siteId,
              advisoryId: b.advisoryId,
              deviceId: b.deviceId,
              ...data,
            });
      });
      app.advisories.syncSite(b.siteId);
      return reply.code(201).send(row);
    },
  );

  r.delete(
    '/security/advisories/dismissals/:id',
    { schema: { tags, params: zIdParams } },
    async (req, reply) => {
      const row = app.db
        .select()
        .from(s.advisoryDismissals)
        .where(eq(s.advisoryDismissals.id, req.params.id))
        .get();
      if (!row) throw notFound('dismissal', req.params.id);
      mutate(app.db, { actor: req.actor }, (m) => m.delete('advisory_dismissal', row.id));
      app.advisories.syncSite(row.siteId);
      return reply.code(204).send();
    },
  );

  r.get('/settings/advisories', { schema: { tags: ['Settings'] } }, async () => advisorySettings(app.db));
  r.put(
    '/settings/advisories',
    { config: { role: 'owner' }, schema: { tags: ['Settings'], body: toPatch(zAdvisorySettings) } },
    async (req) => {
      const next = zAdvisorySettings.parse({ ...advisorySettings(app.db), ...req.body });
      putSetting(app.db, 'global', ADVISORY_SETTINGS_KEY, next);
      return next;
    },
  );
}
