/**
 * Outbound webhooks (§13.5, Phase 17).
 *
 * Committed changes on main come off the bus; each is matched to an event (device created, alert
 * raised, project status changed…) using its audit row, so the payload carries the row as it is
 * now and, on deletes, as it was. Lint results come from the lint engine, backups from the backup
 * service. Every matching webhook gets a delivery row; a timer sends pending ones and retries
 * failures (WEBHOOK_RETRY_MS) before giving up.
 *
 * Requests are signed: `X-HomeNet-Signature: sha256=HMAC(key, "<timestamp>.<body>")` with a key
 * derived from DATA_DIR/app.secret, so no webhook secret sits in the database. Destinations must be
 * LAN hosts (or hosts in ALLOW_OUTBOUND_HOSTS), like every other outbound call.
 */
import { and, asc, desc, eq, inArray, lte, notInArray } from 'drizzle-orm';
import {
  lintChanged,
  nowIso,
  uuidv7,
  WEBHOOK_RETRY_MS,
  webhookEventFor,
  webhookWants,
  type LintReport,
  type LiveEvent,
  type WebhookDeliveryView,
  type WebhookEvent,
  type WebhookView,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { bus } from './bus.js';
import { signWebhook, webhookKey } from './access-tokens.js';
import { entityDef } from './entities.js';
import { isAllowedHost } from './net-guard.js';

type HookRow = typeof s.webhooks.$inferSelect;
type DeliveryRow = typeof s.webhookDeliveries.$inferSelect;

const KEEP_PER_HOOK = 200;
const MAX_ATTEMPTS = WEBHOOK_RETRY_MS.length + 1;

export function webhookView(r: HookRow): WebhookView {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    events: r.events as WebhookView['events'],
    siteId: r.siteId,
    enabled: r.enabled,
    lastStatus: (r.lastStatus as WebhookView['lastStatus']) ?? null,
    lastAt: r.lastAt,
    lastError: r.lastError,
    createdAt: r.createdAt,
  };
}

export function deliveryView(r: DeliveryRow): WebhookDeliveryView {
  return {
    id: r.id,
    webhookId: r.webhookId,
    event: r.event,
    status: r.status as WebhookDeliveryView['status'],
    attempts: r.attempts,
    responseCode: r.responseCode,
    error: r.error,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Why a URL can't be a webhook destination, or null if it can. */
export function webhookUrlProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'Not a valid URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Use an http:// or https:// URL';
  if (u.username || u.password) return "Don't put a password in the URL";
  if (!isAllowedHost(u.hostname))
    return `${u.hostname} isn't on the LAN. Add it to ALLOW_OUTBOUND_HOSTS to send webhooks there.`;
  return null;
}

export class WebhookService {
  private timer: NodeJS.Timeout | null = null;
  private off: (() => void) | null = null;
  private lintCounts = new Map<string, { error: number; warning: number }>();
  private sending = false;

  constructor(
    private readonly db: Db,
    private readonly dataDir: string,
    private readonly log: (m: string) => void = () => {},
    private readonly fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a),
  ) {}

  /** Listen for changes and send on a timer (every `everyMs`). */
  start(everyMs = 5_000): void {
    this.off = bus.onEntities((events) => this.onEvents(events));
    this.timer = setInterval(() => void this.process(), everyMs);
    this.timer.unref();
  }

  close(): void {
    this.off?.();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // =========================================================================== events in

  private hooks(): HookRow[] {
    return this.db.select().from(s.webhooks).where(eq(s.webhooks.enabled, true)).all();
  }

  onEvents(events: LiveEvent[]): void {
    const hooks = this.hooks();
    if (!hooks.length) return;
    for (const e of events) {
      if (e.branch) continue; // main only
      if (e.type === 'lint') {
        // The engine also reports through onLint with the full report; the bus event has counts.
        continue;
      }
      const audit = this.db
        .select()
        .from(s.auditEvents)
        .where(
          and(
            eq(s.auditEvents.entityType, e.entityType),
            eq(s.auditEvents.entityId, e.entityId),
            eq(s.auditEvents.branchId, 'main'),
          ),
        )
        .orderBy(desc(s.auditEvents.id))
        .get();
      const event = webhookEventFor(e.entityType, e.op, audit?.before ?? null, audit?.after ?? null);
      if (!event) continue;
      const row = (audit?.after ?? audit?.before ?? {}) as Record<string, unknown>;
      let name = e.entityId;
      let url: string | null = null;
      try {
        const def = entityDef(e.entityType);
        name = def.label(row) || name;
        url = def.url?.(row) ?? null;
      } catch {
        /* unknown type: keep the id */
      }
      this.emit(
        event,
        e.siteId,
        {
          entity: { type: e.entityType, id: e.entityId, name, url },
          op: e.op,
          actor: audit?.actorName ?? null,
          data: row,
          changed: audit?.changedKeys ?? [],
        },
        hooks,
      );
    }
  }

  /** Lint finished for a site: announce only when errors or warnings moved. */
  onLint(r: LintReport): void {
    const next = { error: r.counts.error, warning: r.counts.warning };
    const prev = this.lintCounts.get(r.siteId);
    this.lintCounts.set(r.siteId, next);
    // The first report after start only sets the baseline.
    if (!prev || !lintChanged(prev, next)) return;
    this.emit('lint.changed', r.siteId, { counts: r.counts, before: prev });
  }

  /** Queue one event for every webhook that wants it. Returns the number queued. */
  emit(
    event: WebhookEvent,
    siteId: string | null,
    data: Record<string, unknown>,
    hooks: HookRow[] = this.hooks(),
  ): number {
    const at = nowIso();
    let n = 0;
    for (const h of hooks) {
      if (!webhookWants(h, event, siteId)) continue;
      const id = uuidv7();
      this.db
        .insert(s.webhookDeliveries)
        .values({
          id,
          webhookId: h.id,
          event,
          payload: { id, event, siteId, at, ...data },
          status: 'pending',
          attempts: 0,
          nextAttemptAt: at,
          createdAt: at,
          updatedAt: at,
        })
        .run();
      n++;
    }
    if (n) setImmediate(() => void this.process());
    return n;
  }

  // =========================================================================== sending

  /** Send every pending delivery that's due. Safe to call often; one pass runs at a time. */
  async process(now = Date.now()): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      const due = this.db
        .select()
        .from(s.webhookDeliveries)
        .where(
          and(
            eq(s.webhookDeliveries.status, 'pending'),
            lte(s.webhookDeliveries.nextAttemptAt, new Date(now).toISOString()),
          ),
        )
        .orderBy(asc(s.webhookDeliveries.createdAt))
        .limit(50)
        .all();
      for (const d of due) await this.attempt(d);
    } catch (e) {
      this.log(`[webhooks] ${(e as Error).message}`);
    } finally {
      this.sending = false;
    }
  }

  private async send(
    hook: HookRow,
    deliveryId: string,
    event: string,
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; code: number | null; error: string | null }> {
    const problem = webhookUrlProblem(hook.url);
    if (problem) return { ok: false, code: null, error: problem };
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    try {
      const res = await this.fetchImpl(hook.url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'HomeNet-Planner-Webhook/1',
          'x-homenet-event': event,
          'x-homenet-delivery': deliveryId,
          'x-homenet-timestamp': ts,
          'x-homenet-signature': signWebhook(webhookKey(this.dataDir, hook.id), ts, body),
        },
        body,
      });
      // Drain so the socket is freed; the body itself isn't used.
      await res.arrayBuffer().catch(() => undefined);
      return res.ok
        ? { ok: true, code: res.status, error: null }
        : { ok: false, code: res.status, error: `Answered ${res.status} ${res.statusText}`.trim() };
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      return { ok: false, code: null, error: err.cause?.message ?? err.cause?.code ?? err.message };
    }
  }

  private async attempt(d: DeliveryRow): Promise<void> {
    const hook = this.db.select().from(s.webhooks).where(eq(s.webhooks.id, d.webhookId)).get();
    if (!hook) return;
    const r = await this.send(hook, d.id, d.event, d.payload);
    const attempts = d.attempts + 1;
    const at = nowIso();
    const retry = !r.ok && attempts < MAX_ATTEMPTS;
    this.db
      .update(s.webhookDeliveries)
      .set({
        attempts,
        status: r.ok ? 'ok' : retry ? 'pending' : 'failed',
        nextAttemptAt: retry ? new Date(Date.now() + WEBHOOK_RETRY_MS[attempts - 1]!).toISOString() : null,
        responseCode: r.code,
        error: r.error,
        updatedAt: at,
      })
      .where(eq(s.webhookDeliveries.id, d.id))
      .run();
    // The hook's last status reflects final outcomes, not a pending retry.
    if (r.ok || !retry)
      this.db
        .update(s.webhooks)
        .set({ lastStatus: r.ok ? 'ok' : 'failed', lastAt: at, lastError: r.error })
        .where(eq(s.webhooks.id, hook.id))
        .run();
    if (!r.ok && !retry)
      this.log(`[webhooks] ${hook.name}: ${d.event} failed after ${attempts} tries: ${r.error}`);
    this.prune(hook.id);
  }

  private prune(webhookId: string): void {
    const keep = this.db
      .select({ id: s.webhookDeliveries.id })
      .from(s.webhookDeliveries)
      .where(eq(s.webhookDeliveries.webhookId, webhookId))
      .orderBy(desc(s.webhookDeliveries.createdAt))
      .limit(KEEP_PER_HOOK)
      .all()
      .map((x) => x.id);
    if (keep.length < KEEP_PER_HOOK) return;
    this.db
      .delete(s.webhookDeliveries)
      .where(and(eq(s.webhookDeliveries.webhookId, webhookId), notInArray(s.webhookDeliveries.id, keep)))
      .run();
  }

  /** Send a `ping` now (not queued, not retried) and report what happened. */
  async test(hookId: string): Promise<{ ok: boolean; code: number | null; error: string | null }> {
    const hook = this.db.select().from(s.webhooks).where(eq(s.webhooks.id, hookId)).get();
    if (!hook) return { ok: false, code: null, error: 'No such webhook' };
    const id = uuidv7();
    const r = await this.send(hook, id, 'ping', {
      id,
      event: 'ping',
      siteId: hook.siteId,
      at: nowIso(),
      message: 'Test delivery from HomeNet Planner',
    });
    this.db
      .update(s.webhooks)
      .set({ lastStatus: r.ok ? 'ok' : 'failed', lastAt: nowIso(), lastError: r.error })
      .where(eq(s.webhooks.id, hook.id))
      .run();
    return r;
  }

  deliveries(webhookId: string, limit = 50): WebhookDeliveryView[] {
    return this.db
      .select()
      .from(s.webhookDeliveries)
      .where(eq(s.webhookDeliveries.webhookId, webhookId))
      .orderBy(desc(s.webhookDeliveries.createdAt))
      .limit(limit)
      .all()
      .map(deliveryView);
  }

  /** Re-queue failed deliveries of one webhook. */
  retryFailed(webhookId: string): number {
    const ids = this.db
      .select({ id: s.webhookDeliveries.id })
      .from(s.webhookDeliveries)
      .where(and(eq(s.webhookDeliveries.webhookId, webhookId), eq(s.webhookDeliveries.status, 'failed')))
      .all()
      .map((x) => x.id);
    if (!ids.length) return 0;
    this.db
      .update(s.webhookDeliveries)
      .set({ status: 'pending', attempts: 0, nextAttemptAt: nowIso(), updatedAt: nowIso() })
      .where(inArray(s.webhookDeliveries.id, ids))
      .run();
    setImmediate(() => void this.process());
    return ids.length;
  }
}
