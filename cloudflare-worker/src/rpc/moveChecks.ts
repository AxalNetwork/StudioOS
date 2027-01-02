/**
 * D11265 (#11265) — the two questions HQ asks a branch about a move it has lost sight of.
 *
 * Both are reads. `moveOutState` asks the SOURCE whether it closed an account for one particular
 * move, when its answer to `moveAccountOut` never arrived. `moveInvitationStates` asks the
 * DESTINATION what became of the invitations it stored. Each names a person's account or
 * invitation, so each authenticates HQ with the secret, as the move itself does.
 */
import type { Env } from '../types';
import { authenticateHq, MOVE_REF_RE, moveOutDetail } from './branchOps';

export type MoveOutStateRequest = {
  target_user_id: number;
  destination_code: string;
  hq_actor_name: string;
  reason: string;
  /** When HQ recorded the move, so an older move of the same account does not answer for this one. */
  since: string;
};

export type MoveOutState = {
  /** `closed_by_move` is the only one that proves the move-out. */
  state: 'closed_by_move' | 'closed_otherwise' | 'open' | 'missing';
  target: { name: string | null; email: string | null; role: string } | null;
  branch: string;
};

/**
 * An inactive account is not proof by itself: a branch also deactivates people it has suspended,
 * and inviting one of those elsewhere would undo that. The proof is the row `moveAccountOut`
 * wrote, with this move's destination, operator and reason, no older than the move.
 */
export async function moveOutState(env: Env, secret: string, req: MoveOutStateRequest): Promise<MoveOutState> {
  const branch = await authenticateHq(env, secret);
  const id = Number(req?.target_user_id);
  if (!Number.isInteger(id) || id <= 0) throw new Error('rpc: a move check needs the id of an account on this branch');
  const user = await env.DB.prepare('SELECT name, email, role, is_active FROM users WHERE id = ?')
    .bind(id).first<{ name: string | null; email: string | null; role: string; is_active: number | null }>();
  if (!user) return { state: 'missing', target: null, branch };
  const target = { name: user.name, email: user.email, role: user.role };
  if (Number(user.is_active ?? 1) !== 0) return { state: 'open', target, branch };
  const row = await env.DB.prepare(
    `SELECT id FROM activity_logs
      WHERE user_id = ? AND action = 'hq_account_moved_out' AND details = ?
        AND datetime(created_at) >= datetime(?, '-5 minutes') LIMIT 1`,
  ).bind(
    id, moveOutDetail(String(req?.destination_code ?? ''), String(req?.hq_actor_name ?? ''), String(req?.reason ?? '')),
    String(req?.since ?? ''),
  ).first<{ id: number }>();
  return { state: row ? 'closed_by_move' : 'closed_otherwise', target, branch };
}

export type MoveInvitationState = {
  move_ref: string;
  uid: string;
  accepted: boolean;
  accepted_at: string | null;
  expires_at: string;
};

/** The newest invitation this branch holds for each move. A move it holds none for is left out. */
export async function moveInvitationStates(
  env: Env, secret: string, req: { move_refs: string[] },
): Promise<{ states: MoveInvitationState[]; branch: string }> {
  const branch = await authenticateHq(env, secret);
  const refs = (Array.isArray(req?.move_refs) ? req.move_refs : []).filter((r) => MOVE_REF_RE.test(String(r))).slice(0, 100);
  const rows = await env.DB.prepare(
    `SELECT move_ref, uid, status, accepted_at, expires_at FROM branch_invitations
      WHERE id IN (SELECT MAX(id) FROM branch_invitations
                    WHERE move_ref IN (SELECT value FROM json_each(?)) GROUP BY move_ref)`,
  ).bind(JSON.stringify(refs)).all<{ move_ref: string; uid: string; status: string; accepted_at: string | null; expires_at: string }>();
  return {
    states: (rows?.results ?? []).map((r) => ({
      move_ref: r.move_ref, uid: r.uid, accepted: r.status === 'accepted', accepted_at: r.accepted_at, expires_at: r.expires_at,
    })),
    branch,
  };
}
