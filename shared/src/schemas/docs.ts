/**
 * Docs contracts (§12): wiki pages, journal entries, contacts & vendors, standards, and the
 * request bodies for the PDF endpoints (Network Bible, label sheets, print presets).
 *
 * Nothing here holds a secret. Contacts carry an account/contract *reference* only, and a Wi-Fi
 * passphrase for a guest QR card is sent with the print request and never stored (§1).
 */
import { z } from 'zod';
import { toPatch, zId, zIsoDate, zNullableStr, zTags } from './common.js';
import { DEVICE_TYPES } from '../enums.js';

// ---------------------------------------------------------------- wiki

export const zWikiLink = z.object({ entityType: z.string().min(1).max(40), entityId: zId });
export type WikiLink = z.infer<typeof zWikiLink>;

export const zWikiCreate = z.object({
  siteId: zId,
  title: z.string().trim().min(1).max(200),
  /** Derived from the title when left out. */
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and dashes')
    .max(120)
    .optional(),
  body: z.string().max(200_000).default(''),
  links: z.array(zWikiLink).max(200).default([]),
  tags: zTags,
});
export const zWikiUpdate = toPatch(zWikiCreate.omit({ siteId: true }));
export type WikiInput = z.infer<typeof zWikiCreate>;

export const zWikiQuery = z.object({
  siteId: zId,
  q: z.string().trim().max(200).optional(),
  entityType: z.string().max(40).optional(),
  entityId: zId.optional(),
});

// ---------------------------------------------------------------- journal (global)

export const zJournalQuery = z.object({
  siteId: zId,
  deviceId: zId.optional(),
  projectId: zId.optional(),
  q: z.string().trim().max(200).optional(),
  from: zIsoDate.optional(),
  to: zIsoDate.optional(),
});

// ---------------------------------------------------------------- contacts

export const CONTACT_KINDS = ['isp', 'vendor', 'support', 'utility', 'person', 'other'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const CONTACT_KIND_LABELS: Record<ContactKind, string> = {
  isp: 'Internet provider',
  vendor: 'Vendor',
  support: 'Support / IT help',
  utility: 'Utility',
  person: 'Person',
  other: 'Other',
};

/**
 * Text that reads like a password or key ("password: …", "pw=…", "api key …") is refused in
 * contact fields, so a reference can't quietly become a stored secret.
 */
const SECRETISH = /\b(pass(word|wd|phrase)?|pwd|pw|pin|secret|api[ _-]?key|token)\s*[:=]/i;
export const looksLikeSecret = (s: string | null | undefined): boolean => !!s && SECRETISH.test(s);

const zNoSecret = (max: number) =>
  zNullableStr(max).refine((v) => !looksLikeSecret(v), {
    message: 'Store a reference (account number, contract id), never a password or key',
  });

export const zContactCreate = z.object({
  siteId: zId,
  kind: z.enum(CONTACT_KINDS).default('vendor'),
  name: z.string().trim().min(1).max(200),
  phone: zNullableStr(60),
  email: zNullableStr(200),
  url: zNullableStr(500),
  /** Account / contract reference only — never a password. */
  accountRef: zNoSecret(200),
  plan: zNullableStr(200),
  downMbps: z.number().nonnegative().max(1_000_000).nullish(),
  upMbps: z.number().nonnegative().max(1_000_000).nullish(),
  renewalDate: zIsoDate.nullish(),
  /** Days before the renewal date to start reminding. */
  remindDays: z.number().int().min(0).max(365).default(30),
  /** Lower comes first in "who to call". */
  callOrder: z.number().int().min(0).max(999).default(100),
  notes: zNoSecret(5000),
});
export const zContactUpdate = toPatch(zContactCreate.omit({ siteId: true }));
export type ContactInput = z.infer<typeof zContactCreate>;

// ---------------------------------------------------------------- standards

export const NAME_CASES = ['kebab', 'snake', 'lower', 'any'] as const;
export type NameCase = (typeof NAME_CASES)[number];
export const NAME_CASE_LABELS: Record<NameCase, string> = {
  kebab: 'lowercase-with-dashes',
  snake: 'lowercase_with_underscores',
  lower: 'lowercase, any separator',
  any: 'no rule',
};

export const zLegendEntry = z.object({
  label: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb colour'),
  meaning: z.string().trim().max(200).default(''),
});
export type LegendEntry = z.infer<typeof zLegendEntry>;

export const zStandards = z.object({
  naming: z
    .object({
      /** Off until someone sets a convention, so a fresh install isn't nagged about names. */
      enabled: z.boolean().default(false),
      case: z.enum(NAME_CASES).default('kebab'),
      /** Required name prefix per device type, e.g. { switch: 'sw-' }. Types left out are free. */
      prefixes: z.partialRecord(z.enum(DEVICE_TYPES), z.string().trim().max(20)).default({}),
      /** Device types the rule ignores (client gadgets nobody names on purpose). */
      ignoreTypes: z.array(z.enum(DEVICE_TYPES)).default(['phone', 'tablet', 'laptop', 'tv', 'iot_device']),
      /** Pattern for suggested names; tokens {prefix} {type} {room} {floor} {n} {nn}. Empty = the default. */
      pattern: z.string().trim().max(80).default(''),
    })
    .prefault({}),
  /** Diagram legend printed in every title block, and shown on the Standards page. */
  legend: z.array(zLegendEntry).max(30).default([]),
  /** Cable colour convention by purpose, e.g. { uplink: 'blue', poe: 'yellow' }. */
  cableColors: z.record(z.string().trim().min(1).max(40), z.string().trim().max(40)).default({}),
  /** Free-form icon and drawing conventions (markdown). */
  conventions: z.string().max(20_000).default(''),
});
export type Standards = z.infer<typeof zStandards>;

// ---------------------------------------------------------------- printing

export const PAPER_KEYS = ['letter', 'a4', 'tabloid', 'a3', 'poster', 'tape'] as const;
export type PaperKey = (typeof PAPER_KEYS)[number];

export const zTitleBlock = z.object({
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(200).optional(),
  /** Left out: the server fills in the plan revision. */
  revision: z.string().trim().max(40).optional(),
  date: zIsoDate.optional(),
});

export const zPrintOptions = z.object({
  paper: z.enum(PAPER_KEYS).default('letter'),
  orientation: z.enum(['portrait', 'landscape', 'auto']).default('auto'),
  legend: z.boolean().default(true),
});
export type PrintOptions = z.infer<typeof zPrintOptions>;

/** POST a browser-drawn diagram (map, floor plan, rack) and get it back as a PDF. */
export const zPrintSvg = zPrintOptions.extend({
  siteId: zId,
  svg: z.string().min(20).max(8_000_000),
  titleBlock: zTitleBlock,
});
export type PrintSvgInput = z.infer<typeof zPrintSvg>;

/** POST a report (e.g. a Part Picker build) as a table and get it back as a PDF. */
export const zPrintTable = zPrintOptions.extend({
  siteId: zId,
  titleBlock: zTitleBlock,
  columns: z
    .array(
      z.object({
        label: z.string().max(60),
        /** Relative width. */
        width: z.number().positive().max(100).default(1),
        align: z.enum(['left', 'right']).default('left'),
      }),
    )
    .min(1)
    .max(12),
  rows: z.array(z.array(z.string().max(500))).max(2000),
  /** Bold rows at the end (totals). */
  footer: z
    .array(z.array(z.string().max(500)))
    .max(20)
    .default([]),
  notes: z.array(z.string().max(500)).max(50).default([]),
});
export type PrintTableInput = z.infer<typeof zPrintTable>;

export const zBibleQuery = z.object({
  siteId: zId,
  guest: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  paper: z.enum(['letter', 'a4']).default('letter'),
});

// ---------------------------------------------------------------- label sheets

export const LABEL_KINDS = ['asset', 'cable', 'patch', 'wifi'] as const;
export type LabelKind = (typeof LABEL_KINDS)[number];

export const zLabelRequest = z.object({
  siteId: zId,
  kind: z.enum(LABEL_KINDS),
  sheet: z.string().min(1).max(40),
  /** Skip this many labels on the first sheet (a part-used sheet). */
  skip: z.number().int().min(0).max(500).default(0),
  /** asset: device ids. cable: link ids. patch: patch panel device ids. Empty = all. */
  ids: z.array(zId).max(2000).default([]),
  /** Copies of each label. */
  copies: z.number().int().min(1).max(50).default(1),
  /** wifi: the SSID to print. */
  ssidId: zId.optional(),
  /** wifi: typed at print time, used once and never stored. */
  passphrase: z.string().max(63).optional(),
  /** asset QR codes point here; defaults to the address the request came in on. */
  baseUrl: z
    .string()
    .trim()
    .regex(/^https?:\/\/[^\s/]+(:\d+)?$/, 'Use an address like http://homenet.lan:8080')
    .optional(),
});
export type LabelRequest = z.infer<typeof zLabelRequest>;
