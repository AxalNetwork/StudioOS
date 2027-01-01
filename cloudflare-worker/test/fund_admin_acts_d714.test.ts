/**
 * D714 (#1779) — every fund act, driven through the real routers on node:sqlite.
 *
 * Actors:
 *   ADMIN        plain Admin: an HQ admin without the elevation, in a fresh TOTP session
 *   SUPER        the Super Admin; three sessions — fresh TOTP, TOTP two days old, SMS
 *   FROZEN       plain Admin holding an overdue compliance notice (D135)
 *   COOL         a Super Admin in a recovery cool-off, fresh TOTP session
 *   GP           institutional investor, GP of record of Fund 1
 *   OTHER_GP     institutional investor, GP of record of Fund 2
 *   LP           investor, an LP of Fund 1, and the ledger administrator's candidate
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings \
 *     --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_admin_acts_d714.test.ts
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
import * as fees from './_fund_fees_d709_harness.ts';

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
const FUND_I = 'spinout-fund-i';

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
  // D9757: the GP of record's Authenticate step reads a fresh session.
  [`${GP}`]: 'totp-gp',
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
  read('../sql/migrations/202612052238_9812_fund_ledger_retired_account.sql'),
  // D709 (#1774): a receipt also settles a fee line linked to its call line.
  read('../sql/migrations/473_fund_management_fees.sql'),
  // D6238 (#6238): the call list reads each call as corrected.
  read('../sql/migrations/202611152336_6238_capital_call_amendments.sql'),
  // D9757 (#9757): execute records its receipt in the same batch as its job.
  read('../sql/migrations/202612041901_9757_fund_distribution_executions.sql'),
  read('../sql/migrations/202612232310_10900_fund_carry_records.sql'),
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
  (${GP}, 'totp-gp', 'totp', datetime('now'));
INSERT INTO admin_notices (uid, user_id, kind, subject, body, respond_by, status)
  VALUES ('notice-1', ${FROZEN}, 'fees', 'Fees overdue', 'Answer this notice.', datetime('now', '-1 day'), 'overdue');
INSERT INTO user_recovery_state (user_id, cooling_off_until) VALUES (${COOL}, datetime('now', '+1 day'));
INSERT INTO vc_funds (id, name, gp_user_id, carried_interest, management_fee) VALUES
  (1, 'Fund 1', ${GP}, 0.2, 0.02), (2, 'Fund 2', ${OTHER_GP}, 0.2, 0.02);
INSERT INTO limited_partners (id, fund_id, user_id, name, email, commitment_amount, invested_amount, status) VALUES
  (100, 1, ${LP}, 'LP A', 'lp@example.test', 600, 100, 'active'),
  (101, 1, NULL, 'LP B', 'b@lp.example', 400, 100, 'committed');
INSERT INTO projects (id, name, sector) VALUES (1, 'Project', 'ai');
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

const q = (env: any, sql: string, ...b: any[]) => env.__db.prepare(sql).all(...b) as any[];
const one = (env: any, sql: string, ...b: any[]) => env.__db.prepare(sql).get(...b) as any;

/** Everything a fund act could write, except the logs. */
function snapshot(env: any): string {
  const tables = ['vc_funds', 'limited_partners', 'capital_calls', 'fund_capital_calls', 'capital_call_receipts',
    'queue_jobs', 'liquidity_events', 'fund_distributions', 'fund_report_periods', 'fund_ledger_accounts',
    'fund_accounting_periods', 'fund_ledger_entries', 'fund_ledger_lines'];
  return JSON.stringify(tables.map((t) => q(env, `SELECT * FROM ${t} ORDER BY rowid`)));
}

const auditRows = (env: any) => {
  try { return q(env, 'SELECT admin_user_id, action, filters_json FROM admin_audit_log ORDER BY id'); } catch { return []; }
};

/** Each Super Admin act, one request apiece. */
const SUPER_ACTS: Array<[string, string, string, unknown]> = [
  ['issue a call', 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 }],
  ['add an LP with a first call', 'POST', '/api/funds/1/lps', { name: 'New LP', email: 'new@lp.example', commitment_amount: 100, first_call_cents: 5_000 }],
  ['legacy create call', 'POST', '/api/capital/calls', { limited_partner_id: 100, amount: 5 }],
  // D9854: no event named, so the Super Admin sends a key too.
  ['execute a distribution', 'POST', '/api/funds/distributions/execute', { fund_id: 1, proceeds_cents: 100_000, idempotency_key: 'd714-super-act-execute-0001' }],
  ['change the GP of record', 'PATCH', '/api/funds/1', { gp_user_id: OTHER_GP }],
  ['change the carry', 'PATCH', '/api/funds/1', { carried_interest: 0.3 }],
  ['move the Fund I slug onto a fund', 'PATCH', '/api/funds/1', { slug: FUND_I }],
  ['assign the ledger administrator', 'PUT', '/api/fund-ledger/1/administrator', { user_id: LP }],
];

// ── The Super Admin acts ────────────────────────────────────────────────

test('a plain Admin is refused every Super Admin act with super_admin_required, never a code demand, and writes nothing', async () => {
  // Fresh TOTP, TOTP two days old, SMS: whatever the session, the answer is
  // the elevation — a plain Admin is never asked for a code it cannot use.
  for (const session of [undefined, 'stale', 'sms'] as const) {
    for (const [name, method, path, body] of SUPER_ACTS) {
      const env = makeEnv();
      const before = snapshot(env);
      const r = await call(env, { user: ADMIN, session }, method, path, body);
      assert.equal(r.status, 403, `${name} (${session ?? 'fresh'}): ${JSON.stringify(r.body)}`);
      assert.equal(r.body?.code, 'super_admin_required', `${name} (${session ?? 'fresh'}): ${JSON.stringify(r.body)}`);
      assert.equal(snapshot(env), before, `${name} wrote something`);
      assert.equal(auditRows(env).length, 0, `${name} left an audit row`);
    }
  }
});

test('the Super Admin without a TOTP session is refused; with a stale step-up gets step_up_required on every route; fresh, succeeds', async () => {
  for (const [name, method, path, body] of SUPER_ACTS) {
    const env = makeEnv();
    const before = snapshot(env);
    const sms = await call(env, { user: SUPER, session: 'sms' }, method, path, body);
    assert.equal(sms.status, 403, `${name} on SMS: ${JSON.stringify(sms.body)}`);
    assert.equal(sms.body?.detail, 'TOTP required', name);
    const stale = await call(env, { user: SUPER, session: 'stale' }, method, path, body);
    assert.equal(stale.status, 403, `${name} stale: ${JSON.stringify(stale.body)}`);
    assert.equal(stale.body?.code, 'step_up_required', `${name}: the SPA's step-up prompt keys on this code`);
    assert.equal(snapshot(env), before, `${name} wrote something before the bar`);
    const fresh = await call(env, SUPER, method, path, body);
    assert.ok(fresh.status === 200 || fresh.status === 201, `${name} fresh: ${fresh.status} ${JSON.stringify(fresh.body)}`);
    assert.notEqual(snapshot(env), before, `${name} succeeded and wrote nothing`);
  }
});

// ── The Admin acts ──────────────────────────────────────────────────────

test('a plain Admin previews a call and a distribution, records a receipt, marks paid, drafts a report, renames a fund and writes the ledger', async () => {
  const env = makeEnv();
  assert.equal((await call(env, SUPER, 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 })).status, 201);
  const line = one(env, 'SELECT id FROM capital_calls WHERE fund_call_id IS NOT NULL ORDER BY id LIMIT 1');
  const steps: Array<[string, string, unknown, number]> = [
    ['POST', '/api/funds/1/capital-calls/preview', { amount_cents: 1_000 }, 200],
    ['POST', '/api/funds/1/distributions/preview', { proceeds_cents: 1_000 }, 200],
    ['POST', `/api/funds/1/capital-calls/lines/${line.id}/receipts`, { amount_cents: 100, received_on: '2026-01-02', reference: 'WIRE-REF-SECRET' }, 201],
    ['POST', '/api/funds/distributions/700/mark-paid', undefined, 200],
    ['POST', '/api/funds/1/report-periods', { period: 'Q2 2026', period_start: '2026-04-01', period_end: '2026-06-30', narrative: { letter: ['Letter.'] } }, 201],
    ['PATCH', '/api/funds/1', { name: 'Fund One' }, 200],
    ['POST', '/api/fund-ledger/1/accounts', { code: 'CASH', name: 'Cash', category: 'asset' }, 201],
  ];
  for (const [method, path, body, status] of steps) {
    const r = await call(env, ADMIN, method, path, body);
    assert.equal(r.status, status, `${method} ${path}: ${JSON.stringify(r.body)}`);
  }
  assert.equal(one(env, 'SELECT name FROM vc_funds WHERE id = 1').name, 'Fund One');
  assert.equal(one(env, "SELECT status FROM fund_distributions WHERE id = 700").status, 'paid');
  assert.equal(one(env, "SELECT status FROM fund_report_periods WHERE fund_id = 1").status, 'draft');
});

test('a frozen plain Admin\'s receipt, report draft and ledger write get 423 admin_frozen, and write nothing', async () => {
  const env = makeEnv();
  assert.equal((await call(env, SUPER, 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 })).status, 201);
  const line = one(env, 'SELECT id FROM capital_calls WHERE fund_call_id IS NOT NULL ORDER BY id LIMIT 1');
  const before = snapshot(env);
  for (const [method, path, body] of [
    ['POST', `/api/funds/1/capital-calls/lines/${line.id}/receipts`, { amount_cents: 100, received_on: '2026-01-02' }],
    ['POST', '/api/funds/1/report-periods', { period: 'Q2 2026', period_start: '2026-04-01', period_end: '2026-06-30', narrative: { letter: ['L.'] } }],
    ['POST', '/api/fund-ledger/1/accounts', { code: 'CASH', name: 'Cash', category: 'asset' }],
  ] as Array<[string, string, unknown]>) {
    const r = await call(env, FROZEN, method, path, body);
    assert.equal(r.status, 423, `${path}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.code, 'admin_frozen', `${path}: the freeze banner keys on this code`);
    assert.equal(r.body?.notice?.uid, 'notice-1');
  }
  assert.equal(snapshot(env), before);
  // A read stays open to a frozen admin.
  assert.equal((await call(env, FROZEN, 'GET', '/api/funds/1/capital-calls')).status, 200);
});

// ── Support sessions ────────────────────────────────────────────────────

/** One request per act key in the table. */
const EVERY_ACT: Array<[string, string, string, unknown]> = [
  ['capital_call.preview', 'POST', '/api/funds/1/capital-calls/preview', { amount_cents: 1_000 }],
  ['capital_call.issue', 'POST', '/api/funds/1/capital-call', { amount_cents: 1_000 }],
  ['capital_call.receipt', 'POST', '/api/funds/1/capital-calls/lines/1/receipts', { amount_cents: 1, received_on: '2026-01-02' }],
  ['distribution.preview', 'POST', '/api/funds/1/distributions/preview', { proceeds_cents: 1_000 }],
  ['distribution.execute', 'POST', '/api/funds/distributions/execute', { fund_id: 1, proceeds_cents: 1_000 }],
  ['distribution.mark_paid', 'POST', '/api/funds/distributions/700/mark-paid', undefined],
  ['fund_report.draft', 'POST', '/api/funds/1/report-periods', { period: 'Q2 2026', period_start: '2026-04-01', period_end: '2026-06-30', narrative: {} }],
  ['fund.gp_of_record', 'PATCH', '/api/funds/1', { gp_user_id: OTHER_GP }],
  ['fund.slug_fund_i', 'PATCH', '/api/funds/1', { slug: FUND_I }],
  ['fund.economics', 'PATCH', '/api/funds/1', { management_fee: 0.03 }],
  ['fund.write', 'PATCH', '/api/funds/1', { name: 'Renamed' }],
  ['fund_ledger.administrator', 'PUT', '/api/fund-ledger/1/administrator', { user_id: LP }],
  ['fund_ledger.write', 'POST', '/api/fund-ledger/1/accounts', { code: 'CASH', name: 'Cash', category: 'asset' }],
];

test('a support session is refused every act key, as an admin and as the GP of record; its reads still answer', async () => {
  for (const user of [SUPER, ADMIN, GP]) {
    for (const [act, method, path, body] of EVERY_ACT) {
      if (user === GP && act.startsWith('fund_ledger.')) continue; // the GP has no ledger role to act through
      const env = makeEnv();
      const before = snapshot(env);
      const r = await call(env, { user, support: true }, method, path, body);
      assert.equal(r.status, 403, `${act} as ${user}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body?.code, 'support_session_refused', `${act} as ${user}`);
      assert.equal(snapshot(env), before, `${act} as ${user} wrote something`);
    }
  }
  const env = makeEnv();
  assert.equal((await call(env, { user: GP, support: true }, 'GET', '/api/funds/1/capital-calls')).status, 200);
});

// ── The GP of record, a branch, the cool-off ────────────────────────────

test('an institutional GP of record issues, executes and issues a report on their own fund as today, and cannot change its GP of record', async () => {
  const env = makeEnv();
  assert.equal((await call(env, GP, 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 })).status, 201);
  // D9757: in a freshly authenticated session, with the confirmation key the Authenticate step sends.
  assert.equal((await call(env, GP, 'POST', '/api/funds/distributions/execute',
    { fund_id: 1, proceeds_cents: 10_000, idempotency_key: 'gp-confirm-0123456789abcdef' })).status, 200);
  const report = await call(env, GP, 'POST', '/api/funds/1/report-periods',
    { period: 'Q2 2026', period_start: '2026-04-01', period_end: '2026-06-30', narrative: { letter: ['L.'] }, issue: true });
  assert.equal(report.status, 201, JSON.stringify(report.body));
  assert.equal((await call(env, GP, 'PATCH', '/api/funds/1', { carried_interest: 0.25 })).status, 200);
  const before = snapshot(env);
  const r = await call(env, GP, 'PATCH', '/api/funds/1', { gp_user_id: OTHER_GP });
  assert.equal(r.status, 403);
  assert.equal(r.body?.code, 'super_admin_required');
  assert.equal(snapshot(env), before);
  // Sending the GP of record it already has is not a change.
  assert.equal((await call(env, GP, 'PATCH', '/api/funds/1', { gp_user_id: GP, name: 'Same GP' })).status, 200);
});

test('on a branch Worker an admin issues as today, and a support session is still refused', async () => {
  const env = makeEnv({ BRANCH_CODE: 'fr' });
  const r = await call(env, ADMIN, 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const s = await call(env, { user: ADMIN, support: true }, 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 });
  assert.equal(s.status, 403);
  assert.equal(s.body?.code, 'support_session_refused');
});

test('an account in its recovery cool-off gets 423 on a first call and a GP change, while its GET of the fund answers', async () => {
  const env = makeEnv();
  const before = snapshot(env);
  for (const [method, path, body] of [
    ['POST', '/api/funds/1/lps', { name: 'New', email: 'n@lp.example', commitment_amount: 1, first_call_cents: 100 }],
    ['PATCH', '/api/funds/1', { gp_user_id: OTHER_GP }],
  ] as Array<[string, string, unknown]>) {
    const r = await call(env, COOL, method, path, body);
    assert.equal(r.status, 423, `${path}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, 'recovery_cool_off_active');
  }
  assert.equal(snapshot(env), before);
  assert.equal((await call(env, COOL, 'GET', '/api/funds/1')).status, 200);
  // An Admin act on the same route is not paused.
  assert.equal((await call(env, COOL, 'PATCH', '/api/funds/1', { name: 'Renamed in cool-off' })).status, 200);
});

test('moving the Fund I slug: the GP of record is refused, and on a branch Worker every caller is, even with a GP change in the same body', async () => {
  const slugOf = (env: any, id: number) => one(env, 'SELECT slug FROM vc_funds WHERE id = ?', id).slug;
  const env = makeEnv();
  for (const body of [{ slug: FUND_I }, { slug: FUND_I, name: 'Fund 1' }]) {
    const r = await call(env, GP, 'PATCH', '/api/funds/1', body);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body?.code, 'super_admin_required');
  }
  assert.equal(slugOf(env, 1), null);
  // A slug that is not Fund I's stays the GP's, as before.
  assert.equal((await call(env, GP, 'PATCH', '/api/funds/1', { slug: 'fund-one' })).status, 200);
  assert.equal(slugOf(env, 1), 'fund-one');

  const branch = makeEnv({ BRANCH_CODE: 'fr' });
  for (const [who, body] of [
    [SUPER, { slug: FUND_I }], [ADMIN, { slug: FUND_I }], [GP, { slug: FUND_I }],
    [SUPER, { slug: FUND_I, gp_user_id: OTHER_GP }],
  ] as Array<[number, Record<string, unknown>]>) {
    const before = snapshot(branch);
    const r = await call(branch, who, 'PATCH', '/api/funds/1', body);
    assert.equal(r.status, 403, `${who} ${JSON.stringify(body)}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.code, 'super_admin_required', `${who} ${JSON.stringify(body)}`);
    assert.equal(snapshot(branch), before);
  }
  // The branch's own GP change still stands as today.
  assert.equal((await call(branch, ADMIN, 'PATCH', '/api/funds/1', { gp_user_id: OTHER_GP })).status, 200);
});

test('the Super Admin moves the Fund I slug off a fund too, and the act is audited under its own key', async () => {
  const env = makeEnv();
  env.__db.prepare("UPDATE vc_funds SET slug = ? WHERE id = 1").run(FUND_I);
  const r = await call(env, SUPER, 'PATCH', '/api/funds/1', { slug: null });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(one(env, 'SELECT slug FROM vc_funds WHERE id = 1').slug, null);
  assert.deepEqual(auditRows(env).map((a: any) => a.action), ['fund_admin.fund.slug_fund_i']);
});

// ── The audit ───────────────────────────────────────────────────────────

test('each admin act writes one fund_admin.<act> row with no bank text; mark-paid logs its activity; control changes keep old and new', async () => {
  const env = makeEnv();
  assert.equal((await call(env, SUPER, 'POST', '/api/funds/1/capital-call', { amount_cents: 100_000 })).status, 201);
  const line = one(env, 'SELECT id FROM capital_calls WHERE fund_call_id IS NOT NULL ORDER BY id LIMIT 1');
  assert.equal((await call(env, ADMIN, 'POST', `/api/funds/1/capital-calls/lines/${line.id}/receipts`,
    { amount_cents: 100, received_on: '2026-01-02', reference: 'WIRE-REF-SECRET' })).status, 201);
  assert.equal((await call(env, ADMIN, 'POST', '/api/funds/distributions/700/mark-paid')).status, 200);
  assert.equal((await call(env, SUPER, 'PATCH', '/api/funds/1', { gp_user_id: OTHER_GP })).status, 200);
  assert.equal((await call(env, SUPER, 'PATCH', '/api/funds/1', { carried_interest: 0.3 })).status, 200);

  const rows = auditRows(env);
  assert.deepEqual(rows.map((r) => [r.admin_user_id, r.action]), [
    [SUPER, 'fund_admin.capital_call.issue'],
    [ADMIN, 'fund_admin.capital_call.receipt'],
    [ADMIN, 'fund_admin.distribution.mark_paid'],
    [SUPER, 'fund_admin.fund.gp_of_record'],
    [SUPER, 'fund_admin.fund.economics'],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /WIRE-REF-SECRET/, 'a receipt reference reached the audit row');
  const receipt = JSON.parse(rows[1].filters_json);
  assert.equal(receipt.act, 'capital_call.receipt');
  assert.equal(receipt.fund_id, 1);
  assert.equal(receipt.amount_cents, 100);
  assert.deepEqual(JSON.parse(rows[3].filters_json).changes, { gp_user_id: { from: GP, to: OTHER_GP } });
  assert.deepEqual(JSON.parse(rows[4].filters_json).changes, { carried_interest: { from: 0.2, to: 0.3 } });

  const paid = q(env, "SELECT user_id, metadata FROM activity_logs WHERE action_type = 'distribution_marked_paid'");
  assert.equal(paid.length, 1);
  assert.deepEqual(JSON.parse(paid[0].metadata), { fund_id: 1, lp_id: 100, amount_cents: 5000 });
  const updated = q(env, "SELECT metadata FROM activity_logs WHERE action_type = 'fund_updated' ORDER BY id")
    .map((r) => JSON.parse(r.metadata));
  assert.deepEqual(updated.map((m) => m.fields.filter((f: string) => f !== 'updated_at')), [['gp_user_id'], ['carried_interest']]);
});

test('D1161: a carry change keeps its reason on the audit row; a bad reason is refused before the gate and writes nothing', async () => {
  const env = makeEnv();
  // Checked before the gate: a plain Admin with a bad reason is told about the reason, not asked to step up.
  for (const [as, reason] of [[SUPER, 'short'], [SUPER, 'x'.repeat(501)], [SUPER, 42], [ADMIN, '   too short   ']] as const) {
    const r = await call(env, as, 'PATCH', '/api/funds/1', { carried_interest: 0.3, reason });
    assert.equal(r.status, 400, `${JSON.stringify(reason)}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, 'reason_invalid');
  }
  assert.equal(one(env, 'SELECT carried_interest FROM vc_funds WHERE id = 1').carried_interest, 0.2);
  assert.equal(auditRows(env).length, 0);
  // A reason is no permission: a plain Admin is still refused the act.
  assert.equal((await call(env, ADMIN, 'PATCH', '/api/funds/1', { carried_interest: 0.3, reason: 'Side letter agreed at close.' })).body?.code, 'super_admin_required');

  const r = await call(env, SUPER, 'PATCH', '/api/funds/1', { carried_interest: 0.3, reason: '  Side letter agreed at close.  ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.fund.carried_interest, 0.3);
  assert.equal('reason' in r.body.fund, false, 'the reason was written to the fund');
  const rows = auditRows(env);
  assert.deepEqual(rows.map((a: any) => a.action), ['fund_admin.fund.economics']);
  assert.equal(JSON.parse(rows[0].filters_json).reason, 'Side letter agreed at close.');
  const activity = q(env, "SELECT metadata FROM activity_logs WHERE action_type = 'fund_updated'").map((m) => JSON.parse(m.metadata));
  assert.equal(activity.at(-1).reason, 'Side letter agreed at close.');
});

test('a GP of record\'s own act leaves no admin audit row; the mark-paid activity row is written for every caller', async () => {
  const env = makeEnv();
  assert.equal((await call(env, GP, 'POST', '/api/funds/distributions/700/mark-paid')).status, 200);
  assert.equal(auditRows(env).length, 0);
  assert.equal(q(env, "SELECT 1 FROM activity_logs WHERE action_type = 'distribution_marked_paid' AND user_id = ?", GP).length, 1);
});

// ── #1774's fee acts (PR 2), through D709's own harness ──────────────────

const FEE_TERMS = { fee_start_date: fees.FEE_START, investment_period_end: '2099-12-31', lpa_reference: 'LPA §8.1 (synthetic)' };
const FEE_FROZEN = 3;

/** D709's fixture, plus a plain Admin holding an overdue notice (D135). */
function feeEnv(): any {
  const env = fees.makeEnv();
  env.__db.exec(stripForeignKeys(read('../sql/migrations/264_admin_notices.sql')));
  env.__db.exec(`
INSERT INTO users (id, email, name, role, is_active, kyc_status) VALUES (${FEE_FROZEN}, 'frozen@example.test', 'Frozen Admin', 'admin', 1, 'approved');
INSERT INTO user_sessions (user_id, jti, factor, assurance_level) VALUES (${FEE_FROZEN}, 'totp-${FEE_FROZEN}', 'totp', 'totp');
INSERT INTO admin_notices (uid, user_id, kind, subject, body, respond_by, status)
  VALUES ('notice-fee', ${FEE_FROZEN}, 'fees', 'Fees overdue', 'Answer this notice.', datetime('now', '-1 day'), 'overdue');`);
  return env;
}
const feeRows = (env: any) => JSON.stringify(['fund_mgmt_fee_terms', 'fund_lp_admissions', 'fund_fee_periods']
  .map((t) => q(env, `SELECT * FROM ${t} ORDER BY rowid`)));
const totp = (user: number) => ({ jti: `totp-${user}` });

test('a support session\'s fee write gets support_session_refused, as an admin and as the GP of record, and writes nothing', async () => {
  const env = feeEnv();
  const draft = await fees.call(env, fees.GP, '/api/fund-fees/1/terms', { method: 'POST', body: FEE_TERMS });
  assert.equal(draft.status, 201);
  const before = feeRows(env);
  for (const user of [fees.GP, fees.ADMIN, fees.SUPER]) {
    for (const [path, body] of [
      ['/api/fund-fees/1/terms', FEE_TERMS],
      [`/api/fund-fees/1/terms/${draft.body.uid}/confirm`, undefined],
      ['/api/fund-fees/1/lps/100/admission', { admitted_on: fees.FEE_START, source: 'memo' }],
    ] as Array<[string, unknown]>) {
      const method = path.endsWith('/admission') ? 'PUT' : 'POST';
      const r = await fees.call(env, user, path, { method, body, claims: { impersonated_by: fees.SUPER } });
      assert.equal(r.status, 403, `${user} ${path}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body?.code, 'support_session_refused', `${user} ${path}`);
    }
  }
  assert.equal(feeRows(env), before);
});

test('a frozen plain Admin\'s fee write gets 423 admin_frozen and writes nothing', async () => {
  const env = feeEnv();
  const before = feeRows(env);
  for (const [method, path, body] of [
    ['POST', '/api/fund-fees/1/terms', FEE_TERMS],
    ['PUT', '/api/fund-fees/1/lps/100/admission', { admitted_on: fees.FEE_START, source: 'memo' }],
  ] as Array<[string, string, unknown]>) {
    const r = await fees.call(env, FEE_FROZEN, path, { method, body, claims: totp(FEE_FROZEN) });
    assert.equal(r.status, 423, `${path}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.code, 'admin_frozen', path);
  }
  assert.equal(feeRows(env), before);
});

test('fee acts: a plain Admin prepares and is refused confirm with no code demand; the Super Admin confirms; each admin act is audited once', async () => {
  const env = feeEnv();
  const draft = await fees.call(env, fees.ADMIN, '/api/fund-fees/1/terms', { method: 'POST', body: FEE_TERMS, claims: totp(fees.ADMIN) });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  // A write the fee service refuses passes the gate and leaves no audit row.
  const invalid = await fees.call(env, fees.ADMIN, '/api/fund-fees/1/net-invested', { method: 'POST', body: {}, claims: totp(fees.ADMIN) });
  assert.ok(invalid.status >= 400 && invalid.status < 500 && invalid.status !== 403, JSON.stringify(invalid));
  const refused = await fees.call(env, fees.ADMIN, `/api/fund-fees/1/terms/${draft.body.uid}/confirm`, { method: 'POST', claims: totp(fees.ADMIN) });
  assert.deepEqual([refused.status, refused.body?.code], [403, 'super_admin_required']);
  const ok = await fees.call(env, fees.SUPER, `/api/fund-fees/1/terms/${draft.body.uid}/confirm`, { method: 'POST', claims: totp(fees.SUPER) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // The GP of record's own write leaves no admin row.
  assert.equal((await fees.call(env, fees.GP, '/api/fund-fees/1/lps/100/admission',
    { method: 'PUT', body: { admitted_on: fees.FEE_START, source: 'memo' } })).status, 200);
  assert.deepEqual(auditRows(env).map((a: any) => [a.admin_user_id, a.action]),
    [[fees.ADMIN, 'fund_admin.fee.write'], [fees.SUPER, 'fund_admin.fee_terms.confirm']]);
  assert.equal(JSON.parse(auditRows(env)[1].filters_json).fund_id, 1);
});

test('on a branch Worker an admin is still refused the fee\'s Super Admin acts, as before the table; the GP of record confirms', async () => {
  const env = feeEnv();
  env.BRANCH_CODE = 'fr';
  const draft = await fees.call(env, fees.GP, '/api/fund-fees/1/terms', { method: 'POST', body: FEE_TERMS });
  assert.equal(draft.status, 201);
  for (const user of [fees.ADMIN, fees.SUPER]) {
    const r = await fees.call(env, user, `/api/fund-fees/1/terms/${draft.body.uid}/confirm`, { method: 'POST', claims: totp(user) });
    assert.deepEqual([r.status, r.body?.code], [403, 'super_admin_required'], `${user}: ${JSON.stringify(r.body)}`);
  }
  assert.equal(one(env, 'SELECT status FROM fund_mgmt_fee_terms').status, 'draft');
  assert.equal((await fees.call(env, fees.GP, `/api/fund-fees/1/terms/${draft.body.uid}/confirm`, { method: 'POST' })).status, 200);
});

test('D4812 follow-up: a new GP of record is an existing, active account; checked only after the Super Admin gate', async () => {
  const env = makeEnv();
  env.__db.exec(`INSERT INTO users (id, email, name, role, is_active, investor_tier, investor_subscription_status, kyc_status)
    VALUES (77, 'gone@example.test', 'Inactive GP', 'investor', 0, 'institutional', 'active', 'approved');`);
  const gpOf = () => env.__db.prepare('SELECT gp_user_id FROM vc_funds WHERE id = 1').get().gp_user_id;
  for (const bad of [999999, 77, '41x', 0, -1]) {
    const r = await call(env, SUPER, 'PATCH', '/api/funds/1', { gp_user_id: bad });
    assert.deepEqual([r.status, r.body?.error], [400, 'gp_account_invalid'], String(bad));
    assert.equal(gpOf(), GP, 'nothing written');
  }
  // A plain Admin is refused by the gate first, so the refusal says nothing about which accounts exist.
  const admin = await call(env, ADMIN, 'PATCH', '/api/funds/1', { gp_user_id: 999999 });
  assert.deepEqual([admin.status, admin.body?.code], [403, 'super_admin_required']);
  // Any active account may be named, any role; and no GP stays allowed.
  assert.equal((await call(env, SUPER, 'PATCH', '/api/funds/1', { gp_user_id: OTHER_GP })).status, 200);
  assert.equal(gpOf(), OTHER_GP);
  assert.equal((await call(env, SUPER, 'PATCH', '/api/funds/1', { gp_user_id: null })).status, 200);
  assert.equal(gpOf(), null);
});
