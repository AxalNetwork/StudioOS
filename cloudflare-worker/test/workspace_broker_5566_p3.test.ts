/**
 * D5566 part 3 (#5566): the coding host's broker. The real gate and client (`workspaceBrokerEnv.ts`), the real per-tenant
 * object (`durable-objects/workspace-broker.ts`), the real D5567 grants and the real private host controller, over the
 * migrated D1 schema with fake Durable Object storage, R2, lease coordinator and container. Synthetic data only.
 * `workspace_broker_do_5566_p3.test.mjs` runs the same class in workerd.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/workspace_broker_5566_p3.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AGENT, COMPANY, PROJECT, SPONSOR, world } from './_agent_engine_fixture.ts';
import { containmentFixture } from './_containment_fixture_5567.ts';
import { fakeCapabilities, specFixture } from './_workspace_fake_5565.ts';
import { createWorkspaceHost, type HostRow } from '../../workspace-engine/worker/controller.ts';
import { BREAKER_KEY, HALT_KEY } from '../src/agents/runtime.ts';
import { WorkspaceBrokerState } from '../src/durable-objects/workspace-broker.ts';
import { ACCEPT_GRACE_MS } from '../src/services/agents/workspaceBroker.ts';
import { brokerObjectName, brokerOpen, workspaceBrokerControl, workspaceBrokerPolicy, workspaceHostBroker } from '../src/services/agents/workspaceBrokerEnv.ts';
import type { WorkspaceOutput } from '../src/services/agents/workspaceBrokerContract.ts';
import type { ExecutionRef, WorkspaceResult, WorkspaceSpec } from '../src/services/agents/workspaceSpec.ts';

const value = <T>(r: WorkspaceResult<T>): T => { assert.equal(r.ok, true, JSON.stringify(r)); return (r as { value: T }).value; };
const refused = (r: WorkspaceResult<unknown>, code: string) => { assert.equal(r.ok, false, JSON.stringify(r)); assert.equal((r as { code: string }).code, code); };
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const RUN = 'c'.repeat(32), T0 = Date.UTC(2026, 11, 23, 12), IMAGE = 'registry.cloudflare.com/synthetic/coding@sha256:' + 'a'.repeat(64);

/** Durable Object storage: values are cloned, transactions run one at a time and a throw writes nothing. */
function fakeStorage() {
  let rows = new Map<string, unknown>(), queue: Promise<unknown> = Promise.resolve();
  const over = (m: () => Map<string, unknown>) => ({ get: async (k: string) => structuredClone(m().get(k)), put: async (k: string, v: unknown) => { m().set(k, structuredClone(v)); } });
  return { ...over(() => rows), rows: () => rows,
    transaction<T>(fn: (txn: any) => Promise<T>): Promise<T> {
      const next = queue.then(async () => { const copy = structuredClone(rows); const out = await fn(over(() => copy)); rows = copy; return out; });
      queue = next.catch(() => {}); return next;
    } };
}

async function fixture() {
  const w = world(); w.agent(AGENT); w.task(201, AGENT, { status: 'in_progress', board: 'in_progress' });
  w.db.prepare(`INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, admitted_company_id) VALUES (?, ?, 201, 1, 'running', ?)`).run(RUN, AGENT, COMPANY);
  const f = { now: T0, bundle: true, lease: { state: 'admitted', lease_expires_at: T0 + 3_600_000 as number | null, generation: 1 }, leaseCalls: [] as any[], lookups: 0,
    beforePut: null as null | (() => Promise<unknown>), putFails: false, objects: new Map<string, Uint8Array>() };
  const policy = { image: { digest: 'sha256:' + 'a'.repeat(64), signature_verified: true, provenance_verified: true, sbom_verified: true, scan_passed: true, revoked: false },
    image_ref: IMAGE, max_cost_microusd: 100000, commands: [['node', '--test']],
    provider: { capabilities: fakeCapabilities(), non_root: true, no_new_privileges: true, immutable_image: true, ephemeral_scratch: true, resource_limits: true, host_socket: false,
      privileged: false, isolation: 'microvm', network_connect_fence: true, metadata_denied: true, containment: containmentFixture(T0 - 1000) } };
  class TestBroker extends WorkspaceBrokerState {
    protected clock() { return f.now; }
    protected async materialize() { return f.bundle ? { bundle_b64: 'synthetic', commands: [['node', '--test']] } : null; }
  }
  const stores = new Map<string, ReturnType<typeof fakeStorage>>();
  const env = w.env;
  const storage = (name: string) => { if (!stores.has(name)) stores.set(name, fakeStorage()); return stores.get(name)!; };
  // A fresh object per call, as after an eviction: nothing may live in memory.
  const object = (name: string) => new TestBroker({ id: { name }, storage: storage(name) } as any, env);
  env.WORKSPACE_BROKER_STATE = { idFromName: (name: string) => name, get: (name: string) => { f.lookups++; return { fetch: (url: string, init: RequestInit) => object(name).fetch(new Request(url, init)) }; } };
  env.WORKSPACE_ADMISSION = { idFromName: (n: string) => n, get: () => ({ fetch: async (_u: string, init: RequestInit) => { f.leaseCalls.push(JSON.parse(String(init.body))); return Response.json({ ok: true, value: f.lease }); } }) };
  env.FILES = { async put(key: string, bytes: Uint8Array, opts: any) { await f.beforePut?.(); if (f.putFails) throw Error('synthetic'); assert.equal(sha(bytes), opts.sha256); f.objects.set(key, new Uint8Array(bytes)); return { key }; } };
  env.ENVIRONMENT = 'preview'; env.WORKSPACE_BROKER_MODE = 'preview';
  const setPolicy = (p: unknown) => { env.WORKSPACE_BROKER_POLICY_JSON = JSON.stringify(p); }; setPolicy(policy);
  const spec = specFixture({ tenant_id: COMPANY, company_id: COMPANY, project_id: PROJECT, agent_id: AGENT, task_id: 201, run_id: RUN, workload_class: 'coding_trusted' });
  const sponsor = { member_id: SPONSOR, tenant_id: COMPANY, company_id: COMPANY, project_id: PROJECT };
  const control = workspaceBrokerControl(env, COMPANY), host = workspaceHostBroker(env);
  const register = async () => value(await control.register(spec, sponsor)).ref;
  const admit = async () => { const ref = await register(); value(await host.admit(value(await control.ticket('executor.bootstrap', spec)), 'executor.bootstrap', spec)); return ref; };
  const bytes = Buffer.from('synthetic fix\n');
  const output = (changed: WorkspaceOutput['changed'] = [{ path: 'src/fix.ts', sha256: sha(bytes), bytes: bytes.toString('base64') }]): WorkspaceOutput =>
    ({ version: 1, run_id: RUN, execution_generation: 1, base_sha: spec.base_sha, changed });
  const state = async () => value(await control.status(RUN)).state;
  const audits = () => (w.db.prepare("SELECT details FROM activity_logs WHERE action = 'workspace_broker_security' ORDER BY id").all() as { details: string }[]).map(r => JSON.parse(r.details).event);
  return { w, f, env, policy, setPolicy, spec, sponsor, control, host, register, admit, output, state, audits, storage, object };
}
async function each(run: (x: Awaited<ReturnType<typeof fixture>>) => Promise<void>) { const x = await fixture(); try { await run(x); } finally { x.w.close(); } }

test('the gate: off the preview Worker, on a branch, unbound, unset or without a whole policy, nothing is reached', () => each(async x => {
  const { env, control, host, spec, sponsor, f } = x;
  const every = async (e = env) => { const c = workspaceBrokerControl(e, COMPANY), h = workspaceHostBroker(e);
    for (const r of [await c.register(spec, sponsor), await c.ticket('executor.bootstrap', spec), await c.ticket('executor.collect', spec), await h.admit('t', 'executor.bootstrap', spec), await h.accept(spec, x.output())]) refused(r, 'workspace_broker_unavailable'); };
  for (const change of [{ ENVIRONMENT: 'production' }, { ENVIRONMENT: undefined }, { BRANCH_CODE: 'ca' }, { WORKSPACE_BROKER_STATE: undefined }]) {
    const off = { ...env, ...change }; await every(off); refused(await workspaceBrokerControl(off, COMPANY).cancel(RUN), 'workspace_broker_unavailable'); }
  for (const mode of [undefined, 'off', 'on', 'Preview', 'preview ']) await every({ ...env, WORKSPACE_BROKER_MODE: mode });
  const p = x.policy, bad: unknown[] = [null, {}, { ...p, image: { ...p.image, scan_passed: false } }, { ...p, image: { ...p.image, revoked: true } }, { ...p, image: { ...p.image, signature_verified: 'true' } },
    { ...p, image: { ...p.image, provenance_verified: false } }, { ...p, image: { ...p.image, sbom_verified: false } }, { ...p, image_ref: 'docker.io/x@' + p.image.digest },
    { ...p, image_ref: IMAGE.replace(/a{64}/, 'b'.repeat(64)) }, { ...p, max_cost_microusd: 0 }, { ...p, provider: { ...p.provider, containment: { ...p.provider.containment, source: 'provider_self_report' } } },
    { ...p, provider: { ...p.provider, capabilities: { ...p.provider.capabilities, provider: 'aws' } } }];
  for (const b of bad) { assert.equal(workspaceBrokerPolicy({ WORKSPACE_BROKER_POLICY_JSON: JSON.stringify(b) }), null, JSON.stringify(b)); await every({ ...env, WORKSPACE_BROKER_POLICY_JSON: JSON.stringify(b) }); }
  assert.equal(workspaceBrokerPolicy({ WORKSPACE_BROKER_POLICY_JSON: '{' }), null);
  assert.equal(f.lookups, 0); assert.equal(f.leaseCalls.length, 0); assert.equal(f.objects.size, 0); assert.equal(brokerOpen(env), true);
  // The object applies the same gate, for a caller that reached it some other way.
  env.WORKSPACE_BROKER_MODE = 'off';
  const direct = await x.object(brokerObjectName(COMPANY)).fetch(new Request('https://x/op', { method: 'POST', body: JSON.stringify({ op: 'register', tenant_id: COMPANY, args: [spec, sponsor] }) }));
  refused(await direct.json() as any, 'workspace_broker_unavailable'); assert.equal(x.storage(brokerObjectName(COMPANY)).rows().size, 0);
  void control; void host;
}));

test('wrangler.toml and the exports: unbound in every table, no route, and the host sees two calls only', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.doesNotMatch(read('../../wrangler.toml'), /WORKSPACE_BROKER|WorkspaceBroker/);
  const index = read('../src/index.ts'); assert.match(index, /export \{ WorkspaceBrokerState \}/); assert.match(index, /WorkspaceBrokerEntrypoint/); assert.match(read('../src/rpc/index.ts'), /WorkspaceBrokerEntrypoint/);
  const rpc = read('../src/rpc/workspaceBroker.ts'), body = rpc.slice(rpc.indexOf('class WorkspaceBrokerEntrypoint'));
  assert.deepEqual([...body.matchAll(/^ {2}(\w+)\(/gm)].map(m => m[1]), ['fetch', 'admit', 'accept']); assert.match(body, /status: 404/);
});

test('a whole job: the real host starts one container and gets a signed manifest whose bytes, key and digest check out', () => each(async x => {
  const ref = await x.register(), out = x.output();
  let row: HostRow | null = null, options: any; const work: Promise<void>[] = [];
  const container = { images: { coding: IMAGE }, running: false, start(o: any) { options = o; this.running = true; }, async destroy() { this.running = false; }, async setInactivityTimeout() {},
    async exec() { return { stdin: new WritableStream(), stdout: new Response(JSON.stringify(out)).body, exitCode: Promise.resolve(0) }; } };
  const host = createWorkspaceHost({ container: container as any, broker: x.host, enabled: () => true, clock: () => x.f.now, pause: async () => {}, background: p => { work.push(p); },
    store: { read: async () => structuredClone(row), async replace(n, next) { if ((row?.revision ?? null) !== n) return false; row = structuredClone(next); return true; }, async alarm() {} } });
  const created = value(await host.create(x.spec, value(await x.control.ticket('executor.bootstrap', x.spec)))); assert.deepEqual(created.ref, ref); assert.equal(options.enableInternet, false);
  await Promise.all(work); assert.equal((row as HostRow | null)!.state, 'finished');
  const kept = value(await host.collect(ref, value(await x.control.ticket('executor.collect', ref)))) as any;
  const key = value(await x.control.publicKey()), prefix = `workspace-artifacts/${COMPANY}/${ref.execution_id}/sha256/`;
  assert.deepEqual([...x.f.objects.keys()].sort(), [prefix + (out.changed[0] as any).sha256, prefix + kept.manifest_ref.slice(3)].sort());
  const envelope = JSON.parse(new TextDecoder().decode(x.f.objects.get(prefix + kept.manifest_ref.slice(3)))); assert.equal(envelope.key_id, key.key_id); assert.equal(sha(envelope.manifest), kept.manifest_sha256);
  const verify = await crypto.subtle.importKey('raw', Buffer.from(key.public_key, 'base64'), 'Ed25519', false, ['verify']);
  assert.equal(await crypto.subtle.verify('Ed25519', verify, Buffer.from(envelope.signature, 'base64'), new TextEncoder().encode(envelope.manifest)), true);
  const m = JSON.parse(envelope.manifest); assert.deepEqual(m.files, [{ path: 'src/fix.ts', sha256: (out.changed[0] as any).sha256, size: 14 }]);
  assert.deepEqual([m.tenant_id, m.run_id, m.base_sha, m.image_digest, m.execution_id], [COMPANY, RUN, x.spec.base_sha, x.spec.image_digest, ref.execution_id]);
  assert.ok(x.audits().includes('workspace_output_accepted')); assert.doesNotMatch(JSON.stringify(x.audits()), /synthetic fix/);
}));

test('tickets are one-use, bound to their audience and run, expire, and are not issued for other audiences', () => each(async x => {
  await x.register(); const boot = () => x.control.ticket('executor.bootstrap', x.spec);
  const one = value(await boot()); value(await x.host.admit(one, 'executor.bootstrap', x.spec)); refused(await x.host.admit(one, 'executor.bootstrap', x.spec), 'grant_replay');
  // Forge the signature's first character: it always carries six signature bits, while the last characters carry
  // padding bits, so changing those can spell the same signature again (#11384).
  const forged = one.replace(/\.(.)/, (_, c) => '.' + (c === 'A' ? 'B' : 'A'));
  for (const bad of ['', 'x.y', null, forged]) refused(await x.host.admit(bad as any, 'executor.bootstrap', x.spec), 'grant_invalid');
  const ref = value(await x.control.register(x.spec, x.sponsor)).ref;
  refused(await x.host.admit(value(await x.control.ticket('executor.status', ref)), 'executor.cancel', ref), 'grant_target_denied'); assert.equal(await x.state(), 'admitted');
  const late = value(await boot()); x.f.now += 30_000; refused(await x.host.admit(late, 'executor.bootstrap', x.spec), 'grant_expired');
  for (const a of ['artifact.upload', 'integration.publish', 'executor.complete', 'runner.claim', '*'] as any[]) { refused(await x.control.ticket(a, x.spec), 'grant_policy_denied'); refused(await x.host.admit('t', a, x.spec), 'grant_policy_denied'); }
  // A bootstrap names the spec and a control call names the ref, never the other way round.
  refused(await x.host.admit(value(await boot()), 'executor.bootstrap', ref), 'execution_not_authorized');
  refused(await x.host.admit(value(await x.control.ticket('executor.status', ref)), 'executor.status', x.spec), 'execution_not_authorized');
}));

test('another tenant, a forged ref and a changed spec reach no ledger row', () => each(async x => {
  const ref = await x.admit();
  const foreign = { ...x.spec, tenant_id: 2, company_id: 2 }; refused(await x.host.accept(foreign, x.output()), 'execution_not_authorized');
  assert.equal(x.storage(brokerObjectName(2)).rows().has(`ledger:${RUN}`), false);
  refused(await x.control.register(foreign, x.sponsor), 'wrong_tenant_object');
  const wrong = await x.object(brokerObjectName(2)).fetch(new Request('https://x/op', { method: 'POST', body: JSON.stringify({ op: 'status', tenant_id: COMPANY, args: [RUN] }) }));
  refused(await wrong.json() as any, 'wrong_tenant_object');
  refused(await x.control.ticket('executor.cancel', { ...ref, tenant_id: 2 }), 'wrong_tenant_object');
  const seen = x.f.lookups; for (const id of [0, -1, 1.5, '1', null] as any[]) refused(await x.host.accept({ ...x.spec, tenant_id: id }, x.output()), 'wrong_tenant_object'); assert.equal(x.f.lookups, seen);
  const forged: Partial<ExecutionRef>[] = [{ execution_id: 'ws-' + 'f'.repeat(64) }, { execution_generation: 2 }, { attempt: 2 }, { region: 'enam' }, { run_id: 'run-other' }];
  for (const change of forged) refused(await x.control.ticket('executor.cancel', { ...ref, ...change }), 'execution_not_authorized');
  for (const change of [{ scope_paths: ['src', 'test', 'other'] }, { base_sha: 'd'.repeat(40) }, { execution_generation: 2 }] as Partial<WorkspaceSpec>[]) {
    const other = { ...x.spec, ...change } as WorkspaceSpec; refused(await x.host.accept(other, x.output()), 'execution_not_authorized'); refused(await x.control.register(other, x.sponsor), 'run_contract_changed'); }
  refused(await x.control.register(x.spec, { ...x.sponsor, member_id: 11 }), 'sponsor_not_authorized');
  assert.equal(await x.state(), 'admitted'); assert.equal(x.f.objects.size, 0);
}));

test('no lease, a stale image, an uncovered cost or no code bundle refuses before the ticket is spent', () => each(async x => {
  await x.register(); const token = value(await x.control.ticket('executor.bootstrap', x.spec)), tryIt = () => x.host.admit(token, 'executor.bootstrap', x.spec);
  const held = x.f.lease;
  for (const lease of [{ ...held, state: 'waiting' }, { ...held, state: 'waiting', lease_expires_at: null }, { ...held, lease_expires_at: T0 }, { ...held, lease_expires_at: null }]) { x.f.lease = lease; refused(await tryIt(), 'workspace_budget_unavailable'); refused(await x.control.ticket('executor.bootstrap', x.spec), 'workspace_budget_unavailable'); }
  x.f.lease = held; const digest = 'sha256:' + 'e'.repeat(64);
  x.setPolicy({ ...x.policy, image: { ...x.policy.image, digest }, image_ref: 'registry.cloudflare.com/synthetic/coding@' + digest }); refused(await tryIt(), 'workspace_image_stale');
  x.setPolicy({ ...x.policy, max_cost_microusd: x.spec.max_cost_microusd - 1 }); refused(await tryIt(), 'workspace_cost_denied');
  x.setPolicy(x.policy); x.f.bundle = false; refused(await tryIt(), 'workspace_materialization_unavailable');
  x.f.bundle = true; assert.equal(await x.state(), 'registered'); const a = value(await tryIt()); assert.match(a.budget_ref, /^lease-[a-f0-9]{64}$/); assert.equal(a.image_ref, IMAGE);
  assert.deepEqual([x.f.leaseCalls[0].args[0].compute_reserve_microusd, x.f.leaseCalls[0].args[0].run_uid], [x.spec.max_cost_microusd, RUN]);
}));

test('only the pilot\'s work is registered: hostile code, a network, a checkpoint or another image is refused', () => each(async x => {
  for (const [change, code] of [[{ workload_class: 'coding_untrusted' }, 'workspace_pilot_policy_denied'], [{ checkpoint_manifest_ref: 'cp-1' }, 'workspace_pilot_policy_denied'],
    [{ network_policy: { mode: 'allowlist', destinations: [{ hostname: 'example.com', port: 443 }] } }, 'workspace_pilot_policy_denied'], [{ image_digest: 'sha256:' + 'e'.repeat(64) }, 'workspace_image_stale']] as [any, string][])
    refused(await x.control.register({ ...x.spec, ...change }, x.sponsor), code);
  assert.equal(x.f.leaseCalls.length, 0); refused(await x.control.status(RUN), 'execution_not_authorized');
}));

test('authority is read at each use: every way a run can lose it stops both admission and acceptance', async () => {
  const lose: [string, (x: Awaited<ReturnType<typeof fixture>>) => void][] = [
    ['sponsor inactive', x => x.w.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(SPONSOR)],
    ['agent paused', x => x.w.db.prepare("UPDATE team_agents SET status = 'paused' WHERE id = ?").run(AGENT)],
    ['another sponsor', x => x.w.db.prepare('UPDATE team_agents SET sponsor_user_id = 11 WHERE id = ?').run(AGENT)],
    ['run ended', x => x.w.db.prepare("UPDATE agent_task_runs SET status = 'cancelled' WHERE uid = ?").run(RUN)],
    ['next attempt', x => x.w.db.prepare('UPDATE agent_task_runs SET attempt = 2 WHERE uid = ?').run(RUN)],
    ['task closed', x => x.w.db.prepare("UPDATE scope_tasks SET status = 'done', board_column = 'done' WHERE id = 201").run()],
    ['engine off', x => { x.env.AGENT_ENGINE = 'off'; }], ['team agents off', x => { x.env.TEAM_AGENTS_ENABLED = 'false'; }],
    ['everything halted', x => { x.env.RATE_LIMITS = { get: async (key: string) => key === HALT_KEY ? '1' : null }; }],
    ['engine breaker set', x => { x.env.RATE_LIMITS = { get: async (key: string) => key === BREAKER_KEY ? '1' : null }; }],
    ['code.commit not granted', x => x.w.db.prepare('INSERT INTO ai_agent_policy (id, capabilities_enforced) VALUES (1, 1)').run()],
    ['access changed', x => x.w.db.prepare('INSERT INTO agent_authz_revisions (member_id, revision) VALUES (?, 2) ON CONFLICT(member_id) DO UPDATE SET revision = revision + 1').run(SPONSOR)],
    ['D1 unreadable', x => { x.env.DB = { prepare() { throw Error('synthetic'); } }; }],
  ];
  for (const [label, change] of lose) await each(async x => {
    await x.admit(); const spare = value(await x.control.ticket('executor.bootstrap', x.spec)); change(x);
    // D1 triggers also raise the sponsor's revision for most of these; without that, each check must refuse on its own.
    if (label !== 'access changed') x.w.db.exec('DELETE FROM agent_authz_revisions');
    const again = await x.host.admit(spare, 'executor.bootstrap', x.spec), out = await x.host.accept(x.spec, x.output());
    for (const r of [again, out]) assert.ok(!r.ok && ['sponsor_not_authorized', 'workspace_broker_unavailable'].includes(r.code), `${label}: ${JSON.stringify(r)}`);
    assert.equal(x.f.objects.size, 0, label); assert.equal(await x.state(), 'admitted', label);
  });
});

test('output after a cancel, a revocation or the deadline is refused, and a cancel that lands while bytes are stored wins', async () => {
  await each(async x => { const ref = await x.admit(); value(await x.host.admit(value(await x.control.ticket('executor.cancel', ref)), 'executor.cancel', ref));
    refused(await x.host.accept(x.spec, x.output()), 'workspace_cancelled'); refused(await x.control.ticket('executor.bootstrap', x.spec), 'workspace_cancelled'); assert.equal(x.f.objects.size, 0);
    const asked = x.f.leaseCalls.length; refused(await x.control.register(x.spec, x.sponsor), 'workspace_cancelled'); assert.equal(x.f.leaseCalls.length, asked, 'an ended run asks for no lease'); });
  await each(async x => { await x.admit(); const spare = value(await x.control.ticket('executor.collect', x.spec)); value(await x.control.revoke(RUN)); refused(await x.host.accept(x.spec, x.output()), 'workspace_revoked');
    const ref = { ...value(await x.control.status(RUN)) }; assert.equal(ref.state, 'revoked'); assert.ok(spare); refused(await x.control.ticket('executor.collect', x.spec), 'sponsor_not_authorized'); });
  await each(async x => { await x.admit(); x.f.now = T0 + x.spec.max_duration_s * 1000 + ACCEPT_GRACE_MS + 1; refused(await x.host.accept(x.spec, x.output()), 'workspace_timeout'); assert.equal(await x.state(), 'timed_out'); assert.equal(x.f.objects.size, 0);
    x.f.now = T0; refused(await x.host.accept(x.spec, x.output()), 'workspace_timeout'); });
  await each(async x => { await x.admit(); x.f.now = T0 + x.spec.max_duration_s * 1000 + ACCEPT_GRACE_MS; value(await x.host.accept(x.spec, x.output())); });
  await each(async x => { await x.admit(); x.f.beforePut = () => x.control.cancel(RUN); refused(await x.host.accept(x.spec, x.output()), 'workspace_cancelled'); assert.equal(await x.state(), 'cancelled'); });
  await each(async x => { await x.admit(); x.f.beforePut = async () => { x.f.now = T0 + x.spec.max_duration_s * 1000 + ACCEPT_GRACE_MS + 1; }; refused(await x.host.accept(x.spec, x.output()), 'workspace_timeout'); });
  await each(async x => { await x.admit(); x.f.beforePut = async () => { x.w.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(SPONSOR); }; refused(await x.host.accept(x.spec, x.output()), 'sponsor_not_authorized'); assert.equal(await x.state(), 'admitted'); });
  await each(async x => { await x.admit(); const due = value(await x.control.status(RUN)).deadline; assert.equal(due, T0 + x.spec.max_duration_s * 1000);
    x.f.now += 20_000; value(await x.host.admit(value(await x.control.ticket('executor.bootstrap', x.spec)), 'executor.bootstrap', x.spec)); assert.equal(value(await x.control.status(RUN)).deadline, due, 'a repeated start does not extend the job'); });
  await each(async x => { await x.register(); refused(await x.host.accept(x.spec, x.output()), 'workspace_not_admitted'); });
});

test('a duplicate callback answers the first manifest; other output conflicts; nothing starts again after acceptance', () => each(async x => {
  await x.admit(); const both = await Promise.all([x.host.accept(x.spec, x.output()), x.host.accept(x.spec, x.output())]);
  assert.deepEqual(value(both[0]), value(both[1])); const stored = x.f.objects.size; assert.deepEqual(value(await x.host.accept(x.spec, x.output())), value(both[0])); assert.equal(x.f.objects.size, stored);
  assert.equal(x.audits().filter(e => e === 'workspace_output_accepted').length, 1);
  refused(await x.host.accept(x.spec, x.output([{ path: 'src/fix.ts', deleted: true }])), 'workspace_output_conflict');
  refused(await x.control.ticket('executor.bootstrap', x.spec), 'workspace_already_accepted'); assert.equal(value(await x.control.cancel(RUN)).state, 'accepted'); assert.equal(value(await x.control.revoke(RUN)).state, 'accepted');
}));

test('the broker checks the output itself, and a storage failure accepts nothing', () => each(async x => {
  await x.admit(); const good = x.output().changed[0] as any;
  for (const changed of [[{ ...good, path: '../x' }], [{ ...good, path: '.git/config' }], [{ ...good, path: 'other/x' }], [good, good], [{ ...good, private: 1 }], [{ ...good, bytes: good.bytes + '\n' }]]) assert.equal((await x.host.accept(x.spec, x.output(changed as any))).ok, false, JSON.stringify(changed));
  refused(await x.host.accept(x.spec, x.output([{ ...good, sha256: '0'.repeat(64) }])), 'workspace_artifact_hash_mismatch');
  assert.equal((await x.host.accept(x.spec, { ...x.output(), base_sha: 'd'.repeat(40) })).ok, false); assert.equal(x.f.objects.size, 0);
  x.f.putFails = true; refused(await x.host.accept(x.spec, x.output()), 'workspace_storage_unavailable'); x.env.FILES = undefined; refused(await x.host.accept(x.spec, x.output()), 'workspace_storage_unavailable');
  assert.equal(await x.state(), 'admitted');
}));

test('with admission switched off a running job can still be stopped, read and cleaned up', () => each(async x => {
  const ref = await x.admit(); x.env.WORKSPACE_BROKER_MODE = 'off'; x.env.WORKSPACE_BROKER_POLICY_JSON = undefined;
  for (const a of ['executor.status', 'executor.cancel', 'executor.cleanup'] as const) value(await x.host.admit(value(await x.control.ticket(a, ref)), a, ref));
  assert.equal(await x.state(), 'cancelled'); refused(await x.control.ticket('executor.collect', ref), 'workspace_broker_unavailable'); refused(await x.host.accept(x.spec, x.output()), 'workspace_broker_unavailable');
}));

test('keys belong to one tenant and are made once; the private half is never answered', () => each(async x => {
  const a = value(await x.control.publicKey()), b = value(await workspaceBrokerControl(x.env, 2).publicKey());
  assert.deepEqual(value(await x.control.publicKey()), a); assert.notEqual(a.key_id, b.key_id); assert.deepEqual(Object.keys(a).sort(), ['key_id', 'public_key']);
  assert.equal(Buffer.from(a.public_key, 'base64').length, 32); assert.equal(a.key_id, `wk-${sha(Buffer.from(a.public_key, 'base64'))}`);
}));
