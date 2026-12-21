/**
 * Docs (§12) and printing (§10.6): wiki pages with [[links]] and backlinks, the site-wide
 * journal, contacts & vendors, standards, and the PDF endpoints — Network Bible, label sheets,
 * and print presets for browser-drawn diagrams and reports.
 *
 * PDFs are generated on request from the current plan (or the branch / point in time being
 * viewed), so the Bible is always up to date: there is no stored copy to go stale.
 */
import { and, asc, count, desc, eq, gte, lte, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  buildBible,
  buildHandover,
  NETWORK_TIERS_MAX,
  zHandoverSettings,
  type HandoverInput,
  type HandoverSettings,
  DEFAULT_LEGEND,
  labelSheet,
  parseWikiRefs,
  slugify,
  todayIso,
  toPatch,
  uniqueSlug,
  wifiQrPayload,
  zBibleQuery,
  zContactCreate,
  zContactUpdate,
  zId,
  zIdParams,
  zJournalQuery,
  zLabelRequest,
  zPrintSvg,
  zPrintTable,
  zStandards,
  zWikiCreate,
  zWikiQuery,
  zWikiUpdate,
  DEVICE_TYPE_LABELS,
  type BibleInput,
  type DeviceType,
  type LabelRequest,
  type SsidSecurity,
  type Standards,
  type WikiLink,
  type WikiRef,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { registerCrud } from '../core/crud.js';
import { entityDef, idColumn } from '../core/entities.js';
import { badRequest, notFound } from '../core/errors.js';
import { mutate, type DbTx, type Mutator } from '../core/mutate.js';
import { loadSnapshot, type SiteSnapshot } from '../core/snapshot.js';
import { protectedBy } from '../core/rackpower.js';
import {
  renderBiblePdf,
  renderLabelsPdf,
  renderSvgPdf,
  renderTablePdf,
  type LabelContent,
  type TitleBlockInfo,
} from '../core/pdf.js';
import { getSetting, putSetting } from './misc.js';

const tags = ['Docs'];

type WikiRow = typeof s.wikiPages.$inferSelect;

export const standardsOf = (db: Db): Standards =>
  zStandards.parse(getSetting(db, 'global', 'standards') ?? {});

function siteRow(db: Db, siteId: string) {
  const site = db.select().from(s.sites).where(eq(s.sites.id, siteId)).get();
  if (!site) throw notFound('site', siteId);
  return site;
}

/** "r<number of recorded changes>": it moves whenever the plan does. */
function planRevision(db: Db, siteId: string): string {
  const n =
    db.select({ n: count() }).from(s.auditEvents).where(eq(s.auditEvents.siteId, siteId)).get()?.n ?? 0;
  return `r${n}`;
}

// ---------------------------------------------------------------- wiki refs

interface ResolvedRef extends WikiRef {
  entityType: string | null;
  entityId: string | null;
  url: string | null;
}

/** Resolve [[refs]] in a page body against the site's pages and entities. */
function resolveRefs(db: Db | DbTx, siteId: string, body: string, pages?: WikiRow[]): ResolvedRef[] {
  const refs = parseWikiRefs(body);
  if (!refs.length) return [];
  const allPages = pages ?? db.select().from(s.wikiPages).where(eq(s.wikiPages.siteId, siteId)).all();
  const lc = (v: string | null | undefined) => (v ?? '').toLowerCase();
  const byName =
    <T extends { id: string }>(rows: T[], ...keys: Array<(r: T) => string | null | undefined>) =>
    (target: string) =>
      rows.find((r) => keys.some((k) => lc(k(r)) === target.toLowerCase()))?.id ?? null;

  const finders: Record<string, (t: string) => string | null> = {
    device: (t) =>
      byName(
        db
          .select({ id: s.devices.id, name: s.devices.name, hostname: s.devices.hostname })
          .from(s.devices)
          .where(eq(s.devices.siteId, siteId))
          .all(),
        (r) => r.name,
        (r) => r.hostname,
      )(t),
    service: (t) =>
      byName(
        db
          .select({ id: s.services.id, name: s.services.name })
          .from(s.services)
          .where(eq(s.services.siteId, siteId))
          .all(),
        (r) => r.name,
      )(t),
    project: (t) =>
      byName(
        db
          .select({ id: s.projects.id, name: s.projects.name })
          .from(s.projects)
          .where(eq(s.projects.siteId, siteId))
          .all(),
        (r) => r.name,
      )(t),
    vlan: (t) =>
      byName(
        db
          .select({ id: s.vlans.id, name: s.vlans.name, vid: s.vlans.vid })
          .from(s.vlans)
          .where(eq(s.vlans.siteId, siteId))
          .all(),
        (r) => r.name,
        (r) => String(r.vid),
      )(t),
    ssid: (t) =>
      byName(
        db
          .select({ id: s.ssids.id, name: s.ssids.name })
          .from(s.ssids)
          .where(eq(s.ssids.siteId, siteId))
          .all(),
        (r) => r.name,
      )(t),
    rack: (t) =>
      byName(
        db
          .select({ id: s.racks.id, name: s.racks.name })
          .from(s.racks)
          .where(eq(s.racks.siteId, siteId))
          .all(),
        (r) => r.name,
      )(t),
    room: (t) =>
      byName(
        db
          .select({ id: s.rooms.id, name: s.rooms.name })
          .from(s.rooms)
          .where(eq(s.rooms.siteId, siteId))
          .all(),
        (r) => r.name,
      )(t),
  };

  return refs.map((ref) => {
    if (ref.kind === 'page') {
      const p = allPages.find(
        (x) => lc(x.title) === ref.target.toLowerCase() || x.slug === slugify(ref.target),
      );
      return {
        ...ref,
        entityType: p ? 'wiki_page' : null,
        entityId: p?.id ?? null,
        url: p ? `/docs/wiki?page=${p.slug}` : null,
      };
    }
    const id = finders[ref.kind]?.(ref.target) ?? null;
    if (!id) return { ...ref, entityType: null, entityId: null, url: null };
    const row = { id, deviceId: id, slug: '' };
    return { ...ref, entityType: ref.kind, entityId: id, url: entityDef(ref.kind).url?.(row) ?? null };
  });
}

/** Explicit links plus every entity the body refers to (not other pages: those are backlinks). */
function mergedLinks(explicit: WikiLink[], refs: ResolvedRef[]): WikiLink[] {
  const out = new Map(explicit.map((l) => [`${l.entityType}:${l.entityId}`, l]));
  for (const r of refs)
    if (r.entityType && r.entityId && r.entityType !== 'wiki_page')
      out.set(`${r.entityType}:${r.entityId}`, { entityType: r.entityType, entityId: r.entityId });
  return [...out.values()];
}

function checkLinks(m: Mutator, siteId: string, links: WikiLink[]) {
  for (const l of links) {
    let def;
    try {
      def = entityDef(l.entityType);
    } catch {
      throw badRequest(`Can't link a page to "${l.entityType}"`);
    }
    void def;
    const row = m.get<{ siteId?: string }>(l.entityType as never, l.entityId);
    if (!row) throw badRequest(`Linked ${l.entityType.replace(/_/g, ' ')} not found`);
    if (row.siteId && row.siteId !== siteId) throw badRequest('Linked item belongs to a different site');
  }
}

const excerpt = (body: string) =>
  body
    .replace(
      /\[\[([^\]|]+)(\|([^\]]+))?\]\]/g,
      (_a, t: string, _b, txt?: string) => txt ?? t.replace(/^\w+:/, ''),
    )
    .replace(/[#*_`>[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

// ---------------------------------------------------------------- labels

function labelItems(
  snap: SiteSnapshot,
  req: LabelRequest,
  baseUrl: string,
  siteName: string,
  /** Previews never carry the Wi-Fi password, so they don't require it. */
  preview = false,
): LabelContent[] {
  const pick = <T extends { id: string }>(rows: T[]) =>
    req.ids.length ? rows.filter((r) => req.ids.includes(r.id)) : rows;
  const ipOf = (deviceId: string) => snap.ipsByDevice.get(deviceId)?.[0]?.address ?? null;
  const devName = (ifaceId: string) => {
    const i = snap.iface.get(ifaceId);
    const d = i ? snap.device.get(i.deviceId) : undefined;
    return d && i ? `${d.name} ${i.name}` : '?';
  };
  switch (req.kind) {
    case 'asset':
      return pick(snap.devices.filter((d) => d.status !== 'retired'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) => ({
          qr: `${baseUrl}/inventory/devices/${d.id}`,
          lines: [
            d.name,
            [d.vendor, d.model].filter(Boolean).join(' ') || DEVICE_TYPE_LABELS[d.type as DeviceType],
            ipOf(d.id) ?? '',
            d.serial ? `S/N ${d.serial}` : siteName,
          ].filter(Boolean),
        }));
    case 'cable':
      return pick(snap.links)
        .map((l) => ({ l, a: devName(l.aInterfaceId), b: devName(l.bInterfaceId) }))
        .sort((x, y) => (x.l.label ?? x.a).localeCompare(y.l.label ?? y.a))
        .flatMap(({ l, a, b }) => {
          const id = l.label || `C-${l.id.slice(-5).toUpperCase()}`;
          // One label per cable end, each saying where the other end goes.
          return [
            { mono: true, lines: [id, `→ ${b}`, `here: ${a}`] },
            { mono: true, lines: [id, `→ ${a}`, `here: ${b}`] },
          ];
        });
    case 'patch': {
      const panels = pick(snap.devices.filter((d) => d.type === 'patch_panel' || d.type === 'wall_plate'));
      return panels.flatMap((p) =>
        (snap.ifacesByDevice.get(p.id) ?? [])
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
          .map((i) => {
            const far = (snap.linksByIface.get(i.id) ?? [])
              .map((l) => (l.aInterfaceId === i.id ? l.bInterfaceId : l.aInterfaceId))
              .map(devName)[0];
            return { mono: true, lines: [`${p.name}-${i.name}`, far ? `→ ${far}` : 'spare'] };
          }),
      );
    }
    case 'wifi': {
      const ssid = snap.ssids.find((x) => x.id === req.ssidId);
      if (!ssid) throw badRequest('Choose a Wi-Fi network');
      const payload = wifiQrPayload({
        ssid: ssid.name,
        security: ssid.security as SsidSecurity,
        passphrase: req.passphrase,
        hidden: ssid.hidden,
      });
      if (!payload) throw badRequest("Enterprise Wi-Fi can't be joined from a QR code");
      const open = ssid.security === 'open' || ssid.security === 'owe';
      if (!open && !req.passphrase && !preview)
        throw badRequest('Type the Wi-Fi password to print it on the card');
      return [
        {
          qr: payload,
          qrCaption: 'Scan to join',
          lines: [
            'Wi-Fi',
            `Network: ${ssid.name}`,
            open ? 'No password' : `Password: ${req.passphrase ?? ''}`,
            siteName,
          ],
        },
      ];
    }
  }
}

// ---------------------------------------------------------------- routes

function sendPdf(reply: FastifyReply, buf: Buffer, name: string) {
  return reply
    .header('content-type', 'application/pdf')
    .header('content-disposition', `inline; filename="${name.replace(/[^\w.-]+/g, '-')}.pdf"`)
    .header('cache-control', 'no-store')
    .send(buf);
}

const originOf = (req: FastifyRequest) => `${req.protocol}://${req.headers.host ?? 'localhost'}`;

export async function docsRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---- wiki ----
  r.get('/wiki', { schema: { tags, querystring: zWikiQuery } }, async (req) => {
    const { siteId, q, entityType, entityId } = req.query;
    let rows = app.db
      .select()
      .from(s.wikiPages)
      .where(eq(s.wikiPages.siteId, siteId))
      .orderBy(asc(s.wikiPages.title))
      .all();
    if (entityType && entityId)
      rows = rows.filter((p) => p.links.some((l) => l.entityType === entityType && l.entityId === entityId));
    if (q) {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      rows = rows.filter((p) => {
        const hay = `${p.title}\n${p.body}\n${p.tags.join(' ')}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    }
    return rows.map((p) => ({
      id: p.id,
      title: p.title,
      slug: p.slug,
      tags: p.tags,
      links: p.links,
      excerpt: excerpt(p.body),
      updatedAt: p.updatedAt,
    }));
  });

  r.get('/wiki/:id', { schema: { tags, params: zIdParams } }, async (req) => {
    const page = app.db.select().from(s.wikiPages).where(eq(s.wikiPages.id, req.params.id)).get();
    if (!page) throw notFound('wiki page', req.params.id);
    const all = app.db.select().from(s.wikiPages).where(eq(s.wikiPages.siteId, page.siteId)).all();
    const refs = resolveRefs(app.db, page.siteId, page.body, all);
    const backlinks = all
      .filter((p) => p.id !== page.id)
      .filter((p) =>
        parseWikiRefs(p.body).some(
          (x) =>
            x.kind === 'page' &&
            (x.target.toLowerCase() === page.title.toLowerCase() || slugify(x.target) === page.slug),
        ),
      )
      .map((p) => ({ id: p.id, title: p.title, slug: p.slug }));
    const links = page.links.map((l) => {
      const def = entityDef(l.entityType);
      const row = app.db
        .select()
        .from(def.table)
        .where(eq(idColumn(def), l.entityId))
        .get() as Record<string, unknown> | undefined;
      return { ...l, label: row ? def.label(row) : '(deleted)', url: row ? (def.url?.(row) ?? null) : null };
    });
    return { page, refs, backlinks, links };
  });

  const saveWiki = (m: Mutator, siteId: string, id: string | null, body: z.infer<typeof zWikiUpdate>) => {
    const pages = m.tx.select().from(s.wikiPages).where(eq(s.wikiPages.siteId, siteId)).all();
    const others = pages.filter((p) => p.id !== id);
    const current = id ? pages.find((p) => p.id === id) : undefined;
    const title = body.title ?? current?.title ?? '';
    if (others.some((p) => p.title.toLowerCase() === title.toLowerCase()))
      throw badRequest(`There's already a page called "${title}"`);
    const data: Record<string, unknown> = { ...body };
    if (body.slug !== undefined || !current || (body.title && current.slug === slugify(current.title))) {
      const want = body.slug ?? slugify(title);
      if (body.slug && others.some((p) => p.slug === body.slug))
        throw badRequest(`The address "${body.slug}" is taken`);
      data.slug = uniqueSlug(
        want,
        others.map((p) => p.slug),
      );
    }
    if (body.body !== undefined || body.links !== undefined) {
      const explicit = body.links ?? current?.links ?? [];
      checkLinks(m, siteId, explicit);
      const refs = resolveRefs(m.tx, siteId, body.body ?? current?.body ?? '', pages);
      // Links the body used to imply are dropped with the text that implied them.
      const prevImplied = new Set(
        current
          ? resolveRefs(m.tx, siteId, current.body, pages).map((x) => `${x.entityType}:${x.entityId}`)
          : [],
      );
      const kept = body.links
        ? explicit
        : explicit.filter((l) => !prevImplied.has(`${l.entityType}:${l.entityId}`));
      data.links = mergedLinks(kept, refs);
    }
    return id
      ? m.update<WikiRow>('wiki_page', id, data)
      : m.create<WikiRow>('wiki_page', { ...data, siteId });
  };

  r.post('/wiki', { schema: { tags, body: zWikiCreate } }, async (req, reply) => {
    const row = mutate(app.db, { actor: req.actor }, (m) => {
      siteRow(m.tx as unknown as Db, req.body.siteId);
      const { siteId, ...rest } = req.body;
      return saveWiki(m, siteId, null, rest);
    });
    return reply.code(201).send(row);
  });

  r.patch('/wiki/:id', { schema: { tags, params: zIdParams, body: zWikiUpdate } }, async (req) =>
    mutate(app.db, { actor: req.actor }, (m) => {
      const page = m.require<WikiRow>('wiki_page', req.params.id);
      return saveWiki(m, page.siteId, page.id, req.body);
    }),
  );

  r.delete('/wiki/:id', { schema: { tags, params: zIdParams } }, async (req, reply) => {
    mutate(app.db, { actor: req.actor }, (m) => {
      m.require('wiki_page', req.params.id);
      m.delete('wiki_page', req.params.id);
    });
    return reply.code(204).send();
  });

  // ---- journal (site-wide) ----
  r.get('/journal', { schema: { tags, querystring: zJournalQuery } }, async (req) => {
    const { siteId, deviceId, projectId, q, from, to } = req.query;
    const where: SQL[] = [eq(s.journalEntries.siteId, siteId)];
    if (deviceId) where.push(eq(s.journalEntries.deviceId, deviceId));
    if (projectId) where.push(eq(s.journalEntries.projectId, projectId));
    if (from) where.push(gte(s.journalEntries.date, from));
    if (to) where.push(lte(s.journalEntries.date, to));
    let rows = app.db
      .select({
        entry: s.journalEntries,
        deviceName: s.devices.name,
        projectName: s.projects.name,
      })
      .from(s.journalEntries)
      .leftJoin(s.devices, eq(s.devices.id, s.journalEntries.deviceId))
      .leftJoin(s.projects, eq(s.projects.id, s.journalEntries.projectId))
      .where(and(...where))
      .orderBy(desc(s.journalEntries.date), desc(s.journalEntries.createdAt))
      .limit(1000)
      .all();
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((x) => x.entry.body.toLowerCase().includes(needle));
    }
    return rows.map((x) => ({ ...x.entry, deviceName: x.deviceName, projectName: x.projectName }));
  });

  // ---- contacts ----
  registerCrud(app, {
    entity: 'contact',
    path: '/contacts',
    tag: 'Docs',
    create: zContactCreate,
    update: zContactUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.contacts.siteId, q.siteId),
    orderBy: [asc(s.contacts.callOrder), asc(s.contacts.name)],
  });

  // ---- standards ----
  r.get('/settings/standards', { schema: { tags: ['Settings'] } }, async () => standardsOf(app.db));
  r.put('/settings/standards', { schema: { tags: ['Settings'], body: toPatch(zStandards) } }, async (req) => {
    const next = zStandards.parse({ ...standardsOf(app.db), ...req.body });
    putSetting(app.db, 'global', 'standards', next);
    app.lint.refreshAll(); // the naming rule reads these
    return next;
  });

  const legendFor = (on: boolean) => {
    if (!on) return null;
    const l = standardsOf(app.mainDb).legend;
    return l.length ? l : DEFAULT_LEGEND;
  };
  const titleInfo = (
    siteId: string,
    tb: { title: string; subtitle?: string; revision?: string; date?: string },
  ): TitleBlockInfo => {
    const site = siteRow(app.db, siteId);
    return {
      title: tb.title,
      subtitle: tb.subtitle,
      site: site.name,
      revision: tb.revision || planRevision(app.db, siteId),
      date: tb.date ?? todayIso(),
    };
  };

  // ---- Network Bible ----
  const bibleFor = (siteId: string, includeGuest: boolean) => {
    const site = siteRow(app.db, siteId);
    const snap = loadSnapshot(app.db, siteId);
    const ups = protectedBy(snap);
    const vlanName = (id: string | null) => (id ? snap.vlan.get(id) : undefined);
    const input: BibleInput = {
      siteName: site.name,
      address: site.address,
      generatedOn: todayIso(),
      revision: planRevision(app.db, siteId),
      devices: snap.devices.map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type as DeviceType,
        status: d.status,
        room: d.roomId ? (snap.room.get(d.roomId)?.name ?? null) : null,
        rack: d.rackId ? (snap.rack.get(d.rackId)?.name ?? null) : null,
        model: d.model,
        ip: snap.ipsByDevice.get(d.id)?.[0]?.address ?? null,
        onUps: !!ups(d.id),
      })),
      contacts: snap.contacts,
      ssids: snap.ssids.map((x) => {
        const v = vlanName(x.vlanId);
        return {
          name: x.name,
          security: x.security,
          hidden: x.hidden,
          guest: v?.role === 'guest' || /guest/i.test(x.name),
          vlan: v ? v.name : null,
        };
      }),
      includeGuest,
      runbooks: app.db
        .select({ title: s.wikiPages.title })
        .from(s.wikiPages)
        .where(eq(s.wikiPages.siteId, siteId))
        .orderBy(asc(s.wikiPages.title))
        .all()
        .map((p) => p.title),
    };
    return { site, bible: buildBible(input) };
  };

  r.get(
    '/docs/bible',
    { schema: { tags, querystring: zBibleQuery } },
    async (req) => bibleFor(req.query.siteId, req.query.guest).bible,
  );
  r.get('/docs/bible.pdf', { schema: { tags, querystring: zBibleQuery } }, async (req, reply) => {
    const { site, bible } = bibleFor(req.query.siteId, req.query.guest);
    const buf = await renderBiblePdf(bible, req.query.paper, site.name);
    return sendPdf(reply, buf, `${site.name}-network-guide`);
  });

  // ---- handover pack ("if I'm not around") ----
  const handoverSettings = (siteId: string): HandoverSettings =>
    zHandoverSettings.parse(getSetting(app.db, siteId, 'handover') ?? {});
  const handoverFor = (siteId: string) => {
    const site = siteRow(app.db, siteId);
    const snap = loadSnapshot(app.db, siteId);
    const ups = protectedBy(snap);
    const centre = (poly: Array<[number, number]> | null | undefined): [number, number] | null =>
      poly?.length
        ? [poly.reduce((a, p) => a + p[0], 0) / poly.length, poly.reduce((a, p) => a + p[1], 0) / poly.length]
        : null;
    const settings = handoverSettings(siteId);
    // The playbook's boot order (it already knows what depends on what).
    const plan = app.ops.playbook(siteId).plan;
    const input: HandoverInput = {
      siteName: site.name,
      address: site.address,
      generatedOn: todayIso(),
      revision: planRevision(app.db, siteId),
      settings,
      boot: plan.boot.map((st) => ({
        label: st.label,
        network: st.tier <= NETWORK_TIERS_MAX,
        deviceIds: st.steps.map((x) => x.deviceId),
      })),
      devices: snap.devices
        .filter((d) => d.status === 'active')
        .map((d) => {
          const rack = d.rackId ? snap.rack.get(d.rackId) : undefined;
          const room = snap.room.get(d.roomId ?? rack?.roomId ?? '');
          // Where to put its marker: its own spot, its rack's, else the middle of its room.
          const pos: [number, number] | null =
            d.posX != null && d.posY != null
              ? [d.posX, d.posY]
              : rack?.posX != null && rack.posY != null
                ? [rack.posX, rack.posY]
                : centre(room?.polygon);
          return {
            id: d.id,
            name: d.name,
            type: d.type as DeviceType,
            room: room?.name ?? null,
            floorId: room?.floorId ?? null,
            rack: rack?.name ?? null,
            ip: snap.ipsByDevice.get(d.id)?.[0]?.address ?? null,
            onUps: !!ups(d.id),
            credentialRef: d.credentialRef,
            lights: d.lights ?? [],
            x: pos?.[0] ?? null,
            y: pos?.[1] ?? null,
          };
        }),
      floors: snap.floors
        .slice()
        .sort((a, b) => (a.elevationMm ?? 0) - (b.elevationMm ?? 0))
        .map((f) => ({
          id: f.id,
          name: f.name,
          rooms: snap.rooms
            .filter((r) => r.floorId === f.id && r.polygon?.length)
            .map((r) => ({ name: r.name, polygon: r.polygon! })),
        })),
      contacts: snap.contacts,
      ssids: snap.ssids.map((x) => {
        const v = x.vlanId ? snap.vlan.get(x.vlanId) : undefined;
        return {
          name: x.name,
          security: x.security,
          hidden: x.hidden,
          guest: v?.role === 'guest' || /guest/i.test(x.name),
          vlan: v ? v.name : null,
        };
      }),
    };
    return { site, pack: buildHandover(input) };
  };
  const zHandoverQuery = z.object({ siteId: zId, paper: z.enum(['letter', 'a4']).default('letter') });

  r.get(
    '/docs/handover',
    { schema: { tags, querystring: zHandoverQuery } },
    async (req) => handoverFor(req.query.siteId).pack,
  );
  r.get('/docs/handover.pdf', { schema: { tags, querystring: zHandoverQuery } }, async (req, reply) => {
    const { site, pack } = handoverFor(req.query.siteId);
    const buf = await renderBiblePdf(pack, req.query.paper, site.name, 'handover pack');
    return sendPdf(reply, buf, `${site.name}-handover-pack`);
  });
  r.get(
    '/docs/handover/settings',
    { schema: { tags, querystring: z.object({ siteId: zId }) } },
    async (req) => handoverSettings(req.query.siteId),
  );
  r.put(
    '/docs/handover/settings',
    { schema: { tags, querystring: z.object({ siteId: zId }), body: toPatch(zHandoverSettings) } },
    async (req) => {
      siteRow(app.db, req.query.siteId);
      const next = zHandoverSettings.parse({ ...handoverSettings(req.query.siteId), ...req.body });
      putSetting(app.db, req.query.siteId, 'handover', next);
      return next;
    },
  );

  // ---- label sheets ----
  const labelBody = zLabelRequest.extend({ outline: z.boolean().default(false) });
  r.post(
    '/docs/labels/preview',
    { config: { role: 'viewer' }, schema: { tags, body: labelBody } },
    async (req) => {
      const sheet = labelSheet(req.body.sheet);
      if (!sheet) throw badRequest('Unknown label sheet');
      const site = siteRow(app.db, req.body.siteId);
      const items = labelItems(
        loadSnapshot(app.db, req.body.siteId),
        req.body,
        req.body.baseUrl ?? originOf(req),
        site.name,
        true,
      );
      const total = items.length * req.body.copies;
      const per = sheet.cols * sheet.rows;
      return {
        count: total,
        sheets: total ? Math.ceil((Math.min(req.body.skip, per - 1) + total) / per) : 0,
        // The wifi card's password stays out of the preview.
        sample: items
          .slice(0, 12)
          .map((i) => ({ lines: req.body.kind === 'wifi' ? i.lines.slice(0, 2) : i.lines, qr: !!i.qr })),
      };
    },
  );
  r.post(
    '/docs/labels',
    { config: { role: 'viewer' }, schema: { tags, body: labelBody } },
    async (req, reply) => {
      const sheet = labelSheet(req.body.sheet);
      if (!sheet) throw badRequest('Unknown label sheet');
      const site = siteRow(app.db, req.body.siteId);
      const items = labelItems(
        loadSnapshot(app.db, req.body.siteId),
        req.body,
        req.body.baseUrl ?? originOf(req),
        site.name,
      );
      if (!items.length) throw badRequest('Nothing to print: no matching items');
      const all = items.flatMap((i) => Array.from({ length: req.body.copies }, () => i));
      if (all.length > 5000) throw badRequest('That is more than 5000 labels; print in smaller batches');
      const buf = await renderLabelsPdf(sheet, all, {
        skip: req.body.skip,
        outline: req.body.outline,
        title: `${site.name} ${req.body.kind} labels`,
      });
      return sendPdf(reply, buf, `${site.name}-${req.body.kind}-labels`);
    },
  );

  // ---- print presets ----
  r.post(
    '/print/svg',
    { config: { role: 'viewer' }, bodyLimit: 10 * 1024 * 1024, schema: { tags, body: zPrintSvg } },
    async (req, reply) => {
      if (/<script|<foreignObject|xlink:href\s*=\s*["']https?:|href\s*=\s*["']https?:/i.test(req.body.svg))
        throw badRequest('The drawing contains scripts or external references');
      const tb = titleInfo(req.body.siteId, req.body.titleBlock);
      const buf = await renderSvgPdf({
        svg: req.body.svg,
        paper: req.body.paper,
        orientation: req.body.orientation,
        legend: legendFor(req.body.legend),
        titleBlock: tb,
      });
      return sendPdf(reply, buf, tb.title);
    },
  );

  r.post(
    '/print/table',
    { config: { role: 'viewer' }, schema: { tags, body: zPrintTable } },
    async (req, reply) => {
      if (req.body.rows.some((row) => row.length !== req.body.columns.length))
        throw badRequest('Every row needs one cell per column');
      const tb = titleInfo(req.body.siteId, req.body.titleBlock);
      const buf = await renderTablePdf(req.body, tb, legendFor(req.body.legend));
      return sendPdf(reply, buf, tb.title);
    },
  );
}
