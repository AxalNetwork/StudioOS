/**
 * #10466 (D10466) — a quarter's investment value is the positions held on its
 * last day. Rebuilding Q2 after a position is bought in August gives the same
 * value as before, and the same as readFundHistory's Q2; a position held on the
 * quarter end with no valuation by then still makes the value Not recorded.
 * Synthetic fund only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_report_holdings_cutoff_10466.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';
import { fundFigures, type Line, type Period } from '../src/services/fundReportBuild.ts';
import { readFundHistory } from '../src/services/fundPositionsHistory.ts';

const baseline = readFileSync(new URL('../sql/schema_baseline.sql', import.meta.url), 'utf8');
const tables = ['users', 'vc_funds', 'limited_partners', 'portfolio_positions', 'legal_documents', 'fund_report_periods', 'activity_logs', 'user_company_links', 'capital_calls', 'fund_distributions', 'projects'];
const schema = tables.map((t) => stripForeignKeys(tableFromBaseline(baseline, t))).join('\n')
  + 'CREATE TABLE IF NOT EXISTS company_profiles (id INTEGER PRIMARY KEY, archived_at TEXT);'
  + ['312_fund_call_ledger.sql', '417_fund_position_valuations.sql', '418_fund_ledger.sql', '472_entity_bank_accounts.sql', '473_fund_management_fees.sql', '474_mercury_entity_connections.sql', '476_fund_report_drafts.sql', '483_mercury_not_ours.sql', '202611152336_6238_capital_call_amendments.sql']
    .map((m) => readFileSync(new URL('../sql/migrations/' + m, import.meta.url), 'utf8')).join('\n');

const FUND = { id: 10, name: 'Invented Fund A' };
const Q2: Period = { label: 'Q2 2026', start: '2026-04-01', end: '2026-06-30' };
const Q3: Period = { label: 'Q3 2026', start: '2026-07-01', end: '2026-09-30' };

function world() {
  const { DB, db } = makeD1(schema);
  db.exec(`INSERT INTO users (id, name, email, role) VALUES (1, 'Invented Admin', 'admin@example.test', 'admin'), (3, 'Invented LP', 'lp@example.test', 'investor');
    INSERT INTO vc_funds (id, name, status) VALUES (10, 'Invented Fund A', 'investing');
    INSERT INTO limited_partners (id, fund_id, user_id, email, commitment_amount, invested_amount) VALUES (30, 10, 3, 'lp@example.test', 1000, 300);
    INSERT INTO fund_capital_calls (id, uid, fund_id, call_number, amount_cents, line_count, issued_by, created_at) VALUES (1, 'call-1', 10, 1, 30000, 1, 1, '2026-01-15 09:00:00');
    INSERT INTO capital_calls (id, limited_partner_id, amount, amount_cents, status, fund_call_id, created_at) VALUES (101, 30, 300, 30000, 'paid', 1, '2026-01-15 09:00:00');
    INSERT INTO portfolio_positions (id, uid, project_id, round_name, fund_id, invested_amount, position_date, created_at) VALUES (201, 'pos-201', 1, 'Seed', 10, 250, '2026-02-01', '2026-02-01 00:00:00');
    INSERT INTO fund_position_valuations (position_id, valuation_date, value_cents, source, recorded_by) VALUES (201, '2026-06-30', 50000, 'Invented mark', 1);`);
  return { db, env: { DB } as any };
}
const lpRow = (db: any) => ({ ...db.prepare('SELECT id, email AS name, commitment_amount, invested_amount, created_at FROM limited_partners WHERE id = 30').get(), admitted_on: '2026-01-10' });
const SHARES = { expenses: { cents: 0 }, management_fee: { cents: 0 }, investment_value: { cents: 50000 }, cash: { cents: 0 }, liabilities: { cents: 0 } } as Record<string, Line> as any;
const receipt = (db: any, uid: string, cents: number, on: string) => db.prepare(`INSERT INTO capital_call_receipts (uid, capital_call_id, limited_partner_id, fund_id, amount_cents, received_on, recorded_by) VALUES (?, 101, 30, 10, ?, ?, 1)`).run(uid, cents, on);

test('#10466 a position bought after the quarter end does not change the quarter\'s investment value', async () => {
  const { db, env } = world();
  const before = (await fundFigures(env, FUND, Q2)).investment_value;
  assert.deepEqual(before, { cents: 50000 });
  db.exec(`INSERT INTO portfolio_positions (id, uid, project_id, round_name, fund_id, invested_amount, position_date, created_at) VALUES (202, 'pos-202', 2, 'Seed', 10, 100, '2026-08-01', '2026-08-01 00:00:00');`);
  const after = (await fundFigures(env, FUND, Q2)).investment_value;
  assert.deepEqual(after, before, 'a later purchase belongs to a later quarter');
  const history = await readFundHistory(env, FUND, '2026-12-15');
  assert.equal(history.items.find((i: any) => i.quarter_end === '2026-06-30')!.nav_cents, after.cents, 'the report and the history agree');
});

test('#10466 a position held on the quarter end with no valuation by then is still Not recorded with its reason', async () => {
  const { db, env } = world();
  db.exec(`INSERT INTO portfolio_positions (id, uid, project_id, round_name, fund_id, invested_amount, position_date, created_at) VALUES (203, 'pos-203', 3, 'Seed', 10, 100, '2026-05-01', '2026-05-01 00:00:00');`);
  const v = (await fundFigures(env, FUND, Q2)).investment_value as { cents: null; reason: string };
  assert.equal(v.cents, null);
  assert.match(v.reason, /^Not recorded: Every attributed position needs a dated valuation/);
});
