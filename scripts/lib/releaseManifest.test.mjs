/**
 * D10492 (#10492): the release manifest. The two digests, the fields a difference names, what is refused, the CLI run
 * against a small fixture checkout, and the workflow-shape check over fixture workflow text. No network, no clock.
 *   node --test scripts/lib/releaseManifest.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { PLAN_JSON_MARK } from './migrationPlan.mjs';
import { NOT_RECORDED, candidateDigest, candidatePart, completeManifest, diffCandidates, diffManifests, readManifest, releaseWorkflowProblems, sha256, unprovenFields, withPublishedVersion } from './releaseManifest.mjs';

const CLI = fileURLToPath(new URL('../release-manifest.mjs', import.meta.url));
const hash = (c) => c.repeat(64);
const ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const [ONE, TWO, THREE] = ['001_one.sql', '002_two.sql', '202612010000_10492_three.sql'];
const candidate = (over = {}) => ({
  sourceSha: 'a'.repeat(40),
  lockfiles: { 'frontend/package-lock.json': hash('1'), 'cloudflare-worker/package-lock.json': hash('2') },
  nodeVersion: '22.1.0', wranglerResolved: '4.100.0',
  migrations: [{ name: ONE, sha256: hash('3') }, { name: TWO, sha256: hash('4') }, { name: THREE, sha256: hash('5') }], ...over });
const release = (over = {}) => ({ wranglerInstalled: '4.100.0', assetsDigest: hash('6'), pendingMigrations: [THREE], previousVersionId: ID, rollbackClass: 'auto-additive', runId: '77', runAttempt: '1', ...over });
/** The same value with every object's keys in reverse. */
const reversed = (v) => (Array.isArray(v) ? v.map(reversed) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v);

// Each change to the candidate, and the field a difference must name.
const M = candidate().migrations;
const CANDIDATE_CHANGES = [
  ['sourceSha', { sourceSha: 'b'.repeat(40) }],
  ['lockfiles.frontend/package-lock.json', { lockfiles: { ...candidate().lockfiles, 'frontend/package-lock.json': hash('9') } }],
  ['lockfiles.cloudflare-worker/package-lock.json', { lockfiles: { ...candidate().lockfiles, 'cloudflare-worker/package-lock.json': hash('9') } }],
  ['nodeVersion', { nodeVersion: '22.2.0' }],
  ['wranglerResolved', { wranglerResolved: '4.100.1' }],
  [`migrations.${TWO}`, { migrations: [M[0], { ...M[1], sha256: hash('9') }, M[2]] }],
  ['migrations.order', { migrations: [M[1], M[0], M[2]] }],
  [`migrations.${THREE}`, { migrations: M.slice(0, 2) }],
  ['migrations.202612020000_1_new.sql', { migrations: [...M, { name: '202612020000_1_new.sql', sha256: hash('9') }] }],
];
const RELEASE_CHANGES = [
  ['wranglerInstalled', '4.100.1'], ['assetsDigest', hash('9')], ['pendingMigrations', [TWO, THREE]], ['pendingMigrations', []],
  ['previousVersionId', OTHER_ID], ['previousVersionId', null], ['rollbackClass', 'manual'], ['rollbackClass', null], ['runId', '78'], ['runAttempt', '2'],
];

test('the same inputs give the same two digests, twice and whatever their key order', () => {
  const [a, b] = [completeManifest(candidate(), release()), completeManifest(reversed(candidate()), reversed(release()))];
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.deepEqual(completeManifest(candidate(), release()), a);
  assert.match(a.candidateDigest, /^[0-9a-f]{64}$/);
  assert.notEqual(a.candidateDigest, a.manifestDigest);
  assert.equal(a.candidateDigest, candidateDigest(candidate()));
});

for (const [field, change] of CANDIDATE_CHANGES) {
  test(`candidate: a change in ${field} changes both digests, and is the only field named`, () => {
    assert.notEqual(candidateDigest(candidate(change)), candidateDigest(candidate()));
    assert.notEqual(completeManifest(candidate(change), release()).manifestDigest, completeManifest(candidate(), release()).manifestDigest);
    assert.deepEqual(diffCandidates(candidate(), candidate(change)), [field]);
    assert.deepEqual(diffManifests(completeManifest(candidate(), release()), completeManifest(candidate(change), release())), [field]);
  });
}

test('release part: each field changes the whole digest, not the candidate digest, and is the only field named', () => {
  const before = completeManifest(candidate(), release());
  for (const [field, value] of RELEASE_CHANGES) {
    const now = completeManifest(candidate(), release({ [field]: value }));
    assert.equal(now.candidateDigest, before.candidateDigest, field);
    assert.notEqual(now.manifestDigest, before.manifestDigest, field);
    assert.deepEqual(diffManifests(before, now), [`release.${field}`]);
  }
  assert.deepEqual(diffManifests(before, before), []);
});

test('the published version id is recorded once and leaves both digests unchanged', () => {
  const before = completeManifest(candidate(), release());
  const now = withPublishedVersion(before, OTHER_ID);
  assert.deepEqual(now, { ...before, publishedVersionId: OTHER_ID });
  assert.deepEqual(diffManifests(before, now), ['publishedVersionId']);
  assert.deepEqual(withPublishedVersion(now, OTHER_ID), now, 'recording it again changes nothing');
  assert.throws(() => withPublishedVersion(now, ID), /another published version id/);
  for (const id of ['', undefined, 'latest', `${ID} x`]) assert.throws(() => withPublishedVersion(before, id), /version id is missing or malformed/);
});

test('a manifest changed after it was written is refused', () => {
  const m = completeManifest(candidate(), release());
  assert.deepEqual(readManifest(JSON.parse(JSON.stringify(m))), m);
  const edits = [{ candidate: { ...m.candidate, nodeVersion: '22.9.9' } }, { release: { ...m.release, runId: '1' } }, { candidateDigest: hash('0') }, { manifestDigest: hash('0') },
    { release: { ...m.release, moduleInventoryDigest: hash('0') } }, { release: { ...m.release, notRecorded: {} } }, { release: null }, { note: 'x' }];
  for (const edit of edits) assert.throws(() => readManifest({ ...m, ...edit }), /release manifest: /, JSON.stringify(edit).slice(0, 60));
});

test('what nobody read is null and named; a module inventory cannot be passed in while #10277 is open', () => {
  assert.deepEqual(completeManifest(candidate(), release()).release.notRecorded, { moduleInventoryDigest: NOT_RECORDED.moduleInventoryDigest });
  const none = completeManifest(candidate(), release({ previousVersionId: null, rollbackClass: null })).release;
  assert.deepEqual([none.previousVersionId, none.rollbackClass, none.moduleInventoryDigest], [null, null, null]);
  assert.deepEqual(none.notRecorded, NOT_RECORDED);
  assert.match(NOT_RECORDED.moduleInventoryDigest, /#10277/);
  assert.throws(() => completeManifest(candidate(), release({ moduleInventoryDigest: hash('7') })), /not allowed: moduleInventoryDigest/);
});

test('a variable or secret value is refused at every level, by name and without printing it', () => {
  const VALUE = 'fixture-value-that-must-not-print';
  const inputs = [
    () => candidatePart(candidate({ vars: { SOME_FLAG: VALUE } })),
    () => candidatePart(candidate({ lockfiles: { ...candidate().lockfiles, '.dev.vars': VALUE } })),
    () => candidatePart(candidate({ migrations: [{ ...M[0], sql: VALUE }] })),
    () => completeManifest(candidate(), release({ secrets: { SOME_SECRET: VALUE } })),
    () => completeManifest(candidate(), release({ rollbackClass: VALUE })),
    () => completeManifest(candidate(), release({ previousVersionId: VALUE })),
    () => completeManifest(candidate(), release({ pendingMigrations: [VALUE] })),
    () => candidatePart(candidate({ nodeVersion: VALUE })),
    () => candidatePart(candidate({ migrations: [{ name: VALUE, sha256: hash('3') }] })),
  ];
  for (const make of inputs) assert.throws(make, (e) => /^release manifest: /.test(e.message) && !e.message.includes(VALUE), make.toString());
});

test('a missing or malformed candidate value is refused, never defaulted', () => {
  for (const over of [{ sourceSha: 'main' }, { sourceSha: undefined }, { lockfiles: { 'frontend/package-lock.json': hash('1') } }, { wranglerResolved: '^4.1.0' }, { wranglerResolved: undefined },
    { migrations: [] }, { migrations: [M[0], M[0]] }, { schema: 2 }]) {
    assert.throws(() => candidatePart(candidate(over)), /^Error: release manifest: /, JSON.stringify(over));
  }
});

const pending = [{ file: THREE, checksum: hash('5') }];
const prove = (over = {}) => unprovenFields({ recorded: candidate(), expectedDigest: candidateDigest(candidate()), actual: candidate(), wranglerInstalled: '4.100.0', pending, ...over });

test('verify: the same candidate is proven, with or without pending migrations', () => {
  assert.deepEqual(prove(), []);
  assert.deepEqual(prove({ pending: [] }), []);
});

test('verify names exactly the field that differs', () => {
  for (const [field, change] of CANDIDATE_CHANGES) assert.deepEqual(prove({ actual: candidate(change), pending: [], wranglerInstalled: candidate(change).wranglerResolved }), [field]);
  assert.deepEqual(prove({ wranglerInstalled: '4.100.1' }), ['wranglerInstalled']);
  assert.deepEqual(prove({ wranglerInstalled: null }), ['wranglerInstalled']);
});

test('verify: the digest handed over on its own must match the file', () => {
  for (const expectedDigest of [hash('0'), '', undefined]) assert.deepEqual(prove({ expectedDigest }), ['candidateDigest']);
});

test('verify: a pending migration outside the candidate, or with another hash, or an unreadable plan is unproven', () => {
  assert.deepEqual(prove({ pending: [...pending, { file: '202612090000_1_stray.sql', checksum: hash('5') }] }), ['pendingMigrations.202612090000_1_stray.sql']);
  assert.deepEqual(prove({ pending: [{ file: THREE, checksum: hash('9') }] }), [`pendingMigrations.${THREE}`]);
  assert.deepEqual(prove({ pending: [{ file: THREE }] }), [`pendingMigrations.${THREE}`]);
  assert.deepEqual(prove({ pending: [{ file: 'unknown.sql' }] }), ['pendingMigrations.unknown.sql'], 'two absent hashes are not a match');
  assert.deepEqual(prove({ pending: null }), ['pendingMigrations']);
});

// ── the CLI, over a small fixture checkout ─────────────────────────────────

const DIR = mkdtempSync(join(tmpdir(), 'release-manifest-'));
after(() => rmSync(DIR, { recursive: true, force: true }));
const REPO = join(DIR, 'repo');
const put = (file, data) => { mkdirSync(dirname(join(REPO, file)), { recursive: true }); writeFileSync(join(REPO, file), data); };
put('frontend/package-lock.json', '{}');
put('cloudflare-worker/package-lock.json', JSON.stringify({ packages: { 'node_modules/wrangler': { version: '4.100.0' } } }));
put('cloudflare-worker/node_modules/wrangler/package.json', JSON.stringify({ version: '4.100.0' }));
for (const [name, sql] of [[THREE, 'SELECT 3;'], [ONE, 'SELECT 1;'], [TWO, 'SELECT 2;']]) put(`cloudflare-worker/sql/migrations/${name}`, sql);
put('docs/index.html', '<p>x</p>');
put('docs/assets/a.js', 'a');
put('docs/.build-source', 'one');
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: DIR, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.invalid' } }).trim();
git('init', '--quiet', '-b', 'main');
git('commit', '--quiet', '--allow-empty', '-m', 'fixture');

const HEAD = git('rev-parse', 'HEAD');
const plan = (rows, candidate = HEAD) => `noise\n${PLAN_JSON_MARK}${JSON.stringify({ version: 1, candidate, database: 'fixture', generatedAt: '2026-12-01T00:00:00Z', schemaRead: true, rowCount: rows.length, rows })}\n[migrate-d1] Plan:\n`;
const ROWS = [ONE, TWO, THREE].map((file, i) => ({ action: i < 2 ? 'skip' : 'apply', file, checksum: sha256(`SELECT ${i + 1};`), ...(i < 2 ? {} : { prediction: 'apply' }) }));
let n = 0;
function cli(args, env = {}) {
  const [output, summary] = ['output', 'summary'].map((name) => join(DIR, `${name}-${n += 1}`));
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, RELEASE_MANIFEST_ROOT: REPO, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '2', ...env } });
  const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  return { status: r.status, out: r.stdout, err: r.stderr, output: read(output), summary: read(summary) };
}
/** An evidence folder as the deploy job has it before `verify`, and the digest admission handed over. */
function evidence({ rows = ROWS, log = plan(rows) } = {}) {
  const dir = join(DIR, `evidence-${n += 1}`);
  mkdirSync(dir);
  const made = cli(['candidate', join(dir, 'release-candidate.json')]);
  assert.equal(made.status, 0, made.err);
  if (log !== null) writeFileSync(join(dir, 'migration-plan.log'), log);
  writeFileSync(join(dir, 'previous-deployments.json'), JSON.stringify([{ created_on: '2026-12-01T00:00:00Z', versions: [{ version_id: ID, percentage: 100 }] }]));
  writeFileSync(join(dir, 'rollback-class.json'), JSON.stringify({ class: 'auto-additive' }));
  return { dir, made, env: { RELEASE_CANDIDATE_DIGEST: /^digest=([0-9a-f]{64})$/m.exec(made.output)?.[1] ?? '' } };
}
/** Runs `body` with one fixture file changed, and puts it back. */
function changed(file, data, body) {
  const was = readFileSync(join(REPO, file));
  writeFileSync(join(REPO, file), data);
  try { return body(); } finally { writeFileSync(join(REPO, file), was); }
}

test('CLI: candidate records the checkout, in runner order, and shows the digest before any review', () => {
  const { dir, made, env } = evidence();
  const part = JSON.parse(readFileSync(join(dir, 'release-candidate.json'), 'utf8'));
  assert.equal(part.sourceSha, git('rev-parse', 'HEAD'));
  assert.deepEqual(part.migrations, [ONE, TWO, THREE].map((name, i) => ({ name, sha256: sha256(`SELECT ${i + 1};`) })));
  assert.equal(part.nodeVersion, process.versions.node);
  assert.equal(candidateDigest(part), env.RELEASE_CANDIDATE_DIGEST);
  assert.match(made.output, new RegExp(`^node_version=${process.versions.node}$`, 'm'));
  assert.ok(made.summary.includes(env.RELEASE_CANDIDATE_DIGEST));
});

test('CLI: verify, complete and append-version bind the release to the recorded candidate', () => {
  const { dir, env } = evidence();
  assert.equal(cli(['verify', dir], env).status, 0);
  assert.equal(cli(['complete', dir], env).status, 0);
  const read = () => JSON.parse(readFileSync(join(dir, 'release-manifest.json'), 'utf8'));
  const m = read();
  assert.equal(m.candidateDigest, env.RELEASE_CANDIDATE_DIGEST);
  assert.deepEqual({ ...m.release, assetsDigest: null, notRecorded: null }, { wranglerInstalled: '4.100.0', assetsDigest: null, pendingMigrations: [THREE], previousVersionId: ID,
    rollbackClass: 'auto-additive', moduleInventoryDigest: null, runId: '77', runAttempt: '2', notRecorded: null });
  assert.equal(cli(['append-version', OTHER_ID, dir]).status, 0);
  assert.deepEqual(read(), { ...m, publishedVersionId: OTHER_ID });
  assert.equal(cli(['append-version', ID, dir]).status, 1);
  assert.equal(cli(['append-version', '', dir]).status, 1);
  assert.deepEqual(read(), { ...m, publishedVersionId: OTHER_ID }, 'a refused id changes nothing');
});

test('CLI: the asset digest covers every built file and not the build\'s own bookkeeping', () => {
  const digest = () => { const { dir, env } = evidence(); const r = cli(['complete', dir], env); assert.equal(r.status, 0, r.err); return JSON.parse(readFileSync(join(dir, 'release-manifest.json'), 'utf8')).release.assetsDigest; };
  const before = digest();
  assert.equal(changed('docs/.build-source', 'two', digest), before);
  assert.notEqual(changed('docs/assets/a.js', 'b', digest), before);
});

test('CLI: verify and complete exit 1 with `identity unproven` and the field, and complete writes nothing', () => {
  const cases = [
    ['lockfiles.frontend/package-lock.json', {}, 'frontend/package-lock.json', '{ }'],
    [`migrations.${TWO}`, {}, `cloudflare-worker/sql/migrations/${TWO}`, 'SELECT 9;'],
    ['wranglerInstalled', {}, 'cloudflare-worker/node_modules/wrangler/package.json', '{"version":"4.100.1"}'],
    [`pendingMigrations.${THREE}`, { rows: [{ ...ROWS[2], checksum: hash('9') }] }],
    ['pendingMigrations.202612090000_1_stray.sql', { rows: [{ ...ROWS[2], file: '202612090000_1_stray.sql' }] }],
    // A plan made for another commit, which knows nothing of the last migration, and one that names no commit.
    ['pendingMigrations', { log: plan(ROWS.slice(0, 2), 'b'.repeat(40)) }], ['pendingMigrations', { log: plan(ROWS, null) }],
    ['pendingMigrations', { log: null }], ['pendingMigrations', { log: '[migrate-d1] Plan:\n' }], ['pendingMigrations', { log: `${plan(ROWS)}[migrate-d1] would REFUSE\n` }],
  ];
  for (const [field, spec, file = 'frontend/package-lock.json', data = '{}'] of cases) {
    const { dir, env } = evidence(spec);
    changed(file, data, () => {
      for (const command of ['verify', 'complete']) {
        const r = cli([command, dir], env);
        assert.equal(r.status, 1, `${command} ${field}`);
        assert.equal(r.err.trim(), `::error title=Release identity::identity unproven: ${field}`);
      }
    });
    assert.throws(() => readFileSync(join(dir, 'release-manifest.json')), /ENOENT/);
  }
});

test('CLI: without the recorded candidate or its digest nothing is proven', () => {
  const { dir } = evidence();
  assert.match(cli(['verify', dir]).err, /identity unproven: candidateDigest$/m);
  const empty = join(DIR, 'empty');
  mkdirSync(empty);
  const r = cli(['verify', empty], { RELEASE_CANDIDATE_DIGEST: hash('0') });
  assert.deepEqual([r.status, r.err.trim()], [1, '::error title=Release identity::identity unproven: release-candidate.json']);
  for (const args of [[], ['verify'], ['toString', 'x'], ['candidate', '--help']]) assert.equal(cli(args).status, 2, args.join(' '));
});

// ── the workflow shape ─────────────────────────────────────────────────────

const WORKFLOW = `
jobs:
  admission:
    runs-on: ubuntu-latest
    outputs:
      candidate_digest: \${{ steps.manifest.outputs.digest }}
    steps:
      - id: manifest
        run: node scripts/release-manifest.mjs candidate "$RUNNER_TEMP/release-candidate.json"
  deploy:
    environment: production
    needs: admission
    steps:
      - name: plan
        run: node scripts/migrate-d1.mjs --remote --dry-run | tee plan.log
      - name: verify
        env:
          RELEASE_CANDIDATE_DIGEST: \${{ needs.admission.outputs.candidate_digest }}
        run: node scripts/release-manifest.mjs verify "$RUNNER_TEMP/release-evidence"
      - name: complete
        env:
          RELEASE_CANDIDATE_DIGEST: \${{ needs.admission.outputs.candidate_digest }}
        run: node scripts/release-manifest.mjs complete "$RUNNER_TEMP/release-evidence"
      - name: migrate
        run: node scripts/migrate-d1.mjs --remote
      - name: publish
        run: npx --no-install wrangler deploy --config ../wrangler.toml
      - name: append
        continue-on-error: true
        run: |
          id=x
          node scripts/release-manifest.mjs append-version "$id" "$RUNNER_TEMP/release-evidence"
`;

test('workflow shape: the candidate before the review and the proof before the first write pass', () => {
  assert.deepEqual(releaseWorkflowProblems(parse(WORKFLOW)), []);
});

test('workflow shape: each way to lose the binding is named', () => {
  const step = (w, name) => w.jobs.deploy.steps.find((s) => s.name === name);
  const move = (w, name, to) => { const s = w.jobs.deploy.steps; s.splice(to, 0, s.splice(s.indexOf(step(w, name)), 1)[0]); };
  const breaks = [
    [/enters an environment/, (w) => { w.jobs.admission.environment = 'production'; }],
    [/reads a secret/, (w) => { w.jobs.admission.steps[0].env = { X: '${{ secrets.SOME_TOKEN }}' }; }],
    [/does not record the candidate/, (w) => { w.jobs.deploy.steps.unshift(...w.jobs.admission.steps.splice(0)); }],
    [/does not record the candidate/, (w) => { w.jobs.admission.steps[0].run += ' || true'; }],
    [/candidate step may fail/, (w) => { w.jobs.admission.steps[0]['continue-on-error'] = true; }],
    [/does not hand over/, (w) => { w.jobs.admission.outputs = {}; }],
    [/does not wait for admission/, (w) => { delete w.jobs.deploy.needs; }],
    [/`verify` does not come before the migration/, (w) => move(w, 'verify', 4)],
    [/`complete` does not come before the migration/, (w) => move(w, 'complete', 3)],
    [/`complete` comes before `verify`/, (w) => move(w, 'complete', 1)],
    [/does not run `verify` alone/, (w) => { step(w, 'verify').run += ' || true'; }],
    [/does not run `verify` alone/, (w) => { w.jobs.deploy.steps.splice(1, 1); }],
    [/`verify` can be skipped or can fail/, (w) => { step(w, 'verify')['continue-on-error'] = true; }],
    [/`verify` can be skipped or can fail/, (w) => { step(w, 'verify').if = 'success()'; }],
    [/`verify` is not given the digest/, (w) => { delete step(w, 'verify').env; }],
    [/no migration step/, (w) => { step(w, 'migrate').run = 'true'; }],
    [/no publish step/, (w) => { step(w, 'publish').run = 'true'; }],
    [/version id is not recorded/, (w) => move(w, 'append', 0)],
    [/version id is not recorded/, (w) => { w.jobs.deploy.steps.pop(); }],
    [/is missing/, (w) => { delete w.jobs.admission; }],
  ];
  for (const [expected, change] of breaks) {
    const w = parse(WORKFLOW);
    change(w);
    const problems = releaseWorkflowProblems(w);
    assert.ok(problems.some((p) => expected.test(p)), `${expected}: ${problems.join('; ') || 'nothing reported'}`);
  }
});
