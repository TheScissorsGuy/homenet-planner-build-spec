/**
 * Demo data: a two-floor house (drawn on the floor plan, see plan.ts) with a network closet rack, ~28 devices, ports, cables,
 * nested services with dependencies, VLANs with a policy matrix, subnets, DHCP pools, IPs, switch
 * port VLANs, access profiles, outlets and IoT pairing. A few realistic mistakes are left in on
 * purpose (a trunk missing a VLAN, a static IP inside a DHCP pool, a cloud-only thermostat on the
 * no-internet VLAN) so the lint engine has something to show.
 * Written through mutate() so it's audited and searchable exactly like user edits.
 */
import {
  POLICY_TEMPLATE,
  VLAN_TEMPLATE,
  type Device,
  type DeviceType,
  type InterfaceInput,
  type VlanRole,
} from '@homenet/shared';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../client.js';
import { mutate, type Mutator } from '../../core/mutate.js';
import { putSetting } from '../../modules/misc.js';
import { BANDWIDTH_SETTINGS_KEY, DEFAULT_BANDWIDTH_SETTINGS } from '../../modules/bandwidth.js';
import { seedDemoPlan } from './plan.js';
import { seedDemoPower } from './power.js';
import { seedDemoVpn } from './vpn.js';
import { seedDemoWifi } from './wifi.js';
import { seedDemoSecurity } from './security.js';
import { seedDemoDocs } from './docs.js';
import { seedDemoBackupNet } from './backupnet.js';
import { seedDemoSubscriptions } from './subscriptions.js';
import { seedDemoDeals } from './deals.js';
import { seedDemoInsurance } from './insurance.js';
import { seedDemoFamilyReports } from './familyreports.js';
import { seedDemoAdvisories } from './advisories.js';
import { seedDemoHistory } from './history.js';
import { seedDemoAgents } from './agents.js';
import { seedDemoOps } from './ops.js';
import { seedDemoIntegrations } from './integrations.js';
import { seedDemoConnect } from './connect.js';
import { seedDemoSurvey } from './survey.js';
import * as s from '../schema/index.js';

const SEED_ACTOR = { id: null, name: 'Seed data', role: 'owner' as const };
const FT = 304.8; // mm per foot

export function seedMinimal(db: Db): void {
  mutate(db, { actor: SEED_ACTOR }, (m) => {
    const site = m.create<{ id: string }>('site', { name: 'Home' });
    m.create('floor', {
      siteId: site.id,
      name: 'Ground floor',
      level: 0,
      elevationMm: 0,
      ceilingHeightMm: 2440,
    });
  });
  putSetting(db, 'global', 'display', {
    units: 'imperial',
    currency: 'USD',
    energyPricePerKwh: 0.15,
    theme: 'dark',
  });
}

const ports = (prefix: string, n: number, o: Partial<InterfaceInput> = {}, start = 1): InterfaceInput[] =>
  Array.from({ length: n }, (_, i) => ({
    name: `${prefix}${i + start}`,
    media: 'rj45',
    speedMbps: 1000,
    poeCapable: false,
    poeStandard: 'none',
    mode: 'access',
    ...o,
  }));

export function seedDemo(db: Db): void {
  putSetting(db, 'global', 'display', {
    units: 'imperial',
    currency: 'USD',
    energyPricePerKwh: 0.15,
    theme: 'dark',
  });

  mutate(db, { actor: SEED_ACTOR }, (m) => {
    const site = m.create<{ id: string }>('site', {
      name: 'Home',
      address: '42 Example Lane',
      timezone: 'America/Chicago',
      domain: 'home.arpa',
      notes: 'Demo site created on first run. Rename or delete it once you add your own.',
    });
    const siteId = site.id;

    // ---- floors & rooms ----
    const ground = m.create<{ id: string }>('floor', {
      siteId,
      name: 'Ground floor',
      level: 0,
      elevationMm: 0,
      ceilingHeightMm: 2740,
    });
    const upstairs = m.create<{ id: string }>('floor', {
      siteId,
      name: 'Upstairs',
      level: 1,
      elevationMm: 3050,
      ceilingHeightMm: 2440,
    });
    const room = (floorId: string, name: string, kind = 'room') =>
      m.create<{ id: string }>('room', { siteId, floorId, name, kind }).id;
    const R = {
      closet: room(ground.id, 'Network closet', 'closet'),
      living: room(ground.id, 'Living room'),
      kitchen: room(ground.id, 'Kitchen'),
      office: room(ground.id, 'Office'),
      garage: room(ground.id, 'Garage', 'garage'),
      porch: room(ground.id, 'Front porch', 'outdoor'),
      primary: room(upstairs.id, 'Primary bedroom'),
      bed2: room(upstairs.id, 'Bedroom 2'),
      hall: room(upstairs.id, 'Upstairs hallway', 'hallway'),
    };
    const rack = m.create<{ id: string }>('rack', {
      siteId,
      roomId: R.closet,
      name: 'Closet rack',
      uHeight: 12,
      depthMm: 450,
      maxWeightG: 60_000,
      notes: '12U wall-mount, 450 mm deep',
    });

    // ---- VLANs, subnets, DHCP pools, policy matrix (the §7.3 starter template) ----
    const subnetOf: Record<number, string> = {};
    const V: Record<number, string> = {};
    const byRole = new Map<VlanRole, string>();
    for (const t of VLAN_TEMPLATE) {
      const v = m.create<{ id: string }>('vlan', { siteId, ...t });
      V[t.vid] = v.id;
      byRole.set(t.role, v.id);
      subnetOf[t.vid] = m.create<{ id: string }>('subnet', {
        siteId,
        vlanId: v.id,
        cidr: `10.0.${t.vid}.0/24`,
        family: 4,
        gateway: `10.0.${t.vid}.1`,
        // Pi-hole for everyone except guests, who get the firewall's resolver. The DMZ is handed
        // Pi-hole but the policy blocks it (a Core Services finding).
        dns: t.vid === 60 ? ['10.0.60.1'] : [`10.0.30.53`],
        ntp: [`10.0.${t.vid}.1`],
      }).id;
    }
    // IPv6 is being rolled out on the Servers VLAN first (ULA), so the readiness checklist has a mix.
    const v6Servers = m.create<{ id: string }>('subnet', {
      siteId,
      vlanId: V[30],
      cidr: 'fd42:4e:7a00:30::/64',
      family: 6,
      gateway: 'fd42:4e:7a00:30::1',
      dns: ['fd42:4e:7a00:30::53'],
      notes: 'ULA for internal services; GUA prefix from the ISP is dynamic.',
    }).id;
    const pool = (vid: number, start: number, end: number) =>
      m.create('dhcp_range', {
        subnetId: subnetOf[vid],
        start: `10.0.${vid}.${start}`,
        end: `10.0.${vid}.${end}`,
      });
    pool(20, 55, 199); // the office printer's static .60 sits inside this pool (deliberate lint finding)
    pool(40, 100, 250);
    pool(41, 100, 250);
    pool(60, 10, 250);
    for (const [from, to, action, ports] of POLICY_TEMPLATE) {
      m.create('firewall_policy', {
        siteId,
        srcVlanId: byRole.get(from),
        dstVlanId: byRole.get(to),
        action,
        ports,
        notes: 'Starter template',
      });
    }

    // ---- devices ----
    const dev = (
      name: string,
      type: DeviceType,
      o: Partial<Device> & { ports?: InterfaceInput[]; ip?: [number, number] } = {},
    ): { device: Device; port: (name: string) => string } => {
      const { ports: ifaces = [], ip, ...rest } = o;
      const device = m.create<Device>('device', { siteId, name, type, status: 'active', ...rest });
      const ids = new Map<string, string>();
      ifaces.forEach((p, i) =>
        ids.set(p.name, m.create<{ id: string }>('interface', { ...p, deviceId: device.id, sort: i }).id),
      );
      if (ip) {
        m.create('ip_assignment', {
          siteId,
          subnetId: subnetOf[ip[0]],
          deviceId: device.id,
          interfaceId: ifaces[0] ? ids.get(ifaces[0].name) : null,
          address: `10.0.${ip[0]}.${ip[1]}`,
          kind: 'static',
          dnsName: device.hostname ? `${device.hostname}.home.arpa` : null,
        });
      }
      return {
        device,
        port: (n) => {
          const id = ids.get(n);
          if (!id) throw new Error(`seed: ${name} has no port ${n}`);
          return id;
        },
      };
    };
    const inRack = (u: number, units = 1) => ({
      roomId: R.closet,
      rackId: rack.id,
      rackU: u,
      rackUnits: units,
      rackFace: 'front' as const,
    });

    const modem = dev('ISP modem', 'modem', {
      vendor: 'Arris',
      model: 'SURFboard S33',
      roomId: R.closet,
      powerIdleW: 9,
      powerMaxW: 12,
      ports: ports('eth', 1, { speedMbps: 2500 }),
      notes: 'Owned, not rented. ISP account details are in Docs → Contacts.',
      lights: [
        { light: 'Online', looks: 'solid white', means: 'Connected to the provider', ok: true },
        { light: 'Online', looks: 'blinking white', means: 'Still connecting; give it 5 minutes', ok: false },
        {
          light: 'Online',
          looks: 'off',
          means: 'No internet from the provider: restart once, then call them',
          ok: false,
        },
      ],
    });
    const fw = dev('fw-01', 'firewall', {
      ...inRack(11),
      vendor: 'Protectli',
      model: 'VP2420',
      hostname: 'fw-01',
      os: 'OPNsense 25.7',
      powerIdleW: 8,
      powerMaxW: 15,
      purchaseDate: '2024-03-02',
      purchasePriceCents: 33900,
      warrantyUntil: '2026-03-02',
      credentialRef: 'Vaultwarden: fw-01 admin',
      lights: [
        { light: 'Power', looks: 'solid blue', means: 'On', ok: true },
        { light: 'Power', looks: 'off', means: 'No power: check the plug on the battery backup', ok: false },
      ],
      tags: ['core'],
      ports: [
        {
          name: 'igc0 (WAN)',
          media: 'rj45',
          speedMbps: 2500,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'routed',
        },
        {
          name: 'igc1 (LAN)',
          media: 'rj45',
          speedMbps: 2500,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'trunk',
        },
        ...ports('igc', 2, { speedMbps: 2500 }, 2),
      ],
      ip: [10, 1],
    });
    const core = dev('sw-core', 'switch', {
      ...inRack(10),
      vendor: 'MikroTik',
      model: 'CRS310-8G+2S+IN',
      hostname: 'sw-core',
      os: 'RouterOS 7.16',
      powerIdleW: 12,
      powerMaxW: 21,
      purchaseDate: '2024-03-02',
      credentialRef: 'Vaultwarden: sw-core',
      tags: ['core'],
      ports: [
        ...ports('ether', 8, { speedMbps: 2500, mode: 'trunk' }),
        {
          name: 'sfp-plus1',
          media: 'sfp_plus',
          speedMbps: 10000,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'trunk',
        },
        {
          name: 'sfp-plus2',
          media: 'sfp_plus',
          speedMbps: 10000,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'trunk',
        },
      ],
      ip: [10, 2],
    });
    const poe = dev('sw-poe', 'switch', {
      ...inRack(9),
      vendor: 'TP-Link',
      model: 'TL-SG2218P',
      hostname: 'sw-poe',
      powerIdleW: 18,
      powerMaxW: 190,
      poeBudgetW: 150,
      tags: ['poe'],
      ports: [
        ...ports('port', 16, { poeCapable: true, poeStandard: 'at' }),
        {
          name: 'sfp17',
          media: 'sfp',
          speedMbps: 1000,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'trunk',
        },
        {
          name: 'sfp18',
          media: 'sfp',
          speedMbps: 1000,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'trunk',
        },
      ],
      ip: [10, 3],
    });
    const pp = dev('pp-01', 'patch_panel', {
      ...inRack(8),
      vendor: 'Generic',
      model: '24-port Cat6 keystone panel',
      ports: ports('', 24, { speedMbps: null }).map((p, i) => ({
        ...p,
        name: String(i + 1).padStart(2, '0'),
      })),
    });
    const pve = dev('pve-01', 'hypervisor', {
      ...inRack(6, 1),
      vendor: 'Minisforum',
      model: 'MS-01',
      hostname: 'pve-01',
      os: 'Proxmox VE 8.3',
      serial: 'MS01-DEMO-0001',
      powerIdleW: 25,
      powerMaxW: 90,
      purchaseDate: '2024-06-18',
      purchasePriceCents: 67900,
      tags: ['homelab'],
      ports: [
        {
          name: 'enp2s0f0np0',
          media: 'sfp_plus',
          speedMbps: 10000,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'trunk',
        },
        {
          name: 'enp87s0',
          media: 'rj45',
          speedMbps: 2500,
          poeCapable: false,
          poeStandard: 'none',
          mode: 'access',
        },
      ],
      ip: [30, 10],
    });
    const nas = dev('nas-01', 'nas', {
      ...inRack(4, 2),
      vendor: 'Synology',
      model: 'DS923+',
      hostname: 'nas-01',
      os: 'DSM 7.2',
      powerIdleW: 32,
      powerMaxW: 60,
      purchaseDate: '2023-11-24',
      purchasePriceCents: 59999,
      warrantyUntil: '2026-11-24',
      ports: ports('LAN ', 2),
      ip: [30, 20],
    });
    const ups = dev('ups-01', 'ups', {
      ...inRack(1, 2),
      vendor: 'CyberPower',
      model: 'OR1500LCDRM1U',
      powerIdleW: 15,
      powerMaxW: 15,
      purchaseDate: '2023-11-24',
      eolDate: '2028-11-24',
      ports: [{ name: 'USB', media: 'usb', poeCapable: false, poeStandard: 'none', mode: 'none' }],
    });
    const pihole = dev('pihole', 'sbc', {
      roomId: R.closet,
      vendor: 'Raspberry Pi',
      model: 'Raspberry Pi 4 Model B 4GB',
      hostname: 'pihole',
      os: 'Raspberry Pi OS Lite (bookworm)',
      powerIdleW: 3,
      powerMaxW: 6,
      tags: ['dns'],
      ports: ports('eth', 1, { speedMbps: 1000 }, 0),
      ip: [30, 53],
    });
    const ha = dev('ha-green', 'iot_hub', {
      roomId: R.closet,
      vendor: 'Home Assistant',
      model: 'Home Assistant Green',
      hostname: 'homeassistant',
      powerIdleW: 2,
      powerMaxW: 5,
      tags: ['iot', 'zigbee-coordinator'],
      ports: ports('eth', 1, {}, 0),
      ip: [40, 10],
    });
    const ap = (name: string, roomId: string, hostIp: number, status: Device['status'] = 'active') =>
      dev(name, 'access_point', {
        roomId,
        status,
        vendor: 'Ubiquiti',
        model: 'U6+',
        hostname: name,
        powerIdleW: 6,
        powerMaxW: 9,
        poeClass: 4,
        poeDrawW: 9,
        tags: ['wifi'],
        lights: [
          { light: 'Ring', looks: 'solid blue', means: 'Working', ok: true },
          {
            light: 'Ring',
            looks: 'flashing white',
            means: 'Starting up or lost its cable: check the cable to sw-poe',
            ok: false,
          },
        ],
        ports: ports('eth', 1, { poeCapable: true, poeStandard: 'at' }, 0),
        ...(status === 'active' ? { ip: [10, hostIp] as [number, number] } : {}),
      });
    const apLiving = ap('ap-living', R.living, 21);
    const apHall = ap('ap-upstairs', R.hall, 22);
    const apGarage = ap('ap-garage', R.garage, 23, 'planned');
    const cam = (name: string, roomId: string, hostIp: number) =>
      dev(name, 'camera', {
        roomId,
        vendor: 'Reolink',
        model: 'RLC-810A',
        hostname: name,
        powerMaxW: 6.5,
        poeClass: 3,
        poeDrawW: 6.5,
        tags: ['camera'],
        ports: ports('eth', 1, { speedMbps: 100, poeCapable: true, poeStandard: 'af' }, 0),
        ip: [50, hostIp],
      });
    const camDrive = cam('cam-driveway', R.garage, 11);
    const camPorch = cam('cam-porch', R.porch, 12);

    const wp = (name: string, roomId: string) =>
      dev(name, 'wall_plate', {
        roomId,
        ports: ports('', 2, { speedMbps: null }).map((p, i) => ({ ...p, name: `${'AB'[i]}` })),
      });
    const wpOffice = wp('wp-office', R.office);
    const wpLiving = wp('wp-living', R.living);
    const wpBed2 = wp('wp-bedroom2', R.bed2);

    const desktop = dev('office-desktop', 'desktop', {
      roomId: R.office,
      vendor: 'Custom',
      model: 'Ryzen 7 workstation',
      hostname: 'office-desktop',
      os: 'Windows 11',
      powerIdleW: 60,
      powerMaxW: 350,
      ports: ports('Ethernet', 1, { speedMbps: 2500 }),
      ip: [20, 50],
    });
    const printer = dev('office-printer', 'printer', {
      roomId: R.office,
      vendor: 'Brother',
      model: 'HL-L2350DW',
      hostname: 'printer',
      powerIdleW: 1,
      powerMaxW: 400,
      ports: ports('eth', 1, { speedMbps: 100 }, 0),
      ip: [20, 60],
    });
    const tv = dev('living-tv', 'tv', {
      roomId: R.living,
      vendor: 'LG',
      model: 'C3 65"',
      powerIdleW: 0.5,
      powerMaxW: 180,
      tags: ['media'],
      ports: ports('LAN', 1, { speedMbps: 100 }),
      ip: [40, 30],
    });
    const iot = (name: string, roomId: string, vendor: string, model: string) =>
      dev(name, 'iot_device', { roomId, vendor, model, tags: ['iot'] });
    const doorSensor = iot('sensor-front-door', R.porch, 'Aqara', 'Door and Window Sensor P2');
    const plug = iot('plug-coffee', R.kitchen, 'IKEA', 'TRETAKT smart plug');
    const thermostat = iot('thermostat', R.hall, 'Ecobee', 'Smart Thermostat Premium');
    const bulbs = iot('bedroom-lamp', R.primary, 'Philips', 'Hue White A19');
    const eve = iot('eve-energy-office', R.office, 'Eve', 'Energy (Matter over Thread)');
    const nanoleaf = iot('nanoleaf-living', R.living, 'Nanoleaf', 'Essentials A19 (Thread)');
    dev('sw-spare-8p', 'switch', {
      status: 'spare',
      roomId: R.garage,
      vendor: 'TP-Link',
      model: 'TL-SG108E',
      ports: ports('port', 8),
      notes: 'Shelf in garage, labelled box.',
    });
    dev('old-router', 'router', {
      status: 'retired',
      vendor: 'Netgear',
      model: 'R7000',
      eolDate: '2020-01-01',
      notes: 'Replaced by fw-01 + APs in March 2024. Keep for recycling.',
    });

    // ---- IoT pairing ----
    const pair = (
      child: Device,
      protocol: string,
      parent: Device | null,
      cloud: string,
      integration: string,
      batteryPct: number | null = null,
    ) =>
      m.create('iot_details', {
        deviceId: child.id,
        protocol,
        parentDeviceId: parent?.id ?? null,
        cloudDependency: cloud,
        localControl: cloud !== 'required',
        integration,
        batteryPct,
      });
    // The door sensor is out of the hub's range and routes through the mains-powered plug.
    pair(doorSensor.device, 'zigbee', plug.device, 'none', 'ZHA', 87);
    pair(plug.device, 'zigbee', ha.device, 'none', 'ZHA');
    pair(bulbs.device, 'zigbee', ha.device, 'none', 'ZHA');
    // Home Assistant's radio is also the Thread border router for two Matter devices.
    pair(eve.device, 'thread', ha.device, 'none', 'Matter');
    pair(nanoleaf.device, 'thread', ha.device, 'optional', 'Matter');
    // Ecobee needs its cloud, but it was put on the no-internet VLAN (deliberate lint finding).
    pair(thermostat.device, 'wifi', null, 'required', 'Ecobee cloud');
    m.create('ip_assignment', {
      siteId,
      subnetId: subnetOf[41],
      deviceId: thermostat.device.id,
      address: '10.0.41.20',
      kind: 'reservation',
      dnsName: 'thermostat.home.arpa',
    });

    // ---- cables ----
    // Passive ports (patch panel, wall plate) have a front (patch cord) and rear (in-wall run).
    type End = { port: string; face?: 'front' | 'rear' };
    const link = (
      a: End,
      b: End,
      cableType: string,
      lenFt: number | null,
      label: string | null,
      color = 'blue',
      status = 'installed',
    ) =>
      m.create('link', {
        siteId,
        aInterfaceId: a.port,
        aFace: a.face ?? null,
        bInterfaceId: b.port,
        bFace: b.face ?? null,
        cableType,
        computedLengthMm: lenFt == null ? null : Math.round(lenFt * FT),
        actualLengthMm: null,
        label,
        color,
        status,
      });
    const P = (d: { port: (n: string) => string }, n: string, face?: 'front' | 'rear'): End => ({
      port: d.port(n),
      face,
    });

    link(P(modem, 'eth1'), P(fw, 'igc0 (WAN)'), 'cat6', 3, 'P-001', 'red');
    link(P(fw, 'igc1 (LAN)'), P(core, 'ether1'), 'cat6', 1, 'P-002', 'yellow');
    link(P(core, 'sfp-plus1'), P(pve, 'enp2s0f0np0'), 'dac', 1, 'D-001', 'black');
    link(P(core, 'ether2'), P(poe, 'sfp17'), 'cat6', 1, 'P-003', 'yellow');
    link(P(core, 'ether3'), P(nas, 'LAN 1'), 'cat6', 2, 'P-004', 'blue');
    link(P(core, 'ether4'), P(nas, 'LAN 2'), 'cat6', 2, 'P-005', 'blue');
    link(P(poe, 'port1'), P(pihole, 'eth0'), 'cat6', 3, 'P-006', 'blue');
    link(P(poe, 'port2'), P(ha, 'eth0'), 'cat6', 3, 'P-007', 'green');

    // switch → patch panel front (short cords); panel rear → in-wall runs; wall plate front → device
    const run = (
      swPort: string | null,
      panel: string,
      far: End,
      lenFt: number,
      label: string,
      roomCord?: { plate: End; device: End; lenFt: number },
      status = 'installed',
    ) => {
      if (swPort) link(P(poe, swPort), P(pp, panel, 'front'), 'cat6', 1, `P-${label}`, 'white');
      link(P(pp, panel, 'rear'), far, lenFt > 40 ? 'cat6a' : 'cat6', lenFt, `R-${label}`, 'white', status);
      if (roomCord) link(roomCord.plate, roomCord.device, 'cat6', roomCord.lenFt, null, 'grey');
    };
    run('port9', '01', P(wpOffice, 'A', 'rear'), 42, '01', {
      plate: P(wpOffice, 'A', 'front'),
      device: P(desktop, 'Ethernet1'),
      lenFt: 6,
    });
    run('port10', '02', P(wpOffice, 'B', 'rear'), 42, '02', {
      plate: P(wpOffice, 'B', 'front'),
      device: P(printer, 'eth0'),
      lenFt: 6,
    });
    run('port11', '03', P(wpLiving, 'A', 'rear'), 38, '03', {
      plate: P(wpLiving, 'A', 'front'),
      device: P(tv, 'LAN1'),
      lenFt: 7,
    });
    run('port12', '04', P(apLiving, 'eth0'), 46, '04');
    run('port13', '05', P(apHall, 'eth0'), 71, '05');
    run('port14', '06', P(camDrive, 'eth0'), 55, '06');
    run('port15', '07', P(camPorch, 'eth0'), 63, '07');
    run(null, '08', P(wpBed2, 'A', 'rear'), 68, '08'); // dark jack: run exists, not patched in
    run(null, '09', P(apGarage, 'eth0'), 30, '09', undefined, 'planned');

    // ---- switch port VLANs ----
    const all = Object.values(V);
    const tagAll = (native: number) => all.filter((id) => id !== V[native]);
    const portVlan = (
      d: { port: (n: string) => string },
      name: string,
      mode: 'access' | 'trunk',
      native: number,
      tagged: string[] = [],
    ) =>
      m.update('interface', d.port(name), {
        mode,
        nativeVlanId: V[native],
        taggedVlanIds: mode === 'trunk' ? tagged : [],
      });
    portVlan(fw, 'igc1 (LAN)', 'trunk', 10, tagAll(10));
    portVlan(core, 'ether1', 'trunk', 10, tagAll(10));
    portVlan(core, 'ether2', 'trunk', 10, tagAll(10));
    portVlan(poe, 'sfp17', 'trunk', 10, tagAll(10));
    portVlan(core, 'sfp-plus1', 'trunk', 30, [V[40]!, V[70]!]);
    portVlan(pve, 'enp2s0f0np0', 'trunk', 30, [V[40]!, V[70]!]);
    portVlan(core, 'ether3', 'access', 30);
    portVlan(core, 'ether4', 'access', 30);
    portVlan(poe, 'port1', 'access', 30); // pihole
    portVlan(poe, 'port2', 'access', 40); // Home Assistant
    portVlan(poe, 'port9', 'access', 20); // office desktop (via patch panel + wall plate)
    portVlan(poe, 'port10', 'access', 20); // printer
    portVlan(poe, 'port11', 'access', 40); // living-room TV
    const apTrunk = [V[20]!, V[40]!, V[60]!];
    portVlan(poe, 'port12', 'trunk', 10, apTrunk);
    portVlan(apLiving, 'eth0', 'trunk', 10, apTrunk);
    portVlan(poe, 'port13', 'trunk', 10, apTrunk);
    // The upstairs AP was set up before the Guest SSID existed: VLAN 60 is missing (deliberate lint finding).
    portVlan(apHall, 'eth0', 'trunk', 10, [V[20]!, V[40]!]);
    portVlan(poe, 'port14', 'access', 50);
    portVlan(poe, 'port15', 'access', 50);
    m.create('ip_assignment', {
      siteId,
      subnetId: v6Servers,
      deviceId: pve.device.id,
      interfaceId: pve.port('enp2s0f0np0'),
      address: 'fd42:4e:7a00:30::10',
      kind: 'static',
      dnsName: 'pve-01.home.arpa',
    });

    // ---- access profiles: schedules, overrides and per-device exceptions ----
    const schoolNights = m.create<{ id: string }>('schedule', {
      siteId,
      name: 'School nights',
      targetType: 'device',
      targetIds: [],
      windows: [
        { days: [0, 1, 2, 3, 4], start: '07:00', end: '21:00' },
        { days: [5, 6], start: '08:00', end: '23:00' },
      ],
      enabled: true,
    });
    m.create('access_profile', {
      deviceId: tv.device.id,
      overrides: {
        internet: 'scheduled',
        scheduleId: schoolNights.id,
        remoteAccess: 'none',
        notes: 'Streaming apps only in the evening',
      },
    });
    m.create('access_profile', {
      deviceId: printer.device.id,
      overrides: {
        internet: 'deny',
        scheduleId: null,
        remoteAccess: 'none',
        notes: 'Stops firmware auto-updates that break third-party toner',
      },
    });
    m.create('policy_exception', {
      siteId,
      deviceId: ha.device.id,
      direction: 'outbound',
      targetType: 'vlan',
      target: V[50],
      ports: ['554/tcp', '443/tcp'],
      action: 'allow',
      notes: 'Home Assistant pulls camera streams (RTSP)',
    });
    m.create('policy_exception', {
      siteId,
      deviceId: desktop.device.id,
      direction: 'outbound',
      targetType: 'vlan',
      target: V[10],
      ports: [],
      action: 'allow',
      notes: 'Admin workstation: full access to management',
    });

    // ---- power ----
    const outlet = (
      label: string,
      sourceType: string,
      deviceId: string | null,
      roomId: string,
      sourceId: string | null = ups.device.id,
    ) => m.create('outlet', { siteId, sourceType, sourceId, label, deviceId, roomId });
    outlet('UPS-1 (battery)', 'ups', fw.device.id, R.closet);
    outlet('UPS-2 (battery)', 'ups', core.device.id, R.closet);
    outlet('UPS-3 (battery)', 'ups', poe.device.id, R.closet);
    outlet('UPS-4 (battery)', 'ups', modem.device.id, R.closet);
    outlet('UPS-5 (battery)', 'ups', nas.device.id, R.closet);
    outlet('UPS-6 (battery)', 'ups', pve.device.id, R.closet);
    outlet('UPS-7 (surge)', 'ups', pihole.device.id, R.closet);
    outlet('UPS-8 (surge)', 'ups', ha.device.id, R.closet);
    outlet('Closet wall', 'wall', ups.device.id, R.closet, null);
    outlet('Living room TV wall', 'wall', tv.device.id, R.living, null);
    outlet('Office desk', 'wall', desktop.device.id, R.office, null);

    // ---- services (nested) & dependencies ----
    const svc = (name: string, kind: string, o: Record<string, unknown>) =>
      m.create<{ id: string }>('service', { siteId, name, kind, exposure: 'lan', ports: [], tags: [], ...o })
        .id;
    const opnsense = svc('OPNsense', 'os', {
      hostDeviceId: fw.device.id,
      version: '25.7',
      webUrl: 'https://10.0.10.1/',
      exposure: 'vlan',
      ports: [{ port: 443, protocol: 'tcp', label: 'Web UI' }],
      provides: ['ntp'],
    });
    const unbound = svc('Unbound DNS', 'service', {
      hostDeviceId: fw.device.id,
      parentServiceId: opnsense,
      ports: [{ port: 53, protocol: 'udp' }],
      provides: ['dns'],
    });
    const dhcp = svc('Kea DHCP', 'service', {
      hostDeviceId: fw.device.id,
      parentServiceId: opnsense,
      ports: [{ port: 67, protocol: 'udp' }],
      provides: ['dhcp'],
    });
    const wireguard = svc('WireGuard', 'service', {
      hostDeviceId: fw.device.id,
      parentServiceId: opnsense,
      exposure: 'internet',
      ports: [{ port: 51820, protocol: 'udp', label: 'VPN' }],
      provides: ['vpn'],
      notes: 'Remote access for phones and laptops.',
    });
    const piholeSvc = svc('Pi-hole', 'app', {
      hostDeviceId: pihole.device.id,
      version: '6.0',
      webUrl: 'http://10.0.30.53/admin',
      ports: [
        { port: 53, protocol: 'udp' },
        { port: 53, protocol: 'tcp' },
        { port: 80, protocol: 'tcp', label: 'Admin' },
      ],
      provides: ['dns'],
    });
    const pveOs = svc('Proxmox VE', 'os', {
      hostDeviceId: pve.device.id,
      version: '8.3',
      webUrl: 'https://10.0.30.10:8006/',
      ports: [{ port: 8006, protocol: 'tcp' }],
    });
    const dockerVm = svc('docker-01', 'vm', {
      hostDeviceId: pve.device.id,
      parentServiceId: pveOs,
      version: 'Debian 12',
      notes: 'Main Docker host VM (8 vCPU, 16 GB).',
    });
    const traefik = svc('Traefik', 'container', {
      parentServiceId: dockerVm,
      hostDeviceId: pve.device.id,
      version: '3.2',
      exposure: 'internet',
      ports: [
        { port: 443, protocol: 'tcp' },
        { port: 80, protocol: 'tcp' },
      ],
      notes: 'Reverse proxy; port 443 forwarded from WAN.',
      provides: ['reverse_proxy'],
    });
    const vaultwarden = svc('Vaultwarden', 'container', {
      parentServiceId: dockerVm,
      hostDeviceId: pve.device.id,
      version: '1.32',
      webUrl: 'https://vault.home.arpa/',
      ports: [{ port: 8080, protocol: 'tcp' }],
      tags: ['critical'],
    });
    const jellyfin = svc('Jellyfin', 'container', {
      parentServiceId: dockerVm,
      hostDeviceId: pve.device.id,
      version: '10.10',
      webUrl: 'https://jellyfin.home.arpa/',
      ports: [{ port: 8096, protocol: 'tcp' }],
      tags: ['media'],
    });
    const kuma = svc('Uptime Kuma', 'container', {
      parentServiceId: dockerVm,
      hostDeviceId: pve.device.id,
      version: '1.23',
      webUrl: 'http://10.0.30.11:3001/',
      ports: [{ port: 3001, protocol: 'tcp' }],
    });
    const dsm = svc('DSM', 'os', {
      hostDeviceId: nas.device.id,
      version: '7.2',
      webUrl: 'https://10.0.30.20:5001/',
      ports: [{ port: 5001, protocol: 'tcp' }],
    });
    const smb = svc('SMB shares', 'service', {
      hostDeviceId: nas.device.id,
      parentServiceId: dsm,
      ports: [{ port: 445, protocol: 'tcp' }],
    });
    const hyper = svc('Hyper Backup', 'service', {
      hostDeviceId: nas.device.id,
      parentServiceId: dsm,
      notes: 'Nightly to USB drive + weekly to off-site.',
    });
    const hass = svc('Home Assistant', 'app', {
      hostDeviceId: ha.device.id,
      version: '2025.11',
      webUrl: 'http://homeassistant.home.arpa:8123/',
      ports: [{ port: 8123, protocol: 'tcp' }],
    });
    const zha = svc('ZHA (Zigbee)', 'service', { hostDeviceId: ha.device.id, parentServiceId: hass });
    void kuma;
    void hyper;
    void zha;

    const dep = (from: string, to: string, kind = 'requires') =>
      m.tx.insert(s.serviceDeps).values({ serviceId: from, dependsOnServiceId: to, kind }).run();
    dep(piholeSvc, unbound);
    dep(traefik, piholeSvc);
    dep(vaultwarden, traefik);
    dep(jellyfin, traefik);
    dep(jellyfin, smb);
    dep(hass, piholeSvc, 'optional');
    dep(dockerVm, dhcp, 'optional');
    dep(wireguard, unbound, 'optional');

    seedDemoPlan(m, { siteId, ground: ground.id, upstairs: upstairs.id, rackId: rack.id, rooms: R });
    seedDemoPower(m, { siteId, rackId: rack.id });
    seedDemoWifi(m, { siteId, vlans: V });
    seedDemoSecurity(m, { siteId });
    seedDemoVpn(m, { siteId, vlans: V, fwId: fw.device.id });
    seedDemoDocs(m, { siteId });
    seedDemoBackupNet(m, { siteId, closetId: R.closet });
    seedDemoSubscriptions(m, { siteId });
    seedDemoDeals(m, { siteId });
    seedDemoInsurance(m, { siteId });
    seedDemoFamilyReports(m, { siteId });
    seedDemoAdvisories(m, { siteId });

    const builds = seedDemoBuilds(m, { siteId, rackId: rack.id, coreId: core.device.id, vlans: V });
    if (builds) seedDemoProjects(m, { siteId, garageBuildId: builds.garageId, g: builds.g, rooms: R });
    seedNote(m);
  });
  seedDemoHistory(db);
  seedDemoAgents(db);
  seedDemoOps(db);
  seedDemoIntegrations(db);
  seedDemoConnect(db);
  // The household's phones, laptops and tablets aren't in the inventory; the bandwidth planner counts them.
  putSetting(db, db.select({ id: s.sites.id }).from(s.sites).get()!.id, BANDWIDTH_SETTINGS_KEY, {
    ...DEFAULT_BANDWIDTH_SETTINGS,
    extras: { phone: 4, laptop: 3, tablet: 1 },
  });
  // The owner's notes for the handover pack (places, never passwords).
  putSetting(db, db.select({ id: s.sites.id }).from(s.sites).get()!.id, 'handover', {
    intro:
      'Thanks for looking after the house. The internet almost never needs anything; if it does, this is all you need.',
    passwordsKeptIn: 'the Vaultwarden family vault (the emergency sheet is in the desk drawer)',
    wifiPasswordsKeptIn: null,
    notes: 'The network closet key is on the hook by the garage door.',
    includeGuest: true,
  });
  seedDemoSurvey(db, db.select({ id: s.sites.id }).from(s.sites).get()!.id);
  // A camera Home Assistant reported that hasn't been set up yet: its new-device checklist is open.
  const cam = db.select({ id: s.devices.id }).from(s.devices).where(eq(s.devices.name, 'cam-backyard')).get();
  if (cam)
    mutate(db, { actor: SEED_ACTOR }, (m) =>
      m.update('device', cam.id, {
        onboarding: {
          source: 'integration',
          label: 'Home Assistant',
          since: '2026-12-18T09:30:00.000Z',
          done: [],
        },
      }),
    );
}

/**
 * Two Part Picker builds made from the built-in packs (skipped when the packs aren't loaded, e.g.
 * in tests). The design build carries deliberate compatibility findings so the panel has content.
 */
function seedDemoBuilds(
  m: Mutator,
  ctx: { siteId: string; rackId: string; coreId: string; vlans: Record<number, string> },
): { garageId: string; g: (key: string) => string | undefined } | null {
  const items = new Map(
    m.tx
      .select({ id: s.catalogItems.id, packId: s.catalogItems.packId, key: s.catalogItems.packItemKey })
      .from(s.catalogItems)
      .all()
      .map((r) => [`${r.packId}/${r.key}`, r.id]),
  );
  const g = (key: string) => items.get(`core.generic/${key}`);
  if (!g('switch-8-poe')) return null;
  const line = (buildId: string, key: string | undefined, extra: Record<string, unknown> = {}) => {
    if (key) m.create('build_item', { buildId, catalogItemId: key, qty: 1, ...extra });
  };

  const garage = m.create<{ id: string }>('build', {
    siteId: ctx.siteId,
    name: 'Garage cameras',
    kind: 'design',
    notes: 'Four more cameras and a recorder for the garage and yard.',
    options: { upsRuntimeTargetMin: 10 },
  });
  line(garage.id, g('switch-8-poe'));
  line(garage.id, g('cam-poe-4k'), { qty: 4, vlanId: ctx.vlans[50] });
  line(garage.id, g('nvr-8ch'), { vlanId: ctx.vlans[50] });
  line(garage.id, g('hdd-8tb-nas'), { qty: 2, notes: 'One for recordings, one spare' });
  line(garage.id, g('cat6-bulk-305'), { lengthMm: 70_000, notes: 'Run from the closet to the garage' });
  line(garage.id, g('wifi-plug-cloud'), { vlanId: ctx.vlans[41], notes: 'Floodlight plug' });

  const tenGig = m.create<{ id: string }>('build', {
    siteId: ctx.siteId,
    name: '10G core upgrade',
    kind: 'upgrade',
    notes: 'Replace the core switch with an SFP+ aggregation switch and add a UPS for the rack.',
    options: { upsRuntimeTargetMin: 15 },
  });
  line(tenGig.id, g('switch-agg-sfp'), { rackId: ctx.rackId, replacesDeviceId: ctx.coreId });
  line(tenGig.id, g('nic-10g-sfp'));
  line(tenGig.id, g('dac-1m'), { qty: 2 });
  line(tenGig.id, g('ups-1500-rack'), { rackId: ctx.rackId });
  return { garageId: garage.id, g };
}

/**
 * Two projects: the garage cameras build in flight (some parts ordered or received, tasks with
 * dependencies, a journal entry), and last year's finished Wi-Fi refresh, so spend per year has history.
 * Dates are relative to today so the timeline always has something current.
 */
function seedDemoProjects(
  m: Mutator,
  ctx: {
    siteId: string;
    garageBuildId: string;
    g: (key: string) => string | undefined;
    rooms: Record<'garage' | 'closet', string>;
  },
): void {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const price = (itemId: string | undefined) =>
    itemId
      ? (m.tx
          .select({ c: s.catalogPrices.priceCents })
          .from(s.catalogPrices)
          .where(eq(s.catalogPrices.itemId, itemId))
          .orderBy(desc(s.catalogPrices.observedAt))
          .get()?.c ?? null)
      : null;

  const garage = m.create<{ id: string; name: string }>('project', {
    siteId: ctx.siteId,
    name: 'Garage cameras',
    goal: 'Cover the garage and driveway with four PoE cameras recording to a local NVR, on the isolated camera VLAN.',
    status: 'ordered',
    startDate: day(-10),
    dueDate: day(14),
    budgetCents: 120_000,
    tags: ['cameras', 'security'],
    branchId: null,
    notes:
      '## Plan\n\n- Cameras on **VLAN 50**, no internet.\n- NVR in the closet, recordings kept 30 days.\n- Cable through the attic, one drop per camera.',
  });
  m.tx.insert(s.projectBuilds).values({ projectId: garage.id, buildId: ctx.garageBuildId }).run();
  const bom = (key: string, extra: Record<string, unknown>) => {
    const id = ctx.g(key);
    if (!id) return null;
    return m.create<{ id: string }>('bom_line', {
      projectId: garage.id,
      catalogItemId: id,
      buildId: ctx.garageBuildId,
      qty: 1,
      estCostCents: price(id),
      status: 'planned',
      ...extra,
    });
  };
  const shop = 'Local Network Supply';
  bom('switch-8-poe', {
    status: 'received',
    vendor: shop,
    orderNo: 'LNS-20418',
    actualCostCents: 15_999,
    orderedAt: day(-8),
    receivedAt: day(-5),
    roomId: ctx.rooms.closet,
  });
  bom('cam-poe-4k', {
    qty: 4,
    status: 'received',
    vendor: shop,
    orderNo: 'LNS-20418',
    actualCostCents: 8_499,
    orderedAt: day(-8),
    receivedAt: day(-5),
    roomId: ctx.rooms.garage,
  });
  bom('nvr-8ch', {
    status: 'shipped',
    vendor: 'CamStore',
    orderNo: 'CS-7731',
    actualCostCents: 21_900,
    orderedAt: day(-6),
    expectedAt: day(2),
    roomId: ctx.rooms.closet,
  });
  bom('hdd-8tb-nas', { qty: 2, notes: 'One for recordings, one spare' });
  bom('cat6-bulk-305', {
    status: 'received',
    vendor: shop,
    actualCostCents: 11_500,
    orderedAt: day(-8),
    receivedAt: day(-5),
    notes: 'Run from the closet to the garage',
  });
  bom('wifi-plug-cloud', { notes: 'Floodlight plug' });
  m.create('bom_line', {
    projectId: garage.id,
    description: 'Velcro ties and cable clips',
    qty: 1,
    estCostCents: 1_500,
    status: 'planned',
  });

  const task = (title: string, extra: Record<string, unknown>, deps: string[] = []) => {
    const t = m.create<{ id: string }>('project_task', { projectId: garage.id, title, links: [], ...extra });
    for (const d of deps) m.tx.insert(s.taskDeps).values({ taskId: t.id, dependsOnTaskId: d }).run();
    return t.id;
  };
  const pull = task('Pull Cat6 from the closet to the garage', {
    status: 'done',
    sort: 0,
    startDate: day(-4),
    dueDate: day(-2),
    links: [{ entityType: 'room', entityId: ctx.rooms.garage }],
  });
  const mount = task(
    'Mount and aim the four cameras',
    { status: 'doing', sort: 1, startDate: day(-1), dueDate: day(3) },
    [pull],
  );
  const nvr = task('Set up the NVR and recording schedule', { sort: 2, startDate: day(3), dueDate: day(5) }, [
    mount,
  ]);
  task(
    'Check cameras on VLAN 50 cannot reach the internet',
    {
      sort: 3,
      dueDate: day(6),
      rollback:
        'If a camera needs a firmware update, allow it to the vendor host for an hour, then remove the exception.',
    },
    [nvr],
  );
  task('Label both ends of each run', { sort: 4 });
  m.create('journal_entry', {
    siteId: ctx.siteId,
    projectId: garage.id,
    deviceId: null,
    date: day(-2),
    body: 'Pulled four runs through the attic. The run to the driveway corner is about **24 m**; left a 1 m service loop at each end.',
  });

  // Last year's finished project, so spend per year has two years.
  const lastYear = new Date().getUTCFullYear() - 1;
  const wifi = m.create<{ id: string }>('project', {
    siteId: ctx.siteId,
    name: 'Wi-Fi refresh',
    goal: 'Replace the ISP router Wi-Fi with ceiling-mounted access points.',
    status: 'done',
    startDate: `${lastYear}-04-01`,
    dueDate: `${lastYear}-04-20`,
    budgetCents: 60_000,
    tags: ['wifi'],
    branchId: null,
    notes: null,
  });
  const apId = ctx.g('ap-wifi6');
  m.create('bom_line', {
    projectId: wifi.id,
    catalogItemId: apId ?? null,
    description: apId ? null : 'Wi-Fi 6 access point',
    qty: 2,
    estCostCents: price(apId) ?? 12_900,
    actualCostCents: 11_900,
    vendor: 'Local Network Supply',
    status: 'installed',
    installedQty: 2,
    orderedAt: `${lastYear}-04-02`,
    receivedAt: `${lastYear}-04-05`,
  });
  m.create('bom_line', {
    projectId: wifi.id,
    description: 'Ceiling mounts and patch cords',
    qty: 1,
    estCostCents: 4_000,
    actualCostCents: 3_650,
    status: 'installed',
    installedQty: 1,
    orderedAt: `${lastYear}-04-02`,
  });
}

/** Leave a breadcrumb in the audit log explaining where the data came from. */
function seedNote(m: Mutator): void {
  m.recordRaw({
    entityType: 'system',
    entityId: 'seed',
    op: 'create',
    siteId: null,
    before: null,
    after: { note: 'Demo data loaded (SEED_DEMO=true). Set SEED_DEMO=false for an empty start.' },
    label: 'demo data',
  });
}
