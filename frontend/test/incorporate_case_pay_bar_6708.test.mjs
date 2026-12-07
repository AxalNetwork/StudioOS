/**
 * #6708 (D6708-p4): on a phone the case flow's pinned bar (Pay, Continue to review) sits above the app's
 * mobile tab bar, Back is a 44px target, and after an order the review draws no Edit that does nothing.
 * Synthetic fixtures only.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/incorporate_case_pay_bar_6708.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { ReviewStep, TAP } = await import('../src/pages/incorporate/CaseSteps.jsx');
const adapter = await import('../src/pages/incorporate/incorporateAdapter.js');
const h = React.createElement;
const flow = readFileSync(new URL('../src/pages/incorporate/CaseFlow.jsx', import.meta.url), 'utf8');

test('the pinned bar sits at the tab bar\'s height, never under it', () => {
  const bar = flow.match(/<div [^>]*className="fixed inset-x-0[^"]*"[^>]*>\s*<button[^>]*data-testid=\{primary\.pay \? 'case-pay-bottom'/);
  assert.ok(bar, 'the pinned bar is drawn');
  assert.match(bar[0], /style=\{\{ bottom: 'var\(--mobile-tabbar-h, 0px\)' \}\}/);
  assert.doesNotMatch(bar[0], /\bbottom-0\b/, 'bottom-0 is under the tab bar (z-30) at 390');
  // The variable is the tab bar's own height (components/mobileTabBar.css), as CookieConsent and the rail button use it.
  assert.match(readFileSync(new URL('../src/components/mobileTabBar.css', import.meta.url), 'utf8'), /--mobile-tabbar-h:/);
});

test('Back is a 44px target below sm', () => {
  assert.equal(TAP, 'min-h-[44px] sm:min-h-0');
  const back = flow.split('\n').find((l) => l.includes('data-testid="case-back"')) || '';
  assert.match(back, /className=\{`w-fit \$\{TAP\} \$\{BTN_TEXT\}`\}/);
});

test('after an order the review draws no Edit; before it, each editable line has one', () => {
  const recap = [['Choice', '[Sample form]', 1], ['Files', 'Not recorded', null], ['Company', '[Sample Co] Ltd', 2]];
  const props = { recap, quote: null, read: 'ready', payment: adapter.casePayment(), onPay: () => {}, onEdit: () => {}, payable: false };
  const edits = (html) => (html.match(/>Edit<\/button>/g) || []).length;
  assert.equal(edits(renderToStaticMarkup(h(ReviewStep, props))), 2);
  assert.equal(edits(renderToStaticMarkup(h(ReviewStep, { ...props, ordered: true }))), 0);
});
