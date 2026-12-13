/**
 * D9834 part 2 (#9834, ERL-04, ERL-05, ERL-09 to ERL-11) — the "with Eadwyn" control's shared pieces. A
 * synthetic card wires them the way a surface will: the ✦ button, the price after the press, the run, the
 * proposal in the card with Keep and Discard, and the three refusals. No model runs: `quote` and `run` are
 * stubs, and the proposal is synthetic.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_controls_9834.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { installDocument } from './_contracts_dom.mjs';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import { EadwynRefusal, EadwynRunPanel, ProposalBlock, WithEadwyn, useEadwynRun } from '../src/ui/EadwynControls.jsx';
import {
  RUN_COPY, allowanceLeft, confirmLine, holdMoney, initialRun, refusalLine, runReducer, validQuote,
} from '../src/ui/eadwynRun.js';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const QUOTE = { model: 'Llama 3.3 70B Fast', hold_microusd: 4000 };
const BUDGET = { monthly_microusd: 20_000_000, month_spend_microusd: 6_200_000, month_reserved_microusd: 0 };
const tokens = () => Object.assign(new Error('out'), { status: 402, code: 'budget_user_month' });

function Card({ quote, run, off = null, budget = BUDGET, out = {} }) {
  const c = useEadwynRun({ quote, run });
  out.c = c;
  return h('section', { 'data-testid': 'card' },
    h('h2', null, 'Reconciliation exceptions'),
    h(WithEadwyn, { label: 'Summarise with Eadwyn', off, onPress: c.press, busy: c.state.step === 'quoting' || c.state.step === 'running' }),
    h(EadwynRunPanel, { what: 'Summarise the 4 exceptions with Eadwyn', running: 'Summarising 4 exceptions…', controller: c, budget, resets: '1 Jan 2027', onRetry: c.press }),
    c.state.step === 'landed' && h(ProposalBlock, {
      title: 'Eadwyn’s summary', uid: c.state.proposal?.uid ?? null, source: 'From the 4 lines above', charged: 3000, keepLabel: 'Keep as note',
      onDecided: c.decided,
    }, h('p', null, 'A synthetic summary.')));
}

async function mount(el) {
  const restore = installDocument();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(el); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(document.body).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  return {
    by, pr, settle,
    text: (n = document.body) => txt(n).replace(/\s+/g, ' ').trim(),
    async click(id) { const n = by(id); if (!n) throw new Error(`Missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    async unmount() { await act(async () => root.unmount()); restore(); },
  };
}

test('the model: the steps run in order, and a late or stray event changes nothing', () => {
  let s = runReducer(initialRun, { type: 'press' });
  assert.equal(s.step, 'quoting');
  assert.equal(runReducer(s, { type: 'run' }).step, 'quoting', 'a run before the price is known');
  s = runReducer(s, { type: 'quoted', quote: QUOTE });
  assert.equal(s.step, 'confirm');
  assert.equal(runReducer(s, { type: 'press' }), s, 'a second press while the confirmation is open');
  assert.equal(runReducer(s, { type: 'cancel' }), initialRun);
  s = runReducer(s, { type: 'run' });
  assert.equal(s.step, 'running');
  assert.equal(runReducer(s, { type: 'cancel' }), s, 'Cancel does not stop a run that started');
  assert.equal(runReducer(initialRun, { type: 'quoted', quote: QUOTE }), initialRun, 'a late quote opens nothing');
  const landed = runReducer(s, { type: 'landed', proposal: { uid: 'p1' } });
  assert.deepEqual([landed.step, landed.proposal.uid], ['landed', 'p1']);
  assert.equal(runReducer(landed, { type: 'decided' }), initialRun);
  // A quote that is not a whole hold is not a price.
  assert.equal(runReducer({ ...initialRun, step: 'quoting' }, { type: 'quoted', quote: { model: 'X', hold_microusd: 1.5 } }).step, 'quote_failed');
  assert.equal(runReducer({ ...initialRun, step: 'quoting' }, { type: 'quote_error', error: tokens() }).refusal, 'tokens');
  assert.equal(runReducer({ ...initialRun, step: 'running', quote: QUOTE }, { type: 'run_error', error: new Error('down') }).step, 'run_failed');
  assert.equal(validQuote({ model: ' ', hold_microusd: 1 }), false);
});

test('the words: the hold never rounds to zero, the allowance left is known or not named', () => {
  assert.equal(holdMoney(4000), '$0.004');
  assert.equal(holdMoney(30), '$0.00003', 'a hold under a cent prints exactly, never as zero');
  assert.equal(holdMoney(4001), '$0.004001');
  assert.equal(holdMoney(0), '$0.00');
  assert.equal(holdMoney(1_234_567), '$1.234567');
  assert.equal(holdMoney(13_800_000), '$13.80');
  assert.equal(holdMoney(-1), null);
  assert.equal(allowanceLeft(BUDGET), 13_800_000);
  assert.equal(allowanceLeft({ ...BUDGET, unlimited: true }), null);
  assert.equal(allowanceLeft(null), null);
  assert.equal(confirmLine(QUOTE, 13_800_000), 'Runs Llama 3.3 70B Fast · up to $0.004 from your allowance ($13.80 left this month).');
  assert.equal(confirmLine(QUOTE, null), 'Runs Llama 3.3 70B Fast · up to $0.004 from your allowance.');
  assert.equal(refusalLine('tokens'), 'You are out of AI tokens this month.');
  assert.equal(refusalLine({ kind: 'licence', area: 'Deals', licence: 'Investor' }), 'Eadwyn on Deals needs an Investor licence.');
  assert.equal(refusalLine({ kind: 'licence', area: 'Build', licence: 'Founder' }), 'Eadwyn on Build needs a Founder licence.');
  assert.equal(refusalLine({ kind: 'role' }), null, 'a role refusal is the disabled control, not a line');
});

test('ERL-04: the price shows only after the press; Run starts the run; the proposal lands in the card', async () => {
  let quotes = 0;
  let runs = 0;
  const m = await mount(h(Card, {
    quote: () => { quotes += 1; return Promise.resolve(QUOTE); },
    run: (q) => { runs += 1; assert.deepEqual(q, QUOTE); return Promise.resolve({ uid: 'rp-synthetic' }); },
  }));
  try {
    assert.doesNotMatch(m.text(), /\$|per 1M|Runs /, 'a price before the press');
    assert.equal(m.text(m.by('button-with-eadwyn')), '✦ Summarise with Eadwyn');
    await m.click('button-with-eadwyn');
    assert.equal(quotes, 1);
    const confirm = m.by('eadwyn-run-confirm');
    assert.equal(m.pr(confirm).role, 'group');
    assert.equal(m.pr(confirm)['aria-label'], 'Confirm run');
    assert.match(m.text(confirm), /Runs Llama 3\.3 70B Fast · up to \$0\.004 from your allowance \(\$13\.80 left this month\)\./);
    assert.equal(runs, 0, 'the run started before Run');
    await m.click('button-eadwyn-run');
    assert.equal(runs, 1);
    assert.match(m.text(m.by('eadwyn-proposal')), /Eadwyn’s summary · proposed, not kept/);
    assert.match(m.text(m.by('text-eadwyn-proposal-source')), /From the 4 lines above · charged \$0\.003/);
    assert.equal(m.text(m.by('button-eadwyn-keep')), 'Keep as note');
  } finally { await m.unmount(); }
});

test('Cancel runs nothing and charges nothing; the control is pressable again', async () => {
  let runs = 0;
  const m = await mount(h(Card, { quote: () => Promise.resolve(QUOTE), run: () => { runs += 1; return Promise.resolve({}); } }));
  try {
    await m.click('button-with-eadwyn');
    await m.click('button-eadwyn-cancel');
    assert.equal(runs, 0);
    assert.equal(m.by('eadwyn-run-confirm'), undefined);
    assert.equal(m.pr(m.by('button-with-eadwyn'))['aria-disabled'], undefined);
  } finally { await m.unmount(); }
});

test('a quote that cannot be read runs nothing and says so, with Retry', async () => {
  let fail = true;
  let runs = 0;
  const m = await mount(h(Card, {
    quote: () => (fail ? Promise.reject(new Error('down')) : Promise.resolve(QUOTE)),
    run: () => { runs += 1; return Promise.resolve({}); },
  }));
  try {
    await m.click('button-with-eadwyn');
    const block = m.by('eadwyn-run-quote-failed');
    assert.equal(m.pr(block).role, 'status');
    assert.equal(m.text(block), '! The price could not be read. Nothing ran and nothing was charged. Retry');
    assert.equal(runs, 0);
    fail = false;
    await m.click('button-eadwyn-retry');
    assert.ok(m.by('eadwyn-run-confirm'), 'Retry read the price again');
  } finally { await m.unmount(); }
});

test('a run that does not finish keeps nothing and offers Retry', async () => {
  const m = await mount(h(Card, { quote: () => Promise.resolve(QUOTE), run: () => Promise.reject(new Error('down')) }));
  try {
    await m.click('button-with-eadwyn');
    await m.click('button-eadwyn-run');
    assert.equal(m.text(m.by('eadwyn-run-run-failed')), `! ${RUN_COPY.runFailed} Retry`);
    assert.equal(m.by('eadwyn-proposal'), undefined);
  } finally { await m.unmount(); }
});

test('ERL-11: out of tokens is an alert at the control with Top up and the reset day', async () => {
  for (const at of ['quote', 'run']) {
    const m = await mount(h(Card, {
      quote: () => (at === 'quote' ? Promise.reject(tokens()) : Promise.resolve(QUOTE)),
      run: () => Promise.reject(tokens()),
    }));
    try {
      await m.click('button-with-eadwyn');
      if (at === 'run') await m.click('button-eadwyn-run');
      const block = m.by('eadwyn-refusal');
      assert.equal(m.pr(block).role, 'alert', at);
      assert.match(m.text(block), /^⊘ You are out of AI tokens this month\. Top up Resets 1 Jan 2027$/, at);
      assert.equal(m.pr(m.by('link-eadwyn-top-up')).href, '/pricing?for=models#add-tokens');
    } finally { await m.unmount(); }
  }
});

test('ERL-11: no licence says which licence and offers nothing; not for this role is a disabled control', async () => {
  const licence = renderToStaticMarkup(h(EadwynRefusal, { refusal: { kind: 'licence', area: 'Deals', licence: 'Investor' } }));
  assert.match(licence, /role="alert"/);
  assert.match(licence, /Eadwyn on Deals needs an Investor licence\./);
  assert.doesNotMatch(licence, /<button|<a /, 'a licence refusal offers something to press');
  let quotes = 0;
  const m = await mount(h(Card, { quote: () => { quotes += 1; return Promise.resolve(QUOTE); }, run: () => Promise.resolve({}), off: RUN_COPY.notForRole }));
  try {
    const b = m.by('button-with-eadwyn');
    assert.equal(m.pr(b)['aria-disabled'], 'true');
    assert.equal(m.text(b), '✦ Summarise with Eadwyn · not for your role');
    await m.click('button-with-eadwyn');
    assert.equal(quotes, 0, 'a control not for this role read a price');
  } finally { await m.unmount(); }
});

test('Keep and Discard decide the proposal on the Worker, one at a time; a refused decision changes nothing', async () => {
  const real = railProposalsApi.decide;
  const calls = [];
  let refuse = false;
  railProposalsApi.decide = (uid, decision) => { calls.push([uid, decision]); return refuse ? Promise.reject(Object.assign(new Error('That proposal was already decided.'), { status: 409 })) : Promise.resolve({ proposal: {} }); };
  try {
    for (const [button, decision] of [['button-eadwyn-keep', 'accept'], ['button-eadwyn-discard', 'discard']]) {
      calls.length = 0;
      const m = await mount(h(Card, { quote: () => Promise.resolve(QUOTE), run: () => Promise.resolve({ uid: 'rp-synthetic' }) }));
      try {
        await m.click('button-with-eadwyn');
        await m.click('button-eadwyn-run');
        await m.click(button);
        assert.deepEqual(calls, [['rp-synthetic', decision]]);
        assert.equal(m.by('eadwyn-proposal'), undefined, 'the block stays after its decision');
      } finally { await m.unmount(); }
    }
    refuse = true;
    const m = await mount(h(Card, { quote: () => Promise.resolve(QUOTE), run: () => Promise.resolve({ uid: 'rp-synthetic' }) }));
    try {
      await m.click('button-with-eadwyn');
      await m.click('button-eadwyn-run');
      await m.click('button-eadwyn-keep');
      assert.ok(m.by('eadwyn-proposal'), 'a refused Keep removed the proposal');
      assert.equal(m.text(m.by('text-eadwyn-proposal-error')), 'That proposal was already decided.');
    } finally { await m.unmount(); }
  } finally { railProposalsApi.decide = real; }
});

test('the pieces never call Eadwyn an advisor and are scanned surfaces; no rail file runs a model', () => {
  for (const f of ['frontend/src/ui/eadwynRun.js', 'frontend/src/ui/EadwynControls.jsx']) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\b(advis|advice|recommend|fiduciar)/i, f);
  }
  const script = read('scripts/check-regulated-wording.mjs');
  for (const f of ['frontend/src/ui/eadwynRun.js', 'frontend/src/ui/EadwynControls.jsx']) assert.ok(script.includes(`'${f}'`), `${f} is not scanned`);
  // The rail itself still runs nothing: the control lives on the page's card.
  assert.doesNotMatch(read('frontend/src/ui/WorkerRail.jsx'), /EadwynControls|useEadwynRun/);
});
