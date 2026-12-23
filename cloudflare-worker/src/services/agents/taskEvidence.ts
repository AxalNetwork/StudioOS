/**
 * D10411 part 1 (#10411) — what one agent task caused, grouped under its parent task: a pure read model over rows
 * already read. No query, no write, no caller yet.
 *
 * THE PARENT is a `scope_tasks` row of the scope being read. Everything else is tied to one by a recorded link only
 * (`EVIDENCE_LINKS`, the identity map in D10411):
 *   run       `agent_task_runs.task_id`                                   → the task
 *   usage     `agent_task_runs.usage_log_id`, else `ai_rail_proposals.usage_log_id`, else a `run` event's
 *             `usage_log_id` with its `proposal_uid`                       → the run's, the proposal's task
 *   guard     `ai_usage_logs.guard_for`                                    → its parent usage row's task
 *   proposal  `ai_rail_proposals.task_id`, else `run_key` (`agent:` + the run's uid), else
 *             `agent_task_runs.proposal_uid`                                → the task
 *   event     `team_agent_events.usage_log_id`, else `proposal_uid`        → that row's task
 * A row no link ties to a task, or whose links name two different tasks, is returned as unattributed, with why. It is
 * never dropped and never placed by time: no `created_at` is read here.
 *
 * A retry is a further attempt of the same task (`agent_task_runs.attempt` > 1), not a second request: each parent is
 * one request however many attempts it took. An account fallback is what a `run` event's `accounts_tried` says
 * (attempts − 1); those earlier attempts' usage rows carry no link to the run, so they arrive here unattributed.
 *
 * ONE OWNER PER RESULT. The rows must all belong to the scope's agents. A row of another scope's agent, a row with no
 * agent, or a usage row an HQ skill evaluation names (`agent_skill_eval_results.usage_log_id`) is refused with
 * `TaskEvidenceScopeError`: a company's rows and HQ's are never merged in one result.
 *
 * Outside the D4536 skill analytics path: `skillCoverage.ts`, `skillExecutions.ts` and the HQ library route do not
 * import this file.
 */

export type EvidenceScope = { kind: 'company' | 'project'; id: number };
export type TaskRow = { id: number; uid: string; scope_kind: string; company_id: number | null; project_id: number | null };
export type AgentRow = { id: number; scope_kind: string; company_id: number | null; project_id: number | null };
export type RunRow = { id: number; uid: string; agent_id: number; task_id: number | null; attempt: number; status: string; refusal: string | null; usage_log_id: number | null; proposal_uid: string | null };
export type UsageRow = { id: number; agent_id: number | null; guard_for: number | null };
export type EventRow = { id: number; agent_id: number; kind: string; usage_log_id: number | null; proposal_uid: string | null; detail_json: string | null };
export type ProposalRow = { id: number; uid: string; agent_id: number | null; task_id: number | null; run_key: string | null; usage_log_id: number | null; status: string; decided_at: string | null; decided_by_user_id: number | null };
export type EvalResultRow = { id: number; usage_log_id: number | null };

export type EvidenceInput = {
  scope: EvidenceScope;
  agents: AgentRow[];
  tasks: TaskRow[];
  runs: RunRow[];
  usage: UsageRow[];
  events: EventRow[];
  proposals: ProposalRow[];
  /** HQ's skill evaluation results, read only to refuse their usage rows. */
  evalResults?: EvalResultRow[];
};

/** The columns and event fields each link reads, by table. The test selects exactly these from the migrated schema. */
export const EVIDENCE_LINKS = {
  scope_tasks: ['id', 'uid', 'scope_kind', 'company_id', 'project_id'],
  team_agents: ['id', 'scope_kind', 'company_id', 'project_id'],
  agent_task_runs: ['id', 'uid', 'agent_id', 'task_id', 'attempt', 'status', 'refusal', 'usage_log_id', 'proposal_uid'],
  ai_usage_logs: ['id', 'agent_id', 'guard_for'],
  team_agent_events: ['id', 'agent_id', 'kind', 'usage_log_id', 'proposal_uid', 'detail_json'],
  ai_rail_proposals: ['id', 'uid', 'agent_id', 'task_id', 'run_key', 'usage_log_id', 'status', 'decided_at', 'decided_by_user_id'],
  agent_skill_eval_results: ['id', 'usage_log_id'],
} as const;
/** The `run` event's field that counts the accounts a run tried (`agentRun.ts`). */
export const ACCOUNTS_TRIED_FIELD = 'accounts_tried';

export const EVIDENCE_KINDS = ['run', 'usage', 'guard', 'event', 'proposal'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export type Unattributed = { kind: EvidenceKind; id: number; why: 'no_link' | 'links_disagree' | 'parent_unattributed' };

export type TaskEvidence = {
  task: { id: number; uid: string };
  /** One task is one request, however many attempts it took. */
  requests: 1;
  attempts: { uid: string; attempt: number; status: string; refusal: string | null; usage_log_id: number | null }[];
  /** Attempts after the first. */
  retries: number;
  usage: number[];
  guards: number[];
  /** Earlier accounts tried, summed over the task's `run` events (`accounts_tried` − 1). */
  account_fallbacks: number;
  events: number[];
  proposal: { uid: string; status: string } | null;
  /** The person's decision on the proposal, when there is one. */
  decision: { status: 'accepted' | 'edited' | 'discarded'; decided_at: string | null; decided_by_user_id: number | null } | null;
  /** Further proposals tied to the task, past the first (normally none). */
  other_proposals: string[];
};

export type TaskEvidenceResult = {
  scope: EvidenceScope;
  parents: TaskEvidence[];
  unattributed: Unattributed[];
  /** Per record kind: `read` always equals `attributed + unattributed`. */
  counts: Record<EvidenceKind, { read: number; attributed: number; unattributed: number }>;
};

export class TaskEvidenceScopeError extends Error {
  kind: string;
  rowId: number;
  constructor(kind: string, rowId: number) { super(`${kind} ${rowId} is not this scope's`); this.kind = kind; this.rowId = rowId; }
}

const inScope = (s: EvidenceScope, r: { scope_kind: string; company_id: number | null; project_id: number | null }) =>
  r.scope_kind === s.kind && (s.kind === 'company' ? r.company_id === s.id : r.project_id === s.id);

/** The one task the links name, or why there is none. `undefined` entries are links that are absent. */
function settle(links: (number | undefined)[]): number | 'no_link' | 'links_disagree' {
  const named = [...new Set(links.filter((x): x is number => x !== undefined))];
  return named.length === 0 ? 'no_link' : named.length > 1 ? 'links_disagree' : named[0];
}

function accountsTried(detail: string | null): number {
  try {
    const n = Number(JSON.parse(detail ?? 'null')?.[ACCOUNTS_TRIED_FIELD]);
    return Number.isSafeInteger(n) && n > 1 ? n : 1;
  } catch { return 1; }
}

const DECIDED = new Set(['accepted', 'edited', 'discarded']);

/** Group a scope's rows under their parent tasks; see the header for every rule. */
export function groupTaskEvidence(input: EvidenceInput): TaskEvidenceResult {
  const { scope } = input;
  // One owner per result: every row must be the scope's.
  const agents = new Set(input.agents.filter((a) => inScope(scope, a)).map((a) => a.id));
  for (const a of input.agents) if (!agents.has(a.id)) throw new TaskEvidenceScopeError('agent', a.id);
  for (const t of input.tasks) if (!inScope(scope, t)) throw new TaskEvidenceScopeError('task', t.id);
  const own = (kind: string, rows: { id: number; agent_id: number | null }[]) => {
    for (const r of rows) if (r.agent_id == null || !agents.has(r.agent_id)) throw new TaskEvidenceScopeError(kind, r.id);
  };
  own('run', input.runs); own('usage', input.usage); own('event', input.events); own('proposal', input.proposals);
  const evaluated = new Set((input.evalResults ?? []).map((e) => e.usage_log_id).filter((x) => x != null));
  for (const u of input.usage) if (evaluated.has(u.id)) throw new TaskEvidenceScopeError('usage', u.id);

  const tasks = new Map(input.tasks.map((t) => [t.id, t]));
  const unattributed: Unattributed[] = [];
  const miss = (kind: EvidenceKind, id: number, why: Unattributed['why']) => { unattributed.push({ kind, id, why }); };

  // Runs: by task_id.
  const runTask = new Map<number, number>();
  const runByUid = new Map(input.runs.map((r) => [r.uid, r]));
  for (const r of input.runs) {
    if (r.task_id != null && tasks.has(r.task_id)) runTask.set(r.id, r.task_id); else miss('run', r.id, 'no_link');
  }
  const taskOfRun = (r: RunRow | undefined) => (r ? runTask.get(r.id) : undefined);

  // Proposals: task_id, run_key, a run's proposal_uid. Links that name two tasks are not settled by guessing.
  const proposalTask = new Map<string, number>();
  for (const p of input.proposals) {
    const byKey = p.run_key?.startsWith('agent:') ? taskOfRun(runByUid.get(p.run_key.slice(6))) : undefined;
    const byRun = input.runs.filter((r) => r.proposal_uid === p.uid).map((r) => taskOfRun(r));
    const t = settle([p.task_id != null && tasks.has(p.task_id) ? p.task_id : undefined, byKey, ...byRun]);
    if (typeof t === 'number') proposalTask.set(p.uid, t); else miss('proposal', p.id, t);
  }

  // Usage: parent rows by run, proposal or run event; guard rows by their parent.
  const usageTask = new Map<number, number>();
  const parents = input.usage.filter((u) => u.guard_for == null);
  for (const u of parents) {
    const byRun = input.runs.filter((r) => r.usage_log_id === u.id).map((r) => taskOfRun(r));
    const byProposal = input.proposals.filter((p) => p.usage_log_id === u.id).map((p) => proposalTask.get(p.uid));
    const byEvent = input.events.filter((e) => e.kind === 'run' && e.usage_log_id === u.id && e.proposal_uid)
      .map((e) => proposalTask.get(e.proposal_uid!));
    const t = settle([...byRun, ...byProposal, ...byEvent]);
    if (typeof t === 'number') usageTask.set(u.id, t); else miss('usage', u.id, t);
  }
  const usageIds = new Set(input.usage.map((u) => u.id));
  for (const g of input.usage.filter((u) => u.guard_for != null)) {
    const t = usageTask.get(g.guard_for!);
    if (t !== undefined) usageTask.set(g.id, t);
    else miss('guard', g.id, usageIds.has(g.guard_for!) ? 'parent_unattributed' : 'no_link');
  }

  // Events: by usage row, else by proposal.
  const eventTask = new Map<number, number>();
  for (const e of input.events) {
    const t = settle([e.usage_log_id != null ? usageTask.get(e.usage_log_id) : undefined, e.proposal_uid ? proposalTask.get(e.proposal_uid) : undefined]);
    if (typeof t === 'number') eventTask.set(e.id, t); else miss('event', e.id, t);
  }

  const out = new Map<number, TaskEvidence>();
  for (const t of [...input.tasks].sort((a, b) => a.id - b.id)) {
    out.set(t.id, { task: { id: t.id, uid: t.uid }, requests: 1, attempts: [], retries: 0, usage: [], guards: [], account_fallbacks: 0, events: [], proposal: null, decision: null, other_proposals: [] });
  }
  for (const r of [...input.runs].sort((a, b) => a.attempt - b.attempt || a.id - b.id)) {
    const g = out.get(runTask.get(r.id)!); if (!g) continue;
    g.attempts.push({ uid: r.uid, attempt: r.attempt, status: r.status, refusal: r.refusal, usage_log_id: r.usage_log_id });
  }
  for (const g of out.values()) g.retries = Math.max(0, g.attempts.length - 1);
  for (const u of input.usage) {
    const g = out.get(usageTask.get(u.id)!); if (!g) continue;
    (u.guard_for == null ? g.usage : g.guards).push(u.id);
  }
  for (const e of input.events) {
    const g = out.get(eventTask.get(e.id)!); if (!g) continue;
    g.events.push(e.id);
    if (e.kind === 'run') g.account_fallbacks += accountsTried(e.detail_json) - 1;
  }
  for (const p of [...input.proposals].sort((a, b) => a.id - b.id)) {
    const g = out.get(proposalTask.get(p.uid)!); if (!g) continue;
    if (g.proposal) { g.other_proposals.push(p.uid); continue; }
    g.proposal = { uid: p.uid, status: p.status };
    g.decision = DECIDED.has(p.status) ? { status: p.status as 'accepted' | 'edited' | 'discarded', decided_at: p.decided_at, decided_by_user_id: p.decided_by_user_id } : null;
  }

  const read: Record<EvidenceKind, number> = {
    run: input.runs.length, usage: parents.length, guard: input.usage.length - parents.length, event: input.events.length, proposal: input.proposals.length,
  };
  // Counted from each side separately, so a row that is neither attributed nor listed shows as a gap.
  const attributed: Record<EvidenceKind, number> = {
    run: runTask.size,
    usage: parents.filter((u) => usageTask.has(u.id)).length,
    guard: input.usage.filter((u) => u.guard_for != null && usageTask.has(u.id)).length,
    event: eventTask.size,
    proposal: input.proposals.filter((p) => proposalTask.has(p.uid)).length,
  };
  const counts = Object.fromEntries(EVIDENCE_KINDS.map((k) => (
    [k, { read: read[k], attributed: attributed[k], unattributed: unattributed.filter((x) => x.kind === k).length }]
  ))) as TaskEvidenceResult['counts'];
  return { scope, parents: [...out.values()], unattributed, counts };
}
