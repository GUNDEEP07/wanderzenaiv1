'use strict';

/**
 * Airports for a route (Dec 31 2026, Gundeep: "build me logic around airport issues … check for
 * airport from google places api"). UAT found the last day ignoring the flight home and flight links
 * pointing at towns with no airport.
 *
 * 1. Every route stop can carry an airport HINT — ours, never Google's: hand-checked for curated
 *    routes (curated-routes.js GATEWAYS), asked of Claude for AI routes.
 *      base.airport = { name, code (IATA), hours (door to door from the stop) }
 * 2. The planner checks the first stop's and last stop's airport on Google Places (POST
 *    /route-airports, live): the hint must be a real airport near the stop; otherwise Google's
 *    nearest airport is offered instead. Google content is live only, so the route keeps
 *      route.airports = { arrive, depart }, each { placeId, code, name, hours, near }
 *    where code/name/hours come from OUR hint (null when the traveller took Google's airport) and
 *    placeId is the only Google field (allowed by Google's terms).
 * 3. The generator plans Day 1 around the arrival and the last day around the flight home
 *    (airportPromptText); a missing name/time is looked up live and used in the prompt only.
 */

const PLACE_ID_RE = /^[A-Za-z0-9_-]{10,300}$/;
const CODE_RE = /^[A-Z]{3}$/;
/** An airport further than this from the stop isn't "its" airport. */
const MAX_KM = 400;
/** Over this many hours from the airport, Day 1 / the last day is mostly the journey. */
const FAR_HOURS = 3;
/** Google "airports" that don't have passenger flights. */
const NOT_PASSENGER_RE = /airstrip|airfield|heliport|helipad|helicopter|military|air ?base|air force|aero ?club|flying club|flying school|gliding|glider|seaplane|thủy phi cơ|skydiv|ultralight|cargo/i;
/**
 * Airports that aren't open (live test Dec 31 2026: "Old Luang Prabang Airport" beat the real one
 * 2 km further; Sapa's offered "Dự án Cảng hàng không Sapa" — the airport PROJECT).
 */
const NOT_OPEN_RE = /\b(old|former|disused|abandoned|defunct|proposed|planned|future)\b|under construction|\bproject\b|dự án|du an/i;
/**
 * Without our hint, a non-international airport only wins when it is this much nearer than the
 * nearest international one (live Dec 31 2026: Lecce got the Lepore flying field, 11 km, over
 * Brindisi, 72 km). Small airports with real flights (Toyama, Kangra…) come from our hints.
 */
const INTL_BONUS_KM = 150;
/**
 * The name must say "airport" in some language (live Dec 31 2026: "Transfer Experience", a transfer
 * company Google types as an airport, won for Polignano a Mare).
 */
const AIRPORT_NAME_RE = /airport|aeroport|aéroport|aeropuerto|aeroporto|aerodrom|flughafen|luchthaven|lufthavn|flygplats|lentoasema|lotnisko|letiště|havalimani|havalimanı|repülőtér|аэропорт|sân bay|cảng hàng không|bandara|bandar udara|lapangan terbang|ท่าอากาศยาน|สนามบิน|空港|机场|機場|공항|हवाई अड्डा|विमानस्थल|international/i;

const str = (v, max) => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>{}`$\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const hoursOf = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 24 ? Math.round(n * 4) / 4 : null;
};
const codeOf = (v) => {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return CODE_RE.test(c) ? c : null;
};

/** A stop's airport hint, or null. Needs a name or an IATA code. */
function sanitizeHint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = str(raw.name, 80);
  const code = codeOf(raw.code);
  if (!name && !code) return null;
  return { name, code, hours: hoursOf(raw.hours) };
}

/** One chosen airport on the route, or null. */
function sanitizeChoice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const placeId = PLACE_ID_RE.test(String(raw.placeId || '')) ? String(raw.placeId) : null;
  const name = str(raw.name, 80);
  const code = codeOf(raw.code);
  if (!placeId && !name && !code) return null;
  return { placeId, code, name, hours: hoursOf(raw.hours), near: str(raw.near, 80) };
}

/** route.airports, or null when neither end is usable. */
function sanitizeAirports(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const arrive = sanitizeChoice(raw.arrive);
  const depart = sanitizeChoice(raw.depart);
  return arrive || depart ? { arrive, depart } : null;
}

const sameStop = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * The airports this route really uses: the traveller's checked choice when it still belongs to the
 * first/last stop (they may have reordered stops since), else that stop's own hint.
 * @returns {{ arrive: object|null, depart: object|null, first: object|null, last: object|null }}
 */
function routeAirports(route) {
  const bases = route?.bases || [];
  const first = bases[0] || null;
  const last = bases[bases.length - 1] || null;
  const pick = (choice, stop) => {
    if (!stop) return null;
    if (choice && sameStop(choice.near, stop.name)) return choice;
    const h = stop.airport;
    return h ? { placeId: null, code: h.code || null, name: h.name || null, hours: h.hours ?? null, near: stop.name } : null;
  };
  return { arrive: pick(route?.airports?.arrive, first), depart: pick(route?.airports?.depart, last), first, last };
}

/** "Da Nang International Airport (DAD)" / "DAD" / null. */
function airportLabel(a) {
  if (!a) return null;
  if (a.name && a.code) return a.name.includes(a.code) ? a.name : `${a.name} (${a.code})`;
  return a.name || a.code || null;
}

/**
 * When the traveller lands and when the flight home leaves (Dec 31 2026, Gundeep chose time slots on
 * the Stays & flights step): selected_venues.flights = { arrive, depart }, each one of SLOTS or absent.
 */
const SLOTS = ['morning', 'afternoon', 'evening', 'late'];
const SLOT_TEXT = { morning: 'in the morning (before 12:00)', afternoon: 'in the afternoon (12:00–17:00)', evening: 'in the evening (17:00–21:00)', late: 'late at night (after 21:00)' };
function sanitizeFlightTimes(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const arrive = SLOTS.includes(raw.arrive) ? raw.arrive : null;
  const depart = SLOTS.includes(raw.depart) ? raw.depart : null;
  return arrive || depart ? { arrive, depart } : null;
}

/** What Day 1 holds for each landing slot. */
const ARRIVE_PLAN = {
  morning: 'After the transfer and dropping bags, plan a gentle full day near the stay (no long trips, a rest is fine).',
  afternoon: 'Nothing in the morning (they are travelling): the afternoon is the transfer and check-in, then an easy late-afternoon walk and dinner near the stay.',
  evening: 'Nothing in the morning or afternoon (they are travelling — say so in those two slots, no places): the evening is the transfer, check-in and a simple dinner near the stay.',
  late: 'They are travelling all day: morning and afternoon say so (no places), and the evening is only the transfer and check-in — no dinner plans, no activities. Put the first real experiences on Day 2.',
};
/** What the last day holds for each departure slot. */
const DEPART_PLAN = {
  morning: 'The flight leaves in the morning: the day is breakfast if there is time, then leaving for the airport — no activities (say so in the afternoon and evening slots, no places). Put the farewell experiences on the day before.',
  afternoon: 'The flight leaves in the afternoon: only breakfast and a short walk near the stay, then leave by late morning; afternoon and evening are the journey (no places).',
  evening: 'The flight leaves in the evening: a full relaxed morning and an easy early afternoon near the stay or on the way, then leave for the airport; the evening is the journey (no places).',
  late: 'The flight leaves late at night: plan a nearly full day, ending with dinner near the airport or the stay before the transfer.',
};

const hoursText = (h) => {
  if (!(h > 0)) return '';
  if (h < 1) return `~${Math.max(15, Math.round(h * 60 / 5) * 5)} min`;
  const whole = Math.floor(h);
  const min = Math.round((h - whole) * 60);
  return min ? `~${whole} h ${String(min).padStart(2, '0')}` : `~${whole} h`;
};

/**
 * Prompt lines for the arrival day and the departure day of these day numbers.
 * Always says something about the last day, even with no airport data ("leave time to get to the
 * airport"), because UAT trips ended with a full day of sightseeing and no way home.
 * @param {object} route sanitised route
 * @param {number[]} dayNumbers the days this prompt writes
 * @param {number} totalDays
 * @param {{ arrive?: object, depart?: object }} [live] names/hours looked up live for this prompt only
 * @param {{ arrive?: string|null, depart?: string|null }|null} [times] sanitizeFlightTimes() slots
 */
function airportPromptText(route, dayNumbers, totalDays, live = {}, times = null) {
  if (!Array.isArray(dayNumbers) || !(totalDays >= 1)) return '';
  const { arrive, depart, first, last } = routeAirports(route);
  const a = live.arrive ? { ...arrive, ...live.arrive } : arrive;
  const d = live.depart ? { ...depart, ...live.depart } : depart;
  const t = sanitizeFlightTimes(times) || {};
  const lines = [];
  if (dayNumbers.includes(1) && first) {
    const where = airportLabel(a);
    const lands = t.arrive ? ` They land ${SLOT_TEXT[t.arrive]}.` : '';
    if (where) {
      const far = a.hours > FAR_HOURS;
      lines.push(`- Day 1 (ARRIVAL): the traveller flies into ${where}${a.hours ? `, ${hoursText(a.hours)} from ${first.name}` : ''}.${lands} Start with the transfer from the airport and check-in. ${t.arrive
        ? `${ARRIVE_PLAN[t.arrive]}${far && t.arrive === 'morning' ? ' The transfer is long, so keep the rest of the day near the stay.' : ''}`
        : far
          ? 'The journey takes most of the day: plan only a meal and a short walk near the stay.'
          : 'Then keep it light: one easy walk, café or meal near the stay — no early-morning or far-away plans.'}`);
    } else {
      lines.push(`- Day 1 (ARRIVAL): the traveller arrives today.${lands} Start with getting to ${first.name} and checking in. ${t.arrive ? ARRIVE_PLAN[t.arrive] : 'Then keep it light.'}`);
    }
  }
  if (dayNumbers.includes(totalDays) && last) {
    const where = airportLabel(d);
    const leaves = t.depart ? ` The flight home leaves ${SLOT_TEXT[t.depart]}.` : '';
    if (where) {
      const far = d.hours > FAR_HOURS;
      lines.push(`- Day ${totalDays} (DEPARTURE): the traveller flies home from ${where}${d.hours ? `, ${hoursText(d.hours)} from ${last.name}` : ''}.${leaves} End with check-out and the transfer to the airport, arriving 3 h before an international flight (2 h for a domestic one), and say when to leave. ${t.depart
        ? `${DEPART_PLAN[t.depart]}${far ? ' The airport is far: count the transfer time when saying when to leave.' : ''}`
        : far
          ? 'It is far, so the day is mostly the journey: breakfast, then leave — at most one short stop on the way.'
          : `Only a relaxed morning near ${last.name} or on the way to the airport; nothing after early afternoon.`}`);
    } else {
      lines.push(`- Day ${totalDays} (DEPARTURE): the traveller leaves today.${leaves} ${t.depart ? DEPART_PLAN[t.depart] : `Keep only a relaxed morning near ${last.name}, then leave plenty of time to get to the airport (3 h before an international flight)`}; say when to leave.`);
    }
  }
  if (!lines.length) return '';
  return `

ARRIVAL AND DEPARTURE — REQUIRED:
${lines.join('\n')}`;
}

/** Prompt rule for Claude route suggestions: the airport field and sensible ends. */
const ROUTE_AIRPORT_RULE = '- airport (every stop): the nearest airport with scheduled passenger flights — real name, real IATA code, door-to-door hours from the stop. Start where the traveller can fly in, and end within ~3 h of an airport they can fly home from (it may be a different one).';

const KM = (a, b) => {
  if (!a || !b) return Infinity;
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};

const isPassengerAirport = (p) => !!p && !!p.location
  && (p.types || []).some((t) => t === 'airport' || t === 'international_airport')
  && !NOT_PASSENGER_RE.test(p.name || '')
  && !NOT_OPEN_RE.test(p.name || '')
  && AIRPORT_NAME_RE.test(p.name || '')
  && !['CLOSED_PERMANENTLY', 'CLOSED_TEMPORARILY'].includes(p.status)
  && !['airstrip', 'heliport'].includes(p.primaryType);

/** Busy enough for airline flights: Google calls it international, or thousands review it (live only). */
const MAJOR_REVIEWS = 1000;
const isInternational = (p) => (p.types || []).includes('international_airport') || /international/i.test(p.name || '')
  || (p.reviews || 0) >= MAJOR_REVIEWS;

// userRatingCount (Enterprise field): a flying field has dozens of reviews, an airline airport thousands.
const AIRPORT_FIELDS = ['places.id', 'places.displayName', 'places.location', 'places.types', 'places.primaryType', 'places.businessStatus', 'places.userRatingCount'];

/**
 * Check one stop's airport on Google Places. Live only: the result goes to the browser, never to
 * the database (except the placeId the traveller keeps).
 * @param {{ name: string, region?: string, country?: string, lat?: number|null, lng?: number|null }} stop
 * @param {object|null} hint sanitizeHint() result
 * @param {{ searchText: Function, legTimes?: Function }} deps google-places searchText, google-routes legTimes
 * @returns {Promise<{ best: object|null, others: object[], hintFound: boolean }>}
 *   best/others: { placeId, name (Google's, live), km, fromHint, code, hours, driveMin, transitMin }
 */
async function checkStopAirport(stop, hint, { searchText, legTimes = null } = {}) {
  const at = Number.isFinite(stop?.lat) && Number.isFinite(stop?.lng) ? { lat: stop.lat, lng: stop.lng } : null;
  const place = [stop?.name, stop?.region, stop?.country].filter(Boolean).join(', ');
  const bias = at ? { ...at, radiusM: 50000 } : null;
  const near = (p) => (at ? KM(at, p.location) : 0);
  const usable = (list) => (list || []).filter(isPassengerAirport).filter((p) => near(p) <= MAX_KM);

  const [fromHint, nearby] = await Promise.all([
    hint && (hint.name || hint.code)
      ? searchText([hint.name, hint.code ? `${hint.code} airport` : null, stop?.country].filter(Boolean).join(' '),
        { fields: AIRPORT_FIELDS, pageSize: 3, bias, includedType: 'airport' }).catch(() => [])
      : Promise.resolve([]),
    searchText(`airport near ${place}`, { fields: AIRPORT_FIELDS, pageSize: 8, bias, includedType: 'airport' }).catch(() => []),
  ]);
  const hinted = usable(fromHint)[0] || null;
  let found = usable(nearby);
  // No airline airport among "airport near X" (live Dec 31 2026: Lecce got only the Lepore flying
  // field; Brindisi, 72 km, wasn't in the results). Ask once more, for international ones.
  if (!hinted && !found.some(isInternational)) {
    const more = await searchText(`international airport near ${place}`, { fields: AIRPORT_FIELDS, pageSize: 5, bias, includedType: 'airport' }).catch(() => []);
    found = found.concat(usable(more).filter((p) => !found.some((q) => q.placeId === p.placeId)));
  }
  const rank = (p) => near(p) + (isInternational(p) ? 0 : INTL_BONUS_KM);
  const byDistance = found.sort((a, b) => rank(a) - rank(b));
  const seen = new Set();
  const list = [];
  for (const p of [hinted, ...byDistance].filter(Boolean)) {
    if (seen.has(p.placeId)) continue;
    // The same airport under another name (live Dec 31 2026: "河內機場" next to Noi Bai).
    if (list.some((q) => KM(q.location, p.location) < 3)) continue;
    // Alternatives must be airports with airline flights (Hanoi was offered the Gia Lâm and Hoa Lac
    // military fields). The best one may be smaller only when it is all there is.
    if (list.length && !isInternational(p)) continue;
    seen.add(p.placeId);
    list.push({
      placeId: p.placeId,
      name: p.name,
      km: at ? Math.round(near(p)) : null,
      fromHint: p === hinted,
      code: p === hinted ? hint.code : null,
      hours: p === hinted ? hint.hours : null,
      location: p.location,
    });
    if (list.length >= 4) break;
  }
  const best = list[0] || null;
  // Real drive / public transport times between the airport and the stop (live, best-effort).
  if (best && legTimes) {
    const t = await legTimes({ name: best.name, lat: best.location.lat, lng: best.location.lng }, stop).catch(() => null);
    best.driveMin = t?.driveMin ?? null;
    best.transitMin = t?.transitMin ?? null;
  }
  return {
    best: best ? strip(best) : null,
    others: list.slice(1).map(strip),
    hintFound: !!hinted,
  };
}
const strip = ({ location: _l, ...rest }) => rest;

/** Hours to show/use for a checked airport: Google's drive time when it's sane, else our hint. */
function airportHours(a) {
  const g = [a?.driveMin, a?.transitMin].filter((m) => typeof m === 'number');
  const google = g.length ? Math.min(...g) / 60 : null;
  // Islands and ferries (Gili Air, Koh Lanta): Google's road time can be wildly off; trust the hint.
  if (google !== null && a?.hours > 0 && google > a.hours * 2) return a.hours;
  return google ?? a?.hours ?? null;
}

module.exports = {
  MAX_KM, FAR_HOURS, NOT_PASSENGER_RE, ROUTE_AIRPORT_RULE, SLOTS, sanitizeFlightTimes,
  sanitizeHint, sanitizeChoice, sanitizeAirports, routeAirports, airportLabel, airportPromptText,
  checkStopAirport, isPassengerAirport, airportHours, hoursText,
};
