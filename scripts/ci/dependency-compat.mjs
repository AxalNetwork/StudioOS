#!/usr/bin/env node
/**
 * D10421 (#10421): a dependency pull request learns which consumer broke, before the full suite says so.
 *
 *   node scripts/ci/dependency-compat.mjs plan --base HEAD^1 --head HEAD
 *   node scripts/ci/dependency-compat.mjs run  --base HEAD^1 --head HEAD --evidence <dir> [--trivy <path>] [--no-install]
 *
 * `plan` prints the contracts chosen and why, and writes `result`, `needs` and `families` to $GITHUB_OUTPUT.
 * `run` installs what the families need, runs every contract and keeps each one's output in the evidence folder.
 * It exits 1 when a contract fails, and also when the plan is not `mapped`: running nothing is not a pass.
 *
 * The two trees are compared directly. On a pull request's merge commit, HEAD^1 is the base. Locally, pass
 * `--base "$(git merge-base origin/main HEAD)"`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { outcomeOf, planCompat, skippedTests, summary } from '../lib/dependencyCompat.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const git = (...args) => execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const usage = (line) => { console.error(`dependency-compat: ${line}`); process.exit(2); };

const mode = argv[0];
const base = flag('--base'), head = flag('--head');
if (!['plan', 'run'].includes(mode) || !base || !head || base.startsWith('-') || head.startsWith('-')) usage('usage: plan|run --base <commit> --head <commit> [--evidence <dir>] [--trivy <path>] [--no-install]');

function planOf() {
  const [from, to] = [base, head].map((ref) => git('rev-parse', '--verify', `${ref}^{commit}`).trim());
  const files = git('diff', '--name-only', '--no-renames', '-z', from, to).split('\0').filter(Boolean);
  const at = (commit, path) => (git('ls-tree', '--name-only', '-z', commit, '--', path) ? git('show', `${commit}:${path}`) : null);
  return planCompat({ files, read: (path) => ({ before: at(from, path), after: at(to, path) }) });
}

let plan;
try { plan = planOf(); } catch (e) { usage(`could not compare the two commits: ${String(e.stderr || e.message).split('\n')[0]}`); }

const report = (text) => { console.log(text); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`); };

if (mode === 'plan') {
  report(summary(plan));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `result=${plan.result}\nneeds=${plan.needs.join(',')}\nfamilies=${plan.families.join(',')}\n`);
  process.exit(0);
}

const evidence = resolve(flag('--evidence') ?? join(ROOT, '.dependency-compat'));
mkdirSync(evidence, { recursive: true });
const runs = [];
function execute(id, spec, n) {
  const cmd = spec.cmd.map((a) => a.replaceAll('{evidence}', evidence).replaceAll('{trivy}', flag('--trivy') ?? 'trivy'));
  console.log(`::group::${id}`);
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: join(ROOT, spec.cwd ?? '.'), env: { ...process.env, ...spec.env }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60_000 });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`;
  console.log(output.split('\n').slice(-60).join('\n'));
  console.log('::endgroup::');
  writeFileSync(join(evidence, `${String(n).padStart(2, '0')}-${id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.log`), output);
  let why = r.status === 0 ? null : r.error?.code === 'ETIMEDOUT' ? 'timed out after 15 minutes' : `exit ${r.status ?? r.signal ?? r.error?.code}`;
  if (!why && spec.noSkips) {
    const skipped = skippedTests(output);
    if (skipped === null) why = 'no test summary was printed';
    else if (skipped > 0) why = `${skipped} test(s) were skipped, so the package was not fully exercised`;
  }
  runs.push({ id, ok: !why, why });
  return !why;
}

let n = 0;
let installed = true;
if (plan.result === 'mapped') {
  if (!argv.includes('--no-install')) for (const cmd of plan.install) { if (!installed) break; installed = execute(`install: ${cmd.join(' ')}`, { cmd }, ++n); }
  if (installed) for (const contract of plan.contracts) execute(contract.id, contract, ++n);
}
const outcome = outcomeOf(plan, runs);
writeFileSync(join(evidence, 'result.json'), `${JSON.stringify({ outcome, families: plan.families, reasons: plan.reasons, moves: plan.moves, runs }, null, 2)}\n`);
report(summary(plan, runs));
for (const r of runs.filter((x) => !x.ok)) console.error(`::error title=Dependency contract failed::${r.id}: ${r.why}`);
if (outcome !== 'passed') console.error(`dependency-compat: ${outcome === 'failed' ? 'FAILED' : `${outcome}, so nothing ran and nothing passed`}`);
process.exit(outcome === 'passed' ? 0 : 1);
