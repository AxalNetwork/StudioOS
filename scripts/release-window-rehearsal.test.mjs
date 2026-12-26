// D8532 (#8532): the release-window rehearsal, run against fixture migrations
// on top of this checkout's own schema and Worker. The base and the candidate
// are both this tree here; a fixture file is the candidate's only pending
// migration. The base database is built and seeded once (`prepareBase`) and
// every case starts from a copy.
//
//   node --test scripts/release-window-rehearsal.test.mjs
//
// Not in `test:retention` (scripts/lib/*.test.mjs): it builds the whole schema and boots the
// Worker about twenty times, so it runs in the release-rehearsal workflow, on the pull requests
// whose paths can change its answer.
//
// Mutation checked (D8532.md lists each): every assertion below goes red when
// the step it guards is switched off in lib/releaseWindow.mjs.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { checksum, listMigrationFiles } from './lib/migrationPlan.mjs';
import { HEALTHY, durableObjectTags, forwardFixesOf, prepareBase, rehearse, renderReport, rollbackMisreads, runProbe } from './lib/releaseWindow.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKER = join(ROOT, 'cloudflare-worker');
const SQL = join(WORKER, 'sql');
let scratch;
let base;
let repoFiles;
let caseNo = 0;

before(() => {
  scratch = mkdtempSync(join(tmpdir(), 'release-window-test-'));
  repoFiles = listMigrationFiles(join(SQL, 'migrations'));
  base = prepareBase({ workDir: scratch, baseSqlDir: SQL, baseWorker: WORKER });
  assert.ok(base.ok, base.error);
});
after(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

/** One rehearsal whose candidate is this tree plus `fixtures` (`{ name, sql }`), forward fixes in `extra`. */
function rehearseWith(fixtures, extra = {}, opts = {}) {
  const dir = mkdtempSync(join(scratch, `case-${++caseNo}-`));
  for (const [path, sql] of Object.entries(extra)) writeFileSync(join(dir, path), sql);
  const candidateFiles = [...repoFiles, ...fixtures.map((f) => ({ ...f, path: null, checksum: checksum(f.sql) }))];
  try {
    return rehearse({
      workDir: dir, preparedBase: base, baseSha: 'base-fixture', candidateSha: 'candidate-fixture',
      baseSqlDir: SQL, baseWorker: WORKER, candidateWorker: WORKER, candidateRoot: dir, candidateFiles, ...opts,
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** A candidate Worker tree that is this one, except that GET /api/funds always answers 500. */
function brokenFundsWorker() {
  const dir = mkdtempSync(join(scratch, 'worker-'));
  const real = (path) => JSON.stringify(pathToFileURL(join(WORKER, path)).href);
  mkdirSync(join(dir, 'src/services'), { recursive: true });
  writeFileSync(join(dir, 'src/index.ts'), `import app from ${real('src/index.ts')};
export default { fetch: (req: any, env: any, ctx: any) => (new URL(req.url).pathname === '/api/funds' ? new Response('{}', { status: 500 }) : app.fetch(req, env, ctx)) };
`);
  writeFileSync(join(dir, 'src/services/columnCipher.ts'), `export * from ${real('src/services/columnCipher.ts')};\n`);
  return dir;
}

// Names that sort after every real migration.
const ADDITIVE = '209912312300_8532_fixture_additive_column.sql';
const DROPPED = '209912312301_8532_fixture_drop_totp_recovery_hashes.sql';
const TWICE = '209912312302_8532_fixture_seed_rows_twice.sql';
const UNIQUE = '209912312303_10471_fixture_unique_seed.sql';
const MANUAL = '209912312303_8532_fixture_manual_rewrite.sql';
const REWRITE = '209912312304_8532_fixture_downgrade_seeded_plan.sql';

test('the base Worker answers every probe as expected on the base schema (step 1)', () => {
  assert.equal(base.answers['sign-in'].status, 200);
  assert.equal(base.answers['entitlement:paid'].status, 200);
  assert.equal(base.answers['entitlement:free'].status, 402);
  assert.equal(base.answers['grant:member'].status, 200);
  assert.equal(base.answers['grant:outsider'].status, 403);
  assert.equal(base.answers['asset:hashed'].status, 200);
  assert.equal(base.answers['asset:missing'].status, 404);
});

test('an additive column passes every step, and a retry adopts it as the production runner would (D8936, D10471)', () => {
  const r = rehearseWith([{ name: ADDITIVE, sql: 'ALTER TABLE projects ADD COLUMN rehearsal_note_8532 TEXT;\n' }]);
  assert.equal(r.verdict, 'pass', JSON.stringify(r.first_failure));
  assert.deepEqual(r.migrations.map((m) => m.file), [ADDITIVE]);
  assert.equal(r.classifier.class, 'auto-additive');
  assert.deepEqual(r.steps['2'].applied, [ADDITIVE]);
  assert.deepEqual(r.steps['3'].differences, []);
  assert.deepEqual(r.steps['4'].unhealthy, []);
  assert.deepEqual(r.steps['4'].ledger_retry_planned, []);
  assert.equal(r.steps['4'].ledger_converges, true);
  assert.deepEqual(r.steps['4'].replay, [{ file: ADDITIVE, outcome: 'adopted', columns: ['projects.rehearsal_note_8532'] }]);
  assert.equal(r.base_sha, 'base-fixture');
  assert.equal(r.candidate_sha, 'candidate-fixture');
  assert.match(renderReport(r), new RegExp(ADDITIVE));
});

test('a dropped column the old Worker still reads is caught at step 3', () => {
  // services/authTotp.ts loadTotp: SELECT secret_ct, recovery_hashes FROM auth_totp — the sign-in reads it.
  const r = rehearseWith([{ name: DROPPED, sql: 'ALTER TABLE auth_totp DROP COLUMN recovery_hashes;\n' }]);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.first_failure.step, '3');
  assert.equal(r.steps['2'].ok, true);
  assert.ok(r.steps['3'].differences.some((d) => d.probe === 'sign-in'), JSON.stringify(r.steps['3'].differences));
  // The classifier already calls it manual, and no forward fix is named.
  assert.equal(r.classifier.class, 'manual');
  assert.equal(r.steps['5'].ok, false);
});

test('a migration that is not idempotent is caught at step 4', () => {
  const sql = 'CREATE TABLE IF NOT EXISTS rehearsal_seed_8532 (k TEXT);\nINSERT INTO rehearsal_seed_8532 (k) VALUES (\'once\');\n';
  const r = rehearseWith([{ name: TWICE, sql }]);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.first_failure.step, '4');
  assert.equal(r.classifier.class, 'auto-additive');
  assert.equal(r.steps['3'].ok, true);
  assert.deepEqual(r.steps['4'].replay.map((x) => x.outcome), ['changed']);
  assert.ok(r.steps['4'].replay[0].changed.includes('table rehearsal_seed_8532'));
  // The ledger-driven retry itself is still a no-op: the danger is the lost ledger row.
  assert.deepEqual(r.steps['4'].ledger_retry_planned, []);
});

test('each pending file is retried at its own point in the run, not on the fully migrated schema (D10471)', () => {
  // Fully migrated, the unique index refuses the first file's second INSERT, so its unsafe retry would read as refused.
  const r = rehearseWith([{ name: TWICE, sql: 'CREATE TABLE IF NOT EXISTS rehearsal_seed_8532 (k TEXT);\nINSERT INTO rehearsal_seed_8532 (k) VALUES (\'once\');\n' },
    { name: UNIQUE, sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_rehearsal_seed_8532 ON rehearsal_seed_8532 (k);\n' }]);
  assert.deepEqual(r.steps['4'].replay.map((x) => [x.file, x.outcome]), [[TWICE, 'changed'], [UNIQUE, 'converges']]);
  assert.deepEqual([r.verdict, r.first_failure.step], ['fail', '4']);
  assert.match(r.first_failure.reason, new RegExp(`${TWICE} with its ledger row lost changes table rehearsal_seed_8532`));
});

test('a manual-recovery migration fails without a forward fix and passes with a rehearsed one (step 5)', () => {
  const rewrite = "UPDATE users SET subscription_status = subscription_status WHERE email LIKE '%@release-window.invalid';\n";
  const bare = rehearseWith([{ name: MANUAL, sql: rewrite }]);
  assert.equal(bare.classifier.class, 'manual');
  assert.equal(bare.first_failure.step, '5');
  assert.deepEqual(bare.forward_fixes.map((f) => f.status), ['missing']);

  const fix = 'CREATE TABLE IF NOT EXISTS rehearsal_fix_8532 (done INTEGER);\n';
  const fixed = rehearseWith([{ name: MANUAL, sql: `-- forward-fix: fix_8532.sql\n${rewrite}` }], { 'fix_8532.sql': fix });
  assert.equal(fixed.verdict, 'pass', JSON.stringify(fixed.first_failure));
  assert.deepEqual(fixed.forward_fixes.map((f) => [f.fix, f.status]), [['fix_8532.sql', 'ran']]);
});

test('a forward fix outside the candidate tree or not SQL is not accepted', () => {
  assert.deepEqual(forwardFixesOf('-- forward-fix: a/b.sql\n-- forward-fix:  c.mjs \nSELECT 1; -- forward-fix: inline.sql'), ['a/b.sql', 'c.mjs']);
  // The file exists, one directory above the candidate tree: only the containment check refuses it.
  writeFileSync(join(scratch, 'escape.sql'), 'SELECT 1;\n');
  const r = rehearseWith([{ name: MANUAL, sql: "-- forward-fix: ../escape.sql\nUPDATE users SET name = name WHERE 0;\n" }]);
  assert.equal(r.first_failure.step, '5');
  assert.match(r.forward_fixes[0].status, /unusable/);
});

test('a rewrite of rows the base already holds does not converge with a clean candidate build (step 4)', () => {
  // Seeded before the migration, the paid account is downgraded; a clean candidate build seeds after it and is not.
  const r = rehearseWith([{ name: REWRITE, sql: "UPDATE users SET subscription_tier = 'free' WHERE email LIKE '%@release-window.invalid';\n" }]);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.steps['4'].ok, false);
  assert.ok(r.steps['4'].differences.some((d) => d.probe === 'entitlement:paid'), JSON.stringify(r.steps['4'].differences));
  assert.equal(r.steps['4'].ledger_converges, true);
});

test('a candidate Worker that gives the same wrong answer on both databases fails, with the probe named (D10469)', () => {
  const r = rehearseWith([], {}, { candidateWorker: brokenFundsWorker() });
  assert.deepEqual([r.verdict, r.first_failure.step], ['fail', '4']);
  assert.deepEqual(r.steps['4'].differences, [], 'the two answer sets are equal, so the comparison alone passes');
  assert.deepEqual(r.steps['4'].unhealthy.map((u) => [u.database, u.probe, u.reason]), [
    ['clean candidate build', 'entitlement:paid', 'unhealthy'], ['clean candidate build', 'entitlement:free', 'unhealthy'],
    ['migrated database', 'entitlement:paid', 'unhealthy'], ['migrated database', 'entitlement:free', 'unhealthy'],
  ]);
  assert.match(r.first_failure.reason, /on the clean candidate build: entitlement:paid, entitlement:free; on the migrated database: entitlement:paid, entitlement:free/);
  assert.match(renderReport(r), /\| migrated database \| entitlement:free \| `\{"status":500,"error":null\}` \|/);
});

test('a candidate Worker that is wrong on one database names that database (D10469)', () => {
  const r = rehearseWith([{ name: REWRITE, sql: "UPDATE users SET subscription_tier = 'free' WHERE email LIKE '%@release-window.invalid';\n" }]);
  assert.deepEqual(r.steps['4'].unhealthy.map((u) => [u.database, u.probe]), [['migrated database', 'entitlement:paid']]);
  assert.match(r.steps['4'].reason + r.first_failure.reason, /migrated database/);
});

test('a probe missing from the candidate answers fails, whether one set lacks it or both (D10469)', () => {
  const without = (databases) => (args) => {
    const r = runProbe(args);
    if (databases.some((d) => args.db.endsWith(`${d}.sqlite`))) delete r.result['grant:outsider'];
    return r;
  };
  for (const [databases, named, apart] of [
    [['reference', 'migrated'], ['clean candidate build', 'migrated database'], []],
    [['reference'], ['clean candidate build'], ['grant:outsider']],
    [['migrated'], ['migrated database'], ['grant:outsider']],
  ]) {
    const r = rehearseWith([], {}, { probe: without(databases) });
    assert.deepEqual([r.verdict, r.first_failure?.step], ['fail', '4'], databases.join());
    assert.deepEqual(r.steps['4'].unhealthy.map((u) => [u.database, u.probe, u.reason]), named.map((d) => [d, 'grant:outsider', 'missing']));
    assert.deepEqual(r.steps['4'].differences.map((d) => d.probe), apart);
    assert.match(r.first_failure.reason, /grant:outsider missing/);
  }
});

// ── D10470: relationships, and rows that cannot be compared ──

const ORPHAN = '209912312305_10470_fixture_orphan.sql';
const RELATE = '209912312306_10470_fixture_new_relationship.sql';
const PLAIN = { name: ADDITIVE, sql: 'ALTER TABLE projects ADD COLUMN rehearsal_note_10470 TEXT;\n' };

/** The prepared base with `sql` run on its seeded file, foreign keys off. */
function baseWith(sql) {
  const dir = mkdtempSync(join(scratch, 'base-')); const out = { ...base };
  for (const k of ['seeded', 'unseeded']) { out[k] = join(dir, `${k}.sqlite`); copyFileSync(base[k], out[k]); }
  const db = new DatabaseSync(out.seeded, { enableForeignKeyConstraints: false });
  try { db.exec(sql); } finally { db.close(); }
  return out;
}

/** This Worker, except that one request (GET /api/funds) first tries a write its foreign keys refuse, and hides that it failed. */
function swallowingWorker(on = 'GET /api/funds') {
  const dir = mkdtempSync(join(scratch, 'worker-'));
  const real = (path) => JSON.stringify(pathToFileURL(join(WORKER, path)).href);
  mkdirSync(join(dir, 'src/services'), { recursive: true });
  writeFileSync(join(dir, 'src/index.ts'), `import app from ${real('src/index.ts')};
export default { fetch: async (req: any, env: any, ctx: any) => { if (req.method + ' ' + new URL(req.url).pathname === '${on}') await env.DB.prepare("INSERT INTO projects (name, founder_id) VALUES ('x', ?)").bind(424242).run().catch(() => null); return app.fetch(req, env, ctx); } };
`);
  writeFileSync(join(dir, 'src/services/columnCipher.ts'), `export * from ${real('src/services/columnCipher.ts')};\n`);
  return dir;
}

test('a migration that leaves a child row with no parent fails step 2, naming both tables (D10470)', () => {
  const r = rehearseWith([{ name: ORPHAN, sql: `INSERT OR IGNORE INTO projects (id, name, founder_id) VALUES (424242, 'private-value', 424242);\n` }]);
  assert.deepEqual([r.verdict, r.first_failure.step], ['fail', '2']);
  assert.match(r.first_failure.reason, /leave rows that break a foreign key: projects -> founders: 1$/);
  assert.deepEqual(r.steps['2'].foreign_keys, { pre_existing: [], introduced: [{ relationship: 'projects -> founders', count: 1 }], changed_tables: [] });
  assert.match(renderReport(r), /\| projects -> founders \| 1 \| broken by this release \|/);
  assert.doesNotMatch(JSON.stringify(r) + renderReport(r), /private-value|424242/, 'names and counts only');
});

test('a new relationship that the seeded writes break fails step 2, though every row there now is sound (D10470)', () => {
  const sql = `CREATE TABLE rehearsal_allowed_10470 (id INTEGER PRIMARY KEY);
INSERT INTO rehearsal_allowed_10470 SELECT id FROM users;
CREATE TABLE auth_totp_10470 AS SELECT * FROM auth_totp;
DROP TABLE auth_totp;
CREATE TABLE auth_totp (user_id INTEGER PRIMARY KEY REFERENCES rehearsal_allowed_10470(id), secret_ct TEXT NOT NULL, recovery_hashes TEXT, last_step INTEGER, created_at TEXT, updated_at TEXT);
INSERT INTO auth_totp (user_id, secret_ct, recovery_hashes) SELECT user_id, secret_ct, recovery_hashes FROM auth_totp_10470;
DROP TABLE auth_totp_10470;\n`;
  const r = rehearseWith([{ name: RELATE, sql }]);
  assert.deepEqual([r.verdict, r.first_failure.step], ['fail', '2']);
  assert.match(r.first_failure.reason, /the seeded writes fail once auth_totp changes its foreign keys: refused on auth_totp$/);
  assert.deepEqual([r.steps['2'].foreign_keys.introduced, r.steps['2'].foreign_keys.changed_tables, r.steps['2'].foreign_keys.seeded_writes], [[], ['auth_totp'], 'refused']);
  assert.match(renderReport(r), /The seeded writes, run again: refused\./);
});

test('a sound new relationship passes, and a row broken before the release is reported without failing it (D10470)', () => {
  const sound = rehearseWith([{ name: RELATE, sql: 'CREATE TABLE IF NOT EXISTS rehearsal_child_10470 (user_id INTEGER REFERENCES users(id));\n' }]);
  assert.equal(sound.verdict, 'pass', JSON.stringify(sound.first_failure));
  assert.deepEqual(sound.steps['2'].foreign_keys, { pre_existing: [], introduced: [], changed_tables: ['rehearsal_child_10470'], seeded_writes: 'accepted' });
  const old = rehearseWith([PLAIN], {}, { preparedBase: baseWith("INSERT INTO projects (id, name, founder_id) VALUES (424242, 'x', 424242)") });
  assert.equal(old.verdict, 'pass', JSON.stringify(old.first_failure));
  assert.deepEqual(old.steps['2'].foreign_keys, { pre_existing: [{ relationship: 'projects -> founders', count: 1 }], introduced: [], changed_tables: [] });
  assert.match(renderReport(old), /\| projects -> founders \| 1 \| broken before this release \|/);
});

test('a write the foreign keys refuse is seen even when the Worker hides it (D10470)', () => {
  const quiet = swallowingWorker();
  const after = rehearseWith([PLAIN], {}, { candidateWorker: quiet });
  assert.deepEqual([after.first_failure.step, after.steps['4'].refused_writes], ['4', ['projects']]);
  assert.match(after.first_failure.reason, /foreign keys refuse the candidate Worker's writes to projects/);
  const window = rehearseWith([PLAIN], {}, { baseWorker: quiet });
  assert.deepEqual([window.first_failure.step, window.steps['3'].differences], ['3', [{ probe: 'foreign keys', before: [], after: ['projects'] }]]);
  const known = rehearseWith([PLAIN], {}, { baseWorker: quiet, candidateWorker: quiet, preparedBase: { ...base, refused: ['projects'] } });
  assert.equal(known.verdict, 'pass', 'refused before this release too');
  assert.match(known.notes.join(' '), /already refuse the base Worker's writes to projects/);
});

test('a table neither side can read is inconclusive and fails step 4, never equal (D10470)', () => {
  const r = rehearseWith([PLAIN], {}, { preparedBase: baseWith('CREATE TABLE rehearsal_dark_10470 (n INTEGER); INSERT INTO rehearsal_dark_10470 VALUES (-9223372036854775807 - 1); ALTER TABLE rehearsal_dark_10470 ADD COLUMN v INTEGER GENERATED ALWAYS AS (abs(n)) VIRTUAL') });
  assert.deepEqual([r.verdict, r.first_failure.step], ['fail', '4']);
  assert.match(r.first_failure.reason, /inconclusive: .* because rehearsal_dark_10470 could not be read/);
  assert.deepEqual(r.steps['4'].replay.map((x) => [x.outcome, x.unreadable]), [['inconclusive', ['rehearsal_dark_10470']]]);
  assert.match(renderReport(r), /\| inconclusive \| could not read rehearsal_dark_10470 \|/);
});

test('Durable Object migrations are reported "not rehearsed", with the reason, and do not fail the run', () => {
  const toml = (tags) => tags.map((t) => `[[env.production.migrations]]\ntag = "${t}"\nnew_sqlite_classes = ["X"]\n`).join('\n');
  assert.deepEqual(durableObjectTags(toml(['v1']), toml(['v1'])), []);
  const added = durableObjectTags(toml(['v1']), toml(['v1', 'v2']));
  assert.deepEqual(added.map((d) => [d.tag, d.status]), [['v2', 'not rehearsed']]);
  assert.match(added[0].reason, /workerd/);
});

test('the live interval: exactly the plan\'s pending files are applied, on the schema production really has (D10275)', () => {
  // Two fixture migrations production has not applied, and one it has (a release that migrated, then failed to publish).
  const AHEAD = '209912312305_10275_fixture_already_applied.sql';
  const fixtures = [
    { name: AHEAD, sql: 'CREATE TABLE fixture_10275_ahead (id INTEGER PRIMARY KEY);' },
    { name: '209912312306_10275_fixture_first.sql', sql: 'ALTER TABLE fixture_10275_ahead ADD COLUMN first TEXT;' },
    { name: '209912312307_10275_fixture_second.sql', sql: 'ALTER TABLE fixture_10275_ahead ADD COLUMN second TEXT;' },
  ].map((f) => ({ ...f, path: null, checksum: checksum(f.sql) }));
  const waiting = fixtures.slice(1).map((f) => f.name);
  const run = (pending) => {
    const dir = mkdtempSync(join(scratch, `case-${++caseNo}-`));
    try {
      return rehearse({ workDir: dir, baseSha: 'live-fixture', candidateSha: 'candidate-fixture', pending, baseSqlDir: SQL, baseWorker: WORKER,
        candidateWorker: WORKER, candidateRoot: dir, candidateFiles: [...repoFiles, ...fixtures] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const live = run(waiting);
  assert.equal(live.verdict, 'pass', JSON.stringify(live.first_failure));
  assert.deepEqual(live.migrations.map((m) => m.file), waiting, 'both pending files, in order, and not the applied one');
  assert.deepEqual(live.steps['2'].applied, waiting);
  assert.deepEqual(live.steps['3'].differences, [], 'the live Worker was probed on the migrated schema');
  assert.match(live.notes.join(' '), new RegExp(`newer than the live Worker's commit.*${AHEAD}`));
  assert.deepEqual(run([]).migrations, [], 'nothing pending is nothing to rehearse');
  const strange = run(['209912312399_10275_not_here.sql']);
  assert.deepEqual([strange.verdict, strange.first_failure.step], ['fail', '1']);
  assert.match(strange.first_failure.reason, /a pending file this candidate does not hold/);
});

// ── D10472: the rollback, against rows only the candidate wrote ────────────
//
// One tree plays both Workers here, so the fixture supplies what a second tree
// would: the candidate's write to the new column, and the answer of a candidate
// that knows it. Two different Workers are compared by release-rehearsal.yml.

const RETIRE = '209912312305_10472_fixture_project_retirement.sql';
const RETIRE_SQL = 'ALTER TABLE projects ADD COLUMN retired_at_10472 TEXT;\n';
const seededRow = '853201 Release window rehearsal venture';
const retiring = {
  sql: "UPDATE projects SET retired_at_10472 = '2026-12-05 00:00:00' WHERE id = 853201;\n",
  answers: (real) => ({ ...real, 'list:projects': { ...real['list:projects'], rows: real['list:projects'].rows.filter((x) => x !== seededRow) } }),
};

test('a retirement column the previous Worker does not filter on makes the rollback manual, naming the probe (step 6)', () => {
  const r = rehearseWith([{ name: RETIRE, sql: RETIRE_SQL }], {}, { candidateFixture: retiring });
  // Everything before the candidate writes says the release is safe.
  assert.equal(r.classifier.class, 'auto-additive');
  for (const step of ['1', '2', '3', '4', '5']) assert.equal(r.steps[step].ok, true, `step ${step}: ${r.steps[step].reason}`);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.first_failure.step, '6');
  assert.equal(r.rollback.class, 'manual');
  assert.deepEqual(r.rollback.misread.map((m) => m.probe), ['list:projects']);
  assert.ok(r.rollback.misread[0].base.rows.includes(seededRow) && !r.rollback.misread[0].candidate.rows.includes(seededRow));
  assert.match(r.first_failure.reason, /rollback is manual.*list:projects.*-- rollback: manual <reason>/s);
  assert.match(renderReport(r), /Rollback is manual: the previous Worker misreads\n\n- list:projects/);
});

test('the same release passes once the migration declares it, with the reason in the report and no forward fix asked', () => {
  const r = rehearseWith([{ name: RETIRE, sql: `-- rollback: manual the previous Worker lists retired projects\n${RETIRE_SQL}` }], {}, { candidateFixture: retiring });
  assert.equal(r.verdict, 'pass', JSON.stringify(r.first_failure));
  assert.equal(r.classifier.class, 'manual');
  assert.deepEqual(r.forward_fixes, []);
  assert.deepEqual(r.rollback.misread.map((m) => m.probe), ['list:projects']);
  assert.match(renderReport(r), /line 1: declared-manual \(.*the previous Worker lists retired projects\)/);
});

test('a column the previous Worker cannot misread stays auto-additive, and both Workers read the candidate\'s own rows alike', () => {
  const r = rehearseWith([{ name: ADDITIVE, sql: 'ALTER TABLE projects ADD COLUMN rehearsal_note_8532 TEXT;\n' }], {}, {
    candidateFixture: { sql: "UPDATE projects SET rehearsal_note_8532 = 'written by the candidate';\n", answers: (real) => { seen = real['list:projects'].rows; return real; } },
  });
  assert.equal(r.verdict, 'pass', JSON.stringify(r.first_failure));
  assert.deepEqual([r.classifier.class, r.rollback.class, r.rollback.misread], ['auto-additive', 'auto-additive', []]);
  // The candidate really wrote through its routes: one venture is listed, the trashed one is not.
  assert.equal(seen.length, 2);
  assert.match(seen.find((x) => x !== seededRow), /^\d+ Written by the candidate$/);
});
let seen;

test('a refused write the candidate hides while it writes fails step 6 (D10470, D10472)', () => {
  const r = rehearseWith([PLAIN], {}, { candidateWorker: swallowingWorker('POST /api/projects') });
  assert.deepEqual([r.first_failure?.step, r.steps['4'].refused_writes], ['6', []]);
  assert.match(r.first_failure.reason, /foreign keys refuse the candidate Worker's writes to projects, so the rollback was not rehearsed$/);
});

test('with no pending migration there is nothing a rollback could misread by schema: step 6 says it did not run', () => {
  const r = rehearseWith([]);
  assert.equal(r.verdict, 'pass', JSON.stringify(r.first_failure));
  assert.deepEqual(r.steps['6'], { skipped: 'no pending migration', ok: true });
  assert.equal(r.rollback, null);
});

test('a difference between the versions is not a misread unless the write changed it', () => {
  const healthy = structuredClone(base.answers);
  const other = { ...healthy, 'entitlement:free': { status: 402, error: 'reworded' } };
  const before = { base: healthy, candidate: other };
  assert.deepEqual(Object.keys(HEALTHY).filter((n) => !healthy[n]), []);
  const same = rollbackMisreads(before, { base: healthy, candidate: other });
  assert.deepEqual([same.misread, same.versions.map((v) => v.probe)], [[], ['entitlement:free']]);
  // The candidate's answer moved with the write and the base Worker's did not.
  const moved = { ...other, 'entitlement:free': { status: 200, error: null } };
  assert.deepEqual(rollbackMisreads(before, { base: healthy, candidate: moved }).misread.map((m) => m.probe), ['entitlement:free']);
  // Both Workers agree and both are broken: the health predicate still names it.
  const broken = { ...healthy, 'sign-in:me': { status: 500, id: null, email: null } };
  assert.deepEqual(rollbackMisreads({ base: healthy, candidate: healthy }, { base: broken, candidate: broken }).misread.map((m) => m.probe), ['sign-in:me']);
});
