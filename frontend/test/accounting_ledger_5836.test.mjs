/**
 * D5836 part 2 (#5836; Raise v2 Accounting Ledger, RA-41 to RA-45 D): "From your ledger" on Use of funds Home, its
 * Reconcile sheet and its Sync sheet.
 *
 * The reads are handed in (`LedgerPart`), because a server render runs no effect. Amounts are the Worker's exact
 * strings: nothing here may parse, sum, round or convert one, an absent or unreadable line never draws a number, and a
 * failed read is never "no statements".
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/accounting_ledger_5836.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  MAX_STATEMENTS, connectHref, correctedLabel, exactAmount, ledgerState, lineName, periodName, quickbooksOffered,
  readsLine, revisionOptions, sectionGroups, sentName, showingChoices, statementMeta, supportedRows, syncDefaults, syncRequest,
} from '../src/pages/raise/useoffunds/ledgerModel.js';
import { Incomplete, LedgerPart } from '../src/pages/raise/useoffunds/FromYourLedger.jsx';
import LedgerSyncSheet from '../src/pages/raise/useoffunds/LedgerSyncSheet.jsx';
import LedgerReconcileSheet from '../src/pages/raise/useoffunds/LedgerReconcileSheet.jsx';

const read = (f) => readFileSync(resolve(process.cwd(), f), 'utf8');
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const noop = () => {};

const BIG = '90071992547409931.07';
const fig = (amount, label, source_key) => ({ state: 'recorded', amount, label, source_key });
const PL = {
  uid: 'pl-2', provider: 'quickbooks', report: 'profit_and_loss', basis: 'accrual', currency: 'USD', revision: 2, revisions: 2,
  requested: { start: '2026-10-01', end: '2026-10-31' }, returned: { start: '2026-10-01', end: '2026-10-31' }, period_mismatch: false,
  imported_at: '2026-11-24 16:40:02', supersedes: 'pl-1', superseded_by: null,
  figures: { revenue: fig(BIG, 'Total Income', 'inc'), profit: fig('-112.40', 'Net Income', 'net'), cash_balance: { state: 'not_supported', reason: 'x' } },
  lines: [
    { source_key: 'sales', label: 'Sales', section: 'Income', kind: 'other', state: 'value', amount: '1200.00' },
    { source_key: 'inc', label: 'Total Income', section: 'Income', kind: 'revenue_total', state: 'value', amount: BIG },
    { source_key: 'fx', label: 'Exchange gain or loss', section: 'Other', kind: 'other', state: 'value', amount: '-112.40' },
    { source_key: 'misc', label: 'Misc', section: 'Other', kind: 'other', state: 'zero', amount: '0.00' },
    { source_key: 'gone', label: 'Grants', section: 'Other', kind: 'other', state: 'absent', amount: null, reason: 'Not in the report' },
    { source_key: 'bad', label: 'Garbled', section: 'Other', kind: 'other', state: 'unreadable', amount: null },
    { source_key: 'net', label: 'Net Income', section: 'Other', kind: 'net_income', state: 'value', amount: '-112.40' },
  ],
};
const BS = {
  uid: 'bs-1', provider: 'quickbooks', report: 'balance_sheet', basis: 'accrual', currency: 'USD', revision: 1, revisions: 1,
  requested: { as_of: '2026-10-31' }, returned: { as_of: '2026-10-31' }, period_mismatch: false, imported_at: '2026-11-24 16:40:05',
  supersedes: null, superseded_by: null,
  figures: { cash_balance: fig('5000.00', 'Total Bank Accounts', 'cash'), revenue: { state: 'not_supported' }, profit: { state: 'not_supported' } },
  lines: [{ source_key: 'cash', label: 'Total Bank Accounts', section: 'Assets', kind: 'cash_total', state: 'value', amount: '5000.00' }],
};
const OWN = { connection: { id: 7, status: 'active', realm_bound: true, project_id: 52, environment: 'sandbox', last_complete_sync_at: '2026-11-24 16:40:09' } };
const OFFERED = { items: [{ key: 'quickbooks', configured: true }] };
const part = (reads, opts = {}) => html(h(LedgerPart, { projectId: 52, reads, reload: noop, phone: false, ...opts }));

test('D5836 p2: amounts stay exact text — grouped by string, U+2212 minus, past 2^53 keeps every digit', () => {
  assert.equal(exactAmount(BIG), '90,071,992,547,409,931.07');
  assert.equal(exactAmount('-1234567.50'), '−1,234,567.50');
  assert.equal(exactAmount('0.00'), '0.00');
  assert.equal(exactAmount('12e3'), null);
  assert.equal(exactAmount(1200), null, 'a number is not the Worker\'s exact string');
  assert.equal(lineName(PL.lines[2]), 'Exchange gain or loss, minus 112.40, Negative');
  assert.equal(lineName(PL.lines[3]), 'Misc, 0.00, Zero');
  assert.equal(lineName(PL.lines[4]), 'Grants, Not recorded');
  assert.equal(lineName(PL.lines[5]), 'Garbled, Unreadable');
  assert.equal(lineName(PL.lines[0]), 'Sales, 1,200.00');
});

test('D5836 p2: statement words — period, basis, revision, Corrected only after revision 1, totals bold', () => {
  assert.equal(statementMeta(PL), '1 Oct – 31 Oct 2026 · Accrual · USD · Revision 2 of 2');
  assert.equal(statementMeta(PL, { short: true }), '1–31 Oct 2026 · Accrual · USD · Rev. 2 of 2');
  assert.equal(statementMeta({ ...BS, basis: 'unknown' }), 'as of 31 Oct 2026 · Basis not stated · USD · Revision 1 of 1');
  assert.equal(correctedLabel(PL), 'Corrected 24 Nov');
  assert.equal(correctedLabel(BS), null);
  assert.equal(periodName({ start: '2026-10-01', end: '2026-10-31' }), 'October 2026');
  assert.equal(periodName({ start: '2026-10-01', end: '2026-10-30' }), '1–30 Oct 2026');
  const groups = sectionGroups(PL);
  assert.deepEqual(groups.map((g) => g.section), ['Income', 'Other']);
  assert.deepEqual(groups[0].lines.map((l) => l.total), [false, true]);
  assert.deepEqual(supportedRows(PL).map((r) => r.key), ['revenue', 'profit'], 'a figure the report cannot support is not listed');
  assert.equal(supportedRows(BS)[0].word, 'Cash');
});

test('D5836 p2: Showing pairs each P&L with the balance sheet on its last day, else the newest before it', () => {
  const sep = { ...PL, uid: 'pl-sep', requested: { start: '2026-09-01', end: '2026-09-30' }, returned: { start: '2026-09-01', end: '2026-09-30' } };
  const bsAug = { ...BS, uid: 'bs-aug', requested: { as_of: '2026-08-31' }, returned: { as_of: '2026-08-31' } };
  const c = showingChoices([sep, BS, PL, bsAug]);
  assert.deepEqual(c.map((x) => [x.label, x.pl.uid, x.bs.uid]), [['October 2026', 'pl-2', 'bs-1'], ['September 2026', 'pl-sep', 'bs-aug']]);
  assert.deepEqual(showingChoices([BS]).map((x) => [x.pl, x.bs.uid]), [[null, 'bs-1']]);
});

test('D5836 p2: which part — Refused on 404, Unavailable on a failed read, Sync now only on the own bound connection', () => {
  assert.equal(ledgerState({ statements: undefined }).part, 'loading');
  assert.equal(ledgerState({ statements: { error: { status: 404 } } }).part, 'refused');
  assert.equal(ledgerState({ statements: { error: { status: 503 } } }).part, 'unavailable');
  assert.equal(ledgerState({ statements: { error: { status: null } } }).part, 'unavailable');
  const items = { items: [PL] };
  assert.equal(ledgerState({ statements: items, connection: OWN, projectId: 52 }).sync, 'own');
  assert.equal(ledgerState({ statements: items, connection: OWN, projectId: '52' }).sync, 'own');
  assert.equal(ledgerState({ statements: items, connection: OWN, projectId: 53 }).sync, 'elsewhere');
  assert.equal(ledgerState({ statements: items, connection: { connection: { ...OWN.connection, realm_bound: false } }, projectId: 52 }).sync, 'elsewhere');
  assert.equal(ledgerState({ statements: items, connection: { connection: { ...OWN.connection, status: 'revoked' } }, projectId: 52 }).sync, 'none');
  assert.equal(ledgerState({ statements: items, connection: { connection: null }, projectId: 52 }).sync, 'none');
  assert.equal(ledgerState({ statements: items, connection: { error: { status: 500 } }, projectId: 52 }).sync, 'unknown');
  const none = { items: [] };
  assert.equal(ledgerState({ statements: none, connection: OWN, projectId: 52 }).part, 'nothing_yet');
  assert.equal(ledgerState({ statements: none, connection: OWN, projectId: 9 }).part, 'elsewhere');
  assert.equal(ledgerState({ statements: none, connection: { connection: null }, offered: false, projectId: 52 }).part, 'not_offered');
  assert.equal(ledgerState({ statements: none, connection: { connection: null }, offered: true, projectId: 52 }).part, 'connect');
  assert.equal(quickbooksOffered({ items: [{ key: 'quickbooks', configured: false }] }), false);
  assert.equal(quickbooksOffered({ items: [{ key: 'mercury' }] }), false, 'absent from the catalogue (an investor) is not offered');
  assert.equal(quickbooksOffered(OFFERED), true);
  assert.equal(quickbooksOffered({ error: { status: 500 } }), undefined, 'a failed catalogue read decides nothing');
  assert.equal(connectHref(52), '/account/connectors/quickbooks?project_id=52&from=raise');
});

test('D5836 p2 Q2 A: Sync now defaults to the last full month, accrual; the request is built or refused with a reason', () => {
  assert.deepEqual(syncDefaults('2026-12-04'), { basis: 'accrual', statements: [
    { report: 'profit_and_loss', start: '2026-11-01', end: '2026-11-30' },
    { report: 'balance_sheet', as_of: '2026-10-31' },
    { report: 'balance_sheet', as_of: '2026-11-30' },
  ] });
  assert.deepEqual(syncDefaults('2026-01-15').statements.map((s) => s.as_of ?? s.start), ['2025-12-01', '2025-11-30', '2025-12-31']);
  assert.deepEqual(syncDefaults('2024-03-02').statements[2], { report: 'balance_sheet', as_of: '2024-02-29' });
  const d = syncDefaults('2026-12-04');
  assert.deepEqual(syncRequest('52', d.statements, 'accrual').body, { project_id: 52, basis: 'accrual', statements: [
    { report: 'profit_and_loss', period: { start: '2026-11-01', end: '2026-11-30' } },
    { report: 'balance_sheet', period: { as_of: '2026-10-31' } },
    { report: 'balance_sheet', period: { as_of: '2026-11-30' } },
  ] });
  assert.equal(syncRequest(52, [], 'accrual').reason, 'Choose at least one statement.');
  assert.equal(syncRequest(52, Array(MAX_STATEMENTS + 1).fill(d.statements[1]), 'cash').reason, 'Choose up to six statements.');
  assert.ok(syncRequest(52, Array(MAX_STATEMENTS).fill(d.statements[1]), 'cash').body, 'six is allowed');
  assert.equal(syncRequest(52, [{ report: 'balance_sheet', as_of: '' }], 'cash').reason, 'Give each balance sheet a date.');
  assert.equal(syncRequest(52, [{ report: 'profit_and_loss', start: '2026-11-30', end: '2026-11-01' }], 'cash').reason, 'A profit and loss must start before it ends.');
  assert.equal(syncRequest(52, d.statements, 'both').reason, 'Choose cash or accrual.');
  assert.equal(readsLine(1), 'Reads 1 statement from QuickBooks. Nothing in QuickBooks changes.');
  assert.equal(readsLine(3), 'Reads 3 statements from QuickBooks. Nothing in QuickBooks changes.');
  assert.equal(sentName({ report: 'balance_sheet', period: { as_of: '2026-10-31' } }), 'Balance sheet as of 31 Oct 2026');
});

test('D5836 p2 RA-41: the statements part draws exact amounts, states, Corrected, supported figures and Sync now', () => {
  const out = part({ statements: { items: [PL, BS] }, connection: OWN, available: OFFERED });
  const t = text(out);
  assert.match(out, /data-state="statements"/);
  assert.ok(t.includes('90,071,992,547,409,931.07'), 'past 2^53, every digit');
  assert.ok(!t.includes('90,071,992,547,409,930'), 'never rounded through a number');
  assert.ok(t.includes('−112.40'));
  assert.ok(t.includes('Corrected 24 Nov'));
  assert.ok(t.includes('Showing: October 2026'));
  assert.ok(t.includes('Last complete sync 24 Nov 2026, 16:40 · your connection'));
  assert.ok(t.includes('Sandbox'));
  assert.match(out, /data-testid="ledger-sync"/);
  assert.match(out, /aria-label="Grants, Not recorded"/);
  assert.match(out, /aria-label="Garbled, Unreadable"/);
  assert.equal((out.match(/data-testid="ledger-amount"/g) || []).length, 5 + 2 + 1 + 1, 'absent and unreadable lines draw no amount');
  assert.match(out, /data-testid="ledger-figure-revenue"/);
  assert.equal((out.match(/data-testid="ledger-figure-cash_balance"/g) || []).length, 1, 'only the balance sheet supports Cash');
  assert.ok(t.includes('Never summed, rounded or converted'));
});

test('D5836 p2: Sync now is offered only on the viewer\'s own connection bound to this venture', () => {
  const items = { items: [PL, BS] };
  const elsewhere = part({ statements: items, connection: { connection: { ...OWN.connection, project_id: 9 } }, available: OFFERED });
  assert.doesNotMatch(elsewhere, /data-testid="ledger-sync"/);
  assert.match(elsewhere, /data-testid="ledger-elsewhere-line"/);
  const none = part({ statements: items, connection: { connection: null }, available: OFFERED });
  assert.doesNotMatch(none, /data-testid="ledger-sync"/);
  assert.ok(text(none).includes('To sync, connect your own QuickBooks to this venture.'));
  const failed = part({ statements: items, connection: { error: { status: 500 } }, available: OFFERED });
  assert.doesNotMatch(failed, /data-testid="ledger-sync"/);
  assert.match(failed, /data-testid="ledger-connection-unavailable"/);
  const phone = part({ statements: items, connection: OWN, available: OFFERED }, { phone: true });
  assert.doesNotMatch(phone, /data-testid="ledger-sync"/, 'the phone has its own full-width button');
  assert.match(phone, /data-testid="ledger-sync-phone"/);
});

test('D5836 p2 RA-43/44: Refused shows no figure or count; a failed read is Unavailable with Try again, never "no statements"', () => {
  const refused = part({ statements: { error: { status: 404, code: 'project_not_found' } }, connection: OWN, available: OFFERED });
  assert.match(refused, /data-state="refused"/);
  assert.doesNotMatch(refused, /ledger-amount|ledger-statement|QuickBooks Online ·|Sync now/);
  const unavailable = part({ statements: { error: { status: 503 } }, connection: OWN, available: OFFERED });
  assert.match(unavailable, /role="alert"/);
  assert.match(unavailable, /data-testid="ledger-retry"/);
  assert.ok(text(unavailable).includes('This is not “no statements”.'));
  assert.doesNotMatch(unavailable, /No statements yet/);
  const loading = part({ statements: undefined, connection: undefined, available: undefined });
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, /No statements yet|Not connected/);
  assert.match(part({ statements: { items: [] }, connection: { connection: null }, available: { items: [{ key: 'quickbooks', configured: false }] } }), /Not offered yet/);
  const connect = part({ statements: { items: [] }, connection: { connection: null }, available: OFFERED });
  assert.match(connect, /href="\/account\/connectors\/quickbooks\?project_id=52&amp;from=raise"/);
  assert.match(part({ statements: { items: [] }, connection: OWN, available: OFFERED }), /data-testid="ledger-sync-first"/);
});

test('D5836 p2 RA-45 C: on a phone only four lines show, with All N lines', () => {
  const out = part({ statements: { items: [PL] }, connection: OWN, available: OFFERED }, { phone: true });
  assert.equal((out.match(/data-testid="ledger-line-/g) || []).length, 4);
  assert.ok(text(out).includes('All 7 lines ›'));
  const desk = part({ statements: { items: [PL] }, connection: OWN, available: OFFERED });
  assert.equal((desk.match(/data-testid="ledger-line-/g) || []).length, 7);
  assert.doesNotMatch(desk, /All 7 lines/);
});

test('D5836 p2 RA-45 B: the Sync sheet opens on the Q2 A default and says what it reads', () => {
  const out = html(h(LedgerSyncSheet, { projectId: 52, connection: OWN.connection, onClose: noop, onSynced: noop, today: '2026-12-04' }));
  const t = text(out);
  assert.ok(t.includes('Sync statements'));
  assert.ok(t.includes('up to six · 3 of 6'));
  assert.ok(t.includes('Reads 3 statements from QuickBooks. Nothing in QuickBooks changes.'));
  assert.match(out, /value="2026-11-01"/);
  assert.match(out, /value="2026-10-31"/);
  assert.match(out, /value="2026-11-30"/);
  assert.match(out, /data-testid="ledger-sync-basis-accrual"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="ledger-sync-basis-accrual"/);
  assert.match(out, /aria-label="Remove Profit and loss"/);
  assert.doesNotMatch(out, /data-testid="ledger-sync-send"[^>]*disabled/);
  const empty = html(h(LedgerSyncSheet, { projectId: 52, connection: OWN.connection, onClose: noop, onSynced: noop, today: 'not a date' }));
  assert.match(empty, /disabled=""[^>]*data-testid="ledger-sync-send"|data-testid="ledger-sync-send"[^>]*disabled=""/, 'nothing to send: Sync is disabled');
  assert.ok(text(empty).includes('Choose at least one statement.'));
});

test('D5836 p2 RA-42: Reconcile shows the exact amount, the facts and changes nothing', () => {
  const out = html(h(LedgerReconcileSheet, { projectId: 52, statement: BS, line: BS.lines[0], onClose: noop }));
  const t = text(out);
  assert.ok(t.includes('5,000.00'));
  assert.ok(t.includes('Reconcile a line · Balance sheet'));
  assert.ok(t.includes('Nothing here changes QuickBooks or the plan.'));
  for (const fact of ['Period asked', 'Period returned', 'Basis', 'Currency', 'Source key']) assert.ok(t.includes(fact), fact);
  assert.ok(t.includes('Revision 1 of 1 · latest'));
  const opts = revisionOptions([PL, { ...PL, uid: 'pl-1', revision: 1, superseded_by: 'pl-2', imported_at: '2026-11-20 10:00:00' }], 'net');
  assert.deepEqual(opts.map((o) => [o.revision, o.latest, o.day]), [[2, true, '24 Nov'], [1, false, '20 Nov']]);
});

test('D5836 p2: Use of funds mounts the part; the ledger code does no arithmetic on an amount', () => {
  const raise = read('frontend/src/pages/cycles/defs/raise.jsx');
  assert.match(raise, /m\.slug === 'use-of-funds' && <FromYourLedger projectId=\{ctx\.projectId\} \/>/);
  for (const f of ['ledgerModel.js', 'FromYourLedger.jsx', 'LedgerAmount.jsx', 'LedgerReconcileSheet.jsx', 'LedgerSyncSheet.jsx']) {
    const src = read(`frontend/src/pages/raise/useoffunds/${f}`);
    assert.doesNotMatch(src, /parseFloat|Number\([^)]*amount|\.toFixed\(|toLocaleString/, `${f} parses or rounds an amount`);
  }
});

test('D5836 p2 RA-44: an incomplete sync names what was kept and what was not read, in the Worker\'s sentence', () => {
  const sent = syncRequest(52, syncDefaults('2026-12-04').statements, 'accrual').body.statements;
  const out = text(html(h(Incomplete, { onRetry: noop, result: { state: 'incomplete', sent, written: [{ uid: 'a' }],
    failed: { report: 'balance_sheet', code: 'quickbooks_rate_limited', message: 'QuickBooks asked us to wait. Try again shortly.' } } })));
  assert.ok(out.includes('QuickBooks asked us to wait. Try again shortly.'));
  assert.ok(out.includes('Kept: Profit and loss 1–30 Nov 2026.'));
  assert.ok(out.includes('Not read: Balance sheet as of 31 Oct 2026, Balance sheet as of 30 Nov 2026.'));
  const raw = text(html(h(Incomplete, { onRetry: noop, result: { sent, written: [], failed: { message: 'TypeError: x is undefined at sync.ts:12:3' } } })));
  assert.ok(raw.includes('The QuickBooks request could not be completed.'));
  assert.ok(!raw.includes('TypeError'));
  assert.ok(!raw.includes('Kept:'));
});
