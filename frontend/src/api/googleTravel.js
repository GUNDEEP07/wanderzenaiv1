import { useEffect, useMemo, useState } from 'react';

/**
 * Google travel times and weather (Dec 28 2026, Gundeep: "Weather + travel times", drive +
 * transit, warn over the travel limit; weather on the trip page + companion only).
 *
 * Both come live from the backend (POST /route-times, GET /trip-weather) and are never saved —
 * Google's terms. Times are kept in memory for this page visit so moving between steps or route
 * cards doesn't ask again.
 */

const API_URL = import.meta.env.VITE_API_URL;

/** Hours a traveller is happy to spend between stops (same as the backend's COMFORT_HOURS). */
export const COMFORT_HOURS = { short: 2.5, medium: 4.5, long: Infinity };

const townOf = (b) => ({
  name: b?.name || '',
  region: b?.region || '',
  country: b?.country || '',
  ...(Number.isFinite(b?.lat) && Number.isFinite(b?.lng) ? { lat: b.lat, lng: b.lng } : {}),
});

/** A stable key for one leg (town → town). */
export const legKey = (a, b) => [a, b].map((t) => (Number.isFinite(t?.lat) && Number.isFinite(t?.lng)
  ? `${t.lat.toFixed(3)},${t.lng.toFixed(3)}`
  : [t?.name, t?.region, t?.country].filter(Boolean).join(', ').toLowerCase())).join('|');

/** Consecutive [from, to] pairs of a route's bases. */
export const legsOf = (bases) => (bases || []).slice(1).map((b, i) => [bases[i], b]);

/** 230 → "3 h 50", 45 → "45 min", null → "". */
export function formatMinutes(min) {
  if (typeof min !== 'number' || !(min >= 0)) return '';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

/** Legs Google can't route: flights, and stops reached by boat or ferry. */
const NO_GOOGLE_RE = /flight|plane|fly|boat|ferry|cruise|ship/i;
const TRANSIT_RE = /train|rail|shinkansen|express|metro|bus|coach/i;

/**
 * Google's time for a leg, or null when the route's own estimate is the better guide (same rule
 * as the backend's usableLeg): never for flight/boat legs, and not when Google's fastest time is
 * more than twice the estimate (Dec 28 2026: Hanoi → Hoi An "11 h 39 by car" is really a flight).
 */
export function usableLeg(toBase, leg) {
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

/** The faster of drive and transit, or null. */
export function fastestMin(leg) {
  const opts = [leg?.driveMin, leg?.transitMin].filter((m) => typeof m === 'number');
  return opts.length ? Math.min(...opts) : null;
}

/** "3 h 50 by car · 4 h 20 by public transport", or '' when Google had neither. */
export function legText(leg) {
  const parts = [];
  if (typeof leg?.driveMin === 'number') parts.push(`${formatMinutes(leg.driveMin)} by car`);
  if (typeof leg?.transitMin === 'number') parts.push(`${formatMinutes(leg.transitMin)} by public transport`);
  return parts.join(' · ');
}

/** Hours of the traveller's limit, as text ("2.5 h"), or '' when there is none. */
export const limitText = (comfort) => {
  const h = COMFORT_HOURS[comfort] ?? COMFORT_HOURS.medium;
  return Number.isFinite(h) ? `${h} h` : '';
};

/** True when even the fastest way is over the traveller's limit. */
export function overLimit(leg, comfort = 'medium') {
  const min = fastestMin(leg);
  const h = COMFORT_HOURS[comfort] ?? COMFORT_HOURS.medium;
  return min !== null && min > h * 60;
}

/**
 * The longest leg of a route by its fastest Google time, with its towns: { leg, from, to }, or null
 * when some leg has no usable Google time (not answered yet, a flight/ferry, or implausible) — then
 * the route's own estimate is shown instead.
 */
export function longestLeg(bases, times) {
  let best = null;
  for (const [a, b] of legsOf(bases)) {
    const leg = usableLeg(b, times[legKey(a, b)]);
    if (!leg) return null;
    const min = fastestMin(leg);
    if (min === null) continue;
    if (!best || min > fastestMin(best.leg)) best = { leg, from: a, to: b };
  }
  return best;
}

const cache = new Map(); // legKey → { driveMin, transitMin }
const pending = new Map(); // legKey → Promise

/** Ask the backend for every leg it hasn't answered yet (one request). */
export async function fetchLegTimes(pairs, { fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const todo = [];
  const seen = new Set();
  for (const [a, b] of pairs) {
    const k = legKey(a, b);
    if (cache.has(k) || pending.has(k) || seen.has(k)) continue;
    seen.add(k);
    todo.push([k, a, b]);
  }
  if (todo.length && API_URL && typeof globalThis.fetch === 'function') {
    const req = (async () => {
      const res = await fetchImpl(`${API_URL}/route-times`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ legs: todo.slice(0, 15).map(([, a, b]) => ({ from: townOf(a), to: townOf(b) })) }),
      });
      if (!res.ok) throw new Error(`route-times ${res.status}`);
      const data = await res.json();
      todo.slice(0, 15).forEach(([k], i) => { if (data.legs?.[i]) cache.set(k, data.legs[i]); });
    })();
    todo.forEach(([k]) => pending.set(k, req));
    try { await req; } catch { /* the estimate stays on screen */ } finally { todo.forEach(([k]) => pending.delete(k)); }
  }
  await Promise.all(pairs.map(([a, b]) => pending.get(legKey(a, b))).filter(Boolean).map((p) => p.catch(() => {})));
  return Object.fromEntries(pairs.map(([a, b]) => [legKey(a, b), cache.get(legKey(a, b))]).filter(([, v]) => v));
}

/**
 * Google times for the legs of one or more routes: { [legKey]: { driveMin, transitMin } }.
 * Re-asks only when the set of legs changes.
 */
export function useLegTimes(routes) {
  const pairs = useMemo(() => (routes || []).flatMap((bases) => legsOf(bases)), [routes]);
  const sig = pairs.map(([a, b]) => legKey(a, b)).join(';');
  const [times, setTimes] = useState(() => Object.fromEntries(pairs.map(([a, b]) => [legKey(a, b), cache.get(legKey(a, b))]).filter(([, v]) => v)));
  useEffect(() => {
    if (!pairs.length) return undefined;
    let alive = true;
    fetchLegTimes(pairs).then((t) => { if (alive) setTimes(t); }).catch(() => {});
    return () => { alive = false; };
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return times;
}

/** Trip weather for the owner: { days: [{dayNumber, date, base, maxC, minC, rainPct, condition, type, icon, rainy}], opensOn } */
export async function fetchTripWeather(id, token, { fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  if (!API_URL || !id || !token || typeof globalThis.fetch !== 'function') return { days: [] };
  const res = await fetchImpl(`${API_URL}/trip-weather?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return { days: [] };
  const data = await res.json();
  return { days: Array.isArray(data.days) ? data.days : [], opensOn: data.opensOn || null };
}

/** A small emoji for Google's condition type (no icon images needed). */
export function weatherEmoji(type = '') {
  const t = String(type).toUpperCase();
  if (/THUNDER/.test(t)) return '⛈️';
  if (/SNOW|SLEET|HAIL|ICE/.test(t)) return '🌨️';
  if (/RAIN|SHOWER|DRIZZLE/.test(t)) return '🌧️';
  if (/FOG|HAZE|MIST/.test(t)) return '🌫️';
  if (/WIND/.test(t)) return '💨';
  if (/PARTLY|MOSTLY_CLEAR|SCATTERED/.test(t)) return '⛅';
  if (/CLOUD|OVERCAST/.test(t)) return '☁️';
  if (/CLEAR|SUNNY/.test(t)) return '☀️';
  return '🌤️';
}

export const _cache = cache;
