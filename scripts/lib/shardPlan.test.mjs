// D5609: skew, unknown weights, deterministic bytes and coverage failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planParts, assertExactOnce, newestMainArtifact, planPartsStable, stablePart, movedFiles, compareStrategies, insertionProbes } from './shardPlan.mjs';

test('longest first balances a skewed suite within ten percent of the mean', () => {
  const files = Array.from({ length: 120 }, (_, i) => `test/${String(i).padStart(3, '0')}.test.mjs`);
  const timings = Object.fromEntries(files.map((f, i) => [f, i < 108 ? 1 : (i - 107) * 20]));
  const plan = planParts({ files, timings, parts: 6 });
  const mean = plan.reduce((n, p) => n + p.estimatedMs, 0) / plan.length;
  assert.ok(Math.max(...plan.map((p) => p.estimatedMs)) <= mean * 1.1);
  assertExactOnce(plan, files);
  assert.equal(JSON.stringify(plan), JSON.stringify(planParts({ files: [...files].reverse(), timings, parts: 6 })));
});

test('an unknown file weighs this suite p90, invalid durations are unknown, no artifact gives equal weights', () => {
  const files = Array.from({ length: 10 }, (_, i) => `${i}.test.mjs`);
  const timings = Object.fromEntries(files.slice(0, 9).map((f, i) => [f, i + 1]));
  timings['other-suite.test.ts'] = 9999;
  const [part] = planParts({ files, timings, parts: 1 });
  assert.equal(part.estimatedMs, 45 + 9);
  for (const bad of [0, -1, NaN, Infinity, '2']) {
    assert.equal(planParts({ files: ['a', 'b'], timings: { a: 5, b: bad }, parts: 1 })[0].estimatedMs, 10);
  }
  assert.deepEqual(planParts({ files: ['c', 'b', 'a'], parts: 2 }).map((p) => p.files), [['a', 'c'], ['b']]);
});

test('coverage rejects dropped, repeated, extra and duplicate input files', () => {
  assert.throws(() => assertExactOnce([{ files: ['a'] }], ['a', 'b']), /missing file: b/);
  assert.throws(() => assertExactOnce([{ files: ['a', 'a'] }], ['a']), /repeated file: a/);
  assert.throws(() => assertExactOnce([{ files: ['b'] }], ['a']), /extra file: b/);
  assert.throws(() => planParts({ files: ['a', 'a'], parts: 2 }), /duplicate input/);
  for (const parts of [0, -1, 1.5]) assert.throws(() => planParts({ files: [], parts }), /positive integer/);
});


test('newest main artifact includes merged queue SHAs and excludes newer unmerged PRs', () => {
  const row = (id, sha, branch) => ({ id, name: `test-deps-${sha}`, expired: false, created_at: `2026-11-11T12:0${id}:00Z`, workflow_run: { head_sha: sha, head_branch: branch } });
  const artifacts = [row(1, 'old', 'main'), row(2, 'merged', 'gh-readonly-queue/main/pr-1'), row(3, 'unmerged', 'feature')];
  assert.equal(newestMainArtifact(artifacts, [{sha:'old'}, {sha:'merged'}]).id, 2);
  assert.equal(newestMainArtifact(artifacts, []), null);
});

// D10231 (#10231): the stable, stateless alternative, measured beside the equal-weight plan; ci.yml does not use it.
const suite = Array.from({ length: 400 }, (_, i) => `test/${String(i).padStart(4, '0')}_${(i * 7919) % 997}.test.mjs`);

test('D10231: adding one file to the stable plan moves no existing file, at 2, 3, 4, 6 and 8 parts', () => {
  for (const parts of [2, 3, 4, 6, 8]) {
    const before = planPartsStable({ files: suite, parts });
    assertExactOnce(before, suite);
    for (const added of ['aaa_new.test.mjs', 'test/0200_x.test.mjs', 'zzzz_new.test.mjs']) {
      const after = planPartsStable({ files: [...suite, added], parts });
      assertExactOnce(after, [...suite, added]);
      assert.equal(movedFiles(before, after), 0, `${parts} parts, ${added}`);
      assert.equal(after[stablePart(added, parts)].files.includes(added), true);
    }
  }
});

test('D10231: deleting a file from the stable plan moves no other file', () => {
  for (const parts of [2, 6]) {
    const before = planPartsStable({ files: suite, parts });
    const rest = suite.filter((_, i) => i !== 17);
    const after = planPartsStable({ files: rest, parts });
    assertExactOnce(after, rest);
    assert.equal(movedFiles(before, after), 0);
  }
});

test('D10231: the equal-weight plan moves every file after a new first-sorting name (what the stable plan fixes)', () => {
  const parts = 6;
  const before = planParts({ files: suite, parts });
  assert.equal(movedFiles(before, planParts({ files: ['aaa_new.test.mjs', ...suite], parts })), suite.length);
  assert.equal(movedFiles(before, planParts({ files: [...suite, 'zzzz_new.test.mjs'], parts })), 0);
});

test('D10231: the stable plan is a pure function of the file set and the part count', () => {
  const a = planPartsStable({ files: suite, parts: 6 });
  assert.equal(JSON.stringify(a), JSON.stringify(planPartsStable({ files: [...suite].reverse(), parts: 6 })));
  // Pinned bytes: a hash or ordering change shows up here, not as a silent reshuffle.
  assert.deepEqual(['a.test.mjs', 'b.test.mjs', 'frontend/test/x.test.mjs', 'cloudflare-worker/test/y.test.ts', 'frontend/test/z.test.mjs', 'cloudflare-worker/test/w.test.ts'].map((f) => stablePart(f, 6)), [0, 1, 2, 1, 2, 2]);
  for (const parts of [0, -1, 1.5]) assert.throws(() => planPartsStable({ files: [], parts }), /positive integer/);
  assert.throws(() => planPartsStable({ files: ['a', 'a'], parts: 2 }), /duplicate input/);
  assert.deepEqual(planPartsStable({ files: ['a', 'b', 'c'], parts: 1 }).map((p) => p.files), [['a', 'b', 'c']]);
  // Estimates use planParts' weights: recorded wall time, else this suite's p90.
  assert.deepEqual(planPartsStable({ files: ['a', 'b', 'c'], timings: { a: 5, b: 7, other: 99 }, parts: 1 }).map((p) => p.estimatedMs), [5 + 7 + 7]);
});

test('D10231: going from n to n+1 parts moves only files whose new best part is the added one', () => {
  const six = planPartsStable({ files: suite, parts: 6 });
  const seven = planPartsStable({ files: suite, parts: 7 });
  const moved = movedFiles(six, seven);
  assert.equal(moved, seven[6].files.length);
  assert.ok(moved > 0 && moved < suite.length / 3, `${moved}`);
});

test('D10231: the equal-weight plan (--plan --equal-weights) is unchanged by this issue', () => {
  // planParts with no timings, pinned for a fixed input: the stable strategy adds a function and changes none.
  const files = Array.from({ length: 13 }, (_, i) => `t/${String.fromCharCode(109 - i)}.test.mjs`);
  const plan = planParts({ files, parts: 4 });
  assert.deepEqual(plan.map((p) => p.files), [
    ['t/a.test.mjs', 't/e.test.mjs', 't/i.test.mjs', 't/m.test.mjs'],
    ['t/b.test.mjs', 't/f.test.mjs', 't/j.test.mjs'],
    ['t/c.test.mjs', 't/g.test.mjs', 't/k.test.mjs'],
    ['t/d.test.mjs', 't/h.test.mjs', 't/l.test.mjs'],
  ]);
  assert.deepEqual(plan.map((p) => p.estimatedMs), [4, 3, 3, 3]);
});

test('D10231: the comparison reports recorded load, spread and moves per strategy from the same inputs', () => {
  const files = suite.slice(0, 60);
  const timings = Object.fromEntries(files.slice(0, 50).map((f, i) => [f, (i % 7) + 1]));
  const probes = insertionProbes(files, 5);
  assert.ok(probes.every((p) => !files.includes(p) && /\.test\.mjs$/.test(p)));
  assert.ok(probes.some((p) => [...files, p].sort()[0] === p));
  const r = compareStrategies({ files, timings, parts: 3, probes });
  assert.equal(r.untimed, 10);
  const total = files.reduce((n, f) => n + (timings[f] || 0), 0);
  for (const s of Object.values(r.strategies)) {
    assert.equal(s.recordedMs.reduce((a, b) => a + b, 0), total);
    assert.equal(s.counts.reduce((a, b) => a + b, 0), files.length);
    assert.equal(s.spreadMs, s.slowestMs - s.fastestMs);
  }
  assert.equal(r.strategies['stable-hash'].movedMax, 0);
  assert.equal(r.strategies['equal-weight'].moved.find((m) => [...files, m.probe].sort()[0] === m.probe).moved, files.length);
  assert.deepEqual(r.strategies['equal-weight'].counts, [20, 20, 20]);
});
