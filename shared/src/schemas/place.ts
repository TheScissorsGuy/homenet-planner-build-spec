import { z } from 'zod';
import { ROOM_KINDS } from '../enums.js';
import { zId, zNullableStr, toPatch } from './common.js';

export const zSiteCreate = z.object({
  name: z.string().trim().min(1).max(80),
  address: zNullableStr(200),
  timezone: zNullableStr(60),
  notes: zNullableStr(5000),
});
export const zSiteUpdate = toPatch(zSiteCreate);
export type SiteCreate = z.infer<typeof zSiteCreate>;

export const zFloorCreate = z.object({
  siteId: zId,
  name: z.string().trim().min(1).max(80),
  level: z.number().int().min(-5).max(100).default(0),
  elevationMm: z.number().int().default(0),
  ceilingHeightMm: z.number().int().positive().default(2440),
  notes: zNullableStr(5000),
});
export const zFloorUpdate = toPatch(zFloorCreate.omit({ siteId: true }));

export const zRoomCreate = z.object({
  siteId: zId,
  floorId: zId,
  name: z.string().trim().min(1).max(80),
  kind: z.enum(ROOM_KINDS).default('room'),
  ceilingHeightMm: z.number().int().positive().nullish(),
  notes: zNullableStr(5000),
});
export const zRoomUpdate = toPatch(zRoomCreate.omit({ siteId: true }));

export const zRackCreate = z.object({
  siteId: zId,
  roomId: zId.nullish(),
  name: z.string().trim().min(1).max(80),
  uHeight: z.number().int().min(1).max(60).default(12),
  depthMm: z.number().int().positive().default(600),
  maxWeightG: z.number().int().positive().nullish(),
  notes: zNullableStr(5000),
});
export const zRackUpdate = toPatch(zRackCreate.omit({ siteId: true }));
