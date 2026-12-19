/**
 * #10483 (D10483) — each thesis-fit criterion carries the date its source row
 * last changed (`source_updated_at`, the row's `updated_at`), and the dates
 * never move the score or the coverage.
 *
 * WHAT IS PINNED (computeThesisFit, with the clock fixed at 2026-12-15):
 *   - a project row last updated 26 months earlier gives that date on sector
 *     and stage; the deal row's date is on ticket; the markets' on region;
 *   - a source with no date gives null, never today;
 *   - the score, coverage and confidence are the same with and without dates.
 * Synthetic thesis and venture only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/thesis_fit_basis_date.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeThesisFit, rowDate, type Thesis } from '../src/services/thesisFit.ts';

const THESIS: Thesis = { sectors: ['Robotics'], stages: ['Seed'], regions: ['Europe'], excludedSectors: [], excludedStages: [], ticketMin: null, ticketMax: 500000 };
const FACTS = { sector: 'robotics', stage: 'seed', regions: ['Europe'], minimumCheck: 250000, currency: 'USD' };

test('#10483 each criterion carries its source row\'s date; a row with no date gives null, never today', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 15, 12) });
  try {
    const fit = computeThesisFit(THESIS, { ...FACTS, updatedAt: { project: '2024-10-15 08:30:00', deal: '2026-11-02T10:00:00Z', markets: null } });
    const at = Object.fromEntries(fit.criteria.map((c) => [c.key, c.source_updated_at]));
    assert.deepEqual(at, { sector: '2024-10-15', stage: '2024-10-15', region: null, ticket: '2026-11-02' });
    const none = computeThesisFit(THESIS, FACTS);
    assert.deepEqual(none.criteria.map((c) => c.source_updated_at), [null, null, null, null], 'no dates passed: null, never the request time');
  } finally { t.mock.timers.reset(); }
});

test('#10483 the score, coverage and confidence do not move when only dates change', () => {
  const pick = (f: any) => ({ score: f.score, coverage: f.coverage, confidence: f.confidence, states: f.criteria.map((c: any) => c.state) });
  const a = computeThesisFit(THESIS, FACTS);
  const b = computeThesisFit(THESIS, { ...FACTS, updatedAt: { project: '2020-01-01', deal: '2026-12-01', markets: '2019-05-05' } });
  assert.deepEqual(pick(b), pick(a));
  assert.equal(a.score, 100);
  assert.deepEqual(a.coverage, { recorded: 4, total: 4 });
});

test('#10483 rowDate: an ISO day from a stored timestamp, or null', () => {
  assert.equal(rowDate('2024-10-15 08:30:00'), '2024-10-15');
  assert.equal(rowDate('2026-11-02T10:00:00Z'), '2026-11-02');
  assert.equal(rowDate(''), null);
  assert.equal(rowDate(null), null);
  assert.equal(rowDate('not a date'), null);
});
