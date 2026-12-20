/**
 * #10478 (D10478) — one default runway rule across Raise, Grow and the
 * investor report, with the date of each input.
 *
 * WHAT IS PINNED:
 *   - the same dated cash and burn rows give the same months, input dates and
 *     rule name from the report read (assembleReport), the Grow read (kpiRows)
 *     and the shared function (runwayOf);
 *   - cash and burn from different days return both dates and the differs
 *     flag, and the figure is dated by the older input;
 *   - the bank's three-month average (Raise's `runwayFact`, and the report's
 *     Mercury fallback) comes back under its own rule name;
 *   - burn of zero or less is "does not apply", never 0 or Infinity;
 *   - a source scan: none of the three files divides cash by burn itself.
 * Synthetic venture only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/runway_one_rule.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { assembleReport } from '../src/services/reportFigures.ts';
import { kpiRows } from '../src/services/growKpis.ts';
import { runwayFact } from '../src/services/mercury/raiseFeeds.ts';
import { bankBurnAsOf, runwayOf } from '../src/services/saasMetrics.ts';

const Q = { start: '2026-07-01', end: '2026-09-30' };
const TODAY = '2026-10-15';
const NOW = Date.parse(`${TODAY}T12:00:00Z`);

type Row = { day: string; cash?: number; burn?: number };
function world(rows: Row[], mercury: Array<[string, number | null, number | null, string]> = []) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p7', 'Invented Venture', 70);`);
  const ins = db.prepare(`INSERT INTO project_metrics (project_id, snapshot_date, source, cash_balance, net_burn) VALUES (7, ?, 'manual', ?, ?)`);
  for (const r of rows) ins.run(r.day, r.cash ?? null, r.burn ?? null);
  const fact = db.prepare(`INSERT INTO mercury_grow_facts (integration_id, project_id, module, kind, period, amount_cents, value, as_of)
    VALUES (1, 7, 'durable_company_building', ?, 'current', ?, ?, ?)`);
  for (const m of mercury) fact.run(...m);
  return { DB: d1Over(db) } as any;
}
const reportRunway = async (env: any) => (await assembleReport(env, 7, Q, TODAY)).figures.find((f) => f.key === 'runway')!;
const growRunway = async (env: any) => (await kpiRows(env, 7, NOW)).find((k) => k.id === 'runway')!;

test('#10478 one snapshot: the report, Grow and the shared function give the same months, dates and rule', async () => {
  const env = world([{ day: '2026-09-30', cash: 300000, burn: 25000 }]);
  const shared = runwayOf({ value: 300000, as_of: '2026-09-30' }, { value: 25000, as_of: '2026-09-30' });
  assert.deepEqual([shared.months, shared.cash_as_of, shared.burn_as_of, shared.rule, shared.differs_from_latest_snapshot],
    [12, '2026-09-30', '2026-09-30', 'latest_cash_over_latest_burn', false]);
  const rep = await reportRunway(env);
  const grow = await growRunway(env);
  const want = { rule: shared.rule, cash_as_of: shared.cash_as_of, burn_as_of: shared.burn_as_of, differs_from_latest_snapshot: false, dates: shared.dates };
  assert.deepEqual([rep.value, rep.as_of, rep.runway], [12, '2026-09-30', want]);
  assert.deepEqual([grow.value, grow.as_of, grow.runway], [12, '2026-09-30', want]);
  assert.equal(shared.dates, 'Runway uses cash and burn as of 2026-09-30.');
});

test('#10478 cash and burn from different days: both dates, the differs flag, dated by the older input, in every read', async () => {
  const env = world([{ day: '2026-08-31', burn: 40000 }, { day: '2026-09-30', cash: 250000 }]);
  const shared = runwayOf({ value: 250000, as_of: '2026-09-30' }, { value: 40000, as_of: '2026-08-31' });
  assert.deepEqual([shared.months, shared.as_of, shared.differs_from_latest_snapshot], [6.3, '2026-08-31', true], '250,000 / 40,000 is 6.25, one decimal');
  assert.equal(shared.dates, 'Runway uses cash as of 2026-09-30 and burn as of 2026-08-31.');
  const rep = await reportRunway(env);
  const grow = await growRunway(env);
  for (const [name, value, asOf, basis] of [['report', rep.value, rep.as_of, rep.runway], ['grow', grow.value, grow.as_of, grow.runway]] as const) {
    assert.equal(value, 6.3, `${name} months`);
    assert.equal(asOf, '2026-08-31', `${name} is as of the older input`);
    assert.deepEqual(basis, { rule: 'latest_cash_over_latest_burn', cash_as_of: '2026-09-30', burn_as_of: '2026-08-31', differs_from_latest_snapshot: true, dates: shared.dates }, name);
  }
  assert.equal(grow.source, 'Derived from cash (2026-09-30) and burn (2026-08-31)', 'Grow\'s source line names both dates');
});

test('#10478 burn of zero or less does not apply: no months, never 0, in every read', async () => {
  const shared = runwayOf({ value: 300000, as_of: '2026-09-30' }, { value: 0, as_of: '2026-09-30' });
  assert.deepEqual([shared.months, shared.reason], [null, 'not_burning']);
  assert.equal(runwayOf({ value: null, as_of: null }, { value: 5, as_of: '2026-09-30' }).reason, 'needs_cash');
  assert.equal(runwayOf({ value: 5, as_of: '2026-09-30' }, { value: null, as_of: null }).reason, 'needs_burn');
  const env = world([{ day: '2026-09-30', cash: 300000, burn: -1000 }]);
  const rep = await reportRunway(env);
  assert.equal(rep.value, null);
  assert.match(rep.reason!, /^Not recorded: burn is zero or negative/);
  const grow = await growRunway(env);
  assert.deepEqual([grow.value, grow.reason], [null, 'Not recorded: burn is zero or negative']);
});

test('#10478 the bank three-month average comes back under its own rule name, from Raise and from the report', async () => {
  const months = ['2026-07', '2026-08', '2026-09'].map((month) => ({ month, incoming_cents: 0, outgoing_cents: 100000, cashflow_cents: -100000 }));
  const r = runwayFact(610000, months, TODAY);
  assert.deepEqual([r.months, r.rule, r.cash_as_of, r.burn_as_of, r.differs_from_latest_snapshot],
    [6.1, 'bank_three_month_average', TODAY, '2026-09-30', true]);
  assert.equal(r.months, runwayOf({ value: 610000, as_of: TODAY }, { value: 100000, as_of: '2026-09-30' }, 'bank_three_month_average').months);
  assert.equal(bankBurnAsOf('2026-03-02'), '2026-02-28');

  // No typed cash in the period: the report reads Mercury's stored facts through the same function, as the variant.
  const env = world([], [['cash', 610000, null, '2026-09-20'], ['runway', 100000, 6.1, '2026-09-20']]);
  const rep = await reportRunway(env);
  assert.deepEqual([rep.value, rep.as_of, rep.team_only], [6.1, '2026-08-31', true]);
  assert.deepEqual(rep.runway, { rule: 'bank_three_month_average', cash_as_of: '2026-09-20', burn_as_of: '2026-08-31', differs_from_latest_snapshot: true,
    dates: 'Runway uses cash as of 2026-09-20 and burn (the average of the last 3 full months) as of 2026-08-31.' });
});

test('#10478 source scan: none of the three readers divides cash by burn outside the shared function', () => {
  const files = ['reportFigures.ts', 'growKpis.ts', 'mercury/raiseFeeds.ts'];
  const divides = /cash[\w.!?\]\[)]*\s*\/\s*\(?\s*[\w.!?]*burn/i;
  for (const f of files) {
    const src = readFileSync(new URL(`../src/services/${f}`, import.meta.url), 'utf8');
    const hits = src.split('\n').filter((l) => divides.test(l));
    assert.deepEqual(hits, [], `${f} divides cash by burn itself`);
    assert.match(src, /runwayOf\(/, `${f} calls the shared runway read`);
  }
});
