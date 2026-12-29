import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DeviceOnboarding, ServicePort } from '@homenet/shared';
import { catalogItems } from './catalog.js';
import { floors, racks, rooms, sites } from './place.js';
import { json, pk, tags, timestamps } from './_helpers.js';

/**
 * Devices include passive termination points (patch panels, wall plates, keystones) so every
 * cable is simply interface↔interface. Lengths are mm, power W, money cents, weight g.
 */
export const devices = sqliteTable(
  'devices',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    type: text().notNull(),
    status: text().notNull().default('active'),
    catalogItemId: text().references(() => catalogItems.id, { onDelete: 'set null' }),
    vendor: text(),
    model: text(),
    serial: text(),
    hostname: text(),
    os: text(),
    firmware: text(),
    macs: json<string[]>().notNull().default([]),
    roomId: text().references(() => rooms.id, { onDelete: 'set null' }),
    posX: real(),
    posY: real(),
    /** Jack or mount height above the floor (mm); null = typical for the type. */
    mountHeightMm: integer(),
    rackId: text().references(() => racks.id, { onDelete: 'set null' }),
    rackU: integer(),
    rackUnits: integer(),
    rackFace: text(),
    /** Mounted depth (mm) and weight (g); null = take them from the catalog item. */
    depthMm: integer(),
    weightG: integer(),
    /** Must stay up in a power cut (flagged when not on a UPS battery outlet). */
    critical: integer({ mode: 'boolean' }).notNull().default(false),
    powerIdleW: real(),
    powerMaxW: real(),
    poeClass: integer(),
    poeDrawW: real(),
    /** Total PoE the device can supply (switches, injectors), W. */
    poeBudgetW: real(),
    purchaseDate: text(),
    purchasePriceCents: integer(),
    warrantyUntil: text(),
    eolDate: text(),
    replaceOn: text(),
    tags: tags(),
    photo: text(),
    credentialRef: text(),
    /** Status lights and what they mean (handover pack). */
    lights: json<Array<{ light: string; looks: string; means: string; ok: boolean }>>().notNull().default([]),
    /** Open new-device checklist (source, done steps), or null. */
    onboarding: json<DeviceOnboarding>(),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index('devices_site_idx').on(t.siteId),
    index('devices_room_idx').on(t.roomId),
    index('devices_rack_idx').on(t.rackId),
  ],
);

export const interfaces = sqliteTable(
  'interfaces',
  {
    id: pk(),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    speedMbps: integer(),
    media: text().notNull().default('rj45'),
    poeCapable: integer({ mode: 'boolean' }).notNull().default(false),
    poeStandard: text().notNull().default('none'),
    mode: text().notNull().default('access'),
    nativeVlanId: text(),
    taggedVlanIds: json<string[]>().notNull().default([]),
    mac: text(),
    sort: integer().notNull().default(0),
    notes: text(),
    ...timestamps,
  },
  (t) => [index('interfaces_device_idx').on(t.deviceId)],
);

export const conduits = sqliteTable('conduits', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  floorId: text().references(() => floors.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  kind: text().notNull().default('conduit'),
  innerDiameterMm: real(),
  /** Usable area for raceways and trays (round conduit uses the diameter). */
  innerAreaMm2: real(),
  path: json<Array<[number, number]>>().notNull().default([]),
  notes: text(),
  ...timestamps,
});

export const cableRoutes = sqliteTable('cable_routes', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  /** Segments across floors: [{ floorId, points: [[x,y],...], vertical?: mm }] */
  segments: json<Array<{ floorId: string; points: Array<[number, number]>; verticalMm?: number }>>()
    .notNull()
    .default([]),
  /** Height above each floor where the horizontal run lies; null = at the ceiling. */
  runHeightMm: integer(),
  slackMm: integer().notNull().default(0),
  terminationMm: integer().notNull().default(0),
  /** Conduits and risers the run passes through (computed when the route is saved). */
  conduitIds: json<string[]>().notNull().default([]),
  ...timestamps,
});

export const links = sqliteTable(
  'links',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    aInterfaceId: text()
      .notNull()
      .references(() => interfaces.id, { onDelete: 'cascade' }),
    bInterfaceId: text()
      .notNull()
      .references(() => interfaces.id, { onDelete: 'cascade' }),
    /**
     * Which side of a passive port each end uses: "front" (patch cord) or "rear" (punch-down /
     * in-wall run). Null for active device ports, which take exactly one cable.
     */
    aFace: text(),
    bFace: text(),
    cableType: text().notNull().default('cat6'),
    routeId: text().references(() => cableRoutes.id, { onDelete: 'set null' }),
    computedLengthMm: integer(),
    actualLengthMm: integer(),
    label: text(),
    color: text(),
    status: text().notNull().default('installed'),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index('links_site_idx').on(t.siteId),
    index('links_a_idx').on(t.aInterfaceId),
    index('links_b_idx').on(t.bInterfaceId),
  ],
);

/** Anything that runs: OS, VM, container, app. Nesting via parentServiceId (Proxmox → VM → Docker → container). */
export const services = sqliteTable(
  'services',
  {
    id: pk(),
    siteId: text()
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    kind: text().notNull().default('app'),
    hostDeviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    parentServiceId: text(),
    version: text(),
    ports: json<ServicePort[]>().notNull().default([]),
    exposure: text().notNull().default('lan'),
    /** Core roles it serves (dns, dhcp, ntp, reverse_proxy …) for Core Services. */
    provides: json<string[]>().notNull().default([]),
    webUrl: text(),
    tags: tags(),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index('services_site_idx').on(t.siteId),
    index('services_host_idx').on(t.hostDeviceId),
    index('services_parent_idx').on(t.parentServiceId),
  ],
);

export const serviceDeps = sqliteTable(
  'service_deps',
  {
    serviceId: text()
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    dependsOnServiceId: text()
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    kind: text().notNull().default('requires'),
  },
  (t) => [primaryKey({ columns: [t.serviceId, t.dependsOnServiceId] })],
);

export const iotDetails = sqliteTable('iot_details', {
  deviceId: text()
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  protocol: text().notNull(),
  /** Hub / coordinator / border router this device pairs with. */
  parentDeviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  cloudDependency: text().notNull().default('none'),
  localControl: integer({ mode: 'boolean' }).notNull().default(true),
  integration: text(),
  batteryPct: integer(),
  ...timestamps,
});

/**
 * How a camera is aimed and recorded (camera planner): where it looks on the floor plan, what it
 * streams and how long the recordings are kept. One row per camera device.
 */
export const cameraViews = sqliteTable('camera_views', {
  deviceId: text()
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  /** Compass heading on the plan: 0 = up, 90 = right. */
  headingDeg: real().notNull().default(0),
  /** Horizontal field of view. */
  fovDeg: real().notNull().default(100),
  /** How far it usefully sees (faces recognisable), in mm. */
  rangeMm: integer().notNull().default(12000),
  resolutionMp: real().notNull().default(4),
  codec: text().notNull().default('h265'),
  fps: integer().notNull().default(15),
  /** Main-stream bitrate; null = estimated from resolution, codec and frame rate. */
  bitrateKbps: integer(),
  recordMode: text().notNull().default('continuous'),
  /** Share of the day spent recording when recording on motion only. */
  motionPct: integer().notNull().default(20),
  retentionDays: integer().notNull().default(30),
  /** The NVR, NAS or server that records it. */
  recorderDeviceId: text().references(() => devices.id, { onDelete: 'set null' }),
  ...timestamps,
});

export const spares = sqliteTable('spares', {
  id: pk(),
  siteId: text()
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  catalogItemId: text().references(() => catalogItems.id, { onDelete: 'set null' }),
  description: text().notNull(),
  qty: integer().notNull().default(1),
  minQty: integer().notNull().default(0),
  location: text(),
  replacesDeviceIds: json<string[]>().notNull().default([]),
  notes: text(),
  ...timestamps,
});
