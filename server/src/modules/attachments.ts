/**
 * Attachments (receipts, photos, files on projects, BOM lines and journal entries), stored in the data volume.
 *
 * Uploads are the raw file body sent as application/octet-stream, with the filename and real type in the query
 * string. That keeps multipart parsing out of the server, and the octet-stream parser is registered only inside
 * this plugin, so no other route accepts raw bodies. Files are stored under uploads/ by attachment id (never a
 * user-supplied path) and served with nosniff; only images and PDFs open inline, everything else downloads.
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  uuidv7,
  zAttachmentQuery,
  zAttachmentUpload,
  zIdParams,
  type Attachment,
  type AttachmentOwner,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { getOrThrow } from '../core/crud.js';
import { badRequest } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';

type Reader = Pick<Db, 'select'>;

/** Raster images and PDFs are shown in the browser; SVG and HTML never are (they can run script). */
const INLINE = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
]);

const cleanMime = (m: string): string =>
  /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(m) ? m.toLowerCase() : 'application/octet-stream';

/** The site an attachment owner belongs to; throws 404 if the owner doesn't exist. */
function ownerSite(m: Mutator, ownerType: AttachmentOwner, ownerId: string): string {
  if (ownerType === 'project') return m.require<{ siteId: string }>('project', ownerId).siteId;
  if (ownerType === 'journal_entry') return m.require<{ siteId: string }>('journal_entry', ownerId).siteId;
  if (ownerType === 'floor') return m.require<{ siteId: string }>('floor', ownerId).siteId;
  if (ownerType === 'device') return m.require<{ siteId: string }>('device', ownerId).siteId;
  const line = m.require<{ projectId: string }>('bom_line', ownerId);
  return m.require<{ siteId: string }>('project', line.projectId).siteId;
}

export function listAttachments(db: Reader, ownerType: AttachmentOwner, ownerIds: string[]): Attachment[] {
  if (!ownerIds.length) return [];
  return db
    .select()
    .from(s.attachments)
    .where(and(eq(s.attachments.ownerType, ownerType), inArray(s.attachments.ownerId, ownerIds)))
    .all()
    .map(({ path: _p, ...a }) => a as Attachment);
}

/**
 * Delete the attachment rows of some owners inside a mutation, returning the stored file names so the
 * caller can remove the files once the transaction has committed.
 */
export function deleteAttachments(m: Mutator, ownerType: AttachmentOwner, ownerIds: string[]): string[] {
  if (!ownerIds.length) return [];
  const rows = m.tx
    .select({ id: s.attachments.id, path: s.attachments.path })
    .from(s.attachments)
    .where(and(eq(s.attachments.ownerType, ownerType), inArray(s.attachments.ownerId, ownerIds)))
    .all();
  for (const r of rows) m.delete('attachment', r.id);
  return rows.map((r) => r.path);
}

/** Best-effort removal of stored files (a missing file is not an error). */
export function removeFiles(uploadsDir: string, files: string[]): void {
  for (const f of files) fs.rmSync(path.join(uploadsDir, path.basename(f)), { force: true });
}

/** RFC 6266 Content-Disposition with an ASCII fallback and the UTF-8 name. */
function disposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export async function attachmentRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { uploadsDir, uploadMaxBytes } = app.config;

  // Scoped to this plugin: the raw body arrives as a Buffer.
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: uploadMaxBytes },
    (_req, body, done) => done(null, body),
  );

  r.get('/attachments', { schema: { tags: ['Attachments'], querystring: zAttachmentQuery } }, async (req) =>
    listAttachments(app.db, req.query.ownerType, [req.query.ownerId]),
  );

  r.post(
    '/attachments',
    { bodyLimit: uploadMaxBytes, schema: { tags: ['Attachments'], querystring: zAttachmentUpload } },
    async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || !body.length)
        throw badRequest('Send the file as the request body with Content-Type: application/octet-stream');
      const { ownerType, ownerId, filename, mime } = req.query;
      const id = uuidv7();
      fs.mkdirSync(uploadsDir, { recursive: true });
      const file = path.join(uploadsDir, id);
      fs.writeFileSync(file, body, { flag: 'wx' });
      try {
        const row = mutate(app.db, { actor: req.actor }, (m) =>
          m.create<Attachment>('attachment', {
            id,
            siteId: ownerSite(m, ownerType, ownerId),
            ownerType,
            ownerId,
            filename: path.basename(filename.replace(/\\/g, '/')),
            mime: cleanMime(mime),
            sizeBytes: body.length,
            path: id,
          }),
        );
        const { path: _p, ...out } = row as Attachment & { path: string };
        return reply.code(201).send(out);
      } catch (err) {
        fs.rmSync(file, { force: true });
        throw err;
      }
    },
  );

  r.get(
    '/attachments/:id/file',
    { schema: { tags: ['Attachments'], params: zIdParams } },
    async (req, reply) => {
      const a = getOrThrow(app.db, 'attachment', req.params.id) as Attachment & { path: string };
      const file = path.join(uploadsDir, path.basename(a.path));
      if (!fs.existsSync(file)) throw badRequest('The file is missing from the data volume');
      const inline = INLINE.has(a.mime);
      return reply
        .header('Content-Type', inline ? a.mime : 'application/octet-stream')
        .header('Content-Disposition', disposition(inline ? 'inline' : 'attachment', a.filename))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'")
        .header('Cache-Control', 'private, max-age=3600')
        .send(fs.createReadStream(file));
    },
  );

  r.delete(
    '/attachments/:id',
    { schema: { tags: ['Attachments'], params: zIdParams } },
    async (req, reply) => {
      const file = mutate(app.db, { actor: req.actor }, (m) => {
        const a = m.require<{ path: string }>('attachment', req.params.id);
        m.delete('attachment', req.params.id);
        return a.path;
      });
      removeFiles(uploadsDir, [file]);
      return reply.code(204).send();
    },
  );
}
