/**
 * Extensions API (§16): list, install from a zip or a folder, approve, enable/disable, configure,
 * uninstall; the bridge for sandboxed frames; command handlers and map overlays. Managing
 * extensions needs the owner role: installing one runs its code on the server.
 *
 * Frames and their files are served outside /api at /ext/<id>/<path>, with a CSP that sandboxes
 * them and blocks every network request; /ext-sdk/ serves the small UI kit frames can load.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { EXTENSION_PERMISSIONS, UI_BRIDGE_METHODS, zId } from '@homenet/shared';
import { badRequest, notFound } from '../core/errors.js';

const tags = ['Extensions'];
const zExtId = z.object({ id: z.string().min(3).max(140) });

/** The frame CSP: an opaque-origin sandbox that can run its own scripts and reach nothing. */
export const FRAME_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

function sendFrameFile(reply: FastifyReply, file: string) {
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  return (
    reply
      .header('content-type', type)
      .header('content-security-policy', FRAME_CSP)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'no-cache')
      .header('referrer-policy', 'no-referrer')
      // Sandboxed frames have an opaque origin: their module scripts are cross-origin requests.
      .header('access-control-allow-origin', '*')
      .header('cross-origin-resource-policy', 'cross-origin')
      .send(fs.createReadStream(file))
  );
}

export async function extensionRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const ext = app.extensions;
  const owner = { role: 'owner' as const };
  const maxUpload = 25 * 1024 * 1024;

  app.addContentTypeParser(
    ['application/zip', 'application/x-zip-compressed'],
    { parseAs: 'buffer', bodyLimit: maxUpload },
    (_req, body, done) => done(null, body),
  );

  r.get('/extensions', { schema: { tags } }, async () => ext.list());
  r.get('/extensions/:id', { schema: { tags, params: zExtId } }, async (req) => ext.get(req.params.id));

  r.post('/extensions/inspect', { config: owner, bodyLimit: maxUpload, schema: { tags } }, async (req) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length)
      throw badRequest('Send the zip as the request body with Content-Type: application/zip');
    return ext.stageZip(req.body);
  });

  r.post(
    '/extensions/inspect-folder',
    {
      config: owner,
      bodyLimit: Math.ceil(maxUpload * 1.4),
      schema: {
        tags,
        body: z.object({
          files: z
            .array(z.object({ path: z.string().min(1).max(300), data: z.string() }))
            .min(1)
            .max(500),
        }),
      },
    },
    async (req) =>
      ext.stageFiles(req.body.files.map((f) => ({ path: f.path, data: Buffer.from(f.data, 'base64') }))),
  );

  r.post('/extensions/:id/inspect', { config: owner, schema: { tags, params: zExtId } }, async (req) =>
    ext.stageAvailable(req.params.id),
  );

  r.post(
    '/extensions/install',
    {
      config: owner,
      schema: {
        tags,
        body: z.object({
          token: z.string().min(1).max(64),
          approve: z.array(z.enum(EXTENSION_PERMISSIONS)).default([]),
        }),
      },
    },
    async (req) => ext.confirm(req.body.token, req.body.approve, req.actor),
  );

  r.post('/extensions/:id/approve', { config: owner, schema: { tags, params: zExtId } }, async (req) =>
    ext.approve(req.params.id, req.actor),
  );
  r.post('/extensions/:id/enable', { config: owner, schema: { tags, params: zExtId } }, async (req) =>
    ext.setEnabled(req.params.id, true, req.actor),
  );
  r.post('/extensions/:id/disable', { config: owner, schema: { tags, params: zExtId } }, async (req) =>
    ext.setEnabled(req.params.id, false, req.actor),
  );
  r.put(
    '/extensions/:id/settings',
    { config: owner, schema: { tags, params: zExtId, body: z.record(z.string(), z.unknown()) } },
    async (req) => ext.putSettings(req.params.id, req.body, req.actor),
  );
  r.delete(
    '/extensions/:id',
    {
      config: owner,
      schema: {
        tags,
        params: zExtId,
        querystring: z.object({ keepData: z.enum(['true', 'false']).default('true') }),
      },
    },
    async (req, reply) => {
      await ext.uninstall(req.params.id, req.query.keepData === 'true', req.actor);
      return reply.code(204).send();
    },
  );

  // ---- calls from the app on behalf of a frame or a contribution ----
  r.post(
    '/extensions/:id/ui',
    {
      config: { role: 'viewer' },
      schema: {
        tags,
        params: zExtId,
        body: z.object({ method: z.enum(UI_BRIDGE_METHODS), params: z.unknown().optional(), siteId: zId }),
      },
    },
    async (req) => ({
      value: await ext.ui(req.params.id, req.body.method, req.body.params, {
        siteId: req.body.siteId,
        role: req.user!.role,
      }),
    }),
  );

  r.post(
    '/extensions/:id/commands/:commandId',
    {
      config: { role: 'viewer' },
      schema: {
        tags,
        params: zExtId.extend({ commandId: z.string().max(40) }),
        body: z.object({ siteId: zId }),
      },
    },
    async (req) =>
      ext.command(req.params.id, req.params.commandId, { siteId: req.body.siteId, role: req.user!.role }),
  );

  r.post(
    '/extensions/:id/overlays/:overlayId',
    {
      config: { role: 'viewer' },
      schema: {
        tags,
        params: zExtId.extend({ overlayId: z.string().max(40) }),
        body: z.object({ siteId: zId, view: z.string().max(40).default('physical') }),
      },
    },
    async (req) => ext.overlay(req.params.id, req.params.overlayId, req.body.siteId, req.body.view),
  );
}

/** /ext/<id>/<file> and /ext-sdk/<file>: outside /api, public (frames can't send the session cookie). */
export async function extensionStaticRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string; '*': string } }>(
    '/ext/:id/*',
    { config: { role: 'public' } },
    async (req, reply) => {
      const file = app.extensions.staticFile(req.params.id, req.params['*']);
      if (!file) throw notFound('file');
      return sendFrameFile(reply, file);
    },
  );
  app.get<{ Params: { file: string } }>(
    '/ext-sdk/:file',
    { config: { role: 'public' } },
    async (req, reply) => {
      if (!/^homenet-ui\.(js|css)$/.test(req.params.file)) throw notFound('file');
      const file = path.join(app.config.extSdkDir, req.params.file);
      if (!fs.existsSync(file)) throw notFound('file');
      return sendFrameFile(reply, file);
    },
  );
}
