/**
 * The monitor loop: every 30 s it expires stale jobs, queues scheduled speed tests and turns agent
 * reports into live alerts (offline, CPU, memory, disk, temperature, UPS, stale backups, WAN down /
 * lossy / slow). Hourly it rolls raw metrics up into hourly buckets and prunes by retention.
 * It also delivers every alert the app raises (lint, MAC allowlist, live) to the opt-in channels.
 *
 * Live alerts follow the condition: raised when it starts, resolved when it clears, raised again if
 * it comes back. One that someone resolved by hand stays quiet until the condition clears once.
 */
import { and, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import {
  evaluateAgentAlerts,
  evaluateWanAlerts,
  nowIso,
  type LiveAlert,
  type WanSample,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { mutate, type Actor } from '../core/mutate.js';
import { bus } from '../core/bus.js';
import { agentConfigOf, monitoringSettings, type AgentService } from './service.js';
import { deliver, notifySettings, type Notice } from './notify.js';
import type { OpsService } from './ops.js';

export const MONITOR_SOURCES = ['agent', 'wan'] as const;
const MONITOR_ACTOR: Actor = { id: null, name: 'Monitor', role: 'owner' };
const HOUR = 3_600_000;

type AlertRow = typeof s.alerts.$inferSelect;

export class MonitorEngine {
  private timer: NodeJS.Timeout | null = null;
  private lastRetention = 0;
  /** Condition keys active at the previous evaluation (to keep hand-resolved ones quiet). */
  private prevActive = new Set<string>();
  private offBus: (() => void) | null = null;
  private readonly notified = new Map<string, string>();
  private running: Promise<void> | null = null;
  /** Phase 15: config pull schedules, playbook runs, maintenance-window muting. */
  private ops: OpsService | null = null;

  constructor(
    private readonly db: Db,
    private readonly agents: AgentService,
    private readonly log: (m: string) => void = () => {},
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  attachOps(ops: OpsService) {
    this.ops = ops;
  }

  start(intervalMs = 30_000) {
    this.offBus = bus.onEntities((events) => {
      const ids = events
        .filter((e) => e.type === 'entity' && e.entityType === 'alert')
        .map((e) => (e as { entityId: string }).entityId);
      if (ids.length)
        void this.notify([...new Set(ids)]).catch((e: Error) => this.log(`[notify] ${e.message}`));
    });
    if (intervalMs > 0) {
      this.timer = setInterval(
        () => void this.tick().catch((e: Error) => this.log(`[monitor] ${e.message}`)),
        intervalMs,
      );
      this.timer.unref();
    }
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.offBus?.();
  }

  /** One pass. Public for tests. */
  async tick(now = Date.now()): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      this.agents.housekeeping(now);
      this.ops?.tick(now);
      this.evaluate(now);
      if (now - this.lastRetention >= HOUR) {
        this.retention(now);
        this.lastRetention = now;
      }
    })().finally(() => (this.running = null));
    return this.running;
  }

  // ---------------------------------------------------------------- live alerts

  evaluate(now = Date.now()): { raised: number; resolved: number; muted: number } {
    const settings = monitoringSettings(this.db);
    const t = settings.thresholds;
    const want = new Map<string, LiveAlert & { siteId: string; source: string }>();
    const agents = this.db.select().from(s.agents).where(eq(s.agents.revoked, false)).all();
    for (const a of agents) {
      const cfg = agentConfigOf(a);
      const since = new Date(now - (t.cpuSustainMin * 60 + cfg.reportSec * 2) * 1000).toISOString();
      const cpuSamples = this.db
        .select({ ts: s.metrics.ts, value: s.metrics.value })
        .from(s.metrics)
        .where(and(eq(s.metrics.agentId, a.id), eq(s.metrics.metric, 'cpu_pct'), gte(s.metrics.ts, since)))
        .orderBy(s.metrics.ts)
        .all();
      const report = this.agents.state(a.id)?.report ?? null;
      for (const x of evaluateAgentAlerts(
        {
          agentId: a.id,
          name: a.name,
          deviceId: a.deviceId,
          reportSec: cfg.reportSec,
          lastSeen: a.lastSeen,
          revoked: a.revoked,
          report,
          cpuSamples,
          backupWatches: cfg.backups,
        },
        t,
        now,
      ))
        want.set(x.key, { ...x, siteId: a.siteId, source: 'agent' });
    }
    // WAN, per site with a probing agent: the last few minutes, merged across agents.
    const sites = new Map(
      this.db
        .select({ id: s.sites.id, name: s.sites.name })
        .from(s.sites)
        .all()
        .map((x) => [x.id, x.name]),
    );
    const probingSites = new Set(agents.filter((a) => agentConfigOf(a).wanProbe).map((a) => a.siteId));
    for (const siteId of probingSites) {
      const rows = this.db
        .select({ ts: s.wanSamples.ts, loss: s.wanSamples.loss, rttMs: s.wanSamples.rttMs })
        .from(s.wanSamples)
        .where(
          and(
            eq(s.wanSamples.siteId, siteId),
            gte(s.wanSamples.ts, new Date(now - 10 * 60_000).toISOString()),
          ),
        )
        .all();
      const byMin = new Map<string, WanSample>();
      for (const r of rows) {
        const k = r.ts.slice(0, 16);
        const cur = byMin.get(k);
        if (!cur || r.loss < cur.loss) byMin.set(k, { ts: r.ts, loss: r.loss, rttMs: r.rttMs });
      }
      for (const x of evaluateWanAlerts([...byMin.values()], t, sites.get(siteId) ?? 'Site'))
        want.set(`${siteId}:${x.key}`, {
          ...x,
          key: `${siteId}:${x.key}`,
          agentId: '',
          deviceId: null,
          siteId,
          source: 'wan',
        });
    }

    // Maintenance windows: a muted condition isn't raised (and an open alert for it is left alone);
    // it doesn't count as active either, so it alerts once the window ends if it's still there.
    const muted = new Set<string>();
    if (this.ops) {
      const isMuted = this.ops.muter(now);
      for (const [k, w] of want)
        if (isMuted(w.siteId, w.deviceId)) {
          muted.add(k);
          want.delete(k);
        }
    }
    const open = this.db
      .select()
      .from(s.alerts)
      .where(and(inArray(s.alerts.source, [...MONITOR_SOURCES]), ne(s.alerts.status, 'resolved')))
      .all();
    const openByKey = new Map(open.map((a) => [a.entityId ?? '', a]));
    const toCreate = [...want.values()].filter((w) => !openByKey.has(w.key) && !this.prevActive.has(w.key));
    const toResolve = open.filter((a) => !want.has(a.entityId ?? '') && !muted.has(a.entityId ?? ''));
    // A condition that was already active when its alert got resolved by hand stays quiet.
    this.prevActive = new Set(want.keys());
    if (toCreate.length || toResolve.length)
      mutate(this.db, { actor: MONITOR_ACTOR }, (m) => {
        for (const w of toCreate)
          m.create('alert', {
            siteId: w.siteId,
            severity: w.severity,
            source: w.source,
            entityType: 'monitor',
            entityId: w.key,
            message: w.message,
            status: 'open',
          });
        for (const a of toResolve) m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() });
      });
    return { raised: toCreate.length, resolved: toResolve.length, muted: muted.size };
  }

  // ---------------------------------------------------------------- retention

  /** Roll complete hours into metric_rollups, then drop raw samples and rollups past retention. */
  retention(now = Date.now()) {
    const settings = monitoringSettings(this.db);
    const hourStart = new Date(Math.floor(now / HOUR) * HOUR).toISOString();
    const last = this.db.get<{ h: string | null }>(sql`SELECT MAX(hour) AS h FROM metric_rollups`)?.h;
    // Re-roll the last rolled hour too (late samples), then everything after it up to this hour.
    const from = last ?? '0000';
    this.db.run(sql`
      INSERT INTO metric_rollups (agent_id, device_id, metric, hour, avg, min, max, count)
      SELECT agent_id, MAX(device_id), metric, substr(ts, 1, 13) || ':00:00.000Z' AS h,
             AVG(value), MIN(value), MAX(value), COUNT(*)
      FROM metrics
      WHERE agent_id IS NOT NULL AND ts >= ${from} AND ts < ${hourStart}
      GROUP BY agent_id, metric, h
      ON CONFLICT (agent_id, metric, hour) DO UPDATE SET
        avg = excluded.avg, min = excluded.min, max = excluded.max, count = excluded.count,
        device_id = excluded.device_id`);
    const rawCutoff = new Date(now - settings.retentionDays * 86_400_000).toISOString();
    const rollCutoff = new Date(now - settings.rollupDays * 86_400_000).toISOString();
    const raw = this.db.delete(s.metrics).where(lt(s.metrics.ts, rawCutoff)).run().changes;
    const rolled = this.db.delete(s.metricRollups).where(lt(s.metricRollups.hour, rollCutoff)).run().changes;
    const wan = this.db.delete(s.wanSamples).where(lt(s.wanSamples.ts, rollCutoff)).run().changes;
    const jobs = this.db.delete(s.agentJobs).where(lt(s.agentJobs.createdAt, rollCutoff)).run().changes;
    this.db
      .delete(s.agentPairings)
      .where(lt(s.agentPairings.expiresAt, new Date(now - 86_400_000).toISOString()))
      .run();
    return { raw, rolled, wan, jobs };
  }

  // ---------------------------------------------------------------- notifications

  private async notify(ids: string[]) {
    const cfg = notifySettings(this.db);
    if (!cfg.ntfy.enabled && !cfg.gotify.enabled && !cfg.webhook.enabled && !cfg.smtp.enabled) return;
    const rows = this.db.select().from(s.alerts).where(inArray(s.alerts.id, ids)).all();
    // Site-wide maintenance windows that mute alerts also hold back notifications.
    const isMuted = this.ops?.muter() ?? (() => false);
    for (const a of rows) {
      if (a.status !== 'resolved' && isMuted(a.siteId, null)) continue;
      const state = a.status === 'resolved' ? 'resolved' : a.status === 'open' ? 'raised' : null;
      if (!state || this.notified.get(a.id) === state) continue;
      this.notified.set(a.id, state);
      if (this.notified.size > 5000) this.notified.delete(this.notified.keys().next().value!);
      const errors = await deliver(cfg, this.notice(a, state), this.env);
      for (const [ch, msg] of Object.entries(errors)) this.log(`[notify] ${ch}: ${msg}`);
    }
  }

  notice(a: AlertRow, state: Notice['state']): Notice {
    const site = a.siteId
      ? this.db.select({ name: s.sites.name }).from(s.sites).where(eq(s.sites.id, a.siteId)).get()
      : undefined;
    return {
      title: a.message.length > 80 ? `${a.message.slice(0, 77)}…` : a.message,
      message: a.message,
      severity: (['info', 'warning', 'error'].includes(a.severity)
        ? a.severity
        : 'warning') as Notice['severity'],
      state,
      source: a.source,
      siteName: site?.name ?? null,
      url: null,
      at: a.updatedAt,
    };
  }
}
