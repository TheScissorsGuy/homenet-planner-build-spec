/**
 * Server-side extension registries. Built-in features register here exactly the way
 * extensions will in Phase 13.
 */
import { Registry, type RegistryEntry, type LiveEvent, type SearchHit } from '@homenet/shared';
import type { Db } from '../db/client.js';

export interface LintFinding {
  ruleId: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  entityType?: string;
  entityId?: string;
  fixHint?: string;
}

export interface LintRule extends RegistryEntry {
  title: string;
  description?: string;
  run: (ctx: { db: Db; siteId: string }) => LintFinding[];
}

export interface SearchProvider extends RegistryEntry {
  search: (ctx: { db: Db; siteId: string; q: string; limit: number }) => SearchHit[];
}

export interface EventHook extends RegistryEntry {
  handle: (events: LiveEvent[], ctx: { db: Db }) => void | Promise<void>;
}

export interface Exporter extends RegistryEntry {
  label: string;
  mime: string;
  run: (ctx: { db: Db; siteId: string }) => string | Promise<string>;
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
