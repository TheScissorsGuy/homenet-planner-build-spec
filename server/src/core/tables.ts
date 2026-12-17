/**
 * Table metadata for branches, the timeline and audited cascades: each table's key columns, its
 * foreign keys (as property names) and which entity type writes it. Read once from the Drizzle
 * schema, so a new table or foreign key is picked up without listing it here.
 */
import { getTableColumns } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as s from '../db/schema/index.js';
import { ENTITIES, type EntityDef } from './entities.js';

export interface ForeignKeyMeta {
  /** Property names on this table. */
  columns: string[];
  table: string;
  onDelete: string | undefined;
}

export interface TableMeta {
  name: string;
  table: SQLiteTable;
  /** Property names of the primary key, in order. */
  key: string[];
  foreignKeys: ForeignKeyMeta[];
  /** The registered entity type, or the audit name of a join table. */
  entityType: string | null;
  def: EntityDef | null;
}

/** Join tables written with raw inserts plus mutate().recordRaw(), by their audit entity type. */
export const JOIN_TABLES: Record<string, SQLiteTable> = {
  service_dep: s.serviceDeps,
  task_dep: s.taskDeps,
  project_build: s.projectBuilds,
};

let cache: Map<string, TableMeta> | null = null;

export function tableMetas(): Map<string, TableMeta> {
  if (cache) return cache;
  const byTable = new Map<SQLiteTable, { type: string; def: EntityDef | null }>();
  for (const [type, def] of Object.entries(ENTITIES as Record<string, EntityDef>))
    byTable.set(def.table, { type, def });
  for (const [type, t] of Object.entries(JOIN_TABLES)) byTable.set(t, { type, def: null });
  cache = new Map();
  for (const t of Object.values(s)) {
    if (!(t instanceof SQLiteTable)) continue;
    const cfg = getTableConfig(t);
    const propOf = new Map(Object.entries(getTableColumns(t)).map(([prop, col]) => [col.name, prop]));
    const prop = (col: { name: string }) => propOf.get(col.name) ?? col.name;
    const pk = cfg.columns.filter((c) => c.primary).map(prop);
    const key = pk.length ? pk : (cfg.primaryKeys[0]?.columns.map(prop) ?? []);
    const reg = byTable.get(t);
    cache.set(cfg.name, {
      name: cfg.name,
      table: t,
      key,
      foreignKeys: cfg.foreignKeys.map((f) => {
        const r = f.reference();
        return {
          columns: r.columns.map(prop),
          table: getTableConfig(r.foreignTable).name,
          onDelete: f.onDelete,
        };
      }),
      entityType: reg?.type ?? null,
      def: reg?.def ?? null,
    });
  }
  return cache;
}

export function tableOfEntity(type: string): TableMeta | undefined {
  for (const m of tableMetas().values()) if (m.entityType === type) return m;
  return undefined;
}

export function metaOfTable(table: SQLiteTable): TableMeta {
  return tableMetas().get(getTableConfig(table).name)!;
}

/** "a" or "a:b" — the same form the audit log uses for join rows. */
export function rowKey(meta: TableMeta, row: Record<string, unknown>): string {
  return meta.key.map((k) => String(row[k])).join(':');
}

/** Tables that point at `name`, with the foreign key that does. */
export function referencing(name: string): Array<{ meta: TableMeta; fk: ForeignKeyMeta }> {
  const out: Array<{ meta: TableMeta; fk: ForeignKeyMeta }> = [];
  for (const meta of tableMetas().values())
    for (const fk of meta.foreignKeys) if (fk.table === name) out.push({ meta, fk });
  return out;
}
