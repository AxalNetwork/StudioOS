// D9262 (#9262, RAN-24 part 2): New deck's `?from=narrative` start, the studio half of the narrative's hand-off.
//
// What is held:
//   - only `from=narrative` (with no build, batch or proposal) opens the narrative start;
//   - the start reads the outline again and shows its cards, the cards left out and the price, "Built from narrative v[n]";
//   - Confirm sends one build with the quote's `quote_uid` and one Idempotency-Key; a press retried after a request that
//     got no answer reuses the key; `replayed: true` is the same build; a new price makes a new key;
//   - quote_stale, nothing_to_run and build_in_flight read `.code` and `.data` into RAN27f's sentences, each saying
//     nothing was charged; a 404 is the refused state;
//   - the run is followed by BuildProgress and Stop calls the run's cancel; after the build the page links to
//     Review v[n] and to Decks, where Make current is.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/narrative_build_deck_studio_9262.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { deckNarrativeApi } from '../src/lib/api/deckNarrative.js';
import { deckBatchesApi } from '../src/lib/api/deckBatches.js';
import NarrativeStart from '../src/pages/raise/pitch/NarrativeStart.jsx';
import { buildKeyStore, buildRefusal, builtFrom, builtRun, decksHref, narrativeStart, reviewHref } from '../src/pages/raise/pitch/narrativeStartModel.js';

const h = React.createElement;
const find = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
const OUTLINE = {
  narrative: { version: 5, reason: null },
  cards: [{ card: 'problem', title: 'Problem' }, { card: 'solution', title: 'Solution' }],
  left_out: [{ card: 'traction', title: 'Traction', line: 'No traction figure is recorded yet.' }],
  quote: { quote_uid: 'q-1', hold_microusd: 120000 },
};
const BUILT = { deck_id: 77, version: 4, narrative_version: 5, batch_uid: 'batch-1', class: 'deck_build', hold_microusd: 120000, replayed: false };
const refused = (status, code, data = {}) => Object.assign(new Error(code), { status, code, data: { error: code, ...data } });

async function withStubs(stubs, body) {
  const saved = { outline: deckNarrativeApi.outline, build: deckNarrativeApi.build, batch: deckBatchesApi.batch, cancel: deckBatchesApi.cancel, events: deckBatchesApi.events, markSeen: deckBatchesApi.markSeen };
  deckNarrativeApi.outline = stubs.outline ?? (async () => OUTLINE);
  deckNarrativeApi.build = stubs.build ?? (async () => BUILT);
  deckBatchesApi.events = stubs.events ?? (async () => { throw Object.assign(new Error('no stream'), { status: 503, code: 'runtime_unavailable' }); });
  deckBatchesApi.batch = stubs.batch ?? (async () => ({ uid: 'batch-1', state: 'running', steps: [] }));
  deckBatchesApi.cancel = stubs.cancel ?? (async () => ({ uid: 'batch-1', state: 'stopped' }));
  deckBatchesApi.markSeen = stubs.markSeen ?? (async () => ({}));
  try { return await body(); } finally { Object.assign(deckNarrativeApi, { outline: saved.outline, build: saved.build }); Object.assign(deckBatchesApi, { batch: saved.batch, cancel: saved.cancel, events: saved.events, markSeen: saved.markSeen }); }
}
const mount = (landed = []) => mountContracts(h(NarrativeStart, { projectId: 9, q: '?project_id=9', onLanded: (r) => landed.push(r) }), '/raise/pitch/new?project_id=9&from=narrative');

test('only from=narrative, with nothing else open, starts from the narrative', () => {
  const p = (s) => new URLSearchParams(s);
  assert.equal(narrativeStart(p('project_id=9&from=narrative')), true);
  assert.equal(narrativeStart(p('project_id=9')), false);
  assert.equal(narrativeStart(p('project_id=9&from=narrative&build=7&batch=b')), false);
  assert.equal(narrativeStart(p('project_id=9&from=narrative&proposal=3')), false);
  assert.equal(builtFrom(5), 'Built from narrative v5');
  assert.equal(reviewHref(9, 77), '/raise/pitch/review?project_id=9&deck=77');
  assert.equal(decksHref(9), '/raise/pitch/decks?project_id=9');
  assert.deepEqual(builtRun({ ...BUILT, replayed: true }), { deckId: 77, batchUid: 'batch-1', version: 4, narrativeVersion: 5, replayed: true });
});

test('one key per build: kept across a retry, dropped for a new price', () => {
  let n = 0;
  const k = buildKeyStore(() => `k${++n}`);
  assert.equal(k.take(), 'k1');
  assert.equal(k.take(), 'k1', 'a retried press is the same build');
  k.reset();
  assert.equal(k.take(), 'k2');
});

test('each refusal reads .code and .data, says nothing was charged, and keeps the key only where the build may still answer', () => {
  const stale = buildRefusal({ available: false, unreadable: true, status: 409, code: 'quote_stale' });
  assert.equal(stale.title, 'The price changed, check it again.');
  assert.equal(stale.refresh, true);
  assert.equal(stale.keepKey, false);
  const none = buildRefusal({ available: false, unreadable: true, status: 422, code: 'nothing_to_run', data: { refused: [{ title: 'Market', reason: 'No market size is recorded.' }], left_out: [{ title: 'Traction', line: 'No traction figure.' }] } });
  assert.equal(none.title, 'Nothing to run.');
  assert.deepEqual(none.lines, ['Market: No market size is recorded.', 'Traction: No traction figure.', 'Nothing was charged.']);
  const flight = buildRefusal({ available: false, unreadable: true, status: 409, code: 'build_in_flight' });
  assert.equal(flight.title, 'This build is already running.');
  assert.equal(flight.keepKey, true);
  assert.match(flight.lines.join(' '), /Nothing was charged\./);
  const lost = buildRefusal({ available: false, unreadable: true, status: null });
  assert.equal(lost.keepKey, true, 'no answer: the same key is sent again');
  assert.equal(buildRefusal({ available: false, issue: 3768 }).code, 'refused', 'a 404 is refused, not "Coming later"');
});

test('the start reads the outline again: its cards, what is left out, the price and the narrative version', async () => {
  await withStubs({}, async () => {
    const ui = await mount();
    try {
      await ui.flush();
      assert.match(ui.text(), /Built from narrative v5/);
      assert.match(ui.text(), /2 cards planned · 1 left out/);
      assert.match(ui.text(), /Problem.*Solution/s);
      assert.match(ui.text(), /Traction: No traction figure is recorded yet\./);
      assert.equal(find(ui, 'narrative-start-price').length, 1);
      assert.match(ui.text(), /Your current deck is unchanged until you make the new version current\./);
    } finally { await ui.unmount(); }
  });
});

test('Confirm sends the quote and one key; a retry after no answer reuses it; then the run is followed and Stop cancels it', async () => {
  const calls = [];
  let cancelled = 0;
  let fail = true;
  await withStubs({
    build: async (body, key) => { calls.push({ body, key }); if (fail) { fail = false; throw new TypeError('Failed to fetch'); } return BUILT; },
    cancel: async () => { cancelled += 1; return { uid: 'batch-1', state: 'stopped' }; },
  }, async () => {
    const ui = await mount();
    try {
      await ui.flush();
      await ui.click('Confirm and build from v5');
      await ui.flush();
      assert.match(ui.text(), /We could not confirm whether the build started\./);
      await ui.click('Confirm and build from v5');
      await ui.flush();
      assert.equal(calls.length, 2);
      assert.equal(calls[0].body.quote_uid, 'q-1');
      assert.ok(calls[0].key, 'an Idempotency-Key is sent');
      assert.equal(calls[1].key, calls[0].key, 'the retry is the same build');
      assert.equal(find(ui, 'narrative-start-run').length, 1);
      assert.equal(ui.props(find(ui, 'narrative-start-review')[0]).href, '/raise/pitch/review?project_id=9&deck=77', 'Review the exact new version');
      assert.match(ui.text(), /Review v4/);
      assert.match(ui.text(), /Make it current in Decks/);
      const stop = ui.nodes().find((n) => n.tagName === 'BUTTON' && /Stop/.test(n.textContent || ''));
      assert.ok(stop, 'Stop is offered while the run goes on');
      const { act } = await import('react');
      await act(async () => { ui.props(stop).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await ui.flush();
      assert.equal(cancelled, 1, 'Stop calls the run’s cancel');
    } finally { await ui.unmount(); }
  });
});

test('a gateway error after confirmation keeps the exact quote and key for a retry', async () => {
  const calls = [];
  await withStubs({
    build: async (body, key) => {
      calls.push({ body, key });
      if (calls.length === 1) throw refused(504, 'gateway_timeout');
      return { ...BUILT, replayed: true };
    },
  }, async () => {
    const ui = await mount();
    try {
      await ui.flush();
      await ui.click('Confirm and build from v5');
      assert.match(ui.text(), /We could not confirm whether the build started/);
      assert.doesNotMatch(ui.text(), /Nothing was charged/);
      await ui.click('Confirm and build from v5');
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1], calls[0]);
      assert.equal(calls[0].body.project_id, 9);
      assert.equal(calls[0].body.quote_uid, 'q-1');
      assert.match(ui.text(), /same build you confirmed/);
    } finally { await ui.unmount(); }
  });
});

test('a replayed build is the same build; a stale price shows Refresh, which reads the outline again with a new key', async () => {
  let reads = 0;
  const keys = [];
  let stale = true;
  await withStubs({
    outline: async () => { reads += 1; return OUTLINE; },
    build: async (body, key) => { keys.push(key); if (stale) { stale = false; throw refused(409, 'quote_stale'); } return { ...BUILT, replayed: true }; },
  }, async () => {
    const ui = await mount();
    try {
      await ui.flush();
      await ui.click('Confirm and build from v5');
      await ui.flush();
      assert.equal(ui.props(find(ui, 'narrative-start-refusal')[0])['data-code'], 'quote_stale');
      assert.match(ui.text(), /The price changed, check it again\..*Nothing was charged\./s);
      await ui.click('Read the price again');
      await ui.flush();
      assert.equal(reads, 2, 'Refresh reads the outline again');
      await ui.click('Confirm and build from v5');
      await ui.flush();
      assert.notEqual(keys[1], keys[0], 'a new price is a new build');
      assert.match(ui.text(), /This is the same build you confirmed before\. It was not started or charged a second time\./);
    } finally { await ui.unmount(); }
  });
});

test('a refused outline read is the refused state, not "Coming later"', async () => {
  await withStubs({ outline: async () => { throw refused(404, 'not_found'); } }, async () => {
    const ui = await mount();
    try {
      await ui.flush();
      assert.equal(find(ui, 'narrative-start-refused').length, 1);
      assert.doesNotMatch(ui.text(), /Coming later/);
    } finally { await ui.unmount(); }
  });
});
