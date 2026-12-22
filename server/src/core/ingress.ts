/**
 * Home Assistant ingress: the add-on's sidebar panel. Home Assistant's Supervisor proxies the
 * panel at `/api/hassio_ingress/<token>/…` to this server, adding `X-Ingress-Path` and, for the
 * signed-in HA user, `X-Remote-User-Id`, `-Name` and `-Display-Name`.
 *
 * Those headers are only believed from the proxy's own address (INGRESS_PROXY, which the add-on
 * sets to the Supervisor's 172.30.32.2), checked on the socket, never from X-Forwarded-For. A
 * request from anywhere else is an ordinary one, whatever headers it sends.
 */
import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import type { Role, User } from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { createUserRow, toUser } from './auth.js';
import { mutate } from './mutate.js';

const INGRESS_PATH = /^\/api\/hassio_ingress\/[A-Za-z0-9_-]+$/;
const HA_USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const bare = (ip: string | undefined) => (ip ?? '').replace(/^::ffff:/, '');

/** The ingress path a request was proxied under, or null if it didn't come through ingress. */
export function ingressPathOf(
  remoteAddress: string | undefined,
  header: string | string[] | undefined,
  proxy: string | null,
): string | null {
  if (!proxy || bare(remoteAddress) !== proxy) return null;
  const p = one(header)?.trim();
  return p && INGRESS_PATH.test(p) ? p : null;
}

export const ingressPath = (req: FastifyRequest, proxy: string | null) =>
  ingressPathOf(req.socket.remoteAddress, req.headers['x-ingress-path'], proxy);

/** The Home Assistant user an ingress request is for, from the Supervisor's headers. */
export function haIdentity(req: FastifyRequest): { id: string; name: string } | null {
  const id = one(req.headers['x-remote-user-id'])?.trim();
  if (!id || !HA_USER_ID.test(id)) return null;
  const name =
    one(req.headers['x-remote-user-display-name'])?.trim() ||
    one(req.headers['x-remote-user-name'])?.trim() ||
    'Home Assistant user';
  return { id, name: name.slice(0, 100) };
}

export const haUsername = (haId: string) => `ha:${haId}`;

/**
 * The HomeNet user linked to a Home Assistant user, created on their first visit with `role`. An
 * owner can change its role or disable it on the Users page like any other; disabled is refused.
 * It has a random password nobody knows, so it can only sign in through Home Assistant.
 */
export async function haUser(db: Db, who: { id: string; name: string }, role: Role): Promise<User | null> {
  const username = haUsername(who.id);
  const find = () => db.select().from(s.users).where(eq(s.users.username, username)).get();
  let row = find();
  if (!row) {
    const created = await createUserRow(db, {
      username,
      displayName: who.name,
      password: crypto.randomBytes(32).toString('base64url'),
      role,
    });
    try {
      mutate(db, { actor: { id: created.id, name: `${who.name} (Home Assistant)`, role } }, (m) =>
        m.create('user', created),
      );
    } catch {
      // A parallel first request created it; use that one.
    }
    row = find();
  } else if (row.displayName !== who.name && !row.disabled) {
    const id = row.id;
    mutate(db, { actor: { id, name: `${who.name} (Home Assistant)`, role: row.role as Role } }, (m) =>
      m.update('user', id, { displayName: who.name }),
    );
    row = find();
  }
  return row && !row.disabled ? toUser(row) : null;
}
