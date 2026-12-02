// D8989 part 2 (#8989, canvas `Wellness Member Home Facilitator Sessions`): the facilitator's Group sessions tab and
// one session. The rules are pure functions; the page and the route module are pinned by their source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STATE, cancelRefusal, cancelledByLine, canCancel, checkForm, cutoffLine, emptyForm, noticeText, pageState,
  scheduleRefusal, seatLine, seatSquares, seatTotals, similarForm, splitSessions, zonedToIso,
} from '../src/pages/wellbeing/facilitatorSessionsModel.js';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-11-29T10:00:00Z');
const OPTIONS = {
  support_types: [{ key: 'mindfulness', label: 'Mindfulness and grounding' }],
  languages: ['en', 'pt'], timezones: ['Europe/Lisbon'],
  limits: { title: [3, 120], description: 2000, duration: [15, 240], capacity: [2, 50], cancellationHours: [0, 168], leadMinutes: 60, horizonDays: 365 },
};
const session = (over = {}) => ({
  uid: 'u1', title: 'Grounding circle', state: 'open', capacity: 8, seats_left: 5, timezone: 'Europe/Lisbon',
  starts_at: '2026-12-02T18:00:00.000Z', ends_at: '2026-12-02T19:00:00.000Z', duration_minutes: 60, language: 'en',
  support_type: { key: 'mindfulness', label: 'Mindfulness and grounding' }, description: 'Slow breathing.',
  cancellation: { hours: 24, cutoff_at: '2026-12-01T18:00:00.000Z', rule: 'r' }, cancelled: null, ...over,
});

test('states split into Upcoming, Past and Cancelled by the Worker’s own state, in reading order', () => {
  const a = session({ uid: 'a', starts_at: '2026-12-09T18:00:00.000Z' });
  const b = session({ uid: 'b', state: 'full', seats_left: 0 });
  const c = session({ uid: 'c', state: 'facilitator_unavailable' });
  const p1 = session({ uid: 'p1', state: 'started', starts_at: '2026-11-20T18:00:00.000Z' });
  const p2 = session({ uid: 'p2', state: 'started', starts_at: '2026-11-25T18:00:00.000Z' });
  const x = session({ uid: 'x', state: 'cancelled', cancelled: { at: '2026-11-16T09:12:00Z', reason: 'Unwell.' } });
  const odd = session({ uid: 'odd', state: 'something_new' });
  const split = splitSessions([a, p1, x, b, odd, p2, c]);
  assert.deepEqual(new Set(split.upcoming.slice(0, 2).map((s) => s.uid)), new Set(['b', 'c']));
  assert.equal(split.upcoming.at(-1).uid, 'a', 'upcoming soonest first');
  assert.deepEqual(split.past.map((s) => s.uid), ['p2', 'p1'], 'past most recent first');
  assert.deepEqual(split.cancelled.map((s) => s.uid), ['x']);
  assert.ok(![...split.upcoming, ...split.past, ...split.cancelled].some((s) => s.uid === 'odd'), 'an unknown state lands in no tab');
  assert.deepEqual(Object.fromEntries(Object.entries(STATE).map(([k, v]) => [k, `${v.glyph} ${v.word}`])), {
    open: '○ Open', full: '● Full', facilitator_unavailable: '! Not taking bookings', started: '◷ Started · past', cancelled: '✕ Cancelled',
  });
});

test('seats read as counts, a measured 0 stays 0, and cancelled sessions say what was held', () => {
  assert.equal(seatLine(session()), '3 of 8 reserved · 5 open');
  assert.equal(seatLine(session({ state: 'full', seats_left: 0 })), '8 of 8 reserved · Full');
  assert.equal(seatLine(session({ seats_left: 8 })), '0 of 8 reserved · 8 open');
  assert.equal(seatLine(session({ state: 'cancelled', seats_left: 4 })), '4 held when cancelled');
  assert.equal(seatLine({ capacity: 8 }), null, 'no seat count is not a zero');
  assert.deepEqual(seatSquares(session({ capacity: 3, seats_left: 1 })), [true, true, false]);
  assert.equal(seatSquares(session({ capacity: 20, seats_left: 1 })), null, 'more than 12 seats: the count alone');
  assert.deepEqual(seatTotals([session(), session({ capacity: 12, seats_left: 12 })]), { reserved: 3, capacity: 20 });
  assert.equal(cutoffLine(session(), 'Europe/Lisbon'), 'Tue 1 Dec · 18:00 · 24 hours before');
});

test('who cancelled reads You or Axal HQ, and a session cancelled before the record existed reads nothing', () => {
  assert.equal(cancelledByLine(session({ state: 'cancelled', cancelled_by: 'facilitator' })), 'You');
  assert.equal(cancelledByLine(session({ state: 'cancelled', cancelled_by: 'hq' })), 'Axal HQ');
  assert.equal(cancelledByLine(session({ state: 'cancelled', cancelled_by: null })), null);
  assert.equal(cancelledByLine(session({ cancelled_by: 'hq' })), null, 'only a cancelled session has a canceller');
});

test('Cancel is offered only before the start, on a scheduled session', () => {
  assert.equal(canCancel(session()), true);
  assert.equal(canCancel(session({ state: 'full' })), true);
  assert.equal(canCancel(session({ state: 'facilitator_unavailable' })), true);
  assert.equal(canCancel(session({ state: 'started' })), false);
  assert.equal(canCancel(session({ state: 'cancelled' })), false);
});

test('the schedule form checks every field at once against the Worker’s limits, in the Worker’s words', () => {
  const bad = checkForm({ support_type: 'coaching', title: 'Br', date: '2026-11-29', time: '10:30', timezone: 'Europe/Lisbon', language: 'en', duration_minutes: '300', capacity: '60', cancellation_hours: '200' }, OPTIONS, NOW);
  assert.deepEqual(bad.errors, {
    support_type: 'Choose the kind of support this session gives.',
    title: 'A title is 3 to 120 characters.',
    start: 'A session starts at least 60 minutes and at most 365 days from now.',
    duration_minutes: 'A session lasts 15 to 240 minutes.',
    capacity: 'A group has 2 to 50 seats.',
    cancellation_hours: 'Members may cancel up to 0 to 168 hours before.',
  });
  const ok = checkForm({ support_type: 'mindfulness', title: ' Breath before the week ', description: '', date: '2026-12-13', time: '10:00', timezone: 'Europe/Lisbon', language: 'en', duration_minutes: '45', capacity: '12', cancellation_hours: '24' }, OPTIONS, NOW);
  assert.deepEqual(ok.body, {
    support_type: 'mindfulness', title: 'Breath before the week', description: null, language: 'en', timezone: 'Europe/Lisbon',
    starts_at: '2026-12-13T10:00:00.000Z', duration_minutes: 45, capacity: 12, cancellation_hours: 24, price_cents: 0,
  });
  // The edges are the Worker's: exactly 60 minutes ahead is allowed, 2 and 50 seats are allowed, 0 hours is allowed.
  const edge = checkForm({ ...emptyForm(OPTIONS), title: 'abc', date: '2026-11-29', time: '11:00', timezone: 'UTC', capacity: '2', cancellation_hours: '0', duration_minutes: '15' }, OPTIONS, NOW);
  assert.equal(edge.errors, undefined, JSON.stringify(edge.errors));
  assert.equal(checkForm({ ...emptyForm(OPTIONS), title: 'abc', date: '2026-11-29', time: '10:59', timezone: 'UTC' }, OPTIONS, NOW).errors.start !== undefined, true);
  assert.equal(checkForm({ ...emptyForm(OPTIONS), title: 'abc', date: '2026-12-13', time: '10:00', capacity: '51' }, OPTIONS, NOW).errors.capacity, 'A group has 2 to 50 seats.');
  assert.equal(checkForm({ ...emptyForm({}), title: 'abc', date: '2026-12-13', time: '10:00', timezone: 'UTC', language: 'en' }, {}, NOW).errors.support_type,
    'Your profile lists no kind of support a group session can give.');
});

test('the start is the wall-clock time in the chosen zone, daylight saving included', () => {
  assert.equal(zonedToIso('2026-12-13', '10:00', 'Europe/Lisbon'), '2026-12-13T10:00:00.000Z');
  assert.equal(zonedToIso('2026-07-01', '10:00', 'Europe/Lisbon'), '2026-07-01T09:00:00.000Z');
  assert.equal(zonedToIso('2026-07-01', '10:00', 'America/New_York'), '2026-07-01T14:00:00.000Z');
  assert.equal(zonedToIso('2026-12-13', '', 'Europe/Lisbon'), null);
});

test('a similar session is the same session one week on, or with no date when that is already too soon', () => {
  const f = similarForm(session(), OPTIONS, NOW);
  assert.deepEqual(f, {
    support_type: 'mindfulness', title: 'Grounding circle', description: 'Slow breathing.', language: 'en', timezone: 'Europe/Lisbon',
    date: '2026-12-09', time: '18:00', duration_minutes: '60', capacity: '8', cancellation_hours: '24',
  });
  const old = similarForm(session({ starts_at: '2026-11-01T18:00:00.000Z' }), OPTIONS, NOW);
  assert.equal(old.date, '');
  assert.equal(old.time, '18:00');
});

test('the cancellation notice is word for word what the Worker sends: the session’s zone, named', () => {
  assert.equal(noticeText(session(), ' I have lost my voice this week. '), 'Grounding circle, Wed 2 Dec, 18:00 (Europe/Lisbon). I have lost my voice this week.');
  assert.equal(noticeText(session({ timezone: 'Not/AZone' }), 'x'), 'Grounding circle, Wed 2 Dec, 18:00 (UTC). x');
  // The Worker's own label, read from its source, uses the same shape.
  const worker = readFileSync(new URL('../../cloudflare-worker/src/routes/wellbeing_group_sessions.ts', import.meta.url), 'utf8');
  assert.match(worker, /return `\$\{v\('weekday'\)\} \$\{v\('day'\)\} \$\{v\('month'\)\}, \$\{v\('hour'\)\}:\$\{v\('minute'\)\} \(\$\{zone\}\)`;/);
  assert.match(worker, /body: `\$\{s\.title\}, \$\{when\}\. \$\{reason\}`/);
});

test('refusals say what happened, and that nothing changed', () => {
  const err = (code, message) => ({ data: { error: code, message } });
  assert.deepEqual(scheduleRefusal(err('invalid_capacity', 'A group has 2 to 50 seats.')), { field: 'capacity', message: 'A group has 2 to 50 seats.' });
  assert.deepEqual(scheduleRefusal(err('support_type_outside_practice', 'A session must be within the kinds of support your profile lists.')).field, 'support_type');
  assert.equal(scheduleRefusal(err('expert_not_approved', 'Only an approved, listed expert can schedule group sessions.')).notListed, true);
  assert.match(scheduleRefusal(new Error('network')).message, /Nothing was saved and your entries are kept/);
  assert.deepEqual(cancelRefusal(err('reason_required', 'Say why, in a sentence members will read.')), { field: 'reason', message: 'Say why, in a sentence members will read.' });
  assert.match(cancelRefusal(err('session_cancelled')).message, /Nobody was told twice/);
  assert.match(cancelRefusal(err('session_started')).message, /can no longer be cancelled\. Nobody was told/);
  assert.match(cancelRefusal(err('group_session_not_found')).message, /No such session/);
  assert.match(cancelRefusal(new Error('offline')).message, /The session is unchanged and nobody was told\. Your reason is kept/);
});

test('page states: loading, no profile, a failed read, a confirmed empty, not listed', () => {
  assert.equal(pageState({ status: 'loading' }), 'loading');
  assert.equal(pageState({ status: 'missing' }), 'no_profile');
  assert.equal(pageState({ status: 'unreadable' }), 'unreadable');
  assert.equal(pageState({ status: 'ready', value: { eligible: true, sessions: [] } }), 'empty');
  assert.equal(pageState({ status: 'ready', value: { eligible: false, sessions: [] } }), 'not_listed_empty');
  assert.equal(pageState({ status: 'ready', value: { eligible: false, sessions: [session()] } }), 'not_listed');
  assert.equal(pageState({ status: 'ready', value: { eligible: true, sessions: [session()] } }), 'ready');
});

test('the routes, the tab strip and the page: same roles as My practice, attendees only on one session’s page', () => {
  const routes = src('routes/wellbeingGroupSessions.jsx');
  assert.match(routes, /<Route path="\/wellbeing\/practice\/group-sessions" element=\{guard\(\['admin', 'founder', 'partner', 'advisor'\], <FacilitatorGroupSessionsPage \/>\)\} \/>/);
  assert.match(routes, /<Route path="\/wellbeing\/practice\/group-sessions\/:uid" element=\{guard\(\['admin', 'founder', 'partner', 'advisor'\], <FacilitatorGroupSessionPage \/>\)\} \/>/);
  const app = src('App.jsx');
  assert.match(app, /<Route path="\/wellbeing\/practice" element=\{guard\(\['admin', 'founder', 'partner', 'advisor'\], <ExpertEditorPage \/>\)\} \/>/, 'the same roles as My practice');
  const tabs = src('pages/wellbeing/PracticeTabs.jsx');
  assert.match(tabs, /aria-current=\{t\.key === current \? 'page' : undefined\}/);
  assert.match(tabs, /to: '\/wellbeing\/practice\/group-sessions'/);
  assert.match(src('pages/ExpertEditorPage.jsx'), /\{ready && <PracticeTabs current="practice" \/>\}/);
  const page = src('pages/wellbeing/FacilitatorGroupSessions.jsx');
  const list = page.slice(page.indexOf('export function FacilitatorGroupSessionsPage'), page.indexOf('function Field('));
  assert.doesNotMatch(list, /attendees|\.email/, 'the list carries counts, never who reserved');
  const detail = page.slice(page.indexOf('export function FacilitatorGroupSessionPage'));
  assert.match(detail, /\{canCancel\(s\) && \(/, 'Cancel is offered only while canCancel holds');
  assert.match(detail, /a\.name \|\| <NotRecorded reason="No name on record" \/>/);
  assert.match(page, /wellbeingGroupSessionsApi\.cancelSession\(session\.uid, reason\.trim\(\)\)/);
  assert.match(page, /wellbeingGroupSessionsApi\.schedule\(checked\.body\)/);
  assert.match(page, /code === 'not_an_expert' \? 'missing' : 'unreadable'/);
  assert.doesNotMatch(page, /Eadwyn (suggests|recommends|advises)/);
});
