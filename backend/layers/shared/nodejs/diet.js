'use strict';

/**
 * Food rules (Dec 31 2026, Gundeep chose: Vegetarian / Vegan, Halal, No pork / No beef, applied
 * everywhere). One list for the whole backend: what the traveller picked (tripPrefs.diet), how the
 * AI must plan meals, how the Google restaurant swap searches and what it must never pick, the
 * must-see food ideas, the "Food tips" card and the trip companion.
 *
 * Name-based checks are a safety net, not a guarantee (a restaurant's name rarely says "pork").
 * The AI is told the rules for every meal; the trip page says "always ask".
 */

const DIETS = {
  vegetarian: {
    label: 'Vegetarian',
    rule: 'vegetarian: no meat, poultry or fish of any kind — fish sauce, shrimp paste and meat or bone stock count as meat',
  },
  vegan: {
    label: 'Vegan',
    rule: 'vegan: no animal products at all — no meat, fish, eggs, dairy, honey, fish sauce, shrimp paste or bone stock',
  },
  halal: {
    label: 'Halal',
    rule: 'halal: no pork or pork products (lard, gelatine, pork stock) and no alcohol in dishes; prefer halal-certified or Muslim-run places and never pick a bar, pub or brewery as a meal stop',
  },
  no_pork: {
    label: 'No pork',
    rule: 'no pork: no pork, ham, bacon, lard or pork stock/bones — often hidden in broths, dumplings, sausages and sauces',
  },
  no_beef: {
    label: 'No beef',
    rule: 'no beef: no beef or beef stock — often in noodle soups and broths',
  },
};
const DIET_KEYS = Object.keys(DIETS);

/** Picked food rules: known keys only, each once, in a stable order. */
function sanitizeDiet(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return DIET_KEYS.filter((k) => list.includes(k));
}

/** What a set of rules rules OUT: vegan ⇒ vegetarian ⇒ no pork + no beef; halal ⇒ no pork. */
function effective(diet) {
  const d = new Set(sanitizeDiet(diet));
  if (d.has('vegan')) d.add('vegetarian');
  if (d.has('vegetarian')) { d.add('no_pork'); d.add('no_beef'); }
  if (d.has('halal')) d.add('no_pork');
  return d;
}

// Word match that also works for Vietnamese/Thai/… letters (\b is ASCII-only).
const words = (list, extra = '') => new RegExp(`(?:^|[^\\p{L}])(?:${list.join('|')})(?=$|[^\\p{L}])${extra ? `|${extra}` : ''}`, 'iu');
const PORK_RE = words(['pork', 'ham', 'bacon', 'lechon', 'char ?siu', 'tonkatsu', 'tonkotsu', 'babi', 'porchetta', 'prosciutto',
  'salumeria', 'chorizo', 'jam[oó]n', 'carnitas', 'schwein\\w*', 'hog', 'pig', 'piggy', 'swine', 'siu yuk', 'bak kut teh',
  'heo', 'lợn', 'thịt heo', 'babi guling', 'bún chả', 'bun cha', 'xá xíu'], 'หมู|豚|猪|돼지');
const BEEF_RE = words(['beef', 'steak', 'steakhouse', 'wagyu', 'brisket', 'bulgogi', 'asado', 'churrasc\\w*', 'rindfleisch',
  'yakiniku', 'gyudon', 'bò', 'phở bò', 'bò né'], '牛|소고기');
const MEAT_RE = words(['chicken', 'gà', 'duck', 'vịt', 'lamb', 'mutton', 'goat', 'dê', 'kebab', 'shawarma', 'butcher\\w*',
  'bbq', 'barbecue', 'grill', 'grillhouse', 'seafood', 'hải sản', 'fish', 'oyster\\w*', 'crab', 'lobster', 'sushi', 'yakitori',
  'burger\\w*', 'meat\\w*', 'carvery', 'rotisserie', 'smokehouse', 'ốc', 'cá', 'tôm']);
const DAIRY_EGG_RE = words(['cheese\\w*', 'fromagerie', 'creamery', 'dairy', 'gelato', 'gelateria', 'ice cream']);
const ALCOHOL_RE = words(['bar', 'pub', 'brewery', 'brewpub', 'beer\\w*', 'wine', 'winery', 'taproom', 'izakaya', 'tavern',
  'bia hơi', 'cocktail\\w*', 'saloon', 'beer garden']);
const ALCOHOL_TYPES = new Set(['bar', 'pub', 'wine_bar', 'night_club', 'brewery', 'cocktail_bar', 'beer_garden', 'brewpub', 'sports_bar', 'lounge_bar']);

/**
 * Does this eatery clash with the food rules? `place` = { name, primaryType?, types?, vegetarian? }
 * (vegetarian = Google's servesVegetarianFood, live only). Name/type based: a safety net.
 */
function conflicts(place, diet) {
  const d = effective(diet);
  if (!d.size || !place) return false;
  const name = String(place.name || '');
  if (d.has('no_pork') && PORK_RE.test(name)) return true;
  if (d.has('no_beef') && BEEF_RE.test(name)) return true;
  if (d.has('vegetarian')) {
    if (MEAT_RE.test(name)) return true;
    if (place.vegetarian === false) return true;
  }
  if (d.has('vegan') && DAIRY_EGG_RE.test(name)) return true;
  if (sanitizeDiet(diet).includes('halal')) {
    const types = new Set([place.primaryType, ...(place.types || [])].filter(Boolean));
    if (ALCOHOL_RE.test(name) || [...types].some((t) => ALCOHOL_TYPES.has(t))) return true;
  }
  return false;
}

/** The word to put in a Google search for food that fits ('vegan restaurants in …'), or ''. */
function searchWord(diet) {
  const d = sanitizeDiet(diet);
  if (d.includes('vegan')) return 'vegan';
  if (d.includes('vegetarian')) return 'vegetarian';
  if (d.includes('halal')) return 'halal';
  return '';
}

/** Ask Google for servesVegetarianFood (an extra-cost field) only when it matters. */
const wantsVegFlag = (diet) => effective(diet).has('vegetarian');

/** "Halal · No beef" */
const dietLabel = (diet) => sanitizeDiet(diet).map((k) => DIETS[k].label).join(' · ');

/**
 * Itinerary prompt block. '' when no rules and no notes.
 * @param {string[]} diet
 * @param {string|null} notes the traveller's own words (allergies etc.) — never promise safety
 */
function dietPromptText(diet, notes = null) {
  const d = sanitizeDiet(diet);
  if (!d.length && !notes) return '';
  const lines = [];
  if (d.length) {
    lines.push(`- Every meal, food stop, café, localEats and food tip must fit: ${d.map((k) => DIETS[k].rule).join('; ')}.`);
    lines.push('- Pick dishes that fit and say why they fit. Where a famous local dish usually breaks these rules, name it once and give the version that fits (or a good alternative). Warn about hidden ingredients typical here (stocks, sauces, pastes) in one short line where it matters.');
    if (d.includes('halal')) lines.push('- Name halal or Muslim-run places where they exist; never make a bar, pub or brewery the meal stop.');
    if (d.includes('vegan') || d.includes('vegetarian')) lines.push('- Prefer places that are fully vegetarian/vegan (e.g. Buddhist vegetarian restaurants) over meat places with one veggie dish.');
  }
  if (notes) lines.push(`- The traveller also says about food: "${notes}". If this mentions an allergy, never claim a dish is safe — tell them to ask every time.`);
  return `

FOOD RULES — REQUIRED (the traveller chose these):
${lines.join('\n')}`;
}

/** Overview schema addition for the Food tips card (only asked when there are food rules). */
const FOOD_TIPS_SCHEMA = '"foodTips": { "phrase": "how to say the food rules in the local language (one short sentence, local script)", "pronunciation": "simple English-letters pronunciation, or null for Latin scripts", "meaning": "what the phrase says in English", "watchFor": ["2-4 short warnings: local dishes or hidden ingredients that usually break the rules"], "easyFinds": ["2-4 short tips: dishes, cuisines or kinds of places that fit"] }';

/** Food tips from Claude's overview → plain, bounded strings, or null. */
function sanitizeFoodTips(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = (v, max) => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, max) : null);
  const list = (v) => (Array.isArray(v) ? v.map((x) => s(x, 160)).filter(Boolean).slice(0, 4) : []);
  const out = { phrase: s(raw.phrase, 160), pronunciation: s(raw.pronunciation, 160), meaning: s(raw.meaning, 160), watchFor: list(raw.watchFor), easyFinds: list(raw.easyFinds) };
  return out.phrase || out.watchFor.length || out.easyFinds.length ? out : null;
}

module.exports = {
  DIETS, DIET_KEYS, sanitizeDiet, effective, conflicts, searchWord, wantsVegFlag, dietLabel,
  dietPromptText, FOOD_TIPS_SCHEMA, sanitizeFoodTips, PORK_RE, BEEF_RE, MEAT_RE, ALCOHOL_RE,
};
