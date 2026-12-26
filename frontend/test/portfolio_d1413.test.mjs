// D1413 (#3696) — Portfolio: the canvas intake, the overview with projects
// nested (PF1), the company and project pages (PF2, PF3), the create sheets
// (PF4), the switcher (PF5), settings by scope (PF6) and the legal facts
// (PF8). Mounted on a stubbed fetch; props are read off `__reactProps$`.
// The names are the canvas's own samples, used as fixtures only.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/portfolio_d1413.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { missingRouteModules } from './_routesSource.mjs';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import { readDecision } from './_decisions.mjs';
import { renderedText } from './_renderedText.mjs';
import CompaniesProjects from '../src/pages/account/companies/CompaniesProjects.jsx';
import CompanySettingsTabs from '../src/pages/account/companies/CompanySettingsTabs.jsx';
import CompanyGeneralForm from '../src/pages/account/companies/CompanyGeneralForm.jsx';
import CompanySettingsAt from '../src/pages/account/companies/CompanySettingsAt.jsx';
import { CURRENCY_CODES, changes, formOf } from '../src/pages/account/companies/generalFormModel.js';
import PortfolioAddress, { portfolioTarget } from '../src/pages/account/companies/PortfolioAddress.jsx';
import { ActiveCompanyContext } from '../src/contexts/ActiveCompanyContext.js';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import * as adapter from '../src/pages/account/companies/portfolioAdapter.js';
import {
  INVESTOR_LINK, LINE, SIDEBAR_LABEL, TITLE, jurisdictionName, legalFacts, legalFormWord, peopleFact, portfolioCard, portfolioProjectFor,
  portfolioSections, slugCheckLine, slugFrom, statusPill, switcherPaths,
} from '../src/pages/account/companies/companiesModel.js';
import { accountPathFor } from '../src/pages/account/accountPhone.js';
import { scopeFor, entryLabels } from '../src/lib/settingsScope.js';
import { getActiveProject, resetActiveProjectForTests, selectProject, setActiveProject } from '../src/lib/activeProject.js';
import FirstProjectField from '../src/ui/FirstProject.jsx';
import { ownsProjects } from '../src/lib/activeRole.js';
import { PROJECTS_UNREAD, selectionLabel, setReadState, switcherProjects } from '../src/ui/CompanySwitcher.jsx';

const h = React.createElement;
const read = (p) => readFileSync(p, 'utf8');
const ok = (value) => ({ available: true, value });
const gone = (reason = 'x could not be read') => ({ available: false, reason });
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

// ---------------------------------------------------------------- fixtures (the canvas's samples)

const ME = 2;
/** D1136 + D1412: `GET /api/account/companies`. */
const SUMMARY = { companies: [
  { uid: 'nl', company_name: '[Northwind Labs Inc.]', my_role: 'owner', is_primary_admin: true, member_count: ok(8),
    legal: ok({ legal_name: '[Northwind Labs Inc.]', legal_form: 'c_corp', jurisdiction: 'US-DE', incorporation_date: '2026-03-12' }),
    primary_location: ok({ label: 'HQ', kind: 'headquarters', city: 'Lisbon', country: 'PT' }), location_count: ok(3),
    status: ok('active'), formation: ok(null), archived_at: null, counts: { projects: ok(2) } },
  { uid: 'hr', company_name: '[Harbor Robotics GmbH]', my_role: 'member', is_primary_admin: false, member_count: gone(),
    legal: ok({ legal_name: null, legal_form: null, jurisdiction: null, incorporation_date: null }),
    primary_location: ok(null), location_count: ok(0), status: ok('in_formation'), formation: ok({ order_id: 4 }), archived_at: null, counts: { projects: ok(0) } },
] };
const KNOWN = [{ id: 7, uid: 'nl', company_name: '[Northwind Labs Inc.]', my_role: 'owner', is_primary_admin: true }, { id: 8, uid: 'hr', company_name: '[Harbor Robotics GmbH]', my_role: 'member' }];
/** D1136: `GET /api/account/projects`, owned or seated. */
const PROJECTS = { projects: [
  { id: 1, name: '[Atlas Pilot]', my_seat: 'owner', company_id: 7, company_uid: 'nl', company_name: '[Northwind Labs Inc.]', stage: 'mvp', member_count: ok(4) },
  { formation_state: 'not_incorporated', id: 2, name: '[Lantern]', my_seat: 'owner', company_id: null, company_uid: null, company_name: null, stage: 'validation', member_count: ok(2) },
  { id: 3, name: '[Orbit Freight]', my_seat: 'cofounder', company_id: 99, company_uid: 'c99', company_name: 'Orbit Co', stage: 'mvp', member_count: gone() },
] };
/** D1415 part 2: `GET /api/account/switcher`. */
const SWITCHER = {
  companies: [
    { uid: 'nl', name: '[Northwind Labs Inc.]', slug: 'northwind-labs', path: '/c/northwind-labs', projects: ok([{ id: 1, name: '[Atlas Pilot]', path: '/c/northwind-labs/p/atlas-pilot' }]) },
    { uid: 'hr', name: '[Harbor Robotics GmbH]', slug: null, path: '/c/hr', projects: ok([]) },
  ],
  standalone: ok([{ id: 2, name: '[Lantern]', path: '/p/lantern', my_seat: 'owner' }]),
  elsewhere: ok([{ id: 3, name: '[Orbit Freight]', path: '/c/c99/p/3', company_name: 'Orbit Co' }]),
};
const COMPANY = { uid: 'nl', company_name: '[Northwind Labs Inc.]', website: 'northwind.example', logo_url: null, archived_at: null, members: [
  { user_id: ME, name: '[Avery Stone]', email: 'avery@example.test', role_in_company: 'Owner', is_primary_admin: true },
  { user_id: 5, name: '[Jordan Reyes]', email: 'jordan@example.test', role_in_company: 'Admin', is_primary_admin: false },
] };
/** D1415 + D1593: `GET /api/company/:uid/legal`. */
const LEGAL = {
  uid: 'nl', company_name: '[Northwind Labs Inc.]', legal_name: '[Northwind Labs Inc.]', legal_form: 'c_corp', jurisdiction: 'US-DE',
  registration_number: '7712345', incorporation_date: '2026-03-12', registered_agent_name: null, slug: 'northwind-labs', path: '/c/northwind-labs',
  registered_address: ok({ uid: 'l1', kind: 'registered', line1: '251 Little Falls Drive', city: 'Wilmington', region: 'DE', postal_code: '19808', country: 'US' }),
  mailing_address: ok(null), tax_id: ok({ recorded: true, kind: 'ein', last4: '4821' }),
  officers: ok([{ uid: 'o1', name: '[Avery Stone]', office: 'director', title: 'CEO', ceased_on: null }]),
  locations: ok([{ uid: 'l1', kind: 'registered', label: null, city: 'Wilmington', region: 'DE', country: 'US', closed_on: null }, { uid: 'l2', kind: 'headquarters', label: null, city: 'Lisbon', country: 'PT', closed_on: null }]),
  archived: false, can_edit: true,
};
const DOCS = { slots: [
  { kind: 'certificate_of_incorporation', label: 'Certificate of incorporation', document: { uid: 'd1', title: 'Certificate', created_at: '2026-03-12', has_file: true } },
  { kind: 'registered_agent_agreement', label: 'Registered agent agreement', document: null },
], other: ok([]), ventures: ok([]), can_upload: true };

function worker(over = {}) {
  return (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const path = new URL(url, 'http://x').pathname;
    const key = `${method} ${path}`;
    if (over[key]) return over[key](init);
    if (path === '/api/account/companies') return response(SUMMARY);
    if (path === '/api/account/projects') return response(PROJECTS);
    if (path === '/api/account/switcher') return response(SWITCHER);
    if (path === '/api/account/settings-scope') return response({ scope: 'company', tabs: [{ key: 'projects', available: true, children: [{ key: 'projects:1', label: '[Atlas Pilot]', path: '/c/northwind-labs/p/atlas-pilot/settings/general' }] }] });
    if (path === '/api/account/invitations') return response({ company: ok([]), project: ok([]) });
    if (key === 'GET /api/company/nl') return response(COMPANY);
    if (key === 'GET /api/company/nl/legal') return response(LEGAL);
    if (key === 'GET /api/company/nl/documents') return response(DOCS);
    if (key === 'GET /api/company/zz') return response({ code: 'not_found' }, 404);
    if (key === 'GET /api/projects/2') return response({ id: 2, name: '[Lantern]', company_id: null, stage: 'validation', sector: 'Climate', created_at: '2026-09-12 10:00:00', hq: null });
    if (key === 'GET /api/projects/2/members') return response({ members: [{ user_id: ME, name: '[Avery Stone]', role: 'owner', email: 'avery@example.test' }], can_manage: true, my_role: 'owner' });
    if (key === 'GET /api/projects/1') return response({ id: 1, name: '[Atlas Pilot]', company_id: 7, stage: 'mvp', sector: null, created_at: '2026-04-03 10:00:00', hq: 'Lisbon, Portugal' });
    if (key === 'GET /api/projects/1/members') return response({ members: [{ user_id: ME, name: '[Avery Stone]', role: 'owner' }], can_manage: true, can_edit: true, write_reason: null, my_role: 'owner' });
    if (path.startsWith('/api/account/slug-check')) return response({ available: true, reason: null, suggestion: null });
    if (method !== 'GET') return response({ ok: true, id: 9, uid: 'c9', company_name: 'Newco', name: 'Tidewater' });
    return response({});
  };
}

function Where() { const l = useLocation(); return h('i', { 'data-testid': 'where', 'data-path': l.pathname, 'data-search': l.search }); }

async function mount(role, { url = '/account/portfolio', handle = worker(), known = KNOWN, active = { id: 7, uid: 'nl', company_name: '[Northwind Labs Inc.]' }, element = null, path = null } = {}) {
  const restore = installDocument();
  localStorage.setItem('user', JSON.stringify({ id: ME, role, name: '[Avery Stone]' }));
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const seen = [];
  globalThis.fetch = async (u, init = {}) => {
    let body = null;
    try {
      if (init.body && typeof init.body === 'string') body = JSON.parse(init.body);
      else if (init.body && typeof init.body.get === 'function' && init.body.get('fields')) body = JSON.parse(init.body.get('fields')); // D4961: the one save posts the fields as a form part
    } catch { body = null; }
    seen.push({ call: `${(init.method || 'GET').toUpperCase()} ${new URL(String(u), 'http://x').pathname}`, body });
    return handle(String(u), init);
  };
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const switched = [];
  const created = [];
  const ctx = { company: active, setCompany: (c) => switched.push(c), companies: known, setCompanies: (c) => created.push(c) };
  const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  const page = element || h(CompaniesProjects, { role });
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] },
    h(AuthProvider, null, h(ActiveCompanyContext.Provider, { value: ctx },
      h(Routes, null,
        h(Route, { path: path || '/account/portfolio/*', element: h(React.Fragment, null, h(Where), page) }),
        h(Route, { path: '*', element: h(Where) })))))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  const all = (id) => walk(document.body).filter((n) => props(n)?.['data-testid'] === id);
  const fire = async (id, name, arg) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props(n)[name](arg); }); await settle(); };
  return {
    seen, switched,
    reads: () => seen.filter((s) => s.call.startsWith('GET ')).map((s) => s.call),
    writes: () => seen.filter((s) => !s.call.startsWith('GET ') && s.call !== 'POST /api/client-error'),
    text: () => textOf(document.body),
    of: (id) => { const n = byId(id); assert.ok(n, `no ${id}`); return textOf(n); },
    has: (id) => Boolean(byId(id)), count: (id) => all(id).length, prop: (id, k) => props(byId(id))?.[k],
    path: () => props(byId('where'))?.['data-path'],
    submit: (id) => fire(id, 'onSubmit', { preventDefault() {} }),
    click: (id) => fire(id, 'onClick'), change: (id, v) => fire(id, 'onChange', { target: { value: v, checked: v } }),
    focus: (id) => fire(id, 'onFocus', {}),
    mouseDown: (id) => fire(id, 'onMouseDown', { preventDefault() {} }),
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

// ---------------------------------------------------------------- the intake

test('the intake: the four canvases landed with support.js, each grid imports its page by name, and D1413 records them', () => {
  const files = ['Portfolio Account Page.dc.html', 'Portfolio · Boards.dc.html', 'Incorporate Flow Page.dc.html', 'Incorporate · Boards.dc.html'];
  for (const f of files) assert.ok(read(`design/incoming/${f}`).includes('src="./support.js"'), f);
  const pf = read('design/incoming/Portfolio · Boards.dc.html');
  const inc = read('design/incoming/Incorporate · Boards.dc.html');
  assert.match(pf, /dc-import name="Portfolio Account Page"/);
  assert.match(inc, /dc-import name="Incorporate Flow Page"/);
  assert.ok(pf.includes('PF8') && inc.includes('INC7'), 'each grid ends at its last board');
  assert.ok(existsSync('documentation/architecture/decisions/D1413.md'));
  const d = readDecision(1413);
  assert.match(d, /^## D1413 — /);
  for (const issue of ['#3932', '#3713', '#3706', '#3855']) assert.ok(d.includes(issue), `D1413 names ${issue}`);
});

// ---------------------------------------------------------------- the model

test('Portfolio is the section\'s name (owner Q1), and an investor\'s two Portfolios link to each other', () => {
  assert.equal(TITLE, 'Portfolio');
  assert.equal(SIDEBAR_LABEL, 'Portfolio');
  assert.match(LINE, /A company is a legal entity\. A project can stand alone, or sit inside a company\./);
  assert.deepEqual(INVESTOR_LINK, { label: 'Also in your investor Portfolio ›', to: '/portfolio' });
  assert.match(read('frontend/src/pages/investor/InvestorPortfolioCanvas.jsx'), /ACCOUNT_LINK\.label/);
  // D4416 changes the door's placement, not its name or investor cross-link.
  const app = read('frontend/src/App.jsx');
  const account = app.slice(app.indexOf('function UserDropdown('), app.indexOf('function PortalSwitcher'));
  assert.match(account, /<Link to="\/account\/portfolio"[\s\S]*?>\s*Portfolio\s*<\/Link>/);
});

test('the cards: D1412\'s legal line, location and status; a missing fact is "none", a failed one "unread", never 0', () => {
  const [nl, hr] = SUMMARY.companies.map((c) => portfolioCard(c));
  assert.deepEqual(nl.jurisdiction, { kind: 'value', text: 'Delaware, United States' });
  assert.deepEqual(nl.entityType, { kind: 'value', text: 'C-Corporation' });
  assert.deepEqual(nl.team, { kind: 'value', text: '8 people' });
  assert.deepEqual(nl.location, { kind: 'value', text: 'Lisbon, Portugal +2' });
  assert.deepEqual(nl.status, { label: 'Active', tone: 'ok' });
  assert.deepEqual(hr.status, { label: 'In formation', tone: 'warn' });
  assert.deepEqual(hr.jurisdiction, { kind: 'none' });
  assert.deepEqual(hr.location, { kind: 'none' });
  assert.deepEqual(hr.team, { kind: 'unread', what: 'Team' }, 'a failed count is never "0 people"');
  assert.deepEqual(peopleFact({ available: true, value: 1 }), { kind: 'value', text: '1 person' });
  assert.equal(statusPill(gone()), null, 'an unread status draws no pill');
  assert.deepEqual(statusPill(ok('active'), '2026-10-01'), { label: 'Archived', tone: 'neutral' });
  assert.equal(jurisdictionName('pt'), 'Portugal');
  assert.equal(jurisdictionName('GB-SCT'), 'Scotland, United Kingdom');
  assert.equal(legalFormWord('ltd'), 'Private limited company');
  assert.equal(slugFrom('Harbor Robotics GmbH'), 'harbor-robotics-gmbh');
  assert.deepEqual(slugCheckLine({ available: true }), { ok: true, text: '✓ Available' });
  assert.match(slugCheckLine({ available: false, reason: 'slug_taken', suggestion: 'ledgerline-2' }).text, /That address is taken\. Try ledgerline-2\./);
});

test('the sections nest projects by company_uid, then standalone, then seats; an unread projects read is unread under each card', () => {
  const s = portfolioSections(SUMMARY, PROJECTS, { switcher: SWITCHER, activeUid: 'nl' });
  assert.deepEqual(s.companies.map((c) => [c.uid, c.path, c.active, c.projects.value.map((p) => [p.id, p.path, p.team])]), [
    ['nl', '/c/northwind-labs', true, [[1, '/c/northwind-labs/p/atlas-pilot', '4']]],
    ['hr', '/c/hr', false, []],
  ]);
  assert.deepEqual(s.standalone.value.map((p) => [p.id, p.path, p.owner]), [[2, '/p/lantern', true]]);
  assert.deepEqual(s.seats.value.map((p) => [p.id, p.companyName, p.teamUnread]), [[3, 'Orbit Co', true]]);
  const unread = portfolioSections(SUMMARY, null);
  assert.ok(unread.companies.every((c) => c.projects.available === false), 'an unread list is not "no projects"');
  assert.equal(switcherPaths(null).size, 0, 'no switcher, no chips: never guessed');
});

test('the legal facts (PF2, PF8): masked tax ID, addresses in one line, officers by name; unread blocks stay unread', () => {
  const f = legalFacts(LEGAL);
  assert.equal(f.taxId.text, '•••• 4821');
  assert.match(f.registeredAddress.text, /251 Little Falls Drive, Wilmington, DE 19808, United States/);
  assert.equal(f.officers.text, '[Avery Stone] · CEO · Director');
  assert.deepEqual(f.registeredAgent, { kind: 'none' });
  assert.deepEqual(f.mailingAddress, { kind: 'none' });
  const broken = legalFacts({ ...LEGAL, tax_id: gone(), officers: gone(), registered_address: gone() });
  assert.deepEqual([broken.taxId.kind, broken.officers.kind, broken.registeredAddress.kind], ['unread', 'unread', 'unread']);
});

// ---------------------------------------------------------------- PF1 mounted

test('PF1 mounted: cards with their projects nested, addresses, standalone with Convert this project into a company, seats; never GET /api/projects', async () => {
  const v = await mount('founder');
  try {
    assert.match(v.of('portfolio-companies-count'), /Companies · 2/);
    assert.equal(v.count('company-card'), 2);
    assert.match(v.of('portfolio-project-1'), /\[Atlas Pilot\].*Project.*\/c\/northwind-labs\/p\/atlas-pilot.*MVP.*Team 4/s);
    assert.match(v.of('company-facts'), /Delaware, United States.*C-Corporation.*8 people.*Lisbon, Portugal \+2/s);
    assert.ok(v.text().includes('In formation'));
    assert.equal(v.prop('standalone-incorporate-2', 'href'), '/incorporate?project=2');
    assert.match(v.of('portfolio-seats'), /\[Orbit Freight\].*in Orbit Co/s);
    assert.ok(!v.reads().includes('GET /api/projects'), 'the every-project read');
    assert.ok(v.reads().includes('GET /api/account/switcher'));
    // Harbor's facts: "Not recorded" (muted) and its team "could not be read", never 0.
    const harbor = v.text().slice(v.text().indexOf('[Harbor Robotics GmbH]'));
    assert.match(harbor, /Not recorded/);
    assert.match(harbor, /Team could not be read/);
    assert.doesNotMatch(harbor.slice(0, 400), /\b0 people\b/);
    assert.match(v.of('portfolio-renamed'), /Companies and projects is now Portfolio, at \/account\/portfolio\./);
  } finally { await v.close(); }
});

test('pf7c2: one projects read failing is said under each company alone, while the cards still draw', async () => {
  const v = await mount('founder', { handle: worker({ 'GET /api/account/projects': () => response({ error: 'x' }, 503) }) });
  try {
    assert.equal(v.count('company-card'), 2);
    assert.equal(v.count('company-projects-unread'), 2);
    assert.match(v.of('company-projects-unread'), /Its projects could not be read\. That is not the same as having none\.Try again/);
    assert.ok(v.has('standalone-unread'));
  } finally { await v.close(); }
});

test('PF1m and PF4b: New ▾ opens Company or Project; New project sends its company in one create; a 402 says the plan', async () => {
  let v = await mount('founder');
  try {
    assert.equal(v.prop('portfolio-new', 'aria-haspopup'), 'menu');
    await v.click('portfolio-new');
    assert.match(v.of('portfolio-new-menu'), /CompanyA legal entity.*ProjectStart before you incorporate, or inside a company/s);
    await v.click('portfolio-new-project');
    await v.change('new-project-name', 'Tidewater');
    await v.change('new-project-pick-nl', true);
    await v.click('new-project-confirm');
    const w = v.writes();
    assert.deepEqual(w.map((x) => x.call), ['POST /api/projects']);
    assert.equal(w[0].body.company_id, 7);
    assert.equal(w[0].body.name, 'Tidewater');
  } finally { await v.close(); }
  v = await mount('founder', { handle: worker({ 'POST /api/projects': () => response({ error: 'tier_required', required: 'growth' }, 402) }) });
  try {
    await v.click('company-add-project-nl');
    await v.change('new-project-name', 'Second');
    await v.click('new-project-confirm');
    assert.match(v.of('new-project-locked'), /Your plan includes one active project/);
  } finally { await v.close(); }
});

test('PF4a: only the name and a first project are required (owner Q2, #5454); filled legal fields go on the create, then the tax ID and the address', async () => {
  const v = await mount('founder');
  try {
    await v.click('portfolio-new');
    await v.click('portfolio-new-company');
    assert.equal(v.prop('new-company-confirm', 'disabled'), true);
    await v.change('new-company-name', 'Newco');
    assert.equal(v.prop('new-company-confirm', 'disabled'), true, 'a company needs its first project');
    await v.change('new-company-first-project-name', 'Tidewater');
    assert.equal(v.prop('new-company-confirm', 'disabled'), false, 'the name and a project are enough');
    await v.change('new-company-form', 'gmbh');
    await v.change('new-company-tax-id', 'DE123456789');
    await v.click('new-company-confirm');
    const w = v.writes();
    assert.equal(w[0].call, 'POST /api/company/create');
    // The address made from the name is only shown: the Worker makes it (unique) when none is sent.
    assert.deepEqual(w[0].body, { legal_form: 'gmbh', company_name: 'Newco', first_project: { name: 'Tidewater' } });
    assert.equal(w[1].call, 'PUT /api/company/c9/tax-id');
    assert.match(v.of('companies-done'), /Newco is created and active on this device/);
  } finally { await v.close(); }
});

test('#5454: the first project is one of your own standalone projects or a new one; a list that failed is said, and a form opened again starts with no answer', async () => {
  const seated = { id: 4, name: '[Seated Only]', path: '/p/seated', my_seat: 'editor' };
  let v = await mount('founder', { handle: worker({ 'GET /api/account/switcher': () => response({ ...SWITCHER, standalone: ok([...SWITCHER.standalone.value, seated]) }) }) });
  try {
    await v.click('portfolio-new');
    await v.click('portfolio-new-company');
    await v.change('new-company-name', 'Newco');
    assert.match(v.of('new-company-first-project-pick'), /New project.*\[Lantern\]/);
    assert.doesNotMatch(v.of('new-company-first-project-pick'), /Seated Only/, 'its owner decides which company holds it');
    await v.change('new-company-first-project-pick', '2');
    assert.match(v.of('new-company-first-project'), /Its data room access ends/);
    assert.equal(v.has('new-company-first-project-name'), false);
    await v.click('new-company-confirm');
    assert.deepEqual(v.writes()[0].body, { company_name: 'Newco', first_project: { id: 2 } });
  } finally { await v.close(); }
  v = await mount('founder', { handle: worker({ 'GET /api/account/switcher': () => response({ error: 'x' }, 503) }) });
  try {
    await v.click('portfolio-new');
    await v.click('portfolio-new-company');
    await v.change('new-company-name', 'Newco');
    assert.match(v.of('new-company-first-project'), /could not be read\. You can still name a new one\./);
    assert.equal(v.has('new-company-first-project-pick'), false);
    await v.change('new-company-first-project-name', '   ');
    assert.equal(v.prop('new-company-confirm', 'disabled'), true, 'spaces are not a name');
    await v.change('new-company-first-project-name', 'Tidewater');
    assert.equal(v.prop('new-company-confirm', 'disabled'), false);
  } finally { await v.close(); }
  const said = []; const field = (key) => h(FirstProjectField, { key, id: 'f', onChange: (x) => said.push(x) });
  v = await mount('founder', { element: field('a') });
  try { assert.deepEqual(said, [null]); } finally { await v.close(); }
});

test('#5454: someone who cannot own a project makes a company with its name alone', async () => {
  for (const role of ['partner', 'investor', 'advisor']) {
    const v = await mount(role, { handle: worker({ 'POST /api/company/create': () => response({ id: 9, uid: 'c9', company_name: 'Newco' }) }) });
    try {
      await v.click('portfolio-new');
      await v.click('portfolio-new-company');
      assert.equal(v.has('new-company-first-project'), false, role);
      assert.match(v.of('new-company-sheet'), /the name is required/);
      await v.change('new-company-name', 'Newco');
      await v.click('new-company-confirm');
      assert.deepEqual(v.writes()[0].body, { company_name: 'Newco' });
    } finally { await v.close(); }
  }
  assert.deepEqual([{ role: 'founder' }, { role: 'advisor', licences: ['advisor', 'founder'] }, { role: 'founder', licences: ['advisor'] }, { role: 'admin' }, { role: 'exploring', licences: [] }, null].map(ownsProjects), [true, true, false, false, false, false]);
});

test('#5454: every form that creates a company sends its first project and will not submit without one', () => {
  const settings = read('frontend/src/pages/CompanySettingsPage.jsx');
  assert.equal((settings.match(/if \(asks && !first\) \{ flash\('Name its first project', 'error'\); return; \}/g) || []).length, 2);
  assert.equal((settings.match(/api\.createCompany\(\{ company_name, \.\.\.\(asks && \{ first_project: first \}\) \}\)/g) || []).length, 2);
  const switcher = read('frontend/src/ui/CompanySwitcher.jsx');
  assert.match(switcher, /if \(!name \|\| \(asksProject && !firstProject\) \|\| saving\) return;/);
  assert.match(switcher, /create\(name, asksProject \? \{ first_project: firstProject \} : \{\}\)/);
  const creators = readdirSync('frontend/src', { recursive: true }).filter((f) => /\.jsx?$/.test(f) && /createCompany\(/.test(read(`frontend/src/${f}`)));
  assert.deepEqual(creators.sort(), ['pages/CompanySettingsPage.jsx', 'ui/CompanySwitcher.jsx'], 'CreateSheets goes through the switcher\'s create()');
});

test('PF4: a name and a first project create even when the address made from it is held; a typed address is sent; an address without its country is said', async () => {
  let v = await mount('founder', { handle: worker({ 'POST /api/company/create': (init) => (JSON.parse(init.body).slug ? response({ code: 'slug_taken', message: 'Another company holds that address. Choose another.' }, 409) : response({ id: 9, uid: 'c9', company_name: 'Newco' })) }) });
  try {
    await v.click('portfolio-new');
    await v.click('portfolio-new-company');
    await v.change('new-company-name', 'Newco');
    await v.change('new-company-first-project-name', 'Tidewater');
    await v.click('new-company-confirm');
    assert.equal(v.writes()[0].body.slug, undefined);
    assert.match(v.of('companies-done'), /Newco is created/);
  } finally { await v.close(); }
  v = await mount('founder');
  try {
    await v.click('portfolio-new');
    await v.click('portfolio-new-company');
    await v.change('new-company-name', 'Newco');
    await v.change('new-company-first-project-name', 'Tidewater');
    await v.change('new-company-slug', 'newco-labs');
    await v.click('new-company-confirm');
    assert.equal(v.writes()[0].body.slug, 'newco-labs');
  } finally { await v.close(); }
  v = await mount('founder');
  try {
    await v.click('company-add-project-nl');
    await v.change('new-project-name', 'Second');
    await v.click('new-project-confirm');
    const w = v.writes().find((x) => x.call === 'POST /api/projects');
    assert.equal(w.body.slug, undefined, 'a project\'s address made from its name is the Worker\'s to make');
  } finally { await v.close(); }
  assert.match(read('frontend/src/pages/account/companies/CreateSheets.jsx'), /The registered address was not saved: it needs the country as a two-letter code/);
});

test('PF1: while the projects read, a card says Reading…, never "· 0" or "No projects yet"', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const v = await mount('founder', { handle: worker({ 'GET /api/account/projects': () => held.then(() => response(PROJECTS)) }) });
  try {
    assert.equal(v.count('company-projects-none'), 0);
    assert.equal(v.count('company-projects-unread'), 0);
    assert.doesNotMatch(v.of('company-projects'), /· 0/);
  } finally { release(); await v.close(); }
});

test('PF6a, D4152: General says a failed company read with Try again, never an empty form', async () => {
  const v = await mount('founder', { element: h(CompanyGeneralForm, { uid: 'nl' }), handle: worker({ 'GET /api/company/nl': () => response({ detail: 'boom' }, 500) }) });
  try {
    assert.match(v.of('company-general-unread'), /Settings could not be read\..*Try again/);
    assert.equal(v.count('company-general-form'), 0);
  } finally { await v.close(); }
});

// D4960: the General form draws what the server will accept (`viewer` on the company read), never what a cached role suggests.
const VIEWER = {
  editor: { member: true, can_edit: true, read_only: false, read_only_reason: null },
  hq: { member: false, can_edit: false, read_only: true, read_only_reason: 'hq_access' },
  support: { member: true, can_edit: false, read_only: true, read_only_reason: 'support_session' },
};
const generalOf = (viewer, members = COMPANY.members) => worker({ 'GET /api/company/nl': () => response({ ...COMPANY, members, viewer }) });

test('D4960: an admin who holds no seat opens the settings URL and gets a read-only form that cannot save', async () => {
  const v = await mount('admin', { element: h(CompanyGeneralForm, { uid: 'nl' }), handle: generalOf(VIEWER.hq, COMPANY.members.filter((m) => m.user_id !== ME)) });
  try {
    // Mutation checked: `canEditCompany` back to `role === 'admin'` → the select is enabled and the line is gone.
    assert.match(v.of('company-general-read-only'), /HQ reads this company; its members make the changes here/);
    assert.equal(v.prop('general-default-currency', 'disabled'), true);
    assert.equal(v.count('company-general-savebar'), 0);
    assert.equal(v.prop('company-logo-replace', 'disabled'), true);
    assert.deepEqual(v.writes(), []);
  } finally { await v.close(); }
});

test('D4960: the server\'s answer wins over a cached admin role, both ways', async () => {
  // An admin whose seat the server says can edit: enabled, no read-only line.
  const seated = await mount('admin', { element: h(CompanyGeneralForm, { uid: 'nl' }), handle: generalOf(VIEWER.editor) });
  try {
    assert.equal(seated.has('company-general-read-only'), false);
    assert.equal(seated.prop('general-default-currency', 'disabled'), false);
  } finally { await seated.close(); }
  // A cached founder who is an Owner in the members list, but whom the server marks read-only: disabled.
  const refused = await mount('founder', { element: h(CompanyGeneralForm, { uid: 'nl' }), handle: generalOf(VIEWER.support) });
  try {
    assert.match(refused.of('company-general-read-only'), /A support session can read this company but cannot change it/);
    assert.equal(refused.prop('general-default-currency', 'disabled'), true);
  } finally { await refused.close(); }
});

test('PF5: signing out forgets the picked project; a company made or switched to elsewhere clears a project of another company', () => {
  assert.match(read('frontend/src/App.jsx'), /setActiveCompanyId\(null\);[\s\S]{0,400}clearActiveProject\(\);/);
  const src = read('frontend/src/ui/CompanySwitcher.jsx');
  assert.match(src, /function switchTo\(next\) \{[\s\S]{0,400}clearActiveProject\(\)/);
  assert.match(src, /const whole = out\.available && parts\.byCompany != null && parts\.standalone != null;/);
});

// ---------------------------------------------------------------- PF2, PF3

test('PF2: the company page draws each block alone; Legal failing leaves Team and Documents; people by name, never by email', async () => {
  let v = await mount('founder', { url: '/account/portfolio/nl' });
  try {
    assert.ok(v.has('company-compliance-card'));
    assert.ok(!v.has('project-work-card'), 'a company has no Work card');
    assert.match(v.of('company-legal-facts'), /Delaware, United States.*7712345.*•••• 4821.*251 Little Falls Drive.*12 Mar 2026.*\[Avery Stone\] · CEO · Director/s);
    assert.match(v.of('company-locations'), /Registered office.*Wilmington.*Headquarters.*Lisbon, Portugal/s);
    assert.match(v.of('company-document-registered_agent_agreement'), /Registered agent agreementNot recorded.*Upload/s);
    assert.equal(v.prop('company-legal-edit', 'href'), '/account/portfolio/nl/settings/legal');
    assert.doesNotMatch(v.of('company-page'), /@example\.test/, 'people appear by name');
    assert.match(v.of('company-team'), /\[Avery Stone\] · you.*\[Jordan Reyes\]/s);
  } finally { await v.close(); }
  v = await mount('founder', { url: '/account/portfolio/nl', handle: worker({ 'GET /api/company/nl/legal': () => response({ error: 'x' }, 503) }) });
  try {
    assert.match(v.of('company-legal-unread'), /^Legal information could not be read\./);
    assert.match(v.of('company-locations-unread'), /^Locations could not be read\./);
    assert.ok(v.has('company-team') && !v.has('company-team-unread'), 'Team still draws');
    assert.ok(v.has('company-document-certificate_of_incorporation'), 'Documents still draw');
  } finally { await v.close(); }
  v = await mount('founder', { url: '/account/portfolio/zz' });
  try {
    assert.match(v.of('company-not-yours'), /This company is not yours to open\./);
  } finally { await v.close(); }
});

test('PF3: a standalone project offers Convert this project into a company (Incorporate, prefilled) and Move; a linked one names its company', async () => {
  let v = await mount('founder', { url: '/account/portfolio/projects/2' });
  try {
    assert.match(v.of('project-not-a-company'), /Not a company yet.*\[Lantern\] is a standalone project\. It is not a legal entity\./s);
    assert.equal(v.prop('project-make-company', 'href'), '/incorporate?project=2');
    assert.ok(v.has('project-move-under'));
    assert.ok(v.has('project-work-card'));
    assert.ok(!v.has('company-compliance-card'), 'a standalone project has no Compliance card');
    assert.match(v.of('project-facts'), /\/p\/lantern.*Validation.*Climate.*12 Sep 2026.*LocationNot recorded/s);
    assert.doesNotMatch(v.text(), /Legal/, 'a standalone project has no Legal anywhere');
  } finally { await v.close(); }
  v = await mount('founder', { url: '/account/portfolio/projects/1' });
  try {
    assert.match(v.of('project-linked-company'), /\[Northwind Labs Inc\.\].*Delaware, United States · C-Corporation.*Open company/s);
    assert.equal(v.prop('project-page-settings', 'href'), '/account/portfolio/nl/settings/projects/1');
  } finally { await v.close(); }
  assert.equal(portfolioProjectFor('/account/portfolio/projects/12'), '12');
  assert.equal(accountPathFor({ section: 'companies', projectId: '12' }), '/account/portfolio/projects/12');
});

// ---------------------------------------------------------------- PF6, PF8

test('PF6a: Default currency is a General field (#4736), Not recorded and never a guessed USD; D4152: no "Coming later" row', async () => {
  assert.equal(adapter.defaultCurrency, undefined, 'the #3932 stub is gone: General reads default_currency from the company');
  const v = await mount('founder', { element: h(CompanyGeneralForm, { uid: 'nl' }) });
  try {
    const form = v.of('company-general-form');
    assert.match(form, /Company name · required/);
    // D4152 §5–§7: no "Coming later" row, no internal path, no logo URL box.
    assert.doesNotMatch(v.text(), /Coming later|\/c\/|Logo URL/);
    assert.match(form, /Default currency/);
    assert.equal(v.count('company-general-savebar'), 0, 'nothing changed, so there is nothing to save');
  } finally { await v.close(); }
});

test('PF8: Company settings › Legal draws the facts and Edit; a member who is not an editor is told who may change them', async () => {
  let v = await mount('founder', { url: '/account/portfolio/nl/settings/legal', path: '/account/portfolio/:uid/settings/legal', element: h(CompanySettingsTabs, { tab: 'legal' }) });
  try {
    assert.match(v.of('company-legal-tab-facts'), /Registered agentNot recorded.*Mailing addressNot recorded/s);
    await v.click('company-legal-tab-edit');
    assert.ok(v.has('legal-sheet'));
    assert.equal(v.of('legal-tax-masked'), '•••• 4821', 'the tax ID is never shown whole');
    await v.change('legal-agent', '[Axal VC agent partner]');
    await v.click('legal-sheet-save');
    assert.deepEqual(v.writes().map((w) => [w.call, w.body]), [['PUT /api/company/nl/legal', { registered_agent_name: '[Axal VC agent partner]' }]]);
  } finally { await v.close(); }
  v = await mount('founder', {
    url: '/account/portfolio/nl/settings/legal', path: '/account/portfolio/:uid/settings/legal', element: h(CompanySettingsTabs, { tab: 'legal' }),
    handle: worker({ 'GET /api/company/nl/legal': () => response({ ...LEGAL, can_edit: false }) }),
  });
  try {
    assert.ok(!v.has('company-legal-tab-edit'));
    assert.match(v.of('company-legal-read-only'), /Only an admin of \[Northwind Labs Inc\.\] can change this\./);
  } finally { await v.close(); }
});

test('D5366: Projects follows the server capability, not a cached platform role', async () => {
  const at = { url: '/account/portfolio/nl/settings/projects/1', path: '/account/portfolio/:uid/settings/projects/:id', element: h(CompanySettingsTabs, { tab: 'projects' }) };
  let v = await mount('admin', {
    ...at,
    handle: worker({ 'GET /api/projects/1/members': () => response({ members: [], can_manage: false, can_edit: false, write_reason: 'hq_access' }) }),
  });
  try {
    assert.equal(v.has('company-project-edit'), false);
    assert.equal(v.has('company-project-move-out'), false);
    assert.match(v.of('company-project-read-only'), /HQ reads this project\. Its company members make the changes here\./);
  } finally { await v.close(); }

  v = await mount('founder', {
    ...at,
    handle: worker({ 'GET /api/projects/1/members': () => response({ members: [], can_manage: true, can_edit: true, write_reason: null }) }),
  });
  try {
    assert.ok(v.has('company-project-edit'), 'the server may allow an editor regardless of cached client role');
    assert.ok(v.has('company-project-move-out'));
  } finally { await v.close(); }
});

test('D5366: a support session gets the read-only Projects explanation', async () => {
  const v = await mount('founder', {
    url: '/account/portfolio/nl/settings/projects/1', path: '/account/portfolio/:uid/settings/projects/:id', element: h(CompanySettingsTabs, { tab: 'projects' }),
    handle: worker({ 'GET /api/projects/1/members': () => response({ members: [], can_manage: false, can_edit: false, write_reason: 'support_session' }) }),
  });
  try {
    assert.equal(v.has('company-project-edit'), false);
    assert.match(v.of('company-project-read-only'), /support session can read this project but cannot change it/i);
  } finally { await v.close(); }
});

test('PF6: the scope block — Legal has its address for a company; a standalone project has no Legal; a picked project decides', () => {
  const co = scopeFor({ company: { uid: 'nl', name: 'x' } });
  assert.equal(co.entries[1].children.find((c) => c.key === 'legal').path, '/account/portfolio/nl/settings/legal');
  const solo = scopeFor({ project: { id: 2, name: '[Lantern]', company: null } });
  assert.ok(!JSON.stringify(solo).includes('Legal'));
  assert.deepEqual(entryLabels(solo), ['Team', 'Project settings', 'General']);
  const inCo = scopeFor({ project: { id: 1, name: '[Atlas Pilot]', company: { uid: 'nl', name: 'x' } } });
  assert.equal(inCo.kind, 'company_project');
  assert.ok(read('frontend/src/ui/SidebarNav.jsx').includes('useScopeInView(activeCompany, activeProject)'));
});

// ---------------------------------------------------------------- PF5

test('PF5: the switcher nests projects, keeps the companies when projects fail, and badges the selection', () => {
  const parts = switcherProjects(SWITCHER);
  assert.deepEqual(parts.byCompany.get('nl').map((p) => p.id), [1]);
  assert.deepEqual(parts.standalone.map((p) => p.id), [2]);
  const broken = switcherProjects({ ...SWITCHER, standalone: gone(), companies: [{ ...SWITCHER.companies[0], projects: gone() }] });
  assert.equal(broken.byCompany, null);
  assert.equal(broken.standalone, null, 'a failed block is null, never []');
  assert.equal(PROJECTS_UNREAD, 'Projects could not be read');
  assert.deepEqual(selectionLabel({ company_name: 'NL' }, null, {}), { name: 'NL', type: 'Company', sub: null });
  assert.deepEqual(selectionLabel(null, { id: 2, name: '[Lantern]', company: null }, {}), { name: '[Lantern]', type: 'Project', sub: 'Standalone' });
  assert.equal(selectionLabel(null, { id: 1, name: 'A', company: { uid: 'nl', name: 'NL' } }, {}).sub, 'in NL');
  const src = read('frontend/src/ui/CompanySwitcher.jsx');
  assert.match(src, /data-testid="switcher-projects-unread"/);
  assert.match(src, /Create project/);
});

test('PF5: picking a project makes its company active; a throwing store still switches', () => {
  const restore = installDocument();
  try {
    resetActiveProjectForTests();
    const switched = [];
    selectProject({ id: 1, name: '[Atlas Pilot]', company: { uid: 'nl', name: 'NL' } }, { companies: KNOWN, switchTo: (c) => switched.push(c.uid) });
    assert.deepEqual(switched, ['nl']);
    assert.equal(getActiveProject().id, 1);
    selectProject({ id: 2, name: '[Lantern]', company: null }, { companies: KNOWN, switchTo: (c) => switched.push(c.uid) });
    assert.deepEqual(switched, ['nl'], 'a standalone project leaves the active company');
    localStorage.setItem = () => { throw new Error('blocked'); };
    localStorage.getItem = () => { throw new Error('blocked'); };
    setActiveProject({ id: 3, name: 'X', company: null });
    assert.equal(getActiveProject().id, 3, 'the tab still switches');
    resetActiveProjectForTests();
    assert.equal(getActiveProject(), null, 'a throwing store reads as none, never a crash');
  } finally { restore(); resetActiveProjectForTests(); }
});

// ---------------------------------------------------------------- addresses

test('the canonical addresses resolve under Account; anything not yours reads "This is not yours to open"', async () => {
  assert.equal(portfolioTarget({ company_uid: 'nl', project_id: null }), '/account/portfolio/nl');
  assert.equal(portfolioTarget({ company_uid: 'nl', project_id: 1 }), '/account/portfolio/projects/1');
  assert.equal(portfolioTarget({ company_uid: 'nl', project_id: 1 }, 'general'), '/account/portfolio/nl/settings/projects/1');
  assert.equal(portfolioTarget({ company_uid: null, project_id: 2 }, 'general'), '/projects/2/settings');
  assert.equal(portfolioTarget({ company_uid: 'nl' }, 'legal'), '/account/portfolio/nl/settings/legal');
  let v = await mount('founder', { url: '/c/northwind-labs', path: '/c/*', element: h(PortfolioAddress),
    handle: worker({ 'GET /api/account/resolve': () => response({ kind: 'company', company_uid: 'nl', project_id: null }) }) });
  try {
    assert.equal(v.path(), '/account/portfolio/nl');
    assert.ok(v.seen.some((s) => s.call === 'GET /api/account/resolve'));
  } finally { await v.close(); }
  v = await mount('founder', { url: '/c/someone-else', path: '/c/*', element: h(PortfolioAddress),
    handle: worker({ 'GET /api/account/resolve': () => response({ code: 'not_found' }, 404) }) });
  try {
    assert.match(v.of('portfolio-address-refused'), /This is not yours to open\./);
  } finally { await v.close(); }
});

// ---------------------------------------------------------------- house rules in the source

test('house rules: no Fill, no Ask on Account, no every-project read, no lightbox, no client before its route', () => {
  const dir = 'frontend/src/pages/account/companies';
  const files = readdirSync(dir).filter((f) => /\.(jsx?|mjs)$/.test(f));
  const src = files.map((f) => codeOnly(read(`${dir}/${f}`))).join('\n');
  assert.doesNotMatch(src, /\bFill\b/, 'the button is Ask, never Fill');
  assert.doesNotMatch(src, /AskButton|EadwynButton|openEadwynPanel/, 'Account has no Ask (owner Q8)');
  assert.doesNotMatch(src, /listProjects\(/, 'the every-project read');
  assert.ok(!existsSync(`${dir}/CompanyLightbox.jsx`), 'the company page replaced the lightbox (owner Q3)');
  assert.doesNotMatch(src, /CompanyLightbox/);
  // The seam imports only clients that exist; each is drift-checked against a mounted route.
  const seam = read(`${dir}/portfolioAdapter.js`);
  for (const m of seam.matchAll(/from '\.\.\/\.\.\/\.\.\/lib\/api\/([a-zA-Z]+)\.js'/g)) assert.ok(existsSync(`frontend/src/lib/api/${m[1]}.js`), m[1]);
  assert.doesNotMatch(seam, /CURRENCY_LATER|defaultCurrency/);
  // A failed read is "[Block] could not be read", alone, with Try again.
  assert.match(read(`${dir}/portfolioUi.jsx`), /\{what\} could not be read\. That is not the same as having none\./);
  // No bank link anywhere (owner Q7).
  assert.doesNotMatch(src, /bank account/i);
});

test('the routes: company settings tabs and the project page beside their siblings in App.jsx; the addresses in their module', () => {
  const app = read('frontend/src/App.jsx');
  for (const p of ['/account/portfolio/:uid/settings/legal', '/account/portfolio/:uid/settings/projects', '/account/portfolio/:uid/settings/projects/:id', '/account/portfolio/projects/:id']) {
    assert.ok(app.includes(`<Route path="${p}"`), p);
  }
  const mod = read('frontend/src/routes/portfolio.jsx');
  assert.match(mod, /<Route path="\/c\/\*"/);
  assert.match(mod, /<Route path="\/p\/\*"/);
  // #4105: App.jsx's glob collects the module; it is served when it is not reported.
  assert.deepEqual(missingRouteModules().filter((m) => m.file === 'frontend/src/routes/portfolio.jsx'), []);
});

test('the rendered overview says "Not recorded" in muted grey, never red', async () => {
  const html = renderToStaticMarkup(h('div', null, h((await import('../src/pages/account/companies/portfolioUi.jsx')).Fact, { fact: { kind: 'none' } })));
  // D5129: the shared Not recorded chip (dotted border, dash glyph), muted grey.
  assert.match(html, /<span class="[^"]*border-dotted[^"]*text-gray-600 dark:[^"]*text-gray-400"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Not recorded<\/span>/);
  assert.doesNotMatch(html, /red/);
  assert.equal(renderedText(html), 'Not recorded');
});

// ---------------------------------------------------------------- #4736: General's refusal and its default currency

test('#4736: General for a company the member cannot open is the refusal with Back to Portfolio, no Try again; a 500 keeps the retry', async () => {
  setReadState({ loading: false, failed: false });
  const refused = await mount('founder', { url: '/account/portfolio/zz/settings', path: '/account/portfolio/:uid/settings', element: h(CompanySettingsAt) });
  try {
    assert.equal(refused.of('company-settings-not-yours'), 'This company is not yours to open.Back to Portfolio');
    assert.equal(refused.count('company-settings-head'), 0, 'no tabs for a company that is not theirs');
    assert.equal(refused.count('company-general-unread'), 0);
    assert.equal(refused.count('company-general-form'), 0);
    assert.doesNotMatch(refused.text(), /Try again|could not be read|not_found|HTTP/);
  } finally { await refused.close(); }
  const bare = await mount('founder', { url: '/account/portfolio/zz/settings', path: '/account/portfolio/:uid/settings', element: h(CompanyGeneralForm, { uid: 'zz' }) });
  try { assert.equal(bare.has('company-settings-not-yours'), true, 'the form itself tells a 404 from a failure'); assert.equal(bare.count('company-general-unread'), 0); } finally { await bare.close(); }
  const failed = await mount('founder', { url: '/account/portfolio/nl/settings', path: '/account/portfolio/:uid/settings', element: h(CompanySettingsAt), handle: worker({ 'GET /api/company/nl': () => response({ detail: 'boom' }, 500) }) });
  try {
    assert.match(failed.of('company-general-unread'), /Settings could not be read\..*Try again/);
    assert.equal(failed.count('company-settings-not-yours'), 0);
  } finally { await failed.close(); setReadState({ loading: true, failed: false }); }
});

test('#4736: General draws Default currency, Not recorded when the company has none, the stored code when it has one, and saves only a change', async () => {
  // D4966 (#5312, CS-06): the control is a searchable combobox now, not a
  // `<select>`. The rule is the same: an unrecorded currency reads "Not
  // recorded", nothing is preselected, and only a change is sent.
  let v = await mount('founder', { element: h(CompanyGeneralForm, { uid: 'nl' }) });
  try {
    assert.equal(v.prop('general-default-currency', 'value'), 'Not recorded');
    assert.equal(v.prop('general-default-currency', 'role'), 'combobox');
    await v.focus('general-default-currency');
    assert.equal(v.prop('general-default-currency-none', 'aria-selected'), true, 'the empty choice is the unrecorded one, not a code');
    assert.match(v.of('general-section-identity'), /Default currency.*Not recorded/s);
    assert.equal(v.count('company-general-savebar'), 0);
  } finally { await v.close(); }
  v = await mount('founder', { element: h(CompanyGeneralForm, { uid: 'nl' }), handle: worker({ 'GET /api/company/nl': () => response({ ...COMPANY, default_currency: 'EUR' }) }) });
  try {
    assert.equal(v.prop('general-default-currency', 'value'), 'EUR · Euro');
    assert.equal(v.count('company-general-savebar'), 0, 'an unchanged currency is not a change');
    await v.focus('general-default-currency');
    await v.change('general-default-currency', 'GBP');
    await v.mouseDown('general-default-currency-GBP');
    await v.submit('company-general-form');
    assert.deepEqual(v.writes().map((w) => [w.call, w.body]), [['POST /api/company/nl/settings', { default_currency: 'GBP' }]]);
  } finally { await v.close(); }
});

test('#4736: formOf and changes carry default_currency; an unchanged one is not sent; CURRENCY_CODES is the Worker\'s list', () => {
  assert.equal(formOf({ default_currency: 'EUR' }).default_currency, 'EUR');
  assert.equal(formOf({ default_currency: null }).default_currency, '');
  const row = { company_name: 'A', default_currency: 'EUR' };
  assert.deepEqual(changes(formOf(row), row), {});
  assert.deepEqual(changes({ ...formOf(row), default_currency: 'usd' }, row), { default_currency: 'USD' });
  assert.deepEqual(changes({ ...formOf(row), default_currency: '' }, row), { default_currency: null }, 'cleared means null, never a guessed code');
  assert.deepEqual(changes(formOf({ company_name: 'A' }), { company_name: 'A' }), {}, 'not recorded stays not recorded');
  // D5029: the Worker's list is `lib/money.js`'s, which the Worker imports (services/currencies.ts builds its set from
  // it), so the form's list is held to that one source and the Worker is held to taking it from there.
  const worker = readFileSync('cloudflare-worker/src/services/currencies.ts', 'utf8');
  assert.match(worker, /import \{ CURRENCY_CODES \} from '\.\.\/\.\.\/\.\.\/frontend\/src\/lib\/money\.js';/);
  assert.match(worker, /ISO_4217_CODES: ReadonlySet<string> = new Set\(CURRENCY_CODES\)/);
  const money = readFileSync('frontend/src/lib/money.js', 'utf8');
  const listed = money.slice(money.indexOf('CURRENCY_CODES = Object.freeze(['), money.indexOf(']);'));
  const codes = [...listed.matchAll(/'([A-Z]{3})'/g)].map((m) => m[1]);
  assert.ok(codes.length > 100);
  assert.deepEqual([...CURRENCY_CODES], codes);
});
