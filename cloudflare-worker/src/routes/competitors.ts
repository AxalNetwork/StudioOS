/**
 * Competitor Analysis API — `/api/competitors`.
 *
 * In-house, Cloudflare-native competitive intelligence: discovery + controlled
 * public-web crawl (services/webFetch.ts) + Workers AI synthesis
 * (services/competitorAnalysis.ts), persisted in D1. No paid third-party APIs.
 *
 * All rows are scoped to the authenticated user. Analyses can be re-run,
 * edited, exported (JSON / markdown), and extended with manual competitors.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { getSQL } from '../db';
import { requireAuth } from '../auth';
import { railFor } from '../util/railContext';
import { canAccessProject } from '../services/projectAccess';
import { ensureCompetitorSchema } from '../services/competitorSchema';
import { CandidateRefused, insertManualCandidate } from './_competitor_writes';
import {
  COMPANIES_OPTIONS,
  COMPANIES_PAGE,
  analysisRecord,
  runCompetitorAnalysis,
  collectCandidateCrawl,
  sourceKind,
  evidenceOf,
  isSubjectMatch,
  LEAD_NEEDS,
  type AnalysisInputs,
  type AnalysisSubject,
  type Evidence,
  type AnalysisResult,
  type Candidate,
  type Lead,
  type AnalysisOutput,
} from '../services/competitorAnalysis';
import { contextForRun, contextLines, contextWithoutRecord, fillFromContext, storedContext, type RunContext } from '../services/competitorRunContext';
import { classIsMembers, contentHash, readClass, type StoredClass } from '../services/competitorClasses';
import { fetchPage } from '../services/webFetch';
import { identityForRead, readRecords, hostOf, type DirectoryRecord } from '../services/competitorDirectoryLink';
import { refuse } from '../util/refusal';
import { COMPANY_REVIEW_REASONS, NO_COMPANY_REVIEW, REACHABLE_COMPANIES } from '../services/researchCompanyRead';
import { admitsCompanies, companyFieldsFor, refuseCompanies } from '../services/researchCompanyReadAccess';
import type { Context } from 'hono';

const competitors = new Hono<{ Bindings: Env }>();

function nowIso(): string {
  return new Date().toISOString();
}

function coerceInputs(body: Record<string, unknown>): AnalysisInputs {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return {
    market: str(body.market),
    target_customer: str(body.target_customer),
    geography: str(body.geography),
    known_competitors: str(body.known_competitors),
    problem: str(body.problem),
    region_focus: str(body.region_focus) || 'Global',
    depth: body.depth === 'deep' ? 'deep' : 'quick',
    nudge: str(body.nudge),
  };
}

/** Map a project row into analysis input defaults (prefill "From my startup"). */
function inputsFromProject(project: Record<string, unknown>): AnalysisInputs {
  const s = (v: unknown) => (v == null ? '' : String(v));
  return {
    market: s(project.sector) || s(project.name),
    target_customer: s(project.target_customer) || '',
    geography: s(project.geography) || '',
    known_competitors: s(project.competitors) || '',
    problem: s(project.problem_statement) || s(project.description) || '',
    region_focus: 'Global',
    depth: 'quick',
    nudge: '',
  };
}

/**
 * D7175: the directory company a run is about. The uid is checked against a
 * fixed character set before it reaches SQL (bound there regardless). Null
 * when none was sent (a custom market); a refusal when it names no company or
 * the directory could not be read, because a run must not start on a subject
 * nobody could look up.
 */
const SUBJECT_UID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
type SubjectRow = { uid: string; name: string; website: string | null; source_name: string | null; as_of: string | null; website_verified_at: string | null };

/**
 * D7823 (#7823): a company subject's state, one vocabulary for the run, the list and the export.
 *   listed     served by the directory (REACHABLE_COMPANIES), not held
 *   held       served, under a hold; its reason is the ledger's sentence
 *   withdrawn  not served because the review ledger withdrew or excluded it; only its uid, status and reason are read
 *   removed    not served and never reviewed: the record left the directory (RS-15 C's sentence, and only for this)
 * A failed read is `unreadable` in each caller, never one of these.
 */
export type SubjectState = 'listed' | 'held' | 'withdrawn' | 'removed';
type SubjectRead = { uid: string; state: SubjectState; row: SubjectRow | null; reason: string | null };

// One statement for any number of uids: the served row when there is one, and the ledger's status when there is not.
const SUBJECT_ROWS_SQL = `WITH requested AS (SELECT DISTINCT value AS uid FROM json_each(?))
  SELECT q.uid AS requested_uid, c.uid, c.name, c.website, c.source_name, c.as_of, c.website_verified_at,
         c.review_status, c.reason, r.status AS ledger_status, r.reason_code AS ledger_reason
    FROM requested q LEFT JOIN ${REACHABLE_COMPANIES} c ON c.uid = q.uid
    LEFT JOIN research_company_reviews r ON r.uid = q.uid`;

function subjectRead(uid: string, x: Record<string, any> | undefined): SubjectRead {
  if (x?.uid) {
    const row: SubjectRow = { uid: x.uid, name: x.name, website: x.website ?? null, source_name: x.source_name ?? null, as_of: x.as_of ?? null, website_verified_at: x.website_verified_at ?? null };
    return { uid, state: x.review_status === 'held' ? 'held' : 'listed', row, reason: x.review_status === 'held' ? (x.reason ?? null) : null };
  }
  if (x?.ledger_status === 'withdrawn' || x?.ledger_status === 'excluded') {
    const code = x.ledger_reason as keyof typeof COMPANY_REVIEW_REASONS | null;
    return { uid, state: 'withdrawn', row: null, reason: (code && COMPANY_REVIEW_REASONS[code]) || NO_COMPANY_REVIEW };
  }
  return { uid, state: 'removed', row: null, reason: null };
}

/**
 * D7824 (analysis, Q2 A and Q3 A): the directory fields of an analysis answer. An account the Companies rule does not
 * admit keeps opening its own analyses with what it saved, and gets none of these: no directory link on a candidate,
 * no subject uid, and no fresh subject name or state. Each is left out and named in `withheld`.
 */
export const ANALYSIS_DIRECTORY_KEYS = ['directory_uid', 'directory_match', 'subject_uid', 'subject_name', 'subject_state', 'subject_names', 'subject_sources',
  // D7836: a row's stored identity.
  'directory_state', 'directory_resolution', 'site_state'] as const;
function forViewer<T extends Record<string, unknown> | null>(user: Parameters<typeof admitsCompanies>[0], body: T): T {
  if (body === null || admitsCompanies(user)) return body;
  return companyFieldsFor(user, withoutRecordFacts(body), ANALYSIS_DIRECTORY_KEYS) as T;
}

/**
 * D7836: what a stored identity put in an answer beyond the keys above, for an account the Companies rule does not
 * admit: a site that came from a record is left out (`site_origin: 'withheld'`), a lead says only that a typed site
 * would resolve it, and the subject saved in the inputs and the output keeps its name without its uid and site.
 * D7837: the context copy keeps the member's own fields without the record it names.
 */
function withoutRecordFacts(body: Record<string, unknown>): Record<string, unknown> {
  type Row = Record<string, unknown>;
  const site = (row: Row): Row => (['record', 'reviewed_domain'].includes(String(row.site_origin)) ? { ...row, domain: null, url: null, site_origin: 'withheld' } : row);
  const lead = (row: Row): Row => ({ ...row, state: 'unresolved', needs: 'site', needs_text: LEAD_NEEDS.site });
  // A read carries a list; a rerun proposal carries what it would add and remove.
  const over = (v: unknown, f: (row: Row) => Row): unknown => (Array.isArray(v) ? v.map(f)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, over(x, f)])) : v);
  const named = (x: unknown): unknown => (x && typeof x === 'object' ? { ...x, uid: null, domain: null } : x);
  const out: Row = { ...body };
  if (body.candidates) out.candidates = over(body.candidates, site);
  if (body.leads) out.leads = over(body.leads, lead);
  const inputs = body.inputs as Row | undefined;
  if (inputs?.subject) out.inputs = { ...inputs, subject: named(inputs.subject) };
  if (body.context) out.context = contextWithoutRecord(body.context as RunContext);
  const output = body.output as Row | undefined;
  if (Array.isArray(output?.excluded)) out.output = { ...output, excluded: output.excluded.map(named) };
  return out;
}

/** Reads these uids' subjects in one statement. Errors propagate: each caller says `unreadable`. */
export async function readSubjects(env: Env, uids: readonly string[]): Promise<Map<string, SubjectRead>> {
  const res = await env.DB.prepare(SUBJECT_ROWS_SQL).bind(JSON.stringify(uids)).all<Record<string, any>>();
  const byUid = new Map((res.results || []).map((x) => [String(x.requested_uid), x]));
  return new Map(uids.map((uid) => [uid, subjectRead(uid, byUid.get(uid))]));
}

async function readSubjectRow(env: Env, uid: string): Promise<SubjectRead> {
  return (await readSubjects(env, [uid])).get(uid)!;
}

export async function subjectFor(env: Env, raw: unknown): Promise<
  { subject: AnalysisSubject | null } | { refusal: { status: 400 | 404 | 503; error: string; message: string } }
> {
  if (raw == null || raw === '') return { subject: null };
  const uid = String(raw);
  if (!SUBJECT_UID_RE.test(uid)) return { refusal: { status: 400, error: 'subject_uid_invalid', message: 'That company id is not one the directory uses.' } };
  let read: SubjectRead;
  try {
    read = await readSubjectRow(env, uid);
  } catch {
    return { refusal: { status: 503, error: 'subject_unavailable', message: 'The company record could not be read. Try again, or run on a custom market.' } };
  }
  // D7823: a withdrawn record keeps main's 404, with its own code and the ledger's reason; a removed one keeps main's answer.
  if (read.state === 'withdrawn') return { refusal: { status: 404, error: 'subject_withdrawn', message: `That company record has been withdrawn from the directory. ${read.reason}` } };
  if (!read.row) return { refusal: { status: 404, error: 'subject_not_found', message: 'That company is not in the directory.' } };
  const row = read.row;
  return { subject: { uid: row.uid, name: String(row.name || ''), domain: hostOf(row.website) } };
}

/**
 * D7175: the evidence status of each listed analysis, from three grouped reads
 * (candidates, sources, outputs). Null for a run that is not complete.
 */
async function listEvidence(env: Env, rows: Array<Record<string, unknown>>): Promise<Map<string, Evidence>> {
  const ids = rows.filter((r) => r.status === 'complete').map((r) => String(r.id));
  const out = new Map<string, Evidence>();
  if (!ids.length) return out;
  const list = JSON.stringify(ids);
  const [cands, srcs, outs] = await Promise.all([
    env.DB.prepare('SELECT analysis_id, COUNT(*) AS n FROM competitor_candidates WHERE analysis_id IN (SELECT value FROM json_each(?)) GROUP BY analysis_id')
      .bind(list).all<{ analysis_id: string; n: number }>(),
    env.DB.prepare("SELECT analysis_id, id, status FROM competitor_sources WHERE origin <> 'subject' AND analysis_id IN (SELECT value FROM json_each(?))")
      .bind(list).all<{ analysis_id: string; id: string; status: number | null }>(),
    env.DB.prepare('SELECT analysis_id, output_json FROM competitor_analysis_outputs WHERE analysis_id IN (SELECT value FROM json_each(?))')
      .bind(list).all<{ analysis_id: string; output_json: string }>(),
  ]);
  const count = new Map((cands.results || []).map((r) => [String(r.analysis_id), Number(r.n) || 0]));
  const sourcesOf = new Map<string, Array<{ id: string; status: number | null }>>();
  for (const r of srcs.results || []) sourcesOf.set(String(r.analysis_id), [...(sourcesOf.get(String(r.analysis_id)) || []), r]);
  const outputOf = new Map((outs.results || []).map((r) => [String(r.analysis_id), safeParse(r.output_json, {}) as { findings?: Array<{ source_ids?: unknown }> }]));
  for (const id of ids) {
    out.set(id, evidenceOf({ candidates: new Array(count.get(id) || 0), sources: sourcesOf.get(id) || [], output: outputOf.get(id) || {} }));
  }
  return out;
}

/**
 * D7175: the listed subjects' names, or null when the directory could not be read. D7823: each with its state; a
 * withdrawn or removed subject has no name (an analysis saves only the uid) and says which it is.
 */
async function subjectNames(env: Env, rows: Array<Record<string, unknown>>): Promise<Map<string, SubjectRead> | null> {
  const uids = [...new Set(rows.map((r) => r.subject_uid).filter((u): u is string => typeof u === 'string' && !!u))];
  if (!uids.length) return new Map();
  try {
    return await readSubjects(env, uids);
  } catch {
    return null;
  }
}

/**
 * Write a run's result over the analysis (D690 decision 8, #1692).
 *
 * WHAT A RE-RUN OR REFRESH KEEPS. It used to delete every candidate and
 * signal and write back only what the pipeline found, so a record link broke
 * on every re-run and a signal recorded by hand or from an interview was lost.
 * Now:
 *   - a candidate whose name is already stored keeps its stored id, so the
 *     record and its signals survive;
 *   - a stored candidate the run did not find again stays when the venture
 *     tracks its name (`competitor_tracking`, not stopped) or a kept signal
 *     points at it, with or without `keep_manual`;
 *   - every signal with a `project_id` (written by hand or from an interview
 *     since migration 440) stays as it was;
 *   - a pipeline signal of a type the venture switched off for that
 *     competitor (`watch_json`) is not written.
 * Sources fetched by a run are replaced; a source attached by hand
 * (`origin = 'manual'`, D7176) stays. The analyst's own fields in the output —
 * notes and the conclusion — are carried over, and the per-section edited
 * flags live in their own column, which this never writes. Every value is
 * bound. Since D7176 only a new analysis comes here: refresh re-fetches the
 * stored sources and a rerun is a proposal applied field by field.
 */
export async function persistResult(env: Env, analysisId: string, result: AnalysisResult): Promise<void> {
  const db = env.DB;
  const norm = (n: unknown) => String(n ?? '').trim().toLowerCase().slice(0, 120);
  const analysis = await db.prepare('SELECT project_id FROM competitor_analyses WHERE id = ?')
    .bind(analysisId).first<{ project_id: number | null }>();
  const projectId = analysis?.project_id ?? null;
  const stored = (await db.prepare('SELECT id, name, category, origin, classification_json FROM competitor_candidates WHERE analysis_id = ?')
    .bind(analysisId).all<{ id: string; name: string; category: string; origin: string; classification_json: string | null }>()).results || [];
  const storedByName = new Map<string, string>();
  for (const c of stored) if (!storedByName.has(norm(c.name))) storedByName.set(norm(c.name), c.id);

  // The venture's tracking rows and the signals it wrote. A store migration 460
  // (or 440) has not reached has none of either.
  const tracking = new Map<string, { stopped: boolean; watch: Record<string, unknown> }>();
  if (projectId != null) {
    try {
      const rows = (await db.prepare('SELECT name_norm, watch_json, stopped_at FROM competitor_tracking WHERE project_id = ?')
        .bind(projectId).all<{ name_norm: string; watch_json: string | null; stopped_at: string | null }>()).results || [];
      for (const r of rows) {
        let watch: Record<string, unknown> = {};
        try { watch = JSON.parse(String(r.watch_json || '{}')) || {}; } catch { watch = {}; }
        tracking.set(r.name_norm, { stopped: !!r.stopped_at, watch });
      }
    } catch { /* no competitor_tracking table: nothing is tracked */ }
  }
  let keptSignals: Array<{ candidate_id: string | null }> = [];
  let signalsHaveProject = true;
  try {
    keptSignals = (await db.prepare('SELECT candidate_id FROM competitor_signals WHERE analysis_id = ? AND project_id IS NOT NULL')
      .bind(analysisId).all<{ candidate_id: string | null }>()).results || [];
  } catch { signalsHaveProject = false; }

  // The run's candidates, under their stored ids where the name is stored.
  const idOf = new Map<string, string>();
  for (const c of result.candidates) idOf.set(c.id, storedByName.get(norm(c.name)) ?? c.id);
  const found = new Set(result.candidates.map((c) => norm(c.name)));
  const pointed = new Set(keptSignals.map((g) => g.candidate_id).filter(Boolean) as string[]);
  const keep = new Set<string>(result.candidates.map((c) => idOf.get(c.id) as string));
  for (const c of stored) {
    if (found.has(norm(c.name))) continue;
    const t = tracking.get(norm(c.name));
    if ((t && !t.stopped) || pointed.has(c.id)) keep.add(c.id);
  }
  const nameOfId = new Map<string, string>();
  for (const c of stored) nameOfId.set(c.id, norm(c.name));
  for (const c of result.candidates) nameOfId.set(idOf.get(c.id) as string, norm(c.name));
  const switchedOff = (candidateId: string | null, type: string) => {
    if (!candidateId || !['funding', 'launch', 'hiring'].includes(type)) return false;
    const t = tracking.get(nameOfId.get(candidateId) ?? '');
    return !!t && t.watch[type] === false;
  };

  const stmts = [
    db.prepare('DELETE FROM competitor_candidates WHERE analysis_id = ? AND id NOT IN (SELECT value FROM json_each(?))')
      .bind(analysisId, JSON.stringify([...keep])),
    db.prepare('DELETE FROM competitor_leads WHERE analysis_id = ?').bind(analysisId),
    db.prepare("DELETE FROM competitor_sources WHERE analysis_id = ? AND origin <> 'manual'").bind(analysisId),
    signalsHaveProject
      ? db.prepare('DELETE FROM competitor_signals WHERE analysis_id = ? AND project_id IS NULL').bind(analysisId)
      : db.prepare('DELETE FROM competitor_signals WHERE analysis_id = ?').bind(analysisId),
  ];
  for (const c of result.candidates) {
    // D7837: a class the member set is never written over.
    const was = stored.find((s) => s.id === idOf.get(c.id));
    const own = was && classIsMembers(was, storedClass(was)) ? was : null;
    stmts.push(db.prepare(
      `INSERT INTO competitor_candidates (id, analysis_id, name, domain, url, category, relevance_score, scores_json, summary, details_json, origin, position, directory_uid, directory_resolution, site_origin, classification_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, domain = excluded.domain, url = excluded.url, category = excluded.category,
         relevance_score = excluded.relevance_score, scores_json = excluded.scores_json, summary = excluded.summary,
         details_json = excluded.details_json, origin = excluded.origin, position = excluded.position,
         directory_uid = excluded.directory_uid, directory_resolution = excluded.directory_resolution, site_origin = excluded.site_origin,
         classification_json = excluded.classification_json`,
    ).bind(
      idOf.get(c.id), analysisId, c.name, c.domain ?? null, c.url ?? null, own?.category ?? c.category, c.relevance_score ?? 0,
      scoresOf(c), c.summary ?? null, JSON.stringify(c.details), c.origin, c.position,
      c.directory_uid ?? null, c.directory_resolution ?? null, c.site_origin ?? null, own ? own.classification_json : classOf(c),
    ));
  }
  // D7836: a name is a competitor or a lead, never both. One the venture still tracks as a competitor stays that.
  const keptNames = new Set([...keep].map((id) => nameOfId.get(id)));
  for (const lead of result.leads || []) if (!keptNames.has(norm(lead.name))) stmts.push(leadInsert(db, analysisId, lead));
  // D7175 records a read that failed as a row too (its status says so); a run
  // fetched or tried it, so it is 'fetched' (D7176) and the next run replaces it.
  for (const src of result.sources) {
    stmts.push(db.prepare(INSERT_SOURCE_SQL).bind(src.id, analysisId, src.candidate_id ? (idOf.get(src.candidate_id) ?? src.candidate_id) : null, src.url, src.kind, src.title ?? null, src.status, src.fetched_at ?? null, src.content_hash ?? null));
  }
  stmts.push(...subjectSourceStatements(db, analysisId, result.subject_sources));
  for (const g of result.signals) {
    const cid = g.candidate_id ? (idOf.get(g.candidate_id) ?? g.candidate_id) : null;
    if (switchedOff(cid, g.signal_type)) continue;
    stmts.push(db.prepare(
      'INSERT INTO competitor_signals (id, analysis_id, candidate_id, signal_type, label, detail) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(g.id, analysisId, cid, g.signal_type, g.label ?? null, g.detail ?? null));
  }
  stmts.push(db.prepare(
    `INSERT INTO competitor_analysis_outputs (analysis_id, output_json, edited, updated_at) VALUES (?, ?, 0, ?)
     ON CONFLICT(analysis_id) DO UPDATE SET output_json = excluded.output_json, edited = 0, updated_at = excluded.updated_at`,
  ).bind(analysisId, JSON.stringify(await withAnalystFields(db, analysisId, result.output)), nowIso()));
  await db.batch(stmts);
}

/** D7837: a run computes no score. The column cannot be empty, so the row says its 0 is not one. */
const NOT_SCORED = '{"scored":false}';
const scoresOf = (c: Candidate): string => (c.relevance_score == null ? NOT_SCORED : JSON.stringify(c.scores || {}));
const wasScored = (row: Record<string, unknown>): boolean => (safeParse(row.scores_json, {}) as { scored?: boolean } | null)?.scored !== false;
const classOf = (c: Candidate): string | null => (c.classification ? JSON.stringify(c.classification) : null);
const storedClass = (row: { classification_json?: unknown }): StoredClass | null => safeParse(row.classification_json, null) as StoredClass | null;

/**
 * D7837: a member's edit of one row; what was not sent stays. Changing the class records it as theirs and drops the
 * reasons, which were for the class the pages gave. With a version, only while the analysis is still at it.
 */
const MEMBER_EDIT_SQL = `UPDATE competitor_candidates SET name = CASE WHEN ?1 THEN ?2 ELSE name END,
    classification_json = CASE WHEN ?3 AND category IS NOT ?4
      THEN json_set(json_remove(COALESCE(classification_json, '{}'), '$.reasons'), '$.by', 'member') ELSE classification_json END,
    category = CASE WHEN ?3 THEN ?4 ELSE category END, summary = CASE WHEN ?5 THEN ?6 ELSE summary END
  WHERE analysis_id = ?7 AND id = ?8
    AND (?9 IS NULL OR EXISTS (SELECT 1 FROM competitor_analysis_outputs WHERE analysis_id = ?7 AND version = ?9))`;
const memberEdit = (db: Env['DB'], analysisId: string, id: string, edit: { name?: string | null; category?: string; summary?: string | null }, version: number | null) =>
  db.prepare(MEMBER_EDIT_SQL).bind(Number(edit.name !== undefined), edit.name ?? null, Number(edit.category !== undefined), edit.category ?? null,
    Number(edit.summary !== undefined), edit.summary ?? null, analysisId, id, version);

const INSERT_SOURCE_SQL = "INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at, origin, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'fetched', ?)";

/** D7837: the rows of the subject's own pages. */
function subjectSourceStatements(db: Env['DB'], analysisId: string, sources: AnalysisResult['subject_sources']): D1PreparedStatement[] {
  return (sources ?? []).map((s) => db.prepare("INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at, origin, content_hash) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 'subject', ?)")
    .bind(s.id, analysisId, s.url, s.kind, s.title ?? null, s.status, s.fetched_at ?? null, s.content_hash ?? null));
}

type LeadRow = { id: string; name: string; state: string; directory_uid: string | null };

/** D7836: one lead row. */
function leadInsert(db: Env['DB'], analysisId: string, l: Lead): D1PreparedStatement {
  return db.prepare(`INSERT INTO competitor_leads (id, analysis_id, name, state, directory_uid, directory_resolution, needs, suggested_domain, category, origin, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(l.id, analysisId, l.name, l.state, l.directory_uid ?? null, l.directory_resolution ?? null, l.needs, l.suggested_domain ?? null, l.category, l.origin, l.position);
}

/** D7836: a lead as every answer carries it, with what would resolve it in words. */
function leadShape(l: Record<string, unknown>): Record<string, unknown> {
  return {
    id: l.id, name: l.name, state: l.state, directory_uid: l.directory_uid ?? null, directory_resolution: l.directory_resolution ?? null,
    needs: l.needs, needs_text: LEAD_NEEDS[l.needs as keyof typeof LEAD_NEEDS] ?? null,
    suggested_domain: l.suggested_domain ?? null, category: l.category, origin: l.origin, position: l.position,
  };
}

/** D7836: the identity lines of an answer's candidates and leads, checked against the served rows now. */
async function withIdentity(env: Env, record: Record<string, unknown>): Promise<Record<string, unknown>> {
  const list = (v: unknown) => (Array.isArray(v) ? v as Array<Record<string, unknown>> : []);
  const candidates = await identityForRead(env.DB, list(record.candidates));
  // A lead is always a row this change wrote, so it is never matched on read.
  const leads = await identityForRead(env.DB, list(record.leads).map((l) => ({ ...l, directory_resolution: l.directory_resolution ?? 'unresolved' })));
  return {
    ...record,
    candidates: candidates.rows,
    // A lead has no site to check, only a suggestion nobody confirmed.
    leads: leads.rows.map(({ site_origin: _origin, site_state: _state, ...l }) => l),
    directory_match: candidates.status === 'unreadable' || leads.status === 'unreadable' ? 'unreadable' : 'read',
  };
}

async function loadAnalysis(env: Env, userId: number, id: string): Promise<Record<string, unknown> | null> {
  const sql = getSQL(env);
  const rows = await sql`SELECT * FROM competitor_analyses WHERE id = ${id} AND user_id = ${userId}`;
  const a = rows[0];
  if (!a) return null;
  const candidates = await sql`SELECT * FROM competitor_candidates WHERE analysis_id = ${id} ORDER BY position ASC`;
  const stored = await sql`SELECT * FROM competitor_sources WHERE analysis_id = ${id}`;
  // D7837: the subject's own pages are answered apart, so no count or evidence of the run includes them.
  const sources = stored.filter((s) => s.origin !== 'subject');
  const withoutHash = ({ content_hash: _hash, ...s }: Record<string, unknown>) => s;
  const signals = await sql`SELECT * FROM competitor_signals WHERE analysis_id = ${id}`;
  const outRows = await sql`SELECT * FROM competitor_analysis_outputs WHERE analysis_id = ${id}`;
  const leads = await sql`SELECT * FROM competitor_leads WHERE analysis_id = ${id} ORDER BY position ASC, created_at ASC`;
  const pages = new Map(sources.map((s) => [String(s.id), s.content_hash == null ? null : String(s.content_hash)]));
  // D7836: each competitor's directory record is the one stored on its row, checked against the served rows; a row
  // stored before D7836 is matched here, as D593 did (services/competitorDirectoryLink.ts).
  return withIdentity(env, {
    id: a.id,
    project_id: a.project_id,
    mode: a.mode,
    title: a.title,
    status: a.status,
    edited: !!a.edited,
    inputs: safeParse(a.inputs_json, {}),
    created_at: a.created_at,
    updated_at: a.updated_at,
    candidates: candidates.map((row) => ({ ...mapCandidate(row), classification: readClass(row, storedClass(row), pages), directory_uid: row.directory_uid ?? null, directory_resolution: row.directory_resolution ?? null, site_origin: row.site_origin ?? null })),
    leads: leads.map(leadShape),
    sources: sources.map(withoutHash),
    subject_sources: stored.filter((s) => s.origin === 'subject').map(withoutHash),
    signals,
    output: safeParse((outRows[0] || {}).output_json, {}),
    output_edited: !!(outRows[0] || {}).edited,
    // D7175: the subject company, and the evidence the stored rows support.
    subject_uid: a.subject_uid ?? null,
    // D7837: the copy of the saved context the run used; null when it used none.
    context: storedContext(a.context_json),
    evidence: a.status === 'complete'
      ? evidenceOf({ candidates, sources, output: safeParse((outRows[0] || {}).output_json, {}) as { findings?: Array<{ source_ids?: unknown }> } })
      : null,
    // D7176: the saved version and which generated sections the person edited, and when.
    version: Number((outRows[0] || {}).version ?? 1) || 1,
    sections_edited: safeParse((outRows[0] || {}).sections_edited_json, {}),
  });
}

function mapCandidate(c: Record<string, unknown>): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    domain: c.domain,
    url: c.url,
    category: c.category,
    relevance_score: wasScored(c) ? c.relevance_score : null,
    scores: wasScored(c) ? safeParse(c.scores_json, {}) : {},
    summary: c.summary,
    details: safeParse(c.details_json, {}),
    origin: c.origin,
    position: c.position,
  };
}

function safeParse(v: unknown, fallback: unknown): unknown {
  if (v == null) return fallback;
  try {
    return JSON.parse(String(v));
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// D7176 (#7176, canvas D7042) — saved versions, analyst fields, rerun proposals.
// ---------------------------------------------------------------------------

/** The analyst's own output fields. A run, a refresh or a rerun never writes them. */
const ANALYST_FIELDS = ['notes', 'conclusion'] as const;

/** The generated sections the dossier edits; an edit to one is dated in `sections_edited_json`. */
const EDITABLE_SECTIONS = ['market_summary', 'gaps', 'wedge', 'next_actions'] as const;

/** Every generated output field a rerun may propose to rewrite. Notes and the conclusion are never here. */
const PROPOSABLE_FIELDS = [
  ...EDITABLE_SECTIONS,
  'feature_comparison', 'pricing_signals', 'positioning', 'traction_signals', 'activity_signals',
  'direct_competitors', 'adjacent_competitors',
] as const;

/** A field's value for comparison: a missing string is '', a missing list is []. */
function fieldValue(out: Record<string, unknown>, field: string): unknown {
  const v = out[field];
  if (v === undefined || v === null) return ['market_summary', 'wedge'].includes(field) ? '' : [];
  return v;
}
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The run's output with the stored notes and conclusion laid over it (persistResult). */
async function withAnalystFields(db: Env['DB'], analysisId: string, output: AnalysisOutput): Promise<Record<string, unknown>> {
  const row = await db.prepare('SELECT output_json FROM competitor_analysis_outputs WHERE analysis_id = ?')
    .bind(analysisId).first<{ output_json: string | null }>();
  const stored = (safeParse(row?.output_json, {}) || {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...output };
  for (const f of ANALYST_FIELDS) {
    if (typeof stored[f] === 'string' && String(stored[f]).trim()) merged[f] = stored[f];
  }
  return merged;
}

/** The version a save names: `If-Match` (quotes and `W/` allowed), else `base_version` in the body. Null when neither; NaN when malformed. */
function baseVersionOf(header: string | undefined, body: Record<string, unknown>): number | null {
  const raw = header != null && header.trim() !== '' ? header.trim().replace(/^W\//, '').replace(/^"|"$/g, '') : body.base_version;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : NaN;
}

/**
 * Claim the next version for a save. The superseded version is kept, as its
 * record, in `competitor_analysis_versions` so an export can still name it.
 * `base` null means the caller named no version (an older client): the save
 * still counts as one, with no conflict check. Returns the new version, or
 * `{ conflict }` with the version on record.
 */
async function claimVersion(
  env: Env, userId: number, analysisId: string, base: number | null,
): Promise<{ version: number } | { conflict: number }> {
  const db = env.DB;
  await db.prepare(
    "INSERT INTO competitor_analysis_outputs (analysis_id, output_json, edited, updated_at) VALUES (?, '{}', 0, ?) ON CONFLICT(analysis_id) DO NOTHING",
  ).bind(analysisId, nowIso()).run();
  const row = await db.prepare('SELECT version FROM competitor_analysis_outputs WHERE analysis_id = ?')
    .bind(analysisId).first<{ version: number }>();
  const current = Number(row?.version ?? 1) || 1;
  if (base != null && base !== current) return { conflict: current };
  const record = await loadAnalysis(env, userId, analysisId);
  await db.prepare(
    'INSERT OR REPLACE INTO competitor_analysis_versions (analysis_id, version, snapshot_json, saved_at) VALUES (?, ?, ?, ?)',
  ).bind(analysisId, current, JSON.stringify({ ...(record || {}), version: current }), String(record?.updated_at || nowIso())).run();
  const bumped = await db.prepare('UPDATE competitor_analysis_outputs SET version = version + 1 WHERE analysis_id = ? AND version = ?')
    .bind(analysisId, current).run();
  if (!Number(bumped?.meta?.changes ?? 0)) {
    const again = await db.prepare('SELECT version FROM competitor_analysis_outputs WHERE analysis_id = ?')
      .bind(analysisId).first<{ version: number }>();
    return { conflict: Number(again?.version ?? current) };
  }
  return { version: current + 1 };
}

/** Undo a claim whose write failed, so the version on record is the text on record. */
async function releaseVersion(env: Env, analysisId: string, claimed: number): Promise<void> {
  try {
    await env.DB.prepare('UPDATE competitor_analysis_outputs SET version = version - 1 WHERE analysis_id = ? AND version = ?')
      .bind(analysisId, claimed).run();
  } catch (e) { console.error('[competitors] version release failed:', (e as Error).message); }
}

function versionConflict(c: Context<{ Bindings: Env }>, current: number): Response {
  return refuse(c, 409, {
    code: 'version_conflict',
    message: `This analysis was saved again since you opened it, and version ${current} is on record now. Nothing was written; your draft is still on screen.`,
    extra: { current_version: current },
  });
}

/**
 * PATCH's write of the title and the output, in one batch. A generated section
 * whose text the save changes is dated in `sections_edited_json`; a section it
 * leaves alone keeps its date.
 */
type CandidateEdit = { id: string; name?: string; category?: string; summary?: string };

/** D7814: one transaction, with every write conditional on the same saved version. */
async function saveText(env: Env, userId: number, analysisId: string, body: Record<string, unknown>, edits: CandidateEdit[], base: number | null): Promise<{ version: number } | { conflict: number }> {
  const db = env.DB;
  const at = nowIso();
  const row = await db.prepare('SELECT version, output_json, sections_edited_json FROM competitor_analysis_outputs WHERE analysis_id = ?')
    .bind(analysisId).first<{ version: number; output_json: string | null; sections_edited_json: string | null }>();
  const current = Number(row?.version ?? 1) || 1;
  if (base != null && base !== current) return { conflict: current };
  const savesText = typeof body.title === 'string' || (!!body.output && typeof body.output === 'object');
  const stmts = [db.prepare("INSERT INTO competitor_analysis_outputs (analysis_id, output_json, edited, updated_at) VALUES (?, '{}', 0, ?) ON CONFLICT(analysis_id) DO NOTHING").bind(analysisId, at)];
  if (savesText) {
    const record = await loadAnalysis(env, userId, analysisId);
    stmts.push(db.prepare(`INSERT INTO competitor_analysis_versions (analysis_id, version, snapshot_json, saved_at)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM competitor_analysis_outputs WHERE analysis_id = ? AND version = ?)
      ON CONFLICT(analysis_id, version) DO UPDATE SET snapshot_json = excluded.snapshot_json, saved_at = excluded.saved_at`).bind(analysisId, current, JSON.stringify({ ...(record || {}), version: current }), String(record?.updated_at || at), analysisId, current));
  }
  if (typeof body.title === 'string') stmts.push(db.prepare(`UPDATE competitor_analyses SET title = ?, edited = 1, updated_at = ?
    WHERE id = ? AND EXISTS (SELECT 1 FROM competitor_analysis_outputs WHERE analysis_id = ? AND version = ?)`)
    .bind(body.title.slice(0, 200), at, analysisId, analysisId, current));
  if (body.output && typeof body.output === 'object') {
    const before = (safeParse(row?.output_json, {}) || {}) as Record<string, unknown>;
    const edited = (safeParse(row?.sections_edited_json, {}) || {}) as Record<string, string>;
    const next = body.output as Record<string, unknown>;
    for (const f of EDITABLE_SECTIONS) if (f in next && !sameValue(fieldValue(before, f), fieldValue(next, f))) edited[f] = at;
    stmts.push(db.prepare(`UPDATE competitor_analysis_outputs SET output_json = ?, edited = 1, updated_at = ?, sections_edited_json = ?
      WHERE analysis_id = ? AND version = ?`).bind(JSON.stringify(next), at, JSON.stringify(edited), analysisId, current));
  }
  for (const edit of edits) stmts.push(memberEdit(db, analysisId, edit.id, edit, current));
  if (savesText || edits.length) stmts.push(db.prepare(`UPDATE competitor_analyses SET edited = 1, updated_at = ?
    WHERE id = ? AND EXISTS (SELECT 1 FROM competitor_analysis_outputs WHERE analysis_id = ? AND version = ?)`)
    .bind(at, analysisId, analysisId, current));
  // Last: until this point, every statement sees the same expected version.
  stmts.push(db.prepare('UPDATE competitor_analysis_outputs SET version = version + ? WHERE analysis_id = ? AND version = ?')
    .bind(savesText ? 1 : 0, analysisId, current));
  const results = await db.batch(stmts);
  if (!Number(results[results.length - 1]?.meta?.changes ?? 0)) {
    const latest = await db.prepare('SELECT version FROM competitor_analysis_outputs WHERE analysis_id = ?').bind(analysisId).first<{ version: number }>();
    return { conflict: Number(latest?.version ?? current) };
  }
  return { version: current + (savesText ? 1 : 0) };
}

/**
 * A stored competitor a rerun may not propose to remove: one added by hand,
 * one carrying a source attached by hand, one the venture tracks, or one a
 * kept signal points at.
 */
async function protectedCandidateIds(db: Env['DB'], analysisId: string, projectId: number | null): Promise<Set<string>> {
  const out = new Set<string>();
  const manual = (await db.prepare(
    "SELECT id FROM competitor_candidates WHERE analysis_id = ? AND origin = 'manual' UNION SELECT candidate_id AS id FROM competitor_sources WHERE analysis_id = ? AND origin = 'manual' AND candidate_id IS NOT NULL",
  ).bind(analysisId, analysisId).all<{ id: string }>()).results || [];
  for (const r of manual) out.add(String(r.id));
  try {
    const pointed = (await db.prepare('SELECT candidate_id FROM competitor_signals WHERE analysis_id = ? AND project_id IS NOT NULL AND candidate_id IS NOT NULL')
      .bind(analysisId).all<{ candidate_id: string }>()).results || [];
    for (const r of pointed) out.add(String(r.candidate_id));
  } catch { /* a store before migration 440 keeps no venture signals */ }
  if (projectId != null) {
    try {
      const tracked = (await db.prepare(
        'SELECT c.id FROM competitor_candidates c JOIN competitor_tracking t ON t.name_norm = lower(trim(c.name)) WHERE c.analysis_id = ? AND t.project_id = ? AND t.stopped_at IS NULL',
      ).bind(analysisId, projectId).all<{ id: string }>()).results || [];
      for (const r of tracked) out.add(String(r.id));
    } catch { /* no competitor_tracking table: nothing is tracked */ }
  }
  return out;
}

/** D7837: a class a rerun proposes, with the pages it cites: their rows are stored only when it is accepted. */
const proposedClass = (c: Candidate, result: AnalysisResult) => (c.classification ? {
  by: 'evidence', reasons: c.classification.reasons ?? [], criteria: c.classification.criteria ?? [],
  sources: result.sources.filter((s) => s.id in (c.classification?.sources ?? {})).map(({ id, url, title }) => ({ id, url, title })),
} : null);

/** The review a rerun returns: what it would add, remove and rewrite against `baseVersion`. Writes nothing. */
async function buildProposal(
  env: Env, analysisId: string, projectId: number | null, baseVersion: number, proposalId: string, result: AnalysisResult,
): Promise<Record<string, unknown>> {
  const db = env.DB;
  const norm = (n: unknown) => String(n ?? '').trim().toLowerCase().slice(0, 120);
  const stored = (await db.prepare('SELECT id, name, domain, url, category, summary, origin, site_origin, classification_json FROM competitor_candidates WHERE analysis_id = ? ORDER BY position ASC')
    .bind(analysisId).all<Record<string, unknown>>()).results || [];
  const storedNames = new Set(stored.map((c) => norm(c.name)));
  const found = new Set(result.candidates.map((c) => norm(c.name)));
  const keep = await protectedCandidateIds(db, analysisId, projectId);
  const out = await db.prepare('SELECT output_json, sections_edited_json FROM competitor_analysis_outputs WHERE analysis_id = ?')
    .bind(analysisId).first<{ output_json: string | null; sections_edited_json: string | null }>();
  const now = (safeParse(out?.output_json, {}) || {}) as Record<string, unknown>;
  const edited = (safeParse(out?.sections_edited_json, {}) || {}) as Record<string, string>;
  const proposed = result.output as unknown as Record<string, unknown>;
  // D7836: a stored competitor this run could only name is still a proposed removal; the review says it is a lead now.
  const leadNames = new Set((result.leads || []).map((l) => norm(l.name)));
  const removable = (c: Record<string, unknown>) => c.origin !== 'manual' && !found.has(norm(c.name)) && !keep.has(String(c.id));
  const staying = new Set(stored.filter((c) => !removable(c)).map((c) => norm(c.name)));
  const storedLeads = (await db.prepare('SELECT name FROM competitor_leads WHERE analysis_id = ?').bind(analysisId).all<{ name: string }>()).results || [];
  const isLead = new Set(storedLeads.map((l) => norm(l.name)));
  const sourcesOf = (cid: string) => result.sources.filter((s) => s.candidate_id === cid).length;
  const manualSources = (await db.prepare("SELECT url FROM competitor_sources WHERE analysis_id = ? AND origin = 'manual'")
    .bind(analysisId).all<{ url: string }>()).results || [];
  return {
    proposal_id: proposalId,
    base_version: baseVersion,
    candidates: {
      add: result.candidates.filter((c) => !storedNames.has(norm(c.name))).map((c) => ({
        id: c.id, name: c.name, domain: c.domain ?? null, url: c.url ?? null, category: c.category,
        relevance_score: c.relevance_score ?? null, summary: c.summary ?? '', origin: c.origin, sources: sourcesOf(c.id),
        directory_uid: c.directory_uid ?? null, directory_resolution: c.directory_resolution ?? null, site_origin: c.site_origin ?? null,
        site_state: !c.url ? null : c.site_origin === 'reviewed_domain' ? 'verified' : 'not_verified',
        classification: proposedClass(c, result),
      })),
      remove: stored.filter(removable).map((c) => ({
        id: c.id, name: c.name, domain: c.domain ?? null, category: c.category, origin: c.origin, site_origin: c.site_origin ?? null,
        lead_now: leadNames.has(norm(c.name)),
      })),
      // D7837: a stored competitor whose pages now give another class. It changes only when `reclassify` names it.
      reclassify: stored.flatMap((c) => {
        const now = result.candidates.find((x) => norm(x.name) === norm(c.name));
        return now?.classification && now.category !== c.category ? [{
          id: c.id, name: c.name, category: c.category, set_by_member: classIsMembers(c, storedClass(c)),
          proposed: { category: now.category, ...proposedClass(now, result) }, sources: sourcesOf(now.id),
        }] : [];
      }),
    },
    // D7836: the names this run could not resolve or read, apart from the candidates; `add_leads` takes the ticked ones.
    leads: { add: (result.leads || []).filter((l) => !staying.has(norm(l.name)) && !isLead.has(norm(l.name))).map((l) => leadShape(l as unknown as Record<string, unknown>)) },
    output: Object.fromEntries(PROPOSABLE_FIELDS.map((f) => [f, {
      now: fieldValue(now, f),
      proposed: fieldValue(proposed, f),
      changed: !sameValue(fieldValue(now, f), fieldValue(proposed, f)),
      edited_at: typeof edited[f] === 'string' ? edited[f] : null,
    }])),
    // D7837: the subject's own pages this rerun read. They hold no text of the analysis, so applying it stores them.
    subject_sources: result.subject_sources ?? [],
    // Not part of the review: the rerun never proposes a change to these.
    kept: {
      conclusion: typeof now.conclusion === 'string' && !!now.conclusion.trim(),
      notes: typeof now.notes === 'string' && !!now.notes.trim(),
      manual_candidates: stored.filter((c) => c.origin === 'manual').map((c) => ({ id: c.id, name: c.name })),
      manual_sources: manualSources.map((s) => s.url),
    },
  };
}

// ---------------------------------------------------------------------------
// POST /api/competitors/analyze — create + run a new analysis.
// body: { project_id?, mode?, ...inputs, title?, subject_uid?, context_id?, context_version? }
//
// D7837: `context_id` is one of the caller's saved contexts. It fills what was
// not typed, and its id, version and fields are kept with the analysis. With
// `context_version`, a context saved again since answers 409 with the current
// version; without it, the run records the version it read.
// ---------------------------------------------------------------------------
competitors.post('/analyze', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const sql = getSQL(c.env);

  let inputs = coerceInputs(body);
  let mode = body.mode === 'startup' ? 'startup' : 'custom';
  let projectId: number | null = null;
  const named = await contextForRun(c.env, user.id, body);
  if ('refusal' in named) {
    const { status, ...refusal } = named.refusal;
    return refuse(c, status, refusal);
  }
  const context = named.context;
  inputs = fillFromContext(inputs, context);

  if (body.project_id != null && body.project_id !== '') {
    const pid = Number(body.project_id);
    const projRows = await sql`SELECT * FROM projects WHERE id = ${pid}`;
    const project = projRows[0];
    if (project) {
      // Access control: only the owner (via founder linkage), accepted
      // co-founders/advisors, or studio staff may prefill from a project.
      // Without this, any authenticated user could pass an arbitrary
      // project_id and read another founder's private project fields back
      // through inputs_json / the subsequent GET.
      const allowed = await canAccessProject(
        c.env,
        user,
        project as { id: number; founder_id: number | null },
        { write: false },
      );
      if (!allowed) {
        return c.json(
          { error: 'forbidden', message: 'You do not have access to that project.' },
          403,
        );
      }
      projectId = pid;
      mode = 'startup';
      const seeded = inputsFromProject(project);
      // Explicit body fields override project prefill.
      inputs = {
        market: inputs.market || seeded.market,
        target_customer: inputs.target_customer || seeded.target_customer,
        geography: inputs.geography || seeded.geography,
        known_competitors: inputs.known_competitors || seeded.known_competitors,
        problem: inputs.problem || seeded.problem,
        region_focus: inputs.region_focus || seeded.region_focus,
        depth: inputs.depth,
        nudge: inputs.nudge,
      };
    }
  }

  if (!inputs.market) {
    return c.json({ error: 'market_required', message: 'A market / industry is required to run the analysis.' }, 400);
  }

  // D7175: the subject company, read from the directory, rides in the inputs
  // (so a re-run keeps it out of the candidates) and on its own column.
  // D7824 (Q2 A): a directory subject is for an account the Companies rule admits; anyone else runs on typed names.
  if (body.subject_uid != null && body.subject_uid !== '' && !admitsCompanies(user)) return refuseCompanies(c);
  // D7837: with no subject sent, the record the context names is the subject, under the same rule.
  const subjectUid = body.subject_uid != null && body.subject_uid !== '' ? body.subject_uid
    : admitsCompanies(user) ? context?.fields.directory_record_uid : null;
  const found = await subjectFor(c.env, subjectUid);
  if ('refusal' in found) {
    return c.json({ error: found.refusal.error, message: found.refusal.message }, found.refusal.status);
  }
  if (found.subject) inputs = { ...inputs, subject: found.subject };

  const id = crypto.randomUUID();
  const title = (typeof body.title === 'string' && body.title.trim()) || inputs.market.slice(0, 80);
  await sql`INSERT INTO competitor_analyses (id, user_id, project_id, mode, title, inputs_json, status, created_at, updated_at, context_json)
    VALUES (${id}, ${user.id}, ${projectId}, ${mode}, ${title}, ${JSON.stringify(inputs)}, 'running', ${nowIso()}, ${nowIso()}, ${context ? JSON.stringify(context) : null})`;
  if (found.subject) await sql`UPDATE competitor_analyses SET subject_uid = ${found.subject.uid} WHERE id = ${id}`;

  try {
    // D778 part 9: the press's page and option win; the record is the analysis this route made.
    const rail = railFor(c, { page: COMPANIES_PAGE, option: COMPANIES_OPTIONS.analyze }, analysisRecord(id));
    const result = await runCompetitorAnalysis(c.env, user.id, id, inputs, rail, { directory: admitsCompanies(user), context });
    // D7175 part 2 (RS-13 B3): the save is the run's last step, with its time.
    if (Array.isArray(result.output.run_steps)) result.output.run_steps.push({ step: 'saved', at: nowIso() });
    await persistResult(c.env, id, result);
    await sql`UPDATE competitor_analyses SET status = 'complete', updated_at = ${nowIso()} WHERE id = ${id}`;
    const full = await loadAnalysis(c.env, user.id, id);
    return c.json(forViewer(user, full));
  } catch (e) {
    await sql`UPDATE competitor_analyses SET status = 'error', updated_at = ${nowIso()} WHERE id = ${id}`;
    console.error('[competitors] analyze failed:', (e as Error).message);
    return c.json({ error: 'analysis_failed', message: 'The analysis pipeline failed. Try again or reduce depth.' }, 500);
  }
});

// GET /api/competitors — list the caller's analyses (summary rows).
competitors.get('/', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, project_id, mode, title, status, edited, created_at, updated_at, subject_uid
    FROM competitor_analyses WHERE user_id = ${user.id} ORDER BY updated_at DESC LIMIT 100`;
  // D7175: each row's subject and evidence status. A failed directory read
  // leaves the subject's name null and says so; it never hides the list.
  // D7824: the subjects' fresh names are read only for an account the Companies rule admits.
  const admitted = admitsCompanies(user);
  const [evidence, names] = await Promise.all([listEvidence(c.env, rows), admitted ? subjectNames(c.env, rows) : Promise.resolve(null)]);
  return c.json(forViewer(user, {
    analyses: rows.map((r) => ({
      ...r,
      subject_name: r.subject_uid ? (names?.get(String(r.subject_uid))?.row?.name ?? null) : null,
      subject_state: r.subject_uid ? (names ? (names.get(String(r.subject_uid))?.state ?? 'removed') : 'unreadable') : null,
      evidence: evidence.get(String(r.id)) ?? null,
    })),
    subject_names: names ? 'ok' : 'unreadable',
  }));
});

// GET /api/competitors/:id — full analysis.
competitors.get('/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const full = await loadAnalysis(c.env, user.id, c.req.param('id'));
  if (!full) return c.json({ error: 'not_found' }, 404);
  return c.json(forViewer(user, full));
});

// PATCH /api/competitors/:id — save edits (title, output, candidate set).
competitors.patch('/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const sql = getSQL(c.env);
  const owned = await sql`SELECT id, inputs_json FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  if (!owned[0]) return c.json({ error: 'not_found' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const base = baseVersionOf(c.req.header('If-Match'), body);
  if (Number.isNaN(base) || ('candidates' in body && base == null)) return refuse(c, 400, { code: 'bad_version', message: 'Name the saved version this edit is based on.' });
  if ('candidates' in body && !Array.isArray(body.candidates)) return c.json({ error: 'Candidates must be a list.' }, 400);
  const edits: CandidateEdit[] = [];
  if (Array.isArray(body.candidates)) {
    const stored = await sql`SELECT id, name, url, domain FROM competitor_candidates WHERE analysis_id = ${id}`;
    const byId = new Map(stored.map(row => [String(row.id), row]));
    const seen = new Set<string>();
    const inputs = safeParse(owned[0].inputs_json, {}) as AnalysisInputs;
    for (const raw of body.candidates as Array<Record<string, unknown>>) {
      if (!raw || typeof raw.id !== 'string' || !byId.has(raw.id) || seen.has(raw.id)) return c.json({ error: 'Every company must belong to this analysis, once.' }, 400);
      seen.add(raw.id);
      const edit: CandidateEdit = { id: raw.id };
      if ('name' in raw) {
        if (typeof raw.name !== 'string' || !raw.name.trim()) return c.json({ error: 'A company needs a name.' }, 400);
        edit.name = raw.name.trim().slice(0, 200);
      }
      if ('category' in raw) {
        if (raw.category !== 'direct' && raw.category !== 'adjacent') return c.json({ error: 'Category is direct or adjacent.' }, 400);
        edit.category = raw.category;
      }
      if ('summary' in raw) {
        if (typeof raw.summary !== 'string') return c.json({ error: 'A company summary must be text.' }, 400);
        edit.summary = raw.summary.slice(0, 4000);
      }
      const previous = byId.get(raw.id)!;
      if (isSubjectMatch(inputs.subject, { name: edit.name ?? previous.name, url: previous.url, domain: previous.domain })) return c.json({ error: 'subject_not_candidate', message: 'The subject of this analysis cannot be its own competitor.' }, 400);
      edits.push(edit);
    }
  }
  try {
    const saved = await saveText(c.env, user.id, id, body, edits, base);
    if ('conflict' in saved) return versionConflict(c, saved.conflict);
  } catch (e) {
    return refuse(c, 503, { code: 'save_failed', message: 'Save failed. Nothing was saved; the saved version is unchanged.', raw: e });
  }

  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// POST /api/competitors/:id/candidates — add a manual competitor.
// body { name, url?, category?, summary?, crawl? }, or, to resolve a lead (D7836),
// { lead_id, category, directory_uid | url, name?, summary?, crawl? }. A lead that was read (`unclassified`, D7837)
// takes the class alone.
//
// A lead becomes a competitor on the member's word, with its id kept: the
// record they picked, or the site they typed. The directory is read for a
// picked record only after the Companies rule admits the account, so a refused
// account learns nothing about the uid it sent.
competitors.post('/:id/candidates', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const sql = getSQL(c.env);
  const rows = await sql`SELECT * FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  const analysis = rows[0];
  if (!analysis) return c.json({ error: 'not_found' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  let picked = body.directory_uid != null && body.directory_uid !== '' ? String(body.directory_uid) : null;
  const typedUrl = typeof body.url === 'string' && body.url.trim() ? body.url : null;
  let lead: LeadRow | null = null;
  if (body.lead_id != null && body.lead_id !== '') {
    lead = await c.env.DB.prepare('SELECT id, name, state, directory_uid FROM competitor_leads WHERE id = ? AND analysis_id = ?')
      .bind(String(body.lead_id), id).first<LeadRow>();
    if (!lead) return refuse(c, 404, { code: 'lead_not_found', message: 'This name is not a lead in that analysis.' });
    // D7837: its record and pages are settled, so the member gives the class and nothing else. An account the Companies
    // rule does not admit is told only that a typed site resolves it, as for any lead.
    if (lead.state === 'unclassified' && admitsCompanies(user)) {
      if (picked || typedUrl || (body.category !== 'direct' && body.category !== 'adjacent')) {
        return refuse(c, 400, { code: 'lead_needs_class', message: 'This company was read. Choose direct or adjacent, and nothing else. The name is still a lead.' });
      }
      picked = lead.directory_uid;
    }
    if (!picked && !typedUrl) return refuse(c, 400, { code: 'lead_needs_record_or_site', message: 'Pick the company, or type its site. The name is still a lead.' });
    if (picked && typedUrl) return refuse(c, 400, { code: 'lead_record_or_site', message: 'Pick the company or type its site, not both. The name is still a lead.' });
    if (typedUrl && !hostOf(typedUrl)) return refuse(c, 400, { code: 'site_invalid', message: 'That is not a site address. The name is still a lead.' });
  } else if (picked) {
    return refuse(c, 400, { code: 'lead_required', message: 'A company is picked for a lead. Name the lead it resolves.' });
  }
  const name = typeof body.name === 'string' && body.name.trim() ? body.name : lead?.name;
  if (!name) return c.json({ error: 'name_required' }, 400);

  // THE INSERT LIVES IN `_competitor_writes.ts` NOW, and this route is the reason
  // it had to move: `services/fills/registry.ts` requires that an accepted
  // proposal go through the function the manual form calls, and this insert was
  // inline here — so there was nothing for a fill to call. Behaviour is unchanged;
  // see that file's header for what a second copy of it would have got wrong
  // (`position`, and the `edited = 1` that stops a re-run deleting manual rows).
  const inputs = safeParse(analysis.inputs_json, {}) as AnalysisInputs;
  // D7175: self-match protection on the hand-typed row too.
  const isSubject = () => c.json({ error: 'subject_not_candidate', message: 'The subject of this analysis cannot be its own competitor.' }, 400);
  if (isSubjectMatch(inputs.subject, { name, url: body.url })) return isSubject();
  let record: DirectoryRecord | undefined;
  if (picked) {
    if (!admitsCompanies(user)) return refuseCompanies(c);
    if (picked === inputs.subject?.uid || picked === analysis.subject_uid) return isSubject();
    try {
      record = (await readRecords(c.env.DB, [picked])).get(picked);
    } catch (e) {
      return refuse(c, 503, { code: 'directory_unavailable', message: 'The company record could not be read. Nothing was stored; the name is still a lead.', raw: e });
    }
    if (!record) return refuse(c, 404, { code: 'company_not_found', message: 'That company is not in the directory. The name is still a lead.' });
  }
  // D7837: a lead has no class to inherit, and none is assumed.
  if (lead && body.category !== 'direct' && body.category !== 'adjacent') return refuse(c, 400, { code: 'class_required', message: 'Say whether the company is direct or adjacent. The name is still a lead.' });
  try {
    await insertManualCandidate(c.env, user.id, id, inputs, {
      name,
      url: typeof body.url === 'string' ? body.url : undefined,
      category: typeof body.category === 'string' ? body.category : undefined,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      crawl: !!body.crawl,
      leadId: lead?.id ?? null,
      record,
      refuseSubject: admitsCompanies(user),
    }, railFor(c, { page: COMPANIES_PAGE, option: COMPANIES_OPTIONS.candidate }, analysisRecord(id)));
  } catch (e) {
    if (e instanceof CandidateRefused && e.code === 'subject_not_candidate') return isSubject();
    if (e instanceof CandidateRefused) return refuse(c, 409, { code: 'lead_gone', message: 'This lead was resolved or removed since you opened it. Nothing was stored.' });
    return refuse(c, 503, { code: 'save_failed', message: lead ? 'Save failed. Nothing was stored; the name is still a lead.' : 'Save failed. Nothing was stored.', raw: e });
  }
  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// DELETE /api/competitors/:id/leads/:leadId — remove a lead (D7836), and the
// failed reads stored for it.
competitors.delete('/:id/leads/:leadId', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const leadId = c.req.param('leadId');
  const db = c.env.DB;
  const owned = await db.prepare('SELECT id FROM competitor_analyses WHERE id = ? AND user_id = ?').bind(id, user.id).first();
  if (!owned) return refuse(c, 404, { code: 'not_found', message: 'This analysis is not on your list.' });
  // The sources go first, while the lead still says they are a lead's and not a competitor's.
  const done = await db.batch([
    db.prepare('DELETE FROM competitor_sources WHERE analysis_id = ? AND candidate_id = ? AND EXISTS (SELECT 1 FROM competitor_leads WHERE id = ? AND analysis_id = ?)').bind(id, leadId, leadId, id),
    db.prepare('UPDATE competitor_analyses SET edited = 1, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM competitor_leads WHERE id = ? AND analysis_id = ?)').bind(nowIso(), id, leadId, id),
    db.prepare('DELETE FROM competitor_leads WHERE id = ? AND analysis_id = ?').bind(leadId, id),
  ]);
  if (!Number(done[2]?.meta?.changes ?? 0)) return refuse(c, 404, { code: 'lead_not_found', message: 'This name is not a lead in that analysis.' });
  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// DELETE /api/competitors/:id/candidates/:cid — remove a competitor.
competitors.delete('/:id/candidates/:cid', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const cid = c.req.param('cid');
  const sql = getSQL(c.env);
  const owned = await sql`SELECT id FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  if (!owned[0]) return c.json({ error: 'not_found' }, 404);
  await sql`DELETE FROM competitor_candidates WHERE analysis_id = ${id} AND id = ${cid}`;
  await sql`DELETE FROM competitor_sources WHERE analysis_id = ${id} AND candidate_id = ${cid}`;
  await sql`DELETE FROM competitor_signals WHERE analysis_id = ${id} AND candidate_id = ${cid}`;
  await sql`UPDATE competitor_analyses SET edited = 1, updated_at = ${nowIso()} WHERE id = ${id}`;
  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// PATCH /api/competitors/:id/candidates/:cid — the company page's own edits.
// Name, category and summary only. Relevance, origin and details are not
// fields this route writes: a blank score is not 0, and a fetched page does
// not become a price.
competitors.patch('/:id/candidates/:cid', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const cid = c.req.param('cid');
  const sql = getSQL(c.env);
  const owned = await sql`SELECT id, inputs_json FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  if (!owned[0]) return c.json({ error: 'This analysis is not on your list.' }, 404);
  const rows = await sql`SELECT id, name, url, domain FROM competitor_candidates WHERE analysis_id = ${id} AND id = ${cid}`;
  if (!rows[0]) return c.json({ error: 'This company is not in that analysis.' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!['name', 'category', 'summary'].some(field => field in body)) return c.json({ error: 'Nothing on this company was sent to save.' }, 400);
  if (('name' in body && (typeof body.name !== 'string' || !body.name.trim()))
    || ('category' in body && (typeof body.category !== 'string' || !['direct', 'adjacent'].includes(body.category)))
    || ('summary' in body && typeof body.summary !== 'string')) return c.json({ error: 'Name and summary must be text; category is direct or adjacent.' }, 400);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : null;
  const inputs = safeParse(owned[0].inputs_json, {}) as AnalysisInputs;
  if (isSubjectMatch(inputs.subject, { name: name ?? rows[0].name, url: rows[0].url, domain: rows[0].domain })) return c.json({ error: 'subject_not_candidate', message: 'The subject of this analysis cannot be its own competitor.' }, 400);
  const at = nowIso();
  await c.env.DB.batch([
    memberEdit(c.env.DB, id, cid, {
      name: 'name' in body ? name : undefined,
      category: 'category' in body ? String(body.category) : undefined,
      summary: 'summary' in body ? (typeof body.summary === 'string' ? body.summary.slice(0, 4000) : null) : undefined,
    }, null),
    c.env.DB.prepare('UPDATE competitor_analyses SET edited = 1, updated_at = ? WHERE id = ?').bind(at, id),
  ]);

  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// POST /api/competitors/:id/candidates/:cid/sources — one public GET, recorded
// as a source. The URL does not become the company's homepage, and the page
// body is not copied into features, pricing or the summary.
competitors.post('/:id/candidates/:cid/sources', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const cid = c.req.param('cid');
  const sql = getSQL(c.env);
  const owned = await sql`SELECT id FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  if (!owned[0]) return c.json({ error: 'This analysis is not on your list.' }, 404);
  const rows = await sql`SELECT id, name, domain, url, site_origin FROM competitor_candidates WHERE analysis_id = ${id} AND id = ${cid}`;
  const cand = rows[0];
  if (!cand) return c.json({ error: 'This company is not in that analysis.' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!body.url || typeof body.url !== 'string') return c.json({ error: 'A URL is required.' }, 400);

  const page = await fetchPage(c.env, body.url, { userId: user.id });
  if (!page.ok || !(page.text || page.title)) {
    return c.json({ error: page.error || 'That URL did not return a page.' }, 422);
  }
  // D7836 (Q1 A): a page the member typed on the site an earlier run stored confirms that site is this company's.
  const site = hostOf(cand.domain) || hostOf(cand.url);
  if (cand.site_origin == null && site && hostOf(body.url) === site) {
    await sql`UPDATE competitor_candidates SET site_origin = 'member' WHERE analysis_id = ${id} AND id = ${cid} AND site_origin IS NULL`;
  }
  const existing = await sql`SELECT id FROM competitor_sources WHERE analysis_id = ${id} AND candidate_id = ${cid} AND url = ${page.url}`;
  if (!existing[0]) {
    // D7176: attached by hand, so refresh and rerun keep it.
    await sql`INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at, origin)
      VALUES (${crypto.randomUUID()}, ${id}, ${cid}, ${page.url}, ${sourceKind(page.url)}, ${page.title || String(cand.name || 'Untitled')}, ${page.status}, ${page.fetched_at}, 'manual')`;
    await sql`UPDATE competitor_analyses SET edited = 1, updated_at = ${nowIso()} WHERE id = ${id}`;
  }
  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// POST /api/competitors/:id/candidates/:cid/crawl — the site already on the
// row. Absent when the row has no URL. Records sources and signals only.
//
// D7836 (Q1 A): a site an earlier run stored has no recorded origin, and it may
// have been built from the name, so it is not read until the member confirms
// it: `?confirm_site=1` here, or one of its pages added as a source. A
// site that came from a directory record is read only while that record is
// served, and only for an account the Companies rule admits.
competitors.post('/:id/candidates/:cid/crawl', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const cid = c.req.param('cid');
  const sql = getSQL(c.env);
  const analyses = await sql`SELECT * FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  const analysis = analyses[0];
  if (!analysis) return c.json({ error: 'This analysis is not on your list.' }, 404);
  const rows = await sql`SELECT * FROM competitor_candidates WHERE analysis_id = ${id} AND id = ${cid}`;
  const row = rows[0];
  if (!row) return c.json({ error: 'This company is not in that analysis.' }, 404);
  const cand = mapCandidate(row) as unknown as Candidate;
  if (!cand.url) return c.json({ error: 'There is no URL to crawl. Nothing here will invent one.' }, 400);
  if (row.site_origin === 'record' || row.site_origin === 'reviewed_domain') {
    if (!admitsCompanies(user)) return refuseCompanies(c);
    const uid = String(row.directory_uid ?? '');
    if (!(await readRecords(c.env.DB, [uid])).has(uid)) return refuse(c, 409, { code: 'record_not_available', message: 'This site came from a company record that is no longer available, so it is not read.' });
  } else if (row.site_origin == null) {
    if (c.req.query('confirm_site') !== '1') return refuse(c, 409, { code: 'site_not_confirmed', message: 'An earlier run stored this site, and nobody has confirmed it is this company’s. Add one of its pages as a source to confirm it, then read the site.' });
    await sql`UPDATE competitor_candidates SET site_origin = 'member' WHERE analysis_id = ${id} AND id = ${cid} AND site_origin IS NULL`;
  }

  const inputs = safeParse(analysis.inputs_json, {}) as AnalysisInputs;
  const depth = inputs.depth === 'deep' ? 'deep' : 'quick';
  const { sources, signals } = await collectCandidateCrawl(c.env, user.id, id, cand, depth,
    railFor(c, { page: COMPANIES_PAGE, option: COMPANIES_OPTIONS.site }, analysisRecord(id)));
  if (!sources.length) return c.json({ error: 'The site did not return a page to record.' }, 422);

  const haveSources = await sql`SELECT url FROM competitor_sources WHERE analysis_id = ${id} AND candidate_id = ${cid}`;
  const seenUrl = new Set(haveSources.map((s) => String(s.url)));
  for (const s of sources) {
    if (seenUrl.has(s.url)) continue;
    seenUrl.add(s.url);
    await sql`INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at, content_hash)
      VALUES (${s.id}, ${id}, ${cid}, ${s.url}, ${s.kind}, ${s.title}, ${s.status}, ${s.fetched_at}, ${s.content_hash ?? null})`;
  }
  const haveSignals = await sql`SELECT signal_type, label, detail FROM competitor_signals WHERE analysis_id = ${id} AND candidate_id = ${cid}`;
  const seenSignal = new Set(haveSignals.map((g) => `${g.signal_type}|${g.label}|${g.detail}`));
  for (const g of signals) {
    const key = `${g.signal_type}|${g.label}|${g.detail}`;
    if (seenSignal.has(key)) continue;
    seenSignal.add(key);
    await sql`INSERT INTO competitor_signals (id, analysis_id, candidate_id, signal_type, label, detail)
      VALUES (${g.id}, ${id}, ${cid}, ${g.signal_type}, ${g.label}, ${g.detail})`;
  }
  await sql`UPDATE competitor_analyses SET edited = 1, updated_at = ${nowIso()} WHERE id = ${id}`;
  const full = await loadAnalysis(c.env, user.id, id);
  return c.json(forViewer(user, full));
});

// POST /api/competitors/:id/rerun — run discovery again and return a PROPOSAL.
// body: { inputs? } — re-runs from stored inputs (optionally overridden).
//
// D7176 (canvas D7042, RS-14 B2): the rerun writes nothing to the analysis.
// It answers what it would add, remove and rewrite against the saved version
// (`base_version`) and keeps that proposal, one per analysis, for the apply
// step below. A failed run leaves the status and the body as they were: the
// old route set `status = 'error'`, and the page then hid the whole body,
// notes included. The person's own work — title, notes, conclusion, a
// competitor or a source added by hand — is never in a proposal.
competitors.post('/:id/rerun', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const sql = getSQL(c.env);
  const rows = await sql`SELECT * FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  const analysis = rows[0];
  if (!analysis) return c.json({ error: 'not_found' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  const stored = safeParse(analysis.inputs_json, {}) as AnalysisInputs;
  // D7837: a blank the member sends is filled from the copy the first run kept, never from the context as it is now.
  const inputs: AnalysisInputs = body.inputs && typeof body.inputs === 'object'
    ? fillFromContext({ ...stored, ...coerceInputs(body.inputs as Record<string, unknown>) }, storedContext(analysis.context_json)) : stored;
  const version = Number((await c.env.DB.prepare('SELECT version FROM competitor_analysis_outputs WHERE analysis_id = ?')
    .bind(id).first<{ version: number }>())?.version ?? 1) || 1;

  try {
    const rail = railFor(c, { page: COMPANIES_PAGE, option: COMPANIES_OPTIONS.again }, analysisRecord(id));
    const result = await runCompetitorAnalysis(c.env, user.id, id, inputs, rail, { directory: admitsCompanies(user), context: storedContext(analysis.context_json) });
    const proposalId = crypto.randomUUID();
    const projectId = analysis.project_id == null ? null : Number(analysis.project_id);
    const proposal = await buildProposal(c.env, id, projectId, version, proposalId, result);
    await c.env.DB.prepare(
      `INSERT INTO competitor_rerun_proposals (analysis_id, proposal_id, user_id, base_version, inputs_json, result_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(analysis_id) DO UPDATE SET proposal_id = excluded.proposal_id, user_id = excluded.user_id,
         base_version = excluded.base_version, inputs_json = excluded.inputs_json, result_json = excluded.result_json,
         created_at = excluded.created_at`,
    ).bind(id, proposalId, user.id, version, JSON.stringify(inputs), JSON.stringify(result), nowIso()).run();
    return c.json(forViewer(user, proposal));
  } catch (e) {
    return refuse(c, 503, {
      code: 'rerun_failed',
      message: `Rerun failed. Nothing was replaced: the analysis is still version ${version}, with all its text, competitors and sources.`,
      raw: e,
      extra: { version },
    });
  }
});

// POST /api/competitors/:id/rerun/apply — take the ticked changes of the
// latest rerun proposal. Header `If-Match: <base_version>`;
// body { proposal_id, add: [candidate ids], remove: [candidate ids], add_leads: [lead ids], reclassify: [candidate ids], output: [field names] }.
//
// D7176: only the ticked additions, removals and rewrites are written, and
// they are written as one new saved version. A proposal made against an older
// version, or an analysis saved again since, answers 409 and writes nothing.
// Notes and the conclusion are not fields this route takes; a competitor
// added by hand, or one carrying a source attached by hand, cannot be removed
// here; an accepted rewrite clears that section's edited date.
//
// D7836: an accepted competitor whose name was a lead takes that lead's id and
// the lead goes, in the same batch. A lead is added only when it is ticked, and
// not beside a competitor of its name.
competitors.post('/:id/rerun/apply', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const db = c.env.DB;
  const analysis = await db.prepare('SELECT id, project_id FROM competitor_analyses WHERE id = ? AND user_id = ?')
    .bind(id, user.id).first<{ id: string; project_id: number | null }>();
  if (!analysis) return refuse(c, 404, { code: 'not_found', message: 'This analysis is not on your list.' });
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const ifMatch = baseVersionOf(c.req.header('If-Match'), {});
  if (ifMatch === null) {
    return refuse(c, 428, { code: 'if_match_required', message: 'Accepting a rerun names the version it was reviewed against, in If-Match.' });
  }
  if (Number.isNaN(ifMatch)) {
    return refuse(c, 400, { code: 'bad_version', message: 'The version this review is based on is not a version number.' });
  }
  const pending = await db.prepare('SELECT proposal_id, base_version, inputs_json, result_json FROM competitor_rerun_proposals WHERE analysis_id = ?')
    .bind(id).first<{ proposal_id: string; base_version: number; inputs_json: string; result_json: string }>();
  if (!pending || pending.proposal_id !== body.proposal_id) {
    return refuse(c, 409, {
      code: 'proposal_gone',
      message: 'This review is no longer the latest rerun of this analysis. Nothing was written; run discovery again to review.',
    });
  }
  if (ifMatch !== Number(pending.base_version)) return versionConflict(c, Number(pending.base_version));

  const ids = (v: unknown) => new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') as string[] : []);
  const addIds = ids(body.add);
  const removeIds = ids(body.remove);
  const leadIds = ids(body.add_leads);
  const classIds = ids(body.reclassify);
  const fields = [...ids(body.output)].filter((f) => (PROPOSABLE_FIELDS as readonly string[]).includes(f));
  const result = safeParse(pending.result_json, null) as AnalysisResult | null;
  if (!result) return refuse(c, 409, { code: 'proposal_gone', message: 'This review could not be read back. Nothing was written; run discovery again to review.' });

  const claim = await claimVersion(c.env, user.id, id, ifMatch);
  if ('conflict' in claim) return versionConflict(c, claim.conflict);
  try {
    const norm = (n: unknown) => String(n ?? '').trim().toLowerCase().slice(0, 120);
    const stored = (await db.prepare('SELECT id, name, origin, category FROM competitor_candidates WHERE analysis_id = ?')
      .bind(id).all<{ id: string; name: string; origin: string; category: string }>()).results || [];
    const storedNames = new Set(stored.map((r) => norm(r.name)));
    const leadsNow = new Map(((await db.prepare('SELECT id, name FROM competitor_leads WHERE analysis_id = ? ORDER BY position DESC')
      .bind(id).all<{ id: string; name: string }>()).results || []).map((l) => [norm(l.name), l.id]));
    const keep = await protectedCandidateIds(db, id, analysis.project_id ?? null);
    const pos = await db.prepare('SELECT COALESCE(MAX(position), -1) AS maxpos FROM competitor_candidates WHERE analysis_id = ?')
      .bind(id).first<{ maxpos: number }>();
    let next = Number(pos?.maxpos ?? -1) + 1;
    const at = nowIso();
    const stmts = [];
    const added: string[] = [];
    for (const cand of result.candidates) {
      if (!addIds.has(cand.id) || storedNames.has(norm(cand.name))) continue;
      const wasLead = leadsNow.get(norm(cand.name));
      const cid = wasLead ?? cand.id;
      if (wasLead) {
        // The page read now replaces the reads that failed while it was a lead.
        stmts.push(db.prepare("DELETE FROM competitor_sources WHERE analysis_id = ? AND candidate_id = ? AND origin <> 'manual'").bind(id, wasLead));
        stmts.push(db.prepare('DELETE FROM competitor_leads WHERE analysis_id = ? AND id = ?').bind(id, wasLead));
      }
      added.push(cid);
      stmts.push(db.prepare(
        `INSERT INTO competitor_candidates (id, analysis_id, name, domain, url, category, relevance_score, scores_json, summary, details_json, origin, position, directory_uid, directory_resolution, site_origin, classification_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(cid, id, cand.name, cand.domain ?? null, cand.url ?? null, cand.category, cand.relevance_score ?? 0,
        scoresOf(cand), cand.summary ?? null, JSON.stringify(cand.details || {}), cand.origin, next++,
        cand.directory_uid ?? null, cand.directory_resolution ?? null, cand.site_origin ?? null, classOf(cand)));
      for (const src of result.sources.filter((s) => s.candidate_id === cand.id)) {
        stmts.push(db.prepare(INSERT_SOURCE_SQL).bind(src.id, id, cid, src.url, src.kind, src.title ?? null, src.status, src.fetched_at ?? null, src.content_hash ?? null));
      }
      for (const g of result.signals.filter((s) => s.candidate_id === cand.id)) {
        stmts.push(db.prepare('INSERT INTO competitor_signals (id, analysis_id, candidate_id, signal_type, label, detail) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(g.id, id, cid, g.signal_type, g.label ?? null, g.detail ?? null));
      }
    }
    const removed: string[] = [];
    for (const row of stored) {
      if (!removeIds.has(row.id) || row.origin === 'manual' || keep.has(row.id)) continue;
      removed.push(row.id);
      stmts.push(db.prepare('DELETE FROM competitor_candidates WHERE analysis_id = ? AND id = ?').bind(id, row.id));
      stmts.push(db.prepare("DELETE FROM competitor_sources WHERE analysis_id = ? AND candidate_id = ? AND origin <> 'manual'").bind(id, row.id));
      stmts.push(db.prepare('DELETE FROM competitor_signals WHERE analysis_id = ? AND candidate_id = ? AND project_id IS NULL').bind(id, row.id));
    }
    // D7837: a ticked class goes in with the pages it rests on. A page already stored for the company keeps its id.
    let reclassified = 0;
    for (const row of stored) {
      if (!classIds.has(row.id) || removed.includes(row.id)) continue;
      const now = result.candidates.find((x) => norm(x.name) === norm(row.name));
      if (!now?.classification || now.category === row.category) continue;
      reclassified += 1;
      const have = new Map(((await db.prepare('SELECT id, url FROM competitor_sources WHERE analysis_id = ? AND candidate_id = ?')
        .bind(id, row.id).all<{ id: string; url: string }>()).results || []).map((s) => [s.url, s.id]));
      const idNow = new Map<string, string>();
      for (const src of result.sources.filter((s) => s.candidate_id === now.id)) {
        const stays = have.get(src.url);
        idNow.set(src.id, stays ?? src.id);
        stmts.push(stays
          ? db.prepare('UPDATE competitor_sources SET status = ?, fetched_at = ?, content_hash = ? WHERE analysis_id = ? AND id = ?')
            .bind(src.status, src.fetched_at ?? null, src.content_hash ?? null, id, stays)
          : db.prepare(INSERT_SOURCE_SQL)
            .bind(src.id, id, row.id, src.url, src.kind, src.title ?? null, src.status, src.fetched_at ?? null, src.content_hash ?? null));
      }
      const own = (v: string[]) => v.map((x) => idNow.get(x) ?? x);
      const moved: StoredClass = {
        ...now.classification,
        reasons: (now.classification.reasons ?? []).map((r) => ({ ...r, source_ids: own(r.source_ids) })),
        criteria: (now.classification.criteria ?? []).map((k) => ({ ...k, source_ids: own(k.source_ids) })),
        sources: Object.fromEntries(Object.entries(now.classification.sources ?? {}).map(([k, v]) => [idNow.get(k) ?? k, v])),
      };
      stmts.push(db.prepare('UPDATE competitor_candidates SET category = ?, classification_json = ? WHERE analysis_id = ? AND id = ?')
        .bind(now.category, JSON.stringify(moved), id, row.id));
    }
    const names = new Set([...stored.filter((r) => !removed.includes(r.id)).map((r) => norm(r.name)), ...result.candidates.filter((x) => addIds.has(x.id)).map((x) => norm(x.name))]);
    let leadsAdded = 0;
    for (const lead of result.leads || []) {
      if (!leadIds.has(lead.id) || names.has(norm(lead.name)) || leadsNow.has(norm(lead.name))) continue;
      stmts.push(leadInsert(db, id, { ...lead, position: leadsNow.size + leadsAdded++ }));
      for (const src of result.sources.filter((s) => s.candidate_id === lead.id)) {
        stmts.push(db.prepare(INSERT_SOURCE_SQL).bind(src.id, id, lead.id, src.url, src.kind, src.title ?? null, src.status, src.fetched_at ?? null, src.content_hash ?? null));
      }
    }
    // D7837: the subject's pages as this rerun read them; a rerun that read none keeps the stored ones.
    if ((result.subject_sources ?? []).some((s) => Number(s.status) >= 200 && Number(s.status) < 400)) {
      stmts.push(db.prepare("DELETE FROM competitor_sources WHERE analysis_id = ? AND origin = 'subject'").bind(id), ...subjectSourceStatements(db, id, result.subject_sources));
    }
    const outRow = await db.prepare('SELECT output_json, sections_edited_json FROM competitor_analysis_outputs WHERE analysis_id = ?')
      .bind(id).first<{ output_json: string | null; sections_edited_json: string | null }>();
    const output = (safeParse(outRow?.output_json, {}) || {}) as Record<string, unknown>;
    const edited = (safeParse(outRow?.sections_edited_json, {}) || {}) as Record<string, string>;
    const proposed = (result.output || {}) as unknown as Record<string, unknown>;
    for (const f of fields) {
      output[f] = fieldValue(proposed, f);
      delete edited[f];
    }
    stmts.push(db.prepare('UPDATE competitor_analysis_outputs SET output_json = ?, sections_edited_json = ?, updated_at = ? WHERE analysis_id = ?')
      .bind(JSON.stringify(output), JSON.stringify(edited), at, id));
    stmts.push(db.prepare("UPDATE competitor_analyses SET status = 'complete', inputs_json = ?, updated_at = ? WHERE id = ?")
      .bind(pending.inputs_json || '{}', at, id));
    stmts.push(db.prepare('DELETE FROM competitor_rerun_proposals WHERE analysis_id = ?').bind(id));
    await db.batch(stmts);
    const full = await loadAnalysis(c.env, user.id, id);
    return c.json(forViewer(user, { ...full, applied: { added: added.length, removed: removed.length, ...(leadIds.size ? { leads_added: leadsAdded } : {}), ...(classIds.size ? { reclassified } : {}), rewritten: fields.length, version: claim.version } }));
  } catch (e) {
    await releaseVersion(c.env, id, claim.version);
    return refuse(c, 503, {
      code: 'apply_failed',
      message: `The selected changes were not applied. The analysis is still version ${ifMatch}.`,
      raw: e,
    });
  }
});

// POST /api/competitors/:id/refresh — fetch the stored sources again.
//
// D7176 (canvas D7042, RS-14 B1; owner answer A): no discovery and no model.
// Every source row on record is fetched once more. A page that answers moves
// that row's status and date (and, for a fetched row, its title); a page that
// does not keeps the row as it was, with its old date, and is listed in
// `refresh.results`. Candidates, the output, notes, the conclusion and the
// edited flags are not read or written, and a source attached by hand is
// re-checked, never deleted. The writes go in one batch at the end, so a
// failure part-way changes nothing.
competitors.post('/:id/refresh', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const db = c.env.DB;
  const analysis = await db.prepare('SELECT id FROM competitor_analyses WHERE id = ? AND user_id = ?')
    .bind(id, user.id).first<{ id: string }>();
  if (!analysis) return c.json({ error: 'not_found' }, 404);
  try {
    // D7837: the subject's pages come from its directory record, so they are read again only for an account that may see it.
    const rows = (await db.prepare("SELECT id, url, origin FROM competitor_sources WHERE analysis_id = ? AND (origin <> 'subject' OR ?) ORDER BY created_at, id")
      .bind(id, Number(admitsCompanies(user))).all<{ id: string; url: string; origin: string | null }>()).results || [];
    const at = nowIso();
    const stmts = [];
    const results: Array<{ id: string; url: string; ok: boolean; status: number | null }> = [];
    for (const row of rows) {
      const page = await fetchPage(c.env, row.url, { userId: user.id, refresh: true });
      const ok = !!page.ok && !!(page.text || page.title);
      results.push({ id: row.id, url: row.url, ok, status: page.status || null });
      if (!ok) continue;
      // D7837: what a class's `sources_changed` is compared with.
      stmts.push(db.prepare('UPDATE competitor_sources SET content_hash = ? WHERE analysis_id = ? AND id = ?').bind(await contentHash(page), id, row.id));
      stmts.push(row.origin === 'manual'
        ? db.prepare('UPDATE competitor_sources SET status = ?, fetched_at = ? WHERE analysis_id = ? AND id = ?')
          .bind(page.status, page.fetched_at || at, id, row.id)
        : db.prepare("UPDATE competitor_sources SET status = ?, fetched_at = ?, title = COALESCE(NULLIF(?, ''), title) WHERE analysis_id = ? AND id = ?")
          .bind(page.status, page.fetched_at || at, page.title || '', id, row.id));
    }
    if (stmts.length) await db.batch(stmts);
    const full = await loadAnalysis(c.env, user.id, id);
    const fetched = results.filter((r) => r.ok).length;
    return c.json(forViewer(user, { ...full, refresh: { at, checked: results.length, fetched, not_fetched: results.length - fetched, results } }));
  } catch (e) {
    return refuse(c, 503, {
      code: 'refresh_failed',
      message: 'Refresh failed. Nothing changed: every source keeps the copy and date of its last fetch.',
      raw: e,
    });
  }
});

// DELETE /api/competitors/:id — delete an analysis.
competitors.delete('/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const id = c.req.param('id');
  const sql = getSQL(c.env);
  const owned = await sql`SELECT id FROM competitor_analyses WHERE id = ${id} AND user_id = ${user.id}`;
  if (!owned[0]) return c.json({ error: 'not_found' }, 404);
  await sql`DELETE FROM competitor_analyses WHERE id = ${id}`;
  return c.json({ ok: true });
});

// POST /api/competitors/fetch — controlled in-house proxy fetch of ONE public
// URL. Returns normalized text so the UI can preview a source or seed a manual
// competitor. SSRF-guarded + rate-limited inside webFetch.
competitors.post('/fetch', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!body.url || typeof body.url !== 'string') return c.json({ error: 'url_required' }, 400);
  const page = await fetchPage(c.env, body.url, { userId: user.id, refresh: !!body.refresh });
  return c.json(page);
});

// GET /api/competitors/:id/export?format=json|md[&version=N]
// D7176: an export is of a saved version — the current one, or with
// `version` an older one kept when a save replaced it — and says which in
// `X-Analysis-Version`. Unsaved edits on a page are never in it.
competitors.get('/:id/export', async (c) => {
  const user = await requireAuth(c);
  await ensureCompetitorSchema(c.env);
  const loaded = await loadAnalysis(c.env, user.id, c.req.param('id'));
  if (!loaded) return c.json({ error: 'not_found' }, 404);
  const picked = await recordAtVersion(c.env, loaded, c.req.query('version'));
  if ('refusal' in picked) return refuse(c, picked.status, picked.refusal);
  const full = picked.record;
  const versionHeader = { 'X-Analysis-Version': String(full.version ?? loaded.version) };
  const format = (c.req.query('format') || 'json').toLowerCase();
  // D7175: the export names the subject as the directory records it now.
  // D7824: for an account the Companies rule does not admit the subject is not read; it is withheld.
  const admitted = admitsCompanies(user);
  const subject: ExportSubject = admitted ? await exportSubject(c.env, full) : (full.subject_uid ? WITHHELD_SUBJECT : null);
  if (format === 'md' || format === 'markdown') {
    const recordUid = (full.context as RunContext | null)?.fields.directory_record_uid;
    const contextRecord: ExportSubject = !recordUid ? null : !admitted ? WITHHELD_SUBJECT
      : subject?.uid === recordUid ? subject : await exportRecord(c.env, recordUid);
    const md = renderMarkdown(admitted ? full : (forViewer(user, full) as Record<string, unknown>), subject, contextRecord);
    return new Response(md, { headers: { 'content-type': 'text/markdown; charset=utf-8', ...versionHeader } });
  }
  if (!admitted) {
    const body = forViewer(user, full) as Record<string, unknown>;
    return c.json({ ...body, withheld: [...(body.withheld as string[]), ...(full.subject_uid ? ['subject'] : [])] }, 200, versionHeader);
  }
  return c.json({ ...full, subject }, 200, versionHeader);
});

/** The record at `version`: the current one when it names no other, else the kept copy (D7176). */
async function recordAtVersion(
  env: Env, current: Record<string, unknown>, raw: string | undefined,
): Promise<{ record: Record<string, unknown> } | { status: number; refusal: { code: string; message: string } }> {
  if (raw === undefined || raw === '') return { record: current };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    return { status: 400, refusal: { code: 'bad_version', message: 'The version to export is not a version number.' } };
  }
  if (n === Number(current.version)) return { record: current };
  const row = await env.DB.prepare('SELECT snapshot_json FROM competitor_analysis_versions WHERE analysis_id = ? AND version = ?')
    .bind(String(current.id), n).first<{ snapshot_json: string }>();
  const snap = row ? safeParse(row.snapshot_json, null) as Record<string, unknown> | null : null;
  if (!snap) {
    return { status: 404, refusal: { code: 'version_not_found', message: `Version ${n} of this analysis is not on record.` } };
  }
  // D7175: the subject is fixed for an analysis, so a copy kept before the
  // subject was recorded on it names the current one; its evidence is that
  // copy's own, worked out from its rows when the copy does not carry it.
  // D7836: a kept copy's directory records are checked against the rows served now, and a copy from before leads has none.
  const record: Record<string, unknown> = { ...(await withIdentity(env, snap)), id: current.id, version: n };
  if (!('subject_uid' in snap)) record.subject_uid = current.subject_uid ?? null;
  // D7837: the context is fixed for an analysis, as its subject is.
  record.context = current.context ?? null;
  if (!('evidence' in snap)) {
    record.evidence = snap.status === 'complete'
      ? evidenceOf({
        candidates: Array.isArray(snap.candidates) ? snap.candidates : [],
        sources: (Array.isArray(snap.sources) ? snap.sources : []) as Array<{ id: string; status: number | null }>,
        output: (snap.output || {}) as { findings?: Array<{ source_ids?: unknown }> },
      })
      : null;
  }
  return { record };
}

type ExportSubject = {
  uid: string; name: string | null; website: string | null; website_verified_at: string | null;
  // D7823: 'held' and 'withdrawn' join main's three; `reason` is the review ledger's sentence for those two.
  read: 'ok' | 'held' | 'withdrawn' | 'not_found' | 'unreadable' | 'withheld'; reason?: string | null;
} | null;

/** D7824: the Markdown export's subject for an account the Companies rule does not admit: not read, and said so. */
const WITHHELD_SUBJECT: ExportSubject = { uid: '', name: null, website: null, website_verified_at: null, read: 'withheld' };

async function exportSubject(env: Env, full: Record<string, unknown>): Promise<ExportSubject> {
  return exportRecord(env, full.subject_uid);
}

/** A directory record an export names: the subject, or the one its context names (D7837). */
async function exportRecord(env: Env, raw: unknown): Promise<ExportSubject> {
  const uid = typeof raw === 'string' && raw ? raw : null;
  if (!uid) return null;
  try {
    const { state, row, reason } = await readSubjectRow(env, uid);
    if (state === 'withdrawn') return { uid, name: null, website: null, website_verified_at: null, read: 'withdrawn', reason };
    if (!row) return { uid, name: null, website: null, website_verified_at: null, read: 'not_found' };
    return { uid, name: row.name, website: row.website, website_verified_at: row.website_verified_at ?? null, read: state === 'held' ? 'held' : 'ok', reason };
  } catch {
    return { uid, name: null, website: null, website_verified_at: null, read: 'unreadable' };
  }
}

/** D7175: the Evidence line's words, one vocabulary with the page and the list. */
const EVIDENCE_WORDS: Record<string, string> = {
  supported: 'Supported', partial: 'Partial', insufficient: 'Insufficient evidence',
  no_candidates: 'No candidates', unavailable: 'Sources unavailable',
};

/** A directory record in an export's words: withheld, withdrawn, gone, unreadable, or its name, id and site. */
function recordWords(subject: NonNullable<ExportSubject>): string {
  if (subject.read === 'withheld') return 'withheld · Companies is open to Founder and Advisor licences';
  if (subject.read === 'withdrawn') return `${subject.uid} · the company record has been withdrawn from the directory · ${subject.reason}`;
  if (subject.read === 'not_found' || subject.read === 'unreadable') return `${subject.uid} · the company record ${subject.read === 'not_found' ? 'is not in the directory' : 'could not be read'}`;
  const site = subject.website
    ? `${hostOf(subject.website) || subject.website} · website ${subject.website_verified_at ? `verified ${String(subject.website_verified_at).slice(0, 10)}` : 'not verified'}`
    : 'website not recorded';
  return `${subject.name} (${subject.uid}) · ${site}${subject.read === 'held' ? ` · held · ${subject.reason}` : ''}`;
}

/** D7175: the Subject and Evidence lines at the head of the Markdown export. */
export function subjectAndEvidenceLines(subject: ExportSubject, evidence: Evidence | null, status: unknown): string[] {
  const lines: string[] = [`Subject: ${subject ? recordWords(subject) : 'None · custom market'}`];
  if (!evidence) lines.push(`Evidence: Not recorded · the run is ${String(status || 'not complete')}`);
  else {
    const counts = evidence.status === 'insufficient' || evidence.status === 'no_candidates'
      ? `${evidence.sources_fetched} sources · ${evidence.candidates} candidates`
      : `${evidence.sources_fetched} of ${evidence.sources_tried} sources fetched`;
    lines.push(`Evidence: ${EVIDENCE_WORDS[evidence.status] || evidence.status} · ${counts}`);
  }
  return lines;
}

/** D7836: how a competitor's company record was found, as the Markdown export says it. */
const RESOLVED_WORDS: Record<string, string> = {
  identifier: 'matched by its identifier', reviewed_domain: 'matched by its reviewed site', match_key: 'matched by name', name: 'matched by name',
  member: 'picked by you', matched_on_read: 'matched on read',
};

function renderMarkdown(a: Record<string, unknown>, subject: ExportSubject = null, contextRecord: ExportSubject = null): string {
  const out = (a.output || {}) as Partial<AnalysisOutput>;
  const cands = (a.candidates || []) as Array<Record<string, unknown>>;
  const inputs = (a.inputs || {}) as AnalysisInputs;
  const evidence = (a.evidence || null) as Evidence | null;
  // D7175: fetched sources numbered as the page and the findings cite them.
  const fetched = ((a.sources || []) as Array<Record<string, unknown>>).filter((s) => {
    const n = Number(s.status);
    return n >= 200 && n < 400;
  });
  const numberOf = new Map(fetched.map((s, i) => [String(s.id), i + 1]));
  const cites = (ids: unknown) => (Array.isArray(ids) ? ids : []).map((id) => numberOf.get(String(id))).filter(Boolean).map((n) => `[${n}]`).join('');
  const lines: string[] = [];
  lines.push(`# Competitor Analysis — ${a.title || inputs.market || ''}`);
  lines.push('');
  lines.push(`_Generated ${a.updated_at || ''} · mode: ${a.mode} · depth: ${inputs.depth || 'quick'}_`);
  lines.push('');
  lines.push(...subjectAndEvidenceLines(subject, evidence, a.status));
  // D7837: a run with no context prints no context line.
  lines.push(...contextLines(a.context as RunContext | null, contextRecord && recordWords(contextRecord)));
  lines.push('');
  if (evidence?.status === 'insufficient') {
    lines.push((a.leads as unknown[] | undefined)?.length ? 'This run read no sources, and every name it found is a lead.' : 'This run found no companies and read no sources.');
    lines.push('No market gaps, classifications or wedge are stated.');
    lines.push('');
  }
  const findings = Array.isArray(out.findings) ? out.findings : [];
  const facts = findings.filter((f) => f.kind !== 'interpretation');
  const interpretation = findings.filter((f) => f.kind === 'interpretation');
  if (facts.length) {
    lines.push('## Findings (each cites a source)');
    for (const f of facts) lines.push(`- ${f.text} ${cites(f.source_ids) || '(no source in this run)'}`);
    lines.push('');
  }
  if (interpretation.length) {
    lines.push('## Interpretation');
    for (const f of interpretation) lines.push(`- ${f.text} ${cites(f.source_ids) || '(no source in this run)'}`);
    lines.push('');
  }
  for (const x of Array.isArray(out.excluded) ? out.excluded : []) {
    lines.push(`Excluded from candidates: ${x.name}${x.domain ? ` · ${x.domain}` : ''} — the subject.`);
    lines.push('');
  }
  if (out.market_summary) {
    lines.push('## Market summary');
    lines.push(out.market_summary);
    lines.push('');
  }
  lines.push('## Competitors');
  for (const c of cands) {
    const details = (c.details || {}) as Record<string, unknown>;
    // D7837: a row a run did not score prints no figure.
    lines.push(`### ${c.name} (${c.category}${c.relevance_score == null ? '' : `, relevance ${c.relevance_score}`})`);
    if (c.url) lines.push(`- URL: ${c.url}${c.site_state === 'verified' ? ' (site verified)' : c.site_state === 'not_verified' ? ' (site not verified)' : ''}`);
    if (c.directory_state === 'no_longer_available') lines.push('- Company record: no longer available');
    else if (c.directory_uid) lines.push(`- Company record: ${c.directory_uid} (${RESOLVED_WORDS[c.directory_state === 'matched_on_read' ? 'matched_on_read' : String(c.directory_resolution)] ?? 'matched'})`);
    if (c.summary) lines.push(`- ${c.summary}`);
    if (Array.isArray(details.features) && details.features.length) lines.push(`- Features: ${(details.features as string[]).join(', ')}`);
    if (Array.isArray(details.pricing) && details.pricing.length) lines.push(`- Pricing: ${(details.pricing as string[]).join(', ')}`);
    if (details.positioning) lines.push(`- Positioning: ${details.positioning}`);
    lines.push('');
  }
  const leads = (a.leads || []) as Array<Record<string, unknown>>;
  if (leads.length) {
    lines.push('## Leads (not competitors)');
    for (const l of leads) lines.push(`- ${l.name}: ${l.needs_text}${l.suggested_domain ? ` Suggested site, not read: ${l.suggested_domain}` : ''}`);
    lines.push('');
  }
  if (out.feature_comparison?.features?.length) {
    lines.push('## Feature comparison');
    lines.push(`| Competitor | ${out.feature_comparison.features.join(' | ')} |`);
    lines.push(`| --- | ${out.feature_comparison.features.map(() => '---').join(' | ')} |`);
    for (const r of out.feature_comparison.rows || []) {
      lines.push(`| ${r.competitor} | ${(r.values || []).join(' | ')} |`);
    }
    lines.push('');
  }
  if (out.gaps?.length) {
    lines.push('## Gaps & opportunities');
    for (const g of out.gaps) lines.push(`- ${g}`);
    lines.push('');
  }
  if (out.wedge) {
    lines.push('## Suggested wedge');
    lines.push(out.wedge);
    lines.push('');
  }
  if (out.next_actions?.length) {
    // D7175: the run's next steps are questions, not findings.
    lines.push('## Suggested research questions (not findings)');
    for (const n of out.next_actions) lines.push(`- ${n}`);
    lines.push('');
  }
  // D7176: the analyst's conclusion, written by the person, never by a run.
  const conclusion = (out as Record<string, unknown>).conclusion;
  if (typeof conclusion === 'string' && conclusion.trim()) {
    lines.push('## Conclusion');
    lines.push(conclusion);
    lines.push('');
  }
  if (out.notes) {
    lines.push('## Notes');
    lines.push(out.notes);
    lines.push('');
  }
  lines.push('## Sources');
  if (!fetched.length) lines.push('None.');
  for (const s of fetched) lines.push(`[${numberOf.get(String(s.id))}] ${s.url} · ${s.kind || 'page'} · fetched ${String(s.fetched_at || '').slice(0, 10)}`);
  // D7837: apart from the numbered list, because no finding or class cites them.
  const own = ((a.subject_sources || []) as Array<Record<string, unknown>>).filter((s) => Number(s.status) >= 200 && Number(s.status) < 400);
  if (own.length) lines.push('', "## Pages of the subject's own site (compared with, not evidence)", ...own.map((s) => `- ${s.url} · ${s.kind || 'page'} · fetched ${String(s.fetched_at || '').slice(0, 10)}`));
  return lines.join('\n');
}

export default competitors;
