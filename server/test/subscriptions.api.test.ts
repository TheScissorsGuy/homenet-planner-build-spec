import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addDays, nowIso, todayIso, type SubscriptionsPlan } from '@homenet/shared';
import * as s from '../src/db/schema/index.js';
import { seedDemo } from '../src/db/seed/demo.js';
import type { Db } from '../src/db/client.js';
import { memDb, testApp } from './helpers.js';

describe('subscriptions & renewals', () => {
  let app: FastifyInstance;
  let db: Db;
  let siteId = '';
  const plan = async () =>
    (
      await app.inject({ method: 'GET', url: `/api/v1/subscriptions/plan?siteId=${siteId}` })
    ).json<SubscriptionsPlan>();
  const post = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v1/subscriptions', payload: { siteId, ...payload } });

  beforeAll(async () => {
    db = memDb();
    seedDemo(db);
    ({ app } = await testApp({ authDisabled: true }, db));
    siteId = db.select().from(s.sites).get()!.id;
  });
  afterAll(() => app.close());

  it('sums the demo: subscriptions plus FiberNet, not the planned 5G backup', async () => {
    const p = await plan();
    expect(p.totals.monthlyCents).toBe(28314);
    expect(p.rows.map((r) => r.name)).toContain('FiberNet');
    expect(p.rows.map((r) => r.name)).not.toContain('5G backup');
    expect(p.totals.trialMonthlyCents).toBe(1299);
    expect(p.reminders.map((r) => r.message)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Smart home remote access renews in 5 days for \$65\.00\.$/),
        expect.stringMatching(/^Family domain name expires in 20 days/),
        expect.stringMatching(/^VPN: the free trial ends in 3 days/),
      ]),
    );
    expect(p.checks.map((c) => c.code).sort()).toEqual(['device_retired', 'duplicate']);
  });

  it('raises the reminders as alerts', async () => {
    app.lint.refresh(siteId);
    const alerts = (
      await app.inject({ method: 'GET', url: `/api/v1/alerts?siteId=${siteId}&status=active` })
    ).json<Array<{ source: string; message: string }>>();
    const mine = alerts.filter((a) => a.source === 'lint:docs.subscription-renewal');
    expect(mine).toHaveLength(3);
    expect(mine.map((a) => a.message).join(' ')).toMatch(/free trial ends/);
  });

  it('adds, edits and deletes a subscription, keeping card numbers and other sites out', async () => {
    const add = await post({
      name: 'News',
      category: 'other',
      costCents: 1200,
      cycle: 'yearly',
      renewsOn: addDays(todayIso(), 2),
    });
    expect(add.statusCode).toBe(201);
    const row = add.json<{ id: string; status: string; autoRenew: boolean; remindDays: number }>();
    expect(row).toMatchObject({ status: 'active', autoRenew: true, remindDays: 7 });
    expect((await plan()).reminders.some((r) => r.message.startsWith('News renews in 2 days'))).toBe(true);

    const cancel = await app.inject({
      method: 'PATCH',
      url: `/api/v1/subscriptions/${row.id}`,
      payload: { status: 'cancelled' },
    });
    expect(cancel.json()).toMatchObject({ status: 'cancelled' });
    expect((await plan()).reminders.some((r) => r.message.startsWith('News'))).toBe(false);

    expect((await post({ name: 'x', category: 'other', paidWith: '4111111111111111' })).statusCode).toBe(400);

    const ts = { createdAt: nowIso(), updatedAt: nowIso() };
    const other = db
      .insert(s.sites)
      .values({ id: 'site-2', name: 'Cabin', ...ts })
      .returning()
      .get();
    const cabinDev = db
      .insert(s.devices)
      .values({ id: 'dev-cabin', siteId: other.id, name: 'cabin-cam', type: 'camera', ...ts })
      .returning()
      .get();
    expect((await post({ name: 'Cam plan', category: 'security', deviceId: cabinDev.id })).statusCode).toBe(
      400,
    );

    expect((await app.inject({ method: 'DELETE', url: `/api/v1/subscriptions/${row.id}` })).statusCode).toBe(
      204,
    );
    expect(db.select().from(s.subscriptions).where(eq(s.subscriptions.id, row.id)).get()).toBeUndefined();
  });

  it('404s for an unknown site', async () => {
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/subscriptions/plan?siteId=nope' })).statusCode,
    ).toBe(404);
  });
});
