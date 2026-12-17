/** Smaller read-mostly endpoints: health, audit log, search, overview stats, alerts, settings, saved views. */
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  zAuditQuery,
  zDisplaySettings,
  toPatch,
  zId,
  zIdParams,
  zSavedViewCreate,
  zSearchQuery,
  nowIso,
  type AuditEvent,
  type OverviewStats,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { countRows } from '../db/count.js';
import { blockedAttempts } from '../core/net-guard.js';
import { searchAll } from '../core/search.js';
import { mutate } from '../core/mutate.js';
import { forbidden } from '../core/errors.js';
import type { Db } from '../db/client.js';

export const APP_VERSION = '0.1.0';

export function getSetting<T>(db: Db, scope: string, key: string): T | undefined {
  return db
    .select()
    .from(s.settings)
    .where(eq(s.settings.id, `${scope}:${key}`))
    .get()?.value as T | undefined;
}

export function putSetting(db: Db, scope: string, key: string, value: unknown): void {
  db.insert(s.settings)
    .values({ id: `${scope}:${key}`, scope, key, value, updatedAt: nowIso() })
    .onConflictDoUpdate({ target: s.settings.id, set: { value, updatedAt: nowIso() } })
    .run();
}

export async function miscRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/health', { config: { role: 'public' }, schema: { tags: ['System'] } }, async () => ({
    ok: true,
    version: APP_VERSION,
    outboundBlocked: blockedAttempts().length,
  }));

  r.get(
    '/audit',
    { schema: { tags: ['Audit'], querystring: zAuditQuery } },
    async (req): Promise<AuditEvent[]> => {
      const q = req.query;
      return app.db
        .select()
        .from(s.auditEvents)
        .where(
          and(
            q.siteId ? or(eq(s.auditEvents.siteId, q.siteId), isNull(s.auditEvents.siteId)) : undefined,
            q.entityType ? eq(s.auditEvents.entityType, q.entityType) : undefined,
            q.entityId ? eq(s.auditEvents.entityId, q.entityId) : undefined,
            q.actor ? eq(s.auditEvents.actorName, q.actor) : undefined,
            q.before ? lt(s.auditEvents.id, q.before) : undefined,
          ),
        )
        .orderBy(desc(s.auditEvents.id))
        .limit(q.limit)
        .all() as AuditEvent[];
    },
  );

  r.get('/search', { schema: { tags: ['Search'], querystring: zSearchQuery } }, async (req) =>
    searchAll(app.db, req.query.siteId, req.query.q, req.query.limit),
  );

  r.get(
    '/overview',
    { schema: { tags: ['Overview'], querystring: z.object({ siteId: zId }) } },
    async (req) => {
      const siteId = req.query.siteId;
      const group = (col: ReturnType<typeof sql.raw>, table: string) =>
        Object.fromEntries(
          app.db
            .all<{ k: string; n: number }>(
              sql`SELECT ${col} AS k, COUNT(*) AS n FROM ${sql.raw(table)} WHERE site_id = ${siteId} GROUP BY 1`,
            )
            .map((x) => [x.k, x.n]),
        );
      const power = app.db.get<{ idle: number | null; max: number | null }>(
        sql`SELECT SUM(power_idle_w) AS idle, SUM(power_max_w) AS max FROM devices WHERE site_id = ${siteId} AND status = 'active'`,
      );
      const byStatus = group(sql.raw('status'), 'devices');
      const byExposure = group(sql.raw('exposure'), 'services');
      const stats: OverviewStats = {
        devices: {
          total: Object.values(byStatus).reduce((a, b) => a + b, 0),
          byStatus,
          byType: group(sql.raw('type'), 'devices'),
        },
        services: { total: Object.values(byExposure).reduce((a, b) => a + b, 0), byExposure },
        rooms: countRows(app.db, s.rooms, eq(s.rooms.siteId, siteId)),
        racks: countRows(app.db, s.racks, eq(s.racks.siteId, siteId)),
        links: countRows(app.db, s.links, eq(s.links.siteId, siteId)),
        powerIdleW: power?.idle ?? 0,
        powerMaxW: power?.max ?? 0,
        openAlerts: countRows(
          app.db,
          s.alerts,
          and(eq(s.alerts.siteId, siteId), eq(s.alerts.status, 'open')),
        ),
        recent: app.db
          .select()
          .from(s.auditEvents)
          .where(eq(s.auditEvents.siteId, siteId))
          .orderBy(desc(s.auditEvents.id))
          .limit(8)
          .all() as AuditEvent[],
      };
      return stats;
    },
  );

  r.get(
    '/alerts',
    {
      schema: {
        tags: ['Alerts'],
        // "active" = open or acknowledged (not yet resolved).
        querystring: z.object({ siteId: zId, status: z.string().default('open') }),
      },
    },
    async (req) =>
      app.db
        .select()
        .from(s.alerts)
        .where(
          and(
            eq(s.alerts.siteId, req.query.siteId),
            req.query.status === 'active'
              ? inArray(s.alerts.status, ['open', 'acknowledged'])
              : eq(s.alerts.status, req.query.status),
          ),
        )
        .orderBy(desc(s.alerts.createdAt))
        .all(),
  );

  // ---- display settings (global) ----
  r.get('/settings/display', { schema: { tags: ['Settings'] } }, async () =>
    zDisplaySettings.parse(getSetting(app.db, 'global', 'display') ?? {}),
  );
  r.put(
    '/settings/display',
    { config: { role: 'owner' }, schema: { tags: ['Settings'], body: toPatch(zDisplaySettings) } },
    async (req) => {
      const next = zDisplaySettings.parse({
        ...(getSetting<object>(app.db, 'global', 'display') ?? {}),
        ...req.body,
      });
      putSetting(app.db, 'global', 'display', next);
      return next;
    },
  );

  // ---- saved views (per user; shared when auth is disabled) ----
  r.get(
    '/views',
    { schema: { tags: ['Settings'], querystring: z.object({ page: z.string() }) } },
    async (req) =>
      app.db
        .select({
          id: s.savedViews.id,
          page: s.savedViews.page,
          name: s.savedViews.name,
          state: s.savedViews.state,
        })
        .from(s.savedViews)
        .where(
          and(
            eq(s.savedViews.page, req.query.page),
            req.user && !app.config.authDisabled ? eq(s.savedViews.userId, req.user.id) : undefined,
          ),
        )
        .all(),
  );
  r.post(
    '/views',
    { config: { role: 'viewer' }, schema: { tags: ['Settings'], body: zSavedViewCreate } },
    async (req, reply) => {
      const row = mutate(app.db, { actor: req.actor }, (m) =>
        m.create('saved_view', {
          ...req.body,
          userId: app.config.authDisabled ? null : (req.user?.id ?? null),
        }),
      );
      return reply.code(201).send(row);
    },
  );
  r.delete(
    '/views/:id',
    { config: { role: 'viewer' }, schema: { tags: ['Settings'], params: zIdParams } },
    async (req, reply) => {
      mutate(app.db, { actor: req.actor }, (m) => {
        const v = m.require<{ userId: string | null }>('saved_view', req.params.id);
        if (v.userId && v.userId !== req.user?.id) throw forbidden();
        m.delete('saved_view', req.params.id);
      });
      return reply.code(204).send();
    },
  );
}
