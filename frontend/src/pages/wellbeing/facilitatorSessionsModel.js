/**
 * D8989 part 2 (#8989, canvas `Wellness Member Home Facilitator Sessions`, WFS-01 to WFS-06, WFS-09, WFS-10): a
 * facilitator's group sessions as pure rules. The page reads `wellbeingGroupSessionsApi.mySessions()` and writes
 * through `schedule()` and `cancelSession()`; this file only derives. No React.
 *
 * What the Worker returns decides what is drawn. A session's state is its own `state`; "Upcoming", "Past" and
 * "Cancelled" are a split of that state, never a guess from the clock. Releases, attendance and when a session was
 * created are not returned, so nothing here mentions them.
 */
import { sessionWhen } from './groupSessionsModel.js';

/** The state glyph and word, as WFS-01B draws them: never colour alone. */
export const STATE = Object.freeze({
  open: Object.freeze({ glyph: '○', word: 'Open', tab: 'upcoming', tone: 'open' }),
  full: Object.freeze({ glyph: '●', word: 'Full', tab: 'upcoming', tone: 'full' }),
  facilitator_unavailable: Object.freeze({ glyph: '!', word: 'Not taking bookings', tab: 'upcoming', tone: 'alert' }),
  started: Object.freeze({ glyph: '◷', word: 'Started · past', tab: 'past', tone: 'quiet' }),
  cancelled: Object.freeze({ glyph: '✕', word: 'Cancelled', tab: 'cancelled', tone: 'cancelled' }),
});
export const stateOf = (s) => STATE[s?.state] || null;

export const TABS = Object.freeze([
  Object.freeze({ key: 'upcoming', label: 'Upcoming' }),
  Object.freeze({ key: 'past', label: 'Past' }),
  Object.freeze({ key: 'cancelled', label: 'Cancelled' }),
]);

const ms = (v) => {
  const t = Date.parse(String(v || ''));
  return Number.isFinite(t) ? t : NaN;
};

/**
 * Upcoming (open, full, not taking bookings) soonest first; past (started) and cancelled most recent first. A
 * session in a state this page does not know is left out of every tab rather than put in the wrong one.
 */
export function splitSessions(sessions) {
  const out = { upcoming: [], past: [], cancelled: [] };
  for (const s of sessions || []) {
    const st = stateOf(s);
    if (st) out[st.tab].push(s);
  }
  out.upcoming.sort((a, b) => ms(a.starts_at) - ms(b.starts_at));
  out.past.sort((a, b) => ms(b.starts_at) - ms(a.starts_at));
  out.cancelled.sort((a, b) => ms(b.cancelled?.at || b.starts_at) - ms(a.cancelled?.at || a.starts_at));
  return out;
}

/** Seats reserved out of capacity across a list. A measured 0 stays 0. */
export function seatTotals(sessions) {
  let reserved = 0; let capacity = 0;
  for (const s of sessions || []) {
    const cap = Number(s.capacity); const left = Number(s.seats_left);
    if (!Number.isFinite(cap) || !Number.isFinite(left)) continue;
    capacity += cap; reserved += Math.max(0, cap - left);
  }
  return { reserved, capacity };
}

export const reservedOf = (s) => {
  const cap = Number(s?.capacity); const left = Number(s?.seats_left);
  return Number.isFinite(cap) && Number.isFinite(left) ? Math.max(0, cap - left) : null;
};

/** "8 of 8 reserved · Full", "3 of 12 reserved · 9 open", or "4 held when cancelled". */
export function seatLine(s) {
  const res = reservedOf(s);
  if (res == null) return null;
  const cap = Number(s.capacity);
  if (s.state === 'cancelled') return `${res} held when cancelled`;
  if (s.state === 'full' || res >= cap) return `${res} of ${cap} reserved · Full`;
  if (s.state === 'open') return `${res} of ${cap} reserved · ${cap - res} open`;
  return `${res} of ${cap} reserved`;
}

/** Up to 12 seat squares; the count is the text, the squares are decoration. */
export function seatSquares(s) {
  const cap = Number(s?.capacity); const res = reservedOf(s);
  if (!Number.isFinite(cap) || res == null || cap > 12) return null;
  return Array.from({ length: cap }, (_, i) => i < res);
}

/** When, in the given zone: "Wed 2 Dec · 18:00–19:00". */
export const whenLine = (s, timeZone) => sessionWhen(s, timeZone);

/** The members' cut-off, in the given zone, with its hours: "Tue 1 Dec · 18:00 · 24 hours before". */
export function cutoffLine(s, timeZone) {
  const at = sessionWhen({ starts_at: s?.cancellation?.cutoff_at }, timeZone);
  const h = Number(s?.cancellation?.hours);
  if (!at || !Number.isFinite(h)) return null;
  return h ? `${at} · ${h} hours before` : `${at} · until it starts`;
}

/** Who cancelled, from part 1's record. A session cancelled before the record existed reads Not recorded. */
export function cancelledByLine(s) {
  if (s?.state !== 'cancelled') return null;
  if (s.cancelled_by === 'facilitator') return 'You';
  if (s.cancelled_by === 'hq') return 'Axal HQ';
  return null;
}

/** Whether Cancel session… is offered: only a session that is scheduled and has not started. */
export const canCancel = (s) => ['open', 'full', 'facilitator_unavailable'].includes(s?.state);

// ── Schedule ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The Worker's limits (`LIMITS` in wellbeing_group_sessions.ts); the read returns them, these are the fallback. */
export const DEFAULT_LIMITS = Object.freeze({
  title: [3, 120], description: 2000, duration: [15, 240], capacity: [2, 50], cancellationHours: [0, 168],
  leadMinutes: 60, horizonDays: 365,
});

/** An empty form, or one filled from a session ("Schedule a similar session"). */
export function emptyForm(options = {}) {
  return {
    support_type: options.support_types?.length === 1 ? options.support_types[0].key : '',
    title: '', description: '',
    language: options.languages?.[0] || '',
    timezone: options.timezones?.[0] || '',
    date: '', time: '', duration_minutes: '60', capacity: '8', cancellation_hours: '24',
  };
}

const pad = (n) => String(n).padStart(2, '0');

/** The wall-clock date and time of an instant in a zone, as the form's fields hold them. */
export function zonedParts(iso, timeZone) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return null;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(t).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch { return null; }
}

/**
 * The instant a wall-clock date and time names in a zone, as ISO, or null. Two passes of "how far is this zone from
 * UTC at that moment" settle every zone, daylight saving included; a time a clock change skips resolves to the
 * instant just after it.
 */
export function zonedToIso(date, time, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || ''); const h = /^(\d{2}):(\d{2})$/.exec(time || '');
  if (!m || !h || !timeZone) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +h[1], +h[2]);
  const offset = (t) => {
    const p = zonedParts(new Date(t).toISOString(), timeZone);
    if (!p) return null;
    const [y, mo, d] = p.date.split('-').map(Number); const [hh, mm] = p.time.split(':').map(Number);
    return Date.UTC(y, mo - 1, d, hh, mm) - t;
  };
  let guess = wall;
  for (let i = 0; i < 2; i += 1) {
    const o = offset(guess);
    if (o == null) return null;
    guess = wall - o;
  }
  return new Date(guess).toISOString();
}

/** The form filled from an earlier session, one week on from its date (or blank when that is already past). */
export function similarForm(s, options = {}, now = Date.now()) {
  const tz = s?.timezone || options.timezones?.[0] || '';
  const nextWeek = new Date(ms(s?.starts_at) + 7 * 86_400_000).toISOString();
  const parts = zonedParts(nextWeek, tz);
  const lead = (options.limits || DEFAULT_LIMITS).leadMinutes * 60_000;
  const usable = parts && ms(nextWeek) >= now + lead;
  return {
    support_type: s?.support_type?.key || '',
    title: s?.title || '',
    description: s?.description || '',
    language: s?.language || options.languages?.[0] || '',
    timezone: tz,
    date: usable ? parts.date : '',
    time: parts ? parts.time : '',
    duration_minutes: String(s?.duration_minutes ?? ''),
    capacity: String(s?.capacity ?? ''),
    cancellation_hours: String(s?.cancellation?.hours ?? '24'),
  };
}

const isInt = (v) => /^\d+$/.test(String(v).trim());

/**
 * Check the form against the Worker's limits before sending (WFS-04: every field marked at once; the Worker itself
 * returns only the first problem). Returns { body } when it can be sent, or { errors } keyed by field, in the
 * Worker's own words.
 */
export function checkForm(form, options = {}, now = Date.now()) {
  const L = options.limits || DEFAULT_LIMITS;
  const errors = {};
  const kinds = (options.support_types || []).map((k) => k.key);
  if (!kinds.includes(form.support_type)) errors.support_type = kinds.length
    ? 'Choose the kind of support this session gives.'
    : 'Your profile lists no kind of support a group session can give.';
  const title = String(form.title || '').trim();
  if (title.length < L.title[0] || title.length > L.title[1]) errors.title = `A title is ${L.title[0]} to ${L.title[1]} characters.`;
  const description = String(form.description || '').trim();
  if (description.length > L.description) errors.description = `A description is at most ${L.description} characters.`;
  if (!form.language) errors.language = 'Choose the language the session is held in.';
  if (!form.timezone) errors.timezone = 'Choose the time zone the start is written in.';
  const startsAt = form.timezone ? zonedToIso(form.date, form.time, form.timezone) : null;
  if (!startsAt) errors.start = 'Choose a date and a start time.';
  else {
    const t = ms(startsAt);
    if (t < now + L.leadMinutes * 60_000 || t > now + L.horizonDays * 86_400_000) {
      errors.start = `A session starts at least ${L.leadMinutes} minutes and at most ${L.horizonDays} days from now.`;
    }
  }
  const dur = Number(form.duration_minutes);
  if (!isInt(form.duration_minutes) || dur < L.duration[0] || dur > L.duration[1]) errors.duration_minutes = `A session lasts ${L.duration[0]} to ${L.duration[1]} minutes.`;
  const cap = Number(form.capacity);
  if (!isInt(form.capacity) || cap < L.capacity[0] || cap > L.capacity[1]) errors.capacity = `A group has ${L.capacity[0]} to ${L.capacity[1]} seats.`;
  const hrs = Number(form.cancellation_hours);
  if (!isInt(form.cancellation_hours) || hrs < L.cancellationHours[0] || hrs > L.cancellationHours[1]) {
    errors.cancellation_hours = `Members may cancel up to ${L.cancellationHours[0]} to ${L.cancellationHours[1]} hours before.`;
  }
  if (Object.keys(errors).length) return { errors };
  return {
    body: {
      support_type: form.support_type, title, description: description || null, language: form.language,
      timezone: form.timezone, starts_at: startsAt, duration_minutes: dur, capacity: cap, cancellation_hours: hrs,
      price_cents: 0,
    },
  };
}

/** The Worker's refusal code for a schedule, as the field it belongs to; anything else is the form's own alert. */
const SCHEDULE_FIELD = Object.freeze({
  invalid_support_type: 'support_type', support_type_outside_practice: 'support_type', invalid_title: 'title',
  invalid_description: 'description', invalid_language: 'language', invalid_timezone: 'timezone',
  invalid_starts_at: 'start', invalid_duration: 'duration_minutes', invalid_capacity: 'capacity',
  invalid_cancellation_hours: 'cancellation_hours',
});

const codeOf = (e) => e?.data?.error || e?.data?.code || e?.code || null;
const sentenceOf = (e) => (typeof e?.data?.message === 'string' && e.data.message) || (typeof e?.data?.detail === 'string' && e.data.detail) || null;

/** What a refused schedule says: { field, message } for a field's problem, or { message } for the form. */
export function scheduleRefusal(e) {
  const code = codeOf(e);
  const said = sentenceOf(e);
  if (code === 'expert_not_approved') return { message: said || 'Only an approved, listed expert can schedule group sessions.', notListed: true };
  if (SCHEDULE_FIELD[code]) return { field: SCHEDULE_FIELD[code], message: said || 'This field was refused.' };
  if (code === 'not_an_expert') return { message: said || 'You have no expert profile.' };
  return { message: 'Couldn’t schedule the session. Nothing was saved and your entries are kept. Check your connection and try again.', retry: true };
}

/** What a refused cancel says. Nothing changes and nobody is told on any refusal. */
export function cancelRefusal(e) {
  switch (codeOf(e)) {
    case 'reason_required': return { field: 'reason', message: sentenceOf(e) || 'Say why, in a sentence members will read.' };
    case 'session_cancelled': return { message: 'This session is already cancelled. Someone else (HQ, or you in another tab) cancelled it first. Nobody was told twice.', reload: true };
    case 'session_started': return { message: 'This session has already started, so it can no longer be cancelled. Nobody was told.', reload: true };
    case 'group_session_not_found': return { message: 'No such session. It may have been removed. Your list is read again.', reload: true };
    default: return { message: 'Couldn’t cancel. The session is unchanged and nobody was told. Your reason is kept.', retry: true };
  }
}

export const REASON_MAX = 500;

/**
 * The cancellation notice word for word, as the Worker sends it to each member (`sessionTimeLabel` in
 * wellbeing_group_sessions.ts): the title, the start in the session's own zone with that zone named, and the reason.
 */
export function noticeText(s, reason) {
  const t = ms(s?.starts_at);
  const tz = s?.timezone || 'UTC';
  let label = null;
  for (const zone of [tz, 'UTC']) {
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(t).map((x) => [x.type, x.value]));
      label = `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} (${zone})`;
      break;
    } catch { /* an unreadable zone falls back to UTC, as the Worker does */ }
  }
  const r = String(reason || '').trim().slice(0, REASON_MAX);
  return `${s?.title || ''}, ${label}. ${r}`;
}

/** "8 members", "1 member", for who is told. */
export const membersWord = (n) => `${n} ${n === 1 ? 'member' : 'members'}`;

/** The read's page state, from mySessions()'s outcome. */
export function pageState(read) {
  if (read.status === 'loading') return 'loading';
  if (read.status === 'missing') return 'no_profile';
  if (read.status !== 'ready') return 'unreadable';
  if (!read.value?.sessions?.length) return read.value?.eligible === false ? 'not_listed_empty' : 'empty';
  return read.value?.eligible === false ? 'not_listed' : 'ready';
}
