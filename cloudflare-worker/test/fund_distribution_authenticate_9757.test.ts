/**
 * D9757 (#9757) — the GP distribution flow's Authenticate step and a safe
 * retry of a confirmed distribution, driven through the real `funds` router
 * on node:sqlite (a disposable database per test). Every fund, person and
 * amount here is invented.
 *
 * Actors:
 *   SUPER      the Super Admin, fresh TOTP session
 *   ADMIN      plain Admin (no elevation), fresh TOTP session
 *   GP         institutional investor, GP of record of Fund 1; sessions:
 *              fresh TOTP · TOTP two days old · SMS · SMS with a step-up now ·
 *              SMS with a step-up 20 minutes ago · a token with no session
 *   OTHER_GP   institutional investor, GP of record of Fund 2, fresh TOTP
 *   LOW_GP     professional-tier investor, GP of record of Fund 3, fresh TOTP
 *   LP         investor, an LP of Fund 1, fresh TOTP
 *
 *   node --experimental-strip-types --no-warnings \
 *     --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_distribution_authenticate_9757.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import funds from '../src/routes/funds.ts';
import { handleJob } from '../src/services/queueWorker.ts';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const BASELINE = read('../sql/schema_baseline.sql');

const SUPER = 2;
const ADMIN = 1;
const LP = 10;
const GP = 40;
const OTHER_GP = 41;
const LOW_GP = 42;

type Session = 'fresh' | 'stale' | 'sms' | 'sms_stepped' | 'sms_step_old' | 'none';
const JTI: Record<string, string> = {
  [`${SUPER}:fresh`]: 'totp-super', [`${ADMIN}:fresh`]: 'totp-admin',
  [`${GP}:fresh`]: 'totp-gp', [`${GP}:stale`]: 'totp-gp-stale', [`${GP}:sms`]: 'sms-gp',
  [`${GP}:sms_stepped`]: 'sms-gp-stepped', [`${GP}:sms_step_old`]: 'sms-gp-step-old',
  [`${OTHER_GP}:fresh`]: 'totp-other', [`${LOW_GP}:fresh`]: 'totp-low', [`${LP}:fresh`]: 'totp-lp',
};

const TABLES = ['users', 'super_admins', 'user_sessions', 'vc_funds', 'limited_partners', 'activity_logs', 'activity_stats',
  'notifications', 'queue_jobs', 'liquidity_events', 'fund_distributions', 'admin_audit_log'];

const SCHEMA = [
  ...TABLES.map((t) => stripForeignKeys(tableFromBaseline(BASELINE, t))),
  'CREATE TABLE user_recovery_state (user_id INTEGER PRIMARY KEY, cooling_off_until TEXT, step_up_due_at TEXT);',
  read('../sql/migrations/202612041901_9757_fund_distribution_executions.sql'),
  read('../sql/migrations/202612232310_10900_fund_carry_records.sql'),
].join('\n');

const SEED = `
INSERT INTO users (id, email, name, role, is_active, investor_tier, investor_subscription_status, kyc_status) VALUES
  (${ADMIN}, 'admin@example.test', 'Plain Admin', 'admin', 1, 'free', 'active', 'approved'),
  (${SUPER}, 'super@example.test', 'Super Admin', 'admin', 1, 'free', 'active', 'approved'),
  (${LP}, 'lp@example.test', 'Invented LP', 'investor', 1, 'free', 'active', 'approved'),
  (${GP}, 'gp@example.test', 'Invented GP', 'investor', 1, 'institutional', 'active', 'approved'),
  (${OTHER_GP}, 'other@example.test', 'Other GP', 'investor', 1, 'institutional', 'active', 'approved'),
  (${LOW_GP}, 'low@example.test', 'Professional GP', 'investor', 1, 'professional', 'active', 'approved');
INSERT INTO super_admins (user_id) VALUES (${SUPER});
INSERT INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES
  (${SUPER}, 'totp-super', 'totp', datetime('now'), NULL),
  (${ADMIN}, 'totp-admin', 'totp', datetime('now'), NULL),
  (${GP}, 'totp-gp', 'totp', datetime('now'), NULL),
  (${GP}, 'totp-gp-stale', 'totp', datetime('now', '-2 days'), NULL),
  (${GP}, 'sms-gp', 'sms', datetime('now'), NULL),
  (${GP}, 'sms-gp-stepped', 'sms', datetime('now', '-1 day'), datetime('now')),
  (${GP}, 'sms-gp-step-old', 'sms', datetime('now', '-1 day'), datetime('now', '-20 minutes')),
  (${OTHER_GP}, 'totp-other', 'totp', datetime('now'), NULL),
  (${LOW_GP}, 'totp-low', 'totp', datetime('now'), NULL),
  (${LP}, 'totp-lp', 'totp', datetime('now'), NULL);
INSERT INTO vc_funds (id, name, gp_user_id, carried_interest, management_fee) VALUES
  (1, 'Sample Fund I', ${GP}, 0.2, 0.02), (2, 'Sample Fund II', ${OTHER_GP}, 0.2, 0.02), (3, 'Sample Fund III', ${LOW_GP}, 0.2, 0.02);
INSERT INTO limited_partners (id, fund_id, user_id, name, email, commitment_amount, invested_amount, status) VALUES
  (100, 1, ${LP}, 'LP Alder', 'lp@example.test', 600, 100, 'active'),
  (101, 1, NULL, 'LP Birch', 'b@lp.example', 400, 100, 'committed');
INSERT INTO fund_distributions (id, fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status)
  VALUES (700, 1, 100, 5000, 'exit_proceeds', 70, 'pending');
-- D10900: line 700's event, recorded as the job records it. Without it the fund's history is unknown and refused.
INSERT INTO fund_carry_events (fund_id, sequence, liquidity_event_id, source, proceeds_cents, rounding_cents, carry_rate, contributed_cents, carry_withheld_cents, carry_clawed_back_cents, hurdle_status)
  VALUES (1, 1, 70, 'executed', 5000, 0, 0.2, 20000, 0, 0, 'not_confirmed');
INSERT INTO fund_carry_entries (fund_id, sequence, lp_id, contributed_cents, line_cents, capital_returned_cents, profit_cents, carry_cents, clawback_cents)
  VALUES (1, 1, 100, 10000, 5000, 5000, 0, 0, 0), (1, 1, 101, 10000, 0, 0, 0, 0, 0);
`;

function makeEnv(extra: Record<string, unknown> = {}): any {
  const { DB, db } = makeD1(SCHEMA, SEED);
  return { JWT_SECRET, ENVIRONMENT: 'development', DB, __db: db, ...extra };
}

const app = new Hono<any>();
app.route('/api/funds', funds);

type As = { user: number; session?: Session; support?: boolean };

async function token(as: As): Promise<string> {
  const jti = as.session === 'none' ? undefined : JTI[`${as.user}:${as.session ?? 'fresh'}`];
  return new SignJWT({ user_id: as.user, ...(jti ? { jti } : {}), ...(as.support ? { impersonated_by: SUPER } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

async function call(env: any, as: As | number, method: string, path: string, body?: unknown) {
  const who = typeof as === 'number' ? { user: as } : as;
  const res: Response = await (app.request(path, {
    method,
    headers: { Authorization: `Bearer ${await token(who)}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env) as Promise<Response>).catch((e: unknown) => {
    if (e instanceof Response) return e;
    throw e;
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}

const execute = (env: any, as: As | number, body: Record<string, unknown>) =>
  call(env, as, 'POST', '/api/funds/distributions/execute', body);

const q = (env: any, sql: string, ...b: any[]) => env.__db.prepare(sql).all(...b) as any[];
const count = (env: any, table: string) => Number(env.__db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);

/** Every financial store the execute path or its job could write. */
function snapshot(env: any): string {
  return JSON.stringify(['vc_funds', 'limited_partners', 'queue_jobs', 'liquidity_events', 'fund_distributions',
    'fund_distribution_executions'].map((t) => q(env, `SELECT * FROM ${t} ORDER BY rowid`)));
}

const KEY = 'confirm-7f3e2a91-4b5c-4d6e-8f70-1a2b3c4d5e6f';
const REQ = { fund_id: 1, proceeds_cents: 250_000, idempotency_key: KEY };

/** Run the queued returns_distribution jobs, as the queue consumer would. */
async function drainJobs(env: any) {
  for (const job of q(env, "SELECT * FROM queue_jobs WHERE job_type = 'returns_distribution' AND status = 'pending'")) {
    await handleJob(env, job);
    env.__db.prepare("UPDATE queue_jobs SET status = 'completed' WHERE id = ?").run(job.id);
  }
}

// ── The approved flow ───────────────────────────────────────────────────

test('a GP of record with a fresh TOTP sign-in executes on their own fund and gets a receipt for the recorded action', async () => {
  const env = makeEnv();
  const r = await execute(env, GP, REQ);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.replayed, false);
  const receipt = r.body.receipt;
  assert.match(receipt.uid, /^dx_[0-9a-f-]{36}$/);
  assert.equal(receipt.act, 'distribution.execute');
  assert.equal(receipt.fund_id, 1);
  assert.equal(receipt.proceeds_cents, 250_000);
  assert.equal(receipt.executed_by, GP);
  assert.equal(receipt.idempotency_key, KEY);
  assert.equal(receipt.subsidiary_id, null);
  assert.ok(receipt.executed_at, 'the receipt says when');
  // The receipt names the rows the batch wrote, and the body keeps its old fields.
  const [evt] = q(env, 'SELECT id, event_type, status, valuation_cents FROM liquidity_events');
  assert.deepEqual({ ...evt }, { id: receipt.liquidity_event_id, event_type: 'distribution', status: 'executed', valuation_cents: 250_000 });
  assert.equal(r.body.liquidity_event_id, receipt.liquidity_event_id);
  const [job] = q(env, 'SELECT id, job_type, payload, status FROM queue_jobs');
  assert.equal(job.id, receipt.job_id);
  assert.equal(r.body.enqueued_job.id, receipt.job_id);
  assert.equal(job.job_type, 'returns_distribution');
  assert.deepEqual(JSON.parse(job.payload), { liquidity_event_id: receipt.liquidity_event_id, fund_id: 1, proceeds_cents: 250_000, subsidiary_id: null });
  assert.equal(count(env, 'fund_distribution_executions'), 1);
  // The GP's own act: an activity row naming the receipt, and no admin audit row.
  const act = q(env, "SELECT user_id, metadata FROM activity_logs WHERE action_type = 'distribution_triggered'");
  assert.equal(act.length, 1);
  assert.equal(act[0].user_id, GP);
  assert.equal(JSON.parse(act[0].metadata).execution_uid, receipt.uid);
  assert.equal(count(env, 'admin_audit_log'), 0);
  // The job writes the LPs' lines from what the receipt recorded.
  await drainJobs(env);
  const lines = q(env, 'SELECT lp_id, source_liquidity_event_id FROM fund_distributions WHERE id <> 700 ORDER BY lp_id');
  assert.deepEqual(lines.map((l: any) => [l.lp_id, l.source_liquidity_event_id]),
    [[100, receipt.liquidity_event_id], [101, receipt.liquidity_event_id]]);
});

test('an explicit step-up within its window authenticates an SMS session; a named liquidity event and subsidiary are kept', async () => {
  const env = makeEnv();
  env.__db.exec(`INSERT INTO liquidity_events (id, event_type, status) VALUES (77, 'distribution', 'executed')`);
  const r = await execute(env, { user: GP, session: 'sms_stepped' },
    { fund_id: 1, proceeds_cents: 90_000, liquidity_event_id: 77, subsidiary_id: 5, idempotency_key: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.receipt.liquidity_event_id, 77);
  assert.equal(r.body.receipt.subsidiary_id, 5);
  assert.equal(count(env, 'liquidity_events'), 1, 'no placeholder event when one is named');
});

// ── Refusals: role, scope, authentication, request ──────────────────────

test('every refused request leaves the financial stores unchanged', async () => {
  const cases: Array<[string, As, Record<string, unknown>, number, string | null]> = [
    ['TOTP sign-in two days old', { user: GP, session: 'stale' }, REQ, 403, 'step_up_required'],
    ['SMS sign-in, no step-up', { user: GP, session: 'sms' }, REQ, 403, 'step_up_required'],
    ['step-up 20 minutes ago', { user: GP, session: 'sms_step_old' }, REQ, 403, 'step_up_required'],
    ['a token with no session row', { user: GP, session: 'none' }, REQ, 403, 'step_up_required'],
    ['a support session acting as the GP', { user: GP, support: true }, REQ, 403, 'support_session_refused'],
    ["another fund's GP", { user: OTHER_GP }, REQ, 404, null],
    ['a GP below the institutional tier, on their own fund', { user: LOW_GP }, { ...REQ, fund_id: 3 }, 402, null],
    ['an LP of the fund', { user: LP }, REQ, 402, null],
    ['a plain Admin', { user: ADMIN }, REQ, 403, 'super_admin_required'],
    ['no confirmation key', { user: GP }, { fund_id: 1, proceeds_cents: 250_000 }, 400, 'idempotency_key_required'],
    ['a malformed key', { user: GP }, { ...REQ, idempotency_key: 'short' }, 400, 'invalid_idempotency_key'],
    ['fractional cents', { user: GP }, { ...REQ, proceeds_cents: 10.5 }, 400, 'invalid_amount'],
    ['a malformed liquidity event id', { user: GP }, { ...REQ, liquidity_event_id: -3 }, 400, 'invalid_reference'],
  ];
  for (const [name, as, body, status, code] of cases) {
    const env = makeEnv();
    const before = snapshot(env);
    const r = await execute(env, as, body);
    assert.equal(r.status, status, `${name}: ${JSON.stringify(r.body)}`);
    if (code) assert.equal(r.body?.code ?? r.body?.error, code, `${name}: ${JSON.stringify(r.body)}`);
    assert.equal(snapshot(env), before, `${name} wrote financial state`);
    assert.equal(count(env, 'activity_logs'), 0, `${name} logged an act`);
  }
});

test('a step-up refusal answers the code the SPA prompts on; after stepping up the same request records once', async () => {
  const env = makeEnv();
  const stale = await execute(env, { user: GP, session: 'sms' }, REQ);
  assert.equal(stale.status, 403);
  assert.equal(stale.body.code, 'step_up_required');
  assert.equal(stale.body.ttl_minutes, 15);
  env.__db.prepare("UPDATE user_sessions SET last_step_up_at = datetime('now') WHERE jti = 'sms-gp'").run();
  const ok = await execute(env, { user: GP, session: 'sms' }, REQ);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(count(env, 'fund_distribution_executions'), 1);
});

test('on a branch Worker the GP of record is asked for the step-up too', async () => {
  const env = makeEnv({ BRANCH_CODE: 'fr' });
  const before = snapshot(env);
  const stale = await execute(env, { user: GP, session: 'stale' }, REQ);
  assert.equal(stale.status, 403);
  assert.equal(stale.body.code, 'step_up_required');
  assert.equal(snapshot(env), before);
  assert.equal((await execute(env, GP, REQ)).status, 200);
});

// ── Retries ─────────────────────────────────────────────────────────────

test('a retry with the same key, after the first response was lost, returns the original receipt and writes nothing', async () => {
  const env = makeEnv();
  const first = await execute(env, GP, REQ); // the caller never saw this answer
  assert.equal(first.status, 200);
  await drainJobs(env);
  const before = snapshot(env);
  const retry = await execute(env, GP, REQ);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.replayed, true);
  assert.deepEqual(retry.body.receipt, first.body.receipt);
  assert.equal(retry.body.liquidity_event_id, first.body.liquidity_event_id);
  assert.equal(retry.body.enqueued_job.id, first.body.enqueued_job.id);
  assert.equal(snapshot(env), before, 'the retry wrote a distribution, event, job or execution');
  assert.equal(q(env, "SELECT 1 FROM activity_logs WHERE action_type = 'distribution_triggered'").length, 1,
    'a replay is not a second act');
});

test('a failed write leaves nothing behind, and the retry after it records exactly once', async () => {
  const env = makeEnv();
  const before = snapshot(env);
  // The job insert fails mid-batch: the execution row and the event must roll back with it.
  env.__db.exec('ALTER TABLE queue_jobs RENAME TO queue_jobs_away');
  const failed = await execute(env, GP, REQ).catch((e) => ({ status: 500, body: String(e) }));
  assert.notEqual(failed.status, 200);
  env.__db.exec('ALTER TABLE queue_jobs_away RENAME TO queue_jobs');
  assert.equal(snapshot(env), before, 'a failed batch left part of an execution');
  const retry = await execute(env, GP, REQ);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.replayed, false);
  assert.equal(count(env, 'fund_distribution_executions'), 1);
  assert.equal(count(env, 'liquidity_events'), 1);
  assert.equal(count(env, 'queue_jobs'), 1);
});

test('concurrent retries of one confirmed distribution record one execution and all answer its receipt', async () => {
  const env = makeEnv();
  // A barrier on the write: no batch runs until all six requests have passed
  // their gates and the store lookup, so every one of them reaches the write
  // believing it is first. D1 (and this fixture) then runs the batches one at
  // a time, as one transaction each.
  const N = 6;
  const realBatch = env.DB.batch.bind(env.DB);
  let arrived = 0;
  let release!: () => void;
  const allThere = new Promise<void>((resolve) => { release = resolve; });
  // D10900: the carry records are read in a batch too, which is not held. The
  // write batch is prepared and sent without a pause, so its INSERT marks it.
  const realPrepare = env.DB.prepare.bind(env.DB);
  let writing = false;
  env.DB = { ...env.DB, prepare: (sql: string) => {
    if (sql.includes('INSERT INTO fund_distribution_executions')) writing = true;
    return realPrepare(sql);
  }, batch: async (stmts: any[]) => {
    if (!writing) return realBatch(stmts);
    writing = false;
    if (++arrived === N) release();
    await allThere;
    return realBatch(stmts);
  } };
  const results = await Promise.all(Array.from({ length: N }, () => execute(env, GP, REQ)));
  assert.equal(arrived, N, 'every request reached the write');
  for (const r of results) assert.equal(r.status, 200, JSON.stringify(r.body));
  const uids = new Set(results.map((r) => r.body.receipt.uid));
  assert.equal(uids.size, 1, 'every caller holds the one receipt');
  assert.equal(results.filter((r) => r.body.replayed === false).length, 1);
  assert.equal(count(env, 'fund_distribution_executions'), 1);
  assert.equal(count(env, 'liquidity_events'), 1);
  assert.equal(count(env, 'queue_jobs'), 1);
  await drainJobs(env);
  assert.equal(count(env, 'fund_distributions'), 3, 'the seeded line plus one line per LP, once');
});

test('the same key for a different request is refused and writes nothing', async () => {
  const env = makeEnv();
  assert.equal((await execute(env, GP, REQ)).status, 200);
  const before = snapshot(env);
  for (const [name, as, body] of [
    ['another amount', GP, { ...REQ, proceeds_cents: 250_001 }],
    ['another subsidiary', GP, { ...REQ, subsidiary_id: 9 }],
    ['another person (the Super Admin)', SUPER, REQ],
  ] as Array<[string, number, Record<string, unknown>]>) {
    const r = await execute(env, as, body);
    assert.equal(r.status, 409, `${name}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, 'idempotency_key_reused', name);
    assert.equal(snapshot(env), before, `${name} wrote something`);
  }
  // The same key sent by another GP on their own fund is a different request too.
  assert.equal((await execute(env, OTHER_GP, { ...REQ, fund_id: 2 })).status, 409);
  assert.equal(snapshot(env), before);
});

test('two different keys are two distributions', async () => {
  const env = makeEnv();
  assert.equal((await execute(env, GP, REQ)).status, 200);
  assert.equal((await execute(env, GP, { ...REQ, idempotency_key: `${KEY}-second` })).status, 200);
  assert.equal(count(env, 'fund_distribution_executions'), 2);
  assert.equal(count(env, 'queue_jobs'), 2);
});

test('D10900: Execute refuses a fund whose carry records cannot answer and records nothing; a retry still gets its receipt', async () => {
  const env = makeEnv();
  const first = await execute(env, GP, REQ);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  await drainJobs(env);
  env.__db.exec('UPDATE vc_funds SET carried_interest = 0.25 WHERE id = 1');
  const before = snapshot(env);
  const refused = await execute(env, GP, { ...REQ, idempotency_key: `${KEY}-after-change` });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error, 'carry_rate_changed');
  const retry = await execute(env, GP, REQ);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.deepEqual(retry.body.receipt, first.body.receipt);
  assert.equal(snapshot(env), before);
});

// ── #11213: a distribution with nobody to pay ───────────────────────────

test('#11213: Execute with no LP holding a commitment is refused with its own code and records nothing, for the GP and the Super Admin', async () => {
  // Fund 2 has no earlier distribution: with one, a redeemed LP is refused as recorded_investor_missing, as before.
  const cases: Array<[fund: number, gp: number, change: string]> = [
    [1, GP, 'UPDATE limited_partners SET commitment_amount = 0 WHERE fund_id = 1'],
    [2, OTHER_GP, "INSERT INTO limited_partners (id, fund_id, name, commitment_amount, invested_amount, status) VALUES (200, 2, 'LP Cedar', 500, 0, 'redeemed')"],
    [2, OTHER_GP, 'DELETE FROM limited_partners WHERE fund_id = 2'],
  ];
  for (const [fund, gp, change] of cases) {
    const env = makeEnv();
    env.__db.exec(change);
    const before = snapshot(env);
    for (const who of [gp, SUPER]) {
      for (const named of [{}, { liquidity_event_id: 88 }]) {
        const r = await execute(env, who, { ...REQ, fund_id: fund, ...named });
        assert.deepEqual([r.status, r.body.error], [409, 'nothing_to_distribute'], `${change}: ${JSON.stringify(r.body)}`);
      }
    }
    assert.equal(snapshot(env), before, change);
    assert.equal(count(env, 'admin_audit_log') + count(env, 'activity_logs'), 0);
  }
});

test('#11213: once an LP can be paid the same confirmation goes through, and its retry still replays after the LPs are gone', async () => {
  const env = makeEnv();
  env.__db.exec('UPDATE limited_partners SET commitment_amount = 0 WHERE fund_id = 1');
  assert.equal((await execute(env, GP, REQ)).status, 409);
  env.__db.exec('UPDATE limited_partners SET commitment_amount = 500 WHERE fund_id = 1');
  const first = await execute(env, GP, REQ);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  env.__db.exec('UPDATE limited_partners SET commitment_amount = 0 WHERE fund_id = 1');
  const retry = await execute(env, GP, REQ);
  assert.deepEqual([retry.status, retry.body.replayed, retry.body.receipt], [200, true, first.body.receipt]);
});

test('#11213: naming an event already distributed answers as before when its LPs have since left, and its job writes nothing more', async () => {
  const env = makeEnv();
  env.__db.exec('UPDATE limited_partners SET commitment_amount = 0 WHERE fund_id = 1');
  const r = await execute(env, GP, { fund_id: 1, proceeds_cents: 5000, liquidity_event_id: 70, idempotency_key: `${KEY}-again` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await drainJobs(env);
  assert.equal(count(env, 'fund_distributions'), 1);
});

// ── Admin permissions and the preview and mark-paid contracts stay ──────

test('D9854: the Super Admin needs a key when no event is named; naming an event, a keyless repeat pays each LP once; with a key, a retry replays', async () => {
  const env = makeEnv();
  // Case C (#9854, owner answer A): no key and no event would mint a
  // placeholder event per request, so the request is refused and writes nothing.
  const before = snapshot(env);
  for (let i = 0; i < 2; i++) {
    const r = await execute(env, SUPER, { fund_id: 1, proceeds_cents: 10_000 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, 'idempotency_key_required');
  }
  assert.equal(snapshot(env), before, 'a refused keyless request writes nothing');
  assert.equal(count(env, 'admin_audit_log'), 0);
  // Naming an event, a keyless admin run still records a receipt and an audit
  // row; a repeat is a second receipt, but the per-LP guard writes each line once.
  env.__db.exec(`INSERT INTO liquidity_events (id, event_type, status) VALUES (88, 'distribution', 'executed')`);
  const named = { fund_id: 1, proceeds_cents: 10_000, liquidity_event_id: 88 };
  const r = await execute(env, SUPER, named);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.receipt.idempotency_key, null);
  assert.equal(r.body.receipt.executed_by, SUPER);
  assert.deepEqual(q(env, 'SELECT action FROM admin_audit_log').map((a: any) => a.action), ['fund_admin.distribution.execute']);
  assert.equal((await execute(env, SUPER, named)).status, 200);
  assert.equal(count(env, 'fund_distribution_executions'), 2);
  await drainJobs(env);
  const perLp = q(env, 'SELECT lp_id, COUNT(*) AS n FROM fund_distributions WHERE source_liquidity_event_id = 88 GROUP BY lp_id ORDER BY lp_id');
  assert.deepEqual(perLp.map((l: any) => [Number(l.lp_id), Number(l.n)]), [[100, 1], [101, 1]], 'one line per LP for one event');
  // With a key, a retry replays the first receipt. Fund 2 needs an LP to pay (#11213).
  env.__db.exec("INSERT INTO limited_partners (id, fund_id, name, commitment_amount, invested_amount, status) VALUES (200, 2, 'LP Cedar', 100, 100, 'active')");
  const keyed = { fund_id: 2, proceeds_cents: 10_000, idempotency_key: `${KEY}-super` };
  const a = await execute(env, SUPER, keyed);
  const b = await execute(env, SUPER, keyed);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.body.replayed, true);
  assert.deepEqual(b.body.receipt, a.body.receipt);
  assert.equal(count(env, 'fund_distribution_executions'), 3);
});

// ── D9854: one line per (event, fund, LP), whatever writes the job twice ─────

const linesPerLp = (env: any, eventId: number) =>
  q(env, 'SELECT lp_id, COUNT(*) AS n, SUM(amount_cents) AS cents FROM fund_distributions WHERE source_liquidity_event_id = ? GROUP BY lp_id ORDER BY lp_id', eventId);

test('D9854: two keyed Executes naming one event write each LP\'s line once', async () => {
  const env = makeEnv();
  env.__db.exec(`INSERT INTO liquidity_events (id, event_type, status) VALUES (91, 'distribution', 'executed')`);
  const body = { fund_id: 1, proceeds_cents: 1_000_000, liquidity_event_id: 91 };
  const a = await execute(env, GP, { ...body, idempotency_key: `${KEY}-first` });
  const b = await execute(env, GP, { ...body, idempotency_key: `${KEY}-second` });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(count(env, 'queue_jobs'), 2, 'two receipts, two jobs');
  await drainJobs(env);
  const lines = linesPerLp(env, 91);
  assert.deepEqual(lines.map((l: any) => [Number(l.lp_id), Number(l.n)]), [[100, 1], [101, 1]], 'each LP once');
  assert.ok(lines.reduce((t: number, l: any) => t + Number(l.cents), 0) <= 1_000_000, 'no more than the proceeds is payable');
});

test('D9854: a GP of record still needs a key when an event is named (D9757 unchanged)', async () => {
  const env = makeEnv();
  env.__db.exec(`INSERT INTO liquidity_events (id, event_type, status) VALUES (92, 'distribution', 'executed')`);
  const before = snapshot(env);
  const r = await execute(env, GP, { fund_id: 1, proceeds_cents: 10_000, liquidity_event_id: 92 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, 'idempotency_key_required');
  assert.equal(snapshot(env), before);
});

test('D9854: a redelivered job writes no second line', async () => {
  const env = makeEnv();
  const r = await execute(env, GP, REQ);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [job] = q(env, "SELECT * FROM queue_jobs WHERE job_type = 'returns_distribution'");
  await handleJob(env, job);
  const once = linesPerLp(env, r.body.liquidity_event_id);
  await handleJob(env, job);
  assert.deepEqual(once.map((l: any) => [Number(l.lp_id), Number(l.n)]), [[100, 1], [101, 1]], 'each LP once');
  assert.deepEqual(linesPerLp(env, r.body.liquidity_event_id), once);
});

test('preview and mark-paid ask the GP of record for no step-up, as before', async () => {
  const env = makeEnv();
  const preview = await call(env, { user: GP, session: 'stale' }, 'POST', '/api/funds/1/distributions/preview', { proceeds_cents: 1_000 });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const paid = await call(env, { user: GP, session: 'stale' }, 'POST', '/api/funds/distributions/700/mark-paid');
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(q(env, 'SELECT status FROM fund_distributions WHERE id = 700')[0].status, 'paid');
});
