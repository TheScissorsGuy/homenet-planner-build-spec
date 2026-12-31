/**
 * Demo advisories. Made up (ids DEMO-…, titles marked "demo advisory") so nothing passes for a real
 * CVE, but shaped to show each case on the demo house:
 *  - RouterOS below the fix: sw-core is affected;
 *  - the U6+ access points: one is past the fix (not listed), one has no firmware recorded (check);
 *  - an exploited camera flaw with no versions, KEV-style: check, under the bell, one dismissed;
 *  - a vendor-wide TP-Link notice: check whether the switches are covered.
 * Rows go straight in (like an import); the service raises the alerts when the app starts.
 */
import { and, eq } from 'drizzle-orm';
import { uuidv7, type AdvisoryInput } from '@homenet/shared';
import type { Mutator } from '../../core/mutate.js';
import * as s from '../schema/index.js';

const DEMO: Array<Omit<AdvisoryInput, 'source' | 'ransomware' | 'dueDate' | 'url'>> = [
  {
    ref: 'DEMO-2026-0001',
    vendor: 'MikroTik',
    product: 'RouterOS',
    title: 'RouterOS web interface flaw (demo advisory)',
    summary: 'A made-up example: a crafted request to the web interface can crash the device.',
    severity: 'high',
    affected: '>= 7.0 < 7.16.2',
    fixed: '7.16.2',
    exploited: false,
    published: '2026-12-10',
    action: 'Update RouterOS to 7.16.2 or later, or turn off the web interface on untrusted VLANs.',
  },
  {
    ref: 'DEMO-2026-0002',
    vendor: 'Ubiquiti Inc.',
    product: 'U6+',
    title: 'U6+ firmware denial of service (demo advisory)',
    summary: 'A made-up example affecting U6+ firmware before 7.0.50.',
    severity: 'medium',
    affected: '< 7.0.50',
    fixed: '7.0.50',
    exploited: false,
    published: '2026-11-02',
    action: 'Update the access point firmware from the UniFi controller.',
  },
  {
    ref: 'DEMO-2026-0003',
    vendor: 'Reolink',
    product: 'RLC-810A',
    title: 'Camera remote code execution (demo advisory)',
    summary: 'A made-up example, listed like a KEV entry: exploited in the wild, no affected versions given.',
    severity: 'critical',
    affected: null,
    fixed: null,
    exploited: true,
    published: '2026-12-18',
    action: "Apply the vendor's latest firmware; keep cameras on the camera VLAN with no internet access.",
  },
  {
    ref: 'DEMO-2026-0004',
    vendor: 'TP-Link',
    product: 'Multiple Products',
    title: 'Management interface weakness in several models (demo advisory)',
    summary: 'A made-up vendor-wide notice that names models only in its own bulletin.',
    severity: 'medium',
    affected: null,
    fixed: null,
    exploited: false,
    published: '2026-10-21',
    action: "Check the vendor's bulletin for your model.",
  },
];

export function seedDemoAdvisories(m: Mutator, ctx: { siteId: string }): void {
  const now = new Date().toISOString();
  const ids = new Map<string, string>();
  for (const a of DEMO) {
    const id = uuidv7();
    ids.set(a.ref, id);
    m.tx
      .insert(s.advisories)
      .values({
        id,
        source: 'demo',
        ransomware: false,
        dueDate: null,
        url: null,
        ...a,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  const cam = m.tx
    .select({ id: s.devices.id })
    .from(s.devices)
    .where(and(eq(s.devices.siteId, ctx.siteId), eq(s.devices.name, 'cam-porch')))
    .get();
  if (cam)
    m.tx
      .insert(s.advisoryDismissals)
      .values({
        id: uuidv7(),
        siteId: ctx.siteId,
        advisoryId: ids.get('DEMO-2026-0003')!,
        deviceId: cam.id,
        reason: 'not_affected',
        note: 'Swapped for the newer hardware revision; not the affected board.',
        createdAt: now,
        updatedAt: now,
      })
      .run();
}
