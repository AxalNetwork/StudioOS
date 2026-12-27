/**
 * D10633 (#10633, canvas NRD-01 to NRD-07) — what the review cases say, read from `reviewCases.js`. Pure, so the pages
 * and their tests read the same words.
 *
 * The five records are never joined: reading does not decide, and deciding does not mean it took effect. An answer of
 * the wrong shape is Unavailable, never an empty list. A due time is one instant, drawn in the reader's own zone.
 */
import { parseStamp } from '../../../ui/parseStamp.js';

export const REASON_MAX = 2000;
export const VIEWS = Object.freeze([['mine', 'Waiting on me'], ['others', 'Assigned to others'], ['all', 'All notifications']]);
export const KIND_WORDS = Object.freeze({ shortlist: 'Shortlist review', diligence: 'Diligence request' });
/** The thing under review, as it stands in a sentence. */
export const NOUN = Object.freeze({ shortlist: 'shortlist', diligence: 'request' });

/* ------------------------------------------------------------------ addresses */

/** `/inbox` with no view is All notifications, as every older link expects. */
export function listHref(view = 'mine', at = null, show = []) {
  if (view === 'all') return '/inbox';
  const q = new URLSearchParams({ view });
  if (at) q.set('at', at);
  if (show.length) q.set('show', show.join(','));
  return `/inbox?${q.toString()}`;
}
export function caseHref(uid, rev = null) {
  const q = new URLSearchParams({ case: String(uid) });
  if (rev) q.set('rev', String(rev));
  return `/inbox?${q.toString()}`;
}
/** The revision this person last opened, or the one they were sent: what a row's link compares with. */
export const seenRevision = (row) => row.records.read.revision ?? row.sent_revision ?? null;
export const revOf = (value) => (/^[1-9]\d{0,5}$/.test(String(value ?? '')) ? Number(value) : null);
const FILTERS = ['overdue', 'shortlist', 'diligence'];
export const showOf = (value) => String(value ?? '').split(',').filter((v, n, all) => FILTERS.includes(v) && all.indexOf(v) === n);
/** A case as a person can read it out. */
export const caseCode = (uid) => `CASE-${String(uid ?? '').slice(0, 8).toUpperCase()}`;

/* ------------------------------------------------------------------ time */

/** The zone the times are drawn in: the reader's, or UTC when it cannot be used. */
export function zoneOf(zone) {
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone || 'UTC' }); return zone || 'UTC'; } catch { return 'UTC'; }
}

/** One instant on the reader's clock, or null: `{ ms, day, short, time, weekday, date }`. */
export function zonedClock(value, zone) {
  const ms = typeof value === 'number' ? value : parseStamp(value);
  if (ms === null || !Number.isFinite(ms)) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zoneOf(zone), hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
  const n = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zoneOf(zone), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { ms, day: `${p.day} ${p.month} ${p.year}`, short: `${p.day} ${p.month}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday, date: `${n.year}-${n.month}-${n.day}` };
}
/** "12 Dec 2026, 17:00", or null when there is no time to draw. */
export function when(value, zone) {
  const t = zonedClock(value, zone);
  return t ? `${t.day}, ${t.time}` : null;
}
/** A calendar day the Worker gives as a day ("2026-12-12"). It is not an instant, so no zone moves it. */
export const dayWords = (date) => zonedClock(`${date}T00:00:00Z`, 'UTC')?.day ?? 'a date not recorded';

const DAY = 86_400_000;
const dayNumber = (t) => Date.parse(`${t.date}T00:00:00Z`) / DAY;
/** Whether a decision closed the revision that is current now. */
export const settled = (row) => Boolean(row.decision && row.decision.revision === row.revision);
/** Who must act now, or null. An accepted case waits for its own result, not for the person who accepted it. */
export const waitsOn = (row) => (settled(row) && row.decision.kind === 'accept' ? null : row.waiting_on ?? null);

export const BUCKETS = Object.freeze(['overdue', 'today', 'week', 'later', 'settled', 'none', 'former']);
/** How urgent a case is on the reader's calendar. A case that waits on nobody is never overdue. */
export function dueOf(row, now, zone) {
  if (row.as === 'former') return { bucket: 'former', label: null, at: null };
  if (!row.due_at) return { bucket: 'none', label: null, at: null };
  const due = zonedClock(row.due_at, zone), today = zonedClock(now, zone);
  const at = `${due.day}, ${due.time}`;
  if (due.ms < today.ms) {
    if (settled(row) || !row.waiting_on) return { bucket: 'settled', label: at, at };
    const hours = Math.floor((today.ms - due.ms) / 3_600_000);
    return { bucket: 'overdue', label: hours < 1 ? 'Overdue' : hours < 24 ? `Overdue ${hours} h` : `Overdue ${Math.floor(hours / 24)} d`, at };
  }
  const ahead = dayNumber(due) - dayNumber(today);
  if (ahead === 0) return { bucket: 'today', label: 'Today', at, time: due.time };
  // Monday to Sunday, the week the reader is in.
  const left = 6 - ((new Date(dayNumber(today) * DAY).getUTCDay() + 6) % 7);
  return ahead <= left ? { bucket: 'week', label: `${due.weekday} ${due.time}`, at } : { bucket: 'later', label: at, at };
}

/* ------------------------------------------------------------------ reading an answer */

const STATES = { delivered: ['done', 'failed', 'off', 'none'], read: ['done', 'none'], assigned: ['done', 'ended'], decided: ['done', 'none'], effect: ['none', 'pending', 'confirmed', 'failed'] };
const recordsOk = (r) => Boolean(r) && Object.entries(STATES).every(([key, states]) => states.includes(r[key]?.state));
const rowOk = (r) => Boolean(r?.uid) && ['reviewer', 'sender', 'former'].includes(r.as) && Boolean(KIND_WORDS[r.kind]) && Boolean(r.venture)
  && recordsOk(r.records) && (!r.due_at || parseStamp(r.due_at) !== null);

/** The list: loading, unavailable, or the two lists. */
export function listView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  const v = read.status === 'ok' ? read.value : null;
  if (!Array.isArray(v?.mine) || !Array.isArray(v.others) || parseStamp(v.as_of) === null || ![...v.mine, ...v.others].every(rowOk)) return { state: 'unavailable' };
  return { state: 'value', list: v };
}

/** One case: loading, gone, ended, unavailable, or the case. Access that ended says so and nothing else. */
export function caseView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') return { state: read.error?.code === 'case_access_ended' || read.error?.status === 403 ? 'ended' : read.error?.status === 404 ? 'gone' : 'unavailable' };
  const c = read.value?.case;
  if (!rowOk(c) || !Number.isFinite(c.revision) || !Array.isArray(c.items) || !c.actions || !Array.isArray(c.reassign_to)
    || (c.change && ![c.change.added, c.change.removed, c.change.changed].every(Array.isArray))) return { state: 'unavailable' };
  return { state: 'value', value: c };
}

/** What sending would send: loading, gone (not this person's to send), unavailable, or the source. */
export function sourceView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') {
    if (SOURCE_WORDS[read.error?.code]) return { state: 'value', source: { case: null, review: null, reviewers: [], items: [], items_total: 0, follow_ups: [], changed_since_sent: null, time_zone: 'UTC', blocked: read.error.code } };
    return { state: [403, 404].includes(read.error?.status) ? 'gone' : 'unavailable' };
  }
  const v = read.value;
  return Array.isArray(v?.items) && Array.isArray(v.reviewers) && Array.isArray(v.follow_ups) ? { state: 'value', source: v } : { state: 'unavailable' };
}

/* ------------------------------------------------------------------ the list */

/** Pressed filters. Both kinds pressed is the same as neither. */
export function filterRows(rows, show, now, zone) {
  const kinds = show.filter((s) => s !== 'overdue');
  return rows.filter((r) => (!kinds.length || kinds.includes(r.kind)) && (!show.includes('overdue') || dueOf(r, now, zone).bucket === 'overdue'));
}

/** By venture, the most urgent venture first; inside one, by urgency and then by due time. No due time is last. */
export function groupRows(rows, now, zone) {
  const ordered = rows.map((row) => ({ row, due: dueOf(row, now, zone) })).sort((a, b) => BUCKETS.indexOf(a.due.bucket) - BUCKETS.indexOf(b.due.bucket)
    || (parseStamp(a.row.due_at) ?? 0) - (parseStamp(b.row.due_at) ?? 0) || String(a.row.title).localeCompare(String(b.row.title)));
  const groups = new Map();
  for (const entry of ordered) {
    const key = String(entry.row.venture.id);
    if (!groups.has(key)) groups.set(key, { key, name: entry.row.venture.name || 'Unnamed venture', rows: [], counts: {} });
    const g = groups.get(key);
    g.rows.push(entry);
    g.counts[entry.due.bucket] = (g.counts[entry.due.bucket] ?? 0) + 1;
  }
  return [...groups.values()];
}
const BUCKET_WORDS = { overdue: 'overdue', today: 'today', week: 'this week', later: 'later', settled: 'past due time', none: 'no due time', former: 'reassigned' };
export const groupWords = (group) => { const words = BUCKETS.filter((b) => group.counts[b]).map((b) => BUCKET_WORDS[b]); return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]; };

/** Whether one list was read after another: an answer that came back late is not news. */
export const isLater = (list, than) => (parseStamp(list.as_of) ?? 0) > (parseStamp(than.as_of) ?? 0);
/** How many cases differ between the list on screen and a newer read of it. */
export function changedCount(shown, newer) {
  const of = (list) => new Map([...list.mine.map((r) => [r.uid, `mine${JSON.stringify(r)}`]), ...list.others.map((r) => [r.uid, `others${JSON.stringify(r)}`])]);
  const a = of(shown), b = of(newer);
  let n = 0;
  for (const uid of new Set([...a.keys(), ...b.keys()])) if (a.get(uid) !== b.get(uid)) n += 1;
  return n;
}

export const casesWords = (n) => `${n} case${n === 1 ? '' : 's'}`;
/** One plain sentence under a row's name. */
export function rowLine(row) {
  const sender = row.sender_name || 'The sender';
  if (row.as === 'former') return `This case was reassigned${row.reviewer_name ? ` to ${row.reviewer_name}` : ''}. Your old notification no longer acts on it.`;
  if (row.records.effect.state === 'failed') return 'The decision is recorded, but it was not applied. Open the case to retry.';
  if (row.from_follow_up_on) return `From a meeting follow-up on ${dayWords(row.from_follow_up_on)}. Opens the case, not the meeting.`;
  if (settled(row) && row.records.effect.state === 'pending') return 'The decision is recorded. Its result is not confirmed yet.';
  if (!settled(row) && !row.waiting_on) return 'This case is closed. No decision can be recorded on it.';
  const you = Boolean(waitsOn(row)?.you);
  if (you && row.as === 'sender') return `${row.reviewer_name || 'The reviewer'} returned it. Correct it, then send it again.`;
  if (you && row.records.delivered.state === 'failed') return 'Delivery failed, so you may not have seen it. The case has not moved. Only a decision moves it.';
  if (!row.due_at && you) return 'It was sent without a due time, so no reminder is scheduled for it.';
  if (you) return row.kind === 'shortlist' ? `Accept, return or reassign the shortlist ${sender} sent for review.` : `${sender} asks if a file can answer this request. Accept, return or reassign it.`;
  return row.as === 'sender' ? `You sent it to ${row.reviewer_name || 'a reviewer'}.` : `Sent by ${sender}.`;
}
const failed = (row) => settled(row) && row.records.effect.state === 'failed';
/** Who it waits on, and who comes after. A decision that was not applied needs a person to press Retry. */
export function waitingWords(row, zone) {
  const on = waitsOn(row), d = row.decision;
  const who = failed(row) ? (row.as === 'former' || !row.waiting_on ? 'A retry' : 'You, to retry') : on ? (on.you ? 'You' : on.name || 'Not recorded') : settled(row) && row.records.effect.state !== 'confirmed' ? 'Its result' : 'Nobody';
  const then = settled(row) && row.records.decided.by_you ? `you ${d.kind === 'return' ? 'returned' : 'accepted'} it ${zonedClock(d.at, zone)?.short ?? ''}`.trim() : row.waiting_next ? `then ${row.waiting_next}` : null;
  return { who, then };
}

/** The same as a phone row's sentence. */
export function waitingPhrase(who) {
  if (who === 'Its result') return 'waiting for its result';
  if (who === 'A retry') return 'waiting for a retry';
  return `waiting on ${who.startsWith('You') ? `you${who.slice(3)}` : who === 'Nobody' ? 'nobody' : who}`;
}

/* ------------------------------------------------------------------ the five records */

const DECIDED = { accept: 'Accept', return: 'Return' };
export const DECISION_WORDS = Object.freeze({ accept: 'accepted', return: 'returned' });
/**
 * Each record as a tone, a glyph and words: `{ tone, glyph, words }`. With `at`, a record that has a time says the
 * time instead of its own name: the case page prints the name beside it.
 */
export function recordChips(row, zone, { at = false } = {}) {
  const r = row.records;
  const time = (name, value) => (at && when(value, zone)) || name;
  const times = r.delivered.times > 1 ? r.delivered.times : 0;
  const delivered = { done: ['ok', '✓', at && when(r.delivered.at, zone) ? `${when(r.delivered.at, zone)}${times ? ` · ${times} times` : ''}` : times ? `Delivered ${times} times` : 'Delivered'],
    failed: ['bad', '!', 'Delivery failed'], off: ['unrecorded', '–', row.as === 'sender' ? 'Turned off by the reviewer' : 'Turned off by you'], none: ['none', '○', 'Not delivered'] }[r.delivered.state];
  const behind = r.read.state === 'done' && r.read.revision && r.read.revision !== row.revision;
  const read = r.read.state === 'done' ? ['ok', '✓', `${behind ? `Read r${r.read.revision}${at && when(r.read.at, zone) ? ` · ${when(r.read.at, zone)}` : ''}` : time('Read', r.read.at)}`] : ['none', '○', 'Not read'];
  const assigned = r.assigned.state === 'ended' ? ['gone', '⊘', `Reassigned${row.reviewer_name ? ` to ${row.reviewer_name}` : ''}`] : ['ok', '✓', r.assigned.you ? 'You' : r.assigned.name || 'Not recorded'];
  // A replaced reviewer's page is about their own part, so someone else's decision is not drawn as theirs.
  const theirPart = row.as === 'former' && !r.decided.by_you;
  const decided = r.decided.state === 'done' && !theirPart ? ['ok', '✓', `${at ? '' : 'Decided · '}${DECIDED[r.decided.kind] ?? 'Recorded'}${at && when(r.decided.at, zone) ? ` · ${when(r.decided.at, zone)}` : ''}`] : ['none', '○', row.as === 'former' ? 'Not decided by you' : 'Not decided'];
  const effect = { none: ['none', '○', 'No effect yet'], pending: ['pending', '◐', at ? 'Pending' : 'Effect pending'], confirmed: ['ok', '✓', `Confirmed${at && when(r.effect.at, zone) ? ` · ${when(r.effect.at, zone)}` : ''}`], failed: ['bad', '!', 'Not applied'] }[r.effect.state];
  return Object.fromEntries(Object.entries({ delivered, read, assigned, decided, effect }).map(([key, [tone, glyph, words]]) => [key, { tone, glyph, words }]));
}

/* ------------------------------------------------------------------ one case */

/** A request's stamp is its due day; a file's is the mark of its stored copy, so a replaced file reads as changed. */
const stampWords = (item) => (!item.stamp ? null : item.key === 'request' ? `Due ${dayWords(item.stamp)}` : item.key === 'file' ? `copy ${item.stamp}` : item.stamp);
export const itemWords = (item) => [item.reason, stampWords(item)].filter(Boolean).join(' · ');
export const theirs = (c) => (c.as === 'sender' ? 'your' : `${c.sender_name || 'the sender'}’s`);
const backTo = (c) => (c.as === 'sender' ? 'you' : c.sender_name || 'the sender');

/** "accepted revision 4" */
export const decisionWords = (d) => `${DECISION_WORDS[d.kind] ?? 'decided'} revision ${d.revision}`;
/** What must be true before the effect reads Confirmed. */
export function confirmedWhen(c) {
  const d = c.decision;
  if (c.kind === 'shortlist') return `Confirmed when ${theirs(c)} shortlist shows revision ${d.revision} as ${DECISION_WORDS[d.kind]}.`;
  return d.kind === 'accept' ? 'Confirmed when the file is matched to the request and the request reads as answered.' : `Confirmed when ${theirs(c)} data room shows the return.`;
}
/** What happened, once the separate check found it. */
export function effectSentence(c) {
  const d = c.decision;
  if (c.records.effect.state === 'confirmed') {
    if (c.kind === 'shortlist') return `${d.kind === 'accept' ? 'Accepted' : 'Returned'} shortlist delivered to ${backTo(c)}.`;
    return d.kind === 'accept' ? 'The file now answers the request.' : `The return reached ${backTo(c)}.`;
  }
  return c.records.effect.state === 'failed' ? `It was not applied. ${EFFECT_WORDS[c.records.effect.code] ?? 'The reason was not recorded.'} The decision stays recorded.` : 'Waiting for it to take effect.';
}
export const EFFECT_WORDS = Object.freeze({
  project_archived: 'The study is archived.', not_the_owner: 'The sender no longer owns the study.', venture_unlinked: 'The study is no longer linked to this venture.',
  venture_not_linked: 'The study is no longer linked to this venture.', venture_deleted: 'The venture was deleted.', request_withdrawn: 'The request was withdrawn.',
  request_answered: 'The request was already answered.', request_already_answered: 'The request was already answered.', file_changed: 'The file was replaced after it was sent.',
  file_removed: 'The file is no longer in the data room.', file_matched_elsewhere: 'The file already answers another request.', file_already_sent: 'The file was already sent.',
  case_revision_stale: 'A newer revision was sent.', store_error: 'The record could not be written.',
});
export const CLOSED_WORDS = Object.freeze({
  project_archived: 'The study is archived.', venture_unlinked: 'The study is no longer linked to this venture.', venture_deleted: 'The venture was deleted.',
  request_withdrawn: 'The request was withdrawn.', request_answered: 'The request was already answered.',
});
export function reminderWords(c, zone) {
  const r = c.reminder;
  if (!r) return 'Not recorded';
  if (r.stopped) return `Stopped: ${r.stopped}`;
  if (r.policy === 'none') return 'None, because it has no due time';
  const next = when(r.next_at, zone);
  return `One per day, not in quiet hours${next ? `. Next: ${next}` : ''}`;
}

/** Why an action is off, in words. Any code still turns the action off, known here or not. */
export function blockedWords(code, c) {
  const d = c.decision;
  switch (code) {
    case 'changed_while_reading': return 'The evidence changed while you were reading. Review the new changes first.';
    case 'recorded_unseen': return 'This is already recorded. Show the case again first.';
    case 'case_revision_stale': return 'A newer revision was sent. Review the new changes first.';
    case 'already_decided': return d ? `Already decided by ${d.by_you ? 'you' : d.by_name || 'someone else'}${when(d.at, c.time_zone) ? ` on ${when(d.at, c.time_zone)}` : ''}. One decision is kept for each revision.` : 'Already decided.';
    case 'case_reassigned': return 'You are no longer the reviewer.';
    case 'case_evidence_changed': return 'The file changed after it was sent, so it cannot be accepted. You can still return it.';
    case 'case_closed': return `This case is closed. ${CLOSED_WORDS[c.closed] ?? ''}`.trim();
    case 'not_the_reviewer': return 'Only the named reviewer can do this.';
    case 'reviewer_not_recorded': return 'The reviewer is no longer recorded. Send the case again to name someone.';
    case 'support_read_only': return 'Support sessions cannot act on a case.';
    case 'reviewer_not_allowed': case 'no_other_reviewer': return `No other reviewer on ${c.venture.name || 'this venture'} may see this case.`;
    default: return 'This is not available now.';
  }
}
/** The code that turns an action off, or null. A page that knows of a newer revision turns all three off; a decided one keeps its own reason. */
export function blockOf(action, c, newer) {
  if (newer && !settled(c)) return 'changed_while_reading';
  if (c.actions[action]) return c.actions[action];
  return action === 'reassign' && !c.reassign_to.length ? 'no_other_reviewer' : null;
}

/**
 * How the reader knew the earlier revision: `notified` (a notification's link), `saw` (it was on their screen), `sent`
 * (it is the one they were sent) or `since` (none of these can be said). `readBefore` is their read record before this visit.
 */
export function changeHow(c, { rev, state, readBefore }) {
  const from = c.change?.from;
  if (c.as === 'reviewer' && rev === from && !state?.fresh && !state?.from) return 'notified';
  if (state?.fresh || (readBefore != null && readBefore === from)) return 'saw';
  return c.as === 'reviewer' && from === c.sent_revision ? 'sent' : 'since';
}
export const CHANGE_WORDS = Object.freeze({ notified: 'The notification pointed at', saw: 'You last saw', sent: 'It was sent to you at', since: 'This changed since' });

/** Whether to stop at "the case has moved on": an old link to a case that no longer waits on the reader. */
export const movedOn = (c, rev) => Boolean(rev && c.as !== 'former' && rev < c.revision && !waitsOn(c)?.you);
export const movedWords = (c, rev) => `This link pointed at revision ${rev}. The case is now at revision ${c.revision}, ${waitsOn(c) ? `waiting on ${waitsOn(c).name || 'someone else'}` : 'and waits on nobody'}. You are seeing the current case, as far as you may see it.`;

/** A refused or lost write, as the page answers it. */
export function failureOf(error) {
  if (!Number.isFinite(error?.status) || error.status >= 500) return { kind: 'lost' };
  if (error.code === 'already_decided') return { kind: 'raced', decision: error.data?.decision ?? null };
  if (error.code === 'case_revision_stale') return { kind: 'stale', latest: error.data?.latest_revision ?? null };
  if (['case_reassigned', 'case_closed', 'case_access_ended', 'case_not_found', 'effect_confirmed'].includes(error.code) || [403, 404].includes(error.status)) return { kind: 'reload' };
  return { kind: 'refused', message: error.message || 'The request was refused.' };
}

/* ------------------------------------------------------------------ sending */

export const SOURCE_WORDS = Object.freeze({
  venture_not_linked: 'Link this study to a venture before you send its shortlist.',
  venture_not_readable: 'You cannot open the linked venture now, so nobody on it can be named.',
  shortlist_empty: 'Mark at least one entry as Shortlisted first.',
  shortlist_too_long: 'A review holds up to 100 shortlisted entries. Set some aside first.',
  project_archived: 'This study is archived, so its shortlist cannot be sent.',
  request_closed: 'This request is already answered or withdrawn.',
  file_already_matched: 'This file already answers a request.',
  file_not_found: 'This file is no longer in the data room.',
  effect_pending: 'The last decision is still taking effect. Send again once it has.',
  support_read_only: 'Support sessions cannot send a case.',
});
/** The line on the sender's own page, from the separate record of the review. */
export function reviewWords(source) {
  const zone = source.time_zone, r = source.review;
  if (r) return `Revision ${r.revision} ${r.outcome} by ${r.by_name || 'the reviewer'}${zonedClock(r.recorded_at, zone) ? `, ${zonedClock(r.recorded_at, zone).day}` : ''}`;
  return null;
}
export function waitingLine(source) {
  const c = source.case;
  if (!c || (source.review && source.review.revision >= c.revision)) return null;
  return c.decided ? `Revision ${c.revision} is decided. The decision has not reached this page yet.` : c.waiting_on ? `Revision ${c.revision} is waiting on ${c.waiting_on}.` : `Revision ${c.revision} was sent. It waits on nobody now.`;
}
