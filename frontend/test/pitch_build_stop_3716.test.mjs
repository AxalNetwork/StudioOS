// D9105 (#9105, #3716 PD-2 pd2b) — Stop a running deck build, and its live progress.
//
// What this file holds the build's panel to, with the adapter's clients mocked:
//   (1) with a batch_uid, Stop and Esc each call cancelBatch once, the button
//       reads "Stopping" while it waits, and the panel then shows "Stopped" and
//       what was charged;
//   (2) 403 not_your_run hides Stop and says so in the Worker's words; another
//       refusal keeps Stop, with its sentence, to press again;
//   (3) 503 on the event stream falls back to reading the run (batch(uid));
//       the stream's events update the rows while it runs;
//   and the model: one group per card, one row per step, "—" until a figure is
//   recorded, "Charged so far X of Y held".
//
// Every run, card and model name is synthetic.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_build_stop_3716.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import { deckBatchesApi } from '../src/lib/api/deckBatches.js';
import BuildProgress from '../src/pages/raise/pitch/BuildProgress.jsx';
import { chargedLine, followEvent, narrativePrice, runGroups } from '../src/pages/raise/pitch/buildRunModel.js';

const h = React.createElement;
const UID = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const ORIGINAL = { ...deckBatchesApi };
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code, data: { error: code, code, message } });

const step = (seq, card, area, element, state, extra = {}) => ({ seq, card_uid: card, area_id: area, element, kind: 'text', model_label: 'Model A', state, seconds: null, cost_microusd: 0, ...extra });
const RUNNING = {
  uid: UID, deck_id: 20, class: 'deck_build', state: 'running', state_line: 'Running', quote_microusd: 400000, held_microusd: 400000, charged_microusd: 3000,
  counts: { done: 2, running: 1, waiting: 1, failed: 0, stopped: 0 },
  steps: [
    step(1, 'c-problem', 'a1', 'title', 'done', { seconds: 1.9, cost_microusd: 1000 }),
    step(2, 'c-problem', 'a2', 'body', 'done', { seconds: 2.6, cost_microusd: 2000 }),
    step(3, 'c-traction', 'a1', 'metric', 'running', { model_label: 'No model · free' }),
    step(4, 'c-traction', 'a2', 'generated_photo', 'waiting', { model_label: 'Model D' }),
  ],
};
const STOPPED = { ...RUNNING, state: 'cancelled', state_line: 'Stopped', counts: { done: 2, running: 0, waiting: 0, failed: 0, stopped: 2 },
  steps: RUNNING.steps.map((s) => (s.state === 'done' ? s : { ...s, state: 'stopped' })) };
const TITLES = { 'c-problem': '[Problem]', 'c-traction': '[Traction]' };

async function mount(props, stubs) {
  const calls = [];
  for (const [name, fn] of Object.entries(stubs)) deckBatchesApi[name] = (...a) => { calls.push([name, ...a]); return fn(...a); };
  const consoleError = console.error;
  console.error = () => {};
  const restore = installDocument();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(BuildProgress, { batchUid: UID, cardTitles: TITLES, ...props })); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join(' ') : n.textContent || '');
  return {
    calls, by, pr, settle,
    named: (n) => calls.filter(([k]) => k === n),
    text: (n) => text(n).replace(/\s+/g, ' ').trim(),
    /** A press whose answer may stay pending: it is not awaited. */
    async fire(fn) { await act(async () => { fn(); }); await settle(); },
    async close() { await act(async () => root.unmount()); restore(); console.error = consoleError; Object.assign(deckBatchesApi, ORIGINAL); },
  };
}

/** The stream is off on this Worker (503), so the panel reads the run. */
const noStream = async () => { throw refusal(503, 'runtime_unavailable', 'Live progress is not available here. Read the run instead.'); };

test('the model: one group per card, one row per step in run order, "—" until recorded, and the charge of the hold', () => {
  const groups = runGroups(RUNNING, TITLES);
  assert.deepEqual(groups.map((g) => [g.title, g.rows.length]), [['[Problem]', 2], ['[Traction]', 2]]);
  assert.deepEqual(groups[0].rows.map((r) => [r.element, r.model, r.pill, r.seconds, r.cost]), [['Title', 'Model A', 'Done', '1.9 s', '$0.0010'], ['Body', 'Model A', 'Done', '2.6 s', '$0.0020']]);
  // Mutation checked: show 0 for a running step's seconds → "0 s" and this fails.
  assert.deepEqual(groups[1].rows.map((r) => [r.element, r.model, r.pill, r.seconds, r.cost]), [['Metric', null, 'Running', '—', '—'], ['Generated photo', 'Model D', 'Waiting', '—', '—']]);
  assert.equal(runGroups({ ...RUNNING, steps: [step(1, 'c-x', 'a1', 'metric', 'done', { model_label: 'No model · free', seconds: 0.1 })] })[0].rows[0].cost, 'free');
  assert.equal(chargedLine(RUNNING), 'Charged so far $0.0030 of $0.4000 held');
  assert.equal(chargedLine(null), null);
  // A stream event updates its step and the running charge; a snapshot replaces the run.
  const next = followEvent(RUNNING, { event: 'step_done', data: { card_uid: 'c-traction', area_id: 'a1', element: 'metric', state: 'done', seconds: 0.1, cost_microusd: 0, charged_microusd: 3000 } });
  assert.deepEqual([next.steps[2].state, next.steps[2].seconds, next.steps[3].state], ['done', 0.1, 'waiting']);
  assert.equal(followEvent(null, { event: 'snapshot', data: RUNNING }), RUNNING);
  // The price is the narrative outline's quote; a plan with nothing to run is unavailable, never free.
  assert.deepEqual(narrativePrice({ status: 'ok', outline: { quote: { quote_uid: 'nq_1', hold_microusd: 6000, runs: 3 } } }), { kind: 'metered', hold: 6000, quoteUid: 'nq_1' });
  assert.equal(narrativePrice({ status: 'ok', outline: { quote: { quote_uid: 'nq_1', hold_microusd: 0, runs: 0 } } }).kind, 'unavailable');
  assert.equal(narrativePrice({ status: 'failed' }).kind, 'unavailable');
  assert.equal(narrativePrice({ status: 'loading' }).kind, 'loading');
});

test('(1) with a batch_uid, Stop calls cancelBatch once, reads "Stopping" while it waits, then the panel shows "Stopped" and the charge', async () => {
  let answer;
  const ended = [];
  const m = await mount({ onEnded: (r) => ended.push(r.state_line) }, {
    events: noStream, batch: async () => RUNNING, cancel: () => new Promise((r) => { answer = r; }),
  });
  try {
    assert.match(m.text(m.by('pitch-build-progress-state')), /^Building your deck$/);
    assert.equal(m.text(m.by('pitch-build-progress-charged')), 'Charged so far $0.0030 of $0.4000 held');
    assert.match(m.text(m.by('pitch-build-progress-card-0')), /^\[Problem\] Title Done Model A 1\.9 s \$0\.0010 Body Done Model A 2\.6 s \$0\.0020$/);
    assert.match(m.text(m.by('pitch-build-progress-close')), /^You can close this page\. The build continues and your proposals will wait\.$/);
    const stop = m.by('pitch-build-progress-stop');
    assert.equal(stop.tagName, 'BUTTON');
    assert.deepEqual([m.pr(stop)['aria-label'], m.text(stop)], ['Stop the build', 'Stop (Esc)']);
    await m.fire(() => m.pr(stop).onClick());
    assert.equal(m.text(m.by('pitch-build-progress-stop')), 'Stopping');
    assert.equal(m.pr(m.by('pitch-build-progress-stop')).disabled, true, 'one press, one stop');
    await m.fire(() => m.pr(m.by('pitch-build-progress-stop')).onClick());
    // Mutation checked: drop the busy guard in press → cancelBatch is called twice and this fails.
    assert.equal(m.named('cancel').length, 1);
    assert.deepEqual(m.named('cancel')[0].slice(1), [UID]);
    await act(async () => { answer(STOPPED); });
    await m.settle();
    assert.equal(m.text(m.by('pitch-build-progress-state')), 'Stopped');
    assert.equal(m.text(m.by('pitch-build-progress-charged')), 'Charged so far $0.0030 of $0.4000 held');
    assert.equal(m.by('pitch-build-progress-stop'), undefined, 'a stopped run offers no Stop');
    assert.deepEqual(ended, ['Stopped'], 'the end is handed to the parent once, for its polite region');
  } finally { await m.close(); }
});

test('(1) Esc stops the build once: through the dialog\'s escRef, or inline while focus is in the panel', async () => {
  const escRef = { current: null };
  const m = await mount({ escRef }, { events: noStream, batch: async () => RUNNING, cancel: async () => STOPPED });
  try {
    assert.equal(typeof escRef.current, 'function', 'the panel hands Stop to the dialog\'s Escape');
    await m.fire(() => escRef.current());
    assert.equal(m.named('cancel').length, 1);
    assert.equal(m.text(m.by('pitch-build-progress-state')), 'Stopped');
    await m.fire(() => escRef.current?.());
    assert.equal(m.named('cancel').length, 1, 'an ended run is not stopped again');
  } finally { await m.close(); }
  const inline = await mount({ inline: true }, { events: noStream, batch: async () => RUNNING, cancel: async () => STOPPED });
  try {
    const panel = inline.by('pitch-build-progress-run');
    assert.equal(inline.pr(panel).tabIndex, -1, 'the panel takes focus inline');
    // An Escape a menu or confirmation already handled is not a Stop.
    await inline.fire(() => inline.pr(panel).onKeyDown({ key: 'Escape', defaultPrevented: true, preventDefault() {} }));
    assert.equal(inline.named('cancel').length, 0);
    await inline.fire(() => inline.pr(panel).onKeyDown({ key: 'Escape', defaultPrevented: false, preventDefault() {} }));
    assert.equal(inline.named('cancel').length, 1);
    assert.equal(inline.text(inline.by('pitch-build-progress-state')), 'Stopped');
  } finally { await inline.close(); }
});

test('(2) not_your_run hides Stop and says so; another refusal keeps Stop with the Worker\'s sentence', async () => {
  const m = await mount({}, {
    events: noStream, batch: async () => RUNNING,
    cancel: async () => { throw refusal(403, 'not_your_run', 'Only the member who started this run can stop it.'); },
  });
  try {
    await m.fire(() => m.pr(m.by('pitch-build-progress-stop')).onClick());
    // Mutation checked: keep Stop on not_your_run → the button is still drawn and this fails.
    assert.equal(m.by('pitch-build-progress-stop'), undefined);
    assert.equal(m.text(m.by('pitch-build-progress-stop-line')), 'Only the member who started this run can stop it.');
    assert.ok(m.by('pitch-build-progress-card-0'), 'the panel stays');
  } finally { await m.close(); }
  const busy = await mount({}, {
    events: noStream, batch: async () => RUNNING,
    cancel: async () => { throw refusal(409, 'deck_busy', 'This deck is saving right now. Try again in a moment.'); },
  });
  try {
    await busy.fire(() => busy.pr(busy.by('pitch-build-progress-stop')).onClick());
    assert.match(busy.text(busy.by('pitch-build-progress-stop-line')), /This deck is saving right now/);
    const again = busy.by('pitch-build-progress-stop');
    assert.ok(again && !busy.pr(again).disabled, 'Stop can be pressed again');
    await busy.fire(() => busy.pr(again).onClick());
    assert.equal(busy.named('cancel').length, 2);
  } finally { await busy.close(); }
});

test('(3) 503 on the event stream falls back to batch(uid); the stream\'s events update the rows while it runs', async () => {
  const m = await mount({}, { events: noStream, batch: async () => RUNNING });
  try {
    // Mutation checked: drop the fallback poll → batch is never read, the panel has no rows and this fails.
    assert.deepEqual(m.named('batch').map(([, u]) => u).slice(0, 1), [UID]);
    assert.ok(m.by('pitch-build-progress-card-1'), 'the run is drawn from the read');
    assert.match(m.text(m.by('pitch-build-progress-polling')), /reads the run every few seconds/);
  } finally { await m.close(); }
  let push;
  const live = await mount({}, {
    events: (_uid, onEvent) => new Promise(() => { push = onEvent; onEvent({ event: 'snapshot', data: RUNNING }); }),
    batch: async () => RUNNING,
  });
  try {
    assert.equal(live.named('batch').length, 0, 'a live stream is not polled');
    assert.match(live.text(live.by('pitch-build-progress-row-1-0')), /Metric Running/);
    await act(async () => { push({ event: 'step_done', data: { card_uid: 'c-traction', area_id: 'a1', element: 'metric', state: 'done', seconds: 0.1, cost_microusd: 0, charged_microusd: 3000 } }); });
    await live.settle();
    assert.match(live.text(live.by('pitch-build-progress-row-1-0')), /^Metric Done No model · free 0\.1 s free$/);
  } finally { await live.close(); }
  const empty = await mount({}, { events: noStream, batch: async () => ({ ...RUNNING, steps: [], counts: {} }) });
  try {
    assert.match(empty.text(empty.by('pitch-build-progress-empty')), /no steps/);
    assert.ok(empty.by('pitch-build-progress-stop'), 'Stop is still offered for a run with no steps');
  } finally { await empty.close(); }
});

test('the end is handed to the parent once, even when the run is read again after it ended', async () => {
  const ended = [];
  const DONE = { ...RUNNING, state: 'done', state_line: 'Done', steps: RUNNING.steps.map((x) => ({ ...x, state: 'done' })) };
  const m = await mount({ onEnded: (r) => ended.push(r.state_line) }, {
    events: async (_uid, onEvent) => { onEvent({ event: 'snapshot', data: DONE }); onEvent({ event: 'batch_done', data: { state: 'done' } }); },
    batch: async () => ({ ...DONE }),
  });
  try {
    assert.equal(m.named('batch').length, 1, 'batch_done reads the run once more');
    // Mutation checked: drop the once-guard → the re-read run hands "Done" twice and this fails.
    assert.deepEqual(ended, ['Done']);
    assert.match(m.text(m.by('pitch-build-progress-state')), /^Done$/);
  } finally { await m.close(); }
});

test('the presses start a run through narrativeOutline({ run: true }); the synchronous /decks/generate is not their press', () => {
  for (const f of ['NewDeck.jsx', 'OneClickBuild.jsx']) {
    const src = codeOnly(readFileSync(`frontend/src/pages/raise/pitch/${f}`, 'utf8'));
    // D9438: New deck's press also sends its outline, length, round and exclusions.
    assert.match(src, /narrativeOutline\(\{ projectId, audience(: brief\.audience)?(, outline: rows, length, roundRef, exclude)?, run: true, quoteUid: quoteUidOf\(/, `${f}: the build is the narrative run`);
    assert.doesNotMatch(src, /newDeckApi\.build\(/, `${f}: not /decks/generate`);
    assert.match(src, /batchUid=\{(run|buildRun)\?\.batchUid \?\? null\}/, `${f}: BuildProgress follows the run`);
  }
  // At 390 a row is two lines (area and state, then model, time and cost); one line from sm.
  const progress = readFileSync('frontend/src/pages/raise/pitch/BuildProgress.jsx', 'utf8');
  assert.match(progress, /grid-cols-\[minmax\(0,1fr\)_auto\][^"]*sm:grid-cols-\[minmax\(0,1\.2fr\)_minmax\(0,1\.5fr\)_110px_70px_80px\]/);
  assert.match(progress, /col-span-2 flex[^"]*sm:contents/);
});
