'use strict';
// Google weather + travel times endpoints (Dec 28 2026) against local Postgres; Google is faked
// at the fetch level. Weather is owner-only; travel times are public and validated.
const crypto = require('crypto');
Object.assign(process.env, { DB_HOST: process.env.E2E_DB_HOST || '127.0.0.1', DB_NAME: process.env.E2E_DB_NAME || 'wz', DB_USER: process.env.E2E_DB_USER || 'postgres', DB_PASSWORD: process.env.E2E_DB_PASSWORD || '', STAGE: 'test', CLAUDE_API_KEY: 'sk-test', AWS_REGION: 'ap-southeast-2', FIREBASE_PROJECT_ID: 'wanderzenai-9c343', FRONTEND_URL: 'https://www.wanderzenai.com', GOOGLE_PLACES_API_KEY: 'test-key' });
const REPO = require('path').resolve(__dirname, '../../..');
const googleCalls = [];
const realFetch = global.fetch;
global.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('https://routes.googleapis.com/')) {
    const body = JSON.parse(init.body);
    googleCalls.push(['routes', body.travelMode]);
    return { ok: true, status: 200, json: async () => ({ routes: [{ duration: body.travelMode === 'DRIVE' ? '13800s' : '15600s' }] }) };
  }
  if (u.startsWith('https://places.googleapis.com/v1/places:searchText')) {
    const body = JSON.parse(init.body);
    googleCalls.push(['places', body.includedType, body.strictTypeFiltering]);
    const P = (id, name, latitude, longitude, types = ['airport', 'international_airport']) => ({ id: `ChIJairport${id}xxxxxxxx`, displayName: { text: name }, location: { latitude, longitude }, types, primaryType: types[0] });
    if (/^Da Nang/.test(body.textQuery)) return { ok: true, status: 200, json: async () => ({ places: [P(1, 'Da Nang International Airport', 16.05, 108.2)] }) };
    if (/^Nowhere/.test(body.textQuery)) return { ok: true, status: 200, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ places: [P(2, 'Phu Bai International Airport', 16.4, 107.7), P(1, 'Da Nang International Airport', 16.05, 108.2), P(3, 'Hue Flying Club', 16.45, 107.6, ['airport'])] }) };
  }
  if (u.startsWith('https://weather.googleapis.com/')) {
    googleCalls.push(['weather', u.includes('latitude=16.46') ? 'Hue' : 'Hoi An']);
    const start = new Date();
    const forecastDays = Array.from({ length: 10 }, (_, i) => {
      const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + i));
      return { displayDate: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }, maxTemperature: { degrees: 28 }, minTemperature: { degrees: 21 },
        daytimeForecast: { weatherCondition: { description: { text: i === 1 ? 'Heavy rain' : 'Sunny' }, type: i === 1 ? 'HEAVY_RAIN' : 'CLEAR' }, precipitation: { probability: { percent: i === 1 ? 85 : 10 } } } };
    });
    return { ok: true, status: 200, json: async () => ({ forecastDays }) };
  }
  return realFetch(url, init);
};
const auth = require('/opt/nodejs/auth.js');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
auth.__setCertsForTesting({ k: publicKey.export({ type: 'spki', format: 'pem' }) });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (sub, email) => { const t = Math.floor(Date.now() / 1000); const h = b64({ alg: 'RS256', kid: 'k' }), p = b64({ iss: 'https://securetoken.google.com/wanderzenai-9c343', aud: 'wanderzenai-9c343', sub, iat: t - 5, exp: t + 3600, email, email_verified: true }); return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`; };
const { getDB } = require('/opt/nodejs/index');
const recs = require(`${REPO}/backend/functions/recommendations/index.js`);
const out = []; const check = (n, c, d = '') => out.push(`${c ? 'PASS' : 'FAIL'}  ${n}${d && !c ? '  — ' + d : ''}`);
const ol = console.log, ow = console.warn, oe = console.error; const quiet = () => { console.log = console.warn = console.error = () => {}; }; const loud = () => { console.log = ol; console.warn = ow; console.error = oe; };
const call = async ({ method = 'GET', path, tok, body, qs = null, ip = '9.9.9.9' }) => {
  quiet(); const res = await recs.handler({ httpMethod: method, path, headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), origin: 'https://www.wanderzenai.com' }, body: body ? JSON.stringify(body) : null, requestContext: { identity: { sourceIp: ip } }, queryStringParameters: qs }); loud();
  let json = {}; try { json = JSON.parse(res.body); } catch { /* empty */ }
  return { status: res.statusCode, json };
};

const ITIN = {
  title: 'Lanterns to Emperors',
  route: { bases: [{ name: 'Hoi An', country: 'Vietnam', lat: 15.88, lng: 108.33, days: 3 }, { name: 'Hue', country: 'Vietnam', lat: 16.46, lng: 107.59, days: 2 }] },
  days: [1, 2, 3, 4, 5].map((d) => ({ dayNumber: d, theme: `Theme ${d}`, base: d <= 3 ? 'Hoi An' : 'Hue' })),
};

(async () => {
  const db = getDB();
  await db.query('DELETE FROM rate_limits').catch(() => {});
  // 013: the old Google-results cache is dropped on the first search-box call.
  await db.query('CREATE TABLE IF NOT EXISTS autocomplete_cache (query VARCHAR(255) UNIQUE, suggestions JSONB)');
  const kyoto = await call({ path: '/recommendations/autocomplete', qs: { query: 'Kyoto' } });
  check('search box still answers from our own list', kyoto.status === 200 && kyoto.json.suggestions?.[0]?.name === 'Kyoto', JSON.stringify(kyoto.json).slice(0, 120));
  const gone = await db.query("SELECT to_regclass('autocomplete_cache') AS t");
  check('old autocomplete_cache table is dropped', gone.rows[0].t === null, String(gone.rows[0].t));
  const n = Date.now();
  const me = `weather${n}@example.com`, other = `stranger${n}@example.com`;
  const meTok = token(`u${n}`, me), otherTok = token(`o${n}`, other);
  const day = (k) => new Date(Date.now() + k * 86400000).toISOString().slice(0, 10);
  const id = (k) => `wz_${String(n).slice(-8)}_${(k + 'x'.repeat(16)).slice(0, 16)}`;
  const add = async (key, travelDate) => {
    await db.query(`INSERT INTO submissions (id,email,destination,days,budget,currency,traveler_type,plan,status,travel_date) VALUES ($1,$2,'Hoi An',5,2500,'AUD','Couple','paid','email_sent',$3)`, [id(key), me, travelDate]);
    await db.query(`INSERT INTO itineraries (id, submission_id, email, destination, itinerary_data, currency) VALUES ($1,$2,$3,'Hoi An',$4,'AUD')`, [`it_${id(key)}`, id(key), me, JSON.stringify(ITIN)]);
  };
  await add('soon', day(2));   // days 1–5 = today+2 … today+6: all in the window
  await add('far', day(60));
  await add('nodate', null);

  // ── Weather ───────────────────────────────────────────────────────────
  let r = await call({ path: '/trip-weather', tok: meTok, qs: { id: id('soon') } });
  const days = r.json.days || [];
  check('weather: owner gets every trip day in the window', r.status === 200 && days.length === 5, JSON.stringify(r.json).slice(0, 200));
  check('weather: days carry the right town', days[0]?.base === 'Hoi An' && days[3]?.base === 'Hue', days.map((d) => d.base).join(','));
  check('weather: high/low, rain chance and condition', days[0]?.maxC === 28 && days[0]?.minC === 21 && days[0]?.rainPct === 10 && days[0]?.condition === 'Sunny');
  check('weather: one Google call per town', googleCalls.filter((c) => c[0] === 'weather').length === 2, JSON.stringify(googleCalls));
  r = await call({ path: '/trip-weather', tok: otherTok, qs: { id: id('soon') } });
  check('weather: someone else gets 404', r.status === 404, String(r.status));
  r = await call({ path: '/trip-weather', qs: { id: id('soon') } });
  check('weather: signed out gets 401', r.status === 401, String(r.status));
  r = await call({ path: '/trip-weather', tok: meTok, qs: { id: id('far') } });
  check('weather: trip far away → no days and the date the forecast starts', r.status === 200 && r.json.days.length === 0 && r.json.opensOn === day(60 - 9), JSON.stringify(r.json));
  r = await call({ path: '/trip-weather', tok: meTok, qs: { id: id('nodate') } });
  check('weather: no dates → no days', r.status === 200 && r.json.reason === 'no_dates');
  r = await call({ path: '/trip-weather', tok: meTok, qs: { id: '../etc' } });
  check('weather: bad id → 400', r.status === 400);

  // ── Travel times ──────────────────────────────────────────────────────
  const hoiAn = { name: 'Hoi An', country: 'Vietnam', lat: 15.88, lng: 108.33 };
  const hue = { name: 'Hue', country: 'Vietnam' };
  googleCalls.length = 0;
  r = await call({ method: 'POST', path: '/route-times', body: { legs: [{ from: hoiAn, to: hue }, { from: hoiAn, to: hue }] } });
  check('routes: guest gets drive + transit minutes per leg', r.status === 200 && r.json.legs.length === 2 && r.json.legs[0].driveMin === 230 && r.json.legs[0].transitMin === 260, JSON.stringify(r.json));
  check('routes: a repeated leg costs one lookup (2 calls: drive + transit)', googleCalls.length === 2, JSON.stringify(googleCalls));
  r = await call({ method: 'POST', path: '/route-times', body: { legs: [{ from: { name: '<script>' }, to: hue }] } });
  check('routes: unsafe town name → 400', r.status === 400);
  r = await call({ method: 'POST', path: '/route-times', body: { legs: Array.from({ length: 16 }, () => ({ from: hoiAn, to: hue })) } });
  check('routes: more than 15 legs → 400', r.status === 400);
  r = await call({ method: 'POST', path: '/route-times', body: { legs: [] } });
  check('routes: no legs → 400', r.status === 400);
  // Rate limit: 30 an hour per IP.
  let limited = false;
  for (let i = 0; i < 31 && !limited; i += 1) {
    const x = await call({ method: 'POST', path: '/route-times', body: { legs: [{ from: hoiAn, to: { name: `Town ${i}` } }] }, ip: '7.7.7.7' });
    if (x.status === 429) limited = true;
  }
  check('routes: rate-limited per IP', limited);

  // Airports (Dec 31 2026): POST /route-airports checks the first/last stop's airport on Google Places.
  googleCalls.length = 0;
  r = await call({ method: 'POST', path: '/route-airports', body: { stops: [
    { role: 'arrive', ...hoiAn, airport: { name: 'Da Nang International Airport', code: 'DAD', hours: 0.75 } },
    { role: 'depart', ...hue, airport: { code: 'HUI', name: 'Phu Bai International Airport', hours: 0.5 } },
  ] } });
  const [arr, dep] = r.json.airports || [];
  check('airports: guest gets the checked arrival airport from our hint', r.status === 200 && arr?.role === 'arrive' && arr.best?.name === 'Da Nang International Airport' && arr.best.code === 'DAD' && arr.hintFound === true, JSON.stringify(r.json).slice(0, 300));
  check('airports: depart stop gets its own airport + a real drive time', dep?.role === 'depart' && dep.best?.name === 'Phu Bai International Airport' && dep.best.driveMin === 230, JSON.stringify(dep).slice(0, 300));
  check('airports: a flying club is never offered', !JSON.stringify(r.json).includes('Flying Club'));
  check('airports: every Google search is a strict airport search', googleCalls.filter((c) => c[0] === 'places').every((c) => c[1] === 'airport' && c[2] === true) && googleCalls.some((c) => c[0] === 'places'), JSON.stringify(googleCalls));
  check('airports: no Google location goes to the browser', !JSON.stringify(r.json).includes('16.05'));
  const before = googleCalls.length;
  await call({ method: 'POST', path: '/route-airports', body: { stops: [{ role: 'arrive', ...hoiAn, airport: { name: 'Da Nang International Airport', code: 'DAD', hours: 0.75 } }] } });
  check('airports: the same stop asked again is answered from memory', googleCalls.length === before, `${googleCalls.length - before} new calls`);
  r = await call({ method: 'POST', path: '/route-airports', body: { stops: [{ role: 'arrive', ...hoiAn, airport: { name: 'Nowhere Field', code: 'NOP' } }] } });
  check('airports: a hint Google can\'t confirm → the nearest real airport, flagged', r.status === 200 && r.json.airports[0].hintFound === false && r.json.airports[0].best?.code === null && r.json.airports[0].best?.name, JSON.stringify(r.json).slice(0, 300));
  r = await call({ method: 'POST', path: '/route-airports', body: { stops: [{ role: 'sideways', ...hoiAn }] } });
  check('airports: bad role → 400', r.status === 400);
  r = await call({ method: 'POST', path: '/route-airports', body: { stops: [1, 2, 3].map(() => ({ role: 'arrive', ...hoiAn })) } });
  check('airports: more than 2 stops → 400', r.status === 400);
  r = await call({ method: 'POST', path: '/route-airports', body: { stops: [{ role: 'arrive', name: '<script>' }] } });
  check('airports: unsafe town name → 400', r.status === 400);
  let aLimited = false;
  for (let i = 0; i < 31 && !aLimited; i += 1) {
    const x = await call({ method: 'POST', path: '/route-airports', body: { stops: [{ role: 'arrive', name: `Town ${i}` }] }, ip: '6.6.6.6' });
    if (x.status === 429) aLimited = true;
  }
  check('airports: rate-limited per IP', aLimited);

  console.log(out.join('\n')); console.log(`\n${out.filter((x) => x.startsWith('PASS')).length}/${out.length} passed`);
  await db.end(); process.exit(out.some((x) => x.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { loud(); console.error('ERR', e); process.exit(1); });
