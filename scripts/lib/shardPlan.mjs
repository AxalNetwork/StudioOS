// D5609: deterministic duration packing and exact-once coverage for
// `test-drift-parts.mjs`; tests in `lib/shardPlan.test.mjs`.
//
// D5609: longest-first duration packing, suite p90 for unknown tests, and
// exact-once coverage validation; tested in `shardPlan.test.mjs`.
//
// D5609: deterministic longest-first packing and exact-once coverage of test files.
import { createHash } from 'node:crypto';

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function assertExactOnce(plan, files) {
  const expected = new Set(files);
  if (expected.size !== files.length) throw new Error('duplicate input file');
  const seen = new Set();
  for (const part of plan) for (const file of part.files) {
    if (!expected.has(file)) throw new Error(`extra file: ${file}`);
    if (seen.has(file)) throw new Error(`repeated file: ${file}`);
    seen.add(file);
  }
  for (const file of expected) if (!seen.has(file)) throw new Error(`missing file: ${file}`);
}

export function planParts({ files, timings = {}, parts }) {
  if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be a positive integer');
  const duration = (file) => {
    const value = timings[file];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  };
  // Called once per suite: unknown files inherit this suite's p90, not another suite's.
  const known = files.map(duration).filter((x) => x !== undefined).sort((a, b) => a - b);
  const p90 = known.length ? known[Math.ceil(known.length * 0.9) - 1] : 1;
  const weight = (file) => duration(file) ?? p90;
  const plan = Array.from({ length: parts }, () => ({ files: [], estimatedMs: 0 }));
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || order(a, b))) {
    let lightest = 0;
    for (let i = 1; i < parts; i++) if (plan[i].estimatedMs < plan[lightest].estimatedMs) lightest = i;
    plan[lightest].files.push(file);
    plan[lightest].estimatedMs += weight(file);
  }
  for (const part of plan) part.files.sort(order);
  assertExactOnce(plan, files);
  return plan;
}

// D10231 (#10231): a stable alternative for measurement only; nothing in ci.yml or the capacity planner calls it.
// Each file goes to the part with the highest sha256(part, path) score (rendezvous hashing), so the plan is still
// a pure function of the checkout, with no stored state, and a file's part depends on its own path and the part
// count alone: adding or deleting a file moves no other file. Changing the part count moves only the files whose
// best part changed (about 1/(n+1) of them going from n to n+1 parts). `estimatedMs` uses planParts' weights.
const score = (part, file) => createHash('sha256').update(`${part}\0${file}`).digest().readUIntBE(0, 6);

export function stablePart(file, parts) {
  if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be a positive integer');
  let best = 0;
  let bestScore = -1;
  for (let i = 0; i < parts; i++) {
    const s = score(i, file);
    if (s > bestScore) { best = i; bestScore = s; }
  }
  return best;
}

export function planPartsStable({ files, timings = {}, parts }) {
  if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be a positive integer');
  const duration = (file) => {
    const value = timings[file];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const known = files.map(duration).filter((x) => x !== undefined).sort((a, b) => a - b);
  const p90 = known.length ? known[Math.ceil(known.length * 0.9) - 1] : 1;
  const plan = Array.from({ length: parts }, () => ({ files: [], estimatedMs: 0 }));
  for (const file of files) {
    const part = plan[stablePart(file, parts)];
    part.files.push(file);
    part.estimatedMs += duration(file) ?? p90;
  }
  for (const part of plan) part.files.sort(order);
  assertExactOnce(plan, files);
  return plan;
}

// D10231: how many of `before`'s files sit in a different part in `after` (files present in both only).
export function movedFiles(before, after) {
  const at = new Map(after.flatMap((part, i) => part.files.map((f) => [f, i])));
  let moved = 0;
  before.forEach((part, i) => { for (const f of part.files) if (at.has(f) && at.get(f) !== i) moved += 1; });
  return moved;
}

// D10231: one suite's comparison, per strategy, for the offline report (`scripts/ci/compare-shard-strategies.mjs`).
// `timings` are one recorded artifact's wall times; each part's `recordedMs` sums the recorded wall time of its files
// (files with no recording count 0 and are listed as `untimed`). A part runs its files concurrently, so the sum is
// the part's recorded load, not its elapsed time. `moved` replans with one file added at each probe name and counts
// the existing files that changed part. `equal-weight` is what ci.yml runs (D8693); `timing-weighted` is D8435's
// rejected alternative, shown for reference.
export function compareStrategies({ files, timings = {}, parts, probes }) {
  const recorded = (f) => (typeof timings[f] === 'number' && Number.isFinite(timings[f]) && timings[f] > 0 ? timings[f] : 0);
  const strategies = {
    'equal-weight': (fs) => planParts({ files: fs, parts }),
    'stable-hash': (fs) => planPartsStable({ files: fs, parts }),
    'timing-weighted': (fs) => planParts({ files: fs, timings, parts }),
  };
  const out = { files: files.length, parts, untimed: files.filter((f) => !recorded(f)).length, strategies: {} };
  for (const [name, plan] of Object.entries(strategies)) {
    const base = plan(files);
    const loads = base.map((p) => p.files.reduce((n, f) => n + recorded(f), 0));
    const counts = base.map((p) => p.files.length);
    const mean = loads.reduce((a, b) => a + b, 0) / parts;
    const moved = probes.map((probe) => ({ probe, moved: movedFiles(base, plan([...files, probe])) }));
    out.strategies[name] = {
      counts, recordedMs: loads, slowestMs: Math.max(...loads), fastestMs: Math.min(...loads),
      spreadMs: Math.max(...loads) - Math.min(...loads), slowestOverMean: mean ? Math.max(...loads) / mean : null,
      moved, movedMax: Math.max(...moved.map((m) => m.moved)), movedMean: moved.reduce((n, m) => n + m.moved, 0) / moved.length,
    };
  }
  return out;
}

// D10231: probe names that sort before every file, after every file, and just before each of `k` evenly spaced files.
export function insertionProbes(files, k = 20) {
  const sorted = [...files].sort(order);
  const dir = (f) => f.slice(0, f.lastIndexOf('/') + 1);
  const ext = (f) => f.slice(f.indexOf('.test.'));
  const probes = [`${dir(sorted[0])}!first${ext(sorted[0])}`, `${dir(sorted.at(-1))}~last${ext(sorted.at(-1))}`];
  for (let i = 0; i < k; i++) {
    const f = sorted[Math.floor((i * sorted.length) / k)];
    probes.push(`${f.slice(0, f.indexOf('.test.'))}!probe${ext(f)}`);
  }
  return [...new Set(probes)].filter((p) => !files.includes(p));
}

// A verified queue SHA can already be main even though its artifact still names a queue branch.
export function newestMainArtifact(artifacts, commits) {
  const main = new Set(commits.map((c) => c.sha));
  // D10230: the exact name of a trace for that SHA (never `test-deps-partial-…` or another suffix), and never a run
  // known not to have succeeded. Timing weights from an incomplete trace are refused again by `timingsOf`.
  return artifacts.filter((a) => !a.expired && a.name === `test-deps-${a.workflow_run?.head_sha}` && Number.isSafeInteger(a.id) && a.id > 0 && main.has(a.workflow_run?.head_sha)
    && runEvidence(a) !== 'not-success')
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)[0] || null;
}

// D10230: what an artifact row says about the run that uploaded it, for both trace pickers (this file's
// `newestMainArtifact` and `selectTests.mjs` `traceAtOrBefore`). `verified-success` only when the row carries
// `conclusion: 'success'`. `unavailable` when it carries none, which is the usual case: GitHub's artifact listing
// omits the run's conclusion, so such a pick proves nothing about its run, and only the file's own `complete` flag
// can make it usable. `not-success` for any other conclusion, `null` included (a run not yet concluded); a picker
// never takes one.
export function runEvidence(artifact) {
  const run = artifact?.workflow_run;
  if (!run || typeof run !== 'object' || !Object.hasOwn(run, 'conclusion') || run.conclusion === undefined) return 'unavailable';
  return run.conclusion === 'success' ? 'verified-success' : 'not-success';
}
