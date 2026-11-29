// D9105 (#9105, #3716 PD-2 pd2c) — "Your build finished while you were away."
//
// What this file holds the return banner to:
//   · it reads `unseenBatches` for the current version (and the newest version
//     after it that is not current, where a deck build writes), and draws the
//     newest finished run: "N cards are waiting", or "1 card is waiting";
//   · Review calls `markSeen` with that run's uid and opens the run's review;
//   · `batches: []`, no version and a 404 draw nothing; another failure draws
//     nothing and is reported;
//   · a Seen that fails still opens the review and is reported.
//
// Every run, card and venture is synthetic.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_return_banner_3716.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import { deckBatchesApi } from '../src/lib/api/deckBatches.js';
import ReturnBanner from '../src/pages/raise/pitch/ReturnBanner.jsx';
import { bannerDeckIds, returnBanner } from '../src/pages/raise/pitch/buildRunModel.js';

const h = React.createElement;
const UID_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const UID_B = 'aaaaaaaa-0000-4000-8000-00000000000b';
const ORIGINAL = { ...deckBatchesApi };
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code, data: { error: code, code, message } });

function Where() {
  const at = useLocation();
  return h('span', { 'data-testid': 'landed' }, `${at.pathname}${at.search}`);
}

async function mount(props, stubs) {
  const calls = [];
  for (const [name, fn] of Object.entries(stubs)) deckBatchesApi[name] = (...a) => { calls.push([name, ...a]); return fn(...a); };
  const errors = [];
  const consoleError = console.error;
  console.error = (fmt, scope, ...rest) => { errors.push(scope); };
  const restore = installDocument();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ['/raise/pitch?project_id=1'] },
      h(Routes, null, h(Route, { path: '/raise/pitch', element: h(ReturnBanner, props) }), h(Route, { path: '*', element: h(Where) }))));
  });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join(' ') : n.textContent || '');
  return {
    calls, errors, by, pr,
    text: (n) => text(n).replace(/\s+/g, ' ').trim(),
    async press(node) { assert.ok(node, 'the control is drawn'); await act(async () => { await pr(node).onClick?.({ preventDefault() {} }); }); await settle(); },
    async close() { await act(async () => root.unmount()); restore(); console.error = consoleError; Object.assign(deckBatchesApi, ORIGINAL); },
  };
}

test('the model: the newest run, "N cards are waiting" or "1 card is waiting", and a few words for more than one', () => {
  // Mutation checked: drop the singular → "1 cards are waiting" and this fails; sort oldest first → UID_A wins and this fails.
  const one = returnBanner([{ deckId: 9, batches: [{ batch_uid: UID_A, finished_at: '2026-11-28 10:00:00', cards_waiting: 1 }] }]);
  assert.deepEqual(one, { batchUid: UID_A, deckId: 9, line: 'Your build finished while you were away. 1 card is waiting.', more: null });
  const two = returnBanner([
    { deckId: 9, batches: [{ batch_uid: UID_A, finished_at: '2026-11-28 10:00:00', cards_waiting: 3 }] },
    { deckId: 20, batches: [{ batch_uid: UID_B, finished_at: '2026-11-29 09:00:00', cards_waiting: 12 }] },
  ]);
  assert.deepEqual([two.batchUid, two.deckId, two.line], [UID_B, 20, 'Your build finished while you were away. 12 cards are waiting.']);
  assert.equal(two.more, '1 more finished run waits too; Review opens the newest.');
  assert.equal(returnBanner([{ deckId: 9, batches: [] }]), null);
  assert.equal(returnBanner([]), null);
  // The versions it reads: the current one, and the newest non-current version after it (where a build writes). Never one per version.
  const versions = [{ id: 21, version: 6, is_current: false }, { id: 20, version: 5, is_current: false }, { id: 9, version: 4, is_current: true }, { id: 8, version: 3, is_current: false }];
  // Mutation checked: keep every non-current version → [9, 21, 20, 8] and this fails.
  assert.deepEqual(bannerDeckIds(versions, versions[2]), [9, 21]);
  assert.deepEqual(bannerDeckIds([versions[2], versions[3]], versions[2]), [9], 'an older version is not read');
  assert.deepEqual(bannerDeckIds([], null), []);
});

test('(1) the banner draws "N cards are waiting" from unseenBatches(current.id), and Review calls markSeen with that batch_uid', async () => {
  const m = await mount({ deckIds: [9], q: '?project_id=1' }, {
    unseenBatches: async () => ({ batches: [{ batch_uid: UID_A, finished_at: '2026-11-29 09:00:00', cards_waiting: 12 }] }),
    markSeen: async () => ({ ok: true }),
  });
  try {
    assert.deepEqual(m.calls.filter(([n]) => n === 'unseenBatches').map(([, id]) => id), [9]);
    const banner = m.by('pitch-return-banner');
    assert.equal(m.pr(banner).role, 'status');
    assert.equal(m.text(m.by('pitch-return-banner-line')), 'Your build finished while you were away. 12 cards are waiting.');
    const review = m.by('pitch-return-banner-review');
    assert.equal(review.tagName, 'BUTTON');
    assert.equal(m.pr(review).type, 'button');
    await m.press(review);
    // Mutation checked: skip markSeen → this fails.
    assert.deepEqual(m.calls.filter(([n]) => n === 'markSeen').map(([, uid]) => uid), [UID_A]);
    assert.equal(m.text(m.by('landed')), `/raise/pitch/new?project_id=1&build=9&batch=${UID_A}`, 'Review opens the run\'s proposal');
  } finally { await m.close(); }
  const single = await mount({ deckIds: [9] }, { unseenBatches: async () => ({ batches: [{ batch_uid: UID_A, finished_at: '2026-11-29 09:00:00', cards_waiting: 1 }] }) });
  try {
    assert.equal(single.text(single.by('pitch-return-banner-line')), 'Your build finished while you were away. 1 card is waiting.');
  } finally { await single.close(); }
});

test('(2) batches: [] and a 404 both draw no banner, and neither is reported; another failure draws nothing and is reported', async () => {
  for (const [name, read, reported] of [
    ['empty', async () => ({ batches: [] }), false],
    ['404', async () => { throw refusal(404, 'not_found', 'Not found.'); }, false],
    ['500', async () => { throw refusal(500, 'internal', 'The banner could not be read.'); }, true],
  ]) {
    const m = await mount({ deckIds: [9] }, { unseenBatches: read });
    try {
      assert.equal(m.by('pitch-return-banner'), undefined, `${name}: no banner`);
      // Mutation checked: report every unavailable answer → the 404 is reported and this fails.
      assert.equal(m.errors.includes('pitch-return-banner'), reported, `${name}: reported is ${reported}`);
    } finally { await m.close(); }
  }
  const none = await mount({ deckIds: [] }, { unseenBatches: async () => ({ batches: [{ batch_uid: UID_A, cards_waiting: 2 }] }) });
  try {
    assert.equal(none.by('pitch-return-banner'), undefined, 'no version, no banner');
    assert.equal(none.calls.length, 0, 'and nothing is read');
  } finally { await none.close(); }
  // Loading draws nothing: no skeleton, no jump.
  const loading = await mount({ deckIds: [9] }, { unseenBatches: () => new Promise(() => {}) });
  try { assert.equal(loading.by('pitch-return-banner'), undefined); } finally { await loading.close(); }
});

test('(3) a markSeen failure still opens the review, and is reported', async () => {
  const m = await mount({ deckIds: [9], q: '?project_id=1' }, {
    unseenBatches: async () => ({ batches: [{ batch_uid: UID_A, finished_at: '2026-11-29 09:00:00', cards_waiting: 4 }] }),
    markSeen: async () => { throw refusal(500, 'internal', 'Seen could not be written.'); },
  });
  try {
    await m.press(m.by('pitch-return-banner-review'));
    // Mutation checked: stop on a failed Seen → no landing and this fails; drop the report → the scope is missing.
    assert.equal(m.text(m.by('landed')), `/raise/pitch/new?project_id=1&build=9&batch=${UID_A}`);
    assert.ok(m.errors.includes('pitch-return-banner'), 'the failed Seen is reported');
  } finally { await m.close(); }
});

test('the studio mounts it for writers with a current version, beside AiOffBanner, reading bannerDeckIds', () => {
  const home = codeOnly(readFileSync('frontend/src/pages/raise/pitch/StudioHome.jsx', 'utf8'));
  assert.match(home, /\{!readOnly && current\?\.id \? <ReturnBanner deckIds=\{bannerDeckIds\(versions, current\)\} q=\{q\} \/> : null\}/);
  assert.ok(home.indexOf('<AiOffBanner') < home.indexOf('<ReturnBanner'), 'beside the AI-off banner');
  const banner = codeOnly(readFileSync('frontend/src/pages/raise/pitch/ReturnBanner.jsx', 'utf8'));
  assert.match(banner, /from '\.\/deckV2Adapter'/, 'through the adapter');
  for (const cls of ['bg-amber-300', 'text-amber-900', 'dark:bg-amber-950', 'dark:text-amber-200', 'w-full', 'sm:w-auto']) assert.ok(banner.includes(cls), cls);
});
