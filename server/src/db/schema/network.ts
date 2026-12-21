import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { devices, interfaces, services } from './inventory.js';
import { floors, rooms, sites } from './place.js';
import { json, pk, timestamps } from './_helpers.js';

export const vlans = sqliteTable(
  'vlans',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    vid: integer().notNull(),
    name: text().notNull(),
    /** What the VLAN is for (management, trusted, iot …); lets lint rules reason about placement. */
    role: text(),
    purpose: text(),
    color: text(),
    /** VLAN → internet: allow | limited | deny. */
    internet: text().notNull().default('allow'),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('vlans_site_idx').on(t.siteId), uniqueIndex('vlans_site_vid_uq').on(t.siteId, t.vid)],
);

export const subnets = sqliteTable(
  'subnets',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    vlanId: text().references(() => vlans.id, { onDelete: 'set null' }),
    cidr: text().notNull(),
    family: integer().notNull().default(4),
    gateway: text(),
    dns: json<string[]>().notNull().default([]),
    ntp: json<string[]>().notNull().default([]),
    /** Device serving DHCP here; null = the gateway when the subnet has a range. */
    dhcpServerId: text().references(() => devices.id, { onDelete: 'set null' }),
    /** Search domain when it differs from the site's. */
    domain: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('subnets_site_idx').on(t.siteId)],
);

export const dhcpRanges = sqliteTable('dhcp_ranges', {
  id: pk(),
  subnetId: text()
    .notNull()
    .references(() => subnets.id, { onDelete: 'cascade' }),
  start: text().notNull(),
  end: text().notNull(),
  ...timestamps,
});

export const ipAssignments = sqliteTable(
  'ip_assignments',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    subnetId: text().references(() => subnets.id, { onDelete: 'set null' }),
    interfaceId: text().references(() => interfaces.id, { onDelete: 'set null' }),
    deviceId: text().references(() => devices.id, { onDelete: 'cascade' }),
    address: text().notNull(),
    kind: text().notNull().default('static'),
    dnsName: text(),
    ...timestamps,
  },
  (t) => [index('ip_site_idx').on(t.siteId), index('ip_device_idx').on(t.deviceId)],
);

export const ssids = sqliteTable('ssids', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  bands: json<string[]>().notNull().default([]),
  security: text().notNull().default('wpa3'),
  vlanId: text().references(() => vlans.id, { onDelete: 'set null' }),
  clientIsolation: integer({ mode: 'boolean' }).notNull().default(false),
  hidden: integer({ mode: 'boolean' }).notNull().default(false),
  /** APs that broadcast it (kept on the row so audit and branches see it; reads skip deleted APs). */
  apIds: json<string[]>().notNull().default([]),
  notes: text(),
  ...timestamps,
});

/** One radio of an access point (one per band): channel, width and power for the Wi-Fi plan. */
export const wifiRadios = sqliteTable(
  'wifi_radios',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    band: text().notNull(),
    enabled: integer({ mode: 'boolean' }).notNull().default(true),
    /** Null = automatic. */
    channel: integer(),
    widthMhz: integer().notNull().default(20),
    /** EIRP in dBm; null = the band default. */
    txPowerDbm: integer(),
    ...timestamps,
  },
  (t) => [uniqueIndex('wifi_radios_device_band').on(t.deviceId, t.band)],
);

/**
 * A Wi-Fi signal reading taken somewhere in the house (imported from a phone app's CSV or typed in
 * per room), compared with the predicted heatmap and used to fit the wall losses.
 */
export const wifiReadings = sqliteTable(
  'wifi_readings',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    floorId: text()
      .notNull()
      .references(() => floors.id, { onDelete: 'cascade' }),
    roomId: text().references(() => rooms.id, { onDelete: 'set null' }),
    /** Plan position in mm (the room's middle when only the room was given). */
    x: real().notNull(),
    y: real().notNull(),
    band: text().notNull(),
    dbm: real().notNull(),
    /** The AP heard, when known. */
    apId: text().references(() => devices.id, { onDelete: 'set null' }),
    ssid: text(),
    bssid: text(),
    /** The survey it belongs to, e.g. "Walkthrough 2026-12-20". */
    label: text(),
    takenAt: text(),
    source: text().notNull().default('manual'),
    ...timestamps,
  },
  (t) => [index('wifi_readings_site_idx').on(t.siteId)],
);

/** One cell of the VLAN × VLAN matrix. */
export const firewallPolicies = sqliteTable(
  'firewall_policies',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    srcVlanId: text()
      .notNull()
      .references(() => vlans.id, { onDelete: 'cascade' }),
    dstVlanId: text()
      .notNull()
      .references(() => vlans.id, { onDelete: 'cascade' }),
    action: text().notNull().default('deny'),
    /** For action "limited": the ports allowed, e.g. ["443/tcp", "53/udp"]. */
    ports: json<string[]>().notNull().default([]),
    notes: text(),
    ...timestamps,
  },
  (t) => [uniqueIndex('fw_cell_uq').on(t.srcVlanId, t.dstVlanId)],
);

export const policyExceptions = sqliteTable('policy_exceptions', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  deviceId: text().references(() => devices.id, { onDelete: 'cascade' }),
  direction: text().notNull().default('outbound'),
  targetType: text().notNull(),
  target: text().notNull(),
  ports: json<string[]>().notNull().default([]),
  action: text().notNull().default('allow'),
  notes: text(),
  ...timestamps,
});

export const natRules = sqliteTable('nat_rules', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  kind: text().notNull().default('port_forward'),
  externalPort: text(),
  protocol: text().notNull().default('tcp'),
  targetDeviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  targetAddress: text(),
  targetPort: text(),
  serviceId: text().references(() => services.id, { onDelete: 'set null' }),
  owner: text(),
  reason: text(),
  reviewDate: text(),
  enabled: integer({ mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

export const accessProfiles = sqliteTable('access_profiles', {
  deviceId: text()
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  overrides: json<Record<string, unknown>>().notNull().default({}),
  ...timestamps,
});

export const schedules = sqliteTable('schedules', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  targetType: text().notNull(),
  targetIds: json<string[]>().notNull().default([]),
  windows: json<Array<{ days: number[]; start: string; end: string }>>().notNull().default([]),
  enabled: integer({ mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

/**
 * WireGuard tunnels (VPN planner). Private keys are never stored: `credentialRef` says where the
 * server's key is kept, and generated configs carry a placeholder.
 */
export const vpnTunnels = sqliteTable('vpn_tunnels', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  interfaceName: text().notNull().default('wg0'),
  serverDeviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  endpoint: text(),
  listenPort: integer().notNull().default(51820),
  cidr: text().notNull(),
  dns: json<string[]>().notNull().default([]),
  /** The VLAN that stands for the tunnel in the policy matrix. */
  zoneVlanId: text().references(() => vlans.id, { onDelete: 'set null' }),
  mtu: integer(),
  publicKey: text(),
  credentialRef: text(),
  notes: text(),
  ...timestamps,
});

/** A phone, laptop or other site that connects to a tunnel. */
export const vpnPeers = sqliteTable(
  'vpn_peers',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    tunnelId: text()
      .notNull()
      .references(() => vpnTunnels.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    kind: text().notNull().default('phone'),
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    address: text().notNull(),
    mode: text().notNull().default('split'),
    reachVlanIds: json<string[]>().notNull().default([]),
    remoteCidrs: json<string[]>().notNull().default([]),
    keepalive: integer(),
    publicKey: text(),
    credentialRef: text(),
    enabled: integer({ mode: 'boolean' }).notNull().default(true),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('vpn_peers_tunnel_idx').on(t.tunnelId)],
);
