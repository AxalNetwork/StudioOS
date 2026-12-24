/**
 * D5566 part 3 (#5566): the broker's gate, its D1 and R2 wiring, and the client that reaches a tenant's broker object.
 *
 * THE GATE. A call reaches the object only on the preview Worker (`ENVIRONMENT` is `preview`), never on a branch, and only
 * with `WORKSPACE_BROKER_STATE` bound. Anything that admits work, issues a bootstrap or collect ticket or accepts output
 * also needs `WORKSPACE_BROKER_MODE` to be exactly `preview` and a policy that reads whole. Stopping, status and clean-up
 * need neither, so switching admission off never strands an execution. No table of `wrangler.toml` sets any of these, so
 * today every call answers `workspace_broker_unavailable` before any object, lease or bucket is touched.
 *
 * NOTHING IS ASSUMED. A missing binding, an unreadable answer or a failed read is a refusal.
 */
import { z } from 'zod';
import type { Env, User } from '../../types';
import { engineMode, haltedAll } from '../../agents/runtime';
import { runByUid } from '../../agents/engine';
import { doNamespace } from '../../util/doNamespace';
import { requireCapability } from '../agentCapabilities';
import { putContentAddressedRecord } from '../recordStore';
import { assertStorageRoom, noteStorageLanded } from '../storageRoom';
import { authorizationRevision, computeTask } from './computeBridge';
import { canRead } from './teams';
import { workspaceAdmissionClient } from './workspaceAdmissionClient';
import { isControlAudience, type BrokerLease, type BrokerPolicy, type LedgerRow, type LedgerState, type StagedObject } from './workspaceBroker';
import { workspaceHash, type Materialization, type SignedArtifacts, type WorkspaceBroker } from './workspaceBrokerContract';
import { containmentEvidenceSchema } from './workspaceContainment';
import { fetchWithTimeout } from '../../util/fetchWithTimeout';
import { jobCommands, workspaceCodeBundle } from './workspaceCodeBundle';
import type { WorkspaceAudience, WorkspaceImageEvidence, WorkspaceProviderEvidence, WorkspaceSponsor } from './workspaceSecurity';
import { workspaceRefusal, type ExecutionRef, type WorkspaceResult, type WorkspaceSpec } from './workspaceSpec';

export type WorkspaceBrokerEnv = Pick<Env, 'WORKSPACE_BROKER_STATE' | 'WORKSPACE_BROKER_MODE' | 'WORKSPACE_BROKER_POLICY_JSON' | 'ENVIRONMENT' | 'BRANCH_CODE' | 'BRANCH_DO_JURISDICTION'>;
/** Owner-reviewed server settings, never request fields. */
export type WorkspaceBrokerPolicy = { image: WorkspaceImageEvidence; image_ref: string; provider: WorkspaceProviderEvidence; max_cost_microusd: number;
  /** What a job runs, in order. The pilot runs only commands the owner reviewed (part 4). */
  commands: string[][];
  /** The reviewed tasks that run as coding jobs (part 5). None when the policy names none. */
  jobs: WorkspaceJob[] };
const jobSchema = z.object({ task_id: z.number().int().positive(), repo_id: z.number().int().positive(), base_sha: z.string().regex(/^[a-f0-9]{40}$/),
  scope_paths: z.array(z.string()).min(1).max(64), cpu: z.number().positive(), memory_mb: z.number().int().positive(), disk_mb: z.number().int().positive(),
  max_duration_s: z.number().int().positive().max(600), allowed_regions: z.array(z.string()).min(1) }).strict();
/** One reviewed job. The WorkspaceSpec contract checks the values again before anything starts. */
export type WorkspaceJob = z.infer<typeof jobSchema>;
const jobsSchema = z.array(jobSchema).max(20).refine(jobs => new Set(jobs.map(job => job.task_id)).size === jobs.length).default([]);

/** The policy, or null when any part is missing or unapproved. The security service checks the evidence again at each use. */
export function workspaceBrokerPolicy(env: Pick<Env, 'WORKSPACE_BROKER_POLICY_JSON'>): WorkspaceBrokerPolicy | null {
  try {
    const p: WorkspaceBrokerPolicy = JSON.parse(env.WORKSPACE_BROKER_POLICY_JSON ?? 'null');
    if (!p || !/^sha256:[a-f0-9]{64}$/.test(p.image?.digest) || p.image.signature_verified !== true || p.image.provenance_verified !== true
      || p.image.sbom_verified !== true || p.image.scan_passed !== true || p.image.revoked !== false
      || !/^registry\.cloudflare\.com\/[A-Za-z0-9_./:-]+@sha256:[a-f0-9]{64}$/.test(p.image_ref) || !p.image_ref.endsWith('@' + p.image.digest)
      || !Number.isSafeInteger(p.max_cost_microusd) || p.max_cost_microusd < 1 || !jobCommands(p.commands) || p.provider?.capabilities?.provider !== 'cloudflare') return null;
    const containment = containmentEvidenceSchema.safeParse(p.provider.containment);
    const jobs = jobsSchema.safeParse(p.jobs);
    return jobs.success && containment.success && containment.data.source === 'owner_registry' && containment.data.provider === 'cloudflare' ? { ...p, jobs: jobs.data } : null;
  } catch { return null; }
}
/** The preview Worker with the state bound. A branch never qualifies. */
export const brokerReachable = (env: WorkspaceBrokerEnv): boolean => env?.ENVIRONMENT === 'preview' && !env.BRANCH_CODE && Boolean(env.WORKSPACE_BROKER_STATE);
/** Whether new work may be admitted and output accepted. */
export const brokerOpen = (env: WorkspaceBrokerEnv): boolean => brokerReachable(env) && env.WORKSPACE_BROKER_MODE === 'preview' && workspaceBrokerPolicy(env) !== null;

/** One object per tenant: its keys, grants and ledger are never shared. */
export const brokerObjectName = (tenantId: number): string => `workspace-broker:tenant:${tenantId}:v1`;

export const BROKER_OPS = ['register', 'ticket', 'admit', 'accept', 'cancel', 'revoke', 'release', 'status', 'publicKey'] as const;
export type BrokerOp = typeof BROKER_OPS[number];
/** Which gate a call needs: true when it only stops, reads or cleans up. */
export function brokerControlCall(op: BrokerOp, args: unknown[]): boolean {
  if (op === 'ticket') return isControlAudience(args[0]);
  if (op === 'admit') return isControlAudience(args[1]);
  return op === 'cancel' || op === 'revoke' || op === 'release' || op === 'status' || op === 'publicKey';
}

const unavailable = () => workspaceRefusal('workspace_broker_unavailable', 503);
const isResult = (v: unknown): v is WorkspaceResult<unknown> => Boolean(v) && typeof v === 'object'
  && ((v as { ok?: unknown }).ok === true ? 'value' in (v as object) : (v as { ok?: unknown }).ok === false && typeof (v as { code?: unknown }).code === 'string');

async function call<T>(env: WorkspaceBrokerEnv, tenantId: unknown, op: BrokerOp, args: unknown[]): Promise<WorkspaceResult<T>> {
  if (!(brokerControlCall(op, args) ? brokerReachable(env) : brokerOpen(env))) return unavailable();
  if (!Number.isSafeInteger(tenantId) || (tenantId as number) < 1) return workspaceRefusal('wrong_tenant_object', 403);
  try {
    const ns = doNamespace(env, env.WORKSPACE_BROKER_STATE!);
    const res = await ns.get(ns.idFromName(brokerObjectName(tenantId as number))).fetch('https://workspace-broker/op', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, tenant_id: tenantId, args }) });
    if (res.status !== 200) return unavailable();
    const body: unknown = await res.json();
    return isResult(body) ? body as WorkspaceResult<T> : unavailable();
  } catch { return unavailable(); }
}
const tenantOf = (target: unknown) => (target as { tenant_id?: unknown } | null)?.tenant_id;

/** The two calls the private host may make. `rpc/index.ts` exposes these and nothing else. */
export const workspaceHostBroker = (env: WorkspaceBrokerEnv): WorkspaceBroker => ({
  admit: (ticket, audience, target) => call(env, tenantOf(target), 'admit', [ticket, audience, target]),
  accept: (spec, output) => call(env, tenantOf(spec), 'accept', [spec, output]),
});
/** For the main Worker's own engine code (`workspaceRun.ts`). No route and no RPC method reaches it. */
export const workspaceBrokerControl = (env: WorkspaceBrokerEnv, tenantId: number) => ({
  register: (spec: WorkspaceSpec, sponsor: WorkspaceSponsor) => call<{ ref: ExecutionRef; lease_held: boolean }>(env, tenantId, 'register', [spec, sponsor]),
  ticket: (audience: WorkspaceAudience, target: WorkspaceSpec | ExecutionRef) => call<string>(env, tenantId, 'ticket', [audience, target]),
  cancel: (runId: string) => call<{ state: LedgerState }>(env, tenantId, 'cancel', [runId]),
  revoke: (runId: string) => call<{ state: LedgerState }>(env, tenantId, 'revoke', [runId]),
  release: (runId: string, containerGone: boolean) => call<{ released: true }>(env, tenantId, 'release', [runId, containerGone]),
  status: (runId: string) => call<{ ref: ExecutionRef; state: LedgerState; deadline: number | null; artifacts: SignedArtifacts | null }>(env, tenantId, 'status', [runId]),
  publicKey: () => call<{ key_id: string; public_key: string }>(env, tenantId, 'publicKey', []),
});

/** What the broker reads from the policy. */
export function brokerPolicyOf(env: WorkspaceBrokerEnv): BrokerPolicy | null {
  const p = brokerOpen(env) ? workspaceBrokerPolicy(env) : null;
  return p && { image_ref: p.image_ref, image_digest: p.image.digest, capabilities: p.provider.capabilities, max_cost_microusd: p.max_cost_microusd };
}

/**
 * The sponsor's authority over this run, read from D1 at every issue and redemption (as `authorizeCompute` does for
 * D4557). Starting and accepting need the run running under the agent's `code.commit`, with the engine on. Stopping and
 * clean-up need only the same active sponsor who can still read the scope. Any failed read refuses. `approved` is always
 * false: the broker never approves a publish.
 */
export async function authorizeWorkspace(env: Env, sponsor: WorkspaceSponsor, spec: WorkspaceSpec, audience: WorkspaceAudience): Promise<{ allowed: boolean; revision: number; approved: boolean }> {
  const refused = { allowed: false, revision: 1, approved: false };
  try {
    const run = await runByUid(env, spec.run_id), { task, agent, scope } = await computeTask(env, spec.task_id);
    const user = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(sponsor.member_id).first<User>();
    const companyId = scope.kind === 'company' ? scope.id : scope.company_id, projectId = scope.kind === 'project' ? scope.id : null;
    if (!user || !run || agent.id !== spec.agent_id || agent.sponsor_user_id !== user.id || run.agent_id !== agent.id || run.task_id !== task.id
      || run.attempt !== spec.attempt || !companyId || companyId !== spec.company_id || projectId !== spec.project_id
      // An agent's tenant is its company here, as in D4557's compute bridge.
      || spec.tenant_id !== companyId || (projectId !== null && run.admitted_company_id !== companyId) || !await canRead(env, scope, user)) return refused;
    if (!isControlAudience(audience)) {
      if (agent.status !== 'active' || run.status !== 'running' || task.status !== 'in_progress' || env.TEAM_AGENTS_ENABLED !== 'true'
        || await haltedAll(env) || ['off', 'paused'].includes(await engineMode(env)) || !(await requireCapability(env, agent, 'code.commit')).ok) return refused;
    }
    const revision = await authorizationRevision(env, user.id);
    return revision === null ? refused : { allowed: true, revision, approved: false };
  } catch { return refused; }
}

/** #5570's lease for the run, reserving the spec's whole cost cap. Asking again returns the same slot. */
export async function workspaceLease(env: Env, spec: WorkspaceSpec, region: string, now: number): Promise<WorkspaceResult<BrokerLease>> {
  const slot = await workspaceAdmissionClient(env, { tenantId: spec.tenant_id, companyId: spec.company_id, projectId: spec.project_id }).admission.request({ run_uid: spec.run_id,
    tenant_id: spec.tenant_id, agent_id: spec.agent_id, provider: 'cloudflare', region, compute_reserve_microusd: spec.max_cost_microusd });
  if (!slot.ok) return workspaceRefusal(slot.code, slot.status);
  const { state, lease_expires_at, generation } = slot.value;
  return { ok: true, value: { held: state === 'admitted' && lease_expires_at !== null && lease_expires_at > now,
    budget_ref: `lease-${await workspaceHash(new TextEncoder().encode(JSON.stringify([spec.tenant_id, spec.run_id, generation])))}` } };
}

/**
 * Give the run's #5570 slot back. Asking first returns the slot's generation; a slot still waiting is withdrawn, because
 * nothing ran. Settling twice returns the first bill. Any refusal is passed on and the slot counts as held.
 */
export async function releaseWorkspaceLease(env: Env, spec: WorkspaceSpec, region: string, ran: boolean): Promise<WorkspaceResult<{ released: true }>> {
  const { admission } = workspaceAdmissionClient(env, { tenantId: spec.tenant_id, companyId: spec.company_id, projectId: spec.project_id });
  const slot = await admission.request({ run_uid: spec.run_id, tenant_id: spec.tenant_id, agent_id: spec.agent_id, provider: 'cloudflare', region,
    compute_reserve_microusd: spec.max_cost_microusd });
  // The coordinator answers for a slot it holds before it checks these, so each one means there is no slot.
  if (!slot.ok) return ['admission_halted', 'admission_queue_full', 'tenant_queue_full'].includes(slot.code) ? { ok: true, value: { released: true } } : workspaceRefusal(slot.code, slot.status);
  let state = slot.value.state;
  if (state === 'waiting') {
    const left = await admission.withdraw(spec.run_id, slot.value.generation); if (!left.ok) return workspaceRefusal(left.code, left.status);
    state = left.value.state;
  }
  if (state === 'withdrawn') return { ok: true, value: { released: true } };
  const bill = await admission.settle(spec.run_id, slot.value.generation, ran ? 'unavailable' : 0);
  return bill.ok ? { ok: true, value: { released: true } } : workspaceRefusal(bill.code, bill.status);
}

/** The job's code from the venture's approved repository (part 4). No signer bound, no code: every start is refused. */
export async function materializeWorkspace(env: Env, spec: WorkspaceSpec, now: () => number): Promise<Materialization | null> {
  const policy = brokerOpen(env) ? workspaceBrokerPolicy(env) : null;
  if (!policy || !env.WORKSPACE_GIT_SIGNER) return null;
  return workspaceCodeBundle({ db: env.DB, signer: env.WORKSPACE_GIT_SIGNER, commands: policy.commands, fetch: (input, init) => fetchWithTimeout(input, init, 30_000), now }, spec);
}

/** Store accepted output under its own digest. Write-once by content: a repeat stores the same bytes, never others. */
export async function stageWorkspaceObjects(env: Env, row: LedgerRow, objects: StagedObject[]): Promise<void> {
  if (!env.FILES) throw new Error('workspace_storage_unbound');
  const member = row.sponsor.member_id;
  const room = await assertStorageRoom(env, { userId: member }, objects.reduce((n, o) => n + o.bytes.length, 0), { id: member });
  if (['unreadable', 'no_owner'].includes(room.passed)) throw new Error('workspace_storage_unreadable');
  for (const object of objects) {
    const key = `workspace-artifacts/${row.spec.tenant_id}/${row.ref.execution_id}/sha256/${object.sha256}`;
    const stored = await putContentAddressedRecord(env.FILES, key, object.bytes, object.sha256, { customMetadata: { owner_user_id: String(member), run_uid: row.spec.run_id } });
    if (!stored) throw new Error('workspace_storage_refused');
  }
  await noteStorageLanded(env, room);
}

/** One `activity_logs` row per grant and ledger change: ids and the event, never a ticket, a key or output. */
export async function auditWorkspace(env: Env, projectOf: number | null, event: { action: string; run_id: string; generation: number; member_id: number }): Promise<void> {
  await env.DB.prepare('INSERT INTO activity_logs (project_id, user_id, action, details, actor) VALUES (?, ?, ?, ?, ?)')
    .bind(projectOf, event.member_id, 'workspace_broker_security', JSON.stringify({ event: event.action, run_uid: event.run_id, generation: event.generation }), 'workspace_broker').run();
}
