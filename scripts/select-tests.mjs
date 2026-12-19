#!/usr/bin/env node
// D5610: write one advisory PR selection record, aggregate `--report <dir>`,
// replay `--backtest`, or pick the PR base's trace; never skips CI execution.
//
// D5610: advisory selection records only. CI still executes the full suite.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runEvidence } from './lib/shardPlan.mjs';
import { select, score, report, ALWAYS, traceAtOrBefore, replayInputs } from './lib/selectTests.mjs';
import { suiteFiles } from './lib/testSuites.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
// D10230: the stderr wording for a trace pick's run evidence (`runEvidence` in lib/shardPlan.mjs).
const evidenceNote = (e) => e === 'verified-success' ? 'concluded success' : 'conclusion unavailable from the artifact listing; only the file\'s own complete flag makes it usable';
const runGit = (args) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('git evidence unavailable');
  return r.stdout.trim();
};

// D10227: the same suite list the tracer expects (`ci/merge-test-deps.mjs` EXPECTED), from one module.
export function testFiles() {
  return suiteFiles();
}

export function importGraph(tests) {
  const graph = {};
  const visit = (file) => {
    if (Object.hasOwn(graph, file)) return;
    graph[file] = [];
    let src;
    try { src = readFileSync(resolve(root, file), 'utf8'); } catch { return; }
    const re = /(?:\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?|\bimport\s*\(\s*)['"]([^'"]+)['"]/g;
    for (const match of src.matchAll(re)) {
      if (!match[1].startsWith('.')) continue;
      const path = posix.normalize(posix.join(posix.dirname(file), match[1]));
      if (path.startsWith('../') || posix.isAbsolute(path)) continue;
      const dependency = [path, `${path}.mjs`, `${path}.js`, `${path}.jsx`, `${path}.ts`, `${path}.tsx`, `${path}/index.js`, `${path}/index.ts`].find((p) => existsSync(resolve(root, p))) || path;
      graph[file].push(dependency);
      if (/\.[cm]?[jt]sx?$/.test(dependency)) visit(dependency);
    }
  };
  for (const t of tests) visit(t);
  return graph;
}

function recordsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? recordsIn(resolve(dir, d.name)) : d.name.endsWith('.json') ? [json(resolve(dir, d.name))].filter(Boolean) : []);
}

export function main(argv) {
  if (argv[0] === '--trace-artifact') {
    // D5610-p3: <commits file, base first> <directory of exact-name `actions/artifacts?name=` responses>.
    const commits = readFileSync(argv[1], 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    const artifacts = recordsIn(argv[2]).flatMap((r) => Array.isArray(r.artifacts) ? r.artifacts : []);
    const pick = traceAtOrBefore(commits, artifacts);
    console.log(JSON.stringify(pick || {}));
    // D10230: say on stderr (logged, never parsed) whether the pick's run is known to have succeeded or only unrefuted.
    if (pick) console.error(`trace artifact ${pick.id}: run ${evidenceNote(runEvidence(artifacts.find((a) => a?.id === pick.id)))}`);
    return;
  }
  const value = (key, fallback) => { const i = argv.indexOf(key); return i < 0 ? fallback : argv[i + 1]; };
  if (argv.includes('--backtest-evidence')) {
    // D5610-p3: operator tool, read-only. Download each episode's recorded trace and write
    // `<dir>/<firstRedCommit>.json` replay inputs for `--backtest --evidence <dir>`. Nothing here is committed.
    const dir = resolve(value('--backtest-evidence', 'backtest-evidence'));
    const repo = process.env.GITHUB_REPOSITORY || 'AxalNetwork/StudioOS';
    mkdirSync(dir, { recursive: true });
    for (const episode of json(resolve(root, 'scripts/lib/fixtures/red_main_episodes.json')).episodes) {
      try {
        const zip = resolve(dir, `${episode.trace.artifactId}.zip`);
        const got = spawnSync('gh', ['api', `repos/${repo}/actions/artifacts/${episode.trace.artifactId}/zip`], { maxBuffer: 256 * 1024 * 1024 });
        if (got.status !== 0) throw new Error('trace download failed');
        writeFileSync(zip, got.stdout);
        const unzip = spawnSync('unzip', ['-p', zip, 'test-deps.json'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
        if (unzip.status !== 0) throw new Error('trace unreadable');
        const deps = JSON.parse(unzip.stdout);
        // D10230: the same artifact's timings name the tests it never traced; without them the trace is incomplete.
        const timings = spawnSync('unzip', ['-p', zip, 'test-timings.json'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
        let untraced = null;
        try { if (timings.status === 0) untraced = JSON.parse(timings.stdout).untraced; } catch { untraced = null; }
        if (deps.sha !== episode.trace.sha) throw new Error('trace names another commit');
        const changed = [];
        const fields = runGit(['diff', '--name-status', '-z', '--no-renames', episode.parentCommit, episode.firstRedCommit]).split('\0');
        for (let i = 0; i + 1 < fields.length; i += 2) changed.push({ status: fields[i], path: fields[i + 1] });
        const ageCommits = Number(runGit(['rev-list', '--count', `${episode.trace.sha}..${episode.parentCommit}`]));
        writeFileSync(resolve(dir, `${episode.firstRedCommit}.json`), JSON.stringify(replayInputs({ changed, deps, untraced, traceCreatedAt: episode.trace.createdAt, ageCommits })));
        console.log(`${episode.firstRedCommit}: evidence written`);
      } catch (error) {
        console.log(`${episode.firstRedCommit}: no evidence (${error.message})`);
      }
    }
    return;
  }
  if (argv.includes('--report')) {
    console.log(JSON.stringify(report(recordsIn(value('--report', '.')).filter((r) => r.kind === 'selection-shadow')), null, 2));
    return;
  }
  if (argv.includes('--backtest')) {
    const fixture = json(resolve(root, 'scripts/lib/fixtures/red_main_episodes.json'));
    const evidenceDir = value('--evidence', null);
    for (const original of fixture.episodes) {
      const evidence = evidenceDir ? json(resolve(evidenceDir, `${original.firstRedCommit}.json`)) : null;
      const episode = { ...original, ...evidence };
      if (!episode.deps || !episode.failingFiles?.length) {
        console.log(`${episode.firstRedCommit}: unscored (no replay evidence; build it with --backtest-evidence <dir>, then pass --evidence <dir>)`);
        continue;
      }
      const selection = select(episode);
      const result = score(selection, { verdict: 'pr_failure', failures: episode.failingFiles.map((file) => ({ file })) });
      // D10230: a full fallback lists every file, so it cannot miss; it is reported as FULL, never as a PASS.
      const verdict = result.scoring !== 'scored' ? 'UNSCORED' : result.misses.length ? 'MISS' : selection.mode === 'full' ? `FULL (${selection.reason})` : 'PASS';
      console.log(`${episode.firstRedCommit}: ${verdict} ${JSON.stringify(result.misses)}`);
    }
    return;
  }
  const tests = testFiles();
  let selection = { mode: 'full', reason: 'shadow-evidence-unavailable', files: tests, fraction: 1 };
  let groupSelection = selection;
  const deps = json(resolve(root, value('--deps', 'test-deps.json')));
  let changed = [];
  try {
    const base = process.env.BASE_SHA;
    if (!/^[a-f0-9]{40}$/.test(base || '')) throw new Error('missing base');
    const fields = runGit(['diff', '--name-status', '-z', '--no-renames', `${base}...HEAD`]).split('\0');
    for (let i = 0; i + 1 < fields.length; i += 2) changed.push({ status: fields[i], path: fields[i + 1] });
    let ageCommits;
    if (/^[a-f0-9]{40}$/.test(deps?.sha || '')) {
      runGit(['merge-base', '--is-ancestor', deps.sha, base]);
      // D5610-p3: staleness is the trace's distance from the base the diff is taken against, not the PR's own commits.
      ageCommits = Number(runGit(['rev-list', '--count', `${deps.sha}..${base}`]));
    }
    const trace = deps && { ...deps, generatedAt: deps.generatedAt || process.env.TRACE_CREATED_AT };
    const inputs = { changed, deps: trace, tests, meta: { now: Date.now(), ageCommits } };
    selection = select(inputs);
    // D5610-p6 (#10234): the advisory group-based column, from the very same inputs (commit, trace, inventory, diff).
    groupSelection = select({ ...inputs, fanIn: 'groups' });
  } catch { /* a missing base, stale commit or failed read never narrows execution */ }
  const failureFiles = recordsIn(resolve(root, value('--failures', 'ci-failures')));
  // Only the agreed machine-readable contract can score. Missing/unknown schema remains unscored.
  const evidence = failureFiles.filter((f) => f.verdict === 'pr_failure' && Array.isArray(f.failures));
  const failure = evidence.length ? { verdict: 'pr_failure', failures: evidence.flatMap((f) => f.failures) } : null;
  // D5610-p6 (#10234): both columns name the trace commit and the test inventory they were computed against.
  const inventory = { tests: tests.length, sha256: createHash('sha256').update(tests.join('\n')).digest('hex') };
  const trial = { mode: groupSelection.mode, reason: groupSelection.reason, fraction: groupSelection.fraction, selected: groupSelection.files.length, ...score(groupSelection, failure) };
  const record = { kind: 'selection-shadow', version: 1, run: process.env.GITHUB_RUN_ID || null, attempt: process.env.GITHUB_RUN_ATTEMPT || null, sha: process.env.GITHUB_SHA || null, trace: deps?.sha || null, inventory, always: ALWAYS, ...selection, ...score(selection, failure), groupSelection: trial };
  writeFileSync(resolve(root, value('--output', 'selection-shadow.json')), `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify({ mode: record.mode, reason: record.reason, scoring: record.scoring, misses: record.misses, selected: record.files.length, total: tests.length, groupSelection: { mode: trial.mode, reason: trial.reason, selected: trial.selected, misses: trial.misses } }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch {
    // Even an unexpected diagnostic error creates one explicitly unscored record.
    writeFileSync(resolve(root, 'selection-shadow.json'), `${JSON.stringify({ kind: 'selection-shadow', version: 1, mode: 'full', reason: 'shadow-error', scoring: 'unscored', misses: null, failing: null })}\n`);
    console.log('selection shadow: evidence unavailable; full, unscored');
  }
}
