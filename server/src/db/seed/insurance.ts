/**
 * Demo for the insurance report: serial numbers and prices on the gear in the closet and a few
 * things around the house, the access points linked to a catalog item (so their replacement cost
 * comes from today's catalog price), and the policy details. Some devices are left without, so
 * the report has something to point out. Receipts aren't seeded: they're files.
 */
import { and, eq } from 'drizzle-orm';
import { INSURANCE_SETTINGS_KEY } from '@homenet/shared';
import type { Mutator } from '../../core/mutate.js';
import * as s from '../schema/index.js';

const DETAILS: Record<string, { serial: string; paid?: number; bought?: string }> = {
  'fw-01': { serial: 'VP2420-DEMO-4821' },
  'nas-01': { serial: '2350SBRDEMO7' },
  'sw-core': { serial: 'CRS310-DEMO-0192', paid: 26900, bought: '2024-03-02' },
  'sw-poe': { serial: 'SG2218P-DEMO-5530', paid: 29900, bought: '2024-03-02' },
  'ups-01': { serial: 'OR1500-DEMO-77A3', paid: 21999, bought: '2023-11-24' },
  'office-desktop': { serial: 'DT-DEMO-ZX91', paid: 149900, bought: '2025-02-14' },
  'living-tv': { serial: 'TV65-DEMO-31QF', paid: 89999, bought: '2024-11-29' },
  'ap-living': { serial: 'U6P-DEMO-1A2B', bought: '2024-03-10' },
  'ap-upstairs': { serial: 'U6P-DEMO-3C4D', bought: '2024-03-10' },
  'cam-driveway': { serial: 'RLC810A-DEMO-9911', paid: 12900, bought: '2025-05-01' },
};

export function seedDemoInsurance(m: Mutator, ctx: { siteId: string }): void {
  const ap = m.tx
    .select({ id: s.catalogItems.id })
    .from(s.catalogItems)
    .where(and(eq(s.catalogItems.packId, 'core.generic'), eq(s.catalogItems.packItemKey, 'ap-wifi6')))
    .get()?.id;
  for (const [name, d] of Object.entries(DETAILS)) {
    const dev = m.tx
      .select({ id: s.devices.id, catalogItemId: s.devices.catalogItemId })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, ctx.siteId), eq(s.devices.name, name)))
      .get();
    if (!dev) continue;
    m.update('device', dev.id, {
      serial: d.serial,
      ...(d.paid != null ? { purchasePriceCents: d.paid } : {}),
      ...(d.bought ? { purchaseDate: d.bought } : {}),
      ...(ap && name.startsWith('ap-') && !dev.catalogItemId ? { catalogItemId: ap } : {}),
    });
  }
  m.tx
    .insert(s.settings)
    .values({
      id: `${ctx.siteId}:${INSURANCE_SETTINGS_KEY}`,
      scope: ctx.siteId,
      key: INSURANCE_SETTINGS_KEY,
      value: {
        holder: 'The Demo household',
        insurer: 'Example Mutual',
        policyNumber: 'HO-DEMO-000000',
        notes: 'A copy of this list is kept with the policy papers.',
      },
      updatedAt: new Date().toISOString(),
    })
    .run();
}
