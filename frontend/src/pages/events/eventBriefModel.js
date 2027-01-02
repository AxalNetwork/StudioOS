/**
 * D10645 part 3 (#10645, boards EVD-01 to EVD-23): the event decision's words and rules, with no React.
 * What it draws comes from `/api/event-decisions` (D10645-p2): a missing value is Not recorded, never 0, and a rate
 * nobody could measure is Rate unmeasured with its reason.
 */
import { eventTime } from './eventTime.js';
import { eventLocalInput } from './eventTimeModel.js';
import { formatMinor, parseMinor, toMajorString } from '../../lib/money.js';

const c = encodeURIComponent;
/** The brief is a sheet over Upcoming; notes, follow-ups and the review sit under the event in Past. No new route. */
export const briefHref = (uid) => `/my/events?brief=${c(uid)}`;
export const newBriefHref = (eventId) => `/my/events?brief=new${eventId ? `&event=${c(eventId)}` : ''}`;
export const VIEWS = ['notes', 'followups', 'review'];
export const viewHref = (uid, view = 'notes') => `/my/events/past?brief=${c(uid)}&view=${view}`;

/** Which brief an address opens: `{ uid, eventId }` for the sheet, `{ uid, view }` under Past, or null. */
export function briefAt(pathname, search) {
  const q = new URLSearchParams(search || '');
  const uid = q.get('brief');
  if (!uid) return null;
  const path = String(pathname || '').replace(/\/+$/, '');
  if (path === '/my/events/past') return uid === 'new' ? null : { uid, view: VIEWS.includes(q.get('view')) ? q.get('view') : 'notes' };
  if (path !== '/my/events') return null;
  const event = Number(q.get('event'));
  return { uid: uid === 'new' ? null : uid, eventId: Number.isInteger(event) && event > 0 ? event : null };
}

export const CHOICES = [
  { key: 'in_person', label: 'Attend in person', rights: 'Organiser’s terms' },
  { key: 'remote', label: 'Attend remotely', rights: 'Organiser’s terms' },
  { key: 'host', label: 'Host a side session', rights: 'Your terms, as host' },
  { key: 'decline', label: 'Decline', rights: null },
];
export const choiceLabel = (k) => CHOICES.find((x) => x.key === k)?.label ?? 'Not recorded';
export const RESOLVES = [{ key: 'likely', label: 'Likely' }, { key: 'partly', label: 'Partly' }, { key: 'no', label: 'No' }];
export const LEVELS = [{ key: 'low', label: 'Low', glyph: '◔', tone: 'ink' }, { key: 'medium', label: 'Medium', glyph: '◑', tone: 'warn' }, { key: 'high', label: 'High', glyph: '●', tone: 'good' }];
export const QUESTION_NAMES = ['Primary', 'Secondary 1', 'Secondary 2'];

const day = (ms, zone) => { try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: zone || 'UTC' }); } catch { return new Date(ms).toISOString().slice(0, 10); } };
export function dayWords(value, zone) {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? Date.parse(`${value}T00:00:00Z`) : eventTime(value);
  return ms == null || Number.isNaN(ms) ? 'Not recorded' : day(ms, zone);
}
export function clockWords(value, zone) {
  const ms = eventTime(value);
  if (ms == null) return 'Not recorded';
  try { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone || 'UTC' }); } catch { return new Date(ms).toISOString().slice(11, 16); }
}
const weekday = (ms, zone) => { try { return new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', timeZone: zone || 'UTC' }); } catch { return ''; } };

/** One line for when an event is: its day, its hours and its zone, or what it was announced for. */
export function whenWords(b) {
  const d = b?.date ?? {}, start = eventTime(d.starts_at);
  if (start == null) return d.announced_for ? `Announced for ${d.announced_for}` : 'Date not recorded';
  const end = eventTime(d.ends_at), same = end != null && day(end, d.timezone) === day(start, d.timezone);
  const hours = end == null ? clockWords(d.starts_at, d.timezone) : same ? `${clockWords(d.starts_at, d.timezone)}–${clockWords(d.ends_at, d.timezone)}` : `${clockWords(d.starts_at, d.timezone)} to ${day(end, d.timezone)}`;
  return `${weekday(start, d.timezone)} ${day(start, d.timezone)} · ${hours} · ${d.timezone || 'UTC'}`;
}
/** The day a source was read, and what it is. The address itself is linked by the screen. */
export function sourceWords(b) {
  const s = b?.date?.source;
  if (!s) return null;
  if (s.kind === 'studioos_event') return 'the event’s own page';
  return `${s.kind === 'official' ? 'official source' : 'announcement'}${s.read_on ? `, read ${dayWords(s.read_on)}` : ''}`;
}
export function dateChip(b) {
  const at = sourceWords(b);
  switch (b?.date?.state) {
    case 'verified': return { glyph: '✓', tone: 'good', label: `Date verified${at ? ` · ${at}` : ''}` };
    case 'cancelled': return { glyph: '✕', tone: 'ink', label: 'Cancelled' };
    case 'unavailable': return { glyph: '△', tone: 'warn', label: 'Event unavailable' };
    default: return { glyph: '?', tone: 'warn', label: 'Date not verified' };
  }
}
export function decisionChip(b) {
  if (!b?.decision) return { glyph: '○', tone: 'none', label: 'No decision yet' };
  const on = dayWords(b.decision.decided_at);
  return b.decision.choice === 'decline' ? { glyph: '↷', tone: 'muted', label: `Declined · recorded ${on}` } : { glyph: '✓', tone: 'ink', label: `Decided: ${choiceLabel(b.decision.choice)} · ${on}` };
}
/** Why a reminder waits. Null when the date itself is not what holds it. */
export const reminderHold = (b) => ({
  date_not_verified: 'Reminders wait for an official date. An announcement is not one.', event_cancelled: 'The event was cancelled, so there is nothing to be reminded of.',
  event_unavailable: 'The event is not available to you now, so its date cannot be read.',
}[b?.reminder?.reason] ?? null);

const endOf = (b) => eventTime(b?.date?.ends_at) ?? eventTime(b?.date?.starts_at);
/** Over, or cancelled after a decision: its notes and review are under Past. */
export const isOver = (b, now) => { const e = endOf(b); return e != null && e < now; };
/** Decide first: open decisions by date, then undated ones, then the decided. */
export function briefRows(briefs, now) {
  const list = (Array.isArray(briefs) ? briefs : []).filter((b) => !isOver(b, now));
  const rank = (b) => (b.decision ? 2 : endOf(b) == null ? 1 : 0);
  return [...list].sort((a, b) => rank(a) - rank(b) || (endOf(a) ?? 0) - (endOf(b) ?? 0));
}
export const pastBriefs = (briefs, now) => (Array.isArray(briefs) ? briefs : []).filter((b) => isOver(b, now)).sort((a, b) => endOf(b) - endOf(a));
/** Places the member holds that no brief names. */
export const withoutBrief = (tickets, briefs) => { const have = new Set((briefs || []).map((b) => b.event_id).filter(Boolean)); return (tickets || []).filter((t) => t?.id && !have.has(t.id)); };

// ───────────────────────────────────────────────────────────── the form

/** The instant a wall time names in a zone, as ISO text; null when the zone skipped that time or it cannot be read. */
export function instantIn(local, zone) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(local)) || !zone) return null;
  const want = Date.parse(`${local}Z`);
  let at = want;
  for (let i = 0; i < 2; i += 1) { const shown = Date.parse(`${eventLocalInput(new Date(at).toISOString(), zone)}Z`); if (Number.isNaN(shown)) return null; at += want - shown; }
  const iso = new Date(at).toISOString();
  return eventLocalInput(iso, zone) === local ? iso : null;
}
export function formOf(b, zone) {
  const d = b?.date ?? {}, tz = d.timezone || zone || 'UTC', q = (i) => b?.questions?.find((x) => x.index === i)?.text ?? '';
  return {
    title: b?.title ?? '', place: b?.place ?? '', primary: q(0), secondary: [1, 2].map(q).filter(Boolean), access: b?.access?.confidence ?? '', access_reason: b?.access?.reason ?? '',
    rights: b?.rights?.text ?? '', rights_source: b?.rights?.source ?? '', alternative: b?.alternative ?? '', currency: b?.currency ?? '',
    source: d.source?.kind === 'studioos_event' ? '' : d.source?.kind ?? '', url: d.source?.url ?? '', read_on: d.source?.read_on ?? '', starts: d.starts_at ? eventLocalInput(d.starts_at, tz) : '', ends: d.ends_at ? eventLocalInput(d.ends_at, tz) : '',
    timezone: tz, announced_for: d.announced_for ?? '', cancelled: d.state === 'cancelled',
    options: Object.fromEntries(CHOICES.map(({ key }) => { const o = b?.options?.[key] ?? {}; return [key, {
      money: o.money_minor == null ? '' : (b?.currency ? toMajorString(o.money_minor, b.currency) : String(o.money_minor)) ?? '', days: o.days == null ? '' : String(o.days), resolves: o.resolves ?? '', access: o.access ?? '', note: o.note ?? '' }]; })),
  };
}
// What is kept or taken whole: a cost is read with its currency, and a time with its zone and its source.
const TOGETHER = [
  ['the event', ['title', 'place']], ['the questions', ['primary', 'secondary']], ['the access', ['access', 'access_reason']], ['the rights', ['rights', 'rights_source']], ['the alternative', ['alternative']],
  ['the date', ['source', 'url', 'read_on', 'starts', 'ends', 'timezone', 'announced_for', 'cancelled']], ['the costs', ['currency', 'options']],
];
/**
 * The brief was saved elsewhere while it was open here: what was typed since `was` stays, the rest is `saved`, and `both`
 * names what each changed. Once it is `decided` only the date can still be saved, so only a typed date stays.
 */
export function rebaseForm(typed, was, saved, decided = false) {
  const form = {}, both = [];
  for (const [name, keys] of TOGETHER) {
    const [t, w, s] = [typed, was, saved].map((f) => JSON.stringify(keys.map((k) => f[k])));
    const mine = t !== w && !(decided && name !== 'the date');
    for (const k of keys) form[k] = (mine ? typed : saved)[k];
    if (mine && s !== w && t !== s) both.push(name);
  }
  return { form, both };
}
/** What reading it again did, before anything more is saved. `justDecided`: it was still open here. */
export function againWords(justDecided, both) {
  return `Read again. ${justDecided ? 'The decision was recorded elsewhere, so only the date can change.' : 'What you typed is kept, and the rest is the saved brief.'}${both.length ? ` ${both.join(' and ').replace(/^t/, 'T')} changed in both places: yours is on screen and replaces the saved one when you save.` : ''}`;
}
const orNull = (s) => (String(s ?? '').trim() || null);
/** The body a save sends, or `{ error }` in words. A linked event's date is the event's, so it is never sent. */
export function bodyOf(f, linked) {
  const options = {};
  for (const { key, label } of CHOICES) {
    const o = f.options[key];
    let money = null;
    if (/^0+$/.test(o.money.trim())) money = 0; // nothing costs nothing in every currency
    else if (o.money.trim()) {
      if (!f.currency.trim()) return { error: 'Say which currency the costs are in.' };
      const m = parseMinor(o.money, f.currency.trim());
      if (!m.ok) return { error: `${label}: ${m.message}` };
      money = m.minor;
    }
    const days = o.days.trim() === '' ? null : Number(o.days);
    if (days !== null && !Number.isFinite(days)) return { error: `${label}: your time is a number of days.` };
    options[key] = { money_minor: money, days, resolves: orNull(o.resolves), access: orNull(o.access), note: orNull(o.note) };
  }
  const body = {
    title: f.title.trim(), place: orNull(f.place), primary_question: orNull(f.primary), secondary_questions: f.secondary.map((x) => x.trim()).filter(Boolean),
    access_confidence: orNull(f.access), access_reason: orNull(f.access_reason), rights: orNull(f.rights), rights_source: orNull(f.rights_source), alternative: orNull(f.alternative), currency: orNull(f.currency), options,
  };
  if (!body.title) return { error: 'Give the event a name.' };
  if (linked) return { body };
  const at = {};
  for (const [k, v, what] of [['starts_at', f.starts, 'The start'], ['ends_at', f.ends, 'The end']]) {
    at[k] = v ? instantIn(v, f.timezone) : null;
    if (v && !at[k]) return { error: `${what} is not a time that exists in ${f.timezone || 'that time zone'}.` };
  }
  return { body: { ...body, ...at, timezone: at.starts_at ? orNull(f.timezone) : null, announced_for: orNull(f.announced_for), date_source_kind: orNull(f.source), date_source_url: orNull(f.url), date_read_on: orNull(f.read_on), cancelled: !!f.cancelled } };
}
const DATE_KEYS = ['starts_at', 'ends_at', 'timezone', 'announced_for', 'date_source_kind', 'date_source_url', 'date_read_on', 'cancelled'];
/** The date alone: all that may still change once a decision is recorded. */
export function dateBodyOf(f) {
  const made = bodyOf(f, false);
  return made.error ? made : { body: Object.fromEntries(DATE_KEYS.map((k) => [k, made.body[k]])) };
}
/** What stops a decision, before the Worker is asked. */
export function decisionHold(f, choice) {
  if (!f.primary.trim()) return 'Write the question this event can resolve first.';
  if (!choice) return 'Choose one of the four options.';
  if (choice === 'decline' && !f.alternative.trim()) return 'Say what you will do instead before you decline.';
  return null;
}
export const moneyWords = (o, currency) => (o?.money_minor == null ? null : currency ? formatMinor(o.money_minor, currency, { trimWhole: true }) : String(o.money_minor));
export const daysWords = (n) => (n == null ? null : `${n} ${n === 1 ? 'day' : 'days'}`);

// ───────────────────────────────────────────────────────────── notes and follow-ups

export const KINDS = [
  { key: 'observation', label: 'Observation', glyph: '◎', tone: 'violet', ask: 'What did you see or hear?', line: 'An observation is what you saw or heard. It is not permission to act on it.' },
  { key: 'next_step', label: 'Permitted next step', glyph: '→', tone: 'sky', ask: 'What did you agree?', line: 'A next step is permission. Say how they agreed and what for.' },
  { key: 'outcome', label: 'Confirmed outcome', glyph: '✓', tone: 'good', ask: 'What happened?', line: 'An outcome is confirmed only when it happens, not when it is promised.' },
  { key: 'badge_scan', label: 'Badge scan', glyph: '⌗', tone: 'muted', ask: null, line: 'A scan grants no permission to contact anyone.' },
];
export const kindOf = (k) => KINDS.find((x) => x.key === k) ?? { key: k, label: 'Not recorded', glyph: '○', tone: 'none' };
/** Notes by organisation in the order they were met, and those that name none last. */
export function groupsOf(brief) {
  const notes = brief?.notes ?? [];
  const groups = (brief?.organisations ?? []).map((o) => ({ ...o, name: o.spellings[0], notes: notes.filter((n) => n.org_key === o.key) })).filter((g) => g.notes.length);
  const loose = notes.filter((n) => !n.org_key);
  return loose.length ? [...groups, { key: null, name: 'No organisation named', spellings: [], permission: null, notes: loose }] : groups;
}
export function noteLine(n) {
  const answers = n.question == null ? null : n.question === 0 ? 'answers the primary question' : `answers secondary question ${n.question}`;
  return [clockWords(n.happened_at, n.timezone), answers, n.sharing?.state === 'team' ? `shared with a venture’s team ${dayWords(n.sharing.at)}` : 'only you'].filter(Boolean).join(' · ');
}
export const FOLLOW_STATUS = {
  open: { label: 'Open', glyph: '◷', tone: 'muted' }, outcome: { label: 'Confirmed outcome', glyph: '✓', tone: 'good' },
  no_outcome: { label: 'Held, no outcome', glyph: '○', tone: 'none' }, missed: { label: 'Missed meeting', glyph: '✕', tone: 'ink' },
};
/** One row per organisation: its follow-up, or why it has none. */
export function queueOf(brief) {
  const rows = (brief?.followups ?? []).map((f) => ({ key: f.org_key, name: f.organisation, follow: f, hold: null }));
  for (const o of brief?.organisations ?? []) {
    if (rows.some((r) => r.key === o.key)) continue;
    rows.push({ key: o.key, name: o.spellings[0], follow: null, hold: o.permission === 'recorded' ? 'none' : 'blocked' });
  }
  return rows;
}
/** The permission a next step already recorded, offered as the permitted use of a follow-up. */
export function permittedFor(brief, key) {
  const n = [...(brief?.notes ?? [])].reverse().find((x) => x.org_key === key && x.permission);
  return n ? `${n.permission.how}, for ${n.permission.for}` : '';
}
/** What the packet's reviewer decided about the version a question is linked to (#10613). No link is Not recorded. */
export function answerChip(a) {
  switch (a?.state) {
    case 'accepted': return { glyph: '✓', tone: 'good', label: `Accepted · ${dayWords(a.decided_at)}` };
    case 'returned': return { glyph: '↺', tone: 'warn', label: `Returned, not accepted · ${dayWords(a.decided_at)}` };
    case 'declined': return { glyph: '✕', tone: 'ink', label: `Declined, not accepted · ${dayWords(a.decided_at)}` };
    case 'unavailable': return { glyph: '△', tone: 'warn', label: 'Packet unavailable' };
    default: return { glyph: '◐', tone: 'muted', label: 'Linked, not decided yet' };
  }
}
export function answerLine(a) {
  if (!a) return null;
  if (a.state === 'unavailable') return 'The study it came from is not yours now, so it is not counted.';
  return `From ${a.title}, version ${a.version}${a.evidence ? ` · ${a.evidence}` : ''}${a.reviewer ? ` · decided by ${a.reviewer}` : ''}${a.latest_version > a.version ? `. Version ${a.latest_version} is newer` : ''}`;
}
/** Accepted of the questions on the brief, or null with its reason. Never 0 for a review nobody linked. */
export function researchOf(x) {
  if (x?.accepted == null) return { count: null, reason: x?.reason === 'answers_unavailable' ? 'No linked packet can be read now, so nothing is called accepted or refused.' : 'No question is linked to a decision packet yet, so none is called accepted or refused.' };
  return { count: `${x.accepted} of ${x.questions.length}`, reason: x.questions.every((q) => q.answer) ? null : 'A question with no linked packet is not recorded. It is not refused.' };
}
export const RATE_REASON = { no_eligible_meetings: 'No eligible meetings: none was held.', result_not_recorded: 'No eligible meetings yet: a follow-up has no result recorded yet.', no_followups: 'No eligible meetings: no follow-up was recorded.' };
/** Confirmed of eligible, or null with its reason. A missed meeting is not eligible. */
export function commercialOf(x) {
  if (!x || x.rate == null) return { count: null, reason: RATE_REASON[x?.reason] ?? 'No eligible meetings.' };
  return { count: `${x.confirmed} of ${x.eligible}`, reason: null };
}
export function reviewClosed(r) {
  switch (r?.state) {
    case 'not_yet': return `The review opens on ${dayWords(r.opens_on)}. Nothing is measured until 30 days after the event.`;
    case 'no_decision': return 'No decision is recorded for this event, so there is nothing to review it against.';
    case 'date_not_verified': return 'The event’s date is not verified, so its 30 days cannot be counted.';
    case 'not_applicable': return 'Not applicable: you declined, or the event was cancelled.';
    default: return null;
  }
}
