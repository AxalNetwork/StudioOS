// #10168: what Account › Billing and the phone Billing row show for each investor status read the Worker can return
// around a trial's end. A lapsed trial (before or after the nightly run, with its end date kept as history) shows Free:
// no Trial pill, no "trial ends", no "subscribed as". Synthetic reads only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { PlanHeader } from '../src/pages/account/AccountBilling.jsx';
import { planLine } from '../src/pages/account/accountPhone.js';

const noop = () => {};
const ready = (data) => ({ status: 'ready', data, message: '', reload: noop, set: noop });
const text = (el) => renderToStaticMarkup(h(MemoryRouter, null, el)).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const base = { renews_at: null, has_customer: false, quotas: {} };
const LAPSED = '2026-12-09T12:00:00.000Z';
const READS = {
  // Before the run: the route reports the effective status and drops the end.
  beforeRun: { ...base, tier: 'free', raw_tier: 'free', status: 'free', trial_ends_at: null },
  // After the run: the row keeps its end date as history, and the route returns it.
  afterRun: { ...base, tier: 'free', raw_tier: 'free', status: 'free', trial_ends_at: LAPSED },
};

for (const [name, data] of Object.entries(READS)) {
  test(`#10168 15: a lapsed trial (${name}) reads Free on every billing label`, () => {
    const t = text(h(PlanHeader, { role: 'investor', billing: ready(data) }));
    assert.match(t, /Investor Free free plan, nothing renews/);
    assert.doesNotMatch(t, /Trial|trial ends|9 Dec|subscribed as|Professional|renews 9/);
    assert.equal(planLine('investor', ready(data)), 'Investor · Free');
  });
}

test('#10168 15 control: a live trial still shows its pill and end date', () => {
  const t = text(h(PlanHeader, { role: 'investor', billing: ready({ ...base, tier: 'professional', raw_tier: 'professional', status: 'trialing', trial_ends_at: '2026-12-20T12:00:00.000Z' }) }));
  assert.match(t, /Investor Professional Trial trial ends 20 Dec 2026/);
  assert.equal(planLine('investor', ready({ ...base, tier: 'professional', status: 'trialing' })), 'Investor · Professional');
});

test('#10168 15 control: the read before the fix showed a lapsed trial as live', () => {
  // The stale shape main returned before #10168: tier applies Free, but the row still says trialing Professional.
  const t = text(h(PlanHeader, { role: 'investor', billing: ready({ ...base, tier: 'free', raw_tier: 'professional', status: 'trialing', trial_ends_at: LAPSED }) }));
  assert.match(t, /Trial/);
  assert.match(t, /subscribed as Professional, Free applies · trial ends 9 Dec 2026/);
});
