/**
 * D7857 (#7857, boards RCN-01 to RCN-03) — partnership prospects on screen: the Track action on a company
 * and never on a fund, the create sheet, the list and one prospect. Every read and write is stubbed with
 * bracketed samples in the shape `present()` answers (`services/researchPartnershipProspects.ts`, D7846);
 * nothing reaches a Worker. The browser pass against the real Worker is
 * `frontend/tests/visual/research_prospects_7857.spec.mjs`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import React, { act } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { api } from '../src/lib/api.js';
import { researchCompaniesApi } from '../src/lib/api/researchCompanies.js';
import { researchCompanyFactsApi } from '../src/lib/api/researchCompanyFacts.js';
import { researchCompanyPublishersApi } from '../src/lib/api/researchCompanyPublishers.js';
import { researchPartnershipProspectsApi as prospectsApi } from '../src/lib/api/researchPartnershipProspects.js';
import ResearchActions from '../src/pages/research/ResearchActions.jsx';
import ProspectList from '../src/pages/research/prospects/ProspectList.jsx';
import ProspectDetail from '../src/pages/research/prospects/ProspectDetail.jsx';
import '../src/pages/research/prospects/TrackSheet.jsx';
import '../src/pages/research/prospects/ProspectSheets.jsx';
import {
  countLine, criteria, dueWords, editBody, editDraft, evidenceByField, isServed, listView, localDay, overlapWords, readAll, rebase, saveFailure,
  sortProspects, standing, stateBody, trackBody, trackProblem, typedIsKept,
} from '../src/pages/research/prospects/prospectsRead.js';
import researchProspectsRoutes from '../src/routes/researchProspects.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

const OBJECTIVES = [['integration', 'Integration'], ['distribution', 'Distribution'], ['referral', 'Referral'], ['implementation', 'Implementation'],
  ['service_delivery', 'Service delivery'], ['manufacturing_or_supply', 'Manufacturing or supply'], ['co_marketing', 'Co-marketing'], ['other', 'Other']].map(([key, label]) => ({ key, label }));
const STATES = [['proposed', 'Proposed'], ['publicly_reported', 'Publicly reported'], ['privately_confirmed', 'Privately confirmed']].map(([key, label]) => ({ key, label }));
const VOCABULARY = { objectives: OBJECTIVES, partnership_states: STATES, not_available: [{ key: 'authorized_overlap', label: 'Authorized overlap' }], limits: {} };
const company = (over = {}) => ({ uid: 'co-h', saved_name: '[Halden Grid]', current_name: '[Halden Grid]', renamed: false, state: 'listed', state_label: 'Listed', ...over });
const NO_BASIS = { url: null, passage: null, note: null, supplied_by: null, checked: false };
const P = (over = {}) => ({
  uid: 'p-h', company: company(), venture_id: null, objective: 'integration', objective_label: 'Integration', objective_other: null,
  partnership_state: 'proposed', partnership_state_label: 'Proposed', partnership_state_basis: NO_BASIS, links: [],
  rationale: null, rationale_withheld: false, notes: null, notes_withheld: false, status: 'open', status_label: 'Open', closed_on: null,
  next_action: '[Read their API notes]', next_action_due: '2026-11-28', version: 1, created_at: '2026-11-19T09:00:00.000Z', updated_at: '2026-11-19T09:00:00.000Z', ...over,
});
const ALL = [
  P(),
  P({ uid: 'p-q', company: company({ uid: 'co-q', saved_name: '[Quarry AI]', current_name: '[Quarry AI]' }), objective: 'co_marketing', objective_label: 'Co-marketing', next_action: null, next_action_due: null }),
  P({ uid: 'p-k', company: company({ uid: 'co-k', saved_name: '[Kestrel Robotics]', current_name: '[Kestrel Robotics]' }), objective: 'distribution', objective_label: 'Distribution', next_action_due: '2026-11-18' }),
  P({ uid: 'p-b', company: company({ uid: 'co-b', saved_name: '[Brightline Logistics]', current_name: '[Brightline Freight]', renamed: true }), next_action_due: '2026-12-04' }),
  P({ uid: 'p-t', company: company({ uid: 'co-t', saved_name: '[Tessel Foundry]', state: 'held', current_name: '[Tessel Foundry]' }), next_action_due: null }),
  P({ uid: 'p-w', company: company({ uid: 'co-w', saved_name: '[Withdrawn Works]', state: 'withdrawn', current_name: null }), status: 'closed', status_label: 'Closed', closed_on: '2026-11-12' }),
];
const DETAIL = (prospect = P(), over = {}) => ({
  prospect,
  partner_discovery: { state: 'read', label: 'Partner discovery', status: 'needs_research', status_label: 'Needs research', supported: [{ field: 'integration_listing', label: 'Integration listing' }], unknown: [{ field: 'partner_programme', label: 'Partner programme', status_label: 'Not recorded' }] },
  overlap: { state: 'no_link_found', label: 'None of your saved analyses links to this company', matches: [] },
  ...over,
});
const COMPLETENESS = { jobs: { partner_discovery: { fields: [
  { field: 'integration_listing', evidence: [{ key: 'f1', value: '[Publishes developer documentation]', source: { url: 'https://haldengrid.example/dev', publisher: '[Halden Grid site]' }, published_at: null, retrieved_at: '2026-11-09' }] },
  { field: 'partner_programme', evidence: [] },
] } } };
const RECORD = { item: { uid: 'co-h', name: '[Halden Grid]', website: 'https://haldengrid.example', country: 'Norway', sector_label: 'energy storage', source_name: 'Wikidata', source_license: 'CC0 1.0', source_url: 'https://www.wikidata.example/Q1', as_of: '2026-11-01' } };
const refusal = (status, code, message = 'Refused.', data = null) => Object.assign(new Error(message), { status, code, data });

const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const text = (m, id) => textOf(byTid(m, id));
const settle = async (m) => { for (let i = 0; i < 8; i += 1) await m.flush(); };
const press = async (m, id) => { const n = byTid(m, id); assert.ok(n, `no ${id}`); await act(async () => { m.props(n).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(m); };
const change = async (m, id, value) => { const n = byTid(m, id); assert.ok(n, `no ${id}`); await act(async () => { m.props(n).onChange({ target: { value } }); }); await settle(m); };
const formOf = (m, id) => { for (let n = byTid(m, id); n; n = n.parentNode) if (n.tagName === 'FORM') return n; return m.nodes().find((n) => n.tagName === 'FORM'); };
const submit = async (m, form) => { await act(async () => { m.props(form).onSubmit({ preventDefault() {} }); }); await settle(m); };

/** Mount with stubs; `over` replaces a client method. Everything is put back by `done()`. */
async function mount(element, url, over = {}, role = 'founder') {
  const targets = {
    vocabulary: [prospectsApi, async () => VOCABULARY], create: [prospectsApi, async () => ({ created: true, prospect: P() })],
    list: [prospectsApi, async () => ({ items: ALL, total: ALL.length, next_offset: null })], read: [prospectsApi, async () => DETAIL()],
    update: [prospectsApi, async () => ({ prospect: P({ version: 2 }) })], close: [prospectsApi, async () => ({ prospect: P({ version: 2, status: 'closed', status_label: 'Closed', closed_on: '2026-11-21' }) })],
    get: [researchCompaniesApi, async () => RECORD], completeness: [researchCompanyFactsApi, async () => COMPLETENESS],
    listProjects: [api, async () => [{ id: 7, name: '[Northwind Labs]' }]],
  };
  const real = Object.entries(targets).map(([k, [o]]) => [o, k, o[k]]);
  const publishers = researchCompanyPublishersApi.list;
  researchCompanyPublishersApi.list = async () => ({ publishers: [] });
  for (const [k, [o, fn]] of Object.entries(targets)) o[k] = over[k] || fn;
  const m = await mountContracts(element, url, { id: 1, role });
  await settle(m);
  m.done = async () => { await m.unmount(); for (const [o, k, fn] of real) o[k] = fn; researchCompanyPublishersApi.list = publishers; };
  return m;
}
const ITEM = { uid: 'co-h', name: '[Halden Grid]' };
const profile = (over) => mount(h(ResearchActions, { kind: 'company', item: ITEM }), '/research/companies/company/co-h', over);
const list = (over) => mount(h(ProspectList, {}), '/research/prospects', over);
const detail = (over, uid = 'p-h') => mount(h(React.Fragment, null, h(Link, { to: '/research/prospects/p-b', 'data-testid': 'go-b' }, 'b'), h(Routes, null, h(Route, { path: '/research/prospects/:uid', element: h(ProspectDetail, {}) }))), `/research/prospects/${uid}`, over);

// ---------------------------------------------------------------- the readings

test('due words follow the calendar day, and nothing recorded says so', () => {
  const today = '2026-11-21';
  assert.deepEqual([dueWords(ALL[2], today).label, dueWords(ALL[2], today).sub], ['Overdue by 3 days', 'was due 18 Nov 2026']);
  assert.equal(dueWords(P({ next_action_due: '2026-11-20' }), today).label, 'Overdue by 1 day');
  assert.equal(dueWords(P({ next_action_due: today }), today).label, 'Due today');
  assert.equal(dueWords(P(), today).label, 'Due 28 Nov 2026');
  assert.equal(dueWords(P({ next_action_due: null }), today).label, 'No due date');
  assert.equal(dueWords(ALL[1], today).label, 'No next action');
  assert.equal(dueWords(ALL[5], today).label, 'Closed 12 Nov 2026', 'a closed prospect is never overdue');
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});

test('the list is ordered by due date with overdue first, closed last, and counted per status and objective', () => {
  assert.deepEqual(sortProspects(ALL).map((p) => p.uid), ['p-k', 'p-h', 'p-b', 'p-q', 'p-t', 'p-w']);
  const v = listView(ALL, { status: 'open', objective: 'integration' });
  assert.deepEqual(v.counts, { open: 5, closed: 1, all: 6 });
  assert.deepEqual(v.rows.map((p) => p.uid), ['p-h', 'p-b', 'p-t']);
  assert.deepEqual(v.objectives.map((o) => [o.label, o.n]), [['Co-marketing', 1], ['Distribution', 1], ['Integration', 3]]);
  assert.equal(listView(ALL, { status: 'closed', objective: 'distribution' }).objectives.find((o) => o.key === 'distribution').n, 0, 'a chosen objective stays choosable');
  assert.equal(countLine(5, 'open', 6), '5 open prospects, of 6 you track.');
  assert.equal(countLine(1, 'all', 1), '1 prospect, of 1 you track.');
});

test('every page is read; one failed page fails the read; a list past the cap says it is not whole', async () => {
  const asked = [];
  const pages = async ({ limit, offset }) => { asked.push([limit, offset]); return offset ? { items: [ALL[1]], total: 101, next_offset: null } : { items: [ALL[0], ALL[1]], total: 101, next_offset: 100 }; };
  const got = await readAll(pages);
  assert.deepEqual(asked, [[100, 0], [100, 100]]);
  assert.deepEqual([got.items.length, got.total, got.complete], [2, 101, true], 'a row that moved between pages is listed once');
  await assert.rejects(readAll(async ({ offset }) => { if (offset) throw refusal(503); return { items: [ALL[0]], total: 101, next_offset: 100 }; }));
  await assert.rejects(readAll(async () => ({})), /not a list/);
  assert.equal((await readAll(async ({ offset }) => ({ items: [P({ uid: `p${offset}` })], total: 5000, next_offset: offset + 100 }))).complete, false);
});

test('bodies carry what was typed and nothing else', () => {
  const draft = { objective: 'integration', objective_other: 'stale words', venture_id: '7', next_action: ' Read ', due_on: '', rationale: '' };
  assert.deepEqual(trackBody('co-h', draft), { company_uid: 'co-h', objective: 'integration', venture_id: 7, next_action: 'Read' });
  assert.equal(trackBody('co-h', { ...draft, objective: 'other' }).objective_other, 'stale words');
  assert.equal(trackProblem({ objective: '' }).field, 'objective');
  assert.equal(trackProblem({ objective: 'other', objective_other: '  ' }).field, 'objective_other');
  assert.equal(trackProblem(draft), null);
  const base = editDraft(P());
  assert.deepEqual(editBody({ ...base, next_action: '', objective: 'referral' }, base, ['objective', 'objective_other', 'next_action', 'due_on'], 3), { version: 3, next_action: null, objective: 'referral' });
  assert.deepEqual(stateBody({ partnership_state: 'proposed', state_basis_url: 'x', state_basis_passage: 'y', state_basis_note: 'z' }, 2), { version: 2, partnership_state: 'proposed' });
  assert.deepEqual(stateBody({ partnership_state: 'privately_confirmed', state_basis_url: 'x', state_basis_passage: 'y', state_basis_note: 'z' }, 2), { version: 2, partnership_state: 'privately_confirmed', state_basis_note: 'z' });
  // The newer copy keeps the typed field and takes every field left alone.
  const next = rebase({ ...base, next_action: 'mine' }, base, P({ next_action: 'theirs', next_action_due: '2026-12-01' }));
  assert.deepEqual([next.next_action, next.due_on], ['mine', '2026-12-01']);
  assert.equal(typedIsKept(draft, P({ next_action: 'Read' })), true);
  assert.equal(typedIsKept(draft, P({ next_action: 'Else' })), false);
});

test('a refusal, a stale edit and an unanswered save are three different answers', () => {
  const stale = refusal(409, 'version_stale', 'x', { error: 'version_stale', prospect: P({ version: 5 }) });
  assert.equal(saveFailure(stale).kind, 'stale');
  assert.equal(saveFailure(refusal(409, 'prospect_exists', 'You already keep it.')).kind, 'refused');
  assert.match(saveFailure(refusal(422, 'partnership_basis_required'), { stateLabel: 'Proposed' }).message, /needs a link and the passage.*The state stays Proposed/);
  for (const e of [new Error('network'), refusal(503), refusal(408), refusal(429)]) assert.equal(saveFailure(e).kind, 'failed');
  assert.match(saveFailure(refusal(404)).message, /nothing was saved/);
});

test('company standing, overlap and criteria never turn an unknown into a no', () => {
  assert.equal(standing(company()), null);
  assert.equal(standing(company({ state: 'held' })).label, 'On hold');
  assert.equal(standing(company({ state: 'withdrawn' })).label, 'Withdrawn');
  assert.equal(standing(company({ state: null })).tone, 'un');
  assert.deepEqual(['listed', 'listed_reviewed', 'held', 'withdrawn', 'excluded', 'not_found', 'unreadable'].map((state) => isServed({ state })), [true, true, true, false, false, false, false]);
  assert.equal(overlapWords({ state: 'no_link_found', matches: [] }, 'X').kind, 'not_assessed');
  assert.equal(overlapWords(null, 'X').kind, 'unknown');
  assert.equal(overlapWords({ state: 'possible_overlap', matches: [{ role: 'competitor' }] }, 'X').matches[0].role_words, 'listed as a competitor in your analysis');
  assert.equal(criteria({ state: 'unreadable' }, null), null);
  assert.equal(criteria(DETAIL().partner_discovery, null).supported[0].evidence, null, 'evidence that was not read is not an empty list');
  assert.equal(criteria(DETAIL().partner_discovery, evidenceByField(COMPLETENESS)).supported[0].evidence.length, 1);
  assert.throws(() => evidenceByField({}));
});

// ---------------------------------------------------------------- the routes and the gate

test('the routes carry the Companies gate and its research role', () => {
  const seen = [];
  const run = (effectiveRole, user) => {
    const tree = researchProspectsRoutes({ guard: (roles, el) => { seen.push(roles); return el; }, labRoles: (roles, o) => { assert.deepEqual(o, { preview: false }); return roles; }, effectiveRole, user });
    return React.Children.toArray(tree.props.children).map((r) => [r.props.path, r.props.element.props.role]);
  };
  assert.deepEqual(run('founder', { role: 'founder' }), [['/research/prospects', 'founder'], ['/research/prospects/:uid', 'founder']]);
  assert.deepEqual(seen, [['admin', 'founder', 'advisor'], ['admin', 'founder', 'advisor']]);
  assert.equal(run('advisor', { role: 'advisor' })[0][1], 'advisor');
  assert.equal(run('investor', { role: 'investor', licences: ['investor', 'founder'] })[0][1], 'founder', 'a held founder licence reads in the founder shell, as Companies does');
  const gate = /\/research\/companies" element=\{guard\((labRoles\([^)]*\))/.exec(read('App.jsx'))[1];
  assert.equal(read('routes/researchProspects.jsx').split(`guard(${gate}`).length - 1, 2);
});

test('a company offers Track; a fund, and every fund file, never does', async () => {
  let m = await profile();
  assert.equal(text(m, 'button-track-prospect'), 'Track as partnership prospect');
  assert.equal(!byTid(m, 'track-prospect'), true, 'no sheet before the press');
  await m.done();
  m = await mount(h(ResearchActions, { kind: 'fund', item: { uid: 'f1', name: '[Fund]' } }), '/research/funds/catalog/f1');
  assert.equal(!byTid(m, 'button-track-prospect'), true);
  await m.done();
  for (const f of readdirSync(new URL('../src/pages/research/', import.meta.url)).filter((n) => /^fund/i.test(n))) assert.doesNotMatch(read(`pages/research/${f}`), /prospects\/|Track as partnership/, f);
  assert.match(read('pages/research/prospects/TrackProspect.jsx'), /lazy\(\(\) => import\('\.\/TrackSheet\.jsx'\)\)/);
  assert.match(read('pages/research/ResearchHome.jsx'), /to="\/research\/prospects"/);
});

// ---------------------------------------------------------------- the create sheet

test('one flow makes one prospect: two presses are one request, and the button says what was tracked', async () => {
  const sent = [];
  let answer;
  const m = await profile({ create: (body) => { sent.push(body); return new Promise((r) => { answer = r; }); } });
  await press(m, 'button-track-prospect');
  assert.match(text(m, 'prospect-track-state'), /Partnership state .*Proposed/);
  assert.equal(text(m, 'prospect-owner'), 'You');
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.equal(sent.length, 0);
  assert.equal(text(m, 'prospect-problem'), 'Choose an objective.');
  await change(m, 'prospect-objective-integration', 'integration');
  await change(m, 'prospect-venture', '7');
  await change(m, 'prospect-next', '[Read their API notes]');
  await change(m, 'prospect-due-on', '2026-11-28');
  await change(m, 'prospect-rationale', '[secret reason]');
  await submit(m, byTid(m, 'prospect-track-form'));
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.deepEqual(sent, [{ company_uid: 'co-h', objective: 'integration', venture_id: 7, next_action: '[Read their API notes]', due_on: '2026-11-28', rationale: '[secret reason]' }]);
  assert.equal(text(m, 'prospect-track-save'), 'Tracking…');
  await act(async () => { answer({ created: true, prospect: P() }); });
  await settle(m);
  assert.equal(!byTid(m, 'track-prospect'), true);
  assert.equal(text(m, 'prospect-tracked-said'), 'Tracked [Halden Grid] for Integration.');
  assert.match(text(m, 'prospect-tracked'), /Proposed · Tracked · Integration/);
  await m.done();
});

test('Other is not sent without its description', async () => {
  const sent = [];
  const m = await profile({ create: async (b) => { sent.push(b); return { created: true, prospect: P() }; } });
  await press(m, 'button-track-prospect');
  await change(m, 'prospect-objective-other', 'other');
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.equal(sent.length, 0);
  assert.equal(text(m, 'prospect-problem'), 'Say what the partnership would be for.');
  await change(m, 'prospect-objective-other-text', '[Joint pilot]');
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.equal(sent[0].objective_other, '[Joint pilot]');
  await m.done();
});

test('a lost answer keeps the words; trying again meets the first prospect and makes no second', async () => {
  const stored = [];
  const m = await profile({ create: async (b) => {
    if (!stored.length) { stored.push(P({ next_action: b.next_action, next_action_due: null })); throw new Error('Failed to fetch'); }
    return { created: false, prospect: stored[0] };
  } });
  await press(m, 'button-track-prospect');
  await change(m, 'prospect-objective-integration', 'integration');
  await change(m, 'prospect-next', '[typed]');
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.match(text(m, 'prospect-save-failure'), /Not saved.*What you typed is kept\. Trying again makes no second prospect\./);
  assert.equal(m.props(byTid(m, 'prospect-next')).value, '[typed]');
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.equal(stored.length, 1);
  assert.match(text(m, 'prospect-existing'), /You already track \[Halden Grid\] for Integration\. Nothing new was made\./);
  assert.equal(!byTid(m, 'prospect-existing-typed'), true, 'the first save did keep what was typed');
  assert.ok(byTid(m, 'prospect-existing-open'));
  assert.equal(!byTid(m, 'prospect-tracked'), true, 'the page does not claim it tracked anything new');
  await m.done();
});

test('tracking a closed pair opens it as it was, and only Reopen reopens it', async () => {
  const sent = [];
  const closed = P({ status: 'closed', status_label: 'Closed', closed_on: '2026-11-12', version: 4, next_action: '[older]' });
  const m = await profile({ create: async () => ({ created: false, prospect: closed }), update: async (uid, b) => { sent.push([uid, b]); return { prospect: P({ version: 5 }) }; } });
  await press(m, 'button-track-prospect');
  await change(m, 'prospect-objective-integration', 'integration');
  await change(m, 'prospect-next', '[newer]');
  await submit(m, byTid(m, 'prospect-track-form'));
  assert.match(text(m, 'prospect-existing'), /You closed this prospect on 12 Nov 2026\. It opens as it was\./);
  assert.match(text(m, 'prospect-existing-typed'), /was not added/);
  assert.equal(sent.length, 0);
  await press(m, 'prospect-existing-reopen');
  assert.deepEqual(sent, [['p-h', { version: 4, status: 'open' }]]);
  assert.match(text(m, 'prospect-existing'), /Reopened/);
  await press(m, 'prospect-existing-back');
  assert.equal(m.props(byTid(m, 'prospect-next')).value, '[newer]');
  await m.done();
});

test('leaving the sheet with typed words asks first; an untouched one just closes', async () => {
  const m = await profile();
  const asked = [];
  globalThis.confirm = (q) => { asked.push(q); return false; };
  try {
    await press(m, 'button-track-prospect');
    await press(m, 'prospect-track-cancel');
    assert.equal(!byTid(m, 'track-prospect'), true);
    assert.equal(asked.length, 0);
    await press(m, 'button-track-prospect');
    await change(m, 'prospect-rationale', 'x');
    await press(m, 'prospect-track-cancel');
    assert.equal(asked.length, 1);
    assert.ok(byTid(m, 'track-prospect'), 'staying keeps the sheet');
  } finally { delete globalThis.confirm; await m.done(); }
});

// ---------------------------------------------------------------- the list

test('the list labels the Partnership state, keeps renamed, held and withdrawn companies and says so', async () => {
  const m = await list();
  const heads = m.nodes().filter((n) => n.tagName === 'TH' && m.props(n)?.scope === 'col').map(textOf);
  assert.deepEqual(heads, ['Company', 'Objective', 'Partnership state', 'Status', 'Owner', 'Next action', 'Due']);
  assert.equal(!byTid(m, 'prospect-row-p-w'), true, 'Open is what is shown first');
  assert.match(text(m, 'prospect-row-p-b'), /\[Brightline Freight\]renamed · tracked as \[Brightline Logistics\]/);
  assert.match(text(m, 'prospect-row-p-t'), /On hold.*record under review/);
  assert.match(text(m, 'prospect-row-p-q'), /Not recorded.*No next action/);
  assert.match(text(m, 'prospects-count'), /^5 open prospects, of 6 you track\./);
  await change(m, 'prospects-status-closed', 'closed');
  assert.match(text(m, 'prospect-row-p-w'), /\[Withdrawn Works\]Withdrawn.*Closed 12 Nov 2026/);
  assert.match(text(m, 'prospects-export'), /all your prospects · 6 rows/);
  await change(m, 'prospects-objective', 'distribution');
  assert.ok(byTid(m, 'prospects-none-match'));
  assert.equal(!byTid(m, 'prospects-empty'), true);
  assert.doesNotMatch(m.text(), /score|rank|Authorized overlap/i);
  await m.done();
});

test('loading, empty, unreadable and refused are four answers; Try again reads again', async () => {
  let m = await list({ list: () => new Promise(() => {}) });
  assert.ok(byTid(m, 'prospects-loading') && byTid(m, 'prospects-find'));
  assert.equal(!byTid(m, 'prospects-empty'), true);
  await m.done();
  m = await list({ list: async () => ({ items: [], total: 0, next_offset: null }) });
  assert.match(text(m, 'prospects-empty'), /You track no partnership prospect yet/);
  assert.equal(!byTid(m, 'prospects-export'), true);
  await m.done();
  m = await list({ list: async () => { throw refusal(403, 'x', 'Not open to this licence.'); } });
  assert.match(text(m, 'prospects-refused'), /Not open to this licence/);
  await m.done();
  let calls = 0;
  m = await list({ list: async () => { calls += 1; if (calls === 1) throw refusal(503); return { items: ALL, total: 6, next_offset: null }; } });
  assert.match(text(m, 'prospects-unavailable'), /This is not an empty list/);
  assert.equal(!byTid(m, 'prospects-empty'), true);
  await m.click('Try again');
  await settle(m);
  assert.ok(byTid(m, 'prospects-table'));
  await m.done();
});

// ---------------------------------------------------------------- one prospect

test('the detail reads its company, state, criteria with source and date, and what is private', async () => {
  const p = P({ venture_id: 7, rationale: '[Their controllers]', links: [{ id: 3, url: 'https://news.example/a', label: null, added_on: '2026-11-20', supplied_by: 'member', fetched: false }] });
  const m = await detail({ read: async () => DETAIL(p) });
  assert.match(m.text(), /\[Halden Grid\] · Integration/);
  assert.match(m.text(), /For venture: \[Northwind Labs\]/);
  assert.match(text(m, 'prospect-company-source'), /Wikidata · CC0 1\.0 .*as of 2026-11-01/);
  assert.match(text(m, 'prospect-state-card'), /^Partnership state/);
  assert.match(text(m, 'prospect-state-basis'), /Nothing is claimed/);
  assert.match(text(m, 'prospect-supported'), /Integration listing\[Publishes developer documentation\]\[Halden Grid site\].*Published .*Not recorded.* · Retrieved 9 Nov 2026/);
  assert.match(text(m, 'prospect-unknown'), /Partner programmeNot recorded · Needs research/);
  assert.match(text(m, 'prospect-overlap'), /Overlap not assessed\..*not a finding that there is no overlap/);
  assert.match(text(m, 'prospect-links'), /Added by you, not checked/);
  assert.match(text(m, 'prospect-notes-card'), /Only you see this.*\[Their controllers\].*NotesNot recorded|Only you see this.*\[Their controllers\].*Notes.*Not recorded/);
  assert.doesNotMatch(m.text(), /People|Authorized overlap|\bscore[d:]|rank/i);
  const kept = readdirSync(new URL('../src/pages/research/prospects/', import.meta.url)).filter((f) => /\.jsx?$/.test(f)).map((f) => read(`pages/research/prospects/${f}`)).join('\n');
  assert.doesNotMatch(kept, /localStorage|sessionStorage|indexedDB/);
  await m.done();
});

test('a failed second read is its own Unavailable and hides nothing else', async () => {
  const m = await detail({ completeness: async () => { throw refusal(503); }, get: async () => { throw refusal(503); } });
  assert.match(text(m, 'prospect-criteria'), /source and date of each supported criterion did not load.*Integration listing/);
  assert.match(text(m, 'prospect-company'), /source, licence and date did not load/);
  assert.ok(byTid(m, 'prospect-next-card'));
  await m.done();
});

test('a withdrawn company keeps its prospect: saved name, no profile link, nothing read for it', async () => {
  const asked = [];
  const p = P({ company: company({ state: 'withdrawn', current_name: null, saved_name: '[Withdrawn Works]' }) });
  const m = await detail({ read: async () => DETAIL(p, { partner_discovery: { state: 'not_available', status_label: 'Not available: the company is withdrawn from the directory' }, overlap: { state: 'unknown', reason: 'The company is withdrawn from the directory.', matches: [] } }), get: async () => { asked.push('get'); return RECORD; }, completeness: async () => { asked.push('facts'); return COMPLETENESS; } });
  assert.match(text(m, 'prospect-company'), /\[Withdrawn Works\]Withdrawn/);
  assert.match(text(m, 'prospect-criteria'), /Not available: the company is withdrawn/);
  assert.match(text(m, 'prospect-overlap'), /Overlap unknown\./);
  assert.deepEqual(asked, []);
  assert.ok(byTid(m, 'prospect-edit-open'));
  await m.done();
});

test('unknown, refused and unreadable are apart, and a late answer is not drawn on another prospect', async () => {
  let m = await detail({ read: async () => { throw refusal(404); } });
  assert.match(text(m, 'prospect-not-found'), /does not exist, or it is not yours/);
  await m.done();
  m = await detail({ read: async () => { throw refusal(503); } });
  assert.match(text(m, 'prospect-unavailable'), /This prospect did not load\. The list still works\./);
  await m.done();
  const waits = {};
  m = await detail({ read: (uid) => new Promise((r) => { waits[uid] = r; }) });
  const go = byTid(m, 'go-b');
  await act(async () => { m.props(go).onClick({ button: 0, defaultPrevented: false, preventDefault() {}, currentTarget: go }); });
  await settle(m);
  await act(async () => { waits['p-b'](DETAIL(ALL[3])); });
  await act(async () => { waits['p-h'](DETAIL(P({ rationale: '[belongs to H]' }))); });
  await settle(m);
  assert.equal(m.props(byTid(m, 'partnership-prospect'))['data-prospect'], 'p-b');
  assert.doesNotMatch(m.text(), /belongs to H/);
  await m.done();
});

test('a state the Worker refuses keeps the typed words and the state; a saved one shows its basis as the member’s', async () => {
  const sent = [];
  const reported = P({ version: 2, partnership_state: 'publicly_reported', partnership_state_label: 'Publicly reported', partnership_state_basis: { url: 'https://news.example/pilot', passage: '[a joint pilot]', note: null, supplied_by: 'member', checked: false } });
  const m = await detail({ update: async (_uid, b) => { sent.push(b); if (!b.state_basis_passage) throw refusal(422, 'partnership_basis_required'); return { prospect: reported }; } });
  await press(m, 'prospect-state-open');
  assert.equal(!byTid(m, 'prospect-state-authorized_overlap'), true);
  await change(m, 'prospect-state-publicly_reported', 'publicly_reported');
  await change(m, 'prospect-state-url', 'https://news.example/pilot');
  await submit(m, formOf(m, 'prospect-state-url'));
  assert.match(text(m, 'prospect-save-failure'), /Refused.*needs a link and the passage that says so\. The state stays Proposed/);
  assert.equal(m.props(byTid(m, 'prospect-state-url')).value, 'https://news.example/pilot');
  await change(m, 'prospect-state-passage', '[a joint pilot]');
  await submit(m, formOf(m, 'prospect-state-url'));
  assert.deepEqual(sent[1], { version: 1, partnership_state: 'publicly_reported', state_basis_url: 'https://news.example/pilot', state_basis_passage: '[a joint pilot]' });
  assert.equal(text(m, 'prospect-said'), 'Partnership state saved: Publicly reported.');
  assert.match(text(m, 'prospect-state-basis'), /\[a joint pilot\].*news\.example.*Added by you, not checked/);
  await m.done();
});

test('a stale edit keeps the text, loads the newer copy on Reload and saves over it under its version', async () => {
  const sent = [];
  const newer = P({ version: 9, next_action: '[theirs]', next_action_due: '2026-12-24' });
  const m = await detail({ update: async (_uid, b) => { sent.push(b); if (b.version === 1) throw refusal(409, 'version_stale', 'x', { error: 'version_stale', prospect: newer }); return { prospect: P({ version: 10, next_action: b.next_action, next_action_due: '2026-12-24' }) }; } });
  await press(m, 'prospect-next-open');
  await change(m, 'prospect-edit-next', '[mine]');
  await submit(m, formOf(m, 'prospect-edit-next'));
  assert.match(text(m, 'prospect-save-failure'), /changed in another tab\. Your edit was not saved; your text is kept/);
  await press(m, 'prospect-take-newer');
  assert.match(text(m, 'prospect-next-card'), /\[theirs\]/, 'the page behind shows the newer copy');
  assert.equal(m.props(byTid(m, 'prospect-edit-next')).value, '[mine]');
  assert.equal(m.props(byTid(m, 'prospect-edit-due')).value, '2026-12-24');
  await submit(m, formOf(m, 'prospect-edit-next'));
  assert.deepEqual(sent, [{ version: 1, next_action: '[mine]' }, { version: 9, next_action: '[mine]' }]);
  assert.match(text(m, 'prospect-next-card'), /\[mine\]/);
  await m.done();
});

test('Close asks and keeps everything; the same button then reopens', async () => {
  const sent = [];
  const m = await detail({
    close: async (uid, version) => { sent.push(['close', uid, version]); return { prospect: P({ version: 2, status: 'closed', status_label: 'Closed', closed_on: '2026-11-21' }) }; },
    update: async (uid, b) => { sent.push(['update', uid, b]); return { prospect: P({ version: 3 }) }; },
  });
  await press(m, 'prospect-status-action');
  assert.equal(sent.length, 0);
  await submit(m, formOf(m, 'prospect-sheet-save'));
  assert.equal(text(m, 'prospect-status-action'), 'Reopen');
  await press(m, 'prospect-status-action');
  assert.deepEqual(sent, [['close', 'p-h', 1], ['update', 'p-h', { version: 2, status: 'open' }]]);
  assert.equal(text(m, 'prospect-status-action'), 'Close prospect');
  await m.done();
});

test('a link is added and removed under the version on screen, and a refused one keeps its text', async () => {
  const sent = [];
  const withLink = P({ version: 2, links: [{ id: 3, url: 'https://news.example/a', label: '[News]', added_on: '2026-11-20', supplied_by: 'member', fetched: false }] });
  const m = await detail({ update: async (_uid, b) => { sent.push(b); if (b.links_add?.[0].url === 'ftp://x') throw refusal(422, 'link_not_http', 'Links must be http or https.'); return { prospect: b.links_add ? withLink : P({ version: 3 }) }; } });
  await press(m, 'prospect-link-open');
  await change(m, 'prospect-link-url', 'ftp://x');
  await submit(m, byTid(m, 'prospect-link-form'));
  assert.match(text(m, 'prospect-links-failure'), /Links must be http or https/);
  assert.equal(m.props(byTid(m, 'prospect-link-url')).value, 'ftp://x');
  await change(m, 'prospect-link-url', 'https://news.example/a');
  await submit(m, byTid(m, 'prospect-link-form'));
  assert.match(text(m, 'prospect-link-3'), /\[News\].*added by you 20 Nov 2026/);
  await m.click('Remove');
  await settle(m);
  assert.deepEqual(sent.slice(1), [{ version: 1, links_add: [{ url: 'https://news.example/a' }] }, { version: 2, links_remove: [3] }]);
  assert.ok(byTid(m, 'prospect-links-empty'));
  await m.done();
});
