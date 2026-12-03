/**
 * D7721 (#7721): study references at `/api/research/projects/:uid/study/refs` — a Research Project's pointers at
 * records other modules keep, pinned to the version relied on, each read through its source module's own access
 * rule (the resolvers in `services/studyRefs/`). Owner scope through `checkProjectOwner`; a write on an archived
 * project is 409 and a support session reads only. Each add and remove commits with its receipt, which never holds
 * the note.
 *
 *   POST   /:uid/study/refs           add one reference
 *   GET    /:uid/study/refs           the live references, each resolved for the caller (?segment=&topic=&limit=&offset=)
 *   DELETE /:uid/study/refs/:refUid   mark one removed; the row stays
 */
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { readText } from './research_studies';
import { newStudyUid, studyBody, studyError, studyWriteRefusal, type StudyContext } from './research_study_questions';
import { refuse } from '../util/refusal';
import { hashEmail } from '../util/hashEmail';
import type { RouteMount } from '../util/routeRegistry';
import { resolveStudyRefs, studyRefKind } from '../services/studyRefs/registry';
import { SOURCE_KEY_MAX, STUDY_REF_TOPICS, type StoredStudyRef, type StudyRefResolution } from '../services/studyRefs/types';

const refs = new Hono<{ Bindings: Env }>();
export const REF_TEXT_LIMIT = 2000;
export const REF_PAGE_DEFAULT = 50;
export const REF_PAGE_MAX = 100;
const KIND_RE = /^[a-z][a-z0-9_]{0,39}$/;

const REFUSALS = {
  invalid_ref: 'The reference needs a kind, a source key and one of the study topics.',
  unknown_ref_kind: 'That is not a kind of record a study can refer to.',
  ref_kind_not_available: 'References to that kind of record are not built yet.',
  ref_topic_not_served: 'That kind of record does not serve this study topic.',
  ref_segment_not_found: 'That segment is not a live segment of this study.',
  ref_source_not_found: 'There is no such record that you can read.',
  ref_source_unreadable: 'The record could not be read just now. Try again.',
  study_ref_limit: 'This project already holds the most live references it can.',
  ref_not_found: 'There is no such live reference on this project.',
  invalid_ref_filter: 'Filter by one of the study topics, one of this study’s segments, and a page size from 1 to 100.',
} as const;
type RefusalCode = keyof typeof REFUSALS;
const refError = (c: StudyContext, code: RefusalCode, status: 400 | 404 | 409 | 503 = 400) => refuse(c, status, { code, message: REFUSALS[code] });

interface RefRow extends StoredStudyRef {
  uid: string; topic: string; label: string; note: string | null; quality_rationale: string | null; added_at: string;
  segment_uid: string | null;
}

/** What the caller sees of one reference. A refused one is its uid, kind and state, and nothing else stored on it. */
export function refItem(row: RefRow, res: StudyRefResolution) {
  if (res.state === 'refused') return { uid: row.uid, kind: row.kind, state: 'refused' as const };
  const base = {
    uid: row.uid, kind: row.kind, state: res.state, topic: row.topic, segment_uid: row.segment_uid, label: row.label,
    note: row.note, quality_rationale: row.quality_rationale, added_at: row.added_at, pinned_version: row.pinned_version,
  };
  if (res.state === 'ok') {
    return { ...base, source_label: res.label, current_version: res.current_version,
      is_current: res.current_version === row.pinned_version, pinned: res.pinned };
  }
  if (res.state === 'unreadable') {
    return { ...base, reason: res.reason ?? 'source_read_failed', current_version: res.current_version ?? null };
  }
  return base;
}


async function resolvedItems(env: Env, user: User, rows: RefRow[]) {
  const answers = await resolveStudyRefs(env, user, rows);
  return rows.map((r) => refItem(r, answers.get(r.id) ?? { state: 'unreadable' }));
}

/** The receipt, in the same batch as the change and written only when it changed a row. No note, no label. */
async function receipt(env: Env, user: User, action: string, details: Record<string, unknown>) {
  return env.DB.prepare('INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, ?, ?, ? WHERE changes() > 0')
    .bind(action, JSON.stringify(details), await hashEmail(String(user.email || '')), user.id);
}

const liveSegment = (env: Env, projectId: number, uid: string) => env.DB.prepare(
  'SELECT id FROM research_study_segments WHERE project_id = ? AND uid = ? AND archived_at IS NULL',
).bind(projectId, uid).first<{ id: number }>();

refs.post('/:uid/study/refs', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  const refused = studyWriteRefusal(c, user, project); if (refused) return refused;
  const b = await studyBody(c);
  if (!b || typeof b.kind !== 'string' || !KIND_RE.test(b.kind) || typeof b.source_key !== 'string'
    || !b.source_key.trim() || b.source_key.length > SOURCE_KEY_MAX || !(STUDY_REF_TOPICS as readonly string[]).includes(String(b.topic))
    || (b.segment_uid != null && typeof b.segment_uid !== 'string')) return refError(c, 'invalid_ref');
  const note = readText('note', b.note, REF_TEXT_LIMIT);
  const rationale = readText('quality_rationale', b.quality_rationale, REF_TEXT_LIMIT);
  if (note.error || rationale.error) return refError(c, 'invalid_ref');
  const kind = studyRefKind(b.kind);
  if (!kind) return refError(c, 'unknown_ref_kind');
  if (!kind.available) return refError(c, 'ref_kind_not_available');
  if (!(kind.topics as readonly string[]).includes(String(b.topic))) return refError(c, 'ref_topic_not_served');
  let segmentId: number | null = null;
  if (b.segment_uid != null) {
    const s = await liveSegment(c.env, project.id, b.segment_uid as string);
    if (!s) return refError(c, 'ref_segment_not_found');
    segmentId = Number(s.id);
  }
  // A missing record and one the caller may not read get the same answer; a failed read is its own.
  let target;
  try { target = await kind.locate(c.env, user, b.source_key.trim()); }
  catch (e) { return refuse(c, 503, { code: 'ref_source_unreadable', message: REFUSALS.ref_source_unreadable, raw: e }); }
  if (!target) return refError(c, 'ref_source_not_found', 404);
  // Only a resolver writes a summary, only from the fields its kind declares. A body's `pinned_summary` is never read.
  const summary = kind.summary_fields.length && target.pinned_summary
    ? JSON.stringify(Object.fromEntries(kind.summary_fields.filter((f) => f in target.pinned_summary!).map((f) => [f, target.pinned_summary![f]])))
    : null;
  const requiresLinkedVenture = 'requiresLinkedVenture' in kind && kind.requiresLinkedVenture === true;
  const uid = newStudyUid();
  try {
    const r = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO research_study_refs (uid, project_id, owner_user_id, segment_id, topic, kind, source_key,
          venture_project_id, pinned_version, label, pinned_summary, note, quality_rationale, added_by)
        SELECT ?, p.id, p.owner_user_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM research_projects p
         WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived'
           AND (? = 0 OR EXISTS (SELECT 1 FROM research_studies st WHERE st.project_id = p.id AND st.venture_project_id = ?))
           AND (? IS NULL OR EXISTS (SELECT 1 FROM research_study_segments s WHERE s.id = ? AND s.project_id = p.id AND s.archived_at IS NULL))`)
        .bind(uid, segmentId, b.topic, kind.kind, target.source_key, target.venture_project_id, target.pinned_version,
          target.label.trim().slice(0, 200) || kind.kind, summary, note.value ?? null, rationale.value ?? null, user.id,
          project.id, user.id, Number(requiresLinkedVenture), target.venture_project_id, segmentId, segmentId),
      await receipt(c.env, user, 'research_study_ref_added', { project_uid: project.uid, ref_uid: uid, kind: kind.kind, topic: b.topic }),
    ]);
    if (!r[0].meta.changes) {
      if (requiresLinkedVenture) {
        const linked = await c.env.DB.prepare(
          'SELECT 1 FROM research_studies WHERE project_id = ? AND venture_project_id = ?',
        ).bind(project.id, target.venture_project_id).first();
        if (!linked) return refError(c, 'ref_source_not_found', 404);
      }
      return studyError(c, 'study_changed', 409);
    }
  } catch (e) {
    if (String(e).includes('study_ref_limit')) return refError(c, 'study_ref_limit', 409);
    throw e;
  }
  const row = await c.env.DB.prepare(`SELECT r.id, r.uid, r.owner_user_id, r.kind, r.source_key, r.venture_project_id, r.pinned_version, r.pinned_summary,
    r.topic, r.label, r.note, r.quality_rationale, r.added_at, s.uid AS segment_uid
  FROM research_study_refs r LEFT JOIN research_study_segments s ON s.id = r.segment_id WHERE r.uid = ?`).bind(uid).first<RefRow>();
  const [item] = await resolvedItems(c.env, user, row ? [row] : []);
  return c.json({ ref: item ?? null }, 201);
});

refs.get('/:uid/study/refs', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  const q = c.req.query();
  const topic = q.topic?.trim() || null;
  const limit = q.limit == null || q.limit === '' ? REF_PAGE_DEFAULT : Number(q.limit);
  const offset = q.offset == null || q.offset === '' ? 0 : Number(q.offset);
  if ((topic && !(STUDY_REF_TOPICS as readonly string[]).includes(topic)) || !Number.isInteger(limit) || limit < 1
    || limit > REF_PAGE_MAX || !Number.isInteger(offset) || offset < 0 || offset > 100_000) return refError(c, 'invalid_ref_filter');
  let segmentId: number | null = null;
  if (q.segment) {
    const s = await liveSegment(c.env, project.id, q.segment);
    if (!s) return refError(c, 'invalid_ref_filter');
    segmentId = Number(s.id);
  }
  const binds = [project.id, topic, topic, segmentId, segmentId];
  const total = await c.env.DB.prepare(`SELECT count(*) AS n FROM research_study_refs r
    WHERE r.project_id = ? AND r.removed_at IS NULL AND (? IS NULL OR r.topic = ?) AND (? IS NULL OR r.segment_id = ?)`).bind(...binds).first<{ n: number }>();
  const rows = (await c.env.DB.prepare(`SELECT r.id, r.uid, r.owner_user_id, r.kind, r.source_key, r.venture_project_id, r.pinned_version, r.pinned_summary,
    r.topic, r.label, r.note, r.quality_rationale, r.added_at, s.uid AS segment_uid
  FROM research_study_refs r LEFT JOIN research_study_segments s ON s.id = r.segment_id
    WHERE r.project_id = ? AND r.removed_at IS NULL AND (? IS NULL OR r.topic = ?) AND (? IS NULL OR r.segment_id = ?) ORDER BY r.id LIMIT ? OFFSET ?`)
    .bind(...binds, limit, offset).all<RefRow>()).results ?? [];
  return c.json({ refs: await resolvedItems(c.env, user, rows), total: Number(total?.n ?? 0), limit, offset });
});

refs.delete('/:uid/study/refs/:refUid', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  const refused = studyWriteRefusal(c, user, project); if (refused) return refused;
  const refUid = c.req.param('refUid');
  const r = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE research_study_refs SET removed_at = datetime('now')
      WHERE project_id = ? AND uid = ? AND removed_at IS NULL
        AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = project_id AND p.owner_user_id = ? AND p.status <> 'archived')`)
      .bind(project.id, refUid, user.id),
    await receipt(c.env, user, 'research_study_ref_removed', { project_uid: project.uid, ref_uid: refUid }),
  ]);
  if (!r[0].meta.changes) return refError(c, 'ref_not_found', 404);
  return c.json({ removed: refUid });
});

export const mount: RouteMount = { path: '/api/research/projects', router: refs };
export default refs;
