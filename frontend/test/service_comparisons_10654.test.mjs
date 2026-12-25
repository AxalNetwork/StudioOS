/**
 * D10654 part 3 (#10654): the service comparison screens: the wording of verdicts and faults, the form's body, and the
 * mounted list, comparison, decision, preview and commercial record. The figures come from the Worker's own calculation
 * (`serviceQualification.ts`), not from a copy of it here. Every firm, buyer, person and amount is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/service_comparisons_10654.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument, mountContracts } from './_contracts_dom.mjs';
import { atCaseCounts, buyerPreview, evaluate } from '../../cloudflare-worker/src/services/serviceQualification.ts';
import QualifySection from '../src/pages/partner/offers/QualifySection.jsx';
import ComparisonView from '../src/pages/partner/offers/ComparisonView.jsx';
import ComparisonForm from '../src/pages/partner/offers/ComparisonForm.jsx';
import { LinkSaleForm } from '../src/pages/partner/offers/SaleForms.jsx';
import CommercialRecord from '../src/pages/partner/delivery/CommercialRecord.jsx';
import { blankDraft, bodyFrom, draftFrom, faultText, formulaText, refusalText, requestIds, verdictOf, withCurrency } from '../src/pages/partner/offers/qualifyModel.js';

const DAY = '2026-10-28', COST_MARK = 'PRIVATE_COST_MARK';
const usd = (cents, over = {}) => ({ cents, currency: cents === null ? null : 'USD', source: 'Interview', date: DAY, ...over });
const hrs = (hours, over = {}) => ({ hours, source: 'Interview', date: DAY, ...over });
const scope = (over = {}) => ({ baseline_hours: hrs(10), setup_hours: hrs(24), external_cash_now: usd(15000), external_cash_assisted: usd(0), one_time_cash: usd(120000),
  retained: [{ step: 'Read the draft', who: 'Finance lead', ...hrs(2) }, { step: 'Sign off', who: null, ...hrs(1) }], ...over });
const lines = (c = [22000, 6000, 2500, 4000, 3500]) => ({ delivery: usd(c[0], { source: COST_MARK }), acquisition_losses: usd(c[1]), infrastructure: usd(c[2]), support: usd(c[3]), follow_up: usd(c[4]) });
const inputs = (over = {}) => ({ case_count: { cases: 12, window: '12 months', source: 'Interview', date: DAY }, hourly_value: usd(9000), full: scope(), narrow: null,
  second_purchase: { criterion: 'At least 4 h released per case.', hours_per_case: 4, cases: 10 }, ...over });

function view(over = {}, i = inputs(), costs = { full: lines(), narrow: null }) {
  return { uid: 'c1', service_name: '[Board-pack review]', buyer_name: '[Client A]', latest_version: 2, version: 2, versions: [{ version: 2, saved_at: '2026-11-02 14:20:00', state: 'open' }, { version: 1, saved_at: '2026-10-27 09:00:00', state: 'open' }],
    currency: 'USD', saved_at: '2026-11-02 14:20:00', saved_by: '[Seller]', inputs: i, costs, evaluation: evaluate(i, costs, 'USD'), at_case_counts: i.case_count.cases > 0 ? atCaseCounts(i, costs, 'USD', [4, 8, 10, 12, 16]) : [],
    state: 'open', approver: null, price_cents: null, you_approve: false, history: [], commercial: null, ...over };
}
const preview = (v) => ({ service_name: v.service_name, buyer_name: v.buyer_name, version: v.version, saved_at: v.saved_at, currency: v.currency, scope_label: null, ...buyerPreview(v.inputs, v.inputs.full, v.evaluation.figures), price: { per_case_cents: 48000, total_cents: 576000, approved: false } });
const refused = (status, error, message) => Object.assign(new Error(message), { status, data: { error, message } });

const h = React.createElement;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
/** One page at a time: the synthetic document is global, so a second mount closes the first. */
let close = null;
async function mount(t, element) {
  if (close) await close();
  const m = await mountContracts(element, '/offers/testing');
  close = async () => { close = null; await m.unmount(); };
  t.after(() => close?.());
  await m.flush();
  const named = (label) => m.nodes().find((n) => n.tagName === 'INPUT' && m.props(n)?.['aria-label'] === label || n.tagName === 'BUTTON' && m.props(n)?.['aria-label'] === label);
  return { ...m,
    part: (id) => { const n = m.nodes().find((x) => m.props(x)?.['data-testid'] === id); return n ? textOf(n) : null; },
    parts: (id) => m.nodes().filter((x) => m.props(x)?.['data-testid'] === id).map(textOf),
    alert: () => m.nodes().filter((n) => m.props(n)?.role === 'alert').map(textOf).join(' '),
    press: async (label) => { await act(async () => { m.props(named(label)).onClick({}); }); },
    submit: async () => { const f = m.nodes().find((n) => n.tagName === 'FORM'); await act(async () => { await m.props(f).onSubmit({ preventDefault() {} }); }); await m.flush(); } };
}

/* ------------------------------------------------------------------ the model */

test('each verdict has its own mark and words, and a withheld one counts what is missing', () => {
  assert.deepEqual(verdictOf({ verdict: 'overlap', room: { from_cents: 38000, to_cents: 50000 } }, 'USD'), { mark: '✓', word: 'Overlap', tone: 'ok', detail: '$380–$500' });
  assert.deepEqual([verdictOf({ verdict: 'narrow_scope', scope_label: '[3 of 5 steps]' }, 'USD').word, verdictOf({ verdict: 'narrow_scope', scope_label: '[3 of 5 steps]' }, 'USD').detail], ['Narrow scope', '[3 of 5 steps]']);
  assert.equal(verdictOf({ verdict: 'no_viable_overlap' }, 'USD').word, 'No viable overlap');
  assert.equal(verdictOf({ verdict: 'no_recommendation', faults: 1 }, 'USD').detail, '1 input');
  assert.equal(verdictOf({ verdict: 'no_recommendation', faults: [{}, {}] }, 'USD').detail, '2 inputs');
  assert.equal(verdictOf({ verdict: 'something_new' }, 'USD').word, 'No recommendation', 'a verdict this build does not know is never read as a price');
});

test('every fault the Worker can name has a name, a state and a fix', () => {
  const at = (field, problem, over = {}) => faultText({ scope: 'full', field, problem, ...over }, 'USD');
  assert.deepEqual([at('case_count', 'zero').name, at('case_count', 'zero').state], ['Cases (N)', 'Zero']);
  assert.match(at('external_cash_now', 'currency', { currency: 'EUR' }).fix, /in EUR; the comparison is in USD.*doesn’t convert/);
  assert.equal(at('one_time_cash', 'not_recorded').state, 'Not recorded');
  assert.equal(at('retained: Sign off', 'source_missing').name, 'Review step “Sign off”');
  assert.equal(at('support', 'date_missing', { scope: 'narrow' }).name, 'Support (smaller scope)');
});

test('the formula is written with this version’s own numbers', () => {
  const v = view();
  assert.equal(formulaText(v.inputs, v.inputs.full, v.evaluation.figures, 'USD'), '$90 × (10 h − 3 h − 24 h ÷ 12) + $150 − $1,200 ÷ 12');
});

test('a saved version goes through the form and comes back the same', () => {
  const v = view({}, inputs({ narrow: { ...scope({ setup_hours: hrs(0) }), label: 'Numbers only' } }), { full: lines(), narrow: lines([100, 0, 0, 0, 1]) });
  const { body, errors } = bodyFrom(draftFrom(v));
  assert.deepEqual(errors, {});
  assert.deepEqual(body.inputs, v.inputs);
  assert.deepEqual(body.costs, v.costs);
});

test('a blank is sent as null and a zero as zero, and neither stops the save', () => {
  const d = { ...blankDraft(), service_name: 'S', buyer_name: 'B' };
  d.scope = { ...d.scope, one_time_cash: { ...d.scope.one_time_cash, amount: '0' } };
  const { body, errors } = bodyFrom(d);
  assert.deepEqual(errors, {});
  assert.deepEqual([body.inputs.full.one_time_cash.cents, body.inputs.full.one_time_cash.currency], [0, 'USD']);
  assert.deepEqual([body.inputs.full.external_cash_now.cents, body.inputs.full.external_cash_now.currency, body.inputs.case_count.cases, body.inputs.full.setup_hours.hours], [null, null, null, null]);
  assert.deepEqual([body.inputs.full.retained, body.inputs.second_purchase, body.costs.narrow], [[], null, null]);
});

test('what cannot be read is refused by field, never guessed', () => {
  const d = blankDraft();
  d.case_count = { ...d.case_count, cases: '-2' };
  d.hourly_value = { ...d.hourly_value, amount: '1.234,5' };
  d.scope = { ...d.scope, setup_hours: { ...d.scope.setup_hours, hours: 'two' }, retained: [{ step: '', who: '', hours: '2', source: '', date: '' }] };
  d.second = { criterion: '', hours_per_case: '4', cases: '0' };
  assert.deepEqual(Object.keys(bodyFrom(d).errors).sort(), ['buyer_name', 'case_count', 'hourly_value', 'scope.retained.0', 'scope.setup_hours', 'second.cases', 'second.criterion', 'service_name']);
});

test('changing the currency moves the amounts that were in the old one and leaves a third alone', () => {
  const d = draftFrom(view({}, inputs({ full: scope({ external_cash_now: usd(28000, { currency: 'EUR' }) }) })));
  const g = withCurrency(d, 'GBP');
  assert.deepEqual([g.currency, g.hourly_value.currency, g.scope.one_time_cash.currency, g.costs.support.currency, g.scope.external_cash_now.currency], ['GBP', 'GBP', 'GBP', 'GBP', 'EUR']);
  assert.equal(g.scope.one_time_cash.amount, d.scope.one_time_cash.amount, 'nothing is converted');
});

test('a retry of one decision keeps its request id, and a changed one gets another', () => {
  let n = 0;
  const id = requestIds(() => `id-${++n}`);
  assert.deepEqual([id({ a: 1 }), id({ a: 1 }), id({ a: 2 }), id({ a: 1 })], ['id-1', 'id-1', 'id-2', 'id-3']);
});

test('only a listed refusal’s own sentence is shown', () => {
  assert.equal(refusalText(refused(409, 'comparison_changed', 'It changed.')), 'It changed.');
  for (const code of ['pilot_cancelled', 'more_than_pilot']) assert.equal(refusalText(refused(409, code, 'Why not.')), 'Why not.', code);
  assert.equal(refusalText(refused(500, 'internal', 'SQLITE stack')), null);
});

/* ------------------------------------------------------------------ the list */

const row = (over = {}) => ({ uid: 'c1', service_name: '[Board-pack review]', buyer_name: '[Client A]', version: 2, currency: 'USD', cases: 12, verdict: 'overlap', faults: 0, scope_label: null, ceiling_cents: 50000, full_cost_cents: 38000,
  room: { from_cents: 38000, to_cents: 50000 }, saved_at: '2026-11-02 14:20:00', state: 'open', awaiting_you: false, ...over });

test('the list: figures, a withheld verdict with no figure, and a request that waits for the reader', async (t) => {
  const list = [row(), row({ uid: 'c2', service_name: '[Pitch day]', verdict: 'no_recommendation', faults: 3, cases: 0, ceiling_cents: null, full_cost_cents: null, room: null }), row({ uid: 'c3', state: 'requested', awaiting_you: true })];
  const m = await mount(t, h(QualifySection, { api: { list: async () => ({ comparisons: list, truncated: false }) }, onOpen() {} }));
  const [first, blocked, mine] = m.parts('qualify-row');
  assert.match(first, /\$500.*\$380.*Overlap · \$380–\$500.*Nov 2, 2026.*Open/s);
  assert.match(blocked, /No recommendation · 3 inputs/);
  assert.match(blocked, /Fix inputs/);
  assert.doesNotMatch(blocked, /\$/, 'no figure, not even $0');
  assert.match(mine, /Waiting for your approval.*Answer request/s);
});

test('none yet and unreadable are different, and Retry reads again', async (t) => {
  let fail = true;
  const m = await mount(t, h(QualifySection, { api: { list: async () => { if (fail) throw refused(500, 'internal', 'SQLITE stack'); return { comparisons: [], truncated: false }; } }, onOpen() {} }));
  assert.match(m.text(), /not the same as having none/);
  assert.doesNotMatch(m.text(), /No comparisons yet|SQLITE/);
  fail = false;
  await m.click('Retry'); await m.flush();
  assert.match(m.part('qualify-empty'), /No comparisons yet/);
});

test('an account with no firm sees nothing here; the programmes below say why', async (t) => {
  const m = await mount(t, h(QualifySection, { api: { list: async () => { throw refused(400, 'no_partner', 'No partner profile attached to your account'); } }, onOpen() {} }));
  assert.equal(m.text(), '');
});

/* ------------------------------------------------------------------ one comparison */

const open = (t, api, props = {}) => mount(t, h(ComparisonView, { api: { approvers: async () => ({ approvers: [{ id: 7, name: '[Approver]' }] }), ...api }, uid: 'c1', version: null, step: null, go() {}, ...props }));

test('the comparison keeps time and cash apart and states the ceiling, the cost and the room', async (t) => {
  const m = await open(t, { get: async () => view() });
  assert.match(m.part('qualify-ceiling'), /= \$500 per case.*Hours released · time5 hper case · 60 h over 12 cases.*Cash savings · money\$50.*Buyer ceiling\$500/s);
  assert.match(m.part('qualify-costs'), /Private to your firm.*Full cost\$380/s);
  assert.match(m.part('qualify-verdict-card'), /Verdict at N = 12.*Overlap · \$380–\$500.*Room to price: \$380–\$500 per case/s);
  assert.equal(m.part('qualify-blocked'), null);
});

test('with an input at fault there is no figure, verdict or decision, and each fault is named', async (t) => {
  const i = inputs({ case_count: { cases: 0, window: null, source: 'a', date: DAY }, full: scope({ one_time_cash: usd(null), external_cash_now: usd(28000, { currency: 'EUR' }) }) });
  const m = await open(t, { get: async () => view({}, i) });
  assert.match(m.part('qualify-blocked'), /No price recommendation3 inputs stop.*Cases \(N\): Zero.*External cash per case today: Two currencies.*One-time cash cost: Not recorded/s);
  for (const id of ['qualify-ceiling', 'qualify-cases', 'qualify-verdict-card']) assert.equal(m.part(id), null, id);
  assert.match(m.part('qualify-costs'), /Full cost—/);
  assert.match(m.text(), /280.*EUR/, 'the foreign amount keeps its own currency');
});

test('the case stepper asks the Worker for a count it has no answer for, and never goes below one', async (t) => {
  const calls = [];
  const v = view();
  const m = await open(t, { get: async (_uid, o) => { calls.push(o); return o.cases ? view({ at_case_counts: atCaseCounts(v.inputs, v.costs, 'USD', [4, 8, 10, 12, 13, 16]) }) : v; } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await m.press('More cases');
  assert.match(m.part('qualify-cases'), /Working it out/);
  await act(async () => { t.mock.timers.tick(300); });
  assert.deepEqual(calls[1], { version: 2, cases: 13 });
  assert.match(m.part('qualify-cases'), /At 13 cases: buyer ceiling \$/);
  await m.fill('Cases (N)', '4');
  assert.match(m.part('qualify-cases'), /At 4 cases: buyer ceiling −\$60 per case, 1 h released. No viable overlap/);
  await act(async () => { t.mock.timers.tick(300); });
  assert.equal(calls.length, 2, 'a count already worked out is not asked for again');
  await m.fill('Cases (N)', '1'); await m.press('Fewer cases');
  assert.doesNotMatch(m.part('qualify-cases'), /whole number of 1 or more/);
  await m.fill('Cases (N)', '0');
  assert.match(m.part('qualify-cases'), /Enter a whole number of 1 or more/);
});

const small = (setup = 0) => [inputs({ full: scope({ baseline_hours: hrs(6) }), narrow: { ...scope({ setup_hours: hrs(setup), one_time_cash: usd(0) }), label: 'Numbers only' } }), { full: lines(), narrow: lines([10000, 0, 0, 0, 0]) }];

test('for a narrow scope the case counts show the smaller scope by name, with its own ceiling', async (t) => {
  const m = await open(t, { get: async () => view({}, ...small()) });
  await m.fill('Cases (N)', '4');
  assert.match(m.part('qualify-cases'), /At 4 cases: buyer ceiling \$780 per case, 7 h released. Narrow scope, Numbers only · \$100–\$780\./);
  assert.match(m.part('qualify-cases'), /47 h\$780◐ Narrow scope · Numbers only/);
  assert.doesNotMatch(m.part('qualify-cases'), /−\$/, 'the full scope\'s loss is not shown beside this verdict');
});

test('a case count with no recommendation says so, with a dash for each figure', async (t) => {
  // The full scope works at 12 cases and not at 4, where the unfinished smaller scope would be needed.
  const [{ narrow }, costs] = small(null);
  const m = await open(t, { get: async () => view({}, inputs({ narrow }), costs) });
  await m.fill('Cases (N)', '4');
  assert.match(m.part('qualify-cases'), /At 4 cases: no recommendation. Finish the smaller scope’s inputs\./);
  assert.match(m.part('qualify-cases'), /4—Not worked out—Not worked out⊘ No recommendation/);
  assert.match(m.part('qualify-cases'), /12 · saved5 h\$500✓ Overlap/);
});

test('a request for approval needs a price inside the room and a colleague, and goes out once', async (t) => {
  const sent = [];
  const m = await open(t, { get: async () => view(), decide: async (_u, b) => { sent.push(b); if (sent.length === 1) throw refused(500, 'internal', 'x'); return view({ state: 'requested', price_cents: 48000, approver: '[Approver]' }); } }, { step: 'decide' });
  await m.fill('Proposed price per case (USD)', '500.01');
  await m.submit();
  assert.match(m.part('qualify-decision'), /Choose a price inside the room, \$380–\$500.*Choose who approves/s);
  assert.equal(sent.length, 0);
  await m.fill('Proposed price per case (USD)', '480'); await m.fill('Approver', '7');
  assert.doesNotMatch(m.part('qualify-decision'), /Choose a price inside|Choose who approves/, 'a corrected field stops saying it is wrong');
  await m.submit();
  assert.match(m.alert(), /Not saved.*Your entries are kept/);
  await m.submit();
  assert.deepEqual([sent[0].action, sent[0].version, sent[0].price_cents, sent[0].approver_user_id], ['request', 2, 48000, 7]);
  assert.equal(sent[1].request_id, sent[0].request_id, 'the retry is the same request');
  assert.match(m.part('qualify-decision'), /Approval requested from \[Approver\] at \$480.*locked/s);
});

test('only the named approver is offered the answer, and refusing needs a reason', async (t) => {
  const waiting = { state: 'requested', price_cents: 48000, approver: '[Approver]' };
  const theirs = await open(t, { get: async () => view(waiting) }, { step: 'decide' });
  assert.equal(theirs.part('qualify-answer'), null);
  assert.match(theirs.part('qualify-decision'), /Withdraw request/);
  const sent = [];
  const mine = await open(t, { get: async () => view({ ...waiting, you_approve: true }), decide: async (_u, b) => { sent.push(b); return view({ state: 'approved', price_cents: 48000 }); } }, { step: 'decide' });
  await mine.click('Do not approve');
  assert.match(mine.part('qualify-answer'), /Say why/);
  assert.equal(sent.length, 0);
  await mine.click('Approve $480'); await mine.flush();
  assert.equal(sent[0].action, 'approve');
  assert.match(mine.part('qualify-decision'), /Approved at \$480.*not the buyer’s acceptance, and nothing has been sent/s);
});

test('a decision on a version that has moved says so and offers the current one', async (t) => {
  const m = await open(t, { get: async () => view(), decide: async () => { throw refused(409, 'comparison_changed', 'This comparison changed since you opened it.'); } }, { step: 'decide' });
  await m.fill('Proposed price per case (USD)', '480'); await m.fill('Approver', '7');
  await m.submit();
  assert.match(m.alert(), /changed since you opened it/);
  assert.ok(m.nodes().some((n) => n.tagName === 'BUTTON' && textOf(n) === 'Load the current version'));
});

test('no approval is offered without a room, on an earlier version, or in a firm of one', async (t) => {
  const none = await open(t, { get: async () => view({}, inputs(), { full: lines([90000, 0, 0, 0, 0]), narrow: null }) }, { step: 'decide' });
  assert.match(none.part('qualify-decision'), /Not available: this version has no price that suits both sides/);
  const old = await open(t, { get: async () => view({ version: 1 }) }, { step: 'decide', version: 1 });
  assert.match(old.part('qualify-decision'), /Decisions are made on v2/);
  assert.doesNotMatch(old.part('qualify-decision'), /Request approval|Revise scope/);
  const alone = await open(t, { get: async () => view(), approvers: async () => ({ approvers: [] }) }, { step: 'decide' });
  assert.match(alone.part('qualify-decision'), /no other active member/);
});

test('a blocked choice keeps its place in the tab order, reads its reason and cannot be chosen', async (t) => {
  const m = await open(t, { get: async () => view({}, inputs(), { full: lines([90000, 0, 0, 0, 0]), narrow: null }) }, { step: 'decide' });
  const radio = (value) => m.props(m.nodes().find((n) => n.tagName === 'INPUT' && m.props(n)?.value === value));
  const ask = radio('request');
  assert.deepEqual([ask['aria-disabled'], ask.disabled, ask.checked], [true, undefined, false]);
  assert.match(textOf(m.nodes().find((n) => m.props(n)?.id === ask['aria-describedby'])), /^Not available: this version has no price/);
  await act(async () => { ask.onChange({}); });
  assert.deepEqual([radio('request').checked, radio('decline').checked, radio('decline')['aria-disabled']], [false, true, undefined]);
});

test('focus goes to the new panel when the pressed control is gone, and nowhere on the first read', async (t) => {
  if (close) await close();
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div'); document.body.appendChild(container);
  document.activeElement = document.body;
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const button = (label) => nodes().find((n) => n.tagName === 'BUTTON' && textOf(n) === label);
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const waiting = { state: 'requested', price_cents: 48000, approver: '[Approver]' };
  const api = { get: async () => view(waiting), approvers: async () => ({ approvers: [] }), decide: async () => view() };
  const draw = (step) => act(async () => { root.render(h(MemoryRouter, null, h(ComparisonView, { api, uid: 'c1', version: null, step, go() {} }))); });
  const focused = () => (document.activeElement === document.body ? 'body' : textOf(document.activeElement));
  await draw(null); await settle();
  assert.equal(focused(), 'body', 'opening the page moves nothing');
  button('Decide on this version').focus();
  await draw('decide');
  assert.equal(focused(), 'Decision on v2');
  button('Withdraw request').focus();
  await act(async () => { propsOf(button('Withdraw request')).onClick({}); }); await settle();
  assert.equal(focused(), 'Decision on v2', 'the panel was drawn again');
  assert.equal(document.activeElement.isConnected, true);
  button('Buyer preview').focus();
  await draw(null);
  assert.equal(focused(), 'Buyer preview', 'a control that is still there keeps the focus');
  await draw('decide');
  button('Request approval').focus();
  await draw(null);
  assert.equal(focused(), '[Board-pack review] for [Client A]');
});

/** The commercial part of a version's own page. */
const sold = (over = {}, pilot = {}) => ({ state: 'approved', price_cents: 48000, commercial: { version: 2, signed_pilot: { state: 'signed', at: '2026-11-06 09:00:00', ...pilot }, replaced_pilots: [], ...over } });
const has = (m, label) => m.nodes().some((n) => n.tagName === 'BUTTON' && textOf(n) === label);

test('a cancelled pilot says so in the version record, and a new one can be recorded', async (t) => {
  const live = await open(t, { get: async () => view(sold()) }, { step: 'decide' });
  assert.match(live.part('qualify-record'), /Signed pilot Nov 6, 2026(?! Cancelled)/);
  assert.equal(has(live, 'Record the signed pilot'), false);
  const gone = await open(t, { get: async () => view(sold({}, { state: 'cancelled' })) }, { step: 'decide' });
  assert.match(gone.part('qualify-record'), /Signed pilot Nov 6, 2026 Cancelled/);
  assert.equal(has(gone, 'Record the signed pilot'), true);
  const replaced = await open(t, { get: async () => view(sold({ replaced_pilots: [{ version: 2, at: '2026-11-06 09:00:00' }, { version: 1, at: '2026-10-30 09:00:00' }] }, { at: '2026-12-01 09:00:00' })) }, { step: 'decide' });
  assert.match(replaced.part('qualify-record'), /Signed pilot Nov 6, 2026 CancelledSigned pilot Dec 1, 2026(?! Cancelled)/);
  assert.doesNotMatch(replaced.part('qualify-record'), /Oct 30/, 'a pilot of another version is not this one\'s');
});

test('the buyer preview draws the preview read alone: no cost, margin, verdict or ceiling', async (t) => {
  const v = view();
  const m = await open(t, { get: async () => v, preview: async () => preview(v) }, { step: 'preview' });
  const text = m.part('qualify-preview');
  assert.match(text, /Released per case60 h over 12 cases5 h/);
  assert.match(text, /\$480 per case · 12 cases · \$5,760 in all Awaiting approval/);
  for (const secret of [COST_MARK, '$380', '$500', 'Overlap', '$220']) assert.ok(!text.includes(secret), secret);
});

test('a version of another firm, or none, is not shown as an error to retry', async (t) => {
  const m = await open(t, { get: async () => { throw refused(404, 'comparison_not_found', 'x'); } });
  assert.match(m.alert(), /not in your firm’s records/);
});

/* ------------------------------------------------------------------ the form */

test('a failed save keeps every entry, and the retry sends the version it was based on', async (t) => {
  const sent = [];
  let saved = null;
  const m = await mount(t, h(ComparisonForm, { view: view(), only: 'second', api: { saveVersion: async (uid, b) => { sent.push([uid, b]); if (sent.length === 1) throw refused(503, 'internal', 'x'); return view({ version: 3 }); } }, onSaved: (v) => { saved = v; }, onCancel() {} }));
  await m.fill('What would justify a second purchase', 'Six hours a case.');
  await m.submit();
  assert.match(m.part('qualify-not-saved'), /Not saved.*Everything you typed is still here/);
  await m.submit();
  assert.deepEqual([sent[1][0], sent[1][1].expected_version, sent[1][1].inputs.second_purchase.criterion], ['c1', 2, 'Six hours a case.']);
  assert.deepEqual(sent[1][1].costs, view().costs, 'the short dialog changes nothing else');
  assert.equal('service_name' in sent[1][1], false);
  assert.equal(saved.version, 3);
});

test('the full form does not send while a field cannot be read', async (t) => {
  const sent = [];
  const m = await mount(t, h(ComparisonForm, { api: { create: async (b) => { sent.push(b); return view(); } }, onSaved() {}, onCancel() {} }));
  await m.submit();
  assert.match(m.alert(), /2 fields need another look/);
  assert.equal(sent.length, 0);
  await m.fill('Service', 'S'); await m.fill('Buyer', 'B');
  await m.submit();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].inputs.case_count.cases, null);
});

test('a retried create is the same request, and a changed one is another', async (t) => {
  const sent = [];
  const m = await mount(t, h(ComparisonForm, { api: { create: async (b) => { sent.push(b); throw refused(503, 'internal', 'x'); } }, onSaved() {}, onCancel() {} }));
  await m.fill('Service', 'S'); await m.fill('Buyer', 'B');
  await m.submit(); await m.submit();
  await m.fill('Buyer', 'C');
  await m.submit();
  assert.match(sent[0].request_id, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual([sent[1].request_id === sent[0].request_id, sent[2].request_id === sent[0].request_id], [true, false]);
});

test('a saved comparison moved to another currency warns that the numbers did not change', async (t) => {
  const m = await mount(t, h(ComparisonForm, { view: view(), api: {}, onSaved() {}, onCancel() {} }));
  assert.doesNotMatch(m.text(), /now read as/);
  await m.fill('Currency of this comparison', 'EUR');
  assert.match(m.text(), /amounts saved in USD now read as EUR, with the same numbers, sources and dates. Check each one/);
  const fresh = await mount(t, h(ComparisonForm, { api: {}, onSaved() {}, onCancel() {} }));
  await fresh.fill('Currency of this comparison', 'EUR');
  assert.doesNotMatch(fresh.text(), /now read as/, 'a new form has saved nothing yet');
});

/* ------------------------------------------------------------------ the commercial record */

const none = { state: 'not_recorded' };
const record = (over = {}) => ({ uid: 'c1', service_name: '[Board-pack review]', buyer_name: '[Client A]', engagement_id: 9, version: 2, currency: 'USD',
  signed_pilot: { state: 'signed', at: '2026-11-06 09:00:00', client: '[Client A]', total_cents: 576000, currency: 'USD', cases: 12, approved_per_case_cents: 48000, approved_total_cents: 576000, differs_from_approved: false },
  replaced_pilots: [], delivered_work: none, collected_cash: none, repeat_purchase: none, recurring_from: null,
  second_purchase: { criterion: 'At least 4 h released per case.', target: { hours: 4, cases: 10 }, measured: null, met: null, cases_to_go: 10 }, buyer_acceptance: none, ...over });
const records = (t, r) => mount(t, h(CommercialRecord, { api: { commercial: async () => ({ records: r ? [r] : [], truncated: false }) } }));

test('a signed pilot is not delivered work, cash, a repeat purchase or recurring revenue', async (t) => {
  const m = await records(t, record());
  assert.match(m.part('commercial-signed'), /\$5,760SignedSigned Nov 6, 2026 · \[Client A\]Approved: 12 cases × \$480 = \$5,760. The signed amount is the same/);
  for (const id of ['commercial-delivered', 'commercial-cash', 'commercial-repeat']) { assert.match(m.part(id), /Not recorded/, id); assert.doesNotMatch(m.part(id), /\$|\b0\b/, id); }
  assert.match(m.text(), /A pilot is not recurring revenue/);
});

test('the signed amount is the engagement\'s, with the approved price beside it and any difference said', async (t) => {
  const signed = (over) => record({ signed_pilot: { ...record().signed_pilot, ...over } });
  const m = await records(t, signed({ total_cents: 300000, differs_from_approved: true }));
  assert.match(m.part('commercial-signed'), /Signed pilot\$3,000Signed.*Approved: 12 cases × \$480 = \$5,760. The signed amount is different/);
  const eur = await records(t, { ...signed({ total_cents: 300000, differs_from_approved: null }), currency: 'EUR' });
  assert.match(eur.part('commercial-signed'), /Signed pilot\$3,000Signed.*Approved: 12 cases × €480 = €5,760. In another currency, so not compared/);
});

test('a voided invoice is not "no invoice", and a cancelled pilot is not waiting for a second purchase', async (t) => {
  const m = await records(t, record({ collected_cash: { state: 'void' }, signed_pilot: { ...record().signed_pilot, state: 'cancelled' } }));
  assert.match(m.part('commercial-cash'), /Not recorded.*The invoice was voided/);
  assert.doesNotMatch(m.part('commercial-cash'), /No invoice|\$/);
  assert.match(m.part('commercial-repeat'), /The pilot was cancelled, so no purchase repeats it/);
  assert.match((await records(t, record())).part('commercial-cash'), /No invoice on this engagement/);
});

test('a repeat purchase says which version it is recorded against', async (t) => {
  const m = await mount(t, h(LinkSaleForm, { api: {}, uid: 'c1', version: 3, kind: 'repeat', readBoard: async () => ({ items: [{ engagement_id: 4, client: '[Client A]' }] }), onDone() {}, onCancel() {} }));
  assert.match(m.text(), /It is recorded against v3 of the comparison/);
});

test('each record moves alone: work under way, an unpaid invoice, then a repeat purchase', async (t) => {
  const m = await records(t, record({ delivered_work: { state: 'in_progress', at: null, cases_delivered: 8, cases: 12, as_of: '2026-12-16', source: 'Client log' },
    collected_cash: { state: 'outstanding', cents: 0, outstanding_cents: 576000, currency: 'USD', at: null },
    second_purchase: { criterion: 'X', target: { hours: 4, cases: 10 }, measured: { cases: 8, hours_per_case: 4.6 }, met: false, cases_to_go: 2 } }));
  assert.match(m.part('commercial-delivered'), /8 of 12 casesIn progressAs of Dec 16, 2026 · Client log/);
  assert.match(m.part('commercial-cash'), /\$0\$5,760 outstanding/);
  assert.match(m.part('commercial-criterion'), /4.6 h per case across 8 cases. Not yet met · 2 cases to go/);
  const again = await records(t, record({ repeat_purchase: { state: 'recorded', count: 1, first_at: '2026-12-20 09:00:00' }, recurring_from: '2026-12-20 09:00:00' }));
  assert.match(again.text(), /Counts as recurring from Dec 20, 2026, the first repeat purchase. The pilot itself does not/);
});

test('no pilot draws nothing, and a failed read claims nothing', async (t) => {
  assert.equal((await records(t, null)).text(), '');
  const m = await mount(t, h(CommercialRecord, { api: { commercial: async () => { throw refused(500, 'internal', 'x'); } } }));
  assert.match(m.text(), /says nothing about what was signed or paid/);
});

test('commercial record: an answer without the list is a failed read, and never takes the deliverables below it down', async (t) => {
  for (const answer of [[], {}, null]) {
    const m = await mount(t, h('div', null, h(CommercialRecord, { api: { commercial: async () => answer } }), h('p', null, 'The deliverables log')));
    assert.match(m.text(), /The commercial record could not be read.*Retry/, JSON.stringify(answer));
    assert.match(m.text(), /The deliverables log/);
  }
});
