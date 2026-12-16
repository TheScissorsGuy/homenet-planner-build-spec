/**
 * Demo data for Phase 7: rack accessories, depths and weights, UPS details, surge-only outlets,
 * spares and lifecycle dates. Dates are relative to the day the seed runs so the reminders stay
 * meaningful. Planted findings: ha-green is critical but on a surge-only outlet, patch cords are
 * below their minimum, sw-poe's warranty ends soon and the ISP modem is past vendor support.
 */
import { and, eq } from 'drizzle-orm';
import { addDays, todayIso } from '@homenet/shared';
import * as s from '../schema/index.js';
import type { Mutator } from '../../core/mutate.js';

export function seedDemoPower(m: Mutator, ctx: { siteId: string; rackId: string }): void {
  const { siteId, rackId } = ctx;
  const today = todayIso();
  const id = (name: string) => {
    const d = m.tx
      .select({ id: s.devices.id })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
      .get();
    if (!d) throw new Error(`seed: no device ${name}`);
    return d.id;
  };

  // Depths and weights of what's in the 450 mm closet rack.
  const fit: Array<[string, number, number]> = [
    ['fw-01', 120, 1_300],
    ['sw-core', 200, 1_500],
    ['sw-poe', 250, 3_200],
    ['pp-01', 90, 900],
    ['pve-01', 250, 4_100],
    ['nas-01', 300, 6_800],
    ['ups-01', 430, 17_500],
  ];
  for (const [name, depthMm, weightG] of fit) m.update('device', id(name), { depthMm, weightG });

  const item = (kind: string, rackU: number, label: string | null = null) =>
    m.create('rack_item', { siteId, rackId, kind, label, rackU, rackUnits: 1, rackFace: 'front' });
  item('blank', 12);
  item('cable_manager', 7, 'Horizontal manager');
  item('vent', 3);

  m.create('ups', {
    siteId,
    deviceId: id('ups-01'),
    va: 1500,
    watts: 900,
    batteryWh: 200,
    runtimeTargetMin: 15,
  });

  // UPS-7 and UPS-8 are the surge-only half of the UPS's outlets.
  for (const label of ['UPS-7 (surge)', 'UPS-8 (surge)']) {
    const o = m.tx
      .select({ id: s.outlets.id })
      .from(s.outlets)
      .where(and(eq(s.outlets.siteId, siteId), eq(s.outlets.label, label)))
      .get();
    if (o) m.update('outlet', o.id, { battery: false });
  }
  m.update('device', id('ha-green'), { critical: true });

  // Lifecycle: one warranty ending soon, one device past vendor support, one replacement planned.
  m.update('device', id('sw-poe'), {
    purchaseDate: addDays(today, -1050),
    warrantyUntil: addDays(today, 45),
  });
  m.update('device', id('ISP modem'), {
    purchaseDate: addDays(today, -2400),
    eolDate: addDays(today, -120),
  });
  m.update('device', id('fw-01'), {
    purchaseDate: addDays(today, -700),
    warrantyUntil: addDays(today, 400),
    replaceOn: addDays(today, 500),
  });

  const spare = (
    description: string,
    qty: number,
    minQty: number,
    location: string,
    replaces: string[] = [],
  ) =>
    m.create('spare', {
      siteId,
      description,
      qty,
      minQty,
      location,
      replacesDeviceIds: replaces.map(id),
      notes: null,
    });
  spare('SFP+ 10G SR module', 2, 1, 'Closet bin A', ['sw-core']);
  spare('Cat6 patch cord, 1 ft', 3, 6, 'Closet bin B');
  spare('Raspberry Pi 4 (4 GB) with PSU', 1, 1, 'Office drawer', ['pihole']);
  spare('12 V 3 A power supply', 1, 1, 'Office drawer', ['fw-01']);
}
