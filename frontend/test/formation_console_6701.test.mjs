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
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import FormationQueue from '../src/pages/admin/formation/FormationQueue.jsx';
import FormationCase from '../src/pages/admin/formation/FormationCase.jsx';
import FormationFilings from '../src/pages/admin/formation/FormationFilings.jsx';
import {
  BANDS, PLAYBOOK, VIEWS, boardColumns, caseActions, checkedLine, confirmPending, daysText, eventBody, eventChoices, eventProblem, factsProblem,
  caseName, legacyFactsMissing, matchLines, partnerText, shareText, saveProblem, showing, stageGrid, stageLine, viewCount,
} from '../src/pages/admin/formation/formationConsoleModel.js';
import { AGE_BANDS, VIEWS as WORKER_VIEWS } from '../../cloudflare-worker/src/services/formationQueue.ts';
import { STAGES } from '../../cloudflare-worker/src/services/formationCase.ts';
import workerCases from '../../cloudflare-worker/src/routes/admin_formation_cases.ts';
import { SCHEMA_OPTIONS, loadSchema } from '../../cloudflare-worker/test/_schema_once.mjs';
import { formationScreeningFixture } from '../../cloudflare-worker/test/_formation_screening_fixture.mjs';
import { d1Over } from '../../cloudflare-worker/test/_d1_sqlite.mjs';
import { grantWriteBar } from '../../cloudflare-worker/test/_write_bar_session.mjs';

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
  const restore = installDocument('', { focus: true });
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
    focused: () => props(document.activeElement)['data-testid'],
    requests, flush, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)), props: (id) => props(byId(id)), all: () => text(document.body),
    writes: () => requests.filter((q) => q.method !== 'GET'),
    links: () => nodes().map((n) => props(n)).filter((p) => p.href).map((p) => p.href),
    click: (id) => fire(id, 'onClick', { preventDefault() {}, stopPropagation() {} }),
    /** Two presses before the page can draw again, as a double click lands. */
    pressTwice: async (id) => { const p = props(byId(id)); await act(async () => { const e = { preventDefault() {}, stopPropagation() {} }; p.onClick(e); p.onClick(e); }); await flush(); },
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
  // No answer, a time-out or a 5xx is not a refusal: the write may have landed.
  for (const lost of [new Error('Failed to fetch'), Object.assign(new Error('timeout'), { code: 'timeout' }), e(500), e(502), e(503), e(504)]) {
    assert.equal(saveProblem(lost).kind, 'unknown');
    assert.doesNotMatch(saveProblem(lost).text, /failed|not saved|nothing was saved/i);
  }
  assert.deepEqual(saveProblem(e(503, 'screening_unavailable')), { kind: 'refused', text: 'The screening lists could not be read, so nothing was sent. Try again in a moment.' });
  assert.match(checkedLine({ timeline: [] }), /no event\. This was not saved/);
  assert.match(checkedLine({}), /timeline was not on that read/);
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

test('HQI-11: a save with no answer keeps the values and is not sent again before the case is read', async () => {
  const v = await mounted(CASE, { over: [['POST', /\/requests$/, () => response({ message: 'x' }, 503)]] });
  try {
    await v.click('formation-action-request');
    await v.type('formation-request-to-counsel', 'counsel');
    await v.type('formation-request-kind', 'answer');
    await v.type('formation-request-title', 'Kept title');
    await v.click('formation-request-go');
    assert.match(v.textOf('formation-request-problem'), /may or may not have been saved/);
    assert.equal(v.props('formation-request-title').value, 'Kept title');
    assert.equal(v.props('formation-request-go').disabled, true);
    const before = v.requests.filter((q) => /cases\/fc_one$/.test(q.url)).length;
    await v.click('formation-request-cancel');
    assert.equal(v.requests.filter((q) => /cases\/fc_one$/.test(q.url)).length, before + 1, 'closing reads the case, because the save may have landed');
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

test('HQI-03: with two certificates Confirm names both and does not say which is the filing’s', async () => {
  const cert = (document_id) => ({ uid: `d${document_id}`, document_id, class: 'certificate', visible_to: 'all', created_at: '2026-11-19' });
  const body = kase({ waiting_on: 'hq' }, { filings: [filing({ state: 'accepted', registration_number: 'N-77', decided_on: '2026-11-19' })], documents: [cert(500), cert(501)] });
  const v = await mounted(CASE, { over: [caseIs(body)] });
  try {
    await v.click('formation-action-confirm');
    assert.match(v.textOf('formation-confirm'), /Documents 500, 501\. Which one the registry issued for this filing is not on this read/);
  } finally { await v.close(); }
});

test('HQI-11: a stale case, a stale queue and an unread admin list each offer Try again', async () => {
  let bad = false;
  const v = await mounted(CASE, { over: [
    ['GET', /\/approvals\?/, () => (bad ? response({ message: 'x' }, 500) : response({ reviewers: [{ id: 9, name: 'Admin Nine' }], tiles: {} }))],
    ['GET', /\/cases\/fc_one$/, () => (bad ? response({ message: 'x' }, 500) : response(kase()))],
    ['POST', POSTS, () => { bad = true; return response({ ok: true }); }],
  ] });
  try {
    await v.click('admin-page-more'); await v.click('formation-action-note'); await fill(v, 'note');
    await v.click('formation-note-go'); await v.click('formation-note-done');
    assert.match(v.textOf('formation-case-stale'), /could not be read again/);
    await v.click('admin-page-more'); await v.click('formation-action-assign');
    assert.ok(!v.has('formation-assign-pick'));
    bad = false;
    assert.match(v.textOf('formation-assign'), /Try again/);
    await v.click('formation-assign-cancel');
    await v.click('formation-case-stale-retry');
    assert.ok(!v.has('formation-case-stale'));
  } finally { await v.close(); }
  const q = await mounted('/admin/formation', { over: [['GET', /formation\/cases\?/, () => (bad ? response({ message: 'x' }, 500) : response(queue([row('fc_one')])))]] });
  try {
    assert.ok(!q.has('formation-queue-stale'));
    bad = true;
    await q.click('formation-view-unassigned'); await q.click('formation-view-all');
    assert.ok(q.has('formation-row-fc_one'));
    assert.match(q.textOf('formation-queue-stale'), /could not be read again/);
    bad = false;
    await q.click('formation-queue-stale-retry');
    assert.ok(!q.has('formation-queue-stale'));
  } finally { await q.close(); }
});

test('HQI-02: a legacy order that has an open request to the founder lists it', async () => {
  const requests = [{ uid: 'q9', asked_by_party: 'hq', asked_of_party: 'founder', kind: 'document', title: 'Send the certificate', due_on: null, state: 'open', created_at: '2026-11-18', closed_at: null, asked_by_user_id: 8, asked_of_user_id: 30 }];
  const v = await mounted(CASE, { over: [caseIs(legacyCase({ requests }))] });
  try {
    assert.match(v.textOf('formation-column-founder'), /Send the certificate/);
    assert.doesNotMatch(v.textOf('formation-column-founder'), /no request record/);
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

test('HQI-11: focus moves to Check the case, and to Done after a save', async () => {
  let fail = true;
  const v = await openSheet('note', [['POST', POSTS, () => { if (fail) throw new TypeError('Failed to fetch'); return response({ ok: true }); }]]);
  try {
    await fill(v, 'note');
    await v.click('formation-note-go');
    assert.equal(v.focused(), 'formation-note-reload');
    fail = false;
    await v.click('formation-note-reload'); await v.click('formation-note-go');
    assert.equal(v.focused(), 'formation-note-done');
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

// ── HQI-03, the five sheets behind More, and the Worker that takes them ─────

const REJECTED = { filings: [filing({ state: 'rejected', decided_on: '2026-11-19', rejection_reason: 'Name already taken' })] };
const TWO_FIRMS = { partners: [ELIGIBLE.partners[0], { ...ELIGIBLE.partners[0], uid: 'pc', partner_id: 14, name: 'Sample Partner C' }, ELIGIBLE.partners[1]] };
/** Each sheet: the case it opens on, what is typed with what is still missing before it, and the body it sends. */
const FIVE = {
  reassign: {
    data: (over) => kase(over), path: 'reassign', review: true,
    steps: [['formation-partner-pick-pc', 'pc', 'Choose a partner first.'], ['formation-reassign-notice', 'return_request', 'Choose what the previous partner is asked to do.'], ['formation-reassign-reason', ' The firm is at capacity. ', 'Give a reason first.']],
    body: { formation_partner_uid: 'pc', reason: 'The firm is at capacity.', notice_kind: 'return_request' },
  },
  note: {
    data: (over) => kase(over), path: 'notes',
    steps: [['formation-note-text', ' Called the partner. ', 'Write the note first.'], ['formation-note-visibility', 'hq_partner', 'Choose who reads it.']],
    body: { text: 'Called the partner.', visibility: 'hq_partner' },
  },
  hold: {
    data: (over) => kase(over), path: 'hold',
    steps: [['formation-hold-on', 'counsel', 'Choose who it waits on.'], ['formation-hold-reason', ' Counsel is reviewing. ', 'Give a reason first.']],
    body: { waiting_on: 'counsel', reason: 'Counsel is reviewing.' },
  },
  release: { data: (over) => kase({ on_hold: true, hold_reason: 'Counsel is reviewing.', ...over }), path: 'release', steps: [], body: {} },
  refund: {
    data: (over) => kase(over, REJECTED), path: 'refund-review',
    steps: [['formation-refund-reason', ' The registry rejected the filing. ', 'Give a reason first.']],
    body: { reason: 'The registry rejected the filing.' },
  },
};
const POSTS = /\/api\/admin\/formation\/cases\/fc_one\//;
const firms = ['GET', /eligible-partners/, () => response(TWO_FIRMS)];

async function openSheet(key, over = [], path = CASE) {
  const v = await mounted(path, { over: [...over, firms, caseIs(FIVE[key].data())] });
  await v.click('admin-page-more');
  await v.click(`formation-action-${key}`);
  assert.ok(v.has(`formation-${key}-go`), `${key} opened`);
  return v;
}
/** Fills the sheet and stands on its last press; `each` sees it before every value. */
async function fill(v, key, each = () => {}) {
  for (const [id, value, missing] of FIVE[key].steps) { await each(missing, id); await v.type(id, value); }
  if (FIVE[key].review) await v.click(`formation-${key}-go`);
}
/** What was typed is still in the sheet, read on its form. */
async function kept(v, key) {
  if (FIVE[key].review) await v.click(`formation-${key}-back`);
  for (const [id, value] of FIVE[key].steps) {
    const p = v.props(id);
    if (id.includes('-pick-')) assert.equal(p.checked, true, id); else assert.equal(p.value, value, id);
  }
  if (FIVE[key].review) await v.click(`formation-${key}-go`);
}

for (const key of Object.keys(FIVE)) {
  const go = `formation-${key}-go`;
  const { path, body, steps } = FIVE[key];

  test(`HQI-03 ${key}: says what is missing until it can be sent, then sends one exact request`, async () => {
    const v = await openSheet(key);
    try {
      await fill(v, key, async (missing, id) => {
        assert.equal(v.textOf(`formation-${key}-blocked`), missing);
        assert.equal(v.props(go).disabled, true);
        if (/-(reason|text)$/.test(id)) { await v.type(id, '   '); assert.equal(v.textOf(`formation-${key}-blocked`), missing, 'spaces are not an answer'); }
        await v.click(go);
        assert.deepEqual(v.writes(), [], 'a press on the blocked button sends nothing');
      });
      assert.ok(!v.has(`formation-${key}-blocked`));
      assert.equal(v.props(go).disabled, false);
      assert.deepEqual(v.writes(), [], 'nothing is sent before the last press');
      await v.click(go);
      const w = v.writes();
      assert.equal(w.length, 1);
      assert.equal(w[0].method, 'POST');
      assert.match(w[0].url, new RegExp(`^(https?://[^/]+)?/api/admin/formation/cases/fc_one/${path}$`));
      assert.deepEqual(w[0].body, { ...body, expected_revision: 6 });
      assert.ok(v.has(`formation-${key}-result`));
    } finally { await v.close(); }
  });

  test(`HQI-03 ${key}: a double press sends once`, async () => {
    const v = await openSheet(key, [['POST', POSTS, () => never()]]);
    try {
      await fill(v, key);
      await v.pressTwice(go);
      assert.equal(v.writes().length, 1);
      assert.equal(v.textOf(go), 'Saving…');
      assert.equal(v.props(go).disabled, true);
    } finally { await v.close(); }
  });

  test(`HQI-11 ${key}: with no answer it says so, reads the case before a second send, and keeps what was typed`, async () => {
    let fail = true; let readFails = true;
    const v = await openSheet(key, [['POST', POSTS, () => { if (fail) throw new TypeError('Failed to fetch'); return response({ ok: true }); }]]);
    const real = globalThis.fetch;
    globalThis.fetch = async (u, o = {}) => (readFails && (o.method || 'GET') === 'GET' && /cases\/fc_one$/.test(String(u)) ? response({ message: 'x' }, 500) : real(u, o));
    try {
      await fill(v, key);
      await v.click(go);
      assert.match(v.textOf(`formation-${key}-problem`), /may or may not have been saved.*Check the case$/);
      assert.ok(!v.has(`formation-${key}-result`));
      assert.equal(v.props(go).disabled, true);
      await v.click(go);
      assert.equal(v.writes().length, 1, 'nothing is sent twice while the first answer is unknown');
      await v.click(`formation-${key}-reload`);
      assert.match(v.textOf(`formation-${key}-problem`), /still not known whether this was saved/);
      assert.equal(v.props(go).disabled, true, 'a failed check does not free the button');
      readFails = false;
      await v.click(`formation-${key}-reload`);
      assert.match(v.textOf(`formation-${key}-checked`), /newest event: You added a note \(Called the partner\.\), .*17 Nov 2026/);
      await kept(v, key);
      fail = false;
      await v.click(go);
      assert.ok(v.has(`formation-${key}-result`));
      assert.deepEqual(v.writes().map((q) => q.body), Array(2).fill({ ...body, expected_revision: 6 }));
    } finally { await v.close(); }
  });

  test(`HQI-11 ${key}: a 409 is shown as a conflict, and Reload sends what was typed with the new revision`, async () => {
    let revision = 6;
    const v = await openSheet(key, [
      caseIsNow(() => FIVE[key].data({ revision })),
      ['POST', POSTS, (_u, o) => (JSON.parse(o.body).expected_revision === 7 ? response({ ok: true }) : response({ code: 'case_moved', message: 'This case changed. Reload it before trying again.' }, 409))],
    ]);
    try {
      await fill(v, key);
      await v.click(go);
      assert.match(v.textOf(`formation-${key}-problem`), /changed while you had it open\. Nothing was saved\.Reload$/);
      assert.equal(v.props(go).disabled, true, 'the stale revision is not sent again');
      revision = 7;
      await v.click(`formation-${key}-reload`);
      assert.ok(!v.has(`formation-${key}-problem`));
      await kept(v, key);
      await v.click(go);
      assert.deepEqual(v.writes().map((q) => q.body.expected_revision), [6, 7]);
      assert.ok(v.has(`formation-${key}-result`));
    } finally { await v.close(); }
  });
}
function caseIsNow(body) { return ['GET', /\/admin\/formation\/cases\/[^/?]+$/, () => response(body())]; }

test('HQI-03 reassign: the firm that has the case and a firm that fails a check cannot be chosen, and the review says what is lost', async () => {
  const v = await openSheet('reassign');
  try {
    assert.equal(v.props('formation-partner-pick-pa').disabled, true);
    assert.match(v.textOf('formation-partner-pick'), /Sample Partner A.*It has this case now.*Sample Partner C.*Sample Partner B.*No signed data agreement/s);
    assert.equal(v.props('formation-partner-pick-pb').disabled, true);
    await fill(v, 'reassign');
    assert.match(v.textOf('formation-reassign'), /Partner #12.*Sample Partner C.*loses access when you confirm.*The firm is at capacity\./s);
  } finally { await v.close(); }
});

test('HQI-03 release: a hold a check placed is not offered for release here', async () => {
  const v = await openSheet('release', [caseIs(kase({ on_hold: true, hold_reason: 'restricted_place' }))]);
  try {
    assert.equal(v.props('formation-release-go').disabled, true);
    assert.match(v.textOf('formation-release-blocked'), /came from a check/);
  } finally { await v.close(); }
});

test('HQI-03: a refusal is said in a sentence, never as the Worker’s code', async () => {
  for (const [key, code, said] of [
    ['release', 'hold_requires_review', /came from a check, not from a person/], ['refund', 'refund_review_already_requested', /already requested/],
    ['refund', 'paid_order_required', /No paid order/], ['hold', 'invalid_hold_reason', /in your own words/], ['note', 'visibility_not_allowed', /The Worker refused this\. Nothing was saved\./],
  ]) {
    const v = await openSheet(key, [['POST', POSTS, () => response({ error: code, code, message: `${code.replaceAll('_', ' ')}.` }, 409)]]);
    try {
      await fill(v, key);
      await v.click(`formation-${key}-go`);
      assert.match(v.textOf(`formation-${key}-problem`), said, code);
      assert.ok(!v.has(`formation-${key}-reload`), 'not a conflict');
    } finally { await v.close(); }
  }
});

test('HQI-11: offline, the sheet says it is not saved, keeps the values and sends once connected', async () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let online = false;
  const v = await openSheet('note', [['POST', POSTS, () => response({ ok: true })]]);
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return online; } } });
  try {
    await fill(v, 'note');
    await v.click('formation-note-go');
    assert.equal(v.textOf('formation-note-problem'), 'Offline · not saved. Your values are kept; try again when you are connected.');
    assert.deepEqual(v.writes(), [], 'nothing was sent, so "not saved" is certain');
    await kept(v, 'note');
    online = true;
    await v.click('formation-note-go');
    assert.ok(v.has('formation-note-result'));
  } finally { Object.defineProperty(globalThis, 'navigator', was); await v.close(); }
});

test('HQI-11: without the authenticator code the case is not reassigned; with it, the same request is sent again', async () => {
  let passed = false; let answer = false;
  const v = await openSheet('reassign', [['POST', POSTS, () => (passed ? response({ ok: true }) : response({ error: 'step_up_required', code: 'step_up_required', message: 'Enter your code.' }, 403))]]);
  const asked = [];
  const was = globalThis.dispatchEvent;
  globalThis.dispatchEvent = (e) => { if (e.type === 'studioos:step_up_required') { asked.push(e.type); e.detail.ack = true; passed = answer; e.detail.done(answer); } return true; };
  try {
    await fill(v, 'reassign');
    await v.click('formation-reassign-go');
    assert.equal(v.textOf('formation-reassign-problem'), 'You did not enter your authenticator code. Nothing was saved.');
    assert.deepEqual([asked.length, v.writes().length], [1, 1]);
    await kept(v, 'reassign');
    answer = true;
    await v.click('formation-reassign-go');
    assert.ok(v.has('formation-reassign-result'));
    assert.deepEqual(v.writes()[2].body, v.writes()[0].body);
  } finally { globalThis.dispatchEvent = was; await v.close(); }
});

/** The real router over the migrated schema: one case with a firm, a paid order and a rejected filing. */
function worker() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`DELETE FROM super_admins;
    INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (8, 'admin', 'Admin Eight', 'eight@example.test', 1, NULL), (30, 'founder', 'Sample Founder', 'founder@example.test', 1, 100);
    INSERT INTO formation_catalogue_versions (id, version) VALUES (901, 901);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (901, 901, 'DE');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (901, 901, 901, 'gmbh_fixture', 'Example form');
    INSERT INTO formation_cases (id, uid, user_id, intent, track, stage, waiting_on, hq_owner_user_id, partner_id, form_key, catalogue_version_id)
      VALUES (1, 'fc_one', 30, 'new_company', 'v2', 'submitted', 'registry', 8, 101, 'gmbh_fixture', 901);
    INSERT INTO projects (id, name, founder_id) VALUES (1, 'Sample venture', 100);
    INSERT INTO incorporations (id, user_id, project_id, jurisdiction_id, company_name, registered_agent_name, registered_agent_address, amount_cents, status, paid_at, stripe_payment_intent)
      VALUES (1, 30, 1, 'us_de_ccorp', 'Sample Company One', 'Agent', '1 Example Way', 500, 'packet_ready', '2026-09-10', 'pi_fixture');
    INSERT INTO formation_case_orders (case_id, incorporation_id) VALUES (1, 1);
    INSERT INTO formation_filings (id, uid, case_id, kind, state, submitted_on, decided_on, rejection_reason, pack_sha256, founder_approved_at, founder_approved_sha256)
      VALUES (1, 'f1', 1, 'incorporation', 'rejected', '2026-10-01', '2026-10-04', 'Name already taken', '${'a'.repeat(64)}', '2026-09-30 09:00:00', '${'a'.repeat(64)}');`);
  for (const [id, uid] of [[1, 'fp_a'], [2, 'fp_b']]) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Sample ${uid}`, `${uid}@example.test`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, uid, 100 + id);
    db.prepare("INSERT INTO formation_partner_coverage (formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, 'DE', 'gmbh_fixture', 'formation', 100, 1)").run(id);
    db.prepare("INSERT INTO formation_partner_credentials (formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES (?, 'DE', 'Example', 'X-1', 'Example regulator', '2099-12-31')").run(id);
  }
  db.exec(`INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, offered_at, expires_at)
    VALUES ('as_one', 1, 1, 101, 'formation', 'accepted', 8, '2026-09-01 09:00:00', '2099-01-01 09:00:00')`);
  const secret = 'fixture-only-formation-console-key-6701';
  const jti = grantWriteBar(db, 8);
  const env = { TOKENS: formationScreeningFixture(db, 1), DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development' };
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const signed = `${part({ alg: 'HS256' })}.${part({ user_id: 8, jti, iat: Date.UTC(2026, 11, 1) / 1000, exp: Date.UTC(2099, 0, 1) / 1000 })}`;
  const token = `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
  const busy = new Set();
  const ask = async (url, o = {}) => {
    const r = await workerCases.request(url.replace(/^.*\/admin\/formation\/cases/, ''), { method: o.method || 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: o.body }, env);
    return response(await r.json(), r.status);
  };
  const answer = (url, o) => { const p = ask(url, o); busy.add(p); p.finally(() => busy.delete(p)).catch(() => {}); return p; };
  /** The router signs in and reads the database, so its answers take longer than one flush. */
  const settled = async (view) => { do { await Promise.allSettled([...busy]); await view.flush(); } while (busy.size); };
  return { db, settled, one: (sql) => ({ ...db.prepare(sql).get() }), over: [['GET', /\/admin\/formation\/cases\/fc_one/, answer], ['POST', /\/admin\/formation\/cases\/fc_one/, answer]] };
}

test('HQI-03: the Worker’s own router takes each of the five requests, and the case reads back changed', async () => {
  const w = worker();
  const v = await mounted(CASE, { over: w.over });
  await w.settled(v);
  const send = async (key, steps) => {
    await v.click('admin-page-more');
    await v.click(`formation-action-${key}`);
    await w.settled(v);
    for (const [id, value] of steps) await v.type(id, value);
    if (key === 'reassign') await v.click('formation-reassign-go');
    await v.click(`formation-${key}-go`);
    await w.settled(v);
    const said = v.has(`formation-${key}-problem`) ? v.textOf(`formation-${key}-problem`) : v.textOf(`formation-${key}-result`);
    assert.ok(v.has(`formation-${key}-result`), `${key}: ${said}`);
    await v.click(`formation-${key}-done`);
    await w.settled(v);
    return said;
  };
  try {
    await send('note', [['formation-note-text', 'Called the partner.'], ['formation-note-visibility', 'hq_partner']]);
    assert.equal(w.one("SELECT visibility FROM formation_case_events WHERE kind = 'note'").visibility, 'hq_partner');
    assert.match(v.textOf('formation-panel-timeline'), /You added a note\.Called the partner\./);
    await send('hold', [['formation-hold-on', 'counsel'], ['formation-hold-reason', 'Counsel is reviewing.']]);
    assert.deepEqual(w.one('SELECT hold_reason, waiting_on FROM formation_cases'), { hold_reason: 'Counsel is reviewing.', waiting_on: 'counsel' });
    assert.match(v.textOf('formation-case-waiting'), /On hold · Waiting on Counsel.*Counsel is reviewing\./s);
    await send('release', []);
    assert.deepEqual(w.one('SELECT hold_reason, waiting_on FROM formation_cases'), { hold_reason: null, waiting_on: 'registry' });
    assert.match(await send('refund', [['formation-refund-reason', 'The registry rejected the filing.']]), /with payment pi_fixture/);
    assert.match(await send('reassign', [['formation-partner-pick-fp_b', 'fp_b'], ['formation-reassign-notice', 'return_request'], ['formation-reassign-reason', 'The firm is at capacity.']]), /Sample fp_b has the offer until/);
    assert.deepEqual(w.one("SELECT partner_id, state FROM formation_case_assignments WHERE uid <> 'as_one'"), { partner_id: 102, state: 'offered' });
    assert.equal(w.one("SELECT state FROM formation_case_assignments WHERE uid = 'as_one'").state, 'withdrawn');
    assert.equal(v.writes().length, 5);
  } finally { await v.close(); w.db.close(); }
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

// ── D11177: names and participants ──────────────────────────────────────────

const NAMES = { project_name: 'Sample Project', company_name: 'Sample Company Two', partner_name: 'Sample Firm A' };
const NO_NAMES = { project_name: null, company_name: null, partner_name: null };

test('D11177: a name is the name, not recorded, or unavailable; a share of 0 is 0%', () => {
  assert.deepEqual(caseName(NAMES, 'company', ['company']), { name: 'Sample Company Two' });
  assert.deepEqual(caseName(NO_NAMES, 'company', []), { state: 'not_recorded' });
  assert.deepEqual(caseName(NO_NAMES, 'company', ['project', 'company']), { state: 'unavailable' });
  assert.deepEqual([partnerText({ partner_id: 12, partner_name: 'Sample Firm A' }), partnerText({ partner_id: 12 }), partnerText({})], ['Sample Firm A · Partner #12', 'Partner #12', null]);
  assert.deepEqual([shareText(0), shareText(3333), shareText(10000), shareText(undefined)], ['0%', '33.33%', '100%', null]);
});

test('D11177: the queue names each case, keeps its reference, and tells an unrecorded name from an unread one', async () => {
  const items = [row('fc_one', NAMES), row('fc_two', { ...NO_NAMES, partner_id: 13 })];
  let v = await mounted('/admin/formation', { over: [['GET', /\/admin\/formation\/cases\?/, () => response(queue(items, { names_unreadable: [] }))]] });
  try {
    assert.match(v.textOf('formation-row-fc_one'), /Sample Company Two.*Project: Sample Project.*fc_one.*Sample Firm A.*Partner #12/s);
    assert.match(v.textOf('formation-row-fc_two'), /Company name not recorded.*Project name not recorded.*fc_two.*Firm name not recorded.*Partner #13/s);
    assert.match(v.textOf('formation-filter-partner'), /Sample Firm A · Partner #12.*Partner #13/s);
  } finally { await v.close(); }
  v = await mounted('/admin/formation', { over: [['GET', /\/admin\/formation\/cases\?/, () => response(queue([row('fc_one', { ...NAMES, company_name: null })], { names_unreadable: ['company'] }))]] });
  try {
    assert.match(v.textOf('formation-row-fc_one'), /Company name unavailable.*Sample Project/s);
    assert.ok(!v.textOf('formation-row-fc_one').includes('not recorded'));
  } finally { await v.close(); }
});

test('D11177: the filings board names each filing’s company, project and firm', async () => {
  const board = (over, names_unreadable = []) => ({ ...BOARD, names_unreadable, by_state: { ...BOARD.by_state, accepted: [], submitted: [{ ...filing(), case_uid: 'fc_one', legacy: false, partner_id: 12, ...NAMES, ...over }] } });
  for (const [reply, re] of [
    [board({}), /Sample Company Two.*Project: Sample Project.*Incorporation.*Sample Firm A/s],
    [board({ partner_id: null, partner_name: null }), /No partner yet/],
    [board({ partner_name: null }, ['partner']), /Firm name unavailable/],
  ]) {
    const v = await mounted('/admin/formation/filings', { over: [['GET', /\/admin\/formation\/filings/, () => response(reply)]] });
    try { assert.match(v.textOf('formation-filing-f1'), re); } finally { await v.close(); }
  }
});

test('D11177: the people tab lists the directors and owners; none, a count and a failed part are three different things', async () => {
  const participants = [
    { uid: 'p1', name: 'Sample Director', is_entity: false, roles: ['director', 'beneficial_owner'], ownership_bps: 6000, verification_state: 'verified', consent_to_act_at: '2026-11-19 10:00:00' },
    { uid: 'p2', name: 'Sample Holding', is_entity: true, roles: [], ownership_bps: 0, verification_state: 'unverified', consent_to_act_at: null },
  ];
  let v = await mounted(CASE, { over: [caseIs(kase(NAMES, { participants, names_unreadable: [] }))] });
  try {
    assert.match(v.textOf('formation-case-facts'), /Sample Company Two.*Sample Project.*Sample Firm A · Partner #12/s);
    assert.match(v.textOf('formation-case-head'), /Sample Company Two/, 'the case’s own company, not the name on its order');
    assert.match(v.textOf('formation-column-partner'), /Sample Firm A · Partner #12/);
    await v.click('formation-case-tab-people');
    assert.match(v.textOf('formation-people'), /Sample Founder/);
    assert.match(v.textOf('formation-participant-p1'), /Sample Director.*Person.*Director, beneficial owner.*60%.*Verified.*19 Nov 2026/s);
    assert.match(v.textOf('formation-participant-p2'), /Sample Holding.*Entity.*No role recorded.*0%.*Not verified.*No consent recorded/s);
  } finally { await v.close(); }
  v = await mounted(CASE, { over: [caseIs(kase({}, { participants: [] }))] });
  try { await v.click('formation-case-tab-people'); assert.match(v.textOf('formation-participants-empty'), /No director or owner is recorded.*measured 0/); } finally { await v.close(); }
  v = await mounted(CASE, { over: [caseIs(kase())] });
  try {
    await v.click('formation-case-tab-people');
    assert.match(v.textOf('formation-participants-unavailable'), /not a claim that none is recorded.*Try again/s);
    assert.ok(v.has('formation-people'), 'the people beside it stay');
  } finally { await v.close(); }
  v = await mounted(CASE, { user: OTHER, over: [caseIs({ ...counts(), participants: { count: 2 } })] });
  try {
    await v.click('formation-case-tab-people');
    assert.match(v.textOf('formation-participants-count'), /2 directors and owners.*Only the case’s HQ owner/s);
    assert.ok(!v.has('formation-participants'));
  } finally { await v.close(); }
});
