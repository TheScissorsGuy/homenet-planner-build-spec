import { z } from 'zod';
import { ROLES } from '../enums.js';
import { zNullableStr } from './common.js';

export const zLogin = z.object({
  username: z.string().trim().min(1).max(60),
  password: z.string().min(1).max(200),
});

export const zSetupOwner = z.object({
  username: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Letters, digits, dot, dash and underscore'),
  displayName: zNullableStr(80),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
});

export const zUserCreate = zSetupOwner.extend({ role: z.enum(ROLES).default('viewer') });
export const zUserUpdate = z.object({
  displayName: zNullableStr(80),
  role: z.enum(ROLES).optional(),
  disabled: z.boolean().optional(),
  password: z.string().min(10).max(200).optional(),
});

export const zDisplaySettings = z.object({
  units: z.enum(['metric', 'imperial']).default('imperial'),
  currency: z.string().length(3).default('USD'),
  energyPricePerKwh: z.number().nonnegative().default(0.15),
  theme: z.enum(['dark', 'light']).default('dark'),
});
export type DisplaySettings = z.infer<typeof zDisplaySettings>;

export const zSavedViewCreate = z.object({
  page: z.string().min(1).max(60),
  name: z.string().trim().min(1).max(60),
  state: z.record(z.string(), z.unknown()),
});

export const zAuditQuery = z.object({
  siteId: z.string().optional(),
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  actor: z.string().optional(),
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const zSearchQuery = z.object({
  siteId: z.string(),
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
