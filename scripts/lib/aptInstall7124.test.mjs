// D7124 part 3 (#7124): a runner package mirror that fails is a setup failure that names the tests it left
// unverified, never a test failure. The helper runs here against a fake `sudo`; no package is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { infraFingerprint } from './ciClassify.mjs';

const SCRIPT = 'scripts/ci/apt-install.sh';

/** Run the helper with an apt whose install fails `failures` times, and whose update fails when `update` says so. */
function run(t, { args = ['faketime'], failures = 0, updateExit = 0, unverified } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'apt-7124-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'calls'), summary = join(dir, 'summary.md');
  writeFileSync(join(dir, 'sudo'), `#!/usr/bin/env bash
echo "$*" >> "${log}"
if [[ "$2" == update ]]; then exit ${updateExit}; fi
[[ $(grep -c ' install ' "${log}") -gt ${failures} ]] || { echo "E: Unable to locate package" >&2; exit 100; }
`);
  chmodSync(join(dir, 'sudo'), 0o755);
  const env = { PATH: `${dir}:${process.env.PATH}`, APT_RETRY_WAIT: '0', GITHUB_STEP_SUMMARY: summary, ...(unverified === undefined ? {} : { UNVERIFIED: unverified }) };
  const r = spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  return { status: r.status, out: r.stdout, err: r.stderr, summary: read(summary), calls: read(log).split('\n').filter(Boolean) };
}
const installs = (r) => r.calls.filter((c) => c.includes(' install '));

test('a mirror that answers installs once and says nothing', (t) => {
  const r = run(t, { args: ['age', 'faketime'], unverified: 'a.test.mjs' });
  assert.equal(r.status, 0);
  assert.deepEqual(installs(r), ['apt-get install -y -qq age faketime']);
  assert.equal(r.out + r.summary, '');
});

test('"Unable to locate package" after a silent update is retried, with the index refreshed before each attempt', (t) => {
  const r = run(t, { failures: 2 });
  assert.equal(r.status, 0);
  assert.deepEqual(r.calls.map((c) => c.split(' ')[1]), ['update', 'install', 'update', 'install', 'update', 'install']);
  assert.doesNotMatch(r.out, /::error/);
});

test('a mirror that never answers fails, says it is setup and names the tests left unverified', (t) => {
  const r = run(t, { failures: 9, unverified: 'frontend/test/a.test.mjs\ncloudflare-worker/test/b-c.test.ts' });
  assert.equal(r.status, 1);
  assert.equal(installs(r).length, 3);
  const said = 'did not supply faketime in three attempts. This is a setup failure, not a test failure. Not verified with the clock moved ahead: frontend/test/a.test.mjs cloudflare-worker/test/b-c.test.ts';
  assert.ok(r.out.startsWith('::error title=Runner package mirror (D7124)::') && r.out.includes(said), r.out);
  assert.ok(r.summary.includes(said), r.summary);
});

test('an update that fails is a failed attempt, not an install from a stale index', (t) => {
  const r = run(t, { updateExit: 100 });
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 3);
  assert.equal(installs(r).length, 0);
  assert.doesNotMatch(r.out, /Not verified/, 'nothing is claimed when no test was named');
});

test('a file name cannot end the annotation or start another', (t) => {
  const r = run(t, { failures: 9, unverified: 'a.test.mjs\n::warning::<b>`x`%0A::set-output name=y::z' });
  assert.equal(r.out.trim().split('\n').length, 1);
  assert.equal(r.out.match(/::/g).length, 2, r.out);
  assert.doesNotMatch(r.out + r.summary, /[<>`%]/);
});

test('an option or no package at all is refused before apt runs', (t) => {
  for (const args of [[], ['-o=Dir::Etc=x'], ['faketime', '--allow-unauthenticated']]) {
    const r = run(t, { args });
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.calls.length, 0);
  }
});

test('a failed install step is classified as infrastructure in CI and the nightly; a failed clock step is not', () => {
  const step = (file, name) => {
    assert.ok(readFileSync(`.github/workflows/${file}`, 'utf8').includes(`- name: ${name}\n`), `${file} has the step "${name}"`);
    return infraFingerprint([{ name: 'suite (rest)', conclusion: 'failure', steps: [{ name, conclusion: 'failure' }] }]);
  };
  assert.equal(step('ci.yml', 'Install libfaketime'), 'suite (rest)/Install libfaketime');
  assert.equal(step('runner-benchmark.yml', 'Install libfaketime'), 'suite (rest)/Install libfaketime');
  assert.equal(step('github-alerts.yml', 'Install age and libfaketime'), 'suite (rest)/Install age and libfaketime');
  assert.equal(step('ci.yml', 'Changed tests with the clock moved ahead (D7124)'), null);
});

test('no workflow installs faketime with a bare apt-get', () => {
  for (const file of ['ci.yml', 'github-alerts.yml', 'runner-benchmark.yml']) {
    assert.doesNotMatch(readFileSync(`.github/workflows/${file}`, 'utf8'), /apt-get install[^\n]*faketime/, file);
  }
});
