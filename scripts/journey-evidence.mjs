#!/usr/bin/env node
/**
 * D10667 (#10667): runs the checks the journey evidence index names and writes one record: what each of the ten
 * venture journeys and thirty isolation cases shows on one candidate, what does not count, and whether to continue,
 * hold or revert. It recommends and never acts: no deploy, dispatch, merge or label.
 *
 *   node scripts/journey-evidence.mjs                         the local checks, as Markdown on stdout
 *   node scripts/journey-evidence.mjs --browser --served      also the browser checks, and each host's public version
 *     --candidate <ref>   the build being judged (default origin/main)
 *     --browser           builds docs/ and runs the named specs in Chromium
 *     --served            one GET of /api/public/version per host, the only network this makes
 *     --runs <file.json>  adds runs from elsewhere: { runs: [...] }; hosted and human ones need an `authorisation`
 *     --attempt <n>       which attempt this is (default 1)
 *     --json <file>, --md <file>
 *
 * A run counts only when it finished, passed, and tested the candidate's own product code with nothing uncommitted.
 * Exit code: 0 when a record was written, whatever it recommends; 1 when a named test failed; 2 when it could not run.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { VERSION_PATH } from './lib/deployProvenance.mjs';
import { HOSTS, buildRecord, filesOf, renderRecord } from './lib/journeyEvidence.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const INDEX = 'documentation/operations/JOURNEY_EVIDENCE.json';
/** What a release ships, with every file those two source folders import from elsewhere (`importedBy`). Two commits with
 * the same files here are the same product, whatever their tests say. */
const SOURCES = ['cloudflare-worker/src', 'frontend/src'];
const PRODUCT = [...SOURCES, 'cloudflare-worker/sql', 'cloudflare-worker/package-lock.json', 'frontend/public', 'frontend/index.html',
  'frontend/package-lock.json', 'frontend/vite.config.js', 'package-lock.json', 'wrangler.toml'];

const gitIn = (root, ...a) => { const r = spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }); return r.status === 0 ? r.stdout.trim() : null; };
const git = (...a) => gitIn(ROOT, ...a);
const commitOf = (ref) => git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
const RELATIVE = /(?:from|import\(|import)\s*['"](\.[^'"]+)['"]/g;

/** The files outside SOURCES that the code in them imports at this commit, and what those import in turn. */
export function importedBy(commit, root = ROOT) {
  const files = new Set((gitIn(root, 'ls-tree', '-r', '--name-only', commit) ?? '').split('\n'));
  const found = new Set();
  const follow = (from, text) => {
    for (const [, spec] of text.matchAll(RELATIVE)) {
      const at = posix.join(posix.dirname(from), spec);
      const file = SOURCES.some((s) => at.startsWith(`${s}/`)) ? null : [at, ...['.ts', '.mjs', '.js', '.jsx'].map((x) => at + x)].find((f) => files.has(f));
      if (file) found.add(file);
    }
  };
  for (const line of (gitIn(root, 'grep', '-E', '[\'"]\\.\\./', commit, '--', ...SOURCES) ?? '').split('\n')) {
    const [, from, text] = /^[^:]+:([^:]+):(.*)$/.exec(line) ?? [];
    if (from) follow(from, text);
  }
  for (const file of found) follow(file, gitIn(root, 'show', `${commit}:${file}`) ?? ''); // a Set also visits what is added on the way
  return [...found].sort();
}

export function productOf(commit, root = ROOT) {
  const trees = [...PRODUCT, ...importedBy(commit, root)].map((p) => [p, gitIn(root, 'rev-parse', '--verify', '--quiet', `${commit}:${p}`)]);
  return trees.some(([, t]) => !t) ? null : createHash('sha256').update(trees.map((t) => t.join(' ')).join('\n')).digest('hex').slice(0, 16);
}
const migrationsOf = (commit) => (git('ls-tree', '--name-only', `${commit}:cloudflare-worker/sql/migrations`) ?? '').split('\n').filter((f) => f.endsWith('.sql')).sort();

function workerRuns(files, dir) {
  const out = join(dir, 'worker.jsonl');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './cloudflare-worker/test/_ts-loader.mjs', '--test',
    '--test-concurrency=3', '--test-reporter=./scripts/lib/journeyReporter.mjs', `--test-reporter-destination=${out}`, ...files], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.error) throw r.error;
  return existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** Every attempt Playwright made, as runs. A test that never started is a skip; a browser that never opened tested nothing. */
export function browserRuns(report, specDir) {
  const RESULT = { passed: 'passed', failed: 'failed', timedOut: 'failed', skipped: 'skipped', interrupted: 'cancelled' };
  const walk = (s) => [...(s.specs ?? []).flatMap((spec) => spec.tests.flatMap((t) => (t.results.length ? t.results : [{ status: 'skipped', retry: 0 }])
    .map((x) => ({ file: `${specDir}/${spec.file}`, title: spec.title, result: /browserType\.launch/.test(x.error?.message ?? '') ? 'missing' : RESULT[x.status] ?? 'missing', attempt: x.retry + 1 })))), ...(s.suites ?? []).flatMap(walk)];
  return report.suites.flatMap(walk);
}
function playwright(files, dir) {
  const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'], ...opts }); if (r.error) throw r.error; return r.status; };
  if (run('npm', ['run', 'build']) !== 0) throw new Error('the build failed, so the browser checks have nothing to open');
  const out = join(dir, 'browser.json');
  run('npx', ['--no-install', 'playwright', 'test', '-c', 'tests/visual/playwright.config.mjs', '--reporter=json', '--trace', 'off',
    ...files.map((f) => relative('frontend', f))], { cwd: join(ROOT, 'frontend'), env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: out } });
  return existsSync(out) ? browserRuns(JSON.parse(readFileSync(out, 'utf8')), 'frontend/tests/visual') : [];
}

async function servedVersions() {
  return Promise.all(HOSTS.map(async (host) => {
    try {
      const r = await fetch(`https://${host}${VERSION_PATH}`, { signal: AbortSignal.timeout(20_000) });
      const v = await r.json();
      if (!r.ok || !/^[0-9a-f]{40}$/.test(v.sha ?? '')) return { host, error: `answered ${r.status} with no commit` };
      return { host, sha: v.sha, version_id: v.version_id ?? null, product: productOf(v.sha) };
    } catch (e) { return { host, error: `not reached: ${e.message}` }; }
  }));
}

async function main() {
  const { values: o } = parseArgs({ options: { candidate: { type: 'string', default: 'origin/main' }, browser: { type: 'boolean' }, served: { type: 'boolean' },
    runs: { type: 'string', multiple: true, default: [] }, attempt: { type: 'string', default: '1' }, json: { type: 'string' }, md: { type: 'string' } } });
  const index = JSON.parse(readFileSync(join(ROOT, INDEX), 'utf8'));
  const commit = commitOf(o.candidate), tested = commitOf('HEAD');
  if (!commit) throw new Error(`no commit for ${o.candidate}`);
  const clean = git('status', '--porcelain') === '';
  const testedProduct = clean ? productOf(tested) : null;
  const dir = mkdtempSync(join(tmpdir(), 'journey-evidence-'));
  try {
    const files = filesOf(index), isSpec = (f) => f.endsWith('.spec.mjs');
    const here = { commit: tested, product: testedProduct, tier: 'local', event: 'manual', attempt: Number(o.attempt) };
    const stamp = (rows, environment) => rows.map((r) => ({ ...here, environment, finished_at: new Date().toISOString(), ...r }));
    const runs = stamp(workerRuns(files.filter((f) => !isSpec(f)), dir), `Node ${process.version}, ${process.platform}`);
    if (o.browser) runs.push(...stamp(playwright(files.filter(isSpec), dir), `Playwright Chromium, ${process.platform}`));
    for (const f of o.runs) runs.push(...JSON.parse(readFileSync(f, 'utf8')).runs);
    const served = o.served ? await servedVersions() : [];
    const mine = migrationsOf(commit), theirs = served.length && served.every((s) => s.product) ? new Set(served.flatMap((s) => migrationsOf(s.sha))) : null;
    const record = buildRecord({ index, runs, served, at: new Date().toISOString(),
      candidate: { commit, tested, product: testedProduct === productOf(commit) ? testedProduct : null },
      migrations: theirs && { total: mine.length, latest: mine.at(-1), added: mine.filter((m) => !theirs.has(m)) } });
    if (!clean) console.error('There are uncommitted changes, so none of these runs counts.');
    if (o.json) writeFileSync(o.json, `${JSON.stringify(record, null, 2)}\n`);
    if (o.md) writeFileSync(o.md, renderRecord(record)); else process.stdout.write(renderRecord(record));
    if ([...record.journeys.flatMap((j) => [...Object.values(j.cases), ...Object.values(j.browser)]), ...record.isolation].some((c) => c.status === 'failed')) process.exitCode = 1;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`journey-evidence: ${e.message}`); process.exitCode = 2; });
}
