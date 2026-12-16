/** API contracts for the catalog, builds and the Part Picker (Phase 4). */
import { z } from 'zod';
import { zId, zIsoDate, zNullableStr, zTags, toPatch } from './common.js';

// ---------------------------------------------------------------- catalog

const catalogItemFields = {
  category: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  vendor: zNullableStr(80),
  model: zNullableStr(80),
  isGeneric: z.boolean().default(false),
  verifySpecs: z.boolean().default(false),
  /** Validated per category by validateSpecs() on the server. */
  specs: z.record(z.string(), z.unknown()).default({}),
  rating: z.number().int().min(1).max(5).nullish(),
  tags: zTags,
  notes: zNullableStr(4000),
};
export const zCatalogItemCreate = z.object(catalogItemFields);
export const zCatalogItemUpdate = toPatch(z.object(catalogItemFields));
export const zCatalogQuery = z.object({
  category: z.string().max(40).optional(),
  q: z.string().max(100).optional(),
  packId: z.string().max(64).optional(),
  /** Comma-separated item ids (compare view). */
  ids: z.string().max(2000).optional(),
});

export const zCatalogPriceCreate = z.object({
  itemId: zId,
  store: z.string().trim().min(1).max(80),
  priceCents: z.number().int().nonnegative(),
  currency: z.string().trim().length(3).toUpperCase().default('USD'),
  observedAt: zIsoDate,
  url: zNullableStr(500),
});
export const zCatalogPriceUpdate = toPatch(zCatalogPriceCreate.omit({ itemId: true }));
export const zItemQuery = z.object({ itemId: zId });

// ---------------------------------------------------------------- builds

export const BUILD_KINDS = ['design', 'upgrade'] as const;
export type BuildKind = (typeof BUILD_KINDS)[number];

export const zBuildOptions = z.object({
  /** Minutes of UPS runtime the build should reach at idle load. */
  upsRuntimeTargetMin: z.number().int().min(0).max(600).default(10),
  /** Warn when PoE draw is above this share of the budget. */
  poeWarnPct: z.number().int().min(10).max(100).default(80),
});
export type BuildOptions = z.infer<typeof zBuildOptions>;

const buildFields = {
  name: z.string().trim().min(1).max(120),
  kind: z.enum(BUILD_KINDS).default('design'),
  notes: zNullableStr(4000),
  options: zBuildOptions.partial().nullish(),
};
export const zBuildCreate = z.object({ siteId: zId, ...buildFields });
export const zBuildUpdate = toPatch(z.object(buildFields));
export const zBuildClone = z.object({ name: z.string().trim().min(1).max(120).optional() });

const buildItemFields = {
  qty: z.number().int().min(1).max(999).default(1),
  roomId: zId.nullish(),
  rackId: zId.nullish(),
  vlanId: zId.nullish(),
  /** Run length for cables (overrides the catalog item's length). */
  lengthMm: z.number().int().positive().max(1_000_000).nullish(),
  /** Upgrade builds: the existing device this item replaces. */
  replacesDeviceId: zId.nullish(),
  notes: zNullableStr(2000),
};
export const zBuildItemCreate = z.object({ buildId: zId, catalogItemId: zId, ...buildItemFields });
export const zBuildItemUpdate = toPatch(z.object(buildItemFields));
export const zBuildQuery = z.object({ buildId: zId });
export const zBuildCompare = z.object({ ids: z.string().min(1).max(400) });
