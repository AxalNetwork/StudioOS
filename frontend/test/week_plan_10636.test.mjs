// D10636 part 4 (#10636, BWR-01, BWR-05): Build › This week's plan. Which items are this week's, what each reads as, when a
// capacity may be totalled, and what every missing or failed read says. Every record is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { mountContracts } from './_contracts_dom.mjs';
import BuildWeekPlan from '../src/pages/founder/BuildWeekPlan.jsx';
import TechnologyReview from '../src/pages/founder/TechnologyReview.jsx';
import { agentWords, blockerWords, capacityOf, countWords, deliveryWords, milestoneShown, overWords, personCapacityWords, plannedDay, planOf, releasesOf, statusOf, weekOf } from '../src/pages/founder/weekPlanModel.js';

const h = React.createElement;
const yes = (data) => Promise.resolve({ available: true, data });
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const NOW = new Date('2026-12-23T12:00:00Z'), WEEK = { start: '2026-12-21', end: '2026-12-27' };
const PAT = { kind: 'person', uid: 'u-1', name: 'Pat Owner' }, BOT = { kind: 'agent', uid: 'a-1', name: 'Builder agent' };
const card = (uid, over = {}) => ({ uid, title: `Item ${uid}`, state: 'open', close_reason: null, column: 'ready', blocked: false, blockers: [], due: '2026-12-24', scheduled: null, assignee: PAT, drafted_by: null, estimate_points: 3, review_state: null, milestone: null, needs_reassignment: false, ...over });
const milestone = (uid, over = {}) => ({ uid, title: `Milestone ${uid}`, state: 'open', due_on: '2027-01-31', owner: PAT, outcome_metric: null, acceptance_condition: 'Ten paid', revision: 2, evidence: [], ...over });
const person = (name, planned, capacity, over = {}) => ({ person: { uid: `u-${name}`, name }, capacity: capacity == null ? { available: false, reason: 'Not recorded' } : { available: true, value: capacity }, weeks: [{ week_start: WEEK.start, items: [], estimate_points: planned, unestimated: 0, over_capacity: capacity == null ? null : planned > capacity, ...over }] });
const ITEMS = [
  card('done', { state: 'closed', close_reason: 'completed', column: 'done', review_state: 'approved' }),
  card('wait', { blocked: true, blockers: [{ uid: 'k', title: 'Test keys' }], milestone: { uid: 'm1', title: 'Milestone m1' } }),
  card('review', { column: 'in_review', milestone: { uid: 'm2', title: 'Milestone m2' } }),
  card('going', { column: 'in_progress', assignee: BOT, estimate_points: null }),
  card('new', {}), card('stop', { state: 'closed', close_reason: 'not_planned', column: 'done' }),
  card('late', { due: '2026-12-18' }), card('next', { due: '2026-12-28' }), card('none', { due: null }),
];
const adapterOf = (over = {}) => ({
  board: () => yes({ items: ITEMS }), milestoneEvidence: () => yes({ can_edit: true, milestones: [milestone('m1'), milestone('m2', { evidence: [{}, {}] }), milestone('m0', { state: 'closed' })] }),
  workload: () => yes({ people: [person('Pat', 14, 10), person('Max', 4, 8)], agents: [] }), ...over });
async function open(adapter, fn) {
  const m = await mountContracts(h(BuildWeekPlan, { projectId: 7, adapter, now: NOW }));
  await m.flush();
  const at = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
  try { await fn({ ...m, at, says: (id) => textOf(at(id)), all: () => textOf(at('build-week-plan')) }); } finally { await m.unmount(); }
}
const fails = (status, code) => () => Promise.reject(Object.assign(new Error('no'), { status, code }));

test('a week is Monday to Sunday in UTC, on every day of it', () => {
  for (const at of ['2026-12-21T00:00:00Z', '2026-12-23T12:00:00Z', '2026-12-27T23:59:59Z']) assert.deepEqual(weekOf(new Date(at)), WEEK, at);
  assert.equal(weekOf(new Date('2026-12-28T00:00:00Z')).start, '2026-12-28');
  assert.deepEqual(weekOf(new Date('2027-01-01T00:00:00Z')), { start: '2026-12-28', end: '2027-01-03' });
});

test('an item is planned by its time block, else its due date; both ends of the week count and nothing outside it does', () => {
  assert.equal(plannedDay(card('x', { due: '2026-12-30', scheduled: { start: '2026-12-22 09:00:00', end: '2026-12-22 10:00:00' } })), '2026-12-22');
  assert.equal(plannedDay(card('x', { due: null })), null);
  const on = (due, over) => planOf([card('x', { due, ...over })], WEEK);
  for (const day of ['2026-12-21', '2026-12-27', '2026-12-27T23:00:00Z']) assert.equal(on(day).planned.length, 1, day);
  for (const day of ['2026-12-20', '2026-12-28', null]) assert.equal(on(day).planned.length, 0, String(day));
  assert.equal(on('2026-12-20').earlier.length, 1);
  assert.equal(on('2026-12-20', { state: 'closed', close_reason: 'completed' }).earlier.length, 0, 'finished work is not still open');
  assert.equal(on('2026-12-28').earlier.length, 0);
  assert.deepEqual(planOf([card('b', { due: '2026-12-25' }), card('a', { due: '2026-12-22' })], WEEK).planned.map((r) => r.card.uid), ['a', 'b']);
});

test('each item reads as one thing, and the counts add up to what was planned', () => {
  assert.deepEqual(ITEMS.slice(0, 6).map(statusOf), ['done', 'blocked', 'in_review', 'in_progress', 'not_started', 'stopped']);
  assert.equal(statusOf(card('x', { state: 'closed', close_reason: 'duplicate', column: 'done' })), 'duplicate');
  assert.equal(statusOf(card('x', { state: 'closed', close_reason: null, column: 'done' })), 'stopped', 'cancelled with no reason is not done');
  assert.equal(statusOf(card('x', { column: 'in_review', blocked: true })), 'blocked');
  assert.equal(countWords(planOf(ITEMS, WEEK).planned), 'Planned 6 · done 1 · in review 1 · blocked 1 · unfinished 2 · stopped 1');
  assert.equal(countWords([{ status: 'duplicate' }]), 'Planned 1 · done 0 · in review 0 · blocked 0 · unfinished 0 · stopped 0 · duplicate 1');
});

test('blockers, reviews and agents say only what is recorded', () => {
  assert.equal(blockerWords(ITEMS[1]), 'Waits on “Test keys”');
  assert.equal(blockerWords(card('x', { blocked: true })), 'Blocked. Open it to see why.');
  assert.equal(blockerWords(card('x')), null);
  assert.equal(blockerWords(card('x', { state: 'closed', blockers: [{ title: 'k' }] })), null, 'finished work waits on nothing');
  assert.deepEqual([null, 'approved', 'changes_requested'].map((review_state) => deliveryWords({ review_state })), [null, 'Approved in review', 'Changes requested in review']);
  assert.equal(agentWords(card('x', { drafted_by: BOT })), 'Builder agent (drafted it)');
  assert.equal(agentWords(card('x', { assignee: BOT, drafted_by: BOT })), 'Builder agent');
  assert.equal(agentWords(card('x')), null);
});

test('a capacity is totalled only when everyone has one, and a missing one is never zero', () => {
  const full = capacityOf({ people: [person('Pat', 14, 10), person('Max', 4.1, 8)] });
  assert.deepEqual([full.planned, full.capacity, overWords(full.over)], [18.1, 18, 'Pat has 14 points planned against 10']);
  const part = capacityOf({ people: [person('Pat', 14, 10), person('Max', 4, null, { unestimated: 2 })] });
  assert.deepEqual([part.capacity, part.recorded, part.unestimated], [null, 1, 2]);
  assert.equal(personCapacityWords(part.people[1]), 'Max: 4 planned, capacity not recorded, 2 not estimated');
  assert.equal(personCapacityWords(capacityOf({ people: [person('Zed', 0, 0)] }).people[0]), 'Zed: 0 planned of 0', 'a recorded zero is a zero');
  assert.equal(capacityOf({ people: [] }).capacity, null);
});

test('the milestone is the open one due first, or the one picked while it is open', () => {
  const list = [milestone('m1'), milestone('m2'), milestone('m0', { state: 'closed' })];
  assert.equal(milestoneShown(list, null).shown.uid, 'm1');
  assert.equal(milestoneShown(list, 'm2').shown.uid, 'm2');
  assert.equal(milestoneShown(list, 'm0').shown.uid, 'm1', 'a closed milestone is not planned against');
  assert.equal(milestoneShown([], null).shown, null);
});

test('the page draws the milestone, the capacity, the plan and what is unfinished', () => open(adapterOf(), async (v) => {
  assert.match(v.says('week-milestone'), /Milestone m1.*Pat Owner.*31 Jan 2027.*Outcome metricNot recorded.*Ten paid.*Not verified.*No evidence is recorded for revision 2.*Which milestone a week serves is not recorded/s);
  assert.match(v.says('week-capacity'), /18 of 18 points planned.*Pat: 14 planned of 10.*Max: 4 planned of 8/s);
  assert.equal(v.says('week-capacity').match(/No (weekly AI budget is|build slots are) kept for a venture\./g).length, 2);
  assert.match(v.says('week-warning'), /Over-allocated: Pat has 14 points planned against 10\.One item waits on unfinished work: “Item wait” waits on “Test keys”\./);
  const plan = v.says('week-plan');
  for (const uid of ['done', 'wait', 'review', 'going', 'new', 'stop']) assert.ok(plan.includes(`Item ${uid}`), uid);
  for (const uid of ['late', 'next', 'none']) assert.ok(!plan.includes(`Item ${uid}`), uid);
  assert.match(plan, /Item waitServes the milestone/); assert.match(plan, /Item reviewServes “Milestone m2”/);
  assert.match(plan, /No one named.*Builder agent.*Not estimated/s);
  const actual = v.says('week-actuals');
  assert.match(actual, /Item going.*Item new/s); assert.doesNotMatch(actual, /Item (wait|review|done)/);
  assert.match(actual, /Stopped: Item stop\. Why is not recorded\./);
  assert.match(v.says('week-earlier'), /before this week: 1\. The oldest is “Item late”, 18 Dec 2026/);
  const moves = v.nodes().filter((n) => n.tagName === 'BUTTON' && /^Move to next week/.test(textOf(n)));
  assert.equal(moves.length, 2);
  for (const b of moves) { const p = v.props(b); assert.equal(p['aria-disabled'], 'true'); assert.ok(p['aria-describedby']); assert.match(textOf(v.nodes().find((n) => v.props(n)?.id === p['aria-describedby'])), /how often an item has moved is not recorded\.$/); assert.equal(p.onClick, undefined); }
}));

test('a failed read says so in its own card, keeps the others, and reads again', async () => {
  for (const [method, id, words] of [['board', 'week-plan', /not a sign that nothing is planned/], ['milestoneEvidence', 'week-milestone', /not a sign that there are none/], ['workload', 'week-capacity', /not a sign that nobody has work/]]) {
    let bad = true; const good = adapterOf()[method];
    await open(adapterOf({ [method]: () => (bad ? fails(500)() : good()) }), async (v) => {
      assert.match(v.says(id), words);
      for (const other of ['week-plan', 'week-milestone', 'week-capacity'].filter((x) => x !== id)) assert.doesNotMatch(v.says(other), /not a sign/, other);
      assert.equal(v.at('week-actuals') === undefined, method === 'board', 'no count over an unread plan');
      bad = false; await v.click('Retry'); await v.flush();
      assert.doesNotMatch(v.says(id), words);
    });
  }
});

test('Work off, no access and an empty week are three different answers', async () => {
  const off = () => Promise.resolve({ available: false, reason: 'off' });
  await open(adapterOf({ board: off, milestoneEvidence: off, workload: off }), async (v) => assert.equal(v.all(), 'The planThe weekly plan is part of Work, which is not switched on yet.'));
  const no = fails(403, 'not_member');
  await open(adapterOf({ board: no, milestoneEvidence: fails(404, 'not_found'), workload: no }), async (v) => { assert.match(v.all(), /Only this startup’s team can read/); assert.doesNotMatch(v.all(), /Unavailable/); });
  await open(adapterOf({ board: () => yes({ items: [] }), milestoneEvidence: () => yes({ can_edit: true, milestones: [] }), workload: () => yes({ people: [], agents: [] }) }), async (v) => {
    assert.match(v.says('week-plan'), /Nothing is planned for this week.*Schedule work, in Workload/); assert.match(v.says('week-milestone'), /No open milestone.*Add a milestone/s);
    assert.match(v.says('week-capacity'), /no capacity is recorded/); assert.equal(v.at('week-actuals'), undefined); assert.equal(v.at('week-warning'), undefined);
  });
  await open(adapterOf({ board: () => yes({ items: [ITEMS[6]] }), milestoneEvidence: () => yes({ can_edit: false, milestones: [] }) }), async (v) => {
    assert.match(v.says('week-earlier'), /Item late/, 'an empty week still names what is overdue'); assert.doesNotMatch(v.says('week-milestone'), /Add a milestone/);
  });
});

test('This week mounts the plan for the selected startup, outside the roadmap read, on the same week', () => {
  const page = readFileSync(new URL('../src/pages/founder/FounderBuildThisWeek.jsx', import.meta.url), 'utf8');
  assert.match(page, /\{selectedProject && status !== 'empty' && <BuildWeekPlan key=\{selectedProject\.id\} projectId=\{selectedProject\.id\} \/>\}/);
  assert.match(page, /const \{ start, end \} = weekOf\(\)/);
});

// ── Part 5: the technology review (BWR-04) ──
const release = (tag, published_at, over = {}) => ({ ref: tag, detail: { repository: 'sample/app', tag, published_at, url: `https://example.test/${tag}`, prerelease: false, ...over } });
const reviewed = (releases, over = {}) => ({ milestoneEvidence: () => yes({ can_edit: true, milestones: [], sources: { releases: { state: 'connected', items: [], more: false, ...releases }, reviewed_work: { items: [], more: false } } }), ...over });
async function review(adapter, fn) {
  const m = await mountContracts(h(TechnologyReview, { projectId: 7, adapter, now: NOW, onClose() {} })); await m.flush();
  try { await fn(m); } finally { await m.unmount(); }
}
test('releases are counted by the day they were published, and a cut read never claims a total', () => {
  const of = (items, more = false) => releasesOf({ items, more }, WEEK);
  const all = of([release('v4', '2026-12-28T00:00:00Z'), release('v3', '2026-12-27T23:00:00Z'), release('v2', '2026-12-21T00:00:00Z'), release('v1', '2026-12-20T23:59:00Z'), release('v0', '2026-12-01T00:00:00Z'), release('x', null)]);
  assert.deepEqual([all.week.map((r) => r.ref), all.last.ref, all.undated, all.count], [['v3', 'v2'], 'v1', 1, '2 releases']);
  assert.equal(of([release('v2', '2026-12-22')], true).count, 'At least 1 release');
  assert.equal(of([release('v2', '2026-12-22'), release('v1', '2026-12-02')], true).count, '1 release', 'an older one in the read proves the week is whole');
  assert.equal(of([release('v2', '2026-12-22'), release('x', null)], true).count, '1 release', 'undated ones sort last, so the dated ones are all here');
  assert.deepEqual([of([]).count, of([]).last], ['0 releases', null]);
});
test('the review shows this venture\'s releases, and never claims a build', () => review(reviewed({ items: [release('v2', '2026-12-22T10:00:00Z'), release('v1', '2026-12-02T10:00:00Z'), release('v0', null)] }), async (m) => {
  assert.match(m.text(), /Connected\. Only this venture’s own repository/); assert.match(m.text(), /Builds this week.*Not recorded.*No build results are kept/);
  assert.match(m.text(), /1 releaseRelease v2 · sample\/app · published 22 Dec 2026The last one before this week:Release v1/); assert.match(m.text(), /No publish date is recorded for 1 release, so no week counts it\./);
}));
test('a repository that is not connected, failing or unread each say so, and none reads as zero releases', async () => {
  await review(reviewed({ state: 'not_connected' }), async (m) => { assert.match(m.text(), /not connected\. Nothing from another project is shown.*Connect repository access/); assert.match(m.text(), /Unavailable until the repository is connected/); assert.doesNotMatch(m.text(), /0 releases/); });
  await review(reviewed({ state: 'not_connected', items: [release('v2', '2026-12-22')] }), async (m) => assert.match(m.text(), /Release v2.*read while the repository was connected\. A newer release may be missing/));
  await review(reviewed({ state: 'failing' }), async (m) => assert.match(m.text(), /last sync failed.*A newer release may be missing.*0 releases/));
  await review(reviewed({ state: 'unreadable' }), async (m) => { assert.match(m.text(), /not a sign that nothing was released/); assert.doesNotMatch(m.text(), /0 releases|not connected/); });
  let bad = true; const good = reviewed({}).milestoneEvidence;
  await review({ milestoneEvidence: () => (bad ? fails(500)() : good()) }, async (m) => { assert.match(m.text(), /not a sign that nothing was released/); bad = false; await m.click('Retry'); await m.flush(); assert.match(m.text(), /0 releases/); });
  await review({ milestoneEvidence: fails(403, 'not_member') }, async (m) => assert.match(m.text(), /Only this startup’s team/));
  await review({ milestoneEvidence: () => Promise.resolve({ available: false }) }, async (m) => assert.match(m.text(), /not switched on yet/));
});
test('This week opens the review and closes it', () => open(adapterOf(reviewed({})), async (v) => {
  assert.equal(v.at('technology-review'), undefined); await v.click('Technology review'); await v.flush();
  assert.match(v.says('technology-review'), /Connected/);
  const close = v.nodes().find((n) => n.tagName === 'BUTTON' && /^close/i.test(v.props(n)?.['aria-label'] || '')); await act(async () => v.props(close).onClick({})); assert.equal(v.at('technology-review'), undefined);
}));
