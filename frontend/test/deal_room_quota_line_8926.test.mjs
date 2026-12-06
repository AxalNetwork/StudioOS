// #8926 — the deal-room quota line never prints "undefined of undefined": a quota answer without a
// used or cap figure is drawn as unreadable, the same as one that was never read, and never as a zero.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_room_quota_line_8926.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { quotaLine } from '../src/components/deals/dealRoomCopy.js';
import { QuotaLine } from '../src/components/deals/DealRoomJoin.jsx';

test('quotaLine: figures read, unlimited, and an answer missing a figure', () => {
  // Mutations checked: the finite guard dropped → `{}` reads "undefined of undefined deal rooms"; the guard
  // reading only `used` → `{ used: 2 }` prints "2 of undefined"; a missing figure defaulted to 0 → "0 of 0".
  assert.equal(quotaLine({ used: 3, cap: 5 }), '3 of 5 deal rooms');
  assert.equal(quotaLine({ used: 0, cap: 1 }), '0 of 1 deal room');
  assert.equal(quotaLine({ unlimited: true }), 'Unlimited deal rooms');
  assert.equal(quotaLine(null), null);
  for (const q of [{}, { used: 2 }, { cap: 5 }, { used: null, cap: 5 }, { used: '3', cap: 5 }]) {
    assert.equal(quotaLine(q), null, JSON.stringify(q));
  }
});

test('QuotaLine: an answer missing a figure is drawn as Unreadable with Try again, never a figure', () => {
  // Mutation checked: the component's `quotaLine(...) == null` branch dropped → the markup has no "Unreadable".
  const html = renderToStaticMarkup(h(QuotaLine, { state: { loading: false, error: null, quota: {} }, onRetry() {} }));
  assert.match(html, /Unreadable\./);
  assert.match(html, /Try again/);
  assert.doesNotMatch(html, /undefined|0 of 0/);
  const ok = renderToStaticMarkup(h(QuotaLine, { state: { loading: false, error: null, quota: { used: 3, cap: 5 } } }));
  assert.match(ok, /3 of 5 deal rooms/);
  assert.doesNotMatch(ok, /Unreadable/);
});
