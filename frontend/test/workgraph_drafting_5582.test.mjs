// D5582 part 6 (#5582): HQ › Platform › WorkGraph › Drafting, boards WG-10 to WG-14 and WG-16 to WG-19 of the
// "WorkGraph Frozen Export and Confirm" canvas (D5580-p6), at the owner's route A, over the existing drafting routes.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/workgraph_drafting_5582.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  BASE_PATH, KINDS, kindOf, kindFromSearch, sourceWords, assetName, headWords, listCounts, readState, unitText, unitLabel,
  outcomeCounts, conflictsOf, parseDraft, confirmProblem, refusalOf, refusalWords, isStale, leaseAfter, fencesOf, clock,
  releasePageFor, newKey,
} from '../src/pages/hq/workgraph/drafting/draftingModel.js';
import { ListContent } from '../src/pages/hq/workgraph/drafting/DraftingPage.jsx';
import {
  ConflictReview, CandidateResult, FreezeResult, AdoptResult, ChangedPanel, UnitList, PinnedCard,
} from '../src/pages/hq/workgraph/drafting/DraftingAsset.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const worker = (p) => readFileSync(new URL(`../../cloudflare-worker/src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));
const render = (C, props) => wrap(React.createElement(C, props));

// Sample values only.
const D = (c) => c.repeat(64);
const ASSETS = [
  { asset_uid: 'wga_a', kind: 'pitch_deck', tenant_id: 7, project_id: 70, access_class: 'confidential', head_revision_uid: 'wgr_a4', head_seq: 4, digest: D('a'), source_locator: 'pitch_decks', source_id: '12' },
  { asset_uid: 'wga_b', kind: 'legal_template', tenant_id: 7, project_id: null, access_class: 'restricted', head_revision_uid: 'wgr_b3', head_seq: 3, digest: D('b'), source_locator: 'legal_template_versions', source_id: '88:3' },
  { asset_uid: 'wga_c', kind: 'offer', tenant_id: 7, project_id: null, access_class: 'internal', head_revision_uid: null, head_seq: 0, digest: null, source_locator: null, source_id: null },
];
const unit = (id, txt, sensitive = [], kind = 'clause') => ({ id, kind, value: JSON.stringify(txt), text: txt, textMergeable: true, sensitive });
const PLAN = {
  kind: 'legal_template', units: [],
  outcomes: { 1: 'unchanged', 2: 'unchanged', 3: 'text_merged', 4: 'ours', 5: 'theirs', 6: 'conflict', 9: 'conflict' },
  conflicts: [
    { unitId: '6', reason: 'text_overlap', base: unit('6', 'Two years.'), ours: unit('6', 'Three years.'), theirs: unit('6', 'Two years and trade secrets.') },
    { unitId: '9', reason: 'both_changed', base: unit('9', 'Cap.', ['liability']), ours: unit('9', 'Higher cap.', ['liability', 'money']), theirs: null },
  ],
  review: [{ unitId: '9', categories: ['liability', 'money'] }], requiresHumanConfirmation: true,
};

test('drafting operation keys use Web Crypto even when randomUUID is unavailable', (t) => {
  t.mock.getter(globalThis, 'crypto', () => ({
    getRandomValues: (bytes) => bytes.fill(0xab),
  }));
  assert.equal(newKey('adopt'), 'adopt:' + 'ab'.repeat(16));
});

test('the owner\'s route A: /admin/workgraph/drafting and its asset pages, HQ only, linked from the WorkGraph header', () => {
  assert.equal(BASE_PATH, '/admin/workgraph/drafting');
  const routes = src('routes/adminWorkgraphDrafting.jsx');
  assert.match(routes, /path="\/admin\/workgraph\/drafting" element=\{guard\(\['admin'\], hqOnly\(<DraftingPage \/>\)\)\}/);
  assert.match(routes, /path="\/admin\/workgraph\/drafting\/:asset" element=\{guard\(\['admin'\], hqOnly\(<DraftingPage \/>\)\)\}/);
  assert.match(src('pages/hq/workgraph/WorkGraphPage.jsx'), /<Link to="\/admin\/workgraph\/drafting"[^>]*data-testid="wg-drafting-link">Drafting ›<\/Link>/);
  assert.match(src('lib/railPages.js'), /alias\('\/admin\/workgraph\/drafting', key\(SA, 'Platform', 'WorkGraph'\)/);
  // App.jsx is frozen (D5615): the route module is collected by its glob, never imported by name.
  assert.doesNotMatch(src('App.jsx'), /adminWorkgraphDrafting|DraftingPage/);
});

test('the client calls only the two mounted drafting routers, with the head and digest the person saw', () => {
  const api = src('lib/api/adminWorkgraphDrafting.js');
  assert.match(api, /const ASSETS = '\/admin\/workgraph\/drafting-assets'/);
  assert.match(api, /const DRAFT = '\/admin\/workgraph\/drafting'/);
  for (const path of ['/adopt`', '/freeze`', '/candidates`', '/confirm-publication`', '/clauses/${enc(clauseId)}/lease`']) assert.ok(api.includes(path), path);
  assert.match(worker('routes/admin_workgraph_drafting_assets.ts'), /path: '\/api\/admin\/workgraph\/drafting-assets'/);
  assert.match(worker('routes/admin_workgraph_drafting.ts'), /path: '\/api\/admin\/workgraph\/drafting'/);
  assert.match(api, /post\(\{ headRevisionUid, idempotencyKey \}\)/, 'adopt names the head it saw');
  assert.match(api, /post\(\{ headRevisionUid, approvedDigest, lineAssetUid, role/, 'freeze names the head and the approved digest');
  assert.match(api, /post\(\{ headRevisionUid, approvedDigest, publishedId, fences/, 'confirm names the head, digest and saved version');
  // No variant pick, no render download and no embed writer: none is served.
  assert.doesNotMatch(api, /choose|variant|download|render|workgraph_media/i);
});

test('kinds: three drafted kinds with the one profile each may freeze under; signed records have none', () => {
  assert.deepEqual(KINDS.map((k) => [k.key, k.profile, k.role]), [['pitch_deck', 'investor_pitch', 'deck'], ['legal_template', 'contract', 'template'], ['offer', 'contract', 'offer']]);
  assert.equal(kindOf('legal_signed'), null);
  assert.equal(kindOf('legal_template').counsel, true);
  assert.equal(kindFromSearch('?kind=template'), 'legal_template');
  assert.equal(kindFromSearch('?kind=legal_signed'), null);
  assert.equal(kindFromSearch(''), null);
});

test('names, sources and head counts come from the list\'s ids only; a headless asset says so', () => {
  assert.equal(sourceWords('pitch_decks', '12'), 'pitch deck #12');
  assert.equal(sourceWords('legal_template_versions', '88:3'), 'template #88 · version 3');
  assert.equal(sourceWords('quote_versions', '631'), 'quote version #631');
  assert.equal(sourceWords(null, null), null);
  assert.equal(assetName(ASSETS[0]), 'Deck #12');
  assert.equal(assetName(ASSETS[1]), 'Template #88 · version 3');
  assert.equal(assetName({ kind: 'offer', source_locator: 'quote_versions', source_id: '631' }), 'Offer · quote version #631');
  assert.equal(assetName(ASSETS[2]), 'Offer with no head');
  assert.equal(headWords(1), '1 approved revision since registration');
  assert.equal(headWords(4), '4 approved revisions since registration');
  assert.equal(headWords(0), 'no approved revision yet');
  assert.deepEqual(listCounts(ASSETS), { all: 3, withHead: 2, without: 1, byKind: { pitch_deck: 1, legal_template: 1, offer: 1 } });
});

test('read states: off, no company, missing, refused, changed and unreadable never read as an empty list', () => {
  assert.equal(readState(null, { status: 404, code: 'drafting_unavailable' }).kind, 'off');
  assert.equal(readState(null, { status: 404, code: 'drafting_asset_not_found' }).kind, 'no_company');
  assert.equal(readState(null, { status: 404, code: 'drafting_asset_not_found' }, { one: true }).kind, 'missing');
  assert.equal(readState(null, { status: 403, code: 'step_up_required' }).kind, 'refused');
  assert.equal(readState(null, { status: 409, code: 'stale_revision' }, { one: true }).kind, 'changed');
  assert.equal(readState(null, { status: 409, code: 'stale_revision' }).kind, 'unreadable');
  assert.equal(readState(null, { status: 500 }).kind, 'unreadable');
  assert.equal(readState(null, null).kind, 'loading');
  assert.equal(readState({ assets: [] }, null).kind, 'read');
});

test('WG-10: the list with its measured zero, the ◇ columns and every refusal state', () => {
  const read = text(render(ListContent, { state: { kind: 'read', read: { assets: ASSETS } }, kind: null, companyId: 70, onRetry: () => {}, onRegister: () => {} }));
  assert.match(read, /3 assets in company #70 · 2 with an approved head, 1 with none · newest first, up to 50/);
  assert.match(read, /Deck #12 wga_a/);
  assert.match(read, /4 approved revisions since registration/);
  assert.match(read, /Template #88 · version 3 wga_b/);
  assert.match(read, /Offer with no head/);
  assert.match(read, /no approved revision yet/);
  assert.match(read, /◇ #8833 name/);
  assert.match(read, /Current or Changed ◇ #8833 per-asset read/);
  assert.match(read, /Not recorded the list never reads the domain row/);
  const empty = text(render(ListContent, { state: { kind: 'read', read: { assets: [] } }, kind: 'pitch_deck', companyId: 70, onRetry: () => {}, onRegister: () => {} }));
  assert.match(empty, /No deck asset in company #70 yet\./);
  assert.match(empty, /0 is a measured zero, not a failed read/);
  const st = (kind, extra = {}) => text(render(ListContent, { state: { kind, ...extra }, kind: null, companyId: 70, onRetry: () => {}, onRegister: () => {} }));
  assert.match(st('off'), /Drafting unavailable on this deployment/);
  assert.match(st('refused'), /Not a Super Admin.*The owner grants Super Admin/);
  assert.match(st('no_company'), /No company selected/);
  assert.match(st('unreadable'), /not a claim that this company has no drafting assets/);
  assert.doesNotMatch(st('unreadable'), /measured zero/);
});

test('WG-11: units in order with sensitive chips; an image area says it has no text; reservations only for templates', () => {
  assert.equal(unitText({ id: 'c/__layout', kind: 'card_layout', text: '' }), 'No text (image or layout)');
  assert.equal(unitText({ id: 'price_cents', kind: 'term', text: '4800000' }), '4800000');
  assert.equal(unitLabel({ id: '9', kind: 'clause' }), '§9');
  assert.equal(unitLabel({ id: '__preamble', kind: 'clause' }), 'Preamble');
  assert.equal(unitLabel({ id: 'u1/__title', kind: 'card_area' }), 'Card u1 · title');
  assert.equal(unitLabel({ id: 'change_summary', kind: 'term' }), 'change summary');
  const units = [unit('1', 'Parties.', ['legal_entity']), unit('9', 'Cap.', ['liability', 'money'])];
  const tpl = text(render(UnitList, { kind: 'legal_template', units, headSeq: 3, leases: {}, leasesOff: false, onLease: () => {} }));
  assert.match(tpl, /2 clauses in head 3, in document order/);
  assert.match(tpl, /§9 Cap\. ⚖ Liability \$ Money/);
  assert.match(tpl, /Not reserved by you Reserve/);
  const off = text(render(UnitList, { kind: 'legal_template', units, headSeq: 3, leases: {}, leasesOff: true, onLease: () => {} }));
  assert.match(off, /Reservations off on this deployment/);
  assert.doesNotMatch(off, /Reserve\b/);
  const deck = text(render(UnitList, { kind: 'pitch_deck', units: [unit('u1/__title', 'Title', [], 'card_area')], headSeq: 4, leases: null }));
  assert.doesNotMatch(deck, /Reserve|reservation/i);
  const pin = text(render(PinnedCard, { row: ASSETS[0], head: { uid: 'wgr_a4', digest: D('a') }, changed: false }));
  assert.match(pin, /Current .*Head 4 · 4 approved revisions/);
  assert.match(pin, /Approved by · when Not recorded no read route for the approval event ◇ #8833 approver read/);
});

test('WG-12: the conflict review is drawn from the refused plan; a person decides sensitive units; no pick is submitted', () => {
  const cs = conflictsOf(PLAN);
  assert.deepEqual(cs.map((c) => [c.label, c.reason, c.personDecides]), [['§6', 'text_overlap', false], ['§9', 'both_changed', true]]);
  assert.deepEqual(cs[1].sensitive, ['liability', 'money']);
  const counts = Object.fromEntries(outcomeCounts(PLAN).map((g) => [g.key, g.n]));
  assert.deepEqual(counts, { unchanged: 2, ours: 1, theirs: 1, same: 0, merged: 1, added: 0, deleted: 0, conflict: 2 });
  const html = render(ConflictReview, { plan: PLAN, kind: 'legal_template', headSeq: 3, headRevisionUid: 'wgr_b3' });
  const t = text(html);
  assert.match(t, /2 of 7 clauses in conflict in this candidate\./);
  assert.match(t, /the server stored no candidate and no WorkGraph revision/);
  assert.match(t, /One is sensitive \(§9\): a person decides it\./);
  assert.match(t, /Base · head 3 Two years\. Ours Three years\. Theirs Two years and trade secrets\./);
  assert.match(t, /Absent/, 'a deleted side reads Absent, never blank');
  assert.equal((html.match(/data-testid="drafting-person-decides"/g) || []).length, 1);
  assert.match(html, /<button type="button" class="[^"]*" disabled="" aria-disabled="true" data-testid="drafting-submit-combined">Submit combined revision<\/button>/);
  assert.match(t, /◇ #8833 pick route/);
  assert.match(t, /Eadwyn · conflict explanations Not recorded/);
});

test('WG-16C and WG-13: a clean candidate waits where its kind waits; Adopt names what it invalidated', () => {
  const clean = { ok: true, digest: D('c'), stored: { revisionUid: 'wgr_new', source: { locator: 'legal_template_research_drafts', id: '5' } },
    plan: { ...PLAN, outcomes: { 1: 'unchanged', 3: 'text_merged' }, conflicts: [], review: [] } };
  const ct = text(render(CandidateResult, { result: clean, kind: 'legal_template' }));
  assert.match(ct, /Ready for a person’s confirmation/);
  assert.match(ct, /Revision written wgr_new/);
  assert.match(ct, /Waits as A research draft waiting for counsel/);
  const offer = text(render(CandidateResult, { result: { ...clean, stored: null }, kind: 'offer' }));
  assert.match(offer, /None · not stored/);
  assert.match(offer, /the partner saves the next quote version themselves/);
  const adopted = text(render(AdoptResult, { result: { adopted: true, headRevisionUid: 'wgr_5', previousRevisionUid: 'wgr_4', digest: D('d'), replayed: false,
    invalidatedApprovals: [{ assetUid: 'wga_a', revisionUid: 'wgr_4', approvalRef: 'domain:pitch_decks:12', approvalDigest: D('a') }] } }));
  assert.match(adopted, /Adopted .*New head wgr_5 Previous head wgr_4/);
  assert.match(adopted, /Approvals invalidated · 1 domain:pitch_decks:12/);
  assert.match(adopted, /Exports that pinned the previous head Not recorded .*◇ #8833 manifests by asset/);
  const same = text(render(AdoptResult, { result: { adopted: false, headRevisionUid: 'wgr_4', digest: D('a') } }));
  assert.match(same, /Already the head .*Nothing was written\./);
  const changed = text(render(ChangedPanel, { row: ASSETS[0], name: 'Deck #12' }));
  assert.match(changed, /changed outside WorkGraph\..*no longer reads as head 4/);
  assert.match(changed, /Version · digest Not recorded known after Adopt current/);
});

test('WG-14: the frozen export shows the returned manifest, the pinned revision and each pinned media version', () => {
  const res = { manifestUid: 'wgm_1', digest: D('e'), baseManifestUid: null, lineAssetUid: 'wgl_1', replayed: false,
    pinned: { assetUid: 'wga_a', revisionUid: 'wgr_a4', digest: D('a'), source: { locator: 'pitch_decks', id: '12' } },
    media: [{ assetUid: 'wga_m', revisionUid: 'wgr_m2', kind: 'image', digest: D('f'), byteLength: 2048, mediaProfile: 'image/png', objectClass: 'master', units: ['u1/b1'] }] };
  const html = render(FreezeResult, { result: res, tenantId: 7, companyId: 70 });
  const t = text(html);
  assert.match(t, /Manifest wgm_1 .*Base manifest ○ None · the line’s first/);
  assert.match(t, /Pins revision wgr_a4 .*Source row pitch deck #12/);
  assert.match(t, /Media versions pinned beside it · 1/);
  assert.match(t, /wga_m wgr_m2 image image\/png ffffffff… ⧉ Copy 2\.0 KB Card u1 · block b1/);
  assert.match(t, /Not rendered yet ◇ #8833 render/);
  assert.equal((html.match(/disabled="" aria-disabled="true"><span aria-hidden="true">⤓ <\/span>Download/g) || []).length, 3);
  assert.match(html, /href="\/admin\/platform\/releases\/lines\/wgl_1\/releases\/wgm_1\?tenant=7&amp;company=70"/);
  const none = text(render(FreezeResult, { result: { ...res, media: [] }, tenantId: 7, companyId: 70 }));
  assert.match(none, /Media versions pinned beside it · 0 ○ None The frozen revision embeds no WorkGraph media\./);
  assert.equal(releasePageFor({ lineAssetUid: 'a b', manifestUid: 'm', tenantId: null, companyId: 70 }), '/admin/platform/releases/lines/a%20b/releases/m');
});

test('drafts and Confirm are checked as the Worker checks them; Confirm never takes a digest from a refusal', () => {
  assert.deepEqual(parseDraft('legal_template', '# 1 Parties'), { ok: true, value: '# 1 Parties' });
  assert.equal(parseDraft('legal_template', '  ').ok, false);
  assert.deepEqual(parseDraft('pitch_deck', '[{"title":"A"}]'), { ok: true, value: [{ title: 'A' }] });
  assert.equal(parseDraft('pitch_deck', '{"title":"A"}').ok, false);
  assert.equal(parseDraft('pitch_deck', '[1]').ok, false);
  assert.equal(parseDraft('offer', '{"price_cents":1,"change_summary":"x","note":null}').ok, true);
  assert.equal(parseDraft('offer', '{"price_cents":1,"change_summary":"x"}').ok, false);
  assert.equal(parseDraft('legal_signed', 'x').ok, false);
  assert.equal(confirmProblem({ publishedId: '14', digest: D('a') }), null);
  assert.match(confirmProblem({ publishedId: '0', digest: D('a') }), /whole number/);
  assert.match(confirmProblem({ publishedId: '14', digest: 'a'.repeat(63) }), /64-character/);
  assert.match(confirmProblem({ publishedId: '14', digest: D('A') }), /64-character/);
  // The stale_approval refusal carries the saved version's digest in `ids`; the sheet never offers it for approval.
  const page = src('pages/hq/workgraph/drafting/DraftingAsset.jsx');
  assert.match(page, /onClick=\{\(\) => setDigest\(candidateDigest\)\}/);
  assert.equal((page.match(/setDigest\(/g) || []).length, 2, 'the digest field is set only by typing or by the candidate the person reviewed');
  assert.doesNotMatch(page, /setDigest\([^)]*ids/);
});

test('refusals: the server\'s code in the canvas\'s words; stale ones offer Read again; a lease keeps its holder', () => {
  const r = refusalOf({ status: 409, code: 'stale_revision', message: 'm', data: { currentHead: 'wgr_9', ids: [] } });
  assert.equal(r.currentHead, 'wgr_9');
  assert.equal(isStale(r), true);
  assert.equal(isStale(refusalOf({ status: 409, code: 'stale_approval' })), true);
  assert.equal(isStale(refusalOf({ status: 409, code: 'proposal_waiting' })), false);
  assert.equal(refusalOf({ status: 409, code: 'merge_conflict', data: { plan: PLAN } }).plan, PLAN);
  assert.deepEqual(refusalWords({ code: 'counsel_required' }), { title: 'Counsel required', body: 'Template actions need counsel. A Super Admin grants the counsel role.' });
  assert.equal(refusalWords({ code: 'something_new', message: 'Server sentence.' }).body, 'Server sentence.');
  const busy = refusalOf({ status: 409, data: { status: 'busy', heldBy: { actorKind: 'person', userId: 318 }, expiresAt: 1 } });
  assert.deepEqual(leaseAfter(busy.lease), { state: 'busy', userId: 318, expiresAt: 1 });
  assert.deepEqual(leaseAfter({ status: 'refused', code: 'flag_off' }), { state: 'off' });
  assert.deepEqual(leaseAfter({ status: 'granted', fence: 4, expiresAt: 10 }), { state: 'mine', fence: 4, expiresAt: 10 });
  assert.deepEqual(leaseAfter({ status: 'released', fence: 4 }), { state: 'released' });
  const leases = { 3: { state: 'mine', fence: 4, expiresAt: 100 }, 4: { state: 'renewed', fence: 5, expiresAt: 50 }, 6: { state: 'busy', userId: 1, expiresAt: 100 }, 7: { state: 'released' } };
  assert.deepEqual(fencesOf(leases, 60), { 3: 4 }, 'a lapsed or someone else\'s reservation is never sent as a fence');
  assert.equal(clock(Date.UTC(2026, 10, 27, 14, 32)), '14:32 UTC');
});

test('the gates stay the Worker\'s: no route is added and none is loosened', () => {
  for (const f of ['routes/admin_workgraph_drafting.ts', 'routes/admin_workgraph_drafting_assets.ts']) {
    const s = worker(f);
    assert.match(s, /c\.env\.ENVIRONMENT !== 'preview' \|\| branchOf\(c\.env\) \|\| c\.env\.WORK_GRAPH_DRAFTING !== 'preview'/);
    assert.match(s, /c\.req\.method === 'GET' \? await requireSuperAdmin\(c as any\) : await requireSuperAdminWriteBar\(c as any\)/);
  }
});
