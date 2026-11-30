import { holdsLicence } from '../services/accountLicences';
/**
 * Task #8 — Customer Discovery + Roadmap (worker port of
 * backend/app/api/routes/progress.py, discovery & roadmap surfaces only).
 *
 * Endpoints (mounted at /api/progress in index.ts):
 *   GET    /discovery/:projectId              — list interviews
 *   POST   /discovery/:projectId              — create interview
 *   PUT    /discovery/interview/:id           — update interview
 *   DELETE /discovery/interview/:id           — delete interview
 *   GET    /roadmap/:projectId                — list OKRs
 *   POST   /roadmap/:projectId                — create OKR
 *   PUT    /roadmap/okr/:id                   — update OKR
 *   DELETE /roadmap/okr/:id                   — delete OKR
 *   POST   /roadmap/okr/:id/move              — move OKR (kanban_status + order)
 *
 * Authorization mirrors the FastAPI helpers:
 *   admin / partner              — read any project
 *   admin / founder (own project) — may write
 *   anyone else                  — 403
 *
 * The metrics sub-surface and /signals aggregator are intentionally OUT OF
 * SCOPE for this task — see .local/tasks/task-8.md.
 *
 * NOTE on column naming: the task brief proposed shorter column names
 * (interviewee / key_quotes / pain_points / solution_fit). The shipping
 * frontend (DiscoveryPage.jsx, RoadmapPage.jsx) however calls these
 * endpoints with the FastAPI field names (interviewee_name,
 * interviewee_role, interview_date, notes, hypotheses, pains, quarter).
 * Since the task's "Done looks like" criteria require the existing pages
 * to work without frontend changes, the schema and request/response
 * payloads here align with the FastAPI contract instead. See replit.md
 * Gotchas for the rationale.
 */
import { logAdminAction } from '../services/adminAudit';
import { logCycleWrite, logCycleWriteStatement } from '../services/cycleActivity';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { projectInActiveCompany } from '../services/tenancyScope';
import { resolveActiveCompany, ACTIVE_COMPANY_HEADER } from '../middleware/activeCompany';
import type { Env, User } from '../types';
import { requireAuth, canAccessFounderResource } from '../auth';
import { hashEmail } from '../util/hashEmail';
import { ensureTier, ensureTierSchema, FREE_TIER_LIMITS, userMeetsTier } from '../middleware/requireTier';
import {
  ensureDiscoveryInterviewFeaturedColumn,
  ensureDiscoveryValidationRatingColumns,
  ensureDiscoveryIcpFitColumn,
  ensureDiscoveryEvidenceColumns,
  ensureDiscoveryRecordingColumns,
} from '../services/discoveryInterviewSchema';
import { ensureWaitlistCrmColumns } from '../services/waitlistCrmSchema';
import { send, type SendResult } from '../services/email/send';
import { stripTrailingSlashes } from '../util/url';
import {
  ensurePainGroupsSchema,
  getPainGroupsView,
  materializeTitleNormAliases,
  normPhrase,
  type PainGroupRow,
} from '../services/painGroups';
import { upsertPainAlias, upsertPainAliasStatement } from './_founder_validate_writes';
import { syncStripeForUser } from '../integrations/providers/stripe';
// `/build/kpi`'s CSV importer (#176 FB5). The parser is a service so it can be
// exercised without a database — every rejection reason is a unit test.
import { planImport } from '../services/metricsCsv';
// `/build/this-week`'s three week chips (#176 FB1). The arithmetic is a service
// because an off-by-one Monday puts every commitment in the wrong week and raises
// no error anywhere.
import { weekStartOf, weekWindows, type MoveRow } from '../services/okrWeeks';
import { summarise as summariseSaasMetrics, sparkline as saasSparkline, type Snapshot as SaasSnapshot } from '../services/saasMetrics';
import { bindingKey } from '../util/schemaBootstrap';
import { refuse, refusalBody } from '../util/refusal';
import { INTERVIEWS_TARGET_KEY, WAITLIST_TARGET_KEY } from '../services/validateWriters';
import { deleteInterview } from '../services/interviewWriters';

const progress = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------------------
// Authorization helpers (mirror financials.ts).
// ---------------------------------------------------------------------------
type Project = { id: number; name: string; founder_id: number | null; company_id: number | null };

/**
 * The caller's active company for THIS request, resolved once.
 *
 * `resolveActiveCompany` checks the client's header against
 * `user_company_links`, which is a DB round trip. Several handlers load more
 * than one project, so the answer is memoised on the Hono context rather than
 * re-verified per project.
 */
async function activeCompanyFor(c: Context<{ Bindings: Env }>, user: User): Promise<number | null> {
  const cached = (c as any).get?.(ACTIVE_COMPANY_KEY);
  if (cached !== undefined) return cached as number | null;
  const id = await resolveActiveCompany(c.env, user, c.req.header(ACTIVE_COMPANY_HEADER));
  (c as any).set?.(ACTIVE_COMPANY_KEY, id);
  return id;
}
const ACTIVE_COMPANY_KEY = '__activeCompanyId';

/**
 * Load a project, narrowed to the caller's active company.
 *
 * WHY NULL RATHER THAN A THROW. Every one of this file's ~30 call sites already
 * reads `if (!project) return 404`, and a `companyScope` query would simply not
 * return the row — so returning null makes the load-then-gate shape behave
 * exactly as the SQL shape does, with no new error string and no edit to a
 * single handler's control flow. 404 is also the honest status: the project is
 * the caller's own, it is just not in the workspace they have selected, and
 * "forbidden" would claim otherwise.
 *
 * WHY PRIVILEGED CALLERS ARE EXEMPT. `projects.company_id` is the FOUNDER's
 * company. `isPrivileged` admits admins and partners to every project, and a
 * partner's own active company is their agency — an id this column never
 * carries. Narrowing them by it would return nothing for every project, which
 * is why the exemption is here and not left to each caller to remember.
 */
async function loadProject(
  c: Context<{ Bindings: Env }>, projectId: number, user: User,
): Promise<Project | null> {
  const row = await c.env.DB.prepare(
    'SELECT id, name, founder_id, company_id FROM projects WHERE id = ?',
  ).bind(projectId).first<Project>();
  if (!row) return null;
  if (isPrivileged(user)) return row;
  return projectInActiveCompany(await activeCompanyFor(c, user), row) ? row : null;
}

function isPrivileged(user: User): boolean {
  // Task #3 (DF) — investor removed from read-allowlist per IDOR contract.
  return user.role === 'admin' || holdsLicence(user, 'partner');
}

function ensureCanView(project: Project, user: User): void {
  if (isPrivileged(user)) return;
  if (!canAccessFounderResource(user, project.founder_id)) {
    throw new Error('Forbidden');
  }
}

function ensureCanEdit(project: Project, user: User): void {
  if (user.role === 'admin') return;
  if (holdsLicence(user, 'founder')) {
    if (!canAccessFounderResource(user, project.founder_id)) {
      throw new Error('Forbidden');
    }
    return;
  }
  // Active Spin-Out Lab members log interviews/OKRs as program deliverables
  // regardless of account role (admitted users keep e.g. 'exploring').
  // Deliberately an EXPLICIT ownership comparison, not
  // canAccessFounderResource(): that predicate treats partners as privileged
  // readers, which must never widen into cross-project writes.
  if (
    Number(user.spinout_lab_active ?? 0) === 1 &&
    project.founder_id != null &&
    user.founder_id === project.founder_id
  ) {
    return;
  }
  throw new Error('Forbidden');
}

function safeJsonParseArray<T = unknown>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function asStringOrNull(v: unknown): string | null {
  if (v == null) return null;
  return typeof v === 'string' ? v : String(v);
}

function asArrayOrEmpty<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function toNumberOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// D1Result.meta is typed but TS lib versions vary; this narrow helper keeps
// the call sites free of `as any` while still extracting the autoincrement id.
function lastInsertId(res: D1Result<unknown>): number {
  const meta = res.meta as { last_row_id?: number } | undefined;
  const id = meta?.last_row_id;
  return typeof id === 'number' ? id : 0;
}

// Today (YYYY-MM-DD) — matches FastAPI's `date.today()` default for
// interview_date when the client omits it.
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------
type InterviewRow = {
  id: number;
  project_id: number;
  interviewee_name: string;
  interviewee_role: string | null;
  interview_date: string | null;
  notes: string | null;
  hypotheses_json: string | null;
  pains_json: string | null;
  featured: number | null;
  validation_rating: number | null;
  validation_comment: string | null;
  icp_fit: string | null;
  // Migration 211. Both nullable, and NULL is "not recorded" — for consent
  // especially, "we never asked" and "they said no" are different facts.
  quote_consent: number | null;
  interviewee_company: string | null;
  // Migration 215. Every one nullable: a row logged before a recording existed
  // has none of them, and that is the ordinary case rather than an error.
  recording_uploaded_at: string | null;
  recording_duration_sec: number | null;
  transcript: string | null;
  transcribed_at: string | null;
  transcribed_by_model: string | null;
  created_at: string | null;
  updated_at: string | null;
};

/**
 * Task #14 — coerce an arbitrary validation_rating input into a 0–5
 * integer or null. Any out-of-range / non-numeric / undefined value
 * returns null so the column stays NULL rather than 0 (which would
 * skew the RatingDistribution chart on the Demo Day deck).
 */
function asValidationRating(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!isFinite(n)) return null;
  const r = Math.round(n);
  if (r < 0 || r > 5) return null;
  return r;
}

const VALID_HYPOTHESIS_STATUSES = new Set(['validated', 'invalidated', 'inconclusive']);

type HypothesisItem = { hypothesis: string; status: string; evidence: string | null };

function normalizeHypotheses(raw: unknown): HypothesisItem[] {
  return asArrayOrEmpty<Record<string, unknown>>(raw).map((h) => {
    const status = (asStringOrNull(h.status) || 'inconclusive').toLowerCase();
    return {
      hypothesis: asStringOrNull(h.hypothesis) || '',
      status: VALID_HYPOTHESIS_STATUSES.has(status) ? status : 'inconclusive',
      evidence: asStringOrNull(h.evidence),
    };
  });
}

function normalizePains(raw: unknown): string[] {
  return asArrayOrEmpty(raw)
    .map((p) => (typeof p === 'string' ? p : String(p ?? '')))
    .filter((p) => p.trim().length > 0);
}

function serializeInterview(r: InterviewRow) {
  return {
    id: r.id,
    project_id: r.project_id,
    interviewee_name: r.interviewee_name,
    interviewee_role: r.interviewee_role,
    interview_date: r.interview_date,
    notes: r.notes ?? '',
    hypotheses: safeJsonParseArray(r.hypotheses_json),
    pains: safeJsonParseArray(r.pains_json),
    featured: Number(r.featured ?? 0) === 1,
    // Task #14 — 0–5 founder rating of "how well does our solution
    // address the problem?" + free-text comment. Both null until the
    // founder fills them in.
    validation_rating: r.validation_rating == null ? null : Number(r.validation_rating),
    validation_comment: r.validation_comment ?? null,
    // Migration 161. Null = not yet assessed (NOT "not ICP").
    icp_fit: r.icp_fit ?? null,
    // Migration 211. Consent is three-state on purpose: true, false, or never
    // asked. Folding null into false would report "declined" for everyone.
    quote_consent: r.quote_consent == null ? null : Number(r.quote_consent) === 1,
    interviewee_company: r.interviewee_company ?? null,
    // Migration 215. The KEY is deliberately not serialised: it is an internal
    // R2 path and the page has no use for it — `recording_uploaded_at` answers
    // "is there a recording" without handing out a storage address.
    recording_uploaded_at: r.recording_uploaded_at ?? null,
    recording_duration_sec: r.recording_duration_sec == null ? null : Number(r.recording_duration_sec),
    // NULL means never transcribed; an EMPTY STRING means transcribed and the
    // clip had no speech in it. Folding them together would have the page offer
    // "Transcribe" forever on a silent recording, and charge for it each time.
    transcript: r.transcript ?? null,
    transcribed_at: r.transcribed_at ?? null,
    transcribed_by_model: r.transcribed_by_model ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** Three states. `undefined`/absent keeps the existing value on update. */
function asQuoteConsent(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  if (raw === true || raw === 1 || raw === '1' || raw === 'true' || raw === 'yes') return 1;
  return 0;
}

/** D6001: the channels a lead may name, as the interview stores them (`video` is "Call", `manual` typed notes). */
const LEAD_CHANNELS = ['in_person', 'video', 'phone', 'text', 'manual'] as const;

const INTERVIEW_SELECT =
  `SELECT id, project_id, interviewee_name, interviewee_role, interview_date,
          notes, hypotheses_json, pains_json, featured,
          validation_rating, validation_comment, icp_fit,
          quote_consent, interviewee_company,
          recording_uploaded_at, recording_duration_sec,
          transcript, transcribed_at, transcribed_by_model,
          created_at, updated_at
     FROM discovery_interviews /* interview-kind: any (a column list: the list below adds kind, the rest read one row by id) */`;

/**
 * The founder's ICP-fit judgement for an interviewee (migration 161).
 * Deliberately distinct from `validation_rating`, which rates the SOLUTION,
 * not the person's fit. Null means "not yet assessed" — consumers must not
 * fold null into 'none', or unassessed interviews would read as rejections.
 */
const VALID_ICP_FIT = new Set(['strong', 'partial', 'none']);
function asIcpFit(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase();
  return VALID_ICP_FIT.has(s) ? s : null;
}

function asFeaturedFlag(raw: unknown): number {
  if (raw === true || raw === 1 || raw === '1') return 1;
  if (typeof raw === 'string' && raw.toLowerCase() === 'true') return 1;
  return 0;
}

progress.get('/discovery/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  await ensureDiscoveryInterviewFeaturedColumn(c.env);
  await ensureDiscoveryValidationRatingColumns(c.env);
  await ensureDiscoveryIcpFitColumn(c.env);
  // The list is the entry point every client hits first, and `INTERVIEW_SELECT`
  // names migration 211's columns — so this is where they are ensured, the same
  // way 161's is. The later `${INTERVIEW_SELECT} WHERE id = ?` reads in this
  // file run downstream of a list, insert or update and inherit the column.
  await ensureDiscoveryEvidenceColumns(c.env);
  // 215's columns are named in INTERVIEW_SELECT, so a database without them
  // fails the whole read rather than degrading. Bootstrapped beside 211's.
  await ensureDiscoveryRecordingColumns(c.env);
  const { results } = await c.env.DB.prepare(
    `${INTERVIEW_SELECT}
      WHERE project_id = ? AND kind = 'interview'
      ORDER BY (interview_date IS NULL), interview_date DESC, id DESC`,
  ).bind(projectId).all<InterviewRow>();

  return c.json({
    project_id: projectId,
    interviews: (results || []).map(serializeInterview),
  });
});

progress.post('/discovery/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  // Task #6 — free-tier discovery interview cap.
  if (holdsLicence(user, 'founder') && !userMeetsTier(user, 'growth')) {
    await ensureTierSchema(c.env);
    const existing = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'",
    ).bind(projectId).first<{ n: number }>();
    if (Number(existing?.n ?? 0) >= FREE_TIER_LIMITS.discoveryInterviews) {
      ensureTier(user, 'growth');
    }
  }

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return c.json({ detail: 'Body required' }, 400);
  }
  const intervieweeName = asStringOrNull(body.interviewee_name);
  if (!intervieweeName || !intervieweeName.trim()) {
    return c.json({ detail: 'interviewee_name is required' }, 400);
  }
  const intervieweeRole = asStringOrNull(body.interviewee_role);
  // D6001 (#6001): Add a lead makes the interview at stage `lead`, the only
  // stage a create takes (a later stage is a move, which stamps its date). A
  // lead has not been held, so it gets no interview date unless one is typed.
  // With no stage the row is stored as before: no stage, which reads as Done.
  const lead = body.stage === 'lead';
  if (body.stage != null && body.stage !== '' && !lead) {
    return c.json({ detail: 'A new interview takes stage lead, or no stage.' }, 400);
  }
  const channel = body.channel == null || body.channel === '' ? null : String(body.channel);
  if (channel != null && !(LEAD_CHANNELS as readonly string[]).includes(channel)) {
    return c.json({ detail: `channel must be one of ${LEAD_CHANNELS.join(', ')}` }, 400);
  }
  const interviewDate = asStringOrNull(body.interview_date) || (lead ? null : todayIso());
  const notes = asStringOrNull(body.notes) ?? '';
  const hypotheses = normalizeHypotheses(body.hypotheses);
  const pains = normalizePains(body.pains);
  const featured = asFeaturedFlag(body.featured);
  const validationRating = asValidationRating(body.validation_rating);
  const validationComment = asStringOrNull(body.validation_comment);
  const icpFit = asIcpFit(body.icp_fit);
  const quoteConsent = asQuoteConsent(body.quote_consent);
  const intervieweeCompany = asStringOrNull(body.interviewee_company);
  const nowIso = new Date().toISOString();

  await ensureDiscoveryInterviewFeaturedColumn(c.env);
  await ensureDiscoveryValidationRatingColumns(c.env);
  await ensureDiscoveryIcpFitColumn(c.env);
  await ensureDiscoveryEvidenceColumns(c.env);
  // 215's columns are named in INTERVIEW_SELECT, so a database without them
  // fails the whole read rather than degrading. Bootstrapped beside 211's.
  await ensureDiscoveryRecordingColumns(c.env);
  const values = [
    projectId, intervieweeName, intervieweeRole, interviewDate,
    notes, JSON.stringify(hypotheses), JSON.stringify(pains),
    featured, validationRating, validationComment, icpFit,
    quoteConsent, intervieweeCompany,
    nowIso, nowIso,
  ];
  // One statement either way, so a lead is never stored without its stage.
  // The stage and channel columns (migration 440) are named only when sent.
  const res = await (lead || channel != null
    ? c.env.DB.prepare(
      `INSERT INTO discovery_interviews
         (project_id, interviewee_name, interviewee_role, interview_date,
          notes, hypotheses_json, pains_json, featured,
          validation_rating, validation_comment, icp_fit,
          quote_consent, interviewee_company,
          created_at, updated_at, stage, channel)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(...values, lead ? 'lead' : null, channel)
    : c.env.DB.prepare(
      `INSERT INTO discovery_interviews
         (project_id, interviewee_name, interviewee_role, interview_date,
          notes, hypotheses_json, pains_json, featured,
          validation_rating, validation_comment, icp_fit,
          quote_consent, interviewee_company,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(...values)
  ).run();

  const newId = lastInsertId(res);
  const row = await c.env.DB.prepare(`${INTERVIEW_SELECT} WHERE id = ?`)
    .bind(newId).first<InterviewRow>();

  // Activity logging must never block the write: the interview is stored, and
  // a 500 here would make the client's retry log a second one.
  try {
    await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'validate', module: 'customer-research',
      entityId: newId, action: 'interview_logged', summary: `Interview ${newId} created` });
  } catch (e) { console.error('[progress] interview activity:', (e as Error).message); }

  return c.json(serializeInterview(row as InterviewRow));
});

progress.put('/discovery/interview/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  // ORDER MATTERS. `INTERVIEW_SELECT` names migration 211's columns, and this
  // read happens BEFORE the ensure block further down — so the ensure has to
  // come first here or the read fails with "no such column" on any environment
  // where 211 has not run. (`icp_fit` at the same spot gets away with it only
  // because every fixture and environment has carried 161 for long enough.)
  await ensureDiscoveryEvidenceColumns(c.env);
  // 215's columns are named in INTERVIEW_SELECT, so a database without them
  // fails the whole read rather than degrading. Bootstrapped beside 211's.
  await ensureDiscoveryRecordingColumns(c.env);
  const existing = await c.env.DB.prepare(`${INTERVIEW_SELECT} WHERE id = ?`)
    .bind(id).first<InterviewRow>();
  if (!existing) return c.json({ detail: 'Interview not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return c.json({ detail: 'Body required' }, 400);
  }
  const intervieweeName = asStringOrNull(body.interviewee_name);
  if (!intervieweeName || !intervieweeName.trim()) {
    return c.json({ detail: 'interviewee_name is required' }, 400);
  }
  const intervieweeRole = asStringOrNull(body.interviewee_role);
  const interviewDate = asStringOrNull(body.interview_date) || existing.interview_date;
  const notes = asStringOrNull(body.notes) ?? '';
  const hypotheses = normalizeHypotheses(body.hypotheses);
  const pains = normalizePains(body.pains);
  // `featured` is optional on update — when omitted, preserve the existing
  // flag so partial payloads (e.g. the modal save that pre-dated Task #18)
  // don't accidentally clear a founder's star.
  const featured = Object.prototype.hasOwnProperty.call(body, 'featured')
    ? asFeaturedFlag(body.featured)
    : Number(existing.featured ?? 0);
  // Task #14 — preserve existing rating / comment when fields omitted
  // so partial saves (the legacy modal that pre-dates this column)
  // don't wipe the founder's pulse on a re-save.
  const validationRating = Object.prototype.hasOwnProperty.call(body, 'validation_rating')
    ? asValidationRating(body.validation_rating)
    : (existing.validation_rating == null ? null : Number(existing.validation_rating));
  const validationComment = Object.prototype.hasOwnProperty.call(body, 'validation_comment')
    ? asStringOrNull(body.validation_comment)
    : (existing.validation_comment ?? null);
  // Same preserve-on-omit rule (migration 161): a payload that predates
  // icp_fit must not clear an assessment the founder already made.
  const icpFit = Object.prototype.hasOwnProperty.call(body, 'icp_fit')
    ? asIcpFit(body.icp_fit)
    : (existing.icp_fit ?? null);
  // Same preserve-on-omit rule for migration 211's two columns. A payload from
  // a form that predates them must not clear what the founder already
  // recorded — and for consent, clearing it would turn "yes" into "never
  // asked", which is a different fact.
  const quoteConsent = Object.prototype.hasOwnProperty.call(body, 'quote_consent')
    ? asQuoteConsent(body.quote_consent)
    : (existing.quote_consent == null ? null : Number(existing.quote_consent));
  const intervieweeCompany = Object.prototype.hasOwnProperty.call(body, 'interviewee_company')
    ? asStringOrNull(body.interviewee_company)
    : (existing.interviewee_company ?? null);

  await ensureDiscoveryInterviewFeaturedColumn(c.env);
  await ensureDiscoveryValidationRatingColumns(c.env);
  await ensureDiscoveryIcpFitColumn(c.env);
  await c.env.DB.prepare(
    `UPDATE discovery_interviews
        SET interviewee_name = ?, interviewee_role = ?, interview_date = ?,
            notes = ?, hypotheses_json = ?, pains_json = ?, featured = ?,
            validation_rating = ?, validation_comment = ?, icp_fit = ?,
            quote_consent = ?, interviewee_company = ?,
            updated_at = ?
      WHERE id = ?`,
  ).bind(
    intervieweeName, intervieweeRole, interviewDate,
    notes, JSON.stringify(hypotheses), JSON.stringify(pains),
    featured, validationRating, validationComment, icpFit,
    quoteConsent, intervieweeCompany,
    new Date().toISOString(), id,
  ).run();

  const row = await c.env.DB.prepare(`${INTERVIEW_SELECT} WHERE id = ?`)
    .bind(id).first<InterviewRow>();
  await logCycleWrite(c.env, { projectId: existing.project_id, userId: user.id, cycle: 'validate', module: 'customer-research',
    entityId: id, action: 'interview_updated', summary: `Interview ${id} updated` });
  return c.json(serializeInterview(row as InterviewRow));
});

progress.delete('/discovery/interview/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  const existing = await c.env.DB.prepare(
    'SELECT id, project_id FROM discovery_interviews WHERE id = ?',
  ).bind(id).first<{ id: number; project_id: number }>();
  if (!existing) return c.json({ detail: 'Interview not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  // D690 (#1692) — the body is `deleteInterview`, which Customer research's
  // record `delete` action calls too: one writer, the sessions' audio,
  // rows and proposals with it.
  return c.json(await deleteInterview(c.env, { projectId: existing.project_id, userId: user.id, interviewId: id }));
});

// ---------------------------------------------------------------------------
// Waitlist customers (Task #5) — surface customer-audience waitlist signups
// inside Customer Discovery with a lightweight CRM layer: promote-to-interview,
// product-invitation email, follow-up email, and per-signup status/activity.
//
// Customer-audience ONLY (investor / partner signups are out of scope here),
// matching brand.ts's strict `audience = 'customer'` equality. Every signup
// read/update is scoped by `id + project_id + audience = 'customer'` after the
// project authorization check, so a founder can never touch another project's
// (or another audience's) rows by guessing a signup id.
// ---------------------------------------------------------------------------
type WaitlistSignupRow = {
  id: number;
  project_id: number;
  email: string;
  name: string | null;
  source: string | null;
  audience: string | null;
  created_at: string | null;
  crm_status: string | null;
  invited_at: string | null;
  followed_up_at: string | null;
  promoted_at: string | null;
  promoted_interview_id: number | null;
};

const WAITLIST_SELECT =
  `SELECT id, project_id, email, name, source, audience, created_at,
          crm_status, invited_at, followed_up_at, promoted_at, promoted_interview_id
     FROM waitlist_signups`;

// Monotonic CRM precedence — an invite never demotes a 'promoted' signup, etc.
// The *_at timestamps are independent activity marks (a founder can invite a
// promoted customer; that stamps invited_at but leaves crm_status='promoted').
const CRM_STATUS_RANK: Record<string, number> = { new: 0, invited: 1, followed_up: 2, promoted: 3 };

function normalizeCrmStatus(raw: string | null | undefined): string {
  const s = (raw || 'new').toLowerCase();
  return s in CRM_STATUS_RANK ? s : 'new';
}

function bumpCrmStatus(current: string | null | undefined, next: 'invited' | 'followed_up' | 'promoted'): string {
  const cur = normalizeCrmStatus(current);
  return CRM_STATUS_RANK[next] >= CRM_STATUS_RANK[cur] ? next : cur;
}

function serializeWaitlistSignup(r: WaitlistSignupRow) {
  return {
    id: r.id,
    project_id: r.project_id,
    email: r.email,
    name: r.name,
    source: r.source,
    audience: r.audience,
    created_at: r.created_at,
    crm_status: normalizeCrmStatus(r.crm_status),
    invited_at: r.invited_at,
    followed_up_at: r.followed_up_at,
    promoted_at: r.promoted_at,
    promoted_interview_id: r.promoted_interview_id == null ? null : Number(r.promoted_interview_id),
  };
}

async function loadCustomerSignup(
  env: Env, projectId: number, signupId: number,
): Promise<WaitlistSignupRow | null> {
  const row = await env.DB.prepare(
    `${WAITLIST_SELECT} WHERE id = ? AND project_id = ? AND audience = 'customer'`,
  ).bind(signupId, projectId).first<WaitlistSignupRow>();
  return row || null;
}

// CTA link for outreach emails — the project's published landing page when we
// have a slug, else the app root. Best-effort; never throws.
async function landingCtaUrl(env: Env, projectId: number): Promise<string> {
  const appUrl = stripTrailingSlashes(String((env as any).APP_URL || 'https://axal.vc'));
  try {
    // Multi-page sites: prefer a published page, then the oldest (primary).
    const row = await env.DB.prepare(
      'SELECT slug FROM landing_pages WHERE project_id = ? ORDER BY published DESC, id LIMIT 1',
    ).bind(projectId).first<{ slug: string }>();
    if (row?.slug) return `${appUrl}/landing/${row.slug}`;
  } catch { /* fall through to app root */ }
  return appUrl;
}

type WaitlistEmailOutcome =
  | { kind: 'sent' }
  | { kind: 'not_configured'; reason: string }
  | { kind: 'failed'; reason: string };

// Classify a send() result into the three CRM-relevant buckets. NOTE: the
// no-queue direct path in send() returns ok:false WITHOUT a reason, so we
// cannot rely on `res.reason` alone — we inspect the Gmail env vars directly.
// A missing-creds environment (dev / preview worker without queues or Gmail)
// is a SOFT 'not_configured': the CRM action still records and the response
// flags email_sent:false. A creds-present send that still fails is a HARD error.
function classifyEmailResult(env: Env, res: SendResult): WaitlistEmailOutcome {
  if (res.ok) return { kind: 'sent' };
  if (res.reason === 'unknown_template' || res.reason === 'suppressed_unsubscribed') {
    return { kind: 'failed', reason: res.reason };
  }
  const hasCreds = !!(env as any).GMAIL_CLIENT_ID
    && !!(env as any).GMAIL_CLIENT_SECRET
    && !!(env as any).GMAIL_REFRESH_TOKEN;
  if (!hasCreds) return { kind: 'not_configured', reason: res.reason || 'gmail_creds_missing' };
  return { kind: 'failed', reason: res.reason || 'email_send_failed' };
}

progress.get('/discovery/:projectId/waitlist', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  await ensureWaitlistCrmColumns(c.env);
  // The list view JOINs the source landing page so the Discovery panel can
  // show WHICH template each lead signed up through. Deliberately NOT folded
  // into WAITLIST_SELECT: loadCustomerSignup reuses that fragment with
  // unqualified WHERE columns (id/project_id/audience exist on both tables),
  // so a shared JOIN would make those queries ambiguous.
  const { results } = await c.env.DB.prepare(
    `SELECT w.id, w.project_id, w.email, w.name, w.source, w.audience, w.created_at,
            w.crm_status, w.invited_at, w.followed_up_at, w.promoted_at, w.promoted_interview_id,
            lp.template_kit AS landing_template_kit, lp.name AS landing_page_name
       FROM waitlist_signups w
       LEFT JOIN landing_pages lp ON lp.id = w.landing_page_id
      WHERE w.project_id = ? AND w.audience = 'customer'
      ORDER BY w.created_at DESC, w.id DESC
      LIMIT 500`,
  ).bind(projectId).all<WaitlistSignupRow & { landing_template_kit: string | null; landing_page_name: string | null }>();

  return c.json({
    project_id: projectId,
    signups: (results || []).map((r) => ({
      ...serializeWaitlistSignup(r),
      landing_template_kit: r.landing_template_kit ?? null,
      landing_page_name: r.landing_page_name ?? null,
    })),
  });
});

progress.post('/discovery/:projectId/waitlist/:signupId/promote', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  const signupId = Number(c.req.param('signupId'));
  if (!Number.isFinite(projectId) || !Number.isFinite(signupId)) {
    return c.json({ detail: 'Invalid id' }, 400);
  }

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  await ensureWaitlistCrmColumns(c.env);
  await ensureDiscoveryInterviewFeaturedColumn(c.env);
  await ensureDiscoveryValidationRatingColumns(c.env);
  // Three `INTERVIEW_SELECT` reads follow in this handler and none of them is
  // downstream of a list, insert or update — a promote can be the first thing
  // a fresh isolate does. Ensured here for the same reason featured and rating
  // are.
  await ensureDiscoveryEvidenceColumns(c.env);
  // 215's columns are named in INTERVIEW_SELECT, so a database without them
  // fails the whole read rather than degrading. Bootstrapped beside 211's.
  await ensureDiscoveryRecordingColumns(c.env);

  const signup = await loadCustomerSignup(c.env, projectId, signupId);
  if (!signup) return c.json({ detail: 'Signup not found' }, 404);

  // Idempotent — a double-click / retry returns the existing interview rather
  // than creating a duplicate or 409ing. Only re-create if the linked
  // interview was since deleted (promoted_interview_id dangles).
  if (signup.promoted_interview_id) {
    const existingInterview = await c.env.DB.prepare(`${INTERVIEW_SELECT} WHERE id = ?`)
      .bind(signup.promoted_interview_id).first<InterviewRow>();
    if (existingInterview) {
      return c.json({
        signup: serializeWaitlistSignup(signup),
        interview: serializeInterview(existingInterview),
        already_promoted: true,
      });
    }
  }

  // Task #6 free-tier discovery-interview cap (mirrors create_interview).
  if (holdsLicence(user, 'founder') && !userMeetsTier(user, 'growth')) {
    await ensureTierSchema(c.env);
    const existing = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'",
    ).bind(projectId).first<{ n: number }>();
    if (Number(existing?.n ?? 0) >= FREE_TIER_LIMITS.discoveryInterviews) {
      ensureTier(user, 'growth');
    }
  }

  const nowIso = new Date().toISOString();
  const intervieweeName = (signup.name && signup.name.trim()) ? signup.name.trim() : signup.email;
  const notes = `Promoted from waitlist signup (${signup.source || 'landing'}). Contact: ${signup.email}`;
  const res = await c.env.DB.prepare(
    `INSERT INTO discovery_interviews
       (project_id, interviewee_name, interviewee_role, interview_date,
        notes, hypotheses_json, pains_json, featured,
        validation_rating, validation_comment, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    projectId, intervieweeName, null, todayIso(),
    notes, '[]', '[]', 0, null, null, nowIso, nowIso,
  ).run();
  const newId = lastInsertId(res);

  // Concurrency guard — only the request that flips promoted_interview_id from
  // NULL wins. A loser deletes its just-created interview and returns the
  // winner's, so two simultaneous promotes never leave a duplicate interview.
  const upd = await c.env.DB.prepare(
    `UPDATE waitlist_signups
        SET crm_status = 'promoted', promoted_at = ?, promoted_interview_id = ?
      WHERE id = ? AND project_id = ? AND promoted_interview_id IS NULL`,
  ).bind(nowIso, newId, signupId, projectId).run();
  const changed = Number((upd.meta as { changes?: number } | undefined)?.changes ?? 0);
  if (changed === 0) {
    await c.env.DB.prepare('DELETE FROM discovery_interviews WHERE id = ?').bind(newId).run();
    const winner = await loadCustomerSignup(c.env, projectId, signupId);
    const winnerInterview = winner?.promoted_interview_id
      ? await c.env.DB.prepare(`${INTERVIEW_SELECT} WHERE id = ?`)
          .bind(winner.promoted_interview_id).first<InterviewRow>()
      : null;
    return c.json({
      signup: serializeWaitlistSignup(winner as WaitlistSignupRow),
      interview: winnerInterview ? serializeInterview(winnerInterview) : null,
      already_promoted: true,
    });
  }

  // Activity logging must never block the write: the interview exists now.
  try {
    await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'validate', module: 'customer-research',
      entityId: newId, action: 'waitlist_promoted', summary: `Interview ${newId} created from waitlist` });
    await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'validate', module: 'demand-signals',
      entityId: `waitlist-${signupId}`, action: 'waitlist_promoted', summary: `Waitlist entry promoted to interview ${newId}` });
  } catch (e) { console.error('[progress] waitlist promote activity:', (e as Error).message); }

  const updatedSignup = await loadCustomerSignup(c.env, projectId, signupId);
  const interviewRow = await c.env.DB.prepare(`${INTERVIEW_SELECT} WHERE id = ?`)
    .bind(newId).first<InterviewRow>();
  return c.json({
    signup: serializeWaitlistSignup(updatedSignup as WaitlistSignupRow),
    interview: interviewRow ? serializeInterview(interviewRow) : null,
  });
});

async function handleWaitlistOutreach(c: any, kind: 'invite' | 'follow_up') {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  const signupId = Number(c.req.param('signupId'));
  if (!Number.isFinite(projectId) || !Number.isFinite(signupId)) {
    return c.json({ detail: 'Invalid id' }, 400);
  }

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  await ensureWaitlistCrmColumns(c.env);
  const signup = await loadCustomerSignup(c.env, projectId, signupId);
  if (!signup) return c.json({ detail: 'Signup not found' }, 404);

  const templateKey = kind === 'invite' ? 'waitlist_product_invitation' : 'waitlist_follow_up';
  const ctaUrl = await landingCtaUrl(c.env, projectId);
  const recipientName = (signup.name && signup.name.trim()) ? signup.name.trim() : 'there';
  const founderName = asStringOrNull((user as any).name) || 'The team';

  const sendRes = await send(c.env, templateKey, signup.email, {
    name: recipientName,
    product_name: project.name,
    founder_name: founderName,
    cta_url: ctaUrl,
  });
  const outcome = classifyEmailResult(c.env, sendRes);
  // Hard failure (creds present but delivery failed, unknown template, etc.) —
  // surface explicitly and do NOT advance CRM state.
  if (outcome.kind === 'failed') {
    return c.json({ detail: { code: 'email_send_failed', reason: outcome.reason } }, 502);
  }

  const nowIso = new Date().toISOString();
  const nextStatus = bumpCrmStatus(signup.crm_status, kind === 'invite' ? 'invited' : 'followed_up');
  if (kind === 'invite') {
    await c.env.DB.prepare(
      `UPDATE waitlist_signups SET invited_at = ?, crm_status = ? WHERE id = ? AND project_id = ?`,
    ).bind(nowIso, nextStatus, signupId, projectId).run();
  } else {
    await c.env.DB.prepare(
      `UPDATE waitlist_signups SET followed_up_at = ?, crm_status = ? WHERE id = ? AND project_id = ?`,
    ).bind(nowIso, nextStatus, signupId, projectId).run();
  }

  // The row this path wrote before D690, unchanged (S1's scope ruling on #1736):
  // #1692 owns moving outreach onto the record convention.
  try {
    const actorHash = await hashEmail(user.email);
    const action = kind === 'invite' ? 'waitlist_invited' : 'waitlist_followed_up';
    const verb = kind === 'invite' ? 'sent product invitation to' : 'sent follow-up to';
    const suffix = outcome.kind === 'not_configured' ? ' (email not delivered: not configured)' : '';
    await c.env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id, project_id)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(
      action,
      `Project ${project.name}: ${verb} ${signup.email}${suffix}`,
      actorHash, user.id, projectId,
    ).run();
  } catch (e) {
    // Activity logging must never block the write: the email has gone.
    console.error('[progress] waitlist outreach activity:', (e as Error).message);
  }

  const updated = await loadCustomerSignup(c.env, projectId, signupId);
  return c.json({
    signup: serializeWaitlistSignup(updated as WaitlistSignupRow),
    email_sent: outcome.kind === 'sent',
    ...(outcome.kind === 'not_configured' ? { email_reason: 'not_configured' } : {}),
  });
}

progress.post('/discovery/:projectId/waitlist/:signupId/invite', (c) => handleWaitlistOutreach(c, 'invite'));
progress.post('/discovery/:projectId/waitlist/:signupId/follow-up', (c) => handleWaitlistOutreach(c, 'follow_up'));

// ---------------------------------------------------------------------------
// Pain groups (Task #29) — founder-curated grouping of logged discovery
// pains that feeds the Spin-Out deck's "PAIN FREQUENCY ACROSS INTERVIEWS"
// slide. Logged pains stay plain strings; these endpoints only manage the
// curation layer (theme titles + phrase→group aliases).
// ---------------------------------------------------------------------------
const MAX_PAIN_TITLE = 120;
const MAX_PAIN_PHRASE = 200;

function cleanPainTitle(raw: unknown): string | null {
  const s = asStringOrNull(raw);
  if (s == null) return null;
  const t = s.trim();
  if (!t) return null;
  return t.slice(0, MAX_PAIN_TITLE);
}

async function loadPainGroup(env: Env, groupId: number): Promise<PainGroupRow | null> {
  const row = await env.DB.prepare(
    `SELECT id, project_id, title, sort_order, created_at, updated_at
       FROM pain_groups WHERE id = ?`,
  ).bind(groupId).first<PainGroupRow>();
  return row || null;
}

async function nextPainSort(env: Env, projectId: number): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COALESCE(MAX(sort_order), -1) AS m FROM pain_groups WHERE project_id = ?',
  ).bind(projectId).first<{ m: number }>();
  return Number(row?.m ?? -1) + 1;
}

progress.get('/pain-groups/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  await ensureDiscoveryInterviewFeaturedColumn(c.env);
  const view = await getPainGroupsView(c.env, projectId);
  return c.json(view);
});

// Assign (or re-assign) a logged pain phrase to a group. Body:
//   { phrase, group_id }            — move the phrase into an existing group
//   { phrase, new_title }           — create a group titled new_title + assign
//   { phrase }  /  { phrase, group_id: null } — un-assign (back to implicit)
progress.post('/pain-groups/:projectId/assign', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ detail: 'Body required' }, 400);

  const phraseRaw = asStringOrNull(body.phrase);
  const display = (phraseRaw || '').trim().slice(0, MAX_PAIN_PHRASE);
  const norm = normPhrase(display);
  if (!display || !norm) return c.json({ detail: 'phrase is required' }, 400);

  await ensurePainGroupsSchema(c.env);
  const nowIso = new Date().toISOString();

  const newTitle = cleanPainTitle(body.new_title);
  const hasGroupId = Object.prototype.hasOwnProperty.call(body, 'group_id') && body.group_id != null;

  if (!newTitle && !hasGroupId) {
    // Un-assign: drop any explicit alias so the phrase reverts to its own
    // implicit theme.
    const previous = await c.env.DB.prepare(
      `SELECT a.group_id, g.title FROM pain_group_aliases a
         LEFT JOIN pain_groups g ON g.id = a.group_id
        WHERE a.project_id = ? AND a.phrase_norm = ?`,
    ).bind(projectId, norm).first<{ group_id: number; title: string | null }>();
    await c.env.DB.prepare(
      'DELETE FROM pain_group_aliases WHERE project_id = ? AND phrase_norm = ?',
    ).bind(projectId, norm).run();
    if (previous) await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'validate', module: 'problem-discovery',
      entityId: previous.group_id, action: 'pain_group_unassigned', summary: `Phrase removed from ${previous.title ?? 'this theme'}` });
    return c.json(await getPainGroupsView(c.env, projectId));
  }

  let groupId: number;
  let groupTitle: string;
  if (newTitle) {
    const sort = await nextPainSort(c.env, projectId);
    const res = await c.env.DB.prepare(
      `INSERT INTO pain_groups (project_id, title, sort_order, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(projectId, newTitle, sort, nowIso, nowIso, user.id).run();
    groupId = lastInsertId(res);
    groupTitle = newTitle;
  } else {
    groupId = Number(body.group_id);
    if (!Number.isFinite(groupId)) return c.json({ detail: 'Invalid group_id' }, 400);
    const g = await loadPainGroup(c.env, groupId);
    if (!g || g.project_id !== projectId) return c.json({ detail: 'Group not found' }, 404);
    groupTitle = g.title;
  }

  // Upsert the alias (UNIQUE(project_id, phrase_norm) → exactly one group),
  // through the shared writer that accepting an AI tag proposal also calls.
  // Two copies of this statement is how the two paths would start disagreeing
  // about whether re-assigning a phrase is an insert or an update — and the
  // phrase an AI tagger is most likely to propose is one a founder has already
  // grouped by hand, which an insert would fail on.
  const assigned = await upsertPainAlias(c.env, projectId, groupId, display);
  if (!assigned) return c.json({ detail: 'Group not found' }, 404);
  await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'validate', module: 'problem-discovery',
    entityId: groupId, action: newTitle ? 'pain_group_created' : 'pain_group_assigned',
    summary: newTitle ? `${groupTitle} created` : `Phrase assigned to ${groupTitle}` });

  return c.json(await getPainGroupsView(c.env, projectId));
});

// Rename a pain group. Body: { title }
// D6006 (#6006, V17): Assign several phrases at once — the selection bar's "Assign to theme" and "New theme
// from selected", and Eadwyn's grouping accepted as a set. Body:
//   { phrases: string[], group_id }   — move every phrase into an existing theme
//   { phrases: string[], new_title }  — create the theme and move every phrase into it
// All the aliases land in one batch with one activity row, or none do. The same gate as Assign.
export const MAX_BULK_ASSIGN = 100;
progress.post('/pain-groups/:projectId/assign-many', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return refuse(c, 400, { code: 'invalid_project_id', message: 'That venture id is not valid.' });

  const project = await loadProject(c, projectId, user);
  if (!project) return refuse(c, 404, { code: 'project_not_found', message: 'Venture not found.' });
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const raw = body && Array.isArray(body.phrases) ? body.phrases : null;
  if (!raw || raw.length === 0) return refuse(c, 400, { code: 'phrases_required', message: 'Choose at least one quote to assign.' });
  if (raw.length > MAX_BULK_ASSIGN) return refuse(c, 400, { code: 'too_many_phrases', message: `Assign at most ${MAX_BULK_ASSIGN} quotes at once.` });
  const byNorm = new Map<string, string>();
  for (const p of raw) {
    const display = (typeof p === 'string' ? p : '').trim().slice(0, MAX_PAIN_PHRASE);
    const norm = normPhrase(display);
    if (!display || !norm) return refuse(c, 400, { code: 'invalid_phrase', message: 'Every quote to assign needs its wording.' });
    if (!byNorm.has(norm)) byNorm.set(norm, display);
  }

  await ensurePainGroupsSchema(c.env);
  const newTitle = cleanPainTitle(body!.new_title);
  const hasGroupId = Object.prototype.hasOwnProperty.call(body, 'group_id') && body!.group_id != null;
  if (!newTitle === !hasGroupId) return refuse(c, 400, { code: 'target_required', message: 'Choose one theme, or name a new one.' });

  let groupId: number;
  let groupTitle: string;
  if (newTitle) {
    const nowIso = new Date().toISOString();
    const sort = await nextPainSort(c.env, projectId);
    const res = await c.env.DB.prepare(
      `INSERT INTO pain_groups (project_id, title, sort_order, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(projectId, newTitle, sort, nowIso, nowIso, user.id).run();
    groupId = lastInsertId(res);
    groupTitle = newTitle;
  } else {
    groupId = Number(body!.group_id);
    if (!Number.isFinite(groupId)) return refuse(c, 400, { code: 'invalid_group_id', message: 'That theme id is not valid.' });
    const g = await loadPainGroup(c.env, groupId);
    if (!g || g.project_id !== projectId) return refuse(c, 404, { code: 'theme_not_found', message: 'Theme not found on this venture.' });
    groupTitle = g.title;
  }

  const n = byNorm.size;
  try {
    await c.env.DB.batch([
      ...[...byNorm.values()].map((display) => upsertPainAliasStatement(c.env, projectId, groupId, display)!),
      logCycleWriteStatement(c.env, { projectId, userId: user.id, cycle: 'validate', module: 'problem-discovery',
        entityId: groupId, action: newTitle ? 'pain_group_created' : 'pain_group_assigned',
        summary: newTitle ? `${groupTitle} created with ${n} ${n === 1 ? 'quote' : 'quotes'}` : `${n} ${n === 1 ? 'quote' : 'quotes'} assigned to ${groupTitle}` }),
    ]);
  } catch (error) {
    // The new theme would hold nothing; take it back so a retry does not leave an empty one behind.
    if (newTitle) await c.env.DB.prepare('DELETE FROM pain_groups WHERE id = ? AND project_id = ?').bind(groupId, projectId).run();
    return refuse(c, 503, { code: 'assign_failed', message: 'The quotes could not be assigned. Nothing was saved; try again.', raw: error });
  }
  return c.json({ ...(await getPainGroupsView(c.env, projectId)), assigned: n, group_id: groupId });
});

progress.patch('/pain-groups/:groupId', async (c) => {
  const user = await requireAuth(c);
  const groupId = Number(c.req.param('groupId'));
  if (!Number.isFinite(groupId)) return c.json({ detail: 'Invalid id' }, 400);

  await ensurePainGroupsSchema(c.env);
  const g = await loadPainGroup(c.env, groupId);
  if (!g) return c.json({ detail: 'Group not found' }, 404);

  const project = await loadProject(c, g.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const title = cleanPainTitle(body?.title);
  if (!title) return c.json({ detail: 'title is required' }, 400);

  // Before the title changes, freeze any logged pains that resolve to this
  // group only via its current title-norm into explicit aliases, so the
  // rename doesn't silently move them back to implicit themes.
  if (normPhrase(title) !== normPhrase(g.title)) {
    await materializeTitleNormAliases(c.env, g.project_id, g);
  }

  await c.env.DB.prepare(
    'UPDATE pain_groups SET title = ?, updated_at = ? WHERE id = ?',
  ).bind(title, new Date().toISOString(), groupId).run();
  await logCycleWrite(c.env, { projectId: g.project_id, userId: user.id, cycle: 'validate', module: 'problem-discovery',
    entityId: groupId, action: 'pain_group_renamed', summary: `Renamed to ${title}` });

  return c.json(await getPainGroupsView(c.env, g.project_id));
});

// Delete a pain group. Its aliases revert to implicit themes.
progress.delete('/pain-groups/:groupId', async (c) => {
  const user = await requireAuth(c);
  const groupId = Number(c.req.param('groupId'));
  if (!Number.isFinite(groupId)) return c.json({ detail: 'Invalid id' }, 400);

  await ensurePainGroupsSchema(c.env);
  const g = await loadPainGroup(c.env, groupId);
  if (!g) return c.json({ detail: 'Group not found' }, 404);

  const project = await loadProject(c, g.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  // Explicit alias delete first — D1 may run with foreign_keys OFF, so we
  // can't rely on ON DELETE CASCADE to clear the alias rows.
  await c.env.DB.prepare('DELETE FROM pain_group_aliases WHERE group_id = ?').bind(groupId).run();
  await c.env.DB.prepare('DELETE FROM pain_groups WHERE id = ?').bind(groupId).run();
  await logCycleWrite(c.env, { projectId: g.project_id, userId: user.id, cycle: 'validate', module: 'problem-discovery',
    entityId: groupId, action: 'pain_group_deleted', summary: `${g.title} deleted` });

  return c.json(await getPainGroupsView(c.env, g.project_id));
});

// ---------------------------------------------------------------------------
// Roadmap (OKR kanban)
// ---------------------------------------------------------------------------
const KANBAN_STATUSES = new Set(['now', 'next', 'later', 'done']);

type OkrRow = {
  id: number;
  project_id: number;
  objective: string;
  key_results_json: string | null;
  kanban_status: string;
  quarter: string | null;
  sort_order: number;
  created_at: string | null;
  updated_at: string | null;
};

type KeyResult = {
  text: string;
  target: number | null;
  current: number | null;
  unit: string | null;
};

function normalizeKeyResults(raw: unknown): KeyResult[] {
  return asArrayOrEmpty<Record<string, unknown>>(raw).map((kr) => {
    const text = asStringOrNull(kr.text) || '';
    const target = kr.target == null || kr.target === '' ? null : Number(kr.target);
    const current = kr.current == null || kr.current === '' ? null : Number(kr.current);
    return {
      text,
      target: target != null && Number.isFinite(target) ? target : null,
      current: current != null && Number.isFinite(current) ? current : null,
      unit: asStringOrNull(kr.unit),
    };
  });
}

function serializeOkr(r: OkrRow) {
  const krs = safeJsonParseArray<Partial<KeyResult>>(r.key_results_json);
  // Compute aggregate progress as the average of (current/target) ratios,
  // clamped to [0, 1]. Mirrors backend.app.api.routes.progress._serialize_okr.
  let progress: number | null = null;
  if (krs.length > 0) {
    const ratios: number[] = [];
    for (const kr of krs) {
      const tgt = typeof kr.target === 'number' ? kr.target : null;
      const cur = typeof kr.current === 'number' ? kr.current : null;
      if (tgt != null && tgt !== 0 && cur != null) {
        ratios.push(Math.max(0, Math.min(1, cur / tgt)));
      }
    }
    if (ratios.length > 0) {
      progress = Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 1000) / 1000;
    }
  }
  return {
    id: r.id,
    project_id: r.project_id,
    objective: r.objective,
    key_results: krs,
    kanban_status: r.kanban_status,
    quarter: r.quarter,
    sort_order: r.sort_order,
    progress,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

const OKR_SELECT =
  `SELECT id, project_id, objective, key_results_json, kanban_status,
          quarter, sort_order, created_at, updated_at
     FROM roadmap_okrs`;

progress.get('/roadmap/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  const { results } = await c.env.DB.prepare(
    `${OKR_SELECT}
      WHERE project_id = ?
      ORDER BY kanban_status, sort_order, id`,
  ).bind(projectId).all<OkrRow>();

  return c.json({
    project_id: projectId,
    okrs: (results || []).map(serializeOkr),
  });
});

/**
 * A roadmap item create's checks, before its insert: the free-tier OKR cap,
 * which throws as `ensureTier` does, then the body. Exported for Build's Add
 * item (D690, #1693 decision 4), so both keep one cap and one validation.
 */
export async function roadmapCreateChecks(env: Env, user: User, projectId: number, body: Record<string, unknown> | null): Promise<
  | { error: { detail: string } }
  | { objective: string; kanbanStatus: string; keyResults: KeyResult[]; quarter: string | null; sortOrder: number }> {
  // Task #6 — free-tier OKR cap.
  if (holdsLicence(user, 'founder') && !userMeetsTier(user, 'growth')) {
    await ensureTierSchema(env);
    const existing = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM roadmap_okrs WHERE project_id = ?',
    ).bind(projectId).first<{ n: number }>();
    if (Number(existing?.n ?? 0) >= FREE_TIER_LIMITS.roadmapOkrs) {
      ensureTier(user, 'growth');
    }
  }

  if (!body || typeof body !== 'object') return { error: { detail: 'Body required' } };
  const objective = asStringOrNull(body.objective);
  if (!objective || !objective.trim()) return { error: { detail: 'objective is required' } };
  const kanbanStatus = (asStringOrNull(body.kanban_status) || 'now').toLowerCase();
  if (!KANBAN_STATUSES.has(kanbanStatus)) {
    return { error: { detail: `kanban_status must be one of ${[...KANBAN_STATUSES].sort().join(', ')}` } };
  }
  return {
    objective, kanbanStatus, keyResults: normalizeKeyResults(body.key_results),
    quarter: asStringOrNull(body.quarter), sortOrder: toNumberOr(body.sort_order, 0),
  };
}

progress.post('/roadmap/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const checked = await roadmapCreateChecks(c.env, user, projectId, body);
  if ('error' in checked) return c.json(checked.error, 400);
  const { objective, kanbanStatus, keyResults, quarter, sortOrder } = checked;
  const nowIso = new Date().toISOString();

  const res = await c.env.DB.prepare(
    `INSERT INTO roadmap_okrs
       (project_id, objective, key_results_json, kanban_status,
        quarter, sort_order, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    projectId, objective, JSON.stringify(keyResults),
    kanbanStatus, quarter, sortOrder, nowIso, nowIso, user.id,
  ).run();

  const newId = lastInsertId(res);
  await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'build', module: 'product-roadmap',
    entityId: newId, action: 'roadmap_created', summary: `${objective} created` });
  const row = await c.env.DB.prepare(`${OKR_SELECT} WHERE id = ?`)
    .bind(newId).first<OkrRow>();
  return c.json(serializeOkr(row as OkrRow));
});

progress.put('/roadmap/okr/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  // `kanban_status` is read here too, so the log can record where the card CAME
  // FROM. Without it every row's `from_status` is NULL and "moved out of Now" is
  // indistinguishable from "arrived in Now" — which is half of what the week
  // history is for.
  const existing = await c.env.DB.prepare(
    'SELECT id, project_id, kanban_status FROM roadmap_okrs WHERE id = ?',
  ).bind(id).first<{ id: number; project_id: number; kanban_status: string | null }>();
  if (!existing) return c.json({ detail: 'OKR not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ detail: 'Body required' }, 400);

  const objective = asStringOrNull(body.objective);
  if (!objective || !objective.trim()) {
    return c.json({ detail: 'objective is required' }, 400);
  }
  const kanbanStatus = (asStringOrNull(body.kanban_status) || 'now').toLowerCase();
  if (!KANBAN_STATUSES.has(kanbanStatus)) {
    return c.json({
      detail: `kanban_status must be one of ${[...KANBAN_STATUSES].sort().join(', ')}`,
    }, 400);
  }
  const keyResults = normalizeKeyResults(body.key_results);
  const quarter = asStringOrNull(body.quarter);
  const sortOrder = toNumberOr(body.sort_order, 0);

  await c.env.DB.prepare(
    `UPDATE roadmap_okrs
        SET objective = ?, key_results_json = ?, kanban_status = ?,
            quarter = ?, sort_order = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(
    objective, JSON.stringify(keyResults), kanbanStatus,
    quarter, sortOrder, new Date().toISOString(), id,
  ).run();

  const row = await c.env.DB.prepare(`${OKR_SELECT} WHERE id = ?`)
    .bind(id).first<OkrRow>();
  await logCycleWrite(c.env, { projectId: existing.project_id, userId: user.id, cycle: 'build', module: 'product-roadmap',
    entityId: id, action: 'roadmap_updated', summary: `${objective} updated` });
  return c.json(serializeOkr(row as OkrRow));
});

progress.delete('/roadmap/okr/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  // `kanban_status` is read here too, so the log can record where the card CAME
  // FROM. Without it every row's `from_status` is NULL and "moved out of Now" is
  // indistinguishable from "arrived in Now" — which is half of what the week
  // history is for.
  const existing = await c.env.DB.prepare(
    'SELECT id, project_id, kanban_status, objective FROM roadmap_okrs WHERE id = ?',
  ).bind(id).first<{ id: number; project_id: number; kanban_status: string | null; objective: string }>();
  if (!existing) return c.json({ detail: 'OKR not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  await deleteRoadmapItem(c.env, { projectId: existing.project_id, id, objective: existing.objective, userId: user.id });
  return c.json({ deleted: id });
});

/**
 * #6041: remove one roadmap item and what hangs on it, then log it. The one delete both routes call
 * (`DELETE /api/progress/roadmap/okr/:id` and Build's `DELETE /api/cycles/build/roadmap/:id`), each after its own
 * ownership and write gate. The item's dependency edges go with it, in either direction, in the same batch, so the
 * Dependencies view never draws an edge to an item that is gone. The table is migration 254's; a database that
 * never created it has no edges to remove.
 */
export async function deleteRoadmapItem(env: Env, a: { projectId: number; id: number; objective: string; userId: number }): Promise<void> {
  const edges = await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'okr_dependencies'").first();
  await env.DB.batch([
    ...(edges ? [env.DB.prepare('DELETE FROM okr_dependencies WHERE project_id = ? AND (okr_id = ? OR blocks_okr_id = ?)').bind(a.projectId, a.id, a.id)] : []),
    env.DB.prepare('DELETE FROM roadmap_okrs WHERE id = ? AND project_id = ?').bind(a.id, a.projectId),
  ]);
  await logCycleWrite(env, { projectId: a.projectId, userId: a.userId, cycle: 'build', module: 'product-roadmap',
    entityId: a.id, action: 'roadmap_deleted', summary: `${a.objective} deleted` });
}

/**
 * Migration 252's log, bootstrapped at runtime like its siblings.
 *
 * Keyed on `env.DB` rather than a module boolean, for the reason #203 found: a
 * module-level flag lets the first database to bootstrap mark the job done for
 * every database in the isolate.
 */
const OKR_MOVES_READY = new WeakMap<object, boolean>();
async function ensureOkrMovesSchema(env: Env): Promise<boolean> {
  const readyKey = env.DB as unknown as object;
  if (OKR_MOVES_READY.get(readyKey)) return true;
  try {
    await env.DB.exec(
      'CREATE TABLE IF NOT EXISTS okr_column_moves ('
      + 'id INTEGER PRIMARY KEY AUTOINCREMENT, '
      + 'project_id INTEGER NOT NULL, '
      + 'okr_id INTEGER NOT NULL, '
      + 'from_status TEXT, '
      + 'to_status TEXT NOT NULL, '
      + 'week_start TEXT NOT NULL, '
      + "moved_at TEXT NOT NULL DEFAULT (datetime('now')), "
      + 'moved_by INTEGER)',
    );
    await env.DB.exec(
      'CREATE INDEX IF NOT EXISTS idx_okr_moves_project_week'
      + ' ON okr_column_moves(project_id, week_start DESC)',
    );
    await env.DB.exec(
      'CREATE INDEX IF NOT EXISTS idx_okr_moves_okr ON okr_column_moves(okr_id, moved_at)',
    );
    OKR_MOVES_READY.set(readyKey, true);
    return true;
  } catch (e) {
    console.error('[progress] ensureOkrMovesSchema:', (e as Error).message);
    return false;
  }
}

/** Today in UTC, as `YYYY-MM-DD`. The week the log is written against. */
const utcToday = () => new Date().toISOString().slice(0, 10);

/**
 * A roadmap item's move: the column and order, its activity row, and its
 * `okr_column_moves` row when the column changed, which "shipped this month"
 * reads. Exported for Build's Move action (D690, #1693 decision 4). The caller
 * has loaded the item, checked access and validated the column.
 */
export async function moveRoadmapItem(env: Env, input: {
  existing: { id: number; project_id: number; kanban_status: string | null; objective: string };
  userId: number | null; kanbanStatus: string; sortOrder: number;
}): Promise<void> {
  const { existing, userId, kanbanStatus, sortOrder } = input;
  await env.DB.prepare(
    `UPDATE roadmap_okrs
        SET kanban_status = ?, sort_order = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(kanbanStatus, sortOrder, new Date().toISOString(), existing.id).run();
  // A failed history write must not turn an already-landed card move into a
  // failed request. The existing column-move ledger follows the same rule.
  try {
    await logCycleWrite(env, { projectId: existing.project_id, userId, cycle: 'build', module: 'product-roadmap',
      entityId: existing.id, action: 'roadmap_moved', summary: `${existing.objective} moved to ${kanbanStatus}` });
  } catch (e) { console.error('[progress] cycle roadmap activity:', (e as Error).message); }

  // MIGRATION 252 — log the transition, and only when the column actually changed.
  //
  // A re-order inside one column arrives here with the same `kanban_status`, and
  // logging it would put a "moved to Now" row in every week a founder tidied their
  // board — so `Carried only` would show nothing as carried, because every card
  // would have a commitment in the current week. The reorder is not a commitment.
  //
  // THE LOG NEVER FAILS THE MOVE. A card that moved on the board and then reported
  // an error is a card the founder will drag again; the history is worth less than
  // the move it describes.
  if (kanbanStatus !== (existing.kanban_status || '')) {
    try {
      if (await ensureOkrMovesSchema(env)) {
        const today = utcToday();
        await env.DB.prepare(
          'INSERT INTO okr_column_moves'
          + ' (project_id, okr_id, from_status, to_status, week_start, moved_by)'
          + ' VALUES (?, ?, ?, ?, ?, ?)',
        ).bind(
          existing.project_id, existing.id, existing.kanban_status || null, kanbanStatus,
          weekStartOf(today) || today, userId ?? null,
        ).run();
      }
    } catch (e) {
      console.error('[progress] okr move log:', (e as Error).message);
    }
  }
}

progress.post('/roadmap/okr/:id/move', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  // `kanban_status` is read here too, so the log can record where the card CAME
  // FROM. Without it every row's `from_status` is NULL and "moved out of Now" is
  // indistinguishable from "arrived in Now" — which is half of what the week
  // history is for.
  const existing = await c.env.DB.prepare(
    'SELECT id, project_id, kanban_status, objective FROM roadmap_okrs WHERE id = ?',
  ).bind(id).first<{ id: number; project_id: number; kanban_status: string | null; objective: string }>();
  if (!existing) return c.json({ detail: 'OKR not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ detail: 'Body required' }, 400);

  const kanbanStatus = (asStringOrNull(body.kanban_status) || '').toLowerCase();
  if (!KANBAN_STATUSES.has(kanbanStatus)) {
    return c.json({
      detail: `kanban_status must be one of ${[...KANBAN_STATUSES].sort().join(', ')}`,
    }, 400);
  }
  const sortOrder = toNumberOr(body.sort_order, 0);

  await moveRoadmapItem(c.env, { existing, userId: user.id, kanbanStatus, sortOrder });

  const row = await c.env.DB.prepare(`${OKR_SELECT} WHERE id = ?`)
    .bind(id).first<OkrRow>();
  return c.json(serializeOkr(row as OkrRow));
});

/**
 * GET /progress/roadmap/:projectId/weeks — the three week windows, as id sets.
 *
 * IDS AND NOT OBJECTIVES. The page already has every OKR from `listOkrs`; sending
 * them again under four keys would be the same rows four times and a second answer
 * to what an objective's title is. The page intersects.
 *
 * `history_since` IS THE HONEST PART. Migration 252 does not backfill — it says why
 * — so an OKR committed before the log existed is in `This week` and not in
 * `Last 4`. This field is the earliest week on record, and the page prints it, so a
 * reader can see the history's age rather than concluding the filter is broken.
 */
progress.get('/roadmap/:projectId/weeks', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  const empty = {
    last_four: [], ever_committed: [], carried: [],
    weeks: [], history_since: null, week_start: weekStartOf(utcToday()),
  };
  if (!(await ensureOkrMovesSchema(c.env))) return c.json(empty);

  let moves: MoveRow[] = [];
  let nowIds: number[] = [];
  try {
    const [m, n] = await Promise.all([
      c.env.DB.prepare(
        'SELECT okr_id, from_status, to_status, week_start, moved_at'
        + ' FROM okr_column_moves WHERE project_id = ? ORDER BY moved_at ASC LIMIT 2000',
      ).bind(projectId).all<MoveRow>(),
      c.env.DB.prepare(
        "SELECT id FROM roadmap_okrs WHERE project_id = ? AND kanban_status = 'now'",
      ).bind(projectId).all<{ id: number }>(),
    ]);
    moves = m.results || [];
    nowIds = (n.results || []).map((r) => Number(r.id));
  } catch (e) {
    console.error('[progress] roadmap weeks:', (e as Error).message);
    return c.json(empty);
  }

  const w = weekWindows(moves, nowIds, utcToday());
  return c.json({
    last_four: w.lastFour,
    ever_committed: w.everCommitted,
    carried: w.carried,
    weeks: w.weeks,
    // The OLDEST week, which is what "the history starts here" means. `weeks` is
    // newest-first, so it is the last element and not the first.
    history_since: w.weeks.length ? w.weeks[w.weeks.length - 1] : null,
    week_start: weekStartOf(utcToday()),
  });
});

// ---------------------------------------------------------------------------
// MVP Scope — value-ranked feature prioritization (Task #13, Roadmap module).
// Priority is derived, not chosen: High value → Core / active cycle,
// Medium → v2 / next-cycle candidate, Low → out of scope / deferred.
// Mirrors backend/app/api/routes/progress.py mvp-scope routes.
// ---------------------------------------------------------------------------
// Exported for Build's cycle routes, which write these columns too (D690, #1693 decision 3).
export const MVP_VALUES = new Set(['High', 'Medium', 'Low']);
export const MVP_EFFORTS = new Set(['S', 'M', 'L', 'XL']);
export const MVP_STATUSES = new Set(['Backlog', 'In Progress', 'Review', 'Done', 'Blocked']);

interface MvpRow {
  id: number;
  project_id: number;
  title: string;
  added_value: string;
  effort: string;
  priority_reason: string | null;
  delivery_status: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

// Lazy bootstrap so the route works even before migration 153 runs in prod.
const MVP_SCHEMA_READY = new WeakMap<object, boolean>();
async function ensureMvpSchema(env: Env): Promise<void> {
  if (MVP_SCHEMA_READY.get(bindingKey(env))) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS mvp_features (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       project_id INTEGER NOT NULL,
       title TEXT NOT NULL,
       added_value TEXT NOT NULL DEFAULT 'Medium',
       effort TEXT NOT NULL DEFAULT 'M',
       priority_reason TEXT,
       delivery_status TEXT NOT NULL DEFAULT 'Backlog',
       sort_order INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
     )`,
  ).run();
  await env.DB.prepare(
    `CREATE INDEX IF NOT EXISTS idx_mvp_features_project_order
       ON mvp_features (project_id, sort_order)`,
  ).run();
  MVP_SCHEMA_READY.set(bindingKey(env), true);
}

function mvpDerived(value: string): { scope_tier: string; cycle_assigned: string } {
  if (value === 'High') return { scope_tier: 'Core', cycle_assigned: 'Active cycle' };
  if (value === 'Medium') return { scope_tier: 'v2', cycle_assigned: 'Next cycle candidate' };
  return { scope_tier: 'Out of scope', cycle_assigned: 'Deferred from MVP' };
}

function serializeMvp(r: MvpRow) {
  return {
    id: r.id,
    project_id: r.project_id,
    title: r.title,
    added_value: r.added_value,
    effort: r.effort,
    priority_reason: r.priority_reason,
    delivery_status: r.delivery_status,
    sort_order: r.sort_order,
    ...mvpDerived(r.added_value),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

const MVP_SELECT =
  `SELECT id, project_id, title, added_value, effort, priority_reason,
          delivery_status, sort_order, created_at, updated_at
     FROM mvp_features`;

type MvpBody = {
  title: string;
  addedValue: string;
  effort: string;
  priorityReason: string | null;
  deliveryStatus: string;
  sortOrder: number;
};

function parseMvpBody(body: Record<string, unknown> | null): MvpBody | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Body required' };
  const title = (asStringOrNull(body.title) || '').trim();
  if (!title) return { error: 'title is required' };
  const addedValue = asStringOrNull(body.added_value) || 'High';
  if (!MVP_VALUES.has(addedValue)) {
    return { error: `added_value must be one of ${[...MVP_VALUES].sort().join(', ')}` };
  }
  const effort = asStringOrNull(body.effort) || 'M';
  if (!MVP_EFFORTS.has(effort)) {
    return { error: `effort must be one of ${[...MVP_EFFORTS].sort().join(', ')}` };
  }
  const deliveryStatus = asStringOrNull(body.delivery_status) || 'Backlog';
  if (!MVP_STATUSES.has(deliveryStatus)) {
    return { error: `delivery_status must be one of ${[...MVP_STATUSES].sort().join(', ')}` };
  }
  const priorityReason = (asStringOrNull(body.priority_reason) || '').trim() || null;
  const sortOrder = toNumberOr(body.sort_order, 0);
  return { title, addedValue, effort, priorityReason, deliveryStatus, sortOrder };
}

progress.get('/mvp-scope/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  await ensureMvpSchema(c.env);
  const { results } = await c.env.DB.prepare(
    `${MVP_SELECT} WHERE project_id = ? ORDER BY sort_order, id`,
  ).bind(projectId).all<MvpRow>();

  return c.json({ project_id: projectId, features: (results || []).map(serializeMvp) });
});

progress.post('/mvp-scope/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const raw = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const parsed = parseMvpBody(raw);
  if ('error' in parsed) return c.json({ detail: parsed.error }, 400);

  await ensureMvpSchema(c.env);
  const nowIso = new Date().toISOString();
  const res = await c.env.DB.prepare(
    `INSERT INTO mvp_features
       (project_id, title, added_value, effort, priority_reason,
        delivery_status, sort_order, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    projectId, parsed.title, parsed.addedValue, parsed.effort, parsed.priorityReason,
    parsed.deliveryStatus, parsed.sortOrder, nowIso, nowIso, user.id,
  ).run();

  const newId = lastInsertId(res);
  await logCycleWrite(c.env, { projectId, userId: user.id, cycle: 'build', module: 'solution-design',
    entityId: newId, action: 'mvp_feature_created', summary: `${parsed.title} created` });
  const row = await c.env.DB.prepare(`${MVP_SELECT} WHERE id = ?`)
    .bind(newId).first<MvpRow>();
  return c.json(serializeMvp(row as MvpRow));
});

progress.put('/mvp-scope/feature/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  await ensureMvpSchema(c.env);
  const existing = await c.env.DB.prepare(
    'SELECT id, project_id FROM mvp_features WHERE id = ?',
  ).bind(id).first<{ id: number; project_id: number }>();
  if (!existing) return c.json({ detail: 'Feature not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  const raw = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const parsed = parseMvpBody(raw);
  if ('error' in parsed) return c.json({ detail: parsed.error }, 400);

  await c.env.DB.prepare(
    `UPDATE mvp_features
        SET title = ?, added_value = ?, effort = ?, priority_reason = ?,
            delivery_status = ?, sort_order = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(
    parsed.title, parsed.addedValue, parsed.effort, parsed.priorityReason,
    parsed.deliveryStatus, parsed.sortOrder, new Date().toISOString(), id,
  ).run();

  const row = await c.env.DB.prepare(`${MVP_SELECT} WHERE id = ?`)
    .bind(id).first<MvpRow>();
  await logCycleWrite(c.env, { projectId: existing.project_id, userId: user.id, cycle: 'build', module: 'solution-design',
    entityId: id, action: 'mvp_feature_updated', summary: `${parsed.title} updated` });
  return c.json(serializeMvp(row as MvpRow));
});

progress.delete('/mvp-scope/feature/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);

  await ensureMvpSchema(c.env);
  const existing = await c.env.DB.prepare(
    'SELECT id, project_id, title FROM mvp_features WHERE id = ?',
  ).bind(id).first<{ id: number; project_id: number; title: string }>();
  if (!existing) return c.json({ detail: 'Feature not found' }, 404);

  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  await c.env.DB.prepare('DELETE FROM mvp_features WHERE id = ?').bind(id).run();
  await logCycleWrite(c.env, { projectId: existing.project_id, userId: user.id, cycle: 'build', module: 'solution-design',
    entityId: id, action: 'mvp_feature_deleted', summary: `${existing.title} deleted` });
  return c.json({ deleted: id });
});

// ---------------------------------------------------------------------------
// Signals — minimal port of FastAPI's /signals/:project_id aggregator.
//
// DiscoveryPage refreshes call this in parallel with /discovery/:projectId
// (Promise.all), so a 404 here would crash the discovery refresh. Until the
// metrics sub-surface ships (follow-up task) the users / revenue sliders
// report 0 with the same `reason: "no_metrics"` shape FastAPI returns when
// no MetricsSnapshot rows exist; the interview-derived signals slider works
// fully off the discovery_interviews table.
// ---------------------------------------------------------------------------
type SliderMeta = Record<string, unknown>;

function signalsSlider(rows: Array<{ hypotheses_json: string | null }>): {
  score: number;
  meta: SliderMeta;
} {
  if (rows.length === 0) {
    return { score: 0, meta: { reason: 'no_interviews' } };
  }
  const total = rows.length;
  let validated = 0;
  let invalidated = 0;
  for (const r of rows) {
    for (const h of safeJsonParseArray<Record<string, unknown>>(r.hypotheses_json)) {
      const status = (asStringOrNull(h.status) || '').toLowerCase();
      if (status === 'validated') validated += 1;
      else if (status === 'invalidated') invalidated += 1;
    }
  }
  const cadence = Math.max(0, Math.min(5, total / 4));
  const learning = Math.max(0, Math.min(5, validated * 0.5));
  const score = Math.max(0, Math.min(10, cadence + learning));
  return {
    score: Math.round(score * 100) / 100,
    meta: {
      interviews: total,
      validated_hypotheses: validated,
      invalidated_hypotheses: invalidated,
    },
  };
}

progress.get('/signals/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  const interviews = await c.env.DB.prepare(
    "SELECT hypotheses_json FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'",
  ).bind(projectId).all<{ hypotheses_json: string | null }>();

  const okrs = await c.env.DB.prepare(
    'SELECT kanban_status FROM roadmap_okrs WHERE project_id = ?',
  ).bind(projectId).all<{ kanban_status: string }>();

  const okrRows = okrs.results || [];
  const okrsDone = okrRows.filter((o) => o.kanban_status === 'done').length;
  const interviewRows = interviews.results || [];

  const sig = signalsSlider(interviewRows);
  // Users + revenue sliders require the project_metrics table, which is
  // out of scope for Task #8 — return zero with the same `reason` field
  // FastAPI emits when no snapshots exist.
  const usersScore = 0;
  const revenueScore = 0;
  const usersPts = 0;
  const revenuePts = 0;
  const signalsPts = Math.round((sig.score / 10) * 3 * 100) / 100;
  const total = Math.round(Math.min(usersPts + revenuePts + signalsPts, 15) * 100) / 100;

  return c.json({
    project_id: projectId,
    category: 'traction',
    max: 15,
    total,
    factors: {
      users:   { raw: usersScore,   points: usersPts,   max: 6, label: 'User adoption',       meta: { reason: 'no_metrics' } },
      revenue: { raw: revenueScore, points: revenuePts, max: 6, label: 'Revenue / pipeline',  meta: { reason: 'no_metrics' } },
      signals: { raw: sig.score,    points: signalsPts, max: 3, label: 'Validation signals',  meta: sig.meta },
    },
    summary: {
      interviews: interviewRows.length,
      okrs_total: okrRows.length,
      okrs_done: okrsDone,
      latest_metrics_date: null,
      latest_mrr: null,
      latest_active_users: null,
    },
  });
});

// ---------------------------------------------------------------------------
// Metrics snapshots — Task #1 (AG). Founders log periodic MRR / active-user
// metrics; readers see them on the project dashboard. The /signals slider
// stays as-is (zero out users/revenue) — wiring those is a follow-up.
// ---------------------------------------------------------------------------
type MetricsSnapshot = {
  id: number;
  project_id: number;
  snapshot_date: string;
  mrr: number | null;
  arr: number | null;
  cac: number | null;
  ltv: number | null;
  monthly_churn_pct: number | null;
  active_users: number | null;
  new_users: number | null;
  net_burn: number | null;
  cash_balance: number | null;
  headcount: number | null;
  nrr_pct: number | null;
  paying_accounts: number | null;
  notes: string | null;
  source: string | null;
  created_by: number | null;
  created_at: string;
};

type SerializedSnap = {
  id: number;
  project_id: number;
  snapshot_date: string;
  mrr: number | null;
  arr: number | null;
  cac: number | null;
  ltv: number | null;
  monthly_churn_pct: number | null;
  active_users: number | null;
  new_users: number | null;
  net_burn: number | null;
  cash_balance: number | null;
  headcount: number | null;
  nrr_pct: number | null;
  paying_accounts: number | null;
  notes: string | null;
  source: string | null;
  created_at: string;
};

/**
 * Lazy bootstrap for `project_metrics`. Canonical migration is
 * `249_project_metrics.sql`.
 *
 * WHAT THIS HELPER USED TO BE, AND WHY IT COULD NOT WORK. It was
 * `ensureMetricsSnapshotsSchema`, and `metrics_snapshots` was two tables under one
 * name: production's is the DEAL shape `routes/pipeline.ts` creates at runtime
 * (`deal_id NOT NULL`, `key_metrics`, `traction_score`, `ai_review`), while every
 * statement in this file writes a per-project series keyed on `project_id`.
 *
 * So the `have.size === 0` branch never ran in production — the table already
 * existed — and the ALTER branch below added only the ten columns in `required`.
 * `project_id`, `mrr`, `active_users`, `notes` and `source` were never in that
 * list, so they were never added, and every read, write and rollup in this file
 * threw `no such column: project_id`. Silently: the rollups are wrapped
 * defensively, so `computeLifecycleSignals` returned `latest_mrr: null` and
 * friends on every call, and a founder's KPI form failed on submit.
 *
 * The comment above `computeLifecycleSignals` even said "pipeline.ts also writes a
 * *deal-keyed* metrics_snapshots, so we ensure the founder-metrics shape first" —
 * which is what this helper was believed to do and could not, because an ALTER
 * cannot turn a `deal_id` table into a `project_id` one.
 *
 * Migration 249 gives the series its own table with exactly the shape this file
 * writes, and the CREATE below mirrors it. The ALTER branch is kept for an
 * environment that has an older `project_metrics` — migration 034 declared a
 * six-column version of this shape under the old name, so a database built from
 * that lineage can exist. It cannot rescue a wrong-keyed table and no longer
 * pretends to: `project_id` is in the CREATE and nowhere else, because a table
 * without it is not this table. See D87.
 */
/**
 * READINESS IS PER-DATABASE, NOT PER-MODULE. This was a plain `let … = false`, so
 * the first `env.DB` to bootstrap marked the helper done for every other one in
 * the isolate — a second database got skipped entirely and its table was never
 * created. In production there is one D1 and it never showed, which is exactly
 * the kind of "fine until it isn't" this repo keys on `env.DB` elsewhere:
 * `services/painGroups.ts` and `services/discoveryInterviewSchema.ts` both use a
 * `WeakMap` for this reason. Found by a test that bootstrapped two databases.
 */
const PROJECT_METRICS_READY = new WeakMap<object, boolean>();
export async function ensureProjectMetricsSchema(env: Env): Promise<void> {
  const key = env.DB as unknown as object;
  if (PROJECT_METRICS_READY.get(key)) return;
  try {
    const cols = await env.DB.prepare(`PRAGMA table_info(project_metrics)`).all<{ name: string }>();
    const have = new Set((cols.results || []).map((r) => r.name));
    if (have.size === 0) {
      await env.DB.exec(
        `CREATE TABLE IF NOT EXISTS project_metrics (`
          + ` id INTEGER PRIMARY KEY AUTOINCREMENT,`
          + ` project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,`
          + ` snapshot_date TEXT NOT NULL,`
          + ` mrr REAL, arr REAL, cac REAL, ltv REAL, monthly_churn_pct REAL,`
          + ` active_users INTEGER, new_users INTEGER,`
          + ` net_burn REAL, cash_balance REAL, headcount INTEGER,`
          + ` nrr_pct REAL, paying_accounts INTEGER,`
          + ` notes TEXT, source TEXT,`
          + ` created_by INTEGER REFERENCES users(id),`
          + ` created_at TEXT NOT NULL DEFAULT (datetime('now'))`
          + `)`,
      );
      try { await env.DB.exec(
        `CREATE INDEX IF NOT EXISTS idx_project_metrics_project ON project_metrics(project_id, snapshot_date DESC)`,
      ); } catch (e) { void e; }
      // Mirrors migration 249. One row per project per day per source, so a
      // re-sync upserts instead of deleting and re-inserting. A NULL source does
      // not collide in SQLite, which is deliberate — see the migration.
      try { await env.DB.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_metrics_day_source`
          + ` ON project_metrics(project_id, snapshot_date, source)`,
      ); } catch (e) { void e; }
    } else {
      const required: Array<[string, string]> = [
        ['arr', 'REAL'], ['cac', 'REAL'], ['ltv', 'REAL'],
        ['monthly_churn_pct', 'REAL'], ['new_users', 'INTEGER'],
        // Board-reporting metrics (migration 173). Runway is deliberately
        // absent: it is derived from cash ÷ net_burn, and a stored copy
        // would drift from the two numbers printed beside it.
        ['net_burn', 'REAL'], ['cash_balance', 'REAL'], ['headcount', 'INTEGER'],
        ['nrr_pct', 'REAL'], ['paying_accounts', 'INTEGER'],
      ];
      for (const [col, decl] of required) {
        if (!have.has(col)) {
          try { await env.DB.exec(`ALTER TABLE project_metrics ADD COLUMN ${col} ${decl}`); }
          catch (e) { void e; }
        }
      }
    }
    PROJECT_METRICS_READY.set(key, true);
  } catch (e) {
    console.error('[progress] ensureProjectMetricsSchema:', (e as Error).message);
  }
}

function serializeSnap(s: MetricsSnapshot): SerializedSnap {
  return {
    id: s.id,
    project_id: s.project_id,
    snapshot_date: s.snapshot_date,
    mrr: s.mrr,
    arr: s.arr ?? null,
    cac: s.cac ?? null,
    ltv: s.ltv ?? null,
    monthly_churn_pct: s.monthly_churn_pct ?? null,
    active_users: s.active_users,
    new_users: s.new_users ?? null,
    net_burn: s.net_burn ?? null,
    cash_balance: s.cash_balance ?? null,
    headcount: s.headcount ?? null,
    nrr_pct: s.nrr_pct ?? null,
    paying_accounts: s.paying_accounts ?? null,
    notes: s.notes,
    source: s.source,
    created_at: s.created_at,
  };
}

/**
 * D691 (`services/growKpis.ts`): a typed figure is never stored under a
 * connected source's name. D752: those names are `stripe` and `mercury`, each
 * written only by its own import, compared trimmed and lower-cased. D1095 adds
 * `google_sheets`, written only by a mapped metrics Sheet's sync.
 *
 * NOT SHEET_ONLY: a Sheet writes only columns Stripe and Mercury never write
 * (`services/google/growFeeds.ts`), so a reader that takes "the latest row"
 * and reads a Stripe or Mercury column from it skips `google_sheets` rows
 * (`COALESCE(source, '') <> 'google_sheets'`, written out in each statement); otherwise a Sheet row dated later would hide their figures.
 * D1609 adds `posthog`, which never writes a row here (#2409 decision G):
 * listing it only refuses a typed snapshot that claims to be PostHog's.
 */
export const CONNECTED_METRIC_SOURCES = Object.freeze(['stripe', 'mercury', 'google_sheets', 'posthog']);
export const isConnectedSource = (v: unknown): boolean =>
  typeof v === 'string' && CONNECTED_METRIC_SOURCES.includes(v.trim().toLowerCase());

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  // AN ARRAY OR AN OBJECT IS NEVER A NUMBER A CALLER MEANT, and `Number()`
  // disagrees: `Number([])` is 0 and `Number(['7'])` is 7, so a JSON body
  // carrying `"mrr": []` stored a snapshot of zero and `"target_value": []` a
  // target of zero — a figure nobody typed, indistinguishable afterwards from
  // one they did. Found by `metric_targets_store.test.ts` asserting that a
  // non-number is a 400; every caller of this helper had the same hole.
  if (typeof v === 'object') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

progress.get('/metrics/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);
  await ensureProjectMetricsSchema(c.env);
  let items: SerializedSnap[];
  try {
    const rows = await c.env.DB.prepare(
      `SELECT * FROM project_metrics WHERE project_id = ? ORDER BY snapshot_date DESC, id DESC LIMIT 200`,
    ).bind(projectId).all<MetricsSnapshot>();
    items = (rows.results || []).map(serializeSnap);
  } catch (e) {
    // D365 — A FAILED READ IS NOT AN EMPTY LOG. This caught the error and
    // answered 200 with `[]`, so the Lab Revenue page drew "no snapshots
    // logged", Use of Funds read its burn as never recorded, and the KPI
    // ledger and Grow desk counted nothing — each a claim about data nobody
    // read. Every caller already handles a rejected read (Unreadable, an
    // error banner, or a card that drops out), so the refusal reaches the
    // person as what it is. SQLite's text is logged, never returned.
    return refuse(c, 500, {
      code: 'metrics_read_failed',
      message: 'Your metric snapshots could not be read. This is not a claim that none are recorded; try again in a moment.',
      raw: e,
    });
  }
  // Frontend reads `snapshots` (MetricsPage) AND `items` (other consumers).
  return c.json({ items, snapshots: items });
});

/** D367: `YYYY-MM-DD` that names a real calendar day, or null. */
export function calendarDate(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === raw ? raw : null;
}

progress.post('/metrics/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  await ensureProjectMetricsSchema(c.env);
  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  // D752: a typed snapshot cannot claim Stripe or Mercury; D1095: nor Google Sheets.
  if (isConnectedSource(body?.source)) {
    return c.json({ detail: { code: 'source_reserved', message: 'Stripe, Mercury and Google Sheets figures come only from their own imports. Save this one without a source and it is recorded as typed. Nothing was saved.' } }, 400);
  }
  // D367 — THE DATE IS THE CALLER'S, NEVER TODAY BY DEFAULT. A snapshot's
  // date is the period its figures describe. Defaulting a missing one to
  // today stamped a period nobody chose (the Build desk sent none), so a
  // missing or unreal date is now refused and nothing is written.
  const dateRaw = String(body?.snapshot_date ?? '').trim();
  if (!dateRaw) {
    return c.json({ detail: { code: 'snapshot_date_required', message: 'Choose the date these figures describe. Nothing was saved.' } }, 400);
  }
  const snapshotDate = calendarDate(dateRaw);
  if (!snapshotDate) {
    return c.json({ detail: { code: 'snapshot_date_invalid', message: 'The snapshot date must be a real date written YYYY-MM-DD. Nothing was saved.' } }, 400);
  }
  const mrr = numOrNull(body?.mrr);
  let arr = numOrNull(body?.arr);
  if (arr == null && mrr != null) arr = mrr * 12;
  const cac = numOrNull(body?.cac);
  const ltv = numOrNull(body?.ltv);
  const churn = numOrNull(body?.monthly_churn_pct);
  const activeUsers = numOrNull(body?.active_users);
  const newUsers = numOrNull(body?.new_users);
  // Board-reporting metrics (migration 173). Runway is NOT accepted from
  // the client — it is derived from cash and burn in saasMetrics, so that
  // the three numbers cannot disagree inside one board pack.
  const netBurn = numOrNull(body?.net_burn);
  const cashBalance = numOrNull(body?.cash_balance);
  const headcount = numOrNull(body?.headcount);
  const nrrPct = numOrNull(body?.nrr_pct);
  const payingAccounts = numOrNull(body?.paying_accounts);
  const notes = body?.notes ? String(body.notes).slice(0, 4000) : null;
  const source = body?.source ? String(body.source).slice(0, 80) : 'manual';
  try {
    const r = await c.env.DB.prepare(
      `INSERT INTO project_metrics
         (project_id, snapshot_date, mrr, arr, cac, ltv, monthly_churn_pct,
          active_users, new_users, net_burn, cash_balance, headcount,
          nrr_pct, paying_accounts, notes, source, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).bind(
      projectId, snapshotDate, mrr, arr, cac, ltv, churn, activeUsers, newUsers,
      netBurn, cashBalance, headcount, nrrPct, payingAccounts, notes, source, user.id,
    ).run();
    const fresh = await c.env.DB.prepare('SELECT * FROM project_metrics WHERE id = ?')
      .bind(r.meta.last_row_id).first<MetricsSnapshot>();
    return c.json(serializeSnap(fresh as MetricsSnapshot));
  } catch (e) {
    const msg = (e as Error).message || '';
    console.error('[progress] metrics POST:', msg);
    // Schema drift (missing table/column) is recoverable from the FE
    // perspective — surface as 503 + retry hint instead of an opaque 500.
    const drift = /no such (table|column)/i.test(msg);
    return c.json(
      { detail: drift ? 'Metrics store not ready, please retry.' : 'Failed to save snapshot', code: drift ? 'schema_drift' : 'write_failed' },
      drift ? 503 : 500,
    );
  }
});

progress.put('/metrics/snapshot/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);
  await ensureProjectMetricsSchema(c.env);
  const existing = await c.env.DB.prepare('SELECT id, project_id, source FROM project_metrics WHERE id = ?')
    .bind(id).first<{ id: number; project_id: number; source: string | null }>();
  if (!existing) return c.json({ detail: 'Snapshot not found' }, 404);
  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  const fields: Array<[string, unknown]> = [
    ['snapshot_date', body.snapshot_date != null ? String(body.snapshot_date) : undefined],
    ['mrr', body.mrr !== undefined ? numOrNull(body.mrr) : undefined],
    ['arr', body.arr !== undefined ? numOrNull(body.arr) : undefined],
    ['cac', body.cac !== undefined ? numOrNull(body.cac) : undefined],
    ['ltv', body.ltv !== undefined ? numOrNull(body.ltv) : undefined],
    ['monthly_churn_pct', body.monthly_churn_pct !== undefined ? numOrNull(body.monthly_churn_pct) : undefined],
    ['active_users', body.active_users !== undefined ? numOrNull(body.active_users) : undefined],
    ['new_users', body.new_users !== undefined ? numOrNull(body.new_users) : undefined],
    ['net_burn', body.net_burn !== undefined ? numOrNull(body.net_burn) : undefined],
    ['cash_balance', body.cash_balance !== undefined ? numOrNull(body.cash_balance) : undefined],
    ['headcount', body.headcount !== undefined ? numOrNull(body.headcount) : undefined],
    ['nrr_pct', body.nrr_pct !== undefined ? numOrNull(body.nrr_pct) : undefined],
    ['paying_accounts', body.paying_accounts !== undefined ? numOrNull(body.paying_accounts) : undefined],
    ['notes', body.notes !== undefined ? (body.notes ? String(body.notes).slice(0, 4000) : null) : undefined],
  ];
  // D752: a Mercury row's date and figures are what the founder's Mercury read
  // gave; only its notes change. Delete it and save again to correct it.
  if (String(existing.source ?? '').trim().toLowerCase() === 'mercury'
    && fields.some(([k, v]) => k !== 'notes' && v !== undefined)) {
    return c.json({ detail: { code: 'mercury_figure_locked', message: 'This snapshot was read from your Mercury, so its date and figures cannot be edited. Delete it and save a new one. Nothing was changed.' } }, 409);
  }
  // D1095: a Google Sheets row is what the founder's Sheet holds; change the Sheet and sync again.
  if (String(existing.source ?? '').trim().toLowerCase() === 'google_sheets'
    && fields.some(([k, v]) => k !== 'notes' && v !== undefined)) {
    return c.json({ detail: { code: 'sheet_figure_locked', message: 'This snapshot was read from your Google Sheet, so its date and figures cannot be edited here. Change the Sheet and sync again. Nothing was changed.' } }, 409);
  }
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, v] of fields) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    binds.push(v);
  }
  if (sets.length === 0) {
    const cur = await c.env.DB.prepare('SELECT * FROM project_metrics WHERE id = ?').bind(id).first<MetricsSnapshot>();
    return c.json(serializeSnap(cur as MetricsSnapshot));
  }
  binds.push(id);
  try {
    await c.env.DB.prepare(`UPDATE project_metrics SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  } catch (e) {
    const msg = (e as Error).message || '';
    const drift = /no such (table|column)/i.test(msg);
    console.error('[progress] metrics PUT:', msg);
    return c.json(
      { detail: drift ? 'Metrics store not ready, please retry.' : 'Failed to update snapshot', code: drift ? 'schema_drift' : 'write_failed' },
      drift ? 503 : 500,
    );
  }
  const fresh = await c.env.DB.prepare('SELECT * FROM project_metrics WHERE id = ?').bind(id).first<MetricsSnapshot>();
  return c.json(serializeSnap(fresh as MetricsSnapshot));
});

progress.delete('/metrics/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);
  await ensureProjectMetricsSchema(c.env);
  const existing = await c.env.DB.prepare('SELECT id, project_id FROM project_metrics WHERE id = ?')
    .bind(id).first<{ id: number; project_id: number }>();
  if (!existing) return c.json({ detail: 'Snapshot not found' }, 404);
  const project = await loadProject(c, existing.project_id, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  await c.env.DB.prepare('DELETE FROM project_metrics WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

/**
 * METRIC TARGETS — the plan number a snapshot is read against.
 *
 * `metric_targets` has existed since migration 173 and until now had NEITHER a
 * reader NOR a writer anywhere in the worker or the SPA. That is the orphan-table
 * shape migration 215's header names by example: a table shipped with the right
 * columns and no end. Three surfaces have been telling a founder so, each in its
 * own words — `grow/focus`'s "Targets" chip ("no metric target is stored"), the
 * zone's Target stat tile ("No target source connected"), and the rail's
 * `unavailable` line. One route pair closes all three.
 *
 * `direction` IS WHY THIS IS NOT A SINGLE NUMBER PER METRIC. Being over the
 * number is good news for MRR and bad news for burn, and migration 173's own
 * comment gives the reason it is stored rather than inferred: without it "the UI
 * cannot tell whether being over the number is good news, and would colour a
 * burn overage green." The default for a key the list below marks as a
 * lower-is-better metric is therefore `down`, not the column default.
 *
 * NOTHING HERE DERIVES A STATUS. The route returns the target and the direction;
 * whether the latest snapshot meets it is computed where the two are drawn
 * together, from the snapshot the reader is looking at. Storing "met" would be a
 * second copy of an answer that changes every time a snapshot lands.
 */

/**
 * The keys a target may name, and the direction each one defaults to.
 *
 * TAKEN FROM THE SNAPSHOT, NOT FROM A LIST SOMEONE TYPED. Every key here is a
 * column `serializeSnap` returns, because a target on a key no snapshot carries
 * can never be compared against anything — it would sit in the Targets view
 * forever reading "Not recorded" and look like a bug in the reader rather than a
 * target for a metric this product does not store. Migration 173's comment lists
 * the same twelve.
 */
const METRIC_TARGET_KEYS: Record<string, 'up' | 'down'> = {
  mrr: 'up',
  arr: 'up',
  active_users: 'up',
  new_users: 'up',
  paying_accounts: 'up',
  ltv: 'up',
  nrr_pct: 'up',
  headcount: 'up',
  cash_balance: 'up',
  // Lower is better on all three, and this is the half a caller gets wrong.
  cac: 'down',
  monthly_churn_pct: 'down',
  net_burn: 'down',
};

interface MetricTargetRow {
  is_focus?: number | null;
  id: number;
  project_id: number;
  metric_key: string;
  target_value: number;
  direction: string;
  label: string | null;
  updated_at: string | null;
}

/**
 * Create `metric_targets` if this database has not run migration 173.
 *
 * The same lazy-ensure `ensureProjectMetricsSchema` above does, and for the
 * same reason: the dev SQLite file is not kept in sync with D1's migrations, so a
 * route that assumes the table exists is a 500 on a developer's first request.
 * The DDL is a copy of migration 173's, CHECK constraint included — if the two
 * ever disagree, `metric_targets_store.test.ts` builds its fixture from the
 * MIGRATION and fails.
 */
// KEYED ON `env.DB`, NOT A MODULE BOOLEAN. This was `let _metricTargetsReady =
// false`, which is the bug #203 found and fixed in `ensureProjectMetricsSchema`
// twenty lines up: a module-level flag is shared by every request an isolate
// serves, so the FIRST database to be bootstrapped marks the job done for all of
// them. Production has one D1 and it never showed there; a test, a preview Worker
// and production sharing one build is where it bites. Fixed here rather than left
// beside its own fix — the pattern is `services/painGroups.ts`'s.
const METRIC_TARGETS_READY = new WeakMap<object, boolean>();
async function ensureMetricTargetsSchema(env: Env): Promise<void> {
  const readyKey = env.DB as unknown as object;
  if (METRIC_TARGETS_READY.get(readyKey)) return;
  try {
    await env.DB.exec(
      'CREATE TABLE IF NOT EXISTS metric_targets ('
      + 'id INTEGER PRIMARY KEY AUTOINCREMENT, '
      + 'project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, '
      + 'metric_key TEXT NOT NULL, '
      + 'target_value REAL NOT NULL, '
      + "direction TEXT NOT NULL DEFAULT 'up' CHECK (direction IN ('up', 'down')), "
      + 'label TEXT, '
      + 'created_by INTEGER REFERENCES users(id), '
      + "created_at TEXT NOT NULL DEFAULT (datetime('now')), "
      + "updated_at TEXT NOT NULL DEFAULT (datetime('now')), "
      + 'UNIQUE (project_id, metric_key))',
    );
    await env.DB.exec(
      'CREATE INDEX IF NOT EXISTS idx_metric_targets_project ON metric_targets(project_id)',
    );
    const columns = await env.DB.prepare('PRAGMA table_info(metric_targets)').all<{ name: string }>();
    if (!(columns.results || []).some((col) => col.name === 'is_focus')) {
      await env.DB.exec('ALTER TABLE metric_targets ADD COLUMN is_focus INTEGER CHECK (is_focus IN (0, 1))');
    }
    await env.DB.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_metric_targets_focus ON metric_targets(project_id) WHERE is_focus = 1');
    METRIC_TARGETS_READY.set(readyKey, true);
  } catch (e) {
    console.error('[progress] ensureMetricTargetsSchema:', (e as Error).message);
  }
}

function serializeTarget(row: MetricTargetRow) {
  return {
    id: row.id,
    metric_key: row.metric_key,
    is_focus: row.is_focus == null ? null : row.is_focus === 1,
    target_value: row.target_value,
    direction: row.direction === 'down' ? 'down' : 'up',
    label: row.label ?? null,
    updated_at: row.updated_at ?? null,
  };
}

/** GET /progress/metrics/:projectId/targets — this project's plan numbers. */
progress.get('/metrics/:projectId/targets', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);
  await ensureMetricTargetsSchema(c.env);
  let items: ReturnType<typeof serializeTarget>[] = [];
  try {
    const rows = await c.env.DB.prepare(
      // The waitlist bar (D659) and the monthly interviews target (D685) share
      // the table, and are read by the Validate cycle against sign-ups and
      // interviews, not against a snapshot: neither is a target this view, its
      // editor or its snapshot comparison can read.
      `SELECT id, project_id, metric_key, target_value, direction, label, is_focus, updated_at
         FROM metric_targets WHERE project_id = ? AND metric_key NOT IN (?, ?) ORDER BY metric_key`,
    ).bind(projectId, WAITLIST_TARGET_KEY, INTERVIEWS_TARGET_KEY).all<MetricTargetRow>();
    items = (rows.results || []).map(serializeTarget);
  } catch (e) {
    console.error('[progress] targets GET:', (e as Error).message);
    return c.json({ detail: 'Metric targets are unreadable' }, 503);
  }
  // `keys` travels with the rows so the editor's picker is the route's own list
  // rather than a second copy in the SPA that can drift from what a write accepts.
  return c.json({ items, targets: items, keys: METRIC_TARGET_KEYS });
});

/**
 * PUT /progress/metrics/:projectId/targets — set one, or clear it.
 *
 * UPSERT RATHER THAN POST-THEN-PUT, because the table's own
 * `UNIQUE (project_id, metric_key)` says there is exactly one target per metric:
 * a founder revising this quarter's MRR number is editing the same row, and a
 * create/update split would make them find its id first to say so.
 *
 * `target_value: null` DELETES, and the alternative was worse. A target of 0 is a
 * real target ("get churn to zero"), so 0 cannot mean "no target" — and leaving
 * no way to clear one would make a mis-typed key permanent in the Targets view.
 */
progress.put('/metrics/:projectId/targets', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  await ensureMetricTargetsSchema(c.env);

  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  const metricKey = String(body.metric_key ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(METRIC_TARGET_KEYS, metricKey)) {
    return c.json({
      detail: `Unknown metric_key: ${metricKey || '(missing)'}`,
      keys: Object.keys(METRIC_TARGET_KEYS),
    }, 400);
  }

  const hasFocus = Object.prototype.hasOwnProperty.call(body, 'is_focus');
  if (hasFocus && typeof body.is_focus !== 'boolean') {
    return c.json({ detail: 'is_focus must be a boolean' }, 400);
  }
  if (body.is_focus === true) {
    const other = await c.env.DB.prepare(
      'SELECT id FROM metric_targets WHERE project_id = ? AND is_focus = 1 AND metric_key != ? LIMIT 1'
    ).bind(projectId, metricKey).first();
    if (other) return c.json({ detail: 'Clear the current focus before choosing another metric' }, 409);
  }
  if (hasFocus && body.target_value === undefined) {
    let written;
    try {
      written = await c.env.DB.prepare(
        "UPDATE metric_targets SET is_focus = ?, updated_at = datetime('now') WHERE project_id = ? AND metric_key = ?"
      ).bind(body.is_focus ? 1 : 0, projectId, metricKey).run();
    } catch (e) {
      if (/UNIQUE constraint failed/.test(String((e as Error).message))) {
        return c.json({ detail: 'This project already has a focus metric' }, 409);
      }
      throw e;
    }
    if (!written.meta?.changes) return c.json({ detail: 'Set a target before choosing it as the focus' }, 404);
    await logAdminAction(c.env, user.id, user.email, 'metric_target_focus_updated', { project_id: projectId, metric_key: metricKey, is_focus: body.is_focus });
    const row = await c.env.DB.prepare('SELECT * FROM metric_targets WHERE project_id = ? AND metric_key = ?')
      .bind(projectId, metricKey).first<MetricTargetRow>();
    return c.json({ ok: true, target: row ? serializeTarget(row) : null });
  }

  if (body.target_value === null) {
    await c.env.DB.prepare('DELETE FROM metric_targets WHERE project_id = ? AND metric_key = ?')
      .bind(projectId, metricKey).run();
    await logAdminAction(c.env, user.id, user.email, 'metric_target_cleared', { project_id: projectId, metric_key: metricKey });
    return c.json({ ok: true, cleared: metricKey });
  }

  const value = numOrNull(body.target_value);
  if (value == null) return c.json({ detail: 'target_value must be a number, or null to clear it' }, 400);
  // A caller may override the default direction — "grow headcount" and "hold
  // headcount down" are both real plans — but only to one of the two the CHECK
  // constraint admits, or the write fails at the database with a stack trace
  // where a 400 belongs.
  const asked = body.direction != null ? String(body.direction) : '';
  const direction = asked === 'up' || asked === 'down' ? asked : METRIC_TARGET_KEYS[metricKey];
  const label = body.label != null && String(body.label).trim()
    ? String(body.label).trim().slice(0, 120)
    : null;

  try {
    await c.env.DB.prepare(
      `INSERT INTO metric_targets (project_id, metric_key, target_value, direction, label, created_by, is_focus)
          VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, metric_key) DO UPDATE
        SET target_value = excluded.target_value,
            direction    = excluded.direction,
            label        = excluded.label,
            is_focus     = CASE WHEN ? = 1 THEN excluded.is_focus ELSE metric_targets.is_focus END,
            updated_at   = datetime('now')`,
  ).bind(projectId, metricKey, value, direction, label, user.id, hasFocus ? (body.is_focus ? 1 : 0) : null, hasFocus ? 1 : 0).run();
  } catch (e) {
    if (/UNIQUE constraint failed/.test(String((e as Error).message))) {
      return c.json({ detail: 'This project already has a focus metric' }, 409);
    }
    throw e;
  }
  await logAdminAction(c.env, user.id, user.email, 'metric_target_updated', { project_id: projectId, metric_key: metricKey });

  const fresh = await c.env.DB.prepare(
    `SELECT id, project_id, metric_key, target_value, direction, label, is_focus, updated_at
       FROM metric_targets WHERE project_id = ? AND metric_key = ?`,
  ).bind(projectId, metricKey).first<MetricTargetRow>();
  return c.json({ ok: true, target: fresh ? serializeTarget(fresh) : null });
});

/**
 * `/build/kpi`'s `Definitions` and `Import CSV` — migration 251 and
 * `services/metricsCsv.ts`. Task #176, FB5.
 *
 * Both ops were registered `unbuilt`, which renders NOTHING, so two of the
 * artboard's four ops were invisible on the page.
 *
 * THEY LIVE HERE AND NOT IN A NEW ROUTER because `/metrics/*` is this file's
 * surface: `ensureProjectMetricsSchema`, the snapshot CRUD, the targets pair and
 * the Stripe import are all above. A sibling router would split one zone's API
 * across two files, and the next reader would find half of it.
 */

/** A definition may only name a metric the series actually has a column for. */
type MetricDefinitionRow = {
  id: number;
  metric_key: string;
  definition: string;
  source_kind: string;
  updated_at: string | null;
  created_at: string | null;
};

/**
 * 'manual' | 'stripe' | 'derived' | 'posthog' (D1609) — where the founder INTENDS this metric to come
 * from, which is not the same question as `project_metrics.source` (where one row
 * did come from). See migration 251: the two disagreeing is a finding.
 */
const DEFINITION_SOURCES = new Set(['manual', 'stripe', 'derived', 'posthog']);

// Keyed on `env.DB`, for the reason the comment above `METRIC_TARGETS_READY` gives.
const METRIC_DEFINITIONS_READY = new WeakMap<object, boolean>();
async function ensureMetricDefinitionsSchema(env: Env): Promise<void> {
  const readyKey = env.DB as unknown as object;
  if (METRIC_DEFINITIONS_READY.get(readyKey)) return;
  try {
    await env.DB.exec(
      'CREATE TABLE IF NOT EXISTS metric_definitions ('
      + 'id INTEGER PRIMARY KEY AUTOINCREMENT, '
      + 'project_id INTEGER NOT NULL, '
      + 'metric_key TEXT NOT NULL, '
      + 'definition TEXT NOT NULL, '
      + "source_kind TEXT NOT NULL DEFAULT 'manual', "
      + 'created_by INTEGER, '
      + "created_at TEXT NOT NULL DEFAULT (datetime('now')), "
      + 'updated_at TEXT, '
      + 'UNIQUE (project_id, metric_key))',
    );
    await env.DB.exec(
      'CREATE INDEX IF NOT EXISTS idx_metric_definitions_project ON metric_definitions(project_id)',
    );
    METRIC_DEFINITIONS_READY.set(readyKey, true);
  } catch (e) {
    console.error('[progress] ensureMetricDefinitionsSchema:', (e as Error).message);
  }
}

/**
 * GET /progress/metrics/:projectId/definitions — what each metric means here.
 *
 * `keys` travels with the rows, exactly as the targets route does it, so the
 * editor's picker is the route's own list rather than a second copy in the SPA
 * that can drift from what a write accepts.
 */
progress.get('/metrics/:projectId/definitions', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);
  await ensureMetricDefinitionsSchema(c.env);
  let items: MetricDefinitionRow[] = [];
  try {
    const rows = await c.env.DB.prepare(
      `SELECT id, metric_key, definition, source_kind, created_at, updated_at
         FROM metric_definitions WHERE project_id = ? ORDER BY metric_key`,
    ).bind(projectId).all<MetricDefinitionRow>();
    items = rows.results || [];
  } catch (e) {
    console.error('[progress] definitions GET:', (e as Error).message);
  }
  return c.json({
    items,
    keys: Object.keys(METRIC_TARGET_KEYS),
    sources: [...DEFINITION_SOURCES],
  });
});

/**
 * PUT /progress/metrics/:projectId/definitions — write one, or clear it.
 *
 * UPSERT, because `UNIQUE (project_id, metric_key)` says there is exactly one
 * definition per metric: a founder rewording what "net burn" excludes is editing
 * the same row, and a create/update split would make them find its id first.
 *
 * `definition: null` DELETES. An empty string cannot mean "no definition" —
 * `trim()` would make a founder who typed only spaces indistinguishable from one
 * clearing the row — so the null is explicit and a blank string is a 400.
 */
progress.put('/metrics/:projectId/definitions', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  await ensureMetricDefinitionsSchema(c.env);

  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  const metricKey = String(body.metric_key ?? '').trim();
  if (!Object.prototype.hasOwnProperty.call(METRIC_TARGET_KEYS, metricKey)) {
    return c.json({
      detail: `Unknown metric_key: ${metricKey || '(missing)'}`,
      keys: Object.keys(METRIC_TARGET_KEYS),
    }, 400);
  }

  if (body.definition === null) {
    await c.env.DB.prepare('DELETE FROM metric_definitions WHERE project_id = ? AND metric_key = ?')
      .bind(projectId, metricKey).run();
    return c.json({ ok: true, cleared: metricKey });
  }

  const text = String(body.definition ?? '').trim();
  if (!text) return c.json({ detail: 'definition must be text, or null to clear it' }, 400);
  const asked = String(body.source_kind ?? '').trim();
  const sourceKind = DEFINITION_SOURCES.has(asked) ? asked : 'manual';

  await c.env.DB.prepare(
    `INSERT INTO metric_definitions (project_id, metric_key, definition, source_kind, created_by)
          VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, metric_key) DO UPDATE
        SET definition  = excluded.definition,
            source_kind = excluded.source_kind,
            updated_at  = datetime('now')`,
  ).bind(projectId, metricKey, text.slice(0, 4000), sourceKind, user.id).run();

  const fresh = await c.env.DB.prepare(
    `SELECT id, metric_key, definition, source_kind, created_at, updated_at
       FROM metric_definitions WHERE project_id = ? AND metric_key = ?`,
  ).bind(projectId, metricKey).first<MetricDefinitionRow>();
  return c.json({ ok: true, definition: fresh ?? null });
});

/**
 * POST /progress/metrics/:projectId/import-csv — fourteen months in one paste.
 *
 * `{ csv: '…', dry_run?: true }` in; `{ written, rejected, ignored, rows }` out.
 *
 * THE VERDICT IS PER LINE, AND THAT IS THE POINT. An importer that reports "OK"
 * while eleven of fourteen months went missing is worse than one that fails: the
 * founder finds out six weeks later when a board pack is short. Every rejected
 * line comes back with its file line number and the reason, and the page prints
 * them.
 *
 * `dry_run` WRITES NOTHING and returns the same verdict, so a founder can see what
 * a file would do before it does it. It is the same code path — a second
 * "validate" endpoint would be a second answer to the same question.
 *
 * `source = 'csv'` RATHER THAN 'manual'. `project_metrics` is unique on
 * `(project_id, snapshot_date, source)`, so an import cannot overwrite a figure
 * the founder typed by hand, and re-importing a corrected file updates the
 * import's own rows instead of adding a second set. A NULL source would not
 * collide at all (SQLite treats NULLs as distinct), which is exactly the
 * duplicate this avoids.
 */
progress.post('/metrics/:projectId/import-csv', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  await ensureProjectMetricsSchema(c.env);

  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  const csv = String(body.csv ?? '');
  // The cap is on BYTES as well as rows: `planImport` walks the string once, and
  // a megabyte of paste is a request that should be refused rather than parsed.
  if (csv.length > 512_000) {
    return c.json({ detail: 'The file is too large for one import — split it.' }, 413);
  }
  const plan = planImport(csv);
  const dryRun = body.dry_run === true;

  if (dryRun || !plan.rows.length) {
    return c.json({
      written: 0,
      dry_run: dryRun,
      would_write: plan.rows.length,
      rejected: plan.rejected,
      ignored: plan.ignored,
      columns: plan.columns,
      rows: plan.rows,
    });
  }

  // ONE STATEMENT PER ROW, NOT ONE BUILT FROM THE COLUMNS PRESENT. Every metric
  // column is named, with `NULL` for the ones this file did not carry — except
  // that `DO UPDATE` sets only what arrived, via `COALESCE`, so a second file
  // carrying just `headcount` does not blank the MRR the first one imported.
  const statements = plan.rows.map((row) => c.env.DB.prepare(
    `INSERT INTO project_metrics
       (project_id, snapshot_date, mrr, arr, cac, ltv, monthly_churn_pct,
        active_users, new_users, net_burn, cash_balance, headcount,
        nrr_pct, paying_accounts, notes, source, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'csv', ?)
     ON CONFLICT(project_id, snapshot_date, source) DO UPDATE SET
       mrr = COALESCE(excluded.mrr, mrr),
       arr = COALESCE(excluded.arr, arr),
       cac = COALESCE(excluded.cac, cac),
       ltv = COALESCE(excluded.ltv, ltv),
       monthly_churn_pct = COALESCE(excluded.monthly_churn_pct, monthly_churn_pct),
       active_users = COALESCE(excluded.active_users, active_users),
       new_users = COALESCE(excluded.new_users, new_users),
       net_burn = COALESCE(excluded.net_burn, net_burn),
       cash_balance = COALESCE(excluded.cash_balance, cash_balance),
       headcount = COALESCE(excluded.headcount, headcount),
       nrr_pct = COALESCE(excluded.nrr_pct, nrr_pct),
       paying_accounts = COALESCE(excluded.paying_accounts, paying_accounts),
       notes = COALESCE(excluded.notes, notes)`,
  ).bind(
    projectId, row.snapshot_date,
    row.values.mrr ?? null, row.values.arr ?? null, row.values.cac ?? null,
    row.values.ltv ?? null, row.values.monthly_churn_pct ?? null,
    row.values.active_users ?? null, row.values.new_users ?? null,
    row.values.net_burn ?? null, row.values.cash_balance ?? null,
    row.values.headcount ?? null, row.values.nrr_pct ?? null,
    row.values.paying_accounts ?? null, row.notes ?? null, user.id,
  ));

  try {
    await c.env.DB.batch(statements);
  } catch (e) {
    const msg = (e as Error).message || '';
    console.error('[progress] import-csv:', msg);
    // NOTHING PARTIAL IS CLAIMED. `batch` is atomic on real D1, so a failure
    // wrote nothing; reporting a count here would be a guess.
    return c.json({
      detail: /no such (table|column)/i.test(msg)
        ? 'Metrics store not ready, please retry.'
        : 'The import could not be written. Nothing was saved.',
      written: 0,
      rejected: plan.rejected,
    }, /no such (table|column)/i.test(msg) ? 503 : 500);
  }

  return c.json({
    written: plan.rows.length,
    dry_run: false,
    rejected: plan.rejected,
    ignored: plan.ignored,
    columns: plan.columns,
    months: plan.rows.map((r) => r.snapshot_date),
  });
});

// Task #3 (DF) — time-series aggregator. Returns
// `{ series: [{date, value}, ...] }` so charts can render even when no
// snapshots exist (empty array, not 5xx).
progress.get('/metrics/:projectId/series', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);
  await ensureProjectMetricsSchema(c.env);

  const allowed = new Set(['mrr', 'arr', 'cac', 'ltv', 'monthly_churn_pct', 'active_users', 'new_users']);
  const metric = String(c.req.query('metric') || 'mrr');
  const safeMetric = allowed.has(metric) ? metric : 'mrr';
  const granularity = String(c.req.query('granularity') || 'snapshot'); // snapshot|month
  let series: Array<{ date: string; value: number | null }> = [];
  try {
    if (granularity === 'month') {
      const rows = await c.env.DB.prepare(
        `SELECT substr(snapshot_date, 1, 7) AS bucket, AVG(${safeMetric}) AS v
           FROM project_metrics WHERE project_id = ? AND (COALESCE(source, '') <> 'google_sheets' OR ${safeMetric} IS NOT NULL)
           GROUP BY bucket ORDER BY bucket ASC`,
      ).bind(projectId).all<{ bucket: string; v: number | null }>();
      series = (rows.results || []).map((r) => ({ date: r.bucket, value: r.v }));
    } else {
      const rows = await c.env.DB.prepare(
        `SELECT snapshot_date AS date, ${safeMetric} AS v
           FROM project_metrics WHERE project_id = ? AND (COALESCE(source, '') <> 'google_sheets' OR ${safeMetric} IS NOT NULL)
           ORDER BY snapshot_date ASC, id ASC`,
      ).bind(projectId).all<{ date: string; v: number | null }>();
      series = (rows.results || []).map((r) => ({ date: r.date, value: r.v }));
    }
  } catch (e) {
    console.error('[progress] metrics series:', (e as Error).message);
  }
  return c.json({ project_id: projectId, metric: safeMetric, granularity, series });
});

/**
 * Build queue #121 — GET /metrics/:projectId/summary
 *
 * Derived KPIs computed from the snapshot series (services/saasMetrics.ts)
 * rather than from anything a founder typed into a deck field. Returns
 * `unavailable[]` alongside the numbers: a blank KPI tells the founder
 * exactly which input it needs instead of reading as a zero or a bug.
 */
progress.get('/metrics/:projectId/summary', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);
  await ensureProjectMetricsSchema(c.env);

  let rows: SaasSnapshot[] = [];
  try {
    const res = await c.env.DB.prepare(
      `SELECT snapshot_date, mrr, arr, cac, ltv, monthly_churn_pct, active_users, new_users
         FROM project_metrics WHERE project_id = ? AND COALESCE(source, '') <> 'google_sheets'
         ORDER BY snapshot_date ASC, id ASC LIMIT 500`,
    ).bind(projectId).all<SaasSnapshot>();
    rows = res.results || [];
  } catch (e) {
    console.error('[progress] metrics summary:', (e as Error).message);
  }
  return c.json({
    project_id: projectId,
    ...summariseSaasMetrics(rows),
    mrr_series: saasSparkline(rows, 'mrr'),
  });
});

progress.post('/metrics/:projectId/import-stripe', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  // Wire the button to the real Stripe sync: read the founder's active Stripe
  // integration, compute live MRR/ARR/churn/customers, and write a
  // `source='stripe'` metrics snapshot for this project. No fake success — each
  // failure mode surfaces a typed code the Metrics page already handles.
  const result = await syncStripeForUser(c.env, user.id, projectId);

  if (!result.ok) {
    // Not connected / credentials missing → prompt to connect or use manual entry.
    if (result.detail === 'not_connected' || result.detail === 'credentials_missing') {
      return c.json({
        detail: {
          code: 'stripe_not_connected',
          message: 'No Stripe billing integration connected. Use manual entry instead.',
        },
      }, 400);
    }
    // Any other failure (e.g. Stripe API error): our sentence in
    // `detail.message`; the founder's own Stripe account's reason, clipped, in
    // `upstream` (D278 — the owner of the connected account may read it).
    const b = refusalBody({
      code: 'stripe_sync_failed',
      message: 'The Stripe import did not complete. Nothing was saved from it; check the connection and try again.',
      raw: result.detail,
      audience: 'owner',
    });
    return c.json({ detail: { code: 'stripe_sync_failed', message: b.message }, upstream: b.upstream }, 502);
  }

  // Connected, but the account has no usable billing data (no active/trialing
  // subscriptions) → existing "connected but no synced data yet" guidance.
  if (!result.mrr && !result.customers) {
    return c.json({
      detail: { code: 'stripe_no_data', message: 'Stripe is connected but has no synced billing data yet.' },
    }, 400);
  }

  return c.json({
    ok: true,
    imported: result.imported,
    source: 'stripe',
    // D366: a figure the sync did not return is null, never a $0 / 0 customers.
    mrr: Number.isFinite(result.mrr) ? result.mrr : null,
    customers: Number.isFinite(result.customers) ? result.customers : null,
  });
});

// ---------------------------------------------------------------------------
// Startup Lifecycle module (documentation/audits/FOUNDER_UX_AUDIT.md, Critical #1).
//
// A FOUNDER-editable lifecycle stage + a checklist whose completion is DERIVED
// at read time from real signals (published landing page, logged interviews,
// latest metrics snapshot, active raise prospects). Only the non-derivable
// items are stored as founder check-offs in projects.lifecycle_manual_checks.
//
// Kept deliberately separate from the privileged projects.stage/status/
// playbook_week trio — those are never touched here. Advancement is SUGGESTED,
// never automatic: the founder confirms a move via PUT.
// ---------------------------------------------------------------------------
// #1447 — Raise comes before Grow, as in the founder sidebar and the owner's
// blueprint (#1440). Studio's "Do these next" reads the current stage's checklist.
export const LIFECYCLE_STAGES = ['idea', 'validate', 'build', 'launch', 'raise', 'grow'] as const;
type LifecycleStage = typeof LIFECYCLE_STAGES[number];

const LIFECYCLE_STAGE_META: Record<LifecycleStage, { label: string; goal: string }> = {
  idea: { label: 'Idea', goal: 'Shape the concept and capture it' },
  validate: { label: 'Validate', goal: 'Prove someone wants it' },
  build: { label: 'Build', goal: 'Ship the MVP with the right people' },
  launch: { label: 'Launch', goal: 'Get to market' },
  raise: { label: 'Raise', goal: 'Fund the next stage' },
  grow: { label: 'Grow', goal: 'Find repeatable traction' },
};

// Additive + idempotent columns on `projects`, same WeakMap pattern as the
// ensure* helpers in routes/projects.ts so a cold D1 isolate / dev SQLite works
// before migration 139 applies.
const _lifecycleColsReady = new WeakMap<object, true>();
async function ensureLifecycleColumns(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_lifecycleColsReady.has(db)) return;
  try { await env.DB.exec(`ALTER TABLE projects ADD COLUMN lifecycle_stage TEXT`); }
  catch (_e) { /* duplicate column on re-run is fine */ }
  try { await env.DB.exec(`ALTER TABLE projects ADD COLUMN lifecycle_manual_checks TEXT`); }
  catch (_e) { /* duplicate column on re-run is fine */ }
  _lifecycleColsReady.set(db, true);
}

function normalizeLifecycleStage(raw: unknown): LifecycleStage | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  return (LIFECYCLE_STAGES as readonly string[]).includes(v) ? (v as LifecycleStage) : null;
}

function parseManualChecks(raw: string | null | undefined): Record<string, boolean> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length <= 64) out[k] = val === true;
    }
    return out;
  } catch {
    return {};
  }
}

type LifecycleSignals = {
  landing_published: boolean;
  interview_count: number;
  latest_mrr: number | null;
  active_users: number | null;
  monthly_churn_pct: number | null;
  new_users: number | null;
  active_prospects: number;
};

// Every query is wrapped defensively: source tables may be absent on a cold
// isolate, and pipeline.ts also writes a *deal-keyed* project_metrics, so we
// ensure the founder-metrics shape first and never let a signal miss 500 the GET.
async function computeLifecycleSignals(env: Env, projectId: number): Promise<LifecycleSignals> {
  const out: LifecycleSignals = {
    landing_published: false,
    interview_count: 0,
    latest_mrr: null,
    active_users: null,
    monthly_churn_pct: null,
    new_users: null,
    active_prospects: 0,
  };
  try {
    // Multi-page sites: "published" if ANY page of the project is live.
    const lp = await env.DB.prepare('SELECT MAX(COALESCE(published, 0)) AS published FROM landing_pages WHERE project_id = ?')
      .bind(projectId).first<{ published: number | null }>();
    out.landing_published = Number(lp?.published ?? 0) === 1;
  } catch (_e) { /* table may not exist yet */ }
  try {
    const di = await env.DB.prepare("SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'")
      .bind(projectId).first<{ n: number }>();
    out.interview_count = Number(di?.n ?? 0);
  } catch (_e) { /* noop */ }
  try {
    await ensureProjectMetricsSchema(env);
    const ms = await env.DB.prepare(
      `SELECT mrr, active_users, monthly_churn_pct, new_users
         FROM project_metrics WHERE project_id = ? AND COALESCE(source, '') <> 'google_sheets'
        ORDER BY snapshot_date DESC, id DESC LIMIT 1`,
    ).bind(projectId).first<{
      mrr: number | null; active_users: number | null;
      monthly_churn_pct: number | null; new_users: number | null;
    }>();
    if (ms) {
      out.latest_mrr = ms.mrr == null ? null : Number(ms.mrr);
      out.active_users = ms.active_users == null ? null : Number(ms.active_users);
      out.monthly_churn_pct = ms.monthly_churn_pct == null ? null : Number(ms.monthly_churn_pct);
      out.new_users = ms.new_users == null ? null : Number(ms.new_users);
    }
  } catch (_e) { /* noop */ }
  try {
    const rp = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM raise_prospects WHERE project_id = ? AND stage != 'passed'`,
    ).bind(projectId).first<{ n: number }>();
    out.active_prospects = Number(rp?.n ?? 0);
  } catch (_e) { /* noop */ }
  return out;
}

// The unstored default: infer the furthest stage the real signals justify.
// Deliberately conservative (never jumps to build/launch, which have no reliable
// signal) — suggestions nudge the founder forward from there.
export function inferStageFromSignals(s: LifecycleSignals): LifecycleStage {
  if ((s.latest_mrr ?? 0) > 0) return 'grow';
  if (s.active_prospects > 0) return 'raise';
  if (s.landing_published && s.interview_count >= 5) return 'validate';
  return 'idea';
}

type ChecklistItem = { key: string; label: string; done: boolean; href: string; manual: boolean };

/**
 * D8776 (#8776, BLR05B): a checklist row that opens Build's "Quarters, dependencies and scenarios"
 * (`/build/roadmap`) names that page's view, keeps the venture, and says it came from Home's checklist
 * (`from=home&step=<key>`), so the page can name the row and send Back to Home. The landing names only the
 * keys it knows (`frontend/src/pages/cycles/roadmapShortcut.js` CHECKLIST_STEPS).
 */
export function roadmapChecklistHref(projectId: number | null, key: string): string {
  const q = new URLSearchParams();
  if (Number.isInteger(projectId) && (projectId as number) > 0) q.set('project_id', String(projectId));
  q.set('view', 'quarters');
  q.set('from', 'home');
  q.set('step', key);
  return `/build/roadmap?${q.toString()}`;
}

export function buildLifecycleChecklist(
  stage: LifecycleStage,
  s: LifecycleSignals,
  manual: Record<string, boolean>,
  projectId: number | null = null,
): ChecklistItem[] {
  const m = (k: string): boolean => manual[k] === true;
  switch (stage) {
    case 'idea':
      return [
        { key: 'concept_summary', label: 'Write a one-line concept summary', done: m('concept_summary'), href: '/studio', manual: true },
        { key: 'talk_cofounders', label: 'Talk to 3 potential co-founders', done: m('talk_cofounders'), href: '/build/team?tab=cofounder', manual: true },
        { key: 'first_hypothesis', label: 'Note your riskiest assumption', done: m('first_hypothesis'), href: '/validate/customer-research', manual: true },
      ];
    case 'validate':
      return [
        { key: 'landing_published', label: 'Publish a landing page', done: s.landing_published, href: '/build/brand', manual: false },
        { key: 'interviews_5', label: 'Log 5 customer interviews', done: s.interview_count >= 5, href: '/validate/customer-research', manual: false },
        { key: 'validated_hypothesis', label: 'Validate a key hypothesis', done: m('validated_hypothesis'), href: '/validate/customer-research', manual: true },
      ];
    case 'build':
      return [
        { key: 'roadmap_set', label: 'Set a 90-day roadmap', done: m('roadmap_set'), href: roadmapChecklistHref(projectId, 'roadmap_set'), manual: true },
        { key: 'key_role_filled', label: 'Fill a key team role', done: m('key_role_filled'), href: '/build/team', manual: true },
        { key: 'mvp_shipped', label: 'Ship your MVP', done: m('mvp_shipped'), href: roadmapChecklistHref(projectId, 'mvp_shipped'), manual: true },
      ];
    case 'launch':
      return [
        { key: 'launch_page', label: 'Publish your public launch page', done: s.landing_published, href: '/build/brand', manual: false },
        { key: 'first_campaign', label: 'Run your first campaign', done: m('first_campaign'), href: '/build/brand', manual: true },
        { key: 'launch_checklist', label: 'Complete your launch checklist', done: m('launch_checklist'), href: roadmapChecklistHref(projectId, 'launch_checklist'), manual: true },
      ];
    case 'grow':
      return [
        { key: 'metrics_logged', label: 'Log weekly metrics / connect Stripe', done: (s.latest_mrr ?? 0) > 0 || (s.active_users ?? 0) > 0, href: '/build/kpi', manual: false },
        { key: 'mrr_positive', label: 'Reach positive MRR', done: (s.latest_mrr ?? 0) > 0, href: '/build/kpi', manual: false },
        { key: 'retention_tracked', label: 'Track retention & churn', done: m('retention_tracked'), href: '/build/kpi', manual: true },
      ];
    case 'raise':
      return [
        { key: 'investors_10', label: 'Add 10 investors to your pipeline', done: s.active_prospects >= 10, href: '/raise/capital', manual: false },
        { key: 'pitch_ready', label: 'Prepare your pitch deck', done: m('pitch_ready'), href: '/raise/pitch', manual: true },
        { key: 'data_room', label: 'Assemble your data room', done: m('data_room'), href: '/raise/data-room', manual: true },
      ];
    default:
      return [];
  }
}

// Only ever suggest moving FORWARD one stage, and only when the next stage's
// signals actually appear. Returns [] when nothing to suggest.
export function buildLifecycleSuggestions(
  stage: LifecycleStage,
  s: LifecycleSignals,
): Array<{ to: LifecycleStage; reason: string }> {
  if (stage === 'idea' && (s.landing_published || s.interview_count >= 1)) {
    return [{ to: 'validate', reason: "You've started talking to customers — ready to Validate?" }];
  }
  if (stage === 'validate' && s.landing_published && s.interview_count >= 5) {
    return [{ to: 'build', reason: 'Landing page live and 5+ interviews logged — time to Build?' }];
  }
  if (stage === 'launch' && s.active_prospects > 0) {
    return [{ to: 'raise', reason: 'Investors are in your pipeline — ready to Raise?' }];
  }
  if (stage === 'raise' && (s.latest_mrr ?? 0) > 0) {
    return [{ to: 'grow', reason: "You're generating revenue — move to Grow?" }];
  }
  return [];
}

export async function buildLifecycleResponse(env: Env, projectId: number) {
  const row = await env.DB.prepare(
    'SELECT lifecycle_stage, lifecycle_manual_checks FROM projects WHERE id = ?',
  ).bind(projectId).first<{ lifecycle_stage: string | null; lifecycle_manual_checks: string | null }>();
  const signals = await computeLifecycleSignals(env, projectId);
  const storedStage = normalizeLifecycleStage(row?.lifecycle_stage);
  const stage = storedStage ?? inferStageFromSignals(signals);
  const manual = parseManualChecks(row?.lifecycle_manual_checks);
  return {
    project_id: projectId,
    stage,
    stored: !!storedStage,
    stages: LIFECYCLE_STAGES.map((id) => ({ id, ...LIFECYCLE_STAGE_META[id] })),
    signals,
    checklist: buildLifecycleChecklist(stage, signals, manual, projectId),
    suggestions: buildLifecycleSuggestions(stage, signals),
  };
}

progress.get('/lifecycle/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  await ensureLifecycleColumns(c.env);
  return c.json(await buildLifecycleResponse(c.env, projectId));
});

progress.put('/lifecycle/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);

  await ensureLifecycleColumns(c.env);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return c.json({ detail: 'Body required' }, 400);

  const sets: string[] = [];
  const binds: unknown[] = [];

  if (body.stage !== undefined) {
    const stage = normalizeLifecycleStage(body.stage);
    if (!stage) {
      return c.json({ detail: `stage must be one of: ${LIFECYCLE_STAGES.join(', ')}` }, 400);
    }
    sets.push('lifecycle_stage = ?');
    binds.push(stage);
  }

  if (body.manual_checks !== undefined) {
    const mc = body.manual_checks;
    if (mc === null) {
      sets.push('lifecycle_manual_checks = ?');
      binds.push(null);
    } else if (typeof mc === 'object' && !Array.isArray(mc)) {
      // Merge (PATCH-like) so toggling a check on one stage never wipes another
      // stage's saved check-offs. `null` above still clears everything.
      const existingRow = await c.env.DB.prepare(
        'SELECT lifecycle_manual_checks FROM projects WHERE id = ?',
      ).bind(projectId).first<{ lifecycle_manual_checks: string | null }>();
      const merged = {
        ...parseManualChecks(existingRow?.lifecycle_manual_checks),
        ...parseManualChecks(JSON.stringify(mc)),
      };
      const serialized = JSON.stringify(merged);
      if (serialized.length > 4000) return c.json({ detail: 'manual_checks too large' }, 400);
      sets.push('lifecycle_manual_checks = ?');
      binds.push(serialized);
    } else {
      return c.json({ detail: 'manual_checks must be an object' }, 400);
    }
  }

  if (sets.length === 0) return c.json({ detail: 'Nothing to update' }, 400);
  binds.push(projectId);
  await c.env.DB.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();

  return c.json(await buildLifecycleResponse(c.env, projectId));
});

export default progress;
