/** D10421 (#10421): the map from a dependency change to its consumer contracts, and what may count as a pass. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { FAMILIES, manifestKind, moveReason, outcomeOf, packageMoves, parseVersion, planCompat, skippedTests, summary, workflowProblems } from './dependencyCompat.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(ROOT, 'scripts/ci/dependency-compat.mjs');
const pkg = (deps, extra = {}) => JSON.stringify({ name: 'x', dependencies: deps, ...extra });
const lock = (packages) => JSON.stringify({ packages: { '': { name: 'x' }, ...packages } });
const plan = (tree) => planCompat({ files: Object.keys(tree), read: (p) => ({ before: tree[p][0], after: tree[p][1] }) });
const bump = (path, from, to) => plan({ [path]: [pkg({ a: from }), pkg({ a: to })] });
const text = (path) => (path.endsWith('package-lock.json') ? [lock({ 'node_modules/a': { version: '1.1.0' } }), lock({ 'node_modules/a': { version: '1.2.0' } })]
  : path.endsWith('.json') ? [pkg({ a: '^1.1.0' }), pkg({ a: '^1.2.0' })]
    : path.endsWith('uv.lock') ? ['[[package]]\nname = "a"\nversion = "1.1.0"\n', '[[package]]\nname = "a"\nversion = "1.2.0"\n']
      : path.endsWith('.toml') ? ['dependencies = [\n    "a>=1.1.0",\n]\n', 'dependencies = [\n    "a>=1.2.0",\n]\n'] : ['a==1.1.0 --hash=sha256:aa\n', 'a==1.2.0 --hash=sha256:bb\n']);

test('each family’s manifests map to that family’s contracts', () => {
  assert.deepEqual(FAMILIES.map((f) => f.id), ['worker-npm', 'root-npm', 'frontend-npm', 'reviewer-sdk', 'landing-bot-sdk', 'root-python', 'compute-image', 'meeting-bot']);
  for (const f of FAMILIES) {
    assert.ok(f.contracts.length > 0, `${f.id} has no contract`);
    for (const path of f.files) {
      const p = plan({ [path]: text(path) });
      assert.deepEqual([p.result, p.families, p.contracts, p.needs, p.moves.length], ['mapped', [f.id], [...f.contracts], [...f.needs], 1], path);
    }
  }
  const both = plan({ 'package.json': text('package.json'), 'frontend/package.json': text('frontend/package.json') });
  assert.deepEqual(both.contracts.map((c) => c.id), ['generated modules', 'frontend build'], 'a shared contract runs once');
  assert.equal(both.install.length, 2);
});

test('every manifest and every contract path named in the map exists in the repository', () => {
  for (const f of FAMILIES) {
    for (const path of [...f.files, ...f.contracts.flatMap((c) => c.paths)]) assert.ok(existsSync(join(ROOT, path)), `${f.id}: ${path}`);
    for (const c of f.contracts) {
      assert.ok(c.paths.length > 0, c.id);
      for (const arg of c.cmd) if (/^[\w./-]+\/[\w.-]+\.(?:mjs|ts|py)$/.test(arg)) assert.ok(existsSync(join(ROOT, arg)), `${c.id}: ${arg}`);
      if (c.cmd[0] === 'npm') assert.ok(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts[c.cmd[2]], `${c.id}: npm run ${c.cmd[2]}`);
    }
  }
});

test('an unknown manifest, a major, a pre-1.0 minor, an action pin and a base image are each broad, with no contract', () => {
  const small = ['^1.1.0', '^1.2.0'];
  const cases = {
    'unknown manifest': plan({ 'cloudflare-worker-tail/package.json': text('x/package.json') }), 'unknown ecosystem': plan({ 'tools/go.mod': ['a', 'b'] }),
    major: bump('package.json', '^1.9.0', '^2.0.0'), 'pre-1.0 minor': bump('package.json', '^0.7.0', '^0.8.0'), beta: bump('package.json', '1.0.0-beta.1', '1.0.0-beta.2'),
    action: plan({ '.github/workflows/ci.yml': ['uses: a@1', 'uses: a@2'] }), 'composite action': plan({ '.github/actions/x/action.yml': ['', ''] }),
    'base image': plan({ 'agent-compute/Dockerfile': ['FROM a@sha256:1', 'FROM a@sha256:2'] }), 'transitive major': plan({ 'package-lock.json': [lock({ 'node_modules/a': { version: '1.0.0' } }), lock({ 'node_modules/a': { version: '2.0.0' } })] }),
    added: plan({ 'package.json': [pkg({}), pkg({ a: '^1.0.0' })] }), dropped: plan({ 'package.json': [pkg({ a: '^1.0.0' }), pkg({})] }), 'new manifest': plan({ 'package.json': [null, pkg({})] }),
    'a script changed too': plan({ 'package.json': [pkg({ a: small[0] }), pkg({ a: small[1] }, { scripts: { build: 'true' } })] }), unreadable: plan({ 'package.json': ['{', '{}'] }), 'no lock table': plan({ 'package-lock.json': ['{}', '{}'] }),
    'python tool setting': plan({ 'pyproject.toml': ['requires-python = ">=3.11"\n', 'requires-python = ">=3.13"\n'] }),
    'one broad file among mapped ones': plan({ 'package.json': text('package.json'), 'meeting-bot/Dockerfile': ['FROM a', 'FROM b'] }),
  };
  for (const [name, p] of Object.entries(cases)) {
    assert.deepEqual([p.result, p.contracts.length, p.install.length], ['broad', 0, 0], name);
    assert.ok(p.reasons.length > 0, name);
    assert.notEqual(outcomeOf(p, []), 'passed', name);
    assert.match(summary(p), /Nothing was checked here/, name);
  }
  assert.match(cases['new manifest'].reasons[0], /the manifest was added/);
  assert.match(cases['no lock table'].reasons[0], /no packages table/);
  assert.match(cases['transitive major'].reasons[0], /a 1\.0\.0 to 2\.0\.0 is a major version/);
});

test('small moves stay mapped, and a pull request with no manifest is neither', () => {
  assert.equal(bump('package.json', '^0.7.0', '^0.7.4').result, 'mapped');
  assert.equal(bump('package.json', '~3.1', '~3.2').result, 'mapped');
  assert.equal(plan({ 'package-lock.json': [lock({ 'node_modules/a': { version: '1.0.0' } }), lock({ 'node_modules/a': { version: '1.0.1' }, 'node_modules/a/node_modules/b': { version: '9.0.0' } })] }).result, 'mapped', 'a transitive package may arrive');
  const none = plan({ 'README.md': ['a', 'b'] });
  assert.equal(none.result, 'none'); assert.equal(outcomeOf(none, []), 'none');
  assert.deepEqual(parseVersion('>=2.15.0'), [2, 15, 0]); assert.equal(parseVersion('*'), null); assert.equal(parseVersion('git+https://x'), null);
  assert.equal(moveReason({ name: 'a', from: '1.2.3', to: '1.3.0' }), null);
  assert.deepEqual(['package.json', 'a/requirements-dev.txt', 'b/Dockerfile.dev', 'action.yml', 'src/a.ts', 'my-package.json'].map(manifestKind), ['manifest', 'manifest', 'image', 'action', null, null]);
});

test('a moved package’s new hashes and a comment are not another change, and every repository manifest of a family can be read', () => {
  assert.deepEqual(packageMoves('requirements.txt', 'A==1.0 \\\n    --hash=sha256:aa\n    # via b\n', '# new note\nA==1.1 \\\n    --hash=sha256:bb\n'), { moves: [{ name: 'A', from: '1.0', to: '1.1', direct: true }], other: false });
  for (const path of FAMILIES.flatMap((f) => f.files)) {
    const now = readFileSync(join(ROOT, path), 'utf8');
    assert.deepEqual(packageMoves(path, now, now), { moves: [], other: false }, path);
  }
  assert.throws(() => packageMoves('poetry.lock', '', ''), /no reader/);
});

test('a package that keeps its version but not its source, hash or install script is broad', () => {
  const npm = 'cloudflare-worker/package-lock.json';
  const p = { version: '1.0.0', resolved: 'https://registry.example.invalid/a.tgz', integrity: 'sha512-aa' };
  const at = (a, rest = {}) => lock({ 'node_modules/a': a, ...rest });
  const uv = (o = {}) => `[[package]]\nname = "a"\nversion = "1.0.0"\nsource = { registry = "https://${o.from ?? 'one'}.example.invalid/simple" }\ndependencies = [\n    { name = "${o.dep ?? 'b'}" },\n]\nsdist = { url = "https://files.example.invalid/${o.file ?? 'a'}.tar.gz", hash = "sha256:${o.hash ?? 'aa'}", size = 1 }\n`;
  const pins = (...h) => `a==1.0.0 \\\n${h.map((x) => `    --hash=sha256:${x}`).join(' \\\n')}\n`;
  const broad = {
    resolved: [npm, at(p), at({ ...p, resolved: 'https://other.example.invalid/a.tgz' })],
    integrity: [npm, at(p), at({ ...p, integrity: 'sha512-bb' })],
    'integrity dropped': [npm, at(p), at({ version: p.version, resolved: p.resolved })],
    'install script': [npm, at(p), at({ ...p, hasInstallScript: true })],
    'beside a small move': [npm, at(p, { 'node_modules/b': { version: '1.0.0' } }), at({ ...p, integrity: 'sha512-bb' }, { 'node_modules/b': { version: '1.0.1' } })],
    'python hash': ['requirements.txt', pins('aa', 'bb'), pins('aa', 'cc')],
    'python hash on the pin’s line': ['requirements.txt', 'a==1.0.0 --hash=sha256:aa\n', 'a==1.0.0 --hash=sha256:bb\n'],
    'python hash added': ['requirements.txt', pins('aa'), pins('aa', 'bb')],
    'uv source': ['uv.lock', uv(), uv({ from: 'two' })], 'uv file': ['uv.lock', uv(), uv({ file: 'z' })], 'uv hash': ['uv.lock', uv(), uv({ hash: 'bb' })],
  };
  for (const [name, [path, before, after]] of Object.entries(broad)) {
    const got = plan({ [path]: [before, after] });
    assert.deepEqual([got.result, got.contracts.length], ['broad', 0], name);
    assert.match(got.reasons[0], /something other than a dependency version changed/, name);
  }
  const mapped = {
    'npm flags follow the tree': [npm, at({ ...p, dev: true, peer: true }), at({ ...p, optional: true, devOptional: true, libc: ['glibc'] })],
    'npm field order': [npm, at(p), at({ integrity: p.integrity, resolved: p.resolved, version: p.version })],
    'uv dependencies': ['uv.lock', uv(), uv({ dep: 'c' })], 'python hash order': ['requirements.txt', pins('aa', 'bb'), pins('bb', 'aa')],
    'a moved package': [npm, at(p), at({ version: '1.0.1', resolved: 'https://registry.example.invalid/a2.tgz', integrity: 'sha512-bb' })],
  };
  for (const [name, [path, before, after]] of Object.entries(mapped)) assert.equal(plan({ [path]: [before, after] }).result, 'mapped', name);
});

test('nothing passes unless every chosen contract ran and passed', () => {
  const p = plan({ 'package.json': text('package.json') });
  const ok = p.contracts.map((c) => ({ id: c.id, ok: true }));
  assert.equal(outcomeOf(p, ok), 'passed');
  assert.equal(outcomeOf(p, ok.slice(1)), 'failed');
  assert.equal(outcomeOf(p, [{ ...ok[0], ok: false }, ok[1]]), 'failed');
  assert.equal(outcomeOf(p, [...ok, { id: 'install: npm ci', ok: false }]), 'failed');
  assert.equal(outcomeOf(p, []), 'failed');
  assert.equal(outcomeOf({ ...p, contracts: [] }, []), 'failed', 'an empty contract list is not a pass');
  assert.equal(outcomeOf({ ...p, families: [] }, ok), 'failed');
  assert.match(summary(p, ok.slice(1)), /did not run/);
  assert.match(summary(p, [{ ...ok[0], ok: false, why: 'exit 1' }, ok[1]]), /\*\*failed\*\*: exit 1/);
  assert.match(summary(p, [{ id: 'install: npm ci', ok: false, why: 'exit 1' }]), /install: npm ci \| \*\*failed/);
  assert.equal(skippedTests('# tests 5\n# skipped 2\n# skipped 1\n'), 3);
  assert.equal(skippedTests('ℹ skipped 0\n'), 0);
  assert.equal(skippedTests('nothing'), null);
});

test('text from the pull request cannot write Markdown into the summary', () => {
  const s = summary(plan({ 'x\n## Passed/package.json': ['{}', '{}'], '`a`|<b>/package.json': ['{}', '{}'] }));
  assert.doesNotMatch(s, /^## Passed/m); assert.doesNotMatch(s, /<b>|`a`/);
});

const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
function repo(before, after) {
  const dir = mkdtempSync(join(tmpdir(), 'compat-'));
  git(dir, 'init', '-q');
  for (const tree of [before, after]) {
    for (const [p, body] of Object.entries(tree)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'c');
  }
  return dir;
}
const cli = (dir, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: join(dir, 'out'), GITHUB_STEP_SUMMARY: join(dir, 'summary') } });

test('the command plans from two commits, and running a broad or empty plan exits 1', () => {
  const dir = repo({ 'package.json': pkg({ a: '^1.0.0' }), 'n.md': '1' }, { 'package.json': pkg({ a: '^2.0.0' }) });
  try {
    const planned = cli(dir, 'plan', '--base', 'HEAD^1', '--head', 'HEAD');
    assert.equal(planned.status, 0, planned.stderr);
    assert.match(readFileSync(join(dir, 'out'), 'utf8'), /^result=broad$/m);
    const evidence = join(dir, 'evidence');
    const ran = cli(dir, 'run', '--base', 'HEAD^1', '--head', 'HEAD', '--evidence', evidence);
    assert.equal(ran.status, 1); assert.match(ran.stderr, /nothing ran and nothing passed/);
    assert.equal(JSON.parse(readFileSync(join(evidence, 'result.json'), 'utf8')).outcome, 'broad');
    assert.equal(cli(dir, 'run', '--base', 'HEAD', '--head', 'HEAD', '--evidence', evidence).status, 1, 'no manifest changed');
    assert.equal(cli(dir, 'plan', '--base', 'nope', '--head', 'HEAD').status, 2);
    assert.equal(cli(dir, 'plan').status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a contract that fails, or skips a test, names itself and keeps its output', () => {
  const path = 'scripts/claude-review/package.json';
  const dir = repo({ [path]: pkg({ openai: '1.1.0' }) }, { [path]: pkg({ openai: '1.2.0' }) });
  try {
    const bin = join(dir, 'bin'), evidence = join(dir, 'evidence'), log = join(evidence, '01-reviewer-offline-suite.log');
    mkdirSync(bin);
    // A stand-in `node` for the contract alone: what the contract prints and how it exits is what is under test.
    const run = (script) => {
      writeFileSync(join(bin, 'node'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      return spawnSync(process.execPath, [CLI, 'run', '--base', 'HEAD^1', '--head', 'HEAD', '--evidence', evidence, '--no-install'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: '' } });
    };
    const passed = run("echo '# skipped 0'");
    assert.equal(passed.status, 0, passed.stderr); assert.match(passed.stdout, /reviewer offline suite \| passed/);
    const broke = run("echo 'boom'; exit 3");
    assert.equal(broke.status, 1); assert.match(broke.stderr, /reviewer offline suite: exit 3/); assert.match(readFileSync(log, 'utf8'), /boom/);
    const skipped = run("echo '# skipped 4'");
    assert.equal(skipped.status, 1); assert.match(skipped.stderr, /reviewer offline suite: 4 test\(s\) were skipped/);
    const silent = run('exit 0');
    assert.equal(silent.status, 1); assert.match(silent.stderr, /no test summary/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const good = `on:\n  pull_request:\n    paths: ['**/package.json']\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: []\n`;
const problems = (yml, row) => workflowProblems(YAML.parse(yml), yml, row);
test('the workflow may only read: no pull_request_target, no secret, no write, never required', () => {
  assert.deepEqual(problems(good), []);
  assert.match(problems(good.replace('pull_request:', 'pull_request_target:'))[0], /not pull_request only/);
  assert.match(problems(good.replace('jobs:', '  push: {}\njobs:').replace('permissions:\n  contents: read\n  push: {}', 'permissions:\n  contents: read').replace('on:\n', 'on:\n  push:\n'))[0], /push, pull_request/);
  assert.match(problems(`${good}    env: { K: "\${{ secrets.KEY }}" }\n`)[0], /names a secret/);
  assert.match(problems(good.replace('contents: read', 'contents: write'))[0], /grants contents: write/);
  assert.match(problems(good.replace('contents: read', 'contents: read\n  issues: write'))[0], /grants issues: write/);
  assert.match(problems(good.replace('    steps:', '    permissions:\n      id-token: write\n    steps:'))[0], /a grants id-token: write/);
  assert.match(problems(good.replace('permissions:\n  contents: read\n', ''))[0], /no explicit/);
  assert.match(problems(good, '| `dependency-compat.yml` | x (required context) |')[0], /required context/);
});

test('once the owner lands it, the real workflow holds the same shape', { skip: !existsSync(join(ROOT, '.github/workflows/dependency-compat.yml')) && 'the workflow is owner-landed and not on main yet' }, () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/dependency-compat.yml'), 'utf8');
  const row = readFileSync(join(ROOT, '.github/workflows/README.md'), 'utf8').split('\n').find((l) => l.startsWith('| `dependency-compat.yml`')) ?? '';
  assert.ok(row, 'the generated inventory has its row');
  assert.deepEqual(problems(yml, row), []);
  assert.match(yml, /needs\.plan\.outputs\.result == 'mapped'/, 'the contract job is skipped, not green, for a broad change');
});
