/**
 * Server-side extension registries. Built-in features register here exactly the way
 * extensions will in Phase 13.
 */
import {
  Registry,
  type ExporterCategory,
  type ExporterOption,
  type GeneratedFile,
  type GeneratorOptions,
  type LintRef,
  type LintSeverity,
  type LiveEvent,
  type RegistryEntry,
  type SearchHit,
} from '@homenet/shared';
import type { SiteSnapshot } from './snapshot.js';
import type { Db } from '../db/client.js';

/** What a rule returns; the engine adds the stable key, URL and suppression state. */
export interface LintFindingInput {
  severity: LintSeverity;
  message: string;
  entity?: LintRef | null;
  related?: LintRef[];
  fixHint?: string;
  /** Extra parts that make the key unique when one entity can have several findings of a rule. */
  keyParts?: string[];
}

export interface LintContext {
  db: Db;
  siteId: string;
  snap: SiteSnapshot;
}

export interface LintRule extends RegistryEntry {
  title: string;
  /** Groups rules in the UI: ip, vlan, poe, rack, iot, power, cabling, policy, inventory … */
  category: string;
  description: string;
  run: (ctx: LintContext) => LintFindingInput[];
}

export interface SearchProvider extends RegistryEntry {
  search: (ctx: { db: Db; siteId: string; q: string; limit: number }) => SearchHit[];
}

export interface EventHook extends RegistryEntry {
  handle: (events: LiveEvent[], ctx: { db: Db }) => void | Promise<void>;
}

/** An export or config generator on Connect › Import / Export. Its files are previewed before download. */
export interface Exporter extends RegistryEntry {
  label: string;
  description: string;
  category: ExporterCategory;
  options: ExporterOption[];
  run: (ctx: {
    db: Db;
    siteId: string;
    options: GeneratorOptions;
  }) => GeneratedFile[] | Promise<GeneratedFile[]>;
}

export interface Importer extends RegistryEntry {
  label: string;
  accepts: string[];
}

export const serverRegistries = {
  lintRules: new Registry<LintRule>('lintRules'),
  searchProviders: new Registry<SearchProvider>('searchProviders'),
  eventHooks: new Registry<EventHook>('eventHooks'),
  exporters: new Registry<Exporter>('exporters'),
  importers: new Registry<Importer>('importers'),
};
