/**
 * D5458 parts 2 and 3 (#5458, ADP-04) — the owner's release policy (version 1 of 2026-11-16, version 2 of 2026-12-04) as pure decisions
 * (`services/dealReleasePolicy.ts`), over synthetic actors and revisions only. No database, route, send or grant.
 *
 * What it proves, by the owner's three answers:
 *   1  a different admin than the author approves; self-approval is refused; only a Super Admin publishes; with no
 *      configured policy approval and publication are refused (drafting is not decided here and stays open);
 *   2  invite-without-NDA previews the synthetic teaser, the full package only after the NDA, and the preview reads
 *      the same D5454 projection as the live reader, so restricted filenames and internal notes never appear;
 *   3  publishing notifies nobody, and one logical notice has one durable intent key.
 * And version 2 (D5458-p3): the revision's author never publishes it, and only a Super Admin ends a release, with a reason.
 * And the revision binding the issue asks for: a stale, superseded, revoked or moved approval cannot publish.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OWNER_RELEASE_POLICY, RELEASE_POLICY_VERSION, approvalDecision, publishDecision, previewProjection,
  PREVIEW_AUDIENCES, noticeIntentKey, bindApproval, readerProjection, noticeDecision, endDecision, validRelease,
} from '../src/services/dealReleasePolicy.ts';
import { project } from '../src/services/dealPreparation.ts';

const author = { id: 11, role: 'admin' };
const reviewer = { id: 22, role: 'admin' };
const superAdmin = { id: 33, role: 'admin', is_super_admin: 1 };
const policy = OWNER_RELEASE_POLICY;
const review = (over: Record<string, unknown> = {}) => approvalDecision({
  policy, actor: reviewer, authorId: author.id, preparationState: 'in_review', expectedRevisionId: 2, submittedRevisionId: 2, ...over,
} as any);
const DIGEST = (c: string) => c.repeat(64);
const RELEASE = { deal_preparation_id: 7, revision_id: 2, content_digest: DIGEST('a'), manifest_digest: DIGEST('b'), audience: 'invited_nda' } as const;
const approval = bindApproval({ policy, reviewerId: reviewer.id, authorId: author.id, release: RELEASE as any })!;
const publish = (over: Record<string, unknown> = {}) => publishDecision({
  policy, actor: superAdmin, approval, release: RELEASE, reviewerStillAdmin: true, issuerDrift: 'same', ...over,
} as any);
const refused = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);

test('the owner policy is frozen, version 2, and publishing never notifies', () => {
  assert.equal(Object.isFrozen(OWNER_RELEASE_POLICY), true);
  assert.deepEqual({ ...OWNER_RELEASE_POLICY }, {
    version: 2, reviewer: 'distinct_admin', publisher: 'super_admin_not_author', ender: 'super_admin', publishNotifies: false,
  });
});

test('version 2: the author never publishes their own revision, even as a Super Admin; an unknown author refuses too', () => {
  // Mutation checked: the self-publish guard removed → the author's own publish answers ok.
  const authorSuper = { id: author.id, role: 'admin', is_super_admin: 1 };
  assert.equal(refused(publish({ actor: authorSuper })), 'self_publish');
  assert.equal(refused(publish({ approval: { ...approval, author_id: null } })), 'self_publish');
  assert.equal(refused(publish({ approval: { ...approval, author_id: superAdmin.id } })), 'self_publish', 'the publisher wrote it');
  assert.equal(refused(publish({ approval: { ...approval, policy_version: 1 } })), 'approval_policy_superseded', 'a version-1 approval cannot publish under version 2');
});

test('version 2: only a Super Admin withdraws or archives the live release, naming it, with a reason', () => {
  // Mutations checked: the Super Admin check removed → an admin ends it; the reason check removed → a blank reason
  // passes; the revision compare removed → a stale end passes.
  const end = (over: Record<string, unknown> = {}) => endDecision({
    policy, actor: superAdmin, publicationState: 'published', expectedReleasedRevisionId: 2, releasedRevisionId: 2, reason: ' Terms superseded ', ...over,
  } as any);
  assert.deepEqual(end(), { ok: true, reason: 'Terms superseded' });
  assert.equal(refused(end({ actor: reviewer })), 'not_super_admin');
  assert.equal(refused(end({ actor: { ...superAdmin, support_session: { id: 1 } } })), 'support_session');
  assert.equal(refused(end({ policy: null })), 'policy_missing');
  assert.equal(refused(end({ publicationState: 'withdrawn' })), 'not_published', 'an ended release is never ended again');
  assert.equal(refused(end({ reason: '   ' })), 'reason_required');
  assert.equal(refused(end({ reason: 'x'.repeat(2001) })), 'reason_required');
  assert.equal(refused(end({ expectedReleasedRevisionId: 1 })), 'stale_revision');
});

test('a different admin approves the submitted revision; the author cannot approve their own', () => {
  assert.equal(refused(review()), 'ok');
  assert.equal(refused(review({ actor: author })), 'self_approval');
  assert.equal(refused(review({ authorId: null })), 'self_approval', 'an unknown author is never assumed to be someone else');
});

test('no configured policy refuses approval and publication', () => {
  for (const p of [null, undefined, { ...policy, reviewer: 'anyone' }]) assert.equal(refused(review({ policy: p })), 'policy_missing');
  for (const p of [null, undefined, { ...policy, publisher: 'admin' }, { ...policy, publisher: 'super_admin' }]) assert.equal(refused(publish({ policy: p })), 'policy_missing');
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
  assert.equal(refused(publish({ release: { ...RELEASE, revision_id: 3 } })), 'approval_stale', 'r3 edited after r2 was approved needs a new decision');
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
  assert.equal(full.content.target_raise, 100_000_00, 'the NDA reader sees the full package terms');
  assert.equal(JSON.stringify(full).includes('cap-table-private.xlsx'), false,
    'not even the NDA reader gets a raw evidence filename: evidence reaches an investor only as their own manifest view (D5454-p5)');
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

test('#9441 carried: an approval is bound to the exact release, and any later change names what moved', () => {
  // Mutations checked: each digest/audience comparison removed in turn → that line publishes ok; the preparation
  // compare removed → another preparation's revision 2 publishes; bindApproval accepting a short digest.
  assert.deepEqual({ ...approval }, { ...RELEASE, reviewer_id: reviewer.id, author_id: author.id, policy_version: RELEASE_POLICY_VERSION });
  assert.equal(refused(publish({ release: { ...RELEASE, deal_preparation_id: 8 } })), 'approval_stale', 'another preparation');
  assert.equal(refused(publish({ release: { ...RELEASE, content_digest: DIGEST('c') } })), 'content_changed');
  assert.equal(refused(publish({ release: { ...RELEASE, manifest_digest: DIGEST('d') } })), 'manifest_changed');
  assert.equal(refused(publish({ release: { ...RELEASE, audience: 'invited' } })), 'audience_changed', 'only the audience changed: still a new decision');
  assert.equal(refused(publish({ release: { ...RELEASE, audience: 'everyone' } })), 'approval_stale', 'not a D5457 audience');
  assert.equal(bindApproval({ policy, reviewerId: reviewer.id, authorId: author.id, release: { ...RELEASE, content_digest: 'abc' } as any }), null);
  assert.equal(bindApproval({ policy, reviewerId: reviewer.id, authorId: author.id, release: { ...RELEASE, audience: 'x' } as any }), null);
  assert.equal(validRelease(RELEASE as any), true);
});

test('#9441 carried: each retrieval reads the projection again; only an NDA in force gives the full package', () => {
  // Mutations checked: an unreadable/expired NDA read as in force; a stranger given the teaser; a marketplace_teaser
  // release reaching an invited investor.
  const r = (relationship: string, nda: string, audience = 'invited_nda') => readerProjection({ audience, relationship, nda } as any);
  assert.equal(r('invited', 'in_force'), 'investor');
  assert.equal(r('committed', 'in_force'), 'investor');
  for (const nda of ['none', 'expired', 'revoked', 'unreadable']) assert.equal(r('invited', nda), 'marketplace_teaser', nda);
  assert.equal(r('none', 'in_force'), null, 'no relationship reads nothing');
  assert.equal(r('invited', 'in_force', 'marketplace_teaser'), null, 'D5457 has no approved distribution for a marketplace teaser');
  // A revocation applies on the next retrieval: the same reader, read again after the NDA is revoked.
  assert.equal(r('invited', 'in_force'), 'investor');
  assert.equal(r('invited', 'revoked'), 'marketplace_teaser');
});

test('#9441 carried: Send notice is an admin\'s press on a published release', () => {
  // Mutations checked: the published check removed; recipients not deduplicated. The durable store (one row per key
  // and recipient, a replay adds nothing) is D5458-p3's table, proven in deal_release_5458.test.ts.
  const press = (over: Record<string, unknown> = {}) => noticeDecision({
    actor: reviewer, publicationState: 'published', releaseRevisionId: 2, operationKey: 'op_abc12345', recipients: [9, 4, 9, 'x'], ...over,
  } as any);
  const ok = press();
  assert.equal(ok.ok, true);
  assert.deepEqual((ok as any).intent, { key: 'deal-notice:r2:op_abc12345', release_revision_id: 2, pressed_by: reviewer.id, recipients: [4, 9] });
  assert.equal(refused(press({ actor: { id: 5, role: 'investor' } })), 'not_admin');
  assert.equal(refused(press({ actor: { ...reviewer, support_session: { id: 1 } } })), 'support_session');
  assert.equal(refused(press({ publicationState: 'approved' })), 'not_published');
  assert.equal(refused(press({ operationKey: 'bad key' })), 'invalid_key');
  assert.equal(refused(press({ recipients: [] })), 'no_recipients');
});
