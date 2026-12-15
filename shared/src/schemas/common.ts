import { z } from 'zod';

export const zId = z.string().min(1).max(64);
export const zTags = z.array(z.string().trim().min(1).max(40)).max(50).default([]);
export const zIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const zMac = z
  .string()
  .trim()
  .regex(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/, 'MAC must look like aa:bb:cc:dd:ee:ff')
  .transform((s) => s.toLowerCase().replace(/-/g, ':'));
export const zNullableStr = (max = 200) => z.string().trim().max(max).nullish();
export const zNonNegInt = z.number().int().nonnegative();

export const zIdParams = z.object({ id: zId });
export const zSiteQuery = z.object({ siteId: zId });

export const zErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});
export type ErrorBody = z.infer<typeof zErrorBody>;

/** Make every key optional for PATCH bodies while keeping validation rules. */
export const toPatch = <T extends z.ZodRawShape>(schema: z.ZodObject<T>) => schema.partial();
