/**
 * Security (§9): internet exposures, access paths, hardening checklists and scores, certificates,
 * firmware, compliance, the MAC allowlist and alert handling. The analysis lives in
 * core/security.ts; these routes load a snapshot, ask it, and write through mutate().
 */
import { X509Certificate } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  addDays,
  BASELINE_FRAMEWORK,
  checksFor,
  complianceCsv,
  complianceMarkdown,
  DEVICE_TYPES,
  HOME_BASELINE,
  todayIso,
  toPatch,
  uuidv7,
  zAlertPatch,
  zCertificateCreate,
  zCertificateUpdate,
  zControlCreate,
  zControlStatusPut,
  zControlUpdate,
  zExposureCreate,
  zExposureUpdate,
  zFirmwarePut,
  zHardeningPut,
  zId,
  zIdParams,
  zMacApprove,
  zMacSightingsPost,
  zPemParse,
  zSecuritySettings,
  type ComplianceReport,
  type ControlResult,
  type ControlStatus,
  type ExposureReport,
  type MacSightingView,
  type SecuritySettings,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { registerCrud } from '../core/crud.js';
import { badRequest, notFound } from '../core/errors.js';
import { mutate, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type DeviceRow } from '../core/snapshot.js';
import {
  accessPaths,
  baselineControls,
  certificateViews,
  deviceSecurity,
  exposureViews,
  firmwareRows,
  securitySummary,
  unlistedServices,
} from '../core/security.js';
import { knownMacs, syncMacAlerts } from '../core/alerts.js';
import { getSetting, putSetting } from './misc.js';
import { assertInSite } from './place.js';

const tags = ['Security'];
const siteQuery = z.object({ siteId: zId });

export const securitySettings = (db: Db): SecuritySettings =>
  zSecuritySettings.parse(getSetting(db, 'global', 'security') ?? {});

function serviceInSite(m: Mutator, id: string, siteId: string) {
  const svc = m.require<{ siteId: string }>('service', id);
  if (svc.siteId !== siteId) throw badRequest('That service belongs to a different site');
}

// ---------------------------------------------------------------- exposure

type ExposureFields = Partial<z.infer<typeof zExposureCreate>>;

function checkExposure(m: Mutator, siteId: string, e: ExposureFields) {
  if (e.targetDeviceId) assertInSite(m, 'device', e.targetDeviceId, siteId);
  if (e.serviceId) serviceInSite(m, e.serviceId, siteId);
  const target = e.targetDeviceId || e.serviceId || e.targetAddress;
  switch (e.kind) {
    case 'upnp':
      if (!e.targetDeviceId) throw badRequest('Pick the router that has UPnP on');
      break;
    case 'port_forward':
      if (!e.externalPort) throw badRequest('A port forward needs the outside port');
      if (!target) throw badRequest('Pick where the port forward goes (a device, a service or an address)');
      break;
    default:
      if (!target) throw badRequest('Pick what this exposes (a device, a service or an address)');
  }
}

// ---------------------------------------------------------------- certificates

/** Parse a pasted PEM certificate (public material only; private keys are refused, never stored). */
export function parsePem(pem: string) {
  if (/PRIVATE KEY/.test(pem))
    throw badRequest("That contains a private key. Paste only the certificate: private keys aren't stored.");
  const block = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)?.[0];
  if (!block) throw badRequest('No "BEGIN CERTIFICATE" block found');
  let x: X509Certificate;
  try {
    x = new X509Certificate(block);
  } catch {
    throw badRequest("That certificate couldn't be read");
  }
  const field = (dn: string, key: string) =>
    dn
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith(`${key}=`))
      ?.slice(key.length + 1) ?? null;
  const sans = (x.subjectAltName ?? '')
    .split(/,\s*/)
    .map((p) => p.replace(/^(DNS|IP Address|email|URI):/, '').trim())
    .filter(Boolean);
  const day = (d: string) => new Date(d).toISOString().slice(0, 10);
  return {
    commonName: field(x.subject, 'CN') ?? sans[0] ?? 'certificate',
    sans,
    issuer: field(x.issuer, 'CN') ?? field(x.issuer, 'O'),
    notBefore: day(x.validFrom),
    notAfter: day(x.validTo),
    fingerprint: x.fingerprint256,
  };
}

function checkCertificate(
  m: Mutator,
  siteId: string,
  c: {
    deviceId?: string | null;
    serviceId?: string | null;
    notBefore?: string | null;
    notAfter?: string | null;
  },
) {
  if (c.deviceId) assertInSite(m, 'device', c.deviceId, siteId);
  if (c.serviceId) serviceInSite(m, c.serviceId, siteId);
  if (c.notBefore && c.notAfter && c.notAfter < c.notBefore)
    throw badRequest('"Valid until" is before "valid from"');
}

// ---------------------------------------------------------------- compliance

function complianceReport(app: FastifyInstance, siteId: string): ComplianceReport {
  const snap = loadSnapshot(app.db, siteId);
  const site = app.db.select({ name: s.sites.name }).from(s.sites).where(eq(s.sites.id, siteId)).get();
  if (!site) throw notFound('site', siteId);
  const rows = app.db
    .select()
    .from(s.complianceControls)
    .where(eq(s.complianceControls.siteId, siteId))
    .orderBy(asc(s.complianceControls.framework), asc(s.complianceControls.controlKey))
    .all();
  const baseline = rows.filter((r) => r.framework === BASELINE_FRAMEWORK);
  const custom = rows.filter((r) => r.framework !== BASELINE_FRAMEWORK);
  const controls: ControlResult[] = [
    ...baselineControls(snap, {
      findings: app.lint.report(siteId).findings,
      pendingMacs: macViews(app.db, siteId).filter((x) => !x.known && !x.approved).length,
      overrides: new Map(baseline.map((r) => [r.controlKey, { status: r.status, notes: r.notes }])),
    }),
    ...custom.map((r): ControlResult => ({
      framework: r.framework,
      key: r.controlKey,
      title: r.title,
      description: r.description,
      status: r.status as ControlStatus,
      auto: false,
      evidence: null,
      href: null,
      notes: r.notes,
      custom: true,
      id: r.id,
    })),
  ];
  return {
    siteName: site.name,
    generatedAt: new Date().toISOString(),
    frameworks: [BASELINE_FRAMEWORK, ...new Set(custom.map((r) => r.framework))],
    controls,
  };
}

// ---------------------------------------------------------------- MAC allowlist

export function macViews(db: Db, siteId: string): MacSightingView[] {
  const known = knownMacs(db, siteId);
  return db
    .select()
    .from(s.macSightings)
    .where(eq(s.macSightings.siteId, siteId))
    .all()
    .map((x) => ({
      id: x.id,
      mac: x.mac,
      ip: x.ip,
      hostname: x.hostname,
      source: x.source,
      firstSeen: x.firstSeen,
      lastSeen: x.lastSeen,
      seenCount: x.seenCount,
      approved: x.approved,
      note: x.note,
      known: known.get(x.mac) ?? null,
    }))
    .sort(
      (a, b) =>
        Number(!!a.known || a.approved) - Number(!!b.known || b.approved) ||
        b.lastSeen.localeCompare(a.lastSeen),
    );
}

// ---------------------------------------------------------------- routes

export async function securityRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---- exposure ----
  r.get(
    '/security/exposures',
    { schema: { tags, querystring: siteQuery } },
    async (req): Promise<ExposureReport> => {
      const snap = loadSnapshot(app.db, req.query.siteId);
      return {
        exposures: exposureViews(snap),
        unlisted: unlistedServices(snap),
        reviewIntervalDays: snap.security.reviewIntervalDays,
      };
    },
  );

  registerCrud(app, {
    entity: 'exposure',
    path: '/exposures',
    tag: tags[0]!,
    create: zExposureCreate,
    update: zExposureUpdate,
    listQuery: siteQuery,
    listWhere: (q) => eq(s.natRules.siteId, q.siteId),
    beforeCreate: (m, d) => {
      checkExposure(m, d.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<ExposureFields & { siteId: string }>('exposure', id);
      checkExposure(m, cur.siteId, { ...cur, ...d });
      return d;
    },
  });

  /** Mark reviewed: the next review is the configured interval from today. */
  r.post('/exposures/:id/review', { schema: { tags, params: zIdParams } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) =>
      m.update('exposure', req.params.id, {
        reviewDate: addDays(todayIso(), securitySettings(app.db).reviewIntervalDays),
      }),
    ),
  );

  // ---- access paths ----
  r.get(
    '/security/access-paths',
    {
      schema: {
        tags,
        querystring: z.object({
          deviceId: zId,
          port: z.coerce.number().int().min(1).max(65535).optional(),
          protocol: z.enum(['tcp', 'udp']).default('tcp'),
        }),
      },
    },
    async (req) => {
      const d = app.db.select().from(s.devices).where(eq(s.devices.id, req.query.deviceId)).get();
      if (!d) throw notFound('device', req.query.deviceId);
      const q = req.query.port ? { port: req.query.port, protocol: req.query.protocol } : null;
      return accessPaths(loadSnapshot(app.db, d.siteId), d.id, q)!;
    },
  );

  // ---- hardening and scores ----
  r.get('/security/summary', { schema: { tags, querystring: siteQuery } }, async (req) =>
    securitySummary(loadSnapshot(app.db, req.query.siteId)),
  );

  const requireDevice = (id: string): DeviceRow => {
    const d = app.db.select().from(s.devices).where(eq(s.devices.id, id)).get();
    if (!d) throw notFound('device', id);
    return d;
  };

  r.get('/security/devices/:id', { schema: { tags, params: zIdParams } }, async (req) => {
    const d = requireDevice(req.params.id);
    return deviceSecurity(loadSnapshot(app.db, d.siteId), d);
  });

  r.put(
    '/security/devices/:id/checks',
    { schema: { tags, params: zIdParams, body: zHardeningPut } },
    async (req) => {
      const d = requireDevice(req.params.id);
      if (!checksFor(d.type).some((c) => c.key === req.body.checkKey))
        throw badRequest(`"${req.body.checkKey}" isn't a check for this kind of device`);
      mutate(app.db, { actor: req.actor }, (m) => {
        const row = m.tx
          .select()
          .from(s.hardeningChecks)
          .where(and(eq(s.hardeningChecks.deviceId, d.id), eq(s.hardeningChecks.checkKey, req.body.checkKey)))
          .get();
        const data = { status: req.body.status, notes: req.body.notes ?? null, checkedAt: todayIso() };
        return row
          ? m.update('hardening_check', row.id, data)
          : m.create('hardening_check', { deviceId: d.id, checkKey: req.body.checkKey, ...data });
      });
      return deviceSecurity(loadSnapshot(app.db, d.siteId), requireDevice(d.id));
    },
  );

  // ---- certificates ----
  r.get('/security/certificates', { schema: { tags, querystring: siteQuery } }, async (req) =>
    certificateViews(loadSnapshot(app.db, req.query.siteId)),
  );

  r.post('/certificates/parse', { schema: { tags, body: zPemParse } }, async (req) => parsePem(req.body.pem));

  registerCrud(app, {
    entity: 'certificate',
    path: '/certificates',
    tag: tags[0]!,
    create: zCertificateCreate,
    update: zCertificateUpdate,
    listQuery: siteQuery,
    listWhere: (q) => eq(s.certificates.siteId, q.siteId),
    beforeCreate: (m, d) => {
      checkCertificate(m, d.siteId, d);
      return d;
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string; notBefore: string | null; notAfter: string | null }>(
        'certificate',
        id,
      );
      checkCertificate(m, cur.siteId, { notBefore: cur.notBefore, notAfter: cur.notAfter, ...d });
      return d;
    },
  });

  // ---- firmware ----
  r.get('/security/firmware', { schema: { tags, querystring: siteQuery } }, async (req) =>
    firmwareRows(loadSnapshot(app.db, req.query.siteId)),
  );

  /** Installed version (stored on the device) and the newest on offer (typed in; no online lookups). */
  r.put(
    '/security/firmware/:id',
    { schema: { tags, params: zIdParams, body: zFirmwarePut } },
    async (req) => {
      const d = requireDevice(req.params.id);
      mutate(app.db, { actor: req.actor }, (m) => {
        if ('current' in req.body) m.update('device', d.id, { firmware: req.body.current ?? null });
        if ('latest' in req.body || 'notes' in req.body) {
          const row = m.tx.select().from(s.firmwareRecords).where(eq(s.firmwareRecords.deviceId, d.id)).get();
          const data = {
            ...('latest' in req.body ? { latest: req.body.latest ?? null, checkedAt: todayIso() } : {}),
            ...('notes' in req.body ? { notes: req.body.notes ?? null } : {}),
          };
          if (row) m.update('firmware_record', row.id, data);
          else m.create('firmware_record', { deviceId: d.id, source: 'manual', ...data });
        }
      });
      const snap = loadSnapshot(app.db, d.siteId);
      return firmwareRows(snap).find((x) => x.deviceId === d.id) ?? null;
    },
  );

  // ---- compliance ----
  r.get('/security/compliance', { schema: { tags, querystring: siteQuery } }, async (req) =>
    complianceReport(app, req.query.siteId),
  );

  r.get(
    '/security/compliance/export',
    { schema: { tags, querystring: siteQuery.extend({ format: z.enum(['md', 'csv']).default('md') }) } },
    async (req, reply) => {
      const report = complianceReport(app, req.query.siteId);
      const md = req.query.format === 'md';
      const name = `compliance-${report.siteName.replace(/[^\w.-]+/g, '-').toLowerCase()}.${req.query.format}`;
      return reply
        .header('content-type', md ? 'text/markdown; charset=utf-8' : 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${name}"`)
        .send(md ? complianceMarkdown(report) : complianceCsv(report));
    },
  );

  /** Status and notes on a built-in control (status counts only for the manual ones). */
  r.put(
    '/security/compliance/baseline/:key',
    {
      schema: {
        tags,
        params: z.object({ key: z.string().max(20) }),
        body: zControlStatusPut.extend({ siteId: zId }),
      },
    },
    async (req) => {
      const c = HOME_BASELINE.find((x) => x.key === req.params.key);
      if (!c) throw notFound('control', req.params.key);
      return mutate(app.db, { actor: req.actor }, (m) => {
        const row = m.tx
          .select()
          .from(s.complianceControls)
          .where(
            and(
              eq(s.complianceControls.siteId, req.body.siteId),
              eq(s.complianceControls.framework, BASELINE_FRAMEWORK),
              eq(s.complianceControls.controlKey, c.key),
            ),
          )
          .get();
        const data = { status: req.body.status, notes: req.body.notes ?? null };
        return row
          ? m.update('compliance_control', row.id, data)
          : m.create('compliance_control', {
              siteId: req.body.siteId,
              framework: BASELINE_FRAMEWORK,
              controlKey: c.key,
              title: c.title,
              evidenceType: c.auto ? 'auto' : 'manual',
              ...data,
            });
      });
    },
  );

  registerCrud(app, {
    entity: 'compliance_control',
    path: '/compliance/controls',
    tag: tags[0]!,
    create: zControlCreate,
    update: zControlUpdate,
    listQuery: siteQuery,
    listWhere: (q) => eq(s.complianceControls.siteId, q.siteId),
    beforeCreate: (m, d) => {
      if (d.framework.trim().toLowerCase() === BASELINE_FRAMEWORK.toLowerCase())
        throw badRequest(`"${BASELINE_FRAMEWORK}" is the built-in framework; use another name for your own`);
      const dup = m.tx
        .select({ id: s.complianceControls.id })
        .from(s.complianceControls)
        .where(
          and(
            eq(s.complianceControls.siteId, d.siteId),
            eq(s.complianceControls.framework, d.framework),
            eq(s.complianceControls.controlKey, d.controlKey),
          ),
        )
        .get();
      if (dup) throw badRequest(`${d.framework} already has a control ${d.controlKey}`);
      return { ...d, evidenceType: 'manual' };
    },
  });

  // ---- MAC allowlist ----
  r.get('/security/macs', { schema: { tags, querystring: siteQuery } }, async (req) =>
    macViews(app.db, req.query.siteId),
  );

  /**
   * Record MACs seen on the network (a pasted lease table now; agents and integrations later).
   * Sightings are observations, not plan edits, so they skip the audit log; alerts they raise don't.
   */
  r.post('/security/macs', { schema: { tags, body: zMacSightingsPost } }, async (req) => {
    const { siteId, source, sightings } = req.body;
    if (!app.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
      throw notFound('site', siteId);
    let added = 0;
    const alerts = mutate(app.db, { actor: req.actor }, (m) => {
      added = recordSightings(m, siteId, source, sightings);
      return syncMacAlerts(m, siteId);
    });
    const views = macViews(app.db, siteId);
    return {
      added,
      updated: sightings.length - added,
      unknown: views.filter((v) => !v.known && !v.approved).length,
      alertsRaised: alerts,
    };
  });

  const requireSighting = (m: Mutator, id: string) =>
    m.require<{ id: string; siteId: string; mac: string; hostname: string | null }>('mac_sighting', id);

  r.post(
    '/security/macs/:id/approve',
    { schema: { tags, params: zIdParams, body: zMacApprove } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) => {
        const x = requireSighting(m, req.params.id);
        const row = m.update('mac_sighting', x.id, { approved: true, note: req.body.note ?? null });
        syncMacAlerts(m, x.siteId);
        return row;
      }),
  );

  r.post('/security/macs/:id/unapprove', { schema: { tags, params: zIdParams } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const x = requireSighting(m, req.params.id);
      const row = m.update('mac_sighting', x.id, { approved: false });
      syncMacAlerts(m, x.siteId);
      return row;
    }),
  );

  /** Add the device behind an unknown MAC to the inventory. */
  r.post(
    '/security/macs/:id/device',
    {
      schema: {
        tags,
        params: zIdParams,
        body: z.object({
          name: z.string().trim().min(1).max(120),
          type: z.enum(DEVICE_TYPES).default('other'),
        }),
      },
    },
    async (req, reply) => {
      const device = mutate(app.db, { actor: req.actor }, (m) => {
        const x = requireSighting(m, req.params.id);
        const d = m.create<{ id: string }>('device', {
          siteId: x.siteId,
          name: req.body.name,
          type: req.body.type,
          status: 'active',
          hostname: x.hostname,
          macs: [x.mac],
        });
        syncMacAlerts(m, x.siteId);
        return d;
      });
      return reply.code(201).send(device);
    },
  );

  r.delete('/security/macs/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => {
      const x = requireSighting(m, req.params.id);
      m.delete('mac_sighting', x.id);
      syncMacAlerts(m, x.siteId);
    });
    return reply.code(204).send();
  });

  // ---- alerts ----
  r.patch(
    '/alerts/:id',
    { schema: { tags: ['Alerts'], params: zIdParams, body: zAlertPatch } },
    async (req) =>
      mutate(app.db, { actor: req.actor }, (m) =>
        m.update('alert', req.params.id, {
          status: req.body.status,
          resolvedAt: req.body.status === 'resolved' ? new Date().toISOString() : null,
        }),
      ),
  );

  // ---- settings ----
  r.get('/settings/security', { schema: { tags: ['Settings'] } }, async () => securitySettings(app.db));
  r.put(
    '/settings/security',
    { config: { role: 'owner' }, schema: { tags: ['Settings'], body: toPatch(zSecuritySettings) } },
    async (req) => {
      const next = zSecuritySettings.parse({ ...securitySettings(app.db), ...req.body });
      putSetting(app.db, 'global', 'security', next);
      // Scores, lint and MAC alerts (via the lint listener) all read these.
      app.lint.refreshAll();
      return next;
    },
  );
}

/**
 * Record MACs seen on the network: new ones are added, known ones get their IP, host name and
 * last-seen updated. Returns how many were new. The caller syncs MAC alerts afterwards.
 */
export function recordSightings(
  m: Mutator,
  siteId: string,
  source: string,
  sightings: ReadonlyArray<{ mac: string; ip?: string | null; hostname?: string | null }>,
): number {
  const now = new Date().toISOString();
  let added = 0;
  for (const x of sightings) {
    const cur = m.tx
      .select()
      .from(s.macSightings)
      .where(and(eq(s.macSightings.siteId, siteId), eq(s.macSightings.mac, x.mac)))
      .get();
    if (cur)
      m.tx
        .update(s.macSightings)
        .set({
          ip: x.ip ?? cur.ip,
          hostname: x.hostname ?? cur.hostname,
          source,
          lastSeen: now,
          seenCount: cur.seenCount + 1,
          updatedAt: now,
        })
        .where(eq(s.macSightings.id, cur.id))
        .run();
    else {
      added++;
      m.tx
        .insert(s.macSightings)
        .values({
          id: uuidv7(),
          siteId,
          mac: x.mac,
          ip: x.ip ?? null,
          hostname: x.hostname ?? null,
          source,
          firstSeen: now,
          lastSeen: now,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  }
  m.events.push({ type: 'entity', entityType: 'mac_sighting', entityId: siteId, op: 'update', siteId });
  return added;
}
