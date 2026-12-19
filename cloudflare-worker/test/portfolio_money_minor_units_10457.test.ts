/**
 * #10457 (D10457) — portfolio marks, distributions and positions in integer
 * minor units, with a currency and supersession.
 *
 * WHAT IS PINNED
 *   1. The migration's backfill, on a database built as it stood before the
 *      migration and seeded with invented rows on the old REAL columns: float
 *      noise, a half-cent, zero, a negative, NULL and a value that is not a
 *      number. Every row lands on the exact integer, NULL stays NULL (never 0),
 *      and every row's currency is USD. The Worker's `toMinorUnits` gives the
 *      same integers as the SQL.
 *   2. The writers store the integer and the currency, and the REAL column
 *      derived from the integer.
 *   3. A correction (record-a-mark / record-a-distribution with `supersedes_uid`)
 *      inserts a new row pointing at the old one; the old row is byte-for-byte
 *      unchanged; the selector returns the correction even when it is dated
 *      earlier; a second correction of the same row, or one naming another
 *      company's row, is refused; the database refuses an in-place edit.
 *   4. A total over two currencies is refused, not summed.
 *   5. Source: the readers select no REAL money column, and no file under
 *      `cloudflare-worker/src` writes a money column of these tables except the
 *      four handlers in `routes/positions.ts`, which write the integer beside it.
 *
 * Synthetic data only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/portfolio_money_minor_units_10457.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import positions from '../src/routes/positions.ts';
import { latestProjectMarks } from '../src/services/portfolioValuation.ts';
import { toMinorUnits, fromMinorUnits, singleCurrency, computeFundMetricsMinor } from '../src/services/portfolioMetrics.ts';
import { summarizePortfolio } from '../src/services/spinoutFundMetrics.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { migrationNumber } from '../../scripts/lib/migrationPlan.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MIGRATION = '202612191438_10457_portfolio_money_minor_units.sql';
const MIGRATION_SQL = readFileSync(join(ROOT, 'cloudflare-worker/sql/migrations', MIGRATION), 'utf8');
const SRC = join(ROOT, 'cloudflare-worker/src');
const JWT_SECRET = 'unit-test-jwt-secret-10457-0123456789-abcdef';
const ADMIN = 1;

// ---------------------------------------------------------------- 1. backfill

/** Old-shape rows and the exact integer each must become. `null` is NULL. */
const MARKS: Array<{ uid: string; fmv: unknown; post_money: unknown; fmv_minor: number | null; post_money_minor: number | null }> = [
  { uid: 'm-noise', fmv: 0.1 + 0.2, post_money: null, fmv_minor: 30, post_money_minor: null },          // 0.30000000000000004
  { uid: 'm-half', fmv: 1.005, post_money: 2.675, fmv_minor: 101, post_money_minor: 268 },              // stored as 1.00499999…, 2.67499999…
  { uid: 'm-zero', fmv: 0, post_money: 0, fmv_minor: 0, post_money_minor: 0 },
  { uid: 'm-neg', fmv: -10.005, post_money: 12_500_000.125, fmv_minor: -1001, post_money_minor: 1_250_000_013 },
  { uid: 'm-big', fmv: 1_234_567.895, post_money: 'not a number', fmv_minor: 123_456_790, post_money_minor: null },
];
const DISTRIBUTIONS = [
  { uid: 'd-noise', amount: 0.7 + 0.1, amount_minor: 80 },   // 0.7999999999999999
  { uid: 'd-half', amount: 0.005, amount_minor: 1 },
  { uid: 'd-under', amount: 0.004999, amount_minor: 0 },
  { uid: 'd-whole', amount: 450_000, amount_minor: 45_000_000 },
];
const POSITIONS = [
  { uid: 'p-zero', invested_amount: 0, minor: 0 },
  { uid: 'p-noise', invested_amount: 99.99 * 3, minor: 29_997 },   // 299.96999999999997
  { uid: 'p-half', invested_amount: 8.345, minor: 835 },          // stored as 8.3449999…
];

function preMigrationDb() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db, { below: migrationNumber(MIGRATION) });
  return db;
}

function seedOldRows(db: DatabaseSync) {
  const mark = db.prepare(`INSERT INTO portfolio_marks (uid, project_id, as_of_date, fmv, post_money) VALUES (?, 1, '2026-06-30', ?, ?)`);
  for (const m of MARKS) mark.run(m.uid, m.fmv as any, m.post_money as any);
  const dist = db.prepare(`INSERT INTO portfolio_distributions (uid, project_id, distribution_date, amount) VALUES (?, 1, '2026-06-30', ?)`);
  for (const d of DISTRIBUTIONS) dist.run(d.uid, d.amount);
  const pos = db.prepare(`INSERT INTO portfolio_positions (uid, project_id, round_name, invested_amount) VALUES (?, 1, 'Seed', ?)`);
  for (const p of POSITIONS) pos.run(p.uid, p.invested_amount);
}

test('#10457 the schema before the migration has no integer, currency or supersedes column', () => {
  const db = preMigrationDb();
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name);
  assert.ok(!cols('portfolio_marks').includes('fmv_minor'));
  assert.ok(!cols('portfolio_distributions').includes('amount_minor'));
  assert.ok(!cols('portfolio_positions').includes('invested_amount_minor'));
});

test('#10457 the backfill: exact integers, half away from zero, NULL stays NULL, currency USD', () => {
  const db = preMigrationDb();
  seedOldRows(db);
  db.exec(MIGRATION_SQL);

  const marks = db.prepare(`SELECT uid, fmv_minor, post_money_minor, typeof(fmv_minor) AS t, currency, supersedes_mark_id FROM portfolio_marks ORDER BY id`).all() as any[];
  assert.deepEqual(
    marks.map((m) => [m.uid, m.fmv_minor, m.post_money_minor, m.currency, m.supersedes_mark_id]),
    MARKS.map((m) => [m.uid, m.fmv_minor, m.post_money_minor, 'USD', null]),
  );
  assert.ok(marks.every((m) => m.t === 'integer'), 'stored as INTEGER, not REAL');

  const dists = db.prepare(`SELECT uid, amount_minor, currency, supersedes_distribution_id FROM portfolio_distributions ORDER BY id`).all() as any[];
  assert.deepEqual(dists.map((d) => [d.uid, d.amount_minor, d.currency, d.supersedes_distribution_id]),
    DISTRIBUTIONS.map((d) => [d.uid, d.amount_minor, 'USD', null]));

  const pos = db.prepare(`SELECT uid, invested_amount_minor, currency FROM portfolio_positions ORDER BY id`).all() as any[];
  assert.deepEqual(pos.map((p) => [p.uid, p.invested_amount_minor, p.currency]), POSITIONS.map((p) => [p.uid, p.minor, 'USD']));

  // The REAL columns are left exactly as they were.
  assert.equal((db.prepare(`SELECT fmv FROM portfolio_marks WHERE uid = 'm-noise'`).get() as any).fmv, 0.1 + 0.2);
});

test('#10457 the Worker rounds exactly as the migration does', () => {
  const db = preMigrationDb();
  const sql = db.prepare(`SELECT CASE WHEN typeof(?1) IN ('integer', 'real') THEN CAST(ROUND(ROUND(?1 * 100, 6)) AS INTEGER) END AS v`);
  for (const x of [0.1 + 0.2, 1.005, 2.675, -10.005, 0, 0.005, -0.005, 0.004999, 8.345, 1_234_567.895, 99.99 * 3, 12_500_000.125]) {
    assert.equal(toMinorUnits(x), (sql.get(x) as any).v, String(x));
  }
  assert.equal(toMinorUnits(null), null);
  assert.equal(toMinorUnits(''), null);
  assert.equal(toMinorUnits('not a number'), null);
  assert.equal(fromMinorUnits(null), null);
  assert.equal(fromMinorUnits(101), 1.01);
});

test('#10457 a row written with the REAL column only (a Worker one version back) gets its integer and currency', () => {
  const db = preMigrationDb();
  db.exec(MIGRATION_SQL);
  seedOldRows(db);
  const m = db.prepare(`SELECT fmv_minor, post_money_minor, currency FROM portfolio_marks WHERE uid = 'm-half'`).get() as any;
  assert.deepEqual([m.fmv_minor, m.post_money_minor, m.currency], [101, 268, 'USD']);
  const n = db.prepare(`SELECT post_money_minor FROM portfolio_marks WHERE uid = 'm-noise'`).get() as any;
  assert.equal(n.post_money_minor, null, 'a NULL post-money stays NULL');
  db.exec(`UPDATE portfolio_positions SET invested_amount = 1.005 WHERE uid = 'p-zero'`);
  assert.equal((db.prepare(`SELECT invested_amount_minor FROM portfolio_positions WHERE uid = 'p-zero'`).get() as any).invested_amount_minor, 101);
});

// ---------------------------------------------------------------- 2–4. the API

function base() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.prepare(`INSERT INTO users (id, role, founder_id, name, email, is_active) VALUES (?, 'admin', NULL, 'Ada', 'ada@axal.example', 1)`).run(ADMIN);
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (1, 'pa', 'Venture Alpha', 10), (2, 'pb', 'Venture Beta', 20);`);
  return db;
}

const app = new Hono<any>();
app.route('/api/positions', positions);
const ctx = { waitUntil() {}, passThroughOnException() {} };

async function call(db: DatabaseSync, method: string, path: string, body?: unknown) {
  const token = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await app.fetch(new Request(`http://t/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any, ctx as any);
  } catch (e) {
    if (e instanceof Response) res = e; else throw e;
  }
  const text = await res.text();
  let parsed: any = null; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

/** Every column of one row, as SQLite's own literal: equal strings mean byte-for-byte the same row. */
function rowBytes(db: DatabaseSync, table: string, uid: string): string {
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => `quote(${c.name})`);
  return (db.prepare(`SELECT ${cols.join(` || '|' || `)} AS b FROM ${table} WHERE uid = ?`).get(uid) as any).b;
}

test('#10457 the writers store integer cents, the currency and the REAL value derived from the integer', async () => {
  const db = base();
  const pos = await call(db, 'POST', '/positions', { project_id: 1, round_name: 'Seed', invested_amount: 1.005, position_date: '2026-01-10' });
  assert.equal(pos.status, 201);
  assert.equal(pos.body.invested_amount, 1.01, 'the response keeps its dollar field');
  const p = db.prepare(`SELECT invested_amount_minor, invested_amount, currency FROM portfolio_positions WHERE uid = ?`).get(pos.body.uid) as any;
  assert.deepEqual([p.invested_amount_minor, p.invested_amount, p.currency], [101, 1.01, 'USD']);

  const put = await call(db, 'PUT', `/positions/${pos.body.uid}`, { invested_amount: 0.1 + 0.2 });
  assert.equal(put.status, 200);
  const q = db.prepare(`SELECT invested_amount_minor, invested_amount FROM portfolio_positions WHERE uid = ?`).get(pos.body.uid) as any;
  assert.deepEqual([q.invested_amount_minor, q.invested_amount], [30, 0.3]);

  const mark = await call(db, 'POST', '/positions/pa/marks', { fmv: 2.675, post_money: 8.345, as_of_date: '2026-06-30' });
  assert.equal(mark.status, 201);
  assert.deepEqual([mark.body.fmv, mark.body.post_money], [2.68, 8.35]);
  const m = db.prepare(`SELECT fmv_minor, post_money_minor, fmv, post_money, currency FROM portfolio_marks WHERE uid = ?`).get(mark.body.uid) as any;
  assert.deepEqual([m.fmv_minor, m.post_money_minor, m.fmv, m.post_money, m.currency], [268, 835, 2.68, 8.35, 'USD']);

  const noPost = await call(db, 'POST', '/positions/pa/marks', { fmv: 5, as_of_date: '2026-07-31' });
  const np = db.prepare(`SELECT post_money_minor FROM portfolio_marks WHERE uid = ?`).get(noPost.body.uid) as any;
  assert.equal(np.post_money_minor, null, 'no post-money is NULL, not 0');

  const dist = await call(db, 'POST', '/positions/pa/distributions', { amount: 0.7 + 0.1, distribution_date: '2026-08-01' });
  assert.equal(dist.status, 201);
  assert.equal(dist.body.amount, 0.8);
  const d = db.prepare(`SELECT amount_minor, amount, currency FROM portfolio_distributions WHERE uid = ?`).get(dist.body.uid) as any;
  assert.deepEqual([d.amount_minor, d.amount, d.currency], [80, 0.8, 'USD']);
});

test('#10457 a mark correction is a new row; the old row is unchanged and the selector takes the correction', async () => {
  const db = base();
  await call(db, 'POST', '/positions', { project_id: 1, round_name: 'Seed', invested_amount: 1000, position_date: '2026-01-10' });
  const first = await call(db, 'POST', '/positions/pa/marks', { fmv: 1500, as_of_date: '2026-06-30', basis: 'gp_estimate' });
  const before = rowBytes(db, 'portfolio_marks', first.body.uid);

  // The correction is dated EARLIER than the row it replaces, so only skipping
  // the superseded row (not "newest date wins") makes it the answer.
  const corr = await call(db, 'POST', '/positions/pa/marks', { fmv: 1200, as_of_date: '2026-06-15', basis: 'round_price', supersedes_uid: first.body.uid });
  assert.equal(corr.status, 201);
  const oldId = (db.prepare(`SELECT id FROM portfolio_marks WHERE uid = ?`).get(first.body.uid) as any).id;
  assert.equal(corr.body.supersedes_mark_id, oldId, 'the new row points at the one it replaces');
  assert.notEqual(corr.body.uid, first.body.uid);
  assert.equal(rowBytes(db, 'portfolio_marks', first.body.uid), before, 'the superseded row is byte-for-byte unchanged');
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM portfolio_marks WHERE project_id = 1`).get() as any).n, 2);

  const env = { DB: d1Over(db) } as any;
  const sel = await latestProjectMarks(env, { projectIds: [1], asOf: null, scope: { kind: 'firm' } });
  assert.deepEqual([sel.get(1)?.uid, sel.get(1)?.fmv_minor, sel.get(1)?.fmv], [corr.body.uid, 120_000, 1200]);

  const list = await call(db, 'GET', '/positions');
  const row = list.body.items.find((i: any) => i.project_id === 1);
  assert.deepEqual([row.fmv, row.mark_as_of, row.total_invested], [1200, '2026-06-15', 1000]);

  const again = await call(db, 'POST', '/positions/pa/marks', { fmv: 1300, as_of_date: '2026-06-30', supersedes_uid: first.body.uid });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'supersedes_already_superseded');
  const other = await call(db, 'POST', '/positions/pb/marks', { fmv: 1300, as_of_date: '2026-06-30', supersedes_uid: corr.body.uid });
  assert.equal(other.status, 404, "another company's mark cannot be corrected from here");
  assert.equal(other.body.error, 'supersedes_not_found');
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM portfolio_marks`).get() as any).n, 2, 'nothing was recorded by a refusal');

  assert.throws(() => db.prepare(`UPDATE portfolio_marks SET fmv_minor = 1, fmv = 0.01 WHERE uid = ?`).run(first.body.uid),
    /never in place/, 'the database refuses an in-place edit');
});

test('#10457 a distribution correction replaces the original in every total', async () => {
  const db = base();
  await call(db, 'POST', '/positions', { project_id: 1, round_name: 'Seed', invested_amount: 1000, position_date: '2026-01-10' });
  const first = await call(db, 'POST', '/positions/pa/distributions', { amount: 400, distribution_date: '2026-05-01' });
  const before = rowBytes(db, 'portfolio_distributions', first.body.uid);
  const corr = await call(db, 'POST', '/positions/pa/distributions', { amount: 250, distribution_date: '2026-05-01', supersedes_uid: first.body.uid });
  assert.equal(corr.status, 201);
  assert.equal(rowBytes(db, 'portfolio_distributions', first.body.uid), before, 'the superseded row is byte-for-byte unchanged');

  const analytics = await call(db, 'GET', '/positions/analytics');
  assert.equal(analytics.body.distributed, 250);
  assert.equal(analytics.body.dpi, 0.25);
  const list = await call(db, 'GET', '/positions');
  assert.equal(list.body.items.find((i: any) => i.project_id === 1).distributed, 250);
  const detail = await call(db, 'GET', '/positions/pa');
  assert.equal(detail.body.rollup.distributed, 250);
  assert.deepEqual(detail.body.distributions.map((d: any) => d.uid), [corr.body.uid]);

  const again = await call(db, 'POST', '/positions/pa/distributions', { amount: 1, distribution_date: '2026-05-01', supersedes_uid: first.body.uid });
  assert.equal(again.status, 409);
  assert.throws(() => db.prepare(`UPDATE portfolio_distributions SET amount_minor = 1 WHERE uid = ?`).run(corr.body.uid), /never in place/);
});

test('#10457 a total across two currencies is refused, not summed', async () => {
  const db = base();
  await call(db, 'POST', '/positions', { project_id: 1, round_name: 'Seed', invested_amount: 1000, position_date: '2026-01-10' });
  db.exec(`INSERT INTO portfolio_positions (uid, project_id, round_name, invested_amount_minor, currency, invested_amount, position_date)
           VALUES ('eur', 2, 'Seed', 50000, 'EUR', 500, '2026-02-01')`);
  for (const path of ['/positions/analytics', '/positions']) {
    const r = await call(db, 'GET', path);
    assert.equal(r.status, 409, path);
    assert.equal(r.body.error, 'currency_mixed', path);
    assert.deepEqual(r.body.currencies, ['EUR', 'USD'], path);
  }
  assert.equal(singleCurrency(['USD', 'USD', null]).ok, true);
  assert.equal(singleCurrency(['USD', 'EUR']).ok, false);
  const s = summarizePortfolio(
    [{ id: 1, project_id: 1, invested_amount_minor: 100, currency: 'USD', position_date: '2026-01-01' },
     { id: 2, project_id: 2, invested_amount_minor: 100, currency: 'EUR', position_date: '2026-01-01' }], []);
  assert.equal(s.invested.available, false);
  assert.equal(s.invested.reason, 'mixed_currency');
});

test('#10457 the fund metrics are summed in integers and the ratios taken from them', () => {
  const m = computeFundMetricsMinor([
    { date: '2026-01-01', amount_minor: 10, kind: 'contribution' },
    { date: '2026-01-02', amount_minor: 20, kind: 'contribution' },
    { date: '2026-06-01', amount_minor: 10, kind: 'distribution' },
  ], 0, '2026-06-30');
  // 0.1 + 0.2 in dollars is 0.30000000000000004; in cents it is 30.
  assert.equal(m.paid_in, 0.3);
  assert.equal(m.dpi, 0.3333);
  const s = summarizePortfolio(
    [{ id: 1, project_id: 1, invested_amount_minor: 10, position_date: '2026-01-01' },
     { id: 2, project_id: 1, invested_amount_minor: 20, position_date: '2026-02-01' }],
    [{ id: 1, project_id: 1, as_of_date: '2026-06-30', fmv_minor: 90 },
     { id: 2, project_id: 1, as_of_date: '2026-05-31', fmv_minor: 60, supersedes_mark_id: 1 }]);
  assert.deepEqual([s.invested.value, s.held.value, s.follow_ons.amount, s.gross_moic.value], [0.3, 0.6, 0.2, 2],
    'a superseded mark is never the latest, even when it is newer');
});

// ---------------------------------------------------------------- 5. source

const READERS = [
  'services/portfolioMetrics.ts', 'services/portfolioValuation.ts', 'services/spinoutFundMetrics.ts',
  'routes/positions.ts', 'routes/position_activity.ts', 'routes/mark_requests.ts', 'services/markRequestDrafts.ts',
  'routes/spinout_lab.ts',
];
const TABLES = /\bportfolio_(marks|distributions|positions)\b(?!_)/;
const REAL_COLUMNS = /\b(fmv|post_money|amount|invested_amount)\b/;

/** Every string or template literal in a file (comments removed first). */
function literals(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  return [...code.matchAll(/`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g)].map((m) => m[0]);
}

test('#10457 the readers select no REAL money column of the three tables, and never SELECT *', () => {
  let reads = 0;
  for (const f of READERS) {
    for (const lit of literals(readFileSync(join(SRC, f), 'utf8'))) {
      if (!TABLES.test(lit) || !/\bSELECT\b/i.test(lit) || /^\W*(INSERT|UPDATE)\b/i.test(lit)) continue;
      reads++;
      assert.doesNotMatch(lit, REAL_COLUMNS, `${f} reads a REAL money column:\n${lit}`);
      assert.doesNotMatch(lit, /SELECT\s+\*/i, `${f} selects every column:\n${lit}`);
    }
  }
  assert.ok(reads >= 15, `the scan found the readers' SQL (${reads})`);
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(n) ? [p] : [];
  });
}

test('#10457 only the four positions.ts handlers write a money column, and each writes the integer beside it', () => {
  const writes: Array<{ file: string; sql: string }> = [];
  for (const file of walk(SRC)) {
    for (const lit of literals(readFileSync(file, 'utf8'))) {
      if (/\b(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE)\s+portfolio_(marks|distributions|positions)\b(?!_)/i.test(lit)) writes.push({ file: file.slice(SRC.length + 1), sql: lit });
    }
  }
  const money = writes.filter((w) => REAL_COLUMNS.test(w.sql) || /_minor\b/.test(w.sql));
  assert.deepEqual([...new Set(money.map((w) => w.file))], ['routes/positions.ts'], 'no other file writes a money column');
  assert.equal(money.length, 5, 'record a mark, record a distribution, create a position (two shapes) and update a position');
  for (const w of money) {
    for (const [real, minor] of [['fmv', 'fmv_minor'], ['post_money', 'post_money_minor'], ['amount', 'amount_minor'], ['invested_amount', 'invested_amount_minor']]) {
      if (new RegExp(`\\b${real}\\b`).test(w.sql)) assert.match(w.sql, new RegExp(`\\b${minor}\\b`), `${w.file} writes ${real} without ${minor}`);
    }
    assert.match(w.sql, /\bcurrency\b/, `${w.file} writes money without its currency`);
  }
});
