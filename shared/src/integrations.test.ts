import { describe, expect, it } from 'vitest';
import {
  INTEGRATION_DEFS,
  INTEGRATION_KINDS,
  deviceFacts,
  emptyIntegrationData,
  evaluateRules,
  findInterface,
  firewallDrift,
  maskBundle,
  maskJson,
  maskResponse,
  meshQuality,
  planMeshLinks,
  matchDevices,
  monitorDevices,
  portNumber,
  reconcileIntegration,
  withPortRates,
  zIntegrationData,
  type IntegrationData,
  type IntegrationPlan,
  type NRule,
} from './integrations.js';
import { IntegrationParseError, parseIntegration, parseSnmpWalk } from './integration-parsers.js';
import { blastRadius, type BlastInput } from './blast.js';
import { MASKED } from './ops.js';
import { parseXml } from './importers.js';

const emptyPlan = (): IntegrationPlan => ({
  devices: [],
  interfaces: [],
  links: [],
  ips: [],
  iot: [],
  vlans: [],
  subnets: [],
  dhcpRanges: [],
  ssids: [],
  services: [],
  policies: [],
});
const dev = (id: string, name: string, extra: Partial<IntegrationPlan['devices'][number]> = {}) => ({
  id,
  name,
  type: 'other',
  status: 'active',
  hostname: null,
  vendor: null,
  model: null,
  firmware: null,
  serial: null,
  os: null,
  macs: [],
  ...extra,
});

describe('integration definitions', () => {
  it('covers every kind with at least one required request', () => {
    for (const k of INTEGRATION_KINDS) {
      const d = INTEGRATION_DEFS[k];
      expect(d.kind).toBe(k);
      expect(d.requests.some((r) => r.required)).toBe(true);
      expect(d.transports).toContain(d.defaultTransport);
    }
  });
});

describe('masking', () => {
  it('masks secret keys in JSON without breaking its structure', () => {
    const raw = JSON.stringify({
      data: [
        { name: 'Home', x_passphrase: 'hunter22', security: 'wpapsk', x_iapp_key: 'abc123' },
        { entity_picture: '/api/camera_proxy/camera.door?token=abcdef', access_token: 'zzz', battery: 80 },
      ],
      session: { sid: 'q1w2' },
    });
    const out = JSON.parse(maskResponse(raw));
    expect(out.data[0].x_passphrase).toBe(MASKED);
    expect(out.data[0].x_iapp_key).toBe(MASKED);
    expect(out.data[0].security).toBe('wpapsk');
    expect(out.data[1].access_token).toBe(MASKED);
    expect(out.data[1].entity_picture).toContain(`token=${MASKED}`);
    expect(out.data[1].battery).toBe(80);
    expect(out.session).toBe(MASKED);
  });

  it('masks config.xml as text and is idempotent', () => {
    const xml = '<opnsense><system><user><password>$2y$10$abcdefghij</password></user></system></opnsense>';
    const once = maskBundle({ config: xml });
    expect(once.config).not.toContain('abcdefghij');
    expect(maskBundle(once).config).toBe(once.config);
    expect(maskJson({ psk: 1234 })).toEqual({ psk: MASKED });
  });
});

describe('parseXml text', () => {
  it('keeps element text and CDATA', () => {
    const r = parseXml('<a><b>one &amp; two</b><c><![CDATA[x < y]]></c></a>')!;
    expect(r.children[0]!.text).toBe('one & two');
    expect(r.children[1]!.text).toBe('x < y');
  });
});

// ------------------------------------------------------------------------------- Home Assistant

const HA = {
  devices: JSON.stringify([
    {
      id: 'coord',
      name: 'Sonoff Zigbee 3.0 Dongle',
      model: 'Zigbee coordinator',
      manufacturer: 'ITead',
      identifiers: [['zha', '00:12:4b:00:aa:bb:cc:01']],
      connections: [],
      area_id: 'office',
      via_device_id: null,
      entry_type: null,
      disabled_by: null,
    },
    {
      id: 'plug1',
      name: 'Plug',
      name_by_user: 'Kitchen plug',
      manufacturer: 'IKEA',
      model: 'TRADFRI control outlet',
      sw_version: '2.3.089',
      identifiers: [['zha', '00:0d:6f:00:11:22:33:44']],
      connections: [['zigbee', '00:0d:6f:00:11:22:33:44']],
      area_id: 'kitchen',
      via_device_id: 'coord',
      entry_type: null,
      disabled_by: null,
    },
    {
      id: 'sensor1',
      name: 'Door sensor',
      manufacturer: 'Aqara',
      model: 'MCCGQ11LM',
      identifiers: [['zha', '00:15:8d:00:01:02:03:04']],
      connections: [],
      area_id: 'hall',
      via_device_id: 'coord',
      entry_type: null,
      disabled_by: null,
    },
    {
      id: 'shelly',
      name: 'Shelly 1PM',
      manufacturer: 'Shelly',
      model: 'SHSW-PM',
      sw_version: '1.14.0',
      identifiers: [['shelly', 'abc']],
      connections: [['mac', 'C4:5B:BE:01:02:03']],
      area_id: null,
      via_device_id: null,
      entry_type: null,
      disabled_by: null,
    },
    {
      id: 'sun',
      name: 'Sun',
      identifiers: [['sun', 'x']],
      connections: [],
      entry_type: 'service',
      disabled_by: null,
    },
  ]),
  entities: JSON.stringify([
    { entity_id: 'binary_sensor.door', device_id: 'sensor1' },
    { entity_id: 'sensor.door_battery', device_id: 'sensor1' },
    { entity_id: 'switch.kitchen_plug', device_id: 'plug1' },
    { entity_id: 'switch.shelly', device_id: 'shelly' },
  ]),
  areas: JSON.stringify([
    { area_id: 'kitchen', name: 'Kitchen' },
    { area_id: 'hall', name: 'Hall' },
  ]),
  states: JSON.stringify([
    { entity_id: 'binary_sensor.door', state: 'off', attributes: { device_class: 'door' } },
    {
      entity_id: 'sensor.door_battery',
      state: '17',
      attributes: { device_class: 'battery', unit_of_measurement: '%' },
    },
    { entity_id: 'switch.kitchen_plug', state: 'unavailable', attributes: {} },
    { entity_id: 'switch.shelly', state: 'on', attributes: {} },
    { entity_id: 'automation.night', state: 'on', attributes: { friendly_name: 'Night mode' } },
  ]),
  zha: JSON.stringify([
    {
      ieee: '00:12:4b:00:aa:bb:cc:01',
      device_reg_id: 'coord',
      neighbors: [{ ieee: '00:0d:6f:00:11:22:33:44', lqi: 210 }],
    },
    {
      ieee: '00:0d:6f:00:11:22:33:44',
      device_reg_id: 'plug1',
      neighbors: [
        { ieee: '00:12:4b:00:aa:bb:cc:01', lqi: 200 },
        { ieee: '00:15:8d:00:01:02:03:04', lqi: 90 },
      ],
    },
  ]),
  automations: JSON.stringify([
    {
      entity_id: 'automation.night',
      config: {
        alias: 'Night mode',
        trigger: [{ platform: 'device', device_id: 'sensor1' }],
        action: [{ service: 'switch.turn_off', target: { entity_id: 'switch.kitchen_plug' } }],
      },
    },
  ]),
};

describe('Home Assistant', () => {
  const d = parseIntegration('home-assistant', HA);
  it('reads devices, protocols, hubs and areas, skipping service entries', () => {
    expect(d.devices.map((x) => x.key).sort()).toEqual(['ha:coord', 'ha:plug1', 'ha:sensor1', 'ha:shelly']);
    const plug = d.devices.find((x) => x.key === 'ha:plug1')!;
    expect(plug.name).toBe('Kitchen plug');
    expect(plug.iot).toEqual({ protocol: 'zigbee', parentKey: 'ha:coord', integration: 'Home Assistant' });
    expect(plug.online).toBe(false);
    expect(plug.area).toBe('Kitchen');
    expect(d.devices.find((x) => x.key === 'ha:coord')!.type).toBe('iot_hub');
    expect(d.devices.find((x) => x.key === 'ha:shelly')!.mac).toBe('c4:5b:be:01:02:03');
    expect(d.devices.find((x) => x.key === 'ha:shelly')!.iot?.protocol).toBe('wifi');
  });
  it('reads batteries, mesh links and automation device references', () => {
    expect(d.batteries).toEqual([{ deviceKey: 'ha:sensor1', entityId: 'sensor.door_battery', pct: 17 }]);
    expect(d.links).toHaveLength(2);
    expect(d.links.find((l) => [l.aKey, l.bKey].includes('ha:sensor1'))!.lqi).toBe(90);
    expect(d.automations).toEqual([
      { id: 'automation.night', name: 'Night mode', deviceKeys: ['ha:sensor1', 'ha:plug1'], enabled: true },
    ]);
  });
  it('needs the device registry', () => {
    expect(() => parseIntegration('home-assistant', {})).toThrow(IntegrationParseError);
  });
});

describe('Home Assistant Z-Wave and Thread mesh', () => {
  const dev = (id: string, domain: string, value: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    identifiers: [[domain, value]],
    connections: [],
    via_device_id: null,
    entry_type: null,
    disabled_by: null,
    ...extra,
  });
  const bundle = {
    devices: JSON.stringify([
      dev('zstick', 'zwave_js', '3245146787-1', { model: 'Z-Stick 7 controller' }),
      dev('lock', 'zwave_js', '3245146787-5-881:1:2'),
      dev('dimmer', 'zwave_js', '3245146787-7'),
      dev('siren', 'zwave_js', '3245146787-9'),
      dev('br', 'otbr', 'otbr-entry'),
      dev('eve', 'matter', 'deviceid_1-2-MatterNodeDevice'),
      dev('nanoleaf', 'matter', 'deviceid_1-3-MatterNodeDevice'),
      dev('sensor', 'matter', 'deviceid_1-4-MatterNodeDevice'),
    ]),
    zwave: JSON.stringify({
      controller_node_id: 1,
      nodes: [
        // Direct to the controller.
        { device_id: 'dimmer', lwr: { repeaters: [], rssi: -58, repeater_rssi: [] } },
        // Through the dimmer, given as a device id; its own hop RSSI is "not available" (127).
        { device_id: 'lock', lwr: { repeaters: ['dimmer'], rssi: -66, repeater_rssi: [127] } },
        // A repeater given as a node id, and a node with no route yet.
        { node_id: 9, lwr: { repeaters: [7], rssi: -70, repeater_rssi: [-61] } },
        { device_id: 'zstick', lwr: null },
      ],
    }),
    thread: JSON.stringify([
      {
        ExtAddress: '1a2b3c4d5e6f7081',
        Rloc16: 0x5c00,
        Route: {
          RouteData: [
            { RouteId: 23, LinkQualityIn: 3, LinkQualityOut: 3, RouteCost: 0 },
            { RouteId: 41, LinkQualityIn: 2, LinkQualityOut: 3, RouteCost: 1 },
            { RouteId: 60, LinkQualityIn: 0, LinkQualityOut: 0, RouteCost: 2 },
          ],
        },
        ChildTable: [],
      },
      {
        ExtAddress: 'AA:BB:CC:DD:EE:FF:00:11',
        Rloc16: '0xa400',
        Route: { RouteData: [{ RouteId: 23, LinkQualityIn: 3, LinkQualityOut: 2 }] },
        ChildTable: [{ ChildId: 1, Timeout: 240 }],
      },
      { ExtAddress: '0000000000000099', Rloc16: 0xf000, Route: { RouteData: [] } },
    ]),
    thread_node: JSON.stringify({ ExtAddress: '1a2b3c4d5e6f7081', Rloc16: 23552 }),
    matter: JSON.stringify([
      { device_id: 'nanoleaf', network_type: 'thread', mac_address: 'aa:bb:cc:dd:ee:ff:00:11' },
      { device_id: 'sensor', network_type: 'thread', rloc16: 0xa401 },
      { device_id: 'eve', network_type: 'wifi', mac_address: 'c4:5b:be:01:02:03' },
    ]),
  };
  const d = parseIntegration('home-assistant', bundle);
  const link = (a: string, b: string) =>
    d.links.find((l) => [l.aKey, l.bKey].sort().join() === [`ha:${a}`, `ha:${b}`].sort().join());

  it('turns Z-Wave routes into hops: node → repeaters → controller', () => {
    const z = d.links.filter((l) => l.protocol === 'zwave');
    expect(z).toHaveLength(3);
    expect(link('dimmer', 'zstick')).toMatchObject({ protocol: 'zwave', rssi: -58, source: 'mesh' });
    // lock → dimmer (RSSI not available) and dimmer → zstick (already there, kept once).
    expect(link('lock', 'dimmer')).toMatchObject({ rssi: null });
    expect(link('siren', 'dimmer')).toMatchObject({ rssi: -61 });
    expect(d.notes.some((x) => x.includes('Z-Wave routes: 1 node'))).toBe(false);
  });

  it('turns Thread diagnostics into router links and children, matched via Matter and the border router', () => {
    const th = d.links.filter((l) => l.protocol === 'thread');
    // br ↔ nanoleaf (router 41 is 0xa400 >> 10), sensor → nanoleaf as a child; router 60 has no link quality.
    expect(link('br', 'nanoleaf')).toMatchObject({ protocol: 'thread', lq: 2 });
    expect(link('sensor', 'nanoleaf')).toMatchObject({ protocol: 'thread' });
    expect(th).toHaveLength(2);
    expect(d.notes.some((x) => x.startsWith('Thread: 1 router(s) not matched'))).toBe(true);
  });

  it('labels quality per protocol', () => {
    expect(meshQuality({ lqi: 210 })).toBe('LQI 210');
    expect(meshQuality({ rssi: -58 })).toBe('-58 dBm');
    expect(meshQuality({ lq: 2 })).toBe('LQ 2/3');
    expect(meshQuality({})).toBeNull();
  });

  it('keeps only links whose both ends are plan devices, once per pair', () => {
    const m = (id: string) => ({ deviceId: id, name: id, by: 'name' as const });
    const matches = { 'ha:dimmer': m('D'), 'ha:zstick': m('Z'), 'ha:lock': m('L') };
    const seen = new Set<string>();
    const links = planMeshLinks(d, matches as never, seen);
    expect(links).toEqual([
      expect.objectContaining({
        aDeviceId: 'D',
        bDeviceId: 'Z',
        protocol: 'zwave',
        quality: '-58 dBm',
        rssi: -58,
      }),
      expect.objectContaining({
        aDeviceId: 'L',
        bDeviceId: 'D',
        protocol: 'zwave',
        quality: null,
        rssi: null,
      }),
    ]);
    // A second integration reporting the same pair adds nothing.
    expect(planMeshLinks(d, matches as never, seen)).toEqual([]);
  });

  it('tags ZHA links as Zigbee', () => {
    expect(parseIntegration('home-assistant', HA).links.every((l) => l.protocol === 'zigbee')).toBe(true);
  });
});

// ------------------------------------------------------------------------------- OPNsense / pfSense

const CONFIG_XML = `<?xml version="1.0"?>
<opnsense>
  <version>24.7</version>
  <system><hostname>fw</hostname><domain>home.arpa</domain></system>
  <interfaces>
    <wan><if>igb0</if><ipaddr>dhcp</ipaddr><enable>1</enable></wan>
    <lan><if>igb1</if><descr>LAN</descr><ipaddr>192.168.1.1</ipaddr><subnet>24</subnet><enable>1</enable></lan>
    <opt1><if>vlan01</if><descr>IOT</descr><ipaddr>192.168.30.1</ipaddr><subnet>24</subnet><enable>1</enable></opt1>
    <opt2><if>vlan02</if><descr>GUEST</descr><ipaddr>192.168.50.1</ipaddr><subnet>24</subnet><enable>1</enable></opt2>
  </interfaces>
  <vlans>
    <vlan><if>igb1</if><tag>30</tag><descr>IoT</descr><vlanif>vlan01</vlanif></vlan>
    <vlan><if>igb1</if><tag>50</tag><descr>Guest</descr><vlanif>vlan02</vlanif></vlan>
  </vlans>
  <dhcpd>
    <lan><enable>1</enable><range><from>192.168.1.100</from><to>192.168.1.199</to></range>
      <staticmap><mac>aa:bb:cc:00:00:01</mac><ipaddr>192.168.1.10</ipaddr><hostname>nas</hostname></staticmap>
      <staticmap><mac>aa:bb:cc:00:00:99</mac><ipaddr>192.168.1.20</ipaddr><hostname>printer</hostname></staticmap>
    </lan>
    <opt1><enable>1</enable><range><from>192.168.30.50</from><to>192.168.30.250</to></range></opt1>
  </dhcpd>
  <filter>
    <rule><type>pass</type><interface>lan</interface><ipprotocol>inet</ipprotocol><descr>Default allow LAN to any rule</descr><source><network>lan</network></source><destination><any/></destination></rule>
    <rule><type>pass</type><interface>opt1</interface><ipprotocol>inet</ipprotocol><descr>IoT to anything</descr><source><network>opt1</network></source><destination><any/></destination></rule>
    <rule><type>block</type><interface>opt2</interface><ipprotocol>inet</ipprotocol><descr>Guest no LAN</descr><source><any/></source><destination><network>lan</network></destination></rule>
    <rule><type>pass</type><interface>opt2</interface><ipprotocol>inet</ipprotocol><protocol>tcp</protocol><descr>Guest to printer</descr><source><any/></source><destination><address>192.168.1.20</address><port>631</port></destination></rule>
    <rule><type>pass</type><interface>opt2</interface><ipprotocol>inet</ipprotocol><descr>Guest out</descr><source><any/></source><destination><address>!RFC1918</address></destination><disabled>1</disabled></rule>
  </filter>
</opnsense>`;

describe('OPNsense / pfSense config.xml', () => {
  const d = parseIntegration('opnsense', { config: CONFIG_XML });
  it('reads interfaces, VLAN tags, subnets and DHCP', () => {
    expect(d.source.hostname).toBe('fw.home.arpa');
    const iot = d.networks.find((x) => x.iface === 'opt1')!;
    expect(iot).toMatchObject({ vid: 30, cidr: '192.168.30.0/24', gateway: '192.168.30.1', name: 'IOT' });
    expect(iot.dhcp).toEqual([{ start: '192.168.30.50', end: '192.168.30.250' }]);
    expect(d.networks.find((x) => x.iface === 'lan')).toMatchObject({ vid: null, cidr: '192.168.1.0/24' });
    expect(d.networks.find((x) => x.iface === 'wan')!.wan).toBe(true);
    expect(d.reservations).toHaveLength(2);
  });
  it('reads rules with their ends, ports and disabled flag', () => {
    expect(d.rules).toHaveLength(5);
    expect(d.rules[3]!.destination).toEqual({ kind: 'addr', value: '192.168.1.20', not: false, port: '631' });
    expect(d.rules[4]!.disabled).toBe(true);
    expect(d.rules[4]!.destination.kind).toBe('alias');
  });
  it('reads Kea pools and reservations', () => {
    const kea = `<opnsense><interfaces><lan><if>igb1</if><ipaddr>10.0.0.1</ipaddr><subnet>24</subnet></lan></interfaces>
      <OPNsense><Kea><dhcp4><subnets><subnet4 uuid="u1"><subnet>10.0.0.0/24</subnet><pools>10.0.0.100-10.0.0.150</pools></subnet4></subnets>
      <reservations><reservation uuid="r1"><subnet>u1</subnet><ip_address>10.0.0.5</ip_address><hw_address>00:11:22:33:44:55</hw_address><hostname>pi</hostname></reservation></reservations></dhcp4></Kea></OPNsense></opnsense>`;
    const k = parseIntegration('opnsense', { config: kea });
    expect(k.networks[0]!.dhcp).toEqual([{ start: '10.0.0.100', end: '10.0.0.150' }]);
    expect(k.reservations).toEqual([{ mac: '00:11:22:33:44:55', ip: '10.0.0.5', hostname: 'pi' }]);
  });
  it('rejects something that is not config.xml', () => {
    expect(() => parseIntegration('pfsense', { config: '<html></html>' })).toThrow(/config.xml/);
  });
});

// ------------------------------------------------------------------------------- firewall drift

describe('firewall rules vs the plan', () => {
  const d = parseIntegration('opnsense', { config: CONFIG_XML });
  const plan: IntegrationPlan = {
    ...emptyPlan(),
    vlans: [
      { id: 'v1', vid: 1, name: 'Trusted' },
      { id: 'v30', vid: 30, name: 'IoT' },
      { id: 'v50', vid: 50, name: 'Guest' },
    ],
    subnets: [
      { id: 's1', vlanId: 'v1', cidr: '192.168.1.0/24', gateway: '192.168.1.1' },
      { id: 's30', vlanId: 'v30', cidr: '192.168.30.0/24', gateway: '192.168.30.1' },
      { id: 's50', vlanId: 'v50', cidr: '192.168.50.0/24', gateway: '192.168.50.1' },
    ],
    policies: [
      { srcVlanId: 'v1', dstVlanId: 'v30', action: 'allow', ports: [] },
      { srcVlanId: 'v30', dstVlanId: 'v1', action: 'deny', ports: [] },
      { srcVlanId: 'v50', dstVlanId: 'v1', action: 'deny', ports: [] },
      { srcVlanId: 'v1', dstVlanId: 'v50', action: 'limited', ports: ['443/tcp'] },
    ],
  };
  const map = new Map(d.networks.filter((n) => n.iface && n.cidr).map((n) => [n.iface!, n.cidr!]));
  it('evaluates first match, ignoring disabled rules', () => {
    const v = evaluateRules(
      d.rules,
      { iface: 'opt2', cidr: '192.168.50.0/24' },
      { iface: 'lan', cidr: '192.168.1.0/24' },
      map,
    );
    expect(v.action).toBe('block');
    expect(v.rule!.description).toBe('Guest no LAN');
    const none = evaluateRules(
      d.rules,
      { iface: 'opt2', cidr: '192.168.50.0/24' },
      { iface: 'opt1', cidr: '192.168.30.0/24' },
      map,
    );
    expect(none.action).toBe('none');
    expect(none.unknown).toBe(false);
  });
  it('flags rules that break the plan policy', () => {
    const drift = firewallDrift(d, plan, 'fw');
    const msgs = drift.map((x) => x.message);
    expect(msgs.find((m) => m.startsWith('IoT → Trusted'))).toContain('passes everything');
    expect(msgs.find((m) => m.startsWith('Trusted → Guest'))).toContain('passes everything');
    expect(msgs.some((m) => m.startsWith('Guest → Trusted'))).toBe(false);
    expect(msgs.some((m) => m.startsWith('Trusted → IoT'))).toBe(false);
  });
  it('handles floating rules and port-limited passes', () => {
    const r = (o: Partial<NRule>): NRule => ({
      order: 0,
      ifaces: ['opt1'],
      floating: false,
      action: 'pass',
      protocol: 'tcp',
      source: { kind: 'any', value: '', not: false, port: '' },
      destination: { kind: 'any', value: '', not: false, port: '' },
      disabled: false,
      description: '',
      quick: true,
      ...o,
    });
    const rules = [
      r({
        order: 0,
        floating: true,
        quick: true,
        ifaces: ['opt1', 'opt2'],
        action: 'block',
        destination: { kind: 'net', value: 'lan', not: false, port: '' },
      }),
      r({ order: 1, destination: { kind: 'net', value: 'lan', not: false, port: '53' }, protocol: 'udp' }),
    ];
    const m = new Map([['lan', '192.168.1.0/24']]);
    expect(
      evaluateRules(rules, { iface: 'opt1', cidr: null }, { iface: 'lan', cidr: '192.168.1.0/24' }, m).action,
    ).toBe('block');
    const v = evaluateRules(
      rules.slice(1),
      { iface: 'opt1', cidr: null },
      { iface: 'lan', cidr: '192.168.1.0/24' },
      m,
    );
    expect(v).toMatchObject({ action: 'pass', ports: ['53/udp'] });
    const alias = [r({ destination: { kind: 'alias', value: 'Servers', not: false, port: '' } })];
    expect(
      evaluateRules(alias, { iface: 'opt1', cidr: null }, { iface: 'lan', cidr: '192.168.1.0/24' }, m),
    ).toMatchObject({ action: 'none', unknown: true });
  });
});

// ------------------------------------------------------------------------------- UniFi / Omada

const UNIFI = {
  devices: JSON.stringify({
    meta: { rc: 'ok' },
    data: [
      {
        mac: 'f0:9f:c2:00:00:01',
        name: 'UDM Pro',
        type: 'udm',
        model: 'UDMPRO',
        version: '4.0.6',
        ip: '192.168.1.1',
        state: 1,
        port_table: [{ port_idx: 1, name: 'Port 1', up: true, speed: 1000, rx_bytes: 100, tx_bytes: 200 }],
      },
      {
        mac: 'f0:9f:c2:00:00:02',
        name: 'Core switch',
        type: 'usw',
        model: 'US24P250',
        version: '6.6.61',
        ip: '192.168.1.2',
        state: 1,
        uplink: { uplink_mac: 'f0:9f:c2:00:00:01', uplink_remote_port: 1, port_idx: 25, type: 'wire' },
      },
      {
        mac: 'f0:9f:c2:00:00:03',
        name: 'AP Office',
        type: 'uap',
        model: 'U6LR',
        version: '6.6.55',
        ip: '192.168.1.3',
        state: 0,
        uplink: { uplink_mac: 'f0:9f:c2:00:00:02', uplink_remote_port: 7, type: 'wire' },
      },
    ],
  }),
  networks: JSON.stringify({
    data: [
      {
        _id: 'n1',
        name: 'Default',
        purpose: 'corporate',
        ip_subnet: '192.168.1.1/24',
        dhcpd_enabled: true,
        dhcpd_start: '192.168.1.100',
        dhcpd_stop: '192.168.1.254',
      },
      {
        _id: 'n2',
        name: 'IoT',
        purpose: 'corporate',
        vlan_enabled: true,
        vlan: 30,
        ip_subnet: '192.168.30.1/24',
        dhcpd_enabled: true,
        dhcpd_start: '192.168.30.10',
        dhcpd_stop: '192.168.30.200',
      },
      { _id: 'w', name: 'WAN', purpose: 'wan' },
    ],
  }),
  wlans: JSON.stringify({
    data: [
      {
        name: 'Home',
        security: 'wpapsk',
        wpa3_support: true,
        wpa3_transition: true,
        x_passphrase: 'secret',
        networkconf_id: 'n1',
        wlan_bands: ['2g', '5g'],
      },
      { name: 'Things', security: 'wpapsk', networkconf_id: 'n2', wlan_band: '2g' },
    ],
  }),
  clients: JSON.stringify({
    data: [
      {
        mac: 'aa:bb:cc:00:00:01',
        ip: '192.168.1.10',
        hostname: 'nas',
        is_wired: true,
        sw_mac: 'f0:9f:c2:00:00:02',
        sw_port: 5,
      },
      {
        mac: 'aa:bb:cc:00:00:02',
        ip: '192.168.1.50',
        hostname: 'phone',
        is_wired: false,
        ap_mac: 'f0:9f:c2:00:00:03',
      },
    ],
  }),
};

describe('UniFi', () => {
  const d = parseIntegration('unifi', UNIFI);
  it('reads devices, uplinks and port tables', () => {
    expect(d.devices.map((x) => x.type)).toEqual(['router', 'switch', 'access_point']);
    expect(d.devices[2]!.online).toBe(false);
    expect(d.links).toEqual([
      {
        aKey: 'unifi:f0:9f:c2:00:00:02',
        aPort: 'Port 25',
        bKey: 'unifi:f0:9f:c2:00:00:01',
        bPort: 'Port 1',
        source: 'uplink',
        lqi: null,
        wireless: false,
      },
      {
        aKey: 'unifi:f0:9f:c2:00:00:03',
        aPort: null,
        bKey: 'unifi:f0:9f:c2:00:00:02',
        bPort: 'Port 7',
        source: 'uplink',
        lqi: null,
        wireless: false,
      },
    ]);
    expect(d.ports[0]).toMatchObject({ name: 'Port 1', up: true, speedMbps: 1000 });
  });
  it('reads networks (not the WAN), Wi-Fi and clients', () => {
    expect(d.networks.map((n) => [n.name, n.vid, n.cidr])).toEqual([
      ['Default', null, '192.168.1.0/24'],
      ['IoT', 30, '192.168.30.0/24'],
    ]);
    expect(d.ssids[0]).toMatchObject({ name: 'Home', security: 'wpa2_wpa3', bands: ['2.4', '5'], vid: null });
    expect(d.ssids[1]).toMatchObject({ name: 'Things', vid: 30, bands: ['2.4'] });
    expect(d.clients[0]).toMatchObject({
      seenOnKey: 'unifi:f0:9f:c2:00:00:02',
      seenOnPort: 'Port 5',
      wireless: false,
    });
    expect(d.clients[1]).toMatchObject({
      seenOnKey: 'unifi:f0:9f:c2:00:00:03',
      seenOnPort: null,
      wireless: true,
    });
  });
});

describe('Omada', () => {
  it('reads devices, uplinks, networks and clients', () => {
    const d = parseIntegration('omada', {
      devices: JSON.stringify({
        errorCode: 0,
        result: [
          {
            mac: '50-91-E3-00-00-01',
            name: 'ER605',
            type: 'gateway',
            model: 'ER605',
            firmwareVersion: '2.2.3',
            status: 1,
          },
          {
            mac: '50-91-E3-00-00-02',
            name: 'SG2008P',
            type: 'switch',
            uplinkDeviceMac: '50-91-E3-00-00-01',
            uplinkDevicePort: 2,
            status: 1,
          },
        ],
      }),
      networks: JSON.stringify({
        errorCode: 0,
        result: {
          data: [
            {
              id: 'x',
              name: 'Cameras',
              vlan: 40,
              gatewaySubnet: '10.0.40.1/24',
              dhcpSettings: { enable: true, ipaddrStart: '10.0.40.10', ipaddrEnd: '10.0.40.99' },
            },
          ],
        },
      }),
      clients: JSON.stringify({
        errorCode: 0,
        result: {
          data: [
            {
              mac: 'AA-BB-CC-00-00-05',
              ip: '10.0.40.11',
              name: 'cam1',
              wireless: false,
              switchMac: '50-91-E3-00-00-02',
              port: 3,
            },
          ],
        },
      }),
    });
    expect(d.devices[1]!.type).toBe('switch');
    expect(d.links[0]).toMatchObject({
      aKey: 'omada:50:91:e3:00:00:02',
      bKey: 'omada:50:91:e3:00:00:01',
      bPort: 'Port 2',
    });
    expect(d.networks[0]).toMatchObject({
      vid: 40,
      cidr: '10.0.40.0/24',
      dhcp: [{ start: '10.0.40.10', end: '10.0.40.99' }],
    });
    expect(d.clients[0]).toMatchObject({ mac: 'aa:bb:cc:00:00:05', seenOnPort: 'Port 3' });
  });
});

// ------------------------------------------------------------------------------- Proxmox / Docker

describe('Proxmox', () => {
  it('turns VMs and containers into services with MAC and VLAN', () => {
    const d = parseIntegration('proxmox', {
      nodes: JSON.stringify({ data: [{ node: 'pve-01', status: 'online' }] }),
      resources: JSON.stringify({
        data: [
          {
            id: 'qemu/100',
            type: 'qemu',
            vmid: 100,
            name: 'opnsense',
            node: 'pve-01',
            status: 'running',
            maxcpu: 2,
            maxmem: 4294967296,
          },
          { id: 'lxc/101', type: 'lxc', vmid: 101, name: 'pihole', node: 'pve-01', status: 'stopped' },
          { id: 'storage/x', type: 'storage' },
          { id: 'qemu/9000', type: 'qemu', vmid: 9000, name: 'tpl', node: 'pve-01', template: 1 },
        ],
      }),
      configs: JSON.stringify({ 'qemu/100': { net0: 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr0,tag=20' } }),
    });
    expect(d.services).toHaveLength(3);
    expect(d.services[0]).toMatchObject({
      key: 'pve:100',
      kind: 'vm',
      hostKey: 'pve-node:pve-01',
      status: 'running',
      mac: 'bc:24:11:aa:bb:cc',
      vlan: 20,
      cpu: 2,
    });
    expect(d.services[1]).toMatchObject({ kind: 'container', status: 'stopped' });
    expect(d.services[2]!.status).toBe('template');
    expect(d.devices[0]).toMatchObject({ key: 'pve-node:pve-01', type: 'hypervisor', self: true });
  });
});

describe('Docker', () => {
  it('groups containers by Compose project with published ports', () => {
    const d = parseIntegration('docker', {
      containers: JSON.stringify([
        {
          Id: 'abc',
          Names: ['/jellyfin'],
          Image: 'jellyfin/jellyfin:10.9.7',
          State: 'running',
          Ports: [
            { PrivatePort: 8096, PublicPort: 8096, Type: 'tcp' },
            { PrivatePort: 8096, PublicPort: 8096, Type: 'tcp', IP: '::' },
          ],
          Labels: { 'com.docker.compose.project': 'media' },
        },
        {
          Id: 'def',
          Names: ['/watchtower'],
          Image: 'containrrr/watchtower:latest',
          State: 'exited',
          Ports: [],
          Labels: {},
        },
      ]),
      info: JSON.stringify({ Name: 'nas', ServerVersion: '27.1.1' }),
    });
    expect(d.services.map((x) => x.key)).toEqual(['compose:media', 'docker:jellyfin', 'docker:watchtower']);
    expect(d.services[1]).toMatchObject({
      parentKey: 'compose:media',
      version: '10.9.7',
      ports: [{ port: 8096, protocol: 'tcp' }],
    });
    expect(d.services[2]).toMatchObject({ version: null, parentKey: null, status: 'exited' });
    expect(d.source).toMatchObject({ hostname: 'nas', version: '27.1.1' });
  });
});

// ------------------------------------------------------------------------------- SNMP

const WALK = JSON.stringify({
  '1.3.6.1.2.1.1.5.0': 'sw-core',
  '1.3.6.1.2.1.1.1.0': 'MikroTik RouterOS 7.15',
  '1.0.8802.1.1.2.1.3.2.0': 'hex:4c5e0c000001',
  '1.3.6.1.2.1.2.2.1.2.1': 'ether1',
  '1.3.6.1.2.1.2.2.1.2.2': 'ether2',
  '1.3.6.1.2.1.2.2.1.2.3': 'bridge',
  '1.3.6.1.2.1.2.2.1.3.1': 6,
  '1.3.6.1.2.1.2.2.1.3.2': 6,
  '1.3.6.1.2.1.2.2.1.3.3': 209,
  '1.3.6.1.2.1.2.2.1.8.1': 1,
  '1.3.6.1.2.1.2.2.1.8.2': 2,
  '1.3.6.1.2.1.2.2.1.14.1': 3,
  '1.3.6.1.2.1.31.1.1.1.1.1': 'ether1',
  '1.3.6.1.2.1.31.1.1.1.1.2': 'ether2',
  '1.3.6.1.2.1.31.1.1.1.6.1': 1000000,
  '1.3.6.1.2.1.31.1.1.1.10.1': 5000000,
  '1.3.6.1.2.1.31.1.1.1.15.1': 1000,
  '1.3.6.1.2.1.31.1.1.1.18.1': 'uplink fw',
  '1.0.8802.1.1.2.1.3.7.1.3.1': 'ether1',
  '1.0.8802.1.1.2.1.4.1.1.4.0.1.1': 4,
  '1.0.8802.1.1.2.1.4.1.1.5.0.1.1': 'hex:001122334455',
  '1.0.8802.1.1.2.1.4.1.1.6.0.1.1': 5,
  '1.0.8802.1.1.2.1.4.1.1.7.0.1.1': 'igb1',
  '1.0.8802.1.1.2.1.4.1.1.9.0.1.1': 'fw.home.arpa',
  '1.3.6.1.2.1.17.1.4.1.2.2': 2,
  '1.3.6.1.2.1.17.4.3.1.2.170.187.204.0.0.1': 2,
});

describe('SNMP', () => {
  const d = parseIntegration('snmp', { walk: WALK });
  it('reads ports (not the bridge interface), counters and status', () => {
    expect(d.devices[0]).toMatchObject({
      key: 'snmp:self',
      name: 'sw-core',
      self: true,
      mac: '4c:5e:0c:00:00:01',
    });
    expect(d.ports.map((p) => p.name)).toEqual(['ether1', 'ether2']);
    expect(d.ports[0]).toMatchObject({
      up: true,
      speedMbps: 1000,
      inOctets: 1000000,
      inErrors: 3,
      alias: 'uplink fw',
    });
    expect(d.ports[1]!.up).toBe(false);
  });
  it('turns LLDP neighbours into links and the MAC table into "seen on"', () => {
    expect(d.links).toEqual([
      {
        aKey: 'snmp:self',
        aPort: 'ether1',
        bKey: 'lldp:00:11:22:33:44:55',
        bPort: 'igb1',
        source: 'lldp',
        lqi: null,
        wireless: false,
      },
    ]);
    expect(d.devices[1]).toMatchObject({ name: 'fw.home.arpa', hostname: 'fw', mac: '00:11:22:33:44:55' });
    expect(d.clients).toEqual([
      {
        mac: 'aa:bb:cc:00:00:01',
        ip: null,
        hostname: null,
        seenOnKey: 'snmp:self',
        seenOnPort: 'ether2',
        wireless: false,
      },
    ]);
  });
  it('reads snmpwalk -On text too', () => {
    const w = parseSnmpWalk(
      '.1.3.6.1.2.1.1.5.0 = STRING: "sw"\n.1.3.6.1.2.1.2.2.1.8.1 = INTEGER: up(1)\n.1.3.6.1.2.1.1.3.0 = Timeticks: (12345) 0:02:03.45\n.1.3.6.1.2.1.2.2.1.6.1 = Hex-STRING: 00 11 22 33 44 55',
    );
    expect(w.get('1.3.6.1.2.1.1.5.0')).toBe('sw');
    expect(w.get('1.3.6.1.2.1.2.2.1.8.1')).toBe(1);
    expect(w.get('1.3.6.1.2.1.1.3.0')).toBe(12345);
    expect(w.get('1.3.6.1.2.1.2.2.1.6.1')).toBe('hex:001122334455');
  });
  it('computes port rates from two syncs and ignores counter resets', () => {
    const prev = d.ports;
    const cur = d.ports.map((p) => ({ ...p, inOctets: (p.inOctets ?? 0) + 1_250_000, outOctets: 0 }));
    const r = withPortRates(cur, prev, 10);
    expect(r[0]!.inBps).toBe(1_000_000);
    expect(r[0]!.outBps).toBeNull();
  });
});

// ------------------------------------------------------------------------------- DNS, NUT, Kuma

describe('Pi-hole and AdGuard', () => {
  it('reads Pi-hole v6 clients with blocked counts and MACs', () => {
    const d = parseIntegration('pihole', {
      clients: JSON.stringify({
        clients: [
          { ip: '192.168.1.10', name: 'nas.lan', count: 5000 },
          { ip: '192.168.30.20', name: '', count: 900 },
        ],
      }),
      blocked: JSON.stringify({ clients: [{ ip: '192.168.30.20', name: '', count: 400 }] }),
      summary: JSON.stringify({ queries: { total: 6000, blocked: 450 } }),
      network: JSON.stringify({
        devices: [{ hwaddr: 'aa:bb:cc:00:00:30', ips: [{ ip: '192.168.30.20', name: 'tv' }] }],
      }),
    });
    expect(d.dns).toEqual({
      total: 6000,
      blocked: 450,
      clients: [
        { ip: '192.168.1.10', mac: null, name: 'nas.lan', queries: 5000, blocked: 0 },
        { ip: '192.168.30.20', mac: 'aa:bb:cc:00:00:30', name: 'tv', queries: 900, blocked: 400 },
      ],
    });
    expect(d.clients[0]!.mac).toBe('aa:bb:cc:00:00:30');
  });
  it('reads AdGuard Home top clients and names', () => {
    const d = parseIntegration('adguard', {
      stats: JSON.stringify({
        num_dns_queries: 100,
        num_blocked_filtering: 7,
        top_clients: [{ '192.168.1.10': 60 }, { '192.168.1.11': 40 }],
      }),
      clients: JSON.stringify({
        clients: [{ name: 'NAS', ids: ['192.168.1.10', 'aa:bb:cc:00:00:01'] }],
        auto_clients: [{ ip: '192.168.1.11', name: 'laptop' }],
      }),
    });
    expect(d.dns!.clients).toEqual([
      { ip: '192.168.1.10', mac: 'aa:bb:cc:00:00:01', name: 'NAS', queries: 60, blocked: null },
      { ip: '192.168.1.11', mac: null, name: 'laptop', queries: 40, blocked: null },
    ]);
  });
});

describe('NUT and Uptime Kuma', () => {
  it('reads upsc text and agent JSON', () => {
    const t = parseIntegration('nut', {
      ups: 'battery.charge: 87\nbattery.runtime: 1520\nups.load: 23\nups.status: OB DISCHRG\nups.model: Back-UPS 1500\nups.mfr: APC\n',
    });
    expect(t.ups[0]).toMatchObject({
      name: 'Back-UPS 1500',
      status: 'OB DISCHRG',
      chargePct: 87,
      runtimeSec: 1520,
      loadPct: 23,
      vendor: 'APC',
    });
    const j = parseIntegration('nut', {
      ups: JSON.stringify({
        rack: { 'ups.status': 'OL', 'battery.charge': '100' },
        desk: { 'ups.status': 'OL CHRG' },
      }),
    });
    expect(j.ups.map((u) => u.name)).toEqual(['rack', 'desk']);
    const many = parseIntegration('nut', {
      ups: '[rack]\nups.status: OL\n[desk]\nups.status: OB\nbattery.charge: 40',
    });
    expect(many.ups.map((u) => [u.name, u.status, u.chargePct])).toEqual([
      ['rack', 'OL', null],
      ['desk', 'OB', 40],
    ]);
    expect(() => parseIntegration('nut', { ups: 'hello' })).toThrow(/ups.status/);
  });
  it('reads Kuma metrics', () => {
    const d = parseIntegration('uptime-kuma', {
      metrics: [
        '# HELP monitor_status Monitor Status (1 = UP, 0= DOWN, 2= PENDING, 3= MAINTENANCE)',
        'monitor_status{monitor_name="NAS UI",monitor_type="http",monitor_url="https://nas.home.arpa:5001",monitor_hostname="null",monitor_port="null"} 1',
        'monitor_response_time{monitor_name="NAS UI",monitor_type="http",monitor_url="https://nas.home.arpa:5001",monitor_hostname="null",monitor_port="null"} 34',
        'monitor_cert_days_remaining{monitor_name="NAS UI",monitor_type="http",monitor_url="https://nas.home.arpa:5001",monitor_hostname="null",monitor_port="null"} 12',
        'monitor_status{monitor_name="Printer",monitor_type="ping",monitor_url="https://",monitor_hostname="192.168.1.20",monitor_port="null"} 0',
      ].join('\n'),
    });
    expect(d.monitors).toEqual([
      {
        name: 'NAS UI',
        type: 'http',
        target: 'https://nas.home.arpa:5001',
        status: 'up',
        rttMs: 34,
        certDays: 12,
      },
      { name: 'Printer', type: 'ping', target: '192.168.1.20', status: 'down', rttMs: null, certDays: null },
    ]);
  });
});

// ------------------------------------------------------------------------------- reconcile

describe('reconcile against the plan', () => {
  const plan: IntegrationPlan = {
    ...emptyPlan(),
    devices: [
      dev('d-gw', 'gw', { type: 'router', macs: ['f0:9f:c2:00:00:01'], firmware: '4.0.5' }),
      dev('d-sw', 'sw-core', { type: 'switch' }),
      dev('d-nas', 'nas', { type: 'nas', macs: ['aa:bb:cc:00:00:01'], critical: true }),
      dev('d-pve', 'pve-01', { type: 'hypervisor' }),
      dev('d-old', 'old', { status: 'retired', macs: ['f0:9f:c2:00:00:03'] }),
    ],
    interfaces: [
      { id: 'i-gw1', deviceId: 'd-gw', name: 'Port 1', mac: null },
      { id: 'i-sw25', deviceId: 'd-sw', name: 'sfp25', mac: null },
      { id: 'i-sw5', deviceId: 'd-sw', name: 'ge-0/0/5', mac: null },
      { id: 'i-nas', deviceId: 'd-nas', name: 'eth0', mac: null },
    ],
    ips: [{ deviceId: 'd-sw', address: '192.168.1.2', dnsName: null, kind: 'static' }],
    vlans: [{ id: 'v1', vid: 1, name: 'Default' }],
    subnets: [{ id: 's1', vlanId: 'v1', cidr: '192.168.1.0/24', gateway: '192.168.1.1' }],
    dhcpRanges: [{ subnetId: 's1', start: '192.168.1.100', end: '192.168.1.200' }],
    ssids: [{ name: 'Home', vlanId: 'v1', security: 'wpa3' }],
    services: [
      {
        id: 'svc-old',
        name: 'legacy-vm',
        kind: 'vm',
        hostDeviceId: 'd-pve',
        parentServiceId: null,
        version: null,
      },
    ],
  };

  it('matches by MAC, then IP, then name, and the integration’s own device', () => {
    const m = matchDevices(
      { devices: [{ ...parseIntegration('snmp', { walk: WALK }).devices[0]!, mac: null }] },
      plan,
      'd-sw',
    );
    expect(m.get('snmp:self')).toMatchObject({ deviceId: 'd-sw', by: 'self' });
    const u = parseIntegration('unifi', UNIFI);
    const um = matchDevices(u, plan);
    expect(um.get('unifi:f0:9f:c2:00:00:01')!.by).toBe('mac');
    expect(um.get('unifi:f0:9f:c2:00:00:02')!.by).toBe('ip');
  });

  it('proposes device updates, links, VLANs, subnets and Wi-Fi from UniFi', () => {
    const u = parseIntegration('unifi', UNIFI);
    const r = reconcileIntegration(u, plan, { integrationKind: 'unifi', label: 'UniFi' });
    const byId = new Map(r.proposals.map((p) => [p.id, p]));
    const gw = byId.get('device.update:d-gw')!;
    expect(gw.detail).toContain('firmware 4.0.5 → 4.0.6');
    // The retired AP still on the controller is a warning on its update.
    expect(byId.get('device.update:d-old')!.warnings[0]).toMatch(/retired/);
    // Switch uplink: sw-core sfp25 ↔ gw Port 1, port names matched by number.
    const link = byId.get('link.create:d-gw|d-sw')!;
    expect(link.payload).toMatchObject({
      a: { deviceId: 'd-sw' },
      aPort: 'Port 25',
      b: { deviceId: 'd-gw' },
      bPort: 'Port 1',
    });
    expect(findInterface(plan.interfaces, 'd-sw', 'Port 25')!.id).toBe('i-sw25');
    // Wired client NAS on switch port 5.
    expect(byId.get('link.create:d-nas|d-sw')!.payload).toMatchObject({ bPort: 'Port 5' });
    expect(byId.get('vlan.create:30')!.payload).toEqual({ kind: 'vlan.create', vid: 30, name: 'IoT' });
    const sub = byId.get('subnet.create:192.168.30.0/24')!;
    expect(sub.needs).toEqual(['vlan.create:30']);
    expect(byId.get('dhcp.create:192.168.30.0/24:192.168.30.10-192.168.30.200')!.needs).toEqual([
      'subnet.create:192.168.30.0/24',
    ]);
    expect(byId.get('ssid.create:Things')!.needs).toEqual(['vlan.create:30']);
    // Drift: plan DHCP range differs; Home is WPA3-only in the plan.
    expect(r.drift.some((x) => x.area === 'dhcp' && x.message.includes('192.168.1.100–192.168.1.254'))).toBe(
      true,
    );
    expect(r.drift.some((x) => x.id === 'ssid.sec:Home')).toBe(true);
  });

  it('proposes new devices with unique names and IoT details with hubs', () => {
    const ha = parseIntegration('home-assistant', HA);
    const r = reconcileIntegration(
      ha,
      { ...plan, devices: [...plan.devices, dev('d-x', 'Kitchen plug')] },
      { integrationKind: 'home-assistant', label: 'Home Assistant' },
    );
    const create = r.proposals.filter((p) => p.kind === 'device.create');
    // "Kitchen plug" matches the plan device of that name; the rest are new.
    expect(create.map((p) => (p.payload as { name: string }).name).sort()).toEqual([
      'Door sensor',
      'Shelly 1PM',
      'Sonoff Zigbee 3.0 Dongle',
    ]);
    expect(r.matches['ha:plug1']).toMatchObject({ deviceId: 'd-x', by: 'name' });
    const iot = r.proposals.find((p) => p.id === 'iot.update:ha:sensor1')!;
    expect(iot.needs.sort()).toEqual(['device.create:ha:coord', 'device.create:ha:sensor1']);
    const plug = r.proposals.find((p) => p.id === 'iot.update:ha:plug1')!;
    expect(plug.payload).toMatchObject({
      device: { deviceId: 'd-x' },
      parent: { proposalId: 'device.create:ha:coord' },
    });
  });

  it('proposes services under their host and reports plan services the host lacks', () => {
    const d = parseIntegration('proxmox', {
      nodes: JSON.stringify({ data: [{ node: 'pve-01', status: 'online' }] }),
      resources: JSON.stringify({
        data: [
          { id: 'qemu/100', type: 'qemu', vmid: 100, name: 'opnsense', node: 'pve-01', status: 'running' },
        ],
      }),
    });
    const r = reconcileIntegration(d, plan, { integrationKind: 'proxmox', label: 'Proxmox' });
    const svc = r.proposals.find((p) => p.kind === 'service.create')!;
    expect(svc.payload).toMatchObject({ name: 'opnsense', serviceKind: 'vm', host: { deviceId: 'd-pve' } });
    expect(r.drift.find((x) => x.area === 'service')!.message).toContain('legacy-vm');
  });

  it('proposes reservations and flags conflicts from a firewall', () => {
    const fw = parseIntegration('opnsense', { config: CONFIG_XML });
    const r = reconcileIntegration(fw, plan, { integrationKind: 'opnsense', label: 'fw' });
    const res = r.proposals.filter((p) => p.kind === 'ip.create');
    expect(res.map((p) => p.payload)).toEqual([
      {
        kind: 'ip.create',
        address: '192.168.1.10',
        device: { deviceId: 'd-nas' },
        mac: 'aa:bb:cc:00:00:01',
        dnsName: 'nas',
        ipKind: 'reservation',
      },
      {
        kind: 'ip.create',
        address: '192.168.1.20',
        device: null,
        mac: 'aa:bb:cc:00:00:99',
        dnsName: 'printer',
        ipKind: 'reservation',
      },
    ]);
    expect(res[1]!.suggested).toBe(false);
    expect(r.drift.some((x) => x.id === 'vlan.missing:30')).toBe(true);
  });

  it('flags critical devices nobody monitors, and down monitors', () => {
    const k = parseIntegration('uptime-kuma', {
      metrics: 'monitor_status{monitor_name="GW",monitor_type="ping",monitor_hostname="gw"} 0',
    });
    const r = reconcileIntegration(k, plan, { integrationKind: 'uptime-kuma', label: 'Kuma' });
    expect(r.drift.map((x) => x.id).sort()).toEqual(['monitor.down:GW', 'monitor.none:d-nas']);
    expect(monitorDevices(k.monitors[0]!, plan)).toEqual(['d-gw']);
  });

  it('produces live facts for a device', () => {
    const ha = parseIntegration('home-assistant', HA);
    const p2 = { ...plan, devices: [...plan.devices, dev('d-door', 'Door sensor')] };
    const r = reconcileIntegration(ha, p2, { integrationKind: 'home-assistant', label: 'HA' });
    const f = deviceFacts('d-door', ha, r.matches, p2, {
      integrationId: 'i1',
      integrationName: 'HA',
      kind: 'home-assistant',
      at: null,
    })!;
    expect(f.batteryPct).toBe(17);
    expect(f.automations).toEqual([{ id: 'automation.night', name: 'Night mode', enabled: true }]);
    expect(f.mesh).toEqual([
      {
        peerKey: 'ha:plug1',
        peerName: 'Kitchen plug',
        peerDeviceId: null,
        protocol: 'zigbee',
        lqi: 90,
        quality: 'LQI 90',
      },
    ]);
    expect(
      deviceFacts('d-pve', ha, r.matches, p2, {
        integrationId: 'i1',
        integrationName: 'HA',
        kind: 'x',
        at: null,
      }),
    ).toBeNull();
  });

  it('validates data from extensions', () => {
    const ok = zIntegrationData.safeParse({ devices: [{ key: 'k', name: 'n' }] });
    expect(ok.success).toBe(true);
    expect(zIntegrationData.safeParse({ devices: [{ key: '', name: 'n' }] }).success).toBe(false);
    const empty: IntegrationData = emptyIntegrationData();
    expect(reconcileIntegration(empty, plan, { integrationKind: 'x', label: 'x' }).proposals).toEqual([]);
    expect(portNumber('GigabitEthernet1/0/12')).toBe(12);
  });
});

// ------------------------------------------------------------------------------- blast radius

describe('blast radius', () => {
  const input: BlastInput = {
    devices: [
      { id: 'modem', name: 'modem', type: 'modem', status: 'active' },
      { id: 'fw', name: 'fw', type: 'firewall', status: 'active' },
      { id: 'sw', name: 'sw', type: 'switch', status: 'active' },
      { id: 'ap', name: 'ap', type: 'access_point', status: 'active' },
      { id: 'nas', name: 'nas', type: 'nas', status: 'active' },
      { id: 'ups', name: 'ups', type: 'ups', status: 'active' },
      { id: 'hub', name: 'hub', type: 'iot_hub', status: 'active' },
      { id: 'bulb', name: 'bulb', type: 'iot_device', status: 'active' },
    ],
    interfaces: ['modem', 'fw', 'fw2', 'sw', 'sw2', 'sw3', 'sw4', 'ap', 'nas', 'hub'].map((x) => ({
      id: `i-${x}`,
      deviceId: x.replace(/\d$/, ''),
    })),
    links: [
      { aInterfaceId: 'i-modem', bInterfaceId: 'i-fw' },
      { aInterfaceId: 'i-fw2', bInterfaceId: 'i-sw' },
      { aInterfaceId: 'i-sw2', bInterfaceId: 'i-ap' },
      { aInterfaceId: 'i-sw3', bInterfaceId: 'i-nas' },
      { aInterfaceId: 'i-sw4', bInterfaceId: 'i-hub' },
    ],
    power: [
      { sourceDeviceId: 'ups', deviceId: 'sw' },
      { sourceDeviceId: 'ups', deviceId: 'fw' },
    ],
    iot: [{ deviceId: 'bulb', parentDeviceId: 'hub' }],
    services: [
      { id: 'pve', name: 'docker', hostDeviceId: 'nas', parentServiceId: null },
      { id: 'jf', name: 'jellyfin', hostDeviceId: null, parentServiceId: 'pve' },
      { id: 'ha', name: 'home-assistant', hostDeviceId: null, parentServiceId: null },
    ],
    deps: [{ serviceId: 'ha', dependsOnServiceId: 'jf', kind: 'requires' }],
    automations: [{ id: 'a1', name: 'Lights at dusk', source: 'Home Assistant', deviceIds: ['bulb'] }],
  };
  it('follows the network, power, hubs, services and automations', () => {
    const r = blastRadius(input, 'sw');
    expect(r.devices.map((d) => [d.id, d.reasons])).toEqual([
      ['ap', ['network']],
      ['bulb', ['hub']],
      ['hub', ['network']],
      ['nas', ['network']],
    ]);
    expect(r.services.map((s) => [s.name, s.reason])).toEqual([
      ['docker', 'host'],
      ['home-assistant', 'dependency'],
      ['jellyfin', 'parent'],
    ]);
    expect(r.automations).toEqual([
      { id: 'a1', name: 'Lights at dusk', source: 'Home Assistant', devices: ['bulb'] },
    ]);
  });
  it('a UPS takes down what it powers and what sits behind that', () => {
    const r = blastRadius(input, 'ups');
    const ids = r.devices.map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining(['fw', 'sw', 'nas', 'ap', 'hub', 'bulb']));
    expect(r.devices.find((d) => d.id === 'sw')!.reasons).toContain('power');
  });
  it('the only edge device takes everything with it', () => {
    expect(blastRadius(input, 'modem').devices).toHaveLength(6);
    expect(
      blastRadius({ ...input, devices: input.devices.filter((d) => !['modem', 'fw'].includes(d.id)) }, 'sw')
        .noEdge,
    ).toBe(true);
  });
});
