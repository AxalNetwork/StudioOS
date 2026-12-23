/**
 * #10462 (D10462) — fund performance applies a withdrawn capital call from its
 * effective date, and tells capital received apart from capital called.
 *
 * Real SQLite with the production stores: the baseline tables and migrations
 * 312 (call ledger and receipts), 417 (position valuations) and 202611152336
 * (call amendments). The call is withdrawn through `withdrawFundCall` itself.
 *
 * WHAT IS PINNED
 *   - Today's read leaves the withdrawn call out of capital called, DPI, RVPI,
 *     TVPI and the IRR flows.
 *   - A point-in-time read dated before the withdrawal still counts it; from
 *     the withdrawal day it does not.
 *   - `readFundHistory` shows the quarter before the withdrawal with the call
 *     and the quarter after without it, with no formula of its own.
 *   - The header row and `applyAmendments` keep the amount as issued.
 *   - `received_cents` is the receipts on or before the date, apart from called;
 *     none yet is null with `received_unavailable`, never 0.
 *   - A fund whose only call is withdrawn reads called as unavailable with the
 *     withdrawal reason, never 0 and never a ratio.
 *
 * Synthetic amounts only. The withdrawal is dated 2025-08-20 so that a quarter
 * ends on each side of it: `withdrawFundCall` stamps `datetime('now')`, and the
 * fixture moves that stamp after the write. That needs the amendments' no-update
 * trigger dropped, in this in-memory database only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_performance_withdrawn_call_10462.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { d1Over } from './_d1_sqlite.mjs';
import { tableFromBaseline } from './_baseline.mjs';
import { freshDb, SUPER } from './_mercury_fixture.ts';
import { calculatePerformance, readFundPerformance, WITHDRAWN_ONLY } from '../src/services/fundPerformance.ts';
import { readFundHistory } from '../src/services/fundPositionsHistory.ts';
import { applyAmendments, correctFundCall, withdrawFundCall } from '../src/services/fundCallLedger.ts';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const BASELINE = read('cloudflare-worker/sql/schema_baseline.sql');
const noFks = (sql: string) => sql.replace(/\s+REFERENCES\s+\w+\s*\([^)]*\)/gi, '');

// A fixed day after every invented date here, so no case reads the real clock (check-test-clock).
const TODAY = '2025-12-31';
const WITHDRAWN_ON = '2025-08-20';
const CALL_1 = 10_000_000; // 100,000.00, issued 2025-01-15, partly received
const CALL_2 = 5_000_000;  //  50,000.00, issued 2025-04-10, withdrawn 2025-08-20
const RECEIVED = 4_000_000; // received 2025-02-01 against call 1
const NAV = 12_000_000;
const DISTRIBUTED = 1_000_000; // paid 2025-06-01

async function fixture() {
  const db = freshDb();
  for (const t of ['portfolio_positions', 'fund_distributions']) db.exec(noFks(tableFromBaseline(BASELINE, t)));
  db.exec(noFks(read('cloudflare-worker/sql/migrations/417_fund_position_valuations.sql')));
  db.exec(read('cloudflare-worker/sql/migrations/202611152336_6238_capital_call_amendments.sql'));
  db.exec(`
INSERT INTO vc_funds (id, name, vintage_year, status) VALUES (1, 'Invented Fund I', 2025, 'active'), (2, 'Invented Fund II', 2025, 'active');
INSERT INTO limited_partners (id, fund_id, name, email, commitment_amount, invested_amount, status) VALUES
  (10, 1, 'LP One', 'one@example.test', 300000, 0, 'active'),
  (20, 2, 'LP Two', 'two@example.test', 100000, 0, 'active');
INSERT INTO fund_capital_calls (id, uid, fund_id, call_number, amount_cents, line_count, issued_by, created_at) VALUES
  (1, 'call-1', 1, 1, ${CALL_1}, 1, ${SUPER}, '2025-01-15 09:00:00'),
  (2, 'call-2', 1, 2, ${CALL_2}, 1, ${SUPER}, '2025-04-10 09:00:00'),
  (3, 'call-3', 2, 1, 2500000, 1, ${SUPER}, '2025-03-01 09:00:00');
INSERT INTO capital_calls (id, limited_partner_id, amount, amount_cents, status, fund_call_id, created_at) VALUES
  (101, 10, ${CALL_1 / 100}, ${CALL_1}, 'pending', 1, '2025-01-15 09:00:00'),
  (102, 10, ${CALL_2 / 100}, ${CALL_2}, 'pending', 2, '2025-04-10 09:00:00'),
  (103, 20, 25000, 2500000, 'pending', 3, '2025-03-01 09:00:00');
INSERT INTO capital_call_receipts (uid, capital_call_id, limited_partner_id, fund_id, amount_cents, received_on, recorded_by)
  VALUES ('r-1', 101, 10, 1, ${RECEIVED}, '2025-02-01', ${SUPER});
INSERT INTO portfolio_positions (id, uid, fund_id, project_id, round_name, invested_amount, position_date, created_at)
  VALUES (201, 'pos-201', 1, 1, 'Seed', 90000, '2025-02-01', '2025-02-01 00:00:00');
INSERT INTO fund_position_valuations (position_id, valuation_date, value_cents, source, recorded_by)
  VALUES (201, '2025-03-31', ${NAV}, 'Invented mark', ${SUPER});
INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, status, distributed_at)
  VALUES (1, 10, ${DISTRIBUTED}, 'profit_share', 'paid', '2025-06-01 00:00:00');
`);
  const env = { DB: d1Over(db) } as any;
  for (const [fundId, callId] of [[1, 2], [2, 3]]) {
    const out = await withdrawFundCall(env, { fundId, callId, reason: 'Invented: the deal did not close.', recordedBy: SUPER });
    assert.equal((out as any).kind, 'recorded', JSON.stringify(out));
  }
  // A correction is an amendment too, but not a withdrawal: call 1 stays called.
  const corrected = await correctFundCall(env, { fundId: 1, callId: 1, field: 'purpose', value: 'Invented: follow-on reserve', reason: null, recordedBy: SUPER });
  assert.equal((corrected as any).kind, 'recorded', JSON.stringify(corrected));
  db.exec(`DROP TRIGGER fund_capital_call_amendments_block_update;
    UPDATE fund_capital_call_amendments SET created_at = '${WITHDRAWN_ON} 10:00:00' WHERE kind = 'withdrawn';`);
  return { db, env };
}

const FUND_1 = { id: 1, name: 'Invented Fund I', vintage_year: 2025, status: 'active' };
const FUND_2 = { id: 2, name: 'Invented Fund II', vintage_year: 2025, status: 'active' };

test('#10462 today: the withdrawn call is out of called, DPI, RVPI, TVPI and the IRR flows', async () => {
  const { env } = await fixture();
  const p = await readFundPerformance(env, FUND_1, TODAY);
  assert.equal(p.paid_in_cents, CALL_1, 'only the call still standing is capital called');
  assert.equal(p.withdrawn_call_count, 1);
  assert.equal(p.dpi, DISTRIBUTED / CALL_1);
  assert.equal(p.rvpi, NAV / CALL_1);
  assert.equal(p.tvpi, (NAV + DISTRIBUTED) / CALL_1);
  const expected = calculatePerformance([{ id: 201, value_cents: NAV, valuation_date: '2025-03-31' }],
    [{ amount_cents: CALL_1, date: '2025-01-15' }], [{ amount_cents: DISTRIBUTED, date: '2025-06-01' }], TODAY);
  assert.equal(p.irr, expected.irr, 'the IRR flows hold call 1 only');
});

test('#10462 point in time: before the withdrawal the call counts; from its day it does not', async () => {
  const { env } = await fixture();
  const before = await readFundPerformance(env, FUND_1, '2025-08-19', { pointInTime: true });
  assert.equal(before.paid_in_cents, CALL_1 + CALL_2);
  assert.equal(before.withdrawn_call_count, 0);
  assert.equal(before.dpi, DISTRIBUTED / (CALL_1 + CALL_2));
  const on = await readFundPerformance(env, FUND_1, WITHDRAWN_ON, { pointInTime: true });
  assert.equal(on.paid_in_cents, CALL_1);
  assert.equal(on.withdrawn_call_count, 1);
});

test('#10462 history: the quarter before the withdrawal has the call, the quarter after does not', async () => {
  const { env } = await fixture();
  const h = await readFundHistory(env, FUND_1, TODAY);
  const q = (end: string) => h.items.find((i: any) => i.quarter_end === end)!;
  assert.equal(q('2025-06-30').paid_in_cents, CALL_1 + CALL_2);
  assert.equal(q('2025-09-30').paid_in_cents, CALL_1);
  assert.equal(q('2025-03-31').paid_in_cents, CALL_1, 'call 2 was issued on 2025-04-10, so it is not yet called at Q1');
});

test('#10462 the issued record is kept: header amount and applyAmendments', async () => {
  const { db } = await fixture();
  const header: any = db.prepare('SELECT amount_cents FROM fund_capital_calls WHERE id = 2').get();
  assert.equal(header.amount_cents, CALL_2, 'the header is never rewritten');
  const rows = db.prepare('SELECT * FROM fund_capital_call_amendments WHERE fund_call_id = 2').all();
  const lines = db.prepare('SELECT id FROM capital_calls WHERE fund_call_id = 2').all();
  const [call] = applyAmendments([{ id: 2, purpose: null, due_date: null, lines }], rows as any[]);
  assert.equal(call.withdrawn, true);
  assert.equal((call.lines as any[])[0].issued_owed_cents, CALL_2);
});

test('#10462 received is the receipts by the date, apart from called; none yet is null with its reason', async () => {
  const { env } = await fixture();
  const today = await readFundPerformance(env, FUND_1, TODAY);
  assert.equal(today.received_cents, RECEIVED);
  assert.equal(today.received_unavailable, null);
  assert.notEqual(today.received_cents, today.paid_in_cents);
  const early = await readFundPerformance(env, FUND_1, '2025-01-31', { pointInTime: true });
  assert.equal(early.received_cents, null, 'no receipt yet is not 0');
  assert.match(early.received_unavailable!, /No capital received/);
  assert.equal(early.unavailable.received_cents, undefined, 'received is not one of the headline figures');
});

test('#10462 a fund whose only call is withdrawn: called is unavailable with the reason, never 0 or a ratio', async () => {
  const { env } = await fixture();
  const p = await readFundPerformance(env, FUND_2, TODAY);
  assert.equal(p.paid_in_cents, null);
  assert.equal(p.unavailable.paid_in_cents, WITHDRAWN_ONLY);
  assert.deepEqual([p.dpi, p.rvpi, p.tvpi, p.irr], [null, null, null, null]);
  const before = await readFundPerformance(env, FUND_2, '2025-08-19', { pointInTime: true });
  assert.equal(before.paid_in_cents, 2_500_000, 'before its withdrawal it was called');
});
