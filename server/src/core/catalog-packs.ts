/**
 * Catalog packs: JSON files of catalog items (format "homenet-catalog-pack"). Built-in packs in
 * catalog/ load at boot; users import and export packs from the Catalog page. Items are keyed by
 * (packId, item key), so importing a newer version of a pack updates its items in place instead
 * of duplicating them, and builds that use those items keep pointing at the same rows.
 */
import fs from 'node:fs';
import path from 'node:path';
import { asc, eq, isNull } from 'drizzle-orm';
import {
  CATALOG_PACK_FORMAT,
  validateSpecs,
  zCatalogPack,
  type CatalogPack,
  type CatalogPackItem,
} from '@homenet/shared';
import * as s from '../db/schema/index.js';
import type { Db } from '../db/client.js';
import { badRequest } from './errors.js';
import { mutate, SYSTEM_ACTOR, type Actor, type Mutator } from './mutate.js';

export interface PackImportResult {
  packId: string;
  created: number;
  updated: number;
  unchanged: number;
  /** "key: path: message" for items whose specs failed validation (they're skipped). */
  errors: string[];
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Upsert one pack inside a mutation. Prices are only added when the item has none yet. */
export function importPack(m: Mutator, pack: CatalogPack, source: string): PackImportResult {
  const now = new Date().toISOString();
  const res: PackImportResult = { packId: pack.pack.id, created: 0, updated: 0, unchanged: 0, errors: [] };
  const existingPack = m.tx.select().from(s.catalogPacks).where(eq(s.catalogPacks.id, pack.pack.id)).get();
  const packRow = { name: pack.pack.name, version: pack.pack.version ?? null, source, importedAt: now };
  if (existingPack) m.update('catalog_pack', pack.pack.id, packRow);
  else m.create('catalog_pack', { id: pack.pack.id, ...packRow });

  const have = new Map(
    m.tx
      .select()
      .from(s.catalogItems)
      .where(eq(s.catalogItems.packId, pack.pack.id))
      .all()
      .map((r) => [r.packItemKey, r]),
  );
  for (const it of pack.items) {
    const v = validateSpecs(it.category, it.specs);
    if (!v.ok) {
      res.errors.push(...v.errors.map((e) => `${it.key}: ${e}`));
      continue;
    }
    const row = {
      category: it.category,
      name: it.name,
      vendor: it.vendor ?? null,
      model: it.model ?? null,
      isGeneric: it.isGeneric,
      verifySpecs: it.verifySpecs,
      specs: v.specs,
      tags: it.tags,
      notes: it.notes ?? null,
    };
    const prev = have.get(it.key);
    let itemId: string;
    if (!prev) {
      itemId = m.create<{ id: string }>('catalog_item', {
        ...row,
        packId: pack.pack.id,
        packItemKey: it.key,
      }).id;
      res.created++;
    } else {
      itemId = prev.id;
      const changed = Object.fromEntries(
        Object.entries(row).filter(([k, val]) => !sameJson((prev as Record<string, unknown>)[k], val)),
      );
      if (Object.keys(changed).length) {
        m.update('catalog_item', prev.id, changed);
        res.updated++;
      } else res.unchanged++;
    }
    if (it.prices.length) {
      const hasPrice = m.tx
        .select({ id: s.catalogPrices.id })
        .from(s.catalogPrices)
        .where(eq(s.catalogPrices.itemId, itemId))
        .get();
      if (!hasPrice)
        for (const p of it.prices) m.create('catalog_price', { itemId, ...p, url: p.url ?? null });
    }
  }
  return res;
}

/** Parse and validate pack JSON, with a readable error. */
export function parsePack(raw: unknown): CatalogPack {
  const r = zCatalogPack.safeParse(raw);
  if (!r.success)
    throw badRequest(
      `Not a valid catalog pack: ${r.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ')}`,
    );
  return r.data;
}

export function importPackJson(db: Db, raw: unknown, actor: Actor, source = 'import'): PackImportResult {
  const pack = parsePack(raw);
  return mutate(db, { actor }, (m) => importPack(m, pack, source));
}

/**
 * Load every built-in pack in `dir`. A pack whose version matches what's already imported is
 * skipped, so boots don't write audit rows; a newer version updates the items in place.
 */
export function loadBuiltinPacks(
  db: Db,
  dir: string,
  log: (msg: string) => void = () => {},
): PackImportResult[] {
  if (!fs.existsSync(dir)) return [];
  const out: PackImportResult[] = [];
  for (const file of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    let pack: CatalogPack;
    try {
      pack = parsePack(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
    } catch (e) {
      log(`catalog pack ${file} skipped: ${(e as Error).message}`);
      continue;
    }
    const cur = db.select().from(s.catalogPacks).where(eq(s.catalogPacks.id, pack.pack.id)).get();
    if (cur && cur.version === (pack.pack.version ?? null) && cur.source === 'builtin') continue;
    const res = mutate(db, { actor: SYSTEM_ACTOR }, (m) => importPack(m, pack, 'builtin'));
    if (res.errors.length)
      log(`catalog pack ${file}: ${res.errors.length} item(s) skipped: ${res.errors[0]}`);
    out.push(res);
  }
  return out;
}

/** Export a pack (or, with packId null, the user's own items) in pack format, prices included. */
export function exportPack(db: Db, packId: string | null): CatalogPack {
  const packRow = packId
    ? db.select().from(s.catalogPacks).where(eq(s.catalogPacks.id, packId)).get()
    : undefined;
  const items = db
    .select()
    .from(s.catalogItems)
    .where(packId ? eq(s.catalogItems.packId, packId) : isNull(s.catalogItems.packId))
    .orderBy(asc(s.catalogItems.category), asc(s.catalogItems.name))
    .all();
  const prices = db.select().from(s.catalogPrices).orderBy(asc(s.catalogPrices.observedAt)).all();
  const used = new Set<string>();
  const keyFor = (r: (typeof items)[number]) => {
    const base =
      r.packItemKey ??
      (`${r.vendor ?? ''}-${r.model ?? r.name}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') ||
        r.id);
    let k = base;
    for (let i = 2; used.has(k); i++) k = `${base}-${i}`;
    used.add(k);
    return k;
  };
  return {
    format: CATALOG_PACK_FORMAT,
    formatVersion: 1,
    pack: {
      id: packRow?.id ?? 'local',
      name: packRow?.name ?? 'My catalog items',
      version: packRow?.version ?? undefined,
      description: undefined,
    },
    items: items.map((r): CatalogPackItem => ({
      key: keyFor(r),
      category: r.category,
      name: r.name,
      vendor: r.vendor ?? undefined,
      model: r.model ?? undefined,
      isGeneric: r.isGeneric,
      verifySpecs: r.verifySpecs,
      specs: r.specs,
      tags: r.tags,
      notes: r.notes ?? undefined,
      prices: prices
        .filter((p) => p.itemId === r.id)
        .map((p) => ({
          store: p.store,
          priceCents: p.priceCents,
          currency: p.currency,
          observedAt: p.observedAt,
          url: p.url ?? undefined,
        })),
    })),
  };
}
