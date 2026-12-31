'use strict';
// Airports for a route (Dec 31 2026): hints, Google check, prompt lines, curated data.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const LAYER = path.resolve(__dirname, '../../layers/shared/nodejs');
const airports = require(path.join(LAYER, 'airports.js'));
const { sanitizeRoute, formatRouteOverview, buildRouteOptionsPrompt, sanitizePrefs } = require(path.join(LAYER, 'route-plan.js'));
const { COUNTRIES, GATEWAYS, curatedOptions } = require(path.join(LAYER, 'curated-routes.js'));

const PID = (n) => `ChIJ${'a'.repeat(20)}${n}`;

test('sanitizeHint keeps a name or IATA code, uppercases the code, bounds the hours', () => {
  assert.deepEqual(airports.sanitizeHint({ name: 'Da Nang International Airport', code: 'dad', hours: '0.8' }), { name: 'Da Nang International Airport', code: 'DAD', hours: 0.75 });
  assert.deepEqual(airports.sanitizeHint({ code: 'HUI' }), { name: null, code: 'HUI', hours: null });
  assert.equal(airports.sanitizeHint({ code: 'XXXX' }), null);
  assert.equal(airports.sanitizeHint({ name: '   ' }), null);
  assert.equal(airports.sanitizeHint('DAD'), null);
  assert.equal(airports.sanitizeHint({ name: 'X', hours: 99 }).hours, null);
  assert.equal(airports.sanitizeHint({ name: '<script>Airport</script>' }).name.includes('<'), false);
});

test('sanitizeRoute keeps stop airports and route.airports; drops a bad placeId', () => {
  const r = sanitizeRoute({
    bases: [
      { name: 'Hoi An', days: 3, airport: { name: 'Da Nang International Airport', code: 'DAD', hours: 0.75 } },
      { name: 'Hue', days: 2, airport: { code: 'HUI', hours: 0.5 } },
    ],
    airports: {
      arrive: { placeId: PID(1), code: 'DAD', name: 'Da Nang International Airport', hours: 0.75, near: 'Hoi An' },
      depart: { placeId: 'bad id!', near: 'Hue' },
    },
  }, 5);
  assert.equal(r.bases[0].airport.code, 'DAD');
  assert.equal(r.airports.arrive.placeId, PID(1));
  assert.equal(r.airports.depart, null); // bad placeId and nothing else
  assert.equal(sanitizeRoute({ bases: [{ name: 'Hue', days: 2 }] }, 2).airports, undefined);
});

test('routeAirports: a checked choice only counts while it belongs to the first/last stop', () => {
  const route = {
    bases: [{ name: 'Hoi An', days: 2, airport: { code: 'DAD', name: 'Da Nang International Airport', hours: 0.75 } },
      { name: 'Hue', days: 2, airport: { code: 'HUI', name: 'Phu Bai International Airport', hours: 0.5 } }],
    airports: { arrive: { placeId: PID(2), code: null, name: null, hours: null, near: 'Hoi An' }, depart: { placeId: PID(3), near: 'Hoi An' } },
  };
  const { arrive, depart } = airports.routeAirports(route);
  assert.equal(arrive.placeId, PID(2));
  assert.equal(depart.code, 'HUI'); // the depart choice was for Hoi An (stops were reordered): use Hue's hint
  assert.equal(depart.placeId, null);
});

test('airportPromptText: arrival on Day 1, departure on the last day, far airports say so', () => {
  const route = sanitizeRoute({ bases: [
    { name: 'Kandy', days: 3, airport: { code: 'CMB', name: 'Bandaranaike International Airport', hours: 3.5 } },
    { name: 'Mirissa', days: 3, airport: { code: 'CMB', name: 'Bandaranaike International Airport', hours: 3 } },
  ] }, 6);
  const t = airports.airportPromptText(route, [1, 2, 6], 6);
  assert.match(t, /Day 1 \(ARRIVAL\): the traveller flies into Bandaranaike International Airport \(CMB\), ~3 h 30 from Kandy/);
  assert.match(t, /journey takes most of the day/);
  assert.match(t, /Day 6 \(DEPARTURE\): the traveller flies home from Bandaranaike International Airport \(CMB\), ~3 h from Mirissa/);
  assert.match(t, /3 h before an international flight/);
  assert.doesNotMatch(t, /mostly the journey/); // 3 h is not over FAR_HOURS
  assert.equal(airports.airportPromptText(route, [3, 4], 6), ''); // middle days: nothing
});

test('airportPromptText: live names fill a placeId-only choice; no data still guards the last day', () => {
  const route = { bases: [{ name: 'Sapa', days: 3 }], airports: { depart: { placeId: PID(4), near: 'Sapa' } } };
  const t = airports.airportPromptText(route, [3], 3, { depart: { name: 'Noi Bai International Airport', hours: 5.5 } });
  assert.match(t, /flies home from Noi Bai International Airport, ~5 h 30 from Sapa/);
  assert.match(t, /mostly the journey/);
  const bare = airports.airportPromptText({ bases: [{ name: 'Bali' }] }, [1, 5], 5);
  assert.match(bare, /Day 1 \(ARRIVAL\)/);
  assert.match(bare, /Day 5 \(DEPARTURE\): the traveller leaves today/);
});

test('formatRouteOverview names the flights', () => {
  const route = sanitizeRoute({ bases: [
    { name: 'Hoi An', days: 3, airport: { code: 'DAD', name: 'Da Nang International Airport' } },
    { name: 'Hue', days: 2, airport: { code: 'HUI', name: 'Phu Bai International Airport' } },
  ] }, 5);
  assert.match(formatRouteOverview(route), /Flights: fly into Da Nang International Airport \(DAD\), fly home from Phu Bai International Airport \(HUI\)\./);
});

test('Claude route prompts ask for each stop\'s airport', () => {
  const base = { destination: 'Laos', days: 7, travelStyle: [], prefs: sanitizePrefs({}) };
  assert.match(buildRouteOptionsPrompt(base), /"airport": \{ "name"/);
  assert.match(buildRouteOptionsPrompt({ ...base, angle: 'compact' }), /nearest airport with scheduled passenger flights/);
});

test('every curated stop has a hand-checked airport, and curated options carry it', () => {
  for (const c of Object.values(COUNTRIES)) {
    for (const r of c.routes) {
      for (const b of r.bases) {
        const g = GATEWAYS[b.name];
        assert.ok(g, `no airport for ${b.name}`);
        assert.match(g.code, /^[A-Z]{3}$/);
        assert.ok(g.hours > 0 && g.hours <= 8, `${b.name} hours`);
      }
    }
  }
  const o = curatedOptions({ destination: 'Vietnam', days: 7 });
  assert.ok(o.options.every((opt) => opt.bases.every((b) => b.airport && b.airport.code)));
});

// ── Google check (fake searchText / legTimes) ─────────────────────────────
const place = (id, name, lat, lng, types = ['airport'], primaryType = 'airport') => ({ placeId: PID(id), name, location: { lat, lng }, types, primaryType });
const HOI_AN = { name: 'Hoi An', country: 'Vietnam', lat: 15.88, lng: 108.33 };

test('checkStopAirport: confirms the hint first, lists nearer/other airports, skips airstrips and far ones', async () => {
  const calls = [];
  const searchText = async (q, opts) => {
    calls.push([q, opts.includedType]);
    if (q.startsWith('Da Nang')) return [place(1, 'Da Nang International Airport', 16.05, 108.2)];
    return [
      place(5, 'Hoi An Airstrip', 15.9, 108.3, ['airport'], 'airstrip'),
      place(6, 'Chu Lai International Airport', 15.4, 108.7),
      place(1, 'Da Nang International Airport', 16.05, 108.2),
      place(7, 'Noi Bai International Airport', 21.2, 105.8), // ~700 km: not Hoi An's
      place(8, 'Military Air Base', 15.95, 108.35),
    ];
  };
  const legTimes = async () => ({ driveMin: 42, transitMin: null });
  const r = await airports.checkStopAirport(HOI_AN, { name: 'Da Nang International Airport', code: 'DAD', hours: 0.75 }, { searchText, legTimes });
  assert.equal(r.hintFound, true);
  assert.equal(r.best.placeId, PID(1));
  assert.equal(r.best.fromHint, true);
  assert.equal(r.best.code, 'DAD');
  assert.equal(r.best.driveMin, 42);
  assert.deepEqual(r.others.map((o) => o.placeId), [PID(6)]);
  assert.equal(r.best.location, undefined); // only what the browser needs
  assert.ok(calls.every(([, t]) => t === 'airport'), 'always a strict airport search');
});

test('checkStopAirport: a hint Google can\'t find → nearest airport, not from the hint', async () => {
  const searchText = async (q) => (q.startsWith('Imaginary') ? [] : [place(6, 'Chu Lai International Airport', 15.4, 108.7), place(1, 'Da Nang International Airport', 16.05, 108.2)]);
  const r = await airports.checkStopAirport(HOI_AN, { name: 'Imaginary Airport', code: 'ZZZ' }, { searchText });
  assert.equal(r.hintFound, false);
  assert.equal(r.best.placeId, PID(1)); // closer than Chu Lai
  assert.equal(r.best.fromHint, false);
  assert.equal(r.best.code, null);
});

test('checkStopAirport: Google failing gives an empty answer, never a throw', async () => {
  const r = await airports.checkStopAirport(HOI_AN, null, { searchText: async () => { throw new Error('503'); } });
  assert.deepEqual(r, { best: null, others: [], hintFound: false });
});

test('airportHours: Google\'s time unless it is wildly over our estimate (islands)', () => {
  assert.equal(airports.airportHours({ driveMin: 45, hours: 0.75 }), 0.75);
  assert.equal(airports.airportHours({ driveMin: 600, hours: 2.5 }), 2.5); // Gili Air by road: nonsense
  assert.equal(airports.airportHours({ driveMin: null, transitMin: 90 }), 1.5);
  assert.equal(airports.airportHours({ hours: 2 }), 2);
});

test('checkStopAirport: closed, old and planned airports never win (live Dec 31: Luang Prabang, Sapa)', async () => {
  const LP = { name: 'Luang Prabang', country: 'Laos', lat: 19.89, lng: 102.13 };
  const searchText = async () => [
    { ...place(1, 'Old Luang Prabang Airport', 19.9, 102.14) },
    { ...place(2, 'Dự án Cảng hàng không Sapa', 19.88, 102.12) },
    { ...place(3, 'Closed Field Airport', 19.89, 102.13), status: 'CLOSED_PERMANENTLY' },
    { ...place(4, 'Luang Prabang International Airport', 19.9, 102.16, ['international_airport', 'airport']) },
    { ...place(5, 'Udomxai Airport', 20.68, 101.99) },
  ];
  const r = await airports.checkStopAirport(LP, null, { searchText });
  assert.equal(r.best.name, 'Luang Prabang International Airport');
  assert.deepEqual(r.others.map((o) => o.name), []); // Udomxai is small: not offered as an alternative
});

test('checkStopAirport: an international airport beats a slightly nearer domestic one, not a far one', async () => {
  const searchText = async () => [
    place(1, 'Small Domestic Airport', 15.9, 108.35),
    place(2, 'Big International Airport', 16.2, 108.2, ['international_airport', 'airport']),
  ];
  assert.equal((await airports.checkStopAirport(HOI_AN, null, { searchText })).best.name, 'Big International Airport');
  const far = async () => [place(1, 'Small Domestic Airport', 15.9, 108.35), place(2, 'Far International Airport', 18.5, 106, ['international_airport'])];
  assert.equal((await airports.checkStopAirport(HOI_AN, null, { searchText: far })).best.name, 'Small Domestic Airport');
});

test('checkStopAirport: live Dec 31 Puglia — a transfer company and a flying field never beat Bari / Brindisi', async () => {
  const POLIGNANO = { name: 'Polignano a Mare', country: 'Italy', lat: 40.99, lng: 17.22 };
  const searchText = async () => [
    place(1, 'Transfer Experience', 41.0, 17.21),
    place(2, 'Bari International Airport-Karol Wojtyla', 41.14, 16.76, ['international_airport', 'airport']),
    place(3, 'Taranto-Grottaglie Airport', 40.52, 17.4),
  ];
  const r = await airports.checkStopAirport(POLIGNANO, null, { searchText });
  assert.equal(r.best.name, 'Bari International Airport-Karol Wojtyla');
  assert.ok(!r.others.some((o) => o.name === 'Transfer Experience'));
  const LECCE = { name: 'Lecce', country: 'Italy', lat: 40.35, lng: 18.17 };
  const lecce = async () => [place(4, 'Aeroporto di Lecce - Lepore', 40.36, 18.29), place(5, 'Brindisi Airport', 40.66, 17.95, ['international_airport', 'airport'])];
  assert.equal((await airports.checkStopAirport(LECCE, null, { searchText: lecce })).best.name, 'Brindisi Airport');
});

test('checkStopAirport: thousands of Google reviews count as a real airport when the type is missing', async () => {
  const LECCE = { name: 'Lecce', country: 'Italy', lat: 40.35, lng: 18.17 };
  const lecce = async () => [{ ...place(4, 'Aeroporto di Lecce - Lepore', 40.36, 18.29), reviews: 40 }, { ...place(5, 'Brindisi Airport', 40.66, 17.95), reviews: 9000 }];
  assert.equal((await airports.checkStopAirport(LECCE, null, { searchText: lecce })).best.name, 'Brindisi Airport');
});

test('checkStopAirport: alternatives are real airline airports, no duplicates (live Dec 31: Hanoi, Lan Ha Bay)', async () => {
  const HANOI = { name: 'Hanoi', country: 'Vietnam', lat: 21.03, lng: 105.85 };
  const searchText = async (q) => (q.startsWith('Noi Bai')
    ? [{ ...place(1, 'Noi Bai International Airport', 21.22, 105.81, ['international_airport', 'airport']), reviews: 30000 }]
    : [
      { ...place(2, 'Cảng hàng không Hà Nội (Gia Lâm)', 21.04, 105.89), reviews: 60 },
      { ...place(3, '河內機場', 21.221, 105.807), reviews: 20 },
      { ...place(4, 'Hoa Lac Airport', 21.0, 105.5), reviews: 15 },
      { ...place(5, 'Sân máy bay thủy phi cơ Hải Âu', 20.9, 106.9), reviews: 10 },
      { ...place(6, 'Cat Bi International Airport', 20.82, 106.72, ['international_airport', 'airport']), reviews: 8000 },
    ]);
  const r = await airports.checkStopAirport(HANOI, { name: 'Noi Bai International Airport', code: 'HAN' }, { searchText });
  assert.equal(r.best.name, 'Noi Bai International Airport');
  assert.deepEqual(r.others.map((o) => o.name), ['Cat Bi International Airport']);
});

test('checkStopAirport: no airline airport in the first search → one more search for international ones (live Dec 31: Lecce)', async () => {
  const LECCE = { name: 'Lecce', region: 'Puglia', country: 'Italy', lat: 40.35, lng: 18.17 };
  const queries = [];
  const searchText = async (q) => {
    queries.push(q);
    if (q.startsWith('international airport near')) return [{ ...place(5, 'Brindisi Airport', 40.66, 17.95), reviews: 9000 }];
    return [{ ...place(4, 'Aeroporto di Lecce - Lepore', 40.36, 18.29), reviews: 40 }];
  };
  const r = await airports.checkStopAirport(LECCE, null, { searchText });
  assert.equal(r.best.name, 'Brindisi Airport');
  assert.deepEqual(queries, ['airport near Lecce, Puglia, Italy', 'international airport near Lecce, Puglia, Italy']);
  // a hint or an airline airport in the first search → no second search
  queries.length = 0;
  await airports.checkStopAirport(HOI_AN, null, { searchText: async (q) => { queries.push(q); return [place(1, 'Da Nang International Airport', 16.05, 108.2)]; } });
  assert.equal(queries.length, 1);
});

test('flight time slots: Day 1 and the last day follow when they land and when the flight leaves', () => {
  const route = sanitizeRoute({ bases: [
    { name: 'Hanoi', days: 3, airport: { code: 'HAN', name: 'Noi Bai International Airport', hours: 1 } },
    { name: 'Hoi An', days: 3, airport: { code: 'DAD', name: 'Da Nang International Airport', hours: 0.75 } },
  ] }, 6);
  const late = airports.airportPromptText(route, [1], 6, {}, { arrive: 'late' });
  assert.match(late, /They land late at night \(after 21:00\)/);
  assert.match(late, /only the transfer and check-in — no dinner plans, no activities/);
  const evening = airports.airportPromptText(route, [1], 6, {}, { arrive: 'evening' });
  assert.match(evening, /Nothing in the morning or afternoon/);
  const early = airports.airportPromptText(route, [6], 6, {}, { depart: 'morning' });
  assert.match(early, /The flight home leaves in the morning \(before 12:00\)/);
  assert.match(early, /Put the farewell experiences on the day before/);
  const eveningOut = airports.airportPromptText(route, [6], 6, {}, { depart: 'evening' });
  assert.match(eveningOut, /a full relaxed morning/);
  // no slots → the old wording
  assert.match(airports.airportPromptText(route, [1], 6), /keep it light/);
  assert.deepEqual(airports.sanitizeFlightTimes({ arrive: 'late', depart: 'noon' }), { arrive: 'late', depart: null });
  assert.equal(airports.sanitizeFlightTimes({ arrive: 'x' }), null);
});
