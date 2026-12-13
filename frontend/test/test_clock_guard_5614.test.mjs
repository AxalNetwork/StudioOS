// D5614: fixture strings prove clock detection, exemptions, ratchets and shallow-base reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scanSource, entriesOf, parseAllowlist, countsOf, compareAllowlist, compareGrowth, needsBaseCheck, readMainAllowlist, readBaseAllowlist, scanTree, main as clockMain } from '../../scripts/check-test-clock.mjs';
const scan = (s) => scanSource(s, 'frontend/test/fixture.test.mjs');

test('date flags real reads with exact line numbers, including bare Date calls', () => {
  for (const expression of ['Date.now()', 'new Date()', 'Date()', 'Date(0)', 'new Date']) {
    assert.deepEqual(scan(`\nconst x = ${expression};`), [{ rule: 'date', path: 'frontend/test/fixture.test.mjs', line: 2 }]);
  }
  assert.deepEqual(scan('new Date(0); new Date(value); Date.parse("2026-01-01");'), []);
});

test('comments, strings, regexes and template text do not count as calls or timer mocks', () => {
  assert.deepEqual(scan('// Date.now()\n/* new Date() */\nconst x = "Date.now()"; const y = /new Date\\(\\)/; const z = `new Date()`;'), []);
  assert.equal(scan('const fixture = "mock.timers.enable({apis:[\'Date\']})"; Date.now();')[0].rule, 'date');
  assert.equal(scan('const x = `${Date.now()}`;')[0].rule, 'date');
});

test('actual mock.timers exemptions apply per API across multiline calls', () => {
  assert.deepEqual(scan("t.mock.timers.enable({\n apis: ['Date'], now: 0\n}); Date.now(); new Date();"), []);
  assert.deepEqual(scan("mock.timers.enable({apis:['setTimeout']}); await new Promise(r=>setTimeout(r,10));"), []);
  assert.equal(scan("mock.timers.enable({apis:['Date']}); await new Promise(r=>setTimeout(r,10));")[0].rule, 'sleep');
  assert.equal(scan("mock.timers.enable({apis:['setTimeout']}); Date.now();")[0].rule, 'date');
});

test('awaited fixed sleeps, promise timer aliases and constants are flagged; dynamic delays are not', () => {
  for (const src of ['await new Promise(r => setTimeout(r, 10));', 'const DELAY=10; await new Promise(r => setTimeout(r,DELAY));', "import {setTimeout as delay} from 'node:timers/promises'; await delay(5);", "import * as timers from 'node:timers/promises'; await timers.setTimeout(5);", 'await new Promise(r=>setTimeout(r,0));']) assert.equal(scan(src)[0].rule, 'sleep', src);
  assert.deepEqual(scan('await new Promise(r=>setTimeout(r, milliseconds)); setTimeout(callback, 10);'), []);
  assert.deepEqual(scan('await Promise.resolve(() => setTimeout(callback, 10));'), []);
  assert.deepEqual(scan('while (elapsed < deadline) { await new Promise(r=>setTimeout(r,10)); }'), []);
});

test('only the four exact same-line opt-out reasons pass; unknown reasons fail even with a ledger', () => {
  for (const reason of ['relative', 'deadline', 'unique-id', 'duration']) assert.deepEqual(scan(`Date.now(); // clock-ok: ${reason}`), []);
  assert.equal(scan('// clock-ok: relative\nDate.now();')[0].rule, 'date');
  const findings = scan('Date.now(); // clock-ok: anything');
  assert.ok(compareAllowlist(findings, entriesOf(findings)).some((p) => p.includes('[opt-out]')));
});

test('new offenders, clean entries and missing-file entries fail; a matching entry passes', () => {
  const findings = scan('Date.now();');
  assert.match(compareAllowlist(findings, [])[0], /fixture\.test\.mjs:1 \[date\]/);
  assert.deepEqual(compareAllowlist(findings, ['date frontend/test/fixture.test.mjs 1']), []);
  assert.match(compareAllowlist([], ['date frontend/test/fixture.test.mjs 1'])[0], /stale or missing-file/);
  assert.match(compareAllowlist([], ['sleep frontend/test/gone.test.mjs 1'])[0], /gone\.test\.mjs/);
});

test('allowlist is sorted and unique; growth fails, shrink passes', () => {
  const first = 'date frontend/test/a.test.mjs 1';const second = 'sleep frontend/test/b.test.mjs 2';
  assert.deepEqual(parseAllowlist(`${first}\n${second}\n`), [first, second]);
  for (const text of [`${second}\n${first}`, `${first}\n${first}`, 'wrong path', 'date frontend/test/a.test.mjs', 'date frontend/test/a.test.mjs 0', 'date frontend/test/a.test.mjs 1\ndate frontend/test/a.test.mjs 2']) assert.throws(() => parseAllowlist(text), text);
  assert.equal(compareGrowth([first, second], [first]).length, 1);
  assert.deepEqual(compareGrowth([first], [first, second]), []);
});

test('PR and merge_group both compare main; only main pushes are exempt', () => {
  for (const flags of [{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }, { CI: 'false', GITHUB_ACTIONS: 'true' }]) {
    for (const GITHUB_EVENT_NAME of ['pull_request', 'merge_group', 'workflow_dispatch']) assert.equal(needsBaseCheck({ ...flags, GITHUB_EVENT_NAME, GITHUB_REF: 'refs/heads/main' }), true);
    assert.equal(needsBaseCheck({ ...flags, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }), false);
  }
  assert.equal(needsBaseCheck({ CI: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }), false);
  assert.equal(needsBaseCheck({ CI: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/other' }), true);
  assert.equal(needsBaseCheck({}), false);
});

test('a shallow checkout fetches main; a missing main list fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'clock-base-'));
  const git = (cwd, args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' });assert.equal(r.status, 0, r.stderr);return r.stdout; };
  try {
    const seed = join(root, 'seed');const remote = join(root, 'remote.git');const checkout = join(root, 'checkout');
    mkdirSync(seed);git(root, ['init', '--bare', '--initial-branch=main', remote]);git(seed, ['init', '--initial-branch=main']);
    mkdirSync(join(seed, 'scripts'));writeFileSync(join(seed, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\n');
    mkdirSync(join(seed, 'frontend/test'), { recursive: true });writeFileSync(join(seed, 'frontend/test/a.test.mjs'), 'Date.now();');
    writeFileSync(join(seed, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(['test:frontend','test:worker','test:meeting-bot','test:retention'].map((key) => [key, "node --test 'frontend/test/*.test.mjs'"])) }));
    git(seed, ['add', '.']);
    const commit = () => git(seed, ['-c','user.name=Clock Fixture','-c','user.email=clock@example.invalid','commit','-m','fixture']);
    commit();git(seed, ['remote','add','origin',remote]);git(seed, ['push','origin','main']);
    git(root, ['clone','--depth=1',`file://${remote}`,checkout]);
    assert.equal(git(checkout, ['rev-parse','--is-shallow-repository']).trim(), 'true');
    assert.deepEqual(readMainAllowlist(checkout), ['date frontend/test/a.test.mjs 1']);
    for (const event of ['pull_request', 'merge_group']) {
      assert.equal(clockMain(checkout, { CI: 'true', GITHUB_EVENT_NAME: event }), 0);
      assert.equal(clockMain(checkout, { CI: 'false', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: event }), 0);
    }
    writeFileSync(join(checkout, 'frontend/test/b.test.mjs'), 'Date.now();');
    writeFileSync(join(checkout, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\ndate frontend/test/b.test.mjs 1\n');
    for (const event of ['pull_request', 'merge_group']) {
      assert.equal(clockMain(checkout, { CI: 'true', GITHUB_EVENT_NAME: event }), 1);
      assert.equal(clockMain(checkout, { CI: 'false', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: event }), 1);
    }
    rmSync(join(checkout, 'frontend/test/b.test.mjs'));
    writeFileSync(join(checkout, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\n');
    git(seed, ['rm','scripts/test-clock-allowlist.txt']);commit();git(seed, ['push','origin','main']);
    assert.throws(() => readMainAllowlist(checkout), /cannot read origin\/main allowlist/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


// #8779: main removes a line after a pull request's merge commit was built. The tree still holds it, the fresh main
// does not, and growth was measured against main: every in-flight run failed on a line it never added.
test('growth is measured against the tree\'s own base, so main shrinking under a pull request is not growth', () => {
  const root = mkdtempSync(join(tmpdir(), 'clock-race-'));
  const git = (cwd, args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' });assert.equal(r.status, 0, r.stderr);return r.stdout; };
  const id = ['-c', 'user.name=Clock Fixture', '-c', 'user.email=clock@example.invalid'];
  try {
    const seed = join(root, 'seed');const remote = join(root, 'remote.git');const checkout = join(root, 'checkout');
    mkdirSync(seed);git(root, ['init', '--bare', '--initial-branch=main', remote]);git(seed, ['init', '--initial-branch=main']);
    mkdirSync(join(seed, 'scripts'));mkdirSync(join(seed, 'frontend/test'), { recursive: true });
    writeFileSync(join(seed, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(['test:frontend','test:worker','test:meeting-bot','test:retention'].map((key) => [key, "node --test 'frontend/test/*.test.mjs'"])) }));
    writeFileSync(join(seed, 'frontend/test/a.test.mjs'), 'Date.now();');writeFileSync(join(seed, 'frontend/test/b.test.mjs'), 'Date.now();');
    writeFileSync(join(seed, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\ndate frontend/test/b.test.mjs 1\n');
    git(seed, ['add', '.']);git(seed, [...id, 'commit', '-m', 'base']);const base = git(seed, ['rev-parse', 'HEAD']).trim();
    // The pull request: a change of its own, built on the base.
    git(seed, ['checkout', '-b', 'pr']);writeFileSync(join(seed, 'README.md'), 'pr\n');git(seed, ['add', '.']);git(seed, [...id, 'commit', '-m', 'pr']);
    // GitHub's merge commit for the run: base first, the pull request second.
    git(seed, ['checkout', '-b', 'merge', base]);git(seed, [...id, 'merge', '--no-ff', '--no-edit', 'pr']);
    // Main moves on: b's clock read is fixed and its line removed.
    git(seed, ['checkout', 'main']);writeFileSync(join(seed, 'frontend/test/b.test.mjs'), 'export {};');
    writeFileSync(join(seed, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\n');git(seed, ['add', '.']);git(seed, [...id, 'commit', '-m', 'shrink']);
    git(seed, ['remote', 'add', 'origin', remote]);git(seed, ['push', 'origin', 'main', 'merge', 'pr']);
    git(root, ['clone', '--depth=1', '--branch=merge', `file://${remote}`, checkout]);
    // Measured against main the run fails; against its own base it passes.
    assert.deepEqual(compareGrowth(parseAllowlist(git(checkout, ['show', 'HEAD:scripts/test-clock-allowlist.txt'])), readMainAllowlist(checkout)),
      ['allowlist growth is forbidden: date frontend/test/b.test.mjs 1']);
    assert.equal(readBaseAllowlist(checkout, { GITHUB_EVENT_NAME: 'pull_request' }).base, base);
    assert.equal(clockMain(checkout, { CI: 'true', GITHUB_EVENT_NAME: 'pull_request' }), 0);
    // A line the pull request adds is still growth.
    writeFileSync(join(checkout, 'frontend/test/c.test.mjs'), 'Date.now();');
    writeFileSync(join(checkout, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\ndate frontend/test/b.test.mjs 1\ndate frontend/test/c.test.mjs 1\n');
    assert.equal(clockMain(checkout, { CI: 'true', GITHUB_EVENT_NAME: 'pull_request' }), 1);
    // D10236: a second read in a listed file, with the count raised to match, is growth against the base.
    rmSync(join(checkout, 'frontend/test/c.test.mjs'));
    writeFileSync(join(checkout, 'frontend/test/a.test.mjs'), 'Date.now();\nDate.now();');
    writeFileSync(join(checkout, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 2\ndate frontend/test/b.test.mjs 1\n');
    assert.equal(clockMain(checkout, { CI: 'true', GITHUB_EVENT_NAME: 'pull_request' }), 1);
    // ... and without raising the count it fails on the tree alone, outside CI.
    writeFileSync(join(checkout, 'scripts/test-clock-allowlist.txt'), 'date frontend/test/a.test.mjs 1\ndate frontend/test/b.test.mjs 1\n');
    assert.equal(clockMain(checkout, {}), 1);
    // Only pull-request and queue runs have a base of their own; any other event is measured against main.
    assert.equal(readBaseAllowlist(checkout, { GITHUB_EVENT_NAME: 'workflow_dispatch' }), null);
    // A single-parent pull request checkout (its head, not GitHub's merge) has no base to trust: main is used.
    const head = join(root, 'head');git(root, ['clone', '--depth=1', '--branch=pr', `file://${remote}`, head]);
    assert.equal(readBaseAllowlist(head, { GITHUB_EVENT_NAME: 'pull_request' }), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('adjacent CommonJS, JSX and typed module helpers are scanned with the suite', () => {
  const root = mkdtempSync(join(tmpdir(), 'clock-helper-'));
  try {
    mkdirSync(join(root, 'frontend/test'), { recursive: true });
    writeFileSync(join(root, 'frontend/test/a.test.mjs'), 'export {};');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(['test:frontend','test:worker','test:meeting-bot','test:retention'].map((key) => [key, "node --test 'frontend/test/*.test.mjs'"])) }));
    const helpers = {
      '_clock.cjs': 'module.exports = Date.now();',
      '_view.jsx': 'export default () => <span>{Date.now()}</span>;',
      '_module.mts': 'export const stamp: number = Date.now();',
      '_common.cts': 'const stamp: number = Date.now(); module.exports = stamp;',
    };
    for (const [file, source] of Object.entries(helpers)) writeFileSync(join(root, 'frontend/test', file), source);
    assert.deepEqual(entriesOf(scanTree(root)), Object.keys(helpers).map((file) => `date frontend/test/${file} 1`).sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// D10236: the count each entry permits. Before it, the key was `rule path` alone, so a listed file could gain any number
// of new reads and the guard stayed green.
test('a listed file may hold only its permitted count: more fails, fewer asks to lower it, moving a read passes', () => {
  const at = (...lines) => lines.map((line) => ({ rule: 'date', path: 'frontend/test/a.test.mjs', line }));
  const one = ['date frontend/test/a.test.mjs 1'];
  const more = compareAllowlist(at(3, 9), one);
  assert.equal(more.length, 1);
  assert.match(more[0], /frontend\/test\/a\.test\.mjs \[date\] 2 found, 1 permitted \(lines 3, 9\)/);
  assert.deepEqual(compareAllowlist(at(3), one), []);
  assert.deepEqual(compareAllowlist(at(40), one), [], 'a moved read is the same read');
  assert.match(compareAllowlist([], one)[0], /stale or missing-file allowlist entry: date frontend\/test\/a\.test\.mjs 1/);
  const fewer = compareAllowlist(at(1, 2), ['date frontend/test/a.test.mjs 3']);
  assert.equal(fewer.length, 1);
  assert.match(fewer[0], /2 found, 3 permitted: lower the count to 2/);
  // The count is per rule: a first sleep in a file listed only for date is still new.
  assert.match(compareAllowlist([...at(1), { rule: 'sleep', path: 'frontend/test/a.test.mjs', line: 5 }], one)[0], /a\.test\.mjs:5 \[sleep\] new real-clock dependency/);
});

test('the scan writes one counted line per rule and file, and its counts add up to the findings', () => {
  const findings = [...scanSource('Date.now();\nnew Date();\nawait new Promise(r => setTimeout(r, 5));', 'frontend/test/b.test.mjs'), ...scanSource('Date.now();', 'frontend/test/a.test.mjs')];
  const entries = entriesOf(findings);
  assert.deepEqual(entries, ['date frontend/test/a.test.mjs 1', 'date frontend/test/b.test.mjs 2', 'sleep frontend/test/b.test.mjs 1']);
  assert.deepEqual(parseAllowlist(entries.join('\n')), entries);
  assert.deepEqual(compareAllowlist(findings, entries), []);
  assert.equal([...countsOf(entries).values()].reduce((a, b) => a + b, 0), findings.length);
});

test('a higher count than the base is growth; a lower or equal one is not; a pre-D10236 base counts only new keys', () => {
  assert.deepEqual(compareGrowth(['date a 2'], ['date a 1']), ['allowlist growth is forbidden: date a 1 -> 2']);
  assert.deepEqual(compareGrowth(['date a 1'], ['date a 2']), []);
  assert.deepEqual(compareGrowth(['date a 1'], ['date a 1']), []);
  // The first run after this change compares against a base list without counts: no count was recorded to grow from.
  const legacyBase = parseAllowlist('date a\nsleep b\n', { legacy: true });
  assert.deepEqual(compareGrowth(['date a 5', 'sleep b 1'], legacyBase), []);
  assert.deepEqual(compareGrowth(['date a 1', 'date c 1'], legacyBase), ['allowlist growth is forbidden: date c 1']);
});

test('the committed allowlist matches the tree: every count equals the reads the scan finds', () => {
  const root = join(import.meta.dirname, '../..');
  const allowed = parseAllowlist(readFileSync(join(root, 'scripts/test-clock-allowlist.txt'), 'utf8'));
  const findings = scanTree(root).filter((f) => f.rule !== 'opt-out');
  assert.deepEqual(compareAllowlist(findings, allowed), []);
  assert.equal([...countsOf(allowed).values()].reduce((a, b) => a + b, 0), findings.length);
});

// D10236 adversarial: each case tries to slip a new real-clock read past the per-file count, or to make the count
// fire on something that is not a read.
function clockRepo(files, allowlist) {
  const root = mkdtempSync(join(tmpdir(), 'clock-count-'));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'frontend/test'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(['test:frontend', 'test:worker', 'test:meeting-bot', 'test:retention'].map((key) => [key, "node --test 'frontend/test/*.test.mjs'"])) }));
  writeFileSync(join(root, 'scripts/test-clock-allowlist.txt'), allowlist);
  for (const [name, src] of Object.entries(files)) writeFileSync(join(root, 'frontend/test', name), src);
  return root;
}
function runClock(files, allowlist) {
  const root = clockRepo(files, allowlist);
  const errors = [];
  const { error, log } = console;
  console.error = (line) => errors.push(String(line));
  console.log = () => {};
  try { return { code: clockMain(root, {}), errors }; } finally { console.error = error; console.log = log; rmSync(root, { recursive: true, force: true }); }
}
const LISTED = 'date frontend/test/a.test.mjs 1\n';

test('D10236 adversarial: a second read on the same line as a listed one is counted, not folded into it', () => {
  assert.equal(scan('const d = Date.now() - Date.now();').length, 2);
  const r = runClock({ 'a.test.mjs': 'const d = Date.now() - Date.now();\n' }, LISTED);
  assert.equal(r.code, 1);
  assert.match(r.errors.join('\n'), /a\.test\.mjs \[date\] 2 found, 1 permitted \(lines 1, 1\)/);
});

test('D10236 adversarial: a new read hidden among other forms in a listed file fails end to end', () => {
  for (const extra of ['new Date()', 'Date()', 'new Date', '`${Date.now()}`', '(() => Date.now())()', 'globalThis.x ?? Date.now()']) {
    const r = runClock({ 'a.test.mjs': `Date.now();\nconst later = ${extra};\n` }, LISTED);
    assert.equal(r.code, 1, extra);
    assert.match(r.errors.join('\n'), /2 found, 1 permitted \(lines 1, 2\)/, extra);
  }
});

test('D10236 adversarial: a read moved from one listed file to another fails, though the total is unchanged', () => {
  const allowlist = 'date frontend/test/a.test.mjs 2\ndate frontend/test/b.test.mjs 1\n';
  assert.equal(runClock({ 'a.test.mjs': 'Date.now();\nDate.now();\n', 'b.test.mjs': 'Date.now();\n' }, allowlist).code, 0, 'control');
  const r = runClock({ 'a.test.mjs': 'Date.now();\n', 'b.test.mjs': 'Date.now();\nDate.now();\n' }, allowlist);
  assert.equal(r.code, 1);
  assert.match(r.errors.join('\n'), /b\.test\.mjs \[date\] 2 found, 1 permitted/);
  assert.match(r.errors.join('\n'), /a\.test\.mjs \[date\] 1 found, 2 permitted: lower the count to 1/);
});

test('D10236 adversarial: a raised count cannot cover a new read, because the count must equal the reads', () => {
  // Padding the count ahead of time is itself a failure, so there is never headroom to add a read into.
  const padded = runClock({ 'a.test.mjs': 'Date.now();\n' }, 'date frontend/test/a.test.mjs 3\n');
  assert.equal(padded.code, 1);
  assert.match(padded.errors.join('\n'), /1 found, 3 permitted: lower the count to 1/);
  // Raising it with the read passes the tree check, and growth against the base catches it.
  assert.deepEqual(compareGrowth(['date frontend/test/a.test.mjs 2'], ['date frontend/test/a.test.mjs 1']), ['allowlist growth is forbidden: date frontend/test/a.test.mjs 1 -> 2']);
});

test('D10236 adversarial: no false positive from mentions, other dates or a read replaced in place', () => {
  const quiet = [
    '// Date.now() in a comment\n/* new Date() */\n',
    'const s = "Date.now()"; const t = `new Date()`; const re = /Date\\.now\\(\\)/;\n',
    'new Date(0); new Date(ms); Date.parse("2026-01-01"); Date.UTC(2026, 0, 1);\n',
    'const label = "Date.now() and new Date()";\n',
  ];
  for (const extra of quiet) assert.equal(runClock({ 'a.test.mjs': `Date.now();\n${extra}` }, LISTED).code, 0, extra);
  // The count is the number of reads, not where they are: replacing one read by another on a new line passes.
  assert.equal(runClock({ 'a.test.mjs': '\n\nconst start = new Date();\n' }, LISTED).code, 0);
});

test('D10236 adversarial: malformed counts fail closed instead of reading as unlimited', () => {
  for (const line of ['date frontend/test/a.test.mjs 0', 'date frontend/test/a.test.mjs 01', 'date frontend/test/a.test.mjs -1', 'date frontend/test/a.test.mjs 1.5', 'date frontend/test/a.test.mjs one', 'date frontend/test/a.test.mjs', 'date frontend/test/a.test.mjs 1 ', 'date frontend/test/a.test.mjs 1 2']) {
    assert.throws(() => parseAllowlist(`${line}\n`), /invalid allowlist entry/, JSON.stringify(line));
  }
  assert.throws(() => parseAllowlist('date frontend/test/a.test.mjs 1\ndate frontend/test/a.test.mjs 9\n'), /sorted with no duplicates/, 'a second count for the same key');
  assert.deepEqual(parseAllowlist('date frontend/test/a.test.mjs 1\r\n'), ['date frontend/test/a.test.mjs 1'], 'CRLF is read');
  // A pre-D10236 line is accepted only from a base or main list, never in the tree's own list.
  assert.throws(() => parseAllowlist('date frontend/test/a.test.mjs\n'), /invalid allowlist entry/);
  assert.throws(() => runClock({ 'a.test.mjs': 'Date.now();\n' }, 'date frontend/test/a.test.mjs\n'), /invalid allowlist entry/);
});
