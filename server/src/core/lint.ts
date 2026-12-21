/**
 * Lint engine (§10.1). Rules live in serverRegistries.lintRules (built-ins and, later, extensions).
 *
 * "Runs on save": mutate() publishes entity events after commit; the engine marks that site dirty
 * and re-runs shortly after (debounced, so a bulk edit is one run), then publishes a `lint` live
 * event so open browsers refresh their counts. Reads use the cached report when it is current.
 *
 * Findings carry a stable key (rule + entity + detail) so the user can suppress one ("this is
 * intended") and the suppression survives re-runs. Suppressions are stored per site in settings.
 */
import { eq } from 'drizzle-orm';
import {
  MAIN_BRANCH,
  nowIso,
  type LintFinding,
  type LintRef,
  type LintReport,
  type LintSeverity,
  type LiveEvent,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { bus } from './bus.js';
import { currentBranch, currentContext, runWithDb } from './dbctx.js';
import { serverRegistries, type LintFindingInput } from './registry.js';
import { loadSnapshot } from './snapshot.js';

export interface Suppression {
  reason: string | null;
  by: string;
  at: string;
}

const SUPPRESSIONS_KEY = 'lint.suppressions';
const settingId = (siteId: string) => `${siteId}:${SUPPRESSIONS_KEY}`;

export function getSuppressions(db: Db, siteId: string): Record<string, Suppression> {
  const row = db
    .select()
    .from(s.settings)
    .where(eq(s.settings.id, settingId(siteId)))
    .get();
  return (row?.value as Record<string, Suppression> | undefined) ?? {};
}

export function setSuppressions(db: Db, siteId: string, value: Record<string, Suppression>): void {
  db.insert(s.settings)
    .values({ id: settingId(siteId), scope: siteId, key: SUPPRESSIONS_KEY, value, updatedAt: nowIso() })
    .onConflictDoUpdate({ target: s.settings.id, set: { value, updatedAt: nowIso() } })
    .run();
}

/** Where a finding links to in the UI. */
export function refUrl(
  ref: LintRef | null | undefined,
  snap?: { ipsDevice?: (id: string) => string | null },
): string | null {
  if (!ref) return null;
  switch (ref.type) {
    case 'device':
      return `/inventory/devices/${ref.id}`;
    case 'interface':
      return null; // rules give the device as entity for port problems
    case 'subnet':
      return `/network/ip-plan?subnet=${ref.id}`;
    case 'ip_assignment': {
      const dev = snap?.ipsDevice?.(ref.id);
      return dev ? `/inventory/devices/${dev}?tab=ips` : '/network/ip-plan';
    }
    case 'vlan':
      return '/network/vlans';
    case 'firewall_policy':
      return '/network/vlans?tab=policy';
    case 'rack':
      return '/build/racks';
    case 'link':
      return '/inventory/cabling';
    case 'rack_item':
      return '/build/racks';
    case 'spare':
      return '/inventory/spares';
    case 'ssid':
      return '/network/wifi';
    case 'vpn_tunnel':
      return `/network/vpn?tunnel=${ref.id}`;
    case 'vpn_peer':
      return '/network/vpn';
    case 'exposure':
      return '/security/exposure';
    case 'certificate':
      return '/security/certificates';
    case 'service':
      return '/inventory/services';
    default:
      return null;
  }
}

const SEVERITY_ORDER: Record<LintSeverity, number> = { error: 0, warning: 1, info: 2 };

export function runLint(db: Db, siteId: string): LintReport {
  const started = performance.now();
  const snap = loadSnapshot(db, siteId);
  const suppressions = getSuppressions(db, siteId);
  const ipDevice = new Map(snap.ips.map((i) => [i.id, i.deviceId]));
  const findings: LintFinding[] = [];
  const seen = new Set<string>();
  const rules = serverRegistries.lintRules.list();
  for (const rule of rules) {
    let out: LintFindingInput[];
    try {
      out = rule.run({ db, siteId, snap });
    } catch (err) {
      out = [
        {
          severity: 'info',
          message: `Rule "${rule.title}" failed to run: ${(err as Error).message}`,
          keyParts: ['crash'],
        },
      ];
    }
    for (const f of out) {
      let key = [rule.id, f.entity?.id ?? '', ...(f.keyParts ?? [])].join(':');
      // Two findings of the same rule on the same entity without keyParts: keep both, distinctly.
      for (let n = 2; seen.has(key); n++) key = `${key}#${n}`;
      seen.add(key);
      findings.push({
        key,
        ruleId: rule.id,
        severity: f.severity,
        category: rule.category,
        message: f.message,
        entity: f.entity ?? null,
        related: f.related ?? [],
        fixHint: f.fixHint ?? null,
        url: refUrl(f.entity, { ipsDevice: (id) => ipDevice.get(id) ?? null }),
        suppressed: key in suppressions,
      });
    }
  }
  findings.sort(
    (a, b) =>
      Number(a.suppressed) - Number(b.suppressed) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.category.localeCompare(b.category) ||
      a.message.localeCompare(b.message),
  );
  const active = findings.filter((f) => !f.suppressed);
  return {
    siteId,
    ranAt: nowIso(),
    durationMs: Math.round((performance.now() - started) * 10) / 10,
    counts: {
      error: active.filter((f) => f.severity === 'error').length,
      warning: active.filter((f) => f.severity === 'warning').length,
      info: active.filter((f) => f.severity === 'info').length,
      suppressed: findings.length - active.length,
    },
    findings,
    rules: rules.map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      description: r.description,
      source: r.source ?? 'core',
    })),
  };
}

/**
 * Per-database cache plus the "on save" trigger. One engine per app instance; it ignores events
 * for sites that aren't in its database (tests run several apps in one process). Reports are kept
 * per plan branch: a branch's edits re-lint the branch, not main. Timeline (past) reports aren't
 * cached.
 */
export class LintEngine {
  private readonly cache = new Map<string, LintReport>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly unsubscribe: () => void;
  private readonly unsubscribeRules: () => void;
  private readonly listeners = new Set<(r: LintReport) => void>();

  constructor(
    private readonly db: Db,
    private readonly debounceMs = 250,
    /** The database of an open plan branch, or null when it isn't one of this app's. */
    private readonly branchDb: (branch: string) => Db | null = () => null,
  ) {
    this.unsubscribe = bus.onEntities((events) => this.onEvents(events));
    // An extension adding or removing a rule changes every report.
    this.unsubscribeRules = serverRegistries.lintRules.subscribe(() => this.cache.clear());
  }

  /** The report for a site on the current branch (main outside a request). */
  report(siteId: string): LintReport {
    const ctx = currentContext();
    const branch = ctx?.branch ?? MAIN_BRANCH;
    if (branch.startsWith('@')) return runLint(ctx!.db, siteId);
    const key = `${branch}|${siteId}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const fresh = runLint(branch === MAIN_BRANCH ? this.db : ctx!.db, siteId);
    this.cache.set(key, fresh);
    return fresh;
  }

  /** Drop the cached report (after a suppression change, for instance) and recompute now. */
  refresh(siteId: string): LintReport {
    this.cache.delete(`${currentBranch()}|${siteId}`);
    const r = this.report(siteId);
    this.publish(r, currentBranch());
    return r;
  }

  /** A global setting the rules read changed (power, Wi-Fi): every report is stale. */
  refreshAll(): void {
    this.cache.clear();
    runWithDb({ db: this.db, branch: MAIN_BRANCH, readOnly: false }, () => {
      for (const { id } of this.db.select({ id: s.sites.id }).from(s.sites).all()) this.refresh(id);
    });
  }

  /** Forget a branch's reports (merged or abandoned). */
  dropBranch(branch: string): void {
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${branch}|`)) this.cache.delete(k);
  }

  /** Run after every published main report (alerts follow lint findings). Returns an unsubscribe. */
  onReport(fn: (r: LintReport) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close(): void {
    this.listeners.clear();
    this.unsubscribe();
    this.unsubscribeRules();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private onEvents(events: LiveEvent[]): void {
    for (const e of events) {
      if (e.type !== 'entity' || !e.siteId) continue;
      const branch = e.branch ?? MAIN_BRANCH;
      const db = branch === MAIN_BRANCH ? this.db : this.branchDb(branch);
      if (!db || !this.hasSite(db, e.siteId)) continue;
      const siteId = e.siteId;
      const key = `${branch}|${siteId}`;
      this.cache.delete(key);
      clearTimeout(this.timers.get(key));
      this.timers.set(
        key,
        setTimeout(() => {
          this.timers.delete(key);
          try {
            runWithDb({ db, branch, readOnly: false }, () => this.publish(this.report(siteId), branch));
          } catch {
            // The database may be closing (shutdown, tests); the next read recomputes anyway.
          }
        }, this.debounceMs).unref(),
      );
    }
  }

  private hasSite(db: Db, siteId: string): boolean {
    try {
      return !!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get();
    } catch {
      return false;
    }
  }

  private publish(r: LintReport, branch: string): void {
    if (branch.startsWith('@')) return;
    const tag = branch === MAIN_BRANCH ? {} : { branch };
    bus.publish([{ type: 'lint', siteId: r.siteId, counts: r.counts, ...tag }]);
    if (branch !== MAIN_BRANCH) return;
    for (const fn of this.listeners) {
      try {
        fn(r);
      } catch {
        // A listener's failure (the database closing, say) mustn't stop the report.
      }
    }
  }
}
