/**
 * D1211 (#3177, part 6 of #2420) — the Calendar's item drawer and its dialogs,
 * from the canvas "Calendar" (CAL4, CAL5, CAL7, CAL8, CAL18, CAL19). Pure, so
 * `frontend/test/calendar_item_d1211.test.mjs` holds each rule and each word.
 *
 * WHAT A DIALOG SAYS IS WHAT THE WORKER DOES. A create, a move and a cancel
 * send no message from StudioOS: what changes for the people on it is their own
 * calendar copy, where they connected Google or Outlook (`services/calendar/
 * sync.ts`). So the dialogs say that, and never "everyone is told".
 */

/** The drawer's own address. `kind` is the Worker's kind, `id` the row's. */
export const itemPath = (kind, id) => `/calendar/item/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`;

/** `/calendar/item/:kind/:id` → `{ kind, id }`, or null for any other address. */
export function itemOf(pathname = '') {
  const m = /^\/calendar\/item\/([a-z_]+)\/(\d+)\/?$/.exec(String(pathname));
  return m ? { kind: m[1], id: m[2] } : null;
}

/**
 * D1485 (#3979): a Google or Outlook event is not stored (owner question A), so
 * it has no row to read by id. Its address names the provider's own id, and the
 * page draws it from the read it already holds.
 */
export const EXTERNAL_KINDS = Object.freeze(['external_google', 'external_microsoft']);
export const isExternal = (ev) => EXTERNAL_KINDS.includes(ev?.kind);
export const externalPath = (kind, providerId) => `/calendar/external/${encodeURIComponent(kind)}/${encodeURIComponent(providerId)}`;

/** `/calendar/external/:kind/:id` → `{ kind, id }` (the provider's id, decoded), or null. */
export function externalItemOf(pathname = '') {
  const m = /^\/calendar\/external\/(external_google|external_microsoft)\/([^/]+)\/?$/.exec(String(pathname));
  if (!m) return null;
  try { return { kind: m[1], id: decodeURIComponent(m[2]) }; } catch { return null; }
}

/** Where an item on the page opens: its drawer, or an external event's sheet. */
export const openPath = (ev) => (isExternal(ev) ? externalPath(ev.kind, ev.source_uid) : itemPath(ev.kind, ev.source_id));

/** An external event's one action: open it where it lives, or nothing when the provider gave no link. */
export function externalAction(item) {
  const google = item?.kind === 'external_google';
  const url = typeof item?.url === 'string' && /^https:\/\//.test(item.url) ? item.url : null;
  return url ? { label: google ? 'Open in Google' : 'Open in Outlook', url } : null;
}

/** Each kind's eyebrow (CAL4, CAL5). */
export const KIND_WORDS = Object.freeze({
  ic_meeting: 'IC meeting',
  founder_checkin: 'Check-in',
  investor_meeting: 'Investor meeting',
  advisor_booking: 'Advisor session',
  partner_office_hour: 'Office hours',
  expert_booking: 'Expert session',
  event_ticket: 'Event · going',
  event_hosted: 'Event · hosting',
  calendly_event: 'From Calendly',
  compliance_due: 'Compliance',
  learning: 'Learning plan',
  bot_call: 'Recorded call',
  external_google: 'From Google Calendar',
  external_microsoft: 'From Outlook',
  // D9214 (#9214): Grow's kinds, in the Worker registry's own words (`services/calendar/registry.ts` SOURCES).
  grow_campaign: 'Campaign',
  ad_flight: 'Ad flight',
  newsletter_send: 'Newsletter send',
  sequence_step: 'Sequence step',
  publish_send: 'Publish send',
  content_planned: 'Planned content',
});

/**
 * D9214 (#9214): an item's kind in words, never the Worker's snake_case. This
 * page's own word first, then the registry label the Worker served
 * (`item.source.label`), then the kind itself written as words.
 */
export function kindWordOf(item) {
  const kind = String(item?.kind || '');
  if (KIND_WORDS[kind]) return KIND_WORDS[kind];
  const served = typeof item?.source?.label === 'string' ? item.source.label.trim() : '';
  if (served) return served;
  const words = kind.replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Calendar item';
}

/** The lengths each dialog offers, in minutes: CAL7 and CAL19 for an IC meeting, CAL8 for a check-in. */
export const LENGTHS = Object.freeze({ ic_meeting: [30, 45, 60, 90], founder_checkin: [15, 30, 45, 60] });

/** An answer in CAL4's words; the Worker's value for each. */
export const ANSWERS = Object.freeze([['accepted', 'Going'], ['tentative', 'Maybe'], ['declined', 'Not going']]);
export const ANSWER_WORD = Object.freeze({ accepted: 'Going', tentative: 'Maybe', declined: 'Not going', invited: 'Not answered yet' });

/** CAL18, left. */
export const NOT_PARTY = 'Only the people invited and studio admins can open this meeting.';
export const NOT_PARTY_SUB = 'Nothing about the meeting is shown.';
/** CAL18, right: the Free-plan gate on creating an IC meeting (a 402 from the Worker). */
export const IC_PLAN = 'Creating IC meetings is part of Investor Professional.';
export const IC_PLAN_SUB = 'Everything else on Calendar works on your plan.';

/** What each change does, in the Worker's own terms. */
export const SAYS = Object.freeze({
  create: 'Each person with Google or Outlook connected gets a copy in their calendar. StudioOS sends no message.',
  move: 'Each person’s calendar copy, where they connected Google or Outlook, moves to the new time. StudioOS sends no message.',
  cancel: 'Each person’s calendar copy, where they connected Google or Outlook, is removed. StudioOS sends no message.',
  meet: 'The link is made on your Google account, and that event becomes your calendar copy.',
});

/** Why a kind offers no Reschedule or Cancel (CAL5's footnotes). */
export function noChangeLine(item) {
  if (!item) return null;
  if (item.status === 'cancelled') return 'No actions on a cancelled meeting.';
  if (item.kind === 'calendly_event') return 'StudioOS cannot change or cancel this booking.';
  if (item.kind === 'advisor_booking' || item.kind === 'partner_office_hour') return 'No cancel here. The booking page handles it.';
  return null;
}

const pad = (n) => String(n).padStart(2, '0');

/** "Lisbon time (UTC+0)" for an IANA zone; the zone's own name when Intl cannot say. */
export function zoneLabel(zone, at = new Date()) {
  if (!zone) return null;
  const city = String(zone).split('/').pop().replace(/_/g, ' ');
  let offset = '';
  try {
    const part = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
    offset = String(part?.value || '').replace(/^GMT/, 'UTC') || '';
    if (offset === 'UTC') offset = 'UTC+0';
  } catch { return zone; }
  return offset ? `${city} time (${offset})` : `${city} time`;
}

function partsIn(iso, zone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: zone || undefined, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  return { day: `${o.weekday} ${o.day} ${o.month}`, time: `${pad(o.hour)}:${pad(o.minute)}` };
}

/** Minutes between two instants, or null when either is missing. */
export function minutesOf(item) {
  const a = Date.parse(item?.start_at), b = Date.parse(item?.end_at);
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? Math.round((b - a) / 60_000) : null;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** The calendar date (YYYY-MM-DD) an instant falls on in `zone`, or null. */
function dateKeyIn(iso, zone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const o = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map((p) => [p.type, p.value]));
  return `${o.year}-${o.month}-${o.day}`;
}

const keyMs = (key) => Date.parse(`${key}T00:00:00Z`);
const shiftKey = (key, days) => new Date(keyMs(key) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * D9214 (#9214): whether the drawer shows an item as whole days. The Worker
 * says so (`all_day`, D5204), or it gave a bare date, or it runs from midnight
 * to midnight in the reader's zone.
 */
export function allDayOf(item, zone) {
  if (item?.all_day === true) return true;
  if (typeof item?.start_at === 'string' && DATE_ONLY.test(item.start_at)) return true;
  const s = partsIn(item?.start_at, zone), e = partsIn(item?.end_at, zone);
  return !!(s && e && s.time === '00:00' && e.time === '00:00' && minutesOf(item) != null);
}

/**
 * D9214: an all-day item's first and last date, inclusive, as YYYY-MM-DD. A
 * stated date is read as written (D5204); the end is exclusive on the wire (a
 * one-day item on the 3rd ends on the 4th), so the day before it is the last.
 */
export function allDayRange(item, zone) {
  const pick = (date, at) => (typeof date === 'string' && DATE_ONLY.test(date) ? { key: date, midnight: true }
    : typeof at === 'string' && DATE_ONLY.test(at) ? { key: at, midnight: true }
      : (() => { const key = dateKeyIn(at, zone); return key ? { key, midnight: partsIn(at, zone)?.time === '00:00' } : null; })());
  const start = pick(item?.start_date, item?.start_at);
  if (!start) return null;
  const end = pick(item?.end_date, item?.end_at);
  let last = start.key;
  if (end) {
    const through = end.midnight ? shiftKey(end.key, -1) : end.key;
    if (through > start.key) last = through;
  }
  return { first: start.key, last };
}

const dateBits = (key) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  .formatToParts(new Date(keyMs(key))).map((p) => [p.type, p.value]));

/** D9214: "Thu 3 Dec 2026", "3–21 Dec 2026", "28 Nov – 4 Dec 2026" or "28 Dec 2026 – 4 Jan 2027". */
export function dateRangeWords(first, last) {
  const a = dateBits(first);
  if (!last || last === first) return `${a.weekday} ${a.day} ${a.month} ${a.year}`;
  const b = dateBits(last);
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} – ${b.day} ${b.month} ${b.year}`;
  if (a.month !== b.month) return `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
  return `${a.day}–${b.day} ${b.month} ${b.year}`;
}

/**
 * CAL4's When: "Thu 12 Nov · 14:00–15:00 · 60 min · Lisbon time (UTC+0)."
 * In the reader's zone; where the row records another (an advisor's), its
 * time there follows. An end nobody recorded says so.
 *
 * D9214 (#9214): an all-day item says its dates, "3–21 Dec 2026 · All day ·
 * 19 days.", with no clock, minute count or zone (a date is not an instant). A
 * timed item that ends on a later day names that day: "Thu 12 Nov · 22:00 –
 * Fri 13 Nov · 01:00 · 180 min", and drops the minutes from a day on.
 */
export function whenLine(item, zone) {
  const s = partsIn(item?.start_at, zone);
  if (allDayOf(item, zone)) {
    const r = allDayRange(item, zone);
    if (r) {
      const days = Math.round((keyMs(r.last) - keyMs(r.first)) / DAY_MS) + 1;
      return `${dateRangeWords(r.first, r.last)} · All day${days > 1 ? ` · ${days} days` : ''}.`;
    }
  }
  if (!s) return 'Not recorded';
  const e = partsIn(item?.end_at, zone);
  const mins = minutesOf(item);
  const sameDay = e && dateKeyIn(item.start_at, zone) === dateKeyIn(item.end_at, zone);
  const head = !(e && mins != null) ? `${s.day} · ${s.time} · its end is not recorded`
    : sameDay ? `${s.day} · ${s.time}–${e.time} · ${mins} min`
      : `${s.day} · ${s.time} – ${e.day} · ${e.time}${mins < 1440 ? ` · ${mins} min` : ''}`;
  const here = zoneLabel(zone, new Date(item.start_at));
  const there = item?.time_zone && item.time_zone !== zone ? partsIn(item.start_at, item.time_zone) : null;
  return `${head}${here ? ` · ${here}` : ''}.${there ? ` ${there.time} ${zoneLabel(item.time_zone, new Date(item.start_at))}.` : ''}`;
}

/** The short form a dialog's sub uses: "Thu 12 Nov · 14:00–15:00". */
export function whenShort(item, zone) {
  const s = partsIn(item?.start_at, zone);
  const e = partsIn(item?.end_at, zone);
  if (!s) return 'Not recorded';
  return e ? `${s.day} · ${s.time}–${e.time}` : `${s.day} · ${s.time}`;
}

/** Join is open from 15 minutes before the start until the end (CAL4: "Join turns violet 15 minutes before the start"). */
export function joinOpen(item, now = Date.now()) {
  const a = Date.parse(item?.start_at), b = Date.parse(item?.end_at);
  if (!item?.location_uri || item?.status === 'cancelled' || !Number.isFinite(a)) return false;
  return now >= a - 15 * 60_000 && now < (Number.isFinite(b) ? b : a + 60 * 60_000);
}

/** "[4] of [5] going", from the answers the Worker gave. A kind that records none says nothing. */
export function goingLine(people) {
  const list = Array.isArray(people) ? people : [];
  if (!list.some((p) => p.answer)) return null;
  return `${list.filter((p) => p.answer === 'Going').length} of ${list.length} going`;
}

/** CAL4's Copies: one line per provider, from `pushed_to`. */
export function copyLines(item) {
  const on = new Set(Array.isArray(item?.pushed_to) ? item.pushed_to : []);
  return [['google', 'Google'], ['microsoft', 'Outlook']].map(([key, name]) => ({ key, name, copied: on.has(key) }));
}

/**
 * A `datetime-local` value as an instant, or null. The control holds the
 * reader's local time with no zone; `new Date` reads it as local.
 */
export function startOf(local) {
  if (!local) return null;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** CAL7's inline error: "Choose a time from now on." for a start that is not ahead. */
export function startError(local, now = Date.now()) {
  const d = startOf(local);
  if (!local) return null;
  if (!d) return 'That is not a date and time.';
  return d.getTime() <= now ? 'Choose a time from now on.' : null;
}

/** What a refused write says: our sentence from the Worker, and the plan gate in CAL18's words. */
export function refusalOf(e) {
  if (e?.status === 402) return { plan: true, text: IC_PLAN };
  const text = e?.data?.message || e?.data?.detail || e?.message || 'That did not work. Try again.';
  return { plan: false, text: String(text) };
}

/**
 * The New menu (CAL8 A), for a role. Items that leave the page carry ↗ and
 * say where they go. IC meeting only where the Worker allows it.
 */
export function newMenu(role) {
  const r = String(role || '').toLowerCase();
  const out = [];
  if (r === 'admin' || r === 'investor') out.push({ key: 'ic', label: 'IC meeting' });
  out.push({ key: 'checkin', label: 'Check-in' });
  if (r === 'founder' || r === 'admin') {
    // D1384: /compliance's create, retired into Calendar.
    out.push({ key: 'compliance', label: 'Compliance deadline' });
    out.push({ key: 'interview', label: 'Interview call ↗', sub: 'Opens Validate › Customer research', to: '/validate/customer-research' });
    out.push({ key: 'advisor', label: 'Book an advisor session ↗', sub: 'Opens Build › Team › Advisors', to: '/advisors' });
  }
  out.push({ key: 'event', label: 'Event ↗', sub: 'Opens New event', to: '/events/new' });
  // D3959 (#3959): plan a course, lesson, webinar, exercise, exam or a study block, for every role.
  out.push({ key: 'learning', label: 'Plan learning', sub: 'On your calendar and in My learning plan' });
  // D1613 (#3723, CAL8 of the AI agents addendum): last, for every role. The
  // sheet it opens says when agents are not switched on for the viewer's team.
  out.push({ key: 'agent', label: 'Schedule an AI agent', sub: 'Its work waits in Approvals' });
  return out;
}

/**
 * D8732 (#8732): Open booking on an advisor's own session lands on its card in
 * Practice › Sessions (`?record=session&id=`, `PracticeRecordFocus`), not on the
 * top of the list. Any other kind, or another address, is left as the Worker sent it.
 */
export function pageHref(item) {
  const id = Number(item?.source_id);
  if (item?.kind === 'advisor_booking' && item?.href === '/practice/sessions' && Number.isSafeInteger(id) && id > 0) {
    return `/practice/sessions?record=session&id=${id}`;
  }
  return item?.href || null;
}

/**
 * D8732 (SAV05C): what Studio's Today showed (`state.today`, from
 * `advisorTodayView.rowState`) against the item the drawer read now. A line
 * when the status moved since; null when it did not, or nothing was handed in.
 */
export function changedSince(item, fallback) {
  const was = String(fallback?.status || '').toLowerCase();
  const now = String(item?.status || '').toLowerCase();
  if (!was || !now || was === now) return null;
  return `Studio showed this as ${fallback.statusWord || was} at ${fallback.readAt || 'its last read'}. This is the current record.`;
}

/** D8732 (SAV05A, SAV05B): the dated fallback's one line, from Today's read only. */
export function fallbackLine(fallback) {
  if (!fallback) return null;
  return `From your Today list: ${[fallback.who, fallback.time, fallback.day].filter(Boolean).join(' · ')}`;
}

/** The day in Calendar that the fallback and the When link open (`?date=`, read by `calendarGrid.anchorOf`). */
export const fallbackDayHref = (fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(fallback?.date || '') ? `/calendar/agenda?date=${fallback.date}` : null);
