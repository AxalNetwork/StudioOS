// D9827 (#9827, U8 to U13) — HQ › AI allowances: a member's month grouped into deck runs, the month switch,
// and Refund a deck run with a reason, on `POST /api/ai-budget/deck-batches/:uid/refund`. Invented members,
// batches and amounts; the client is a fake, so nothing reaches a Worker and no model runs.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_deck_run_refund_9827.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { deckRuns, reasonCheck, refundRefusal, refundView, shiftMonth, shortId } from '../src/pages/hq/deckRunModel.js';
import { MemberAccountCard } from '../src/pages/hq/TokenPacks.jsx';
import { monthOf } from '../src/pages/hq/hqAiModel.js';

const h = React.createElement;
const A = 'c04e7a2b-5d1f-4e8a-9b3c-8f2d1e6a19fd';
const B = '9f2c1d3e-7a4b-4c5d-8e9f-0a1b2c3d41ab';
const row = (id, record, charged, extra = {}) => ({ id, at: `2026-11-27 14:0${id % 10}:00`, task: 'deck', model: 'anthropic/claude-sonnet', page: 'Raise · Pitch', option: 'Whole deck', record, guard_for: null, cost_microusd: 400000, charged_microusd: charged, ...extra });
const MONTH = (month, runs = [
  row(1, `deckstep:${A}:1`, 500000), row(2, `deckstep:${A}:2`, 600000), row(3, null, 0, { guard_for: 2, model: 'meta/llama-guard' }),
  row(4, `deckstep:${A}:2`, 100000), row(5, `deckstep:${B}:1`, 300000), row(6, 'interviews:7', 120000, { page: 'Validate · Interviews', option: 'Summarise' }),
]) => ({ member_id: 42, month, by_option: [], totals: { runs: runs.length, charged_microusd: 2120000 }, truncated: false, runs, runs_truncated: false });

const RESULT = (outcomes) => ({
  ok: true, batch_uid: A, member_id: 42, hold_status: 'settled', nothing_settled: false,
  refunded_count: outcomes.filter((o) => o === 'refunded').length, refunded_microusd: outcomes.filter((o) => o === 'refunded').length * 500000,
  already_refunded_count: outcomes.filter((o) => o === 'already_refunded').length, already_refunded_microusd: outcomes.filter((o) => o === 'already_refunded').length * 500000,
  charges: outcomes.map((o, i) => ({ seq: i + 1, charged_microusd: 500000, refunded_microusd: o === 'refunded' ? 500000 : 0, outcome: o })),
  message: outcomes.includes('refunded') ? 'Refunded 2 charges to the member’s AI tokens.' : 'Nothing new to refund: every charge of this run was refunded before.',
});

// ─────────────────────────────────────────────────────────── the model

test('rows group by batch: distinct steps, a guard check counted with its step and never as one, other rows apart', () => {
  const { runs, other } = deckRuns(MONTH('2026-11').runs);
  assert.deepEqual(runs.map((r) => r.uid), [B, A], 'newest first');
  const a = runs.find((r) => r.uid === A);
  assert.deepEqual(a.steps, [1, 2], 'two steps, though step 2 has two rows and a guard check');
  assert.equal(a.rows.length, 4);
  assert.equal(a.rows.filter((r) => r.guard).length, 1);
  assert.equal(a.charged, '$1.20');
  assert.equal(a.short, 'c04e…19fd');
  assert.deepEqual(other.map((r) => r.id), [6]);
  const unrecorded = deckRuns([row(1, `deckstep:${A}:1`, 500000), row(2, `deckstep:${A}:2`, null)]).runs[0];
  assert.equal(unrecorded.charged, null, 'a charge not recorded makes the total Not recorded, never $0');
  assert.equal(shortId('short'), 'short');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});

test('the reason is refused outside 10 to 400 characters, trimmed as the Worker trims it', () => {
  assert.equal(reasonCheck('123456789').ok, false);
  assert.equal(reasonCheck('   123456789   ').ok, false, 'spaces do not count');
  assert.equal(reasonCheck('1234567890').ok, true);
  assert.equal(reasonCheck('x'.repeat(400)).ok, true);
  assert.equal(reasonCheck('x'.repeat(401)).ok, false);
  assert.equal(reasonCheck('').error, 'Give a reason of 10 to 400 characters.');
});

test('each outcome word and glyph maps from the Worker’s result, with the totals now and before', () => {
  const v = refundView(RESULT(['already_refunded', 'refunded', 'refunded', 'over_settled']));
  assert.deepEqual(v.charges.map((c) => [c.seq, c.word, c.glyph]), [
    [1, 'Already refunded', '↺'], [2, 'Refunded', '✓'], [3, 'Refunded', '✓'], [4, 'Not refunded: over what the run settled', '∅'],
  ]);
  assert.deepEqual([v.now.amount, v.now.line], ['$1.00', '2 charges · steps 2, 3']);
  assert.deepEqual([v.before.amount, v.before.line], ['$0.50', '1 charge · step 1']);
  assert.equal(v.notified, true);
  const second = refundView(RESULT(['already_refunded', 'already_refunded']));
  assert.deepEqual([second.now.amount, second.now.line, second.notified], ['$0.00', '0 charges', false], 'a second press: a measured zero, no notice');
  const review = refundView({ ok: true, batch_uid: A, member_id: 42, hold_status: 'review', nothing_settled: true, charges: [], message: 'Nothing to refund yet: this run’s hold is in HQ’s review queue. Decide it there.' });
  assert.equal(review.inReview, true);
  assert.equal(refundView({ ok: true }), null, 'an answer the screen cannot read is not drawn as a result');
});

test('a refused press is shown where it belongs; the 423 body is kept as sent', () => {
  assert.deepEqual(refundRefusal({ status: 400, code: 'reason_required', data: { error: 'reason_required', message: 'Give a reason of 10 to 400 characters.' } }), { at: 'reason', text: 'Give a reason of 10 to 400 characters.' });
  assert.equal(refundRefusal({ status: 404, data: { error: 'batch_not_found' } }).at, 'id');
  assert.equal(refundRefusal({ status: 503, data: { error: 'deck_batch_refund_not_recorded', message: 'The refund was not recorded. Charges already refunded stay refunded; press again to finish.' } }).retry, true);
  const body = { error: 'recovery_cool_off', message: 'This account is in a recovery cool-off. HQ actions are paused until it ends.', cool_off_until: '2026-12-06T10:00:00Z' };
  const paused = refundRefusal({ status: 423, data: body, message: 'x' });
  assert.deepEqual([paused.paused, paused.text, paused.until, paused.body], [true, body.message, body.cool_off_until, body]);
  assert.equal(refundRefusal({ status: 403 }).refused, true);
});

// ─────────────────────────────────────────────────────────── the card, used

async function mounted({ member = async () => { throw Object.assign(new Error('Super Admin required'), { status: 403 }); }, refund, months = {} } = {}) {
  const restore = installDocument('', { focus: true });
  const prevMatch = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const calls = { runs: [], refund: [], member: 0 };
  const budget = {
    memberRuns: async (id, { month }) => { calls.runs.push(month); if (typeof months[month] === 'function') return months[month](month); if (months[month] === 'fail') throw Object.assign(new Error('Unreadable'), { status: 503 }); return months[month] ?? MONTH(month); },
    refundDeckBatch: async (uid, b) => { calls.refund.push([uid, b]); return refund ? refund(uid, b, calls.refund.length) : RESULT(['refunded']); },
  };
  const packs = { member: async (...a) => { calls.member += 1; return member(...a); } };
  // MemberSpend takes the budget client from its default; the card passes none, so it is swapped on the module.
  const mod = await import('../src/lib/api/aiBudget.js');
  const saved = { memberRuns: mod.aiBudgetApi.memberRuns, refundDeckBatch: mod.aiBudgetApi.refundDeckBatch };
  Object.assign(mod.aiBudgetApi, budget);
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(MemoryRouter, null, h(MemberAccountCard, { api: packs, users: { adminListUsers: async () => [] } }))); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const all = (id) => walk(container).filter((n) => pr(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const v = {
    calls, by, all, has: (id) => !!by(id), text: (id) => txt(by(id)).replace(/\s+/g, ' ').trim(),
    async click(node) { const n = typeof node === 'string' ? by(node) : node; if (!n) throw new Error(`Missing ${node}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {}, currentTarget: n }); }); await settle(); },
    async type(id, value) { const n = by(id); if (!n) throw new Error(`Missing ${id}`); await act(async () => { pr(n).onChange?.({ target: { value } }); }); await settle(); },
    async submit(id) { const n = by(id); await act(async () => { await pr(n).onSubmit?.({ preventDefault() {} }); }); await settle(); },
    disabled: (id) => pr(by(id)).disabled === true,
    async close() { await act(async () => root.unmount()); Object.assign(mod.aiBudgetApi, saved); globalThis.matchMedia = prevMatch; restore(); },
  };
  await v.type('hq-member-query', '42');
  await v.submit('hq-member-lookup');
  return v;
}

test('an HQ Admin sees the month and Refund with the account section Refused', async () => {
  const v = await mounted();
  try {
    assert.match(v.text('hq-member-account-refused'), /Refused Balance and ledger: Super Admin only\./);
    assert.equal(v.has('hq-member-account'), false, 'no account section is drawn from a refused read');
    assert.equal(v.has('hq-member-error'), false, 'a refused account read is not the lookup failing');
    assert.equal(v.all('hq-deck-run').length, 2);
    assert.equal(v.all('hq-deck-run-refund').length, 2);
    assert.match(v.text('hq-member-month'), new RegExp(monthOf()));
  } finally { await v.close(); }
});

test('the month switch reads the earlier month and never shows the last month under the new one', async () => {
  const prev = shiftMonth(monthOf(), -1);
  const v = await mounted({ months: { [prev]: MONTH(prev, [row(9, `deckstep:${B}:3`, 200000)]) } });
  try {
    assert.equal(v.disabled('hq-member-month-next'), true, 'no month after this one');
    await v.click('hq-member-month-prev');
    assert.deepEqual(v.calls.runs, [monthOf(), prev]);
    assert.match(v.text('hq-member-month'), new RegExp(prev));
    assert.equal(v.all('hq-deck-run').length, 1, 'the earlier month’s one run');
    assert.match(v.text('hq-deck-run-line'), /\[ ?1 ?\] step \( ?3 ?\) · charged \$0\.20 this month/);
  } finally { await v.close(); }
});

test('Refund this run: the reason is required, the press sends it once, and a second press reports Already refunded', async () => {
  const v = await mounted({ refund: (uid, b, n) => RESULT(n === 1 ? ['refunded', 'refunded'] : ['already_refunded', 'already_refunded']) });
  try {
    const refundA = v.all('hq-deck-run').find((n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))[1]['data-batch'] === A);
    const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
    const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
    await v.click(walk(refundA).find((n) => pr(n)['data-testid'] === 'hq-deck-run-refund'));
    assert.match(v.text('deck-refund-batch'), new RegExp(A));
    assert.equal(v.disabled('deck-refund-go'), true, 'nothing to press without a reason');
    await v.type('deck-refund-reason', 'Timed out');
    assert.equal(v.disabled('deck-refund-go'), true, '9 characters is too short');
    await v.type('deck-refund-reason', 'The run timed out on step 2 and was retried.');
    assert.match(v.text('deck-refund-go'), /Refund up to \$1\.20/);
    await v.click('deck-refund-go');
    assert.deepEqual(v.calls.refund, [[A, { reason: 'The run timed out on step 2 and was retried.' }]]);
    assert.deepEqual(v.all('deck-refund-charge').map((n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))[1]['data-outcome']), ['refunded', 'refunded']);
    await v.click('deck-refund-done');
    assert.match(v.text('hq-deck-run-refunded'), /Refunded just now · \$1\.00/);
    // The same run again.
    const again = v.all('hq-deck-run').find((n) => pr(n)['data-batch'] === A);
    await v.click(walk(again).find((n) => pr(n)['data-testid'] === 'hq-deck-run-refund'));
    await v.type('deck-refund-reason', 'Pressed again to be sure.');
    await v.click('deck-refund-go');
    assert.equal(v.calls.refund.length, 2);
    assert.match(v.text('deck-refund-message'), /Nothing new to refund/);
    assert.match(v.text('deck-refund-totals'), /Refunded now \$0\.00 0 charges/);
    assert.match(v.text('deck-refund-notice'), /No notice was sent/);
  } finally { await v.close(); }
});

test('a 423 cool-off is shown word for word and keeps the reason; a 400 sits on the reason field', async () => {
  const body = { error: 'recovery_cool_off', message: 'This account is in a recovery cool-off. HQ actions are paused until it ends.', cool_off_until: '2026-12-06T10:00:00Z' };
  const v = await mounted({ refund: (uid, b, n) => { throw Object.assign(new Error(n === 1 ? 'x' : body.message), n === 1 ? { status: 400, code: 'reason_required', data: { error: 'reason_required', message: 'Give a reason of 10 to 400 characters.' } } : { status: 423, data: body }); } });
  try {
    await v.click(v.all('hq-deck-run-refund')[0]);
    await v.type('deck-refund-reason', 'A reason the Worker refuses.');
    await v.click('deck-refund-go');
    assert.equal(v.text('deck-refund-reason-error'), 'Give a reason of 10 to 400 characters.');
    await v.type('deck-refund-reason', 'A reason sent while paused.');
    await v.click('deck-refund-go');
    assert.match(v.text('deck-refund-refusal'), new RegExp(`${body.message}.*cool_off_until · ${body.cool_off_until}`));
    assert.equal(v.disabled('deck-refund-go'), true, 'no press while paused');
    const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
    assert.equal(pr(v.by('deck-refund-reason')).value, 'A reason sent while paused.', 'the reason is kept');
  } finally { await v.close(); }
});

test('a Super Admin’s ledger is read again after a refund', async () => {
  let ledger = [];
  const account = () => ({ allowance: null, balance: null, ledger: { rows: ledger, next_before: null }, purchases: [], shortfalls: [] });
  const v = await mounted({ member: async () => account(), refund: () => { ledger = [{ uid: 'l1', kind: 'adjustment', delta_microusd: 1000000, reason: 'Deck batch refund', created_at: '2026-11-28 10:00:00' }]; return RESULT(['refunded', 'refunded']); } });
  try {
    assert.equal(v.has('hq-member-account-refused'), false);
    const before = v.calls.member;
    await v.click(v.all('hq-deck-run-refund')[0]);
    await v.type('deck-refund-reason', 'The run timed out on step 2.');
    await v.click('deck-refund-go');
    assert.equal(v.calls.member, before + 1, 'the account, and so the ledger, is read again');
  } finally { await v.close(); }
});

test('the wiring: the client method names the route, the sheet holds the canvas words, Eadwyn is ◇', () => {
  const client = readFileSync('frontend/src/lib/api/aiBudget.js', 'utf8');
  assert.match(client, /refundDeckBatch: \(uid, \{ reason \} = \{\}\) => request\(`\/ai-budget\/deck-batches\/\$\{enc\(uid\)\}\/refund`, \{ method: 'POST'/);
  const sheet = readFileSync('frontend/src/pages/hq/DeckRunRefundSheet.jsx', 'utf8');
  for (const words of ['The founder never sees this reason.', 'Refunding… do not close.', 'Open the review queue', 'Draft with Eadwyn', 'backend required']) assert.ok(sheet.includes(words), words);
  assert.doesNotMatch(sheet, /\b(alert|confirm|prompt)\(/);
});

test('while the earlier month is still being read, the current month’s runs are not shown under its name', async () => {
  const prev = shiftMonth(monthOf(), -1);
  let release;
  const v = await mounted({ months: { [prev]: (m) => new Promise((r) => { release = () => r(MONTH(m, [])); }) } });
  try {
    assert.equal(v.all('hq-deck-run').length, 2);
    await v.click('hq-member-month-prev');
    assert.match(v.text('hq-member-month'), new RegExp(prev));
    assert.equal(v.has('hq-member-month-loading'), true);
    assert.equal(v.all('hq-deck-run').length, 0, 'the last month’s two runs are gone while the new month is read');
    release(); await v.click(v.by('hq-member-month'));
    assert.equal(v.has('hq-deck-runs-none'), true);
  } finally { await v.close(); }
});

test('two presses while the refund is on its way send it once', async () => {
  let finish;
  const v = await mounted({ refund: () => new Promise((r) => { finish = () => r(RESULT(['refunded'])); }) });
  try {
    await v.click(v.all('hq-deck-run-refund')[0]);
    await v.type('deck-refund-reason', 'The run failed at step 1.');
    const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
    const go = pr(v.by('deck-refund-go')).onClick;
    await act(async () => { go({ preventDefault() {} }); go({ preventDefault() {} }); });
    assert.equal(v.calls.refund.length, 1);
    await act(async () => { finish(); });
  } finally { await v.close(); }
});

test('a run of one row says 1 row', async () => {
  const v = await mounted({ months: { [monthOf()]: MONTH(monthOf(), [row(1, `deckstep:${A}:1`, 500000)]) } });
  try { assert.match(v.text('hq-deck-run-rows-toggle'), /Show rows · 1 row · /); } finally { await v.close(); }
});
