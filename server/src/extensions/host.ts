/**
 * What an extension can reach, checked against the permissions the user approved. Every call from
 * an extension's backend (and every call its UI makes through the app's bridge) lands here.
 *
 * Writes go through the real API routes (an in-process request with a token only the server
 * knows), so an extension's changes get the same validation, audit log entries and live updates as
 * the user's own; the audit log names the extension as the actor.
 */
import { and, asc, eq, inArray, like, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  EXTENSION_WRITABLE_ENTITIES,
  MAIN_BRANCH,
  allowedHostsOf,
  nowIso,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionPlanSnapshot,
  type SettingsValues,
  EXT_CREDENTIAL_ENV,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { mutate, type Actor } from '../core/mutate.js';
import { unguardedFetch } from '../core/net-guard.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import { AppError, forbidden, notFound } from '../core/errors.js';

export interface InjectResult {
  statusCode: number;
  body: string;
}
export type Inject = (req: {
  method: 'POST' | 'PATCH';
  url: string;
  payload: unknown;
  headers: Record<string, string>;
}) => Promise<InjectResult>;

/** The running extension a call comes from. */
export interface HostCaller {
  id: string;
  name: string;
  manifest: ExtensionManifest;
  granted: ReadonlySet<ExtensionPermission>;
  settings: SettingsValues;
  /** Authenticates its in-process API requests. */
  token: string;
}

const STORAGE_MAX_KEYS = 1000;
const STORAGE_MAX_VALUE = 256 * 1024;
const FETCH_MAX_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

const PATHS: Record<(typeof EXTENSION_WRITABLE_ENTITIES)[number], string> = {
  device: '/api/v1/devices',
  service: '/api/v1/services',
  journal_entry: '/api/v1/journal',
  wiki_page: '/api/v1/wiki',
};

const zEntity = z.enum(EXTENSION_WRITABLE_ENTITIES);
const zId = z.string().min(1).max(64);
const zKey = z.string().min(1).max(100);
const zAlert = z.object({
  siteId: zId,
  key: zKey,
  severity: z.enum(['info', 'warning', 'critical']).default('warning'),
  message: z.string().trim().min(1).max(500),
});
const zFetch = z.object({
  url: z.string().url(),
  init: z
    .object({
      method: z.enum(['GET', 'HEAD', 'POST']).default('GET'),
      headers: z.record(z.string(), z.string()).optional(),
      body: z
        .string()
        .max(64 * 1024)
        .optional(),
      /** The id of one of the manifest's credentials: the server adds it to the request. */
      credential: z.string().max(40).optional(),
    })
    .default({ method: 'GET' }),
});

export const storageScope = (extId: string) => `ext:${extId}`;
export const alertSource = (extId: string) => `ext:${extId}`;

/** One site's plan as an extension sees it: plain rows, device credential references left out. */
export function toExtSnapshot(db: Db, snap: SiteSnapshot, branch: string): ExtensionPlanSnapshot {
  const site = db.select().from(s.sites).where(eq(s.sites.id, snap.siteId)).get();
  if (!site) throw notFound('site', snap.siteId);
  return {
    site,
    branch: branch === MAIN_BRANCH ? null : branch,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    devices: snap.devices.map(({ credentialRef, ...d }) => d),
    interfaces: snap.interfaces,
    links: snap.links,
    vlans: snap.vlans,
    subnets: snap.subnets,
    dhcpRanges: snap.ranges,
    ips: snap.ips,
    services: snap.services,
    rooms: snap.rooms,
    floors: snap.floors,
    racks: snap.racks,
    outlets: snap.outlets,
    policies: snap.policies,
  } as unknown as ExtensionPlanSnapshot;
}

export function planSnapshot(db: Db, siteId: string, branch = MAIN_BRANCH): ExtensionPlanSnapshot {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  return toExtSnapshot(db, loadSnapshot(db, siteId), branch);
}

export function catalogList(db: Db, query: unknown) {
  const q = z
    .object({
      q: z.string().max(100).optional(),
      category: z.string().max(40).optional(),
      limit: z.number().int().min(1).max(500).default(200),
    })
    .nullable()
    .parse(query ?? null) ?? { limit: 200 };
  const items = db
    .select({
      id: s.catalogItems.id,
      category: s.catalogItems.category,
      vendor: s.catalogItems.vendor,
      model: s.catalogItems.model,
      name: s.catalogItems.name,
      specs: s.catalogItems.specs,
    })
    .from(s.catalogItems)
    .where(
      and(
        q.category ? eq(s.catalogItems.category, q.category) : undefined,
        q.q
          ? or(
              like(s.catalogItems.name, `%${q.q}%`),
              like(s.catalogItems.model, `%${q.q}%`),
              like(s.catalogItems.vendor, `%${q.q}%`),
            )
          : undefined,
      ),
    )
    .orderBy(asc(s.catalogItems.name))
    .limit(q.limit)
    .all();
  const prices = items.length
    ? db
        .select()
        .from(s.catalogPrices)
        .where(
          inArray(
            s.catalogPrices.itemId,
            items.map((i) => i.id),
          ),
        )
        .orderBy(asc(s.catalogPrices.observedAt))
        .all()
    : [];
  return items.map((i) => ({ ...i, prices: prices.filter((p) => p.itemId === i.id) }));
}

/**
 * A credential the manifest declares: its environment variable is named in a setting and must
 * start HOMENET_EXT_, so an extension can't ask for SESSION_SECRET or another server secret.
 */
function credentialFor(c: HostCaller, id: string): { header: string; value: string; raw: string } {
  const def = c.manifest.credentials.find((x) => x.id === id);
  if (!def) throw forbidden(`${c.name} declares no credential "${id}"`);
  const name = String(c.settings[def.envSetting] ?? '').trim();
  if (!EXT_CREDENTIAL_ENV.test(name))
    throw new AppError(
      400,
      'credential_missing',
      `${def.label}: name its environment variable (starting HOMENET_EXT_) in ${c.name}'s settings`,
    );
  const value = (process.env[name] ?? '').trim();
  if (!value)
    throw new AppError(
      400,
      'credential_missing',
      `${def.label}: set ${name} in the server's environment (docker-compose.yml or .env), then restart it`,
    );
  return { header: def.header, value: def.prefix + value, raw: value };
}

function need(c: HostCaller, p: ExtensionPermission): void {
  if (!c.granted.has(p)) throw forbidden(`${c.name} was not given the "${p}" permission`);
}

export class ExtensionHost {
  constructor(
    private readonly db: Db,
    private readonly inject: Inject,
  ) {}

  /** A call from an extension's backend process. */
  async call(c: HostCaller, method: string, args: unknown): Promise<unknown> {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (method) {
      case 'plan.sites':
        need(c, 'plan:read');
        return this.db
          .select({ id: s.sites.id, name: s.sites.name })
          .from(s.sites)
          .orderBy(asc(s.sites.name))
          .all();
      case 'plan.snapshot':
        need(c, 'plan:read');
        return planSnapshot(this.db, zId.parse(a.siteId));
      case 'plan.create': {
        need(c, 'plan:write');
        const entity = zEntity.parse(a.entity);
        return this.write(c, 'POST', PATHS[entity], a.data);
      }
      case 'plan.update': {
        need(c, 'plan:write');
        const entity = zEntity.parse(a.entity);
        return this.write(c, 'PATCH', `${PATHS[entity]}/${encodeURIComponent(zId.parse(a.id))}`, a.patch);
      }
      case 'catalog.list':
        need(c, 'catalog:read');
        return catalogList(this.db, a.query);
      case 'catalog.addPrice':
        need(c, 'catalog:write');
        return this.write(c, 'POST', '/api/v1/catalog/prices', a);
      case 'alerts.raise':
        need(c, 'alerts');
        return this.raise(c, zAlert.parse(a));
      case 'alerts.resolve':
        need(c, 'alerts');
        return this.resolve(c, zKey.parse(a.key));
      case 'storage.get':
        return this.storageGet(c.id, zKey.parse(a.key));
      case 'storage.set':
        return this.storageSet(c.id, zKey.parse(a.key), a.value);
      case 'storage.delete':
        this.db
          .delete(s.settings)
          .where(eq(s.settings.id, `${storageScope(c.id)}:${zKey.parse(a.key)}`))
          .run();
        return null;
      case 'storage.keys':
        return this.db
          .select({ key: s.settings.key })
          .from(s.settings)
          .where(eq(s.settings.scope, storageScope(c.id)))
          .all()
          .map((r) => r.key)
          .filter((k) => k !== '__settings');
      case 'net.fetch':
        need(c, 'network');
        return this.fetch(c, zFetch.parse(a));
      default:
        throw new Error(`Unknown host call "${method}"`);
    }
  }

  private async write(c: HostCaller, method: 'POST' | 'PATCH', url: string, body: unknown): Promise<unknown> {
    const res = await this.inject({
      method,
      url,
      payload: body ?? {},
      headers: { 'content-type': 'application/json', 'x-homenet-extension': c.token },
    });
    let data: unknown;
    try {
      data = JSON.parse(res.body);
    } catch {
      data = null;
    }
    if (res.statusCode >= 400) {
      const err = (data as { error?: { message?: string; details?: unknown } } | null)?.error;
      const detail = Array.isArray(err?.details)
        ? ` (${(err.details as Array<{ path?: string; message?: string }>).map((d) => `${d.path ?? ''} ${d.message ?? ''}`.trim()).join('; ')})`
        : '';
      throw new AppError(
        res.statusCode,
        'extension_write',
        `${err?.message ?? 'The change was refused'}${detail}`,
      );
    }
    return data;
  }

  private raise(c: HostCaller, a: z.infer<typeof zAlert>): { id: string } {
    if (!this.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, a.siteId)).get())
      throw notFound('site', a.siteId);
    const source = alertSource(c.id);
    const open = this.db
      .select()
      .from(s.alerts)
      .where(and(eq(s.alerts.source, source), eq(s.alerts.entityId, a.key), eq(s.alerts.status, 'open')))
      .get();
    const actor: Actor = { id: null, name: `Extension ${c.name}`, role: 'editor' };
    return mutate(this.db, { actor }, (m) => {
      if (open) {
        if (open.message !== a.message || open.severity !== a.severity)
          m.update('alert', open.id, { message: a.message, severity: a.severity });
        return { id: open.id };
      }
      const row = m.create<{ id: string }>('alert', {
        siteId: a.siteId,
        severity: a.severity,
        source,
        entityType: 'extension',
        entityId: a.key,
        message: a.message,
        status: 'open',
      });
      return { id: row.id };
    });
  }

  private resolve(c: HostCaller, key: string): { resolved: number } {
    const open = this.db
      .select({ id: s.alerts.id })
      .from(s.alerts)
      .where(
        and(eq(s.alerts.source, alertSource(c.id)), eq(s.alerts.entityId, key), eq(s.alerts.status, 'open')),
      )
      .all();
    if (!open.length) return { resolved: 0 };
    const actor: Actor = { id: null, name: `Extension ${c.name}`, role: 'editor' };
    mutate(this.db, { actor }, (m) => {
      for (const a of open) m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() });
    });
    return { resolved: open.length };
  }

  private storageGet(extId: string, key: string): unknown {
    const row = this.db
      .select({ value: s.settings.value })
      .from(s.settings)
      .where(eq(s.settings.id, `${storageScope(extId)}:${key}`))
      .get();
    return row ? row.value : null;
  }

  private storageSet(extId: string, key: string, value: unknown): null {
    const json = JSON.stringify(value ?? null);
    if (json.length > STORAGE_MAX_VALUE)
      throw new Error(`A stored value is at most ${STORAGE_MAX_VALUE / 1024} KB`);
    const scope = storageScope(extId);
    const id = `${scope}:${key}`;
    const exists = this.db.select({ id: s.settings.id }).from(s.settings).where(eq(s.settings.id, id)).get();
    if (!exists) {
      const n = this.db
        .select({ id: s.settings.id })
        .from(s.settings)
        .where(eq(s.settings.scope, scope))
        .all().length;
      if (n >= STORAGE_MAX_KEYS) throw new Error(`An extension stores at most ${STORAGE_MAX_KEYS} keys`);
    }
    const v = JSON.parse(json) as unknown;
    this.db
      .insert(s.settings)
      .values({ id, scope, key, value: v, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: s.settings.id, set: { value: v, updatedAt: nowIso() } })
      .run();
    return null;
  }

  /**
   * A web request to one of the hosts in the extension's network setting. Redirects are followed by
   * hand (at most 3) so each hop is checked; the body is cut at 1 MB; nothing else is sent (no
   * cookies, no credentials) except a credential the manifest declares, read from the server's
   * environment, sent only to the first host and blanked out of what comes back.
   */
  private async fetch(c: HostCaller, a: z.infer<typeof zFetch>) {
    const allowed = new Set(allowedHostsOf(c.manifest, c.settings));
    let url = new URL(a.url);
    const cred = a.init.credential ? credentialFor(c, a.init.credential) : null;
    const credHost = url.hostname.toLowerCase();
    const redact = (t: string) => (cred ? t.split(cred.raw).join('***') : t);
    for (let hop = 0; ; hop++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new Error('Only http and https addresses');
      if (!allowed.has(url.hostname.toLowerCase()))
        throw forbidden(`${url.hostname} isn't one of the hosts in ${c.name}'s settings`);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
      try {
        const headers = Object.fromEntries(
          Object.entries(a.init.headers ?? {}).filter(([k]) => !/^(cookie|authorization|host)$/i.test(k)),
        );
        if (cred && url.hostname.toLowerCase() === credHost) headers[cred.header] = cred.value;
        const res = await unguardedFetch(url, {
          method: a.init.method,
          headers: { 'user-agent': 'HomeNetPlanner-extension', ...headers },
          body: a.init.method === 'POST' ? a.init.body : undefined,
          redirect: 'manual',
          signal: ctl.signal,
        });
        const loc = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && loc) {
          if (hop >= 3) throw new Error('Too many redirects');
          url = new URL(loc, url);
          continue;
        }
        const reader = res.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        let truncated = false;
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > FETCH_MAX_BYTES) {
            truncated = true;
            chunks.push(value.subarray(0, value.length - (size - FETCH_MAX_BYTES)));
            await reader.cancel();
            break;
          }
          chunks.push(value);
        }
        return {
          url: url.href,
          status: res.status,
          ok: res.ok,
          headers: Object.fromEntries([...res.headers.entries()].map(([k, v]) => [k, redact(v)])),
          text: redact(Buffer.concat(chunks).toString('utf8')),
          truncated,
        };
      } catch (e) {
        if ((e as Error).name === 'AbortError')
          throw new Error(`${url.hostname} took longer than ${FETCH_TIMEOUT_MS / 1000}s`, { cause: e });
        throw e;
      } finally {
        clearTimeout(timer);
      }
    }
  }
}
