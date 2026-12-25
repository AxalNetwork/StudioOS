/**
 * D10653 (#10653) — a fund period close, read: the checklist, the
 * reconciliation against independent totals, the held items with their owners,
 * the golden metrics, the replay check and each LP's statement figures.
 *
 * It reads the fund's own records as of the period's last day (calls and
 * withdrawals as D10462 reads them, holdings and prices as D10466 does, the
 * issued fee period, paid distributions, the posted ledger) and compares each
 * total with the one recorded apart from the platform in `fund_close_records`.
 *
 * ONLY A REHEARSAL FUND. Every entry point starts from `fund_close_rehearsals`,
 * where an admin marked the fund's records as synthetic. A fund with no row
 * there, or whose mark was undone, is never read here, and its live reports do not depend on this file.
 *
 * THE HOLD RULE. A figure that is missing, unmatched or different is held: its
 * line says why, it names an owner, and the calculation it feeds is null, not
 * zero. One entity is one currency; nothing here adds two entities together.
 * Carry is cumulative across the whole fund (D10399), but the fund's hurdle and
 * its treatment of executed events are not confirmed there, so a distribution
 * that needs a carry split is always held; this file picks no rule.
 */
import type { Env } from '../types';
import { allocate, issuedFeePeriod, packLps, quarterPeriod, type Line, type Period } from './fundReportBuild';
import { majorToMinor } from '../../../frontend/src/lib/money.js';
import { calculatePerformance, readFundPerformance } from './fundPerformance';
import { positionMarkIdSql } from './portfolioValuation';
import { sha256Hex } from './fundReportDrafts';
import { effectiveDisplayName } from './profileExpansion';
import { highWaterOf, replay, type Balances, type CloseEvent, type HighWater, type ReplayRow } from './fundCloseReplay';

export class CloseRefusal extends Error {
  status: number; code: string; publicMessage: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; this.publicMessage = message; }
}

export const CLOSE_ITEMS = ['calls', 'receipts', 'holdings', 'custody', 'prices', 'fees', 'reserves', 'distributions', 'waterfall', 'ledger'] as const;
export type CloseItem = (typeof CLOSE_ITEMS)[number];
export type HoldKind =
  | 'unmatched_receipt' | 'custody_difference' | 'custody_unrecorded' | 'missing_price' | 'unknown_reserve' | 'rule_not_approved'
  | 'no_independent' | 'difference' | 'not_recorded' | 'currency_mixed' | 'undated_distribution' | 'golden_difference' | 'replay_difference';
export type OwnerRole = 'gp' | 'fund_admin';

/** What each held reason stops. A calculation named here is null while the hold stands. */
const NAV_BASED = ['nav', 'rvpi', 'tvpi', 'xirr', 'lp_nav_share'] as const;
const HOLDS: Partial<Record<HoldKind, readonly string[]>> = {
  unmatched_receipt: ['received'], custody_difference: ['units'], custody_unrecorded: ['units'], missing_price: NAV_BASED,
  unknown_reserve: ['reserves'], rule_not_approved: ['carry_split'], undated_distribution: ['distributed', 'dpi', 'tvpi', 'xirr'],
};
const ITEM_HOLDS: Record<CloseItem | 'golden' | 'replay', readonly string[]> = {
  calls: ['called', 'dpi', 'rvpi', 'tvpi', 'xirr'], receipts: ['received'], holdings: ['cost'], custody: ['units'], prices: NAV_BASED,
  fees: ['fees'], reserves: ['reserves'], distributions: ['distributed', 'dpi', 'tvpi', 'xirr'], waterfall: ['carry_split'],
  ledger: ['ledger'], golden: [], replay: [],
};
const DEFAULT_OWNER: Partial<Record<CloseItem | 'golden' | 'replay', OwnerRole>> = { receipts: 'fund_admin', custody: 'fund_admin', ledger: 'fund_admin' };

export type Entity = { id: number; name: string; currency: string; main: boolean; vintage_year?: unknown; status?: unknown };
export type Hold = {
  key: string; entity_id: number; currency: string; item: CloseItem | 'golden' | 'replay'; kind: HoldKind; subject: string | null;
  amount_minor: number | null; units: number | null; holds: readonly string[];
};
export type CloseLine = {
  key: string; item: CloseItem; label: string; detail: string | null; unit: 'minor' | 'units' | 'positions';
  platform: number | null; independent: number | null; difference: number | null; count: number | null;
  state: 'matched' | 'held' | 'not_needed'; reason: HoldKind | null;
};
export type Metric = { key: string; golden: number | null; close: number | null; unit: 'bps' | 'minor'; state: 'matched' | 'held' | 'difference' | 'no_independent' | 'unavailable' };
export type PeriodRow = { id: number; fund_id: number; period: string; period_start: string; period_end: string; status: string; notes: string | null; issued_at: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
async function rows<T = any>(env: Env, sql: string, ...binds: unknown[]): Promise<T[]> {
  const result = await env.DB.prepare(sql).bind(...binds).all<T>();
  if (result.success !== true || !Array.isArray(result.results)) throw new Error('Fund close read failed');
  return result.results;
}
/** A recorded integer amount, or a throw: an unreadable amount is never 0. */
function whole(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Fund close amount unreadable');
  return value;
}
const total = (values: number[]) => whole(values.reduce((a, b) => a + b, 0));

// ── Who and what a close covers ──────────────────────────────────────────────

/**
 * The entities one main fund's period covers, the main fund first, or null when
 * the fund is not marked as a rehearsal. An entity whose GP of record or company
 * no longer matches the main fund's is refused, so one GP never reads another's.
 */
export async function closeEntities(env: Env, mainFundId: number): Promise<Entity[] | null> {
  const found = await rows(env,
    `SELECT f.id, f.name, f.vintage_year, f.status, r.currency, (f.gp_user_id IS m.gp_user_id AND f.company_id IS m.company_id) AS same_gp
       FROM fund_close_rehearsals r JOIN vc_funds f ON f.id = r.fund_id JOIN vc_funds m ON m.id = r.main_fund_id
      WHERE r.main_fund_id = ? AND r.undone_at IS NULL ORDER BY (f.id = r.main_fund_id) DESC, f.id`, mainFundId);
  if (!found.length || Number(found[0].id) !== mainFundId) return null;
  if (found.some((f) => Number(f.same_gp) !== 1)) {
    throw new CloseRefusal(409, 'entity_gp_differs', 'An entity of this close has a different general partner of record. Correct the fund record first.');
  }
  return found.map((f) => ({ id: Number(f.id), name: String(f.name), currency: String(f.currency), main: Number(f.id) === mainFundId, vintage_year: f.vintage_year, status: f.status }));
}

export async function closePeriodRow(env: Env, fundId: number, periodId: number): Promise<PeriodRow> {
  const row = await env.DB.prepare('SELECT * FROM fund_report_periods WHERE fund_id = ? AND id = ?').bind(fundId, periodId).first<PeriodRow>();
  if (!row) throw new CloseRefusal(404, 'not_found', 'Fund or reporting period not found.');
  if (!DAY.test(String(row.period_start)) || !DAY.test(String(row.period_end)) || row.period_end < row.period_start) {
    throw new CloseRefusal(409, 'period_dates', 'Record the period’s start and end dates before its close checklist.');
  }
  return row;
}
/** The issued period this one corrects (D631's link), or null. */
export function correctsOf(row: { notes: string | null }): number | null {
  if (!row.notes) return null;
  const id = JSON.parse(row.notes)?._receipt?.corrects_period_id ?? null;
  return id === null ? null : whole(id);
}
/** The calendar quarter these dates are, so a correction labelled otherwise still finds its fee period. */
function quarterOf(start: string, end: string): Period | null {
  const q = quarterPeriod(`Q${Math.floor((Number(end.slice(5, 7)) - 1) / 3) + 1} ${end.slice(0, 4)}`);
  return q && q.start === start && q.end === end ? q : null;
}

// ── One entity ───────────────────────────────────────────────────────────────

type RecordRow = { id: number; kind: string; position_id: number | null; receipt_id: number | null; reference: string | null; value: number | null; currency: string | null };
type PositionRow = { id: number; name: string; cost: number | null; currency: string | null; shares: number | null; bought: string; mark_id: number | null; value_cents: number | null; valuation_date: string | null };

/** The records in force: a corrected one is skipped, as D10457 skips a superseded mark. */
async function liveRecords(env: Env, fundId: number, end: string) {
  return rows<RecordRow>(env,
    `SELECT r.id, r.kind, r.position_id, r.receipt_id, r.reference, r.value, r.currency FROM fund_close_records r
      WHERE r.fund_id = ? AND CASE WHEN r.kind = 'bank_receipt' THEN r.period_end <= ? ELSE r.period_end = ? END
        AND NOT EXISTS (SELECT 1 FROM fund_close_records s WHERE s.supersedes_id = r.id)
      ORDER BY r.id`, fundId, end, end);
}

/** The fund's dated events, for the replay. Undated paid distributions are a hold of their own. */
async function readEvents(env: Env, fundId: number): Promise<CloseEvent[]> {
  const calls = await rows(env, 'SELECT id, uid, amount_cents AS cents, substr(created_at, 1, 10) AS date FROM fund_capital_calls WHERE fund_id = ? ORDER BY id', fundId);
  // A legacy call line has no header and is its own call; it is numbered apart, so the two never share a high-water mark.
  const legacy = await rows(env, `SELECT c.id, COALESCE(c.amount_cents, CAST(ROUND(c.amount * 100) AS INTEGER)) AS cents, substr(c.created_at, 1, 10) AS date
     FROM capital_calls c JOIN limited_partners lp ON lp.id = c.limited_partner_id WHERE lp.fund_id = ? AND c.fund_call_id IS NULL ORDER BY c.id`, fundId);
  const withdrawals = await rows(env, "SELECT a.id, a.uid, a.fund_call_id AS call, substr(a.created_at, 1, 10) AS date FROM fund_capital_call_amendments a WHERE a.fund_id = ? AND a.kind = 'withdrawn' ORDER BY a.id", fundId);
  const receipts = await rows(env, 'SELECT id, uid, amount_cents AS cents, substr(received_on, 1, 10) AS date FROM capital_call_receipts WHERE fund_id = ? ORDER BY id', fundId);
  const paid = await rows(env, "SELECT id, source_liquidity_event_id AS event, amount_cents AS cents, substr(distributed_at, 1, 10) AS date FROM fund_distributions WHERE fund_id = ? AND status = 'paid' AND distributed_at IS NOT NULL ORDER BY id", fundId);
  const positions = await rows(env, 'SELECT id, uid, COALESCE(substr(position_date, 1, 10), substr(created_at, 1, 10)) AS date FROM portfolio_positions WHERE fund_id = ? ORDER BY id', fundId);
  const prices = await rows(env, `SELECT v.id, v.uid, v.position_id AS position, v.value_cents AS cents, v.valuation_date AS date, v.created_at AS recorded
     FROM fund_position_valuations v JOIN portfolio_positions p ON p.id = v.position_id WHERE p.fund_id = ? ORDER BY v.id`, fundId);
  const row = (r: any) => ({ uid: String(r.uid ?? r.id), id: Number(r.id), date: String(r.date) });
  return [
    ...calls.map((r): CloseEvent => ({ ...row(r), kind: 'call', ref: String(r.id), cents: whole(r.cents) })),
    ...legacy.map((r): CloseEvent => ({ ...row(r), kind: 'legacy_call', ref: `line:${r.id}`, cents: whole(r.cents) })),
    ...withdrawals.map((r): CloseEvent => ({ ...row(r), kind: 'withdrawal', ref: String(r.call) })),
    ...receipts.map((r): CloseEvent => ({ ...row(r), kind: 'receipt', cents: whole(r.cents) })),
    ...positions.map((r): CloseEvent => ({ ...row(r), kind: 'position', ref: String(r.id) })),
    ...prices.map((r): CloseEvent => ({ ...row(r), kind: 'price', ref: String(r.position), cents: whole(r.cents), recorded: String(r.recorded) })),
    ...paid.map((r): CloseEvent => ({ ...row(r), kind: 'distribution', ref: r.event == null ? `line:${r.id}` : `event:${r.event}`, cents: whole(r.cents) })),
  ];
}

const bps = (ratio: number | null) => (ratio === null ? null : Math.sign(ratio) * Math.round(Math.abs(ratio) * 10_000));
const missing = (reason: string): Line => ({ cents: null, reason });
export const HELD_PRICE = 'Held: a position has no price at the period end.';
const HELD_UNRECONCILED = 'Held: the fund team has not reconciled this figure yet.';

export type EntityClose = Awaited<ReturnType<typeof readEntity>>;

async function readEntity(env: Env, entity: Entity, period: PeriodRow, earlier: Array<{ label: string; end: string; entity: any }>) {
  const end = period.period_end; const cur = entity.currency;
  const records = await liveRecords(env, entity.id, end);
  const holds: Hold[] = []; const lines: CloseLine[] = [];
  const hold = (item: Hold['item'], kind: HoldKind, key: string, extra: { subject?: string | null; amount?: number | null; units?: number | null } = {}) => {
    holds.push({ key: `${entity.id}:${kind}:${key}`, entity_id: entity.id, currency: cur, item, kind, subject: extra.subject ?? null,
      amount_minor: extra.amount ?? null, units: extra.units ?? null, holds: HOLDS[kind] ?? ITEM_HOLDS[item] });
  };
  const independentOf = (kind: string) => records.find((r) => r.kind === kind) ?? null;
  /** A platform total beside its independent one. Missing, in another currency or different: held. */
  const compare = (item: CloseItem, key: string, label: string, platform: number | null, opts: { detail?: string | null; count?: number | null; heldBy?: HoldKind } = {}) => {
    const record = independentOf(key);
    const independent = record ? whole(record.value) : null;
    let reason: HoldKind | null = opts.heldBy ?? null;
    if (!reason) {
      reason = platform === null ? 'not_recorded' : independent === null ? 'no_independent'
        : record!.currency !== cur ? 'currency_mixed' : platform !== independent ? 'difference' : null;
      if (reason) hold(item, reason, key, { subject: label, amount: reason === 'difference' ? Math.abs(platform! - independent!) : null });
    }
    const comparable = platform !== null && independent !== null && reason !== 'currency_mixed' && !opts.heldBy;
    lines.push({ key, item, label, detail: opts.detail ?? null, unit: 'minor', platform, independent: reason === 'currency_mixed' ? null : independent,
      difference: comparable ? platform! - independent! : null, count: opts.count ?? null, state: reason ? 'held' : 'matched', reason });
  };

  // 1. Capital calls: issued, withdrawn (D10462: from its own day) and settled in full. A legacy line with no header is its own call.
  const calls = await rows<{ cents: number; date: string; withdrawn: number; received: number }>(env,
    `SELECT fc.amount_cents AS cents, substr(fc.created_at, 1, 10) AS date,
            EXISTS (SELECT 1 FROM fund_capital_call_amendments w WHERE w.fund_call_id = fc.id AND w.kind = 'withdrawn' AND substr(w.created_at, 1, 10) <= ?) AS withdrawn,
            COALESCE((SELECT SUM(r.amount_cents) FROM capital_call_receipts r JOIN capital_calls cc ON cc.id = r.capital_call_id
                       WHERE cc.fund_call_id = fc.id AND substr(r.received_on, 1, 10) <= ?), 0) AS received
       FROM fund_capital_calls fc WHERE fc.fund_id = ? AND substr(fc.created_at, 1, 10) <= ?
     UNION ALL
     SELECT COALESCE(c.amount_cents, CAST(ROUND(c.amount * 100) AS INTEGER)), substr(c.created_at, 1, 10), 0,
            COALESCE((SELECT SUM(r.amount_cents) FROM capital_call_receipts r WHERE r.capital_call_id = c.id AND substr(r.received_on, 1, 10) <= ?), 0)
       FROM capital_calls c JOIN limited_partners lp ON lp.id = c.limited_partner_id
      WHERE lp.fund_id = ? AND c.fund_call_id IS NULL AND substr(c.created_at, 1, 10) <= ?`,
    end, end, entity.id, end, end, entity.id, end);
  const withdrawn = calls.filter((c) => Number(c.withdrawn)); const inForce = calls.filter((c) => !Number(c.withdrawn));
  const settled = inForce.filter((c) => whole(c.received) >= whole(c.cents));
  const sumOf = (list: Array<{ cents: number }>) => total(list.map((c) => whole(c.cents)));
  compare('calls', 'calls_issued', 'Calls issued', sumOf(calls), { count: calls.length });
  compare('calls', 'calls_withdrawn', 'Calls withdrawn', sumOf(withdrawn), { count: withdrawn.length });
  compare('calls', 'calls_settled', 'Calls settled', sumOf(settled), { count: settled.length });

  // 2. Receipts: every recorded receipt has one bank line of the same amount, and every bank line one receipt.
  const receipts = await rows<{ id: number; cents: number; lp: string | null }>(env,
    `SELECT r.id, r.amount_cents AS cents, COALESCE(u.name, lp.name) AS lp FROM capital_call_receipts r JOIN limited_partners lp ON lp.id = r.limited_partner_id
       LEFT JOIN users u ON u.id = lp.user_id WHERE r.fund_id = ? AND substr(r.received_on, 1, 10) <= ? ORDER BY r.id`, entity.id, end);
  const bank = records.filter((r) => r.kind === 'bank_receipt');
  const used = new Set<number>(); let receiptReason: HoldKind | null = null;
  const fail = (kind: HoldKind, key: string, extra: Parameters<typeof hold>[3]) => { receiptReason = kind; hold('receipts', kind, key, extra); };
  for (const line of bank) {
    if (line.currency !== cur) { fail('currency_mixed', `bank:${line.id}`, { subject: line.reference }); continue; }
    const match = receipts.find((r) => r.id === Number(line.receipt_id));
    if (!match || used.has(match.id) || whole(match.cents) !== whole(line.value)) {
      fail('unmatched_receipt', `bank:${line.id}`, { subject: line.reference, amount: whole(line.value) }); continue;
    }
    used.add(match.id);
  }
  for (const r of receipts) if (!used.has(r.id)) fail('unmatched_receipt', `receipt:${r.id}`, { subject: r.lp, amount: whole(r.cents) });
  const received = total(receipts.map((r) => whole(r.cents)));
  const banked = bank.some((b) => b.currency !== cur) ? null : total(bank.map((b) => whole(b.value)));
  if (!receipts.length && !bank.length && settled.length) fail('not_recorded', 'receipts', { subject: 'Receipts' });
  lines.push({ key: 'receipts', item: 'receipts', label: 'Receipts', detail: null, unit: 'minor', platform: received, independent: banked,
    difference: banked === null ? null : received - banked, count: receipts.length, state: receiptReason ? 'held' : 'matched', reason: receiptReason });

  // 3. Holdings at cost, held on the last day (D10466).
  const positions = await rows<PositionRow>(env,
    `SELECT p.id, COALESCE(pr.name, 'Position ' || p.id) AS name, p.invested_amount_minor AS cost, p.currency, p.shares,
            COALESCE(substr(p.position_date, 1, 10), substr(p.created_at, 1, 10)) AS bought, v.id AS mark_id, v.value_cents, v.valuation_date
       FROM portfolio_positions p LEFT JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN fund_position_valuations v ON v.id = ${positionMarkIdSql('p.id')}
      WHERE p.fund_id = ? AND COALESCE(substr(p.position_date, 1, 10), substr(p.created_at, 1, 10)) <= ? ORDER BY p.id`, end, entity.id, end);
  const foreign = positions.filter((p) => p.currency !== cur);
  for (const p of foreign) hold('holdings', 'currency_mixed', `position:${p.id}`, { subject: p.name });
  const uncosted = positions.some((p) => p.cost === null);
  const cost = foreign.length || uncosted ? null : total(positions.map((p) => whole(p.cost)));
  compare('holdings', 'holdings', 'Holdings at cost', cost, { count: positions.length, ...(foreign.length ? { heldBy: 'currency_mixed' as const } : {}) });

  // 4. Custody: the shares on record against the custodian's count, one company at a time.
  const custody = records.filter((r) => r.kind === 'custody_units'); let agreed = 0;
  for (const p of positions) {
    const count = custody.find((r) => Number(r.position_id) === p.id);
    const ours = p.shares === null ? null : Number(p.shares); const theirs = count ? Number(count.value) : null;
    if (ours !== null && theirs !== null && ours === theirs) { agreed += 1; continue; }
    const kind = ours === null || theirs === null ? 'custody_unrecorded' : 'custody_difference';
    const gap = ours === null || theirs === null ? null : ours - theirs;
    hold('custody', kind, `position:${p.id}`, { subject: p.name, units: gap === null ? null : Math.abs(gap) });
    lines.push({ key: `custody:${p.id}`, item: 'custody', label: 'Custody · shares', detail: p.name, unit: 'units', platform: ours, independent: theirs,
      difference: gap, count: null, state: 'held', reason: kind });
  }
  if (agreed === positions.length) {
    lines.push({ key: 'custody', item: 'custody', label: 'Custody · positions agreed', detail: null, unit: 'positions', platform: positions.length, independent: agreed,
      difference: 0, count: positions.length, state: 'matched', reason: null });
  }

  // 5. Prices: a position with no dated price holds NAV and all that needs it. Its cost is shown apart, never added in.
  const unpriced = positions.filter((p) => p.mark_id === null); const priced = positions.filter((p) => p.mark_id !== null);
  for (const p of unpriced) hold('prices', 'missing_price', `position:${p.id}`, { subject: p.name, amount: p.currency === cur && p.cost !== null ? whole(p.cost) : null });
  const recorded = await readFundPerformance(env, entity, end, { pointInTime: true });
  const navHeld = unpriced.length > 0 || foreign.length > 0;
  const nav = navHeld ? null : recorded.nav_cents;
  const pricedNav = foreign.length || !priced.length ? null : total(priced.map((p) => whole(p.value_cents)));
  const heldAtCost = !unpriced.length ? 0 : unpriced.some((p) => p.cost === null || p.currency !== cur) ? null : total(unpriced.map((p) => whole(p.cost)));
  compare('prices', 'nav', 'Prices · NAV', navHeld ? pricedNav : nav, { count: priced.length, ...(navHeld ? { heldBy: unpriced.length ? 'missing_price' as const : 'currency_mixed' as const } : {}) });

  // 6. Fees: the quarter's issued fee period.
  const quarter = quarterOf(period.period_start, end);
  const fee = quarter ? await issuedFeePeriod(env, entity.id, quarter) : null;
  compare('fees', 'fees', 'Fees', fee ? whole(fee.net_cents) : null, { detail: 'Management fee' });

  // 7. Reserves: each is an amount, or known with no amount. None on file is unknown, not zero.
  const reserves = records.filter((r) => r.kind === 'reserve');
  let reserveReason: HoldKind | null = null;
  if (!reserves.length) { reserveReason = 'unknown_reserve'; hold('reserves', 'unknown_reserve', 'none', {}); }
  for (const r of reserves) {
    const subject = positions.find((p) => p.id === Number(r.position_id))?.name ?? null;
    if (r.value === null) { reserveReason = 'unknown_reserve'; hold('reserves', 'unknown_reserve', r.position_id === null ? 'fund' : `position:${r.position_id}`, { subject }); }
    else if (r.currency !== cur) { reserveReason = 'currency_mixed'; hold('reserves', 'currency_mixed', `record:${r.id}`, { subject }); }
  }
  const reserved = reserveReason ? null : total(reserves.map((r) => whole(r.value)));
  compare('reserves', 'reserves', 'Reserves', reserved, { count: reserves.length, ...(reserveReason ? { heldBy: reserveReason } : {}) });

  // 8. Distributions paid by the last day. A paid row with no date cannot be placed, so it holds.
  const paid = await rows<{ event: number | null; id: number; cents: number }>(env,
    "SELECT id, source_liquidity_event_id AS event, amount_cents AS cents FROM fund_distributions WHERE fund_id = ? AND status = 'paid' AND substr(distributed_at, 1, 10) <= ?", entity.id, end);
  const undated = await rows<{ id: number; cents: number }>(env, "SELECT id, amount_cents AS cents FROM fund_distributions WHERE fund_id = ? AND status = 'paid' AND distributed_at IS NULL", entity.id);
  for (const d of undated) hold('distributions', 'undated_distribution', `line:${d.id}`, { amount: whole(d.cents) });
  const distributed = sumOf(paid); const paidEvents = new Set(paid.map((d) => (d.event === null ? `line:${d.id}` : `event:${d.event}`))).size;
  compare('distributions', 'distributions', 'Distributions', distributed, { count: paidEvents, ...(undated.length ? { heldBy: 'undated_distribution' as const } : {}) });

  // 9. The waterfall rule (D10399: the hurdle and the executed events are not confirmed). Any proceeds not paid to LPs in full, and any
  //    proposed line, need a carry split, so they are held. Nothing here computes or approves one.
  const executions = await rows<{ id: number; proceeds: number; event: number | null; paid: number }>(env,
    `SELECT e.id, e.proceeds_cents AS proceeds, e.liquidity_event_id AS event,
            COALESCE((SELECT SUM(d.amount_cents) FROM fund_distributions d WHERE d.fund_id = e.fund_id AND d.source_liquidity_event_id = e.liquidity_event_id
                       AND d.status = 'paid' AND substr(d.distributed_at, 1, 10) <= ?), 0) AS paid
       FROM fund_distribution_executions e WHERE e.fund_id = ? AND substr(e.executed_at, 1, 10) <= ?`, end, entity.id, end);
  const executed = new Set(executions.map((e) => e.event));
  const proposed = await rows<{ id: number; event: number | null; cents: number }>(env,
    `SELECT id, source_liquidity_event_id AS event, amount_cents AS cents FROM fund_distributions
      WHERE fund_id = ? AND substr(created_at, 1, 10) <= ? AND (status = 'pending' OR (status = 'paid' AND distribution_type = 'profit_share'))`, entity.id, end);
  let split = 0;
  for (const e of executions) if (whole(e.proceeds) !== whole(e.paid)) { split += 1; hold('waterfall', 'rule_not_approved', `execution:${e.id}`, { amount: Math.abs(whole(e.proceeds) - whole(e.paid)) }); }
  const loose = proposed.filter((d) => d.event === null || !executed.has(d.event));
  for (const event of new Set(loose.map((d) => d.event))) {
    split += 1; const mine = loose.filter((d) => d.event === event);
    hold('waterfall', 'rule_not_approved', event === null ? 'proposed' : `event:${event}`, { amount: sumOf(mine) });
  }
  lines.push({ key: 'waterfall', item: 'waterfall', label: 'Waterfall rule', detail: null, unit: 'minor', platform: null, independent: null, difference: null, count: split,
    state: split ? 'held' : 'not_needed', reason: split ? 'rule_not_approved' : null });

  // 10. The posted ledger to the last day: debits equal credits, and the total is the independent one.
  const [ledger] = await rows<{ debit: number | null; credit: number | null; n: number }>(env,
    `SELECT SUM(l.debit_cents) AS debit, SUM(l.credit_cents) AS credit, COUNT(*) AS n FROM fund_ledger_lines l
       JOIN fund_ledger_entries e ON e.fund_id = l.fund_id AND e.id = l.entry_id WHERE l.fund_id = ? AND e.posted = 1 AND e.entry_date <= ?`, entity.id, end);
  const debit = Number(ledger.n) ? whole(ledger.debit) : null; const credit = Number(ledger.n) ? whole(ledger.credit) : null;
  if (debit !== credit) hold('ledger', 'difference', 'balance', { subject: 'Debits and credits', amount: Math.abs(debit! - credit!) });
  compare('ledger', 'ledger', 'Ledger totals', debit, { detail: 'Debits against credits', ...(debit !== credit ? { heldBy: 'difference' as const } : {}) });

  // Golden metrics, from this fund's own performance read. That read has no distributed figure when none was paid;
  // here both sides agree it is 0, so the same working runs with that zero.
  const performance = !paid.length && !undated.length && independentOf('distributions')?.value === 0
    ? calculatePerformance(positions.map((p) => ({ id: p.id, value_cents: p.value_cents, valuation_date: p.valuation_date })),
      inForce.map((c) => ({ amount_cents: whole(c.cents), date: c.date })), [{ amount_cents: 0, date: end }], end)
    : recorded;
  const heldKeys = new Set(holds.flatMap((h) => h.holds));
  const close: Record<string, number | null> = {
    dpi_bps: bps(performance.dpi), rvpi_bps: bps(performance.rvpi), tvpi_bps: bps(performance.tvpi), xirr_bps: bps(performance.irr), nav,
  };
  const metrics: Metric[] = (['dpi_bps', 'rvpi_bps', 'tvpi_bps', 'xirr_bps', 'nav'] as const).map((key) => {
    const record = independentOf(key); const golden = record && (key !== 'nav' || record.currency === cur) ? whole(record.value) : null;
    const isHeld = heldKeys.has(key.replace('_bps', '')); const value = isHeld ? null : close[key];
    const state = isHeld ? 'held' : value === null ? (golden === null ? 'unavailable' : 'difference') : golden === null ? 'no_independent' : golden === value ? 'matched' : 'difference';
    return { key, golden, close: value, unit: key === 'nav' ? 'minor' : 'bps', state };
  });
  for (const m of metrics) {
    // The NAV line already carries NAV's own comparison.
    if (m.key !== 'nav' && (m.state === 'difference' || m.state === 'no_independent')) hold('golden', m.state === 'difference' ? 'golden_difference' : 'no_independent', m.key, { subject: m.key });
  }

  // The replay check.
  const events = await readEvents(env, entity.id);
  const platform: Balances = { called: sumOf(inForce), received, distributed, distributions: paidEvents, nav: unpriced.length || !positions.length ? null : total(positions.map((p) => whole(p.value_cents))) };
  const passes: ReplayRow[] = replay(events, end, [{ label: period.period, end, balances: platform, highWater: null },
    ...earlier.filter((e) => e.entity).map((e) => ({ label: e.label, end: e.end, balances: e.entity.balances as Balances, highWater: e.entity.high_water as HighWater }))]);
  if (passes.some((p) => p.changed.length || p.distributions !== paidEvents)) hold('replay', 'replay_difference', 'replay', {});

  const statements = await readStatements(env, entity, period, { nav, pricedNav, heldAtCost, fee, priced: priced.length, positions: positions.length,
    held: heldKeys, unpriced: unpriced.length > 0, foreign: foreign.length ? [...new Set(foreign.map((p) => p.currency ?? 'another currency'))].sort().join(', ') : null });
  const calculations = Object.fromEntries(Object.entries({
    called: performance.paid_in_cents, received, cost, nav, distributed, dpi: close.dpi_bps, rvpi: close.rvpi_bps, tvpi: close.tvpi_bps, xirr: close.xirr_bps,
    reserves: reserved, fees: fee ? whole(fee.net_cents) : null, ledger: debit, units: null, carry_split: null,
  }).map(([key, value]) => {
    const heldBy = holds.filter((h) => h.holds.includes(key)).map((h) => h.key);
    return [key, { value: heldBy.length ? null : value, state: heldBy.length ? 'held' : value === null ? 'not_recorded' : 'ready', held_by: heldBy }];
  })) as Record<string, { value: number | null; state: 'held' | 'ready' | 'not_recorded'; held_by: string[] }>;
  return {
    id: entity.id, name: entity.name, currency: cur, main: entity.main, lines, holds, metrics, calculations, replay: passes, statements,
    nav: { complete_minor: nav, priced_minor: pricedNav, held_at_cost_minor: heldAtCost, priced: priced.length, positions: positions.length },
    positions: positions.map((p) => ({ id: p.id, name: p.name, value_minor: p.value_cents, valuation_date: p.valuation_date })),
    balances: platform, high_water: highWaterOf(events),
  };
}

// ── One LP's statement ──────────────────────────────────────────────────────

export type LpStatement = Awaited<ReturnType<typeof readStatements>>[number];

/**
 * Each LP's own allocation, by commitment (`allocate`, summing to the fund's
 * figure exactly). It carries that LP's lines only: no fund total, no share
 * percentage, no other LP, no bank line and no exception owner, so nothing in
 * it can be taken from a total to find another LP's part. A calculation the
 * checklist holds is held here too: null, and named in `held`.
 */
async function readStatements(env: Env, entity: Entity, period: PeriodRow, f: {
  nav: number | null; pricedNav: number | null; heldAtCost: number | null; priced: number; positions: number;
  held: ReadonlySet<string>; unpriced: boolean; foreign: string | null;
  fee: Awaited<ReturnType<typeof issuedFeePeriod>>;
}) {
  const end = period.period_end;
  const lps = await packLps(env, entity.id, end);
  // A withdrawal zeroes the LP's line, so a call withdrawn after this period reads the share its amendment kept.
  const called = await rows<{ lp: number; line: number; cents: number; gone: string | null; lines_json: string | null }>(env,
    `SELECT cc.limited_partner_id AS lp, cc.id AS line, COALESCE(cc.amount_cents, CAST(ROUND(cc.amount * 100) AS INTEGER)) AS cents,
            substr(w.created_at, 1, 10) AS gone, w.lines_json
       FROM capital_calls cc JOIN limited_partners lp ON lp.id = cc.limited_partner_id
       LEFT JOIN fund_capital_call_amendments w ON w.fund_call_id = cc.fund_call_id AND w.kind = 'withdrawn'
      WHERE lp.fund_id = ? AND substr(cc.created_at, 1, 10) <= ?`, entity.id, end);
  const paid = await rows<{ lp: number; cents: number }>(env,
    "SELECT lp_id AS lp, SUM(amount_cents) AS cents FROM fund_distributions WHERE fund_id = ? AND status = 'paid' AND substr(distributed_at, 1, 10) <= ? GROUP BY lp_id", entity.id, end);
  const owed = (line: (typeof called)[number]): number => {
    if (!line.gone) return whole(line.cents);
    if (line.gone <= end) return 0;
    const kept = (JSON.parse(line.lines_json ?? '[]') as Array<{ line_id: number; owed_cents: number }>).find((l) => Number(l.line_id) === Number(line.line));
    return whole(kept?.owed_cents);
  };
  const shareOf = (cents: number | null, reason: string) => allocate(cents === null ? missing(reason) : { cents }, lps);
  // Why the NAV share is held. Another currency comes first: neither the priced part nor the cost can then be added up.
  const navHeld = f.foreign ? 'currency_mixed' as const : f.unpriced ? 'missing_price' as const : f.positions && f.held.has('lp_nav_share') ? 'not_reconciled' as const : null;
  const foreign = `Held: a position is recorded in ${f.foreign}, and this statement is in ${entity.currency}.`;
  const navShares = navHeld === 'currency_mixed' ? shareOf(null, foreign) : navHeld === 'not_reconciled' ? shareOf(null, HELD_UNRECONCILED)
    : shareOf(navHeld ? f.pricedNav : f.nav, f.positions ? HELD_PRICE : 'Not recorded: no position is held at the period end.');
  const heldShares = navHeld === 'currency_mixed' ? shareOf(null, foreign) : shareOf(f.heldAtCost, 'Not recorded: the cost of a position with no price is not recorded.');
  const held = [...['called', 'distributed', 'dpi', 'tvpi', 'fees'].filter((key) => f.held.has(key) || (key === 'tvpi' && navHeld)), ...(navHeld ? ['nav'] : [])];
  const isHeld = (key: string) => held.includes(key);
  return lps.map((lp) => {
    const commitment = whole(majorToMinor(Number(lp.commitment_amount), entity.currency));
    const calledCents = total(called.filter((c) => Number(c.lp) === lp.id).map(owed));
    const distributed = whole(Number(paid.find((d) => Number(d.lp) === lp.id)?.cents ?? 0));
    const navShare = navShares.get(lp.id)!; const complete = !navHeld && navShare.cents !== null;
    const over = (value: number | null) => (value === null || calledCents <= 0 ? null : bps(value / calledCents));
    return {
      schema: 'fund_close_statement/1', fund: { id: entity.id, name: entity.name }, lp: { id: lp.id, name: lp.name ?? null },
      period: { label: period.period, start: period.period_start, end }, currency: entity.currency,
      commitment_cents: whole(commitment), called_cents: isHeld('called') ? null : calledCents, uncalled_cents: isHeld('called') ? null : Math.max(0, commitment - calledCents),
      distributed_cents: isHeld('distributed') ? null : distributed, held,
      management_fee: isHeld('fees') ? missing(HELD_UNRECONCILED) : f.fee?.lines.has(lp.id) ? { cents: f.fee.lines.get(lp.id)! } as Line : missing('Not recorded: no issued management fee line for this period.'),
      nav_share: navShare, nav_complete: complete, nav_held: navHeld, priced: f.priced, positions: f.positions,
      held_share: navHeld === 'missing_price' || navHeld === 'currency_mixed' ? heldShares.get(lp.id)! : null,
      tvpi_bps: complete && !isHeld('tvpi') ? over(navShare.cents! + distributed) : null, dpi_bps: isHeld('dpi') ? null : over(distributed),
    };
  });
}

// ── The whole close ──────────────────────────────────────────────────────────

export type CloseRow = {
  id: number; uid: string; fund_id: number; report_period_id: number; revision: number; status: 'closed' | 'issued'; figures_json: string; figures_sha256: string;
  closed_by: number; closed_at: string; approved_by: number | null; approved_at: string | null; issued_by: number | null; issued_at: string | null;
};
export async function latestClose(env: Env, periodId: number): Promise<CloseRow | null> {
  return await env.DB.prepare('SELECT * FROM fund_period_closes WHERE report_period_id = ? ORDER BY revision DESC LIMIT 1').bind(periodId).first<CloseRow>() ?? null;
}
export type FrozenClose = { schema: 'fund_period_close/1'; period: { label: string; start: string; end: string }; entities: EntityClose[] };
export function frozenFigures(row: CloseRow): FrozenClose {
  const value = JSON.parse(row.figures_json);
  if (value?.schema !== 'fund_period_close/1' || !Array.isArray(value.entities)) throw new Error('Fund close unreadable');
  return value;
}

/** Every entity of the period, computed now. `digest` changes whenever any figure, hold or statement does. */
export async function computeClose(env: Env, entities: Entity[], period: PeriodRow) {
  const issued = await rows<CloseRow & { period: string }>(env,
    `SELECT c.*, p.period FROM fund_period_closes c JOIN fund_report_periods p ON p.id = c.report_period_id
      WHERE c.fund_id = ? AND c.status = 'issued' AND c.report_period_id <> ? ORDER BY c.id`, entities[0].id, period.id);
  const earlier = issued.map((row) => ({ label: row.period, figures: frozenFigures(row) })).filter((e) => e.figures.period.end <= period.period_end);
  const out: EntityClose[] = [];
  for (const entity of entities) {
    out.push(await readEntity(env, entity, period, earlier.map((e) => ({ label: e.label, end: e.figures.period.end, entity: e.figures.entities.find((x) => x.id === entity.id) }))));
  }
  const figures: FrozenClose = { schema: 'fund_period_close/1', period: { label: period.period, start: period.period_start, end: period.period_end }, entities: out };
  const json = JSON.stringify(figures);
  return { figures, json, digest: await sha256Hex(json), holds: out.flatMap((e) => e.holds) };
}

export type OwnerView = { role: OwnerRole; user_id: number | null; name: string | null; assigned: boolean; note: string | null; at: string | null };

/** The accounts that can own a held item: the GP of record and the fund administrator, each only when recorded. */
export async function ownerChoices(env: Env, fund: any): Promise<Array<{ role: OwnerRole; user_id: number; name: string | null }>> {
  const out: Array<{ role: OwnerRole; user_id: number; name: string | null }> = [];
  for (const [role, id] of [['gp', fund.gp_user_id], ['fund_admin', fund.fund_admin_user_id]] as const) {
    if (id === null || id === undefined) continue;
    const user = await env.DB.prepare('SELECT name, display_name FROM users WHERE id = ?').bind(id).first<any>();
    if (user) out.push({ role, user_id: Number(id), name: effectiveDisplayName(user) });
  }
  return out;
}

/** Each hold's owner: the last one assigned, else the default for its item, else the GP of record. */
export async function holdOwners(env: Env, fund: any, periodId: number, holds: Hold[]): Promise<Map<string, OwnerView>> {
  const choices = await ownerChoices(env, fund);
  const assigned = await rows(env,
    `SELECT o.exception_key, o.owner_role, o.owner_user_id, o.note, o.created_at, u.name, u.display_name FROM fund_close_exception_owners o
       LEFT JOIN users u ON u.id = o.owner_user_id WHERE o.report_period_id = ? ORDER BY o.id`, periodId);
  const out = new Map<string, OwnerView>();
  for (const h of holds) {
    const last = assigned.filter((a) => a.exception_key === h.key).at(-1);
    if (last) { out.set(h.key, { role: last.owner_role, user_id: Number(last.owner_user_id), name: effectiveDisplayName(last), assigned: true, note: last.note ?? null, at: last.created_at }); continue; }
    const role = DEFAULT_OWNER[h.item] ?? 'gp';
    const pick = choices.find((c) => c.role === role) ?? choices.find((c) => c.role === 'gp') ?? choices[0];
    out.set(h.key, { role: pick?.role ?? role, user_id: pick?.user_id ?? null, name: pick?.name ?? null, assigned: false, note: null, at: null });
  }
  return out;
}

const who = async (env: Env, id: number | null) => (id === null ? null
  : effectiveDisplayName(await env.DB.prepare('SELECT name, display_name FROM users WHERE id = ?').bind(id).first<any>()));
export async function closeView(env: Env, row: CloseRow | null) {
  if (!row) return null;
  return { revision: row.revision, status: row.status, digest: row.figures_sha256, closed_at: row.closed_at, closed_by: await who(env, row.closed_by),
    approved_at: row.approved_at, approved_by: await who(env, row.approved_by), issued_at: row.issued_at, issued_by: await who(env, row.issued_by) };
}

/** The GP's and the reviewer's checklist. An issued period reads what was frozen, never today's records. */
export async function readChecklist(env: Env, fund: any, entities: Entity[], period: PeriodRow) {
  const row = await latestClose(env, period.id); const corrects = correctsOf(period);
  const frozen = row?.status === 'issued' ? frozenFigures(row) : null;
  const now = frozen ? null : await computeClose(env, entities, period);
  const figures = frozen ?? now!.figures; const digest = frozen ? row!.figures_sha256 : now!.digest;
  const holds = figures.entities.flatMap((e) => e.holds);
  const owners = await holdOwners(env, fund, period.id, holds);
  const items = CLOSE_ITEMS.map((key) => {
    const states = figures.entities.flatMap((e) => e.lines.filter((l) => l.item === key).map((l) => l.state));
    const held = states.includes('held') || holds.some((h) => h.item === key);
    return { key, state: held ? 'held' as const : states.includes('matched') ? 'matched' as const : 'not_needed' as const, holds: holds.filter((h) => h.item === key).map((h) => h.key) };
  });
  const empty = figures.entities.every((e) => !e.positions.length && !e.balances.called && !e.balances.received && !e.balances.distributions);
  return {
    rehearsal: true as const, period: { id: period.id, label: period.period, start: period.period_start, end: period.period_end, status: period.status, corrects_period_id: corrects },
    read_at: new Date().toISOString(), digest, frozen: frozen !== null, empty, items,
    holds: holds.map((h) => ({ ...h, owner: owners.get(h.key)! })),
    // The statements stay behind their own read, one LP at a time.
    entities: figures.entities.map(({ statements, high_water: _high, balances: _balances, holds: _holds, ...e }) => ({ ...e, lps: statements.map((s) => ({ id: s.lp.id, name: s.lp.name })) })),
    owner_choices: await ownerChoices(env, fund), close: await closeView(env, row),
    records_changed: row !== null && row.status === 'closed' && row.figures_sha256 !== digest,
  };
}
