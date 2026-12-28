/**
 * D4652 part 2 (#4652) — one statement of what pays for an AI run, on Pricing, the audience pages, checkout and Help.
 * Free has no allowance (planAllowance.ts, D783); a paid plan's monthly allowance resets on the UTC calendar month
 * (aiBudget.ts); the allowance is never called a token balance (D785). Invented catalogue rows only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pricing_ai_funding_d4652_p2.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderedText } from './_renderedText.mjs';
import { codeOnly } from './_codeOnly.mjs';

const f = await import('../src/lib/aiFunding.js');
const pricing = await import('../src/lib/sitePricing.js');
const doors = await import('../src/lib/siteDoors.js');
const model = await import('../src/lib/pricingModel.js');
const checkout = await import('../src/components/checkout/checkoutModel.js');
const help = await import('../src/pages/docs/sections/account.js');
const { FirstRun } = await import('../src/pages/PricingPage.jsx');
const src = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');

const BANNED = [/Every plan includes AI\b/, /Free included/, /Every plan includes an AI allowance/, /of AI tokens a month/, /of AI a month/];
const allText = (v) => JSON.stringify(v);

test('the closing call to action states the funding rule, not "Every plan includes AI"', () => {
  assert.equal(pricing.CLOSING.line, f.FUNDING_LINE);
  assert.match(f.FUNDING_LINE, /^Free includes no AI allowance: AI runs there use AI tokens you buy\. Eligible paid plans include a monthly AI allowance, used before your tokens\.$/);
});

test('no audience page, token answer or pricing copy says Free or every plan includes an allowance', () => {
  for (const mod of [pricing, doors]) for (const re of BANNED) assert.doesNotMatch(allText(mod), re);
  assert.ok(doors.AI_TOKENS.points.includes(f.FREE_FUNDING));
  for (const file of ['frontend/src/lib/sitePricing.js', 'frontend/src/lib/siteDoors.js', 'frontend/src/lib/pricingModel.js', 'frontend/src/components/checkout/checkoutModel.js']) {
    for (const re of [/Every plan includes AI\b/, /Free included/, /Every plan includes an AI allowance/, /`[^`]*of AI (tokens )?a month`/]) {
      assert.doesNotMatch(codeOnly(src(file)), re, `${file}: ${re}`);
    }
  }
});

test('the FAQ and Help say Free has no allowance to reset, and when an allowance starts and resets', () => {
  const reset = pricing.FAQ.find(([q]) => q === 'What about AI allowance resets and tokens?')[1];
  assert.match(reset, /Free has none to reset\./);
  assert.match(reset, /mid-month gets that month’s allowance/);
  assert.match(reset, /00:00 UTC on the 1st, whatever your renewal date/);
  assert.match(allText(help), /00:00 UTC on the 1st, whatever your renewal date/);
});

const PLANS = {
  plans: [
    { licence_key: 'paid-a', free: false, prices: [
      { interval: 'month', unit_amount: 2000, allowance_microusd: 5_000_000, price_id: 'p1', currency: 'usd' },
      { interval: 'year', unit_amount: 19200, allowance_microusd: 4_000_000, price_id: 'p2', currency: 'usd' },
    ] },
    { licence_key: 'paid-b', free: false, prices: [{ interval: 'month', unit_amount: 10000, allowance_microusd: 25_000_000, price_id: 'p3', currency: 'usd' }] },
  ],
};
const SPECS = [
  { id: 'free', name: '[Free]', tag: '', feats: [], free: true },
  { id: 'a', name: '[Plan A]', tag: '', feats: [], match: 'paid-a' },
  { id: 'b', name: '[Plan B]', tag: '', feats: [], match: 'paid-b' },
  { id: 'c', name: '[Custom]', tag: '', feats: [], custom: true },
];

test('What pays for your first AI run? answers Free, monthly and yearly from the tab\'s own cards', () => {
  const built = model.planCards(PLANS, SPECS, { billing: 'monthly' });
  assert.ok(!built.unreadable, 'the invented catalogue builds');
  const rows = f.firstRunRows(built.cards);
  assert.deepEqual(rows.map((r) => r.kind), ['free', 'paid', 'paid', 'custom']);
  assert.equal(rows[0].line, 'AI tokens you buy. No allowance is included.');
  assert.equal(rows[1].monthly, '$5 monthly AI allowance');
  assert.equal(rows[1].yearly, '$4 monthly AI allowance');
  assert.equal(rows[2].monthly, '$25 monthly AI allowance');
  assert.equal(rows[2].yearly, 'Not recorded', 'an interval the catalogue does not offer is never $0');
  const text = renderedText(renderToStaticMarkup(React.createElement(FirstRun, { cards: built.cards })));
  assert.match(text, /What pays for your first AI run\?/);
  assert.match(text, /Billed monthly: \$5 monthly AI allowance/);
  assert.match(text, /Billed yearly: Not recorded/);
  assert.doesNotMatch(text, /\$0/);
  // The card line names the allowance as an allowance, not a token balance.
  assert.ok(built.cards[1].feats.includes('$5 monthly AI allowance'));
});

test('an allowance the catalogue does not state reads Not recorded', () => {
  assert.deepEqual(model.allowanceByInterval({ allowance_microusd: null }, null), { monthly: null, yearly: null });
  assert.equal(f.firstRunRows([{ id: 'x', name: 'x', allowance: { monthly: null, yearly: '$4' } }])[0].monthly, 'Not recorded');
});

test('checkout names the allowance as an allowance and still drops the catalogue\'s own AI line', () => {
  const plan = { prices: [{ interval: 'month', unit_amount: 2000, allowance_microusd: 5_000_000, price_id: 'p1', currency: 'usd' }],
    catalogue: { included: ['$5 monthly AI allowance', '$5 of AI tokens a month', 'AI runs from AI tokens you top up', '[A feature]'] } };
  const price = checkout.intervalPrice(plan, 'monthly');
  assert.equal(price.ai, '$5.00 monthly AI allowance');
  const lines = checkout.includedLines(plan, null, 'monthly');
  assert.ok(lines.some((l) => l.text === '[A feature]'));
  // One AI line, the sheet's own measured one; neither catalogue wording is repeated beside it.
  const ai = lines.filter((l) => /AI allowance|of AI tokens a month/.test(l.text));
  assert.deepEqual(ai.map((l) => [l.key, l.text]), [['ai', '$5.00 monthly AI allowance']]);
});
