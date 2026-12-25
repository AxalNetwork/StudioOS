/** Independent contract checks for #10900: every figure is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleJob } from '../src/services/queueWorker.ts';
import { fundPosition, refuseNewEvent } from '../src/services/fundCarryRecords.ts';
import { recordExecution } from '../src/services/fundDistributionExecutions.ts';
import { splitDistribution } from '../src/services/fundDistributionSplit.ts';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SCHEMA = [...['users', 'vc_funds', 'limited_partners', 'fund_distributions', 'activity_logs', 'queue_jobs', 'liquidity_events'].map((t) => stripForeignKeys(tableFromBaseline(read('../sql/schema_baseline.sql'), t))),
  read('../sql/migrations/202612041901_9757_fund_distribution_executions.sql'), read('../sql/migrations/202612232310_10900_fund_carry_records.sql')].join('\n');

test('carry is the exact half-up cent at every rate from 0% to 50% in steps of 0.25%', () => {
  for (let q = 0; q <= 200; q++) for (let p = 1; p <= 4000; p++) {
    const s = splitDistribution(p, q / 400, [{ id: 1, commitment_amount: 1, invested_amount: 0 }]);
    assert.equal(BigInt(s.carry_withheld_cents), (BigInt(p) * BigInt(q) * 2n + 400n) / 800n, `${p} cents at ${q / 4}%`);
  }
});

test('a second Execute that names a paid event with other proceeds is refused before a receipt, and the fund still distributes', async () => {
  const { DB, db } = makeD1(SCHEMA, `INSERT INTO users (id, email, name, role, is_active) VALUES (40, 'gp@example.test', 'GP', 'investor', 1);
    INSERT INTO vc_funds (id, name, gp_user_id, carried_interest) VALUES (1, 'Fund 1', 40, 0.2);
    INSERT INTO limited_partners (id, fund_id, name, commitment_amount, invested_amount, status) VALUES (1, 1, 'LP A', 600000, 600000, 'active'), (2, 1, 'LP B', 400000, 400000, 'active');
    INSERT INTO liquidity_events (id, event_type) VALUES (7, 'exit'), (8, 'exit');`);
  const env: any = { DB };
  const execute = (event: number, cents: number, key: string) => recordExecution(env, { fundId: 1, proceedsCents: cents, liquidityEventId: event, subsidiaryId: null, actorId: 40, idempotencyKey: key } as any,
    () => refuseNewEvent(env, { fundId: 1, carriedInterest: 0.2, liquidityEventId: event, proceedsCents: cents }));
  // Event 7 was executed before the records existed: a receipt and its lines, and no record.
  assert.equal((await execute(7, 120_000_000, 'first-press-0000000001')).kind, 'recorded');
  db.exec(`INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status) VALUES (1, 1, 69600000, 'exit_proceeds', 7, 'paid'), (1, 2, 46400000, 'exit_proceeds', 7, 'paid')`);
  const second: any = await execute(7, 120_000_001, 'second-press-000000001');
  assert.deepEqual([second.kind, second.refusal?.code], ['refused', 'event_already_distributed']);
  assert.equal((await fundPosition(env, 1, 0.2)).refusal, null, 'the fund is not locked');
  assert.equal((await execute(8, 30_000_000, 'third-press-0000000001')).kind, 'recorded');
  await handleJob(env, { id: 0, job_type: 'returns_distribution', status: 'processing', attempts: 1, max_retries: 3, error: null, payload: JSON.stringify({ liquidity_event_id: 8, fund_id: 1, proceeds_cents: 30_000_000 }), created_at: '', updated_at: '', started_at: '', completed_at: null, dead_at: null } as any);
  assert.equal((db.prepare('SELECT SUM(carry_withheld_cents) AS n FROM fund_carry_events').get() as any).n, 10_000_000);
});
