/**
 * #10417: `d1Over` (`_d1_sqlite.mjs`), the D1 stand-in most Worker tests run on,
 * answers the same statements the way a local D1 does (Miniflare, the engine
 * `wrangler dev` uses, as `compound_select_d1_9170.test.ts` already runs).
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/d1_sqlite_contract.test.ts
 *
 * Each case runs on a fresh pair of engines with the same schema and rows, and
 * compares what the helper models: `success`, `results` and `meta.changes`,
 * `meta.last_row_id` and `meta.changed_db`. What it does not model is named
 * below, each in its own case, so a change on either side shows here. Every row
 * is synthetic; nothing reaches a remote database.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { d1Over } from './_d1_sqlite.mjs';

const SCHEMA = 'CREATE TABLE t (id INTEGER PRIMARY KEY, k TEXT NOT NULL UNIQUE, v INTEGER NOT NULL)';
const SEED = "INSERT INTO t (k, v) VALUES ('a', 1), ('b', 2)";
const MODELLED = ['changes', 'last_row_id', 'changed_db'];
/** D1's own meta fields that the helper does not carry. */
const NOT_MODELLED = ['rows_read', 'rows_written', 'total_attempts', 'duration', 'size_after', 'served_by', 'served_by_region', 'served_by_primary', 'timings'];

async function pair() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA); db.exec(SEED);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, compatibilityDate: '2026-01-01', d1Databases: ['DB'],
    script: 'export default { fetch() { return new Response(null); } };',
  }) as any);
  const d1: any = await mf.getD1Database('DB');
  await d1.prepare(SCHEMA).run();
  await d1.prepare(SEED).run();
  return { helper: d1Over(db), d1, close: async () => { db.close(); await mf.dispose(); } };
}

/** The part of a D1 result the helper models; anything else is checked by name. */
const modelled = (r: any) => (r && typeof r === 'object' && 'success' in r
  ? { success: r.success, results: r.results, meta: Object.fromEntries(MODELLED.map((k) => [k, r.meta?.[k]])) }
  : r);
// Rows compare by value: node:sqlite gives null-prototype rows where D1 gives plain objects (named below).
const deep = (v: any): any => JSON.parse(JSON.stringify(Array.isArray(v) ? v.map(deep) : modelled(v)) ?? 'null');

/** Runs `body` on both engines and returns [helper's answer, D1's answer]. */
async function both(body: (D: any) => Promise<any>) {
  const { helper, d1, close } = await pair();
  try { return [deep(await body(helper)), deep(await body(d1))]; } finally { await close(); }
}
const rowsOf = async (D: any) => (await D.prepare('SELECT k, v FROM t ORDER BY id').all()).results;

test('two statements bound from one template keep their own parameters', async () => {
  const [h, d] = await both(async (D) => {
    const s = D.prepare('SELECT v FROM t WHERE k = ?');
    const a = s.bind('a'), b = s.bind('b');
    return [await a.first('v'), await b.first('v'), await a.all()];
  });
  assert.deepEqual(d[0], 1); assert.deepEqual(d[1], 2);
  assert.deepEqual(h, d);
});

test('binding does not change the template: it can still be bound again', async () => {
  const [h, d] = await both(async (D) => {
    const s = D.prepare('SELECT v FROM t WHERE k = ?');
    s.bind('b');
    return s.bind('a').first('v');
  });
  assert.equal(d, 1);
  assert.deepEqual(h, d);
});

test('two writes from one template in one batch write two rows', async () => {
  const [h, d] = await both(async (D) => {
    const s = D.prepare('INSERT INTO t (k, v) VALUES (?, ?)');
    const out = await D.batch([s.bind('c', 3), s.bind('d', 4)]);
    return [out, await rowsOf(D)];
  });
  assert.deepEqual(d[1].map((r: any) => r.k), ['a', 'b', 'c', 'd']);
  assert.deepEqual(h, d);
});

test('two reads in one batch return their own rows, in order', async () => {
  const [h, d] = await both(async (D) => {
    const s = D.prepare('SELECT v FROM t WHERE k = ?');
    return D.batch([s.bind('b'), s.bind('a')]);
  });
  assert.deepEqual(d.map((r: any) => r.results), [[{ v: 2 }], [{ v: 1 }]]);
  assert.deepEqual(h, d);
});

test('a read after a write in one batch sees the write', async () => {
  const [h, d] = await both((D) => D.batch([
    D.prepare('INSERT INTO t (k, v) VALUES (?, ?)').bind('e', 5),
    D.prepare('SELECT v FROM t WHERE k = ?').bind('e'),
  ]));
  assert.deepEqual(d[1].results, [{ v: 5 }]);
  assert.deepEqual(h, d);
});

test('a read through run() returns its rows and counts no change', async () => {
  const [h, d] = await both(async (D) => {
    await D.prepare('UPDATE t SET v = v + 1').run(); // a write before it, whose count must not carry over
    return D.prepare('SELECT k FROM t ORDER BY id').run();
  });
  assert.deepEqual(d.results, [{ k: 'a' }, { k: 'b' }]);
  assert.equal(d.meta.changes, 0);
  assert.deepEqual(h, d);
});

test('a write through all() or run() reports its change metadata', async () => {
  const [h, d] = await both(async (D) => [
    await D.prepare('UPDATE t SET v = v + 1').all(),
    await D.prepare('INSERT INTO t (k, v) VALUES (?, ?)').bind('z', 9).run(),
    await D.prepare('UPDATE t SET v = 0 WHERE k = ?').bind('absent').run(),
  ]);
  assert.deepEqual(d.map((r: any) => [r.meta.changes, r.meta.changed_db]), [[2, true], [1, true], [0, false]]);
  assert.equal(d[1].meta.last_row_id, 3);
  assert.deepEqual(h, d);
});

test('D517: an ignored INSERT … RETURNING counts no change and returns no row', async () => {
  const [h, d] = await both((D) => D.batch([
    D.prepare('INSERT OR IGNORE INTO t (k, v) VALUES (?, ?) RETURNING id').bind('a', 9),
    D.prepare('INSERT OR IGNORE INTO t (k, v) VALUES (?, ?) RETURNING id').bind('y', 8),
  ]));
  assert.deepEqual(d.map((r: any) => [r.results.length, r.meta.changes]), [[0, 0], [1, 1]]);
  assert.deepEqual(h, d);
});

test('a duplicate key in a batch rolls back every statement of it', async () => {
  const [h, d] = await both(async (D) => {
    let error = '';
    try {
      await D.batch([
        D.prepare('INSERT INTO t (k, v) VALUES (?, ?)').bind('f', 6),
        D.prepare('UPDATE t SET v = 99 WHERE k = ?').bind('b'),
        D.prepare('INSERT INTO t (k, v) VALUES (?, ?)').bind('a', 9),
      ]);
    } catch (e: any) { error = String(e.message); }
    return [/UNIQUE constraint failed: t\.k/.test(error), await rowsOf(D)];
  });
  assert.deepEqual(d, [true, [{ k: 'a', v: 1 }, { k: 'b', v: 2 }]]);
  assert.deepEqual(h, d);
});

test('a statement that fails is never run a second time, so a guarded audit cannot slip through', async () => {
  // SQLite resets changes() after a failed statement. A second attempt of
  // `INSERT … WHERE changes() = 1` would then insert nothing and succeed where
  // D1 fails: the #10417 helper once retried a failed all() through run().
  const [h, d] = await both(async (D) => {
    await D.prepare('CREATE TABLE log (k TEXT NOT NULL)').run();
    await D.prepare("CREATE TRIGGER no_log BEFORE INSERT ON log BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END").run();
    const guarded = () => D.prepare('INSERT INTO log (k) SELECT ? WHERE changes() = 1').bind('x');
    const failure = async (work: () => Promise<unknown>) => {
      try { await work(); return 'no error'; } catch (e: any) { return /synthetic audit failure/.test(String(e.message)) ? 'audit failed' : String(e.message); }
    };
    const inBatch = await failure(() => D.batch([D.prepare('DELETE FROM t WHERE k = ? RETURNING id').bind('a'), guarded()]));
    await D.prepare("UPDATE t SET v = v WHERE k = 'b'").run();
    const alone = await failure(() => guarded().run());
    return [inBatch, alone, await rowsOf(D)];
  });
  assert.deepEqual(d, ['audit failed', 'audit failed', [{ k: 'a', v: 1 }, { k: 'b', v: 2 }]]);
  assert.deepEqual(h, d);
});

test('NAMED DIFFERENCE: a missing column refuses on both; D1 wraps the same SQLite message', async () => {
  const { helper, d1, close } = await pair();
  try {
    const message = async (D: any) => {
      try { await D.prepare('SELECT nope FROM t').all(); return 'no error'; } catch (e: any) { return String(e.message); }
    };
    const h = await message(helper), d = await message(d1);
    assert.equal(h, 'no such column: nope');
    assert.match(d, /^D1_ERROR: no such column: nope\b.*SQLITE_ERROR$/);
    assert.ok(d.includes(h), 'a test that matches SQLite\'s own text matches on both');
  } finally { await close(); }
});

test('NAMED DIFFERENCE: D1 meta counters the helper does not model', async () => {
  const { helper, d1, close } = await pair();
  try {
    const h = await helper.prepare('SELECT k FROM t').all();
    const d = await d1.prepare('SELECT k FROM t').all();
    assert.deepEqual(Object.keys(h.meta).sort(), [...MODELLED].sort());
    for (const key of ['rows_read', 'rows_written', 'total_attempts']) assert.ok(key in d.meta, `local D1 still reports ${key}`);
    assert.ok(Object.keys(d.meta).every((k) => MODELLED.includes(k) || NOT_MODELLED.includes(k)),
      `a D1 meta field this file does not name: ${Object.keys(d.meta).filter((k) => !MODELLED.includes(k) && !NOT_MODELLED.includes(k))}`);
  } finally { await close(); }
});

test('NAMED DIFFERENCE: the helper\'s rows have no prototype; D1\'s are plain objects', async () => {
  const { helper, d1, close } = await pair();
  try {
    const [h] = (await helper.prepare('SELECT k FROM t ORDER BY id').all()).results;
    const [d] = (await d1.prepare('SELECT k FROM t ORDER BY id').all()).results;
    assert.equal(Object.getPrototypeOf(h), null);
    assert.equal(Object.getPrototypeOf(d), Object.prototype);
    assert.deepEqual({ ...h }, d, 'the same values; only the prototype differs');
  } finally { await close(); }
});
