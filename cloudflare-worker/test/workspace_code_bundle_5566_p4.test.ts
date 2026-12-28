/**
 * D5566 part 4 (#5566): the code a coding job starts from. GitHub is a fake `fetch` whose Git endpoint is the real
 * `git upload-pack` over a synthetic repository, and the bundle is opened by the real container script (`run-job.mjs`,
 * with its fixed folder moved to a temporary one). No network, no credential, no container.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/workspace_code_bundle_5566_p4.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COMPANY, PROJECT, SPONSOR, world } from './_agent_engine_fixture.ts';
import { fakeCapabilities, specFixture } from './_workspace_fake_5565.ts';
import { containmentFixture } from './_containment_fixture_5567.ts';
import { bundleOf, fetchRequest, jobCommands, MAX_PACK_BYTES, packOf, workspaceCodeBundle } from '../src/services/agents/workspaceCodeBundle.ts';
import { workspaceBrokerPolicy } from '../src/services/agents/workspaceBrokerEnv.ts';
import { WorkspaceBrokerState } from '../src/durable-objects/workspace-broker.ts';
import type { WorkspaceSpec } from '../src/services/agents/workspaceSpec.ts';

const dir = mkdtempSync(join(tmpdir(), 'workspace-5566-p4-')); after(() => rmSync(dir, { recursive: true, force: true }));
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function repository(name: string) {
  const path = join(dir, name); mkdirSync(join(path, 'src'), { recursive: true }); git(path, 'init', '-q', '-b', 'main');
  const commit = (files: Record<string, string | Buffer>) => { for (const [f, data] of Object.entries(files)) writeFileSync(join(path, f), data); git(path, 'add', '.'); git(path, 'commit', '-qm', 'Synthetic'); return git(path, 'rev-parse', 'HEAD'); };
  return { path, commit };
}
const repo = repository('venture'), first = repo.commit({ 'src/a.cjs': 'module.exports = 1;\n', 'removed-secret.txt': 'old\n' });
rmSync(join(repo.path, 'removed-secret.txt')); const base = repo.commit({ 'src/a.cjs': 'module.exports = 2;\n' }); repo.commit({ 'src/a.cjs': 'module.exports = 3;\n' });
const upload = (path: string, body: string) => new Uint8Array(spawnSync('git', ['upload-pack', '--stateless-rpc', path], { input: body, env: { ...gitEnv, GIT_PROTOCOL: 'version=2' }, maxBuffer: 64 << 20 }).stdout);

/** The container's own script with `/workspace` moved, so the real validation, fetch and checkout run. */
function guest(sha: string, bundle_b64: string, commands: string[][]) {
  const at = mkdtempSync(join(dir, 'guest-')), script = join(at, 'run-job.mjs');
  writeFileSync(script, readFileSync(new URL('../../workspace-engine/container/run-job.mjs', import.meta.url), 'utf8').replaceAll("'/workspace", `'${at}/w`).replace("PATH: '", `PATH: '${dirname(process.execPath)}:`));
  mkdirSync(join(at, 'w'));
  const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ version: 1, run_id: 'run-synthetic', execution_generation: 1, base_sha: sha, scope_paths: ['src'], max_duration_s: 30, bundle_b64, commands }), encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

function fixture() {
  const w = world(), REPO = 61;
  w.db.prepare(`INSERT INTO venture_git_installations (tenant_id, company_id, project_id, app_id, installation_id, repository_id, repository_full_name, base_ref, approved_at, approved_by_user_id)
    VALUES (?, ?, ?, 7, 8, ?, 'Synthetic-Org/venture', 'refs/heads/main', '2026-12-01', ?)`).run(COMPANY, COMPANY, PROJECT, REPO, SPONSOR);
  const calls: { url: string; init: any }[] = [], T0 = Date.UTC(2026, 11, 23), secret = 'ghs_synthetic';
  const f = { calls, path: repo.path, minted: { token: secret, expires_at: new Date(T0 + 3_600_000).toISOString(), permissions: { contents: 'read', metadata: 'read' }, repositories: [{ id: REPO, full_name: 'synthetic-org/Venture' }] } as any,
    git: null as null | (() => Response | Promise<Response>), mintStatus: 201, onGit: () => {}, signed: [] as number[] };
  const fetcher = (async (url: string, init: any) => { calls.push({ url, init });
    if (url.endsWith('/access_tokens')) return Response.json(f.minted, { status: f.mintStatus });
    if (url.endsWith('/installation/token')) return new Response(null, { status: 204 });
    if (url.endsWith('/git-upload-pack')) { f.onGit(); return f.git ? f.git() : new Response(upload(f.path, init.body) as BodyInit); }
    throw Error('unexpected call'); }) as unknown as typeof fetch;
  const spec = specFixture({ tenant_id: COMPANY, company_id: COMPANY, project_id: PROJECT, run_id: 'run-synthetic', repo_id: REPO, base_sha: base, workload_class: 'coding_trusted' });
  const deps = { db: w.env.DB, signer: { appJwt: async (id: number) => { f.signed.push(id); return 'jwt-synthetic'; } }, commands: [['node', '-e', '0']], fetch: fetcher, now: () => T0 };
  return { w, f, deps, spec, secret, run: (changes: Partial<WorkspaceSpec> = {}, d = deps) => workspaceCodeBundle(d, { ...spec, ...changes } as WorkspaceSpec) };
}
async function each(run: (x: ReturnType<typeof fixture>) => Promise<void>) { const x = fixture(); try { await run(x); } finally { x.w.close(); } }

test('the real container script opens the bundle at the exact commit, without its history, and returns the change', () => each(async x => {
  const m = await x.run(); assert.ok(m);
  const edit = "const f=require('node:fs');if(require('./src/a.cjs')!==2)process.exit(1);f.writeFileSync('src/a.cjs','module.exports = 4;\\n')";
  const out = guest(base, m.bundle_b64, [['node', '-e', edit], ['git', 'cat-file', '-e', base]]);
  assert.equal(out.base_sha, base, JSON.stringify(out)); assert.deepEqual(out.changed.map((c: any) => [c.path, Buffer.from(c.bytes, 'base64').toString()]), [['src/a.cjs', 'module.exports = 4;\n']]);
  // The history, and a file an earlier commit removed, are not in the job.
  assert.equal(guest(base, m.bundle_b64, [['git', 'cat-file', '-e', first]]).code, 'command_failed');
  assert.equal(Buffer.from(m.bundle_b64, 'base64').includes('removed-secret'), false);
  // A repository's first commit has no history to cut.
  const root = await x.run({ base_sha: first }); assert.equal(guest(first, root!.bundle_b64, [['node', '-e', '0']]).base_sha, first);
}));

test('the container refuses content that is not the base commit, and still opens a bundle with full history', async () => {
  const pack = await packOf(upload(repo.path, fetchRequest(first)), first), lie = Buffer.from(bundleOf(base, pack)).toString('base64');
  assert.equal(guest(base, lie, [['node', '-e', '0']]).ok, false);
  const file = join(dir, 'full.bundle'); git(repo.path, 'checkout', '-q', '--detach', base); git(repo.path, 'bundle', 'create', '-q', file, 'HEAD'); git(repo.path, 'checkout', '-q', 'main');
  assert.equal(guest(base, readFileSync(file).toString('base64'), [['node', '-e', '0']]).base_sha, base);
});

test('the credential is one repository, read only, revoked after use, and in no answer', () => each(async x => {
  const m = await x.run(), [mint, read, revoke] = x.f.calls; assert.equal(x.f.calls.length, 3); assert.deepEqual(x.f.signed, [7]);
  assert.equal(mint.url, 'https://api.github.com/app/installations/8/access_tokens'); assert.deepEqual(JSON.parse(mint.init.body), { repository_ids: [61], permissions: { contents: 'read' } });
  assert.equal(read.url, 'https://github.com/Synthetic-Org/venture.git/git-upload-pack'); assert.equal(read.init.headers['Git-Protocol'], 'version=2');
  assert.deepEqual([revoke.init.method, revoke.url, revoke.init.headers.Authorization], ['DELETE', 'https://api.github.com/installation/token', `Bearer ${x.secret}`]);
  assert.ok(x.f.calls.every(c => c.init.redirect === 'manual' && c.init.signal)); assert.equal(JSON.stringify(m).includes(x.secret) || Buffer.from(m!.bundle_b64, 'base64').includes(x.secret), false);
  assert.deepEqual(m!.commands, [['node', '-e', '0']]);
}));

test('no approved, current installation for this exact scope and repository: no key is used and no call is made', async () => {
  for (const change of [{ repo_id: 62 }, { tenant_id: 2 }, { company_id: 2 }, { project_id: 8 }, { project_id: null }, { base_sha: 'main' }] as any[]) await each(async x => { assert.equal(await x.run(change), null, JSON.stringify(change)); assert.equal(x.f.calls.length + x.f.signed.length, 0); });
  for (const sql of ["UPDATE venture_git_installations SET revoked_at = '2026-12-02'", 'UPDATE venture_git_installations SET approved_by_user_id = NULL', "UPDATE projects SET deleted_at = '2026-12-02'", "UPDATE company_profiles SET archived_at = '2026-12-02'",
    "UPDATE venture_git_installations SET repository_full_name = 'a/../b'", "UPDATE venture_git_installations SET repository_full_name = 'evil.test/x'", "UPDATE venture_git_installations SET repository_full_name = 'org/..'", "UPDATE venture_git_installations SET repository_full_name = 'org/x?y'"])
    await each(async x => { x.w.db.exec(sql); assert.equal(await x.run(), null, sql); assert.equal(x.f.calls.length + x.f.signed.length, 0, sql); });
  await each(async x => { x.f.onGit = () => x.w.db.exec("UPDATE venture_git_installations SET revoked_at = '2026-12-02'"); assert.equal(await x.run(), null, 'revoked during the download'); assert.equal(x.f.calls.at(-1)!.init.method, 'DELETE'); });
});

test('a token wider, longer gone or for another repository is not used to read', async () => {
  const bad: any[] = [{ permissions: { contents: 'write' } }, { permissions: { contents: 'read', pull_requests: 'read' } }, { permissions: { metadata: 'read' } }, { permissions: undefined }, { expires_at: new Date(Date.UTC(2026, 11, 23) + 30_000).toISOString() }, { expires_at: 'x' },
    { repositories: [] }, { repositories: undefined }, { repositories: [{ id: 62, full_name: 'synthetic-org/venture' }] }, { repositories: [{ id: 61, full_name: 'other/venture' }] }, { repositories: [{ id: 61, full_name: 'synthetic-org/venture' }, { id: 62, full_name: 'x/y' }] }];
  for (const change of bad) await each(async x => { Object.assign(x.f.minted, change); assert.equal(await x.run(), null, JSON.stringify(change)); assert.deepEqual(x.f.calls.map(c => c.init.method), ['POST', 'DELETE'], 'revoked, never used'); });
  await each(async x => { x.f.minted.token = 'a\r\nb'; assert.equal(await x.run(), null); assert.equal(x.f.calls.length, 1); });
  await each(async x => { x.f.mintStatus = 403; assert.equal(await x.run(), null); assert.equal(x.f.calls.length, 1); });
});

test('a redirect, a refusal, a damaged or cut answer and an oversized repository give nothing', async () => {
  const real = upload(repo.path, fetchRequest(base)), flipped = real.slice(); flipped[real.length - 40] ^= 1;
  const answers: [string, () => Response][] = [['redirect', () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } })], ['refused', () => new Response('no', { status: 401 })], ['empty', () => new Response('')], ['html', () => new Response('<html>')],
    ['cut', () => new Response(real.slice(0, -4))], ['cut inside', () => new Response(real.slice(0, -30))], ['flipped', () => new Response(flipped)], ['trailing', () => new Response(Buffer.concat([real, Buffer.from('0000')]))],
    ['another boundary', () => new Response(Buffer.from(Buffer.from(real).toString('latin1').replace(`shallow ${base}`, `shallow ${first}`), 'latin1'))], ['error line', () => new Response('0011ERR refused\n0000')], ['throws', () => { throw Error('synthetic'); }]];
  for (const [label, answer] of answers) await each(async x => { x.f.git = answer as any; assert.equal(await x.run(), null, label); assert.equal(x.f.calls.length, 3, `${label}: still revoked`); });
  await each(async x => { assert.equal(await x.run({ base_sha: 'f'.repeat(40) }), null, 'unknown commit'); });
  const big = repository('big'), sha = big.commit({ 'src/big.bin': randomBytes(MAX_PACK_BYTES + 1000) }); await each(async x => { x.f.path = big.path; assert.equal(await x.run({ base_sha: sha }), null, 'just over the cap'); });
  await each(async x => { let sent = 0, cancelled = false; x.f.git = () => new Response(new ReadableStream({ pull(c) { if (++sent > 20) return c.close(); c.enqueue(new Uint8Array(1 << 20)); }, cancel() { cancelled = true; } })); assert.equal(await x.run(), null); assert.ok(cancelled && sent < 10, 'a long answer is cut off'); });
});

test('only commands the container accepts pass', () => each(async x => {
  assert.deepEqual(jobCommands([['npm', 'test']]), [['npm', 'test']]);
  for (const bad of [undefined, [], [[]], [['sh', '-c', 'x']], [['node', 1]], [['node', 'a\0']], ['node'], [['node', 'x'.repeat(2001)]], [Array(33).fill('node')], Array(11).fill(['node'])]) { assert.equal(jobCommands(bad), null, JSON.stringify(bad)?.slice(0, 40)); assert.equal(await x.run({}, { ...x.deps, commands: bad as any }), null); }
  assert.equal(x.f.calls.length, 0);
}));

test("the broker's object gets the code only with the gate open, the owner's commands and a signer bound; none of it is bound", t => each(async x => {
  const digest = 'sha256:' + 'a'.repeat(64), policy = { image: { digest, signature_verified: true, provenance_verified: true, sbom_verified: true, scan_passed: true, revoked: false },
    image_ref: 'registry.cloudflare.com/synthetic/workspace@' + digest, max_cost_microusd: 100000, commands: [['npm', 'test']], provider: { capabilities: fakeCapabilities(), containment: containmentFixture(Date.UTC(2026, 11, 22)) } };
  const open = { ...x.w.env, ENVIRONMENT: 'preview', WORKSPACE_BROKER_MODE: 'preview', WORKSPACE_BROKER_STATE: {}, WORKSPACE_BROKER_POLICY_JSON: JSON.stringify(policy), WORKSPACE_GIT_SIGNER: x.deps.signer };
  class At extends WorkspaceBrokerState { protected clock() { return x.deps.now(); } supply() { return this.materialize(x.spec); } }
  const supply = (env: any) => new At({ id: { name: 'synthetic' }, storage: {} } as any, env).supply();
  t.mock.method(globalThis, 'fetch', x.deps.fetch); const warned = t.mock.method(console, 'warn', () => {});
  const m = await supply(open); assert.deepEqual(m?.commands, [['npm', 'test']]); assert.equal(guest(base, m!.bundle_b64, [['node', '-e', '0']]).base_sha, base);
  const calls = x.f.calls.length;
  for (const change of [{ ENVIRONMENT: 'production' }, { BRANCH_CODE: 'ca' }, { WORKSPACE_BROKER_STATE: undefined }, { WORKSPACE_BROKER_MODE: 'off' }, { WORKSPACE_BROKER_POLICY_JSON: undefined }, { WORKSPACE_GIT_SIGNER: undefined }]) assert.equal(await supply({ ...open, ...change }), null, JSON.stringify(change));
  assert.equal(x.f.calls.length, calls); assert.equal(warned.mock.callCount(), 0);
  for (const commands of [undefined, [], [['sh']]]) assert.equal(workspaceBrokerPolicy({ WORKSPACE_BROKER_POLICY_JSON: JSON.stringify({ ...policy, commands }) }), null);
  assert.doesNotMatch(readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8'), /WORKSPACE_GIT_SIGNER/);
}));
