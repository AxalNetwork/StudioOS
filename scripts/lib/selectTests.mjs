// D5610: conservative affected-test selection, honest shadow scoring and
// aggregate reporting; tests in `selectTests.test.mjs`.
//
// D5610: conservative affected-test selection and shadow scoring; no test is skipped by CI.
import { runEvidence } from './shardPlan.mjs';

export const FAN_IN_MAX = 500;
export const STALE_COMMITS = 20;
export const ALWAYS = Object.freeze(['test:guards', 'test:types', 'test:types:frontend', 'build']);
const DAY = 86_400_000;
const validPath = (p) => typeof p === 'string' && !p.startsWith('/') && !p.split('/').includes('..');
const strings = (v) => Array.isArray(v) && v.every(validPath);

export const GENERATED_INPUTS = Object.freeze({
  'cloudflare-worker/src/routes/_registry.ts': ['scripts/build-route-registry.mjs', 'scripts/lib/routeRegistry.mjs', 'cloudflare-worker/src/routes/'],
  'frontend/src/lib/apiModules.generated.js': ['scripts/build-api-index.mjs', 'scripts/lib/apiModules.mjs', 'frontend/src/lib/api/'],
  'cloudflare-worker/src/services/agents/skillLibrary.generated.ts': ['scripts/build-skill-library.mjs', 'cloudflare-worker/src/services/agents/skills/'],
});

// D5610-p6 (#10234): the files one trace entry lists, from `files` or the #5608 producer fields; null when malformed.
export function traceFiles(trace) {
  const lists = [trace?.reads, trace?.modules, trace?.sqlite, trace?.probes?.hits, trace?.probes?.misses];
  const files = trace?.files ?? (lists.every(strings) ? [...new Set(lists.flat())] : null);
  return strings(files) ? files : null;
}

// D5610-p6 (#10234): group the paths that exactly the same set of tests reads. `groups` lists each group's paths and
// tests (both sorted, groups ordered by their first path); `groupCount[test]` is how many groups that test reads. A
// malformed trace entry gives null, never a partial grouping. Expanding the groups gives back every path→test link.
export function inputGroups(deps) {
  const entries = deps && typeof deps.tests === 'object' && !Array.isArray(deps.tests) ? Object.entries(deps.tests) : null;
  if (!entries) return null;
  const readers = new Map();
  for (const [test, trace] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const files = traceFiles(trace);
    if (!files) return null;
    for (const f of new Set(files)) (readers.get(f) || readers.set(f, []).get(f)).push(test);
  }
  const byKey = new Map();
  for (const [path, testsOfPath] of readers) {
    const key = JSON.stringify(testsOfPath);
    (byKey.get(key) || byKey.set(key, { paths: [], tests: testsOfPath }).get(key)).paths.push(path);
  }
  const groups = [...byKey.values()].map((g) => ({ paths: g.paths.sort(), tests: g.tests })).sort((a, b) => (a.paths[0] < b.paths[0] ? -1 : 1));
  const groupCount = Object.fromEntries(entries.map(([t]) => [t, 0]));
  for (const g of groups) for (const t of g.tests) groupCount[t] += 1;
  return { groups, groupCount };
}

// `fanIn: 'groups'` (D5610-p6, #10234) applies FAN_IN_MAX to a test's input-group count instead of its path count.
// It is the shadow record's advisory second column only; the default stays the path count.
// D10230 dropped the unused static `graph` fallback; extra fields on the input object stay ignored.
export function select({ changed, deps, tests, meta = {}, fanIn = 'paths' }) {
  const all = [...new Set(tests)].sort();
  const full = (reason) => ({ mode: 'full', reason, files: all, fraction: all.length ? 1 : 0 });
  const changes = changed.map((c) => typeof c === 'string' ? { path: c, status: 'M' } : c);
  if (changes.some((c) => /(?:^|\/)package(?:-lock)?\.json$/.test(c.path))) return full('package');
  if (changes.some((c) => /(?:^|\/)(?:_deck-loader.*|_ts-loader.*|_transpile-ts)\.mjs$/.test(c.path))) return full('loader');
  if (changes.some((c) => /^(?:frontend|cloudflare-worker)\/test\/_/.test(c.path))) return full('helper');
  if (changes.some((c) => c.path.startsWith('.github/'))) return full('workflow');
  if (!deps || typeof deps !== 'object' || Array.isArray(deps) || !deps.tests || typeof deps.tests !== 'object' || Array.isArray(deps.tests)) return full('missing-or-invalid-trace');
  const age = meta.now - Date.parse(deps.generatedAt);
  if (!Number.isFinite(age) || age < 0 || age > DAY || !Number.isInteger(meta.ageCommits) || meta.ageCommits < 0 || meta.ageCommits > STALE_COMMITS) return full('stale-trace');
  // D10230: only a trace marked complete, with a row for every test this change does not touch, may narrow. A
  // test with no row would fall back to its static import graph, which misses fs reads (#5610 measured 24.6%).
  // A test the change adds or edits is selected as changed, so it needs no row.
  if (deps.complete !== true) return full('incomplete-trace');
  const touched = new Set(changes.map((c) => c.path));
  if (all.some((t) => !deps.tests[t] && !touched.has(t))) return full('incomplete-trace');
  const changedPaths = new Set(changes.map((c) => c.path));
  for (const [output, inputs] of Object.entries({ ...GENERATED_INPUTS, ...meta.generated })) {
    if (changes.some((c) => inputs.some((i) => i.endsWith('/') ? c.path.startsWith(i) : c.path === i))) changedPaths.add(output);
  }
  const selected = new Set(all.filter((t) => changedPaths.has(t)));
  if (fanIn !== 'paths' && fanIn !== 'groups') return full('invalid-fan-in-option');
  const grouping = fanIn === 'groups' ? inputGroups(deps) : null;
  if (fanIn === 'groups' && !grouping) return full('missing-or-invalid-trace');
  for (const t of all) {
    const trace = deps.tests[t];
    if (trace) {
      // #5608 records reads, imports, sqlite opens and hit/miss probes separately.
      const files = traceFiles(trace);
      if (!files || !strings(trace.directories)) return full('missing-or-invalid-trace');
      const fanInCount = grouping ? grouping.groupCount[t] : files.length;
      if (trace.opaque || fanInCount > FAN_IN_MAX || files.some((f) => changedPaths.has(f))) selected.add(t);
      // Only additions/deletions affect a directory listing; modifications affect file readers.
      if (changes.some((c) => /^[ADR]/.test(c.status) && trace.directories.some((d) => (d === '.' || d === '' || c.path.startsWith(`${d.replace(/\/$/, '')}/`))))) selected.add(t);
    }
    // D10230: a test with no row is reached here only when this change adds or edits it, and is already selected.
    // The static import closure that used to stand in for a missing row is gone: it cannot see fs reads.
  }
  const files = [...selected].sort();
  const fraction = all.length ? files.length / all.length : 0;
  if (fraction > 0.4) return full('selection-over-40-percent');
  return { mode: 'selected', reason: 'affected', files, fraction };
}

export function score(selection, failure) {
  // D5610-p3: a guard failure is never a miss, because `test:guards` is in ALWAYS. It neither scores nor
  // unscores the run; the run's test failures decide.
  const failures = Array.isArray(failure?.failures) ? failure.failures.filter((f) => f?.kind !== 'guard') : null;
  if (!failure || failure.verdict !== 'pr_failure' || !failures?.length || failures.some((f) => !validPath(f.file) || !/\.test\.(?:mjs|ts)$/.test(f.file))) {
    return { scoring: 'unscored', misses: null, failing: null };
  }
  const failing = [...new Set(failures.map((f) => f.file))].sort();
  return { scoring: 'scored', failing, misses: failing.filter((f) => !selection.files.includes(f)) };
}

export const GATE_RUNS = 300;

// D5610-p5 (#10228, owner answer A): a run counts toward the gate only when the selector narrowed it
// (`mode: 'selected'`) and it is the first record of its run id and attempt (or head SHA when no run id). A full
// fallback lists every file, so it cannot miss and proves nothing about selection; a copy of a record proves
// nothing twice. Both are reported in their own columns. A miss in any scored record, full ones included, still
// fails the gate: a full-mode miss is a failing file outside the inventory.
export const runKey = (r) => /^\d+$/.test(String(r?.run ?? '')) ? `run:${r.run}:${/^\d+$/.test(String(r.attempt ?? '')) ? r.attempt : '1'}`
  : /^[a-f0-9]{40}$/.test(r?.sha || '') ? `sha:${r.sha}` : null;

// D5610-p6 (#10234): the trial reuses the current column's run/failing/miss/fallback counts only. Gate identity
// fields stay off this helper so a malformed trial cannot change counted/duplicates/unidentified.
const columns = (records) => {
  const scored = records.filter((r) => r.scoring === 'scored');
  return {
    runs: records.length, failing: scored.length, unscored: records.length - scored.length,
    misses: scored.reduce((n, r) => n + (Array.isArray(r.misses) ? r.misses.length : 0), 0),
    fallbackFraction: records.length ? records.filter((r) => r.mode === 'full').length / records.length : null,
  };
};

export function report(records) {
  const scored = records.filter((r) => r.scoring === 'scored');
  const seen = new Set();
  let duplicates = 0, unidentified = 0;
  const distinct = [];
  for (const r of records) {
    const key = runKey(r);
    if (!key) { unidentified += 1; continue; }
    if (seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    distinct.push(r);
  }
  const counted = distinct.filter((r) => r.scoring === 'scored' && r.mode === 'selected' && Array.isArray(r.misses));
  const misses = scored.reduce((n, r) => n + (Array.isArray(r.misses) ? r.misses.length : 0), 0);
  const out = {
    ...columns(records),
    counted: counted.length,
    fullFallbacks: distinct.filter((r) => r.scoring === 'scored' && r.mode === 'full').length,
    duplicates, unidentified,
    gate: counted.length >= GATE_RUNS && misses === 0 && scored.every((r) => Array.isArray(r.misses)) ? 'backtest-required' : 'not-met',
  };
  // D5610-p6 (#10234): the group-based trial gets its own columns, over the records that carry it. It never feeds
  // `gate`: the gate above reads only the current selection's fields.
  // A trial entry that does not carry a misses list counts as unscored: a malformed trial never throws here and never
  // touches the current column's report.
  const trial = records.map((r) => r.groupSelection).filter((g) => g && typeof g === 'object' && !Array.isArray(g))
    .map((g) => (g.scoring === 'scored' && Array.isArray(g.misses) ? g : { ...g, scoring: 'unscored' }));
  if (trial.length) out.groupSelection = columns(trial);
  return out;
}

// D5610-p3: the trace for a PR is the newest `test-deps-<sha>` artifact on its base's first-parent line, at or
// before the base: `commits` is that line, base first; `artifacts` are rows from exact-name lookups. A trace from a
// newer main commit is never chosen (the CLI's ancestry check refused those), and a merge-queue artifact counts,
// because its run tested the very SHA that landed. Beyond STALE_COMMITS the trace would be stale anyway.
export function traceAtOrBefore(commits, artifacts) {
  const rows = Array.isArray(artifacts) ? artifacts : [];
  for (const [ageCommits, sha] of (Array.isArray(commits) ? commits : []).slice(0, STALE_COMMITS + 1).entries()) {
    if (!/^[a-f0-9]{40}$/.test(sha)) return null;
    // D10230: a run known not to have succeeded never supplies a trace (`runEvidence`, shared with the timing picker).
    // Artifact listings do not carry the run's conclusion; the trace's own `complete` flag, checked by select(), is
    // what refuses a partial one.
    const hit = rows.filter((a) => a && !a.expired && a.name === `test-deps-${sha}` && a.workflow_run?.head_sha === sha
      && runEvidence(a) !== 'not-success' && Number.isSafeInteger(a.id) && a.id > 0 && typeof a.created_at === 'string')
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)[0];
    if (hit) return { id: hit.id, created_at: hit.created_at, sha, ageCommits };
  }
  return null;
}

// D5610-p3: the replay inputs for one red-main episode: the first red commit's own change, judged against the
// trace at or before its parent. Tests are the trace's keys plus changed test files (new tests are selected as
// changed); a failing file outside both is never selected, so it counts as a miss, never as a pass.
// D10230: a recorded trace from before `complete` existed is complete only when its own test-timings.json listed no
// untraced test. Without that list it is incomplete, and the replay is a full fallback, never a pass.
export function replayInputs({ changed, deps, untraced, traceCreatedAt, ageCommits }) {
  const added = changed.filter((c) => !/^D/.test(c.status) && /\.test\.(?:mjs|ts)$/.test(c.path)).map((c) => c.path);
  const tests = [...new Set([...Object.keys(deps?.tests || {}), ...added])].sort();
  const graph = Object.fromEntries(tests.filter((t) => !deps?.tests?.[t]).map((t) => [t, []]));
  const trace = deps && { ...deps, generatedAt: deps.generatedAt || traceCreatedAt,
    complete: typeof deps.complete === 'boolean' ? deps.complete : Array.isArray(untraced) && untraced.length === 0 };
  return { changed, deps: trace, tests, graph, meta: { now: Date.parse(traceCreatedAt), ageCommits } };
}
