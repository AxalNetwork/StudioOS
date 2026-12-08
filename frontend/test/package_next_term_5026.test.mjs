/**
 * D4819-p74 (#5026): L74 to L80, the next-term package change schedule on the HQ offers page. The owner answered
 * Q1 A (the section sits under the offer cards) and Q2 A (a Due schedule shows only its status word) on 2026-12-04.
 * Names and figures are synthetic fixtures.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/package_next_term_5026.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { LicencePackageOffers } from '../src/pages/admin/licences/LicencePackageOffers.jsx';
import {
  nextDay, currentTerm, newestFirst, scheduleGate, differenceWords, refusalWords, openItemsWords, indexWords, movementWords,
  scheduleOperation, loadScheduleOp, dependentsSummary,
} from '../src/pages/admin/licences/packageChangeModel.js';

const h = React.createElement;
const base = { package_version: 1, currency: 'EUR', revision: 2, programs: [], recommendation: null };
const termOffer = { ...base, uid: 'off-term', package_key: 'full', package_name: '[Full OS]', state: 'accepted', starts_on: '2026-01-01', ends_on: '2027-12-31', accepted_annual_fee_cents: 6200000 };
const core = { ...base, uid: 'off-core', package_key: 'core', package_name: '[Core Network]', state: 'offered', starts_on: '2028-01-01', ends_on: '2028-12-31', recommended_annual_fee_cents: 1180000 };
const talent = { ...base, uid: 'off-talent', package_key: 'talent', package_name: '[Talent]', state: 'offered', starts_on: '2028-01-01', ends_on: '2028-12-31', recommended_annual_fee_cents: 1770000 };
const early = { ...base, uid: 'off-early', package_key: 'early', package_name: '[Early]', state: 'offered', starts_on: '2027-06-01', ends_on: '2028-05-31', recommended_annual_fee_cents: 900000 };
const draft = { ...base, uid: 'off-draft', package_key: 'vb', package_name: '[Venture Building]', state: 'draft', starts_on: '2028-01-01', ends_on: '2028-12-31', recommended_annual_fee_cents: 4100000 };
const TERMS = { items: [{ uid: 'off-term', package_name: '[Full OS]', package_version: 1, starts_on: '2026-01-01', ends_on: '2027-12-31', accepted_annual_fee_cents: 6200000, currency: 'EUR', state: 'active' }] };
const row = (over) => ({
  uid: 'chg-1', kind: 'downgrade', effective_on: '2028-01-01', status: 'scheduled', from_offer_uid: 'off-term', to_offer_uid: 'off-core',
  old_annual_fee_cents: 6200000, old_currency: 'EUR', new_annual_fee_cents: 1180000, new_currency: 'EUR', reason: '[Narrow to the network programs]',
  created_at: '2026-11-29T10:42:00Z', created_by: 17, cancelled_at: null, cancelled_by: null, cancel_reason: null, ...over,
});
const REVIEW = {
  current_term: { uid: 'off-term', package_name: '[Full OS]', package_version: 1, starts_on: '2026-01-01', ends_on: '2027-12-31', currency: 'EUR' },
  proposal: { uid: 'off-core', package_name: '[Core Network]', package_version: 1, starts_on: '2028-01-01', ends_on: '2028-12-31', currency: 'EUR' },
  kind: 'downgrade',
  programs: { held: ['perks'], added: [], ending: ['learning', 'spin_out_lab', 'ai_native'], standalone_becoming_bundled: [] },
  price: { old_accepted_annual_fee_cents: 6200000, new_annual_fee_cents: 1180000, new_is: 'recommended', currency_changes: false, difference_cents: -5020000 },
  country_index: { old_ppm: 1168000, new_ppm: null, movement_ppm: null },
  effective: { next_term_starts_on: '2028-01-01', proposal_starts_on: '2028-01-01' },
  ending_dependents: { status: 'partial', holders: { scope: 'the licence’s administrators', user_ids: [41] }, programs: [
    { program_key: 'learning', status: 'read', count: 14, open_means: 'active enrolments', items: [{ ref: 'enr_1' }, { ref: 'enr_2' }, { ref: 'enr_3' }] },
    { program_key: 'spin_out_lab', status: 'read', count: 0, items: [] },
    { program_key: 'ai_native', status: 'not_recorded', reason: 'No source is mapped for this program.' },
  ] },
  financial_rule: 'next_term_no_proration',
};
const store = () => { const m = new Map(); return { getItem: k => m.get(k), setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k), m }; };
const OFFERS = [termOffer, core, talent, early, draft];
function fake(over = {}) {
  const calls = { schedule: [], cancel: [], changes: 0 };
  const lifecycle = {
    terms: async () => TERMS,
    changes: async () => { calls.changes++; return { items: [] }; },
    changeReview: async () => REVIEW,
    scheduleChange: async (l, o, body) => { calls.schedule.push({ l, o, body }); return { change: row({ uid: 'chg-new' }), replayed: false }; },
    cancelChange: async (l, c, body) => { calls.cancel.push({ l, c, body }); return { change: row({ status: 'cancelled' }) }; },
    ...over.lifecycle,
  };
  return { calls, api: { list: async () => ({ items: OFFERS }), pricing: async () => ({ packages: [] }), history: async () => ({ items: [] }), review: async () => ({ conflicts: [] }), ...over.api, lifecycle } };
}
async function mount(api, storage = store()) {
  const m = await mountContracts(h(LicencePackageOffers, { licenceUid: 'lic-a', actorId: 7, api, storage }), '/admin/licences/lic-a/packages/offers', { id: 7, role: 'admin', is_super_admin: 1 });
  await m.flush(); await m.flush(); return m;
}
const byTest = (m, id) => m.nodes().find(n => m.props(n)?.['data-testid'] === id);
const textarea = m => m.nodes().filter(n => n.tagName === 'TEXTAREA').pop();
const buttons = m => m.nodes().filter(n => n.tagName === 'BUTTON').map(n => n.textContent || n.childNodes?.map(c => c.textContent).join(''));

test('the model: next day, the current term, newest first, the per-term gate and the words for values', () => {
  // Mutations checked: the gate ignoring the one-per-term rule → talent opens; Lapsed not holding a place →
  // talent opens beside a lapsed row; a missing index read as 0 → '0.000'; currencies compared → a number.
  assert.equal(nextDay('2027-12-31'), '2028-01-01');
  assert.equal(nextDay('x'), null);
  assert.equal(currentTerm(TERMS.items).uid, 'off-term');
  assert.equal(currentTerm([{ state: 'superseded' }]), null);
  assert.deepEqual(newestFirst([row({ uid: 'a', created_at: '2026-01-01' }), row({ uid: 'b', created_at: '2026-02-01' })]).map(r => r.uid), ['b', 'a']);
  const term = TERMS.items[0];
  assert.deepEqual(scheduleGate(core, term, []), { ok: true, why: null });
  assert.equal(scheduleGate(core, term, null).ok, false, 'an unread list never opens a schedule on a guess');
  assert.equal(scheduleGate(early, term, []).ok, false, 'an offer that does not start the day after the term is not offered the entry');
  assert.equal(scheduleGate(draft, term, []).why, 'A draft can’t be scheduled. Offer it first.');
  assert.equal(scheduleGate(core, term, [row()]).own.uid, 'chg-1');
  assert.equal(scheduleGate(talent, term, [row()]).why, 'One change per term: cancel the scheduled one first.');
  assert.equal(scheduleGate(talent, term, [row({ status: 'lapsed' })]).ok, false, 'a lapsed row still holds the term’s place');
  assert.equal(scheduleGate(talent, term, [row({ status: 'cancelled' })]).ok, true);
  assert.equal(differenceWords(6200000, 'EUR', 1180000, 'EUR'), '−€50,200');
  assert.equal(differenceWords(100, 'EUR', 100, 'EUR'), '0');
  assert.equal(differenceWords(100, 'EUR', 200, 'CHF'), 'Different currencies · not compared');
  assert.equal(indexWords(null), 'Not recorded');
  assert.equal(indexWords(1168000), '1.168');
  assert.equal(movementWords(undefined), 'Not recorded');
  assert.equal(movementWords(12000), '+0.012');
  assert.equal(openItemsWords({ status: 'read', count: 0 }).label, 'Read: none open (a measured zero)');
  assert.equal(openItemsWords({ status: 'unreadable' }).label, 'Unreadable');
  assert.equal(openItemsWords({ status: 'not_recorded' }).label, 'Not recorded');
  assert.equal(dependentsSummary(REVIEW.ending_dependents), 'Partial · 2 of 3 read');
  assert.match(refusalWords({ status: 409, data: { error: 'change_already_scheduled' } }), /Cancel it before scheduling another/);
  assert.match(refusalWords({ status: 403 }), /Only Super Admins/);
  assert.equal(scheduleOperation(core, 'short'), null);
  const op = scheduleOperation(core, '  A long enough reason here  ', 'key-1');
  assert.deepEqual(op.body, { reason: 'A long enough reason here', idempotency_key: 'key-1' });
});

test('L74/L77: the term strip, an empty list said as read, and a scheduled offer showing its status on its card', async () => {
  // Mutation checked: the empty branch keyed on `!changes` → the unreadable words appear for an empty read.
  let m = await mount(fake().api);
  try {
    assert.match(m.text(), /Current term\[Full OS\] v12026-01-01 – 2027-12-31/);
    assert.ok(byTest(m, 'next-term-empty'));
    assert.match(m.text(), /that starts on 2028-01-01/);
    assert.ok(buttons(m).includes('Schedule [Core Network] for next term…'));
    assert.ok(!buttons(m).includes('Schedule [Early] for next term…'));
    assert.match(m.text(), /A draft can’t be scheduled\. Offer it first\./);
    assert.match(m.text(), /Next term only · no proration, no credit or debit/);
  } finally { await m.unmount(); }
  m = await mount(fake({ lifecycle: { changes: async () => ({ items: [row(), row({ uid: 'chg-0', status: 'cancelled', to_offer_uid: 'off-talent', created_at: '2026-11-12T09:05:00Z', cancelled_by: 17, cancelled_at: '2026-11-20T16:05:00Z', cancel_reason: '[Keep the network]' })] }) } }).api);
  try {
    assert.ok(byTest(m, 'offer-schedule-status-off-core'));
    assert.match(m.text(), /Scheduled · for 2028-01-01/);
    assert.match(m.text(), /One change per term: cancel the scheduled one first\./);
    const ids = m.nodes().map(n => m.props(n)?.['data-testid']).filter(t => /^next-term-change-/.test(t || ''));
    assert.deepEqual(ids, ['next-term-change-chg-1', 'next-term-change-chg-0'], 'newest first');
    assert.match(m.text(), /Cancelled by account 17 · 2026-11-20T16:05:00Z · “\[Keep the network\]”/);
    assert.match(m.text(), /Scheduled by account 17/);
  } finally { await m.unmount(); }
});

test('L78: an unreadable list is never empty, a refused role says so, and the offers stay readable', async () => {
  let m = await mount(fake({ lifecycle: { changes: async () => { throw Object.assign(new Error('x'), { status: 500 }); } } }).api);
  try {
    assert.ok(byTest(m, 'next-term-unreadable'));
    assert.equal(byTest(m, 'next-term-empty'), undefined);
    assert.match(m.text(), /This is not an empty list/);
    assert.ok(!buttons(m).includes('Schedule [Core Network] for next term…'), 'nothing is scheduled while the list is unknown');
    assert.match(m.text(), /\[Core Network\] · v1/, 'the offer cards still render');
  } finally { await m.unmount(); }
  m = await mount(fake({ lifecycle: { changes: async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); } } }).api);
  try { assert.match(m.text(), /Refused\. Only Super Admins can see and schedule package changes\./); } finally { await m.unmount(); }
});

test('L75: the sheet reads the change review, shows zero, Not recorded and Partial apart, and saves with one key', async () => {
  // Mutations checked: Schedule change enabled before the review → the unreadable case can schedule; the key
  // re-minted on retry (below); the saved notice ignoring `replayed`.
  const f = fake();
  const m = await mount(f.api);
  try {
    await m.click('Schedule [Core Network] for next term…'); await m.flush();
    assert.ok(byTest(m, 'schedule-sheet'));
    assert.match(m.text(), /Downgrade to \[Core Network\] v1/);
    assert.match(m.text(), /Difference −€50,200 EUR per year/);
    assert.match(m.text(), /Country index 1\.168/);
    assert.match(m.text(), /Country index Not recorded · movement Not recorded/);
    assert.match(m.text(), /Partial · 2 of 3 read/);
    assert.match(m.text(), /14 active enrolments/);
    assert.match(m.text(), /spin out lab · Read: none open \(a measured zero\)/);
    assert.match(m.text(), /ai native · Not recorded/);
    assert.match(m.text(), /Scheduling does not accept the offer\./);
    assert.ok(byTest(m, 'schedule-grants-none'));
    await m.fill('Reason · required', '[Narrow to the network programs from 2028]');
    await m.click('Schedule change'); await m.flush();
    assert.equal(f.calls.schedule.length, 1);
    assert.equal(f.calls.schedule[0].o, 'off-core');
    assert.equal(f.calls.schedule[0].body.reason, '[Narrow to the network programs from 2028]');
    assert.match(f.calls.schedule[0].body.idempotency_key, /^[0-9a-f-]{36}$/);
    assert.equal(byTest(m, 'schedule-sheet'), undefined, 'the sheet closes on a confirmed save');
    assert.match(m.text(), /Downgrade to \[Core Network\] scheduled for 2028-01-01\. The offer is still offered/);
  } finally { await m.unmount(); }
});

test('L78: outcome unknown keeps the operation and retries the same key; a replay says nothing new was written', async () => {
  let n = 0;
  const f = fake({ lifecycle: { scheduleChange: async (l, o, body) => { f.calls.schedule.push({ body }); if (++n === 1) throw new Error('network lost'); return { change: row(), replayed: true }; } } });
  const storage = store();
  const m = await mount(f.api, storage);
  try {
    await m.click('Schedule [Core Network] for next term…'); await m.flush();
    await m.fill('Reason · required', '[Narrow to the network programs from 2028]');
    await m.click('Schedule change'); await m.flush();
    assert.ok(byTest(m, 'next-term-unknown'));
    assert.ok(loadScheduleOp(storage, 'studioos:package-change:7:lic-a'), 'the operation is kept until confirmed');
    await m.click('Retry the same request'); await m.flush();
    assert.equal(f.calls.schedule.length, 2);
    assert.equal(f.calls.schedule[1].body.idempotency_key, f.calls.schedule[0].body.idempotency_key, 'the same key');
    assert.match(m.text(), /Already recorded; nothing new was written\./);
    assert.equal(byTest(m, 'next-term-unknown'), undefined);
    assert.equal(loadScheduleOp(storage, 'studioos:package-change:7:lic-a'), null);
  } finally { await m.unmount(); }
});

test('L78B: a refusal is said in plain words, the sheet stays open and the reason is kept', async () => {
  const f = fake({ lifecycle: { scheduleChange: async () => { throw Object.assign(new Error('x'), { status: 409, code: 'change_already_scheduled', data: { error: 'change_already_scheduled' } }); } } });
  const m = await mount(f.api);
  try {
    await m.click('Schedule [Core Network] for next term…'); await m.flush();
    await m.fill('Reason · required', '[Narrow to the network programs from 2028]');
    await m.click('Schedule change'); await m.flush();
    assert.match(m.text(), /Refused\. A change is already scheduled for this term or this offer\. Cancel it before scheduling another\. Your reason is kept\./);
    assert.ok(byTest(m, 'schedule-sheet'));
    assert.equal(m.props(textarea(m)).value, '[Narrow to the network programs from 2028]');
    assert.equal(byTest(m, 'next-term-unknown'), undefined, 'a refusal is not an unknown outcome');
  } finally { await m.unmount(); }
});

test('L78: an unreadable change review holds Schedule change; a cross-currency change compares nothing', async () => {
  let m = await mount(fake({ lifecycle: { changeReview: async () => { throw Object.assign(new Error('x'), { status: 500 }); } } }).api);
  try {
    await m.click('Schedule [Core Network] for next term…'); await m.flush();
    assert.ok(byTest(m, 'schedule-review-unreadable'));
    assert.match(m.text(), /Kind, programs and fees are unknown, so nothing can be scheduled yet\./);
    await m.fill('Reason · required', '[A reason long enough to send]');
    await assert.rejects(() => m.click('Schedule change'), /Disabled button/);
  } finally { await m.unmount(); }
  const cx = { ...REVIEW, kind: 'change', price: { ...REVIEW.price, currency_changes: true, difference_cents: null }, proposal: { ...REVIEW.proposal, currency: 'CHF' }, ending_dependents: null };
  m = await mount(fake({ lifecycle: { changeReview: async () => cx }, api: { review: async () => { throw new Error('lost'); } } }).api);
  try {
    await m.click('Schedule [Core Network] for next term…'); await m.flush();
    assert.match(m.text(), /Difference Different currencies · not compared/);
    assert.ok(byTest(m, 'schedule-grants-unreadable'), 'a failed offer review is Unreadable, not "no grants"');
    assert.match(m.text(), /Change ends no program/);
  } finally { await m.unmount(); }
});

test('L74B/L76: a Due row opens the L32 review; cancel posts the reason; an unknown cancel re-reads the list', async () => {
  // Mutations checked: Review and accept wired to cancel → no review sheet; the unknown cancel trusting the
  // failure → no second read.
  let reads = 0;
  const f = fake({ lifecycle: {
    changes: async () => { reads++; return { items: reads >= 2 ? [row({ status: 'cancelled', cancelled_by: 7, cancelled_at: 't', cancel_reason: 'r' })] : [row({ status: 'due' })] }; },
    cancelChange: async (l, c, body) => { f.calls.cancel.push({ c, body }); throw new Error('network lost'); },
  } });
  const m = await mount(f.api);
  try {
    assert.ok(byTest(m, 'next-term-due'));
    assert.match(m.text(), /A scheduled change is due\./);
    await m.click('Review and accept');
    assert.match(m.text(), /1 · Exactly what is offered/, 'the existing L32 review opens');
    await m.click('Cancel');
    await m.click('Cancel schedule…');
    assert.ok(byTest(m, 'cancel-sheet'));
    assert.match(m.text(), /The \[Core Network\] v1 offer stays offered/);
    await m.fill('Reason · required', '[Studio wants to stay on the full package]');
    await m.click('Cancel schedule'); await m.flush();
    assert.equal(f.calls.cancel.length, 1);
    assert.deepEqual(f.calls.cancel[0], { c: 'chg-1', body: { reason: '[Studio wants to stay on the full package]' } });
    assert.ok(reads >= 2, 'the list was read again');
    assert.match(m.text(), /Schedule cancelled \(confirmed by reading the list again\)/);
  } finally { await m.unmount(); }
});

test('L78: a lapsed row says it still holds the term’s place and offers Cancel', async () => {
  const m = await mount(fake({ lifecycle: { changes: async () => ({ items: [row({ status: 'lapsed', kind: 'renewal', to_offer_uid: 'off-gone' })] }) } }).api);
  try {
    assert.ok(byTest(m, 'next-term-lapsed-note'));
    assert.ok(buttons(m).includes('Cancel schedule…'));
    assert.match(m.text(), /One change per term: cancel the scheduled one first\./);
    assert.match(m.text(), /Offer off-gone/, 'an offer outside the list is named by its id, not guessed');
  } finally { await m.unmount(); }
});
