// #10406 (D10406) — "How agents are doing" says when it read its window in part.
// `evalRow` renders a median the Worker could not compute and a withheld cost
// as words, never a dash or $0; `evalCoverage` gives the as-of time and, when a
// population was cut, which figures are partial and why; the page shows both,
// and the complete state's rows are unchanged. Every fixture is made up.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/agent_evaluation_coverage.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { COST_WITHHELD, MEDIAN_UNAVAILABLE, evalCoverage, evalRow } from '../src/pages/team/engineModel.js';
import AgentEvaluation from '../src/pages/team/AgentEvaluation.jsx';

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function mount(element, routes) {
  const restore = installDocument();
  try { window.localStorage.setItem('token', 'synthetic'); } catch { /* no storage */ }
  const previous = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => {
    const url = String(u); const method = o.method || 'GET';
    for (const [re, answer] of routes) if (re.test(`${method} ${url}`)) return answer(url);
    return json({ detail: 'Not found' }, 404);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => root.render(h(MemoryRouter, null, element)));
  await settle();
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
  return {
    all, by: (id) => all(id)[0], text: (n) => text(n ?? document.body),
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
}

const TEAM = [
  { uid: 'a1', role_key: 'general_counsel', status: 'active', persona: { key: 'vesta', name: 'Vesta' } },
  { uid: 'a2', role_key: 'investor_relations', status: 'active', persona: { key: 'aurel', name: 'Aurel' } },
];
const RATED = { role_key: 'general_counsel', decided: 48, acceptance: 0.82, edit: 0.11, discard: 0.07, median_decision_h: 3.2, open_past_3d: 1, expired: 0, cost_per_accepted: { available: true, value_microusd: 140_000 }, refused: [] };
const COVER = (o = {}) => ({
  as_of: '2030-03-20 12:00:00', since: '2030-02-18 12:00:00',
  basis: { proposals: 'ai_rail_proposals.created_at', runs: 'agent_task_runs.created_at' },
  proposals: { complete: true, observed: 4200, total: 4200 }, runs: { complete: true, observed: 900, total: 900 },
  median_rows_max: 5000, cost_per_accepted: 'window_run_charges_over_window_accepted_and_edited', ...o,
});

test('evalRow: an unavailable median and a withheld cost are words; the complete row is unchanged', () => {
  // Mutation checked: reading the unavailable median with `hours()` alone → "—", and this fails.
  const cut = evalRow({ ...RATED, median_decision_h: { available: false, reason: 'row_cap_reached' }, cost_per_accepted: { available: false, reason: 'incomplete' } });
  assert.deepEqual([cut.median, cut.cost, cut.partial], [MEDIAN_UNAVAILABLE, COST_WITHHELD, true]);
  assert.doesNotMatch(`${cut.median} ${cut.cost}`, /—|\$0|^0$/);
  assert.deepEqual([cut.accepted, cut.edited, cut.discarded], ['82%', '11%', '7%'], 'counts cover the whole window and still show');
  const whole = evalRow(RATED);
  assert.deepEqual([whole.median, whole.cost, whole.partial], ['3.2 h', '$0.14', false]);
  assert.equal(evalRow({ ...RATED, cost_per_accepted: { available: false } }).cost, 'Not recorded', 'an unknown charge still reads Not recorded');
});

test('evalCoverage: the as-of time; in part, which population and why; none sent is null', () => {
  // Mutation checked: `partial` from `proposals.complete` alone → the runs-cut case reads complete.
  assert.equal(evalCoverage(undefined), null);
  const whole = evalCoverage(COVER());
  assert.deepEqual([whole.asOf, whole.partial, whole.text], ['As of 20 Mar 2030, 12:00 UTC', false, null]);
  assert.match(whole.basis, /run charges over its accepted and edited proposals: two counts/);
  const cut = evalCoverage(COVER({ proposals: { complete: false, observed: 5_400, total: 6_000 } }));
  assert.equal(cut.partial, true);
  assert.match(cut.text, /^Read in part: 5,400 of 6,000 proposals are in every figure\. More than 5,000 decisions/);
  assert.match(cut.text, /cost per accepted is withheld/);
  assert.equal(evalCoverage(COVER({ runs: { complete: false, observed: 10, total: 12 } })).partial, true);
  assert.equal(evalCoverage(COVER({ as_of: null })).asOf, 'As of: Not recorded');
});

test('the page: complete shows the as-of time and unchanged rows; in part adds the sentence and words for withheld figures', async () => {
  const body = (coverage, row = RATED) => ({ days: 30, roles: [row], skills: [], coverage });
  const whole = await mount(h(AgentEvaluation, { scope: 'company', id: 'c1', team: TEAM }), [[/evaluation\?days=30$/, () => json(body(COVER()))]]);
  try {
    assert.match(whole.text(whole.all('eval-row')[0]), /^Vesta82%11%7%3\.2 h10\$0\.14None$/);
    assert.equal(whole.text(whole.by('eval-as-of')), 'As of 20 Mar 2030, 12:00 UTC');
    assert.equal(whole.by('eval-partial'), undefined);
    assert.match(whole.text(whole.by('eval-basis')), /two counts, not one proposal’s cost/);
  } finally { await whole.unmount(); }
  const cutRow = { ...RATED, median_decision_h: { available: false, reason: 'row_cap_reached' }, cost_per_accepted: { available: false, reason: 'incomplete' } };
  const cut = await mount(h(AgentEvaluation, { scope: 'company', id: 'c1', team: TEAM }),
    [[/evaluation\?days=30$/, () => json(body(COVER({ proposals: { complete: false, observed: 5_400, total: 6_000 } }), cutRow))]]);
  try {
    assert.match(cut.text(cut.by('eval-partial')), /Read in part: 5,400 of 6,000 proposals/);
    const row = cut.text(cut.all('eval-row')[0]);
    assert.ok(row.includes(MEDIAN_UNAVAILABLE) && row.includes(COST_WITHHELD), row);
    assert.match(cut.text(cut.by('eval-cards')), /Median Not available: too many decisions to read .* Per accepted Withheld: window read in part/);
  } finally { await cut.unmount(); }
  const old = await mount(h(AgentEvaluation, { scope: 'company', id: 'c1', team: TEAM }), [[/evaluation\?days=30$/, () => json({ days: 30, roles: [RATED], skills: [] })]]);
  try {
    assert.equal(old.by('eval-as-of'), undefined, 'no coverage sent, nothing claimed');
    assert.equal(old.by('eval-partial'), undefined);
  } finally { await old.unmount(); }
});
