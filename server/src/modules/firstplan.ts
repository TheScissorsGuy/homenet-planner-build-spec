/**
 * Guided first plan: preview the starter network from the questionnaire (anyone may look), then
 * create it (Editor): the VLANs that don't exist yet with their subnets, DHCP pools and the starter
 * policy between them, and a Part Picker build holding the parts list. The last answers are kept
 * per site so the page reopens where it was left.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  POLICY_TEMPLATE,
  buildFirstPlan,
  nowIso,
  zFirstPlanAnswers,
  zId,
  type FirstPlan,
  type FirstPlanAnswers,
  type FirstPlanContext,
  type UnitSystem,
  type VlanRole,
} from '@homenet/shared';
import { notFound } from '../core/errors.js';
import { mutate } from '../core/mutate.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';

const GENERIC_PACK = 'core.generic';
const ANSWERS_KEY = 'firstplan.answers';

/** The generic catalog's items by key, with each one's latest price. */
function genericItems(db: Db): Map<string, { id: string; priceCents: number | null }> {
  const items = db
    .select({ id: s.catalogItems.id, key: s.catalogItems.packItemKey })
    .from(s.catalogItems)
    .where(eq(s.catalogItems.packId, GENERIC_PACK))
    .all();
  const out = new Map<string, { id: string; priceCents: number | null }>();
  for (const it of items) {
    if (!it.key) continue;
    const price = db
      .select({ c: s.catalogPrices.priceCents })
      .from(s.catalogPrices)
      .where(and(eq(s.catalogPrices.itemId, it.id), eq(s.catalogPrices.currency, 'USD')))
      .orderBy(desc(s.catalogPrices.observedAt))
      .get();
    out.set(it.key, { id: it.id, priceCents: price?.c ?? null });
  }
  return out;
}

function context(db: Db, siteId: string, units: UnitSystem): FirstPlanContext {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  const items = genericItems(db);
  const floors = db
    .select()
    .from(s.floors)
    .where(eq(s.floors.siteId, siteId))
    .all()
    .sort((a, b) => a.level - b.level);
  const rooms = db.select().from(s.rooms).where(eq(s.rooms.siteId, siteId)).all();
  return {
    prices: Object.fromEntries([...items].map(([k, v]) => [k, v.priceCents])),
    floors: floors.map((f) => ({
      id: f.id,
      name: f.name,
      rooms: rooms
        .filter((r) => r.floorId === f.id)
        .map((r) => ({ id: r.id, name: r.name, polygon: r.polygon ?? null })),
    })),
    existingVids: db
      .select({ vid: s.vlans.vid })
      .from(s.vlans)
      .where(eq(s.vlans.siteId, siteId))
      .all()
      .map((v) => v.vid),
    units,
  };
}

const zPreview = z.object({
  siteId: zId,
  answers: zFirstPlanAnswers,
  units: z.enum(['metric', 'imperial']).default('imperial'),
});
const zApply = zPreview.extend({
  vlans: z.boolean().default(true),
  build: z.boolean().default(true),
  buildName: z.string().trim().min(1).max(120).default('First plan'),
});

export async function firstPlanRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/first-plan/answers',
    { schema: { tags: ['Build'], querystring: z.object({ siteId: zId }) } },
    async (req): Promise<{ answers: FirstPlanAnswers | null }> => {
      const row = app.db
        .select()
        .from(s.settings)
        .where(eq(s.settings.id, `${req.query.siteId}:${ANSWERS_KEY}`))
        .get();
      const parsed = zFirstPlanAnswers.safeParse(row?.value);
      return { answers: parsed.success ? parsed.data : null };
    },
  );

  // A preview changes nothing, so Viewers may use it too.
  r.post(
    '/first-plan/preview',
    { config: { role: 'viewer' }, schema: { tags: ['Build'], body: zPreview } },
    async (req): Promise<FirstPlan> =>
      buildFirstPlan(req.body.answers, context(app.db, req.body.siteId, req.body.units)),
  );

  r.post('/first-plan/apply', { schema: { tags: ['Build'], body: zApply } }, async (req) => {
    const { siteId, answers, units } = req.body;
    const plan = buildFirstPlan(answers, context(app.db, siteId, units));
    const items = genericItems(app.db);
    const result = mutate(app.db, { actor: req.actor }, (m) => {
      m.require('site', siteId);
      const vlanIdByVid = new Map(
        m.tx
          .select({ id: s.vlans.id, vid: s.vlans.vid })
          .from(s.vlans)
          .where(eq(s.vlans.siteId, siteId))
          .all()
          .map((v) => [v.vid, v.id]),
      );
      let createdVlans = 0;
      let createdCells = 0;
      if (req.body.vlans) {
        const byRole = new Map<VlanRole, string>();
        for (const v of plan.vlans) {
          if (vlanIdByVid.has(v.vid)) {
            byRole.set(v.role, vlanIdByVid.get(v.vid)!);
            continue;
          }
          const row = m.create<{ id: string }>('vlan', {
            siteId,
            vid: v.vid,
            name: v.name,
            role: v.role,
            purpose: v.purpose,
            color: v.color,
            internet: v.internet,
            notes: `First plan: ${v.why}`,
          });
          vlanIdByVid.set(v.vid, row.id);
          byRole.set(v.role, row.id);
          createdVlans++;
          const sub = m.create<{ id: string }>('subnet', {
            siteId,
            vlanId: row.id,
            cidr: v.cidr,
            family: 4,
            gateway: v.gateway,
            dns: [v.gateway],
            ntp: [v.gateway],
          });
          m.create('dhcp_range', { subnetId: sub.id, ...v.dhcp });
        }
        const have = new Set(
          m.tx
            .select({ a: s.firewallPolicies.srcVlanId, b: s.firewallPolicies.dstVlanId })
            .from(s.firewallPolicies)
            .where(eq(s.firewallPolicies.siteId, siteId))
            .all()
            .map((c) => `${c.a}|${c.b}`),
        );
        for (const [from, to, action, ports] of POLICY_TEMPLATE) {
          const a = byRole.get(from);
          const b = byRole.get(to);
          if (!a || !b || have.has(`${a}|${b}`)) continue;
          m.create('firewall_policy', {
            siteId,
            srcVlanId: a,
            dstVlanId: b,
            action,
            ports,
            notes: 'Starter template',
          });
          have.add(`${a}|${b}`);
          createdCells++;
        }
      }

      let buildId: string | null = null;
      const skipped: string[] = [];
      if (req.body.build) {
        const build = m.create<{ id: string }>('build', {
          siteId,
          name: req.body.buildName,
          kind: 'design',
          notes:
            'Made by the guided first plan. Prices are typical estimates; check current prices before buying.',
          options: answers.ups ? { upsRuntimeTargetMin: answers.upsRuntimeMin } : {},
        });
        buildId = build.id;
        const spots = plan.aps.flatMap((f) => f.spots);
        for (const part of plan.parts) {
          const item = items.get(part.key);
          if (!item) {
            skipped.push(part.label);
            continue;
          }
          const vlanId = part.vid != null ? (vlanIdByVid.get(part.vid) ?? null) : null;
          // Access points with a spot on the floor plan get a line each, in their room.
          const isAp = part.key.startsWith('ap-');
          const placed = isAp ? spots.slice(0, part.qty) : [];
          for (const spot of placed)
            m.create('build_item', {
              buildId,
              catalogItemId: item.id,
              qty: 1,
              roomId: spot.roomId,
              vlanId,
              notes: `Suggested spot: ${spot.roomName ?? 'see the floor plan'}`,
            });
          const rest = part.qty - placed.length;
          if (rest > 0)
            m.create('build_item', {
              buildId,
              catalogItemId: item.id,
              qty: rest,
              vlanId,
              notes: part.why,
            });
        }
      }
      return { createdVlans, createdCells, buildId, skipped };
    });

    const key = ANSWERS_KEY;
    app.db
      .insert(s.settings)
      .values({ id: `${siteId}:${key}`, scope: siteId, key, value: answers, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: s.settings.id, set: { value: answers, updatedAt: nowIso() } })
      .run();
    return result;
  });
}
