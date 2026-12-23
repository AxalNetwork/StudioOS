/**
 * D6701 (#6701, H5 of #6680) — HQ's formation console, boards HQI-01 to HQI-04
 * and HQI-10 to HQI-13: the queue, one case, its action sheets and the filings
 * board. Each page is mounted with `fetch` answered per address, so every rule
 * is checked against the screen and the request it sends.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/formation_console_6701.test.mjs
 *
 * Sample data only: no real company, partner or person.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import FormationQueue from '../src/pages/admin/formation/FormationQueue.jsx';
import FormationCase from '../src/pages/admin/formation/FormationCase.jsx';
import FormationFilings from '../src/pages/admin/formation/FormationFilings.jsx';
import {
  BANDS, PLAYBOOK, VIEWS, boardColumns, caseActions, confirmPending, daysText, eventBody, eventChoices, eventProblem, factsProblem,
  legacyFactsMissing, matchLines, saveProblem, showing, stageGrid, stageLine, viewCount,
} from '../src/pages/admin/formation/formationConsoleModel.js';
import { AGE_BANDS, VIEWS as WORKER_VIEWS } from '../../cloudflare-worker/src/services/formationQueue.ts';
import { STAGES } from '../../cloudflare-worker/src/services/formationCase.ts';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const never = () => new Promise(() => {});

const OWNER = { id: 8, role: 'admin', name: 'Admin Eight', is_super_admin: 0 };
const OTHER = { id: 9, role: 'admin', name: 'Admin Nine', is_super_admin: 0 };
const SUPER = { id: 7, role: 'admin', name: 'Admin Seven', is_super_admin: 1 };
const BRANCH = { ...OWNER, branch: { code: 'fr', name: 'Sample Branch' } };
const NOW = '2026-11-20T10:00:00.000Z';

const row = (uid, over = {}) => ({
  uid, legacy: false, track: 'v2', intent: 'new_company', route: 'simple', stage: 'submitted', stage_index: 9, waiting_on: 'registry',
  on_hold: false, form_key: 'uk_ltd', country: 'GB', partner_id: 12, partner_offer_returned: false, assigned: true, mine: true, closed: false,
  close_reason: null, age_days: 14, age_band: 'late', stage_age_days: 3, stage_age_band: 'aging',
  clocks: { clocks_from: '2026-11-06', clocks_complete: true, days: { founder: 2, hq: 1, partner: 5, counsel: null, registry: 3 }, bands: { founder: 'new', hq: 'new', partner: 'aging', counsel: null, registry: 'aging' } },
  created_at: '2026-11-06 09:00:00', updated_at: '2026-11-17 09:00:00', ...over,
});
const VIEW_COUNTS = { all: 40, unassigned: 0, waiting_on_hq: 2, screening_review: 1, partner_late: 3, with_registry: 4, registry_question: 5, waiting_on_founder: 6, closing: 7 };
const queue = (items, over = {}) => ({ view: 'all', filters: {}, total: items.length, limit: 25, offset: 0, views: VIEW_COUNTS, items, truncated: false, read_cap: 2000, read_at: NOW, ...over });

const filing = (over = {}) => ({
  uid: 'f1', kind: 'incorporation', authority_name: 'Sample Registry', submitted_by_party: 'partner', reference: 'REF-1', submitted_on: '2026-11-17',
  state: 'submitted', decided_on: null, rejection_reason: null, registration_number: null, attempt: 1, recorded_after_the_fact: 0,
  created_at: '2026-11-15', updated_at: '2026-11-17', days_since_submitted: 3, ...over,
});
const record = (role, over = {}) => ({ responsible_role: role, opened_at: '2026-11-10 09:00:00', completed_at: null, owner_user_id: 8, completed_by: null, ...over });
function kase(over = {}, parts = {}) {
  const c = { ...row('fc_one', over), project_id: 3, company_id: null, structure_gate: null, catalogue_version_id: 3, revision: 6, hold_reason: null, ...over };
  const records = { paid: record('hq', { completed_at: '2026-11-11 09:00:00' }), preparing: record('hq', { completed_at: '2026-11-12 09:00:00' }), ready_to_file: record('hq', { completed_at: '2026-11-17 09:00:00' }), submitted: record('registry') };
  return {
    case: c, access: 'full', screenings: [],
    people: [{ role: 'founder', user_id: 30, name: 'Sample Founder', email: 'founder@example.test' }, { role: 'hq_owner', user_id: 8, name: 'Admin Eight', email: null }],
    stages: STAGES.map((s) => ({ stage: s, current: s === c.stage, record: records[s] || null })),
    filings: [filing()],
    requests: [{ uid: 'q1', asked_by_party: 'hq', asked_of_party: 'partner', kind: 'answer', title: 'Say what holds the filing', due_on: '2026-11-21', state: 'open', created_at: '2026-11-18', closed_at: null, asked_by_user_id: 8, asked_of_user_id: null }],
    fee_lines: { catalogue: [{ line_key: 'gov', label: 'Government fee', payee: 'Registry', collected_by: 'provider', currency: 'GBP', amount_cents: null, timing: 'at_formation', checked_on: null }], order: { incorporation_id: 77, status: 'paid', amount_cents: 50000, currency: 'USD', company_name: 'Sample Company One' } },
    timeline: [
      { id: 1, at: '2026-11-06 09:00:00', party: 'founder', kind: 'case_opened', from_stage: null, to_stage: 'draft', visibility: 'all', actor_user_id: 30 },
      { id: 2, at: '2026-11-17 09:12:00', party: 'hq', kind: 'note', from_stage: null, to_stage: null, visibility: 'hq_only', actor_user_id: 8, detail: { text: 'Called the partner.' } },
    ],
    documents: [{ uid: 'd1', filing_id: 1, document_id: 501, class: 'filing_pack', visible_to: 'all', created_at: '2026-11-12' }],
    choice: { case_revision: 2, recorded_at: '2026-11-09 14:22:00', answers: { form: 'uk_ltd' }, prefill: null },
    age_days: 14, age_band: 'late', read_at: NOW, ...parts,
  };
}
const counts = (over = {}) => kase({ mine: false, ...over }, {
  access: 'counts', screenings: undefined, people: { count: 2 }, documents: { count: 6 },
  timeline: [{ id: 1, at: '2026-11-06 09:00:00', party: 'founder', kind: 'case_opened', from_stage: null, to_stage: 'draft', visibility: 'all' }],
  choice: { case_revision: 2, recorded_at: '2026-11-09 14:22:00' },
});
const legacyCase = (parts = {}) => kase({ uid: 'fc_legacy_9', legacy: true, track: 'legacy_v1', route: null, stage: 'registered', waiting_on: 'hq', partner_id: null, form_key: 'us_de_ccorp', country: 'US' }, { filings: [], requests: [], choice: null, ...parts });
const BOARD = { state: null, total: 3, read_at: NOW, by_state: {
  prepared: [], queried: [], withdrawn: [],
  submitted: [{ ...filing(), case_uid: 'fc_one', track: 'v2', case_stage: 'submitted', legacy: false, age_band: 'aging' }],
  accepted: [{ ...filing({ uid: 'f2', state: 'accepted', decided_on: '2026-11-18', authority_name: 'Other Registry' }), case_uid: 'fc_two', legacy: true }, { ...filing({ uid: 'f3', state: 'accepted', decided_on: '2026-09-01' }), case_uid: 'fc_three', legacy: false }],
  rejected: [],
} };
const CATALOGUE = { version: { version: 3 }, forms: [{ key: 'uk_ltd', label: 'Private limited company (Ltd)', jurisdiction: { country: 'GB' }, availability: 'orderable' }] };
const ELIGIBLE = { partners: [
  { uid: 'pa', partner_id: 12, name: 'Sample Partner A', eligible: true, refusal: null, open_cases: 5, turnaround_hours: null, completed_cases: 0, credential_valid_until: '2027-06-30' },
  { uid: 'pb', partner_id: 13, name: 'Sample Partner B', eligible: false, refusal: 'dpa_missing', open_cases: 0, turnaround_hours: null, completed_cases: 0, credential_valid_until: null },
] };

/** Answers per address; `over` is `[method, pattern, answer]`, tried first. */
function handler(over = []) {
  return (url, options = {}) => {
    const method = options.method || 'GET';
    for (const [m, re, answer] of over) if (m === method && re.test(url)) return typeof answer === 'function' ? answer(url, options) : answer;
    if (method !== 'GET') return response({ ok: true });
    if (/eligible-partners/.test(url)) return response(ELIGIBLE);
    if (/\/admin\/formation\/cases\/[^/?]+$/.test(url)) return response(kase());
    if (/\/admin\/formation\/cases/.test(url)) return response(queue([row('fc_one'), row('fc_two', { mine: false, assigned: false })]));
    if (/\/admin\/formation\/filings/.test(url)) return response(BOARD);
    if (/\/api\/formation\/catalogue/.test(url)) return response(CATALOGUE);
    if (/\/admin\/approvals\?/.test(url)) return response({ reviewers: [{ id: 8, name: 'Admin Eight' }, { id: 9, name: 'Admin Nine' }], tiles: {} });
    return never();
  };
}

async function mounted(path, { user = OWNER, over = [], phone = false } = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const requests = [];
  const handle = handler(over);
  globalThis.fetch = async (u, options = {}) => {
    const url = String(u);
    if (url.includes('/auth/me')) return response(user);
    requests.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    return handle(url, options);
  };
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  localStorage.setItem('user', JSON.stringify(user));
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const flush = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(Routes, null,
    h(Route, { path: '/admin/formation', element: h(FormationQueue) }),
    h(Route, { path: '/admin/formation/cases/:uid', element: h(FormationCase) }),
    h(Route, { path: '/admin/formation/filings', element: h(FormationFilings) }))))));
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  const fire = async (id, name, event) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props(n)[name](event); }); await flush(); };
  return {
    requests, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)), props: (id) => props(byId(id)), all: () => text(document.body),
    writes: () => requests.filter((q) => q.method !== 'GET'),
    links: () => nodes().map((n) => props(n)).filter((p) => p.href).map((p) => p.href),
    click: (id) => fire(id, 'onClick', { preventDefault() {}, stopPropagation() {} }),
    type: (id, value) => fire(id, 'onChange', { target: { value } }),
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); localStorage.removeItem('user'); restore(); },
  };
}
const CASE = '/admin/formation/cases/fc_one';
const caseIs = (body) => ['GET', /\/admin\/formation\/cases\/[^/?]+$/, () => response(body)];

// ── the model against the Worker ────────────────────────────────────────────

test('the queue offers exactly the Worker’s saved views, and a band for each of its bands', () => {
  assert.deepEqual(VIEWS.map((v) => v.key).sort(), [...WORKER_VIEWS].sort());
  assert.deepEqual(Object.keys(BANDS), AGE_BANDS.map((b) => b.band));
  // The words say the Worker's own limits, not the canvas's hours.
  assert.match(BANDS.new.label, new RegExp(`Up to ${AGE_BANDS[0].max_days} days`));
  assert.match(BANDS.late.label, new RegExp(`Over ${AGE_BANDS[1].max_days} days`));
});

test('the eleven playbook stages group every stage the Worker has, once and in order', () => {
  assert.equal(PLAYBOOK.length, 11);
  assert.deepEqual(PLAYBOOK.flatMap((p) => p.from), [...STAGES]);
  assert.deepEqual(stageLine(row('x')), { top: 'Stage 9 of 11', name: 'Registration and ownership' });
  assert.match(stageLine({ legacy: true, stage: 'registered' }).top, /^Legacy/);
});

test('a missing count is null, a measured zero is 0', () => {
  assert.equal(viewCount({ views: { all: 0 } }, 'all'), 0);
  assert.equal(viewCount({ views: {} }, 'all'), null);
  assert.equal(viewCount(null, 'all'), null);
  assert.equal(daysText(null), null);
  assert.equal(daysText(0), 'under a day');
  assert.deepEqual(showing({ items: [], total: 0, offset: 0, limit: 25 }), { from: 0, to: 0, total: 0, page: 1, pages: 1 });
  assert.deepEqual(showing({ items: Array(15).fill({}), total: 40, offset: 25, limit: 25 }), { from: 26, to: 40, total: 40, page: 2, pages: 2 });
});

test('the stage grid says stored, missing, not started or not shown, and never a stage nobody recorded', () => {
  const grid = stageGrid(kase());
  const by = (n) => grid.find((r) => r.n === n);
  assert.equal(by(2).state, 'unrecorded');
  assert.equal(by(7).evidence, 'stored', 'the choice record');
  assert.equal(by(8).evidence, 'stored', 'the filing pack');
  assert.equal(by(8).completed, '2026-11-17 09:00:00');
  assert.equal(by(9).state, 'current');
  assert.equal(by(9).evidence, 'missing', 'no certificate yet');
  assert.equal(by(9).completed, null);
  assert.equal(by(10).evidence, 'not_started');
  assert.equal(stageGrid(counts()).find((r) => r.n === 9).evidence, 'hidden');
  assert.equal(stageGrid({ case: {}, stages: null }), null);
});

test('each filing event is open only from the state the Worker takes it in', () => {
  const open = (state) => eventChoices({ state }).filter((c) => !c.why).map((c) => c.value);
  assert.deepEqual(open('prepared'), ['submitted', 'withdrawn']);
  assert.deepEqual(open('submitted'), ['queried', 'accepted', 'rejected', 'withdrawn']);
  assert.deepEqual(open('queried'), ['answered', 'accepted', 'rejected', 'withdrawn']);
  assert.deepEqual(open('accepted'), []);
});

test('Accepted needs the number, a date not in the future, the certificate and a reason', () => {
  const f = filing();
  const full = { event: 'accepted', date: '2026-11-19', number: 'N1', certificate: '501', reason: 'The partner emailed it.' };
  assert.equal(eventProblem(full, f, '2026-11-20'), null);
  assert.match(eventProblem({ ...full, number: ' ' }, f, '2026-11-20'), /number/);
  assert.match(eventProblem({ ...full, date: '2026-11-21' }, f, '2026-11-20'), /future/);
  assert.match(eventProblem({ ...full, certificate: '' }, f, '2026-11-20'), /certificate/);
  assert.match(eventProblem({ ...full, reason: ' ' }, f, '2026-11-20'), /why/);
  assert.match(eventProblem({ event: 'rejected', date: '2026-11-19', rejection: '', reason: 'x' }, f, '2026-11-20'), /registry’s reason/);
  assert.match(factsProblem({ number: 'N1', date: '', certificate: '1' }, '2026-11-20'), /date/);
  assert.deepEqual(eventBody(full, f, { partner_id: 12, revision: 6 }), {
    filing_uid: 'f1', event: 'accepted', recorded_for_partner_id: 12, reason: 'The partner emailed it.', expected_revision: 6,
    registry_date: '2026-11-19', registration_number: 'N1', certificate_document_id: 501,
  });
});

test('the actions a case allows: owner or Super Admin, not held, not closed, not a legacy partner', () => {
  const why = (data, key, sup = false) => caseActions(data, sup).find((a) => a.key === key).why;
  assert.equal(why(kase(), 'request'), null);
  assert.match(why(kase({ mine: false }), 'request'), /HQ owner or a Super Admin/);
  assert.equal(why(kase({ mine: false }), 'request', true), null);
  assert.match(why(kase({ mine: false }), 'assign'), /HQ owner/);
  assert.equal(why(kase({ mine: false, assigned: false }), 'assign'), null, 'anyone may claim an unassigned case');
  assert.match(why(kase({ on_hold: true }), 'record'), /on hold/);
  assert.equal(why(kase({ on_hold: true }), 'release'), null);
  assert.match(why(kase({ closed: true }), 'cancel'), /closed/);
  assert.match(why(legacyCase(), 'record'), /no partner/);
  assert.match(why(kase(), 'offer'), /Reassign/);
  assert.match(why(kase(), 'refund'), /rejection/);
  assert.equal(why(kase({}, { filings: [filing({ state: 'rejected' })] }), 'refund'), null);
});

test('confirmation waits on an accepted incorporation filing, and only before Registered', () => {
  const accepted = { filings: [filing({ state: 'accepted', registration_number: 'N1', decided_on: '2026-11-19' })] };
  assert.equal(confirmPending(kase({}, accepted))?.uid, 'f1');
  assert.equal(confirmPending(kase({ stage: 'registered' }, accepted)), null);
  assert.equal(confirmPending(kase()), null);
  assert.equal(legacyFactsMissing(legacyCase()), true);
  assert.equal(legacyFactsMissing(legacyCase({ filings: [filing({ state: 'accepted', registration_number: 'N1' })] })), false);
  assert.equal(legacyFactsMissing(kase({ stage: 'registered' })), false);
});

test('a save that did not go through says which of the four it was', () => {
  const e = (status, code, message) => ({ status, code, data: { code, message } });
  assert.equal(saveProblem(e(409, 'case_moved', 'x')).kind, 'conflict');
  assert.equal(saveProblem(e(409, 'owner_unchanged', 'owner unchanged.')).text, 'That admin already owns this case.');
  assert.equal(saveProblem(e(403, 'x', 'Only the owner.')).text, 'Only the owner.');
  assert.equal(saveProblem(new Error('Failed to fetch'), false).kind, 'offline');
  assert.match(saveProblem(new Error('Failed to fetch'), true).text, /^Save failed · your values are kept/);
  assert.equal(saveProblem(e(503)).kind, 'failed');
  assert.match(saveProblem(e(403, 'step_up_required')).text, /authenticator code/);
});

test('the board shows 30 days of decisions, keeps the older count, and tells unread from empty', () => {
  const cols = boardColumns(BOARD);
  const by = (k) => cols.find((c) => c.key === k);
  assert.deepEqual(by('accepted').rows.map((f) => f.uid), ['f2']);
  assert.equal(by('accepted').older, 1);
  assert.deepEqual(by('prepared').rows, []);
  assert.equal(boardColumns({ by_state: { prepared: [] }, read_at: NOW }).find((c) => c.key === 'submitted').rows, null);
  assert.deepEqual(boardColumns(BOARD, { authority: 'Other Registry' }).map((c) => c.rows.length), [0, 0, 0, 1, 0]);
});

test('a stored match reads as text whatever its shape', () => {
  assert.deepEqual(matchLines('[{"list":"sample","score":0.8}]'), ['List: sample · Score: 0.8']);
  assert.deepEqual(matchLines('["sample_list"]'), ['sample_list']);
  assert.deepEqual(matchLines(null), []);
  assert.deepEqual(matchLines('not json'), ['not json']);
});

// ── HQI-01 the queue ────────────────────────────────────────────────────────

test('HQI-01: the queue draws the views with their counts, one primary action, and doors to each case', async () => {
  const v = await mounted('/admin/formation');
  try {
    assert.equal(v.textOf('formation-view-partner_late'), 'Partner late3');
    assert.equal(v.textOf('formation-view-unassigned'), 'Unassigned0', 'a measured zero is drawn');
    assert.equal(v.props('formation-open-oldest').href, CASE);
    assert.match(v.textOf('formation-row-fc_one'), /United Kingdom.*Private limited company.*Stage 9 of 11.*Registry.*3 days.*Over 2 days.*You.*Partner #12/s);
    assert.match(v.textOf('formation-row-fc_two'), /Unassigned/);
    assert.match(v.textOf('formation-queue-foot'), /Showing 1–2 of 2/);
    assert.ok(v.links().includes('/admin/formation/filings'));
    assert.equal(v.textOf('formation-tab-cases'), 'Cases40');
    assert.equal(v.textOf('formation-tab-filings'), 'Filings1', 'prepared, submitted and registry question');
    assert.ok(!/@/.test(v.all()), 'no email in a list');
  } finally { await v.close(); }
});

test('HQI-01: a view and a filter are asked of the Worker, from the first page', async () => {
  const v = await mounted('/admin/formation?page=2');
  try {
    assert.ok(v.requests.some((q) => /view=all&limit=25&offset=25/.test(q.url)));
    await v.click('formation-view-partner_late');
    assert.ok(v.requests.some((q) => /view=partner_late&limit=25&offset=0/.test(q.url)));
    await v.type('formation-filter-country', 'GB');
    assert.ok(v.requests.some((q) => /view=partner_late&country=GB&limit=25&offset=0/.test(q.url)));
    await v.click('formation-filters-clear');
    assert.ok(!v.has('formation-filters-clear'));
  } finally { await v.close(); }
});

test('HQI-01: rows of the last view are not left under a view that is still being read', async () => {
  const v = await mounted('/admin/formation', { over: [['GET', /view=closing/, () => never()]] });
  try {
    assert.ok(v.has('formation-row-fc_one'));
    await v.click('formation-view-closing');
    assert.ok(!v.has('formation-row-fc_one'));
    assert.ok(v.has('formation-queue-loading'));
  } finally { await v.close(); }
});

test('HQI-01: with nothing waiting on HQ the primary is disabled and says so', async () => {
  const v = await mounted('/admin/formation', { over: [['GET', /view=waiting_on_hq&limit=1$/, () => response(queue([]))]] });
  try {
    assert.equal(v.props('formation-open-oldest').disabled, true);
    assert.equal(v.textOf('formation-open-oldest-why'), 'No case waits on HQ');
  } finally { await v.close(); }
});

test('HQI-11: loading, empty, unavailable and refused are four different pages', async () => {
  const cases = /\/admin\/formation\/cases/;
  let v = await mounted('/admin/formation', { over: [['GET', cases, () => never()]] });
  try {
    assert.ok(v.has('formation-queue-loading'));
    assert.equal(v.textOf('formation-view-all'), 'All cases', 'no count, and no 0, while reading');
  } finally { await v.close(); }
  v = await mounted('/admin/formation', { over: [['GET', cases, () => response(queue([], { views: Object.fromEntries(WORKER_VIEWS.map((k) => [k, 0])) }))]] });
  try {
    assert.match(v.textOf('formation-queue-empty'), /No formation cases yet.*measured 0/);
    assert.equal(v.textOf('formation-view-all'), 'All cases0');
  } finally { await v.close(); }
  v = await mounted('/admin/formation', { over: [['GET', cases, () => response({ code: 'formation_cases_unreadable', message: 'x' }, 503)]] });
  try {
    assert.match(v.textOf('formation-queue-unavailable'), /Unavailable.*not a claim that none are waiting/);
    assert.ok(!v.has('formation-queue-empty'));
    assert.match(v.textOf('formation-view-all'), /count unavailable/);
    assert.equal(v.textOf('formation-tab-filings'), 'Filings1', 'the filings count still reads');
  } finally { await v.close(); }
  v = await mounted('/admin/formation', { over: [['GET', cases, () => response({ code: 'hq_only', message: 'x' }, 403)]] });
  try { assert.ok(v.has('formation-refused')); assert.ok(!v.has('formation-queue')); } finally { await v.close(); }
});

test('HQI-11: a branch admin is told Formation is run from HQ, and nothing is asked of the Worker', async () => {
  for (const path of ['/admin/formation', CASE, '/admin/formation/filings']) {
    const v = await mounted(path, { user: BRANCH });
    try {
      assert.match(v.textOf('formation-refused'), /Formation is run from HQ/);
      assert.deepEqual(v.requests.filter((q) => q.url.includes('/admin/formation')), []);
    } finally { await v.close(); }
  }
});

// ── HQI-02 the case ─────────────────────────────────────────────────────────

test('HQI-02: the owner reads who it waits on, three columns, eleven stages and the timeline newest first', async () => {
  const v = await mounted(CASE);
  try {
    assert.match(v.textOf('formation-case-head'), /Sample Company One/);
    assert.match(v.textOf('formation-case-waiting'), /Waiting on Registry · 3 days in all/);
    assert.match(v.textOf('formation-column-founder'), /Sample Founder.*No open request/s);
    assert.match(v.textOf('formation-column-partner'), /Partner #12.*Say what holds the filing · due 21 Nov 2026/s);
    assert.match(v.textOf('formation-column-registry'), /Waiting here.*Sample Registry.*Submitted · submitted 17 Nov 2026 · 3 days/s);
    for (let n = 1; n <= 11; n += 1) assert.ok(v.has(`formation-stage-${n}`), `stage ${n}`);
    assert.match(v.textOf('formation-stage-2'), /Not recorded/);
    assert.match(v.textOf('formation-stage-9'), /Now.*Missing.*In progress/s);
    const t = v.textOf('formation-panel-timeline');
    assert.ok(t.indexOf('Called the partner.') < t.indexOf('Sample Founder opened the case'), 'newest first');
    assert.equal(v.props('formation-founder-view').href, '/incorporate?order=77');
    await v.click('formation-case-tab-people');
    assert.match(v.textOf('formation-people'), /Sample Founder/);
    assert.ok(!v.all().includes('founder@example.test'), 'the read carries an email and the page does not draw it');
    await v.click('formation-case-tab-fees');
    assert.match(v.textOf('formation-fees'), /Government fee.*Not recorded/s);
    assert.ok(!/£0|GBP 0/.test(v.textOf('formation-fees')), 'an amount nobody recorded is not a zero');
  } finally { await v.close(); }
});

test('HQI-02: Not your case gives counts and no action; an unowned case can be claimed', async () => {
  let v = await mounted(CASE, { user: OTHER, over: [caseIs(counts())] });
  try {
    assert.match(v.textOf('formation-not-yours'), /Not your case.*2 people and 6 documents.*logged/s);
    for (const a of ['request', 'record', 'confirm', 'legacy']) assert.ok(!v.has(`formation-action-${a}`), a);
    assert.ok(!v.has('formation-case-assign'));
    assert.ok(!v.all().includes('Sample Founder'));
    await v.click('formation-case-tab-documents');
    assert.match(v.textOf('formation-documents-count'), /6 documents/);
    assert.ok(v.has('formation-column-registry'), 'the filings stay readable');
  } finally { await v.close(); }
  v = await mounted(CASE, { user: OTHER, over: [caseIs(counts({ assigned: false }))] });
  try { assert.ok(v.has('formation-case-assign')); assert.match(v.textOf('formation-not-yours'), /no HQ owner/); } finally { await v.close(); }
});

test('HQI-02: a legacy order says its registration number is not recorded and offers to record it', async () => {
  const v = await mounted('/admin/formation/cases/fc_legacy_9', { over: [caseIs(legacyCase({ documents: [{ uid: 'd1', document_id: 501, class: 'certificate', visible_to: 'all', created_at: '2026-11-12' }] }))] });
  try {
    assert.equal(v.textOf('formation-number-missing'), 'Registration number not recorded');
    assert.match(v.textOf('formation-column-partner'), /No partner · recorded by the formation desk/);
    assert.ok(!/certificate/i.test(v.textOf('formation-column-registry')), 'the case holds a certificate, so the column does not say it is missing');
    assert.ok(!v.has('formation-stage-grid'));
    await v.click('formation-action-legacy');
    assert.equal(v.props('formation-legacy-go').disabled, true);
    await v.type('formation-legacy-number', 'N-1');
    await v.type('formation-legacy-date', '2026-11-12');
    await v.type('formation-legacy-document', '501');
    await v.type('formation-legacy-reason', 'Read from the certificate.');
    await v.click('formation-legacy-go');
    const w = v.writes();
    assert.equal(w.length, 1);
    assert.match(w[0].url, /\/cases\/fc_legacy_9\/legacy-correction$/);
    assert.deepEqual(w[0].body, { registration_number: 'N-1', registry_date: '2026-11-12', certificate_document_id: 501, reason: 'Read from the certificate.', expected_revision: 6 });
  } finally { await v.close(); }
});

test('HQI-11: a part missing from the read is unavailable alone, and a failed case says so once with Try again', async () => {
  let v = await mounted(CASE, { over: [caseIs(kase({}, { filings: undefined }))] });
  try {
    assert.ok(v.has('formation-column-registry-unavailable'));
    assert.ok(v.has('formation-column-founder') && v.has('formation-stage-9') && v.has('formation-panel-timeline'), 'the rest stays');
  } finally { await v.close(); }
  v = await mounted(CASE, { over: [['GET', /\/cases\/fc_one$/, () => response({ code: 'formation_cases_unreadable' }, 503)]] });
  try { assert.match(v.textOf('formation-case-unavailable'), /Try again/); } finally { await v.close(); }
  v = await mounted(CASE, { over: [['GET', /\/cases\/fc_one$/, () => response({ detail: 'Not found' }, 404)]] });
  try { assert.match(v.textOf('formation-case-missing'), /No formation case has the reference fc_one/); } finally { await v.close(); }
  v = await mounted(CASE, { over: [['GET', /\/api\/formation\/catalogue/, () => response({}, 503)]] });
  try { assert.match(v.textOf('formation-case-facts'), /uk_ltd/, 'the form’s key stands in for the name that was not read'); } finally { await v.close(); }
});

// ── HQI-03 the sheets ───────────────────────────────────────────────────────

test('HQI-03: Open a request preselects nobody and sends the revision that was read', async () => {
  const v = await mounted(CASE);
  try {
    await v.click('formation-action-request');
    assert.equal(v.textOf('formation-request-blocked'), 'Choose who is asked.');
    await v.type('formation-request-to-founder', 'founder');
    await v.type('formation-request-kind', 'answer');
    await v.type('formation-request-title', 'Confirm the address');
    await v.click('formation-request-go');
    assert.deepEqual(v.writes()[0].body, { asked_of: 'founder', kind: 'answer', title: 'Confirm the address', expected_revision: 6 });
    assert.match(v.textOf('formation-request-result'), /now waits on founder/);
  } finally { await v.close(); }
});

test('HQI-11: a conflict saves nothing, keeps the values, and Reload sends the new revision', async () => {
  let revision = 6; let refuse = true;
  const v = await mounted(CASE, { over: [
    ['GET', /\/cases\/fc_one$/, () => response(kase({ revision }))],
    ['POST', /\/requests$/, () => (refuse ? response({ code: 'case_moved', message: 'x' }, 409) : response({ ok: true }))],
  ] });
  try {
    await v.click('formation-action-request');
    await v.type('formation-request-to-founder', 'founder');
    await v.type('formation-request-kind', 'answer');
    await v.type('formation-request-title', 'Kept title');
    await v.click('formation-request-go');
    assert.match(v.textOf('formation-request-problem'), /changed while you had it open. Nothing was saved/);
    assert.equal(v.props('formation-request-go').disabled, true);
    revision = 7; refuse = false;
    await v.click('formation-request-reload');
    assert.equal(v.props('formation-request-title').value, 'Kept title');
    await v.click('formation-request-go');
    assert.equal(v.writes()[1].body.expected_revision, 7);
  } finally { await v.close(); }
});

test('HQI-11: a failed save keeps the values and can be sent again', async () => {
  const v = await mounted(CASE, { over: [['POST', /\/requests$/, () => response({ message: 'x' }, 503)]] });
  try {
    await v.click('formation-action-request');
    await v.type('formation-request-to-counsel', 'counsel');
    await v.type('formation-request-kind', 'answer');
    await v.type('formation-request-title', 'Kept title');
    await v.click('formation-request-go');
    assert.match(v.textOf('formation-request-problem'), /Save failed · your values are kept/);
    assert.equal(v.props('formation-request-title').value, 'Kept title');
    assert.equal(v.props('formation-request-go').disabled, false);
  } finally { await v.close(); }
});

test('HQI-03: Record for the partner disables what cannot have happened and names the partner', async () => {
  const v = await mounted(CASE);
  try {
    await v.click('formation-action-record');
    assert.match(v.textOf('formation-record'), /Recorded by Axal for Partner #12/);
    assert.equal(v.props('formation-record-event-submitted').disabled, true);
    assert.equal(v.props('formation-record-event-accepted').disabled, false);
    await v.type('formation-record-event-rejected', 'rejected');
    await v.type('formation-record-date', '2026-11-18');
    await v.type('formation-record-rejection', 'Name already taken');
    await v.type('formation-record-reason', 'The partner forwarded the notice.');
    await v.click('formation-record-go');
    assert.deepEqual(v.writes()[0].body, { filing_uid: 'f1', event: 'rejected', recorded_for_partner_id: 12, reason: 'The partner forwarded the notice.', expected_revision: 6, registry_date: '2026-11-18', rejection_reason: 'Name already taken' });
  } finally { await v.close(); }
});

test('HQI-03: Confirm registration shows the recorded facts and what follows, and is the page’s primary', async () => {
  const body = kase({ waiting_on: 'hq' }, { filings: [filing({ state: 'accepted', registration_number: 'N-77', decided_on: '2026-11-19' })], documents: [{ uid: 'd2', document_id: 502, class: 'certificate', visible_to: 'all', created_at: '2026-11-19' }] });
  const v = await mounted(CASE, { over: [caseIs(body)] });
  try {
    await v.click('formation-action-confirm');
    assert.match(v.textOf('formation-confirm'), /19 Nov 2026.*N-77.*Document 502.*What will happen.*What else this affects.*What is recorded.*Can it be undone/s);
    await v.type('formation-confirm-reason', 'It matches the extract.');
    await v.click('formation-confirm-go');
    assert.deepEqual(v.writes()[0].body, { filing_uid: 'f1', recorded_for_partner_id: 12, reason: 'It matches the extract.', expected_revision: 6 });
  } finally { await v.close(); }
});

test('HQI-03: Assign lists HQ’s admins by name with none chosen', async () => {
  const v = await mounted(CASE, { user: OTHER, over: [caseIs(counts({ assigned: false }))] });
  try {
    await v.click('formation-case-assign');
    assert.equal(v.props('formation-assign-pick-9').checked, false);
    assert.equal(v.props('formation-assign-go').disabled, true);
    await v.type('formation-assign-pick-9', '9');
    assert.equal(v.textOf('formation-assign-go'), 'Assign Admin Nine');
    await v.click('formation-assign-go');
    assert.deepEqual(v.writes()[0].body, { owner_user_id: 9, expected_revision: 6 });
  } finally { await v.close(); }
});

test('HQI-03: Offer lists every firm, and one that fails a check says why and cannot be chosen', async () => {
  const v = await mounted(CASE, { over: [caseIs(kase({ partner_id: null }))] });
  try {
    await v.click('admin-page-more');
    await v.click('formation-action-offer');
    assert.equal(v.props('formation-partner-pick-pb').disabled, true);
    assert.match(v.textOf('formation-partner-pick'), /Sample Partner B.*No signed data agreement/s);
    await v.type('formation-partner-pick-pa', 'pa');
    await v.click('formation-offer-go');
    assert.deepEqual(v.writes()[0].body, { formation_partner_uid: 'pa', expected_revision: 6 });
  } finally { await v.close(); }
});

test('HQI-03: Cancel goes Scope, Review, Result, and sends only after the review', async () => {
  const v = await mounted(CASE);
  try {
    await v.click('admin-page-more');
    await v.click('formation-action-cancel');
    await v.type('formation-cancel-reason', 'The founder withdrew.');
    assert.equal(v.textOf('formation-cancel-go'), 'Review');
    await v.click('formation-cancel-go');
    assert.equal(v.writes().length, 0);
    assert.match(v.textOf('formation-cancel'), /The founder withdrew\..*No money moves/s);
    await v.click('formation-cancel-go');
    assert.match(v.writes()[0].url, /\/cancel$/);
  } finally { await v.close(); }
});

test('HQI-03: a screening match is decided by a person, with a reason, and is not shown to anyone else', async () => {
  const s = { id: 4, name: 'Sample Person', severity: 'review', decision: null, provider_lists: '["sample_list"]', matches: '[{"score":0.82}]', screened_at: '2026-11-14 14:12:00' };
  const v = await mounted(CASE, { over: [caseIs(kase({}, { screenings: [s] }))] });
  try {
    await v.click('formation-screening-4-open');
    assert.match(v.textOf('formation-screening'), /sample_list.*Score: 0.82/s);
    await v.type('formation-screening-pick-decline', 'decline');
    assert.equal(v.props('formation-screening-go').disabled, true);
    await v.type('formation-screening-reason', 'The same person.');
    await v.click('formation-screening-go');
    assert.match(v.writes()[0].url, /\/cases\/fc_one\/screenings\/4\/decline$/);
    assert.deepEqual(v.writes()[0].body, { reason: 'The same person.' });
  } finally { await v.close(); }
});

// ── HQI-04, HQI-10, HQI-12 ──────────────────────────────────────────────────

test('HQI-04: five columns, a measured zero, the older count, and a door to each case', async () => {
  const v = await mounted('/admin/formation/filings');
  try {
    assert.match(v.textOf('formation-column-prepared'), /None prepared · a measured 0/);
    assert.match(v.textOf('formation-filing-f1'), /Sample Registry.*3 days since submitted 17 Nov 2026.*REF-1/s);
    assert.equal(v.textOf('formation-column-accepted-count'), '1');
    assert.match(v.textOf('formation-column-accepted'), /Legacy order.*1 decided more than 30 days ago/s);
    assert.ok(v.links().includes(CASE));
  } finally { await v.close(); }
  const broken = { ...BOARD, by_state: { ...BOARD.by_state, rejected: null } };
  const b = await mounted('/admin/formation/filings', { over: [['GET', /\/admin\/formation\/filings/, () => response(broken)]] });
  try {
    assert.match(b.textOf('formation-column-rejected'), /Unavailable/);
    assert.ok(!b.has('formation-column-rejected-count'));
    assert.ok(b.has('formation-filing-f1'));
  } finally { await b.close(); }
});

test('HQI-12: a phone reads a case and assigns it, and is offered no other action', async () => {
  const s = { id: 4, name: 'Sample Person', severity: 'review', decision: null, provider_lists: null, matches: null, screened_at: null };
  const v = await mounted(CASE, { phone: true, over: [caseIs(kase({}, { screenings: [s] }))] });
  try {
    assert.ok(v.has('formation-case-assign'));
    for (const id of ['formation-action-request', 'formation-action-record', 'admin-page-more', 'formation-screening-4-open']) assert.ok(!v.has(id), id);
    assert.ok(v.has('formation-phone-note'));
    await v.click('formation-case-assign');
    assert.equal(v.props('formation-assign-layer')['data-phone'], 'sheet');
  } finally { await v.close(); }
});

test('HQI-10: Approvals and the Lab each hold one literal door to the queue, and the routes are not hqOnly', () => {
  assert.match(read('frontend/src/pages/admin/approvals/approvalDoors.jsx'), /case 'formation_cases': return <Link to="\/admin\/formation"/);
  assert.equal(read('frontend/src/pages/admin/lab/LabFormation.jsx').split('<Link to="/admin/formation"').length, 2);
  const routes = read('frontend/src/routes/formation.jsx');
  assert.ok(!/hqOnly\(/.test(routes));
  for (const p of ['/admin/formation', '/admin/formation/cases/:uid', '/admin/formation/filings']) assert.ok(routes.includes(`path="${p}" element={guard(['admin'],`), p);
});
