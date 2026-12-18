// #10219: todo tests no longer read as incomplete future-clock evidence.
//
// The nightly failed from 2026-12-11, the first night after #10126 (eight failing todos in
// spinout_cohort_pages_7009) and #10173 (two bodiless test.todo in research_register_fixture_7822)
// landed. Node runs a todo test and counts it under `# todo` whatever its outcome, so a failing one
// prints `not ok N - name # TODO reason` beside `# fail 0`. inspectTap counted that line as a failed
// root (tap_incomplete, frontend-2-of-2) and any todo as a test that did not run (tests_not_executed,
// worker-3-of-6). Run 49133015837's artifacts: every part exited 0 with fail 0 and cancelled 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspectTap } from '../../scripts/lib/futureClockEvidence.mjs';

const tap = ({ roots, pass, fail = 0, todo = 0 }) => `TAP version 13\n${roots.map((r, i) => r.replace('N', String(i + 1))).join('\n')}\n1..${roots.length}\n`
  + `# tests ${roots.length}\n# suites 0\n# pass ${pass}\n# fail ${fail}\n# cancelled 0\n# skipped 0\n# todo ${todo}\n# duration_ms 10\n`;

function realTap(body) {
  const dir = mkdtempSync(join(tmpdir(), 'fc-todo-10219-'));
  try {
    const file = join(dir, 'fixture.test.mjs');
    writeFileSync(file, `import test from 'node:test';\nimport assert from 'node:assert';\n${body}\n`);
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8', env });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    return child.stdout;
  } finally { rmSync(dir, { recursive: true }); }
}

test('real Node TAP with a failing todo, a passing todo and a bodiless test.todo reads as complete green', () => {
  const out = realTap([
    "test('ran', () => {});",
    "test('a known gap', { todo: 'the page prints two styles' }, () => { assert.equal(1, 2); });",
    "test('a closed gap', { todo: 'kept until the canvas decides' }, () => {});",
    "test.todo('a refusal not written yet');",
  ].join('\n'));
  assert.match(out, /^not ok 2 - a known gap # TODO the page prints two styles$/m, 'the shape run 49133015837 carried');
  assert.match(out, /^# fail 0$/m);
  assert.deepEqual(inspectTap(out), { state: 'green', code: 'complete_green', tests: 4, failed: 0 });
});

test('a real failure beside a todo is still an assertion failure', () => {
  const todoLine = /^not ok \d+ - gap # TODO later$/m.exec(realTap("test('gap', { todo: 'later' }, () => { assert.equal(1, 2); });"))[0].replace(/\d+/, 'N');
  assert.deepEqual(inspectTap(tap({ roots: ['not ok N - broken', todoLine], pass: 0, fail: 1, todo: 1 })),
    { state: 'failure', code: 'assertion_failure', tests: 2, failed: 1 });
});

test('a todo the summary counts but no top-level TODO line names is still not executed', () => {
  // Nested todos, or a summary that disagrees with the roots, stay unproven evidence.
  assert.equal(inspectTap(tap({ roots: ['ok N - ran', 'ok N - ran too'], pass: 1, todo: 1 })).code, 'tests_not_executed');
  assert.equal(inspectTap(tap({ roots: ['ok N - ran', 'ok N - gap # TODO later', 'ok N - gap two # TODO'], pass: 1, todo: 1 })).code, 'tap_incomplete');
  assert.equal(inspectTap(tap({ roots: ['ok N - ran', 'not ok N - gap # TODO later'], pass: 1, todo: 1 })).code, 'complete_green');
});

test('TODO inside a test name, not as the directive, does not excuse a failed root', () => {
  assert.equal(inspectTap(tap({ roots: ['ok N - ran', 'not ok N - the TODO list renders'], pass: 1, todo: 1 })).code, 'tap_incomplete');
});
