/**
 * D10630 part 3 (#10630) — a project task offered to a person, who has it only once they accept.
 *
 *   offer     a project editor names someone on the Team; the task stays with its present holder
 *   accept    only the person asked, on the version of the task they read; the holder changes in the same batch
 *   decline   only the person asked, with an optional reason; the task stays where it was
 *   cancel    an editor, while the offer is open
 *
 * ONE OFFER, ONE OUTCOME. A task has one open offer. Every write names what it relies on in its own statement: the
 * offer is still open, the task still has the holder it had when it was offered and nobody was assigned since, and it
 * is the version the person read. Two tabs, two editors or a direct assignment in between leave one outcome and one refusal.
 *
 * AUTHORITY IS READ AGAIN AT ACCEPT. The person must still be on the Team, and whoever offered it must still be able to
 * assign work here. Both are read first, and the write also requires that neither one's `agent_authz_revisions` row has
 * moved since, so access lost in between refuses the accept.
 *
 * WHAT DOES NOT MOVE. An agent's run or undecided proposal on the task has to end first: neither is handed to a person.
 * An earlier approval of the task is cleared, because it was given for another holder's work. No draft, session or
 * private note is copied or named here.
 */
import type { Env, User } from '../../types';
import { isAdmin, newUid } from '../../routes/_t13t14t15_helpers';
import { canManage, canRead, onTeam, scopeOfAgent, type Scope } from './teams';
import { taskByUid } from './tasks';
import type { WorkTask } from './workBoard';

export const OFFERS_SHOWN = 50;
export const OFFER_TEXT_MAX = 500;
type Project = Extract<Scope, { kind: 'project' }>;
export type Refused = { ok: false; status: number; code: string; message: string };
export type OfferRow = {
  id: number; uid: string; task_id: number; to_user_id: number; offered_by: number;
  from_kind: 'person' | 'agent' | 'none'; from_user_id: number | null; from_agent_id: number | null; base_event_id: number;
  note: string | null; status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'superseded';
  accepted_version: number | null; decline_reason: string | null; decided_at: string | null; created_at: string;
};
type Done = { ok: true; row: OfferRow; task: WorkTask } | Refused;

const no = (status: number, code: string, message: string): Refused => ({ ok: false, status, code, message });
const NO_OFFER = () => no(404, 'not_found', 'There is no such offer.');
const NO_TASK = () => no(404, 'not_found', 'There is no such task.');
const MOVED = () => no(409, 'offer_stale', 'Someone else was given this task after it was offered to you. Nothing changed. Ask an editor for a new offer if you still want it.');
const CHANGED = () => no(409, 'task_changed', 'This task changed since you read it. Read it again, then accept.');
const BUSY = () => no(409, 'agent_working', 'An agent still has a run or an undecided proposal on this task. Stop or decide it first.');
const LAPSED = () => no(409, 'offer_lapsed', 'The person who offered this can no longer assign work on this project. Ask an editor for a new offer.');
const SUPPORT = () => no(403, 'support_read_only', 'A support session can read offers and cannot answer or make one.');
const notOpen = (r: OfferRow | null) => no(409, 'not_open', `This offer is no longer open${r?.status === 'accepted' ? ': it was accepted' : r?.status === 'declined' ? ': it was declined' : r?.status === 'cancelled' ? ': it was cancelled' : ''}.`);
const isClosed = (t: Pick<WorkTask, 'status'>) => t.status === 'done' || t.status === 'cancelled';

const rowByUid = (env: Env, uid: string) => env.DB.prepare('SELECT * FROM task_offers WHERE uid = ?').bind(uid).first<OfferRow>();
const userById = (env: Env, id: number) => env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(id).first<User>();
const authzRevision = async (env: Env, userId: number) =>
  Number((await env.DB.prepare('SELECT revision FROM agent_authz_revisions WHERE member_id = ?').bind(userId).first<{ revision: number }>())?.revision ?? 1);
/** An agent's live run, or a proposal of its nobody has decided, on this task. */
const agentWorking = async (env: Env, taskId: number) => !!(await env.DB.prepare(
  `SELECT 1 AS x FROM agent_task_runs WHERE task_id = ? AND status IN ('admitted', 'running', 'waiting_decision')
   UNION ALL SELECT 1 FROM ai_rail_proposals WHERE task_id = ? AND status = 'proposed' LIMIT 1`,
).bind(taskId, taskId).first());
const sameHolder = (t: WorkTask, o: OfferRow) =>
  t.assignee_kind === o.from_kind && t.assignee_user_id === o.from_user_id && t.assignee_agent_id === o.from_agent_id;

/** The project task and its project, for one of the project's editors. Someone outside it is told there is no such task. */
export async function editorsTask(env: Env, user: User, taskUid: string): Promise<{ ok: true; task: WorkTask; scope: Project } | Refused> {
  const task = await taskByUid(env, taskUid) as WorkTask | null;
  const scope = task && await scopeOfAgent(env, task);
  if (!task || !scope || scope.kind !== 'project' || !(await canRead(env, scope, user))) return NO_TASK();
  if (!(await canManage(env, scope, user))) return no(403, 'not_manager', 'Only a project editor can offer its tasks.');
  return { ok: true, task, scope };
}

export const offersOf = async (env: Env, taskId: number): Promise<OfferRow[]> => (await env.DB.prepare(
  'SELECT * FROM task_offers WHERE task_id = ? ORDER BY id DESC LIMIT ?',
).bind(taskId, OFFERS_SHOWN).all<OfferRow>()).results ?? [];

/** An editor offers the task to `to`. The task stays with its present holder until that person accepts. */
export async function offerTask(env: Env, user: User, taskUid: string, to: User | null, o: { version: number; note: string | null }): Promise<Done> {
  const got = await editorsTask(env, user, taskUid);
  if (!got.ok) return got;
  if (user.support_session) return SUPPORT();
  const { task, scope } = got;
  if (!to || !(await onTeam(env, scope, to.id))) {
    return to && isAdmin(to)
      ? no(422, 'read_only_admin', 'An admin reads this venture from HQ and is not on its Team. Add them to the Team first.')
      : no(422, 'assignee_not_member', 'Only someone on this team can be offered a task. Invite them first.');
  }
  if (isClosed(task)) return no(409, 'task_closed', 'This task is closed. Reopen it before you offer it.');
  if (task.work_version !== o.version) return CHANGED();
  if (task.assignee_kind === 'person' && task.assignee_user_id === to.id && !task.needs_reassignment) return no(409, 'already_theirs', 'That person already has this task.');
  if (await agentWorking(env, task.id)) return BUSY();
  const uid = newUid();
  const done = await env.DB.batch([
    // An offer the task has moved past can never be accepted: it makes way for this one.
    env.DB.prepare(
      `UPDATE task_offers SET status = 'superseded', decided_at = CURRENT_TIMESTAMP
        WHERE task_id = ? AND status = 'pending' AND (
          EXISTS (SELECT 1 FROM scope_task_events e WHERE e.task_id = task_offers.task_id AND e.kind = 'assigned' AND e.id > task_offers.base_event_id)
          OR NOT EXISTS (SELECT 1 FROM scope_tasks t WHERE t.id = task_offers.task_id AND t.assignee_kind = task_offers.from_kind
                           AND t.assignee_user_id IS task_offers.from_user_id AND t.assignee_agent_id IS task_offers.from_agent_id))`,
    ).bind(task.id),
    env.DB.prepare(
      `INSERT INTO task_offers (uid, task_id, to_user_id, offered_by, from_kind, from_user_id, from_agent_id, base_event_id, note)
       SELECT ?, t.id, ?, ?, t.assignee_kind, t.assignee_user_id, t.assignee_agent_id,
              COALESCE((SELECT MAX(e.id) FROM scope_task_events e WHERE e.task_id = t.id), 0), ?
         FROM scope_tasks t WHERE t.id = ? AND t.work_version = ? AND t.status NOT IN ('done', 'cancelled')
       ON CONFLICT DO NOTHING`,
    ).bind(uid, to.id, user.id, o.note, task.id, o.version),
    env.DB.prepare(
      `INSERT INTO scope_task_events (task_id, actor_user_id, kind, detail_json)
       SELECT x.task_id, ?, 'updated', ? FROM task_offers x WHERE x.uid = ?`,
    ).bind(user.id, JSON.stringify({ offer: 'offered', offer_uid: uid }), uid),
  ]);
  if (!done[1]?.meta?.changes) {
    const now = await taskByUid(env, taskUid) as WorkTask | null;
    if (!now || now.work_version !== o.version || isClosed(now)) return CHANGED();
    return no(409, 'offer_open', 'This task is already waiting for someone to accept it. Cancel that offer first.');
  }
  return { ok: true, row: (await rowByUid(env, uid))!, task };
}

/** The offer, its task and project, for the person asked while they are on the Team. Anyone else is told there is no such offer. */
export async function askedOf(env: Env, user: User, uid: string): Promise<{ ok: true; row: OfferRow; task: WorkTask; scope: Project } | Refused> {
  const row = await rowByUid(env, uid);
  if (!row || row.to_user_id !== user.id) return NO_OFFER();
  const task = await env.DB.prepare('SELECT * FROM scope_tasks WHERE id = ?').bind(row.task_id).first<WorkTask>();
  const scope = task && await scopeOfAgent(env, task);
  if (!task || !scope || scope.kind !== 'project' || !(await onTeam(env, scope, user.id))) return NO_OFFER();
  return { ok: true, row, task, scope };
}

/** The offers waiting for this person that they could still accept, oldest first. `more` says the list was cut. */
export async function waitingFor(env: Env, user: User) {
  const rows = (await env.DB.prepare(
    `SELECT x.uid FROM task_offers x JOIN scope_tasks t ON t.id = x.task_id
      WHERE x.to_user_id = ? AND x.status = 'pending' AND t.status NOT IN ('done', 'cancelled')
        AND t.assignee_kind = x.from_kind AND t.assignee_user_id IS x.from_user_id AND t.assignee_agent_id IS x.from_agent_id
        AND NOT EXISTS (SELECT 1 FROM scope_task_events e WHERE e.task_id = x.task_id AND e.kind = 'assigned' AND e.id > x.base_event_id)
      ORDER BY x.id LIMIT ?`,
  ).bind(user.id, OFFERS_SHOWN + 1).all<{ uid: string }>()).results ?? [];
  const items = [];
  for (const r of rows.slice(0, OFFERS_SHOWN)) { const got = await askedOf(env, user, r.uid); if (got.ok) items.push(got); }
  return { items, more: rows.length > OFFERS_SHOWN };
}

/** The person asked accepts the task as they read it (`version`). The holder, the pause and the offer change together. */
export async function acceptOffer(env: Env, user: User, uid: string, version: number): Promise<Done> {
  const got = await askedOf(env, user, uid);
  if (!got.ok) return got;
  if (user.support_session) return SUPPORT();
  const { row, task, scope } = got;
  if (row.status !== 'pending') return notOpen(row);
  if (isClosed(task)) return no(409, 'task_closed', 'This task was closed. There is nothing left to accept.');
  if (!sameHolder(task, row)) return MOVED();
  if (task.work_version !== version) return CHANGED();
  const [mine, theirs] = [await authzRevision(env, user.id), await authzRevision(env, row.offered_by)];
  // Read after the revisions: a change that lands during these reads moves a revision, and the write below refuses.
  if (!(await onTeam(env, scope, user.id))) return NO_OFFER();
  const offerer = await userById(env, row.offered_by);
  if (!offerer || !(await canManage(env, scope, offerer))) return LAPSED();
  if (await agentWorking(env, task.id)) return BUSY();
  const decision = newUid();
  const event = (kind: string, detail: unknown) => env.DB.prepare(
    `INSERT INTO scope_task_events (task_id, actor_user_id, kind, detail_json)
     SELECT x.task_id, ?, ?, ? FROM task_offers x WHERE x.uid = ? AND x.decision_uid = ? AND x.status = 'accepted'`,
  ).bind(user.id, kind, JSON.stringify(detail), uid, decision);
  const done = await env.DB.batch([
    env.DB.prepare(
      `UPDATE task_offers SET status = 'accepted', accepted_version = ?, decision_uid = ?, decided_at = CURRENT_TIMESTAMP
        WHERE uid = ? AND status = 'pending' AND to_user_id = ?
          AND EXISTS (SELECT 1 FROM scope_tasks t WHERE t.id = task_offers.task_id AND t.work_version = ? AND t.status NOT IN ('done', 'cancelled')
                        AND t.assignee_kind = task_offers.from_kind AND t.assignee_user_id IS task_offers.from_user_id AND t.assignee_agent_id IS task_offers.from_agent_id)
          AND NOT EXISTS (SELECT 1 FROM scope_task_events e WHERE e.task_id = task_offers.task_id AND e.kind = 'assigned' AND e.id > task_offers.base_event_id)
          AND NOT EXISTS (SELECT 1 FROM agent_task_runs r WHERE r.task_id = task_offers.task_id AND r.status IN ('admitted', 'running', 'waiting_decision'))
          AND NOT EXISTS (SELECT 1 FROM ai_rail_proposals p WHERE p.task_id = task_offers.task_id AND p.status = 'proposed')
          AND COALESCE((SELECT revision FROM agent_authz_revisions WHERE member_id = task_offers.to_user_id), 1) = ?
          AND COALESCE((SELECT revision FROM agent_authz_revisions WHERE member_id = task_offers.offered_by), 1) = ?`,
    ).bind(version, decision, uid, user.id, version, mine, theirs),
    env.DB.prepare(
      `UPDATE scope_tasks SET assignee_kind = 'person', assignee_user_id = ?, assignee_agent_id = NULL, needs_reassignment = 0,
              review_state = CASE WHEN review_state = 'approved' THEN NULL ELSE review_state END,
              work_version = work_version + 1, work_change_uid = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND EXISTS (SELECT 1 FROM task_offers x WHERE x.uid = ? AND x.decision_uid = ? AND x.status = 'accepted')`,
    ).bind(user.id, decision, task.id, uid, decision),
    event('assigned', { change: decision, assignee_kind: 'person', offer: 'accepted', offer_uid: uid }),
    ...(task.review_state === 'approved' ? [event('updated', { change: decision, approval: 'stale', reason: 'holder_changed' })] : []),
  ]);
  if (!done[0]?.meta?.changes) {
    const [now, t] = [await rowByUid(env, uid), await env.DB.prepare('SELECT * FROM scope_tasks WHERE id = ?').bind(task.id).first<WorkTask>()];
    if (now?.status !== 'pending') return notOpen(now);
    if (!t || !sameHolder(t, row)) return MOVED();
    if (t.work_version !== version) return CHANGED();
    if (await agentWorking(env, task.id)) return BUSY();
    if (await authzRevision(env, row.offered_by) !== theirs || await authzRevision(env, user.id) !== mine) {
      return no(409, 'access_changed', 'Someone’s access to this project changed while you accepted. Nothing changed. Try again.');
    }
    return MOVED();
  }
  return { ok: true, row: (await rowByUid(env, uid))!, task: (await env.DB.prepare('SELECT * FROM scope_tasks WHERE id = ?').bind(task.id).first<WorkTask>())! };
}

async function close(env: Env, user: User, row: OfferRow, status: 'declined' | 'cancelled', reason: string | null, task: WorkTask): Promise<Done> {
  const decision = newUid();
  const done = await env.DB.batch([
    env.DB.prepare("UPDATE task_offers SET status = ?, decline_reason = ?, decision_uid = ?, decided_at = CURRENT_TIMESTAMP WHERE uid = ? AND status = 'pending'")
      .bind(status, reason, decision, row.uid),
    // The reason stays on the offer, for the editors: the task's activity is read by the whole team.
    env.DB.prepare("INSERT INTO scope_task_events (task_id, actor_user_id, kind, detail_json) SELECT x.task_id, ?, 'updated', ? FROM task_offers x WHERE x.uid = ? AND x.decision_uid = ?")
      .bind(user.id, JSON.stringify({ offer: status, offer_uid: row.uid }), row.uid, decision),
  ]);
  const now = await rowByUid(env, row.uid);
  return done[0]?.meta?.changes ? { ok: true, row: now!, task } : notOpen(now);
}

/** The person asked says no. The task stays with its present holder, or without one. */
export async function declineOffer(env: Env, user: User, uid: string, reason: string | null): Promise<Done> {
  const got = await askedOf(env, user, uid);
  if (!got.ok) return got;
  if (user.support_session) return SUPPORT();
  return close(env, user, got.row, 'declined', reason, got.task);
}

/** An editor withdraws the open offer. */
export async function cancelOffer(env: Env, user: User, taskUid: string): Promise<Done> {
  const got = await editorsTask(env, user, taskUid);
  if (!got.ok) return got;
  if (user.support_session) return SUPPORT();
  const open = await env.DB.prepare("SELECT * FROM task_offers WHERE task_id = ? AND status = 'pending'").bind(got.task.id).first<OfferRow>();
  if (!open) return no(409, 'not_open', 'Nobody is being asked to take this task.');
  return close(env, user, open, 'cancelled', null, got.task);
}
