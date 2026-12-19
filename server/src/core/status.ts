/**
 * The kiosk board and the family status page (§14, Phase 17): what's up right now, from the WAN
 * probe, the live monitor, open alerts, UPS readings and the security score. Read-only, main only.
 */
import { and, desc, eq, ne } from 'drizzle-orm';
import {
  familyStatus,
  nowIso,
  zStatusPageSettings,
  type FamilyInputs,
  type FamilyStatus,
  type KioskStatus,
  type StatusPageSettings,
} from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import type { AgentService } from '../agents/service.js';
import type { OpsService } from '../agents/ops.js';
import { getSetting } from '../modules/misc.js';
import { loadSnapshot } from './snapshot.js';
import { securitySummary } from './security.js';

export function statusPageSettings(db: Db): StatusPageSettings {
  return zStatusPageSettings.parse(getSetting(db, 'global', 'status-page') ?? {});
}

/** WAN state for plain-language status: down, degraded (lossy or slow), up, or unknown. */
function wanState(agents: AgentService, siteId: string): FamilyInputs['wan'] {
  let sum;
  try {
    sum = agents.wan(siteId, 1).summary;
  } catch {
    return null;
  }
  if (!sum.samples) return null;
  const last = sum.outages.at(-1);
  if (sum.up === false) return { state: 'down', since: last?.start ?? null, latencyMs: null };
  if (sum.up === null) return { state: 'unknown', since: null, latencyMs: null };
  const degraded = (sum.avgLossPct ?? 0) > 5 || (sum.p95RttMs ?? 0) > 250;
  return { state: degraded ? 'degraded' : 'up', since: null, latencyMs: sum.avgRttMs };
}

/** Normalise an IPv4-mapped IPv6 client address ("::ffff:10.0.20.5"). */
const clientIp = (ip: string) => ip.replace(/^::ffff:/, '');

export function familyFor(db: Db, agents: AgentService, siteId: string, ip: string | null): FamilyStatus {
  const live = agents.live(siteId).devices;
  const aps = db
    .select({ id: s.devices.id, name: s.devices.name })
    .from(s.devices)
    .where(
      and(eq(s.devices.siteId, siteId), eq(s.devices.type, 'access_point'), eq(s.devices.status, 'active')),
    )
    .all()
    .map((d) => ({ name: d.name, online: live[d.id] ? live[d.id]!.state === 'up' : null }));

  let device: FamilyInputs['device'] = null;
  if (ip) {
    const a = db
      .select({ id: s.devices.id, name: s.devices.name, status: s.devices.status })
      .from(s.ipAssignments)
      .innerJoin(s.devices, eq(s.devices.id, s.ipAssignments.deviceId))
      .where(and(eq(s.devices.siteId, siteId), eq(s.ipAssignments.address, clientIp(ip))))
      .get();
    if (a) {
      const problems: string[] = [];
      const open = db
        .select({ message: s.alerts.message })
        .from(s.alerts)
        .where(
          and(
            eq(s.alerts.entityType, 'device'),
            eq(s.alerts.entityId, a.id),
            ne(s.alerts.status, 'resolved'),
          ),
        )
        .all();
      for (const x of open) problems.push(x.message);
      device = { name: a.name, online: live[a.id] ? live[a.id]!.state === 'up' : null, problems };
    }
  }
  return familyStatus({ wan: wanState(agents, siteId), aps, device });
}

export function kioskFor(db: Db, agents: AgentService, ops: OpsService, siteId: string): KioskStatus {
  const site = db.select().from(s.sites).where(eq(s.sites.id, siteId)).get();
  const live = agents.live(siteId).devices;
  const active = db
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, siteId), eq(s.devices.status, 'active')))
    .all();
  const devices = { online: 0, offline: 0, unknown: 0 };
  for (const d of active) {
    const st = live[d.id]?.state;
    if (st === 'up') devices.online++;
    else if (st === 'down') devices.offline++;
    else devices.unknown++;
  }
  const alerts = db
    .select()
    .from(s.alerts)
    .where(and(eq(s.alerts.siteId, siteId), ne(s.alerts.status, 'resolved')))
    .orderBy(desc(s.alerts.createdAt))
    .limit(8)
    .all()
    .map((a) => ({ title: a.message, severity: a.severity, since: a.createdAt }));
  let wan: KioskStatus['wan'] = null;
  try {
    const day = agents.wan(siteId, 24).summary;
    const hour = agents.wan(siteId, 1).summary;
    if (day.samples)
      wan = {
        state: hour.up === false ? 'down' : hour.up === null ? 'unknown' : 'up',
        latencyMs: hour.avgRttMs,
        lossPct: hour.avgLossPct,
        uptimePct24h: day.uptimePct,
      };
  } catch {
    /* no WAN data */
  }
  const sec = securitySummary(loadSnapshot(db, siteId)).site;
  return {
    siteName: site?.name ?? '',
    at: nowIso(),
    family: familyFor(db, agents, siteId, null),
    health: { score: sec?.score ?? null, grade: sec?.grade ?? null },
    devices,
    alerts,
    wan,
    ups: ops.upsReadings(siteId).map((u) => ({
      name: u.name,
      status: u.status,
      chargePct: u.chargePct,
      runtimeMin: u.runtimeSec == null ? null : Math.round(u.runtimeSec / 60),
    })),
  };
}
