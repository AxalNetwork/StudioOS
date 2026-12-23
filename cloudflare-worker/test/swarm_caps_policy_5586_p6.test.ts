/**
 * D5586 part 6 (#5586): the coordinator's caps and each venture's swarm policy as D1 records (D1), the Cloudflare-only
 * provider reader (E1) and the coordinator's alarm (F1).
 *
 *   1. The migration on a fresh build: both tables, every default closed, CHECKs refuse a bad provider, region, count
 *      or modality list.
 *   2. Caps: rows become `AdmissionLimits`; no row admits nothing; a failed read keeps the base; a bad row is skipped.
 *   3. Venture policy: a row reads whole or is `unavailable`; no row is `none` with a policy that admits nothing; another
 *      venture's row is never read.
 *   4. The provider reader: Cloudflare through `AGENT_TASK`, every Workflow status mapped; every other provider, no
 *      binding, no instance and a throw are `unknown`; the measured cost is never a number.
 *   5. The coordinator reads its caps from D1: no cap row, no lease admitted; a cap row admits; a call that leaves work
 *      sets the alarm.
 *   6. The alarm: reconcile through the reader, promote under the D1 policy, admit under the D1 caps, re-arm while
 *      there is work and delete the alarm when there is none; only the coordinator's own name runs it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/swarm_caps_policy_5586_p6.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { closedPolicy, limitsFromCaps, policyFromRow, readPromotePolicies, readSwarmCaps, readVenturePolicy } from '../src/services/agents/swarmPolicyRecord.ts';
import { cloudflareProviderReader, observeWorkflowStatus } from '../src/services/agents/workspaceProviderReader.ts';
import { ADMISSION_TICK_MS, COORDINATOR_LIMITS, WorkspaceAdmission, hasAdmissionWork } from '../src/durable-objects/workspace-admission.ts';
import { WORKSPACE_ADMISSION_OBJECT } from '../src/services/agents/workspaceAdmissionClient.ts';
import { readStorageUsed } from '../src/services/agents/swarmStorage.ts';
import { emptyAdmissionState } from '../src/services/agents/workspaceAdmission.ts';
import { swarmOf } from '../src/services/agents/swarmAdmission.ts';
import { MODELS, V7, V8, request, sent } from './_swarm_world_5586.ts';

function fresh() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  return { db, DB: d1Over(db) };
}
const throws = (db: DatabaseSync, sql: string, ...args: any[]) => assert.throws(() => db.prepare(sql).run(...args), /CHECK|constraint/i, sql);
const MODS = (patch: Record<string, unknown> = {}) => JSON.stringify({
  document: { max_concurrent: 2, providers: ['cloudflare'], models: [MODELS.document] },
  code: { max_concurrent: 1, providers: ['cloudflare'], models: [MODELS.code] }, ...patch });

test('1. migration: both tables on a fresh build, every default closed, CHECKs refuse what does not read', () => {
  const { db } = fresh();
  const cols = (t: string) => Object.fromEntries((db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => [c.name, [c.dflt_value, c.pk]]));
  const caps = cols('swarm_provider_caps');
  assert.deepEqual(Object.keys(caps), ['provider', 'region', 'max_running', 'updated_at', 'updated_by']);
  assert.deepEqual([caps.provider[1], caps.region[1], caps.region[0], caps.max_running[0]], [1, 2, "''", '0']);
  const pol = cols('swarm_venture_policies');
  assert.deepEqual(Object.keys(pol), ['tenant_id', 'company_id', 'halted', 'max_concurrent', 'max_waiting', 'modalities_json',
    'render_budget_microusd', 'storage_quota_bytes', 'render_approval_required', 'updated_at', 'updated_by']);
  assert.deepEqual([pol.halted[0], pol.max_concurrent[0], pol.max_waiting[0], pol.modalities_json[0], pol.render_budget_microusd[0],
    pol.storage_quota_bytes[0], pol.render_approval_required[0]], ['0', '0', '0', "'{}'", '0', '0', '1'], 'closed defaults');
  db.prepare("INSERT INTO swarm_provider_caps (provider) VALUES ('cloudflare')").run();
  db.prepare("INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('cloudflare', 'weur', 4)").run();
  assert.throws(() => db.prepare("INSERT INTO swarm_provider_caps (provider) VALUES ('cloudflare')").run(), /UNIQUE|PRIMARY/i, 'one cap per provider and region');
  throws(db, "INSERT INTO swarm_provider_caps (provider) VALUES ('moon')");
  throws(db, "INSERT INTO swarm_provider_caps (provider, region) VALUES ('aws', 'EU')");
  throws(db, "INSERT INTO swarm_provider_caps (provider, region) VALUES ('aws', 'eu west')");
  throws(db, "INSERT INTO swarm_provider_caps (provider, region) VALUES ('aws', 'x')");
  throws(db, "INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('aws', 'weur', -1)");
  db.prepare('INSERT INTO swarm_venture_policies (tenant_id, company_id) VALUES (7, 70)').run();
  assert.throws(() => db.prepare('INSERT INTO swarm_venture_policies (tenant_id, company_id) VALUES (7, 70)').run(), /UNIQUE|PRIMARY/i);
  throws(db, 'INSERT INTO swarm_venture_policies (tenant_id, company_id) VALUES (0, 70)');
  throws(db, 'INSERT INTO swarm_venture_policies (tenant_id, company_id, halted) VALUES (7, 71, 2)');
  throws(db, "INSERT INTO swarm_venture_policies (tenant_id, company_id, modalities_json) VALUES (7, 71, '[]')");
  throws(db, "INSERT INTO swarm_venture_policies (tenant_id, company_id, modalities_json) VALUES (7, 71, '{nope')");
  throws(db, 'INSERT INTO swarm_venture_policies (tenant_id, company_id, render_budget_microusd) VALUES (7, 71, -5)');
  throws(db, 'INSERT INTO swarm_venture_policies (tenant_id, company_id, max_concurrent) VALUES (7, 71, 1001)');
});

test('2. caps: rows become the limits; no row admits nothing; a failed read keeps the base; a bad row is skipped', async () => {
  const { db, DB } = fresh();
  const none = await readSwarmCaps({ DB }, COORDINATOR_LIMITS);
  assert.deepEqual([none.state, none.caps, none.limits.per_provider_running, none.limits.per_region_running], ['none', 0, {}, {}]);
  db.prepare("INSERT INTO swarm_provider_caps (provider, max_running) VALUES ('cloudflare', 6)").run();
  db.prepare("INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('cloudflare', 'weur', 4)").run();
  db.prepare("INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('aws', 'us-east-1', 0)").run();
  const r = await readSwarmCaps({ DB }, COORDINATOR_LIMITS);
  assert.equal(r.state, 'recorded');
  assert.equal(r.caps, 3);
  assert.deepEqual(r.limits.per_provider_running, { cloudflare: 6 });
  assert.deepEqual(r.limits.per_region_running, { 'cloudflare:weur': 4, 'aws:us-east-1': 0 });
  assert.deepEqual([r.limits.per_tenant_running, r.limits.max_waiting, r.limits.lease_ms, r.limits.halted],
    [COORDINATOR_LIMITS.per_tenant_running, COORDINATOR_LIMITS.max_waiting, COORDINATOR_LIMITS.lease_ms, false], 'only the caps come from D1');
  const failing = { DB: { prepare: () => { throw new Error('D1 down'); } } } as any;
  const down = await readSwarmCaps(failing, COORDINATOR_LIMITS);
  assert.deepEqual([down.state, down.limits], ['unavailable', COORDINATOR_LIMITS]);
  assert.equal((await readSwarmCaps(undefined, COORDINATOR_LIMITS)).state, 'unavailable');
  const mixed = limitsFromCaps(COORDINATOR_LIMITS, [
    { provider: 'moon', region: '', max_running: 9 }, { provider: 'gcp', region: 'Bad Region', max_running: 9 },
    { provider: 'azure', region: '', max_running: -1 }, { provider: 'azure', region: '', max_running: 1.5 }, { provider: 'gcp', region: '', max_running: 2 }]);
  assert.deepEqual([mixed.caps, mixed.limits.per_provider_running, mixed.limits.per_region_running], [1, { gcp: 2 }, {}]);
});

test('3. venture policy: whole or unavailable; no row is `none` and admits nothing; another venture\'s row is not read', async () => {
  const { db, DB } = fresh();
  const none = await readVenturePolicy({ DB }, V7);
  assert.equal(none.state, 'none');
  assert.deepEqual((none as any).policy, closedPolicy(V7));
  assert.deepEqual([closedPolicy(V7).max_concurrent, closedPolicy(V7).modalities, closedPolicy(V7).render_budget_microusd, closedPolicy(V7).storage_quota_bytes,
    closedPolicy(V7).halted], [0, {}, 0, 0, false]);
  db.prepare(`INSERT INTO swarm_venture_policies (tenant_id, company_id, halted, max_concurrent, max_waiting, modalities_json, render_budget_microusd,
    storage_quota_bytes, render_approval_required) VALUES (8, 80, 0, 9, 9, ?, 1, 1, 0)`).run(MODS());
  assert.equal((await readVenturePolicy({ DB }, V7)).state, 'none', 'another venture\'s row is not this one\'s');
  db.prepare(`INSERT INTO swarm_venture_policies (tenant_id, company_id, halted, max_concurrent, max_waiting, modalities_json, render_budget_microusd,
    storage_quota_bytes, render_approval_required) VALUES (7, 70, 1, 3, 4, ?, 5000, 6000, 0)`).run(MODS());
  const r = await readVenturePolicy({ DB }, V7);
  assert.equal(r.state, 'recorded');
  const p = (r as any).policy;
  assert.deepEqual([p.tenant_id, p.company_id, p.halted, p.max_concurrent, p.max_waiting, p.render_budget_microusd, p.storage_quota_bytes, p.render_approval_required],
    [7, 70, true, 3, 4, 5000, 6000, false]);
  assert.deepEqual(p.modalities, { document: { max_concurrent: 2, providers: ['cloudflare'], models: [MODELS.document] },
    code: { max_concurrent: 1, providers: ['cloudflare'], models: [MODELS.code] } });
  const bad = (m: Record<string, unknown>) => { db.prepare('UPDATE swarm_venture_policies SET modalities_json = ? WHERE tenant_id = 7').run(MODS(m)); return readVenturePolicy({ DB }, V7); };
  for (const [why, m] of [
    ['an unknown modality', { telepathy: { max_concurrent: 1, providers: ['cloudflare'], models: ['m'] } }],
    ['an unknown provider', { document: { max_concurrent: 1, providers: ['moon'], models: ['m'] } }],
    ['a repeated provider', { document: { max_concurrent: 1, providers: ['cloudflare', 'cloudflare'], models: ['m'] } }],
    ['a negative count', { document: { max_concurrent: -1, providers: ['cloudflare'], models: ['m'] } }],
    ['a model that is not a name', { document: { max_concurrent: 1, providers: ['cloudflare'], models: [''] } }],
    ['a repeated model', { document: { max_concurrent: 1, providers: ['cloudflare'], models: ['m', 'm'] } }],
    ['a list where an entry goes', { document: [1] }],
    ['no models', { document: { max_concurrent: 1, providers: ['cloudflare'] } }],
  ] as const) assert.deepEqual(await bad(m as any), { state: 'unavailable' }, why);
  assert.equal(policyFromRow({ ...({} as any), tenant_id: 7, company_id: 70, halted: 0, max_concurrent: 1, max_waiting: 1, modalities_json: '{}',
    render_budget_microusd: 0, storage_quota_bytes: 0, render_approval_required: 1 }, V8), null, 'a row of another venture is never this one\'s');
  assert.deepEqual(await readVenturePolicy({ DB: { prepare: () => { throw new Error('D1 down'); } } } as any, V7), { state: 'unavailable' });
  assert.deepEqual(await readVenturePolicy({ DB }, { tenant_id: 0, company_id: 70 }), { state: 'unavailable' });
  // promote's map: a venture whose policy is unavailable is left out (admits nothing); one with no row is closed.
  const map = await readPromotePolicies({ DB }, [V7, V8, V8, { tenant_id: 9, company_id: 90 }]);
  assert.deepEqual(Object.keys(map).sort(), ['t8:c80', 't9:c90']);
  assert.deepEqual(map['t9:c90'], { policy: closedPolicy({ tenant_id: 9, company_id: 90 }), storage_used_bytes: null });
  assert.equal(map['t8:c80'].policy.max_concurrent, 9);
});

test('4. provider reader: Cloudflare through AGENT_TASK; every other provider, no binding or instance and a throw are unknown', async () => {
  const statuses: Record<string, string> = { r_q: 'queued', r_r: 'running', r_w: 'waiting', r_p: 'paused', r_wp: 'waitingForPause',
    r_c: 'complete', r_e: 'errored', r_t: 'terminated', r_u: 'unknown', r_x: 'something-new' };
  const asked: string[] = [];
  const AGENT_TASK = { get: async (id: string) => { asked.push(id); if (id === 'r_throw') throw new Error('instance.not_found');
    return { status: async () => ({ status: statuses[id] }) }; } };
  const read = cloudflareProviderReader({ AGENT_TASK } as any);
  const lease = (run_uid: string, provider = 'cloudflare') => ({ run_uid, generation: 1, tenant_id: 7, provider, region: 'weur' } as any);
  const want: Record<string, string> = { r_q: 'running', r_r: 'running', r_w: 'running', r_p: 'running', r_wp: 'running',
    r_c: 'gone', r_e: 'gone', r_t: 'gone', r_u: 'unknown', r_x: 'unknown', r_throw: 'unknown' };
  for (const [uid, state] of Object.entries(want)) assert.deepEqual(await read(lease(uid)), { state, measured_microusd: 'unavailable' }, uid);
  assert.deepEqual(asked, Object.keys(want), 'the run uid is the instance id');
  for (const p of ['azure', 'gcp', 'aws', 'byoc']) assert.deepEqual(await read(lease('r_r', p)), { state: 'unknown', measured_microusd: 'unavailable' }, p);
  assert.equal(asked.length, Object.keys(want).length, 'no other provider reaches the binding');
  assert.deepEqual(await cloudflareProviderReader({} as any)(lease('r_r')), { state: 'unknown', measured_microusd: 'unavailable' });
  assert.deepEqual(await cloudflareProviderReader({ AGENT_TASK: { get: async () => ({ status: async () => { throw new Error('x'); } }) } } as any)(lease('r_r')).then(o => o.state), 'unknown');
  assert.deepEqual(observeWorkflowStatus(undefined), { state: 'unknown', measured_microusd: 'unavailable' });
});

// ---- the coordinator over an in-memory Durable Object storage with an alarm ----------------------------------------
function storage() {
  let data = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const alarm = { at: null as number | null, sets: 0, deletes: 0 };
  return {
    alarm,
    async get(k: string) { return structuredClone(data.get(k)); },
    async getAlarm() { return alarm.at; },
    async setAlarm(at: number) { alarm.at = at; alarm.sets++; },
    async deleteAlarm() { alarm.at = null; alarm.deletes++; },
    transaction<T>(fn: (txn: { get: (k: string) => Promise<unknown>; put: (k: string, v: unknown) => Promise<void> }) => Promise<T>): Promise<T> {
      const run = chain.then(async () => {
        const copy = new Map([...data].map(([k, v]) => [k, structuredClone(v)]));
        const out = await fn({ get: async k => structuredClone(copy.get(k)), put: async (k, v) => { copy.set(k, structuredClone(v)); } });
        data = copy;
        return out;
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}
class TestAdmission extends WorkspaceAdmission {
  static now = 1_000_000;
  protected clock() { return TestAdmission.now; }
}
function coordinator(env: Record<string, unknown>, name = WORKSPACE_ADMISSION_OBJECT) {
  const st = storage();
  const obj = new TestAdmission({ id: { name }, storage: st } as any, env as any);
  const op = async (caller: typeof V7, o: string, args: unknown[]) => (await obj.fetch(new Request('https://x/op', { method: 'POST',
    body: JSON.stringify({ op: o, caller: { tenantId: caller.tenant_id, companyId: caller.company_id }, args }) }))).json() as Promise<any>;
  const state = async () => (await st.get('workspace-admission-v1')) as any;
  return { obj, op, st, state };
}
const leaseReq = (run_uid: string) => ({ run_uid, tenant_id: 7, agent_id: 1, provider: 'cloudflare', region: 'weur', compute_reserve_microusd: 10 });

test('5. the coordinator reads its caps from D1: no row admits no lease, a row admits; a call that leaves work arms the alarm', async () => {
  TestAdmission.now = 1_000_000;
  const { db, DB } = fresh();
  const c = coordinator({ DB });
  const first = await c.op(V7, 'admission.request', [leaseReq('run_one')]);
  assert.equal(first.value.state, 'waiting', 'no cap row: the lease waits');
  assert.equal(c.st.alarm.at, TestAdmission.now + ADMISSION_TICK_MS, 'work: the alarm is set');
  TestAdmission.now += 1000;
  await c.op(V7, 'admission.request', [leaseReq('run_two')]);
  assert.equal(c.st.alarm.at, 1_000_000 + ADMISSION_TICK_MS, 'a call never pushes a set alarm back');
  assert.equal(c.st.alarm.sets, 1);
  db.prepare("INSERT INTO swarm_provider_caps (provider, max_running) VALUES ('cloudflare', 1)").run();
  assert.equal((await c.op(V7, 'admission.request', [leaseReq('run_one')])).value.state, 'waiting', 'a provider cap alone: the region has none');
  db.prepare("INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('cloudflare', 'weur', 5)").run();
  assert.equal((await c.op(V7, 'admission.request', [leaseReq('run_one')])).value.state, 'admitted', 'both caps recorded: admitted');
  assert.equal((await c.op(V7, 'admission.request', [leaseReq('run_two')])).value.state, 'waiting', 'the provider cap of 1 holds');
  // The planning read shows the recorded caps.
  const plan = await (await c.obj.fetch(new Request('https://x/planning'))).json() as any;
  assert.equal(plan.value.effective_cap, 1, 'the provider cap of 1 under the regional cap of 5');
  assert.deepEqual(plan.value.queue.map((q: any) => q.run_uid), ['run_two']);
  assert.notEqual(plan.value.queue[0].quota, 'unset', 'the caps are set now');
  // A D1 failure falls back to no caps: nothing new is admitted, nothing breaks.
  const down = coordinator({ DB: { prepare: () => { throw new Error('D1 down'); } } });
  assert.equal((await down.op(V7, 'admission.request', [leaseReq('run_x')])).value.state, 'waiting');
  // D5586-p7: with D1 down the venture's policy is not assumed: request and promote are refused, nothing is held.
  for (const [o, args] of [['swarm.request', [request(V7, 'document'), sent()]], ['swarm.promote', []]] as const) {
    const r = await down.op(V7, o, args as unknown as unknown[]);
    assert.deepEqual([r.ok, r.code, r.status], [false, 'policy_unavailable', 503], o);
  }
  assert.deepEqual(Object.keys(swarmOf(await down.state()).tickets), []);
  // A storage without alarms never changes the answer.
  const noAlarm = new TestAdmission({ id: { name: WORKSPACE_ADMISSION_OBJECT }, storage: { ...storage(), getAlarm: async () => { throw new Error('no alarms'); } } } as any, { DB } as any);
  const r = await (await noAlarm.fetch(new Request('https://x/op', { method: 'POST', body: JSON.stringify({ op: 'admission.request', caller: { tenantId: 7, companyId: 70 }, args: [leaseReq('run_y')] }) }))).json() as any;
  assert.equal(r.ok, true);
});

test('6. the alarm: reconcile, promote under the D1 policy, admit under the D1 caps, re-arm while there is work, then stop', async () => {
  TestAdmission.now = 1_000_000;
  const { db, DB } = fresh();
  db.prepare("INSERT INTO swarm_provider_caps (provider, max_running) VALUES ('cloudflare', 1)").run();
  db.prepare("INSERT INTO swarm_provider_caps (provider, region, max_running) VALUES ('cloudflare', 'weur', 1)").run();
  const status: Record<string, string> = {};
  const AGENT_TASK = { get: async (id: string) => ({ status: async () => ({ status: status[id] ?? 'unknown' }) }) };
  const c = coordinator({ DB, AGENT_TASK });
  // Two leases: one admitted, one waits on the cap of 1.
  assert.equal((await c.op(V7, 'admission.request', [leaseReq('run_a')])).value.state, 'admitted');
  assert.equal((await c.op(V7, 'admission.request', [leaseReq('run_b')])).value.state, 'waiting');
  // A publication ticket (needs no storage) that waits on the venture's concurrency under its D1 policy (D5586-p7: the
  // coordinator reads the row; the caller sends none).
  const pol = { ...V7, halted: false, max_concurrent: 1, max_waiting: 5, render_budget_microusd: 1_000_000, storage_quota_bytes: 0,
    modalities: { final_publication: { max_concurrent: 1, providers: ['cloudflare'], models: [MODELS.final_publication] } } };
  const record = () => db.prepare(`INSERT INTO swarm_venture_policies (tenant_id, company_id, max_concurrent, max_waiting, modalities_json, render_budget_microusd, storage_quota_bytes)
    VALUES (7, 70, 1, 5, ?, 1000000, 0)`).run(JSON.stringify(pol.modalities));
  const p1 = request(V7, 'final_publication', { storage_bytes: 0 }), p2 = request(V7, 'final_publication', { storage_bytes: 0 });
  assert.equal((await c.op(V7, 'swarm.request', [p1, sent()])).code, 'modality_not_allowed', 'no policy row: the closed policy');
  record();
  assert.equal((await c.op(V7, 'swarm.request', [p1, sent()])).value.state, 'admitted');
  assert.equal((await c.op(V7, 'swarm.request', [p2, sent()])).value.state, 'waiting');
  await c.op(V7, 'swarm.settle', [p1.ticket_uid, 100]);
  db.prepare('DELETE FROM swarm_venture_policies').run();

  // Pass 1: the lease outlives its term and reconciles; the Workflow still runs, so it keeps its slot. The policy row
  // is gone: the waiting ticket is not promoted.
  TestAdmission.now += 61_000;
  status.run_a = 'running';
  await c.obj.alarm();
  let s = await c.state();
  assert.equal(s.slots.run_a.state, 'admitted', 'running: the slot stays held');
  assert.equal(s.slots.run_b.state, 'waiting');
  assert.equal(swarmOf(s).tickets[p2.ticket_uid].state, 'waiting', 'no policy row: nothing is promoted');
  assert.equal(c.st.alarm.at, TestAdmission.now + ADMISSION_TICK_MS, 'work: the next tick');

  // Pass 2: the Workflow completed, so the slot is released and the waiting lease is admitted; the venture's policy is
  // recorded, so the ticket is promoted.
  record();
  TestAdmission.now += 61_000;
  status.run_a = 'complete';
  await c.obj.alarm();
  s = await c.state();
  assert.equal(s.slots.run_a.state, 'released', 'complete: released');
  assert.equal(s.slots.run_a.settlement.measured, false, 'no priced record: the reserve, not measured');
  assert.equal(s.slots.run_b.state, 'admitted', 'the waiting lease takes the freed slot');
  assert.equal(swarmOf(s).tickets[p2.ticket_uid].state, 'admitted', 'promoted under the D1 policy');
  assert.equal(c.st.alarm.at, TestAdmission.now + ADMISSION_TICK_MS, 'a held lease is still work');

  // Pass 3: nothing left: the alarm is deleted, and a further pass keeps it off.
  await c.op(V7, 'swarm.settle', [p2.ticket_uid, 100]);
  TestAdmission.now += 61_000;
  status.run_b = 'errored';
  await c.obj.alarm();
  s = await c.state();
  assert.equal(s.slots.run_b.state, 'released');
  assert.equal(hasAdmissionWork(s), false);
  assert.equal(c.st.alarm.at, null, 'no work: no alarm');
  const deletes = c.st.alarm.deletes;
  await c.op(V7, 'swarm.snapshotFor', [V7]);
  assert.equal(c.st.alarm.at, null, 'a read leaves it off');
  assert.ok(c.st.alarm.deletes >= deletes);

  // Only the coordinator's own name runs a pass; another name deletes its alarm and changes nothing.
  const other = coordinator({ DB, AGENT_TASK }, 'other');
  other.st.alarm.at = 5;
  await other.obj.alarm();
  assert.deepEqual([other.st.alarm.at, await other.state()], [null, undefined]);
});

test('7. D5586-p8: the coordinator reads the venture\'s storage use from D1; not read, a storage ticket waits', async () => {
  TestAdmission.now = 1_000_000;
  const { db, DB } = fresh();
  let down = false;
  const c = coordinator({ DB: { ...DB, prepare: (sql: string) => { if (down && /work_graph_blobs/.test(sql)) throw new Error('D1 down'); return DB.prepare(sql); }, batch: (x: any) => DB.batch(x) } });
  const digest = (n: number) => n.toString(16).padStart(64, '0');
  const blob = (n: number, bytes: number, tenant = 7, company = 70, deleted: string | null = null) => db.prepare(`INSERT INTO work_graph_blobs
    (tenant_id, company_id, digest, byte_length, created_at, deleted_at) VALUES (?, ?, ?, ?, '2026-12-23T00:00:00Z', ?)`).run(tenant, company, digest(n), bytes, deleted);
  const upload = (n: number, bytes: number, status: string, tenant = 7, company = 70) => db.prepare(`INSERT INTO work_graph_media_uploads (upload_uid, tenant_id, company_id,
    object_class, asset_uid, access_class, digest, byte_length, part_bytes, part_count, r2_upload_id, context_digest, hash_words, admission_json, author_user_id, status, created_at, expires_at)
    VALUES (?, ?, ?, 'master', 'a', 'internal', ?, ?, 64, 2, 'r2', ?, ?, '{}', 1, ?, '2026-12-23T00:00:00Z', '2026-12-24T00:00:00Z')`)
    .run(`up_${n}`, tenant, company, digest(n), bytes, digest(1), digest(2), status);
  assert.equal(await readStorageUsed({ DB }, V7), 0, 'every stored object has a row, so none is a real 0');
  blob(1, 600); blob(2, 5000, 7, 70, '2026-12-23T01:00:00Z'); blob(3, 7000, 7, 71); blob(4, 9000, 8, 70);
  upload(5, 300, 'open'); upload(6, 4000, 'abandoned'); upload(7, 4000, 'completed'); upload(8, 4000, 'open', 8, 70); upload(10, 4000, 'open', 7, 71);
  assert.equal(await readStorageUsed({ DB }, V7), 900, 'live objects and open uploads of this tenant and company only');
  assert.equal(await readStorageUsed({ DB: { prepare: () => { throw new Error('D1 down'); } } } as any, V7), null, 'a failed read is null, never 0');
  assert.equal(await readStorageUsed({}, V7), null);

  db.prepare(`INSERT INTO swarm_venture_policies (tenant_id, company_id, max_concurrent, max_waiting, modalities_json, render_budget_microusd, storage_quota_bytes)
    VALUES (7, 70, 1, 5, ?, 1000000, 1000)`).run(JSON.stringify({ document: { max_concurrent: 1, providers: ['cloudflare'], models: [MODELS.document] } }));
  const doc = (storage_bytes: number) => request(V7, 'document', { storage_bytes });
  assert.equal((await c.op(V7, 'swarm.request', [doc(101), sent()])).code, 'storage_quota_exhausted', '900 of 1000 are used');
  const lie = await c.op(V7, 'swarm.request', [doc(101), { ...sent(), storage_used_bytes: 0 }]);
  assert.deepEqual([lie.ok, lie.code], [false, 'invalid_admission_call'], 'a caller cannot send its own figure');
  down = true;
  const unread = await c.op(V7, 'swarm.request', [doc(10), sent()]);
  assert.deepEqual([unread.code, unread.status], ['storage_unverified', 503]);
  down = false;

  const d1 = doc(10), d2 = doc(10);
  assert.equal((await c.op(V7, 'swarm.request', [d1, sent()])).value.state, 'admitted');
  assert.equal((await c.op(V7, 'swarm.request', [d2, sent()])).value.state, 'waiting');
  await c.op(V7, 'swarm.settle', [d1.ticket_uid, 50]);
  const reason = async () => swarmOf(await c.state()).tickets[d2.ticket_uid].wait_reason;
  down = true;
  assert.deepEqual(await c.op(V7, 'swarm.promote', []), { ok: true, value: [] });
  assert.equal(await reason(), 'storage_unverified');
  down = false;
  blob(9, 95);
  assert.deepEqual((await c.op(V7, 'swarm.promote', [])).value, []);
  assert.equal(await reason(), 'storage_quota_exhausted', '995 used: no room for 10 more');
  // Freed bytes make room, and the alarm alone now promotes the ticket: until part 8 it could not check storage.
  db.prepare("UPDATE work_graph_blobs SET deleted_at = '2026-12-23T02:00:00Z' WHERE byte_length = 95").run();
  await c.obj.alarm();
  assert.equal(swarmOf(await c.state()).tickets[d2.ticket_uid].state, 'admitted');
});

test('6b. hasAdmissionWork: waiting, held and reconciling leases and waiting tickets are work; ended ones are not', () => {
  const s = emptyAdmissionState() as any;
  assert.equal(hasAdmissionWork(s), false);
  for (const [state, work] of [['waiting', true], ['admitted', true], ['reconciling', true], ['released', false], ['withdrawn', false]] as const) {
    s.slots = { r: { state } };
    assert.equal(hasAdmissionWork(s), work, state);
  }
  s.slots = {};
  for (const [state, work] of [['waiting', true], ['admitted', false], ['settled', false], ['withdrawn', false]] as const) {
    swarmOf(s).tickets = { t: { state } } as any;
    assert.equal(hasAdmissionWork(s), work, `ticket ${state}`);
  }
});
