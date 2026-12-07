/**
 * #9800 (D9800): removing from Build › Cadence, on a disposable database.
 *
 *   · Deleting a ritual is one batch: the counts-only record, the reviews and
 *     the ritual go together, and a failure part-way leaves every row in place.
 *   · The receipt and the record carry counts, never a review's outcome or note.
 *   · A review filed against a retired ritual is refused (409 `ritual_retired`)
 *     and writes nothing, including when the ritual is retired mid-request.
 *   · Counts are exact past the archive's 500 rows, and `runs_complete` says
 *     whether the archive holds every review.
 *   · A failed read is reported on its own part; the parts that loaded return.
 *   · `can_write` (#9088, PR #9842) is unchanged.
 *
 * Each test builds an in-memory SQLite database from migration 250, as the
 * suite beside it does. Its D1 stand-in runs `batch` as one transaction, as
 * D1 does, and can be told to fail on a chosen statement. Every venture,
 * ritual and note is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/founder_cadence_removal_9800.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import founderCadence, { RITUAL_RETIRED, RUNS_LIMIT } from '../src/routes/founder_cadence.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(resolve(HERE, '../sql/migrations/250_project_cadence.sql'), 'utf8');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

const OWNER = 980001;
const PARTNER = 980002;
const PROJECT = 98001;
const owner = { user: OWNER, role: 'founder' };
const partner = { user: PARTNER, role: 'partner' };
const NOTE = 'Synthetic private note: the pricing call went badly';
const OUTCOME = 'Synthetic outcome: hire a second engineer';

type Db = InstanceType<typeof DatabaseSync>;
/** The hooks a test sets: a statement that throws, and one run after a matching read. */
type Faults = { fail?: RegExp | null; after?: { match: RegExp; run: (db: Db) => void } | null };

const coerce = (a: any[]) => a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));

/** A D1 stand-in: each call checks the fault hooks; `batch` is one transaction, as on D1. */
function makeD1(db: Db, faults: Faults) {
  const check = (sql: string) => {
    if (faults.fail && faults.fail.test(sql)) throw new Error(`injected failure: ${sql.slice(0, 40)}`);
  };
  const after = (sql: string) => {
    if (faults.after && faults.after.match.test(sql)) { const h = faults.after; faults.after = null; h.run(db); }
  };
  return {
    prepare(sql: string) {
      let b: any[] = [];
      const api: any = {
        bind: (...x: any[]) => { b = coerce(x); return api; },
        async first() { check(sql); const r = db.prepare(sql).get(...b) ?? null; after(sql); return r; },
        async all() { check(sql); const r = { results: db.prepare(sql).all(...b) }; after(sql); return r; },
        async run() {
          check(sql);
          const r = db.prepare(sql).run(...b);
          after(sql);
          return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
        },
      };
      return api;
    },
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async batch(list: any[]) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const st of list || []) out.push(await st.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

function freshDb(): Db {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY, role TEXT NOT NULL, partner_id INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1, jwt_min_iat INTEGER,
      name TEXT, email TEXT, founder_id INTEGER, spinout_lab_active INTEGER
    );
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, founder_id INTEGER, sector TEXT);
    CREATE TABLE activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, user_id INTEGER, action TEXT NOT NULL,
      details TEXT, actor TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      action_type TEXT, entity_type TEXT, entity_id TEXT, metadata TEXT DEFAULT '{}'
    );
  `);
  db.prepare('INSERT INTO users (id, role, founder_id, email) VALUES (?,?,?,?)').run(OWNER, 'founder', OWNER, 'founder@example.invalid');
  db.prepare('INSERT INTO users (id, role, email) VALUES (?,?,?)').run(PARTNER, 'partner', 'partner@example.invalid');
  db.prepare('INSERT INTO projects (id, name, founder_id, sector) VALUES (?,?,?,?)').run(PROJECT, 'Synthetic Venture', OWNER, 'B2B SaaS');
  for (const stmt of MIGRATION.replace(/^\s*--.*$/gm, '').split(';')) if (stmt.trim()) db.exec(stmt);
  return db;
}

function world() {
  const db = freshDb();
  const faults: Faults = {};
  const e = { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db, faults) } as any;
  return { db, faults, e };
}

const token = (userId: number, role: string) => new SignJWT({ user_id: userId, role })
  .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
  .sign(new TextEncoder().encode(JWT_SECRET));

async function call(e: any, method: string, path: string, who: { user: number; role: string }, body?: any) {
  const headers: Record<string, string> = { Authorization: `Bearer ${await token(who.user, who.role)}` };
  const init: RequestInit = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; (init as any).body = JSON.stringify(body); }
  const res = await founderCadence.request(path, init, e);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

/** A ritual with `n` reviews on consecutive days; every third one missed, each with an outcome and a note. */
function seedRitual(db: Db, name: string, n: number, kind = 'retro'): number {
  const id = Number(db.prepare('INSERT INTO project_rituals (project_id, name, kind, frequency, active) VALUES (?,?,?,?,1)')
    .run(PROJECT, name, kind, 'weekly').lastInsertRowid);
  const add = db.prepare('INSERT INTO ritual_runs (project_id, ritual_id, run_date, state, outcome, notes) VALUES (?,?,?,?,?,?)');
  const start = Date.UTC(2024, 0, 1);
  db.exec('BEGIN');
  for (let i = 0; i < n; i += 1) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    add.run(PROJECT, id, day, i % 3 === 2 ? 'missed' : 'done', OUTCOME, NOTE);
  }
  db.exec('COMMIT');
  return id;
}

const count = (db: Db, sql: string, ...b: any[]) => Number((db.prepare(sql).get(...b) as any).n);
const runsOf = (db: Db, ritual: number) => count(db, 'SELECT COUNT(*) AS n FROM ritual_runs WHERE ritual_id = ?', ritual);
const ritualExists = (db: Db, ritual: number) => count(db, 'SELECT COUNT(*) AS n FROM project_rituals WHERE id = ?', ritual) === 1;
const logs = (db: Db) => db.prepare('SELECT * FROM activity_logs').all() as any[];
const snapshot = (db: Db) => JSON.stringify([
  db.prepare('SELECT * FROM project_rituals ORDER BY id').all(),
  db.prepare('SELECT * FROM ritual_runs ORDER BY id').all(),
  db.prepare('SELECT * FROM activity_logs ORDER BY id').all(),
]);

// ── Deleting a ritual ───────────────────────────────────────────────────────

test('a failure mid-delete leaves the ritual, every review and no record', async () => {
  for (const at of [/^DELETE FROM project_rituals/, /^DELETE FROM ritual_runs/, /^INSERT INTO activity_logs/]) {
    const { db, faults, e } = world();
    const id = seedRitual(db, 'Synthetic Friday retro', 6);
    const before = snapshot(db);
    faults.fail = at;
    const r = await call(e, 'DELETE', `/rituals/${id}`, owner);
    assert.equal(r.status, 503, `${at}: the delete is refused`);
    assert.equal(r.body.error, 'delete_failed');
    assert.equal(r.body.message, 'The ritual was not deleted. Its reviews are as they were; try again.');
    assert.doesNotMatch(r.text, /injected failure/, 'the raw error is logged, never sent');
    assert.equal(snapshot(db), before, `${at}: every row is where it was`);
    assert.ok(ritualExists(db, id));
    assert.equal(runsOf(db, id), 6);
    assert.equal(logs(db).length, 0);
  }
});

test('a delete removes the ritual and its reviews and returns counts without notes', async () => {
  const { db, e } = world();
  const id = seedRitual(db, 'Synthetic Friday retro', 7);
  const keep = seedRitual(db, 'Synthetic Monday plan', 2, 'plan');
  const r = await call(e, 'DELETE', `/rituals/${id}`, owner);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { id, deleted: true, reviews_deleted: 7, done_deleted: 5, missed_deleted: 2 });
  assert.doesNotMatch(r.text, /Synthetic private note|Synthetic outcome|Friday retro/, 'no note, outcome or name in the receipt');
  assert.equal(ritualExists(db, id), false);
  assert.equal(runsOf(db, id), 0);
  assert.equal(runsOf(db, keep), 2, 'another ritual\'s reviews stay');
  const rows = logs(db);
  assert.equal(rows.length, 1, 'one record per delete');
  const [row] = rows;
  assert.deepEqual(
    [row.action, row.action_type, row.entity_type, row.entity_id, row.project_id, row.user_id],
    ['cadence_ritual_deleted', 'delete', 'project_ritual', String(id), PROJECT, OWNER],
  );
  assert.deepEqual(JSON.parse(row.details), { ritual_id: id, reviews: 7, done: 5, missed: 2 });
  assert.doesNotMatch(JSON.stringify(row), /Synthetic private note|Synthetic outcome|Friday retro/, 'the record holds counts only');
});

test('a ritual with no reviews is deleted with zero counts', async () => {
  const { db, e } = world();
  const id = seedRitual(db, 'Synthetic standup', 0, 'standup');
  const r = await call(e, 'DELETE', `/rituals/${id}`, owner);
  assert.deepEqual(r.body, { id, deleted: true, reviews_deleted: 0, done_deleted: 0, missed_deleted: 0 });
  assert.deepEqual(JSON.parse(logs(db)[0].details), { ritual_id: id, reviews: 0, done: 0, missed: 0 });
});

test('a reader who may not write deletes nothing and leaves no record', async () => {
  const { db, e } = world();
  const id = seedRitual(db, 'Synthetic Friday retro', 3);
  const before = snapshot(db);
  assert.equal((await call(e, 'DELETE', `/rituals/${id}`, partner)).status, 403);
  assert.equal(snapshot(db), before);
});

// ── A review on a retired ritual ────────────────────────────────────────────

test('a review filed against a retired ritual is refused and writes nothing', async () => {
  const { db, e } = world();
  const id = seedRitual(db, 'Synthetic Friday retro', 2);
  assert.equal((await call(e, 'PUT', `/rituals/${id}`, owner, { active: false })).status, 200);
  const before = snapshot(db);
  for (const run_date of ['2026-12-04', '2024-01-01']) { // a new date, and one that already has a review
    const r = await call(e, 'POST', `/${PROJECT}/runs`, owner, { ritual_id: id, run_date, state: 'done', notes: 'Synthetic late note' });
    assert.equal(r.status, 409, run_date);
    assert.equal(r.body.error, 'ritual_retired');
    assert.equal(r.body.message, RITUAL_RETIRED);
  }
  assert.equal(snapshot(db), before, 'no review added, none changed');
  // Restored, it takes reviews again.
  await call(e, 'PUT', `/rituals/${id}`, owner, { active: true });
  assert.equal((await call(e, 'POST', `/${PROJECT}/runs`, owner, { ritual_id: id, run_date: '2026-12-04' })).status, 201);
  assert.equal(runsOf(db, id), 3);
});

test('a ritual retired between the check and the write still takes nothing', async () => {
  const { db, faults, e } = world();
  const id = seedRitual(db, 'Synthetic Friday retro', 1);
  faults.after = { match: /^SELECT id, active FROM project_rituals/, run: (d) => d.prepare('UPDATE project_rituals SET active = 0 WHERE id = ?').run(id) };
  const before = runsOf(db, id);
  const r = await call(e, 'POST', `/${PROJECT}/runs`, owner, { ritual_id: id, run_date: '2026-12-04' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'ritual_retired');
  assert.equal(runsOf(db, id), before);
});

test('a ritual that is not this venture\'s is still Not found, not Retired', async () => {
  const { e } = world();
  const r = await call(e, 'POST', `/${PROJECT}/runs`, owner, { ritual_id: 424242, run_date: '2026-12-04' });
  assert.equal(r.status, 404);
});

// ── Counts past 500 ─────────────────────────────────────────────────────────

test('past 500 reviews every count is exact and the archive says it is partial', async () => {
  const { db, e } = world();
  const big = seedRitual(db, 'Synthetic daily standup', 520, 'standup');
  const small = seedRitual(db, 'Synthetic Friday retro', 4);
  const r = await call(e, 'GET', `/${PROJECT}`, owner);
  assert.equal(r.status, 200);
  assert.equal(r.body.runs.length, RUNS_LIMIT);
  assert.equal(r.body.runs_limit, 500);
  assert.equal(r.body.runs_complete, false);
  assert.equal(r.body.stats.runs_recorded, 524);
  assert.deepEqual(r.body.unavailable, []);
  const byId = Object.fromEntries(r.body.rituals.map((x: any) => [x.id, x]));
  assert.deepEqual([byId[big].review_count, byId[big].review_done, byId[big].review_missed], [520, 347, 173]);
  assert.deepEqual([byId[small].review_count, byId[small].review_done, byId[small].review_missed], [4, 3, 1]);
  // And the delete's receipt counts all 520, not the 500 the page held.
  const d = await call(e, 'DELETE', `/rituals/${big}`, owner);
  assert.equal(d.body.reviews_deleted, 520);
  assert.equal(runsOf(db, big), 0);
});

test('at exactly 500 the archive is complete; at 501 it is not', async () => {
  for (const [n, complete] of [[500, true], [501, false]] as const) {
    const { db, e } = world();
    const id = seedRitual(db, 'Synthetic standup', n, 'standup');
    const r = await call(e, 'GET', `/${PROJECT}`, owner);
    assert.equal(r.body.runs_complete, complete, String(n));
    assert.equal(r.body.rituals.find((x: any) => x.id === id).review_count, n);
  }
});

test('a ritual with no reviews counts zero, not null', async () => {
  const { db, e } = world();
  const id = seedRitual(db, 'Synthetic standup', 0, 'standup');
  const r = await call(e, 'GET', `/${PROJECT}`, owner);
  assert.deepEqual(['review_count', 'review_done', 'review_missed'].map((k) => r.body.rituals.find((x: any) => x.id === id)[k]), [0, 0, 0]);
  assert.equal(r.body.runs_complete, true);
});

// ── A failed part ───────────────────────────────────────────────────────────

test('a failed archive read is reported on its own; the schedule and the counts still load', async () => {
  const { db, faults, e } = world();
  const id = seedRitual(db, 'Synthetic Friday retro', 3);
  faults.fail = /FROM ritual_runs r LEFT JOIN project_rituals/;
  const r = await call(e, 'GET', `/${PROJECT}`, owner);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.unavailable, ['runs']);
  assert.equal(r.body.runs, null, 'never an empty archive');
  assert.equal(r.body.runs_complete, null);
  assert.equal(r.body.rituals.find((x: any) => x.id === id).review_count, 3, 'the schedule and its counts load');
  assert.equal(r.body.stats.runs_recorded, 3);
  assert.deepEqual(r.body.templates, []);
  assert.equal(r.body.can_write, true);
});

test('each other part fails on its own and says so', async () => {
  const cases: Array<[RegExp, string, (b: any) => void]> = [
    [/^SELECT id, project_id, name, kind, frequency/, 'rituals', (b) => { assert.equal(b.rituals, null); assert.equal(b.runs.length, 2); }],
    [/FROM ritual_templates WHERE project_id/, 'templates', (b) => { assert.equal(b.templates, null); assert.equal(b.stats.templates, null); assert.equal(b.stats.templates_customised, null); }],
    [/GROUP BY ritual_id/, 'review_counts', (b) => { assert.equal(b.rituals[0].review_count, null); assert.equal(b.rituals[0].name, 'Synthetic Friday retro'); }],
    [/^SELECT COUNT\(\*\) AS n,/, 'totals', (b) => {
      assert.deepEqual([b.stats.runs_recorded, b.stats.done, b.stats.missed, b.stats.adherence_pct, b.runs_complete], [null, null, null, null, null]);
      assert.equal(b.rituals[0].review_count, 2);
    }],
    [/^SELECT AVG/, 'retro_average', (b) => assert.equal(b.stats.avg_retro_minutes, null)],
    [/^SELECT MAX\(target_minutes\)/, 'retro_target', (b) => assert.equal(b.stats.retro_target_minutes, null)],
  ];
  for (const [fail, name, check] of cases) {
    const { db, faults, e } = world();
    seedRitual(db, 'Synthetic Friday retro', 2);
    faults.fail = fail;
    const r = await call(e, 'GET', `/${PROJECT}`, owner);
    assert.equal(r.status, 200, name);
    assert.deepEqual(r.body.unavailable, [name], name);
    check(r.body);
  }
});

test('with every part read, nothing is unavailable and the figures are whole', async () => {
  const { db, e } = world();
  seedRitual(db, 'Synthetic Friday retro', 3);
  const r = await call(e, 'GET', `/${PROJECT}`, owner);
  assert.deepEqual(r.body.unavailable, []);
  assert.deepEqual([r.body.stats.runs_recorded, r.body.stats.done, r.body.stats.missed, r.body.stats.adherence_pct], [3, 2, 1, 67]);
  assert.equal(r.body.stats.templates, 0);
});

// ── #9842's contract ────────────────────────────────────────────────────────

test('can_write is unchanged: the founder may write, a partner reads', async () => {
  const { db, e } = world();
  seedRitual(db, 'Synthetic Friday retro', 1);
  assert.equal((await call(e, 'GET', `/${PROJECT}`, owner)).body.can_write, true);
  assert.equal((await call(e, 'GET', `/${PROJECT}`, partner)).body.can_write, false);
});
