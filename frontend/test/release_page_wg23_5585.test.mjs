// D5585 part 24 (#5585, #8608): HQ › Platform › Releases › one release, board WG-23 of the "WorkGraph Release
// Administration and Review" canvas (D5580-p7), with Publish (WG-23B) and Take down (WG-23C).
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/release_page_wg23_5585.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  blockersOf, canPublish, refProblem, targetsProblem, webhookChoices, evidenceProblem, takedownInput, isStale, refusalOf,
  MAX_TARGETS, profileLabel, authorityLabel, requirementLabel, reasonLabel, usd,
} from '../src/pages/hq/releases/releasesModel.js';
import { ReleaseContent, publishGate } from '../src/pages/hq/releases/ReleaseView.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// Sample values only.
const SCOPE = { tenantId: 7, companyId: 70, companyName: 'Sample Co', companyArchived: false, lines: 1 };
const D = (c) => c.repeat(64);
const piece = (over = {}) => ({
  asset: 'wga_site', revision: 'wgr_site', digest: D('1'), kind: 'code', role: 'site_code', access: 'public', profiles: ['code'],
  source: { store: 'git', locator: 'sample/site', id: 'src/index.ts', revision: D('9').slice(0, 40) },
  headRevisionUid: 'wgr_site', status: 'current', reasons: [], missingAttestations: [], render: null,
  attestations: [
    { id: 1, requirement: 'pr_validated', evidenceRef: 'ev:pr', authority: null, actorKind: 'agent', userId: 11, agentRunId: 'run_ci', at: '2026-11-29T09:58:00Z' },
  ],
  ...over,
});
const RELEASE = (over = {}) => ({
  manifestUid: 'wgm_b', lineAssetUid: 'wgl_a', audience: 'public', digest: D('a'), partial: false, baseManifestUid: 'wgm_a',
  published: false, status: 'current', components: [piece()], missingApprovals: [], approvals: [], authorUserId: 11, notCounted: [],
  changesRequestedBy: [], repinOf: null, takedowns: [], renderGaps: [], ...over,
});
const READ = (release = RELEASE(), over = {}) => ({
  ok: true, scope: SCOPE, release, people: { 11: { name: 'Person Eleven' }, 12: { name: 'Person Twelve' } },
  targets: ['github_pr', 'stream', 'website_cdn', 'external_distribution'],
  takedown: { authorities: ['counsel', 'security_officer', 'maintainer'], yours: [], revoked: false },
  cost: { d1Statements: 14, d1Batches: 0 }, ...over,
});
const content = (state, error = null, lineUid = 'wgl_a') => text(wrap(React.createElement(ReleaseContent, { scope: SCOPE, state, error, onRetry: () => {}, lineUid })));

/** A release lacking one of everything the publication checks, listed out of order on purpose. */
const BLOCKED = RELEASE({
  missingApprovals: ['marketing'],
  changesRequestedBy: [12],
  renderGaps: [{ asset: 'wga_video', revision: 'wgr_video', role: 'hero_video', gap: 'over_budget', admissionCode: null, chargedMicrousd: 412_800_000, reserveMicrousd: 400_000_000, modality: 'video_render', ticketUid: 't1' }],
  takedowns: [{ id: 5, scope: 'component', revisionUid: 'wgr_old', reasonCode: 'rights_withdrawn', createdAt: '2026-11-28T10:00:00Z' }],
  notCounted: [{ profile: 'marketing', reviewerUserId: 12, authority: 'founder', decision: 'approve', decidedAt: '2026-11-29T11:02:00Z', reason: 'authority_not_for_profile' }],
  components: [
    piece(),
    piece({ asset: 'wga_kit', revision: 'wgr_kit', role: 'press_kit', kind: 'document', profiles: ['marketing'], status: 'reapproval_required', reasons: ['superseded'], headRevisionUid: 'wgr_kit2', attestations: [] }),
    piece({ asset: 'wga_copy', revision: 'wgr_copy', role: 'website', kind: 'document', profiles: ['marketing'], missingAttestations: ['claims_review'], attestations: [] }),
  ],
});

test('the release page: its route under its line, the line page links to it, and the client calls the mounted routes', () => {
  const routes = src('routes/hqReleases.jsx');
  assert.match(routes, /path="\/admin\/platform\/releases\/lines\/:line\/releases\/:release" element=\{guard\(\['admin'\], hqOnly\(<ReleasesPage \/>\)\)\}/);
  // A literal template head, so the route-reachability walk finds the door.
  assert.match(src('pages/hq/releases/ReleasesPage.jsx'), /to=\{`\/admin\/platform\/releases\/lines\/\$\{encodeURIComponent\(read\.lineAssetUid\)\}\/releases\/\$\{encodeURIComponent\(m\.manifestUid\)\}/);
  const api = src('lib/api/releaseAdmin.js');
  for (const path of ['/manifests/${enc(manifestUid)}?', '/manifests/${enc(manifestUid)}/publish`', '/manifests/${enc(manifestUid)}/takedown`', '/webhooks?']) assert.ok(api.includes(path), path);
  assert.match(api, /digest, expected_manifest_uid: expectedManifestUid, effects, idempotency_key: idempotencyKey/, 'a publish names the digest and the pointer it expects');
  assert.match(api, /component: component \? \{ revision_uid: component\.revisionUid, digest: component\.digest \} : null/);
  assert.match(api, /reason_code: reasonCode, evidence_ref: evidenceRef, authority, idempotency_key: idempotencyKey/);
});

test('what a release lacks: one item per thing to clear, in the order the publication checks them', () => {
  assert.deepEqual(blockersOf(BLOCKED).map((b) => b.kind), [
    'taken_down', 'reapproval_required', 'attestation_missing', 'render_unadmitted', 'changes_requested', 'approval_required',
  ]);
  assert.deepEqual(blockersOf(BLOCKED).find((b) => b.kind === 'attestation_missing').requirements, ['claims_review']);
  assert.deepEqual(blockersOf(RELEASE()), []);
  assert.deepEqual(blockersOf(null), []);
  assert.equal(canPublish(RELEASE()), true);
  assert.equal(canPublish(RELEASE({ published: true })), false, 'already what the pointer names');
  assert.equal(canPublish(BLOCKED), false);
  for (const one of [{ missingApprovals: ['code'] }, { changesRequestedBy: [12] }, { takedowns: BLOCKED.takedowns }, { renderGaps: BLOCKED.renderGaps },
    { components: [piece({ status: 'rebuild_required', reasons: ['input_changed'] })] }, { components: [piece({ missingAttestations: ['ci_passed'] })] }]) {
    assert.equal(canPublish(RELEASE(one)), false, JSON.stringify(one));
  }
});

test('Publish opens only with nothing lacking and the line\'s pointer read, and says why not', () => {
  const line = { headSeq: 2, published: { manifestUid: 'wgm_a' } };
  assert.deepEqual(publishGate(RELEASE(), line, null), { open: true, why: '' });
  assert.equal(publishGate(RELEASE({ published: true }), line, null).why, 'This release is what the line’s pointer names now.');
  assert.equal(publishGate(BLOCKED, line, null).why, 'Publish opens when nothing below is lacking.');
  assert.deepEqual(publishGate(RELEASE(), null, { status: 500 }), { open: false, why: 'Publish needs the line’s pointer, and the line could not be read.' });
  assert.equal(publishGate(RELEASE(), null, null).open, false, 'still reading the line');
  assert.equal(publishGate(null, line, null).open, false);
});

test('targets: the service\'s reference rule, at most eight, none twice, and only webhooks carrying the audience', () => {
  assert.equal(refProblem('site:main'), null);
  assert.equal(refProblem('sample/site#212'), null);
  assert.equal(refProblem('webhook:t7.c70.press'), null);
  assert.match(refProblem(''), /Name the target/);
  assert.match(refProblem('-leading'), /starts with a letter or digit/);
  assert.match(refProblem('has space'), /starts with a letter or digit/);
  assert.match(refProblem('a'.repeat(121)), /at most 120/);
  assert.equal(targetsProblem([]), null, 'no target: the pointer moves and nothing is queued');
  assert.equal(targetsProblem([{ target: 'stream', ref: 'v1' }, { target: 'website_cdn', ref: 'v1' }]), null, 'the same ref under two targets');
  assert.match(targetsProblem([{ target: 'stream', ref: 'v1' }, { target: 'stream', ref: ' v1 ' }]), /named twice/);
  assert.match(targetsProblem(Array.from({ length: MAX_TARGETS + 1 }, (_, i) => ({ target: 'stream', ref: `v${i}` }))), /At most 8/);
  assert.match(targetsProblem([{ target: 'stream', ref: '' }]), /Name the target/);
  const hooks = [
    { name: 'wire', ref: 'webhook:t7.c70.wire', active: true, audiences: ['public', 'investors'] },
    { name: 'off', ref: 'webhook:t7.c70.off', active: false, audiences: ['public'] },
    { name: 'lp', ref: 'webhook:t7.c70.lp', active: true, audiences: ['investors'] },
  ];
  assert.deepEqual(webhookChoices(hooks, 'public').map((w) => w.name), ['wire']);
  assert.deepEqual(webhookChoices(hooks, 'investors').map((w) => w.name), ['wire', 'lp']);
  assert.deepEqual(webhookChoices(null, 'public'), []);
});

test('takedown: the digest seen, one piece at its digest or the whole release, never widened by an unknown piece', () => {
  const r = BLOCKED;
  assert.deepEqual(takedownInput(r, { what: 'release', reason: 'legal_order', evidence: ' order-1 ', authority: 'counsel' }), {
    digest: D('a'), component: null, reasonCode: 'legal_order', evidenceRef: 'order-1', authority: 'counsel',
  });
  assert.deepEqual(takedownInput(r, { what: 'wgr_kit', reason: 'security', evidence: 'ticket-9', authority: 'security_officer' }).component, { revisionUid: 'wgr_kit', digest: D('1') });
  assert.equal(takedownInput(r, { what: 'wgr_not_pinned', reason: 'security', evidence: 'x', authority: 'counsel' }), null);
  assert.equal(evidenceProblem('rights-2611'), null);
  assert.match(evidenceProblem('  '), /Name where the reason is recorded/);
  assert.match(evidenceProblem('x'.repeat(201)), /at most 200/);
  assert.equal(isStale(refusalOf({ code: 'stale_approval' })), true, 'a digest that is not this release\'s any more offers Reload');
  assert.deepEqual([reasonLabel('consent_withdrawn'), authorityLabel('security_officer'), profileLabel('investor_pitch'), requirementLabel('claims_review'), usd(412_800_000), usd(null)],
    ['Consent withdrawn', 'Security officer', 'Investor pitch', 'Claims review', '$412.80', '']);
});

test('WG-23 renders each state: off, refused, unreadable, missing, another line, loading', () => {
  assert.match(content({ kind: 'off' }), /Release administration is off on this deployment/);
  assert.match(content({ kind: 'refused', message: 'Super Admins only.' }), /Refused Super Admins only\./);
  assert.match(content({ kind: 'unreadable' }, { status: 500 }), /This is not a claim that it lacks nothing\./);
  assert.match(content({ kind: 'unreadable' }, { status: 404, code: 'not_found', message: 'No such release.' }), /No such release\./);
  assert.match(content({ kind: 'unreadable' }, { status: 409, code: 'wrong_tenant', message: 'Another company.' }), /This release is not one of Sample Co's\./);
  assert.match(content({ kind: 'read', read: READ() }, null, 'wgl_other'), /This release is on another line\. It belongs to line wgl_a\./);
  assert.match(wrap(React.createElement(ReleaseContent, { scope: SCOPE, state: { kind: 'loading' }, onRetry: () => {} })), /aria-busy="true"/);
  assert.match(content({ kind: 'read', read: READ() }, null, null), /Nothing is lacking\. Publish is open/);
});

test('WG-23 lists what is lacking, numbered, with names, then the pieces, the decisions and the takedowns', () => {
  const t = content({ kind: 'read', read: READ(BLOCKED) });
  assert.match(t, /What this release still lacks 6 items block publishing/);
  const order = [
    'A takedown covers the piece wgr_old : Rights withdrawn',
    'press_kit needs re-approval (Superseded). Its head now is wgr_kit2',
    'website lacks evidence: Claims review.',
    'hero_video has a render gap: Over budget charged $412.80 against a reserve of $400.00.',
    'Person Twelve asks for changes.',
    'Marketing has no approval that counts. 1 decision is not counted, see below.',
  ];
  let at = -1;
  for (const s of order) { const i = t.indexOf(s); assert.ok(i > at, `${s} (in order)`); at = i; }
  // Pieces: evidence with who did it, an agent run for its person; what is owed; the source.
  assert.match(t, /PR validated · agent run run_ci for Person Eleven · no authority needed · ev:pr/);
  assert.match(t, /Claims review missing/);
  assert.match(t, /git · sample\/site · src\/index\.ts/);
  assert.match(t, /Re-approval required/);
  // Decisions: the one that does not count, with its one reason; the takedown.
  assert.match(t, /Marketing · Person Twelve · Founder · approve · 29 Nov 11:02 UTC · Authority not for this profile/);
  assert.match(t, /takedown 5 · one piece wgr_old · Rights withdrawn/);
  assert.match(t, /Read cost: 14 D1 statements/);
  // A published release with nothing lacking says so, and never offers to publish again.
  assert.match(content({ kind: 'read', read: READ(RELEASE({ published: true })) }), /Nothing is lacking\. This release is what the line’s pointer names now\./);
});

test('every light surface carries its dark pair, and no sample name from the canvas is in the build', () => {
  for (const f of ['ReleaseView.jsx', 'releaseParts.jsx', 'releasesModel.js']) {
    const page = src(`pages/hq/releases/${f}`);
    for (const sample of ['Atlas Orchard', 'Iris Chen', 'Noah Brandt', 'Sara Holm', 'Maya Ruiz', 'Tom Becker', 'wgm_01J', 'wgr_01J', '4d7c19ab']) assert.ok(!page.includes(sample), `${f}: ${sample}`);
    for (const m of page.matchAll(/(?:className=|= )(?:"|`|\{`|')([^"`']*bg-(?:white|amber-50|red-50|emerald-50|gray-50)[^"`']*)/g)) assert.match(m[1], /dark:bg-/, `${f}: ${m[1]}`);
  }
});
