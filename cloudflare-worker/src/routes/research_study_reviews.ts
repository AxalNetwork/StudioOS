/**
 * D7728 (#7728): the study owner names a venture teammate on ONE frozen report version (D7727), and the teammate reads
 * that version and records a verdict. The first sharing of any research store, limited to one version (D5157 amended in
 * D7728.md). Built to the owner questions' A answers: only the venture's founder and its accepted owner or co-founder
 * members, named one by one; one frozen version on the page with a verdict and note, no file; a study with no venture
 * cannot be shared.
 *
 * Owner, through `checkProjectOwner` (another person's project is 404 like one that does not exist):
 *   GET  /api/research/projects/:uid/study/report/versions/:version/reviewers/candidates   names only
 *   GET  /api/research/projects/:uid/study/report/versions/:version/reviewers              shares, and every verdict
 *   POST /api/research/projects/:uid/study/report/versions/:version/reviewers              { reviewer_user_id }
 *   POST /api/research/projects/:uid/study/report/versions/:version/reviewers/:share/remove
 * Reviewer, on its own prefix (the project paths stay owner-only):
 *   GET  /api/research/reviews                 the versions shared with me
 *   GET  /api/research/reviews/:share          one version as I may read it today, and my verdicts
 *   POST /api/research/reviews/:share/verdict  { verdict: 'approved' | 'changes_requested', note? }
 *
 * Who is a teammate (`teammate`): an active person who is not an admin and either holds the founder licence for the
 * venture's founder record, or is an accepted `owner` or `cofounder` member (`ventureMember` in services/roundCalls.ts).
 * Advisor members, Operating Partners, investors and admins by role alone never are. It is checked when a person is
 * named and again at every reviewer read and verdict, against the venture the study links to now.
 *
 * Every refusal of a reviewer read or verdict is the one 404 `review_not_found`: never shared, removed, no longer a
 * teammate, no such version, or a study no longer linked to that venture. The reviewer reads the stored version only,
 * through `presentStudyReport` as themselves, so consent to quote and their own access to the venture apply on the day.
 * Naming, removing and recording a verdict are refused in a support session and on an archived project. Receipts name
 * the action, the version, the share and the people, never report text or a verdict note; a reviewer's read is logged
 * once per reviewer and version.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { newStudyUid, studyBody, studyError, studyWriteRefusal } from './research_study_questions';
import { logAdminAction } from '../services/adminAudit';
import { heldLicences, holdsLicence } from '../services/accountLicences';
import { canAccessProject } from '../services/projectAccess';
import { ventureMember } from '../services/roundCalls';
import { presentStudyReport, type StoredPart, type StudyReportPart } from '../services/studyReport';
import { hashEmail } from '../util/hashEmail';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type Ctx = Context<{ Bindings: Env }>;
type Venture = { id: number; founder_id: number | null };
type Person = { id: number; name: string | null; email: string | null; role: string | null; founder_id: number | null; is_active: number };

/** At most this many live reviewers on one version (#7728). */
export const MAX_REVIEWERS_PER_VERSION = 20;
/** A verdict note's limit, as the table's CHECK holds it. */
export const REVIEW_NOTE_MAX = 2000;
export const REVIEW_VERDICTS = ['approved', 'changes_requested'] as const;
type Verdict = typeof REVIEW_VERDICTS[number];

const VERSION_RE = /^[1-9]\d{0,8}$/;
const SHARE_RE = /^[a-f0-9]{32}$/;

/** The venture the study links to now, or null: no link, or a venture deleted since. */
export async function studyVenture(env: Env, projectId: number): Promise<Venture | null> {
  const row = await env.DB.prepare(`SELECT v.id, v.founder_id FROM research_studies s JOIN projects v ON v.id = s.venture_project_id
    WHERE s.project_id = ? AND v.deleted_at IS NULL`).bind(projectId).first<Venture>();
  return row ? { id: Number(row.id), founder_id: row.founder_id == null ? null : Number(row.founder_id) } : null;
}

async function person(env: Env, id: number): Promise<(Person & { licences: string[] }) | null> {
  const row = await env.DB.prepare('SELECT id, name, email, role, founder_id, is_active FROM users WHERE id = ?').bind(id).first<Person>();
  if (!row) return null;
  return { ...row, id: Number(row.id), licences: await heldLicences(env.DB, { id: Number(row.id), role: String(row.role ?? '') }) };
}

/** The narrowest rule (owner answer A): the venture's founder, or an accepted owner or co-founder member. */
export async function teammate(env: Env, venture: Venture, id: number): Promise<boolean> {
  const p = await person(env, id);
  if (!p || Number(p.is_active) !== 1 || p.role === 'admin') return false;
  if (venture.founder_id != null && p.founder_id != null && Number(p.founder_id) === venture.founder_id && holdsLicence(p, 'founder')) return true;
  return ventureMember(env, venture.id, { id: p.id, role: p.role ?? '', is_active: p.is_active, licences: p.licences } as unknown as User);
}

/** Everyone who may be named on a version of this study, except its owner: names only. */
export async function candidates(env: Env, venture: Venture, ownerId: number): Promise<Array<{ user_id: number; name: string }>> {
  const ids = (await env.DB.prepare(`SELECT id FROM users WHERE is_active = 1 AND founder_id IS NOT NULL AND founder_id = ?
      UNION SELECT user_id FROM project_members WHERE project_id = ? AND status = 'accepted' AND role IN ('owner', 'cofounder')`)
    .bind(venture.founder_id, venture.id).all<{ id: number }>()).results ?? [];
  const out: Array<{ user_id: number; name: string }> = [];
  for (const id of [...new Set(ids.map((r) => Number(r.id)))].sort((a, b) => a - b)) {
    if (id === ownerId || !(await teammate(env, venture, id))) continue;
    const p = await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(id).first<{ name: string | null }>();
    out.push({ user_id: id, name: p?.name || `User ${id}` });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.user_id - b.user_id);
}

type Head = { id: number; uid: string; version: number; taken_at: string; taken_by_name: string | null };
async function versionHead(env: Env, projectId: number, raw: string | undefined): Promise<Head | null> {
  if (!VERSION_RE.test(raw ?? '')) return null;
  return env.DB.prepare(`SELECT r.id, r.uid, r.version, r.taken_at, u.name AS taken_by_name FROM research_study_reports r
    LEFT JOIN users u ON u.id = r.taken_by WHERE r.project_id = ? AND r.version = ?`).bind(projectId, Number(raw)).first<Head>();
}

/* ------------------------------------------------------------------ the owner */

const owner = new Hono<{ Bindings: Env }>();

async function ownerScope(c: Ctx) {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid') ?? '', user.id);
  if (!project) return { refused: studyError(c, 'project_not_found', 404) };
  const head = await versionHead(c.env, project.id, c.req.param('version'));
  if (!head) return { refused: refuse(c, 404, { code: 'report_version_not_found', message: 'This project has no report version with that number.' }) };
  return { user, project, head };
}

/** The venture the owner may name teammates of now, or the refusal: no linked venture, or one the owner cannot read. */
async function shareableVenture(c: Ctx, user: User, projectId: number): Promise<Venture | Response> {
  const venture = await studyVenture(c.env, projectId);
  if (!venture) return refuse(c, 409, { code: 'study_has_no_venture', message: 'Link this study to a venture before you name a reviewer.' });
  if (!(await canAccessProject(c.env, user, venture))) {
    return refuse(c, 403, { code: 'venture_not_readable', message: 'You cannot read the linked venture now, so you cannot name its teammates.' });
  }
  return venture;
}

/** Whether each named person can open the version today: the grant is live and they are still a teammate of the venture the study links to. */
async function readersNow(env: Env, projectId: number, ids: number[]): Promise<Set<number>> {
  const venture = await studyVenture(env, projectId);
  const out = new Set<number>();
  if (!venture) return out;
  for (const id of new Set(ids)) if (await teammate(env, venture, id)) out.add(id);
  return out;
}

async function reviewerBoard(env: Env, projectId: number, reportId: number) {
  const shares = (await env.DB.prepare(`SELECT s.uid, s.reviewer_user_id, r.name AS reviewer_name, g.name AS named_by, s.granted_at, s.revoked_at
      FROM research_study_report_shares s JOIN users r ON r.id = s.reviewer_user_id LEFT JOIN users g ON g.id = s.granted_by
     WHERE s.report_id = ? ORDER BY s.id DESC`).bind(reportId).all<Record<string, unknown>>()).results ?? [];
  const reviews = (await env.DB.prepare(`SELECT v.uid, s.uid AS share_uid, v.reviewer_user_id, r.name AS reviewer_name, v.verdict, v.note, v.recorded_at
      FROM research_study_report_reviews v JOIN research_study_report_shares s ON s.id = v.share_id JOIN users r ON r.id = v.reviewer_user_id
     WHERE v.report_id = ? ORDER BY v.id DESC`).bind(reportId).all<Record<string, unknown>>()).results ?? [];
  const readers = await readersNow(env, projectId, shares.filter((s) => s.revoked_at == null).map((s) => Number(s.reviewer_user_id)));
  return {
    // `live` is the grant; `can_read` is whether that person can open the version today (a departed teammate cannot).
    shares: shares.map((s) => ({ uid: s.uid, reviewer_user_id: Number(s.reviewer_user_id), reviewer_name: s.reviewer_name || `User ${s.reviewer_user_id}`,
      named_by: s.named_by ?? null, named_at: s.granted_at, removed_at: s.revoked_at ?? null, live: s.revoked_at == null,
      can_read: s.revoked_at == null && readers.has(Number(s.reviewer_user_id)) })),
    reviews: reviews.map((v) => ({ uid: v.uid, share_uid: v.share_uid, reviewer_user_id: Number(v.reviewer_user_id),
      reviewer_name: v.reviewer_name || `User ${v.reviewer_user_id}`, verdict: v.verdict, note: v.note ?? null, recorded_at: v.recorded_at })),
  };
}

const base = '/:uid/study/report/versions/:version/reviewers';

owner.get(`${base}/candidates`, async (c) => {
  const s = await ownerScope(c);
  if ('refused' in s) return s.refused;
  const venture = await shareableVenture(c, s.user, s.project.id);
  if (venture instanceof Response) return venture;
  const live = new Set(((await c.env.DB.prepare('SELECT reviewer_user_id FROM research_study_report_shares WHERE report_id = ? AND revoked_at IS NULL')
    .bind(s.head.id).all<{ reviewer_user_id: number }>()).results ?? []).map((r) => Number(r.reviewer_user_id)));
  return c.json({ version: s.head.version, candidates: (await candidates(c.env, venture, s.user.id)).map((p) => ({ ...p, named: live.has(p.user_id) })) });
});

owner.get(base, async (c) => {
  const s = await ownerScope(c);
  if ('refused' in s) return s.refused;
  return c.json({ version: s.head.version, limit: MAX_REVIEWERS_PER_VERSION, ...(await reviewerBoard(c.env, s.project.id, s.head.id)) });
});

owner.post(base, async (c) => {
  const s = await ownerScope(c);
  if ('refused' in s) return s.refused;
  const refused = studyWriteRefusal(c, s.user, s.project); if (refused) return refused;
  const body = await studyBody(c);
  const id = body?.reviewer_user_id;
  if (!Number.isSafeInteger(id) || (id as number) < 1) return refuse(c, 400, { code: 'reviewer_required', message: 'Choose one teammate to name.' });
  if (id === s.user.id) return refuse(c, 400, { code: 'cannot_name_self', message: 'You cannot name yourself as a reviewer of your own report.' });
  const venture = await shareableVenture(c, s.user, s.project.id);
  if (venture instanceof Response) return venture;
  if (!(await teammate(c.env, venture, id as number))) {
    return refuse(c, 403, { code: 'not_a_teammate', message: 'Name only the venture’s founder or an accepted co-founder.' });
  }
  const live = await c.env.DB.prepare('SELECT COUNT(*) AS n, SUM(reviewer_user_id = ?) AS mine FROM research_study_report_shares WHERE report_id = ? AND revoked_at IS NULL')
    .bind(id, s.head.id).first<{ n: number; mine: number | null }>();
  if (Number(live?.mine ?? 0) > 0) return c.json({ version: s.head.version, ...(await reviewerBoard(c.env, s.project.id, s.head.id)) });
  if (Number(live?.n ?? 0) >= MAX_REVIEWERS_PER_VERSION) {
    return refuse(c, 409, { code: 'reviewer_limit', message: `A version can have at most ${MAX_REVIEWERS_PER_VERSION} reviewers. Remove one first.` });
  }
  const uid = newStudyUid();
  // The project must still be the caller's and not archived, and the limit and the one live share are held in the write.
  const r = await c.env.DB.prepare(`INSERT INTO research_study_report_shares (uid, project_id, report_id, reviewer_user_id, granted_by)
    SELECT ?, p.id, ?, ?, ? FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived'
      AND NOT EXISTS (SELECT 1 FROM research_study_report_shares WHERE report_id = ? AND reviewer_user_id = ? AND revoked_at IS NULL)
      AND (SELECT COUNT(*) FROM research_study_report_shares WHERE report_id = ? AND revoked_at IS NULL) < ?`)
    .bind(uid, s.head.id, id, s.user.id, s.project.id, s.user.id, s.head.id, id, s.head.id, MAX_REVIEWERS_PER_VERSION).run();
  if (!r.meta.changes) return studyError(c, 'study_changed', 409);
  await logAdminAction(c.env, s.user.id, s.user.email, 'research_study_report_reviewer_named',
    { project_uid: s.project.uid, report_uid: s.head.uid, version: s.head.version, share_uid: uid, reviewer_user_id: id, named_by: s.user.id });
  return c.json({ version: s.head.version, ...(await reviewerBoard(c.env, s.project.id, s.head.id)) }, 201);
});

owner.post(`${base}/:share/remove`, async (c) => {
  const s = await ownerScope(c);
  if ('refused' in s) return s.refused;
  const refused = studyWriteRefusal(c, s.user, s.project); if (refused) return refused;
  const share = c.req.param('share') ?? '';
  const row = SHARE_RE.test(share) ? await c.env.DB.prepare('SELECT id, reviewer_user_id, revoked_at FROM research_study_report_shares WHERE uid = ? AND report_id = ?')
    .bind(share, s.head.id).first<{ id: number; reviewer_user_id: number; revoked_at: string | null }>() : null;
  if (!row) return refuse(c, 404, { code: 'reviewer_not_found', message: 'That person is not named on this version.' });
  if (row.revoked_at) return refuse(c, 409, { code: 'reviewer_removed', message: 'That person was already removed from this version.' });
  const r = await c.env.DB.prepare("UPDATE research_study_report_shares SET revoked_at = datetime('now'), revoked_by = ? WHERE id = ? AND revoked_at IS NULL")
    .bind(s.user.id, row.id).run();
  // A concurrent remove got there first: the same answer as above, and no second receipt.
  if (!r.meta.changes) return refuse(c, 409, { code: 'reviewer_removed', message: 'That person was already removed from this version.' });
  await logAdminAction(c.env, s.user.id, s.user.email, 'research_study_report_reviewer_removed',
    { project_uid: s.project.uid, report_uid: s.head.uid, version: s.head.version, share_uid: share, reviewer_user_id: Number(row.reviewer_user_id), removed_by: s.user.id });
  return c.json({ version: s.head.version, ...(await reviewerBoard(c.env, s.project.id, s.head.id)) });
});

/* ------------------------------------------------------------------ the reviewer */

const reviewer = new Hono<{ Bindings: Env }>();

type Shared = { id: number; uid: string; project_id: number; report_id: number; granted_at: string; named_by: string | null;
  title: string; status: string; version: number; taken_at: string; taken_by_name: string | null };

// One literal per query (check-sql-prepare): the caller's live shares, then one of them by uid.
const SHARED_ALL_SQL = `SELECT s.id, s.uid, s.project_id, s.report_id, s.granted_at, g.name AS named_by, p.title, p.status,
    r.version, r.taken_at, t.name AS taken_by_name
  FROM research_study_report_shares s
  JOIN research_projects p ON p.id = s.project_id
  JOIN research_study_reports r ON r.id = s.report_id AND r.project_id = s.project_id
  LEFT JOIN users g ON g.id = s.granted_by LEFT JOIN users t ON t.id = r.taken_by
 WHERE s.reviewer_user_id = ? AND s.revoked_at IS NULL ORDER BY s.id DESC`;
const SHARED_ONE_SQL = `SELECT s.id, s.uid, s.project_id, s.report_id, s.granted_at, g.name AS named_by, p.title, p.status,
    r.version, r.taken_at, t.name AS taken_by_name
  FROM research_study_report_shares s
  JOIN research_projects p ON p.id = s.project_id
  JOIN research_study_reports r ON r.id = s.report_id AND r.project_id = s.project_id
  LEFT JOIN users g ON g.id = s.granted_by LEFT JOIN users t ON t.id = r.taken_by
 WHERE s.reviewer_user_id = ? AND s.revoked_at IS NULL AND s.uid = ?`;

/** One live share of mine whose study still links to a venture I am a teammate of today; null for every other reason. */
async function myShare(env: Env, user: User, raw: string | undefined): Promise<Shared | null> {
  if (!SHARE_RE.test(raw ?? '')) return null;
  const row = await env.DB.prepare(SHARED_ONE_SQL).bind(user.id, raw).first<Shared>();
  if (!row) return null;
  const venture = await studyVenture(env, Number(row.project_id));
  return venture && await teammate(env, venture, user.id) ? row : null;
}

const notShared = (c: Ctx) => refuse(c, 404, { code: 'review_not_found', message: 'No report version is shared with you here.' });

async function myVerdicts(env: Env, shareId: number) {
  const rows = (await env.DB.prepare('SELECT uid, verdict, note, recorded_at FROM research_study_report_reviews WHERE share_id = ? ORDER BY id DESC')
    .bind(shareId).all<{ uid: string; verdict: Verdict; note: string | null; recorded_at: string }>()).results ?? [];
  return rows.map((v) => ({ uid: v.uid, verdict: v.verdict, note: v.note ?? null, recorded_at: v.recorded_at }));
}

reviewer.get('/', async (c) => {
  const user = await requireAuth(c);
  const rows = (await c.env.DB.prepare(SHARED_ALL_SQL).bind(user.id).all<Shared>()).results ?? [];
  const out = [];
  for (const row of rows) {
    const venture = await studyVenture(c.env, Number(row.project_id));
    if (!venture || !(await teammate(c.env, venture, user.id))) continue;
    const latest = await c.env.DB.prepare('SELECT verdict, recorded_at FROM research_study_report_reviews WHERE share_id = ? ORDER BY id DESC LIMIT 1')
      .bind(row.id).first<{ verdict: Verdict; recorded_at: string }>();
    out.push({ share: row.uid, study_title: row.title, version: Number(row.version), taken_at: row.taken_at, named_by: row.named_by, named_at: row.granted_at,
      my_verdict: latest ? { verdict: latest.verdict, recorded_at: latest.recorded_at } : null });
  }
  return c.json({ reviews: out });
});

/** The reviewer cannot open the owner's Library, so no citation in their read names a Library document (D7728). */
function withoutLibraryIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutLibraryIds);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => [k, k === 'document_uid' ? null : withoutLibraryIds(v)]));
}

reviewer.get('/:share', async (c) => {
  const user = await requireAuth(c);
  const row = await myShare(c.env, user, c.req.param('share'));
  if (!row) return notShared(c);
  const stored = ((await c.env.DB.prepare('SELECT part, body_json FROM research_study_report_parts WHERE report_id = ? ORDER BY position')
    .bind(row.report_id).all<{ part: StudyReportPart; body_json: string }>()).results ?? []).map((p): StoredPart => ({ part: p.part, body: JSON.parse(p.body_json) }));
  // As this reviewer may see it today: consent to quote and their own access to the venture, never the owner's.
  const parts = await presentStudyReport(c.env, user, Number(row.project_id), stored);
  const later = await c.env.DB.prepare('SELECT 1 AS yes FROM research_study_reports WHERE project_id = ? AND version > ? LIMIT 1')
    .bind(row.project_id, row.version).first<{ yes: number }>();
  try {
    // Once per reviewer and version: ids only.
    const details = JSON.stringify({ share_uid: row.uid, version: Number(row.version), reviewer_user_id: user.id });
    await c.env.DB.prepare(`INSERT INTO activity_logs (action, details, actor, user_id)
      SELECT 'research_study_report_review_opened', ?, ?, ? WHERE NOT EXISTS
        (SELECT 1 FROM activity_logs WHERE action = 'research_study_report_review_opened' AND user_id = ? AND details = ?)`)
      .bind(details, await hashEmail(user.email || ''), user.id, user.id, details).run();
  } catch (e) { console.warn('[research_study_reviews] read log failed', (e as Error)?.message); }
  return c.json({
    share: row.uid, study_title: row.title, version: Number(row.version), taken_at: row.taken_at, taken_by: row.taken_by_name,
    named_by: row.named_by, named_at: row.granted_at, later_version_exists: !!later, can_record: row.status !== 'archived' && !user.support_session,
    parts: Object.fromEntries(parts.map((p) => [p.part, withoutLibraryIds(p.body)])), verdicts: await myVerdicts(c.env, row.id),
  });
});

reviewer.post('/:share/verdict', async (c) => {
  const user = await requireAuth(c);
  const row = await myShare(c.env, user, c.req.param('share'));
  if (!row) return notShared(c);
  if (user.support_session) return refuse(c, 403, { code: 'support_read_only', message: 'Support sessions cannot record a verdict.' });
  if (row.status === 'archived') return refuse(c, 409, { code: 'project_archived', message: 'This study is archived, so no verdict can be recorded on it.' });
  const body = await studyBody(c);
  const verdict = body?.verdict;
  if (!REVIEW_VERDICTS.includes(verdict as Verdict)) return refuse(c, 400, { code: 'verdict_invalid', message: 'Choose Approved or Changes requested.' });
  if (body?.note != null && typeof body.note !== 'string') return refuse(c, 400, { code: 'note_invalid', message: 'The note must be text.' });
  const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim() : null;
  if (note && note.length > REVIEW_NOTE_MAX) return refuse(c, 400, { code: 'note_too_long', message: `Keep the note under ${REVIEW_NOTE_MAX.toLocaleString('en-US')} characters.` });
  const uid = newStudyUid();
  // The share must still be live and the project not archived when the write runs.
  const r = await c.env.DB.prepare(`INSERT INTO research_study_report_reviews (uid, share_id, report_id, reviewer_user_id, verdict, note)
    SELECT ?, s.id, s.report_id, s.reviewer_user_id, ?, ? FROM research_study_report_shares s JOIN research_projects p ON p.id = s.project_id
     WHERE s.id = ? AND s.reviewer_user_id = ? AND s.revoked_at IS NULL AND p.status <> 'archived'`)
    .bind(uid, verdict, note, row.id, user.id).run();
  if (!r.meta.changes) return notShared(c);
  await logAdminAction(c.env, user.id, user.email, 'research_study_report_verdict_recorded',
    { share_uid: row.uid, version: Number(row.version), review_uid: uid, verdict, reviewer_user_id: user.id });
  return c.json({ uid, verdict, verdicts: await myVerdicts(c.env, row.id) }, 201);
});

export { owner as studyReviewOwnerRouter, reviewer as studyReviewerRouter };

export const mount: RouteMount[] = [
  { path: '/api/research/projects', router: owner },
  { path: '/api/research/reviews', router: reviewer },
];
