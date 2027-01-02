/**
 * D5043 (#5043) — HQ's record of a cross-branch account move, and the one recovery it allows.
 *
 * A move is two writes on two databases with no transaction between them
 * (D121): the source branch closes the account, then the destination branch
 * stores an invitation. When the second leg fails the account has no home
 * until the invitation lands, and before D5043 that state lived only in one
 * HTTP reply. `hq_account_moves` (migration 202611091210) holds it instead,
 * one row per move, and this module is the only code that writes that table.
 *
 * THE RECOVERY IS NARROW ON PURPOSE. "Retry invitation" takes an operation uid
 * and nothing else. The email, name and role it sends are what the SOURCE
 * answered when it closed the account, stored on the row; the destination is
 * the row's. There is no route here that invites an arbitrary address onto a
 * branch, and none may be added on top of this module.
 *
 * PROOF BEFORE RETRY. `moved_out_at` is stamped only after the source answered
 * that it closed the account. A row without it — the move was recorded and the
 * source refused, or never answered — cannot be retried: inviting a person
 * whose account may still be live on the source would give them two homes.
 *
 * ONE RETRY AT A TIME. `claimRetry` moves the row to `inviting` with a
 * conditional UPDATE, so two presses (or two tabs) cannot both call the
 * destination. A claim older than RETRY_STALE_MINUTES is treated as abandoned
 * (the Worker died mid-call) and may be claimed again; the destination's
 * `move_ref` lookup keeps that second call from writing a second invitation.
 *
 * A LANDED INVITATION IS NOT ALWAYS THE END (D11265). One whose message did not
 * leave, or that expired unused, may be asked for again: the destination
 * re-sends the first and replaces the second under the same `move_ref`. HQ
 * learns that one was used only by asking, which `settleInvitations` does.
 */
import type { Env } from '../types';
import { BRANCH_DEADLINE_MS, branchByCode } from './branches';
import { withDeadline } from '../util/deadline';

export const MOVE_OP_RE = /^mvop_[0-9a-f]{20}$/;
/** A claim (or a move's own invitation call) older than this is treated as abandoned. */
export const RETRY_STALE_MINUTES = 2;

/** The invitation's end as the destination gave it, or 14 days (INVITATION_TTL_DAYS) where it was not kept. */
const EXPIRED = `(status = 'invited' AND datetime(COALESCE(invite_expires_at, datetime(invited_at, '+14 days'))) <= datetime('now'))`;
const STALE = `(datetime(updated_at) < datetime('now', '-${RETRY_STALE_MINUTES} minutes'))`;
/** A landed invitation worth asking for again: not known to be used, and either unsent or over. */
const REINVITE = `(status = 'invited' AND invite_accepted_at IS NULL AND (COALESCE(invite_email_sent, 0) = 0 OR ${EXPIRED}))`;
const MOVE_COLUMNS = `*, ${EXPIRED} AS invite_expired, ${STALE} AS stale`;

export const newMoveOpUid = () => `mvop_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

export type MoveStatus = 'started' | 'source_refused' | 'inviting' | 'invite_failed' | 'invited';
export type MoveErrorCode =
  | 'destination_unreachable' | 'destination_refused' | 'destination_active' | 'destination_not_bound';

export type MoveRow = {
  uid: string;
  from_code: string;
  to_code: string;
  branch_user_id: number;
  reason: string;
  actor_user_id: number;
  actor_name: string;
  status: MoveStatus;
  target_email: string | null;
  target_name: string | null;
  target_role: string | null;
  moved_out_at: string | null;
  attempts: number;
  last_attempt_at: string | null;
  last_error_code: MoveErrorCode | null;
  last_error: string | null;
  invite_uid: string | null;
  invite_email_sent: number | null;
  invite_email_reason: string | null;
  invited_at: string | null;
  invite_expires_at: string | null;
  invite_accepted_at: string | null;
  created_at: string;
  updated_at: string;
  /** Computed by SQLite on read (`MOVE_COLUMNS`), never stored. */
  invite_expired?: number | null;
  stale?: number | null;
};

/** Record a move before the source is called. Throws when it cannot be recorded: the caller refuses the move. */
export async function recordMoveStarted(env: Env, m: {
  from: string; to: string; branchUserId: number; reason: string; actorUserId: number; actorName: string;
}): Promise<string> {
  const uid = newMoveOpUid();
  await env.DB.prepare(
    `INSERT INTO hq_account_moves (uid, from_code, to_code, branch_user_id, reason, actor_user_id, actor_name, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'started')`,
  ).bind(uid, m.from, m.to, m.branchUserId, m.reason, m.actorUserId, m.actorName).run();
  return uid;
}

/** The source refused: nothing happened there. Best-effort; the reply says the same. */
export async function recordSourceRefused(env: Env, uid: string, message: string): Promise<void> {
  try {
    await env.DB.prepare(
      `UPDATE hq_account_moves SET status = 'source_refused', last_error = ?, updated_at = datetime('now')
        WHERE uid = ? AND status = 'started'`,
    ).bind(message.slice(0, 500), uid).run();
  } catch (e) {
    console.warn('[accountMoves] source refusal not recorded', (e as Error).message);
  }
}

/** The source did not answer: whether it closed the account is not known. The row stays `started`. */
export async function recordSourceUnanswered(env: Env, uid: string): Promise<void> {
  try {
    await env.DB.prepare(
      `UPDATE hq_account_moves SET last_error = 'the source did not answer', updated_at = datetime('now')
        WHERE uid = ? AND status = 'started'`,
    ).bind(uid).run();
  } catch (e) {
    console.warn('[accountMoves] unanswered source not recorded', (e as Error).message);
  }
}

/**
 * The source closed the account. This stamp is the proof the retry requires,
 * and the target fields are what the retry will send. Returns whether it was
 * recorded; when it was not, the move still happened and the reply says that
 * the recovery is not available from HQ.
 */
export async function recordMovedOut(env: Env, uid: string, target: {
  email: string | null; name: string | null; role: string | null;
}): Promise<boolean> {
  try {
    const r = await env.DB.prepare(
      `UPDATE hq_account_moves
          SET status = 'inviting', moved_out_at = datetime('now'), target_email = ?, target_name = ?,
              target_role = ?, attempts = 1, last_attempt_at = datetime('now'), updated_at = datetime('now')
        WHERE uid = ? AND status = 'started'`,
    ).bind(target.email, target.name, target.role, uid).run();
    return Number(r?.meta?.changes ?? 0) === 1;
  } catch (e) {
    console.warn('[accountMoves] move-out not recorded', (e as Error).message);
    return false;
  }
}

export type InviteOutcome =
  | { ok: true; invite_uid: string | null; email_sent: boolean; email_reason?: string | null; expires_at?: string | null; accepted?: boolean }
  | { ok: false; code: MoveErrorCode; message: string };

/** What the destination answered. Best-effort; never throws into a handler whose invitation already landed. */
export async function recordInviteOutcome(env: Env, uid: string, o: InviteOutcome): Promise<boolean> {
  try {
    if (o.ok) {
      await env.DB.prepare(
        `UPDATE hq_account_moves
            SET status = 'invited', invite_uid = ?, invite_email_sent = ?, invite_email_reason = ?,
                invited_at = datetime('now'), invite_expires_at = ?,
                invite_accepted_at = CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END,
                last_error_code = NULL, last_error = NULL, updated_at = datetime('now')
          WHERE uid = ?`,
      ).bind(o.invite_uid, o.email_sent ? 1 : 0, o.email_reason ?? null, o.expires_at || null, o.accepted ? 1 : 0, uid).run();
    } else {
      // An earlier invitation outlives a failed attempt to replace it, so that row stays `invited`.
      await env.DB.prepare(
        `UPDATE hq_account_moves
            SET status = CASE WHEN invited_at IS NULL THEN 'invite_failed' ELSE 'invited' END, last_error_code = ?, last_error = ?, updated_at = datetime('now')
          WHERE uid = ? AND status = 'inviting'`,
      ).bind(o.code, o.message.slice(0, 500), uid).run();
    }
    return true;
  } catch (e) {
    console.warn('[accountMoves] invitation outcome not recorded', (e as Error).message);
    return false;
  }
}

export async function readMove(env: Env, uid: string): Promise<MoveRow | null> {
  return env.DB.prepare(`SELECT ${MOVE_COLUMNS} FROM hq_account_moves WHERE uid = ?`).bind(uid).first<MoveRow>();
}

/**
 * Take the row for one retry. Only a move whose source closed the account
 * (`moved_out_at`) and whose invitation failed, was abandoned mid-call, or
 * landed and still needs another (`REINVITE`) can be taken, and only by one caller at a time.
 */
export async function claimRetry(env: Env, uid: string): Promise<boolean> {
  const r = await env.DB.prepare(
    `UPDATE hq_account_moves
        SET status = 'inviting', attempts = attempts + 1, last_attempt_at = datetime('now'), updated_at = datetime('now')
      WHERE uid = ? AND moved_out_at IS NOT NULL
        AND (status = 'invite_failed'
             OR (status = 'inviting' AND ${STALE})
             OR ${REINVITE})`,
  ).bind(uid).run();
  return Number(r?.meta?.changes ?? 0) === 1;
}

/**
 * The moves HQ Team still has to finish or follow up: the source closed the
 * account and the invitation did not land (or its call was abandoned); the
 * invitation landed and its message did not leave, or it ended and HQ has not
 * heard that it was used; or the source never confirmed that it closed the
 * account. A source that refused is not here: nothing happened.
 */
export async function listOpenMoves(env: Env): Promise<MoveRow[]> {
  const r = await env.DB.prepare(
    `SELECT ${MOVE_COLUMNS} FROM hq_account_moves
      WHERE (moved_out_at IS NOT NULL AND (status IN ('invite_failed', 'inviting') OR ${REINVITE}))
         OR (moved_out_at IS NULL AND status = 'started' AND (last_error IS NOT NULL OR ${STALE}))
      ORDER BY updated_at DESC, id DESC LIMIT 100`,
  ).all<MoveRow>();
  return (r?.results ?? []) as MoveRow[];
}

/** An open move, and whether its destination said what became of the invitation. NULL when it was not asked. */
export type OpenMove = MoveRow & { invitation_checked?: boolean | null };

/**
 * Ask each destination, once per branch, whether the invitations on the open
 * list were used, and drop the moves that turn out finished. A branch that
 * does not answer leaves its moves on the list, marked unchecked: HQ not
 * having heard is not the same as nobody having accepted.
 */
export async function settleInvitations(env: Env, rows: MoveRow[]): Promise<OpenMove[]> {
  const asked = new Map<string, MoveRow[]>();
  for (const row of rows) {
    if (row.status === 'invited') asked.set(row.to_code, [...(asked.get(row.to_code) ?? []), row]);
  }
  const answered = new Map<string, { accepted: boolean; accepted_at: string | null }>();
  const branches = new Set<string>();
  await Promise.all([...asked].map(async ([code, moves]) => {
    const destination = branchByCode(env, code);
    if (!destination || !env.HQ_RPC_SECRET) return;
    try {
      const res = await withDeadline<any>(
        (destination.stub as any).moveInvitationStates(env.HQ_RPC_SECRET, { move_refs: moves.map((m) => m.uid) }),
        BRANCH_DEADLINE_MS, `branch ${code} moveInvitationStates`,
      );
      for (const s of res?.states ?? []) answered.set(String(s.move_ref), s);
      branches.add(code);
    } catch (e) {
      console.warn('[accountMoves] invitation states not read', code, (e as Error).message);
    }
  }));
  const open: OpenMove[] = [];
  for (const row of rows) {
    if (row.status !== 'invited') { open.push(row); continue; }
    const said = answered.get(row.uid);
    if (said?.accepted) { await recordAccepted(env, row.uid, said.accepted_at); continue; }
    open.push({ ...row, invitation_checked: branches.has(row.to_code) });
  }
  return open;
}

/** The destination said the invitation was used. Best-effort: the next read asks again. */
async function recordAccepted(env: Env, uid: string, at: string | null): Promise<void> {
  try {
    await env.DB.prepare(
      `UPDATE hq_account_moves SET invite_accepted_at = COALESCE(datetime(?), datetime('now')), updated_at = datetime('now')
        WHERE uid = ? AND status = 'invited'`,
    ).bind(at, uid).run();
  } catch (e) {
    console.warn('[accountMoves] acceptance not recorded', (e as Error).message);
  }
}

/** Whether a landed invitation may be asked for again. The claim re-checks the same rule in SQL. */
export function mayReinvite(row: MoveRow): boolean {
  return row.status === 'invited' && !row.invite_accepted_at && (row.invite_email_sent !== 1 || Boolean(row.invite_expired));
}

/** Whether "Retry invitation" has something to do for this row now. */
export function canRetry(row: MoveRow): boolean {
  if (!row.moved_out_at) return row.status === 'started' && Boolean(row.stale);
  return row.status === 'invite_failed' || (row.status === 'inviting' && Boolean(row.stale)) || mayReinvite(row);
}

/** One sentence per state, from the row alone. */
export function moveState(row: MoveRow): string {
  if (row.status === 'invited') {
    if (row.invite_accepted_at) return 'invitation_accepted';
    if (row.invite_expired) return 'invitation_expired';
    return row.invite_email_sent === 1 ? 'invitation_sent' : 'invitation_not_sent';
  }
  if (row.status === 'inviting') return 'invitation_in_progress';
  if (row.status === 'invite_failed') return 'invitation_failed';
  if (row.status === 'source_refused') return 'source_refused';
  return 'not_moved_out';
}

/**
 * The row as HQ Team reads it. `target` is the source's answer; the email is
 * shown because the operator must know whom to reach when mail did not leave.
 */
export function publicMove(row: OpenMove) {
  return {
    uid: row.uid,
    from: row.from_code,
    to: row.to_code,
    branch_user_id: row.branch_user_id,
    target: { name: row.target_name, email: row.target_email, role: row.target_role },
    status: row.status,
    state: moveState(row),
    moved_out: row.moved_out_at != null,
    moved_out_at: row.moved_out_at,
    can_retry: canRetry(row),
    attempts: Number(row.attempts ?? 0),
    last_attempt_at: row.last_attempt_at,
    last_error_code: row.last_error_code,
    last_error: row.last_error,
    invitation: row.status === 'invited'
      ? {
        uid: row.invite_uid,
        stored: true,
        email_sent: row.invite_email_sent === 1,
        email_reason: row.invite_email_reason,
        invited_at: row.invited_at,
        expires_at: row.invite_expires_at,
        expired: Boolean(row.invite_expired),
        accepted: row.invite_accepted_at != null,
        // D11265 — whether the destination has just said it was not used. False when it did not answer.
        checked: row.invitation_checked ?? null,
      }
      : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    records_note: `Projects, deals and documents stay with ${row.from_code} and are readable by HQ. `
      + 'This is a re-invite, not a record migration.',
  };
}

/** The destination's refusal for an email that is already active there (`inviteAccount`). */
export function isDestinationActiveRefusal(words: string | null): boolean {
  return words != null && /already has an active account/.test(words);
}
