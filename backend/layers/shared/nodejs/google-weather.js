'use strict';

/**
 * Google Weather API — daily forecast for the towns of a trip (Gundeep, Dec 28 2026: weather on
 * the trip page and in the trip companion, not in the PDF or email).
 *
 * forecast.days:lookup returns up to 10 days from today. Live use only: nothing is stored; a short
 * in-memory cache per Lambda container (3 h, rounded coordinates) keeps repeat page views cheap.
 * Bills as "Weather Usage" (Essentials).
 */

const URL = 'https://weather.googleapis.com/v1/forecast/days:lookup';
const TIMEOUT_MS = 6000;
const CACHE_MS = 3 * 3600 * 1000;
const CACHE_MAX = 300;
const FORECAST_DAYS = 10;
/** From this chance of rain we suggest an indoor swap on the trip page. */
const RAINY_PCT = 60;

const cache = new Map();

function apiKey() {
  return process.env.GOOGLE_PLACES_API_KEY || '';
}
function enabled() {
  return !!apiKey();
}

const round1 = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null);
const ymd = (d) => (d && d.year && d.month && d.day
  ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
  : null);

/** One forecast day from Google in our shape. */
function normalizeDay(f) {
  if (!f || typeof f !== 'object') return null;
  const date = ymd(f.displayDate);
  if (!date) return null;
  const day = f.daytimeForecast || {};
  const cond = day.weatherCondition || {};
  const pct = day.precipitation?.probability?.percent;
  return {
    date,
    maxC: round1(f.maxTemperature?.degrees),
    minC: round1(f.minTemperature?.degrees),
    rainPct: typeof pct === 'number' ? Math.max(0, Math.min(100, Math.round(pct))) : null,
    condition: typeof cond.description?.text === 'string' ? cond.description.text.slice(0, 60) : null,
    type: typeof cond.type === 'string' ? cond.type.slice(0, 40) : null,
    icon: typeof cond.iconBaseUri === 'string' && /^https:\/\/maps\.gstatic\.com\//.test(cond.iconBaseUri) ? cond.iconBaseUri : null,
  };
}

/**
 * Daily forecast for a point, today + 9 days. Throws on Google errors (callers treat that as
 * "no weather").
 * @returns {Promise<Array<{date, maxC, minC, rainPct, condition, type, icon}>>}
 */
async function dailyForecast({ lat, lng }, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!enabled()) throw new Error('GOOGLE_PLACES_API_KEY not set');
  if (!(Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180)) {
    throw new Error('lat/lng required');
  }
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const qs = new URLSearchParams({
    'location.latitude': String(lat),
    'location.longitude': String(lng),
    days: String(FORECAST_DAYS),
    pageSize: String(FORECAST_DAYS),
    unitsSystem: 'METRIC',
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${URL}?${qs}`, { headers: { 'X-Goog-Api-Key': apiKey() }, signal: controller.signal });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Google Weather ${res.status}: ${t.slice(0, 160)}`);
    }
    const data = await res.json();
    const value = (Array.isArray(data.forecastDays) ? data.forecastDays : []).map(normalizeDay).filter(Boolean);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: now, value });
    return value;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * "YYYY-MM-DD" of trip day n (1-based). A 'YYYY-MM-DD' string is taken as that calendar day; a
 * Date as its local calendar day, because node-postgres turns a DATE column into local midnight
 * (reading it in UTC shifted trips a day early whenever the server wasn't on UTC).
 */
function dateOfTripDay(startDate, n) {
  let y; let m; let d;
  if (startDate instanceof Date) {
    if (Number.isNaN(startDate.getTime())) return null;
    [y, m, d] = [startDate.getFullYear(), startDate.getMonth(), startDate.getDate()];
  } else {
    const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(startDate || ''));
    if (!hit) return null;
    [y, m, d] = [Number(hit[1]), Number(hit[2]) - 1, Number(hit[3])];
  }
  return new Date(Date.UTC(y, m, d + n - 1)).toISOString().slice(0, 10);
}

/**
 * Which trip days fall inside Google's forecast window, and which town each one is in.
 * @param {{ travelDate: string|Date, days: Array<{dayNumber:number, base?:string}>, bases: Array<{name, lat, lng}>, today: string }}
 * @returns {{ inWindow: Array<{dayNumber, date, base}>, opensOn: string|null }}
 *   opensOn: the date the first trip day enters the window, when none is in it yet.
 */
function forecastPlan({ travelDate, days, bases, today }) {
  const out = [];
  let firstDate = null;
  const last = dateOfTripDay(today, FORECAST_DAYS);
  for (const d of days || []) {
    const n = Number(d?.dayNumber);
    if (!(n >= 1)) continue;
    const date = dateOfTripDay(travelDate, n);
    if (!date) continue;
    if (!firstDate || date < firstDate) firstDate = date;
    if (date < today || date > last) continue;
    const name = String(d.base || '').split(',')[0].trim().toLowerCase();
    const base = (bases || []).find((b) => String(b?.name || '').toLowerCase() === name) || (bases || [])[0] || null;
    if (base) out.push({ dayNumber: n, date, base });
  }
  let opensOn = null;
  if (!out.length && firstDate && firstDate > last) {
    opensOn = dateOfTripDay(firstDate, -(FORECAST_DAYS - 2)); // first day becomes the 10th forecast day
  }
  return { inWindow: out, opensOn };
}

/** Prompt lines for the trip companion, '' when there is no forecast. */
function formatForecastForPrompt(rows) {
  const lines = (rows || []).filter(Boolean).map((r) =>
    `- Day ${r.dayNumber} (${r.date}, ${r.base}): ${r.condition || 'forecast'}, ${r.minC ?? '?'}–${r.maxC ?? '?'} °C, ${r.rainPct ?? '?'}% chance of rain`);
  return lines.length ? `\n\nFORECAST for the trip days within the next 10 days (Google Weather, can change):\n${lines.join('\n')}` : '';
}

module.exports = {
  enabled,
  dailyForecast,
  normalizeDay,
  forecastPlan,
  dateOfTripDay,
  formatForecastForPrompt,
  RAINY_PCT,
  FORECAST_DAYS,
  _cache: cache,
};
