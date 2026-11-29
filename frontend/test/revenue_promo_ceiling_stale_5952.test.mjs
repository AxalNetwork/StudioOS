/** D5952 owner answer A: a promo report made against a ceiling that has since changed.
 *
 * The dated Issued figure stays, marked "Stale · ceiling changed" (the shared word-and-shape
 * mark); Remaining stays hidden until a report for the held ceiling arrives; a ceiling that
 * either side does not state is never read as a change. Synthetic envelopes only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { CEILING_CHANGED, promoMetricFacts } from '../src/pages/hq/revenue/revenueModel.js';
import { PromotionsSection } from '../src/pages/hq/revenue/Promotions.jsx';
import { Figure } from '../src/pages/hq/revenue/RevenueStates.jsx';

const period = '2026-Q4';
const REPORTED = '2026-11-21T00:00:00Z';
const metric = (lines, state = 'complete') => ({ key: 'promo_issued_per_licence', state, period, values: { by_licence: lines }, source: 'Recorded source', currencies: ['EUR'], incomplete_rows: 0, incomplete_detail: {} });
const summary = (m) => ({ metrics: { promo_issued_per_licence: m }, token_cost: { available: false }, usage_coverage: { available: true, period, by_licence: [] }, licence_fees: { available: true, by_currency: [], active_without_fee: 0 }, promos: { available: true, active_codes: 0, redemptions: 0 } });
const held = (ceiling) => ({ licence_uid: 'fr', brand_name: 'Axal France', period, ceiling_cents: ceiling, currency: 'EUR', issued_cents: null, issued_available: false, remaining_cents: null });
const line = (ceiling, extra = {}) => ({ licence_uid: 'fr', currency: 'EUR', ceiling_cents: ceiling, issued_cents: 5000, issued_state: 'reported', reported_at: REPORTED, ...extra });
const html = (el) => render(React.createElement(MemoryRouter, null, el));
const text = (h) => h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const section = (row, m) => html(React.createElement(PromotionsSection, { summary: summary(m), ceilings: { available: true, current_period: period, items: [row] }, coverage: { available: true, by_licence: [] }, period }));

test('a changed ceiling keeps the dated Issued figure, marked Stale · ceiling changed, and hides Remaining', () => {
  const facts = promoMetricFacts(summary(metric([line(20000)])), held(30000), period);
  assert.equal(CEILING_CHANGED, 'Stale · ceiling changed');
  assert.equal(facts.ceilingChanged, true);
  assert.equal(facts.issued.state, 'stale');
  assert.match(facts.issued.text, /50\.00/);
  assert.equal(facts.issued.label, CEILING_CHANGED);
  assert.deepEqual(facts.remaining, { state: 'not_recorded', text: null });
  assert.equal(facts.reportedAt, REPORTED);
});

test('the page draws the mark beside the dated figure and no Remaining computed from the wrong ceiling', () => {
  const out = text(section(held(30000), metric([line(20000)])));
  assert.match(out, /50\.00 Stale · ceiling changed/);
  assert.match(out, /Reported 2026-11-21T00:00:00Z/);
  // 300.00 − 50.00 or 200.00 − 50.00 would be a Remaining from a ceiling the report does not describe.
  assert.doesNotMatch(out, /250\.00|150\.00/);
  assert.match(out, /Not recorded/);
});

test('a matching report restores Remaining and carries no ceiling-changed mark', () => {
  const facts = promoMetricFacts(summary(metric([line(30000)])), held(30000), period);
  assert.equal(facts.ceilingChanged, false);
  assert.equal(facts.issued.state, 'recorded');
  assert.equal(facts.issued.label, undefined);
  assert.match(facts.remaining.text, /250\.00/);
  const out = text(section(held(30000), metric([line(30000)])));
  assert.match(out, /250\.00/);
  assert.doesNotMatch(out, /ceiling changed/);
});

test('an unknown ceiling on either side never invents a change', () => {
  for (const [reportCeiling, heldCeiling] of [[null, 30000], [30000, null], [undefined, 30000], [null, null]]) {
    const facts = promoMetricFacts(summary(metric([line(reportCeiling)])), held(heldCeiling), period);
    assert.equal(facts.ceilingChanged, false, `${reportCeiling} vs ${heldCeiling}`);
    assert.equal(facts.issued.state, 'recorded');
    assert.equal(facts.issued.label, undefined);
    assert.deepEqual(facts.remaining, { state: 'not_recorded', text: null });
  }
});

test('a report already stale by age keeps plain Stale unless the ceiling also changed', () => {
  const aged = promoMetricFacts(summary(metric([line(30000, { issued_state: 'stale' })])), held(30000), period);
  assert.equal(aged.issued.state, 'stale');
  assert.equal(aged.issued.label, undefined);
  assert.equal(aged.remaining.state, 'stale');
  const both = promoMetricFacts(summary(metric([line(20000, { issued_state: 'stale' })])), held(30000), period);
  assert.equal(both.issued.label, CEILING_CHANGED);
  assert.equal(both.remaining.text, null);
});

test('no usable report gives no mark at all', () => {
  const facts = promoMetricFacts(summary(metric([line(20000, { issued_state: 'not_reported', issued_cents: null })])), held(30000), period);
  assert.equal(facts.issued.text, null);
  assert.equal(facts.issued.label, undefined);
  assert.equal(facts.ceilingChanged, undefined);
});

test('Figure draws a figure label as the mark word and keeps the state description for screen readers', () => {
  const out = render(React.createElement(Figure, { figure: { state: 'stale', text: '€50.00', label: CEILING_CHANGED } }));
  assert.match(out, /data-value-state="stale"/);
  assert.match(text(out), /€50\.00 Stale · ceiling changed \(Stale: Shown with its age/);
  const plain = render(React.createElement(Figure, { figure: { state: 'stale', text: '€50.00' } }));
  assert.doesNotMatch(plain, /ceiling changed/);
});
