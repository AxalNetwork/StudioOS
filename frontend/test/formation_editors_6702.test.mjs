/**
 * D6702 (#6702, H6 of #6680) — HQ's formation editors, boards HQI-05 to
 * HQI-09: the partner directory and page, the catalogue, the country and form
 * editor, and rules with review and publish. Each component is mounted on its
 * own (the route that holds them is #6701's), with `fetch` answered per
 * address, so every acceptance line of the issue is checked against the
 * screen and the request it sends.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/formation_editors_6702.test.mjs
 *
 * Sample data only: no real partner, firm or person.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { partner, A, A_PLAIN, B, CONTENT, D, REVIEW_IN, answerFor } from './_formationEditorsFixture.mjs';
import FormationPartners from '../src/pages/admin/formation/FormationPartners.jsx';
import FormationPartner from '../src/pages/admin/formation/FormationPartner.jsx';
import FormationCatalogue from '../src/pages/admin/formation/FormationCatalogue.jsx';
import FormationFormEditor from '../src/pages/admin/formation/FormationFormEditor.jsx';
import FormationRules from '../src/pages/admin/formation/FormationRules.jsx';
import {
  catalogueFoot, catalogueRows, factSaveProblem, impactSentence, feeSaveProblem, gatesKnown, minorFrom, moneyText, publishBlock, signOffs, singlePartnerForms, suspendImpact, verifyBlock,
} from '../src/pages/admin/formation/formationEditorsModel.js';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const response = (body, status = 200) => ({
  ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body),
});
const TODAY = '2026-11-20';
const SUPER = { id: 7, is_super_admin: 1 };
const ADMIN = { id: 8, is_super_admin: 0 };

function handler(over = {}) {
  return (url, options = {}) => {
    const method = options.method || 'GET';
    for (const [k, f] of Object.entries(over)) if (url.includes(k) && (!f.method || f.method === method)) return f.answer(url, options);
    if (method !== 'GET') return response({ ok: true });
    const body = answerFor(url);
    if (body) return response(body);
    return response({}, 404);
  };
}

async function mounted(el, { handle = handler(), phone = false } = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const requests = [];
  globalThis.fetch = async (u, options = {}) => { requests.push({ url: String(u), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null }); return handle(String(u), options); };
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const flush = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => root.render(h(MemoryRouter, null, el)));
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  return {
    requests, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)), props: (id) => props(byId(id)), all: () => text(document.body),
    click: async (id) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props(n).onClick({ preventDefault() {}, stopPropagation() {} }); }); await flush(); },
    type: async (id, value) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props(n).onChange({ target: { value, checked: value } }); }); await flush(); },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}
const writes = (v) => v.requests.filter((q) => q.method !== 'GET');

// ── the rules, pure ─────────────────────────────────────────────────────────

test('a fact is Recorded only with a value, a source and a checked date', () => {
  const ok = { status: 'recorded', value: '1', source_id: 1, checked_on: '2026-10-01' };
  assert.equal(factSaveProblem(ok), null);
  assert.match(factSaveProblem({ ...ok, source_id: null }), /without a source and a checked date/);
  assert.match(factSaveProblem({ ...ok, checked_on: '' }), /without a source and a checked date/);
  assert.match(factSaveProblem({ ...ok, value: '  ' }), /without a source and a checked date/);
  assert.equal(factSaveProblem({ ...ok, status: 'provisional', source_id: null, checked_on: null }), null, 'Provisional needs no source');
  // The Worker refuses the same row (formationCatalogueEdit.ts sourcedRefusal).
  assert.match(read('cloudflare-worker/src/services/formationCatalogueEdit.ts'), /row\.status === 'recorded' && \(row\.source_id == null \|\| row\.checked_on == null \|\| row\.value == null\)/);
  assert.equal(feeSaveProblem({ amount_cents: null }), null, 'an empty amount is Not recorded, not a refusal');
  assert.match(feeSaveProblem({ amount_cents: 1200, source_id: 1, checked_on: null }), /needs a source and a checked date/);
});

test('Verify is blocked by a missing data agreement before anything else a Super Admin could fix', () => {
  assert.equal(verifyBlock(D, SUPER), 'No signed data agreement');
  assert.equal(verifyBlock(D, ADMIN), 'No signed data agreement');
  assert.equal(verifyBlock({ ...D, data_terms: { ...D.data_terms, dpa_signed_on: '2026-11-01' } }, SUPER), null);
  assert.equal(verifyBlock({ ...D, data_terms: { ...D.data_terms, dpa_signed_on: '2026-11-01' } }, ADMIN), 'Super Admin only');
  assert.equal(verifyBlock(A, SUPER), 'Already verified');
});

test('suspending names the forms where the partner is the only eligible one, and those that stay', () => {
  const impact = suspendImpact(A, [B]);
  assert.deepEqual(impact.offline.map((f) => f.form_key), ['uk_llp', 'ie_ltd']);
  assert.deepEqual(impact.stays.map((f) => [f.form_key, f.through]), [['uk_ltd', ['Sample Partner B']]]);
  assert.equal(impact.coverageOn, 3);
  assert.deepEqual(singlePartnerForms([A, B, D]).map((f) => f.form_key).sort(), ['ie_ltd', 'sg_pte', 'uk_llp']);
  // A draft partner's coverage makes no form eligible.
  assert.deepEqual(suspendImpact(D, [A, B]).offline, []);
});

test('Publish says why it is blocked: in review only, Super Admin only, not the editor, counsel signed off', () => {
  assert.equal(publishBlock({ ...REVIEW_IN, status: 'draft' }, SUPER), 'Submit for review first');
  assert.equal(publishBlock(REVIEW_IN, ADMIN), 'Super Admin only');
  assert.match(publishBlock(REVIEW_IN, SUPER), /^Not you: you edited this version\. Blocked until counsel signs off Singapore$/);
  assert.equal(publishBlock(REVIEW_IN, { id: 9, is_super_admin: 1 }), 'Blocked until counsel signs off Singapore');
  const signed = { ...REVIEW_IN, reviews: [{ ...REVIEW_IN.reviews[0], decision: 'approved' }] };
  assert.equal(publishBlock(signed, { id: 9, is_super_admin: 1 }), null);
  assert.equal(publishBlock({ ...signed, reviews: [{ ...signed.reviews[0], admitted: 0 }] }, { id: 9, is_super_admin: 1 }), 'Blocked until counsel signs off Singapore', 'an unadmitted approval counts');
  assert.equal(publishBlock({ ...REVIEW_IN, required_countries: [], reviews: [] }, { id: 9, is_super_admin: 1 }), null, 'a version that needs no counsel waits on none');
  assert.deepEqual(signOffs(REVIEW_IN).map((s) => s.state), ['pending']);
});

test('money and gates are said, never guessed', () => {
  assert.equal(moneyText(45000, 'GBP'), '450.00 GBP');
  assert.equal(moneyText(null, 'GBP'), null, 'no amount is not a zero');
  assert.equal(minorFrom('12.5', 'GBP'), 1250);
  assert.equal(minorFrom('', 'GBP'), null);
  assert.ok(Number.isNaN(minorFrom('12.505', 'GBP')));
  assert.equal(minorFrom('1200', 'JPY'), 1200);
  assert.equal(gatesKnown({ legacy: true }).kind, 'legacy');
  assert.equal(gatesKnown({ availability: 'orderable', offer_mode: 'orderable' }).kind, 'all');
  assert.equal(gatesKnown({ availability: 'information_only', offer_mode: 'orderable' }).kind, 'some_failed');
  assert.equal(gatesKnown({ availability: 'guided', offer_mode: 'guided' }).kind, 'mode');
});

// ── HQI-05 · the directory ──────────────────────────────────────────────────

test('HQI-05: the directory lists each partner, its data agreement and the forms with one eligible partner', async () => {
  const v = await mounted(h(FormationPartners, { viewer: ADMIN }));
  try {
    assert.match(v.textOf('formation-partner-row-pa'), /Sample Partner A/);
    assert.match(v.textOf('formation-partner-row-pa'), /Signed 2 Sep 2026/);
    assert.match(v.textOf('formation-partner-row-pd'), /Missing/);
    assert.match(v.textOf('formation-partner-row-pd'), /Draft/);
    assert.match(v.textOf('formation-partners-single'), /Forms with one eligible partner only · 3/);
    assert.match(v.textOf('formation-partners-single'), /uk_llp \(Sample Partner A\)/);
    assert.match(v.textOf('formation-partners-foot'), /3 partners · 2 verified, 1 draft/);
    await v.click('formation-partners-add');
    assert.equal(v.props('formation-partner-add-go').disabled, true, 'a firm was preselected');
    assert.doesNotMatch(v.textOf('formation-partner-add'), /Sample Partner A/, 'an already registered firm is offered again');
    await v.type('formation-partner-add-pick', 'firm-new');
    await v.click('formation-partner-add-go');
    assert.deepEqual(writes(v).map((w) => [w.method, w.url.replace(/^.*\/api/, ''), w.body]), [['POST', '/admin/formation/partners', { partner_uid: 'firm-new' }]]);
  } finally { await v.close(); }
});

test('HQI-05: a partner record that fails to read says Unavailable, never an empty column', async () => {
  const v = await mounted(h(FormationPartners, {}), { handle: handler({ '/admin/formation/partners/pb': { answer: () => response({ error: 'formation_partners_unreadable' }, 503) } }) });
  try {
    assert.match(v.textOf('formation-partner-row-pb'), /Unavailable/);
    assert.ok(v.has('formation-partners-single-unread'), 'the single-partner note was worked out from a partial read');
    assert.ok(!v.has('formation-partners-single'));
  } finally { await v.close(); }
});

// ── HQI-06 · the partner page ───────────────────────────────────────────────

test('HQI-06: cost is not rendered for an admin without Super Admin rights', async () => {
  const v = await mounted(h(FormationPartner, { uid: 'pa', viewer: ADMIN, today: TODAY }), { handle: handler({ '/admin/formation/partners/pa': { method: 'GET', answer: () => response(A_PLAIN) } }) });
  try {
    assert.match(v.textOf('formation-partner-cost-a1'), /^Super Admin only$/);
    assert.doesNotMatch(v.all(), /300\.00 GBP/);
    assert.match(v.textOf('formation-partner-coverage-a1'), /450\.00 GBP/, 'the founder-facing price is everyone’s');
    assert.equal(v.props('formation-partner-suspend').disabled, true);
    assert.match(v.textOf('formation-partner-suspend-why'), /Super Admin only/);
  } finally { await v.close(); }
  // Even a read that carried cost draws it only for the Super Admin.
  const leak = await mounted(h(FormationPartner, { uid: 'pa', viewer: ADMIN, today: TODAY }));
  try { assert.doesNotMatch(leak.all(), /300\.00 GBP/); } finally { await leak.close(); }
  const sa = await mounted(h(FormationPartner, { uid: 'pa', viewer: SUPER, today: TODAY }));
  try { assert.equal(sa.textOf('formation-partner-cost-a1'), '300.00 GBP'); } finally { await sa.close(); }
});

test('HQI-06B: Verify is disabled with "No signed data agreement" when it is missing', async () => {
  const v = await mounted(h(FormationPartner, { uid: 'pd', viewer: SUPER, today: TODAY }));
  try {
    assert.match(v.textOf('formation-partner-dpa-missing'), /Not signed/);
    await v.click('formation-partner-verify');
    assert.match(v.textOf('formation-partner-verify-dpa'), /Data agreement · not signed/);
    assert.match(v.textOf('formation-partner-verify-sheet-go'), /Verify · No signed data agreement/);
    assert.equal(v.props('formation-partner-verify-sheet-go').disabled, true);
    await v.type('formation-partner-verify-what', 'Contract and licences checked');
    await v.type('formation-partner-verify-review', '2027-05-01');
    assert.equal(v.props('formation-partner-verify-sheet-go').disabled, true, 'filling the form unblocked Verify without a data agreement');
    assert.equal(writes(v).length, 0);
  } finally { await v.close(); }
  const signed = { ...D, data_terms: { ...D.data_terms, dpa_signed_on: '2026-11-09' } };
  const ok = await mounted(h(FormationPartner, { uid: 'pd', viewer: SUPER, today: TODAY }), { handle: handler({ '/admin/formation/partners/pd': { method: 'GET', answer: () => response(signed) } }) });
  try {
    await ok.click('formation-partner-verify');
    await ok.type('formation-partner-verify-what', 'Contract and licences checked');
    await ok.type('formation-partner-verify-review', '2027-05-01');
    assert.equal(ok.props('formation-partner-verify-sheet-go').disabled, false);
    await ok.click('formation-partner-verify-sheet-go');
    assert.deepEqual(writes(ok).map((w) => [w.url.replace(/^.*\/api/, ''), w.body]), [['/admin/formation/partners/pd/verify', { what_was_checked: 'Contract and licences checked', next_review_on: '2027-05-01' }]]);
  } finally { await ok.close(); }
});

test('HQI-06B: Suspend names the forms that go offline before it confirms', async () => {
  const v = await mounted(h(FormationPartner, { uid: 'pa', viewer: SUPER, today: TODAY }));
  try {
    await v.click('formation-partner-suspend');
    const scope = v.textOf('formation-partner-impact-offline');
    assert.match(scope, /This takes 2 forms offline at once: United Kingdom uk_llp, Ireland ie_ltd/);
    assert.match(scope, /United Kingdom uk_ltd stays orderable through Sample Partner B/);
    assert.match(v.textOf('formation-partner-suspend-sheet-go'), /^Review$/, 'Scope confirms nothing');
    await v.click('formation-partner-suspend-sheet-go');
    assert.match(v.textOf('formation-partner-impact-offline'), /uk_llp/, 'the Review step dropped the forms that go offline');
    assert.equal(v.props('formation-partner-suspend-sheet-go').disabled, true, 'Suspend works with no reason');
    assert.equal(writes(v).length, 0, 'something was sent before the reason');
    await v.type('formation-partner-suspend-reason', 'Licence renewal evidence not received.');
    await v.click('formation-partner-suspend-sheet-go');
    assert.deepEqual(writes(v).map((w) => [w.url.replace(/^.*\/api/, ''), w.body]), [['/admin/formation/partners/pa/suspend', { reason: 'Licence renewal evidence not received.' }]]);
  } finally { await v.close(); }
});

// ── HQI-07 · the catalogue ──────────────────────────────────────────────────

test('HQI-07: the version bar, the forms with their state and gates, and Pause behind a reason', async () => {
  const v = await mounted(h(FormationCatalogue, { viewer: SUPER }));
  try {
    assert.match(v.textOf('formation-catalogue-published'), /Published v3/);
    assert.match(v.textOf('formation-catalogue-draft'), /Draft v4/);
    assert.match(v.textOf('formation-catalogue-gates-uk_ltd'), /All seven gates met/);
    assert.match(v.textOf('formation-catalogue-gates-sg_pte'), /A gate is not met/);
    assert.match(v.textOf('formation-catalogue-gates-us_de_ccorp'), /Legacy gate/);
    assert.match(v.textOf('formation-catalogue-state-sg_pte'), /Information only/);
    assert.ok(!v.has('formation-catalogue-readonly'));
    await v.click('formation-catalogue-pause-uk_ltd');
    assert.equal(v.props('formation-catalogue-pause-sheet-go').disabled, true, 'Pause works with no reason');
    await v.type('formation-catalogue-pause-reason', 'Registry fee change being checked.');
    await v.click('formation-catalogue-pause-sheet-go');
    assert.deepEqual(writes(v).map((w) => [w.url.replace(/^.*\/api/, ''), w.body]), [['/admin/formation/catalogue/forms/uk_ltd/pause', { reason: 'Registry fee change being checked.' }]]);
  } finally { await v.close(); }
});

test('HQI-11C: an admin without Super Admin rights reads the catalogue with pause and restricted places locked', async () => {
  const v = await mounted(h(FormationCatalogue, { viewer: ADMIN }));
  try {
    assert.match(v.textOf('formation-catalogue-readonly'), /Read only/);
    assert.equal(v.props('formation-catalogue-pause-uk_ltd').disabled, true);
    assert.ok(!v.has('formation-catalogue-restricted-add'));
    assert.ok(v.has('formation-catalogue-restricted-lock'));
    assert.ok(v.has('formation-catalogue-edit-uk_ltd'), 'editing a draft is any HQ author’s');
  } finally { await v.close(); }
});

// ── HQI-08 · the editor ─────────────────────────────────────────────────────

test('HQI-08: a fact cannot be saved as Recorded from the UI without a source and a date', async () => {
  const v = await mounted(h(FormationFormEditor, { version: 4, formKey: 'sg_pte' }));
  try {
    assert.match(v.textOf('formation-editor-fact-min_directors'), /Recorded/);
    assert.match(v.textOf('formation-editor-fact-min_directors'), /Sample registry guidance/);
    await v.click('formation-editor-fact-edit-registration_fee');
    await v.type('formation-editor-fact-value', '315 SGD');
    await v.type('formation-editor-fact-status', 'recorded');
    await v.type('formation-editor-fact-reason', 'Fee updated from the registry fee page.');
    assert.match(v.textOf('formation-editor-fact-problem'), /cannot be saved as Recorded without a source and a checked date/);
    assert.equal(v.props('formation-editor-fact-sheet-go').disabled, true, 'Save works without a source');
    await v.type('formation-editor-fact-source', '1');
    assert.equal(v.props('formation-editor-fact-sheet-go').disabled, true, 'Save works without a checked date');
    await v.type('formation-editor-fact-checked', '2026-11-18');
    assert.ok(!v.has('formation-editor-fact-problem'));
    assert.equal(writes(v).length, 0);
    await v.click('formation-editor-fact-sheet-go');
    const w = writes(v);
    assert.equal(w.length, 1);
    assert.deepEqual([w[0].method, w[0].url.replace(/^.*\/api/, '')], ['PUT', '/admin/formation/catalogue/drafts/4/facts']);
    assert.deepEqual(w[0].body, {
      key: { form_key: 'sg_pte', fact_key: 'registration_fee' },
      fields: { value: '315 SGD', status: 'recorded', blocking: 1, source_id: 1, checked_on: '2026-11-18' },
      revision: 'r-x2', reason: 'Fee updated from the registry fee page.',
    });
  } finally { await v.close(); }
});

test('HQI-11D: a stale revision is said as a conflict, in the sheet', async () => {
  const v = await mounted(h(FormationFormEditor, { version: 4, formKey: 'sg_pte' }), {
    handle: handler({ '/drafts/4/facts': { method: 'PUT', answer: () => response({ error: { code: 'revision_conflict', message: 'The row changed since you read it.' } }, 409) } }),
  });
  try {
    await v.click('formation-editor-fact-edit-min_directors');
    await v.type('formation-editor-fact-value', '2');
    await v.type('formation-editor-fact-reason', 'Registry guidance changed.');
    await v.click('formation-editor-fact-sheet-go');
    assert.match(v.textOf('formation-editor-fact-sheet'), /Someone saved this row after you opened it/);
  } finally { await v.close(); }
});

// ── HQI-09 · rules and publish ──────────────────────────────────────────────

test('HQI-09: Publish is disabled with the reason when the viewer edited the version and counsel has not signed off', async () => {
  const v = await mounted(h(FormationRules, { viewer: SUPER }));
  try {
    assert.equal(v.props('formation-rules-publish').disabled, true);
    assert.match(v.textOf('formation-rules-publish-why'), /Not you: you edited this version/);
    assert.match(v.textOf('formation-rules-publish-why'), /counsel signs off Singapore/);
    assert.match(v.textOf('formation-rules-blocked'), /Publish is blocked/);
    assert.match(v.textOf('formation-rules-signoff-SG'), /Waiting on counsel/);
    assert.match(v.textOf('formation-rules-editor'), /^You/);
    assert.match(v.textOf('formation-rules-rule-r1'), /Block/);
  } finally { await v.close(); }
  const signed = { ...REVIEW_IN, reviews: [{ ...REVIEW_IN.reviews[0], decision: 'approved' }] };
  const other = await mounted(h(FormationRules, { viewer: { id: 9, is_super_admin: 1 } }), { handle: handler({ '/reviews/versions/4': { method: 'GET', answer: () => response(signed) } }) });
  try {
    assert.equal(other.props('formation-rules-publish').disabled, undefined);
    await other.click('formation-rules-publish');
    await other.type('formation-rules-publish-reason', 'Quarterly fact review.');
    await other.click('formation-rules-publish-sheet-go');
    assert.deepEqual(writes(other).map((w) => [w.url.replace(/^.*\/api/, ''), w.body]), [['/admin/formation/reviews/versions/4/publish', { reason: 'Quarterly fact review.', review_round: 'round-1' }]]);
  } finally { await other.close(); }
});

test('HQI-09: Submit for review sends the content hash read and admitted counsel per country', async () => {
  const draft = { ...REVIEW_IN, status: 'draft', review_round: null, reviews: [] };
  const v = await mounted(h(FormationRules, { viewer: ADMIN }), { handle: handler({ '/reviews/versions/4': { method: 'GET', answer: () => response(draft) } }) });
  try {
    assert.match(v.textOf('formation-rules-publish-why'), /Submit for review first/);
    await v.click('formation-rules-submit');
    await v.type('formation-rules-submit-reason', 'Rule R6 changed.');
    assert.equal(v.props('formation-rules-submit-sheet-go').disabled, true, 'submitted without counsel for SG');
    await v.type('formation-rules-submit-counsel-SG', '20');
    await v.click('formation-rules-submit-sheet-go');
    assert.deepEqual(writes(v).map((w) => [w.url.replace(/^.*\/api/, ''), w.body]), [['/admin/formation/reviews/versions/4/submit', { reason: 'Rule R6 changed.', content_sha256: 'sha-content', reviewers: { SG: 20 } }]]);
  } finally { await v.close(); }
});

// ── phone ───────────────────────────────────────────────────────────────────

test('390: every table becomes one card per row, so none is wider than the screen', async () => {
  const v = await mounted(h(FormationPartners, {}), { phone: true });
  try {
    assert.ok(v.has('formation-partner-row-pa'));
    assert.doesNotMatch(v.all(), /Next licence expiryNext review/, 'the desktop header row is drawn on a phone');
  } finally { await v.close(); }
  const c = await mounted(h(FormationCatalogue, { viewer: ADMIN }), { phone: true });
  try { assert.match(c.all(), /easier on the desktop/); } finally { await c.close(); }
});

test('the five components stand alone: default exports, no route of their own, no shell', () => {
  for (const f of ['FormationPartners', 'FormationPartner', 'FormationCatalogue', 'FormationFormEditor', 'FormationRules']) {
    const src = read(`frontend/src/pages/admin/formation/${f}.jsx`);
    assert.match(src, new RegExp(`export default function ${f}\\(`));
    assert.doesNotMatch(src, /<Route\b|useParams\(|routes\/formation/, `${f} reads its own route`);
  }
});

// ── what the second read of #11117 found ────────────────────────────────────

test('a partner whose licence for the country has expired, or whose agreement is unsigned, keeps no form orderable', () => {
  const expired = { ...B, credentials: B.credentials.map((c) => ({ ...c, current: false })) };
  const elsewhere = { ...B, credentials: B.credentials.filter((c) => c.country !== 'GB') };
  const unsigned = { ...B, data_terms: { ...B.data_terms, dpa_signed_on: null } };
  for (const other of [expired, elsewhere, unsigned]) {
    const impact = suspendImpact(A, [other]);
    assert.ok(impact.offline.some((f) => f.form_key === 'uk_ltd'), 'uk_ltd goes offline with A');
    assert.deepEqual(impact.stays, []);
  }
  // A partner that makes nothing orderable takes nothing offline, and no other partner is claimed.
  const none = suspendImpact(D, [A, B]);
  assert.match(impactSentence(none, 'Ending'), /^Ending this partner takes no form offline: it makes no form orderable today\.$/);
  assert.match(impactSentence(suspendImpact(B, [{ ...A, coverage: [...A.coverage, ...B.coverage], credentials: [...A.credentials, ...B.credentials] }])), /every form it covers has another verified partner/);
});

test('HQI-06: switching coverage sends the opposite value and reads the partner again', async () => {
  let on = true;
  const v = await mounted(h(FormationPartner, { uid: 'pa', viewer: ADMIN, today: TODAY }), { handle: handler({
    '/coverage/a1': { method: 'PATCH', answer: (_, o) => { on = JSON.parse(o.body).on; return response({ ok: true }); } },
    '/partners/pa': { method: 'GET', answer: () => response({ ...A, coverage: A.coverage.map((c) => (c.uid === 'a1' ? { ...c, on } : c)) }) },
  }) });
  try {
    assert.match(v.textOf('formation-partner-coverage-toggle-a1'), /On/);
    await v.click('formation-partner-coverage-toggle-a1');
    assert.equal(v.textOf('formation-partner-coverage-toggle-a1'), 'Off', 'the button still reads On');
    await v.click('formation-partner-coverage-toggle-a1');
    assert.match(v.textOf('formation-partner-coverage-toggle-a1'), /On/);
    assert.deepEqual(writes(v).map((w) => w.body), [{ on: false }, { on: true }]);
  } finally { await v.close(); }
});

test('HQI-06: the data agreement sends only the terms that changed, and nothing when none did', async () => {
  const kept = { ...A, data_terms: { ...A.data_terms, retention_terms: '6 years', deletion_contact: 'Sample contact' } };
  const v = await mounted(h(FormationPartner, { uid: 'pa', viewer: ADMIN, today: TODAY }), { handle: handler({ '/partners/pa': { method: 'GET', answer: () => response(kept) } }) });
  try {
    await v.click('formation-partner-dpa-edit');
    assert.equal(v.props('formation-partner-dpa-sheet-go').disabled, true, 'Save works with nothing changed');
    await v.type('formation-partner-dpa-retention', '7 years');
    await v.type('formation-partner-dpa-deletion', '');
    await v.click('formation-partner-dpa-sheet-go');
    assert.deepEqual(writes(v).map((w) => w.body), [{ retention_terms: '7 years', deletion_contact: null }]);
  } finally { await v.close(); }
});

test('HQI-08: a changed value or source needs the day of a new check, and the save sends it', async () => {
  const sources = { '/catalogue/sources': { answer: () => response({ sources: [{ id: 1, title: 'One' }, { id: 2, title: 'Two' }] }) } };
  const v = await mounted(h(FormationFormEditor, { version: 4, formKey: 'sg_pte' }), { handle: handler(sources) });
  const disabled = () => v.props('formation-editor-fact-sheet-go').disabled;
  const day = () => v.props('formation-editor-fact-checked').value;
  const open = async () => {
    await v.click('formation-editor-fact-edit-min_directors');
    await v.type('formation-editor-fact-reason', 'Registry guidance changed.');
  };
  const save = async () => {
    await v.click('formation-editor-fact-sheet-go');
    await v.click('formation-editor-fact-sheet-done');
    return writes(v).at(-1).body.fields;
  };
  try {
    const stored = { value: '1', status: 'recorded', blocking: 1, source_id: 1 };
    // Nothing that was checked changes: the save names no day, so the checker stays.
    await open();
    assert.deepEqual(await save(), stored);
    for (const [id, value, back, fields] of [['value', '2', '1', { value: '2' }], ['source', '2', '1', { source_id: 2 }]]) {
      await open();
      await v.type(`formation-editor-fact-${id}`, value);
      assert.deepEqual([day(), disabled()], ['', true], `${id}: the earlier day is taken out and Save waits`);
      assert.match(v.textOf('formation-editor-fact-recheck'), /The check of 1 Oct 2026 does not cover this change/);
      // Put back as it was, the earlier check stands again.
      await v.type(`formation-editor-fact-${id}`, back);
      assert.deepEqual([day(), disabled(), v.has('formation-editor-fact-recheck')], ['2026-10-01', false, false]);
      await v.type(`formation-editor-fact-${id}`, value);
      // The same day typed again is a new check, and is sent.
      await v.type('formation-editor-fact-checked', '2026-10-01');
      assert.deepEqual(await save(), { ...stored, ...fields, checked_on: '2026-10-01' });
    }
    // A day typed first is the new check's, so a later change of value keeps it.
    await open();
    await v.type('formation-editor-fact-checked', '2026-11-18');
    await v.type('formation-editor-fact-value', '2');
    assert.deepEqual(await save(), { ...stored, value: '2', checked_on: '2026-11-18' });
  } finally { await v.close(); }
});

test('HQI-08: a changed fee amount needs the day of a new check; the same amount written another way does not', async () => {
  const content = CONTENT(4, 'draft');
  content.content = { ...content.content, fees: content.content.fees.map((x) => ({ ...x, amount_cents: 31500, source_id: 1, checked_on: '2026-10-01', checked_by: 8 })) };
  const v = await mounted(h(FormationFormEditor, { version: 4, formKey: 'sg_pte' }), { handle: handler({ '/catalogue/versions/4': { answer: (url) => response(/\/4$/.test(url) ? content : answerFor(url)) } }) });
  try {
    await v.click('formation-editor-fee-edit-gov_fee');
    await v.type('formation-editor-fee-reason', 'The registry raised its fee.');
    await v.type('formation-editor-fee-amount', '315');
    assert.equal(v.props('formation-editor-fee-checked').value, '2026-10-01');
    await v.type('formation-editor-fee-amount', '320.00');
    assert.deepEqual([v.props('formation-editor-fee-checked').value, v.props('formation-editor-fee-sheet-go').disabled], ['', true]);
    assert.ok(v.has('formation-editor-fee-recheck'));
    await v.type('formation-editor-fee-checked', '2026-11-18');
    await v.click('formation-editor-fee-sheet-go');
    assert.deepEqual(writes(v)[0].body.fields, { amount_cents: 32000, source_id: 1, checked_on: '2026-11-18' });
  } finally { await v.close(); }
});

test('HQI-11D: after a conflict, Cancel reads the row again, so the next save carries the new revision', async () => {
  let saved = false;
  const v = await mounted(h(FormationFormEditor, { version: 4, formKey: 'sg_pte' }), { handle: handler({
    '/drafts/4/facts': { method: 'PUT', answer: (_, o) => {
      if (JSON.parse(o.body).revision === 'r-new') return response({ ok: true });
      saved = true;
      return response({ error: { code: 'revision_conflict', message: 'The row changed since you read it.' } }, 409);
    } },
    '/catalogue/versions/4': { answer: (url) => {
      if (!/\/4$/.test(url)) return response(answerFor(url));
      const c = CONTENT(4, 'draft');
      return response(saved ? { ...c, content: { ...c.content, facts: c.content.facts.map((x) => (x.fact_key === 'min_directors' ? { ...x, value: '3', revision: 'r-new' } : x)) } } : c);
    } },
  }) });
  try {
    await v.click('formation-editor-fact-edit-min_directors');
    await v.type('formation-editor-fact-value', '2');
    await v.type('formation-editor-fact-reason', 'Registry guidance changed.');
    await v.click('formation-editor-fact-sheet-go');
    assert.match(v.textOf('formation-editor-fact-sheet-refusal'), /open the row again/);
    await v.click('formation-editor-fact-sheet-cancel');
    assert.match(v.textOf('formation-editor-fact-min_directors'), /3/);
    await v.click('formation-editor-fact-edit-min_directors');
    await v.type('formation-editor-fact-reason', 'Checked against the new row.');
    await v.click('formation-editor-fact-sheet-go');
    assert.equal(writes(v).at(-1).body.revision, 'r-new');
  } finally { await v.close(); }
});

test('HQI-07: when availability cannot be read, no form is called unpublished and nothing is counted', async () => {
  const v = await mounted(h(FormationCatalogue, { viewer: ADMIN }), { handle: handler({ '/api/formation/catalogue': { answer: () => response({}, 500) } }) });
  try {
    assert.equal(v.textOf('formation-catalogue-state-uk_ltd'), 'Unavailable');
    assert.match(v.textOf('formation-catalogue-gates-uk_ltd'), /Not known until availability reads/);
    assert.match(v.textOf('formation-catalogue-foot'), /3 forms in 3 countries · how many are orderable is not known/);
    assert.doesNotMatch(v.textOf('formation-catalogue-table'), /Not published|in v4 only/);
  } finally { await v.close(); }
  // Read, and the form is not in the published version: that is known.
  const rows = catalogueRows(CONTENT(4, 'draft').content, { forms: [] });
  assert.match(catalogueFoot(rows), /0 orderable/);
  assert.equal(gatesKnown(rows.find((r) => r.key === 'uk_ltd')).kind, 'unread');
});

test('HQI-08: an unknown version is said to be unknown; a failed read still offers Retry; no source is not an offer to add one', async () => {
  const at = (status, body) => ({ handle: handler({ '/catalogue/versions/9': { answer: () => response(body, status) } }) });
  const none = await mounted(h(FormationFormEditor, { version: 9, formKey: 'sg_pte' }), at(404, { error: 'version_not_found', message: 'There is no catalogue version with that number.' }));
  try { assert.match(none.textOf('formation-editor-no-version'), /No catalogue version is numbered 9/); assert.ok(!none.has('formation-editor-read-unreadable')); } finally { await none.close(); }
  const down = await mounted(h(FormationFormEditor, { version: 9, formKey: 'sg_pte' }), at(500, { error: 'server_error' }));
  try { assert.ok(!down.has('formation-editor-no-version')); assert.ok(down.has('formation-editor-read-unreadable')); } finally { await down.close(); }
  const bare = await mounted(h(FormationFormEditor, { version: 4, formKey: 'sg_pte' }), { handle: handler({ '/catalogue/sources': { answer: () => response({ sources: [] }) } }) });
  try { await bare.click('formation-editor-fact-edit-min_directors'); assert.match(bare.textOf('formation-editor-fact-source'), /No source is recorded/); } finally { await bare.close(); }
});

test('HQI-05: with no partner firm at all, Add a partner says so; with every firm registered, it says that', async () => {
  for (const [partners, said] of [[[], /No partner firm is recorded/], [[{ uid: 'firm-pa', name: 'Sample Partner A' }], /Every firm is already registered/]]) {
    const v = await mounted(h(FormationPartners), { handle: handler({ '/admin/partners/directory': { answer: () => response({ partners }) } }) });
    try { await v.click('formation-partners-add'); assert.match(v.textOf('formation-partner-add-pick'), said); } finally { await v.close(); }
  }
});
