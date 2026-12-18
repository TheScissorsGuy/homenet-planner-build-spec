/**
 * JSON full backup and restore of sites (§13.2).
 *
 * Which tables belong to a site is worked out from the schema: the sites table, then every plan
 * table with a foreign key to a table already in the set (devices → interfaces → links …). A new
 * table joins backups without being listed here. Accounts, the audit log, alerts, MAC sightings, agents,
 * branches and templates are left out (they aren't the plan, see branches.ts). Catalog items the
 * plan refers to go along, as do app-wide settings and, optionally, uploaded files.
 *
 * Restoring always adds a site; it never overwrites one. If the site (or any row) already exists
 * here, every id is replaced with a new one, everywhere it appears (foreign keys, JSON lists such
 * as an SSID's APs, attachment file names), and the site gets "(restored)" after its name. Rows go
 * in through mutate(), so a restore is audited and indexed like any other edit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { BACKUP_FORMAT, BACKUP_VERSION, uuidv7, type BackupFile, type BackupSummary } from '@homenet/shared';
import type { Db } from '../db/client.js';
import * as s from '../db/schema/index.js';
import { branchTables } from './branches.js';
import { badRequest, conflict } from './errors.js';
import { mutate, type Actor, type Mutator } from './mutate.js';
import { rowKey, tableMetas, type TableMeta } from './tables.js';
import type { EntityType, Row } from './entities.js';
import { APP_VERSION } from '../modules/misc.js';

/** Observations rather than plan: not backed up (they come back by themselves). */
const NOT_BACKED_UP = new Set(['mac_sighting', 'agent']);
const CATALOG = 'catalog_items';

let cachedOrder: TableMeta[] | null = null;

/** Site tables, parents before children. */
export function siteTableMetas(): TableMeta[] {
  if (cachedOrder) return cachedOrder;
  const candidates = branchTables().filter((m) => !NOT_BACKED_UP.has(m.entityType!));
  const inSet = new Set<string>(['sites']);
  for (let grew = true; grew;) {
    grew = false;
    for (const m of candidates)
      if (!inSet.has(m.name) && m.foreignKeys.some((fk) => fk.table !== m.name && inSet.has(fk.table))) {
        inSet.add(m.name);
        grew = true;
      }
  }
  const metas = candidates.filter((m) => inSet.has(m.name));
  const ordered: TableMeta[] = [];
  const done = new Set<string>();
  const visit = (m: TableMeta, stack: Set<string>) => {
    if (done.has(m.name) || stack.has(m.name)) return;
    stack.add(m.name);
    for (const fk of m.foreignKeys) {
      const parent = metas.find((p) => p.name === fk.table);
      if (parent && parent !== m) visit(parent, stack);
    }
    done.add(m.name);
    ordered.push(m);
  };
  for (const m of metas) visit(m, new Set());
  cachedOrder = ordered;
  return ordered;
}

const col = (meta: TableMeta, prop: string) => (meta.table as unknown as Record<string, SQLiteColumn>)[prop]!;

function selectIn(db: Db, meta: TableMeta, prop: string, values: unknown[]): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < values.length; i += 500)
    out.push(
      ...(db
        .select()
        .from(meta.table)
        .where(inArray(col(meta, prop), values.slice(i, i + 500)))
        .all() as Row[]),
    );
  return out;
}

/** Every row of one site, by table name, plus the catalog items it refers to. */
export function collectSite(
  db: Db,
  siteId: string,
): { tables: Record<string, Row[]>; catalogIds: Set<string> } {
  const rows = new Map<string, Row[]>();
  const catalogIds = new Set<string>();
  for (const meta of siteTableMetas()) {
    if (meta.name === 'sites') {
      rows.set('sites', db.select().from(s.sites).where(eq(s.sites.id, siteId)).all() as Row[]);
      continue;
    }
    const found = new Map<string, Row>();
    for (const fk of meta.foreignKeys) {
      const parentRows = rows.get(fk.table);
      const parentMeta = tableMetas().get(fk.table);
      if (!parentRows?.length || !parentMeta || fk.table === meta.name || fk.columns.length !== 1) continue;
      const ids = parentRows.map((r) => r[parentMeta.key[0]!]);
      for (const r of selectIn(db, meta, fk.columns[0]!, ids)) found.set(rowKey(meta, r), r);
    }
    const list = [...found.values()];
    rows.set(meta.name, list);
    for (const fk of meta.foreignKeys)
      if (fk.table === CATALOG)
        for (const r of list) if (r[fk.columns[0]!]) catalogIds.add(String(r[fk.columns[0]!]));
  }
  return { tables: Object.fromEntries(rows), catalogIds };
}

function schemaVersion(db: Db): number | null {
  try {
    return (db.get(sql`select count(*) as n from __drizzle_migrations`) as { n: number }).n;
  } catch {
    return null;
  }
}

export function makeBackup(
  db: Db,
  mainDb: Db,
  opts: { siteId?: string; files: boolean; uploadsDir: string },
): BackupFile {
  const siteIds = opts.siteId
    ? [opts.siteId]
    : db
        .select({ id: s.sites.id })
        .from(s.sites)
        .all()
        .map((x) => x.id);
  const catalog = new Set<string>();
  const sites: BackupFile['sites'] = [];
  const files: Record<string, string> = {};
  for (const id of siteIds) {
    const { tables, catalogIds } = collectSite(db, id);
    const site = tables.sites?.[0];
    if (!site) continue;
    const { sites: _s, ...rest } = tables;
    sites.push({ site, tables: Object.fromEntries(Object.entries(rest).filter(([, r]) => r.length)) });
    for (const c of catalogIds) catalog.add(c);
    if (opts.files)
      for (const a of rest.attachments ?? []) {
        const file = path.join(opts.uploadsDir, path.basename(String(a.path)));
        if (fs.existsSync(file)) files[String(a.path)] = fs.readFileSync(file).toString('base64');
      }
  }
  const catalogMeta = tableMetas().get(CATALOG)!;
  const settings = Object.fromEntries(
    mainDb
      .select()
      .from(s.settings)
      .where(eq(s.settings.scope, 'global'))
      .all()
      .map((r) => [r.key, r.value]),
  );
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: APP_VERSION,
    schema: schemaVersion(mainDb) ?? undefined,
    exportedAt: new Date().toISOString(),
    sites,
    catalog: catalog.size ? selectIn(db, catalogMeta, 'id', [...catalog]) : [],
    settings,
    files,
  };
}

// ------------------------------------------------------------------ restore

function anyIdExists(db: Db, site: BackupFile['sites'][number]): boolean {
  const siteId = String(site.site.id);
  if (db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get()) return true;
  for (const meta of siteTableMetas()) {
    const rows = site.tables[meta.name];
    if (!rows?.length || meta.key.length !== 1 || !getTableColumns(meta.table)[meta.key[0]!]) continue;
    const ids = rows.map((r) => r[meta.key[0]!]).filter((v) => typeof v === 'string');
    for (let i = 0; i < ids.length; i += 500)
      if (
        db
          .select()
          .from(meta.table)
          .where(inArray(col(meta, meta.key[0]!), ids.slice(i, i + 500)))
          .get()
      )
        return true;
  }
  return false;
}

/** Every id a site's rows own (single-column primary keys), mapped to a fresh one. */
function idMap(site: BackupFile['sites'][number]): Map<string, string> {
  const map = new Map<string, string>([[String(site.site.id), uuidv7()]]);
  for (const meta of siteTableMetas()) {
    if (meta.key.length !== 1) continue;
    const key = meta.key[0]!;
    // Keys that are also foreign keys (access_profiles.deviceId) point at another row's id.
    if (meta.foreignKeys.some((fk) => fk.columns.includes(key))) continue;
    for (const r of site.tables[meta.name] ?? [])
      if (typeof r[key] === 'string') map.set(r[key] as string, uuidv7());
  }
  return map;
}

function remap<T>(v: T, map: Map<string, string>): T {
  if (typeof v === 'string') return (map.get(v) ?? v) as T;
  if (Array.isArray(v)) return v.map((x) => remap(x, map)) as T;
  // Object keys can be ids too (per-VLAN overrides).
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [map.get(k) ?? k, remap(x, map)])) as T;
  return v;
}

const uniqueSiteName = (db: Db, name: string): string => {
  const taken = new Set(
    db
      .select({ name: s.sites.name })
      .from(s.sites)
      .all()
      .map((x) => x.name.toLowerCase()),
  );
  let out = `${name} (restored)`;
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name} (restored ${n})`;
  return out;
};

export function inspectBackup(db: Db, backup: BackupFile): BackupSummary {
  const known = new Set(siteTableMetas().map((m) => m.name));
  const warnings: string[] = [];
  if (backup.version > BACKUP_VERSION)
    warnings.push(`The file is format version ${backup.version}; this app reads version ${BACKUP_VERSION}.`);
  const ours = schemaVersion(db);
  if (backup.schema != null && ours != null && backup.schema > ours)
    warnings.push(
      'The file comes from a newer version of HomeNet Planner; fields this version lacks are dropped.',
    );
  const unknown = new Set<string>();
  const sites = backup.sites.map((x, index) => {
    for (const t of Object.keys(x.tables)) if (!known.has(t)) unknown.add(t);
    const exists = anyIdExists(db, x);
    const name = String(x.site.name ?? 'Site');
    return {
      index,
      name,
      id: String(x.site.id),
      exists,
      restoreAs: exists ? uniqueSiteName(db, name) : name,
      counts: Object.entries(x.tables)
        .filter(([t, r]) => known.has(t) && r.length)
        .map(([table, r]) => ({ table, rows: r.length })),
    };
  });
  if (unknown.size) warnings.push(`Not restored (unknown here): ${[...unknown].join(', ')}.`);
  return {
    exportedAt: backup.exportedAt,
    appVersion: backup.appVersion ?? null,
    schema: backup.schema ?? null,
    sites,
    catalogItems: backup.catalog.length,
    files: Object.keys(backup.files).length,
    settings: Object.keys(backup.settings),
    warnings,
  };
}

export interface RestoreResult {
  sites: Array<{ id: string; name: string; newIds: boolean; rows: number }>;
  catalogAdded: number;
  filesWritten: number;
  settingsApplied: string[];
  warnings: string[];
}

/** Keep only the table's own columns (an older or newer file may differ). */
function fitRow(meta: TableMeta, row: Row): Row {
  const cols = getTableColumns(meta.table);
  return Object.fromEntries(Object.entries(row).filter(([k]) => k in cols));
}

export function restoreBackup(
  db: Db,
  actor: Actor,
  backup: BackupFile,
  opts: { sites?: number[]; uploadsDir: string },
): RestoreResult {
  if (backup.format !== BACKUP_FORMAT) throw badRequest('Not a HomeNet Planner backup');
  const pick = opts.sites ?? backup.sites.map((_, i) => i);
  const out: RestoreResult = {
    sites: [],
    catalogAdded: 0,
    filesWritten: 0,
    settingsApplied: [],
    warnings: [],
  };
  const written: string[] = [];
  const metas = siteTableMetas();
  const catalogMeta = tableMetas().get(CATALOG)!;
  try {
    mutate(db, { actor }, (m: Mutator) => {
      // Check foreign keys at commit, so rows can go in table by table.
      m.tx.run(sql`PRAGMA defer_foreign_keys = ON`);
      // Catalog items: reuse one this install already has (same id, same pack entry, or same
      // vendor and model), else add it. Site rows then point at whichever item was chosen.
      const catalogMap = new Map<string, string>();
      for (const raw of backup.catalog) {
        const row = fitRow(catalogMeta, raw);
        const id = String(row.id ?? '');
        if (!id) continue;
        const same = (where: ReturnType<typeof eq>) =>
          m.tx.select({ id: s.catalogItems.id }).from(s.catalogItems).where(where).get()?.id;
        const existing =
          same(eq(s.catalogItems.id, id)) ??
          (row.packId && row.packItemKey
            ? same(
                sql`${s.catalogItems.packId} = ${String(row.packId)} and ${s.catalogItems.packItemKey} = ${String(row.packItemKey)}`,
              )
            : undefined) ??
          (row.vendor && row.model
            ? same(
                sql`lower(${s.catalogItems.vendor}) = lower(${String(row.vendor)}) and lower(${s.catalogItems.model}) = lower(${String(row.model)})`,
              )
            : undefined);
        if (existing) {
          if (existing !== id) catalogMap.set(id, existing);
          continue;
        }
        if (
          row.packId &&
          !m.tx
            .select()
            .from(s.catalogPacks)
            .where(eq(s.catalogPacks.id, String(row.packId)))
            .get()
        ) {
          row.packId = null;
          row.packItemKey = null;
        }
        m.create('catalog_item', strip(row));
        out.catalogAdded++;
      }
      for (const i of pick) {
        const src = backup.sites[i];
        if (!src) throw badRequest(`The file has no site number ${i + 1}`);
        const newIds = anyIdExists(m.tx as unknown as Db, src);
        const map = new Map([...catalogMap, ...(newIds ? idMap(src) : [])]);
        const site = remap(src.site, map);
        const name = newIds
          ? uniqueSiteName(m.tx as unknown as Db, String(src.site.name ?? 'Site'))
          : String(site.name);
        const siteMeta = metas.find((x) => x.name === 'sites')!;
        m.create('site', { ...strip(fitRow(siteMeta, site)), name });
        let count = 1;
        for (const meta of metas) {
          if (meta.name === 'sites') continue;
          const rows = (src.tables[meta.name] ?? []).map((r) => fitRow(meta, remap(r, map)));
          const cols = getTableColumns(meta.table);
          for (const row of rows) {
            if (!keepExternalRefs(m, meta, row, cols, out.warnings)) continue;
            if (meta.def) m.create(meta.entityType as EntityType, strip(row));
            else {
              m.tx.insert(meta.table).values(row).run();
              m.recordRaw({
                entityType: meta.entityType!,
                entityId: rowKey(meta, row),
                op: 'create',
                siteId: String(site.id),
                before: null,
                after: row,
                label: `${meta.entityType!.replace(/_/g, ' ')} ${rowKey(meta, row)}`,
              });
            }
            count++;
          }
          if (meta.name === 'attachments')
            for (const row of rows) {
              const oldPath = [...map.entries()].find(([, v]) => v === row.path)?.[0] ?? String(row.path);
              const data = backup.files[oldPath];
              if (!data) continue;
              fs.mkdirSync(opts.uploadsDir, { recursive: true });
              const file = path.join(opts.uploadsDir, path.basename(String(row.path)));
              if (fs.existsSync(file)) continue;
              fs.writeFileSync(file, Buffer.from(data, 'base64'), { flag: 'wx' });
              written.push(file);
              out.filesWritten++;
            }
        }
        out.sites.push({ id: String(site.id), name, newIds, rows: count });
      }
    });
  } catch (e) {
    for (const f of written) fs.rmSync(f, { force: true });
    const msg = e instanceof Error ? e.message : String(e);
    if (/FOREIGN KEY|UNIQUE|NOT NULL/i.test(msg)) throw conflict(`Couldn't restore the backup: ${msg}`);
    throw e;
  }
  return out;
}

const strip = (row: Row): Row => {
  const { createdAt: _c, updatedAt: _u, ...rest } = row;
  return rest;
};

/**
 * Foreign keys that leave the site (to a user, a catalog pack …) may point at rows this install
 * doesn't have: clear them when the column allows it, else skip the row with a warning.
 */
function keepExternalRefs(
  m: Mutator,
  meta: TableMeta,
  row: Row,
  cols: Record<string, SQLiteColumn>,
  warnings: string[],
): boolean {
  const siteTables = new Set(siteTableMetas().map((x) => x.name));
  for (const fk of meta.foreignKeys) {
    if (siteTables.has(fk.table) || fk.columns.length !== 1) continue;
    const prop = fk.columns[0]!;
    const v = row[prop];
    if (v == null) continue;
    const target = tableMetas().get(fk.table);
    if (!target || target.key.length !== 1) continue;
    if (
      m.tx
        .select()
        .from(target.table)
        .where(eq(col(target, target.key[0]!), v))
        .get()
    )
      continue;
    if (!cols[prop]?.notNull) row[prop] = null;
    else {
      warnings.push(
        `Skipped a ${meta.entityType?.replace(/_/g, ' ') ?? meta.name} that refers to a missing ${fk.table.replace(/_/g, ' ')}`,
      );
      return false;
    }
  }
  return true;
}
