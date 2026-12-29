/**
 * Demo internet connections for the backup internet planner: FiberNet on the ISP modem, and a
 * planned 5G backup that isn't on the UPS yet and has to be switched over by hand (both show up as
 * recommendations), with a 100 GB monthly allowance.
 */
import { and, eq } from 'drizzle-orm';
import type { Mutator } from '../../core/mutate.js';
import * as s from '../schema/index.js';

export function seedDemoBackupNet(m: Mutator, ctx: { siteId: string; closetId: string }): void {
  const { siteId } = ctx;
  const modem = m.tx
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, 'ISP modem')))
    .get();
  const isp = m.tx
    .select({ id: s.contacts.id })
    .from(s.contacts)
    .where(and(eq(s.contacts.siteId, siteId), eq(s.contacts.kind, 'isp')))
    .get();
  m.create('wan_link', {
    siteId,
    name: 'FiberNet',
    role: 'primary',
    kind: 'fiber',
    contactId: isp?.id ?? null,
    deviceId: modem?.id ?? null,
    downMbps: 1000,
    upMbps: 1000,
    dataCapGb: null,
    usageGb: 450,
    monthlyCostCents: 7000,
    failover: 'automatic',
    notes: null,
  });
  const router5g = m.create<{ id: string }>('device', {
    siteId,
    name: '5g-backup',
    type: 'modem',
    status: 'planned',
    roomId: ctx.closetId,
    vendor: 'Generic',
    model: '5G home internet router',
    powerIdleW: 8,
    powerMaxW: 15,
    tags: ['backup-internet'],
    notes: 'Goes in the closet window for the best signal; plugs into the firewall’s second WAN port.',
  });
  m.create('interface', { deviceId: router5g.id, name: 'LAN1', speedMbps: 1000 });
  m.create('wan_link', {
    siteId,
    name: '5G backup',
    role: 'backup',
    kind: '5g',
    contactId: null,
    deviceId: router5g.id,
    downMbps: 300,
    upMbps: 30,
    dataCapGb: 100,
    usageGb: null,
    monthlyCostCents: 2500,
    failover: 'manual',
    notes: 'Prepaid 5G plan, 100 GB a month. Plug it into igc2 when FiberNet is down.',
  });
}
