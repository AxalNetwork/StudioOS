/**
 * #10219: the future-clock part shape names no test and says, in counts, why `inspectTap` could not verify a part.
 *
 *   node --test scripts/lib/futureClockShape.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discrepancyShapes, tapShape } from './futureClockShape.mjs';
import { inspectTap } from './futureClockEvidence.mjs';

const SECRET_NAME = 'a secret-looking test name 7f3a';
const tap = ({ results = ['ok 1 - first', `ok 2 - ${SECRET_NAME}`], plan = results.length, tests = results.length, pass, fail = 0, cancelled = 0, skipped = 0, todo = 0, duration = true, extra = [] } = {}) => [
  'TAP version 13', ...results, `1..${plan}`, `# tests ${tests}`, `# suites 0`, `# pass ${pass ?? tests - fail - cancelled - skipped - todo}`,
  `# fail ${fail}`, `# cancelled ${cancelled}`, `# skipped ${skipped}`, `# todo ${todo}`, ...(duration ? ['# duration_ms 12.5'] : []), ...extra, '',
].join('\n');
const noName = (value) => assert.doesNotMatch(JSON.stringify(value), /secret-looking|first/, 'a test name reached the shape');

test('a complete green part: one header, one plan, numbered results, every summary once', () => {
  const t = tap();
  assert.equal(inspectTap(t).code, 'complete_green');
  const s = tapShape(t);
  assert.deepEqual({ headers: s.headers, plans: s.plans, results: s.results, numberedInOrder: s.numberedInOrder, durationLine: s.durationLine, bailOut: s.bailOut },
    { headers: 1, plans: [2], results: 2, numberedInOrder: true, durationLine: true, bailOut: false });
  assert.deepEqual(s.summaries, { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  noName(s);
});

test('tap_incomplete shapes: two streams, a missing duration, a bail out and a renumbered result each show', () => {
  const two = tap() + tap();
  assert.equal(inspectTap(two).code, 'tap_incomplete');
  const s2 = tapShape(two);
  assert.equal(s2.headers, 2); assert.deepEqual(s2.plans, [2, 2]); assert.equal(s2.summaries.tests, 'x2');
  const noDuration = tap({ duration: false });
  assert.equal(inspectTap(noDuration).code, 'tap_incomplete');
  assert.equal(tapShape(noDuration).durationLine, false);
  const bail = tap({ extra: ['Bail out! the runner stopped'] });
  assert.equal(inspectTap(bail).code, 'tap_incomplete');
  assert.equal(tapShape(bail).bailOut, true);
  const gap = tap({ results: ['ok 1 - first', `ok 3 - ${SECRET_NAME}`] });
  assert.equal(inspectTap(gap).code, 'tap_incomplete');
  assert.equal(tapShape(gap).numberedInOrder, false);
  const cut = 'TAP version 13\nok 1 - first\n';
  assert.equal(inspectTap(cut).code, 'tap_incomplete');
  assert.deepEqual([tapShape(cut).plans, tapShape(cut).summaries.tests, tapShape(cut).lastResult], [[], null, 1]);
  for (const t of [two, noDuration, bail, gap, cut]) noName(tapShape(t));
});

test('tests_not_executed shapes: a cancelled test, an unlisted skip and an unproven todo each show by count', () => {
  const cancelled = tap({ results: ['ok 1 - first', `not ok 2 - ${SECRET_NAME}`], cancelled: 1 });
  assert.equal(inspectTap(cancelled).code, 'tests_not_executed');
  assert.equal(tapShape(cancelled).summaries.cancelled, 1);
  const skip = tap({ results: ['ok 1 - first', `ok 2 - ${SECRET_NAME} # SKIP no runner`], skipped: 1 });
  assert.equal(inspectTap(skip).code, 'tests_not_executed');
  assert.deepEqual([tapShape(skip).skipLines, tapShape(skip).summaries.skipped], [1, 1]);
  // A top-level todo ran (#10219); a todo the summary counts that no top-level line names did not prove it.
  const todo = tap({ results: ['ok 1 - first', 'ok 2 - second'], tests: 3, pass: 2, todo: 1, extra: [`    ok 1 - ${SECRET_NAME} # TODO later`] });
  assert.equal(inspectTap(todo).code, 'tests_not_executed');
  assert.deepEqual([tapShape(todo).todoLines, tapShape(todo).summaries.todo], [0, 1]);
  for (const t of [cancelled, skip, todo]) noName(tapShape(t));
});

test('discrepancyShapes covers only the parts a TAP discrepancy names, with their exit code, and an unread TAP says so', () => {
  const blobs = [
    { part: 'frontend-2-of-2', manifest: { exitCode: 0 }, tap: tap() + tap() },
    { part: 'worker-4-of-6', manifest: { exitCode: 1 }, tap: tap({ results: ['ok 1 - first', `not ok 2 - ${SECRET_NAME}`], cancelled: 1 }) },
    { part: 'worker-1-of-6', manifest: { exitCode: 0 }, tap: tap() },
    { part: 'worker-2-of-6' },
  ];
  const shapes = discrepancyShapes(blobs, ['tap_incomplete:frontend-2-of-2', 'tests_not_executed:worker-4-of-6', 'missing:worker-5-of-6', 'artifact_corrupt:worker-2-of-6']);
  assert.deepEqual(shapes.map(s => [s.part, s.code, s.exitCode, s.readable]),
    [['frontend-2-of-2', 'tap_incomplete', 0, true], ['worker-4-of-6', 'tests_not_executed', 1, true], ['worker-2-of-6', 'artifact_corrupt', null, false]]);
  noName(shapes);
  assert.deepEqual(discrepancyShapes(blobs, []), []);
  assert.deepEqual(discrepancyShapes(null, null), []);
});

test('the reporter returns the shapes and the alert job logs them on their own lines, outside the issue facts', () => {
  const report = readFileSync(new URL('../future-clock-report.mjs', import.meta.url), 'utf8');
  assert.match(report, /shapes: discrepancyShapes\(blobs, evidence\.discrepancies\)/);
  const alerts = readFileSync(new URL('../github-alerts.mjs', import.meta.url), 'utf8');
  assert.match(alerts, /const \{ failures, startedAt, shapes, \.\.\.evidence \} = await futureClockReport/);
  assert.match(alerts, /kind: 'future-clock-part-shape', \.\.\.shape/);
  // The issue and Slack facts stay as they were: no shape reaches apply().
  assert.match(alerts, /return apply\('future-clock', active, \{ days: 7, failedCount: evidence\.failed, runUrl: env\.RUN_URL, breakDate: broke \}/);
});
