/**
 * #10342: a failed introductions read, or a failed credit history read, is never drawn as none. Every record is
 * made up.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/network_introductions_read_10342.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import IntroductionsPanel from '../src/pages/IntroductionsPanel.jsx';

const h = React.createElement;
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

async function mount(handle) {
  const restore = installDocument();
  localStorage.setItem('user', JSON.stringify({ id: 90, role: 'partner', name: 'Ada' }));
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
  await act(async () => root.render(h(MemoryRouter, null, h(IntroductionsPanel))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTestId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  // The tile whose label is `label`: the label's parent box.
  const tile = (label) => textOf(walk(document.body).find((n) => n.nodeType === 1
    && textOf(n) === label && n.parentNode && props(n.parentNode)?.className?.includes('rounded-[10px]'))?.parentNode);
  return {
    seen, text: () => textOf(document.body), byTestId, textOf, tile,
    async press(re, within = document.body) {
      const b = walk(within).find((n) => typeof props(n)?.onClick === 'function' && re.test(textOf(n)));
      assert.ok(b, `no button ${re}`);
      await act(async () => { await props(b).onClick({ preventDefault() {} }); }); await settle();
    },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

const TILES = ['Made', 'At a gate', 'Declined', 'With economics'];
const CREDITS = { balance: 3, monthly_allowance: 5, used_this_month: 2, purchased_remaining: 0, purchased_total: 0, referral_remaining: 0, referral_total: 0 };
const ONE = { credits: CREDITS, propositions: [{ uid: 'p1', status: 'pending', counterpart_status: 'pending', score: 61, source: 'matching', created_at: '2026-11-03 09:00:00', target: { name: 'Invented Person', role: 'founder' } }] };
const NONE = { credits: CREDITS, propositions: [] };
const LIST = '/api/introductions/propositions';
const HISTORY = '/api/introductions/credits/history';

/** Each read takes the next of its answers ('fail', or `{ fail: reason }`, is a 500), then repeats the last. */
function world(lists, histories = [{ history: [] }]) {
  const n = { list: 0, history: 0 };
  const next = (answers, k, detail) => {
    const a = answers[Math.min(n[k], answers.length - 1)]; n[k] += 1;
    if (a?.fail) return json({ detail: a.fail }, 500);
    return a === 'fail' ? json({ detail }, 500) : json(a);
  };
  return async (c) => {
    if (c.path === LIST) return next(lists, 'list', 'The matcher is down.');
    if (c.path === HISTORY) return next(histories, 'history', 'History is down.');
    return json({});
  };
}
const reads = (m, path) => m.seen.filter((c) => c.path === path).length;

test('a failed introductions read: every tile is unavailable, no zero, and the list says it could not be read', async () => {
  const m = await mount(world(['fail']));
  try {
    for (const label of TILES) {
      assert.match(m.tile(label), /Unavailable.*Not counted: your introductions could not be read\./, label);
      assert.doesNotMatch(m.tile(label), /\d/, `${label} shows no figure`);
    }
    assert.doesNotMatch(m.text(), /No introductions yet|Complete your profile/);
    const box = m.textOf(m.byTestId('introductions-unreadable'));
    assert.match(box, /Your introductions could not be read\. ?That is not a sign that you have none\. The matcher is down\./);
    assert.equal(m.text().match(/The matcher is down\./g).length, 1, 'the reason is said once');
  } finally { await m.close(); }
});

test('Try again reads the list again without asking for new matches, and the figures come back', async () => {
  const m = await mount(world(['fail', ONE]));
  try {
    await m.press(/Try again/, m.byTestId('introductions-unreadable'));
    const calls = m.seen.filter((c) => c.path === LIST);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].query, calls[0].query, 'the same read, not a refresh');
    assert.equal(m.byTestId('introductions-unreadable'), undefined);
    assert.match(m.tile('At a gate'), /^At a gate1/);
    assert.match(m.text(), /Invented Person/);
  } finally { await m.close(); }
});

test('a second failure in a row still says unavailable, with its own reason', async () => {
  const m = await mount(world(['fail', { fail: 'Still down.' }]));
  try {
    await m.press(/Try again/, m.byTestId('introductions-unreadable'));
    assert.match(m.textOf(m.byTestId('introductions-unreadable')), /Still down\./);
    assert.doesNotMatch(m.text(), /No introductions yet/);
  } finally { await m.close(); }
});

test('a list that answered with none keeps its zeros and its empty state', async () => {
  const m = await mount(world([NONE]));
  try {
    assert.match(m.tile('Made'), /^Made0outcome recorded$/);
    assert.match(m.text(), /No introductions yet/);
    assert.doesNotMatch(m.text(), /could not be read/);
  } finally { await m.close(); }
});

test('a refresh that fails keeps the list already read, and says the refresh failed', async () => {
  const m = await mount(world([ONE, 'fail']));
  try {
    await m.press(/Find new matches/);
    assert.match(m.text(), /Invented Person/);
    assert.match(m.tile('At a gate'), /^At a gate1/);
    assert.match(m.text(), /The matcher is down\./);
    assert.equal(m.byTestId('introductions-unreadable'), undefined);
  } finally { await m.close(); }
});

test('a failed credit history read says so, with Try again, never "No credit activity yet"', async () => {
  const ROW = { created_at: '2026-11-03 09:00:00', kind: 'monthly_grant', bucket: 'monthly', delta: 5, note: 'Invented grant' };
  const m = await mount(world([ONE], ['fail', { history: [ROW] }]));
  try {
    await m.press(/Credit history/);
    assert.equal(reads(m, HISTORY), 1, 'a failure is not retried on its own');
    assert.doesNotMatch(m.text(), /No credit activity yet/);
    assert.match(m.textOf(m.byTestId('credit-history-unreadable')), /Your credit history could not be read\. ?That is not a sign that you have no credit activity\./);
    await m.press(/Try again/, m.byTestId('credit-history-unreadable'));
    assert.equal(reads(m, HISTORY), 2);
    assert.equal(m.byTestId('credit-history-unreadable'), undefined);
    assert.match(m.text(), /Invented grant/);
  } finally { await m.close(); }

  const e = await mount(world([ONE]));
  try {
    await e.press(/Credit history/);
    assert.match(e.text(), /No credit activity yet/, 'a history that answered with none says none');
    assert.equal(e.byTestId('credit-history-unreadable'), undefined);
  } finally { await e.close(); }
});
