/** D10640 part 13 (#10640, COR-20): "Who does what" on Firm Settings, HQ's main account, and what each of the firm's pages says to someone whose function closes it or part of it. Synthetic people and clients. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mounted } from './_grow_opportunity_fixtures.mjs';
import FirmFunctions from '../src/pages/partner/FirmFunctions.jsx';
import FirmMainAccount from '../src/pages/admin/advisors/FirmMainAccount.jsx';
import { mainAccountView } from '../src/pages/admin/advisors/firmsModel.js';
import { firmFunctionsForm, personLine } from '../src/pages/partner/firmFunctionsModel.js';
import { firmCan, firmClosed, limitLine } from '../src/lib/firmLimits.js';
import PartnerLeadsZone from '../src/pages/partner/pipeline/LeadsZone.jsx';
import PartnerHealthZone from '../src/pages/partner/delivery/HealthZone.jsx';
import PartnerBoardZone from '../src/pages/partner/delivery/BoardZone.jsx';
import PartnerVisibilityZone from '../src/pages/partner/offers/VisibilityZone.jsx';
import PipelineCommandCentre from '../src/pages/partner/pipeline/PipelineCommandCentre.jsx';
import OpportunitySheet from '../src/pages/partner/pipeline/OpportunitySheet.jsx';
import OpportunityWork from '../src/pages/partner/pipeline/OpportunityWork.jsx';
import { rowOf } from '../src/pages/partner/pipeline/partnerOpportunitiesModel.js';
import EngagementLifecycle, { ledgerLine } from '../src/pages/partner/delivery/EngagementLifecycle.jsx';
import { DeliveryFact } from '../src/pages/partner/delivery/DeliveryFacts.jsx';
import { FirmFeed, FirmTiles, partnerTiles, usePartnerHome } from '../src/pages/partner/PartnerHomeP2.jsx';

const NO = 'Not part of what you do in this firm (delivery).';
const DENIED = [{ error: 'function_denied', message: NO, detail: NO }, 403];
const LIMITED = { functions: ['delivery'], reason: NO, can: ['deliverables', 'recovery', 'review'], hidden: ['prices', 'renewals', 'invoices', 'client contacts'] };
const FINANCE = { functions: ['finance'], reason: 'Not part of what you do in this firm (finance).', can: ['collection'], hidden: ['unsigned prices', 'client contacts'] };
const as = (path, id = 2) => ({ path, user: { id, role: 'partner', partner_id: 1 } });
const shows = (m, ...parts) => { const t = m.text(); for (const p of parts) assert.ok(t.includes(p), `expected “${p}” in: ${t}`); };
const hides = (m, ...parts) => { const t = m.text(); for (const p of parts) assert.ok(!t.includes(p), `did not expect “${p}” in: ${t}`); };
const node = (m, id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
const button = (m, label) => m.nodes().some((n) => n.tagName === 'BUTTON' && (n.textContent || m.props(n)?.children) === label);

// ── Firm Settings
const person = (user_id, name, functions = [], over = {}) => ({ user_id, name, main: false, in_firm: true, functions, ...over });
const FIRM = { can_set: true, functions: [], set_by: { user_id: 1, name: 'Priya N' }, note: null, people: [person(1, 'Priya N', [], { main: true }), person(2, 'Tomas R', ['delivery']), person(3, null)] };

test('the main account gives a colleague functions, and only the ticked ones are sent', async () => {
  let answer = [FIRM];
  const m = await mounted(FirmFunctions, {}, (c) => (c.method === 'GET' ? [FIRM] : answer), as('/account/portfolio/settings', 1));
  shows(m, 'You are your firm’s main account.', 'Main account. Does everything here.', 'Tomas R', 'Delivery', 'Unnamed account 3', 'Everything in the firm');
  assert.equal(m.nodes().filter((n) => n.tagName === 'BUTTON').length, 2, 'nobody changes the main account');
  await m.act(() => m.props(m.nodes().find((n) => m.props(n)?.['aria-label'] === 'Change what Tomas R does')).onClick()); shows(m, 'What Tomas R does here', 'With none, they do everything in the firm.');
  const box = (name) => m.nodes().find((n) => m.props(n)?.name === name);
  await m.act(() => m.props(box('finance')).onChange({ target: { checked: true, value: 'on' } }));
  answer = [{ message: 'Only the main account sets this.', detail: 'Only the main account sets this.', error: 'not_main_account' }, 403]; await m.submit();
  shows(m, 'Only the main account sets this.'); assert.deepEqual([m.calls.at(-1).method, new URL(m.calls.at(-1).url, 'http://x').pathname, m.calls.at(-1).body], ['PUT', '/api/partner/firm/people/2', { functions: ['delivery', 'finance'] }]);
  answer = [{ ...FIRM, people: [FIRM.people[0], person(2, 'Tomas R', ['delivery', 'finance']), FIRM.people[2]] }]; await m.submit();
  shows(m, 'Saved what Tomas R does.', 'Delivery, Finance'); await m.done();
});

test('someone who left can only be cleared, and no function is said as full access', () => {
  const left = person(9, 'Ana Q', ['sales'], { in_firm: false });
  assert.deepEqual([personLine(left), personLine(person(3, 'B')), firmFunctionsForm(left).note], ['Sales · left the firm', 'Everything in the firm', 'This person left the firm. Clear every box to end what they held.']);
  assert.deepEqual(firmFunctionsForm(left).body({ sales: false, delivery: false, support: false, finance: false }), []);
});

test('a colleague reads their own functions and who sets them, and can change nothing', async () => {
  const m = await mounted(FirmFunctions, {}, () => [{ can_set: false, functions: ['delivery'], set_by: { user_id: 1, name: 'Priya N' }, note: null, people: [person(2, 'Tomas R', ['delivery'])] }], as('/account/portfolio/settings'));
  shows(m, 'You:', 'Delivery', 'Priya N sets who does what in your firm.'); hides(m, 'You are your firm’s main account');
  assert.equal(m.nodes().filter((n) => n.tagName === 'BUTTON').length, 0); await m.done();
});

test('no main account, a failed read and no firm are three different answers', async () => {
  const note = 'No active account has your firm’s email. Ask Axal HQ to choose the main account.';
  let answer = [{ detail: 'x' }, 503];
  const m = await mounted(FirmFunctions, {}, () => answer, as('/account/portfolio/settings'));
  shows(m, 'Unavailable'); hides(m, 'You:');
  answer = [{ can_set: false, functions: [], set_by: null, note, people: [person(2, 'Tomas R')] }]; await m.press('Retry');
  shows(m, note, 'Everything in the firm'); hides(m, 'sets who does what'); await m.done();
  const none = await mounted(FirmFunctions, {}, () => [{ detail: 'No partner profile attached to your account' }, 400], as('/account/portfolio/settings'));
  assert.equal(none.text().trim(), '', 'the firm profile above already says it'); await none.done();
  const odd = await mounted(FirmFunctions, {}, () => [{}], as('/account/portfolio/settings')); shows(odd, 'Unavailable'); await odd.done();
});

// ── HQ
const ACCOUNTS = [{ user_id: 1, name: 'Priya N' }, { user_id: 2, name: null }];
test('HQ chooses a main account only when no active account has the firm’s email', async () => {
  assert.deepEqual(mainAccountView({ main_user_id: 1, settled_by: 'firm_email', accounts: ACCOUNTS }), { line: 'Priya N, because this account has the firm’s own email.', options: null });
  assert.equal(mainAccountView({ main_user_id: null, settled_by: null, accounts: [] }).options, null);
  let put = [{ message: 'That account left the firm.', detail: 'That account left the firm.', error: 'x' }, 409];
  const m = await mounted(FirmMainAccount, { firmId: 7, stamp: 1 }, (c) => (c.method === 'GET' ? [{ partner_id: 7, main_user_id: null, settled_by: null, accounts: ACCOUNTS }] : put), { path: '/admin/advisors', user: { id: 9, role: 'admin' } });
  shows(m, 'Nobody yet.', 'Unnamed account 2'); assert.equal(m.props(node(m, 'ap-firm-main-save')).disabled, true);
  const pick = (value) => m.act(() => m.props(node(m, 'ap-firm-main-pick')).onChange({ target: { value } }));
  await pick('2'); await m.press('Save'); shows(m, 'That account left the firm.'); hides(m, 'Saved.');
  assert.deepEqual([m.calls.at(-1).url.split('?')[0].replace(/^https?:\/\/[^/]+/, ''), m.calls.at(-1).body], ['/api/admin/partners/firms/7/main-account', { user_id: 2 }]);
  put = [{ partner_id: 7, main_user_id: 2, settled_by: 'hq', accounts: ACCOUNTS }]; await m.press('Save'); shows(m, 'Saved.', 'Unnamed account 2, chosen by Axal HQ.');
  put = [{ partner_id: 7, main_user_id: null, settled_by: null, accounts: ACCOUNTS }]; await pick(''); await m.press('Save'); assert.deepEqual(m.calls.at(-1).body, { user_id: null });
  const reads = () => m.calls.filter((c) => c.method === 'GET').length, before = reads(); await m.show({ firmId: 7, stamp: 2 }); assert.equal(reads(), before + 1, 'attaching an account reads it again');
  await m.done();
  for (const answer of [[{}, 503], [{}]]) { const failed = await mounted(FirmMainAccount, { firmId: 7 }, () => answer, { path: '/admin/advisors', user: { id: 9, role: 'admin' } }); shows(failed, 'Unavailable'); hides(failed, 'Nobody yet'); await failed.done(); }
});

// ── What a closed page says
test('the refusal is known by the Worker’s sentence, and the line says what is hidden and what can be changed', () => {
  assert.deepEqual([firmClosed(new Error(NO)), firmClosed(NO), firmClosed(new Error('Forbidden')), firmClosed(null)], [NO, NO, null, null]);
  assert.deepEqual([firmCan(null, 'scope'), firmCan(LIMITED, 'scope'), firmCan(LIMITED, 'recovery')], [true, false, true]);
  assert.equal(limitLine(LIMITED, 'deliverables'), 'You do delivery in this firm. Hidden from you here: prices, renewals, invoices and client contacts.');
  assert.equal(limitLine(FINANCE, 'renewal'), 'You do finance in this firm. Hidden from you here: unsigned prices and client contacts. You can read this page, but not change it.');
  assert.deepEqual([limitLine(null, 'scope'), limitLine({ functions: [] })], [null, null]);
});

test('a closed zone is refused with the way to who sets it, never empty and never a Retry', async () => {
  for (const [Zone, path] of [[PartnerLeadsZone, '/pipeline/leads'], [PartnerBoardZone, '/delivery/board'], [PartnerVisibilityZone, '/offers/visibility']]) {
    const m = await mounted(Zone, {}, (c) => (c.url.includes('/partner/opportunities') || !c.url.includes('/api/partner') ? [{ items: [], tasks: [], next_offset: null, people: [] }] : DENIED), as(path));
    const closed = node(m, 'firm-closed'); assert.ok(closed, path); shows(m, NO, 'This does not mean there is nothing here.', 'See who sets this');
    hides(m, 'did not load', 'could not be read', 'No open lead right now'); assert.ok(!button(m, 'Try again') && !button(m, 'Retry'), path); await m.done();
  }
});

test('a page read in part says so, and cannot be narrowed by what is hidden', async () => {
  const read = (limited) => mounted(PartnerHealthZone, {}, () => [{ items: [], limited }], as('/delivery/health'));
  const chip = (m) => { const p = m.props(node(m, 'filter-health-renewing-soon')); return [Boolean(p.disabled), p.title]; };
  const m = await read(LIMITED); shows(m, 'You do delivery in this firm.'); hides(m, 'You can read this page'); assert.deepEqual(chip(m), [true, NO]); await m.done();
  const full = await read(undefined); hides(full, 'in this firm.'); assert.equal(chip(full)[0], false); await full.done();
});

test('Pipeline refused whole is one answer; refused in part, each figure says so and none is a zero', async () => {
  let rail; const all = await mounted(PipelineCommandCentre, { onView: (v) => { rail = v; } }, () => DENIED, as('/pipeline'));
  shows(all, NO, 'See who sets this'); hides(all, 'could not be read', 'Unavailable'); assert.equal(rail.rail.text, NO); await all.done();
  const no = [{ error: 'function_denied', message: FINANCE.reason, detail: FINANCE.reason }, 403];
  const m = await mounted(PipelineCommandCentre, { onView: () => {} }, (c) => (c.url.includes('/retainers') ? [{ items: [], limited: FINANCE }] : no), as('/pipeline'));
  shows(m, 'It is not a zero.'); hides(m, 'Unreadable', 'Unavailable', 'It is unknown'); assert.equal(m.props(node(m, 'pipeline-movement'))['data-state'], 'refused'); await m.done();
});

test('Partner Studio: a refused read is refused in its tile and the feed, and is not asked for again', async () => {
  let failed = true;
  const Home = () => { const { state, load } = usePartnerHome(false); return React.createElement('div', null, state.status === 'ready' && [React.createElement(FirmTiles, { key: 't', reads: state.reads, onRetry: load }), React.createElement(FirmFeed, { key: 'f', reads: state.reads, onRetry: load })], React.createElement('button', { type: 'button', onClick: load }, 'Again')); };
  const m = await mounted(Home, {}, (c) => (c.url.includes('/retainers') ? DENIED : c.url.includes('/capacity') && failed ? [{ detail: 'x' }, 503] : [{ items: [], people: [], engagements: [] }]), as('/studio'));
  shows(m, NO, 'The feed leaves out retainers', 'Over capacity could not be read'); hides(m, 'Nothing is at risk'); assert.ok(node(m, 'feed-refused'));
  const asked = (part) => m.calls.filter((c) => c.url.includes(part)).length, before = asked('/retainers');
  failed = false; await m.press('Again'); assert.deepEqual([asked('/retainers'), asked('/capacity')], [before, 2]); shows(m, NO, 'The feed leaves out retainers'); hides(m, 'could not be read', 'Nothing is at risk'); await m.done();
  assert.equal(partnerTiles({ status: 'ready', reads: { board: null, retainers: null, capacity: null, refused: { board: NO, retainers: NO, capacity: NO } } }, () => {}).firm_tiles.state, 'ready', 'all refused is not a failed module');
});

// ── Opportunities
const item = (over = {}) => ({ need_id: 101, uid: 'o1', client: 'Larchmont Bio', title: 'Go-to-market sprint', need_open: false, revision: 4, owner: { user_id: 1, name: 'Priya N' }, buyer_criterion: null, next_action: null, next_action_on: null, next_action_reason: null, qualified_on: null,
  scope: { state: 'signed', version: 2, on: '2026-12-15', price_cents: null, price_reason: NO }, deliverables: { state: 'not_sent', total: 1, sent: 0, signed_off: 0, disputed: 0, on: null }, collection: { state: 'denied', reason: NO }, renewal: { state: 'denied', reason: NO }, handed_off: { on: '2026-12-16' }, engagement_uid: 'e1', ...over });

test('a denied state on an opportunity says it is not shown, with why, and never None or Not invoiced', () => {
  const r = rowOf(item({ next_action_reason: FINANCE.reason }));
  for (const cell of [r.collection, r.renewal, r.next, r.criterion]) { const chips = cell.chips || [cell.chip]; assert.deepEqual([chips.map((c) => c.word), /^Not part of what you do/.test(cell.note)], [['Not shown to you'], true]); }
  assert.equal(rowOf(item()).next.chip.word, 'Not recorded', 'nobody recorded one, and this person may know that');
});

test('the sheet still opens for someone whose Pipeline pages are closed, with the controls they have', async () => {
  const detail = { opportunity: item(), people: [], closed: null, need: null, scope_text: 'Market map', versions: [], deliverables: [], handoff: null, limited: LIMITED };
  const m = await mounted(OpportunitySheet, { opportunity: { needId: 101 }, onClose() {}, onChanged() {} }, (c) => (c.url.includes('/partner/opportunities/101') ? [detail] : DENIED), as('/pipeline/leads?opportunity=101'));
  shows(m, 'Larchmont Bio', 'Not shown to you', 'You do delivery in this firm.'); hides(m, 'could not be read'); assert.ok(!button(m, 'Change')); await m.done();
  const byQuote = await mounted(OpportunitySheet, { opportunity: { quoteId: 5 }, onClose() {} }, () => DENIED, as('/pipeline')); shows(byQuote, NO, 'See who sets this'); hides(byQuote, 'could not be read'); await byQuote.done();
  const signed = { engagement_id: 9, need_id: 101, founder_name: 'Larchmont Bio', need_title: 'Go-to-market sprint', retainer: { active: true } };
  const part = await mounted(OpportunitySheet, { opportunity: { engagementId: 9 }, onClose() {} }, (c) => (c.url.includes('/retainers') ? [{ items: [signed], limited: FINANCE }] : c.url.includes('/partner/opportunities/101') ? [{ ...detail, limited: FINANCE }] : DENIED), as('/pipeline'));
  shows(part, 'Larchmont Bio', 'Not shown: Leads, Proposals, Negotiations.'); hides(part, 'could not be read'); await part.done();
  const full = await mounted(OpportunityWork, { needId: 101 }, () => [{ ...detail, limited: undefined }], as('/pipeline/leads', 1)); assert.ok(button(full, 'Change')); hides(full, 'in this firm.'); await full.done();
});

// ── Delivery
test('an invoice this person may not open is not said to have no number, and each step needs its function', async () => {
  const row = { id: 7, engagement_id: 7, uid: 'e7', status: 'invoiced', invoice_id: null, invoiced_at: null };
  assert.equal(ledgerLine(row, LIMITED), 'Invoice issued. Its number and date are not shown to you.'); assert.match(ledgerLine(row, null), /no number recorded/i);
  const labels = async (limited, status) => { const m = await mounted(EngagementLifecycle, { rows: [{ ...row, status, founder_name: 'Larchmont Bio', need_title: 'Sprint' }], client: {}, limited }, () => [{}], as('/delivery/board')); const n = m.nodes().filter((x) => x.tagName === 'BUTTON').length; await m.done(); return n; };
  assert.deepEqual([await labels(null, 'accepted'), await labels(LIMITED, 'accepted'), await labels(FINANCE, 'accepted'), await labels(FINANCE, 'delivered'), await labels(LIMITED, 'delivered')], [3, 2, 0, 1, 0]);
});

test('only a function that answers disputes is offered one', async () => {
  const fact = { deliverable_id: 3, need_id: 101, title: 'Model', state: 'sent', sent_on: '2026-12-10', due_on: null, delivers: null, disputes: [] };
  for (const [limited, offered] of [[null, true], [LIMITED, true], [FINANCE, false]]) { const m = await mounted(DeliveryFact, { fact, title: 'Model', onSaved() {}, limited }, () => [{}], as('/delivery/deliverables')); assert.equal(m.nodes().some((n) => m.props(n)?.['aria-label'] === 'Client disputed: Model'), offered); await m.done(); }
});
