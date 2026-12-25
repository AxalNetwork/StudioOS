/**
 * #4591 — the schema rehearsal's rules, each a way a hosted rehearsal could
 * pass while proving nothing, or touch a database it must not.
 *
 *   node --test scripts/lib/schemaRehearsal.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  rehearsalNames, createdDatabaseId, rehearsalConfig, schemaMap, stripSqlComments, rowCountQueries, countMap, compareRestore, FIXTURE_TABLES,
  normaliseDdl, valueQuery, TABLE_COLUMNS_QUERY, tableColumns, tableValues, VALUE_PAGE_ROWS,
} from './schemaRehearsal.mjs';
import { resolveTarget } from './migrationTargets.mjs';
import { seedStatements, toSqlFile } from './agentSyntheticFixtures.mjs';
import { buildFresh, postCutoffMigrations } from '../check-baseline-drift.mjs';

const UUID = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';

test('a run names two throwaway databases, both rehearsal targets, neither production nor a branch', () => {
  const n = rehearsalNames('run0001');
  assert.equal(n.src.dbName, 'studioos-rehearsal-run0001-src');
  assert.equal(n.dst.dbName, 'studioos-rehearsal-run0001-dst');
  for (const side of [n.src, n.dst]) {
    const t = resolveTarget(['--rehearsal', side.id]);
    assert.equal(t.kind, 'rehearsal');
    assert.equal(t.dbName, side.dbName, 'the runner and the script must name the same database');
  }
  for (const bad of [undefined, '', 'short', 'UPPER0', 'has-dash', 'x'.repeat(21), 'db; drop']) {
    assert.throws(() => rehearsalNames(bad), /run id/, JSON.stringify(bad));
  }
});

test('the generated config declares one rehearsal database and nothing that could reach production', () => {
  const cfg = rehearsalConfig({ dbName: 'studioos-rehearsal-run0001-src', databaseId: UUID });
  assert.match(cfg, /database_name = "studioos-rehearsal-run0001-src"/);
  assert.match(cfg, new RegExp(`database_id = "${UUID}"`));
  assert.equal((cfg.match(/\[\[/g) || []).length, 1, 'exactly one binding table');
  for (const never of ['studioos-db"', 'routes', 'custom_domain', 'axal.vc', '[env.', 'kv_namespaces', 'r2_buckets', 'queues']) {
    assert.ok(!cfg.includes(never), `the rehearsal config must not carry ${never}`);
  }
  assert.throws(() => rehearsalConfig({ dbName: 'studioos-db', databaseId: UUID }), /not a rehearsal database/);
  assert.throws(() => rehearsalConfig({ dbName: 'studioos-fr', databaseId: UUID }), /not a rehearsal database/);
  assert.throws(() => rehearsalConfig({ dbName: 'studioos-rehearsal-run0001-src', databaseId: '' }), /database id/);
});

test('the created database id is read from either form wrangler prints, and its absence is an error', () => {
  assert.equal(createdDatabaseId(`[[d1_databases]]\nbinding = "DB"\ndatabase_name = "x"\ndatabase_id = "${UUID}"`), UUID);
  assert.equal(createdDatabaseId(`{ "d1_databases": [{ "binding": "DB", "database_id": "${UUID}" }] }`), UUID);
  assert.throws(() => createdDatabaseId('Successfully created DB'), /no database_id/);
});

test('comments in stored DDL are not a schema difference, but anything else is', () => {
  // The restore path drops the comments SQLite keeps in CREATE TABLE text
  // (first local rehearsal: same columns, types, defaults and constraints).
  const src = schemaMap([{ type: 'table', name: 't', sql: "CREATE TABLE t (\n  a TEXT NOT NULL,   -- why a exists\n  b TEXT DEFAULT 'x' /* note */\n, c INTEGER)" }]);
  const restored = schemaMap([{ type: 'table', name: 't', sql: "CREATE TABLE t (\n  a TEXT NOT NULL,   \n  b TEXT DEFAULT 'x' \n, c INTEGER)" }]);
  assert.equal(compareRestore({ schema: src, counts: new Map() }, { schema: restored, counts: new Map() }).ok, true);
  const changed = schemaMap([{ type: 'table', name: 't', sql: "CREATE TABLE t (a TEXT NOT NULL, b TEXT DEFAULT 'y', c INTEGER)" }]);
  assert.deepEqual(compareRestore({ schema: src, counts: new Map() }, { schema: changed, counts: new Map() }).sqlDiffers, ['table:t'], 'a changed default is a difference');
  // A `--` inside a quoted default is text, not a comment.
  assert.equal(stripSqlComments("CREATE TABLE t (a TEXT DEFAULT '--keep', b \"x--y\") -- drop"), "CREATE TABLE t (a TEXT DEFAULT '--keep', b \"x--y\") \n");
  assert.notEqual(schemaMap([{ type: 'table', name: 't', sql: "CREATE TABLE t (a DEFAULT '--1')" }]).get('table:t'),
    schemaMap([{ type: 'table', name: 't', sql: "CREATE TABLE t (a DEFAULT '--2')" }]).get('table:t'));
});

test('objects D1 or SQLite make on their own are never compared', () => {
  // D1 adds _cf_KV and SQLite adds sqlite_sequence/sqlite_autoindex_* on its own;
  // either side having them must not read as a schema difference.
  const m = schemaMap([
    { type: 'table', name: 'users', sql: 'CREATE TABLE users (id)' },
    { type: 'table', name: '_cf_KV', sql: 'CREATE TABLE _cf_KV (k)' },
    { type: 'table', name: 'sqlite_sequence', sql: 'CREATE TABLE sqlite_sequence(name,seq)' },
    { type: 'index', name: 'sqlite_autoindex_users_1', sql: null },
  ]);
  assert.deepEqual([...m.keys()], ['table:users']);
});

test('counting refuses a table name it would have to quote its way around', () => {
  const [q, ...more] = rowCountQueries(['users', 'projects', '_cf_KV', 'sqlite_sequence']);
  assert.equal(more.length, 0);
  assert.match(q, /\(SELECT COUNT\(\*\) FROM "projects"\) AS "projects"/);
  assert.ok(!q.includes('_cf_KV') && !q.includes('sqlite_sequence'), 'engine-owned tables are never counted');
  assert.throws(() => rowCountQueries(['users"; DROP TABLE users; --']), /plain identifier/);
  assert.throws(() => rowCountQueries([]), /no tables/);
  // One wide row per batch, never a compound SELECT (D1 refuses six UNION terms).
  const many = Array.from({ length: 450 }, (_, i) => `t${i}`);
  const qs = rowCountQueries(many);
  assert.equal(qs.length, 9, '450 tables in batches of 50');
  for (const x of qs) {
    assert.ok(x.split('(SELECT COUNT(*)').length - 1 <= 50, 'D1 refuses a row of 101 columns; batches stay at 50');
    assert.ok(!/UNION/i.test(x), 'no compound SELECT: D1 caps it at a handful of terms');
  }
});

/** A database built from the committed files in node:sqlite: the shape the hosted run compares. */
function committed() {
  const db = buildFresh(readFileSync('cloudflare-worker/sql/schema_baseline.sql', 'utf8'), postCutoffMigrations(process.cwd()).map((m) => m.sql));
  return db;
}
const snap = (db) => {
  const rows = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','index','view','trigger')").all();
  const tables = rows.filter((r) => r.type === 'table' && !/^(_cf_|sqlite_)/.test(r.name)).map((r) => r.name);
  return { schema: schemaMap(rows), counts: countMap(rowCountQueries(tables).flatMap((q) => db.prepare(q).all())) };
};

test('the synthetic seed applies to the committed schema, fills every fixture table and breaks no foreign key', () => {
  const db = committed();
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(toSqlFile(seedStatements({ run: 'run0001', tenants: 2, agentsPerTenant: 2, tasksPerAgent: 2 })));
  const counts = countMap(rowCountQueries(FIXTURE_TABLES).flatMap((q) => db.prepare(q).all()));
  for (const t of FIXTURE_TABLES) assert.ok(counts.get(t) > 0, `the seed wrote no ${t}`);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const text = toSqlFile(seedStatements({ run: 'run0001', tenants: 2, agentsPerTenant: 2, tasksPerAgent: 2 }));
  const emails = [...text.matchAll(/'([^'@\s/]+@[^'@\s]+\.[a-z]+)'/g)].map((m) => m[1]);
  assert.ok(emails.length > 0, 'the seed writes addresses');
  for (const e of emails) assert.match(e, /@synthetic\.invalid$/, `every address is synthetic: ${e}`);
});

test('a restore that lost a row, an object or a column is reported, and a faithful one passes', () => {
  const src = committed();
  src.exec(toSqlFile(seedStatements({ run: 'run0001', tenants: 1 })));
  const a = snap(src);
  assert.equal(compareRestore(a, snap(src)).ok, true, 'the same database compares equal to itself');

  const lostRow = snap(src); lostRow.counts.set('users', a.counts.get('users') - 1);
  assert.deepEqual(compareRestore(a, lostRow).countDiffers.map((d) => d.table), ['users']);

  const lostObject = snap(src); const k = [...lostObject.schema.keys()].find((x) => x.startsWith('index:'));
  lostObject.schema.delete(k);
  assert.deepEqual(compareRestore(a, lostObject).missing, [k]);

  const changed = snap(src); changed.schema.set('table:users', `${changed.schema.get('table:users')} -- changed`);
  assert.deepEqual(compareRestore(a, changed).sqlDiffers, ['table:users']);

  const extra = snap(src); extra.schema.set('table:surprise', 'CREATE TABLE surprise (x)');
  assert.deepEqual(compareRestore(a, extra).extra, ['table:surprise']);
});

// ── values and quoted defaults (finding 90, 2026-12-13 CI research) ────────

const readValues = (db) => { const columns = tableColumns(db.prepare(TABLE_COLUMNS_QUERY).all()); return new Map([['users', tableValues((sql) => db.prepare(sql).all(), 'users', columns.get('users'), db.prepare('SELECT COUNT(*) n FROM users').get().n)]]); };
function tiny(name, defaultSql, order = [1, 2], n = String) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT DEFAULT ${defaultSql}, n);`);
  for (const id of order) db.exec(`INSERT INTO users VALUES (${id}, '${id === 1 ? name : 'Other'}', ${n(id)})`);
  const rows = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE type = 'table'").all();
  const out = {
    schema: schemaMap(rows),
    counts: countMap(rowCountQueries(['users']).flatMap((q) => db.prepare(q).all())),
    values: readValues(db),
  };
  db.close();
  return out;
}

test('the column query never asks D1 to describe its own tables, which D1 refuses', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users(id INTEGER); CREATE TABLE "_cf_KV"(key TEXT); CREATE TABLE xcf_ours(id INTEGER);');
  assert.deepEqual([...tableColumns(db.prepare(TABLE_COLUMNS_QUERY).all()).keys()], ['users', 'xcf_ours']);
  db.close();
});

test('a restore that changed one stored value is reported by table name, with no row content', () => {
  const a = tiny('Alpha', "'A  B'");
  const cmp = compareRestore(a, tiny('Beta', "'A  B'"));
  assert.equal(cmp.ok, false);
  assert.deepEqual(cmp.valueDiffers, ['users']);
  assert.deepEqual(cmp.countDiffers, [], 'the counts still agree: only the value comparison sees it');
  assert.doesNotMatch(JSON.stringify(cmp), /Alpha|Beta/);
});

test('a quoted default that lost a space is a schema difference; layout outside quotes is not', () => {
  const a = tiny('Alpha', "'A  B'");
  assert.deepEqual(compareRestore(a, tiny('Alpha', "'A B'")).sqlDiffers, ['table:users']);
  assert.equal(normaliseDdl("CREATE TABLE t (\n  a TEXT DEFAULT 'x  ,  )' ,\n  \"b  c\" INT  )"), "CREATE TABLE t ( a TEXT DEFAULT 'x  ,  )', \"b  c\" INT)");
  assert.equal(normaliseDdl('CREATE   TABLE t (a , b )'), normaliseDdl('CREATE TABLE t (a, b)'));
});

test('the same rows in another order compare equal, and a type change does not', () => {
  const a = tiny('Alpha', "'A  B'", [1, 2]);
  assert.equal(compareRestore(a, tiny('Alpha', "'A  B'", [2, 1])).ok, true);
  // D10470: by storage class, and exact above 2^53.
  const as = (n) => tiny('Alpha', "'A  B'", [1, 2], n);
  for (const n of [(id) => `'${id}'`, (id) => `${id}.0`, () => 'NULL']) assert.deepEqual(compareRestore(a, as(n)).valueDiffers, ['users']);
  assert.deepEqual(compareRestore(as(() => '9007199254740992'), as(() => '9007199254740993')).valueDiffers, ['users']);
});

test('a table with values on one side only differs, and a side without values is compared as before', () => {
  const a = tiny('Alpha', "'x'");
  const none = { schema: a.schema, counts: a.counts };
  assert.deepEqual(compareRestore(a, none).valueDiffers, ['users']);
  assert.equal(compareRestore(none, none).ok, true);
});

test('a table a side could not read is inconclusive, never equal, even when neither could read it (D10470)', () => {
  const a = tiny('Alpha', "'x'"); const dark = { ...a, values: new Map([['users', { unreadable: true }]]) };
  for (const [x, y] of [[dark, dark], [a, dark], [dark, a]]) {
    const cmp = compareRestore(x, y);
    assert.deepEqual([cmp.ok, cmp.unreadable, cmp.valueDiffers], [false, ['users'], []]);
  }
  assert.deepEqual(compareRestore(a, a).unreadable, []);
});

test('a table larger than one page is read whole, and one changed row on its last page is seen (D10470)', () => {
  const big = (n, change = null) => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);
      WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n}) INSERT INTO t SELECT i, 'row ' || i FROM s`);
    if (change) db.exec(`UPDATE t SET v = 'changed' WHERE id = ${change}`);
    const reads = [];
    return { reads, values: (count = n) => tableValues((sql) => { reads.push(sql); return db.prepare(sql).all(); }, 't', ['id', 'v'], count) };
  };
  const n = 2 * VALUE_PAGE_ROWS;
  const a = big(n);
  assert.equal(a.values().rows, n);
  assert.equal(a.reads.length, 3, 'a full last page is followed by one more read');
  assert.deepEqual(big(n).values(), big(n).values());
  assert.notEqual(big(n, 9999).values().digest, big(n).values().digest);
  assert.deepEqual(a.values(n + 1), { unreadable: true }, 'fewer rows than were counted');
  assert.deepEqual(a.values(n - 1), { unreadable: true }, 'more rows than were counted');
  let page = 0;
  assert.deepEqual(tableValues(() => { page += 1; if (page === 2) throw new Error('D1_ERROR'); return new Array(VALUE_PAGE_ROWS).fill({ id: 'integer:1' }); }, 't', ['id'], n), { unreadable: true }, 'a failed later page');
});

test('the value query refuses an odd table name and reads one row past the cap; the run compares every table that holds rows', () => {
  assert.throws(() => valueQuery('a"; DROP TABLE x; --'), /plain identifier/);
  assert.ok(valueQuery('users', ['id', 'n'], 2).endsWith(` FROM "users" ORDER BY 1, 2 LIMIT ${VALUE_PAGE_ROWS} OFFSET ${2 * VALUE_PAGE_ROWS}`));
  const src = readFileSync('scripts/schema-rehearsal.mjs', 'utf8');
  assert.match(src, /values\.set\(t, tableValues\(\(sql\) => query\(side, sql\), t, columns\.get\(t\), counts\.get\(t\)\)\)/);
  assert.match(src, /value_differs: cmp\.valueDiffers/);
  assert.match(src, /unreadable: cmp\.unreadable/);
});
