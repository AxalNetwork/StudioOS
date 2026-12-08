/**
 * D9803 (#9803) — Remove from My funds, from the list and the dossier (canvas
 * D7033-p3, FND-S20 to FND-S25). Every case names the board state it holds.
 * Sample content only: bracketed funds and figures are invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_my_funds_remove_9803.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  CANNOT_UNDO, STALE_DAYS, confirmSubLine, focusAfterRemoval, goesFields, proposalLead, removeOutcome,
  reportsLine, reviewQueue, sheetLine, staleProposal, staysLine, unsavedGuard,
} from '../src/pages/research/fundRemoval.js';
import { RemoveConfirm, useFundRemoval } from '../src/pages/research/FundRemoval.jsx';
import FundsZone from '../src/pages/research/FundsZone.jsx';
import FundDossier from '../src/pages/research/FundDossier.jsx';
import { api } from '../src/lib/api.js';
import { researchMyFundsApi } from '../src/lib/api/researchMyFunds.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const allTid = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
const flush = async (ui, n = 6) => { for (let i = 0; i < n; i += 1) await ui.flush(); };

const FUND_A = {
  uid: 'f_A1Q7', name: '[Fund A I]', catalogue_uid: 'fund-a-i', identity: 'linked', status: 'passed', pass_reason: null,
  thesis: '[Series B and later, climate hardware.]', note: '[Met at the October dinner; not leading seed rounds.]',
  stage_fit: 'wrong', path: 'warm', cheque_min_cents: 200000000, cheque_max_cents: 800000000,
  source_url: '[fund-a.example/thesis]', intended_allocation_cents: null, updated_at: '2026-08-14T09:00:00Z',
};
const FUND_B = {
  uid: 'f_B2R4', name: '[Fund B II]', catalogue_uid: null, identity: 'own', status: 'passed', pass_reason: '[Strategic terms.]',
  thesis: null, note: '[Corporate fund.]', stage_fit: null, path: null, cheque_min_cents: null, cheque_max_cents: null,
  source_url: null, intended_allocation_cents: null, updated_at: '2026-07-02T09:00:00Z',
};
const REPORTS = { phase: 'ready', items: [{ uid: 'r1', period: '[2026 Q1]' }, { uid: 'r2', period: '[2026 Q2]' }] };

// ── FND-S21 · the confirm's words ───────────────────────────────────────────

test('FND-S21: every field that goes is listed, and an empty one reads Not recorded rather than leaving the list', () => {
  const b = goesFields(FUND_B);
  assert.deepEqual(b.map((f) => f.label), [
    'Your thesis', 'Your note', 'Stage fit', 'Route in', 'Cheque range', 'Source link', 'Status', 'Intended allocation',
  ]);
  assert.equal(b.find((f) => f.key === 'thesis').value, null);
  assert.equal(b.find((f) => f.key === 'stage_fit').value, 'Not assessed', 'an unassessed stage is a reading, not a blank');
  assert.equal(b.find((f) => f.key === 'cheque').value, null);
  const a = goesFields(FUND_A);
  assert.equal(a.find((f) => f.key === 'cheque').value, 'US$2,000,000–US$8,000,000');
  assert.equal(a.find((f) => f.key === 'status').reason, null, 'a pass with no reason says so');
  assert.equal(b.find((f) => f.key === 'status').reason, '“[Strategic terms.]”');
});

test('FND-S21: the quarterly reports are named by period and counted; zero, loading and unreadable each say what they are', () => {
  const some = reportsLine(REPORTS);
  assert.equal(some.kind, 'some');
  assert.equal(some.count, 2);
  assert.deepEqual(some.periods, ['[2026 Q1]', '[2026 Q2]']);
  assert.match(some.text, /^2 quarterly reports saved on this entry$/);
  assert.equal(reportsLine({ phase: 'ready', items: [] }).text, 'No quarterly reports saved on it.');
  assert.equal(reportsLine({ phase: 'loading' }).kind, 'loading');
  const un = reportsLine({ phase: 'error' });
  assert.equal(un.kind, 'unreadable');
  assert.match(un.text, /could not be read\. Any there are go too\./, 'an unread count never reads as none');
});

test('FND-S21B: what stays — the catalogue vehicle for a linked entry, nothing for own and legacy, and the Super Admin sheet line', () => {
  assert.match(staysLine(FUND_A).text, /^\[Fund A I\] stays in the Funds directory\./);
  assert.equal(staysLine(FUND_B).kind, 'none');
  assert.equal(staysLine({ ...FUND_B, identity: 'legacy' }).kind, 'none');
  assert.equal(sheetLine(null), null);
  assert.equal(sheetLine({ spreadsheet_id: null }), null, 'no linked sheet, no sheet line');
  assert.match(sheetLine({ spreadsheet_id: 's1', sheet_title: '[Fund research]' }).title, /tab \[Fund research\] keeps its row/);
  assert.match(sheetLine({ spreadsheet_id: 's1' }).title, /name not recorded/);
});

test('FND-S21: the sub-line names the uid, the status and the last edit with its age', () => {
  assert.equal(confirmSubLine(FUND_A, NOW), 'f_A1Q7 · Passed · last edited 14 Aug 2026, 107 days ago');
  assert.match(confirmSubLine({ uid: 'f_X', status: 'researching' }, NOW), /last edit not recorded/);
});

test('FND-S21: the confirm is an alertdialog that names both reports, says it cannot be undone, and puts Cancel before Remove', () => {
  const old = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  try {
    // The layer touches the document on mount only; static markup is the board as drawn.
    const markup = renderToStaticMarkup(h(MemoryRouter, null, h(RemoveConfirm, { fund: FUND_A, reports: REPORTS, now: NOW, onCancel() {}, onRemove() {}, onBack() {} })));
    assert.match(markup, /role="alertdialog"/);
    assert.match(markup, /Remove \[Fund A I\] from My funds\?/);
    assert.match(markup, /\[2026 Q1\][\s\S]*\[2026 Q2\]/, 'the reports are named');
    assert.ok(markup.includes(CANNOT_UNDO));
    assert.match(markup, /— Not recorded/, 'Intended allocation is not recorded and still listed');
    assert.ok(markup.indexOf('fund-remove-cancel') < markup.indexOf('fund-remove-submit'), 'Cancel comes first on desktop');
    const busy = renderToStaticMarkup(h(MemoryRouter, null, h(RemoveConfirm, { fund: FUND_A, reports: REPORTS, phase: 'removing', now: NOW, onCancel() {}, onRemove() {}, onBack() {} })));
    assert.match(busy, /Removing…/);
    assert.equal((busy.match(/disabled=""/g) || []).length, 2, 'FND-S23 Removing: both buttons disabled');
    const gone = renderToStaticMarkup(h(MemoryRouter, null, h(RemoveConfirm, { fund: FUND_A, phase: 'gone', onCancel() {}, onRemove() {}, onBack() {} })));
    assert.match(gone, /This fund is not on your list any more\./);
    assert.match(gone, /Back to My funds/);
  } finally { globalThis.matchMedia = old; }
});

// ── FND-S22 · focus, outcomes ───────────────────────────────────────────────

test('FND-S22: focus moves to the next row, and to the list heading (null) when the removed row was last', () => {
  assert.equal(focusAfterRemoval(['a', 'b', 'c'], 'a'), 'b');
  assert.equal(focusAfterRemoval(['a', 'b', 'c'], 'c'), null);
  assert.equal(focusAfterRemoval(['a'], 'a'), null);
  assert.equal(focusAfterRemoval(['a', 'b'], 'zz'), null);
});

test('FND-S23: a 404 is Already gone; anything else is Remove failed', () => {
  assert.equal(removeOutcome({ status: 404 }), 'gone');
  assert.equal(removeOutcome({ status: 500 }), 'failed');
  assert.equal(removeOutcome(new TypeError('Failed to fetch')), 'failed');
});

test('FND-S23: the dossier guard names what is unsaved', () => {
  assert.equal(unsavedGuard([]), null);
  assert.equal(unsavedGuard(['note']).title, 'You have an unsaved note.');
  assert.equal(unsavedGuard(['note', 'thesis']).title, 'You have unsaved changes to your note, thesis.');
  assert.equal(unsavedGuard(['note']).text, 'Removing deletes it too.');
});

// ── FND-S20 / S20C · Eadwyn's rule ──────────────────────────────────────────

test('FND-S20C: Eadwyn names only Passed entries last edited over 90 days ago, most recently edited first', () => {
  const rows = [
    { uid: 'old-passed-1', status: 'passed', updated_at: daysAgo(107) },
    { uid: 'young-passed', status: 'passed', updated_at: daysAgo(30) },
    { uid: 'old-researching', status: 'researching', updated_at: daysAgo(200) },
    { uid: 'old-passed-2', status: 'passed', updated_at: daysAgo(160) },
    { uid: 'edge', status: 'passed', updated_at: daysAgo(STALE_DAYS - 0.01) },
    { uid: 'unstamped', status: 'passed', updated_at: null },
  ];
  assert.deepEqual(staleProposal(rows, NOW).map((r) => r.uid), ['old-passed-1', 'old-passed-2']);
  assert.equal(proposalLead(0), null, 'no matching entry, no card');
  assert.equal(proposalLead(1), '1 entry is Passed and was last edited over 90 days ago:');
  assert.match(proposalLead(3), /^3 entries are Passed and were last edited over 90 days ago:$/);
  assert.doesNotMatch(proposalLead(3), /passed for/i, 'it never says how long an entry has been Passed');
  assert.deepEqual(reviewQueue(staleProposal(rows, NOW), new Set(['old-passed-2'])), ['old-passed-2'], 'Edit unticks entries');
});

// ── The flow: one DELETE per press, 404, failure, counts re-read, focus ─────

function Harness({ remove, readReports, onEnd, fund }) {
  const r = useFundRemoval({ remove, readReports, onEnd });
  return h('div', null,
    h('button', { type: 'button', onClick: () => r.start(fund) }, 'Open confirm'),
    r.node);
}

async function mountHarness({ remove, readReports = async () => ({ items: REPORTS.items }) }) {
  const ended = [];
  const old = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const ui = await mountContracts(h(Harness, { remove, readReports, onEnd: (e) => ended.push(e), fund: FUND_A }), '/research/funds');
  await ui.click('Open confirm');
  await flush(ui);
  return { ui, ended, close: async () => { await ui.unmount(); globalThis.matchMedia = old; } };
}

test('FND-S23 Removing: a double press sends one DELETE, and the confirm closes as removed', async () => {
  const calls = [];
  let release;
  const m = await mountHarness({ remove: (uid) => { calls.push(uid); return new Promise((r) => { release = r; }); } });
  try {
    const submit = () => byTid(m.ui, 'fund-remove-submit');
    await act(async () => { m.ui.props(submit()).onClick(); m.ui.props(submit()).onClick(); });
    assert.deepEqual(calls, ['f_A1Q7'], 'one click sends one DELETE');
    assert.equal(m.ui.props(byTid(m.ui, 'fund-remove-confirm'))['data-phase'], 'removing');
    await act(async () => { release({ ok: true }); });
    await flush(m.ui);
    assert.deepEqual(m.ended.map((e) => e.outcome), ['removed']);
    assert.equal(byTid(m.ui, 'fund-remove-confirm'), null);
  } finally { await m.close(); }
});

test('FND-S23 Remove failed: the entry stays, the alert says so, and Try again sends a second DELETE', async () => {
  let n = 0;
  const m = await mountHarness({ remove: async () => { n += 1; if (n === 1) { const e = new Error('offline'); e.status = 0; throw e; } return { ok: true }; } });
  try {
    await act(async () => { m.ui.props(byTid(m.ui, 'fund-remove-submit')).onClick(); });
    await flush(m.ui);
    assert.match(textOf(byTid(m.ui, 'fund-remove-failed')), /\[Fund A I\] was not removed\. It is still on your list\./);
    assert.match(textOf(byTid(m.ui, 'fund-goes-reports')), /\[2026 Q1\]/, 'What goes keeps its content');
    assert.equal(textOf(byTid(m.ui, 'fund-remove-submit')).trim(), 'Try again');
    await act(async () => { m.ui.props(byTid(m.ui, 'fund-remove-submit')).onClick(); });
    await flush(m.ui);
    assert.equal(n, 2);
    assert.deepEqual(m.ended.map((e) => e.outcome), ['removed']);
  } finally { await m.close(); }
});

test('FND-S23 Already gone: a 404 reads Already gone, and Back to My funds ends as gone (the list re-reads)', async () => {
  const m = await mountHarness({ remove: async () => { const e = new Error('Not found'); e.status = 404; throw e; } });
  try {
    await act(async () => { m.ui.props(byTid(m.ui, 'fund-remove-submit')).onClick(); });
    await flush(m.ui);
    assert.match(m.ui.text(), /This fund is not on your list any more\./);
    await m.ui.click('Back to My funds');
    await flush(m.ui);
    assert.deepEqual(m.ended.map((e) => e.outcome), ['gone']);
  } finally { await m.close(); }
});

test('FND-S21B: a report count that cannot be read says Unreadable, and Remove stays enabled', async () => {
  const m = await mountHarness({ remove: async () => ({ ok: true }), readReports: async () => { throw new Error('500'); } });
  try {
    assert.equal(m.ui.props(byTid(m.ui, 'fund-goes-reports'))['data-kind'], 'unreadable');
    assert.match(textOf(byTid(m.ui, 'fund-goes-reports')), /Unreadable/);
    assert.equal(m.ui.props(byTid(m.ui, 'fund-remove-submit')).disabled, false);
  } finally { await m.close(); }
});

test('FND-S21B: while the report count loads, Remove is enabled; the count is information, not a gate', async () => {
  const m = await mountHarness({ remove: async () => ({ ok: true }), readReports: () => new Promise(() => {}) });
  try {
    assert.equal(m.ui.props(byTid(m.ui, 'fund-goes-reports'))['data-kind'], 'loading');
    assert.equal(m.ui.props(byTid(m.ui, 'fund-remove-submit')).disabled, false);
  } finally { await m.close(); }
});

// ── FND-S22 · the list re-reads its counts ──────────────────────────────────

test('FND-S22: after a remove the list and its counts are read again from the Worker, never lowered by one on the page', async () => {
  const realList = researchMyFundsApi.list;
  const realResearch = { ...api.research };
  const reads = [];
  let removed = false;
  const page = (items, counts) => ({ items, total: items.length, limit: 50, offset: 0, counts_scope: 'all_saved', ...counts });
  researchMyFundsApi.list = async (params) => {
    reads.push(params);
    if (params.filter === 'passed') return page(removed ? [FUND_B] : [FUND_A, FUND_B], {});
    // The Worker's own figures. 7 → 4 on purpose: a page that subtracted would show 6.
    return removed
      ? page([FUND_B], { saved_count: 4, passed_count: 1, right_stage_count: 0, warm_path_count: 0, legacy_count: 0 })
      : page([FUND_A, FUND_B], { saved_count: 7, passed_count: 4, right_stage_count: 2, warm_path_count: 3, legacy_count: 1 });
  };
  const deletes = [];
  api.research.fundRemove = async (uid) => { deletes.push(uid); removed = true; return { ok: true }; };
  api.research.fundReports = async () => ({ items: [] });
  const old = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const ui = await mountContracts(h(Routes, null, h(Route, { path: '/research/funds', element: h(FundsZone, { now: NOW }) })), '/research/funds', { id: 1, role: 'founder' });
  try {
    await flush(ui, 8);
    assert.match(ui.text(), /Counted over all 7 funds you saved/);
    // FND-S20: the row menu's last item, after Open dossier and Mark as passed.
    const more = allTid(ui, 'fund-row-more')[0];
    await act(async () => { ui.props(more).onClick(); });
    const items = ui.nodes().filter((n) => ui.props(n)?.role === 'menuitem').map((n) => textOf(n).trim());
    assert.equal(items.length, 3);
    assert.ok(items[0].endsWith('Open dossier'));
    assert.ok(items[1].endsWith('Mark as researching'), 'a Passed entry offers the way back');
    assert.ok(items[items.length - 1].endsWith('Remove from My funds'), 'Remove is the last item');
    await act(async () => { ui.props(byTid(ui, 'fund-remove-item')).onClick(); });
    await flush(ui);
    assert.ok(byTid(ui, 'fund-remove-confirm'), 'the confirm opened');
    const listReadsBefore = reads.filter((p) => p.filter !== 'passed').length;
    await act(async () => { ui.props(byTid(ui, 'fund-remove-submit')).onClick(); });
    await flush(ui, 10);
    assert.deepEqual(deletes, ['f_A1Q7']);
    assert.ok(reads.filter((p) => p.filter !== 'passed').length > listReadsBefore, 'the list was read again');
    assert.match(ui.text(), /Counted over all 4 funds you saved/, 'the count is the Worker’s, not 7 − 1');
    assert.match(textOf(byTid(ui, 'fund-removed-toast')), /\[Fund A I\] removed from My funds\./);
  } finally {
    await ui.unmount();
    researchMyFundsApi.list = realList;
    Object.assign(api.research, realResearch);
    globalThis.matchMedia = old;
  }
});

// ── FND-S20 / S20C · the proposal on the page ───────────────────────────────

test('FND-S20: the proposal sits above the list, names the stale Passed entries, and Accept opens the first one’s confirm without removing', async () => {
  const realList = researchMyFundsApi.list;
  const realResearch = { ...api.research };
  const FRESH = { ...FUND_B, uid: 'f_FRESH', name: '[Fresh Pass]', updated_at: daysAgo(10) };
  researchMyFundsApi.list = async () => ({ items: [FUND_A, FUND_B, FRESH], total: 3, limit: 50, offset: 0, counts_scope: 'all_saved', saved_count: 3, passed_count: 3 });
  const deletes = [];
  api.research.fundRemove = async (uid) => { deletes.push(uid); return { ok: true }; };
  api.research.fundReports = async () => ({ items: [] });
  const old = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const ui = await mountContracts(h(Routes, null, h(Route, { path: '/research/funds', element: h(FundsZone, { now: NOW }) })), '/research/funds', { id: 1, role: 'founder' });
  try {
    await flush(ui, 8);
    const card = byTid(ui, 'fund-removal-proposal');
    assert.ok(card, 'the card is drawn');
    assert.match(textOf(card), /2 entries are Passed and were last edited over 90 days ago: \[Fund A I\], \[Fund B II\]\./);
    assert.doesNotMatch(textOf(card), /Fresh Pass/);
    await act(async () => { ui.props(byTid(ui, 'fund-proposal-accept')).onClick(); });
    await flush(ui);
    assert.match(ui.text(), /Remove \[Fund A I\] from My funds\?/);
    assert.deepEqual(deletes, [], 'Accept opens a confirm; it removes nothing');
  } finally {
    await ui.unmount();
    researchMyFundsApi.list = realList;
    Object.assign(api.research, realResearch);
    globalThis.matchMedia = old;
  }
});

// ── FND-S20B / S23 · the dossier ───────────────────────────────────────────

test('FND-S20B and FND-S23: the dossier menu ends in Remove; with an unsaved note the guard comes first, Keep editing removes nothing', async () => {
  const realResearch = { ...api.research };
  api.research.fundGet = async () => ({ ...FUND_A });
  api.research.zoneDrafts = async () => ({ items: [] });
  api.research.fundReports = async () => ({ items: REPORTS.items });
  const deletes = [];
  api.research.fundRemove = async (uid) => { deletes.push(uid); return { ok: true }; };
  const old = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const ui = await mountContracts(h(Routes, null,
    h(Route, { path: '/research/funds/:uid', element: h(FundDossier) }),
    h(Route, { path: '/research/funds', element: h('p', null, 'My funds list') })), '/research/funds/f_A1Q7', { id: 1, role: 'founder' });
  try {
    await flush(ui, 6);
    const note = byTid(ui, 'fund-dossier-note');
    await act(async () => { ui.props(note).onChange({ target: { value: 'Typed and not saved.' } }); });
    await act(async () => { ui.props(byTid(ui, 'fund-dossier-more')).onClick(); });
    const items = ui.nodes().filter((n) => ui.props(n)?.role === 'menuitem').map((n) => textOf(n).trim());
    assert.ok(items[items.length - 1].endsWith('Remove from My funds'));
    await act(async () => { ui.props(byTid(ui, 'fund-remove-item')).onClick(); });
    await flush(ui);
    assert.match(textOf(byTid(ui, 'fund-remove-unsaved')), /You have an unsaved note\.[\s\S]*Removing deletes it too\./);
    assert.equal(byTid(ui, 'fund-remove-confirm'), null, 'the guard comes before the confirm');
    await ui.click('Keep editing');
    await flush(ui);
    assert.equal(byTid(ui, 'fund-remove-unsaved'), null);
    assert.equal(ui.props(byTid(ui, 'fund-dossier-note')).value, 'Typed and not saved.', 'the text is kept');
    // Remove anyway → the confirm → one DELETE → back on My funds.
    await act(async () => { ui.props(byTid(ui, 'fund-dossier-more')).onClick(); });
    await act(async () => { ui.props(byTid(ui, 'fund-remove-item')).onClick(); });
    await flush(ui);
    await act(async () => { ui.props(byTid(ui, 'fund-remove-anyway')).onClick(); });
    await flush(ui);
    assert.match(textOf(byTid(ui, 'fund-goes-reports')), /\[2026 Q1\][\s\S]*\[2026 Q2\]/);
    await act(async () => { ui.props(byTid(ui, 'fund-remove-submit')).onClick(); });
    await flush(ui, 8);
    assert.deepEqual(deletes, ['f_A1Q7']);
    assert.match(ui.text(), /My funds list/, 'the page went back to My funds');
  } finally {
    await ui.unmount();
    Object.assign(api.research, realResearch);
    globalThis.matchMedia = old;
  }
});

// ── Source pins ─────────────────────────────────────────────────────────────

test('the list calls api.research.fundRemove and re-reads; nothing subtracts a count', () => {
  const zone = readFileSync('frontend/src/pages/research/FundsZone.jsx', 'utf8');
  const model = readFileSync('frontend/src/pages/research/fundRemoval.js', 'utf8');
  assert.match(zone, /api\.research\.fundRemove\(uid\)/);
  assert.doesNotMatch(zone + model, /_count\s*-\s*1|count\s*-=\s*1/, 'no count is lowered on the page');
});
