'use strict';

/**
 * Google Routes API — real travel times between the towns of a route (Gundeep, Dec 28 2026:
 * "Weather + travel times", drive + transit, warn when a leg is over the traveller's limit).
 *
 * Only minutes leave this module, and callers use them live: in the planner, on the trip page and
 * in the generator's prompt. Nothing from Google is stored (Google Maps Platform terms), so the
 * saved route keeps its own estimate and this is asked again when needed. A short in-memory cache
 * per Lambda container avoids repeat calls while one person moves between steps.
 *
 * Request: POST computeRoutes with a field mask (routes.duration,routes.distanceMeters), travelMode
 * DRIVE or TRANSIT. No traffic, no Pro features, so it bills as Compute Routes Essentials.
 */

const URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const TIMEOUT_MS = 6000;
const CACHE_MS = 6 * 3600 * 1000;
const CACHE_MAX = 500;
const MODES = { drive: 'DRIVE', transit: 'TRANSIT' };

/** Hours a traveller is happy to spend between stops (same as curated-routes COMFORT_HOURS). */
const COMFORT_HOURS = { short: 2.5, medium: 4.5, long: Infinity };

const cache = new Map();

function apiKey() {
  return process.env.GOOGLE_PLACES_API_KEY || '';
}
function enabled() {
  return !!apiKey();
}

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>{}`$\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const coord = (v, lim) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim ? v : null);

/**
 * A town as a Routes waypoint: coordinates when we have both, else "Name, Region, Country".
 * @returns {{ waypoint: object, key: string } | null}
 */
function waypointOf(town) {
  if (!town || typeof town !== 'object') return null;
  const lat = coord(town.lat, 90);
  const lng = coord(town.lng, 180);
  if (lat !== null && lng !== null) {
    return { waypoint: { location: { latLng: { latitude: lat, longitude: lng } } }, key: `${lat.toFixed(3)},${lng.toFixed(3)}` };
  }
  const address = [clean(town.name, 80), clean(town.region, 80), clean(town.country, 60)].filter(Boolean).join(', ');
  return address ? { waypoint: { address }, key: address.toLowerCase() } : null;
}

/** "13800s" → 230 (minutes), or null. */
function minutesOf(duration) {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(String(duration || ''));
  return m ? Math.round(Number(m[1]) / 60) : null;
}

async function callRoutes(from, to, mode, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey(),
        'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
      },
      body: JSON.stringify({ origin: from, destination: to, travelMode: MODES[mode] }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Google Routes ${res.status}: ${t.slice(0, 160)}`);
    }
    const data = await res.json();
    const route = Array.isArray(data.routes) ? data.routes[0] : null;
    // TRANSIT with no service between the towns answers 200 with no routes.
    return route ? minutesOf(route.duration) : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Drive and transit minutes from one town to the next. Each mode is best-effort: a failure or
 * "no route" gives null for that mode, never an exception.
 * @returns {Promise<{ driveMin: number|null, transitMin: number|null }>}
 */
async function legTimes(fromTown, toTown, { fetchImpl = fetch, now = Date.now() } = {}) {
  const a = waypointOf(fromTown);
  const b = waypointOf(toTown);
  if (!a || !b || !enabled()) return { driveMin: null, transitMin: null };
  const key = `${a.key}|${b.key}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const [driveMin, transitMin] = await Promise.all(Object.keys(MODES).map((mode) =>
    callRoutes(a.waypoint, b.waypoint, mode, fetchImpl).catch(() => undefined)));
  const value = { driveMin: driveMin ?? null, transitMin: transitMin ?? null };
  // Don't remember a total failure: the next call should try Google again.
  if (driveMin !== undefined || transitMin !== undefined) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: now, value });
  }
  return value;
}

/** Legs Google can't route: flights, and stops reached by boat or ferry (Lan Ha Bay, islands). */
const NO_GOOGLE_RE = /flight|plane|fly|boat|ferry|cruise|ship/i;
const TRANSIT_RE = /train|rail|shinkansen|express|metro|bus|coach/i;

/**
 * Google's time for a leg, or null when it shouldn't be trusted (live test Dec 28 2026: Hanoi → Hoi An
 * is a flight but Google said "11 h 39 by car"; Ninh Binh → Lan Ha Bay needs a ferry and Google said
 * "6 h 49 by public transport" against a 3 h route). Rules: never for flight/boat legs, and not when
 * the fastest Google time is more than twice the route's own estimate.
 * @param {object} toBase the base the leg arrives at (its transferIn describes the leg)
 */
function usableLeg(toBase, leg) {
  if (!leg) return null;
  const t = toBase?.transferIn;
  if (t && NO_GOOGLE_RE.test(`${t.mode || ''} ${t.note || ''}`)) return null;
  // Google has no rail times in some countries (Japan: Hakone → Kyoto "4 h 55 by car" against a
  // ~2.5 h bullet train, UAT Dec 29 2026). A train/bus leg with only a car time isn't the fastest way.
  if (typeof leg.transitMin !== 'number' && t && TRANSIT_RE.test(`${t.mode || ''} ${t.note || ''}`)) return null;
  const fast = fastestMin(leg);
  if (fast === null) return null;
  const est = Number(t?.hours);
  if (est > 0 && fast > est * 60 * 2) return null;
  return leg;
}

/** The faster of the two modes, or null. */
function fastestMin(leg) {
  const opts = [leg?.driveMin, leg?.transitMin].filter((m) => typeof m === 'number');
  return opts.length ? Math.min(...opts) : null;
}

/** True when even the fastest way is over the traveller's limit ('short' | 'medium' | 'long'). */
function overLimit(leg, comfort = 'medium') {
  const min = fastestMin(leg);
  const hours = COMFORT_HOURS[comfort] ?? COMFORT_HOURS.medium;
  return min !== null && min > hours * 60;
}

/** 230 → "3 h 50", 45 → "45 min". */
function formatMinutes(min) {
  if (typeof min !== 'number' || !(min >= 0)) return '';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

/** Prompt lines for the generator: real times from Google Maps, '' when there are none. */
function formatLegsForPrompt(bases, legs) {
  const lines = [];
  (legs || []).forEach((leg, i) => {
    const from = bases?.[i];
    const to = bases?.[i + 1];
    if (!from || !to || !usableLeg(to, leg)) return;
    const parts = [];
    if (typeof leg.driveMin === 'number') parts.push(`${formatMinutes(leg.driveMin)} by car`);
    if (typeof leg.transitMin === 'number') parts.push(`${formatMinutes(leg.transitMin)} by public transport`);
    if (parts.length) lines.push(`- ${clean(from.name, 80)} → ${clean(to.name, 80)}: ${parts.join(', ')}`);
  });
  return lines.length
    ? `\n\nREAL TRAVEL TIMES between the bases (Google Maps, door to door is a little longer). Use these for the travel days instead of guessing:\n${lines.join('\n')}`
    : '';
}

/** Consecutive pairs of a route's bases, for legTimes. */
function legsOf(bases) {
  const out = [];
  for (let i = 0; i + 1 < (bases || []).length; i += 1) out.push([bases[i], bases[i + 1]]);
  return out;
}

module.exports = {
  enabled,
  legTimes,
  legsOf,
  fastestMin,
  usableLeg,
  overLimit,
  formatMinutes,
  formatLegsForPrompt,
  waypointOf,
  minutesOf,
  COMFORT_HOURS,
  _cache: cache,
};
