/**
 * D5836 part 5 (#5836; Raise v2 RA-42, RA-42 B case 3, RA-45 D): Beside Mercury and Stripe in Reconcile a line.
 *
 * The read is handed in, because a server render runs no effect. The rules: each source's own exact amount, never a
 * total and never a difference on the page; "Same period" only when the Worker says comparable; the founder only
 * (owner's Q3 A), on the latest revision's own total; a failed read is Unreadable, a refusal draws nothing.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/ledger_beside_5836.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import { BESIDE_NOTE, besideAsked, besideFailure, besideRowView } from '../src/pages/raise/useoffunds/ledgerBesideModel.js';
import LedgerBeside from '../src/pages/raise/useoffunds/LedgerBeside.jsx';
import LedgerReconcileSheet from '../src/pages/raise/useoffunds/LedgerReconcileSheet.jsx';

const read = (f) => readFileSync(resolve(process.cwd(), f), 'utf8');
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const noop = () => {};

const BS = {
  uid: 'bs-1', provider: 'quickbooks', report: 'balance_sheet', basis: 'accrual', currency: 'USD', revision: 1, revisions: 1,
  requested: { as_of: '2026-10-31' }, returned: { as_of: '2026-10-31' }, period_mismatch: false, imported_at: '2026-11-26 09:14:00',
  supersedes: null, superseded_by: null,
  figures: { cash_balance: { state: 'recorded', amount: '762430.18', label: 'Total Bank Accounts', source_key: 'cash' }, revenue: { state: 'not_supported' }, profit: { state: 'not_supported' } },
  lines: [
    { source_key: 'cash', label: 'Total Bank Accounts', section: 'Assets', kind: 'cash_total', state: 'value', amount: '762430.18' },
    { source_key: 'chk', label: 'Checking', section: 'Assets', kind: 'other', state: 'value', amount: '700000.00' },
  ],
};
const LEDGER = { label: 'Total Bank Accounts', amount: '762430.18', amount_minor: '76243018', currency: 'USD', basis: 'accrual', period: { as_of: '2026-10-31' } };
const row = (over) => ({ source: 'mercury', label: 'Mercury · balance', state: 'value', amount: '762180.18', amount_minor: '76218018', currency: 'USD',
  period: { as_of: '2026-11-01' }, comparable: false, difference: null, difference_minor: null, reason: 'Different period.', ...over });
const STRIPE_NA = { source: 'stripe', label: 'Stripe', state: 'not_applicable', amount: null, amount_minor: null, currency: null, period: null, comparable: false, reason: 'Stripe records no cash figure.' };
const READ = { kind: 'read', read: { figure: 'cash_balance', ledger: LEDGER, rows: [row(), STRIPE_NA] } };
const evidence = { access: 'founder', read: { selections: [], options: [] } };
const sheet = (over = {}) => html(h(LedgerReconcileSheet, { projectId: 52, statement: BS, line: BS.lines[0], onClose: noop, evidence, beside: READ, ...over }));

test('D5836 p5: a row is its own exact amount, a chip and its period — never a difference or a total', () => {
  const v = besideRowView(row(), LEDGER);
  assert.deepEqual(v, { label: 'Mercury · balance', value: '762,180.18', currency: 'USD', chip: { tone: 'warn', word: 'Different period' }, note: 'as of 1 Nov 2026 · the ledger line is as of 31 Oct 2026' });
  const same = besideRowView(row({ comparable: true, reason: null, period: { as_of: '2026-10-31' }, difference: '-250.00', difference_minor: '-25000' }), LEDGER);
  assert.deepEqual([same.chip, same.note], [{ tone: 'ok', word: 'Same period' }, `as of 31 Oct 2026 · ${BESIDE_NOTE}`]);
  assert.ok(!JSON.stringify(same).includes('250'), 'the page never shows a difference');
  const basis = besideRowView(row({ period: { start: '2026-10-01', end: '2026-10-31' }, reason: 'Different basis: the bank records cash, the ledger is not on a cash basis.' }), LEDGER);
  assert.deepEqual([basis.chip.word, basis.note], ['Different basis', '1 Oct – 31 Oct 2026 · Different basis: the bank records cash, the ledger is not on a cash basis.']);
  assert.equal(besideRowView(row({ reason: 'Different currency; not converted.' }), LEDGER).chip.word, 'Different currency');
  const na = besideRowView(STRIPE_NA, LEDGER);
  assert.deepEqual([na.value, na.currency, na.chip, na.note], [null, null, { tone: 'muted', word: 'Not applicable' }, 'Stripe records no cash figure.']);
  assert.equal(besideRowView({ source: 'stripe', label: 'Stripe · revenue', state: 'not_recorded', amount: null, reason: 'x' }).chip.word, 'Not recorded');
  assert.equal(besideRowView({ source: 'mercury', label: 'M', state: 'not_connected', amount: null }).chip.word, 'Not connected');
  assert.equal(besideRowView(row({ state: 'value', amount: 'garbled' }), LEDGER).value, null, 'an amount that is not exact text is never drawn');
  for (const f of ['LedgerBeside.jsx', 'ledgerBesideModel.js']) {
    assert.doesNotMatch(read(`frontend/src/pages/raise/useoffunds/${f}`), /parseFloat|Number\([^)]*amount|\.toFixed\(|toLocaleString|\.difference/, `${f} computes or shows a difference`);
  }
});

test('D5836 p5 Q3 A: drawn for the founder on the latest revision\'s own total only', () => {
  assert.equal(besideAsked({ founder: true, statement: BS, line: BS.lines[0] }), true);
  assert.equal(besideAsked({ founder: false, statement: BS, line: BS.lines[0] }), false, 'a team member sees no block');
  assert.equal(besideAsked({ founder: true, statement: BS, line: BS.lines[1] }), false, 'not a total');
  assert.equal(besideAsked({ founder: true, statement: { ...BS, superseded_by: 'bs-2' }, line: BS.lines[0] }), false, 'an older revision');
  assert.equal(besideAsked({ founder: true, statement: { ...BS, figures: { cash_balance: { ...BS.figures.cash_balance, state: 'absent' } } }, line: BS.lines[0] }), false);
  assert.equal(besideFailure({ status: 403 }), 'hidden');
  assert.equal(besideFailure({ status: 503 }), 'unreadable');
  assert.equal(besideFailure(new Error('Failed to fetch')), 'unreadable');
});

test('D5836 p5 RA-42 B case 3: the sheet sets Mercury beside the cash total, Stripe Not applicable', () => {
  const out = sheet();
  const t = text(out);
  assert.ok(t.includes('Beside Mercury and Stripe'));
  assert.ok(t.includes('Mercury · balance 762,180.18 USD Different period as of 1 Nov 2026 · the ledger line is as of 31 Oct 2026'));
  assert.ok(t.includes('Stripe Not applicable Stripe records no cash figure.'));
  assert.doesNotMatch(text(sheet({ evidence: { access: 'locked', read: null } })), /Beside Mercury/, 'a team member sees no block');
  assert.doesNotMatch(text(sheet({ line: BS.lines[1] })), /Beside Mercury/, 'a non-total line has no block');
});

test('D5836 p5 RA-45 D: the phone keeps only rows with a figure; Unreadable has Try again; a refusal draws nothing', () => {
  const phone = text(html(h(LedgerBeside, { projectId: 52, uid: 'bs-1', sourceKey: 'cash', phone: true, initial: READ })));
  assert.ok(phone.includes('Beside Mercury'));
  assert.ok(!phone.includes('Beside Mercury and Stripe'));
  assert.ok(!phone.includes('Not applicable'));
  const failed = html(h(LedgerBeside, { projectId: 52, uid: 'bs-1', sourceKey: 'cash', initial: { kind: 'unreadable' } }));
  assert.match(failed, /data-testid="ledger-beside-unreadable"/);
  assert.match(failed, />Try again</);
  assert.equal(html(h(LedgerBeside, { projectId: 52, uid: 'bs-1', sourceKey: 'cash', initial: { kind: 'hidden' } })), '');
  const empty = text(html(h(LedgerBeside, { projectId: 52, uid: 'bs-1', sourceKey: 'cash', phone: true, initial: { kind: 'read', read: { ledger: LEDGER, rows: [STRIPE_NA] } } })));
  assert.ok(empty.includes('Neither Mercury nor Stripe records a figure beside this line.'));
});
