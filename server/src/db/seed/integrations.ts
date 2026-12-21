/**
 * Demo integrations (Phase 16). Each one holds data as if it had just synced, so the
 * Integrations page shows proposals, drift and live data without a real system to talk to:
 *  - OPNsense, pasted: the plan's LAN, Servers and IoT networks, plus a Lab VLAN, subnet, pool and
 *    reservation the plan doesn't have (proposals), and an "allow IoT to anything" rule the plan's
 *    policy denies (drift);
 *  - Home Assistant, fetched by the pve-01 agent: plan IoT devices matched by name, a new motion
 *    sensor to propose, batteries, a Zigbee mesh and automations (they show in the blast radius);
 *  - NUT, fetched by the pve-01 agent: the rack UPS on line power, read by the power playbook.
 * The responses go through the same masking and parsers as a real sync, and only the normalized
 * data is kept. No credentials: each integration names a credential on the agent host.
 */
import { eq } from 'drizzle-orm';
import {
  linkValue,
  maskBundle,
  matchDevices,
  parseIntegration,
  planMeshLinks,
  type IntegrationBundle,
  type IntegrationKind,
} from '@homenet/shared';
import type { Db } from '../client.js';
import * as s from '../schema/index.js';
import { mutate } from '../../core/mutate.js';
import { integrationPlan } from '../../core/integration-data.js';
import { loadSnapshot } from '../../core/snapshot.js';

const H = 3_600_000;
const SEED_ACTOR = { id: null, name: 'Seed data', role: 'owner' as const };

const OPNSENSE_XML = `<?xml version="1.0"?>
<opnsense>
  <version>24.7.9</version>
  <system><hostname>fw-01</hostname><domain>home.arpa</domain>
    <user><name>root</name><password>$2y$11$demo.hash.not.a.real.one.000000000000000000000000</password></user>
  </system>
  <interfaces>
    <wan><if>igc0</if><descr>WAN</descr><ipaddr>dhcp</ipaddr><enable>1</enable></wan>
    <lan><if>vlan02</if><descr>LAN</descr><ipaddr>10.0.20.1</ipaddr><subnet>24</subnet><enable>1</enable></lan>
    <opt1><if>vlan03</if><descr>SERVERS</descr><ipaddr>10.0.30.1</ipaddr><subnet>24</subnet><enable>1</enable></opt1>
    <opt2><if>vlan04</if><descr>IOT</descr><ipaddr>10.0.40.1</ipaddr><subnet>24</subnet><enable>1</enable></opt2>
    <opt7><if>vlan07</if><descr>LAB</descr><ipaddr>10.0.77.1</ipaddr><subnet>24</subnet><enable>1</enable></opt7>
  </interfaces>
  <vlans>
    <vlan><if>igc1</if><tag>20</tag><descr>LAN</descr><vlanif>vlan02</vlanif></vlan>
    <vlan><if>igc1</if><tag>30</tag><descr>Servers</descr><vlanif>vlan03</vlanif></vlan>
    <vlan><if>igc1</if><tag>40</tag><descr>IoT</descr><vlanif>vlan04</vlanif></vlan>
    <vlan><if>igc1</if><tag>77</tag><descr>Lab</descr><vlanif>vlan07</vlanif></vlan>
  </vlans>
  <dhcpd>
    <opt7><enable>1</enable><range><from>10.0.77.100</from><to>10.0.77.199</to></range>
      <staticmap><mac>aa:bb:cc:77:00:01</mac><ipaddr>10.0.77.10</ipaddr><hostname>lab-box</hostname></staticmap>
    </opt7>
  </dhcpd>
  <filter>
    <rule><type>pass</type><interface>lan</interface><ipprotocol>inet</ipprotocol><descr>LAN out</descr><source><network>lan</network></source><destination><any/></destination></rule>
    <rule><type>pass</type><interface>opt1</interface><ipprotocol>inet</ipprotocol><descr>Servers out</descr><source><network>opt1</network></source><destination><any/></destination></rule>
    <rule><type>pass</type><interface>opt2</interface><ipprotocol>inet</ipprotocol><descr>Allow IoT to anything (temporary)</descr><source><network>opt2</network></source><destination><any/></destination></rule>
    <rule><type>pass</type><interface>opt7</interface><ipprotocol>inet</ipprotocol><descr>Lab out</descr><source><network>opt7</network></source><destination><any/></destination></rule>
  </filter>
</opnsense>`;

const zha = (ieee: string) => [['zha', ieee]];
const HA_BUNDLE: IntegrationBundle = {
  devices: JSON.stringify([
    {
      id: 'coord',
      name: 'Home Assistant Green',
      name_by_user: 'ha-green',
      manufacturer: 'Nabu Casa',
      model: 'ZBT-1 Zigbee coordinator',
      sw_version: '2024.12.4',
      connections: [],
      // The Green is also the Thread border router (OpenThread Border Router add-on).
      identifiers: [...zha('00:12:4b:00:00:00:00:01'), ['otbr', 'ha-green-otbr']],
    },
    {
      id: 'door',
      name: 'sensor-front-door',
      manufacturer: 'Aqara',
      model: 'Door and Window Sensor P2',
      sw_version: '1.0.3',
      via_device_id: 'coord',
      connections: [],
      identifiers: zha('54:ef:44:10:00:00:00:02'),
    },
    {
      id: 'plug',
      name: 'plug-coffee',
      manufacturer: 'IKEA of Sweden',
      model: 'TRETAKT smart plug',
      sw_version: '2.4.4',
      via_device_id: 'coord',
      connections: [],
      identifiers: zha('84:2e:14:00:00:00:00:03'),
    },
    {
      id: 'motion',
      name: 'Hallway motion sensor',
      manufacturer: 'IKEA of Sweden',
      model: 'VALLHORN motion sensor',
      sw_version: '1.0.64',
      via_device_id: 'coord',
      area_id: 'hall',
      connections: [],
      identifiers: zha('84:2e:14:00:00:00:00:04'),
    },
    {
      id: 'lamp',
      name: 'bedroom-lamp',
      manufacturer: 'Signify',
      model: 'Hue White A19',
      sw_version: '1.116.3',
      connections: [],
      identifiers: [['hue', 'lamp-1']],
    },
    {
      id: 'eve',
      name: 'eve-energy-office',
      manufacturer: 'Eve Systems',
      model: 'Eve Energy',
      sw_version: '3.5.0',
      connections: [],
      identifiers: [['matter', 'deviceid_eve']],
    },
    {
      id: 'nanoleaf',
      name: 'nanoleaf-living',
      manufacturer: 'Nanoleaf',
      model: 'Essentials A19',
      sw_version: '4.1.3',
      connections: [],
      identifiers: [['matter', 'deviceid_nanoleaf']],
    },
  ]),
  entities: JSON.stringify([
    { entity_id: 'binary_sensor.front_door', device_id: 'door' },
    { entity_id: 'sensor.front_door_battery', device_id: 'door' },
    { entity_id: 'switch.coffee', device_id: 'plug' },
    { entity_id: 'binary_sensor.hall_motion', device_id: 'motion' },
    { entity_id: 'sensor.hall_motion_battery', device_id: 'motion' },
    { entity_id: 'light.bedroom', device_id: 'lamp' },
  ]),
  areas: JSON.stringify([{ area_id: 'hall', name: 'Upstairs hallway' }]),
  states: JSON.stringify([
    { entity_id: 'binary_sensor.front_door', state: 'off', attributes: {} },
    {
      entity_id: 'sensor.front_door_battery',
      state: '18',
      attributes: { device_class: 'battery', unit_of_measurement: '%' },
    },
    { entity_id: 'switch.coffee', state: 'off', attributes: {} },
    { entity_id: 'binary_sensor.hall_motion', state: 'off', attributes: {} },
    {
      entity_id: 'sensor.hall_motion_battery',
      state: '87',
      attributes: { device_class: 'battery', unit_of_measurement: '%' },
    },
    { entity_id: 'light.bedroom', state: 'on', attributes: {} },
  ]),
  zha: JSON.stringify([
    {
      ieee: '00:12:4b:00:00:00:00:01',
      device_reg_id: 'coord',
      neighbors: [
        { ieee: '84:2e:14:00:00:00:00:03', lqi: 220 },
        { ieee: '00:17:88:01:00:00:00:05', lqi: 150 },
      ],
    },
    // The front door sensor (battery) only hears the bedroom bulb, and faintly: the mesh health
    // checks flag the weak link, the bulb as a chokepoint, and the wall switch that can cut it.
    {
      ieee: '00:17:88:01:00:00:00:05',
      device_reg_id: 'lamp',
      neighbors: [{ ieee: '54:ef:44:10:00:00:00:02', lqi: 62 }],
    },
    {
      ieee: '84:2e:14:00:00:00:00:03',
      device_reg_id: 'plug',
      neighbors: [{ ieee: '84:2e:14:00:00:00:00:04', lqi: 180 }],
    },
  ]),
  // Thread: the border router's /diagnostics and /node, and Matter diagnostics to match the routers.
  // Border router (router id 0) ↔ Nanoleaf (1) ↔ Eve (2): the Eve plug talks through the bulb.
  thread: JSON.stringify([
    {
      ExtAddress: 'f2e1d0c0b0a09001',
      Rloc16: 0x0000,
      Route: {
        RouteData: [
          { RouteId: 1, LinkQualityIn: 3, LinkQualityOut: 3 },
          { RouteId: 2, LinkQualityIn: 0, LinkQualityOut: 0 },
        ],
      },
    },
    {
      ExtAddress: 'aa11bb22cc33dd01',
      Rloc16: 0x0400,
      Route: {
        RouteData: [
          { RouteId: 0, LinkQualityIn: 3, LinkQualityOut: 3 },
          { RouteId: 2, LinkQualityIn: 2, LinkQualityOut: 3 },
        ],
      },
    },
    {
      ExtAddress: 'aa11bb22cc33dd02',
      Rloc16: 0x0800,
      Route: { RouteData: [{ RouteId: 1, LinkQualityIn: 3, LinkQualityOut: 2 }] },
    },
  ]),
  thread_node: JSON.stringify({ ExtAddress: 'f2e1d0c0b0a09001', RouterCount: 3 }),
  matter: JSON.stringify([
    { device_id: 'nanoleaf', ext_address: 'aa11bb22cc33dd01', rloc16: 0x0400 },
    { device_id: 'eve', ext_address: 'aa11bb22cc33dd02', rloc16: 0x0800 },
  ]),
  automations: JSON.stringify([
    {
      entity_id: 'automation.night_mode',
      config: {
        id: 'night',
        alias: 'Night mode',
        triggers: [{ trigger: 'time', at: '23:00' }],
        conditions: [{ condition: 'state', entity_id: 'binary_sensor.front_door', state: 'off' }],
        actions: [{ action: 'light.turn_off', target: { entity_id: 'light.bedroom' } }],
      },
    },
    {
      entity_id: 'automation.coffee',
      config: {
        id: 'coffee',
        alias: 'Coffee at 6:45 on weekdays',
        triggers: [{ trigger: 'time', at: '06:45' }],
        actions: [{ action: 'switch.turn_on', target: { device_id: 'plug' } }],
      },
    },
    {
      entity_id: 'automation.hall_light',
      config: {
        id: 'hall',
        alias: 'Hall light on motion',
        triggers: [{ trigger: 'state', entity_id: 'binary_sensor.hall_motion', to: 'on' }],
        actions: [{ action: 'light.turn_on', target: { entity_id: 'light.bedroom' } }],
      },
    },
  ]),
};

const NUT_UPSC = `[rack-ups]
ups.status: OL
ups.model: Back-UPS Pro 1500
ups.mfr: APC
ups.load: 34
battery.charge: 100
battery.runtime: 1680
input.voltage: 121.0`;

export function seedDemoIntegrations(db: Db, now = Date.now()): void {
  const site = db.select().from(s.sites).get();
  const byName = (name: string) => db.select().from(s.devices).where(eq(s.devices.name, name)).get();
  const fw = byName('fw-01');
  const ha = byName('ha-green');
  const ups = byName('ups-01');
  const agent = db.select().from(s.agents).where(eq(s.agents.name, 'pve-01')).get();
  if (!site || !fw || !ha || !ups) return;

  const ids = mutate(db, { actor: SEED_ACTOR }, (m) => {
    // The power playbook matches a NUT reading to the UPS by this name.
    const upsRow = m.tx.select().from(s.upses).where(eq(s.upses.deviceId, ups.id)).get();
    if (upsRow) m.update('ups', upsRow.id, { nutName: 'rack-ups' });
    const add = (o: Record<string, unknown>) =>
      m.create<{ id: string }>('integration', { siteId: site.id, ...o }).id;
    return {
      opnsense: add({
        kind: 'opnsense',
        name: 'fw-01 (OPNsense)',
        deviceId: fw.id,
        host: '10.0.10.1',
        everyMin: 0,
        notes: 'Pasted from System › Configuration › Backups. Add an agent to sync it on a schedule.',
      }),
      ha: add({
        kind: 'home-assistant',
        name: 'Home Assistant',
        deviceId: ha.id,
        agentId: agent?.id ?? null,
        host: '10.0.40.10',
        port: 8123,
        transport: 'https',
        credentialRef: 'home-assistant',
        everyMin: 60,
      }),
      nut: add({
        kind: 'nut',
        name: 'Rack UPS (NUT)',
        deviceId: ups.id,
        agentId: agent?.id ?? null,
        host: '10.0.30.20',
        transport: 'nut',
        port: 3493,
        credentialRef: 'nut-monitor',
        everyMin: 5,
      }),
    };
  });

  const state = (id: string, kind: IntegrationKind, bundle: IntegrationBundle, source: string, at: number) =>
    db
      .insert(s.integrationState)
      .values({
        integrationId: id,
        lastAttemptAt: new Date(at).toISOString(),
        lastSuccessAt: new Date(at).toISOString(),
        lastStatus: 'ok',
        lastError: null,
        data: parseIntegration(kind, maskBundle(bundle)),
        dataAt: new Date(at).toISOString(),
        dataSource: source,
      })
      .run();
  state(ids.opnsense, 'opnsense', { config: OPNSENSE_XML }, 'pasted', now - 26 * H);
  state(ids.ha, 'home-assistant', HA_BUNDLE, 'agent', now - 20 * 60_000);
  // Fresh enough for the playbook to count it as live.
  state(ids.nut, 'nut', { ups: NUT_UPSC }, 'agent', now - 60_000);
  seedLinkHistory(db, site.id, ha.id, now);
}

/**
 * A week of hourly radio link samples ending at the seeded sync. The front-door sensor's link to
 * the bedroom bulb slides from about LQI 130 to today's 62 (someone moved the bulb's lamp), so the
 * device page shows the slide and Issues flags it; the others hold with a little noise.
 */
function seedLinkHistory(db: Db, siteId: string, haDeviceId: string, now: number): void {
  const data = parseIntegration('home-assistant', maskBundle(HA_BUNDLE));
  const plan = integrationPlan(loadSnapshot(db, siteId));
  const links = planMeshLinks(data, Object.fromEntries(matchDevices(data, plan, haDeviceId)));
  const names = new Map(plan.devices.map((d) => [d.id, d.name]));
  const end = now - 20 * 60_000;
  const rows: Array<typeof s.meshLinkSamples.$inferInsert> = [];
  links.forEach((l, i) => {
    const final = linkValue(l);
    if (final == null) return;
    const pair = [names.get(l.aDeviceId), names.get(l.bDeviceId)].sort().join('|');
    const sliding = pair === 'bedroom-lamp|sensor-front-door';
    for (let h = 7 * 24; h >= 0; h--) {
      const noise = Math.sin(h * 1.7 + i * 3.1) * (l.protocol === 'thread' ? 0 : 6);
      const base = sliding ? final + ((130 - final) * h) / (7 * 24) : final;
      const value = l.protocol === 'zigbee' ? Math.max(0, Math.min(255, Math.round(base + noise))) : base;
      const [a, b] = [l.aDeviceId, l.bDeviceId].sort() as [string, string];
      rows.push({
        siteId,
        aDeviceId: a,
        bDeviceId: b,
        protocol: l.protocol,
        at: new Date(end - h * H).toISOString(),
        value,
      });
    }
  });
  for (let i = 0; i < rows.length; i += 200)
    db.insert(s.meshLinkSamples)
      .values(rows.slice(i, i + 200))
      .run();
}
