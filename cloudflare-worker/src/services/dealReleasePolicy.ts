/**
 * D5458 part 2 (#5458, ADP-04) — the owner's release policy of 2026-11-16 as pure decisions: who may approve a
 * revision, who may publish it, which projection each synthetic preview audience sees, and how a notice is keyed.
 * The contract is `documentation/architecture/decisions/D5458-p2.md`. Nothing here reads or writes D1, sends,
 * grants or publishes: the review and publish routes (after #5456 and #5457 reach main) call these and own the
 * transaction. The capabilities, states and projections are D5454's (`dealPreparation.ts`); this file adds rules,
 * never a second vocabulary.
 *
 * THE POLICY. A different admin than the author approves; self-approval is refused. Only a Super Admin publishes.
 * With no configured policy, approval and publication are refused while drafting stays available. Publishing never
 * notifies anyone: an admin presses a separate notice, and one logical notice has one durable delivery intent.
 * Invite-without-NDA readers see the synthetic teaser; the full package only after the NDA.
 *
 * VERSION 2 (the owner, 2026-12-04, D5458-p3): whoever wrote the revision may not publish it either, so a second
 * Super Admin publishes; and only a Super Admin withdraws or archives a release, with a reason, each one audited.
 * An approval recorded under version 1 cannot publish under version 2 (`approval_policy_superseded`).
 */
import { isSuperAdmin } from '../auth';
import type { ProjectionName } from './dealPreparation';
import { RELEASE_AUDIENCES, type ReleaseAudience } from './dealPackageManifest';

/**
 * The owner's policy: version 1 of 2026-11-16, version 2 of 2026-12-04. A new answer is a new version; an approval
 * records the version it was given under.
 */
export const RELEASE_POLICY_VERSION = 2 as const;

export type ReleasePolicy = {
  version: number;
  /** Who approves: an admin other than the revision's author. */
  reviewer: 'distinct_admin';
  /** Who publishes: a Super Admin who did not write the revision. */
  publisher: 'super_admin_not_author';
  /** Who withdraws or archives a release: a Super Admin, with a reason. */
  ender: 'super_admin';
  /** Whether publishing sends anything by itself. The owner's answer is no. */
  publishNotifies: false;
};

export const OWNER_RELEASE_POLICY: Readonly<ReleasePolicy> = Object.freeze({
  version: RELEASE_POLICY_VERSION,
  reviewer: 'distinct_admin',
  publisher: 'super_admin_not_author',
  ender: 'super_admin',
  publishNotifies: false,
});

export type Actor = { id: unknown; role?: unknown; is_super_admin?: unknown; support_session?: unknown } | null | undefined;

export type ApprovalRefusal = 'policy_missing' | 'not_admin' | 'support_session' | 'self_approval' | 'not_in_review' | 'stale_revision';
export type PublishRefusal =
  | 'policy_missing' | 'not_super_admin' | 'support_session' | 'no_approval' | 'approval_stale'
  | 'content_changed' | 'manifest_changed' | 'audience_changed'
  | 'approval_policy_superseded' | 'self_approval' | 'self_publish' | 'reviewer_revoked' | 'issuer_moved';
export type EndRefusal = 'policy_missing' | 'not_super_admin' | 'support_session' | 'not_published' | 'reason_required' | 'stale_revision';

const idOf = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const isAdmin = (a: Actor) => String((a as any)?.role ?? '').toLowerCase() === 'admin';

/**
 * Whether `actor` may approve (or request changes on) the submitted revision. `expectedRevisionId` is what the
 * reviewer saw; `submittedRevisionId` is the row's current pointer. A missing policy refuses before anything else.
 */
export function approvalDecision(input: {
  policy: ReleasePolicy | null | undefined;
  actor: Actor;
  authorId: unknown;
  preparationState: unknown;
  expectedRevisionId: unknown;
  submittedRevisionId: unknown;
}): { ok: true } | { ok: false; code: ApprovalRefusal } {
  const { policy, actor } = input;
  if (!policy || policy.reviewer !== 'distinct_admin') return { ok: false, code: 'policy_missing' };
  if (!actor || !isAdmin(actor) || idOf(actor.id) == null) return { ok: false, code: 'not_admin' };
  if ((actor as any).support_session) return { ok: false, code: 'support_session' };
  const author = idOf(input.authorId);
  if (author == null || author === idOf(actor.id)) return { ok: false, code: 'self_approval' };
  if (input.preparationState !== 'in_review') return { ok: false, code: 'not_in_review' };
  const expected = idOf(input.expectedRevisionId);
  if (expected == null || expected !== idOf(input.submittedRevisionId)) return { ok: false, code: 'stale_revision' };
  return { ok: true };
}

/**
 * The exact release an approval covers (carried from #9441 when the owner kept this PR as the one carrier,
 * 2026-11-29): the preparation, the revision, its content and manifest digests and its D5457 audience. Any change to
 * one of them after approval makes the approval stale, and publication names which.
 */
export type ReleaseIdentity = {
  deal_preparation_id: number;
  revision_id: number;
  content_digest: string;
  manifest_digest: string;
  audience: ReleaseAudience;
};

const isDigest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
/** A release identity whose ids are positive, whose digests are 64 hex characters and whose audience is D5457's. */
export function validRelease(r: ReleaseIdentity | null | undefined): r is ReleaseIdentity {
  return !!r && idOf(r.deal_preparation_id) != null && idOf(r.revision_id) != null && isDigest(r.content_digest)
    && isDigest(r.manifest_digest) && (RELEASE_AUDIENCES as readonly string[]).includes(r.audience);
}

export type RecordedApproval = {
  revision_id: unknown;
  reviewer_id: unknown;
  author_id: unknown;
  policy_version: unknown;
  deal_preparation_id?: unknown;
  content_digest?: unknown;
  manifest_digest?: unknown;
  audience?: unknown;
} | null | undefined;

/**
 * The approval to record once `approvalDecision` allowed it: bound to the exact submitted release, the reviewer, the
 * author and the policy version. Null when the release is not a valid identity, so nothing unbound is recorded.
 */
export function bindApproval(input: { policy: ReleasePolicy; reviewerId: unknown; authorId: unknown; release: ReleaseIdentity }): RecordedApproval {
  if (!validRelease(input.release) || idOf(input.reviewerId) == null || idOf(input.authorId) == null) return null;
  return { ...input.release, reviewer_id: idOf(input.reviewerId), author_id: idOf(input.authorId), policy_version: input.policy.version };
}

/**
 * Whether `actor` may publish the approved revision. Every guard is rechecked here, at the final write: the
 * approval must be for exactly the revision being released, under the current policy version, by a reviewer who
 * is not the author and still holds review authority (`reviewerStillAdmin`, read in the same transaction), and the
 * issuer pinned at approval must not have moved (`issuerDrift` from D5454's `issuerDrift`).
 */
export function publishDecision(input: {
  policy: ReleasePolicy | null | undefined;
  actor: Actor;
  approval: RecordedApproval;
  /** The release about to be published, as the final write reads it. */
  release: ReleaseIdentity;
  reviewerStillAdmin: boolean;
  issuerDrift: 'same' | 'moved' | 'detached';
}): { ok: true } | { ok: false; code: PublishRefusal } {
  const { policy, actor, approval, release } = input;
  if (!policy || policy.publisher !== 'super_admin_not_author') return { ok: false, code: 'policy_missing' };
  if (!actor || !isSuperAdmin(actor as any)) return { ok: false, code: 'not_super_admin' };
  if ((actor as any).support_session) return { ok: false, code: 'support_session' };
  if (!approval || idOf(approval.revision_id) == null) return { ok: false, code: 'no_approval' };
  // Version 2: the revision's author never publishes it, whoever approved it. An unknown author counts as the actor.
  const authorId = idOf(approval.author_id);
  if (authorId == null || authorId === idOf(actor.id)) return { ok: false, code: 'self_publish' };
  // The exact release binding: the same preparation and revision, then the same content, manifest and audience.
  if (!validRelease(release) || idOf(approval.revision_id) !== release.revision_id
    || idOf(approval.deal_preparation_id) !== release.deal_preparation_id) return { ok: false, code: 'approval_stale' };
  if (approval.content_digest !== release.content_digest) return { ok: false, code: 'content_changed' };
  if (approval.manifest_digest !== release.manifest_digest) return { ok: false, code: 'manifest_changed' };
  if (approval.audience !== release.audience) return { ok: false, code: 'audience_changed' };
  if (Number(approval.policy_version) !== policy.version) return { ok: false, code: 'approval_policy_superseded' };
  const reviewer = idOf(approval.reviewer_id);
  if (reviewer == null || reviewer === idOf(approval.author_id)) return { ok: false, code: 'self_approval' };
  if (!input.reviewerStillAdmin) return { ok: false, code: 'reviewer_revoked' };
  if (input.issuerDrift !== 'same') return { ok: false, code: 'issuer_moved' };
  return { ok: true };
}

/** The synthetic audiences a preview may simulate. No real investor is impersonated. */
export const PREVIEW_AUDIENCES = ['not_eligible', 'eligible_teaser', 'invited_without_nda', 'nda_authorised'] as const;
export type PreviewAudience = typeof PREVIEW_AUDIENCES[number];

/**
 * The D5454 projection a preview audience reads, the same one the live read uses for that reader. The owner's
 * answer: invited but no NDA sees the synthetic teaser; the full package (`investor`) only after the NDA. An unknown
 * audience reads nothing.
 */
export function previewProjection(audience: unknown): ProjectionName | null {
  switch (audience) {
    case 'eligible_teaser':
    case 'invited_without_nda':
      return 'marketplace_teaser';
    case 'nda_authorised':
      return 'investor';
    default:
      return null;
  }
}

/** A reader's relationship to the deal, and the venture's NDA with them as `dealAccess.ts` reads it. */
export type InvestorRelationship = 'invited' | 'committed' | 'none';
export type NdaStanding = 'in_force' | 'none' | 'expired' | 'revoked' | 'unreadable';

/**
 * The D5454 projection one live reader gets for a released revision, decided again on every retrieval (carried from
 * #9441): an invited or committed investor reads the full package (`investor`) only while the NDA is `in_force`,
 * and the teaser (`marketplace_teaser`) otherwise. An expired, revoked or unreadable NDA reads as none, so a
 * revocation applies on the next retrieval. Anyone else reads nothing. A release whose D5457 audience is
 * `marketplace_teaser` reaches nobody: D5457 has no approved distribution policy for it yet.
 */
export function readerProjection(input: { audience: ReleaseAudience; relationship: InvestorRelationship; nda: NdaStanding }): ProjectionName | null {
  if (input.relationship !== 'invited' && input.relationship !== 'committed') return null;
  if (input.audience === 'marketplace_teaser') return null;
  return input.nda === 'in_force' ? 'investor' : 'marketplace_teaser';
}

/**
 * The durable key of one logical notice: the released revision and the admin's operation key. Publishing creates
 * none (`publishNotifies` is false); pressing Send notice creates exactly one intent per key, and a replay of the
 * same key finds that intent instead of making a second. Null for an invalid release or key.
 */
export function noticeIntentKey(releaseRevisionId: unknown, operationKey: unknown): string | null {
  const rev = idOf(releaseRevisionId);
  const key = typeof operationKey === 'string' ? operationKey.trim() : '';
  if (rev == null || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) return null;
  return `deal-notice:r${rev}:${key}`;
}

export type NoticeRefusal = 'not_admin' | 'support_session' | 'not_published' | 'invalid_key' | 'no_recipients';
export type NoticeIntent = { key: string; release_revision_id: number; pressed_by: number; recipients: number[] };

/**
 * An admin's separate Send notice press (carried from #9441): an admin outside a support session, on a published
 * release, with a valid operation key and at least one recipient (deduplicated and sorted). The intent's key is
 * `noticeIntentKey`, so a replay of the same press yields the same key.
 */
export function noticeDecision(input: {
  actor: Actor;
  publicationState: unknown;
  releaseRevisionId: unknown;
  operationKey: unknown;
  recipients: readonly unknown[];
}): { ok: true; intent: NoticeIntent } | { ok: false; code: NoticeRefusal } {
  const { actor } = input;
  if (!actor || !isAdmin(actor) || idOf(actor.id) == null) return { ok: false, code: 'not_admin' };
  if ((actor as any).support_session) return { ok: false, code: 'support_session' };
  if (input.publicationState !== 'published' || idOf(input.releaseRevisionId) == null) return { ok: false, code: 'not_published' };
  const key = noticeIntentKey(input.releaseRevisionId, input.operationKey);
  if (!key) return { ok: false, code: 'invalid_key' };
  const recipients = [...new Set(input.recipients.map(idOf).filter((v): v is number => v != null))].sort((a, b) => a - b);
  if (!recipients.length) return { ok: false, code: 'no_recipients' };
  return { ok: true, intent: { key, release_revision_id: idOf(input.releaseRevisionId)!, pressed_by: idOf(actor.id)!, recipients } };
}

/**
 * Whether `actor` may withdraw or archive the live release (policy version 2): a Super Admin outside a support
 * session, on a published release, naming the released revision they saw, with a reason. Ending a release removes it
 * from discovery and from further notices; it never deletes a commitment, a signed document or the release itself.
 * The durable notice store is `deal_release_notice_intents` (migration 202612042035_5458), written by
 * `dealReleaseStore.pressNotice`, one row per recipient under the key `noticeIntentKey` gives.
 */
export function endDecision(input: {
  policy: ReleasePolicy | null | undefined;
  actor: Actor;
  publicationState: unknown;
  expectedReleasedRevisionId: unknown;
  releasedRevisionId: unknown;
  reason: unknown;
}): { ok: true; reason: string } | { ok: false; code: EndRefusal } {
  const { policy, actor } = input;
  if (!policy || policy.ender !== 'super_admin') return { ok: false, code: 'policy_missing' };
  if (!actor || !isSuperAdmin(actor as any)) return { ok: false, code: 'not_super_admin' };
  if ((actor as any).support_session) return { ok: false, code: 'support_session' };
  if (input.publicationState !== 'published' || idOf(input.releasedRevisionId) == null) return { ok: false, code: 'not_published' };
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 2000) return { ok: false, code: 'reason_required' };
  if (idOf(input.expectedReleasedRevisionId) !== idOf(input.releasedRevisionId)) return { ok: false, code: 'stale_revision' };
  return { ok: true, reason };
}
