/**
 * D4537 part 4 (#4537): the skill detail draws the evaluation as board SK-03's golden case × model matrix. Every cell
 * says its state in a word, only the Worker's `pass` reads as a pass, and a run that failed or gave no answer says why.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_skill_eval_matrix_4537.test.mjs
 *
 * Synthetic skills and cases; no request leaves the test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { adminHqSkillsApi } from '../src/lib/api/adminHqSkills.js';
import { Editor } from '../src/pages/hq/aiAgents/HqAiAgentsPage.jsx';
import SkillEvalMatrix from '../src/pages/hq/aiAgents/SkillEvalMatrix.jsx';
import { evalMatrix } from '../src/pages/hq/aiAgents/skillLifecycleModel.js';

const h = React.createElement;
const txt = (n) => n.textContent || (n.childNodes ?? []).map(txt).join('');
const cell = (model, result, detail = null, run_at = '2026-11-06 14:20:31') => ({ model, result, detail, run_at });
const EVALS = {
  models: ['model-a', 'model-b'], pass: 3, total: 8, not_evaluated: 2, meets_bar: false, last_run: '2026-11-07 09:05:00', pass_bar: { pass: 9, of: 10 },
  cases: [
    { uid: 'c1', name: 'Normal week', results: [cell('model-a', 'pass'), cell('model-b', 'pass', null, '2026-11-07 09:05:00')] },
    // Sent in the other order: cells are matched by the model's name.
    { uid: 'c2', name: 'Missing burn figure', results: [cell('model-b', 'fail', 'Expected "Not recorded".'), cell('model-a', 'pass')] },
    { uid: 'c3', name: 'Metric spike', results: [cell('model-a', 'not_run', 'The model gave no answer.'), cell('model-b', 'fail')] },
    { uid: 'c4', name: 'Empty week', results: [cell('model-a', 'not_evaluated', null, null)] },
  ],
};
const mount = async (evals) => { const ui = await mountContracts(h(SkillEvalMatrix, { evals }), '/hq/ai-agents/skills/sk1/edit'); await ui.flush(); return ui; };
const by = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
const all = (n) => [n, ...(n.childNodes ?? []).flatMap(all)];
const states = (ui, n) => all(n).map((x) => ui.props(x)?.['data-state']).filter(Boolean);

test('each case is read on each required model, by name, and a missing entry is not evaluated', () => {
  const m = evalMatrix(EVALS);
  assert.deepEqual(m.rows.map((r) => r.cells.map((c) => c.label)), [['Pass', 'Pass'], ['Pass', 'Fail'], ['Not run', 'Fail'], ['Not evaluated', 'Not evaluated']]);
  assert.equal(m.line, '4 cases × 2 models · last run 2026-11-07 09:05 UTC');
  assert.equal(evalMatrix({ ...EVALS, cases: EVALS.cases.slice(0, 1), models: ['model-a'], last_run: null }).line, '1 case × 1 model · last run Not recorded');
});

test('a run that did not pass says why, and the last run is the newest one', () => {
  const [ok, fail, both, none] = evalMatrix(EVALS).rows;
  assert.deepEqual([ok.problems, ok.last], [[], '2026-11-07 09:05 UTC']);
  assert.deepEqual(fail.problems, [{ model: 'model-b', text: 'Expected "Not recorded".' }]);
  assert.deepEqual(both.problems, [{ model: 'model-a', text: 'The model gave no answer.' }, { model: 'model-b', text: 'The reason is not recorded.' }]);
  assert.deepEqual([none.problems, none.last], [[], null], 'no run yet is not a problem with a reason, and has no date');
});

test('a result the page does not know is never a pass, and no matrix is not an empty one', () => {
  for (const odd of ['passed', 'toString', null]) {
    const [r] = evalMatrix({ models: ['m'], cases: [{ uid: 'x', name: 'X', results: [cell('m', odd)] }] }).rows;
    assert.deepEqual([r.cells[0].state, r.cells[0].label], ['unknown', 'Not recorded'], String(odd));
  }
  for (const bad of [null, undefined, {}, { cases: [] }, { models: [] }]) assert.equal(evalMatrix(bad), null);
});

test('the table and the phone cards show the same states, each in words', async () => {
  const ui = await mount(EVALS);
  const want = [['pass', 'pass'], ['pass', 'fail'], ['not_run', 'fail'], ['not_evaluated', 'not_evaluated']];
  for (const id of ['eval-row', 'eval-card']) {
    const rows = by(ui, id);
    assert.deepEqual(rows.map((r) => states(ui, r)), want, id);
    assert.match(txt(rows[1]), /Missing burn figure.*Fail.*model-b: Expected "Not recorded"\./, id);
    assert.match(txt(rows[2]), /Not run/, id);
    assert.match(txt(rows[3]), /Not evaluated.*No run yet/, id);
  }
  const page = txt(by(ui, 'skill-eval-matrix')[0]);
  assert.match(page, /Partly evaluated: 3 of 8 passed, 2 not evaluated yet\. 4 cases × 2 models/);
  assert.match(page, /Neither counts as a pass/);
  assert.ok(!page.includes('%'), 'the board counts runs, never a percentage');
});

test('no golden case and no evaluation read differently, and neither draws a table', async () => {
  const none = await mount({ models: ['model-a'], cases: [], total: 0 });
  assert.match(txt(by(none, 'skill-eval-matrix')[0]), /No golden cases yet/);
  const missing = await mount(null);
  assert.match(txt(by(missing, 'skill-eval-matrix')[0]), /Not recorded/);
  for (const ui of [none, missing]) assert.equal(by(ui, 'eval-row').length + by(ui, 'eval-card').length, 0);
});

test('the skill detail draws the matrix in place of the raw record, for a retired skill too', async () => {
  for (const status of ['draft', 'retired']) {
    const old = adminHqSkillsApi.get;
    adminHqSkillsApi.get = async () => ({
      skill: { uid: 'sk1', name: 'Investor update', purpose: 'p', steps: [], tools: [], output_kind: 'draft', status, version: 1, agents: 0, radar: { axes: [] }, area: null, level: null },
      reviewers: [], review: { open: null, approved: false, history: [] }, cases: [], evals: EVALS, freshness: null, versions: [], retired: null,
    });
    try {
      const ui = await mountContracts(h(Editor, { view: { skill: 'sk1' }, viewerUid: 'u-1' }), '/hq/ai-agents/skills/sk1/edit');
      await ui.flush(); await ui.flush();
      assert.equal(by(ui, 'eval-row').length, 4, status);
      const page = txt(by(ui, 'ai-agents-skill-editor')[0]);
      assert.equal(page.split('Evaluation results').length - 1, 1, status);
    } finally { adminHqSkillsApi.get = old; }
  }
});
