// D8913 (#8913) — deploying an entry of the agent registry as a team agent.
//
//   · nothing is deployable until HQ offers that exact version, and only a Super Admin can;
//   · an entry that is paused, has no recorded limits, no tokens, or nothing a team agent may hold cannot be offered;
//   · a deploy writes the agent, its grants and its budget together, tied to the manifest name and version;
//   · a capability, a PR count or a monthly cap beyond the manifest or the offer is refused, at deploy and afterwards;
//   · a copy is held to its grants while enforcement is off, on the run path too; an ordinary agent is not;
//   · the real manifests: which of them can be offered at all.
//
// Real SQLite over the migrated schema; synthetic people and companies only.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/registry_deploy_8913.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import internal, { mount as syncMount, versionOf } from '../src/routes/internal_agent_registry.ts';
import { mount as rosterMounts } from '../src/routes/admin_ai_agents_roster.ts';
import { mount as offersMount } from '../src/routes/admin_ai_agents_offers.ts';
import { mount as policyMount } from '../src/routes/admin_ai_agents_policy.ts';
import teamAgents from '../src/routes/team_agents.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { moduleCapability, requireCapability } from '../src/services/agentCapabilities.ts';
import { batchedGateReads } from '../src/services/agents/skillEligibilityBatch.ts';
import { agentQuote, agentRun, optionRowIn, textOption } from '../src/services/agents/agentRun.ts';
import { carriedCapabilities, deployPlan, deployStatements, manifestRunTokens } from '../src/services/agents/registryDeploy.ts';
import { roleOf } from '../src/services/agents/catalogue.ts';
// @ts-expect-error a plain .mjs script, no declarations
import { syncBody } from '../../scripts/deploy/sync-agent-registry.mjs';

const TOKEN = 'registry-deploy-test-token-0123456789abcdef';
const JWT_SECRET = 'synthetic-d8913-only-not-a-real-credential'.repeat(2);
const ORIGIN = 'https://axal.vc';
const COMMIT = 'c'.repeat(40);
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const SUPER = 1, PLAIN_ADMIN = 2, EDITOR = 3, STRANGER = 4;
const sha = (ch: string) => ch.repeat(64);
const V = versionOf(sha('1'));
const LIMITS = { runtime: null, tokens: null, parallel_tasks: 1, child_agents: 0, prs: 3 };
const builder = (over: Record<string, unknown> = {}) => ({
  name: 'builder', kind: 'platform', owner: 'S01', identity: 'session', runner_pool: 'none', status: 'live', manifest_sha: sha('1'),
  capabilities: ['code.read', 'code.pr', 'issue.write', 'code.enqueue'], models: [], limits: LIMITS, ...over,
});

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, is_active, founder_id, subscription_tier, subscription_status) VALUES (?, ?, ?, ?, ?, 1, ?, 'growth', 'active')");
  user.run(SUPER, 'u-super', 'super@example.invalid', 'Ada Super', 'admin', null);
  user.run(PLAIN_ADMIN, 'u-admin', 'admin@example.invalid', 'Pat Admin', 'admin', null);
  user.run(EDITOR, 'u-editor', 'editor@example.invalid', 'Eve Editor', 'founder', 100);
  user.run(STRANGER, 'u-stranger', 'stranger@example.invalid', 'Sam Stranger', 'founder', 101);
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  // HQ's writes need a session signed in with TOTP; the plain admin has one too, so its refusals are the role's.
  const session = db.prepare("INSERT INTO user_sessions (jti, user_id, factor) VALUES (?, ?, 'totp')");
  for (const id of [SUPER, PLAIN_ADMIN, EDITOR, STRANGER]) session.run(`jti-${id}`, id);
  db.exec("INSERT INTO company_profiles (id, uid, company_name) VALUES (10, 'co-10', '[Northwind Labs]')");
  db.prepare("INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES ('l1', ?, 10, 'Founder')").run(EDITOR);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', AGENT_REGISTRY_TOKEN: TOKEN, TEAM_AGENTS_ENABLED: 'true' };
  const app = new Hono<any>();
  app.route(syncMount.path, internal);
  for (const m of [...rosterMounts, offersMount, policyMount] as any[]) app.route(m.path, m.router);
  app.route('/api/teams', teamAgents);
  app.onError((err, c) => c.json({ error: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const call = async (who: number | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { Origin: ORIGIN, 'Content-Type': 'application/json' };
    if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, jti: `jti-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
    const res = await app.request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  const sync = async (...manifests: unknown[]) => {
    const res = await app.request(`${ORIGIN}/api/internal/agent-registry/sync`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ commit: COMMIT, manifests }) }, env);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json() as any;
  };
  const offer = (over: Record<string, unknown> = {}, who: number | null = SUPER, name = 'builder') =>
    call(who, 'PUT', `/api/admin/ai-agents/registry-offers/${name}`, { version: V, max_cap_microusd: 5_000_000, reason: 'Reviewed for teams', ...over });
  const deploy = (over: Record<string, unknown> = {}, who = EDITOR) => call(who, 'POST', '/api/teams/company/co-10/agents', {
    role_key: 'cto', model_id: MODEL, monthly_cap_microusd: 2_000_000, registry_name: 'builder', registry_version: V, ...over,
  });
  const n = (t: string, where = '1=1') => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${where}`).get() as any).n);
  const code = (r: { status: number; body: any }) => [r.status, r.body?.error];
  return { db, env, call, sync, offer, deploy, n, code };
}

test('8913: only a Super Admin offers an entry, with a reason, a cap and an audit row', async () => {
  const f = fixture(); await f.sync(builder());
  for (const who of [null, EDITOR, PLAIN_ADMIN]) {
    assert.ok([401, 403].includes((await f.offer({}, who)).status), String(who));
    assert.ok([401, 403].includes((await f.call(who, 'GET', '/api/admin/ai-agents/registry-offers')).status), String(who));
    assert.ok([401, 403].includes((await f.call(who, 'DELETE', '/api/admin/ai-agents/registry-offers/builder', { reason: 'x' })).status), String(who));
  }
  assert.deepEqual(f.code(await f.offer({ reason: ' ' })), [400, 'reason_required']);
  assert.deepEqual(f.code(await f.offer({ max_cap_microusd: 0 })), [400, 'invalid_cap']);
  assert.deepEqual(f.code(await f.offer({ version: 'f'.repeat(12) })), [404, 'registry_entry_not_found']);
  assert.equal(f.n('agent_registry_offers'), 0);
  const r = await f.offer();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.agents[0].capabilities, ['code.pr', 'code.read']);
  assert.deepEqual(r.body.agents[0].not_carried, ['code.enqueue', 'issue.write'], 'the repository’s own actions are named, never carried');
  assert.equal(r.body.agents[0].offer.max_cap_microusd, 5_000_000);
  assert.deepEqual({ ...(f.db.prepare('SELECT action, subject, reason FROM ai_admin_audit').get() as any) }, { action: 'policy.registry_offer', subject: 'registry:builder', reason: 'Reviewed for teams' });
});

test('8913: what cannot be offered, and why', async () => {
  const f = fixture();
  for (const [over, status, code] of [
    [{ status: 'paused' }, 409, 'manifest_not_live'], [{ status: 'retired' }, 409, 'manifest_not_live'],
    [{ limits: undefined }, 409, 'manifest_limits_unrecorded'],
    [{ limits: { ...LIMITS, tokens: 0 } }, 422, 'manifest_no_tokens'],
    [{ capabilities: ['issue.write', 'code.enqueue'] }, 422, 'manifest_nothing_to_grant'],
  ] as const) {
    f.db.exec('DELETE FROM agent_registry');
    await f.sync(builder(over));
    assert.deepEqual(f.code(await f.offer()), [status, code]);
    const listed = (await f.call(SUPER, 'GET', '/api/admin/ai-agents/registry-offers')).body.agents[0];
    assert.equal(listed.offerable, false); assert.equal(listed.refusal.code, code);
  }
  await f.sync(builder(), builder({ name: 'other' }));
  await f.sync(builder({ manifest_sha: sha('2') }));
  assert.deepEqual(f.code(await f.offer()), [409, 'manifest_superseded']);
  assert.equal(f.n('agent_registry_offers'), 0);
  // The same version synced again with its limits becomes offerable, and an older script's sync does not lose them.
  await f.sync(builder({ name: 'late', limits: undefined }));
  assert.deepEqual(f.code(await f.offer({}, SUPER, 'late')), [409, 'manifest_limits_unrecorded']);
  await f.sync(builder({ name: 'late' })); await f.sync(builder({ name: 'late', limits: undefined }));
  assert.equal((await f.offer({}, SUPER, 'late')).status, 200);
});

test('8913: nothing deploys until HQ offers it, and a withdrawn or changed version stops', async () => {
  const f = fixture(); await f.sync(builder());
  assert.deepEqual(f.code(await f.deploy()), [404, 'registry_not_offered']);
  await f.offer();
  assert.deepEqual(f.code(await f.deploy({ registry_version: 'f'.repeat(12) })), [409, 'registry_version_changed']);
  assert.deepEqual(f.code(await f.deploy({ registry_version: undefined })), [400, 'invalid_registry_entry']);
  await f.sync(builder({ manifest_sha: sha('2') }));
  assert.deepEqual(f.code(await f.deploy()), [409, 'manifest_superseded'], 'a new manifest must be offered again');
  assert.deepEqual((await f.call(EDITOR, 'GET', '/api/teams/company/co-10/registry-agents')).body.agents, []);
  await f.sync(builder());
  assert.equal((await f.call(SUPER, 'DELETE', '/api/admin/ai-agents/registry-offers/builder', { reason: 'Not ready' })).status, 200);
  assert.deepEqual(f.code(await f.call(SUPER, 'DELETE', '/api/admin/ai-agents/registry-offers/builder', { reason: 'Again' })), [404, 'not_offered']);
  assert.deepEqual(f.code(await f.deploy()), [404, 'registry_not_offered']);
  assert.equal(f.n('team_agents'), 0); assert.equal(f.n('agent_capabilities'), 0);
});

test('8913: a deploy ties the agent, its grants and its budget to the manifest version', async () => {
  const f = fixture(); await f.sync(builder()); await f.offer();
  const open = (await f.call(EDITOR, 'GET', '/api/teams/company/co-10/registry-agents')).body.agents;
  assert.deepEqual(open, [{ name: 'builder', version: V, kind: 'platform', capabilities: ['code.pr', 'code.read'], limits: LIMITS, max_cap_microusd: 5_000_000 }]);
  assert.deepEqual(f.code(await f.call(STRANGER, 'GET', '/api/teams/company/co-10/registry-agents')), [403, 'not_manager']);
  assert.deepEqual(f.code(await f.deploy({}, STRANGER)), [403, 'not_manager']);
  const r = await f.deploy();
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.agent.registry, { name: 'builder', version: V });
  assert.equal(r.body.agent.sponsor.uid, 'u-editor', 'the person who deploys it is its sponsor');
  const a = f.db.prepare('SELECT * FROM team_agents').get() as any;
  assert.deepEqual([a.registry_name, a.registry_version, a.sponsor_user_id, a.created_by, a.tool_grants_json, a.monthly_cap_microusd], ['builder', V, EDITOR, EDITOR, '[]', 2_000_000]);
  assert.deepEqual(f.db.prepare('SELECT capability, granted_by FROM agent_capabilities WHERE agent_id = ? ORDER BY capability').all(a.id).map((x: any) => ({ ...x })),
    [{ capability: 'code.pr', granted_by: SUPER }, { capability: 'code.read', granted_by: SUPER }]);
  assert.deepEqual({ ...(f.db.prepare('SELECT prs_per_day_cap, set_by FROM agent_budgets WHERE agent_id = ?').get(a.id) as any) }, { prs_per_day_cap: 3, set_by: SUPER });
  const event = JSON.parse((f.db.prepare("SELECT detail_json FROM team_agent_events WHERE kind = 'added'").get() as any).detail_json);
  assert.deepEqual([event.registry_name, event.registry_version, event.capabilities, event.prs_per_day_cap], ['builder', V, ['code.pr', 'code.read'], 3]);
});

test('8913: narrower is allowed; anything beyond the manifest or the offer is refused and writes nothing', async () => {
  const f = fixture(); await f.sync(builder()); await f.offer();
  for (const [over, status, code] of [
    [{ capabilities: ['code.read', 'code.commit'] }, 422, 'beyond_manifest'], [{ capabilities: ['issue.write'] }, 422, 'beyond_manifest'],
    [{ capabilities: ['code.*'] }, 422, 'beyond_manifest'], [{ capabilities: [] }, 400, 'invalid_capabilities'],
    [{ prs_per_day_cap: 4 }, 422, 'beyond_manifest'], [{ prs_per_day_cap: -1 }, 400, 'invalid_budget'],
    [{ monthly_cap_microusd: 5_000_001 }, 422, 'cap_above_offer'],
    [{ skills: ['a'.repeat(32)] }, 422, 'add_after_deploy'], [{ tool_grants: [{ integration_uid: 'x', tool: 'y' }] }, 422, 'add_after_deploy'],
  ] as const) assert.deepEqual(f.code(await f.deploy(over)), [status, code], JSON.stringify(over));
  f.db.exec("INSERT INTO ai_agent_policy (id, capability_ceiling_json) VALUES (1, '[\"code.read\"]') ON CONFLICT(id) DO UPDATE SET capability_ceiling_json = excluded.capability_ceiling_json");
  assert.deepEqual(f.code(await f.deploy()), [403, 'capability_not_offered']);
  assert.deepEqual([f.n('team_agents'), f.n('agent_capabilities'), f.n('agent_budgets')], [0, 0, 0]);
  assert.equal((await f.deploy({ capabilities: ['code.read'], prs_per_day_cap: 1, monthly_cap_microusd: 5_000_000 })).status, 201);
  assert.deepEqual([f.n('agent_capabilities'), f.n('agent_budgets', 'prs_per_day_cap = 1')], [1, 1]);
});

test('8913: an offer withdrawn while the team is deploying leaves nothing behind', async () => {
  const f = fixture(); await f.sync(builder()); await f.offer();
  const plan: any = await deployPlan(f.env, { registry_name: 'builder', registry_version: V });
  assert.equal(plan.ok, true);
  await f.call(SUPER, 'DELETE', '/api/admin/ai-agents/registry-offers/builder', { reason: 'Stop' });
  await f.env.DB.batch(deployStatements(f.env, plan, { uid: 'b'.repeat(32), scope_kind: 'company', company_id: 10, project_id: null, role_key: 'cto', persona_key: 'x',
    first_name: null, last_name: null, model_id: MODEL, sponsor_id: EDITOR, monthly_cap_microusd: 1 }));
  assert.deepEqual([f.n('team_agents'), f.n('agent_capabilities'), f.n('agent_budgets')], [0, 0, 0]);
});

test('8913: afterwards neither HQ nor the team can take a copy past its manifest or its offer', async () => {
  const f = fixture(); await f.sync(builder()); await f.offer();
  const uid = (await f.deploy({ capabilities: ['code.read'] })).body.agent.uid;
  const grant = (capabilities: string[]) => f.call(SUPER, 'POST', '/api/admin/ai-agents/policy/capabilities/grant', { agent_uid: uid, capabilities, reason: 'More' });
  assert.deepEqual(f.code(await grant(['research.read'])), [409, 'beyond_manifest']);
  assert.equal((await grant(['code.pr'])).status, 201, 'the manifest names it');
  const budget = (prs: number | null) => f.call(SUPER, 'PUT', `/api/admin/ai-agents/policy/budgets/agents/${uid}`, { prs_per_day_cap: prs, reason: 'Change the cap' });
  assert.deepEqual(f.code(await budget(4)), [409, 'beyond_manifest']);
  assert.deepEqual(f.code(await budget(null)), [409, 'beyond_manifest'], 'no cap is more than three');
  assert.equal((await budget(2)).status, 200);
  const cap = (v: number) => f.call(EDITOR, 'PATCH', `/api/teams/agents/${uid}`, { monthly_cap_microusd: v });
  assert.deepEqual(f.code(await cap(5_000_001)), [422, 'cap_above_offer']);
  assert.equal((await cap(4_000_000)).status, 200);
});

test('8913: a copy is held to its grants while enforcement is off; an ordinary agent is not', async () => {
  const f = fixture(); await f.sync(builder()); await f.offer();
  const works = roleOf('cto')!.default_rules.works_in[0];
  const uid = (await f.deploy()).body.agent.uid;
  const row = (u: string) => ({ ...(f.db.prepare('SELECT * FROM team_agents WHERE uid = ?').get(u) as any) });
  const copy = row(uid);
  assert.equal((await requireCapability(f.env, copy, 'code.read')).ok, true);
  assert.equal(((await requireCapability(f.env, copy, 'company.write')) as any).code, 'capability_missing');
  assert.equal(((await requireCapability(f.env, copy, null)) as any).code, 'capability_unknown');
  const q: any = await agentQuote(f.env, { agent: copy, module: works, option: 'nothing' });
  assert.equal(q.code, 'capability_missing', 'the run path asks too');
  const plain = (await f.call(EDITOR, 'POST', '/api/teams/company/co-10/agents', { role_key: 'cfo', model_id: MODEL, monthly_cap_microusd: 1_000_000 }));
  assert.equal(plain.status, 201, JSON.stringify(plain.body)); assert.equal(plain.body.agent.registry, null);
  const other = row(plain.body.agent.uid);
  assert.equal((await requireCapability(f.env, other, 'company.write')).ok, true);
  const p: any = await agentQuote(f.env, { agent: other, module: roleOf('cfo')!.default_rules.works_in[0], option: 'nothing' });
  assert.equal(p.code, 'option_not_allowed', 'past the capability check');
  const { reads } = await batchedGateReads(f.env, [copy, other], []);
  assert.deepEqual([(await reads.capability(copy, 'code.read')).ok, (await reads.capability(copy, 'research.read')).ok, (await reads.capability(other, 'research.read')).ok], [true, false, true]);
  const broken = { DB: { prepare: (sql: string) => { if (/registry_name/.test(sql)) throw new Error('D1 down'); return f.env.DB.prepare(sql); } } } as any;
  assert.equal(((await requireCapability(broken, copy, 'code.read')) as any).code, 'capability_unreadable', 'an unread binding is never read as ordinary');
});

test('8913: a manifest’s tokens per run hold a copy; one that is gone is never treated as unlimited', async () => {
  const f = fixture(); await f.sync(builder({ limits: { ...LIMITS, tokens: 3000 } }));
  const a = { registry_name: 'builder', registry_version: V };
  assert.equal(await manifestRunTokens(f.env, a, 3808, 2048), null, '952 + 2048 = 3000');
  assert.equal((await manifestRunTokens(f.env, a, 3809, 2048))!.code, 'manifest_run_limit');
  assert.equal(await manifestRunTokens(f.env, {}, 1e9, 2048), null);
  await assert.rejects(manifestRunTokens(f.env, { ...a, registry_version: '0'.repeat(12) }, 1, 1), /registry_version_missing/);
});

test('8913: a run past the manifest’s tokens is refused before any model is called', async () => {
  const f = fixture();
  const cto = roleOf('cto')!.default_rules;
  const [module, option] = cto.works_in.filter((m) => moduleCapability(m) === 'company.write')
    .flatMap((m) => cto.may_propose.map((o) => [m, o] as const)).find(([m, o]) => { const row = optionRowIn(m, o); return row && textOption(row); })!;
  const run = async (tokens: number | null, prompt: string) => {
    const name = `run-${tokens ?? 'any'}`;
    await f.sync(builder({ name, capabilities: ['company.write'], limits: { ...LIMITS, tokens } })); await f.offer({}, SUPER, name);
    f.db.exec("UPDATE team_agents SET status = 'removed'");
    const uid = (await f.deploy({ registry_name: name })).body.agent.uid;
    return agentRun(f.env, { agent: f.db.prepare('SELECT * FROM team_agents WHERE uid = ?').get(uid) as any, module, option, prompt }) as any;
  };
  const r = await run(2100, 'Draft it.');
  assert.deepEqual([r.ok, r.status, r.code], [false, 402, 'manifest_run_limit']);
  assert.equal(f.n('ai_usage_logs'), 0);
  assert.notEqual((await run(null, 'Draft it.')).code, 'manifest_run_limit', 'no limit in the manifest, none here');
});

test('8913: the registry counts and compares the copies teams deployed', async () => {
  const f = fixture(); await f.sync(builder()); await f.offer();
  const read = async () => (await f.call(SUPER, 'GET', '/api/admin/ai-agents/registry')).body.agents[0];
  assert.deepEqual([(await read()).live_copies, (await read()).drift], [null, null], 'nobody deployed it: not recorded');
  await f.deploy();
  assert.equal((await read()).live_copies, 1);
  assert.equal((await f.sync(builder())).drift, 0);
  assert.equal((await f.sync(builder({ status: 'paused' }))).drift, 1);
  assert.equal((await read()).drift_count, 1);
});

test('8913: of the real manifests, a team could be offered only the coordinator and the sessions', async () => {
  const f = fixture();
  const { body } = syncBody(new URL('../../agents', import.meta.url).pathname, COMMIT);
  await f.sync(...body.manifests);
  const { agents } = (await f.call(SUPER, 'GET', '/api/admin/ai-agents/registry-offers')).body;
  assert.deepEqual(agents.filter((a: any) => a.kind === 'platform' && a.offerable).map((a: any) => [a.name, a.capabilities]),
    [['coordinator', ['code.read']], ['sessions', ['code.branch', 'code.commit', 'code.pr', 'code.read']]]);
  assert.ok(agents.every((a: any) => a.offer === null), 'none is offered');
  assert.deepEqual(carriedCapabilities(['research.*', 'code.merge', 'ci.read']), { carried: ['research.read', 'research.write'], not_carried: ['ci.read', 'code.merge'] });
});
