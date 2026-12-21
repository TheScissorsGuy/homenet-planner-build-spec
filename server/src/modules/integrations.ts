/**
 * Integration routes (Phase 16). /integrations is on main only (see MAIN_ONLY in app.ts): it
 * reads the real network, and proposals it applies land on main.
 *
 *  - /integrations/kinds                    built-in kinds and those enabled extensions add
 *  - /integrations                          CRUD (audited); no secret, only a credential reference
 *  - /integrations/:id                      settings, last sync, data, proposals and drift
 *  - /integrations/:id/sync|paste           fetch through the agent, or paste the responses
 *  - /integrations/:id/apply|ignore         act on proposals
 *  - /integrations/devices/:id/facts        what integrations know about one device
 *  - /integrations/devices/:id/mesh-history its radio links' quality over time
 *  - /devices/:id/blast-radius              what fails with a device (branch-aware: plan data)
 */
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  blastRadius,
  type BlastResult,
  zId,
  zIdParams,
  zIntegrationCreate,
  zIntegrationPaste,
  zIntegrationUpdate,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { mutate } from '../core/mutate.js';
import { notFound } from '../core/errors.js';
import { loadSnapshot } from '../core/snapshot.js';
import { powerFeeds } from '../core/rackpower.js';
import type { Row } from '../core/entities.js';
import type { Db } from '../db/client.js';
import type { IntegrationService } from '../agents/integrations.js';

const tags = ['Integrations'];
const owner = { role: 'owner' as const };
const zProposalIds = z.array(z.string().min(1).max(200)).min(1).max(5000);

export async function integrationRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const svc = app.integrations;

  r.get('/integrations/kinds', { schema: { tags } }, async () => svc.kinds());
  r.get('/integrations', { schema: { tags, querystring: z.object({ siteId: zId }) } }, async (req) =>
    svc.list(req.query.siteId),
  );
  r.post('/integrations', { schema: { tags, body: zIntegrationCreate } }, async (req, reply) => {
    const d = svc.normalize(req.body, true);
    const row = mutate(app.mainDb, { actor: req.actor }, (m) => {
      m.require('site', d.siteId);
      return m.create<Row>('integration', { ...d });
    });
    return reply.code(201).send(row);
  });
  r.get('/integrations/:id', { schema: { tags, params: zIdParams } }, async (req) =>
    svc.detail(req.params.id),
  );
  r.patch(
    '/integrations/:id',
    { schema: { tags, params: zIdParams, body: zIntegrationUpdate } },
    async (req) => {
      const cur = svc.row(req.params.id);
      const merged = { ...cur, ...req.body };
      svc.normalize(merged, false);
      return mutate(app.mainDb, { actor: req.actor }, (m) =>
        m.update<Row>('integration', cur.id, svc.editPatch(cur, { ...req.body })),
      );
    },
  );
  r.delete('/integrations/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    mutate(app.mainDb, { actor: req.actor }, (m) => m.delete('integration', req.params.id));
    return reply.code(204).send();
  });
  r.post('/integrations/:id/sync', { schema: { tags, params: zIdParams } }, async (req, reply) =>
    reply.code(202).send(svc.sync(req.params.id, req.actor.name)),
  );
  r.post(
    '/integrations/:id/paste',
    { bodyLimit: 20 * 1024 * 1024, schema: { tags, params: zIdParams, body: zIntegrationPaste } },
    async (req) => svc.paste(req.params.id, req.body.bundle),
  );
  r.post(
    '/integrations/:id/apply',
    { schema: { tags, params: zIdParams, body: z.object({ proposalIds: zProposalIds }) } },
    async (req) => svc.apply(req.params.id, req.body.proposalIds, req.actor),
  );
  r.post(
    '/integrations/:id/ignore',
    {
      schema: {
        tags,
        params: zIdParams,
        body: z.object({ proposalIds: zProposalIds, ignore: z.boolean().default(true) }),
      },
    },
    async (req) => svc.setIgnored(req.params.id, req.body.proposalIds, req.body.ignore, req.actor),
  );
  r.post('/integrations/:id/unpin', { config: owner, schema: { tags, params: zIdParams } }, async (req) =>
    mutate(app.mainDb, { actor: req.actor }, (m) =>
      m.update<Row>('integration', svc.row(req.params.id).id, { fingerprint: null }),
    ),
  );
  r.get('/integrations/devices/:id/facts', { schema: { tags, params: zIdParams } }, async (req) =>
    svc.deviceFacts(req.params.id),
  );
  r.get(
    '/integrations/devices/:id/mesh-history',
    {
      schema: {
        tags,
        params: zIdParams,
        querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
      },
    },
    async (req) => svc.meshHistory(req.params.id, req.query.days),
  );

  // The plan side reads the request's database (a branch shows its own blast radius); the
  // automations come from main, where integrations live.
  r.get('/devices/:id/blast-radius', { schema: { tags, params: zIdParams } }, async (req) => {
    const db = app.db;
    const dev = db
      .select({ siteId: s.devices.siteId })
      .from(s.devices)
      .where(eq(s.devices.id, req.params.id))
      .get();
    if (!dev) throw notFound('device', req.params.id);
    return deviceBlastRadius(db, svc, dev.siteId, req.params.id);
  });
}

/** What fails with a device, on `db`'s plan (shared with the assistant and MCP tools). */
export function deviceBlastRadius(
  db: Db,
  svc: Pick<IntegrationService, 'automations'>,
  siteId: string,
  deviceId: string,
): BlastResult {
  const snap = loadSnapshot(db, siteId);
  const serviceIds = snap.services.map((x) => x.id);
  const deps = serviceIds.length
    ? db.select().from(s.serviceDeps).where(inArray(s.serviceDeps.serviceId, serviceIds)).all()
    : [];
  return blastRadius(
    {
      devices: snap.devices,
      interfaces: snap.interfaces,
      links: snap.links,
      power: powerFeeds(snap),
      iot: snap.iot,
      services: snap.services,
      deps,
      automations: svc.automations(siteId),
    },
    deviceId,
  );
}
