/**
 * #10456 (D10456) — a failed marks read is never a cost carrying value.
 *
 * WHAT IS PINNED
 *   With the marks SELECTION (`latestProjectMarks`) made to throw:
 *     · `GET /api/positions`: no position's `fmv` equals its cost; each is null
 *       with `mark_unavailable_reason: 'marks_unreadable'`, and the list says
 *       `marks.available: false` and `incomplete: true`.
 *     · `GET /api/positions/analytics`: NAV, total value, RVPI, TVPI, MOIC and
 *       IRR are null with reason `marks_unreadable`; paid-in, distributed and
 *       DPI still stand; coverage counts are null; `incomplete: true`.
 *     · `GET /api/positions/:uid`: 503 Unreadable, as a failed history is (#5847).
 *   And `latestProjectMarks` itself throws `MarksUnreadableError` for a thrown
 *   or unsuccessful read, where main answered an empty map.
 *   With a SUCCESSFUL read that finds no mark, an unmarked position still
 *   carries at cost with `no_mark` (migration 168, `rollUpPosition`).
 *
 * Synthetic data only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/portfolio_valuation_read_failure_10456.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import positions from '../src/routes/positions.ts';
import { latestProjectMarks, MarksUnreadableError, MARK_UNAVAILABLE_REASONS } from '../src/services/portfolioValuation.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-10456-0123456789-abcdef';
const ADMIN = 1;

/** The D1 stand-in, with every statement whose SQL matches `fail` rejecting when read. */
function failingD1(db: DatabaseSync, fail: RegExp | null) {
  const real = d1Over(db) as any;
  if (!fail) return real;
  const refuse = () => Promise.reject(new Error('synthetic read failure'));
  return {
    ...real,
    prepare(sql: string) {
      if (!fail.test(sql)) return real.prepare(sql);
      const stmt: any = { bind: () => stmt, all: refuse, first: refuse, run: refuse, raw: refuse };
      return stmt;
    },
  };
}

function base() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare(`INSERT INTO users (id, role, founder_id, name, email, is_active) VALUES (?, 'admin', NULL, 'Ada', 'ada@axal.example', 1)`).run(ADMIN);
  return db;
}

const app = new Hono<any>();
app.route('/api/positions', positions);
const ctx = { waitUntil() {}, passThroughOnException() {} };

async function get(db: DatabaseSync, path: string, fail: RegExp | null = null) {
  const token = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  let res: Response;
  try {
    res = await app.fetch(new Request(`http://t/api${path}`, { headers: { Authorization: `Bearer ${token}` } }),
      { JWT_SECRET, ENVIRONMENT: 'development', DB: failingD1(db, fail) } as any, ctx as any);
  } catch (e) {
    if (e instanceof Response) res = e; else throw e;
  }
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

function fixture() {
  const db = base();
  db.exec(`
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p7', 'Venture Seven', 70), (8, 'p8', 'Venture Eight', 80);
    INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount, ownership_pct, position_date, created_by) VALUES
      ('pos7', NULL, 7, 'Seed', 500, 5, '2026-01-10', ${ADMIN}),
      ('pos8', NULL, 8, 'Seed', 800, 8, '2026-02-10', ${ADMIN});
    INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv, basis, created_at)
      VALUES ('m7', NULL, 7, '2026-06-30', 900, 'round_price', '2026-07-01T00:00:00Z');
    INSERT INTO portfolio_distributions (uid, fund_id, project_id, distribution_date, amount, kind) VALUES ('d7', NULL, 7, '2026-07-01', 100, 'secondary');
  `);
  return db;
}

/** The selection's statement (aliased `m`), not the detail's history read. */
const SELECTION = /FROM portfolio_marks m\b/;

test('#10456 list: a failed marks read gives no cost carrying value, and says so', async () => {
  const res = await get(fixture(), '/positions', SELECTION);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.marks, { available: false, reason: MARK_UNAVAILABLE_REASONS.marks_unreadable });
  assert.equal(res.body.incomplete, true);
  assert.equal(res.body.items.length, 2);
  for (const i of res.body.items) {
    assert.notEqual(i.fmv, i.total_invested, `project ${i.project_id}: cost is not its value`);
    assert.deepEqual([i.fmv, i.multiple, i.unmarked, i.mark_unavailable_reason, i.mark_as_of],
      [null, null, null, 'marks_unreadable', null], `project ${i.project_id}`);
    assert.equal(i.mark_unavailable, MARK_UNAVAILABLE_REASONS.marks_unreadable);
  }
});

test('#10456 analytics: NAV and every multiple that needs it are null; DPI still stands', async () => {
  const res = await get(fixture(), '/positions/analytics', SELECTION);
  assert.equal(res.status, 200);
  const a = res.body;
  assert.equal(a.incomplete, true);
  assert.equal(a.marks.available, false);
  assert.deepEqual([a.nav, a.total_value, a.rvpi, a.tvpi, a.moic, a.irr], [null, null, null, null, null, null]);
  for (const k of ['rvpi', 'tvpi', 'moic', 'irr']) assert.deepEqual(a.returns[k], { value: null, state: 'unavailable', reason: 'marks_unreadable' }, k);
  assert.deepEqual([a.paid_in, a.distributed, a.dpi], [1300, 100, 0.0769]);
  assert.deepEqual([a.unmarked_position_count, a.unusable_mark_count, a.mark_coverage], [null, null, null]);
});

test('#10456 detail: a failed selection is Unreadable (503), never a cost rollup', async () => {
  const res = await get(fixture(), '/positions/p7', SELECTION);
  assert.equal(res.status, 503);
  assert.equal(res.body.available, false);
  assert.equal(res.body.source, 'marks');
});

test('#10456 a successful read with no mark still carries at cost as no_mark', async () => {
  const list = await get(fixture(), '/positions');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.marks, { available: true });
  assert.equal(list.body.incomplete, false);
  const eight = list.body.items.find((i: any) => i.project_id === 8);
  assert.deepEqual([eight.fmv, eight.unmarked, eight.mark_unavailable_reason], [800, true, 'no_mark']);
  const seven = list.body.items.find((i: any) => i.project_id === 7);
  assert.deepEqual([seven.fmv, seven.unmarked, seven.mark_unavailable_reason], [900, false, null]);
  const a = await get(fixture(), '/positions/analytics');
  assert.deepEqual([a.body.nav, a.body.incomplete, a.body.unmarked_position_count, a.body.mark_coverage], [1700, false, 1, 0.5]);
});

test('#10456 latestProjectMarks throws MarksUnreadableError for a thrown or unsuccessful read; an empty read is an empty map', async () => {
  const thrown = { DB: { prepare: () => ({ bind: () => ({ all: () => Promise.reject(new Error('synthetic')) }) }) } } as any;
  await assert.rejects(latestProjectMarks(thrown, { projectIds: [1], asOf: null, scope: { kind: 'firm' } }), MarksUnreadableError);
  const unsuccessful = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ success: false, results: [] }) }) }) } } as any;
  await assert.rejects(latestProjectMarks(unsuccessful, { projectIds: [1], asOf: null, scope: { kind: 'firm' } }), MarksUnreadableError);
  const malformed = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ success: true }) }) }) } } as any;
  await assert.rejects(latestProjectMarks(malformed, { projectIds: [1], asOf: null, scope: { kind: 'firm' } }), MarksUnreadableError);
  const empty = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ success: true, results: [] }) }) }) } } as any;
  assert.equal((await latestProjectMarks(empty, { projectIds: [1], asOf: null, scope: { kind: 'firm' } })).size, 0);
});
