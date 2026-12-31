import React, { useEffect } from 'react';
import { useRouteAirports, choiceFor, airportName, airportHours, hoursLabel, sameChoice, FAR_HOURS } from '../../api/airports';

/**
 * "Your route" → which airport to fly into and home from (Dec 31 2026). The first and last stops'
 * airports are checked live on Google Places; the result is saved on the route (route.airports)
 * so the itinerary plans Day 1 and the last day around them and the flight links use them.
 * Google's names and times are shown live only; the route keeps our hint + Google's placeId.
 */

const s = {
  box: { background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 12, padding: '0.85rem 1rem', marginBottom: '1rem' },
  head: { fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.55)', marginBottom: '0.4rem' },
  row: { display: 'flex', flexDirection: 'column', gap: 3, padding: '0.45rem 0' },
  line: { color: '#fff', fontSize: '0.92rem', lineHeight: 1.5 },
  meta: { color: 'rgba(255,255,255,0.65)', fontSize: '0.8rem', lineHeight: 1.5 },
  ok: { color: '#7fffe0', fontSize: '0.8rem' },
  warn: { color: '#ffb86b', fontSize: '0.8rem', lineHeight: 1.5 },
  credit: { color: 'rgba(255,255,255,0.45)', fontSize: '0.7rem' },
  select: { marginTop: 4, minHeight: 40, maxWidth: '100%', borderRadius: 10, border: '1px solid rgba(255,255,255,0.18)', background: '#0a0f1e', color: '#fff', padding: '0 10px', fontFamily: 'inherit', fontSize: '0.85rem' },
};

/** The traveller's own pick for this end, if it still belongs to that stop. */
const keptPick = (choice, stop) => (choice?.picked && choice.near === stop?.name ? choice.placeId : null);

function End({ role, stop, result, choice, loading, onPick }) {
  if (!stop) return null;
  const verb = role === 'arrive' ? 'Fly into' : 'Fly home from';
  const toFrom = role === 'arrive' ? 'to' : 'from';
  const all = result ? [result.best, ...(result.others || [])].filter(Boolean) : [];
  const shown = (choice?.placeId && all.find((a) => a.placeId === choice.placeId)) || result?.best || null;
  const hint = stop.airport || null;
  // Before the choice is saved, a Google match for our hint still shows our code.
  const own = choice || (shown?.fromHint || !shown ? hint : null);
  const name = airportName(own, shown?.name);
  const h = shown ? airportHours({ ...shown, hours: shown.fromHint ? hint?.hours : null }) : (own?.hours ?? null);
  const far = h > FAR_HOURS;

  if (loading) {
    return <div style={s.row}><span style={s.meta}>✈ {verb}… checking airports near {stop.name} on Google Maps</span></div>;
  }
  if (!name) {
    return (
      <div style={s.row}>
        <span style={s.line}>✈ {verb}: <strong>no airport found near {stop.name}</strong></span>
        <span style={s.warn}>⚠︎ Check how to get {role === 'arrive' ? 'there' : 'back to an airport'} before you book flights.</span>
      </div>
    );
  }
  return (
    <div style={s.row}>
      <span style={s.line}>
        ✈ {verb} <strong>{name}</strong>
        {h ? <span style={s.meta}> · about {hoursLabel(h)} {toFrom} {stop.name}</span> : null}
      </span>
      {shown && <span style={s.ok}>✓ Checked on Google Maps{shown.km != null ? ` · ${shown.km} km ${toFrom} ${stop.name}` : ''} <span style={s.credit}>· Google Maps</span></span>}
      {!shown && result === null && <span style={s.meta}>Couldn’t check it on Google Maps right now.</span>}
      {!shown && result && <span style={s.warn}>⚠︎ Google Maps couldn’t confirm this airport near {stop.name}. Check it before you book.</span>}
      {shown && hint && !result.hintFound && (
        <span style={s.meta}>We couldn’t confirm {airportName(hint)}, so this is the nearest airport Google Maps found.</span>
      )}
      {far && (
        <span style={s.warn}>
          ⚠︎ {role === 'arrive'
            ? `It’s about ${hoursLabel(h)} from the airport to ${stop.name}, so Day 1 is mostly the journey.`
            : `${stop.name} is about ${hoursLabel(h)} from the airport. Fine with an evening flight; otherwise move your last night closer to the airport.`}
        </span>
      )}
      {all.length > 1 && (
        <label style={s.meta}>
          Other airports nearby
          <select
            style={{ ...s.select, display: 'block' }}
            aria-label={role === 'arrive' ? 'Airport to fly into' : 'Airport to fly home from'}
            value={shown?.placeId || ''}
            onChange={(e) => onPick(e.target.value)}
          >
            {all.map((a) => (
              <option key={a.placeId} value={a.placeId}>{a.name}{a.km != null ? ` (${a.km} km)` : ''}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/**
 * @param {{ route: { bases: object[], airports?: object }, onChange: (route: object) => void }} props
 */
export default function RouteAirports({ route, onChange }) {
  const bases = route?.bases || [];
  const first = bases[0] || null;
  const last = bases[bases.length - 1] || null;
  const { arrive, depart, loading } = useRouteAirports(bases);

  // Keep route.airports in step with the first/last stop and the checks (and the traveller's pick).
  useEffect(() => {
    if (loading || !first) return;
    const next = {
      arrive: choiceFor('arrive', first, arrive, keptPick(route.airports?.arrive, first)),
      depart: choiceFor('depart', last, depart, keptPick(route.airports?.depart, last)),
    };
    const value = next.arrive || next.depart ? next : null;
    if (!sameChoice(value, route.airports || null)) onChange({ ...route, airports: value });
  }, [loading, arrive, depart, first?.name, last?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!first) return null;
  const pick = (role, stop, result) => (placeId) => {
    const choice = choiceFor(role, stop, result, placeId);
    onChange({ ...route, airports: { ...(route.airports || {}), [role]: choice } });
  };
  return (
    <section style={s.box} aria-label="Airports">
      <div style={s.head}>Flights</div>
      <End role="arrive" stop={first} result={arrive} choice={route.airports?.arrive?.near === first.name ? route.airports.arrive : null} loading={loading} onPick={pick('arrive', first, arrive)} />
      <End role="depart" stop={last} result={depart} choice={route.airports?.depart?.near === last.name ? route.airports.depart : null} loading={loading} onPick={pick('depart', last, depart)} />
      <div style={s.meta}>Your first and last days are planned around these airports.</div>
    </section>
  );
}
