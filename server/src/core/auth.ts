/**
 * Local auth: argon2id password hashes, opaque random session tokens in an httpOnly cookie.
 * Only the SHA-256 of a token is stored, so a stolen DB can't be used to hijack sessions.
 */
import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt, lt } from 'drizzle-orm';
import { nowIso, uuidv7, type Role, type User } from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { countRows } from '../db/count.js';

export const SESSION_COOKIE = 'hn_session';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (h: string, pw: string) => verify(h, pw).catch(() => false);

const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export function createSession(db: Db, userId: string): { token: string; expiresAt: Date } {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  db.insert(s.sessions)
    .values({ id: sha256(token), userId, expiresAt: expiresAt.toISOString(), createdAt: nowIso() })
    .run();
  // Opportunistic cleanup of expired sessions.
  db.delete(s.sessions).where(lt(s.sessions.expiresAt, nowIso())).run();
  return { token, expiresAt };
}

export function destroySession(db: Db, token: string): void {
  db.delete(s.sessions)
    .where(eq(s.sessions.id, sha256(token)))
    .run();
}

export function toUser(row: typeof s.users.$inferSelect): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role as Role,
    disabled: row.disabled,
    createdAt: row.createdAt,
  };
}

export function userForToken(db: Db, token: string | undefined): User | null {
  if (!token) return null;
  const row = db
    .select({ user: s.users })
    .from(s.sessions)
    .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
    .where(and(eq(s.sessions.id, sha256(token)), gt(s.sessions.expiresAt, nowIso())))
    .get();
  if (!row || row.user.disabled) return null;
  return toUser(row.user);
}

export function userCount(db: Db): number {
  return countRows(db, s.users);
}

export async function createUserRow(
  db: Db,
  input: { username: string; displayName?: string | null; password: string; role: Role },
) {
  const now = nowIso();
  const row = {
    id: uuidv7(),
    username: input.username,
    displayName: input.displayName ?? null,
    passwordHash: await hashPassword(input.password),
    role: input.role,
    disabled: false,
    createdAt: now,
    updatedAt: now,
  };
  return row;
}

/** Simple in-memory login throttle: 10 failures per IP per 15 minutes. */
const failures = new Map<string, { count: number; until: number }>();
export function loginThrottled(ip: string): boolean {
  const f = failures.get(ip);
  return !!f && f.until > Date.now() && f.count >= 10;
}
export function recordLoginFailure(ip: string): void {
  const f = failures.get(ip);
  if (!f || f.until < Date.now()) failures.set(ip, { count: 1, until: Date.now() + 15 * 60_000 });
  else f.count++;
}
export function clearLoginFailures(ip: string): void {
  failures.delete(ip);
}
