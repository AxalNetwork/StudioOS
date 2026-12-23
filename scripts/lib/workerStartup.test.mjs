/**
 * D5532: startup budget, profile accounting and Wrangler bundle identity
 * fixtures.
 *
 * D5532: startup diagnostics and release gate with synthetic artifacts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleIdentity, classifyStartup, collectStartupProfiles, maxActiveMs, measureProfile } from '../check-worker-startup.mjs';
import { comparePackages } from './workerPackage.mjs';

const candidate = 'a'.repeat(40);

test('release evidence keeps a Wrangler rejection profile from the config root when present', t => {
  const source = readFileSync(new URL('../../.github/workflows/cloudflare-worker-deploy.yml', import.meta.url), 'utf8');
  const step = source.split('      - name: Record release phase outcomes\n')[1].split('\n      - name:')[0];
  const shell = step.split('        run: |\n')[1];
  const dir = mkdtempSync(join(tmpdir(), 'release-startup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_SHA: candidate };
  const collect = () => execFileSync('bash', ['-e', '-c', shell], { cwd: dir, env });
  const retained = join(dir, 'release-evidence/publish-startup.cpuprofile');

  collect();
  assert.equal(existsSync(retained), false);
  const profileDir = join(dir, '.wrangler/tmp/startup-profile-QYG17v');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'worker.cpuprofile'), 'fixture profile');
  collect();
  assert.equal(readFileSync(retained, 'utf8'), 'fixture profile');
});

test('the Wrangler artifact is identified by its embedded candidate and exact digest', async () => {
  const form = new FormData();
  form.set('metadata', JSON.stringify({ main_module: 'index.js', compatibility_date: '2026-11-01',
    compatibility_flags: ['nodejs_compat'], bindings: [{ name: 'WORKER_DEPLOY_VERSION', type: 'plain_text', text: candidate }] }));
  form.set('index.js', new Blob(['export default {}']), 'index.js');
  const bytes = Buffer.from(await new Response(form).arrayBuffer());
  const { inventory, ...identity } = await bundleIdentity(bytes, candidate);
  assert.match(inventory.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(identity, {
    sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    entry: 'index.js', compatibilityDate: '2026-11-01', compatibilityFlags: ['nodejs_compat'],
  });
  await assert.rejects(() => bundleIdentity(bytes, 'b'.repeat(40)), /must name this candidate/);
});

test('active sample time excludes idle, includes collection and records startup costs', () => {
  const nodes = ['(idle)', 'buildRegistry', '(garbage collector)'].map((functionName, i) => ({ id: i + 1, callFrame: { functionName } }));
  const profile = { nodes, samples: [1, 2, 3, 2], timeDeltas: [25_000, 30_000, 10_000, 15_000] };
  assert.deepEqual(measureProfile(profile), { activeMs: 55, topFrames: [{ frame: 'buildRegistry', ms: 45 }, { frame: '(garbage collector)', ms: 10 }] });
  assert.throws(() => measureProfile({ ...profile, samples: [] }), /no valid samples/);
});

test('all three cold samples are required and any sample over the budget blocks admission', () => {
  const classify = (...times) => classifyStartup(times.map(activeMs => ({ activeMs })));
  assert.equal(classify(200, maxActiveMs, 300), 'verified');
  assert.equal(classify(200, 300, maxActiveMs + 1), 'over_budget');
  assert.equal(classify(200, 300), 'inconclusive');
  assert.equal(classify(200, 0, 300), 'inconclusive');
});


test('invalid captures have bounded replacements and a valid over-budget capture still blocks', () => {
  const nodes = [{ id: 1, callFrame: { functionName: 'startup' } }];
  const run = (elapsed, measurements, invalid) => collectStartupProfiles(attempt => ({
    profile: { nodes, samples: [1], timeDeltas: [elapsed[attempt - 1]] },
  }), measurements, invalid);
  const measured = [], invalid = [];
  run([-1, 200_000, 801_000, 250_000], measured, invalid);
  assert.deepEqual([invalid.map(entry => entry.attempt), measured.map(entry => entry.activeMs), classifyStartup(measured)],
    [[1], [200, 801, 250], 'over_budget']);
  const missing = [], rejected = [];
  run([-1, -1, 200_000, -1, 250_000, 220_000], missing, rejected);
  assert.deepEqual([rejected.map(entry => entry.attempt), classifyStartup(missing)], [[1, 2, 4], 'inconclusive']);
});

// ── D10277: the package inventory, on synthetic bundles ──
const SECRET = 'synthetic-secret-value-never-recorded';
const BASE = { main_module: 'index.js', compatibility_date: '2026-11-12', compatibility_flags: ['nodejs_compat'],
  bindings: [{ name: 'DB', type: 'd1', id: 'synthetic-database-id' }, { name: 'WORKER_DEPLOY_VERSION', type: 'plain_text', text: candidate }] };
const MODULES = { 'index.js': ['export default {}', 'application/javascript+module'], './terms.md': ['# Terms', 'text/plain'] };
const CANARY = { name: 'MAGIC_INSERT_CANARY_EMAIL', type: 'secret_text' };
/** The bytes of a multipart bundle under a chosen boundary, as Wrangler's --outfile writes them. */
function bundle({ metadata = {}, modules = MODULES, boundary = 'fixture-one' } = {}) {
  const part = (head, body) => `--${boundary}\r\nContent-Disposition: form-data; ${head}\r\n\r\n${body}\r\n`;
  return Buffer.from(part('name="metadata"', JSON.stringify({ ...BASE, ...metadata }))
    + Object.entries(modules).map(([name, [body, type]]) => part(`name="${name}"; filename="${name}"\r\nContent-Type: ${type}`, body)).join('')
    + `--${boundary}--\r\n`);
}
const built = async (o) => ({ inventory: (await bundleIdentity(bundle(o), candidate)).inventory, assets: { files: 2, digest: 'd' } });
const compare = async (published, options) => comparePackages(await built(), published && await built(published), options);
const named = (c) => c.differences.map((d) => `${d.kind} ${d.name}: ${d.how}`);

test('two bundles that differ only in the boundary have different file hashes and one inventory digest (D10277)', async () => {
  const [a, b] = await Promise.all([bundle(), bundle({ boundary: 'fixture-two' })].map((x) => bundleIdentity(x, candidate)));
  assert.notEqual(a.sha256, b.sha256);
  assert.equal(a.inventory.digest, b.inventory.digest);
  assert.deepEqual(a.inventory.modules.map((m) => [m.name, m.type]), [['./terms.md', 'text/plain'], ['index.js', 'application/javascript+module']]);
  assert.deepEqual(await compare({ boundary: 'fixture-two' }), { result: 'match', assets: 'match', reasons: [], differences: [], expected: [] });
  // The order a build lists its modules and bindings in is not a difference.
  assert.equal((await compare({ modules: Object.fromEntries(Object.entries(MODULES).reverse()), metadata: { bindings: [...BASE.bindings].reverse() } })).result, 'match');
  assert.equal((await built({ metadata: { bindings: [...BASE.bindings].reverse() } })).inventory.digest, a.inventory.digest);
});

test('a changed, added or missing module, and a changed setting, is a mismatch that names it (D10277)', async () => {
  const changed = await compare({ modules: { ...MODULES, 'index.js': ['export default {};', 'application/javascript+module'] } });
  assert.equal(changed.result, 'mismatch');
  assert.deepEqual(named(changed), ['module index.js: differs']);
  assert.deepEqual(named(await compare({ modules: { ...MODULES, 'extra.js': ['1', 'application/javascript+module'] } })), ['module extra.js: only in the published package']);
  assert.deepEqual(named(await compare({ modules: { 'index.js': MODULES['index.js'] } })), ['module ./terms.md: only in the profiled package']);
  assert.deepEqual(named(await compare({ modules: { ...MODULES, './terms.md': ['# Terms', 'application/octet-stream'] } })), ['module ./terms.md: differs'], 'the same bytes under another type are another module');
  assert.deepEqual(named(await compare({ metadata: { compatibility_flags: ['nodejs_compat', 'extra_flag'] } })), ['setting compatibility_flags: differs']);
  assert.deepEqual(named(await compare({ metadata: { compatibility_date: '2026-11-13' } })), ['setting compatibility_date: differs']);
  assert.deepEqual(named(await compare({ metadata: { bindings: [...BASE.bindings, { name: 'KV', type: 'kv_namespace' }] } })), ['binding KV: only in the published package']);
  const { inventory } = await built();
  const other = comparePackages({ inventory, assets: { files: 2, digest: 'd' } }, { inventory, assets: { files: 3, digest: 'e' } });
  assert.deepEqual([other.result, other.assets, named(other)], ['mismatch', 'mismatch', ['assets docs/: differs (2 and 3 files)']]);
});

test('a package that was not recorded is unknown, never a match (D10277)', async () => {
  const { inventory } = await built();
  for (const published of [null, {}, { inventory: { ...inventory, modules: [] } }]) {
    const c = comparePackages({ inventory }, published);
    assert.deepEqual([c.result, c.reasons], ['unknown', ['the published package has no inventory']]);
  }
  assert.equal(comparePackages(null, { inventory }).result, 'unknown');
  const noAssets = comparePackages({ inventory }, { inventory });
  assert.deepEqual([noAssets.result, noAssets.assets], ['match', 'unknown'], 'the Worker matches and the assets say they were not compared');
});

test('the secret only the publish adds is expected by name and type, and its absence is a difference (D10277)', async () => {
  const withCanary = { metadata: { bindings: [...BASE.bindings, { ...CANARY, text: SECRET }] } };
  const expectedPublished = [CANARY];
  assert.deepEqual(await compare(withCanary, { expectedPublished }), { result: 'match', assets: 'match', reasons: [], differences: [], expected: [CANARY] });
  assert.deepEqual(named(await compare(withCanary)), ['binding MAGIC_INSERT_CANARY_EMAIL: only in the published package']);
  assert.deepEqual(named(await compare({}, { expectedPublished })), ['binding MAGIC_INSERT_CANARY_EMAIL: expected in the published package and not there']);
  const asText = { metadata: { bindings: [...BASE.bindings, { ...CANARY, type: 'plain_text', text: 'x' }] } };
  assert.deepEqual(named(await compare(asText, { expectedPublished })), ['binding MAGIC_INSERT_CANARY_EMAIL: only in the published package'], 'a secret published as plain text is not the expected one');
});

test('the release commands record names and hashes only, compare them, and never fail the release (D10277)', t => {
  const dir = mkdtempSync(join(tmpdir(), 'package-identity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../release-package-identity.mjs', import.meta.url)), ...args],
    { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GITHUB_STEP_SUMMARY: join(dir, 'summary') } });
  const docs = join(dir, 'docs');
  mkdirSync(join(docs, 'assets'), { recursive: true });
  writeFileSync(join(docs, 'index.html'), '<html>'); writeFileSync(join(docs, 'assets/a.js'), '1');
  const published = join(dir, 'published.bundle');
  writeFileSync(published, bundle({ boundary: 'published', metadata: { bindings: [...BASE.bindings, { ...CANARY, text: SECRET }] } }));
  const profiled = join(dir, 'profiled.bundle');
  writeFileSync(profiled, bundle());
  mkdirSync(join(dir, 'startup'));
  cli('record', profiled, join(dir, 'profiled.json'), docs);
  const { inventory, assets } = JSON.parse(readFileSync(join(dir, 'profiled.json'), 'utf8'));
  assert.equal(assets.files, 2);
  writeFileSync(join(dir, 'startup/startup.json'), JSON.stringify({ bundle: { inventory }, assets }));

  assert.match(cli('compare', dir, 'MAGIC_INSERT_CANARY_EMAIL:secret_text'), /\*\*unknown\*\*/, 'no published record yet');
  const said = cli('record', published, join(dir, 'published-package.json'), docs);
  assert.match(cli('compare', dir, 'MAGIC_INSERT_CANARY_EMAIL:secret_text'), /\*\*match\*\* · assets: match/);
  writeFileSync(join(docs, 'assets/a.js'), '2');
  cli('record', published, join(dir, 'published-package.json'), docs);
  assert.match(cli('compare', dir, 'MAGIC_INSERT_CANARY_EMAIL:secret_text'), /\*\*mismatch\*\* · assets: mismatch/);
  for (const file of ['published-package.json', 'package-identity.json', 'package-identity.md', 'summary']) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const value of [SECRET, 'synthetic-database-id', candidate]) assert.ok(!text.includes(value), `${file} holds a binding's value`);
  }
  assert.ok(!said.includes(SECRET));

  // Unreadable input is exit 0 with no record, and the message never quotes the file.
  // The second is a form whose metadata is not JSON: the parser's own message quotes the text around the fault.
  for (const broken of [`--x\r\nnot a form ${SECRET}`, `--x\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n${SECRET}\r\n--x--\r\n`]) {
    writeFileSync(published, broken);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../release-package-identity.mjs', import.meta.url)), 'record', published, join(dir, 'none.json')], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.ok(!existsSync(join(dir, 'none.json')) && /nothing was recorded/.test(r.stderr));
    assert.ok(!(r.stdout + r.stderr).includes(SECRET.slice(0, 6)), r.stderr);
  }
});

// The deploy workflow is a protected path the owner lands (T2). Skipped by name until that edit is on this branch.
const deploy = readFileSync(new URL('../../.github/workflows/cloudflare-worker-deploy.yml', import.meta.url), 'utf8');
test('the publish step keeps its package in the private directory, records it there, and a comparison follows (D10277)',
  { skip: deploy.includes('release-package-identity.mjs') ? false : 'the workflow edit is the owner\'s to land (T2, #10277)' }, () => {
    const steps = deploy.split(/^      - (?=name: |uses: |run: )/m);
    const at = (name) => steps.findIndex((s) => s.startsWith(`name: ${name}\n`));
    const publish = steps[at('Deploy to Cloudflare Worker')];
    const command = publish.split('\n').find((l) => l.includes('wrangler deploy --config'));
    assert.match(command, /--outfile "\$secret_dir\/published\.bundle"/);
    assert.match(publish, /trap 'rm -rf -- "\$secret_dir"' EXIT/);
    assert.match(publish, /record "\$secret_dir\/published\.bundle" "\$RUNNER_TEMP\/release-evidence\/published-package\.json" docs\) \|\| true\n\s+exit 0/);
    assert.equal((deploy.match(/published\.bundle/g) ?? []).length, 2, 'nothing else reads or uploads the bundle');
    const compare = steps[at('Compare the published package with the profiled one')];
    assert.ok(at('Compare the published package with the profiled one') > at('Deploy to Cloudflare Worker'));
    assert.match(compare, /continue-on-error: true/);
    assert.match(compare, /compare "\$RUNNER_TEMP\/release-evidence" MAGIC_INSERT_CANARY_EMAIL:secret_text/);
    assert.ok(!compare.includes('secrets.'), 'the comparison holds no credential');
  });
