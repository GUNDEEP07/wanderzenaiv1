'use strict';

// Run: node --test backend/tests/unit/*.test.js
// Google Places (New) client: quality bar, name matching, must-see ideas, photos. Fake fetch only.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.GOOGLE_PLACES_API_KEY = 'test-key';
const gp = require(path.join(__dirname, '../../layers/shared/nodejs/google-places.js'));

// Each sample place gets its own spot (~1 km apart) unless the test sets one.
let spot = 0;
const place = (o) => ({
  id: `ChIJ${(o.n || 'x').replace(/\W/g, '')}0000000`, displayName: { text: o.n }, businessStatus: o.s || 'OPERATIONAL',
  rating: o.r, userRatingCount: o.c, primaryType: o.t, types: [o.t], location: o.loc || { latitude: -45.03 + (spot += 0.01) % 0.2, longitude: 168.66 },
  googleMapsUri: `https://maps.google.com/?cid=${o.n}`, primaryTypeDisplayName: { text: o.t },
  photos: o.photo ? [{ name: `places/ChIJ${o.n.replace(/\W/g, '')}0000000/photos/AbCdEfGhIjKlMn`, authorAttributions: [{ displayName: 'Kyle Zhou', uri: 'https://maps.google.com/contrib/1' }] }] : undefined,
});
const fakeFetch = (handler) => {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: opts?.body ? JSON.parse(opts.body) : null });
    const out = await handler(url, opts, calls.at(-1));
    return { ok: true, status: 200, json: async () => out, text: async () => JSON.stringify(out) };
  };
  fn.calls = calls;
  return fn;
};

test('quality bar: food/paid ≥4.2★ from 30+ reviews; free sights only need to be open', () => {
  const n = (o) => gp.normalize(place(o));
  assert.equal(gp.passesBar(n({ n: 'Aosta', t: 'italian_restaurant', r: 4.6, c: 596 })), true);
  assert.equal(gp.passesBar(n({ n: 'Kea Cafe', t: 'cafe', r: 3.3, c: 122 })), false);
  assert.equal(gp.passesBar(n({ n: 'New cafe', t: 'cafe', r: 5, c: 4 })), false);
  assert.equal(gp.passesBar(n({ n: 'Lake Hayes Walkway', t: 'hiking_area', r: 4.1, c: 14 })), true);
  assert.equal(gp.passesBar(n({ n: 'Shut', t: 'park', s: 'CLOSED_PERMANENTLY' })), false);
  assert.match(gp.barReason(n({ n: 'Kea Cafe', t: 'cafe', r: 3.3, c: 122 })), /rated 3.3 from 122/);
  assert.equal(gp.barReason(null), 'not found on Google');
});

test('name matching tolerates Google naming, rejects a different place', () => {
  assert.equal(gp.sameName('Onsen Hot Pools', 'Onsen Hot Pools & Day Spa'), true);
  assert.equal(gp.sameName('Te Anau Glowworm Caves', 'RealNZ | Te Anau Glowworm Caves'), true);
  assert.equal(gp.sameName('Marble Mountains', 'The Marble Mountains'), true);
  assert.equal(gp.sameName("Henry's Park", 'Henry Creek Campsite'), false);
  assert.equal(gp.sameName('Glenorchy Cafe (The GY Cafe)', "Mrs Glen's Cafe"), false);
});

test('checkPlace: found + good, invented, and low-rated', async () => {
  const f = fakeFetch((url, opts, c) => {
    const q = c.body.textQuery;
    if (q.startsWith('Aosta')) return { places: [place({ n: 'Aosta', t: 'italian_restaurant', r: 4.6, c: 596 })] };
    if (q.startsWith("Henry's Park")) return { places: [place({ n: 'Henry Creek Campsite', t: 'campground', r: 4.1, c: 194 })] };
    if (q.startsWith('Kea Cafe')) return { places: [place({ n: 'Kea Cafe', t: 'cafe', r: 3.3, c: 122 })] };
    return {};
  });
  const a = await gp.checkPlace('Aosta', 'Arrowtown, New Zealand', { fetchImpl: f });
  assert.equal(a.ok, true); assert.match(a.place.placeId, /^ChIJ/);
  const h = await gp.checkPlace("Henry's Park", 'Te Anau, New Zealand', { fetchImpl: f });
  assert.deepEqual([h.ok, h.place, h.reason], [false, null, 'not found on Google']);
  const k = await gp.checkPlace('Kea Cafe', 'Te Anau, New Zealand', { fetchImpl: f });
  assert.equal(k.ok, false); assert.match(k.reason, /rated 3.3/);
  // key in a header, never in the URL; field mask set
  assert.equal(f.calls[0].opts.headers['X-Goog-Api-Key'], 'test-key');
  assert.ok(!f.calls[0].url.includes('test-key'));
  assert.match(f.calls[0].opts.headers['X-Goog-FieldMask'], /places\.rating/);
});

test('ideasNear: three theme searches near the stop, bar applied, far and duplicate places dropped, mixed', async () => {
  const far = { latitude: -43.53, longitude: 172.63 }; // Christchurch, ~330 km
  const f = fakeFetch((url, opts, c) => {
    const q = c.body.textQuery;
    if (q.startsWith('scenic walks')) return { places: [place({ n: 'Queenstown Hill Track', t: 'hiking_area', r: 4.8, c: 1236, photo: true }), place({ n: 'Far Walk', t: 'hiking_area', r: 5, c: 900, loc: far }), place({ n: 'Bobs Cove Track', t: 'hiking_area', r: 4.7, c: 507 })] };
    if (q.startsWith('local cafes')) return { places: [place({ n: 'Fergbaker', t: 'bakery', r: 4.6, c: 2346 }), place({ n: 'Kea Cafe', t: 'cafe', r: 3.3, c: 122 }), place({ n: 'Queenstown Hill Track', t: 'hiking_area', r: 4.8, c: 1236 })] };
    return { places: [place({ n: 'Queenstown', t: 'locality', r: 4.9, c: 9999 }), place({ n: 'Lakes District Museum', t: 'museum', r: 4.5, c: 1243 })] };
  });
  const ideas = await gp.ideasNear({ name: 'Queenstown', country: 'New Zealand', lat: -45.03, lng: 168.66 }, { fetchImpl: f });
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every((c) => c.body.locationBias?.circle?.radius === 40000));
  assert.deepEqual(ideas.map((p) => p.name), ['Queenstown Hill Track', 'Fergbaker', 'Lakes District Museum', 'Bobs Cove Track']);
  assert.equal(ideas[0].photo.authors[0].name, 'Kyle Zhou');
});

test('photoUri: validates the resource name and the returned host; key in a header', async () => {
  const f = fakeFetch(() => ({ photoUri: 'https://lh3.googleusercontent.com/places/abc=s480' }));
  const name = 'places/ChIJabcdefghij/photos/AbCdEfGhIjKlMn';
  assert.equal(await gp.photoUri(name, { fetchImpl: f }), 'https://lh3.googleusercontent.com/places/abc=s480');
  assert.match(f.calls[0].url, /media\?maxWidthPx=480&skipHttpRedirect=true$/);
  await assert.rejects(gp.photoUri('../../etc/passwd', { fetchImpl: f }), /bad photo name/);
  const evil = fakeFetch(() => ({ photoUri: 'https://evil.example.com/x.jpg' }));
  await assert.rejects(gp.photoUri(name, { fetchImpl: evil }), /unexpected photo url/);
});

test('maps link uses the place ID scheme when we have one', () => {
  assert.equal(gp.mapsUrlFor('Aosta', 'ChIJabcdefghij123'), 'https://www.google.com/maps/search/?api=1&query=Aosta&query_place_id=ChIJabcdefghij123');
  assert.equal(gp.mapsUrlFor('Aosta', 'bad id!'), 'https://www.google.com/maps/search/?api=1&query=Aosta');
});

test('details: fresh rating, weekday hours, photo per ID; bad IDs dropped; one failure isolated', async () => {
  const f = fakeFetch((url) => {
    if (url.includes('ChIJaostaaaaaaa1')) return { id: 'ChIJaostaaaaaaa1', displayName: { text: 'Aosta' }, businessStatus: 'OPERATIONAL', rating: 4.6, userRatingCount: 596, googleMapsUri: 'https://maps.google.com/?cid=1', regularOpeningHours: { weekdayDescriptions: ['Monday: 5:00 – 8:30 PM', 'Tuesday: Closed'] } };
    throw new Error('boom');
  });
  const out = await gp.details(['ChIJaostaaaaaaa1', 'ChIJbrokenbroke2', '../evil'], { fetchImpl: f });
  assert.deepEqual(Object.keys(out), ['ChIJaostaaaaaaa1']);
  assert.deepEqual(out.ChIJaostaaaaaaa1.hours, ['Monday: 5:00 – 8:30 PM', 'Tuesday: Closed']);
  assert.equal(out.ChIJaostaaaaaaa1.rating, 4.6);
  assert.equal(f.calls.length, 2); // '../evil' never sent
  assert.match(f.calls[0].opts.headers['X-Goog-FieldMask'], /regularOpeningHours\.weekdayDescriptions/);
});

test('ideasNear drops near-duplicates (same café twice, two names for one sight)', async () => {
  const at = (lat, lng) => ({ latitude: lat, longitude: lng });
  const f = fakeFetch((url, opts, c) => {
    const q = c.body.textQuery;
    if (q.startsWith('local cafes')) return { places: [place({ n: "Thom's Sourdough Bakery & Coffee - Old town", t: 'bakery', r: 4.8, c: 2200, loc: at(15.877, 108.33) }), place({ n: "Thom's Sourdough Bakery", t: 'bakery', r: 4.8, c: 816, loc: at(15.89, 108.34) })] };
    if (q.startsWith('hidden gems')) return { places: [place({ n: 'Hue Historic Citadel', t: 'historical_landmark', r: 4.5, c: 40234, loc: at(16.4698, 107.5786) }), place({ n: 'Hue Imperial City', t: 'historical_landmark', r: 4.6, c: 25096, loc: at(16.4700, 107.5790) })] };
    return { places: [] };
  });
  const ideas = await gp.ideasNear({ name: 'Hoi An', country: 'Vietnam' }, { fetchImpl: f });
  assert.deepEqual(ideas.map((p) => p.name), ["Thom's Sourdough Bakery & Coffee - Old town", 'Hue Historic Citadel']);
});

test('villages, streets and bridges are free sights; cafés and spas get the bar', () => {
  const n = (o) => gp.normalize(place(o));
  assert.equal(gp.passesBar(n({ n: 'Kim Long', t: 'sublocality', c: 0 })), true);
  assert.equal(gp.passesBar(n({ n: 'Nguyen Dinh Chieu Walking Street', t: 'route', c: 3 })), true);
  assert.equal(gp.passesBar(n({ n: 'Quiet spa', t: 'spa', r: 4.0, c: 300 })), false);
  assert.equal(gp.isFreeSight(n({ n: 'Cafe', t: 'coffee_shop' })), false);
});

test('nearDuplicate: one big site under two names, even 700 m apart (live Hue, Dec 27)', () => {
  const p = (name, lat, lng) => ({ name, location: { lat, lng } });
  const citadel = p('Hue Historic Citadel', 16.4698, 107.5786);
  assert.equal(gp.nearDuplicate(citadel, p('Hue Imperial City', 16.4675, 107.5840), 'Hue'), true);
  assert.equal(gp.nearDuplicate(citadel, p('Đại Nội Huế', 16.4690, 107.5800), 'Hue'), true);
  // A different sight nearby stays.
  assert.equal(gp.nearDuplicate(citadel, p('Dong Ba Market', 16.4720, 107.5880), 'Hue'), false);
  assert.equal(gp.nearDuplicate(citadel, p('Tomb of Tu Duc', 16.4330, 107.5650), 'Hue'), false);
  // One shared word is not enough far away: two different citadels 10+ km apart both stay.
  assert.equal(gp.nearDuplicate(p('Quang Tri Citadel', 16.7500, 107.1900), p('Hue Citadel', 16.4698, 107.5786), 'Hue'), false);
  // The town's own name never makes two places the same.
  assert.equal(gp.nearDuplicate(p('Hue Night Walking Street', 16.4670, 107.5940), p('Hue Royal Tombs Tour', 16.4400, 107.5700), 'Hue'), false);
});

test('autocomplete: Autocomplete (New) + Essentials details, field masks, country from secondary text', async () => {
  const calls = [];
  const f = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.endsWith('/places:autocomplete')) {
      assert.equal(opts.method, 'POST');
      assert.match(opts.headers['X-Goog-FieldMask'], /suggestions\.placePrediction\.placeId/);
      assert.equal(JSON.parse(opts.body).input, 'Takayama');
      assert.equal(JSON.parse(opts.body).languageCode, 'en');
      assert.deepEqual(JSON.parse(opts.body).includedPrimaryTypes, ['locality', 'postal_town', 'administrative_area_level_3', 'administrative_area_level_1', 'country']);
      return { ok: true, json: async () => ({ suggestions: [
        { placePrediction: { placeId: 'ChIJTakayama00000', text: { text: 'Takayama, Gifu, Japan' }, structuredFormat: { mainText: { text: 'Takayama' }, secondaryText: { text: 'Gifu, Japan' } } } },
        { placePrediction: { placeId: 'ChIJBroken0000000', text: { text: 'Broken' } } },
        { queryPrediction: { text: { text: 'takayama ramen' } } },
        { placePrediction: { placeId: 'bad id!', text: { text: 'Nope' } } },
      ] }) };
    }
    assert.equal(opts.headers['X-Goog-FieldMask'], 'id,location,formattedAddress');
    assert.match(url, /\?languageCode=en/);
    if (url.includes('ChIJBroken')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, json: async () => ({ id: 'ChIJTakayama00000', location: { latitude: 36.146, longitude: 137.252 }, formattedAddress: 'Takayama, Gifu, Japan' }) };
  };
  const out = await gp.autocomplete('Takayama', { fetchImpl: f });
  assert.deepEqual(out, [{ placeId: 'ChIJTakayama00000', name: 'Takayama', country: 'Japan', area: 'Gifu, Japan', description: 'Takayama, Gifu, Japan', lat: 36.146, lng: 137.252 }]);
  assert.equal(calls.length, 3); // autocomplete + 2 valid place IDs
});

test('autocomplete: short input makes no call; a Google error throws', async () => {
  let n = 0;
  assert.deepEqual(await gp.autocomplete(' a ', { fetchImpl: async () => { n++; } }), []);
  assert.equal(n, 0);
  await assert.rejects(gp.autocomplete('Ubud', { fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'denied' }) }), /403/);
});

test('autocomplete: a country has no secondary text, so it is its own country', async () => {
  const f = async (url) => url.endsWith(':autocomplete')
    ? { ok: true, json: async () => ({ suggestions: [{ placePrediction: { placeId: 'ChIJLaos000000000', text: { text: 'Laos' }, structuredFormat: { mainText: { text: 'Laos' } } } }] }) }
    : { ok: true, json: async () => ({ location: { latitude: 19.8, longitude: 102.4 } }) };
  const [laos] = await gp.autocomplete('Laos', { fetchImpl: f });
  assert.equal(laos.country, 'Laos');
  assert.equal(laos.description, 'Laos');
});

test('autocomplete: drops businesses and repeated names, keeps towns and countries', async () => {
  const pred = (id, text, types) => ({ placePrediction: { placeId: `ChIJ${id}000000000000`, text: { text }, structuredFormat: { mainText: { text: text.split(',')[0] }, secondaryText: { text: text.split(',').slice(1).join(',').trim() } }, types } });
  const f = async (url) => url.endsWith(':autocomplete')
    ? { ok: true, json: async () => ({ suggestions: [
      pred('Town', 'Takayama, Gifu, Japan', ['locality', 'political']),
      pred('Twin', 'Takayama, Gifu, Japan', ['locality', 'political']),
      pred('Food', 'Takayama Ramen, Gifu, Japan', ['restaurant', 'food']),
      pred('Hosp', 'Takayama Red Cross Hospital, Gifu, Japan', ['hospital']),
      pred('Ctry', 'Japan', ['country', 'political']),
    ] }) }
    : { ok: true, json: async () => ({ location: { latitude: 36.1, longitude: 137.2 } }) };
  const out = await gp.autocomplete('Takayama', { fetchImpl: f });
  assert.deepEqual(out.map((p) => p.name), ['Takayama', 'Japan']);
});
