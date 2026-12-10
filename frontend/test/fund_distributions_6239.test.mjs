/**
 * D6239 (#6239) — Fund · Distributions for the GP of record (FV8, IFD08 on the
 * Investor Fund v2 canvas): the preview, Execute's request key, a double click,
 * the refusals and the status display, against a fake client.
 *
 *   · paid, pending and failed are counted apart; Distributed is paid lines
 *     only; a figure the read did not return is Unavailable or Not recorded,
 *     never 0;
 *   · one confirmation sends one idempotency key on every try (a timeout, a
 *     network failure, a cancelled step-up), a double click sends one request,
 *     and only a new confirmation or `idempotency_key_reused` mints another;
 *   · changing the proceeds drops the preview; the default carry rate and the
 *     unallocated cents are said;
 *   · Mark paid asks first, sends once, and a 409 reads "already settled".
 *
 * Every fund, LP and amount here is invented; no request leaves the process.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/fund_distributions_6239.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { installDocument } from './_contracts_dom.mjs';

import { DistributionsDesk } from '../src/pages/investor/InvestorFundDistributions.jsx';
import {
  distributionGroups, distributionRow, previewView, proceedsInput, newConfirmation, executeOutcome, markPaidOutcome, carryPercent, newKey,
} from '../src/pages/investor/fundDistributionsModel.js';

const h = React.createElement;
const FUND = { id: 12, name: 'Fixture Fund I' };

const ROWS = () => ({ ok: true, items: [
  { id: 1, fund_id: 12, lp_id: 3, lp_name: 'Harbor LP', lp_email: 'fixture@example.test', amount_cents: 250000, distribution_type: 'return_of_capital', status: 'paid', distributed_at: '2026-11-02 10:00:00', created_at: '2026-10-30' },
  { id: 2, fund_id: 12, lp_id: 4, lp_name: 'Cedar LP', amount_cents: 125050, distribution_type: 'profit_share', status: 'pending', distributed_at: null, created_at: '2026-11-20' },
  { id: 3, fund_id: 12, lp_id: 5, lp_name: 'Birch LP', amount_cents: 9900, distribution_type: 'exit_proceeds', status: 'failed', distributed_at: null, created_at: '2026-11-21' },
] });

const PREVIEW = (over = {}) => ({
  ok: true, fund_id: 12, proceeds_cents: 1000000, distributable: true,
  basis_returned_cents: 600000, profit_cents: 400000, carry_rate: 0.2, carry_rate_defaulted: true,
  carry_withheld_cents: 80000, distributable_cents: 920000, distribution_type: 'exit_proceeds',
  lines: [{ lp_id: 3, commitment_amount: 100, amount_cents: 306666, lp_name: 'Harbor LP' }, { lp_id: 4, commitment_amount: 200, amount_cents: 613332, lp_name: 'Cedar LP' }],
  dropped_lp_ids: [], unallocated_cents: 2, ...over,
});

const RECEIPT = (key, replayed = false) => ({
  ok: true, replayed,
  receipt: { uid: 'dx_fixture1', act: 'distribution.execute', fund_id: 12, proceeds_cents: 1000000, liquidity_event_id: 77, subsidiary_id: null, job_id: 'job_fx', idempotency_key: key, executed_by: 1, executed_at: '2026-12-10 02:00:00' },
  liquidity_event_id: 77, enqueued_job: { id: 'job_fx', status: 'queued' },
});

const refusal = (status, code, message) => Object.assign(new Error(message), { status, code });
const timeout = () => Object.assign(new Error('The request timed out.'), { code: 'timeout' });

/** A fake client: records every call; `execute` answers from a queue of outcomes. */
function fakeClient({ list = ROWS, preview = PREVIEW, executes = [], markPaid = [] } = {}) {
  const calls = { list: 0, preview: [], execute: [], markPaid: [] };
  const pending = [];
  return {
    calls, pending,
    list: async () => { calls.list += 1; const r = typeof list === 'function' ? list() : list; if (r instanceof Error) throw r; return r; },
    preview: async (fundId, cents) => { calls.preview.push({ fundId, cents }); const r = preview(cents); if (r instanceof Error) throw r; return r; },
    execute: (body) => {
      calls.execute.push(body);
      const next = executes.shift();
      if (next === 'hold') return new Promise((resolve) => pending.push(() => resolve(RECEIPT(body.idempotencyKey))));
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next ? next(body) : RECEIPT(body.idempotencyKey));
    },
    markPaid: async (id) => { calls.markPaid.push(id); const r = markPaid.shift(); if (r instanceof Error) throw r; return r ?? { ok: true, distribution: { id, status: 'paid' } }; },
  };
}

async function mount(props) {
  const restore = installDocument();
  globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {}; globalThis.dispatchEvent = () => true;
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { root.render(h(MemoryRouter, null, h(DistributionsDesk, { fund: FUND, ...props }))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const need = (id) => { const n = by(id); if (!n) throw new Error(`No ${id}`); return n; };
  return {
    by, settle, props: (id) => pr(need(id)),
    text: (n = container) => txt(n).replace(/\s+/g, ' ').trim(),
    async click(id, { wait = true } = {}) { await act(async () => { pr(need(id)).onClick?.({ preventDefault() {} }); }); if (wait) await settle(); },
    async type(id, value) { await act(async () => { pr(need(id)).onChange({ target: { value } }); }); await settle(); },
    async clickText(label) {
      const btn = walk(container).find((n) => n.tagName?.toLowerCase() === 'button' && txt(n).trim() === label);
      if (!btn) throw new Error(`No button ${label}`);
      await act(async () => { pr(btn).onClick?.({ preventDefault() {} }); }); await settle();
    },
    async submit() {
      const form = walk(container).find((n) => n.tagName?.toLowerCase() === 'form');
      await act(async () => { await pr(form).onSubmit({ preventDefault() {} }); }); await settle();
    },
    async unmount() { await act(async () => root.unmount()); restore(); },
  };
}

/** Open New distribution, preview $10,000.00 and confirm it. */
async function toConfirmation(m) {
  await m.click('button-new-distribution');
  await m.type('input-proceeds', '10000.00');
  await m.submit();
  await m.click('button-confirm-distribution');
}

// ------------------------------------------------------------------ the model

test('lines: paid, pending and failed counted apart; Distributed is paid only', () => {
  const g = distributionGroups(ROWS());
  assert.deepEqual([g.paid.total_cents, g.pending.total_cents, g.failed.total_cents, g.count], [250000, 125050, 9900, 3]);
  assert.equal(distributionGroups({ ok: true }), null, 'a read with no list is unreadable, never an empty fund');
  assert.equal(distributionGroups({ items: [] }).count, 0);
  const r = distributionRow({ id: 9, status: 'paid', amount_cents: null, distributed_at: null });
  assert.equal(r.amount_cents, null, 'a missing amount stays null, never 0');
  assert.equal(r.paid_on, null);
  assert.equal(distributionRow({ id: 9, status: 'weird' }).status, 'unknown');
  assert.equal(distributionRow(ROWS().items[0]).paid_on, '2026-11-02');
  assert.ok(!JSON.stringify(distributionRow(ROWS().items[0])).includes('example.test'), 'the LP email is not carried to the page');
});

test('proceeds: whole cents above zero, or the sentence', () => {
  assert.deepEqual(proceedsInput('10000.00'), { cents: 1000000, error: null });
  assert.equal(proceedsInput('').error, null, 'an empty field says nothing yet');
  for (const bad of ['0', '-5', '1.234', 'abc']) assert.equal(proceedsInput(bad).cents, null, bad);
  assert.match(proceedsInput('abc').error, /dollars and cents/);
});

test('preview view: lines largest first, To LPs summed, the default rate flagged', () => {
  const v = previewView(PREVIEW());
  assert.equal(v.to_lps_cents, 919998);
  assert.equal(v.lines[0].lp_name, 'Cedar LP');
  assert.equal(v.carry_rate_defaulted, true);
  assert.equal(v.unallocated_cents, 2);
  assert.equal(carryPercent(0.2), '20%');
  assert.equal(previewView({ ok: true }), null);
  assert.equal(previewView(PREVIEW({ lines: [] })).distributable, false, 'no line, nothing to distribute');
});

test('keys: a UUID-shaped key per confirmation, within D9757’s 16–128 of [A-Za-z0-9_-]', () => {
  const a = newConfirmation(12, previewView(PREVIEW()));
  const b = newConfirmation(12, previewView(PREVIEW()));
  assert.notEqual(a.key, b.key);
  for (const k of [a.key, newKey({ getRandomValues: (x) => x.fill(7) }), newKey({})]) assert.match(k, /^[A-Za-z0-9_-]{16,128}$/);
});

test('execute outcomes: retry keeps the key, reused starts a new confirmation, refusals say nothing was recorded', () => {
  assert.equal(executeOutcome(RECEIPT('k'), null).kind, 'receipt');
  assert.equal(executeOutcome(RECEIPT('k', true), null).replayed, true);
  assert.equal(executeOutcome({ ok: true }, null).kind, 'retry', 'an unreadable answer is not called recorded');
  assert.equal(executeOutcome(null, timeout()).kind, 'retry');
  assert.equal(executeOutcome(null, new TypeError('Failed to fetch')).kind, 'retry');
  assert.equal(executeOutcome(null, refusal(503, null, 'down')).kind, 'retry');
  assert.equal(executeOutcome(null, refusal(403, 'step_up_required', 'x')).kind, 'authenticate');
  assert.equal(executeOutcome(null, refusal(409, 'idempotency_key_reused', 'x')).kind, 'new_confirmation');
  const s = executeOutcome(null, refusal(403, 'super_admin_required', 'A Super Admin executes distributions.'));
  assert.deepEqual([s.kind, s.sentence], ['refused', 'A Super Admin executes distributions. Nothing was recorded.']);
  assert.match(executeOutcome(null, refusal(403, 'support_session_refused', 'x')).sentence, /support session/);
  assert.equal(executeOutcome(null, refusal(423, 'admin_frozen', 'Frozen.')).kind, 'refused');
});

test('mark paid outcomes: paid, already settled, unknown', () => {
  assert.equal(markPaidOutcome({ ok: true, distribution: { status: 'paid' } }, null).kind, 'paid');
  assert.equal(markPaidOutcome(null, refusal(409, null, 'already settled')).kind, 'settled');
  assert.equal(markPaidOutcome(null, timeout()).kind, 'unknown');
  assert.equal(markPaidOutcome({ ok: true }, null).kind, 'unknown');
  assert.match(markPaidOutcome(null, refusal(404, null, 'Not found')).sentence, /not changed/);
});

// ------------------------------------------------------------------ the page

test('status display: Distributed, Pending and Failed apart; unreadable reads Unavailable, not $0', async () => {
  const m = await mount({ client: fakeClient() });
  assert.match(m.text(m.by('stat-distributed')), /\$2,500\.00/);
  assert.match(m.text(m.by('stat-pending')), /\$1,250\.50/);
  assert.match(m.text(m.by('stat-failed')), /\$99\.00/);
  assert.equal(m.text(m.by('status-distribution-1')), 'Paid');
  assert.equal(m.text(m.by('status-distribution-3')), 'Failed');
  assert.ok(m.by('button-mark-paid-2'), 'a pending row can be marked paid');
  assert.ok(!m.by('button-mark-paid-1') && !m.by('button-mark-paid-3'), 'paid and failed rows cannot');
  assert.ok(!m.text().includes('example.test'), 'no LP email on the page');
  await m.unmount();

  const broken = await mount({ client: fakeClient({ list: () => refusal(500, null, 'boom') }) });
  assert.ok(broken.by('status-distributions-unreadable'));
  assert.match(broken.text(broken.by('stat-distributed')), /Unavailable/);
  assert.doesNotMatch(broken.text(broken.by('stat-distributed')), /\$0/);
  await broken.unmount();

  const empty = await mount({ client: fakeClient({ list: () => ({ ok: true, items: [] }) }) });
  assert.ok(empty.by('status-no-distributions'));
  assert.match(empty.text(empty.by('stat-distributed')), /\$0\.00/, 'a fund that read as empty is a measured zero');
  await empty.unmount();
});

test('preview: carry default and unallocated cents said; changing the proceeds drops it', async () => {
  const client = fakeClient();
  const m = await mount({ client });
  await m.click('button-new-distribution');
  assert.equal(m.props('button-preview').disabled, true, 'no amount, no preview');
  await m.type('input-proceeds', '10000.00');
  await m.submit();
  assert.deepEqual(client.calls.preview, [{ fundId: 12, cents: 1000000 }]);
  assert.ok(m.by('warn-carry-default'));
  assert.match(m.text(m.by('stat-carry')), /at 20% · default rate/);
  assert.match(m.text(m.by('note-unallocated')), /\$0\.02/);
  await m.type('input-proceeds', '10000.01');
  assert.ok(!m.by('preview-distribution'), 'the preview is dropped');
  assert.ok(!m.by('button-confirm-distribution'));
  await m.unmount();
});

test('execute: one confirmation, one key — the same key after a timeout, a network failure and a cancelled step-up', async () => {
  const client = fakeClient({ executes: [timeout(), new TypeError('Failed to fetch'), refusal(403, 'step_up_required', 'Step up.'), null] });
  const m = await mount({ client });
  await toConfirmation(m);
  assert.match(m.text(m.by('confirm-execute')), /\$800\.00 carry withheld, \$9,199\.98 to LPs on 2 lines/);
  await m.click('button-execute');
  assert.match(m.text(m.by('note-execute')), /not known/);
  await m.click('button-execute');
  await m.click('button-execute');
  assert.match(m.text(m.by('note-execute')), /authenticator/);
  await m.click('button-execute');
  const keys = client.calls.execute.map((b) => b.idempotencyKey);
  assert.equal(keys.length, 4);
  assert.equal(new Set(keys).size, 1, 'every retry of the confirmation sends its one key');
  assert.match(keys[0], /^[A-Za-z0-9_-]{16,128}$/);
  assert.deepEqual(client.calls.execute.map((b) => [b.fundId, b.proceedsCents]), Array(4).fill([12, 1000000]));
  assert.ok(m.by('card-distribution-receipt'));
  assert.match(m.text(m.by('text-receipt-lines')), /Not recorded yet · 2 lines previewed/, 'LP lines are not shown as written, nor as 0');
  assert.match(m.text(), /Distributed does not move until a row is marked paid/);
  assert.equal(client.calls.list, 2, 'the lines are read again after the receipt');
  await m.unmount();
});

test('execute: a new confirmation mints a new key; idempotency_key_reused ends the old one', async () => {
  const client = fakeClient({ executes: [refusal(409, 'idempotency_key_reused', 'Used.'), null] });
  const m = await mount({ client });
  await toConfirmation(m);
  await m.click('button-execute');
  assert.match(m.text(m.by('note-execute')), /Start a new confirmation/);
  assert.ok(!m.by('button-execute'), 'the used confirmation is gone');
  assert.ok(!m.by('preview-distribution'), 'and its preview, which may be stale: preview again first');
  await m.submit();
  await m.click('button-confirm-distribution');
  await m.click('button-execute');
  const [a, b] = client.calls.execute.map((x) => x.idempotencyKey);
  assert.notEqual(a, b);
  await m.unmount();
});

test('execute: a double click sends one request', async () => {
  const client = fakeClient({ executes: ['hold'] });
  const m = await mount({ client });
  await toConfirmation(m);
  const onClick = m.props('button-execute').onClick;
  await act(async () => { onClick(); onClick(); });
  await m.settle();
  assert.equal(client.calls.execute.length, 1, 'the second click while in flight sends nothing');
  assert.equal(m.props('button-execute').disabled, true);
  await act(async () => { client.pending.shift()(); });
  await m.settle();
  assert.ok(m.by('card-distribution-receipt'));
  await m.unmount();
});

test('execute: a replay reads Already queued; a refusal says nothing was recorded', async () => {
  const replay = fakeClient({ executes: [(b) => RECEIPT(b.idempotencyKey, true)] });
  const m = await mount({ client: replay });
  await toConfirmation(m);
  await m.click('button-execute');
  assert.match(m.text(m.by('card-distribution-receipt')), /Already queued.*nothing was written twice/);
  await m.unmount();

  const refused = fakeClient({ executes: [refusal(403, 'super_admin_required', 'A Super Admin executes distributions.')] });
  const r = await mount({ client: refused });
  await toConfirmation(r);
  await r.click('button-execute');
  assert.equal(r.text(r.by('note-execute')), 'A Super Admin executes distributions. Nothing was recorded.');
  await r.unmount();
});

test('the act table: a viewer it refuses reads the sentence where Confirm would be', async () => {
  const access = { acts: [{ act: 'distribution.execute', allowed: false, sentence: 'A Super Admin executes distributions.' }, { act: 'distribution.preview', allowed: true }] };
  const m = await mount({ client: fakeClient(), access });
  await m.click('button-new-distribution');
  await m.type('input-proceeds', '10000.00');
  await m.submit();
  assert.ok(m.by('preview-distribution'), 'a plain Admin still previews');
  assert.ok(!m.by('button-confirm-distribution'));
  assert.equal(m.text(m.by('text-execute-refused')), 'A Super Admin executes distributions.');
  await m.unmount();
});

test('mark paid: asks first, sends once, and a 409 reads already settled', async () => {
  const client = fakeClient({ markPaid: [refusal(409, null, 'already settled')] });
  const m = await mount({ client });
  await m.click('button-mark-paid-2');
  assert.equal(client.calls.markPaid.length, 0, 'the first click only asks');
  assert.match(m.text(m.by('confirm-mark-paid-2')), /Mark this row paid\? It credits Cedar LP ?’s returns and adds \$1,250\.50 to Distributed\. Only do this once the wire has left\./);
  const onClick = m.props('button-confirm-mark-paid-2').onClick;
  await act(async () => { onClick(); onClick(); });
  await m.settle();
  assert.deepEqual(client.calls.markPaid, [2], 'one request for a double click');
  assert.match(m.text(m.by('note-mark-paid-2')), /already settled/);
  assert.equal(client.calls.list, 2);
  await m.unmount();
});

test('deep link: ?distribution= marks its row; unrelated rows are untouched by mark paid', async () => {
  const client = fakeClient();
  const m = await mount({ client, selectedId: '2' });
  assert.equal(m.props('row-distribution-2')['aria-current'], 'true');
  assert.equal(m.props('row-distribution-1')['aria-current'], undefined);
  await m.click('button-mark-paid-2');
  await m.click('button-confirm-mark-paid-2');
  assert.deepEqual(client.calls.markPaid, [2], 'only the chosen row is sent');
  await m.unmount();
});

test('cancel: Back and Cancel send nothing and keep the preview', async () => {
  const client = fakeClient();
  const m = await mount({ client });
  await toConfirmation(m);
  await m.clickText('Back');
  assert.ok(!m.by('confirm-execute'), 'Back closes the confirmation');
  assert.ok(m.by('preview-distribution'), 'and keeps the preview');
  assert.equal(m.props('input-proceeds').value, '10000.00');
  await m.click('button-confirm-distribution');
  await m.clickText('Back');
  await m.clickText('Cancel');
  assert.ok(!m.by('form-new-distribution'), 'Cancel closes the form');
  assert.equal(client.calls.execute.length, 0, 'nothing was sent');
  await m.unmount();
});

test('server render: the desk draws without a DOM', () => {
  const html = renderToStaticMarkup(h(MemoryRouter, null, h(DistributionsDesk, { fund: FUND, client: fakeClient() })));
  assert.match(html, /Distributed/);
  assert.match(html, /New distribution/);
});

test('the doors: the route, and links from the landing card, Calls and the Accounting line', () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  assert.match(src('routes/fundDistributions.jsx'), /path="\/funds\/distributions"/);
  assert.match(src('routes/fundDistributions.jsx'), /guard\(\['admin', 'investor'\]/);
  assert.match(src('pages/investor/InvestorFundLanding.jsx'), /zone\('\/funds\/distributions'\)/);
  assert.match(src('pages/investor/InvestorFundCalls.jsx'), /`\/funds\/distributions\?fund=\$\{encodeURIComponent\(fund\.id\)\}`/);
  assert.match(src('pages/investor/InvestorFundAccounting.jsx'), /label === 'Distributions to LPs' \? <Link to=\{`\/funds\/distributions\?fund=/);
  assert.doesNotMatch(src('pages/investor/investorFundLandingModel.js'), /No GP page runs a distribution yet/);
});
