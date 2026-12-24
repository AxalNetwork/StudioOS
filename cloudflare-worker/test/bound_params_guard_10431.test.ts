/**
 * D10431: no statement binds more than D1's 100 parameters.
 *
 * node:sqlite accepts far more than D1, so these tests count the parameters each
 * statement binds instead of relying on the engine to refuse. They also run the
 * guard, `scripts/check-bound-params.mjs`, on fixture source.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/bound_params_guard_10431.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { D1_MAX_BOUND_PARAMS, JSON_LIST_IN, boundChunks, jsonList } from '../src/util/boundParams.ts';
import { compare, inventory, readRecord, sitesIn } from '../../scripts/check-bound-params.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, kind TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO t (id, project_id, kind) VALUES (?, ?, ?)');
  for (let id = 1; id <= 400; id++) insert.run(id, id % 3 === 0 ? 2 : 1, id % 2 ? 'odd' : 'even');
  return db;
}
const ids = Array.from({ length: 250 }, (_, i) => i * 2 + 1); // 250 ids, 1..499 odd; rows exist for 200 of them
const parameters = (sql: string) => (sql.match(/\?/g) ?? []).length;
/** D1's limit, written out here so a change to the helper's constant cannot move it. */
const D1_LIMIT = 100;

test('250 ids and two other parameters: every chunk binds at most 100, and together they return the rows of one query', () => {
  const db = fixture();
  try {
    const chunks = boundChunks(ids, 2);
    assert.equal(D1_MAX_BOUND_PARAMS, D1_LIMIT);
    assert.equal(chunks.length, 3, '98 + 98 + 54');
    const got: unknown[] = [];
    for (const { values, placeholders } of chunks) {
      const sql = `SELECT id FROM t WHERE project_id = ? AND kind = ? AND id IN (${placeholders}) ORDER BY id`;
      const binds = [1, 'odd', ...values];
      assert.equal(parameters(sql), binds.length);
      assert.ok(binds.length <= D1_LIMIT, `a chunk binds ${binds.length}`);
      got.push(...db.prepare(sql).all(...binds).map((r: any) => r.id));
    }
    const once = db.prepare(`SELECT id FROM t WHERE project_id = ? AND kind = ? AND id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`)
      .all(1, 'odd', ...ids).map((r: any) => r.id);
    assert.ok(once.length > 100, 'the unchunked query reads more rows than one chunk could hold');
    assert.deepEqual(got, once);
    assert.deepEqual(chunks.flatMap((c) => c.values), ids, 'every id once, in order');
  } finally { db.close(); }
});

test('the json_each form binds the whole list as one parameter and keeps ORDER BY and LIMIT across it', () => {
  const db = fixture();
  try {
    const sql = `SELECT id FROM t WHERE project_id = ? AND id ${JSON_LIST_IN} ORDER BY id DESC LIMIT 5`;
    assert.equal(parameters(sql), 2);
    const rows = db.prepare(sql).all(1, jsonList(ids)).map((r: any) => r.id);
    const once = db.prepare(`SELECT id FROM t WHERE project_id = ? AND id IN (${ids.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT 5`)
      .all(1, ...ids).map((r: any) => r.id);
    assert.deepEqual(rows, once);
    assert.throws(() => jsonList([1, Number.NaN]), TypeError);
  } finally { db.close(); }
});

test('an empty list builds no statement and no IN ()', () => {
  assert.deepEqual(boundChunks([], 2), []);
  assert.throws(() => boundChunks([1], 100), RangeError, 'a statement with 100 other binds has no room for a list');
  assert.throws(() => boundChunks([1], -1), RangeError);
});

test('the guard finds an array-sized placeholder list in every shape, and passes one through the helper or behind a visible cap', () => {
  assert.deepEqual(sitesIn("const ph = ids.map(() => '?').join(',');").map((s) => s.site), ['ids']);
  assert.deepEqual(sitesIn('const ph = rows.map((_) => "(?, ?)").join(", ");').map((s) => s.site), ['rows']);
  assert.deepEqual(sitesIn("const ph = Array(n).fill('?').join(',');").map((s) => s.site), ['Array(n)']);
  assert.deepEqual(sitesIn("const ph = (n: number) => Array.from({ length: n }, () => '?').join(', ');").map((s) => s.site), ['Array.from({length:n}']);
  assert.deepEqual(sitesIn('const sql = `IN (${[...ids].map(() => `?`).join(",")})`;').map((s) => s.site), ['[...ids]']);
  assert.deepEqual(sitesIn("// bound-params: at most 25 (MAX_TOLD)\nconst ph = ids.map(() => '?').join(',');"), [], 'a cap on the line above');
  assert.deepEqual(sitesIn("const ph = ids.map(() => '?').join(','); // bound-params: LIMIT 50 above"), [], 'a cap on the line');
  assert.deepEqual(sitesIn("const sets = cols.map((c) => `${c} = ?`).join(', ');"), [], 'a column list is not an array-sized id list');
  assert.deepEqual(sitesIn("for (const { placeholders } of boundChunks(ids, 1)) {}"), [], 'the helper');
});

test('on fixture source the guard fails a new uncapped list and passes the same list through the helper', () => {
  const root = mkdtempSync(join(tmpdir(), 'bound-params-10431-'));
  try {
    mkdirSync(join(root, 'cloudflare-worker/src/routes'), { recursive: true });
    const file = join(root, 'cloudflare-worker/src/routes/fixture.ts');
    writeFileSync(file, "export const read = (env: any, ids: number[]) => env.DB.prepare(`SELECT * FROM t WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();\n");
    const bad = compare(inventory(root), {});
    assert.deepEqual(bad.grown.map((g) => [g.file, g.now]), [['routes/fixture.ts', 1]]);
    writeFileSync(file, "import { boundChunks } from '../util/boundParams';\nexport const read = (env: any, ids: number[]) => Promise.all(boundChunks(ids).map(({ values, placeholders }) => env.DB.prepare(`SELECT * FROM t WHERE id IN (${placeholders})`).bind(...values).all()));\n");
    assert.deepEqual(compare(inventory(root), {}), { grown: [], shrunk: [] });
    // A site on record passes; one more than on record fails; one fewer asks for the record to be lowered.
    writeFileSync(file, "const a = ids.map(() => '?');\nconst b = more.map(() => '?');\n");
    assert.equal(compare(inventory(root), { 'routes/fixture.ts': [{ site: 'ids' }] }).grown.length, 1);
    assert.equal(compare(inventory(root), { 'routes/fixture.ts': [{ site: 'ids' }, { site: 'more' }, { site: 'x' }] }).shrunk.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the record is read once: absent is empty, and anything else unreadable stops the guard', () => {
  const root = mkdtempSync(join(tmpdir(), 'bound-record-10431-'));
  try {
    const path = join(root, 'record.json');
    assert.deepEqual(readRecord(path), { files: {} });
    writeFileSync(path, '{"files":{"a.ts":[]}}');
    assert.deepEqual(readRecord(path), { files: { 'a.ts': [] } });
    writeFileSync(path, '{"files":');
    assert.throws(() => readRecord(path), SyntaxError, 'a cut-off record is never read as empty');
    assert.throws(() => readRecord(root), /EISDIR/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
