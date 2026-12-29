'use strict';
// Free Day 1 → unlock funnel (Dec 30 2026): the admin page's weekly counts, from real Postgres.
// Delivered trips only, by the week they were planned; test accounts never count.
Object.assign(process.env, { DB_HOST: process.env.E2E_DB_HOST || '127.0.0.1', DB_NAME: process.env.E2E_DB_NAME || 'wz', DB_USER: process.env.E2E_DB_USER || 'postgres', DB_PASSWORD: process.env.E2E_DB_PASSWORD || '', STAGE: 'test', AWS_REGION: 'ap-southeast-2' });
const { getDB } = require('/opt/nodejs/index');
const { unlockFunnel } = require('/opt/nodejs/unlock-funnel');
const out = []; const check = (n, c, d = '') => out.push(`${c ? 'PASS' : 'FAIL'}  ${n}${d && !c ? '  — ' + d : ''}`);

(async () => {
  const db = getDB();
  const n = Date.now();
  await db.query("DELETE FROM submissions WHERE id LIKE 'wz_fun%'");
  const before = await unlockFunnel(db, { weeks: 2 });
  const add = (i, email, plan, status, unlocked, ago = '0 days') => db.query(
    `INSERT INTO submissions (id,email,destination,days,budget,currency,traveler_type,travel_style,plan,status,unlocked_at,created_at)
     VALUES ($1,$2,'Japan',5,3000,'AUD','Couple','["Nature"]',$3,$4,${unlocked ? 'NOW()' : 'NULL'}, NOW() - $5::interval)`,
    [`wz_fun${String(n).slice(-5)}${i}_${'F'.repeat(14)}`, email, plan, status, ago]);
  await add(1, `a${n}@example.com`, 'free', 'email_sent', true);
  await add(2, `b${n}@example.com`, 'free', 'email_sent', false);
  await add(3, `c${n}@example.com`, 'free', 'email_sent', false);
  await add(4, `d${n}@example.com`, 'paid', 'email_sent', false);
  await add(5, `e${n}@example.com`, 'free', 'failed', false); // not delivered → not counted
  await add(6, `f${n}@example.com`, 'free', 'email_sent', false, '400 days'); // outside the window
  await db.query('INSERT INTO test_accounts (email) VALUES ($1) ON CONFLICT DO NOTHING', [`T${n}@example.com`]);
  await add(7, `t${n}@example.com`, 'free', 'email_sent', true); // test account (any case) → not counted

  const r = await unlockFunnel(db, { weeks: 2 });
  const d = (k) => r.total[k] - before.total[k];
  check('counts delivered free trips in the window, not test accounts', d('freeTrips') === 3, JSON.stringify(r.total));
  check('unlocked = free trips later unlocked', d('unlocked') === 1, JSON.stringify(r.total));
  check('paid trips counted apart', d('paidTrips') === 1, JSON.stringify(r.total));
  check('weeks newest first with a whole-percent rate', r.weeks.length >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(r.weeks[0].week) && Number.isInteger(r.weeks[0].unlockRate), JSON.stringify(r.weeks[0]));
  check('weeks clamped to 1–52', (await unlockFunnel(db, { weeks: 999 })).weeksBack === 52 && (await unlockFunnel(db, { weeks: 'x' })).weeksBack === 12);

  await db.query("DELETE FROM submissions WHERE id LIKE 'wz_fun%'");
  await db.query('DELETE FROM test_accounts WHERE email = $1', [`T${n}@example.com`]);
  console.log(out.join('\n'));
  await db.end?.();
  process.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
