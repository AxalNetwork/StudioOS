/** D10640 part 9 (#10640): an opportunity's collection (COR-04), renewal (COR-05), product reviews and who does what (COR-20): what each says, what it offers, and what each form sends. Synthetic customers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverable, detail, DISPUTED, event, mounted, PLANNED, money, signed } from './_grow_opportunity_fixtures.mjs';
import GrowOpportunityDetail from '../src/pages/founder/GrowOpportunityDetail.jsx';
import { collectionTotals, decisionView, disputeReview, functionsForm, invoiceForm, invoiceView, lossReview, paymentForm, peopleOf, recurringOf, refundForm, renewalForm, supportCell } from '../src/pages/founder/growOpportunityMoneyModel.js';

const TODAY = '2026-12-18';
const invoice = (state, over = {}) => ({ uid: 'i1', number: 'INV-1', what_for: 'Deposit', deliverable_uid: null, amount_cents: 300_000, currency: 'usd', issued_on: '2026-12-02', due_on: '2026-12-15', state, held_since: null, paid_cents: 0, refunded_cents: 0, voided_on: null, void_reason: null, ...over });
const cash = (uid, kind, cents, over = {}) => ({ uid, kind, amount_cents: cents, on: '2026-12-04', event_key: `key-${uid}`, reason: null, invoice_uid: 'i1', payment_uid: null, by: 'Lee Marsh', ...over });
const REFUND = cash('r1', 'refund', 100_000, { on: '2026-12-17', payment_uid: 'e1', reason: 'Service recovery' });
const decision = (kind, over = {}) => ({ uid: 'n1', seq: 1, decision: kind, decided_on: '2026-12-20', reason: null, note: null, term_months: null, starts_on: null, ends_on: null, next_decision_on: null, amount_cents: null, currency: null, by: 'Ada Founder', ...over });
const tiles = (over) => collectionTotals(detail(over).opportunity).map((s) => s.tiles.map((t) => [t.label, t.value, t.note]));

test('collected is payments less refunds, scope is never cash, and currencies stay apart', () => {
  assert.deepEqual(tiles({ scope: signed(1_500_000), collection: { totals: [money({ invoiced_cents: 1_300_000, paid_cents: 300_000, refunded_cents: 100_000, collected_cents: 200_000, late_cents: 500_000, on_hold_cents: 500_000 })] } }), [[
    ['Signed scope v2', '$15,000', 'Scope, not cash'], ['Invoiced', '$13,000', '$2,000 not invoiced yet'], ['Collected, net', '$2,000', '$3,000 paid − $1,000 refunded'], ['Late', '$5,000', '$5,000 more is on hold']]]);
  const two = tiles({ scope: signed(100, 'eur'), collection: { totals: [money({ currency: 'eur', invoiced_cents: 100 }), money({ invoiced_cents: 200 })] } });
  assert.deepEqual(two.map((s) => s.map((t) => t[0])), [['Signed scope v2', 'Invoiced', 'Collected, net', 'Late'], ['Invoiced', 'Collected, net', 'Late']]);
  assert.deepEqual([two[0][1][2], two[1][0][2]], ['All that was signed', null], 'dollars are not compared with a scope in euros');
  assert.equal(tiles({ scope: signed(100), collection: { totals: [money({ invoiced_cents: 300 })] } })[0][1][2], '$2 more than was signed');
});

test('nothing invoiced on a signed scope is a real zero, with nothing signed there is no total, and a hidden total is not one', () => {
  assert.deepEqual(tiles({ scope: signed(100) })[0].map((t) => t[1]), ['$1', '$0', '$0', '$0']);
  assert.deepEqual(tiles({}), []); assert.deepEqual(tiles({ scope: { state: 'waiting', price_cents: 100, currency: 'usd' } }), [], 'an unsigned price is no scope');
  assert.deepEqual(tiles({ scope: signed(null, null) }), [], 'a hidden price draws no tile');
  assert.equal(collectionTotals(detail({ collection: { state: 'denied', totals: null } }).opportunity), null);
});

test('each invoice says where it stands, and offers only what can still be recorded', () => {
  const of = (state, over, events = []) => { const v = invoiceView(invoice(state, over), events, TODAY); return [v.state.word, v.note, v.can_pay, v.can_void]; };
  assert.deepEqual(of('issued'), ['Not paid yet', null, true, true]); assert.deepEqual(of('late'), ['Late by 3 days', null, true, true]); assert.equal(of('late', { due_on: '2026-12-17' })[0], 'Late by 1 day');
  assert.deepEqual(of('part_paid', { paid_cents: 100_000 }), ['Part paid', '$2,000 still to pay', true, false]); assert.deepEqual(of('paid', { paid_cents: 300_000, refunded_cents: 300_000 }), ['Paid', null, false, false], 'a refund does not reopen it');
  assert.deepEqual(of('on_hold', { held_since: '2026-12-16' }), ['On hold, disputed', 'Held since 16 Dec 2026, while the buyer disputes the work. It is not counted as late.', true, true]);
  assert.deepEqual(of('voided', { voided_on: '2026-12-05', void_reason: 'Wrong buyer' }), ['Voided', 'Voided 5 Dec 2026: Wrong buyer', false, false]);
});

test('a payment stays recorded when it is refunded, and only what is left of it can be refunded', () => {
  const of = (...events) => invoiceView(invoice('paid', { paid_cents: 300_000 }), [...events, cash('e9', 'payment', 5, { invoice_uid: 'other' })], TODAY).events;
  const v = of(cash('e1', 'payment', 300_000), REFUND);
  assert.deepEqual(v.map((e) => e.words), ['Paid $3,000 on 4 Dec 2026, recorded by Lee Marsh', 'Refunded $1,000 on 17 Dec 2026, recorded by Lee Marsh: Service recovery']);
  assert.deepEqual(v.map((e) => e.refund?.left ?? null), [200_000, null]);
  assert.equal(of(cash('e1', 'payment', 100_000), REFUND)[0].refund, null, 'nothing is left'); assert.equal(of(cash('e1', 'payment', 100_000), { ...REFUND, payment_uid: 'e2' })[0].refund.left, 100_000, 'another payment’s refund');
  assert.equal(of(cash('e1', 'payment', 1, { by: null }))[0].words, 'Paid $0.01 on 4 Dec 2026');
});

test('a payment and a refund carry a reference of their own, which a typed one replaces', () => {
  const view = invoiceView(invoice('issued', { currency: 'jpy' }), [], TODAY), pay = paymentForm(invoice('issued', { currency: 'jpy' }), view, 'web-1');
  assert.deepEqual(pay.body({ price: '1,500', on: '2026-12-04', event_key: ' ' }), { amount_cents: 1500, on: '2026-12-04', event_key: 'web-1' });
  const back = refundForm({ uid: 'e1', currency: 'usd', left: 200_000 }, 'web-2'); assert.match(back.note, /At most \$2,000 is left/);
  assert.deepEqual(back.body({ price: '10', on: '2026-12-17', reason: 'Late', event_key: ' bank-77 ' }), { amount_cents: 1000, on: '2026-12-17', reason: 'Late', event_key: 'bank-77' });
  assert.equal(back.body({ price: '10', on: '', reason: '', event_key: '' }).event_key, 'web-2');
  const made = () => paymentForm(invoice('issued'), view).body({ price: '1', on: '', event_key: '' }).event_key; assert.match(made(), /^web-[0-9a-f-]{36}$/); assert.notEqual(made(), made());
  const form = invoiceForm(detail({ scope: signed(1, 'eur') }, { deliverables: [deliverable('sent')] }));
  assert.equal(form.initial.currency, 'EUR'); assert.deepEqual(form.fields.find((f) => f.key === 'deliverable_uid').options.map((o) => o.label), ['None of them', 'Pilot setup']); assert.ok(!invoiceForm(detail()).fields.some((f) => f.key === 'deliverable_uid'));
});

test('recurring revenue is zero until a renewal covers today, and hidden is not zero', () => {
  assert.deepEqual(recurringOf({ recurring: null, recurring_reason: 'No renewal covers today' }, 'usd'), { value: '$0', note: 'Zero until a renewal covers today' }); assert.equal(recurringOf({ recurring: null, recurring_reason: 'No renewal covers today' }, null).value, '0');
  assert.deepEqual(recurringOf({ recurring: null, recurring_reason: 'Not yours' }, 'usd'), { value: null, note: 'Not yours' });
  assert.deepEqual(recurringOf({ recurring: { monthly_cents: 125_000, currency: 'usd', ends_on: '2028-01-01' } }, null), { value: '$1,250 a month', note: 'Until 1 Jan 2028' });
});

test('a support problem keeps its last reason, and one this person may not see is not called none', () => {
  const of = (...deliverables) => { const c = supportCell(detail({}, { deliverables })); return c.text ?? c.chip.word; };
  const later = { history: [event(1, 'recovery', { at: '2026-12-19T10:00:00Z', reason: 'Late again' })] };
  assert.deepEqual([of(), of(deliverable('sent')), of(deliverable('sent', PLANNED)), of(deliverable('sent', later), deliverable('sent', PLANNED))], ['None recorded', 'None recorded', 'Setup missed the scope', 'Late again']);
  assert.equal(of({ uid: 'd1', title: 'Pilot setup', state: 'disputed', state_on: null }), 'Not shown to you');
});

test('each decision keeps its own terms, and a form offers and sends only what that decision needs', () => {
  const say = (...a) => { const v = decisionView(decision(...a)); return [v.state.word, v.terms, v.on]; };
  const TERM = { term_months: 12, starts_on: '2027-01-01', ends_on: '2028-01-01' };
  assert.deepEqual(say('renew', { ...TERM, amount_cents: 1_500_000, currency: 'usd' }), ['Renewed', '12 months, 1 Jan 2027 to 1 Jan 2028 · $15,000 for the term', '20 Dec 2026, recorded by Ada Founder']); assert.equal(say('renew', { ...TERM, term_months: 1 })[1], '1 month, 1 Jan 2027 to 1 Jan 2028', 'a hidden amount is left out');
  assert.deepEqual([say('later', { next_decision_on: '2027-01-15' })[1], say('not_renewing', { reason: 'Too few depots', by: null })], ['Decide by 15 Jan 2027', ['Not renewing', 'Too few depots', '20 Dec 2026']]);
  const form = renewalForm(detail({ scope: signed(1) }).opportunity), keys = (d) => form.fields.filter((f) => !f.when || f.when({ decision: d })).map((f) => f.key);
  assert.deepEqual(keys('renew'), ['decision', 'term_months', 'price', 'currency', 'starts_on', 'decided_on', 'note']); assert.deepEqual(keys('not_renewing'), ['decision', 'reason', 'decided_on', 'note']); assert.deepEqual(keys('later'), ['decision', 'next_decision_on', 'decided_on', 'note']); assert.deepEqual(keys(''), ['decision', 'decided_on', 'note']);
  const send = (v) => form.body({ ...form.initial, term_months: '12', price: '15,000', starts_on: '2027-01-01', reason: 'Why', next_decision_on: '2027-01-15', decided_on: '2026-12-20', ...v });
  assert.deepEqual(send({ decision: 'renew', note: 'Kept' }), { decision: 'renew', decided_on: '2026-12-20', note: 'Kept', term_months: 12, amount_cents: 1_500_000, currency: 'usd', starts_on: '2027-01-01' });
  assert.deepEqual([send({ decision: 'not_renewing' }), send({ decision: 'later' })], [{ decision: 'not_renewing', decided_on: '2026-12-20', note: null, reason: 'Why' }, { decision: 'later', decided_on: '2026-12-20', note: null, next_decision_on: '2027-01-15' }]);
  assert.deepEqual(renewalForm(detail().opportunity).fields[0].options.map((o) => o.value), ['', 'not_renewing', 'later'], 'nothing is signed, so nothing is renewed');
});

test('a review shares only its reasons, once for each dispute or loss, and only by someone who may open one', () => {
  const x = deliverable('disputed', DISPUTED), opened = (over) => ({ kind: 'dispute', deliverable_uid: 'd1', feedback_status: 'planned', opened_at: '2026-12-18T09:00:00Z', ...over }), of = (reviews, over = {}, dx = x) => disputeReview(detail(over, { reviews }), dx);
  assert.deepEqual(of([]), { opened: null, can: true, body: { kind: 'dispute', deliverable_uid: 'd1' }, lines: [['Disputed deliverable', 'Pilot setup'], ['Reason', 'Two depots are missing'], ['Buyer’s criterion', 'Cut planning time']] });
  assert.equal(of([opened()]).opened, 'planned'); assert.equal(of([opened({ opened_at: '2026-12-01T09:00:00Z' })]).opened, null, 'an earlier dispute’s review'); assert.equal(of([opened({ deliverable_uid: 'd2' })]).opened, null); assert.equal(of([opened({ kind: 'lost' })]).opened, null);
  assert.equal(of([], { access: { functions: [], edits: [], can_grant: false } }).can, false); assert.equal(of([], {}, deliverable('sent', DISPUTED)), null); assert.equal(of(null, {}, { uid: 'd1', title: 'Pilot setup', state: 'disputed' }), null, 'no reason is shown to this person');
  const LOST = { stage: 'lost', lost_reason: 'Too few depots' }, history = [event(10, 'changed', { at: '2026-12-22T10:00:00Z', changes: { name: { from: 'a', to: 'b' } } }), event(9, 'changed', { at: '2026-12-20T10:00:00Z', changes: { stage: { from: 'won', to: 'lost' }, lost_reason: { from: null, to: 'Too few depots' } } }), event(8, 'changed', { changes: { lost_reason: { from: 'x', to: null } } })];
  const lost = (over, more) => lossReview(detail({ ...LOST, ...over }, { history, deliverables: [deliverable('disputed', PLANNED)], ...more }));
  assert.deepEqual(lost().lines, [['Why the customer was lost', 'Too few depots'], ['Support problem', 'Setup missed the scope'], ['Buyer’s criterion', 'Cut planning time']]); assert.deepEqual(lost({ buyer_criterion: null }, { deliverables: [] }).lines.length, 1);
  const review = (at) => lost({}, { reviews: [{ kind: 'lost', deliverable_uid: null, feedback_status: 'open', opened_at: at }] }).opened; assert.deepEqual([review('2026-12-20T11:00:00Z'), review('2026-12-19T11:00:00Z')], ['open', null], 'a customer lost twice');
  assert.equal(lost({ stage: 'won' }), null); assert.equal(lost({ lost_reason: null }), null);
});

test('who does what lists everyone but the founder, and anyone who left still holding something', () => {
  const d = detail({ owner: { user_id: 4, name: 'Sam Ortega' } }, { members: [{ user_id: 1, name: 'Ada Founder', founder: true }, { user_id: 4, name: 'Sam Ortega' }, { user_id: 5, name: null }], grants: [{ user_id: 5, name: null, functions: ['support', 'finance'] }, { user_id: 8, name: 'Jun Park', functions: ['sales'] }] });
  const all = peopleOf(d); assert.deepEqual(all.map((p) => [p.user_id, p.name, p.held, p.left, p.owner]), [[4, 'Sam Ortega', [], false, true], [5, 'Unnamed member', ['support', 'finance'], false, false], [8, 'Jun Park', ['sales'], true, false]]);
  const form = functionsForm(all[1]); assert.deepEqual(form.initial, { sales: false, delivery: false, support: true, finance: true }); assert.deepEqual(form.body({ ...form.initial, support: false, sales: true }), { user_id: 5, functions: ['sales', 'finance'] });
  assert.match(functionsForm(all[0]).note, /owns the opportunity/); assert.match(functionsForm(all[2]).note, /left the venture/); assert.match(form.note, /exactly what it gives/);
});

const opened = (respond) => mounted(GrowOpportunityDetail, { projectId: 7, uid: 'Halden', name: 'Halden', onClose() {}, onChanged() {} }, respond);
const PAID = detail({ scope: signed(1_500_000), collection: { state: 'paid', invoices: 2, totals: [money({ invoiced_cents: 600_000, paid_cents: 300_000, collected_cents: 300_000 })] } }, { invoices: [invoice('paid', { paid_cents: 300_000 }), invoice('issued', { uid: 'i2', number: 'INV-2' })], cash_events: [cash('e1', 'payment', 300_000)], renewals: [decision('later', { seq: 3, next_decision_on: '2027-01-15' })] });

test('each record is sent to its own path with what it follows, and one already recorded is said not to count twice', async () => {
  let answer = { uid: 'x' };
  const p = await opened((c) => (c.method === 'GET' ? [PAID] : [answer, 201]));
  const sent = () => { const c = p.calls.at(-2); assert.equal(c.method, 'POST'); return [c.url.replace('/api/grow/opportunities/Halden', ''), c.body]; };
  const amount = async (label, more = {}) => { await p.fill(label, '1,000'); for (const [k, v] of Object.entries(more)) await p.fill(k, v); await p.submit(); };
  try {
    await p.press('Record an invoice'); await p.fill('Invoice number', 'INV-3'); await p.fill('What it is for', 'Readout'); await p.fill('Date issued', '2026-12-18'); await amount('Amount', { Due: '2026-12-30' });
    assert.deepEqual(sent(), ['/invoices', { number: 'INV-3', what_for: 'Readout', deliverable_uid: null, amount_cents: 100_000, currency: 'usd', issued_on: '2026-12-18', due_on: '2026-12-30', project: 7 }]);
    answer = { uid: 'x', repeated: true }; await p.press('Record a payment'); await amount('Amount in USD', { 'Date paid': '2026-12-18', 'Bank or payment reference': 'bank-1' });
    assert.deepEqual(sent(), ['/invoices/i2/payments', { amount_cents: 100_000, on: '2026-12-18', event_key: 'bank-1', project: 7 }]); assert.match(p.text(), /already recorded\. It is not counted twice/);
    answer = { uid: 'x', repeated: false }; await p.press('Record a refund'); await amount('Amount in USD', { 'Date refunded': '2026-12-18', 'Why it was refunded': 'Recovery', 'Bank or payment reference': 'bank-2' });
    assert.deepEqual(sent(), ['/payments/e1/refunds', { amount_cents: 100_000, on: '2026-12-18', reason: 'Recovery', event_key: 'bank-2', project: 7 }]); assert.match(p.text(), /Refund recorded\./);
    await p.press('Void'); await p.fill('Why it is voided', 'Wrong buyer'); await p.submit(); assert.deepEqual(sent(), ['/invoices/i2/void', { reason: 'Wrong buyer', project: 7 }]);
    await p.press('Record a decision'); await p.fill('Decision', 'later'); await p.fill('Decide by', '2027-02-01'); await p.fill('Decision date', '2026-12-21'); await p.submit();
    assert.deepEqual(sent(), ['/renewals', { decision: 'later', decided_on: '2026-12-21', note: null, next_decision_on: '2027-02-01', after_seq: 3, project: 7 }]);
  } finally { await p.done(); }
});

test('a payment sent again after a lost answer keeps its reference, so it cannot count twice', async () => {
  let fail = true; const p = await opened((c) => (c.method === 'GET' ? [PAID] : fail ? [{ detail: 'x' }, 503] : [{ uid: 'x' }, 201]));
  try {
    await p.press('Record a payment'); await p.fill('Amount in USD', '10'); await p.fill('Date paid', '2026-12-18'); await p.submit(); fail = false; await p.submit();
    const keys = p.calls.filter((c) => c.method === 'POST').map((c) => c.body.event_key); assert.equal(keys.length, 2); assert.match(keys[0], /^web-/); assert.equal(keys[0], keys[1]);
  } finally { await p.done(); }
});

test('a dispute still offers its recovery beside the review, and a review shows its words before it is opened', async () => {
  const p = await opened((c) => (c.method === 'GET' ? [detail({ scope: signed(1) }, { deliverables: [deliverable('disputed', DISPUTED)] })] : [{ feedback_uid: 'f', repeated: false }, 201]));
  try {
    const labels = () => p.nodes().filter((n) => n.tagName === 'BUTTON').map((n) => p.props(n).children); assert.ok(labels().includes('Plan recovery')); assert.ok(labels().includes('Open a product review'));
    await p.press('Open a product review'); assert.match(p.text(), /Reason: Two depots are missing/); assert.match(p.text(), /no amount, invoice, contact, customer name or note/); await p.submit();
    assert.deepEqual([p.calls.at(-2).url, p.calls.at(-2).body], ['/api/grow/opportunities/Halden/reviews', { kind: 'dispute', deliverable_uid: 'd1', project: 7 }]);
    await p.press('Plan recovery'); for (const no of ['Open a product review', 'Plan recovery', 'Change details']) assert.ok(!labels().includes(no), `one form at a time on a deliverable: ${no}`);
  } finally { await p.done(); }
});

test('an amount the Worker refuses is marked on its own box', async () => {
  const p = await opened((c) => (c.method === 'GET' ? [PAID] : [{ detail: 'That is more than this invoice still asks for.', field: 'amount_cents' }, 409]));
  try {
    await p.press('Record a payment'); await p.fill('Amount in USD', '9,000'); await p.fill('Date paid', '2026-12-18'); await p.submit();
    assert.equal(p.props(p.nodes().find((n) => n.tagName === 'INPUT' && p.props(n).name === 'price'))['aria-invalid'], true); assert.match(p.text(), /more than this invoice still asks for/);
  } finally { await p.done(); }
});

test('functions are set with one box each, and only the founder or the owner sees them', async () => {
  let d = detail({}, { grants: [{ user_id: 4, name: 'Sam Ortega', functions: ['support'] }, { user_id: 8, name: 'Jun Park', functions: ['sales'] }] }); const p = await opened((c) => (c.method === 'GET' ? [d] : [{ user_id: 4, functions: ['delivery'] }]));
  try {
    const box = (name) => p.props(p.nodes().find((n) => n.tagName === 'INPUT' && p.props(n).name === name));
    assert.match(p.text(), /Who does what/); assert.match(p.text(), /Jun Park Sales · left the venture/); assert.doesNotMatch(p.text(), /Sam Ortega Support ·/); await p.act(() => p.props(p.nodes().find((n) => n.tagName === 'BUTTON' && p.props(n)['aria-label'] === 'Change what Sam Ortega does')).onClick());
    assert.deepEqual([box('support').checked, box('delivery').checked], [true, false]); await p.act(() => box('delivery').onChange({ target: { checked: true } })); assert.equal(box('delivery').checked, true); d = detail({}, { grants: null }); await p.submit();
    assert.deepEqual([p.calls.at(-2).url, p.calls.at(-2).body], ['/api/grow/opportunities/Halden/grants', { user_id: 4, functions: ['delivery', 'support'], project: 7 }]); assert.doesNotMatch(p.text(), /Who does what(?! was changed)/);
  } finally { await p.done(); }
});

test('a hidden part gives its reason, totals without invoices say so, and a lost customer takes no decision', async () => {
  const labels = (p) => p.nodes().filter((n) => n.tagName === 'BUTTON').map((n) => p.props(n).children);
  const show = async (d, check) => { const p = await opened(() => [d]); try { await check(p.text(), labels(p)); } finally { await p.done(); } };
  const why = 'Not part of what you do on this opportunity (delivery).';
  await show(detail({ collection: { state: 'denied', reason: why, totals: null }, renewal: { state: 'denied', reason: why, recurring_reason: why }, access: { functions: ['delivery'], edits: ['deliverables'], can_grant: false } }, { invoices: null, cash_events: null, renewals: null, grants: null, reviews: null }), (text, buttons) => {
    assert.equal(text.split(`Not shown to you${why}`).length - 1 >= 2, true); assert.doesNotMatch(text, /Recurring revenue|No invoice|No decision/); for (const no of ['Record an invoice', 'Record a decision']) assert.ok(!buttons.includes(no), no);
  });
  await show({ ...PAID, invoices: null, cash_events: null, opportunity: { ...PAID.opportunity, access: { functions: ['sales'], edits: ['next_action', 'scope', 'renewal', 'review'], can_grant: false } } }, (text, buttons) => {
    assert.match(text, /Collected, net\$3,000/); assert.match(text, /only to people who record collection/); assert.doesNotMatch(text, /INV-/); assert.ok(!buttons.includes('Record an invoice')); assert.ok(buttons.includes('Record a decision'));
  });
  await show(detail({}, { members: [{ user_id: 1, name: 'Ada Founder', founder: true }] }), (text) => { assert.match(text, /Nobody else is in this venture yet/); });
  await show(PAID, (text, buttons) => { assert.doesNotMatch(text, /Nobody else/); assert.equal(buttons.filter((b) => b === 'Record a payment').length, 1, 'a paid invoice takes none'); assert.equal(buttons.filter((b) => b === 'Record a refund').length, 1); assert.match(text, /Criterion met○Not recorded/); });
  await show({ ...PAID, invoices: [invoice('part_paid', { paid_cents: 1 })] }, (text, buttons) => { assert.ok(buttons.includes('Record a payment')); assert.ok(!buttons.includes('Void'), 'a paid-on invoice is refunded, not voided'); });
  await show({ ...PAID, opportunity: { ...PAID.opportunity, renewal: { ...PAID.opportunity.renewal, recurring_reason: 'Hidden for a reason' }, access: { functions: ['finance'], edits: ['collection'], can_grant: false } } }, (text, buttons) => { assert.match(text, /Recurring revenue: Not shown to you\. Hidden for a reason/); assert.ok(buttons.includes('Record an invoice')); assert.ok(!buttons.includes('Record a decision')); });
  await show(detail({ stage: 'lost', lost_reason: 'x', access: { functions: [], edits: [], can_grant: false } }, { grants: null }), (text, buttons) => assert.ok(!buttons.includes('Open a product review')));
  await show(detail({ stage: 'lost', lost_reason: 'Too few depots' }, { renewals: [decision('not_renewing', { reason: 'Too few depots' })], history: [event(4, 'changed', { changes: { lost_reason: { from: null, to: 'Too few depots' } } })], reviews: [{ kind: 'lost', deliverable_uid: null, feedback_status: 'open', opened_at: '2026-12-21T00:00:00Z' }] }), (text, buttons) => {
    assert.match(text, /This customer is lost\. Change the stage/); assert.match(text, /Product review open in Grow › Feedback/); for (const no of ['Record a decision', 'Open a product review']) assert.ok(!buttons.includes(no), no);
  });
});
