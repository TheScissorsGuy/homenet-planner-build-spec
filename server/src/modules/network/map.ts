/**
 * Network map (§7.1): the graph for each view, and the saved layout (dragged positions and
 * collapsed containers) per site and view. Layout is presentation, not plan data, so it is kept
 * in settings rather than the audit log; saving it needs Editor like any other write.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import {
  nowIso,
  zMapLayoutPut,
  zMapQuery,
  type MapGraph,
  type MapLayout,
  type MapView,
} from '@homenet/shared';
import { notFound } from '../../core/errors.js';
import { addRadioLinks, buildMapGraph } from '../../core/mapgraph.js';
import { loadSnapshot } from '../../core/snapshot.js';
import type { Db } from '../../db/client.js';
import * as s from '../../db/schema/index.js';

const layoutKey = (view: MapView) => `map.layout.${view}`;

export function getMapLayout(db: Db, siteId: string, view: MapView): MapLayout {
  const row = db
    .select()
    .from(s.settings)
    .where(eq(s.settings.id, `${siteId}:${layoutKey(view)}`))
    .get();
  const v = row?.value as Partial<MapLayout> | undefined;
  return { positions: v?.positions ?? {}, collapsed: v?.collapsed ?? [] };
}

export function setMapLayout(db: Db, siteId: string, view: MapView, value: MapLayout): void {
  const key = layoutKey(view);
  db.insert(s.settings)
    .values({ id: `${siteId}:${key}`, scope: siteId, key, value, updatedAt: nowIso() })
    .onConflictDoUpdate({ target: s.settings.id, set: { value, updatedAt: nowIso() } })
    .run();
}

export async function mapRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const requireSite = (siteId: string) => {
    if (!app.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
      throw notFound('site', siteId);
  };

  r.get('/map', { schema: { tags: ['Map'], querystring: zMapQuery } }, async (req): Promise<MapGraph> => {
    requireSite(req.query.siteId);
    const graph = buildMapGraph(loadSnapshot(app.db, req.query.siteId), req.query.view);
    return graph.view === 'iot' ? addRadioLinks(graph, app.integrations.meshLinks(req.query.siteId)) : graph;
  });

  r.get(
    '/map/layout',
    { schema: { tags: ['Map'], querystring: zMapQuery } },
    async (req): Promise<MapLayout> => {
      requireSite(req.query.siteId);
      return getMapLayout(app.db, req.query.siteId, req.query.view);
    },
  );

  r.put(
    '/map/layout',
    { schema: { tags: ['Map'], body: zMapLayoutPut } },
    async (req): Promise<MapLayout> => {
      const { siteId, view, positions, collapsed } = req.body;
      requireSite(siteId);
      const value = { positions, collapsed: [...new Set(collapsed)] };
      setMapLayout(app.db, siteId, view, value);
      return value;
    },
  );
}
