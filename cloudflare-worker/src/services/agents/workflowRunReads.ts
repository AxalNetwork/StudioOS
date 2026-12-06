/**
 * D4535 part 3 (#4535): HQ's read of skill workflow runs, across every scope, for the Super Admin run timeline
 * (canvas D4137-p5, SA25 to SA31). Read only: it starts, cancels, retries and decides nothing.
 *
 * WHAT IT READS. A run is `agent_skill_workflow_runs` and the plan it froze (`plan_json`, never rewritten); a
 * node's stored state is its `agent_skill_workflow_run_nodes` row, and a node with no row has not started; a
 * node's attempts are the `agent_task_runs` rows of that row's `task_id`, with the model and the charge from
 * their `ai_usage_logs` row. Why a node has not started is the workflow's own `readiness()` over the stored
 * states, so the page never works it out again.
 *
 * WHAT IT DOES NOT SAY. A figure with no row is null ("Not recorded"), never 0: an attempt with no usage row has
 * no model and no charge, an attempt with no `started_at` has no start (its `admitted_at` is not one), and node,
 * run and per-version cost totals are not computed (#4536 owns cost by version). The final brief is read as "not assembled" unless the run recorded a brief proposal; the brief's
 * sections are not read here (the artifact read is the execution slice's). No answer carries an email.
 *
 * Who may call it is the route's check (`requireSuperAdmin`, routes/admin_workflow_runs.ts).
 */
import type { Env } from '../../types';
import { readiness, type NodeOutcome, type NodeState, type PlannedNode, type RunPlan } from './skillWorkflow';
import { personaOf } from './personas';

export const RUNS_PAGE = 50;
const RUN_UID_RE = /^[0-9a-f]{32}$/;
const NODE_STATES: readonly NodeState[] = ['pending', 'running', 'waiting_approval', 'succeeded', 'failed', 'skipped', 'cancelled'];

const parse = <T>(json: string | null | undefined, fallback: T): T => { try { const v = JSON.parse(json ?? ''); return v ?? fallback; } catch { return fallback; } };
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

type RunRow = {
  id: number; uid: string; status: string; scope_kind: 'company' | 'project'; company_id: number | null; project_id: number | null;
  plan_json: string; cancel_requested_at: string | null; brief_proposal_uid: string | null; brief_artifact_key: string | null;
  created_at: string; ended_at: string | null; started_uid: string | null; started_name: string | null;
  company_name: string | null; project_name: string | null; workflow_name: string | null; version: number | null; definition_hash: string | null;
};

const RUN_SELECT = `SELECT r.id, r.uid, r.status, r.scope_kind, r.company_id, r.project_id, r.plan_json, r.cancel_requested_at,
    r.brief_proposal_uid, r.brief_artifact_key, r.created_at, r.ended_at,
    u.uid AS started_uid, u.name AS started_name,
    COALESCE(c.company_name, pc.company_name) AS company_name, p.name AS project_name,
    json_extract(v.definition_json, '$.name') AS workflow_name, v.version, v.definition_hash
  FROM agent_skill_workflow_runs r
  LEFT JOIN agent_skill_workflow_versions v ON v.id = r.version_id
  LEFT JOIN users u ON u.id = r.started_by
  LEFT JOIN company_profiles c ON r.scope_kind = 'company' AND c.id = r.company_id
  LEFT JOIN projects p ON r.scope_kind = 'project' AND p.id = r.project_id
  LEFT JOIN company_profiles pc ON pc.id = p.company_id`;
// Two whole queries, so nothing is interpolated into a prepared statement (check-sql-prepare).
const RUN_LIST_SQL = RUN_SELECT + ' WHERE (? IS NULL OR r.id < ?) ORDER BY r.id DESC LIMIT ?';
const RUN_ONE_SQL = RUN_SELECT + ' WHERE r.uid = ?';

const scopeOf = (r: RunRow) => ({ kind: r.scope_kind, company_name: r.company_name ?? null, project_name: r.scope_kind === 'project' ? r.project_name ?? null : null });
const person = (uid: string | null, name: string | null) => (uid ? { uid, name: name ?? null } : null);

type NodeRow = { run_id: number; node_key: string; task_id: number; state: string; reason: string | null; output_artifact_key: string | null; evidence_refs_json: string };

async function nodeRows(env: Env, runIds: number[]): Promise<NodeRow[]> {
  if (!runIds.length) return [];
  return (await env.DB.prepare(`SELECT run_id, node_key, task_id, state, reason, output_artifact_key, evidence_refs_json
      FROM agent_skill_workflow_run_nodes WHERE run_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(runIds)).all<NodeRow>()).results ?? [];
}

/** The node counts a list row shows: one per stored state, and the planned nodes with no row as `not_started`. */
function counts(plan: RunPlan, rows: NodeRow[]) {
  const out: Record<string, number> = { not_started: 0, ...Object.fromEntries(NODE_STATES.map((s) => [s, 0])) };
  const by = new Map(rows.map((n) => [n.node_key, n.state]));
  for (const n of plan.nodes ?? []) {
    const s = by.get(n.key);
    if (!s) out.not_started += 1; else out[s] = (out[s] ?? 0) + 1;
  }
  return out;
}

/**
 * Every scope's runs, newest first, `RUNS_PAGE` at a time. `cursor` is the last row's opaque id from the page
 * before. A run whose plan cannot be parsed is listed with `plan_unreadable: true`, never dropped.
 */
export async function listWorkflowRuns(env: Env, opts: { cursor?: string | null } = {}) {
  const after = num(opts.cursor);
  const rows = (await env.DB.prepare(RUN_LIST_SQL).bind(after, after, RUNS_PAGE + 1).all<RunRow>()).results ?? [];
  const page = rows.slice(0, RUNS_PAGE);
  const nodes = await nodeRows(env, page.map((r) => r.id));
  return {
    runs: page.map((r) => {
      const plan = parse<RunPlan | null>(r.plan_json, null);
      const ok = !!plan && Array.isArray(plan.nodes);
      return {
        uid: r.uid, status: r.status,
        workflow: { slug: ok ? plan!.workflow?.slug ?? null : null, name: r.workflow_name ?? null, version: r.version ?? null },
        scope: scopeOf(r), started_by: person(r.started_uid, r.started_name), started_at: r.created_at, ended_at: r.ended_at,
        cancel_requested_at: r.cancel_requested_at,
        nodes: ok ? counts(plan!, nodes.filter((n) => n.run_id === r.id)) : null,
        plan_unreadable: !ok,
      };
    }),
    next_cursor: rows.length > RUNS_PAGE ? String(page[page.length - 1].id) : null,
  };
}

type AttemptRow = {
  task_id: number; uid: string; attempt: number; status: string; refusal: string | null; proposal_uid: string | null;
  created_at: string; started_at: string | null; ended_at: string | null; usage_log_id: number | null; model: string | null; charged_microusd: number | null;
};

const failureWords = (n: PlannedNode) => {
  const f = n.failure as { on_failure?: string; then?: string } | undefined;
  if (!f?.on_failure) return null;
  if (f.on_failure === 'fallback') return { on_failure: 'fallback', then: f.then ?? null };
  return { on_failure: f.on_failure, then: null };
};

/**
 * One run as the timeline draws it: the header, the plan's budget (a ceiling, not spend), the levels, each
 * node with its stored state, why it has not started, its policy and its attempts, and the brief's state.
 * Null when there is no such run.
 */
export async function workflowRunDetail(env: Env, uid: string) {
  if (typeof uid !== 'string' || !RUN_UID_RE.test(uid)) return null;
  const r = await env.DB.prepare(RUN_ONE_SQL).bind(uid).first<RunRow>();
  if (!r) return null;
  const head = {
    uid: r.uid, status: r.status,
    workflow: { slug: null as string | null, name: r.workflow_name ?? null, version: r.version ?? null, definition_hash: r.definition_hash ?? null },
    scope: scopeOf(r), started_by: person(r.started_uid, r.started_name), started_at: r.created_at, ended_at: r.ended_at,
    cancel_requested_at: r.cancel_requested_at,
  };
  const plan = parse<RunPlan | null>(r.plan_json, null);
  if (!plan || !Array.isArray(plan.nodes) || !Array.isArray(plan.levels)) return { run: head, plan_unreadable: true as const };
  head.workflow.slug = plan.workflow?.slug ?? null;

  const rows = await nodeRows(env, [r.id]);
  const byKey = new Map(rows.map((n) => [n.node_key, n]));
  const taskIds = rows.map((n) => n.task_id);
  let attempts: AttemptRow[] = [];
  let attemptsUnreadable = false;
  if (taskIds.length) {
    try {
      attempts = (await env.DB.prepare(`SELECT t.task_id, t.uid, t.attempt, t.status, t.refusal, t.proposal_uid, t.created_at, t.started_at, t.ended_at,
          t.usage_log_id, u.model, u.charged_microusd
        FROM agent_task_runs t LEFT JOIN ai_usage_logs u ON u.id = t.usage_log_id
        WHERE t.task_id IN (SELECT value FROM json_each(?)) ORDER BY t.task_id, t.attempt`).bind(JSON.stringify(taskIds)).all<AttemptRow>()).results ?? [];
    } catch { attemptsUnreadable = true; }
  }

  // Names for the plan's skills and agents, read once; a missing row is a null name, never a guess.
  const skillUids = [...new Set(plan.nodes.map((n) => n.skill?.uid).filter((x): x is string => typeof x === 'string'))];
  const agentUids = [...new Set(plan.nodes.map((n) => n.agent_uid).filter((x): x is string => typeof x === 'string'))];
  const skills = new Map((skillUids.length ? (await env.DB.prepare(`SELECT uid, slug, name FROM agent_skills WHERE uid IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(skillUids)).all<{ uid: string; slug: string; name: string }>()).results ?? [] : []).map((s) => [s.uid, s]));
  const agents = new Map((agentUids.length ? (await env.DB.prepare(`SELECT uid, first_name, last_name, persona_key FROM team_agents WHERE uid IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(agentUids)).all<{ uid: string; first_name: string | null; last_name: string | null; persona_key: string | null }>()).results ?? [] : [])
    .map((a) => [a.uid, personaOf(a.persona_key)?.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || null]));

  const outcomes: Record<string, NodeOutcome> = {};
  for (const n of rows) if ((NODE_STATES as readonly string[]).includes(n.state)) outcomes[n.node_key] = { state: n.state as NodeState };
  const ready = readiness(plan, outcomes, { cancelled: !!r.cancel_requested_at || r.status === 'cancelled' });
  const why = new Map(ready.nodes.map((x) => [x.key, x]));

  const nodes = plan.nodes.map((n) => {
    const row = byKey.get(n.key);
    const own = row ? attempts.filter((a) => a.task_id === row.task_id) : [];
    const allowed = Number.isInteger(n.max_retries) ? n.max_retries + 1 : null;
    return {
      key: n.key, title: n.title, depends_on: n.depends_on ?? [],
      skill: { uid: n.skill?.uid ?? null, slug: skills.get(n.skill?.uid ?? '')?.slug ?? null, name: skills.get(n.skill?.uid ?? '')?.name ?? null, version: num(n.skill?.version) },
      role_key: n.role_key ?? null, agent: { uid: n.agent_uid ?? null, name: agents.get(n.agent_uid ?? '') ?? null },
      requested_model: n.requested_model ?? null, approval: n.approval ?? null,
      policy: { timeout_ms: num(n.timeout_ms), max_retries: num(n.max_retries), attempts_allowed: allowed, failure: failureWords(n), has_fallback: !!n.fallback },
      // No row: the node has not started. `waiting` is why, in readiness()'s code (dependencies, concurrency, run_stopped, …).
      state: row ? row.state : 'not_started',
      reason: row?.reason ?? null,
      readiness: why.get(n.key) ?? null,
      output: row ? { recorded: !!row.output_artifact_key, evidence_refs: parse<string[]>(row.evidence_refs_json, []).length } : null,
      attempts: row ? (attemptsUnreadable ? null : own.map((a) => ({
        uid: a.uid, attempt: a.attempt, status: a.status, refusal: a.refusal, proposal_uid: a.proposal_uid,
        // When the attempt was admitted, and when it started only if that was recorded: an attempt that never ran
        // has no start, and its admission time is never shown as one.
        admitted_at: a.created_at ?? null, started_at: a.started_at ?? null, ended_at: a.ended_at,
        model: a.usage_log_id == null ? null : a.model ?? null,
        charged_microusd: a.usage_log_id == null || a.charged_microusd == null ? null : Number(a.charged_microusd),
      }))) : [],
    };
  });

  return {
    run: head,
    budget: plan.budget ? {
      max_total_cost_cents: num(plan.budget.max_total_cost_cents), max_total_attempts: num(plan.budget.max_total_attempts),
      max_concurrency: num(plan.budget.max_concurrency), approval_expiry_hours: num(plan.budget.approval_expiry_hours), max_run_ms: num(plan.budget.max_run_ms),
    } : null,
    levels: plan.levels,
    nodes,
    attempts_unreadable: attemptsUnreadable,
    brief: {
      assembled: !!r.brief_proposal_uid, proposal_uid: r.brief_proposal_uid ?? null,
      notice: plan.output?.notice ?? null, approval: plan.output?.approval ?? null,
      sections: (plan.output?.sections ?? []).map((s) => ({ key: s.key, title: s.title, required: !!s.required, sources: (s.sources ?? []).map((x) => x.node) })),
    },
    // Node, run and per-version totals wait on cost by executed version (#4536); only an attempt's own charge is a figure.
    cost_totals: null,
  };
}
