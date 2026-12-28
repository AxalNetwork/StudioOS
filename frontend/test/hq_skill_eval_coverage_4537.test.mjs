/**
 * D4537 part 3 (#4537): the skill detail's Evaluation card never calls missing results a failure. The Worker sends
 * `not_evaluated` with every summary; "below the bar" needs all the required runs. The card and the catalogue row,
 * which already told these apart, agree on every state.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evalLine } from '../src/pages/hq/aiAgents/skillLifecycleModel.js';
import { evalState } from '../src/pages/hq/aiAgents/aiAgentsModel.js';
import { NOT_RECORDED } from '../src/lib/absence.js';

const ev = (over) => ({ total: 10, pass: 0, not_evaluated: 0, meets_bar: false, ...over });

test('missing runs are counted as missing, never as below the bar', () => {
  assert.equal(evalLine(ev({ not_evaluated: 10 })), 'Not evaluated: none of the 10 required runs has a result');
  assert.equal(evalLine(ev({ pass: 6, not_evaluated: 4 })), 'Partly evaluated: 6 of 10 passed, 4 not evaluated yet');
  assert.equal(evalLine(ev({ pass: 0, not_evaluated: 1 })), 'Partly evaluated: 0 of 10 passed, 1 not evaluated yet', 'nine failures and one missing run still leave the bar undecided');
  for (const n of [1, 5, 10]) assert.ok(!/bar/.test(evalLine(ev({ not_evaluated: n }))), String(n));
});

test('a complete evaluation still says which side of the bar it is on, and nothing required is not recorded', () => {
  assert.equal(evalLine(ev({ pass: 9, meets_bar: true })), '9 of 10 passed, at or above the bar');
  assert.equal(evalLine(ev({ pass: 3 })), '3 of 10 passed, below the bar');
  assert.equal(evalLine(ev({ total: 0 })), NOT_RECORDED);
  assert.equal(evalLine(null), NOT_RECORDED);
});

test('the card and the catalogue row agree on every state', () => {
  for (const [e, state, words] of [
    [ev({ not_evaluated: 10 }), 'not_evaluated', /^Not evaluated/], [ev({ pass: 6, not_evaluated: 4 }), 'partial', /^Partly evaluated/],
    [ev({ pass: 3 }), 'below_bar', /below the bar$/], [ev({ pass: 9, meets_bar: true }), 'meets_bar', /at or above the bar$/],
  ]) { assert.equal(evalState(e), state); assert.match(evalLine(e), words); }
});

test('the Evaluation card draws this line from the Worker\'s summary', () => {
  const page = readFileSync(new URL('../src/pages/hq/aiAgents/SkillLifecycle.jsx', import.meta.url), 'utf8');
  assert.match(page, /data-testid="skill-evals"[\s\S]{0,400}\{evalLine\(data\.evals\)\}/);
});
