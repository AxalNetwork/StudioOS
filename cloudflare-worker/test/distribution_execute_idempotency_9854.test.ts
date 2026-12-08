/**
 * D9854 (#9854): POST /api/funds/distributions/execute without a
 * liquidity_event_id made a new placeholder event on every request, so the
 * same Execute sent twice (a double click, a retry after a timeout) gave every
 * LP two lines for one exit. The placeholder is now stored under the request's
 * Idempotency-Key, scoped to the fund.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/distribution_execute_idempotency_9854.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import funds from '../src/routes/funds.ts';
import capital from '../src/routes/capital.ts';
import fundLedger from '../src/routes/fund_ledger.ts';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';
import { processQueueBatch } from '../src/services/queueWorker.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const BASELINE = read('../sql/schema_baseline.sql');

const ADMIN = 1;
const SUPER = 2;
const FROZEN = 3;
const COOL = 5;
const LP = 10;
const GP = 40;
const OTHER_GP = 41;

/** jti per (user, session kind). */
const JTI: Record<string, string> = {
  [`${ADMIN}`]: 'totp-admin',
  [`${ADMIN}:stale`]: 'totp-admin-stale',
  [`${ADMIN}:sms`]: 'sms-admin',
  [`${SUPER}`]: 'totp-super',
  [`${SUPER}:stale`]: 'totp-super-stale',
  [`${SUPER}:sms`]: 'sms-super',
  [`${FROZEN}`]: 'totp-frozen',
  [`${COOL}`]: 'totp-cool',
  [`${GP}`]: 'totp-gp',
  [`${OTHER_GP}`]: 'totp-other',
};

const TABLES = ['users', 'super_admins', 'user_sessions', 'vc_funds', 'limited_partners', 'capital_calls', 'projects',
  'partners', 'activity_logs', 'activity_stats', 'notifications', 'queue_jobs', 'liquidity_events', 'fund_distributions',
  'fund_report_periods', 'portfolio_positions', 'legal_documents'];

const SCHEMA = [
  ...TABLES.map((t) => stripForeignKeys(tableFromBaseline(BASELINE, t))),
  'CREATE TABLE user_recovery_state (user_id INTEGER PRIMARY KEY, cooling_off_until TEXT, step_up_due_at TEXT);',
  'CREATE UNIQUE INDEX periods_unique ON fund_report_periods(fund_id, period);',
  stripForeignKeys(read('../sql/migrations/264_admin_notices.sql')),
  read('../sql/migrations/312_fund_call_ledger.sql'),
  read('../sql/migrations/418_fund_ledger.sql'),
  // D709 (#1774): a receipt also settles a fee line linked to its call line.
  read('../sql/migrations/473_fund_management_fees.sql'),
  // D6238 (#6238): the call list reads each call as corrected.
  read('../sql/migrations/202611152336_6238_capital_call_amendments.sql'),
  // D9757: the execution receipt, written in the same batch as the event and the job.
  read('../sql/migrations/202612041901_9757_fund_distribution_executions.sql'),
  // D9854: the placeholder event's request key.
  read('../sql/migrations/202612042348_9854_liquidity_event_request_key.sql'),
  // D6870: issuing a period freezes the fund's NAV, which reads valuations, bank accounts and packs.
  ...['417_fund_position_valuations.sql', '472_entity_bank_accounts.sql', '474_mercury_entity_connections.sql', '476_fund_report_drafts.sql', '483_mercury_not_ours.sql'].map((m) => read(`../sql/migrations/${m}`)),
].join('\n');

const SEED = `
INSERT INTO users (id, email, name, role, is_active, investor_tier, investor_subscription_status, kyc_status) VALUES
  (${ADMIN}, 'admin@example.test', 'Plain Admin', 'admin', 1, 'free', 'active', 'approved'),
  (${SUPER}, 'super@example.test', 'Super Admin', 'admin', 1, 'free', 'active', 'approved'),
  (${FROZEN}, 'frozen@example.test', 'Frozen Admin', 'admin', 1, 'free', 'active', 'approved'),
  (${COOL}, 'cool@example.test', 'Recovered Super', 'admin', 1, 'free', 'active', 'approved'),
  (${LP}, 'lp@example.test', 'LP', 'investor', 1, 'free', 'active', 'approved'),
  (${GP}, 'gp@example.test', 'GP', 'investor', 1, 'institutional', 'active', 'approved'),
  (${OTHER_GP}, 'other@example.test', 'Other GP', 'investor', 1, 'institutional', 'active', 'approved');
INSERT INTO super_admins (user_id) VALUES (${SUPER}), (${COOL});
INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES
  (${ADMIN}, 'totp-admin', 'totp', datetime('now')),
  (${ADMIN}, 'totp-admin-stale', 'totp', datetime('now', '-2 days')),
  (${ADMIN}, 'sms-admin', 'sms', datetime('now')),
  (${SUPER}, 'totp-super', 'totp', datetime('now')),
  (${SUPER}, 'totp-super-stale', 'totp', datetime('now', '-2 days')),
  (${SUPER}, 'sms-super', 'sms', datetime('now')),
  (${FROZEN}, 'totp-frozen', 'totp', datetime('now')),
  (${COOL}, 'totp-cool', 'totp', datetime('now')),
  (${GP}, 'totp-gp', 'totp', datetime('now')),
  (${OTHER_GP}, 'totp-other', 'totp', datetime('now'));
INSERT INTO admin_notices (uid, user_id, kind, subject, body, respond_by, status)
  VALUES ('notice-1', ${FROZEN}, 'fees', 'Fees overdue', 'Answer this notice.', datetime('now', '-1 day'), 'overdue');
INSERT INTO user_recovery_state (user_id, cooling_off_until) VALUES (${COOL}, datetime('now', '+1 day'));
INSERT INTO vc_funds (id, name, gp_user_id, carried_interest, management_fee) VALUES
  (1, 'Fund 1', ${GP}, 0.2, 0.02), (2, 'Fund 2', ${OTHER_GP}, 0.2, 0.02);
INSERT INTO limited_partners (id, fund_id, user_id, name, email, commitment_amount, invested_amount, status) VALUES
  (100, 1, ${LP}, 'LP A', 'lp@example.test', 600, 100, 'active'),
  (101, 1, NULL, 'LP B', 'b@lp.example', 400, 100, 'committed');
INSERT INTO projects (id, name, sector) VALUES (1, 'Project', 'ai');
INSERT INTO fund_distributions (id, fund_id, lp_id, amount_cents, distribution_type, status)
  VALUES (700, 1, 100, 5000, 'exit_proceeds', 'pending');
`;

function makeEnv(extra: Record<string, unknown> = {}): any {
  const { DB, db } = makeD1(SCHEMA, SEED);
  return { JWT_SECRET, ENVIRONMENT: 'development', DB, __db: db, ...extra };
}

const app = new Hono<any>();
app.route('/api/funds', funds);
app.route('/api/capital', capital);
app.route('/api/fund-ledger', fundLedger);

type As = { user: number; session?: 'stale' | 'sms'; support?: boolean };

async function token(as: As): Promise<string> {
  const jti = JTI[as.session ? `${as.user}:${as.session}` : `${as.user}`];
  return new SignJWT({ user_id: as.user, ...(jti ? { jti } : {}), ...(as.support ? { impersonated_by: SUPER } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

/** A route call, with a thrown gate Response unwrapped as the Worker's fetch does. */
async function call(env: any, as: As | number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const who = typeof as === 'number' ? { user: as } : as;
  const res: Response = await (app.request(path, {
    method,
    headers: { Authorization: `Bearer ${await token(who)}`, 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env) as Promise<Response>).catch((e: unknown) => {
    if (e instanceof Response) return e;
    throw e;
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}

const q = (env: any, sql: string, ...b: any[]) => env.__db.prepare(sql).all(...b) as any[];
const one = (env: any, sql: string, ...b: any[]) => env.__db.prepare(sql).get(...b) as any;


const EXECUTE = '/api/funds/distributions/execute';
const KEY = { 'Idempotency-Key': 'fixture-retry-retry' };
const linesPerLp = (env: any) => q(env,
  'SELECT lp_id, COUNT(*) AS n, SUM(amount_cents) AS cents FROM fund_distributions WHERE fund_id = 1 AND id <> 700 GROUP BY lp_id ORDER BY lp_id');
const events = (env: any) => q(env, 'SELECT id, valuation_cents, request_key FROM liquidity_events ORDER BY id');

test('the same Execute sent twice with one key names one event and writes one line per LP', async () => {
  const env = makeEnv();
  const req = { fund_id: 1, proceeds_cents: 1_000_000 };
  const a = await call(env, GP, 'POST', EXECUTE, req, KEY);
  const b = await call(env, GP, 'POST', EXECUTE, req, KEY); // retried after a timeout
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.liquidity_event_id, a.body.liquidity_event_id);
  assert.equal(a.body.replayed, false);
  assert.equal(b.body.replayed, true);
  assert.equal(events(env).length, 1);
  assert.equal(one(env, 'SELECT idempotency_key FROM fund_distribution_executions').idempotency_key, KEY['Idempotency-Key']);
  await processQueueBatch(env, 10);
  const lines = linesPerLp(env);
  assert.equal(lines.length, 2, 'the distribution ran');
  assert.deepEqual(lines.map((l) => l.n), [1, 1], `distribution lines per LP: ${JSON.stringify(lines)}`);
  // 1,000,000 less the job's carry on the profit, split across the two LPs once.
  assert.ok(lines.reduce((t, l) => t + l.cents, 0) <= 1_000_000);
});

test('a repeat after the job has written its lines enqueues nothing', async () => {
  const env = makeEnv();
  const req = { fund_id: 1, proceeds_cents: 500_000 };
  assert.equal((await call(env, GP, 'POST', EXECUTE, req, KEY)).status, 200);
  await processQueueBatch(env, 10);
  const jobs = one(env, "SELECT COUNT(*) AS n FROM queue_jobs WHERE job_type = 'returns_distribution'").n;
  const b = await call(env, GP, 'POST', EXECUTE, req, KEY);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.replayed, true);
  assert.equal(b.body.enqueued_job?.id, one(env, "SELECT id FROM queue_jobs WHERE job_type = 'returns_distribution'").id);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM queue_jobs WHERE job_type = 'returns_distribution'").n, jobs);
  assert.deepEqual(linesPerLp(env).map((l) => l.n), [1, 1]);
});

test('a retry after the enqueue failed enqueues the job then, and the LPs are paid once', async () => {
  const env = makeEnv();
  const prepare = env.DB.prepare.bind(env.DB);
  let failNext = true;
  env.DB.prepare = (sql: string) => {
    if (failNext && /INSERT INTO queue_jobs/.test(sql)) { failNext = false; throw new Error('D1_ERROR: injected enqueue failure'); }
    return prepare(sql);
  };
  const req = { fund_id: 1, proceeds_cents: 1_000_000 };
  const a = await call(env, GP, 'POST', EXECUTE, req, KEY).catch((e: Error) => ({ status: 500, body: { error: e.message } }));
  assert.equal(a.status, 500, 'the first press fails at the enqueue');
  assert.equal(events(env).length, 0, 'the batch rolls back, so the failed press stores no event');
  const b = await call(env, GP, 'POST', EXECUTE, req, KEY);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.replayed, false);
  assert.ok(b.body.enqueued_job, 'the retry records the execution and its job');
  await processQueueBatch(env, 10);
  assert.deepEqual(linesPerLp(env).map((l) => l.n), [1, 1]);
});

test('an Execute with no liquidity event and no usable key is refused and writes nothing', async () => {
  for (const [headers, code] of [
    [{}, 'idempotency_key_required'],
    [{ 'Idempotency-Key': 'short' }, 'invalid_idempotency_key'],
    [{ 'Idempotency-Key': 'has spaces in it' }, 'invalid_idempotency_key'],
  ] as const) {
    const env = makeEnv();
    const r = await call(env, GP, 'POST', EXECUTE, { fund_id: 1, proceeds_cents: 10_000 }, headers);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body?.error, code);
    assert.equal(events(env).length, 0);
    assert.equal(one(env, 'SELECT COUNT(*) AS n FROM queue_jobs').n, 0);
  }
});

test('a key reused for a different amount is refused, and the first distribution stands', async () => {
  const env = makeEnv();
  assert.equal((await call(env, GP, 'POST', EXECUTE, { fund_id: 1, proceeds_cents: 10_000 }, KEY)).status, 200);
  const r = await call(env, GP, 'POST', EXECUTE, { fund_id: 1, proceeds_cents: 20_000 }, KEY);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body?.error, 'idempotency_key_reused');
  assert.equal(events(env).length, 1);
  assert.equal(events(env)[0].valuation_cents, 10_000);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM queue_jobs WHERE job_type = 'returns_distribution'").n, 1);
});

test('two Executes with two keys are two distributions', async () => {
  const env = makeEnv();
  const req = { fund_id: 1, proceeds_cents: 10_000 };
  const a = await call(env, GP, 'POST', EXECUTE, req, { 'Idempotency-Key': 'dist-first-exit-0001' });
  const b = await call(env, GP, 'POST', EXECUTE, req, { 'Idempotency-Key': 'dist-second-exit-002' });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.notEqual(a.body.liquidity_event_id, b.body.liquidity_event_id);
  await processQueueBatch(env, 10);
  assert.deepEqual(linesPerLp(env).map((l) => l.n), [2, 2]);
});

test('a second job for one event writes no second line (the job\'s own guard)', async () => {
  const env = makeEnv();
  env.__db.exec("INSERT INTO liquidity_events (id, event_type, status, valuation_cents) VALUES (56, 'm&a_exit', 'executed', 10000)");
  env.__db.exec(`INSERT INTO queue_jobs (job_type, payload, status, attempts, max_retries) VALUES
    ('returns_distribution', '{"liquidity_event_id":56,"fund_id":1,"proceeds_cents":10000}', 'pending', 0, 3),
    ('returns_distribution', '{"liquidity_event_id":56,"fund_id":1,"proceeds_cents":10000}', 'pending', 0, 3)`);
  await processQueueBatch(env, 10);
  assert.deepEqual(linesPerLp(env).map((l) => l.n), [1, 1]);
});

test('an Execute naming its liquidity event needs no key, and a repeat adds no line', async () => {
  const env = makeEnv();
  env.__db.exec("INSERT INTO liquidity_events (id, event_type, status, valuation_cents) VALUES (55, 'm&a_exit', 'executed', 10000)");
  const req = { fund_id: 1, liquidity_event_id: 55, proceeds_cents: 10_000 };
  // A Super Admin may execute without a key. Two jobs for the named event still write one line per LP.
  assert.equal((await call(env, SUPER, 'POST', EXECUTE, req)).status, 200);
  assert.equal((await call(env, SUPER, 'POST', EXECUTE, req)).status, 200);
  await processQueueBatch(env, 10);
  assert.deepEqual(linesPerLp(env).map((l) => l.n), [1, 1]);
});

test('the fund gate still answers before the key check: another GP is refused and nothing is written', async () => {
  const env = makeEnv();
  const r = await call(env, OTHER_GP, 'POST', EXECUTE, { fund_id: 1, proceeds_cents: 10_000 });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(events(env).length, 0);
});
