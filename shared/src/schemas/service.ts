import { z } from 'zod';
import { EXPOSURE_LEVELS, SERVICE_KINDS } from '../enums.js';
import { SERVICE_PROVIDES } from '../coreservices.js';
import { zId, zNullableStr, zTags, toPatch } from './common.js';

export const zServicePort = z.object({
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  label: z.string().trim().max(40).optional(),
});
export type ServicePort = z.infer<typeof zServicePort>;

const serviceFields = {
  name: z.string().trim().min(1).max(80),
  kind: z.enum(SERVICE_KINDS).default('app'),
  hostDeviceId: zId.nullish(),
  parentServiceId: zId.nullish(),
  version: zNullableStr(40),
  ports: z.array(zServicePort).max(64).default([]),
  exposure: z.enum(EXPOSURE_LEVELS).default('lan'),
  /** Core roles it serves to the network (Pi-hole: dns, dhcp), used by Core Services. */
  provides: z.array(z.enum(SERVICE_PROVIDES)).max(SERVICE_PROVIDES.length).default([]),
  webUrl: z
    .string()
    .trim()
    .max(300)
    .url()
    .nullish()
    .or(z.literal('').transform(() => null)),
  tags: zTags,
  notes: zNullableStr(20000),
};

export const zServiceCreate = z
  .object({ siteId: zId, ...serviceFields })
  .refine((s) => s.hostDeviceId || s.parentServiceId, {
    message: 'A service needs a host device or a parent service',
    path: ['hostDeviceId'],
  });
export type ServiceCreate = z.input<typeof zServiceCreate>;

export const zServiceUpdate = toPatch(z.object(serviceFields));

export const zServiceDep = z.object({
  dependsOnServiceId: zId,
  kind: z.enum(['requires', 'optional']).default('requires'),
});
