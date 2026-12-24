/**
 * D5566 part 3 (#5566): the broker for the private coding host, over injected stores. It decides who may start an
 * execution, stop it and hand over its output. One instance serves one tenant (`durable-objects/workspace-broker.ts`).
 * Preview-only and unbound: `workspaceBrokerEnv.ts` holds the gate that keeps every call from reaching it.
 *
 * WHAT IT HOLDS. A ledger row per run: registered, admitted, then one of accepted, cancelled, timed_out or revoked. Only
 * an admitted execution's output is accepted, and only once: the same output again answers the first manifest, other
 * output is refused.
 *
 * WHAT IT CHECKS, each time and never from memory: the one approved image, a held #5570 lease, a one-use D5567 grant, and
 * the sponsor's current authority. Acceptance checks authority and the ledger twice, before the bytes are stored and again
 * just before the result is recorded, so a cancel or a revocation in between wins.
 *
 * THE MANIFEST is deterministic (no clock, no random value) and signed with the tenant's own Ed25519 key. Nothing here
 * writes to GitHub.
 */
import { executorEligibility, sameExecution, trustedWorkspaceSpec, workspaceRefusal, type ExecutionRef, type ExecutorCapabilities,
  type WorkspaceResult, type WorkspaceSpec } from './workspaceSpec';
import type { createWorkspaceSecurity, WorkspaceAudience, WorkspaceSponsor } from './workspaceSecurity';
import { validateWorkspaceOutput, workspaceExecutionId, workspaceHash, type Admission, type Materialization, type SignedArtifacts,
  type WorkspaceOutput } from './workspaceBrokerContract';

export type LedgerState = 'registered' | 'admitted' | 'accepted' | 'cancelled' | 'timed_out' | 'revoked';
export type LedgerRow = { spec: WorkspaceSpec; sponsor: WorkspaceSponsor; ref: ExecutionRef; state: LedgerState;
  deadline: number | null; artifacts: SignedArtifacts | null };
/** One storage transaction over one run's row. Returning a `row` writes it; a throw writes nothing. */
export interface LedgerStore {
  transaction<T>(runId: string, change: (row: LedgerRow | null) => Promise<{ row?: LedgerRow; value: T }> | { row?: LedgerRow; value: T }): Promise<T>;
}
/** The owner's reviewed settings for this pilot, as `workspaceBrokerEnv.ts` parsed them. */
export type BrokerPolicy = { image_ref: string; image_digest: string; capabilities: ExecutorCapabilities; max_cost_microusd: number };
export type BrokerLease = { held: boolean; budget_ref: string };
export type StagedObject = { sha256: string; bytes: Uint8Array };
export type BrokerDeps = {
  tenantId: number; clock(): number; policy(): BrokerPolicy | null;
  security: Pick<ReturnType<typeof createWorkspaceSecurity>, 'register' | 'issue' | 'redeem' | 'revoke'>;
  ledger: LedgerStore;
  /** Ask #5570 for the run's lease (idempotent) and say whether it is held now. */
  lease(spec: WorkspaceSpec, region: string): Promise<WorkspaceResult<BrokerLease>>;
  /** Give the lease back: for the whole reserve when a container was admitted, for nothing when none was. */
  release(spec: WorkspaceSpec, region: string, ran: boolean): Promise<WorkspaceResult<{ released: true }>>;
  /** The code bundle for the exact base commit, or null when there is none. */
  materialize(spec: WorkspaceSpec): Promise<Materialization | null>;
  /** Store the objects under their own digests. A repeat stores the same bytes again; a throw is a refusal. */
  stage(row: LedgerRow, objects: StagedObject[]): Promise<void>;
  /** Sign with the tenant's key and verify the signature with its public half before answering. */
  sign(payload: Uint8Array): Promise<{ key_id: string; signature: string; verified: boolean }>;
  audit(event: { action: string; run_id: string; generation: number; member_id: number }): Promise<void>;
};

/** How long after the job's own deadline its finished output may still arrive. */
export const ACCEPT_GRACE_MS = 60_000;
/** What the host may ask a ticket for. Upload, publish and runner audiences are never issued here. */
export const BROKER_AUDIENCES = ['executor.bootstrap', 'executor.status', 'executor.cancel', 'executor.collect', 'executor.cleanup'] as const;
const CONTROL: readonly string[] = ['executor.status', 'executor.cancel', 'executor.cleanup'];
/** Stopping and reading status stay possible when admission is switched off. */
export const isControlAudience = (audience: unknown): boolean => typeof audience === 'string' && CONTROL.includes(audience);
const NO_CAPABILITIES: ExecutorCapabilities = Object.freeze({ provider: 'cloudflare', revision: 'none', workload_classes: [], digest_pulls: false, shell: false,
  untrusted_code: false, cpu_max: 0, memory_mb_max: 0, disk_mb_max: 0, duration_s_max: 0, enforced_network_modes: [], enforced_regions: [],
  gpu: false, interrupt: false, checkpoint_restore: false, concurrency_max: null });

const no = workspaceRefusal;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isRef = (target: unknown): target is ExecutionRef => Boolean(target) && typeof target === 'object' && 'execution_id' in (target as object);
const CLOSED: Partial<Record<LedgerState, [string, 403 | 409]>> = { accepted: ['workspace_already_accepted', 409], cancelled: ['workspace_cancelled', 409],
  timed_out: ['workspace_timeout', 409], revoked: ['workspace_revoked', 403] };
const closed = (row: LedgerRow) => { const c = CLOSED[row.state]; return c ? no(c[0], c[1]) : null; };

/** The signed statement: which run, at which commit and image, produced exactly these files. Paths are sorted. */
export function workspaceManifest(row: Pick<LedgerRow, 'spec' | 'ref'>, output: WorkspaceOutput): string {
  const { spec, ref } = row;
  const files = output.changed.map(file => 'deleted' in file ? { path: file.path, deleted: true } : { path: file.path, sha256: file.sha256, size: atob(file.bytes).length })
    .sort((a, b) => a.path < b.path ? -1 : 1);
  return JSON.stringify({ version: 1, kind: 'workspace-output', tenant_id: spec.tenant_id, company_id: spec.company_id, project_id: spec.project_id,
    agent_id: spec.agent_id, task_id: spec.task_id, run_id: spec.run_id, attempt: spec.attempt, execution_generation: spec.execution_generation,
    execution_id: ref.execution_id, region: ref.region, repo_id: spec.repo_id, base_sha: spec.base_sha, image_digest: spec.image_digest, files });
}

export function createWorkspaceBroker(deps: BrokerDeps) {
  const now = () => {
    const at = deps.clock();
    if (!Number.isSafeInteger(at) || at < 0) throw new Error('Invalid broker clock');
    return at;
  };
  const read = (runId: string) => deps.ledger.transaction(runId, row => ({ value: row }));
  const event = (action: string, row: LedgerRow) => deps.audit({ action, run_id: row.spec.run_id, generation: row.spec.execution_generation, member_id: row.sponsor.member_id });
  const target = (row: LedgerRow, audience: WorkspaceAudience) => ({ run_id: row.spec.run_id, execution_generation: row.spec.execution_generation, audience });

  /** The stored row a spec or a ref names exactly. Any difference is a refusal that says nothing about the row. */
  async function locate(input: unknown): Promise<WorkspaceResult<LedgerRow>> {
    const named = input as { tenant_id?: unknown; run_id?: unknown } | null;
    if (!named || typeof named !== 'object' || named.tenant_id !== deps.tenantId) return no('wrong_tenant_object', 403);
    if (typeof named.run_id !== 'string') return no('execution_not_authorized', 403);
    const row = await read(named.run_id);
    if (!row || !(isRef(input) ? sameExecution(row.ref, input) : same(row.spec, input))) return no('execution_not_authorized', 403);
    return { ok: true, value: row };
  }
  /** The policy as it is now, against the spec: one approved image, the cost cap, what the provider can enforce. */
  function admissible(spec: WorkspaceSpec): WorkspaceResult<{ policy: BrokerPolicy; region: string }> {
    const policy = deps.policy();
    if (!policy) return no('workspace_policy_unavailable', 503);
    if (spec.workload_class !== 'coding_trusted' || spec.network_policy.mode !== 'deny' || spec.checkpoint_manifest_ref !== null) return no('workspace_pilot_policy_denied', 422);
    if (spec.image_digest !== policy.image_digest || !policy.image_ref.endsWith('@' + spec.image_digest)) return no('workspace_image_stale', 403);
    if (spec.max_cost_microusd > policy.max_cost_microusd) return no('workspace_cost_denied', 403);
    const eligible = executorEligibility(spec, policy.capabilities);
    return eligible.ok ? { ok: true, value: { policy, region: eligible.value.region } } : eligible;
  }
  async function heldLease(row: LedgerRow): Promise<WorkspaceResult<BrokerLease>> {
    const lease = await deps.lease(row.spec, row.ref.region);
    return lease.ok && lease.value.held ? lease : no('workspace_budget_unavailable', 503);
  }
  /** The sponsor, the run and the image as they stand now, through a one-use grant this broker issues to itself. */
  async function stillAuthorized(row: LedgerRow): Promise<WorkspaceResult<true>> {
    const grant = await deps.security.issue(target(row, 'executor.complete')); if (!grant.ok) return grant;
    const used = await deps.security.redeem(grant.value.token, target(row, 'executor.complete'));
    return used.ok ? { ok: true, value: true } : used;
  }
  /** Refuses unless the execution is admitted and in time; a late one is recorded as timed out. */
  const openForOutput = (runId: string) => deps.ledger.transaction<WorkspaceResult<LedgerRow>>(runId, row => {
    if (!row) return { value: no('execution_not_authorized', 403) };
    const over = closed(row); if (over) return { value: over };
    if (row.state !== 'admitted' || row.deadline === null) return { value: no('workspace_not_admitted', 403) };
    if (now() > row.deadline + ACCEPT_GRACE_MS) return { row: { ...row, state: 'timed_out' }, value: no('workspace_timeout') };
    return { value: { ok: true, value: row } };
  });
  const finish = (runId: string, state: 'cancelled' | 'revoked') => deps.ledger.transaction<WorkspaceResult<{ state: LedgerState }>>(runId, async row => {
    if (!row) return { value: no('execution_not_authorized', 403) };
    if (row.state !== 'registered' && row.state !== 'admitted') return { value: { ok: true, value: { state: row.state } } };
    await event(`workspace_execution_${state}`, row);
    return { row: { ...row, state }, value: { ok: true, value: { state } } };
  });

  return {
    /** Trusted Worker code only: record a run the engine admitted and ask for its lease. Idempotent for the same terms. */
    async register(input: unknown, sponsor: WorkspaceSponsor): Promise<WorkspaceResult<{ ref: ExecutionRef; lease_held: boolean }>> {
      const parsed = trustedWorkspaceSpec(input); if (!parsed.ok) return parsed;
      const spec = parsed.value;
      if (spec.tenant_id !== deps.tenantId) return no('wrong_tenant_object', 403);
      const ready = admissible(spec); if (!ready.ok) return ready;
      const prior = await read(spec.run_id);
      const over = prior && closed(prior); if (over) return over;
      // Refuses `run_contract_changed` when this run was registered under any other terms or sponsor.
      const registered = await deps.security.register(spec, sponsor); if (!registered.ok) return registered;
      const ref: ExecutionRef = { provider: 'cloudflare', execution_id: await workspaceExecutionId(spec), tenant_id: spec.tenant_id, run_id: spec.run_id,
        attempt: spec.attempt, execution_generation: spec.execution_generation, region: ready.value.region };
      const row = await deps.ledger.transaction(spec.run_id, current => current ? { value: current }
        : { row: { spec, sponsor, ref, state: 'registered', deadline: null, artifacts: null } as LedgerRow, value: null });
      if (row && !same(row.spec, spec)) return no('run_contract_changed');
      const lease = await deps.lease(spec, ref.region); if (!lease.ok) return lease;
      return { ok: true, value: { ref, lease_held: lease.value.held } };
    },

    /** Trusted Worker code only: a short one-use ticket for one host call. A bootstrap ticket needs the lease held. */
    async ticket(audience: WorkspaceAudience, input: unknown): Promise<WorkspaceResult<string>> {
      if (!(BROKER_AUDIENCES as readonly string[]).includes(audience)) return no('grant_policy_denied', 422);
      const found = await locate(input); if (!found.ok) return found;
      const row = found.value;
      if (audience === 'executor.bootstrap') {
        const over = closed(row); if (over) return over;
        const ready = admissible(row.spec); if (!ready.ok) return ready;
        const lease = await heldLease(row); if (!lease.ok) return lease;
      }
      const grant = await deps.security.issue(target(row, audience));
      return grant.ok ? { ok: true, value: grant.value.token } : grant;
    },

    /**
     * The host's call before each operation. A bootstrap is checked in full before the ticket is spent, then starts the
     * deadline once. Redeeming a cancel ticket closes the ledger, so output that arrives later is refused.
     */
    async admit(ticket: unknown, audience: WorkspaceAudience, input: unknown): Promise<WorkspaceResult<Admission>> {
      if (!(BROKER_AUDIENCES as readonly string[]).includes(audience)) return no('grant_policy_denied', 422);
      const found = await locate(input); if (!found.ok) return found;
      const row = found.value, bootstrap = audience === 'executor.bootstrap';
      if (bootstrap === isRef(input)) return no('execution_not_authorized', 403);
      let budget = 'budget-none', materialization: Materialization | null = null;
      if (bootstrap) {
        const over = closed(row); if (over) return over;
        const ready = admissible(row.spec); if (!ready.ok) return ready;
        const lease = await heldLease(row); if (!lease.ok) return lease;
        budget = lease.value.budget_ref;
        materialization = await deps.materialize(row.spec);
        if (!materialization) return no('workspace_materialization_unavailable', 503);
      }
      const permit = await deps.security.redeem(ticket, target(row, audience)); if (!permit.ok) return permit;
      if (!same(permit.value.spec, row.spec)) return no('execution_not_authorized', 403);
      if (bootstrap) {
        const started = await deps.ledger.transaction<WorkspaceResult<true>>(row.spec.run_id, current => {
          if (!current) return { value: no('execution_not_authorized', 403) };
          const over = closed(current); if (over) return { value: over };
          if (current.state === 'admitted') return { value: { ok: true, value: true } };
          return { row: { ...current, state: 'admitted', deadline: now() + current.spec.max_duration_s * 1000 }, value: { ok: true, value: true } };
        });
        if (!started.ok) return started;
      } else if (audience === 'executor.cancel') {
        const ended = await finish(row.spec.run_id, 'cancelled'); if (!ended.ok) return ended;
      }
      const policy = deps.policy();
      return { ok: true, value: { spec: row.spec, capabilities: policy?.capabilities ?? NO_CAPABILITIES, image_ref: policy?.image_ref ?? '', budget_ref: budget,
        ...(materialization ? { materialization } : {}) } };
    },

    /** The host's finished output. Checked again here, stored by digest, signed, and recorded once. */
    async accept(input: unknown, raw: unknown): Promise<WorkspaceResult<SignedArtifacts>> {
      const found = await locate(input); if (!found.ok) return found;
      if (isRef(input)) return no('execution_not_authorized', 403);
      const row = found.value, runId = row.spec.run_id;
      const output = await validateWorkspaceOutput(row.spec, raw); if (!output.ok) return output;
      const payload = new TextEncoder().encode(workspaceManifest(row, output.value)), manifest_sha256 = await workspaceHash(payload);
      const repeat = (current: LedgerRow): WorkspaceResult<SignedArtifacts> => current.artifacts?.manifest_sha256 === manifest_sha256
        ? { ok: true, value: current.artifacts } : no('workspace_output_conflict');
      if (row.state === 'accepted') return repeat(row);
      const open = await openForOutput(runId); if (!open.ok) return open;
      const allowed = await stillAuthorized(row); if (!allowed.ok) return allowed;
      const signed = await deps.sign(payload);
      if (signed.verified !== true) return no('workspace_signature_unavailable', 503);
      const envelope = new TextEncoder().encode(JSON.stringify({ manifest: new TextDecoder().decode(payload), key_id: signed.key_id, signature: signed.signature }));
      const envelopeSha = await workspaceHash(envelope);
      const files = new Map<string, StagedObject>();
      for (const file of output.value.changed) if (!('deleted' in file)) files.set(file.sha256, { sha256: file.sha256, bytes: Uint8Array.from(atob(file.bytes), ch => ch.charCodeAt(0)) });
      try { await deps.stage(row, [...files.values(), { sha256: envelopeSha, bytes: envelope }]); }
      catch { return no('workspace_storage_unavailable', 503); }
      const again = await stillAuthorized(row); if (!again.ok) return again;
      const artifacts: SignedArtifacts = { manifest_ref: `wm-${envelopeSha}`, checkpoint_manifest_ref: null, signature_verified: true, manifest_sha256 };
      return deps.ledger.transaction<WorkspaceResult<SignedArtifacts>>(runId, async current => {
        if (!current) return { value: no('execution_not_authorized', 403) };
        if (current.state === 'accepted') return { value: repeat(current) };
        const over = closed(current); if (over) return { value: over };
        if (current.state !== 'admitted' || current.deadline === null) return { value: no('workspace_not_admitted', 403) };
        if (now() > current.deadline + ACCEPT_GRACE_MS) return { row: { ...current, state: 'timed_out' }, value: no('workspace_timeout') };
        await event('workspace_output_accepted', current);
        return { row: { ...current, state: 'accepted', artifacts }, value: { ok: true, value: artifacts } };
      });
    },

    /** Trusted Worker code only: the run was cancelled. Works with admission off. An accepted run stays accepted. */
    cancel: (runId: string) => finish(runId, 'cancelled'),
    /** Trusted Worker code only: authority was withdrawn. Every ticket for the run dies with it. */
    async revoke(runId: string): Promise<WorkspaceResult<{ state: LedgerState }>> {
      const ended = await finish(runId, 'revoked');
      if (ended.ok) await deps.security.revoke(runId);
      return ended;
    },
    /**
     * Trusted Worker code only: give the closed run's lease back. A run that was admitted has a container somewhere, so its
     * lease is kept until the caller has the host's word that the container is gone.
     */
    async release(runId: string, containerGone: boolean): Promise<WorkspaceResult<{ released: true }>> {
      const row = await read(runId); if (!row) return no('execution_not_authorized', 403);
      if (!closed(row)) return no('workspace_not_closed');
      if (row.deadline !== null && containerGone !== true) return no('cleanup_unconfirmed');
      return deps.release(row.spec, row.ref.region, row.deadline !== null);
    },
    /** What the ledger holds for one run, for the engine's reaper. */
    async status(runId: string): Promise<WorkspaceResult<{ ref: ExecutionRef; state: LedgerState; deadline: number | null; artifacts: SignedArtifacts | null }>> {
      const row = await read(runId);
      return row ? { ok: true, value: { ref: row.ref, state: row.state, deadline: row.deadline, artifacts: row.artifacts } } : no('execution_not_authorized', 403);
    },
  };
}
