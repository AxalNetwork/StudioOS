/**
 * D10636 part 3: a milestone's history and the evidence recorded against one exact revision of it.
 *
 * Evidence is one of two records the venture already keeps: a release of its own repository, as the GitHub sync wrote
 * it, or a work item a person approved in review. A finished task nobody reviewed is not evidence. A record from
 * another project is "not found", never offered. Nothing here verifies a milestone.
 */
import type { Env, User } from '../../types';
import { newUid } from '../../routes/_t13t14t15_helpers';
import { canManage, canRead } from './teams';
import { WorkRefusal } from './workBoard';
import { heldTo, manager, milestoneDto, milestoneIn, MilestoneChanged, reasonIn, recordMilestone, type MilestoneRow, type Project } from './workItems';

const refuse = (status: number, code: string, message: string): never => { throw new WorkRefusal(status, code, message); };
/** How many revisions one read returns, newest first. */
export const HISTORY_MAX = 200;
/** How many releases and approved items one read offers, newest first. */
export const SOURCE_MAX = 50;

/** A person by uid and name. An id whose account is gone still says that somebody was named. */
const person = (id: number | null, uid: string | null, name: string | null) => (id == null ? null : { kind: 'person' as const, uid, name });

type EvidenceRow = {
  uid: string; milestone_uid: string; revision: number; kind: 'release' | 'reviewed_work'; ref: string; detail_json: string; created_at: string;
  reviewed_by_user_id: number | null; reviewer_uid: string | null; reviewer_name: string | null;
  recorded_by_user_id: number; recorder_uid: string | null; recorder_name: string | null;
  withdrawn_at: string | null; withdrawn_reason: string | null; withdrawn_by_user_id: number | null; withdrawer_uid: string | null; withdrawer_name: string | null;
};
const EVIDENCE = `SELECT e.uid, e.milestone_uid, e.revision, e.kind, e.ref, e.detail_json, e.created_at,
    e.reviewed_by_user_id, ru.uid AS reviewer_uid, ru.name AS reviewer_name, e.recorded_by_user_id, bu.uid AS recorder_uid, bu.name AS recorder_name,
    w.created_at AS withdrawn_at, w.reason AS withdrawn_reason, w.withdrawn_by_user_id, wu.uid AS withdrawer_uid, wu.name AS withdrawer_name
  FROM task_milestone_evidence e LEFT JOIN users ru ON ru.id = e.reviewed_by_user_id LEFT JOIN users bu ON bu.id = e.recorded_by_user_id
  LEFT JOIN task_milestone_evidence_withdrawals w ON w.evidence_id = e.id LEFT JOIN users wu ON wu.id = w.withdrawn_by_user_id`;
const evidenceDto = (e: EvidenceRow) => ({
  uid: e.uid, revision: e.revision, kind: e.kind, ref: e.ref, detail: JSON.parse(e.detail_json) as Record<string, unknown>,
  reviewed_by: person(e.reviewed_by_user_id, e.reviewer_uid, e.reviewer_name), recorded_by: person(e.recorded_by_user_id, e.recorder_uid, e.recorder_name), recorded_at: e.created_at,
  withdrawn: e.withdrawn_at ? { at: e.withdrawn_at, reason: e.withdrawn_reason, by: person(e.withdrawn_by_user_id, e.withdrawer_uid, e.withdrawer_name) } : null,
});

type RevisionRow = Omit<MilestoneRow, 'id' | 'uid'> & {
  revision: number; kind: 'found' | 'created' | 'changed' | 'deleted'; reason: string | null; actor_user_id: number | null;
  actor_uid: string | null; actor_name: string | null; created_at: string;
};
const FIELDS = ['title', 'description', 'due_on', 'owner', 'outcome_metric', 'acceptance_condition', 'state'] as const;
const valuesOf = (r: RevisionRow) => ({ title: r.title, description: r.description, due_on: r.due_on, owner: person(r.owner_user_id, r.owner_uid, r.owner_name),
  outcome_metric: r.outcome_metric, acceptance_condition: r.acceptance_condition, state: r.state });
/** What a revision changed from the one before it. Owners compare by account, so two people of one name still differ. */
function changesOf(now: RevisionRow, before: RevisionRow) {
  const a = valuesOf(before), b = valuesOf(now);
  return FIELDS.filter((f) => (f === 'owner' ? before.owner_user_id !== now.owner_user_id : a[f] !== b[f])).map((field) => ({ field, from: a[field], to: b[field] }));
}

/**
 * Every recorded revision of one milestone, newest first, with who changed what, when, why, and the evidence recorded
 * against each. A deleted milestone still answers, with `milestone: null`. One from before revisions were kept answers
 * with no rows, or with a first row of kind `found`; neither invents a change nobody recorded.
 */
export async function milestoneHistory(env: Env, scope: Project, uid: string, user: User) {
  if (!(await canRead(env, scope, user))) refuse(404, 'not_found', 'There is no such milestone in this project.');
  const [m, r, e] = await env.DB.batch([
    env.DB.prepare('SELECT m.*, u.uid AS owner_uid, u.name AS owner_name FROM task_milestones m LEFT JOIN users u ON u.id = m.owner_user_id WHERE m.uid = ? AND m.project_id = ?').bind(uid, scope.id),
    env.DB.prepare(
      `SELECT r.*, o.uid AS owner_uid, o.name AS owner_name, a.uid AS actor_uid, a.name AS actor_name FROM task_milestone_revisions r
       LEFT JOIN users o ON o.id = r.owner_user_id LEFT JOIN users a ON a.id = r.actor_user_id
       WHERE r.milestone_uid = ? AND r.project_id = ? ORDER BY r.revision DESC LIMIT ?`,
    ).bind(uid, scope.id, HISTORY_MAX + 1),
    env.DB.prepare(`${EVIDENCE} WHERE e.milestone_uid = ? AND e.project_id = ? ORDER BY e.id`).bind(uid, scope.id),
  ]);
  const milestone = (m.results ?? [])[0] as MilestoneRow | undefined, revisions = (r.results ?? []) as unknown as RevisionRow[];
  if (!milestone && !revisions.length) refuse(404, 'not_found', 'There is no such milestone in this project.');
  const evidence = ((e.results ?? []) as unknown as EvidenceRow[]).map(evidenceDto);
  return {
    milestone: milestone ? milestoneDto(milestone) : null,
    more: revisions.length > HISTORY_MAX,
    revisions: revisions.slice(0, HISTORY_MAX).map((row, i) => ({
      revision: row.revision, kind: row.kind, at: row.created_at, actor: person(row.actor_user_id, row.actor_uid, row.actor_name), reason: row.reason, values: valuesOf(row),
      changes: revisions[i + 1] ? changesOf(row, revisions[i + 1]) : [],
      evidence: evidence.filter((x) => x.revision === row.revision),
    })),
  };
}

type Release = { id: number; repository: string; tag: string; name: string | null; published_at: string | null; url: string | null; prerelease: number };
const RELEASE = 'SELECT id, repository, tag, name, published_at, url, prerelease FROM roadmap_releases WHERE project_id = ?';
const releaseDetail = (r: Release) => ({ repository: r.repository, tag: r.tag, name: r.name, published_at: r.published_at,
  url: r.url && /^https:\/\//.test(r.url) ? r.url : null, prerelease: r.prerelease === 1 });
type Reviewed = { uid: string; task_number: number; title: string; reviewed_at: string; reviewer_id: number | null; reviewer_uid: string | null; reviewer_name: string | null };
/** Done, approved in its latest review, and not reopened since: closing it again later is not a second approval. */
const REVIEWED = `SELECT t.uid, t.task_number, t.title, e.created_at AS reviewed_at, e.actor_user_id AS reviewer_id, u.uid AS reviewer_uid, u.name AS reviewer_name
  FROM scope_tasks t JOIN scope_task_events e ON e.id = (SELECT MAX(id) FROM scope_task_events WHERE task_id = t.id AND kind = 'reviewed')
  LEFT JOIN users u ON u.id = e.actor_user_id
  WHERE t.scope_kind = 'project' AND t.project_id = ? AND t.status = 'done' AND json_extract(e.detail_json, '$.decision') = 'approve'
    AND NOT EXISTS (SELECT 1 FROM scope_task_events x WHERE x.task_id = t.id AND x.kind = 'moved' AND x.id > e.id AND json_extract(x.detail_json, '$.from') = 'done')`;
const reviewedDetail = (t: Reviewed) => ({ number: t.task_number, title: t.title, reviewed_at: t.reviewed_at });

/** The project's own repository connection, by the project its GitHub connection feeds. `failing` still has what it last read. */
async function repositoryState(env: Env, projectId: number): Promise<'connected' | 'failing' | 'not_connected'> {
  const rows = (await env.DB.prepare(
    "SELECT status FROM integrations WHERE provider_key = 'github' AND status != 'disconnected' AND json_valid(config_json) AND json_extract(config_json, '$.project_id') = ?",
  ).bind(projectId).all<{ status: string }>()).results ?? [];
  return !rows.length ? 'not_connected' : rows.some((r) => r.status === 'active') ? 'connected' : 'failing';
}

/**
 * Every milestone with the evidence that stands against its current revision, and the project's own records that could
 * be recorded. A releases read that fails is `unreadable`, never an empty list.
 */
export async function milestoneEvidence(env: Env, scope: Project, user: User) {
  if (!(await canRead(env, scope, user))) refuse(404, 'not_found', 'There is no such project.');
  const [m, e, t] = await env.DB.batch([
    env.DB.prepare(
      `SELECT m.*, u.uid AS owner_uid, u.name AS owner_name, r.created_at AS revised_at, r.kind AS revised_kind FROM task_milestones m LEFT JOIN users u ON u.id = m.owner_user_id
       LEFT JOIN task_milestone_revisions r ON r.milestone_uid = m.uid AND r.revision = m.revision
       WHERE m.project_id = ? ORDER BY m.state DESC, m.due_on IS NULL, m.due_on, m.title COLLATE NOCASE`,
    ).bind(scope.id),
    env.DB.prepare(`${EVIDENCE} JOIN task_milestones m ON m.uid = e.milestone_uid AND m.revision = e.revision WHERE e.project_id = ? AND w.evidence_id IS NULL ORDER BY e.id`).bind(scope.id),
    env.DB.prepare(`${REVIEWED} ORDER BY e.id DESC LIMIT ?`).bind(scope.id, SOURCE_MAX + 1),
  ]);
  const evidence = (e.results ?? []) as unknown as EvidenceRow[], work = (t.results ?? []) as unknown as Reviewed[];
  let releases: { state: 'connected' | 'failing' | 'not_connected' | 'unreadable'; items: Array<{ ref: string; detail: ReturnType<typeof releaseDetail> }>; more: boolean };
  try {
    const state = await repositoryState(env, scope.id);
    const rows = (await env.DB.prepare(`${RELEASE} ORDER BY published_at IS NULL, published_at DESC, id DESC LIMIT ?`).bind(scope.id, SOURCE_MAX + 1).all<Release>()).results ?? [];
    releases = { state, items: rows.slice(0, SOURCE_MAX).map((r) => ({ ref: String(r.id), detail: releaseDetail(r) })), more: rows.length > SOURCE_MAX };
  } catch (error) {
    console.error('[milestoneEvidence] releases read failed', error);
    releases = { state: 'unreadable', items: [], more: false };
  }
  return {
    can_edit: await canManage(env, scope, user),
    milestones: ((m.results ?? []) as unknown as Array<MilestoneRow & { revised_at: string | null; revised_kind: string | null }>).map((row) => ({
      ...milestoneDto(row),
      // A `found` row was written later, when history began, so its time is not when this revision was made.
      revised_at: row.revised_kind === 'found' ? null : row.revised_at,
      evidence: evidence.filter((x) => x.milestone_uid === row.uid).map(evidenceDto),
    })),
    sources: {
      releases,
      reviewed_work: { items: work.slice(0, SOURCE_MAX).map((x) => ({ ref: x.uid, detail: reviewedDetail(x), reviewed_by: person(x.reviewer_id, x.reviewer_uid, x.reviewer_name) })), more: work.length > SOURCE_MAX },
    },
  };
}

/** Record one of this project's own releases or approved items against the revision the caller read, and only that one. */
export async function recordEvidence(env: Env, scope: Project, uid: string, b: Record<string, any>, user: User) {
  await manager(env, scope, user, 'record evidence');
  const m = await milestoneIn(env, scope, uid);
  if (!('expected_revision' in b)) refuse(400, 'invalid_evidence', 'Send expected_revision: evidence belongs to one exact revision.');
  heldTo(m, b);
  if (b.kind !== 'release' && b.kind !== 'reviewed_work') refuse(400, 'invalid_evidence', 'Evidence is a release or a reviewed work item.');
  if (typeof b.ref !== 'string' || !b.ref) refuse(400, 'invalid_evidence', 'Choose the release or the work item.');
  let detail: Record<string, unknown>, reviewer: number | null = null;
  if (b.kind === 'release') {
    const r = /^[1-9]\d{0,14}$/.test(b.ref) ? await env.DB.prepare(`${RELEASE} AND id = ?`).bind(scope.id, Number(b.ref)).first<Release>() : null;
    if (!r) refuse(404, 'evidence_not_found', 'There is no such release in this project.');
    detail = releaseDetail(r!);
  } else {
    const t = await env.DB.prepare(`${REVIEWED} AND t.uid = ?`).bind(scope.id, b.ref).first<Reviewed>();
    if (!t) refuse(404, 'evidence_not_found', 'There is no approved work item like that in this project. A finished item counts only once someone approves it in review.');
    detail = reviewedDetail(t!); reviewer = t!.reviewer_id;
  }
  const evidence = newUid();
  const r = await env.DB.batch([
    recordMilestone(env, m.uid, 'found', null),
    env.DB.prepare(
      `INSERT INTO task_milestone_evidence (uid, project_id, milestone_uid, revision, kind, ref, detail_json, reviewed_by_user_id, recorded_by_user_id)
       SELECT ?, m.project_id, m.uid, m.revision, ?, ?, ?, ?, ? FROM task_milestones m WHERE m.id = ? AND m.revision = ?
         AND NOT EXISTS (SELECT 1 FROM task_milestone_evidence e LEFT JOIN task_milestone_evidence_withdrawals w ON w.evidence_id = e.id
           WHERE e.milestone_uid = m.uid AND e.revision = m.revision AND e.kind = ? AND e.ref = ? AND w.evidence_id IS NULL)`,
    ).bind(evidence, b.kind, b.ref, JSON.stringify(detail), reviewer, Number(user.id), m.id, m.revision, b.kind, b.ref),
  ]);
  if (!r[1]?.meta?.changes) {
    const now = await milestoneIn(env, scope, uid);
    if (now.revision !== m.revision) throw new MilestoneChanged(now);
    refuse(409, 'evidence_exists', 'This is already recorded against this revision.');
  }
  return evidenceIn(env, scope, uid, evidence);
}
async function evidenceIn(env: Env, scope: Project, milestone: string, uid: string) {
  const e = await env.DB.prepare(`${EVIDENCE} WHERE e.uid = ? AND e.milestone_uid = ? AND e.project_id = ?`).bind(uid, milestone, scope.id).first<EvidenceRow>();
  if (!e) refuse(404, 'evidence_not_found', 'There is no such evidence on this milestone.');
  return evidenceDto(e!);
}
/** Take a mistake back, with a reason. The evidence row stays as it was written, and so does the withdrawal. */
export async function withdrawEvidence(env: Env, scope: Project, milestone: string, uid: string, b: Record<string, any>, user: User) {
  await manager(env, scope, user, 'withdraw evidence');
  await milestoneIn(env, scope, milestone);
  const e = await evidenceIn(env, scope, milestone, uid), reason = reasonIn(b);
  if (!reason) refuse(400, 'reason_required', 'Say why this evidence is withdrawn.');
  const r = e.withdrawn ? null : await env.DB.prepare(
    `INSERT INTO task_milestone_evidence_withdrawals (evidence_id, reason, withdrawn_by_user_id)
     SELECT id, ?, ? FROM task_milestone_evidence e WHERE e.uid = ? AND NOT EXISTS (SELECT 1 FROM task_milestone_evidence_withdrawals w WHERE w.evidence_id = e.id)`,
  ).bind(reason, Number(user.id), uid).run();
  if (!r?.meta?.changes) refuse(409, 'evidence_withdrawn', 'This evidence is already withdrawn.');
  return evidenceIn(env, scope, milestone, uid);
}
