/**
 * D7726 (#7726): a study's completeness and what needs another look, at `/api/research/projects`. Owner scope through
 * `checkProjectOwner` (another member's project is 404); a write on an archived project is 409 and a support session
 * reads only. The reads are `services/studyStatus.ts`; every reference is read through the D7721 registry, never
 * stored. Each acknowledgement commits with its review row and a receipt, which never holds the note.
 *
 *   GET  /study-review-counts?projects=a,b      needs-review counts for up to 20 of the caller's projects, one request
 *   GET  /:uid/study/completeness              the seven topics: a state and the stored facts behind it
 *   GET  /:uid/study/needs-review              references, pinned sizing inputs and findings that need another look
 *   POST /:uid/study/refs/:refUid/acknowledge  re-pin to the current version, with a required note
 *   GET  /:uid/study/review-history            the review rows, each earlier pin read through its resolver
 */
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import projects, { checkProjectOwner } from './research_projects';
import { readText } from './research_studies';
import { newStudyUid, studyBody, studyError, studyWriteRefusal, type StudyContext } from './research_study_questions';
import { refuse } from '../util/refusal';
import { hashEmail } from '../util/hashEmail';
import type { RouteMount } from '../util/routeRegistry';
import { resolveStudyRefs } from '../services/studyRefs/registry';
import type { StoredStudyRef } from '../services/studyRefs/types';
import {
  flaggedRefs, liveRef, locateRepin, needsReviewCounts, repinTarget, studyCompleteness, studyNeedsReview, supersededInputKeys,
} from '../services/studyStatus';

const status = new Hono<{ Bindings: Env }>();
export const REVIEW_NOTE_LIMIT = 2000;
export const COUNTS_PROJECT_MAX = 20;
export const HISTORY_PAGE_DEFAULT = 50;
export const HISTORY_PAGE_MAX = 100;
const UID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const REFUSALS = {
  invalid_review: 'Acknowledging a reference needs a note of 1 to 2,000 characters.',
  ref_not_found: 'There is no such live reference on this project.',
  ref_not_repinnable: 'This reference cannot be re-pinned: its record is gone, you can no longer read it, or no current version is kept. You can remove it.',
  ref_already_current: 'This reference is already pinned to the current version and nothing under it changed.',
  ref_source_unreadable: 'The record could not be read just now. Try again.',
  invalid_counts_request: 'Name 1 to 20 of your projects by uid, separated by commas.',
  invalid_history_filter: 'Ask for a page size from 1 to 100.',
} as const;
type RefusalCode = keyof typeof REFUSALS;
const statusError = (c: StudyContext, code: RefusalCode, s: 400 | 404 | 409 | 503 = 400) => refuse(c, s, { code, message: REFUSALS[code] });

/** The receipt, in the same batch as the change and written only when it changed a row. No note. */
async function receipt(env: Env, user: User, action: string, details: Record<string, unknown>) {
  return env.DB.prepare('INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, ?, ?, ? WHERE changes() > 0')
    .bind(action, JSON.stringify(details), await hashEmail(String(user.email || '')), user.id);
}

status.get('/study-review-counts', async (c) => {
  const user = await requireAuth(c);
  const raw = String(c.req.query('projects') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const uids = [...new Set(raw)];
  if (!uids.length || uids.length > COUNTS_PROJECT_MAX || uids.some((u) => !UID_RE.test(u))) return statusError(c, 'invalid_counts_request');
  // Only the caller's own projects; anyone else's uid is left out, as if it did not exist.
  const own = (await c.env.DB.prepare(`SELECT id, uid FROM research_projects WHERE owner_user_id = ? AND uid IN (SELECT value FROM json_each(?))`)
    .bind(user.id, JSON.stringify(uids)).all<{ id: number; uid: string }>()).results ?? [];
  return c.json({ counts: await needsReviewCounts(c.env, user, own.map((p) => ({ id: Number(p.id), uid: p.uid }))), cap: COUNTS_PROJECT_MAX });
});

status.get('/:uid/study/completeness', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  return c.json(await studyCompleteness(c.env, project.id));
});

status.get('/:uid/study/needs-review', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  return c.json(await studyNeedsReview(c.env, user, project.id));
});

status.post('/:uid/study/refs/:refUid/acknowledge', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  const refused = studyWriteRefusal(c, user, project); if (refused) return refused;
  const b = await studyBody(c);
  const note = readText('note', b?.note, REVIEW_NOTE_LIMIT);
  if (!b || note.error || !note.value) return statusError(c, 'invalid_review');
  const row = await liveRef(c.env, project.id, c.req.param('refUid'));
  if (!row) return statusError(c, 'ref_not_found', 404);
  const [flag] = await flaggedRefs(c.env, user, [row]);
  if (!flag) return statusError(c, 'ref_already_current', 409);
  const { res, inputs } = flag;
  const current = repinTarget(res);
  let next = { source_key: row.source_key, pinned_version: row.pinned_version, label: row.label, pinned_summary: row.pinned_summary };
  let seen: string[] | null = null;
  if (current != null && current !== row.pinned_version) {
    let target;
    try { target = await locateRepin(c.env, user, row, current); }
    catch (e) { return refuse(c, 503, { code: 'ref_source_unreadable', message: REFUSALS.ref_source_unreadable, raw: e }); }
    if (!target) return statusError(c, 'ref_not_repinnable', 409);
    next = { source_key: target.source_key, pinned_version: target.pinned_version, label: target.label.trim().slice(0, 200) || row.label, pinned_summary: null };
  } else if (res.state === 'ok' && inputs.length) {
    // Still the newest version, but an input was superseded: record what the owner saw; the pin stays.
    seen = supersededInputKeys(inputs);
  } else {
    // Gone, refused, or no current version kept: it cannot be re-pinned; it can be removed.
    return statusError(c, 'ref_not_repinnable', 409);
  }
  const reviewUid = newStudyUid();
  const r = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE research_study_refs SET source_key = ?, pinned_version = ?, label = ?, pinned_summary = ?
      WHERE id = ? AND project_id = ? AND source_key = ? AND pinned_version = ? AND removed_at IS NULL
        AND (SELECT MAX(v.id) FROM research_study_ref_reviews v WHERE v.ref_id = research_study_refs.id) IS ?
        AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = project_id AND p.owner_user_id = ? AND p.status <> 'archived')`)
      .bind(next.source_key, next.pinned_version, next.label, next.pinned_summary, row.id, project.id, row.source_key,
        row.pinned_version, row.latest_review_id, user.id),
    c.env.DB.prepare(`INSERT INTO research_study_ref_reviews (uid, project_id, ref_id, earlier_source_key, earlier_version, new_source_key,
        new_version, inputs_seen_json, note, reviewed_by) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
      .bind(reviewUid, project.id, row.id, row.source_key, row.pinned_version, next.source_key, next.pinned_version,
        seen ? JSON.stringify(seen) : null, note.value, user.id),
    await receipt(c.env, user, 'research_study_ref_acknowledged', {
      project_uid: project.uid, ref_uid: row.uid, kind: row.kind, earlier_version: row.pinned_version, new_version: next.pinned_version,
      inputs_seen: seen?.length ?? 0 }),
  ]);
  if (!r[0].meta.changes) return studyError(c, 'study_changed', 409);
  return c.json({ review: { uid: reviewUid, ref_uid: row.uid, kind: row.kind, earlier_version: row.pinned_version,
    new_version: next.pinned_version, repinned: next.pinned_version !== row.pinned_version || next.source_key !== row.source_key,
    inputs_seen: seen?.length ?? 0, note: note.value } }, 201);
});

status.get('/:uid/study/review-history', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  const q = c.req.query();
  const limit = q.limit == null || q.limit === '' ? HISTORY_PAGE_DEFAULT : Number(q.limit);
  const offset = q.offset == null || q.offset === '' ? 0 : Number(q.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE_MAX || !Number.isInteger(offset) || offset < 0 || offset > 100_000) {
    return statusError(c, 'invalid_history_filter');
  }
  const total = await c.env.DB.prepare('SELECT count(*) AS n FROM research_study_ref_reviews WHERE project_id = ?').bind(project.id).first<{ n: number }>();
  const rows = (await c.env.DB.prepare(`SELECT v.id, v.uid, v.earlier_source_key, v.earlier_version, v.new_version, v.inputs_seen_json, v.note,
      v.reviewed_at, r.uid AS ref_uid, r.kind, r.owner_user_id, r.venture_project_id, (r.removed_at IS NOT NULL) AS ref_removed
    FROM research_study_ref_reviews v JOIN research_study_refs r ON r.id = v.ref_id
    WHERE v.project_id = ? ORDER BY v.id DESC LIMIT ? OFFSET ?`).bind(project.id, limit, offset).all<Record<string, any>>()).results ?? [];
  // The earlier pin stays readable: each one is resolved through its kind's resolver, under the source's rule now.
  const earlier: StoredStudyRef[] = rows.map((v) => ({ id: Number(v.id), owner_user_id: Number(v.owner_user_id), kind: String(v.kind),
    source_key: String(v.earlier_source_key), venture_project_id: v.venture_project_id == null ? null : Number(v.venture_project_id),
    pinned_version: String(v.earlier_version), pinned_summary: null }));
  const answers = await resolveStudyRefs(c.env, user, earlier);
  const reviews = rows.map((v) => {
    const res = answers.get(Number(v.id)) ?? { state: 'unreadable' as const };
    let inputsSeen = 0;
    try { inputsSeen = v.inputs_seen_json ? (JSON.parse(v.inputs_seen_json) as unknown[]).length : 0; } catch { inputsSeen = 0; }
    return {
      uid: v.uid, ref_uid: v.ref_uid, kind: v.kind, ref_removed: !!v.ref_removed, earlier_version: v.earlier_version, new_version: v.new_version,
      inputs_seen: inputsSeen, note: v.note, reviewed_at: v.reviewed_at,
      earlier: res.state === 'ok' ? { state: 'ok', label: res.label, pinned: res.pinned } : { state: res.state },
    };
  });
  return c.json({ reviews, total: Number(total?.n ?? 0), limit, offset });
});

export const mount: RouteMount = { path: '/api/research/projects', router: status, before: [projects] };
export default status;
