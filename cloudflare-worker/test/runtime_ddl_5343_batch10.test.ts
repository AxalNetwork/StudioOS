/**
 * #5343 batch 10 (#4568 R2-04 follow-up): the last three files off blind runtime ALTERs, through
 * `runSchemaGroups` (`util/schemaBootstrap.ts`), one statement to a group as their old loops ran them.
 *
 *   routes/admin.ts      the admin columns on `users`, and the admin audit log
 *   routes/decks.ts      the deck share links, and the deck's columns on `projects`
 *   routes/projects.ts   eight small bootstraps on `projects` and `founders`
 *
 * As batches 1 to 9: no ALTER and no duplicate-column error on the migrated schema across fresh
 * isolates; each missing column added once; a failure is never remembered as ready and is retried;
 * one failure does not hold back another statement; two isolates together both succeed.
 */
import test, { after as afterAll } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { ensureAdminAuditLogTable, ensureAdminViewSuppressColumn, ensureProfileColumns } from '../src/routes/admin.ts';
import { ensureProjectAutofillColumns, ensureSchema as ensureDeckSchema } from '../src/routes/decks.ts';
import {
  ensureFounderCompanyColumn, ensureProjectCofounderDecisionColumn, ensureProjectDataRoomColumns, ensureProjectIcpDefinitionColumn,
  ensureProjectIncMetaColumn, ensureProjectProductDemoColumns, ensureProjectRevenueProofColumns, ensureProjectUofMetaColumn,
} from '../src/routes/projects.ts';

afterAll(() => removeMigratedDatabases());

/** A fresh isolate's binding over `db`: it records statements and errors, and may fail chosen statements. */
function isolate(db: DatabaseSync, fail?: (sql: string) => boolean) {
  const base = d1Over(db);
  const log = { alters: [] as string[], errors: [] as string[], sql: [] as string[] };
  const seen = (sql: string) => {
    log.sql.push(sql);
    if (/^\s*ALTER\b/i.test(sql)) log.alters.push(sql);
    if (fail?.(sql)) { log.errors.push('disk I/O error'); throw new Error('disk I/O error'); }
  };
  const wrap = (sql: string, st: any): any => {
    const track = (f: () => Promise<any>) => async () => {
      seen(sql);
      try { return await f(); } catch (e) { log.errors.push(String((e as Error).message)); throw e; }
    };
    return {
      bind: (...a: unknown[]) => wrap(sql, st.bind(...a)),
      run: track(() => st.run()), all: track(() => st.all()), first: (c?: string) => track(() => st.first(c))(),
    };
  };
  const DB = {
    prepare: (sql: string) => wrap(sql, base.prepare(sql)),
    batch: (s: any[]) => base.batch(s),
    exec: async (s: string) => { seen(s); return base.exec(s); },
  };
  return { env: { DB, ENVIRONMENT: 'development' } as any, log };
}
const columns = (db: DatabaseSync, t: string) => (db.prepare('SELECT name FROM pragma_table_info(?)').all(t) as any[]).map((r) => String(r.name));
const quiet = async <T>(f: () => Promise<T>): Promise<T> => {
  const [e, w] = [console.error, console.warn];
  console.error = () => {}; console.warn = () => {};
  try { return await f(); } finally { console.error = e; console.warn = w; }
};
const BAD = /duplicate column|too many columns/i;

/** Every bootstrap in the batch: one table it adds a column to, that column, and the function. */
const BATCH: readonly (readonly [string, string, string, (env: any) => Promise<unknown>])[] = [
  ['admin profile', 'users', 'admin_notes', ensureProfileColumns],
  ['view notices', 'users', 'admin_view_suppressed', ensureAdminViewSuppressColumn],
  ['audit log views', 'admin_audit_log', 'viewed_user_id', ensureAdminAuditLogTable],
  ['audit log', 'admin_audit_log', 'actor', ensureAdminAuditLogTable],
  ['share links', 'pitch_deck_share_tokens', 'revoked_at', ensureDeckSchema],
  ['deck autofill', 'projects', 'tagline', ensureProjectAutofillColumns],
  ['data room', 'projects', 'data_room_nda_required', ensureProjectDataRoomColumns],
  ['revenue proof', 'projects', 'mrr', ensureProjectRevenueProofColumns],
  ['product demo', 'projects', 'website', ensureProjectProductDemoColumns],
  ['use of funds', 'projects', 'use_of_funds_meta', ensureProjectUofMetaColumn],
  ['incorporation', 'projects', 'incorporation_meta', ensureProjectIncMetaColumn],
  ['co-founder decision', 'projects', 'cofounder_decision_meta', ensureProjectCofounderDecisionColumn],
  ['ICP', 'projects', 'icp_definition_meta', ensureProjectIcpDefinitionColumn],
  ['founder company', 'founders', 'company', ensureFounderCompanyColumn],
];
const RUNS = [...new Set(BATCH.map(([, , , run]) => run))];
const all = async (env: any) => { for (const run of RUNS) await run(env); };

/** How many columns the batch adds to each table that predates them. */
const ADDED: Record<string, number> = { users: 4, admin_audit_log: 4, pitch_deck_share_tokens: 13, projects: 23, founders: 1 };

const OLD = `
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT, name TEXT);
  CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, name TEXT, founder_id INTEGER);
  CREATE TABLE IF NOT EXISTS founders (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT);
  CREATE TABLE IF NOT EXISTS admin_audit_log (id INTEGER PRIMARY KEY, admin_user_id INTEGER, action TEXT, exported_at TEXT);
  CREATE TABLE IF NOT EXISTS pitch_deck_share_tokens (id INTEGER PRIMARY KEY, deck_id INTEGER, token_hash TEXT, expires_at TEXT, created_at TEXT);`;

/**
 * A database from before the later columns. `OLD` holds the tables no bootstrap here creates, and those
 * whose CREATE already names the later columns; the others are made as they first shipped by their own CREATE.
 */
function blank(existing = true): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  if (existing) db.exec(OLD);
  return db;
}
const adds = (sql: string, table: string, column: string) => sql.trimStart().startsWith(`ALTER TABLE ${table} ADD COLUMN ${column} `);

test('#5343 batch 10: on an up-to-date database no bootstrap issues an ALTER or meets a duplicate column, across fresh isolates', async () => {
  const db = migratedDatabase();
  try {
    for (let k = 0; k < 3; k++) {
      const { env, log } = isolate(db);
      await all(env);
      const first = log.sql.length;
      await all(env);
      assert.deepEqual(log.alters, [], `isolate ${k}: no ALTER`);
      assert.deepEqual(log.errors, [], `isolate ${k}: no error at all`);
      assert.equal(log.sql.length, first, `isolate ${k}: every bootstrap was remembered as ready`);
    }
  } finally { db.close(); }
});

test('#5343 batch 10: an empty database gets every column once in the first isolate; the next issues none', async () => {
  const db = blank();
  try {
    const first = isolate(db);
    await all(first.env);
    assert.deepEqual(first.log.errors, [], 'tables come before the columns added to them');
    const added = (t: string) => first.log.alters.filter((a) => a.includes(`ALTER TABLE ${t} `)).length;
    assert.deepEqual(Object.fromEntries(Object.keys(ADDED).map((t) => [t, added(t)])), ADDED);
    for (const [name, table, column] of BATCH) assert.ok(columns(db, table).includes(column), `${name}: ${table}.${column}`);
    const next = isolate(db);
    await all(next.env);
    assert.deepEqual(next.log.alters, [], 'the next fresh isolate finds them and issues none');
  } finally { db.close(); }
});

test('#5343 batch 10: a failing ALTER does not throw, holds nothing else back and is retried on the next call', async () => {
  for (const [name, table, column, run] of BATCH) {
    const db = blank();
    try {
      let broken = true;
      const { env, log } = isolate(db, (sql) => broken && adds(sql, table, column));
      await quiet(() => run(env));
      assert.equal(columns(db, table).includes(column), false, `${name}: not added`);
      for (const [other, t, c, r] of BATCH) {
        if (r === run && !(t === table && c === column)) assert.ok(columns(db, t).includes(c), `${name}: ${other} was added all the same`);
      }
      broken = false;
      const tried = log.alters.length;
      await run(env);
      assert.equal(columns(db, table).includes(column), true, `${name}: tried again and added`);
      assert.equal(log.alters.length, tried + 1, `${name}: and only that one was issued again`);
      const settled = log.sql.length;
      await run(env);
      assert.equal(log.sql.length, settled, `${name}: ready after the retry`);
    } finally { db.close(); }
  }
});

test('#5343 batch 10: a table that is not there yet is not remembered as ready', async () => {
  for (const [table, column, run] of [['users', 'admin_view_suppressed', ensureAdminViewSuppressColumn], ['projects', 'mrr', ensureProjectRevenueProofColumns], ['founders', 'company', ensureFounderCompanyColumn]] as const) {
    const db = blank(false);
    try {
      const { env } = isolate(db);
      await quiet(() => run(env));
      db.exec(OLD);
      await run(env);
      assert.ok(columns(db, table).includes(column), `${table}.${column}`);
    } finally { db.close(); }
  }
});

test('#5343 batch 10: decks are not ready until the card blobs are', async () => {
  const db = blank();
  try {
    let broken = true;
    const { env } = isolate(db, (sql) => broken && sql.includes('EXISTS pitch_card_blobs'));
    await quiet(() => ensureDeckSchema(env));
    assert.deepEqual(columns(db, 'pitch_card_blobs'), []);
    broken = false;
    await ensureDeckSchema(env);
    assert.ok(columns(db, 'pitch_card_blobs').includes('hash'), 'tried again on the next call');
  } finally { db.close(); }
});

test('#5343 batch 10: two isolates starting together both succeed and each column is added once', async () => {
  const db = blank();
  try {
    const [a, b] = [isolate(db), isolate(db)];
    await Promise.all([all(a.env), all(b.env)]);
    for (const [name, table, column] of BATCH) {
      assert.equal(columns(db, table).filter((c) => c === column).length, 1, `${name}: ${table}.${column}`);
    }
    for (const one of [a, b]) {
      assert.deepEqual(one.log.errors.filter((e) => !BAD.test(e)), [], 'only the lost race itself');
      const before = one.log.sql.length;
      await all(one.env);
      assert.equal(one.log.sql.length, before, 'both isolates are ready');
    }
  } finally { db.close(); }
});

/** Every value of every row, by table, over the columns given. */
const contents = (db: DatabaseSync, cols: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(cols).map(([t, c]) => [t, db.prepare(`SELECT ${c.join(', ')} FROM ${t} ORDER BY rowid`).all().map((r) => ({ ...(r as any) }))]));

/** Fills two rows of a table with a value for every column it has now. */
function populate(db: DatabaseSync, table: string) {
  const cols = db.prepare('SELECT name, type, pk FROM pragma_table_info(?)').all(table) as { name: string; type: string; pk: number }[];
  for (const row of [1, 2]) {
    db.prepare(`INSERT INTO ${table} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c, i) => (c.pk ? row : /INT|REAL|NUM|BOOL/i.test(c.type) ? row * 100 + i : `row ${row} ${c.name}`)));
  }
}

test('#5343 batch 10: a half-upgraded database with rows in it gets only what is missing, and every stored value stays', async () => {
  const whole = blank();
  await all(isolate(whole).env);
  const tables = Object.keys(ADDED);
  const complete = Object.fromEntries(tables.map((t) => [t, [...columns(whole, t)].sort()]));
  whole.close();
  // Each half in turn: the ALTERs at even places never ran, then the ones at odd places.
  for (const half of [0, 1]) {
    const db = blank();
    try {
      db.exec('PRAGMA ignore_check_constraints = ON; PRAGMA foreign_keys = OFF');
      let n = 0;
      const earlier = isolate(db, (sql) => /^\s*ALTER\b/i.test(sql) && n++ % 2 === half);
      await quiet(() => all(earlier.env));
      const had = Object.fromEntries(tables.map((t) => [t, columns(db, t)]));
      const missing = tables.flatMap((t) => complete[t].filter((c) => !had[t].includes(c)).map((c) => `${t}.${c}`)).sort();
      assert.ok(missing.length >= 20, `half ${half}: ${missing.length} columns are missing`);
      for (const t of tables) populate(db, t);
      const before = contents(db, had);

      const [a, b] = [isolate(db), isolate(db)];
      await Promise.all([all(a.env), all(b.env)]);

      for (const t of tables) assert.deepEqual([...columns(db, t)].sort(), complete[t], `half ${half}: ${t} is complete`);
      assert.deepEqual(contents(db, had), before, `half ${half}: no stored value moved`);
      const issued = [...new Set([...a.log.alters, ...b.log.alters].map((s) => s.trim().replace(/^ALTER TABLE (\w+) ADD COLUMN (\w+)[\s\S]*$/i, '$1.$2')))]
        .filter((c) => tables.includes(c.split('.')[0])).sort();
      assert.deepEqual(issued, missing, `half ${half}: only the missing columns were asked for`);
      assert.deepEqual([...a.log.errors, ...b.log.errors].filter((e) => !BAD.test(e)), [], `half ${half}: only the lost race`);
      const next = isolate(db);
      await all(next.env);
      assert.deepEqual([next.log.alters, next.log.errors], [[], []], `half ${half}: the next isolate finds it whole`);
    } finally { db.close(); }
  }
});
