import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import adminCompute, { mount } from '../src/routes/admin_ai_agents_compute.ts';
import { WorkspaceAdmission } from '../src/durable-objects/workspace-admission.ts';
import { WORKSPACE_ADMISSION_OBJECT } from '../src/services/agents/workspaceAdmissionClient.ts';
import { workspacePlanning } from '../src/services/agents/workspacePlanning.ts';
import { emptyAdmissionState } from '../src/services/agents/workspaceAdmission.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const secret = 'synthetic-compute-planning-fixture'.repeat(2);
const slot = (state, sequence, region = 'weur') => ({
  run_uid: 'run-planning-' + sequence, tenant_id: 1, agent_id: 99, provider: 'cloudflare', region,
  state, generation: 1, sequence, enqueued_at: sequence * 1000,
  admitted_at: state === 'waiting' ? null : sequence * 1000,
  lease_expires_at: null, compute_reserve_microusd: 0, cancel_requested: false, settlement: null,
});

function fixture(t) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  t.after(() => db.close());
  loadSchema(db);
  const insert = db.prepare('INSERT INTO users (id, email, name, role, is_active) VALUES (?, ?, ?, ?, 1)');
  insert.run(1, 'super@example.invalid', 'Super', 'admin');
  insert.run(2, 'admin@example.invalid', 'Admin', 'admin');
  insert.run(3, 'founder@example.invalid', 'Founder', 'founder');
  db.exec('INSERT INTO super_admins (user_id) VALUES (1)');
  db.exec('UPDATE ai_agent_policy SET paused = 1, workspace_agents_cap = 1000, workspace_compute_spend_cap_cents = 0 WHERE id = 1');
  const records = emptyAdmissionState();
  let reads = 0;
  const storage = {
    get: async (key) => {
      assert.equal(key, 'workspace-admission-v1');
      reads++;
      return structuredClone(records);
    },
    put: () => assert.fail('a planning read wrote to storage'),
    transaction: () => assert.fail('a planning read started a transaction'),
  };
  const makeObject = (name = WORKSPACE_ADMISSION_OBJECT) => new WorkspaceAdmission({ id: { name }, storage } as any, {} as any);
  const object = makeObject();
  const env: any = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development',
    WORKSPACE_ADMISSION: { getByName: (name) => {
      assert.equal(name, WORKSPACE_ADMISSION_OBJECT);
      return { fetch: (url) => object.fetch(new Request(url)) };
    } },
  };
  const app = new Hono<any>().route(mount.path, adminCompute);
  app.onError((error, c) => c.json({ error: error.message }, (AUTH_ERROR_STATUSES[error.message] || 500) as any));
  const fetch = async (path = '', who = 1, method = 'GET') => {
    const headers = new Headers();
    if (who) {
      const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
      headers.set('authorization', 'Bearer ' + token);
    }
    return app.request('https://axal.vc' + mount.path + path, { method, headers }, env);
  };
  return { records, env, db, readCount: () => reads, makeObject, fetch };
}

test('both mounted reads require a Super Admin before reaching the coordinator', async (t) => {
  const f = fixture(t);
  for (const path of ['', '/leases/run-planning-1']) {
    for (const [who, expected] of [[0, 401], [2, 403], [3, 403]]) {
      assert.equal((await f.fetch(path, who)).status, expected);
    }
    assert.equal((await f.fetch(path, 1, 'POST')).status, 404);
  }
  assert.equal(f.readCount(), 0);
});

test('the overview counts held and queued leases without a write or physical runtime claim', async (t) => {
  const f = fixture(t);
  const slots = [slot('released', 4), slot('waiting', 3), slot('admitted', 2), slot('reconciling', 1, 'enam')];
  for (const row of slots) f.records.slots[row.run_uid] = row;
  const response = await f.fetch();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { registered_agents, policy, coordinator } = await response.json();
  assert.equal(registered_agents, 0);
  assert.deepEqual([policy.paused, policy.agents_cap, policy.compute_spend_cap_cents], [true, 1000, 0]);
  assert.deepEqual([coordinator.held, coordinator.admitted, coordinator.reconciling, coordinator.waiting, coordinator.effective_cap], [2, 1, 1, 1, 0]);
  assert.equal(coordinator.providers[0].cap, null);
  assert.deepEqual(coordinator.providers[0].regions.map(r => [r.region, r.cap]), [['enam', null], ['weur', null]]);
  assert.deepEqual(coordinator.queue.map(r => [r.run_uid, r.quota]), [['run-planning-1', 'unset'], ['run-planning-3', 'unset']]);
  assert.equal(coordinator.tenants[0].oldest_wait_at, 3000);
  assert.equal(f.readCount(), 1);
});

test('lease details read an exact recorded row and distinguish zero, unmeasured and missing', async (t) => {
  const f = fixture(t);
  f.records.slots['run-planning-1'] = slot('waiting', 1);
  f.records.slots['run-planning-2'] = { ...slot('released', 2), settlement: { at: 5000, generation: 1, measured: false, charged_microusd: 0 } };
  const pending = (await (await f.fetch('/leases/run-planning-1')).json()).lease;
  const closed = (await (await f.fetch('/leases/run-planning-2')).json()).lease;
  assert.deepEqual([pending.reserve_microusd, pending.charged_microusd, pending.measured], [0, null, null]);
  assert.deepEqual([closed.reserve_microusd, closed.charged_microusd, closed.measured], [0, 0, false]);
  assert.equal('agent_id' in closed, false);
  assert.equal('generation' in closed, false);
  assert.equal((await f.fetch('/leases/constructor')).status, 404);
  assert.equal((await f.fetch('/leases/a%2Fb')).status, 400);
  assert.equal((await f.makeObject('other').fetch(new Request('https://fixture/planning'))).status, 403);
});

test('source failures keep independent facts available and do not look like empty records', async (t) => {
  const f = fixture(t);
  delete f.env.WORKSPACE_ADMISSION;
  const partial = await (await f.fetch()).json();
  assert.equal(partial.coordinator, null);
  assert.equal(partial.registered_agents, 0);
  assert.equal(partial.policy.paused, true);
  assert.equal((await f.fetch('/leases/run-planning-1')).status, 503);

  f.env.WORKSPACE_ADMISSION = { getByName: () => ({ fetch: (url) => f.makeObject().fetch(new Request(url)) }) };
  f.db.exec('DROP TABLE team_agents');
  const independent = await (await f.fetch()).json();
  assert.equal(independent.registered_agents, null);
  assert.equal(independent.coordinator.queue_count, 0);

  f.db.exec('DELETE FROM ai_agent_policy');
  const emptyPolicy = await (await f.fetch()).json();
  assert.equal(emptyPolicy.policy_readable, true);
  assert.equal(emptyPolicy.policy, null);

  f.db.exec('DROP TABLE ai_agent_policy');
  const unavailablePolicy = await (await f.fetch()).json();
  assert.equal(unavailablePolicy.policy_readable, false);
  assert.equal(unavailablePolicy.policy, null);
  assert.equal(unavailablePolicy.coordinator.queue_count, 0);
});

test('row limits preserve the total and choose the first queue records by sequence', async (t) => {
  const f = fixture(t);
  for (let i = 55; i > 0; i--) f.records.slots['run-planning-' + i] = { ...slot('waiting', i), tenant_id: i };
  const { coordinator } = await (await f.fetch()).json();
  assert.equal(coordinator.waiting, 55);
  assert.equal(coordinator.queue_count, 55);
  assert.equal(coordinator.tenant_count, 55);
  assert.equal(coordinator.tenants.length, 50);
  assert.equal(coordinator.queue.length, 50);
  assert.equal(coordinator.queue.at(-1).run_uid, 'run-planning-50');
});

test('configured quotas combine provider and region ceilings and preserve an explicit zero', () => {
  const snapshot = workspacePlanning(emptyAdmissionState(), {
    halted: true, lease_ms: 1000, per_tenant_running: 1, per_tenant_waiting: 10, max_waiting: 100,
    per_provider_running: { cloudflare: 5, azure: 12, aws: 0 },
    per_region_running: { 'cloudflare:weur': 4, 'cloudflare:enam': 4, 'azure:west': 3, 'aws:central': 8 },
  });
  assert.equal(snapshot.effective_cap, 8);
  assert.equal(snapshot.limits.halted, true);
  assert.deepEqual(snapshot.providers.map(row => [row.provider, row.cap, row.effective_cap]),
    [['cloudflare', 5, 5], ['azure', 12, 3], ['gcp', null, 0], ['aws', 0, 0], ['byoc', null, 0]]);
});
