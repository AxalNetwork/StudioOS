/**
 * #10456 (D10456) — the company detail uses the corrected mark the list uses.
 *
 * WHAT IS PINNED
 *   Three ties on one effective date, each read through `GET /api/positions`
 *   (the list) and `GET /api/positions/:uid` (the detail):
 *     · a correction recorded later (`created_at`) for the same date;
 *     · two rows with identical `created_at`, where the higher id wins;
 *     · a firm-level row and a fund-level row, where the firm-level row wins
 *       for the firm scope even though the fund row was recorded later.
 *   The list and the detail report the same value, date and basis; the detail
 *   flags that row `in_use: true`, names it in `rollup.mark_uid`, and lists it
 *   first in its history. On main the detail took `ORDER BY as_of_date DESC`
 *   and its first row, so a same-day correction could show the superseded one.
 *
 * Synthetic data only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/portfolio_detail_corrected_mark_10456.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import positions from '../src/routes/positions.ts';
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
    INSERT INTO projects (id, uid, name, founder_id) VALUES
      (1, 'pa', 'Venture Correction', 10), (2, 'pb', 'Venture SameInstant', 20), (3, 'pc', 'Venture FirmAndFund', 30);
    INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount, ownership_pct, position_date, created_by) VALUES
      ('posa', NULL, 1, 'Seed', 1000, 5, '2026-01-10', ${ADMIN}),
      ('posb', NULL, 2, 'Seed', 1000, 5, '2026-01-10', ${ADMIN}),
      ('posc', 3, 3, 'Seed', 1000, 5, '2026-01-10', ${ADMIN});
    -- A: the correction is recorded later and has the higher id; an older date sits below both.
    INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv, basis, created_at) VALUES
      ('a-old',  NULL, 1, '2026-03-31', 700,  'gp_estimate', '2026-04-02T00:00:00Z'),
      ('a-was',  NULL, 1, '2026-06-30', 900,  'gp_estimate', '2026-07-01T00:00:00Z'),
      ('a-corr', NULL, 1, '2026-06-30', 950,  'round_price', '2026-07-05T00:00:00Z');
    -- B: the same instant; the higher id answers.
    INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv, basis, created_at) VALUES
      ('b-first',  NULL, 2, '2026-06-30', 1200, 'gp_estimate', '2026-07-01T00:00:00Z'),
      ('b-second', NULL, 2, '2026-06-30', 1250, 'secondary',   '2026-07-01T00:00:00Z');
    -- C: firm-level first, a fund's own row later on the same date; the firm scope keeps the firm row.
    INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv, basis, created_at) VALUES
      ('c-firm', NULL, 3, '2026-06-30', 1500, 'round_price', '2026-07-01T00:00:00Z'),
      ('c-fund', 3,    3, '2026-06-30', 1600, 'gp_estimate', '2026-07-09T00:00:00Z');
  `);
  return db;
}

const CASES = [
  { name: 'a later correction for the same date', uid: 'pa', pid: 1, inUse: 'a-corr', fmv: 950, basis: 'round_price' },
  { name: 'identical created_at, the higher id', uid: 'pb', pid: 2, inUse: 'b-second', fmv: 1250, basis: 'secondary' },
  { name: 'a firm-level row against a later fund row', uid: 'pc', pid: 3, inUse: 'c-firm', fmv: 1500, basis: 'round_price' },
];

for (const k of CASES) {
  test(`#10456 list and detail agree — ${k.name}`, async () => {
    const db = fixture();
    const list = await get(db, '/positions');
    assert.equal(list.status, 200);
    const row = list.body.items.find((i: any) => i.project_id === k.pid);
    assert.deepEqual([row.fmv, row.mark_as_of, row.mark_basis], [k.fmv, '2026-06-30', k.basis], 'the list');

    const detail = await get(db, `/positions/${k.uid}`);
    assert.equal(detail.status, 200);
    const r = detail.body.rollup;
    assert.deepEqual([r.fmv, r.latest_mark_as_of, r.latest_mark_basis], [row.fmv, row.mark_as_of, row.mark_basis], 'the detail matches the list');
    assert.equal(r.mark_uid, k.inUse);
    assert.equal(r.mark_unavailable_reason, null);
    const inUse = detail.body.marks.filter((m: any) => m.in_use);
    assert.deepEqual(inUse.map((m: any) => m.uid), [k.inUse], 'exactly one history row is in use');
    assert.equal(detail.body.marks[0].uid, k.inUse, 'the row in use is first in the history');
  });
}

test('#10456 the history is in the selector order, newest date first', async () => {
  const detail = await get(fixture(), '/positions/pa');
  assert.deepEqual(detail.body.marks.map((m: any) => [m.uid, m.in_use]), [['a-corr', true], ['a-was', false], ['a-old', false]]);
});

test('#10456 no mark: nothing is in use, and the rollup carries cost as no_mark', async () => {
  const db = fixture();
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (4, 'pd', 'Venture Unmarked', 40);
    INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount, ownership_pct, position_date, created_by)
      VALUES ('posd', NULL, 4, 'Seed', 400, 5, '2026-01-10', ${ADMIN});`);
  const detail = await get(db, '/positions/pd');
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.marks, []);
  assert.deepEqual([detail.body.rollup.fmv, detail.body.rollup.unmarked, detail.body.rollup.mark_uid, detail.body.rollup.mark_unavailable_reason],
    [400, true, null, 'no_mark']);
});

test('#10456 two funds on one date: the detail carries the list\'s conflict, and no row is in use', async () => {
  const db = fixture();
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (5, 'pe', 'Venture Disputed', 50);
    INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount, ownership_pct, position_date, created_by)
      VALUES ('pose', 3, 5, 'Seed', 1000, 5, '2026-01-10', ${ADMIN});
    INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv, basis, created_at) VALUES
      ('e-three', 3, 5, '2026-06-30', 1800, 'gp_estimate', '2026-07-01T00:00:00Z'),
      ('e-four',  4, 5, '2026-06-30', 2400, 'gp_estimate', '2026-07-02T00:00:00Z');`);
  const list = await get(db, '/positions');
  const row = list.body.items.find((i: any) => i.project_id === 5);
  assert.deepEqual([row.fmv, row.mark_unavailable_reason, row.mark_as_of], [1000, 'fund_marks_conflict', null]);
  const detail = await get(db, '/positions/pe');
  const r = detail.body.rollup;
  assert.deepEqual([r.fmv, r.mark_unavailable_reason, r.latest_mark_as_of, r.mark_uid], [row.fmv, row.mark_unavailable_reason, null, null]);
  assert.equal(r.mark_unavailable, list.body.items.find((i: any) => i.project_id === 5).mark_unavailable);
  assert.deepEqual(detail.body.marks.filter((m: any) => m.in_use), []);
});
