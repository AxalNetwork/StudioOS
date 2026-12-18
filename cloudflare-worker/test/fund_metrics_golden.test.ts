/**
 * #10455 — golden fund metrics. Runs the one invented fund in
 * `_fund_metrics_golden_fixture.ts` through both of today's readers and holds
 * every headline figure to an exact integer: DPI, RVPI, TVPI, MOIC and gross
 * XIRR, at baseline and with the ending NAV down 1%, 5% and 10%.
 *
 *   - `computeFundMetrics` (services/portfolioMetrics.ts) takes dollars; the
 *     NAV is the sum of `rollUpPosition` carrying values, so an unmarked
 *     position is carried at cost by the reader itself.
 *   - `calculatePerformance` (services/fundPerformance.ts) takes the same
 *     amounts as integer cents.
 *   - The two `xirr` functions must agree, in basis points, on the fund's flows.
 *
 * Guarantees: a changed rounding step, day count, paid-in denominator or
 * cost-for-unmarked rule changes at least one integer below. Pure functions,
 * no D1 and no clock.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings \
 *     --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_metrics_golden.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFundMetrics, rollUpPosition, xirr as xirrDollars, type CashFlow } from '../src/services/portfolioMetrics.ts';
import { calculatePerformance, xirr as xirrCents } from '../src/services/fundPerformance.ts';
import {
  AS_OF, BASELINE_NAV_CENTS, CONTRIBUTIONS, DISTRIBUTIONS, GOLDEN_CASES, POSITIONS, SHOCKS,
  roundHalfAway, toCents,
} from './_fund_metrics_golden_fixture.ts';

/** A multiple or a rate, as integer basis points (half away from zero). */
const bps = (x: number | null) => (x === null ? null : roundHalfAway(x * 10000));

const flowsDollars = (): CashFlow[] => [
  ...CONTRIBUTIONS.map(c => ({ date: c.date, amount: toCents(c.amount) / 100, kind: 'contribution' as const })),
  ...DISTRIBUTIONS.map(d => ({ date: d.date, amount: toCents(d.amount) / 100, kind: 'distribution' as const })),
];

/** NAV in cents through the reader's own rollup: no mark carries at cost. */
function rolledNavCents(): number {
  return POSITIONS.reduce((sum, p) => {
    const r = rollUpPosition(toCents(p.cost) / 100, p.mark === null ? null : toCents(p.mark) / 100);
    return sum + Math.round(r.fmv * 100);
  }, 0);
}

test('the fixture is what its header says: six invented companies, whole cents, one unmarked, one written down, one exited', () => {
  assert.equal(POSITIONS.length, 6);
  assert.equal(POSITIONS.filter(p => p.mark === null).length, 1);
  assert.ok(POSITIONS.some(p => p.mark !== null && toCents(p.mark) < toCents(p.cost) && toCents(p.mark) > 0));
  assert.ok(POSITIONS.some(p => p.mark === '0.00'));
  assert.equal(rolledNavCents(), BASELINE_NAV_CENTS);
  for (const c of GOLDEN_CASES) {
    assert.equal(c.navCents, roundHalfAway(BASELINE_NAV_CENTS * (1 - SHOCKS[c.label])), `${c.label}: shocked NAV`);
  }
});

for (const c of GOLDEN_CASES) {
  test(`computeFundMetrics, dollars — ${c.label}`, () => {
    const navDollars = (c.label === 'baseline' ? rolledNavCents() : c.navCents) / 100;
    const m = computeFundMetrics(flowsDollars(), navDollars, AS_OF);
    assert.equal(m.basis, 'gross');
    assert.equal(Math.round(m.paid_in * 100), 150_000_000);
    assert.equal(Math.round(m.distributed * 100), 45_000_000);
    assert.equal(Math.round(m.nav * 100), c.navCents);
    assert.deepEqual(
      { dpi: bps(m.dpi), rvpi: bps(m.rvpi), tvpi: bps(m.tvpi), moic: bps(m.moic), xirr: bps(m.irr) },
      { dpi: c.dpiBps, rvpi: c.rvpiBps, tvpi: c.tvpiBps, moic: c.moicBps, xirr: c.xirrBps },
    );
    for (const k of ['dpi', 'rvpi', 'tvpi', 'moic', 'irr'] as const) assert.equal(m.returns[k].state, 'computed', k);
  });

  test(`calculatePerformance, integer cents — ${c.label}`, () => {
    // Carrying values as the reader receives them: the rolled-up values for the
    // baseline, and the shocked total on one synthetic valuation row otherwise.
    const marks = c.label === 'baseline'
      ? POSITIONS.map((p, i) => ({ id: i + 1, value_cents: Math.round(rollUpPosition(toCents(p.cost) / 100, p.mark === null ? null : toCents(p.mark) / 100).fmv * 100), valuation_date: AS_OF }))
      : [{ id: 1, value_cents: c.navCents, valuation_date: AS_OF }];
    const r = calculatePerformance(
      marks,
      CONTRIBUTIONS.map(f => ({ amount_cents: toCents(f.amount), date: f.date })),
      DISTRIBUTIONS.map(f => ({ amount_cents: toCents(f.amount), date: f.date })),
      AS_OF,
    );
    assert.deepEqual(r.unavailable, {});
    assert.equal(r.nav_cents, c.navCents);
    assert.equal(r.paid_in_cents, 150_000_000);
    assert.equal(r.distributed_cents, 45_000_000);
    assert.deepEqual(
      { dpi: bps(r.dpi), rvpi: bps(r.rvpi), tvpi: bps(r.tvpi), xirr: bps(r.irr) },
      { dpi: c.dpiBps, rvpi: c.rvpiBps, tvpi: c.tvpiBps, xirr: c.xirrBps },
    );
  });

  test(`the two xirr functions agree in basis points — ${c.label}`, () => {
    const dollars = [
      ...CONTRIBUTIONS.map(f => ({ date: f.date, amount: -toCents(f.amount) / 100 })),
      ...DISTRIBUTIONS.map(f => ({ date: f.date, amount: toCents(f.amount) / 100 })),
      { date: AS_OF, amount: c.navCents / 100 },
    ];
    const cents = dollars.map(f => ({ date: f.date, amount_cents: Math.round(f.amount * 100) }));
    assert.equal(bps(xirrDollars(dollars)), bps(xirrCents(cents)));
    assert.equal(bps(xirrCents(cents)), c.xirrBps);
  });
}

test('shocks: DPI unchanged, RVPI and TVPI as pinned, XIRR lower at each step', () => {
  const runs = GOLDEN_CASES.map(c => computeFundMetrics(flowsDollars(), c.navCents / 100, AS_OF));
  for (const m of runs) assert.equal(bps(m.dpi), 3000);
  for (let i = 1; i < runs.length; i++) {
    assert.ok(runs[i].irr! < runs[i - 1].irr!, `${GOLDEN_CASES[i].label}: XIRR is lower than ${GOLDEN_CASES[i - 1].label}`);
    assert.ok(runs[i].rvpi! < runs[i - 1].rvpi!);
    assert.ok(runs[i].tvpi! < runs[i - 1].tvpi!);
  }
});
