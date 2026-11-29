/**
 * D5458 part 2 (#5458, ADP-04) — the owner's 2026-11-16 release policy as pure decisions
 * (`services/dealReleasePolicy.ts`), over synthetic actors and revisions only. No database, route, send or grant.
 *
 * What it proves, by the owner's three answers:
 *   1  a different admin than the author approves; self-approval is refused; only a Super Admin publishes; with no
 *      configured policy approval and publication are refused (drafting is not decided here and stays open);
 *   2  invite-without-NDA previews the synthetic teaser, the full package only after the NDA, and the preview reads
 *      the same D5454 projection as the live reader, so restricted filenames and internal notes never appear;
 *   3  publishing notifies nobody, and one logical notice has one durable intent key.
 * And the revision binding the issue asks for: a stale, superseded, revoked or moved approval cannot publish.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OWNER_RELEASE_POLICY, RELEASE_POLICY_VERSION, approvalDecision, publishDecision, previewProjection,
  PREVIEW_AUDIENCES, noticeIntentKey,
} from '../src/services/dealReleasePolicy.ts';
import { project } from '../src/services/dealPreparation.ts';

const author = { id: 11, role: 'admin' };
const reviewer = { id: 22, role: 'admin' };
const superAdmin = { id: 33, role: 'admin', is_super_admin: 1 };
const policy = OWNER_RELEASE_POLICY;
const review = (over: Record<string, unknown> = {}) => approvalDecision({
  policy, actor: reviewer, authorId: author.id, preparationState: 'in_review', expectedRevisionId: 2, submittedRevisionId: 2, ...over,
} as any);
const approval = { revision_id: 2, reviewer_id: reviewer.id, author_id: author.id, policy_version: RELEASE_POLICY_VERSION };
const publish = (over: Record<string, unknown> = {}) => publishDecision({
  policy, actor: superAdmin, approval, releaseRevisionId: 2, reviewerStillAdmin: true, issuerDrift: 'same', ...over,
} as any);
const refused = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);

test('the owner policy is frozen, version 1, and publishing never notifies', () => {
  assert.equal(Object.isFrozen(OWNER_RELEASE_POLICY), true);
  assert.deepEqual({ ...OWNER_RELEASE_POLICY }, { version: 1, reviewer: 'distinct_admin', publisher: 'super_admin', publishNotifies: false });
});

test('a different admin approves the submitted revision; the author cannot approve their own', () => {
  assert.equal(refused(review()), 'ok');
  assert.equal(refused(review({ actor: author })), 'self_approval');
  assert.equal(refused(review({ authorId: null })), 'self_approval', 'an unknown author is never assumed to be someone else');
});

test('no configured policy refuses approval and publication', () => {
  for (const p of [null, undefined, { ...policy, reviewer: 'anyone' }]) assert.equal(refused(review({ policy: p })), 'policy_missing');
  for (const p of [null, undefined, { ...policy, publisher: 'admin' }]) assert.equal(refused(publish({ policy: p })), 'policy_missing');
});

test('only an admin outside a support session reviews, and only the revision under review', () => {
  assert.equal(refused(review({ actor: { id: 44, role: 'investor' } })), 'not_admin');
  assert.equal(refused(review({ actor: null })), 'not_admin');
  assert.equal(refused(review({ actor: { ...reviewer, support_session: { id: 1 } } })), 'support_session');
  assert.equal(refused(review({ preparationState: 'draft' })), 'not_in_review');
  assert.equal(refused(review({ preparationState: 'approved' })), 'not_in_review');
  assert.equal(refused(review({ expectedRevisionId: 1 })), 'stale_revision', 'r2 was submitted; a decision on r1 is stale');
});

test('only a Super Admin publishes; an ordinary admin, the reviewer included, cannot', () => {
  assert.equal(refused(publish()), 'ok');
  assert.equal(refused(publish({ actor: reviewer })), 'not_super_admin');
  assert.equal(refused(publish({ actor: { id: 33, role: 'investor', is_super_admin: 1 } })), 'not_super_admin');
  assert.equal(refused(publish({ actor: { ...superAdmin, support_session: { id: 1 } } })), 'support_session');
});

test('publication is bound to exactly the approved revision, policy, reviewer and issuer', () => {
  assert.equal(refused(publish({ approval: null })), 'no_approval');
  assert.equal(refused(publish({ releaseRevisionId: 3 })), 'approval_stale', 'r3 edited after r2 was approved needs a new decision');
  assert.equal(refused(publish({ approval: { ...approval, policy_version: 0 } })), 'approval_policy_superseded');
  assert.equal(refused(publish({ approval: { ...approval, reviewer_id: author.id } })), 'self_approval');
  assert.equal(refused(publish({ reviewerStillAdmin: false })), 'reviewer_revoked');
  assert.equal(refused(publish({ issuerDrift: 'moved' })), 'issuer_moved');
  assert.equal(refused(publish({ issuerDrift: 'detached' })), 'issuer_moved');
});

test('invite-without-NDA previews the teaser; the full package only after the NDA; nobody else reads anything', () => {
  assert.equal(previewProjection('eligible_teaser'), 'marketplace_teaser');
  assert.equal(previewProjection('invited_without_nda'), 'marketplace_teaser');
  assert.equal(previewProjection('nda_authorised'), 'investor');
  assert.equal(previewProjection('not_eligible'), null);
  assert.equal(previewProjection('admin'), null);
  assert.equal(previewProjection(undefined), null);
  assert.equal(PREVIEW_AUDIENCES.length, 4);
});

test('the preview reads the live D5454 projection, so restricted files and notes never reach a teaser reader', () => {
  const prep = { deal_id: 9, released_revision_id: 2, publication_state: 'published', origin: 'preparation' };
  const revision = { id: 2, content: {
    title: 'Example Robotics', summary: 'A synthetic round', sector: 'robotics', instrument: 'safe', currency: 'USD',
    target_raise: 100_000_00, internal_notes: 'restricted note', evidence_refs: ['cap-table-private.xlsx'],
    audience_manifest: { invited: [1, 2] },
  } };
  const teaser = project(previewProjection('invited_without_nda')!, prep, revision) as any;
  const full = project(previewProjection('nda_authorised')!, prep, revision) as any;
  assert.ok(teaser && full, 'a listed release projects for both audiences');
  const teaserText = JSON.stringify(teaser);
  for (const hidden of ['restricted note', 'cap-table-private.xlsx', 'target_raise', 'audience_manifest']) {
    assert.equal(teaserText.includes(hidden), false, `the teaser leaks ${hidden}`);
  }
  assert.equal(JSON.stringify(full).includes('restricted note'), false, 'internal notes never reach an investor');
  assert.equal(JSON.stringify(full).includes('audience_manifest'), false);
  assert.deepEqual(full.content.evidence_refs, ['cap-table-private.xlsx'], 'the NDA reader sees the package');
  assert.equal(project('investor', prep, { ...revision, id: 3 }), null, 'a working r3 is never what an audience reads');
});

test('one logical notice has one durable intent key; publish makes none', () => {
  const k = noticeIntentKey(2, 'op_abc12345');
  assert.equal(k, 'deal-notice:r2:op_abc12345');
  assert.equal(noticeIntentKey(2, 'op_abc12345'), k, 'a replay of the same press finds the same intent');
  assert.notEqual(noticeIntentKey(3, 'op_abc12345'), k, 'a new release is a new notice');
  for (const bad of [[0, 'op_abc12345'], [2, ''], [2, 'short'], [2, 'has space in it'], [2, '../../etc'], [null, 'op_abc12345']]) {
    assert.equal(noticeIntentKey(bad[0], bad[1]), null, String(bad));
  }
  assert.equal(OWNER_RELEASE_POLICY.publishNotifies, false);
});
