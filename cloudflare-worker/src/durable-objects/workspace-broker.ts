/**
 * D5566 part 3 (#5566): `WorkspaceBrokerState`, one object per tenant (`brokerObjectName`). It holds that tenant's grant
 * key, its Ed25519 manifest key, the D5567 grants and the execution ledger, and runs `workspaceBroker.ts` over them.
 *
 * EXPORTED, NOT BOUND (the owner's answer of 2026-12-03). No table of `wrangler.toml` names it, so no object of it exists.
 * Binding it on the preview Worker is an owner action (D5566-p3).
 *
 * KEYS. Both are made here, once, on first use, and never leave: only the public half is ever answered. Export the public
 * keys before deleting the class, or signed manifests can no longer be checked.
 *
 * DURABLE. Each run has its own two records, written in one storage transaction per change. Nothing is kept in memory.
 * The gate of `workspaceBrokerEnv.ts` is applied again here, and an object reached by another tenant's name refuses.
 */
import type { Env } from '../types';
import { createWorkspaceBroker, type LedgerRow } from '../services/agents/workspaceBroker';
import { auditWorkspace, authorizeWorkspace, BROKER_OPS, brokerControlCall, brokerObjectName, brokerOpen, brokerPolicyOf, brokerReachable, materializeWorkspace,
  releaseWorkspaceLease, stageWorkspaceObjects, workspaceBrokerPolicy, workspaceLease, type BrokerOp } from '../services/agents/workspaceBrokerEnv';
import type { Materialization } from '../services/agents/workspaceBrokerContract';
import { workspaceHash } from '../services/agents/workspaceBrokerContract';
import { createWorkspaceSecurity, type WorkspaceSecurityRun } from '../services/agents/workspaceSecurity';
import { workspaceRefusal, type WorkspaceSpec } from '../services/agents/workspaceSpec';

type SigningKey = { key_id: string; private_key: ArrayBuffer; public_key: ArrayBuffer };
const ED25519 = { name: 'Ed25519' } as const;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const b64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const runOf = (args: unknown[]): string | null => {
  const named = args.find(a => a && typeof a === 'object' && typeof (a as { run_id?: unknown }).run_id === 'string') as { run_id: string } | undefined;
  return named?.run_id ?? (typeof args[0] === 'string' ? args[0] : null);
};

export class WorkspaceBrokerState implements DurableObject {
  protected readonly state: DurableObjectState;
  protected readonly env: Env;
  constructor(state: DurableObjectState, env: Env) { this.state = state; this.env = env; }

  protected clock(): number { return Date.now(); }
  /** The code bundle for a spec (part 4), or null, and then the host starts nothing. */
  protected materialize(spec: WorkspaceSpec): Promise<Materialization | null> { return materializeWorkspace(this.env, spec, () => this.clock()); }

  async fetch(req: Request): Promise<Response> {
    if (req.method !== 'POST' || new URL(req.url).pathname !== '/op') return json({ error: 'not_found' }, 404);
    let body: { op?: unknown; tenant_id?: unknown; args?: unknown };
    try { body = await req.json(); } catch { return json(workspaceRefusal('invalid_broker_call', 422)); }
    const op = body?.op as BrokerOp, args = body?.args, tenantId = body?.tenant_id as number;
    if (!BROKER_OPS.includes(op) || !Array.isArray(args)) return json(workspaceRefusal('invalid_broker_call', 422));
    if (!Number.isSafeInteger(tenantId) || tenantId < 1 || (this.state.id as { name?: unknown })?.name !== brokerObjectName(tenantId)) return json(workspaceRefusal('wrong_tenant_object', 403));
    if (!(brokerControlCall(op, args) ? brokerReachable(this.env) : brokerOpen(this.env))) return json(workspaceRefusal('workspace_broker_unavailable', 503));
    try { return json(await this.apply(tenantId, op, args)); }
    catch { return json(workspaceRefusal('workspace_broker_unavailable', 503)); }
  }

  /** 32 random bytes, made once. The HMAC key built from them cannot be read back out. */
  private async rootKey(): Promise<CryptoKey> {
    const raw = await this.state.storage.transaction(async txn => {
      const kept = await txn.get<ArrayBuffer>('grant-key'); if (kept) return kept;
      const made = crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer; await txn.put('grant-key', made); return made;
    });
    return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  }
  private async signingKey(): Promise<SigningKey> {
    const kept = await this.state.storage.get<SigningKey>('manifest-key'); if (kept) return kept;
    const pair = await crypto.subtle.generateKey(ED25519, true, ['sign', 'verify']) as CryptoKeyPair;
    const public_key = await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer;
    const made: SigningKey = { key_id: `wk-${await workspaceHash(new Uint8Array(public_key))}`, public_key,
      private_key: await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer };
    return this.state.storage.transaction(async txn => {
      const raced = await txn.get<SigningKey>('manifest-key'); if (raced) return raced;
      await txn.put('manifest-key', made); return made;
    });
  }
  private async sign(payload: Uint8Array) {
    const key = await this.signingKey();
    const signature = await crypto.subtle.sign(ED25519, await crypto.subtle.importKey('pkcs8', key.private_key, ED25519, false, ['sign']), payload);
    const verified = await crypto.subtle.verify(ED25519, await crypto.subtle.importKey('raw', key.public_key, ED25519, false, ['verify']), signature, payload);
    return { key_id: key.key_id, signature: b64(signature), verified };
  }

  private async apply(tenantId: number, op: BrokerOp, args: unknown[]): Promise<unknown> {
    if (op === 'publicKey') { const key = await this.signingKey(); return { ok: true, value: { key_id: key.key_id, public_key: b64(key.public_key) } }; }
    const runId = runOf(args);
    if (!runId) return workspaceRefusal('invalid_broker_call', 422);
    const storage = this.state.storage, env = this.env, clock = () => this.clock();
    const project = async () => (await storage.get<LedgerRow>(`ledger:${runId}`))?.spec.project_id ?? null;
    const audit = async (event: { action: string; run_id: string; generation: number; member_id: number }) => auditWorkspace(env, await project(), event);
    const open = () => brokerOpen(env);
    const security = createWorkspaceSecurity({ enabled: open, halted: () => !open(), clock, nonce: () => crypto.randomUUID().replaceAll('-', ''), rootKey: await this.rootKey(),
      // Each call names one run, so a transaction loads and writes that run alone.
      store: { transaction: change => storage.transaction(async txn => {
        const kept = await txn.get<WorkspaceSecurityRun>(`grants:${runId}`), runs = new Map<string, WorkspaceSecurityRun>(kept ? [[runId, kept]] : []);
        const answer = await change(runs), next = runs.get(runId);
        if (next) await txn.put(`grants:${runId}`, next);
        return answer;
      }) },
      authorize: (sponsor, spec, audience) => authorizeWorkspace(env, sponsor, spec, audience),
      image: async digest => { const p = workspaceBrokerPolicy(env); return p?.image.digest === digest ? p.image : null; },
      provider: async () => workspaceBrokerPolicy(env)?.provider ?? null,
      object: async () => null, encryptionKey: async () => null, audit });
    const broker = createWorkspaceBroker({ tenantId, clock, policy: () => brokerPolicyOf(env), security, audit,
      ledger: { transaction: (id, change) => storage.transaction(async txn => {
        const chosen = await change(await txn.get<LedgerRow>(`ledger:${id}`) ?? null);
        if (chosen.row) await txn.put(`ledger:${id}`, chosen.row);
        return chosen.value;
      }) },
      lease: (spec, region) => workspaceLease(env, spec, region, clock()), release: (spec, region, ran) => releaseWorkspaceLease(env, spec, region, ran),
      materialize: spec => this.materialize(spec),
      stage: (row, objects) => stageWorkspaceObjects(env, row, objects), sign: payload => this.sign(payload) });
    const [a, b, c] = args as any[];
    switch (op) {
      case 'register': return broker.register(a, b);
      case 'ticket': return broker.ticket(a, b);
      case 'admit': return broker.admit(a, b, c);
      case 'accept': return broker.accept(a, b);
      case 'cancel': return broker.cancel(a);
      case 'revoke': return broker.revoke(a);
      case 'release': return broker.release(a, b);
      case 'status': return broker.status(a);
    }
  }
}
