/**
 * #10454 (D10454) — an LP's distributions total, DPI and TVPI come from every
 * paid row, not from the 200-row history window.
 *
 * WHAT IS PINNED, for `GET /api/funds/lp-portal` (the LP's own read) and
 * `GET /api/funds/:id/lp-report/:lpId` (the GP's LP detail):
 *   - 199, 200 and 201 distribution rows, within one holding and spread across
 *     two funds, each case with two pending rows that never count (D8534):
 *     the exact paid total, DPI and TVPI; the history capped at 200 rows; and
 *     `distributions_truncated` true only at 201;
 *   - the history read made to fail, and the aggregate made to fail: totals,
 *     DPI and TVPI null and `distributions_recorded: false`, never $0 or 0.000x.
 * At 201 rows the oldest paid row is outside the window, so a total summed from
 * the window again is short by that row and fails here.
 *
 * Expected figures are worked out from the seed's own arithmetic below, not
 * read from the route. Synthetic data only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/lp_distribution_totals_beyond_200_10454.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import funds from '../src/routes/funds.ts';
import { makeD1 } from './_d1_sqlite.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_312 = readFileSync(resolve(HERE, '../sql/migrations/312_fund_call_ledger.sql'), 'utf8');
const JWT_SECRET = 'unit-test-jwt-secret-10454-0123456789-abcdef';

const GP_ID = 40;
const LP_A = 10;
const LP_B = 20;
const ROLE = new Map([[GP_ID, 'investor'], [LP_A, 'investor'], [LP_B, 'investor']]);

const SCHEMA = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY, email TEXT, name TEXT, role TEXT, is_active INTEGER DEFAULT 1,
  investor_tier TEXT, investor_subscription_status TEXT, kyc_status TEXT, last_active TEXT);
CREATE TABLE vc_funds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, vintage_year INTEGER,
  total_commitment REAL NOT NULL DEFAULT 0, deployed_capital REAL NOT NULL DEFAULT 0,
  lp_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'fundraising',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  lpa_doc_id INTEGER, fund_size_cents INTEGER NOT NULL DEFAULT 0, carried_interest REAL NOT NULL DEFAULT 0.20,
  management_fee REAL NOT NULL DEFAULT 0.02, slug TEXT, gp_user_id INTEGER, gp_name TEXT, gp_title TEXT,
  gp_email TEXT, gp_entity TEXT, fund_admin TEXT, auditor TEXT, legal_counsel TEXT, custodian TEXT,
  valuation_policy TEXT, company_id INTEGER);
CREATE TABLE limited_partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, fund_id INTEGER NOT NULL,
  commitment_amount REAL NOT NULL DEFAULT 0, invested_amount REAL NOT NULL DEFAULT 0,
  returns REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'committed',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  lpa_signed INTEGER NOT NULL DEFAULT 0, lpa_signed_at TEXT, commitment_date TEXT,
  distribution_history TEXT, name TEXT, email TEXT);
CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE capital_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  limited_partner_id INTEGER, lp_investor_id INTEGER, project_id INTEGER,
  amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  due_date TEXT, paid_date TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE fund_distributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, fund_id INTEGER NOT NULL, lp_id INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL, distribution_type TEXT NOT NULL DEFAULT 'cash', source_liquidity_event_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', notes TEXT, distributed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE fund_report_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT, fund_id INTEGER, period TEXT, period_start TEXT, period_end TEXT,
  issued_at TEXT, status TEXT, notes TEXT);
${MIGRATION_312}
`;

const INVESTED = 1000; // dollars paid in on each LP row
const PENDING_CENTS = 9_999;

/**
 * `rows` distribution rows for LP A: the two newest are pending, the rest paid
 * at 1,000 + i cents (i = 0 for the oldest). `split` puts every second paid row
 * on LP A's Fund II row instead of Fund I. Returns the expected paid cents per
 * LP row, worked out from the same series.
 */
function seed(rows: number, split: boolean) {
  const paid = rows - 2;
  const lines: string[] = [];
  const expected = new Map<number, number>([[100, 0], [101, 0]]);
  for (let i = 0; i < rows; i++) {
    const pending = i >= paid;
    const lp = split && !pending && i % 2 === 1 ? 101 : 100;
    const fund = lp === 101 ? 2 : 1;
    const cents = pending ? PENDING_CENTS : 1000 + i;
    if (!pending) expected.set(lp, expected.get(lp)! + cents);
    // Older rows have earlier created_at, so the history (newest first) drops i = 0 first.
    const at = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
    lines.push(`(${fund}, ${lp}, ${cents}, '${pending ? 'pending' : 'paid'}', '${at}')`);
  }
  const sql = `
INSERT INTO users (id, email, name, role, investor_tier) VALUES
  (${GP_ID}, 'gp@fund.example', 'Grace GP', 'investor', 'institutional'),
  (${LP_A}, 'a@lp.example', 'LP A', 'investor', NULL),
  (${LP_B}, 'b@lp.example', 'LP B', 'investor', NULL);
INSERT INTO vc_funds (id, name, gp_user_id) VALUES (1, 'Invented Fund I', ${GP_ID}), (2, 'Invented Fund II', ${GP_ID});
INSERT INTO limited_partners (id, fund_id, user_id, name, email, commitment_amount, invested_amount) VALUES
  (100, 1, ${LP_A}, 'LP A', 'a@lp.example', 2000, ${INVESTED}),
  (101, 2, ${LP_A}, 'LP A', 'a@lp.example', 2000, ${INVESTED}),
  (200, 1, ${LP_B}, 'LP B', 'b@lp.example', 2000, ${INVESTED});
INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, status, created_at) VALUES ${lines.join(',\n  ')};
-- Another LP's paid row on the same fund never reaches LP A's totals.
INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, status, created_at) VALUES (1, 200, 777777, 'paid', '2030-01-01 00:00:00');
`;
  return { sql, expected };
}

/** The D1 stand-in, with statements whose SQL matches `fail` rejecting when read. */
function makeEnv(sql: string, fail: RegExp | null = null, mode: 'reject' | 'unsuccessful' = 'reject'): any {
  const { DB } = makeD1(SCHEMA, sql);
  if (!fail) return { JWT_SECRET, ENVIRONMENT: 'development', DB };
  // 'unsuccessful' is D1 answering without throwing: `success: false` and no rows (D6201).
  const refuse = mode === 'reject'
    ? () => Promise.reject(new Error('synthetic read failure'))
    : () => Promise.resolve({ success: false, results: [] });
  const wrapped = {
    ...DB,
    batch: DB.batch?.bind(DB),
    prepare(text: string) {
      if (!fail.test(text)) return DB.prepare(text);
      const stmt: any = { bind: () => stmt, all: refuse, first: refuse, run: refuse, raw: refuse };
      return stmt;
    },
  };
  return { JWT_SECRET, ENVIRONMENT: 'development', DB: wrapped };
}

async function token(userId: number): Promise<string> {
  return new SignJWT({ user_id: userId, role: ROLE.get(userId) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

async function call(env: any, userId: number, path: string) {
  const res: Response = await funds.request(path, {
    headers: { Authorization: `Bearer ${await token(userId)}` },
  }, env).catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

/** The figures the reads must show for `cents` paid on an LP row with INVESTED paid in. */
const figures = (cents: number) => ({
  distributions_dollars: cents / 100,
  tvpi: Number(((INVESTED + cents / 100) / INVESTED).toFixed(3)),
  dpi: Number(((cents / 100) / INVESTED).toFixed(3)),
});
const pick = (p: any) => ({ distributions_dollars: p.distributions_dollars, tvpi: p.tvpi, dpi: p.dpi });

for (const split of [false, true]) {
  for (const rows of [199, 200, 201]) {
    const label = `${rows} rows${split ? ' across two funds' : ' in one holding'}`;

    test(`#10454 LP portal — ${label}: exact totals from every paid row, history capped at 200`, async () => {
      const { sql, expected } = seed(rows, split);
      const r = await call(makeEnv(sql), LP_A, '/lp-portal');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.distributions_recorded, true);
      assert.equal(r.body.distributions.length, Math.min(rows, 200));
      assert.equal(r.body.distributions_truncated, rows > 200);
      const perf = new Map(r.body.performance.map((p: any) => [p.lp_id, p]));
      assert.deepEqual(pick(perf.get(100)), figures(expected.get(100)!), 'Fund I row');
      assert.deepEqual(pick(perf.get(101)), figures(expected.get(101)!), 'Fund II row');
    });

    test(`#10454 GP LP detail — ${label}: exact totals for each LP row`, async () => {
      const { sql, expected } = seed(rows, split);
      const env = makeEnv(sql);
      for (const [fund, lp] of [[1, 100], [2, 101]]) {
        const r = await call(env, GP_ID, `/${fund}/lp-report/${lp}`);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.distributions_recorded, true);
        const own = r.body.distributions.length;
        assert.ok(own <= 200);
        assert.equal(r.body.distributions_truncated, own === 200 && (split ? false : rows > 200));
        assert.deepEqual(pick(r.body.performance[0]), figures(expected.get(lp)!), `LP row ${lp}`);
      }
    });
  }
}

test('#10454 the portal and the GP detail agree on the same LP row', async () => {
  const { sql } = seed(201, false);
  const env = makeEnv(sql);
  const portal = await call(env, LP_A, '/lp-portal');
  const detail = await call(env, GP_ID, '/1/lp-report/100');
  assert.deepEqual(pick(detail.body.performance[0]), pick(portal.body.performance.find((p: any) => p.lp_id === 100)));
});

const HISTORY = /ORDER BY d\.created_at DESC LIMIT \?/;
const AGGREGATE = /SUM\((d\.)?amount_cents\)/;

for (const [name, fail] of [['the history read', HISTORY], ['the aggregate', AGGREGATE]] as const) {
  test(`#10454 ${name} fails: totals are null and distributions_recorded is false, never $0`, async () => {
    const { sql } = seed(201, false);
    const env = makeEnv(sql, fail);
    const portal = await call(env, LP_A, '/lp-portal');
    assert.equal(portal.status, 200);
    assert.equal(portal.body.distributions_recorded, false);
    assert.deepEqual(portal.body.distributions, []);
    for (const p of portal.body.performance) assert.deepEqual(pick(p), { distributions_dollars: null, tvpi: null, dpi: null });
    const detail = await call(env, GP_ID, '/1/lp-report/100');
    assert.equal(detail.status, 200);
    assert.equal(detail.body.distributions_recorded, false);
    assert.deepEqual(pick(detail.body.performance[0]), { distributions_dollars: null, tvpi: null, dpi: null });
  });
}

test('#10454 an aggregate that answers unsuccessful is not recorded either, never an empty map', async () => {
  const { sql } = seed(201, false);
  const env = makeEnv(sql, AGGREGATE, 'unsuccessful');
  const portal = await call(env, LP_A, '/lp-portal');
  assert.equal(portal.body.distributions_recorded, false);
  for (const p of portal.body.performance) assert.deepEqual(pick(p), { distributions_dollars: null, tvpi: null, dpi: null });
  const detail = await call(env, GP_ID, '/1/lp-report/100');
  assert.equal(detail.body.distributions_recorded, false);
  assert.deepEqual(pick(detail.body.performance[0]), { distributions_dollars: null, tvpi: null, dpi: null });
});
