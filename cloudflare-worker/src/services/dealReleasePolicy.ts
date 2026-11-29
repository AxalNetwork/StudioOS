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
 */
import { isSuperAdmin } from '../auth';
import type { ProjectionName } from './dealPreparation';

/** The owner's 2026-11-16 policy. A new answer is a new version; an approval records the version it was given under. */
export const RELEASE_POLICY_VERSION = 1 as const;

export type ReleasePolicy = {
  version: number;
  /** Who approves: an admin other than the revision's author. */
  reviewer: 'distinct_admin';
  /** Who publishes: a Super Admin. */
  publisher: 'super_admin';
  /** Whether publishing sends anything by itself. The owner's answer is no. */
  publishNotifies: false;
};

export const OWNER_RELEASE_POLICY: Readonly<ReleasePolicy> = Object.freeze({
  version: RELEASE_POLICY_VERSION,
  reviewer: 'distinct_admin',
  publisher: 'super_admin',
  publishNotifies: false,
});

export type Actor = { id: unknown; role?: unknown; is_super_admin?: unknown; support_session?: unknown } | null | undefined;

export type ApprovalRefusal = 'policy_missing' | 'not_admin' | 'support_session' | 'self_approval' | 'not_in_review' | 'stale_revision';
export type PublishRefusal =
  | 'policy_missing' | 'not_super_admin' | 'support_session' | 'no_approval' | 'approval_stale'
  | 'approval_policy_superseded' | 'self_approval' | 'reviewer_revoked' | 'issuer_moved';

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

export type RecordedApproval = {
  revision_id: unknown;
  reviewer_id: unknown;
  author_id: unknown;
  policy_version: unknown;
} | null | undefined;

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
  releaseRevisionId: unknown;
  reviewerStillAdmin: boolean;
  issuerDrift: 'same' | 'moved' | 'detached';
}): { ok: true } | { ok: false; code: PublishRefusal } {
  const { policy, actor, approval } = input;
  if (!policy || policy.publisher !== 'super_admin') return { ok: false, code: 'policy_missing' };
  if (!actor || !isSuperAdmin(actor as any)) return { ok: false, code: 'not_super_admin' };
  if ((actor as any).support_session) return { ok: false, code: 'support_session' };
  if (!approval || idOf(approval.revision_id) == null) return { ok: false, code: 'no_approval' };
  if (idOf(approval.revision_id) !== idOf(input.releaseRevisionId)) return { ok: false, code: 'approval_stale' };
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
