// #10242: the browser case-list comparison fails on a missing, extra, repeated, skipped, todo or failed case,
// and the committed list names only the five browser files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BROWSER_FILES, caseKey, compareCases, listFrom, parseResults } from './meetingBotBrowserCases.mjs';

const line = (name, outcome = 'pass', file = 'meet_adapter.test.ts', nesting = 0) => JSON.stringify({ file, name, nesting, outcome });
const run = (...lines) => parseResults(lines.join('\n'));
const A = 'meet_adapter.test.ts :: a guest join';
const B = 'teams_page_driver.test.ts :: d. the packaged factory';

test('every listed case passed once: ok', () => {
  const r = compareCases([A, B], run(line('a guest join'), line('d. the packaged factory', 'pass', 'teams_page_driver.test.ts')));
  assert.deepEqual(r, { ok: true, passed: 2, problems: [] });
});

test('a deleted case is missing', () => {
  const r = compareCases([A, B], run(line('a guest join')));
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [`missing: ${B}`]);
});

test('a case marked { skip: true } is skipped, and so is a todo', () => {
  assert.deepEqual(compareCases([A], run(line('a guest join', 'skip'))).problems, [`skipped: ${A}`]);
  assert.deepEqual(compareCases([A], run(line('a guest join', 'todo'))).problems, [`todo: ${A}`]);
});

test('a failed case, an extra case and a repeated case each fail', () => {
  assert.deepEqual(compareCases([A], run(line('a guest join', 'fail'))).problems, [`failed: ${A}`]);
  assert.deepEqual(compareCases([A], run(line('a guest join'), line('new case'))).problems, ['not in the list (pass): meet_adapter.test.ts :: new case']);
  assert.deepEqual(compareCases([A], run(line('a guest join'), line('a guest join'))).problems, [`reported 2 times: ${A}`]);
});

test('a file that fails to load reports itself as a failure and its cases as missing', () => {
  const r = compareCases([A], run(line('/app/test/meet_adapter.test.ts', 'fail')));
  assert.deepEqual(r.problems, [`missing: ${A}`, 'not in the list (fail): meet_adapter.test.ts :: /app/test/meet_adapter.test.ts']);
});

test('no result at all, or an unreadable line, is never a pass', () => {
  assert.deepEqual(compareCases([A], run()).problems, [`missing: ${A}`, 'no case was reported']);
  assert.deepEqual(compareCases([A], run(line('a guest join'), 'not json')).problems, ['unreadable result line: not json']);
});

test('a subtest keeps its depth in its key', () => {
  assert.equal(caseKey({ file: 'f.test.ts', name: 'n', nesting: 1 }), 'f.test.ts :: n (subtest, depth 1)');
});

test('the list is written only from a run where every case passed', () => {
  assert.deepEqual(listFrom(run(line('a guest join'))), [A]);
  assert.throws(() => listFrom(run(line('a guest join', 'skip'))), /every case passed/);
});

test('the committed list names each of the five browser files and nothing else, with no case twice', () => {
  const { cases } = JSON.parse(readFileSync(new URL('../../meeting-bot/test/browser-cases.json', import.meta.url), 'utf8'));
  assert.equal(new Set(cases).size, cases.length);
  const files = new Set(cases.map((c) => c.split(' :: ')[0]));
  assert.deepEqual([...files].sort(), [...BROWSER_FILES].sort());
  assert.ok(cases.includes('teams_page_driver.test.ts :: d. the packaged factory: pre-join, lobby, notice before capture, roster attributes, speaker timing, orderly leave'));
});
