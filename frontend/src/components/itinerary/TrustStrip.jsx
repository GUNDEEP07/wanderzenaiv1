import { routeStops } from '../../utils/tripPlan';
import { useLegTimes, legsOf, legKey, usableLeg, fastestMin, formatMinutes } from '../../api/googleTravel';

/**
 * Trust strip (Dec 30 2026, Gundeep chose "Trip page + free Day 1"): what makes this plan more than
 * an AI chat answer, in numbers, at the top of every trip, locked free trips included.
 *   "✓ 28 of 30 places confirmed on Google Maps · 2 swapped for better-rated spots · longest transfer 1 h 11"
 * Numbers only: the Google check audit (itinerary.googleCheck, counts survive lockItinerary) and the
 * route's transfers (live Google times when usable, else the route's own estimate).
 */

const s = {
  strip: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', margin: '0 0 16px', padding: '10px 14px', borderRadius: 12, background: 'rgba(0,212,170,0.07)', border: '1px solid rgba(0,212,170,0.25)', fontSize: 13, lineHeight: 1.45, color: 'rgba(255,255,255,0.85)' },
  item: { display: 'inline-flex', alignItems: 'center', gap: 6 },
  tick: { color: '#00d4aa', fontWeight: 800 },
  dot: { color: 'rgba(255,255,255,0.4)' },
  credit: { fontSize: 11, color: 'rgba(255,255,255,0.5)', marginLeft: 4 },
};

const num = (v) => (Array.isArray(v) ? v.length : Math.max(0, Number(v) || 0));

/** Facts for the strip, or [] when there is nothing worth saying. Pure, for tests. */
export function trustFacts(itinerary, times = {}) {
  const facts = [];
  const gc = itinerary?.googleCheck;
  if (gc) {
    const checked = num(gc.checked);
    const swapped = num(gc.swapped);
    const confirmed = Math.min(checked, num(gc.ok) + swapped);
    if (checked >= 3) {
      facts.push({ key: 'places', text: `${confirmed} of ${checked} places confirmed on Google Maps` });
      if (swapped > 0) facts.push({ key: 'swaps', text: `${swapped} swapped for better-rated ${swapped === 1 ? 'spot' : 'spots'}` });
    }
  }
  const route = routeStops(itinerary);
  if (route.length === 1) {
    facts.push({ key: 'base', text: 'one base, no packing up' });
  } else if (route.length > 1) {
    let longest = null; // minutes
    let fromGoogle = true;
    for (const [a, b] of legsOf(route)) {
      const leg = usableLeg(b, times[legKey(a, b)]);
      let min = leg ? fastestMin(leg) : null;
      if (min === null) {
        const h = Number(b.transferIn?.hours);
        if (!(h > 0)) continue;
        min = Math.round(h * 60);
        fromGoogle = false;
      }
      if (longest === null || min > longest) longest = min;
    }
    if (longest !== null) facts.push({ key: 'transfer', text: `longest transfer ${fromGoogle ? '' : 'about '}${formatMinutes(longest)}` });
  }
  return facts;
}

export default function TrustStrip({ itinerary }) {
  const route = routeStops(itinerary);
  const times = useLegTimes(route.length > 1 ? [route] : []);
  const facts = trustFacts(itinerary, times);
  if (!facts.length) return null;
  const google = facts.some((f) => f.key === 'places');
  return (
    <p style={s.strip} aria-label="Checks on this plan">
      {facts.map((f, i) => (
        <span key={f.key} style={s.item}>
          {i === 0 ? <span aria-hidden="true" style={s.tick}>✓</span> : <span aria-hidden="true" style={s.dot}>·</span>}
          {i === 0 ? f.text.charAt(0).toUpperCase() + f.text.slice(1) : f.text}
        </span>
      ))}
      {google && <span style={s.credit}>Google Maps</span>}
    </p>
  );
}
