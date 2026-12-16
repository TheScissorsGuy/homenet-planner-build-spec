/**
 * Floor Planner (§6.4) request schemas. Every coordinate is in millimetres on the floor plan. All floors
 * of a site share one origin, so a point (x, y) lies over the same spot on every floor (risers rely on it).
 * The y axis points down, as on screen.
 */
import { z } from 'zod';
import { CABLE_TYPES, LINK_STATUSES, PORT_FACES } from '../enums.js';
import { zId, zNullableStr, toPatch } from './common.js';

/** Plan coordinates are bounded to ±1 km so a stray drag can't produce absurd numbers. */
const zCoord = z.number().min(-1_000_000).max(1_000_000);
export const zPoint = z.tuple([zCoord, zCoord]);
export type Point = z.infer<typeof zPoint>;

export const WALL_MATERIALS = ['drywall', 'wood', 'brick', 'concrete', 'glass', 'metal', 'exterior'] as const;
export type WallMaterial = (typeof WALL_MATERIALS)[number];
export const WALL_MATERIAL_LABELS: Record<WallMaterial, string> = {
  drywall: 'Drywall / stud',
  wood: 'Wood',
  brick: 'Brick',
  concrete: 'Concrete / block',
  glass: 'Glass',
  metal: 'Metal',
  exterior: 'Exterior wall',
};

export const OPENING_KINDS = ['door', 'window', 'opening'] as const;
export type OpeningKind = (typeof OPENING_KINDS)[number];

export const RISER_KINDS = ['riser', 'chase'] as const;
export type RiserKind = (typeof RISER_KINDS)[number];

/** conduit: round pipe (NEC fill); raceway: surface channel; tray: open tray or J-hooks path. */
export const CONDUIT_KINDS = ['conduit', 'raceway', 'tray'] as const;
export type ConduitKind = (typeof CONDUIT_KINDS)[number];

/** power: an electrical run to keep data cable away from; ceiling: a preferred path (joist bay, attic). */
export const PLAN_PATH_KINDS = ['power', 'ceiling'] as const;
export type PlanPathKind = (typeof PLAN_PATH_KINDS)[number];

// ---------------------------------------------------------------- walls & openings

const wallFields = {
  floorId: zId,
  a: zPoint,
  b: zPoint,
  thicknessMm: z.number().int().min(10).max(1000).default(120),
  material: z.enum(WALL_MATERIALS).default('drywall'),
  heightMm: z.number().int().positive().max(20_000).nullish(),
};
export const zWallCreate = z.object({ siteId: zId, ...wallFields });
export const zWallUpdate = toPatch(z.object(wallFields).omit({ floorId: true }));
export type WallCreate = z.input<typeof zWallCreate>;

/** Several walls at once (a drawn polyline, or a seeded rectangle). */
export const zWallBatch = z.object({
  siteId: zId,
  floorId: zId,
  points: z.array(zPoint).min(2).max(200),
  closed: z.boolean().default(false),
  thicknessMm: z.number().int().min(10).max(1000).default(120),
  material: z.enum(WALL_MATERIALS).default('drywall'),
});

const openingFields = {
  wallId: zId,
  kind: z.enum(OPENING_KINDS).default('door'),
  /** Centre of the opening, measured from the wall's `a` end. */
  offsetMm: z.number().min(0).max(1_000_000),
  widthMm: z.number().int().min(100).max(20_000).default(810),
};
export const zOpeningCreate = z.object({ siteId: zId, ...openingFields });
export const zOpeningUpdate = toPatch(z.object(openingFields).omit({ wallId: true }));

// ---------------------------------------------------------------- risers, paths, conduits

const riserFields = {
  name: z.string().trim().min(1).max(60),
  kind: z.enum(RISER_KINDS).default('riser'),
  x: zCoord,
  y: zCoord,
  bottomFloorId: zId,
  topFloorId: zId,
  innerDiameterMm: z.number().positive().max(2000).nullish(),
  notes: zNullableStr(2000),
};
export const zRiserCreate = z.object({ siteId: zId, ...riserFields });
export const zRiserUpdate = toPatch(z.object(riserFields));

const planPathFields = {
  floorId: zId,
  kind: z.enum(PLAN_PATH_KINDS).default('power'),
  name: zNullableStr(60),
  points: z.array(zPoint).min(2).max(500),
  notes: zNullableStr(2000),
};
export const zPlanPathCreate = z.object({ siteId: zId, ...planPathFields });
export const zPlanPathUpdate = toPatch(z.object(planPathFields).omit({ floorId: true }));

const conduitFields = {
  floorId: zId,
  name: z.string().trim().min(1).max(60),
  kind: z.enum(CONDUIT_KINDS).default('conduit'),
  /** Round conduit: inner diameter. Raceways and trays give their usable area instead. */
  innerDiameterMm: z.number().positive().max(1000).nullish(),
  innerAreaMm2: z.number().positive().max(1_000_000).nullish(),
  path: z.array(zPoint).min(2).max(500),
  notes: zNullableStr(2000),
};
export const zConduitCreate = z.object({ siteId: zId, ...conduitFields });
export const zConduitUpdate = toPatch(z.object(conduitFields).omit({ floorId: true }));

// ---------------------------------------------------------------- placement

export const PLACEABLE_KINDS = ['device', 'rack', 'outlet'] as const;
export type PlaceableKind = (typeof PLACEABLE_KINDS)[number];

/** Put something on the plan (its room is found from the point), or take it off with `clear`. */
export const zPlace = z
  .object({
    kind: z.enum(PLACEABLE_KINDS),
    id: zId,
    clear: z.boolean().default(false),
    floorId: zId.optional(),
    x: zCoord.optional(),
    y: zCoord.optional(),
  })
  .refine((p) => p.clear || (p.floorId != null && p.x != null && p.y != null), {
    message: 'Give floorId, x and y, or clear: true',
  });
export type Place = z.input<typeof zPlace>;

export const zOutletCreate = z.object({
  siteId: zId,
  label: z.string().trim().min(1).max(60),
  sourceType: z.enum(['wall', 'ups', 'pdu']).default('wall'),
  sourceId: zId.nullish(),
  deviceId: zId.nullish(),
  roomId: zId.nullish(),
  /** UPS outlets: false for surge-only outlets that don't run on battery. */
  battery: z.boolean().default(true),
});
export const zOutletUpdate = toPatch(zOutletCreate.omit({ siteId: true }));

// ---------------------------------------------------------------- cable runs

/**
 * A route's waypoints, grouped by floor in travel order. The run starts at the A device and ends at the
 * B device (their current positions), so moving either end keeps the run attached. Moving from one
 * floor's segment to the next is a vertical climb, normally through a riser.
 */
export const zRouteSegment = z.object({
  floorId: zId,
  points: z.array(zPoint).max(500),
});
export type RouteSegment = z.infer<typeof zRouteSegment>;

const routeFields = {
  segments: z.array(zRouteSegment).min(1).max(20),
  /** Height above each floor where the horizontal run lies. Null = at the ceiling. */
  runHeightMm: z.number().int().min(0).max(20_000).nullish(),
  slackMm: z.number().int().min(0).max(100_000),
  terminationMm: z.number().int().min(0).max(10_000),
};
export const zRouteUpdate = toPatch(z.object(routeFields));

export const zCableRunCreate = z.object({
  siteId: zId,
  aInterfaceId: zId,
  bInterfaceId: zId,
  aFace: z.enum(PORT_FACES).nullish(),
  bFace: z.enum(PORT_FACES).nullish(),
  cableType: z.enum(CABLE_TYPES).default('cat6'),
  label: zNullableStr(60),
  color: zNullableStr(30),
  status: z.enum(LINK_STATUSES).default('planned'),
  segments: z.array(zRouteSegment).min(1).max(20),
  runHeightMm: z.number().int().min(0).max(20_000).nullish(),
  /** Omit to use the cabling defaults from settings. */
  slackMm: z.number().int().min(0).max(100_000).nullish(),
  terminationMm: z.number().int().min(0).max(10_000).nullish(),
});
export type CableRunCreate = z.input<typeof zCableRunCreate>;

/** Give an existing cable a route. */
export const zRouteCreate = z.object({
  linkId: zId,
  segments: z.array(zRouteSegment).min(1).max(20),
  runHeightMm: z.number().int().min(0).max(20_000).nullish(),
  slackMm: z.number().int().min(0).max(100_000).nullish(),
  terminationMm: z.number().int().min(0).max(10_000).nullish(),
});

// ---------------------------------------------------------------- settings & take-off

/** Global cabling defaults (Settings → Cabling, and the planner's take-off panel). */
export const zCablingSettings = z.object({
  /** Service loop left at each end of a run. */
  serviceLoopMm: z.number().int().min(0).max(10_000).default(600),
  /** Extra length per end for dressing and terminating. */
  terminationMm: z.number().int().min(0).max(2_000).default(150),
  /** Computed lengths round up to a multiple of this (1 ft by default). */
  roundUpMm: z.number().int().min(1).max(10_000).default(305),
  /** Waste allowance applied to bulk cable in the take-off. */
  wastePct: z.number().min(0).max(100).default(10),
  /** Box/spool size when the catalog has no matching bulk cable (1000 ft). */
  boxLengthMm: z.number().int().min(1000).max(5_000_000).default(304_800),
  /** Patch cord lengths assumed in the take-off: rack side and desk side. */
  rackCordMm: z.number().int().min(100).max(30_000).default(300),
  deskCordMm: z.number().int().min(100).max(30_000).default(2_100),
});
export type CablingSettings = z.infer<typeof zCablingSettings>;

export const zTakeoffQuery = z.object({
  siteId: zId,
  floorId: zId.optional(),
  /** Count installed runs too (default: only planned runs, i.e. what's still to buy). */
  includeInstalled: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const zTakeoffToProject = z.object({
  siteId: zId,
  floorId: zId.nullish(),
  includeInstalled: z.boolean().default(false),
  projectId: zId.nullish(),
  newProjectName: z.string().trim().min(1).max(120).nullish(),
});
