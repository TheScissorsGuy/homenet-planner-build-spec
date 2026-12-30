import { describe, expect, it } from 'vitest';
import {
  SUBSCRIPTION_DEFAULTS,
  addMonths,
  monthlyCents,
  nextCycle,
  planSubscriptions,
  rollForward,
  subscriptionTiming,
  zSubscriptionCreate,
  type SubscriptionInput,
  type SubscriptionsInput,
} from './subscriptions.js';

const TODAY = '2026-03-10';
let n = 0;
const sub = (over: Partial<SubscriptionInput> = {}): SubscriptionInput => ({
  ...SUBSCRIPTION_DEFAULTS,
  id: `s${++n}`,
  name: `Plan ${n}`,
  category: 'streaming',
  costCents: 1000,
  renewsOn: '2026-03-20',
  ...over,
});
const input = (over: Partial<SubscriptionsInput> = {}): SubscriptionsInput => ({
  subscriptions: [],
  internet: [],
  devices: new Map(),
  contacts: new Map(),
  today: TODAY,
  ...over,
});

describe('money and dates', () => {
  it('turns each cycle into a monthly figure', () => {
    expect(monthlyCents(1200, 'yearly')).toBe(100);
    expect(monthlyCents(300, 'quarterly')).toBe(100);
    expect(monthlyCents(1000, 'weekly')).toBe(4333);
    expect(monthlyCents(null, 'monthly')).toBeNull();
  });

  it('keeps the billing day through short months', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(nextCycle('2026-03-01', 'weekly')).toBe('2026-03-08');
  });

  it('rolls a passed renewal on to the next one, keeping the billing day', () => {
    expect(rollForward('2026-01-31', 'monthly', TODAY)).toBe('2026-03-31');
    expect(rollForward('2025-03-10', 'yearly', TODAY)).toBe('2026-03-10');
    expect(rollForward('2026-04-01', 'monthly', TODAY)).toBe('2026-04-01');
  });

  it('refuses a card number where a name goes', () => {
    const base = { siteId: 's', name: 'x', category: 'music' };
    expect(zSubscriptionCreate.safeParse({ ...base, paidWith: 'Joint Visa' }).success).toBe(true);
    expect(zSubscriptionCreate.safeParse({ ...base, paidWith: '4111 1111 1111 1111' }).success).toBe(false);
  });
});

describe('when it renews and what reminds', () => {
  it('does not remind for a monthly plan that renews by itself', () => {
    const t = subscriptionTiming(sub({ renewsOn: '2026-03-12' }), TODAY);
    expect(t).toMatchObject({ nextDate: '2026-03-12', state: 'soon', reminder: null });
  });

  it('reminds before a yearly renewal, with the price', () => {
    const t = subscriptionTiming(
      sub({ name: 'HA', cycle: 'yearly', costCents: 6500, renewsOn: '2026-03-15' }),
      TODAY,
    );
    expect(t.reminder).toBe('HA renews in 5 days for $65.00.');
  });

  it('rolls a passed yearly date on rather than calling it overdue', () => {
    const t = subscriptionTiming(sub({ cycle: 'yearly', renewsOn: '2025-03-12' }), TODAY);
    expect(t).toMatchObject({ nextDate: '2026-03-12', rolled: true, state: 'soon' });
  });

  it('warns before and after something that does not renew by itself lapses', () => {
    const soon = subscriptionTiming(sub({ name: 'Domain', autoRenew: false, renewsOn: '2026-03-11' }), TODAY);
    expect(soon.reminder).toBe('Domain expires tomorrow unless it’s renewed.');
    const gone = subscriptionTiming(sub({ name: 'Domain', autoRenew: false, renewsOn: '2026-03-01' }), TODAY);
    expect(gone).toMatchObject({ state: 'past', daysLeft: -9 });
    expect(gone.reminder).toMatch(/expired on 2026-03-01/);
  });

  it('warns before a free trial starts charging, and after it has ended', () => {
    const t = subscriptionTiming(
      sub({ name: 'VPN', status: 'trial', costCents: 1299, renewsOn: '2026-03-13', remindDays: 5 }),
      TODAY,
    );
    expect(t.reminder).toBe(
      'VPN: the free trial ends in 3 days; cancel by then or it starts charging $12.99/mo.',
    );
    const over = subscriptionTiming(sub({ status: 'trial', renewsOn: '2026-03-01' }), TODAY);
    expect(over.reminder).toMatch(/probably charging now/);
  });

  it('stays quiet for paused and cancelled plans', () => {
    expect(
      subscriptionTiming(sub({ status: 'paused', autoRenew: false, renewsOn: '2026-03-11' }), TODAY).reminder,
    ).toBeNull();
    expect(subscriptionTiming(sub({ status: 'cancelled', renewsOn: '2026-01-01' }), TODAY).state).toBe(
      'none',
    );
  });
});

describe('the household plan', () => {
  it('adds up active plans and internet bills; trials, paused and cancelled stay out', () => {
    const p = planSubscriptions(
      input({
        subscriptions: [
          sub({ costCents: 1000 }),
          sub({ costCents: 12000, cycle: 'yearly', category: 'domain' }),
          sub({ status: 'trial', costCents: 500 }),
          sub({ status: 'paused', costCents: 700 }),
          sub({ status: 'cancelled', costCents: 900 }),
          sub({ costCents: null }),
        ],
        internet: [
          { id: 'w', name: 'Fiber', monthlyCostCents: 7000, renewsOn: null, contactName: 'FiberNet' },
        ],
      }),
    );
    expect(p.totals).toMatchObject({
      monthlyCents: 9000,
      yearlyCents: 108000,
      trialMonthlyCents: 500,
      activeCount: 4,
    });
    expect(p.byCategory[0]).toEqual({ category: 'internet', monthlyCents: 7000, count: 1 });
    expect(p.rows[0]!.name).toBe('Fiber');
    expect(p.rows.at(-1)!.status).toBe('cancelled');
    expect(p.checks.find((c) => c.code === 'no_cost')).toBeTruthy();
  });

  it('lists the next 30 days: every weekly charge, trial ends and expiries', () => {
    const p = planSubscriptions(
      input({
        subscriptions: [
          sub({ name: 'Weekly', cycle: 'weekly', costCents: 100, renewsOn: '2026-03-12' }),
          sub({ name: 'Trial', status: 'trial', renewsOn: '2026-03-15' }),
          sub({ name: 'Domain', autoRenew: false, renewsOn: '2026-03-25' }),
          sub({ name: 'Later', cycle: 'yearly', renewsOn: '2026-06-01' }),
        ],
      }),
    );
    expect(p.upcoming.filter((u) => u.name === 'Weekly').map((u) => u.date)).toEqual([
      '2026-03-12',
      '2026-03-19',
      '2026-03-26',
      '2026-04-02',
      '2026-04-09',
    ]);
    expect(p.upcoming.find((u) => u.name === 'Trial')).toMatchObject({ kind: 'trial_ends', cents: 1000 });
    expect(p.upcoming.find((u) => u.name === 'Domain')).toMatchObject({ kind: 'expires', cents: null });
    expect(p.upcoming.some((u) => u.name === 'Later')).toBe(false);
    expect(p.totals.next30Cents).toBe(5 * 100 + 1000);
  });

  it('points out a plan for a retired device, duplicate storage plans and a yearly plan with no date', () => {
    const p = planSubscriptions(
      input({
        subscriptions: [
          sub({ name: 'Router add-on', deviceId: 'r' }),
          sub({ name: 'Photos', category: 'cloud_storage' }),
          sub({ name: 'Drive', category: 'cloud_storage' }),
          sub({ name: 'Licence', cycle: 'yearly', renewsOn: null }),
        ],
        devices: new Map([['r', { name: 'old-router', status: 'retired' }]]),
      }),
    );
    const codes = p.checks.map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(['device_retired', 'duplicate', 'no_date']));
    expect(p.checks.find((c) => c.code === 'duplicate')!.message).toMatch(
      /2 cloud storage plans \(Photos, Drive\)/,
    );
    expect(p.checks.find((c) => c.code === 'device_retired')!.message).toMatch(
      /old-router, which is retired/,
    );
  });

  it('collects the reminders with their dates', () => {
    const p = planSubscriptions(
      input({ subscriptions: [sub({ name: 'Y', cycle: 'yearly', renewsOn: '2026-03-14' })] }),
    );
    expect(p.reminders).toEqual([
      { id: expect.any(String), message: 'Y renews in 4 days for $10.00.', date: '2026-03-14' },
    ]);
  });
});
