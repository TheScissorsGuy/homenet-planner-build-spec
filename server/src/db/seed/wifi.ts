/**
 * Demo data for Phase 8: three SSIDs (trusted, IoT on 2.4 GHz only, an isolated guest network) and
 * channels for the three APs. Planted findings: ap-living and ap-upstairs sit almost on top of each
 * other on the same 5 GHz channel, and ap-upstairs broadcasts Guest without VLAN 60 on its uplink
 * (the same cause as the Phase 2 trunk mismatch; tagging VLAN 60 there fixes both).
 */
import { and, eq } from 'drizzle-orm';
import * as s from '../schema/index.js';
import type { Mutator } from '../../core/mutate.js';

export function seedDemoWifi(m: Mutator, ctx: { siteId: string; vlans: Record<number, string> }): void {
  const { siteId, vlans: V } = ctx;
  const id = (name: string) => {
    const d = m.tx
      .select({ id: s.devices.id })
      .from(s.devices)
      .where(and(eq(s.devices.siteId, siteId), eq(s.devices.name, name)))
      .get();
    if (!d) throw new Error(`seed: no device ${name}`);
    return d.id;
  };
  const aps = ['ap-garage', 'ap-living', 'ap-upstairs'].map(id);

  m.create('ssid', {
    siteId,
    name: 'Home',
    bands: ['2.4', '5'],
    security: 'wpa2_wpa3',
    vlanId: V[20],
    apIds: aps,
    notes: 'Transition mode until the old printer is replaced.',
  });
  m.create('ssid', {
    siteId,
    name: 'Home-IoT',
    bands: ['2.4'],
    security: 'wpa2',
    vlanId: V[40],
    apIds: aps,
    notes: 'Most smart plugs only do 2.4 GHz WPA2.',
  });
  m.create('ssid', {
    siteId,
    name: 'Guest',
    bands: ['2.4', '5'],
    security: 'wpa3',
    vlanId: V[60],
    clientIsolation: true,
    apIds: aps,
  });

  const radios: Array<[string, number, number, number]> = [
    // [ap, 2.4 GHz channel, 5 GHz channel, 5 GHz width]
    ['ap-garage', 11, 149, 80],
    ['ap-living', 1, 36, 80],
    ['ap-upstairs', 6, 36, 80], // right above the living room: co-channel with ap-living
  ];
  for (const [name, ch24, ch5, w5] of radios) {
    const deviceId = id(name);
    m.create('wifi_radio', { siteId, deviceId, band: '2.4', channel: ch24, widthMhz: 20 });
    m.create('wifi_radio', { siteId, deviceId, band: '5', channel: ch5, widthMhz: w5 });
  }
}
