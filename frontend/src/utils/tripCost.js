import { formatPrice } from '../api/pricing';

/**
 * Trip cost ESTIMATE for the planner's Stays & flights step (Nov 22 2026, design "Estimated cost").
 * Inputs are typical prices from destination insights (never live quotes); the UI says so.
 *
 * plan:        stayPlan() rows ({ name, country, nights }) in route order
 * estimates:   label → { currency, stays: [{ style, label, low, high }], flights: { cheapest, direct, note } | null }
 * stayChoices: label → chosen style (default: the first option)
 * flightChoice: 'cheapest' | 'direct'
 * Rooms: one per two adults (children share). Flights: per seat, adults + children.
 */
export function tripCost({ plan = [], estimates = {}, stayChoices = {}, flightChoice = 'cheapest', adults = 2, kids = 0, firstLabel = '' }) {
  const rooms = Math.max(1, Math.ceil((Number(adults) || 1) / 2));
  const seats = Math.max(1, (Number(adults) || 1) + (Number(kids) || 0));
  const stays = [];
  let missing = 0;
  for (const st of plan) {
    if (!st.nights) continue;
    const label = [st.name, st.country].filter(Boolean).join(', ');
    const opts = estimates[label]?.stays || [];
    const opt = opts.find((o) => o.style === stayChoices[label]) || opts[0];
    if (!opt) { missing += 1; continue; }
    stays.push({ label, name: st.name, nights: st.nights, option: opt, low: opt.low * st.nights * rooms, high: opt.high * st.nights * rooms });
  }
  const f = estimates[firstLabel]?.flights || null;
  const fare = f ? ((flightChoice === 'direct' && f.direct) || f.cheapest) : null;
  const flights = fare ? { kind: flightChoice === 'direct' && f.direct ? 'direct' : 'cheapest', perPerson: fare, seats, low: fare.low * seats, high: fare.high * seats } : null;
  const low = stays.reduce((a, x) => a + x.low, 0) + (flights?.low || 0);
  const high = stays.reduce((a, x) => a + x.high, 0) + (flights?.high || 0);
  return { rooms, seats, stays, flights, missingStays: missing, low, high, mid: Math.round((low + high) / 2 / 10) * 10 };
}

/**
 * Against a whole-trip budget, using the whole RANGE (Dec 30 2026, design "ranges + budget warning"):
 *   over      — even the low end of flights + stays is more than the budget
 *   maybeOver — the high end is more than the budget
 *   tight     — what's left a day (middle of the range) for food and activities is less than one night's stay
 *               (UAT: ₹45,000 for Nepal left ~₹475 a day and nothing warned)
 *   ok        — otherwise
 * left / perDay are from the middle of the range; leftLow/leftHigh and perDayLow/perDayHigh bound it.
 */
export function budgetCheck(cost, budget, budgetScope, days) {
  const b = Number(budget);
  if (!b || budgetScope !== 'full-trip' || !cost?.high) return null;
  const n = Number(days) || 0;
  const per = (x) => (n ? Math.round(x / n) : null);
  const left = b - cost.mid;
  const leftLow = b - cost.high;
  const leftHigh = b - cost.low;
  const nightly = (cost.stays || []).length
    ? Math.min(...cost.stays.map((x) => Number(x.option?.low) || 0)) * (cost.rooms || 1)
    : 0;
  let level = 'ok';
  if (leftHigh < 0) level = 'over';
  else if (leftLow < 0) level = 'maybeOver';
  else if (n && nightly > 0 && per(left) < nightly) level = 'tight';
  return {
    budget: b, left, perDay: per(left), leftLow, leftHigh, perDayLow: per(leftLow), perDayHigh: per(leftHigh),
    level, over: level === 'over',
  };
}

/** "A$180" (symbol only) and "A$180 AUD" (with the code). */
export const money = (n, cur) => formatPrice(Math.round(n), cur).replace(/\s[A-Z]{3}$/, '');
// When the symbol IS the code ("SGD 1,090"), don't add it twice ("SGD 1,090 SGD", UAT Dec 29).
export const moneyCode = (n, cur) => {
  const f = formatPrice(Math.round(n), cur);
  const code = String(cur || '').toUpperCase();
  return code && f.startsWith(`${code}`) && f.endsWith(` ${code}`) ? f.slice(0, -(code.length + 1)) : f;
};
