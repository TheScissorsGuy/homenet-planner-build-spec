/** Rack Builder, Power & UPS, Spares and Lifecycle (§6.5, §8.3–8.6) request schemas. */
import { z } from 'zod';
import { RACK_FACES } from '../enums.js';
import { RACK_ITEM_KINDS } from '../rack.js';
import { zId, zNullableStr, toPatch } from './common.js';

// ---------------------------------------------------------------- rack items

/** A blank, shelf, cable manager or other accessory that takes rack space but isn't a device. */
export const zRackItemCreate = z.object({
  siteId: zId,
  rackId: zId,
  kind: z.enum(RACK_ITEM_KINDS).default('blank'),
  label: zNullableStr(80),
  catalogItemId: zId.nullish(),
  rackU: z.number().int().min(1).max(60),
  rackUnits: z.number().int().min(1).max(20).default(1),
  rackFace: z.enum(RACK_FACES).default('front'),
  depthMm: z.number().int().min(1).max(2_000).nullish(),
  weightG: z.number().int().min(0).max(500_000).nullish(),
  notes: zNullableStr(2000),
});
export const zRackItemUpdate = toPatch(zRackItemCreate.omit({ siteId: true }));

/** Put something in a rack: an existing device, or a new planned device made from a catalog item. */
export const zRackPlace = z
  .object({
    rackId: zId,
    rackU: z.number().int().min(1).max(60),
    rackFace: z.enum(RACK_FACES).default('front'),
    deviceId: zId.optional(),
    catalogItemId: zId.optional(),
    /** Name for a new device (defaults to the catalog model). */
    name: z.string().trim().min(1).max(80).optional(),
  })
  .refine((v) => !!v.deviceId !== !!v.catalogItemId, 'Give either deviceId or catalogItemId');
export type RackPlace = z.input<typeof zRackPlace>;

// ---------------------------------------------------------------- patch panels

/** Connect (or clear) the front patch cord of a panel port to a switch/device port. */
export const zPatchAssign = z.object({
  panelInterfaceId: zId,
  /** null removes the front patch cord. */
  targetInterfaceId: zId.nullable(),
  cableType: z.string().max(20).default('cat6'),
  label: zNullableStr(40),
});

// ---------------------------------------------------------------- power

/** Battery and rating details of a UPS device (overrides the catalog specs). */
export const zUpsUpsert = z.object({
  va: z.number().int().positive().max(100_000).nullish(),
  watts: z.number().int().positive().max(100_000).nullish(),
  batteryWh: z.number().positive().max(100_000).nullish(),
  runtimeTargetMin: z.number().int().min(0).max(1_000).nullish(),
  nutName: zNullableStr(80),
});

/** Add N outlets to a UPS or PDU device. */
export const zOutletBatch = z.object({
  siteId: zId,
  sourceDeviceId: zId,
  count: z.number().int().min(1).max(48),
  /** UPS only: how many of the new outlets are surge-only (added last). */
  surgeOnly: z.number().int().min(0).max(48).default(0),
});

export const zPowerSettings = z.object({
  tou: z
    .object({
      enabled: z.boolean().default(false),
      peakPricePerKwh: z.number().nonnegative().max(100).default(0.3),
      peakStartHour: z.number().int().min(0).max(23).default(16),
      peakEndHour: z.number().int().min(0).max(24).default(21),
    })
    .default({ enabled: false, peakPricePerKwh: 0.3, peakStartHour: 16, peakEndHour: 21 }),
  /** How far ahead lifecycle reminders start (days). */
  reminderDays: z.number().int().min(0).max(1_000).default(90),
  /** UPS runtime target when a UPS has none of its own (minutes). */
  runtimeTargetMin: z.number().int().min(0).max(1_000).default(10),
});
export type PowerSettings = z.infer<typeof zPowerSettings>;

// ---------------------------------------------------------------- spares and lifecycle

export const zSpareCreate = z.object({
  siteId: zId,
  catalogItemId: zId.nullish(),
  description: z.string().trim().min(1).max(200),
  qty: z.number().int().min(0).max(100_000).default(1),
  minQty: z.number().int().min(0).max(100_000).default(0),
  location: zNullableStr(120),
  replacesDeviceIds: z.array(zId).max(200).default([]),
  notes: zNullableStr(2000),
});
export const zSpareUpdate = toPatch(zSpareCreate.omit({ siteId: true }));
/** Count a spare in or out. A delta (not a new total) so quick clicks and two people don't lose a step. */
export const zSpareAdjust = z.object({ delta: z.number().int().min(-1000).max(1000) });

/** Add replacements for devices to a project's BOM (§8.6). */
export const zReplacementToProject = z.object({
  projectId: zId,
  deviceIds: z.array(zId).min(1).max(200),
});
