/**
 * Gas price helpers, as plain functions (tested without the app).
 *
 * Prices come from Google's Places API (New): a Nearby Search around a position or a Text Search
 * for a ZIP code or town, asking only for gas stations and their `fuelOptions`. Google gives US
 * prices in dollars per gallon. Distances are straight-line miles from where you searched.
 */

export const DEFAULT_API = 'https://places.googleapis.com/v1/';
export const FIELD_MASK =
  'places.id,places.displayName,places.formattedAddress,places.location,places.fuelOptions';

/** Our grades and Google's fuel types. */
export const GRADES = {
  regular: { label: 'Regular', google: 'REGULAR_UNLEADED' },
  midgrade: { label: 'Midgrade', google: 'MIDGRADE' },
  premium: { label: 'Premium', google: 'PREMIUM' },
  diesel: { label: 'Diesel', google: 'DIESEL' },
};
const BY_GOOGLE = Object.fromEntries(Object.entries(GRADES).map(([k, g]) => [g.google, k]));

/** A price older than this many days is flagged: stations don't always report daily. */
export const STALE_DAYS = 3;
const METERS_PER_MILE = 1609.344;
/** Nearby Search takes a radius of at most 50 km. */
const MAX_RADIUS_M = 50_000;

/** The API base from the settings' address list (the first http(s) one), ending in "/". */
export function apiBase(lines) {
  const first = (lines ?? []).map((l) => String(l).trim()).find((l) => /^https?:\/\//i.test(l));
  const base = first || DEFAULT_API;
  return base.endsWith('/') ? base : `${base}/`;
}

/** The request for a search: { lat, lng } → Nearby Search; { place } → Text Search. */
export function searchRequest(base, q, radiusMiles) {
  if (q.lat != null && q.lng != null) {
    const radius = Math.min(MAX_RADIUS_M, Math.max(500, Math.round(radiusMiles * METERS_PER_MILE)));
    return {
      url: `${base}places:searchNearby`,
      body: {
        includedTypes: ['gas_station'],
        maxResultCount: 20,
        rankPreference: 'DISTANCE',
        locationRestriction: { circle: { center: { latitude: q.lat, longitude: q.lng }, radius } },
      },
    };
  }
  return {
    url: `${base}places:searchText`,
    body: {
      textQuery: `gas stations in ${q.place}`,
      includedType: 'gas_station',
      strictTypeFiltering: true,
      pageSize: 20,
    },
  };
}

/**
 * Check what the page asked for: a position (rounded by the app) or a place typed in.
 * Returns { lat, lng } or { place }, or throws with a message for the page.
 */
export function parseQuery(params, fallbackPlace) {
  const p = params ?? {};
  if (p.lat != null || p.lng != null) {
    const lat = Number(p.lat);
    const lng = Number(p.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
      throw new Error('That position is not a latitude and longitude');
    return { lat: Math.round(lat * 1000) / 1000, lng: Math.round(lng * 1000) / 1000 };
  }
  const place = String(p.place ?? '').trim() || String(fallbackPlace ?? '').trim();
  if (!place) throw new Error('Use your location, or type a ZIP code or town');
  if (place.length > 100) throw new Error('Keep the place to 100 characters');
  return { place };
}

/** Google's Money ({ units: "3", nanos: 299000000 }) → dollars (3.299), or null. */
export function money(m) {
  if (!m || (m.units == null && m.nanos == null)) return null;
  const v = Number(m.units ?? 0) + Number(m.nanos ?? 0) / 1e9;
  return Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : null;
}

/** Straight-line miles between two { lat, lng }. */
export function haversineMiles(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A Places response → stations with their prices by grade; distances from origin if given. */
export function parsePlaces(json, origin) {
  const out = [];
  for (const p of json?.places ?? []) {
    const lat = Number(p.location?.latitude);
    const lng = Number(p.location?.longitude);
    const prices = {};
    for (const fp of p.fuelOptions?.fuelPrices ?? []) {
      const grade = BY_GOOGLE[fp.type];
      const price = money(fp.price);
      if (!grade || price == null) continue;
      if (fp.price?.currencyCode && fp.price.currencyCode !== 'USD') continue;
      prices[grade] = { price, updated: fp.updateTime ?? null };
    }
    const hasPos = Number.isFinite(lat) && Number.isFinite(lng);
    out.push({
      id: String(p.id ?? ''),
      name: String(p.displayName?.text ?? 'Gas station'),
      address: String(p.formattedAddress ?? ''),
      lat: hasPos ? lat : null,
      lng: hasPos ? lng : null,
      miles: origin && hasPos ? Math.round(haversineMiles(origin, { lat, lng }) * 10) / 10 : null,
      prices,
    });
  }
  return out;
}

/** Whole days from an ISO time to `now` (a Date), or null. */
export function ageDays(iso, now) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

/**
 * Stations with a price for the grade, cheapest first. Each gets `netSaving`: what a full tank
 * there saves against the reference station, less the gas burned driving the extra distance
 * there and back. The reference is the nearest station with that grade when distances are known,
 * else the dearest one listed (so the saving is "at most this much").
 */
export function rankStations(stations, grade, opts, now = new Date()) {
  const tank = Math.max(1, Number(opts.tankGallons) || 12);
  const mpg = Math.max(1, Number(opts.mpg) || 25);
  const rows = stations
    .filter((s) => s.prices[grade])
    .map((s) => ({ ...s, price: s.prices[grade].price, updated: s.prices[grade].updated }));
  if (!rows.length) return { rows: [], reference: null };
  const withMiles = rows.filter((r) => r.miles != null);
  const ref =
    withMiles.length === rows.length
      ? withMiles.reduce((a, b) => (b.miles < a.miles ? b : a))
      : rows.reduce((a, b) => (b.price > a.price ? b : a));
  const out = rows
    .map((r) => {
      const extraMiles = r.miles != null && ref.miles != null ? Math.max(0, r.miles - ref.miles) * 2 : 0;
      const driveCost = (extraMiles / mpg) * r.price;
      const days = ageDays(r.updated, now);
      return {
        id: r.id,
        name: r.name,
        address: r.address,
        miles: r.miles,
        price: r.price,
        updated: r.updated,
        stale: days != null && days > STALE_DAYS,
        netSaving: Math.round(((ref.price - r.price) * tank - driveCost) * 100) / 100,
        reference: r.id === ref.id,
      };
    })
    .sort((a, b) => a.price - b.price || (a.miles ?? 0) - (b.miles ?? 0));
  return { rows: out, reference: { id: ref.id, name: ref.name, price: ref.price } };
}

/** "$3.29", "3.299", "3.29 9/10" → dollars per gallon (3 decimals), or null if not a pump price. */
export function parseUsd(v) {
  let s = String(v ?? '').trim();
  const tenths = s.match(/^\$?\s*(\d+\.\d{2})\s*9\/10$/);
  if (tenths) s = `${tenths[1]}9`;
  s = s.replace(/^\$\s*/, '');
  if (!/^\d{1,2}(\.\d{1,3})?$/.test(s)) return null;
  const n = Number(s);
  return n >= 0.5 && n <= 20 ? Math.round(n * 1000) / 1000 : null;
}

/** A price you saw yourself → a log entry, or throws with a message for the page. */
export function logEntry(input, today, id) {
  const station = String(input?.station ?? '').trim();
  if (!station) throw new Error('Which station?');
  if (station.length > 80) throw new Error('Keep the station to 80 characters');
  const grade = String(input?.grade ?? 'regular');
  if (!GRADES[grade]) throw new Error('Pick a grade');
  const price = parseUsd(input?.price);
  if (price == null) throw new Error('A price per gallon, such as 3.299');
  const date = String(input?.date ?? '').trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) throw new Error('A date no later than today');
  const note = String(input?.note ?? '')
    .trim()
    .slice(0, 200);
  return { id, station, grade, price, date, note };
}

/** The cheapest logged price per grade within `days` of today. */
export function cheapestLogged(log, today, days = 7) {
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - days);
  const since = from.toISOString().slice(0, 10);
  const best = {};
  for (const e of log ?? []) {
    if (e.date < since) continue;
    const cur = best[e.grade];
    if (!cur || e.price < cur.price || (e.price === cur.price && e.date > cur.date)) best[e.grade] = e;
  }
  return best;
}

/** The key a search's answer is kept under, so the same search soon after doesn't ask again. */
export function cacheKey(q, radiusMiles) {
  return q.place != null
    ? `t:${q.place.toLowerCase().replace(/\s+/g, ' ')}`
    : `n:${q.lat},${q.lng},${radiusMiles}`;
}

/** Google's error body → a short message. */
export function apiError(status, text) {
  let msg = '';
  try {
    msg = JSON.parse(text)?.error?.message ?? '';
  } catch {
    // Not JSON.
  }
  if (status === 403 || status === 401)
    return `Google refused the key (${status}): ${msg || 'check that the Places API (New) is enabled for it'}`;
  if (status === 429) return 'Google says too many requests: try again later';
  return `Google answered ${status}${msg ? `: ${msg}` : ''}`;
}
