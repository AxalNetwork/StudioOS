/**
 * D5458 part 2 (#5458, ADP-04 of #5453) — the owner's review, teaser and notice policy as pure functions, unmounted.
 *
 * The owner answered on 2026-11-16 (D5458-p2.md):
 *   1. A different admin than the author approves; only a Super Admin publishes; self-approval is refused; with no
 *      configured policy, approval and publication stay blocked while drafting remains available.
 *   2. An invited investor without the venture's NDA gets the synthetic teaser only; the full package only after the
 *      NDA; restricted filenames and notes are never shown; a revoked NDA applies on the next retrieval.
 *   3. Publishing never emails by itself; an admin presses a separate notice, with one durable delivery intent per
 *      logical action.
 *
 * An approval binds one exact revision: its content digest, manifest digest, audience and policy version. Any later
 * revision, or any change to those, makes the approval stale and publication refuses.
 *
 * NOTHING CALLS THIS YET. No route, migration, binding or flag reads it; `PREPARATION_MUTATIONS_ENABLED` in
 * `dealPreparation.ts` keeps review, publish and withdraw off. The review/publish handlers wait on #5454, #5456 and
 * #5457 reaching main, and will call these functions inside their authoritative transaction.
 */
import { isSuperAdmin } from '../auth';
import { RELEASE_AUDIENCES, type ReleaseAudience } from './dealPackageManifest';

export const D5458_POLICY_VERSION = 'd5458.2' as const;

/** The release policy in force. `null` means none is configured: review and publication are blocked. */
export type ReleasePolicy = { version: string } | null;

export type PolicyActor = {
  id: number;
  role: string;
  is_super_admin?: unknown;
  support_session?: unknown;
};

/** What an approval is bound to. Every field must still match at publication. */
export type RevisionIdentity = {
  deal_preparation_id: number;
  revision_id: number;
  content_digest: string;
  manifest_digest: string;
  audience: ReleaseAudience;
};

export type Approval = RevisionIdentity & { reviewer_id: number; author_id: number; policy_version: string };

export type ReviewRefusal = 'policy_missing' | 'not_admin' | 'support_session' | 'self_approval' | 'invalid_revision';
export type StaleRefusal = 'revision_changed' | 'content_changed' | 'manifest_changed' | 'audience_changed' | 'policy_superseded';
export type PublishRefusal = 'policy_missing' | 'not_admin' | 'support_session' | 'not_super_admin' | 'not_approved' | StaleRefusal;

const isAdminActor = (a: PolicyActor | null | undefined): a is PolicyActor => !!a && String(a.role ?? '').toLowerCase() === 'admin';
const isDigest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const isId = (v: unknown) => Number.isSafeInteger(v) && (v as number) > 0;

function validIdentity(r: RevisionIdentity | null | undefined): r is RevisionIdentity {
  return !!r && isId(r.deal_preparation_id) && isId(r.revision_id) && isDigest(r.content_digest)
    && isDigest(r.manifest_digest) && (RELEASE_AUDIENCES as readonly string[]).includes(r.audience);
}

/**
 * Approve one exact submitted revision. The reviewer is a platform admin outside a support session and is not the
 * revision's author. Returns the approval to persist, or the refusal code.
 */
export function approveRevision(input: {
  policy: ReleasePolicy;
  reviewer: PolicyActor | null | undefined;
  author_id: number;
  revision: RevisionIdentity;
}): { ok: true; approval: Approval } | { ok: false; code: ReviewRefusal } {
  const { policy, reviewer, author_id, revision } = input;
  if (!policy || typeof policy.version !== 'string' || !policy.version) return { ok: false, code: 'policy_missing' };
  if (!isAdminActor(reviewer)) return { ok: false, code: 'not_admin' };
  if (reviewer.support_session) return { ok: false, code: 'support_session' };
  if (!validIdentity(revision) || !isId(author_id)) return { ok: false, code: 'invalid_revision' };
  if (reviewer.id === author_id) return { ok: false, code: 'self_approval' };
  return {
    ok: true,
    approval: { ...revision, reviewer_id: reviewer.id, author_id, policy_version: policy.version },
  };
}

/** Whether a recorded approval still covers the revision about to be released. The first difference is named. */
export function approvalCovers(approval: Approval, current: RevisionIdentity, policy: { version: string }): { ok: true } | { ok: false; code: StaleRefusal } {
  if (approval.deal_preparation_id !== current.deal_preparation_id || approval.revision_id !== current.revision_id) {
    return { ok: false, code: 'revision_changed' };
  }
  if (approval.content_digest !== current.content_digest) return { ok: false, code: 'content_changed' };
  if (approval.manifest_digest !== current.manifest_digest) return { ok: false, code: 'manifest_changed' };
  if (approval.audience !== current.audience) return { ok: false, code: 'audience_changed' };
  if (approval.policy_version !== policy.version) return { ok: false, code: 'policy_superseded' };
  return { ok: true };
}

/**
 * Publish the approved revision. Only a Super Admin publishes, outside a support session, with a configured policy
 * and an approval that still covers the current revision. A publication never carries a delivery intent: the
 * notice is a separate action (`noticeIntent`).
 */
export function publishRevision(input: {
  policy: ReleasePolicy;
  publisher: PolicyActor | null | undefined;
  approval: Approval | null | undefined;
  current: RevisionIdentity;
}): { ok: true; release: RevisionIdentity; delivery_intents: readonly [] } | { ok: false; code: PublishRefusal } {
  const { policy, publisher, approval, current } = input;
  if (!policy || typeof policy.version !== 'string' || !policy.version) return { ok: false, code: 'policy_missing' };
  if (!isAdminActor(publisher)) return { ok: false, code: 'not_admin' };
  if (publisher.support_session) return { ok: false, code: 'support_session' };
  if (!isSuperAdmin(publisher as Parameters<typeof isSuperAdmin>[0])) return { ok: false, code: 'not_super_admin' };
  if (!approval || !validIdentity(current)) return { ok: false, code: 'not_approved' };
  const covers = approvalCovers(approval, current, policy);
  if (!covers.ok) return covers;
  return { ok: true, release: { ...current }, delivery_intents: [] };
}

// ---------------------------------------------------------------------------------------------------------------
// What an investor receives, decided again on every retrieval.
// ---------------------------------------------------------------------------------------------------------------

export type InvestorRelationship = 'invited' | 'committed' | 'none';
/** The venture's NDA with this reader, as `dealAccess.ts` reads it. Only `in_force` counts. */
export type NdaStanding = 'in_force' | 'none' | 'expired' | 'revoked' | 'unreadable';
export type PackageLevel = 'none' | 'teaser' | 'full';

/**
 * An invited or committed investor without the NDA in force gets the teaser; with it, the full package. Anyone else
 * gets nothing. An unreadable NDA reads as no NDA, never as in force. A `marketplace_teaser` release has no
 * approved distribution policy yet (D5457), so it reaches nobody.
 */
export function packageLevel(input: { audience: ReleaseAudience; relationship: InvestorRelationship; nda: NdaStanding }): PackageLevel {
  if (input.relationship !== 'invited' && input.relationship !== 'committed') return 'none';
  if (input.audience === 'marketplace_teaser') return 'none';
  return input.nda === 'in_force' ? 'full' : 'teaser';
}

/** The teaser's fields: an allow-list, so a new content key never reaches a teaser by default. */
export const TEASER_KEYS = ['title', 'sector', 'stage', 'geography', 'round_instrument', 'synthetic_summary'] as const;
/** Never shown to any investor, at any level. */
export const RESTRICTED_KEYS = ['restricted_filenames', 'internal_notes', 'reviewer_notes'] as const;

/** The content one investor receives for a released revision at the level `packageLevel` gave. */
export function investorProjection(content: Record<string, unknown>, level: PackageLevel): Record<string, unknown> | null {
  if (level === 'none') return null;
  const out: Record<string, unknown> = {};
  if (level === 'teaser') {
    for (const key of TEASER_KEYS) if (Object.hasOwn(content, key)) out[key] = content[key];
    return out;
  }
  for (const [key, value] of Object.entries(content)) {
    if ((RESTRICTED_KEYS as readonly string[]).includes(key)) continue;
    out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The notice: separately pressed by an admin, one durable intent per logical action.
// ---------------------------------------------------------------------------------------------------------------

export type NoticeIntent = {
  key: string;
  deal_preparation_id: number;
  revision_id: number;
  pressed_by: number;
  action_id: string;
  recipients: number[];
};

export type NoticeRefusal = 'not_admin' | 'support_session' | 'not_published' | 'invalid_action' | 'no_recipients';

/**
 * The delivery intent for an admin's "Send notice" press. The key depends on the release and the press's action id
 * only, so a replay of the same press yields the same key and the store keeps one row (`recordIntent`).
 */
export function noticeIntent(input: {
  actor: PolicyActor | null | undefined;
  release: RevisionIdentity | null | undefined;
  publication_state: string;
  action_id: string;
  recipients: readonly number[];
}): { ok: true; intent: NoticeIntent } | { ok: false; code: NoticeRefusal } {
  const { actor, release, publication_state, action_id } = input;
  if (!isAdminActor(actor)) return { ok: false, code: 'not_admin' };
  if (actor.support_session) return { ok: false, code: 'support_session' };
  if (publication_state !== 'published' || !validIdentity(release)) return { ok: false, code: 'not_published' };
  if (typeof action_id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(action_id)) return { ok: false, code: 'invalid_action' };
  const recipients = [...new Set(input.recipients.filter(isId))].sort((a, b) => a - b);
  if (recipients.length === 0) return { ok: false, code: 'no_recipients' };
  return {
    ok: true,
    intent: {
      key: `deal-notice:${release.deal_preparation_id}:${release.revision_id}:${action_id}`,
      deal_preparation_id: release.deal_preparation_id,
      revision_id: release.revision_id,
      pressed_by: actor.id,
      action_id,
      recipients,
    },
  };
}

/** Add an intent to a durable store keyed by `key`: a replay returns the stored intent and adds nothing. */
export function recordIntent(store: Map<string, NoticeIntent>, intent: NoticeIntent): { intent: NoticeIntent; replayed: boolean } {
  const existing = store.get(intent.key);
  if (existing) return { intent: existing, replayed: true };
  store.set(intent.key, intent);
  return { intent, replayed: false };
}
