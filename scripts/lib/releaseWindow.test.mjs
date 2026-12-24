/**
 * D10275 (#10275): the live interval — which commit production serves and which migrations it still waits for, read
 * from recorded evidence only — and the report command that never fails a release and never calls the unreadable
 * passed. Synthetic evidence; the command's rehearsal itself is replaced by a stub. The rehearsal of a real interval
 * is in `scripts/release-window-rehearsal.test.mjs`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAN_JSON_MARK } from './migrationPlan.mjs';
import { HEALTHY, appliedInProduction, intervalChanges, liveInterval, renderLiveWindow, unhealthyAnswers } from './releaseWindow.mjs';

const LIVE = '11111111-1111-4111-8111-111111111111';
const OLDER = '22222222-2222-4222-8222-222222222222';
const COMMIT = 'c'.repeat(40);
const FILES = Array.from({ length: 13 }, (_, i) => `2026121${Math.floor(i / 10)}0${i % 10}00_10275_fixture_${i}.sql`);
const deployment = (id, created_on, percentage = 100) => ({ created_on, versions: [{ version_id: id, percentage }] });
const deployments = (...ids) => ids.map((id, i) => deployment(id, `2026-12-1${i}T00:00:00Z`));
const plan = (pending, { skip = ['001_first.sql'], rows = null, prose = '' } = {}) => {
  const all = rows ?? [...skip.map((file) => ({ action: 'skip', file, checksum: 'x' })), ...pending.map((file) => ({ action: 'apply', file, checksum: 'x', prediction: 'apply' }))];
  return `${prose}\n${PLAN_JSON_MARK}${JSON.stringify({ version: 1, candidate: null, database: 'fixture', generatedAt: '2026-12-11T00:00:00.000Z', schemaRead: true, rowCount: all.length, rows: all })}\n\n[migrate-d1] Plan:\n`;
};
const klass = (over = {}) => ({ deployedCommit: COMMIT, liveDeploymentVersions: [{ id: LIVE, percentage: 100 }], ...over });
const evidence = (over = {}) => ({ deployments: deployments(OLDER, LIVE), planLog: plan(FILES), rollbackClass: klass(), ...over });

test('the live version\'s commit and the thirteen pending files come back, in order', () => {
  assert.deepEqual(liveInterval(evidence()), { status: 'known', version: LIVE, commit: COMMIT, pending: FILES, notes: [] });
  assert.deepEqual(liveInterval(evidence({ planLog: plan([]) })).pending, [], 'a release with nothing pending is known, and empty');
});

test('missing, malformed or mismatched evidence is unknown, and says which part', () => {
  const why = (over) => { const i = liveInterval(evidence(over)); assert.equal(i.status, 'unknown'); assert.ok(!('pending' in i) && !('commit' in i)); return i.reasons.join(' | '); };
  assert.equal(liveInterval().status, 'unknown');
  for (const bad of [null, [], {}, 'x']) assert.match(why({ deployments: bad }), /live Worker version was not recorded/);
  assert.match(why({ deployments: [{ created_on: '2026-12-11T00:00:00Z', versions: [{ version_id: LIVE, percentage: 90 }, { version_id: OLDER, percentage: 10 }] }] }), /splits traffic/);
  assert.match(why({ rollbackClass: null }), /commit was read for another version, or not at all/);
  assert.match(why({ rollbackClass: klass({ liveDeploymentVersions: [{ id: OLDER }] }) }), /another version/);
  assert.match(why({ rollbackClass: klass({ deployedCommit: null }) }), /does not name the commit/);
  assert.match(why({ rollbackClass: klass({ deployedCommit: 'c'.repeat(12) }) }), /does not name the commit/);
  for (const bad of [null, '', 'a crash', plan(FILES).slice(0, 300), `[migrate-d1] Plan:\n  apply ${FILES[0]}\n`]) assert.match(why({ planLog: bad }), /plan was not recorded or could not be read/);
  assert.match(why({ planLog: plan([], { rows: [{ action: 'mark', file: FILES[0], checksum: 'x' }] }) }), /marks a file applied/);
  assert.match(why({ planLog: plan(FILES, { prose: 'A live run in apply mode would REFUSE' }) }), /plan was not recorded or could not be read/);
});

test('what the plan predicts differently from a plain apply is noted, not hidden', () => {
  const rows = [['adopt', FILES[0]], ['fail', FILES[1]], ['unknown', FILES[2]]].map(([prediction, file]) => ({ action: 'apply', file, checksum: 'x', prediction }));
  const i = liveInterval(evidence({ planLog: plan([], { rows }) }));
  assert.equal(i.status, 'known');
  assert.equal(i.notes.length, 3);
  for (const n of [0, 1, 2]) assert.ok(i.notes[n].endsWith(FILES[n]), i.notes[n]);
});

test('a changed live version, a changed plan and a second read that fails each make the rehearsal stale', () => {
  const before = liveInterval(evidence());
  const again = (over = {}) => intervalChanges(before, { deployments: evidence().deployments, planLog: evidence().planLog, ...over });
  assert.deepEqual(again(), []);
  assert.deepEqual(again({ deployments: deployments(LIVE, OLDER) }), ['the live Worker version changed']);
  assert.deepEqual(again({ planLog: plan(FILES.slice(1)) }), ['the pending migrations changed']);
  assert.deepEqual(again({ planLog: plan([...FILES].reverse()) }), ['the pending migrations changed'], 'the order is part of the plan');
  assert.deepEqual(intervalChanges(before), ['the live Worker version could not be read again', 'the migration plan could not be read again']);
});

test('production\'s applied files are everything but the plan\'s pending ones, ahead of the live commit or behind it', () => {
  const f = (name, sql = 'x') => ({ name, sql });
  const base = [f('001_a.sql', 'as the live commit has it'), f('002_b.sql')];
  const candidate = [f('001_a.sql', 'edited since'), f('002_b.sql'), f('202612010000_1_c.sql'), f('202612020000_1_d.sql')];
  const names = (pending) => appliedInProduction(base, candidate, pending).map((x) => x.name);
  assert.deepEqual(names(['202612010000_1_c.sql', '202612020000_1_d.sql']), ['001_a.sql', '002_b.sql']);
  assert.deepEqual(names(['202612020000_1_d.sql']), ['001_a.sql', '002_b.sql', '202612010000_1_c.sql'], 'a release migrated and then failed to publish');
  assert.deepEqual(names(['002_b.sql', '202612010000_1_c.sql', '202612020000_1_d.sql']), ['001_a.sql'], 'a file the live commit has and production never applied');
  assert.equal(appliedInProduction(base, candidate, [])[0].sql, 'as the live commit has it');
});

// The command, in a copy of its own files, with the rehearsal and git replaced: what it records, and that it exits 0.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
function command(t, { report = null, exit = 0, gitExit = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'live-window-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bin'));
  cpSync(join(ROOT, 'scripts/lib'), join(dir, 'scripts/lib'), { recursive: true });
  // The adoption rule (lib/migrationAdopt.mjs) reads statements with the splitter one folder up.
  cpSync(join(ROOT, 'scripts/dr-drill-split.mjs'), join(dir, 'scripts/dr-drill-split.mjs'));
  cpSync(join(ROOT, 'scripts/release-window-live.mjs'), join(dir, 'scripts/release-window-live.mjs'));
  writeFileSync(join(dir, 'scripts/release-window-rehearsal.mjs'), `
    import { writeFileSync } from 'node:fs'; import { join } from 'node:path';
    const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
    writeFileSync(${JSON.stringify(join(dir, 'called.json'))}, JSON.stringify({ argv: process.argv.slice(2), env: Object.keys(process.env).sort() }));
    const report = ${JSON.stringify(report)};
    if (report) writeFileSync(join(arg('--out'), 'release-window.json'), JSON.stringify({ base_sha: arg('--base'), ...report }));
    process.exit(${exit});`);
  writeFileSync(join(dir, 'bin/git'), `#!/bin/sh\nexit ${gitExit}\n`, { mode: 0o755 });
  const ev = join(dir, 'evidence');
  mkdirSync(ev);
  const put = (name, v) => writeFileSync(join(ev, name), typeof v === 'string' ? v : JSON.stringify(v));
  put('previous-deployments.json', evidence().deployments); put('migration-plan.log', evidence().planLog); put('rollback-class.json', evidence().rollbackClass);
  const run = (what) => {
    const r = spawnSync(process.execPath, [join(dir, 'scripts/release-window-live.mjs'), what, ev], { encoding: 'utf8',
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GITHUB_SHA: 'a'.repeat(40), GITHUB_STEP_SUMMARY: join(dir, 'summary'), CLOUDFLARE_API_TOKEN: 'synthetic' } });
    assert.equal(r.status, 0, `${what} exits 0 whatever it found: ${r.stderr}`);
    return JSON.parse(readFileSync(join(ev, 'live-window/live-window.json'), 'utf8'));
  };
  const called = () => (existsSync(join(dir, 'called.json')) ? JSON.parse(readFileSync(join(dir, 'called.json'), 'utf8')) : null);
  return { ev, run, put, called, summary: () => readFileSync(join(dir, 'summary'), 'utf8') };
}
const PASS = { verdict: 'pass', first_failure: null, notes: ['synthetic note'] };

test('the command rehearses the live commit with the plan\'s own files, and hands on no credential', (t) => {
  const c = command(t, { report: PASS });
  const r = c.run('rehearse');
  assert.equal(r.verdict, 'pass');
  const { argv, env } = c.called();
  assert.equal(argv[argv.indexOf('--base') + 1], COMMIT);
  assert.deepEqual(JSON.parse(readFileSync(argv[argv.indexOf('--pending') + 1], 'utf8')), FILES);
  for (const name of ['CLOUDFLARE_API_TOKEN', 'GITHUB_STEP_SUMMARY']) assert.ok(!env.includes(name), `${name} reached the rehearsal`);
  assert.match(c.summary(), /\*\*PASS\*\*[\s\S]*\| 13 \|[\s\S]*synthetic note[\s\S]*Not yet read again/);
});

test('a failed rehearsal is a failure; one that crashed, or answered for another base, is unknown and never passed', (t) => {
  const failed = command(t, { report: { verdict: 'fail', first_failure: { step: '3', reason: 'the base Worker answers differently' } }, exit: 1 }).run('rehearse');
  assert.deepEqual([failed.verdict, failed.reasons], ['fail', ['step 3: the base Worker answers differently']]);
  for (const o of [{ exit: 1 }, { exit: 0 }, { report: PASS, exit: 1 }, { report: { ...PASS, base_sha: 'd'.repeat(40) } }, { report: { verdict: 'fail' }, exit: 0 }]) {
    assert.deepEqual(command(t, o).run('rehearse').reasons, ['the rehearsal did not finish'], JSON.stringify(o));
  }
  const c = command(t, { report: PASS, gitExit: 1 });
  assert.deepEqual([c.run('rehearse').verdict, c.called()], ['unknown', null], 'a live commit that cannot be fetched is not rehearsed');
  const none = command(t, { report: PASS });
  none.put('migration-plan.log', 'a crash');
  assert.deepEqual([none.run('rehearse').verdict, none.called()], ['unknown', null]);
  assert.match(none.summary(), /\*\*UNKNOWN\*\*/);
});

test('the final admission confirms the report, marks it stale, or leaves an unknown one unknown', (t) => {
  const c = command(t, { report: PASS });
  assert.deepEqual([c.run('recheck').verdict, c.called()], ['unknown', null], 'nothing was rehearsed');
  const crashed = command(t, { exit: 1 });
  crashed.run('rehearse');
  const still = crashed.run('recheck');
  assert.deepEqual([still.verdict, still.reasons], ['unknown', ['the rehearsal did not finish']], 'nothing that never ran becomes stale');
  c.run('rehearse');
  const missing = c.run('recheck');
  assert.deepEqual([missing.verdict, missing.rehearsed_verdict], ['stale', 'pass'], 'no second read');
  c.run('rehearse');
  c.put('final-deployments.json', evidence().deployments); c.put('final-migration-plan.log', evidence().planLog);
  assert.deepEqual([c.run('recheck').verdict, c.run('recheck').rechecked], ['pass', true]);
  c.put('final-migration-plan.log', plan(FILES.slice(1)));
  const stale = c.run('recheck');
  assert.deepEqual([stale.verdict, stale.reasons], ['stale', ['the pending migrations changed']]);
  assert.match(renderLiveWindow(stale), /\*\*STALE\*\* \(was PASS when rehearsed\)/);
});

// The deploy workflow is a protected path the owner lands (T2). Skipped by name until that edit is on this branch.
const deploy = readFileSync(join(ROOT, '.github/workflows/cloudflare-worker-deploy.yml'), 'utf8');
test('the deploy rehearses the recorded live interval before any migration, reads it again, and cannot be held by it',
  { skip: deploy.includes('release-window-live.mjs') ? false : 'the workflow edit is the owner\'s to land (T2, #10275)' }, () => {
    const steps = deploy.split(/^      - (?=name: |uses: |run: )/m);
    const at = (name) => { const i = steps.findIndex((s) => s.startsWith(`name: ${name}\n`)); assert.ok(i > 0, name); return i; };
    const order = ['Record migration plan and previous Worker version', 'Record the release rollback class', 'Rehearse the live release window',
      'Confirm the live release window still stands', 'Confirm the candidate still owns the production release', 'Apply pending D1 migrations'].map(at);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'recorded, rehearsed, read again, admitted, then migrated');
    const [rehearsal, recheck] = [steps[order[2]], steps[order[3]]];
    for (const step of [rehearsal, recheck]) { assert.match(step, /^        continue-on-error: true$/m); assert.match(step, /^        timeout-minutes: \d+$/m); }
    assert.match(rehearsal, /release-window-live\.mjs rehearse "\$RUNNER_TEMP\/release-evidence"/);
    assert.ok(!rehearsal.includes('secrets.'), 'the rehearsal runs the live commit\'s code and holds no credential');
    assert.match(recheck, /migrate-d1\.mjs --remote --dry-run/);
    assert.match(recheck, /release-window-live\.mjs recheck/);
  });

test('an answer set is judged against every probe: a wrong answer and a missing one are both named (D10469)', () => {
  assert.ok(Object.isFrozen(HEALTHY));
  const right = { 'sign-in': { status: 200 }, 'sign-in:me': { status: 200, id: 1 }, 'entitlement:paid': { status: 200, passed_gate: true },
    'entitlement:free': { status: 402 }, 'grant:member': { status: 200, name: 'x' }, 'grant:outsider': { status: 403 }, 'list:projects': { status: 200, rows: ['x'] },
    'asset:hashed': { status: 200 }, 'asset:missing': { status: 404 } };
  assert.deepEqual(unhealthyAnswers(right), []);
  const { 'grant:member': gone, ...rest } = right;
  assert.deepEqual(unhealthyAnswers({ ...rest, 'grant:outsider': { status: 200 } }),
    [{ probe: 'grant:member', reason: 'missing', answer: null }, { probe: 'grant:outsider', reason: 'unhealthy', answer: { status: 200 } }]);
  assert.deepEqual(unhealthyAnswers({ ...right, 'new:probe': { status: 200 } }), [{ probe: 'new:probe', reason: 'unlisted', answer: { status: 200 } }]);
  assert.deepEqual(unhealthyAnswers(null).map((u) => u.reason), Object.keys(HEALTHY).map(() => 'missing'));
});
