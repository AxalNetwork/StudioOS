/**
 * D10629 part 5 (#10629, board ROS-03): step 1 of the investor setup. The rules over the Worker's setup shapes, then the step and
 * the finish page mounted. Every person is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/investor_context_10629.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { h, mountForm, propsOf, textOf } from './_form_d695.mjs';
import * as m from '../src/pages/studio/investorContextModel.js';
import InvestorContext from '../src/pages/studio/InvestorContext.jsx';
import { onboardingSetupApi } from '../src/lib/api/onboardingSetup.js';
import { investorFundHref } from '../src/lib/onboarding.js';
import { INVESTOR_PROFILE_TYPES } from '../../cloudflare-worker/src/services/lpApplications.ts';

const c = (key, state, passes, more = {}) => ({ key, state, passes, ...more });
const setup = (permission, review = c('review', 'not_yet', false)) => ({ setup: { checks: [permission, review, c('ai_budget', 'available', true, { remaining_microusd: 1500000 })] } });
const OPEN = c('permission', 'granted', true);

test('every type the Worker keeps has a name here, and the LP relationship is its own', () => {
  assert.deepEqual(Object.keys(m.INVESTOR_TYPE_LABELS).sort(), [...INVESTOR_PROFILE_TYPES].sort());
  assert.deepEqual(m.INVESTOR_CONTEXTS.map((x) => x.value), ['axal_lp', 'fund_gp']);
  assert.equal(m.savedTypeLabel('angel'), 'Angel investor');
  for (const v of ['axal_lp', 'fund_gp', undefined, '']) assert.equal(m.savedTypeLabel(v), null);
});

test('a card says what is open, and a read that failed never reads as open', () => {
  const lp = (r) => m.contextCard('investor_lp', r), fund = (r) => m.contextCard('investor_fund', r);
  assert.deepEqual([lp(setup(OPEN)).state, lp(setup(OPEN)).first], ['not_yet', 'Read about the fund']);
  assert.match(lp(setup(OPEN, c('review', 'declined', false))).why, /stay closed/);
  assert.match(lp(setup(OPEN, c('review', 'unreadable', false))).why, /could not be read/);
  assert.deepEqual([fund(setup(OPEN)).state, fund(setup(OPEN)).first], ['granted', 'Open Fund']);
  const none = fund(setup(c('permission', 'no_licence', false)));
  assert.equal(none.state, 'no_licence'); assert.match(none.why, /Institutional plan/); assert.equal(none.first, 'Nothing yet.');
  assert.match(lp(setup(c('permission', 'not_yet', false, { reason: 'membership_review' }))).why, /membership review/);
  assert.equal(fund(setup(c('permission', 'expired', false))).first, 'Nothing yet.');
  for (const r of [{ error: true }, { setup: null }, setup(c('permission', 'unreadable', false))]) assert.deepEqual([lp(r).state, lp(r).first], ['unreadable', 'Not known yet.']);
  assert.equal(lp(undefined).state, null);
});

test('the fund opens for an LP relationship whatever the skipped intent says, and only for the roles admitted', () => {
  assert.equal(investorFundHref('investor', null, 'axal_lp'), '/spinout-lab/investor-workspace');
  assert.equal(investorFundHref('exploring', 'yes_now', 'axal_lp'), null);
  assert.equal(investorFundHref('investor', 'no', 'fund_gp'), null);
  assert.equal(investorFundHref('investor', 'maybe'), '/spinout-lab/investor-workspace');
});

test('the step: each context reads its own state, a choice stores its value, and an older answer is named', async (t) => {
  let fail = false; const asked = [], chosen = [];
  t.mock.method(onboardingSetupApi, 'setup', async ({ context }) => { asked.push(context); if (fail && context === 'investor_fund') throw new Error('down'); return context === 'investor_fund' ? setup(c('permission', 'no_licence', false)) : setup(OPEN); });
  const ui = await mountForm(h(InvestorContext, { value: 'angel', onChange: (v) => chosen.push(v) }));
  const by = (id) => ui.by(id);
  try {
    await ui.flush();
    assert.deepEqual(asked, ['investor_lp', 'investor_fund']);
    assert.match(textOf(by('investor-context-axal_lp')), /Not yet.*Read about the fund/); assert.match(textOf(by('investor-context-fund_gp')), /No licence available.*You can still choose this/);
    assert.match(textOf(by('investor-context-kept')), /Angel investor.*stays unless/);
    const radio = ui.nodes().find((n) => n.tagName === 'INPUT' && propsOf(n).value === 'axal_lp');
    await act(async () => propsOf(radio).onChange()); assert.deepEqual(chosen, ['axal_lp']);
    await ui.render(h(InvestorContext, { value: 'axal_lp', onChange() {} })); assert.equal(by('investor-context-kept'), undefined);
  } finally { await ui.unmount(); }
  fail = true;
  const bad = await mountForm(h(InvestorContext, { value: null, onChange() {} }));
  try {
    await bad.flush(); assert.match(textOf(bad.by('investor-context-fund_gp')), /Unreadable.*Not known yet/); assert.match(textOf(bad.by('investor-context-axal_lp')), /Read about the fund/);
    fail = false; await bad.click('Try again'); await bad.flush(); assert.match(textOf(bad.by('investor-context-fund_gp')), /No licence available/);
  } finally { await bad.unmount(); }
});
