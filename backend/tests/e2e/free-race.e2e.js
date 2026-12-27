'use strict';
// Free-trip race, end to end on local Postgres: two quick submits must not both get
// the monthly free itinerary (form-handler storeSubmission holds a per-user lock).
Object.assign(process.env, { DB_HOST: process.env.E2E_DB_HOST || '127.0.0.1', DB_NAME: process.env.E2E_DB_NAME || 'wz', DB_USER: process.env.E2E_DB_USER || 'postgres', DB_PASSWORD: process.env.E2E_DB_PASSWORD || '', STAGE: 'test', CLAUDE_API_KEY: 'sk-test', AWS_REGION: 'ap-southeast-2', FROM_EMAIL: 'hello@wanderzenai.com', FRONTEND_URL: 'https://www.wanderzenai.com' });
const REPO = require('path').resolve(__dirname, '../../..');
const { getDB } = require('/opt/nodejs/index');
const form = require(`${REPO}/backend/functions/form-handler/index.js`);
const { decideEntitlement, storeSubmission } = form._internal;
const out = []; const check = (n, c, d = '') => out.push(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);

/** The 19 INSERT values, as the handler builds them. */
const params = (id, email, plan) => [id, email, 'Kyoto', 5, 1000, 'AUD', 'Couple', '[]', '', null,
  'balanced', true, 'English', null, null, '09:00', null, plan, '{"version":2,"picks":[],"interests":[]}'];

(async () => {
  const db = getDB(); const n = Date.now();
  const count = async (email) => (await db.query('select count(*)::int c from submissions where email=$1', [email])).rows[0].c;

  // 1. Two submits at once, both decided "free" before either stored
  const email = `race${n}@example.com`;
  await db.query(`insert into users (email, plan) values ($1,'free')`, [email]);
  const [a, b] = await Promise.all([decideEntitlement(db, email), decideEntitlement(db, email)]);
  check('both quick submits are first decided as the free trip', a.reason === 'free_monthly' && b.reason === 'free_monthly', `${a.reason}/${b.reason}`);
  const stored = await Promise.all([
    storeSubmission(db, a, email, params(`wz_r1_${n}`, email, 'free')),
    storeSubmission(db, b, email, params(`wz_r2_${n}`, email, 'free')),
  ]);
  check('only one of them is stored', stored.filter(Boolean).length === 1 && await count(email) === 1, JSON.stringify(stored));
  const next = await decideEntitlement(db, email);
  check('the next submit is told the free trip is used', !next.allowed && next.reason === 'exhausted', next.reason);

  // 2. Ten at once: still exactly one
  const email2 = `race10${n}@example.com`;
  await db.query(`insert into users (email, plan) values ($1,'free')`, [email2]);
  const ents = await Promise.all(Array.from({ length: 10 }, () => decideEntitlement(db, email2)));
  const many = await Promise.all(ents.map((e, i) => storeSubmission(db, e, email2, params(`wz_r10_${i}_${n}`, email2, 'free'))));
  check('ten parallel free submits store exactly one', many.filter(Boolean).length === 1 && await count(email2) === 1, `${many.filter(Boolean).length} stored`);

  // 3. A failed free trip doesn't block the retry
  await db.query(`update submissions set status='failed' where email=$1`, [email]);
  const retry = await decideEntitlement(db, email);
  const ok = await storeSubmission(db, retry, email, params(`wz_r3_${n}`, email, 'free'));
  check('after a failed free trip the retry is stored', retry.reason === 'free_monthly' && ok === true);

  // 4. Paid submits are not limited by the lock
  const paid = `racepaid${n}@example.com`;
  await db.query(`insert into users (email, plan, itineraries_remaining) values ($1,'free',2)`, [paid]);
  const pe = await Promise.all([decideEntitlement(db, paid), decideEntitlement(db, paid)]);
  const ps = await Promise.all(pe.map((e, i) => storeSubmission(db, e, paid, params(`wz_rp${i}_${n}`, paid, 'paid'))));
  check('two paid submits with 2 credits are both stored', pe.every(e => e.reason === 'credit') && ps.every(Boolean) && await count(paid) === 2, pe.map(e => e.reason).join('/'));

  console.log(out.join('\n')); console.log(`\n${out.filter(x => x.startsWith('PASS')).length}/${out.length} passed`);
  await db.end(); process.exit(out.some(x => x.startsWith('FAIL')) ? 1 : 0);
})().catch(e => { console.error('ERR', e); process.exit(1); });
