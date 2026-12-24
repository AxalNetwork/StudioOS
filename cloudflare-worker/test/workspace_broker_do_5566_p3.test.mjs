/**
 * D5566 part 3 (#5566): the real `WorkspaceBrokerState` class and the real private RPC entrypoint in workerd (Miniflare),
 * so Ed25519, Durable Object storage, transactions and the RPC surface are the runtime's own. D1, R2 and the lease
 * coordinator are stand-ins inside the fixture Worker; `workspace_broker_5566_p3.test.ts` covers the decisions.
 *
 *   node --test cloudflare-worker/test/workspace_broker_do_5566_p3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const RUN = 'c'.repeat(32), DIGEST = 'sha256:' + 'a'.repeat(64), DO_LABEL = 'workspace-broker-5566-p3';
const sha = data => createHash('sha256').update(data).digest('hex');
const policy = { image: { digest: DIGEST, signature_verified: true, provenance_verified: true, sbom_verified: true, scan_passed: true, revoked: false },
  image_ref: 'registry.cloudflare.com/synthetic/coding@' + DIGEST, max_cost_microusd: 100000, commands: [['node', '--test']],
  provider: { capabilities: { provider: 'cloudflare', revision: 'synthetic-1', workload_classes: ['coding_trusted'], digest_pulls: true, shell: true, untrusted_code: true, cpu_max: 2,
    memory_mb_max: 2048, disk_mb_max: 4096, duration_s_max: 600, enforced_network_modes: ['deny'], enforced_regions: ['weur'], gpu: false, interrupt: true, checkpoint_restore: true, concurrency_max: 2 },
  non_root: true, no_new_privileges: true, immutable_image: true, ephemeral_scratch: true, resource_limits: true, host_socket: false, privileged: false, isolation: 'microvm', network_connect_fence: true,
  metadata_denied: true, containment: { provider: 'cloudflare', revision: 'synthetic-owner-registry', source: 'owner_registry', verified_at: 1, // The fixture Worker sets it: workerd keeps its own clock.
   
    egress: { deny_all: true, connect_time_allowlist: true, blocks_private_ranges: true, blocks_dns_rebinding: true, blocks_redirect_escape: true, covers_raw_sockets: true }, metadata_blocked: true, localhost_blocked: true,
    guest: { d1_binding: false, durable_object_binding: false, secret_bindings: false, control_plane_credentials: false, other_tenant_mounts: false }, privileged: false, host_socket: false, runs_as_root: false,
    no_new_privileges: true, immutable_image: true, sandbox: 'microvm' } } };
const spec = { version: 1, tenant_id: 1, company_id: 1, project_id: null, agent_id: 50, task_id: 201, run_id: RUN, attempt: 1, execution_generation: 1, idempotency_key: 'synthetic:1', image_digest: DIGEST,
  repo_id: 61, base_sha: 'b'.repeat(40), scope_paths: ['src'], cpu: 0.5, memory_mb: 512, disk_mb: 512, max_duration_s: 60, network_policy: { mode: 'deny' }, allowed_regions: ['weur'], allowed_providers: ['cloudflare'],
  workload_class: 'coding_trusted', checkpoint_manifest_ref: null, artifact_sink_ref: 'sink-synthetic', max_cost_microusd: 1000 };
const sponsor = { member_id: 10, tenant_id: 1, company_id: 1, project_id: null };

async function runtime(persist, mode = 'preview') {
  const bundled = await build({ stdin: { contents: `
import { WorkerEntrypoint } from 'cloudflare:workers';
import { WorkspaceBrokerState as Real } from './cloudflare-worker/src/durable-objects/workspace-broker.ts';
import { workspaceBrokerControl } from './cloudflare-worker/src/services/agents/workspaceBrokerEnv.ts';
import { WorkspaceBrokerEntrypoint as RealEntrypoint } from './cloudflare-worker/src/rpc/workspaceBroker.ts';
const rows = [[/FROM agent_task_runs/, { uid: '${RUN}', agent_id: 50, task_id: 201, attempt: 1, status: 'running', admitted_company_id: 1 }],
  [/FROM scope_tasks/, { id: 201, scope_kind: 'company', company_id: 1, project_id: null, assignee_kind: 'agent', assignee_agent_id: 50, status: 'in_progress' }],
  [/FROM team_agents/, { id: 50, scope_kind: 'company', company_id: 1, project_id: null, sponsor_user_id: 10, status: 'active' }],
  [/FROM company_profiles/, { id: 1, uid: 'co-1', company_name: 'Synthetic' }], [/FROM users/, { id: 10, role: 'admin', is_active: 1 }]];
const statement = sql => ({ bind() { return this; }, async first() { return rows.find(([re]) => re.test(sql))?.[1] ?? null; }, async all() { return { results: [] }; }, async run() { return { meta: { changes: 1 } }; } });
const policyNow = json => { const policy = JSON.parse(json); policy.provider.containment.verified_at = Date.now() - 1000; return JSON.stringify(policy); };
const stand = env => ({ ...env, WORKSPACE_BROKER_POLICY_JSON: policyNow(env.WORKSPACE_BROKER_POLICY_JSON), DB: { prepare: statement, batch: async all => all.map(() => ({ results: [] })) }, RATE_LIMITS: { get: async () => null, put: async () => {} },
  WORKSPACE_ADMISSION: { idFromName: n => n, get: () => ({ fetch: async () => Response.json({ ok: true, value: { state: 'admitted', lease_expires_at: Date.now() + 60000, generation: 1 } }) }) } });
export class WorkspaceBrokerState extends Real { constructor(state, env) { super(state, stand(env)); } async materialize() { return { bundle_b64: 'synthetic', commands: [['node', '--test']] }; } }
export class WorkspaceBrokerEntrypoint extends RealEntrypoint {}
export default { async fetch(req, env) { const { on, fn, args } = await req.json();
  if (on === 'host') { try { return Response.json({ value: await env.HOST[fn](...args) }); } catch (e) { return Response.json({ threw: true }); } }
  if (on === 'objects') return Response.json({ value: await Promise.all((await env.FILES.list()).objects.map(async o => [o.key, await (await env.FILES.get(o.key)).text()])) });
  return Response.json({ value: await workspaceBrokerControl(env, 1)[fn](...args) }); } };`,
  resolveDir: process.cwd(), sourcefile: 'workspace-broker-fixture.ts', loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', external: ['cloudflare:*', 'node:*'], alias: { path: 'node:path' }, loader: { '.md': 'text', '.png': 'binary', '.woff2': 'binary' }, logLevel: 'error' });
  const mf = new Miniflare({ ...convertV4MiniflareOptions({ name: 'workspace-broker-fixture', modules: true, script: bundled.outputFiles[0].text, compatibilityDate: '2026-11-08', compatibilityFlags: ['nodejs_compat'],
    bindings: { ENVIRONMENT: 'preview', WORKSPACE_BROKER_MODE: mode, WORKSPACE_BROKER_POLICY_JSON: JSON.stringify(policy), AGENT_ENGINE: 'on', TEAM_AGENTS_ENABLED: 'true' },
    durableObjects: { WORKSPACE_BROKER_STATE: { className: 'WorkspaceBrokerState', useSQLite: true, unsafeUniqueKey: DO_LABEL } }, r2Buckets: { FILES: 'workspace-broker-files' },
    serviceBindings: { HOST: { name: 'workspace-broker-fixture', entrypoint: 'WorkspaceBrokerEntrypoint' } } }), resourcePersistencePath: persist });
  return { close: () => mf.dispose(), call: async (on, fn, ...args) => { const r = await mf.dispatchFetch('https://test', { method: 'POST', body: JSON.stringify({ on, fn, args }) }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); } };
}
const ok = r => { assert.equal(r.value?.ok, true, JSON.stringify(r)); return r.value.value; };

test('in workerd: one job from ticket to signed manifest, two callbacks at once, and the same keys and ledger after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-broker-5566-')); let r;
  try {
    r = await runtime(dir);
    const { ref } = ok(await r.call('control', 'register', spec, sponsor)), token = ok(await r.call('control', 'ticket', 'executor.bootstrap', spec));
    const spent = await Promise.all([1, 2].map(() => r.call('host', 'admit', token, 'executor.bootstrap', spec)));
    assert.deepEqual(spent.map(x => x.value.ok ? 'ok' : x.value.code).sort(), ['grant_replay', 'ok']);
    const bytes = Buffer.from('synthetic\n'), output = { version: 1, run_id: RUN, execution_generation: 1, base_sha: spec.base_sha, changed: [{ path: 'src/a.ts', sha256: sha(bytes), bytes: bytes.toString('base64') }] };
    const [one, two] = (await Promise.all([r.call('host', 'accept', spec, output), r.call('host', 'accept', spec, output)])).map(ok); assert.deepEqual(one, two);
    const key = ok(await r.call('control', 'publicKey')), objects = new Map((await r.call('objects')).value), envelope = JSON.parse(objects.get(`workspace-artifacts/1/${ref.execution_id}/sha256/${one.manifest_ref.slice(3)}`));
    assert.equal(objects.size, 2); assert.equal(sha(envelope.manifest), one.manifest_sha256);
    const pub = await webcrypto.subtle.importKey('raw', Buffer.from(key.public_key, 'base64'), 'Ed25519', false, ['verify']);
    assert.equal(await webcrypto.subtle.verify('Ed25519', pub, Buffer.from(envelope.signature, 'base64'), Buffer.from(envelope.manifest)), true);
    for (const hidden of ['register', 'ticket', 'cancel', 'revoke', 'publicKey']) assert.deepEqual(await r.call('host', hidden, spec, sponsor), { threw: true }, hidden);
    await r.close(); r = await runtime(dir, 'off');
    assert.deepEqual(ok(await r.call('control', 'publicKey')), key); assert.deepEqual(ok(await r.call('control', 'status', RUN)).artifacts, one);
    assert.equal((await r.call('host', 'accept', spec, output)).value.code, 'workspace_broker_unavailable');
  } finally { await r?.close(); rmSync(dir, { recursive: true, force: true }); }
});
