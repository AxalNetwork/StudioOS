/**
 * D10640 part 2 (#10640): the opportunity screens. Words and amounts for every state, the file an import reads, what a
 * reader's functions keep off the screen, a refresh that fails, access that ends, and a save whose answer was lost.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/customer_opportunities_10640.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { growOpportunitiesApi as oppApi } from '../src/lib/api/growOpportunities.js';
import CustomerOpportunities from '../src/pages/founder/CustomerOpportunities.jsx';
import { FORMS, IMPORT_MAX, importRows, minor, missing, stateLine, totalLine, typed } from '../src/pages/founder/customerOpportunityModel.js';

const h = React.createElement;
const D = { status: 'denied' };
const EDIT = { next_action: 'edit', scope: 'edit', deliverables: 'edit', collection: 'edit', renewal: 'edit', recovery: 'edit', review: 'edit' };
const STATES = { next_action: { status: 'recorded', text: 'Call', on: '2026-09-28', buyer_criterion: null, qualified_on: null }, scope: { status: 'signed', version: 1, price_cents: 1500000, currency: 'usd', on: '2026-09-11' },
  deliverables: { status: 'none' }, collection: { status: 'open', due_on: '2026-10-01', totals: [{ currency: 'usd', invoiced_cents: 300000, collected_cents: 0, refunded_cents: 0, late_cents: 0, late: 0 }] }, renewal: { status: 'none', due_on: null, recurring: null } };
const DETAIL = { uid: 'o1', account: 'Halden', title: 'Paid pilot', stage: 'customer', owner: { id: 1, name: 'Ada', on_team: true }, revision: 4, closed_on: null, duties: ['sales', 'finance'], access: EDIT, can_grant: false, states: STATES,
  proposals: [{ version: 1, state: 'signed', price_cents: 1500000, currency: 'usd', terms: 'Three', signed_on: '2026-09-11' }], deliverables: [], recoveries: [], decisions: [], reviews: [], grants: null, team: [],
  invoices: [{ uid: 'i1', reference: 'INV-1', label: 'Deposit', status: 'open', amount_cents: 300000, currency: 'usd', open_cents: 300000, net_cents: 0, days_late: 0, issued_on: '2026-09-01', due_on: '2026-10-01', events: [] }],
  parts: { proposals: 'read', deliverables: 'read', recoveries: 'read', invoices: 'read', decisions: 'read', reviews: 'read' }, read_at: '2026-10-20T10:00:00Z' };
const T = (x = {}) => ({ status: 'recorded', covers: 1, of: 1, count: 0, amounts: [], ...x });
const LIST = { items: [{ uid: 'o1', account: 'Halden', title: 'Paid pilot', stage: 'customer', owner: { name: 'Ada' }, access: EDIT, states: STATES }], total: 1, not_shared: 0, team: [], can_add: true, last_import: null, read_at: '2026-10-20T10:00:00Z',
  totals: { signed_scope: T({ count: 1, amounts: [{ currency: 'usd', cents: 1500000 }] }), collected: T(), late: T(), recurring: T(), renewals_due: T() } };
const failed = (status, message = 'no') => Object.assign(new Error(message), { status });

let close = null;
async function mount(t, stubs = {}) {
  await close?.(); t.mock.restoreAll();
  const calls = {}; const answers = { list: () => LIST, detail: () => DETAIL, ...stubs };
  for (const name of Object.keys(oppApi)) { calls[name] = []; t.mock.method(oppApi, name, async (...a) => { calls[name].push(a); if (!answers[name]) throw new Error(`unexpected ${name}`); return answers[name](...a); }); }
  const restore = installDocument(); document.getElementById ??= () => null; const el = document.createElement('div'); document.body.appendChild(el); const root = createRoot(el);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); });
  const draw = async (project = 41) => { await act(async () => root.render(h(MemoryRouter, null, h(CustomerOpportunities, { project })))); await settle(); };
  await draw();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(document.body).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const shut = async () => { if (close !== shut) return; close = null; await act(async () => root.unmount()); restore(); };
  close = shut; t.after(shut);
  return { calls, answers, draw, settle, has: (id) => !!by(id), text: (id) => txt(id ? by(id) : document.body).replace(/\s+/g, ' ').trim(),
    click: async (id) => { const n = by(id); assert.ok(n, `missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    type: async (id, value) => { await act(async () => pr(by(`opp-field-${id}`)).onChange({ target: { value } })); },
    submit: async (times = 1) => { const form = walk(document.body).find((n) => pr(n).onSubmit); await act(async () => { await Promise.all(Array.from({ length: times }, () => pr(form).onSubmit({ preventDefault() {} }))); }); await settle(); } };
}

test('every state has its own word, and scope, money and renewal never borrow from each other', () => {
  const say = (p, s) => { const l = stateLine(p, s); return `${l.glyph} ${l.word}${l.note ? ` | ${l.note}` : ''}`; };
  for (const p of ['next_action', 'scope', 'deliverables', 'collection', 'renewal']) assert.deepEqual([say(p, D), say(p, { status: 'unreadable' })], ['⊘ Not in your functions', '! Unavailable | This could not be read. It is not a zero.']);
  assert.equal(say('scope', STATES.scope), '✓ Signed v1 | $15,000 · 11 Sept 2026');
  assert.equal(say('scope', { status: 'sent', version: 2, on: null }), '↦ Sent v2');
  assert.equal(say('collection', STATES.collection), '○ Invoiced | 0 collected · due 1 Oct 2026'.replace('0 collected', '$0 collected'));
  const late = { status: 'late', totals: [{ currency: 'usd', collected_cents: 100, late_cents: 5000, late: 1 }, { currency: 'eur', collected_cents: 200, late_cents: 0, late: 0 }] };
  assert.equal(say('collection', late), '! Late $50 | $1 + €2 collected');
  assert.equal(say('collection', { ...late, status: 'held' }), '‖ On hold: disputed | $1 + €2 collected');
  const n = { total: 3, sent: 2, accepted: 1, disputed: 1, on: '2026-09-11' };
  assert.deepEqual(['disputed', 'partial', 'accepted', 'not_sent', 'none'].map((status) => say('deliverables', { status, ...n })), ['? 1 disputed | 2 of 3 sent · 1 accepted', '◐ 2 of 3 sent | 1 accepted', '✓ 1 of 3 accepted | 11 Sept 2026', '– 0 of 3 sent', '– None recorded']);
  assert.deepEqual(['none', 'not_recorded', 'decide_later', 'renew', 'not_renewing'].map((status) => say('renewal', { status, due_on: '2027-01-10', on: '2026-09-11', ends_on: '2027-09-11' })),
    ['– Not due', '○ Not recorded | Decision due 10 Jan 2027', '… Decide later | Decision due 10 Jan 2027', '✓ Renewed | 11 Sept 2026 · to 11 Sept 2027', '✕ Not renewing | 11 Sept 2026']);
});

test('a total says what it covers, and an unreadable or withheld one is never a zero', () => {
  assert.deepEqual(totalLine({ status: 'unreadable' }, 'late'), { value: null, note: 'Unavailable: a part of it could not be read.' });
  assert.deepEqual(totalLine(T({ covers: 0, of: 3 }), 'collected'), { value: null, note: 'Not in your functions.' });
  assert.deepEqual(totalLine(T({ covers: 2, of: 3, count: 1, amounts: [{ currency: 'usd', cents: 100 }, { currency: 'jpy', cents: 5 }] }), 'signed_scope'), { value: '$1 + ¥5', note: '1 signed proposal · not cash · covers 2 of 3 you can read' });
  assert.deepEqual(totalLine(T({ count: 2 }), 'renewals_due').value, '2');
});

test('an import reads six named columns and says why a file cannot be read', () => {
  assert.deepEqual(importRows('Company,Deal_Name,Phone,Next step,ID\n"Hal, den",Pilot,555,Call,7\n').rows, [{ account: 'Hal, den', title: 'Pilot', next_action: 'Call', source_ref: '7' }]);
  assert.match(importRows('').problem, /no rows/); assert.match(importRows('Account,Title\n').problem, /no rows/);
  assert.match(importRows('Account\nx').problem, /Name one column/); assert.match(importRows('Title\nx').problem, /Name one column/);
  assert.equal(importRows(`Account,Title\n${'a,b\n'.repeat(IMPORT_MAX)}`).rows.length, IMPORT_MAX);
  assert.match(importRows(`Account,Title\n${'a,b\n'.repeat(IMPORT_MAX + 1)}`).problem, /201 rows/);
});

test('money is whole minor units of its own currency, and a hidden field is neither asked for nor sent', () => {
  assert.deepEqual([minor('12,000.50', 'usd'), minor('700', 'JPY')], [1200050, 700]);
  for (const [text, code] of [['1.005', 'USD'], ['', 'USD'], ['-3', 'USD'], ['7.5', 'JPY']]) assert.throws(() => minor(text, code), (e) => e.typed && e.message.length > 5);
  const fields = FORMS.renewal.fields(DETAIL); const v = { decision: 'decide_later', next_decision_on: '2027-01-01', on: '2026-09-01', amount: '9', reason: 'old', currency: 'USD' };
  assert.equal(missing(fields, v), null); assert.equal(missing(fields, { ...v, decision: 'renew', amount: '' }).key, 'amount');
  assert.deepEqual(Object.keys(typed(fields, v)).sort(), ['decision', 'next_decision_on', 'note', 'on']);
  assert.deepEqual(FORMS.renewal.body({ decision: 'renew', amount: '12000', currency: 'USD', term_months: '12' }, { decisions: [{ step: 3 }] }), { decision: 'renew', currency: 'USD', term_months: 12, step: 4, amount_cents: 1200000 });
  const paidBack = FORMS.refunded.fields({ recoveries: [{ id: 5, remedy: 'refund', remedy_cents: 700, deliverable: 'Map' }, { id: 6, remedy: 'credit' }], invoices: [] }, { currency: 'usd' });
  assert.deepEqual([paidBack[0].start, paidBack[2].start, paidBack[2].options.length], ['7.00', '5', 2]);
  assert.equal(FORMS.refunded.fields({ recoveries: [{ id: 5, remedy: 'refund', remedy_cents: 700 }], invoices: [{ events: [{ recovery_id: 5 }] }] }, { currency: 'usd' }).length, 2, 'a refund already recorded is not offered again');
});

test('a payment pressed twice, or again after a lost answer, carries one event key; a refusal keeps the words', async (t) => {
  let n = 0;
  const m = await mount(t, { recordMoney: () => { n += 1; if (n === 1) throw failed(undefined, 'network'); if (n === 2) throw failed(409, 'That is more than this invoice still asks for.'); return { id: 1 }; } });
  await m.click('opp-open'); await m.click('opp-do-paid');
  await m.type('amount', '100'); await m.submit(2);
  assert.equal(m.calls.recordMoney.length, 1, 'two presses, one request');
  assert.match(m.text('opp-form-failed'), /could not be saved\. Your words are kept\./);
  assert.equal(m.has('opp-form-reload'), false);
  await m.submit(); assert.match(m.text('opp-form-failed'), /more than this invoice/);
  await m.click('opp-form-reload'); assert.equal(m.has('opp-form'), true);
  await m.submit(); assert.equal(m.has('opp-form'), false);
  const sent = m.calls.recordMoney.map((c) => c[3]);
  assert.deepEqual(m.calls.recordMoney[0].slice(0, 3), [41, 'o1', 'i1']);
  assert.ok(sent[0].event_key); assert.deepEqual(sent.map((b) => [b.kind, b.amount_cents, b.event_key]), Array(3).fill(['paid', 10000, sent[0].event_key]));
  await m.click('opp-do-paid'); await m.submit();
  assert.notEqual(m.calls.recordMoney[3][3].event_key, sent[0].event_key, 'another payment is another event');
});

test('a function that does not reach a part hides it and offers nothing on it', async (t) => {
  const access = { ...EDIT, next_action: 'read', scope: 'no_price', collection: null, renewal: null, recovery: 'read', review: null };
  const m = await mount(t, { detail: () => ({ ...DETAIL, access, invoices: null, decisions: null, states: { ...STATES, collection: D, renewal: D, scope: { status: 'signed', version: 1 } }, parts: { ...DETAIL.parts, invoices: 'denied', decisions: 'denied' } }) });
  await m.click('opp-open');
  for (const id of ['next', 'proposal', 'invoice', 'paid', 'renewal', 'owner', 'lost']) assert.equal(m.has(`opp-do-${id}`), false, id);
  assert.equal(m.has('opp-do-deliverable'), true); assert.equal(m.has('opp-functions-section'), false);
  assert.match(m.text('opp-collection-section'), /Not in your functions on this opportunity/);
  assert.doesNotMatch(m.text('opp-collection-section'), /No invoice|\$/); assert.match(m.text('opp-renewal-section'), /Not in your functions/);
});

test('someone who may only read sees the record with nothing to press, and an empty form is not sent', async (t) => {
  let m = await mount(t, { detail: () => ({ ...DETAIL, access: Object.fromEntries(Object.keys(EDIT).map((k) => [k, k === 'review' ? null : 'read'])) }) });
  await m.click('opp-open');
  for (const id of ['next', 'proposal', 'deliverable', 'invoice', 'paid', 'voided', 'renewal']) assert.equal(m.has(`opp-do-${id}`), false, id);
  assert.match(m.text('opp-collection-section'), /INV-1 · ○ Open/);
  m = await mount(t); await m.click('opp-open'); await m.click('opp-do-deliverable'); await m.submit();
  assert.match(m.text('opp-form-failed'), /Fill in Deliverable\./); assert.equal(m.calls.addDeliverable.length, 0);
});

test('an unreadable store says so with a retry, beside the parts that were read', async (t) => {
  const m = await mount(t, { detail: () => ({ ...DETAIL, invoices: null, states: { ...STATES, collection: { status: 'unreadable' } }, parts: { ...DETAIL.parts, invoices: 'unreadable' } }) });
  await m.click('opp-open');
  assert.match(m.text('opp-collection-section'), /Unavailable/); assert.doesNotMatch(m.text('opp-collection-section'), /No invoice/);
  assert.equal(m.has('opp-do-invoice'), false); assert.match(m.text('opp-scope-section'), /\$15,000/);
});

test('a refresh that fails keeps the last reading marked old; access that ended takes it off the screen', async (t) => {
  let next = () => DETAIL;
  const m = await mount(t, { detail: () => next(), change: () => ({}) });
  await m.click('opp-open'); await m.click('opp-do-next');
  next = () => { throw failed(500); }; await m.submit();
  assert.deepEqual(m.calls.change[0][2].revision, 4);
  assert.match(m.text('opp-stale'), /may be out of date/); assert.match(m.text('opp-scope-section'), /\$15,000/);
  next = () => { throw failed(404); }; await m.click('opp-do-next'); await m.submit();
  assert.doesNotMatch(m.text(), /15,000/); assert.match(m.text('opp-detail'), /no longer shared with you/);
  m.answers.list = () => { throw failed(500); }; await m.click('opp-back'); await m.draw(42);
  assert.doesNotMatch(m.text(), /Halden/, 'another venture never shows this one'); assert.match(m.text(), /Unavailable/); assert.equal(m.has('opp-empty'), false);
});

test('an empty list says it is empty; one with unshared records says that, and a reader is offered no import', async (t) => {
  const none = { ...LIST, items: [], total: 0 };
  let m = await mount(t, { list: () => none }); assert.match(m.text('opp-empty'), /No opportunity is recorded yet\. Add one/); assert.equal(m.has('opp-totals'), false);
  m = await mount(t, { list: () => ({ ...none, not_shared: 2, can_add: false }) });
  assert.match(m.text('opp-not-shared'), /2 more are not shared/); assert.equal(m.text('opp-empty'), 'None is shared with you.'); assert.deepEqual([m.has('opp-file'), m.has('opp-add')], [false, false]);
});
