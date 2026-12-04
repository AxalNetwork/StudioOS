/**
 * D5836 part 4 (#5836; Raise v2 Accounting Ledger RA-42, RA-42 B, RA-45 D): Use as evidence, from the Reconcile
 * sheet, on D5837's `/api/raise-ledger-evidence`.
 *
 * The founder's read and the claims are handed in, because a server render runs no effect. The rules: only an option
 * the Worker offers can be pinned, and its fact is sent field by field; a founder's refusal is a disabled button with
 * the Worker's sentence, never hidden; a team member gets the lock box and no button; a failed read is Unreadable,
 * never the lock box.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/ledger_evidence_5836.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  LOCKED, REFUSAL, accessOf, claimChoices, evidenceState, linePins, optionFor, pinBody, pinWords, reviewBody,
} from '../src/pages/raise/useoffunds/ledgerEvidenceModel.js';
import { ClaimPicker, EvidenceBody, factLine } from '../src/pages/raise/useoffunds/LedgerEvidence.jsx';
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
  imported_at: '2026-11-24 16:40:02', supersedes: null, superseded_by: null,
  figures: { revenue: fig(BIG, 'Total Income', 'inc'), profit: fig('-112.40', 'Net Income', 'net'), cash_balance: { state: 'not_supported' } },
  lines: [
    { source_key: 'sales', label: 'Sales', section: 'Income', kind: 'other', state: 'value', amount: '1200.00' },
    { source_key: 'inc', label: 'Total Income', section: 'Income', kind: 'revenue_total', state: 'value', amount: BIG },
    { source_key: 'net', label: 'Net Income', section: 'Other', kind: 'net_income', state: 'absent', amount: null },
  ],
};
const OLD = { ...PL, uid: 'pl-1', revision: 1, superseded_by: 'pl-2', imported_at: '2026-11-20 10:02:00' };
const option = (over = {}) => ({
  snapshot_uid: 'pl-2', provider: 'quickbooks', report: 'profit_and_loss', revision: 2, imported_at: PL.imported_at, figure: 'revenue',
  line: { source_key: 'inc', label: 'Total Income' }, state: 'value', amount: BIG, currency: 'USD', basis: 'accrual',
  observed_on: '2026-10-31', period: { start: '2026-10-01', end: '2026-10-31' }, pinnable: true, ...over,
});
const READ = { selections: [], options: [option(), option({ figure: 'profit', line: { source_key: 'net', label: 'Net Income' }, state: 'absent', amount: null, pinnable: false })] };
const founder = (r = READ) => ({ access: 'founder', read: r });
const CLAIMS = { ok: true, rows: [
  { uid: 'cl-rev', surface: 'narrative', surface_version: 'v3', field_key: 'revenue', claim_kind: 'revenue', stated_value: '40000', state: 'not_backed' },
  { uid: 'cl-run', surface: 'readiness', surface_version: 'current', field_key: 'runway', claim_kind: 'runway', stated_value: '18', state: 'backed' },
] };
const sheet = (over = {}) => html(h(LedgerReconcileSheet, { projectId: 52, statement: PL, line: PL.lines[1], onClose: noop, evidence: founder(), ...over }));
const sel = (over = {}) => ({
  uid: 'sel-1', status: 'current', selected_at: '2026-11-25 09:00:00', closed_at: null, replaces: null,
  fact: { figure: 'revenue', provider: 'quickbooks', report: 'profit_and_loss', revision: 1, snapshot_uid: 'pl-1', line: { source_key: 'inc', label: 'Total Income' },
    amount: '41200.00', currency: 'USD', basis: 'accrual', observed_on: '2026-10-31', period: { start: '2026-10-01', end: '2026-10-31' } },
  source: 'corrected', correction: { snapshot_uid: 'pl-2', revision: 2, line: { source_key: 'inc', label: 'Total Income', state: 'value', amount: BIG } },
  item: { uid: 'it-1', state: 'accepted', visibility: 'private', version: 1, area: 'Investor narrative and Pitch deck' },
  claim: { uid: 'cl-rev', surface: 'narrative', claim_kind: 'revenue', state: 'not_backed' }, ...over,
});

test('D5836 p4: who reads it — a 403 or 404 is the lock box, any other failure is Unreadable', () => {
  assert.equal(accessOf({ status: 403 }), 'locked');
  assert.equal(accessOf({ status: 404 }), 'locked');
  assert.equal(accessOf({ status: 503 }), 'unreadable');
  assert.equal(accessOf(new Error('Failed to fetch')), 'unreadable');
  for (const access of ['loading', 'locked', 'unreadable']) assert.deepEqual(evidenceState({ access, read: READ, chosen: PL, line: PL.lines[1] }), { kind: access });
});

test('D5836 p4 RA-42 B: each founder refusal, in the Worker\'s sentence, before any request', () => {
  const at = (chosen, line, r = READ) => evidenceState({ access: 'founder', read: r, chosen, line });
  assert.deepEqual(at(PL, PL.lines[1]), { kind: 'ready', option: READ.options[0] });
  const older = at(OLD, OLD.lines[1]);
  assert.equal(older.code, 'superseded');
  assert.equal(older.reason, 'A newer revision of this statement exists. Choose the figure from the latest revision.');
  assert.equal(at(PL, PL.lines[0]).code, 'unsupported_line', 'a line that is not a total');
  assert.equal(at(PL, PL.lines[2]).code, 'unsupported_line', 'a total the Worker offers but with no amount');
  assert.equal(at(PL, PL.lines[0]).reason, REFUSAL.unsupported_line);
  const notMine = at(PL, PL.lines[1], { selections: [], options: [] });
  assert.equal(notMine.code, 'source_unavailable', 'a total the founder\'s own connection did not import');
  assert.equal(notMine.reason, 'That statement is not readable through your own active connection. Reconnect it, then choose again.');
  assert.equal(at(PL, null).code, 'unsupported_line', 'a revision with no such line');
  assert.equal(optionFor(READ, 'pl-1', 'inc'), null, 'an option is the exact revision\'s, never another one\'s');
});

test('D5836 p4: the pin sends the option\'s own fact, field by field, and the claim the founder chose', () => {
  assert.deepEqual(pinBody(option(), 'cl-rev'), {
    snapshot_uid: 'pl-2', source_key: 'inc', amount: BIG, currency: 'USD', basis: 'accrual', observed_on: '2026-10-31', claim_id: 'cl-rev',
  });
  const src = read('frontend/src/pages/raise/useoffunds/LedgerEvidence.jsx');
  assert.match(src, /api\.pin\(projectId, pinBody\(option, chosen\.uid\)\)/);
  assert.match(src, /disabled=\{busy \|\| !chosen\}/, 'no claim is chosen for the founder');
  for (const f of ['LedgerEvidence.jsx', 'ledgerEvidenceModel.js']) {
    assert.doesNotMatch(read(`frontend/src/pages/raise/useoffunds/${f}`), /parseFloat|Number\([^)]*amount|\.toFixed\(|toLocaleString/, `${f} parses or rounds an amount`);
  }
});

test('D5836 p4 RA-42: the founder\'s latest total offers Use as evidence…, Private first', () => {
  const out = sheet();
  const t = text(out);
  assert.match(out, /data-testid="ledger-evidence-use"/);
  assert.ok(t.includes('Private first. You choose the claim next (D5837). Nothing here changes QuickBooks or the plan.'));
  assert.doesNotMatch(out, /aria-disabled="true"/);
  assert.ok(!t.includes(LOCKED));
});

test('D5836 p4 RA-42 B: a refusal is disabled, never hidden, and the footer has no primary', () => {
  for (const [over, sentence] of [
    [{ statement: OLD, line: OLD.lines[1] }, REFUSAL.superseded],
    [{ line: PL.lines[0] }, REFUSAL.unsupported_line],
    [{ evidence: founder({ selections: [], options: [] }) }, REFUSAL.source_unavailable],
  ]) {
    const out = sheet(over);
    assert.match(out, /aria-disabled="true" aria-describedby="ledger-evidence-why"[^>]*data-testid="ledger-evidence-off"/);
    assert.match(out, /id="ledger-evidence-why"/);
    assert.ok(text(out).includes(sentence), sentence);
    assert.doesNotMatch(out, /data-testid="ledger-evidence-use"/);
    assert.match(out, /data-testid="ledger-reconcile-foot">Nothing here changes QuickBooks or the plan\.</);
  }
});

test('D5836 p4 RA-42 B: a team member reads the sheet with the lock box and no button; a failed read is Unreadable', () => {
  const member = sheet({ evidence: { access: 'locked', read: null } });
  assert.ok(text(member).includes('Only the founder can use a ledger figure as evidence.'));
  assert.doesNotMatch(member, /Use as evidence/);
  assert.match(member, /data-testid="ledger-reconcile-foot">Read only\. Nothing here changes QuickBooks or the plan\.</);
  const failed = sheet({ evidence: { access: 'unreadable', read: null } });
  assert.match(failed, /data-testid="ledger-evidence-retry"/);
  assert.match(failed, /aria-disabled="true"[^>]*data-testid="ledger-evidence-off"/);
  assert.ok(!text(failed).includes(LOCKED), 'a failed read is not a refusal');
  assert.doesNotMatch(failed, /data-testid="ledger-evidence-use"/);
});

test('D5836 p4 RA-45 D: on a phone the primary is full width with "Private first (D5837). Founder only."', () => {
  const out = sheet({ phone: true });
  assert.match(out, /class="[^"]*w-full[^"]*" data-testid="ledger-evidence-use"/);
  assert.ok(text(out).includes('Private first (D5837). Founder only.'));
  assert.doesNotMatch(out, /data-testid="ledger-reconcile-foot"/);
});

test('D5836 p4: the claim picker lists the venture\'s claims, chooses none, and says Private', () => {
  const out = html(h(ClaimPicker, { projectId: 52, option: option(), onClose: noop, onPinned: noop, initialClaims: CLAIMS }));
  const t = text(out);
  assert.ok(t.includes(`Revenue 90,071,992,547,409,931.07 USD, Revision 2, 1 Oct – 31 Oct 2026, from Total Income.`));
  assert.match(out, /<option value="" selected="">Choose a claim<\/option>/);
  assert.match(out, /<option value="cl-rev">Monthly revenue[^<]* · Investor narrative · v3<\/option>/);
  assert.match(out, /<option value="cl-run">Runway/);
  assert.match(out, /disabled=""[^>]*data-testid="ledger-evidence-pin-confirm"/);
  assert.ok(t.includes('It is pinned and Private: no investor sees it until you share it from its evidence item.'));
  const none = text(html(h(ClaimPicker, { projectId: 52, option: option(), onClose: noop, onPinned: noop, initialClaims: { ok: true, rows: [] } })));
  assert.ok(none.includes('No claim is recorded for this venture yet.'));
  const failed = html(h(ClaimPicker, { projectId: 52, option: option(), onClose: noop, onPinned: noop, initialClaims: { ok: false, rows: [] } }));
  assert.match(failed, /data-testid="ledger-evidence-claims-unreadable"/);
  assert.doesNotMatch(failed, /data-testid="ledger-evidence-claim"/);
  assert.deepEqual(claimChoices({ claims: { state: 'unreadable', rows: null } }), { ok: false, rows: [] });
  assert.deepEqual(claimChoices({ claims: { state: 'unreadable', rows: [{ uid: 'a' }] } }), { ok: false, rows: [] }, 'an unreadable block is never a list');
  assert.deepEqual(claimChoices({ claims: { state: 'recorded', rows: [{ uid: 'a' }, { uid: '' }], has_more: true } }), { ok: true, rows: [{ uid: 'a' }], more: true });
  assert.equal(factLine(option({ period: null })), 'Revenue 90,071,992,547,409,931.07 USD, Revision 2');
});

test('D5836 p4: pins from this line — re-review only onto an offered latest revision, withdraw while current', () => {
  const chain = [PL, OLD];
  const r = { selections: [sel(), sel({ uid: 'sel-x', fact: { ...sel().fact, line: { source_key: 'net', label: 'Net Income' } } }), sel({ uid: 'sel-y', fact: { ...sel().fact, snapshot_uid: 'other' } })], options: READ.options };
  assert.deepEqual(linePins(r, chain, 'inc').map((s) => s.uid), ['sel-1'], 'only this line, on this statement\'s revisions');
  const review = reviewBody(r, sel());
  assert.deepEqual(review.body, { snapshot_uid: 'pl-2', source_key: 'inc', amount: BIG, currency: 'USD', basis: 'accrual', observed_on: '2026-10-31' });
  assert.equal(reviewBody({ ...r, options: [] }, sel()), null, 'not offered: no re-review');
  assert.equal(reviewBody(r, sel({ source: 'current' })), null, 'an uncorrected figure: nothing to re-review');
  assert.equal(reviewBody(r, sel({ status: 'withdrawn' })), null);
  assert.deepEqual(pinWords(sel()), { status: 'Pinned', source: 'Corrected since: re-review it on the latest revision' });
  assert.deepEqual(pinWords(sel({ status: 'replaced' })), { status: 'Replaced', source: null });
  assert.equal(pinWords(sel({ source: 'access_revoked' })).source, 'Your connection no longer reads it: not shown to anyone');

  const body = (pins, rr = r) => html(h(EvidenceBody, { state: { kind: 'ready' }, pins, read: rr, onRetry: noop, onWithdraw: noop, onReview: noop }));
  const one = body([sel()]);
  assert.match(one, /data-testid="ledger-evidence-review"/);
  assert.match(one, /data-testid="ledger-evidence-withdraw"/);
  assert.ok(text(one).includes('Pinned: 41,200.00 USD, Revision 1'));
  assert.ok(text(one).includes('Backs “Monthly revenue”'));
  assert.match(one, /href="\/raise\/evidence\/item\/it-1"/);
  const off = body([sel()], { ...r, options: [] });
  assert.doesNotMatch(off, /data-testid="ledger-evidence-review"/);
  assert.match(off, /data-testid="ledger-evidence-review-off"/);
  const uncorrected = body([sel({ source: 'current', correction: null })]);
  assert.doesNotMatch(uncorrected, /data-testid="ledger-evidence-review/, 'an uncorrected figure offers no re-review and no note about one');
  assert.match(uncorrected, /data-testid="ledger-evidence-withdraw"/);
  const gone = body([sel({ status: 'withdrawn', claim: null })]);
  assert.doesNotMatch(gone, /data-testid="ledger-evidence-withdraw"|data-testid="ledger-evidence-review"/);
  assert.ok(text(gone).includes('Withdrawn: 41,200.00 USD'));
  assert.doesNotMatch(body([]), /ledger-evidence-pins/);
  const inSheet = sheet({ evidence: founder({ ...READ, selections: [sel({ fact: { ...sel().fact, snapshot_uid: 'pl-2', revision: 2 }, source: 'current', correction: null })] }) });
  assert.match(inSheet, /data-testid="ledger-evidence-pin" data-status="current" data-source="current"/);
});
