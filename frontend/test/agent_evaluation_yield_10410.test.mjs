// #10410 (D10410) — "How agents are doing" shows unchanged acceptance, words changed per edit, tasks accepted and
// reopened tasks, each with what it is out of. A figure under the floor or not available is words: never a number,
// never 0. Every fixture is made up.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/agent_evaluation_yield_10410.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { YIELD_BASIS, evalYield } from '../src/pages/team/engineModel.js';
import AgentEvaluation from '../src/pages/team/AgentEvaluation.jsx';

const h = React.createElement;
const ROW = {
  role_key: 'general_counsel', decided: 145, acceptance: 0.793, edit: 0.166, discard: 0.207, median_decision_h: 3.2, open_past_3d: 1, expired: 0,
  cost_per_accepted: { available: true, value_microusd: 140_000 }, refused: [],
  accepted_unchanged: { rate: 0.586, n: 145, of: 'decided_proposals' },
  editing_effort: { available: true, median: 0.25, n: 23, not_read: 1 },
  task_yield: { rate: 0.629, n: 175, of: 'ended_tasks', accepted: 110, pending: 25 },
  reopened: { count: 6, n: 200 }, unlinked_proposals: 5,
};
const FEW = {
  ...ROW, role_key: 'investor_relations', decided: 4, acceptance: null, edit: null, discard: null, note: 'Too few decisions to rate (4)',
  accepted_unchanged: { rate: null, n: 4, of: 'decided_proposals' }, editing_effort: { available: false, reason: 'too_few_decisions', n: 1, not_read: 0 },
  task_yield: { rate: null, n: 6, of: 'ended_tasks', accepted: 4, pending: 0 }, reopened: { count: 0, n: 6 }, unlinked_proposals: 0,
};
const cells = (r) => Object.fromEntries(evalYield(r).map((x) => [x.key, `${x.value}|${x.of}`]));

test('evalYield: each figure with what it is out of', () => {
  assert.deepEqual(cells(ROW), {
    unchanged: '59%|of 145 decisions', effort: '25%|median of 23 edits, 1 not recorded', yield: '63%|of 175 finished tasks, 25 still open',
    reopened: '6|of 200 tasks', unlinked: '5|',
  });
  assert.equal(evalYield({ role_key: 'x', decided: 3 }), null, 'an older Worker sends none: nothing is claimed');
});

test('evalYield: under the floor or not available is words, never a number or 0', () => {
  assert.deepEqual(cells(FEW), { unchanged: 'Too few decisions to rate (4)|', effort: 'Too few decisions to rate (4)|', yield: 'Too few finished tasks to rate (6)|', reopened: '0|of 6 tasks' });
  const effort = (reason) => evalYield({ ...ROW, editing_effort: { available: false, reason, n: 0, not_read: 3 } }).find((x) => x.key === 'effort');
  for (const [reason, words] of [['no_edited_proposals', 'No edited proposals'], ['payload_not_recorded', 'Not recorded'], ['row_cap_reached', 'Not available: too many edits to read'], ['a_new_reason', 'Not recorded']]) {
    assert.deepEqual([effort(reason).value, effort(reason).of], [words, '']);
    assert.doesNotMatch(effort(reason).value, /\d|%|—/);
  }
});

test('the page: the figures sit under each role, in the table and on a card, beside the read time', async () => {
  const restore = installDocument();
  try { window.localStorage.setItem('token', 'synthetic'); } catch { /* no storage */ }
  const previous = globalThis.fetch;
  const body = { days: 30, roles: [ROW, FEW, { role_key: 'cto', decided: 0, refused: [] }], skills: [], as_of: '2030-03-20T12:00:00.000Z',
    coverage: { as_of: '2030-03-20 12:00:00', proposals: { complete: true }, runs: { complete: true } } };
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AgentEvaluation, { scope: 'company', id: 'c1', team: [] }))));
    for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); });
    const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
    const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
    const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
    const all = (id) => walk(document.body).filter((n) => props(n)['data-testid'] === id).map(text);
    const first = 'Accepted unchanged59% of 145 decisionsWords changed per edit25% median of 23 edits, 1 not recordedTasks accepted63% of 175 finished tasks, 25 still openReopened6 of 200 tasksProposals with no task5';
    for (const id of ['eval-yield', 'eval-yield-card']) {
      assert.equal(all(id).length, 2, `${id}: a role the Worker sent no figures for has no second line`);
      assert.equal(all(id)[0], first);
      assert.doesNotMatch(all(id)[1], /%/, 'nothing under the floor is a percentage');
    }
    assert.deepEqual(all('eval-yield-basis'), [YIELD_BASIS]);
    assert.deepEqual(all('eval-as-of'), ['As of 20 Mar 2030, 12:00 UTC']);
  } finally { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); }
});
