/**
 * #10466 (D10466) — an LP statement reconciles receipts as of its reporting
 * date. A receipt dated after the quarter end (with invested_amount updated to
 * today's total) leaves Q2's paid-in, unfunded and DPI as they were and shows in
 * Q3; a mismatch that exists on the reporting date still withholds them (D372).
 * Synthetic fund only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_report_later_receipt_10466.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';
import { statementFigures, type Line, type Period } from '../src/services/fundReportBuild.ts';

const baseline = readFileSync(new URL('../sql/schema_baseline.sql', import.meta.url), 'utf8');
const tables = ['users', 'vc_funds', 'limited_partners', 'portfolio_positions', 'legal_documents', 'fund_report_periods', 'activity_logs', 'user_company_links', 'capital_calls', 'fund_distributions', 'projects'];
const schema = tables.map((t) => stripForeignKeys(tableFromBaseline(baseline, t))).join('\n')
  + 'CREATE TABLE IF NOT EXISTS company_profiles (id INTEGER PRIMARY KEY, archived_at TEXT);'
  + ['312_fund_call_ledger.sql', '417_fund_position_valuations.sql', '418_fund_ledger.sql', '472_entity_bank_accounts.sql', '473_fund_management_fees.sql', '474_mercury_entity_connections.sql', '476_fund_report_drafts.sql', '483_mercury_not_ours.sql']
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

const pick = (s: any) => ({ paid_in: s.paid_in, unfunded: s.unfunded, dpi: s.ratios?.dpi ?? s.dpi });

test('#10466 a receipt after the quarter end leaves the quarter\'s paid-in, unfunded and DPI as they were', async () => {
  const { db, env } = world();
  receipt(db, 'r-1', 30000, '2026-05-10');
  db.exec(`INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, status, distributed_at) VALUES (10, 30, 6000, 'profit_share', 'paid', '2026-06-01 00:00:00');`);
  const q2 = await statementFigures(env, FUND, Q2, lpRow(db), 100000, SHARES);
  assert.deepEqual([q2.paid_in, q2.unfunded], [{ cents: 30000 }, { cents: 70000 }]);
  const dpiBefore = JSON.stringify(q2).match(/"dpi":(\{[^}]*\})/)![1];
  receipt(db, 'r-2', 20000, '2026-07-15');
  db.exec('UPDATE limited_partners SET invested_amount = 500 WHERE id = 30');
  const again = await statementFigures(env, FUND, Q2, lpRow(db), 100000, SHARES);
  assert.deepEqual([again.paid_in, again.unfunded], [{ cents: 30000 }, { cents: 70000 }]);
  assert.equal(JSON.stringify(again).match(/"dpi":(\{[^}]*\})/)![1], dpiBefore);
  assert.match(dpiBefore, /"value":0.2/);
  assert.deepEqual(again.ties, { ties: true, as_of: '2026-06-30', receipts_cents: 30000, recorded_invested_cents: 50000, later_receipts_cents: 20000 });
  const q3 = await statementFigures(env, FUND, Q3, lpRow(db), 100000, SHARES);
  assert.deepEqual([q3.paid_in, q3.contributed_in_quarter, q3.unfunded], [{ cents: 50000 }, { cents: 20000 }, { cents: 50000 }]);
});

test('#10466 a mismatch on the reporting date still withholds the figures with the D372 reason', async () => {
  const { db, env } = world();
  receipt(db, 'r-1', 30000, '2026-05-10');
  receipt(db, 'r-2', 20000, '2026-07-15');
  db.exec('UPDATE limited_partners SET invested_amount = 450 WHERE id = 30'); // 450 - 200 later = 250, not the 300 received by Q2's end
  const q2 = await statementFigures(env, FUND, Q2, lpRow(db), 100000, SHARES);
  const reason = 'Not recorded: receipts and the recorded invested amount do not tie';
  assert.deepEqual([q2.paid_in, q2.unfunded], [{ cents: null, reason }, { cents: null, reason }]);
  assert.equal(q2.ties.ties, false);
});
