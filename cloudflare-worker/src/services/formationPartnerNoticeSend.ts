/**
 * D10171 (#10171) — HQ sends a recorded deletion or return request to the partner firm it names, once.
 *
 * D6710 and D6711-p4 record a request (`formation_partner_notices`, `delivery = 'awaiting_counsel'`). Nothing reached
 * the firm, because nothing could mark one sent. Here the case's HQ owner or a Super Admin lists a case's requests,
 * previews the exact text and sends one.
 *
 * WORDING. The text is `PARTNER_NOTICE_WORDING`, which is null until counsel approves it, so every send refuses
 * `notice_wording_pending` today. `wording_ref` is the sha256 of the text. A send names the reference it previewed, so
 * the text a person read is the text that goes out (`notice_wording_changed` otherwise).
 *
 * DELIVERY is the firm's own workspace and nothing else (D6721-p1): the `sent` row is what the firm's `GET /notices`
 * lists. So a request is refused while no one at the firm could read it (`notice_firm_unreachable`): partner access is
 * switched off, the firm is not verified, or no live member has an active account with the partner licence. `deliver` is the seam for another channel. It is
 * called with the notice uid as its idempotency key, before the row changes: a failure leaves the request unsent, and a
 * retry with the same key delivers once.
 *
 * ONCE. The UPDATE moves only an `awaiting_counsel` row of a case the sender still handles. The change guard aborts the
 * batch otherwise, so of two sends at once one commits and the other writes nothing. The same batch writes the audit
 * row and an `hq_only` event; both carry the actor and `wording_ref`, and the event keeps the text that was sent.
 *
 * A closed case's request can still be sent: closing the case is one of the things that records it.
 */
import type { Env, User } from '../types';
import { isSuperAdmin } from '../auth';
import { ensureAdminAuditLogTable } from '../routes/admin';
import { adminAuditStatement, logAdminAction } from './adminAudit';
import { PARTNER_NOTICE_WORDING, type NoticeKind } from './formationAssignments';
import { partnerFormationOn } from './formationPartnerActions';
import { readCaseByUid } from './formationQueue';

type Refusal = { ok: false; status: 403 | 404 | 409 | 502; error: string };
const fail = (status: Refusal['status'], error: string): Refusal => ({ ok: false, status, error });

export type NoticeWording = ((kind: NoticeKind, partnerName: string) => string) | null;
export interface NoticeDelivery { idempotency_key: string; formation_partner_uid: string; kind: NoticeKind; text: string }
export interface SendDeps { wording?: NoticeWording; deliver?: (d: NoticeDelivery) => Promise<void> }

interface Row {
  id: number; uid: string; kind: NoticeKind; delivery: 'awaiting_counsel' | 'sent';
  requested_at: string; sent_at: string | null; acknowledged_at: string | null;
  partner_uid: string; partner_name: string; reachable: number;
}

/** Whether user `u` can sign in as a partner: the same rule as `heldLicences` (services/accountLicences.ts), in SQL. */
const OPENS_WORKSPACE =
  `u.is_active = 1 AND ((lower(u.role) = 'partner' AND NOT EXISTS (SELECT 1 FROM licences l WHERE l.licence_family = 'user' AND l.holder_type = 'user'
     AND l.holder_id = CAST(u.id AS TEXT) AND l.licence_type = 'operating_partner' AND l.status NOT IN ('active', 'renewal_pending')))
     OR EXISTS (SELECT 1 FROM account_licences g WHERE g.user_id = u.id AND g.licence = 'partner' AND g.revoked_at IS NULL))`;

const NOTICES =
  `SELECT n.id, n.uid, n.kind, n.delivery, n.requested_at, n.sent_at, n.acknowledged_at, f.uid AS partner_uid, p.name AS partner_name,
          (f.status = 'verified' AND EXISTS (SELECT 1 FROM formation_partner_members m JOIN users u ON u.id = m.user_id
             WHERE m.formation_partner_id = f.id AND m.revoked_at IS NULL AND ${OPENS_WORKSPACE})) AS reachable
     FROM formation_partner_notices n
     JOIN formation_partners f ON f.id = n.formation_partner_id
     JOIN partners p ON p.id = f.partner_id
    WHERE n.case_id = ?`;
const CASE_NOTICES = NOTICES + ' ORDER BY n.id';
const ONE_NOTICE = NOTICES + ' AND n.uid = ?';

const view = (n: Row) => ({
  uid: n.uid, kind: n.kind, partner: { uid: n.partner_uid, name: n.partner_name }, delivery: n.delivery,
  requested_at: n.requested_at, sent_at: n.sent_at, acknowledged_at: n.acknowledged_at,
});

/** The case, for its HQ owner or a Super Admin. */
async function handledCase(env: Env, admin: User, uid: string) {
  const kase = await readCaseByUid(env, uid);
  if (!kase) return fail(404, 'case_not_found');
  if (!isSuperAdmin(admin) && Number(kase.hq_owner_user_id) !== Number(admin.id)) return fail(403, 'case_owner_required');
  return { ok: true as const, kase };
}

const oneNotice = (env: Env, caseId: number, uid: string) => env.DB.prepare(ONE_NOTICE).bind(caseId, uid).first<Row>();

/** The approved text for one request and its reference, or null while the wording is pending. */
async function textFor(wording: NoticeWording, n: Row): Promise<{ text: string; wording_ref: string } | null> {
  const text = wording ? wording(n.kind, n.partner_name) : '';
  if (typeof text !== 'string' || !text.trim()) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return { text, wording_ref: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('') };
}

/** Every request recorded on the case, oldest first, and whether counsel's wording is approved. */
export async function listCaseNotices(env: Env, admin: User, caseUid: string, deps: SendDeps = {}) {
  const wording = deps.wording === undefined ? PARTNER_NOTICE_WORDING : deps.wording;
  const found = await handledCase(env, admin, caseUid);
  if (!found.ok) return found;
  const r = await env.DB.prepare(CASE_NOTICES).bind(found.kase.id).all<Row>();
  return { ok: true as const, case_uid: found.kase.uid, wording: wording ? 'approved' as const : 'pending' as const, notices: r.results.map(view) };
}

/** The exact text the firm would receive, with its reference; no text while the wording is pending. */
export async function previewCaseNotice(env: Env, admin: User, caseUid: string, noticeUid: string, deps: SendDeps = {}) {
  const wording = deps.wording === undefined ? PARTNER_NOTICE_WORDING : deps.wording;
  const found = await handledCase(env, admin, caseUid);
  if (!found.ok) return found;
  const n = await oneNotice(env, found.kase.id, noticeUid);
  if (!n) return fail(404, 'notice_not_found');
  const t = await textFor(wording, n);
  return { ok: true as const, notice: view(n), ...(t ? { wording: 'approved' as const, ...t } : { wording: 'pending' as const }) };
}

/** Send one recorded request, once. */
export async function sendCaseNotice(
  env: Env, admin: User, caseUid: string, noticeUid: string, wordingRef: unknown, deps: SendDeps = {},
) {
  const wording = deps.wording === undefined ? PARTNER_NOTICE_WORDING : deps.wording;
  const found = await handledCase(env, admin, caseUid);
  if (!found.ok) return found;
  const { kase } = found;
  const n = await oneNotice(env, kase.id, noticeUid);
  if (!n) return fail(404, 'notice_not_found');
  if (n.delivery === 'sent') return fail(409, 'notice_already_sent');
  const t = await textFor(wording, n);
  if (!t) return fail(409, 'notice_wording_pending');
  if (wordingRef !== t.wording_ref) return fail(409, 'notice_wording_changed');
  if (!partnerFormationOn(env) || Number(n.reachable) !== 1) return fail(409, 'notice_firm_unreachable');

  const actor = Number(admin.id);
  const details = { case_uid: kase.uid, notice_uid: n.uid, kind: n.kind, formation_partner_uid: n.partner_uid, wording_ref: t.wording_ref, by_user_id: actor };
  await ensureAdminAuditLogTable(env);
  if (deps.deliver) {
    try {
      await deps.deliver({ idempotency_key: n.uid, formation_partner_uid: n.partner_uid, kind: n.kind, text: t.text });
    } catch (e) {
      console.warn('[formation] partner notice delivery failed', n.uid, (e as Error)?.message);
      await logAdminAction(env, actor, admin.email ?? '', 'formation_case.partner_notice_send_failed', details);
      return fail(502, 'notice_delivery_failed');
    }
  }
  try {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE formation_partner_notices SET delivery = 'sent', sent_at = datetime('now')
          WHERE id = ? AND delivery = 'awaiting_counsel'
            AND EXISTS (SELECT 1 FROM formation_cases c WHERE c.id = case_id AND c.hq_owner_user_id IS ?)`,
      ).bind(n.id, kase.hq_owner_user_id),
      env.DB.prepare('SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END'),
      env.DB.prepare(
        `INSERT INTO formation_case_events (case_id, actor_user_id, party, kind, visibility, detail_json)
         VALUES (?, ?, 'hq', 'partner_notice_sent', 'hq_only', ?)`,
      ).bind(kase.id, actor, JSON.stringify({ ...details, text: t.text })),
      adminAuditStatement(env, actor, 'formation_case.partner_notice_sent', details),
    ]);
  } catch (e) {
    if (!/integer overflow/i.test(String(e))) throw e;
    const now = await oneNotice(env, kase.id, noticeUid);
    return fail(409, now?.delivery === 'sent' ? 'notice_already_sent' : 'case_moved');
  }
  await logAdminAction(env, actor, admin.email ?? '', 'formation_case.partner_notice_sent', details, { adminAuditAlreadyRecorded: true });
  const sent = await oneNotice(env, kase.id, noticeUid);
  return { ok: true as const, notice: view(sent ?? { ...n, delivery: 'sent' }), wording_ref: t.wording_ref };
}
