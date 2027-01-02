/**
 * D11278 (#11278) — taking the seat a company invitation offers. One function for both ways to accept: the emailed
 * link (`POST /company/invitations/accept`, by token) and Account > Invitations (`POST
 * /company/invitations/:uid/accept`). Each route checks who may answer; this writes the answer.
 *
 * One batch: the invitation is claimed only while it is pending and its company is not archived, then the seat is
 * written unless the person already holds one, then the `join` event, only for a seat that was written. A claim that
 * loses writes nothing, so the invitation stays as it was.
 */
import type { Env } from '../types';
import { newUid, nowIso } from '../routes/_t13t14t15_helpers';
import { membershipEvent } from './companyMembershipEvents';
import { clearGuard, decisionGuard, runDecision } from './decisionBatch';

export type OpenInvitation = { id: number; company_id: number; role_in_company: string; title?: string | null; authority?: string | null };

/** An archived company takes no new member until it is restored (D1137). The invitee cannot restore it. */
export const ARCHIVED_INVITATION = { code: 'archived', message: 'That company is archived. It takes no new members until it is restored.' };

export type JoinOutcome = { joined: true; alreadyMember: boolean } | { joined: false };

/** `tokenHash`: the link's own token, so a link replaced by a re-send while this ran does not answer. */
export async function joinByInvitation(env: Env, inv: OpenInvitation, userId: number, tokenHash?: string): Promise<JoinOutcome> {
  const companyId = Number(inv.company_id);
  const outcome = await runDecision(env, [
    env.DB.prepare(
      `UPDATE company_invitations
          SET status = 'accepted', accepted_by_user_id = ?, accepted_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ? AND status = 'pending' AND (? IS NULL OR token_hash = ?)
          AND EXISTS (SELECT 1 FROM company_profiles WHERE id = ? AND archived_at IS NULL)`,
    ).bind(userId, inv.id, tokenHash ?? null, tokenHash ?? null, companyId),
    decisionGuard(env),
    env.DB.prepare(
      `INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin, title, authority, created_at)
       SELECT ?, ?, ?, ?, 0, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM user_company_links WHERE company_id = ? AND user_id = ?)`,
    ).bind(newUid(), companyId, userId, inv.role_in_company, inv.title ?? null, inv.authority ?? null, nowIso(), companyId, userId),
    membershipEvent(env, {
      kind: 'join', companyId, actorUserId: userId, targetUserId: userId, onlyIfChanged: true,
      after: { role_in_company: inv.role_in_company, is_primary_admin: false },
    }),
    clearGuard(env),
  ]);
  if (outcome.lost) return { joined: false };
  return { joined: true, alreadyMember: !outcome.results[2]?.meta?.changes };
}
