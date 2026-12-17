/**
 * #10483 (D10483) — a thesis-fit figure is never drawn without how many of the
 * four criteria it rests on.
 *
 * WHAT IS PINNED, in both models that draw the figure:
 *   - one known, matching criterion: the figure with "1 of 4 criteria recorded"
 *     (the deal case's line; the Deal Flow cell's title and its export word);
 *   - a figure whose read carries no coverage: no number at all;
 *   - zero known: "Not enough recorded" and no number;
 *   - no thesis: "Set your thesis", with the path to where a thesis is set.
 * Synthetic reads only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/thesis_fit_coverage.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { caseView } from '../src/pages/deal/dealFrameModel.js';
import { THESIS_PATH, fitCell, fitCoverage } from '../src/pages/investor/dealflow/flowModel.js';

const ONE = { state: 'recorded', score: 100, confidence_label: 'Low', coverage: { recorded: 1, total: 4 },
  criteria: [{ key: 'sector', state: 'match' }, { key: 'stage', state: 'not_set' }, { key: 'region', state: 'not_set' }, { key: 'ticket', state: 'not_recorded' }] };
const caseFit = (fit) => caseView({ status: 'ready', data: { thesis_fit: { state: 'recorded', fit } } }).fit;

test('#10483 one known matching criterion: the figure with "1 of 4 criteria recorded", in both models', () => {
  assert.equal(caseFit(ONE).line, 'Fit to my thesis 100 (Low) · 1 of 4 criteria recorded');
  const cell = fitCell(ONE);
  assert.equal(cell.word, '100');
  assert.equal(cell.title, 'Fit to my thesis 100, low confidence · 1 of 4 criteria recorded');
  assert.equal(cell.coverage, '1 of 4 criteria recorded');
  assert.equal(fitCoverage({ coverage: { recorded: 0, total: 4 } }), '0 of 4 criteria recorded');
});

test('#10483 a figure with no coverage shows no number', () => {
  const bare = { ...ONE, coverage: undefined };
  assert.notEqual(caseFit(bare).state, 'recorded');
  assert.equal(caseFit(bare).line?.includes('100') ?? false, false);
  assert.equal(fitCell(bare).kind, 'not_enough');
  assert.equal(fitCell({ ...ONE, coverage: { recorded: 5, total: 4 } }).kind, 'not_enough', 'an impossible count is no count');
});

test('#10483 zero known: Not enough recorded, and no number', () => {
  const none = { state: 'not_enough_recorded', score: null, coverage: { recorded: 0, total: 4 } };
  const cell = fitCell(none);
  assert.equal(cell.kind, 'not_enough');
  assert.doesNotMatch(String(cell.word) + String(cell.title), /\d+ of 4|\b100\b/);
  const v = caseView({ status: 'ready', data: { thesis_fit: { state: 'not_recorded', reason: 'Too little is recorded about this venture to work out fit against your thesis.', fit: none } } }).fit;
  assert.deepEqual(v, { state: 'not_recorded', line: 'Too little is recorded about this venture to work out fit against your thesis.' });
});

test('#10483 no thesis: Set your thesis, with the path to set it', () => {
  const cell = fitCell({ state: 'not_set', score: null, coverage: { recorded: 0, total: 4 } });
  assert.deepEqual([cell.kind, cell.word], ['not_set', 'Set your thesis']);
  assert.equal(THESIS_PATH, '/account/portfolio/settings?from=deal-flow#my-thesis');
});
