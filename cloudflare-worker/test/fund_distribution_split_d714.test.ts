/**
 * D714 (#1779) decision 3 — a distribution's preview is what the job writes.
 *
 * The preview route and the `returns_distribution` job both call
 * `splitDistribution`; this drives both on one fixture and compares the
 * preview's lines with the rows the job inserts, cent for cent.
 *
 *   node --experimental-strip-types --no-warnings \
 *     --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_distribution_split_d714.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import funds from '../src/routes/funds.ts';
import { handleJob } from '../src/services/queueWorker.ts';
import { DEFAULT_CARRY_RATE, assertWithinDistributable, splitDistribution } from '../src/services/fundDistributionSplit.ts';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const BASELINE = readFileSync(new URL('../sql/schema_baseline.sql', import.meta.url), 'utf8');
const GP = 40;

const SCHEMA = ['users', 'vc_funds', 'limited_partners', 'fund_distributions', 'activity_logs']
  .map((t) => stripForeignKeys(tableFromBaseline(BASELINE, t)))
  .concat(readFileSync(new URL('../sql/migrations/202612041901_9757_fund_distribution_executions.sql', import.meta.url), 'utf8'))
  .concat(readFileSync(new URL('../sql/migrations/202612232310_10900_fund_carry_records.sql', import.meta.url), 'utf8')).join('\n');

/**
 * Commitments of 333, 333 and 334 split $1,000.01 unevenly, and a 1-dollar
 * commitment against a million rounds to a zero line the job drops.
 */
function makeEnv(lps: string, carry = 0.2): any {
  const { DB, db } = makeD1(SCHEMA, `
INSERT INTO users (id, email, name, role, is_active, investor_tier, investor_subscription_status)
  VALUES (${GP}, 'gp@example.test', 'GP', 'investor', 1, 'institutional', 'active');
INSERT INTO vc_funds (id, name, gp_user_id, carried_interest) VALUES (1, 'Fund 1', ${GP}, ${carry});
INSERT INTO limited_partners (id, fund_id, name, commitment_amount, invested_amount, status) VALUES ${lps};
`);
  return { JWT_SECRET, ENVIRONMENT: 'development', DB, __db: db };
}

async function preview(env: any, proceeds: number) {
  const jwt = await new SignJWT({ user_id: GP }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res: Response = await (funds.request('/1/distributions/preview', {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ proceeds_cents: proceeds }),
  }, env) as Promise<Response>).catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
  return { status: res.status, body: await res.json() as any };
}

async function runJob(env: any, proceeds: number) {
  await handleJob(env, {
    id: 0, job_type: 'returns_distribution', status: 'processing', attempts: 1, max_retries: 3, error: null,
    payload: JSON.stringify({ liquidity_event_id: 9, fund_id: 1, proceeds_cents: proceeds }),
    created_at: '2026-10-17T00:00:00Z', updated_at: '2026-10-17T00:00:00Z',
    started_at: '2026-10-17T00:00:00Z', completed_at: null, dead_at: null,
  } as any);
  return (env.__db.prepare('SELECT lp_id, amount_cents, distribution_type FROM fund_distributions ORDER BY lp_id').all() as any[])
    .map((r) => ({ ...r }));
}

const FIXTURES: Array<[string, string, number]> = [
  ['uneven thirds, profit', `(1, 1, 'A', 333, 100, 'active'), (2, 1, 'B', 333, 100, 'committed'), (3, 1, 'C', 334, 100, 'active'), (4, 1, 'Gone', 999, 0, 'redeemed')`, 100_002],
  ['a line that rounds to zero', `(1, 1, 'Big', 1000000, 0, 'active'), (2, 1, 'Tiny', 1, 0, 'active')`, 999],
  ['return of capital only', `(1, 1, 'A', 600, 5000, 'active'), (2, 1, 'B', 400, 5000, 'active')`, 70_000],
];

test('on each fixture the preview\'s lines equal the rows the job inserts', async () => {
  for (const [name, lps, proceeds] of FIXTURES) {
    const env = makeEnv(lps);
    const p = await preview(env, proceeds);
    assert.equal(p.status, 200, `${name}: ${JSON.stringify(p.body)}`);
    const rows = await runJob(env, proceeds);
    assert.deepEqual(
      p.body.lines.map((l: any) => ({ lp_id: l.lp_id, amount_cents: l.amount_cents, distribution_type: p.body.distribution_type })),
      rows, name,
    );
  }
});

test('the job\'s arithmetic, pinned: basis, carry on profit, then the largest remainder', async () => {
  // $1,000.02 against $300 invested: 70,002 cents of profit, 14,000 withheld
  // at 20%, 86,002 split 333/333/334. The exact shares are 28,638.666,
  // 28,638.666 and 28,724.668: floored they leave 2 cents, which go to LP 3
  // (the largest remainder) and LP 1 (tied with LP 2, the lower id). D10226:
  // before, each line rounded up on its own and the lines over-allocated by 1.
  const env = makeEnv(FIXTURES[0][1]);
  const p = (await preview(env, FIXTURES[0][2])).body;
  assert.deepEqual([p.basis_returned_cents, p.profit_cents, p.carry_withheld_cents, p.distributable_cents], [30_000, 70_002, 14_000, 86_002]);
  assert.deepEqual(p.lines.map((l: any) => [l.lp_id, l.amount_cents]), [[1, 28_639], [2, 28_638], [3, 28_725]]);
  assert.equal(p.unallocated_cents, 0);
  assert.deepEqual((await runJob(env, FIXTURES[0][2])).map((r: any) => r.amount_cents), [28_639, 28_638, 28_725]);
});

test('basis returned and profit make the proceeds; carry, lines and unallocated cents make them too', async () => {
  for (const [name, lps, proceeds] of FIXTURES) {
    const env = makeEnv(lps);
    const p = (await preview(env, proceeds)).body;
    assert.equal(p.basis_returned_cents + p.profit_cents, proceeds, name);
    const lines = p.lines.reduce((s: number, l: any) => s + l.amount_cents, 0);
    assert.equal(p.carry_withheld_cents + lines + p.unallocated_cents, proceeds, name);
    assert.equal(p.carry_rate, 0.2, name);
    assert.equal(p.carry_rate_defaulted, false, name);
  }
  const zero = (await preview(makeEnv(FIXTURES[1][1]), FIXTURES[1][2])).body;
  assert.deepEqual(zero.dropped_lp_ids, [2], 'the zero line is named, not hidden');
  const roc = (await preview(makeEnv(FIXTURES[2][1]), FIXTURES[2][2])).body;
  assert.equal(roc.distribution_type, 'return_of_capital');
  assert.equal(roc.carry_withheld_cents, 0);
});

test('with carried_interest NULL the split reports the job\'s 0.20 default and says so', () => {
  const lps = [{ id: 1, commitment_amount: 1, invested_amount: 0 }];
  const s = splitDistribution(10_000, null, lps);
  assert.equal(s.carry_rate, DEFAULT_CARRY_RATE);
  assert.equal(DEFAULT_CARRY_RATE, 0.2);
  assert.equal(s.carry_rate_defaulted, true);
  assert.equal(s.carry_withheld_cents, 2_000);
  const recorded = splitDistribution(10_000, 0, lps);
  assert.equal(recorded.carry_rate_defaulted, false, 'a recorded 0% is not the default');
  assert.equal(recorded.carry_withheld_cents, 0);
});

test('a fund with no committed LP previews nothing to write, and the job fails and writes nothing (#11213)', async () => {
  const env = makeEnv(`(1, 1, 'Gone', 500, 0, 'redeemed')`);
  const p = (await preview(env, 10_000)).body;
  assert.equal(p.distributable, false);
  assert.deepEqual(p.lines, []);
  await assert.rejects(() => runJob(env, 10_000), /nothing_to_distribute/);
  assert.equal(env.__db.prepare('SELECT COUNT(*) AS n FROM fund_distributions').get().n, 0);
});

test('the preview refuses a non-integer or non-positive amount and writes nothing', async () => {
  const env = makeEnv(FIXTURES[0][1]);
  for (const bad of [0, -5, 1.5]) {
    const p = await preview(env, bad);
    assert.equal(p.status, 400, String(bad));
    assert.equal(p.body.error, 'invalid_amount');
  }
  assert.equal(env.__db.prepare('SELECT COUNT(*) AS n FROM fund_distributions').get().n, 0);
});

// ---------- D10226 (#10226, owner answer A): the largest remainder ----------

/** Ten LPs with equal commitments and invested at or above the proceeds: no profit, so no carry. */
const TEN_EQUAL = Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, commitment_amount: 1_000, invested_amount: 10_000 }));
const sum = (lines: ReadonlyArray<{ amount_cents: number }>) => lines.reduce((s, l) => s + l.amount_cents, 0);
const byLp = (lines: ReadonlyArray<{ lp_id: number; amount_cents: number }>) =>
  Object.fromEntries(lines.map((l) => [l.lp_id, l.amount_cents]));

/** A deterministic shuffle (mulberry32), so a failure names a seed that reproduces it. */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

test('D10226: for 100,001 to 100,900 cents over ten equal LPs the lines sum exactly to the distributable cents', () => {
  for (let proceeds = 100_001; proceeds <= 100_900; proceeds++) {
    const s = splitDistribution(proceeds, 0.2, TEN_EQUAL);
    assert.equal(s.carry_withheld_cents, 0, `${proceeds}: no profit, so no carry`);
    assert.equal(sum(s.lines), s.distributable_cents, `${proceeds}: the lines total ${sum(s.lines)}`);
    assert.equal(s.unallocated_cents, 0, String(proceeds));
  }
  // The issue's own case: 100,005 once gave ten lines of 10,001 (100,010).
  const five = splitDistribution(100_005, 0.2, TEN_EQUAL);
  assert.deepEqual(five.lines.map((l) => l.amount_cents), [10_001, 10_001, 10_001, 10_001, 10_001, 10_000, 10_000, 10_000, 10_000, 10_000]);
});

test('D10226: equal remainders go to the lowest LP ids', () => {
  const s = splitDistribution(100_003, 0, TEN_EQUAL);
  assert.deepEqual(s.lines.filter((l) => l.amount_cents === 10_001).map((l) => l.lp_id), [100, 101, 102]);
});

test('D10226: reversed and shuffled LP lists give each LP id the same amount', () => {
  const uneven = [
    { id: 7, commitment_amount: 333, invested_amount: 100 }, { id: 3, commitment_amount: 333, invested_amount: 100 },
    { id: 11, commitment_amount: 334, invested_amount: 100 }, { id: 5, commitment_amount: 0.01, invested_amount: 0 },
    { id: 2, commitment_amount: 1_234.56, invested_amount: 50 }, { id: 9, commitment_amount: 77, invested_amount: 0 },
  ];
  for (const lps of [TEN_EQUAL, uneven]) {
    for (let proceeds = 100_001; proceeds <= 100_900; proceeds += 7) {
      const base = splitDistribution(proceeds, 0.2, lps);
      assert.equal(sum(base.lines), base.distributable_cents, `${proceeds}: exact total`);
      const want = byLp(base.lines);
      assert.deepEqual(byLp(splitDistribution(proceeds, 0.2, [...lps].reverse()).lines), want, `${proceeds}: reversed`);
      for (const seed of [1, 2, 3]) {
        assert.deepEqual(byLp(splitDistribution(proceeds, 0.2, shuffled(lps, seed * proceeds)).lines), want, `${proceeds}: seed ${seed * proceeds}`);
      }
    }
  }
});

test('D10226: a share that comes to zero is still dropped, and named, and the total stays exact', () => {
  // A 1-dollar commitment against a million: its exact share of 999 cents is
  // 0.000999, so it gets no line, as D714 records; Big takes all 999.
  const s = splitDistribution(999, 0, [{ id: 1, commitment_amount: 1_000_000, invested_amount: 0 }, { id: 2, commitment_amount: 1, invested_amount: 0 }]);
  assert.deepEqual(s.lines.map((l) => [l.lp_id, l.amount_cents]), [[1, 999]]);
  assert.deepEqual(s.dropped_lp_ids, [2]);
  assert.equal(s.unallocated_cents, 0);
});

test('D10226: the job writes exactly the distributable cents for 100,005 over ten equal LPs', async () => {
  const env = makeEnv(TEN_EQUAL.map((l) => `(${l.id}, 1, 'LP ${l.id}', ${l.commitment_amount}, ${l.invested_amount}, 'active')`).join(', '));
  const rows = await runJob(env, 100_005);
  assert.equal(rows.length, 10);
  assert.equal(sum(rows), 100_005, 'once 100,010');
});

test('D10226: the job\'s bound refuses an over-total, a bad line or a bad carry, before any row is written', async () => {
  assert.throws(() => assertWithinDistributable([{ amount_cents: 600 }, { amount_cents: 401 }], 1_000, 0), /1001 cents, more than the 1000/);
  assert.throws(() => assertWithinDistributable([{ amount_cents: 500 }], 1_000, 501), /more than the 499/);
  assert.doesNotThrow(() => assertWithinDistributable([{ amount_cents: 600 }, { amount_cents: 400 }], 1_000, 0));
  assert.doesNotThrow(() => assertWithinDistributable([{ amount_cents: 499 }], 1_000, 501));
  for (const bad of [Number.NaN, 0, -1, 1.5, null]) {
    assert.throws(() => assertWithinDistributable([{ amount_cents: bad as any }], 1_000, 0), /line is not a whole positive/, String(bad));
  }
  for (const carry of [-1, 1_001, 0.5, Number.NaN]) {
    assert.throws(() => assertWithinDistributable([{ amount_cents: 1 }], 1_000, carry), /carry withheld/, String(carry));
  }
  // The split stays exact over every share, the dropped negative one included:
  // exact shares 14,992.50 and -4,992.50 floor to 14,992 and -4,993, and the
  // one leftover cent goes to A. The preview reports the excess as negative.
  const neg = splitDistribution(10_000, 0, [{ id: 1, commitment_amount: 1000, invested_amount: 0 }, { id: 2, commitment_amount: -333, invested_amount: 0 }]);
  assert.deepEqual(neg.lines.map((l) => [l.lp_id, l.amount_cents]), [[1, 14_993]]);
  assert.deepEqual(neg.dropped_lp_ids, [2]);
  assert.equal(neg.unallocated_cents, -4_993);
  // Through the job: a negative commitment (bad data) makes the other LP's
  // line larger than the money; the job throws and writes nothing.
  const env = makeEnv(`(1, 1, 'A', 1000, 0, 'active'), (2, 1, 'Negative', -500, 0, 'active')`, 0);
  await assert.rejects(runJob(env, 10_000), /more than the 10000 cents/);
  assert.equal(env.__db.prepare('SELECT COUNT(*) AS n FROM fund_distributions').get().n, 0);
  // A carry rate above 100% would withhold more than the proceeds.
  const over = makeEnv(`(1, 1, 'A', 1000, 0, 'active')`, 1.5);
  await assert.rejects(runJob(over, 10_000), /carry withheld/);
  assert.equal(over.__db.prepare('SELECT COUNT(*) AS n FROM fund_distributions').get().n, 0);
});
