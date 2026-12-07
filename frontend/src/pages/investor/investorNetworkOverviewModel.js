/**
 * D6257-p2 (#6257) — the investor Network Overview (NW12, NW12.1, NW12.3,
 * NW12.4 of the D6256 canvas), as pure functions so every state is tested
 * without a page.
 *
 * Every figure has three states and only one of them is a number: `loading`
 * while its read is in flight, `unreadable` when the read failed (drawn
 * "? Could not be read", never 0), and `ready`. A tie with no logged touch is
 * Not recorded, never cold (`coldView` reads only logged touches).
 */
import { COLD_AFTER_DAYS, coldView, reminderDue, reminderLists } from '../../lib/networkBook';

/** The source a figure counts, in the order a section reads its state. */
function sourceState(error, rows) {
  if (error) return 'unreadable';
  if (!Array.isArray(rows)) return 'loading';
  return 'ready';
}

function figure(key, eye, state, value, sub, href, attention = false) {
  return { key, eye, state, value: state === 'ready' ? value : null, sub, href, attention };
}

/** The open reminders due on the viewer's day or earlier (a date-only reminder is due on that day). */
export function dueReminders(reminders, now = Date.now(), timeZone = 'UTC') {
  return reminderLists(reminders).upcoming.filter((r) => reminderDue(r.remind_at, now, timeZone));
}

/** The open reminders not yet due, soonest first. */
export function upcomingReminders(reminders, now = Date.now(), timeZone = 'UTC') {
  return reminderLists(reminders).upcoming.filter((r) => !reminderDue(r.remind_at, now, timeZone));
}

/** The earliest expiry among pending matches, as YYYY-MM-DD, or null when none says. */
export function firstExpiry(propositions) {
  const dates = (propositions || [])
    .filter((p) => String(p?.status || '').toLowerCase() === 'pending')
    .map((p) => String(p?.expires_at || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  return dates[0] || null;
}

/**
 * NW12's four figures. Each links to the place its records live. A figure
 * whose source failed carries no value at all, so nothing can draw it as 0.
 */
export function overviewFigures({
  relationships, relationshipsError = '', reminders, remindersError = '', propositions, introductionsError = '',
  now = Date.now(), timeZone = 'UTC',
}) {
  const ties = sourceState(relationshipsError, relationships);
  const rem = sourceState(remindersError, reminders);
  const matches = sourceState(introductionsError, propositions);
  const pending = matches === 'ready' ? propositions.filter((p) => String(p?.status || '').toLowerCase() === 'pending') : [];
  const expiry = matches === 'ready' ? firstExpiry(propositions) : null;
  return [
    figure('ties', 'Ties on Axal', ties, ties === 'ready' ? relationships.length : null, 'accepted two-sided ties', '/network/relationships'),
    figure('cold', 'Going cold', ties, ties === 'ready' ? coldView(relationships, now).length : null, `ties with no touch in over ${COLD_AFTER_DAYS} days`, '/network/relationships', true),
    figure('due', 'Reminders due', rem, rem === 'ready' ? dueReminders(reminders, now, timeZone).length : null, 'due today or earlier', '/network/relationships', true),
    figure('matches', 'Curated matches', matches, pending.length, `awaiting your decision${expiry ? ` · first expires ${expiry}` : ''}`, '/network/introductions'),
  ];
}

/** What a figure's value reads as: the number, or why there is none. */
export function figureValue(f) {
  if (f.state === 'unreadable') return '?';
  if (f.state === 'loading') return '…';
  return String(f.value);
}

/** The words under a figure that has no number. */
export function figureNote(f) {
  if (f.state === 'unreadable') return 'Could not be read. This is not zero.';
  if (f.state === 'loading') return 'Reading…';
  return f.sub;
}

/**
 * NW12's "Ties needing attention": the ties going cold or with a reminder due,
 * each named once, those with a due reminder first. `null` while the book is
 * unread; `[]` is a real empty answer.
 */
export function attentionTies(relationships, reminders, { now = Date.now(), timeZone = 'UTC' } = {}) {
  if (!Array.isArray(relationships)) return null;
  const cold = new Set(coldView(relationships, now).map((r) => Number(r.id)));
  const due = Array.isArray(reminders) ? dueReminders(reminders, now, timeZone) : [];
  const dueFor = new Map();
  for (const r of due) if (!dueFor.has(Number(r.relationship_id))) dueFor.set(Number(r.relationship_id), r);
  return relationships
    .filter((row) => cold.has(Number(row.id)) || dueFor.has(Number(row.id)))
    .map((row) => ({ row, cold: cold.has(Number(row.id)), reminder: dueFor.get(Number(row.id)) || null }))
    .sort((a, b) => Number(Boolean(b.reminder)) - Number(Boolean(a.reminder)));
}

/**
 * "Q4 2026" → the quarter after it and the day it starts, for the used-up
 * ask quota (NW7): `{ label: 'Q1 2027', starts: '2027-01-01' }`. Null when
 * the quarter is not in that form, so no date is invented.
 */
export function nextQuarter(quarter) {
  const m = /^Q([1-4])\s+(\d{4})$/.exec(String(quarter || '').trim());
  if (!m) return null;
  const q = Number(m[1]);
  const year = Number(m[2]);
  const nq = q === 4 ? 1 : q + 1;
  const ny = q === 4 ? year + 1 : year;
  const month = String((nq - 1) * 3 + 1).padStart(2, '0');
  return { label: `Q${nq} ${ny}`, starts: `${ny}-${month}-01` };
}

/** NW12.1: the book is read and holds no tie. A failed or pending read is never "empty". */
export function bookIsEmpty(relationships, relationshipsError = '') {
  return !relationshipsError && Array.isArray(relationships) && relationships.length === 0;
}

/** NW6: the asks read refused for a role that holds no investor licence. */
export const ASKS_REFUSED_ROLE = 'Your role cannot open introduction asks. Asks need an investor licence, which HQ grants.';

/** NW6: what a support session says about the writes on this page. */
export const SUPPORT_WRITES_OFF = 'A support session cannot change this member’s relationships. Touches, reminders, notes and Add person are off; reading still works.';

/** NW2.3: why Import contacts is not offered yet. */
export const IMPORT_UNAVAILABLE = 'Importing contacts is not available yet. The import that previews a LinkedIn or CSV file and reviews duplicates before anything is written is #7674.';
