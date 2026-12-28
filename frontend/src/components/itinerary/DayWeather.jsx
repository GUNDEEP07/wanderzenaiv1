import { weatherEmoji } from '../../api/googleTravel';

/**
 * One line of Google's forecast under a trip day's heading (owner only — the API decides), e.g.
 * "☀️ Sunny · 29° / 22° · 💧 10%". From 60% rain: a nudge to "Adjust this day" for an indoor plan.
 * Before the forecast covers the trip: "Forecast from 6 Feb". Nothing at all otherwise.
 */
const s = {
  line: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13, color: 'rgba(255,255,255,0.78)', marginTop: 6 },
  credit: { fontSize: 11, color: 'rgba(255,255,255,0.45)' },
  rainy: { marginTop: 8, padding: '8px 12px', borderRadius: 10, fontSize: 13, lineHeight: 1.45, background: 'rgba(96,165,250,0.1)', border: '1px solid rgba(96,165,250,0.3)', color: '#bfdbfe' },
  link: { background: 'none', border: 'none', padding: 0, color: '#93c5fd', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, textDecoration: 'underline' },
};

const dayMonth = (ymd) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

export default function DayWeather({ forecast, opensOn = null, onAdjust = null }) {
  if (!forecast) {
    return opensOn ? <div style={s.line}><span>🌤️ Forecast from {dayMonth(opensOn)}</span></div> : null;
  }
  const temps = forecast.maxC != null && forecast.minC != null ? `${forecast.maxC}° / ${forecast.minC}°` : null;
  return (
    <>
      <div style={s.line} aria-label="Weather forecast">
        <span aria-hidden="true">{weatherEmoji(forecast.type)}</span>
        {forecast.condition && <span>{forecast.condition}</span>}
        {temps && <span>· {temps}</span>}
        {forecast.rainPct != null && <span>· 💧 {forecast.rainPct}%</span>}
        <span style={s.credit}>· Google Weather</span>
      </div>
      {forecast.rainy && (
        <div style={s.rainy} role="note">
          🌧 Rain likely ({forecast.rainPct}%).{' '}
          {onAdjust
            ? <>Want an indoor plan? <button type="button" style={s.link} onClick={onAdjust}>Adjust this day</button></>
            : 'Pack a rain jacket and keep an indoor option in mind.'}
        </div>
      )}
    </>
  );
}
