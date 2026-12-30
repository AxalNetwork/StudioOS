/**
 * D5458 part 3 (#5458, ADP-04 of #5453) — the reviewed release of a private deal preparation: submit, review
 * (approve or request changes), reopen, publish, withdraw or archive, the separate notice and its dispatch, the
 * preview and the investor read. The rules are `dealReleasePolicy.ts` (the owner's policy, version 2); this file
 * reads and writes D1 around them. The contract is `documentation/architecture/decisions/D5458-p3.md`.
 *
 * ONE REVIEW RECORD. Every submit, change request, approval and reopen is one append-only row in
 * `deal_preparation_reviews`, bound to the exact revision, its content and manifest digests, its audience and the
 * policy version. The preparation's pointers say where it stands; the Approvals inbox lane `deal_reviews` counts the
 * same rows and lists the same decisions. Nothing else decides.
 *
 * ONE BATCH PER ACTION. The operation row comes first and is conditional on the preparation exactly as the checks
 * read it (state, pointers and lock). Every later statement runs only while that operation row exists, so a stale
 * or concurrent action writes nothing at all, and an audit, release or intent failure undoes the whole action. A
 * batch that throws is reconciled from the operation ledger, never reported as "nothing happened" when unknown.
 *
 * PUBLISH re-checks everything at the final write: the Super Admin who did not write the revision, the approval of
 * this exact revision, content, manifest and audience under this policy version, a reviewer who still holds admin
 * authority, the issuer pair, and D5457 readiness evaluated now. It allocates or updates the `deals` row, records
 * the release, supersedes the previous one, invites the people it names (part 9) and moves the pointers in the same
 * batch. It notifies nobody.
 *
 * NOTICES are a separate press (one durable intent per recipient, keyed by `noticeIntentKey`) and a separate
 * dispatch that re-checks eligibility, sends after the commit, and records only what the provider answered.
 */
import type { Env, User } from '../types';
import { adminAuditStatement } from './adminAudit';
import { ensureAdminAuditLogTable } from '../routes/admin';
import { notify } from './notify';
import {
  deploymentScope, issuerDrift, project, resolveIssuerPair, type PreparationCapability, type ProjectionName,
} from './dealPreparation';
import { OPERATION_KEY, sqlTime } from './dealDraftStore';
import { crossFieldErrors, validateChanges } from './dealDraftValidation';
import { candidateDigest, canonicalJson, parseManifest, sha256Hex, type Manifest, type ReleaseAudience } from './dealPackageManifest';
import { investorManifestView, readRecipientFacts, resolveManifestSources, type RecipientFacts } from './dealPackageSources';
import { readPackageReadiness, type ReadinessInput } from './dealPackageReadiness';
import {
  OWNER_RELEASE_POLICY, approvalDecision, bindApproval, endDecision, noticeDecision, previewProjection, publishDecision,
  readerProjection, type PreviewAudience, type ReleaseIdentity, type ReleasePolicy,
} from './dealReleasePolicy';

export type ReleaseDeps = {
  /** The caller's capabilities on this preparation, from `preparationCapabilities`. */
  capabilities: ReadonlySet<PreparationCapability>;
  now: () => Date;
  /** Whether the caller's admin writes are frozen (D135), passed through to the readiness read. */
  writesFrozen?: boolean;
  /** The release policy. Defaults to the owner's; `null` is "no policy recorded" and refuses review and release. */
  policy?: ReleasePolicy | null;
  newUid?: () => string;
};

export type Refusal = { ok: false; status: number; code: string; extra?: Record<string, unknown> };
const refuse = (status: number, code: string, extra?: Record<string, unknown>): Refusal => ({ ok: false, status, code, ...(extra ? { extra } : {}) });

const policyOf = (deps: ReleaseDeps) => (deps.policy === undefined ? OWNER_RELEASE_POLICY : deps.policy);
const REASON_MAX = 2000;
const reasonOf = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

type ReleaseAction = 'submit' | 'request_changes' | 'approve' | 'reopen' | 'publish' | 'withdraw' | 'archive' | 'notice';

// ---------------------------------------------------------------------------------------------------------------
// Reads shared by every action
// ---------------------------------------------------------------------------------------------------------------

async function readPreparation(env: Env, uid: string) {
  return env.DB.prepare(`SELECT id, uid, scope_code, company_id, project_id, deal_id, origin, preparation_state, publication_state,
  working_revision_id, submitted_revision_id, approved_revision_id, released_revision_id, lock_version, updated_at
    FROM deal_preparations WHERE uid = ? AND scope_code = ?`).bind(uid, deploymentScope(env)).first<any>();
}

async function readRevisionById(env: Env, prepId: number, id: unknown) {
  if (id == null) return null;
  return env.DB.prepare(`SELECT id, uid, revision_no, company_id, project_id, content_json, content_sha256, created_by_user_id
    FROM deal_preparation_revisions WHERE id = ? AND preparation_id = ?`).bind(Number(id), prepId).first<any>();
}

async function readRevisionByUid(env: Env, prepId: number, uid: unknown) {
  if (typeof uid !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(uid)) return null;
  return env.DB.prepare(`SELECT id, uid, revision_no, company_id, project_id, content_json, content_sha256, created_by_user_id
    FROM deal_preparation_revisions WHERE uid = ? AND preparation_id = ?`).bind(uid, prepId).first<any>();
}

const parseContent = (json: unknown): Record<string, unknown> => {
  try { const v = JSON.parse(String(json ?? '{}')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
};

/** The release identity a revision would carry: its content digest, its manifest's digest and its audience. */
async function identityOf(prep: any, rev: any): Promise<{ ok: true; identity: ReleaseIdentity; manifest: Manifest; content: Record<string, unknown> } | Refusal> {
  const content = parseContent(rev.content_json);
  const parsed = parseManifest(content);
  if (!parsed.ok) return refuse(422, 'manifest_invalid', { reason: parsed.code });
  if (!parsed.manifest.audience) return refuse(422, 'audience_required');
  return {
    ok: true, manifest: parsed.manifest, content,
    identity: {
      deal_preparation_id: Number(prep.id), revision_id: Number(rev.id), content_digest: String(rev.content_sha256),
      manifest_digest: await sha256Hex(canonicalJson(parsed.manifest)), audience: parsed.manifest.audience.audience,
    },
  };
}

async function readOperation(env: Env, actorId: number, action: ReleaseAction, target: string, key: string) {
  return env.DB.prepare(`SELECT payload_sha256, outcome_json FROM deal_release_operations
    WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?`)
    .bind(deploymentScope(env), actorId, action, target, key).first<{ payload_sha256: string; outcome_json: string }>();
}

function replayOf(op: { payload_sha256: string; outcome_json: string }, digest: string) {
  if (op.payload_sha256 !== digest) return refuse(409, 'operation_key_reused');
  return { ok: true as const, replayed: true, ...JSON.parse(op.outcome_json) };
}

/**
 * The binds of the guard every statement after the operation row carries, written out in each statement as
 * `EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND
 * target_uid = ? AND op_key = ?)`: it runs only while this action's operation row exists, which the first statement
 * inserted only if the preparation was exactly as read. Every query here is literal text; nothing is interpolated.
 */
function opGuard(env: Env, actorId: number, action: ReleaseAction, uid: string, key: string) {
  return { binds: [deploymentScope(env), actorId, action, uid, key] as unknown[] };
}

/** What the operation row requires of the preparation, one literal condition per kind of action. */
type OpCondition = 'editable_at_lock' | 'in_review_of' | 'reviewable_of' | 'approved_at_lock' | 'live_release';

/** The operation row, inserted only if the preparation still meets `cond` (its values bound by `condBinds`). */
function operationStatement(env: Env, actorId: number, action: ReleaseAction, uid: string, key: string, digest: string,
  outcome: Record<string, unknown>, at: string, cond: OpCondition, condBinds: unknown[]) {
  const head = [deploymentScope(env), actorId, action, uid, key, digest, JSON.stringify(outcome), at, uid, deploymentScope(env)];
  switch (cond) {
    case 'editable_at_lock':
      return env.DB.prepare(`INSERT INTO deal_release_operations (scope_code, actor_user_id, action, target_uid, op_key, payload_sha256, outcome_json, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM deal_preparations WHERE uid = ? AND scope_code = ?
          AND lock_version = ? AND working_revision_id = ? AND preparation_state IN ('draft', 'changes_requested')`).bind(...head, ...condBinds);
    case 'in_review_of':
      return env.DB.prepare(`INSERT INTO deal_release_operations (scope_code, actor_user_id, action, target_uid, op_key, payload_sha256, outcome_json, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM deal_preparations WHERE uid = ? AND scope_code = ?
          AND preparation_state = 'in_review' AND submitted_revision_id = ?`).bind(...head, ...condBinds);
    case 'reviewable_of':
      return env.DB.prepare(`INSERT INTO deal_release_operations (scope_code, actor_user_id, action, target_uid, op_key, payload_sha256, outcome_json, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM deal_preparations WHERE uid = ? AND scope_code = ?
          AND preparation_state IN ('in_review', 'approved') AND submitted_revision_id = ?`).bind(...head, ...condBinds);
    case 'approved_at_lock':
      return env.DB.prepare(`INSERT INTO deal_release_operations (scope_code, actor_user_id, action, target_uid, op_key, payload_sha256, outcome_json, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM deal_preparations WHERE uid = ? AND scope_code = ?
          AND preparation_state = 'approved' AND approved_revision_id = ? AND lock_version = ? AND deal_id IS ? AND released_revision_id IS ?
          AND EXISTS (SELECT 1 FROM users a JOIN super_admins s ON s.user_id = a.id WHERE a.id = ? AND a.role = 'admin' AND a.is_active = 1)
          AND EXISTS (SELECT 1 FROM users v WHERE v.id = ? AND v.role = 'admin' AND v.is_active = 1)
          AND EXISTS (SELECT 1 FROM projects j JOIN company_profiles co ON co.id = j.company_id
                WHERE j.id = ? AND j.company_id = ? AND j.deleted_at IS NULL AND co.archived_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM json_each(?) t LEFT JOIN users u ON u.id = CAST(t.value AS INTEGER) WHERE u.id IS NULL OR u.is_active <> 1)`)
        .bind(...head, ...condBinds);
    case 'live_release':
      return env.DB.prepare(`INSERT INTO deal_release_operations (scope_code, actor_user_id, action, target_uid, op_key, payload_sha256, outcome_json, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM deal_preparations WHERE uid = ? AND scope_code = ?
          AND publication_state = 'published' AND released_revision_id = ?`).bind(...head, ...condBinds);
  }
}

/** Runs the batch and reconciles: the committed outcome when the operation row exists, else the caller's verdict. */
async function commit(env: Env, stmts: any[], actorId: number, action: ReleaseAction, uid: string, key: string, digest: string,
  ifMissing: () => Promise<Refusal>) {
  let failed = false;
  try { await env.DB.batch(stmts); } catch (err) { failed = true; console.warn('[deal-release] batch failed', { action, code: 'batch_failed' }); }
  let op: Awaited<ReturnType<typeof readOperation>>;
  // The batch may have committed; without the ledger nobody can say. The same key finds out.
  try { op = await readOperation(env, actorId, action, uid, key); } catch { return refuse(503, 'action_outcome_unknown'); }
  if (op) {
    if (op.payload_sha256 !== digest) return refuse(409, 'operation_key_reused');
    return { ok: true as const, replayed: false, ...JSON.parse(op.outcome_json) };
  }
  // A batch that threw and left no operation row did not commit: it is one transaction, and the ledger row is in it.
  // Nothing changed, and a retry with the same key is safe.
  if (failed) return refuse(503, 'action_not_committed');
  return ifMissing();
}

function opKeyOf(input: { operation_key?: unknown }): string | null {
  const key = typeof input.operation_key === 'string' ? input.operation_key : '';
  return OPERATION_KEY.test(key) ? key : null;
}

const STATE_REFUSAL = (prep: any) => refuse(409, 'preparation_state_conflict', {
  preparation_state: prep?.preparation_state ?? null, publication_state: prep?.publication_state ?? null,
});

/** What a lost race reads as: the current state, never a guess. */
async function lostRace(env: Env, uid: string): Promise<Refusal> {
  const now = await readPreparation(env, uid);
  if (!now) return refuse(404, 'preparation_not_found');
  return STATE_REFUSAL(now);
}

// ---------------------------------------------------------------------------------------------------------------
// Submit, review, reopen
// ---------------------------------------------------------------------------------------------------------------

export type SubmitInput = { expected_revision: unknown; operation_key: unknown };

/**
 * Submits the working revision for review. The revision must carry a valid manifest with an audience (the review
 * is of an exact release), the issuer pair must still hold, and `expected_revision` must be the lock the author saw.
 */
export async function submitForReview(env: Env, actor: User, uid: string, input: SubmitInput, deps: ReleaseDeps) {
  if (!deps.capabilities.has('submit')) return refuse(403, 'preparation_submit_not_permitted');
  const key = opKeyOf(input);
  if (!key) return refuse(400, 'invalid_operation_key');
  const expected = Number(input.expected_revision);
  if (input.expected_revision == null || !Number.isSafeInteger(expected) || expected < 0) return refuse(428, 'expected_revision_required');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const actorId = Number(actor.id);
  const digest = await sha256Hex(canonicalJson({ action: 'submit', uid, expected }));
  const prior = await readOperation(env, actorId, 'submit', uid, key);
  if (prior) return replayOf(prior, digest);
  if (prep.preparation_state !== 'draft' && prep.preparation_state !== 'changes_requested') return STATE_REFUSAL(prep);
  if (Number(prep.lock_version) !== expected) return refuse(409, 'revision_conflict', { revision: Number(prep.lock_version) });
  const rev = await readRevisionById(env, Number(prep.id), prep.working_revision_id);
  if (!rev) return refuse(409, 'no_working_revision');
  if (prep.released_revision_id != null && Number(prep.released_revision_id) === Number(rev.id)) return refuse(409, 'revision_already_released');
  const id = await identityOf(prep, rev);
  if (!id.ok) return id;
  const issuer = await resolveIssuerPair(env, { company_id: prep.company_id, project_id: prep.project_id });
  if (!issuer.ok) return refuse(409, 'issuer_reconciliation_required', { reason: issuer.code });

  const at = sqlTime(deps.now());
  const outcome = { action: 'submit', preparation_uid: uid, revision_uid: String(rev.uid), revision_no: Number(rev.revision_no), revision: expected + 1, at };
  const g = opGuard(env, actorId, 'submit', uid, key);
  await ensureAdminAuditLogTable(env);
  const stmts = [
    operationStatement(env, actorId, 'submit', uid, key, digest, outcome, at,
      'editable_at_lock', [expected, Number(rev.id)]),
    env.DB.prepare(`UPDATE deal_preparations SET preparation_state = 'in_review', submitted_revision_id = ?, approved_revision_id = NULL,
        lock_version = lock_version + 1, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      .bind(Number(rev.id), actorId, at, Number(prep.id), ...g.binds),
    adminAuditStatement(env, actorId, 'deal_preparation_submitted', { preparation_uid: uid, revision_no: Number(rev.revision_no) }, { onlyIfChanged: true }),
    reviewRow(env, prep, rev, id.identity, 'submit', actorId, null, policyOf(deps)?.version ?? 1, at, g),
  ];
  return commit(env, stmts, actorId, 'submit', uid, key, digest, () => lostRace(env, uid));
}

function reviewRow(env: Env, prep: any, rev: any, identity: ReleaseIdentity, action: 'submit' | 'request_changes' | 'approve' | 'reopen',
  actorId: number, reason: string | null, policyVersion: number, at: string, g: { binds: unknown[] }) {
  return env.DB.prepare(
    `INSERT INTO deal_preparation_reviews (preparation_id, revision_id, action, actor_user_id, author_user_id, reason, content_digest, manifest_digest, audience, policy_version, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`,
  ).bind(Number(prep.id), Number(rev.id), action, actorId, Number(rev.created_by_user_id), reason, identity.content_digest,
    identity.manifest_digest, identity.audience, policyVersion, at, ...g.binds);
}

export type ReviewInput = { decision: unknown; revision_uid: unknown; reason?: unknown; operation_key: unknown };

const APPROVAL_STATUS: Record<string, number> = {
  policy_missing: 403, not_admin: 403, support_session: 403, self_approval: 403, not_in_review: 409, stale_revision: 409,
};

/**
 * A reviewer's decision on the submitted revision: `approve` or `request_changes` (with a reason). The owner's
 * policy: a different admin than the revision's author, outside a support session, naming the revision they read.
 */
export async function decideReview(env: Env, actor: User, uid: string, input: ReviewInput, deps: ReleaseDeps) {
  if (!deps.capabilities.has('review')) return refuse(403, 'preparation_review_not_permitted');
  const decision = input.decision === 'approve' || input.decision === 'request_changes' ? input.decision : null;
  if (!decision) return refuse(400, 'invalid_decision');
  const key = opKeyOf(input);
  if (!key) return refuse(400, 'invalid_operation_key');
  const reason = reasonOf(input.reason);
  if (decision === 'request_changes' && !reason) return refuse(400, 'reason_required');
  if (reason.length > REASON_MAX) return refuse(400, 'reason_too_long');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const actorId = Number(actor.id);
  const digest = await sha256Hex(canonicalJson({ action: decision, uid, revision_uid: input.revision_uid ?? null, reason }));
  const prior = await readOperation(env, actorId, decision, uid, key);
  if (prior) return replayOf(prior, digest);
  const rev = await readRevisionByUid(env, Number(prep.id), input.revision_uid);
  if (!rev) return refuse(409, 'stale_revision');
  const policy = policyOf(deps);
  const verdict = approvalDecision({
    policy, actor: actor as any, authorId: rev.created_by_user_id, preparationState: prep.preparation_state,
    expectedRevisionId: rev.id, submittedRevisionId: prep.submitted_revision_id,
  });
  if (!verdict.ok) return refuse(APPROVAL_STATUS[verdict.code] ?? 409, verdict.code);
  const id = await identityOf(prep, rev);
  if (!id.ok) return id;
  if (decision === 'approve' && !bindApproval({ policy: policy!, reviewerId: actorId, authorId: rev.created_by_user_id, release: id.identity })) {
    return refuse(422, 'release_identity_invalid');
  }

  const at = sqlTime(deps.now());
  const outcome = { action: decision, preparation_uid: uid, revision_uid: String(rev.uid), revision_no: Number(rev.revision_no), at };
  const g = opGuard(env, actorId, decision, uid, key);
  await ensureAdminAuditLogTable(env);
  const nextState = decision === 'approve' ? 'approved' : 'changes_requested';
  const stmts = [
    operationStatement(env, actorId, decision, uid, key, digest, outcome, at,
      'in_review_of', [Number(rev.id)]),
    env.DB.prepare(`UPDATE deal_preparations SET preparation_state = ?, approved_revision_id = ?,
        lock_version = lock_version + 1, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      .bind(nextState, decision === 'approve' ? Number(rev.id) : null, actorId, at, Number(prep.id), ...g.binds),
    adminAuditStatement(env, actorId, decision === 'approve' ? 'deal_preparation_approved' : 'deal_preparation_changes_requested',
      { preparation_uid: uid, revision_no: Number(rev.revision_no), policy_version: policy!.version }, { onlyIfChanged: true }),
    reviewRow(env, prep, rev, id.identity, decision, actorId, reason || null, policy!.version, at, g),
  ];
  return commit(env, stmts, actorId, decision, uid, key, digest, () => lostRace(env, uid));
}

export type ReopenInput = { revision_uid: unknown; reason: unknown; operation_key: unknown };

/**
 * Takes a submitted or approved revision back to draft so it can be edited, with a reason. Any approval it held is
 * gone (the review record keeps it as history); a new submit and a new approval are needed to release.
 */
export async function reopenForEditing(env: Env, actor: User, uid: string, input: ReopenInput, deps: ReleaseDeps) {
  if (!deps.capabilities.has('edit')) return refuse(403, 'preparation_edit_not_permitted');
  const key = opKeyOf(input);
  if (!key) return refuse(400, 'invalid_operation_key');
  const reason = reasonOf(input.reason);
  if (!reason) return refuse(400, 'reason_required');
  if (reason.length > REASON_MAX) return refuse(400, 'reason_too_long');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const actorId = Number(actor.id);
  const digest = await sha256Hex(canonicalJson({ action: 'reopen', uid, revision_uid: input.revision_uid ?? null, reason }));
  const prior = await readOperation(env, actorId, 'reopen', uid, key);
  if (prior) return replayOf(prior, digest);
  if (prep.preparation_state !== 'in_review' && prep.preparation_state !== 'approved') return STATE_REFUSAL(prep);
  const rev = await readRevisionByUid(env, Number(prep.id), input.revision_uid);
  if (!rev || Number(rev.id) !== Number(prep.submitted_revision_id)) return refuse(409, 'stale_revision');
  const id = await identityOf(prep, rev);
  if (!id.ok) return id;
  const at = sqlTime(deps.now());
  const outcome = { action: 'reopen', preparation_uid: uid, revision_uid: String(rev.uid), revision_no: Number(rev.revision_no), at };
  const g = opGuard(env, actorId, 'reopen', uid, key);
  await ensureAdminAuditLogTable(env);
  const stmts = [
    operationStatement(env, actorId, 'reopen', uid, key, digest, outcome, at,
      'reviewable_of', [Number(rev.id)]),
    env.DB.prepare(`UPDATE deal_preparations SET preparation_state = 'draft', approved_revision_id = NULL,
        lock_version = lock_version + 1, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      .bind(actorId, at, Number(prep.id), ...g.binds),
    adminAuditStatement(env, actorId, 'deal_preparation_reopened', { preparation_uid: uid, revision_no: Number(rev.revision_no) }, { onlyIfChanged: true }),
    reviewRow(env, prep, rev, id.identity, 'reopen', actorId, reason, policyOf(deps)?.version ?? 1, at, g),
  ];
  return commit(env, stmts, actorId, 'reopen', uid, key, digest, () => lostRace(env, uid));
}

// ---------------------------------------------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------------------------------------------

export type PublishInput = { revision_uid: unknown; operation_key: unknown };

const PUBLISH_STATUS: Record<string, number> = {
  policy_missing: 403, not_super_admin: 403, support_session: 403, self_publish: 403, self_approval: 403,
};

/** D5456's typed-terms validation of a revision's content, as the readiness `terms` fact. */
function typedTermsFact(content: Record<string, unknown>): ReadinessInput['dependencies']['terms'] {
  const { audience_manifest: _a, ...editable } = content;
  const { values, errors } = validateChanges(editable);
  const ok = Object.keys(errors).length === 0 && Object.keys(crossFieldErrors(values)).length === 0;
  return { state: 'recorded', ok, version: 'd5456' };
}

/**
 * The editorial columns a release writes to its deal, in the order the literal INSERT and UPDATE below name them.
 * The same set as D5454's `EDITORIAL_DEAL_COLUMNS`; `deal_release_5458.test.ts` holds the two equal.
 */
export const RELEASE_EDITORIAL_COLUMNS = [
  'amount', 'target_raise', 'minimum_check', 'valuation_cap', 'carry_pct', 'management_fee_pct',
  'instrument', 'spv_jurisdiction', 'closing_deadline', 'website', 'description',
] as const;

/** The editorial values from the released revision. `amount` is the target raise. */
function editorialValues(content: Record<string, unknown>): Record<(typeof RELEASE_EDITORIAL_COLUMNS)[number], unknown> {
  const pick = (k: string) => (content[k] === undefined ? null : content[k]);
  const out = {} as Record<(typeof RELEASE_EDITORIAL_COLUMNS)[number], unknown>;
  for (const col of RELEASE_EDITORIAL_COLUMNS) out[col] = col === 'amount' ? pick('target_raise') : pick(col);
  return out;
}

/** The audiences that name their people. `marketplace_teaser` names nobody. */
const NAMES_RECIPIENTS: ReadonlySet<string> = new Set<ReleaseAudience>(['invited', 'invited_nda']);

/**
 * D5458 part 9: publishing a release to an invited audience invites its recipients, in the same batch. An invitation is
 * what the deal page asks for (`dealAudience`), so without one a named recipient could not open the release.
 *
 * The first statement takes back what an earlier release of this preparation gave to somebody the new one leaves out:
 * an invitation that carries that release's time and publisher, that nobody has answered, and that has no commitment.
 * An invitation an admin made by hand carries neither, so it stays. The second invites everyone on the release who has
 * no invitation yet; an existing one keeps its answer. Any other audience names nobody and changes no invitation.
 * Nobody is told: the notice is a separate press.
 */
function invitationStatements(env: Env, prep: any, manifest: Manifest, actorId: number, at: string, g: { binds: unknown[] }) {
  const audience = manifest.audience;
  if (!audience || !NAMES_RECIPIENTS.has(audience.audience)) return [];
  const recipients = JSON.stringify(audience.recipients);
  return [
    env.DB.prepare(`DELETE FROM deal_invitations
        WHERE deal_id = (SELECT deal_id FROM deal_preparations WHERE id = ?) AND status = 'invited' AND responded_at IS NULL
          AND investor_user_id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
          AND EXISTS (SELECT 1 FROM deal_preparation_releases r WHERE r.preparation_id = ? AND r.published_at = deal_invitations.created_at
                AND r.published_by_user_id = deal_invitations.invited_by_user_id)
          AND NOT EXISTS (SELECT 1 FROM commitments k WHERE k.deal_id = deal_invitations.deal_id AND k.investor_user_id = deal_invitations.investor_user_id)
          AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      .bind(Number(prep.id), recipients, Number(prep.id), ...g.binds),
    env.DB.prepare(`INSERT INTO deal_invitations (deal_id, investor_user_id, invited_by_user_id, email_opt_in, status, created_at)
        SELECT p.deal_id, CAST(t.value AS INTEGER), ?, 0, 'invited', ? FROM deal_preparations p, json_each(?) t
         WHERE p.id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)
        ON CONFLICT (deal_id, investor_user_id) DO NOTHING`)
      .bind(actorId, at, recipients, Number(prep.id), ...g.binds),
  ];
}

/**
 * Publishes the approved revision. Every guard is evaluated again here, at the final write; the batch is
 * conditional on the preparation exactly as read, so a concurrent publish, review or reopen leaves this one with
 * nothing written. Publishing sends nothing (`publishNotifies` is false).
 */
export async function publishRelease(env: Env, actor: User, uid: string, input: PublishInput, deps: ReleaseDeps) {
  if (!deps.capabilities.has('publish')) return refuse(403, 'preparation_publish_not_permitted');
  const key = opKeyOf(input);
  if (!key) return refuse(400, 'invalid_operation_key');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const actorId = Number(actor.id);
  const digest = await sha256Hex(canonicalJson({ action: 'publish', uid, revision_uid: input.revision_uid ?? null }));
  const prior = await readOperation(env, actorId, 'publish', uid, key);
  if (prior) return replayOf(prior, digest);
  const rev = await readRevisionByUid(env, Number(prep.id), input.revision_uid);
  if (!rev) return refuse(409, 'approval_stale');
  const existing = await env.DB.prepare('SELECT uid FROM deal_preparation_releases WHERE preparation_id = ? AND revision_id = ?')
    .bind(Number(prep.id), Number(rev.id)).first<{ uid: string }>();
  if (existing) return refuse(409, 'revision_already_released', { release_uid: existing.uid });
  if (prep.preparation_state !== 'approved' || Number(prep.approved_revision_id) !== Number(rev.id)) {
    return refuse(409, 'no_approval', { preparation_state: prep.preparation_state });
  }
  const approval = await env.DB.prepare(
    `SELECT id, revision_id, actor_user_id, author_user_id, content_digest, manifest_digest, audience, policy_version
       FROM deal_preparation_reviews WHERE preparation_id = ? AND revision_id = ? AND action = 'approve' ORDER BY id DESC LIMIT 1`,
  ).bind(Number(prep.id), Number(rev.id)).first<any>();
  const id = await identityOf(prep, rev);
  if (!id.ok) return id;
  const reviewer = approval
    ? await env.DB.prepare('SELECT role, is_active FROM users WHERE id = ?').bind(Number(approval.actor_user_id)).first<any>()
    : null;
  const issuer = await resolveIssuerPair(env, { company_id: rev.company_id, project_id: rev.project_id });
  const drift = issuer.ok
    ? issuerDrift({ company_id: rev.company_id, project_id: rev.project_id }, { company_id: issuer.company_id })
    : (issuer.code === 'company_mismatch' ? 'moved' : 'detached');
  const policy = policyOf(deps);
  const verdict = publishDecision({
    policy, actor: actor as any,
    approval: approval ? {
      deal_preparation_id: Number(prep.id), revision_id: approval.revision_id, reviewer_id: approval.actor_user_id,
      author_id: approval.author_user_id, policy_version: approval.policy_version, content_digest: approval.content_digest,
      manifest_digest: approval.manifest_digest, audience: approval.audience,
    } : null,
    release: id.identity,
    reviewerStillAdmin: !!reviewer && String(reviewer.role) === 'admin' && Number(reviewer.is_active) === 1,
    issuerDrift: drift,
  });
  if (!verdict.ok) return refuse(PUBLISH_STATUS[verdict.code] ?? 409, verdict.code);

  // D5457 readiness of this exact candidate, evaluated now, with this approval and the typed terms as its facts.
  const candidate = await candidateDigest({
    preparation_uid: uid, revision_id: Number(rev.id), content_sha256: String(rev.content_sha256),
    company_id: Number(rev.company_id), project_id: Number(rev.project_id), manifest: id.manifest,
  });
  const readiness = await readPackageReadiness(env, actor, uid, {
    writesFrozen: !!deps.writesFrozen, pointer: 'submitted', now: deps.now().getTime(),
    dependencies: {
      terms: typedTermsFact(id.content),
      review: { state: 'recorded', ok: true, version: `d5458.v${policy!.version}`, candidate_digest: candidate },
      legal: { state: 'unavailable' }, distribution_policy: { state: 'unavailable' }, representative_authority: { state: 'unavailable' },
    },
  });
  if (!readiness.ok) return refuse(readiness.code === 'unreadable' ? 503 : 409, readiness.code === 'unreadable' ? 'readiness_unreadable' : 'release_not_ready');
  if (readiness.result.revision_id !== Number(rev.id)) return refuse(409, 'approval_stale');
  if (!readiness.result.release_ready) {
    const blocking = readiness.result.checks
      .filter((ch) => ch.level === 'blocking' && ch.state !== 'pass' && ch.state !== 'not_applicable' && ch.dimension !== 'closing_readiness')
      .map((ch) => ch.id);
    return refuse(409, 'release_not_ready', { blocking });
  }

  const at = sqlTime(deps.now());
  const newUid = deps.newUid ?? (() => crypto.randomUUID());
  const releaseUid = newUid();
  const dealUid = prep.deal_id == null ? newUid().replace(/-/g, '') : null;
  const outcome = {
    action: 'publish', preparation_uid: uid, release_uid: releaseUid, revision_uid: String(rev.uid), revision_no: Number(rev.revision_no),
    audience: id.identity.audience, at, notified: 0,
  };
  const g = opGuard(env, actorId, 'publish', uid, key);
  const editorial = editorialValues(id.content);
  const currency = typeof id.content.currency === 'string' ? id.content.currency : 'USD';
  await ensureAdminAuditLogTable(env);
  const stmts: any[] = [
    operationStatement(env, actorId, 'publish', uid, key, digest, outcome, at,
      // The people and the issuer are read again inside the write: what the checks above saw may have changed since.
      'approved_at_lock', [Number(rev.id), Number(prep.lock_version), prep.deal_id ?? null, prep.released_revision_id ?? null,
        actorId, Number(approval.actor_user_id), Number(rev.project_id), Number(rev.company_id), JSON.stringify(id.manifest.audience?.recipients ?? [])]),
  ];
  if (dealUid) {
    stmts.push(env.DB.prepare(
      `INSERT INTO deals (uid, project_id, status, source, currency, amount, target_raise, minimum_check, valuation_cap, carry_pct,
         management_fee_pct, instrument, spv_jurisdiction, closing_deadline, website, description, created_at, updated_at)
       SELECT ?, ?, 'active', 'deal_preparation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`,
    ).bind(dealUid, Number(rev.project_id), currency, ...RELEASE_EDITORIAL_COLUMNS.map((c) => editorial[c]), at, at, ...g.binds));
  }
  stmts.push(
    // The pointers, the deal and the publication state move together (CHECKs dp_private_owns_no_deal and
    // dp_release_has_deal). The preparation goes back to draft so the next revision can be written while this one is live.
    env.DB.prepare(`UPDATE deal_preparations SET deal_id = COALESCE(deal_id, (SELECT id FROM deals WHERE uid = ?)),
        released_revision_id = ?, publication_state = 'published', preparation_state = 'draft', submitted_revision_id = NULL,
        approved_revision_id = NULL, released_at = ?, withdrawn_at = NULL, archived_at = NULL,
        lock_version = lock_version + 1, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      .bind(dealUid, Number(rev.id), at, actorId, at, Number(prep.id), ...g.binds),
    env.DB.prepare(`UPDATE deal_preparation_releases SET state = 'superseded', ended_at = ?, ended_by_user_id = ?
        WHERE preparation_id = ? AND state = 'published' AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`).bind(at, actorId, Number(prep.id), ...g.binds),
    env.DB.prepare(
      `INSERT INTO deal_preparation_releases (uid, preparation_id, revision_id, deal_id, approval_review_id, published_by_user_id,
         content_digest, manifest_digest, audience, policy_version, state, published_at)
       SELECT ?, p.id, ?, p.deal_id, ?, ?, ?, ?, ?, ?, 'published', ? FROM deal_preparations p WHERE p.id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`,
    ).bind(releaseUid, Number(rev.id), Number(approval.id), actorId, id.identity.content_digest, id.identity.manifest_digest,
      id.identity.audience, policy!.version, at, Number(prep.id), ...g.binds),
    adminAuditStatement(env, actorId, 'deal_preparation_published', {
      preparation_uid: uid, release_uid: releaseUid, revision_no: Number(rev.revision_no), audience: id.identity.audience, policy_version: policy!.version,
    }, { onlyIfChanged: true }),
    // The editorial terms only: never the status, a commitment, a signature or a paid amount.
    env.DB.prepare(`UPDATE deals SET amount = ?, target_raise = ?, minimum_check = ?, valuation_cap = ?, carry_pct = ?,
        management_fee_pct = ?, instrument = ?, spv_jurisdiction = ?, closing_deadline = ?, website = ?, description = ?,
        currency = ?, updated_at = ?
        WHERE id = (SELECT deal_id FROM deal_preparations WHERE id = ?) AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      .bind(...RELEASE_EDITORIAL_COLUMNS.map((c) => editorial[c]), currency, at, Number(prep.id), ...g.binds),
    ...invitationStatements(env, prep, id.manifest, actorId, at, g),
  );
  return commit(env, stmts, actorId, 'publish', uid, key, digest, async () => {
    const now = await readPreparation(env, uid);
    if (!now) return refuse(404, 'preparation_not_found');
    const released = await env.DB.prepare('SELECT uid FROM deal_preparation_releases WHERE preparation_id = ? AND revision_id = ?')
      .bind(Number(prep.id), Number(rev.id)).first<{ uid: string }>();
    if (released) return refuse(409, 'revision_already_released', { release_uid: released.uid });
    // The preparation is as it was read, so the write refused on a person or the issuer. Publishing again says which.
    if (Number(now.lock_version) === Number(prep.lock_version)) return refuse(409, 'release_not_ready', { blocking: ['changed_while_publishing'] });
    return STATE_REFUSAL(now);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Withdraw and archive
// ---------------------------------------------------------------------------------------------------------------

export type EndInput = { action: unknown; release_uid: unknown; reason: unknown; operation_key: unknown };

const END_STATUS: Record<string, number> = { policy_missing: 403, not_super_admin: 403, support_session: 403, reason_required: 400 };

/**
 * Withdraws or archives the live release: a Super Admin, the release they saw, a reason, one audit row. Discovery
 * stops (D5454 `unlisted_released`); commitments, signed documents and the release row itself are kept. An ended
 * release never changes state again (trigger `deal_preparation_releases_forward_only`).
 */
export async function endRelease(env: Env, actor: User, uid: string, input: EndInput, deps: ReleaseDeps) {
  if (!deps.capabilities.has('withdraw')) return refuse(403, 'preparation_withdraw_not_permitted');
  const action = input.action === 'withdraw' || input.action === 'archive' ? input.action : null;
  if (!action) return refuse(400, 'invalid_end_action');
  const key = opKeyOf(input);
  if (!key) return refuse(400, 'invalid_operation_key');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const actorId = Number(actor.id);
  const reason = reasonOf(input.reason);
  const digest = await sha256Hex(canonicalJson({ action, uid, release_uid: input.release_uid ?? null, reason }));
  const prior = await readOperation(env, actorId, action, uid, key);
  if (prior) return replayOf(prior, digest);
  const release = typeof input.release_uid === 'string'
    ? await env.DB.prepare('SELECT id, uid, revision_id, state FROM deal_preparation_releases WHERE uid = ? AND preparation_id = ?')
      .bind(input.release_uid, Number(prep.id)).first<any>()
    : null;
  const verdict = endDecision({
    policy: policyOf(deps), actor: actor as any, publicationState: prep.publication_state,
    expectedReleasedRevisionId: release?.state === 'published' ? release.revision_id : null, releasedRevisionId: prep.released_revision_id,
    reason,
  });
  if (!verdict.ok) return refuse(END_STATUS[verdict.code] ?? 409, verdict.code);
  const at = sqlTime(deps.now());
  const ended = action === 'withdraw' ? 'withdrawn' : 'archived';
  const outcome = { action, preparation_uid: uid, release_uid: String(release.uid), state: ended, at };
  const g = opGuard(env, actorId, action, uid, key);
  await ensureAdminAuditLogTable(env);
  const stmts = [
    operationStatement(env, actorId, action, uid, key, digest, outcome, at,
      'live_release', [Number(release.revision_id)]),
    env.DB.prepare(`UPDATE deal_preparation_releases SET state = ?, ended_at = ?, ended_by_user_id = ?, end_reason = ?
        WHERE id = ? AND state = 'published' AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`).bind(ended, at, actorId, verdict.reason, Number(release.id), ...g.binds),
    (action === 'withdraw'
      ? env.DB.prepare(`UPDATE deal_preparations SET publication_state = ?, withdrawn_at = ?,
          lock_version = lock_version + 1, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`)
      : env.DB.prepare(`UPDATE deal_preparations SET publication_state = ?, archived_at = ?,
          lock_version = lock_version + 1, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`))
      .bind(ended, at, actorId, at, Number(prep.id), ...g.binds),
    adminAuditStatement(env, actorId, action === 'withdraw' ? 'deal_release_withdrawn' : 'deal_release_archived',
      { preparation_uid: uid, release_uid: String(release.uid), reason: verdict.reason }, { onlyIfChanged: true }),
  ];
  return commit(env, stmts, actorId, action, uid, key, digest, () => lostRace(env, uid));
}

// ---------------------------------------------------------------------------------------------------------------
// Notice: a separate press, then a dispatch
// ---------------------------------------------------------------------------------------------------------------

export type NoticeInput = { recipients: unknown; operation_key: unknown };

/** The live release of a preparation and its audience recipients, or null. */
async function liveRelease(env: Env, prepId: number) {
  return env.DB.prepare(`SELECT id, uid, revision_id, deal_id, audience, state FROM deal_preparation_releases
    WHERE preparation_id = ? AND state = 'published' LIMIT 1`).bind(prepId).first<any>();
}

/**
 * Records one durable notice intent per recipient for the live release. Recipients must be in the release's own
 * audience: a notice is never a way to widen it. Nothing is sent here.
 */
export async function pressNotice(env: Env, actor: User, uid: string, input: NoticeInput, deps: ReleaseDeps) {
  if (!deps.capabilities.has('publish')) return refuse(403, 'preparation_notice_not_permitted');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const release = await liveRelease(env, Number(prep.id));
  const list = Array.isArray(input.recipients) ? input.recipients : [];
  const verdict = noticeDecision({
    actor: actor as any, publicationState: release ? prep.publication_state : 'unreleased',
    releaseRevisionId: release?.revision_id, operationKey: input.operation_key, recipients: list,
  });
  if (!verdict.ok) return refuse(verdict.code === 'not_admin' || verdict.code === 'support_session' ? 403 : verdict.code === 'not_published' ? 409 : 400, verdict.code);
  const key = String(input.operation_key);
  const actorId = Number(actor.id);
  const digest = await sha256Hex(canonicalJson({ action: 'notice', uid, recipients: verdict.intent.recipients }));
  const prior = await readOperation(env, actorId, 'notice', uid, key);
  if (prior) return replayOf(prior, digest);
  const live = release!;
  const rev = await readRevisionById(env, Number(prep.id), live.revision_id);
  const manifest = rev ? parseManifest(parseContent(rev.content_json)) : null;
  const audience = manifest?.ok ? manifest.manifest.audience?.recipients ?? [] : [];
  const outside = verdict.intent.recipients.filter((r) => !audience.includes(r));
  if (outside.length) return refuse(422, 'recipient_not_in_audience', { recipients: outside });
  const at = sqlTime(deps.now());
  const outcome = { action: 'notice', preparation_uid: uid, release_uid: String(live.uid), intent_key: verdict.intent.key, recipients: verdict.intent.recipients, at };
  const g = opGuard(env, actorId, 'notice', uid, key);
  await ensureAdminAuditLogTable(env);
  const stmts: any[] = [
    operationStatement(env, actorId, 'notice', uid, key, digest, outcome, at,
      'live_release', [Number(live.revision_id)]),
    adminAuditStatement(env, actorId, 'deal_release_notice_pressed',
      { preparation_uid: uid, release_uid: String(live.uid), recipients: verdict.intent.recipients.length }, { onlyIfChanged: true }),
    ...verdict.intent.recipients.map((r) => env.DB.prepare(
      `INSERT INTO deal_release_notice_intents (intent_key, release_id, recipient_user_id, pressed_by_user_id, state, created_at, updated_at)
       SELECT ?, ?, ?, ?, 'queued', ?, ? WHERE EXISTS (SELECT 1 FROM deal_release_operations WHERE scope_code = ? AND actor_user_id = ? AND action = ? AND target_uid = ? AND op_key = ?)`,
    ).bind(verdict.intent.key, Number(live.id), r, actorId, at, at, ...g.binds)),
  ];
  return commit(env, stmts, actorId, 'notice', uid, key, digest, () => lostRace(env, uid));
}

/** One delivery: the provider's id when it accepted, null when it refused. A throw is an unknown outcome. */
export type NoticeSender = (env: Env, n: { userId: number; dealId: number }) => Promise<number | string | null>;

/** The notice itself: no terms, no evidence, no other investor. The link is the deal, which enforces access on open. */
export const defaultNoticeSender: NoticeSender = (env, n) => notify(env, {
  userId: n.userId, type: 'deal_release_notice', category: 'deals', title: 'A deal has been shared with you',
  body: 'Open it on StudioOS to see what your access allows.', link: `/deals/${n.dealId}`,
});

export type DispatchInput = { retry_unknown?: unknown };

/**
 * Sends the queued and failed intents of the live release (and, only when asked, the unknown ones, whose earlier
 * attempt may have arrived). Each recipient's eligibility is read again first; one who no longer qualifies is
 * `skipped` with the reason. A row is claimed before its send, so two dispatches never send it twice at once.
 * Publication is never re-run.
 */
export async function dispatchNotices(env: Env, actor: User, uid: string, input: DispatchInput, deps: ReleaseDeps & { send?: NoticeSender }) {
  if (!deps.capabilities.has('publish')) return refuse(403, 'preparation_notice_not_permitted');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const states = input.retry_unknown === true ? ['queued', 'failed', 'unknown'] : ['queued', 'failed'];
  const rows = (await env.DB.prepare(
    `SELECT i.id, i.recipient_user_id, i.state, i.attempts, r.state AS release_state, r.audience, r.deal_id
       FROM deal_release_notice_intents i JOIN deal_preparation_releases r ON r.id = i.release_id
      WHERE r.preparation_id = ? AND i.state IN (SELECT value FROM json_each(?)) ORDER BY i.id LIMIT 100`,
  ).bind(Number(prep.id), JSON.stringify(states)).all<any>()).results || [];
  const facts = rows.length
    ? await readRecipientFacts(env, Number(prep.project_id), [...new Set(rows.map((r) => Number(r.recipient_user_id)))])
    : [];
  const factOf = new Map(facts.map((f) => [f.user_id, f]));
  const send = deps.send ?? defaultNoticeSender;
  const results: Array<{ recipient_user_id: number; state: string; reason?: string }> = [];
  for (const row of rows) {
    const at = sqlTime(deps.now());
    const fact = factOf.get(Number(row.recipient_user_id));
    // An unreadable eligibility is left as it was: neither sent nor skipped on a guess.
    if (row.release_state === 'published' && (!fact || fact.state === 'unreadable')) {
      results.push({ recipient_user_id: Number(row.recipient_user_id), state: row.state, reason: 'eligibility_unreadable' });
      continue;
    }
    let skip: string | null = null;
    if (row.release_state !== 'published') skip = 'release_ended';
    else if (fact!.state !== 'recorded') skip = 'recipient_ineligible';
    else if (!readerProjection({ audience: row.audience, relationship: fact!.committed ? 'committed' : 'invited', nda: fact!.nda_signed ? 'in_force' : 'none' })) skip = 'audience_excludes';
    const claim = await env.DB.prepare(`UPDATE deal_release_notice_intents SET state = ?, skip_reason = ?, attempts = attempts + ?, updated_at = ?
        WHERE id = ? AND state = ? AND attempts = ?`)
      .bind(skip ? 'skipped' : 'unknown', skip, skip ? 0 : 1, at, Number(row.id), row.state, Number(row.attempts)).run();
    if (!Number((claim as any)?.meta?.changes ?? 0)) continue;
    if (skip) { results.push({ recipient_user_id: Number(row.recipient_user_id), state: 'skipped', reason: skip }); continue; }
    // Claimed as `unknown`: if this worker dies mid-send, the row says so rather than "queued" or "accepted".
    let ref: number | string | null = null;
    let outcome: 'accepted' | 'failed' | 'unknown';
    try {
      ref = await send(env, { userId: Number(row.recipient_user_id), dealId: Number(row.deal_id) });
      outcome = ref != null && ref !== '' ? 'accepted' : 'failed';
    } catch {
      outcome = 'unknown';
    }
    if (outcome !== 'unknown') {
      await env.DB.prepare(`UPDATE deal_release_notice_intents SET state = ?, provider_ref = ?, updated_at = ? WHERE id = ? AND state = 'unknown'`)
        .bind(outcome, outcome === 'accepted' ? String(ref) : null, sqlTime(deps.now()), Number(row.id)).run();
    }
    results.push({ recipient_user_id: Number(row.recipient_user_id), state: outcome });
  }
  return { ok: true as const, results, deliveries: await readDeliveries(env, Number(prep.id)) };
}

/** Each recipient's delivery state for the preparation's releases, newest intent first. */
export async function readDeliveries(env: Env, prepId: number) {
  const rows = (await env.DB.prepare(
    `SELECT r.uid AS release_uid, i.intent_key, i.recipient_user_id, i.state, i.skip_reason, i.attempts, i.updated_at,
            CASE WHEN i.provider_ref IS NULL THEN 0 ELSE 1 END AS has_provider_ref
       FROM deal_release_notice_intents i JOIN deal_preparation_releases r ON r.id = i.release_id
      WHERE r.preparation_id = ? ORDER BY i.id DESC LIMIT 200`,
  ).bind(prepId).all<any>()).results || [];
  return rows.map((r) => ({ ...r, has_provider_ref: Number(r.has_provider_ref) === 1 }));
}

// ---------------------------------------------------------------------------------------------------------------
// Reads: the review history, the preview and the investor's view, through one projection
// ---------------------------------------------------------------------------------------------------------------

/** The review record of one preparation, newest first. Reasons stay internal: this is an admin read. */
export async function readReviewHistory(env: Env, uid: string, deps: Pick<ReleaseDeps, 'capabilities'>) {
  if (!deps.capabilities.has('read')) return null;
  const prep = await readPreparation(env, uid);
  if (!prep) return null;
  const rows = (await env.DB.prepare(
    `SELECT v.id, v.action, v.reason, v.audience, v.policy_version, v.created_at, r.uid AS revision_uid, r.revision_no,
            v.actor_user_id, a.name AS actor_name, v.author_user_id
       FROM deal_preparation_reviews v JOIN deal_preparation_revisions r ON r.id = v.revision_id
       LEFT JOIN users a ON a.id = v.actor_user_id
      WHERE v.preparation_id = ? ORDER BY v.id DESC LIMIT 200`,
  ).bind(Number(prep.id)).all<any>()).results || [];
  const releases = (await env.DB.prepare(
    `SELECT l.uid, l.state, l.audience, l.published_at, l.ended_at, l.end_reason, r.uid AS revision_uid, r.revision_no
       FROM deal_preparation_releases l JOIN deal_preparation_revisions r ON r.id = l.revision_id
      WHERE l.preparation_id = ? ORDER BY l.id DESC LIMIT 50`,
  ).bind(Number(prep.id)).all<any>()).results || [];
  return { preparation_state: prep.preparation_state, publication_state: prep.publication_state, reviews: rows, releases, deliveries: await readDeliveries(env, Number(prep.id)) };
}

/**
 * The one serializer for an audience view of a revision: D5454's `project` over the release as it would be (or is)
 * listed, with the reader's own evidence view for `investor`. The preview and the investor read both call this, so
 * what an admin previews for an audience is what that reader is served.
 */
async function audienceView(env: Env, prep: any, rev: any, name: ProjectionName, audience: ReleaseAudience, facts: RecipientFacts, now: number) {
  const content = parseContent(rev.content_json);
  const asListed = { ...prep, publication_state: 'published', released_revision_id: Number(rev.id) };
  let evidence;
  if (name === 'investor') {
    const parsed = parseManifest(content);
    const resolved = await resolveManifestSources(env, Number(rev.project_id), parsed.ok ? parsed.manifest.items : [], now);
    evidence = investorManifestView(resolved, audience, facts, now);
  }
  return project(name, asListed, { id: rev.id, content }, evidence);
}

/** The synthetic reader each preview audience stands for. No real investor is read or impersonated. */
const SYNTHETIC_READER: Record<PreviewAudience, RecipientFacts> = {
  not_eligible: { user_id: 0, state: 'not_found', nda_signed: false, committed: false },
  eligible_teaser: { user_id: 0, state: 'recorded', nda_signed: false, committed: false },
  invited_without_nda: { user_id: 0, state: 'recorded', nda_signed: false, committed: false },
  nda_authorised: { user_id: 0, state: 'recorded', nda_signed: true, committed: false },
};

/**
 * A side-effect-free preview of what a synthetic audience would be served, for the live release (`which: 'live'`)
 * or the candidate under review (`which: 'candidate'`, the submitted or approved revision). Labelled simulated, and
 * which revision it is, so a candidate r2 and a live r1 are never confused.
 */
export async function previewRelease(env: Env, uid: string, input: { audience: unknown; which?: unknown }, deps: Pick<ReleaseDeps, 'capabilities' | 'now'>) {
  if (!deps.capabilities.has('read')) return refuse(403, 'not_permitted');
  const audience = (['not_eligible', 'eligible_teaser', 'invited_without_nda', 'nda_authorised'] as const).find((a) => a === input.audience);
  if (!audience) return refuse(400, 'invalid_preview_audience');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const which = input.which === 'candidate' ? 'candidate' : 'live';
  const revId = which === 'live'
    ? (prep.publication_state === 'published' ? prep.released_revision_id : null)
    : (prep.approved_revision_id ?? prep.submitted_revision_id);
  const rev = await readRevisionById(env, Number(prep.id), revId);
  if (!rev) return refuse(404, which === 'live' ? 'no_live_release' : 'no_candidate');
  const parsed = parseManifest(parseContent(rev.content_json));
  const releaseAudience = parsed.ok ? parsed.manifest.audience?.audience ?? null : null;
  const name = previewProjection(audience);
  const view = name && releaseAudience && !(releaseAudience === 'marketplace_teaser' && audience !== 'eligible_teaser')
    ? await audienceView(env, prep, rev, name, releaseAudience, SYNTHETIC_READER[audience], deps.now().getTime())
    : null;
  return {
    ok: true as const, simulated: true, which, audience, release_audience: releaseAudience, projection: view ? name : null,
    revision_uid: String(rev.uid), revision_no: Number(rev.revision_no), view,
  };
}

/**
 * What one investor is served for a deal, decided on this retrieval: only a live release, only to a reader its
 * audience names (or who already committed), with the full package only while their NDA is in force. Anyone else
 * reads `not_found`, exactly as for a deal that does not exist. An unreadable fact is `unreadable`, never empty.
 */
export async function readReleaseForReader(env: Env, reader: User | null | undefined, dealId: number, now: number = Date.now()) {
  if (!reader || !Number.isSafeInteger(Number(reader.id)) || !Number.isSafeInteger(dealId) || dealId <= 0) return { ok: false as const, code: 'not_found' };
  const prep = await env.DB.prepare(`SELECT id, uid, scope_code, company_id, project_id, deal_id, origin, preparation_state, publication_state,
      working_revision_id, submitted_revision_id, approved_revision_id, released_revision_id, lock_version, updated_at
      FROM deal_preparations WHERE deal_id = ? AND scope_code = ? AND publication_state = 'published'`).bind(dealId, deploymentScope(env)).first<any>();
  if (!prep) return { ok: false as const, code: 'not_found' };
  const release = await liveRelease(env, Number(prep.id));
  if (!release || Number(release.revision_id) !== Number(prep.released_revision_id)) return { ok: false as const, code: 'not_found' };
  const rev = await readRevisionById(env, Number(prep.id), release.revision_id);
  if (!rev) return { ok: false as const, code: 'not_found' };
  const parsed = parseManifest(parseContent(rev.content_json));
  const recipients = parsed.ok ? parsed.manifest.audience?.recipients ?? [] : [];
  const [fact] = await readRecipientFacts(env, Number(prep.project_id), [Number(reader.id)]);
  if (!fact || fact.state === 'unreadable') return { ok: false as const, code: 'unreadable' };
  if (fact.state !== 'recorded') return { ok: false as const, code: 'not_found' };
  const relationship = fact.committed ? 'committed' : recipients.includes(Number(reader.id)) ? 'invited' : 'none';
  const name = readerProjection({ audience: release.audience, relationship, nda: fact.nda_signed ? 'in_force' : 'none' });
  if (!name) return { ok: false as const, code: 'not_found' };
  const view = await audienceView(env, prep, rev, name, release.audience, fact, now);
  if (!view) return { ok: false as const, code: 'not_found' };
  return { ok: true as const, projection: name, release_uid: String(release.uid), view };
}
