import { useEffect, useState } from 'react';
import { formatMinutes } from './googleTravel';
import { fetchPlaceDetails } from './googlePlaces';

/**
 * Airports for the chosen route (Dec 31 2026): the first stop's arrival airport and the last
 * stop's airport home, checked on Google Places by POST /route-airports. Google's names and times
 * are live only (kept in memory for this visit); the route keeps only the placeId plus our own hint
 * (name, IATA code, hours) — see backend airports.js.
 */

const API_URL = import.meta.env.VITE_API_URL;
/** Over this many hours between the airport and the stop, warn: that day is mostly the journey. */
export const FAR_HOURS = 3;

const townOf = (b) => ({
  name: b?.name || '',
  region: b?.region || '',
  country: b?.country || '',
  ...(Number.isFinite(b?.lat) && Number.isFinite(b?.lng) ? { lat: b.lat, lng: b.lng } : {}),
});

const stopKey = (role, b) => JSON.stringify([role, b?.name, b?.lat, b?.lng, b?.airport?.code, b?.airport?.name]);

const cache = new Map(); // stopKey → Promise<result|null>
export function _clearAirports() { cache.clear(); }

/** Ask once per stop per visit. Resolves to { best, others, hintFound } or null (Google unavailable). */
export function fetchStopAirport(role, stop, { fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const key = stopKey(role, stop);
  if (!cache.has(key)) {
    const p = (async () => {
      if (!API_URL || !stop?.name) return null;
      const res = await fetchImpl(`${API_URL}/route-airports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stops: [{ role, ...townOf(stop), ...(stop.airport ? { airport: stop.airport } : {}) }] }),
      });
      if (!res.ok) throw new Error(`route-airports ${res.status}`);
      const data = await res.json();
      return data.airports?.[0] || null;
    })().catch(() => { cache.delete(key); return null; });
    cache.set(key, p);
  }
  return cache.get(key);
}

/**
 * Live airport checks for the first and last stop: { arrive, depart, loading }.
 * Each is the endpoint's { best, others, hintFound } or null.
 */
export function useRouteAirports(bases) {
  const first = bases?.[0] || null;
  const last = bases?.length ? bases[bases.length - 1] : null;
  const k = `${stopKey('arrive', first)}|${stopKey('depart', last)}`;
  const [state, setState] = useState({ key: null, arrive: null, depart: null });
  useEffect(() => {
    if (!first) return undefined;
    let live = true;
    Promise.all([fetchStopAirport('arrive', first), fetchStopAirport('depart', last)])
      .then(([arrive, depart]) => { if (live) setState({ key: k, arrive, depart }); });
    return () => { live = false; };
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === k ? { arrive: state.arrive, depart: state.depart, loading: false } : { arrive: null, depart: null, loading: !!first };
}

/** Hours between airport and stop: Google's fastest time when sane, else our hint (islands, ferries). */
export function airportHours(a) {
  const g = [a?.driveMin, a?.transitMin].filter((m) => typeof m === 'number');
  const google = g.length ? Math.min(...g) / 60 : null;
  if (google !== null && a?.hours > 0 && google > a.hours * 2) return a.hours;
  return google ?? a?.hours ?? null;
}

/** "45 min" / "2 h 30" from hours, '' when unknown. */
export const hoursLabel = (h) => (h > 0 ? formatMinutes(Math.round((h * 60) / 5) * 5) : '');

/**
 * What the route keeps for one end: our hint's name/code/hours when Google confirmed it, only the
 * placeId when the traveller took Google's airport (Google's name is never stored), the bare hint
 * when Google couldn't check.
 */
export function choiceFor(role, stop, result, pickedId = null) {
  if (!stop) return null;
  const hint = stop.airport || null;
  const all = result ? [result.best, ...(result.others || [])].filter(Boolean) : [];
  const chosen = (pickedId && all.find((a) => a.placeId === pickedId)) || result?.best || null;
  if (!chosen) {
    return hint ? { placeId: null, code: hint.code || null, name: hint.name || null, hours: hint.hours ?? null, near: stop.name } : null;
  }
  if (chosen.fromHint) return { placeId: chosen.placeId, code: hint?.code || null, name: hint?.name || null, hours: hint?.hours ?? null, near: stop.name, ...(pickedId ? { picked: true } : {}) };
  return { placeId: chosen.placeId, code: null, name: null, hours: null, near: stop.name, ...(pickedId ? { picked: true } : {}) };
}

/** "Da Nang International Airport (DAD)" from a hint / choice / Google result. */
export function airportName(a, liveName = '') {
  const name = a?.name || liveName || '';
  if (name && a?.code) return name.includes(a.code) ? name : `${name} (${a.code})`;
  return name || a?.code || '';
}

/** Same comparison the route uses to decide whether to save again. */
export const sameChoice = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

/**
 * The airports a saved route uses (same rule as the backend's routeAirports): the checked choice when
 * it still belongs to the first/last stop, else that stop's own hint.
 */
export function routeEnds(route) {
  const bases = route?.bases || [];
  const first = bases[0] || null;
  const last = bases[bases.length - 1] || null;
  const pick = (choice, stop) => {
    if (!stop) return null;
    if (choice && String(choice.near || '').toLowerCase() === String(stop.name || '').toLowerCase()) return choice;
    const h = stop.airport;
    return h ? { placeId: null, code: h.code || null, name: h.name || null, hours: h.hours ?? null, near: stop.name } : null;
  };
  return { arrive: pick(route?.airports?.arrive, first), depart: pick(route?.airports?.depart, last) };
}

/**
 * What a flight search should say for each end: the IATA code, else the airport's name (our hint's,
 * or Google's looked up live for a placeId-only choice), else '' (the caller falls back to the town).
 */
export function useFlightAirports(route) {
  const { arrive, depart } = routeEnds(route);
  const need = [arrive, depart].filter((a) => a && !a.code && !a.name && a.placeId).map((a) => a.placeId);
  const [live, setLive] = useState({});
  const key = need.join(',');
  useEffect(() => {
    if (!key) return undefined;
    let on = true;
    fetchPlaceDetails(key.split(',')).then((d) => { if (on) setLive(d || {}); }).catch(() => {});
    return () => { on = false; };
  }, [key]);
  const label = (a) => (a ? (a.code || a.name || live[a.placeId]?.name || '') : '');
  return { arrive: label(arrive), depart: label(depart), arriveName: arrive ? airportName(arrive, live[arrive.placeId]?.name) : '', departName: depart ? airportName(depart, live[depart.placeId]?.name) : '' };
}
