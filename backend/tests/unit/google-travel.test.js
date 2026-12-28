'use strict';
// Google Routes + Weather clients (Dec 28 2026). No network: fetch is faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');

// The CI unit job has no /opt/nodejs symlink: map it to the layer.
const LAYER = path.resolve(__dirname, '../../layers/shared/nodejs');
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return origLoad.call(this, req.startsWith('/opt/nodejs/') ? path.join(LAYER, req.slice('/opt/nodejs/'.length)) : req, ...rest);
};
process.env.GOOGLE_PLACES_API_KEY = 'test-key';
const routes = require('/opt/nodejs/google-routes');
const weather = require('/opt/nodejs/google-weather');

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

test('routes: drive + transit minutes, coordinates preferred, key in the header, field mask set', async () => {
  routes._cache.clear();
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    return json({ routes: [{ duration: body.travelMode === 'DRIVE' ? '13800s' : '15600s', distanceMeters: 120000 }] });
  };
  const hoiAn = { name: 'Hoi An', country: 'Vietnam', lat: 15.88, lng: 108.33 };
  const hue = { name: 'Hue', region: 'Thua Thien Hue', country: 'Vietnam' };
  const leg = await routes.legTimes(hoiAn, hue, { fetchImpl });
  assert.deepEqual(leg, { driveMin: 230, transitMin: 260 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['X-Goog-Api-Key'], 'test-key');
  assert.equal(calls[0].headers['X-Goog-FieldMask'], 'routes.duration,routes.distanceMeters');
  assert.ok(!calls[0].url.includes('key='), 'key never in the URL');
  assert.deepEqual(calls[0].body.origin, { location: { latLng: { latitude: 15.88, longitude: 108.33 } } });
  assert.deepEqual(calls[0].body.destination, { address: 'Hue, Thua Thien Hue, Vietnam' });
  // Cached: the second ask makes no call.
  await routes.legTimes(hoiAn, hue, { fetchImpl });
  assert.equal(calls.length, 2);
});

test('routes: no transit service → null for transit only; Google down → both null, not cached', async () => {
  routes._cache.clear();
  const leg = await routes.legTimes({ name: 'A' }, { name: 'B' }, {
    fetchImpl: async (u, init) => (JSON.parse(init.body).travelMode === 'TRANSIT' ? json({}) : json({ routes: [{ duration: '3600s' }] })),
  });
  assert.deepEqual(leg, { driveMin: 60, transitMin: null });
  let n = 0;
  const down = async () => { n += 1; return json({ error: 'x' }, 500); };
  assert.deepEqual(await routes.legTimes({ name: 'C' }, { name: 'D' }, { fetchImpl: down }), { driveMin: null, transitMin: null });
  await routes.legTimes({ name: 'C' }, { name: 'D' }, { fetchImpl: down });
  assert.equal(n, 4, 'a total failure is retried next time');
});

test('routes: over the traveller limit uses the fastest mode', () => {
  assert.equal(routes.overLimit({ driveMin: 240, transitMin: 200 }, 'short'), true); // 200 > 150
  assert.equal(routes.overLimit({ driveMin: 240, transitMin: 200 }, 'medium'), false); // 200 < 270
  assert.equal(routes.overLimit({ driveMin: 300, transitMin: null }, 'medium'), true);
  assert.equal(routes.overLimit({ driveMin: 900, transitMin: null }, 'long'), false);
  assert.equal(routes.overLimit({ driveMin: null, transitMin: null }, 'short'), false);
});

test('routes: minutes text and prompt lines', () => {
  assert.equal(routes.formatMinutes(230), '3 h 50');
  assert.equal(routes.formatMinutes(120), '2 h');
  assert.equal(routes.formatMinutes(45), '45 min');
  assert.equal(routes.minutesOf('13800s'), 230);
  assert.equal(routes.minutesOf('bad'), null);
  const text = routes.formatLegsForPrompt([{ name: 'Hoi An' }, { name: 'Hue' }], [{ driveMin: 230, transitMin: 260 }]);
  assert.match(text, /Hoi An → Hue: 3 h 50 by car, 4 h 20 by public transport/);
  assert.equal(routes.formatLegsForPrompt([{ name: 'A' }, { name: 'B' }], [{ driveMin: null, transitMin: null }]), '');
});

const FORECAST = {
  forecastDays: [
    { displayDate: { year: 2027, month: 2, day: 15 }, maxTemperature: { degrees: 28.6 }, minTemperature: { degrees: 21.2 },
      daytimeForecast: { weatherCondition: { description: { text: 'Sunny' }, type: 'CLEAR', iconBaseUri: 'https://maps.gstatic.com/weather/v1/sunny' }, precipitation: { probability: { percent: 10, type: 'RAIN' } } } },
    { displayDate: { year: 2027, month: 2, day: 16 }, maxTemperature: { degrees: 24 }, minTemperature: { degrees: 20 },
      daytimeForecast: { weatherCondition: { description: { text: 'Rain showers' }, type: 'RAIN_SHOWERS', iconBaseUri: 'https://evil.example/x' }, precipitation: { probability: { percent: 80 } } } },
  ],
};

test('weather: daily forecast in our shape, key in the header, odd icon hosts dropped, cached', async () => {
  weather._cache.clear();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return json(FORECAST); };
  const days = await weather.dailyForecast({ lat: 15.88, lng: 108.33 }, { fetchImpl });
  assert.deepEqual(days[0], { date: '2027-02-15', maxC: 29, minC: 21, rainPct: 10, condition: 'Sunny', type: 'CLEAR', icon: 'https://maps.gstatic.com/weather/v1/sunny' });
  assert.equal(days[1].icon, null);
  assert.equal(days[1].rainPct, 80);
  assert.match(calls[0].url, /forecast\/days:lookup\?location\.latitude=15\.88&location\.longitude=108\.33&days=10&pageSize=10&unitsSystem=METRIC/);
  assert.ok(!calls[0].url.includes('key='));
  assert.equal(calls[0].init.headers['X-Goog-Api-Key'], 'test-key');
  await weather.dailyForecast({ lat: 15.881, lng: 108.331 }, { fetchImpl });
  assert.equal(calls.length, 1, 'nearby point → same cache entry');
  await assert.rejects(weather.dailyForecast({ lat: 99, lng: 0 }, { fetchImpl }));
});

test('weather: which trip days are in the 10-day window, and their towns', () => {
  const bases = [{ name: 'Hoi An', lat: 15.88, lng: 108.33 }, { name: 'Hue', lat: 16.46, lng: 107.59 }];
  const days = [1, 2, 3, 4, 5].map((n) => ({ dayNumber: n, base: n <= 3 ? 'Hoi An' : 'Hue, Vietnam' }));
  // Trip starts in 8 days: the window is today .. today+9 (Feb 7–16), so days 1–2.
  const p = weather.forecastPlan({ travelDate: '2027-02-15', days, bases, today: '2027-02-07' });
  assert.deepEqual(p.inWindow.map((r) => [r.dayNumber, r.date, r.base.name]), [
    [1, '2027-02-15', 'Hoi An'], [2, '2027-02-16', 'Hoi An']]);
  // Mid-trip: day 4 onwards are in Hue (base matched by its first word).
  const mid = weather.forecastPlan({ travelDate: '2027-02-15', days, bases, today: '2027-02-18' });
  assert.deepEqual(mid.inWindow.map((r) => [r.dayNumber, r.base.name]), [[4, 'Hue'], [5, 'Hue']]);
  assert.equal(p.opensOn, null);
  // Trip far away: nothing yet, and the date the forecast starts.
  const far = weather.forecastPlan({ travelDate: '2027-02-15', days, bases, today: '2026-12-28' });
  assert.equal(far.inWindow.length, 0);
  assert.equal(far.opensOn, '2027-02-06');
  // Trip over: nothing, no date.
  assert.deepEqual(weather.forecastPlan({ travelDate: '2026-11-01', days, bases, today: '2026-12-28' }), { inWindow: [], opensOn: null });
});

test('weather: trip dates from a string or a pg DATE (local midnight) give the same day', () => {
  assert.equal(weather.dateOfTripDay('2027-02-15', 1), '2027-02-15');
  assert.equal(weather.dateOfTripDay('2027-02-15', 3), '2027-02-17');
  assert.equal(weather.dateOfTripDay(new Date(2027, 1, 15), 1), '2027-02-15'); // what node-postgres returns
  assert.equal(weather.dateOfTripDay('2027-02-28', 2), '2027-03-01');
  assert.equal(weather.dateOfTripDay('nope', 1), null);
});

test('weather: companion prompt lines', () => {
  const t = weather.formatForecastForPrompt([{ dayNumber: 2, date: '2027-02-16', base: 'Hoi An', condition: 'Rain showers', minC: 20, maxC: 24, rainPct: 80 }]);
  assert.match(t, /Day 2 \(2027-02-16, Hoi An\): Rain showers, 20–24 °C, 80% chance of rain/);
  assert.equal(weather.formatForecastForPrompt([]), '');
});

test('routes: Google times are not used for flights, ferries or implausible answers (live, Dec 28)', () => {
  const ok = { driveMin: 167, transitMin: 246 };
  assert.equal(routes.usableLeg({ transferIn: { mode: 'car', hours: 3.5 } }, ok), ok); // Hoi An → Hue
  assert.equal(routes.usableLeg({ transferIn: { mode: 'flight', hours: 2.5 } }, { driveMin: 699, transitMin: 885 }), null); // Hanoi → Hoi An
  assert.equal(routes.usableLeg({ transferIn: { mode: 'car', hours: 3, note: 'Car + short ferry' } }, { driveMin: null, transitMin: 409 }), null); // Lan Ha Bay
  assert.equal(routes.usableLeg({ transferIn: { mode: 'train', hours: 2 } }, { driveMin: 300, transitMin: null }), null); // > 2× the estimate
  assert.equal(routes.usableLeg({ transferIn: null }, ok), ok); // no estimate to compare with
  assert.equal(routes.usableLeg({ transferIn: { mode: 'car', hours: 3 } }, { driveMin: null, transitMin: null }), null);
  const text = routes.formatLegsForPrompt(
    [{ name: 'Hanoi' }, { name: 'Hoi An', transferIn: { mode: 'flight', hours: 2.5 } }, { name: 'Hue', transferIn: { mode: 'car', hours: 3.5 } }],
    [{ driveMin: 699, transitMin: 885 }, ok]);
  assert.doesNotMatch(text, /Hanoi → Hoi An/);
  assert.match(text, /Hoi An → Hue: 2 h 47 by car/);
});

test('usableLeg: train/bus legs need a Google transit time (Japan has none, UAT Dec 29)', () => {
  const { usableLeg } = require(path.join(__dirname, '../../layers/shared/nodejs/google-routes.js'));
  assert.equal(usableLeg({ transferIn: { mode: 'Train', hours: 2.75 } }, { driveMin: 295, transitMin: null }), null);
  assert.equal(usableLeg({ transferIn: { mode: 'Bus', hours: 2 } }, { driveMin: 62, transitMin: null }), null);
  const car = { driveMin: 101, transitMin: null };
  assert.equal(usableLeg({ transferIn: { mode: 'car', hours: 2 } }, car), car);
});
