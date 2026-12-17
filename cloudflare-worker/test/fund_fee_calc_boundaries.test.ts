/**
 * #10461 — the management-fee calculator at its boundaries (D709, D10461).
 *
 * Beside `fund_fee_calc_d709.test.ts`, which pins D709's worked examples, this
 * file pins the edges a wrong edit to `services/fundFeeCalc.ts` would cross:
 * unequal committed and invested segments, a last-day admission, a zero fee,
 * two LPs one cent apart, catch-up with an offset where the residual cent
 * decides, a prior carry above, at and below the period's base, several small
 * offsets rounded per receipt (today's rule, D10461), the fee digest's inputs,
 * and a bounded seeded sweep of invariants. Every figure is synthetic, and
 * every expected cent was worked out independently with exact fractions
 * (actual days inclusive over 365, half to even), not read from the calculator.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_fee_calc_boundaries.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateOffset, computePeriod, type FeeTerms, type FeeLpInput, type PeriodInputs } from '../src/services/fundFeeCalc.ts';
import { digestOf } from '../src/services/fundFees.ts';

const terms = (over: Partial<FeeTerms> = {}): FeeTerms => ({
  id: 1, annual_bps: 200, basis_after: 'net_invested', offset_bps: 10000,
  fee_start_date: '2026-11-16', investment_period_end: '2031-11-15', effective_from: '2026-11-16', ...over,
});
/** An LP by commitment in CENTS, so no fixture amount takes a float step on the way in. */
const lp = (id: number, cents: number, admitted: string, prior = true): FeeLpInput =>
  ({ id, commitment_amount: cents / 100, status: 'committed', admitted_on: admitted, admission_id: id * 10, has_prior_line: prior });
const period = (over: Partial<PeriodInputs>): PeriodInputs => ({
  quarter: '2027Q1', today: '2027-04-05', terms: [terms()], lps: [], netInvested: [], offsets: [], previous: null, ...over,
});
const ok = (inputs: PeriodInputs) => {
  const r = computePeriod(inputs);
  assert.deepEqual(r.refusals, []);
  return r;
};
const byId = (r: ReturnType<typeof computePeriod>) => Object.fromEntries(r.lines.map(l => [l.limited_partner_id, l]));

test('unequal segments: 10 committed and 82 invested days, each LP to the cent', () => {
  // 2031Q4 with the investment period ending 2031-10-10: 1-10 Oct committed, 11 Oct-31 Dec invested.
  // Net invested 2,500,000.00 of 4,000,000.00 committed. fee = 200 x (c x 10 + c x 0.625 x 82) / 3,650,000, half to even:
  //   LP 1 c = 123,456,789:  414,341 (days swapped: 596,990; boundary 11/81: 416,878; 9/83: 411,804)
  //   LP 2 c = 276,543,211:  928,124 (days swapped: 1,337,257; 11/81: 933,807; 9/83: 922,442)
  const r = ok(period({
    quarter: '2031Q4', today: '2031-10-01', terms: [terms({ investment_period_end: '2031-10-10' })],
    lps: [lp(1, 123_456_789, '2026-11-16'), lp(2, 276_543_211, '2026-11-16')],
    netInvested: [{ id: 5, as_of: '2031-10-11', net_invested_cents: 250_000_000 }],
  }));
  const l = byId(r);
  assert.deepEqual([l[1].committed_days, l[1].invested_days], [10, 82]);
  assert.deepEqual([l[1].invested_share_cents, l[1].gross_fee_cents], [77_160_493, 414_341]);
  assert.deepEqual([l[2].invested_share_cents, l[2].gross_fee_cents], [172_839_507, 928_124]);
  assert.equal(r.totals.gross_cents, 1_342_465);
});

test('a last-day admission is billed, the next day is not; a fee of zero; two LPs one cent apart', () => {
  // 2027Q1, 90 days, committed basis: fee = c x 200 x 90 / 3,650,000.
  //   c = 100,000,165 -> 493,151.0 (exact 493,151.0...) ; c = 100,000,166 -> 493,152 ; c = 1 -> 0
  const r = ok(period({
    lps: [lp(1, 100_000_165, '2027-03-31'), lp(2, 100_000_166, '2026-11-16'), lp(3, 1, '2026-11-16'), lp(4, 50_000_000, '2027-04-01')],
  }));
  assert.deepEqual(r.lines.map(x => [x.limited_partner_id, x.committed_days, x.gross_fee_cents, x.net_fee_cents]),
    [[1, 90, 493_151, 493_151], [2, 90, 493_152, 493_152], [3, 90, 0, 0]]);
  assert.deepEqual(r.inputs.admission_ids, [10, 20, 30]);
  // Today before the last day: the cutoff is today, so the last-day admission waits.
  const early = ok(period({ today: '2027-03-30', lps: [lp(1, 100_000_165, '2027-03-31'), lp(2, 100_000_166, '2026-11-16')] }));
  assert.deepEqual(early.lines.map(x => x.limited_partner_id), [2]);
});

test('catch-up and an offset on the same line; the residual cent goes to the largest line', () => {
  // 2027Q2, 91 days. LP 1 (250,000.00, admitted 2027-02-10, never billed) owes 124,658 + catch-up 186,301 (136 days)
  // = base 310,959. LP 2 (250,000.00, billed before) 124,658. LP 3 (1,000,000.00) 498,630. Base 934,247.
  // One offset of 3,333.33 at 100%: pool 333,333. Floors: 110,948 / 44,477 / 177,907 = 333,332; residual 1 -> LP 3.
  const r = ok(period({
    quarter: '2027Q2', today: '2027-06-30',
    lps: [lp(1, 25_000_000, '2027-02-10', false), lp(2, 25_000_000, '2026-11-16'), lp(3, 100_000_000, '2026-11-16')],
    offsets: [{ id: 9, amount_cents: 333_333, received_on: '2027-03-01' }],
  }));
  const l = byId(r);
  assert.deepEqual([l[1].gross_fee_cents, l[1].catch_up_days, l[1].catch_up_cents, l[1].offset_cents, l[1].net_fee_cents],
    [124_658, 136, 186_301, 110_948, 200_011]);
  assert.deepEqual([l[2].offset_cents, l[2].net_fee_cents], [44_477, 80_181]);
  assert.deepEqual([l[3].offset_cents, l[3].net_fee_cents], [177_908, 320_722]);
  assert.deepEqual([r.totals.offset_pool_cents, r.totals.applied_cents, r.totals.carried_cents], [333_333, 333_333, 0]);
  // The allocator alone: equal bases tie on size, so the residual goes to the lowest id.
  assert.deepEqual([...allocateOffset(5, [{ id: 7, base: 10 }, { id: 3, base: 10 }]).entries()], [[7, 2], [3, 3]]);
});

test('a prior carry larger than, equal to and smaller than the base', () => {
  const base = 934_247; // the three lines above, no new offsets
  const run = (carried: number) => ok(period({
    quarter: '2027Q2', today: '2027-06-30',
    lps: [lp(1, 25_000_000, '2027-02-10', false), lp(2, 25_000_000, '2026-11-16'), lp(3, 100_000_000, '2026-11-16')],
    previous: { id: 77, carried_cents: carried },
  }));
  const larger = run(1_000_000);
  assert.deepEqual([larger.totals.offset_pool_cents, larger.totals.applied_cents, larger.totals.carried_cents, larger.totals.net_cents],
    [1_000_000, base, 65_753, 0]);
  const equal = run(base);
  assert.deepEqual([equal.totals.applied_cents, equal.totals.carried_cents, equal.totals.net_cents], [base, 0, 0]);
  const smaller = run(1);
  assert.deepEqual([smaller.totals.applied_cents, smaller.totals.carried_cents, smaller.totals.net_cents], [1, 0, base - 1]);
  assert.deepEqual(smaller.lines.map(x => x.offset_cents), [0, 0, 1], 'one cent: every floor is 0, the residual goes to the largest line');
});

test('several small offsets are rounded per receipt, half to even, then summed (D10461, as built)', () => {
  // offset_bps 5000. Receipts 1, 1, 1 and 3 cents: per receipt 0.5 -> 0, 0.5 -> 0, 0.5 -> 0, 1.5 -> 2 = 2.
  // In aggregate it would be 6 x 0.5 = 3; half up per receipt 1+1+1+2 = 5; floor per receipt 0+0+0+1 = 1.
  const r = ok(period({
    terms: [terms({ offset_bps: 5000 })], lps: [lp(1, 100_000_000, '2026-11-16')],
    offsets: [1, 1, 1, 3].map((amount_cents, i) => ({ id: i + 1, amount_cents, received_on: '2026-12-01' })),
  }));
  assert.deepEqual([r.totals.offset_pool_cents, r.totals.applied_cents, r.totals.carried_cents], [2, 2, 0]);
  assert.deepEqual(r.inputs.offset_ids, [1, 2, 3, 4]);
  // A receipt on the window's first day is not counted yet.
  const later = ok(period({ terms: [terms({ offset_bps: 5000 })], lps: [lp(1, 100_000_000, '2026-11-16')],
    offsets: [{ id: 1, amount_cents: 3, received_on: '2027-01-01' }] }));
  assert.deepEqual([later.totals.offset_pool_cents, later.inputs.offset_ids], [0, []]);
});

test('the fee digest: the same inputs give the same digest; each input changes it', async () => {
  const base: PeriodInputs = period({
    quarter: '2031Q4', today: '2031-10-01', terms: [terms({ investment_period_end: '2031-10-10' })],
    lps: [lp(1, 123_456_789, '2026-11-16'), lp(2, 276_543_211, '2026-11-16')],
    netInvested: [{ id: 5, as_of: '2031-10-11', net_invested_cents: 250_000_000 }],
    offsets: [{ id: 9, amount_cents: 1_000, received_on: '2031-09-01' }],
    previous: { id: 77, carried_cents: 0 },
  });
  const d = (inputs: PeriodInputs) => digestOf(ok(inputs));
  const ref = await d(base);
  assert.equal(await d(structuredClone(base)), ref, 'the same inputs give the same digest');
  const variants: Array<[string, PeriodInputs]> = [
    ['terms version', { ...base, terms: [terms({ id: 2, investment_period_end: '2031-10-10' })] }],
    ['an admission', { ...base, lps: [{ ...base.lps[0], admission_id: 11 }, base.lps[1]] }],
    ['the net invested record', { ...base, netInvested: [{ id: 6, as_of: '2031-10-11', net_invested_cents: 250_000_000 }] }],
    ['the net invested amount', { ...base, netInvested: [{ id: 5, as_of: '2031-10-11', net_invested_cents: 250_000_001 }] }],
    ['an offset', { ...base, offsets: [{ id: 10, amount_cents: 1_000, received_on: '2031-09-01' }] }],
    ['an offset amount', { ...base, offsets: [{ id: 9, amount_cents: 1_001, received_on: '2031-09-01' }] }],
    ['the previous period', { ...base, previous: { id: 78, carried_cents: 0 } }],
    ['the previous carry', { ...base, previous: { id: 77, carried_cents: 1 } }],
  ];
  for (const [name, inputs] of variants) assert.notEqual(await d(inputs), ref, `${name} changes the digest`);
});

test('a bounded seeded sweep: lines sum to applied, no offset passes its base, net is never negative, applied + carried = pool', () => {
  let seed = 10461;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let run = 0; run < 300; run++) {
    const lps = Array.from({ length: 1 + rand(5) }, (_, i) => lp(i + 1, 1 + rand(500_000_000), rand(3) ? '2026-11-16' : '2027-02-10', rand(2) === 0));
    const offsets = Array.from({ length: rand(5) }, (_, i) => ({ id: i + 1, amount_cents: 1 + rand(3_000_000), received_on: '2027-03-01' }));
    const r = ok(period({ quarter: '2027Q2', today: '2027-06-30', terms: [terms({ offset_bps: 1 + rand(10000) })], lps, offsets,
      previous: rand(2) ? { id: 1, carried_cents: rand(2_000_000) } : null }));
    const applied = r.lines.reduce((s, l) => s + l.offset_cents, 0);
    assert.equal(applied, r.totals.applied_cents, `run ${run}: lines sum to the amount applied`);
    for (const l of r.lines) {
      assert.ok(l.offset_cents >= 0 && l.offset_cents <= l.gross_fee_cents + l.catch_up_cents, `run ${run}: offset within base`);
      assert.ok(l.net_fee_cents >= 0, `run ${run}: net never negative`);
    }
    assert.equal(r.totals.applied_cents + r.totals.carried_cents, r.totals.offset_pool_cents, `run ${run}: applied + carried = pool`);
    assert.ok(r.totals.carried_cents === 0 || r.totals.applied_cents === r.totals.gross_cents + r.totals.catch_up_cents,
      `run ${run}: a carry exists only when the base is used up`);
  }
});
