/** #10239: full-file pytest collection, advisory workflow, and truthful execution reports. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { collect, compare, pytestCollect } from '../../scripts/check-test-collection.mjs';
const files = ['backend/tests/test_a.py', 'tests/test_b.py', 'tests/nested/c_test.py'];
const tests = new Set([...files, 'tests/page.spec.ts']);

test('pytest directories and explicit paths credit Python files only', () => {
  assert.deepEqual([...pytestCollect('python -m pytest backend/tests/test_a.py tests/ --junitxml=out.xml', '.', tests)], files);
  assert.deepEqual([...pytestCollect('pytest .', 'tests', tests)], files.slice(1));
  assert.deepEqual([...pytestCollect('python3.11 -m pytest -q tests/', '.', tests)], files.slice(1));
  assert.equal(pytestCollect('echo pytest tests/', '.', tests), null);
  assert.deepEqual([...pytestCollect('pytest ../ tests/', '.', tests)], files.slice(1));
});

test('collection-only, node selectors and all selection options earn no full-file credit', () => {
  for (const flag of ['--collect-only', '--co', '-k selected', '-m selected', '--ignore=tests/test_b.py', '--deselect=x', '--lf', '--pyargs']) {
    assert.deepEqual([...pytestCollect(`python -m pytest tests/test_b.py tests/ ${flag}`, '.', tests)], [], flag);
  }
  assert.deepEqual([...pytestCollect('pytest tests/test_b.py::test_one', '.', tests)], []);
});

test('removing any file from a workflow makes coverage fail; directory runs work', () => {
  const root = mkdtempSync(join(tmpdir(), 'pytest-10239-'));
  try {
    mkdirSync(join(root, '.github/workflows'), { recursive: true });
    const workflow = '.github/workflows/unit.yml';
    const paths = [...files, workflow];
    const write = command => writeFileSync(join(root, workflow), `jobs:\n  unit:\n    steps:\n      - run: ${command}\n`);
    write('python -m pytest backend/tests/test_a.py tests/');
    assert.equal(compare(new Set(files), collect(root, paths).how, {}).unrun.length, 0);
    for (const omitted of files) {
      write(`python -m pytest ${files.filter(p => p !== omitted).join(' ')}`);
      assert.deepEqual(compare(new Set(files), collect(root, paths).how, {}).unrun, [omitted]);
    }
    write('python -m pytest tests/test_b.py --collect-only');
    assert.equal(collect(root, paths).how.size, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('advisory workflow runs eleven files and pins Python, dependencies and actions', () => {
  const workflow = readFileSync('.github/workflows/backend-pytest.yml', 'utf8');
  assert.match(workflow, /python-version: '3\.11\.16'/);
  assert.match(workflow, /--require-hashes -r requirements.txt -r requirements-dev-test.txt/);
  assert.match(workflow, /contents: read/);
  assert.doesNotMatch(workflow, /continue-on-error|workflow_dispatch|secrets\.|environment:|id-token:|deploy:/);
  for (const action of workflow.matchAll(/uses: (\S+)/g)) assert.match(action[1], /@[a-f0-9]{40}$/);
  const baseline = JSON.parse(readFileSync('scripts/baselines/test-collection.json', 'utf8'));
  assert.equal(Object.values(baseline.files).filter(v => v.startsWith('dev FastAPI')).length, 0);
});

test('stdlib audit regressions exercise positive, negative and incomplete execution evidence', () => {
  const result = spawnSync('python3', ['scripts/ci/backend_pytest_report_test.py'], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 5 tests/);
});
