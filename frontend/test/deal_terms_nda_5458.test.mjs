/**
 * D5458 part 7 (#5458) — before the venture's NDA, the deal page says the terms wait for the NDA. A term the Worker
 * withheld (`nda_required` on the deal) is never "Not recorded", and no one is asked to commit to terms they have not
 * been shown. A deal without the flag reads as before.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_terms_nda_5458.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AFTER_NDA, AFTER_NDA_WHY, financialStrip, termsAtGlance } from '../src/pages/deal/dealFrameModel.js';
import { commitAction, proposedTerms, roundLines } from '../src/pages/deal/dealWorkModel.js';
import { FinancialStrip } from '../src/pages/deal/DealFrame.jsx';
import DealFreePlan from '../src/components/deals/DealFreePlan.jsx';
import { AskCell } from '../src/pages/investor/dealflow/FlowCells.jsx';
import { flowRows } from '../src/pages/investor/dealflow/flowModel.js';

const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const HELD = { id: 1, status: 'active', project_name: '[Harbor Ledger]', instrument: 'SAFE', currency: 'USD', nda_required: true, released_terms: { status: 'nda_required' } };
const BARE = { ...HELD, nda_required: undefined, released_terms: { status: 'no_release' } };

test('the strip and the terms say After the NDA for what was withheld, and still show the instrument', () => {
  const strip = Object.fromEntries(financialStrip(HELD).map((c) => [c.key, c]));
  assert.equal(strip.instrument.value, 'SAFE');
  for (const k of ['round', 'committed', 'minimum', 'closes']) assert.deepEqual([strip[k].state, strip[k].value, strip[k].reason], ['nda', AFTER_NDA, AFTER_NDA_WHY], k);
  assert.ok(termsAtGlance(HELD).every((t) => t.value === AFTER_NDA));
  const rows = proposedTerms(HELD).filter((r) => r.missing);
  assert.ok(rows.length >= 7 && rows.every((r) => r.value !== 'Not recorded'), 'nothing withheld is said to be unrecorded');
  assert.equal(proposedTerms(HELD).find((r) => r.label === 'Round size').source, AFTER_NDA_WHY);
  const out = html(h(FinancialStrip, { cells: financialStrip(HELD) }));
  assert.match(out, /After the NDA/); assert.doesNotMatch(out, /Not recorded|\$/);
});

test('a deal with no flag reads as before', () => {
  assert.ok(financialStrip(BARE).filter((c) => c.key !== 'instrument').every((c) => c.value === 'Not recorded' && c.state === 'nr'));
  assert.ok(termsAtGlance(BARE).every((t) => t.value === 'Not recorded'));
  assert.equal(proposedTerms(BARE).find((r) => r.label === 'Round size').value, 'Not recorded');
});

test('Commit is not offered before the terms are shown; an existing pending commitment can still change', () => {
  const none = { state: 'none' };
  assert.equal(commitAction(HELD, none).kind, null);
  assert.match(commitAction(HELD, none).reason, /NDA with the venture is in force\. Sign it in Documents, then commit\./);
  assert.equal(commitAction(BARE, none).kind, 'commit');
  assert.equal(commitAction(HELD, { state: 'ready', confirmed: false, row: { id: 1 } }).kind, 'change');
});

test('the Free plan card and the deal flow say it too', () => {
  const card = html(h(DealFreePlan, { deal: { ...HELD, plan_limited: true, my_commitment: null } }));
  assert.match(card, /After the NDA/); assert.doesNotMatch(card, /Not recorded<\/dd>/);
  const flow = (item) => flowRows('mine', { flow: { items: [{ deal_id: 1, venture: '[Harbor Ledger]', ask: null, stage: 'sourcing', ...item }] }, deals: [] })[0];
  assert.match(html(h(AskCell, { row: flow({ nda_required: true }) })), />Ask after the NDA</);
  assert.match(html(h(AskCell, { row: flow({}) })), />Ask not recorded</);
});

test('the round says its totals wait for the NDA, never that nothing is committed', () => {
  const held = { investors: null, confirmed_total: null, pending_total: null, currency: 'USD', nda_required: true };
  assert.deepEqual(roundLines({ status: 'ready', data: held }, HELD), { state: 'withheld', why: AFTER_NDA_WHY });
  assert.equal(roundLines({ status: 'ready', data: { investors: 0, confirmed_total: 0, pending_total: 0, currency: 'USD' } }, BARE).state, 'ready');
});
