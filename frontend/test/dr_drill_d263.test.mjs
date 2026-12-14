/**
 * D263 — the restore drill, run against a fake `wrangler`.
 *
 * The drill failed four runs out of four and was about to fail a fifth on its
 * first command: it called `wrangler r2 object list`, which wrangler 4.131
 * does not have, and hid the error. Nothing it did was visible to the
 * platform, because it wrote nothing. These tests RUN scripts/dr-drill.sh
 * with a fake `wrangler` first on PATH that records every argument list and
 * answers like the real one, then assert what the script did: the marker it
 * wrote on every exit, `--remote` on every R2 call, the throwaway database
 * deleted on failure, and the exit code the marker cannot change. Same shape
 * as magic_link_probe.test.mjs.
 *
 * D523 — the restore imports in chunks. The 2026-10-01 run got past every
 * step above and then D1 reset mid-import (`{"D1_RESET_DO":true}`). The
 * splitter (scripts/dr-drill-split.mjs) is tested by replaying its chunks in
 * real SQLite with foreign keys ON, one transaction per chunk the way D1
 * imports one file, and comparing every row with the export run whole. The
 * drill tests check one import per chunk, in phase order, and that nothing
 * wrangler or the backup says is printed beyond counts and error codes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, chmodSync, existsSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { planRestore, splitStatements, chunkText, DEFER_FK, D1_STATEMENT_LIMIT } from '../../scripts/dr-drill-split.mjs';
import { describe } from '../../scripts/d1-backup-manifest.mjs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { bsdShellTools } from './_dr_fakes.mjs';

const SCRIPT = resolve(process.cwd(), 'scripts/dr-drill.sh');
const SRC = readFileSync(SCRIPT, 'utf8');
const WF = readFileSync(resolve(process.cwd(), '.github/workflows/dr-drill.yml'), 'utf8');
const KEY = 'd1/studioos-db/backup-2026-09-30.sql';
const SENTINEL = 'SENTINEL-BACKUP-CONTENT';

/**
 * A small export shaped like `wrangler d1 export`'s: its PRAGMA first, each
 * table's rows straight after its CREATE, a child table before its parent, a
 * self-referencing table, a trigger that would write a row if it fired during
 * the restore, and the sqlite_sequence rows.
 */
function exportSql(extraUsers = 0) {
  // User 1 names user 2, a row later: only the deferral lets that import.
  const users = [`INSERT INTO "users" VALUES(1,'${SENTINEL}',2);`, `INSERT INTO "users" VALUES(2,'b;c',NULL);`];
  for (let k = 0; k < extraUsers; k += 1) users.push(`INSERT INTO "users" VALUES(${k + 3},'row ${k} ''quoted''; -- not a comment',1);`);
  return [
    'PRAGMA defer_foreign_keys=TRUE;',
    'CREATE TABLE "projects" (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES "users"(id), name TEXT);',
    // Owned by the LAST user, who lands in a later chunk than the project in
    // the export's own order.
    `INSERT INTO "projects" VALUES(1,${extraUsers + 2},'p1');`,
    'CREATE TABLE activity_logs (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), action TEXT);',
    `INSERT INTO "activity_logs" VALUES(1,1,'signed_in');`,
    // Self-referencing.
    'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, referred_by INTEGER REFERENCES users(id));',
    ...users,
    '/* a block comment; with a semicolon */',
    'CREATE INDEX idx_projects_owner ON projects(owner_id); -- trailing comment',
    "CREATE TRIGGER trg_users_ai AFTER INSERT ON users BEGIN INSERT INTO activity_logs(user_id, action) VALUES (NEW.id, CASE WHEN NEW.referred_by IS NULL THEN 'joined;direct' ELSE 'joined;referred' END); END;",
    'CREATE VIEW v_owners AS SELECT u.id FROM users u JOIN projects p ON p.owner_id = u.id;',
    'DELETE FROM sqlite_sequence;',
    `INSERT INTO "sqlite_sequence" VALUES('projects',1);`,
  ].join('\n') + '\n';
}

/** Every row of every table, for comparing two databases. */
function snapshot(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()) {
    out[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all().map((r) => ({ ...r }));
  }
  out.__objects = db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('index','trigger','view') ORDER BY name").all().map((r) => ({ ...r }));
  return out;
}

/**
 * Import files the way D1 does: foreign keys on, one transaction each. The
 * reference build (`fk: false`) runs the export as plain SQLite would, which
 * is the content a restore must reproduce.
 */
function importFiles(texts, { fk = true } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys = ${fk ? 'ON' : 'OFF'};`);
  for (const t of texts) {
    db.exec('BEGIN');
    try { db.exec(t); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); db.close(); throw e; }
  }
  return db;
}

/**
 * A fake wrangler. Behaviour is chosen by env: FAIL_HEARTBEAT, FAIL_RESTORE,
 * FAIL_MARKER, ZERO_USERS. Every call is appended to calls.log as one
 * JSON array; the marker put copies its --file to marker.json.
 */
function fakeWrangler(dir) {
  const src = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, 'calls.log'))}, JSON.stringify(a) + '\\n');
const has = (x) => a.includes(x);
const fileArg = () => a[a.indexOf('--file') + 1];
const e = process.env;
if (a[0] === 'r2' && a[2] === 'get' && a[3].endsWith('/heartbeat-d1.json')) {
  if (e.FAIL_HEARTBEAT) { console.error('✘ [ERROR] The specified key does not exist.'); process.exit(1); }
  process.stdout.write(JSON.stringify({ at: '2026-09-30T02:10:00Z', source: 'gha', kind: 'd1', key: ${JSON.stringify(KEY)}, size_bytes: 4096 }));
  process.exit(0);
}
if (a[0] === 'r2' && a[2] === 'get' && a[3].endsWith('.manifest.json')) {
  // D4558: the backup's manifest, kept beside it.
  if (e.NO_MANIFEST) { console.error('✘ [ERROR] The specified key does not exist.'); process.exit(1); }
  fs.writeFileSync(fileArg(), e.MANIFEST_JSON || '{}');
  process.exit(0);
}
if (a[0] === 'r2' && a[2] === 'get') { fs.writeFileSync(fileArg(), e.BACKUP_SQL || 'CREATE TABLE users(id);'); process.exit(0); }
if (a[0] === 'r2' && a[2] === 'put') {
  if (e.FAIL_MARKER) { console.error('✘ [ERROR] put refused'); process.exit(1); }
  fs.copyFileSync(fileArg(), ${JSON.stringify(join(dir, 'marker.json'))});
  process.exit(0);
}
if (a[0] === 'r2' && a[2] === 'delete') process.exit(0);
// D8531 part 2: SIGNAL_AT (create, import) sends SIGNAL (SIGINT for a cancel,
// SIGTERM for a step timeout, SIGKILL for a runner lost) to the drill itself:
// the top of the unbroken chain of ancestors whose script argument is
// dr-drill.sh (the drill and its subshells), and nothing above it.
function signalDrill() {
  let pid = process.ppid, drill = null;
  while (pid > 1) {
    let argv = [], stat = '';
    try { argv = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0'); stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); } catch { break; }
    if (!(argv[1] || '').endsWith('/dr-drill.sh')) break;
    drill = pid;
    pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  }
  if (drill) process.kill(drill, e.SIGNAL || 'SIGTERM');
}
if (a[0] === 'd1' && a[1] === 'create') {
  if (e.DR_DRILL_DB_FILE && fs.readFileSync(e.DR_DRILL_DB_FILE,'utf8').trim() !== a[2]) process.exit(90);
  if (e.SIGNAL_AT === 'create') { signalDrill(); process.exit(1); }
  process.exit(0);
}
if (a[0] === 'd1' && a[1] === 'delete') { if (e.SIGNAL_AGAIN) signalDrill(); process.exit(e.FAIL_DELETE ? 1 : 0); }
if (a[0] === 'd1' && a[1] === 'execute' && has('--file')) {
  const imports = ${JSON.stringify(join(dir, 'imports'))};
  fs.mkdirSync(imports, { recursive: true });
  const n = fs.readdirSync(imports).length + 1;
  fs.copyFileSync(fileArg(), imports + '/' + String(n).padStart(3, '0') + '.sql');
  if (e.SIGNAL_AT === 'import' && n === 1) signalDrill();
  if (e.FAIL_RESTORE || Number(e.FAIL_CHUNK) === n) {
    // What D1 says can quote the backup; the drill must not repeat it.
    console.error('✘ [ERROR] {"D1_RESET_DO":true} near "' + fs.readFileSync(fileArg(), 'utf8').slice(0, 200) + '"');
    process.exit(1);
  }
  console.log('🌀 Executing on remote database (uuid):');
  console.log('🚣 Executed 7 queries in 1.25ms (0 rows read, 9 rows written)');
  process.exit(0);
}
if (a[0] === 'd1' && a[1] === 'execute' && has('--command')) {
  const sql = a[a.indexOf('--command') + 1];
  if (/ AS t, COUNT\\(\\*\\) AS n FROM /.test(sql)) {
    // D4558: the per-table counts, as the manifest says, unless a test changes one.
    const m = JSON.parse(e.MANIFEST_JSON || '{"tables":[]}');
    const asked = [...sql.matchAll(/SELECT '((?:[^']|'')*)' AS t/g)].map((x) => x[1].replace(/''/g, "'"));
    const off = e.COUNT_OFF || '';
    console.log(JSON.stringify([{ results: asked.map((t) => ({ t, n: (m.tables.find((x) => x.name === t)?.rows ?? 0) + (t === off ? 1 : 0) })) }]));
    process.exit(0);
  }
  if (sql.includes(' AS c0')) {
    const m=JSON.parse(e.MANIFEST_JSON), row={};
    for (const x of sql.matchAll(/FROM "([^"]+)"\\) AS c([0-9]+)/g)) row['c'+x[2]]=(m.tables.find(t=>t.name===x[1])?.rows??0)+(e.COUNT_OFF===x[1]?1:0);
    console.log(JSON.stringify([{results:[row]}])); process.exit(0);
  }
  if (sql.startsWith('SELECT type, name')) {
    // D8531: the restored table set. The manifest's own tables unless a test names others.
    const m = JSON.parse(e.MANIFEST_JSON || '{"tables":[]}');
    const rows = e.RESTORED_TABLES ? JSON.parse(e.RESTORED_TABLES) : m.tables.map((t) => ({ type: 'table', name: t.name, virtual: 0 }));
    console.log(JSON.stringify([{ results: rows }])); process.exit(0);
  }
  if (/COUNT/.test(sql)) { console.log(JSON.stringify([{ results: [{ users: e.ZERO_USERS ? 0 : 3, projects: 2 }] }])); process.exit(0); }
  const names = ['users', 'projects', 'deals', 'score_snapshots', 'activity_logs', 'documents'];
  console.log(JSON.stringify([{ results: names.map((name) => ({ name })) }]));
  process.exit(0);
}
console.error('fake wrangler: unexpected call ' + a.join(' '));
process.exit(64);
`;
  writeFileSync(join(dir, 'wrangler'), src);
  chmodSync(join(dir, 'wrangler'), 0o755);
}

/** D4558: the manifest backup-d1.yml would write for `sql`, exported `ageHours` ago. */
function manifestFor(sql, { key = KEY, ageHours = 2, migration = null } = {}) {
  // An export the splitter cannot read still gets a manifest here, so a test can reach the split step.
  const d = describe(sql).error ? { statements: 0, tables: [], migrations: { ledger: 'schema_migrations', count: 0, last: null } } : describe(sql);
  return JSON.stringify({
    version: 1, key, database: 'studioos-db', exported_at: new Date(Date.now() - ageHours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    time_travel_bookmark: null, size_bytes: Buffer.byteLength(sql), sha256: createHash('sha256').update(sql).digest('hex'),
    statements: d.statements, tables: d.tables, migrations: { ...d.migrations, last: migration ?? d.migrations.last },
  });
}

function drill(env = {}) {
  env = { MANIFEST_JSON: manifestFor(env.BACKUP_SQL || 'CREATE TABLE users(id);'), ...env };
  const dir = mkdtempSync(join(tmpdir(), 'd263-'));
  if(env.DR_DRILL_DB_FILE==='AUTO')env.DR_DRILL_DB_FILE=join(dir,'owned.db');
  fakeWrangler(dir);
  bsdShellTools(dir);
  // Real curl reads the `--header @-` the drill pipes in. A fake that exits
  // without reading it races the writer into SIGPIPE, and under pipefail the
  // retention list then reads as unreadable (the D5317 test failed under load).
  writeFileSync(join(dir, 'curl'), '#!/bin/sh\ncat >/dev/null\nprintf "%s" "$HISTORY_LIST"\n', { mode: 0o755 });
  writeFileSync(join(dir, 'calls.log'), '');
  const r = spawnSync('bash', [SCRIPT], {
    env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, BACKUP_BUCKET: 'studioos-backups', DR_DRILL_PREVIEW: '0',
      CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'test-only',
      HISTORY_LIST: JSON.stringify({ success: true, result: [] }), ...env },
    encoding: 'utf8',
  });
  const calls = readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const markerPath = join(dir, 'marker.json');
  const marker = existsSync(markerPath) ? JSON.parse(readFileSync(markerPath, 'utf8')) : null;
  const importsDir = join(dir, 'imports');
  const imports = existsSync(importsDir) ? readdirSync(importsDir).sort().map((f) => readFileSync(join(importsDir, f), 'utf8')) : [];
  return { status: r.status, signal: r.signal, out: r.stdout + r.stderr, calls, marker, imports, ownership: env.DR_DRILL_DB_FILE && existsSync(env.DR_DRILL_DB_FILE) ? readFileSync(env.DR_DRILL_DB_FILE,'utf8').trim() : null };
}

test('D263 drill: a passing run writes a passed marker with the backup it restored, and exits 0', () => {
  const r = drill({ DRILL_SOURCE: 'gha', GITHUB_RUN_ID: '98765' });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.marker, 'a passing run wrote no marker');
  assert.deepEqual(
    [r.marker.outcome, r.marker.exit_code, r.marker.step, r.marker.backup_key, r.marker.source, r.marker.run_id],
    ['passed', 0, 'teardown', KEY, 'gha', '98765'],
  );
  assert.match(r.marker.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(typeof r.marker.duration_s, 'number');
  assert.ok(r.calls.some((c) => c[0] === 'd1' && c[1] === 'delete'), 'the throwaway database was not deleted');
});

test('D263 drill: every R2 call names --remote, and the marker goes to drill-d1.json', () => {
  const r = drill();
  const r2 = r.calls.filter((c) => c[0] === 'r2');
  assert.ok(r2.length >= 3, 'the heartbeat read, the backup download and the marker put');
  for (const c of r2) assert.ok(c.includes('--remote'), `an R2 call without --remote reads local storage: ${c.join(' ')}`);
  const put = r2.filter((c) => c[2] === 'put');
  // D8531 part 2: the provisional marker before create, the final marker, then the history copy.
  assert.equal(put.length, 3);
  assert.equal(put[0][3], 'studioos-backups/drill-d1.json');
  assert.equal(put[1][3], 'studioos-backups/drill-d1.json');
  assert.match(put[2][3], /^studioos-backups\/drill-d1-history\/\d{12}-\d+-drill-marker\.[A-Za-z0-9]+\.json$/);
  // The key came from the heartbeat, not from a subcommand wrangler lacks.
  assert.equal(r2[0][3], 'studioos-backups/heartbeat-d1.json');
});

test('D5317: retention prunes only older drill history objects after recording the run', () => {
  const keys = Array.from({ length: 13 }, (_, i) => `drill-d1-history/${String(i).padStart(12, '0')}-1-drill-marker.abc.json`);
  const r = drill({ HISTORY_LIST: JSON.stringify({
    success: true,
    result: ['drill-d1.json', 'drill-d1-history/unrelated.json', ...keys].reverse().map((key) => ({ key })),
  }) });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.calls.filter((c) => c[0] === 'r2' && c[2] === 'delete').map((c) => c[3]), [`studioos-backups/${keys[12]}`], r.out);
});

test('D263 drill: a failed restore exits 2, writes a failed marker naming the step, and still deletes the throwaway database', () => {
  const r = drill({ FAIL_RESTORE: '1' });
  assert.equal(r.status, 2, r.out);
  assert.deepEqual([r.marker?.outcome, r.marker?.step, r.marker?.exit_code, r.marker?.backup_key], ['failed', 'restore', 2, KEY]);
  assert.ok(r.calls.some((c) => c[0] === 'd1' && c[1] === 'delete'), 'a failed drill leaked its throwaway database');
});

test('D263 drill: an unreadable heartbeat fails at the first step, with no key and no database created', () => {
  const r = drill({ FAIL_HEARTBEAT: '1' });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual([r.marker?.outcome, r.marker?.step, r.marker?.exit_code, r.marker?.backup_key], ['failed', 'find_backup', 1, null]);
  assert.ok(!r.calls.some((c) => c[0] === 'd1'), 'the drill went on past a missing key');
  assert.match(r.out, /The specified key does not exist/, 'wrangler\'s own error was thrown away');
});

test('D263 drill: a smoke failure exits 3 with a failed marker', () => {
  const r = drill({ ZERO_USERS: '1' });
  assert.equal(r.status, 3, r.out);
  assert.deepEqual([r.marker?.outcome, r.marker?.step], ['failed', 'smoke']);
});

test('D263 drill: a marker that cannot be written never changes the exit code', () => {
  assert.equal(drill({ FAIL_MARKER: '1' }).status, 0);
  assert.equal(drill({ FAIL_MARKER: '1', FAIL_RESTORE: '1' }).status, 2);
});

test('D263 drill: the script and its workflow no longer carry the four defects', () => {
  // D5337: the drill's fetch, verify, import and compare live in dr-restore-lib.sh, so it is read too.
  const LIB = readFileSync(resolve(process.cwd(), 'scripts/dr-restore-lib.sh'), 'utf8');
  const code = `${SRC}\n${LIB}`.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(code, /wrangler r2 object list/, 'a subcommand wrangler does not have');
  assert.doesNotMatch(code, /wrangler r2[^\n]*2>\/dev\/null/, 'wrangler\'s own error thrown away');
  assert.doesNotMatch(code, /npm run test:drift/, 'step 4c ran the whole repo suite against nothing restored');
  assert.doesNotMatch(code, /trap - EXIT/, 'the success path cleared the trap that writes the marker');
  assert.match(WF, /^\s+DR_DRILL_PREVIEW: '0'$/m, 'the preview step stays off until the preview env has real ids');
  // The pager step's `if:` reads a job-level flag it can see, not its own env.
  const notify = WF.slice(WF.indexOf('- name: Notify on failure'));
  assert.doesNotMatch(notify.split('\n')[1], /env\.PAGER_WEBHOOK_URL/, 'the pager step tests a variable its own if: cannot see');
  assert.match(WF, /^\s+PAGER_CONFIGURED: \$\{\{ secrets\.PAGER_WEBHOOK_URL != '' \}\}$/m);
});

// ---------------------------------------------------------------- D523 ----

test('D523 split: statements survive quotes, comments and trigger bodies holding semicolons', () => {
  const { statements, error } = splitStatements(exportSql());
  assert.equal(error, null);
  assert.equal(statements.length, 13);
  const trigger = statements.find((s) => s.startsWith('CREATE TRIGGER'));
  assert.match(trigger, /'joined;referred' END\); END;$/, 'the trigger body was cut at an inner semicolon');
  assert.ok(statements.includes(`INSERT INTO "users" VALUES(2,'b;c',NULL);`), 'a semicolon inside a string ended a statement');
  assert.ok(!statements.some((s) => /block comment|trailing comment/.test(s)), 'comments are dropped');
});

test('D523 split: an unterminated quote is an error with an offset, never the text there', () => {
  const sql = `CREATE TABLE users (id);\nINSERT INTO users VALUES('${SENTINEL}`;
  const { error } = splitStatements(sql);
  assert.deepEqual(error, { offset: sql.indexOf("'"), reason: 'unterminated quote' });
  const dir = mkdtempSync(join(tmpdir(), 'd523-'));
  writeFileSync(join(dir, 'in.sql'), sql);
  const r = spawnSync(process.execPath, [resolve(process.cwd(), 'scripts/dr-drill-split.mjs'), join(dir, 'in.sql'), join(dir, 'out')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unterminated quote at byte offset \d+/);
  assert.ok(!(r.stdout + r.stderr).includes(SENTINEL), 'the splitter printed backup content');
});

test('D523 split: the chunks, imported one transaction each with foreign keys on, rebuild the export exactly', () => {
  const sql = exportSql(40);
  const whole = importFiles([sql], { fk: false });
  const { chunks, counts, error } = planRestore(sql, { chunkBytes: 1024 });
  assert.equal(error, null);
  assert.ok(chunks.filter((c) => c.phase === 'data').length >= 2, 'the test must cross a data chunk boundary');
  const restored = importFiles(chunks.map(chunkText));
  assert.deepEqual(snapshot(restored), snapshot(whole));
  assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM users').get().n, 42);
  assert.deepEqual(
    [counts.schema, counts.data, counts.post, counts.dropped_pragma, counts.tables, counts.cyclic_tables],
    [3, 46, 3, 1, 3, 0],
  );
});

test('D523 split: phases run schema, data, post; data is parents first and every data chunk defers foreign keys', () => {
  const { chunks } = planRestore(exportSql(40), { chunkBytes: 1024 });
  const phases = chunks.map((c) => c.phase);
  assert.deepEqual([...new Set(phases)], ['schema', 'data', 'post']);
  assert.deepEqual(phases, [...phases].sort((a, b) => ['schema', 'data', 'post'].indexOf(a) - ['schema', 'data', 'post'].indexOf(b)));
  const data = chunks.filter((c) => c.phase === 'data');
  for (const c of data) assert.ok(chunkText(c).startsWith(`${DEFER_FK}\n`), 'a data chunk without the deferral');
  for (const c of chunks.filter((c) => c.phase !== 'data')) assert.ok(!chunkText(c).includes('PRAGMA'), 'schema and post need no pragma');
  const tablesInOrder = [...new Set(data.flatMap((c) => c.statements).map((s) => (/INTO "?(\w+)"?/.exec(s) || /FROM (\w+)/.exec(s))[1]))];
  assert.deepEqual(tablesInOrder, ['users', 'projects', 'activity_logs', 'sqlite_sequence']);
  // The triggers come after every row, so restoring a user writes no log row.
  const post = chunks.filter((c) => c.phase === 'post').flatMap((c) => c.statements);
  assert.ok(post.some((s) => s.startsWith('CREATE TRIGGER')) && post.some((s) => s.startsWith('CREATE INDEX')));
});

test('D523 split: the export order itself fails a per-chunk import, which is why the data is reordered', () => {
  // The same chunks in the export's order: projects' rows before users exist.
  const sql = exportSql();
  const naive = splitStatements(sql).statements.filter((s) => !s.startsWith('PRAGMA'));
  assert.throws(() => importFiles(naive.map((s) => `${DEFER_FK}\n${s}\n`)), /FOREIGN KEY|no such table: main.users/);
});

test('D523 split: chunks respect the budget, a table that fits never straddles two, and big statements are counted', () => {
  const big = `INSERT INTO "users" VALUES(99,'${'x'.repeat(D1_STATEMENT_LIMIT)}',NULL);`;
  const sql = exportSql(40).replace(`INSERT INTO "projects" VALUES(1,42,'p1');`, `INSERT INTO "projects" VALUES(1,42,'p1');\n${big}`);
  const { chunks, counts } = planRestore(sql, { chunkBytes: 2048 });
  for (const c of chunks) {
    if (c.statements.length > 1) assert.ok(c.bytes <= 2048, `a ${c.phase} chunk of ${c.bytes} bytes`);
  }
  assert.equal(counts.over_limit, 1);
  assert.equal(chunks.reduce((a, c) => a + c.overLimit, 0), 1);
  assert.ok(counts.largest_statement_bytes > D1_STATEMENT_LIMIT);
  assert.equal(counts.split_tables, 1, 'only users, bigger than one chunk, is split');
  // Two tables of ~600 bytes under a 1024-byte budget: the second starts a
  // fresh chunk rather than straddling the first one's.
  const rowsOf = (t) => Array.from({ length: 10 }, (_, k) => `INSERT INTO "${t}" VALUES(${k},'${'y'.repeat(40)}');`);
  const two = ['CREATE TABLE a (id, v);', ...rowsOf('a'), 'CREATE TABLE b (id, v);', ...rowsOf('b')].join('\n');
  const plan = planRestore(two, { chunkBytes: 1024 });
  const dataChunks = plan.chunks.filter((c) => c.phase === 'data').map((c) => c.statements.map((x) => /INTO "(\w)"/.exec(x)[1]).join(''));
  assert.deepEqual(dataChunks, ['a'.repeat(10), 'b'.repeat(10)]);
  assert.equal(plan.counts.split_tables, 0);
});

test('D523 split: D1-internal tables and transaction control are dropped and counted', () => {
  const sql = `BEGIN TRANSACTION;\nCREATE TABLE _cf_KV (k TEXT);\nINSERT INTO "_cf_KV" VALUES('k');\nCREATE TABLE sqlite_sequence(name,seq);\n${exportSql()}COMMIT;\n`;
  const { chunks, counts } = planRestore(sql);
  assert.deepEqual([counts.dropped_internal, counts.dropped_txn], [3, 2]);
  assert.ok(!chunks.flatMap((c) => c.statements).some((s) => /_cf_KV|TRANSACTION|^COMMIT|TABLE sqlite_/.test(s)));
  importFiles(chunks.map(chunkText));
});

test('D523 drill: the restore imports one chunk per call, in phase order, never the whole export', () => {
  const r = drill({ BACKUP_SQL: exportSql(40), DR_DRILL_CHUNK_BYTES: '1024' });
  assert.equal(r.status, 0, r.out);
  const files = r.calls.filter((c) => c[0] === 'd1' && c[1] === 'execute' && c.includes('--file')).map((c) => c[c.indexOf('--file') + 1]);
  assert.ok(files.length >= 4, `expected several chunk imports, got ${files.length}`);
  assert.ok(files.every((f) => /\/chunks\/\d{3}-(schema|data|post)\.sql$/.test(f)), 'the whole export was imported in one call');
  assert.deepEqual([...new Set(files.map((f) => /-(\w+)\.sql$/.exec(f)[1]))], ['schema', 'data', 'post']);
  assert.ok(r.calls.filter((c) => c.includes('--file')).every((c) => c.includes('--remote')));
  // What was imported, replayed, is the export.
  assert.deepEqual(snapshot(importFiles(r.imports)), snapshot(importFiles([exportSql(40)], { fk: false })));
  assert.match(r.out, new RegExp(`restore ok: ${files.length} chunks imported`));
  assert.match(r.out, /chunk 1\/\d+ imported: Executed 7 queries in 1\.25ms \(0 rows read, 9 rows written\)/);
  assert.ok(!r.out.includes(SENTINEL), 'the drill printed backup content');
});

test('D523 drill: a failed chunk stops the restore, exits 2, names the chunk and the error code, and repeats none of wrangler\'s text', () => {
  const r = drill({ BACKUP_SQL: exportSql(40), DR_DRILL_CHUNK_BYTES: '1024', FAIL_CHUNK: '2' });
  assert.equal(r.status, 2, r.out);
  assert.equal(r.imports.length, 2, 'the restore went on past a failed chunk');
  assert.match(r.out, /FATAL: restore failed at chunk 2\/\d+ \(data\); wrangler's error codes: D1_RESET_DO/);
  assert.ok(!r.out.includes(SENTINEL), 'wrangler\'s error quoted the backup and the drill printed it');
  assert.deepEqual([r.marker?.outcome, r.marker?.step, r.marker?.exit_code], ['failed', 'restore', 2]);
  assert.ok(r.calls.some((c) => c[0] === 'd1' && c[1] === 'delete'), 'a failed drill leaked its throwaway database');
});

test('D523 drill: an export that cannot be split fails the restore before any import', () => {
  const r = drill({ BACKUP_SQL: `CREATE TABLE users (id);\nINSERT INTO users VALUES('${SENTINEL}` });
  assert.equal(r.status, 2, r.out);
  assert.equal(r.imports.length, 0);
  assert.match(r.out, /FATAL: could not split the backup into import chunks/);
  assert.ok(!r.out.includes(SENTINEL));
});

// ------------------------------------------------- FK cycle (run 41307767798) ----

/**
 * Production's shape on 2026-11-01: legal_documents.fund_id → vc_funds and
 * vc_funds.lpa_doc_id → legal_documents, one row each, pointing at each other,
 * in wrangler's `INSERT INTO "t" ("c",...) VALUES(...)` form. A child of the
 * cycle (fund_lps) comes first in the export, and an unrelated table sits
 * between. The child of a cycle member exported before it.
 */
function cycleSql() {
  return [
    'PRAGMA defer_foreign_keys=TRUE;',
    'CREATE TABLE fund_lps (id INTEGER PRIMARY KEY, fund_id INTEGER NOT NULL REFERENCES vc_funds(id), name TEXT);',
    `INSERT INTO "fund_lps" ("id","fund_id","name") VALUES(1,7,'${SENTINEL}');`,
    'CREATE TABLE legal_documents (id TEXT PRIMARY KEY, fund_id INTEGER REFERENCES vc_funds(id), title TEXT NOT NULL);',
    `INSERT INTO "legal_documents" ("id","fund_id","title") VALUES('doc-1',7,'LPA, signed; v2');`,
    `INSERT INTO "legal_documents" ("id","fund_id","title") VALUES('doc-2',NULL,'draft');`,
    'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);',
    `INSERT INTO "notes" ("id","body") VALUES(1,'n');`,
    "CREATE TABLE vc_funds (id INTEGER PRIMARY KEY, name TEXT NOT NULL, lpa_doc_id TEXT REFERENCES legal_documents(id), CONSTRAINT ck CHECK (name <> 'not null'));",
    `INSERT INTO "vc_funds" ("id","name","lpa_doc_id") VALUES(7,'Fund I','doc-1');`,
  ].join('\n') + '\n';
}

/** Run each statement on its own with foreign keys ON and no deferral at all. */
function importStatements(chunks) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const c of chunks) for (const s of c.statements) db.exec(s);
  return db;
}

test('FK cycle: two tables pointing at each other restore one statement at a time, with no deferral', () => {
  const sql = cycleSql();
  const { chunks, counts, error } = planRestore(sql, { chunkBytes: 1024 });
  assert.equal(error, null);
  assert.deepEqual(
    [counts.cyclic_tables, counts.cycle_edges_broken, counts.cycle_rows_updated, counts.cycle_rows_unparsed],
    [0, 1, 1, 0],
  );
  const data = chunks.filter((c) => c.phase === 'data').flatMap((c) => c.statements);
  const tableOf = (s) => /^(?:INSERT INTO|UPDATE) "(\w+)"/.exec(s)[1];
  // Parent inserted with the back-edge NULL, then the child, then the UPDATE.
  assert.equal(data.findIndex((s) => s.startsWith('INSERT INTO "legal_documents"')), 0);
  assert.equal(data[0], `INSERT INTO "legal_documents" ("id","fund_id","title") VALUES('doc-1',NULL,'LPA, signed; v2');`);
  assert.ok(data.indexOf(data.find((s) => s.startsWith('INSERT INTO "vc_funds"'))) > 0);
  assert.equal(data.at(-1), `UPDATE "legal_documents" SET "fund_id"=7 WHERE "id"='doc-1';`);
  // Members of the cycle and the tables under them are parents-first too.
  const order = [...new Set(data.map(tableOf))];
  assert.ok(order.indexOf('vc_funds') < order.indexOf('fund_lps'), order.join(','));
  // The proof: no statement relies on a deferral, and the rows are the export's.
  const restored = importStatements(chunks);
  assert.deepEqual(snapshot(restored), snapshot(importFiles([sql], { fk: false })));
  assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
  importFiles(chunks.map(chunkText));
});

test('FK cycle: the old export-order fallback fails the same import, which is the run 41307767798 failure', () => {
  const naive = splitStatements(cycleSql()).statements.filter((s) => !s.startsWith('PRAGMA'));
  const schema = naive.filter((s) => s.startsWith('CREATE'));
  const rows = naive.filter((s) => s.startsWith('INSERT'));
  assert.throws(() => importStatements([{ statements: [...schema, ...rows] }]), /FOREIGN KEY/);
});

test('FK cycle: a cycle with no nullable back-edge keeps the fallback and is counted, never rewritten', () => {
  const sql = [
    'CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER NOT NULL REFERENCES b(id));',
    'INSERT INTO "a" ("id","b_id") VALUES(1,1);',
    'CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a(id));',
    'INSERT INTO "b" ("id","a_id") VALUES(1,1);',
  ].join('\n');
  const { chunks, counts } = planRestore(sql);
  assert.deepEqual([counts.cyclic_tables, counts.cycle_edges_broken], [2, 0]);
  assert.ok(!chunks.flatMap((c) => c.statements).some((s) => s.startsWith('UPDATE')));
});

test('FK cycle: the split summary prints counts only, never a value or a table name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cycle-'));
  writeFileSync(join(dir, 'in.sql'), cycleSql());
  const r = spawnSync(process.execPath, [resolve(process.cwd(), 'scripts/dr-drill-split.mjs'), join(dir, 'in.sql'), join(dir, 'out')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cycle_edges_broken=1 cycle_rows_updated=1/);
  for (const no of [SENTINEL, 'doc-1', 'legal_documents', 'vc_funds']) assert.ok(!(r.stdout + r.stderr).includes(no), no);
});

// --------------------------------------------------------------- D4558 ----

const BACKUP_WF = readFileSync(resolve(process.cwd(), '.github/workflows/backup-d1.yml'), 'utf8');
const SQL_OK = 'CREATE TABLE users(id INTEGER PRIMARY KEY);\nINSERT INTO users VALUES(1);\nINSERT INTO users VALUES(2);\n';
const created = (r) => r.calls.some((c) => c[0] === 'd1' && c[1] === 'create');

test('D4558 drill: a passing run records the recovery point, its age, the sha256, the migration and the table count', () => {
  const r = drill({ BACKUP_SQL: SQL_OK, MANIFEST_JSON: manifestFor(SQL_OK, { ageHours: 3, migration: '001_progress_tables.sql' }) });
  assert.equal(r.status, 0, r.out);
  const m = JSON.parse(manifestFor(SQL_OK));
  assert.equal(r.marker.sha256, m.sha256);
  assert.equal(r.marker.migration, '001_progress_tables.sql');
  assert.equal(r.marker.tables, 1);
  assert.match(r.marker.recovery_point, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.ok(r.marker.recovery_point_age_s >= 3 * 3600 - 60 && r.marker.recovery_point_age_s <= 3 * 3600 + 120, String(r.marker.recovery_point_age_s));
  assert.equal(r.marker.reason, null);
  assert.match(r.out, /row counts match in all 1 tables/);
  assert.ok(r.calls.some((c) => c[0] === 'r2' && c[2] === 'get' && c[3] === `studioos-backups/${KEY.replace(/\.sql$/, '.manifest.json')}` && c.includes('--remote')));
});

test('D4558 drill: a backup its manifest does not vouch for is never restored, and says why', () => {
  const cases = [
    ['manifest_missing', { NO_MANIFEST: '1' }],
    ['sha256_mismatch', { MANIFEST_JSON: manifestFor(SQL_OK.replace('(2)', '(3)')) }],
    ['size_mismatch', { BACKUP_SQL: SQL_OK.slice(0, -20), MANIFEST_JSON: manifestFor(SQL_OK) }],
    ['stale', { MANIFEST_JSON: manifestFor(SQL_OK, { ageHours: 48 }) }],
    ['migration_unknown', { MANIFEST_JSON: manifestFor(SQL_OK, { migration: '999_from_a_newer_checkout.sql' }) }],
    ['key_mismatch', { MANIFEST_JSON: manifestFor(SQL_OK, { key: 'd1/studioos-db/backup-2026-09-29.sql' }) }],
    ['manifest_invalid', { MANIFEST_JSON: '{"version":1}' }],
  ];
  for (const [reason, env] of cases) {
    const r = drill({ BACKUP_SQL: SQL_OK, ...env });
    assert.equal(r.status, 2, `${reason}: ${r.out}`);
    assert.deepEqual([r.marker?.outcome, r.marker?.step, r.marker?.reason], ['failed', 'verify', reason], reason);
    assert.ok(!created(r), `${reason}: a database was created for a backup that failed verification`);
    assert.equal(r.imports.length, 0, reason);
  }
  assert.match(drill({ BACKUP_SQL: SQL_OK, MANIFEST_JSON: manifestFor(SQL_OK, { ageHours: 48 }) }).out, /PAGE: rpo_breach/);
});

test('D4558 drill: restored row counts that differ from the manifest fail the smoke step, naming the table only', () => {
  const r = drill({ BACKUP_SQL: SQL_OK, COUNT_OFF: 'users' });
  assert.equal(r.status, 3, r.out);
  assert.deepEqual([r.marker?.step, r.marker?.reason], ['smoke', 'row_counts_differ']);
  assert.match(r.out, /row counts differ in 1 of 1 tables: users/);
});

test('D4558 drill: a failed chunk names the tables it writes and their parents, never a row', () => {
  const sql = `CREATE TABLE users(id INTEGER PRIMARY KEY);\nCREATE TABLE notes(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id));\nINSERT INTO users VALUES(1);\nINSERT INTO notes VALUES(1, 1);\nINSERT INTO notes VALUES(2, '${SENTINEL}');\n`;
  const r = drill({ BACKUP_SQL: sql, FAIL_CHUNK: '2' });
  assert.equal(r.status, 2, r.out);
  assert.match(r.marker.reason, /^chunk_2_of_\d+$/);
  assert.match(r.out, /chunk 2 tables: [a-z, ]+; their parents: /);
  assert.ok(!r.out.includes(SENTINEL));
});

test('D4558 workflow: the backup is read back before its manifest and heartbeat are written; a failed backup pages', () => {
  const at = (s) => BACKUP_WF.indexOf(s);
  assert.ok(at('scripts/d1-backup-manifest.mjs "${ARGS[@]}"') > at('wrangler d1 export'), 'the manifest is built from the export');
  const upload = at('bash scripts/d1-backup-upload.sh "${BACKUP_FILENAME}"');
  assert.ok(upload >= 0 && at('--file readback.sql') > upload, 'the uploaded SQL is read back');
  const publish = BACKUP_WF.slice(at('- name: Upload to R2'), at('- name: Independent encrypted copy'));
  assert.doesNotMatch(publish, /^\s*continue-on-error:\s*true|^\s*if:.*(?:always|failure|cancelled)\(\)/m, 'readback and heartbeat require the preceding step to succeed');
  assert.ok(at('${BACKUP_KEY%.sql}.manifest.json" \\') > at('sha256sum readback.sql'), 'the manifest is written after the check');
  assert.ok(at('scripts/d1-heartbeat-pointer.sh "${HEARTBEAT_KEY}" heartbeat-d1.json') > at('${BACKUP_KEY%.sql}.manifest.json" \\'), 'the heartbeat is written last');
  assert.match(BACKUP_WF, /if \[\[ "\$\{WANT\}" != "\$\{GOT\}" \]\]; then[\s\S]*?exit 1/);
  assert.match(BACKUP_WF, /^\s+PAGER_CONFIGURED: \$\{\{ secrets\.PAGER_WEBHOOK_URL != '' \}\}$/m);
  const notify = BACKUP_WF.slice(BACKUP_WF.indexOf('- name: Notify on failure'));
  assert.doesNotMatch(notify.split('\n')[1], /env\.PAGER_WEBHOOK_URL/, 'the pager step tests a variable its own if: cannot see');
  assert.match(BACKUP_WF, /time-travel info "\$\{TARGET_DB\}" --json/);
});


test('D7917 drill records its exact database before create, removes the record only after successful delete',()=>{
 const env={DR_DRILL_DB_FILE:'AUTO',GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'2'};
 const ok=drill(env);assert.equal(ok.status,0,ok.out);assert.equal(ok.ownership,null);assert.match(ok.calls.find(c=>c[1]==='create')[2],/^dr-drill-[0-9]{12}-123-2-db$/);
 // D8531 part 2: a failed delete is no longer a passing run (it was status 0 here); it exits 4, cleanup_failed.
 const failed=drill({...env,DR_DRILL_DB_FILE:'AUTO',FAIL_DELETE:'1'});assert.equal(failed.status,4,failed.out);assert.match(failed.ownership,/^dr-drill-[0-9]{12}-123-2-db$/);
});

// ── D8531: three results apart, and "proven" needs the file restore ─────────

test('D8531 drill: a passing D1 restore with the file drill not run is correct, timed, and "D1 only: not proven"', () => {
  const summary = join(mkdtempSync(join(tmpdir(), 'd8531-')), 'summary.md');
  const r = drill({ BACKUP_SQL: SQL_OK, GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.marker.correctness, { result: 'passed', code: null, step: 'teardown', table_set: { missing: [], extra: [], unreadable: [], mismatched: [] } });
  assert.equal(r.marker.recovery_point_age.target_s, 86400);
  assert.equal(r.marker.recovery_point_age.met, true);
  assert.ok(r.marker.recovery_point_age.age_s >= 7000 && r.marker.recovery_point_age.age_s <= 7400, `age ${r.marker.recovery_point_age.age_s}`);
  assert.deepEqual([r.marker.recovery_time.target_s, r.marker.recovery_time.met, typeof r.marker.recovery_time.duration_s], [14400, true, 'number']);
  assert.deepEqual([r.marker.file_drill, r.marker.recovery_proven, r.marker.verdict], ['not run', false, 'D1 only: not proven']);
  const md = readFileSync(summary, 'utf8');
  assert.match(md, /\| Restore correctness \| passed \|/);
  assert.match(md, /\| Recovery point age \(RPO\) \| \d+ s, target 86400 s: met \|/);
  assert.match(md, /\| Recovery time \(RTO\) \| \d+ s, target 14400 s: met \|/);
  assert.match(md, /\| File drill \| not run \|/);
  assert.match(md, /\| Verdict \| \*\*D1 only: not proven\*\* \|/);
});

test('D8531 drill: recovery is proven only when the file drill passed in the same run', () => {
  const ok = drill({ BACKUP_SQL: SQL_OK, FILE_DRILL_RESULT: 'success' });
  assert.deepEqual([ok.status, ok.marker.file_drill, ok.marker.recovery_proven, ok.marker.verdict], [0, 'passed', true, 'proven: the D1 restore and the file drill both passed']);
  const bad = drill({ BACKUP_SQL: SQL_OK, FILE_DRILL_RESULT: 'failure' });
  assert.deepEqual([bad.status, bad.marker.file_drill, bad.marker.recovery_proven, bad.marker.verdict], [0, 'failed', false, 'not proven: the file drill failed']);
  for (const result of ['skipped', 'cancelled', '']) {
    const r = drill({ BACKUP_SQL: SQL_OK, FILE_DRILL_RESULT: result });
    assert.deepEqual([r.marker.file_drill, r.marker.recovery_proven], ['not run', false], result);
  }
  // A passed file drill never proves a failed D1 restore.
  const failed = drill({ BACKUP_SQL: SQL_OK, FILE_DRILL_RESULT: 'success', COUNT_OFF: 'users' });
  assert.deepEqual([failed.status, failed.marker.recovery_proven], [3, false]);
  assert.equal(failed.marker.verdict, 'not proven: the D1 restore failed (row_counts_differ)');
});

test('D8531 drill: a failed correctness check stays failed however fast the run was, and names the mismatched table', () => {
  const r = drill({ BACKUP_SQL: SQL_OK, COUNT_OFF: 'users' });
  assert.equal(r.status, 3, r.out);
  assert.deepEqual([r.marker.correctness.result, r.marker.correctness.code, r.marker.correctness.table_set.mismatched], ['failed', 'row_counts_differ', ['users']]);
  // The run was well inside 4 h, and that is not a recovery time: no restore passed.
  assert.ok(r.marker.duration_s < 14400);
  assert.deepEqual([r.marker.recovery_time.duration_s, r.marker.recovery_time.met], [null, null]);
  assert.equal(r.marker.recovery_point_age.met, true, 'the RPO is its own result');
  // A failure with no named reason still carries a code.
  const z = drill({ ZERO_USERS: '1' });
  assert.equal(z.marker.correctness.code, 'smoke_zero_users');
  const early = drill({ FAIL_HEARTBEAT: '1' });
  assert.deepEqual([early.marker.correctness.result, early.marker.correctness.code, early.marker.recovery_point_age.met], ['failed', 'exit_1_at_find_backup', null]);
});

test('D8531 drill: a restore whose table set differs fails table_set_differs, by name and kind, before any count', () => {
  const r = drill({ BACKUP_SQL: SQL_OK, RESTORED_TABLES: JSON.stringify([{ type: 'table', name: 'stray', virtual: 0 }, { type: 'table', name: '_cf_KV', virtual: 0 }]) });
  assert.equal(r.status, 3, r.out);
  assert.deepEqual([r.marker.step, r.marker.reason, r.marker.correctness.code], ['smoke', 'table_set_differs', 'table_set_differs']);
  assert.deepEqual(r.marker.correctness.table_set.missing, ['users (table)']);
  assert.deepEqual(r.marker.correctness.table_set.extra, ['stray (in neither the manifest nor the export)'], 'D1\'s own _cf_KV is never extra');
  assert.match(r.out, /missing: users \(kind: table\)/);
  const counted = r.calls.filter((c) => c[1] === 'execute' && c.includes('--command') && /COUNT\(\*\)/.test(c[c.indexOf('--command') + 1]));
  assert.deepEqual(counted, [], 'a row was counted before the table sets were compared');
});

test('D8531 workflow: the D1 drill runs after the file drill, skipped or not, and is told its result', () => {
  const job = WF.slice(WF.indexOf('\n  drill:'), WF.indexOf('\n  independent-file-drill:'));
  assert.match(job, /^\s+needs: independent-file-drill$/m);
  assert.match(job, /^\s+if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.match(job, /^\s+FILE_DRILL_RESULT: \$\{\{ needs\.independent-file-drill\.result \}\}$/m);
});

// ── D8531 part 2: cleanup before proof, and an interrupted run stays incomplete ──

const SQL_8531 = exportSql();
const PROOF = { BACKUP_SQL: SQL_8531, FILE_DRILL_RESULT: 'success', DR_DRILL_DB_FILE: 'AUTO', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' };
const PUTS = (r) => r.calls.filter((c) => c[0] === 'r2' && c[2] === 'put' && c[3] === 'studioos-backups/drill-d1.json').length;

test('D8531 part 2: a correct restore with a passed file drill and a confirmed delete is proven', () => {
  const r = drill(PROOF);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual([r.marker.outcome, r.marker.correctness.result, r.marker.cleanup.result, r.marker.recovery_proven],
    ['passed', 'passed', 'confirmed', true]);
  assert.match(r.marker.cleanup.database, /^dr-drill-[0-9]{12}-123-1-db$/);
});

test('D8531 part 2: a failed delete keeps correctness, RPO and RTO, but exits 4 and is not proven', () => {
  const summary = join(mkdtempSync(join(tmpdir(), 'd8531p2-')), 'summary.md');
  const r = drill({ ...PROOF, FAIL_DELETE: '1', GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.status, 4, r.out);
  assert.deepEqual([r.marker.outcome, r.marker.exit_code, r.marker.reason], ['failed', 4, 'cleanup_failed']);
  // The three results stay apart: the restore itself was correct and timed.
  assert.deepEqual([r.marker.correctness.result, r.marker.correctness.code], ['passed', null]);
  assert.deepEqual([r.marker.recovery_point_age.met, r.marker.recovery_time.met, r.marker.rpo_met, r.marker.rto_met], [true, true, true, true]);
  assert.equal(typeof r.marker.recovery_time.duration_s, 'number');
  assert.deepEqual([r.marker.file_drill, r.marker.cleanup.result, r.marker.recovery_proven], ['passed', 'failed', false]);
  assert.equal(r.marker.verdict, 'not proven: this run’s throwaway database was not confirmed deleted (cleanup failed)');
  // The exact-run fallback still has the database's name to retry.
  assert.match(r.ownership, /^dr-drill-[0-9]{12}-123-1-db$/);
  assert.match(readFileSync(summary, 'utf8'), /\| Throwaway database cleanup \| failed \|/);
});

test('D8531 part 2: a skipped file drill is never proven, even with a confirmed cleanup', () => {
  const r = drill({ ...PROOF, FILE_DRILL_RESULT: 'skipped' });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual([r.marker.cleanup.result, r.marker.recovery_proven, r.marker.verdict], ['confirmed', false, 'D1 only: not proven']);
});

for (const [name, signal, code] of [['a cancelled run (SIGINT)', 'SIGINT', 130], ['a timed-out run (SIGTERM)', 'SIGTERM', 143]]) {
  test(`D8531 part 2: ${name} during the restore is incomplete, cleans up, and proves nothing`, () => {
    const r = drill({ ...PROOF, SIGNAL_AT: 'import', SIGNAL: signal });
    assert.equal(r.status, code, r.out);
    const tag = signal.slice(3);
    assert.deepEqual([r.marker.outcome, r.marker.exit_code, r.marker.step], ['failed', code, 'restore']);
    assert.deepEqual([r.marker.correctness.result, r.marker.correctness.code], ['incomplete', `interrupted_${tag.toLowerCase()}_at_restore`]);
    // RTO is not measured for a restore that never finished; RPO is the backup's age, still known.
    assert.deepEqual([r.marker.recovery_time.duration_s, r.marker.recovery_time.met, r.marker.rto_met], [null, null, null]);
    assert.equal(r.marker.recovery_point_age.met, true);
    assert.deepEqual([r.marker.cleanup.result, r.marker.recovery_proven], ['confirmed', false]);
    assert.equal(r.marker.verdict, `incomplete: the drill was interrupted at restore (${tag}); nothing is proven`);
    assert.ok(r.calls.some((c) => c[0] === 'd1' && c[1] === 'delete'), 'an interrupted drill leaked its throwaway database');
    assert.equal(r.ownership, null);
  });
}

test('D8531 part 2: a timeout while the database is being created leaves the cleanup unconfirmed when its delete fails', () => {
  const r = drill({ ...PROOF, SIGNAL_AT: 'create', SIGNAL: 'SIGTERM', FAIL_DELETE: '1' });
  assert.equal(r.status, 143, r.out);
  assert.deepEqual([r.marker.correctness.result, r.marker.cleanup.result, r.marker.recovery_proven], ['incomplete', 'unconfirmed', false]);
  assert.match(r.marker.cleanup.database, /^dr-drill-[0-9]{12}-123-1-db$/);
  assert.match(r.ownership, /^dr-drill-[0-9]{12}-123-1-db$/, 'the exact-run fallback lost the name it must retry');
});

test('D8531 part 2: a runner lost outright (SIGKILL) leaves this run’s provisional marker, not an earlier proof', () => {
  const r = drill({ ...PROOF, SIGNAL_AT: 'import', SIGNAL: 'SIGKILL' });
  assert.equal(r.signal ?? r.status, r.signal ? 'SIGKILL' : 137, r.out);
  assert.equal(PUTS(r), 1, 'only the provisional marker can have been written');
  assert.deepEqual([r.marker.outcome, r.marker.exit_code, r.marker.correctness.result, r.marker.correctness.code],
    ['failed', 5, 'incomplete', 'no_terminal_result']);
  assert.deepEqual([r.marker.cleanup.result, r.marker.recovery_proven, r.marker.rto_met], ['pending', false, null]);
  assert.equal(r.marker.verdict, 'incomplete: this run has recorded no terminal result; nothing is proven');
});

test('D8531 part 2: the provisional marker is published before the database is created', () => {
  const r = drill(PROOF);
  const create = r.calls.findIndex((c) => c[0] === 'd1' && c[1] === 'create');
  const firstPut = r.calls.findIndex((c) => c[0] === 'r2' && c[2] === 'put' && c[3] === 'studioos-backups/drill-d1.json');
  assert.ok(firstPut >= 0 && firstPut < create, `marker put at ${firstPut}, create at ${create}`);
  assert.equal(PUTS(r), 2, 'the provisional marker, then the final one');
});

test('D8531 part 2: a second cancel during the cleanup cannot cut the marker short', () => {
  const r = drill({ ...PROOF, SIGNAL_AT: 'import', SIGNAL: 'SIGINT', SIGNAL_AGAIN: '1' });
  assert.equal(r.status, 130, r.out);
  assert.equal(PUTS(r), 2, 'the final marker was not written after the second signal');
  assert.deepEqual([r.marker.correctness.result, r.marker.cleanup.result, r.marker.recovery_proven], ['incomplete', 'confirmed', false]);
});
