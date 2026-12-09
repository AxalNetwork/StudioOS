/**
 * D9663 (#9663, owner answers (1) A and (2) A on #6708): what the founder flow
 * needs from the Worker to be shown and paid.
 *
 *   formationOptionsOn       the global `formation_options` row, nothing else: a
 *                            missing row is off and no user or company row is read
 *                            (D6704). The one reader of the switch.
 *   ownsFormationCase        a v2 case's founder: its venture's founder (venture
 *                            not deleted), or an editor of its company.
 *   founderAdvance           chosen → details and details → quoted, through the
 *                            case service's `transition` (the one writer of a
 *                            stage). A case already at the target is answered as it
 *                            is and moved nothing; a held, closed or moved case is
 *                            refused.
 *   caseOrder                the order routes' `case_uid`: the case must be the
 *                            caller's, open, not held, at `quoted`, with an
 *                            orderable form, and no order of it may be past
 *                            pending_payment.
 *   screenBeforeCharge       D9772: the case's `payment` sanctions screening, run
 *                            before any write and before Stripe is called. A case
 *                            it holds is never charged and waits for HQ's existing
 *                            screening decision; lists that cannot be read refuse
 *                            the charge too.
 *   linkOrderStatement       links the new order to that case, guarded on the case
 *                            still at `quoted` and the revision read, so the order
 *                            pays this case and opens no legacy one.
 *   advanceCaseOnPayment     the paid order's case moves quoted → paid.
 *
 * All SQL is fixed text with bound values.
 */
import type { Env, User } from '../types';
import { branchOf } from '../util/branch';
import { canEdit } from './companyAccess';
import { isVentureFounder } from './ventureFounder';
import { transition, type Stage } from './formationCase';
import { formGates } from './formationGates';
import { screenFormationCase } from './formationScreening';
import { IncompleteSanctionsScreeningError } from './sanctions';

/** D6704: explicit global opt-in only, fail closed; no cached default-on value, no override. */
export async function formationOptionsOn(env: Env): Promise<boolean> {
  const flag = await env.DB.prepare(
    "SELECT enabled FROM feature_flags WHERE key = 'formation_options' AND scope = 'global' AND scope_id = ''",
  ).first<{ enabled: number }>();
  return Number(flag?.enabled) === 1;
}

/** Whether a member may see the founder flow at all: HQ only (a branch studio never does), and the switch on. */
export async function formationOptionsVisible(env: Env): Promise<boolean> {
  if (branchOf(env)) return false;
  return formationOptionsOn(env);
}

export async function ownsFormationCase(env: Env, user: User, subject: { project_id: number | null; company_id: number | null }): Promise<boolean> {
  if (subject.project_id != null) return await isVentureFounder(env, user, subject.project_id)
    && !!await env.DB.prepare('SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(subject.project_id).first();
  return subject.company_id != null && canEdit(env, { id: subject.company_id }, user);
}

export type Refusal = { ok: false; status: 400 | 403 | 404 | 409 | 503; code: string; message: string };
const refusal = (status: Refusal['status'], code: string, message: string): Refusal => ({ ok: false, status, code, message });

type CaseRow = {
  id: number; uid: string; project_id: number | null; company_id: number | null; stage: string; revision: number;
  hold_reason: string | null; closed_at: string | null; form_key: string | null;
};
const CASE_SQL = `SELECT id, uid, project_id, company_id, stage, revision, hold_reason, closed_at, form_key
  FROM formation_cases WHERE uid = ? AND track = 'v2'`;

/** The founder's own steps, and the stage each one starts from. */
export const FOUNDER_STEPS: Readonly<Record<'details' | 'quoted', 'chosen' | 'details'>> = Object.freeze({ details: 'chosen', quoted: 'details' });

export type Advanced = { ok: true; stage: Stage; revision: number; moved: boolean };

/**
 * Move the caller's case one founder step. `revision` is the one the caller read. For `quoted`, `quoteUid`
 * must name a quote snapshotted on this case (`POST /api/legal/incorporation/cases/:uid/itemised-quote`)
 * and the chosen form must be orderable now.
 */
export async function founderAdvance(env: Env, user: User, caseUid: string, to: 'details' | 'quoted', body: { revision?: unknown; quote_uid?: unknown }): Promise<Advanced | Refusal> {
  const row = await env.DB.prepare(CASE_SQL).bind(caseUid).first<CaseRow>();
  if (!row || !await ownsFormationCase(env, user, row)) return refusal(404, 'formation_case_not_found', 'That formation case is not available to you.');
  if (!await formationOptionsOn(env)) return refusal(403, 'options_off', 'Options are not switched on.');
  if (row.closed_at) return refusal(409, 'formation_case_closed', 'This case is closed.');
  if (row.hold_reason) return refusal(409, 'formation_case_held', 'We are checking your details. This case cannot move until HQ has reviewed it.');
  if (row.stage === to) return { ok: true, stage: to, revision: row.revision, moved: false };
  if (row.stage !== FOUNDER_STEPS[to]) return refusal(409, 'formation_case_stage', to === 'details' ? 'Choose a company form before adding people and details.' : 'Add the people and details before the case is quoted.');
  if (!Number.isSafeInteger(body.revision) || body.revision !== row.revision) return refusal(409, 'formation_case_moved', 'The case changed. Reload it before continuing.');
  if (!row.form_key) return refusal(409, 'formation_case_no_form', 'Choose a company form before continuing.');
  let detail: Record<string, unknown> = {};
  if (to === 'quoted') {
    if (typeof body.quote_uid !== 'string' || !/^fq_[A-Za-z0-9-]{1,80}$/.test(body.quote_uid)) return refusal(400, 'formation_quote_required', 'Quote the case before confirming it.');
    const quoted = await env.DB.prepare('SELECT 1 AS ok FROM formation_case_fee_lines WHERE case_id = ? AND quote_uid = ? LIMIT 1').bind(row.id, body.quote_uid).first();
    if (!quoted) return refusal(409, 'formation_quote_unknown', 'That quote is not one of this case. Quote the case again.');
    const gates = await formGates(env, row.form_key);
    if (!gates?.orderable) return refusal(409, 'formation_form_not_orderable', 'This company form cannot be ordered right now.');
    detail = { quote_uid: body.quote_uid };
  }
  const moved = await transition(env, row.id, to, { party: 'founder', userId: Number(user.id) }, { expectRevision: row.revision, visibility: 'all', detail });
  if (!moved.ok) {
    if (moved.error === 'formation_details_incomplete') return refusal(409, 'formation_details_incomplete', 'Some people or company details are still needed.');
    return refusal(409, 'formation_case_moved', 'The case changed. Reload it before continuing.');
  }
  return { ok: true, stage: to, revision: moved.revision, moved: true };
}

export type CaseOrder = {
  ok: true; caseId: number; caseUid: string; revision: number; formKey: string; legacy: boolean;
  projectId: number | null; companyId: number | null;
};

/** The order routes' check of `case_uid`, before any write and before Stripe is called. */
export async function caseOrder(env: Env, user: User, caseUid: unknown): Promise<CaseOrder | Refusal> {
  if (typeof caseUid !== 'string' || !/^fc_[A-Za-z0-9_-]{1,80}$/.test(caseUid)) return refusal(400, 'formation_case_invalid', 'Name a formation case.');
  if (branchOf(env)) return refusal(403, 'formation_hq_only', 'This formation flow is available at Axal VC HQ.');
  const row = await env.DB.prepare(CASE_SQL).bind(caseUid).first<CaseRow>();
  if (!row || !await ownsFormationCase(env, user, row)) return refusal(404, 'formation_case_not_found', 'That formation case is not available to you.');
  if (row.closed_at) return refusal(409, 'formation_case_closed', 'This case is closed.');
  if (row.hold_reason) return refusal(409, 'formation_case_held', 'We are checking your details. This case cannot be paid until HQ has reviewed it.');
  const paid = await env.DB.prepare(
    `SELECT 1 AS ok FROM formation_case_orders o JOIN incorporations i ON i.id = o.incorporation_id
      WHERE o.case_id = ? AND i.status NOT IN ('pending_payment', 'failed') LIMIT 1`,
  ).bind(row.id).first();
  if (paid) return refusal(409, 'formation_case_already_paid', 'This case is already paid.');
  if (row.stage !== 'quoted' || !row.form_key) return refusal(409, 'formation_case_not_quoted', 'Confirm the quote before paying.');
  const gates = await formGates(env, row.form_key);
  if (!gates?.orderable) return refusal(409, 'formation_form_not_orderable', 'This company form cannot be ordered right now.');
  return {
    ok: true, caseId: row.id, caseUid: row.uid, revision: row.revision, formKey: row.form_key, legacy: gates.legacy,
    projectId: row.project_id, companyId: row.company_id,
  };
}

/**
 * D9772 (#9772): the sanctions screening the `quoted → paid` transition runs, run on the case `caseOrder` read
 * before the order route writes anything or calls Stripe. It is the same function and checkpoint (`payment`), so
 * there is one rule, and a repeat with identical evidence records nothing new: the post-payment check stays as the
 * backstop for a result that changed between this screen and the charge. A clear screen leaves the case and its
 * revision as they were, so the order links to the case as read.
 */
export async function screenBeforeCharge(env: Env, user: User, order: CaseOrder): Promise<{ ok: true } | Refusal> {
  try {
    const check = await screenFormationCase(env, order.caseId, 'payment', Number(user.id), order.revision);
    if (check.held) return refusal(409, 'formation_review_required', 'We need to check some details before this case can be paid. Nothing was charged; HQ will review the case.');
  } catch (e) {
    if (e instanceof IncompleteSanctionsScreeningError) return refusal(503, 'formation_screening_unavailable', 'We could not complete the checks needed before payment. Nothing was charged; try again later.');
    if (e instanceof Error && e.message === 'formation_people_required') return refusal(409, 'formation_details_incomplete', 'Some people or company details are still needed.');
    if (e instanceof Error && ['formation_case_moved', 'formation_case_unavailable'].includes(e.message)) return refusal(409, 'formation_case_moved', 'The case changed before it was paid. Nothing was charged; reload it and try again.');
    throw e;
  }
  return { ok: true };
}

/**
 * Links `incorporationId` to the case, only while the case is still open, not held, at `quoted` and at the
 * revision `caseOrder` read. Zero changes means the case moved: the caller marks the order failed.
 */
export function linkOrderStatement(env: Env, order: CaseOrder, incorporationId: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO formation_case_orders (case_id, incorporation_id)
     SELECT id, ? FROM formation_cases
      WHERE id = ? AND track = 'v2' AND stage = 'quoted' AND revision = ? AND closed_at IS NULL AND hold_reason IS NULL`,
  ).bind(incorporationId, order.caseId, order.revision);
}

/** An order that could not be linked is never left payable. */
export function failOrderStatement(env: Env, incorporationId: number): D1PreparedStatement {
  return env.DB.prepare("UPDATE incorporations SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND status = 'pending_payment'")
    .bind(incorporationId);
}

/**
 * The payment is recorded: the order's v2 case moves quoted → paid. The case service's own checks still
 * apply (people complete, the payment screening); a case they hold stays at `quoted` for HQ, and the
 * payment stays recorded. Returns whether the case moved.
 */
export async function advanceCaseOnPayment(env: Env, incorporationId: number): Promise<boolean> {
  const c = await env.DB.prepare(
    `SELECT c.id, c.stage FROM formation_case_orders o JOIN formation_cases c ON c.id = o.case_id
      WHERE o.incorporation_id = ? AND c.track = 'v2' AND c.closed_at IS NULL`,
  ).bind(incorporationId).first<{ id: number; stage: string }>();
  if (!c || c.stage !== 'quoted') return false;
  const moved = await transition(env, c.id, 'paid', { party: 'system' }, { visibility: 'all', detail: { incorporation_id: incorporationId } });
  if (!moved.ok) console.error('formation case: a paid case could not move to paid', incorporationId, moved.error);
  return moved.ok;
}
