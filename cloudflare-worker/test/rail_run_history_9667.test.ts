/**
 * D9667 (#9667): a member's recent Eadwyn runs on one rail page. The real migrated schema on `node:sqlite`; every
 * row is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/rail_run_history_9667.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { RAIL_RUNS_DEFAULT, RAIL_RUNS_MAX, RUN_PROPOSALS_MAX, recentRailRuns } from '../src/services/railRunHistory.ts';
import { encodeCursor, encodeQueryCursor } from '../src/util/keyset.ts';

test.after(() => removeMigratedDatabases());

const ANA = 1, BEN = 2;
const PAGE = 'Founder · Build', OTHER = 'Founder · Raise';
const AT = '2026-12-01 10:00:00';

function world() {
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys = OFF');
  const env: any = { DB: d1Over(db) };
  const run = (o: Record<string, unknown> = {}) => Number(db.prepare(
    `INSERT INTO ai_usage_logs (user_id, task, model, rail_page, rail_option, record_ref, refusal, cached, guard_for, agent_id, created_at)
     VALUES (?, ?, 'made-up-model', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...[o.user ?? ANA, o.task ?? 'draft', o.page === undefined ? PAGE : o.page, o.option ?? null, o.record ?? null, o.refusal ?? null,
    o.cached ?? 0, o.guard_for ?? null, o.agent ?? null, o.at ?? AT] as any[]).lastInsertRowid);
  let n = 0;
  const propose = (usage: number, o: Record<string, unknown> = {}) => {
    const uid = `prop-${n += 1}`;
    db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, usage_log_id, status)
      VALUES (?, ?, ?, 'draft:build/plan', 'draft', '{"text":"SECRET BODY"}', ?, ?)`).run(...[uid, o.user ?? ANA, o.page ?? PAGE, usage, o.status ?? 'proposed'] as any[]);
    return uid;
  };
  const read = async (user: number, q: Record<string, unknown> = {}) => {
    const r = await recentRailRuns(env, user, { page: PAGE, ...q } as any);
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  return { db, env, run, propose, read };
}

test('a member reads their own runs only, whatever else the request names', async () => {
  const w = world();
  const mine = w.run(), theirs = w.run({ user: BEN });
  w.propose(mine);
  const stray = w.propose(mine, { user: BEN }); // another member's proposal naming this member's run
  const hers = w.propose(theirs, { user: BEN });
  for (const extra of [{}, { userId: BEN, user_id: BEN, company_id: 1, user: BEN }]) {
    const r = await w.read(ANA, extra);
    assert.deepEqual(r.runs.map((x) => x.id), [mine]);
    assert.deepEqual([r.runs[0].proposals.map((p) => p.uid), r.runs[0].proposals_total], [['prop-1'], 1]);
    assert.doesNotMatch(JSON.stringify(r), new RegExp(`${stray}|${hers}`));
  }
  assert.deepEqual((await w.read(BEN)).runs.map((x) => x.id), [theirs]);
  for (const bad of [0, -1, 1.5, NaN, undefined]) await assert.rejects(recentRailRuns(w.env, bad as any, { page: PAGE }), TypeError);
});

test('a page lists its own runs, each with every proposal it left, and a missing or invalid page is refused', async () => {
  const w = world();
  const here = w.run();
  w.run({ page: OTHER }); w.run({ page: null });
  const elsewhere = w.propose(here, { page: OTHER }), beside = w.propose(here);
  const r = await w.read(ANA, { page: ` ${PAGE} ` });
  assert.deepEqual([r.page, r.runs.map((x) => x.id), r.runs[0].proposals.map((p) => p.uid), r.runs[0].proposals_total], [PAGE, [here], [beside, elsewhere], 2],
    'a proposal recorded under another page name still belongs to its run');
  for (const page of [undefined, null, '', '   ', 7, 'a\nb', '<b>', 'x'.repeat(161)]) {
    const no: any = await recentRailRuns(w.env, ANA, { page });
    assert.deepEqual([no.ok, no.status, no.code], [false, 400, 'invalid_page'], JSON.stringify(page));
  }
});

test('newest first; runs of the same second are ordered by id, and paging lists each run once', async () => {
  const w = world();
  // Written out of order, with ties, so the time leads and the id only breaks a tie.
  const ids = ['10:00:01', '10:00:03', '10:00:02', '10:00:02', '10:00:02', '10:00:00', '10:00:03'].map((t) => ({ id: w.run({ at: `2026-12-01 ${t}` }), t }));
  const want = [...ids].sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : b.id - a.id)).map((x) => x.id);
  for (const limit of [1, 2, 3, 7, 50]) {
    const got: number[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const r: any = await w.read(ANA, { cursor, limit });
      assert.ok(r.runs.length <= limit);
      got.push(...r.runs.map((x: any) => x.id)); cursor = r.next_cursor; pages += 1;
    } while (cursor && pages < 20);
    assert.deepEqual(got, want, `limit ${limit}`);
    assert.equal(pages, Math.ceil(want.length / limit), 'a full last page offers no empty one after it');
  }
  // A run that arrives between two pages moves nothing.
  const first = await w.read(ANA, { limit: 3 });
  w.run({ at: '2026-12-01 10:00:09' });
  assert.deepEqual((await w.read(ANA, { limit: 50, cursor: first.next_cursor })).runs.map((x) => x.id), want.slice(3));
});

test('a cursor that is malformed, or was issued to another member or page, is refused', async () => {
  const w = world();
  for (let i = 0; i < 3; i += 1) { w.run(); w.run({ user: BEN }); w.run({ page: OTHER }); }
  const { next_cursor } = await w.read(ANA, { limit: 1 });
  const ask = async (user: number, page: string, cursor: unknown) => { const r: any = await recentRailRuns(w.env, user, { page, cursor } as any); return [r.ok, r.status, r.code]; };
  assert.deepEqual(await ask(BEN, PAGE, next_cursor), [false, 400, 'cursor_query_changed']);
  assert.deepEqual(await ask(ANA, OTHER, next_cursor), [false, 400, 'cursor_query_changed']);
  for (const bad of ['not a cursor!', 'abc', 7, encodeCursor(['x', 1])]) assert.deepEqual(await ask(ANA, PAGE, bad), [false, 400, 'cursor_malformed'], String(bad));
  // Well formed for this very query, with keys no row could have.
  const query = { terms: null, filters: { page: PAGE }, sort: 'created_at,id desc', scope: { userId: ANA } };
  for (const keys of [['yesterday', 1], [AT, 0], [AT, 1.5], [AT, '1'], [null, 1], [1, 1]]) {
    assert.deepEqual(await ask(ANA, PAGE, await encodeQueryCursor(query, keys as any)), [false, 400, 'cursor_malformed'], JSON.stringify(keys));
  }
});

test('the bound: 10 by default, 50 at most, and a run lists 10 proposals with the count of all', async () => {
  const w = world();
  for (let i = 0; i < 60; i += 1) w.run();
  const last = w.run();
  const made = Array.from({ length: 13 }, () => w.propose(last));
  assert.equal((await w.read(ANA)).runs.length, RAIL_RUNS_DEFAULT);
  const most = await w.read(ANA, { limit: RAIL_RUNS_MAX });
  assert.deepEqual([most.runs.length, !!most.next_cursor], [50, true]);
  assert.equal(most.runs[0].proposals_total, 13);
  assert.deepEqual(most.runs[0].proposals.map((p) => p.uid), made.reverse().slice(0, RUN_PROPOSALS_MAX), 'the newest are kept');
  for (const limit of [0, -1, 51, 2.5, NaN, '10']) {
    const no: any = await recentRailRuns(w.env, ANA, { page: PAGE, limit: limit as any });
    assert.deepEqual([no.ok, no.status, no.code], [false, 400, 'invalid_limit'], String(limit));
  }
});

test('the guard is not a second run, even when the run it checked was never written', async () => {
  const w = world();
  const run = w.run();
  w.run({ task: 'safety', guard_for: run }); w.run({ task: 'safety', guard_for: run });
  w.run({ task: 'safety' }); // its run's row failed to write, so it names none
  w.run({ task: 'classify', guard_for: run });
  assert.deepEqual((await w.read(ANA)).runs.map((x) => x.id), [run]);
});

test('what was recorded is said, and what was not is null: nothing is made up', async () => {
  const w = world();
  const bare = w.run();
  const refused = w.run({ refusal: 'budget_user_month', option: 'draft:build/plan', record: 'project:7', cached: 1, agent: 50 });
  w.propose(refused, { status: 'discarded' });
  const [a, b] = (await w.read(ANA)).runs;
  assert.deepEqual(a, { id: refused, created_at: AT, task: 'draft', model: 'made-up-model', rail_option: 'draft:build/plan', record_ref: 'project:7',
    refusal: 'budget_user_month', cached: true, by_agent: true, proposals: [{ uid: 'prop-1', kind: 'draft', status: 'discarded' }], proposals_total: 1 });
  assert.deepEqual(b, { id: bare, created_at: AT, task: 'draft', model: 'made-up-model', rail_option: null, record_ref: null,
    refusal: null, cached: false, by_agent: false, proposals: [], proposals_total: 0 });
  assert.deepEqual((await w.read(BEN)), { ok: true, page: PAGE, runs: [], next_cursor: null }, 'no run is an empty list');
});

test('a failed read of either table is runs_unreadable, never an empty history', async () => {
  const saved = console.warn; const said: unknown[] = []; console.warn = (...a: unknown[]) => { said.push(a); };
  try {
    for (const table of ['ai_usage_logs', 'ai_rail_proposals']) {
      const w = world();
      w.run();
      w.db.exec(`ALTER TABLE ${table} RENAME TO gone`);
      const r = await recentRailRuns(w.env, ANA, { page: PAGE });
      assert.deepEqual(r, { ok: false, status: 503, code: 'runs_unreadable', message: 'The recent runs could not be read. Try again.', restart: false }, table);
    }
  } finally { console.warn = saved; }
  assert.deepEqual(said, [['[rail] recent_runs_unreadable'], ['[rail] recent_runs_unreadable']], 'a code, never the error');
});

test('it only reads: two SELECTs, no body, no model, no write, and the page index does the ordering', async () => {
  const w = world();
  for (let i = 0; i < 5; i += 1) w.propose(w.run());
  const sql: string[] = [];
  // Nothing but the database is given: a model, a queue or a key-value read would throw.
  const env: any = new Proxy({}, { get: (_t, k) => {
    if (k === 'DB') return { prepare: (s: string) => { sql.push(s); return w.env.DB.prepare(s); } };
    throw new Error(`reached for ${String(k)}`);
  } });
  const state = () => JSON.stringify(['ai_usage_logs', 'ai_rail_proposals', 'ai_budget_reservations'].map((t) => w.db.prepare(`SELECT * FROM ${t}`).all()));
  const before = state();
  const r = await recentRailRuns(env, ANA, { page: PAGE, limit: 2 });
  assert.ok(r.ok);
  assert.equal(state(), before);
  assert.equal(sql.length, 2);
  for (const s of sql) { assert.match(s, /^\s*SELECT\b/); assert.doesNotMatch(s, /payload|SELECT \*/i); }
  assert.doesNotMatch(JSON.stringify(r), /SECRET BODY/);
  const plan = (w.db.prepare(`EXPLAIN QUERY PLAN ${sql[0]}`).all(ANA, PAGE, AT, 9, 3) as any[]).map((p) => p.detail).join('; ');
  assert.match(plan, /idx_ai_usage_user_page_created/);
  assert.doesNotMatch(plan, /TEMP B-TREE/, 'a page never reads and sorts the whole history');
});
