/**
 * Family problem reports. POST /public/status/report is the one public write in the app: anyone on
 * the LAN who can open the family status page can send one, so it's on only while that page is on
 * (and its own switch is), limited per address and per hour, and takes only a problem from a fixed
 * list plus a few short fields. A report opens an incident, or joins the open one for the same
 * problem, and a new incident raises an alert (bell, notifiers, webhooks).
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  ReportLimiter,
  familyAlertMessage,
  familyIncidentTitle,
  familyTriage,
  incidentToJoin,
  nowIso,
  zFamilyReport,
  zId,
  type FamilyProblem,
  type FamilyReport,
  type FamilyReportInput,
} from '@homenet/shared';
import { AppError, notFound } from '../core/errors.js';
import { mutate, type Actor, type Mutator } from '../core/mutate.js';
import { familyFor, statusPageSettings } from '../core/status.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import type { AgentService } from '../agents/service.js';

export const FAMILY_ALERT_SOURCE = 'family:report';
const FAMILY_ACTOR: Actor = { id: null, name: 'Family page', role: 'editor' };

type ReportRow = typeof s.familyReports.$inferSelect;
type IncidentRow = typeof s.incidents.$inferSelect;

const clientIp = (ip: string) => ip.replace(/^::ffff:/, '');

/** The planned device at this address, if any (same match the family page uses). */
function deviceAt(db: Db, siteId: string, ip: string): { id: string; name: string } | null {
  return (
    db
      .select({ id: s.devices.id, name: s.devices.name })
      .from(s.ipAssignments)
      .innerJoin(s.devices, eq(s.devices.id, s.ipAssignments.deviceId))
      .where(and(eq(s.devices.siteId, siteId), eq(s.ipAssignments.address, clientIp(ip))))
      .get() ?? null
  );
}

/** Open incidents that came from family reports, with the problem they're about. */
function openFamilyIncidents(m: Mutator, siteId: string) {
  return m.tx
    .select({ id: s.incidents.id, startedAt: s.incidents.startedAt, problem: s.familyReports.problem })
    .from(s.familyReports)
    .innerJoin(s.incidents, eq(s.incidents.id, s.familyReports.incidentId))
    .where(and(eq(s.familyReports.siteId, siteId), isNull(s.incidents.endedAt)))
    .all()
    .map((r) => ({ ...r, problem: r.problem as FamilyProblem }));
}

export function submitFamilyReport(
  db: Db,
  agents: AgentService,
  siteId: string,
  input: FamilyReportInput,
  ip: string | null,
  now = Date.now(),
): { report: ReportRow; incident: IncidentRow; joined: boolean } {
  const device = ip ? deviceAt(db, siteId, ip) : null;
  const fam = familyFor(db, agents, siteId, ip);
  const status = { overall: fam.overall, headline: fam.headline, lines: fam.lines };
  return mutate(db, { actor: FAMILY_ACTOR }, (m) => {
    const join = incidentToJoin(openFamilyIncidents(m, siteId), input.problem, now);
    let incident: IncidentRow;
    if (join) {
      const cur = m.require<IncidentRow>('incident', join.id);
      incident =
        device && !cur.deviceIds.includes(device.id)
          ? m.update<IncidentRow>('incident', cur.id, { deviceIds: [...cur.deviceIds, device.id] })
          : cur;
    } else {
      incident = m.create<IncidentRow>('incident', {
        siteId,
        title: familyIncidentTitle(input),
        startedAt: new Date(now).toISOString(),
        endedAt: null,
        // A first look, from what the monitor saw; the owner replaces it with the real cause.
        cause: familyTriage(input.problem, status),
        fix: null,
        deviceIds: device ? [device.id] : [],
      });
      m.create('alert', {
        siteId,
        severity: 'warning',
        source: FAMILY_ALERT_SOURCE,
        entityType: 'incident',
        entityId: incident.id,
        message: familyAlertMessage(input, device?.name ?? null),
        status: 'open',
      });
    }
    const report = m.create<ReportRow>('family_report', {
      siteId,
      incidentId: incident.id,
      problem: input.problem,
      who: input.who,
      place: input.where,
      note: input.note,
      deviceId: device?.id ?? null,
      status,
    });
    return { report, incident, joined: !!join };
  });
}

/** Closing an incident (an end time set) resolves the alert its family report raised. */
export function resolveFamilyAlerts(m: Mutator, incident: { id: string; endedAt: string | null }): void {
  if (!incident.endedAt) return;
  for (const a of m.tx
    .select()
    .from(s.alerts)
    .where(and(eq(s.alerts.source, FAMILY_ALERT_SOURCE), eq(s.alerts.entityId, incident.id)))
    .all())
    if (a.status !== 'resolved') m.update('alert', a.id, { status: 'resolved', resolvedAt: nowIso() });
}

export function listFamilyReports(db: Db, siteId: string, incidentIds?: string[]): FamilyReport[] {
  const rows = db
    .select({ r: s.familyReports, deviceName: s.devices.name })
    .from(s.familyReports)
    .leftJoin(s.devices, eq(s.devices.id, s.familyReports.deviceId))
    .where(
      and(
        eq(s.familyReports.siteId, siteId),
        incidentIds ? inArray(s.familyReports.incidentId, incidentIds) : undefined,
      ),
    )
    .orderBy(desc(s.familyReports.createdAt))
    .limit(500)
    .all();
  return rows.map(({ r, deviceName }) => ({
    id: r.id,
    siteId: r.siteId,
    incidentId: r.incidentId,
    problem: r.problem as FamilyProblem,
    who: r.who,
    where: r.place,
    note: r.note,
    deviceId: r.deviceId,
    deviceName: deviceName ?? null,
    status: r.status ?? null,
    createdAt: r.createdAt,
  }));
}

export async function familyReportRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const limiter = new ReportLimiter();

  r.post(
    '/public/status/report',
    { config: { role: 'public' }, bodyLimit: 4096, schema: { tags: ['Status pages'], body: zFamilyReport } },
    async (req, reply) => {
      const cfg = statusPageSettings(app.db);
      if (!cfg.familyEnabled || !cfg.familyReports) throw notFound('status page');
      const siteId = cfg.familySiteId ?? app.db.select({ id: s.sites.id }).from(s.sites).get()?.id;
      if (!siteId) throw notFound('site');
      if (!limiter.take(clientIp(req.ip)))
        throw new AppError(
          429,
          'too_many_reports',
          'Thanks, we already have your report. Try again in a few minutes if it is still broken.',
        );
      const { joined } = submitFamilyReport(app.db, app.agents, siteId, req.body, req.ip);
      // Nothing about the incident goes back to a page anyone can open: just that it was received.
      return reply.code(201).send({ received: true, joined, contact: cfg.contact });
    },
  );

  r.get(
    '/ops/family-reports',
    { schema: { tags: ['Operations'], querystring: z.object({ siteId: zId }) } },
    async (req) => listFamilyReports(app.db, req.query.siteId),
  );
}
