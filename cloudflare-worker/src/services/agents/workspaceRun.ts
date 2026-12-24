/**
 * D5566 part 5 (#5566): one coding job inside the task Workflow: start it, watch it, stop it and give its budget back.
 * `loop.ts` calls `runWorkspace` for a run whose task the owner's policy names; `terminateRun` calls `stopWorkspaceRun`
 * when a person cancels, because that ends the Workflow instance itself.
 *
 * OFF. With no broker, no host binding, no `preview` mode or no policy, `workspaceJobFor` answers null without a read and
 * every run goes on exactly as before.
 *
 * THE LEDGER DECIDES. A job succeeded only when the broker's ledger says `accepted`; the host's own word is never enough.
 *
 * THE BUDGET. The #5570 lease is given back once: for nothing when no container was ever admitted, for the whole
 * reserve otherwise (the provider reports no cost per job). It is given back only when the host confirms the container
 * is gone. When nobody can confirm that, this code keeps it; the coordinator frees it and charges the reserve once it
 * sees that the Workflow has ended (`workspaceProviderReader.ts`).
 */
import type { Env } from '../../types';
import { runByUid, type RunRow } from '../../agents/engine';
import { engineMode, haltedAll } from '../../agents/runtime';
import { optionRowIn } from './agentRun';
import { moduleOf } from './catalogue';
import { computeFailure, computeTask } from './computeBridge';
import type { TaskRow } from './tasks';
import { effectiveBook, scopeOfAgent, type AgentRow } from './teams';
import { proposeRail } from '../railProposals';
import { ACCEPT_GRACE_MS } from './workspaceBroker';
import { brokerOpen, brokerReachable, workspaceBrokerControl, workspaceBrokerPolicy, type WorkspaceJob } from './workspaceBrokerEnv';
import type { SignedArtifacts } from './workspaceBrokerContract';
import { trustedWorkspaceSpec, type ExecutionRef, type ExecutionStatus, type WorkspaceRefusal, type WorkspaceResult, type WorkspaceSpec } from './workspaceSpec';

/** The private host's entrypoint (`workspace-engine/worker/index.ts`), as the main Worker calls it. */
export type WorkspaceHostBinding = {
  create(spec: WorkspaceSpec, ticket: string): Promise<WorkspaceResult<ExecutionStatus>>;
  get(ref: ExecutionRef, ticket: string): Promise<WorkspaceResult<ExecutionStatus>>;
  terminate(ref: ExecutionRef, ticket: string): Promise<WorkspaceResult<ExecutionStatus>>;
  cleanup(ref: ExecutionRef, ticket: string): Promise<WorkspaceResult<{ cleaned: boolean }>>;
};
export type WorkspaceStep = {
  do<T>(name: string, config: unknown, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: string): Promise<void>;
};
export type WorkspaceOutcome = { ok: true; artifacts: SignedArtifacts } | { ok: false; code: string; released: boolean };

/** Each status read also renews the host's inactivity window, which is 60 seconds at most. */
export const POLL_EVERY = '20 seconds';
export const QUEUE_EVERY = '30 seconds';
/** Ten minutes for a place in #5570's queue. */
export const QUEUE_TRIES = 20;
/** The longest pilot job is 600 seconds, then the grace for its output, then room for slow steps. */
export const POLL_TRIES = 45;
/** Stopping is tried past the job's deadline, when the host's own alarm has destroyed the container. */
export const STOP_TRIES = 24;
const STEP = { retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' }, timeout: '5 minutes' } as const;

const codeOf = (r: WorkspaceRefusal) => r.code.slice(0, 64);
/** A 503 may pass, so the step is tried again. Any other refusal is an answer. */
const answer = <T>(r: WorkspaceResult<T>): WorkspaceResult<T> => {
  if (!r.ok && r.status === 503) throw new Error(`workspace_transient:${codeOf(r)}`);
  return r;
};

/** The job the owner's reviewed policy names for this task, or null. Reads nothing but the settings. */
export function workspaceJobFor(env: Env, taskId: number): WorkspaceJob | null {
  if (!env.WORKSPACE_HOST || !brokerOpen(env)) return null;
  return workspaceBrokerPolicy(env)?.jobs.find(job => job.task_id === taskId) ?? null;
}

/** The run's agent and venture, or null when its task, agent or scope is gone. */
async function scopeOfRun(env: Env, run: RunRow) {
  try {
    const { agent, scope } = await computeTask(env, run.task_id);
    const companyId = scope.kind === 'company' ? scope.id : scope.company_id;
    return companyId ? { agent, companyId, projectId: scope.kind === 'project' ? scope.id : null } : null;
  } catch (error) { if (error instanceof Response) return null; throw error; }
}
async function stopped(env: Env, run: RunRow | null): Promise<string | null> {
  if (!run || run.status !== 'running') return 'workspace_run_ended';
  return await haltedAll(env) || await engineMode(env) === 'off' ? 'workspace_halted' : null;
}

export type Started = { state: 'started' | 'waiting' } | { state: 'refused'; code: string };
/** Register the run, wait for its lease and start its one container. Safe to repeat: a job already admitted is left alone. */
export async function startWorkspace(env: Env, runUid: string): Promise<Started> {
  const refused = (code: string): Started => ({ state: 'refused', code });
  const run = await runByUid(env, runUid), over = await stopped(env, run); if (over || !run) return refused(over ?? 'workspace_run_ended');
  const job = workspaceJobFor(env, run.task_id), policy = workspaceBrokerPolicy(env); if (!job || !policy) return refused('workspace_off');
  const owner = await scopeOfRun(env, run); if (!owner) return refused('workspace_scope_refused');
  const { agent, companyId, projectId } = owner;
  const parsed = trustedWorkspaceSpec({ version: 1, tenant_id: companyId, company_id: companyId, project_id: projectId, agent_id: agent.id, task_id: run.task_id,
    run_id: run.uid, attempt: run.attempt, execution_generation: 1, idempotency_key: run.uid, artifact_sink_ref: run.uid, image_digest: policy.image.digest,
    repo_id: job.repo_id, base_sha: job.base_sha, scope_paths: job.scope_paths, cpu: job.cpu, memory_mb: job.memory_mb, disk_mb: job.disk_mb,
    max_duration_s: job.max_duration_s, allowed_regions: job.allowed_regions, allowed_providers: ['cloudflare'], network_policy: { mode: 'deny' },
    workload_class: 'coding_trusted', checkpoint_manifest_ref: null, max_cost_microusd: policy.max_cost_microusd });
  if (!parsed.ok) return refused(codeOf(parsed));
  const spec = parsed.value, broker = workspaceBrokerControl(env, companyId);
  const known = await broker.status(run.uid);
  if (known.ok && known.value.state !== 'registered') return { state: 'started' };
  const registered = answer(await broker.register(spec, { member_id: agent.sponsor_user_id, tenant_id: companyId, company_id: companyId, project_id: projectId }));
  if (!registered.ok) return refused(codeOf(registered));
  if (!registered.value.lease_held) return { state: 'waiting' };
  const ticket = answer(await broker.ticket('executor.bootstrap', spec)); if (!ticket.ok) return refused(codeOf(ticket));
  const created = answer(await env.WORKSPACE_HOST!.create(spec, ticket.value));
  return created.ok ? { state: 'started' } : refused(codeOf(created));
}

export type Watched = { state: 'running' } | { state: 'over'; code: string };
/** One look at a started job. `over` only says to stop watching; `finishWorkspace` decides how it ended. */
export async function watchWorkspace(env: Env, runUid: string, tenantId: number, now: number): Promise<Watched> {
  const over = (code: string): Watched => ({ state: 'over', code });
  const broker = workspaceBrokerControl(env, tenantId), ledger = answer(await broker.status(runUid));
  if (!ledger.ok) return over(codeOf(ledger));
  if (ledger.value.state !== 'admitted' || ledger.value.deadline === null) return over(`workspace_${ledger.value.state}`);
  if (now > ledger.value.deadline + ACCEPT_GRACE_MS) return over('workspace_timeout');
  const ended = await stopped(env, await runByUid(env, runUid)); if (ended) return over(ended);
  const ticket = answer(await broker.ticket('executor.status', ledger.value.ref)); if (!ticket.ok) return over(codeOf(ticket));
  const seen = answer(await env.WORKSPACE_HOST!.get(ledger.value.ref, ticket.value)); if (!seen.ok) return over(codeOf(seen));
  return ['queued', 'provisioning', 'running', 'checkpointing'].includes(seen.value.state) ? { state: 'running' }
    : over((seen.value.failure_code ?? `workspace_${seen.value.state}`).slice(0, 64));
}

export type Finished = { artifacts: SignedArtifacts | null; released: boolean };
/**
 * Close the ledger, make sure the container is gone, then give the lease back. Safe to repeat. Closing comes first, so
 * nothing can start or be accepted afterwards; a job accepted before that keeps its output.
 */
export async function finishWorkspace(env: Env, runUid: string, tenantId: number, now: number): Promise<Finished> {
  const broker = workspaceBrokerControl(env, tenantId);
  const closed = answer(await broker.cancel(runUid));
  if (!closed.ok) return { artifacts: null, released: true }; // Never registered: no ledger row, no lease, no container.
  const ledger = answer(await broker.status(runUid)); if (!ledger.ok) return { artifacts: null, released: false };
  const { ref, deadline, state } = ledger.value, artifacts = state === 'accepted' ? ledger.value.artifacts : null;
  const gone = deadline === null || await containerGone(env, tenantId, ref, state === 'accepted', now > deadline);
  return { artifacts, released: answer(await broker.release(runUid, gone)).ok };
}
async function containerGone(env: Env, tenantId: number, ref: ExecutionRef, accepted: boolean, late: boolean): Promise<boolean> {
  const host = env.WORKSPACE_HOST, broker = workspaceBrokerControl(env, tenantId); if (!host) return false;
  if (!accepted) {
    const ticket = answer(await broker.ticket('executor.cancel', ref)); if (!ticket.ok) return false;
    await host.terminate(ref, ticket.value); // The clean-up below says whether it worked.
  }
  const ticket = answer(await broker.ticket('executor.cleanup', ref)); if (!ticket.ok) return false;
  const cleaned = await host.cleanup(ref, ticket.value);
  // An admitted job the host never recorded has no container. A start still in flight is over once the deadline passed.
  return cleaned.ok ? cleaned.value.cleaned === true : cleaned.code === 'workspace_not_started' && late;
}

/** The whole job, as Workflow steps. Never throws for a job that failed: the outcome names why. */
export async function runWorkspace(env: Env, runUid: string, step: WorkspaceStep, clock: () => number): Promise<WorkspaceOutcome> {
  const tenantId = await step.do('workspace-scope', STEP, async () => {
    const run = await runByUid(env, runUid); return run ? (await scopeOfRun(env, run))?.companyId ?? null : null;
  });
  if (!tenantId) return { ok: false, code: 'workspace_scope_refused', released: true };
  let code = 'workspace_queue_timeout', started = false;
  try {
    for (let n = 1; n <= QUEUE_TRIES; n += 1) {
      const s = await step.do(`workspace-start-${n}`, STEP, () => startWorkspace(env, runUid));
      if (s.state === 'refused') { code = s.code; break; }
      if (s.state === 'started') { started = true; break; }
      await step.sleep(`workspace-queue-${n}`, QUEUE_EVERY);
    }
    if (started) code = 'workspace_timeout';
    for (let n = 1; started && n <= POLL_TRIES; n += 1) {
      const w = await step.do(`workspace-watch-${n}`, STEP, () => watchWorkspace(env, runUid, tenantId, clock()));
      if (w.state === 'over') { code = w.code; break; }
      await step.sleep(`workspace-wait-${n}`, POLL_EVERY);
    }
  } catch { code = 'workspace_unavailable'; } // The steps' own retries ran out. The job is still stopped below.
  let end: Finished = { artifacts: null, released: false };
  for (let n = 1; n <= STOP_TRIES; n += 1) {
    try { end = await step.do(`workspace-stop-${n}`, STEP, () => finishWorkspace(env, runUid, tenantId, clock())); }
    catch { end = { ...end, released: false }; }
    if (end.released) break;
    await step.sleep(`workspace-stop-wait-${n}`, QUEUE_EVERY);
  }
  if (!end.released) console.warn('[agents] workspace_lease_not_released');
  return end.artifacts ? { ok: true, artifacts: end.artifacts } : { ok: false, code, released: end.released };
}

/** A person cancelled the run, or its scope is going. One try that never blocks the cancel. */
export async function stopWorkspaceRun(env: Env, runUid: string, now: number): Promise<void> {
  if (!env.WORKSPACE_HOST || !brokerReachable(env)) return;
  try {
    const run = await runByUid(env, runUid), tenantId = run ? (await scopeOfRun(env, run))?.companyId : null;
    if (tenantId && (await finishWorkspace(env, runUid, tenantId, now)).released) return;
  } catch { /* reported below */ }
  console.warn('[agents] workspace_stop_unconfirmed');
}

/** The accepted output, put up for a person's decision. Nothing is pushed to GitHub, whatever they decide. One per run. */
export async function workspaceProposal(env: Env, run: RunRow, agent: AgentRow, task: TaskRow, artifacts: SignedArtifacts): Promise<string> {
  const scope = await scopeOfAgent(env, agent); if (!scope || !task.module || !task.option) throw computeFailure('workspace_scope_refused');
  const { rules } = await effectiveBook(env, scope, agent.role_key), option = optionRowIn(task.module, task.option);
  if (!moduleOf(task.module) || !rules.may_propose.includes(task.option) || !option) throw computeFailure('workspace_proposal_refused', 403);
  const proposal = await proposeRail(env, { userId: agent.sponsor_user_id, page: option.pageKey, option: option.optionKey, kind: 'draft',
    payload: { text: 'A coding job finished and its signed result is stored. Nothing has been pushed to GitHub.',
      workspace_result: { manifest_ref: artifacts.manifest_ref, manifest_sha256: artifacts.manifest_sha256 } },
    agentId: agent.id, taskId: task.id, runKey: `agent:${run.uid}` });
  return proposal.uid;
}
