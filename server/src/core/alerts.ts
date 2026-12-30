/**
 * Alerts: things that need someone's attention, shown under the bell. Two sources so far:
 *
 *  - Reminders from lint findings (certificates expiring, warranties ending, end of life,
 *    planned replacements, contract and subscription renewals, free trials ending). One alert per finding; it resolves itself when the finding goes away.
 *  - MAC allowlist mode: an alert per MAC seen on the network that isn't in the inventory and
 *    hasn't been approved; it resolves when the MAC becomes known, is approved or the mode is off.
 *
 * An alert someone resolved by hand isn't raised again for the same finding or MAC (the finding
 * key changes when its date does, so a renewed certificate that expires again alerts again).
 * Live alerts (agents, integrations) arrive in Phase 14.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { zSecuritySettings, type LintReport } from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { mutate, SYSTEM_ACTOR, type Mutator } from './mutate.js';
import { getSetting } from '../modules/misc.js';

/** Lint rules whose findings also raise an alert. */
export const ALERTING_RULES: ReadonlySet<string> = new Set([
  'security.cert-expiry',
  'lifecycle.warranty',
  'lifecycle.eol',
  'lifecycle.replace',
  'docs.contact-renewal',
  'docs.subscription-renewal',
]);

export const MAC_ALERT_SOURCE = 'mac-allowlist';

type AlertRow = typeof s.alerts.$inferSelect;
type Planned = { create: Array<Record<string, unknown>>; resolve: string[] };

const siteAlerts = (db: Db | Mutator['tx'], siteId: string): AlertRow[] =>
  db.select().from(s.alerts).where(eq(s.alerts.siteId, siteId)).all();

function planLintAlerts(alerts: AlertRow[], report: LintReport): Planned {
  const findings = report.findings.filter((f) => ALERTING_RULES.has(f.ruleId) && !f.suppressed);
  const lint = alerts.filter((a) => a.source.startsWith('lint:'));
  const seen = new Set(lint.map((a) => a.entityId));
  const live = new Set(findings.map((f) => f.key));
  return {
    create: findings
      .filter((f) => !seen.has(f.key))
      .map((f) => ({
        siteId: report.siteId,
        severity: f.severity,
        source: `lint:${f.ruleId}`,
        entityType: 'finding',
        entityId: f.key,
        message: f.message,
        status: 'open',
      })),
    resolve: lint.filter((a) => a.status !== 'resolved' && !live.has(a.entityId ?? '')).map((a) => a.id),
  };
}

/** Every MAC the site's inventory knows (device MAC lists and port MACs). */
export function knownMacs(
  db: Db | Mutator['tx'],
  siteId: string,
): Map<string, { deviceId: string; name: string }> {
  const devices = db
    .select({ id: s.devices.id, name: s.devices.name, macs: s.devices.macs })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, siteId), ne(s.devices.status, 'retired')))
    .all();
  const out = new Map<string, { deviceId: string; name: string }>();
  for (const d of devices) for (const m of d.macs) out.set(m.toLowerCase(), { deviceId: d.id, name: d.name });
  const ids = devices.map((d) => d.id);
  if (ids.length)
    for (const i of db
      .select({ deviceId: s.interfaces.deviceId, mac: s.interfaces.mac })
      .from(s.interfaces)
      .where(inArray(s.interfaces.deviceId, ids))
      .all())
      if (i.mac) {
        const d = devices.find((x) => x.id === i.deviceId)!;
        out.set(i.mac.toLowerCase(), { deviceId: d.id, name: d.name });
      }
  return out;
}

function planMacAlerts(db: Db | Mutator['tx'], alerts: AlertRow[], siteId: string): Planned {
  const on = zSecuritySettings.parse(getSetting(db as Db, 'global', 'security') ?? {}).macAllowlist;
  const known = knownMacs(db, siteId);
  const sightings = db.select().from(s.macSightings).where(eq(s.macSightings.siteId, siteId)).all();
  const pending = new Map(
    sightings.filter((x) => on && !x.approved && !known.has(x.mac)).map((x) => [x.id, x]),
  );
  const mac = alerts.filter((a) => a.source === MAC_ALERT_SOURCE);
  const seen = new Set(mac.map((a) => a.entityId));
  return {
    create: [...pending.values()]
      .filter((x) => !seen.has(x.id))
      .map((x) => ({
        siteId,
        severity: 'warning',
        source: MAC_ALERT_SOURCE,
        entityType: 'mac_sighting',
        entityId: x.id,
        message: `Unknown device on the network: ${x.mac}${x.ip ? ` (${x.ip})` : ''}${x.hostname ? ` "${x.hostname}"` : ''}`,
        status: 'open',
      })),
    resolve: mac.filter((a) => a.status !== 'resolved' && !pending.has(a.entityId ?? '')).map((a) => a.id),
  };
}

function apply(m: Mutator, p: Planned): number {
  for (const a of p.create) m.create('alert', a);
  for (const id of p.resolve)
    m.update('alert', id, { status: 'resolved', resolvedAt: new Date().toISOString() });
  return p.create.length;
}

/** Bring MAC alerts in line inside an existing write (after sightings, approvals, new devices). */
export function syncMacAlerts(m: Mutator, siteId: string): number {
  return apply(m, planMacAlerts(m.tx, siteAlerts(m.tx, siteId), siteId));
}

/**
 * Bring a site's alerts in line with a fresh lint report and the MAC allowlist. Writes only when
 * something changes, so the lint run its own writes trigger finds nothing to do.
 */
export function syncAlerts(db: Db, report: LintReport): void {
  const alerts = siteAlerts(db, report.siteId);
  const lint = planLintAlerts(alerts, report);
  const mac = planMacAlerts(db, alerts, report.siteId);
  if (!lint.create.length && !lint.resolve.length && !mac.create.length && !mac.resolve.length) return;
  mutate(db, { actor: SYSTEM_ACTOR }, (m) => {
    apply(m, lint);
    apply(m, mac);
  });
}
