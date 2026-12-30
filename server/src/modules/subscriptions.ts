/**
 * Subscriptions & renewals: CRUD for the household's subscriptions, and the summary (monthly and
 * yearly totals, the next 30 days' charges, reminders and checks) with the internet connections'
 * costs from the backup internet planner counted in. shared/subscriptions.ts does the sums.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  SUBSCRIPTION_DEFAULTS,
  planSubscriptions,
  todayIso,
  zId,
  zSubscriptionCreate,
  zSubscriptionUpdate,
  type InternetBill,
  type SubscriptionInput,
  type SubscriptionsPlan,
} from '@homenet/shared';
import { registerCrud } from '../core/crud.js';
import { badRequest, notFound } from '../core/errors.js';
import type { Mutator } from '../core/mutate.js';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';

export function subscriptionsPlan(db: Db, siteId: string, today = todayIso()): SubscriptionsPlan {
  if (!db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
    throw notFound('site', siteId);
  const subs = db
    .select()
    .from(s.subscriptions)
    .where(eq(s.subscriptions.siteId, siteId))
    .orderBy(asc(s.subscriptions.createdAt))
    .all();
  const contactRows = db.select().from(s.contacts).where(eq(s.contacts.siteId, siteId)).all();
  const contactById = new Map(contactRows.map((c) => [c.id, c]));
  const devices = new Map(
    db
      .select({ id: s.devices.id, name: s.devices.name, status: s.devices.status })
      .from(s.devices)
      .where(eq(s.devices.siteId, siteId))
      .all()
      .map((d) => [d.id, { name: d.name, status: d.status }]),
  );
  const internet: InternetBill[] = db
    .select()
    .from(s.wanLinks)
    .where(eq(s.wanLinks.siteId, siteId))
    .orderBy(asc(s.wanLinks.createdAt))
    .all()
    // A connection on a planned device isn't paid for yet.
    .filter((w) => w.monthlyCostCents != null && devices.get(w.deviceId ?? '')?.status !== 'planned')
    .map((w) => {
      const c = w.contactId ? contactById.get(w.contactId) : undefined;
      return {
        id: w.id,
        name: w.name,
        monthlyCostCents: w.monthlyCostCents!,
        renewsOn: c?.renewalDate ?? null,
        contactName: c?.name ?? null,
      };
    });
  return planSubscriptions({
    // The row's columns are the input's fields; the API validated them on the way in.
    subscriptions: subs as unknown as SubscriptionInput[],
    internet,
    devices,
    contacts: new Map(contactRows.map((c) => [c.id, c.name])),
    today,
  });
}

/** Its contact and device must be on the same site. */
function checkRefs(m: Mutator, siteId: string, d: { deviceId?: string | null; contactId?: string | null }) {
  if (d.deviceId && m.require<{ siteId: string }>('device', d.deviceId).siteId !== siteId)
    throw badRequest('The device is on another site');
  if (d.contactId && m.require<{ siteId: string }>('contact', d.contactId).siteId !== siteId)
    throw badRequest('The contact is on another site');
}

export async function subscriptionRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/subscriptions/plan',
    { schema: { tags: ['Docs'], querystring: z.object({ siteId: zId }) } },
    async (req) => subscriptionsPlan(app.db, req.query.siteId),
  );

  registerCrud(app, {
    entity: 'subscription',
    path: '/subscriptions',
    tag: 'Docs',
    create: zSubscriptionCreate,
    update: zSubscriptionUpdate,
    listQuery: z.object({ siteId: zId }),
    listWhere: (q) => eq(s.subscriptions.siteId, q.siteId),
    orderBy: asc(s.subscriptions.createdAt),
    beforeCreate: (m, d) => {
      m.require('site', d.siteId);
      checkRefs(m, d.siteId, d);
      return { ...SUBSCRIPTION_DEFAULTS, ...d };
    },
    beforeUpdate: (m, id, d) => {
      const cur = m.require<{ siteId: string }>('subscription', id);
      checkRefs(m, cur.siteId, d);
      return d;
    },
  });
}
