/**
 * D7855 (#7855) — the organization page (RCF-01) and the fund profile's
 * manager link (RCF-03): roles from the organization read, a record's kind and
 * statements from that record's own read, the shared statement parts of #7757
 * and no second renderer, every state, a late answer dropped, and a manager
 * line that stays text until the organization read names that manager.
 *
 * Every fixture is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_organization_7855.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act, useLayoutEffect } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import { renderedText } from './_renderedText.mjs';
import FundCatalogProfile, { FundCatalogView } from '../src/pages/research/FundCatalogProfile.jsx';
import OrganizationProfile, { OrganizationView, RECORD_PAGE } from '../src/pages/research/OrganizationProfile.jsx';
import {
  ROLE_LABELS, backTarget, failedOrganization, linkedRecords, managerOrganization, mandateRows, relationWord,
} from '../src/pages/research/organizationRead.js';
import { researchFundsApi } from '../src/lib/api/researchFunds.js';
import { researchMyFundsApi } from '../src/lib/api/researchMyFunds.js';
import { researchOrganizationsApi } from '../src/lib/api/researchOrganizations.js';
import researchOrganizationsRoutes from '../src/routes/researchOrganizations.jsx';

const h = React.createElement;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
/** One card, or one mandate record: from its own test id to the next card's or record's, never cut at an id inside it. */
const CARDS = /data-testid="organization-(?:roles|relationships|mandate|records|investments|mandate-(?!fields|more)[^"]*)"/g;
const section = (out, id) => {
  const at = out.indexOf(`data-testid="${id}"`);
  assert.ok(at >= 0, `no ${id}`);
  const next = [...out.matchAll(CARDS)].map((m) => m.index).find((i) => i > at);
  return out.slice(at, next);
};

const prov = (publisher, reported_on) => ({ list_name: `${publisher} list`, list_title: `${publisher} list`, publisher, published_url: 'https://list.example/a', reported_on, imported_on: '2026-10-02', reviewed_on: '2026-10-05', verdict: 'cite only' });
const say = (wording, publisher = 'Source A', o = {}) => ({ wording, terms: [], old: false, provenance: prov(publisher, '2025-07-09'), ...o });
const rec = (...statements) => ({ status: 'recorded', statements, past_statements: [], tied: false, old: false });
const none = (reason) => ({ status: 'not_recorded', reason, statements: [], past_statements: [], tied: false, old: null });
const fund = (uid, name, record_kind, proposed = {}, o = {}) => ({
  item: { uid, name, record_kind, fund_year: 2024, fund_size_cents: 9_000_000_000, size_currency: 'EUR', sector_focus: null, provenance: prov('Source A', '2025-07-09'),
    proposed: { manager_name: none('x'), investment_stage: none('No source states a stage.'), investment_geography: none('No source states a geography.'), initial_cheque: none('No source states a cheque.'),
      lead_preference: none('No source states a lead preference.'), traction_requirement: none('No source states a traction requirement.'), interests: none('No source states interests.'), manager_aum: none('No source states AUM.'), ...proposed }, ...o },
  history: { vehicles: [], observations: [] }, reports: [], reports_status: 'ok', source_boundary: 'Reported snapshots only.',
});
const role = (r, o = {}) => ({ role: r, source_name: 'Register R', source_url: 'https://register.example/r', stated_on: '2026-11-03', ...o });
const rel = (relation, direction, uid, name, records = [], o = {}) => ({ relation, direction, organization: { uid, name, records }, source_url: 'https://www.list.example/x', source_locator: 'row 214', stated_on: '2025-10-20', ...o });
const ORG = {
  uid: 'org-hp', name: 'Harbor Test Partners',
  roles: [role('fund_manager'), role('registered_investment_adviser', { note: 'Registration is not evidence of a venture mandate.' })],
  records: [{ type: 'company', uid: 'co-1', name: 'Harbor Test LLP' }, { type: 'fund', uid: 'f-mgr', name: 'Harbor Test Partners', record_kind: 'manager' }],
  relationships: [
    rel('manages', 'outgoing', 'org-v1', 'Harbor Test Fund I', [{ type: 'fund', uid: 'f-v1', name: 'Harbor Test Fund I', record_kind: 'vehicle' }]),
    rel('advises', 'incoming', 'org-k', 'Kelp Test Advisory'),
  ],
};
const FUNDS = {
  'f-mgr': { state: 'ok', data: fund('f-mgr', 'Harbor Test Partners', 'manager', { manager_aum: rec(say('MANAGER AUM WORDS')), investment_stage: rec(say('MANAGER STAGE WORDS')) }) },
  'f-v1': { state: 'ok', data: fund('f-v1', 'Harbor Test Fund I', 'vehicle', { investment_stage: rec(say('VEHICLE STAGE WORDS'), say('OTHER STAGE WORDS', 'Source B')) }) },
};
const view = (o = {}) => html(h(OrganizationView, { organization: { state: 'ok', data: ORG }, funds: FUNDS, links: { companies: true, funds: true }, ...o }));

test('roles come from the organization read with their source and date; a role label is the Worker’s own', () => {
  const roles = renderedText(section(view(), 'organization-roles'));
  assert.match(roles, /Fund manager/);
  assert.match(roles, /Registered investment adviser/);
  assert.match(roles, /Registration is not evidence of a venture mandate\./);
  assert.match(roles, /Register R.*stated 3 Nov 2026/);
  const src = read('../../cloudflare-worker/src/services/researchFundOrgRole.ts');
  const block = /ORG_ROLE_LABEL[^=]*= \{([\s\S]*?)\n\};/.exec(src)[1];
  assert.deepEqual({ ...ROLE_LABELS }, Object.fromEntries([...block.matchAll(/(\w+): '([^']+)'/g)].map((m) => [m[1], m[2]])));
});

test('where the two reads disagree, the role and the record kind each show as their own read returned them', () => {
  // The organization read calls the record a vehicle and the organization a lender; the fund read says accelerator.
  const org = { ...ORG, roles: [role('lender')], relationships: [], records: [{ type: 'fund', uid: 'f-x', name: 'Odd Record', record_kind: 'vehicle' }] };
  const out = view({ organization: { state: 'ok', data: org }, funds: { 'f-x': { state: 'ok', data: fund('f-x', 'Odd Record', 'accelerator') } } });
  assert.match(renderedText(section(out, 'organization-roles')), /Lender/);
  assert.doesNotMatch(renderedText(section(out, 'organization-roles')), /Accelerator|Fund vehicle/);
  for (const id of ['organization-records', 'organization-mandate-f-x']) {
    assert.match(renderedText(section(out, id)), /Accelerator/, id);
    assert.doesNotMatch(renderedText(section(out, id)), /Fund vehicle|Lender/, id);
  }
  // Until the fund read answers there is no kind, not the organization read's copy.
  assert.doesNotMatch(renderedText(section(view({ organization: { state: 'ok', data: org }, funds: {} }), 'organization-records')), /Fund vehicle/);
});

test('relationships carry their direction, source, place in the source and date', () => {
  const out = section(view(), 'organization-relationships');
  assert.match(renderedText(out), /Manages Harbor Test Fund I.*list\.example.*place in the source: row 214 · stated 20 Oct 2025/);
  assert.match(renderedText(out), /Advised by Kelp Test Advisory/);
  assert.match(out, /href="\/research\/funds\/organizations\/org-k"/);
  assert.equal(relationWord({ relation: 'manages', direction: 'incoming' }), 'Managed by');
  assert.equal(relationWord({ relation: 'advises', direction: 'outgoing' }), 'Advises');
  // A source that is not a web address is never a link.
  const bad = view({ organization: { state: 'ok', data: { ...ORG, relationships: [rel('advises', 'incoming', 'o', 'O', [], { source_url: 'javascript:alert(1)', stated_on: null })] } } });
  assert.doesNotMatch(bad, /javascript:/);
  assert.match(renderedText(section(bad, 'organization-relationships')), /Source not named.*date not recorded/);
});

test('each statement sits under the record its own read returned it for, drawn by the shared parts', () => {
  const out = view();
  const mgr = section(out, 'organization-mandate-f-mgr');
  const veh = section(out, 'organization-mandate-f-v1');
  assert.match(mgr, /MANAGER AUM WORDS/); assert.match(mgr, /MANAGER STAGE WORDS/);
  assert.doesNotMatch(mgr, /VEHICLE STAGE WORDS/);
  // FieldValue's own marks: the shared statement element, the source chip, the disagreement and the "N sources" button.
  const all = veh;
  assert.match(all, /VEHICLE STAGE WORDS/); assert.doesNotMatch(all, /MANAGER (AUM|STAGE) WORDS/);
  assert.match(all, /data-testid="fund-statement"/);
  assert.match(all, /Sources disagree · the latest reported leads/);
  assert.match(all, /aria-label="2 sources state the investment stage\. Open the statements"/);
  assert.match(veh, /Harbor Test Fund I/);
  assert.doesNotMatch(renderedText(all), /Manager AUM/, 'a vehicle has no manager AUM line');
});

test('the page has no statement renderer of its own', () => {
  const page = read('../src/pages/research/OrganizationProfile.jsx');
  const lib = read('../src/pages/research/organizationRead.js');
  assert.match(page, /import \{ FieldList, StateChip, StatementsSheet \} from '\.\/FundProvenance\.jsx'/);
  assert.match(lib, /import \{ day, fieldView \} from '\.\/fundProfileRead\.js'/);
  // A renderer would have to read a statement's own keys; neither file does, and neither redefines a shared part.
  for (const [name, src] of [['page', page], ['readings', lib]]) {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\.wording|\.qualifier|currency_basis|currency_verified|review_flags|min_cents|max_cents|point_cents|\.statements\.map|parseFloat|parseInt/, name);
    assert.doesNotMatch(code, /(function|const) (StatementList|StatementCard|StatementWords|FieldValue|FieldList|chequeWording|chequeText|SourceChip|StateChip)\b/, name);
  }
});

test('an absent statement is Not recorded with its reason, folded lines name their fields, a failed field is Unavailable', () => {
  const out = view();
  const veh = section(out, 'organization-mandate-f-v1');
  assert.match(renderedText(veh), /Investment geography.*Not recorded.*No source states a geography\./);
  assert.match(renderedText(veh), /5 more read Not recorded · initial cheque, lead preference, traction requirement, interests, sector focus/);
  assert.doesNotMatch(renderedText(out), /Needs research/i);
  const rows = mandateRows(fund('a', 'A', 'vehicle', { interests: { status: 'unavailable' } }).item);
  assert.equal(rows.shown.find((r) => r.key === 'interests').state, 'unavailable', 'a failed field is never folded in with the absent ones');
  assert.ok(rows.more.every((r) => r.state === 'not_recorded' && r.reason));
});

test('investments read Not recorded with their reason until a source states one', () => {
  assert.match(renderedText(section(view(), 'organization-investments')), /Not recorded No source for investments is recorded yet\./);
  const org = { ...ORG, relationships: [rel('invested_in', 'outgoing', 'org-i', 'Invented Co', [], { investor_role: 'lead', amount: { amount_minor: 120_000_050, currency: 'EUR' } })] };
  const out = view({ organization: { state: 'ok', data: org } });
  assert.match(renderedText(section(out, 'organization-investments')), /Invented Co · lead investor · €1,200,000\.50.*row 214 · stated 20 Oct 2025/);
  assert.doesNotMatch(renderedText(section(out, 'organization-investments')), /Not recorded/);
  assert.doesNotMatch(section(out, 'organization-relationships'), /Invented Co/);
});

test('linked records: own and managed once each; a company is text for a reader Companies does not admit', () => {
  assert.deepEqual(linkedRecords(ORG).map((r) => [r.uid, r.own]), [['co-1', true], ['f-mgr', true], ['f-v1', false]]);
  const twice = { ...ORG, relationships: [ORG.relationships[0], rel('vehicle_of', 'incoming', 'org-v1', 'Harbor Test Fund I', ORG.relationships[0].organization.records)] };
  assert.equal(linkedRecords(twice).filter((r) => r.uid === 'f-v1').length, 1);
  const both = { ...ORG, records: [...ORG.records, ...ORG.relationships[0].organization.records] };
  assert.deepEqual(linkedRecords(both).filter((r) => r.uid === 'f-v1').map((r) => r.own), [true], 'its own record that it also manages is listed once');
  assert.match(view(), /href="\/research\/companies\/company\/co-1"/);
  const out = view({ links: { companies: false, funds: true } });
  assert.doesNotMatch(out, /\/research\/companies/);
  assert.match(renderedText(section(out, 'organization-records')), /Harbor Test LLP Directory company ?Companies not in your access/);
  assert.match(renderedText(section(out, 'organization-records')), /vintage 2024 · reported size €90m EUR/);
});

test('no person, affiliation, fit figure or Network link, whatever the payload carries', () => {
  const org = { ...ORG, people: [{ name: 'Pat Invented' }], fit: 91, contact_email: 'pat@person.example' };
  const f = { ...FUNDS, 'f-v1': { state: 'ok', data: fund('f-v1', 'V', 'vehicle', {}, { contact_name: 'Pat Invented', phone: '+00 000', notable_lps: 'Invented LP' }) } };
  const out = view({ organization: { state: 'ok', data: org }, funds: f });
  for (const word of ['Pat Invented', 'pat@person.example', '+00 000', 'Invented LP', '91', '/network', 'warm path']) assert.equal(out.includes(word), false, word);
});

test('a manager with no vehicle says so; an organization with nothing stated is Not recorded', () => {
  const out = view({ organization: { state: 'ok', data: { ...ORG, relationships: [], vehicles: 'No vehicle recorded' } } });
  assert.match(renderedText(section(out, 'organization-relationships')), /No vehicle recorded No source names a vehicle this organization manages\./);
  assert.doesNotMatch(out, /Open a vehicle/);
  const bare = view({ organization: { state: 'ok', data: { uid: 'o', name: 'Bare', roles: [], relationships: [], records: [{ type: 'company', uid: 'c', name: 'C' }] } } });
  assert.match(renderedText(bare), /Not recorded No source states a role/);
  assert.match(renderedText(bare), /Not recorded No source states a relationship/);
  assert.match(renderedText(bare), /No fund record is linked to this organization/);
  assert.match(renderedText(bare), /newest source date not recorded/);
});

test('loading, not found, refused, withdrawn and a failed read each draw their own state and none of the facts', () => {
  const at = (status, data) => view({ organization: failedOrganization(Object.assign(new Error('x'), { status, data })) });
  const cases = [
    [view({ organization: { state: 'loading' } }), 'organization-loading', /Loading this organization/],
    [at(404), 'organization-missing', /Organization not found/],
    [at(403), 'organization-refused', /This page is part of Funds/],
    [at(410, { reason: 'Source C withdrew its list.' }), 'organization-withdrawn', /Source C withdrew its list\. None of its facts are shown/],
    [at(503), 'organization-unavailable', /Unavailable.*could not be read.*Try again/],
    [at(undefined), 'organization-unavailable', /Try again/],
  ];
  for (const [out, id, words] of cases) {
    assert.match(out, new RegExp(`data-testid="${id}"`));
    assert.match(renderedText(out), words);
    assert.match(out, /data-testid="organization-back"/, 'Back stays usable');
    assert.doesNotMatch(out, /Harbor Test/);
    if (id !== 'organization-unavailable') assert.doesNotMatch(out, /Try again/);
  }
});

test('one record failing, gone or withdrawn leaves the rest, and a withdrawn one shows none of its facts', () => {
  const out = view({ funds: { ...FUNDS, 'f-v1': { state: 'unavailable' } } });
  assert.match(renderedText(section(out, 'organization-mandate-f-v1')), /Unavailable.*could not be read\. Roles and relationships are unaffected\..*Try again/);
  assert.match(out, /MANAGER AUM WORDS/);
  assert.match(renderedText(section(out, 'organization-records')), /kind and size Unavailable/);
  const gone = view({ funds: { ...FUNDS, 'f-v1': { state: 'withdrawn', reason: 'Its list was taken down.' } } });
  assert.match(renderedText(section(gone, 'organization-mandate-f-v1')), /A withdrawn record.*Withdrawn.*Its list was taken down\. None of its facts are shown/);
  for (const id of ['organization-mandate-f-v1', 'organization-records']) assert.doesNotMatch(section(gone, id), /Harbor Test Fund I|catalog\/f-v1/, id);
  assert.match(renderedText(section(view({ funds: { ...FUNDS, 'f-v1': { state: 'missing' } } }), 'organization-mandate-f-v1')), /Not in the directory/);
});

test('Back goes only to a fund profile that sent the reader', () => {
  const ok = backTarget({ back: '/research/funds/catalog/f-v1', label: 'Fund I', from: { back: '/research/funds?view=directory' } });
  assert.deepEqual(ok, { path: '/research/funds/catalog/f-v1', label: 'Fund I', state: { back: '/research/funds?view=directory' } });
  for (const back of ['https://evil.example', '//evil.example', '/admin', '/research/funds/catalog/a/../../admin', '/research/funds/catalog/a?x=1', undefined, 7]) assert.equal(backTarget({ back }), null, String(back));
  assert.match(renderedText(view({ back: ok })), /Back to Fund I/);
  assert.match(view(), /href="\/research\/funds"[^>]*data-testid="organization-back"|data-testid="organization-back"[^>]*href="\/research\/funds"/);
});

// ── the page with its reads ─────────────────────────────────────────────────

const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const allText = (n) => (n.nodeType === 3 ? n.textContent : (n.childNodes || []).map(allText).join(''));
async function routed(Page, path, url) {
  let navigate;
  // What is on screen the moment a navigation commits, before the page's own effects run.
  const commits = {};
  const Probe = () => { const { pathname } = useLocation(); useLayoutEffect(() => { commits[pathname] = document.body.childNodes.map(allText).join(''); }, [pathname]); return null; };
  const Nav = () => { navigate = useNavigate(); return null; };
  const m = await mountContracts(h(React.Fragment, null, h(Nav), h(Routes, null, h(Route, { path, element: h(Page) })), h(Probe)), url, { id: 1, role: 'founder' });
  return { ...m, commits, go: async (to) => { await act(async () => navigate(to)); await m.flush(); } };
}
async function until(m, done) { for (let i = 0; i < 40; i++) { if (done()) return; await m.flush(); } assert.fail(`not reached: ${m.text().slice(0, 400)}`); }
const byTid = (m, id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);

test('the page reads each linked fund record once, retries only the one that failed, and drops a late answer', async (t) => {
  const reads = [];
  let failV1 = true;
  const late = defer(); const lateFund = defer();
  t.mock.method(researchOrganizationsApi, 'read', async (uid) => (uid === 'slow' ? late.promise : uid === 'b' ? { ...ORG, uid: 'b', name: 'Second Org', relationships: [], records: [{ type: 'fund', uid: 'f-b', name: 'B record' }] } : ORG));
  t.mock.method(researchFundsApi, 'get', async (uid) => {
    reads.push(uid);
    if (uid === 'f-b') return lateFund.promise;
    if (uid === 'f-v1' && failV1) throw Object.assign(new Error('no'), { status: 503 });
    return FUNDS[uid].data;
  });
  const m = await routed(OrganizationProfile, '/research/funds/organizations/:uid', '/research/funds/organizations/org-hp');
  try {
    await until(m, () => m.text().includes('MANAGER AUM WORDS') && m.text().includes('could not be read'));
    assert.deepEqual([...reads].sort(), ['f-mgr', 'f-v1']);
    failV1 = false;
    await m.click('Try again');
    await until(m, () => m.text().includes('VEHICLE STAGE WORDS'));
    assert.deepEqual(reads.slice(2), ['f-v1']);
    // A slow organization, left before it answers.
    await m.go('/research/funds/organizations/slow');
    assert.doesNotMatch(m.text(), /Harbor Test/);
    assert.doesNotMatch(m.commits['/research/funds/organizations/slow'], /Harbor Test/, 'not for one frame either');
    await m.go('/research/funds/organizations/b'); await until(m, () => m.text().includes('Second Org'));
    await act(async () => { late.resolve({ ...ORG, name: 'Late Org' }); }); await m.flush();
    assert.doesNotMatch(m.text(), /Late Org/);
    assert.match(m.text(), /Second Org/, 'the late answer does not clear the page either');
    // A slow fund record of an organization the reader has left.
    await m.go('/research/funds/organizations/org-hp'); await until(m, () => m.text().includes('MANAGER AUM WORDS'));
    await act(async () => { lateFund.resolve(fund('f-b', 'LATE RECORD', 'vehicle')); }); await m.flush();
    assert.doesNotMatch(m.text(), /LATE RECORD|Second Org/);
  } finally { await m.unmount(); }
});

test('a record two organizations share keeps the answer of the one on screen', async (t) => {
  const first = defer(); let n = 0;
  t.mock.method(researchOrganizationsApi, 'read', async (uid) => ({ ...ORG, uid, name: `Org ${uid}`, relationships: [], records: [{ type: 'fund', uid: 'f-v1', name: 'Shared' }] }));
  t.mock.method(researchFundsApi, 'get', async () => { n += 1; return n === 1 ? first.promise : FUNDS['f-v1'].data; });
  const m = await routed(OrganizationProfile, '/research/funds/organizations/:uid', '/research/funds/organizations/a');
  try {
    await until(m, () => n === 1);
    await m.go('/research/funds/organizations/b'); await until(m, () => m.text().includes('VEHICLE STAGE WORDS'));
    await act(async () => { first.reject(Object.assign(new Error('late'), { status: 503 })); }); await m.flush();
    assert.match(m.text(), /VEHICLE STAGE WORDS/);
    assert.doesNotMatch(m.text(), /could not be read/);
  } finally { await m.unmount(); }
});

test('an organization with many vehicles reads a page of records at a time', async (t) => {
  const many = Array.from({ length: RECORD_PAGE + 3 }, (_, i) => ({ type: 'fund', uid: `v${i}`, name: `Vehicle ${i}`, record_kind: 'vehicle' }));
  const reads = [];
  t.mock.method(researchOrganizationsApi, 'read', async () => ({ ...ORG, relationships: [], records: many }));
  t.mock.method(researchFundsApi, 'get', async (uid) => { reads.push(uid); return fund(uid, `Vehicle ${uid}`, 'vehicle'); });
  const m = await routed(OrganizationProfile, '/research/funds/organizations/:uid', '/research/funds/organizations/x');
  try {
    await until(m, () => reads.length === RECORD_PAGE && byTid(m, 'organization-mandate-v0'));
    assert.equal(byTid(m, `organization-mandate-v${RECORD_PAGE}`), undefined);
    await m.click(`Read 3 more of ${RECORD_PAGE + 3} records`);
    await until(m, () => reads.length === RECORD_PAGE + 3 && byTid(m, `organization-mandate-v${RECORD_PAGE + 2}`));
    assert.equal(new Set(reads).size, reads.length);
  } finally { await m.unmount(); }
});

// ── the route ───────────────────────────────────────────────────────────────

test('the route is admitted exactly as /research/funds is, in the shell that rule gives', () => {
  const app = read('../src/App.jsx');
  const funds = /path="\/research\/funds\/catalog\/:id" element=\{guard\(labRoles\((\[[^\]]*\])\)/.exec(app)[1];
  const mod = read('../src/routes/researchOrganizations.jsx');
  assert.equal(/path="\/research\/funds\/organizations\/:uid" element=\{guard\(labRoles\((\[[^\]]*\])\)/.exec(mod)[1], funds);
  const roleFor = (effectiveRole, user) => {
    let got;
    researchOrganizationsRoutes({ guard: (_r, el) => { got = el.props.role; return el; }, labRoles: (x) => x, effectiveRole, user, location: { pathname: '/research/funds/organizations/x' } });
    return got;
  };
  assert.equal(roleFor('founder', { role: 'founder' }), 'founder');
  assert.equal(roleFor('investor', { role: 'investor', licences: ['investor', 'founder'] }), 'founder', 'a held Founder licence reads it in the founder shell');
  assert.equal(roleFor('investor', { role: 'investor', spinout_lab_active: 1 }), 'founder');
  assert.equal(roleFor('admin', { role: 'admin' }), 'founder');
});

// ── the fund profile's manager line (RCF-03) ────────────────────────────────

const VEHICLE = fund('f-v1', 'Harbor Test Fund I', 'vehicle', { manager_name: { status: 'recorded', value: 'Harbor Test Partners', provenance: prov('Source A', '2025-07-09'), statements: [say('Harbor Test Partners')], past_statements: [] } });
const OF_VEHICLE = { organization: { uid: 'org-v1', name: 'Harbor Test Fund I', roles: [], records: [], relationships: [rel('manages', 'incoming', 'org-hp', 'Harbor Test Partners')] } };

test('the manager is linked only when a sourced relationship names it, by the very name on the line', () => {
  const name = 'Harbor Test Partners';
  assert.equal(managerOrganization(OF_VEHICLE.organization, name)?.uid, 'org-hp');
  assert.equal(managerOrganization({ relationships: [rel('vehicle_of', 'outgoing', 'org-hp', ' harbor  test partners ')] }, name)?.uid, 'org-hp');
  assert.equal(managerOrganization(OF_VEHICLE.organization, 'Harbor-Test Partners'), null, 'a near match is not a match');
  assert.equal(managerOrganization({ relationships: [rel('manages', 'outgoing', 'o', name)] }, name), null, 'the vehicle managing it is not its manager');
  assert.equal(managerOrganization({ relationships: [rel('advises', 'incoming', 'o', name)] }, name), null, 'an adviser is not the manager');
  assert.equal(managerOrganization({ relationships: [rel('manages', 'incoming', 'a', name), rel('manages', 'incoming', 'b', name)] }, name), null, 'two of the same name: neither');
  assert.equal(managerOrganization(null, name), null);
  assert.equal(managerOrganization({ relationships: [rel('manages', 'incoming', 'o', '')] }, ''), null);
});

test('the manager line keeps its words in every state, and is a link in one', () => {
  const line = (managerOrg) => html(h(FundCatalogView, { fund: { loading: false, data: VEHICLE }, managerOrg }));
  const text = (out) => renderedText(out.replace(/<span aria-hidden="true">[^<]*<\/span>/g, ''));
  const states = { none: null, loading: { state: 'loading', link: null }, failed: { state: 'unavailable', link: null }, nobody: { state: 'ok', link: null }, linked: { state: 'ok', link: { uid: 'org-hp' } } };
  for (const [k, v] of Object.entries(states)) {
    const out = line(v);
    assert.match(text(out), /Managed by Harbor Test Partners · vintage 2024/, k);
    assert.equal(out.includes('/research/funds/organizations/org-hp'), k === 'linked', k);
    assert.equal(/Organization link unavailable/.test(out), k === 'failed', k);
    assert.equal(/Checking the organization record/.test(out), k === 'loading', k);
    assert.equal(/Organization link ready/.test(out), k === 'linked', k);
    assert.doesNotMatch(out, /Stated for the manager/);
  }
  const manager = fund('m', 'Harbor Test Partners', 'manager', { manager_name: VEHICLE.item.proposed.manager_name });
  assert.doesNotMatch(html(h(FundCatalogView, { fund: { loading: false, data: manager }, managerOrg: states.linked })), /fund-manager-link/, 'only a vehicle has the line');
});

test('the profile asks for the organization once, never the manager’s fund record, and is not blocked by a failure', async (t) => {
  const funds = [], orgs = [];
  const answer = defer();
  t.mock.method(researchFundsApi, 'get', async (uid) => { funds.push(uid); return uid === 'mgr' ? fund('mgr', 'Manager record page', 'manager', { manager_name: VEHICLE.item.proposed.manager_name }) : uid === 'nameless' ? fund('nameless', 'Nameless', 'vehicle') : VEHICLE; });
  t.mock.method(researchMyFundsApi, 'list', async () => ({ items: [] }));
  let fail = false;
  t.mock.method(researchOrganizationsApi, 'ofRecord', async (type, uid) => { orgs.push([type, uid]); if (fail) throw Object.assign(new Error('no'), { status: 503 }); return answer.promise; });
  const m = await routed(FundCatalogProfile, '/research/funds/catalog/:id', '/research/funds/catalog/f-v1');
  try {
    await until(m, () => m.text().includes('Checking the organization record'));
    assert.equal(byTid(m, 'fund-manager-link'), undefined);
    await act(async () => { answer.resolve(OF_VEHICLE); });
    await until(m, () => byTid(m, 'fund-manager-link'));
    assert.equal(m.props(byTid(m, 'fund-manager-link')).href, '/research/funds/organizations/org-hp');
    assert.deepEqual(orgs, [['fund', 'f-v1']]);
    assert.deepEqual(funds, ['f-v1']);
    // A vehicle whose manager is not recorded asks nothing.
    await m.go('/research/funds/catalog/nameless'); await until(m, () => m.text().includes('Nameless'));
    assert.equal(orgs.length, 1);
    assert.equal(byTid(m, 'fund-manager-link'), undefined);
    // Nor does a record that is not a vehicle: it has no such line.
    await m.go('/research/funds/catalog/mgr'); await until(m, () => m.text().includes('Manager record page'));
    assert.equal(orgs.length, 1);
    fail = true;
    await m.go('/research/funds/catalog/f-v1'); await until(m, () => m.text().includes('Organization link unavailable'));
    assert.match(m.text(), /Managed by Harbor Test Partners · vintage 2024/);
    assert.ok(byTid(m, 'fund-fact-strip'), 'the rest of the profile stays');
  } finally { await m.unmount(); }
});
