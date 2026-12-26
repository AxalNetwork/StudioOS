import { readJsonObject } from '../util/jsonBody';
import { holdsLicence, holdsOnlyLicence, heldLicences } from '../services/accountLicences';
import { Hono } from 'hono';
import { seatEndStatements } from '../services/agents/teamRoster';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { schedulePush } from '../integrations/autopush';
import { getSQL } from '../db';
import { recordStageEvent } from '../services/dealStageHistory';
import { requireAuth, requireRole, generateToken } from '../auth';
import { resolveActiveCompany, ACTIVE_COMPANY_HEADER } from '../middleware/activeCompany';
import { membershipEvent } from '../services/companyMembershipEvents';
import { COMPANY_KEEPS_ONE, isLastProject, LAST_PROJECT } from '../services/companyProjectRule';
import {
  canAccessProject,
  getProjectMembershipRole,
  membershipRoleFor,
  type MembershipFacts,
  getMemberProjectIds,
  ensureProjectMembershipSchema,
  isProjectManager,
  evaluateTeamGate,
  hashInviteToken,
  normalizeEmail,
} from '../services/projectAccess';
import { runFullScore } from '../services/scoring';
import { ensureTier, ensureTierSchema, FREE_TIER_LIMITS, userMeetsTier } from '../middleware/requireTier';
import { assembleSpinoutDeckData } from '../services/decks/spinoutDeckData';
import {
  SPINOUT_OVERRIDABLE_KEYS,
  applySpinoutOverrides,
  loadSpinoutDeckOverrides,
  sanitizeSpinoutOverrides,
  saveSpinoutDeckOverrides,
} from '../services/decks/spinoutDeckOverrides';
import { ensureMethodAllowed } from '../services/decks/branding';
import { PREMIUM_METHOD_IDS } from '../services/decks/methods';
import { normalizeUseOfFunds, formatUseOfFundsText } from '../util/useOfFunds';
import {
  ASSUMPTION_COLUMNS, ASSUMPTION_KEYS,
  loadAssumptions, sanitizeAssumptions, saveAssumptions,
} from '../services/marketAssumptions';
import { fillsForRow, filledColumns } from '../services/fills/provenance';
import { refuse } from '../util/refusal';
import { reportPrivateError } from '../util/errorPrivacy';
import { MARKET_FIGURES, MARKET_PROVENANCE_REFUSALS, MarketProvenanceError, recordMarketFigures, resolveMarketProvenance, type MarketFigureKey, type MarketProvenance } from '../services/marketFigures';
import { logAdminAction } from '../services/adminAudit';
import { checkSlug, slugHolder, generateSlug } from '../services/slugs';
import { bindingKey } from '../util/schemaBootstrap';
import { findableBy, keepFindable } from '../services/investorFindable';
import { ndaChoiceInput } from '../services/dataRoomNda';
import { companyCreateDenial, companyWriteDenial, denialBody, isSupportSession } from '../services/companyAccess';

const projects = new Hono<{ Bindings: Env }>();

/**
 * D5366 — every mutation of an existing company project first crosses the
 * company's write boundary. The route's existing owner/member/admin rule still
 * decides what that permitted company member may do; this layer only prevents
 * HQ-without-a-seat and support-session writes from reaching any project path.
 * Standalone projects keep D889 unchanged.
 */
projects.use('*', async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method.toUpperCase())) return next();
  const match = c.req.path.match(/\/projects\/([1-9][0-9]{0,15})(?:\/|$)/);
  if (!match) return next();
  const project = await c.env.DB.prepare('SELECT id, company_id FROM projects WHERE id = ?')
    .bind(Number(match[1])).first<{ id: number; company_id: number | null }>();
  if (!project || project.company_id == null) return next();
  const user = await requireAuth(c);
  const denial = await companyWriteDenial(c.env, { id: project.company_id }, user, await isSupportSession(c));
  if (denial) return c.json(denialBody(denial), 403);
  return next();
});

// Task #2 — lazy bootstrap for the `data_room_url` + `data_room_nda_required`
// columns on `projects`. Mirrors the pattern used by Task #14's
// `ensureDiscoveryValidationRatingColumns()` — migration 076 is the canonical
// apply path, but on a cold D1 isolate where the migration hasn't been
// applied yet (or on dev SQLite) we add the columns ourselves via ALTER and
// swallow the duplicate-column error so subsequent reads/writes succeed.
// Keyed per-DB via a WeakMap so reload-during-dev re-runs cleanly.
const _dataRoomReady = new WeakMap<object, true>();
export async function ensureProjectDataRoomColumns(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_dataRoomReady.has(db)) return;
  try {
    await env.DB.exec(`ALTER TABLE projects ADD COLUMN data_room_url TEXT`);
  } catch (_e) { /* duplicate column on re-run is fine */ }
  try {
    await env.DB.exec(`ALTER TABLE projects ADD COLUMN data_room_nda_required INTEGER NOT NULL DEFAULT 0`);
  } catch (_e) { /* duplicate column on re-run is fine */ }
  _dataRoomReady.set(db, true);
}

// Task #2 — lazy bootstrap for the structured revenue-proof columns
// surfaced on the Spin-Out Demo Day's Validation slide. Additive +
// idempotent (duplicate-column errors swallowed). Same WeakMap pattern
// as ensureProjectDataRoomColumns above so reload-during-dev re-runs
// cleanly without spamming PRAGMA.
const _revenueProofReady = new WeakMap<object, true>();
export async function ensureProjectRevenueProofColumns(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_revenueProofReady.has(db)) return;
  for (const ddl of [
    `ALTER TABLE projects ADD COLUMN mrr REAL`,
    `ALTER TABLE projects ADD COLUMN paying_customers INTEGER`,
    `ALTER TABLE projects ADD COLUMN first_payment_date TEXT`,
    `ALTER TABLE projects ADD COLUMN paid_pilot_status TEXT`,
  ]) {
    try { await env.DB.exec(ddl); } catch (_e) { /* duplicate column on re-run is fine */ }
  }
  _revenueProofReady.set(db, true);
}

// Task #31 — lazy bootstrap for the Product demo source columns on
// `projects` (demo video link, live demo URL, caption/description,
// screenshot image). Migration 118 is the canonical apply path; this keeps
// a cold D1 isolate (or dev SQLite) working before it runs. Additive +
// idempotent; same WeakMap pattern as the helpers above.
const _productDemoReady = new WeakMap<object, true>();
export async function ensureProjectProductDemoColumns(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_productDemoReady.has(db)) return;
  for (const ddl of [
    `ALTER TABLE projects ADD COLUMN product_demo_video_url TEXT`,
    `ALTER TABLE projects ADD COLUMN product_demo_live_url TEXT`,
    `ALTER TABLE projects ADD COLUMN product_demo_caption TEXT`,
    `ALTER TABLE projects ADD COLUMN product_demo_screenshot_url TEXT`,
    `ALTER TABLE projects ADD COLUMN website TEXT`,
  ]) {
    try { await env.DB.exec(ddl); } catch (_e) { /* duplicate column on re-run is fine */ }
  }
  _productDemoReady.set(db, true);
}

// Use of Funds planning metadata (JSON) — lazy bootstrap for
// `projects.use_of_funds_meta`. Migration 158 is the canonical apply path;
// this keeps a cold D1 isolate (or dev SQLite) working before it runs.
// Additive + idempotent; same WeakMap pattern as the helpers above.
const _uofMetaReady = new WeakMap<object, true>();
export async function ensureProjectUofMetaColumn(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_uofMetaReady.has(db)) return;
  try { await env.DB.exec(`ALTER TABLE projects ADD COLUMN use_of_funds_meta TEXT`); } catch (_e) { /* duplicate column on re-run is fine */ }
  _uofMetaReady.set(db, true);
}

// Validate + canonicalize the Use of Funds planning metadata blob. Accepts an
// object or a JSON string; must parse to a plain object; size-capped so it
// can't be abused as arbitrary storage. Returns { value } (canonical JSON
// string or null to clear) or { error }.
export function normalizeUofMeta(raw: unknown): { value?: string | null; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 8000) return { error: 'use_of_funds_meta too large' };
    try { obj = JSON.parse(raw); } catch { return { error: 'use_of_funds_meta must be valid JSON' }; }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { error: 'use_of_funds_meta must be a JSON object' };
  }
  const out = JSON.stringify(obj);
  if (out.length > 8000) return { error: 'use_of_funds_meta too large' };
  return { value: out };
}

// Spin-Out Lab Incorporate workspace state (JSON) — lazy bootstrap for
// `projects.incorporation_meta`. Migration 159 is the canonical apply path;
// same WeakMap pattern as ensureProjectUofMetaColumn above.
const _incMetaReady = new WeakMap<object, true>();
export async function ensureProjectIncMetaColumn(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_incMetaReady.has(db)) return;
  try { await env.DB.exec(`ALTER TABLE projects ADD COLUMN incorporation_meta TEXT`); } catch (_e) { /* duplicate column on re-run is fine */ }
  _incMetaReady.set(db, true);
}

// Validate + canonicalize the Incorporate workspace state blob. Same contract
// as normalizeUofMeta: object or JSON string, plain object only, size-capped.
export function normalizeIncMeta(raw: unknown): { value?: string | null; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 8000) return { error: 'incorporation_meta too large' };
    try { obj = JSON.parse(raw); } catch { return { error: 'incorporation_meta must be valid JSON' }; }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { error: 'incorporation_meta must be a JSON object' };
  }
  const out = JSON.stringify(obj);
  if (out.length > 8000) return { error: 'incorporation_meta too large' };
  return { value: out };
}

// Spin-Out Lab Co-founder Match decision (JSON) — lazy bootstrap for
// `projects.cofounder_decision_meta`. Migration 162 is the canonical apply
// path; same WeakMap pattern as ensureProjectUofMetaColumn above.
const _cfDecisionReady = new WeakMap<object, true>();
export async function ensureProjectCofounderDecisionColumn(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_cfDecisionReady.has(db)) return;
  try { await env.DB.exec(`ALTER TABLE projects ADD COLUMN cofounder_decision_meta TEXT`); } catch (_e) { /* duplicate column on re-run is fine */ }
  _cfDecisionReady.set(db, true);
}

// Validate + canonicalize the co-founder decision blob. Same contract as
// normalizeUofMeta: object or JSON string, plain object only, size-capped.
export function normalizeCofounderDecisionMeta(raw: unknown): { value?: string | null; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 8000) return { error: 'cofounder_decision_meta too large' };
    try { obj = JSON.parse(raw); } catch { return { error: 'cofounder_decision_meta must be valid JSON' }; }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { error: 'cofounder_decision_meta must be a JSON object' };
  }
  const out = JSON.stringify(obj);
  if (out.length > 8000) return { error: 'cofounder_decision_meta too large' };
  return { value: out };
}

// D353 — lazy bootstrap for `projects.icp_definition_meta`. Migration 308 is
// the declaration and the canonical apply path; this is the safety net for a
// cold isolate on a database the ledger has not reached (D235). Readiness is
// cached per binding, never in a module-level boolean.
const _icpDefinitionReady = new WeakMap<object, true>();
export async function ensureProjectIcpDefinitionColumn(env: Env): Promise<void> {
  const key = bindingKey(env);
  if (_icpDefinitionReady.has(key)) return;
  try { await env.DB.exec(`ALTER TABLE projects ADD COLUMN icp_definition_meta TEXT`); } catch (_e) { /* duplicate column on re-run is fine */ }
  _icpDefinitionReady.set(key, true);
}

/**
 * The ICP definition's fields, exactly the Customer Discovery canvas's five
 * wizard steps. `choice` fields accept only the canvas's options; `text` and
 * `area` are trimmed and capped. A key not listed here is dropped, so the blob
 * can never grow a field no screen reads.
 */
export const ICP_FIELDS: Record<string, { step: 1 | 2 | 3 | 4 | 5; kind: 'choice' | 'text' | 'area'; options?: readonly string[]; optional?: boolean }> = {
  type: { step: 1, kind: 'choice', options: ['B2B', 'B2C', 'Both'] },
  industry: { step: 1, kind: 'text' },
  size: { step: 1, kind: 'choice', options: ['1–20 employees', '20–50 employees', '50–500 employees', '500+ employees'] },
  persona: { step: 1, kind: 'text' },
  geo: { step: 1, kind: 'text' },
  pain1: { step: 2, kind: 'area' },
  pain2: { step: 2, kind: 'text', optional: true },
  pain3: { step: 2, kind: 'text', optional: true },
  alternative: { step: 2, kind: 'text' },
  whyFail: { step: 2, kind: 'area' },
  outcome: { step: 3, kind: 'area' },
  trigger: { step: 3, kind: 'text' },
  metric: { step: 3, kind: 'text' },
  urgency: { step: 4, kind: 'choice', options: ['Active — looking now', 'Aware — not yet looking', 'Latent — does not know it is a problem'] },
  budget: { step: 4, kind: 'choice', options: ['Low — free or near-free', 'Mid — $200/mo per team ceiling', 'High — budget exists, needs a case'] },
  objection: { step: 4, kind: 'area' },
  valueProp: { step: 5, kind: 'area' },
  differentiator: { step: 5, kind: 'area' },
  tone: { step: 5, kind: 'choice', options: ['Confident', 'Technical', 'Friendly', 'Premium'] },
};
const ICP_TEXT_MAX = 200;
const ICP_AREA_MAX = 600;

/** Required fields the blob does not fill — confirming needs none missing. */
export function icpMissingFields(fields: Record<string, string>): string[] {
  return Object.entries(ICP_FIELDS)
    .filter(([k, spec]) => !spec.optional && !(fields[k] || '').trim())
    .map(([k]) => k);
}

/**
 * Validate + canonicalise the ICP definition (D353). `previous` is the stored
 * column, so `version`, `confirmed_at` and `updated_at` come from the server's
 * own record and clock — a request cannot set them. Confirming requires every
 * non-optional field; a draft may be partial. `null` / '' clears the store.
 */
export function normalizeIcpDefinitionMeta(
  raw: unknown,
  previous: unknown,
  now: string,
): { value?: string | null; error?: string; message?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 16000) return { error: 'icp_definition_too_large', message: 'The ICP definition is too long to save. Shorten a few answers and try again.' };
    try { obj = JSON.parse(raw); } catch { return { error: 'icp_definition_invalid', message: 'The ICP definition could not be read. Reload the page and try again.' }; }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { error: 'icp_definition_invalid', message: 'The ICP definition could not be read. Reload the page and try again.' };
  }
  const o = obj as Record<string, unknown>;
  const status = o.status === 'confirmed' ? 'confirmed' : o.status === 'draft' ? 'draft' : null;
  if (!status) return { error: 'icp_definition_invalid', message: 'The ICP definition must be saved as a draft or confirmed.' };
  const stepN = Number(o.step);
  const step = Number.isInteger(stepN) && stepN >= 1 && stepN <= 5 ? stepN : 1;

  const inFields = o.fields && typeof o.fields === 'object' && !Array.isArray(o.fields) ? o.fields as Record<string, unknown> : {};
  const fields: Record<string, string> = {};
  for (const [k, spec] of Object.entries(ICP_FIELDS)) {
    const v = inFields[k];
    if (v === undefined || v === null) continue;
    const t = String(v).trim();
    if (!t) continue;
    if (spec.kind === 'choice') {
      if (!(spec.options || []).includes(t)) {
        return { error: 'icp_definition_invalid_choice', message: `That answer is not one of the options for "${k}". Pick one of the listed choices.` };
      }
      fields[k] = t;
    } else {
      fields[k] = t.slice(0, spec.kind === 'area' ? ICP_AREA_MAX : ICP_TEXT_MAX);
    }
  }
  if (status === 'confirmed') {
    const missing = icpMissingFields(fields);
    if (missing.length) {
      return { error: 'icp_definition_incomplete', message: `The ICP definition cannot be confirmed yet: ${missing.length} required answer${missing.length === 1 ? ' is' : 's are'} still empty.` };
    }
  }

  // The server's own record, never the request's.
  let prev: Record<string, unknown> = {};
  if (typeof previous === 'string' && previous) {
    try { const p = JSON.parse(previous); if (p && typeof p === 'object' && !Array.isArray(p)) prev = p; } catch { /* unreadable previous is no previous */ }
  }
  const prevVersion = Number.isInteger(Number(prev.version)) && Number(prev.version) > 0 ? Number(prev.version) : 0;
  // A version is a CONFIRMATION: it moves only when a definition is confirmed.
  const version = status === 'confirmed' ? prevVersion + 1 : prevVersion;
  const confirmedAt = status === 'confirmed' ? now : (typeof prev.confirmed_at === 'string' ? prev.confirmed_at : null);
  const out = JSON.stringify({ status, step, fields, version, confirmed_at: confirmedAt, updated_at: now });
  return { value: out };
}

// Task #1 — lazy bootstrap for the founder's editable company / affiliation,
// surfaced on the Spin-Out Demo Day's merged Team & network slide. Additive
// + idempotent; same WeakMap pattern as above. The `founders` table is not
// at D1's ALTER-rewrite limit, so a plain ADD COLUMN is fine here.
const _founderCompanyReady = new WeakMap<object, true>();
export async function ensureFounderCompanyColumn(env: Env): Promise<void> {
  const db = env.DB as unknown as object;
  if (_founderCompanyReady.has(db)) return;
  try { await env.DB.exec(`ALTER TABLE founders ADD COLUMN company TEXT`); }
  catch (_e) { /* duplicate column on re-run is fine */ }
  _founderCompanyReady.set(db, true);
}

async function listProjectsHandler(c: any) {
  const user = await requireAuth(c);
  const status = c.req.query('status');
  const sql = getSQL(c.env);
  // D889 (#2438): a partner is not privileged here; like a founder, they list
  // only the ventures they own or are an accepted member of.
  const isPrivileged = user.role === 'admin' || user.role === 'investor';
  // IDOR guard: founders can only see their OWN projects.
  // Task #3 (Y-1) — investor list rows JOIN to users so we can per-row
  // mask via maskFounderForInvestor (no active pairwise NDA → public
  // fields only). Other roles keep the legacy SELECT shape.
  // Task #7 (AM) — soft-deleted projects (deleted_at IS NOT NULL) are
  // hidden from every list view. They reappear only in the Admin > Trash
  // page, which uses the dedicated /api/admin/projects/trash route.
  let rows: any;
  if (isPrivileged) {
    if (user.role === 'investor') {
      rows = status
        ? await sql`SELECT p.*, u.id AS founder_user_id FROM projects p LEFT JOIN users u ON u.founder_id = p.founder_id WHERE p.status = ${status} AND p.deleted_at IS NULL ORDER BY p.created_at DESC`
        : await sql`SELECT p.*, u.id AS founder_user_id FROM projects p LEFT JOIN users u ON u.founder_id = p.founder_id WHERE p.deleted_at IS NULL ORDER BY p.created_at DESC`;
    } else {
      rows = status
        ? await sql`SELECT * FROM projects WHERE status = ${status} AND deleted_at IS NULL ORDER BY created_at DESC`
        : await sql`SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY created_at DESC`;
    }
  } else {
    // Task #1 — founders see their OWN projects + any they're an accepted
    // member of (co-founder / advisor). Union founder_id ownership with the
    // membership project-id set.
    const memberIds = await getMemberProjectIds(c.env, user.id);
    const ownsFounder = !!user.founder_id;
    if (!ownsFounder && memberIds.length === 0) { await sql.end(); return c.json([]); }
    // Company scoping, stage 4. This handler feeds the project picker on every
    // founder surface, so it is the one that makes the switcher visibly do
    // something — and the one place the ownership/membership split matters.
    //
    // ONLY THE OWNERSHIP ARM IS NARROWED. The union below is "projects I own"
    // OR "projects I am an accepted member of (co-founder / advisor)". Those
    // member projects belong to ANOTHER founder, so their `company_id` is that
    // founder's company, which mine can never equal. Narrowing the whole WHERE
    // would erase every project a co-founder works on the moment they select
    // one of their own companies, and they cannot fix it by switching — they
    // are not a member of the owning founder's company at all.
    //
    // That is the same rule the other five files follow, stated in SQL rather
    // than in a predicate: company narrows what you reach BY OWNING it, and
    // nothing else. The clause is `companyScope`'s, verbatim, so the ownership
    // arm here and the loaders elsewhere cannot drift.
    const companyId = await resolveActiveCompany(
      c.env, user, c.req.header(ACTIVE_COMPANY_HEADER),
    );
    const conds: string[] = [];
    const params: any[] = [];
    if (ownsFounder) {
      if (companyId === null) {
        conds.push('founder_id = ?');
        params.push(user.founder_id);
      } else {
        conds.push('(founder_id = ? AND (company_id = ? OR company_id IS NULL))');
        params.push(user.founder_id, companyId);
      }
    }
    if (memberIds.length) {
      conds.push(`id IN (${memberIds.map(() => '?').join(',')})`);
      params.push(...memberIds);
    }
    let where = `(${conds.join(' OR ')}) AND deleted_at IS NULL`;
    if (status) { where = `status = ? AND ${where}`; params.unshift(status); }
    rows = await sql.unsafe(`SELECT * FROM projects WHERE ${where} ORDER BY created_at DESC`, params);
  }
  await sql.end();
  if (user.role === 'investor') {
    const { maskFounderForInvestor } = await import('../services/trust');
    // D702 — a venture whose founder chose "through introductions only" is
    // left out for an investor who has no introduction to it.
    const findable = await keepFindable(c.env, user, rows as any[], (p: any) => p.id);
    const masked = await Promise.all(
      findable.map((p) => maskFounderForInvestor(c.env, p, { viewerRole: 'investor', viewerUserId: user.id })),
    );
    return c.json(masked);
  }
  return c.json(rows);
}

projects.get('/', listProjectsHandler);
projects.get('', listProjectsHandler);

/**
 * D702 — `GET /api/projects/:id`, as a function, so the preview on
 * `/api/profile/preview` runs the same read an investor, a founder or a partner
 * does instead of keeping a masking rule of its own. Answers exactly what the
 * route answers. The one change D702 makes here is the investor arm: a venture
 * whose founder turned "Let investors find my venture" off answers the same
 * 404 as a missing id to an investor without an introduction.
 */
export async function projectReadFor(
  env: Env, user: User, id: number,
): Promise<{ status: 200 | 403 | 404; body: Record<string, unknown> }> {
  // Task #2 — make sure the columns exist before SELECT * so older D1s
  // don't omit them from the projection.
  await ensureProjectDataRoomColumns(env);
  await ensureProjectRevenueProofColumns(env);
  await ensureProjectProductDemoColumns(env);
  await ensureFounderCompanyColumn(env);
  const sql = getSQL(env);
  const rows = await sql`SELECT * FROM projects WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return { status: 404, body: { error: 'Project not found' } }; }
  const project = rows[0];
  // IDOR guard: a founder can only read their own project; admins/partners read
  // all. Investors are intentionally allowed PAST this gate so they reach the
  // maskFounderForInvestor branch below — that mask is fail-closed and NDA-gated,
  // so an un-NDA'd investor still only ever sees the public-key subset. This is
  // the ONE route with a masked investor fallback; canAccessFounderResource
  // denies investors on every other founder-resource route (audit M2).
  // Task #1 — owner, accepted member (co-founder/advisor), or privileged may
  // read. Investors are deliberately let PAST to the fail-closed masked branch
  // below (NDA-gated); they never receive membership access.
  if (user.role !== 'investor') {
    const allowed = await canAccessProject(env, user, project, { write: false });
    if (!allowed) {
      await sql.end();
      return { status: 403, body: { detail: 'Forbidden: you do not own this project' } };
    }
  } else if (!(await findableBy(env, user, Number(project.id)))) {
    // D702 — the founder chose "through introductions only", and this investor
    // has none: the same answer as a venture that does not exist, never 403.
    await sql.end();
    return { status: 404, body: { error: 'Project not found' } };
  }
  let founder = null;
  let founderUserId: number | null = null;
  if (project.founder_id) {
    const f = await sql`SELECT * FROM founders WHERE id = ${project.founder_id}`;
    if (f.length > 0) founder = f[0];
    const u = await sql`SELECT id FROM users WHERE founder_id = ${project.founder_id} LIMIT 1`;
    if (u.length > 0) founderUserId = u[0].id;
  }
  await sql.end();
  // Task #3 (Y-1) — investor view gets masked unless an active pairwise
  // NDA exists between this investor and the project's founder. Admins,
  // partners, and the founder themselves bypass the mask. ALWAYS run
  // for the investor role (even when founder_user_id is unresolved) —
  // maskFounderForInvestor is fail-closed and will mask the row when
  // no founder linkage exists, preventing leakage on legacy projects
  // with a missing users.founder_id mapping.
  if (user.role === 'investor') {
    const { maskFounderForInvestor } = await import('../services/trust');
    const masked = await maskFounderForInvestor(
      env,
      { ...project, founder, founder_user_id: founderUserId },
      { viewerRole: 'investor', viewerUserId: user.id },
    );
    return { status: 200, body: masked as Record<string, unknown> };
  }
  return { status: 200, body: { ...project, founder } };
}

// D9829 — only the owning founder's ventures, independently of company seats.
projects.get('/trash', async (c) => {
  const user = await requireAuth(c);
  if (!holdsLicence(user, 'founder') || !user.founder_id) {
    return refuse(c, 403, { code: 'project_trash_founder_required', message: 'Only a founder can read their own ventures in trash.' });
  }
  const rows = await c.env.DB.prepare(
    `SELECT id, name, company_id, deleted_at,
            strftime('%Y-%m-%dT%H:%M:%fZ', deleted_at, '+30 days') AS expires_at
       FROM projects WHERE founder_id = ? AND deleted_at IS NOT NULL
      ORDER BY julianday(deleted_at) DESC, id DESC`,
  ).bind(user.founder_id).all<{
    id: number; name: string; company_id: number | null; deleted_at: string; expires_at: string | null;
  }>();
  const items = rows.results || [];
  return c.json({ items, count: items.length });
});

projects.get('/:id', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const out = await projectReadFor(c.env, user, id);
  return c.json(out.body, out.status);
});

/**
 * Resolve which founder row a NEW project should be attached to.
 *
 *  - Founders are forced onto their OWN founder_id (form values ignored). If
 *    they don't have one yet, we auto-create the row from their account name +
 *    email and link it via users.founder_id.
 *  - Admin / partner / investor look the founder up by the form's
 *    founder_email (creating a new row if needed). If no email is supplied
 *    the project ships unattached, matching legacy behaviour.
 */
export async function resolveFounderIdForCreate(
  user: { id: number; role: string; email: string; name?: string | null; founder_id?: number | null },
  data: { founder_email?: string; founder_name?: string },
  sql: any,
): Promise<number | null> {
  if (user.role === 'founder') {
    if (user.founder_id) return user.founder_id;
    const existing = await sql`SELECT id FROM founders WHERE email = ${user.email}`;
    let founderId: number;
    if (existing.length > 0) {
      founderId = existing[0].id;
    } else {
      // founders.email is UNIQUE — guard against the rare race where two
      // concurrent first-project creates from the same founder both pass the
      // SELECT above. The losing INSERT will throw; fall back to a re-SELECT.
      try {
        const [f] = await sql`INSERT INTO founders (name, email) VALUES (${user.name || 'Unknown'}, ${user.email}) RETURNING id`;
        founderId = f.id;
      } catch (e: any) {
        if (!/UNIQUE|constraint/i.test(e?.message || '')) throw e;
        const retry = await sql`SELECT id FROM founders WHERE email = ${user.email}`;
        if (retry.length === 0) throw e;
        founderId = retry[0].id;
      }
    }
    await sql`UPDATE users SET founder_id = ${founderId} WHERE id = ${user.id}`;
    return founderId;
  }
  if (!data.founder_email) return null;
  const existing = await sql`SELECT id FROM founders WHERE email = ${data.founder_email}`;
  if (existing.length > 0) return existing[0].id;
  const [f] = await sql`INSERT INTO founders (name, email) VALUES (${data.founder_name || 'Unknown'}, ${data.founder_email}) RETURNING id`;
  return f.id;
}

async function createProjectHandler(c: any) {
  const user = await requireAuth(c);
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  // Task #17 — name is required. Without this an empty form silently
  // creates a blank "" project that founders then can't filter / find.
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  if (!name) return c.json({ error: 'Project name is required' }, 400);
  const sql = getSQL(c.env);

  // D5366: creating a project in a company is a company write too. Resolve
  // the scope before creating a founder or project, so a refusal writes
  // nothing. A standalone project keeps D889 unchanged.
  let createCompanyId = await resolveActiveCompany(
    c.env, user as any, c.req.header(ACTIVE_COMPANY_HEADER));
  if (data && 'company_id' in data) {
    if (data.company_id === null) createCompanyId = null;
    else {
      const wanted = Number(data.company_id);
      const own = Number.isSafeInteger(wanted) && wanted > 0
        ? await c.env.DB.prepare(
          `SELECT cp.id FROM company_profiles cp
            WHERE cp.id = ? AND cp.archived_at IS NULL
              AND (? = 'admin' OR EXISTS (
                SELECT 1 FROM user_company_links l WHERE l.company_id = cp.id AND l.user_id = ?
              ))`,
        ).bind(wanted, user.role, user.id).first() as { id: number } | null
        : null;
      if (!own) { await sql.end(); return refuse(c, 404, { code: 'company_not_found', message: 'You do not belong to that company.' }); }
      createCompanyId = Number(own.id);
    }
  }
  if (createCompanyId != null) {
    // D5525: a project is created by any seat; only support and HQ without a seat are refused.
    const denial = await companyCreateDenial(c.env, { id: createCompanyId }, user, await isSupportSession(c));
    if (denial) { await sql.end(); return c.json(denialBody(denial), 403); }
  }

  // D1135 — free-tier project cap (1). Counts non-trashed projects owned by the
  // founder regardless of status. Bypass roles never hit the cap.
  //
  // We check BEFORE resolving founder_id: a founder whose users.founder_id is
  // still NULL may already own a `founders` row (e.g. created by an admin or
  // by a prior project flow that crashed). Counting only via user.founder_id
  // would let them bypass the cap on their first call. Resolve via email
  // first, then fall back to the linked column.
  if (holdsLicence(user, 'founder') && !userMeetsTier(user, 'growth')) {
    await ensureTierSchema(c.env);
    let founderRow: Array<{ id: number }> = [];
    if (user.founder_id) {
      founderRow = [{ id: user.founder_id }];
    } else if (user.email) {
      founderRow = await sql`SELECT id FROM founders WHERE email = ${user.email}`;
    }
    if (founderRow.length > 0) {
      const fid = founderRow[0].id;
      // `COUNT(*)`, not `COUNT(*)::int`. `::` is Postgres cast syntax and D1 is
      // SQLite, which rejects it outright with `unrecognized token: ":"`. This
      // threw for every free founder who already had a `founders` row —
      // anyone creating a second project, or a first one after onboarding had
      // registered them — so the core founder action returned a 500 instead of
      // either the project or the clean 402 the cap is supposed to raise.
      const existing = await sql`SELECT COUNT(*) AS n FROM projects WHERE founder_id = ${fid} AND deleted_at IS NULL`;
      const count = Number(existing?.[0]?.n ?? 0);
      if (count >= FREE_TIER_LIMITS.projects) {
        await sql.end();
        ensureTier(user, 'growth'); // throws 402 → frontend opens PaywallModal
      }
    }
  }

  const founderId = await resolveFounderIdForCreate(user as any, data, sql);

  // Company scoping. Migration 189 backfilled `company_id` onto the projects
  // that existed then; without this every project created SINCE has landed with
  // NULL, which reads as "visible under every company" — so the picker narrowed
  // while nothing new ever belonged to a company. A creator with no company
  // selected still records NULL, which is the honest answer rather than a guess
  // at their primary.
  // D1415: an optional slug, unique in the project's scope; else one made from the name.
  let projectSlug: string | null;
  if (data && data.slug !== undefined && data.slug !== null) {
    const s = checkSlug(data.slug);
    if (!s.ok) { await sql.end(); return refuse(c, 400, { code: s.code, message: s.code === 'slug_reserved' ? 'That word is used by the address itself. Choose another.' : 'A slug is 1 to 50 lower-case letters, digits and hyphens, and starts and ends with a letter or digit.' }); }
    if ((await slugHolder(c.env, 'project', s.slug, createCompanyId ?? null)) != null) {
      await sql.end();
      return refuse(c, 409, { code: 'slug_taken', message: 'Another project here holds that address. Choose another.' });
    }
    projectSlug = s.slug;
  } else {
    projectSlug = await generateSlug(c.env, 'project', name, createCompanyId ?? null);
  }

  const [project] = await sql`INSERT INTO projects (name, description, sector, stage, founder_id, company_id, slug, problem_statement, solution, why_now, tam, sam, cost_to_mvp, funding_needed, use_of_funds) VALUES (${name}, ${data.description || null}, ${data.sector || null}, ${data.stage || 'idea'}, ${founderId}, ${createCompanyId}, ${projectSlug}, ${data.problem_statement || null}, ${data.solution || null}, ${data.why_now || null}, ${data.tam === 0 ? 0 : data.tam || null}, ${data.sam === 0 ? 0 : data.sam || null}, ${data.cost_to_mvp || null}, ${data.funding_needed || null}, ${data.use_of_funds || null}) RETURNING *`;

  // D7705: a created venture records the figures actually stored, without client-supplied provenance.
  let marketFigures: { recorded: MarketFigureKey[] } | { recorded: null; reason: string };
  try {
    marketFigures = { recorded: await recordMarketFigures(c.env, {
      projectId: Number(project.id), before: {}, after: { tam: project.tam, sam: project.sam },
      provenance: { method: 'typed', source: null, stated: false }, setBy: Number(user.id),
    }) };
  } catch (e) {
    console.error('[projects:create] market_figures write failed', project.id, (e as Error).message);
    marketFigures = { recorded: null, reason: 'The figures were saved; where they came from was not.' };
  }

  await sql`INSERT INTO deals (project_id, status) VALUES (${project.id}, 'applied')`;
  await sql`INSERT INTO activity_logs (project_id, action, details) VALUES (${project.id}, 'project_created', ${`Project '${project.name}' submitted`})`;
  await sql.end();
  // Re-index for semantic search. Best-effort — failure is non-fatal.
  try { const { Jobs } = await import('../models/jobs'); await Jobs.enqueue(c.env, 'embed_entity', { type: 'project', id: project.id }); } catch {}

  // Task #2 — best-effort HubSpot company create. Resolve the founder's
  // user_id from `projects.founder_id` (NOT the acting user), so when an
  // admin or partner creates a project on behalf of a founder, the push
  // runs against the founder's HubSpot integration row, not the actor's.
  try {
    // `founders` has no user_id — the link runs the other way, through
    // `users.founder_id`. The old query threw on an unknown column, and this
    // `.first()` is unguarded, so the route 500'd rather than degrading.
    const ownerRow = await c.env.DB.prepare(
      'SELECT id AS user_id FROM users WHERE founder_id = ? LIMIT 1',
    ).bind(founderId).first();
    const owner = ownerRow as { user_id: number | null } | null;
    const ownerUserId = owner?.user_id ?? null;
    if (ownerUserId) {
      schedulePush({
        c, user: { id: ownerUserId } as User, providerKey: 'hubspot',
        payload: { project_id: project.id },
        eventType: 'auto_push:project_created',
      });
      // Task #4 — mirror to Salesforce when active.
      schedulePush({
        c, user: { id: ownerUserId } as User, providerKey: 'salesforce',
        payload: { project_id: project.id },
        eventType: 'auto_push:project_created',
      });
    }
  } catch (e) { console.warn('[projects] crm project-create hook failed', e); }

  return c.json({ ...project, market_figures: marketFigures }, 201);
}

projects.post('/', createProjectHandler);
projects.post('', createProjectHandler);

projects.post('/submit', async (c) => {
  const submitUser = await requireAuth(c);
  // D9189 (#9189): a body that is not a JSON object is refused here, before the
  // score checks, so `null` cannot reach them and come back as engine text.
  const data = await c.req.json().catch(() => undefined);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return c.json({ error: 'Send the intake as a JSON object.', code: 'invalid_body' }, 400);
  }

  // Epic 5: reject any client-supplied score / tier / breakdown BEFORE any
  // DB writes. The /submit path is wide-open intake; a malicious founder
  // could otherwise send a pre-built TIER_1 payload AND have a project row
  // created as a side effect even when the request is rejected.
  const { assertNoReservedFields, assertOfficialInputsComplete, MissingOfficialInputsError, ReservedFieldError, signScore, detectAnomalies, INTEGRITY_VERSION } =
    await import('../services/scoreIntegrity');
  try {
    assertNoReservedFields(data);
    assertOfficialInputsComplete(data);
  } catch (e) {
    if (e instanceof MissingOfficialInputsError) return c.json({ error: 'Complete all scoring inputs before submitting.', missing: e.missing, code: 'missing_official_inputs' }, 400);
    // D9189: only the score-integrity module's own sentence goes back; anything
    // else that threw is logged as a bounded classification and refused plainly.
    if (e instanceof ReservedFieldError) return c.json({ error: e.message, field: e.field, code: 'reserved_field' }, 400);
    reportPrivateError('refusal', e, 'intake_check_failed');
    return c.json({ error: 'The intake could not be checked. Nothing was saved.', code: 'intake_check_failed' }, 500);
  }

  for (const field of ['sam', 'funding_needed']) {
    const raw = data[field];
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) { data[field] = null; continue; }
    const value = Number(raw);
    if (!['number', 'string'].includes(typeof raw) || !Number.isFinite(value)) {
      return c.json({ error: 'Optional numeric inputs must be finite numbers.', field, code: 'invalid_numeric_input' }, 400);
    }
    data[field] = value;
  }

  // Task #2 — validate + canonicalize the structured Use-of-Funds allocation
  // before any DB writes (defense in depth; the intake UI also enforces this).
  const uof = normalizeUseOfFunds(data.use_of_funds);
  if (uof.error) return c.json({ error: uof.error, code: 'invalid_use_of_funds' }, 400);
  const useOfFunds = uof.value;

  const result = runFullScore(data);
  if (result.total_score == null || !result.breakdown) {
    return c.json({ error: 'Complete all scoring inputs before submitting.', missing: result.missing, code: 'missing_official_inputs' }, 400);
  }
  const b = result.breakdown;

  // D5366: decide the company boundary before the intake creates its founder
  // or project rows. A standalone intake is unchanged.
  const submitCompanyId = await resolveActiveCompany(
    c.env, submitUser as any, c.req.header(ACTIVE_COMPANY_HEADER));
  if (submitCompanyId != null) {
    // D5525: a project is created by any seat; only support and HQ without a seat are refused.
    const denial = await companyCreateDenial(c.env, { id: submitCompanyId }, submitUser, await isSupportSession(c));
    if (denial) return c.json(denialBody(denial), 403);
  }

  const sql = getSQL(c.env);

  const existingFounders = await sql`SELECT id FROM founders WHERE email = ${data.founder_email}`;
  let founderId: number;
  if (existingFounders.length > 0) {
    founderId = existingFounders[0].id;
  } else {
    const [f] = await sql`INSERT INTO founders (name, email) VALUES (${data.founder_name}, ${data.founder_email}) RETURNING id`;
    founderId = f.id;
  }

  const [project] = await sql`INSERT INTO projects (name, description, sector, stage, founder_id, company_id, problem_statement, solution, why_now, tam, sam, cost_to_mvp, funding_needed, use_of_funds) VALUES (${data.name}, ${data.description || null}, ${data.sector || null}, 'idea', ${founderId}, ${submitCompanyId}, ${data.problem_statement || null}, ${data.solution || null}, ${data.why_now || null}, ${data.tam ?? null}, ${data.sam ?? null}, ${data.cost_to_mvp ?? null}, ${data.funding_needed ?? null}, ${useOfFunds}) RETURNING *`;

  // D7705: a created venture records the figures actually stored, without client-supplied provenance.
  let marketFigures: { recorded: MarketFigureKey[] } | { recorded: null; reason: string };
  try {
    marketFigures = { recorded: await recordMarketFigures(c.env, {
      projectId: Number(project.id), before: {}, after: { tam: project.tam, sam: project.sam },
      provenance: { method: 'typed', source: null, stated: false }, setBy: Number(submitUser.id),
    }) };
  } catch (e) {
    console.error('[projects:submit] market_figures write failed', project.id, (e as Error).message);
    marketFigures = { recorded: null, reason: 'The figures were saved; where they came from was not.' };
  }

  // Snapshot the scoring inputs so the nightly audit + admin queue can
  // reproduce the math, and so anomaly detection can compare to history.
  // Keys MUST match `REQUIRED_OFFICIAL_INPUTS` in scoreIntegrity.ts so that
  // input_jump anomaly detection compares like-for-like fields across the
  // /submit and /scoring/score paths.
  const inputsSnapshot: Record<string, unknown> = {};
  for (const k of ['tam','sam','market_urgency','market_trend','team_expertise','team_execution','team_network','mvp_time_days','product_complexity','product_dependencies','cost_to_mvp','time_to_revenue_months','burn_risk','fit_alignment','fit_synergy','distribution_channels','distribution_virality']) {
    if (data[k] !== undefined) inputsSnapshot[k] = data[k];
  }
  const qualText = [data.problem_statement, data.solution, data.why_now, formatUseOfFundsText(useOfFunds), data.growth_signals]
    .filter(v => typeof v === 'string' && v.trim()).map(v => (v as string).trim().toLowerCase()).join('\n---\n') || null;
  const lockedUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);

  // Anomaly detection MUST run BEFORE the INSERT (same reason as
  // /scoring/score: detectAnomalies' "previous snapshot" lookup would
  // otherwise self-compare against the row we just wrote, swallowing
  // duplicate-text and input-jump signals on intake).
  const intakeFlags = await detectAnomalies(c.env, {
    projectId: project.id, totalScore: result.total_score, isSandbox: false,
    inputs: inputsSnapshot as Record<string, number>, qualitativeText: qualText || '',
  });
  if (result.total_score < 70) {
    intakeFlags.push({ type: 'low_score_review', detail: 'A low score requires a human decision; project status is unchanged.', severity: 'low' });
  }
  const intakeReview: 'auto_approved' | 'flagged' =
    intakeFlags.length > 0 ? 'flagged' : 'auto_approved';
  const intakeFlagsJson = intakeFlags.length > 0 ? JSON.stringify(intakeFlags) : null;

  const [snapshot] = await sql`
    INSERT INTO score_snapshots (
      project_id, total_score, tier,
      market_size, market_urgency, market_trend, market_total,
      team_expertise, team_execution, team_network, team_total,
      product_mvp_time, product_complexity, product_dependency, product_total,
      capital_cost_mvp, capital_time_revenue, capital_burn_traction, capital_total,
      fit_alignment, fit_synergy, fit_total,
      distribution_channels, distribution_virality, distribution_total,
      ai_adjustment, scored_by,
      is_sandbox, integrity_version, inputs_json, qualitative_text, locked_until,
      anomaly_flags, admin_review_status
    ) VALUES (
      ${project.id}, ${result.total_score}, ${result.tier},
      ${b.market.size}, ${b.market.urgency}, ${b.market.trend}, ${b.market.total},
      ${b.team.expertise}, ${b.team.execution}, ${b.team.network}, ${b.team.total},
      ${b.product.mvp_time}, ${b.product.complexity}, ${b.product.dependency}, ${b.product.total},
      ${b.capital.cost_mvp}, ${b.capital.time_revenue}, ${b.capital.burn_traction}, ${b.capital.total},
      ${b.fit.alignment}, ${b.fit.synergy}, ${b.fit.total},
      ${b.distribution.channels}, ${b.distribution.virality}, ${b.distribution.total},
      ${result.ai_adjustment}, 'auto',
      0, ${INTEGRITY_VERSION}, ${JSON.stringify(inputsSnapshot)}, ${qualText}, ${lockedUntil},
      ${intakeFlagsJson}, ${intakeReview}
    )
    RETURNING *
  `;
  const intakeHash = await signScore(c.env, project.id, result.total_score, snapshot.created_at, INTEGRITY_VERSION);
  await sql`UPDATE score_snapshots SET integrity_hash = ${intakeHash} WHERE id = ${snapshot.id}`;

  // D1254: intake records an application, never a score-driven promotion or rejection.
  const newStatus = project.status, dealStatus = 'applied', newStage = project.stage;
  try { const { Jobs } = await import('../models/jobs'); await Jobs.enqueue(c.env, 'embed_entity', { type: 'project', id: project.id }); } catch {}
  const [intakeDeal] = await sql`INSERT INTO deals (project_id, status) VALUES (${project.id}, ${dealStatus}) RETURNING id`;
  // D1242: intake's arrival is a stage event with no person behind it. The
  // events' CHECK allows `advance`, `pass` and `set`, so intake writes `set`
  // and its NULL actor is what tells it apart from a person's move.
  if (intakeDeal?.id != null) {
    await recordStageEvent(sql, {
      dealId: Number(intakeDeal.id), fromStage: null, fromStageChangedAt: null,
      toStage: dealStatus, kind: 'set', actorUserId: null,
    });
  }
  await sql`INSERT INTO activity_logs (project_id, action, details, actor) VALUES (${project.id}, 'auto_scored', ${JSON.stringify({ snapshot_id: snapshot.id, outcome: 'recorded', review: intakeReview })}, 'system')`;
  await sql.end();
  return c.json({
    project: { ...project, status: newStatus, stage: newStage },
    market_figures: marketFigures,
    score: { ...result, integrity_hash: intakeHash, integrity_version: INTEGRITY_VERSION, requires_admin_review: intakeReview === 'flagged', anomaly_flags: intakeFlags },
    auto_decision: { status: newStatus, stage: newStage, tier: result.tier, tier_label: result.tier_label, requires_admin_review: intakeReview === 'flagged' },
  });
});

projects.put('/:id', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const sql = getSQL(c.env);

  const rows = await sql`SELECT * FROM projects WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }

  // RBAC: admins can edit any project; founders can only edit their own; a
  // partner edits only as an accepted owner or co-founder member (D889).
  // Investor-only accounts are NOT editors (audit M2) — their project access is the read-only,
  // NDA-masked view in GET '/:id'. Letting an investor through here is a
  // write-IDOR (they could mutate any founder's project, incl. the
  // admin/partner-only stage/status/playbook_week fields below).
  const project = rows[0];
  const isPrivileged = user.role === 'admin';
  const isOwner = (holdsLicence(user, 'founder') || Number(user.spinout_lab_active ?? 0) === 1)
    && !!user.founder_id && project.founder_id === user.founder_id;
  // Task #1 — accepted co-founders may also edit project DATA. Advisors are
  // read-only (membership role 'advisor' is NOT granted write), and investors
  // are never editors. privilegedFields (stage/status/playbook_week) stay
  // admin-only via the `isPrivileged` gate further below (D889: not a partner's).
  let isCofounderEditor = false;
  if (!isPrivileged && !isOwner && !holdsOnlyLicence(user, 'investor')) {
    const memberRole = await getProjectMembershipRole(c.env, id, user.id);
    isCofounderEditor = memberRole === 'cofounder' || memberRole === 'owner';
  }
  if (!isPrivileged && !isOwner && !isCofounderEditor) {
    await sql.end();
    return c.json({ detail: 'Forbidden: you do not own this project' }, 403);
  }

  // Task #17 — parity with create: reject blank `name` on update so the
  // direct-API path can't whitewash an existing project's title.
  if (data.name !== undefined) {
    const nameTrimmed = typeof data.name === 'string' ? data.name.trim() : '';
    if (!nameTrimmed) { await sql.end(); return c.json({ error: 'Project name is required' }, 400); }
    data.name = nameTrimmed;
  }

  // Only admin/partner may change status, stage, or playbook week.
  // Task #2 — data_room_url + the NDA choice (D1102: data_room_nda_choice)
  // are owner-editable (founders manage their own deal-room link). Both are written by the
  // editor on Project detail AND by the Spin-Out deck's "Review the deal"
  // slide save-path so the project stays the single source of truth.
  await ensureProjectDataRoomColumns(c.env);
  await ensureProjectRevenueProofColumns(c.env);
  await ensureProjectProductDemoColumns(c.env);
  await ensureFounderCompanyColumn(c.env);
  // Task #2 — coerce structured revenue-proof fields: numbers must be
  // finite (or null to clear); paid_pilot_status is a closed enum; the
  // first_payment_date is stored as an ISO date string and trimmed.
  if (data.revenue !== undefined && data.revenue !== null && data.revenue !== '') {
    const n = Number(data.revenue);
    data.revenue = isFinite(n) && n >= 0 ? n : null;
  } else if (data.revenue === '' || data.revenue === null) {
    data.revenue = null;
  }
  if (data.mrr !== undefined && data.mrr !== null && data.mrr !== '') {
    const n = Number(data.mrr);
    data.mrr = isFinite(n) && n >= 0 ? n : null;
  } else if (data.mrr === '' || data.mrr === null) {
    data.mrr = null;
  }
  if (data.paying_customers !== undefined && data.paying_customers !== null && data.paying_customers !== '') {
    const n = Number(data.paying_customers);
    data.paying_customers = isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } else if (data.paying_customers === '' || data.paying_customers === null) {
    data.paying_customers = null;
  }
  if (data.first_payment_date !== undefined) {
    const s = data.first_payment_date == null ? '' : String(data.first_payment_date).trim();
    data.first_payment_date = s || null;
  }
  if (data.paid_pilot_status !== undefined) {
    const s = (data.paid_pilot_status == null ? '' : String(data.paid_pilot_status).trim().toLowerCase());
    const allowed = new Set(['paid', 'pilot_paid', 'pilot_signed', 'pre_revenue']);
    data.paid_pilot_status = allowed.has(s) ? s : null;
  }
  // Task #8 — validate + canonicalize the structured Use-of-Funds allocation
  // on update, mirroring the /submit intake path. Founders revise THE ASK
  // allocation from the deck-side editor; an invalid total is rejected and an
  // all-zero / empty allocation clears the field (stored NULL).
  if (data.use_of_funds !== undefined) {
    const uof = normalizeUseOfFunds(data.use_of_funds);
    if (uof.error) { await sql.end(); return c.json({ error: uof.error, code: 'invalid_use_of_funds' }, 400); }
    data.use_of_funds = uof.value;
  }
  // Use of Funds planning metadata (alert threshold, milestone costs, sync
  // timestamps) — owner-editable JSON blob next to the canonical allocation.
  if (data.use_of_funds_meta !== undefined) {
    await ensureProjectUofMetaColumn(c.env);
    const meta = normalizeUofMeta(data.use_of_funds_meta);
    if (meta.error) { await sql.end(); return c.json({ error: meta.error, code: 'invalid_use_of_funds_meta' }, 400); }
    data.use_of_funds_meta = meta.value;
  }
  // Spin-Out Lab Incorporate workspace state — owner-editable JSON blob
  // (entity decision/override, payment, docs, filing, uni-IP checklist).
  if (data.incorporation_meta !== undefined) {
    await ensureProjectIncMetaColumn(c.env);
    const meta = normalizeIncMeta(data.incorporation_meta);
    if (meta.error) { await sql.end(); return c.json({ error: meta.error, code: 'invalid_incorporation_meta' }, 400); }
    data.incorporation_meta = meta.value;
  }
  // Spin-Out Lab Co-founder Match decision — owner-editable JSON blob
  // (outcome advance/searching/solo, optional candidate uid, note, followups).
  if (data.cofounder_decision_meta !== undefined) {
    await ensureProjectCofounderDecisionColumn(c.env);
    const meta = normalizeCofounderDecisionMeta(data.cofounder_decision_meta);
    if (meta.error) { await sql.end(); return c.json({ error: meta.error, code: 'invalid_cofounder_decision_meta' }, 400); }
    data.cofounder_decision_meta = meta.value;
  }
  // D353 — the ICP definition. Normalised against the STORED row so version
  // and timestamps are the server's; a refusal carries our sentence.
  if (data.icp_definition_meta !== undefined) {
    await ensureProjectIcpDefinitionColumn(c.env);
    const meta = normalizeIcpDefinitionMeta(data.icp_definition_meta, (project as any).icp_definition_meta, new Date().toISOString());
    if (meta.error) { await sql.end(); return refuse(c, 400, { code: meta.error, message: meta.message || 'The ICP definition was not saved.' }); }
    data.icp_definition_meta = meta.value;
  }
  // Task #31 — Product demo source columns are owner-editable (founders
  // manage their own demo media on the project detail page). Trim URLs/text;
  // explicit '' / null clears the column.
  for (const k of ['product_demo_video_url', 'product_demo_live_url', 'product_demo_caption', 'product_demo_screenshot_url']) {
    if (data[k] !== undefined && data[k] !== null) {
      const s = String(data[k]).trim();
      data[k] = s || null;
    }
  }
  // Market-sizing invariants (mirrored in the dev FastAPI): TAM/SAM/SOM
  // non-negative when supplied; funnel nests (SAM ≤ TAM, SOM ≤ SAM) judged
  // against effective (incoming or stored) values. `som` exists since
  // migration 069 (deck autofill) and is founder-editable like tam/sam.
  for (const k of ['tam', 'sam', 'som']) {
    if (data[k] !== undefined && data[k] !== null && (!Number.isFinite(Number(data[k])) || Number(data[k]) < 0)) {
      await sql.end();
      return c.json({ error: 'invalid_market_sizing', detail: `${k} must be a non-negative number` }, 400);
    }
  }
  if (['tam', 'sam', 'som'].some((k) => data[k] !== undefined)) {
    const eff = (k: string) => (data[k] !== undefined ? data[k] : (project as any)[k]);
    const [tamV, samV, somV] = [eff('tam'), eff('sam'), eff('som')];
    if (tamV != null && samV != null && Number(samV) > Number(tamV)) {
      await sql.end();
      return c.json({ error: 'invalid_market_sizing', detail: 'SAM cannot exceed TAM' }, 400);
    }
    if (samV != null && somV != null && Number(somV) > Number(samV)) {
      await sql.end();
      return c.json({ error: 'invalid_market_sizing', detail: 'SOM cannot exceed SAM' }, 400);
    }
  }
  // D6011 (#6011): where the figures came from, checked before anything is written.
  let marketProvenance: MarketProvenance | null = null;
  if (MARKET_FIGURES.some((k) => data[k] !== undefined)) {
    try {
      marketProvenance = await resolveMarketProvenance(c.env, id, data.market_figure_source);
    } catch (e) {
      await sql.end();
      if (e instanceof MarketProvenanceError) return refuse(c, 400, { code: e.code, message: MARKET_PROVENANCE_REFUSALS[e.code] });
      throw e;
    }
  }
  const baseFields = ['name', 'description', 'sector', 'problem_statement', 'solution', 'why_now', 'tam', 'sam', 'som', 'users_count', 'revenue', 'growth_signals', 'cost_to_mvp', 'funding_needed', 'use_of_funds', 'use_of_funds_meta', 'incorporation_meta', 'cofounder_decision_meta', 'icp_definition_meta', 'data_room_url', 'data_room_nda_choice', 'data_room_nda_required', 'mrr', 'paying_customers', 'first_payment_date', 'paid_pilot_status', 'product_demo_video_url', 'product_demo_live_url', 'product_demo_caption', 'product_demo_screenshot_url', 'website'];
  // D1102 (#2982, migration 608): the NDA choice is `data_room_nda_choice`,
  // Yes or No and nothing else; it is mirrored into the old column for a
  // rolled-back Worker. The old key is no longer taken: a page that echoes
  // it unchanged would store an untouched default as a founder's No. There
  // is no clear back to unset (the owner's answer names none). Trim URL,
  // allow explicit null to clear it.
  delete data.data_room_nda_required;
  if (data.data_room_nda_choice !== undefined) {
    const choice = ndaChoiceInput(data.data_room_nda_choice);
    if (choice === undefined) {
      await sql.end();
      return c.json({ error: 'invalid_nda_choice', detail: 'Choose Yes or No for whether the data room needs an NDA.' }, 400);
    }
    data.data_room_nda_choice = choice;
    data.data_room_nda_required = choice;
  }
  // Task #66 — startup website URL: trim, allow null to clear, require
  // an http(s) scheme when present (mirrors the personal-website guard).
  if (data.website !== undefined && data.website !== null) {
    const w = String(data.website || '').trim();
    if (w && !/^https?:\/\//i.test(w)) {
      return c.json({ error: 'invalid_website', detail: 'website must start with http:// or https://' }, 400);
    }
    data.website = w || null;
  }
  if (data.data_room_url !== undefined && data.data_room_url !== null) {
    const u = String(data.data_room_url || '').trim();
    data.data_room_url = u || null;
  }
  const privilegedFields = ['stage', 'status', 'playbook_week'];
  const fields = isPrivileged ? [...baseFields, ...privilegedFields] : baseFields;
  const updates: string[] = [];
  const values: any[] = [];

  for (const f of fields) {
    if (data[f] !== undefined) { updates.push(`${f} = ?`); values.push(data[f]); }
  }
  if (updates.length > 0) {
    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    await sql.unsafe(`UPDATE projects SET ${updates.join(', ')} WHERE id = ?`, [...values, id]);
  }
  // D6011: one `market_figures` row per changed figure, after `projects` holds it. A
  // failure leaves the figure saved and reading "No source recorded", and says so.
  let marketFigures: { recorded: MarketFigureKey[] } | { recorded: null; reason: string } | undefined;
  if (marketProvenance) {
    try {
      const recorded = await recordMarketFigures(c.env, {
        projectId: id, before: project as Record<string, unknown>,
        after: { tam: data.tam, sam: data.sam, som: data.som }, provenance: marketProvenance, setBy: Number(user.id) || null,
      });
      marketFigures = { recorded };
      if (recorded.length && isPrivileged && !isOwner && !isCofounderEditor) {
        await logAdminAction(c.env, Number(user.id), String(user.email || ''), 'market_figures_set', { project_id: id, figures: recorded });
      }
    } catch (e) {
      console.error('[projects:put] market_figures write failed', id, (e as Error).message);
      marketFigures = { recorded: null, reason: 'The figures were saved; where they came from was not.' };
    }
  }
  // Task #1 — the editable founder company / affiliation lives on the
  // linked `founders` row (not `projects`). Owner + privileged editors may
  // set it; explicit '' clears it. Skipped silently when the project has
  // no linked founder.
  if (data.founder_company !== undefined && project.founder_id) {
    const company = data.founder_company == null
      ? null
      : String(data.founder_company).trim().slice(0, 200) || null;
    await sql.unsafe(`UPDATE founders SET company = ? WHERE id = ?`, [company, project.founder_id]);
  }
  const [updated] = await sql`SELECT * FROM projects WHERE id = ${id}`;
  let updatedFounder = null;
  if (updated?.founder_id) {
    const fr = await sql`SELECT * FROM founders WHERE id = ${updated.founder_id}`;
    if (fr.length > 0) updatedFounder = fr[0];
  }
  await sql.end();
  try { const { Jobs } = await import('../models/jobs'); await Jobs.enqueue(c.env, 'embed_entity', { type: 'project', id }); } catch {}
  return c.json({ ...updated, founder: updatedFounder, ...(marketFigures ? { market_figures: marketFigures } : {}) });
});

projects.delete('/:id', async (c) => {
  // Task #7 (AM) — DEFAULT path = SOFT-DELETE.
  //   * Founders may soft-delete their own project.
  //   * Admins may soft-delete any project, OR pass `?hard=true` to
  //     skip the trash and physically purge the row immediately. The
  //     hard path also lives at /api/admin/projects/:id/hard-delete
  //     (see routes/admin.ts) for a clearer audit trail.
  // Soft-deleted rows are invisible to every list endpoint (filter
  // `deleted_at IS NULL`) and are physically removed by the 30-day
  // sweep cron (see services/projectTrash.ts).
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const hard = c.req.query('hard') === 'true' || c.req.query('hard') === '1';
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, founder_id, deleted_at FROM projects WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }
  const project = rows[0];
  const isAdmin = user.role === 'admin';
  const isOwner = holdsLicence(user, 'founder') && !!user.founder_id && project.founder_id === user.founder_id;
  // D889 (#2438): an admin may delete any project; a founder only their own.
  // No other role deletes a venture, a partner or a member included.
  if (!isAdmin && !isOwner) {
    await sql.end();
    return c.json({ detail: 'Forbidden: you do not own this project' }, 403);
  }
  if (hard && !isAdmin) {
    // Hard-delete is irreversible → admin-only.
    await sql.end();
    return c.json({ detail: 'Forbidden: hard delete is admin-only' }, 403);
  }

  // D5454 part 7: a company's only live project is not deleted, by its owner or an admin. One already in the trash may go.
  if (!project.deleted_at && (await isLastProject(c.env, id))) {
    await sql.end();
    return refuse(c, 409, LAST_PROJECT);
  }

  if (hard) {
    // The service performs the explicit, atomic cascade and durable image purge.
    const { hardDeleteProject } = await import('../services/projectTrash');
    try {
      await hardDeleteProject(c.env, id, { companyKeepsOne: true });
    } catch (e) {
      await sql.end();
      if (await isLastProject(c.env, id)) return refuse(c, 409, LAST_PROJECT); // it became the last while this ran
      console.error('[projects:delete:hard] cascade failed for', id, (e as Error).message);
      return refuse(c, 409, { code: 'hard_delete_failed', message: 'The project could not be deleted permanently: other records still point at it. Nothing was removed.', raw: e });
    }
    try { const { Jobs } = await import('../models/jobs'); await Jobs.enqueue(c.env, 'embed_delete', { type: 'project', id }); } catch {}
    await sql.end();
    return c.json({ ok: true, hard: true });
  }

  // Soft-delete (idempotent). Re-deleting an already-trashed project is
  // a no-op so retried requests don't 404 the user.
  if (project.deleted_at) {
    await sql.end();
    return c.json({ ok: true, soft: true, already_trashed: true });
  }
  await sql.end();
  // The rule again inside the write, so two deletes at once cannot empty the company.
  const trashed = await c.env.DB.prepare(`UPDATE projects SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL AND ${COMPANY_KEEPS_ONE}`).bind(id).run();
  if (!trashed.meta.changes && (await isLastProject(c.env, id))) return refuse(c, 409, LAST_PROJECT);
  return c.json({ ok: true, soft: true });
});

// D1135, D9829 — ownership, plan space and the 30-day cutoff are checked in the write.
projects.post('/:id/restore', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id <= 0) {
    return refuse(c, 400, { code: 'invalid_project_id', message: 'Invalid project id.' });
  }
  const founderId = user.founder_id;
  const notFound = () => refuse(c, 404, { code: 'project_not_found', message: 'Project not found.' });
  if (!holdsLicence(user, 'founder') || !founderId) return notFound();

  const paid = userMeetsTier(user, 'growth');
  const result = await c.env.DB.prepare(
    `UPDATE projects SET deleted_at = NULL WHERE id = ? AND founder_id = ?
     AND julianday(deleted_at) > julianday('now', '-30 days')
     AND (? = 1 OR (SELECT COUNT(*) FROM projects p WHERE p.founder_id = ? AND p.deleted_at IS NULL) < ?)`,
  ).bind(id, founderId, paid ? 1 : 0, founderId, FREE_TIER_LIMITS.projects).run();
  if (result.meta.changes) return c.json({ ok: true });

  const row = await c.env.DB.prepare(
    `SELECT deleted_at,
            julianday(deleted_at) > julianday('now', '-30 days') AS inside_window,
            (SELECT COUNT(*) FROM projects p WHERE p.founder_id = ?1 AND p.deleted_at IS NULL) AS active_count
       FROM projects WHERE id = ?2 AND founder_id = ?1`,
  ).bind(founderId, id).first<{ deleted_at: string | null; inside_window: number | null; active_count: number }>();
  if (!row) return notFound();
  if (row.deleted_at === null) return c.json({ ok: true, already_restored: true });
  if (row.inside_window === 0) {
    return refuse(c, 409, { code: 'restore_expired', message: 'This venture passed the 30-day restore window.' });
  }
  if (row.inside_window === 1 && !paid && row.active_count >= FREE_TIER_LIMITS.projects) {
    return refuse(c, 409, { code: 'restore_plan_full', message: 'Your plan has no space to restore this venture.' });
  }
  return refuse(c, 409, { code: 'restore_unavailable', message: 'The venture could not be restored. Refresh the list and try again.' });
});

projects.post('/:id/advance-week', async (c) => {
  // D889 (#2438): no longer a partner's, on any venture. Admins pass requireRole.
  await requireRole(c, 'investor');
  const id = parseInt(c.req.param('id'));
  const sql = getSQL(c.env);
  const rows = await sql`SELECT * FROM projects WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }

  const order = ['week_1', 'week_2', 'week_3', 'week_4', 'complete'];
  const idx = order.indexOf(rows[0].playbook_week);
  if (idx >= 0 && idx < order.length - 1) {
    await sql`UPDATE projects SET playbook_week = ${order[idx + 1]}, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}`;
  }
  const [updated] = await sql`SELECT * FROM projects WHERE id = ${id}`;
  await sql.end();
  return c.json(updated);
});

// Task #41 — assemble the NEW 10-slide Spin-Out Demo Day deck. Prod is a
// Worker on D1, but the .pptx generator (frontend/src/decks/spinout/buildDeck.js)
// runs in the BROWSER (it needs pptxgenjs). So this endpoint returns the
// assembled DATA + NOTES + gaps[] as JSON and the browser renders/downloads
// the file via buildDeck(data, { notes, draft }). Gated by the SAME premium
// check as POST /api/decks/apply-method — a founder who can apply the
// axal_spinout_demoday template can always generate its deck — then the same
// owner RBAC as PUT /:id below.
// Paywall + RBAC + data-source resolution for every Spin-Out deck surface
// (generate, and the manual-override read/write below). Shared so the override
// routes cannot drift into a laxer rule than the generator they edit: an
// override IS deck content, and anyone who can rewrite the thesis on a deck can
// read the deck.
//
// Returns either the userId whose Lab data the deck sources from, or the exact
// error Response to send. Callers do `if ('error' in access) return access.error`.
async function resolveSpinoutDeckAccess(
  c: any,
  projectId: number,
  user: any,
): Promise<{ sourceUserId: number } | { error: any }> {
  // Premium gate — mirrors /api/decks/apply-method's 402 upgrade payload.
  try {
    ensureMethodAllowed(user, 'axal_spinout_demoday', PREMIUM_METHOD_IDS);
  } catch (_e) {
    return { error: c.json({
      error: 'paywall', code: 'PAYWALL_PREMIUM_METHOD',
      method_id: 'axal_spinout_demoday', required_tier: 'studio',
      message: 'The Spin-Out deck is part of the Raise + Grow plan. Upgrade to unlock.',
    }, 402) };
  }

  // Ownership + data-source resolution. The deck is sourced from the PROJECT
  // OWNER's Lab data: fillAxalSpinoutDemoDay() reads user-scoped rows (founder
  // profile, spinout_lab_milestones, advisor_answers, the project-null
  // cap-table fallback, and the team graph) keyed by userId. We MUST pass the
  // owner's user id, never the viewer's — otherwise a staff member generating
  // on behalf would bleed their own Lab data into a founder's deck.
  //   - Founder owns their project (founder_id match) → source = themselves.
  //   - Studio staff (admin/partner) may generate on a founder's behalf →
  //     source = the founder's user account, resolved from projects.founder_id
  //     (same pattern as GET /:id).
  //   - Investors and advisors are deliberately EXCLUDED here (tighter than the
  //     generic canAccessFounderResource bypass): investor project views are
  //     masked via maskFounderForInvestor, and a full demo-day deck would leak
  //     unmasked founder data.
  const sql = getSQL(c.env);
  let project: any;
  let ownerUserId: number | null = null;
  try {
    const rows = await sql`SELECT id, founder_id FROM projects WHERE id = ${projectId}`;
    if (rows.length === 0) return { error: c.json({ error: 'Project not found' }, 404) };
    project = rows[0];
    if (project.founder_id != null) {
      const owners = await sql`SELECT id FROM users WHERE founder_id = ${project.founder_id} ORDER BY id ASC LIMIT 1`;
      if (owners.length) ownerUserId = Number(owners[0].id);
    }
  } finally {
    await sql.end();
  }
  // D889 (#2438): a partner generates a deck only as an accepted owner or co-founder member.
  const isStaff = user.role === 'admin';
  const isOwner = (holdsLicence(user, 'founder') || Number(user.spinout_lab_active ?? 0) === 1)
    && !!user.founder_id && project.founder_id === user.founder_id;
  // Task #1 — accepted co-founders may also generate the deck (advisors are
  // read-only on data; investors/advisors stay excluded). The deck is ALWAYS
  // sourced from the OWNER's Lab data, never the co-founder's.
  let isCofounderMember = false;
  if (!isStaff && !isOwner && !holdsOnlyLicence(user, 'investor')) {
    const memberRole = await getProjectMembershipRole(c.env, projectId, user.id);
    isCofounderMember = memberRole === 'cofounder' || memberRole === 'owner';
  }
  if (!isStaff && !isOwner && !isCofounderMember) {
    return { error: c.json({ detail: "Forbidden: you cannot generate this project's deck" }, 403) };
  }
  // Founder generating their own deck sources from themselves (the verified
  // happy path); staff / co-founder generate sources from the resolved owner.
  const sourceUserId = isOwner ? Number(user.id) : ownerUserId;
  if (sourceUserId == null) {
    return { error: c.json({ error: 'This project has no founder account to source deck data from' }, 409) };
  }
  return { sourceUserId };
}

projects.post('/:projectId/spinout-deck', async (c) => {
  const user = await requireAuth(c);
  const projectId = parseInt(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ error: 'Invalid project id' }, 400);

  const access = await resolveSpinoutDeckAccess(c, projectId, user);
  if ('error' in access) return access.error;

  // Manual overrides sit ON TOP of the live assembly — precedence is
  // override > canonical module data > derived placeholder — so a deck edit
  // never has to rewrite the founder's Solution/Problem module to change a
  // sentence. With no stored overrides this is an identity transform.
  const base = await assembleSpinoutDeckData(c.env, access.sourceUserId, projectId);
  const stored = await loadSpinoutDeckOverrides(c.env, projectId);
  const bundle = applySpinoutOverrides(base, stored);
  // Pre-flight preview (?preview=1): the deck page shows the live gaps
  // checklist + draft/ready status BEFORE the founder exports, so missing
  // sections (interviews, market sizing, cap table, …) can be filled in
  // first. Same assembler/gaps as the export — we just skip shipping the
  // heavy DATA + NOTES payload back over the wire.
  if (c.req.query('preview') === '1') {
    return c.json({
      gaps: bundle.gaps,
      gap_sections: bundle.gapSections,
      draft: bundle.draft,
      program_day: bundle.programDay,
      overridden_keys: bundle.overriddenKeys,
    });
  }
  return c.json({
    data: bundle.data,
    notes: bundle.notes,
    gaps: bundle.gaps,
    // Which SLIDE each gap belongs to. The Pitch Deck Builder derives per-slide
    // readiness from this, not from counting entries in `fields` — `fields`
    // omits empty scalars, so a slide rendering template fallback content is
    // indistinguishable there from one the founder actually filled in.
    gap_sections: bundle.gapSections,
    draft: bundle.draft,
    program_day: bundle.programDay,
    fields: bundle.fields,
    overrides: bundle.overrides,
    overridden_keys: bundle.overriddenKeys,
  });
});

// Manual deck overrides — read.
//
// Returns the stored overrides plus the allowlist, so the editor can render a
// "Manual"/"Auto" state per field without hard-coding which fields are
// overridable in the frontend.
projects.get('/:projectId/spinout-deck/overrides', async (c) => {
  const user = await requireAuth(c);
  const projectId = parseInt(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ error: 'Invalid project id' }, 400);

  const access = await resolveSpinoutDeckAccess(c, projectId, user);
  if ('error' in access) return access.error;

  const overrides = await loadSpinoutDeckOverrides(c.env, projectId);
  return c.json({ overrides, overridable_keys: SPINOUT_OVERRIDABLE_KEYS });
});

// Manual deck overrides — write.
//
// Body: { overrides: { 'cover.thesis': '…' } }. A key sent with an empty string
// (or listed in `remove`) is DELETED — that is the "revert to my module data"
// path, and it is why the editor's revert button does not need a second route.
// Unknown keys are rejected with a 400 naming them rather than being dropped
// silently: a typo'd field would otherwise look like a save that did nothing.
projects.put('/:projectId/spinout-deck/overrides', async (c) => {
  const user = await requireAuth(c);
  const projectId = parseInt(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ error: 'Invalid project id' }, 400);

  const access = await resolveSpinoutDeckAccess(c, projectId, user);
  if ('error' in access) return access.error;

  let body: any = {};
  try { body = await c.req.json(); } catch { body = {}; }
  const raw = body?.overrides ?? body ?? {};
  const remove = Array.isArray(body?.remove) ? body.remove.map((k: unknown) => String(k)) : [];

  const { rejected } = sanitizeSpinoutOverrides(raw);
  if (rejected.length) {
    return c.json({
      error: 'Unknown or non-overridable deck fields',
      rejected,
      overridable_keys: SPINOUT_OVERRIDABLE_KEYS,
    }, 400);
  }

  const overrides = await saveSpinoutDeckOverrides(c.env, projectId, Number(user.id), raw, remove);
  return c.json({ overrides, overridable_keys: SPINOUT_OVERRIDABLE_KEYS });
});

// ===========================================================================
// Task #188 / #198 — the market-sizing assumptions behind TAM/SAM/SOM.
//
// `PUT /:id` saves the three RESULTS. These two routes save the reasoning, which
// `SpinoutLabMarketPage` has been holding in session state since it was written —
// its own comment asked for "a project_market_assumptions table that doesn't
// exist yet", and migration 247 is it. A page whose claim is that its figures are
// derived rather than invented was keeping the conclusion and dropping the
// derivation the moment the tab closed.
//
// The access rule is `PUT /:id`'s, deliberately: an assumption is project data,
// so whoever may edit the project's TAM may edit what produced it. Admins and
// partners anywhere, the owning founder, an accepted co-founder. Advisors read
// only and investors are never editors — the same write-IDOR audit M2 closed on
// `PUT /:id`, which would otherwise reopen here one route later.
// ===========================================================================

/**
 * May this caller write project data? The rule `PUT /:id` applies, in one place.
 *
 * Kept as a local helper rather than folded into `projectAccess`: `canAccessProject`
 * there answers a different and looser question (may they SEE it), and an
 * investor passes that one. Exported for `routes/market_sizing.ts` (D7704), so
 * the sizing versions are gated by this one rule and no copy of it. D7721:
 * `membership` is optional request-local facts for a batch of ventures
 * (`readMembershipFacts`); existing callers pass nothing and read as before.
 */
export async function canEditProjectData(
  env: Env, project: { id: number; founder_id: number | null }, user: User, membership?: MembershipFacts,
): Promise<boolean> {
  // D889 (#2438): only an admin bypasses membership; a partner edits as an accepted owner or co-founder.
  if (user.role === 'admin') return true;
  if (holdsOnlyLicence(user, 'investor')) return false;
  if ((holdsLicence(user, 'founder') || Number(user.spinout_lab_active ?? 0) === 1)
    && user.founder_id && project.founder_id === user.founder_id) return true;
  // D7721: a caller checking many ventures passes the facts it read once (readMembershipFacts).
  const memberRole = await membershipRoleFor(env, project.id, user.id, membership);
  return memberRole === 'cofounder' || memberRole === 'owner';
}

/** The project row both routes below need, or the response to send instead. */
async function loadProjectForAssumptions(
  c: Context<{ Bindings: Env }>, user: User,
): Promise<{ project: { id: number; founder_id: number | null } } | { error: Response }> {
  const id = parseInt(String(c.req.param('projectId') ?? ''), 10);
  if (!Number.isFinite(id)) return { error: c.json({ error: 'Invalid project id' }, 400) };
  const row = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?')
    .bind(id).first<{ id: number; founder_id: number | null }>();
  if (!row) return { error: c.json({ error: 'Project not found' }, 404) };
  if (!(await canEditProjectData(c.env, row, user))) {
    return { error: c.json({ detail: 'Forbidden: you do not own this project' }, 403) };
  }
  return { project: row };
}

projects.get('/:projectId/market-assumptions', async (c) => {
  const user = await requireAuth(c);
  const found = await loadProjectForAssumptions(c, user);
  if ('error' in found) return found.error;
  const assumptions = await loadAssumptions(c.env, found.project.id);

  // WHICH FIGURES EADWYN SUPPLIED, and only the ones that are still its figures.
  //
  // This is the read that keeps the market page's three provenance statements
  // true rather than merely uncontradicted. `filledColumns` compares each
  // provenance row against what the row HOLDS NOW, so a founder who typed over a
  // researched figure by hand owns it and the drawer stops marking it — a card
  // still reading "Eadwyn" over their number is the same lie pointed the other
  // way. Keyed back to the drawer's own field names, because the client should
  // not have to know the column map to read its own labels.
  const columnToKey = Object.fromEntries(
    Object.entries(ASSUMPTION_COLUMNS).map(([key, column]) => [column, key]),
  );
  const row = await c.env.DB.prepare(
    'SELECT * FROM project_market_assumptions WHERE project_id = ?',
  ).bind(found.project.id).first<Record<string, unknown>>().catch(() => null);
  const filled: Record<string, unknown> = {};
  if (row) {
    const fills = await fillsForRow(c.env, 'project_market_assumptions', Number(row.id));
    for (const [column, fill] of filledColumns(fills, row)) {
      const key = columnToKey[column];
      if (!key) continue;
      filled[key] = {
        fill_class: fill.fill_class,
        edited: fill.edited,
        model: fill.model,
        citation: fill.citation,
        proposed_value: fill.proposed_value,
        // D777 part 4: which run filled it and what that run cost (D762), so the
        // drawer can say so; null is "Not recorded", never a zero cost.
        run: fill.run,
        ai_proposal_id: fill.ai_proposal_id,
      };
    }
  }

  return c.json({
    assumptions,
    // The keys this store accepts, so the drawer cannot send a field the server
    // will reject and find out only from a 400.
    keys: ASSUMPTION_KEYS,
    filled,
  });
});

// A PATCH, not a replace: fields that are not sent are left alone. That is what
// lets a single cited fill write one population without blanking the eleven
// values the founder typed. An unknown key is rejected by name rather than
// dropped, because a save that silently ignored a field looks like one that
// worked.
projects.put('/:projectId/market-assumptions', async (c) => {
  const user = await requireAuth(c);
  const found = await loadProjectForAssumptions(c, user);
  if ('error' in found) return found.error;

  let body: any = {};
  try { body = await c.req.json(); } catch { body = {}; }
  const raw = body?.assumptions ?? body ?? {};

  // CHECKED BEFORE ANYTHING IS WRITTEN. Returning a 400 after the good fields
  // landed would be a response that contradicts what the request did — the caller
  // reads a rejection and the row has changed.
  const { rejected } = sanitizeAssumptions(raw);
  if (rejected.length) {
    return c.json({ error: 'Unknown market assumption fields', rejected, keys: ASSUMPTION_KEYS }, 400);
  }
  const { assumptions } = await saveAssumptions(c.env, found.project.id, raw, Number(user.id));
  return c.json({ assumptions, keys: ASSUMPTION_KEYS });
});

// ===========================================================================
// Task #1 — Spin-Out Teams Collaboration: member + invitation management.
//
// All routes here are mounted under /api/projects. Roster MANAGEMENT
// (add/invite/remove/revoke) is owner + admin/partner only; new founders are
// stage-gated (evaluateTeamGate). Accepted co-founders edit project DATA;
// advisors are read-only. Investors are never granted membership.
// ===========================================================================

const MEMBER_ROLES = new Set(['cofounder', 'advisor']);
function sanitizeMemberRole(raw: any): 'cofounder' | 'advisor' {
  const r = String(raw || '').trim().toLowerCase();
  return MEMBER_ROLES.has(r) ? (r as 'cofounder' | 'advisor') : 'cofounder';
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function resolveOwnerUserId(env: Env, project: { id: number; founder_id: number | null }): Promise<number | null> {
  if (project.founder_id == null) return null;
  const sql = getSQL(env);
  try {
    const rows = await sql`SELECT id FROM users WHERE founder_id = ${project.founder_id} ORDER BY id ASC LIMIT 1`;
    return rows.length ? Number(rows[0].id) : null;
  } finally {
    await sql.end();
  }
}

// Mirror the founder_id owner as an `owner` member row so the roster is
// complete. Idempotent — re-runs just re-assert role='owner'.
async function seedOwnerMember(env: Env, project: { id: number; founder_id: number | null }): Promise<number | null> {
  const ownerId = await resolveOwnerUserId(env, project);
  if (ownerId == null) return null;
  await ensureProjectMembershipSchema(env);
  const sql = getSQL(env);
  try {
    await sql`INSERT INTO project_members (project_id, user_id, role, status, source, accepted_at)
      VALUES (${project.id}, ${ownerId}, 'owner', 'accepted', 'owner_seed', datetime('now'))
      ON CONFLICT(project_id, user_id) DO UPDATE SET role='owner', status='accepted', removed_at=NULL, updated_at=datetime('now')`;
  } finally {
    await sql.end();
  }
  return ownerId;
}

// GET /api/projects/:id/members — roster + (managers only) pending invitations
// + the stage gate. Accepted members may view; only managers get can_manage.
projects.get('/:id/members', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'Invalid project id' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, founder_id, company_id FROM projects WHERE id = ${id} AND deleted_at IS NULL`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }
  const project = rows[0];
  await sql.end();

  const companyDenial = project.company_id == null
    ? null
    : await companyWriteDenial(c.env, { id: Number(project.company_id) }, user, await isSupportSession(c));
  const manager = !user.support_session && companyDenial == null
    && (project.company_id != null || isProjectManager(user, project));
  let canView = manager;
  if (!canView && !holdsOnlyLicence(user, 'investor')) {
    canView = await canAccessProject(c.env, user, project, { write: false });
  }
  if (!canView) return c.json({ detail: 'Forbidden: you do not have access to this project' }, 403);

  await seedOwnerMember(c.env, project);

  const sql2 = getSQL(c.env);
  try {
    const rosterRows = await sql2`SELECT pm.id, pm.user_id, pm.role, pm.source, pm.accepted_at, pm.created_at,
        u.uid, u.name, u.email, u.role AS account_role
      FROM project_members pm JOIN users u ON u.id = pm.user_id
      WHERE pm.project_id = ${id} AND pm.status = 'accepted'
      ORDER BY CASE pm.role WHEN 'owner' THEN 0 WHEN 'cofounder' THEN 1 ELSE 2 END, pm.created_at ASC`;
    // #3841: never another member's email (the canvas: "Never show another member's email"). Your own row keeps it.
    const members = rosterRows.map(({ email, ...m }: any) => (Number(m.user_id) === Number(user.id) ? { ...m, email } : m));
    let invitations: any[] = [];
    if (manager) {
      invitations = await sql2`SELECT id, role, status, source, invitee_email, invitee_user_id, expires_at, created_at
        FROM project_member_invitations
        WHERE project_id = ${id} AND status = 'pending'
        ORDER BY created_at DESC`;
    }
    const gate = evaluateTeamGate(user as any);
    // Caller's effective edit rights, so the UI can show "Edit Project" to
    // project-data editors. Roster authority does not grant project-data access.
    const myRole = await getProjectMembershipRole(c.env, id, user.id);
    const canEdit = !user.support_session && companyDenial == null
      && (isProjectManager(user, project) || myRole === 'owner' || myRole === 'cofounder');
    return c.json({
      members,
      invitations,
      can_manage: manager,
      can_edit: canEdit,
      write_reason: companyDenial?.reason ?? null,
      my_role: myRole,
      locked: manager ? gate.locked : false,
      gate_reason: manager ? gate.reason : null,
      unlock_week: gate.unlock_week,
    });
  } finally {
    await sql2.end();
  }
});

// Shared manager + stage-gate guard for mutation routes. Returns the project
// row (id, founder_id) on success, or a Response to short-circuit.
async function requireRosterManager(c: any, user: any, projectId: number): Promise<{ project: any } | { res: Response }> {
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, founder_id, company_id FROM projects WHERE id = ${projectId} AND deleted_at IS NULL`;
  await sql.end();
  if (rows.length === 0) return { res: c.json({ error: 'Project not found' }, 404) };
  const project = rows[0];
  if (project.company_id != null) {
    const denial = await companyWriteDenial(c.env, { id: project.company_id }, user, !!user.support_session);
    if (denial) return { res: c.json(denialBody(denial), 403) };
  }
  if (user.support_session || (project.company_id == null && !isProjectManager(user, project))) {
    return { res: c.json({ detail: 'Forbidden: only project managers can manage the team' }, 403) };
  }
  const gate = evaluateTeamGate(user as any);
  if (gate.locked) {
    return { res: c.json({ detail: gate.reason, code: 'team_locked', unlock_week: gate.unlock_week }, 403) };
  }
  return { project };
}

// POST /api/projects/:id/members — direct add (mode: user_id | cofounder_match).
projects.post('/:id/members', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'Invalid project id' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const guard = await requireRosterManager(c, user, id);
  if ('res' in guard) return guard.res;
  const project = guard.project;

  const body = await c.req.json().catch(() => ({}));
  const mode = String(body.mode || 'user_id').trim();
  const role = sanitizeMemberRole(body.role);

  const sql = getSQL(c.env);
  try {
    let targetUserId: number | null = null;
    let connectionId: number | null = null;

    if (mode === 'cofounder_match') {
      const ownerUserId = await resolveOwnerUserId(c.env, project);
      if (ownerUserId == null) return c.json({ detail: 'Project has no founder account' }, 409);
      const connUid = String(body.connection_uid || '').trim();
      if (!connUid) return c.json({ detail: 'connection_uid is required' }, 400);
      const conns = await sql`SELECT id, user_a_id, user_b_id, status FROM cofounder_connections WHERE uid = ${connUid} LIMIT 1`;
      if (conns.length === 0) return c.json({ detail: 'Connection not found' }, 404);
      const conn = conns[0];
      if (conn.status !== 'active') return c.json({ detail: 'Connection must be active (NDA signed by both sides)' }, 400);
      if (conn.user_a_id !== ownerUserId && conn.user_b_id !== ownerUserId) {
        return c.json({ detail: 'This connection does not belong to the project owner' }, 403);
      }
      targetUserId = conn.user_a_id === ownerUserId ? Number(conn.user_b_id) : Number(conn.user_a_id);
      connectionId = Number(conn.id);
    } else {
      // mode user_id — accept numeric id or public uid.
      if (body.user_id != null && Number.isFinite(Number(body.user_id))) {
        const r = await sql`SELECT id FROM users WHERE id = ${Number(body.user_id)} LIMIT 1`;
        if (r.length) targetUserId = Number(r[0].id);
      } else if (body.user_uid) {
        const r = await sql`SELECT id FROM users WHERE uid = ${String(body.user_uid)} LIMIT 1`;
        if (r.length) targetUserId = Number(r[0].id);
      } else {
        return c.json({ detail: 'user_id or user_uid is required' }, 400);
      }
    }

    if (targetUserId == null) return c.json({ detail: 'User not found' }, 404);

    const trows = await sql`SELECT id, role, is_active, founder_id FROM users WHERE id = ${targetUserId} LIMIT 1`;
    if (trows.length === 0 || !trows[0].is_active) return c.json({ detail: 'User not found' }, 404);
    const target = trows[0];
    if (holdsOnlyLicence({ ...target, licences: await heldLicences(c.env.DB, target) }, 'investor')) return c.json({ detail: 'Investors cannot be added as project members' }, 400);
    // Already the owner? Nothing to add.
    if (project.founder_id != null && Number(target.founder_id) === Number(project.founder_id)) {
      return c.json({ detail: 'This user already owns the project' }, 409);
    }

    // Audit invitation row (accepted immediately for direct add).
    const [inv] = await sql`INSERT INTO project_member_invitations
        (project_id, role, status, source, invitee_user_id, cofounder_connection_id, invited_by_user_id, accepted_by_user_id, accepted_at)
      VALUES (${id}, ${role}, 'accepted', ${mode}, ${targetUserId}, ${connectionId}, ${user.id}, ${targetUserId}, datetime('now'))
      RETURNING id`;

    // D1137: the seat and its membership event, in one batch.
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO project_members
          (project_id, user_id, role, status, source, invitation_id, cofounder_connection_id, added_by_user_id, accepted_at)
        VALUES (?, ?, ?, 'accepted', ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(project_id, user_id) DO UPDATE SET
          role=excluded.role, status='accepted', source=excluded.source,
          invitation_id=excluded.invitation_id, cofounder_connection_id=excluded.cofounder_connection_id,
          accepted_at=datetime('now'), removed_at=NULL, updated_at=datetime('now')`)
        .bind(id, targetUserId, role, mode, inv.id, connectionId, user.id),
      membershipEvent(c.env, { kind: 'seat_add', projectId: id, actorUserId: user.id, targetUserId, after: { role } }),
    ]);

    return c.json({ ok: true, user_id: targetUserId, role });
  } finally {
    await sql.end();
  }
});

// POST /api/projects/:id/invitations — tokenized invite (mode: email | link).
projects.post('/:id/invitations', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'Invalid project id' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const guard = await requireRosterManager(c, user, id);
  if ('res' in guard) return guard.res;

  const body = await c.req.json().catch(() => ({}));
  const mode = String(body.mode || 'link').trim();
  const role = sanitizeMemberRole(body.role);
  let inviteeEmail: string | null = null;
  if (mode === 'email') {
    inviteeEmail = normalizeEmail(body.email);
    if (!inviteeEmail || !isValidEmail(inviteeEmail)) return c.json({ detail: 'A valid email is required' }, 400);
  }
  if (mode === 'account') return inviteAccount(c, user, guard.project, role, body.user_uid);

  const token = generateToken();
  const tokenHash = await hashInviteToken(token);
  const sql = getSQL(c.env);
  try {
    // D1135: reserve each email atomically before sending. Pending duplicates
    // cannot send again, and both an inviter and a project have an hourly cap.
    const [inv] = mode === 'email'
      ? await sql`INSERT INTO project_member_invitations
          (project_id, role, status, source, invitee_email, token_hash, invited_by_user_id, expires_at)
        SELECT ${id}, ${role}, 'pending', 'email', ${inviteeEmail}, ${tokenHash}, ${user.id}, datetime('now','+14 days')
        WHERE NOT EXISTS (SELECT 1 FROM project_member_invitations
          WHERE project_id = ${id} AND invitee_email = ${inviteeEmail} AND status = 'pending' AND julianday(expires_at) > julianday('now'))
        AND (SELECT COUNT(*) FROM project_member_invitations WHERE invited_by_user_id = ${user.id}
          AND source = 'email' AND julianday(created_at) > julianday('now','-1 hour')) < 10
        AND (SELECT COUNT(*) FROM project_member_invitations WHERE project_id = ${id}
          AND source = 'email' AND julianday(created_at) > julianday('now','-1 hour')) < 20
        RETURNING id, role, status, source, invitee_email, expires_at, created_at`
      : await sql`INSERT INTO project_member_invitations
          (project_id, role, status, source, invitee_email, token_hash, invited_by_user_id, expires_at)
        VALUES (${id}, ${role}, 'pending', ${mode}, ${inviteeEmail}, ${tokenHash}, ${user.id}, datetime('now','+14 days'))
        RETURNING id, role, status, source, invitee_email, expires_at, created_at`;
    if (!inv) {
      const pending = await c.env.DB.prepare(
        `SELECT id FROM project_member_invitations WHERE project_id = ? AND invitee_email = ?
         AND status = 'pending' AND julianday(expires_at) > julianday('now') LIMIT 1`
      ).bind(id, inviteeEmail).first();
      if (pending) return c.json({ code: 'already_pending', detail: 'An invitation to that address is already pending.' }, 409);
      return c.json({ code: 'invitation_rate_limited', detail: 'The invitation limit has been reached. Try again in an hour.' }, 429);
    }
    let emailSent: boolean | null = null;
    if (mode === 'email' && inviteeEmail) {
      const { sendNotificationEmail } = await import('../services/email');
      const base = String((c.env as any).PUBLIC_BASE_URL || (c.env as any).APP_URL || 'https://axal.vc').replace(/\/+$/, '');
      const link = `${base}/projects/invitations/accept?token=${encodeURIComponent(token)}`;
      emailSent = await sendNotificationEmail(c.env, inviteeEmail, 'Your StudioOS project invitation',
        `You have been invited to a StudioOS project. Accept here: ${link}\nThis invitation expires in 14 days and works only for this email address.`);
    }
    return c.json({
      invitation: inv,
      email_sent: emailSent,
      token, // returned ONCE — only the hash is persisted.
      accept_path: `/projects/invitations/accept?token=${token}`,
    });
  } finally {
    await sql.end();
  }
});

/**
 * #3841: invite an existing account by name, without its email. The invitee
 * must be reachable from the caller (a shared company or an accepted
 * connection, `services/peopleReach.ts`). The invitation names the account
 * (`invitee_user_id`, source `account`), carries no token and is answered from
 * the invitee's Account › Invitations. The inviter's answer never holds the
 * invitee's email.
 */
async function inviteAccount(c: any, user: User, project: { id: number; founder_id: number | null }, role: string, userUid: unknown) {
  const uid = typeof userUid === 'string' ? userUid.trim() : '';
  if (!/^[a-f0-9-]{1,64}$/i.test(uid)) return refuse(c, 404, { code: 'account_not_found', message: 'There is no such account.' });
  const exists = await c.env.DB.prepare('SELECT id, role, founder_id FROM users WHERE uid = ? AND is_active = 1')
    .bind(uid).first() as { id: number; role: string; founder_id: number | null } | null;
  if (!exists) return refuse(c, 404, { code: 'account_not_found', message: 'There is no such account.' });
  const { reachableAccount } = await import('../services/peopleReach');
  const reach = await reachableAccount(c.env, user.id, uid);
  if (!reach) return refuse(c, 403, { code: 'not_reachable', message: 'You can invite people you share a company or a connection with.' });
  if (holdsOnlyLicence({ ...exists, licences: await heldLicences(c.env.DB, exists) }, 'investor')) return refuse(c, 400, { code: 'investor', message: 'Investors cannot be added as project members.' });
  const member = await c.env.DB.prepare(`SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND status = 'accepted'`)
    .bind(project.id, reach.id).first();
  const owner = project.founder_id != null && exists.founder_id != null && Number(exists.founder_id) === Number(project.founder_id);
  if (member || owner) return refuse(c, 409, { code: 'already_member', message: 'They are already on this team.' });
  const inv = await c.env.DB.prepare(
    `INSERT INTO project_member_invitations (project_id, role, status, source, invitee_user_id, invited_by_user_id, expires_at)
     SELECT ?, ?, 'pending', 'account', ?, ?, datetime('now','+14 days')
      WHERE NOT EXISTS (SELECT 1 FROM project_member_invitations WHERE project_id = ? AND invitee_user_id = ?
        AND status = 'pending' AND (expires_at IS NULL OR julianday(expires_at) > julianday('now')))
     RETURNING id, role, status, source, expires_at, created_at`,
  ).bind(project.id, role, reach.id, user.id, project.id, reach.id).first();
  if (!inv) return refuse(c, 409, { code: 'already_pending', message: 'An invitation to them is already pending.' });
  return c.json({ invitation: { ...inv, invitee: reach.person }, email_sent: null });
}

// POST /api/projects/:id/invitations/:invId/resend — #3841: a new token and a
// new 14-day expiry; the old token fails at accept. The email goes again for an
// email invitation. The project's manager only.
projects.post('/:id/invitations/:invId/resend', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const invId = parseInt(c.req.param('invId'));
  if (!Number.isFinite(id) || !Number.isFinite(invId)) return c.json({ error: 'Invalid id' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const project = await c.env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(id).first<{ id: number; founder_id: number | null; company_id: number | null }>();
  if (!project) return refuse(c, 404, { code: 'not_found', message: 'There is no such invitation.' });
  if (project.company_id != null) {
    const denial = await companyWriteDenial(c.env, { id: project.company_id }, user, !!user.support_session);
    if (denial) return c.json(denialBody(denial), 403);
  }
  if (user.support_session || (project.company_id == null && !isProjectManager(user, project))) return refuse(c, 403, { code: 'not_manager', message: 'Only the project’s managers can manage the team.' });
  const inv = await c.env.DB.prepare('SELECT id, status, source, invitee_email FROM project_member_invitations WHERE id = ? AND project_id = ?')
    .bind(invId, id).first() as { id: number; status: string; source: string | null; invitee_email: string | null } | null;
  if (!inv) return refuse(c, 404, { code: 'not_found', message: 'There is no such invitation.' });
  if (inv.status !== 'pending') return refuse(c, 409, { code: 'not_pending', message: 'This invitation was already answered or revoked.' });
  const token = generateToken();
  const tokenHash = await hashInviteToken(token);
  const row = await c.env.DB.prepare(
    `UPDATE project_member_invitations SET token_hash = ?, expires_at = datetime('now','+14 days'), updated_at = datetime('now')
      WHERE id = ? AND status = 'pending' RETURNING id, status, source, expires_at`,
  ).bind(tokenHash, inv.id).first() as { id: number; status: string; source: string | null; expires_at: string } | null;
  if (!row) return refuse(c, 409, { code: 'not_pending', message: 'This invitation was already answered or revoked.' });
  let emailSent: boolean | null = null;
  if (row.source === 'email' && inv.invitee_email) {
    const { sendNotificationEmail } = await import('../services/email');
    const base = String((c.env as any).PUBLIC_BASE_URL || (c.env as any).APP_URL || 'https://axal.vc').replace(/\/+$/, '');
    const link = `${base}/projects/invitations/accept?token=${encodeURIComponent(token)}`;
    emailSent = await sendNotificationEmail(c.env, inv.invitee_email, 'Your StudioOS project invitation',
      `You have been invited to a StudioOS project. Accept here: ${link}\nThis invitation expires in 14 days and works only for this email address.`);
  }
  return c.json({
    invitation: { ...row, email_sent: emailSent },
    // A link invitation's new link, returned ONCE (only the hash is stored), as the create route does.
    ...(row.source === 'link' ? { token, accept_path: `/projects/invitations/accept?token=${token}` } : {}),
  });
});

// POST /api/projects/:id/invitations/:invId/revoke
projects.post('/:id/invitations/:invId/revoke', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const invId = parseInt(c.req.param('invId'));
  if (!Number.isFinite(id) || !Number.isFinite(invId)) return c.json({ error: 'Invalid id' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const guard = await requireRosterManager(c, user, id);
  if ('res' in guard) return guard.res;
  const sql = getSQL(c.env);
  try {
    await sql`UPDATE project_member_invitations SET status='revoked', updated_at=datetime('now')
      WHERE id = ${invId} AND project_id = ${id} AND status='pending'`;
    return c.json({ ok: true });
  } finally {
    await sql.end();
  }
});

// DELETE /api/projects/:id/members/:userId — remove a member (never the owner).
projects.delete('/:id/members/:userId', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const memberUserId = parseInt(c.req.param('userId'));
  if (!Number.isFinite(id) || !Number.isFinite(memberUserId)) return c.json({ error: 'Invalid id' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const guard = await requireRosterManager(c, user, id);
  if ('res' in guard) return guard.res;
  const project = guard.project;
  const sql = getSQL(c.env);
  try {
    const ownerUserId = await resolveOwnerUserId(c.env, project);
    if (ownerUserId != null && memberUserId === ownerUserId) {
      return c.json({ detail: 'The project owner cannot be removed' }, 400);
    }
    const seat = await sql`SELECT role FROM project_members WHERE project_id = ${id} AND user_id = ${memberUserId} AND status = 'accepted' AND role <> 'owner' LIMIT 1`;
    // D1137: the removal, the pending invitations it cancels and its
    // membership event (when there was a seat to remove), in one batch.
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE project_members SET status='removed', removed_at=datetime('now'), updated_at=datetime('now')
        WHERE project_id = ? AND user_id = ? AND role <> 'owner'`).bind(id, memberUserId),
      // Cancel any still-pending invitations for that user.
      c.env.DB.prepare(`UPDATE project_member_invitations SET status='revoked', updated_at=datetime('now')
        WHERE project_id = ? AND invitee_user_id = ? AND status='pending'`).bind(id, memberUserId),
      ...(seat.length ? [membershipEvent(c.env, { kind: 'seat_remove', projectId: id, actorUserId: user.id, targetUserId: memberUserId, before: { role: seat[0].role } })] : []),
      // D1614 W8 (#3994): their open Work on this project waits for an editor to reassign it. Never auto-reassigned.
      ...(seat.length ? seatEndStatements(c.env, id, memberUserId, user.id) : []),
    ]);
    return c.json({ ok: true });
  } finally {
    await sql.end();
  }
});

// POST /api/projects/invitations/accept — bind a tokenized invite to the
// authed user. Static path; registered after the parametric routes above but
// Hono matches the literal segment first.
projects.post('/invitations/accept', async (c) => {
  const user = await requireAuth(c);
  if (holdsOnlyLicence(user, 'investor')) return c.json({ detail: 'Investors cannot join projects as members' }, 403);
  const body = await c.req.json().catch(() => ({}));
  const token = String(body.token || '').trim();
  if (!token) return c.json({ detail: 'token is required' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const tokenHash = await hashInviteToken(token);
  const sql = getSQL(c.env);
  try {
    const invs = await sql`SELECT * FROM project_member_invitations WHERE token_hash = ${tokenHash} LIMIT 1`;
    if (invs.length === 0) return c.json({ detail: 'Invitation not found' }, 404);
    const inv = invs[0];
    if (inv.status !== 'pending') return c.json({ detail: 'This invitation is no longer valid', code: inv.status }, 410);
    const prows = await sql`SELECT id, founder_id, company_id FROM projects WHERE id = ${inv.project_id} AND deleted_at IS NULL`;
    if (prows.length === 0) return c.json({ detail: 'Project no longer exists' }, 404);
    const project = prows[0];
    if (project.company_id != null) {
      const denial = await companyWriteDenial(c.env, { id: Number(project.company_id) }, user, await isSupportSession(c));
      if (denial) return c.json(denialBody(denial), 403);
    }
    // Expiry check (datetime() string comparison — both sides same format).
    const exp = await sql`SELECT CASE WHEN ${inv.expires_at} IS NOT NULL AND ${inv.expires_at} < datetime('now') THEN 1 ELSE 0 END AS expired`;
    if (exp.length && Number(exp[0].expired) === 1) {
      await sql`UPDATE project_member_invitations SET status='expired', updated_at=datetime('now') WHERE id = ${inv.id}`;
      return c.json({ detail: 'This invitation has expired', code: 'expired' }, 410);
    }
    // Binding: a user-scoped invite must match the authed user; an email
    // invite must match the authed user's email; a bare link binds to anyone.
    if (inv.invitee_user_id != null && Number(inv.invitee_user_id) !== Number(user.id)) {
      return c.json({ detail: 'This invitation was issued to a different account' }, 403);
    }
    if (inv.invitee_email != null && normalizeEmail(user.email) !== normalizeEmail(inv.invitee_email)) {
      return c.json({ detail: 'This invitation was issued to a different email address' }, 403);
    }

    // Owner accepting their own invite is a no-op (they already own it).
    if (project.founder_id != null && !!user.founder_id && Number(user.founder_id) === Number(project.founder_id)) {
      await sql`UPDATE project_member_invitations SET status='accepted', accepted_by_user_id=${user.id}, accepted_at=datetime('now'), updated_at=datetime('now') WHERE id = ${inv.id}`;
      return c.json({ ok: true, project_id: project.id, role: 'owner', already_owner: true });
    }

    await seedOwnerMember(c.env, project);
    const role = sanitizeMemberRole(inv.role);
    // D1137: the seat, the accepted invitation and the membership event, in one batch.
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO project_members
          (project_id, user_id, role, status, source, invitation_id, cofounder_connection_id, added_by_user_id, accepted_at)
        VALUES (?, ?, ?, 'accepted', ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(project_id, user_id) DO UPDATE SET
          role=excluded.role, status='accepted', source=excluded.source,
          invitation_id=excluded.invitation_id, accepted_at=datetime('now'), removed_at=NULL, updated_at=datetime('now')`)
        .bind(project.id, user.id, role, inv.source ?? null, inv.id, inv.cofounder_connection_id ?? null, inv.invited_by_user_id ?? null),
      c.env.DB.prepare(`UPDATE project_member_invitations SET status='accepted', invitee_user_id=COALESCE(invitee_user_id, ?), accepted_by_user_id=?, accepted_at=datetime('now'), updated_at=datetime('now') WHERE id = ?`)
        .bind(user.id, user.id, inv.id),
      membershipEvent(c.env, { kind: 'seat_add', projectId: Number(project.id), actorUserId: user.id, targetUserId: user.id, after: { role } }),
    ]);
    return c.json({ ok: true, project_id: project.id, role });
  } finally {
    await sql.end();
  }
});

export default projects;
