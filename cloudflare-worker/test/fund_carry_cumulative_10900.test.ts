/**
 * D10900 (#10900, building D10399): carry counted across the whole fund.
 *
 * The figures are D10399 §3's synthetic example: LP A with 600,000.00 invested
 * and LP B with 400,000.00, 20% carry, no hurdle, amounts in cents. No figure
 * here comes from a real fund.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_carry_cumulative_10900.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import funds from '../src/routes/funds.ts';
import { handleJob } from '../src/services/queueWorker.ts';
import { fundPosition, rebuildHistory, recordDistributionEvent, refuseNewEvent } from '../src/services/fundCarryRecords.ts';
import { NO_CARRY_RECORDS, splitDistribution, type DistributionLp, type DistributionSplit, type FundCarryRecords } from '../src/services/fundDistributionSplit.ts';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const BASELINE = read('../sql/schema_baseline.sql');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const GP = 40;
const A = 1, B = 2;
const SCHEMA = [
  ...['users', 'vc_funds', 'limited_partners', 'fund_distributions', 'activity_logs', 'queue_jobs', 'liquidity_events']
    .map((t) => stripForeignKeys(tableFromBaseline(BASELINE, t))),
  read('../sql/migrations/202612041901_9757_fund_distribution_executions.sql'),
  read('../sql/migrations/202612232310_10900_fund_carry_records.sql'),
].join('\n');

const LPS: DistributionLp[] = [
  { id: A, commitment_amount: 600_000, invested_amount: 600_000 },
  { id: B, commitment_amount: 400_000, invested_amount: 400_000 },
];

const sum = (xs: readonly number[]) => xs.reduce((s, n) => s + n, 0);
const lineOf = (s: DistributionSplit, id: number) => s.lines.find((l) => l.lp_id === id)?.amount_cents ?? 0;

/** The records after a split, as `fundPosition` reads them back from the store. */
function after(prior: FundCarryRecords, s: DistributionSplit): FundCarryRecords {
  const was = new Map(prior.lps.map((l) => [l.lp_id, l]));
  return {
    sequence: s.cumulative.sequence, carry_rate: s.carry_rate,
    carry_withheld_cents: s.cumulative.carry_withheld_cents, carry_clawed_back_cents: s.cumulative.carry_clawed_back_cents,
    lps: s.entries.map((e) => ({
      lp_id: e.lp_id, contributed_cents: e.contributed_cents,
      capital_returned_cents: (was.get(e.lp_id)?.capital_returned_cents ?? 0) + e.capital_returned_cents,
      profit_cents: (was.get(e.lp_id)?.profit_cents ?? 0) + e.profit_cents,
      carry_cents: (was.get(e.lp_id)?.carry_cents ?? 0) + e.carry_cents,
    })),
  };
}

/** Every event conserves its cents, and no running record goes below zero. */
function conserved(s: DistributionSplit, records: FundCarryRecords, name: string) {
  assert.equal(sum(s.lines.map((l) => l.amount_cents)) + s.carry_withheld_cents, s.proceeds_cents, `${name}: lines and carry make the proceeds`);
  for (const e of s.entries) {
    assert.equal(e.capital_returned_cents + e.profit_cents, e.line_cents + e.clawback_cents, `${name}: LP ${e.lp_id}'s entry is its line and its clawback`);
  }
  for (const l of records.lps) {
    for (const [key, cents] of Object.entries(l)) assert.ok(Number.isSafeInteger(cents) && cents >= 0, `${name}: LP ${l.lp_id} ${key} is ${cents}`);
  }
  assert.equal(sum(records.lps.map((l) => l.capital_returned_cents)), s.cumulative.capital_returned_cents, `${name}: capital`);
  assert.equal(sum(records.lps.map((l) => l.carry_cents)), s.cumulative.carry_supported_cents, `${name}: carry held is the carry supported`);
  assert.equal(sum(records.lps.flatMap((l) => [l.capital_returned_cents, l.profit_cents, l.carry_cents])), s.cumulative.proceeds_cents, `${name}: the records make the proceeds to date`);
}

type Step = number | { proceeds: number; lps: DistributionLp[] };
function play(steps: readonly Step[], lps = LPS, rate = 0.2) {
  let records = NO_CARRY_RECORDS;
  const paid = new Map<number, number>();
  const splits = steps.map((step, i) => {
    const { proceeds, lps: now } = typeof step === 'number' ? { proceeds: step, lps } : step;
    const s = splitDistribution(proceeds, rate, now, records);
    records = after(records, s);
    conserved(s, records, `event ${i + 1} of ${JSON.stringify(steps.map((x) => (typeof x === 'number' ? x : x.proceeds)))}`);
    for (const l of s.lines) paid.set(l.lp_id, (paid.get(l.lp_id) ?? 0) + l.amount_cents);
    return s;
  });
  return { splits, records, paid, last: splits.at(-1)! };
}

const permutations = <T,>(xs: readonly T[]): T[][] => (xs.length <= 1 ? [[...xs]]
  : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

test('§3: 1,500,000.00 paid in one event or several, in any order, withholds 100,000.00 and leaves the same records', () => {
  const ways = [[150_000_000], [90_000_000, 60_000_000], [120_000_000, 30_000_000], [100_000_000, 50_000_000],
    [10_000_000, 95_000_000, 45_000_000], [1, 99_999_999, 7, 49_999_993]];
  for (const way of ways.flatMap((w) => permutations(w))) {
    const { records, paid, last } = play(way);
    const name = way.join(' + ');
    assert.equal(last.cumulative.carry_withheld_cents, 10_000_000, name);
    assert.equal(last.cumulative.carry_clawed_back_cents, 0, name);
    assert.equal(paid.get(A)! + paid.get(B)!, 140_000_000, name);
    // Whole-dollar ways are exact. A way with odd cents may leave each LP one cent an event from it.
    const slack = way.every((c) => c % 100 === 0) ? 0 : way.length;
    const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) <= slack, `${name}: ${what} is ${got}, not ${want}`);
    near(paid.get(A)!, 84_000_000, 'LP A paid');
    const [a, b] = records.lps;
    near(a.capital_returned_cents, 60_000_000, 'A capital'); near(b.capital_returned_cents, 40_000_000, 'B capital');
    near(a.profit_cents, 24_000_000, 'A profit'); near(b.profit_cents, 16_000_000, 'B profit');
    near(a.carry_cents, 6_000_000, 'A carry'); near(b.carry_cents, 4_000_000, 'B carry');
  }
});

test('§3: each event of the worked example returns the capital still outstanding, then profit', () => {
  const event = (s: DistributionSplit) => [s.basis_returned_cents, s.profit_cents, s.carry_withheld_cents];
  assert.deepEqual(play([90_000_000, 60_000_000]).splits.map(event), [[90_000_000, 0, 0], [10_000_000, 50_000_000, 10_000_000]]);
  assert.deepEqual(play([120_000_000, 30_000_000]).splits.map(event), [[100_000_000, 20_000_000, 4_000_000], [0, 30_000_000, 6_000_000]]);
});

test('§3 clawback: a further call and a shortfall claw the 40,000.00 back, 24,000.00 to A and 16,000.00 to B', () => {
  const called = [{ id: A, commitment_amount: 600_000, invested_amount: 900_000 }, { id: B, commitment_amount: 400_000, invested_amount: 600_000 }];
  const { last, records } = play([120_000_000, { proceeds: 20_000_000, lps: called }]);
  assert.equal(last.carry_withheld_cents, 0);
  assert.equal(last.carry_clawback_cents, 4_000_000);
  assert.deepEqual(last.entries.map((e) => [e.lp_id, e.clawback_cents]), [[A, 2_400_000], [B, 1_600_000]]);
  assert.deepEqual([lineOf(last, A), lineOf(last, B)], [12_000_000, 8_000_000], 'the clawback is owed: it is in no payment line');
  assert.deepEqual(records.lps.map((l) => [l.capital_returned_cents, l.profit_cents, l.carry_cents]), [[84_000_000, 0, 0], [56_000_000, 0, 0]]);
  assert.equal(last.cumulative.carry_withheld_cents, 4_000_000);
  assert.equal(last.cumulative.carry_clawed_back_cents, 4_000_000);
});

test('a clawback never passes the carry withheld, is partial when some carry stands, and later profit earns carry again', () => {
  const at = (each: number): DistributionLp[] => [{ id: A, commitment_amount: 600_000, invested_amount: each * 0.6 }, { id: B, commitment_amount: 400_000, invested_amount: each * 0.4 }];
  // Capital far beyond the proceeds: 4,000,000 was withheld, so 4,000,000 is all there is to claw back.
  const deep = play([120_000_000, { proceeds: 100, lps: at(90_000_000) }]);
  assert.equal(deep.last.carry_clawback_cents, 4_000_000);
  // Contributed 1,100,000.00: profit 10,000,100 supports 2,000,020 of the 4,000,000.
  const part = play([120_000_000, { proceeds: 100, lps: at(1_100_000) }]);
  assert.equal(part.last.carry_clawback_cents, 1_999_980);
  assert.equal(part.last.cumulative.carry_supported_cents, 2_000_020);
  // The fund recovers: total carry withheld less clawed back is again 20% of the whole profit.
  const back = play([120_000_000, { proceeds: 20_000_000, lps: at(1_500_000) }, { proceeds: 60_000_000, lps: at(1_500_000) }]);
  assert.equal(back.last.carry_withheld_cents, 10_000_000);
  assert.equal(back.last.cumulative.carry_withheld_cents - back.last.cumulative.carry_clawed_back_cents, 10_000_000);
  // The same capital and proceeds with no shortfall between them end at the same net carry.
  assert.equal(play([200_000_000], at(1_500_000)).last.carry_withheld_cents, 10_000_000);
});

test('rounding: odd cents, odd rates and uneven commitments conserve every cent, and the total carry never depends on the cut', () => {
  const uneven: DistributionLp[] = [{ id: 7, commitment_amount: 333, invested_amount: 100.01 }, { id: 3, commitment_amount: 333, invested_amount: 99.99 },
    { id: 11, commitment_amount: 334, invested_amount: 0 }, { id: 5, commitment_amount: 0.01, invested_amount: 0.01 }];
  for (const rate of [0.2, 0.175, 0.3333, 0, 1]) {
    for (const way of [[100_003], [1, 100_002], [33_333, 33_334, 33_336], [20_001, 3, 7, 79_992]].flatMap((w) => permutations(w))) {
      const { last } = play(way, uneven, rate);
      assert.equal(last.cumulative.carry_withheld_cents, Math.round(80_002 * rate), `${rate}: ${way.join(' + ')}`);
    }
  }
  const shuffled = play([33_333, 33_334, 33_336], [...uneven].reverse());
  const straight = play([33_333, 33_334, 33_336], uneven);
  assert.deepEqual([...shuffled.paid].sort((x, y) => x[0] - y[0]), [...straight.paid].sort((x, y) => x[0] - y[0]), 'the order the LPs are read in changes nothing');
});

test('no hurdle is applied and every split says so', () => {
  for (const s of play([90_000_000, 60_000_000]).splits) {
    assert.equal(s.hurdle.applied, false);
    assert.equal(s.hurdle.status, 'not_confirmed');
    assert.match(s.hurdle.note, /not been confirmed against the fund terms/);
  }
});

/* ── through the store, the job and the routes ───────────────────────────── */

const SEED = `
INSERT INTO users (id, email, name, role, is_active, investor_tier, investor_subscription_status)
  VALUES (${GP}, 'gp@example.test', 'GP', 'investor', 1, 'institutional', 'active');
INSERT INTO vc_funds (id, name, gp_user_id, carried_interest) VALUES (1, 'Fund 1', ${GP}, 0.2), (2, 'Fund 2', ${GP}, 0.2);
INSERT INTO limited_partners (id, fund_id, name, commitment_amount, invested_amount, status) VALUES
  (${A}, 1, 'LP A', 600000, 600000, 'active'), (${B}, 1, 'LP B', 400000, 400000, 'committed'),
  (3, 2, 'LP C', 100, 100, 'active');`;

function world() {
  const { DB, db } = makeD1(SCHEMA, SEED);
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB };
  const rows = (sql: string, ...b: any[]) => (db.prepare(sql).all(...b) as any[]).map((r) => ({ ...r }));
  const job = (event: number, proceeds: number, fund = 1) => handleJob(env, {
    id: 0, job_type: 'returns_distribution', status: 'processing', attempts: 1, max_retries: 3, error: null,
    payload: JSON.stringify({ liquidity_event_id: event, fund_id: fund, proceeds_cents: proceeds }),
    created_at: '2026-12-23T00:00:00Z', updated_at: '2026-12-23T00:00:00Z', started_at: '2026-12-23T00:00:00Z', completed_at: null, dead_at: null,
  } as any);
  const events = (fund = 1) => rows('SELECT sequence, liquidity_event_id, carry_withheld_cents, carry_clawed_back_cents, hurdle_status FROM fund_carry_events WHERE fund_id = ? ORDER BY sequence', fund);
  const all = () => JSON.stringify(['fund_carry_events', 'fund_carry_entries', 'fund_distributions', 'fund_distribution_executions', 'liquidity_events', 'queue_jobs'].map((t) => rows(`SELECT * FROM ${t} ORDER BY rowid`)));
  const post = async (path: string, body: any) => {
    const jwt = await new SignJWT({ user_id: GP }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res: Response = await (funds.request(path, { method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }, env) as Promise<Response>)
      .catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
    return { status: res.status, body: await res.json() as any };
  };
  return { env, db, rows, job, events, all, post, position: async (fund = 1) => (await fundPosition(env, fund, 0.2)).records };
}

test('the job writes the event, each LP\'s entry and their lines, and the store reads back the records of §3', async () => {
  const w = world();
  await w.job(9, 120_000_000);
  await w.job(10, 30_000_000);
  assert.deepEqual(w.events(), [
    { sequence: 1, liquidity_event_id: 9, carry_withheld_cents: 4_000_000, carry_clawed_back_cents: 0, hurdle_status: 'not_confirmed' },
    { sequence: 2, liquidity_event_id: 10, carry_withheld_cents: 6_000_000, carry_clawed_back_cents: 0, hurdle_status: 'not_confirmed' }]);
  const { lps, ...fund } = await w.position();
  assert.deepEqual(fund, { sequence: 2, carry_rate: 0.2, carry_withheld_cents: 10_000_000, carry_clawed_back_cents: 0 });
  assert.deepEqual(lps, [
    { lp_id: A, contributed_cents: 60_000_000, capital_returned_cents: 60_000_000, profit_cents: 24_000_000, carry_cents: 6_000_000 },
    { lp_id: B, contributed_cents: 40_000_000, capital_returned_cents: 40_000_000, profit_cents: 16_000_000, carry_cents: 4_000_000 }]);
  assert.deepEqual(w.rows('SELECT lp_id, SUM(amount_cents) AS cents FROM fund_distributions GROUP BY lp_id ORDER BY lp_id'), [{ lp_id: A, cents: 84_000_000 }, { lp_id: B, cents: 56_000_000 }]);
  assert.equal((await w.position(2)).sequence, 0, 'another fund is untouched');
  await w.job(10, 20_000, 2);
  assert.deepEqual((await w.position(2)).lps, [{ lp_id: 3, contributed_cents: 10_000, capital_returned_cents: 10_000, profit_cents: 8_000, carry_cents: 2_000 }], 'the same event id in another fund is that fund\'s own');
  assert.equal((await w.position()).sequence, 2);
});

test('replay: a redelivered event writes nothing, and one with other proceeds is refused', async () => {
  const w = world();
  await w.job(9, 120_000_000);
  const before = w.all();
  await w.job(9, 120_000_000);
  assert.equal(w.all(), before);
  await assert.rejects(w.job(9, 120_000_001), /already recorded with different proceeds/);
  assert.equal(w.all(), before);
});

test('concurrent delivery: an event that lands between the read and the write moves this one to the next place, split on the new position', async () => {
  const w = world();
  const batch = w.env.DB.batch.bind(w.env.DB);
  let writes = 0;
  w.env.DB.batch = async (stmts: any[]) => {
    // The first write batch of event 10 waits while event 9 commits whole.
    if (stmts.length > 4 || writes > 0) writes++;
    if (writes === 1) { writes++; w.env.DB.batch = batch; await w.job(9, 120_000_000); }
    return batch(stmts);
  };
  await w.job(10, 30_000_000);
  assert.deepEqual(w.events().map((e) => [e.sequence, e.liquidity_event_id, e.carry_withheld_cents]), [[1, 9, 4_000_000], [2, 10, 6_000_000]]);
  assert.equal(w.rows('SELECT SUM(amount_cents) AS n FROM fund_distributions')[0].n, 140_000_000);
});

test('concurrent delivery: the same event twice at once is recorded once', async () => {
  const w = world();
  const e = { fundId: 1, carriedInterest: 0.2, liquidityEventId: 9, proceedsCents: 120_000_000, notes: null };
  const got = await Promise.all([recordDistributionEvent(w.env, e), recordDistributionEvent(w.env, e)]);
  assert.deepEqual([...got].sort(), ['already_recorded', 'recorded']);
  assert.equal(w.events().length, 1);
  assert.equal(w.rows('SELECT SUM(amount_cents) AS n FROM fund_distributions')[0].n, 116_000_000);
});

test('atomic: when a payment line cannot be written, neither the event nor any entry is', async () => {
  const w = world();
  w.db.exec(`CREATE TRIGGER refuse_b BEFORE INSERT ON fund_distributions WHEN NEW.lp_id = ${B} BEGIN SELECT RAISE(ABORT, 'line refused'); END;`);
  const before = w.all();
  await assert.rejects(w.job(9, 120_000_000), /line refused/);
  assert.equal(w.all(), before);
});

test('the records are append-only', async () => {
  const w = world();
  await w.job(9, 120_000_000);
  for (const t of ['fund_carry_events', 'fund_carry_entries']) {
    assert.throws(() => w.db.exec(`UPDATE ${t} SET fund_id = 2`), /append-only/);
    assert.throws(() => w.db.exec(`DELETE FROM ${t}`), /append-only/);
  }
});

// Execute's refusal is in fund_distribution_authenticate_9757.test.ts, which has the step-up harness.
test('what the records cannot answer is refused by the preview and the job, and nothing is written', async () => {
  const cases: Array<[string, (w: ReturnType<typeof world>) => void]> = [
    ['distribution_history_incomplete', (w) => w.db.exec(`INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status) VALUES (1, ${A}, 5, 'exit_proceeds', 77, 'paid')`)],
    ['distribution_history_incomplete', (w) => w.db.exec(`INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, status) VALUES (1, ${A}, 5, 'exit_proceeds', 'pending')`)],
    ['carry_rate_changed', (w) => w.db.exec('UPDATE vc_funds SET carried_interest = 0.25 WHERE id = 1')],
    ['recorded_investor_missing', (w) => w.db.exec(`UPDATE limited_partners SET status = 'redeemed' WHERE id = ${B}`)],
    ['contributed_capital_decreased', (w) => w.db.exec(`UPDATE limited_partners SET invested_amount = 399999.99 WHERE id = ${B}`)],
    ['contributed_capital_invalid', (w) => w.db.exec(`UPDATE limited_partners SET invested_amount = -1 WHERE id = ${B}`)],
  ];
  for (const [code, change] of cases) {
    const w = world();
    await w.job(9, 120_000_000);
    change(w);
    const before = w.all();
    const preview = await w.post('/1/distributions/preview', { proceeds_cents: 1_000 });
    assert.equal(preview.status, 409, code);
    assert.equal(preview.body.error, code);
    await assert.rejects(w.job(10, 1_000), new RegExp(`refused: ${code}`));
    assert.equal(w.all(), before, `${code}: nothing written`);
  }
  // An event executed before the records existed, delivered again, still writes nothing and does not fail.
  const w = world();
  w.db.exec(`INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status) VALUES (1, ${A}, 5, 'exit_proceeds', 77, 'paid')`);
  const before = w.all();
  await w.job(77, 5);
  assert.equal(w.all(), before);
});

test('the preview continues from the records, equals what the job then writes, and writes nothing itself', async () => {
  const w = world();
  await w.job(9, 120_000_000);
  const before = w.all();
  const p = await w.post('/1/distributions/preview', { proceeds_cents: 30_000_000 });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(w.all(), before);
  assert.equal(p.body.carry_withheld_cents, 6_000_000);
  assert.equal(p.body.hurdle.applied, false);
  assert.equal(p.body.cumulative.carry_withheld_cents, 10_000_000);
  await w.job(10, 30_000_000);
  assert.deepEqual(w.rows('SELECT lp_id, amount_cents FROM fund_distributions WHERE source_liquidity_event_id = 10 ORDER BY lp_id'),
    p.body.lines.map((l: any) => ({ lp_id: l.lp_id, amount_cents: l.amount_cents })));
});

/* ── events executed before the records existed ─────────────────────────── */

type World = ReturnType<typeof world>;
/** An event as the old split left it: the LPs' lines and, unless `receipt` is null, its execution receipt. */
function old(w: World, event: number, proceeds: number, lines: Array<[number, number]>, type = 'return_of_capital', receipt: number | null = proceeds) {
  for (const [lp, cents] of lines) {
    w.db.prepare("INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status) VALUES (1, ?, ?, ?, ?, 'paid')").run(lp, cents, type, event);
  }
  if (receipt !== null) {
    w.db.prepare("INSERT INTO fund_distribution_executions (uid, fund_id, request_fingerprint, proceeds_cents, liquidity_event_id, executed_by) VALUES (?, 1, 'f', ?, ?, ?)").run(`dx_${event}_${receipt}`, receipt, event, GP);
  }
}
const invested = (w: World, a: number, b: number) => w.db.exec(`UPDATE limited_partners SET invested_amount = CASE id WHEN ${A} THEN ${a} ELSE ${b} END WHERE fund_id = 1`);
const stored = (w: World) => w.rows('SELECT sequence, liquidity_event_id, source, proceeds_cents, rounding_cents, carry_withheld_cents, carry_clawed_back_cents FROM fund_carry_events WHERE fund_id = 1 ORDER BY sequence').map((r) => Object.values(r));
const oldRows = (w: World) => JSON.stringify([w.rows('SELECT * FROM fund_distributions WHERE id <= 4 ORDER BY id'), w.rows('SELECT * FROM fund_distribution_executions')]);

test('rebuilt: too little carry withheld before is made up by the next event, and no earlier row changes', async () => {
  // D10399 §3, second row, as the old split paid it: 90 and 60 million, no carry at all.
  const w = world();
  old(w, 5, 90_000_000, [[A, 54_000_000], [B, 36_000_000]]);
  old(w, 6, 60_000_000, [[A, 36_000_000], [B, 24_000_000]]);
  const before = oldRows(w); const everything = w.all();
  const p = await w.post('/1/distributions/preview', { proceeds_cents: 30_000_000 });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(w.all(), everything, 'the preview rebuilds in memory only');
  assert.deepEqual(p.body.rebuilt_events.map((e: any) => [e.sequence, e.liquidity_event_id, e.carry_withheld_cents]), [[1, 5, 0], [2, 6, 0]]);
  // 180 million to date on 100 million of capital supports 16 million.
  assert.equal(p.body.carry_withheld_cents, 16_000_000);
  await w.job(7, 30_000_000);
  assert.deepEqual(stored(w), [[1, 5, 'rebuilt', 90_000_000, 0, 0, 0], [2, 6, 'rebuilt', 60_000_000, 0, 0, 0], [3, 7, 'executed', 30_000_000, 0, 16_000_000, 0]]);
  assert.equal(oldRows(w), before, 'the earlier lines and receipts are as they were');
  assert.deepEqual((await w.position()).lps, [
    { lp_id: A, contributed_cents: 60_000_000, capital_returned_cents: 60_000_000, profit_cents: 38_400_000, carry_cents: 9_600_000 },
    { lp_id: B, contributed_cents: 40_000_000, capital_returned_cents: 40_000_000, profit_cents: 25_600_000, carry_cents: 6_400_000 }]);
  const again = w.all();
  for (const [event, cents] of [[5, 90_000_000], [6, 60_000_000], [7, 30_000_000]]) await w.job(event, cents);
  assert.equal(w.all(), again, 'an earlier event delivered again writes nothing');
});

test('rebuilt: carry made up later never passes an event\'s profit, and never comes out of capital', async () => {
  const w = world();
  old(w, 5, 90_000_000, [[A, 54_000_000], [B, 36_000_000]]);
  old(w, 6, 60_000_000, [[A, 36_000_000], [B, 24_000_000]]);
  // #11213: Execute accepts an event withheld whole as carry; it has investors, and its record is written.
  assert.equal(await refuseNewEvent(w.env, { fundId: 1, carriedInterest: 0.2, liquidityEventId: null, proceedsCents: 5_000_000 }), null);
  await w.job(7, 5_000_000); // supports 11 million; there are only 5 to withhold
  await w.job(8, 10_000_000); // supports 13 million
  assert.deepEqual(stored(w).slice(2).map((r) => r[5]), [5_000_000, 8_000_000]);
  assert.equal(w.rows('SELECT SUM(amount_cents) AS n FROM fund_distributions WHERE source_liquidity_event_id = 7')[0].n, null, 'event 7 pays the investors nothing');
  assert.equal(w.rows('SELECT SUM(amount_cents) AS n FROM fund_distributions WHERE source_liquidity_event_id = 8')[0].n, 2_000_000);
  // More is called: 185 million of proceeds, 180 of capital. The next event returns 5 of capital whole.
  invested(w, 1_110_000, 740_000);
  const p = await w.post('/1/distributions/preview', { proceeds_cents: 5_000_000 });
  assert.equal(p.body.carry_withheld_cents, 0);
});

test('rebuilt: too much carry withheld before is clawed back, as §3 has it', async () => {
  const w = world();
  old(w, 5, 120_000_000, [[A, 69_600_000], [B, 46_400_000]], 'exit_proceeds');
  invested(w, 900_000, 600_000);
  await w.job(6, 20_000_000);
  assert.deepEqual(stored(w), [[1, 5, 'rebuilt', 120_000_000, 0, 4_000_000, 0], [2, 6, 'executed', 20_000_000, 0, 0, 4_000_000]]);
  assert.deepEqual(w.rows('SELECT lp_id, clawback_cents FROM fund_carry_entries WHERE sequence = 2 ORDER BY lp_id'), [{ lp_id: A, clawback_cents: 2_400_000 }, { lp_id: B, clawback_cents: 1_600_000 }]);
  assert.deepEqual((await w.position()).lps.map((l) => [l.capital_returned_cents, l.profit_cents, l.carry_cents]), [[84_000_000, 0, 0], [56_000_000, 0, 0]]);
});

test('rebuilt: the odd cents of the old rounding are kept apart from carry, over or under', async () => {
  for (const [lines, off] of [[[[A, 60_002], [B, 40_001]], 0], [[[A, 60_003], [B, 40_002]], -2], [[[A, 60_002], [B, 40_000]], 1]] as Array<[Array<[number, number]>, number]>) {
    const w = world();
    old(w, 5, 100_003, lines);
    await w.job(6, 100);
    assert.deepEqual(stored(w)[0], [1, 5, 'rebuilt', 100_003, off, 0, 0]);
    assert.equal(sum((await w.position()).lps.map((l) => l.capital_returned_cents)), 100_003 - off + 100);
  }
});

test('rebuilt: two events at once, the same event twice, and a failed line each leave one whole history', async () => {
  const seeded = () => { const w = world(); old(w, 5, 120_000_000, [[A, 69_600_000], [B, 46_400_000]], 'exit_proceeds'); return w; };
  const e = (event: number) => ({ fundId: 1, carriedInterest: 0.2, liquidityEventId: event, proceedsCents: 15_000_000, notes: null });
  const two = seeded();
  await Promise.all([recordDistributionEvent(two.env, e(6)), recordDistributionEvent(two.env, e(7))]);
  assert.deepEqual(stored(two).map((r) => [r[0], r[2], r[5]]), [[1, 'rebuilt', 4_000_000], [2, 'executed', 3_000_000], [3, 'executed', 3_000_000]]);
  const same = seeded();
  await Promise.all([recordDistributionEvent(same.env, e(6)), recordDistributionEvent(same.env, e(6))]);
  assert.equal(stored(same).length, 2);
  const failed = seeded();
  failed.db.exec("CREATE TRIGGER refuse_six BEFORE INSERT ON fund_distributions WHEN NEW.source_liquidity_event_id = 6 BEGIN SELECT RAISE(ABORT, 'line refused'); END;");
  const before = failed.all();
  await assert.rejects(recordDistributionEvent(failed.env, e(6)), /line refused/);
  assert.equal(failed.all(), before, 'no rebuilt row without the event that writes it');
});

test('rebuilt: a history with a gap, or carry the terms cannot explain, is refused and nothing is written', async () => {
  const good: Array<[number, number]> = [[A, 69_600_000], [B, 46_400_000]];
  const cases: Array<[string, string, (w: World) => void]> = [
    ['no receipt', 'incomplete', (w) => old(w, 5, 120_000_000, good, 'exit_proceeds', null)],
    ['another fund\'s receipt', 'incomplete', (w) => { old(w, 5, 120_000_000, good, 'exit_proceeds'); w.db.exec('UPDATE fund_distribution_executions SET fund_id = 2'); }],
    ['two receipts that disagree', 'incomplete', (w) => { old(w, 5, 120_000_000, good, 'exit_proceeds'); old(w, 5, 119_000_000, []); }],
    ['one investor paid twice', 'incomplete', (w) => old(w, 5, 120_000_000, [[A, 34_800_000], [A, 34_800_000], [B, 46_400_000]], 'exit_proceeds')],
    ['a failed line', 'incomplete', (w) => { old(w, 5, 120_000_000, good, 'exit_proceeds'); w.db.exec(`UPDATE fund_distributions SET status = 'failed' WHERE lp_id = ${B}`); }],
    ['a type the split never wrote', 'incomplete', (w) => old(w, 5, 120_000_000, good, 'profit_share')],
    ['more carry than the rate allows', 'unreconciled', (w) => old(w, 5, 120_000_000, [[A, 57_000_000], [B, 38_000_000]], 'exit_proceeds')],
    ['less carry than today\'s capital explains', 'unreconciled', (w) => old(w, 5, 120_000_000, [[A, 70_800_000], [B, 47_200_000]], 'exit_proceeds')],
    ['money kept from a return of capital', 'unreconciled', (w) => old(w, 5, 90_000_000, [[A, 53_000_000], [B, 36_000_000]])],
    ['lines above the proceeds', 'unreconciled', (w) => old(w, 5, 90_000_000, [[A, 54_000_010], [B, 36_000_000]])],
  ];
  for (const [name, code, change] of cases) {
    const w = world();
    change(w);
    const before = w.all();
    const preview = await w.post('/1/distributions/preview', { proceeds_cents: 1_000 });
    assert.equal(preview.status, 409, name);
    assert.equal(preview.body.error, `distribution_history_${code}`, name);
    await assert.rejects(w.job(10, 1_000), new RegExp(`refused: distribution_history_${code}`), name);
    assert.equal(w.all(), before, `${name}: nothing written`);
  }
  // A complete event with no record, beside events that have one: its place is gone, so it is never skipped over.
  const late = world();
  await late.job(9, 120_000_000);
  old(late, 5, 90_000_000, [[A, 54_000_000], [B, 36_000_000]]);
  await assert.rejects(late.job(10, 1_000), /refused: distribution_history_incomplete/);
  // An investor who was paid then and is gone now.
  const w = world();
  old(w, 5, 90_000_000, [[A, 54_000_000], [B, 36_000_000]]);
  w.db.exec(`UPDATE limited_partners SET status = 'redeemed' WHERE id = ${B}`);
  await assert.rejects(w.job(10, 1_000), /refused: recorded_investor_missing/);
});

test('a carry rate outside 0% to 100% is refused by the preview and the job, with and without records, and writes nothing', async () => {
  for (const rate of [1.5, 1.0001, -0.01]) for (const recorded of [false, true]) {
    const w = world();
    if (recorded) await w.job(5, 90_000_000);
    w.db.exec(`UPDATE vc_funds SET carried_interest = ${rate} WHERE id = 1`);
    const before = w.all();
    const preview = await w.post('/1/distributions/preview', { proceeds_cents: 1_000 });
    assert.equal(preview.status, 409, String(rate));
    assert.equal(preview.body.error, 'carry_rate_invalid', String(rate));
    await assert.rejects(w.job(10, 200_000_000), /refused: carry_rate_invalid/, String(rate));
    assert.equal(w.all(), before, `${rate}: nothing written`);
  }
  // Both ends are rates.
  for (const rate of [0, 1]) {
    const w = world();
    w.db.exec(`UPDATE vc_funds SET carried_interest = ${rate} WHERE id = 1`);
    assert.equal((await w.post('/1/distributions/preview', { proceeds_cents: 1_000 })).status, 200, String(rate));
  }
});

test('rebuilt: whatever the old split paid, later events conserve every cent and end at the cumulative carry', () => {
  let seed = 10900;
  const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const rate = [0, 0.1, 0.2, 0.25, 1][pick(5)];
    const commits = Array.from({ length: 1 + pick(4) }, () => 1 + pick(5_000));
    const lpsAt = (share: number) => commits.map((c, i) => ({ id: i + 1, commitment_amount: c, invested_amount: Math.floor(c * share) }));
    const then = lpsAt(0.5); const now = lpsAt(0.5 + pick(6) / 10);
    const lines: any[] = []; const receipts: any[] = [];
    for (let event = 1; event <= 1 + pick(3); event++) {
      // The old split: every event starts again from the whole contributed capital.
      const s = splitDistribution(1 + pick(900_000), rate, then);
      receipts.push({ event_id: event, proceeds_cents: s.proceeds_cents });
      for (const l of s.lines) lines.push({ lp_id: l.lp_id, amount_cents: l.amount_cents, distribution_type: s.distribution_type, event_id: event, status: 'paid' });
    }
    const past = rebuildHistory(lines, receipts, rate, now);
    assert.equal(past.refusal, null, `round ${round}`);
    let records: FundCarryRecords = { ...NO_CARRY_RECORDS, sequence: past.events.length, carry_rate: rate,
      carry_withheld_cents: sum(past.events.map((e) => e.carry_withheld_cents)),
      lps: now.map((lp) => {
        const mine = past.events.flatMap((e) => e.entries).filter((x) => x.lp_id === lp.id);
        return { lp_id: lp.id, contributed_cents: lp.invested_amount * 100, capital_returned_cents: sum(mine.map((x) => x.capital_returned_cents)),
          profit_cents: sum(mine.map((x) => x.profit_cents)), carry_cents: sum(mine.map((x) => x.carry_cents)) };
      }) };
    for (const proceeds of [1 + pick(50_000), 1 + pick(50_000), 1_000_000_000]) {
      const s = splitDistribution(proceeds, rate, now, records);
      assert.ok(s.carry_withheld_cents <= s.profit_cents, `round ${round}: carry stays inside the profit`);
      records = after(records, s);
      assert.equal(sum(s.lines.map((l) => l.amount_cents)) + s.carry_withheld_cents, proceeds, `round ${round}`);
      for (const e of s.entries) assert.equal(e.capital_returned_cents + e.profit_cents, e.line_cents + e.clawback_cents, `round ${round}: LP ${e.lp_id}`);
      for (const l of records.lps) for (const [key, cents] of Object.entries(l)) assert.ok(Number.isSafeInteger(cents) && cents >= 0, `round ${round}: LP ${l.lp_id} ${key} is ${cents}`);
      assert.equal(sum(records.lps.map((l) => l.capital_returned_cents)), s.cumulative.capital_returned_cents, `round ${round}: capital`);
      assert.equal(sum(records.lps.flatMap((l) => [l.capital_returned_cents, l.profit_cents, l.carry_cents])), s.cumulative.proceeds_cents, `round ${round}: proceeds`);
      // At 100% every later cent of profit is carry already, so nothing is left to make up an old shortfall.
      if (rate === 1) assert.ok(s.carry_withheld_cents === s.profit_cents || sum(records.lps.map((l) => l.carry_cents)) === s.cumulative.carry_supported_cents, `round ${round}: all profit withheld`);
      else if (proceeds === 1_000_000_000) assert.equal(sum(records.lps.map((l) => l.carry_cents)), s.cumulative.carry_supported_cents, `round ${round}: settled`);
    }
  }
});

test('#11213: the job fails when no LP can be paid or the fund is gone, and writes nothing; a redelivery of a paid event still completes', async () => {
  const w = world();
  await w.job(8, 20_000, 2);
  w.db.exec('UPDATE limited_partners SET commitment_amount = 0 WHERE fund_id = 2');
  const before = w.all();
  await assert.rejects(() => w.job(9, 20_000, 2), /nothing_to_distribute/);
  await assert.rejects(() => w.job(9, 20_000, 77), /fund 77 was not found/);
  await w.job(8, 20_000, 2);
  assert.equal(w.all(), before);
});
