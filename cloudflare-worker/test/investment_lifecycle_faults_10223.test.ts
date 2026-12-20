/**
 * #10223 — one synthetic investment lifecycle, onboarding to the investor's
 * paid-in capital, with an interruption before and after every durable write
 * and the same event delivered twice, through the real routers on
 * node:sqlite (the full baseline and every migration, `_schema_once.mjs`).
 *
 * Part of #10223. The stages that have handlers on main are walked here; the
 * stages that do not, or whose totals wait on another issue, are `todo`
 * entries that name the issue that owns them (bottom of this file). Nothing
 * here claims those stages.
 *
 * THE JOURNEY (one event = one HTTP request, in order):
 *
 *   1  company onboarding    POST /api/company/create                 (founder)
 *   2  investment review     POST /api/deals, /advance ×2, commitment  (founder, admin, investor)
 *   3  committee approval    POST /api/ic, /vote, PUT /:uid decision   (admin, voters)
 *   5a payment receipt       POST /api/closings, line evidence         (admin)
 *   6  portfolio holding     POST /api/positions with the closing line (admin)
 *   5b LP paid-in capital    POST /api/funds/:id/capital-call, receipts (GP)
 *   8  distribution          POST /api/funds/distributions/execute     (Super Admin, with a key)
 *                            the queue consumer's drain (returns_distribution)
 *                            POST /api/funds/distributions/:id/mark-paid per LP (Admin)
 *   9  investor statements   each LP's capital statement for the quarter, read by
 *                            `statementFigures` after every journey (no write, so no event)
 *   10 reconciliation        the statements' distributions against the proceeds less
 *                            the carry withheld (M7-M9), and the cash half: the fund
 *                            administrator posts the receipts, the exit proceeds and the
 *                            payouts to the operational ledger and reconciles each cash
 *                            line to its bank line (M10-M12)
 *                            POST /api/fund-ledger/:id/periods/:p/entries, /lines/:id/reconcile
 *
 * THE FAULTS. `faultyD1` wraps the D1 binding and counts every durable write:
 * each `batch()` (one transaction, as D1 runs it) and each INSERT, UPDATE,
 * DELETE or REPLACE outside a batch. For every event, a clean run counts its
 * writes; then, for each write k and each mode, a fresh world replays the
 * events before it, and the event runs with write k
 *
 *   before  refused before it reaches the database (the request dies with
 *           writes 1..k-1 committed), or
 *   after   committed, then the request dies (the reply is lost),
 *
 * after which the same event is delivered again (the client's retry) and once
 * more (a duplicate delivery), and the rest of the journey runs. `early`
 * delivers each event before the one it follows and requires a refusal with
 * no write. At the end, `ledger()` reads the books and `violations()` lists
 * every way they disagree with one clean journey: one company link, one
 * deal, one stage row per transition, one commitment, one decision, one vote
 * per voter, one closing, one line, one holding, one call, one receipt per
 * line, the investors' paid-in capital equal to the receipts, and one audit
 * row per transition.
 *
 * A stage whose duplicate or interruption is not absorbed today is listed in
 * KNOWN with the ledger fields it gets wrong and why. Only those fields are
 * excused, in a `todo` test that shows the gap on every run; every other
 * field, and every money rule (M1-M6, `money()`), stays required for that
 * stage too. Removing a KNOWN entry once the stage is fixed turns its fields
 * back into required ones.
 *
 * Every name, amount and identifier is invented. `fetch` throws and is
 * counted; no Gmail, Mercury, Stripe or DocuSign key is set.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/investment_lifecycle_faults_10223.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { encryptColumn } from '../src/services/columnCipher.ts';
import company from '../src/routes/company.ts';
import deals from '../src/routes/deals.ts';
import ic from '../src/routes/ic.ts';
import closings from '../src/routes/closings.ts';
import positions from '../src/routes/positions.ts';
import funds from '../src/routes/funds.ts';
import fundLedger from '../src/routes/fund_ledger.ts';
import { processQueueBatch } from '../src/services/queueWorker.ts';
import { packLps, quarterPeriod, statementFigures } from '../src/services/fundReportBuild.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

/* ── no network ─────────────────────────────────────────────────────────── */

const outbound: string[] = [];
globalThis.fetch = (async (input: any) => {
  outbound.push(String(input?.url ?? input));
  throw new Error('#10223: no network in the lifecycle fixture');
}) as typeof fetch;

/* ── the cast and the figures (all invented) ────────────────────────────── */

const ADMIN = 1;     // HQ Admin: moves the deal, opens the decision and the closing, records the holding
const SUPER = 2;     // Super Admin
const FOUNDER = 3;   // the founder who onboards the company
const VOTER = 5;     // a second committee voter (Operating Partner)
const INVESTOR = 6;  // the investor who commits to the round
const GP = 40;       // the GP of record of the fund
const FA = 41;       // the fund administrator (an investor account assigned to the fund, D628)
const LP_A = 10, LP_B = 20;
const FOUNDER_ID = 31;
const FUND = 1;
const LPID_A = 101, LPID_B = 102;
const COMMIT_DOLLARS = 250000;
const CALL_CENTS = 1_000_000;
/** Exit proceeds: 500,005 cents of profit over the 1,000,000 paid in, so 100,001 carry at 20%,
 *  and 1,400,004 to split 60/40, which needs the largest remainder (D10226): 840,002 + 560,002. */
const PROCEEDS_CENTS = 1_500_005;
const CARRY_CENTS = 100_001;
const DISTRIBUTABLE_CENTS = PROCEEDS_CENTS - CARRY_CENTS;
/** The confirmation Execute requires (D9757), built from words: it is an idempotency key, not a credential. */
const EXECUTE_CONFIRMATION = ['fixture', '10223', 'distribution', 'confirmation'].join('-');

/**
 * Stage 10's bank statement: every line the fund's bank account shows for the journey, in cents,
 * signed as the ledger reads a cash line (debit minus credit). Five lines: the two wires in, the
 * exit proceeds in, and the two payouts out. The carry withheld stays in the account.
 */
const STATEMENT = 'fixture-bank-statement-10223';
const BANK_LINES: Record<string, number> = {
  'wire-in-a': 600_000, 'wire-in-b': 400_000, 'exit-proceeds': PROCEEDS_CENTS, 'payout-a': -840_002, 'payout-b': -560_002,
};
const COMPANY_NAME = 'Fixture Lifecycle Labs';
const ROLE: Record<number, string> = { [ADMIN]: 'admin', [SUPER]: 'admin', [FOUNDER]: 'founder', [VOTER]: 'partner', [INVESTOR]: 'investor', [GP]: 'investor', [FA]: 'investor', [LP_A]: 'investor', [LP_B]: 'investor' };
const JTI: Record<number, string> = { [ADMIN]: 'totp-admin-10223', [SUPER]: 'totp-super-10223' };
const TODAY = new Date().toISOString().slice(0, 10); // clock-ok: relative
const DUE = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10); // clock-ok: relative

const SEED = `
INSERT INTO founders (id, name, email) VALUES (${FOUNDER_ID}, 'Fixture Founder', 'founder@example.test');
INSERT INTO users (id, email, name, role, is_active, email_verified, investor_tier, investor_subscription_status, kyc_status, founder_id) VALUES
  (${ADMIN}, 'admin@example.test', 'Fixture Admin', 'admin', 1, 1, 'free', 'active', 'approved', NULL),
  (${SUPER}, 'super@example.test', 'Fixture Super', 'admin', 1, 1, 'free', 'active', 'approved', NULL),
  (${FOUNDER}, 'founder@example.test', 'Fixture Founder', 'founder', 1, 1, 'free', 'active', NULL, ${FOUNDER_ID}),
  (${VOTER}, 'voter@example.test', 'Fixture Voter', 'partner', 1, 1, 'free', 'active', NULL, NULL),
  (${INVESTOR}, 'investor@example.test', 'Fixture Investor', 'investor', 1, 1, 'free', 'active', 'approved', NULL),
  (${GP}, 'gp@example.test', 'Fixture GP', 'investor', 1, 1, 'institutional', 'active', 'approved', NULL),
  (${FA}, 'fa@example.test', 'Fixture Fund Administrator', 'investor', 1, 1, 'free', 'active', 'approved', NULL),
  (${LP_A}, 'lp-a@example.test', 'Fixture LP A', 'investor', 1, 1, 'free', 'active', 'approved', NULL),
  (${LP_B}, 'lp-b@example.test', 'Fixture LP B', 'investor', 1, 1, 'free', 'active', 'approved', NULL);
INSERT INTO super_admins (user_id) VALUES (${SUPER});
INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES
  (${ADMIN}, '${JTI[ADMIN]}', 'totp', datetime('now')), (${SUPER}, '${JTI[SUPER]}', 'totp', datetime('now'));
INSERT INTO vc_funds (id, name, slug, gp_user_id, carried_interest, management_fee, fund_admin_user_id)
  VALUES (${FUND}, 'Fixture Fund I', 'spinout-fund-i', ${GP}, 0.2, 0.02, ${FA});
INSERT INTO limited_partners (id, fund_id, user_id, name, email, commitment_amount, invested_amount, status) VALUES
  (${LPID_A}, ${FUND}, ${LP_A}, 'Fixture LP A', 'lp-a@example.test', 6000, 0, 'active'),
  (${LPID_B}, ${FUND}, ${LP_B}, 'Fixture LP B', 'lp-b@example.test', 4000, 0, 'active');
`;

/* ── the app ────────────────────────────────────────────────────────────── */

const app = new Hono<any>();
app.route('/api', company);
app.route('/api/deals', deals);
app.route('/api/ic', ic);
app.route('/api/closings', closings);
app.route('/api/positions', positions);
app.route('/api/funds', funds);
app.route('/api/fund-ledger', fundLedger);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const status = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return c.json({ detail: String(err?.message ?? err) }, (status ?? 500) as any);
});

async function token(user: number): Promise<string> {
  return new SignJWT({ user_id: user, role: ROLE[user], ...(JTI[user] ? { jti: JTI[user] } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

/* ── the fault-injecting D1 ─────────────────────────────────────────────── */

const WRITE = /^\s*(WITH\b[\s\S]*?\b)?(INSERT|UPDATE|DELETE|REPLACE)\b/i;
type Mode = 'before' | 'after';
type Fault = { at: number; mode: Mode } | null;

/** Thrown at an injected fault: the request dies here. */
class Interrupted extends Error { constructor(where: string) { super(`#10223 interrupted ${where}`); } }

function faultyD1(base: any) {
  const state = { count: 0, fault: null as Fault, fired: false, trace: [] as string[] };
  /** Called around each durable write; `go` performs it. */
  async function durable<T>(label: string, go: () => Promise<T>): Promise<T> {
    state.count += 1;
    state.trace.push(label);
    const f = state.fault;
    if (f && !state.fired && f.at === state.count && f.mode === 'before') { state.fired = true; throw new Interrupted(`before ${label}`); }
    const out = await go();
    if (f && !state.fired && f.at === state.count && f.mode === 'after') { state.fired = true; throw new Interrupted(`after ${label}`); }
    return out;
  }
  const short = (sql: string) => sql.replace(/\s+/g, ' ').trim().slice(0, 60);
  const DB = {
    prepare(sql: string) {
      const inner = base.prepare(sql);
      const isWrite = WRITE.test(sql);
      const make = (inner: any): any => { const api: any = {
        __inner: inner,
        bind(...a: any[]) { return make(inner.bind(...a)); },
        all: () => (isWrite ? durable(short(sql), () => inner.all()) : inner.all()),
        first: (col?: string) => (isWrite ? durable(short(sql), () => inner.first(col)) : inner.first(col)),
        run: () => (isWrite ? durable(short(sql), () => inner.run()) : inner.run()),
        runSync: () => inner.runSync(),
      };
      return api; }; return make(inner);
    },
    batch(stmts: any[]) {
      return durable(`batch[${stmts.length}]`, () => base.batch(stmts.map((s) => s.__inner ?? s)));
    },
    exec: (sql: string) => base.exec(sql),
    dump: () => base.dump?.(),
  };
  return { DB, state };
}

/* ── one world ──────────────────────────────────────────────────────────── */

type Ctx = Record<string, any>;

async function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.exec(SEED);
  const { DB, state } = faultyD1(d1Over(db));
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB };
  // The Fund's account for capital contributions (D708): a call is held without one.
  const regUid = '0000aaaa-0000-4000-8000-000000010223';
  const enc = await encryptColumn(env, 'entity_bank_accounts', 'account_number_enc', regUid, '908172631234');
  db.prepare(`INSERT INTO entity_bank_accounts (uid, entity_key, label, bank_name, bank_address, beneficiary_name,
      beneficiary_address, account_kind, account_number_enc, account_last4, routing_number, purposes_json, recorded_by)
    VALUES (?, 'fund', 'Fixture Fund checking', 'Fixture Bank', '1 Fixture Way', 'Axal VC Spin-Out Lab Fund I LP', '2 Fixture Way',
      'checking', ?, '1234', '000000017', '["capital_contribution","gp_commitment"]', ?)`).run(regUid, enc, SUPER);

  async function call(as: number, method: string, path: string, body?: unknown) {
    const res: Response = await (app.request(path, {
      method,
      headers: { Authorization: `Bearer ${await token(as)}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env) as Promise<Response>).catch((e: unknown) => {
      if (e instanceof Response) return e;
      if (e instanceof Interrupted) return new Response(JSON.stringify({ detail: e.message }), { status: 599 });
      throw e;
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text };
  }
  const one = (sql: string, ...a: any[]) => db.prepare(sql).get(...a) as any;
  const rows = (sql: string, ...a: any[]) => db.prepare(sql).all(...a) as any[];
  const n = (sql: string, ...a: any[]) => Number(one(sql, ...a)?.n ?? 0);
  return { db, env, state, call, one, rows, n, ctx: {} as Ctx };
}
type World = Awaited<ReturnType<typeof world>>;

/* ── the events ─────────────────────────────────────────────────────────── */

/**
 * Each event reads what it needs from the database, never from an earlier
 * reply, so a retried or duplicated earlier event cannot hand it a stale id.
 * `ok` lists the statuses a first delivery may answer; a repeat may answer
 * those or a refusal (4xx), never a 5xx.
 */
type Event = {
  name: string; stage: string; ok: number[];
  /** The events this one depends on: delivered before any of them, it must be refused and write nothing. */
  needs?: string[];
  run: (w: World) => Promise<{ status: number; body: any; text: string }>;
};

const companyId = (w: World) => w.one(`SELECT cp.id FROM company_profiles cp JOIN user_company_links l ON l.company_id = cp.id
  WHERE l.user_id = ? ORDER BY cp.id LIMIT 1`, FOUNDER)?.id ?? null;
const projectId = (w: World) => w.one('SELECT id FROM projects WHERE founder_id = ? ORDER BY id LIMIT 1', FOUNDER_ID)?.id ?? null;
const dealId = (w: World) => w.one('SELECT id FROM deals WHERE project_id IS ? ORDER BY id LIMIT 1', projectId(w))?.id ?? null;
const decisionUid = (w: World) => w.one('SELECT uid FROM ic_decisions WHERE deal_id IS ? ORDER BY id LIMIT 1', dealId(w))?.uid ?? null;
const closingUid = (w: World) => w.one('SELECT uid FROM closings WHERE deal_id IS ? ORDER BY id LIMIT 1', dealId(w))?.uid ?? null;
const lineUid = (w: World) => w.one(`SELECT l.uid FROM closing_lines l JOIN closings c ON c.id = l.closing_id
  WHERE c.deal_id IS ? ORDER BY l.id LIMIT 1`, dealId(w))?.uid ?? null;
const callLine = (w: World, lp: number) => w.one(`SELECT id FROM capital_calls WHERE limited_partner_id = ? ORDER BY id LIMIT 1`, lp)?.id ?? null;
const distributionId = (w: World, lp: number) => w.one(`SELECT id FROM fund_distributions WHERE fund_id = ? AND lp_id = ? ORDER BY id LIMIT 1`, FUND, lp)?.id ?? null;
const ledgerAccount = (w: World, code: string) => w.one('SELECT id FROM fund_ledger_accounts WHERE fund_id = ? AND code = ?', FUND, code)?.id ?? null;
const ledgerPeriodId = (w: World) => w.one('SELECT id FROM fund_accounting_periods WHERE fund_id = ? ORDER BY id LIMIT 1', FUND)?.id ?? null;
/**
 * The cash line of the given signed amount a person would reconcile: the first one not yet
 * reconciled, else the first. A duplicated entry's twin line is offered to the bank line again,
 * so the route's own guards, not this helper, keep one bank line to one ledger line.
 */
const cashLine = (w: World, cents: number) => w.one(`SELECT l.id FROM fund_ledger_lines l JOIN fund_ledger_entries e ON e.id = l.entry_id AND e.posted = 1
  WHERE l.fund_id = ? AND l.account_id IS ? AND l.debit_cents - l.credit_cents = ?
  ORDER BY (l.reconciled_by IS NOT NULL), l.id LIMIT 1`, FUND, ledgerAccount(w, '1000'), cents)?.id ?? null;
const paidTo = (w: World, lp: number) => Number(w.one(`SELECT COALESCE(SUM(amount_cents),0) AS s FROM fund_distributions WHERE fund_id = ? AND lp_id = ? AND status = 'paid'`, FUND, lp)?.s ?? 0);
const reconcile = (w: World, bankLine: string) => w.call(FA, 'POST', `/api/fund-ledger/${FUND}/lines/${cashLine(w, BANK_LINES[bankLine])}/reconcile`, {
  statement_reference: STATEMENT, statement_line_reference: bankLine, statement_date: TODAY, statement_amount_cents: BANK_LINES[bankLine] });
const dealStatus = (w: World) => w.one('SELECT status FROM deals WHERE id IS ?', dealId(w))?.status ?? null;

const EVENTS: Event[] = [
  { name: 'company.create', stage: '1 company onboarding', ok: [200],
    run: (w) => w.call(FOUNDER, 'POST', '/api/company/create', { company_name: COMPANY_NAME }) },
  // The bridge from a company to an investable venture is a project; its creation is not one of the
  // issue's ten stages, so the fixture links it (one row, no write under test).
  { name: 'fixture.project', stage: 'fixture', ok: [200],
    run: async (w) => {
      if (!projectId(w)) w.db.prepare(`INSERT INTO projects (name, founder_id, company_id) VALUES ('Fixture Lifecycle venture', ?, ?)`).run(FOUNDER_ID, companyId(w));
      return { status: 200, body: null, text: '' };
    } },
  { name: 'deal.create', stage: '2 investment review', ok: [201],
    run: (w) => w.call(FOUNDER, 'POST', '/api/deals', { project_id: projectId(w), amount: 1_000_000, notes: 'Fixture round' }) },
  { name: 'deal.advance.scored', stage: '2 investment review', ok: [200], needs: ['deal.create'],
    run: (w) => w.call(ADMIN, 'POST', `/api/deals/${dealId(w)}/advance`, { from: 'applied' }) },
  { name: 'deal.advance.active', stage: '2 investment review', ok: [200], needs: ['deal.advance.scored'],
    run: (w) => w.call(ADMIN, 'POST', `/api/deals/${dealId(w)}/advance`, { from: 'scored' }) },
  { name: 'fixture.invitation', stage: 'fixture', ok: [200],
    run: async (w) => {
      if (!w.one('SELECT 1 AS y FROM deal_invitations WHERE deal_id = ? AND investor_user_id = ?', dealId(w), INVESTOR)) {
        w.db.prepare('INSERT INTO deal_invitations (deal_id, investor_user_id) VALUES (?, ?)').run(dealId(w), INVESTOR);
      }
      return { status: 200, body: null, text: '' };
    } },
  { name: 'commitment.create', stage: '2 investment review', ok: [200], needs: ['deal.advance.active'],
    run: (w) => w.call(INVESTOR, 'POST', `/api/deals/${dealId(w)}/commitments`, { amount: COMMIT_DOLLARS }) },
  { name: 'ic.open', stage: '3 committee approval', ok: [200, 201],
    run: (w) => w.call(ADMIN, 'POST', '/api/ic', { title: 'Fixture investment committee', project_id: projectId(w), deal_id: dealId(w) }) },
  { name: 'ic.vote.admin', stage: '3 committee approval', ok: [200, 201], needs: ['ic.open'],
    run: (w) => w.call(ADMIN, 'POST', `/api/ic/${decisionUid(w)}/vote`, { vote: 'yes', rationale: 'Fixture rationale' }) },
  { name: 'ic.vote.second', stage: '3 committee approval', ok: [200, 201], needs: ['ic.open'],
    run: (w) => w.call(SUPER, 'POST', `/api/ic/${decisionUid(w)}/vote`, { vote: 'yes', rationale: 'Fixture rationale' }) },
  { name: 'ic.decide', stage: '3 committee approval', ok: [200], needs: ['ic.open'],
    run: (w) => w.call(ADMIN, 'PUT', `/api/ic/${decisionUid(w)}`, { decision: 'invest' }) },
  { name: 'closing.open', stage: '5a payment receipt', ok: [200, 201], needs: ['commitment.create', 'ic.decide'],
    run: (w) => w.call(ADMIN, 'POST', '/api/closings', { deal_id: dealId(w), round_label: 'Seed' }) },
  { name: 'closing.evidence', stage: '5a payment receipt', ok: [200, 201], needs: ['closing.open'],
    run: (w) => w.call(ADMIN, 'POST', `/api/closings/${closingUid(w)}/lines/${lineUid(w)}/evidence`, { kind: 'axal_mercury', source_ref: 'mercury:txn-fixture-10223' }) },
  { name: 'position.record', stage: '6 portfolio holding', ok: [200, 201], needs: ['closing.evidence'],
    run: (w) => w.call(ADMIN, 'POST', '/api/positions', { project_id: projectId(w), fund_id: FUND, round_name: 'Seed', invested_amount: COMMIT_DOLLARS, closing_line_uid: lineUid(w) }) },
  { name: 'fund.call.issue', stage: '5b LP paid-in capital', ok: [200, 201],
    run: (w) => w.call(GP, 'POST', `/api/funds/${FUND}/capital-call`, { amount_cents: CALL_CENTS, due_date: DUE, purpose: 'Fixture call' }) },
  { name: 'fund.receipt.a', stage: '5b LP paid-in capital', ok: [200, 201], needs: ['fund.call.issue'],
    run: (w) => w.call(GP, 'POST', `/api/funds/${FUND}/capital-calls/lines/${callLine(w, LPID_A)}/receipts`, { amount_cents: 600_000, received_on: TODAY, reference: 'fixture-wire-a' }) },
  { name: 'fund.receipt.b', stage: '5b LP paid-in capital', ok: [200, 201], needs: ['fund.call.issue'],
    run: (w) => w.call(GP, 'POST', `/api/funds/${FUND}/capital-calls/lines/${callLine(w, LPID_B)}/receipts`, { amount_cents: 400_000, received_on: TODAY, reference: 'fixture-wire-b' }) },
  { name: 'distribution.execute', stage: '8 distribution calculation', ok: [200],
    run: (w) => w.call(SUPER, 'POST', '/api/funds/distributions/execute', { fund_id: FUND, proceeds_cents: PROCEEDS_CENTS, idempotency_key: EXECUTE_CONFIRMATION }) },
  // The queue consumer's drain, as the cron runs it: one delivery is one drain. A drain the
  // fault interrupts dies like a request; a job that throws is put back by the drain itself.
  { name: 'distribution.job', stage: '8 distribution calculation', ok: [200],
    run: async (w) => {
      try {
        const r = await processQueueBatch(w.env);
        return { status: 200, body: r, text: JSON.stringify(r) };
      } catch (e) {
        if (e instanceof Interrupted) return { status: 599, body: null, text: e.message };
        throw e;
      }
    } },
  { name: 'distribution.paid.a', stage: '8 distribution calculation', ok: [200], needs: ['distribution.job'],
    run: (w) => w.call(ADMIN, 'POST', `/api/funds/distributions/${distributionId(w, LPID_A)}/mark-paid`) },
  { name: 'distribution.paid.b', stage: '8 distribution calculation', ok: [200], needs: ['distribution.job'],
    run: (w) => w.call(ADMIN, 'POST', `/api/funds/distributions/${distributionId(w, LPID_B)}/mark-paid`) },
  // The fund administrator's chart of accounts and the period, set up once as the D8534 journey
  // does (not one of the issue's stages, so not faulted).
  { name: 'fixture.books', stage: 'fixture', ok: [200],
    run: async (w) => {
      for (const [code, name, category] of [['1000', 'Cash at bank', 'asset'], ['3000', 'Partners\' capital', 'equity'],
        ['3100', 'Distributions to partners', 'equity'], ['4000', 'Exit proceeds', 'income']]) {
        if (!ledgerAccount(w, code)) await w.call(FA, 'POST', `/api/fund-ledger/${FUND}/accounts`, { code, name, category });
      }
      const p = thisQuarter();
      if (!ledgerPeriodId(w)) await w.call(FA, 'POST', `/api/fund-ledger/${FUND}/periods`, { label: p.label, start_date: p.start, end_date: p.end });
      return { status: ledgerAccount(w, '4000') && ledgerPeriodId(w) ? 200 : 500, body: null, text: '' };
    } },
  { name: 'ledger.receipts', stage: '10 financial reconciliation', ok: [201],
    run: (w) => w.call(FA, 'POST', `/api/fund-ledger/${FUND}/periods/${ledgerPeriodId(w)}/entries`, {
      entry_date: TODAY, description: 'Fixture call receipts', lines: [
        { account_id: ledgerAccount(w, '1000'), debit_cents: 600_000, credit_cents: 0 },
        { account_id: ledgerAccount(w, '1000'), debit_cents: 400_000, credit_cents: 0 },
        { account_id: ledgerAccount(w, '3000'), debit_cents: 0, credit_cents: 1_000_000 }] }) },
  { name: 'ledger.proceeds', stage: '10 financial reconciliation', ok: [201],
    run: (w) => w.call(FA, 'POST', `/api/fund-ledger/${FUND}/periods/${ledgerPeriodId(w)}/entries`, {
      entry_date: TODAY, description: 'Fixture exit proceeds', lines: [
        { account_id: ledgerAccount(w, '1000'), debit_cents: PROCEEDS_CENTS, credit_cents: 0 },
        { account_id: ledgerAccount(w, '4000'), debit_cents: 0, credit_cents: PROCEEDS_CENTS }] }) },
  // The payout entry reads what was paid from the fund's own rows, never a constant.
  { name: 'ledger.payouts', stage: '10 financial reconciliation', ok: [201],
    run: (w) => w.call(FA, 'POST', `/api/fund-ledger/${FUND}/periods/${ledgerPeriodId(w)}/entries`, {
      entry_date: TODAY, description: 'Fixture distribution payouts', lines: [
        { account_id: ledgerAccount(w, '3100'), debit_cents: paidTo(w, LPID_A) + paidTo(w, LPID_B), credit_cents: 0 },
        { account_id: ledgerAccount(w, '1000'), debit_cents: 0, credit_cents: paidTo(w, LPID_A) },
        { account_id: ledgerAccount(w, '1000'), debit_cents: 0, credit_cents: paidTo(w, LPID_B) }] }) },
  { name: 'ledger.reconcile.wire-in-a', stage: '10 financial reconciliation', ok: [200], needs: ['ledger.receipts'], run: (w) => reconcile(w, 'wire-in-a') },
  { name: 'ledger.reconcile.wire-in-b', stage: '10 financial reconciliation', ok: [200], needs: ['ledger.receipts'], run: (w) => reconcile(w, 'wire-in-b') },
  { name: 'ledger.reconcile.exit-proceeds', stage: '10 financial reconciliation', ok: [200], needs: ['ledger.proceeds'], run: (w) => reconcile(w, 'exit-proceeds') },
  { name: 'ledger.reconcile.payout-a', stage: '10 financial reconciliation', ok: [200], needs: ['ledger.payouts'], run: (w) => reconcile(w, 'payout-a') },
  { name: 'ledger.reconcile.payout-b', stage: '10 financial reconciliation', ok: [200], needs: ['ledger.payouts'], run: (w) => reconcile(w, 'payout-b') },
];

/* ── stage 9: the investor statements ───────────────────────────────────── */

/** The quarter that holds today, which every write of the journey is dated in. */
function thisQuarter() {
  const q = Math.floor((Number(TODAY.slice(5, 7)) - 1) / 3) + 1;
  return quarterPeriod(`Q${q} ${TODAY.slice(0, 4)}`)!;
}
const NOT_UNDER_TEST = { cents: null, reason: 'not under test in #10223' } as const;

/** Each LP's capital statement for this quarter, as the quarterly pack builds it (D712). */
async function statements(w: World) {
  const p = thisQuarter();
  const lps = await packLps(w.env, FUND, p.end);
  const total = lps.reduce((s, lp) => s + Math.round(Number(lp.commitment_amount) * 100), 0);
  const shares = { expenses: NOT_UNDER_TEST, management_fee: NOT_UNDER_TEST, investment_value: NOT_UNDER_TEST, cash: NOT_UNDER_TEST, liabilities: NOT_UNDER_TEST };
  const out = [];
  for (const lp of lps) out.push(await statementFigures(w.env, { id: FUND, name: 'Fixture Fund I' }, p, lp, total, shares as any));
  return out;
}

/* ── the books ──────────────────────────────────────────────────────────── */

async function ledger(w: World) {
  const deal = dealId(w);
  const st = await statements(w);
  const stCents = (lp: number, f: 'distributions_to_date' | 'paid_in') => {
    const line = st.find((x) => x.lp.id === lp)?.[f] as any;
    return line ? (line.cents ?? `withheld (${line.reason})`) : 'no statement';
  };
  const dec = w.one('SELECT id, uid, decision, status FROM ic_decisions WHERE deal_id IS ? ORDER BY id LIMIT 1', deal);
  return {
    companies_named: w.n('SELECT COUNT(*) AS n FROM company_profiles WHERE company_name = ?', COMPANY_NAME),
    company_links: w.n(`SELECT COUNT(*) AS n FROM user_company_links l JOIN company_profiles cp ON cp.id = l.company_id
      WHERE l.user_id = ? AND cp.company_name = ?`, FOUNDER, COMPANY_NAME),
    company_join_events: w.n(`SELECT COUNT(*) AS n FROM company_membership_events WHERE target_user_id = ? AND kind = 'join'`, FOUNDER),
    deals: w.n('SELECT COUNT(*) AS n FROM deals WHERE project_id IS ?', projectId(w)),
    deal_status: dealStatus(w),
    stage_events: w.rows('SELECT to_stage FROM deal_stage_events WHERE deal_id IS ? ORDER BY id', deal).map((r) => r.to_stage).join('>'),
    commitments: w.n(`SELECT COUNT(*) AS n FROM commitments WHERE deal_id IS ? AND investor_user_id = ? AND status IN ('pending','confirmed')`, deal, INVESTOR),
    commitment_cents: Number(w.one(`SELECT COALESCE(SUM(amount_cents),0) AS s FROM commitments WHERE deal_id IS ? AND status IN ('pending','confirmed')`, deal)?.s ?? 0),
    decisions: w.n('SELECT COUNT(*) AS n FROM ic_decisions WHERE deal_id IS ?', deal),
    decision: dec ? `${dec.status}:${dec.decision}` : null,
    votes: w.n('SELECT COUNT(*) AS n FROM ic_votes WHERE ic_decision_id IS ?', dec?.id ?? null),
    closings: w.n('SELECT COUNT(*) AS n FROM closings WHERE deal_id IS ?', deal),
    closing_lines: w.n('SELECT COUNT(*) AS n FROM closing_lines l JOIN closings c ON c.id = l.closing_id WHERE c.deal_id IS ?', deal),
    line_status: w.one('SELECT status FROM closing_lines WHERE uid IS ?', lineUid(w))?.status ?? null,
    closing_evidence: w.n(`SELECT COUNT(*) AS n FROM closing_evidence e JOIN closing_lines l ON l.id = e.line_id
      JOIN closings c ON c.id = l.closing_id WHERE c.deal_id IS ?`, deal),
    closing_events: w.rows(`SELECT event FROM closing_events e JOIN closings c ON c.id = e.closing_id WHERE c.deal_id IS ? ORDER BY e.id`, deal).map((r) => r.event).join('>'),
    holdings: w.n('SELECT COUNT(*) AS n FROM portfolio_positions WHERE project_id IS ?', projectId(w)),
    fund_calls: w.n('SELECT COUNT(*) AS n FROM fund_capital_calls WHERE fund_id = ?', FUND),
    call_lines: w.n('SELECT COUNT(*) AS n FROM capital_calls cc JOIN limited_partners lp ON lp.id = cc.limited_partner_id WHERE lp.fund_id = ?', FUND),
    receipts: w.n('SELECT COUNT(*) AS n FROM capital_call_receipts WHERE fund_id = ?', FUND),
    receipt_cents: Number(w.one('SELECT COALESCE(SUM(amount_cents),0) AS s FROM capital_call_receipts WHERE fund_id = ?', FUND)?.s ?? 0),
    paid_in_cents: Math.round(Number(w.one('SELECT COALESCE(SUM(invested_amount),0) AS s FROM limited_partners WHERE fund_id = ?', FUND)?.s ?? 0) * 100),
    deployed_cents: Math.round(Number(w.one('SELECT deployed_capital AS s FROM vc_funds WHERE id = ?', FUND)?.s ?? 0) * 100),
    lines_paid: w.n(`SELECT COUNT(*) AS n FROM capital_calls cc JOIN limited_partners lp ON lp.id = cc.limited_partner_id WHERE lp.fund_id = ? AND cc.status = 'paid'`, FUND),
    executions: w.n('SELECT COUNT(*) AS n FROM fund_distribution_executions WHERE fund_id = ?', FUND),
    distribution_jobs: w.rows(`SELECT status, COUNT(*) AS n FROM queue_jobs WHERE job_type = 'returns_distribution' GROUP BY status ORDER BY status`).map((r) => `${r.status}=${r.n}`).join(' '),
    distributions: w.n('SELECT COUNT(*) AS n FROM fund_distributions WHERE fund_id = ?', FUND),
    distribution_lines: w.rows('SELECT lp_id, amount_cents, status FROM fund_distributions WHERE fund_id = ? ORDER BY lp_id, id', FUND).map((r) => `${r.lp_id}:${r.amount_cents}:${r.status}`).join(' '),
    distributed_cents: Number(w.one(`SELECT COALESCE(SUM(amount_cents),0) AS s FROM fund_distributions WHERE fund_id = ? AND status = 'paid'`, FUND)?.s ?? 0),
    statement_paid_in: `${stCents(LPID_A, 'paid_in')} ${stCents(LPID_B, 'paid_in')}`,
    statement_distributions: `${stCents(LPID_A, 'distributions_to_date')} ${stCents(LPID_B, 'distributions_to_date')}`,
    ledger_entries: w.rows(`SELECT description, posted, debit_cents FROM fund_ledger_entries WHERE fund_id = ? ORDER BY id`, FUND)
      .map((r) => `${r.description}:${r.posted}:${r.debit_cents}`).join(' | '),
    cash_cents: Number(w.one(`SELECT COALESCE(SUM(l.debit_cents - l.credit_cents),0) AS s FROM fund_ledger_lines l
      JOIN fund_ledger_entries e ON e.id = l.entry_id AND e.posted = 1 WHERE l.fund_id = ? AND l.account_id IS ?`, FUND, ledgerAccount(w, '1000'))?.s ?? 0),
    reconciled: w.rows(`SELECT statement_line_reference AS ref, statement_amount_cents AS c FROM fund_ledger_lines
      WHERE fund_id = ? AND reconciled_by IS NOT NULL ORDER BY statement_line_reference`, FUND).map((r) => `${r.ref}=${r.c}`).join(' '),
    unreconciled_cash_lines: w.n(`SELECT COUNT(*) AS n FROM fund_ledger_lines WHERE fund_id = ? AND account_id IS ? AND reconciled_by IS NULL`, FUND, ledgerAccount(w, '1000')),
    // Every audit row by action: activity_logs, admin_audit_log, the IC journal and the closing events above.
    audit: [
      ...w.rows(`SELECT 'activity:' || action AS a, COUNT(*) AS n FROM activity_logs GROUP BY action`),
      ...w.rows(`SELECT 'admin:' || action AS a, COUNT(*) AS n FROM admin_audit_log GROUP BY action`),
    ].map((r) => `${r.a}=${r.n}`).sort().join(' '),
  };
}
type Ledger = Awaited<ReturnType<typeof ledger>>;

/** Every field where `got` differs from the clean journey's books. */
function violations(want: Ledger, got: Ledger, keep: (field: string) => boolean = () => true): string[] {
  return (Object.keys(want) as (keyof Ledger)[])
    .filter((k) => keep(k) && String(want[k]) !== String(got[k]))
    .map((k) => `${k}: want ${want[k]}, got ${got[k]}`);
}

/**
 * The money rules no interruption, retry or duplicate may break, whatever
 * else it leaves behind. Each returns what it found wrong, or nothing.
 *
 *   M1  the receipts, each investor's paid-in capital and the fund's total agree;
 *   M2  no call line holds more than it is owed, and a line reads paid exactly when it is;
 *   M3  each call's lines add up to the call;
 *   M4  a closing line reads received only on receiving-side evidence, and holds at most one position;
 *   M5  a deal's committed capital is its confirmed commitments;
 *   M6  a holding is recorded only against a received line of its own venture;
 *   M7  the distribution lines never total more than the proceeds less the carry withheld, and
 *       no LP holds more than one line per execution;
 *   M8  each LP's statement reports exactly the distributions paid to that LP;
 *   M9  the statements together report the paid lines, which are the proceeds of the executions
 *       less the carry withheld (stage 10's statements half), once every line is paid;
 *   M10 every posted ledger entry balances, its lines are its totals, and a reconciled line holds
 *       exactly its bank line's amount;
 *   M11 one bank line reconciles at most one ledger line;
 *   M12 the reconciled cash lines total the receipts plus the executions' proceeds less the paid
 *       distributions, once every line of the bank statement is reconciled (stage 10's cash half).
 */
async function money(w: World): Promise<string[]> {
  const out: string[] = [];
  const cents = (x: any) => Math.round(Number(x ?? 0) * 100);
  const receipts = Number(w.one('SELECT COALESCE(SUM(amount_cents),0) AS s FROM capital_call_receipts WHERE fund_id = ?', FUND).s);
  const paidIn = cents(w.one('SELECT COALESCE(SUM(invested_amount),0) AS s FROM limited_partners WHERE fund_id = ?', FUND).s);
  const deployed = cents(w.one('SELECT deployed_capital AS s FROM vc_funds WHERE id = ?', FUND).s);
  if (receipts !== paidIn || receipts !== deployed) out.push(`M1 receipts ${receipts}, paid-in ${paidIn}, fund total ${deployed}`);
  for (const l of w.rows(`SELECT cc.id, cc.status, cc.amount_cents AS owed,
      (SELECT COALESCE(SUM(r.amount_cents),0) FROM capital_call_receipts r WHERE r.capital_call_id = cc.id) AS got
      FROM capital_calls cc JOIN limited_partners lp ON lp.id = cc.limited_partner_id WHERE lp.fund_id = ?`, FUND)) {
    if (Number(l.got) > Number(l.owed)) out.push(`M2 line ${l.id} received ${l.got} of ${l.owed}`);
    if ((l.status === 'paid') !== (Number(l.got) >= Number(l.owed))) out.push(`M2 line ${l.id} reads ${l.status} with ${l.got} of ${l.owed}`);
  }
  for (const c of w.rows(`SELECT fc.id, fc.amount_cents,
      (SELECT COALESCE(SUM(cc.amount_cents),0) FROM capital_calls cc WHERE cc.fund_call_id = fc.id) AS lines
      FROM fund_capital_calls fc WHERE fc.fund_id = ?`, FUND)) {
    if (Number(c.lines) !== Number(c.amount_cents)) out.push(`M3 call ${c.id} is ${c.amount_cents}, its lines ${c.lines}`);
  }
  for (const l of w.rows(`SELECT l.uid, l.status,
      (SELECT COUNT(*) FROM closing_evidence e WHERE e.line_id = l.id AND e.side = 'receiving') AS rx,
      (SELECT COUNT(*) FROM portfolio_positions p WHERE p.closing_line_uid = l.uid) AS held
      FROM closing_lines l`)) {
    if (l.status === 'received' && Number(l.rx) === 0) out.push(`M4 line ${l.uid} received with no receiving-side evidence`);
    if (Number(l.held) > 1) out.push(`M4 line ${l.uid} holds ${l.held} positions`);
  }
  for (const d of w.rows(`SELECT d.id, COALESCE(d.capital_committed,0) AS cc,
      (SELECT COALESCE(SUM(amount),0) FROM commitments c WHERE c.deal_id = d.id AND c.status = 'confirmed') AS conf FROM deals d`)) {
    if (Number(d.cc) !== Number(d.conf)) out.push(`M5 deal ${d.id} committed ${d.cc}, confirmed ${d.conf}`);
  }
  for (const p of w.rows(`SELECT p.uid, p.project_id, l.status, c.project_id AS line_project FROM portfolio_positions p
      LEFT JOIN closing_lines l ON l.uid = p.closing_line_uid LEFT JOIN closings c ON c.id = l.closing_id`)) {
    if (p.status !== 'received' || Number(p.line_project) !== Number(p.project_id)) out.push(`M6 holding ${p.uid} on a line that reads ${p.status}`);
  }
  const lines = w.rows('SELECT lp_id, amount_cents, status, source_liquidity_event_id AS ev FROM fund_distributions WHERE fund_id = ?', FUND);
  const lineTotal = lines.reduce((s, l) => s + Number(l.amount_cents), 0);
  const executed = w.rows('SELECT proceeds_cents FROM fund_distribution_executions WHERE fund_id = ?', FUND).reduce((s, r) => s + Number(r.proceeds_cents), 0);
  // The carry is the fund's 20% of the profit over the paid-in capital, per execution of this journey's one exit.
  const bound = executed === 0 ? 0 : executed - CARRY_CENTS * w.n('SELECT COUNT(*) AS n FROM fund_distribution_executions WHERE fund_id = ?', FUND);
  if (lineTotal > bound) out.push(`M7 distribution lines total ${lineTotal}, more than the ${bound} to distribute`);
  const perEvent = new Map<string, number>();
  for (const l of lines) perEvent.set(`${l.ev}:${l.lp_id}`, (perEvent.get(`${l.ev}:${l.lp_id}`) ?? 0) + 1);
  for (const [k, n] of perEvent) if (n > 1) out.push(`M7 LP line ${k} written ${n} times for one execution`);
  const st = await statements(w);
  let reported = 0;
  for (const s of st) {
    const paid = Number(w.one(`SELECT COALESCE(SUM(amount_cents),0) AS s FROM fund_distributions WHERE fund_id = ? AND lp_id = ? AND status = 'paid'`, FUND, s.lp.id).s);
    const got = s.distributions_to_date.cents;
    reported += Number(got);
    if (got !== paid) out.push(`M8 LP ${s.lp.id}'s statement reports ${got} distributed, ${paid} paid`);
  }
  const paidTotal = lines.filter((l) => l.status === 'paid').reduce((s, l) => s + Number(l.amount_cents), 0);
  if (reported !== paidTotal) out.push(`M9 the statements report ${reported}, the paid lines total ${paidTotal}`);
  if (lines.length && lines.every((l) => l.status === 'paid') && reported !== bound) out.push(`M9 every line is paid, and the statements report ${reported} of the ${bound} to distribute`);
  for (const e of w.rows(`SELECT e.id, e.posted, e.debit_cents AS d, e.credit_cents AS c,
      (SELECT COALESCE(SUM(debit_cents),0) FROM fund_ledger_lines l WHERE l.entry_id = e.id) AS ld,
      (SELECT COALESCE(SUM(credit_cents),0) FROM fund_ledger_lines l WHERE l.entry_id = e.id) AS lc
      FROM fund_ledger_entries e WHERE e.fund_id = ?`, FUND)) {
    if (Number(e.posted) === 1 && (Number(e.d) !== Number(e.c) || Number(e.ld) !== Number(e.d) || Number(e.lc) !== Number(e.c))) {
      out.push(`M10 entry ${e.id} posts ${e.d}/${e.c} over lines of ${e.ld}/${e.lc}`);
    }
  }
  const rec = w.rows(`SELECT id, debit_cents - credit_cents AS net, statement_reference AS sr, statement_line_reference AS ref, statement_amount_cents AS amt
    FROM fund_ledger_lines WHERE fund_id = ? AND reconciled_by IS NOT NULL`, FUND);
  for (const l of rec) {
    if (l.sr !== STATEMENT || BANK_LINES[l.ref] === undefined) out.push(`M10 line ${l.id} reconciled to an unknown bank line ${l.sr}/${l.ref}`);
    else if (Number(l.net) !== BANK_LINES[l.ref] || Number(l.amt) !== BANK_LINES[l.ref]) out.push(`M10 line ${l.id} holds ${l.net}, reconciled as ${l.amt}, against a bank line of ${BANK_LINES[l.ref]}`);
  }
  const perBankLine = new Map<string, number>();
  for (const l of rec) perBankLine.set(`${l.sr}/${l.ref}`, (perBankLine.get(`${l.sr}/${l.ref}`) ?? 0) + 1);
  for (const [k, n] of perBankLine) if (n > 1) out.push(`M11 bank line ${k} reconciles ${n} ledger lines`);
  if (Object.keys(BANK_LINES).every((ref) => perBankLine.has(`${STATEMENT}/${ref}`))) {
    const reconciledCash = rec.reduce((s, l) => s + Number(l.net), 0);
    const records = receipts + executed - paidTotal;
    if (reconciledCash !== records) out.push(`M12 the reconciled cash is ${reconciledCash}, the fund's records say ${records} (receipts ${receipts} + proceeds ${executed} - paid ${paidTotal})`);
  }
  return out;
}

/* ── the scenarios ──────────────────────────────────────────────────────── */

async function cleanJourney() {
  const w = await world();
  const writes: Record<string, string[]> = {};
  for (const e of EVENTS) {
    const before = w.state.trace.length;
    const r = await e.run(w);
    assert.ok(e.ok.includes(r.status), `${e.name} answered ${r.status}: ${r.text.slice(0, 300)}`);
    writes[e.name] = w.state.trace.slice(before);
  }
  return { w, writes, books: await ledger(w), money: await money(w) };
}

/**
 * Replays the journey with one fault at write `at` of event `target`, then
 * delivers that event again (the retry) and again (the duplicate), then runs
 * the rest. Returns the books, the money rules broken, and anything that
 * answered wrongly on the way.
 */
async function faultedJourney(target: string, at: number, mode: Mode) {
  const w = await world();
  const problems: string[] = [];
  for (const e of EVENTS) {
    if (e.name !== target) {
      const r = await e.run(w);
      if (!e.ok.includes(r.status)) problems.push(`${e.name} after the fault answered ${r.status}: ${r.text.slice(0, 160)}`);
      continue;
    }
    w.state.count = 0;
    w.state.fault = { at, mode };
    w.state.fired = false;
    const first = await e.run(w);
    w.state.fault = null;
    if (!w.state.fired) problems.push(`${e.name}: write ${at} never ran, so the fault did not fire`);
    const replies = [first.status];
    for (const label of ['retry', 'duplicate']) {
      const r = await e.run(w);
      replies.push(r.status);
      if (r.status >= 500) problems.push(`${e.name} ${label} answered ${r.status}: ${r.text.slice(0, 160)}`);
    }
    // Some delivery of the event must have landed: an interrupted first try needs a retry that succeeds or says it already did.
    if (!replies.some((st) => e.ok.includes(st) || (st >= 400 && st < 500))) problems.push(`${e.name}: no delivery landed (${replies.join(', ')})`);
  }
  return { books: await ledger(w), money: await money(w), problems };
}

/** Each stage's faulted journeys, run once and read by two tests. */
const runs = new Map<string, Promise<Array<{ k: number; mode: Mode; label: string; books: Ledger; money: string[]; problems: string[] }>>>();
function stageRuns(name: string) {
  if (!runs.has(name)) {
    runs.set(name, (async () => {
      const out = [];
      const writes = clean.writes[name];
      for (let k = 1; k <= writes.length; k++) for (const mode of ['before', 'after'] as Mode[]) {
        out.push({ k, mode, label: `write ${k} (${writes[k - 1]}) ${mode}`, ...(await faultedJourney(name, k, mode)) });
      }
      return out;
    })());
  }
  return runs.get(name)!;
}

/** Delivers `target` twice in a row, with no fault, then runs the rest of the journey. */
async function duplicateJourney(target: string) {
  const w = await world();
  const problems: string[] = [];
  for (const e of EVENTS) {
    const r = await e.run(w);
    if (!e.ok.includes(r.status)) problems.push(`${e.name} answered ${r.status}: ${r.text.slice(0, 160)}`);
    if (e.name === target) {
      const again = await e.run(w);
      if (again.status >= 500 || (!e.ok.includes(again.status) && again.status < 400)) problems.push(`${e.name} duplicate answered ${again.status}`);
    }
  }
  return { books: await ledger(w), money: await money(w), problems };
}

/**
 * Delivers `early` before `needed` (every event before `needed` has run),
 * then runs the journey on from `needed`, the early event delivered again in
 * its own place. Returns its reply, what it wrote and the books at the end.
 */
async function earlyJourney(early: string, needed: string) {
  const w = await world();
  const at = EVENTS.findIndex((e) => e.name === needed);
  for (const e of EVENTS.slice(0, at)) await e.run(w);
  const pre = JSON.stringify(await ledger(w));
  const count = w.state.trace.length;
  const r = await EVENTS.find((e) => e.name === early)!.run(w);
  const wrote = w.state.trace.slice(count).filter((x) => !/^UPDATE user_sessions SET last_seen_at/.test(x));
  const changed = JSON.stringify(await ledger(w)) !== pre;
  const problems: string[] = [];
  for (const e of EVENTS.slice(at)) {
    const rr = await e.run(w);
    if (!e.ok.includes(rr.status)) problems.push(`${e.name} answered ${rr.status}: ${rr.text.slice(0, 160)}`);
  }
  return { status: r.status, wrote, changed, books: await ledger(w), money: await money(w), problems };
}

/* ── KNOWN gaps on main: shown on every run, not required ───────────────── */

/**
 * An event listed here is a stage whose interruption or duplicate is not
 * absorbed on main today; the reason says what goes wrong, as the faulted
 * runs found it on 49b2bbb14, and `fields` names the ledger fields it gets
 * wrong. Only those fields are excused: the stage's books test still requires
 * every other field, and its money-rules test is required in full. The known
 * fields get their own `todo` test, so the gap shows on every run without
 * turning the suite red. Delete an entry once its stage is fixed and those
 * fields become required. None of these is the #10226 rounding question.
 */
type Gap = {
  fields: string[]; reason: string;
  /** Later events the gap makes fail, by their message; excused in the stage's money test and shown in its `todo`. */
  problems?: RegExp;
};
const KNOWN: Record<string, Gap> = {
  'company.create': { fields: ['companies_named'],
    reason: 'not atomic: interrupted between the company_profiles insert and the link batch, the retry finds no linked name and creates a second company, leaving an unlinked one (company.ts:345 then :362)' },
  'deal.create': { fields: ['deals'],
    reason: 'no duplicate guard: a retried POST /api/deals creates another deal (dealTransitions.ts createDeal takes no key)' },
  'commitment.create': { fields: ['audit'],
    reason: 'the commitment stays one, but every delivery writes another deal_commitment_pending audit row: the replay re-applies the pending row in place and logs again (deals.ts:1290)' },
  'ic.open': { fields: ['decisions'],
    reason: 'no duplicate guard: a retried POST /api/ic opens another decision for the same deal (ic.ts:459)' },
  'closing.evidence': { fields: ['closing_evidence', 'closing_events', 'audit'],
    reason: 'no duplicate guard: a replayed piece of evidence is stored again with another closing event and audit row (services/closings.ts addEvidence; closing_evidence has no unique source)' },
  'fund.call.issue': { fields: ['fund_calls', 'call_lines', 'audit'],
    reason: 'no duplicate guard at the route: POST /capital-call mints a fresh callUid per request (funds.ts:1240), so a retry issues a second call to every investor; issueFundCall is idempotent only for the same uid' },
  'fund.receipt.a': { fields: ['audit'],
    reason: 'the receipt is one, but its audit row is written after the batch: interrupted there, the retry answers line_already_paid and the receipt has no audit row (funds.ts:1638)' },
  'fund.receipt.b': { fields: ['audit'], reason: 'as fund.receipt.a' },
  'distribution.execute': { fields: ['audit'],
    reason: 'the execution is one, but its activity and audit rows are written after the batch: interrupted there, the retry replays the receipt and writes neither (funds.ts, the recorded-only branch after recordExecution)' },
  'distribution.job': { fields: ['distribution_jobs', 'distributions', 'distribution_lines', 'distributed_cents', 'statement_distributions', 'audit',
    'ledger_entries', 'cash_cents', 'reconciled', 'unreconciled_cash_lines'],
    problems: /^(distribution\.paid\.[ab]|ledger\.payouts|ledger\.reconcile\.payout-[ab]) after the fault answered (400|404)/,
    reason: 'a drain that dies after claiming the job leaves it processing for good: claimBatch reads only pending jobs and nothing on main returns a stale processing returns_distribution job, so no LP line is ever written (models/jobs.ts claimBatch)' },
  'distribution.paid.a': { fields: ['audit'],
    reason: 'the payment is one, but its activity and audit rows are written after the conditional update: interrupted there, the retry answers 409 already settled and the payment keeps no or half its audit rows (funds.ts mark-paid)' },
  'distribution.paid.b': { fields: ['audit'], reason: 'as distribution.paid.a' },
  'ledger.receipts': { fields: ['ledger_entries', 'cash_cents', 'unreconciled_cash_lines', 'audit'],
    reason: 'no duplicate guard: each POST /api/fund-ledger/:id/periods/:p/entries mints a fresh entry uid (services/fundLedger.ts postLedgerEntry), so a retry posts the entry again and the books hold the cash twice; the second line can never reconcile, because its bank line is taken' },
  'ledger.proceeds': { fields: ['ledger_entries', 'cash_cents', 'unreconciled_cash_lines', 'audit'], reason: 'as ledger.receipts' },
  'ledger.payouts': { fields: ['ledger_entries', 'cash_cents', 'unreconciled_cash_lines', 'audit'], reason: 'as ledger.receipts' },
};
/** The ledger fields a stage is known to get wrong; every other field stays required. */
const knownFields = (name: string) => new Set(KNOWN[name]?.fields ?? []);


/** A plain duplicate (no interruption) is absorbed by every stage except these, for the reasons in KNOWN. */
const KNOWN_DUP = ['deal.create', 'commitment.create', 'ic.open', 'closing.evidence', 'fund.call.issue', 'ledger.receipts', 'ledger.proceeds', 'ledger.payouts'];

/** Early deliveries the platform accepts on main, with why. */
const KNOWN_EARLY: Record<string, string> = {
  'closing.open<commitment.create': 'a closing opens on an active deal with no commitment and copies no line; the commitment made after it never gets one (services/closings.ts openClosing)',
  'closing.open<ic.decide': 'no committee decision gates a closing: nothing in closings reads ic_decisions (the IC invest decision changes nothing downstream)',
};

/* ── the tests ──────────────────────────────────────────────────────────── */

let clean: Awaited<ReturnType<typeof cleanJourney>>;

test('the clean journey: one of everything, each stage reconciled to the last', async () => {
  clean = await cleanJourney();
  const b = clean.books;
  assert.deepEqual(outbound, [], 'nothing reached the network');
  assert.deepEqual(clean.money, [], 'the money rules hold');
  assert.equal(b.companies_named, 1);
  assert.equal(b.company_links, 1);
  assert.equal(b.company_join_events, 1);
  assert.equal(b.deals, 1);
  assert.equal(b.deal_status, 'active');
  assert.equal(b.stage_events, 'applied>scored>active', 'one stage row per transition');
  assert.equal(b.commitments, 1);
  assert.equal(b.commitment_cents, COMMIT_DOLLARS * 100);
  assert.equal(b.decisions, 1);
  assert.equal(b.decision, 'decided:invest');
  assert.equal(b.votes, 2, 'one vote per voter');
  assert.equal(b.closings, 1);
  assert.equal(b.closing_lines, 1);
  assert.equal(b.line_status, 'received');
  assert.equal(b.closing_evidence, 1);
  assert.equal(b.closing_events, 'opened>evidence_added', 'one closing event per transition');
  assert.equal(b.holdings, 1, 'one holding');
  assert.equal(b.fund_calls, 1);
  assert.equal(b.call_lines, 2);
  assert.equal(b.receipts, 2);
  assert.equal(b.receipt_cents, CALL_CENTS, 'the receipts are the call');
  assert.equal(b.paid_in_cents, CALL_CENTS, 'paid-in capital is the receipts');
  assert.equal(b.deployed_cents, CALL_CENTS, 'the fund total is the receipts');
  assert.equal(b.lines_paid, 2);
  assert.equal(b.executions, 1, 'one execution');
  assert.equal(b.distribution_jobs, 'completed=1', 'one distribution job, run once');
  assert.equal(b.distributions, 2, 'one line per LP');
  assert.equal(b.distribution_lines, `${LPID_A}:840002:paid ${LPID_B}:560002:paid`, 'the largest remainder, 60/40, every line paid');
  assert.equal(b.distributed_cents, DISTRIBUTABLE_CENTS, 'the paid lines are the proceeds less the carry withheld');
  assert.equal(b.statement_paid_in, '600000 400000', 'each statement ties its paid-in capital to the receipts');
  assert.equal(b.statement_distributions, '840002 560002', 'each statement reports the distribution paid to its LP');
  assert.equal(b.ledger_entries, `Fixture call receipts:1:1000000 | Fixture exit proceeds:1:${PROCEEDS_CENTS} | Fixture distribution payouts:1:${DISTRIBUTABLE_CENTS}`,
    'one posted entry each for the receipts, the proceeds and the payouts');
  assert.equal(b.cash_cents, CALL_CENTS + PROCEEDS_CENTS - DISTRIBUTABLE_CENTS, 'the cash left is the receipts and proceeds less the payouts: the carry withheld stays');
  assert.equal(b.reconciled, `exit-proceeds=${PROCEEDS_CENTS} payout-a=-840002 payout-b=-560002 wire-in-a=600000 wire-in-b=400000`, 'every bank line reconciles one ledger line');
  assert.equal(b.unreconciled_cash_lines, 0, 'no cash line is left unreconciled');
  assert.equal(b.audit, ['activity:capital_call_issued=1', 'activity:capital_call_notice=2', 'activity:capital_call_receipt_recorded=2',
    'activity:deal_commitment_pending=1', 'activity:distribution_marked_paid=2', 'activity:distribution_triggered=1',
    'activity:fund_admin.closing.evidence=1', 'activity:fund_admin.distribution.execute=1', 'activity:fund_admin.distribution.mark_paid=2',
    'activity:fund_ledger_account_recorded=4', 'activity:fund_ledger_entry_posted=3', 'activity:fund_ledger_line_reconciled=5', 'activity:fund_ledger_period_recorded=1',
    'admin:fund_admin.closing.evidence=1', 'admin:fund_admin.distribution.execute=1', 'admin:fund_admin.distribution.mark_paid=2'].join(' '),
    'one audit row per transition: the call, a notice per investor, a receipt per line, the commitment, the evidence, the execution, a payment per line, the books set up, an entry each, a reconcile per bank line');
  for (const e of EVENTS.filter((x) => x.stage !== 'fixture')) assert.ok(clean.writes[e.name].length > 0, `${e.name} made no durable write`);
});

test('the write map: every durable write of every event, in order', () => {
  // Printed so a reviewer reads where each interruption lands.
  for (const e of EVENTS) if (clean.writes[e.name].length) console.log(`# ${e.name}: ${clean.writes[e.name].join(' | ')}`);
  assert.ok(Object.values(clean.writes).flat().length > 20);
});

for (const e of EVENTS.filter((x) => x.stage !== 'fixture')) {
  test(`${e.stage} — ${e.name}: interrupted before and after each write, retried and duplicated, no money rule breaks`, async () => {
    const found: string[] = [];
    const excused = KNOWN[e.name]?.problems;
    for (const r of await stageRuns(e.name)) for (const v of [...r.money, ...r.problems.filter((p) => !excused?.test(p))]) found.push(`${r.label}: ${v}`);
    assert.deepEqual(found, []);
  });
  test(`${e.stage} — ${e.name}: interrupted before and after each write, retried and duplicated, the books match the clean journey`, async () => {
    const known = knownFields(e.name);
    const found: string[] = [];
    for (const r of await stageRuns(e.name)) for (const v of violations(clean.books, r.books, (f) => !known.has(f))) found.push(`${r.label}: ${v}`);
    assert.deepEqual(found, []);
  });
  if (KNOWN[e.name]) {
    test(`${e.stage} — ${e.name}: interrupted, retried and duplicated, ${KNOWN[e.name].fields.join(', ')} match the clean journey`,
      { todo: KNOWN[e.name].reason }, async () => {
        const known = knownFields(e.name);
        const found: string[] = [];
        const excused = KNOWN[e.name].problems;
        for (const r of await stageRuns(e.name)) {
          for (const v of violations(clean.books, r.books, (f) => known.has(f))) found.push(`${r.label}: ${v}`);
          for (const p of r.problems.filter((x) => excused?.test(x))) found.push(`${r.label}: ${p}`);
        }
        assert.deepEqual(found, []);
      });
  }
}

for (const e of EVENTS.filter((x) => x.stage !== 'fixture')) {
  const dup = duplicateJourney.bind(null, e.name);
  let once: ReturnType<typeof dup> | undefined;
  const result = () => (once ??= dup());
  test(`${e.stage} — ${e.name}: delivered twice with no interruption, the second delivery changes nothing`, async () => {
    const known = KNOWN_DUP.includes(e.name) ? knownFields(e.name) : new Set<string>();
    const r = await result();
    assert.deepEqual([...r.money, ...r.problems, ...violations(clean.books, r.books, (f) => !known.has(f))], []);
  });
  if (KNOWN_DUP.includes(e.name)) {
    test(`${e.stage} — ${e.name}: delivered twice, ${KNOWN[e.name].fields.join(', ')} match the clean journey`, { todo: KNOWN[e.name].reason }, async () => {
      const known = knownFields(e.name);
      assert.deepEqual(violations(clean.books, (await result()).books, (f) => known.has(f)), []);
    });
  }
}

for (const e of EVENTS.filter((x) => x.needs)) for (const need of e.needs!) {
  const key = `${e.name}<${need}`;
  test(`${e.name} delivered before ${need} is refused, writes nothing, and the journey still reconciles`, { todo: KNOWN_EARLY[key] }, async () => {
    const r = await earlyJourney(e.name, need);
    assert.ok(r.status >= 400 && r.status < 500, `answered ${r.status}`);
    assert.equal(r.changed, false, `changed the books: ${r.wrote.join(' | ')}`);
    assert.deepEqual([...r.money, ...r.problems, ...violations(clean.books, r.books)], []);
  });
}

test('10 financial reconciliation — a duplicated entry\'s twin cash line cannot take a bank line that is already reconciled', async () => {
  // The KNOWN gap on ledger.receipts leaves a twin entry; this holds what stands behind it.
  const w = await world();
  for (const e of EVENTS) {
    await e.run(w);
    if (e.name === 'ledger.receipts') await e.run(w);
  }
  const twin = cashLine(w, BANK_LINES['wire-in-a']);
  assert.equal(w.one('SELECT reconciled_by FROM fund_ledger_lines WHERE id = ?', twin)?.reconciled_by ?? null, null, 'the twin line is the unreconciled one');
  const again = await reconcile(w, 'wire-in-a');
  assert.ok(again.status === 200 || (again.status >= 400 && again.status < 500), `answered ${again.status}`);
  assert.equal(w.one('SELECT reconciled_by FROM fund_ledger_lines WHERE id = ?', twin)?.reconciled_by ?? null, null, 'the bank line did not reconcile the twin');
  assert.deepEqual(await money(w), [], 'M10-M12 hold with the twin in the books');
});

/* ── stages not walked here, and who owns them ──────────────────────────── */

test.todo('4 documents and signatures — no e-sign envelope gates a commitment, a closing or an LP on main (esign_envelopes.deal_id is never read); D8534 gap 1');
test.todo('7 exit event — no route records an exit for a holding on main (LiquidityEvents.markExecuted has no caller; liquidity_events has no fund or position column)');
