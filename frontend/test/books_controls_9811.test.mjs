import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { waitForAct } from './_waitUntil.mjs';
import { fundLedgerApi } from '../src/lib/api/fundLedger.js';
import BooksActionDialog from '../src/pages/admin/fundAdmin/BooksActionDialog.jsx';
import { BooksTab } from '../src/pages/admin/fundAdmin/BooksTab.jsx';
import { booksGate, cents, journalCheck, periodCheck, periodDays, reversingForm, simpleCheck, validDate } from '../src/pages/admin/fundAdmin/booksModel.js';

const h = React.createElement;
const PERIOD = { id: 2, label: '2026 Q4', start_date: '2026-10-01', end_date: '2026-12-31', closed: 0 };
const ACCOUNTS = [
  { id: 101, code: '1000', name: 'Cash', category: 'asset', retired_at: null },
  { id: 201, code: '2000', name: 'Fee payable', category: 'liability', retired_at: null },
  { id: 501, code: '5000', name: 'Fee expense', category: 'expense', retired_at: null },
];
const FUND = { id: 71, name: 'Synthetic Meadow Fund', full_read: true, can_manage: true, period: PERIOD, periods: [PERIOD], summary: { entry_count: 0, fee_cents: null, expense_cents: null, reconciled_lines: 0 }, journal: [], trial_balance: [] };
const TERMS = [{ id: 7, effective_date: '2026-10-01', annual_bps: 200, basis_cents: 10000000, source: 'Synthetic agreement' }];
const ACCESS = { acts: [{ act: 'fund_ledger.write', allowed: true }] };
const ready = (items) => ({ status: 'ready', data: { items } });
const form = () => ({ entry_date: '2026-12-20', description: 'Synthetic journal entry', lines: [{ account_id: '101', debit: '10.00', credit: '' }, { account_id: '201', debit: '', credit: '10.00' }] });

test('Books money, dates, journal balance and account scope retain exact cents', () => {
  assert.equal(cents('1,234.56'), 123456);
  assert.equal(cents('0'), 0);
  assert.equal(cents('1.001'), null);
  assert.equal(cents('-1'), null);
  assert.equal(validDate('2026-02-30'), false);
  assert.equal(periodDays(PERIOD), 92);
  assert.equal(journalCheck(form(), PERIOD, ACCOUNTS).valid, true);
  const unbalanced = form(); unbalanced.lines[1].credit = '9.99';
  assert.equal(journalCheck(unbalanced, PERIOD, ACCOUNTS).valid, false);
  const foreign = form(); foreign.lines[0].account_id = '999';
  assert.match(journalCheck(foreign, PERIOD, ACCOUNTS).errors.account_0, /this fund/);
  assert.match(journalCheck(form(), { ...PERIOD, closed: 1 }, ACCOUNTS).errors.period, /closed/);
});

test('overlap boundaries, permissions, reversal and statement amounts are explicit', () => {
  assert.equal(periodCheck({ label: 'Overlap', start_date: '2026-12-31', end_date: '2027-03-31' }, [PERIOD]).valid, false);
  assert.equal(periodCheck({ label: 'Next', start_date: '2027-01-01', end_date: '2027-03-31' }, [PERIOD]).valid, true);
  assert.equal(booksGate(null, FUND).allowed, false);
  assert.equal(booksGate({ acts: [] }, FUND).allowed, false);
  assert.equal(booksGate(ACCESS, { ...FUND, can_manage: false }).allowed, false);
  assert.equal(booksGate(ACCESS, FUND).allowed, true);
  for (const allowed of [false, null, undefined, 'true']) assert.equal(booksGate({ acts: [{ act: 'fund_ledger.write', allowed, sentence: 'Synthetic denial' }] }, FUND).allowed, false);
  assert.deepEqual(reversingForm({ description: 'Original', lines: [{ account_id: 101, debit_cents: 1000, credit_cents: 0 }] }).lines, [{ account_id: '101', debit: '0.00', credit: '10.00' }]);
  assert.equal(simpleCheck('tie', { statement_reference: 'Synthetic statement', statement_line_reference: '17', statement_date: '2026-12-20', statement_amount_cents: 999999 }, { period: PERIOD, line: { debit_cents: 1000, credit_cents: 0 } }).body.statement_amount_cents, 1000);
  assert.equal(simpleCheck('reopen', { reason: '' }).valid, false);
  assert.equal(simpleCheck('terms', { effective_date: '2026-10-01', rate: '0', basis: '0', source: 'Synthetic zero-rate agreement' }).body.annual_bps, 0);
});

async function mounted({ action = null, fund = FUND, allow = true, response = null, accounts = ACCOUNTS, failRead = null } = {}) {
  const prior = globalThis.fetch;
  const calls = [];
  let chart = accounts.map((row) => ({ ...row }));
  let reloads = 0;
  let closes = 0;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url), 'https://synthetic.invalid').pathname;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, body });
    if (method === 'GET') {
      if (failRead && path.endsWith(failRead)) return Response.json({ error: 'fund_ledger_unreadable', message: 'Synthetic read unavailable.' }, { status: 503 });
      if (path === '/api/fund-ledger') return Response.json({ items: [fund] });
      if (path.endsWith('/accounts')) return Response.json({ items: chart });
      if (path.endsWith('/fee-terms')) return Response.json({ items: TERMS });
      if (path.endsWith('/history')) return Response.json({ items: [] });
      if (path === `/api/fund-ledger/${fund.id}`) return Response.json(fund);
      return Response.json({ error: 'unexpected_read' }, { status: 404 });
    }
    if (response) return response({ path, method, body });
    if (path.endsWith('/accounts')) { const row = { ...body, id: 800 + chart.length, retired_at: null }; chart.push(row); return Response.json(row, { status: 201 }); }
    return Response.json({ uid: 'synthetic-entry', debit_cents: 1000, credit_cents: 1000 }, { status: 201 });
  };
  const props = { action, fund, accounts, terms: ready(TERMS), feesReference: { status: 'ready', data: { terms: [] } }, allow,
    reason: allow ? null : 'Permissions could not be verified.', ledger: fundLedgerApi,
    onClose() { closes++; }, async onRecorded() { reloads++; }, async onReload() { reloads++; }, onAction() {} };
  let m;
  try {
    m = await mountContracts(action ? h(BooksActionDialog, props) : h(BooksTab, { apis: { ledger: fundLedgerApi, fees: { state: async () => ({ terms: [] }) } }, access: allow ? ACCESS : null, selectedFund: fund.id }), '/admin/fund-admin/banking/books');
  } catch (error) { globalThis.fetch = prior; throw error; }
  const by = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
  const need = (id) => { const n = by(id); assert.ok(n, `missing ${id}`); return n; };
  const change = async (id, value) => { await act(async () => m.props(need(id)).onChange({ target: { value } })); };
  const press = async (id) => { const n = need(id); assert.ok(!m.props(n).disabled, `${id} is disabled`); await act(async () => { await m.props(n).onClick({ preventDefault() {}, stopPropagation() {} }); }); };
  if (!action) await waitForAct(() => by('books-view-journal') && calls.some((c) => c.path.endsWith('/history')), { label: 'Books reads', describe: () => m.text() });
  return { ...m, by, need, change, press, calls, reloads: () => reloads, closes: () => closes, writes: () => calls.filter((c) => c.method !== 'GET'), async done() { await m.unmount(); globalThis.fetch = prior; } };
}

async function fillJournal(m, credit = '10.00') {
  await m.change('books-entry_date', '2026-12-20'); await m.change('books-description', 'Synthetic journal entry');
  await m.change('books-line-0-account', '101'); await m.change('books-line-0-debit', '10.00');
  await m.change('books-line-1-account', '201'); await m.change('books-line-1-credit', credit);
}

test('journal Review is blocked out of balance; an explicit Post uses the real client with exact cents', async () => {
  const m = await mounted({ action: { kind: 'journal' } });
  try {
    await fillJournal(m, '9.99');
    assert.equal(m.props(m.need('books-review-go')).disabled, true);
    assert.match(m.text(), /Out of balance by \$0.01/);
    assert.equal(m.writes().length, 0);
    await m.change('books-line-1-credit', '10.00'); await m.press('books-review-go');
    assert.equal(m.writes().length, 0, 'Review does not post');
    await m.press('books-record-go');
    assert.deepEqual(m.writes(), [{ method: 'POST', path: '/api/fund-ledger/71/periods/2/entries', body: { entry_date: '2026-12-20', description: 'Synthetic journal entry', lines: [{ account_id: 101, debit_cents: 1000, credit_cents: 0 }, { account_id: 201, debit_cents: 0, credit_cents: 1000 }] } }]);
    assert.ok(m.by('books-receipt'));
  } finally { await m.done(); }
});

test('a closed-period refusal keeps every typed journal line and does not retry automatically', async () => {
  const message = 'This accounting period is closed. Reopen it with a reason before posting.';
  const m = await mounted({ action: { kind: 'journal' }, response: () => Response.json({ error: 'fund_ledger_refused', message, detail: message }, { status: 409 }) });
  try {
    await fillJournal(m); await m.press('books-review-go'); await m.press('books-record-go');
    assert.match(m.text(), /This accounting period is closed/);
    assert.equal(m.closes(), 0, 'a refusal must not close the dialog');
    assert.match(m.text(), /Your edit is kept here/);
    assert.equal(m.writes().length, 1);
    await m.click('Back to edit');
    assert.equal(m.props(m.need('books-description')).value, 'Synthetic journal entry');
    assert.equal(m.props(m.need('books-line-1-credit')).value, '10.00');
    assert.equal(m.by('books-receipt'), undefined);
  } finally { await m.done(); }
});

test('overlapping periods are refused on their dates before a write', async () => {
  const m = await mounted({ action: { kind: 'period' } });
  try {
    await m.change('books-label', 'Synthetic overlap'); await m.change('books-start_date', '2026-12-31'); await m.change('books-end_date', '2027-03-31');
    assert.match(m.text(), /overlap a recorded accounting period/);
    assert.equal(m.props(m.need('books-review-go')).disabled, true);
    assert.equal(m.writes().length, 0);
  } finally { await m.done(); }
});

for (const amount of [7351, 0]) test(`fee accrual displays the Worker's returned ${amount} cents, including recorded zero`, async () => {
  const m = await mounted({ action: { kind: 'accrual' }, response: () => Response.json({ uid: 'synthetic-fee', fee_cents: amount, fee_terms_id: 7, debit_cents: amount, credit_cents: amount }, { status: 201 }) });
  try {
    await m.change('books-expense_account_id', '501'); await m.change('books-payable_account_id', '201'); await m.press('books-review-go');
    assert.match(m.text(), /92 days/); assert.match(m.text(), /Shown on the posting receipt/);
    assert.equal(m.writes().length, 0);
    await m.press('books-record-go');
    assert.deepEqual(m.writes()[0], { method: 'POST', path: '/api/fund-ledger/71/periods/2/fee-accrual', body: { expense_account_id: 501, payable_account_id: 201 } });
    assert.match(m.text(), amount === 0 ? /Accrued \$0.00/ : /Accrued \$73.51/);
    assert.equal(m.writes().length, 1);
  } finally { await m.done(); }
});

test('an unverified act table permits no write, and a failed chart read is Unavailable', async () => {
  const m = await mounted({ allow: false });
  try { assert.match(m.text(), /Permissions could not be verified/); assert.equal(m.writes().length, 0); }
  finally { await m.done(); }
  const n = await mounted({ failRead: '/accounts' });
  try {
    await n.press('books-view-chart');
    await waitForAct(() => n.text().includes('Unavailable: the chart'), { describe: () => n.text() });
    assert.doesNotMatch(n.text(), /Not recorded: no accounts/);
    assert.equal(n.by('books-starter-chart'), undefined);
    assert.equal(n.writes().length, 0);
  } finally { await n.done(); }
});

test('Books reads, proposals and Review never post a fee automatically', async () => {
  const m = await mounted();
  try {
    await waitForAct(() => m.by('books-fee-proposal'), { describe: () => m.text() });
    assert.equal(m.writes().length, 0);
    await m.click('Accept');
    assert.ok(m.by('books-action-dialog'));
    assert.equal(m.writes().length, 0);
  } finally { await m.done(); }
});

test('expense and statement tie requests use exact two-line amounts and a locked ledger amount', async () => {
  const m = await mounted({ action: { kind: 'expense' } });
  try {
    await m.change('books-entry_date', '2026-12-20'); await m.change('books-description', 'Synthetic administrator expense');
    await m.change('books-expense_account_id', '501'); await m.change('books-credit_account_id', '101'); await m.change('books-amount', '12.34');
    await m.press('books-review-go'); await m.press('books-record-go');
    assert.deepEqual(m.writes()[0], { method: 'POST', path: '/api/fund-ledger/71/periods/2/expenses', body: { expense_account_id: 501, credit_account_id: 101, amount_cents: 1234, entry_date: '2026-12-20', description: 'Synthetic administrator expense' } });
  } finally { await m.done(); }
  const line = { id: 11, code: '1000', name: 'Cash', debit_cents: 1000, credit_cents: 0 };
  const n = await mounted({ action: { kind: 'tie', line } });
  try {
    assert.equal(n.props(n.need('books-statement_amount')).readOnly, true);
    assert.equal(n.props(n.need('books-statement_amount')).value, '10.00');
    await n.change('books-statement_reference', 'Synthetic statement'); await n.change('books-statement_line_reference', '17'); await n.change('books-statement_date', '2026-12-20');
    await n.press('books-review-go'); await n.press('books-record-go');
    assert.deepEqual(n.writes()[0], { method: 'POST', path: '/api/fund-ledger/71/lines/11/reconcile', body: { statement_reference: 'Synthetic statement', statement_line_reference: '17', statement_date: '2026-12-20', statement_amount_cents: 1000 } });
  } finally { await n.done(); }
});

test('close and reopen use the real period client, with a required retained reason', async () => {
  const m = await mounted({ action: { kind: 'close' }, response: () => Response.json({ period_id: 2, closed: true, version: 2 }) });
  try {
    assert.equal(m.writes().length, 0); await m.press('books-record-go');
    assert.deepEqual(m.writes()[0], { method: 'POST', path: '/api/fund-ledger/71/periods/2/state', body: { closed: true } });
  } finally { await m.done(); }
  const n = await mounted({ action: { kind: 'reopen' }, fund: { ...FUND, period: { ...PERIOD, closed: 1 } }, response: () => Response.json({ period_id: 2, closed: false, version: 3 }) });
  try {
    assert.equal(n.props(n.need('books-review-go')).disabled, true);
    await n.change('books-reason', 'Correct the synthetic statement tie'); await n.press('books-review-go');
    assert.equal(n.writes().length, 0); await n.press('books-record-go');
    assert.deepEqual(n.writes()[0].body, { closed: false, reason: 'Correct the synthetic statement tie' });
    assert.match(n.text(), /Reopened · Reason: Correct the synthetic statement tie/);
  } finally { await n.done(); }
});

test('rename, retire and undo go through their actual client methods and keep the ledger records', async () => {
  for (const kind of ['rename', 'retire', 'undo']) {
    const m = await mounted({ action: { kind, account: ACCOUNTS[0], line: { id: 11, code: '1000', name: 'Cash' } }, response: () => Response.json(kind === 'undo' ? { line_id: 11, updated: 1 } : { ...ACCOUNTS[0], name: 'Synthetic cash', retired_at: kind === 'retire' ? '2026-12-20' : null }) });
    try {
      if (kind === 'rename') { await m.change('books-name', 'Synthetic cash'); await m.press('books-review-go'); }
      assert.equal(m.writes().length, 0); await m.press('books-record-go');
      const expected = kind === 'rename' ? ['PATCH', '/api/fund-ledger/71/accounts/101'] : kind === 'retire' ? ['POST', '/api/fund-ledger/71/accounts/101/retire'] : ['POST', '/api/fund-ledger/71/lines/11/reconcile/undo'];
      assert.deepEqual([m.writes()[0].method, m.writes()[0].path], expected);
      if (kind === 'rename') assert.deepEqual(m.writes()[0].body, { name: 'Synthetic cash' });
      assert.ok(m.by('books-receipt'));
    } finally { await m.done(); }
  }
});

test('zero-rate Books terms are separate records, submitted without changing the Fees billing terms', async () => {
  const m = await mounted({ action: { kind: 'terms' }, response: () => Response.json({ id: 7, uid: 'synthetic-terms' }, { status: 201 }) });
  try {
    await m.change('books-effective_date', '2026-10-01'); await m.change('books-rate', '0'); await m.change('books-basis', '100000.00'); await m.change('books-source', 'Synthetic zero-rate agreement');
    await m.press('books-review-go'); await m.press('books-record-go');
    assert.deepEqual(m.writes()[0], { method: 'POST', path: '/api/fund-ledger/71/fee-terms', body: { effective_date: '2026-10-01', annual_bps: 0, basis_cents: 10000000, source: 'Synthetic zero-rate agreement' } });
    assert.equal(m.writes().length, 1);
  } finally { await m.done(); }
});

test('the eight-row starter chart waits for Accept and records each reviewed account exactly once', async () => {
  const m = await mounted({ accounts: [] });
  try {
    await m.press('books-view-chart');
    await waitForAct(() => m.by('books-starter-accept'), { describe: () => m.text() });
    assert.equal(m.writes().length, 0);
    await m.press('books-starter-accept');
    assert.equal(m.writes().length, 8);
    assert.ok(m.writes().every((w) => w.method === 'POST' && w.path === '/api/fund-ledger/71/accounts'));
    assert.equal(new Set(m.writes().map((w) => w.body.code)).size, 8);
    assert.equal(m.props(m.need('books-starter-accept')).disabled, true);
    assert.match(m.text(), /Added/);
  } finally { await m.done(); }
});

test('a concurrent period overlap keeps dates after the Worker refuses and reloads on request', async () => {
  const message = 'The fund or period changed, or this record already exists. Reload before recording it.';
  const m = await mounted({ action: { kind: 'period' }, response: () => Response.json({ error: 'fund_ledger_refused', message, detail: message }, { status: 409 }) });
  try {
    await m.change('books-label', 'Synthetic next quarter'); await m.change('books-start_date', '2027-01-01'); await m.change('books-end_date', '2027-03-31');
    await m.press('books-review-go'); await m.press('books-record-go');
    assert.equal(m.writes()[0].path, '/api/fund-ledger/71/periods');
    assert.match(m.text(), /Reload before recording it/);
    await m.click('Reload');
    assert.equal(m.reloads(), 1);
    assert.equal(m.props(m.need('books-start_date')).value, '2027-01-01');
    assert.equal(m.writes().length, 1);
  } finally { await m.done(); }
});

test('a partially refused starter chart retries only the refused reviewed row', async () => {
  let refused = false;
  const m = await mounted({ accounts: [], response: ({ body }) => {
    if (body.code === '2000' && !refused) { refused = true; return Response.json({ error: 'fund_ledger_refused', message: 'Synthetic temporary refusal.' }, { status: 409 }); }
    return Response.json({ id: Number(body.code), uid: `synthetic-account-${body.code}` }, { status: 201 });
  } });
  try {
    await m.press('books-view-chart');
    await waitForAct(() => m.by('books-starter-accept'), { describe: () => m.text() });
    await m.press('books-starter-accept');
    assert.equal(m.writes().length, 8);
    assert.match(m.text(), /Synthetic temporary refusal/);
    assert.equal(m.props(m.need('books-starter-accept')).disabled, false);
    await m.press('books-starter-accept');
    assert.equal(m.writes().length, 9);
    assert.equal(m.writes().at(-1).body.code, '2000');
    assert.equal(m.props(m.need('books-starter-accept')).disabled, true);
  } finally { await m.done(); }
});
