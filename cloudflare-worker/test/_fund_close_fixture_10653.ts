/**
 * #10653 — a synthetic fund for the period close rehearsal: the golden metrics
 * fund (#10455, `_fund_metrics_golden_fixture.ts`) written into a local D1 with
 * two LPs, and a parallel vehicle in EUR. Every name and amount is invented.
 *
 * THE EXPECTED TOTALS ARE WORKED OUT BY HAND, here, never by calling the
 * Worker's own functions. USD cents:
 *   Calls issued      1,000,000.00 + 500,000.00 + 100,000.00 = 1,600,000.00 -> 160,000,000
 *   Calls withdrawn   the third call, on 2024-11-01                         ->  10,000,000
 *   Calls settled     the first two, each received in full                  -> 150,000,000
 *   Receipts          600,000 + 400,000 + 300,000 + 200,000                 -> 150,000,000
 *   Holdings at cost  400 + 300 + 250 + 200 + 150 + 200 thousand            -> 150,000,000
 *   NAV               the golden baseline                                   -> 167,833,383
 *   Fees              6,000.00 (LP A) + 4,000.00 (LP B)                     ->   1,000,000
 *   Reserves          50,000.00 for Eskerfield Energy                       ->   5,000,000
 *   Distributions     300,000.00 + 150,000.00                               ->  45,000,000
 *   Ledger            1,500,000 + 450,000 + 10,000 debited, and credited    -> 196,000,000
 * LP shares. A committed 1,200,000 of 2,000,000 (60%), B 800,000 (40%):
 *   NAV  167,833,383 x 0.6 = 100,700,029.8 ; x 0.4 = 67,133,353.2. Rounded down they leave 1 cent, which
 *        goes to the larger remainder (A): 100,700,030 and 67,133,353; together 167,833,383.
 *   A called 90,000,000, distributed 27,000,000. DPI 0.3 -> 3000. TVPI (100,700,030 + 27,000,000) / 90,000,000
 *        = 1.41888922 -> 14189.
 *   Without Cindermoor's price: 142,833,383 x 0.6 = 85,700,029.8 -> 85,700,030, and B 57,133,353.
 *        Held at cost 25,000,000 x 0.6 = 15,000,000.
 * EUR vehicle: called and received 500,000.00; one position, cost 450,000.00, priced 480,000.00.
 *   RVPI = TVPI = 480 / 500 = 0.96 -> 9600; DPI 0; 2024-01-01 to 2024-12-31 is 365 days, so XIRR = -4% -> -400.
 */
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { AS_OF, BASELINE_NAV_CENTS, CONTRIBUTIONS, DISTRIBUTIONS, GOLDEN_CASES, POSITIONS, toCents } from './_fund_metrics_golden_fixture.ts';
import fundClose from '../src/routes/fund_close.ts';

export const END = AS_OF; export const START = '2024-10-01';
export const FUND = 10, EUR_FUND = 11, OTHER_FUND = 20;
export const PREPARER = 1, GP = 2, LP_A = 3, OTHER_GP = 4, LP_B = 5, REVIEWER = 6, FUND_ADMIN = 7, LP_EUR = 8;
export const LP_ROW_A = 30, LP_ROW_B = 31, LP_ROW_EUR = 32;
export const PERIOD = 100;
export const USD = { calls_issued: 160_000_000, calls_withdrawn: 10_000_000, calls_settled: 150_000_000, receipts: 150_000_000, holdings: 150_000_000,
  nav: BASELINE_NAV_CENTS, fees: 1_000_000, reserves: 5_000_000, distributions: 45_000_000, ledger: 196_000_000 };
export const EUR = { calls_issued: 50_000_000, calls_withdrawn: 0, calls_settled: 50_000_000, receipts: 50_000_000, holdings: 45_000_000,
  nav: 48_000_000, fees: 100_000, reserves: 0, distributions: 0, ledger: 50_000_000 };
export const GOLDEN = { dpi_bps: GOLDEN_CASES[0].dpiBps, rvpi_bps: GOLDEN_CASES[0].rvpiBps, tvpi_bps: GOLDEN_CASES[0].tvpiBps, xirr_bps: GOLDEN_CASES[0].xirrBps };
export const POS = { alderbank: 201, briarwell: 202, cindermoor: 203, dunlowe: 204, eskerfield: 205, foxglove: 206, eur: 211 };
export const RECEIPTS = [[601, 101, LP_ROW_A, 60_000_000, '2020-01-10'], [602, 102, LP_ROW_B, 40_000_000, '2020-01-10'], [603, 103, LP_ROW_A, 30_000_000, '2021-01-10'], [604, 104, LP_ROW_B, 20_000_000, '2021-01-10']] as const;

const secret = 'd10653-local-fixture-signing-secret';
export type Holds = Partial<Record<'price' | 'reserve' | 'receipt' | 'custody' | 'waterfall', boolean>>;
export const ALL_HELD: Holds = { price: true, reserve: true, receipt: true, custody: true, waterfall: true };

/** The seed as single statements, so the replay test can deliver the events in another order. */
export function eventSql(): string[] {
  const out: string[] = [];
  CONTRIBUTIONS.forEach((c, i) => {
    const n = i + 1; const cents = toCents(c.amount);
    out.push(`INSERT INTO fund_capital_calls (id, uid, fund_id, call_number, amount_cents, line_count, issued_by, created_at) VALUES (${n}, 'call-${n}', ${FUND}, ${n}, ${cents}, 2, ${GP}, '${c.date} 09:00:00') ON CONFLICT DO NOTHING`);
    [[LP_ROW_A, 0.6], [LP_ROW_B, 0.4]].forEach(([lp, share], j) => out.push(`INSERT INTO capital_calls (id, uid, limited_partner_id, amount, amount_cents, status, fund_call_id, created_at) VALUES (${101 + i * 2 + j}, 'line-${101 + i * 2 + j}', ${lp}, ${cents * share / 100}, ${cents * share}, 'paid', ${n}, '${c.date} 09:00:00') ON CONFLICT DO NOTHING`));
  });
  out.push(`INSERT INTO fund_capital_calls (id, uid, fund_id, call_number, amount_cents, line_count, issued_by, created_at) VALUES (3, 'call-3', ${FUND}, 3, 10000000, 2, ${GP}, '2024-10-10 09:00:00') ON CONFLICT DO NOTHING`);
  // Withdrawing a call zeroes its lines and keeps what each was issued with (D6238).
  out.push(`INSERT INTO capital_calls (id, uid, limited_partner_id, amount, amount_cents, status, fund_call_id, created_at) VALUES (105, 'line-105', ${LP_ROW_A}, 0, 0, 'cancelled', 3, '2024-10-10 09:00:00'), (106, 'line-106', ${LP_ROW_B}, 0, 0, 'cancelled', 3, '2024-10-10 09:00:00') ON CONFLICT DO NOTHING`);
  out.push(`INSERT INTO fund_capital_call_amendments (id, uid, fund_call_id, fund_id, kind, reason, lines_json, recorded_by, created_at) VALUES (1, 'withdraw-3', 3, ${FUND}, 'withdrawn', 'Invented reason', '[{"line_id":105,"owed_cents":6000000},{"line_id":106,"owed_cents":4000000}]', ${GP}, '2024-11-01 09:00:00') ON CONFLICT DO NOTHING`);
  for (const [id, line, lp, cents, on] of RECEIPTS) out.push(`INSERT INTO capital_call_receipts (id, uid, capital_call_id, limited_partner_id, fund_id, amount_cents, received_on, recorded_by) VALUES (${id}, 'receipt-${id}', ${line}, ${lp}, ${FUND}, ${cents}, '${on}', ${GP}) ON CONFLICT DO NOTHING`);
  DISTRIBUTIONS.forEach((d, i) => {
    const cents = toCents(d.amount); const event = 41 + i;
    out.push(`INSERT INTO fund_distribution_executions (id, uid, fund_id, request_fingerprint, proceeds_cents, liquidity_event_id, executed_by, executed_at) VALUES (${event}, 'execution-${event}', ${FUND}, 'fp-${event}', ${cents}, ${event}, ${GP}, '${d.date} 08:00:00') ON CONFLICT DO NOTHING`);
    out.push(`INSERT INTO fund_distributions (id, fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status, distributed_at, created_at) VALUES (${700 + i * 2}, ${FUND}, ${LP_ROW_A}, ${cents * 0.6}, 'exit_proceeds', ${event}, 'paid', '${d.date} 09:00:00', '${d.date} 08:00:00'), (${701 + i * 2}, ${FUND}, ${LP_ROW_B}, ${cents * 0.4}, 'exit_proceeds', ${event}, 'paid', '${d.date} 09:00:00', '${d.date} 08:00:00') ON CONFLICT DO NOTHING`);
  });
  return out;
}

/** Every world opened since the last call, closed: a migrated in-memory database is large, so each test gives its own back. */
const opened: DatabaseSync[] = [];
export function closeWorlds(): void { for (const db of opened.splice(0)) db.close(); }

export function world(held: Holds = {}, opts: { events?: string[] } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); opened.push(db);
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, name, email, role, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 'active')");
  for (const [id, name, role, tier] of [[PREPARER, 'Invented Preparer', 'admin', 'free'], [GP, 'Invented Partner', 'investor', 'institutional'], [LP_A, 'Invented LP A', 'investor', 'free'],
    [OTHER_GP, 'Invented Other Partner', 'investor', 'institutional'], [LP_B, 'Invented LP B', 'investor', 'free'], [REVIEWER, 'Invented Reviewer', 'admin', 'free'],
    [FUND_ADMIN, 'Invented Fund Administrator', 'investor', 'free'], [LP_EUR, 'Invented LP C', 'investor', 'free']] as const) user.run(id, name, `user${id}@example.test`, role, tier);
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${PREPARER}), (${REVIEWER});`);
  db.exec(`INSERT INTO vc_funds (id, name, gp_user_id, fund_admin_user_id, status, vintage_year) VALUES (${FUND}, 'Invented Golden Fund I', ${GP}, ${FUND_ADMIN}, 'investing', 2020),
      (${EUR_FUND}, 'Invented Golden Parallel (EUR)', ${GP}, ${FUND_ADMIN}, 'investing', 2024), (${OTHER_FUND}, 'Invented Other Fund', ${OTHER_GP}, NULL, 'investing', 2024);
    INSERT INTO limited_partners (id, fund_id, user_id, name, email, status, commitment_amount, invested_amount, created_at) VALUES
      (${LP_ROW_A}, ${FUND}, ${LP_A}, 'Invented LP A', 'user3@example.test', 'active', 1200000, 900000, '2020-01-01 00:00:00'),
      (${LP_ROW_B}, ${FUND}, ${LP_B}, 'Invented LP B', 'user5@example.test', 'active', 800000, 600000, '2020-01-01 00:00:00'),
      (${LP_ROW_EUR}, ${EUR_FUND}, ${LP_EUR}, 'Invented LP C', 'user8@example.test', 'active', 500000, 500000, '2024-01-01 00:00:00');`);
  for (const sql of opts.events ?? eventSql()) db.exec(sql);
  const shares = [40_000, 30_000, 25_000, 20_000, 15_000, 0];
  POSITIONS.forEach((p, i) => {
    const id = 201 + i;
    db.exec(`INSERT INTO projects (id, uid, name) VALUES (${id}, 'project-${id}', '${p.company}');
      INSERT INTO portfolio_positions (id, uid, project_id, round_name, fund_id, invested_amount, shares, position_date, created_at) VALUES (${id}, 'pos-${id}', ${id}, 'Seed', ${FUND}, ${p.cost}, ${shares[i]}, '2020-02-01', '2020-02-01 00:00:00');`);
    // The golden fund carries Cindermoor at cost. A close needs a dated price, so the resolved world records one of that amount.
    if (p.mark !== null || !held.price) mark(db, id, END, toCents(p.mark ?? p.cost));
  });
  db.exec(`INSERT INTO projects (id, uid, name) VALUES (211, 'project-211', 'Garnetshaw Optics');
    INSERT INTO portfolio_positions (id, uid, project_id, round_name, fund_id, invested_amount, invested_amount_minor, currency, shares, position_date, created_at) VALUES (${POS.eur}, 'pos-211', 211, 'Seed', ${EUR_FUND}, 450000, 45000000, 'EUR', 9000, '2024-02-01', '2024-02-01 00:00:00');
    INSERT INTO fund_capital_calls (id, uid, fund_id, call_number, amount_cents, line_count, issued_by, created_at) VALUES (9, 'call-9', ${EUR_FUND}, 1, 50000000, 1, ${GP}, '2024-01-01 09:00:00');
    INSERT INTO capital_calls (id, uid, limited_partner_id, amount, amount_cents, status, fund_call_id, created_at) VALUES (109, 'line-109', ${LP_ROW_EUR}, 500000, 50000000, 'paid', 9, '2024-01-01 09:00:00');
    INSERT INTO capital_call_receipts (id, uid, capital_call_id, limited_partner_id, fund_id, amount_cents, received_on, recorded_by) VALUES (609, 'receipt-609', 109, ${LP_ROW_EUR}, ${EUR_FUND}, 50000000, '2024-01-05', ${GP});`);
  mark(db, POS.eur, END, EUR.nav);
  for (const [fund, net, lines] of [[FUND, USD.fees, [[LP_ROW_A, 600_000, 120_000_000], [LP_ROW_B, 400_000, 80_000_000]]], [EUR_FUND, EUR.fees, [[LP_ROW_EUR, EUR.fees, 50_000_000]]]] as const) {
    db.exec(`INSERT INTO fund_fee_periods (id, uid, fund_id, quarter, window_start, window_end, terms_id, status, digest, gross_cents, catch_up_cents, offset_pool_cents, offset_applied_cents, offset_carried_cents, net_cents, remittance_reference, issued_at)
      VALUES (${fund}, 'fee-${fund}', ${fund}, '2024Q4', '${START}', '${END}', 1, 'issued', '${'a'.repeat(64)}', ${net}, 0, 0, 0, 0, ${net}, 'remit-${fund}', '2024-10-02')`);
    for (const [lp, cents, commitment] of lines) db.exec(`INSERT INTO fund_fee_lines (uid, period_id, fund_id, limited_partner_id, commitment_cents, committed_days, invested_days, gross_fee_cents, net_fee_cents, reference_code, status) VALUES ('fee-line-${lp}', ${fund}, ${fund}, ${lp}, ${commitment}, 92, 0, ${cents}, ${cents}, 'ref-${lp}', 'issued')`);
  }
  ledger(db, FUND, USD.ledger); ledger(db, EUR_FUND, EUR.ledger);
  period(db, PERIOD, 'Q4 2024');
  const env = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development' } as any;
  async function request(path: string, who: number, method = 'GET', body?: unknown, claims: Record<string, unknown> = {}) {
    const token = await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const res = await fundClose.request(path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  return { db, env, request, held };
}
export type World = ReturnType<typeof world>;

export function mark(db: any, position: number, on: string, cents: number, by = GP) {
  db.prepare("INSERT INTO fund_position_valuations (position_id, valuation_date, value_cents, source, recorded_by) VALUES (?, ?, ?, 'Invented mark', ?)").run(position, on, cents, by);
}
function ledger(db: any, fund: number, cents: number) {
  db.exec(`INSERT INTO fund_ledger_entries (id, fund_id, period_id, entry_date, description, kind, posted, debit_cents, credit_cents, line_count, recorded_by) VALUES (${fund}, ${fund}, 1, '${END}', 'Invented entry', 'journal', 0, NULL, NULL, NULL, ${GP});
    INSERT INTO fund_ledger_lines (fund_id, entry_id, account_id, debit_cents, credit_cents) VALUES (${fund}, ${fund}, 1, ${cents}, 0), (${fund}, ${fund}, 2, 0, ${cents});
    UPDATE fund_ledger_entries SET posted = 1, debit_cents = ${cents}, credit_cents = ${cents}, line_count = 2 WHERE id = ${fund};`);
}
export function period(db: any, id: number, label: string, corrects: number | null = null, savedBy = GP) {
  db.prepare("INSERT INTO fund_report_periods (id, fund_id, period, period_start, period_end, status, notes) VALUES (?, ?, ?, ?, ?, 'draft', ?)")
    .run(id, FUND, label, START, END, JSON.stringify({ letter: ['Invented letter.'], _receipt: { write_uid: `write-${id}`, corrects_period_id: corrects } }));
  db.prepare("INSERT INTO activity_logs (action, details, actor, user_id, created_at) VALUES ('fund_report_draft_saved', ?, ?, ?, datetime('now', '-1 minute'))").run(JSON.stringify({ fund_id: FUND, period: label, corrects_period_id: corrects }), String(savedBy), savedBy);
}

/** Mark the funds and file the independent records through the routes, as an operator would. */
export async function prepare(w: World) {
  const mustBe = (r: { status: number; body: any }) => { if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r; };
  mustBe(await w.request(`/${FUND}/rehearsal`, PREPARER, 'POST', { currency: 'USD', reason: 'Invented synthetic records' }));
  mustBe(await w.request(`/${EUR_FUND}/rehearsal`, PREPARER, 'POST', { currency: 'EUR', main_fund_id: FUND, reason: 'Invented synthetic records' }));
  let n = 0;
  const file = async (entity: number, kind: string, value: number | null, extra: Record<string, unknown> = {}) =>
    mustBe(await w.request(`/${FUND}/records`, GP, 'POST', { uid: `record-${entity}-${kind}-${n += 1}`, entity_id: entity, period_end: END, kind, value,
      ...(kind.endsWith('_bps') || kind === 'custody_units' ? {} : { currency: entity === FUND ? 'USD' : 'EUR' }), source: 'Invented independent working', ...extra }));
  const h = w.held;
  for (const [entity, t] of [[FUND, USD], [EUR_FUND, EUR]] as const) {
    for (const [kind, value] of Object.entries(t)) if (kind !== 'receipts') await file(entity, kind, value);
  }
  for (const [kind, value] of Object.entries(GOLDEN)) await file(FUND, kind, value);
  for (const [kind, value] of Object.entries({ dpi_bps: 0, rvpi_bps: 9600, tvpi_bps: 9600, xirr_bps: -400 })) await file(EUR_FUND, kind, value);
  for (const [id, , , cents, on] of RECEIPTS) await file(FUND, 'bank_receipt', cents, { reference: `bank-${id}`, period_end: on, receipt_id: h.receipt && id === 604 ? null : id });
  await file(EUR_FUND, 'bank_receipt', 50_000_000, { reference: 'bank-609', period_end: '2024-01-05', receipt_id: 609 });
  const shares = [h.custody ? 39_500 : 40_000, 30_000, 25_000, 20_000, 15_000, 0];
  for (const [i, units] of shares.entries()) await file(FUND, 'custody_units', units, { position_id: 201 + i });
  await file(EUR_FUND, 'custody_units', 9000, { position_id: POS.eur });
  await file(FUND, 'reserve', h.reserve ? null : 5_000_000, { position_id: POS.eskerfield });
  await file(EUR_FUND, 'reserve', 0);
  if (h.waterfall) proposeCarry(w.db);
  return w;
}
/** A proposed distribution that needs a carry split: its hurdle is not confirmed (D10399). */
export function proposeCarry(db: any) {
  db.exec(`INSERT INTO fund_distribution_executions (id, uid, fund_id, request_fingerprint, proceeds_cents, liquidity_event_id, executed_by, executed_at) VALUES (50, 'execution-50', ${FUND}, 'fp-50', 18000000, 50, ${GP}, '2024-12-15 08:00:00');
    INSERT INTO fund_distributions (id, fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status, created_at) VALUES (750, ${FUND}, ${LP_ROW_A}, 10800000, 'profit_share', 50, 'pending', '2024-12-15 08:00:00'), (751, ${FUND}, ${LP_ROW_B}, 7200000, 'profit_share', 50, 'pending', '2024-12-15 08:00:00');`);
}
export const read = async (w: World, id = PERIOD, who = GP) => (await w.request(`/${FUND}/periods/${id}`, who)).body;
export async function closeAndIssue(w: World, id = PERIOD, approve = false) {
  const digest = (await read(w, id)).digest;
  const steps = [await w.request(`/${FUND}/periods/${id}/close`, GP, 'POST', { digest })];
  if (approve) steps.push(await w.request(`/${FUND}/periods/${id}/approve`, REVIEWER, 'POST', { digest }));
  steps.push(await w.request(`/${FUND}/periods/${id}/issue`, GP, 'POST', { digest }));
  return steps;
}
