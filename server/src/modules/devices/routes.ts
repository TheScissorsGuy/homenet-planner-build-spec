import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  zDeviceBulk,
  zDeviceClone,
  zDeviceCreate,
  zDeviceDecommission,
  zDeviceMove,
  zDeviceUpdate,
  zId,
  zIdParams,
  zImpactQuery,
  type Device,
} from '@homenet/shared';
import { getOrThrow } from '../../core/crud.js';
import { mutate } from '../../core/mutate.js';
import { deleteAttachments, removeFiles } from '../attachments.js';
import {
  bulkUpdate,
  cloneDevice,
  createDevice,
  decommissionDevice,
  decommissionImpact,
  deleteDevice,
  getDeviceDetail,
  listDevices,
  moveDevice,
  moveImpact,
  updateDevice,
} from './service.js';

export async function deviceRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['Devices'];

  r.get('/devices', { schema: { tags, querystring: z.object({ siteId: zId }) } }, async (req) =>
    listDevices(app.db, req.query.siteId),
  );

  r.get('/devices/:id', { schema: { tags, params: zIdParams } }, async (req) => {
    const device = getOrThrow<Device>(app.db, 'device', req.params.id);
    return getDeviceDetail(app.db, device.id, device);
  });

  r.post('/devices', { schema: { tags, body: zDeviceCreate } }, async (req, reply) => {
    const device = mutate(app.db, { actor: req.actor }, (m) => createDevice(m, req.body));
    return reply.code(201).send(device);
  });

  r.patch('/devices/:id', { schema: { tags, params: zIdParams, body: zDeviceUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => updateDevice(m, req.params.id, req.body)),
  );

  r.delete('/devices/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    // Its receipts and photos go with it (files removed once the delete has committed).
    const files = mutate(app.db, { actor: req.actor }, (m) => {
      deleteDevice(m, req.params.id);
      return deleteAttachments(m, 'device', [req.params.id]);
    });
    removeFiles(app.config.uploadsDir, files);
    return reply.code(204).send();
  });

  r.post('/devices/bulk', { schema: { tags, body: zDeviceBulk } }, async (req) => ({
    updated: mutate(app.db, { actor: req.actor }, (m) => bulkUpdate(m, req.body.ids, req.body.patch)),
  }));

  r.post(
    '/devices/:id/clone',
    { schema: { tags, params: zIdParams, body: zDeviceClone } },
    async (req, reply) => {
      const copy = mutate(app.db, { actor: req.actor }, (m) =>
        cloneDevice(m, req.params.id, req.body.name, req.body.includeInterfaces),
      );
      return reply.code(201).send(copy);
    },
  );

  r.get(
    '/devices/:id/impact',
    { schema: { tags, params: zIdParams, querystring: zImpactQuery } },
    async (req) => {
      const device = getOrThrow<Device>(app.db, 'device', req.params.id);
      return req.query.action === 'move'
        ? moveImpact(app.db, device, req.query)
        : decommissionImpact(app.db, device);
    },
  );

  r.post('/devices/:id/move', { schema: { tags, params: zIdParams, body: zDeviceMove } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => moveDevice(m, req.params.id, req.body)),
  );

  r.post(
    '/devices/:id/decommission',
    { schema: { tags, params: zIdParams, body: zDeviceDecommission } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => decommissionDevice(m, req.params.id, req.body)),
  );
}
