// D10470 (#10470): the row evidence both rehearsals compare by.
//
//   node --test scripts/lib/rowEvidence.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { evidenceDigest, evidenceQuery, sameEvidence, tableEvidence } from './rowEvidence.mjs';
import { fingerprint, fingerprintDiff, relationshipChanges, relationships, unreadableIn } from './releaseWindow.mjs';

/** A database holding `values`, each written as an SQL literal, in an untyped column. */
function holding(...values) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v)');
  values.forEach((v, i) => db.exec(`INSERT INTO t VALUES (${i}, ${v})`));
  return db;
}
/** Reading `v` overflows, so the table cannot be read. */
function broken() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (-9223372036854775807 - 1); ALTER TABLE t ADD COLUMN v INTEGER GENERATED ALWAYS AS (abs(n)) VIRTUAL');
  return db;
}
const differ = (a, b) => {
  const [x, y] = [holding(a), holding(b)];
  assert.equal(sameEvidence(tableEvidence(x, 't'), tableEvidence(y, 't')), false, `${a} and ${b}, by the helper`);
  assert.deepEqual(fingerprintDiff(fingerprint(x), fingerprint(y)), ['table t'], `${a} and ${b}, by the fingerprint`);
};

test('integers above 2^53 are read exactly', () => {
  differ('9007199254740992', '9007199254740993');
  differ('9223372036854775807', '9223372036854775806');
});

test('each storage class is its own value', () => {
  differ('1', '1.0');
  differ("'1'", '1');
  differ("'31'", "x'31'");
  differ("x'31'", "'1'");
  differ("''", 'NULL');
  differ("'null:'", 'NULL');
  differ("x''", "''");
  differ('0.1', '0.10000000000000002');
  differ("x'fe'", "x'ff'");
  differ("CAST(x'fe' AS TEXT)", "CAST(x'ff' AS TEXT)");
});

test('the same rows in another order are the same evidence; one more row is not', () => {
  const a = holding('1', '2'); const b = new DatabaseSync(':memory:');
  b.exec('CREATE TABLE t (v, id INTEGER); INSERT INTO t VALUES (2, 1), (1, 0)'); // stored, and read, the other way round
  assert.equal(sameEvidence(tableEvidence(a, 't'), tableEvidence(b, 't')), true);
  assert.equal(tableEvidence(a, 't').rows, 2);
  assert.equal(sameEvidence(tableEvidence(a, 't'), tableEvidence(holding('1', '2', 'NULL'), 't')), false);
  assert.deepEqual(fingerprintDiff(fingerprint(a), fingerprint(holding('1', '2'))), []);
});

test('a table that cannot be read has no digest and is equal to nothing, itself included', () => {
  const db = broken();
  assert.deepEqual(tableEvidence(db, 't'), { unreadable: true });
  assert.equal(sameEvidence(tableEvidence(db, 't'), tableEvidence(db, 't')), false);
  const print = fingerprint(db);
  assert.deepEqual([fingerprintDiff(print, print), unreadableIn(print, print)], [['table t'], ['t']]);
  assert.deepEqual(unreadableIn(fingerprint(holding('1')), fingerprint(holding('1'))), []);
  assert.deepEqual(unreadableIn(fingerprint(holding('1')), print), ['t'], 'one side is enough');
  assert.deepEqual(tableEvidence(db, 'not_there'), { unreadable: true });
});

test('odd names are quoted, a generated column counts, and a value with no storage class is refused', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE "od""d" ("a""b" INTEGER, twice INTEGER GENERATED ALWAYS AS ("a""b" * 2)); INSERT INTO "od""d" VALUES (3)');
  assert.equal(tableEvidence(db, 'od"d').rows, 1);
  assert.deepEqual({ ...db.prepare(evidenceQuery('od"d', ['a"b', 'twice'])).get() }, { 'a"b': 'integer:3', twice: 'integer:6' });
  assert.throws(() => evidenceDigest([{ n: 1 }]), /storage class/);
  assert.throws(() => evidenceDigest([{ n: 'plain' }]), /storage class/);
  assert.throws(() => evidenceQuery('t', []), /no columns/);
  assert.throws(() => evidenceQuery('t', ['a'], { limit: '1; DROP' }), /whole number/);
});

test('relationships: rows with no parent, a key the parent lacks and a parent that is not there, by name and count', () => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  db.exec(`CREATE TABLE p (id INTEGER PRIMARY KEY, code TEXT); CREATE TABLE c (p_id INTEGER REFERENCES p(id));
    CREATE TABLE odd (code TEXT REFERENCES p(code)); CREATE TABLE lost (x INTEGER REFERENCES Gone(id)); CREATE TABLE fine (x INTEGER REFERENCES P(id));
    INSERT INTO c VALUES (7), (8), (NULL);`);
  const before = relationships(db);
  assert.deepEqual([...before.broken], [['c -> p', 2], ['lost -> Gone (no such table)', 1], ['odd -> p (mismatch)', 1]]);
  db.exec('INSERT INTO p (id) VALUES (7); INSERT INTO lost VALUES (1); DROP TABLE fine; CREATE TABLE late (x REFERENCES p(id))');
  const after = relationshipChanges(before, relationships(db));
  assert.deepEqual(after.introduced, [{ relationship: 'lost -> Gone', count: 1 }], 'one fixed row is not one introduced');
  assert.deepEqual(after.changed_tables, ['fine', 'late']);
  assert.equal(after.pre_existing.length, 3);
  db.exec('DROP TABLE c; CREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER REFERENCES p(id) ON DELETE CASCADE)');
  assert.deepEqual(relationshipChanges(before, relationships(db)).changed_tables, ['c', 'fine', 'late']);
});

test('a table whose text changed differs, whatever its rows', () => {
  const a = holding('1'); const b = new DatabaseSync(':memory:');
  b.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v, CHECK (v > 0)); INSERT INTO t VALUES (0, 1)');
  assert.deepEqual(fingerprintDiff(fingerprint(a), fingerprint(b)), ['table t']);
});
