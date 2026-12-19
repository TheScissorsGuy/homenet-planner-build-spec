/**
 * Phase 17 credentials the app issues itself: API tokens (Bearer `hnp_…`) and read-only share
 * links. Only SHA-256 hashes of both are stored; the plain token is shown once, at creation.
 *
 * Also the app secret (DATA_DIR/app.secret, 32 random bytes, mode 0600) that webhook signing keys
 * are derived from, so no webhook secret is ever stored in the database.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  nowIso,
  SHARE_VIEWS,
  TOKEN_PREFIX,
  tokenRole,
  type ApiTokenCreate,
  type ApiTokenView,
  type Role,
  type ShareLinkCreate,
  type ShareLinkView,
  type ShareScope,
  type ShareView,
  type TokenScope,
  type User,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { mutate, type Actor } from './mutate.js';
import { toUser } from './auth.js';
import { notFound } from './errors.js';

const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const newToken = (prefix: string) => `${prefix}${crypto.randomBytes(32).toString('base64url')}`;

// =============================================================================== app secret

let secretCache: { dir: string; key: Buffer } | null = null;

/** The app's own random secret, created on first use. Never leaves the data folder. */
export function appSecret(dataDir: string): Buffer {
  if (secretCache?.dir === dataDir) return secretCache.key;
  const file = path.join(dataDir, 'app.secret');
  let key: Buffer;
  try {
    key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (key.length < 32) throw new Error('short');
  } catch {
    key = crypto.randomBytes(32);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, key.toString('base64'), { mode: 0o600 });
  }
  secretCache = { dir: dataDir, key };
  return key;
}

/** A webhook's signing key: HMAC(app secret, "webhook:<id>"), as hex. */
export function webhookKey(dataDir: string, webhookId: string): string {
  return crypto.createHmac('sha256', appSecret(dataDir)).update(`webhook:${webhookId}`).digest('hex');
}

/** `X-HomeNet-Signature: sha256=<hex>` over `<timestamp>.<body>`. */
export function signWebhook(key: string, ts: string, body: string): string {
  return `sha256=${crypto.createHmac('sha256', key).update(`${ts}.${body}`).digest('hex')}`;
}

// =============================================================================== API tokens

type TokenRow = typeof s.apiTokens.$inferSelect;

function tokenView(r: TokenRow, userName: string, now = nowIso()): ApiTokenView {
  return {
    id: r.id,
    name: r.name,
    scopes: r.scopes as TokenScope[],
    prefix: r.prefix,
    userId: r.userId,
    userName,
    lastUsedAt: r.lastUsedAt,
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
    expired: !!r.expiresAt && r.expiresAt <= now,
  };
}

export function listTokens(db: Db, userId: string | null): ApiTokenView[] {
  const rows = db
    .select({ t: s.apiTokens, u: s.users })
    .from(s.apiTokens)
    .innerJoin(s.users, eq(s.users.id, s.apiTokens.userId))
    .where(userId ? eq(s.apiTokens.userId, userId) : undefined)
    .orderBy(desc(s.apiTokens.createdAt))
    .all();
  return rows.map((x) => tokenView(x.t, x.u.displayName ?? x.u.username));
}

export function createToken(
  db: Db,
  actor: Actor,
  userId: string,
  input: ApiTokenCreate,
): { token: string; view: ApiTokenView } {
  const token = newToken(TOKEN_PREFIX);
  const expiresAt = input.expiresInDays
    ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
    : null;
  const row = mutate(db, { actor }, (m) =>
    m.create<TokenRow>('api_token', {
      userId,
      name: input.name,
      tokenHash: sha256(token),
      scopes: input.scopes,
      prefix: token.slice(0, TOKEN_PREFIX.length + 6),
      expiresAt,
    }),
  );
  const u = db.select().from(s.users).where(eq(s.users.id, userId)).get()!;
  return { token, view: tokenView(row, u.displayName ?? u.username) };
}

export function tokenRow(db: Db, id: string): TokenRow {
  const r = db.select().from(s.apiTokens).where(eq(s.apiTokens.id, id)).get();
  if (!r) throw notFound('API token');
  return r;
}

export interface TokenAuth {
  user: User;
  /** The role the token acts with (null = no API access, e.g. MCP only). */
  role: Role | null;
  scopes: TokenScope[];
  tokenId: string;
}

/** Resolve a Bearer token. Null if unknown, expired, or its user is disabled. */
export function authForApiToken(db: Db, raw: string): TokenAuth | null {
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const row = db
    .select({ t: s.apiTokens, u: s.users })
    .from(s.apiTokens)
    .innerJoin(s.users, eq(s.users.id, s.apiTokens.userId))
    .where(eq(s.apiTokens.tokenHash, sha256(raw)))
    .get();
  if (!row || row.u.disabled) return null;
  const now = nowIso();
  if (row.t.expiresAt && row.t.expiresAt <= now) return null;
  // At most one write a minute per token.
  if (!row.t.lastUsedAt || Date.parse(now) - Date.parse(row.t.lastUsedAt) > 60_000)
    db.update(s.apiTokens).set({ lastUsedAt: now }).where(eq(s.apiTokens.id, row.t.id)).run();
  const user = toUser(row.u);
  const scopes = row.t.scopes as TokenScope[];
  return { user, role: tokenRole(user.role, scopes), scopes, tokenId: row.t.id };
}

// =============================================================================== share links

type ShareRow = typeof s.shareLinks.$inferSelect;

export function shareView(r: ShareRow, now = nowIso()): ShareLinkView {
  return {
    id: r.id,
    siteId: r.siteId,
    name: r.name,
    scope: r.scope as ShareScope,
    view: (r.view as ShareView | null) ?? null,
    prefix: r.prefix,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
    lastUsedAt: r.lastUsedAt,
    uses: r.uses,
    createdAt: r.createdAt,
    createdBy: r.createdBy,
    active: !r.revokedAt && r.expiresAt > now,
  };
}

export function listShareLinks(db: Db, siteId: string): ShareLinkView[] {
  return db
    .select()
    .from(s.shareLinks)
    .where(eq(s.shareLinks.siteId, siteId))
    .orderBy(desc(s.shareLinks.createdAt))
    .all()
    .map((r) => shareView(r));
}

export function createShareLink(
  db: Db,
  actor: Actor,
  input: ShareLinkCreate,
): { token: string; view: ShareLinkView } {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, input.siteId)).get())
    throw notFound('Site');
  // Share tokens are shorter than API tokens: they go in a URL someone may type from a screen.
  const token = crypto.randomBytes(18).toString('base64url');
  const row = mutate(db, { actor }, (m) =>
    m.create<ShareRow>('share_link', {
      siteId: input.siteId,
      name: input.name,
      scope: input.scope,
      view: input.view,
      tokenHash: sha256(token),
      prefix: token.slice(0, 6),
      expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString(),
      createdBy: actor.name,
    }),
  );
  return { token, view: shareView(row) };
}

export function shareRow(db: Db, id: string): ShareRow {
  const r = db.select().from(s.shareLinks).where(eq(s.shareLinks.id, id)).get();
  if (!r) throw notFound('Share link');
  return r;
}

/** Resolve a share token (active links only) and count the visit (at most once a minute). */
export function shareForToken(db: Db, raw: string): ShareRow | null {
  if (!raw || raw.length > 64) return null;
  const now = nowIso();
  const r = db
    .select()
    .from(s.shareLinks)
    .where(and(eq(s.shareLinks.tokenHash, sha256(raw)), isNull(s.shareLinks.revokedAt)))
    .get();
  if (!r || r.expiresAt <= now) return null;
  if (!r.lastUsedAt || Date.parse(now) - Date.parse(r.lastUsedAt) > 60_000)
    db.update(s.shareLinks)
      .set({ lastUsedAt: now, uses: r.uses + 1 })
      .where(eq(s.shareLinks.id, r.id))
      .run();
  return r;
}

export function sharePath(r: Pick<ShareRow, 'scope' | 'view'>): string {
  if (r.scope === 'kiosk') return '/kiosk';
  if (r.scope === 'view' && r.view) return SHARE_VIEWS[r.view as ShareView]?.path ?? '/overview';
  return '/overview';
}
