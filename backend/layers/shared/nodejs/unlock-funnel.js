'use strict';

const { ensureUnlockColumn } = require('./trip-access');

/**
 * Free Day 1 → unlock funnel (Dec 30 2026, Gundeep chose "Own counts, admin page"). Our own database
 * only: no third-party tracking. Counts DELIVERED trips by the week they were planned, leaving out
 * test accounts (they skip the paywall, so they would skew the rate).
 *
 *   freeTrips  — plan 'free' (route + Day 1)
 *   unlocked   — of those, unlocked later (submissions.unlocked_at, set by form-handler unlock.js)
 *   paidTrips  — planned on a paid plan straight away (credit, Trip Pass or Wanderer)
 *   unlockRate — unlocked / freeTrips, as a whole percent (null when there were no free trips)
 */

const MAX_WEEKS = 52;

const FUNNEL_SQL = `
  SELECT to_char(date_trunc('week', s.created_at), 'YYYY-MM-DD') AS week,
         COUNT(*) FILTER (WHERE s.plan = 'free')::int AS free_trips,
         COUNT(*) FILTER (WHERE s.plan = 'free' AND s.unlocked_at IS NOT NULL)::int AS unlocked,
         COUNT(*) FILTER (WHERE s.plan IS DISTINCT FROM 'free')::int AS paid_trips
    FROM submissions s
   WHERE s.status = 'email_sent'
     AND s.created_at >= date_trunc('week', NOW()) - ($1::int - 1) * INTERVAL '1 week'
     AND NOT EXISTS (SELECT 1 FROM test_accounts t WHERE LOWER(t.email) = LOWER(s.email))
   GROUP BY 1
   ORDER BY 1 DESC`;

const rate = (part, whole) => (whole > 0 ? Math.round((100 * part) / whole) : null);

/** Rows from FUNNEL_SQL → the API shape (pure, for tests). */
function shapeFunnel(rows = []) {
  const weeks = rows.map((r) => ({
    week: r.week,
    freeTrips: Number(r.free_trips) || 0,
    unlocked: Number(r.unlocked) || 0,
    paidTrips: Number(r.paid_trips) || 0,
  })).map((w) => ({ ...w, unlockRate: rate(w.unlocked, w.freeTrips) }));
  const total = weeks.reduce((a, w) => ({
    freeTrips: a.freeTrips + w.freeTrips, unlocked: a.unlocked + w.unlocked, paidTrips: a.paidTrips + w.paidTrips,
  }), { freeTrips: 0, unlocked: 0, paidTrips: 0 });
  return { weeks, total: { ...total, unlockRate: rate(total.unlocked, total.freeTrips) } };
}

/**
 * @param {{ query: Function }} db  pg pool or client
 * @param {{ weeks?: number }} [opts]  how many weeks back, this week included (1–52, default 12)
 */
async function unlockFunnel(db, { weeks = 12 } = {}) {
  const n = Math.min(MAX_WEEKS, Math.max(1, Math.floor(Number(weeks)) || 12));
  // unlocked_at self-creates on first unlock; make sure a fresh database can answer.
  await ensureUnlockColumn(db);
  const { rows } = await db.query(FUNNEL_SQL, [n]);
  return { weeksBack: n, ...shapeFunnel(rows) };
}

module.exports = { unlockFunnel, shapeFunnel, FUNNEL_SQL };
