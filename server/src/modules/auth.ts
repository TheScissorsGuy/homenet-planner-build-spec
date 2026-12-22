/** Login/logout/setup, the current user, and owner-only user management. */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  zIdParams,
  zLogin,
  zSetupOwner,
  zUserCreate,
  zUserUpdate,
  type MeResponse,
  type UserDirectoryEntry,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  clearLoginFailures,
  createSession,
  createUserRow,
  destroySession,
  hashPassword,
  loginThrottled,
  recordLoginFailure,
  toUser,
  userCount,
  verifyPassword,
} from '../core/auth.js';
import { ingressPath } from '../core/ingress.js';
import { AppError, conflict, unauthorized } from '../core/errors.js';
import { mutate } from '../core/mutate.js';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const setCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: app.config.cookieSecure,
      maxAge: SESSION_TTL_MS / 1000,
    });

  r.get(
    '/auth/me',
    { config: { role: 'public' }, schema: { tags: ['Auth'] } },
    async (req): Promise<MeResponse> => {
      const ingress = !!ingressPath(req, app.config.ingressProxy);
      return {
        user: req.user,
        authDisabled: app.config.authDisabled,
        needsSetup: !app.config.authDisabled && userCount(app.db) === 0,
        homeAssistant: ingress && !!req.user && req.user.username.startsWith('ha:'),
        publicUrl: app.config.publicUrl,
      };
    },
  );

  r.post(
    '/auth/setup',
    { config: { role: 'public' }, schema: { tags: ['Auth'], body: zSetupOwner } },
    async (req, reply) => {
      if (userCount(app.db) > 0) throw conflict('Setup has already been completed');
      // As a Home Assistant add-on, the first HA user to open the sidebar panel becomes the owner;
      // nobody on the LAN can claim the server through its own port first.
      if (app.config.ingressProxy && !ingressPath(req, app.config.ingressProxy))
        throw conflict(
          "Open HomeNet from Home Assistant's sidebar first; your Home Assistant user becomes its owner.",
        );
      const row = await createUserRow(app.db, { ...req.body, role: 'owner' });
      mutate(app.db, { actor: { id: row.id, name: row.username, role: 'owner' } }, (m) =>
        m.create('user', row),
      );
      setCookie(reply, createSession(app.db, row.id).token);
      return toUser(row);
    },
  );

  r.post(
    '/auth/login',
    { config: { role: 'public' }, schema: { tags: ['Auth'], body: zLogin } },
    async (req, reply) => {
      if (loginThrottled(req.ip))
        throw new AppError(429, 'too_many_attempts', 'Too many failed logins; try later');
      const row = app.db.select().from(s.users).where(eq(s.users.username, req.body.username)).get();
      // Always run a verify so response timing doesn't reveal whether the username exists.
      const ok = row
        ? await verifyPassword(row.passwordHash, req.body.password)
        : await verifyPassword(DUMMY_HASH, 'x');
      if (!row || !ok || row.disabled) {
        recordLoginFailure(req.ip);
        throw unauthorized('Invalid username or password');
      }
      clearLoginFailures(req.ip);
      setCookie(reply, createSession(app.db, row.id).token);
      return toUser(row);
    },
  );

  r.post('/auth/logout', { config: { role: 'public' }, schema: { tags: ['Auth'] } }, async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) destroySession(app.db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // Names only, for assignee pickers; any signed-in user may read it.
  r.get('/users/directory', { schema: { tags: ['Users'] } }, async (): Promise<UserDirectoryEntry[]> =>
    app.db
      .select({ id: s.users.id, username: s.users.username, displayName: s.users.displayName })
      .from(s.users)
      .where(eq(s.users.disabled, false))
      .orderBy(asc(s.users.username))
      .all()
      .map((u) => ({ id: u.id, name: u.displayName || u.username })),
  );

  // ---- users (owner only) ----
  r.get('/users', { config: { role: 'owner' }, schema: { tags: ['Users'] } }, async () =>
    app.db.select().from(s.users).orderBy(asc(s.users.username)).all().map(toUser),
  );

  r.post(
    '/users',
    { config: { role: 'owner' }, schema: { tags: ['Users'], body: zUserCreate } },
    async (req, reply) => {
      if (app.db.select().from(s.users).where(eq(s.users.username, req.body.username)).get()) {
        throw conflict(`Username "${req.body.username}" is taken`);
      }
      const row = await createUserRow(app.db, req.body);
      mutate(app.db, { actor: req.actor }, (m) => m.create('user', row));
      return reply.code(201).send(toUser(row));
    },
  );

  r.patch(
    '/users/:id',
    { config: { role: 'owner' }, schema: { tags: ['Users'], params: zIdParams, body: zUserUpdate } },
    async (req) => {
      const { password, ...rest } = req.body;
      const patch: Record<string, unknown> = { ...rest };
      if (password) patch.passwordHash = await hashPassword(password);
      const row = mutate(app.db, { actor: req.actor }, (m) => {
        const current = m.require<typeof s.users.$inferSelect>('user', req.params.id);
        const losesOwner =
          current.role === 'owner' && ((rest.role && rest.role !== 'owner') || rest.disabled);
        if (losesOwner) assertAnotherOwner(app, current.id);
        return m.update<typeof s.users.$inferSelect>('user', req.params.id, patch);
      });
      return toUser(row);
    },
  );

  r.delete(
    '/users/:id',
    { config: { role: 'owner' }, schema: { tags: ['Users'], params: zIdParams } },
    async (req, reply) => {
      mutate(app.db, { actor: req.actor }, (m) => {
        const current = m.require<typeof s.users.$inferSelect>('user', req.params.id);
        if (current.role === 'owner') assertAnotherOwner(app, current.id);
        m.delete('user', req.params.id);
      });
      return reply.code(204).send();
    },
  );
}

function assertAnotherOwner(app: FastifyInstance, excludingId: string): void {
  const owners = app.db
    .select({ id: s.users.id, disabled: s.users.disabled })
    .from(s.users)
    .where(eq(s.users.role, 'owner'))
    .all()
    .filter((u) => u.id !== excludingId && !u.disabled);
  if (!owners.length) throw conflict('There must always be at least one active owner');
}

// argon2id hash of a random string, used to equalise timing for unknown usernames.
const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$J4moa2MM0/6uf3HbY2Tf5Fux8JIBTwIhmhxGRbsY14A';
