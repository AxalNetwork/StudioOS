// D9266 (#9266, canvas MTU-01 to MTU-09) — My tasks: four states that never
// share a word, for HQ, Founder and Investor; filters only over a returned list;
// Try again that reads only this card and recovers to a list; rollout detail
// only in Operator details, for platform staff.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/my_tasks_states_9266.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import MyTasks from '../src/pages/work/MyTasks.jsx';
import {
  MY_TASKS_CHIP, MY_TASKS_COPY, MY_TASKS_SAY, OPERATOR_DETAILS, TASKS_OFF,
  answeredSay, countLabel, emptyWords, isPlatformStaff, triedAt,
} from '../src/pages/work/myTasksModel.js';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ONE = { projects: [{ project: { id: 7, name: 'Synthetic venture' }, tasks: [
  { uid: 't1', task_number: 4, title: 'Synthetic update', type: 'task', column: 'in_progress', state: 'open', due_at: null, blocked: false, needs_reassignment: false, link: '/projects/7/work?item=t1' },
] }], compliance: [], has_more: false };
const NONE = { projects: [], compliance: [], has_more: false };
const OFF = () => json({ error: 'agent_engine_off' }, 404);
const DOWN = () => json({ detail: 'Unreadable.' }, 503);
const PENDING = () => new Promise(() => {});

const USERS = {
  admin: { id: 1, role: 'admin', is_super_admin: 0 },
  founder: { id: 2, role: 'founder' },
  investor: { id: 3, role: 'investor' },
  superAdmin: { id: 4, role: 'admin', is_super_admin: 1 },
};
// The three homes this issue names: the licence the card is mounted for, and who reads it.
const ROLES = [['HQ', 'admin', USERS.admin], ['Founder', 'founder', USERS.founder], ['Investor', 'investor', USERS.investor]];

/** Mount the card for `user`; `answers` is the queue of replies to GET /teams/me/tasks. */
async function mount(props, user, answers) {
  const restore = installDocument('', { focus: true });
  if (user) localStorage.setItem('user', JSON.stringify(user));
  const previous = globalThis.fetch;
  const calls = [];
  const queue = [...answers];
  globalThis.fetch = async (u, o = {}) => {
    const url = String(u); const method = o.method || 'GET';
    calls.push({ url, method });
    if (/\/auth\/me/.test(url)) return json(user || {}, user ? 200 : 401);
    if (/\/teams\/me\/tasks/.test(url)) {
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return typeof next === 'function' ? next() : json(next);
    }
    return json({ detail: 'Not found' }, 404);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(MyTasks, { testId: 'mt', ...props })))));
  await settle();
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const all = (id) => nodes().filter((n) => propsOf(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
  const tag = (name) => nodes().filter((n) => n.tagName === name);
  return {
    calls, by, all, propsOf, settle, tag,
    tasks: () => calls.filter((c) => /\/teams\/me\/tasks/.test(c.url)),
    text: (n) => text(n ?? document.body),
    press: async (n) => { assert.ok(n, 'no such node'); await act(async () => { await propsOf(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    change: async (n, value) => { assert.ok(n, 'no such node'); await act(async () => { propsOf(n).onChange?.({ target: { value } }); }); await settle(); },
    /** Tab stops inside the card: buttons, links and selects, in document order. */
    stops: () => nodes().filter((n) => ['BUTTON', 'A', 'SELECT'].includes(n.tagName) && propsOf(n).tabIndex !== -1).map((n) => (n.tagName === 'SELECT' ? propsOf(n)['data-testid'] : text(n).trim())),
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
}

const ISSUE = /#\d{3,}|Worker part|burn-up|arrive with|agent_engine_off|AGENT_ENGINE/;

test('the words: four states, four chip words, and no rollout detail outside Operator details', () => {
  assert.equal(TASKS_OFF, 'Tasks aren’t available in this workspace yet.');
  assert.deepEqual(MY_TASKS_CHIP, { loading: 'Reading', retrying: 'Reading again', none: 'None', off: 'Not switched on', failed: 'Unavailable' });
  // Unavailable (a failed read) and Not switched on never share a word.
  const words = (s) => new Set(s.toLowerCase().match(/[a-z’]+/g));
  for (const w of words(MY_TASKS_CHIP.off)) assert.ok(!words(MY_TASKS_CHIP.failed).has(w), w);
  for (const line of [TASKS_OFF, ...Object.values(MY_TASKS_COPY), ...Object.values(MY_TASKS_SAY), ...Object.values(MY_TASKS_CHIP)]) {
    assert.doesNotMatch(line, ISSUE, line);
  }
  assert.match(OPERATOR_DETAILS.map(([, v]) => v).join(' '), /#3969.*#3994/);
  assert.match(OPERATOR_DETAILS[0][1], /^GET \/api\/teams\/me\/tasks → agent_engine_off$/);
  assert.deepEqual([USERS.admin, USERS.superAdmin, USERS.founder, USERS.investor, null, { role: 'partner' }].map(isPlatformStaff), [true, true, false, false, false, false]);
  assert.equal(isPlatformStaff({ role: 'super_admin' }), true);
  assert.deepEqual([countLabel(1), countLabel(0), countLabel(2, 'closed'), countLabel(1, 'all')], ['1 open', '0 open', '2 done', '1 task']);
  assert.deepEqual(emptyWords('open', 'today'), { narrowed: true, title: 'No open tasks are due today.', note: null, action: { key: 'clear-due', label: 'Clear date filter' } });
  assert.deepEqual(emptyWords('open', '').action, { key: 'show-done', label: 'Show done tasks' });
  assert.equal(emptyWords('closed', '').action, null, 'no action where pressing it changes nothing it promises');
  assert.equal(answeredSay('first', 1, 'open', ''), '', 'a first read is a status, not news');
  assert.equal(answeredSay('filter', 1, 'open', ''), '1 open task.');
  assert.equal(answeredSay('filter', 0, 'open', 'today'), 'No open tasks are due today.');
  assert.equal(answeredSay('retry', 1, 'open', ''), 'Tasks read. 1 open task.');
  assert.equal(answeredSay('retry', 0, 'open', ''), 'Tasks read. No open tasks.');
  const t0 = Date.UTC(2026, 11, 5, 9, 14); const t1 = Date.UTC(2026, 11, 5, 9, 16);
  assert.equal(triedAt([t0]), 'Tried at 09:14 UTC');
  assert.equal(triedAt([t0, t1, t1]), 'Tried at 09:14 and 09:16 UTC');
});

for (const [home, licence, user] of ROLES) {
  test(`${home}: loading, an empty list, unavailable and a failed read are four distinct states`, async () => {
    const seen = {};
    // 1 · Loading: busy, a status line and skeletons; no filters, no count, nothing announced.
    let m = await mount({ licence }, user, [PENDING]);
    try {
      assert.equal(m.propsOf(m.by('mt'))['aria-busy'], 'true');
      assert.equal(m.text(m.by('mt-chip')), 'Reading');
      assert.match(m.text(m.by('mt-loading')), /^Reading your tasks…$/);
      assert.ok(!m.by('mt-state') && !m.by('mt-due') && !m.by('mt-count'), 'filters or a count while reading');
      assert.equal(m.text(m.by('mt-say')), '');
      assert.deepEqual(m.stops(), [], 'a stop in a card that is reading');
      seen.loading = m.text(m.by('mt'));
    } finally { await m.unmount(); }

    // 2 · Available, empty: the filters, "0 open", None and Show done tasks.
    m = await mount({ licence }, user, [NONE]);
    try {
      assert.equal(m.propsOf(m.by('mt'))['aria-busy'], undefined);
      assert.ok(m.by('mt-state') && m.by('mt-due'), 'no filters over a returned list');
      assert.equal(m.text(m.by('mt-count')), '0 open');
      assert.equal(m.text(m.by('mt-empty-title')), 'No open tasks are assigned to you.');
      assert.equal(m.text(m.by('mt-none')), 'None');
      assert.deepEqual(m.stops(), ['mt-state', 'mt-due', 'Show done tasks']);
      assert.equal(m.text(m.by('mt-say')), '', 'a first read that answers is not announced');
      assert.ok(!m.by('mt-off') && !m.by('mt-error') && !m.by('mt-chip'));
      seen.empty = m.text(m.by('mt'));
    } finally { await m.unmount(); }

    // 3 · Unavailable: one sentence and the chip; no filters, no count, no live text, no rollout words.
    for (const answer of [OFF, { available: false }]) {
      m = await mount({ licence }, user, [answer]);
      try {
        assert.ok(m.text(m.by('mt-off')).includes(TASKS_OFF));
        assert.equal(m.text(m.by('mt-chip')), 'Not switched on');
        assert.ok(!m.by('mt-state') && !m.by('mt-due') && !m.by('mt-count') && !m.by('mt-empty'));
        assert.equal(m.text(m.by('mt-say')), '', 'unavailable is a fact about the page, not news');
        assert.equal(m.propsOf(m.by('mt-off')).role, undefined);
        if (licence === 'admin') {
          // HQ: platform staff see Operator details, collapsed, as the card's one stop.
          assert.deepEqual(m.stops(), ['Operator details']);
          assert.doesNotMatch(m.text(m.by('mt')), ISSUE, 'collapsed details leak a rollout word');
        } else {
          assert.equal(m.by('mt-operator'), undefined, `a ${licence} sees Operator details`);
          assert.deepEqual(m.stops(), []);
          assert.doesNotMatch(m.text(), ISSUE, `a ${licence} reads an issue number or rollout word`);
        }
        seen.off = m.text(m.by('mt-off'));
      } finally { await m.unmount(); }
    }

    // 4 · A failed read: dashed card, Unavailable, the two sentences, the time, Try again; announced once, politely.
    m = await mount({ licence }, user, [DOWN]);
    try {
      assert.match(m.propsOf(m.by('mt')).className, /border-dashed/);
      assert.equal(m.text(m.by('mt-chip')), 'Unavailable');
      assert.match(m.text(m.by('mt-failure')), /^Your tasks could not be read\.That is not the same as having none\.Tried at \d\d:\d\d UTC$/);
      assert.equal(m.propsOf(m.by('mt-failure')).role, undefined, 'a first failure is polite, not an alert');
      assert.equal(m.text(m.by('mt-say')), 'Your tasks could not be read.');
      assert.ok(!m.by('mt-state') && !m.by('mt-due') && !m.by('mt-count') && !m.by('mt-empty'), 'a failed read is never "none"');
      assert.deepEqual(m.stops(), ['Try again']);
      seen.failed = m.text(m.by('mt'));
    } finally { await m.unmount(); }

    // No two states read alike.
    assert.equal(new Set(Object.values(seen)).size, 4);
    assert.ok(!seen.off.includes('Unavailable') && !seen.failed.includes('Not switched on'));
  });
}

test('Operator details: staff only, a disclosure with aria-expanded and aria-controls, holding the route, switches, reach and issues', async () => {
  for (const [licence, user] of [['admin', USERS.admin], ['investor', USERS.superAdmin]]) {
    const m = await mount({ licence }, user, [OFF]);
    try {
      const btn = m.by('mt-operator');
      assert.ok(btn, `${licence}: no Operator details for platform staff`);
      assert.equal(m.propsOf(btn)['aria-expanded'], 'false');
      assert.equal(m.propsOf(btn)['aria-controls'], 'mt-diag');
      assert.equal(m.by('mt-operator-details'), undefined, 'open before it is pressed');
      await m.press(btn);
      assert.equal(m.propsOf(m.by('mt-operator'))['aria-expanded'], 'true');
      const details = m.by('mt-operator-details');
      assert.equal(m.propsOf(details).id, 'mt-diag');
      const words = m.text(details);
      for (const part of ['GET /api/teams/me/tasks → agent_engine_off', 'AGENT_ENGINE', 'TEAM_AGENTS_ENABLED', 'Platform-wide', '#3969', '#3994']) assert.ok(words.includes(part), part);
      assert.match(words, /Read\d\d:\d\d UTC$/);
      assert.deepEqual(m.stops(), ['Operator details'], 'the details are text, with no stops');
    } finally { await m.unmount(); }
  }
  // An investor reading their own Studio never gets the disclosure, even opened by hand.
  const own = await mount({ licence: 'investor' }, USERS.investor, [OFF]);
  try { assert.equal(own.by('mt-operator'), undefined); assert.equal(own.by('mt-operator-details'), undefined); } finally { await own.unmount(); }
});

for (const [home, licence, user] of ROLES) {
  test(`${home}: a failed read recovers to a populated list through Try again, which reads only this card`, async () => {
    const m = await mount({ licence }, user, [DOWN, DOWN, ONE]);
    try {
      assert.equal(m.tasks().length, 1);
      const others = m.calls.length - m.tasks().length;
      // Try again: reading again, disabled while it reads.
      await act(async () => { m.propsOf(m.by('mt-retry')).onClick(); });
      // (The next answer is a failure; while it is pending the card says so.)
      await m.settle();
      // Second failure: an alert, "still", two times.
      assert.equal(m.propsOf(m.by('mt-failure')).role, 'alert');
      assert.match(m.text(m.by('mt-failure')), /^Your tasks still could not be read\..*Tried at \d\d:\d\d and \d\d:\d\d UTC$/);
      assert.equal(m.text(m.by('mt-say')), '', 'the alert is the announcement; the polite region does not repeat it');
      assert.equal(m.tasks().length, 2);
      // A later retry recovers to the list.
      await m.press(m.by('mt-retry'));
      assert.equal(m.tasks().length, 3);
      assert.equal(m.calls.length - m.tasks().length, others, 'Try again read something other than this card');
      assert.equal(m.by('mt-error'), undefined);
      assert.equal(m.text(m.by('mt-count')), '1 open');
      assert.equal(m.all('mt-row').length, 1);
      assert.ok(m.by('mt-state') && m.by('mt-due'), 'filters once the list is back');
      assert.equal(m.text(m.by('mt-say')), 'Tasks read. 1 open task.');
      // Focus moves to the heading because Try again is gone.
      const h2 = m.tag('H2')[0];
      assert.equal(document.activeElement, h2);
      assert.equal(m.propsOf(h2).tabIndex, -1);
      assert.deepEqual(m.stops(), ['mt-state', 'mt-due', 'Synthetic update']);
    } finally { await m.unmount(); }
  });
}

test('Try again is aria-disabled while it reads, so a second press sends nothing', async () => {
  let release;
  const m = await mount({ licence: 'founder' }, USERS.founder, [DOWN, () => new Promise((r) => { release = r; })]);
  try {
    await m.press(m.by('mt-retry'));
    assert.equal(m.text(m.by('mt-chip')), 'Reading again');
    assert.equal(m.text(m.by('mt-retry')), 'Trying again…');
    assert.equal(m.propsOf(m.by('mt-retry'))['aria-disabled'], 'true');
    assert.equal(m.propsOf(m.by('mt'))['aria-busy'], 'true');
    assert.equal(m.text(m.by('mt-say')), 'Reading your tasks again.');
    await m.press(m.by('mt-retry'));
    assert.equal(m.tasks().length, 2, 'a press while reading sent another read');
    release(json(ONE));
    await m.settle();
    assert.equal(m.text(m.by('mt-count')), '1 open');
  } finally { await m.unmount(); }
});

test('filters: sent to the Worker, kept through a re-read and a failure, and the empty states\' actions move focus', async () => {
  const m = await mount({ licence: 'founder' }, USERS.founder, [ONE, NONE, NONE, DOWN]);
  try {
    // Due → Due today: the list reads again with Show and Due still drawn; it comes back empty.
    await act(async () => { m.propsOf(m.by('mt-due')).onChange({ target: { value: 'today' } }); });
    assert.ok(m.by('mt-state') && m.by('mt-due'), 'the filters left during a re-read');
    await m.settle();
    assert.match(m.tasks().at(-1).url, /state=open&due=today$/);
    assert.equal(m.text(m.by('mt-empty-title')), 'No open tasks are due today.');
    assert.equal(m.text(m.by('mt-say')), 'No open tasks are due today.');
    // Clear date filter: Due returns to Any date and focus moves to Due.
    await m.press(m.by('mt-empty-action'));
    assert.equal(m.propsOf(m.by('mt-due')).value, '');
    assert.equal(document.activeElement, m.by('mt-due'));
    assert.match(m.tasks().at(-1).url, /state=open$/);
    // Show done tasks: Show becomes Done and focus moves to Show; that read fails, and the filters stay.
    assert.equal(m.text(m.by('mt-empty-action')), 'Show done tasks');
    await m.press(m.by('mt-empty-action'));
    assert.equal(m.propsOf(m.by('mt-state')).value, 'closed');
    assert.equal(document.activeElement, m.by('mt-state'));
    assert.match(m.tasks().at(-1).url, /state=closed$/);
    assert.ok(m.by('mt-error'));
    assert.ok(m.by('mt-state') && m.by('mt-due'), 'a failure after a filter change dropped the filters');
    assert.match(m.text(m.by('mt-failure')), /Your filters are kept\./);
    assert.deepEqual(m.stops(), ['mt-state', 'mt-due', 'Try again']);
    assert.equal(m.by('mt-count'), undefined, 'a failed read shows a count');
  } finally { await m.unmount(); }
});

test('every home mounts the one card with no page-only sentence or prop', () => {
  const src = codeOnly(read('frontend/src/pages/work/MyTasks.jsx'));
  assert.doesNotMatch(src, /offReason|hideControlsWhenOff|WORK_OFF/, 'the card still takes a page sentence or prints WORK_OFF');
  for (const p of ['frontend/src/pages/hq/HqHomePage.jsx', 'frontend/src/pages/Dashboard.jsx', 'frontend/src/pages/studio/MultiLicenceStudio.jsx']) {
    const page = codeOnly(read(p));
    assert.match(page, /<MyTasks licence="(admin|founder|investor)" testId="[a-z-]+" \/>/, p);
    assert.doesNotMatch(page, /HQ_WORK_OFF|hideControlsWhenOff/, p);
  }
  assert.doesNotMatch(read('frontend/src/pages/hq/hqHomeModel.js'), /HQ_WORK_OFF/);
});
