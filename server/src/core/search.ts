import { sql } from 'drizzle-orm';
import type { SearchHit } from '@homenet/shared';
import type { Db } from '../db/client.js';
import { serverRegistries } from './registry.js';

/**
 * Turn free text into a safe FTS5 query: each token is quoted (so `-`, `:` etc. can't be
 * interpreted as operators) and prefix-matched, and all tokens must match.
 */
export function toFtsQuery(q: string): string | null {
  const tokens = q
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!tokens.length) return null;
  return tokens.map((t) => `"${t}"*`).join(' ');
}

export function registerCoreSearch(): void {
  serverRegistries.searchProviders.register({
    id: 'core.fts',
    order: 0,
    search: ({ db, siteId, q, limit }) => {
      const fts = toFtsQuery(q);
      if (!fts) return [];
      const rows = db.all<{
        entity_type: string;
        entity_id: string;
        url: string;
        title: string;
        snippet: string;
      }>(sql`
        SELECT entity_type, entity_id, url, title,
               snippet(search_index, 5, '[', ']', '…', 10) AS snippet
        FROM search_index
        WHERE search_index MATCH ${fts} AND (site_id = ${siteId} OR site_id IS NULL)
        ORDER BY bm25(search_index, 0, 0, 0, 0, 10.0, 1.0)
        LIMIT ${limit}`);
      return rows.map((r) => ({
        entityType: r.entity_type,
        entityId: r.entity_id,
        title: r.title,
        snippet: r.snippet,
        url: r.url,
      }));
    },
  });
}

export function searchAll(db: Db, siteId: string, q: string, limit: number): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const p of serverRegistries.searchProviders.list()) {
    try {
      hits.push(...p.search({ db, siteId, q, limit }));
    } catch {
      /* a failing provider must not break global search */
    }
    if (hits.length >= limit) break;
  }
  return hits.slice(0, limit);
}
