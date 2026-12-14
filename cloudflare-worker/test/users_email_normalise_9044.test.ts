// D9044 (#9044) — the users.email backfill and unique lower(email) index. Builds the schema as it stood before
// 202612021828_9044_users_email_normalise.sql (a private copy of the cached build, `openSchema({ below })`), seeds rows, then runs that one file the
// way D1 does, as one transaction that rolls back whole on its first error (DEPLOY.md §4c). Pins: a mixed-case and a
// space-padded address become lower(trim(...)); re-running changes nothing; after it a case variant is refused with a
// UNIQUE error; and a case or whitespace collision present before it makes the file fail with neither row changed.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, openSchema, schemaPath } from './_schema_once.mjs';
import { migrationNumber } from '../../scripts/lib/migrationPlan.mjs';

const FILE = '202612021828_9044_users_email_normalise.sql';
const MIGRATION = readFileSync(new URL(`../sql/migrations/${FILE}`, import.meta.url), 'utf8');
const BELOW = migrationNumber(FILE);

// Every copy a test opens is closed when the test ends, which also deletes its file (D5503), so a run never
// holds more than one test's copies on disk.
const open: DatabaseSync[] = [];
const opened: string[] = [];
const fileOf = (db: DatabaseSync) => (db.prepare('PRAGMA database_list').all() as { name: string; file: string }[]).find((r) => r.name === 'main')!.file;
function track(db: DatabaseSync): DatabaseSync {
  open.push(db);
  opened.push(fileOf(db));
  return db;
}
afterEach(() => { for (const db of open.splice(0)) db.close(); });

// The schema before this migration, built once and copied into a fresh handle per test.
function before(): DatabaseSync {
  return track(openSchema({ below: BELOW }, SCHEMA_OPTIONS as any));
}

// The migrated schema, as every other Worker test sees it.
function after(): DatabaseSync {
  return track(openSchema({}, SCHEMA_OPTIONS as any));
}

// D1 applies a `--file` batch as one implicit transaction: all of it or none.
function applyAsD1(db: DatabaseSync): void {
  db.exec('BEGIN');
  try {
    db.exec(MIGRATION);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function seed(db: DatabaseSync, email: string, name: string): number {
  const r = db.prepare('INSERT INTO users (email, name) VALUES (?, ?)').run(email, name);
  return Number(r.lastInsertRowid);
}

const emailOf = (db: DatabaseSync, id: number) =>
  (db.prepare('SELECT email FROM users WHERE id = ?').get(id) as { email: string }).email;

const indexSql = (db: DatabaseSync) =>
  (db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = 'idx_users_email_lower'").get() as { sql: string } | undefined)?.sql;

test('a fresh build lowercases a mixed-case address and trims a padded one, leaving normalised rows alone', () => {
  const db = before();
  const jane = seed(db, 'Jane@x.com', 'Jane');
  const padded = seed(db, '  Pat.Doe@Example.test \t', 'Pat');
  const clean = seed(db, 'sam@example.test', 'Sam');
  applyAsD1(db);
  assert.equal(emailOf(db, jane), 'jane@x.com');
  assert.equal(emailOf(db, padded), 'pat.doe@example.test');
  assert.equal(emailOf(db, clean), 'sam@example.test');
  const dirty = db.prepare('SELECT COUNT(*) AS n FROM users WHERE email <> lower(trim(email))').get() as { n: number };
  assert.equal(dirty.n, 0);
});

test('the migration creates a UNIQUE index on lower(email), and re-running it changes nothing', () => {
  const db = before();
  const jane = seed(db, 'Jane@x.com', 'Jane');
  applyAsD1(db);
  assert.match(indexSql(db) ?? '', /^CREATE UNIQUE INDEX idx_users_email_lower ON users\s*\(\s*lower\(email\)\s*\)$/i);
  const changesBefore = db.prepare('SELECT total_changes() AS n').get() as { n: number };
  applyAsD1(db);
  const changesAfter = db.prepare('SELECT total_changes() AS n').get() as { n: number };
  assert.equal(changesAfter.n, changesBefore.n, 'a replay rewrote rows');
  assert.equal(emailOf(db, jane), 'jane@x.com');
});

test('after the migration a case-variant duplicate is refused with a UNIQUE error', () => {
  const db = after();
  assert.ok(indexSql(db), 'the migrated schema carries idx_users_email_lower');
  seed(db, 'jane@x.com', 'Jane');
  assert.throws(() => seed(db, 'JANE@x.com', 'Jane again'), /UNIQUE constraint failed/);
  // A different mailbox is still accepted.
  seed(db, 'june@x.com', 'June');
});

test('the Worker\'s LOWER(email) lookup is served from the new index instead of scanning users', () => {
  const db = after();
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM users WHERE LOWER(email) = ? ORDER BY id LIMIT 1').all('jane@x.com') as { detail: string }[];
  assert.ok(plan.some((r) => /USING INDEX idx_users_email_lower/.test(r.detail)), JSON.stringify(plan));
});

test('a case collision present before the migration fails it, with neither row changed and no index left', () => {
  const db = before();
  const upper = seed(db, 'Jane@x.com', 'Jane');
  const lower = seed(db, 'jane@x.com', 'Jane too');
  const other = seed(db, 'Sam@Example.test', 'Sam');
  assert.throws(() => applyAsD1(db), /UNIQUE constraint failed/);
  assert.equal(emailOf(db, upper), 'Jane@x.com');
  assert.equal(emailOf(db, lower), 'jane@x.com');
  assert.equal(emailOf(db, other), 'Sam@Example.test', 'an unrelated row was rewritten despite the collision');
  assert.equal(indexSql(db), undefined);
});

test('the unique index is created before any row is rewritten, so a case collision fails the file at its first statement', () => {
  const statements = MIGRATION.split('\n').filter((l) => !l.startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
  assert.match(statements[0], /^CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users\(lower\(email\)\)$/);
  assert.match(statements[1], /^UPDATE users SET email = lower\(trim\(email, char\(32, 9, 10, 11, 12, 13\)\)\)\s+WHERE email <> lower\(trim\(email, char\(32, 9, 10, 11, 12, 13\)\)\)$/);
  assert.equal(statements.length, 2);
  // Without the transaction, the index alone still refuses the collision before the UPDATE runs.
  const db = before();
  const upper = seed(db, 'Jane@x.com', 'Jane');
  seed(db, 'jane@x.com', 'Jane too');
  const padded = seed(db, ' Pat@Example.test', 'Pat');
  assert.throws(() => db.exec(statements[0]), /UNIQUE constraint failed/);
  assert.equal(emailOf(db, upper), 'Jane@x.com');
  assert.equal(emailOf(db, padded), ' Pat@Example.test');
});

test('a whitespace-only collision present before the migration fails it, with neither row changed', () => {
  const db = before();
  const padded = seed(db, ' jane@x.com', 'Jane');
  const plain = seed(db, 'jane@x.com', 'Jane too');
  const other = seed(db, 'Sam@Example.test', 'Sam');
  assert.throws(() => applyAsD1(db), /UNIQUE constraint failed/);
  assert.equal(emailOf(db, padded), ' jane@x.com');
  assert.equal(emailOf(db, plain), 'jane@x.com');
  assert.equal(emailOf(db, other), 'Sam@Example.test');
  assert.equal(indexSql(db), undefined);
});

test('the users table gains no column (it is at D1\'s 100-column limit)', () => {
  const pre = before();
  const post = after();
  const cols = (db: DatabaseSync) => (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(cols(post), cols(pre));
});

test('each handle is a private copy of its own cached build: a write in one is invisible to another, and the cache is untouched', () => {
  const digest = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
  const cachedBelow = schemaPath({ below: BELOW });
  const cachedFull = schemaPath({});
  assert.notEqual(cachedBelow, cachedFull, 'the two variants never share a cached file');
  const sums = [digest(cachedBelow), digest(cachedFull)];
  const a = before();
  const b = before();
  const c = after();
  assert.equal(new Set([fileOf(a), fileOf(b), fileOf(c), cachedBelow, cachedFull]).size, 5, 'every handle has its own file');
  const id = seed(a, 'isolated@example.test', 'Isolated');
  assert.equal((b.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(id) as { n: number }).n, 0);
  assert.equal((c.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(id) as { n: number }).n, 0);
  applyAsD1(a);
  assert.equal(indexSql(b), undefined, 'migrating one copy leaves another unmigrated');
  assert.deepEqual([digest(cachedBelow), digest(cachedFull)], sums, 'neither cached build changed');
});

test('cleanup: every copy an earlier test opened has been closed and deleted', () => {
  assert.ok(opened.length >= 12, `the earlier tests opened their copies (${opened.length})`);
  assert.deepEqual(opened.filter((f) => existsSync(f)), [], 'no copy is left on disk');
});
