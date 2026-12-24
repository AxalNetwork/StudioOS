/** D10640 part 8 (#10640): one opportunity's detail (COR-02) and its dispute and recovery (COR-03): what it says, what it offers, and what each form sends. Synthetic customers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EVERY, item, mounted, signed } from './_grow_opportunity_fixtures.mjs';
import GrowOpportunityDetail from '../src/pages/founder/GrowOpportunityDetail.jsx';
import { changeForm, deliverableView, deliveryForm, priceOf, proposalForm, proposalViews } from '../src/pages/founder/growOpportunityDetailModel.js';

const proposal = (version, state, cents, over = {}) => ({ uid: `p${version}`, version, scope: `Scope ${version}`, sent_on: `2026-11-2${version}`, state, signed_on: state === 'signed' ? '2026-12-02' : null, closed_on: ['superseded', 'withdrawn'].includes(state) ? '2026-12-01' : null, price_cents: cents, currency: cents == null ? null : 'usd', price_reason: cents == null ? 'Not part of what you do.' : null, ...over });
const event = (revision, kind, over = {}) => ({ revision, kind, on: null, reason: null, details: {}, at: '2026-12-17T10:00:00Z', by: 'Ada Founder', ...over });
const deliverable = (state, over = {}) => ({ uid: 'd1', title: 'Pilot setup', from_version: 2, delivers: { user_id: 4, name: 'Sam Ortega' }, due_on: '2027-01-08', state, state_on: state === 'not_sent' ? null : '2026-12-16', recovery_recorded: false, revision: 5, history: [event(1, 'added')], ...over });
const DISPUTED = { history: [event(1, 'added'), event(2, 'sent', { on: '2026-12-12' }), event(3, 'disputed', { on: '2026-12-16', reason: 'Two depots are missing' })] };
const PLANNED = { recovery_recorded: true, due_on: '2026-12-22', history: [...DISPUTED.history, event(4, 'recovery', { reason: 'Setup missed the scope', details: { action: 'Add the depots', delivers_user_id: 4, resend_by: '2026-12-22' } })] };
const detail = (over = {}, more = {}) => ({ opportunity: item('Halden', over), proposals: [], deliverables: [], invoices: [], cash_events: [], renewals: [], reviews: [], history: [], grants: [], members: [{ user_id: 1, name: 'Ada Founder' }, { user_id: 4, name: 'Sam Ortega' }], can_write: true, ...more });
const view = (state, over, edits = EVERY, invoices = []) => deliverableView(deliverable(state, over), invoices, edits);
const steps = (...a) => view(...a).steps.map((s) => s.label);

test('each version says where it stands and what it changed in price, never across two currencies or a hidden price', () => {
  const say = (list) => proposalViews(list).map((v) => [v.title, v.state.word, v.price, v.step]);
  assert.deepEqual(say([proposal(1, 'superseded', 1_800_000), proposal(2, 'signed', 1_500_000), proposal(3, 'sent', 1_600_050)]), [
    ['Version 1', 'Superseded 1 Dec 2026', '$18,000', null], ['Version 2', 'Signed 2 Dec 2026', '$15,000', '−$3,000 from version 1'], ['Version 3', 'Sent, not signed', '$16,000.50', '+$1,000.50 from version 2']]);
  assert.deepEqual(say([proposal(1, 'withdrawn', 100, { currency: 'eur' }), proposal(2, 'signed', 200)]).map((v) => v[3]), [null, null]);
  assert.deepEqual(say([proposal(1, 'superseded', 100), proposal(2, 'signed', 100)])[1][3], null, 'the same price is no change');
  for (const [a, b] of [[100, null], [null, 100], [null, null]]) assert.equal(say([proposal(1, 'superseded', a), proposal(2, 'signed', b)])[1][3], null, 'a hidden price is not compared');
  assert.deepEqual(proposalViews([proposal(1, 'sent', 1), proposal(2, 'signed', 1)]).map((v) => v.waiting), [true, false]);
});

test('a deliverable offers only the steps its state and this person allow', () => {
  assert.deepEqual(steps('not_sent'), ['Record as sent', 'Change details']); assert.deepEqual(steps('sent'), ['Buyer accepted', 'Buyer disputed', 'Change details']);
  assert.deepEqual(steps('disputed', DISPUTED), ['Plan recovery', 'Change details']); assert.deepEqual(steps('disputed', PLANNED), ['Record as sent again', 'Change recovery', 'Change details']);
  assert.deepEqual(steps('accepted'), []);
  assert.deepEqual(steps('disputed', PLANNED, ['recovery', 'review']), ['Change recovery']); assert.deepEqual(steps('not_sent', {}, ['recovery']), []); assert.deepEqual(steps('sent', {}, ['collection']), []);
});

test('a dispute shows its reason and what is still missing, and a plan never reads as settled', () => {
  const d = view('disputed', DISPUTED);
  assert.deepEqual([d.state.word, d.dispute, d.recovery, d.needs_recovery, d.due], ['Disputed', 'Two depots are missing', null, true, 'Send again by 8 Jan 2027']);
  const p = view('disputed', PLANNED);
  assert.deepEqual([p.state.word, p.recovery, p.needs_recovery, p.due], ['Disputed', { action: 'Add the depots', reason: 'Setup missed the scope' }, false, 'Send again by 22 Dec 2026']);
  assert.deepEqual(p.history.at(-1), { key: 4, what: 'Recovery planned', when: '17 Dec 2026', who: 'recorded by Ada Founder', reason: 'Setup missed the scope', more: 'Add the depots · send again by 22 Dec 2026' });
  assert.deepEqual(p.history.map((e) => e.when), ['17 Dec 2026', '12 Dec 2026', '16 Dec 2026', '17 Dec 2026'], 'the day it happened, else the day it was recorded');
  assert.deepEqual([view('sent', PLANNED).dispute, view('sent', { ...PLANNED, recovery_recorded: false }).recovery], [null, null], 'a settled dispute is history');
});

test('who, when and the invoice are said when known, and left out when this person may not see them', () => {
  const of = (...a) => { const d = view(...a); return [d.who, d.due, d.invoice]; };
  assert.deepEqual(of('not_sent'), ['Sam Ortega', 'Due 8 Jan 2027', 'Not invoiced']); assert.equal(of('sent')[1], null, 'what was sent is no longer due'); assert.deepEqual(of('not_sent', { delivers: null, due_on: null }), ['Nobody named to deliver it', 'No date recorded', 'Not invoiced']);
  assert.deepEqual(of('accepted', { delivers: { user_id: 4, name: null } }, EVERY, [{ deliverable_uid: 'd1', number: 'INV-1', state: 'late' }, { deliverable_uid: 'd2', number: 'INV-2', state: 'paid' }]), ['Unnamed member', null, 'INV-1, late']);
  const limited = deliverableView({ uid: 'd1', title: 'Pilot setup', state: 'disputed', state_on: '2026-12-16' }, null, ['collection']);
  assert.deepEqual([limited.who, limited.due, limited.invoice, limited.needs_recovery, limited.history, limited.steps], [null, null, null, false, [], []]);
});

test('a price is read in its own currency, and one that could mean two things is refused', () => {
  assert.deepEqual(priceOf({ price: '15,000.50', currency: ' usd ' }), { price_cents: 1_500_050, currency: 'usd' }); assert.deepEqual(priceOf({ price: '1500', currency: 'JPY' }), { price_cents: 1500, currency: 'jpy' });
  assert.deepEqual(priceOf({ price: '0', currency: 'EUR' }), { price_cents: 0, currency: 'eur' });
  assert.throws(() => priceOf({ price: '12,5', currency: 'USD' }), { field: 'price' }); assert.throws(() => priceOf({ price: '12', currency: 'dollars' }), { field: 'currency', message: /three-letter/ });
  assert.equal(proposalForm(proposal(2, 'signed', 1)).note, 'Version 2 stays signed until this one is signed.'); assert.match(proposalForm(proposal(2, 'sent', 1)).note, /replaces version 2/); assert.equal(proposalForm(undefined).note, null);
});

test('a change sends only what this person changed, and offers an owner only to someone who may set one', () => {
  const o = item('Halden'), form = changeForm(o, [], false), body = (v) => form.body({ ...form.initial, ...v });
  assert.deepEqual(body({}), {}); assert.deepEqual(body({ next_action: 'Send the draft', next_action_on: '' }), { next_action: 'Send the draft', next_action_on: null });
  assert.deepEqual(body({ owner_user_id: '4' }), { owner_user_id: 4 }); assert.deepEqual(body({ owner_user_id: '' }), { owner_user_id: null });
  const keys = (f, v) => f.fields.filter((x) => !x.when || x.when({ ...f.initial, ...v })).map((x) => x.key);
  assert.ok(keys(form).includes('owner_user_id')); assert.ok(!keys(changeForm(o, [], true)).includes('owner_user_id')); assert.ok(!keys(changeForm({ ...o, contact: null }, [], false)).includes('contact_email'));
  assert.deepEqual(['next_action', 'lost_reason'].map((k) => [keys(form).includes(k), keys(form, { stage: 'lost' }).includes(k)]), [[true, false], [false, true]]);
  assert.deepEqual(deliveryForm(deliverable('sent'), 'changed', []).fields.map((f) => f.key), ['delivers_user_id', 'due_on'], 'a sent deliverable keeps its title'); assert.deepEqual(Object.keys(deliveryForm(deliverable('sent'), 'changed', []).initial), ['delivers_user_id', 'due_on']);
  assert.deepEqual(deliveryForm(deliverable('not_sent'), 'changed', []).body({ title: 'New', delivers_user_id: '', due_on: '' }), { kind: 'changed', title: 'New', delivers_user_id: null, due_on: '' });
});

const opened = (respond, changed = () => {}) => mounted(GrowOpportunityDetail, { projectId: 7, uid: 'Halden', name: 'Halden', onClose() {}, onChanged: changed }, respond);

test('the detail draws five dated states, and a record nobody made is said to be missing', async () => {
  const p = await opened(() => [detail({ scope: signed(1_500_000), contact: { name: null, email: null } }, { proposals: [proposal(2, 'signed', 1_500_000)] })]);
  try {
    assert.match(p.text(), /1 · Next actionCall22 Dec 20262 · Scope✓Signed v22 Dec 20263 · Deliverables–Not started4 · Collection–Not invoiced5 · Renewal–Not due/);
    assert.match(p.text(), /Contact○Not recorded/); assert.match(p.text(), /\$15,000/); assert.match(p.text(), /No deliverable is recorded yet/); assert.match(p.text(), /records scope, not money/);
  } finally { await p.done(); }
  const empty = await opened(() => [detail()]);
  try { assert.match(empty.text(), /No proposal is recorded yet/); assert.match(empty.text(), /None is signed yet/); assert.doesNotMatch(empty.text(), /Add a deliverable/); } finally { await empty.done(); }
});

test('a limited person sees why a part is hidden and gets no control for it', async () => {
  const why = 'Not part of what you do on this opportunity (delivery).';
  const p = await opened(() => [detail({ scope: { ...signed(null), currency: null }, contact: null, contact_reason: why, collection: { state: 'denied', reason: why, totals: null }, renewal: { state: 'denied', reason: why }, access: { functions: ['delivery'], edits: ['deliverables', 'recovery', 'review'], can_grant: false } },
    { proposals: [proposal(1, 'sent', null)], deliverables: [deliverable('not_sent')], invoices: null, can_write: false })]);
  try {
    assert.match(p.text(), /Price not shown to you/); assert.match(p.text(), /Contact⊘Not shown to you/); assert.match(p.text(), /4 · Collection⊘Not shown to you/); assert.doesNotMatch(p.text(), /\$|Not invoiced/);
    const buttons = p.nodes().filter((n) => n.tagName === 'BUTTON').map((n) => p.props(n).children);
    for (const no of ['Change', 'Record as signed', 'Withdraw', 'Record a new version']) assert.ok(!buttons.includes(no), no);
    for (const yes of ['Record as sent', 'Change details', 'Add a deliverable']) assert.ok(buttons.includes(yes), yes);
  } finally { await p.done(); }
});

test('a person with a set function changes the next action but is not offered the owner', async () => {
  for (const [functions, offered] of [[['sales'], false], [[], true]]) {
    const p = await opened(() => [detail({ access: { functions, edits: ['next_action'], can_grant: false } })]);
    try { await p.press('Change'); assert.equal(p.nodes().some((n) => n.tagName === 'SELECT' && p.props(n).name === 'owner_user_id'), offered, functions.join()); } finally { await p.done(); }
  }
});

test('a refused save keeps the form, and showing the current record lets the same words be sent at its revision', async () => {
  let revision = 3, changed = 0;
  const p = await opened((c) => (c.method === 'GET' ? [detail({ revision })] : c.body.revision === 9 ? [{ uid: 'Halden', revision: 10 }] : [{ detail: 'Someone changed this opportunity after you opened it.', field: 'revision' }, 409]), () => { changed += 1; });
  try {
    await p.press('Change'); await p.fill('Next action', 'Send the draft'); await p.submit();
    assert.deepEqual(p.calls.at(-1), { url: '/api/grow/opportunities/Halden', method: 'PATCH', body: { next_action: 'Send the draft', revision: 3, project: 7 } });
    assert.match(p.text(), /Someone changed this opportunity/); assert.equal(changed, 0);
    revision = 9; await p.press('Show the current record'); assert.doesNotMatch(p.text(), /Someone changed/); assert.match(p.text(), /current record\. What you typed is still in the form/);
    await p.submit(); assert.deepEqual(p.calls.at(-2).body, { next_action: 'Send the draft', revision: 9, project: 7 });
    assert.match(p.text(), /Changes saved\./); assert.equal(changed, 1); assert.equal(p.calls.at(-1).method, 'GET', 'the detail is read again'); assert.equal(p.nodes().filter((n) => n.tagName === 'FORM').length, 0);
  } finally { await p.done(); }
});

test('a proposal, a signature and each delivery step send what was recorded and what it follows', async () => {
  const p = await opened((c) => (c.method === 'GET' ? [detail({ scope: { ...signed(100), waiting_version: 3 } }, { proposals: [proposal(2, 'signed', 100), proposal(3, 'sent', 200)], deliverables: [deliverable('disputed', DISPUTED)] })] : [{ uid: 'x', version: 4, revision: 6, state: 'x' }, 201]));
  const sent = () => { const c = p.calls.at(-2); return [c.method, c.url.replace('/api/grow/opportunities/Halden', ''), c.body]; };
  try {
    await p.press('Record a new version'); await p.submit(); assert.match(p.text(), /Say what this version covers\./); assert.equal(p.calls.length, 1, 'nothing was sent');
    await p.fill('What it covers', 'Three depots'); await p.fill('Price', '2,000'); await p.fill('Date you sent it', '2026-12-18'); await p.submit();
    assert.deepEqual(sent(), ['POST', '/proposals', { after_version: 3, scope: 'Three depots', sent_on: '2026-12-18', price_cents: 200_000, currency: 'usd', project: 7 }]);
    await p.press('Record as signed'); await p.fill('Date signed', '2026-12-19'); await p.submit(); assert.deepEqual(sent(), ['PATCH', '/proposals/p3', { state: 'signed', on: '2026-12-19', project: 7 }]);
    await p.press('Plan recovery'); assert.match(p.text(), /Nothing here is sent to the buyer/);
    await p.fill('What you will do', 'Add the depots'); await p.fill('Send again by', '2026-12-22'); await p.fill('Support problem’s reason', 'Setup missed the scope'); await p.submit();
    assert.deepEqual(sent(), ['POST', '/deliverables/d1/events', { kind: 'recovery', action: 'Add the depots', delivers_user_id: 4, resend_by: '2026-12-22', support_reason: 'Setup missed the scope', revision: 5, project: 7 }]);
    await p.press('Add a deliverable'); await p.fill('Deliverable', 'Readout'); await p.submit(); assert.deepEqual(sent(), ['POST', '/deliverables', { title: 'Readout', delivers_user_id: null, due_on: null, project: 7 }]);
    await p.press('Withdraw'); await p.press('Cancel'); assert.match(p.text(), /Nothing was changed\./);
  } finally { await p.done(); }
});

test('a failed read is not an empty record, and a failed refresh keeps what was read with its time', async () => {
  let fail = true;
  const p = await opened((c) => (c.method !== 'GET' ? [{ uid: 'x' }, 201] : fail ? [{ detail: 'x' }, 503] : [detail()]));
  try {
    assert.match(p.text(), /could not be read/); assert.doesNotMatch(p.text(), /No proposal|Next action/);
    fail = false; await p.press('Retry'); assert.match(p.text(), /No proposal is recorded yet/);
    fail = true; await p.press('Change'); await p.fill('Next action', 'x'); await p.submit();
    assert.match(p.text(), /Read at \d\d:\d\d/); assert.match(p.text(), /No proposal is recorded yet/); assert.match(p.text(), /Changes saved/);
  } finally { await p.done(); }
});
