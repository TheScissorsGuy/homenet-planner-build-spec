import { z } from 'zod';
import { DEVICE_TYPES } from '../enums.js';
import { CSV_DEVICE_FIELDS, DISCOVERY_FORMATS } from '../importers.js';
import { zId } from './common.js';

/** Imports arrive as text in a JSON body; this caps one file. */
export const IMPORT_MAX_CHARS = 20_000_000;

// ---------------------------------------------------------------- exporters

export const zExporterOption = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'select', 'boolean']),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  default: z.union([z.string(), z.boolean()]),
  help: z.string().optional(),
});
export type ExporterOption = z.infer<typeof zExporterOption>;

export const EXPORTER_CATEGORIES = ['backup', 'docs', 'inventory', 'dns-dhcp', 'router', 'diagram'] as const;
export type ExporterCategory = (typeof EXPORTER_CATEGORIES)[number];
export const EXPORTER_CATEGORY_LABELS: Record<ExporterCategory, string> = {
  backup: 'Backup',
  docs: 'Documentation',
  inventory: 'Inventory and automation',
  'dns-dhcp': 'DNS and DHCP',
  router: 'Router and firewall',
  diagram: 'Diagrams',
};

export const zExporterInfo = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  category: z.enum(EXPORTER_CATEGORIES),
  options: z.array(zExporterOption),
});
export type ExporterInfo = z.infer<typeof zExporterInfo>;

export const zExportRequest = z.object({
  siteId: zId,
  options: z.record(z.string(), z.union([z.string().max(200), z.boolean()])).default({}),
  /** Download one file by name; without it, a single file as is or several as a zip. */
  file: z.string().max(200).optional(),
});

export const zExportParams = z.object({ id: z.string().min(1).max(60) });

// ---------------------------------------------------------------- backup / restore

export const BACKUP_FORMAT = 'homenet-planner-backup';
export const BACKUP_VERSION = 1;

export const zBackupQuery = z.object({
  /** One site, or every site when left out. */
  siteId: zId.optional(),
  /** Embed uploaded files (attachments, photos, trace images) as base64. */
  files: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export const zBackupSite = z.object({
  site: z.record(z.string(), z.unknown()),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
});

export const zBackupFile = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.number().int().min(1),
  appVersion: z.string().optional(),
  /** Number of database migrations the exporting install had applied. */
  schema: z.number().int().optional(),
  exportedAt: z.string(),
  sites: z.array(zBackupSite).min(1),
  /** Catalog items the sites refer to (global, merged by id on restore). */
  catalog: z.array(z.record(z.string(), z.unknown())).default([]),
  /** App-wide settings worth carrying over (standards, Wi-Fi, power …). */
  settings: z.record(z.string(), z.unknown()).default({}),
  /** Uploaded files by storage path, base64. */
  files: z.record(z.string(), z.string()).default({}),
});
export type BackupFile = z.infer<typeof zBackupFile>;

export const zRestoreRequest = z.object({
  backup: zBackupFile,
  /** Which sites in the file to restore (indexes); all when left out. */
  sites: z.array(z.number().int().nonnegative()).optional(),
  /** Also apply the file's app-wide settings (standards, Wi-Fi, power). */
  settings: z.boolean().default(false),
});

export interface BackupSiteSummary {
  index: number;
  name: string;
  id: string;
  /** A site with this id already exists here, so the restore gets new ids and a new name. */
  exists: boolean;
  restoreAs: string;
  counts: Array<{ table: string; rows: number }>;
}

export interface BackupSummary {
  exportedAt: string;
  appVersion: string | null;
  schema: number | null;
  sites: BackupSiteSummary[];
  catalogItems: number;
  files: number;
  settings: string[];
  warnings: string[];
}

// ---------------------------------------------------------------- discovery (nmap, leases)

export const zDiscoveryPreview = z.object({
  siteId: zId,
  text: z.string().min(1).max(IMPORT_MAX_CHARS),
  format: z.enum([...DISCOVERY_FORMATS, 'auto']).default('auto'),
});

export const zDiscoveryApply = zDiscoveryPreview.extend({
  picks: z
    .array(
      z.object({
        key: z.string().min(1).max(200),
        action: z.enum(['create', 'update', 'skip']),
        name: z.string().trim().min(1).max(80).optional(),
        type: z.enum(DEVICE_TYPES).optional(),
      }),
    )
    .max(5000),
  /** Also record every MAC in the file as a sighting for the MAC allowlist. */
  recordSightings: z.boolean().default(true),
});

export interface DiscoveryApplyResult {
  created: number;
  updated: number;
  skipped: number;
  sightings: number;
  warnings: string[];
}

// ---------------------------------------------------------------- CSV

const csvFieldKeys = CSV_DEVICE_FIELDS.map((f) => f.key) as [string, ...string[]];

export const zCsvPreview = z.object({
  siteId: zId,
  text: z.string().min(1).max(IMPORT_MAX_CHARS),
  /** header → field ('' to ignore a column). Guessed from the header when left out. */
  mapping: z.record(z.string(), z.union([z.enum(csvFieldKeys), z.literal('')])).optional(),
});

export const zCsvApply = zCsvPreview.extend({
  /** Update devices matched by serial, MAC or name; otherwise matched rows are skipped. */
  updateExisting: z.boolean().default(true),
  /** File lines to import (as numbered in the preview); all importable rows when left out. */
  lines: z.array(z.number().int().positive()).max(100_000).optional(),
});

export interface CsvImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: Array<{ line: number; message: string }>;
}
