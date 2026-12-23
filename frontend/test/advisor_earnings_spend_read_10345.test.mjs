/**
 * #10345: Earnings says "No runs of this yet" only when a spend read answered with no run. Every figure is made up.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/advisor_earnings_spend_read_10345.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import EarningsZone from '../src/pages/advisor/practice/EarningsZone.jsx';

const h = React.createElement;
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

async function mount(handle) {
  const restore = installDocument();
  localStorage.setItem('user', JSON.stringify({ id: 90, role: 'advisor', name: 'Ada' }));
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const seen = [];
  globalThis.fetch = async (u, init = {}) => {
    const url = new URL(String(u), 'http://x');
    const call = { method: (init.method || 'GET').toUpperCase(), path: url.pathname, query: url.search };
    seen.push(call);
    return handle(call);
  };
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => root.render(h(MemoryRouter, null, h(EarningsZone))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTestId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  return {
    seen, text: () => textOf(document.body), byTestId, textOf,
    async press(re, within = document.body) {
      const b = walk(within).find((n) => typeof props(n)?.onClick === 'function' && re.test(textOf(n)));
      assert.ok(b, `no button ${re}`);
      await act(async () => { await props(b).onClick({ preventDefault() {} }); }); await settle();
    },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

const SPEND = '/api/ai/me/spend';
const NO_RUNS = /No runs of this yet, so there is no average to quote\./;
const UNREAD = /Your average for this could not be read\. That is not a sign that you have never run it\./;
// The Worker's shape (cloudflare-worker/src/services/aiSpend.ts): each task row carries `spend_usd`.
const report = (by_task, over = {}) => ({ ok: true, recorded: true, by_task_recorded: true, by_task, ...over });
const FOUR = report([{ task: 'workspace_explain', label: 'Explain', calls: 4, spend_usd: 0.02 }]);

/** Each spend read takes the next of `spends` ('fail' is a 500, 'hang' never answers), then repeats the last. */
function world(spends) {
  let n = 0;
  return async (c) => {
    if (c.path === SPEND) {
      const a = spends[Math.min(n, spends.length - 1)]; n += 1;
      if (a === 'hang') return new Promise(() => {});
      return a === 'fail' ? json({ detail: 'x' }, 500) : json(a);
    }
    if (c.path === '/api/advisors/me/payouts') return json({ items: [] });
    return json({});
  };
}
const reads = (m, path) => m.seen.filter((c) => c.path === path).length;

test('a failed spend read says the average could not be read, never "No runs of this yet"', async () => {
  const m = await mount(world(['fail']));
  try {
    assert.match(m.textOf(m.byTestId('draft-average-unreadable')), UNREAD);
    assert.doesNotMatch(m.text(), NO_RUNS);
  } finally { await m.close(); }
});

test('a report whose totals or task split were not read is a failed read too', async () => {
  for (const over of [{ recorded: false, by_task_recorded: false }, { by_task_recorded: false }]) {
    const m = await mount(world([report([], over)]));
    try {
      assert.match(m.textOf(m.byTestId('draft-average-unreadable')), UNREAD, JSON.stringify(over));
      assert.doesNotMatch(m.text(), NO_RUNS);
    } finally { await m.close(); }
  }
});

test('Try again reads the spend again, leaves the ledger alone, and quotes the average', async () => {
  const m = await mount(world(['fail', FOUR]));
  try {
    const ledger = reads(m, '/api/advisors/me/ledger');
    await m.press(/Try again/, m.byTestId('draft-average-unreadable'));
    assert.equal(reads(m, SPEND), 2);
    assert.equal(reads(m, '/api/advisors/me/ledger'), ledger);
    assert.equal(m.byTestId('draft-average-unreadable'), undefined);
    assert.match(m.text(), /≈ \$0\.0050 · your average over 4 runs\./, 'from spend_usd, the field the Worker sends');
  } finally { await m.close(); }
});

test('a read that answered with no run of this says there are none', async () => {
  const m = await mount(world([report([{ task: 'explain', label: 'Other', calls: 2, spend_usd: 1 }])]));
  try {
    assert.match(m.text(), NO_RUNS);
    assert.equal(m.byTestId('draft-average-unreadable'), undefined);
  } finally { await m.close(); }
});

test('nothing is claimed while the spend read is still out', async () => {
  const m = await mount(world(['hang']));
  try {
    assert.doesNotMatch(m.text(), NO_RUNS);
    assert.equal(m.byTestId('draft-average-unreadable'), undefined);
  } finally { await m.close(); }
});
