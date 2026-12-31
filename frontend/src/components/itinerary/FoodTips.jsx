import { plainText } from '../../utils/plainText';
import { dietLabel } from '../plantrip/WhoIsTravelling';

/**
 * "Eating with your food rules" (Dec 31 2026, Gundeep chose food rules everywhere): the phrase to
 * say locally, what to watch for and what fits. Written by the itinerary generator (diet.js
 * FOOD_TIPS_SCHEMA); shown on free trips too, because it's about eating safely.
 */
const s = {
  card: { background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 16, padding: '18px 18px', marginBottom: 16 },
  heading: { margin: '0 0 6px', fontSize: 12, fontWeight: 800, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#00d4aa' },
  rules: { margin: '0 0 12px', fontSize: 14, color: 'rgba(255,255,255,0.75)' },
  phraseBox: { background: 'rgba(0,212,170,0.08)', border: '1px solid rgba(0,212,170,0.3)', borderRadius: 12, padding: '12px 14px', marginBottom: 12 },
  phrase: { fontSize: 20, fontWeight: 800, lineHeight: 1.35, color: '#fff' },
  sub: { fontSize: 13, color: 'rgba(255,255,255,0.7)', marginTop: 4, lineHeight: 1.5 },
  label: { fontSize: 13, fontWeight: 800, color: 'rgba(255,255,255,0.85)', margin: '10px 0 4px' },
  list: { margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14, lineHeight: 1.55, color: 'rgba(255,255,255,0.82)' },
  note: { margin: '12px 0 0', fontSize: 12, lineHeight: 1.5, color: 'rgba(255,255,255,0.6)' },
};

export default function FoodTips({ itinerary }) {
  const diet = Array.isArray(itinerary?.diet) ? itinerary.diet : [];
  const t = itinerary?.foodTips || null;
  if (!diet.length && !t) return null;
  const watch = (t?.watchFor || []).filter(Boolean);
  const fits = (t?.easyFinds || []).filter(Boolean);
  return (
    <section style={s.card} aria-labelledby="wz-food">
      <h2 id="wz-food" style={s.heading}>Eating with your food rules</h2>
      {diet.length > 0 && <p style={s.rules}>{dietLabel(diet)} — every meal in this plan fits.</p>}
      {t?.phrase && (
        <div style={s.phraseBox}>
          <div style={s.phrase} lang="und">{t.phrase}</div>
          {t.pronunciation && <div style={s.sub}>Say: {plainText(t.pronunciation)}</div>}
          {t.meaning && <div style={s.sub}>Means: {plainText(t.meaning)}</div>}
          <div style={s.sub}>Show this to the waiter, or save it to your phone.</div>
        </div>
      )}
      {watch.length > 0 && (<>
        <div style={s.label}>Watch for</div>
        <ul style={s.list}>{watch.map((x, i) => <li key={i}>{plainText(x)}</li>)}</ul>
      </>)}
      {fits.length > 0 && (<>
        <div style={s.label}>Easy finds</div>
        <ul style={s.list}>{fits.map((x, i) => <li key={i}>{plainText(x)}</li>)}</ul>
      </>)}
      <p style={s.note}>Always ask — ingredients can be hidden in stocks and sauces. For allergies we can’t guarantee a dish is safe.</p>
    </section>
  );
}
