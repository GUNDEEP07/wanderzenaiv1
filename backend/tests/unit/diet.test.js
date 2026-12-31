'use strict';
// Food rules (Dec 31 2026): what clashes, what the prompts say, Google swaps and ideas that fit.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

const LAYER = path.join(__dirname, '../../layers/shared/nodejs');
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request.startsWith('/opt/nodejs/')) request = path.join(LAYER, request.slice('/opt/nodejs/'.length));
  return origLoad.call(this, request, ...rest);
};
process.env.GOOGLE_PLACES_API_KEY = 'test-key';

const diet = require(path.join(LAYER, 'diet.js'));
const rp = require(path.join(LAYER, 'route-plan.js'));
const { lockItinerary } = require(path.join(LAYER, 'trip-access.js'));
const { tripBrief } = require(path.join(LAYER, 'trip-context.js'));
const gp = require(path.join(LAYER, 'google-places.js'));
const { checkItineraryPlaces } = require(path.join(__dirname, '../../functions/itinerary-gen/google-check.js'));

test('sanitizeDiet keeps known rules once, in order; effective() adds what they imply', () => {
  assert.deepEqual(diet.sanitizeDiet(['no_beef', 'halal', 'bogus', 'halal', 42]), ['halal', 'no_beef']);
  assert.deepEqual(diet.sanitizeDiet('vegan'), []);
  assert.deepEqual([...diet.effective(['vegan'])].sort(), ['no_beef', 'no_pork', 'vegan', 'vegetarian']);
  assert.ok(diet.effective(['halal']).has('no_pork'));
});

test('conflicts: names and types that clash — including Vietnamese — and no false alarms', () => {
  const c = (name, d, extra = {}) => diet.conflicts({ name, ...extra }, d);
  assert.equal(c('Phở Bò Gia Truyền', ['no_beef']), true);
  assert.equal(c('Quán Heo Quay', ['no_pork']), true);
  assert.equal(c('Bún Chả Hương Liên', ['no_pork']), true);
  assert.equal(c('Smokin Pug BBQ Steakhouse', ['halal']), false); // halal: pork/alcohol, not beef…
  assert.equal(c('Smokin Pug Pork Ribs', ['halal']), true);
  assert.equal(c('Kala Kala Beach Bar', ['halal']), true);
  assert.equal(c('Quiet Corner', ['halal'], { primaryType: 'wine_bar' }), true);
  assert.equal(c('Cơm Gà Bà Buội', ['vegetarian']), true);
  assert.equal(c('Green Leaf', ['vegetarian'], { vegetarian: false }), true); // Google says no veg food
  assert.equal(c('Gelato Lab', ['vegan']), true);
  // never: words inside other words, cafés, the rule not chosen
  for (const [n, d] of [['Barcelona Tapas', ['halal']], ['Hambleton Cafe', ['no_pork']], ['Bánh Mì Phượng', ['no_beef']], ['Cà phê Giảng', ['vegetarian']], ['Phở Bò', []], ['Phở Bò', ['no_pork']]]) {
    assert.equal(c(n, d), false, `${n} / ${d}`);
  }
});

test('the itinerary prompt carries the rules, hidden-ingredient warnings and a no-safety-promise for allergies', () => {
  const p = rp.sanitizePrefs({ adults: 6, kids: [7], diet: ['no_pork', 'no_beef'], dietNotes: 'peanut allergy' });
  const t = rp.formatPrefsForItinerary(p);
  assert.match(t, /FOOD RULES — REQUIRED/);
  assert.match(t, /no pork, ham, bacon, lard or pork stock\/bones/);
  assert.match(t, /no beef or beef stock/);
  assert.match(t, /hidden ingredients/);
  assert.match(t, /"peanut allergy"\. If this mentions an allergy, never claim a dish is safe/);
  assert.doesNotMatch(rp.formatPrefsForItinerary(rp.sanitizePrefs({ adults: 2 })), /FOOD RULES/);
  assert.match(diet.dietPromptText(['halal']), /never make a bar, pub or brewery the meal stop/);
  assert.match(diet.dietPromptText(['vegan']), /fully vegetarian\/vegan/);
});

test('sanitizeFoodTips: bounded plain strings; nothing useful → null', () => {
  const t = diet.sanitizeFoodTips({ phrase: 'Không thịt bò, không thịt heo', pronunciation: 'kohng tit baw, kohng tit hay-oh', meaning: 'No beef, no pork', watchFor: ['Pho broth is often beef', '<b>x</b>', 5, 'a', 'b', 'c'], easyFinds: ['Chicken pho (phở gà)'] });
  assert.equal(t.phrase, 'Không thịt bò, không thịt heo');
  assert.equal(t.watchFor.length, 4);
  assert.ok(!t.watchFor.join('').includes('<'));
  assert.equal(diet.sanitizeFoodTips({ phrase: '  ' }), null);
  assert.equal(diet.sanitizeFoodTips('x'), null);
});

test('free trips keep the food rules and Food tips; the companion is told the rules', () => {
  const it = { title: 'T', days: [{ dayNumber: 1, theme: 'a' }, { dayNumber: 2, theme: 'b' }], diet: ['halal'], foodTips: { phrase: 'Halal?', watchFor: [], easyFinds: [] } };
  const locked = lockItinerary(it);
  assert.deepEqual(locked.diet, ['halal']);
  assert.equal(locked.foodTips.phrase, 'Halal?');
  const brief = tripBrief({ destination: 'Vietnam', days: 2 }, it, {});
  assert.match(brief, /FOOD RULES \(follow in every food suggestion\): Halal/);
  assert.match(brief, /Food phrase: Halal\?/);
});

// ── Google: swaps that fit, ideas that fit ──────────────────────────────────
const g = (n, t, r, c, extra = {}) => ({ id: `ChIJ${n.replace(/\W/g, '')}000000`, displayName: { text: n }, businessStatus: 'OPERATIONAL', rating: r, userRatingCount: c, primaryType: t, types: [t], ...extra });
const queries = [];
const fetchImpl = async (url, opts) => {
  const body = JSON.parse(opts.body);
  queries.push({ q: body.textQuery, mask: opts.headers['X-Goog-FieldMask'] });
  const DB = {
    'Quán Heo Quay, Hoi An': [g('Quán Heo Quay', 'restaurant', 4.6, 900)],
    'Morning Glory, Hoi An': [g('Morning Glory', 'vietnamese_restaurant', 4.5, 5000)],
    'best halal restaurants in Hoi An': [g('Pork Belly House', 'restaurant', 4.8, 900), g('Ganesh Indian Restaurant', 'indian_restaurant', 4.6, 1500)],
    'best vegetarian restaurants in Hoi An': [g('Bep Chay Chicken Grill', 'restaurant', 4.7, 400), g('Minh Hien Vegetarian', 'vegetarian_restaurant', 4.6, 800, { servesVegetarianFood: true })],
  };
  const hit = Object.entries(DB).find(([k]) => body.textQuery.startsWith(k));
  return { ok: true, status: 200, json: async () => ({ places: hit ? hit[1] : [] }) };
};
const trip = () => ({ days: [{ dayNumber: 1, base: 'Hoi An',
  eveningActivity: { time: '19:00', activity: 'Dinner at Quán Heo Quay', location: 'Quán Heo Quay', insiderTip: 'Quán Heo Quay is busy.' },
  localEats: { name: 'Morning Glory', dish: 'cao lau', venueName: null } }] });

test('google check: a clashing eatery Google found is swapped for one that fits (halal search, never a pork place)', async () => {
  queries.length = 0;
  const it = trip();
  const s = await checkItineraryPlaces(it, { townOf: (d) => d.base, foodRules: ['halal'], fetchImpl, log: { warn() {} } });
  assert.equal(it.days[0].eveningActivity.location, 'Ganesh Indian Restaurant');
  assert.match(it.days[0].eveningActivity.insiderTip, /Ganesh Indian Restaurant is busy/);
  assert.deepEqual(s.swapped.map((x) => [x.from, x.to, x.reason]), [['Quán Heo Quay', 'Ganesh Indian Restaurant', 'diet']]);
  assert.ok(queries.some((x) => x.q === 'best halal restaurants in Hoi An'));
  assert.ok(!queries.some((x) => x.mask.includes('servesVegetarianFood')), 'no extra-cost field unless vegetarian');
  assert.equal(it.days[0].localEats.placeId, 'ChIJMorningGlory000000'); // fits: kept
});

test('google check: vegetarian swaps ask Google for servesVegetarianFood and skip meat names', async () => {
  queries.length = 0;
  const it = trip();
  await checkItineraryPlaces(it, { townOf: (d) => d.base, foodRules: ['vegetarian'], fetchImpl, log: { warn() {} } });
  assert.equal(it.days[0].eveningActivity.location, 'Minh Hien Vegetarian');
  assert.ok(queries.some((x) => x.q === 'best vegetarian restaurants in Hoi An' && x.mask.includes('servesVegetarianFood')));
});

test('google check: no food rules → exactly the old behaviour (the pork place is fine)', async () => {
  const it = trip();
  const s = await checkItineraryPlaces(it, { townOf: (d) => d.base, fetchImpl, log: { warn() {} } });
  assert.equal(it.days[0].eveningActivity.location, 'Quán Heo Quay');
  assert.equal(s.swapped.length, 0);
});

test('google check: nothing that fits nearby → kept, flagged for the trip page', async () => {
  const it = trip();
  const none = async (url, opts) => (JSON.parse(opts.body).textQuery.startsWith('best') ? { ok: true, status: 200, json: async () => ({ places: [] }) } : fetchImpl(url, opts));
  await checkItineraryPlaces(it, { townOf: (d) => d.base, foodRules: ['no_pork'], fetchImpl: none, log: { warn() {} } });
  assert.equal(it.days[0].eveningActivity.location, 'Quán Heo Quay');
  assert.equal(it.days[0].eveningActivity.foodRuleWarning, true);
});

test('must-see ideas: the food search asks for places that fit and drops clashing ones', async () => {
  const seen = [];
  const f = async (url, opts) => {
    const q = JSON.parse(opts.body).textQuery;
    seen.push(q);
    const places = q.startsWith('halal') ? [g('Bia Hoi Corner', 'bar', 4.6, 900), g('Halal Kitchen', 'restaurant', 4.7, 300)]
      : q.startsWith('scenic') ? [g('Pork Hill Lookout', 'tourist_attraction', 4.7, 300)] : [];
    return { ok: true, status: 200, json: async () => ({ places }) };
  };
  const ideas = await gp.ideasNear({ name: 'Hanoi', country: 'Vietnam' }, { foodRules: ['halal'], fetchImpl: f });
  assert.ok(seen.includes('halal cafes and restaurants in Hanoi, Vietnam'));
  assert.deepEqual(ideas.map((p) => p.name).sort(), ['Halal Kitchen', 'Pork Hill Lookout']); // a sight is never "food"
});
