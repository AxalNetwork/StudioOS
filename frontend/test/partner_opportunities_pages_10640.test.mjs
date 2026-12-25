/** D10640 part 11 (#10640): an operating partner's opportunities on Leads (COR-06), the hand-off (COR-07) and a client's dispute on Deliverables (COR-08): what each says, offers and sends. Synthetic clients. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mounted } from './_grow_opportunity_fixtures.mjs';
import PartnerOpportunities from '../src/pages/partner/pipeline/PartnerOpportunities.jsx';
import OpportunityWork from '../src/pages/partner/pipeline/OpportunityWork.jsx';
import { DeliveryFact, FactsUnavailable, useDeliveryFacts } from '../src/pages/partner/delivery/DeliveryFacts.jsx';
import PartnerDeliverablesZone, { versionLabel } from '../src/pages/partner/delivery/DeliverablesZone.jsx';
import PartnerLeadsZone from '../src/pages/partner/pipeline/LeadsZone.jsx';
import { answerForm, disputeForm, factView, handOffLabel, rowOf, suggestItems, workForm } from '../src/pages/partner/pipeline/partnerOpportunitiesModel.js';
import React from 'react';

const AS = { path: '/pipeline/leads', user: { id: 1, role: 'partner', partner_id: 1 } };
const PEOPLE = [{ user_id: 1, name: 'Priya N' }, { user_id: 2, name: 'Tomas R' }, { user_id: 3, name: null }];
const item = (over = {}) => ({
  need_id: 101, uid: 'o1', client: 'Larchmont Bio', title: 'Go-to-market sprint', need_open: false, revision: 4, owner: { user_id: 1, name: 'Priya N' },
  buyer_criterion: 'Ten pilots by March', next_action: 'Hand off the scope', next_action_on: '2026-12-18', qualified_on: '2026-12-01',
  scope: { state: 'signed', version: 2, on: '2026-12-15', price_cents: 1_200_000 }, deliverables: { state: 'not_handed_off', total: 0, sent: 0, signed_off: 0, disputed: 0, on: null },
  collection: { state: 'not_invoiced', on: null, invoice_number: null, total_cents: null, currency: null, due_on: null, collected_cents: 0 }, renewal: { state: 'none', on: null }, handed_off: null, engagement_uid: 'e1', ...over,
});
const detail = (over = {}, more = {}) => ({ opportunity: item(over), people: PEOPLE, closed: null, need: null, scope_text: 'Market map\n- Pilot playbook', versions: [], deliverables: [], handoff: null, ...more });
const words = (cell) => [...(cell.chips || (cell.chip ? [cell.chip] : [])).map((c) => c.word), cell.note, cell.on].filter(Boolean);
const field = (m, name) => m.nodes().find((n) => m.props(n)?.name === name);
const type = (m, name, value) => m.act(() => m.props(field(m, name)).onChange({ target: { value } }));
const shows = (m, ...parts) => { const t = m.text(); for (const p of parts) assert.ok(t.includes(p), `expected “${p}” in: ${t}`); };
const hides = (m, ...parts) => { const t = m.text(); for (const p of parts) assert.ok(!t.includes(p), `did not expect “${p}” in: ${t}`); };

test('each state is said in words with its own date, and a signature is never money', () => {
  const cell = (key, value) => words(rowOf(item({ [key]: { ...item()[key], ...value } }))[key]);
  assert.deepEqual(cell('scope', {}), ['Signed v2', '15 Dec 2026']);
  assert.deepEqual([cell('scope', { state: 'none' }), cell('scope', { state: 'sent', version: 1 }), cell('scope', { state: 'rejected' }), cell('scope', { state: 'withdrawn' })].map((x) => x[0]), ['No proposal', 'Sent v1', 'Lost', 'Withdrawn']);
  assert.deepEqual([cell('deliverables', {}), cell('deliverables', { state: 'not_started' }), cell('deliverables', { state: 'not_sent', total: 3 })].map((x) => x[0]), ['Not handed off', 'Not started', '0 of 3 sent']);
  assert.deepEqual(cell('deliverables', { state: 'disputed', total: 4, sent: 2, signed_off: 1, disputed: 1, on: '2026-12-17' }), ['2 of 4 sent', '1 disputed', '1 signed off', '17 Dec 2026']);
  assert.deepEqual([0, 1].map((sent) => rowOf(item({ deliverables: { state: 'x', total: 2, sent, signed_off: 0, disputed: 0, on: null } })).deliverables.chips[0].tone), ['plain', 'part'], 'nothing sent is not partly done');
  assert.deepEqual(cell('deliverables', { state: 'signed_off', total: 2, sent: 2, signed_off: 2, on: '2026-12-17' }), ['2 of 2 signed off', '17 Dec 2026']);
  const bill = (state, over = {}) => cell('collection', { state, total_cents: 900_050, currency: 'USD', on: '2026-12-01', due_on: '2026-12-31', ...over });
  assert.deepEqual([bill('invoiced'), bill('late'), bill('on_hold'), bill('paid'), bill('void')], [['Invoiced $9,000.50', 'Due 31 Dec 2026'], ['Late $9,000.50', 'Was due 31 Dec 2026'], ['On hold $9,000.50', 'Until the dispute is answered', '1 Dec 2026'], ['Paid $9,000.50', '1 Dec 2026'], ['Invoice void', '1 Dec 2026']]);
  assert.deepEqual([bill('invoiced', { due_on: null }), bill('not_recorded'), cell('collection', {})], [['Invoiced $9,000.50', '1 Dec 2026'], ['Invoice not recorded', '1 Dec 2026'], ['Not invoiced']]);
  assert.deepEqual(['none', 'no_date', 'renews', 'date_passed', 'ended'].map((state) => cell('renewal', { state, on: state === 'renews' ? '2027-03-01' : null }).join(' ')), ['No retainer', 'No renewal date', 'Renews 1 Mar 2027', 'Renewal date passed', 'Retainer ended']);
});

test('what nobody recorded says so, and a client with no name is known by the need', () => {
  const r = rowOf(item({ client: null, owner: null, buyer_criterion: null, next_action: null, next_action_on: null }));
  assert.deepEqual([r.name, r.who, words(r.next), words(r.criterion)], ['Go-to-market sprint', 'No owner', ['Not recorded'], ['Not recorded', 'Not qualified until a criterion is recorded']]);
  assert.deepEqual([rowOf(item()).who, rowOf(item({ owner: { user_id: 3, name: null } })).owner, rowOf(item({ next_action_on: null })).next.on], ['Go-to-market sprint · Priya N', 'Unnamed colleague', 'No date recorded']);
});

test('the list opens a row by its need, reads again on a change, and never says none when it failed', async () => {
  let answer = [{ detail: 'x' }, 503]; const opened = [];
  const m = await mounted(PartnerOpportunities, { turn: 0, onOpen: (id) => opened.push(id) }, () => answer, AS);
  shows(m, 'This does not mean there are none.'); hides(m, 'No opportunities yet');
  answer = [{ items: [item()], next_offset: 100, people: PEOPLE }]; await m.press('Retry');
  shows(m, 'Opportunities · 1+', 'Signed v2', 'Hand off the scope', 'Open Delivery');
  await m.press('Larchmont Bio'); assert.deepEqual(opened, ['101']);
  answer = [{ items: [item(), item({ need_id: 102, client: 'Ostrander' })], next_offset: null, people: PEOPLE }]; await m.press('Show more');
  assert.equal(new URL(m.calls.at(-1).url, 'http://x').searchParams.get('offset'), '100'); shows(m, 'Opportunities · 2', 'Ostrander');
  answer = [{ detail: 'x' }, 503]; await m.show({ turn: 1, onOpen() {} });
  shows(m, 'These could not be read again', 'Ostrander');
  answer = [{ items: [], next_offset: null, people: [] }]; await m.press('Read again'); shows(m, 'No opportunities yet'); hides(m, 'Open Delivery');
  await m.done();
});

test('an account with no partner profile gets no second message from the list', async () => {
  const m = await mounted(PartnerOpportunities, { onOpen() {} }, () => [{ detail: 'No partner profile attached to your account' }, 400], AS);
  assert.equal(m.text().trim(), ''); await m.done();
});

test('the owner and next action send only what changed, at the revision that was opened', async () => {
  const form = workForm(item(), PEOPLE);
  assert.deepEqual(form.body({ ...form.initial, owner_user_id: '2', next_action_on: '' }), { owner_user_id: 2, next_action_on: null });
  assert.deepEqual([form.body(form.initial), form.body({ ...form.initial, owner_user_id: '' })], [{}, { owner_user_id: null }]);
  assert.deepEqual(form.fields[0].options.map((x) => x.label), ['Nobody yet', 'Priya N', 'Tomas R', 'Unnamed colleague']);

  let record = detail({ uid: null, revision: 0, owner: null, buyer_criterion: null, next_action: null, next_action_on: null, qualified_on: null }), changed = 0;
  let put = [{ detail: 'Someone changed this opportunity after you opened it.', field: 'revision', code: 'opportunity_changed' }, 409];
  const m = await mounted(OpportunityWork, { needId: 101, onChanged: () => { changed += 1; } }, (c) => (c.method === 'GET' ? [record] : put), AS);
  shows(m, 'No owner', 'Not yet');
  await m.press('Record owner and next action'); await type(m, 'next_action', 'Book the call'); await m.submit();
  assert.deepEqual([m.calls.at(-1).method, m.calls.at(-1).body], ['PUT', { next_action: 'Book the call', revision: 0 }]); shows(m, 'Someone changed this opportunity');
  record = detail({ revision: 7 }); await m.press('Show the current record');
  shows(m, 'What you typed is still in the form'); put = [detail({ revision: 8, next_action: 'Book the call' })]; await m.submit();
  assert.deepEqual(m.calls.at(-1).body, { next_action: 'Book the call', revision: 7 }); shows(m, 'Saved.', 'Book the call'); assert.equal(changed, 1);
  await m.press('Change'); await m.press('Cancel'); shows(m, 'Nothing was changed.');
  await m.done();
});

test('a signed scope suggests a list from its lines, else its semicolons, else its commas', () => {
  assert.deepEqual(suggestItems('1. Market map\n\n- Pilot playbook, with notes\n• market map'), ['Market map', 'Pilot playbook, with notes']);
  assert.deepEqual(suggestItems('Audit, in full; Forecast model'), ['Audit, in full', 'Forecast model']);
  assert.deepEqual(suggestItems('Audit; in full\nForecast model'), ['Audit; in full', 'Forecast model']);
  assert.deepEqual(suggestItems('Market map, pilot playbook, and 1,000 leads'), ['Market map', 'pilot playbook', '1,000 leads']);
  assert.deepEqual([suggestItems(null), suggestItems('One thing'), suggestItems('x'.repeat(300))[0].length, suggestItems(Array.from({ length: 60 }, (_, i) => `Item ${i}`).join('\n')).length], [[], ['One thing'], 200, 50]);
  assert.deepEqual([handOffLabel(1), handOffLabel(3)], ['Hand off 1 deliverable', 'Hand off 3 deliverables']);
});

test('the hand-off sends the checked list once, names who delivers, and says the client was not told', async () => {
  let changed = 0, post = [{ detail: '“Pilot playbook” is already one of this client’s deliverables', field: 'items.1.title' }, 409];
  const m = await mounted(OpportunityWork, { needId: 101, onChanged: () => { changed += 1; } }, (c) => (c.method === 'GET' ? [detail()] : post), AS);
  await m.press('Hand off to Delivery');
  assert.deepEqual([m.props(field(m, 'items.0.title')).value, m.props(field(m, 'items.1.title')).value], ['Market map', 'Pilot playbook']);
  const sent = () => m.calls.filter((c) => c.method === 'POST').length;
  await m.submit(); shows(m, 'Choose who must deliver.'); assert.equal(sent(), 0);
  await type(m, 'starts_on', '2027-01-01'); shows(m, 'Choose who must deliver.'); await type(m, 'delivers_user_id', '2'); hides(m, 'Choose who must deliver.'); await type(m, 'items.0.due_on', '2027-01-08'); await type(m, 'starts_on', '2027-01-04');
  const remove = (n) => m.props(m.nodes().find((x) => m.props(x)?.['aria-label'] === `Remove deliverable ${n}`)); assert.equal(remove(1).disabled, false);
  await m.press('Add a line'); await m.submit(); shows(m, 'Name this deliverable, or remove its line.', 'Hand off 3 deliverables'); assert.equal(sent(), 0);
  await m.act(() => remove(3).onClick());
  await m.submit(); shows(m, 'is already one of this client’s deliverables'); hides(m, 'Show the current record');
  assert.equal(m.props(field(m, 'items.1.title'))['aria-invalid'], true);
  await type(m, 'items.1.title', ' Playbook '); post = [{ ...detail({ revision: 5, handed_off: { on: '2026-12-18', by: 'Priya N', starts_on: '2027-01-04' } }, { deliverables: [{ deliverable_id: 1 }] }), added: 2 }, 201]; await m.submit();
  assert.deepEqual(m.calls.at(-1).body, { delivers_user_id: 2, starts_on: '2027-01-04', items: [{ title: 'Market map', due_on: '2027-01-08' }, { title: 'Playbook', due_on: null }], revision: 4 });
  shows(m, '2 deliverables added to Delivery as Not sent. No message went to the client.', 'Handed off on 18 Dec 2026 by Priya N.', 'Delivery starts 4 Jan 2027.', 'Open in Delivery');
  assert.equal(changed, 1); assert.ok(!m.nodes().some((n) => n.tagName === 'BUTTON' && m.props(n)?.children === 'Hand off to Delivery'), 'it is offered once');
  await m.done();
});

test('the hand-off says why it waits, and is not offered before a signature or on a closed opportunity', async () => {
  const see = async (data, status) => { const m = await mounted(OpportunityWork, { needId: 101 }, () => [data, status], AS); const t = m.text(); await m.done(); return t; };
  const waits = await see(detail({ qualified_on: null }, { handoff: 'Record the owner first.' }));
  assert.ok(waits.includes('Record the owner first.') && !waits.includes('This can be done once'));
  const early = await see(detail({ scope: { state: 'sent', version: 1, on: '2026-12-16', price_cents: 1 } }, { handoff: 'Nothing is signed.' }));
  assert.ok(!early.includes('Hand off to Delivery') && !early.includes('Nothing is signed.'));
  const lost = await see(detail({ scope: { state: 'rejected', version: 1, on: null, price_cents: 1 } }, { closed: 'This proposal was lost.' }));
  assert.ok(lost.includes('This proposal was lost.') && !lost.includes('Change'));
  assert.equal((await see({ detail: 'No such opportunity' }, 404)).trim(), '', 'nothing to work is not an error');
  assert.ok((await see({ detail: 'x' }, 503)).includes('Retry'));
});

const fact = (over = {}) => ({ deliverable_id: 22, need_id: 102, opportunity_uid: 'o2', title: 'Forecast model', version: 'v2', sent_on: '2026-12-12', signed_off_on: null, due_on: '2026-12-10', delivers: { user_id: 2, name: 'Tomas R' }, state: 'sent', disputes: [], ...over });
const DISPUTE = { uid: 'x1', reason: 'The Q1 numbers are missing', on: '2026-12-17', version: 'v2', recorded_by: 'Priya N', answer: null, answered_on: null, answered_by: null };
const ANSWERED = { ...DISPUTE, answer: 'Added the Q1 numbers', answered_on: '2026-12-18', answered_by: 'Tomas R' };

test('a deliverable offers a dispute only once sent, an answer only while disputed, and neither once signed off', () => {
  const of = (over) => { const v = factView(fact(over)); return [v.step, v.dispute?.reason ?? null, v.past.length, v.line]; };
  assert.deepEqual(of({ state: 'not_sent', sent_on: null }), [null, null, 0, 'Delivered by Tomas R · Due 10 Dec 2026']);
  assert.deepEqual(of({}), ['dispute', null, 0, 'Delivered by Tomas R'], 'what was sent is no longer due');
  assert.deepEqual(of({ state: 'disputed', disputes: [ANSWERED, { ...DISPUTE, reason: 'Still wrong' }] }), ['answer', 'Still wrong', 1, 'Delivered by Tomas R']);
  assert.deepEqual(of({ state: 'signed_off', disputes: [DISPUTE], delivers: null, due_on: null }), [null, null, 0, ''], 'the client signed it off, so the dispute is over');
  assert.deepEqual([versionLabel('2'), versionLabel('v2'), versionLabel('final'), versionLabel(null)], ['v2', 'v2', 'final', undefined]);
});

/** The log's own use of the hook: every row's facts, and what a save puts back. */
function Log({ rows, stamp }) {
  const facts = useDeliveryFacts(rows, stamp);
  return React.createElement('div', null, facts.failed && React.createElement(FactsUnavailable, { onRetry: facts.load }), rows.map((r) => React.createElement(DeliveryFact, { key: r.id, fact: facts.facts[r.id], title: r.title, onSaved: (f) => (f ? facts.put(f) : facts.load()) })));
}
test('a dispute and its answer are recorded against the right deliverable, and say what they do not do', async () => {
  let get = [{ detail: 'x' }, 503], post = [fact({ state: 'disputed', disputes: [DISPUTE] }), 201];
  const m = await mounted(Log, { rows: [{ id: 22, title: 'Forecast model' }], stamp: 1 }, (c) => (c.method === 'GET' ? get : post), AS);
  shows(m, 'This does not mean there are none.'); hides(m, 'Client disputed');
  get = [{ items: [fact()] }]; await m.press('Try again'); hides(m, 'could not be read'); shows(m, 'Delivered by Tomas R');
  await m.press('Client disputed'); shows(m, 'Nothing is sent to the client.'); await m.submit(); shows(m, 'Say what the client disputes.');
  await type(m, 'reason', DISPUTE.reason); await type(m, 'on', '2026-12-17'); await m.submit();
  assert.deepEqual([m.calls.at(-1).url.replace(/^.*\/api/, ''), m.calls.at(-1).body], ['/partner/opportunities/deliverables/22/disputes', { reason: DISPUTE.reason, on: '2026-12-17' }]);
  shows(m, 'The client disputed this on 17 Dec 2026: The Q1 numbers are missing', 'Dispute recorded.');
  post = [fact({ disputes: [ANSWERED] })]; await m.press('Record how you put it right'); await type(m, 'answer', ANSWERED.answer); await type(m, 'on', '2026-12-18'); await m.submit();
  assert.deepEqual([m.calls.at(-1).method, m.calls.at(-1).url.replace(/^.*\/api/, ''), m.calls.at(-1).body], ['POST', '/partner/opportunities/deliverables/22/disputes/x1/answer', { answer: ANSWERED.answer, on: '2026-12-18' }]);
  shows(m, 'Only the client can sign it off.', 'Answered disputes · 1', 'Added the Q1 numbers', ', Tomas R'); hides(m, 'The client disputed this on');
  assert.ok(disputeForm().fields.concat(answerForm().fields).every((f) => f.required));
  get = [{ detail: 'x' }, 503]; await m.show({ rows: [{ id: 22, title: 'Forecast model' }], stamp: 2 }); shows(m, 'could not be read', 'Answered disputes · 1');
  await m.done();
});

test('a long log is read 300 at a time, and an empty one asks nothing', async () => {
  const rows = Array.from({ length: 301 }, (_, i) => ({ id: i + 1, title: `D${i}` }));
  const m = await mounted(Log, { rows, stamp: 1 }, () => [{ items: [] }], AS);
  assert.deepEqual(m.calls.map((c) => new URL(c.url, 'http://x').searchParams.get('ids').split(',').length), [300, 1]); await m.done();
  const none = await mounted(Log, { rows: [], stamp: 1 }, () => [{ items: [] }], AS); assert.equal(none.calls.length, 0); await none.done();
});

/** The real pages, with every other read answered empty. */
const page = (Zone, path, mine) => mounted(Zone, {}, (c) => { const u = new URL(c.url, 'http://x'); return mine(u.pathname.replace(/^\/api/, ''), c, u) ?? [{ items: [], passed: [], next_cursor: null }]; }, { ...AS, path });
const LEAD = { need_id: 103, title: 'Hiring plan', who: 'Quillon', receipts: [], source_label: 'Marketplace need', score: null, budget_max: 9000 };
const count = (m, path, method = 'GET') => m.calls.filter((c) => c.method === method && new URL(c.url, 'http://x').pathname === `/api${path}`).length;

test('Leads opens a lead’s owner and next action in the shared sheet, and reads the list again after a save or a pass', async () => {
  const lead = { need_id: 103, client: 'Quillon', title: 'Hiring plan', scope: { state: 'none' }, revision: 0, uid: null, owner: null, next_action: null };
  const m = await page(PartnerLeadsZone, '/pipeline/leads', (path, c) => (path === '/partner/pipeline/leads' && c.method === 'GET' ? [{ items: [LEAD], passed: [], open_count: 1 }]
    : path === '/partner/opportunities' ? [{ items: [], next_offset: null, people: PEOPLE }] : path === '/partner/opportunities/103' ? [detail(lead)] : null));
  const button = (label) => m.nodes().find((n) => n.tagName === 'BUTTON' && (m.props(n)?.['aria-label'] === label));
  const sheetOpen = () => m.nodes().some((n) => m.props(n)?.['data-testid'] === 'opportunity-work');
  assert.equal(count(m, '/partner/opportunities'), 1); assert.equal(sheetOpen(), false);
  await m.act(() => m.props(button('Next action: Quillon')).onClick()); await m.settle();
  assert.equal(sheetOpen(), true); assert.equal(count(m, '/partner/opportunities/103'), 1);
  await m.press('Record owner and next action'); await m.submit(); await m.settle();
  assert.equal(count(m, '/partner/opportunities'), 2, 'a save in the sheet reads the list again');
  await m.act(() => m.props(button('Close')).onClick()); await m.settle(); assert.equal(sheetOpen(), false);
  await m.press('Draft proposal'); assert.equal(sheetOpen(), true, 'a lead’s draft opens with the same record under it');
  await m.act(() => m.props(button('Close')).onClick()); await m.settle();
  await m.press('Pass'); await m.act(() => m.props(m.nodes().find((n) => m.props(n)?.type === 'radio')).onChange());
  await m.press('Pass on this lead'); await m.settle();
  assert.equal(count(m, '/partner/opportunities'), 3, 'a pass takes the lead off the list');
  await m.done();
});

test('a link to one opportunity opens it, and an account with no firm sees neither', async () => {
  const at = (path, none) => page(PartnerLeadsZone, path, (p) => (none ? [{ detail: 'No partner profile attached to your account' }, 400] : p === '/partner/opportunities/101' ? [detail()] : p === '/partner/pipeline/proposals' ? [{ items: [{ quote_id: 1, need_id: 101, client: 'Larchmont Bio', need_title: 'Sprint', status: 'accepted', state: 'Signed' }] }] : null));
  const m = await at('/pipeline/leads?opportunity=101'); shows(m, 'Owner and next action', 'Hand off to Delivery'); await m.done();
  const bad = await at('/pipeline/leads?opportunity=1x'); hides(bad, 'Owner and next action'); assert.equal(bad.calls.some((c) => c.url.includes('/opportunities/')), false); await bad.done();
  const none = await at('/pipeline/leads?opportunity=101', true); hides(none, 'Owner and next action'); await none.done();
});

test('Deliverables shows each row’s facts and what a dispute changes, and says when they could not be read', async () => {
  const row = { id: 22, title: 'Forecast model', version: 'v2', founder_name: 'Ostrander', sent_at: '2026-12-12', read_state: 'not_recorded', engagement_id: 902, engagement_uid: 'e2' };
  let facts = [{ detail: 'x' }, 503];
  const m = await page(PartnerDeliverablesZone, '/delivery/deliverables?view=all', (path, c) => (path === '/partner/delivery/deliverables' ? [{ items: [row, { ...row, id: 23, title: 'Rep playbook', sent_at: null }] }]
    : path === '/partner/opportunities/deliverables' ? facts : c.method === 'POST' ? [fact({ state: 'disputed', disputes: [DISPUTE] }), 201] : null));
  shows(m, 'Due dates, who delivers and client disputes could not be read.', 'Rep playbook'); hides(m, 'vv2');
  facts = [{ items: [fact()] }]; await m.press('Try again'); shows(m, 'Delivered by Tomas R'); hides(m, 'Disputed');
  await m.press('Client disputed'); await type(m, 'reason', DISPUTE.reason); await type(m, 'on', '2026-12-17'); await m.submit();
  shows(m, 'Disputed', 'The client disputed this on 17 Dec 2026'); await m.done();
  const usual = await page(PartnerDeliverablesZone, '/delivery/deliverables', (path) => (path === '/partner/delivery/deliverables' ? [{ items: [row, { ...row, id: 23, title: 'Rep playbook', sent_at: null }] }] : null));
  hides(usual, 'Rep playbook'); await usual.done();
});
