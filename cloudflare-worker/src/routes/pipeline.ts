import { readJsonObject } from '../util/jsonBody';
import { optionalText, requiredText, validateCreateFields } from '../util/createFields';
import { Hono } from 'hono';
import type { Env } from '../types';
import { getSQL } from '../db';
import { requireAuth } from '../auth';
import { holdsLicence } from '../services/accountLicences';
import {
  pipelineCan, pipelineProject, readablePipelineScope,
  type PipelineCapability, type PipelinePrincipal, type PipelineProject,
} from '../services/pipelineAccess';
import { notifyPipelineRoom } from '../services/realtime';
import { decodeCursor, encodeCursor } from '../util/keyset';
import { clampLimit } from '../util/pagination';
import { ensureWorkflowSchema } from '../services/workflowSchema';
import { aiQuotaGate, recordSharedServiceAction } from '../services/aiQuota';
import { activeCompanyFor } from '../middleware/activeCompany';
import { bindingKey } from '../util/schemaBootstrap';
import { run as runAI } from '../services/aiRouter';
import { AI_SURFACE } from '../services/aiSurfaces';
import { railFor, refuseRun } from '../util/railContext';
import { CLEF, confidenceLine, decide } from '../services/ai/decide';
import { FORMULA_KEY, formulaVersionOf, scaleOf, scoreTraction, validateKeyMetrics } from '../services/tractionScore';

const pipeline = new Hono<{ Bindings: Env }>();

const STAGES = ['idea', 'mvp_dev', 'traction_review', 'decision_gate', 'spinout_ready', 'iterate'];
// Studio-operator write gate. The pipeline board (create startup, advance
// stage, MVP tasks, metrics snapshots, decision-gate review/decide) is an
// operator surface — only admins and partners run the studio. Investors are
// deliberately excluded (Investor UX audit ④): they observe and vote, they do
// not drive the studio's MVP pipeline or decide Kill gates. Community voting
// (POST /pipeline/votes/:id) is separate and stays open to any session.
//
// D4676: that operator rule is now held to the TARGET PROJECT. Every per-project
// door asks `services/pipelineAccess.ts` (read, edit, review, spin-out), so a
// partner operates only on a venture they are an accepted owner or co-founder
// member of, and the list, the detail and the realtime room read the same set.
// Creating a project has no target yet; it keeps the operator rule, read from
// the licences the account holds rather than one scalar role.
const canCreate = (user: PipelinePrincipal) => user.role === 'admin' || holdsLicence(user, 'partner');

const REFUSAL: Record<PipelineCapability, string> = {
  read: 'You cannot read this venture\'s pipeline.',
  edit: 'Only an admin, or a partner who is a member of this venture, can change its MVP tasks or metrics.',
  review: 'Only an admin, or a partner who is a member of this venture, can review or advance it.',
  spinout: 'Only an admin, or a partner who is a member of this venture, can decide its gate.',
};

/**
 * D4676: the one door for a per-project act. A project that does not exist is
 * 404; one that exists but this account may not act on is 403 for a write and
 * 404 for a read, so an account that cannot read a venture does not learn from
 * the read that it exists.
 */
async function projectFor(c: any, user: PipelinePrincipal, projectId: number, cap: PipelineCapability): Promise<PipelineProject | Response> {
  const project = await pipelineProject(c.env, projectId);
  if (!project) return c.json({ error: 'Not found' }, 404);
  if (await pipelineCan(c.env, user, project, cap)) return project;
  if (cap === 'read') return c.json({ error: 'Not found' }, 404);
  return c.json({ error: REFUSAL[cap], code: 'pipeline_forbidden', capability: cap }, 403);
}
const REVIEW_RATE_LIMIT = 60; // per hour

const MIGRATED = new WeakMap<object, boolean>();
async function ensureSchema(env: Env) {
  if (MIGRATED.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS project_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id INTEGER NOT NULL,
      stage_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      start_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      end_date TIMESTAMP,
      metadata TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_stages_deal ON project_stages(deal_id)`,
    `CREATE INDEX IF NOT EXISTS idx_stages_active ON project_stages(deal_id, status)`,
    // DB-level guard: at most one active stage per deal
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_stages_one_active ON project_stages(deal_id) WHERE status = 'active'`,
    `CREATE TABLE IF NOT EXISTS mvp_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      assigned_to INTEGER,
      status TEXT NOT NULL DEFAULT 'todo',
      ai_generated INTEGER DEFAULT 0,
      due_date TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_mvp_deal ON mvp_tasks(deal_id)`,
    `CREATE INDEX IF NOT EXISTS idx_mvp_status ON mvp_tasks(deal_id, status)`,
    `CREATE TABLE IF NOT EXISTS metrics_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id INTEGER NOT NULL,
      snapshot_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      key_metrics TEXT,
      traction_score REAL,
      traction_formula_version INTEGER,
      ai_review TEXT,
      created_by INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS idx_metrics_deal ON metrics_snapshots(deal_id, snapshot_date)`,
    `CREATE TABLE IF NOT EXISTS decision_gates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id INTEGER NOT NULL,
      gate_type TEXT NOT NULL DEFAULT 'traction_review',
      status TEXT NOT NULL DEFAULT 'pending',
      ai_recommendation TEXT,
      ai_explanation TEXT,
      ai_confidence REAL,
      final_decision TEXT,
      decided_by INTEGER,
      decided_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_gates_deal ON decision_gates(deal_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_gates_status ON decision_gates(status)`,
  ];
  for (const s of stmts) { try { await env.DB.prepare(s).run(); } catch {} }
  // workflows / workflow_tasks / shared_services_log are shared with
  // networkfx, legalcap and dashboard, so they are owned by one module
  // rather than by whichever router runs first. See migration 177.
  await ensureWorkflowSchema(env);
  MIGRATED.set(bindingKey(env), true);
}

function safeJson<T>(s: any, def: T): T { try { return s ? JSON.parse(s) : def; } catch { return def; } }
const logAction = (env: Env, actionType: string, performedBy: number | null, details: any = {}) =>
  recordSharedServiceAction(env, actionType, performedBy, details);
/**
 * D766 (#2094): the decision gate's recommendation as the pressing member's
 * run (D765's page, option and record), held, guarded and charged. `refused`
 * answers a run the router refused; `text` is null when the model could not be
 * reached, and the gate keeps its rule-based recommendation.
 */
async function llmText(c: any, userId: number, dealId: number, system: string, prompt: string): Promise<{ text: string | null; refused: Response | null }> {
  const r = await runAI(c.env, {
    task: 'rail_reason', userId, maxTokens: 400,
    messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    surface: AI_SURFACE.pipeline,
    rail: railFor(c, { page: 'pipeline', option: 'review:decision-gate' }, `deal:${dealId}`),
  });
  if (r.ok) return { text: (r.output || '').trim() || null, refused: null };
  return { text: null, refused: refuseRun(c, r) };
}

/** IN2's options, as Clef reads them: the gate's three recommendations. */
const GATE_OPTIONS: Record<'spinout_ready' | 'continue' | 'iterate', string> = {
  spinout_ready: 'SPIN-OUT READY: the venture has the traction to spin out now',
  continue: 'CONTINUE: on track, keep building toward the next gate',
  iterate: 'ITERATE: change course before investing further',
};

async function getCurrentStage(env: Env, dealId: number): Promise<string | null> {
  const r: any = await env.DB.prepare(`SELECT stage_name FROM project_stages WHERE deal_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1`).bind(dealId).first();
  return r?.stage_name || null;
}

async function transitionStage(env: Env, dealId: number, newStage: string, metadata: any = {}) {
  // Atomic close + open in a single D1 batch transaction. The unique partial index
  // uq_stages_one_active enforces at most one active stage per deal at the DB level,
  // so concurrent calls are mutually exclusive (the loser's INSERT raises a constraint error).
  await env.DB.batch([
    env.DB.prepare(`UPDATE project_stages SET status = 'completed', end_date = CURRENT_TIMESTAMP WHERE deal_id = ? AND status = 'active'`).bind(dealId),
    env.DB.prepare(`INSERT INTO project_stages (deal_id, stage_name, status, metadata) VALUES (?, ?, 'active', ?)`).bind(dealId, newStage, JSON.stringify(metadata)),
  ]);
}

/**
 * D4677: a new review, the superseding of every older pending one and the move
 * into the decision_gate stage are ONE batch. An older pending gate can
 * therefore never be decided over a newer review (`decide` refuses a gate that
 * is not the deal's latest), and a failed insert leaves the old gate pending and
 * the stage where it was.
 */
export async function openGateReview(env: Env, dealId: number, aiRec: string, aiExp: string, aiConfidence: number | null): Promise<any> {
  const cur = await getCurrentStage(env, dealId);
  const batch = [
    env.DB.prepare(`UPDATE decision_gates SET status = 'superseded' WHERE deal_id = ? AND status = 'pending'`).bind(dealId),
    env.DB.prepare(`INSERT INTO decision_gates (deal_id, gate_type, status, ai_recommendation, ai_explanation, ai_confidence) VALUES (?, 'traction_review', 'pending', ?, ?, ?)`)
      .bind(dealId, aiRec, aiExp, aiConfidence),
  ];
  if (cur !== 'decision_gate') {
    batch.push(
      env.DB.prepare(`UPDATE project_stages SET status = 'completed', end_date = CURRENT_TIMESTAMP WHERE deal_id = ? AND status = 'active'`).bind(dealId),
      env.DB.prepare(`INSERT INTO project_stages (deal_id, stage_name, status, metadata) VALUES (?, 'decision_gate', 'active', json_object('gate_id', (SELECT MAX(id) FROM decision_gates WHERE deal_id = ?)))`).bind(dealId, dealId),
    );
  }
  await env.DB.batch(batch);
  return await env.DB.prepare(`SELECT * FROM decision_gates WHERE deal_id = ? ORDER BY id DESC LIMIT 1`).bind(dealId).first();
}

// Metric validation and the traction score live in services/tractionScore.ts (D4693).

// ============================================================
// PIPELINE LIST + CREATE
// ============================================================

pipeline.get('/active', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  // All KYC-approved partners can view; admins see everything; founders see only their own
  const sql = getSQL(c.env);
  // D4676: the list is exactly the set the detail read admits — the founder
  // profile this account owns through, and the ventures it is an accepted
  // member of — so nothing on a card (its metrics, its gate, its tasks) reaches
  // an account that could not open the venture. It used to return every
  // project to any account that was not a founder.
  const scope = await readablePipelineScope(c.env, user);
  const isAdmin = scope.all;
  const scopeFounderId = scope.all ? null : scope.founderId;
  const memberJson = JSON.stringify(scope.all ? [] : scope.memberIds);
  // D4677: a rejected, archived or spun-out (stage 'spun_out', set when the subsidiary goes independent) venture leaves the active board; its
  // history stays readable (`?include_closed=1`, and every per-deal route).
  const includeClosed = c.req.query('include_closed') === '1' ? 1 : 0;
  // Score column was removed from projects — it lives in score_snapshots and
  // every LP/partner read goes through getVerifiedLatestSnapshot below so the
  // hash is recomputed and the read is audited. Sandbox rows are never
  // surfaced here.
  //
  // Company scoping. The founder branch must narrow on the active company the
  // same way /projects and /dashboard do: a founder who switches company in
  // the sidebar expects this list to show only that company's projects, and
  // without the clause the switcher visibly does nothing on the Build desk.
  const companyId = scopeFounderId !== null ? await activeCompanyFor(c, user) : null;

  // KEYSET PAGE, NOT A SILENT CAP (#4701). The list used to be `LIMIT 100` with
  // nothing after it, so the 101st project was unreachable and nothing said
  // so. A page now names where it stopped (`next_cursor`) and the response
  // carries `total` for the whole authorized population, so a board can say
  // "100 of 240" instead of drawing 100 as though they were all.
  const limit = clampLimit(c.req.query('limit'), 100, 200);
  let cur: ReturnType<typeof decodeCursor>;
  try { cur = decodeCursor(c.req.query('cursor'), 2); } catch (e) { if (e instanceof Response) return e; throw e; }
  const afterA = cur ? cur[0] : null;
  const afterB = cur ? cur[1] : null;
  const baseRowsPlus = isAdmin
    ? await sql`SELECT p.id, p.name, p.sector, p.stage as project_stage, p.founder_id,
                  p.status as project_status, p.created_at
                FROM projects p WHERE (${includeClosed} = 1 OR (p.status NOT IN ('rejected', 'archived') AND p.stage != 'spun_out'))
                  AND (${afterA} IS NULL OR p.created_at < ${afterA} OR (p.created_at = ${afterA} AND p.id < ${afterB}))
                ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit + 1}`
    : await sql`SELECT p.id, p.name, p.sector, p.stage as project_stage, p.founder_id,
                  p.status as project_status, p.created_at
                FROM projects p
                WHERE ((${scopeFounderId} IS NOT NULL AND p.founder_id = ${scopeFounderId}
                         AND (${companyId} IS NULL OR p.company_id = ${companyId} OR p.company_id IS NULL))
                       OR p.id IN (SELECT value FROM json_each(${memberJson})))
                  AND (${afterA} IS NULL OR p.created_at < ${afterA} OR (p.created_at = ${afterA} AND p.id < ${afterB}))
                  AND (${includeClosed} = 1 OR (p.status NOT IN ('rejected', 'archived') AND p.stage != 'spun_out'))
                ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit + 1}`;
  const hasMore = (baseRowsPlus as any[]).length > limit;
  const baseRows = hasMore ? (baseRowsPlus as any[]).slice(0, limit) : baseRowsPlus;
  const lastBase: any = (baseRows as any[])[(baseRows as any[]).length - 1];
  const nextCursor = hasMore && lastBase ? encodeCursor([String(lastBase.created_at), Number(lastBase.id)]) : null;

  // The whole authorized population, whatever page this is.
  const [totalRow] = isAdmin
    ? await sql`SELECT COUNT(*) AS n FROM projects p WHERE (${includeClosed} = 1 OR (p.status NOT IN ('rejected', 'archived') AND p.stage != 'spun_out'))`
    : await sql`SELECT COUNT(*) AS n FROM projects p
                WHERE ((${scopeFounderId} IS NOT NULL AND p.founder_id = ${scopeFounderId}
                         AND (${companyId} IS NULL OR p.company_id = ${companyId} OR p.company_id IS NULL))
                       OR p.id IN (SELECT value FROM json_each(${memberJson})))
                  AND (${includeClosed} = 1 OR (p.status NOT IN ('rejected', 'archived') AND p.stage != 'spun_out'))`;
  const total = Number((totalRow as any)?.n ?? 0);

  // Per-project verified read: HMAC re-checked, audit row written. A row
  // with no LP-visible snapshot returns score=null (UI shows "—").
  const { getVerifiedLatestSnapshot } = await import('../services/scoreIntegrity');
  const rows = await Promise.all(
    (baseRows as Array<Record<string, unknown> & { id: number; founder_id: number | null }>).map(async (p) => {
      const verified = await getVerifiedLatestSnapshot(c.env, p.id, {
        role: user.role,
        founderId: user.founder_id ?? null,
        ownerFounderId: p.founder_id ?? null,
        userId: user.id ?? null,
      });
      return { ...p, score: verified?.row.total_score ?? null };
    }),
  );

  const ids = rows.map(r => r.id);
  if (!ids.length) { await sql.end(); return c.json({ items: [], next_cursor: null, has_more: false, total }); }
  // The child reads below are scoped to THIS PAGE's projects only, through one
  // bound id list.
  const idList = JSON.stringify(ids);

  const stages = await c.env.DB.prepare(`SELECT deal_id, stage_name, status, start_date FROM project_stages WHERE deal_id IN (SELECT value FROM json_each(?)) AND status = 'active'`).bind(idList).all();
  const stageByDeal: Record<number, any> = {};
  for (const r of (stages.results || []) as any[]) stageByDeal[r.deal_id] = r;

  const tasks = await c.env.DB.prepare(`SELECT deal_id, status, COUNT(*) as n FROM mvp_tasks WHERE deal_id IN (SELECT value FROM json_each(?)) GROUP BY deal_id, status`).bind(idList).all();
  const taskByDeal: Record<number, any> = {};
  for (const r of (tasks.results || []) as any[]) {
    taskByDeal[r.deal_id] = taskByDeal[r.deal_id] || { todo: 0, in_progress: 0, done: 0 };
    taskByDeal[r.deal_id][r.status] = r.n;
  }

  const latestMetrics = await c.env.DB.prepare(`SELECT deal_id, traction_score, key_metrics, snapshot_date FROM metrics_snapshots WHERE id IN (SELECT MAX(id) FROM metrics_snapshots WHERE deal_id IN (SELECT value FROM json_each(?)) GROUP BY deal_id)`).bind(idList).all();
  const metricByDeal: Record<number, any> = {};
  for (const r of (latestMetrics.results || []) as any[]) metricByDeal[r.deal_id] = { ...r, key_metrics: safeJson(r.key_metrics, {}) };

  const latestGates = await c.env.DB.prepare(`SELECT deal_id, status, ai_recommendation, final_decision, created_at FROM decision_gates WHERE id IN (SELECT MAX(id) FROM decision_gates WHERE deal_id IN (SELECT value FROM json_each(?)) GROUP BY deal_id)`).bind(idList).all();
  const gateByDeal: Record<number, any> = {};
  for (const r of (latestGates.results || []) as any[]) gateByDeal[r.deal_id] = r;

  const enriched = (rows as any[]).map(r => ({
    ...r,
    pipeline_stage: stageByDeal[r.id]?.stage_name || 'idea',
    pipeline_stage_started: stageByDeal[r.id]?.start_date || null,
    task_counts: taskByDeal[r.id] || { todo: 0, in_progress: 0, done: 0 },
    latest_metrics: metricByDeal[r.id] || null,
    latest_gate: gateByDeal[r.id] || null,
  }));
  await sql.end();
  return c.json({ items: enriched, next_cursor: nextCursor, has_more: hasMore, total });
});

pipeline.post('/projects', async (c) => {
  const user = await requireAuth(c);
  if (!canCreate(user)) return c.json({ error: 'Only admins or partners can create pipeline projects' }, 403);
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const invalid = validateCreateFields(c, data, {
    name: requiredText(200),
    description: optionalText(4000),
    sector: optionalText(200),
    problem_statement: optionalText(4000),
    solution: optionalText(4000),
  });
  if (invalid) return invalid;
  await ensureSchema(c.env);
  const sql = getSQL(c.env);
  const [project] = await sql`
    INSERT INTO projects (name, description, sector, stage, problem_statement, solution, status)
    VALUES (${data.name}, ${data.description || null}, ${data.sector || null}, 'idea', ${data.problem_statement || null}, ${data.solution || null}, 'intake')
    RETURNING *
  `;
  // Open the initial 'idea' stage row
  await c.env.DB.prepare(`INSERT INTO project_stages (deal_id, stage_name, status) VALUES (?, 'idea', 'active')`).bind(project.id).run();
  await sql.end();
  await logAction(c.env, 'pipeline_project_created', user.id, { deal_id: project.id, name: project.name });
  // Real-time fan-out: any admin viewing the board sees the new card immediately.
  await notifyPipelineRoom(c.env, project.id, {
    type: 'project_created',
    deal_id: project.id,
    name: project.name,
    sector: project.sector,
    stage: 'idea',
    by_user_id: user.id,
  });
  return c.json(project, 201);
});

pipeline.post('/projects/:id/advance', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const dealId = parseInt(c.req.param('id'));
  const gateOrProject = await projectFor(c, user, dealId, 'review');
  if (gateOrProject instanceof Response) return gateOrProject;
  let data: any;
  try { data = await c.req.json(); } catch { data = {}; }
  const target = data?.stage;
  if (!STAGES.includes(target)) return c.json({ error: `Invalid stage. Allowed: ${STAGES.join(', ')}` }, 400);
  await transitionStage(c.env, dealId, target, { advanced_by: user.id });
  await logAction(c.env, 'pipeline_stage_advanced', user.id, { deal_id: dealId, stage: target });
  await notifyPipelineRoom(c.env, dealId, {
    type: 'stage_advanced',
    deal_id: dealId,
    stage: target,
    by_user_id: user.id,
  });
  return c.json({ ok: true, stage: target });
});

// ============================================================
// MVP TASKS
// ============================================================

pipeline.get('/projects/:id/detail', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const dealId = parseInt(c.req.param('id'));
  // D4676: the same read rule as the list, asked before anything is read.
  const allowed = await projectFor(c, user, dealId, 'read');
  if (allowed instanceof Response) return allowed;
  const sql = getSQL(c.env);
  const [project] = await sql`SELECT * FROM projects WHERE id = ${dealId}`;
  if (!project) { await sql.end(); return c.json({ error: 'Not found' }, 404); }
  const stages = await sql`SELECT * FROM project_stages WHERE deal_id = ${dealId} ORDER BY id`;
  const tasks = await sql`SELECT * FROM mvp_tasks WHERE deal_id = ${dealId} ORDER BY status, created_at`;
  const metrics = await sql`SELECT * FROM metrics_snapshots WHERE deal_id = ${dealId} ORDER BY snapshot_date DESC LIMIT 30`;
  const gates = await sql`SELECT * FROM decision_gates WHERE deal_id = ${dealId} ORDER BY created_at DESC, id DESC LIMIT 10`;
  // The history lists are windows (30 snapshots, 10 gates), so the tab labels
  // must not read their length as the count. These are the real totals, and
  // `*_truncated` says when the list shown is not all of it (#4701).
  const [histCounts] = await sql`SELECT
      (SELECT COUNT(*) FROM metrics_snapshots WHERE deal_id = ${dealId}) AS metrics_total,
      (SELECT COUNT(*) FROM decision_gates WHERE deal_id = ${dealId}) AS gates_total`;
  const metricsTotal = Number((histCounts as any)?.metrics_total ?? (metrics as any[]).length);
  const gatesTotal = Number((histCounts as any)?.gates_total ?? (gates as any[]).length);
  await sql.end();
  return c.json({
    project,
    stages,
    tasks: (tasks as any[]).map(t => ({ ...t, ai_generated: !!t.ai_generated })),
    metrics: (metrics as any[]).map(m => ({ ...m, key_metrics: safeJson(m.key_metrics, {}) })),
    gates,
    metrics_total: metricsTotal,
    gates_total: gatesTotal,
    metrics_truncated: metricsTotal > (metrics as any[]).length,
    gates_truncated: gatesTotal > (gates as any[]).length,
    current_stage: (stages as any[]).find((s: any) => s.status === 'active')?.stage_name || 'idea',
  });
});

pipeline.post('/mvp-tasks', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const dealId = parseInt(data?.deal_id);
  if (!dealId || !data?.title) return c.json({ error: 'deal_id and title required' }, 400);
  const allowed = await projectFor(c, user, dealId, 'edit');
  if (allowed instanceof Response) return allowed;
  const r: any = await c.env.DB.prepare(`INSERT INTO mvp_tasks (deal_id, title, description, assigned_to, status, ai_generated, due_date) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`)
    .bind(dealId, String(data.title).slice(0, 300), data.description ? String(data.description).slice(0, 2000) : null, data.assigned_to || null, data.status || 'todo', data.ai_generated ? 1 : 0, data.due_date || null).first();
  await logAction(c.env, 'mvp_task_created', user.id, { deal_id: dealId, task_id: r?.id });
  return c.json(r, 201);
});

pipeline.patch('/mvp-tasks/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const id = parseInt(c.req.param('id'));
  // D4676: a task is changed through ITS venture's rule. It used to be changed
  // by id alone, so any operator could edit any venture's task.
  const task = Number.isInteger(id) && id > 0
    ? await c.env.DB.prepare('SELECT id, deal_id FROM mvp_tasks WHERE id = ?').bind(id).first<{ id: number; deal_id: number }>()
    : null;
  if (!task) return c.json({ error: 'Not found' }, 404);
  const permitted = await projectFor(c, user, Number(task.deal_id), 'edit');
  if (permitted instanceof Response) return permitted;
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const allowed: Record<string, any> = {};
  for (const k of ['title', 'description', 'status', 'assigned_to', 'due_date']) {
    if (k in data) allowed[k] = data[k];
  }
  if (!Object.keys(allowed).length) return c.json({ error: 'No valid fields' }, 400);
  const setClauses = Object.keys(allowed).map(k => `${k} = ?`).join(', ');
  const values = Object.values(allowed);
  await c.env.DB.prepare(`UPDATE mvp_tasks SET ${setClauses}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deal_id = ?`).bind(...values, id, task.deal_id).run();
  return c.json({ ok: true });
});

// ============================================================
// METRICS SNAPSHOTS
// ============================================================

pipeline.post('/metrics/snapshot', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const dealId = parseInt(data?.deal_id);
  if (!dealId) return c.json({ error: 'deal_id required' }, 400);
  const allowed = await projectFor(c, user, dealId, 'edit');
  if (allowed instanceof Response) return allowed;
  const v = validateKeyMetrics(data?.key_metrics);
  if (!v.ok) return c.json({ error: v.error }, 400);
  const km = v.clean;
  // D4693: a score out of 100 whose parts add up to 100, a part nobody recorded left out rather than scored as zero,
  // and the formula recorded beside the metrics so this score keeps its meaning if the formula changes again. Screens
  // do not print the underscore key.
  const scored = scoreTraction(km);
  const stored = { ...km, [FORMULA_KEY]: scored.formula_version };

  const r: any = await c.env.DB.prepare(`INSERT INTO metrics_snapshots (deal_id, key_metrics, traction_score, traction_formula_version, created_by) VALUES (?, ?, ?, ?, ?) RETURNING *`)
    .bind(dealId, JSON.stringify(stored), scored.score, scored.formula_version, user.id).first();
  await logAction(c.env, 'metrics_snapshot', user.id, { deal_id: dealId, score: scored.score, formula_version: scored.formula_version });
  return c.json({
    ...r, key_metrics: km, traction_score: scored.score,
    formula_version: scored.formula_version, score_max: scored.max, components: scored.components,
    components_missing: scored.missing, score_basis: scored.basis,
  }, 201);
});

// ============================================================
// DECISION GATES (AI REVIEW)
// ============================================================

pipeline.post('/decision-gate/review', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const dealId = parseInt(data?.deal_id);
  if (!dealId) return c.json({ error: 'deal_id required' }, 400);
  // D4676: the venture's rule first, so a refused account spends no quota and
  // no model run on a venture it may not review.
  const allowed = await projectFor(c, user, dealId, 'review');
  if (allowed instanceof Response) return allowed;
  const quota = await aiQuotaGate(c.env, user.id, { limit: REVIEW_RATE_LIMIT });
  if (!quota.ok) return c.json({ error: quota.error }, quota.status);

  const sql = getSQL(c.env);
  const [project] = await sql`SELECT * FROM projects WHERE id = ${dealId}`;
  if (!project) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }
  const [latestMetric] = await sql`SELECT * FROM metrics_snapshots WHERE deal_id = ${dealId} ORDER BY snapshot_date DESC LIMIT 1`;
  await sql.end();

  const km = latestMetric ? safeJson(latestMetric.key_metrics, {}) : {};
  if (latestMetric?.traction_score == null || !Number.isFinite(Number(latestMetric.traction_score))) {
    return c.json({ traction_score: null, recommendation: null, ai_recommendation: null, status: 'not_recorded', reason: 'No traction metrics snapshot recorded' });
  }
  const traction = Number(latestMetric.traction_score);
  // D4693: the formula this snapshot was scored with. A snapshot from before versions is formula 1 (a 0-110 scale); its
  // score keeps that meaning and the review says so, rather than reading it as "/100".
  const formulaVersion = latestMetric.traction_formula_version ?? formulaVersionOf(km);
  const scoreMax = scaleOf(formulaVersion);

  // Rule-based recommendation as fallback / safety floor
  let ruleRec: 'continue' | 'iterate' | 'spinout_ready';
  if (traction >= 70) ruleRec = 'spinout_ready';
  else if (traction >= 40) ruleRec = 'continue';
  else ruleRec = 'iterate';

  // #3938 (§4.2 fix 13, IN2): Clef decides, with a probability for every option; gpt-oss-120b
  // (`rail_reason`) only explains the decision Clef made. Both are the member's press (D765).
  const facts = `Project: ${project.name}\nSector: ${project.sector || 'n/a'}\nStage: ${project.stage}\nTraction Score: ${traction}/${scoreMax} (formula v${formulaVersion})\nLatest Metrics: ${JSON.stringify(Object.fromEntries(Object.entries(km).filter(([k]) => !k.startsWith('_'))))}\nProblem: ${(project.problem_statement || '').slice(0, 500)}\nSolution: ${(project.solution || '').slice(0, 500)}`;
  const rail = railFor(c, { page: 'pipeline', option: 'review:decision-gate' }, `deal:${dealId}`);
  const decided = await decide(c.env, { userId: user.id, surface: AI_SURFACE.pipeline, rail }, {
    model: CLEF, key: 'gate',
    instructions: 'A venture-studio decision gate: from the project and its latest traction metrics, which recommendation fits?',
    options: GATE_OPTIONS, text: facts,
  });
  if (!decided.ok) { const refused = refuseRun(c, decided.result); if (refused) return refused; }
  const choice = decided.ok ? decided.answer : null;

  let aiRec = ruleRec;
  let aiConfidence: number | null = null;
  let aiExp = `Rule-based: traction score ${traction}/${scoreMax} (formula v${formulaVersion}) → ${ruleRec.replace('_', ' ')}.`;
  if (choice) {
    aiRec = choice.choice as typeof ruleRec;
    aiConfidence = choice.confidence;
    const out = await llmText(c, user.id, dealId,
      'You are a venture-studio decision-gate analyst. A decision model has already chosen the recommendation; explain it in 2-3 plain sentences from the facts given. Do not change the recommendation.',
      `Recommendation: ${GATE_OPTIONS[aiRec]}\n\n${facts}`);
    if (out.refused) return out.refused;
    aiExp = out.text ? out.text.slice(0, 1000) : `Recommended ${aiRec.replace('_', ' ')} (${confidenceLine(aiConfidence)}); the explanation could not be written.`;
  }

  const gate = await openGateReview(c.env, dealId, aiRec, aiExp, aiConfidence);

  // Fan out to anyone watching this deal or the overview board.
  await notifyPipelineRoom(c.env, dealId, {
    type: 'gate_review_created',
    deal_id: dealId,
    gate_id: gate.id,
    recommendation: aiRec,
    traction_score: traction,
    by: user.id,
    ts: Date.now(),
  });

  // Auto-create a strategic oversight task for human review.
  try {
    let wf: any = await c.env.DB.prepare(`SELECT id FROM workflows WHERE template_key = 'pipeline.gate_review' AND project_id = ? LIMIT 1`).bind(dealId).first();
    if (!wf) {
      wf = await c.env.DB.prepare(`INSERT INTO workflows (type, title, description, status, project_id, template_key, owner_user_id) VALUES ('strategic', ?, 'AI-generated decision gate reviews pending human sign-off.', 'active', ?, 'pipeline.gate_review', ?) RETURNING id`)
        .bind(`Decision Gates: ${project.name}`, dealId, user.id).first();
    }
    await c.env.DB.prepare(`INSERT INTO workflow_tasks (workflow_id, title, description, status, ai_assisted, metadata) VALUES (?, ?, ?, 'todo', 1, ?)`)
      .bind(wf.id, `Review AI recommendation: ${aiRec.toUpperCase().replace('_', ' ')}`, aiExp, JSON.stringify({ kind: 'decision_gate', gate_id: gate.id, deal_id: dealId })).run();
  } catch {}

  await logAction(c.env, 'ai_call', user.id, { kind: 'decision_gate_review', deal_id: dealId });
  await logAction(c.env, 'decision_gate_review', user.id, { deal_id: dealId, gate_id: gate.id, recommendation: aiRec });
  return c.json({ ...gate, model: choice && decided.ok ? decided.model : 'rule-based', traction_score: traction, formula_version: formulaVersion, score_max: scoreMax });
});

pipeline.patch('/decision-gate/decide', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const gateId = parseInt(data?.gate_id);
  const decision = String(data?.decision || '').toLowerCase();
  if (!gateId || !['passed', 'failed', 'iterate'].includes(decision)) return c.json({ error: 'gate_id and decision (passed|failed|iterate) required' }, 400);

  // D4677: the decision and everything it moves are ONE batch.
  //  · The gate is decided only while it is `pending` AND the deal's latest gate;
  //    an obsolete review is `superseded` and refused (409 gate_superseded).
  //  · The stage, project status and history statements below match only while
  //    THIS call's decision is on the gate (`decided_at` is the call's token), so
  //    a gate cannot end up decided with the project still in its old stage, and
  //    a lost race moves nothing.
  const before: any = await c.env.DB.prepare(`SELECT id, deal_id, status FROM decision_gates WHERE id = ?`).bind(gateId).first();
  if (!before) return c.json({ error: 'Gate not found' }, 404);
  // D4676: deciding is the spin-out capability on THIS gate's venture.
  const allowed = await projectFor(c, user, Number(before.deal_id), 'spinout');
  if (allowed instanceof Response) return allowed;
  const at = new Date().toISOString().replace('T', ' ').slice(0, 23);
  const dealId = before.deal_id;
  // Every statement below carries the same literal guard: the gate is decided,
  // by this call (`decided_at` is its token), to this decision.
  const mineArgs = [gateId, decision, user.id, at];
  const closeActive = c.env.DB.prepare(`UPDATE project_stages SET status = 'completed', end_date = CURRENT_TIMESTAMP WHERE deal_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM decision_gates g WHERE g.id = ? AND g.status = ? AND g.decided_by = ? AND g.decided_at = ?)`).bind(dealId, ...mineArgs);
  const openActive = (name: string) =>
    c.env.DB.prepare(`INSERT INTO project_stages (deal_id, stage_name, status, metadata) SELECT ?, ?, 'active', json_object('gate_id', ?, 'decided_by', ?) WHERE EXISTS (SELECT 1 FROM decision_gates g WHERE g.id = ? AND g.status = ? AND g.decided_by = ? AND g.decided_at = ?)`)
      .bind(dealId, name, gateId, user.id, ...mineArgs);
  const recordCompleted = (name: string) =>
    c.env.DB.prepare(`INSERT INTO project_stages (deal_id, stage_name, status, metadata, end_date) SELECT ?, ?, 'completed', json_object('gate_id', ?, 'decided_by', ?), CURRENT_TIMESTAMP WHERE EXISTS (SELECT 1 FROM decision_gates g WHERE g.id = ? AND g.status = ? AND g.decided_by = ? AND g.decided_at = ?)`)
      .bind(dealId, name, gateId, user.id, ...mineArgs);
  const setProjectStatus = (status: string) =>
    c.env.DB.prepare(`UPDATE projects SET status = ? WHERE id = ? AND EXISTS (SELECT 1 FROM decision_gates g WHERE g.id = ? AND g.status = ? AND g.decided_by = ? AND g.decided_at = ?)`)
      .bind(status, dealId, ...mineArgs);
  const steps = [
    c.env.DB.prepare(`UPDATE decision_gates SET status = ?, final_decision = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND id = (SELECT MAX(id) FROM decision_gates WHERE deal_id = ?)`)
      .bind(decision, decision, user.id, at, gateId, dealId),
  ];
  if (decision === 'passed') {
    steps.push(closeActive, openActive('spinout_ready'), setProjectStatus('spinout'));
  } else if (decision === 'iterate') {
    // The iterate stage is history (completed at once), and the deal returns to mvp_dev.
    steps.push(closeActive, recordCompleted('iterate'), openActive('mvp_dev'));
  } else {
    steps.push(setProjectStatus('rejected'), closeActive);
  }
  const done = await c.env.DB.batch(steps);
  if (!Number((done[0] as any)?.meta?.changes)) {
    const now: any = await c.env.DB.prepare(`SELECT id, status, final_decision, decided_by FROM decision_gates WHERE id = ?`).bind(gateId).first();
    const latest: any = await c.env.DB.prepare(`SELECT MAX(id) AS id FROM decision_gates WHERE deal_id = ?`).bind(dealId).first();
    if (now?.status === 'superseded' || (now?.status === 'pending' && latest?.id !== gateId)) {
      return c.json({ error: 'gate_superseded', message: 'A newer review exists for this venture. Decide the newer one.', latest_gate_id: latest?.id ?? null }, 409);
    }
    return c.json({ error: 'Gate already decided', current: now }, 409);
  }
  const gate: any = { id: gateId, deal_id: dealId };

  await logAction(c.env, 'decision_gate_decided', user.id, { gate_id: gateId, decision, deal_id: gate.deal_id });

  // Fan out — board needs to refresh because stage and/or project status changed.
  await notifyPipelineRoom(c.env, gate.deal_id, {
    type: 'gate_decided',
    deal_id: gate.deal_id,
    gate_id: gateId,
    decision,
    by: user.id,
    ts: Date.now(),
  });

  return c.json({ ok: true, decision });
});

export default pipeline;
