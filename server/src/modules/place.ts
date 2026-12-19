/** Sites → floors → rooms, plus racks. Everything is site-scoped except sites themselves. */
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  zFloorCreate,
  zFloorUpdate,
  zId,
  zRackCreate,
  zRackUpdate,
  zRoomCreate,
  zRoomUpdate,
  zSiteCreate,
  zSiteUpdate,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { countRows } from '../db/count.js';
import { registerCrud } from '../core/crud.js';
import { badRequest, conflict } from '../core/errors.js';
import type { Mutator } from '../core/mutate.js';
import { recomputeRuns } from '../core/cabling.js';
import { deleteAttachments, removeFiles } from './attachments.js';

/** Heights and positions feed cable lengths: recompute the site's runs after these change. */
const recompute = (m: Mutator, row: Record<string, unknown>) => recomputeRuns(m, String(row.siteId));

/** Ensure a referenced row exists and belongs to the expected site. */
export function assertInSite(
  m: Mutator,
  entity: 'room' | 'rack' | 'floor' | 'device',
  id: string,
  siteId: string,
) {
  const row = m.require<{ siteId: string }>(entity, id);
  if (row.siteId !== siteId) throw badRequest(`${entity} ${id} belongs to a different site`);
  return row;
}

export async function placeRoutes(app: FastifyInstance): Promise<void> {
  registerCrud(app, {
    entity: 'site',
    path: '/sites',
    tag: 'Sites',
    create: zSiteCreate,
    update: zSiteUpdate,
    listQuery: z.object({}),
    // A share link sees only its own site.
    listWhere: (_q, req) => (req.share ? eq(s.sites.id, req.share.siteId) : undefined),
    orderBy: asc(s.sites.name),
    deleteRole: 'owner',
    beforeDelete: () => {
      if (countRows(app.db, s.sites) <= 1) throw conflict('You cannot delete the last site');
    },
  });

  registerCrud(app, {
    entity: 'floor',
    path: '/floors',
    tag: 'Sites',
    create: zFloorCreate,
    update: zFloorUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.floors.siteId, q.siteId),
    orderBy: [asc(s.floors.level), asc(s.floors.name)],
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      return d;
    },
    afterWrite: (m, row, op) => {
      if (op === 'update') recompute(m, row);
    },
    beforeDelete: (m, id) => {
      // Trace images belong to the floor. The CRUD factory has no after-commit hook, so the files go
      // now (best effort); a floor delete can't fail past this point.
      removeFiles(app.config.uploadsDir, deleteAttachments(m, 'floor', [id]));
    },
  });

  registerCrud(app, {
    entity: 'room',
    path: '/rooms',
    tag: 'Sites',
    create: zRoomCreate,
    update: zRoomUpdate,
    listQuery: z.object({ siteId: zId, floorId: zId.optional() }),
    listWhere: (q) =>
      and(eq(s.rooms.siteId, q.siteId), q.floorId ? eq(s.rooms.floorId, q.floorId) : undefined),
    orderBy: asc(s.rooms.name),
    beforeCreate: (m, d) => {
      assertInSite(m, 'floor', d.floorId, d.siteId);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      if (d.floorId) assertInSite(m, 'floor', d.floorId, m.require<{ siteId: string }>('room', id).siteId);
      return d;
    },
    afterWrite: (m, row, op) => {
      if (op !== 'create') recompute(m, row);
    },
  });

  registerCrud(app, {
    entity: 'rack',
    path: '/racks',
    tag: 'Sites',
    create: zRackCreate,
    update: zRackUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.racks.siteId, q.siteId),
    orderBy: asc(s.racks.name),
    beforeCreate: (m, d) => {
      if (d.roomId) assertInSite(m, 'room', d.roomId, d.siteId);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      if (d.roomId) assertInSite(m, 'room', d.roomId, m.require<{ siteId: string }>('rack', id).siteId);
      return d;
    },
    beforeDelete: (m, id) => {
      // Un-rack devices explicitly so the change shows up in each device's history.
      const racked = m.tx.select({ id: s.devices.id }).from(s.devices).where(eq(s.devices.rackId, id)).all();
      for (const d of racked) m.update('device', d.id, { rackId: null, rackU: null });
    },
    afterWrite: (m, row, op) => {
      if (op !== 'create') recompute(m, row);
    },
  });
}
