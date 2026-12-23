/**
 * D5586 part 3 (#5586): `WorkspaceAdmission` — #5570's admission coordinator. One object, by name
 * (`WORKSPACE_ADMISSION_OBJECT`), for every tenant that shares a provider quota, hosting #5570's admission control
 * (`createAdmissionControl`) and the audited swarm admission (`createAuditedSwarmAdmission`) over ONE
 * `DurableWorkspaceAdmissionStore`, so a swarm ticket and its compute lease change in the same storage. The
 * Super Admin planning route uses a separate read-only projection. Admission remains preview-only.
 *
 * DURABLE. Every policy change is one storage transaction (D5570 part 2); nothing is kept in memory between calls.
 * After each swarm change the audit is copied to D1's `swarm_admission_events` (D5586 part 2); a failed copy is
 * retried by the next call and never changes the answer.
 *
 * REFUSED: an unsupported request, an object reached by any other name (`wrong_coordinator`), arguments
 * that name another venture than the caller's (`wrong_tenant`, the client's own check again), and a uid-keyed call on
 * a lease or ticket that belongs to another venture (`lease_not_found` / `ticket_not_found`, as if it did not exist).
 * A #5570 call on a swarm ticket's lease is refused `swarm_ticket`: that lease settles through the swarm.
 *
 * LIMITS (D5586 part 6). The provider and `provider:region` caps come from D1's `swarm_provider_caps`, read on each
 * call over `COORDINATOR_LIMITS` (`readSwarmCaps`). No row, or a read that fails, leaves a provider with no cap, so a
 * compute lease waits (bounded) and is never admitted.
 *
 * VENTURE POLICY (D5586 part 7, the owner's answer D1). The coordinator reads each venture's policy from D1's
 * `swarm_venture_policies` itself (`readVenturePolicy`) for `swarm.request` and `swarm.promote`, exactly as its alarm
 * does; a caller sends no policy and cannot widen one. No row is the closed policy, so nothing is admitted; a row or
 * read that does not read whole is refused `policy_unavailable`, never assumed.
 *
 * PROVIDER READER (D5586 part 6). `reconcile` reads Cloudflare through the `AGENT_TASK` Workflow binding
 * (`cloudflareProviderReader`); every other provider reads `unknown`, and its slot keeps its place.
 *
 * ALARM (D5586 part 6, the owner's answer F1). While the state holds work (`hasAdmissionWork`: a lease waiting, held or
 * reconciling, or a swarm ticket waiting) an alarm runs one pass every `ADMISSION_TICK_MS`: reconcile, then promote
 * every waiting venture under its D1 policy (`readPromotePolicies`), then admit. With no work the alarm is deleted, so
 * an idle coordinator costs nothing. A call that leaves work sets it if none is set; arming never changes an answer.
 */
import type { Env } from '../types';
import { DurableWorkspaceAdmissionStore } from '../services/agents/workspaceAdmissionStore';
import { createAdmissionControl, holds, type AdmissionLimits, type AdmissionState, type ProviderStateReader } from '../services/agents/workspaceAdmission';
import { readPromotePolicies, readSwarmCaps, readVenturePolicy } from '../services/agents/swarmPolicyRecord';
import { readStorageUsed } from '../services/agents/swarmStorage';
import { cloudflareProviderReader } from '../services/agents/workspaceProviderReader';
import { swarmOf, ticketOwnerKey, ventureKey } from '../services/agents/swarmAdmission';
import { workspaceReference } from '../services/agents/workspaceSpec';
import { planningLease, workspacePlanning } from '../services/agents/workspacePlanning';
import { retireSwarmAdmission } from '../services/agents/swarmRetention';
import { createAuditedSwarmAdmission } from '../services/agents/swarmAudit';
import { WORKSPACE_ADMISSION_OBJECT, clientRefusal, scopeRefusal, type WorkspaceAdmissionOp } from '../services/agents/workspaceAdmissionClient';

export const COORDINATOR_LIMITS: AdmissionLimits = Object.freeze({
  halted: false, lease_ms: 60_000, per_tenant_running: 1, per_tenant_waiting: 10, max_waiting: 100,
  per_provider_running: Object.freeze({}), per_region_running: Object.freeze({}),
});

/** D5586-p6: the alarm's interval while there is work. */
export const ADMISSION_TICK_MS = 30_000;
/** Work an alarm pass can move: a lease waiting, held (it can expire) or reconciling, or a swarm ticket waiting. */
export const hasAdmissionWork = (s: AdmissionState): boolean =>
  Object.values(s.slots).some(x => x.state === 'waiting' || holds(x)) || Object.values(swarmOf(s).tickets).some(t => t.state === 'waiting');

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

export class WorkspaceAdmission implements DurableObject {
  protected readonly state: DurableObjectState;
  protected readonly env: Env;
  constructor(state: DurableObjectState, env: Env) { this.state = state; this.env = env; }

  /** The coordinator's caps: D1's cap rows over `COORDINATOR_LIMITS` (see the header). */
  protected async limits(): Promise<AdmissionLimits> { return (await readSwarmCaps(this.env, COORDINATOR_LIMITS)).limits; }
  protected clock(): number { return Date.now(); }
  /** What a provider actually runs for a lease: Cloudflare through `AGENT_TASK`, every other provider `unknown`. */
  protected observe(): ProviderStateReader { return cloudflareProviderReader(this.env); }

  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (req.method === 'GET' && (path === '/planning' || path.startsWith('/planning/leases/'))) return this.planning(path);
    if (req.method !== 'POST' || (path !== '/op' && path !== '/retire')) return json({ error: 'not_found' }, 404);
    if (path === '/retire') return this.retire();
    let body: { op?: unknown; caller?: unknown; args?: unknown };
    try { body = await req.json(); } catch { return json(clientRefusal('invalid_admission_call', 422)); }
    const name = (this.state.id as { name?: unknown })?.name;
    if (typeof name === 'string' && name !== WORKSPACE_ADMISSION_OBJECT) return json(clientRefusal('wrong_coordinator', 403));
    const refused = scopeRefusal(String(body?.op), body?.caller, body?.args);
    if (refused) return json(refused);
    let answer: unknown;
    try {
      answer = await this.apply(body.op as WorkspaceAdmissionOp, body.caller as { tenantId: number; companyId: number }, body.args as unknown[]);
    } catch {
      return json(clientRefusal('admission_unavailable', 503), 500);
    }
    await this.arm(false);
    return json(answer);
  }

  /**
   * Set the alarm while there is work and delete it when there is none. `due` (the alarm's own pass) sets the next tick;
   * a call sets one only when none is set, so it never pushes an alarm back. A failure is swallowed: arming never
   * changes an answer, and the next call or pass arms again.
   */
  protected async arm(due: boolean): Promise<void> {
    try {
      const storage = this.state.storage;
      const work = hasAdmissionWork(await new DurableWorkspaceAdmissionStore(storage).readSnapshot());
      const at = await storage.getAlarm();
      if (!work) { if (at !== null || due) await storage.deleteAlarm(); return; }
      if (due || at === null) await storage.setAlarm(this.clock() + ADMISSION_TICK_MS);
    } catch { /* see above */ }
  }

  /**
   * One pass (F1): reconcile what the providers say, promote each waiting venture under its D1 policy (a venture whose
   * policy is not recorded or does not read admits nothing), then admit waiting leases under the D1 caps. Only the
   * coordinator's own name runs it. A pass that fails rolls its transaction back and the next tick tries again.
   */
  async alarm(): Promise<void> {
    const name = (this.state.id as { name?: unknown })?.name;
    if (typeof name === 'string' && name !== WORKSPACE_ADMISSION_OBJECT) { try { await this.state.storage.deleteAlarm(); } catch { /* nothing to do */ } return; }
    try {
      const store = new DurableWorkspaceAdmissionStore(this.state.storage);
      const clock = () => this.clock();
      const admission = createAdmissionControl({ store, clock, limits: await this.limits(), observe: this.observe() });
      const swarm = createAuditedSwarmAdmission({ store, clock, admission, db: this.env.DB });
      await admission.reconcile();
      const waiting = Object.values(swarmOf(await store.readSnapshot()).tickets).filter(t => t.state === 'waiting')
        .map(t => ({ tenant_id: t.tenant_id, company_id: t.company_id }));
      if (waiting.length) await swarm.promote(await readPromotePolicies(this.env, waiting));
      await admission.admit();
    } catch { /* the next tick tries again */ }
    await this.arm(true);
  }

  private async planning(path: string): Promise<Response> {
    if (this.state.id.name !== WORKSPACE_ADMISSION_OBJECT) return json({ error: 'wrong_coordinator' }, 403);
    let uid: string | null = null;
    if (path !== '/planning') {
      try { uid = decodeURIComponent(path.slice('/planning/leases/'.length)); }
      catch { return json({ error: 'invalid_workspace_run' }, 400); }
      if (!workspaceReference(uid)) return json({ error: 'invalid_workspace_run' }, 400);
    }
    try {
      const snapshot = await new DurableWorkspaceAdmissionStore(this.state.storage).readSnapshot();
      if (uid === null) return json({ value: workspacePlanning(snapshot, await this.limits()) });
      return Object.hasOwn(snapshot.slots, uid)
        ? json({ value: planningLease(snapshot.slots[uid]) })
        : json({ error: 'lease_not_found' }, 404);
    } catch {
      return json({ error: 'planning_unavailable' }, 503);
    }
  }

  /**
   * D5586 part 4: one bounded retention call (`swarmRetention.ts`), coordinator-wide and venture-blind. It takes no
   * caller and no arguments, so nothing a request carries can widen it; the object is reached only through its binding.
   */
  private async retire(): Promise<Response> {
    const name = (this.state.id as { name?: unknown })?.name;
    if (typeof name === 'string' && name !== WORKSPACE_ADMISSION_OBJECT) return json(clientRefusal('wrong_coordinator', 403));
    try {
      return json(await retireSwarmAdmission(new DurableWorkspaceAdmissionStore(this.state.storage), () => this.clock()));
    } catch {
      return json(clientRefusal('admission_unavailable', 503), 500);
    }
  }

  private async apply(op: WorkspaceAdmissionOp, caller: { tenantId: number; companyId: number }, args: unknown[]): Promise<unknown> {
    const store = new DurableWorkspaceAdmissionStore(this.state.storage);
    const clock = () => this.clock();
    const admission = createAdmissionControl({ store, clock, limits: await this.limits(), observe: this.observe() });
    const swarm = createAuditedSwarmAdmission({ store, clock, admission, db: this.env.DB });
    const venture = { tenant_id: caller.tenantId, company_id: caller.companyId };
    const own = ventureKey(venture);
    /** Part 8: null (not read) under a closed policy, which admits nothing whatever the figure. */
    const used = async (p: { state: string }) => p.state === 'recorded' ? readStorageUsed(this.env, venture) : null;
    /**
     * The stored owner of a uid: its #5570 slot's tenant, and whether a swarm ticket holds it (and whose). A ticket that
     * retention retired (part 4) still names its venture, so its uid stays the swarm's and stays another venture's.
     */
    const ownerOf = (uid: string) => store.transaction(s => ({ slotTenant: s.slots[uid]?.tenant_id ?? null, ticket: ticketOwnerKey(swarmOf(s), uid) }));
    const [a, b, c] = args as any[];
    switch (op) {
      case 'admission.request': {
        if ((await ownerOf(String(a?.run_uid))).ticket) return clientRefusal('swarm_ticket');
        const e = await admission.enqueue(a);
        if (!e.ok) return e;
        await admission.admit();
        const slot = await store.transaction(s => {
          const x = s.slots[a.run_uid];
          return x && { state: x.state, generation: x.generation, lease_expires_at: x.lease_expires_at, compute_reserve_microusd: x.compute_reserve_microusd };
        });
        return slot ? { ok: true, value: { ...slot, duplicate: e.value.duplicate } } : clientRefusal('lease_not_found', 403);
      }
      case 'admission.settle': case 'admission.withdraw': {
        const o = await ownerOf(a);
        if (o.slotTenant !== caller.tenantId) return clientRefusal('lease_not_found', 403);
        if (o.ticket) return clientRefusal('swarm_ticket');
        return op === 'admission.settle' ? admission.release(a, b, c) : admission.cancel(a, b);
      }
      // D5586-p7, p8: the policy and the storage use are D1's, read here for the caller's own venture; the caller sends its other facts.
      case 'swarm.request': {
        const read = await readVenturePolicy(this.env, venture);
        if (read.state === 'unavailable') return clientRefusal('policy_unavailable', 503);
        return swarm.request(a, read.policy, { ...b, storage_used_bytes: await used(read) });
      }
      case 'swarm.promote': {
        const read = await readVenturePolicy(this.env, venture);
        if (read.state === 'unavailable') return clientRefusal('policy_unavailable', 503);
        return { ok: true, value: await swarm.promote({ [own]: { policy: read.policy, storage_used_bytes: await used(read) } }) };
      }
      case 'swarm.settle': {
        if ((await ownerOf(a)).ticket !== own) return clientRefusal('ticket_not_found', 403);
        return swarm.settle(a, b, c);
      }
      case 'swarm.withdraw': return swarm.withdraw(a, venture);
      case 'swarm.revoke': return { ok: true, value: await swarm.revokeAgent(venture, b) };
      case 'swarm.snapshotFor': return { ok: true, value: await swarm.snapshotFor(venture) };
    }
  }
}
