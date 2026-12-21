import { z } from 'zod';
import {
  DEVICE_STATUSES,
  DEVICE_TYPES,
  POE_STANDARDS,
  PORT_MEDIA,
  PORT_MODES,
  RACK_FACES,
  CABLE_TYPES,
  LINK_STATUSES,
  PORT_FACES,
} from '../enums.js';
import { zId, zIsoDate, zMac, zNullableStr, zTags, toPatch } from './common.js';

export const zInterfaceInput = z.object({
  name: z.string().trim().min(1).max(40),
  speedMbps: z.number().int().positive().nullish(),
  media: z.enum(PORT_MEDIA).default('rj45'),
  poeCapable: z.boolean().default(false),
  poeStandard: z.enum(POE_STANDARDS).default('none'),
  mode: z.enum(PORT_MODES).default('access'),
  nativeVlanId: zId.nullish(),
  taggedVlanIds: z.array(zId).max(4094).optional(),
  mac: zMac.nullish(),
  notes: zNullableStr(1000),
});
export type InterfaceInput = z.infer<typeof zInterfaceInput>;

export const zInterfaceCreate = zInterfaceInput.extend({ deviceId: zId });
export const zInterfaceUpdate = toPatch(zInterfaceInput);

/** One status light and what it means, for the handover pack ("Internet · solid white · connected"). */
export const zDeviceLight = z.object({
  light: z.string().trim().min(1).max(40),
  looks: z.string().trim().min(1).max(60),
  means: z.string().trim().min(1).max(200),
  /** This is how it looks when all is well (shown as "ready when" in the restart order). */
  ok: z.boolean().default(false),
});
export type DeviceLight = z.infer<typeof zDeviceLight>;

const deviceFields = {
  name: z.string().trim().min(1).max(80),
  type: z.enum(DEVICE_TYPES),
  status: z.enum(DEVICE_STATUSES).default('active'),
  catalogItemId: zId.nullish(),
  vendor: zNullableStr(80),
  model: zNullableStr(80),
  serial: zNullableStr(80),
  hostname: z
    .string()
    .trim()
    .max(63)
    .regex(/^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/, 'Hostname: letters, digits and hyphens')
    .nullish()
    .or(z.literal('').transform(() => null)),
  os: zNullableStr(80),
  firmware: zNullableStr(80),
  macs: z.array(zMac).max(32).default([]),
  roomId: zId.nullish(),
  posX: z.number().nullish(),
  posY: z.number().nullish(),
  /** Jack or mount height above the floor (mm); null = typical for the type. Drives cable drops. */
  mountHeightMm: z.number().int().min(0).max(20_000).nullish(),
  rackId: zId.nullish(),
  rackU: z.number().int().min(1).max(60).nullish(),
  rackUnits: z.number().int().min(1).max(20).nullish(),
  rackFace: z.enum(RACK_FACES).nullish(),
  /** Mounted depth (mm) and weight (g); null falls back to the catalog item's specs. */
  depthMm: z.number().int().min(1).max(2_000).nullish(),
  weightG: z.number().int().min(0).max(500_000).nullish(),
  /** Must stay up in a power cut: flagged when it isn't on a UPS battery outlet. */
  critical: z.boolean().default(false),
  powerIdleW: z.number().nonnegative().nullish(),
  powerMaxW: z.number().nonnegative().nullish(),
  poeClass: z.number().int().min(0).max(8).nullish(),
  poeDrawW: z.number().nonnegative().nullish(),
  poeBudgetW: z.number().nonnegative().max(10_000).nullish(),
  purchaseDate: zIsoDate.nullish(),
  purchasePriceCents: z.number().int().nonnegative().nullish(),
  warrantyUntil: zIsoDate.nullish(),
  eolDate: zIsoDate.nullish(),
  /** When we plan to replace it (lifecycle reminders). */
  replaceOn: zIsoDate.nullish(),
  tags: zTags,
  photo: zNullableStr(300),
  /** A pointer to where a credential lives, e.g. "Vaultwarden: Switch-Core". Never the secret. */
  credentialRef: zNullableStr(200),
  /** What its lights mean, for whoever looks after the house. */
  lights: z.array(zDeviceLight).max(12).default([]),
  notes: zNullableStr(20000),
};

export const zDeviceCreate = z.object({
  siteId: zId,
  ...deviceFields,
  /** Optional ports to create alongside the device (wizard). */
  interfaces: z.array(zInterfaceInput).max(128).default([]),
});
export type DeviceCreate = z.input<typeof zDeviceCreate>;

export const zDeviceUpdate = toPatch(z.object(deviceFields));
export type DeviceUpdate = z.input<typeof zDeviceUpdate>;

export const zDeviceBulk = z.object({
  ids: z.array(zId).min(1).max(500),
  patch: z.object({
    status: z.enum(DEVICE_STATUSES).optional(),
    roomId: zId.nullish(),
    addTags: z.array(z.string().trim().min(1).max(40)).optional(),
    removeTags: z.array(z.string().trim().min(1).max(40)).optional(),
  }),
});

export const zDeviceClone = z.object({
  name: z.string().trim().min(1).max(80),
  includeInterfaces: z.boolean().default(true),
});

export const zDeviceMove = z.object({
  roomId: zId.nullish(),
  rackId: zId.nullish(),
  rackU: z.number().int().min(1).max(60).nullish(),
  rackFace: z.enum(RACK_FACES).nullish(),
  posX: z.number().nullish(),
  posY: z.number().nullish(),
  /** Mark attached cables as "planned" so they're re-measured/re-run. */
  flagLinksForRecheck: z.boolean().default(true),
  /** Unplug from outlets that are in a different room than the destination. */
  unplugRemoteOutlets: z.boolean().default(true),
});
export type DeviceMove = z.input<typeof zDeviceMove>;

export const zDeviceDecommission = z.object({
  to: z.enum(['retired', 'spare']).default('retired'),
  releaseIps: z.boolean().default(true),
  unlinkCables: z.boolean().default(true),
  removeFromRack: z.boolean().default(true),
  unplugOutlets: z.boolean().default(true),
  /** What to do with services hosted on this device (and their nested children). */
  services: z.enum(['keep', 'delete']).default('keep'),
  note: zNullableStr(2000),
});
export type DeviceDecommission = z.input<typeof zDeviceDecommission>;

export const zImpactQuery = z.object({
  action: z.enum(['move', 'decommission']),
  roomId: zId.optional(),
  rackId: zId.optional(),
  rackU: z.coerce.number().int().optional(),
});

export const zLinkCreate = z.object({
  siteId: zId,
  aInterfaceId: zId,
  bInterfaceId: zId,
  /** Side of a passive port (patch panel / wall plate / keystone). Omit for active ports. */
  aFace: z.enum(PORT_FACES).nullish(),
  bFace: z.enum(PORT_FACES).nullish(),
  cableType: z.enum(CABLE_TYPES).default('cat6'),
  computedLengthMm: z.number().int().nonnegative().nullish(),
  actualLengthMm: z.number().int().nonnegative().nullish(),
  label: zNullableStr(60),
  color: zNullableStr(30),
  status: z.enum(LINK_STATUSES).default('installed'),
  notes: zNullableStr(2000),
});
export const zLinkUpdate = toPatch(zLinkCreate.omit({ siteId: true }));
