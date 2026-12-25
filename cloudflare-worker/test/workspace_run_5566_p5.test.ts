/**
 * D5566 part 5 (#5566): a coding job inside the task Workflow. The real loop, the real broker object, the real #5570
 * coordinator and the real private host controller, over the migrated D1 schema with fake Durable Object storage, R2,
 * container and Workflow steps. Synthetic data only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/workspace_run_5566_p5.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AGENT, COMPANY, PROJECT, SPONSOR, loopDeps, world } from './_agent_engine_fixture.ts';
import { containmentFixture } from './_containment_fixture_5567.ts';
import { fakeCapabilities } from './_workspace_fake_5565.ts';
import { createWorkspaceHost, type HostRow } from '../../workspace-engine/worker/controller.ts';
import { terminateRun } from '../src/agents/doRuntime.ts';
import { runTaskLoop } from '../src/agents/loop.ts';
import { HALT_KEY } from '../src/agents/runtime.ts';
import { WorkspaceAdmission } from '../src/durable-objects/workspace-admission.ts';
import { WorkspaceBrokerState } from '../src/durable-objects/workspace-broker.ts';
import { brokerObjectName, workspaceBrokerControl, workspaceBrokerPolicy } from '../src/services/agents/workspaceBrokerEnv.ts';
import { finishWorkspace, startWorkspace, workspaceJobFor, workspaceProposal, QUEUE_TRIES } from '../src/services/agents/workspaceRun.ts';

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const IMAGE = 'registry.cloudflare.com/synthetic/coding@sha256:' + 'a'.repeat(64), BASE = 'b'.repeat(40);
const project = { kind: 'project' as const, id: PROJECT };
const JOB = { task_id: 201, repo_id: 61, base_sha: BASE, scope_paths: ['src'], cpu: 0.5, memory_mb: 512, disk_mb: 512, max_duration_s: 60, allowed_regions: ['weur'] };
const noModel = async () => { throw Error('a coding job must not reach a model'); };

function fakeStorage() {
  let rows = new Map<string, unknown>(), queue: Promise<unknown> = Promise.resolve(), alarm: number | null = null;
  const over = (m: () => Map<string, unknown>) => ({ get: async (k: string) => structuredClone(m().get(k)), put: async (k: string, v: unknown) => { m().set(k, structuredClone(v)); } });
  return { ...over(() => rows), rows: () => rows, getAlarm: async () => alarm, setAlarm: async (at: number) => { alarm = at; }, deleteAlarm: async () => { alarm = null; },
    transaction<T>(fn: (txn: any) => Promise<T>): Promise<T> {
      const next = queue.then(async () => { const copy = structuredClone(rows); const out = await fn(over(() => copy)); rows = copy; return out; });
      queue = next.catch(() => {}); return next;
    } };
}

async function fixture() {
  const w = world(); w.agent(AGENT); w.task(201, AGENT); w.task(202, AGENT);
  w.db.prepare("INSERT INTO swarm_provider_caps (provider, max_running) VALUES ('cloudflare', 1)").run();
  w.db.prepare("INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('cloudflare', 'weur', 1)").run();
  const T0 = Date.now(); // clock-ok: relative
  const env = w.env, stores = new Map<string, ReturnType<typeof fakeStorage>>();
  const storage = (name: string) => { if (!stores.has(name)) stores.set(name, fakeStorage()); return stores.get(name)!; };
  const f = { now: T0, materialized: 0, starts: 0, destroyed: 0, destroyFails: false, hostCalls: [] as string[], down: 0, bundle: true, admissionDown: false,
    images: IMAGE, onSleep: null as null | ((name: string) => unknown), failed: null as unknown };
  // The job ends when `finish` is called: with an exit code and what it wrote.
  let finish: (code?: number) => void = () => {};
  const work: Promise<void>[] = [], rows = new Map<string, HostRow>(), bytes = Buffer.from('synthetic fix\n');
  class Broker extends WorkspaceBrokerState {
    protected clock() { return f.now; }
    protected async materialize() { f.materialized++; return f.bundle ? { bundle_b64: 'synthetic', commands: [['node', '--test']] } : null; }
  }
  class Admission extends WorkspaceAdmission { protected clock() { return f.now; } }
  const ns = (make: (name: string) => { fetch(r: Request): Promise<Response> }) => ({ idFromName: (n: string) => n, get: (n: string) => ({ fetch: (u: string, i: RequestInit) => make(n).fetch(new Request(u, i)) }) });
  env.WORKSPACE_BROKER_STATE = ns(name => new Broker({ id: { name }, storage: storage(name) } as any, env));
  env.WORKSPACE_ADMISSION = ns(name => { if (f.admissionDown) throw Error('synthetic'); return new Admission({ id: { name }, storage: storage(name) } as any, env); });
  env.FILES = { async put(key: string) { return { key }; } };
  const broker = { admit: async (...a: any[]) => (await op('admit', a[2].tenant_id, a)), accept: async (...a: any[]) => (await op('accept', a[0].tenant_id, a)) };
  const op = async (name: string, tenant_id: number, args: unknown[]) => (await new Broker({ id: { name: brokerObjectName(tenant_id) }, storage: storage(brokerObjectName(tenant_id)) } as any, env)
    .fetch(new Request('https://x/op', { method: 'POST', body: JSON.stringify({ op: name, tenant_id, args }) }))).json() as any;
  const host = (id: string) => {
    const container = { get images() { return { coding: f.images }; }, get running() { return f.starts > f.destroyed; }, start() { f.starts++; }, async setInactivityTimeout() {},
      async destroy() { if (f.destroyFails) throw Error('synthetic'); if (f.starts > f.destroyed) f.destroyed++; finish(137); },
      async exec() { const r = rows.get(id)!; let end: (code: number) => void; const code = new Promise<number>(done => { end = done; }); finish = (c = 0) => end(c);
        const out = { version: 1, run_id: r.spec.run_id, execution_generation: 1, base_sha: BASE, changed: [{ path: 'src/fix.ts', sha256: sha(bytes), bytes: bytes.toString('base64') }] };
        return { stdin: new WritableStream(), stdout: new Response(JSON.stringify(out)).body, exitCode: code }; } };
    return createWorkspaceHost({ container: container as any, broker: broker as any, enabled: () => true, clock: () => f.now, pause: async () => {}, background: p => { work.push(p); },
      store: { read: async () => structuredClone(rows.get(id) ?? null), async replace(n, next) { if ((rows.get(id)?.revision ?? null) !== n) return false; rows.set(id, structuredClone(next)); return true; }, async alarm() {} } });
  };
  // One controller per execution, so `active` lives as long as the object does.
  const hosts = new Map<string, ReturnType<typeof host>>(), hostOf = (id: string) => { if (!hosts.has(id)) hosts.set(id, host(id)); return hosts.get(id)!; };
  const count = (name: string) => { f.hostCalls.push(name); if (f.down > 0) { f.down--; throw Error('synthetic host outage'); } };
  const { workspaceExecutionId } = await import('../src/services/agents/workspaceBrokerContract.ts');
  env.WORKSPACE_HOST = { async create(s: any, t: string) { count('create'); return hostOf(await workspaceExecutionId(s)).create(s, t); },
    async get(r: any, t: string) { count('get'); return hostOf(r.execution_id).get(r, t); }, async terminate(r: any, t: string) { count('terminate'); return hostOf(r.execution_id).terminate(r, t); },
    async cleanup(r: any, t: string) { count('cleanup'); return hostOf(r.execution_id).cleanup(r, t); } };
  env.ENVIRONMENT = 'preview'; env.WORKSPACE_BROKER_MODE = 'preview';
  const policy = { image: { digest: 'sha256:' + 'a'.repeat(64), signature_verified: true, provenance_verified: true, sbom_verified: true, scan_passed: true, revoked: false },
    image_ref: IMAGE, max_cost_microusd: 100000, commands: [['node', '--test']], jobs: [JOB] as unknown,
    provider: { capabilities: fakeCapabilities(), non_root: true, no_new_privileges: true, immutable_image: true, ephemeral_scratch: true, resource_limits: true, host_socket: false,
      privileged: false, isolation: 'microvm', network_connect_fence: true, metadata_denied: true, containment: containmentFixture(T0 - 1000) } };
  const setPolicy = (change: object = {}) => { env.WORKSPACE_BROKER_POLICY_JSON = JSON.stringify({ ...policy, ...change }); }; setPolicy();
  const start = async (taskId = 201) => { const a = await w.runtime.admit(project, { agentId: AGENT, taskId, by: SPONSOR, source: 'person' }); assert.ok(a.ok, JSON.stringify(a)); return a.run.uid; };
  const steps: string[] = [], saved = new Map<string, unknown>();
  const step = {
    async do<T>(name: string, _c: unknown, fn: () => Promise<T>): Promise<T> {
      if (saved.has(name)) return saved.get(name) as T;
      for (let n = 1; ; n += 1) { steps.push(name); try { const v = structuredClone(await fn()); saved.set(name, v); return v; } catch (e) { if (n > 3) throw e; } }
    },
    async sleep(name: string, d: string) { if (saved.has(name)) return; f.now += parseInt(d, 10) * 1000; try { await f.onSleep?.(name); } catch (e) { f.failed ??= e; throw e; } saved.set(name, true); },
    async waitForEvent(): Promise<never> { throw Error('synthetic: no decision'); },
  };
  const deps = { ...loopDeps(w, noModel as any), now: () => new Date(f.now) };
  const loop = (uid: string) => runTaskLoop(uid, step as any, deps);
  const done = async (code = 0) => { finish(code); await Promise.all(work); };
  const slot = (uid: string) => { for (const s of stores.values()) for (const v of s.rows().values()) { const x = (v as any)?.slots?.[uid]; if (x) return x; } return null; };
  const run = (uid: string) => w.db.prepare('SELECT status, refusal, proposal_uid, steps_json FROM agent_task_runs WHERE uid = ?').get(uid) as any;
  const proposals = () => (w.db.prepare('SELECT payload_json, status FROM ai_rail_proposals').all() as any[]);
  const ledger = async (uid: string) => { const r = await workspaceBrokerControl(env, COMPANY).status(uid) as any; return r.ok ? r.value.state : r.code; };
  return { w, env, f, setPolicy, start, step, steps, saved, loop, deps, done, slot, run, proposals, ledger, rows };
}
/** The code under test catches a failed step, so a check made during a sleep is raised again here. */
async function each(go: (x: Awaited<ReturnType<typeof fixture>>) => Promise<void>) { const x = await fixture(); try { await go(x); if (x.f.failed) throw x.f.failed; } finally { x.w.close(); } }

test('a named task runs as one container, ends as one proposal for a person, and gives its budget back once', () => each(async x => {
  const uid = await x.start(); let slept = 0; x.f.onSleep = async name => { if (name.startsWith('workspace-wait-') && ++slept === 2) await x.done(); };
  const out = await x.loop(uid) as any; assert.equal(out.status, 'waiting_decision', JSON.stringify(out));
  assert.equal(x.f.starts, 1); assert.equal(x.f.destroyed, 1); assert.equal(await x.ledger(uid), 'accepted');
  const [p, ...more] = x.proposals(); assert.equal(more.length, 0); assert.equal(p.status, 'proposed'); assert.ok(x.run(uid).proposal_uid);
  const payload = JSON.parse(p.payload_json); assert.match(payload.workspace_result.manifest_ref, /^wm-[a-f0-9]{64}$/); assert.match(payload.workspace_result.manifest_sha256, /^[a-f0-9]{64}$/);
  assert.match(payload.text, /Nothing has been pushed to GitHub/); assert.doesNotMatch(p.payload_json, /synthetic fix/);
  const slot = x.slot(uid); assert.equal(slot.state, 'released'); assert.deepEqual([slot.settlement.charged_microusd, slot.settlement.measured], [100000, false]);
  assert.equal(x.f.hostCalls.includes('terminate'), false, 'an accepted job is not cancelled');
  // The Workflow is replayed from its saved steps: nothing runs twice.
  const before = x.steps.length; await x.loop(uid); assert.equal(x.steps.length, before); assert.equal(x.f.starts, 1);
  assert.doesNotMatch(JSON.stringify([...x.saved.values()]), /synthetic fix|bundle/);
}));

test('off, a branch, no host, no policy or a task the policy does not name: the run never becomes a coding job', () => each(async x => {
  assert.deepEqual(workspaceJobFor(x.env, 201), JOB); assert.equal(workspaceJobFor(x.env, 202), null);
  for (const change of [{ WORKSPACE_HOST: undefined }, { WORKSPACE_BROKER_STATE: undefined }, { WORKSPACE_BROKER_MODE: 'off' }, { ENVIRONMENT: 'production' }, { BRANCH_CODE: 'ca' }, { WORKSPACE_BROKER_POLICY_JSON: undefined }])
    assert.equal(workspaceJobFor({ ...x.env, ...change }, 201), null, JSON.stringify(Object.keys(change)));
  const read = (jobs: unknown) => { x.setPolicy({ jobs }); return workspaceBrokerPolicy(x.env); };
  assert.deepEqual(read(undefined)!.jobs, []); assert.equal(read([JOB])!.jobs.length, 1);
  for (const bad of [null, {}, [JOB, JOB], [{ ...JOB, extra: 1 }], [{ ...JOB, base_sha: 'main' }], [{ ...JOB, max_duration_s: 601 }], [{ ...JOB, scope_paths: [] }], [{ ...JOB, task_id: 0 }]]) assert.equal(read(bad), null, JSON.stringify(bad));
  const off = await fixture();
  try {
    off.env.ENVIRONMENT = 'production'; const uid = await off.start();
    await assert.rejects(off.loop(uid), /must not reach a model/, 'the ordinary path runs, as before'); assert.equal(off.steps.some(s => s.startsWith('workspace')), false); assert.equal(off.f.starts, 0);
  } finally { off.w.close(); }
  assert.doesNotMatch(readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8'), /WORKSPACE_HOST/);
}));

test('a failed job, a job over its time and a missing bundle end the run with their reason and free the budget', async () => {
  await each(async x => { const uid = await x.start(); x.f.onSleep = name => name === 'workspace-wait-1' ? x.done(1) : null;
    const out = await x.loop(uid) as any; assert.deepEqual([out.status, out.refusal], ['failed', 'workspace_command_failed']); assert.equal(x.slot(uid).state, 'released'); assert.equal(x.proposals().length, 0);
    assert.equal((x.w.db.prepare('SELECT status FROM scope_tasks WHERE id = 201').get() as any).status, 'open'); assert.doesNotMatch(x.run(uid).steps_json, /could not be confirmed/); });
  await each(async x => { const uid = await x.start(); const out = await x.loop(uid) as any;
    assert.deepEqual([out.status, out.refusal], ['failed', 'workspace_timeout']); assert.equal(x.f.destroyed, 1); assert.equal(await x.ledger(uid), 'cancelled'); assert.equal(x.slot(uid).state, 'released'); });
  await each(async x => { x.f.bundle = false; const uid = await x.start(); const out = await x.loop(uid) as any;
    assert.deepEqual([out.status, out.refusal], ['failed', 'workspace_unavailable']); assert.equal(x.f.materialized, 4, 'a 503 is tried again, then given up'); assert.equal(x.f.starts, 0);
    const s = x.slot(uid); assert.equal(s.state, 'released'); assert.equal(s.settlement.charged_microusd, 0, 'nothing ran, so nothing is charged'); assert.equal(x.f.hostCalls.includes('terminate'), false); });
});

test('a full pool waits its turn, then is withdrawn without a bill; a place that opens starts the job', async () => {
  const hold = (x: any) => x.env.WORKSPACE_ADMISSION.get('workspace-admission:shared-quota:v1').fetch('https://x/op', { method: 'POST', body: JSON.stringify({ op: 'admission.request', caller: { tenantId: 9, companyId: 9 },
    args: [{ run_uid: 'other', tenant_id: 9, agent_id: 9, provider: 'cloudflare', region: 'weur', compute_reserve_microusd: 5 }] }) });
  await each(async x => { await hold(x); const uid = await x.start(); const out = await x.loop(uid) as any;
    assert.deepEqual([out.status, out.refusal], ['failed', 'workspace_queue_timeout']); assert.equal(x.steps.filter(s => s.startsWith('workspace-start-')).length, QUEUE_TRIES);
    const s = x.slot(uid); assert.deepEqual([s.state, s.settlement], ['withdrawn', null]); assert.doesNotMatch(x.run(uid).steps_json, /could not be confirmed/); assert.equal(x.steps.includes('workspace-stop-2'), false); assert.equal(x.f.starts, 0); });
  await each(async x => { await hold(x); const uid = await x.start();
    x.f.onSleep = async name => { if (name === 'workspace-queue-2') await x.env.WORKSPACE_ADMISSION.get('workspace-admission:shared-quota:v1').fetch('https://x/op', { method: 'POST', body: JSON.stringify({ op: 'admission.settle', caller: { tenantId: 9, companyId: 9 }, args: ['other', 1, 5] }) });
      if (name === 'workspace-wait-1') await x.done(); };
    assert.equal((await x.loop(uid) as any).status, 'waiting_decision'); assert.equal(x.f.starts, 1); });
});

test('a start whose answer was lost is not repeated, and a short host outage is ridden out', () => each(async x => {
  const uid = await x.start(); const real = x.env.WORKSPACE_HOST.create; let lost = true;
  x.env.WORKSPACE_HOST.create = async (...a: any[]) => { const r = await real(...a); if (lost) { lost = false; throw Error('answer lost'); } return r; };
  x.f.onSleep = async name => { if (name === 'workspace-wait-1') x.f.down = 2; if (name === 'workspace-wait-2') await x.done(); };
  assert.equal((await x.loop(uid) as any).status, 'waiting_decision'); assert.equal(x.f.starts, 1); assert.equal(x.f.materialized, 1);
}));

test('cancelling the run, a halt and the engine going off each stop the container', async () => {
  await each(async x => { const uid = await x.start(); x.f.onSleep = async name => { if (name === 'workspace-wait-1') { await terminateRun(x.env, uid, 'cancelled_by_person'); assert.equal(x.f.destroyed, 1, 'the cancel itself stops it'); assert.equal(x.slot(uid).state, 'released'); } };
    const out = await x.loop(uid) as any; assert.equal(out.status, 'cancelled'); assert.equal(x.f.destroyed, 1); assert.equal(await x.ledger(uid), 'cancelled'); assert.equal(x.slot(uid).state, 'released'); assert.equal(x.proposals().length, 0); });
  for (const stop of [async (x: any) => { await x.env.RATE_LIMITS.put(HALT_KEY, '1'); }, async (x: any) => { x.env.AGENT_ENGINE = 'off'; }]) await each(async x => { const uid = await x.start();
    x.f.onSleep = name => name === 'workspace-wait-1' ? stop(x) : null; const out = await x.loop(uid) as any; assert.equal(out.status, 'halted', JSON.stringify(out)); assert.equal(x.steps.includes('workspace-watch-3'), false, 'at the next look'); assert.equal(x.f.destroyed, 1); assert.equal(x.slot(uid).state, 'released'); });
  // The run ended some other way (its project moved): the next look stops the job.
  await each(async x => { const uid = await x.start(); x.f.onSleep = name => { if (name === 'workspace-wait-1') x.w.db.prepare("UPDATE agent_task_runs SET status = 'refused', refusal = 'scope_moved' WHERE uid = ?").run(uid); };
    const out = await x.loop(uid) as any; assert.deepEqual([out.status, out.refusal], ['refused', 'scope_moved']); assert.equal(x.steps.includes('workspace-watch-3'), false); assert.equal(x.f.destroyed, 1); assert.equal(x.slot(uid).state, 'released'); });
  // The host cannot be reached while a person cancels: the cancel still lands.
  await each(async x => { const uid = await x.start(); x.f.onSleep = async name => { if (name === 'workspace-wait-1') { x.f.down = 1; await terminateRun(x.env, uid, 'cancelled_by_person'); assert.equal(x.run(uid).status, 'cancelled'); assert.equal(x.slot(uid).settlement, null); } };
    await x.loop(uid); assert.equal(x.f.destroyed, 1); assert.equal(x.slot(uid).state, 'released'); });
  // The preview switched off mid-job: it can still be watched and stopped.
  await each(async x => { const uid = await x.start(); x.f.onSleep = name => { if (name === 'workspace-wait-1') x.env.WORKSPACE_BROKER_MODE = 'off'; };
    const out = await x.loop(uid) as any; assert.equal(out.refusal, 'workspace_timeout'); assert.equal(x.f.destroyed, 1); assert.equal(x.slot(uid).state, 'released'); });
});

test('a container nobody can confirm stopped keeps the budget and says so; a cancel is never blocked by it', async () => {
  await each(async x => { const uid = await x.start(); x.f.destroyFails = true; const out = await x.loop(uid) as any;
    assert.equal(out.status, 'failed'); assert.notEqual(x.slot(uid).state, 'released'); assert.equal(x.slot(uid).settlement, null); assert.match(x.run(uid).steps_json, /could not be confirmed stopped/);
    // Later the container does go: the same call gives the budget back, once.
    x.f.destroyFails = false; const f = await finishWorkspace(x.env, uid, COMPANY, x.f.now); assert.equal(f.released, true); assert.equal(x.slot(uid).state, 'released');
    const at = x.slot(uid).settlement.at; x.f.now += 5000; assert.equal((await finishWorkspace(x.env, uid, COMPANY, x.f.now)).released, true); assert.equal(x.slot(uid).settlement.at, at); });
  await each(async x => { const uid = await x.start(); x.f.destroyFails = true; x.f.onSleep = async name => { if (name === 'workspace-wait-1') { await terminateRun(x.env, uid, 'cancelled_by_person'); assert.equal(x.run(uid).status, 'cancelled'); x.f.destroyFails = false; } };
    await x.loop(uid); assert.equal(x.slot(uid).state, 'released'); });
  // The budget store is down: nothing is assumed released.
  await each(async x => { const uid = await x.start(); x.f.onSleep = async name => { if (name === 'workspace-wait-1') { await x.done(); x.f.admissionDown = true; } if (name === 'workspace-stop-wait-2') x.f.admissionDown = false; };
    assert.equal((await x.loop(uid) as any).status, 'waiting_decision'); assert.equal(x.slot(uid).state, 'released'); assert.ok(x.steps.includes('workspace-stop-3')); });
});

test('a host that always says running is not believed past the deadline, nor one that says not cleaned', () => each(async x => {
  const uid = await x.start(), real = x.env.WORKSPACE_HOST.cleanup; let asked = 0;
  x.env.WORKSPACE_HOST.get = async (ref: any) => ({ ok: true, value: { ref, state: 'running' } });
  x.env.WORKSPACE_HOST.cleanup = async (...a: any[]) => ++asked < 3 ? { ok: true, value: { cleaned: false } } : real(...a);
  const out = await x.loop(uid) as any; assert.equal(out.refusal, 'workspace_timeout'); assert.equal(x.steps.filter(s => s.startsWith('workspace-watch-')).length, 8, '60 s of work and 60 s of grace, looked at every 20 s');
  assert.equal(asked, 3); assert.equal(x.slot(uid).state, 'released');
}));

test('a result is put up only where the agent may propose', () => each(async x => {
  const uid = await x.start(), row = (sql: string) => x.w.db.prepare(sql).get() as any;
  const parts = [row(`SELECT * FROM agent_task_runs WHERE uid = '${uid}'`), row(`SELECT * FROM team_agents WHERE id = ${AGENT}`), row('SELECT * FROM scope_tasks WHERE id = 201')];
  const made = { manifest_ref: 'wm-' + 'a'.repeat(64), checkpoint_manifest_ref: null, signature_verified: true, manifest_sha256: 'b'.repeat(64) };
  const code = async (task: object) => { try { await workspaceProposal(x.env, parts[0], parts[1], { ...parts[2], ...task }, made); return 'ok'; } catch (e) { return ((await (e as Response).json()) as any).code; } };
  const { effectiveBook } = await import('../src/services/agents/teams.ts'), { MODULES, optionsIn } = await import('../src/services/agents/catalogue.ts'), { optionRowIn } = await import('../src/services/agents/agentRun.ts'); const { rules } = await effectiveBook(x.env, { kind: 'project', id: PROJECT } as any, parts[1].role_key);
  const denied = MODULES.flatMap(m => optionsIn(m.key).map(option => ({ module: m.key, option }))).find(o => optionRowIn(o.module, o.option) && !rules.may_propose.includes(o.option))!; assert.ok(denied);
  assert.equal(await code({ module: denied.module, option: denied.option }), 'workspace_proposal_refused'); assert.equal(await code({ option: null }), 'workspace_scope_refused'); assert.equal(x.proposals().length, 0);
  assert.equal(await code({}), 'ok'); assert.equal(x.proposals().length, 1);
}));

test('admitted but never recorded by the host: the budget waits for the deadline, then is given back', () => each(async x => {
  x.f.images = IMAGE.replace(/a{64}/, 'c'.repeat(64)); const uid = await x.start(); await x.loop(uid);
  assert.equal(x.run(uid).refusal, 'workspace_image_mismatch'); assert.equal(x.f.starts, 0); assert.equal(x.rows.size, 0);
  assert.equal(x.slot(uid).state, 'released'); assert.ok(x.steps.filter(s => s.startsWith('workspace-stop-')).length >= 3, 'not before its deadline');
}));

test('the broker gives a lease back only for a closed run, and only with the container gone', () => each(async x => {
  const uid = await x.start(), c = workspaceBrokerControl(x.env, COMPANY); const code = async (r: any) => { const v = await r; return v.ok ? 'ok' : v.code; };
  assert.equal(await code(c.release(uid, true)), 'execution_not_authorized');
  x.w.db.prepare("UPDATE agent_task_runs SET status = 'running' WHERE uid = ?").run(uid); x.w.db.prepare("UPDATE scope_tasks SET status = 'in_progress' WHERE id = 201").run();
  assert.deepEqual(await startWorkspace(x.env, uid), { state: 'started' }); assert.deepEqual(await startWorkspace(x.env, uid), { state: 'started' }); assert.equal(x.f.starts, 1);
  assert.equal(await code(c.release(uid, true)), 'workspace_not_closed'); await c.cancel(uid);
  for (const gone of [false, undefined, 'yes'] as any[]) assert.equal(await code(c.release(uid, gone)), 'cleanup_unconfirmed'); assert.equal(x.slot(uid).settlement, null);
  assert.equal(await code(c.release(uid, true)), 'ok'); assert.equal(x.slot(uid).state, 'released');
  assert.equal(await code(workspaceBrokerControl(x.env, COMPANY + 1).release(uid, true)), 'execution_not_authorized', 'another tenant has no such run');
}));
