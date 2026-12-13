/**
 * D7727 (#7727): a study's report — the live assembly, numbered immutable versions, and each version's Markdown and
 * evidence CSV. Owner-only: every handler reads the project through `checkProjectOwner`, so another member's project
 * is 404 like one that does not exist. Taking a version is the owner's, in person (a support session is refused
 * `support_read_only`) and refused on an archived project (`project_archived`); reading versions stays allowed.
 *
 * Every read and every file runs `presentStudyReport` on the stored parts, so consent to quote, the venture's read
 * check and the data-room rule are applied again now, also to a version taken earlier. The files exist only for a
 * numbered version and name it. Receipts name the action, the version and the person, never report text.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { newStudyUid, studyError, studyWriteRefusal, type StudyContext } from './research_study_questions';
import { logAdminAction } from '../services/adminAudit';
import { refuse } from '../util/refusal';
import { csvResponse, toSafeCsv } from '../services/csv';
import {
  EVIDENCE_CSV_HEADER, STUDY_REPORT_PARTS, STUDY_REPORT_PART_BYTES_MAX, assembleStudyReport, evidenceRows, exportableSources,
  presentStudyReport, reportMarkdown, serialiseParts, type StoredPart, type StudyReportPart,
} from '../services/studyReport';
import type { RouteMount } from '../util/routeRegistry';

const reports = new Hono<{ Bindings: Env }>();
type Ctx = StudyContext;
type Header = { id: number; uid: string; version: number; part_count: number; bytes: number; taken_by: number; taken_at: string; taken_by_name: string | null };

async function owned(c: Ctx) {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid') ?? '', user.id);
  return { user, project };
}

const VERSION_RE = /^[1-9]\d{0,8}$/;
async function versionOf(c: Ctx, projectId: number) {
  const raw = c.req.param('version') ?? '';
  if (!VERSION_RE.test(raw)) return null;
  return c.env.DB.prepare(`SELECT r.id, r.uid, r.version, r.part_count, r.bytes, r.taken_by, r.taken_at, u.name AS taken_by_name
    FROM research_study_reports r LEFT JOIN users u ON u.id = r.taken_by WHERE r.project_id = ? AND r.version = ?`)
    .bind(projectId, Number(raw)).first<Header>();
}

async function storedParts(c: Ctx, reportId: number): Promise<StoredPart[]> {
  const rows = (await c.env.DB.prepare('SELECT part, body_json FROM research_study_report_parts WHERE report_id = ? ORDER BY position')
    .bind(reportId).all<{ part: StudyReportPart; body_json: string }>()).results ?? [];
  return rows.map((r) => ({ part: r.part, body: JSON.parse(r.body_json) }));
}

const headDto = (h: Header) => ({ uid: h.uid, version: h.version, part_count: h.part_count, bytes: h.bytes, taken_at: h.taken_at, taken_by: h.taken_by_name });
const notFound = (c: Ctx) => studyError(c, 'project_not_found', 404);
const versionNotFound = (c: Ctx) => refuse(c, 404, { code: 'report_version_not_found', message: 'This project has no report version with that number.' });

reports.get('/:uid/study/report', async (c) => {
  const { user, project } = await owned(c);
  if (!project) return notFound(c);
  const parts = await presentStudyReport(c.env, user, project.id, await assembleStudyReport(c.env, user, project));
  return c.json({ version: null, parts: Object.fromEntries(parts.map((p) => [p.part, p.body])) });
});

reports.get('/:uid/study/report/versions', async (c) => {
  const { project } = await owned(c);
  if (!project) return notFound(c);
  const rows = (await c.env.DB.prepare(`SELECT r.id, r.uid, r.version, r.part_count, r.bytes, r.taken_by, r.taken_at, u.name AS taken_by_name
    FROM research_study_reports r LEFT JOIN users u ON u.id = r.taken_by WHERE r.project_id = ? ORDER BY r.version DESC`).bind(project.id).all<Header>()).results ?? [];
  return c.json({ versions: rows.map(headDto) });
});

reports.post('/:uid/study/report/versions', async (c) => {
  const { user, project } = await owned(c);
  if (!project) return notFound(c);
  const refused = studyWriteRefusal(c, user, project); if (refused) return refused;
  const parts = await assembleStudyReport(c.env, user, project);
  const ser = serialiseParts(parts);
  // A study over a part's cap is refused, naming the part; nothing is written and nothing is cut.
  if ('over' in ser) return refuse(c, 413, { code: 'report_part_too_large', message: `The ${ser.over.replace(/_/g, ' ')} part is over the ${STUDY_REPORT_PART_BYTES_MAX.toLocaleString('en-US')}-byte limit for one part of a version.`, extra: { part: ser.over } });
  let taken: { uid: string; version: number } | null = null;
  for (let attempt = 0; attempt < 2 && !taken; attempt++) {
    const uid = newStudyUid();
    try {
      // The number is assigned inside the INSERT; project plus version is unique. The project must still be the
      // caller's and not archived when the write runs.
      const r = await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO research_study_reports (uid, project_id, version, part_count, bytes, taken_by)
          SELECT ?, p.id, COALESCE((SELECT MAX(version) FROM research_study_reports WHERE project_id = p.id), 0) + 1, ?, ?, ?
            FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived'`)
          .bind(uid, ser.rows.length, ser.bytes, user.id, project.id, user.id),
        ...ser.rows.map((row, i) => c.env.DB.prepare(`INSERT INTO research_study_report_parts (report_id, position, part, body_json)
          SELECT id, ?, ?, ? FROM research_study_reports WHERE uid = ?`).bind(i + 1, row.part, row.json, uid)),
      ]);
      if (!r[0].meta.changes) return studyError(c, 'study_changed', 409);
      const head = await c.env.DB.prepare('SELECT version FROM research_study_reports WHERE uid = ?').bind(uid).first<{ version: number }>();
      taken = { uid, version: Number(head?.version) };
    } catch (e) {
      // Two takes at once: the loser's number is taken, so it is read again once.
      if (attempt === 0 && /UNIQUE/i.test(String((e as Error)?.message))) continue;
      return refuse(c, 500, { code: 'report_version_not_saved', message: 'The version could not be saved. Try again.', raw: e });
    }
  }
  if (!taken) return refuse(c, 409, { code: 'report_version_conflict', message: 'Another version was taken at the same moment. Try again.' });
  await logAdminAction(c.env, user.id, user.email, 'research_study_report_version_taken',
    { project_uid: project.uid, report_uid: taken.uid, version: taken.version, taken_by: user.id });
  return c.json({ uid: taken.uid, version: taken.version, parts: STUDY_REPORT_PARTS }, 201);
});

reports.get('/:uid/study/report/versions/:version', async (c) => {
  const { user, project } = await owned(c);
  if (!project) return notFound(c);
  const head = await versionOf(c, project.id);
  if (!head) return versionNotFound(c);
  const parts = await presentStudyReport(c.env, user, project.id, await storedParts(c, head.id));
  const latest = await c.env.DB.prepare('SELECT MAX(version) AS v FROM research_study_reports WHERE project_id = ?').bind(project.id).first<{ v: number }>();
  return c.json({ ...headDto(head), later_version_exists: Number(latest?.v) > head.version, latest_version: Number(latest?.v),
    parts: Object.fromEntries(parts.map((p) => [p.part, p.body])) });
});

async function exportOf(c: Ctx, file: 'export.md' | 'evidence.csv') {
  const { user, project } = await owned(c);
  if (!project) return notFound(c);
  const head = await versionOf(c, project.id);
  if (!head) return versionNotFound(c);
  const parts = await presentStudyReport(c.env, user, project.id, await storedParts(c, head.id));
  const sources = await exportableSources(c.env, parts);
  await logAdminAction(c.env, user.id, user.email, 'research_study_report_exported',
    { project_uid: project.uid, report_uid: head.uid, version: head.version, file, exported_by: user.id });
  const name = `study-report-${project.uid}-v${head.version}`;
  if (file === 'evidence.csv') return csvResponse(toSafeCsv(EVIDENCE_CSV_HEADER, evidenceRows(head.version, parts, sources)), `${name}-evidence.csv`);
  const body = reportMarkdown({ project_title: project.title, version: head.version, taken_at: head.taken_at, taken_by: head.taken_by_name }, parts, sources);
  return new Response(body, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.md"`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
reports.get('/:uid/study/report/versions/:version/export.md', (c) => exportOf(c, 'export.md'));
reports.get('/:uid/study/report/versions/:version/evidence.csv', (c) => exportOf(c, 'evidence.csv'));

export const mount: RouteMount = { path: '/api/research/projects', router: reports };
export default reports;
