// D5585 part 28 (#5585, #8608): Releases to review, boards WG-27 and WG-27B of the "WorkGraph Release Administration
// and Review" canvas (D5580-p7): the reviewer's list, one release read-only with "Your part", and Decide.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/release_review_wg27_5585.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  reviewPath, scopesForUid, waitingCount, needsOf, authoritiesFor, decisionChoices, myDecisionOn, parseCitations, decideProblem,
} from '../src/pages/account/releases/reviewModel.js';
import { ReviewGate, PendingContent, ReleaseReviewContent, DecideForm } from '../src/pages/account/releases/ReviewPage.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));
const noop = () => {};

// Sample values only.
const MINE = { ok: true, truncated: false, companies: [
  { tenantId: 7, companyId: 70, companyUid: 'co-70', companyName: 'Sample Co', authorities: ['founder', 'marketing_lead'], revoked: false, pending: 2, renderPending: 1 },
  { tenantId: 8, companyId: 80, companyUid: 'co-80', companyName: 'Other Co', authorities: [], revoked: false, pending: 0, renderPending: 0 },
  { tenantId: 9, companyId: 90, companyUid: 'co-90', companyName: 'Gone Co', authorities: ['founder'], revoked: true, pending: 3, renderPending: 0 },
] };
const SCOPE = MINE.companies[0];
const PENDING = {
  ok: true, scope: SCOPE, authorities: ['founder', 'marketing_lead'],
  pending: [{ manifestUid: 'wgm_a', lineAssetUid: 'wgl_a', digest: 'c'.repeat(64), audience: 'investors', authorUserId: 11, profiles: ['investor_pitch'], authorities: { investor_pitch: ['founder'] } }],
  renderPending: [{ manifestUid: 'wgm_b', lineAssetUid: 'wgl_b', digest: 'd'.repeat(64), audience: 'public', authorUserId: 11, pieces: [{ asset: 'wga_v', revision: 'wgr_v', kind: 'video', role: 'hero_video', profiles: ['marketing'] }], profiles: ['marketing'], authorities: { marketing: ['marketing_lead'] } }],
  people: { 11: { name: 'Person Eleven' } }, cost: { d1Statements: 6, d1Batches: 0 },
};
const RELEASE = {
  manifestUid: 'wgm_a', lineAssetUid: 'wgl_a', audience: 'investors', digest: 'c'.repeat(64), partial: false, baseManifestUid: null, published: false,
  status: 'current', components: [{ asset: 'wga_d', revision: 'wgr_d', digest: '1'.repeat(64), kind: 'document', role: 'deck', access: 'confidential', profiles: ['investor_pitch'],
    source: { store: 'd1_record', locator: 'pitch_decks', id: '1042', revision: '5' }, headRevisionUid: 'wgr_d', status: 'current', reasons: [], missingAttestations: [], render: null, attestations: [] }],
  missingApprovals: ['investor_pitch'], approvals: [], authorUserId: 11, notCounted: [], changesRequestedBy: [], repinOf: null, takedowns: [], renderGaps: [],
};
const MINE_PART = { authorities: ['founder', 'marketing_lead'], decidable: ['investor_pitch'], author: false, decisions: [] };
const READ = { ok: true, scope: SCOPE, release: RELEASE, mine: MINE_PART, people: { 11: { name: 'Person Eleven' } }, cost: { d1Statements: 9, d1Batches: 0 } };
const FORM = { profile: 'investor_pitch', authority: 'founder', decision: '', approvalRef: '', citations: '', rightsRef: '', disclosureRef: '' };

test('the page: its routes for members, the client calls the mounted reviewer routes, and the admin body is reused', () => {
  const routes = src('routes/releaseReview.jsx');
  assert.match(routes, /path="\/account\/portfolio\/:uid\/releases" element=\{page\}/);
  assert.match(routes, /path="\/account\/portfolio\/:uid\/releases\/:release" element=\{page\}/);
  assert.match(routes, /const MEMBERS = \['admin', 'founder', 'partner', 'investor', 'advisor'\]/);
  const api = src('lib/api/releaseReview.js');
  for (const s of ['`${BASE}/mine`', '`${BASE}/pending?${q(scope)}`', '`${BASE}/manifests/${enc(manifestUid)}?${q(scope)}`', '`${BASE}/manifests/${enc(manifestUid)}/decisions`']) assert.ok(api.includes(s), s);
  assert.match(api, /const BASE = '\/work-graph\/releases'/);
  assert.match(api, /digest, audience, profile, authority, decision/, 'a decision names the digest and audience reviewed');
  assert.match(src('pages/account/releases/ReviewPage.jsx'), /import \{ ReleaseBody \} from '\.\.\/\.\.\/hq\/releases\/ReleaseView'/);
  assert.equal(reviewPath('co 70'), '/account/portfolio/co%2070/releases');
});

test('the scope for a company uid, and what waits across companies (a revoked account counts nothing)', () => {
  assert.deepEqual(scopesForUid(MINE, 'co-70').map((c) => [c.tenantId, c.companyId]), [[7, 70]]);
  assert.equal(scopesForUid(MINE, 'co-missing'), null);
  assert.equal(scopesForUid(null, 'co-70'), null);
  assert.equal(waitingCount(MINE.companies), 3);
  assert.equal(waitingCount(null), 0);
});

test('profile rules: who approves, what an approval needs, which decisions are open, and the check before sending', () => {
  assert.deepEqual(needsOf('investor_pitch'), { citations: true, rights: false, disclosure: true });
  assert.deepEqual(needsOf('marketing'), { citations: false, rights: true, disclosure: true });
  assert.deepEqual(needsOf('code'), { citations: false, rights: false, disclosure: false });
  assert.deepEqual(authoritiesFor('investor_pitch', ['founder', 'marketing_lead']), ['founder']);
  assert.deepEqual(authoritiesFor('contract', ['founder']), []);
  // An author cannot approve; only your own live decision can be withdrawn.
  const open = (mine, p) => decisionChoices(mine, p).filter((c) => c.open).map((c) => c.key);
  assert.deepEqual(open(MINE_PART, 'investor_pitch'), ['approve', 'reject', 'request_changes']);
  assert.deepEqual(open({ ...MINE_PART, author: true }, 'investor_pitch'), ['reject', 'request_changes']);
  const decided = { ...MINE_PART, decisions: [{ profile: 'investor_pitch', decision: 'approve', authority: 'founder', decidedAt: '2026-11-29T11:00:00Z', counts: true, reason: null }] };
  assert.deepEqual(open(decided, 'investor_pitch'), ['approve', 'reject', 'request_changes', 'withdraw']);
  assert.equal(myDecisionOn(decided, 'investor_pitch').authority, 'founder');
  assert.deepEqual(parseCitations(' wgr_a, wgr_b\nwgr_a  wgr_c '), ['wgr_a', 'wgr_b', 'wgr_c']);
  const p = (f, m = MINE_PART) => decideProblem({ ...FORM, ...f }, m);
  assert.match(p({ decision: 'approve' }), /cites the evidence/);
  assert.match(p({ decision: 'approve', citations: ['wgr_e'] }), /disclosure reference/);
  assert.equal(p({ decision: 'approve', citations: ['wgr_e'], disclosureRef: 'disc-1' }), null);
  assert.equal(p({ decision: 'reject' }), null, 'only an approval needs the references');
  assert.match(p({ decision: 'approve', citations: ['wgr_e'], disclosureRef: 'd' }, { ...MINE_PART, author: true }), /an author cannot approve their own/);
  assert.match(p({ decision: 'withdraw' }), /you have none on this profile/);
  assert.match(p({ authority: 'partner', decision: 'reject' }), /authority you hold/);
  assert.match(p({ decision: '' }), /Choose a decision/);
  assert.match(p({ decision: 'reject', citations: Array.from({ length: 33 }, (_, i) => `wgr_${i}`) }), /At most 32/);
  assert.equal(p({ decision: 'reject', approvalRef: 'board minute 3' }), null, 'a reference may hold spaces, as the store allows');
  assert.match(p({ decision: 'reject', approvalRef: 'x'.repeat(201) }), /at most 200/);
});

test('the gate: off, refused, unreadable, loading, no such company, revoked, no authority, then the page', () => {
  const gate = (state, scope) => text(wrap(React.createElement(ReviewGate, { state, scope, onRetry: noop }, React.createElement('p', null, 'CHILD'))));
  assert.match(gate({ kind: 'off' }, null), /Release review is off on this deployment\./);
  assert.match(gate({ kind: 'refused', message: 'Sign in.' }, null), /Refused Sign in\./);
  assert.match(gate({ kind: 'unreadable' }, null), /This is not a claim that nothing waits for you\./);
  assert.match(gate({ kind: 'read', read: MINE }, null), /No release of this company is yours to review\./);
  assert.match(gate({ kind: 'read', read: MINE }, MINE.companies[2]), /Your account has been revoked/);
  assert.match(gate({ kind: 'read', read: MINE }, MINE.companies[1]), /You hold no release authority in this company\./);
  assert.match(gate({ kind: 'read', read: MINE }, SCOPE), /CHILD/);
});

test('WG-27: the releases waiting, with profile and authority, linked to their review; the render asks listed', () => {
  const html = wrap(React.createElement(PendingContent, { uid: 'co-70', state: { kind: 'read', read: PENDING }, company: 'Sample Co' }));
  const t = text(html);
  assert.match(t, /Waiting for your decision · 1 release in Sample Co · newest first/);
  assert.match(t, /wgm_a cccccccc… .* line wgl_a ◈ Investors Investor pitch as Founder cut by Person Eleven Review/);
  assert.match(html, /href="\/account\/portfolio\/co-70\/releases\/wgm_a"/);
  assert.match(t, /Renders waiting for your approval · 1 release wgm_b ◎ Public hero_video video wgr_v Marketing · cut by Person Eleven/);
  const none = text(wrap(React.createElement(PendingContent, { uid: 'co-70', state: { kind: 'read', read: { ...PENDING, pending: [], renderPending: [] } }, company: 'Sample Co' })));
  assert.match(none, /Nothing waits for your decision\./);
  assert.match(none, /No render approval is asked of you\./);
  assert.match(text(wrap(React.createElement(PendingContent, { uid: 'co-70', state: { kind: 'refused', message: 'You do not hold a release authority in this company that can decide this.' } }))), /Refused You do not hold/);
  assert.match(text(wrap(React.createElement(PendingContent, { uid: 'co-70', state: { kind: 'unreadable' } }))), /This is not a claim that none waits\./);
});

test('WG-27B: your part, then the release as its admin page draws it; a missing release says so', () => {
  const t = text(wrap(React.createElement(ReleaseReviewContent, { state: { kind: 'read', read: READ }, uid: 'co-70' })));
  assert.match(t, /Your part Profiles you can decide Investor pitch as Founder Did you cut it\? No · cut by Person Eleven\. An author cannot approve their own\. Your live decisions None on this release\./);
  assert.match(t, /What this release still lacks/);
  assert.match(t, /Investor pitch has no approval that counts\./);
  const decided = { ...READ, mine: { ...MINE_PART, author: true, decisions: [{ profile: 'investor_pitch', decision: 'request_changes', authority: 'founder', decidedAt: '2026-11-29T11:00:00Z', counts: false, reason: 'changes_requested' }] } };
  const t2 = text(wrap(React.createElement(ReleaseReviewContent, { state: { kind: 'read', read: decided }, uid: 'co-70' })));
  assert.match(t2, /Did you cut it\? Yes\. An author cannot approve their own release; you can still reject or request changes\./);
  assert.match(t2, /Investor pitch · Request changes as Founder · 29 Nov 11:00 UTC · does not count: Changes requested/);
  assert.match(text(wrap(React.createElement(ReleaseReviewContent, { state: { kind: 'unreadable' }, error: { code: 'not_found', message: 'No such release.' }, uid: 'co-70' }))), /No such release in this company\./);
});

test('the Decide form: the digest and audience decided on, the fields an approval needs, and why a choice is closed', () => {
  const approve = text(wrap(React.createElement(DecideForm, { read: READ, form: { ...FORM, decision: 'approve' }, set: noop })));
  assert.match(approve, /You are deciding on cccccccc… .* release wgm_a · audience ◈ Investors/);
  assert.match(approve, /Citations · Investor pitch needs them/);
  assert.match(approve, /Disclosure reference · needed/);
  assert.doesNotMatch(approve, /Rights reference/);
  assert.match(approve, /cites the evidence it relied on/);
  const reject = text(wrap(React.createElement(DecideForm, { read: READ, form: { ...FORM, decision: 'reject' }, set: noop })));
  assert.doesNotMatch(reject, /Citations ·|Disclosure reference/);
  assert.match(reject, /Withdraw takes back your own live decision; you have none on this profile\./);
  const author = wrap(React.createElement(DecideForm, { read: { ...READ, mine: { ...MINE_PART, author: true } }, form: FORM, set: noop }));
  assert.match(author, /<input type="radio" disabled="" name="decide-decision" value="approve"\/>/);
  assert.match(text(author), /You cut this release: an author cannot approve their own\./);
});

test('every light surface carries its dark pair, and no sample name from the canvas is in the build', () => {
  for (const f of ['pages/account/releases/ReviewPage.jsx', 'pages/account/releases/reviewModel.js']) {
    const page = src(f);
    for (const sample of ['Atlas Orchard', 'Iris Chen', 'Sara Holm', 'wgm_01J', 'board-minute', 'evidence-2611']) assert.ok(!page.includes(sample), `${f}: ${sample}`);
    for (const m of page.matchAll(/className=(?:"|`|\{`)([^"`]*bg-(?:white|red-50|amber-50|emerald-50|gray-50|axal-ground)[^"`]*)/g)) assert.match(m[1], /dark:bg-/, `${f}: ${m[1]}`);
  }
});
