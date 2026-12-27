/**
 * D253 — the push-to-main deploy redeploys every provisioned branch after HQ.
 *
 * Read as text, on the pattern of branch_provision_workflow.test.mjs, because
 * the properties whose absence would be an incident are all visible in it:
 * no branch wrangler call can fall through to HQ's config, no secret is put,
 * the filter keeps exactly provisioning and live, and step 9's job and the
 * branch job each wait on HQ's deploy and not on each other. The loop itself
 * is also RUN, in bash with a fake `node` and `npx`, because "one branch
 * failing does not stop the others" is behaviour, not text.
 *
 * D10493 (#10493) moves the listing to a job of its own, outside the protected
 * environment. The owner lands the workflow lines, so every rule below runs on
 * the live workflow, whichever shape it has, and on the proposed jobs in
 * `fixtures/release_followups_10493.yml`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { deployableBranches, readRegistry } from '../../scripts/list-deployable-branches.mjs';

const read = (file) => readFileSync(resolve(process.cwd(), file), 'utf8');
const LIVE = read('.github/workflows/cloudflare-worker-deploy.yml');
const PROPOSED = read('frontend/test/fixtures/release_followups_10493.yml');
const SELECTOR = resolve(process.cwd(), 'scripts/list-deployable-branches.mjs');
const YAML = createRequire(resolve(process.cwd(), 'cloudflare-worker/package.json'))('yaml');

/** One job's block: from `  <id>:` to the next top-level job key. */
function job(id, WF = LIVE) {
  // A line scan, not a RegExp built from `id` (Semgrep's non-literal-regexp).
  const header = `\n  ${id}:\n`;
  const hit = WF.indexOf(header);
  assert.ok(hit >= 0, `no job ${id}`);
  const at = hit + 1;
  const rest = WF.slice(at + 1);
  const next = rest.search(/\n  [a-z][\w-]*:\s*\n/);
  return next > 0 ? WF.slice(at, at + 1 + next) : WF.slice(at);
}
const codeLines = (src) => src.split('\n').filter((l) => l.trim() && !/^\s*#/.test(l));
const needsOf = (src) => (/^    needs: (.+)$/m.exec(src) || [])[1]?.trim() ?? null;

/** The `run: |` body of a named step inside a job, de-indented. */
function stepScript(src, name) {
  const at = src.indexOf(`- name: ${name}\n`);
  assert.ok(at >= 0, `no step named ${name}`);
  const rest = src.slice(at);
  const next = rest.indexOf('\n      - ', 1);
  const step = next > 0 ? rest.slice(0, next) : rest;
  const m = /\n(\s+)run: \|\n([\s\S]*)$/.exec(step);
  assert.ok(m, `${name} is not a run: | block`);
  const indent = m[1].length + 2;
  return m[2].split('\n').map((l) => l.slice(indent)).join('\n');
}

const SOURCES = [['live', LIVE], ['proposed', PROPOSED]].map(([label, wf]) => {
  const split = wf.includes('\n  branch-inventory:\n');
  return { label, wf, split, BRANCHES: job('branches', wf), LISTING: job(split ? 'branch-inventory' : 'branches', wf) };
});

for (const { label, BRANCHES } of SOURCES) {
  test(`D253: every wrangler call in the branches job names a branch config, never HQ's (${label})`, () => {
    const code = codeLines(BRANCHES);
    const calls = code.filter((l) => /\bnpx\b.*\bwrangler\b/.test(l));
    assert.equal(calls.length, 1, 'the branch deploy is one npx line inside the loop');
    for (const l of calls) assert.match(l, /--config "wrangler\.branch\.\$\{code\}\.toml"/, l.trim());
    for (const l of code) {
      assert.doesNotMatch(l, /--env production\b/, `the branches job must never deploy HQ's environment: ${l.trim()}`);
      assert.doesNotMatch(l, /(?:^|[\s"'/])wrangler\.toml\b/, `the branches job must never read HQ's config: ${l.trim()}`);
    }
  });
}

for (const { label, BRANCHES } of SOURCES) {
  test(`D253: the branches job puts no secret (${label})`, () => {
    for (const l of codeLines(BRANCHES)) assert.doesNotMatch(l, /\bsecret\s+(?:put|bulk)\b/, l.trim());
  });
}

test('D253: the filter keeps provisioning and live, and drops `_` fixtures, example and suspended', () => {
  const e = (file, status) => ({ file, entry: { status } });
  assert.deepEqual(deployableBranches([
    e('fr.json', 'live'),
    e('de.json', 'provisioning'),
    e('_example.json', 'live'),
    e('_draft.json', 'provisioning'),
    e('ex.json', 'example'),
    e('it.json', 'suspended'),
    e('README.md', 'live'),
  ]), ['de', 'fr']);
  for (const { label, LISTING } of SOURCES) assert.match(LISTING, /codes=\$\(node scripts\/list-deployable-branches\.mjs/, `the ${label} job lists branches through the filter`);
});

for (const { label, wf, split, BRANCHES, LISTING } of SOURCES) {
  test(`D253: step 9's job and the branches job each depend on deploy, not on each other (${label})`, () => {
    const drift = job('schema-drift', wf);
    assert.equal(needsOf(drift), 'deploy');
    assert.equal(needsOf(LISTING), 'deploy');
    assert.equal(needsOf(BRANCHES), split ? '[deploy, branch-inventory]' : 'deploy');
    assert.match(drift, /run: node scripts\/check-baseline-drift\.mjs/);
    if (label === 'live') assert.doesNotMatch(job('deploy'), /check-baseline-drift/, 'step 9 left the deploy job');
  });
}

for (const { label, BRANCHES } of SOURCES) {
  test(`D253: each branch is rendered, then migrated, then deployed, in that order (${label})`, () => {
    const script = stepScript(BRANCHES, 'Render, migrate and deploy each branch');
    const gen = script.indexOf('node scripts/gen-branch-wrangler.mjs "$code"');
    const mig = script.indexOf('node scripts/migrate-d1.mjs --branch "$code"');
    const dep = script.indexOf('deploy_branch "$code"', script.indexOf('for code in'));
    assert.ok(gen > 0 && mig > gen && dep > mig, 'gen, then migrate --branch, then deploy');
    assert.match(script, /grep -qE '\\\[code: 10013\\\]' "deploy\.\$\{code\}\.log"/, 'D251\'s retry, on 10013 only');
  });
}

/** Run a step's script with fake `node`/`npx` on PATH; returns exit, calls, summary. */
function runStep(src, name, { env = {}, failGen = [], failNpx = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'd253-'));
  const calls = join(dir, 'calls'); writeFileSync(calls, '');
  const summary = join(dir, 'summary'); writeFileSync(summary, '');
  const output = join(dir, 'output'); writeFileSync(output, '');
  const fake = (fails) => `#!/usr/bin/env bash\necho "$(basename "$0") $*" >> ${JSON.stringify(calls)}\nfor f in ${fails.map((c) => JSON.stringify(c)).join(' ')}; do case "$*" in *"$f"*) exit 1;; esac; done\nexit 0\n`;
  writeFileSync(join(dir, 'node'), fake(failGen)); chmodSync(join(dir, 'node'), 0o755);
  writeFileSync(join(dir, 'npx'), fake(failNpx)); chmodSync(join(dir, 'npx'), 0o755);
  writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n'); chmodSync(join(dir, 'sleep'), 0o755);
  const r = spawnSync('bash', ['-e', '-c', stepScript(src, name)], {
    cwd: dir,
    env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, RUNNER_TEMP: dir, ...env },
    encoding: 'utf8',
  });
  return {
    status: r.status,
    calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
    summary: readFileSync(summary, 'utf8'),
    output: readFileSync(output, 'utf8'),
  };
}

for (const { label, BRANCHES } of SOURCES) {
  test(`D253: one branch failing does not stop the others, and the summary names each outcome (${label})`, () => {
    const r = runStep(BRANCHES, 'Render, migrate and deploy each branch', { env: { CODES: 'de fr it ' }, failGen: ['gen-branch-wrangler.mjs fr'] });
    assert.equal(r.status, 1, 'a failed branch turns the job red');
    assert.match(r.summary, /\| de \| deployed \|/);
    assert.match(r.summary, /\| fr \| failed: config did not render \|/);
    assert.match(r.summary, /\| it \| deployed \|/);
    assert.deepEqual(r.calls.filter((c) => c.startsWith('npx')).map((c) => /branch\.(\w+)\.toml/.exec(c)[1]), ['de', 'it'],
      'fr is not deployed without its config; it still is');
    assert.ok(r.calls.includes('node scripts/migrate-d1.mjs --branch it'), 'the branch after the failure is still migrated');
  });
}

for (const { label, split, BRANCHES, LISTING } of SOURCES) {
  test(`D253: with zero branches the job says so (${label})`, () => {
    const r = runStep(LISTING, 'List the branches to redeploy');
    assert.equal(r.status, 0);
    assert.match(r.output, /^codes=\s*$/m);
    if (split) {
      assert.equal(runStep(LISTING, 'Record what the branch rollout has to do', { env: { OUTCOME: 'success', CODES: '' } }).summary, 'Branch rollout: not-run: no deployable branch\n');
      return;
    }
    assert.match(r.summary, /^No branch to redeploy: infra\/branches holds no provisioning or live entry\.$/m);
    for (const s of ['Install frontend dependencies', 'Install Worker dependencies', 'Build the SPA', 'Render, migrate and deploy each branch']) {
      const at = BRANCHES.indexOf(`- name: ${s}\n`);
      assert.match(BRANCHES.slice(at, at + 200), /\n\s+if: steps\.list\.outputs\.codes != ''\n/, `${s} is skipped when nothing is listed`);
    }
  });
}

// ── D10493: three outcomes of the registry that cannot be confused ─────────

/** Runs the selector on a throwaway registry folder. `files` maps a name to its text; null means no such folder. */
function select(files) {
  const dir = mkdtempSync(join(tmpdir(), 'd10493-'));
  try {
    for (const [name, text] of Object.entries(files ?? {})) writeFileSync(join(dir, name), text);
    const r = spawnSync(process.execPath, [SELECTOR, files ? dir : join(dir, 'absent')], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr.trim() };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const entry = (status) => JSON.stringify({ status });

test('D10493: a valid empty registry lists nothing, exits 0 and says it was read', () => {
  for (const files of [{ 'README.md': '# x', '_example.json': entry('example') }, { 'it.json': entry('suspended') }, {}]) {
    assert.deepEqual(select(files), { status: 0, stdout: '', stderr: 'branch registry read: no provisioning or live branch' });
  }
});

test('D10493: a valid registry with branches lists them, one per line, and exits 0', () => {
  assert.deepEqual(select({ 'fr.json': entry('live'), 'de.json': entry('provisioning'), 'it.json': entry('suspended') }), { status: 0, stdout: 'de\nfr\n', stderr: '' });
});

test('D10493: a malformed file or an unreadable folder is one named error, a non-zero exit and no list', () => {
  for (const bad of ['{ "status": "live"', '', 'null', '[]', '"live"', '{}', '{"status":1}']) {
    const r = select({ 'de.json': entry('live'), 'fr.json': bad });
    assert.deepEqual(r, { status: 1, stdout: '', stderr: '::error title=Branch registry::branch registry unreadable: fr.json is not a JSON entry with a status' }, bad);
  }
  assert.deepEqual(select(null), { status: 1, stdout: '', stderr: '::error title=Branch registry::branch registry unreadable: the folder (ENOENT)' });
  assert.throws(() => readRegistry(SELECTOR), /branch registry unreadable: the folder \(ENOTDIR\)/);
});

test('D10493: the committed registry can be read', () => {
  assert.ok(Array.isArray(deployableBranches(readRegistry(resolve(process.cwd(), 'infra/branches')))));
});

// ── D10493: the shape of the two rollout jobs ──────────────────────────────

/** Why the rollout could start without a list that was read and is not empty; empty when it cannot. */
export function inventoryProblems(text) {
  const { jobs } = YAML.parse(text);
  const [listing, rollout] = [jobs['branch-inventory'], jobs.branches];
  if (!listing) return ['there is no inventory job'];
  const problems = [];
  if (listing.environment !== undefined) problems.push('the inventory enters an environment');
  if (/\bsecrets\b/.test(JSON.stringify(listing))) problems.push('the inventory reads a secret');
  const step = listing.steps.find((s) => s.id === 'list');
  if (listing.outputs?.codes !== '${{ steps.list.outputs.codes }}' || !step) return [...problems, 'the inventory does not hand over its list'];
  if (listing['continue-on-error'] || step['continue-on-error']) problems.push('a failed inventory passes');
  // Run the step with a selector that prints a code and then fails.
  const broken = runStep(job('branch-inventory', text), step.name, { failGen: ['list-deployable-branches.mjs'] });
  if (broken.status === 0) problems.push('the step swallows the exit status of the selector');
  if (/^codes=/m.test(broken.output)) problems.push('a failed selector still hands over a list');
  if (![rollout.needs].flat().includes('branch-inventory')) problems.push('the rollout does not wait for the inventory');
  // No status function here, so GitHub also requires every needed job to have succeeded.
  if (rollout.if !== "needs.branch-inventory.outputs.codes != ''") problems.push('the rollout can start without a non-empty list');
  if (rollout.environment !== 'production') problems.push('the rollout does not ask for the production approval');
  return problems;
}

test('D10493: the proposed rollout starts only on a list that was read and is not empty', () => {
  assert.deepEqual(inventoryProblems(PROPOSED), []);
});

test('D10493: each way to start the rollout without a verified list is refused', () => {
  const list = 'codes=$(node scripts/list-deployable-branches.mjs)';
  const cases = [
    ['the step swallows the exit status of the selector', list, "codes=$(node scripts/list-deployable-branches.mjs | tr '\\n' ' ')"],
    ['the step swallows the exit status of the selector', list, `${list} || true`],
    ['a failed inventory passes', '        id: list\n', '        id: list\n        continue-on-error: true\n'],
    ['the rollout can start without a non-empty list', "    if: needs.branch-inventory.outputs.codes != ''\n", ''],
    ['the rollout can start without a non-empty list', "    if: needs.branch-inventory.outputs.codes != ''\n", "    if: always() && needs.branch-inventory.outputs.codes != ''\n"],
    ['the rollout does not wait for the inventory', 'needs: [deploy, branch-inventory]', 'needs: [deploy]'],
    ['the inventory enters an environment', '    name: list the branches to redeploy\n', '    name: list the branches to redeploy\n    environment: production\n'],
    ['the inventory reads a secret', '          OUTCOME: ${{ steps.list.outcome }}\n', '          OUTCOME: ${{ secrets.SOME_TOKEN }}\n'],
    ['the inventory does not hand over its list', '      codes: ${{ steps.list.outputs.codes }}\n', "      codes: ''\n"],
  ];
  for (const [expected, find, replace] of cases) {
    assert.equal(PROPOSED.split(find).length, 2, find);
    assert.ok(inventoryProblems(PROPOSED.replace(find, () => replace)).includes(expected), `${expected}: ${replace}`);
  }
  assert.deepEqual(inventoryProblems('jobs:\n  branches: {}\n'), ['there is no inventory job']);
});

test('D10493: the list reaches the rollout as one line, and every ending writes one line', () => {
  const INVENTORY = job('branch-inventory', PROPOSED);
  const listed = spawnSync('bash', ['-e', '-c', `GITHUB_OUTPUT=$(mktemp); node() { printf 'de\\nfr\\n'; }\n${stepScript(INVENTORY, 'List the branches to redeploy')}\ncat "$GITHUB_OUTPUT"; rm "$GITHUB_OUTPUT"`], { encoding: 'utf8' });
  assert.equal(listed.stdout, 'codes=de fr\n');
  const line = (src, name, env) => runStep(src, name, { env }).summary;
  const start = (env) => line(INVENTORY, 'Record what the branch rollout has to do', env);
  assert.equal(start({ OUTCOME: 'success', CODES: 'de fr' }), 'Branch rollout: waiting for the production approval: de fr\n');
  for (const OUTCOME of ['failure', 'cancelled', 'skipped', '']) assert.equal(start({ OUTCOME, CODES: '' }), 'Branch rollout: not-run: the branch registry could not be read\n');
  for (const [src, name, what] of [[job('schema-drift', PROPOSED), 'Record how the schema comparison ended', 'Schema comparison'], [job('branches', PROPOSED), 'Record how the branch rollout ended', 'Branch rollout']]) {
    assert.equal(line(src, name, { OUTCOME: 'success' }), `${what}: passed\n`);
    for (const [OUTCOME, state] of [['failure', 'failed'], ['cancelled', 'failed'], ['skipped', 'not-run'], ['', 'not-run']]) {
      assert.match(line(src, name, { OUTCOME }), new RegExp(`^${what}: ${state}: [^\\n]+\\n$`), `${what} ${OUTCOME}`);
    }
  }
});
