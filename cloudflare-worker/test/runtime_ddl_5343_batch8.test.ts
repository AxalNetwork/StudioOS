/**
 * #5343 batch 8 (#4568 R2-04 follow-up): two routes and four services off blind runtime ALTERs, through
 * `runSchemaGroups` (`util/schemaBootstrap.ts`).
 *
 *   routes/captable.ts                      the cap table share link's columns
 *   routes/progress.ts                      KPI snapshots, the plan's focus metric, lifecycle on `projects`
 *   services/authBlockersSchema.ts          sign-in tables, and four columns on `user_sessions`
 *   services/decks/deckVersionColumns.ts    the deck version's and the outline's columns
 *   services/referralCommissions.ts         what a refund takes back from a commission
 *   services/sanctions.ts                   screenings, and the pairwise NDA columns
 *
 * As batches 1 to 7: no ALTER and no duplicate-column error on the migrated schema across fresh
 * isolates; each missing column added once; a failure is never remembered as ready and is retried;
 * one failure does not hold back another statement; two isolates together both succeed; rows survive.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/runtime_ddl_5343_batch8.test.ts
 */
import test, { after as afterAll, mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { ensureCapTableShareSchema } from '../src/routes/captable.ts';
import { ensureLifecycleColumns, ensureMetricTargetsSchema, ensureProjectMetricsSchema } from '../src/routes/progress.ts';
import { ensureAuthBlockersSchema } from '../src/services/authBlockersSchema.ts';
import { ensureDeckVersionColumns, ensureProposalOutlineColumns } from '../src/services/decks/deckVersionColumns.ts';
import { ensureClawbackColumns } from '../src/services/referralCommissions.ts';
import { ensurePairwiseNdaColumns, ensureSanctionsSchema } from '../src/services/sanctions.ts';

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
/** Sign-in waits out a minute before it tries a failed bootstrap again, so these tests move the clock. */
const pastCooldown = () => mock.timers.tick(61_000);
const BAD = /duplicate column|too many columns/i;

/** Every bootstrap in the batch: one table it adds a column to, that column, and the function. */
const BATCH: readonly (readonly [string, string, string, (env: any) => Promise<unknown>])[] = [
  ['cap table share', 'captable_share_tokens', 'project_id', ensureCapTableShareSchema],
  ['KPI snapshots', 'project_metrics', 'nrr_pct', ensureProjectMetricsSchema],
  ['focus metric', 'metric_targets', 'is_focus', ensureMetricTargetsSchema],
  ['lifecycle', 'projects', 'lifecycle_stage', ensureLifecycleColumns],
  ['sign-in', 'user_sessions', 'assurance_level', ensureAuthBlockersSchema],
  ['deck version', 'pitch_decks', 'theme_json', ensureDeckVersionColumns],
  ['deck outline', 'pitch_deck_proposals', 'outline_json', ensureProposalOutlineColumns],
  ['clawback', 'commissions', 'reversed_amount_cents', ensureClawbackColumns],
  ['pairwise NDAs', 'pairwise_ndas', 'voided_at', ensurePairwiseNdaColumns],
];
const RUNS = [...new Set(BATCH.map(([, , , run]) => run)), ensureSanctionsSchema];
const all = async (env: any) => { for (const run of RUNS) await run(env); };

/** How many columns the batch adds to each table that predates them. */
const ADDED: Record<string, number> = {
  captable_share_tokens: 4, project_metrics: 10, metric_targets: 1, projects: 2, user_sessions: 4,
  pitch_decks: 7, pitch_deck_proposals: 2, commissions: 2, pairwise_ndas: 3,
};

/** The tables these bootstraps add to but do not create, as they first shipped, with nothing added yet. */
const OLDER: Record<string, string> = {
  projects: 'id INTEGER PRIMARY KEY, name TEXT',
  user_sessions: 'id INTEGER PRIMARY KEY, user_id INTEGER, token_hash TEXT',
  pitch_decks: 'id INTEGER PRIMARY KEY, project_id INTEGER, title TEXT',
  pitch_deck_proposals: 'id INTEGER PRIMARY KEY, project_id INTEGER, status TEXT',
  commissions: 'id INTEGER PRIMARY KEY, source_id TEXT, amount_cents INTEGER',
  pairwise_ndas: 'id INTEGER PRIMARY KEY, party_a INTEGER, party_b INTEGER',
  project_metrics: 'id INTEGER PRIMARY KEY, project_id INTEGER, snapshot_date TEXT, mrr REAL, active_users INTEGER, notes TEXT, source TEXT',
};
function blank(except?: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const [table, cols] of Object.entries(OLDER)) if (table !== except) db.exec(`CREATE TABLE ${table} (${cols})`);
  return db;
}
const adds = (sql: string, table: string, column: string) => sql.trimStart().startsWith(`ALTER TABLE ${table} ADD COLUMN ${column} `);

test('#5343 batch 8: on an up-to-date database no bootstrap issues an ALTER or meets a duplicate column, across fresh isolates', async () => {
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

test('#5343 batch 8: an empty database gets every column once in the first isolate; the next issues none', async () => {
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

test('#5343 batch 8: a failing ALTER does not throw, holds nothing else back and is retried on the next call', async (t) => {
  mock.timers.enable({ apis: ['Date'] });
  t.after(() => mock.timers.reset());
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
      pastCooldown();
      const tried = log.alters.length;
      await run(env);
      assert.equal(columns(db, table).includes(column), true, `${name}: tried again and added`);
      assert.equal(log.alters.length, tried + 1, `${name}: and only that one was issued again`);
      await run(env);
      const settled = log.sql.length;
      await run(env);
      assert.equal(log.sql.length, settled, `${name}: ready after the retry`);
    } finally { db.close(); }
  }
});

test('#5343 batch 8: a table that is not there yet is not remembered as ready', async (t) => {
  mock.timers.enable({ apis: ['Date'] });
  t.after(() => mock.timers.reset());
  for (const [name, table, column, run] of BATCH) {
    if (!OLDER[table] || table === 'project_metrics') continue; // the rest create their own
    const db = blank(table);
    try {
      const { env } = isolate(db);
      await quiet(() => run(env));
      db.exec(`CREATE TABLE ${table} (${OLDER[table]})`);
      pastCooldown();
      await run(env);
      assert.ok(columns(db, table).includes(column), name);
    } finally { db.close(); }
  }
});

test('#5343 batch 8: sign-in goes on without a failed bootstrap, waits a minute, and holds back no other database', async (t) => {
  mock.timers.enable({ apis: ['Date'] });
  t.after(() => mock.timers.reset());
  const [db, other] = [blank(), blank()];
  try {
    const { env, log } = isolate(db, (sql) => sql.includes('passkeys'));
    await quiet(() => ensureAuthBlockersSchema(env));
    assert.deepEqual(columns(db, 'passkeys'), [], 'the table that failed');
    assert.ok(columns(db, 'webauthn_challenges').length && columns(db, 'user_sessions').includes('factor'), 'what came after it was still made');
    const tried = log.sql.length;
    await ensureAuthBlockersSchema(env);
    assert.equal(log.sql.length, tried, 'not tried again at once');
    await ensureAuthBlockersSchema(isolate(other).env);
    assert.ok(columns(other, 'passkeys').length, 'another database is not held back');
    pastCooldown();
    await quiet(() => ensureAuthBlockersSchema(env));
    assert.ok(log.sql.length > tried, 'tried again after the minute');
  } finally { db.close(); other.close(); }
});

test('#5343 batch 8: screenings are ready although the pairwise NDA table is not', async () => {
  const db = blank('pairwise_ndas');
  try {
    const { env, log } = isolate(db);
    await quiet(() => ensureSanctionsSchema(env));
    await quiet(() => ensureSanctionsSchema(env));
    assert.equal(log.sql.filter((s) => s.includes('CREATE TABLE IF NOT EXISTS sanctions_screenings')).length, 1, 'created once and remembered');
    db.exec(`CREATE TABLE pairwise_ndas (${OLDER.pairwise_ndas})`);
    await ensureSanctionsSchema(env);
    assert.ok(columns(db, 'pairwise_ndas').includes('signers_json'), 'the NDA columns follow once their table is there');
  } finally { db.close(); }
});

test('#5343 batch 8: production still issues no clawback ALTER, whatever the table looks like', async () => {
  const db = blank();
  try {
    const { env, log } = isolate(db);
    await ensureClawbackColumns({ ...env, ENVIRONMENT: 'production' });
    assert.deepEqual(log.sql, []);
  } finally { db.close(); }
});

test('#5343 batch 8: two isolates starting together both succeed and each column is added once', async () => {
  const db = blank();
  try {
    const [a, b] = [isolate(db), isolate(db)];
    await Promise.all([all(a.env), all(b.env)]);
    for (const [name, table, column] of BATCH) {
      assert.equal(columns(db, table).filter((c) => c === column).length, 1, `${name}: ${table}.${column}`);
    }
    for (const one of [a, b]) {
      assert.deepEqual(one.log.errors.filter((e) => !BAD.test(e)), [], 'only the lost race itself');
      await all(one.env);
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

test('#5343 batch 8: a half-upgraded database with rows in it gets only what is missing, and every stored value stays', async () => {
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
      assert.ok(missing.length >= 14, `half ${half}: ${missing.length} columns are missing`);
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
