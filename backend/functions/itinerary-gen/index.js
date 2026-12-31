'use strict';

const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
const { getDB, generateId, getCurrencySymbol, log, fetchFoursquareTips } = require('/opt/nodejs/index');
const { searchVenues } = require('/opt/nodejs/venue-enrichment/foursquare');
const { MODELS, createMessage, firstText, withEffort, maxTokensFor } = require('/opt/nodejs/claude');
const { findDuplicateVenues, planRepairs, repairRules } = require('./validate');
const { checkItineraryPlaces } = require('./google-check');
const { GenerationFailed, handleGenerationFailure } = require('./failure');
const { progressRecorder, daySummary } = require('/opt/nodejs/progress');
const dayAdjust = require('/opt/nodejs/day-adjust');
const { sendEmail } = require('./mailer');
const { countMetric } = require('/opt/nodejs/metrics');
// Stop this long before the Lambda timeout so a failure is handled (refund + email)
// instead of the function being killed mid-way with the submission stuck in 'processing'.
const DEADLINE_MARGIN_MS = 60000;
const {
  planPicks, formatPicksForDays, formatPicksOverview, findMissingPicks,
} = require('/opt/nodejs/selected-venues');
const {
  formatRouteOverview, formatRouteForDays, formatPrefsForItinerary, basesForDays, dayPlan: dayPlanOf,
} = require('/opt/nodejs/route-plan');

const googleRoutes = require('/opt/nodejs/google-routes');
const googlePlacesApi = require('/opt/nodejs/google-places');
const airports = require('/opt/nodejs/airports');
const diet = require('/opt/nodejs/diet');

/**
 * Real travel times between the route's bases (Google Routes, drive + transit) as prompt lines.
 * Prompt only — never saved with the trip (Google terms). Best-effort: '' on any trouble.
 */
async function googleTravelText(route, submissionId) {
  if (!route?.bases?.length || route.bases.length < 2 || !googleRoutes.enabled()) return '';
  try {
    const legs = await Promise.all(googleRoutes.legsOf(route.bases).map(([a, b]) => googleRoutes.legTimes(a, b)));
    log.info('Google travel times', { submissionId, legs: legs.map((l) => `${l.driveMin ?? '-'}/${l.transitMin ?? '-'}`) });
    return googleRoutes.formatLegsForPrompt(route.bases, legs);
  } catch (err) {
    log.warn('Google travel times failed', { submissionId, error: err.message });
    return '';
  }
}

/**
 * Names / transfer times for the route's airports that the route doesn't carry (the traveller took
 * Google's airport, so only its placeId is stored). Looked up live for the prompt only — never saved
 * (Google terms). Best-effort: {} on any trouble, and the prompt falls back to what the route has.
 * @returns {Promise<{ arrive?: { name, hours }, depart?: { name, hours } }>}
 */
async function airportLive(route, submissionId) {
  if (!route?.bases?.length || !googlePlacesApi.enabled()) return {};
  const { arrive, depart, first, last } = airports.routeAirports(route);
  const one = async (a, stop) => {
    if (!a?.placeId || (a.name && a.hours)) return null;
    const p = await googlePlacesApi.basics(a.placeId);
    if (!p) return null;
    let hours = a.hours;
    if (!hours && p.location) {
      const t = await googleRoutes.legTimes({ name: p.name, lat: p.location.lat, lng: p.location.lng }, stop).catch(() => null);
      hours = airports.airportHours({ driveMin: t?.driveMin, transitMin: t?.transitMin });
    }
    return { name: a.name || p.name, hours: hours ?? null };
  };
  try {
    const [a, d] = await Promise.all([one(arrive, first), one(depart, last)]);
    log.info('Airports for the prompt', { submissionId, arrive: !!(a || arrive), depart: !!(d || depart), live: [!!a, !!d] });
    return { ...(a ? { arrive: a } : {}), ...(d ? { depart: d } : {}) };
  } catch (err) {
    log.warn('Airport lookup failed', { submissionId, error: err.message });
    return {};
  }
}

/** "Takayama, Gifu, Japan" — what Foursquare's `near` geocodes best. */
const placeOf = (b) => [b.name, b.region, b.country].filter(Boolean).join(', ');

const lambda = new LambdaClient({ region: process.env.AWS_REGION || 'ap-southeast-2' });


const FOURSQUARE_KEY = process.env.FOURSQUARE_API_KEY;
const FS_CATEGORIES = '13032,12061,16032,16020,12096,16009,13065';

// fetchFoursquareTips imported from shared layer

// ─── SYSTEM PROMPT ───────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are WanderZen — a slow travel expert with 20+ years off the beaten path.

Philosophy:
- AVOID tourist traps, top-10 lists, overcrowded attractions
- SEEK village markets, hidden cafes, local guesthouses, nature trails
- PREFER homestays, boutique guesthouses, Airbnbs in residential neighbourhoods
- One free hidden gem per day, always
- Best times to visit each spot (early morning, late afternoon, etc.)

CRITICAL OUTPUT RULES:
- Respond with ONLY a raw JSON object
- No markdown, no backticks, no code fences, no explanation
- Start with { and end with }
- Never truncate — complete every field fully`;

// ─── SLIM DAY SCHEMA (minimises tokens per call) ─────────────────────────────
const DAY_SCHEMA = `{
  "dayNumber": number,
  "theme": "string",
  "morningActivity": {"time":"string","activity":"string","location":"string","localName":"string or null","venueName":"string or null","why":"string","cost":number,"isFree":boolean,"insiderTip":"string"},
  "afternoonActivity": {"time":"string","activity":"string","location":"string","localName":"string or null","venueName":"string or null","why":"string","cost":number,"isFree":boolean,"insiderTip":"string"},
  "eveningActivity": {"time":"string","activity":"string","location":"string","localName":"string or null","venueName":"string or null","why":"string","cost":number,"isFree":boolean,"insiderTip":"string"},
  "hiddenGem": "string",
  "dailyCost": number,
  "localEats": {"name":"string","dish":"string","cost":number,"venueName":"string or null","vibe":"string"}
}`;
// localName: the place's name in the local language and script (e.g. "Rừng Dừa Bảy Mẫu"), so a
// traveller can show it to a driver; null when it is the same as "location".

// ─── META SCHEMA (cover + tips, one call) ────────────────────────────────────
const META_SCHEMA = `{
  "title": "string",
  "summary": "string",
  "accommodation": {"recommendation":"string","why":"string","searchTerms":["string"]},
  "practicalTips": ["string"],
  "totalEstimatedCost": number,
  "avoidList": ["string"]
}`;

// With a confirmed route: one stay suggestion per base, in route order.
const META_SCHEMA_WITH_STAYS = META_SCHEMA.replace(
  '"practicalTips"',
  '"stays": [{"base":"string (base name exactly as in the route)","type":"string (homestay, guesthouse, farm stay…)","priceTier":"budget|mid|upscale","why":"string","searchTerms":["string"]}],\n  "practicalTips"'
);

// ─── PARSE JSON ROBUSTLY ─────────────────────────────────────────────────────
const parseJSON = (raw) => {
  // Strip fences
  let cleaned = raw
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .replace(/^[\s\S]*?(\{)/, '$1') // strip anything before first {
    .trim();

  // Extract outermost JSON object
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON object found');
  cleaned = cleaned.slice(start, end + 1);

  // Fix trailing commas
  cleaned = cleaned
    .replace(/,(\s*[}\]])/g, '$1')
    .replace(/([^\\])"(\s*):(\s*)"([^"]*$)/gm, '$1"$2":"$4"'); // fix unclosed strings at end

  return JSON.parse(cleaned);
};

// ─── CALL CLAUDE WITH RETRY ──────────────────────────────────────────────────
// The itinerary is written by MODELS.strong (Opus by default). ITINERARY_EFFORT tunes
// how much it thinks: higher = better plans, slower and more output tokens.
const ITINERARY_EFFORT = process.env.CLAUDE_ITINERARY_EFFORT || 'medium';
// Day batches run in parallel, this many at a time (Opus is slower than Haiku; a
// 30-day trip run one batch at a time would not finish inside the Lambda timeout).
const BATCH_CONCURRENCY = 4;

/**
 * @param {number} textTokens visible output needed; max_tokens adds thinking headroom
 * @param {object} [opts] { effort, attempt }
 */
const callClaude = async (systemPrompt, userPrompt, textTokens, submissionId, { effort = ITINERARY_EFFORT, attempt = 1 } = {}) => {
  const model = MODELS.strong;
  const maxTokens = maxTokensFor(model, textTokens);
  log.info('Claude API call', { submissionId, model, effort, maxTokens, attempt });

  // Timeout + retry on 429/5xx/529/network errors (shared claude.js).
  const data = await createMessage(withEffort({
    model,
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
  }, effort), {
    timeoutMs: 240000,
    onRetry: (info) => log.warn('Claude call retrying', { submissionId, ...info }),
  });
  const raw = firstText(data);

  log.info('Claude response', {
    submissionId,
    attempt,
    inputTokens: data.usage?.input_tokens,
    outputTokens: data.usage?.output_tokens,
    stopReason: data.stop_reason,
  });

  // Cut off (thinking + text hit max_tokens): retry once with double the room.
  if (data.stop_reason === 'max_tokens' && attempt === 1) {
    log.warn('Response truncated, retrying with higher token limit', { submissionId, maxTokens });
    return callClaude(systemPrompt, userPrompt, textTokens * 2, submissionId, { effort, attempt: 2 });
  }

  return { raw, usage: data.usage };
};

/** Run async tasks with at most `limit` in flight; results keep input order. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The traveller picked food rules (diet.js) — the overview then also writes the Food tips card. */
const hasFoodRules = (picksPlan) => diet.sanitizeDiet(picksPlan?.prefs?.diet).length > 0;

// ─── GENERATE META (title, summary, accommodation, tips) ────────────────────
// Step 3 picks arrive as submission.picksPlan (see shared selected-venues.js).
const generateMeta = async (submission, currencySymbol, submissionId, fsTips = null) => {
  const { destination, days, budget, currency, travelerType, travelStyle, travelPace, interests, startTime, userMustDos, userAge, userLocation, language, picksPlan } = submission;
  const styleList = Array.isArray(travelStyle) ? travelStyle.join(', ') : travelStyle;
  const venuesContext = formatPicksOverview(picksPlan || { picks: [], interests: [] });

  const prompt = `Create the overview section for a ${days}-day slow travel itinerary for ${destination}.

Traveller: ${travelerType}, budget ${currencySymbol}${budget} ${currency}, style: ${styleList || 'balanced'}, pace: ${travelPace}
${interests ? `Interests: ${interests}` : ''}
${startTime && startTime !== '09:00' ? `Day starts: ${startTime} — do not schedule anything before this time` : ''}
${userMustDos ? `Must include: ${userMustDos}` : ''}
${userAge ? `Age: ${userAge}` : ''}
${userLocation ? `From: ${userLocation}` : ''}
Language: Write ENTIRELY in ${language || 'English'}.
${fsTips ? `

Real verified venues in ${destination} — reference these specifically by name and include their map links:
${fsTips}

For each venue mentioned: include the venue name exactly as given (put it in "location"). Do NOT write URLs or markdown links anywhere in the text; the app adds map links itself.` : ''}${venuesContext}${formatRouteOverview(picksPlan?.route)}${picksPlan?.googleLegsText || ''}${formatPrefsForItinerary(picksPlan?.prefs)}

Return ONLY this JSON (no extra text):
${picksPlan?.route ? META_SCHEMA_WITH_STAYS : META_SCHEMA}${hasFoodRules(picksPlan) ? `
Also include this field in the same JSON object (the traveller's food rules above, for ${destination}):
${diet.FOOD_TIPS_SCHEMA}` : ''}`;

  const { raw, usage } = await callClaude(SYSTEM_PROMPT, prompt, hasFoodRules(picksPlan) ? 1900 : 1500, submissionId);

  try {
    return { data: parseJSON(raw), usage };
  } catch (e) {
    log.error('Meta parse failed', { submissionId, raw: raw.substring(0, 300) });
    // Return minimal fallback meta rather than failing entire generation
    return {
      data: {
        title: `${destination}: A Slow Travel Guide`,
        summary: `A carefully curated ${days}-day slow travel experience in ${destination}, designed to take you off the tourist trail and into the real local life.`,
        accommodation: { recommendation: `Guesthouse or homestay outside the city centre`, why: 'Quieter, cheaper, more authentic than tourist areas', searchTerms: [`${destination} guesthouse`, `${destination} homestay`, `${destination} local neighbourhood`] },
        practicalTips: ['Rise early to see places before the crowds', 'Eat where locals eat — follow the lunch queues', 'Walk instead of taking taxis when under 2km', 'Ask your host for their personal recommendations'],
        totalEstimatedCost: budget,
        avoidList: ['Tourist-trap restaurants near main attractions', 'Overpriced guided tours — self-guide instead', 'Chain hotels in the city centre'],
      },
      usage,
    };
  }
};

// ─── GENERATE A BATCH OF DAYS ────────────────────────────────────────────────
// extraRules: appended verbatim — used by the Q3 validation pass when rewriting a day.
const generateDaysBatch = async (submission, dayNumbers, currencySymbol, submissionId, fsTips = null, extraRules = '') => {
  const { destination, budget, currency, travelerType, travelStyle, travelPace, interests, startTime, userMustDos, userAge, userLocation, language, days: totalDays, picksPlan } = submission;
  const styleList = Array.isArray(travelStyle) ? travelStyle.join(', ') : travelStyle;
  const dailyBudget = Math.round(budget / totalDays);
  const venuesContext = formatPicksForDays(picksPlan || { picks: [], interests: [] }, dayNumbers);

  const prompt = `Create days ${dayNumbers.join(', ')} of ${totalDays} for a slow travel itinerary in ${destination}.

Traveller: ${travelerType}, daily budget ~${currencySymbol}${dailyBudget} ${currency}, style: ${styleList || 'balanced'}, pace: ${travelPace}
${interests ? `Interests: ${interests}` : ''}
${startTime && startTime !== '09:00' ? `Day starts: ${startTime} — do not schedule anything before this time` : ''}
${userMustDos ? `Must include: ${userMustDos}` : ''}
${userAge ? `Age: ${userAge}` : ''}
${userLocation ? `From: ${userLocation}` : ''}
Language: Write ENTIRELY in ${language || 'English'}.

Rules:
- Avoid tourist traps — find what locals actually do
- One completely free hidden gem per day
- Specific place names, not generic descriptions
- Costs in ${currency} (${currencySymbol})
- localName: the place's name in the local language and script when it differs from "location" (so it can be shown to a driver); otherwise null
- No URLs or markdown links in any field
${fsTips ? `\n\nReal verified venues — when you reference any of these venues, set venueName to the EXACT name from this list:\n${fsTips}\n\nFor EVERY activity that references a verified venue above, set venueName to the exact venue name (e.g. "venueName":"Kiyomizu-dera Temple (清水寺)"). If the activity doesn't reference one of these venues, set venueName to null.` : ''}${formatRouteForDays(picksPlan?.route, dayNumbers)}${airports.airportPromptText(picksPlan?.route || { bases: [{ name: destination }] }, dayNumbers, totalDays, picksPlan?.airportLive || {}, picksPlan?.flights || null)}${picksPlan?.googleLegsText || ''}${formatPrefsForItinerary(picksPlan?.prefs)}${venuesContext}${extraRules}

Return ONLY a JSON object with a "days" array containing ${dayNumbers.length} day object(s):
{
  "days": [
    ${DAY_SCHEMA}
  ]
}`;

  // ~1800 visible tokens per day; callClaude adds thinking headroom on 5.x models.
  const textTokens = 1800 * dayNumbers.length + 400;
  const { raw, usage } = await callClaude(SYSTEM_PROMPT, prompt, textTokens, submissionId);

  try {
    const parsed = parseJSON(raw);
    if (!parsed.days || !Array.isArray(parsed.days)) {
      throw new Error('No days array in response');
    }
    return { days: parsed.days, usage };
  } catch (e) {
    log.error('Days batch parse failed', { submissionId, dayNumbers, raw: raw.substring(0, 400) });

    // Retry up to twice, thinking harder, with more room and a reminder about the format.
    // No generic filler days are ever shipped: if these fail too, the whole itinerary
    // fails (refund + email — see failure.js).
    const strictPrompt = `${prompt}\n\nIMPORTANT: your previous answer could not be parsed. Reply with the JSON object only — start with { and end with }.`;
    for (let attempt = 2; attempt <= 3; attempt++) {
      log.info('Retrying batch after parse failure', { submissionId, dayNumbers, attempt });
      try {
        const { raw: retryRaw, usage: retryUsage } = await callClaude(
          SYSTEM_PROMPT, strictPrompt, textTokens + 1000 * attempt, submissionId, { effort: 'high', attempt }
        );
        const retryParsed = parseJSON(retryRaw);
        if (Array.isArray(retryParsed.days) && retryParsed.days.length) {
          return { days: retryParsed.days, usage: retryUsage };
        }
      } catch (retryErr) {
        log.error('Batch retry failed', { submissionId, dayNumbers, attempt, error: retryErr.message });
      }
    }
    throw new GenerationFailed(`Days ${dayNumbers.join(', ')} could not be generated`, { reason: 'batch_unparseable' });
  }
};

// ─── VENUE LOOKUP & ATTACHMENT ───────────────────────────────────────────────
// Match venue names from Claude to actual Foursquare venue objects
const attachVenuesToItinerary = (itinerary, allVenues) => {
  if (!allVenues?.length) return itinerary;

  // Build a map for fast lookup: exact name → venue object
  const venueMap = new Map();
  allVenues.forEach(v => {
    if (v.name) venueMap.set(v.name, v);
  });

  // Attach venue objects to activities
  (itinerary.days || []).forEach(day => {
    ['morningActivity', 'afternoonActivity', 'eveningActivity'].forEach(period => {
      const act = day[period];
      if (act && act.venueName && venueMap.has(act.venueName)) {
        act.venue = venueMap.get(act.venueName);
      }
    });
    if (day.localEats && day.localEats.venueName && venueMap.has(day.localEats.venueName)) {
      day.localEats.venue = venueMap.get(day.localEats.venueName);
    }
  });

  return itinerary;
};

// ─── MAIN HANDLER ────────────────────────────────────────────────────────────
// Safe day label — travelDate is optional, empty string or null both handled
function buildDayLabel(travelDate, dayIndex) {
  if (!travelDate || travelDate.trim() === '') return `Day ${dayIndex + 1}`;
  const d = new Date(travelDate);
  if (isNaN(d.getTime())) return `Day ${dayIndex + 1}`;
  d.setDate(d.getDate() + dayIndex);
  return d.toLocaleDateString('en-AU', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
  });
}

/**
 * Google check (Nov 22 2026): every named place is looked up; closed, invented or under-the-bar
 * places are swapped for good ones nearby. Best-effort — never fails a generation.
 */
async function googleCheck(itinerary, { route, destination, submissionId, foodRules = [] }) {
  const bases = route?.bases || [];
  const baseOf = (day) => bases.find((b) => b.name === day.base) || null;
  try {
    const t0 = Date.now();
    const summary = await checkItineraryPlaces(itinerary, {
      townOf: (day) => (baseOf(day) ? placeOf(baseOf(day)) : destination),
      biasOf: (day) => {
        const b = baseOf(day);
        return b && Number.isFinite(b.lat) && Number.isFinite(b.lng) ? { lat: b.lat, lng: b.lng } : null;
      },
      foodRules,
      log,
    });
    if (summary) {
      log.info('Google place check', { submissionId, ms: Date.now() - t0, checked: summary.checked, ok: summary.ok, swapped: summary.swapped, unverified: summary.unverified });
      return summary;
    }
  } catch (err) {
    log.warn('Google place check skipped', { submissionId, error: err.message });
  }
  return null;
}

/** The generator's view of a submissions row (also used by day adjustments). */
function submissionFromRow(row) {
  const submission = {
    destination: row.destination,
    days: row.days,
    budget: row.budget,
    currency: row.currency,
    travelerType: row.traveler_type,
    travelStyle: row.travel_style,
    interests: row.interests,
    travelDate: row.travel_date || null,
    startTime: row.start_time || '09:00',
    userMustDos: row.user_must_dos || null,
    travelPace: row.travel_pace,
    wantsHotelRecs: row.wants_hotel_recs,
    language: row.language || 'English',
    userAge: row.user_age || null,
    userLocation: row.user_location || '',
    email: row.email,
    selectedVenues: row.selected_venues || {},
  };
  // Step 3 picks with a day each (pinned by the user, or spread across the trip).
  submission.picksPlan = planPicks(submission.selectedVenues, submission.days);
  return submission;
}

/**
 * "Adjust this day" (form-handler adjust-day.js claims the slot; this does the rewrite).
 * Rewrites one day with the traveller's note, keeps its base/travel day, avoids places used
 * on other days, saves it, then rebuilds the PDF and emails the updated guide.
 * Any failure marks the adjustment failed (it doesn't count) and leaves the trip untouched.
 */
async function adjustOneDay({ adjustmentId, submissionId }, db) {
  const adj = await dayAdjust.loadPending(db, adjustmentId);
  if (!adj || adj.submission_id !== submissionId) {
    log.warn('Adjust: nothing pending — skipping', { submissionId, adjustmentId });
    return;
  }
  const dayNumber = adj.day_number;
  log.info('Day adjustment started', { submissionId, adjustmentId, dayNumber });
  try {
    const [subRes, itinRes] = await Promise.all([
      db.query('SELECT * FROM submissions WHERE id = $1', [submissionId]),
      db.query('SELECT id, itinerary_data FROM itineraries WHERE submission_id = $1 ORDER BY created_at DESC LIMIT 1', [submissionId]),
    ]);
    const row = subRes.rows[0];
    const itinRow = itinRes.rows[0];
    if (!row || !itinRow) throw new Error('Trip not found');

    const submission = submissionFromRow(row);
    const itinerary = itinRow.itinerary_data;
    const idx = (itinerary.days || []).findIndex(d => d.dayNumber === dayNumber);
    if (idx < 0) throw new Error(`Day ${dayNumber} not in itinerary`);

    const route = submission.picksPlan.route;
    if (dayNumber === 1 || dayNumber === submission.days) submission.picksPlan.airportLive = await airportLive(route, submissionId);
    const planned = route ? dayPlanOf(route).find(x => x.day === dayNumber) : null;
    const place = planned ? placeOf(planned.base) : submission.destination;
    const tips = await fetchFoursquareTips(place);
    const rules = dayAdjust.adjustmentRules({
      note: adj.note,
      currentDay: itinerary.days[idx],
      otherVenues: dayAdjust.venuesOutside(itinerary.days, dayNumber),
    });

    const { days: fresh, usage } = await generateDaysBatch(
      submission, [dayNumber], getCurrencySymbol(submission.currency), submissionId, tips, rules
    );
    const day = fresh?.[0];
    if (!day || !day.morningActivity) throw new Error('No usable day came back');
    day.dayNumber = dayNumber;
    if (planned) { day.base = planned.base.name; day.travelDay = planned.travelDay; }
    // Only when — the note stays in day_adjustments (owner only); share links show the trip.
    day.adjusted = { at: new Date().toISOString() };
    await googleCheck({ days: [day] }, { route, destination: submission.destination, submissionId, foodRules: submission.picksPlan?.prefs?.diet || [] });
    attachVenuesToItinerary({ days: [day] }, await searchVenues(place, { limit: 20 }));

    itinerary.days[idx] = day;
    itinerary.adjustments = (itinerary.adjustments || 0) + 1;
    await db.query(
      `UPDATE itineraries
       SET itinerary_data = $1,
           claude_input_tokens = COALESCE(claude_input_tokens, 0) + $2,
           claude_output_tokens = COALESCE(claude_output_tokens, 0) + $3
       WHERE id = $4`,
      [JSON.stringify(itinerary), usage?.input_tokens || 0, usage?.output_tokens || 0, itinRow.id]
    );
    await dayAdjust.finishAdjustment(db, adjustmentId, 'done');
    log.info('Day adjustment saved', { submissionId, adjustmentId, dayNumber, outputTokens: usage?.output_tokens });

    // New PDF + "updated itinerary" email. The page already shows the new day; a failure
    // here never touches the trip's status (pdf-builder/email-sender check `update`).
    await lambda.send(new InvokeCommand({
      FunctionName: `wanderzenai-pdf-builder-${process.env.STAGE}`,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify({
        itineraryId: itinRow.id, submissionId, email: submission.email,
        isPaid: row.plan === 'paid', submission, update: { dayNumber },
      })),
    }));
  } catch (err) {
    log.error('Day adjustment failed', { submissionId, adjustmentId, dayNumber, error: err.message });
    countMetric('DayAdjustFailed', { submissionId, adjustmentId, dayNumber });
    await dayAdjust.finishAdjustment(db, adjustmentId, 'failed', err.message).catch(() => {});
  }
}

exports.handler = async (event, context) => {
  if (event?.mode === 'adjustDay') return adjustOneDay(event, getDB());
  const { submissionId, creditSource = null } = event;
  log.info('Itinerary generation started', { submissionId });
  const db = getDB();

  // Generation races an internal deadline; on failure or deadline the submission is
  // failed, refunded and the user emailed (failure.js). ctl.aborted stops a generation
  // that is still running in the background from storing anything afterwards.
  const ctl = { aborted: false };
  const remaining = typeof context?.getRemainingTimeInMillis === 'function' ? context.getRemainingTimeInMillis() : null;
  let timer;
  const deadline = remaining
    ? new Promise((_, reject) => {
      timer = setTimeout(() => reject(new GenerationFailed('Generation took too long', { reason: 'deadline' })),
        Math.max(remaining - DEADLINE_MARGIN_MS, 1000));
    })
    : null;

  try {
    const work = generate(event, db, ctl);
    await (deadline ? Promise.race([work, deadline]) : work);
  } catch (err) {
    ctl.aborted = true;
    log.error('Itinerary generation failed', { submissionId, reason: err.reason || 'error', error: err.message });
    countMetric('TripFailed', { submissionId, reason: err.reason || 'error' });
    try {
      const outcome = await handleGenerationFailure({
        db, sendEmail, submissionId, creditSource, errorMessage: err.message,
        frontendUrl: process.env.FRONTEND_URL, log,
      });
      log.info('Generation failure handled', { submissionId, ...outcome });
    } catch (handlingErr) {
      log.error('Handling the generation failure failed', { submissionId, error: handlingErr.message });
    }
  } finally {
    clearTimeout(timer);
  }
};

async function generate(event, db, ctl) {
  const { submissionId, isPaid } = event;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  {
    // ── Fetch submission ──────────────────────────────────────────────────
    const result = await db.query(`SELECT * FROM submissions WHERE id = $1`, [submissionId]);
    if (!result.rows.length) { log.error('Submission not found', { submissionId }); return; }

    const row = result.rows[0];
    // A repeated invocation (Lambda async retry) must not redo or undo finished work.
    if (['failed', 'itinerary_ready', 'pdf_ready', 'email_sent'].includes(row.status)) {
      log.warn('Submission already finished — skipping', { submissionId, status: row.status });
      return;
    }
    const submission = submissionFromRow(row);
    log.info('Step 3 picks planned', {
      submissionId,
      picks: submission.picksPlan.picks.length,
      pinned: submission.picksPlan.picks.filter(p => p.pinned).length,
      interests: submission.picksPlan.interests.length,
      routeBases: submission.picksPlan.route ? submission.picksPlan.route.bases.map(b => `${b.name}:${b.days}`) : null,
    });
    const route = submission.picksPlan.route;
    // In memory only: picksPlan is never written back, so Google's times aren't stored.
    submission.picksPlan.googleLegsText = await googleTravelText(route, submissionId);
    submission.picksPlan.airportLive = await airportLive(route, submissionId);

    const currencySymbol = getCurrencySymbol(submission.currency);

    await db.query(`UPDATE submissions SET status = 'processing', updated_at = NOW() WHERE id = $1`, [submissionId]);

    // Live progress for the confirmation page (best-effort; never fails the generation).
    const progress = progressRecorder(db, submissionId, log);
    const routePlan = route ? dayPlanOf(route) : null;
    const summaries = (days) => days.map(d => daySummary(d, routePlan));
    await progress.start({ totalDays: submission.days, route });

    // ── Fetch Foursquare tips once upfront ───────────────────────────────
    // With a route: real venues per base, and each batch only sees its own bases' venues.
    log.info('Fetching Foursquare tips', { submissionId, destination: submission.destination, bases: route?.bases.length || 0 });
    const tipsByBase = new Map();
    let fsTips = null;
    if (route) {
      const perBase = await Promise.all(route.bases.map(b => fetchFoursquareTips(placeOf(b))));
      route.bases.forEach((b, i) => { if (perBase[i]) tipsByBase.set(b.name, perBase[i]); });
      fsTips = [...tipsByBase.values()].join('\n') || null;
    } else {
      fsTips = await fetchFoursquareTips(submission.destination);
    }
    const tipsFor = (dayNumbers) => (route
      ? basesForDays(route, dayNumbers).map(b => tipsByBase.get(b.name)).filter(Boolean).join('\n') || null
      : fsTips);
    if (fsTips) {
      log.info('Foursquare tips fetched', { submissionId, tipCount: fsTips.split('\n').length });
    } else {
      log.info('Foursquare tips unavailable', { submissionId });
    }

    // ── Overview + days in batches of 3, in parallel ─────────────────────
    // The overview and each batch are independent calls, so they run concurrently
    // (BATCH_CONCURRENCY batches at a time) — needed for Opus to finish long trips in time.
    const totalDays = submission.days;
    const batchSize = 3;
    const batches = [];
    for (let i = 1; i <= totalDays; i += batchSize) {
      const batchNums = [];
      for (let j = i; j < i + batchSize && j <= totalDays; j++) batchNums.push(j);
      batches.push(batchNums);
    }

    log.info('Generating overview and day batches', { submissionId, destination: submission.destination, batches: batches.length });
    await progress.stage('writing');
    const [metaResult, batchResults] = await Promise.all([
      generateMeta(submission, currencySymbol, submissionId, fsTips),
      mapLimit(batches, BATCH_CONCURRENCY, async (batchNums) => {
        log.info('Generating batch', { submissionId, days: batchNums });
        const res = await generateDaysBatch(submission, batchNums, currencySymbol, submissionId, tipsFor(batchNums));
        // Each finished batch shows up on the confirmation page straight away.
        res.days.forEach((day, idx) => { day.dayNumber = batchNums[idx] || batchNums[0] + idx; });
        await progress.addDays(summaries(res.days));
        return res;
      }),
    ]);

    const { data: meta, usage: metaUsage } = metaResult;
    totalInputTokens += metaUsage?.input_tokens || 0;
    totalOutputTokens += metaUsage?.output_tokens || 0;

    const allDays = [];
    batchResults.forEach(({ days: batchDays, usage: batchUsage }, b) => {
      const batchNums = batches[b];
      // Ensure day numbers are correct
      batchDays.forEach((day, idx) => { day.dayNumber = batchNums[idx] || batchNums[0] + idx; });
      allDays.push(...batchDays);
      totalInputTokens += batchUsage?.input_tokens || 0;
      totalOutputTokens += batchUsage?.output_tokens || 0;
    });

    // ── Merge everything ──────────────────────────────────────────────────
    let itinerary = {
      ...meta,
      days: allDays.sort((a, b) => a.dayNumber - b.dayNumber),
      totalEstimatedCost: meta.totalEstimatedCost || submission.budget,
    };
    // Food rules (Dec 31 2026): the trip page's Food tips card and the companion read these.
    delete itinerary.foodTips;
    if (hasFoodRules(submission.picksPlan)) {
      itinerary.diet = diet.sanitizeDiet(submission.picksPlan.prefs.diet);
      const tips = diet.sanitizeFoodTips(meta.foodTips);
      if (tips) itinerary.foodTips = tips;
    }
    // Route first: keep the confirmed route on the itinerary (PDF "Your route" section) and
    // tag each day with its base.
    if (route) {
      itinerary.route = route;
      const plan = dayPlanOf(route);
      for (const d of itinerary.days) {
        const p = plan.find(x => x.day === d.dayNumber);
        if (p) { d.base = p.base.name; d.travelDay = p.travelDay; }
      }
    }

    // ── Q3 validation pass: duplicates + Step 3 picks, repaired once ──────
    const coverageOf = (days) => (submission.picksPlan.picks.length
      ? findMissingPicks(days, submission.picksPlan)
      : { missing: [], wrongDay: [] });
    const summarise = (days, cov) => ({
      duplicates: findDuplicateVenues(days).map(d => ({ name: d.name, days: [d.firstDay, ...d.repeatDays] })),
      missingPicks: cov.missing.map(p => ({ name: p.name, day: p.day })),
      wrongDayPicks: cov.wrongDay.map(p => ({ name: p.name, day: p.day })),
    });

    await progress.stage('checking');
    const coverageBefore = coverageOf(itinerary.days);
    const before = summarise(itinerary.days, coverageBefore);
    const repairs = planRepairs({ days: itinerary.days, coverage: coverageBefore });
    const repaired = [];

    // Repairs are independent single days (≤ MAX_REPAIR_DAYS) — run them together.
    const repairResults = await Promise.all([...repairs].map(async ([dayNumber, repair]) => {
      try {
        const { days: fixed, usage } = await generateDaysBatch(
          submission, [dayNumber], currencySymbol, submissionId, tipsFor([dayNumber]), repairRules(repair)
        );
        return { dayNumber, repair, fixed, usage };
      } catch (err) {
        log.warn('Validation repair failed — keeping original day', { submissionId, dayNumber, error: err.message });
        return null;
      }
    }));
    for (const r of repairResults) {
      if (!r) continue;
      totalInputTokens += r.usage?.input_tokens || 0;
      totalOutputTokens += r.usage?.output_tokens || 0;
      const replacement = r.fixed?.[0];
      if (!replacement) continue; // keep the original day
      replacement.dayNumber = r.dayNumber;
      const idx = itinerary.days.findIndex(d => d.dayNumber === r.dayNumber);
      if (idx >= 0) { itinerary.days[idx] = replacement; repaired.push({ day: r.dayNumber, reasons: r.repair.reasons }); }
    }
    repaired.sort((a, b) => a.day - b.day);

    const coverageAfter = repaired.length ? coverageOf(itinerary.days) : coverageBefore;
    const after = repaired.length ? summarise(itinerary.days, coverageAfter) : before;
    itinerary.validation = { before, repaired, after };
    if (submission.picksPlan.picks.length) {
      itinerary.pickCoverage = {
        picked: submission.picksPlan.picks.length,
        included: submission.picksPlan.picks.length - coverageAfter.missing.length,
        missing: after.missingPicks,
        wrongDay: after.wrongDayPicks,
      };
    }
    const clean = !after.duplicates.length && !after.missingPicks.length && !after.wrongDayPicks.length;
    (clean ? log.info : log.warn)('Itinerary validation', {
      submissionId,
      issuesBefore: before.duplicates.length + before.missingPicks.length + before.wrongDayPicks.length,
      repairedDays: repaired.map(r => r.day),
      after,
    });

    // Google: every named place checked; bad ones swapped (only place IDs are kept — Google terms).
    const google = await googleCheck(itinerary, { route, destination: submission.destination, submissionId, foodRules: submission.picksPlan?.prefs?.diet || [] });
    if (google) itinerary.googleCheck = { checked: google.checked, ok: google.ok, swapped: google.swapped, unverified: google.unverified.length };

    // Repaired or swapped days replace what the progress page showed; then the final touches.
    if (repaired.length || google?.swapped.length) await progress.setDays(summaries(itinerary.days));
    await progress.stage('finishing');

    // Attach full venue objects to activities by matching venueName
    const allFoursquareVenues = route
      ? (await Promise.all(route.bases.map(b => searchVenues(placeOf(b), { limit: Math.max(10, Math.ceil(50 / route.bases.length)) })))).flat()
      : await searchVenues(submission.destination, { limit: 50 });
    itinerary = attachVenuesToItinerary(itinerary, allFoursquareVenues);
    log.info('Venues attached to itinerary', { submissionId, foursquareVenuesFetched: allFoursquareVenues.length });

    // Audit venues in assembled itinerary
    const venuesWithSocial = [];
    allDays.forEach(day => {
      ['morningActivity', 'afternoonActivity', 'eveningActivity'].forEach(period => {
        const act = day[period];
        if (act && act.venue && act.venue.social) {
          venuesWithSocial.push({
            name: act.venue.name,
            social: Object.keys(act.venue.social).filter(k => act.venue.social[k]),
            fsqPlaceId: act.venue.fsqPlaceId
          });
        }
      });
      if (day.localEats && day.localEats.venue && day.localEats.venue.social) {
        venuesWithSocial.push({
          name: day.localEats.venue.name,
          social: Object.keys(day.localEats.venue.social).filter(k => day.localEats.venue.social[k]),
          fsqPlaceId: day.localEats.venue.fsqPlaceId
        });
      }
    });

    log.info('Itinerary assembled', {
      submissionId,
      totalDays: allDays.length,
      totalInputTokens,
      totalOutputTokens,
      venuesWithSocial: venuesWithSocial.length,
      socialVenues: venuesWithSocial,
    });

    // ── Store itinerary ───────────────────────────────────────────────────
    // Deadline already hit and the user told it failed (and refunded): store nothing.
    if (ctl.aborted) { log.warn('Generation finished after the deadline — discarded', { submissionId }); return; }
    const itineraryId = generateId();
    await db.query(
      `INSERT INTO itineraries
       (id, submission_id, email, destination, itinerary_data,
        total_cost, currency, claude_input_tokens, claude_output_tokens, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())`,
      [
        itineraryId, submissionId, submission.email, submission.destination,
        JSON.stringify(itinerary), itinerary.totalEstimatedCost, submission.currency,
        totalInputTokens, totalOutputTokens,
      ]
    );

    await db.query(
      `UPDATE submissions SET status = 'itinerary_ready', itinerary_id = $1, updated_at = NOW() WHERE id = $2`,
      [itineraryId, submissionId]
    );

    log.info('Itinerary stored', { itineraryId, submissionId });

    // ── Trigger PDF builder ───────────────────────────────────────────────
    await lambda.send(new InvokeCommand({
      FunctionName: `wanderzenai-pdf-builder-${process.env.STAGE}`,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify({ itineraryId, submissionId, email: submission.email, isPaid, submission })),
    }));

    log.info('PDF builder triggered', { itineraryId });
  }
}
