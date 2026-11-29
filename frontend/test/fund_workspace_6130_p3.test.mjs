// D6130 part 3 (#6130): the Axal VC Fund workspace's documents shelf (VF-08,
// VF-17A/B), dated history (VF-12, VF-17E) and capital call sheet (VF-07).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  SHELF_FILTERS, NOT_ISSUED, NOT_TRACKED, shelfRows, filterShelf, showLabel, historyRows, callSheetView, noticeForLine,
} from '../src/lib/fundShelfModel.js';
import { commitmentsByFund } from '../src/lib/lpCommitmentModel.js';
import FundDocumentsShelf from '../src/pages/investor/fund/FundDocumentsShelf.jsx';
import FundHistorySection from '../src/pages/investor/fund/FundHistorySection.jsx';
import FundCallSheet from '../src/pages/investor/fund/FundCallSheet.jsx';
import FundParticipationSection from '../src/pages/investor/fund/FundParticipationSection.jsx';
import FundWorkspaceNavigation from '../src/pages/investor/fund/FundWorkspaceNavigation.jsx';

const TODAY = '2026-11-14';
const PORTAL = {
  lp_holdings: [{ id: 7, fund_id: 3, fund_name: 'Axal VC Spin-Out Fund I', commitment_amount: 150000, lpa_signed: 1, lpa_signed_at: '2026-09-03 10:00:00', commitment_date: '2026-09-03' }],
  performance: [{ lp_id: 7, fund_id: 3, fund_name: 'Axal VC Spin-Out Fund I', commitment: 150000, tvpi: null, dpi: null, lpa_signed: true, lpa_signed_at: '2026-09-03 10:00:00' }],
  capital_calls_recorded: true,
  capital_calls: [
    { id: 11, fund_id: 3, limited_partner_id: 7, call_number: 1, owed_cents: 3_000_000, received_cents: 3_000_000, status: 'paid', paid_date: '2026-09-28', due_date: '2026-09-30', created_at: '2026-09-15 09:00:00', pay_instructions: null },
    { id: 12, fund_id: 3, limited_partner_id: 7, call_number: 2, owed_cents: 2_250_000, received_cents: 0, status: 'pending', due_date: '2026-12-01', created_at: '2026-11-10 09:00:00',
      pay_instructions: { available: true, bank_name: 'Bank', beneficiary_name: 'Fund I', account_masked: '•••• 4821', reference: 'AXF1-C2-0417' } },
  ],
  distributions: [],
  capital_statements_recorded: true,
  capital_statements: [{ uid: 's1', fund_id: 3, period_label: 'Q3 2026', issued_at: '2026-10-20 12:00:00', revision: 1 }],
  fee_statements_recorded: true,
  fee_statements: [{ uid: 'f1', fund_id: 3, period_label: 'Q3 2026', issued_at: '2026-10-20 12:00:00' }],
  report_periods: [{ id: 4, fund_id: 3, period: 'Q3 2026', issued_at: '2026-10-20 12:00:00' }],
  funds: {},
};
const NOTICES = { status: 'ready', list: [
  { uid: 'n2', type: 'capital_call_notice', call_number: '2', fund_id: 3, limited_partner_id: 7, notice_date: '2026-11-10', amount_cents: 2_250_000, reference: 'AXF1-C2-0417' },
  { uid: 'n0', type: 'capital_call_notice', call_number: '2', fund_id: 3, limited_partner_id: 7, notice_date: '2026-11-09', superseded: true },
  { uid: 'n1', type: 'capital_call_notice', call_number: '1', fund_id: 3, limited_partner_id: 7, notice_date: '2026-09-15', amount_cents: 3_000_000 },
] };
const BOOKLET = { status: 'ready', view: { status: 'submitted', submitted_at: '2026-09-02 08:00:00', signing: { state: 'accepted', signed_at: '2026-09-02T09:00:00Z', accepted_at: '2026-09-04T09:00:00Z' } } };
const APPLICATION = { status: 'approved', created_at: '2026-08-18 10:00:00', reviewed_at: '2026-08-25 10:00:00' };

const html = (el) => renderToStaticMarkup(createElement(MemoryRouter, null, el));
const lines = (portal = PORTAL) => commitmentsByFund(portal, TODAY)[0].calls;

test('the shelf lists every issued document newest first, the booklet in date order, and counts each filter', () => {
  const s = shelfRows({ portal: PORTAL, notices: NOTICES, booklet: BOOKLET });
  assert.deepEqual(s.items.map((i) => i.key), ['notice-n2', 'statement-s1', 'fee-f1', 'report-4', 'notice-n1', 'booklet']);
  assert.deepEqual(s.counts, { all: 6, Notice: 2, Booklet: 1, Statement: 2, Report: 1, Agreement: null, Tax: null });
  assert.equal(s.items.find((i) => i.key === 'notice-n2').uid, 'n2');
  assert.equal(s.items.find((i) => i.key === 'booklet').date, 'submitted 2 Sep 2026');
  assert.deepEqual(s.unreadable, []);
  assert.equal(s.loading, false);
  assert.deepEqual(SHELF_FILTERS.map((f) => f.label), ['All', 'Notices', 'Booklet', 'Statements', 'Reports', 'Agreements', 'Tax and audit']);
});

test('the LPA, the K-1 and the audited statements are rows that are not issued, never an empty list', () => {
  const s = shelfRows({ portal: PORTAL, notices: NOTICES, booklet: BOOKLET });
  assert.deepEqual(s.notIssued.map((r) => r.title), ['Limited partnership agreement', 'Schedule K-1', 'Audited statements']);
  assert.match(s.notIssued[0].note, /^signed 3 Sep 2026 is recorded; the document itself is not$/);
  const agreements = filterShelf(s, 'Agreement');
  assert.deepEqual(agreements.items, []);
  assert.deepEqual(agreements.notIssued.map((r) => r.key), ['lpa']);
  assert.deepEqual(filterShelf(s, 'Tax').notIssued.map((r) => r.key), ['k1', 'audit']);
  assert.deepEqual(filterShelf(s, 'Notice').items.map((i) => i.key), ['notice-n2', 'notice-n1']);
  assert.deepEqual(filterShelf(s, 'Notice').notIssued, []);
  assert.equal(showLabel(s, 'all'), 'Show 6 documents');
  assert.equal(showLabel(s, 'Booklet'), 'Show 1 document');
  const unsigned = shelfRows({ portal: { ...PORTAL, performance: [{ ...PORTAL.performance[0], lpa_signed: false }] }, notices: NOTICES, booklet: BOOKLET });
  assert.equal(unsigned.notIssued[0].note, 'the document is not kept on the platform');
});

test('a source the shelf could not read is named, and a booklet with none on the platform adds no row', () => {
  const s = shelfRows({ portal: { ...PORTAL, capital_statements_recorded: false, capital_statements: [] }, notices: { status: 'unreadable' }, booklet: { status: 'unreadable' } });
  assert.deepEqual(s.unreadable, ['Notices', 'Capital statements', 'Subscription booklet']);
  assert.ok(!s.items.some((i) => i.kind === 'Notice' || i.kind === 'Booklet'));
  const none = shelfRows({ portal: PORTAL, notices: NOTICES, booklet: { status: 'none' } });
  assert.ok(!none.items.some((i) => i.kind === 'Booklet'));
  assert.deepEqual(none.unreadable, []);
  const late = shelfRows({ portal: PORTAL, notices: NOTICES, booklet: { status: 'ready', view: { ...BOOKLET.view, submitted_at: '2026-10-25 08:00:00' } } });
  assert.deepEqual(late.items.map((i) => i.key).slice(0, 3), ['notice-n2', 'booklet', 'statement-s1']);
  assert.equal(shelfRows({ portal: PORTAL, notices: { status: 'loading' }, booklet: BOOKLET }).loading, true);
  assert.equal(shelfRows({ portal: PORTAL, notices: NOTICES, booklet: { status: 'loading' } }).loading, true);
});

test('the history is built only from dated records, newest first and grouped by month', () => {
  const h = historyRows({ portal: PORTAL, notices: NOTICES, booklet: BOOKLET, application: APPLICATION });
  assert.deepEqual(h.rows.map((r) => `${r.date} ${r.text}`), [
    '10 Nov 2026 Capital call #2 issued · $22,500.00',
    '10 Nov 2026 Capital call notice #2 issued',
    '20 Oct 2026 Capital statement · Q3 2026 issued',
    '20 Oct 2026 Management fee statement · Q3 2026 issued',
    '20 Oct 2026 Quarterly report · Q3 2026 issued',
    '28 Sep 2026 Capital call #1 recorded paid',
    '15 Sep 2026 Capital call #1 issued · $30,000.00',
    '15 Sep 2026 Capital call notice #1 issued',
    '4 Sep 2026 Booklet accepted by the GP',
    '3 Sep 2026 LPA signed',
    '2 Sep 2026 Booklet submitted',
    '2 Sep 2026 Booklet signed by you',
    '25 Aug 2026 Application reviewed · approved',
    '18 Aug 2026 Application sent',
  ]);
  assert.deepEqual(h.groups.map((g) => [g.month, g.rows.length]), [['Nov 2026', 2], ['Oct 2026', 3], ['Sep 2026', 7], ['Aug 2026', 2]]);
  assert.equal(h.rows[0].href, '#my-commitment');
  assert.equal(h.rows[1].href, '#my-notices');
  assert.equal(h.rows[4].href, '#reports');
  assert.equal(h.rows.at(-1).href, '#apply');
  assert.deepEqual(h.unreadable, []);
});

test('the history leaves out an undated event and names a source it could not read', () => {
  const portal = { ...PORTAL, capital_calls_recorded: false, capital_calls: [], performance: [{ ...PORTAL.performance[0], lpa_signed_at: null }] };
  const h = historyRows({ portal, notices: { status: 'unreadable' }, booklet: { status: 'unreadable' }, application: { status: 'pending', created_at: null } });
  assert.deepEqual(h.unreadable, ['Capital calls', 'Notices', 'Subscription booklet']);
  assert.ok(!h.rows.some((r) => /LPA signed|Application|Capital call #/.test(r.text)));
  assert.equal(historyRows({ portal: PORTAL, application: { status: 'pending', created_at: '2026-08-18', reviewed_at: '2026-08-20' } }).rows.filter((r) => /Application reviewed/.test(r.text)).length, 0);
  const odd = historyRows({ portal: { ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[1], paid_date: '2026-11-11' }], performance: [{ ...PORTAL.performance[0], lpa_signed: false }] } });
  assert.ok(!odd.rows.some((r) => /recorded paid|LPA signed/.test(r.text)), 'only a paid line has a paid row, and only a signed LPA a signed row');
});

test('the call sheet states each line as the canvas does', () => {
  const [due, paid] = lines();
  const d = callSheetView(due, TODAY);
  assert.deepEqual([d.title, d.owed, d.received, d.stillOwed, d.issued, d.due, d.word, d.tone, d.wire, d.reference, d.paidOn],
    ['Capital call #2', '$22,500.00', '$0.00', null, '10 Nov 2026', '1 Dec 2026', 'Due · in 17 days', 'warn', true, 'AXF1-C2-0417', null]);
  const p = callSheetView(paid, TODAY);
  assert.deepEqual([p.word, p.tone, p.wire, p.paidOn, p.received, p.reference], ['Paid · 28 Sep 2026', 'ok', false, '28 Sep 2026', '$30,000.00', null]);

  const part = lines({ ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[1], received_cents: 1_000_000, due_date: '2026-11-10' }] })[0];
  const pv = callSheetView(part, TODAY);
  assert.deepEqual([pv.word, pv.tone, pv.received, pv.stillOwed], ['Overdue · 4 days', 'bad', '$10,000.00', '$12,500.00']);

  const undated = lines({ ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[1], due_date: null }] })[0];
  assert.equal(callSheetView(undated, TODAY).word, 'No due date recorded');
  const today = lines({ ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[1], due_date: TODAY }] })[0];
  assert.equal(callSheetView(today, TODAY).word, 'Due · today');
  const refused = lines({ ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[1], pay_instructions: { available: false, code: 'pay_instructions_unavailable', message: 'Not configured.' } }] })[0];
  assert.deepEqual([callSheetView(refused, TODAY).wire, callSheetView(refused, TODAY).reference], [true, null]);
  const settledBeforeReceipts = lines({ ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[0], received_cents: 0 }] })[0];
  assert.equal(callSheetView(settledBeforeReceipts, TODAY).received, '$30,000.00', 'a line recorded paid before receipts existed is still settled');
  const elsewhere = lines({ ...PORTAL, capital_calls: [{ ...PORTAL.capital_calls[1], pay_instructions: null }] })[0];
  assert.equal(callSheetView(elsewhere, TODAY).wire, false);
});

test('a call line finds its own issued notice, never a superseded one or another fund\'s', () => {
  const [due, paid] = lines();
  assert.equal(noticeForLine(NOTICES, due).uid, 'n2');
  assert.equal(noticeForLine(NOTICES, paid).uid, 'n1');
  assert.equal(noticeForLine({ status: 'ready', list: [{ ...NOTICES.list[0], fund_id: 9 }] }, due), null);
  assert.equal(noticeForLine({ status: 'ready', list: [NOTICES.list[1]] }, due), null);
  assert.equal(noticeForLine({ status: 'unreadable' }, due), null);
});

test('the shelf draws native radios with counts, a notice PDF, the ◇ rows and the phone filter button', () => {
  const m = html(createElement(FundDocumentsShelf, { portal: PORTAL, notices: NOTICES, booklet: BOOKLET }));
  assert.match(m, /role="radiogroup" aria-label="Filter documents"/);
  assert.match(m, /<input type="radio"[^>]*name="shelf-filter" checked="" value="all"/);
  assert.match(m, /Notices<span[^>]*>2<\/span>/);
  assert.match(m, /data-testid="shelf-pdf-n2">PDF</);
  assert.match(m, /data-testid="shelf-row-booklet"[\s\S]*?href="#subscription-booklet"/);
  assert.match(m, /data-testid="shelf-row-report-4"[\s\S]*?href="#reports"/);
  assert.equal((m.match(new RegExp(NOT_ISSUED, 'g')) || []).length, 3);
  assert.match(m, /data-testid="shelf-filter-open">Filter · All ▾</);
  assert.match(m, /reference AXF1-C2-0417/);
  const narrowed = html(createElement(FundDocumentsShelf, { portal: PORTAL, notices: NOTICES, booklet: BOOKLET, initialFilter: 'Agreement' }));
  assert.match(narrowed, /data-testid="shelf-not-issued-lpa"/);
  assert.doesNotMatch(narrowed, /data-testid="shelf-row-|shelf-not-issued-k1|shelf-empty/);
  const failed = html(createElement(FundDocumentsShelf, { portal: PORTAL, notices: { status: 'unreadable' }, booklet: BOOKLET }));
  assert.match(failed, /data-testid="shelf-unreadable-notices"/);
  assert.match(failed, /This is not a claim that nothing was issued/);
});

test('the history section lists dated rows with links and names what is not tracked', () => {
  const m = html(createElement(FundHistorySection, { portal: PORTAL, notices: NOTICES, booklet: BOOKLET, application: APPLICATION }));
  assert.match(m, /<section id="history"/);
  assert.equal((m.match(/data-testid="history-row"/g) || []).length, 14);
  assert.match(m, /Nov 2026<\/div>/);
  assert.match(m, /href="#my-commitment" [^>]*aria-label="Call: Capital call #2 issued · \$22,500.00"/);
  assert.ok(m.includes(NOT_TRACKED));
  const empty = html(createElement(FundHistorySection, { portal: { ...PORTAL, capital_calls: [], capital_statements: [], fee_statements: [], report_periods: [], performance: [] }, notices: { status: 'ready', list: [] }, booklet: { status: 'none' } }));
  assert.match(empty, /data-testid="history-empty">Nothing dated is recorded on your position yet/);
});

test('the call sheet: wire details behind the phone check for a due line, none for a paid one, and the notice PDF', () => {
  const [due, paid] = lines();
  const d = html(createElement(FundCallSheet, { line: due, fundName: 'Axal VC Spin-Out Fund I', notices: NOTICES, today: TODAY, onClose() {} }));
  assert.match(d, /role="dialog"/);
  assert.match(d, /Capital call #2/);
  assert.match(d, /data-testid="call-sheet-state"[^>]*>.*Due · in 17 days/);
  assert.match(d, /data-testid="call-sheet-wire"[\s\S]*data-testid="wire-details-12"/);
  assert.match(d, /data-testid="call-sheet-copy-reference">Copy reference</);
  assert.match(d, /data-testid="call-sheet-notice-pdf">Capital call notice #2 \(PDF\)</);
  assert.equal((d.match(/Not on your read/g) || []).length, 2);
  const p = html(createElement(FundCallSheet, { line: paid, notices: { status: 'unreadable' }, today: TODAY, onClose() {} }));
  assert.match(p, /data-testid="call-sheet-paid-on"/);
  assert.match(p, /data-testid="call-sheet-nothing-to-wire"/);
  assert.doesNotMatch(p, /wire-details-|call-sheet-copy-reference/);
  assert.match(p, /data-testid="call-sheet-no-notice">Your notices could not be read/);
});

test('the participation section puts the shelf in Documents, adds History and a Details button on each call line', () => {
  const props = {
    showApply: false, applicationLoaded: true, application: APPLICATION, setApplication() {}, derived: { holdings: 1, applicationStatus: 'approved' },
    proofOn: false, portal: PORTAL, err: '', load() {}, proofTargets: { status: 'idle' }, reads: { notices: NOTICES, booklet: BOOKLET }, today: TODAY,
  };
  const m = html(createElement(FundParticipationSection, props));
  assert.match(m, /<section id="documents"[\s\S]*data-testid="documents-shelf"[\s\S]*id="my-notices"/);
  assert.match(m, /<section id="history"/);
  assert.match(m, /data-testid="commitment-call-open-12"/);
  const failed = html(createElement(FundParticipationSection, { ...props, portal: null, err: 'down', reads: null }));
  assert.doesNotMatch(failed, /documents-shelf|id="history"/);
  assert.match(failed, /id="documents"/);
});

test('the section links offer History only for a position that was read', () => {
  const nav = (hasHistory) => html(createElement(FundWorkspaceNavigation, { hasPosition: true, showReports: true, hasHistory }));
  assert.match(nav(true), /href="#history"/);
  assert.doesNotMatch(nav(false), /href="#history"/);
});
