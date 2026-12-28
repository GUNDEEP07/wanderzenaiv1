'use strict';
const { log, getDB, requireUser, optionalUser, AuthError, authErrorBody } = require('/opt/nodejs/index');
const { ensureUnlockColumn, isLocked, lockItinerary } = require('/opt/nodejs/trip-access');
const { passSummary } = require('/opt/nodejs/trip-pass');
const Stripe = require('stripe');

const stripe = process.env.STRIPE_SECRET_KEY ? Stripe(process.env.STRIPE_SECRET_KEY) : null;

const CORS = {
  'Access-Control-Allow-Origin': process.env.FRONTEND_URL || 'https://www.wanderzenai.com', // only our site (P2-10)
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Content-Type': 'application/json',
};


const json = (statusCode, body) => ({ statusCode, headers: CORS, body: JSON.stringify(body) });

// ─── GET /itinerary?id= — public by design ───────────────────────────────────
// Share links must work without sign-in. The submission ID is the share secret, so new IDs
// are generated with a CSPRNG (shared layer generateId). A signed-in owner also gets the
// travel date (for "today" and calendar export) — never shown to share-link viewers.
async function getItinerary(event, db) {
  const submissionId = event.queryStringParameters?.id;
  if (!submissionId || submissionId.length > 64) {
    return json(400, { error: 'Missing id parameter' });
  }

  try {
    await ensureUnlockColumn(db);
    const submissionResult = await db.query(
      'SELECT email, destination, days, status, currency, traveler_type, travel_date, created_at, plan, unlocked_at, user_location FROM submissions WHERE id = $1',
      [submissionId]
    );
    if (submissionResult.rows.length === 0) return json(404, { error: 'Not found' });

    const itinResult = await db.query(
      'SELECT itinerary_data FROM itineraries WHERE submission_id = $1 LIMIT 1',
      [submissionId]
    );
    if (itinResult.rows.length === 0) return json(404, { error: 'Itinerary not generated yet' });

    const submission = submissionResult.rows[0];
    const viewer = await optionalUser(event).catch(() => null);
    const isOwner = !!viewer?.email && viewer.email.toLowerCase() === String(submission.email).toLowerCase();
    // Free trips: Day 1 in full, later days as teasers — for everyone, owner included.
    const locked = isLocked(submission);
    const itinerary = locked ? lockItinerary(itinResult.rows[0].itinerary_data) : itinResult.rows[0].itinerary_data;
    return json(200, {
      submissionId,
      destination: submission.destination,
      days: submission.days,
      status: submission.status,
      currency: submission.currency || null,
      travelerType: submission.traveler_type || null,
      createdAt: submission.created_at,
      isOwner,
      hasPdf: isOwner && submission.status === 'email_sent',
      travelDate: isOwner && submission.travel_date ? toIsoDate(submission.travel_date) : null,
      // The city the owner flies from (planner's From box), for the trip page's flights link. Owner only.
      homeCity: isOwner && submission.user_location ? String(submission.user_location).slice(0, 100) : null,
      locked,
      itinerary,
    });
  } catch (err) {
    log.error('Get itinerary failed', { error: err.message });
    return json(500, { error: 'Failed to load itinerary' });
  }
}

/** pg returns DATE as a local-midnight Date; keep the calendar day, not a shifted UTC one. */
function toIsoDate(d) {
  if (typeof d === 'string') return d.slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function generateReferralCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'WZ';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

/**
 * Only allow Stripe to send the user back to our own site. An attacker-supplied return_url
 * would turn the billing portal into a redirect to a phishing page.
 */
function safeReturnUrl(requested) {
  const fallback = `${process.env.FRONTEND_URL || ''}/settings`;
  if (!requested || !process.env.FRONTEND_URL) return fallback;
  try {
    const target = new URL(requested);
    const allowed = new URL(process.env.FRONTEND_URL);
    return target.origin === allowed.origin ? target.toString() : fallback;
  } catch {
    return fallback;
  }
}

async function handleCustomerPortal(event, db, email) {
  if (!stripe) return json(503, { error: 'Billing not configured' });
  try {
    let body = {};
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

    const userRow = await db.query('SELECT stripe_customer_id FROM users WHERE email = $1', [email]);
    const customerId = userRow.rows[0]?.stripe_customer_id;
    if (!customerId) return json(400, { error: 'No active subscription found' });

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: safeReturnUrl(body.returnUrl),
    });
    return json(200, { url: session.url });
  } catch (err) {
    log.error('Customer portal failed', { error: err.message });
    return json(500, { error: 'Could not open billing portal' });
  }
}

const PROFILE_SELECT = `
  SELECT email, name, gender, age, whatsapp, home_city, language,
         onboarding_complete, plan, referral_code, itineraries_remaining,
         (SELECT COUNT(*) FROM users WHERE referred_by = users.referral_code) as referral_count
  FROM users WHERE email = $1`;

async function handleGetProfile(db, user) {
  const { email } = user;
  try {
    let userResult;
    try {
      userResult = await db.query(PROFILE_SELECT, [email]);

      // First dashboard visit after sign-in: create the row.
      if (userResult.rows.length === 0) {
        try {
          await db.query(
            `INSERT INTO users (email, firebase_uid) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING`,
            [email, user.uid]
          );
          userResult = await db.query(PROFILE_SELECT, [email]);
        } catch { /* graceful */ }
      }

      // No name saved yet (Google sign-in, or onboarding skipped): take it from the sign-in.
      // Only fills an empty name — a name changed in Settings is never overwritten.
      if (userResult.rows.length > 0 && !userResult.rows[0].name?.trim() && user.name) {
        try {
          const { rowCount } = await db.query(
            `UPDATE users SET name = $2 WHERE email = $1 AND (name IS NULL OR btrim(name) = '')`,
            [email, user.name]
          );
          if (rowCount) userResult.rows[0].name = user.name;
        } catch { /* best-effort */ }
      }

      if (userResult.rows.length > 0 && !userResult.rows[0].referral_code) {
        const code = generateReferralCode();
        try {
          await db.query('UPDATE users SET referral_code = $1 WHERE email = $2', [code, email]);
          userResult.rows[0].referral_code = code;
        } catch { /* collision — will try next time */ }
      }
    } catch {
      // Fall back to base columns if the profile migration has not run.
      userResult = await db.query(`SELECT email, plan FROM users WHERE email = $1`, [email]);
    }

    await ensureUnlockColumn(db);
    const [tripsResult, rolesResult] = await Promise.all([
      db.query(
        `SELECT s.id, s.destination, s.days, s.status, s.created_at, s.plan, s.unlocked_at, s.travel_date,
                i.id AS itinerary_id
         FROM submissions s
         LEFT JOIN itineraries i ON i.submission_id = s.id
         WHERE s.email = $1
         ORDER BY s.created_at DESC LIMIT 20`,
        [email]
      ),
      db.query(
        `SELECT r.name FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
         JOIN users u ON u.id = ur.user_id
         WHERE u.email = $1`,
        [email]
      ).catch(() => ({ rows: [] })),
    ]);

    const pastTrips = await Promise.all(
      tripsResult.rows.map(async row => ({
        id:           row.id,
        destination:  row.destination,
        days:         row.days,
        status:       row.status,
        createdAt:    row.created_at,
        // The owner's own list: the dashboard chat uses it to find the upcoming trip.
        travelDate:   row.travel_date ? toIsoDate(row.travel_date) : null,
        hasItinerary: !!row.itinerary_id,
        // The PDF link is made per click (GET /itinerary/{id}/pdf); the old pre-signed URL here
        // used the wrong S3 key and never worked.
        hasPdf:       row.status === 'email_sent' && !!row.itinerary_id,
        locked:       isLocked(row),
      }))
    );

    if (userResult.rows.length === 0) return json(200, { exists: false, pastTrips });

    // Trip Pass (pricing D): trips left on live passes and the soonest expiry. Best effort.
    const tripPass = await passSummary(db, email).catch(() => ({ tripsLeft: 0, expiresAt: null }));
    return json(200, {
      exists: true,
      profile: userResult.rows[0],
      pastTrips,
      roles: rolesResult.rows.map(r => r.name),
      tripPass,
    });
  } catch (err) {
    log.error('Profile GET failed', { error: err.message });
    return json(500, { error: 'Failed to load profile' });
  }
}

// ─── PUT /profile input validation ───────────────────────────────────────────
const GENDERS = new Set(['Male', 'Female', 'Other', 'male', 'female', 'other']);

function cleanString(value, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined; // signals invalid
  const trimmed = value.trim();
  if (trimmed.length > max) return undefined;
  return trimmed === '' ? null : trimmed;
}

function validateProfileInput(body) {
  const errors = [];
  const out = {};

  const strings = { name: 120, home_city: 120, language: 50, whatsapp: 30, referred_by: 20 };
  for (const [field, max] of Object.entries(strings)) {
    const v = cleanString(body[field], max);
    if (v === undefined) errors.push(`${field} must be text of at most ${max} characters`);
    else out[field] = v;
  }

  if (body.gender === undefined || body.gender === null || body.gender === '') out.gender = null;
  else if (GENDERS.has(body.gender)) out.gender = body.gender;
  else errors.push('gender is invalid');

  if (body.age === undefined || body.age === null || body.age === '') out.age = null;
  else {
    const age = Number(body.age);
    if (!Number.isInteger(age) || age < 1 || age > 120) errors.push('age must be a whole number between 1 and 120');
    else out.age = age;
  }

  if (body.onboarding_complete === undefined || body.onboarding_complete === null) out.onboarding_complete = null;
  else if (typeof body.onboarding_complete === 'boolean') out.onboarding_complete = body.onboarding_complete;
  else errors.push('onboarding_complete must be true or false');

  return { errors, values: out };
}

async function handlePutProfile(event, db, user) {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { errors, values } = validateProfileInput(body);
  if (errors.length) return json(400, { error: 'Validation failed', errors });

  try {
    // email and firebase_uid come from the verified token — never from the body.
    await db.query(
      `INSERT INTO users (email, name, gender, age, whatsapp, home_city, language, firebase_uid, onboarding_complete, referred_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (email) DO UPDATE SET
         name                = COALESCE(EXCLUDED.name, users.name),
         gender              = COALESCE(EXCLUDED.gender, users.gender),
         age                 = COALESCE(EXCLUDED.age, users.age),
         whatsapp            = COALESCE(EXCLUDED.whatsapp, users.whatsapp),
         home_city           = COALESCE(EXCLUDED.home_city, users.home_city),
         language            = COALESCE(EXCLUDED.language, users.language),
         firebase_uid        = COALESCE(EXCLUDED.firebase_uid, users.firebase_uid),
         onboarding_complete = COALESCE(EXCLUDED.onboarding_complete, users.onboarding_complete),
         referred_by         = COALESCE(users.referred_by, EXCLUDED.referred_by),
         updated_at          = NOW()`,
      [user.email, values.name, values.gender, values.age, values.whatsapp,
       values.home_city, values.language, user.uid, values.onboarding_complete, values.referred_by]
    );
    return json(200, { ok: true });
  } catch (err) {
    log.error('Profile PUT failed', { error: err.message });
    return json(500, { error: 'Failed to save profile' });
  }
}

// ─── /profile/draft — the trip being planned, saved to the account ───────────
// So a plan survives closing the tab or moving from phone to laptop ("Continue your plan"
// on the dashboard). One draft per account; the planner overwrites it as you go.
const DRAFT_MAX_BYTES = 64 * 1024;
const DRAFT_DDL = `
  CREATE TABLE IF NOT EXISTS plan_drafts (
    email      VARCHAR(255) PRIMARY KEY,
    draft      JSONB        NOT NULL,
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
  );`;
let draftsReady = null;
const ensureDrafts = (db) => {
  if (!draftsReady) draftsReady = db.query(DRAFT_DDL).catch((err) => { draftsReady = null; throw err; });
  return draftsReady;
};

/** { form: object, step: 0–5 } or an error message. Only the shape is checked here: the
 *  draft is the user's own data, read back only by them, and /submit validates everything. */
function validateDraft(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid draft' };
  const { form, step } = body;
  if (!form || typeof form !== 'object' || Array.isArray(form)) return { error: 'form must be an object' };
  if (!Number.isInteger(step) || step < 0 || step > 5) return { error: 'step must be 0–5' };
  const serialized = JSON.stringify({ form, step });
  if (Buffer.byteLength(serialized) > DRAFT_MAX_BYTES) return { error: 'Draft is too large' };
  return { value: serialized };
}

async function handleDraft(event, db, user) {
  try {
    await ensureDrafts(db);
    if (event.httpMethod === 'GET') {
      const { rows } = await db.query('SELECT draft, updated_at FROM plan_drafts WHERE email = $1', [user.email]);
      return json(200, { draft: rows[0] ? { ...rows[0].draft, updatedAt: rows[0].updated_at } : null });
    }
    if (event.httpMethod === 'PUT') {
      if ((event.body || '').length > DRAFT_MAX_BYTES * 2) return json(413, { error: 'Draft is too large' });
      let body;
      try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
      const { error, value } = validateDraft(body);
      if (error) return json(400, { error });
      await db.query(
        `INSERT INTO plan_drafts (email, draft, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (email) DO UPDATE SET draft = EXCLUDED.draft, updated_at = NOW()`,
        [user.email, value]
      );
      return json(200, { ok: true });
    }
    if (event.httpMethod === 'DELETE') {
      await db.query('DELETE FROM plan_drafts WHERE email = $1', [user.email]);
      return json(200, { ok: true });
    }
    return json(405, { error: 'Method not allowed' });
  } catch (err) {
    log.error('Plan draft failed', { method: event.httpMethod, error: err.message });
    return json(500, { error: 'Could not save your plan' });
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET,PUT,POST,DELETE,OPTIONS' }, body: '' };
  }

  const db = getDB();
  const path = event.path || event.resource || '';

  // /itinerary is public — shareable links work without auth
  if (path.includes('/itinerary')) return getItinerary(event, db);

  let user;
  try {
    user = await requireUser(event);
  } catch (err) {
    if (err instanceof AuthError) {
      log.warn('Profile auth rejected', { code: err.code, path });
      return json(err.statusCode, authErrorBody(err));
    }
    log.error('Profile auth misconfigured', { error: err.message });
    return json(500, { error: 'Authentication is temporarily unavailable' });
  }

  if (path.endsWith('/profile/draft')) return handleDraft(event, db, user);
  if (path.includes('/customer-portal') && event.httpMethod === 'POST') {
    return handleCustomerPortal(event, db, user.email);
  }
  if (event.httpMethod === 'GET') return handleGetProfile(db, user);
  if (event.httpMethod === 'PUT') return handlePutProfile(event, db, user);

  return json(405, { error: 'Method not allowed' });
};

// Exported for unit tests.
exports._internal = { validateProfileInput, safeReturnUrl, validateDraft, toIsoDate };
