/**
 * D10471 (#10471): what a retry does to each pending migration whose SQL committed and whose ledger row was never
 * written, in the state that retry really meets: the files before it recorded, no later file applied. Small synthetic
 * schemas on node:sqlite, no Worker. The whole rehearsal, Worker included, is in
 * `scripts/release-window-rehearsal.test.mjs`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LEDGER_DDL, checksum } from './migrationPlan.mjs';
import { DB_OPTIONS, applyPending, fingerprint, fingerprintDiff, readLedger, renderReport, replayAtPrefix } from './releaseWindow.mjs';

const HELD = { name: '209901010000_1_held.sql', sql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);' };
const files = (...sqls) => [HELD, ...sqls.map((sql, i) => ({ name: `20990101000${i + 1}_1_pending_${i + 1}.sql`, sql }))]
  .map((f) => ({ ...f, path: null, checksum: checksum(f.sql) }));

/** Run `fn` on a database that holds HELD, its ledger row and one note. */
function withDatabase(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'release-window-replay-'));
  const file = join(dir, 'db.sqlite');
  const db = new DatabaseSync(file, DB_OPTIONS);
  try {
    db.exec(`${LEDGER_DDL}\n${HELD.sql}\nINSERT INTO notes (body) VALUES ('kept');`);
    db.prepare('INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)').run(HELD.name, checksum(HELD.sql));
  } finally { db.close(); }
  try { return fn(file); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const replay = (...sqls) => withDatabase((file) => replayAtPrefix(file, files(...sqls)));
const outcomes = (rows) => rows.map((r) => r.outcome);

test('a file that is safe to run twice converges', () => {
  assert.deepEqual(replay('CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY);\nCREATE INDEX IF NOT EXISTS idx_tags ON tags (id);'),
    [{ file: '209901010001_1_pending_1.sql', outcome: 'converges' }]);
});

test('a plain added column is adopted, as the production runner adopts it (D8936), with its columns named', () => {
  assert.deepEqual(replay('ALTER TABLE notes ADD COLUMN topic TEXT;\nCREATE INDEX IF NOT EXISTS idx_topic ON notes (topic);'),
    [{ file: '209901010001_1_pending_1.sql', outcome: 'adopted', columns: ['notes.topic'] }]);
});

test('a refused file names the statement and the error, and leaves nothing behind', () => {
  const [created] = replay('-- a comment; with a semicolon\nCREATE INDEX IF NOT EXISTS idx_body ON notes (body);\nCREATE TABLE tags (id INTEGER PRIMARY KEY);');
  assert.equal(created.outcome, 'refused');
  assert.equal(created.statement, 'CREATE TABLE tags (id INTEGER PRIMARY KEY);');
  assert.match(created.error, /table tags already exists/);
  // The runner refuses to adopt a column another statement of the file writes.
  const [backfill] = replay("ALTER TABLE notes ADD COLUMN topic TEXT;\nUPDATE notes SET topic = 'none';");
  assert.equal(backfill.outcome, 'refused');
  assert.equal(backfill.statement, 'ALTER TABLE notes ADD COLUMN topic TEXT;');
  assert.match(backfill.error, /not adopted \(D8936\)/);
  // Adopted, and then the rest of the file is refused: the statement named is the one in the rest.
  const [rest] = replay('ALTER TABLE notes ADD COLUMN topic TEXT;\nCREATE TABLE tags (id INTEGER PRIMARY KEY);');
  assert.deepEqual([rest.outcome, rest.statement], ['refused', 'CREATE TABLE tags (id INTEGER PRIMARY KEY);']);
});

test('a second application that alters rows is changed, whether the file ran whole or through adoption', () => {
  const [whole] = replay("INSERT INTO notes (body) VALUES ('again');");
  assert.deepEqual([whole.outcome, whole.changed], ['changed', ['table notes']]);
  const [adopting] = replay("ALTER TABLE notes ADD COLUMN topic TEXT;\nINSERT INTO notes (body) VALUES ('again');");
  assert.deepEqual([adopting.outcome, adopting.changed, adopting.columns], ['changed', ['table notes'], ['notes.topic']]);
});

test('each file is retried before the later ones apply, which can hide an unsafe retry or invent one', () => {
  // On the fully migrated schema the unique index refuses the second INSERT, and the unsafe retry looks refused.
  const hidden = replay("CREATE TABLE IF NOT EXISTS seeds (k TEXT);\nINSERT INTO seeds (k) VALUES ('once');", 'CREATE UNIQUE INDEX IF NOT EXISTS idx_seeds ON seeds (k);');
  assert.deepEqual(outcomes(hidden), ['changed', 'converges']);
  assert.deepEqual(hidden[0].changed, ['table seeds']);
  // On the fully migrated schema the renamed column is gone, and a safe retry looks as if it changed the table.
  assert.deepEqual(outcomes(replay('ALTER TABLE notes ADD COLUMN topic TEXT;', 'ALTER TABLE notes RENAME COLUMN topic TO subject;')), ['adopted', 'refused']);
});

test('every pending file has exactly one outcome, in the runner\'s order, and the retries leave the plain run\'s result', () => {
  const set = files('ALTER TABLE notes ADD COLUMN topic TEXT;', "INSERT INTO notes (body) VALUES ('again');", 'CREATE TABLE tags (id INTEGER PRIMARY KEY);');
  withDatabase((replayed) => withDatabase((plain) => {
    assert.deepEqual(replayAtPrefix(replayed, set).map((r) => [r.file, r.outcome]),
      [[set[1].name, 'adopted'], [set[2].name, 'changed'], [set[3].name, 'refused']]);
    assert.equal(applyPending(plain, set).failure, null);
    const [a, b] = [replayed, plain].map((f) => new DatabaseSync(f, DB_OPTIONS));
    try {
      assert.deepEqual(fingerprintDiff(fingerprint(a), fingerprint(b)).filter((k) => k !== 'table schema_migrations'), []);
      assert.deepEqual([...readLedger(a)].sort(), [...readLedger(b)].sort());
    } finally { a.close(); b.close(); }
  }));
  assert.deepEqual(replay(), [], 'nothing pending is nothing to retry');
});

test('a retry that would not start at the interrupted file is an error, not an outcome', () => {
  // Out of order: the runner would take the first file with no row, which is not the one that was interrupted.
  const [held, first, second] = files('CREATE TABLE IF NOT EXISTS a (id INTEGER);', 'CREATE TABLE IF NOT EXISTS b (id INTEGER);');
  let reads = 0;
  const shifting = { *[Symbol.iterator]() { yield* (reads++ ? [held, second, first] : [held, first, second]); } };
  withDatabase((file) => assert.throws(() => replayAtPrefix(file, shifting), /the runner would retry 209901010002_1_pending_2\.sql here, not 209901010001_1_pending_1\.sql/));
});

test('the report gives every file its outcome and sends a refused one to the runbook', () => {
  const report = (rows) => renderReport({ verdict: 'pass', migrations: [], steps: { 4: { ok: true, replay: rows } }, forward_fixes: [], durable_objects: [], notes: [] });
  const text = report(replay('ALTER TABLE notes ADD COLUMN topic TEXT;', 'CREATE TABLE IF NOT EXISTS seen (id INTEGER);', 'CREATE TABLE tags (id INTEGER PRIMARY KEY);', "INSERT INTO notes (body) VALUES ('again');"));
  assert.match(text, /pending_1\.sql` \| adopted \| columns already present: notes\.topic \|/);
  assert.match(text, /pending_2\.sql` \| converges \| {2}\|/);
  assert.match(text, /pending_3\.sql` \| refused \| at `CREATE TABLE tags \(id INTEGER PRIMARY KEY\);`: table tags already exists \|/);
  assert.match(text, /pending_4\.sql` \| changed \| table notes \|/);
  assert.match(text, /DEPLOY\.md §4 \(g\)/);
  assert.doesNotMatch(report(replay('ALTER TABLE notes ADD COLUMN topic TEXT;')), /§4 \(g\)/);
});
