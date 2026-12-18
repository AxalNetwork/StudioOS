/**
 * D7711 (#7711) — a market-intelligence observation is stored once, a revised
 * value is linked to the one it replaces, and a source is fetched only when
 * its cadence is due.
 *
 * On real SQLite (migrations 030, 379, 7707, 7708 and 7711), with a clock the
 * test sets and one invented provider registered here (`fixture_stats`, at
 * `stats.example.test`), whose paginated answers are recorded inline. No
 * network, no model call, no real data.
 *
 *   1. An unchanged observation is stored once: a second fetch adds no row
 *      and moves only that row's retrieval date.
 *   2. A revised value adds one row linked to the one it replaces, which is
 *      marked superseded.
 *   3. A late or out-of-order reading never becomes the current value and
 *      never moves the retrieval date back.
 *   4. A retry of the same provider response is idempotent; a failing
 *      provider records a failed run and removes nothing.
 *   5. A paginated response is written as one revision set: all or nothing.
 *   6. A run interrupted mid-write leaves no partial state, and the next run
 *      completes.
 *   7. A row with no period: one per source, sector, geo, metric and UTC day.
 *   8. Cadence: a source is fetched only when due, and says when it is next
 *      due (run detail and the health route).
 *   9. Index scores, source counts and mix are equal whether rows were
 *      stored the old way (one per fetch) or the new.
 *  10. A row held unchanged for more than 30 days is still in the citations read.
 *  11. Every Worker read of market_intel_rows reads the retrieval date or is
 *      unaffected.
 *  12. The migration loads on a fresh schema; schema.ts reaches the same shape.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/market_intel_identity_7711.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import {
  runSourcesByCadence, runFreeConnectors, recomputeIndexes, persistRows,
  cadenceBucketStart, nextCadenceBucket, dueState, SECTORS,
} from '../src/services/market_intel/aggregator.ts';
import { registerSource, type CommonRow } from '../src/services/market_intel/registry.ts';
import { STUB_CITATION_PREFIX } from '../src/services/market_intel/liveRows.ts';
import { ensureMarketIntelSchema } from '../src/services/market_intel/schema.ts';
import '../src/services/market_intel/sources/index.ts';
import marketIntel from '../src/routes/market_intel.ts';
import healthRoutes, { mount as healthMount, NOT_FETCHED_REASON } from '../src/routes/admin_market_intel_health.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION_7711 = '../sql/migrations/202612091256_7711_market_intel_row_identity.sql';
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ADMIN = 1;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Monday 23 November 2026, 00:05 UTC: the six-hourly slot. */
const T0 = Date.parse('2026-11-23T00:05:00.000Z');
mock.timers.enable({ apis: ['Date'], now: T0 });
const at = (ms: number) => { mock.timers.setTime(ms); return new Date(ms); };
const iso = (ms: number) => new Date(ms).toISOString();
const [S0, S1, S2, S3] = SECTORS;
type Db = InstanceType<typeof DatabaseSync>;

function fixture(): Db {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
                        jwt_min_iat INTEGER, name TEXT, email TEXT);
    CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, timezone TEXT DEFAULT 'UTC',
                                digest_frequency TEXT DEFAULT 'weekly');
  `);
  for (const f of ['030_market_intel.sql', '379_market_intel_index_basis.sql',
    '202611191833_7707_market_intel_row_dates_runs.sql', '202611220337_7708_market_intel_index_window.sql']) {
    db.exec(readFileSync(resolve(here, '../sql/migrations', f), 'utf8'));
  }
  db.exec(readFileSync(resolve(here, MIGRATION_7711), 'utf8'));
  db.prepare(`INSERT INTO users (id, role, name, email) VALUES (?, 'admin', 'Ada', 'ada@example.test')`).run(ADMIN);
  return db;
}

function kv() {
  const m = new Map<string, string>();
  return {
    async get(k: string) { return m.has(k) ? m.get(k)! : null; },
    async put(k: string, v: string) { m.set(k, v); },
    async delete(k: string) { m.delete(k); },
  };
}

function envFor(db: Db, extra: Record<string, unknown> = {}) {
  return { JWT_SECRET, ENVIRONMENT: 'production', DB: d1Over(db), RATE_LIMITS: kv(), MI_FLAG_FIXTURE_STATS: 'live', ...extra } as any;
}

/* ------------------------------------------------------------------ */
/* The invented provider                                               */
/* ------------------------------------------------------------------ */

type Item = { sector: string; geo?: string; period?: string | null; value: number; raw: number; scope?: string; cite?: string };
/** What the provider answers: one array per page. */
let PAGES: Item[][] = [];
let FAIL: ((page: number) => Response | null) | null = null;
const requested: string[] = [];

registerSource({
  key: 'fixture_stats',
  display_name: 'Fixture statistics (invented)',
  category: 'public_data',
  cadence: 'weekly',
  dimensions: ['capital'],
  weight: 0.5,
  status: 'live',
  daily_cap: 10_000,
  async fetchLive(_env, _opts) {
    const now = new Date().toISOString();
    const rows: CommonRow[] = [];
    for (let page = 1; page <= PAGES.length; page++) {
      const res = await fetch(`https://stats.example.test/v1/observations?page=${page}`);
      if (!res.ok) throw new Error(`live_fetch_failed page${page}:http_${res.status}`);
      const body = await res.json() as { items: Item[] };
      for (const it of body.items) {
        rows.push({
          source_key: 'fixture_stats', sector: it.sector, geo: it.geo ?? 'global', metric_key: 'capital',
          metric_value: it.value, raw_value: it.raw, unit: 'pct', ts: now, retrieved_at: now,
          citation_url: it.cite ?? `https://stats.example.test/series/${it.sector.length}`,
          observed_period: it.period ?? null, observed_period_end: it.period ? `${it.period}-12-31` : null,
          scope: (it.scope ?? 'context') as CommonRow['scope'],
        });
      }
    }
    return rows;
  },
  fetchStub: () => [],
});

/** Run `fn` with the provider answering PAGES; every other host is refused. */
function withProvider<T>(fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'stats.example.test') throw new Error(`unrecorded host ${url.hostname}`);
    requested.push(url.toString());
    const page = Number(url.searchParams.get('page'));
    const failed = FAIL?.(page);
    if (failed) return failed;
    return new Response(JSON.stringify({ page, items: PAGES[page - 1] ?? [] }), { status: 200 });
  }) as any;
  return fn().finally(() => { globalThis.fetch = real; });
}

const run = (env: any, when: number, fn: typeof runSourcesByCadence = runSourcesByCadence) =>
  withProvider(() => fn(env, 'weekly', at(when)));
const mine = (r: { details: Array<{ source: string }> }) => r.details.find((d) => d.source === 'fixture_stats') as any;

const rowsOf = (db: Db) =>
  db.prepare(`SELECT * FROM market_intel_rows WHERE source_key = 'fixture_stats' ORDER BY id`).all() as any[];
const runsOf = (db: Db) =>
  db.prepare(`SELECT * FROM market_intel_source_runs WHERE source_key = 'fixture_stats' ORDER BY id`).all() as any[];
const snapshot = (db: Db) => JSON.stringify(db.prepare('SELECT * FROM market_intel_rows ORDER BY id').all());
const current = (db: Db) => rowsOf(db).filter((r) => r.superseded_at === null);

const ANNUAL: Item[] = [
  { sector: S0, period: '2025', value: 0.5, raw: 25 },
  { sector: S1, period: '2025', value: 0.4, raw: 20 },
];

/** A reading built by hand, for the writer alone. */
function reading(over: Partial<CommonRow> & { when: number }): CommonRow {
  const { when, ...rest } = over;
  return {
    source_key: 'fixture_stats', sector: S0, geo: 'global', metric_key: 'capital', metric_value: 0.5, raw_value: 25,
    unit: 'pct', ts: iso(when), retrieved_at: iso(when), citation_url: 'https://stats.example.test/series/a',
    observed_period: '2025', observed_period_end: '2025-12-31', scope: 'context', ...rest,
  };
}

test.beforeEach(() => { PAGES = [ANNUAL]; FAIL = null; requested.length = 0; at(T0); });

/* ------------------------------------------------------------------ */
/* 1. Stored once                                                      */
/* ------------------------------------------------------------------ */

test('a second fetch of the same response adds no row and moves only that row\'s retrieval date', async () => {
  const db = fixture();
  const env = envFor(db);
  const first = mine(await run(env, T0));
  assert.deepEqual([first.mode, first.inserted, first.unchanged], ['live', 2, 0]);
  const before = rowsOf(db);
  assert.equal(before.length, 2);
  for (const r of before) {
    assert.match(r.observation_key, /^fixture_stats\|.+\|global\|capital\|p:2025$/);
    assert.deepEqual([r.superseded_at, r.supersedes_row_id], [null, null]);
  }

  const T1 = T0 + 7 * DAY;
  const second = mine(await run(env, T1));
  assert.deepEqual([second.mode, second.inserted, second.unchanged], ['live', 0, 2]);
  const after = rowsOf(db);
  assert.equal(after.length, 2, 'no row added');
  for (let i = 0; i < 2; i++) {
    assert.equal(after[i].retrieved_at, iso(T1), 'the retrieval date moved to the second fetch');
    const { retrieved_at: _a, ...restAfter } = after[i];
    const { retrieved_at: _b, ...restBefore } = before[i];
    assert.deepEqual(restAfter, restBefore, 'nothing else moved: id, ts, created_at, value, key');
    assert.equal(after[i].ts, iso(T0), 'ts stays the time the row was first stored');
  }
  assert.deepEqual(runsOf(db).map((r) => [r.outcome, r.rows_seen, r.rows_inserted, r.rows_unchanged]),
    [['fetched', 2, 2, 0], ['fetched', 2, 0, 2]]);
});

/* ------------------------------------------------------------------ */
/* 2. A revised value                                                  */
/* ------------------------------------------------------------------ */

test('a revised value adds one row linked to the one it replaces, and the replaced row is marked', async () => {
  const db = fixture();
  const env = envFor(db);
  await run(env, T0);
  const [old0, old1] = rowsOf(db);
  const T1 = T0 + 7 * DAY;
  PAGES = [[{ ...ANNUAL[0], value: 0.55, raw: 27.5 }, ANNUAL[1]]];
  const r = mine(await run(env, T1));
  assert.deepEqual([r.inserted, r.unchanged, r.revised, r.stale], [1, 1, 1, 0]);
  const rows = rowsOf(db);
  assert.equal(rows.length, 3, 'one row added');
  const revised = rows[2];
  assert.deepEqual([revised.sector, revised.metric_value, revised.raw_value], [S0, 0.55, 27.5]);
  assert.equal(revised.supersedes_row_id, old0.id, 'linked to the row it replaces');
  assert.equal(revised.observation_key, old0.observation_key);
  assert.equal(revised.superseded_at, null);
  const replaced = rows.find((x) => x.id === old0.id);
  assert.equal(replaced.superseded_at, iso(T1), 'the replaced row is marked when it was replaced');
  assert.equal(replaced.metric_value, 0.5, 'and keeps its value');
  assert.equal(rows.find((x) => x.id === old1.id).superseded_at, null, 'the unchanged one is not touched');
  assert.equal(current(db).length, 2, 'one current row per observation');
  assert.throws(() => db.prepare(`UPDATE market_intel_rows SET superseded_at = NULL WHERE id = ?`).run(old0.id),
    /UNIQUE/, 'the index refuses two current rows for one observation');

  // The next week confirms the revised value: it is the one held now.
  const T2 = T1 + 7 * DAY;
  const again = mine(await run(env, T2));
  assert.deepEqual([again.inserted, again.unchanged, again.revised], [0, 2, 0]);
  assert.equal(rowsOf(db).find((x) => x.id === revised.id).retrieved_at, iso(T2));
  assert.equal(rowsOf(db).find((x) => x.id === old0.id).retrieved_at, iso(T0), 'the replaced row keeps its last retrieval');
});

/* ------------------------------------------------------------------ */
/* 3. Late and out-of-order readings                                   */
/* ------------------------------------------------------------------ */

test('an older reading never becomes the current value and never moves freshness backwards', async () => {
  const db = fixture();
  const env = envFor(db);
  const T2 = T0 + 2 * HOUR, T1 = T0 + HOUR, T3 = T0 + 3 * HOUR;
  assert.equal((await persistRows(env, [reading({ when: T2, metric_value: 0.6, raw_value: 30 })])).inserted, 1);
  const held = snapshot(db);

  // A run that fetched earlier finishes later, with a different value.
  const late = await persistRows(env, [reading({ when: T1, metric_value: 0.5, raw_value: 25 })]);
  assert.deepEqual(late, { inserted: 0, unchanged: 0, revised: 0, stale: 1 });
  assert.equal(snapshot(db), held, 'not stored, nothing superseded');

  // The same value, read earlier: confirmed, and the retrieval date stays.
  const sameOlder = await persistRows(env, [reading({ when: T1, metric_value: 0.6, raw_value: 30 })]);
  assert.deepEqual(sameOlder, { inserted: 0, unchanged: 1, revised: 0, stale: 0 });
  assert.equal(rowsOf(db)[0].retrieved_at, iso(T2), 'freshness never moves back');

  // A later reading of the same value moves it forward.
  await persistRows(env, [reading({ when: T3, metric_value: 0.6, raw_value: 30 })]);
  assert.equal(rowsOf(db)[0].retrieved_at, iso(T3));

  // Out of order inside one response: the later reading wins, the earlier is never stored.
  const T5 = T0 + 5 * HOUR, T4 = T0 + 4 * HOUR;
  const mixed = await persistRows(env, [
    reading({ when: T5, metric_value: 0.7, raw_value: 35 }),
    reading({ when: T4, metric_value: 0.65, raw_value: 32.5 }),
  ]);
  assert.deepEqual(mixed, { inserted: 1, unchanged: 0, revised: 1, stale: 1 });
  const cur = current(db);
  assert.equal(cur.length, 1);
  assert.deepEqual([cur[0].metric_value, cur[0].retrieved_at], [0.7, iso(T5)]);
  assert.ok(!rowsOf(db).some((r) => r.metric_value === 0.65), 'the earlier reading was never stored');

  // The same, with the earlier reading listed first.
  const T7 = T0 + 7 * HOUR, T6 = T0 + 6 * HOUR;
  await persistRows(env, [
    reading({ when: T6, metric_value: 0.75, raw_value: 37.5 }),
    reading({ when: T7, metric_value: 0.8, raw_value: 40 }),
  ]);
  assert.deepEqual(current(db).map((r) => [r.metric_value, r.retrieved_at]), [[0.8, iso(T7)]]);
  assert.ok(!rowsOf(db).some((r) => r.metric_value === 0.75), 'the earlier reading was never stored');
});

test('a confirmation that lands after an overlapping run moved the row on never moves it back', async () => {
  const db = fixture();
  const env = envFor(db);
  await persistRows(env, [reading({ when: T0 })]);
  // Between this writer's read and its batch, a later run confirms the row at T0 + 3h.
  const real = env.DB;
  env.DB = {
    ...real,
    batch: (stmts: any[]) => {
      db.prepare(`UPDATE market_intel_rows SET retrieved_at = ?`).run(iso(T0 + 3 * HOUR));
      return real.batch(stmts);
    },
  };
  await persistRows(env, [reading({ when: T0 + HOUR })]);
  assert.equal(rowsOf(db)[0].retrieved_at, iso(T0 + 3 * HOUR), 'the write is guarded in SQL, not only by what it read');

  // A revision read at T0 + 3.5h (after the held row), racing a confirmation at T0 + 4h: it must not become current.
  env.DB = {
    ...real,
    batch: (stmts: any[]) => {
      db.prepare(`UPDATE market_intel_rows SET retrieved_at = ?`).run(iso(T0 + 4 * HOUR));
      return real.batch(stmts);
    },
  };
  await assert.rejects(() => persistRows(env, [reading({ when: T0 + 3.5 * HOUR, metric_value: 0.9, raw_value: 45 })]), /UNIQUE/);
  assert.deepEqual(current(db).map((r) => [r.metric_value, r.retrieved_at]), [[0.5, iso(T0 + 4 * HOUR)]],
    'the batch rolled back: the later-confirmed value stays current');
});

test('development stub rows are appended as before and carry no identity', async () => {
  const db = fixture();
  const env = envFor(db);
  const stub = reading({ when: T0, citation_url: `${STUB_CITATION_PREFIX}fixture_stats` });
  assert.equal((await persistRows(env, [stub])).inserted, 1);
  assert.equal((await persistRows(env, [stub])).inserted, 1);
  assert.deepEqual(rowsOf(db).map((r) => r.observation_key), [null, null]);
});

/* ------------------------------------------------------------------ */
/* 4. Retries and failures                                             */
/* ------------------------------------------------------------------ */

test('a retry of the same provider response is idempotent', async () => {
  const db = fixture();
  const env = envFor(db);
  const rows = [reading({ when: T0 }), reading({ when: T0, sector: S1, metric_value: 0.4, raw_value: 20 })];
  assert.deepEqual(await persistRows(env, rows), { inserted: 2, unchanged: 0, revised: 0, stale: 0 });
  const once = snapshot(db);
  assert.deepEqual(await persistRows(env, rows), { inserted: 0, unchanged: 2, revised: 0, stale: 0 });
  assert.deepEqual(await persistRows(env, rows), { inserted: 0, unchanged: 2, revised: 0, stale: 0 });
  assert.equal(snapshot(db), once, 'the table is exactly as after the first write');
});

test('a failing provider records a failed run, removes nothing, and the source is retried at its next slot', async () => {
  const db = fixture();
  const env = envFor(db);
  await run(env, T0);
  const held = snapshot(db);
  const T1 = T0 + 7 * DAY;
  FAIL = () => new Response('maintenance', { status: 503 });
  const failed = mine(await run(env, T1));
  assert.deepEqual([failed.mode, failed.reason, failed.outcome, failed.error_class], ['skipped', 'fetch_failed', 'failed', 'http_503']);
  assert.equal(snapshot(db), held, 'nothing removed, nothing superseded');
  assert.equal(failed.next_due_at, iso(Date.parse('2026-11-30T00:00:00.000Z')), 'still due in this week');

  // The next six-hourly slot, same week: due again, and the retry of the same response confirms.
  FAIL = null;
  const retry = mine(await run(env, T1 + 6 * HOUR));
  assert.deepEqual([retry.mode, retry.inserted, retry.unchanged], ['live', 0, 2]);
  assert.equal(rowsOf(db).length, 2);
  assert.deepEqual(runsOf(db).map((r) => r.outcome), ['fetched', 'failed', 'fetched']);
});

/* ------------------------------------------------------------------ */
/* 5. A paginated response is one revision set                         */
/* ------------------------------------------------------------------ */

function countingBatches(env: any) {
  const batches: number[] = [];
  const real = env.DB;
  env.DB = { ...real, batch: async (stmts: any[]) => { batches.push(stmts.length); return real.batch(stmts); } };
  return batches;
}

test('a paginated response is written atomically: a bad row on page 2 leaves page 1 unwritten', async () => {
  const db = fixture();
  const env = envFor(db);
  PAGES = [ANNUAL, [{ sector: S2, period: '2025', value: 0.3, raw: 15 }, { sector: S3, period: '2025', value: 0.2, raw: 10 }]];
  await run(env, T0);
  assert.equal(rowsOf(db).length, 4);
  const held = snapshot(db);

  // Every value revised; page 2 also carries a row the table refuses.
  const T1 = T0 + 7 * DAY;
  PAGES = [
    [{ ...ANNUAL[0], value: 0.51, raw: 25.5 }, { ...ANNUAL[1], value: 0.41, raw: 20.5 }],
    [{ sector: S2, period: '2025', value: 0.31, raw: 15.5 }, { sector: S3, period: '2025', value: 0.21, raw: 10.5, scope: 'everything' }],
  ];
  const bad = mine(await run(env, T1));
  assert.equal(bad.outcome, 'failed');
  assert.equal(snapshot(db), held, 'no revision from page 1 landed without page 2');

  // The corrected response: all four revisions land, in one batch.
  PAGES[1][1].scope = 'context';
  const batches = countingBatches(env);
  const good = mine(await run(env, T1 + 6 * HOUR));
  assert.deepEqual([good.inserted, good.revised], [4, 4]);
  assert.deepEqual(batches, [8], 'one batch: four supersedes and four inserts');
  assert.equal(rowsOf(db).filter((r) => r.superseded_at === iso(T1 + 6 * HOUR)).length, 4);
  assert.equal(current(db).length, 4);
});

/* ------------------------------------------------------------------ */
/* 6. Restart recovery                                                 */
/* ------------------------------------------------------------------ */

test('a run interrupted mid-write leaves no partial state, and the next run completes', async () => {
  const db = fixture();
  const env = envFor(db);
  await run(env, T0);
  const held = snapshot(db);
  const T1 = T0 + 7 * DAY;
  PAGES = [[{ ...ANNUAL[0], value: 0.6, raw: 30 }, { ...ANNUAL[1], value: 0.45, raw: 22.5 }]];
  // The connection drops after the first statements of the batch have run.
  const real = env.DB;
  env.DB = {
    ...real,
    batch: (stmts: any[]) => real.batch(stmts.map((s, i) => (i === 2 ? { runSync() { throw new Error('D1_ERROR: Network connection lost.'); } } : s))),
  };
  const cut = mine(await run(env, T1));
  assert.deepEqual([cut.outcome, cut.error_class], ['failed', 'other']);
  assert.equal(snapshot(db), held, 'the statements that ran before the cut were rolled back');
  assert.equal(runsOf(db).at(-1).outcome, 'failed');

  env.DB = real;
  const next = mine(await run(env, T1 + 6 * HOUR));
  assert.deepEqual([next.outcome, next.inserted, next.revised], ['fetched', 2, 2]);
  assert.deepEqual(current(db).map((r) => r.metric_value).sort(), [0.45, 0.6]);
  assert.equal(rowsOf(db).length, 4);
});

/* ------------------------------------------------------------------ */
/* 7. No period: one row per UTC day, each geography apart             */
/* ------------------------------------------------------------------ */

test('a row with no period: one per source, sector, geo, metric and UTC day', async () => {
  const db = fixture();
  const env = envFor(db);
  const daily = (when: number, geo: string, metric_value = 0.3) =>
    reading({ when, geo, metric_value, raw_value: metric_value * 50, observed_period: null, observed_period_end: null });
  assert.equal((await persistRows(env, [daily(T0, 'DE'), daily(T0, 'FR')])).inserted, 2, 'each geography is its own observation');
  assert.deepEqual(await persistRows(env, [daily(T0 + HOUR, 'DE'), daily(T0 + HOUR, 'FR')]),
    { inserted: 0, unchanged: 2, revised: 0, stale: 0 }, 'the same day again: confirmed');
  const keys = rowsOf(db).map((r) => r.observation_key).sort();
  assert.deepEqual(keys, [`fixture_stats|${S0}|DE|capital|d:2026-11-23`, `fixture_stats|${S0}|FR|capital|d:2026-11-23`]);
  const rev = await persistRows(env, [daily(T0 + 2 * HOUR, 'DE', 0.35)]);
  assert.deepEqual([rev.inserted, rev.revised], [1, 1], 'a changed value the same day revises that day\'s row');
  assert.equal(current(db).length, 2, 'still one current row per geography for the day');
  assert.equal((await persistRows(env, [daily(T0 + DAY, 'DE', 0.35), daily(T0 + DAY, 'FR')])).inserted, 2, 'the next UTC day is a new observation');
  assert.equal(current(db).length, 4);
});

/* ------------------------------------------------------------------ */
/* 8. Cadence                                                          */
/* ------------------------------------------------------------------ */

test('cadence buckets are the UTC hour, day and ISO week', () => {
  const t = new Date('2026-11-29T02:45:30.000Z'); // a Sunday
  assert.equal(cadenceBucketStart('hourly', t).toISOString(), '2026-11-29T02:00:00.000Z');
  assert.equal(cadenceBucketStart('daily', t).toISOString(), '2026-11-29T00:00:00.000Z');
  assert.equal(cadenceBucketStart('weekly', t).toISOString(), '2026-11-23T00:00:00.000Z', 'Sunday belongs to the week begun Monday');
  assert.equal(cadenceBucketStart('weekly', new Date('2026-11-23T00:00:00.000Z')).toISOString(), '2026-11-23T00:00:00.000Z');
  assert.equal(nextCadenceBucket('hourly', t).toISOString(), '2026-11-29T03:00:00.000Z');
  assert.equal(nextCadenceBucket('daily', t).toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(nextCadenceBucket('weekly', t).toISOString(), '2026-11-30T00:00:00.000Z');
  // Due: no good run yet in the current bucket.
  assert.deepEqual(dueState('daily', '2026-11-29T00:10:00.000Z', t), { due: false, next_due_at: '2026-11-30T00:00:00.000Z' });
  assert.deepEqual(dueState('daily', '2026-11-28T23:59:00.000Z', t), { due: true, next_due_at: '2026-11-29T00:00:00.000Z' });
  assert.deepEqual(dueState('hourly', '2026-11-29T01:59:59.000Z', t), { due: true, next_due_at: '2026-11-29T02:00:00.000Z' });
  assert.deepEqual(dueState('hourly', '2026-11-29T02:00:00.000Z', t), { due: false, next_due_at: '2026-11-29T03:00:00.000Z' });
  assert.deepEqual(dueState('weekly', null, t), { due: true, next_due_at: '2026-11-23T00:00:00.000Z' }, 'never fetched: due now');
});

test('a weekly source is not fetched again inside its week; the next week\'s due run writes a second run record', async () => {
  const db = fixture();
  const env = envFor(db);
  const first = mine(await run(env, T0, runFreeConnectors));
  assert.equal(first.mode, 'live');
  assert.equal(requested.length, 1);
  assert.equal(first.next_due_at, '2026-11-30T00:00:00.000Z');

  // The six-hourly slots that week and Sunday's weekly slot: not fetched.
  for (const when of [T0 + 6 * HOUR, T0 + 12 * HOUR, T0 + 3 * DAY, Date.parse('2026-11-29T02:45:00.000Z')]) {
    const r = mine(await run(env, when, when % (6 * HOUR) === 5 * 60_000 ? runFreeConnectors : runSourcesByCadence));
    assert.deepEqual([r.mode, r.reason, r.inserted, r.next_due_at], ['skipped', 'not_due', 0, '2026-11-30T00:00:00.000Z'], iso(when));
  }
  assert.equal(requested.length, 1, 'the provider was not called inside the week');
  assert.equal(runsOf(db).length, 1, 'a run that is not due writes no run record');

  const second = mine(await run(env, Date.parse('2026-11-30T00:05:00.000Z'), runFreeConnectors));
  assert.deepEqual([second.mode, second.unchanged], ['live', 2]);
  assert.equal(requested.length, 2);
  assert.equal(runsOf(db).length, 2, 'the second due run wrote a second run record');
});

test('a run with nothing to cite is not a good run: the source stays due', async () => {
  const db = fixture();
  const env = envFor(db);
  PAGES = [[{ ...ANNUAL[0], cite: `${STUB_CITATION_PREFIX}fixture_stats` }]];
  const empty = mine(await run(env, T0));
  assert.deepEqual([empty.reason, empty.outcome], ['no_live_rows', 'nothing_to_cite']);
  PAGES = [ANNUAL];
  const next = mine(await run(env, T0 + 6 * HOUR));
  assert.deepEqual([next.mode, next.inserted], ['live', 2], 'fetched again at the next slot');
});

test('a run record that cannot be read leaves every live source due, as before D7711', async () => {
  const db = fixture();
  const env = envFor(db);
  await run(env, T0);
  db.exec('ALTER TABLE market_intel_source_runs RENAME TO market_intel_source_runs_away');
  const real = console.warn;
  const warned: string[] = [];
  console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(' ')); };
  try {
    const r = mine(await run(env, T0 + 6 * HOUR));
    assert.equal(r.mode, 'live', 'fetched: a read failure never stops a fetch');
  } finally { console.warn = real; }
  assert.ok(warned.some((l) => /could not read the run record/.test(l)), warned.join('\n'));
});

async function callHealth(env: any) {
  const app = new Hono<any>().route(healthMount.path, healthRoutes);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const token = await new SignJWT({ user_id: ADMIN }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(healthMount.path, { headers: { Authorization: `Bearer ${token}` } }, env);
  return { status: res.status, body: await res.json() as any };
}

test('health: each live source says when it is next due; a source that is off says it is not fetched', async () => {
  const db = fixture();
  const env = envFor(db);
  let h = (await callHealth(env)).body.sources.find((s: any) => s.key === 'fixture_stats');
  assert.deepEqual([h.due, h.next_due_at], [true, '2026-11-23T00:00:00.000Z'], 'never fetched: due since this week began');
  await run(env, T0);
  at(T0 + DAY);
  const { status, body } = await callHealth(env);
  assert.equal(status, 200);
  h = body.sources.find((s: any) => s.key === 'fixture_stats');
  assert.deepEqual([h.due, h.next_due_at], [false, '2026-11-30T00:00:00.000Z']);
  assert.equal(h.runs[0].rows_unchanged, 0);
  const off = body.sources.find((s: any) => s.key === 'oecd');
  assert.deepEqual([off.flag, off.due, off.next_due_at, off.next_due_reason], ['off', false, null, NOT_FETCHED_REASON]);
  at(Date.parse('2026-11-30T00:05:00.000Z'));
  h = (await callHealth(env)).body.sources.find((s: any) => s.key === 'fixture_stats');
  assert.deepEqual([h.due, h.next_due_at], [true, '2026-11-30T00:00:00.000Z']);
});

/* ------------------------------------------------------------------ */
/* 9. Scores do not move                                               */
/* ------------------------------------------------------------------ */

test('index scores, source counts and mix are equal whether rows were stored the old way or the new', async () => {
  const fetches = [T0, T0 + 7 * DAY, T0 + 14 * DAY];
  const answers: Item[][] = [ANNUAL, ANNUAL, [{ ...ANNUAL[0], value: 0.62, raw: 31 }, ANNUAL[1]]];

  // The old way: every fetch appended its rows (main before D7711).
  const oldDb = fixture();
  const ins = oldDb.prepare(
    `INSERT INTO market_intel_rows (source_key, sector, geo, metric_key, metric_value, raw_value, unit, ts, citation_url,
       observed_period, observed_period_end, retrieved_at, scope)
     VALUES ('fixture_stats', ?, 'global', 'capital', ?, ?, 'pct', ?, ?, ?, ?, ?, 'context')`,
  );
  fetches.forEach((when, i) => {
    for (const it of answers[i]) ins.run(it.sector, it.value, it.raw, iso(when), `https://stats.example.test/series/${it.sector.length}`, '2025', '2025-12-31', iso(when));
  });

  // The new way.
  const newDb = fixture();
  const env = envFor(newDb);
  for (let i = 0; i < fetches.length; i++) { PAGES = [answers[i]]; await run(env, fetches[i]); }
  assert.equal(rowsOf(oldDb).length, 6);
  assert.equal(rowsOf(newDb).length, 3, 'two observations, one revised');

  at(T0 + 15 * DAY);
  const flags = { MI_FLAG_FIXTURE_STATS: 'live' };
  await recomputeIndexes(envFor(oldDb, flags));
  await recomputeIndexes(envFor(newDb, flags));
  const read = (db: Db) => db.prepare(
    `SELECT sector, dimension, value, delta_pct, source_count, window_start, window_end, source_mix_json
       FROM market_intel_indexes ORDER BY sector, dimension`,
  ).all();
  const a = read(oldDb), b = read(newDb);
  assert.ok(a.length > 0, 'the fixture scores something');
  assert.deepEqual(b, a);
});

/* ------------------------------------------------------------------ */
/* 10. Citations                                                       */
/* ------------------------------------------------------------------ */

test('a row held unchanged for more than 30 days is still in the citations read', async () => {
  const db = fixture();
  const env = envFor(db);
  for (let w = 0; w <= 6; w++) await run(env, T0 + w * 7 * DAY);
  assert.equal(rowsOf(db).length, 2, 'held unchanged for six weeks');
  // First stored on T0: created_at as the D1 default would have written it then.
  db.prepare(`UPDATE market_intel_rows SET created_at = '2026-11-23 00:05:00'`).run();
  const now = T0 + 42 * DAY + HOUR;
  at(now);
  const app = new Hono<any>().route('/market-intel', marketIntel);
  app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, (err?.status as any) || 500));
  const token = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const get = async (path: string) => (await app.request(path, { headers: { Authorization: `Bearer ${token}` } }, env)).json() as any;
  const body = await get('/market-intel/citations');
  const cited = body.rows.filter((r: any) => r.source_key === 'fixture_stats');
  assert.deepEqual(cited.map((r: any) => r.sector).sort(), [S0, S1].sort(), JSON.stringify(body));
  for (const r of cited) {
    assert.equal(r.retrieved_at, iso(T0 + 42 * DAY), 'last confirmed six weeks on');
    assert.equal(r.ingested_at, '2026-11-23 00:05:00', 'first stored more than 30 days ago');
  }
  const since = await get(`/market-intel/citations?since=${encodeURIComponent(iso(T0 + 41 * DAY))}&sector=${encodeURIComponent(S0)}`);
  assert.deepEqual(since.rows.map((r: any) => r.sector), [S0], 'since reads the retrieval date');
});

/* ------------------------------------------------------------------ */
/* 11. Every reader                                                    */
/* ------------------------------------------------------------------ */

/** Each Worker read of market_intel_rows, and why the D7711 writer leaves it right. */
const READERS: Record<string, Array<{ marker: RegExp; why: string }>> = {
  'services/market_intel/aggregator.ts': [
    { marker: /observation_key IN/, why: 'the writer\'s own identity lookup' },
    { marker: /\$\{retrievedAtSql\(\)\} >= \?/, why: 'recomputeIndexes: the window by retrieval date, each observation once (D7708)' },
  ],
  'routes/market_intel.ts': [
    { marker: /MIN\(\$\{retrievedAtSql\(\)\}\)/, why: 'compass freshness: by retrieval date' },
    { marker: /datetime\(\$\{retrievedAtSql\(\)\}\) >= datetime\(\?\) AND sector/, why: 'citations for a sector: by retrieval date (D7711)' },
    { marker: /datetime\(\$\{retrievedAtSql\(\)\}\) >= datetime\(\?\) AND \$\{liveRowSql/, why: 'citations: by retrieval date (D7711)' },
  ],
  'routes/research_overview.ts': [
    { marker: /\$\{retrievedAtSql\(\)\} >= \?/, why: 'whether any live row was retrieved in the window' },
  ],
  'routes/research_markets.ts': [
    { marker: /distinctObservationsSql\(\)/, why: 'sources per sector: distinct observations, by retrieval date' },
  ],
  'routes/admin_market_intel_health.ts': [
    { marker: /MAX\(\$\{retrievedAtSql\(\)\}\)/, why: 'live rows and newest retrieval: by retrieval date' },
    { marker: /observed_period_end DESC/, why: 'newest period measured: unaffected, a confirmation changes no period' },
  ],
};

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (name.endsWith('.ts')) out.push(p);
  }
  return out;
}

test('every Worker read of market_intel_rows reads the retrieval date or is unaffected', () => {
  const src = resolve(here, '../src');
  const found: Record<string, string[]> = {};
  for (const file of tsFiles(src)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\.prepare\(\s*`/g)) {
      const start = m.index! + m[0].length;
      const end = text.indexOf('`', start);
      const sql = text.slice(start, end);
      if (!/\bFROM\s+market_intel_rows\b/.test(sql)) continue;
      (found[relative(src, file)] ??= []).push(sql);
    }
  }
  assert.deepEqual(Object.keys(found).sort(), Object.keys(READERS).sort(), 'a new reader must be listed here with why it is right');
  for (const [file, reads] of Object.entries(found)) {
    const expected = READERS[file];
    assert.equal(reads.length, expected.length, `${file}: ${reads.length} reads, ${expected.length} listed`);
    for (const e of expected) {
      assert.equal(reads.filter((sql) => e.marker.test(sql)).length, 1, `${file}: ${e.why}`);
    }
  }
});

/* ------------------------------------------------------------------ */
/* 12. The schema                                                      */
/* ------------------------------------------------------------------ */

const cols = (db: Db) => (db.prepare(`SELECT name, type FROM pragma_table_info('market_intel_rows') ORDER BY name`).all() as any[])
  .map((c) => `${c.name}:${c.type}`);
const indexSql = (db: Db) => (db.prepare(
  `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'uq_mi_rows_current_observation'`,
).get() as any)?.sql?.replace(/\s+/g, ' ');

test('the migration loads on a fresh schema, and schema.ts reaches the same shape', async () => {
  const fresh = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(fresh);
  for (const c of ['observation_key:TEXT', 'superseded_at:TEXT', 'supersedes_row_id:INTEGER']) {
    assert.ok(cols(fresh).includes(c), `${c} in the fresh build`);
  }
  assert.match(indexSql(fresh) ?? '', /CREATE UNIQUE INDEX uq_mi_rows_current_observation ON market_intel_rows ?\(observation_key\) WHERE observation_key IS NOT NULL AND superseded_at IS NULL/);
  const list = (fresh.prepare(`SELECT "unique", partial FROM pragma_index_list('market_intel_rows') WHERE name = 'uq_mi_rows_current_observation'`).get() as any);
  assert.deepEqual([list.unique, list.partial], [1, 1]);

  // A development database: from nothing, and from the shape before D7711.
  const migrated = fixture();
  const dev = new DatabaseSync(':memory:');
  dev.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, mi_digest_paused_until TEXT)');
  await ensureMarketIntelSchema(envFor(dev));
  const before = new DatabaseSync(':memory:');
  before.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, mi_digest_paused_until TEXT)');
  for (const f of ['030_market_intel.sql', '379_market_intel_index_basis.sql', '202611191833_7707_market_intel_row_dates_runs.sql']) {
    before.exec(readFileSync(resolve(here, '../sql/migrations', f), 'utf8'));
  }
  await ensureMarketIntelSchema(envFor(before));
  for (const db of [dev, before]) {
    assert.deepEqual(cols(db), cols(migrated));
    assert.ok(indexSql(db), 'the unique index is declared at runtime too');
    db.prepare(`INSERT INTO market_intel_rows (source_key, sector, metric_key, metric_value, ts, observation_key) VALUES ('k', 's', 'm', 1, 't', 'x')`).run();
    assert.throws(() => db.prepare(`INSERT INTO market_intel_rows (source_key, sector, metric_key, metric_value, ts, observation_key) VALUES ('k', 's', 'm', 2, 't', 'x')`).run(), /UNIQUE/);
    db.prepare(`INSERT INTO market_intel_rows (source_key, sector, metric_key, metric_value, ts, observation_key) VALUES ('k', 's', 'm', 3, 't', NULL)`).run();
    db.prepare(`INSERT INTO market_intel_rows (source_key, sector, metric_key, metric_value, ts, observation_key) VALUES ('k', 's', 'm', 3, 't', NULL)`).run();
  }
});

/* ------------------------------------------------------------------ */
/* 13. Two days: the historical count and the latest-per-sector count  */
/* ------------------------------------------------------------------ */

// Day 1: two annual figures and a rolling window. Day 2: one figure revised, one confirmed, the window rolled.
async function twoDays() {
  const db = fixture();
  const env = envFor(db);
  const D2 = T0 + DAY;
  // A rolling 30-day window, as OpenAlex, Crossref and arXiv record it (windowPeriod).
  const windowRow = (when: number, from: string, to: string) => reading({
    when, metric_key: 'capital_window', metric_value: 0.3, raw_value: 15, scope: 'sector',
    observed_period: `${from}/${to}`, observed_period_end: to, citation_url: 'https://stats.example.test/window',
  });
  at(T0);
  await persistRows(env, [
    reading({ when: T0 }), reading({ when: T0, sector: S1, metric_value: 0.4, raw_value: 20 }),
    windowRow(T0, '2026-10-24', '2026-11-23'),
  ]);
  at(D2);
  const r = await persistRows(env, [
    reading({ when: D2, metric_value: 0.55, raw_value: 27.5 }), // S0's 2025 figure, revised
    reading({ when: D2, sector: S1, metric_value: 0.4, raw_value: 20 }), // S1's, unchanged
    windowRow(D2, '2026-10-25', '2026-11-24'), // the window rolled a day
  ]);
  assert.deepEqual([r.inserted, r.unchanged, r.revised], [2, 1, 1]);
  const health = (await callHealth(env)).body.sources.find((s: any) => s.key === 'fixture_stats');
  return { db, env, D2, health };
}

test('historical count contract: live_rows and the citations read count every stored period, day and revision', async () => {
  const { env, D2, health } = await twoDays();
  assert.equal(health.live_rows, 5, 'every period, day and revision stored');

  // Citations: all five listed as before, and each says whether it is current and which window it measured.
  const app = new Hono<any>().route('/market-intel', marketIntel);
  const token = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const body = await (await app.request('/market-intel/citations', { headers: { Authorization: `Bearer ${token}` } }, env)).json() as any;
  const cited = body.rows.filter((x: any) => x.source_key === 'fixture_stats')
    .map((x: any) => [x.sector, x.metric_key, x.observed_period, x.metric_value, x.superseded_at])
    .sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  assert.deepEqual(cited, [
    [S0, 'capital', '2025', 0.5, iso(D2)],
    [S0, 'capital', '2025', 0.55, null],
    [S0, 'capital_window', '2026-10-24/2026-11-23', 0.3, null],
    [S0, 'capital_window', '2026-10-25/2026-11-24', 0.3, null],
    [S1, 'capital', '2025', 0.4, null],
  ].sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
});

test('current contract: current_rows counts each sector, geo and metric once; the scorer reads each observation once, at its newest value', async () => {
  const { db, health } = await twoDays();
  // S0 capital (revised), S1 capital, S0's capital_window: a rolled window replaces nothing but is one metric.
  assert.equal(health.current_rows, 3, 'each sector, geo and metric with a current reading, once');
  assert.ok(health.current_rows < health.live_rows, 'the two contracts differ once a value is revised or a window rolls');

  // The scorer reads S0's capital once, at its revised value; both windows were retrieved in the score window.
  const flags = { MI_FLAG_FIXTURE_STATS: 'live' };
  await recomputeIndexes(envFor(db, flags));
  const mix = JSON.parse((db.prepare(`SELECT source_mix_json FROM market_intel_indexes WHERE sector = ? AND dimension = 'capital'`).get(S0) as any).source_mix_json);
  assert.equal(mix.entries.find((e: any) => e.source_key === 'fixture_stats').observations, 3, 'the 2025 figure once, and each day\'s window');
});
