/**
 * D8677 (#8677) — the advisor Cohorts remainder: partial failure recovery on Cohorts › Overview, mounted with the
 * real workspace provider and the real section nav, with only the API stubbed. Synthetic cohorts and founders.
 *
 *   C1  one failed section (the calendar) beside readable ones: one named retry in the section that owns it, the
 *       rest drawn, no generic Retry and no alert region
 *   C2  the waiting state is not the empty one: a founder read in flight says Loading, an answered empty list says
 *       none is visible, and neither shows the other
 *   C3  retrying the failed section re-reads only that source; the others keep their rows and are not read again
 *   C4  a failed refresh keeps the selected cohort and its last good rows as Stale; a later successful retry
 *       announces once, for that cohort, and moves focus to the owning heading
 *   C5  a refusal (403, 401) says so, offers no retry and keeps nothing from before
 *   C6  a retry made for one cohort and answered after the advisor switched cohort announces nothing and shows
 *       nothing of the old cohort
 *   C6b the announcement belongs to the cohort the retry was made in, even if a retry's own answer lands late
 *   C7  the assignment list failing has one named recovery after its heading, and the header no second alert; two
 *       failed sections get one batch action ahead of the sections, in reading order
 *   C8  a founder read still out, and an answered empty roster, each stay inside Cohort progress: the selected cohort,
 *       figures, calendar and guidance are drawn around them, and a waiting read is neither failed nor recorded as none
 *   C9  with no founder visible, a failed week record keeps its own named retry, and that retry reads only it
 *   C10 while nothing has answered yet, the attention list gives no count and no all-clear
 *   C11 a figure whose read failed says Unavailable, and only that figure; a refused read says the same
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/advisor_cohorts_recovery_8677.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';

const h = React.createElement;
const ASSIGNED = [
  { cohort_cycle_id: 12, cohort: { year: 2026, month: 11, start_at: '2026-11-01T04:00:00Z', end_at: '2026-11-29T05:00:00Z', status: 'active' } },
  { cohort_cycle_id: 9, cohort: { year: 2026, month: 10, start_at: '2026-10-01T04:00:00Z', end_at: '2026-10-29T04:00:00Z', status: 'completed' } },
];
const DAY = 86_400_000;
const iso = (days) => new Date(Date.now() + days * DAY).toISOString(); // clock-ok: relative
const weeksFor = (names) => ({
  available: true, windows_recorded: true, current_week: 2,
  weeks: [1, 2, 3, 4].map((n) => ({ week_number: n, unlock_at: iso((n - 2) * 7 - 1), deadline_at: iso((n - 2) * 7 + 6) })),
  founders: names.map((_, i) => ({ user_id: i + 1, weeks: { 1: { status: 'passed' }, 2: { status: 'pending', deliverables_done: 3, deliverables_required: 3 } } })),
});
const founders = (names) => ({ items: names.map((name, i) => ({ user_id: i + 1, name })) });
const calendarWith = (title) => ({ windows_recorded: true, items: [{ ref: `s-${title}`, kind: 'session', title, starts_at: iso(1) }] });
const fail = (status, message = 'synthetic failure') => Object.assign(new Error(message), { status });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
const text = (n) => (n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
const buttons = (box) => walk(box).filter((n) => n.tagName === 'BUTTON');
const button = (box, label) => buttons(box).find((n) => text(n).trim() === label);
const byTestId = (box, id) => walk(box).find((n) => props(n)['data-testid'] === id);
const alerts = (box) => walk(box).filter((n) => props(n).role === 'alert');

/** Stubs the four Cohorts reads plus the list; each stub records calls by cohort and answers from `plan`. */
async function world(plan) {
  const restore = installDocument('', { focus: true });
  document.getElementById = (id) => walk(document.body).find((n) => props(n).id === id) || null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}');
  const { api } = await import('../src/lib/api.js');
  const original = { ...api };
  const calls = [];
  const answer = (key) => async (id) => { calls.push(id == null ? key : `${key}:${id}`); return plan[key](id); };
  api.listMyAdvisorCohorts = answer('assignments');
  api.listMyAdvisorCohortFounders = answer('founders');
  api.listMyAdvisorCohortWeeks = answer('weeks');
  api.listMyAdvisorCohortCalendar = answer('calendar');
  api.listMyAdvisorCohortGuidance = answer('guidance');
  const { CohortWorkspaceProvider, CohortSectionNav } = await import('../src/pages/advisor/cohorts/CohortWorkspace.jsx');
  const { default: OverviewZone } = await import('../src/pages/advisor/cohorts/OverviewZone.jsx');
  const box = document.createElement('div');
  document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/cohorts?cohort=12'] },
    h(CohortWorkspaceProvider, null, h(CohortSectionNav), h(OverviewZone)))));
  await act(async () => {});
  return {
    box, calls,
    count: (key) => calls.filter((c) => c === key || c.startsWith(`${key}:`)).length,
    click: async (label) => { const b = button(box, label); assert.ok(b, `a button named ${label}`); await act(async () => { await props(b).onClick(); }); await act(async () => {}); },
    settle: () => act(async () => {}),
    async close() { await act(async () => root.unmount()); Object.assign(api, original); globalThis.fetch = originalFetch; restore(); },
  };
}

const READABLE = {
  assignments: () => ({ items: ASSIGNED }),
  founders: () => founders(['[Ada Founder]']),
  weeks: () => weeksFor(['[Ada Founder]']),
  calendar: () => calendarWith('[Office hours]'),
  guidance: () => ({ items: [] }),
};

test('C1 · one failed section beside readable ones: one named retry where it belongs, no generic Retry, no alert', async () => {
  const w = await world({ ...READABLE, calendar: () => { throw fail(503); } });
  try {
    const page = text(w.box);
    assert.match(page, /Calendar could not be read\./);
    assert.match(page, /\[Ada Founder\]/, 'the readable roster and week record are drawn');
    assert.ok(byTestId(w.box, 'progress-grid'));
    assert.deepEqual(buttons(w.box).map(text).filter((t) => /Retry/.test(t)), ['Retry calendar']);
    assert.equal(alerts(w.box).length, 0, 'no alert region repeats the failure');
    const recovery = walk(w.box).find((n) => props(n)['data-source-recovery'] === 'calendar');
    assert.match(text(recovery), /HTTP 503/, 'Details name the response');
  } finally { await w.close(); }
});

test('C2 · a read in flight is Loading, an answered empty roster says none is visible, and neither shows the other', async () => {
  const pending = deferred();
  const w = await world({ ...READABLE, founders: () => pending.promise });
  try {
    assert.match(text(w.box), /Loading November 2026…/);
    assert.doesNotMatch(text(w.box), /No founders are visible to you/);
    await act(async () => pending.resolve({ items: [] }));
    await w.settle();
    assert.match(text(w.box), /No founders are visible to you/);
    assert.doesNotMatch(text(w.box), /Loading November 2026…/);
  } finally { await w.close(); }
});

test('C3 · retrying the failed section re-reads only that source and leaves the others as they were', async () => {
  let calendarFails = true;
  const w = await world({ ...READABLE, calendar: () => { if (calendarFails) throw fail(503); return calendarWith('[Office hours]'); } });
  try {
    const before = { founders: w.count('founders'), weeks: w.count('weeks'), guidance: w.count('guidance'), calendar: w.count('calendar') };
    calendarFails = false;
    await w.click('Retry calendar');
    assert.match(text(w.box), /\[Office hours\]/);
    assert.doesNotMatch(text(w.box), /Calendar could not be read/);
    assert.deepEqual({ founders: w.count('founders'), weeks: w.count('weeks'), guidance: w.count('guidance'), calendar: w.count('calendar') },
      { ...before, calendar: before.calendar + 1 });
    assert.ok(byTestId(w.box, 'progress-grid'), 'the progress grid stayed');
  } finally { await w.close(); }
});

test('C4 · a failed refresh keeps the cohort and its rows as Stale; a successful retry announces once and focuses the heading', async () => {
  let down = false;
  const w = await world({
    ...READABLE,
    assignments: () => { if (down) throw fail(503); return { items: ASSIGNED }; },
    weeks: () => { if (down) throw fail(503); return weeksFor(['[Ada Founder]']); },
    calendar: () => { if (down) throw fail(503); return calendarWith('[Office hours]'); },
  });
  try {
    down = true;
    await w.click('Refresh');
    const selector = byTestId(w.box, 'cohort-selector');
    assert.ok(selector, 'the selector stays through a failed list refresh');
    assert.equal(String(props(selector).value), '12', 'the selected cohort is kept');
    assert.ok(byTestId(w.box, 'progress-grid'), 'the last good week record still draws the grid');
    assert.match(text(w.box), /\[Office hours\]/, 'a section read that failed on refresh keeps its last good rows');
    assert.match(text(w.box), /Showing the last successful read at/);
    assert.match(text(byTestId(w.box, 'cohort-recovery-status')), /^$/, 'nothing announced for a refresh');
    down = false;
    await w.click('Retry 2 sources');
    await w.settle();
    assert.equal(text(byTestId(w.box, 'cohort-recovery-status')), '2 sources updated.');
    // Fail the week record alone again, then recover it by its own name.
    down = true;
    await w.click('Refresh');
    down = false;
    await w.click('Retry calendar');
    await w.click('Retry week record');
    assert.doesNotMatch(text(w.box), /Showing the last successful read/);
    assert.equal(text(byTestId(w.box, 'cohort-recovery-status')), 'Week record updated.');
    assert.equal(props(document.activeElement).id, 'ov-progress', 'focus moves to the owning heading');
    assert.equal(String(props(byTestId(w.box, 'cohort-selector')).value), '12');
  } finally { await w.close(); }
});

test('C5 · a refusal says so, offers no retry and keeps nothing from before', async () => {
  for (const status of [403, 401]) {
    let refuse = false;
    const w = await world({ ...READABLE, guidance: () => { if (refuse) throw fail(status); return { items: [{ id: 1, title: '[Kept note]', kind: 'note', created_at: iso(-1), status: 'published' }] }; } });
    try {
      refuse = true;
      await w.click('Refresh');
      const recovery = walk(w.box).find((n) => props(n)['data-source-recovery'] === 'guidance');
      assert.match(text(recovery), /Access to this section was refused\./, `${status}`);
      assert.equal(button(w.box, 'Retry guidance'), undefined, `${status}: no retry for a refusal`);
      assert.doesNotMatch(text(w.box), /Showing the last successful read/, `${status}: no stale data kept`);
    } finally { await w.close(); }
  }
});

test('C6 · a retry answered after the advisor switched cohort announces nothing and shows nothing of the old cohort', async () => {
  const late = deferred();
  let attempt = 0;
  const w = await world({
    ...READABLE,
    calendar: (id) => { if (id === 12) { attempt += 1; if (attempt === 1) throw fail(503); return late.promise; } return calendarWith('[October hours]'); },
  });
  try {
    const retry = button(w.box, 'Retry calendar');
    let pendingClick;
    await act(async () => { pendingClick = props(retry).onClick(); });
    await act(async () => { props(byTestId(w.box, 'cohort-selector')).onChange({ target: { value: '9' } }); });
    await w.settle();
    await act(async () => { late.resolve(calendarWith('[November hours]')); await pendingClick; });
    await w.settle();
    assert.equal(String(props(byTestId(w.box, 'cohort-selector')).value), '9');
    assert.match(text(w.box), /\[October hours\]/);
    assert.doesNotMatch(text(w.box), /\[November hours\]/, 'nothing of the cohort just left');
    assert.equal(text(byTestId(w.box, 'cohort-recovery-status')), '', 'no announcement for the old cohort');
  } finally { await w.close(); }
});

test('C6b · an outcome reported after the cohort changed is not announced', async () => {
  const restore = installDocument('', { focus: true });
  const { useCohortRecovery } = await import('../src/pages/advisor/cohorts/OverviewZone.jsx');
  const box = document.createElement('div');
  document.body.appendChild(box);
  const root = createRoot(box);
  let hook;
  function Probe({ cycleId }) { hook = useCohortRecovery(cycleId); return hook.announcement; }
  try {
    await act(async () => root.render(h(Probe, { cycleId: 12 })));
    const late = deferred();
    let done;
    await act(async () => { done = hook.recover([{ name: 'calendar', anchor: 'ov-upcoming', retry: () => late.promise }]); });
    await act(async () => root.render(h(Probe, { cycleId: 9 })));
    await act(async () => { late.resolve(true); await done; });
    assert.equal(text(box), '', 'cohort 12’s outcome is not announced on cohort 9');
    await act(async () => { await hook.recover([{ name: 'calendar', anchor: 'ov-upcoming', retry: async () => true }]); });
    assert.equal(text(box), 'Calendar updated.', 'the current cohort’s outcome is announced');
  } finally { await act(async () => root.unmount()); restore(); }
});

test('C7 · a failed assignment list has one recovery after its heading; two failed sections get one batch action first', async () => {
  const listDown = await world({ ...READABLE, assignments: () => { throw fail(503); } });
  try {
    assert.equal(alerts(listDown.box).length, 0, 'the header names the state without a second alert');
    assert.equal(text(byTestId(listDown.box, 'cohort-selector-unavailable')), 'Cohorts not read');
    assert.deepEqual(buttons(listDown.box).map(text).filter((t) => /Retry|Try again/.test(t)), ['Retry cohort assignments']);
    const order = walk(listDown.box).map((n) => (props(n).id === 'ov-unavailable' ? 'heading' : text(n) === 'Retry cohort assignments' && n.tagName === 'BUTTON' ? 'retry' : null)).filter(Boolean);
    assert.deepEqual(order, ['heading', 'retry'], 'the heading comes before its action');
  } finally { await listDown.close(); }

  const two = await world({ ...READABLE, calendar: () => { throw fail(503); }, guidance: () => { throw fail(500); } });
  try {
    const order = buttons(two.box).map(text).filter((t) => /Retry/.test(t));
    assert.deepEqual(order, ['Retry 2 sources', 'Retry calendar', 'Retry guidance'], 'batch first, then each section in page order');
    await two.click('Retry 2 sources');
    assert.equal(two.count('calendar'), 2);
    assert.equal(two.count('guidance'), 2);
  } finally { await two.close(); }
});

const inside = (box, heading) => {
  const card = walk(box).find((n) => props(n)['aria-labelledby'] === heading);
  assert.ok(card, `a section headed by ${heading}`);
  return text(card);
};
const question = { counts: { open: 1 }, items: [{ uid: 'q1', kind: 'question', body: '[An open question]', posted_at: iso(-1), created_at: iso(-1), status: 'published' }] };

test('C8 · a founder read still out, or answered empty, is a state of Cohort progress and leaves the rest drawn', async () => {
  const pending = deferred();
  const w = await world({ ...READABLE, founders: () => pending.promise, guidance: () => question });
  const around = (when) => {
    assert.equal(String(props(byTestId(w.box, 'cohort-selector')).value), '12', when);
    assert.match(inside(w.box, 'ov-upcoming'), /\[Office hours\]/, when);
    assert.match(inside(w.box, 'ov-attention'), /\[An open question\]/, when);
    assert.ok(byTestId(w.box, 'overview-figures'), when);
    assert.ok(inside(w.box, 'ov-activity'), when);
  };
  try {
    around('waiting');
    assert.match(inside(w.box, 'ov-progress'), /Loading November 2026…/);
    assert.match(inside(w.box, 'ov-attention'), /Still loading: founders\./);
    assert.doesNotMatch(text(w.box), /could not be read|Nothing needs you/, 'waiting is not failed, and not all clear');
    const figure = (label) => text(byTestId(w.box, 'overview-figures').childNodes.find((n) => text(n).startsWith(label)));
    assert.match(figure('Founders visible'), /Loading…/);
    assert.match(figure('Needing attention'), /Loading…/);
    await act(async () => pending.resolve({ items: [] }));
    await w.settle();
    around('empty');
    assert.match(inside(w.box, 'ov-progress'), /No founders are visible to you/);
    assert.equal(byTestId(w.box, 'progress-grid'), undefined, 'no empty table');
    assert.match(figure('Founders visible'), /^Founders visible0/);
    assert.doesNotMatch(text(w.box), /Still loading|could not be read/);
  } finally { await w.close(); }
});

test('C9 · with no founder visible, a failed week record keeps its own retry and nothing else is read again', async () => {
  let down = true;
  const w = await world({ ...READABLE, founders: () => ({ items: [] }), weeks: () => { if (down) throw fail(503); return weeksFor([]); } });
  try {
    assert.match(inside(w.box, 'ov-progress'), /No founders are visible to you/);
    assert.match(inside(w.box, 'ov-progress'), /Week record could not be read\./);
    assert.doesNotMatch(inside(w.box, 'ov-attention'), /founders could not be read|Founder states need/, 'the roster did answer');
    assert.match(text(byTestId(w.box, 'overview-figures')), /Needing attention0/, 'the figure agrees: nobody to need it');
    const before = { founders: w.count('founders'), calendar: w.count('calendar'), guidance: w.count('guidance') };
    down = false;
    await w.click('Retry week record');
    assert.doesNotMatch(inside(w.box, 'ov-progress'), /could not be read/);
    assert.deepEqual({ founders: w.count('founders'), calendar: w.count('calendar'), guidance: w.count('guidance') }, before);
    assert.equal(text(byTestId(w.box, 'cohort-recovery-status')), 'Week record updated.');
  } finally { await w.close(); }
});

test('C10 · a section whose sources are not read yet gives no count and no all-clear', async () => {
  const never = () => new Promise(() => {});
  const w = await world({ ...READABLE, founders: never, weeks: never, guidance: never, calendar: never });
  try {
    assert.match(inside(w.box, 'ov-attention'), /Still loading: founders, guidance, calendar\./);
    assert.doesNotMatch(inside(w.box, 'ov-attention'), /\d|Nothing needs you|could not be read/);
    assert.doesNotMatch(text(byTestId(w.box, 'overview-figures')), /Not recorded/);
  } finally { await w.close(); }
  // The founders answered; their states still wait for the week record, and a retry of nothing is offered.
  const half = await world({ ...READABLE, weeks: never });
  try {
    assert.match(inside(half.box, 'ov-attention'), /Still loading: founders\./);
    assert.match(inside(half.box, 'ov-progress'), /Loading November 2026…/);
    assert.doesNotMatch(text(half.box), /could not be read/);
  } finally { await half.close(); }
});

test('C11 · a figure whose read failed says Unavailable, and the others keep their numbers', async () => {
  const LABELS = ['Founders visible', 'Needing attention', 'Guidance awaiting response', 'Upcoming sessions'];
  const cases = { founders: [0, 1], weeks: [1], guidance: [2], calendar: [3] };
  for (const status of [503, 403]) {
    for (const [source, down] of Object.entries(cases)) {
      const w = await world({ ...READABLE, guidance: () => question, [source]: () => { throw fail(status); } });
      try {
        const cards = byTestId(w.box, 'overview-figures').childNodes.map(text);
        const unavailable = LABELS.map((label, i) => (cards.find((t) => t.startsWith(label)).startsWith(`${label}Unavailable`) ? i : null)).filter((i) => i != null);
        assert.deepEqual(unavailable, down, `${source} ${status}`);
        assert.doesNotMatch(cards.join(' '), /Not recorded|Loading/, `${source} ${status}`);
      } finally { await w.close(); }
    }
  }
});
