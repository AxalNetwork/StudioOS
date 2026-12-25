/**
 * D10633 (#10633, canvas NRD-01 to NRD-07) — the review cases' words and their pages' rules. The shapes copy what
 * `cloudflare-worker/src/routes/review_cases.ts` answers. Every person, venture and fund is made up, and the clock is
 * the list's own `as_of`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import CaseList from '../src/pages/inbox/cases/CaseList.jsx';
import CasePage from '../src/pages/inbox/cases/CasePage.jsx';
import InboxPage from '../src/pages/InboxPage.jsx';
import SourceReview from '../src/pages/inbox/cases/SendForReview.jsx';
import { SessionActionItems } from '../src/components/officehours/SessionFollowups.jsx';
import { api } from '../src/lib/api.js';
import { reviewCasesApi } from '../src/lib/api/reviewCases.js';
import {
  blockOf, blockedWords, caseHref, caseView, changedCount, dueOf, effectSentence, failureOf, filterRows, groupRows, zonedClock, itemWords, listHref, listView, movedOn,
  recordChips, reminderWords, revOf, reviewWords, rowLine, showOf, sourceView, waitingLine, waitingWords,
} from '../src/pages/inbox/cases/caseRead.js';
import { installDocument } from './_contracts_dom.mjs';

const h = React.createElement;
const ZONE = 'Europe/Berlin';
// Tuesday 20 October 2026, 12:00 in Berlin.
const NOW = Date.parse('2026-10-20T10:00:00Z');
const RECORDS = (over = {}) => ({ delivered: { state: 'done', at: '2026-10-19T07:02:00Z', times: 1 }, read: { state: 'none', at: null, revision: null }, assigned: { state: 'done', at: '2026-10-19T07:00:00Z', name: 'Reviewer A', you: true },
  decided: { state: 'none', at: null, kind: null, by_you: false }, effect: { state: 'none', at: null, code: null }, ...over });
const ROW = (over = {}) => ({ uid: 'case1', as: 'reviewer', kind: 'shortlist', title: 'Round A', venture: { id: 'v1', name: 'Venture A' }, sender_name: 'Founder A', reviewer_name: 'Reviewer A', revision: 4, sent_revision: 3, changed: true,
  due_at: '2026-10-19T08:00:00Z', waiting_on: { you: true, name: 'Reviewer A' }, waiting_next: 'Founder A', from_follow_up_on: null, records: RECORDS(), decision: null, ...over });
const ITEM = (key, name, reason = null) => ({ key, name, reason, stamp: null });
const CASE = (over = {}) => ({ ...ROW({ records: RECORDS({ read: { state: 'done', at: '2026-10-19T07:40:00Z', revision: 4 } }) }), correlation_id: 'corr-0001', time_zone: ZONE, reminder: { policy: 'daily', next_at: null, stopped: null }, items: [ITEM('a', 'Fund A', 'Leads'), ITEM('c', 'Fund C')],
  change: { from: 3, to: 4, added: [ITEM('c', 'Fund C')], removed: [ITEM('d', 'Fund D', 'Early')], changed: [], same: 1 }, closed: null, reassigned: null, decision: null, assignment_uid: 'as1',
  actions: { accept: null, return: null, reassign: null, retry_effect: 'not_decided' }, reassign_to: [{ user_id: 9, name: 'Reviewer B' }], ...over });
const DECIDED = (kind, effect, over = {}) => CASE({ change: null, decision: { uid: 'dec1', kind, revision: 4, reason: kind === 'return' ? 'Two are undated.' : null, at: '2026-10-20T09:14:00Z', by_name: 'Reviewer A', by_you: true },
  records: RECORDS({ read: { state: 'done', at: '2026-10-19T07:40:00Z', revision: 4 }, decided: { state: 'done', at: '2026-10-20T09:14:00Z', kind, by_you: true }, effect: { state: effect, at: null, code: effect === 'failed' ? 'project_archived' : null } }),
  actions: { accept: 'already_decided', return: 'already_decided', reassign: 'already_decided', retry_effect: null }, ...over });
const LIST = (over = {}) => ({ as_of: '2026-10-20T10:00:00Z', time_zone: ZONE, quiet: { start: '22:00', end: '08:00', time_zone: ZONE }, mine: [ROW()], others: [], access_ended: 0, next_reminder: null, ...over });
const refusal = (status, code, data = {}) => Object.assign(new Error('Refused.'), { status, code, data });

/* ------------------------------------------------------------------ mounting */

const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] ?? {};
async function mount(t, element, url, stubs = {}, { phone = false, state } = {}) {
  const restore = installDocument('', { focus: true });
  const media = [globalThis.matchMedia, globalThis.window?.matchMedia];
  const small = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  if (phone) { globalThis.matchMedia = small; if (globalThis.window) globalThis.window.matchMedia = small; }
  const real = { ...reviewCasesApi };
  Object.assign(reviewCasesApi, { readReviewCase: async (_uid, body) => ({ read: { at: '2026-10-20T10:00:00Z', revision: body.revision } }), ...stubs });
  const onFocus = new Set();
  globalThis.addEventListener = (type, fn) => { if (type === 'focus') onFocus.add(fn); };
  globalThis.removeEventListener = (type, fn) => { if (type === 'focus') onFocus.delete(fn); };
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  let where = '';
  const Where = () => { const l = useLocation(); where = l.pathname + l.search; return null; };
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [state ? { pathname: url.split('?')[0], search: `?${url.split('?')[1]}`, state } : url] }, h(Where), h(Routes, null, h(Route, { path: '*', element })))); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(box); };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => { setImmediate(r); }); }); };
  const all = (id) => nodes().filter((n) => propsOf(n)['data-testid'] === id);
  const ui = { all, flush, text: () => textOf(box), at: () => where, has: (id) => all(id).length > 0, textOf: (id) => textOf(all(id)[0]), props: (id) => propsOf(all(id)[0]), node: (id) => all(id)[0],
    link: (words) => { const n = nodes().find((x) => x.tagName === 'A' && textOf(x) === words); return n && propsOf(n); }, nodes, propsOf,
    press: async (id) => { const n = typeof id === 'string' ? all(id)[0] : id; assert.ok(n, `missing ${id}`); await act(async () => { propsOf(n).onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: n }); }); await flush(); },
    button: async (words) => { const n = nodes().find((x) => x.tagName === 'BUTTON' && textOf(x).replace(/\u00a0/g, ' ').trim() === words); assert.ok(n, `missing button ${words}`); await ui.press(n); },
    type: async (id, value) => { await act(async () => { propsOf(all(id)[0]).onChange({ target: { value } }); }); await flush(); } };
  /** The window comes back into view: the page checks for something newer. */
  ui.lookAgain = async () => { await act(async () => { for (const fn of [...onFocus]) fn(); }); await flush(); };
  let closed = false;
  ui.close = async () => { if (closed) return; closed = true; await act(async () => root.unmount()); Object.assign(reviewCasesApi, real); globalThis.matchMedia = media[0]; if (globalThis.window) globalThis.window.matchMedia = media[1]; restore(); };
  t.after(ui.close);
  await flush();
  return ui;
}
const caseAt = (rev = 3) => h(CasePage, { uid: 'case1', rev });
const opened = (value) => ({ openReviewCase: async () => ({ case: value }) });

/* ------------------------------------------------------------------ the words */

test('the five records are read one by one: one never stands in for another', () => {
  const words = (r) => Object.fromEntries(Object.entries(recordChips(r, ZONE)).map(([k, v]) => [k, v.words]));
  assert.deepEqual(words(ROW()), { delivered: 'Delivered', read: 'Not read', assigned: 'You', decided: 'Not decided', effect: 'No effect yet' });
  assert.deepEqual(words(DECIDED('accept', 'pending')), { delivered: 'Delivered', read: 'Read', assigned: 'You', decided: 'Decided · Accept', effect: 'Effect pending' });
  assert.equal(words(DECIDED('return', 'failed')).effect, 'Not applied');
  assert.equal(words(ROW({ records: RECORDS({ delivered: { state: 'done', at: null, times: 2 } }) })).delivered, 'Delivered 2 times');
  // A notice that was turned off is not a failure.
  const off = recordChips(ROW({ records: RECORDS({ delivered: { state: 'off', at: null, times: 0 } }) }), ZONE).delivered;
  assert.deepEqual([off.words, off.tone], ['Turned off by you', 'unrecorded']);
  // Read at an earlier revision is not read at this one.
  assert.equal(words(ROW({ records: RECORDS({ read: { state: 'done', at: null, revision: 3 } }) })).read, 'Read r3');
});

test('a due time is one instant: the zone moves the words, never how overdue it is', () => {
  const row = ROW({ due_at: '2026-10-20T22:30:00Z' });
  assert.deepEqual([dueOf(row, NOW, 'UTC').bucket, dueOf(row, NOW, ZONE).bucket], ['today', 'week']);
  assert.equal(dueOf(row, NOW, ZONE).label, 'Wed 00:30');
  for (const zone of ['UTC', ZONE, 'Pacific/Auckland']) assert.equal(dueOf(ROW(), NOW, zone).label, 'Overdue 1 d');
  assert.equal(dueOf(ROW({ due_at: '2026-10-20T07:00:00Z' }), NOW, ZONE).label, 'Overdue 3 h');
  // The clocks go back on 25 October 2026 in Berlin: both sides of it keep their own offset.
  assert.deepEqual([zonedClock('2026-10-24T10:00:00Z', ZONE).time, zonedClock('2026-10-25T10:00:00Z', ZONE).time], ['12:00', '11:00']);
  assert.equal(dueOf(ROW({ due_at: '2026-10-25T22:30:00Z' }), NOW, ZONE).bucket, 'week');
  assert.equal(dueOf(ROW({ due_at: '2026-10-25T23:30:00Z' }), NOW, ZONE).bucket, 'later');
  assert.equal(zonedClock('2026-10-20T10:00:00Z', 'Not/AZone').time, '10:00');
  // A decided case, or one that waits on nobody, is not overdue.
  assert.equal(dueOf(DECIDED('return', 'confirmed'), NOW, ZONE).bucket, 'settled');
  assert.equal(dueOf(ROW({ waiting_on: null }), NOW, ZONE).bucket, 'settled');
});

test('cases are grouped by venture and sorted overdue, today, this week, later; no due time is last', () => {
  const rows = [ROW({ uid: 'none', due_at: null }), ROW({ uid: 'later', due_at: '2026-11-20T09:00:00Z' }), ROW({ uid: 'week', due_at: '2026-10-23T10:00:00Z', kind: 'diligence' }), ROW({ uid: 'today', due_at: '2026-10-20T16:00:00Z' }),
    ROW({ uid: 'other', venture: { id: 'v2', name: 'Venture B' }, due_at: '2026-10-18T10:00:00Z' })];
  const groups = groupRows(rows, NOW, ZONE);
  assert.deepEqual(groups.map((g) => [g.name, g.rows.map((e) => e.row.uid)]), [['Venture B', ['other']], ['Venture A', ['today', 'week', 'later', 'none']]]);
  assert.deepEqual(filterRows(rows, ['diligence'], NOW, ZONE).map((r) => r.uid), ['week']);
  assert.deepEqual(filterRows(rows, ['overdue'], NOW, ZONE).map((r) => r.uid), ['other']);
  assert.equal(filterRows(rows, ['shortlist', 'diligence'], NOW, ZONE).length, 5);
  assert.deepEqual(showOf('overdue,evil,overdue'), ['overdue']);
});

test('an empty or malformed answer is Unavailable, never an empty list or an open case', () => {
  for (const value of [{}, null, { mine: [] }, LIST({ as_of: null }), LIST({ mine: [{}] }), LIST({ mine: [ROW({ records: null })] }), LIST({ mine: [ROW({ due_at: 'soon' })] }), LIST({ others: [ROW({ records: RECORDS({ effect: { state: 'maybe' } }) })] })]) assert.equal(listView({ status: 'ok', value }).state, 'unavailable');
  assert.equal(listView({ status: 'failed' }).state, 'unavailable');
  assert.equal(listView({ status: 'ok', value: LIST({ mine: [] }) }).state, 'value');
  for (const over of [{ items: null }, { actions: null }, { revision: null }, { reassign_to: null }, { change: { added: [] } }]) assert.equal(caseView({ status: 'ok', value: { case: CASE(over) } }).state, 'unavailable');
  assert.deepEqual([500, undefined, 404].map((s) => caseView({ status: 'failed', error: refusal(s) }).state), ['unavailable', 'unavailable', 'gone']);
  assert.equal(caseView({ status: 'failed', error: refusal(403, 'case_access_ended') }).state, 'ended');
  assert.equal(sourceView({ status: 'ok', value: {} }).state, 'unavailable');
  assert.equal(sourceView({ status: 'failed', error: refusal(404, 'source_not_found') }).state, 'gone');
  assert.equal(sourceView({ status: 'failed', error: refusal(409, 'venture_not_linked') }).source.blocked, 'venture_not_linked');
});

test('addresses: plain /inbox stays the notifications, and a bad revision is ignored', () => {
  assert.deepEqual([listHref('all'), listHref('mine', 'case1', ['overdue']), caseHref('case1', 3), caseHref('case1')], ['/inbox', '/inbox?view=mine&at=case1&show=overdue', '/inbox?case=case1&rev=3', '/inbox?case=case1']);
  assert.deepEqual(['3', '0', '-1', '1.5', 'x', null].map(revOf), [3, null, null, null, null, null]);
});

test('an accepted case waits for its result, not for the person who accepted it', () => {
  assert.deepEqual(waitingWords(DECIDED('accept', 'pending'), ZONE), { who: 'Its result', then: 'you accepted it 20 Oct' });
  assert.deepEqual(waitingWords(ROW(), ZONE), { who: 'You', then: 'then Founder A' });
  assert.match(rowLine(DECIDED('accept', 'pending')), /result is not confirmed yet/);
  assert.match(rowLine(ROW({ records: RECORDS({ delivered: { state: 'failed', at: null, times: 0 } }) })), /The case has not moved/);
  assert.match(rowLine(ROW({ from_follow_up_on: '2026-10-12' })), /^From a meeting follow-up on 12 Oct 2026\. Opens the case, not the meeting\.$/);
  assert.equal(movedOn(CASE({ waiting_on: { you: false, name: 'Founder A' } }), 3), true);
  assert.equal(movedOn(CASE(), 3), false);
  assert.equal(movedOn(CASE({ waiting_on: null }), 4), false);
});

test('a decision that was not applied waits for a person to retry it, in a wide row and on a phone', async (t) => {
  assert.equal(waitingWords(DECIDED('accept', 'failed'), ZONE).who, 'You, to retry');
  assert.equal(waitingWords(DECIDED('return', 'failed', { waiting_on: { you: false, name: 'Founder A' } }), ZONE).who, 'You, to retry');
  // Nobody can apply it while its source is closed.
  assert.equal(waitingWords(DECIDED('accept', 'failed', { waiting_on: null }), ZONE).who, 'A retry');
  for (const [effect, words] of [['failed', /waiting on you, to retry/], ['pending', /waiting for its result/]]) {
    const ui = await mount(t, h(CaseList, { view: 'mine' }), '/inbox?view=mine', { listReviewCases: async () => LIST({ mine: [DECIDED('accept', effect)] }) }, { phone: true });
    assert.match(ui.textOf('case-row-case1'), words);
    await ui.close();
  }
  const page = await mount(t, caseAt(4), '/inbox?case=case1&rev=4', opened(DECIDED('accept', 'failed')));
  assert.match(page.textOf('case-responsibility'), /Waiting nextYou, to retry/);
});

test('a replaced reviewer never reads someone else’s decision as their own', () => {
  const by = (by_you) => recordChips(DECIDED('return', 'confirmed', { as: 'former', records: RECORDS({ decided: { state: 'done', at: '2026-10-20T09:14:00Z', kind: 'return', by_you } }) }), ZONE).decided.words;
  assert.deepEqual([by(false), by(true)], ['Not decided by you', 'Decided · Return']);
});

test('effects, blocked actions, reminders and refusals say why in words', () => {
  assert.equal(effectSentence(DECIDED('accept', 'confirmed')), 'Accepted shortlist delivered to Founder A.');
  assert.equal(effectSentence(DECIDED('accept', 'confirmed', { kind: 'diligence' })), 'The file now answers the request.');
  assert.equal(effectSentence(DECIDED('return', 'failed')), 'It was not applied. The study is archived. The decision stays recorded.');
  assert.equal(blockOf('accept', CASE(), true), 'changed_while_reading');
  assert.match(blockedWords(blockOf('reassign', CASE({ reassign_to: [] }), false), CASE()), /No other reviewer on Venture A/);
  assert.match(blockedWords('already_decided', DECIDED('accept', 'pending')), /Already decided by you on 20 Oct 2026, 11:14/);
  // A code the page does not know still turns the action off.
  assert.equal(blockOf('return', CASE({ actions: { return: 'something_new' } }), false), 'something_new');
  assert.ok(blockedWords('something_new', CASE()));
  assert.equal(reminderWords(DECIDED('accept', 'confirmed', { reminder: { policy: 'daily', next_at: null, stopped: 'decided' } }), ZONE), 'Stopped: decided');
  assert.deepEqual([failureOf(new TypeError('x')).kind, failureOf(refusal(503)).kind, failureOf(refusal(409, 'already_decided', { decision: { kind: 'return' } })).kind, failureOf(refusal(409, 'case_revision_stale', { latest_revision: 5 })).latest, failureOf(refusal(409, 'case_reassigned')).kind, failureOf(refusal(400, 'reason_required')).kind], ['lost', 'lost', 'raced', 5, 'reload', 'refused']);
  const source = { case: { revision: 5, waiting_on: 'Reviewer A', decided: false }, review: { revision: 4, outcome: 'returned', by_name: 'Reviewer A', recorded_at: '2026-10-19T23:00:00Z' }, time_zone: ZONE };
  assert.deepEqual([reviewWords(source), waitingLine(source)], ['Revision 4 returned by Reviewer A, 20 Oct 2026', 'Revision 5 is waiting on Reviewer A.']);
  assert.equal(waitingLine({ ...source, case: { ...source.case, waiting_on: null } }), 'Revision 5 was sent. It waits on nobody now.');
  // A request's stamp is its due day and a file's marks its stored copy; neither is printed bare.
  assert.deepEqual([['request', null, '2026-10-30'], ['file', 'PDF, 2 KB', 'e90fe6b54266'], ['fund:a', 'Leads', null]].map(([key, reason, stamp]) => itemWords({ key, name: 'x', reason, stamp })),
    ['Due 30 Oct 2026', 'PDF, 2 KB · copy e90fe6b54266', 'Leads']);
  assert.equal(changedCount(LIST(), LIST()), 0);
  assert.equal(changedCount(LIST(), LIST({ mine: [], others: [ROW()] })), 1);
});

/* ------------------------------------------------------------------ the list */

test('the inbox picks its page by the query, and no case is read on the plain address', async (t) => {
  let reads = 0;
  const real = [api.listNotifications, api.notificationsUnreadCount];
  api.listNotifications = async () => ({ notifications: [] }); api.notificationsUnreadCount = async () => ({ count: 0 });
  t.after(() => { [api.listNotifications, api.notificationsUnreadCount] = real; });
  const ui = await mount(t, h(InboxPage), '/inbox', { listReviewCases: async () => { reads += 1; return LIST(); }, ...opened(CASE()) });
  assert.ok(ui.has('inbox-status') && ui.has('inbox-views'));
  assert.equal(reads, 0);
});

test('list: a failed or wrongly shaped read says so and offers Try again; an empty one says what will appear', async (t) => {
  const answers = [async () => { throw refusal(503); }, async () => ({}), async () => LIST({ mine: [], access_ended: 2 })];
  const ui = await mount(t, h(CaseList, { view: 'mine' }), '/inbox?view=mine', { listReviewCases: () => answers.shift()() });
  for (let i = 0; i < 2; i += 1) {
    assert.match(ui.textOf('case-list-unavailable'), /could not be read\. That is not a sign that nothing is waiting/);
    assert.ok(!ui.has('case-list-empty'));
    await ui.button('↻ Try again');
  }
  assert.match(ui.textOf('case-list-empty'), /Nothing is waiting on you\./);
  assert.equal(ui.link('See cases assigned to others').href, '/inbox?view=others');
  assert.match(ui.textOf('case-access-ended'), /You no longer have access to 2 cases\./);
});

test('list: each row is one link to the case at the revision last seen, with its due time, party and four records', async (t) => {
  const ui = await mount(t, h(CaseList, { view: 'mine' }), '/inbox?view=mine&at=case1', { listReviewCases: async () => LIST({ mine: [ROW(), ROW({ uid: 'case2', title: 'Cap table', due_at: null, changed: false })] }) });
  const row = ui.textOf('case-row-case1');
  for (const words of ['Shortlist review · Round A', 'Overdue 1 d', 'Due 19 Oct 2026, 10:00', 'then Founder A', 'Changed since sent', 'Sent at r3', 'Delivered', 'Not read', 'Not decided', 'No effect yet']) assert.ok(row.includes(words), words);
  assert.match(ui.textOf('case-row-case2'), /Due time not recorded/);
  assert.equal(ui.nodes().find((n) => ui.propsOf(n)['data-case-open'] === 'case1') && ui.propsOf(ui.nodes().find((n) => ui.propsOf(n)['data-case-open'] === 'case1')).href, '/inbox?case=case1&rev=3');
  assert.match(ui.textOf('case-back'), /Back at Round A, 1 of 2/);
  assert.match(ui.textOf('case-reminders'), /quiet hours, 22:00 to 08:00\. No reminder is scheduled now\./);
  await ui.press('case-filter-diligence');
  assert.ok(ui.has('case-list-filtered') && !ui.has('case-list-empty'), 'no match is not an empty inbox');
});

test('list: a newer list is counted and applied only on Refresh; a check that fails keeps the list', async (t) => {
  let next = async () => LIST();
  const ui = await mount(t, h(CaseList, { view: 'mine' }), '/inbox?view=mine', { listReviewCases: () => next() });
  await ui.lookAgain();
  assert.ok(!ui.has('case-list-stale'), 'the same list says nothing');
  next = async () => LIST({ as_of: '2026-10-20T10:05:00Z', mine: [ROW({ title: 'Round B' })] });
  await ui.lookAgain();
  assert.match(ui.textOf('case-list-stale'), /This list is from 12:00\. 1 case changed since then\./);
  assert.match(ui.textOf('case-row-case1'), /Round A/);
  await ui.button('Refresh the list');
  assert.match(ui.textOf('case-row-case1'), /Round B/);
  assert.ok(!ui.has('case-list-stale'));
  next = async () => { throw refusal(503); };
  await ui.lookAgain();
  assert.match(ui.textOf('case-list-stale'), /could not be checked since then/);
  assert.match(ui.textOf('case-row-case1'), /Round B/);
});

test('list: Refresh never brings an older answer back, nor lets a check from before it speak', async (t) => {
  let next = async () => LIST();
  const ui = await mount(t, h(CaseList, { view: 'mine' }), '/inbox?view=mine', { listReviewCases: () => next() });
  next = async () => LIST({ as_of: '2026-10-20T10:01:00Z' });
  await ui.lookAgain();
  next = async () => { throw refusal(503); };
  await ui.lookAgain();
  // The case leaves the list, and Refresh reads the list again.
  next = async () => LIST({ as_of: '2026-10-20T10:30:00Z', mine: [] });
  await ui.button('Refresh the list');
  assert.ok(ui.has('case-list-empty') && !ui.has('case-list-stale'), ui.text());
  // An answer read before the one on screen is not news.
  next = async () => LIST({ as_of: '2026-10-20T10:10:00Z' });
  await ui.lookAgain();
  assert.ok(!ui.has('case-list-stale'));
});

test('list: a check still running when the reader refreshes is dropped', async (t) => {
  let next = async () => LIST();
  const ui = await mount(t, h(CaseList, { view: 'mine' }), '/inbox?view=mine', { listReviewCases: () => next() });
  next = async () => { throw refusal(503); };
  await ui.lookAgain();
  let late;
  next = () => new Promise((_ok, no) => { late = no; });
  await ui.lookAgain();
  next = async () => LIST({ as_of: '2026-10-20T10:30:00Z' });
  await ui.button('Refresh the list');
  assert.ok(!ui.has('case-list-stale'));
  await act(async () => { late(refusal(503)); }); await ui.flush();
  assert.ok(!ui.has('case-list-stale'), 'the list was read after that check began');
});

/* ------------------------------------------------------------------ the case */

const LOST = async () => { throw new TypeError('offline'); };

test('case: a Return that got no answer is sent again from the sheet, with the words now in the box', async (t) => {
  const sent = [];
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(CASE()), decideReviewCase: async (_uid, body) => { sent.push(body); throw new TypeError('offline'); } });
  await ui.press('case-return');
  await ui.type('case-reason', 'Old reason');
  await ui.press('case-return-send');
  assert.match(ui.textOf('case-lost'), /Your words are still here\. Send them from here again\./);
  assert.ok(!ui.has('case-send-again'), 'one button sends');
  await ui.press('case-return-send');
  await ui.type('case-reason', 'Edited reason');
  await ui.press('case-return-send');
  assert.deepEqual(sent.map((b) => b.reason), ['Old reason', 'Old reason', 'Edited reason']);
  assert.equal(sent[0].request_id, sent[1].request_id);
  assert.notEqual(sent[2].request_id, sent[0].request_id);
});

test('case: a check that finds the decision clears the lost notice; someone else’s is named', async (t) => {
  let next = CASE();
  const stubs = { openReviewCase: async () => ({ case: next }), decideReviewCase: LOST };
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', stubs);
  await ui.press('case-accept');
  await ui.lookAgain();
  assert.ok(ui.has('case-lost'), 'still undecided: the notice stays');
  next = DECIDED('accept', 'confirmed');
  await ui.lookAgain();
  assert.match(ui.textOf('case-outcome'), /Decision recorded: accepted revision 4/);
  assert.ok(!ui.has('case-lost') && !ui.has('case-raced') && !ui.has('case-send-again'));
  await ui.close();

  next = CASE();
  const other = await mount(t, caseAt(), '/inbox?case=case1&rev=3', stubs);
  await other.press('case-return');
  await other.type('case-reason', 'Mine');
  await other.press('case-return-send');
  next = DECIDED('accept', 'confirmed', { decision: { uid: 'dec9', kind: 'accept', revision: 4, reason: null, at: '2026-10-20T08:12:00Z', by_name: 'Reviewer C', by_you: false } });
  await other.lookAgain();
  assert.ok(!other.has('case-return-sheet') && !other.has('case-lost'));
  assert.match(other.textOf('case-raced'), /Reviewer C decided first.*This one was not applied/);
  assert.doesNotMatch(other.textOf('case-raced'), /See their decision/);
  await other.close();

  // Reassigned while a reassignment got no answer.
  next = CASE({ as: 'sender' });
  const moved = await mount(t, caseAt(null), '/inbox?case=case1', { openReviewCase: async () => ({ case: next }), reassignReviewCase: LOST });
  await moved.press('case-reassign');
  await moved.type('case-reassign-to', '9');
  await moved.press('case-reassign-send');
  assert.ok(moved.has('case-lost'));
  next = CASE({ as: 'sender', assignment_uid: 'as2', reviewer_name: 'Reviewer B' });
  await moved.lookAgain();
  assert.ok(!moved.has('case-lost') && !moved.has('case-reassign-sheet'));
});

test('case: a decision that is recorded but not read back is never offered again', async (t) => {
  let next = async () => ({ case: CASE() });
  const sent = [];
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { openReviewCase: () => next(), decideReviewCase: async (_uid, body) => { sent.push(body); next = async () => { throw refusal(503, 'cases_unreadable'); }; return { case: { uid: 'case1', revision: 4 }, decision: 'dec1', recorded: true, replay: false }; } });
  await ui.press('case-accept');
  assert.match(ui.textOf('case-recorded'), /Your decision is recorded\. This page could not show it yet\. Nothing has to be sent again\./);
  assert.equal(ui.props('case-accept')['aria-disabled'], 'true');
  assert.match(ui.textOf('case-actions'), /This is already recorded/);
  next = async () => ({ case: DECIDED('accept', 'confirmed') });
  await ui.button('Show the case again');
  assert.ok(ui.has('case-outcome') && !ui.has('case-recorded'));
  assert.equal(sent.length, 1);
});

test('case: a reason refused by a newer revision is there again on that revision, until a return is recorded', async (t) => {
  let revision = 4;
  const at = () => CASE({ revision, change: { ...CASE().change, from: revision - 1, to: revision } });
  let decide = async () => { throw refusal(409, 'case_revision_stale', { latest_revision: 5 }); };
  const ui = await mount(t, h(InboxPage), '/inbox?case=case1&rev=3', { openReviewCase: async () => ({ case: at() }), decideReviewCase: (_uid, body) => decide(body) });
  await ui.press('case-return');
  await ui.type('case-reason', 'A long reason');
  await ui.press('case-return-send');
  assert.ok(ui.has('case-stale') && !ui.has('case-return-sheet'));
  revision = 5;
  await ui.button('Show the new changes');
  assert.equal(ui.at(), '/inbox?case=case1&rev=4');
  await ui.press('case-return');
  assert.equal(ui.props('case-reason').value, 'A long reason');
  decide = async (body) => ({ case: DECIDED('return', 'confirmed', { revision: 5, decision: { ...DECIDED('return', 'confirmed').decision, revision: 5, reason: body.reason } }), replay: false });
  await ui.press('case-return-send');
  assert.match(ui.textOf('case-decision-reason'), /A long reason/);
  // Revision 6 starts with an empty box.
  revision = 6;
  await ui.lookAgain();
  await ui.button('Show the new changes');
  await ui.press('case-return');
  assert.equal(ui.props('case-reason').value, '');
});

test('case: only a notification’s own link says a notification pointed somewhere', async (t) => {
  const changed = async (value, rev, state) => {
    const ui = await mount(t, caseAt(rev), `/inbox?case=case1${rev ? `&rev=${rev}` : ''}`, opened(value), { state });
    const text = ui.textOf('case-changed');
    await ui.close();
    return text;
  };
  assert.match(await changed(CASE(), 3), /This changed after the notification was sent\..*pointed at revision 3\./);
  for (const args of [[CASE({ as: 'sender' }), null], [CASE({ as: 'sender' }), 3], [CASE(), null], [CASE(), 3, { from: 'mine' }], [CASE(), 3, { fresh: true }]]) {
    const text = await changed(...args);
    assert.match(text, /This changed since revision 3\./);
    assert.doesNotMatch(text, /notification/);
  }
  const read = (revision) => CASE({ records: RECORDS({ read: revision ? { state: 'done', at: null, revision } : { state: 'none', at: null, revision: null } }) });
  const phone = async (value, rev, state) => {
    const ui = await mount(t, caseAt(rev), `/inbox?case=case1${rev ? `&rev=${rev}` : ''}`, opened(value), { phone: true, state });
    const text = ui.textOf('case-sheet');
    // The announcement is inside the sheet: everything outside it is hidden from a screen reader.
    assert.match(text, /This case changed since revision 3\. You are seeing revision 4\./);
    await ui.close();
    return /(The notification pointed at|You last saw|It was sent to you at|This changed since) r3\./.exec(text)?.[1];
  };
  assert.equal(await phone(read(null), 3), 'The notification pointed at');
  assert.equal(await phone(read(null), 3, { from: 'mine' }), 'It was sent to you at');
  assert.equal(await phone(read(3), 3, { from: 'mine' }), 'You last saw');
  assert.equal(await phone(read(2), 3, { from: 'mine' }), 'It was sent to you at');
  assert.equal(await phone(read(null), 3, { fresh: true }), 'You last saw');
  assert.equal(await phone(CASE({ ...read(null), sent_revision: 2 }), 3, { from: 'mine' }), 'This changed since');
});

test('case: a newer revision after a decision is announced, and the buttons keep their own reason', async (t) => {
  let next = DECIDED('return', 'confirmed');
  const ui = await mount(t, caseAt(4), '/inbox?case=case1&rev=4', { openReviewCase: async () => ({ case: next }) });
  next = CASE({ revision: 5 });
  await ui.lookAgain();
  assert.match(ui.textOf('case-newer'), /A newer revision was sent\. This page still shows revision 4, which is decided\./);
  assert.match(ui.textOf('case-actions'), /Already decided by you/);
  assert.doesNotMatch(ui.textOf('case-actions'), /while you were reading/);
  await ui.button('Show the new changes');
  assert.equal(ui.at(), '/inbox?case=case1&rev=4');
});

test('case: a revision sent while reading blocks the actions; a reassignment while reading ends them; a failed check changes nothing', async (t) => {
  let next = async () => ({ case: CASE() });
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { openReviewCase: () => next() });
  next = async () => { throw refusal(500); };
  await ui.lookAgain();
  assert.equal(ui.props('case-accept')['aria-disabled'], undefined);
  next = async () => ({ case: CASE({ revision: 5 }) });
  await ui.lookAgain();
  assert.match(ui.textOf('case-newer'), /A newer revision was sent while you were reading/);
  assert.equal(ui.props('case-accept')['aria-disabled'], 'true');
  assert.match(ui.textOf('case-accept'), /revision 4/, 'the decision is never moved to the newer revision');
  next = async () => ({ case: CASE({ as: 'former', items: [], change: null, reassign_to: [], actions: { accept: 'case_reassigned', return: 'case_reassigned', reassign: 'case_reassigned', retry_effect: 'case_reassigned' } }) });
  await ui.lookAgain();
  assert.ok(ui.has('case-former') && !ui.has('case-what'));
  assert.match(ui.textOf('case-said'), /You are no longer the reviewer/);
});


test('case: opening records the read once; a read that fails changes nothing and leaves the actions', async (t) => {
  const reads = [];
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(CASE({ records: RECORDS() })), readReviewCase: async (uid, body) => { reads.push([uid, body]); throw refusal(500); } });
  assert.deepEqual(reads, [['case1', { revision: 4 }]]);
  assert.match(ui.textOf('case-unread'), /Not recorded as read\. The case has not changed\./);
  assert.equal(ui.props('case-accept')['aria-disabled'], undefined);
  assert.match(ui.textOf('case-record-read'), /Not read/);
  assert.match(ui.textOf('case-changed'), /pointed at revision 3\..*current revision, 4\. The 2 changes are shown first/);
  assert.match(ui.textOf('case-changes'), /Added.*Not on the list.*Fund C.*Removed.*Fund D · Early.*The reason was not recorded.*1 entry, unchanged/s);
  await ui.press('case-whole');
  assert.match(ui.textOf('case-items'), /Fund A · Leads.*Fund C.*Reason not recorded/s);
});

test('case: a lost decision is sent again under the same request id, and Discard forgets it', async (t) => {
  const sent = [];
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(CASE()), decideReviewCase: async (_uid, body) => { sent.push(body); if (sent.length !== 2 && sent.length !== 4) throw new TypeError('offline'); return sent.length === 2 ? {} : { case: DECIDED('accept', 'pending'), replay: true }; } });
  await ui.press('case-accept');
  assert.match(ui.textOf('case-lost'), /Not sent, as far as we can tell\..*can never count twice/s);
  // An answer with no case in it is not taken as recorded.
  await ui.press('case-send-again');
  assert.ok(ui.has('case-lost') && !ui.has('case-outcome'));
  assert.equal(sent[0].request_id, sent[1].request_id);
  assert.deepEqual([sent[0].kind, sent[0].revision, sent[0].reason], ['accept', 4, null]);
  await ui.button('Discard');
  assert.ok(!ui.has('case-lost'));
  await ui.press('case-accept');
  assert.notEqual(sent[2].request_id, sent[0].request_id);
  await ui.press('case-send-again');
  assert.match(ui.textOf('case-outcome'), /Decision recorded: accepted revision 4\. 20 Oct 2026, 11:14\. Waiting for it to take effect\./);
  assert.match(ui.textOf('case-record-decided'), /Accept/);
  assert.match(ui.textOf('case-record-effect'), /Effect confirmed◐Pending/);
  assert.equal(ui.props('case-accept')['aria-disabled'], 'true');
});

test('case: Return needs a reason; someone who decided first is shown, and nothing is applied twice', async (t) => {
  const sent = [];
  const theirs = { uid: 'dec9', kind: 'return', revision: 4, reason: null, at: '2026-10-20T08:12:00Z', by_name: 'Reviewer C', by_you: false };
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(CASE()), decideReviewCase: async (_uid, body) => { sent.push(body); throw refusal(409, 'already_decided', { decision: theirs }); } });
  await ui.press('case-return');
  await ui.press('case-return-send');
  assert.equal(sent.length, 0);
  assert.match(ui.textOf('case-return-sheet'), /Write the reason\./);
  await ui.type('case-reason', '  Two are undated.  ');
  await ui.press('case-return-send');
  assert.equal(sent[0].reason, 'Two are undated.');
  assert.match(ui.textOf('case-raced'), /Reviewer C decided first, at 10:12\. The decision, Return, was accepted\. This one was not applied, so nothing changed twice\./);
  assert.equal(ui.props('case-raced').role, 'alert');
  assert.equal(ui.props('case-accept')['aria-disabled'], 'true');
  assert.match(ui.textOf('case-actions'), /Already decided by Reviewer C on 20 Oct 2026, 10:12/);
  reviewCasesApi.openReviewCase = async () => ({ case: DECIDED('return', 'confirmed', { decision: theirs, records: RECORDS({ decided: { state: 'done', at: theirs.at, kind: 'return', by_you: false }, effect: { state: 'confirmed', at: null, code: null } }) }) });
  await ui.button('See their decision');
  assert.match(ui.textOf('case-outcome'), /Reviewer C returned revision 4\./);
});

test('case: a newer revision turns the actions off until its changes are opened', async (t) => {
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(CASE()), decideReviewCase: async () => { throw refusal(409, 'case_revision_stale', { latest_revision: 5 }); } });
  await ui.press('case-accept');
  assert.match(ui.textOf('case-stale'), /Not applied\. Revision 5 was sent before your decision arrived\./);
  for (const id of ['case-accept', 'case-return', 'case-reassign']) assert.equal(ui.props(id)['aria-disabled'], 'true');
  assert.match(ui.textOf('case-actions'), /The evidence changed while you were reading/);
  await ui.button('Show the new changes');
  assert.equal(ui.at(), '/inbox?case=case1&rev=4');
});

test('case: an old link stops at "moved on"; a reassigned reviewer sees no evidence and cannot act', async (t) => {
  const moved = CASE({ waiting_on: { you: false, name: 'Founder A' } });
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', opened(moved));
  assert.match(ui.textOf('case-moved'), /pointed at revision 3\. The case is now at revision 4, waiting on Founder A\./);
  assert.ok(!ui.has('case-actions'));
  await ui.button('What changed since r3');
  assert.ok(ui.has('case-changes'));
});

test('case: reassigned to someone else, the old link keeps its actions visible and off, with the reason', async (t) => {
  const reads = [];
  const former = CASE({ as: 'former', items: [], change: null, reassign_to: [], correlation_id: undefined, reviewer_name: 'Reviewer B', reassigned: { name: 'Reviewer B', at: '2026-10-20T07:00:00Z' }, records: RECORDS({ assigned: { state: 'ended', at: null, name: 'Reviewer A', you: true } }),
    actions: { accept: 'case_reassigned', return: 'case_reassigned', reassign: 'case_reassigned', retry_effect: 'case_reassigned' } });
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(former), readReviewCase: async () => { reads.push(1); return {}; } });
  assert.match(ui.text(), /This case was reassigned to Reviewer B on 20 Oct 2026\. Your old notification no longer acts on it\./);
  for (const id of ['case-accept', 'case-return']) assert.equal(ui.props(id)['aria-disabled'], 'true');
  assert.match(ui.textOf('case-former'), /You are no longer the reviewer\./);
  assert.ok(!ui.has('case-what') && !ui.has('case-responsibility'));
  assert.equal(reads.length, 0);
});

test('case: access that ended names nothing; a failed read is not a closed case; an effect that failed can be retried', async (t) => {
  const retried = [];
  const ui = await mount(t, caseAt(4), '/inbox?case=case1&rev=4', { openReviewCase: async () => { throw refusal(403, 'case_access_ended'); } });
  assert.match(ui.textOf('case-ended'), /You no longer have access to this case\./);
  assert.doesNotMatch(ui.text(), /Round A|Venture A|Founder A/);
  await ui.close();
  const down = await mount(t, caseAt(4), '/inbox?case=case1&rev=4', { openReviewCase: async () => ({}) });
  assert.match(down.textOf('case-unavailable'), /could not be read\. That is not a sign that it is closed or decided\./);
  await down.close();
  const again = await mount(t, caseAt(4), '/inbox?case=case1&rev=4', { openReviewCase: async () => ({ case: DECIDED('accept', 'failed') }), retryReviewCaseEffect: async (_uid, body) => { retried.push(body); return { case: DECIDED('accept', 'confirmed') }; } });
  assert.match(again.textOf('case-outcome'), /It was not applied\. The study is archived\. The decision stays recorded\./);
  assert.match(again.textOf('case-page'), /You decided once\. It has not reached Founder A\./);
  await again.press('case-retry');
  assert.deepEqual(retried, [{ decision: 'dec1' }]);
  assert.match(again.textOf('case-outcome'), /Accepted shortlist delivered to Founder A\./);
});

test('case: Reassign sends the person and the assignment it was read with', async (t) => {
  const sent = [];
  const ui = await mount(t, caseAt(), '/inbox?case=case1&rev=3', { ...opened(CASE()), reassignReviewCase: async (_uid, body) => { sent.push(body); return { case: CASE({ as: 'former', items: [], change: null, reassign_to: [], reassigned: { name: 'Reviewer B', at: null } }) }; } });
  await ui.press('case-reassign');
  await ui.press('case-reassign-send');
  assert.equal(sent.length, 0);
  await ui.type('case-reassign-to', '9');
  await ui.press('case-reassign-send');
  assert.deepEqual(sent, [{ reviewer_user_id: 9, expected_assignment: 'as1' }]);
  assert.match(ui.textOf('case-note'), /Reassigned to Reviewer B\./);
});

/* ------------------------------------------------------------------ sending, and the meeting */

const SOURCE = (over = {}) => ({ case: null, reviewers: [{ user_id: 9, name: 'Reviewer A' }, { user_id: 10, name: 'Reviewer B' }], items: [ITEM('a', 'Fund A', 'Leads')], items_total: 1, changed_since_sent: null, review: null, follow_ups: [{ id: 5, text: 'Check the list', due: null }], time_zone: ZONE, blocked: null, ...over });

test('sending: shows what is sent, turns the due time into one instant, and names the follow-up', async (t) => {
  const sent = [];
  const ui = await mount(t, h(SourceReview, { query: { kind: 'shortlist', project: 'p1' }, title: 'Shortlist' }), '/research', { reviewCaseSource: async () => SOURCE({ case: { uid: 'case1', revision: 2, assignment_uid: 'as1', waiting_on: 'Reviewer A', decided: false, decision_uid: null } }), sendReviewCase: async (body) => { sent.push(body); return { case: CASE({ revision: 3 }), replay: false }; } });
  assert.match(ui.textOf('source-review'), /Revision 2 is waiting on Reviewer A\./);
  await ui.press('source-review-send');
  assert.match(ui.textOf('send-review-sheet'), /What is sent · 1 item.*Fund A · Leads.*private notes and next actions are never sent/s);
  await ui.press('send-review-go');
  assert.match(ui.textOf('send-review-sheet'), /Choose a reviewer\./);
  await ui.type('send-review-person', '9'); await ui.type('send-review-date', '2026-10-25');
  await ui.press('send-review-go');
  assert.match(ui.textOf('send-review-sheet'), /Give both a date and a time/);
  await ui.type('send-review-time', '12:00'); await ui.type('send-review-follow-up', '5');
  await ui.press('send-review-go');
  const { request_id, ...body } = sent[0];
  assert.match(request_id, /^[a-f0-9]{32}$/);
  assert.deepEqual(body, { kind: 'shortlist', project: 'p1', reviewer_user_id: 9, due_at: '2026-10-25T11:00:00Z', action_item_id: 5, expected_revision: 2, expected_assignment: 'as1', expected_decision: null });
  assert.match(ui.textOf('source-review-sent'), /Sent to Reviewer A as revision 3\./);
  assert.equal(ui.props('source-review-open').href, '/inbox?case=case1');
});

test('sending: the decision the page showed goes with the send, and a decided case says so before it is sent again', async (t) => {
  const sent = [];
  let source = SOURCE({ case: { uid: 'case1', revision: 2, assignment_uid: 'as1', waiting_on: 'Reviewer A', decided: false, decision_uid: null } });
  const ui = await mount(t, h(SourceReview, { query: { kind: 'shortlist', project: 'p1' }, title: 'Shortlist' }), '/research', { reviewCaseSource: async () => source, sendReviewCase: async (body) => { sent.push(body); throw refusal(409, 'case_changed'); } });
  await ui.press('source-review-send');
  await ui.type('send-review-person', '9');
  source = SOURCE({ case: { uid: 'case1', revision: 2, assignment_uid: 'as1', waiting_on: null, decided: true, decision_uid: 'dec1' }, review: { revision: 2, outcome: 'returned', by_name: 'Reviewer A', recorded_at: '2026-10-19T23:00:00Z' } });
  await ui.press('send-review-go');
  assert.match(ui.textOf('send-review-sheet'), /This case changed while you were here.*Revision 2 returned by Reviewer A, 20 Oct 2026\. Read the decision/s);
  assert.equal(ui.props('send-review-decision').href, '/inbox?case=case1');
  await ui.press('send-review-go');
  assert.deepEqual(sent.map((b) => b.expected_decision), [null, 'dec1']);
});

test('sending: a source that cannot be read is Unavailable, one that is not yours is not drawn, and a block says why', async (t) => {
  const down = await mount(t, h(SourceReview, { query: { kind: 'shortlist', project: 'p1' }, title: 'S' }), '/', { reviewCaseSource: async () => ({}) });
  assert.match(down.textOf('source-review-unavailable'), /Unavailable/);
  await down.close();
  const blocked = await mount(t, h(SourceReview, { query: { kind: 'shortlist', project: 'p1' }, title: 'S' }), '/', { reviewCaseSource: async () => { throw refusal(409, 'venture_not_linked'); } });
  assert.match(blocked.textOf('source-review-blocked'), /Link this study to a venture/);
  assert.ok(!blocked.has('source-review-send'));
  await blocked.close();
  const other = await mount(t, h(SourceReview, { query: { kind: 'diligence', venture: 'v1', request: '3' }, title: 'S' }), '/', { reviewCaseSource: async () => { throw refusal(404, 'source_not_found'); } });
  assert.equal(other.text(), '');
});

test('a meeting follow-up links to its case, and one that never became a case has no link', async (t) => {
  const real = api.listBookingActionItems;
  api.listBookingActionItems = async () => ({ items: [{ id: 1, title: 'Send the list', review_case_uid: 'case1', added_by: 'founder' }, { id: 2, title: 'Other', added_by: 'partner' }] });
  t.after(() => { api.listBookingActionItems = real; });
  const ui = await mount(t, h(SessionActionItems, { booking: { id: 4, status: 'completed' } }), '/');
  assert.equal(ui.props('action-case-1').href, '/inbox?case=case1');
  assert.ok(!ui.has('action-case-2'));
});
