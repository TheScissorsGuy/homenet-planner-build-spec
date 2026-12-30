/**
 * Docs › Insurance report: the network's contents for the home insurer, as a page, a PDF and a
 * CSV, built from the inventory on every request. Receipts and photos are files attached to the
 * device (attachments with owner "device"). Nothing leaves the server.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, count, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  INSURANCE_SETTINGS_KEY,
  buildInsuranceReport,
  insuranceBible,
  insuranceCsvRows,
  todayIso,
  toCsv,
  zId,
  zInsuranceSettings,
  zInsuranceSettingsPatch,
  type DeviceType,
  type InsuranceReport,
  type InsuranceSettings,
} from '@homenet/shared';
import { notFound } from '../core/errors.js';
import { renderBiblePdf } from '../core/pdf.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { latestPrices } from './catalog.js';
import { getSetting, putSetting } from './misc.js';

const tags = ['Docs'];

export const insuranceSettings = (db: Db, siteId: string): InsuranceSettings =>
  zInsuranceSettings.parse(getSetting(db, siteId, INSURANCE_SETTINGS_KEY) ?? {});

/** Where a device is, in words: "Office (Ground floor)", or its rack's room, or the spare's shelf. */
function locations(db: Db, siteId: string) {
  const floors = new Map(
    db
      .select()
      .from(s.floors)
      .where(eq(s.floors.siteId, siteId))
      .all()
      .map((f) => [f.id, f.name]),
  );
  const rooms = new Map(
    db
      .select()
      .from(s.rooms)
      .where(eq(s.rooms.siteId, siteId))
      .all()
      .map((r) => [r.id, `${r.name}${floors.get(r.floorId) ? ` (${floors.get(r.floorId)})` : ''}`]),
  );
  const racks = new Map(
    db
      .select()
      .from(s.racks)
      .where(eq(s.racks.siteId, siteId))
      .all()
      .map((r) => [r.id, r.roomId ? (rooms.get(r.roomId) ?? r.name) : r.name]),
  );
  return (d: { roomId: string | null; rackId: string | null }) =>
    (d.roomId ? rooms.get(d.roomId) : undefined) ?? (d.rackId ? racks.get(d.rackId) : undefined) ?? null;
}

export function insuranceReport(db: Db, siteId: string, today = todayIso()): InsuranceReport {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  const where = locations(db, siteId);
  const devices = db.select().from(s.devices).where(eq(s.devices.siteId, siteId)).all();
  const spares = db.select().from(s.spares).where(eq(s.spares.siteId, siteId)).all();
  const itemIds = [
    ...new Set([...devices, ...spares].map((d) => d.catalogItemId).filter((x): x is string => !!x)),
  ];
  const prices = latestPrices(db, itemIds);
  const usd = (itemId: string | null) => {
    const p = itemId ? prices.get(itemId) : undefined;
    return p?.currency === 'USD' ? p.priceCents : null;
  };
  const files = new Map(
    devices.length
      ? db
          .select({ id: s.attachments.ownerId, n: count() })
          .from(s.attachments)
          .where(
            and(
              eq(s.attachments.ownerType, 'device'),
              inArray(
                s.attachments.ownerId,
                devices.map((d) => d.id),
              ),
            ),
          )
          .groupBy(s.attachments.ownerId)
          .all()
          .map((r) => [r.id, r.n])
      : [],
  );
  return buildInsuranceReport(
    devices.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type as DeviceType,
      status: d.status,
      vendor: d.vendor,
      model: d.model,
      serial: d.serial,
      location: where(d),
      purchaseDate: d.purchaseDate,
      paidCents: d.purchasePriceCents,
      catalogCents: usd(d.catalogItemId),
      warrantyUntil: d.warrantyUntil,
      hasPhoto: !!d.photo,
      attachments: files.get(d.id) ?? 0,
    })),
    spares.map((x) => ({
      id: x.id,
      description: x.description,
      qty: x.qty,
      location: x.location,
      catalogCents: usd(x.catalogItemId),
    })),
    today,
  );
}

const fileName = (site: string, ext: string) =>
  `${site.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'home'}-insurance-inventory.${ext}`;
const download = (reply: FastifyReply, type: string, name: string, body: string | Buffer) =>
  reply
    .header('content-type', type)
    .header('content-disposition', `attachment; filename="${name}"`)
    .header('cache-control', 'no-store')
    .send(body);

export async function insuranceRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const zSite = z.object({ siteId: zId });
  const site = (id: string) => app.db.select().from(s.sites).where(eq(s.sites.id, id)).get()!;
  const revision = (siteId: string) =>
    `r${app.db.select({ n: count() }).from(s.auditEvents).where(eq(s.auditEvents.siteId, siteId)).get()?.n ?? 0}`;

  r.get('/docs/insurance', { schema: { tags, querystring: zSite } }, async (req) => ({
    report: insuranceReport(app.db, req.query.siteId),
    settings: insuranceSettings(app.db, req.query.siteId),
  }));

  r.get(
    '/docs/insurance.pdf',
    { schema: { tags, querystring: zSite.extend({ paper: z.enum(['letter', 'a4']).default('letter') }) } },
    async (req, reply) => {
      const report = insuranceReport(app.db, req.query.siteId);
      const st = site(req.query.siteId);
      const bible = insuranceBible(report, {
        siteName: st.name,
        address: st.address,
        revision: revision(st.id),
        settings: insuranceSettings(app.db, st.id),
      });
      const pdf = await renderBiblePdf(bible, req.query.paper, st.name, 'insurance inventory');
      return download(reply, 'application/pdf', fileName(st.name, 'pdf'), pdf);
    },
  );

  r.get('/docs/insurance.csv', { schema: { tags, querystring: zSite } }, async (req, reply) => {
    const report = insuranceReport(app.db, req.query.siteId);
    return download(
      reply,
      'text/csv; charset=utf-8',
      fileName(site(req.query.siteId).name, 'csv'),
      toCsv(insuranceCsvRows(report)),
    );
  });

  r.put(
    '/docs/insurance/settings',
    { schema: { tags, querystring: zSite, body: zInsuranceSettingsPatch } },
    async (req) => {
      insuranceReport(app.db, req.query.siteId); // 404 for an unknown site
      const next = zInsuranceSettings.parse({ ...insuranceSettings(app.db, req.query.siteId), ...req.body });
      putSetting(app.db, req.query.siteId, INSURANCE_SETTINGS_KEY, next);
      return next;
    },
  );
}
