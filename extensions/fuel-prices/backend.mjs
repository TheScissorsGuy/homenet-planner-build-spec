/**
 * Gas prices: asks Google's Places API for the stations near a position or a place, and keeps a
 * log of prices you saw yourself. It reaches only the API address in its settings, and only when
 * you search; the server adds the API key from its environment (this code never sees it).
 */
import {
  FIELD_MASK,
  GRADES,
  apiBase,
  apiError,
  cacheKey,
  cheapestLogged,
  logEntry,
  parsePlaces,
  parseQuery,
  rankStations,
  searchRequest,
} from './fuel.mjs';

const LOG_MAX = 200;
const CACHE_MAX = 20;
const today = () => new Date().toISOString().slice(0, 10);

async function getLog(host) {
  return (await host.storage.get('log')) ?? [];
}

function options(s) {
  return {
    grade: GRADES[s.grade] ? s.grade : 'regular',
    radiusMiles: Number(s.radiusMiles) || 5,
    tankGallons: Number(s.tankGallons) || 12,
    mpg: Number(s.mpg) || 25,
    cacheMinutes: Math.max(0, Number(s.cacheMinutes) || 0),
  };
}

async function places(host, q, o) {
  const s = host.settings();
  const key = cacheKey(q, o.radiusMiles);
  const cache = (await host.storage.get('cache')) ?? {};
  const hit = cache[key];
  if (hit && Date.now() - Date.parse(hit.at) < o.cacheMinutes * 60_000) return { ...hit, cached: true };
  const { url, body } = searchRequest(apiBase(s.endpoint), q, o.radiusMiles);
  const res = await host.fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-fieldmask': FIELD_MASK },
    body: JSON.stringify(body),
    credential: 'google',
  });
  if (!res.ok) throw new Error(apiError(res.status, res.text));
  let json;
  try {
    json = JSON.parse(res.text);
  } catch {
    throw new Error('Google sent something that is not JSON');
  }
  const entry = { at: new Date().toISOString(), stations: parsePlaces(json, q.place == null ? q : null) };
  cache[key] = entry;
  const keys = Object.keys(cache).sort((a, b) => cache[b].at.localeCompare(cache[a].at));
  for (const k of keys.slice(CACHE_MAX)) delete cache[k];
  await host.storage.set('cache', cache);
  return { ...entry, cached: false };
}

async function search(host, params) {
  const s = host.settings();
  const o = options(s);
  const q = parseQuery(params, s.place);
  const grade = GRADES[params?.grade] ? params.grade : o.grade;
  const got = await places(host, q, o);
  const ranked = rankStations(got.stations, grade, o);
  const result = {
    at: got.at,
    cached: got.cached,
    query: q.place != null ? { place: q.place } : { lat: q.lat, lng: q.lng, radiusMiles: o.radiusMiles },
    grade,
    stations: got.stations.length,
    withoutPrice: got.stations.length - ranked.rows.length,
    ...ranked,
  };
  await host.storage.set('last', result);
  host.log.info(
    `Searched ${q.place != null ? 'a place' : 'near a position'}: ${got.stations.length} station(s)${got.cached ? ' (kept from earlier)' : ''}`,
  );
  return result;
}

export default {
  rpc: {
    status: async (params, ctx, host) => {
      const s = host.settings();
      const log = await getLog(host);
      return {
        settings: { ...options(s), place: s.place || '' },
        grades: Object.fromEntries(Object.entries(GRADES).map(([k, g]) => [k, g.label])),
        last: await host.storage.get('last'),
        log,
        cheapest: cheapestLogged(log, today()),
      };
    },
    search: (params, ctx, host) => search(host, params),
    addPrice: async (params, ctx, host) => {
      const log = await getLog(host);
      const e = logEntry(
        params,
        today(),
        `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      );
      const next = [e, ...log].sort((a, b) => b.date.localeCompare(a.date)).slice(0, LOG_MAX);
      await host.storage.set('log', next);
      return e;
    },
    deletePrice: async (params, ctx, host) => {
      const log = await getLog(host);
      await host.storage.set(
        'log',
        log.filter((e) => e.id !== params?.id),
      );
      return null;
    },
  },
};
