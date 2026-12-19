/**
 * Portfolio cap-table / ownership view (Support stage).
 *
 * Records the fund's round-by-round positions (dilution over time) in
 * `portfolio_positions`, and reuses the existing `cap_table_holders` snapshot
 * (Carta integration, migration 020) for the current holder breakdown. Founders
 * have /build/captable; investors had no equivalent — this closes that gap.
 *
 * Mounted at /api/positions. Added to STUDIO_PREFIXES so founders get a 402;
 * admin/investor bypass the studio gate and are narrowed here via canViewLpData.
 * D4636 part 5: a founder who is GP of record passes that gate on the five
 * reads below (`STUDIO_GP_READS`, middleware/requireTier.ts); writes do not.
 *
 * Who reads which rows (D1057, D4636 parts 2 and 3), evaluated per request:
 *   admin       every recorded position
 *   holder      every round recorded in a company they hold through a
 *               confirmed commitment (`investorHeldProjectIds`), company-scoped
 *   GP of record  the rounds attributed to the funds they run
 *               (`managedFundIds`: institutional tier, GP of record, active
 *               company), with those funds' marks and distributions and the
 *               firm-level marks of the same companies
 * A company the caller both holds and reaches as GP reads as held.
 * Part 4: the five reads admit a GP of record without an investor licence to
 * their funds' companies only (no held rows); a caller with neither the
 * licence nor a fund is 403, as before. Writes stay admin-only.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth, requireAdmin, canViewLpData } from '../auth';
import { assertAdminAct } from '../services/fundAdminAccess';
import { logAdminAction } from '../services/adminAudit';
import { mapError, nowIso, newUid, todayIso } from './_t13t14t15_helpers';
import {
  computeFundMetricsMinor, rollUpPositionMinor, toMinorUnits, fromMinorUnits, singleCurrency, PORTFOLIO_CURRENCY, completedPeriod, currentPeriod, daysSince, periodBounds,
  periodComplete, periodCounts, reportDue, REPORT_DUE_DEFAULT_DAYS,
  type MinorCashFlow, type KpiCadence,
} from '../services/portfolioMetrics';
import {
  latestProjectMarks, carryingValue, carryingValueMinor, MARK_UNAVAILABLE_REASONS, MarksUnreadableError,
  type ProjectMark,
} from '../services/portfolioValuation';
import { refuse } from '../util/refusal';
import { HELD_SCOPE, investorHeldProjectIds, investorActiveCompany } from './_investorProjectScope';
import { managedFundIds } from '../services/fundGpAccess';
import { readReportingRules } from '../services/portfolioReportingRules';

const r = new Hono<{ Bindings: Env }>();

/**
 * D10457 (#10457): a position row as stored. Money is `invested_amount_minor`
 * (integer cents) with its `currency`; the REAL `invested_amount` is still
 * written, derived from the integer, but never read here.
 */
type PositionRow = {
  id: number; uid: string; fund_id: number | null; project_id: number;
  round_name: string; invested_amount_minor: number | null; currency: string | null; shares: number | null;
  price_per_share: number | null; ownership_pct: number | null; position_date: string | null;
  created_by: number | null; created_at: string; updated_at: string; closing_line_uid?: string | null;
};

/**
 * D10457: a stored row with its money in dollars under the field names the API
 * has always returned (`invested_amount`, `fmv`, `post_money`, `amount`), from
 * the integer columns. The `_minor` fields are dropped so no response changes shape.
 */
function positionOut<T extends Record<string, any>>(row: T | null): any {
  if (!row) return row;
  const { invested_amount_minor, ...rest } = row as any;
  return { ...rest, invested_amount: fromMinorUnits(invested_amount_minor) };
}
function markOut<T extends Record<string, any>>(row: T | null): any {
  if (!row) return row;
  const { fmv_minor, post_money_minor, ...rest } = row as any;
  return { ...rest, fmv: fromMinorUnits(fmv_minor), post_money: fromMinorUnits(post_money_minor) };
}
function distributionOut<T extends Record<string, any>>(row: T | null): any {
  if (!row) return row;
  const { amount_minor, ...rest } = row as any;
  return { ...rest, amount: fromMinorUnits(amount_minor) };
}

/**
 * D10457: a total across two currencies is refused, never summed. No writer
 * records a currency other than USD today, so this answers only a row written
 * some other way; it says which currencies it found.
 */
function mixedCurrency(c: any, currencies: string[]) {
  return refuse(c, 409, {
    code: 'currency_mixed',
    message: 'These portfolio amounts are recorded in more than one currency, so no total is given. Nothing is converted.',
    extra: { currencies },
  });
}

function num(v: any): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** YYYY-MM-DD, validated. Dates drive IRR, so a malformed one is a 400. */
function isoDate(v: any): string | null {
  if (v == null || v === '') return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) ? s : null;
}

const MARK_BASES = new Set(['round_price', 'secondary', 'gp_estimate', 'write_down', 'cost']);
const DIST_KINDS = new Set(['exit', 'secondary', 'dividend', 'recapitalization']);

/**
 * Latest mark per project (build queue #125). One grouped query rather
 * than per-project lookups — the old per-row pattern here was an N+1.
 *
 * D4644 (#4644): the selection itself moved to
 * `services/portfolioValuation.ts`, so this read, the fund board and the
 * fund's performance read all pick the same record. The old query here took
 * `MAX(as_of_date)` and then read bare columns, so a mark corrected for the
 * same effective date was resolved by SQLite's arbitrary choice of row; and it
 * ignored `fund_id`, so one fund's mark could price another fund's position.
 * Both are now decided by the documented rule. These two investor reads are
 * the project-level aggregate, hence the `firm` scope.
 */
async function latestMarksByProject(env: Env, projectIds: number[] | null = null, asOf: string | null = null) {
  return latestProjectMarks(env, { projectIds, asOf, scope: { kind: 'firm' } });
}

/**
 * D4636 part 3: what a caller of these reads may see.
 *
 * `held` is D1057's company scope, unchanged: null for an admin (every
 * position), else the companies the caller holds. `funds` is the GP arm: the
 * funds the fund operating gate lets this caller run, so a GP who is
 * reassigned, drops below the institutional tier or switches active company
 * loses the arm on the next read. `gpOnly` is the companies reached through
 * that arm alone, where the caller reads their funds' rows and not the whole
 * company. The CSVs feed the bound `instr` predicates below.
 *
 * D4636 part 4: the scope is also the licence gate of the five reads. A caller
 * who passes `canViewLpData` (admin or an investor licence) is scoped as in
 * part 3. A caller who fails it but runs at least one fund is admitted to
 * their funds' companies only: `held` is forced to [] rather than read, because
 * `investorHeldProjectIds` answers null ("every row") for a caller without the
 * investor licence. Anyone else gets null, which each read answers with 403.
 */
export type PositionScope = {
  held: number[] | null;
  funds: number[];
  gpOnly: number[];
  heldCsv: string | null;
  fundCsv: string;
  gpOnlyCsv: string;
  /** Every company the caller sees, or null for every company. */
  visibleCsv: string | null;
};

/** A company holding never grants another fund's reporting-rule history. */
export function reportingRuleFundId(scope: Pick<PositionScope,'held'|'funds'>, raw: number|null): number|null {
 return raw !== null && (scope.held === null || scope.funds.includes(Number(raw))) ? Number(raw) : null;
}

export async function positionScope(c: any, user: any): Promise<PositionScope | null> {
  const licensed = canViewLpData(user);
  // Never the held read without the licence: it is null, every row, for a non-investor.
  const held = licensed ? await investorHeldProjectIds(c.env, user, await investorActiveCompany(c, user)) : [];
  if (held == null) {
    return { held: null, funds: [], gpOnly: [], heldCsv: null, fundCsv: '', gpOnlyCsv: '', visibleCsv: null };
  }
  const funds = await managedFundIds(c, user);
  if (!licensed && funds.length === 0) return null;
  let gpOnly: number[] = [];
  if (funds.length > 0) {
    const fundCsv = funds.join(',');
    const rows = await c.env.DB.prepare(
      `SELECT DISTINCT project_id FROM portfolio_positions
        WHERE instr(',' || ? || ',', ',' || CAST(fund_id AS TEXT) || ',') > 0`,
    ).bind(fundCsv).all();
    const heldSet = new Set(held);
    gpOnly = ((rows.results || []) as Array<{ project_id: number }>)
      .map((r) => Number(r.project_id)).filter((id) => Number.isFinite(id) && !heldSet.has(id));
  }
  return {
    held, funds, gpOnly,
    heldCsv: held.join(','),
    fundCsv: funds.join(','),
    gpOnlyCsv: gpOnly.join(','),
    visibleCsv: [...held, ...gpOnly].join(','),
  };
}

/**
 * The carrying-value mark per company under a position scope. A held company
 * (or every company, for an admin) keeps the firm scope these reads always
 * used. A company reached only as GP reads the marks of the funds the caller
 * runs and the firm-level ones (`latestProjectMarks`' fund scope, per fund),
 * merged by the same precedence: the newer effective date wins; on one date a
 * fund's own mark beats a firm-level one; two of the caller's funds with
 * marks on one date are a conflict, as in the firm scope.
 */
async function scopedLatestMarks(env: Env, scope: PositionScope, asOf: string | null) {
  return selectMarks(env, scope.held, scope.gpOnly, scope.funds, asOf);
}

/**
 * D10456 (#10456): the one selection the list, the analytics and the detail all
 * use. `held` companies (null: every company) read the firm scope; `gpOnly`
 * companies read each of `funds`' scopes, merged as described above. The
 * detail passes its one company on whichever side the caller reaches it, so it
 * can never pick a different row from the list. Throws `MarksUnreadableError`
 * when a marks read fails.
 */
async function selectMarks(env: Env, held: number[] | null, gpOnly: number[], funds: number[], asOf: string | null) {
  const out = await latestMarksByProject(env, held, asOf);
  if (gpOnly.length === 0) return out;
  const gp = new Map<number, ProjectMark>();
  for (const fundId of funds) {
    const marks = await latestProjectMarks(env, { projectIds: gpOnly, asOf, scope: { kind: 'fund', fundId } });
    for (const [pid, mark] of marks) {
      const held = gp.get(pid);
      if (!held || mark.as_of_date > held.as_of_date) { gp.set(pid, mark); continue; }
      if (mark.as_of_date < held.as_of_date || mark.fund_id == null) continue;
      if (held.fund_id == null) { gp.set(pid, mark); continue; }
      if (mark.fund_id !== held.fund_id) gp.set(pid, { ...held, conflict: 'fund_marks_conflict' });
    }
  }
  for (const [pid, mark] of gp) out.set(pid, mark);
  return out;
}

/** D10456: a marks selection that failed answers `{ ok: false }`, never an empty map. Other errors propagate. */
async function readMarks(load: Promise<Map<number, ProjectMark>>):
  Promise<{ ok: true; marks: Map<number, ProjectMark> } | { ok: false }> {
  try { return { ok: true, marks: await load }; }
  catch (e) { if (e instanceof MarksUnreadableError) return { ok: false }; throw e; }
}
const MARKS_UNREADABLE = MARK_UNAVAILABLE_REASONS.marks_unreadable;

/** The fund-scope statement a list carries when the GP arm contributed rows. */
function gpScopeStatement(scope: PositionScope) {
  if (scope.funds.length === 0) return null;
  return {
    rule: 'gp_of_record',
    fund_ids: scope.funds,
    text: 'Positions attributed to the funds you run as general partner of record.',
  };
}

/**
 * D6206 (#6206): each company's recorded distributions under a position scope,
 * cut at `asOf` when one is given. The rows and the rule are `/analytics`'s
 * own (same scope predicate; a positive amount with a YYYY-MM-DD date, on or
 * before the cut), so the list's distributed figures add up to that read's
 * `distributed`. Only what `portfolio_distributions` stores is read.
 *
 * A failed read (thrown, unsuccessful or malformed, D6201) is reported as
 * unavailable, never as an empty set: nothing distributed and a read that did
 * not answer are different facts.
 */
async function distributedByProject(env: Env, scope: PositionScope, asOf: string | null):
  Promise<{ available: true; by: Map<number, number>; total: number; currencies: Set<string> } | { available: false; reason: string }> {
  // D10457: integer cents, and a distribution another row corrects is not counted.
  const reply = await env.DB.prepare(
    `SELECT d.project_id, d.amount_minor, d.currency, d.distribution_date
       FROM portfolio_distributions d
      WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(d.project_id AS TEXT) || ',') > 0
             OR instr(',' || ? || ',', ',' || CAST(d.fund_id AS TEXT) || ',') > 0)
        AND NOT EXISTS (SELECT 1 FROM portfolio_distributions sup WHERE sup.supersedes_distribution_id = d.id)`,
  ).bind(scope.heldCsv, scope.heldCsv, scope.fundCsv).all<any>().catch(() => null);
  if (!hasQueryResults(reply)) return { available: false, reason: 'Portfolio distributions could not be read.' };
  const by = new Map<number, number>();
  const currencies = new Set<string>();
  let total = 0;
  for (const d of reply.results) {
    const minor = Number(d.amount_minor);
    const date = isoDate(d.distribution_date);
    if (d.amount_minor == null || !Number.isInteger(minor) || !(minor > 0) || !date || (asOf && date > asOf)) continue;
    const pid = Number(d.project_id);
    by.set(pid, (by.get(pid) || 0) + minor);
    total += minor;
    if (d.currency != null) currencies.add(String(d.currency));
  }
  return { available: true, by, total, currencies };
}

// GET /api/positions — portfolio ownership summary (one row per project)
r.get('/', async (c) => {
  try {
    const user = await requireAuth(c);
    const scope = await positionScope(c, user);
    if (!scope) return c.json({ detail: 'Forbidden' }, 403);
    // D4644: this list honours `as_of` the way the metrics read below already
    // did. Before, the list always used the latest mark ever recorded while the
    // metrics beside it used the mark as of the requested date, so one page
    // could show a position and the totals priced on different days.
    const listAsOf = isoDate(c.req.query('as_of'));
    // D6887 (#6887): the rows are cut at the same date. Before, `as_of` moved
    // only the marks, so a company funded after the date was still listed and
    // the rows' invested total did not equal the analytics `paid_in` beside it.
    // Both queries below keep a cheque dated on or before `as_of` (bound twice;
    // with none, every row), dated the way `/analytics` dates it
    // (`isoDate(position_date) || isoDate(created_at)`): its position date when
    // that starts YYYY-MM-DD, else when it was recorded (`created_at` is NOT
    // NULL, so every cheque has a date).
    // Single grouped query joined to projects, replacing the previous
    // two-queries-per-project loop (N+1) that would not scale past a
    // handful of holdings.
    const rows = await c.env.DB.prepare(
      `SELECT p.project_id,
              SUM(p.invested_amount_minor) AS total_invested_minor,
              GROUP_CONCAT(DISTINCT p.currency) AS currencies,
              COUNT(*) AS rounds,
              MAX(p.position_date) AS latest_date,
              MIN(COALESCE(p.position_date, p.created_at)) AS first_date,
              pr.id AS proj_id, pr.uid AS proj_uid, pr.name AS proj_name,
              pr.sector AS proj_sector, pr.stage AS proj_stage, pr.status AS proj_status
         FROM portfolio_positions p
         LEFT JOIN projects pr ON pr.id = p.project_id AND pr.deleted_at IS NULL
        WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(p.project_id AS TEXT) || ',') > 0
               OR instr(',' || ? || ',', ',' || CAST(p.fund_id AS TEXT) || ',') > 0)
          AND (? IS NULL OR (CASE WHEN p.position_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                                  THEN substr(p.position_date, 1, 10) ELSE substr(p.created_at, 1, 10) END) <= ?)
        GROUP BY p.project_id`
    ).bind(scope.heldCsv, scope.heldCsv, scope.fundCsv, listAsOf, listAsOf).all<any>();
    // Latest ownership/round per project, also in one pass, over the same rows:
    // for a company read as GP, the latest of their funds' rounds.
    const latestRows = await c.env.DB.prepare(
      `SELECT p.project_id, p.ownership_pct, p.round_name
         FROM portfolio_positions p
         JOIN (SELECT q.project_id, MAX(COALESCE(q.position_date, q.created_at)) AS d
                 FROM portfolio_positions q
                WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(q.project_id AS TEXT) || ',') > 0
                       OR instr(',' || ? || ',', ',' || CAST(q.fund_id AS TEXT) || ',') > 0)
                  AND (? IS NULL OR (CASE WHEN q.position_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                                          THEN substr(q.position_date, 1, 10) ELSE substr(q.created_at, 1, 10) END) <= ?)
                GROUP BY q.project_id) l
           ON l.project_id = p.project_id AND l.d = COALESCE(p.position_date, p.created_at)
         WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(p.project_id AS TEXT) || ',') > 0
                OR instr(',' || ? || ',', ',' || CAST(p.fund_id AS TEXT) || ',') > 0)
         GROUP BY p.project_id`
    ).bind(scope.heldCsv, scope.heldCsv, scope.fundCsv, listAsOf, listAsOf, scope.heldCsv, scope.heldCsv, scope.fundCsv).all<any>();
    const latestBy = new Map<number, any>();
    for (const l of (latestRows.results || [])) latestBy.set(Number(l.project_id), l);
    const marksRead = await readMarks(scopedLatestMarks(c.env, scope, listAsOf));
    const marks = marksRead.ok ? marksRead.marks : new Map<number, ProjectMark>();
    const distributed = await distributedByProject(c.env, scope, listAsOf);
    // D10457: every amount this read totals must be in one currency.
    const listCurrencies = singleCurrency([
      ...(rows.results || []).flatMap((row: any) => String(row.currencies ?? '').split(',')),
      ...(distributed.available ? distributed.currencies : []),
      ...[...marks.values()].map((m) => m.currency),
    ]);
    if (!listCurrencies.ok) return mixedCurrency(c, listCurrencies.currencies);

    const items = (rows.results || []).map((row: any) => {
      const pid = Number(row.project_id);
      const latest = latestBy.get(pid);
      const mark = marks.get(pid) || null;
      const investedMinor = Number(row.total_invested_minor) || 0;
      // D4644: a mark the scope cannot choose between (two funds, one effective
      // date) is not a carrying value, so the position carries at cost and says
      // which of the two reasons applies.
      const carried = carryingValue(mark);
      const roll = rollUpPositionMinor(investedMinor, carryingValueMinor(mark));
      const reason = marksRead.ok ? carried.unavailable_reason ?? roll.unsupported : 'marks_unreadable' as const;
      return {
        project_id: pid,
        project: row.proj_id
          ? { id: row.proj_id, uid: row.proj_uid, name: row.proj_name, sector: row.proj_sector, stage: row.proj_stage, status: row.proj_status }
          : null,
        total_invested: fromMinorUnits(investedMinor),
        rounds: Number(row.rounds) || 0,
        latest_ownership_pct: latest?.ownership_pct ?? null,
        latest_round: latest?.round_name ?? null,
        latest_date: row.latest_date || null,
        // Vintage = year of first cheque, so cohort analysis is derived
        // from real position dates rather than a hand-kept field.
        vintage: row.first_date ? Number(String(row.first_date).slice(0, 4)) || null : null,
        /** D6887: the first cheque's date (YYYY-MM-DD), on or before `as_of` when one is given. */
        first_date: isoDate(row.first_date),
        // #125 — carrying value. `unmarked: true` means we are showing
        // cost because no mark exists; the UI must say so rather than
        // presenting cost as a valuation.
        // D10456: with the marks unread there is no carrying value at all. Cost
        // is not shown as one, and the position is neither marked nor unmarked.
        fmv: marksRead.ok ? roll.fmv : null,
        multiple: marksRead.ok ? roll.multiple : null,
        marked_down: marksRead.ok ? roll.marked_down : null,
        unmarked: marksRead.ok ? roll.unmarked : null,
        // Null unless the mark the scope found cannot be used as a value.
        mark_unavailable_reason: reason,
        mark_unavailable: reason ? MARK_UNAVAILABLE_REASONS[reason] : null,
        mark_as_of: carried.fmv == null ? null : mark?.as_of_date ?? null,
        mark_basis: carried.fmv == null ? null : mark?.basis ?? null,
        /** Which fund's mark answered, or null for a firm-level one (D4644 §3). */
        mark_fund_id: carried.fmv == null ? null : mark?.fund_id ?? null,
        /**
         * D6206: Σ this company's recorded distributions on or before `as_of`.
         * A measured 0 when none is recorded; null only when the distributions
         * read failed (`distributions.available` is then false).
         */
        distributed: distributed.available ? fromMinorUnits(distributed.by.get(pid) || 0) : null,
      };
    });
    const listedIds = new Set(items.map((i: any) => i.project_id));
    // D1057: the read says which companies it lists. An investor sees the ones they hold a confirmed
    // commitment in (finding 8); an admin, every recorded position. D4636 part 3: a GP of record
    // is also told which funds' positions were added.
    return c.json({
      items,
      scope: scope.held == null ? { rule: 'all_positions', text: 'Every position the studio recorded.' } : HELD_SCOPE,
      fund_scope: gpScopeStatement(scope),
      /** D6226: the Worker's UTC date, so the page ages a mark without the browser clock. */
      today: todayIso(),
      /**
       * D6206: whether the per-company `distributed` figures were read. When
       * they were, `total` is the scope's whole distributed figure (the one
       * `/analytics` sums for the same date) and `unlisted` the part of it
       * recorded against a company with no listed position, so the rows
       * reconcile to the book. When they were not, only the distributions
       * fields are unavailable; the rest of the read still answers.
       */
      /** D10456: whether the marks were read. When not, every `fmv` and `multiple` is null and the list is incomplete. */
      marks: marksRead.ok ? { available: true } : { available: false, reason: MARKS_UNREADABLE },
      incomplete: !marksRead.ok,
      distributions: distributed.available
        ? {
            available: true,
            total: fromMinorUnits(distributed.total),
            unlisted: fromMinorUnits([...distributed.by].reduce((s, [pid, v]) => (listedIds.has(pid) ? s : s + v), 0)),
          }
        : { available: false, reason: distributed.reason },
    });
  } catch (e) { return mapError(c, e); }
});

// GET /api/positions/analytics — accessible-book performance (build queue #125)
//
// Metrics computed from positions visible to this caller:
// holds: cost basis from portfolio_positions (dated by position_date),
// realisations from portfolio_distributions, carrying value from the
// latest portfolio_marks row per project. Everything is GROSS of fees
// and carry — `basis: 'gross'` rides along in the payload so the UI
// cannot silently present these as net-to-LP figures.
/**
 * GET /api/positions/marks — canvas IP1's `Mark history`, book-wide.
 *
 * REGISTERED BEFORE `/:projectUid`. Hono matches in registration order, so a
 * literal that lands after a parameter is unreachable — `marks` would be read
 * as a project uid and 404.
 *
 * THE OPS ROW SAID THIS DID NOT EXIST, AND IT WAS WRONG TWICE.
 * `investorZoneActions` marked `Mark history` unbuilt because "only the current
 * mark is stored; there is no history to open". `portfolio_marks` is a HISTORY
 * table — one row per marking event, each carrying the `as_of_date` it speaks
 * for, the `event` that caused it, the `basis` it was arrived at on and free
 * text `source` provenance. And `GET /positions/:projectUid` was ALREADY
 * returning that history, to the same `canViewLpData` readers who were looking
 * at the disabled button.
 *
 * So this route adds no access and no store. It answers the one question the
 * per-project read cannot: what happened across the whole book, in one call,
 * ordered by when it happened. Fetching that by looping the per-project
 * endpoint would be an N+1 for a page whose first job is a list.
 *
 * THE BASIS COLUMN IS WHY THE HISTORY MATTERS. `portfolio_marks.basis` is
 * `round_price | secondary | gp_estimate | write_down | cost`, and the schema's
 * own comment says why it is there: "a round-priced mark and a GP estimate must
 * never look alike to an LP". A book that shows only the latest FMV hides
 * exactly that distinction.
 *
 * Scoped identically to every other read in this file — `canViewLpData` then
 * `investorProjectIds`, through the same CSV predicate `latestMarksByProject`
 * uses, with both sides bound.
 */
r.get('/marks', async (c) => {
  try {
    const user = await requireAuth(c);
    const scope = await positionScope(c, user);
    if (!scope) return c.json({ detail: 'Forbidden' }, 403);
    // A book with no accessible projects reads as empty rather than as
    // unscoped: `investorProjectIds` returning [] must not become "all rows".
    if (scope.held != null && scope.held.length === 0 && scope.gpOnly.length === 0) {
      return c.json({ items: [], projects: 0, basis_counts: {} });
    }
    const rows = await c.env.DB.prepare(
      `SELECT m.uid, m.project_id, m.as_of_date, m.fmv_minor, m.post_money_minor,
              m.event, m.basis, m.source, m.note, m.created_at,
              p.name AS project_name, p.uid AS project_uid
         FROM portfolio_marks m
         JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
        WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(m.project_id AS TEXT) || ',') > 0
               OR (instr(',' || ? || ',', ',' || CAST(m.project_id AS TEXT) || ',') > 0
                   AND (m.fund_id IS NULL OR instr(',' || ? || ',', ',' || CAST(m.fund_id AS TEXT) || ',') > 0)))
        ORDER BY m.as_of_date DESC, m.created_at DESC
        LIMIT 500`,
    ).bind(scope.heldCsv, scope.heldCsv, scope.gpOnlyCsv, scope.fundCsv).all<any>();
    const items = (rows.results || []).map((m: any) => ({
      uid: m.uid,
      project_id: Number(m.project_id),
      project_uid: m.project_uid ?? null,
      project_name: m.project_name ?? null,
      as_of_date: m.as_of_date ?? null,
      fmv: fromMinorUnits(m.fmv_minor),
      post_money: fromMinorUnits(m.post_money_minor),
      event: m.event ?? null,
      // Never defaulted. The column has a DEFAULT of 'gp_estimate', so a NULL
      // here means a row written before that default existed — reporting it as
      // a GP estimate would be inventing the provenance the column exists to
      // record.
      basis: m.basis ?? null,
      source: m.source ?? null,
      note: m.note ?? null,
    }));
    const basisCounts: Record<string, number> = {};
    for (const m of items) {
      const key = m.basis || 'unrecorded';
      basisCounts[key] = (basisCounts[key] || 0) + 1;
    }
    return c.json({
      items,
      projects: new Set(items.map((m) => m.project_id)).size,
      basis_counts: basisCounts,
    });
  } catch (e) { return mapError(c, e); }
});

// D6201: D1 may reject or resolve an unsuccessful/malformed read. Neither is an empty set.
function hasQueryResults<T>(reply: { success?: boolean; results?: T[] } | null): reply is { success?: boolean; results: T[] } {
  return reply != null && reply.success !== false && Array.isArray(reply.results);
}

r.get('/analytics', async (c) => {
  try {
    const user = await requireAuth(c);
    const scope = await positionScope(c, user);
    if (!scope) return c.json({ detail: 'Forbidden' }, 403);
    // D6207 (#6207): one clock read for the whole answer, so `as_of_default`
    // and `read_at` always name the same instant.
    const readAt = new Date().toISOString();
    const today = isoDate(c.req.query('as_of')) || readAt.slice(0, 10);

    const [positions, distributions, marks] = await Promise.all([
      c.env.DB.prepare(
        `SELECT project_id, invested_amount_minor, currency, position_date, created_at
           FROM portfolio_positions
          WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(project_id AS TEXT) || ',') > 0
                 OR instr(',' || ? || ',', ',' || CAST(fund_id AS TEXT) || ',') > 0)`,
      ).bind(scope.heldCsv, scope.heldCsv, scope.fundCsv).all<any>(),
      c.env.DB.prepare(
        `SELECT d.project_id, d.amount_minor, d.currency, d.distribution_date
           FROM portfolio_distributions d
          WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(d.project_id AS TEXT) || ',') > 0
                 OR instr(',' || ? || ',', ',' || CAST(d.fund_id AS TEXT) || ',') > 0)
            AND NOT EXISTS (SELECT 1 FROM portfolio_distributions sup WHERE sup.supersedes_distribution_id = d.id)`,
      ).bind(scope.heldCsv, scope.heldCsv, scope.fundCsv).all<any>().catch(() => null),
      readMarks(scopedLatestMarks(c.env, scope, c.req.query('as_of') ? today : null)),
    ]);

    if (!hasQueryResults(distributions)) {
      const reason = 'Portfolio distributions could not be read.';
      return c.json({ available: false, reason, detail: reason }, 503);
    }

    // The quarter-end read (D463): with an explicit `as_of`, only flows ON OR
    // BEFORE the date count — a quarter-end export must not include a wire
    // that landed after it. Without one, every flow counts, as before.
    const asOf = c.req.query('as_of') ? today : null;
    // D10457 (#10457): every amount is integer cents from the `_minor` columns,
    // and stays an integer until the ratios; a read over two currencies is refused.
    const flows: MinorCashFlow[] = [];
    const investedByProject = new Map<number, number>();
    const currencies: unknown[] = [];
    for (const p of (positions.results || [])) {
      const amount = Number(p.invested_amount_minor);
      if (p.invested_amount_minor == null || !Number.isInteger(amount) || amount <= 0) continue;
      const pid = Number(p.project_id);
      const date = isoDate(p.position_date) || isoDate(p.created_at);
      if (asOf && date && date > asOf) continue;
      currencies.push(p.currency);
      investedByProject.set(pid, (investedByProject.get(pid) || 0) + amount);
      if (date) flows.push({ date, amount_minor: amount, kind: 'contribution' });
    }
    for (const d of (distributions.results || [])) {
      const amount = Number(d.amount_minor);
      const date = isoDate(d.distribution_date);
      if (asOf && date && date > asOf) continue;
      if (d.amount_minor != null && Number.isInteger(amount) && amount > 0 && date) {
        currencies.push(d.currency);
        flows.push({ date, amount_minor: amount, kind: 'distribution' });
      }
    }

    // NAV = Σ carrying value. Unmarked positions carry at cost.
    // D4644: a mark the scope cannot choose between, or one that is not a value
    // at all, carries at cost like an unmarked position and is counted apart, so
    // mark coverage never reports a disputed position as marked.
    let navMinor = 0;
    let unmarkedCount = 0;
    let unusableMarkCount = 0;
    const markMap = marks.ok ? marks.marks : new Map<number, ProjectMark>();
    for (const pid of investedByProject.keys()) currencies.push(markMap.get(pid)?.currency);
    const one = singleCurrency(currencies);
    if (!one.ok) return mixedCurrency(c, one.currencies);
    for (const [pid, invested] of investedByProject) {
      const mark = markMap.get(pid);
      const carried = carryingValue(mark);
      const roll = rollUpPositionMinor(invested, carryingValueMinor(mark));
      navMinor += roll.fmv_minor;
      if (roll.unmarked) unmarkedCount++;
      if (carried.unavailable_reason && carried.unavailable_reason !== 'no_mark') unusableMarkCount++;
    }

    const computed = computeFundMetricsMinor(flows, navMinor, today);
    // D10456: with the marks unread, NAV is unknown, not cost. Every figure that
    // needs it is null and says why; paid-in, distributed and DPI still stand.
    const noNav = { value: null, state: 'unavailable', reason: 'marks_unreadable' } as const;
    const metrics = marks.ok ? computed : {
      ...computed, nav: null, total_value: null, rvpi: null, tvpi: null, moic: null, irr: null,
      returns: { ...computed.returns, rvpi: noNav, tvpi: noNav, moic: noNav, irr: noNav },
    };
    return c.json({
      ...metrics,
      /** D10456: whether the marks were read; when not, the read is incomplete. */
      marks: marks.ok ? { available: true } : { available: false, reason: MARKS_UNREADABLE },
      incomplete: !marks.ok,
      // The date the figures speak for, echoed so the page states it: with an
      // explicit `as_of`, the flows and the marks are both cut at that date.
      as_of: asOf,
      // D6207 (#6207): the Worker's own UTC date and the instant of this read,
      // so a page can say what date a default read speaks for without the
      // browser clock. `as_of` keeps its meaning: null unless the caller cut
      // the read at an explicit date. `as_of_default` is the date the figures
      // were computed for when no cut was asked (IRR's terminal date); it is
      // returned on every read, explicit or not.
      as_of_default: readAt.slice(0, 10),
      read_at: readAt,
      // D6226: the Worker's UTC date, whatever `as_of` was asked; mark age is
      // measured at it. Taken from the same clock read as `read_at` (D6207).
      today: readAt.slice(0, 10),
      position_count: investedByProject.size,
      unmarked_position_count: marks.ok ? unmarkedCount : null,
      /** D4644: positions whose recorded mark could not be used, and why not. */
      unusable_mark_count: marks.ok ? unusableMarkCount : null,
      // Coverage is the honesty dial on the whole payload: with a low
      // mark coverage, NAV is mostly cost and TVPI approaches 1.0 for
      // reasons that have nothing to do with performance.
      mark_coverage: marks.ok && investedByProject.size > 0
        ? Math.round(((investedByProject.size - unmarkedCount) / investedByProject.size) * 100) / 100
        : null,
    });
  } catch (e) { return mapError(c, e); }
});

// GET /api/positions/kpi-compliance — who has reported this period (#125)
//
// Compliance is DERIVED from portfolio_updates rather than tracked in a
// second table: a company is compliant for the period when it has a
// submitted update whose `period` counts for it (`periodCounts`, D1057: a
// month inside the quarter counts for the quarter). One reporting channel.
r.get('/kpi-compliance', async (c) => {
  try {
    const user = await requireAuth(c);
    const scope = await positionScope(c, user);
    if (!scope) return c.json({ detail: 'Forbidden' }, 403);
    const cadence: KpiCadence = c.req.query('cadence') === 'monthly' ? 'monthly' : 'quarterly';
    const today = isoDate(c.req.query('as_of')) || new Date().toISOString().slice(0, 10);
    // #4647 (D4647): THE DEFAULT IS THE LAST COMPLETED PERIOD.
    //
    // This measured `currentPeriod` — the period today falls inside. On 2
    // October, that is a Q4 one day old: nobody can have reported on it, so
    // the read said every company in the book was delinquent and
    // `compliance_pct` was near zero by construction. A reporting period is
    // measurable only once it has ended.
    //
    // An explicit `period=` still asks for whatever period the caller names,
    // including the one in progress, and the response says whether that period
    // has finished — so a partial figure can be read as partial instead of
    // looking like a final one.
    const asked = String(c.req.query('period') || '').trim();
    const period = asked || completedPeriod(cadence, today);
    const bounds = period ? periodBounds(cadence, period) : null;
    if (asked && !bounds) {
      return c.json({ detail: cadence === 'quarterly' ? 'period must look like 2026-Q3' : 'period must look like 2026-09' }, 400);
    }

    const [defs, held, updates] = await Promise.all([
      readReportingRules(c.env, null, cadence, period!).then(set => ({ success: true, results: set.rules, rule_set: set })).catch(() => null),
      c.env.DB.prepare(
        `SELECT DISTINCT p.project_id, p.fund_id, pr.uid, pr.name, pr.stage
           FROM portfolio_positions p
           LEFT JOIN projects pr ON pr.id = p.project_id AND pr.deleted_at IS NULL
          WHERE (? IS NULL OR instr(',' || ? || ',', ',' || CAST(p.project_id AS TEXT) || ',') > 0
                 OR instr(',' || ? || ',', ',' || CAST(p.fund_id AS TEXT) || ',') > 0)`,
      ).bind(scope.heldCsv, scope.heldCsv, scope.fundCsv).all<any>(),
      c.env.DB.prepare(
        `SELECT project_id, period, MAX(COALESCE(submitted_at, updated_at)) AS last_at
           FROM portfolio_updates
          WHERE status = 'submitted'
            AND (? IS NULL OR instr(',' || ? || ',', ',' || CAST(project_id AS TEXT) || ',') > 0)
          GROUP BY project_id, period`,
      ).bind(scope.visibleCsv, scope.visibleCsv).all<any>().catch(() => null),
    ]);

    if (!hasQueryResults(defs)) {
      const reason = 'Required KPIs could not be read.';
      return c.json({ available: false, reason, detail: reason }, 503);
    }

    if (!hasQueryResults(updates)) {
      const reason = 'Submitted portfolio updates could not be read.';
      return c.json({ available: false, reason, detail: reason }, 503);
    }

    // #6204 (D6204): each company's due day for this period. The term is the reporting duty's own
    // (`reporting_duties.due_days`, `after_end`, at this cadence) for the caller's book: the duties
    // the caller holds, or every duty for an admin's whole book. Several duties on one company take
    // the earliest due day. A company with no duty takes the firm default; a read that fails claims
    // no due date at all.
    const dutyDays = new Map<number, number>();
    let dutiesRead = true;
    try {
      const duties = await c.env.DB.prepare(
        `SELECT project_id, MIN(due_days) AS due_days
           FROM reporting_duties
          WHERE status = 'active' AND due_rule = 'after_end' AND cadence = ?
            AND (? IS NULL OR holder_user_id = ?)
            AND (? IS NULL OR instr(',' || ? || ',', ',' || CAST(project_id AS TEXT) || ',') > 0)
          GROUP BY project_id`,
      ).bind(cadence, scope.heldCsv, Number(user.id), scope.visibleCsv, scope.visibleCsv).all<any>();
      if (!duties.success) throw new Error('reporting duties read failed');
      for (const d of duties.results || []) {
        const n = Number(d.due_days);
        if (Number.isInteger(n) && n >= 0) dutyDays.set(Number(d.project_id), n);
      }
    } catch { dutiesRead = false; }

    const thisPeriod = new Set<number>();
    const lastSeen = new Map<number, string>();
    for (const u of (updates.results || [])) {
      const pid = Number(u.project_id);
      // D1057: a Grow update's `YYYY-MM` counts for the quarter it falls in (finding 3).
      if (periodCounts(cadence, period, u.period)) thisPeriod.add(pid);
      const at = String(u.last_at || '').slice(0, 10);
      const prev = lastSeen.get(pid);
      if (at && (!prev || at > prev)) lastSeen.set(pid, at);
    }

    // D6214: one read per distinct fund; each company carries its applicable rules and history.
    if (!hasQueryResults(held)) throw new Error('Positions unreadable');
    const byProject = new Map<number, any>();
    for (const row of held.results || []) {
      // Holding a company permits its round read, not another manager’s rule history.
      const h = { ...row, fund_id: reportingRuleFundId(scope,row.fund_id) };
      const current = byProject.get(Number(h.project_id));
      if (current) { if (h.fund_id != null) current.fund_ids.add(Number(h.fund_id)); }
      else byProject.set(Number(h.project_id), { ...h, fund_ids: new Set(h.fund_id == null ? [] : [Number(h.fund_id)]) });
    }
    const fundIds = [...new Set([...byProject.values()].flatMap(h => [...h.fund_ids]))] as number[];
    const ruleSets = new Map<number, Awaited<ReturnType<typeof readReportingRules>>>();
    try { await Promise.all(fundIds.map(async id => ruleSets.set(id, await readReportingRules(c.env, id, cadence, period!)))); }
    catch { return c.json({ available: false, reason: 'Required KPIs could not be read.', detail: 'Required KPIs could not be read.' }, 503); }
    const companies = [...byProject.values()].map((h: any) => {
      const pid = Number(h.project_id);
      const last = lastSeen.get(pid) || null;
      const reportedNow = thisPeriod.has(pid);
      const sets = [...h.fund_ids].map((id: any) => ruleSets.get(id)!).filter(Boolean);
      const applicable = (sets.length ? sets.flatMap(set => set.rules) : defs!.results).filter((r: any) => r.applies_to === 'all' || r.applies_to === h.stage);
      const rules = [...new Map(applicable.map((rule: any) => [rule.kpi_key, { ...rule, required: applicable.some((r: any) => r.kpi_key === rule.kpi_key && r.required) ? 1 : 0 }])).values()];
      const ownSets = sets.filter(set => !set.inherited);
      const dueDays = ownSets.length ? Math.min(...sets.map(set => set.due_days)) : null;
      return {
        project_id: pid,
        project_uid: h.uid || null,
        fund_ids: [...h.fund_ids], stage: h.stage || null, kpi_set: rules,
        rule_revisions: sets.map(set => ({ fund_id: set.fund_id, revision: set.revision, effective_from: set.effective_from })),
        name: h.name || `Startup ${pid}`,
        reported: reportedNow,
        last_reported_at: last,
        days_since_report: daysSince(last, today),
        ...reportDue(bounds?.until ?? null, dutiesRead ? (dutyDays.get(pid) ?? dueDays) : undefined, reportedNow, today),
        ...(dutiesRead && !dutyDays.has(pid) && dueDays !== null ? { due_basis: 'fund_rules' } : {}),
      };
    });
    const reported = companies.filter(x => x.reported).length;

    return c.json({
      cadence,
      period,
      as_of: today,
      // #4647: the window measured, the zone it was resolved in, and whether
      // the period is over. The label alone left a reader to infer all three,
      // and `period_in_progress` is the difference between a final completion
      // figure and one that is still being earned.
      period_from: bounds?.from ?? null,
      period_until: bounds?.until ?? null,
      period_complete: period ? periodComplete(cadence, period, today) : null,
      period_in_progress: period ? periodComplete(cadence, period, today) === false : null,
      period_default: asked ? null : 'last_completed',
      period_now: currentPeriod(cadence, today),
      timezone: 'UTC',
      rules_basis: scope.held === null ? 'all_funds' : scope.funds.length ? 'managed_funds' : 'firm_wide',
      kpi_set: defs.results || [],
      companies,
      reported_count: reported,
      total_count: companies.length,
      // The numerator and the denominator are over the SAME population — the
      // companies held in this caller's book — and the same period. Both are
      // named here so the ratio can be checked rather than trusted.
      population: { basis: 'companies_held_in_book', period },
      compliance_pct: companies.length > 0 ? Math.round((reported / companies.length) * 100) : null,
      // #6204: the overdue set, by the Worker's date, and the default a company with no duty takes.
      overdue_count: companies.filter(x => x.overdue).length,
      overdue_project_ids: companies.filter(x => x.overdue).map(x => x.project_id),
      due_default_days: REPORT_DUE_DEFAULT_DAYS,
      due_read: dutiesRead ? 'ok' : 'unreadable',
    });
  } catch (e) { return mapError(c, e); }
});

// GET /api/positions/:projectUid — round history + current cap-table snapshot
r.get('/:projectUid', async (c) => {
  try {
    const user = await requireAuth(c);
    // D4636 part 4: gated before the lookup, so a caller with neither the licence nor a fund
    // still gets 403 whether or not the company exists, as before.
    const scope = await positionScope(c, user);
    if (!scope) return c.json({ detail: 'Forbidden' }, 403);
    const proj = await c.env.DB.prepare('SELECT id, uid, name, sector, stage, status FROM projects WHERE uid = ? AND deleted_at IS NULL').bind(c.req.param('projectUid')).first<any>();
    if (!proj) return c.json({ detail: 'Not found' }, 404);
    const pid = Number(proj.id);
    const asHolder = scope.held == null || scope.held.includes(pid);
    if (!asHolder && !scope.gpOnly.includes(pid)) return c.json({ detail: 'Forbidden' }, 403);
    // D4636 part 3: a company reached only as GP of record reads the rounds,
    // marks and distributions of the funds the caller runs (and the firm-level
    // marks); a holder or an admin reads the company's (`fundOnly` null).
    const fundOnly = asHolder ? null : scope.fundCsv;
    // D4636 part 2: an admin, who records positions, reads the whole row. An
    // investor, and a GP of record (part 3), read the round as it bears on the
    // company: not the internal row id, the account that recorded it, or the
    // closing line it was reconciled against.
    const rounds = user.role === 'admin'
      ? await c.env.DB.prepare(
        `SELECT id, uid, fund_id, project_id, round_name, invested_amount_minor, currency, shares, price_per_share, ownership_pct, position_date, created_by, created_at, updated_at, closing_line_uid FROM portfolio_positions WHERE project_id = ? ORDER BY COALESCE(position_date, created_at) ASC`
      ).bind(proj.id).all<PositionRow>()
      : await c.env.DB.prepare(
        `SELECT uid, fund_id, project_id, round_name, invested_amount_minor, currency, shares, price_per_share, ownership_pct,
                position_date, created_at, updated_at
           FROM portfolio_positions
          WHERE project_id = ?
            AND (? IS NULL OR instr(',' || ? || ',', ',' || CAST(fund_id AS TEXT) || ',') > 0)
          ORDER BY COALESCE(position_date, created_at) ASC`
      ).bind(proj.id, fundOnly, fundOnly).all<PositionRow>();
    const holders = await c.env.DB.prepare(
      'SELECT name, security_type, shares, ownership_pct, source FROM cap_table_holders WHERE project_id = ? ORDER BY ownership_pct DESC'
    ).bind(proj.id).all<any>().catch(() => ({ results: [] }));
    // #125 — mark history + realisations for the position-detail view. D10456:
    // the history is in the selector's order (date, the scope's preferred row,
    // then the correction keys), so the row in use is the first of its date.
    const [markRows, distRows] = await Promise.all([
      c.env.DB.prepare(
        `SELECT uid, as_of_date, fmv_minor, post_money_minor, currency, event, basis, source, note
           FROM portfolio_marks
          WHERE project_id = ?
            AND (? IS NULL OR fund_id IS NULL OR instr(',' || ? || ',', ',' || CAST(fund_id AS TEXT) || ',') > 0)
          ORDER BY as_of_date DESC,
                   CASE WHEN ? IS NULL THEN (fund_id IS NULL) ELSE (fund_id IS NOT NULL) END DESC,
                   created_at DESC, id DESC`,
      ).bind(proj.id, fundOnly, fundOnly, fundOnly).all<any>().catch(() => ({ results: null as any[] | null })),
      c.env.DB.prepare(
        `SELECT uid, distribution_date, amount_minor, currency, kind, note
           FROM portfolio_distributions
          WHERE project_id = ?
            AND (? IS NULL OR instr(',' || ? || ',', ',' || CAST(fund_id AS TEXT) || ',') > 0)
            AND NOT EXISTS (SELECT 1 FROM portfolio_distributions sup WHERE sup.supersedes_distribution_id = portfolio_distributions.id)
          ORDER BY distribution_date DESC`,
      ).bind(proj.id, fundOnly, fundOnly).all<any>().catch(() => ({ results: null as any[] | null })),
    ]);
    // #5847: a failed marks or distributions read is Unreadable, never an
    // empty history, "None recorded" or $0. The page reads a refused read as
    // Unreadable (`readOf`); an empty but successful read is still [].
    const unread = markRows.results == null ? 'marks' : distRows.results == null ? 'distributions' : null;
    if (unread) {
      const reason = unread === 'marks'
        ? "Unreadable — this company's valuation marks could not be read. Try again."
        : "Unreadable — this company's distributions could not be read. Try again.";
      return c.json({ available: false, source: unread, detail: reason, reason }, 503);
    }
    // D10456 (#10456): the carrying value comes from the list's own selection
    // (firm scope for a holder, the caller's funds for a GP of record), never
    // from the first history row, so a same-day correction reads the same here
    // as in the list. A failed selection is Unreadable, as a failed history is.
    const selected = await readMarks(asHolder ? selectMarks(c.env, [pid], [], [], null) : selectMarks(c.env, [], [pid], scope.funds, null));
    if (!selected.ok) {
      const reason = "Unreadable — this company's valuation marks could not be read. Try again.";
      return c.json({ available: false, source: 'marks', detail: reason, reason }, 503);
    }
    const mark = selected.marks.get(pid) ?? null;
    const carried = carryingValue(mark);
    const inUse = carried.fmv == null ? null : mark?.uid ?? null;
    // D10457: the rounds, the distributions and the mark in use must share one currency to be totalled.
    const detailCurrency = singleCurrency([
      ...(rounds.results || []).map((x: any) => x.currency),
      ...(distRows.results || []).map((d: any) => d.currency),
      carried.fmv == null ? null : mark?.currency,
    ]);
    if (!detailCurrency.ok) return mixedCurrency(c, detailCurrency.currencies);
    const marks = (markRows.results || []).map((m: any) => {
      const { currency: _c, ...row } = markOut(m);
      return { ...row, in_use: inUse != null && m.uid === inUse };
    });
    const investedMinor = (rounds.results || []).reduce((a: number, x: any) => a + (Number.isInteger(Number(x.invested_amount_minor)) && x.invested_amount_minor != null ? Number(x.invested_amount_minor) : 0), 0);
    const { invested_minor: _i, fmv_minor: _f, ...roll } = rollUpPositionMinor(investedMinor, carryingValueMinor(mark));
    const reason = carried.unavailable_reason ?? roll.unsupported;
    const distributedMinor = (distRows.results || []).reduce((a: number, d: any) => a + (Number.isInteger(Number(d.amount_minor)) && d.amount_minor != null ? Number(d.amount_minor) : 0), 0);
    return c.json({
      project: proj,
      rounds: (rounds.results || []).map((x: any) => { const { currency: _c, ...row } = positionOut(x); return row; }),
      cap_table_snapshot: holders.results || [],
      marks,
      distributions: (distRows.results || []).map((d: any) => { const { currency: _c, ...row } = distributionOut(d); return row; }),
      rollup: {
        ...roll,
        distributed: fromMinorUnits(distributedMinor),
        latest_mark_as_of: carried.fmv == null ? null : mark?.as_of_date ?? null,
        latest_mark_basis: carried.fmv == null ? null : mark?.basis ?? null,
        /** D10456: the history row in use (`in_use: true` on it), or null when none is a carrying value. */
        mark_uid: inUse,
        mark_unavailable_reason: reason,
        mark_unavailable: reason ? MARK_UNAVAILABLE_REASONS[reason] : null,
      },
      /** D6226: the Worker's UTC date, so the latest mark's age is measured against it. */
      today: todayIso(),
    });
  } catch (e) { return mapError(c, e); }
});

// POST /api/positions/:projectUid/marks — record a valuation mark (#125)
//
// Admin-only, matching the existing position write path: a mark moves
// every LP-facing number on the page, so it is not a self-serve write.
r.post('/:projectUid/marks', async (c) => {
  try {
    const user = await requireAdmin(c);
    const proj = await c.env.DB.prepare('SELECT id FROM projects WHERE uid = ? AND deleted_at IS NULL')
      .bind(c.req.param('projectUid')).first<{ id: number }>();
    if (!proj) return c.json({ detail: 'Project not found' }, 404);
    const body = await c.req.json().catch(() => ({} as any));
    const fmv = num(body.fmv);
    const asOf = isoDate(body.as_of_date);
    if (fmv == null || fmv < 0) return c.json({ detail: 'fmv is required and must be >= 0' }, 400);
    if (!asOf) return c.json({ detail: 'as_of_date is required (YYYY-MM-DD)' }, 400);
    const basis = String(body.basis || 'gp_estimate');
    if (!MARK_BASES.has(basis)) return c.json({ detail: `basis must be one of: ${[...MARK_BASES].join(', ')}` }, 400);
    // D10457 (#10457): money is stored as integer cents with its currency; the
    // REAL columns are written from the integer until they are dropped.
    const fmvMinor = toMinorUnits(fmv)!;
    const postMoneyMinor = toMinorUnits(num(body.post_money));

    // D10457: a correction names the mark it replaces. It must be this company's
    // and not already superseded; the old row is left exactly as it was.
    const supersedesUid = body.supersedes_uid == null || body.supersedes_uid === '' ? null : String(body.supersedes_uid);
    let supersedesId: number | null = null;
    if (supersedesUid !== null) {
      const prior = await c.env.DB.prepare('SELECT id FROM portfolio_marks WHERE uid = ? AND project_id = ?')
        .bind(supersedesUid, proj.id).first<{ id: number }>();
      if (!prior) return refuse(c, 404, { code: 'supersedes_not_found', message: 'No mark of this company has that id, so nothing was corrected.' });
      supersedesId = Number(prior.id);
    }

    const uid = newUid();
    let ins: any;
    try {
      ins = await c.env.DB.prepare(
        `INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv_minor, post_money_minor, currency, supersedes_mark_id,
                                      fmv, post_money, event, basis, source, note, created_by, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ? IS NULL OR NOT EXISTS (SELECT 1 FROM portfolio_marks WHERE supersedes_mark_id = ?)`,
      ).bind(
        uid, body.fund_id != null ? Number(body.fund_id) : null, proj.id, asOf, fmvMinor, postMoneyMinor,
        PORTFOLIO_CURRENCY, supersedesId, fromMinorUnits(fmvMinor), fromMinorUnits(postMoneyMinor),
        body.event ? String(body.event).slice(0, 120) : null,
        basis, body.source ? String(body.source).slice(0, 200) : null,
        body.note ? String(body.note).slice(0, 2000) : null,
        user.id, nowIso(), nowIso(), supersedesId, supersedesId,
      ).run();
    } catch (e) {
      // The partial unique index on `supersedes_mark_id`: a correction that landed first.
      if (supersedesId !== null && /UNIQUE/i.test(String((e as any)?.message ?? ''))) ins = { meta: { changes: 0 } };
      else throw e;
    }
    if (!Number(ins?.meta?.changes ?? 0)) {
      return refuse(c, 409, { code: 'supersedes_already_superseded', message: 'That mark has already been corrected. Correct the newer mark instead; nothing was recorded.' });
    }
    const fresh = markOut(await c.env.DB.prepare(`SELECT id, uid, fund_id, project_id, as_of_date, fmv_minor, post_money_minor, currency, supersedes_mark_id, event, basis, source, note, created_by, created_at, updated_at FROM portfolio_marks WHERE uid = ?`).bind(uid).first<any>());
    // D4817 part 7 (#5311): an admin moves the figures every holder of this
    // company reads, so the act is audited in both stores (`logAdminAction`
    // never throws, so it cannot undo the mark).
    await logAdminAction(c.env, Number(user.id), String(user.email ?? ''), 'portfolio.mark_recorded', {
      project_uid: c.req.param('projectUid'), mark_uid: uid, as_of_date: asOf, fmv: fromMinorUnits(fmvMinor), basis,
      fund_id: body.fund_id != null ? Number(body.fund_id) : null, ...(supersedesUid ? { supersedes_uid: supersedesUid } : {}),
    });
    return c.json(fresh, 201);
  } catch (e) { return mapError(c, e); }
});

// POST /api/positions/:projectUid/distributions — record a realisation (#125)
r.post('/:projectUid/distributions', async (c) => {
  try {
    const user = await requireAdmin(c);
    const proj = await c.env.DB.prepare('SELECT id FROM projects WHERE uid = ? AND deleted_at IS NULL')
      .bind(c.req.param('projectUid')).first<{ id: number }>();
    if (!proj) return c.json({ detail: 'Project not found' }, 404);
    const body = await c.req.json().catch(() => ({} as any));
    const amount = num(body.amount);
    const date = isoDate(body.distribution_date);
    if (amount == null || amount <= 0) return c.json({ detail: 'amount is required and must be > 0' }, 400);
    if (!date) return c.json({ detail: 'distribution_date is required (YYYY-MM-DD)' }, 400);
    const kind = String(body.kind || 'exit');
    if (!DIST_KINDS.has(kind)) return c.json({ detail: `kind must be one of: ${[...DIST_KINDS].join(', ')}` }, 400);
    // D10457 (#10457): integer cents with its currency; the REAL column follows the integer.
    const amountMinor = toMinorUnits(amount)!;
    if (!(amountMinor > 0)) return c.json({ detail: 'amount is required and must be > 0' }, 400);

    // D10457: a correction names the distribution it replaces (this company's, not already superseded).
    const supersedesUid = body.supersedes_uid == null || body.supersedes_uid === '' ? null : String(body.supersedes_uid);
    let supersedesId: number | null = null;
    if (supersedesUid !== null) {
      const prior = await c.env.DB.prepare('SELECT id FROM portfolio_distributions WHERE uid = ? AND project_id = ?')
        .bind(supersedesUid, proj.id).first<{ id: number }>();
      if (!prior) return refuse(c, 404, { code: 'supersedes_not_found', message: 'No distribution of this company has that id, so nothing was corrected.' });
      supersedesId = Number(prior.id);
    }

    const uid = newUid();
    let ins: any;
    try {
      ins = await c.env.DB.prepare(
        `INSERT INTO portfolio_distributions (uid, fund_id, project_id, distribution_date, amount_minor, currency, supersedes_distribution_id,
                                              amount, kind, note, created_by, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ? IS NULL OR NOT EXISTS (SELECT 1 FROM portfolio_distributions WHERE supersedes_distribution_id = ?)`,
      ).bind(
        uid, body.fund_id != null ? Number(body.fund_id) : null, proj.id, date, amountMinor, PORTFOLIO_CURRENCY, supersedesId,
        fromMinorUnits(amountMinor), kind,
        body.note ? String(body.note).slice(0, 2000) : null, user.id, nowIso(), nowIso(), supersedesId, supersedesId,
      ).run();
    } catch (e) {
      if (supersedesId !== null && /UNIQUE/i.test(String((e as any)?.message ?? ''))) ins = { meta: { changes: 0 } };
      else throw e;
    }
    if (!Number(ins?.meta?.changes ?? 0)) {
      return refuse(c, 409, { code: 'supersedes_already_superseded', message: 'That distribution has already been corrected. Correct the newer one instead; nothing was recorded.' });
    }
    const fresh = distributionOut(await c.env.DB.prepare(`SELECT id, uid, fund_id, project_id, distribution_date, amount_minor, currency, supersedes_distribution_id, kind, note, created_by, created_at, updated_at FROM portfolio_distributions WHERE uid = ?`).bind(uid).first<any>());
    // D4817 part 7 (#5311): audited as the mark is, for the same reason.
    await logAdminAction(c.env, Number(user.id), String(user.email ?? ''), 'portfolio.distribution_recorded', {
      project_uid: c.req.param('projectUid'), distribution_uid: uid, distribution_date: date, amount: fromMinorUnits(amountMinor), kind,
      fund_id: body.fund_id != null ? Number(body.fund_id) : null, ...(supersedesUid ? { supersedes_uid: supersedesUid } : {}),
    });
    return c.json(fresh, 201);
  } catch (e) { return mapError(c, e); }
});

// POST /api/positions — record a round position: an Admin's act, `position.record` (D1215, #3212)
r.post('/', async (c) => {
  try {
    const user = await requireAdmin(c);
    await assertAdminAct(c, user, 'position.record');
    const body = await c.req.json().catch(() => ({} as any));
    const projectId = Number(body.project_id);
    const roundName = body.round_name ? String(body.round_name).slice(0, 64) : null;
    if (!Number.isFinite(projectId) || !roundName) return c.json({ detail: 'project_id and round_name required' }, 400);
    const proj = await c.env.DB.prepare('SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(projectId).first<{ id: number }>();
    if (!proj) return c.json({ detail: 'Project not found' }, 404);
    // D1215: the closing line this position records, when one is named: a line of a closing on this venture.
    // D6889 part 2 (#7938): only a received line, and only once. The Record position form names the line, and
    // the line then reads In Portfolio; nothing matches a line to a position by venture or amount.
    const lineUid = body.closing_line_uid == null || body.closing_line_uid === '' ? null : String(body.closing_line_uid);
    if (lineUid !== null) {
      const line = await c.env.DB.prepare(
        'SELECT l.status FROM closing_lines l JOIN closings cl ON cl.id = l.closing_id WHERE l.uid = ? AND cl.project_id = ?'
      ).bind(lineUid, projectId).first<{ status: string }>();
      if (!line) return c.json({ detail: 'No closing line of this venture has that id.', code: 'closing_line_not_found' }, 404);
      if (line.status !== 'received') {
        return c.json({ detail: 'Only a received closing line can be recorded as a position. Nothing was recorded.', code: 'closing_line_not_received' }, 409);
      }
    }
    const uid = newUid();
    // D10457 (#10457): integer cents with its currency; the REAL column follows the integer.
    const investedMinor = toMinorUnits(num(body.invested_amount)) ?? 0;
    const values = [
      uid, body.fund_id != null ? Number(body.fund_id) : null, projectId, roundName,
      investedMinor, PORTFOLIO_CURRENCY, fromMinorUnits(investedMinor),
      num(body.shares), num(body.price_per_share), num(body.ownership_pct),
      body.position_date ? String(body.position_date).slice(0, 32) : null,
      user.id, nowIso(), nowIso(),
    ];
    const ins = lineUid === null
      ? await c.env.DB.prepare(
        `INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount_minor, currency, invested_amount, shares, price_per_share, ownership_pct, position_date, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(...values).run()
      // One position per line, decided in the insert itself, so two saves at once cannot both land.
      : await c.env.DB.prepare(
        `INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount_minor, currency, invested_amount, shares, price_per_share, ownership_pct, position_date, created_by, created_at, updated_at, closing_line_uid)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM portfolio_positions WHERE closing_line_uid = ?)`
      ).bind(...values, lineUid, lineUid).run();
    if (lineUid !== null && !Number((ins as any).meta?.changes ?? 0)) {
      const held = await c.env.DB.prepare('SELECT uid FROM portfolio_positions WHERE closing_line_uid = ? ORDER BY id LIMIT 1')
        .bind(lineUid).first<{ uid: string }>();
      return c.json({ detail: 'This closing line already has a position in Portfolio. Nothing was recorded.', code: 'closing_line_already_recorded',
        position_uid: held?.uid ?? null }, 409);
    }
    const x = await c.env.DB.prepare(`SELECT id, uid, fund_id, project_id, round_name, invested_amount_minor, currency, shares, price_per_share, ownership_pct, position_date, created_by, created_at, updated_at, closing_line_uid FROM portfolio_positions WHERE id = ?`).bind((ins as any).meta?.last_row_id).first<PositionRow>();
    return c.json(positionOut(x), 201);
  } catch (e) { return mapError(c, e); }
});

// PUT /api/positions/:uid — edit a round position (admin only)
r.put('/:uid', async (c) => {
  try {
    await requireAdmin(c);
    const x = await c.env.DB.prepare(`SELECT id, uid, fund_id, project_id, round_name, invested_amount_minor, currency, shares, price_per_share, ownership_pct, position_date, created_by, created_at, updated_at, closing_line_uid FROM portfolio_positions WHERE uid = ?`).bind(c.req.param('uid')).first<PositionRow>();
    if (!x) return c.json({ detail: 'Not found' }, 404);
    const body = await c.req.json().catch(() => ({} as any));
    // D10457 (#10457): the integer is written and the REAL column follows it. A
    // position row's money may be edited; only marks and distributions are
    // corrected by supersession.
    const investedMinor = body.invested_amount !== undefined ? (toMinorUnits(num(body.invested_amount)) ?? 0) : x.invested_amount_minor;
    await c.env.DB.prepare(
      `UPDATE portfolio_positions SET fund_id=?, round_name=?, invested_amount_minor=?, currency=?, invested_amount=COALESCE(?, invested_amount), shares=?, price_per_share=?, ownership_pct=?, position_date=?, updated_at=? WHERE id=?`
    ).bind(
      body.fund_id !== undefined ? (body.fund_id != null ? Number(body.fund_id) : null) : x.fund_id,
      body.round_name !== undefined ? (body.round_name ? String(body.round_name).slice(0, 64) : x.round_name) : x.round_name,
      investedMinor, x.currency ?? PORTFOLIO_CURRENCY, fromMinorUnits(investedMinor),
      body.shares !== undefined ? num(body.shares) : x.shares,
      body.price_per_share !== undefined ? num(body.price_per_share) : x.price_per_share,
      body.ownership_pct !== undefined ? num(body.ownership_pct) : x.ownership_pct,
      body.position_date !== undefined ? (body.position_date ? String(body.position_date).slice(0, 32) : null) : x.position_date,
      nowIso(), x.id,
    ).run();
    const fresh = await c.env.DB.prepare(`SELECT id, uid, fund_id, project_id, round_name, invested_amount_minor, currency, shares, price_per_share, ownership_pct, position_date, created_by, created_at, updated_at, closing_line_uid FROM portfolio_positions WHERE id = ?`).bind(x.id).first<PositionRow>();
    return c.json(positionOut(fresh));
  } catch (e) { return mapError(c, e); }
});

export default r;
