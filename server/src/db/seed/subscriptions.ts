/**
 * Demo subscriptions: a mix that shows each part of the page. A yearly smart-home plan renewing
 * soon and a domain that lapses unless renewed (both remind), a VPN free trial ending in a few
 * days, two cloud-storage plans (the duplicate check), a router security add-on still paid for the
 * retired router, and everyday monthly plans. The internet connections' costs come from the
 * backup internet seed.
 */
import { and, eq } from 'drizzle-orm';
import { addDays, todayIso } from '@homenet/shared';
import type { Mutator } from '../../core/mutate.js';
import * as s from '../schema/index.js';

export function seedDemoSubscriptions(m: Mutator, ctx: { siteId: string }): void {
  const { siteId } = ctx;
  const today = todayIso();
  const deviceId = (name: string) =>
    m.tx
      .select({ id: s.devices.id })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
      .get()?.id ?? null;
  const sub = (fields: Record<string, unknown>) =>
    m.create('subscription', {
      siteId,
      status: 'active',
      contactId: null,
      deviceId: null,
      cycle: 'monthly',
      autoRenew: true,
      remindDays: 7,
      paidWith: 'Joint Visa',
      manageUrl: null,
      notes: null,
      ...fields,
    });

  sub({ name: '4K video streaming', category: 'streaming', costCents: 2299, renewsOn: addDays(today, 9) });
  sub({ name: 'Music family plan', category: 'music', costCents: 1999, renewsOn: addDays(today, 17) });
  sub({
    name: 'Family phone plan',
    category: 'mobile',
    costCents: 14000,
    renewsOn: addDays(today, 4),
    notes: '4 lines. Ask about the autopay discount.',
  });
  sub({ name: 'Cloud photos 2 TB', category: 'cloud_storage', costCents: 999, renewsOn: addDays(today, 22) });
  sub({
    name: 'Cloud drive 100 GB',
    category: 'cloud_storage',
    costCents: 1999,
    cycle: 'yearly',
    renewsOn: addDays(today, 150),
    notes: 'From the old laptop. Photos are on the 2 TB plan now.',
  });
  sub({
    name: 'Offsite NAS backup',
    category: 'backup',
    costCents: 600,
    deviceId: deviceId('nas-01'),
    renewsOn: addDays(today, 12),
  });
  sub({
    name: 'Smart home remote access',
    category: 'smart_home',
    costCents: 6500,
    cycle: 'yearly',
    deviceId: deviceId('ha-green'),
    renewsOn: addDays(today, 5),
    remindDays: 14,
  });
  sub({
    name: 'Family domain name',
    category: 'domain',
    costCents: 1500,
    cycle: 'yearly',
    autoRenew: false,
    renewsOn: addDays(today, 20),
    remindDays: 30,
    notes: 'Used for the family email aliases and the VPN hostname.',
  });
  sub({
    name: 'VPN',
    category: 'vpn',
    status: 'trial',
    costCents: 1299,
    renewsOn: addDays(today, 3),
    remindDays: 5,
    notes: 'Trying it for travel; WireGuard on the firewall may be enough.',
  });
  sub({
    name: 'Router security add-on',
    category: 'software',
    costCents: 6999,
    cycle: 'yearly',
    deviceId: deviceId('old-router'),
    renewsOn: addDays(today, 45),
  });
  sub({
    name: 'Game pass',
    category: 'gaming',
    status: 'cancelled',
    costCents: 1699,
    renewsOn: null,
    paidWith: null,
  });
}
