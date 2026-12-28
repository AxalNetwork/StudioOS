import { holdsLicence } from '../services/accountLicences';
/**
 * T11 — Financial Model Builder (port of backend/app/api/routes/financials.py).
 *
 * Endpoints (mounted at /api/financials in index.ts):
 *   GET    /:projectId               — fetch model (or default scaffold), with the caller's `capabilities` (D5074 part 6)
 *   PUT    /:projectId               — upsert assumptions + recompute
 *   POST   /:projectId/recompute     — recompute from stored assumptions
 *   GET    /:projectId/export.csv    — the model as CSV (D10554)
 *   GET    /:projectId/export/preview  — what that CSV holds, before it is downloaded (D10628)
 *   GET    /:projectId/export/download?preview= — the CSV and its manifest, refused if the preview is out of date (D10628)
 *   GET    /:projectId/export.xlsx   — 308 to export.csv, kept one release (D10554)
 *
 * Production authorization (#2460):
 *   admin / founder (own project) — read, save and recompute (a support session reads only, D5074 part 6)
 *   partner                      — no blanket access (#2460; tie pending #2438)
 *   anyone else                  — 403
 *
 * Response shapes match the FastAPI source EXACTLY. FinancialsPage was
 * built on them; D1180 retired it, and Use of funds › Runway › Forecast
 * reads and saves the same shapes (modulo the .xlsx → .csv export tweak documented in
 * the export handler below).
 */
import { Hono } from 'hono';
import { csvEsc, csvResponse, csvSafe } from '../services/csv';
import {
  CSV_MEDIA_TYPE, PREVIEW_REFUSALS, REIMPORT_SENTENCE, cellCounts, checkPreview, downloadBody, previewBody, sealBelongsTo,
  type ColumnFact, type ExportAudience, type ExportPackage,
} from '../services/dataExport';
import { refuse } from '../util/refusal';
import type { Context } from 'hono';
import { projectInActiveCompany } from '../services/tenancyScope';
import { resolveActiveCompany, ACTIVE_COMPANY_HEADER } from '../middleware/activeCompany';
import type { Env } from '../types';
import { requireAuth, canAccessFounderResource } from '../auth';
import { bindingKey } from '../util/schemaBootstrap';
import { logCycleWriteStatement } from '../services/cycleActivity';
import { isSupportSession } from '../integrations/providers/mercury';

const financials = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------------------
// Task #3 (DF) — runtime schema bootstrap. The schema.sql checked into the
// repo carries an older `financial_models` shape (uid/name/inputs_json), and
// migration 034 (which would rebuild it) failed to apply on prod per the
// notes in replit.md. To stop the page 5xx-ing on either a fresh DB or a
// stale-schema prod, lazily PRAGMA-check the table on first request and
// CREATE / ADD COLUMN whatever's missing. Idempotent + single-flight.
// ---------------------------------------------------------------------------
const FINANCIALS_SCHEMA_READY = new WeakMap<object, boolean>();
// Legacy `schema.sql` shape includes `name TEXT NOT NULL` and
// `inputs_json TEXT NOT NULL DEFAULT '{}'` (Task #36 marketplace
// placeholder). Track which legacy NOT-NULL columns exist so the PUT
// handler can supply deterministic values for them on INSERT.
let _financialsLegacyCols: Set<string> = new Set();
function getFinancialsLegacyCols(): Set<string> { return _financialsLegacyCols; }
async function ensureFinancialsModelSchema(env: Env): Promise<void> {
  if (FINANCIALS_SCHEMA_READY.get(bindingKey(env))) return;
  try {
    const cols = await env.DB
      .prepare(`PRAGMA table_info(financial_models)`)
      .all<{ name: string; notnull: number; dflt_value: unknown }>();
    const rows = cols.results || [];
    const have = new Set(rows.map((r) => r.name));
    // Detect legacy NOT-NULL-without-default columns we need to satisfy.
    _financialsLegacyCols = new Set(
      rows
        .filter((r) => r.notnull === 1 && r.dflt_value == null && (r.name === 'name' || r.name === 'inputs_json'))
        .map((r) => r.name),
    );
    if (have.size === 0) {
      await env.DB.exec(
        `CREATE TABLE IF NOT EXISTS financial_models (`
          + ` id INTEGER PRIMARY KEY AUTOINCREMENT,`
          + ` project_id INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,`
          + ` assumptions_json TEXT NOT NULL DEFAULT '{}',`
          + ` computed_json TEXT,`
          + ` sensitivity_json TEXT,`
          + ` capital_recompute_json TEXT,`
          + ` updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,`
          + ` updated_at TEXT NOT NULL DEFAULT (datetime('now'))`
          + `)`,
      );
      // No second index on project_id: the UNIQUE above already is one (D235).
    } else {
      const required: Array<[string, string]> = [
        ['assumptions_json', `TEXT NOT NULL DEFAULT '{}'`],
        ['computed_json', `TEXT`],
        ['sensitivity_json', `TEXT`],
        ['capital_recompute_json', `TEXT`],
        ['updated_by', `INTEGER`],
        ['updated_at', `TEXT`],
      ];
      for (const [col, decl] of required) {
        if (!have.has(col)) {
          try { await env.DB.exec(`ALTER TABLE financial_models ADD COLUMN ${col} ${decl}`); }
          catch (e) { void e; }
        }
      }
    }
    // PUT uses `INSERT ... ON CONFLICT(project_id) DO UPDATE` — that
    // requires `project_id` to be UNIQUE. The legacy schema.sql shape
    // does NOT mark it unique, so without this index a stale-schema prod
    // would 500 on every save. Idempotent.
    try { await env.DB.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_models_project_unique ON financial_models(project_id)`,
    ); } catch (e) { void e; }
    FINANCIALS_SCHEMA_READY.set(bindingKey(env), true);
  } catch (e) {
    console.error('[financials] ensureFinancialsModelSchema:', (e as Error).message);
  }
}

// ---------------------------------------------------------------------------
// Assumption defaults + bounds (mirror Pydantic field validators).
// ---------------------------------------------------------------------------
type Assumptions = {
  starting_cash: number;
  price_per_unit: number;
  units_month_0: number;
  monthly_growth_pct: number;
  cac: number;
  monthly_churn_pct: number;
  salaries_monthly: number;
  opex_monthly: number;
  gross_margin_pct: number;
  horizon_months: number;
};

const DEFAULTS: Assumptions = {
  starting_cash: 250_000,
  price_per_unit: 99,
  units_month_0: 50,
  monthly_growth_pct: 12,
  cac: 80,
  monthly_churn_pct: 4,
  salaries_monthly: 18_000,
  opex_monthly: 4_500,
  gross_margin_pct: 70,
  horizon_months: 24,
};

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

// Strict validator used on PUT — mirrors the FastAPI Pydantic model.
// Returns either a typed Assumptions or a list of field errors so the
// handler can reject the request with 400 instead of silently overwriting
// the saved model with defaults.
function validateAssumptionsStrict(input: unknown):
  | { ok: true; value: Assumptions }
  | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (input == null || typeof input !== 'object') {
    return { ok: false, errors: ['assumptions: required object'] };
  }
  const src = input as Record<string, unknown>;
  const bounds: Record<keyof Assumptions, [number, number]> = {
    starting_cash: [0, Number.MAX_SAFE_INTEGER],
    price_per_unit: [0, Number.MAX_SAFE_INTEGER],
    units_month_0: [0, Number.MAX_SAFE_INTEGER],
    monthly_growth_pct: [-100, 200],
    cac: [0, Number.MAX_SAFE_INTEGER],
    monthly_churn_pct: [0, 100],
    salaries_monthly: [0, Number.MAX_SAFE_INTEGER],
    opex_monthly: [0, Number.MAX_SAFE_INTEGER],
    gross_margin_pct: [0, 100],
    horizon_months: [3, 60],
  };
  const out = {} as Record<keyof Assumptions, number>;
  (Object.keys(bounds) as Array<keyof Assumptions>).forEach((k) => {
    const raw = src[k];
    // Every driver must be explicitly recorded.
    if (raw === undefined || raw === null || raw === '') {
      errors.push(`${k}: required`);
      return;
    }
    const v = Number(raw);
    if (!Number.isFinite(v)) {
      errors.push(`${k}: must be a number`);
      return;
    }
    const [lo, hi] = bounds[k];
    if (v < lo || v > hi) {
      errors.push(`${k}: must be between ${lo} and ${hi}`);
      return;
    }
    out[k] = k === 'horizon_months' ? Math.round(v) : v;
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: out as Assumptions };
}

function normalizeAssumptions(input: Partial<Assumptions> | null | undefined): Assumptions {
  const src = (input ?? {}) as Record<string, unknown>;
  const num = (k: keyof Assumptions, def: number) => {
    const v = Number(src[k]);
    return Number.isFinite(v) ? v : def;
  };
  return {
    starting_cash: clamp(num('starting_cash', DEFAULTS.starting_cash), 0, Number.MAX_SAFE_INTEGER),
    price_per_unit: clamp(num('price_per_unit', DEFAULTS.price_per_unit), 0, Number.MAX_SAFE_INTEGER),
    units_month_0: clamp(num('units_month_0', DEFAULTS.units_month_0), 0, Number.MAX_SAFE_INTEGER),
    monthly_growth_pct: clamp(num('monthly_growth_pct', DEFAULTS.monthly_growth_pct), -100, 200),
    cac: clamp(num('cac', DEFAULTS.cac), 0, Number.MAX_SAFE_INTEGER),
    monthly_churn_pct: clamp(num('monthly_churn_pct', DEFAULTS.monthly_churn_pct), 0, 100),
    salaries_monthly: clamp(num('salaries_monthly', DEFAULTS.salaries_monthly), 0, Number.MAX_SAFE_INTEGER),
    opex_monthly: clamp(num('opex_monthly', DEFAULTS.opex_monthly), 0, Number.MAX_SAFE_INTEGER),
    gross_margin_pct: clamp(num('gross_margin_pct', DEFAULTS.gross_margin_pct), 0, 100),
    horizon_months: Math.round(clamp(num('horizon_months', DEFAULTS.horizon_months), 3, 60)),
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const r1 = (n: number) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// Computation core (1-to-1 port of _project_financials).
// ---------------------------------------------------------------------------
type Computed = {
  months: Array<{
    month: number; units: number; revenue: number; gross_profit: number;
    marketing: number; fixed_cost: number; net: number; cash: number;
  }>;
  runway_months: number;
  runway_capped: boolean;
  avg_monthly_burn: number;
  breakeven_month: number | null;
  ending_cash: number;
  total_revenue_horizon: number;
  ltv: number;
  ltv_cac_ratio: number | null;
};

function projectFinancials(a: Assumptions): Computed {
  const months: Computed['months'] = [];
  let cash = a.starting_cash;
  let units = a.units_month_0;
  const growth = a.monthly_growth_pct / 100;
  const churn = a.monthly_churn_pct / 100;
  const gm = a.gross_margin_pct / 100;

  let breakevenMonth: number | null = null;
  let runwayMonths: number | null = null;
  const burns: number[] = [];
  const revenues: number[] = [];

  for (let m = 1; m <= a.horizon_months; m++) {
    const newUnits = units * Math.max(growth, 0);
    units = Math.max(units * (1 - churn) + newUnits, 0);
    const revenue = units * a.price_per_unit;
    const grossProfit = revenue * gm;
    const marketing = newUnits * a.cac;
    const fixed = a.salaries_monthly + a.opex_monthly;
    const totalCost = marketing + fixed;
    const net = grossProfit - totalCost;
    cash += net;
    burns.push(r2(totalCost - grossProfit));
    revenues.push(r2(revenue));

    if (breakevenMonth == null && net >= 0) breakevenMonth = m;
    if (runwayMonths == null && cash <= 0) runwayMonths = m;

    months.push({
      month: m,
      units: r2(units),
      revenue: r2(revenue),
      gross_profit: r2(grossProfit),
      marketing: r2(marketing),
      fixed_cost: r2(fixed),
      net: r2(net),
      cash: r2(cash),
    });
  }

  const positiveBurns = burns.filter((b) => b > 0);
  const avgBurn = r2(
    positiveBurns.length ? positiveBurns.reduce((s, b) => s + b, 0) / positiveBurns.length : 0,
  );
  const lastCash = months.length ? months[months.length - 1].cash : a.starting_cash;

  let runwayValue: number;
  let runwayCapped: boolean;
  if (runwayMonths == null) {
    const est = avgBurn > 0 ? a.starting_cash / avgBurn : a.horizon_months;
    runwayValue = Math.max(est, a.horizon_months);
    runwayCapped = false;
  } else {
    runwayValue = runwayMonths;
    runwayCapped = true;
  }

  const ltv = churn > 0 ? (a.price_per_unit * gm) / churn : a.price_per_unit * gm * a.horizon_months;
  const ltvCac = a.cac > 0 ? r2(ltv / a.cac) : null;

  return {
    months,
    runway_months: r1(runwayValue),
    runway_capped: runwayCapped,
    avg_monthly_burn: avgBurn,
    breakeven_month: breakevenMonth,
    ending_cash: r2(lastCash),
    total_revenue_horizon: r2(revenues.reduce((s, v) => s + v, 0)),
    ltv: r2(ltv),
    ltv_cac_ratio: ltvCac,
  };
}

type Sensitivity = {
  deltas_pct: number[];
  rows: Array<{
    driver: string;
    label: string;
    cells: Array<{ delta_pct: number; runway_months: number; breakeven_month: number | null; ending_cash: number }>;
  }>;
};

function sensitivity(a: Assumptions): Sensitivity {
  const drivers: Array<[keyof Assumptions, string]> = [
    ['price_per_unit', 'Price per unit'],
    ['units_month_0', 'Starting units'],
    ['cac', 'CAC'],
  ];
  const deltas = [-0.20, -0.10, 0.0, 0.10, 0.20];
  const rows = drivers.map(([key, label]) => {
    const cells = deltas.map((d) => {
      const payload: Assumptions = { ...a, [key]: Math.max(0, (a[key] as number) * (1 + d)) };
      const r = projectFinancials(payload);
      return {
        delta_pct: Math.round(d * 100),
        runway_months: r.runway_months,
        breakeven_month: r.breakeven_month,
        ending_cash: r.ending_cash,
      };
    });
    return { driver: String(key), label, cells };
  });
  return { deltas_pct: deltas.map((d) => Math.round(d * 100)), rows };
}

// ---------------------------------------------------------------------------
// Authorization helpers — port of _ensure_can_view / _ensure_can_edit.
// ---------------------------------------------------------------------------
type Project = { id: number; name: string; founder_id: number | null; company_id?: number | null };

/**
 * Load a project, narrowed to the caller's active company — stage 2 of company
 * scoping, the same shape progress.ts took in stage 1.
 *
 * Returns null rather than throwing because every call site below already
 * reads `if (!project) return 404`, which is exactly what a `companyScope`
 * query would produce: the row is not there. 404 is also the honest status —
 * the project is the caller's own, it is just not in the workspace they have
 * selected.
 *
 * Admin callers are exempt. Other roles must pass the company check as well
 * as the resource gate. #2460 removes the former partner exemption.
 *
 * `submitted_by` is deliberately not selected: `projects` does not have that
 * column on prod (it lives on `issues` — schema.sql:418) and selecting it
 * 500'd the GET handler once already.
 */
async function loadProject(
  c: Context<{ Bindings: Env }>, projectId: number, user: { role: string },
): Promise<Project | null> {
  const row = await c.env.DB.prepare(
    'SELECT id, name, founder_id, company_id FROM projects WHERE id = ?',
  ).bind(projectId).first<Project>();
  if (!row) return null;
  if (isPrivileged(user.role)) return row;
  return projectInActiveCompany(await activeCompanyFor(c, user), row) ? row : null;
}

/** The caller's active company for this request, verified once and memoised. */
async function activeCompanyFor(c: Context<{ Bindings: Env }>, user: any): Promise<number | null> {
  const cached = (c as any).get?.(ACTIVE_COMPANY_KEY);
  if (cached !== undefined) return cached as number | null;
  const id = await resolveActiveCompany(c.env, user, c.req.header(ACTIVE_COMPANY_HEADER));
  (c as any).set?.(ACTIVE_COMPANY_KEY, id);
  return id;
}
const ACTIVE_COMPANY_KEY = '__activeCompanyId';

function isPrivileged(role: string): boolean {
  // Task #3 (DF) — investor removed from read-allowlist per IDOR contract.
  return role === 'admin';
}

function canViewFinancials(project: Project, user: { role: string; founder_id?: number | null }): boolean {
  return isPrivileged(user.role) || canAccessFounderResource(user as any, project.founder_id);
}

function ensureCanView(project: Project, user: { role: string; founder_id?: number | null }) {
  if (!canViewFinancials(project, user)) throw new Error('Forbidden');
}

/** Who may save or recompute the forecast: an admin, or a founder on their own venture. */
function canEditFinancials(project: Project, user: { role: string; founder_id?: number | null }): boolean {
  if (user.role === 'admin') return true;
  return holdsLicence(user, 'founder') && canAccessFounderResource(user as any, project.founder_id);
}

function ensureCanEdit(project: Project, user: { role: string; founder_id?: number | null }) {
  if (!canEditFinancials(project, user)) throw new Error('Forbidden');
}

/**
 * D5074 part 6 (#5074): the forecast's capabilities, as Use of funds' (D5074 part 5). Use of funds › Runway ›
 * Forecast draws Edit drivers and Save forecast only when `edit` is true. `edit` is the save's own gate
 * (`canEditFinancials`) and not a support session: a support session reads the forecast and never changes it, as it
 * never changes the plan (`support_read_only`). The save and the recompute refuse from the same rule.
 */
async function financialsCapabilities(c: Context<{ Bindings: Env }>, project: Project, user: { role: string; founder_id?: number | null }) {
  return { edit: canEditFinancials(project, user) && !(await isSupportSession(c as any)) };
}

const SUPPORT_READ_ONLY = { code: 'support_read_only', detail: 'A support session cannot change the forecast.' };

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
financials.get('/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);

  await ensureFinancialsModelSchema(c.env);
  let fm: any = null;
  try {
    fm = await c.env.DB.prepare(
      'SELECT * FROM financial_models WHERE project_id = ?',
    ).bind(projectId).first<any>();
  } catch (e) {
    // Table missing or column drift — fall through to hydrated default
    // so the page still renders an editable scaffold.
    console.error('[financials] GET select failed:', (e as Error).message);
  }

  const capabilities = await financialsCapabilities(c, project, user);
  if (!fm || !fm.updated_by) {

    return c.json({
      capabilities,
      exists: false,
      project_id: projectId,
      project_name: project.name,
      assumptions: null,
      computed: null,
      sensitivity: null,
      updated_at: null,
    });
  }
  return c.json({
    capabilities,
    exists: true,
    project_id: projectId,
    project_name: project.name,
    assumptions: safeJsonParse<Partial<Assumptions>>(fm.assumptions_json, {}),
    computed: safeJsonParse<Partial<Computed>>(fm.computed_json, {}),
    sensitivity: safeJsonParse<Partial<Sensitivity>>(fm.sensitivity_json, {}),
    updated_at: fm.updated_at || null,
  });
});

financials.put('/:projectId', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  if (await isSupportSession(c as any)) return c.json(SUPPORT_READ_ONLY, 403);
  await ensureFinancialsModelSchema(c.env);

  const body = await c.req.json().catch(() => null);
  if (body == null || typeof body !== 'object' || !('assumptions' in body)) {
    return c.json({ detail: 'Body must be { assumptions: { ... } }' }, 400);
  }
  // Strict validation matches FastAPI's Pydantic 422 behaviour — a bad
  // client payload now returns 400 with the field errors rather than
  // silently overwriting the saved model with default values.
  const validated = validateAssumptionsStrict((body as any).assumptions);
  if (!validated.ok) {
    return c.json({ detail: 'Invalid assumptions', errors: validated.errors }, 400);
  }
  const previous = await c.env.DB.prepare(
    'SELECT assumptions_json FROM financial_models WHERE project_id = ?',
  ).bind(projectId).first<any>();
  const stored = safeJsonParse<Record<string, any>>(previous?.assumptions_json, {});
  const sources = { ...(stored._sources || {}) };
  for (const [key, value] of Object.entries(validated.value)) {
    if (stored[key] !== value) sources[key] = 'typed';
  }
  const a = { ...stored, ...validated.value, _sources: sources };
  const computed = projectFinancials(a);
  const sens = sensitivity(a);
  const now = new Date().toISOString();

  // INSERT … ON CONFLICT(project_id) DO UPDATE — atomic upsert keyed by
  // the project_id unique index. The legacy `schema.sql` shape carries
  // NOT-NULL `name` / `inputs_json` columns from a prior placeholder
  // table; if present we must supply deterministic values on INSERT or
  // SQLite raises a NOT NULL constraint error. The ensure() helper
  // populates `_financialsLegacyCols` so we can build the column list
  // dynamically here.
  const legacy = getFinancialsLegacyCols();
  const cols = ['project_id', 'assumptions_json', 'computed_json', 'sensitivity_json', 'updated_by', 'updated_at'];
  const vals: unknown[] = [
    projectId,
    JSON.stringify(a),
    JSON.stringify(computed),
    JSON.stringify(sens),
    user.id,
    now,
  ];
  if (legacy.has('name')) { cols.push('name'); vals.push(project.name); }
  if (legacy.has('inputs_json')) { cols.push('inputs_json'); vals.push(JSON.stringify(a)); }
  const placeholders = cols.map(() => '?').join(', ');
  try {
    await c.env.DB.batch([c.env.DB.prepare(
      `INSERT INTO financial_models (${cols.join(', ')})
       VALUES (${placeholders})
       ON CONFLICT(project_id) DO UPDATE SET
         assumptions_json       = excluded.assumptions_json,
         computed_json          = excluded.computed_json,
         sensitivity_json       = excluded.sensitivity_json,
         updated_by             = excluded.updated_by,
         updated_at             = excluded.updated_at`,
    ).bind(...vals), logCycleWriteStatement(c.env, { projectId, userId: Number(user.id), cycle: 'raise', module: 'use-of-funds', entityId: null, action: 'forecast_saved', summary: user.role === 'admin' ? 'Studio admin: forecast saved.' : 'Forecast saved.' }),
    // Retain D1174's compatibility event in the same transaction; scope/outcome only.
    c.env.DB.prepare(`INSERT INTO activity_logs (action,details,actor,user_id,created_at) VALUES (?,?,?,?,datetime('now'))`)
      .bind('financial_model_saved',JSON.stringify({project_id:projectId,outcome:'saved'}),String(user.id),user.id)]);
  } catch (e) {
    const msg = (e as Error).message || '';
    console.error('[financials] PUT upsert failed');
    const drift = /no such (table|column)|constraint|unique/i.test(msg);
    return c.json(
      { detail: drift ? 'Financial model store not ready, please retry.' : 'Failed to save financial model', code: drift ? 'schema_drift' : 'write_failed' },
      drift ? 503 : 500,
    );
  }

  return c.json({
    exists: true,
    project_id: projectId,
    project_name: project.name,
    assumptions: a,
    computed,
    sensitivity: sens,
    updated_at: now,
  });
});

financials.post('/:projectId/recompute', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);

  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanEdit(project, user);
  if (await isSupportSession(c as any)) return c.json(SUPPORT_READ_ONLY, 403);
  await ensureFinancialsModelSchema(c.env);

  let fm: { assumptions_json: string } | null = null;
  try {
    fm = await c.env.DB.prepare(
      'SELECT assumptions_json FROM financial_models WHERE project_id = ? AND updated_by IS NOT NULL',
    ).bind(projectId).first<{ assumptions_json: string }>();
  } catch (e) { console.error('[financials] recompute select:', (e as Error).message); }
  if (!fm) return c.json({ detail: 'No financial model saved yet' }, 404);

  const a = normalizeAssumptions(safeJsonParse<Partial<Assumptions>>(fm.assumptions_json, {}));
  const computed = projectFinancials(a);
  const sens = sensitivity(a);
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE financial_models
        SET computed_json = ?, sensitivity_json = ?, updated_at = ?
      WHERE project_id = ?`,
  ).bind(JSON.stringify(computed), JSON.stringify(sens), now, projectId).run();

  return c.json({ computed, sensitivity: sens });
});

// CSV export (D10554). The worker has no XLSX library, so the model is CSV
// and says so: the path, the Content-Type and the file name all read .csv.
// Every cell a person typed (the project name, assumption keys and values,
// labels) goes through `csvSafe`, so a spreadsheet never runs it as a formula.
// `export.xlsx` answered CSV under an .xlsx name until D10554; it now
// redirects here for one release so a bookmarked or cached URL still works.
// The redirect carries no data, and still answers only a caller the CSV
// route would: requireAuth and the same project check run first.
financials.get('/:projectId/export.xlsx', async (c) => {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return c.json({ detail: 'Invalid project_id' }, 400);
  const project = await loadProject(c, projectId, user);
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  ensureCanView(project, user);
  return c.redirect(c.req.path.replace(/\.xlsx$/, '.csv'), 308);
});

/** D10628: why no file could be made. Each is its own answer, so a failed read never says "nothing saved". */
const EXPORT_REFUSALS = {
  read: { status: 500, code: 'financials_export_failed', message: 'The financial model could not be read. Nothing was downloaded; try again in a moment.' },
  none: { status: 404, code: 'no_financial_model', message: 'No financial model saved yet' },
  incomplete: { status: 409, code: 'forecast_incomplete', message: 'The saved forecast is missing a driver, so no figure can be worked out. Fill every driver on the Forecast page, then export.' },
} as const;
class ExportRefusal extends Error {
  why: keyof typeof EXPORT_REFUSALS; raw: unknown;
  constructor(why: keyof typeof EXPORT_REFUSALS, raw?: unknown) { super(EXPORT_REFUSALS[why].message); this.why = why; this.raw = raw; }
}

const DRIVER_UNITS: Record<keyof Assumptions, string> = {
  starting_cash: 'major units', price_per_unit: 'major units', units_month_0: 'units', monthly_growth_pct: 'percent', cac: 'major units',
  monthly_churn_pct: 'percent', salaries_monthly: 'major units', opex_monthly: 'major units', gross_margin_pct: 'percent', horizon_months: 'months',
};
const MONTH_COLUMNS: Array<[name: string, key: keyof Computed['months'][number], meaning: string, unit: string]> = [
  ['Month', 'month', 'Month number of the projection. The model stores no calendar dates.', 'month number'],
  ['Units', 'units', 'Units in the month, after growth and churn, so it can be fractional.', 'units, up to 2 decimals'],
  ['Revenue', 'revenue', 'Units times the price per unit.', 'major units, up to 2 decimals'],
  ['Gross Profit', 'gross_profit', 'Revenue times the gross margin.', 'major units, up to 2 decimals'],
  ['Marketing', 'marketing', 'New units times CAC.', 'major units, up to 2 decimals'],
  ['Fixed Cost', 'fixed_cost', 'Salaries and operating costs.', 'major units, up to 2 decimals'],
  ['Net', 'net', 'Gross profit less marketing and fixed cost.', 'major units, up to 2 decimals'],
  ['Cash', 'cash', 'Cash at the end of the month. The balance is kept unrounded and shown rounded, so it can differ from the sum of Net by a cent or two.', 'major units, up to 2 decimals'],
];

/**
 * D10628 (#10628) — the saved model as one package: the CSV and the words that
 * describe it. `export.csv`, the preview and the download all read this one.
 *
 * A model with a driver missing or out of range is refused. The other readers
 * fill a missing driver with a default to draw a form; a file must not, because
 * the default would leave the workspace looking like a recorded figure.
 */
async function financialsExport(env: Env, project: Project): Promise<ExportPackage> {
  let fm: { assumptions_json: string; updated_at: string | null } | null = null;
  try {
    fm = await env.DB.prepare(
      'SELECT assumptions_json, updated_at FROM financial_models WHERE project_id = ? AND updated_by IS NOT NULL',
    ).bind(project.id).first<{ assumptions_json: string; updated_at: string | null }>();
  } catch (e) {
    throw new ExportRefusal('read', e);
  }
  if (!fm) throw new ExportRefusal('none');
  const stored = validateAssumptionsStrict(safeJsonParse<unknown>(fm.assumptions_json, null));
  if (!stored.ok) throw new ExportRefusal('incomplete');
  const a = stored.value;
  const computed = projectFinancials(a);
  const sens = sensitivity(a);

  const lines: string[] = [];
  lines.push(csvSafe(`# ${project.name} — Financial Model`));
  lines.push('');
  lines.push('## Assumptions');
  lines.push('Driver,Value');
  for (const [k, v] of Object.entries(a)) lines.push(`${csvSafe(k)},${csvSafe(v)}`);
  lines.push('');
  lines.push('## Projection');
  lines.push(MONTH_COLUMNS.map(([name]) => name).join(','));
  for (const m of computed.months) lines.push(MONTH_COLUMNS.map(([, key]) => csvSafe(m[key])).join(','));
  lines.push('');
  lines.push('## Summary');
  lines.push('Metric,Value');
  const summary: Array<[string, unknown]> = [
    ['Runway (months)', computed.runway_months],
    ['Avg monthly burn', computed.avg_monthly_burn],
    ['Breakeven month', computed.breakeven_month ?? 'Not within horizon'],
    ['Ending cash', computed.ending_cash],
    ['Total revenue (horizon)', computed.total_revenue_horizon],
    ['LTV', computed.ltv],
    ['LTV / CAC', computed.ltv_cac_ratio],
  ];
  for (const [k, v] of summary) lines.push(`${csvSafe(k)},${csvSafe(v)}`);
  lines.push('');
  lines.push('## Sensitivity');
  lines.push(['Driver', ...sens.deltas_pct.map((d) => `${d >= 0 ? '+' : ''}${d}% (runway mo)`)].map(csvEsc).join(','));
  for (const row of sens.rows) {
    lines.push([row.label, ...row.cells.map((c) => c.runway_months)].map(csvSafe).join(','));
  }

  const drivers = Object.entries(a) as Array<[keyof Assumptions, number]>;
  const columns: ColumnFact[] = [
    { section: 'Assumptions', name: 'Value', meaning: `The saved driver. ${drivers.map(([k]) => `${k}: ${DRIVER_UNITS[k]}`).join('; ')}.`, unit: 'named per driver', ...cellCounts(drivers.map(([, v]) => v)) },
    ...MONTH_COLUMNS.map(([name, key, meaning, unit]) => ({ section: 'Projection', name, meaning, unit, ...cellCounts(computed.months.map((m) => m[key])) })),
    // An empty LTV / CAC divides by a CAC of 0: it cannot be worked out, which is not a missing record.
    { section: 'Summary', name: 'Value', meaning: 'Worked out from the drivers. Breakeven month says "Not within horizon" when it is not reached. LTV / CAC is empty when CAC is 0.', unit: 'months, major units or a ratio, as the metric says', not_recorded: 0, zero: cellCounts(summary.map(([, v]) => v)).zero },
    { section: 'Sensitivity', name: 'Runway per change', meaning: 'Runway if one driver moves by the percentage in the header.', unit: 'months', ...cellCounts(sens.rows.flatMap((r) => r.cells.map((c) => c.runway_months))) },
  ];
  return {
    kind: 'financials', csv: lines.join('\n'),
    description: {
      title: 'Financials',
      selection: `The saved financial model of ${project.name}`,
      as_of: fm.updated_at ? `Model saved ${fm.updated_at.slice(0, 16).replace('T', ' ')} UTC` : 'The day the model was saved is not recorded',
      file: { name: `${project.name.replace(/[^A-Za-z0-9._-]/g, '_')}_financials.csv`, format: 'CSV', encoding: 'UTF-8', media_type: CSV_MEDIA_TYPE },
      counts: [
        { label: 'Projection months', value: String(computed.months.length) }, { label: 'Drivers', value: String(drivers.length) },
        { label: 'Summary metrics', value: String(summary.length) }, { label: 'Sensitivity rows', value: String(sens.rows.length) },
      ],
      withheld: null,
      totals: [
        { label: 'Total revenue (horizon)', value: `${csvSafe(computed.total_revenue_horizon)} major units` },
        { label: 'Ending cash', value: `${csvSafe(computed.ending_cash)} major units` },
      ],
      currency: 'USD, because the Forecast page takes every amount in US dollars. The saved model and the CSV carry no currency code.',
      dates: [{ label: 'Projection dates', value: 'Month numbers only. No calendar date is recorded.' }],
      columns,
      layout: 'Four sections stacked in one file: Assumptions, Projection, Summary, Sensitivity. A line that starts with ## names each.',
      omissions: [
        { kind: 'metadata', title: 'No currency code in the CSV', text: 'The manifest names it. Amounts are never converted.' },
        { kind: 'absent', title: 'Not in this format', text: 'Formulas. Every figure is a computed value: change one in a spreadsheet and nothing else recomputes.' },
        { kind: 'changed', title: 'Changed on the way out', text: 'Text that starts with = + - @ (not a plain number) gets a leading apostrophe, so a spreadsheet never runs it.' },
      ],
      destinations: [
        { fit: 'yes', text: 'Spreadsheet apps: four sections on one sheet. The file has no byte order mark, so in Excel choose UTF-8 when you import it if accents look wrong.' },
        { fit: 'no', text: 'Accounting software: this is not a ledger import.' },
      ],
      formats: [{ name: 'CSV', offered: true, reason: null }, { name: 'XLSX', offered: false, reason: 'Not offered. The export is a CSV and is named as one.' }],
      reimport: `${REIMPORT_SENTENCE} Editing it in a spreadsheet won't change your model here.`,
      empty: false,
    },
  };
}

type PreparedModel = { refusal: Response } | { pkg: ExportPackage; audience: ExportAudience };

/** The one way the model leaves: the read gate, the package, then the gate again on a fresh project row. */
async function prepareFinancialsExport(c: Context<{ Bindings: Env }>, seal?: string): Promise<PreparedModel> {
  const user = await requireAuth(c);
  const projectId = Number(c.req.param('projectId'));
  if (!Number.isFinite(projectId)) return { refusal: c.json({ detail: 'Invalid project_id' }, 400) };
  const lost = () => refuse(c, PREVIEW_REFUSALS.access_lost.status, PREVIEW_REFUSALS.access_lost);
  const project = await loadProject(c, projectId, user);
  // A seal of this person's own proves they had the model, so they are told their access went; anyone else gets the plain refusal.
  if ((!project || !canViewFinancials(project, user)) && await sealBelongsTo(c.env, seal, 'financials', { userId: user.id, projectId })) return { refusal: lost() };
  if (!project) return { refusal: c.json({ detail: 'Project not found' }, 404) };
  ensureCanView(project, user);
  await ensureFinancialsModelSchema(c.env);
  let pkg: ExportPackage;
  try { pkg = await financialsExport(c.env, project); } catch (e) {
    if (e instanceof ExportRefusal) return { refusal: refuse(c, EXPORT_REFUSALS[e.why].status, { ...EXPORT_REFUSALS[e.why], raw: e.raw }) };
    throw e;
  }
  const after = await loadProject(c, projectId, user);
  if (!after || !canViewFinancials(after, user)) return { refusal: lost() };
  return { pkg, audience: { userId: user.id, projectId, access: 'model:read' } };
}

financials.get('/:projectId/export.csv', async (c) => {
  const p = await prepareFinancialsExport(c);
  return 'refusal' in p ? p.refusal : csvResponse(p.pkg.csv, p.pkg.description.file.name, { 'Cache-Control': 'no-store' });
});

/** D10628 — what that file holds, before it is downloaded. */
financials.get('/:projectId/export/preview', async (c) => {
  const p = await prepareFinancialsExport(c);
  if ('refusal' in p) return p.refusal;
  c.header('Cache-Control', 'no-store');
  return c.json(await previewBody(c.env, p.pkg, p.audience));
});

/** D10628 — the CSV and its manifest in one answer, refused when the preview no longer matches the model or the access. */
financials.get('/:projectId/export/download', async (c) => {
  const seal = c.req.query('preview');
  const p = await prepareFinancialsExport(c, seal);
  if ('refusal' in p) return p.refusal;
  const verdict = await checkPreview(c.env, seal, p.pkg, p.audience);
  if (verdict !== 'ok') return refuse(c, PREVIEW_REFUSALS[verdict].status, PREVIEW_REFUSALS[verdict]);
  c.header('Cache-Control', 'no-store');
  return c.json(await downloadBody(p.pkg));
});

export default financials;
