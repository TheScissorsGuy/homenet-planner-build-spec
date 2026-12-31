/**
 * Phase 17 routes: API tokens, webhooks, read-only share links, the kiosk board, the family status
 * page and its settings. All on main.
 */
import fs from 'node:fs';
import path from 'node:path';
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  SHARE_VIEWS,
  hasRole,
  toPatch,
  zApiTokenCreate,
  zAppBackupSettings,
  zIdParams,
  zShareLinkCreate,
  zStatusPageSettings,
  zWebhookCreate,
  zWebhookUpdate,
  type ShareMe,
  type ShareView,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import { mutate } from '../core/mutate.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../core/errors.js';
import {
  createShareLink,
  createToken,
  listShareLinks,
  listTokens,
  sharePath,
  shareRow,
  shareView,
  tokenRow,
  webhookKey,
} from '../core/access-tokens.js';
import { webhookUrlProblem, webhookView } from '../core/webhooks.js';
import { familyFor, kioskFor, statusPageSettings } from '../core/status.js';
import { putSetting } from './misc.js';

const siteQuery = z.object({ siteId: z.string().min(1) });

export async function connectRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const db = app.mainDb;

  /** The signed-in account, or a clear refusal when there is none (auth disabled, a share link). */
  const account = (req: FastifyRequest) => {
    if (app.config.authDisabled)
      throw conflict('API tokens need accounts: turn off AUTH_DISABLED and sign in to create them');
    const u = req.user;
    if (!u || req.share || u.id.startsWith('ext:'))
      throw forbidden('Sign in with an account to manage API tokens');
    if (req.token) throw forbidden("An API token can't manage API tokens");
    return u;
  };

  // ============================================================================ API tokens
  const tTags = ['API tokens'];

  r.get('/tokens', { schema: { tags: tTags } }, async (req) => {
    const u = account(req);
    // Owners see every account's tokens (to revoke them); others see their own.
    return listTokens(db, u.role === 'owner' ? null : u.id);
  });

  r.post(
    '/tokens',
    { config: { role: 'viewer' }, schema: { tags: tTags, body: zApiTokenCreate } },
    async (req, reply) => {
      const u = account(req);
      if (req.body.scopes.includes('admin') && u.role !== 'owner')
        throw forbidden('Only owners can create tokens with the admin scope');
      if (req.body.scopes.includes('write') && !hasRole(u.role, 'editor'))
        throw forbidden('Viewers can only create read or MCP tokens');
      const { token, view } = createToken(db, req.actor, u.id, req.body);
      reply.code(201);
      // The only time the token is shown.
      return { token, ...view };
    },
  );

  r.delete(
    '/tokens/:id',
    { config: { role: 'viewer' }, schema: { tags: tTags, params: zIdParams } },
    async (req, reply) => {
      const u = account(req);
      const t = tokenRow(db, req.params.id);
      if (t.userId !== u.id && u.role !== 'owner') throw forbidden('You can only revoke your own tokens');
      mutate(db, { actor: req.actor }, (m) => m.delete('api_token', t.id));
      return reply.code(204).send();
    },
  );

  // ============================================================================ webhooks
  const wTags = ['Webhooks'];
  const hookRow = (id: string) => {
    const h = db.select().from(s.webhooks).where(eq(s.webhooks.id, id)).get();
    if (!h) throw notFound('webhook', id);
    return h;
  };
  const checkUrl = (url: string) => {
    const p = webhookUrlProblem(url);
    if (p) throw badRequest(p);
  };
  const checkSite = (siteId: string | null | undefined) => {
    if (siteId && !db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
      throw notFound('site', siteId);
  };

  r.get('/webhooks', { config: { role: 'owner' }, schema: { tags: wTags } }, async () =>
    db.select().from(s.webhooks).orderBy(desc(s.webhooks.createdAt)).all().map(webhookView),
  );

  r.post(
    '/webhooks',
    { config: { role: 'owner' }, schema: { tags: wTags, body: zWebhookCreate } },
    async (req, reply) => {
      checkUrl(req.body.url);
      checkSite(req.body.siteId);
      const row = mutate(db, { actor: req.actor }, (m) =>
        m.create<typeof s.webhooks.$inferSelect>('webhook', req.body),
      );
      reply.code(201);
      return webhookView(row);
    },
  );

  r.patch(
    '/webhooks/:id',
    { config: { role: 'owner' }, schema: { tags: wTags, params: zIdParams, body: zWebhookUpdate } },
    async (req) => {
      hookRow(req.params.id);
      if (req.body.url) checkUrl(req.body.url);
      checkSite(req.body.siteId);
      const row = mutate(db, { actor: req.actor }, (m) =>
        m.update<typeof s.webhooks.$inferSelect>('webhook', req.params.id, req.body),
      );
      return webhookView(row);
    },
  );

  r.delete(
    '/webhooks/:id',
    { config: { role: 'owner' }, schema: { tags: wTags, params: zIdParams } },
    async (req, reply) => {
      hookRow(req.params.id);
      mutate(db, { actor: req.actor }, (m) => m.delete('webhook', req.params.id));
      return reply.code(204).send();
    },
  );

  r.post(
    '/webhooks/:id/test',
    { config: { role: 'owner' }, schema: { tags: wTags, params: zIdParams } },
    async (req) => {
      hookRow(req.params.id);
      return app.webhooks.test(req.params.id);
    },
  );

  r.post(
    '/webhooks/:id/retry',
    { config: { role: 'owner' }, schema: { tags: wTags, params: zIdParams } },
    async (req) => {
      hookRow(req.params.id);
      return { queued: app.webhooks.retryFailed(req.params.id) };
    },
  );

  r.get(
    '/webhooks/:id/deliveries',
    { config: { role: 'owner' }, schema: { tags: wTags, params: zIdParams } },
    async (req) => {
      hookRow(req.params.id);
      return app.webhooks.deliveries(req.params.id);
    },
  );

  /** The signing key, for setting up the receiving end. Derived, never stored. */
  r.get(
    '/webhooks/:id/secret',
    { config: { role: 'owner' }, schema: { tags: wTags, params: zIdParams } },
    async (req) => {
      hookRow(req.params.id);
      return { secret: webhookKey(app.config.dataDir, req.params.id) };
    },
  );

  // ============================================================================ share links
  const shTags = ['Share links'];

  r.get(
    '/share-links',
    { config: { role: 'owner' }, schema: { tags: shTags, querystring: siteQuery } },
    async (req) => listShareLinks(db, req.query.siteId),
  );

  r.post(
    '/share-links',
    { config: { role: 'owner' }, schema: { tags: shTags, body: zShareLinkCreate } },
    async (req, reply) => {
      const { token, view } = createShareLink(db, req.actor, req.body);
      reply.code(201);
      return { token, url: `${sharePath(view)}?share=${token}`, ...view };
    },
  );

  r.post(
    '/share-links/:id/revoke',
    { config: { role: 'owner' }, schema: { tags: shTags, params: zIdParams } },
    async (req) => {
      const row = shareRow(db, req.params.id);
      if (row.revokedAt) return shareView(row);
      const next = mutate(db, { actor: req.actor }, (m) =>
        m.update<typeof s.shareLinks.$inferSelect>('share_link', row.id, {
          revokedAt: new Date().toISOString(),
        }),
      );
      return shareView(next);
    },
  );

  r.delete(
    '/share-links/:id',
    { config: { role: 'owner' }, schema: { tags: shTags, params: zIdParams } },
    async (req, reply) => {
      shareRow(db, req.params.id);
      mutate(db, { actor: req.actor }, (m) => m.delete('share_link', req.params.id));
      return reply.code(204).send();
    },
  );

  /** What the visitor's share link allows (the app reads this to draw a read-only shell). */
  r.get(
    '/share/me',
    { config: { role: 'public' }, schema: { tags: shTags } },
    async (req): Promise<ShareMe> => {
      const sh = req.share;
      if (!sh) throw unauthorized('Not a share link');
      const row = shareRow(db, sh.id);
      const site = db.select().from(s.sites).where(eq(s.sites.id, row.siteId)).get();
      return {
        siteId: row.siteId,
        siteName: site?.name ?? '',
        name: row.name,
        scope: row.scope as ShareMe['scope'],
        view: (row.view as ShareView | null) ?? null,
        path: row.scope === 'view' && row.view ? SHARE_VIEWS[row.view as ShareView].path : sharePath(row),
        expiresAt: row.expiresAt,
      };
    },
  );

  // ============================================================================ kiosk & family
  const kTags = ['Status pages'];

  r.get('/kiosk/status', { schema: { tags: kTags, querystring: siteQuery } }, async (req) =>
    kioskFor(db, app.agents, app.ops, req.share?.siteId ?? req.query.siteId),
  );

  r.get('/settings/status-page', { config: { role: 'owner' }, schema: { tags: kTags } }, async () =>
    statusPageSettings(db),
  );

  r.put(
    '/settings/status-page',
    { config: { role: 'owner' }, schema: { tags: kTags, body: toPatch(zStatusPageSettings) } },
    async (req) => {
      const next = zStatusPageSettings.parse({ ...statusPageSettings(db), ...req.body });
      if (next.familySiteId) checkSite(next.familySiteId);
      putSetting(db, 'global', 'status-page', next);
      return next;
    },
  );

  /**
   * The family status page's data. Public on purpose (a LAN URL anyone in the house can open), and
   * so off by default; it reveals only plain-language status and the visitor's own device name.
   */
  r.get('/public/status', { config: { role: 'public' }, schema: { tags: kTags } }, async (req) => {
    const cfg = statusPageSettings(db);
    if (!cfg.familyEnabled) throw notFound('status page');
    const siteId = cfg.familySiteId ?? db.select({ id: s.sites.id }).from(s.sites).get()?.id;
    if (!siteId) throw notFound('site');
    return {
      ...familyFor(db, app.agents, siteId, req.ip),
      contact: cfg.contact,
      reports: cfg.familyReports,
      refreshSec: cfg.refreshSec,
      at: new Date().toISOString(),
    };
  });

  // ---- App backups (§14): owner only; files hold the whole database ----
  const ownerOnly = { role: 'owner' as const };
  const backups = app.appBackups;
  r.get('/app-backups/settings', { config: ownerOnly, schema: { tags: ['App backup'] } }, async () => ({
    ...backups.settings(),
    effectiveDir: backups.dir(),
    passphraseSet: !!app.config.backupPassphrase,
  }));
  r.put(
    '/app-backups/settings',
    { config: ownerOnly, schema: { tags: ['App backup'], body: toPatch(zAppBackupSettings) } },
    async (req) => ({
      ...backups.putSettings(req.body),
      effectiveDir: backups.dir(),
      passphraseSet: !!app.config.backupPassphrase,
    }),
  );
  r.get('/app-backups', { config: ownerOnly, schema: { tags: ['App backup'] } }, async () => backups.list());
  r.post('/app-backups', { config: ownerOnly, schema: { tags: ['App backup'] } }, async (_req, reply) =>
    reply.code(201).send(await backups.run('manual')),
  );
  r.post(
    '/app-backups/:id/test',
    { config: ownerOnly, schema: { tags: ['App backup'], params: zIdParams } },
    async (req) => backups.test(req.params.id),
  );
  r.get(
    '/app-backups/:id/download',
    { config: ownerOnly, schema: { tags: ['App backup'], params: zIdParams } },
    async (req, reply) => {
      const b = backups.row(req.params.id);
      if (b.status !== 'ok' || !b.file || !fs.existsSync(b.file))
        throw notFound('backup file', req.params.id);
      return reply
        .header('content-type', b.file.endsWith('.enc') ? 'application/octet-stream' : 'application/zip')
        .header('content-disposition', `attachment; filename="${path.basename(b.file)}"`)
        .send(fs.createReadStream(b.file));
    },
  );
  r.delete(
    '/app-backups/:id',
    { config: ownerOnly, schema: { tags: ['App backup'], params: zIdParams } },
    async (req, reply) => {
      backups.remove(req.params.id);
      return reply.code(204).send();
    },
  );
}
