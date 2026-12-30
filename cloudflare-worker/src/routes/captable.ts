import { holdsLicence, holdsOnlyLicence } from '../services/accountLicences';
import { canAccessProject, getProjectMembershipRole } from '../services/projectAccess';
import { assertStorageRoom, noteStorageLanded } from '../services/storageRoom';
/**
 * T12 — Cap-table simulator routes (port of backend/app/api/routes/captable.py).
 *
 * Mounted at /api/captable. Authenticated. Scenarios are owned by their
 * creator; project-bound data additionally requires current project access.
 *
 *   POST   /simulate                     — stateless run (no persist)
 *   GET    /scenarios                    — list mine (including admin)
 *   POST   /scenarios                    — create + simulate + persist
 *   GET    /scenarios/{uid}              — read one
 *   PUT    /scenarios/{uid}              — update inputs + re-simulate
 *   DELETE /scenarios/{uid}              — delete
 *   GET    /scenarios/{uid}/export.csv   — 409A-friendly CSV export
 *
 * D1018 (#2855) — scenarios from the record (part 3):
 *   GET    /scenarios/by-project/{projectId}/today    — Today from the record, the model as "Cap table · model", its rows offered as proposals,
 *                                                       and the caller's scenario `capabilities` (D5074 part 6)
 *   POST   /scenarios/by-project/{projectId}/simulate — a scenario from Today: { rounds, exit_values (≤4), converting? }
 *
 * D1020 (#2857) — the recorded register, per venture:
 *   GET    /equity-plan?project_id=      — one venture's pools and grants (none: the account's)
 *   GET    /live?project_id=             — one venture's holders and securities (none: the account's)
 *   PUT    /carta/venture                — the venture a founder's Carta connection is the record for
 *   GET    /register/{projectId}/export.csv — the recorded cap table as CSV, one audit row
 *   GET    /register/{projectId}/export/preview  — D10628: what that CSV holds, before it is downloaded
 *   GET    /register/{projectId}/export/download?preview= — D10628: the CSV and its manifest, refused if the preview is out of date
 *   POST   /register/{projectId}/snapshot   — a PDF "As of" snapshot into the data room, NDA, seen by nobody
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { projectInActiveCompany } from '../services/tenancyScope';
import { resolveActiveCompany, ACTIVE_COMPANY_HEADER } from '../middleware/activeCompany';
import { ensureTier, userMeetsTier } from '../middleware/requireTier';
import { recordCan, recordCapabilities, type RecordStanding } from '../services/capTableCapabilities';
import { scenarioCapabilities } from '../services/capTableScenarioCapabilities';
import type { Env } from '../types';
import { requireAuth, isSuperAdmin } from '../auth';
import { simulate, validateInputs, toCsv, type Inputs, type SimulateResult } from '../services/captable';
import {
  canReadProject, canWriteProject, canReadScenario, canWriteScenario, liveGrantFor, advisorExportScope,
  CAPTABLE_SUPPORT_REASON_MIN, CAPTABLE_SUPPORT_REASON_MAX,
  type AccessUser, type AccessProject,
} from '../services/captableAccess';
import { ensureCapTableVariantColumn } from '../services/captableSchema';
import {
  mintShareToken, verifyShareToken, claimShareToken, sha256Hex, hashViewerField,
} from '../services/shareLink';
import {
  redactForAudience, isShareAudience, AUDIENCE_SCOPE, type ShareAudience,
} from '../services/captableShare';
import {
  safeHarbourStatus, triggerChecklist, commonToPreferredRatio, type TriggerKind,
} from '../services/valuation409a';
import { bindingKey } from '../util/schemaBootstrap';
import { refuse } from '../util/refusal';
import {
  saveScenario, logScenarioAct, loadScenarioByUid as loadByUid, type ScenarioRow,
} from '../services/capTableWrites';
import {
  RecordError, acceptProposal, createClass, dismissProposal, historyPage, historyQuery, propose, proposeImport, readHistory, readHistorySection, readRecord, recordCsv,
  recordIssuance, removeClass, setCurrency, updateClass, voidIssuance, type RecordActor,
} from '../services/capTableRecord';
import { proposeFromClose, readClose } from '../services/capTableClose';
import { DOCUMENT_OPTION, DOCUMENT_PAGE, documentRecord, readDocumentTerms } from '../services/capTableDocumentRead';
import { railFor, refuseRun } from '../util/railContext';
import { MODEL_SCENARIO_NAME, NO_PRICE_SENTENCE, inputsFrom, offerFromModel, priceOnRecord, startFromRecord } from '../services/capTableToday';
import {
  actorHash, auditStatement, csvCell, equityPlanBody, num, readEquityPlan, readRegister, snapshotPdf, withOwnership,
  type RegisterScope,
} from '../services/capTableRegister';
import { capTableExport, type CapTableExportScope } from '../services/capTableExport';
import { csvResponse } from '../services/csv';
import { PREVIEW_REFUSALS, checkPreview, downloadBody, previewBody, sealBelongsTo, type ExportAudience } from '../services/dataExport';
import { putRecord } from '../services/recordStore';
import { eraseRecordObjects } from '../services/recordErasure';

/**
 * Build queue #120 — lazy bootstrap for the share tables. Canonical
 * record is migration 170; this self-heals a database that has the
 * deploy but not the migration yet, matching the pattern used by
 * ensureCapTableVariantColumn above. Cached per isolate.
 */
const SHARE_SCHEMA_READY = new WeakMap<object, boolean>();
async function ensureCapTableShareSchema(env: Env): Promise<void> {
  if (SHARE_SCHEMA_READY.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS captable_share_tokens (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       scenario_uid TEXT NOT NULL,
       audience TEXT NOT NULL DEFAULT 'summary',
       token_hash TEXT NOT NULL UNIQUE,
       expires_at TEXT NOT NULL,
       used_at TEXT,
       view_limit INTEGER NOT NULL DEFAULT 1,
       view_count INTEGER NOT NULL DEFAULT 0,
       last_viewed_at TEXT,
       label TEXT,
       revoked_at TEXT,
       created_by INTEGER,
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_captable_share_hash ON captable_share_tokens(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_captable_share_scenario ON captable_share_tokens(scenario_uid, created_at)`,
    `CREATE TABLE IF NOT EXISTS captable_share_views (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       share_token_id INTEGER NOT NULL,
       scenario_uid TEXT NOT NULL,
       ip_hash TEXT,
       ua_fingerprint TEXT,
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_captable_share_views_token ON captable_share_views(share_token_id)`,
    `CREATE INDEX IF NOT EXISTS idx_captable_share_views_scenario ON captable_share_views(scenario_uid, created_at)`,
    // D1019 (#2856) — migration 575's venture-link columns. On a database that
    // has 575 these fail as duplicates, and the catch below lets them.
    `ALTER TABLE captable_share_tokens ADD COLUMN project_id INTEGER`,
    `ALTER TABLE captable_share_tokens ADD COLUMN level TEXT`,
    `ALTER TABLE captable_share_tokens ADD COLUMN holders_attested_at TEXT`,
    `ALTER TABLE captable_share_tokens ADD COLUMN holders_attested_by INTEGER`,
  ];
  for (const s of stmts) {
    try { await env.DB.prepare(s).run(); }
    catch (e) { console.warn('[captable] share schema bootstrap:', (e as Error).message); }
  }
  SHARE_SCHEMA_READY.set(bindingKey(env), true);
}

const captable = new Hono<{ Bindings: Env }>();

// Task #29 — guarantee cap_table_scenarios.is_variant exists before any handler
// queries it (prod migrations can lag behind the deploy). Cached after the
// first call per isolate, so this is a no-op on the warm path.
captable.use('*', async (c, next) => {
  // D1130: an old URL cannot bypass the level/support read. Public capability
  // links retain their own token gate; the simulator is stateless.
  if (!/\/share\/[^/]+$/.test(c.req.path)) {
    let user;
    try { user = await requireAuth(c); } catch (e) { if (e instanceof Response) return e; throw e; }
    if (String(user.role).toLowerCase() === 'admin') {
      const stateless = c.req.method === 'POST' && /\/simulate$/.test(c.req.path) && !c.req.path.includes('/by-project/');
      const correction = !['GET', 'HEAD'].includes(c.req.method) && /\/record\/[1-9][0-9]*\//.test(c.req.path) && !c.req.path.endsWith('/document-read');
      if (!stateless && !(correction && !isSuperAdmin(user))) {
        return refuse(c, 403, { code: 'scoped_cap_table_required', message: 'Open the cap table through its shared access view. Studio support requires a reason; HQ reads only.' });
      }
    }
  }
  await ensureCapTableVariantColumn(c.env);
  return next();
});

function safeJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

function serialize(s: ScenarioRow, withResult = true): any {
  const out: any = {
    uid: s.uid,
    name: s.name,
    owner_user_id: s.owner_user_id,
    project_id: s.project_id,
    is_variant: s.is_variant ? 1 : 0,
    inputs: safeJson<Inputs>(s.inputs_json, {} as Inputs),
    computed_at: s.computed_at || null,
    created_at: s.created_at,
    updated_at: s.updated_at,
    // D5069: what a save sends back as `expected_revision`.
    revision: s.updated_at,
  };
  if (withResult) out.result = s.result_json ? safeJson<SimulateResult>(s.result_json, null as any) : null;
  return out;
}

type AuthUser = AccessUser & { id: number; role: string };

type ProjectRow = { id: number; founder_id: number | null; company_id?: number | null } & AccessProject;
type Ctx = Context<{ Bindings: Env }>;

/** The project row as stored — no company narrowing. Only the gates below read this. */
async function loadProjectRow(env: Env, projectId: number): Promise<ProjectRow | null> {
  return env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ?')
    .bind(projectId).first<ProjectRow>();
}

/** Membership paths are independent of the member's own active company. */
function isCompanyExempt(user: AuthUser, project: ProjectRow): boolean {
  return !(holdsLicence(user, 'founder') && !!user.founder_id && user.founder_id === project.founder_id);
}
async function computeProjectPermissions(env: Env, user: AuthUser, project: ProjectRow): Promise<ProjectRow> {
  const principal = { ...user, role: user.role.toLowerCase() } as any;
  if (principal.role === 'admin') return { ...project, capRead: false, capWrite: false };
  if (holdsOnlyLicence(principal, 'investor')) return { ...project, capRead: false, capWrite: false };
  const owner = holdsLicence(principal, 'founder') && !!principal.founder_id && principal.founder_id === project.founder_id;
  // A recorded membership first, for every non-owner. Since D889 (#2438)
  // canAccessProject requires one of a partner too; this check stays explicit.
  const member = owner ? null : await getProjectMembershipRole(env, project.id, principal.id);
  if (!owner && !['owner','cofounder','advisor'].includes(member ?? '')) return { ...project, capRead: false, capWrite: false };
  return { ...project,
    capRead: await canAccessProject(env, principal, project),
    capWrite: (owner || member !== 'advisor') && await canAccessProject(env, principal, project, { write: true }),
  };
}

async function projectPermissions(c: Ctx, user: AuthUser, project: ProjectRow): Promise<ProjectRow> {
  const key = `captable_permissions:${project.id}`;
  const cached = c.get(key as never) as ProjectRow | undefined;
  if (cached) return cached;
  const answer = await computeProjectPermissions(c.env, user, project);
  c.set(key as never, answer as never);
  return answer;
}

/** The caller's active company for this request, verified once and memoised. */
async function activeCompanyFor(c: Ctx, user: any): Promise<number | null> {
  const cached = (c as any).get?.(ACTIVE_COMPANY_KEY);
  if (cached !== undefined) return cached as number | null;
  const id = await resolveActiveCompany(c.env, user, c.req.header(ACTIVE_COMPANY_HEADER));
  (c as any).set?.(ACTIVE_COMPANY_KEY, id);
  return id;
}
const ACTIVE_COMPANY_KEY = '__activeCompanyId';

/**
 * Load a project, narrowed to the caller's active company — stage 2 of
 * company scoping, the shape progress.ts/financials.ts/compliance.ts share.
 * Null for a project outside the active company, which every direct call
 * site already turns into 404 'Project not found': exactly what a
 * `companyScope` query would produce.
 */
async function loadProject(c: Ctx, projectId: number, user: AuthUser): Promise<ProjectRow | null> {
  const row = await loadProjectRow(c.env, projectId);
  if (!row) return null;
  if (isCompanyExempt(user, row)) {
    const answer = await projectPermissions(c, user, row);
    if (!answer.capRead && holdsLicence(user, 'founder')
      && !projectInActiveCompany(await activeCompanyFor(c, user), row)) return null;
    return answer;
  }
  return projectInActiveCompany(await activeCompanyFor(c, user), row) ? projectPermissions(c, user, row) : null;
}

/** Project-bound scenarios inherit current membership and owner-company gates.
 * Missing projects never turn a bound scenario into a private ownership bypass.
 */
async function projectForScenario(c: Ctx, row: ScenarioRow, user: AuthUser): Promise<ProjectRow | null> {
  if (row.project_id == null) return null;
  const proj = await loadProjectRow(c.env, row.project_id);
  if (!proj) return null;
  if (isCompanyExempt(user, proj)) {
    const answer = await projectPermissions(c, user, proj);
    if (!answer.capRead && holdsLicence(user, 'founder')
      && !projectInActiveCompany(await activeCompanyFor(c, user), proj)) throw new HttpError(404, 'Scenario not found');
    return answer;
  }
  if (!projectInActiveCompany(await activeCompanyFor(c, user), proj)) {
    throw new HttpError(404, 'Scenario not found');
  }
  return projectPermissions(c, user, proj);
}

/** Read-gate a scenario by uid: owner / admin / (project-bound → project read). */
async function ensureScenarioReadOr404(c: Ctx, uid: string, user: AuthUser): Promise<ScenarioRow> {
  const row = await loadByUid(c.env, uid);
  if (!row) throw new HttpError(404, 'Scenario not found');
  const proj = await projectForScenario(c, row, user);
  if (!canReadScenario(user, row, proj)) throw new HttpError(403, 'Not your scenario');
  return row;
}

async function auditMemberWrite(c: Ctx, user: AuthUser, project: ProjectRow | null) {
  if (!project || user.role.toLowerCase() === 'admin' ||
    (holdsLicence(user, 'founder') && !!user.founder_id && user.founder_id === project.founder_id)) return;
  const key = `captable_write:${project.id}`;
  if (c.get(key as never)) return;
  await c.env.DB.prepare('INSERT INTO activity_logs (project_id, user_id, action, details, actor) VALUES (?, ?, ?, ?, ?)')
    .bind(project.id, user.id, 'captable_member_write_authorized', JSON.stringify({ method: c.req.method, route: c.req.routePath }), `user:${user.id}`).run();
  c.set(key as never, true as never);
}

/** Write-gate a scenario by uid: owner / admin / (project-bound → project write). */
async function ensureScenarioWriteOr404(c: Ctx, uid: string, user: AuthUser): Promise<ScenarioRow> {
  const row = await loadByUid(c.env, uid);
  if (!row) throw new HttpError(404, 'Scenario not found');
  const proj = await projectForScenario(c, row, user);
  if (!canWriteScenario(user, row, proj)) throw new HttpError(403, 'Not your scenario');
  await auditMemberWrite(c, user, proj);
  return row;
}

/** Attaching a cap table to a project requires project WRITE access. */
async function ensureProjectWriteAccess(c: Ctx, projectId: number | null | undefined, user: AuthUser) {
  if (projectId == null) return;
  const proj = await loadProject(c, projectId, user);
  if (!proj) throw new HttpError(404, 'Project not found');
  if (!canWriteProject(user, proj)) throw new HttpError(403, "You don't have access to that project");
  await auditMemberWrite(c, user, proj);
}

class HttpError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(typeof body === 'string' ? body : 'http_error');
    this.status = status;
    this.body = body;
  }
}

function asJsonError(c: any, err: unknown) {
  if (err instanceof HttpError) {
    const body = typeof err.body === 'string' ? { detail: err.body } : err.body;
    return c.json(body, err.status);
  }
  throw err;
}

/**
 * D1020 — which register a read names: `?project_id=` is one venture, read
 * through the venture's own gate; no parameter is the caller's account.
 */
async function registerScope(c: Ctx, user: AuthUser): Promise<RegisterScope> {
  const raw = c.req.query('project_id');
  if (raw === undefined || raw === '') return { kind: 'account', userId: user.id };
  if (!/^[1-9][0-9]{0,9}$/.test(raw)) throw new HttpError(400, 'project_id must be a venture id');
  const projectId = Number(raw);
  await ensureProjectReadAccess(c, projectId, user);
  return { kind: 'venture', projectId };
}
const scopeBody = (scope: RegisterScope) => (scope.kind === 'venture'
  ? { kind: 'venture', project_id: scope.projectId }
  : { kind: 'account', project_id: null });

/** A venture's permissions, for the holder email rule and the write gates. */
async function ventureFor(c: Ctx, projectId: number, user: AuthUser): Promise<ProjectRow> {
  const proj = await loadProject(c, projectId, user);
  if (!proj) throw new HttpError(404, 'Project not found');
  if (!canReadProject(user as AccessUser, proj)) throw new HttpError(403, "You don't have access to that project");
  return proj;
}

/**
 * Wave 2 — GET /api/captable/equity-plan
 *
 * The Cap Table Pro canvas asks for a grant-level pool burn-down with vesting.
 * Both tables have existed since migration 057 and are populated on every Carta
 * sync — `cap_table_option_pools` (authorized / issued / available) and
 * `cap_table_vesting` (start, cliff, term, total and vested shares). Nothing
 * has ever read them: the ONLY file in the worker that names either table is
 * `integrations/providers/carta.ts`, which writes them. A founder who connected
 * Carta has this data in D1 and has never been shown it.
 *
 * D1020 (#2857): `?project_id=` reads ONE venture's pools and grants, gated
 * like the venture's cap table (`ensureProjectReadAccess`); migration 574 gave
 * both tables `project_id`. Without it, the account's rows as before, for the
 * Spin-Out Lab's card; that answer says `scope.kind = 'account'`. A row whose
 * venture is unset is never shown under a venture.
 *
 * SHARES, NOT MONEY. Every figure here is a share count (REAL in the schema,
 * as Carta reports fractional grants). No money crosses this endpoint, so the
 * integer-cents rule does not apply and no cents column is introduced.
 *
 * Vested share counts are returned AS IMPORTED and never recomputed from the
 * dates: a cliff that has not been reflected by the provider yet is the
 * provider's answer, and second-guessing it here would put two different
 * vested numbers in front of the same founder. `as_of` reports when the row was
 * last written so the UI can say how fresh the answer is.
 *
 * D6086 (#6086): a schedule StudioOS holds (a grant recorded with its vesting,
 * a founder's from Add holder) has no provider and no stored count, so its
 * vested shares are worked out from its dates on today's date
 * (`vested_basis: 'schedule'`, `vested_as_of`) in `equityPlanBody`. A row with
 * a stored count, Carta's above all, keeps it.
 */
captable.get('/equity-plan', async (c) => {
  const user = await requireAuth(c) as AuthUser;
  let scope: RegisterScope;
  try { scope = await registerScope(c, user); } catch (e) { return asJsonError(c, e); }
  // D366: a failed SELECT is a refusal, never an empty plan. "No pools or
  // grants recorded" is only said when both stores were actually read.
  let plan: Awaited<ReturnType<typeof readEquityPlan>>;
  try {
    plan = await readEquityPlan(c.env, scope);
  } catch (e) {
    return refuse(c, 500, {
      code: 'equity_plan_read_failed',
      message: 'Your option pools and vesting grants could not be read. This is not a claim that none are recorded; try again in a moment.',
      raw: e,
    });
  }
  // D1020: totals are sums of what is recorded, nothing modelled, and null
  // unless every row records the figure (`knownSum`).
  return c.json({ scope: scopeBody(scope), ...equityPlanBody(plan.pools, plan.vesting, today()), elections: plan.elections });
});

captable.post('/simulate', async (c) => {
  await requireAuth(c);
  const body = await c.req.json().catch(() => ({}));
  const inputs: Inputs = body?.inputs || {};
  const errs = validateInputs(inputs);
  if (errs.length) return c.json({ detail: { code: 'invalid_inputs', errors: errs } }, 400);
  return c.json(simulate(inputs));
});

captable.get('/scenarios', async (c) => {
  const user = await requireAuth(c);
  const rows = await c.env.DB.prepare(
    'SELECT * FROM cap_table_scenarios WHERE owner_user_id = ? ORDER BY updated_at DESC',
  ).bind(user.id).all<ScenarioRow>();
  const visible: ScenarioRow[] = [];
  const projects = new Map<number, ProjectRow | null>();
  for (const row of rows.results || []) {
    if (row.project_id == null || user.role.toLowerCase() === 'admin') { visible.push(row); continue; }
    if (!projects.has(row.project_id)) {
      try { projects.set(row.project_id, await projectForScenario(c, row, user)); }
      catch (e) { if (e instanceof HttpError && e.status === 404) projects.set(row.project_id, null); else throw e; }
    }
    if (canReadScenario(user, row, projects.get(row.project_id) ?? null)) visible.push(row);
  }
  return c.json({ items: visible.map((r) => serialize(r as any, false)) });
});

captable.post('/scenarios', async (c) => {
  // Task #6 — captable scenario writes (read paths stay free). D683: the cap
  // table is Raise work, on the Raise + Grow plan (`studio`).
  ensureTier(await requireAuth(c), 'studio');
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({}));
  const name = String(body?.name || '').trim();
  if (!name || name.length > 200) return c.json({ detail: 'name must be 1..200 chars' }, 400);
  const inputs: Inputs = body?.inputs || {};
  const errs = validateInputs(inputs);
  if (errs.length) return c.json({ detail: { code: 'invalid_inputs', errors: errs } }, 400);
  const projectId = body?.project_id ?? null;
  try { await ensureProjectWriteAccess(c, projectId, user); }
  catch (e) { return asJsonError(c, e); }
  // D691 — the save, the one-per-project upsert (Task #28), its unique-index
  // recovery (Task #32) and the entry keys live in saveScenario().
  const saved = await saveScenario(c.env, { actor: user, name, inputs, projectId });
  if (!saved.ok) return c.json({ detail: saved.reason === 'update_failed' ? 'Update failed' : 'Insert failed' }, 500);
  return c.json(serialize(saved.row));
});

// Task #28 — load a project's single cap table (project-scoped, NOT owner-
// scoped) so partners/admins can open a founder's cap table from the dropdown.
// Returns { scenario: <serialized> | null }. Registered before /scenarios/:uid.
captable.get('/scenarios/by-project/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const proj = await loadProject(c, projectId, user);
  if (!proj) return c.json({ detail: 'Project not found' }, 404);
  if (!canReadProject(user, proj)) return c.json({ detail: "You don't have access to that project" }, 403);
  const row = await c.env.DB.prepare(
    'SELECT * FROM cap_table_scenarios WHERE project_id = ? AND COALESCE(is_variant,0) = 0 ORDER BY updated_at DESC LIMIT 1',
  ).bind(projectId).first<ScenarioRow>();
  return c.json({ scenario: row ? serialize(row) : null });
});

// Task #29 — create a named DRAFT variant for a project. Always INSERTs a fresh
// row with is_variant=1 (never upserts), so it stays distinct from the project's
// canonical cap table and is excluded from the one-per-project upsert/by-project
// lookups AND the Demo Day deck. Gated by project WRITE access (Raise + Grow plan, D683).
captable.post('/scenarios/by-project/:projectId/variants', async (c) => {
  ensureTier(await requireAuth(c), 'studio');
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  try { await ensureProjectWriteAccess(c, projectId, user); }
  catch (e) { return asJsonError(c, e); }
  const body = await c.req.json().catch(() => ({}));
  const name = String(body?.name || '').trim();
  if (!name || name.length > 200) return c.json({ detail: 'name must be 1..200 chars' }, 400);
  const inputs: Inputs = body?.inputs || {};
  const errs = validateInputs(inputs);
  if (errs.length) return c.json({ detail: { code: 'invalid_inputs', errors: errs } }, 400);
  const result = simulate(inputs);
  const now = new Date().toISOString();
  const uid = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO cap_table_scenarios
       (uid, owner_user_id, project_id, name, inputs_json, result_json, computed_at, created_at, updated_at, is_variant)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  ).bind(uid, user.id, projectId, name, JSON.stringify(inputs), JSON.stringify(result), now, now, now).run();
  const row = await loadByUid(c.env, uid);
  if (!row) return c.json({ detail: 'Insert failed' }, 500);
  await logScenarioAct(c.env, user as any, 'captable_variant_created', row);
  return c.json(serialize(row));
});

// Task #29 — read-only compare: the project's canonical cap table plus all its
// draft variants, each with its computed result, so the UI can lay ownership /
// dilution out side-by-side. Gated by project READ access (no tier gate; reads
// stay free).
captable.get('/scenarios/by-project/:projectId/compare', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const proj = await loadProject(c, projectId, user);
  if (!proj) return c.json({ detail: 'Project not found' }, 404);
  if (!canReadProject(user, proj)) return c.json({ detail: "You don't have access to that project" }, 403);
  const res = await c.env.DB.prepare(
    'SELECT * FROM cap_table_scenarios WHERE project_id = ? ORDER BY COALESCE(is_variant,0) ASC, updated_at DESC',
  ).bind(projectId).all<ScenarioRow>();
  const all = res.results || [];
  const canonical = all.find((r) => !r.is_variant) || null;
  const variants = all.filter((r) => !!r.is_variant);
  return c.json({
    canonical: canonical ? serialize(canonical) : null,
    variants: variants.map((r) => serialize(r)),
  });
});

// D1018 (#2855) — what every scenario states it assumes (CT9).
const SCENARIO_ASSUMPTIONS = [
  '1× non-participating preferred, no participation, no seniority stack.',
  'The unallocated pool takes no proceeds; granted options are counted as if exercised.',
  'A SAFE that has not converted takes cash back or converts at its cap, whichever pays more.',
];

async function readableProject(c: Ctx, user: AuthUser) {
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(projectId) || projectId < 1) throw new HttpError(400, 'Invalid project_id');
  const proj = await loadProject(c, projectId, user);
  if (!proj) throw new HttpError(404, 'Project not found');
  if (!canReadProject(user, proj)) throw new HttpError(403, "You don't have access to that project");
  return { projectId, proj };
}

async function readableVenture(c: Ctx, user: AuthUser): Promise<number> {
  return (await readableProject(c, user)).projectId;
}

/**
 * D1018 — Today from the record, and the saved model beside it. A venture
 * with nothing recorded answers `today.available: false` with the record's
 * reason; its model is "Cap table · model" and its rows are offered as
 * part 2's proposals, never written here. D1283: `today.price` is the
 * record's price per share (`priceOnRecord`), or null with `price_sentence`.
 */
captable.get('/scenarios/by-project/:projectId/today', async (c) => {
  const user = await requireAuth(c);
  let projectId: number;
  let proj: NonNullable<Awaited<ReturnType<typeof loadProject>>>;
  try { ({ projectId, proj } = await readableProject(c, user)); } catch (e) { return asJsonError(c, e); }
  // D5074 part 6: who may change scenarios, from the gate every scenario write asks (`canWriteProject`) and the plan.
  const capabilities = scenarioCapabilities({ writes: canWriteProject(user, proj), plan: userMeetsTier(user, 'studio') });
  const record = await readRecord(c.env, projectId);
  const start = startFromRecord(record);
  const model = await c.env.DB.prepare(
    'SELECT * FROM cap_table_scenarios WHERE project_id = ? AND COALESCE(is_variant,0) = 0 ORDER BY updated_at DESC LIMIT 1',
  ).bind(projectId).first<ScenarioRow>();
  const modelInputs = model ? safeJson<Inputs | null>(model.inputs_json, null) : null;
  let today: Record<string, unknown>;
  // D1283 (#3341): today's price per share from the record, or why there is none.
  const price = priceOnRecord(record);
  const priced = { price, price_sentence: price ? null : NO_PRICE_SENTENCE };
  if (start.available) {
    const inputs = inputsFrom(start);
    today = { available: true, reason: null, source: 'record', inputs, result: simulate(inputs), not_modelled: start.not_modelled, ...priced };
  } else today = { available: false, reason: start.reason, sentence: start.sentence, ...priced };
  return c.json({
    project_id: projectId,
    currency: record.currency,
    today,
    model: model ? { ...serialize(model), name: MODEL_SCENARIO_NAME, stored_name: model.name, source: 'model' } : null,
    offer: offerFromModel(modelInputs, record),
    assumptions: SCENARIO_ASSUMPTIONS,
    capabilities,
  });
});

/**
 * D1018 — a scenario from Today: the record's holders and instruments with
 * the caller's rounds (each with its `top_up_payer`), up to four exit values
 * and the instruments that convert (all by default). Computes, saves nothing.
 */
captable.post('/scenarios/by-project/:projectId/simulate', async (c) => {
  const user = await requireAuth(c);
  let projectId: number;
  try { projectId = await readableVenture(c, user); } catch (e) { return asJsonError(c, e); }
  const body = await c.req.json().catch(() => ({})) as Record<string, any>;
  if (body.converting != null && !(Array.isArray(body.converting) && body.converting.every((n: unknown) => typeof n === 'string'))) {
    return refuse(c, 400, { code: 'bad_converting', message: 'converting must be a list of instrument names.', extra: { code: 'bad_converting' } });
  }
  const start = startFromRecord(await readRecord(c.env, projectId));
  if (!start.available) return refuse(c, 409, { code: start.reason, message: start.sentence, extra: { code: start.reason } });
  const unknown = (body.converting ?? []).filter((n: string) => !start.safes.some((s) => s.name === n));
  if (unknown.length) return refuse(c, 400, { code: 'unknown_instrument', message: 'One of the instruments named to convert is not on the record.', extra: { code: 'unknown_instrument', names: unknown } });
  const inputs = inputsFrom(start, {
    rounds: Array.isArray(body.rounds) ? body.rounds : [],
    exit_values: Array.isArray(body.exit_values) ? body.exit_values : undefined,
    converting: body.converting ?? null,
  });
  const errs = validateInputs(inputs);
  if (errs.length) return c.json({ detail: { code: 'invalid_inputs', errors: errs } }, 400);
  return c.json({ source: 'record', currency: start.currency, inputs, result: simulate(inputs), not_modelled: start.not_modelled, assumptions: SCENARIO_ASSUMPTIONS });
});

captable.get('/scenarios/:uid', async (c) => {
  const user = await requireAuth(c);
  try {
    const row = await ensureScenarioReadOr404(c, c.req.param('uid'), user);
    return c.json({ ...serialize(row), used_by_plans: await plansUsing(c.env, row) });
  } catch (e) { return asJsonError(c, e); }
});

/**
 * D6085 (#6085): the Use of funds scenarios of the same venture that name this
 * cap-table scenario ("Paid for by"). Null when that read fails: the scenario
 * page still reads, and says nothing it does not know.
 */
async function plansUsing(env: Env, row: ScenarioRow): Promise<Array<{ id: number; name: string; is_base: boolean }> | null> {
  if (row.project_id == null) return [];
  try {
    const res = await env.DB.prepare('SELECT id,name,is_base FROM uof_scenarios WHERE project_id=? AND cap_table_scenario_uid=? ORDER BY is_base DESC,id LIMIT 20')
      .bind(row.project_id, row.uid).all<{ id: number; name: string; is_base: number }>();
    return (res.results ?? []).map((p) => ({ id: p.id, name: p.name, is_base: !!p.is_base }));
  } catch { return null; }
}

/** D5069: a save made from a read that is no longer the row's. Nothing was written. */
function changedSinceOpen(c: Ctx, current: string | null): Response {
  return c.json({
    error: 'changed_since_open',
    code: 'changed_since_open',
    message: 'This cap table scenario was changed somewhere else after you opened it. Nothing of yours was saved. Review the latest, then make your change again.',
    current_revision: current,
  }, 409);
}

captable.put('/scenarios/:uid', async (c) => {
  ensureTier(await requireAuth(c), 'studio');
  const user = await requireAuth(c);
  let row: ScenarioRow;
  try { row = await ensureScenarioWriteOr404(c, c.req.param('uid'), user); }
  catch (e) { return asJsonError(c, e); }
  const body = await c.req.json().catch(() => ({}));
  // D5069: a save says which revision it was made from. Without one it cannot be
  // told from a save over newer work, so it is refused rather than last-write-wins.
  const expected = body?.expected_revision;
  if (typeof expected !== 'string' || !expected || expected.length > 64) {
    return refuse(c, 400, { code: 'expected_revision_required', message: 'Say which revision you are editing (expected_revision), as read with the scenario.' });
  }
  if (row.updated_at !== expected) return changedSinceOpen(c, row.updated_at);
  const name = String(body?.name || '').trim();
  if (!name || name.length > 200) return c.json({ detail: 'name must be 1..200 chars' }, 400);
  const inputs: Inputs = body?.inputs || {};
  const errs = validateInputs(inputs);
  if (errs.length) return c.json({ detail: { code: 'invalid_inputs', errors: errs } }, 400);
  if (body?.project_id !== undefined && body?.project_id !== null) {
    try { await ensureProjectWriteAccess(c, body.project_id, user); }
    catch (e) { return asJsonError(c, e); }
    // Task #28 — one cap table per project: refuse to bind this scenario to a
    // project that a DIFFERENT scenario already owns (prevents PUT duplicates).
    // Task #29 — only CANONICAL scenarios are unique per project; draft variants
    // (is_variant=1) coexist freely, so a variant edit never clashes and only an
    // existing canonical row counts as the clash.
    if (!row.is_variant) {
      const clash = await c.env.DB.prepare(
        'SELECT uid FROM cap_table_scenarios WHERE project_id = ? AND uid != ? AND COALESCE(is_variant,0) = 0 LIMIT 1',
      ).bind(body.project_id, row.uid).first<{ uid: string }>();
      if (clash) {
        return c.json({ detail: { code: 'project_has_cap_table', message: 'This project already has a cap table. Edit that one instead.' } }, 409);
      }
    }
  }
  const projectId = body?.project_id !== undefined ? body.project_id : row.project_id;
  // D691 — the save, the entry keys and D632's activity row live in saveScenario().
  const saved = await saveScenario(c.env, { actor: user, name, inputs, projectId, row, expectedRevision: expected });
  if (!saved.ok && saved.reason === 'changed_since_open') return changedSinceOpen(c, saved.currentRevision);
  if (!saved.ok) {
    return c.json({ detail: { code: 'project_has_cap_table', message: 'This project already has a cap table. Edit that one instead.' } }, 409);
  }
  return c.json(serialize(saved.row));
});

captable.delete('/scenarios/:uid', async (c) => {
  ensureTier(await requireAuth(c), 'studio');
  const user = await requireAuth(c);
  let gone: ScenarioRow;
  try { gone = await ensureScenarioWriteOr404(c, c.req.param('uid'), user); }
  catch (e) { return asJsonError(c, e); }
  await c.env.DB.prepare('DELETE FROM cap_table_scenarios WHERE uid = ?').bind(c.req.param('uid')).run();
  await logScenarioAct(c.env, user as any, 'captable_scenario_deleted', gone);
  return c.json({ ok: true });
});

captable.get('/scenarios/:uid/export.csv', async (c) => {
  const user = await requireAuth(c);
  let row: ScenarioRow;
  try { row = await ensureScenarioReadOr404(c, c.req.param('uid'), user); }
  catch (e) { return asJsonError(c, e); }
  const result: SimulateResult = row.result_json
    ? safeJson(row.result_json, simulate(safeJson<Inputs>(row.inputs_json, {} as Inputs)) as SimulateResult)
    : simulate(safeJson<Inputs>(row.inputs_json, {} as Inputs)) as SimulateResult;
  const csv = toCsv(result);
  const safeName = (row.name || 'scenario').replace(/[^A-Za-z0-9._-]/g, '_');
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="captable-${safeName}.csv"`,
    },
  });
});

// ==============================================================// Build queue #120 — audience-scoped share links.
//
// ROUTE ORDER MATTERS: `/share/:token` and the scenario-scoped share
// endpoints are registered here, ABOVE the `/:projectId` catch-all
// further down this file. Hono matches in registration order, so moving
// these below it would route `/api/captable/share/abc` into the
// project handler and 404 (or worse, treat "share" as a project id).
// ==============================================================
const SHARE_TTL_HOURS_DEFAULT = 168;   // 7 days
const SHARE_TTL_HOURS_MAX = 24 * 90;   // 90 days
const SHARE_VIEW_LIMIT_MAX = 500;

/** POST /api/captable/scenarios/:uid/share — mint an audience-scoped link. */
captable.post('/scenarios/:uid/share', async (c) => {
  try {
  const user = await requireAuth(c);
  await ensureCapTableShareSchema(c.env);
  const uid = c.req.param('uid');
  // Sharing is a WRITE-level act: it hands the cap table to an outsider,
  // so scenario READ access is deliberately not enough. Reuses the
  // existing gate so project-bound scenarios follow project write rules.
  await ensureScenarioWriteOr404(c, uid, user);

  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const audience: ShareAudience = isShareAudience(body.audience) ? body.audience : 'summary';
  const ttlHours = Math.min(
    SHARE_TTL_HOURS_MAX,
    Math.max(1, Number(body.expires_in_hours) || SHARE_TTL_HOURS_DEFAULT),
  );
  const viewLimit = Math.min(
    SHARE_VIEW_LIMIT_MAX,
    Math.max(1, Number(body.view_limit) || 25),
  );
  const label = body.label ? String(body.label).slice(0, 120) : null;

  const minted = await mintShareToken(c.env, `captable:${uid}:${audience}`, ttlHours * 3600, user.email);
  await c.env.DB.prepare(
    `INSERT INTO captable_share_tokens (scenario_uid, audience, token_hash, expires_at, view_limit, label, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    uid, audience, await sha256Hex(minted.token), minted.expires_at, viewLimit, label, user.id,
  ).run();

  return c.json({
    token: minted.token,
    audience,
    expires_at: minted.expires_at,
    expires_in_seconds: minted.expires_in_seconds,
    view_limit: viewLimit,
    share_path: `/share/captable/${minted.token}`,
    scope: AUDIENCE_SCOPE[audience],
  }, 201);
  } catch (e) { return asJsonError(c, e); }
});

/** GET /api/captable/scenarios/:uid/shares — live links for this scenario. */
captable.get('/scenarios/:uid/shares', async (c) => {
  try {
  const user = await requireAuth(c);
  await ensureCapTableShareSchema(c.env);
  const uid = c.req.param('uid');
  await ensureScenarioWriteOr404(c, uid, user);
  const rows = await c.env.DB.prepare(
    `SELECT id, audience, expires_at, used_at, view_limit, view_count, last_viewed_at,
            label, revoked_at, created_at
       FROM captable_share_tokens
      WHERE scenario_uid = ? ORDER BY created_at DESC LIMIT 100`,
  ).bind(uid).all<Record<string, unknown>>();
  // The token itself is unrecoverable by design — only its hash was
  // stored — so the list shows status, never a re-copyable link.
  return c.json({ items: rows.results || [] });
  } catch (e) { return asJsonError(c, e); }
});

/** DELETE /api/captable/shares/:id — revoke a link before it expires. */
captable.delete('/shares/:id', async (c) => {
  try {
  const user = await requireAuth(c);
  await ensureCapTableShareSchema(c.env);
  const id = Number(c.req.param('id'));
  const tok = await c.env.DB.prepare(
    'SELECT id, scenario_uid FROM captable_share_tokens WHERE id = ?',
  ).bind(id).first<{ id: number; scenario_uid: string }>();
  if (!tok) return c.json({ detail: 'Not found' }, 404);
  await ensureScenarioWriteOr404(c, tok.scenario_uid, user);
  // Revoke by expiring rather than deleting, so the view history stays
  // attributable to a link the owner can still see they created.
  await c.env.DB.prepare(
    `UPDATE captable_share_tokens
        SET revoked_at = datetime('now'), expires_at = datetime('now')
      WHERE id = ?`,
  ).bind(id).run();
  return c.json({ ok: true, id });
  } catch (e) { return asJsonError(c, e); }
});

/**
 * GET /api/captable/share/:token — PUBLIC. No auth.
 *
 * Redaction runs server-side before serialisation (services/
 * captableShare.ts), so data the audience may not see never reaches the
 * browser at all rather than being hidden by the client.
 */
captable.get('/share/:token', async (c) => {
  await ensureCapTableShareSchema(c.env);
  const token = c.req.param('token');
  const verified = await verifyShareToken(c.env, token);
  if ('error' in verified) {
    // 410 for a link that WAS valid and has aged out, 403 for one that
    // never was — a viewer can act on the difference.
    return verified.error === 'expired'
      ? c.json({ detail: 'This link has expired. Ask for a fresh one.' }, 410)
      : c.json({ detail: 'This link is not valid.' }, 403);
  }
  const m = /^captable:([A-Za-z0-9_-]+):(summary|investor|full)$/.exec(String(verified.k));
  if (!m) return c.json({ detail: 'This link is not valid.' }, 403);
  const [, uid, audienceRaw] = m;
  const audience = audienceRaw as ShareAudience;

  const claim = await claimShareToken(c.env, 'captable_share_tokens', await sha256Hex(token));
  if (!claim.ok) {
    return claim.reason === 'exhausted_or_expired'
      ? c.json({ detail: 'This link has been used its maximum number of times, or has expired.' }, 410)
      : c.json({ detail: 'This link is not valid.' }, 403);
  }

  const row = await c.env.DB.prepare(
    'SELECT uid, name, result_json FROM cap_table_scenarios WHERE uid = ?',
  ).bind(uid).first<{ uid: string; name: string; result_json: string | null }>();
  if (!row) return c.json({ detail: 'This cap table is no longer available.' }, 404);

  let result: SimulateResult | null = null;
  try { result = row.result_json ? JSON.parse(row.result_json) as SimulateResult : null; }
  catch { result = null; }

  // Best-effort impression log; never block or fail the read on it.
  try {
    const tok = await c.env.DB.prepare(
      'SELECT id FROM captable_share_tokens WHERE token_hash = ? LIMIT 1',
    ).bind(await sha256Hex(token)).first<{ id: number }>();
    if (tok) {
      await c.env.DB.prepare(
        `INSERT INTO captable_share_views (share_token_id, scenario_uid, ip_hash, ua_fingerprint)
         VALUES (?, ?, ?, ?)`,
      ).bind(
        tok.id, uid,
        await hashViewerField(c.env, c.req.header('cf-connecting-ip') || null),
        await hashViewerField(c.env, c.req.header('user-agent') || null),
      ).run();
    }
  } catch (e) {
    console.warn('[captable] share view log failed:', (e as Error).message);
  }

  return c.json(redactForAudience(result, audience, row.name || 'Cap table'));
});

/**
 * Task #5 — Live cap table (Carta-synced or manually-promoted rows).
 *
 * Returns the user's `cap_table_holders` + `cap_table_securities` plus the
 * Carta integration's last sync timestamp + connection state so the
 * CapTablePage can render a banner ("Synced from Carta — last sync N min ago")
 * and a read-only badge on Carta-sourced rows.
 *
 * Read-only — admin sees own rows only here (their privileged read of other
 * tenants is intentionally NOT exposed at this surface).
 */
// ---------------------------------------------------------------------------
// 409A safe harbour
//
// services/valuation409a.ts decides whether a company's option grants sit
// behind a §409A presumption of reasonableness. It is pure — no clock, no
// storage — so these routes supply both: the appraisals and material
// events from D1 (migration 172), and today's date.
//
// The valuation table is HISTORY, never overwritten. An auditor asks what
// the FMV was on a grant date, not what it is today, and the current
// status is just the latest row by valuation_date.
//
// Access rides on the project, exactly like a cap table scenario:
// founders on their own project, plus admins and partners. Reading a
// company's FMV is reading its cap table by another route, so the two
// gates have to agree.
//
// These are registered above `/:projectId`. Their paths carry two
// segments so Hono would not confuse them today, but the catch-all below
// makes that a matter of luck rather than design.
// ---------------------------------------------------------------------------

const VALUATION409A_SCHEMA_READY = new WeakMap<object, boolean>();
async function ensure409aSchema(env: Env): Promise<void> {
  if (VALUATION409A_SCHEMA_READY.get(bindingKey(env))) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS valuations_409a (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
       valuation_date TEXT NOT NULL,
       fmv_per_share REAL NOT NULL,
       provider TEXT,
       method TEXT,
       preferred_price_per_share REAL,
       report_url TEXT,
       notes TEXT,
       created_by INTEGER REFERENCES users(id),
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS valuation_409a_events (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
       kind TEXT NOT NULL,
       occurred_on TEXT NOT NULL,
       note TEXT,
       created_by INTEGER REFERENCES users(id),
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
  ).run();
  VALUATION409A_SCHEMA_READY.set(bindingKey(env), true);
}

const TRIGGER_KINDS = new Set<TriggerKind>([
  'priced_round', 'material_change', 'secondary_transaction',
  'acquisition_discussion', 'financial_restatement',
]);
const VALUATION_METHODS = new Set([
  'income', 'market', 'asset', 'obm', 'backsolve', 'other',
]);

/** Read-gate a project the same way a project-bound scenario is read-gated. */
async function ensureProjectReadAccess(c: Ctx, projectId: number, user: AuthUser) {
  const proj = await loadProject(c, projectId, user);
  if (!proj) throw new HttpError(404, 'Project not found');
  if (!canReadProject(user as AccessUser, proj)) {
    throw new HttpError(403, "You don't have access to that project");
  }
}

function isoDateOrThrow(value: unknown, field: string): string {
  const s = String(value ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
    throw new HttpError(400, `${field} must be an ISO date (YYYY-MM-DD)`);
  }
  return s;
}

// GET /api/captable/409a/:projectId — status, history and trigger checklist.
captable.get('/409a/:projectId', async (c) => {
  try {
    const user = await requireAuth(c);
    const projectId = parseInt(c.req.param('projectId'), 10);
    if (!Number.isFinite(projectId)) throw new HttpError(400, 'Invalid project id');
    await ensureProjectReadAccess(c, projectId, user as AuthUser);
    await ensure409aSchema(c.env);

    const [valuations, events] = await Promise.all([
      c.env.DB.prepare(
        `SELECT * FROM valuations_409a WHERE project_id = ?
          ORDER BY valuation_date DESC, id DESC LIMIT 50`,
      ).bind(projectId).all(),
      c.env.DB.prepare(
        `SELECT * FROM valuation_409a_events WHERE project_id = ?
          ORDER BY occurred_on DESC, id DESC LIMIT 100`,
      ).bind(projectId).all(),
    ]);

    const history = (valuations.results || []) as any[];
    const eventRows = ((events.results || []) as any[]).map((e) => ({
      kind: e.kind as TriggerKind,
      occurred_on: String(e.occurred_on).slice(0, 10),
      note: e.note ?? null,
    }));
    // Latest by valuation_date — the appraisal currently in force.
    const current = history[0]
      ? {
          valuation_date: String(history[0].valuation_date).slice(0, 10),
          fmv_per_share: Number(history[0].fmv_per_share),
          provider: history[0].provider ?? null,
          method: history[0].method ?? null,
        }
      : null;

    const today = new Date().toISOString().slice(0, 10);
    return c.json({
      ok: true,
      project_id: projectId,
      as_of: today,
      current,
      status: safeHarbourStatus(current, eventRows, today),
      triggers: triggerChecklist(current, eventRows, today),
      // Null rather than a fabricated ratio when either side is missing.
      common_to_preferred: commonToPreferredRatio(
        history[0]?.fmv_per_share ?? null,
        history[0]?.preferred_price_per_share ?? null,
      ),
      history,
      events: events.results || [],
    });
  } catch (e) { return asJsonError(c, e); }
});

// POST /api/captable/409a/:projectId — record an appraisal.
captable.post('/409a/:projectId', async (c) => {
  try {
    const user = await requireAuth(c);
    const projectId = parseInt(c.req.param('projectId'), 10);
    if (!Number.isFinite(projectId)) throw new HttpError(400, 'Invalid project id');
    await ensureProjectWriteAccess(c, projectId, user as AuthUser);
    await ensure409aSchema(c.env);

    const body: any = await c.req.json().catch(() => ({}));
    const valuationDate = isoDateOrThrow(body?.valuation_date, 'valuation_date');
    const fmv = Number(body?.fmv_per_share);
    // Zero is rejected along with negatives and junk: a zero FMV would
    // report every grant as free and is never a real appraisal result.
    if (!Number.isFinite(fmv) || fmv <= 0) {
      throw new HttpError(400, 'fmv_per_share must be a positive number');
    }
    const method = body?.method ? String(body.method) : null;
    if (method && !VALUATION_METHODS.has(method)) {
      throw new HttpError(400, `method must be one of ${[...VALUATION_METHODS].join(', ')}`);
    }
    const preferred = body?.preferred_price_per_share == null
      ? null : Number(body.preferred_price_per_share);
    if (preferred !== null && (!Number.isFinite(preferred) || preferred <= 0)) {
      throw new HttpError(400, 'preferred_price_per_share must be a positive number when supplied');
    }

    const res = await c.env.DB.prepare(
      `INSERT INTO valuations_409a
         (project_id, valuation_date, fmv_per_share, provider, method,
          preferred_price_per_share, report_url, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
    ).bind(
      projectId, valuationDate, fmv,
      body?.provider ? String(body.provider).slice(0, 200) : null,
      method, preferred,
      body?.report_url ? String(body.report_url).slice(0, 1000) : null,
      body?.notes ? String(body.notes).slice(0, 2000) : null,
      user.id,
    ).first<{ id: number }>();

    return c.json({ ok: true, id: res?.id ?? null }, 201);
  } catch (e) { return asJsonError(c, e); }
});

// POST /api/captable/409a/:projectId/events — record a material event.
captable.post('/409a/:projectId/events', async (c) => {
  try {
    const user = await requireAuth(c);
    const projectId = parseInt(c.req.param('projectId'), 10);
    if (!Number.isFinite(projectId)) throw new HttpError(400, 'Invalid project id');
    await ensureProjectWriteAccess(c, projectId, user as AuthUser);
    await ensure409aSchema(c.env);

    const body: any = await c.req.json().catch(() => ({}));
    const kind = String(body?.kind || '') as TriggerKind;
    if (!TRIGGER_KINDS.has(kind)) {
      throw new HttpError(400, `kind must be one of ${[...TRIGGER_KINDS].join(', ')}`);
    }
    const occurredOn = isoDateOrThrow(body?.occurred_on, 'occurred_on');

    const res = await c.env.DB.prepare(
      `INSERT INTO valuation_409a_events (project_id, kind, occurred_on, note, created_by)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
    ).bind(
      projectId, kind, occurredOn,
      body?.note ? String(body.note).slice(0, 2000) : null,
      user.id,
    ).first<{ id: number }>();

    return c.json({ ok: true, id: res?.id ?? null }, 201);
  } catch (e) { return asJsonError(c, e); }
});

// DELETE /api/captable/409a/:projectId/events/:id — undo a mis-entered event.
//
// Events only, never valuations. A wrong event date silently changes
// whether grants are covered, so it has to be correctable; an appraisal
// is a document that existed, and deleting one destroys the answer to
// "what was the FMV when you granted these options".
captable.delete('/409a/:projectId/events/:id', async (c) => {
  try {
    const user = await requireAuth(c);
    const projectId = parseInt(c.req.param('projectId'), 10);
    const eventId = parseInt(c.req.param('id'), 10);
    if (!Number.isFinite(projectId) || !Number.isFinite(eventId)) {
      throw new HttpError(400, 'Invalid id');
    }
    await ensureProjectWriteAccess(c, projectId, user as AuthUser);
    await ensure409aSchema(c.env);
    // project_id in the WHERE clause, not just the event id — otherwise
    // anyone with write access to any project could delete any event.
    const res = await c.env.DB.prepare(
      `DELETE FROM valuation_409a_events WHERE id = ? AND project_id = ?`,
    ).bind(eventId, projectId).run();
    if (!Number(res?.meta?.changes || 0)) throw new HttpError(404, 'Event not found');
    return c.json({ ok: true });
  } catch (e) { return asJsonError(c, e); }
});

captable.get('/live', async (c) => {
  const user = await requireAuth(c) as AuthUser;
  let scope: RegisterScope;
  let showEmail = true;
  try {
    scope = await registerScope(c, user);
    if (scope.kind === 'venture') showEmail = canWriteProject(user, await ventureFor(c, scope.projectId, user));
  } catch (e) { return asJsonError(c, e); }
  let integration: { uid: string; status: string; last_synced_at: string | null; external_account_name: string | null; last_error: string | null; config_json: string | null } | null;
  let register: Awaited<ReturnType<typeof readRegister>>;
  let cartaRecorded = false;
  try {
    integration = await c.env.DB.prepare(
      "SELECT uid, status, last_synced_at, external_account_name, last_error, config_json FROM integrations WHERE provider_key = 'carta' AND user_id = ? ORDER BY id DESC LIMIT 1",
    ).bind(user.id).first();
    register = await readRegister(c.env, scope);
    if (scope.kind === 'venture') cartaRecorded = !!await c.env.DB.prepare("SELECT 1 AS present FROM cap_table_issuances WHERE project_id = ? AND status = 'recorded' AND source = 'connector_carta' LIMIT 1").bind(scope.projectId).first<{ present: number }>();
  } catch (e) {
    return refuse(c, 500, {
      code: 'cap_register_read_failed',
      message: 'The recorded cap table could not be read. This is not a claim that nothing is recorded; try again in a moment.',
      raw: e,
    });
  }
  // D1020: a holder with no recorded shares is null, never 0%, and while any
  // holder's shares are missing no one's share of the total is known.
  const owned = withOwnership(register.holders, register.fully_diluted);
  const venture = integration ? cartaVenture(integration.config_json) : null;
  return c.json({
    scope: scopeBody(scope),
    connected: !!integration && integration.status === 'active',
    integration_uid: integration?.uid || null,
    provider: 'carta',
    // D1130: a connection is metadata; only accepted recorded Carta issuances are the record.
    carta_project_id: venture,
    carta_is_record: !!integration && integration.status === 'active' && scope.kind === 'venture' && venture === scope.projectId && cartaRecorded,
    source: scope.kind === 'venture' ? 'record' : 'connector_register',
    issuer_name: integration?.external_account_name || null,
    last_synced_at: integration?.last_synced_at || null,
    last_error: integration?.last_error || null,
    total_shares: owned.total_shares,
    fully_diluted: register.fully_diluted ?? null,
    fully_diluted_reason: register.fully_diluted_reason ?? null,
    ownership_basis: scope.kind === 'venture' ? 'fully_diluted' : 'outstanding',
    holders: owned.holders.map((h) => (showEmail ? h : { ...h, email: undefined })),
    securities: register.securities.map((s) => ({ ...s, shares_authorized: num(s.shares_authorized), shares_issued: num(s.shares_issued) })),
  });
});

/**
 * D1017 (#2854) — the record: what was issued, kept apart from the model
 * (migration 573, `services/capTableRecord.ts`).
 *
 *   GET   /record/:projectId                              by holder, by class, outstanding, fully diluted, instruments, proposals
 *   GET   /record/:projectId/history?page=&page_size=     issuances and the cap table's activity rows, newest first, exact total
 *         …&section=record|changes&q=&kind=&source=&has_document=&from=&to=   D1025: History's two blocks, each paged and filtered
 *   POST  /record/:projectId/proposals                    propose (owner, co-founder, admin)
 *   POST  /record/:projectId/proposals/:uid/accept        record a proposal (owner, admin)
 *   POST  /record/:projectId/proposals/:uid/dismiss       dismiss one (owner, admin)
 *   POST  /record/:projectId/issuances                    record directly (owner, admin)
 *   POST  /record/:projectId/issuances/:uid/void          void, with a reason (owner, admin)
 *   POST  /record/:projectId/classes                      a share class (owner, admin)
 *   PATCH /record/:projectId/classes/:uid                 any field but its kind, naming the updated_at it read (D9795)
 *   DELETE /record/:projectId/classes/:uid                a class nothing refers to (owner, admin; D9795)
 *   PUT   /record/:projectId/currency                     the venture's ISO code (owner, admin)
 *
 * Reads take the venture's read gate. Every write takes the Raise + Grow plan
 * and the venture's write gate (#2651), and an admin's carries a reason.
 * A co-founder proposes; only the owner records (owner question 2 read as A).
 */
async function recordProject(c: Ctx, user: AuthUser) {
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new HttpError(400, { code: 'invalid_project', detail: 'Invalid project_id' });
  const proj = await loadProject(c, projectId, user);
  if (!proj) throw new HttpError(404, 'Project not found');
  return { projectId, proj };
}

async function recordReader(c: Ctx) {
  const user = await requireAuth(c);
  const { projectId, proj } = await recordProject(c, user);
  if (!canReadProject(user, proj)) {
    // D8526: a stranger to the venture gets the answer a missing venture gets, so the refusal never tells them it exists.
    if (await strangerTo(c, user, proj, projectId)) throw new HttpError(404, 'Project not found');
    throw new HttpError(403, "You don't have access to that project");
  }
  return projectId;
}

/**
 * D8526: no relation to the venture at all: not an admin, not its owner, no project seat of any role. A member who
 * lacks a capability already knows the venture exists and keeps the capability map's 403 (D5074); a stranger is
 * answered as if the venture did not exist.
 */
async function strangerTo(c: Ctx, user: any, proj: NonNullable<Awaited<ReturnType<typeof loadProject>>>, projectId: number): Promise<boolean> {
  if (String(user.role).toLowerCase() === 'admin') return false;
  if (holdsLicence(user, 'founder') && !!user.founder_id && user.founder_id === proj.founder_id) return false;
  return (await getProjectMembershipRole(c.env, projectId, user.id)) == null;
}

/** D5074: who the caller is on this venture, for the capability map. Read once, by the read and by every write. */
async function recordStanding(c: Ctx, user: Awaited<ReturnType<typeof requireAuth>>, proj: Awaited<ReturnType<typeof loadProject>>, projectId: number): Promise<RecordStanding> {
  const admin = user.role.toLowerCase() === 'admin';
  const founderOwns = holdsLicence(user, 'founder') && !!user.founder_id && user.founder_id === proj!.founder_id;
  const readable = canReadProject(user, proj!);
  const member = founderOwns || admin ? null : await getProjectMembershipRole(c.env, projectId, user.id);
  return {
    readable,
    exportWithheld: readable && member === 'advisor' && (await advisorExportScope(c.env, projectId, user.id)) === null,
    writable: canWriteProject(user, proj!),
    admin,
    superAdmin: isSuperAdmin(user),
    owner: founderOwns || member === 'owner',
    plan: userMeetsTier(user, 'studio'),
  };
}

/**
 * The writer, and which of the three it is. `records`: only the owner or an admin may. D5074: every refusal here is
 * the capability map's (`services/capTableCapabilities.ts`), the same map the read returns.
 */
async function recordWriter(c: Ctx, records: boolean): Promise<{ projectId: number; actor: RecordActor }> {
  const user = await requireAuth(c);
  const { projectId, proj } = await recordProject(c, user);
  const standing = await recordStanding(c, user, proj, projectId);
  const caps = recordCapabilities(standing);
  // D8526: as `recordReader`, before the plan check, whose 402 would otherwise tell a stranger the venture exists.
  if (!standing.readable && await strangerTo(c, user, proj!, projectId)) throw new HttpError(404, 'Project not found');
  if (!caps.plan) ensureTier(user, 'studio');
  if (!recordCan(caps, 'propose')) throw new HttpError(403, "You don't have access to that project");
  if (recordCan(caps, 'admin_reason_required')) {
    const b = await recordBody(c);
    const reason = typeof (b.reason ?? b.correction_reason) === 'string' ? String(b.reason ?? b.correction_reason).trim() : '';
    if (reason.length < CAPTABLE_SUPPORT_REASON_MIN || reason.length > CAPTABLE_SUPPORT_REASON_MAX) throw new RecordError(400, 'reason_required', 'A studio correction needs a support reason the founder can read.', { missing: ['reason'] });
  }
  const actorRole: RecordActor['role'] = standing.admin ? 'admin' : standing.owner ? 'owner' : 'cofounder';
  if (records && !recordCan(caps, 'record')) {
    throw new HttpError(403, { error: 'owner_records', code: 'owner_records', message: 'A co-founder proposes; only the venture’s owner records it.', detail: 'A co-founder proposes; only the venture’s owner records it.' });
  }
  await auditMemberWrite(c, user, proj);
  return { projectId, actor: { id: Number(user.id), role: actorRole } };
}

function recordError(c: Ctx, e: unknown) {
  if (e instanceof Response) return e;
  if (e instanceof RecordError) return refuse(c, e.status, { code: e.code, message: e.sentence, extra: { code: e.code, ...e.extra } });
  return asJsonError(c, e);
}

const recordBody = async (c: Ctx): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
};

captable.get('/record/:projectId', async (c) => {
  try {
    const projectId = await recordReader(c);
    const user = await requireAuth(c);
    const { proj } = await recordProject(c, user);
    // D5074: the caller's capabilities ride with the record; the writes refuse from the same map.
    return c.json({ ...(await readRecord(c.env, projectId)), capabilities: recordCapabilities(await recordStanding(c, user, proj, projectId)) });
  } catch (e) { return recordError(c, e); }
});

captable.get('/record/:projectId/history', async (c) => {
  try {
    const projectId = await recordReader(c);
    const { page, size } = historyPage({ page: c.req.query('page'), page_size: c.req.query('page_size') });
    // D1025: History's two blocks, each paged and filtered on its own.
    const { section, filters } = historyQuery(c.req.query());
    if (section) return c.json(await readHistorySection(c.env, projectId, section, filters, page, size));
    return c.json(await readHistory(c.env, projectId, page, size));
  } catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/proposals', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, false);
    return c.json({ issuance: await propose(c.env, projectId, actor, await recordBody(c)) }, 201);
  } catch (e) { return recordError(c, e); }
});

/**
 * D1026 (#2863) — a spreadsheet's rows as proposals (`origin: 'import'`),
 * never on the record. Anyone who may propose may import; every row is checked
 * before any is written.
 */
captable.post('/record/:projectId/proposals/import', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, false);
    return c.json(await proposeImport(c.env, projectId, actor, await recordBody(c)), 201);
  } catch (e) { return recordError(c, e); }
});

/**
 * D1026 (#2863) — the record and its history as one spreadsheet (CSV). The
 * venture's read gate. One audit row (`cap_table_record_exported`), written
 * before the file is answered: no audit row, no export (D1020 §4).
 */
captable.get('/record/:projectId/export.csv', async (c) => {
  let projectId: number;
  const user = await requireAuth(c);
  try {
    projectId = await recordReader(c);
    // D10628: this file names every holder, so a level that withholds one allows no part of it.
    if ((await exportScope(c, user, projectId)) !== 'full') return refuse(c, 403, EXPORT_NOT_SHARED);
  } catch (e) { return recordError(c, e); }
  const asOf = today();
  let out: Awaited<ReturnType<typeof recordCsv>>;
  try {
    out = await recordCsv(c.env, projectId, csvCell, asOf);
    await auditStatement(c.env, user, await actorHash(user as { email?: string | null }), projectId, 'cap_table_record_exported', {
      format: 'csv', as_of: asOf, issuances: out.issuances, history: out.history, complete: out.complete,
    }).run();
  } catch (e) {
    return refuse(c, 500, { code: 'cap_record_export_failed', message: 'The record could not be exported. Nothing was downloaded; try again in a moment.', raw: e });
  }
  return new Response(out.csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="cap-table-record-${projectId}-${asOf}.csv"`,
      'Cache-Control': 'no-store',
      'X-Export-Rows': String(out.issuances),
    },
  });
});

captable.post('/record/:projectId/proposals/:uid/accept', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ issuance: await acceptProposal(c.env, projectId, actor, c.req.param('uid'), await recordBody(c)) });
  } catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/proposals/:uid/dismiss', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ issuance: await dismissProposal(c.env, projectId, actor, c.req.param('uid'), await recordBody(c)) });
  } catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/issuances', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ issuance: await recordIssuance(c.env, projectId, actor, await recordBody(c)) }, 201);
  } catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/issuances/:uid/void', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ issuance: await voidIssuance(c.env, projectId, actor, c.req.param('uid'), await recordBody(c)) });
  } catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/classes', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ class: await createClass(c.env, projectId, actor, await recordBody(c)) }, 201);
  } catch (e) { return recordError(c, e); }
});

captable.patch('/record/:projectId/classes/:uid', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ class: await updateClass(c.env, projectId, actor, c.req.param('uid'), await recordBody(c)) });
  } catch (e) { return recordError(c, e); }
});

// D9795: Remove a share class, refused 409 `class_in_use` while any issuance row names it (services/capTableRecord.ts).
captable.delete('/record/:projectId/classes/:uid', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json(await removeClass(c.env, projectId, actor, c.req.param('uid'), await recordBody(c)));
  } catch (e) { return recordError(c, e); }
});

captable.put('/record/:projectId/currency', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, true);
    return c.json({ currency: await setCurrency(c.env, projectId, actor, await recordBody(c)) });
  } catch (e) { return recordError(c, e); }
});

/**
 * D1021 (#2858) — part 6: a close's proposals, and Eadwyn's read of a signed document.
 *
 *   GET   /record/:projectId/closes/:closeUid             CT11b: the close's investors, each proposal, signed or not
 *   POST  /record/:projectId/closes/:closeUid/proposals   a closed close proposes one issuance per investor (owner, co-founder, admin)
 *   POST  /record/:projectId/document-read                CT11c: non-money terms with their page; money fields their page only
 *
 * A close's proposal is part 2's row (origin 'close'): Accept and Dismiss are
 * part 2's routes, and Accept refuses an investor whose document is not signed.
 * The document read writes nothing on the record; it is one metered run.
 */
captable.get('/record/:projectId/closes/:closeUid', async (c) => {
  try { return c.json(await readClose(c.env, await recordReader(c), c.req.param('closeUid'))); }
  catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/closes/:closeUid/proposals', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, false);
    return c.json(await proposeFromClose(c.env, projectId, actor, c.req.param('closeUid'), await recordBody(c)));
  } catch (e) { return recordError(c, e); }
});

captable.post('/record/:projectId/document-read', async (c) => {
  try {
    const { projectId, actor } = await recordWriter(c, false);
    const rail = railFor(c, { page: DOCUMENT_PAGE, option: DOCUMENT_OPTION }, documentRecord(projectId));
    const { result, draft } = await readDocumentTerms(c.env, projectId, actor.id, await recordBody(c), rail);
    if (!draft) {
      return refuseRun(c, result) || refuse(c, 503, { code: 'ai_unavailable', message: 'Eadwyn could not read that document just now. Try again.' });
    }
    return c.json({ draft });
  } catch (e) { return recordError(c, e); }
});

/**
 * D1020 §4 — the venture a founder's Carta connection is the record for.
 * Carta's sync writes the account's issuer; this names which venture it is.
 * Setting it moves the connector's rows to that venture, and the next sync
 * writes there. `null` makes them account-level again. One audit row.
 */
captable.put('/carta/venture', async (c) => {
  const user = await requireAuth(c) as AuthUser;
  const body = await c.req.json().catch(() => ({}));
  const raw = (body as any)?.project_id;
  const projectId = raw === null ? null : Number(raw);
  if (projectId !== null && !(Number.isSafeInteger(projectId) && projectId > 0)) return c.json({ detail: 'project_id must be a venture id or null' }, 400);
  try {
    if (projectId !== null) await ensureProjectWriteAccess(c, projectId, user);
  } catch (e) { return asJsonError(c, e); }
  const row = await c.env.DB.prepare(
    "SELECT id, config_json FROM integrations WHERE provider_key = 'carta' AND user_id = ? LIMIT 1",
  ).bind(user.id).first<{ id: number; config_json: string | null }>();
  if (!row) return c.json({ detail: 'Carta is not connected to this account' }, 404);
  const cfg = safeJson<Record<string, unknown>>(row.config_json, {});
  if (cfg.audience === 'investor') return c.json({ detail: 'An investor Carta connection imports no cap table' }, 409);
  const before = cartaVenture(row.config_json);
  const next = { ...cfg, project_id: projectId };
  const hash = await actorHash(user as { email?: string | null });
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE integrations SET config_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(JSON.stringify(next), row.id),
    ...['cap_table_holders', 'cap_table_securities', 'cap_table_option_pools', 'cap_table_vesting'].map((t) => c.env.DB.prepare(
      CARTA_RETAG[t as keyof typeof CARTA_RETAG],
    ).bind(projectId, user.id)),
    auditStatement(c.env, user, hash, projectId ?? before, 'cap_table_carta_venture_set', { from: before, to: projectId }),
  ]);
  return c.json({ ok: true, project_id: projectId });
});

/** Static statements: the table is chosen from this map, never spliced from input. `connector_carta` is CARTA_SOURCE. */
const CARTA_RETAG = {
  cap_table_holders: `UPDATE cap_table_holders SET project_id = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND source = 'connector_carta'`,
  cap_table_securities: `UPDATE cap_table_securities SET project_id = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND source = 'connector_carta'`,
  cap_table_option_pools: `UPDATE cap_table_option_pools SET project_id = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND source = 'connector_carta'`,
  cap_table_vesting: `UPDATE cap_table_vesting SET project_id = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND source = 'connector_carta'`,
} as const;

/** The venture a Carta connection's config names, or null. */
function cartaVenture(configJson: string | null | undefined): number | null {
  const v = Number(safeJson<Record<string, unknown>>(configJson, {}).project_id);
  return Number.isSafeInteger(v) && v > 0 ? v : null;
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * D10628 (#10628) — who may take the cap table out, and how much of it. The
 * venture's read gate first (`ventureFor`); an advisor then exports at the
 * level the founder set for them (`advisorExportScope`).
 */
const EXPORT_NOT_SHARED = { code: 'export_not_shared', message: 'You can view this cap table but not export it. The venture\'s owner can change your access.' } as const;

async function exportScope(c: Ctx, user: AuthUser, projectId: number): Promise<CapTableExportScope | null> {
  return (await getProjectMembershipRole(c.env, projectId, user.id)) === 'advisor' ? advisorExportScope(c.env, projectId, user.id) : 'full';
}

/** The reader's access as facts, read from the tables now: never the request's cached answer. Null when there is none. */
async function exportAccessNow(c: Ctx, user: AuthUser, projectId: number): Promise<{ scope: CapTableExportScope; withEmail: boolean } | null> {
  const row = await loadProjectRow(c.env, projectId);
  if (!row) return null;
  const project = await computeProjectPermissions(c.env, user, row);
  if (!canReadProject(user, project)) return null;
  const owner = !isCompanyExempt(user, row);
  const scope = owner ? 'full' : await exportScope(c, user, projectId);
  return scope && { scope, withEmail: canWriteProject(user, project) };
}

const accessFacts = (a: { scope: CapTableExportScope; withEmail: boolean }) => `${a.scope}:${a.withEmail ? 'write' : 'read'}`;

type Prepared = { refusal: Response } | { user: AuthUser; projectId: number; audience: ExportAudience; pkg: Awaited<ReturnType<typeof capTableExport>>; withEmail: boolean };

/**
 * The one way a cap table file or its preview is made: the gate, the package,
 * then the access read again. Access that moved while the package was built
 * refuses it, so nothing built for a wider reader is ever answered.
 */
async function prepareCapTableExport(c: Ctx, seal?: string): Promise<Prepared> {
  const user = await requireAuth(c) as AuthUser;
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return { refusal: refuse(c, 400, { code: 'invalid_project', message: 'Invalid project_id' }) };
  const lost = async () => (await sealBelongsTo(c.env, seal, 'cap_table', { userId: user.id, projectId })
    ? refuse(c, PREVIEW_REFUSALS.access_lost.status, PREVIEW_REFUSALS.access_lost) : null);
  try { await ventureFor(c, projectId, user); } catch (e) { return { refusal: (await lost()) ?? asJsonError(c, e) }; }
  try {
    const access = await exportAccessNow(c, user, projectId);
    if (!access) return { refusal: (await lost()) ?? refuse(c, 403, EXPORT_NOT_SHARED) };
    const named = await c.env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(projectId).first<{ name: string | null }>();
    const pkg = await capTableExport(c.env, { id: projectId, name: named?.name ?? null }, access);
    const after = await exportAccessNow(c, user, projectId);
    if (!after) return { refusal: refuse(c, PREVIEW_REFUSALS.access_lost.status, PREVIEW_REFUSALS.access_lost) };
    if (accessFacts(after) !== accessFacts(access)) return { refusal: refuse(c, PREVIEW_REFUSALS.access_changed.status, PREVIEW_REFUSALS.access_changed) };
    return { user, projectId, pkg, withEmail: access.withEmail, audience: { userId: user.id, projectId, access: accessFacts(access) } };
  } catch (e) {
    if (e instanceof RecordError) return { refusal: recordError(c, e) };
    return { refusal: refuse(c, 500, { code: 'cap_register_export_failed', message: 'The cap table could not be exported. Nothing was downloaded; try again in a moment.', raw: e }) };
  }
}

/** One audit row per file, before the file is answered: no audit, no export (D1020 §5). Null when written. */
async function auditCapTableExport(c: Ctx, p: Exclude<Prepared, { refusal: Response }>, manifest: boolean): Promise<Response | null> {
  try {
    await auditStatement(c.env, p.user, await actorHash(p.user as { email?: string | null }), p.projectId, 'cap_table_register_exported', {
      format: 'csv', as_of: p.pkg.asOf, holders: p.pkg.holders, securities: p.pkg.securities, withheld: p.pkg.withheld, emails: p.withEmail, manifest,
    }).run();
    return null;
  } catch (e) {
    return refuse(c, 500, { code: 'cap_register_export_failed', message: 'The cap table could not be exported. Nothing was downloaded; try again in a moment.', raw: e });
  }
}

/** D1020 §5 — the recorded cap table of one venture as CSV, from the same package the preview describes (D10628). */
captable.get('/register/:projectId/export.csv', async (c) => {
  const p = await prepareCapTableExport(c);
  if ('refusal' in p) return p.refusal;
  const unaudited = await auditCapTableExport(c, p, false);
  if (unaudited) return unaudited;
  return csvResponse(p.pkg.csv, p.pkg.description.file.name, { 'Cache-Control': 'no-store' });
});

/** D10628 — what that file holds, before it is downloaded. Reads only; no audit row, because no file leaves. */
captable.get('/register/:projectId/export/preview', async (c) => {
  const p = await prepareCapTableExport(c);
  if ('refusal' in p) return p.refusal;
  c.header('Cache-Control', 'no-store');
  return c.json(await previewBody(c.env, p.pkg, p.audience));
});

/**
 * D10628 — the CSV and its manifest in one answer. The access and the data are
 * read again, and a preview that no longer matches either is refused before
 * anything is audited or sent.
 */
captable.get('/register/:projectId/export/download', async (c) => {
  const seal = c.req.query('preview');
  const p = await prepareCapTableExport(c, seal);
  if ('refusal' in p) return p.refusal;
  const verdict = await checkPreview(c.env, seal, p.pkg, p.audience);
  const no = verdict !== 'ok' ? PREVIEW_REFUSALS[verdict] : p.pkg.description.empty ? PREVIEW_REFUSALS.empty : null;
  if (no) return refuse(c, no.status, no);
  const unaudited = await auditCapTableExport(c, p, true);
  if (unaudited) return unaudited;
  c.header('Cache-Control', 'no-store');
  return c.json(await downloadBody(p.pkg));
});

/**
 * D1020 §5 — a PDF snapshot of the recorded cap table, stamped "As of [date]",
 * added to the venture's data room under NDA and seen by nobody until the
 * founder shares it (`visibility = 'nda'`, `access_tier = 'nobody'`). Write
 * gate. The file row and its audit row are one batch; if either fails the
 * stored object is removed.
 */
captable.post('/register/:projectId/snapshot', async (c) => {
  const user = await requireAuth(c) as AuthUser;
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return c.json({ detail: 'Invalid project_id' }, 400);
  try { await ensureProjectWriteAccess(c, projectId, user); } catch (e) { return asJsonError(c, e); }
  if (!c.env.FILES) return c.json({ code: 'storage_not_configured', detail: 'The data room’s storage is not configured here.' }, 503);
  const venture = await c.env.DB.prepare('SELECT uid, name FROM projects WHERE id = ?').bind(projectId).first<{ uid: string | null; name: string | null }>();
  if (!venture?.uid) return c.json({ detail: 'This venture has no data room' }, 404);
  const asOf = today();
  let bytes: Uint8Array;
  let counts: { holders: number; securities: number };
  try {
    const register = await readRegister(c.env, { kind: 'venture', projectId });
    counts = { holders: register.holders.length, securities: register.securities.length };
    bytes = await snapshotPdf(venture.name || 'This venture', asOf, register);
  } catch (e) {
    return refuse(c, 500, { code: 'cap_register_read_failed', message: 'The recorded cap table could not be read, so no snapshot was made.', raw: e });
  }
  const uid = crypto.randomUUID().replace(/-/g, '');
  const key = `data-room/${venture.uid}/${uid}`;
  const name = `Cap table as of ${asOf}.pdf`;
  // D1170 — a filed snapshot is a data room file: it counts to the venture's owner (D1169 §1).
  const storage = await assertStorageRoom(c.env, { projectId }, bytes.byteLength, user);
  // D6651: a filed snapshot is a record, written once under a fresh key.
  const stored = await putRecord(c.env.FILES, key, bytes, { httpMetadata: { contentType: 'application/pdf' }, customMetadata: { project_uid: venture.uid, uploaded_by: String(user.id) } });
  if (!stored.ok) return refuse(c, 409, { code: 'cap_snapshot_not_filed', message: 'The snapshot could not be added to the data room. Nothing was filed; try again in a moment.' });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        // D1105 (migration 596): a paper the platform made and filed is a document, named by its source.
        `INSERT INTO data_room_files (uid, project_id, folder_id, name, r2_key, content_type, size_bytes, visibility, uploaded_by_user_id,
           created_at, updated_at, access_tier, source_kind, source_ref)
         VALUES (?, ?, NULL, ?, ?, 'application/pdf', ?, 'nda', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'nobody', 'document', 'cap_table')`,
      ).bind(uid, projectId, name, key, bytes.byteLength, user.id),
      auditStatement(c.env, user, await actorHash(user as { email?: string | null }), projectId, 'cap_table_snapshot_filed', {
        format: 'pdf', as_of: asOf, file_uid: uid, ...counts,
      }),
    ]);
  } catch (e) {
    // D6651: this request just stored the file under a fresh key and no row names it: it leaves through
    // the one record-erasure path as `unreferenced`; a cleanup failure never masks the refusal.
    await eraseRecordObjects(c.env.FILES, key, 'unreferenced', { db: c.env.DB }).catch(() => {});
    return refuse(c, 500, { code: 'cap_snapshot_not_filed', message: 'The snapshot could not be added to the data room. Nothing was filed; try again in a moment.', raw: e });
  }
  await noteStorageLanded(c.env, storage);
  return c.json({ ok: true, file: { uid, name, as_of: asOf, visibility: 'nda', access_tier: 'nobody' } }, 201);
});

// Task #1 (AG) — spec-contract aliases. Read-only project-scoped views over
// the existing cap_table_holders / cap_table_securities tables. Founders and
// accepted cofounders read their venture. Admins use the scoped read. A recorded
// person-bound holder grant exposes that holder only, never the full register.
captable.get('/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const proj = await loadProject(c, projectId, user);
  if (!proj && !await loadProjectRow(c.env, projectId)) return c.json({ detail: 'Project not found' }, 404);
  // A read-only project membership is not permission to inspect the raw
  // register. Holder identity comes from the founder's live grant, never the
  // connector's recorder user_id or an unverified email match. A holder may
  // open that position across company selections; this never grants the raw
  // register or restores an owner's full access in the wrong company.
  if (!proj || !canWriteProject(user, proj)) {
    const grant = await liveGrantFor(c.env, projectId, user.id);
    if (!grant?.holder_ref) return proj
      ? c.json({ detail: 'Forbidden' }, 403)
      : c.json({ detail: 'Project not found' }, 404);
    const own = await c.env.DB.prepare(
      'SELECT id, project_id, name, security_type, shares, ownership_pct, source, created_at, updated_at FROM cap_table_holders WHERE project_id = ? AND name = ? ORDER BY id ASC',
    ).bind(projectId, grant.holder_ref).all();
    // Migration 575 defines holder_ref as a name, not a stable row key.
    // A duplicated or stale name cannot prove whose position this is.
    if (own.results?.length !== 1) return c.json({ detail: 'Holder position is not uniquely recorded. Ask the founder to update access.' }, 409);
    return c.json({ project_id: projectId, holders: own.results, securities: [] });
  }
  const holders = await c.env.DB.prepare(
    'SELECT * FROM cap_table_holders WHERE project_id = ? ORDER BY id ASC',
  ).bind(projectId).all();
  const securities = await c.env.DB.prepare(
    'SELECT * FROM cap_table_securities WHERE project_id = ? ORDER BY id ASC',
  ).bind(projectId).all();
  return c.json({
    project_id: projectId,
    holders: (holders.results || []).map((row: any) => {
      const out = { ...row };
      if (!canWriteProject(user, proj)) delete out.email;
      return out;
    }),
    securities: securities.results || [],
  });
});

export default captable;
