'use strict';

/**
 * Google Places API (New) client — chosen by Gundeep Nov 22 2026 ("Both": Google picks the
 * must-sees and checks every place in a finished trip).
 *
 * Google's terms (Places API policies): content may NOT be stored or cached; only the place ID is
 * exempt and may be kept indefinitely. So this module only ever returns live results for the
 * caller to use within the request, and callers persist `placeId` at most. Results shown without a
 * Google map need "Google Maps" attribution, and photos need their authors credited.
 *
 * Quality bar (chosen by Gundeep): food and paid places need ≥4.2★ from 30+ reviews; walks,
 * parks, viewpoints and other free sights only need to exist and be open.
 */

const BASE = 'https://places.googleapis.com/v1';
const TIMEOUT_MS = 6000;

// Text Search (New) field masks. rating / userRatingCount / regularOpeningHours are Enterprise
// fields, so every call that applies the quality bar is billed as Text Search Enterprise.
const CHECK_FIELDS = [
  'places.id', 'places.displayName', 'places.businessStatus', 'places.rating', 'places.userRatingCount',
  'places.primaryType', 'places.primaryTypeDisplayName', 'places.types', 'places.googleMapsUri', 'places.location',
];
const IDEA_FIELDS = [...CHECK_FIELDS, 'places.photos', 'places.shortFormattedAddress'];

// Free sights: no rating bar (a lake with 14 reviews is still worth a walk).
const FREE_TYPES = new Set([
  'park', 'hiking_area', 'national_park', 'state_park', 'beach', 'garden', 'botanical_garden', 'natural_feature',
  'scenic_spot', 'observation_deck', 'lake', 'river', 'waterfall', 'island', 'mountain_peak', 'nature_preserve',
  'wildlife_refuge', 'picnic_ground', 'plaza', 'historical_landmark', 'historical_place', 'monument', 'church',
  'place_of_worship', 'hindu_temple', 'buddhist_temple', 'mosque', 'synagogue', 'shinto_shrine', 'town_square',
  'cultural_landmark', 'sculpture', 'dog_park', 'marina', 'woods', 'vineyard',
]);
const MIN_RATING = 4.2;
const MIN_REVIEWS = 30;

const PLACE_ID_RE = /^[A-Za-z0-9_-]{10,300}$/;
const PHOTO_NAME_RE = /^places\/[A-Za-z0-9_-]{10,300}\/photos\/[A-Za-z0-9_-]{10,600}$/;

function apiKey() {
  return process.env.GOOGLE_PLACES_API_KEY || '';
}
function enabled() {
  return !!apiKey();
}

/** One place from Text Search, in our shape (live use only — never store anything but placeId). */
function normalize(p) {
  if (!p || typeof p !== 'object' || !p.id) return null;
  const photo = Array.isArray(p.photos) && p.photos[0]
    ? {
      name: p.photos[0].name,
      authors: (p.photos[0].authorAttributions || []).slice(0, 2).map((a) => ({ name: a.displayName || '', uri: a.uri || null })),
    }
    : null;
  return {
    placeId: p.id,
    name: p.displayName?.text || '',
    status: p.businessStatus || null,
    rating: typeof p.rating === 'number' ? p.rating : null,
    reviews: typeof p.userRatingCount === 'number' ? p.userRatingCount : 0,
    primaryType: p.primaryType || null,
    typeLabel: p.primaryTypeDisplayName?.text || null,
    types: Array.isArray(p.types) ? p.types : [],
    mapsUri: p.googleMapsUri || null,
    address: p.shortFormattedAddress || null,
    location: p.location ? { lat: p.location.latitude, lng: p.location.longitude } : null,
    hours: p.regularOpeningHours?.weekdayDescriptions || null,
    // Only when asked for (diet.js): Google's "serves vegetarian food", live only.
    vegetarian: typeof p.servesVegetarianFood === 'boolean' ? p.servesVegetarianFood : null,
    photo,
  };
}

// Places you pay at (food, drink, tours, shops, stays): these get the rating bar.
const PAID_RE = /(restaurant|cafe|coffee|bakery|(^|_)bar($|_)|pub|food|meal|ice_cream|dessert|tea_house|juice|brewery|winery|spa|tour_agency|travel_agency|amusement|water_park|zoo|aquarium|night_club|store|shop|mall|lodging|hotel|hostel|resort|bed_and_breakfast|guest_house|cinema|movie_theater|bowling|gym)/;

/**
 * A free sight (temple, tomb, bridge, village, street, park, viewpoint…) only has to exist and be
 * open; places you pay at need the rating bar. Live trip check (Dec 27): Kim Long village failed the
 * bar as "rated n/a from 0 reviews" because villages weren't on the free list — so anything that
 * isn't clearly paid now counts as free.
 */
function isFreeSight(place) {
  const types = [place.primaryType, ...(place.types || [])].filter(Boolean);
  if (place.primaryType && PAID_RE.test(place.primaryType) && !FREE_TYPES.has(place.primaryType)) return false;
  if (types.some((t) => FREE_TYPES.has(t))) return true;
  return !types.some((t) => PAID_RE.test(t));
}

/** The quality bar. Closed places always fail. */
function passesBar(place) {
  if (!place) return false;
  if (place.status && place.status !== 'OPERATIONAL') return false;
  if (isFreeSight(place)) return true;
  return (place.rating || 0) >= MIN_RATING && (place.reviews || 0) >= MIN_REVIEWS;
}

/** Why a place fails, for logs and the generator's fix pass. */
function barReason(place) {
  if (!place) return 'not found on Google';
  if (place.status === 'CLOSED_PERMANENTLY') return 'permanently closed';
  if (place.status === 'CLOSED_TEMPORARILY') return 'temporarily closed';
  if (!isFreeSight(place) && !passesBar(place)) return `rated ${place.rating ?? 'n/a'} from ${place.reviews} reviews`;
  return null;
}

/**
 * Text Search (New). `bias`: { lat, lng, radiusM } prefers results near a stop.
 * Returns normalized places, [] when Google finds nothing; throws on HTTP/network errors.
 */
async function searchText(textQuery, { fields = CHECK_FIELDS, pageSize = 5, bias = null, includedType = null, fetchImpl = fetch } = {}) {
  const key = apiKey();
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY not set');
  // English names (UAT Dec 29 2026: Japan ideas came back as 押戸石の丘); Google falls back to the local name.
  const body = { textQuery: String(textQuery).slice(0, 200), pageSize: Math.max(1, Math.min(20, pageSize)), languageCode: 'en' };
  // One Table A type, strictly (airports: never a hotel called "Airport Inn").
  if (includedType && /^[a-z_]{3,40}$/.test(includedType)) { body.includedType = includedType; body.strictTypeFiltering = true; }
  if (bias && Number.isFinite(bias.lat) && Number.isFinite(bias.lng)) {
    body.locationBias = { circle: { center: { latitude: bias.lat, longitude: bias.lng }, radius: Math.min(50000, bias.radiusM || 30000) } };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${BASE}/places:searchText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields.join(',') },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Google Places ${res.status}: ${t.slice(0, 160)}`);
    }
    const data = await res.json();
    return (data.places || []).map(normalize).filter(Boolean);
  } finally {
    clearTimeout(timer);
  }
}

const norm = (s) => String(s || '').toLowerCase().replace(/đ/g, 'd').replace(/ø/g, 'o').replace(/ß/g, 'ss').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/** Does Google's top hit plausibly name the same place we asked about? */
// Words that say what kind of place it is, not which one ("Tomb of Tu Duc" ≈ "Lăng Tự Đức").
const GENERIC_WORDS = new Set(['the', 'and', 'of', 'de', 'la', 'le', 'cafe', 'coffee', 'restaurant', 'bar', 'park', 'temple',
  'pagoda', 'tomb', 'bridge', 'village', 'market', 'beach', 'lake', 'river', 'hill', 'street', 'road', 'old', 'town', 'city',
  'chua', 'lang', 'cau', 'cho', 'pho', 'quan', 'nha', 'hang', 'den', 'mieu']);

/** Ways a generator might write one place: "Chùa Thiên Mụ (Thien Mu Pagoda)", "Cơm Gà Bà Buội, 22 Phan Châu Trinh". */
function nameVariants(asked) {
  const raw = String(asked || '');
  const out = [raw, raw.replace(/\([^)]*\)/g, ' ')];
  for (const m of raw.matchAll(/\(([^)]+)\)/g)) out.push(m[1]);
  out.push(raw.split(/,| - | – /)[0]);
  return [...new Set(out.map(norm).filter(Boolean))];
}

/**
 * Does Google's hit plausibly name the place we asked about? Lenient on purpose: in the live
 * check (Dec 27) a strict match called Thien Mu Pagoda and Tu Duc Tomb "not found" and they were
 * swapped away. A false "found" only attaches a place ID; a false "not found" changes the trip.
 */
function sameName(asked, got, town = '') {
  const g = norm(got);
  // The town's own words ("Hoi An") don't tell two places in it apart.
  const townWords = new Set(norm(town).split(' ').filter(Boolean));
  if (!g) return false;
  const gAll = new Set(g.split(' '));
  return nameVariants(asked).some((a) => {
    if (a === g || g.includes(a) || a.includes(g)) return true;
    const aw = a.split(' ').filter((w) => w.length >= 2);
    const shared = aw.filter((w) => gAll.has(w));
    const distinctive = shared.filter((w) => !GENERIC_WORDS.has(w) && !townWords.has(w));
    if (distinctive.length >= 2) return true;
    const aSet = new Set(aw.filter((w) => w.length > 2));
    const gw = g.split(' ').filter((w) => w.length > 2);
    if (!aSet.size || !gw.length) return false;
    return distinctive.length >= 1 && gw.filter((w) => aSet.has(w)).length / Math.min(aSet.size, gw.length) >= 0.6;
  });
}

/**
 * Check one named place in a town. Returns { place, ok, reason }:
 * place = Google's match (null when nothing plausible), ok = passes the bar.
 */
async function checkPlace(name, town, { bias = null, fetchImpl } = {}) {
  const hits = await searchText(`${name}, ${town}`, { fields: CHECK_FIELDS, pageSize: 3, bias, fetchImpl });
  const place = hits.find((h) => sameName(name, h.name, town)) || null;
  const reason = barReason(place);
  return { place, ok: !reason, reason };
}

/** Rough distance in km (equirectangular — fine at city scale). */
const KM = (a, b) => {
  if (!a || !b) return 0;
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};

/**
 * Theme searches for a stop's must-see ideas (walks/views, cafés, gems). With food rules
 * (diet.js) the food search asks for places that fit ("halal cafes and restaurants in …").
 */
function ideaQueries(place, foodWord = '') {
  return [
    `scenic walks and viewpoints near ${place}`,
    foodWord ? `${foodWord} cafes and restaurants in ${place}` : `local cafes and bakeries in ${place}`,
    `hidden gems and things to do in ${place}`,
  ];
}

/**
 * Must-see ideas for a stop: three theme searches near it, quality bar applied, at most ~40 km
 * away, de-duplicated, then interleaved so the list mixes walks, food and sights. Live only.
 */
async function ideasNear({ name, country, lat, lng }, { perQuery = 8, count = 6, maxKm = 40, foodRules = [], fetchImpl } = {}) {
  const diet = require('./diet');
  const rules = diet.sanitizeDiet(foodRules);
  const place = [name, country].filter(Boolean).join(', ');
  const center = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  const fields = diet.wantsVegFlag(rules) ? [...IDEA_FIELDS, 'places.servesVegetarianFood'] : IDEA_FIELDS;
  const lists = await Promise.all(ideaQueries(place, diet.searchWord(rules)).map((q) => searchText(q, {
    fields, pageSize: perQuery, bias: center ? { ...center, radiusM: maxKm * 1000 } : null, fetchImpl,
  }).catch(() => [])));
  const seen = new Set();
  const clean = lists.map((list) => list.filter((p) => {
    if (seen.has(p.placeId) || !passesBar(p)) return false;
    // Food rules: never suggest a place that clashes (a sight never does — conflicts() is name/type based).
    if (rules.length && (FOOD_TYPE_RE.test(p.primaryType || '') || p.vegetarian === false) && diet.conflicts(p, rules)) return false;
    if (center && p.location && KM(center, p.location) > maxKm) return false;
    if (/^(locality|administrative_area|country|political|lodging|hotel)/.test(p.primaryType || '')) return false;
    seen.add(p.placeId);
    return true;
  }).sort((a, b) => score(b) - score(a)));
  const out = [];
  for (let i = 0; out.length < count && i < perQuery; i += 1) {
    for (const list of clean) {
      if (list[i] && out.length < count && !out.some((o) => nearDuplicate(o, list[i], name))) out.push(list[i]);
    }
  }
  return out;
}
/**
 * Two branches of one café, or two names for one sight (Dec 27: "Thom's Sourdough" twice in Hoi An,
 * "Hue Historic Citadel" + "Hue Imperial City"): same first two distinctive words, or within 250 m.
 */
function nearDuplicate(a, b, town = '') {
  const km = a.location && b.location ? KM(a.location, b.location) : null;
  if (km !== null && km < 0.25) return true;
  const townWords = new Set(norm(town).split(' '));
  const key = (p) => SAME_SITE.reduce((t, [re, word]) => t.replace(re, word), ` ${norm(p.name)} `)
    .split(' ').filter((w) => w.length > 2 && !GENERIC_WORDS.has(w) && !townWords.has(w)).slice(0, 2).join(' ');
  const ka = key(a);
  if (ka.length <= 3 || ka !== key(b)) return false;
  // One shared word ("citadel") is only the same place when it is close by.
  return ka.includes(' ') || km === null || km < 3;
}
/** Names that mean one big site: Hue's "Historic Citadel" = "Imperial City" = "Đại Nội". */
const SAME_SITE = [
  [/ (historic |ancient |royal |imperial )?(citadel|imperial city|forbidden city|imperial palace|royal palace|dai noi|kinh thanh) /g, ' citadel '],
];
const score = (p) => (p.rating || 4) * Math.log10(10 + (p.reviews || 0));
/** Google types that are places to eat or drink (food rules only apply to these). */
const FOOD_TYPE_RE = /restaurant|cafe|coffee|bakery|bar|pub|food|meal|diner|bistro|brewery|steak|barbecue|izakaya|ramen|sushi|tea_house|dessert|ice_cream/;

/** Short-lived photo URL for a photo resource name (Place Photos). Live only — never store it. */
async function photoUri(photoName, { maxWidthPx = 480, fetchImpl = fetch } = {}) {
  if (!PHOTO_NAME_RE.test(String(photoName || ''))) throw new Error('bad photo name');
  const key = apiKey();
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY not set');
  const w = Math.max(120, Math.min(1600, Number(maxWidthPx) || 480));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${BASE}/${photoName}/media?maxWidthPx=${w}&skipHttpRedirect=true`, {
      headers: { 'X-Goog-Api-Key': key }, signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Google photo ${res.status}`);
    const data = await res.json();
    if (!/^https:\/\/[a-z0-9.-]+\.(googleusercontent|ggpht|google)\.com\//.test(String(data.photoUri || ''))) throw new Error('unexpected photo url');
    return data.photoUri;
  } finally {
    clearTimeout(timer);
  }
}

// Place Details (New) for the trip page — Enterprise fields (rating, hours) + photos.
const DETAIL_FIELDS = [
  'id', 'displayName', 'businessStatus', 'rating', 'userRatingCount',
  'regularOpeningHours.weekdayDescriptions', 'googleMapsUri', 'photos',
];

/**
 * Fresh details for a few place IDs (the trip page's day on screen). Live only — never store.
 * Returns { [placeId]: { name, status, rating, reviews, hours: [7 weekday lines Mon..Sun], mapsUri, photo } };
 * IDs Google can't find are left out.
 */
async function details(placeIds, { fetchImpl = fetch } = {}) {
  const key = apiKey();
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY not set');
  const ids = [...new Set((placeIds || []).filter((id) => PLACE_ID_RE.test(String(id))))].slice(0, 8);
  const out = {};
  await Promise.all(ids.map(async (id) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${BASE}/places/${id}?languageCode=en`, {
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': DETAIL_FIELDS.join(',') }, signal: controller.signal,
      });
      if (!res.ok) return;
      const p = normalize(await res.json());
      if (!p) return;
      out[id] = {
        name: p.name, status: p.status, rating: p.rating, reviews: p.reviews, mapsUri: p.mapsUri, photo: p.photo,
        hours: Array.isArray(p.hours) ? p.hours : null,
      };
    } catch {
      // one place failing never breaks the others
    } finally {
      clearTimeout(timer);
    }
  }));
  return out;
}

// Destination search box (Dec 28 2026): Autocomplete (New) + Place Details (New) Essentials fields.
// The legacy maps/api/place/autocomplete endpoint stopped answering for the new server key.
const SUGGEST_FIELDS = [
  'suggestions.placePrediction.placeId', 'suggestions.placePrediction.text',
  'suggestions.placePrediction.structuredFormat', 'suggestions.placePrediction.types',
].join(',');
// The search box is for destinations only: towns, cities, states/provinces and countries — never restaurants,
// hospitals or other businesses. Google allows up to 5 primary types (and no mixing with "(regions)").
const DESTINATION_TYPES = ['locality', 'postal_town', 'administrative_area_level_3', 'administrative_area_level_1', 'country'];
const SUGGEST_DETAIL_FIELDS = 'id,location,formattedAddress';

/**
 * Up to `limit` places for a search-box query, each with coordinates:
 * [{ placeId, name, country, area, description, lat, lng }]. Live only: never store anything but placeId.
 * Throws on HTTP/network errors of the autocomplete call; one detail failing drops only that place.
 */
async function autocomplete(input, { limit = 5, sessionToken = null, fetchImpl = fetch } = {}) {
  const key = apiKey();
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY not set');
  const text = String(input || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100);
  if (text.length < 2) return [];
  const body = { input: text, includedPrimaryTypes: DESTINATION_TYPES, languageCode: 'en' };
  if (sessionToken) body.sessionToken = sessionToken;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let predictions;
  try {
    const res = await fetchImpl(`${BASE}/places:autocomplete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': SUGGEST_FIELDS },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Google Autocomplete ${res.status}: ${t.slice(0, 160)}`);
    }
    const data = await res.json();
    // Belt and braces: drop anything Google returns without a destination type, and repeats of one name.
    const seen = new Set();
    predictions = (data.suggestions || []).map((s) => s.placePrediction)
      .filter((p) => p && PLACE_ID_RE.test(String(p.placeId || '')))
      .filter((p) => !Array.isArray(p.types) || p.types.some((t) => DESTINATION_TYPES.includes(t)))
      .filter((p) => {
        const k = String(p.text?.text || '').toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, Math.max(1, Math.min(5, limit)));
  } finally {
    clearTimeout(timer);
  }
  const out = await Promise.all(predictions.map(async (p) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), TIMEOUT_MS);
    try {
      const q = `?languageCode=en${sessionToken ? `&sessionToken=${encodeURIComponent(sessionToken)}` : ''}`;
      const res = await fetchImpl(`${BASE}/places/${p.placeId}${q}`, {
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': SUGGEST_DETAIL_FIELDS }, signal: c.signal,
      });
      if (!res.ok) return null;
      const d = await res.json();
      const lat = Number(d.location?.latitude);
      const lng = Number(d.location?.longitude);
      const name = p.structuredFormat?.mainText?.text || String(p.text?.text || '').split(',')[0].trim();
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      const secondary = p.structuredFormat?.secondaryText?.text || '';
      const country = (secondary.split(',').pop() || '').trim() || name;
      // area = region + country ("Gifu, Japan"), so towns sharing a name can be told apart in the list.
      return { placeId: p.placeId, name, country, area: secondary || country, description: d.formattedAddress || p.text?.text || name, lat, lng };
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  }));
  return out.filter(Boolean);
}

/**
 * Name and location of one place by ID (Essentials + displayName), for a prompt or a live answer.
 * Live only — never store the result. Null when Google can't find it or fails.
 * @returns {Promise<{ placeId: string, name: string, location: {lat:number,lng:number}|null } | null>}
 */
async function basics(placeId, { fetchImpl = fetch } = {}) {
  const key = apiKey();
  if (!key || !PLACE_ID_RE.test(String(placeId || ''))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${BASE}/places/${placeId}?languageCode=en`, {
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,displayName,location' }, signal: controller.signal,
    });
    if (!res.ok) return null;
    const p = normalize(await res.json());
    return p ? { placeId: p.placeId, name: p.name, location: p.location } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Google Maps link for a place we keep only the ID of (the documented URL scheme). */
function mapsUrlFor(name, placeId) {
  const q = encodeURIComponent(String(name || 'place').slice(0, 120));
  return PLACE_ID_RE.test(String(placeId || ''))
    ? `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=${placeId}`
    : `https://www.google.com/maps/search/?api=1&query=${q}`;
}

module.exports = {
  enabled, searchText, autocomplete, checkPlace, basics, ideasNear, photoUri, mapsUrlFor, details, KM, nameVariants,
  passesBar, barReason, DESTINATION_TYPES, isFreeSight, sameName, normalize, nearDuplicate,
  PLACE_ID_RE, PHOTO_NAME_RE, MIN_RATING, MIN_REVIEWS, CHECK_FIELDS, IDEA_FIELDS,
};
