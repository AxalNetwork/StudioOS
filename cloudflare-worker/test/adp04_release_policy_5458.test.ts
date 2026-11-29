// D5458 part 2 (#5458): the owner's ADP-04 review, teaser and notice policy, run against synthetic fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  approveRevision, approvalCovers, publishRevision, packageLevel, investorProjection, noticeIntent, recordIntent,
  TEASER_KEYS, RESTRICTED_KEYS, D5458_POLICY_VERSION,
} from '../src/services/dealReleasePolicy.ts';
import { PREPARATION_MUTATIONS_ENABLED } from '../src/services/dealPreparation.ts';

const F = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/adp04_release_policy_5458.json', import.meta.url)), 'utf8'));
const policy = (on: boolean) => (on ? F.policy : null);
const actor = (k: string) => F.actors[k];
const rev = (k: string) => ({ ...F.revisions[k] });

function approvalFor(k: string) {
  const r = approveRevision({ policy: F.policy, reviewer: actor('reviewer'), author_id: actor('author').id, revision: rev(k) });
  assert.equal(r.ok, true);
  return (r as any).approval;
}

test('the fixture policy is the module policy version, and every mutation stays off', () => {
  assert.equal(F.policy.version, D5458_POLICY_VERSION);
  assert.deepEqual(Object.values(PREPARATION_MUTATIONS_ENABLED), [false, false, false, false, false, false]);
});

for (const c of F.review_cases) {
  test(`review: ${c.name}`, () => {
    const r = approveRevision({ policy: policy(c.policy), reviewer: actor(c.reviewer), author_id: actor('author').id, revision: rev('r1') });
    if (c.expect === 'ok') {
      assert.equal(r.ok, true);
      const a = (r as any).approval;
      assert.equal(a.reviewer_id, actor(c.reviewer).id);
      assert.equal(a.author_id, actor('author').id);
      assert.equal(a.policy_version, F.policy.version);
      assert.equal(a.content_digest, F.revisions.r1.content_digest);
      assert.equal(a.revision_id, 1);
    } else {
      assert.deepEqual(r, { ok: false, code: c.expect });
    }
  });
}

test('review refuses a revision without a full digest or a known audience', () => {
  const base = { policy: F.policy, reviewer: actor('reviewer'), author_id: actor('author').id };
  assert.deepEqual(approveRevision({ ...base, revision: { ...rev('r1'), content_digest: 'abc' } }), { ok: false, code: 'invalid_revision' });
  assert.deepEqual(approveRevision({ ...base, revision: { ...rev('r1'), manifest_digest: 'A'.repeat(64) } }), { ok: false, code: 'invalid_revision' });
  assert.deepEqual(approveRevision({ ...base, revision: { ...rev('r1'), audience: 'public' as any } }), { ok: false, code: 'invalid_revision' });
  assert.deepEqual(approveRevision({ ...base, revision: { ...rev('r1'), revision_id: 0 } }), { ok: false, code: 'invalid_revision' });
});

for (const c of F.publish_cases) {
  test(`publish: ${c.name}`, () => {
    const r = publishRevision({
      policy: policy(c.policy), publisher: actor(c.publisher), approval: c.approved ? approvalFor(c.approved) : null, current: rev(c.current),
    });
    if (c.expect === 'ok') {
      assert.deepEqual(r, { ok: true, release: rev(c.current), delivery_intents: [] });
    } else {
      assert.deepEqual(r, { ok: false, code: c.expect });
    }
  });
}

test('an approval is bound to the exact revision: each later change is named', () => {
  const a = approvalFor('r1');
  const cur = rev('r1');
  assert.deepEqual(approvalCovers(a, cur, F.policy), { ok: true });
  assert.deepEqual(approvalCovers(a, { ...cur, deal_preparation_id: 9002 }, F.policy), { ok: false, code: 'revision_changed' });
  assert.deepEqual(approvalCovers(a, { ...cur, content_digest: '2'.repeat(64) }, F.policy), { ok: false, code: 'content_changed' });
  assert.deepEqual(approvalCovers(a, { ...cur, manifest_digest: 'b'.repeat(64) }, F.policy), { ok: false, code: 'manifest_changed' });
  assert.deepEqual(approvalCovers(a, { ...cur, audience: 'invited_nda' }, F.policy), { ok: false, code: 'audience_changed' });
  assert.deepEqual(approvalCovers(a, cur, { version: 'd5458.3' }), { ok: false, code: 'policy_superseded' });
  // A malformed current revision is never treated as approved, whatever the approval says.
  assert.deepEqual(publishRevision({ policy: F.policy, publisher: actor('super_admin'), approval: a, current: { ...cur, content_digest: 'not-a-digest' } }), { ok: false, code: 'not_approved' });
  // The same staleness stops publication, with the same code.
  assert.deepEqual(publishRevision({ policy: { version: 'd5458.3' }, publisher: actor('super_admin'), approval: a, current: cur }), { ok: false, code: 'policy_superseded' });
  assert.deepEqual(publishRevision({ policy: F.policy, publisher: actor('super_admin'), approval: a, current: { ...cur, content_digest: '3'.repeat(64) } }), { ok: false, code: 'content_changed' });
});

for (const c of F.level_cases) {
  test(`investor level: ${c.name}`, () => {
    assert.equal(packageLevel({ audience: c.audience, relationship: c.relationship, nda: c.nda }), c.expect);
  });
}

test('the teaser carries only its allow-listed keys; no level carries restricted filenames or notes', () => {
  const teaser = investorProjection(F.content, 'teaser')!;
  assert.deepEqual(Object.keys(teaser).sort(), [...TEASER_KEYS].sort());
  const full = investorProjection(F.content, 'full')!;
  for (const k of RESTRICTED_KEYS) {
    assert.equal(Object.hasOwn(full, k), false, k);
    assert.equal(Object.hasOwn(teaser, k), false, k);
  }
  assert.deepEqual(full.terms, F.content.terms);
  assert.deepEqual(full.data_room, F.content.data_room);
  assert.equal(investorProjection(F.content, 'none'), null);
  assert.equal(JSON.stringify(full).includes('restricted'), false);
});

test('publishing never sends: the notice is a separate admin press with one durable intent per action', () => {
  const pub = publishRevision({ policy: F.policy, publisher: actor('super_admin'), approval: approvalFor('r1'), current: rev('r1') });
  assert.equal(pub.ok, true);
  assert.equal((pub as any).delivery_intents.length, 0);

  const press = { actor: actor('reviewer'), release: rev('r1'), publication_state: 'published', action_id: 'press_0001', recipients: [7, 3, 7, 0, -1] };
  const first = noticeIntent(press);
  assert.equal(first.ok, true);
  const intent = (first as any).intent;
  assert.equal(intent.key, 'deal-notice:9001:1:press_0001');
  assert.deepEqual(intent.recipients, [3, 7]);
  assert.equal(intent.pressed_by, actor('reviewer').id);

  const store = new Map();
  assert.equal(recordIntent(store, intent).replayed, false);
  const again = noticeIntent(press);
  const replay = recordIntent(store, (again as any).intent);
  assert.equal(replay.replayed, true);
  assert.equal(store.size, 1);
  const other = noticeIntent({ ...press, action_id: 'press_0002' });
  assert.equal(recordIntent(store, (other as any).intent).replayed, false);
  assert.equal(store.size, 2);
});

test('a notice is refused for a non-admin, a support session, an unpublished release, a bad action id or no recipients', () => {
  const press = { actor: actor('reviewer'), release: rev('r1'), publication_state: 'published', action_id: 'press_0001', recipients: [3] };
  assert.deepEqual(noticeIntent({ ...press, actor: actor('investor') }), { ok: false, code: 'not_admin' });
  assert.deepEqual(noticeIntent({ ...press, actor: actor('admin_in_support') }), { ok: false, code: 'support_session' });
  for (const state of ['unreleased', 'withdrawn', 'archived']) {
    assert.deepEqual(noticeIntent({ ...press, publication_state: state }), { ok: false, code: 'not_published' });
  }
  assert.deepEqual(noticeIntent({ ...press, action_id: 'x' }), { ok: false, code: 'invalid_action' });
  assert.deepEqual(noticeIntent({ ...press, action_id: 'press 0001' }), { ok: false, code: 'invalid_action' });
  assert.deepEqual(noticeIntent({ ...press, recipients: [0, -2] }), { ok: false, code: 'no_recipients' });
});
