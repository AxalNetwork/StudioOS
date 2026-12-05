/**
 * D6711 part 3 (#6711, P3 of #6680) — a partner firm's follow-through on the
 * requests it asked the founder: reading them with their answers, then
 * accepting, returning or cancelling one through D6695's merged writers
 * (formationRequests.ts `acceptRequest`, `returnRequest`, `cancelRequest`).
 * The route is routes/partner_formation_requests.ts.
 *
 * WHO. The route resolves the case and calls `canAccessFormationCase`; every
 * function here is reached only with 'full' access (an accepted assignment of
 * a verified firm the user is a live member of, on an open case). A request is
 * the firm's when it was asked by a partner who is, or was, a member of a firm
 * the user is a live member of with an accepted assignment on this case. Any
 * other request, on this case or another, is `request_not_found`. Deciding a
 * request stays with the member who asked it (D6695 `mayDecide`): a colleague
 * reads it and gets 403 `not_the_asker` on a decision.
 *
 * WHAT AN ANSWER NEEDS. An answer is returned only under the founder's consent
 * for the scope it carries, the same gate as the case read (D6705, through
 * `canReadFormationPeople` with part 1's cross-border rule):
 *   - document, signature: the `documents` consent; the answer names the
 *     case-document uid (visible to partners) that the filing routes take;
 *   - identity: the `people` consent; accepting one with the firm's reference
 *     needs it too;
 *   - answer, approval, payment: text the founder wrote to the asker; no
 *     consent scope covers it, so it is returned with access alone.
 * A withheld answer says `withheld: 'consent_required'` and its scope; a
 * request with no answer yet says `answer: null`. Recorded, absent and
 * withheld stay three different things.
 *
 * ACCESS LOG. A read that returns any answer writes one
 * `formation_case_access_log` row per kind before the response is sent:
 * `answers` for any answer, `documents` when a document uid is returned,
 * `people` when an identity answer is. If the rows cannot be written nothing
 * is returned.
 *
 * THE RACE. D6695's state changes write with their own batch, which does not
 * carry an actor's guard statements (`applyChange`; unlike `openRequest` and
 * `addNote`, which use `caseWriteBatch`). So a membership revoked between the
 * route's access check and the write is not caught inside the transaction
 * here; the check runs immediately before. D6711-p3 § The race records it.
 *
 * NOT HERE. Opening a request (part 2, `POST /cases/:uid/requests`), answering
 * one (the founder's), requests asked of the firm, and any free message.
 */
import type { Env, User } from '../types';
import { canReadFormationPeople } from './formationAssignments';
import type { Actor } from './formationCase';
import { PARTNER_DOCUMENT_VISIBILITY, PARTNER_READ_SCOPES, needsCrossBorder } from './formationPartnerActions';
import type { readCaseByUid } from './formationQueue';
import {
  acceptRequest, cancelRequest, readRequestByUid, returnRequest, type RequestRow,
} from './formationRequests';

export type PartnerCase = NonNullable<Awaited<ReturnType<typeof readCaseByUid>>>;
type Refusal = { ok: false; status: 400 | 403 | 404 | 409; error: string };
const fail = (status: Refusal['status'], error: string): Refusal => ({ ok: false, status, error });
const UID = /^[A-Za-z0-9_-]{1,64}$/;

/** The consent scope an answer of each kind needs; null when access alone suffices. */
export const ANSWER_SCOPE: Readonly<Record<string, string | null>> = Object.freeze({
  document: PARTNER_READ_SCOPES.documents,
  signature: PARTNER_READ_SCOPES.documents,
  identity: PARTNER_READ_SCOPES.people,
  answer: null,
  approval: null,
  payment: null,
});
export const RETURN_REASON_MAX = 2000;
export const PARTNER_REFERENCE_MAX = 200;

// The requests asked on this case by a partner who is, or was, a member of a firm this user is a
// live member of with an accepted assignment on the case. A former colleague's request stays the firm's.
const FIRM_REQUESTS =
  `SELECT r.id, r.uid, r.kind, r.state, r.title, r.body, r.due_on, r.asked_by_user_id, r.answer_text, r.answer_document_id,
          r.partner_reference, r.bound_sha256, r.return_reason, r.answered_at, r.closed_at, r.created_at, r.updated_at,
          fl.uid AS filing_uid
     FROM formation_case_requests r LEFT JOIN formation_filings fl ON fl.id = r.filing_id
    WHERE r.case_id = ? AND r.asked_by_party = 'partner' AND r.asked_by_user_id IN (
      SELECT m2.user_id FROM formation_partner_members m2 WHERE m2.formation_partner_id IN (
        SELECT a.formation_partner_id FROM formation_case_assignments a
          JOIN formation_partners f ON f.id = a.formation_partner_id AND f.status = 'verified'
          JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
         WHERE a.case_id = ? AND a.state = 'accepted'))`;

/** The partner actor for the request writers. No guards: `applyChange` would not run them (see THE RACE). */
function partnerActor(user: User): Actor {
  return { party: 'partner', userId: Number(user.id), email: user.email ?? null };
}

/** Which consent scopes this member holds on the case now. */
async function scopesHeld(env: Env, user: User, kase: PartnerCase) {
  const caseId = Number(kase.id);
  const crossBorder = await needsCrossBorder(env, caseId, kase.country);
  const [people, documents] = await Promise.all([
    canReadFormationPeople(env, user, caseId, PARTNER_READ_SCOPES.people, crossBorder),
    canReadFormationPeople(env, user, caseId, PARTNER_READ_SCOPES.documents, crossBorder),
  ]);
  return { [PARTNER_READ_SCOPES.people]: people, [PARTNER_READ_SCOPES.documents]: documents, crossBorder } as Record<string, boolean>;
}

/** The firm's request with this uid on this case, or null. */
async function firmRequest(env: Env, user: User, kase: PartnerCase, uid: string) {
  if (!UID.test(uid)) return null;
  return (await env.DB.prepare(FIRM_REQUESTS + ' AND r.uid = ?').bind(Number(kase.id), Number(user.id), Number(kase.id), uid).first<any>()) || null;
}

const hasAnswer = (r: { answered_at: string | null; answer_text: string | null; answer_document_id: number | null }) =>
  r.answered_at != null || r.answer_text != null || r.answer_document_id != null;

/**
 * The firm's requests on the case, newest first, each with its answer under
 * the consent its kind needs. Each kind of answer returned is logged first.
 */
export async function listPartnerRequests(env: Env, user: User, kase: PartnerCase) {
  const caseId = Number(kase.id);
  const rows = (await env.DB.prepare(FIRM_REQUESTS + ' ORDER BY r.id DESC').bind(caseId, Number(user.id), caseId).all<any>()).results || [];
  const held = await scopesHeld(env, user, kase);
  const docIds = rows.filter((r: any) => r.answer_document_id != null && held[PARTNER_READ_SCOPES.documents]).map((r: any) => Number(r.answer_document_id));
  const docUids = new Map<number, string>();
  if (docIds.length) {
    const d = await env.DB.prepare(
      `SELECT document_id, uid FROM formation_case_documents
        WHERE case_id = ? AND document_id IN (SELECT value FROM json_each(?)) AND visible_to IN (SELECT value FROM json_each(?)) ORDER BY id`,
    ).bind(caseId, JSON.stringify(docIds), JSON.stringify(PARTNER_DOCUMENT_VISIBILITY)).all<{ document_id: number; uid: string }>();
    for (const x of d.results || []) if (!docUids.has(Number(x.document_id))) docUids.set(Number(x.document_id), x.uid);
  }

  const read = new Set<string>();
  const requests = rows.map((r: any) => {
    let answer: unknown = null;
    if (hasAnswer(r)) {
      const scope = ANSWER_SCOPE[r.kind] ?? null;
      if (scope && !held[scope]) {
        answer = { withheld: 'consent_required', scope, cross_border: !!held.crossBorder };
      } else {
        const document = r.answer_document_id != null ? docUids.get(Number(r.answer_document_id)) ?? null : null;
        answer = { text: r.answer_text, document, answered_at: r.answered_at };
        read.add('answers');
        if (document) read.add(PARTNER_READ_SCOPES.documents);
        if (scope === PARTNER_READ_SCOPES.people) read.add(PARTNER_READ_SCOPES.people);
      }
    }
    return {
      uid: r.uid, kind: r.kind, state: r.state, title: r.title, body: r.body, due_on: r.due_on,
      asked_by_me: Number(r.asked_by_user_id) === Number(user.id),
      filing: r.filing_uid ?? null, bound_sha256: r.bound_sha256, partner_reference: r.partner_reference,
      return_reason: r.return_reason, created_at: r.created_at, closed_at: r.closed_at, answer,
    };
  });
  if (read.size) {
    // The read is recorded before anything is returned; a failed write returns nothing.
    const db = env.DB;
    await db.batch([...read].map((what) =>
      db.prepare('INSERT INTO formation_case_access_log (case_id, viewer_user_id, what) VALUES (?, ?, ?)').bind(caseId, Number(user.id), what)));
  }
  return { ok: true as const, requests };
}

const view = (q: RequestRow) => ({ uid: q.uid, kind: q.kind, state: q.state, partner_reference: q.partner_reference, return_reason: q.return_reason, closed_at: q.closed_at });

/** One decision on the firm's request: accept (with a reference for an identity check), return with a reason, or cancel. */
export async function decidePartnerRequest(
  env: Env, user: User, kase: PartnerCase, requestUid: string, decision: 'accept' | 'return' | 'cancel', body: Record<string, unknown>,
) {
  const mine = await firmRequest(env, user, kase, requestUid);
  if (!mine) return fail(404, 'request_not_found');
  if (decision === 'return') {
    if (typeof body.reason === 'string' && body.reason.trim().length > RETURN_REASON_MAX) return fail(400, 'reason_too_long');
  }
  if (decision === 'accept' && mine.kind === 'identity') {
    if (typeof body.partner_reference === 'string' && body.partner_reference.trim().length > PARTNER_REFERENCE_MAX) return fail(400, 'partner_reference_invalid');
    // The reference is the firm's check of a person: it needs the people consent for this firm.
    const held = await scopesHeld(env, user, kase);
    if (!held[PARTNER_READ_SCOPES.people]) return fail(403, 'consent_required');
  }
  // Re-read by uid: the writers take the row id and check the state and revision themselves.
  const row = await readRequestByUid(env, requestUid);
  if (!row || Number(row.case_id) !== Number(kase.id)) return fail(404, 'request_not_found');
  const actor = partnerActor(user);
  const r = decision === 'accept'
    ? await acceptRequest(env, row.id, { partnerReference: body.partner_reference }, actor)
    : decision === 'return'
      ? await returnRequest(env, row.id, { reason: body.reason }, actor)
      : await cancelRequest(env, row.id, actor);
  if (!r.ok) return r;
  return { ok: true as const, request: view(r.request) };
}
