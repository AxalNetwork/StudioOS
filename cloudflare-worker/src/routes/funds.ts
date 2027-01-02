import { readJsonObject } from '../util/jsonBody';
import { invalidField, optionalInteger, optionalNumber, optionalText, requiredText, validateCreateFields } from '../util/createFields';
import { holdsLicence } from '../services/accountLicences';
/**
 * VC Funds + Limited Partners + LPAs + Distributions.
 *
 * Roles: admin manages funds & runs distributions; partner/LP gets read-only
 * portal of their own positions; founders are excluded.
 *
 * Money convention: legacy commitment_amount/invested_amount/returns are dollars
 * (legacy floats). New v2 columns (fund_size_cents, fund_distributions.amount_cents)
 * are integer cents. Conversions happen at the boundary.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth, requireApprovedKyc, selectJwt } from '../auth';
import { withFundReportDelivery } from '../services/fundReportNotices';
import { FundReportRefusal,reportId,readFundPage,readFundPeriod,saveFundPeriod,deleteFundPeriod } from '../services/fundReports';
import { isRehearsalIssue, REHEARSAL_ISSUE_MESSAGE } from '../util/fundCloseRehearsal';
import { AUTH_ERROR_STATUSES } from '../util/authErrors';
import { requireFundGp, requireFundCreator, fundManageScope } from '../services/fundGpAccess';
import { assertFundAct, assertAdminAct, auditFundAct, type FundActKey } from '../services/fundAdminAccess';
import { splitDistribution } from '../services/fundDistributionSplit';
import { fundPosition, refuseNewEvent } from '../services/fundCarryRecords';
import { IDEMPOTENCY_KEY_RE, receiptOf, recordExecution } from '../services/fundDistributionExecutions';
import { Funds, LPs } from '../models/funds';
import { Jobs } from '../models/jobs';
import { enqueueJob } from '../services/queue';
import { Distributions } from '../models/distributions';
import { logActivity } from './partnernet';
import { clampLimit } from '../util/pagination';
import { ensureFundGpColumns } from '../services/fundGpSchema';
import { lpMembershipScope, lpSelfScope, fundGpScope } from '../services/tenancyScope';
import { refuse } from '../util/refusal';
import { CommsInputError, addCommunication, listCommunications, parseCommInput, parseLpType } from '../services/fundLpComms';
import { claimLpRowsByEmail, claimLpRowsForAddress } from '../services/lpClaim';
import { userMeetsInvestorTier, investorUpsell } from '../middleware/requireInvestorTier';
import { splitCall } from '../services/fundCallSplit';
import {
  issueFundCall, overCommitment, uncalledByLp, recordReceipt, readLine, readFundCalls, readFundLedger,
  applyAmendments, readCallAmendments, readFundCall, correctFundCall, withdrawFundCall, type AmendOutcome,
} from '../services/fundCallLedger';
import { callNoticeSummaries } from '../services/fundNoticeStore';
import { lineBankReversed, resolveReversal, reversalsForLines, type BankReversalRow } from '../services/capitalCallBankReversals';
import {
  FUND_I_SLUG, assertFundCallPayable, capitalCallReference, fundPayeeOf, payInstructionsFor, revealPayInstructions,
} from '../services/payInstructions';
import {
  rollUpFundRow, readFundCapital, totalFundRollups, FUND_METRIC_UNAVAILABLE,
  type FundRollup, type FundRollupRow,
} from '../services/fundRollup';

const funds = new Hono<{ Bindings: Env }>();

/** GP narrative for a period. Prose is authored, never generated. */
interface PeriodNarrative {
  letter?: string[];
  developments?: Array<{ date: string; title: string; body: string }>;
  outlook?: string[];
  subsequent?: Array<{ d: string; e: string }>;
}

const parseJson = <T,>(raw: unknown, fallback: T): T => {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};


/**
 * The funds a caller may see in a list or a rollup (D370).
 *
 * The list, the family analytics and the syndication queue answered EVERY
 * signed-in role with every fund on the platform — `SELECT *`, so a founder
 * could read each fund's size, deployed capital and GP email. Now: an admin
 * sees all of them; anyone else sees the funds they are general partner of
 * record for, and (for the list only) the funds they hold an LP position in.
 * Both arms are the shared predicates every other fund surface already uses,
 * so this adds no third definition of "your fund". The GP arm carries no
 * company clause here: a list is a read of funds the caller already runs,
 * and the operating gate (`requireFundGp`) still scopes every write.
 */
function visibleFundsScope(user: any, opts: { includeLp: boolean }): { sql: string; binds: Array<string | number> } {
  const gp = fundGpScope(user, null, 'f');
  if (!opts.includeLp) return gp;
  const lp = lpMembershipScope(user, 'lpv');
  return {
    sql: `(${gp.sql} OR EXISTS (SELECT 1 FROM limited_partners lpv WHERE lpv.fund_id = f.id AND ${lp.sql}))`,
    binds: [...gp.binds, ...lp.binds],
  };
}

/**
 * `can_manage` (D371): whether `requireFundGp` would let this caller operate
 * the fund — the institutional tier, then the same GP-and-active-company
 * predicate the gate runs. D4636: the family rollup reads the same scope, so
 * the funds whose figures a caller is shown are exactly the funds they may
 * operate, and a fund they run under another company is not in either.
 */
async function manageScope(c: any, user: any): Promise<{ sql: string; binds: Array<string | number> }> {
  // D4636 part 2: the scope lives beside `requireFundGp`, so `lp_reports` reads the same one.
  return fundManageScope(c, user);
}

/**
 * D4636 — the fund list's projection by relationship. An admin and the
 * fund's GP of record read the whole row (they run it). A caller who is only
 * a limited partner reads what names the fund — never its GP's contact
 * details, service providers, terms or capital figures, which the LP's own
 * view (`/lp-portal`, the fund page) carries for their position.
 */
const LP_LIST_FIELDS = ['id', 'name', 'slug', 'vintage_year', 'status', 'company_id', 'created_at'] as const;
function fundListRow(f: any, user: any): Record<string, unknown> {
  const canManage = Number(f.can_manage) === 1;
  const runsIt = user?.role === 'admin' || (f.gp_user_id != null && Number(f.gp_user_id) === Number(user?.id));
  if (runsIt) return { ...f, can_manage: canManage, relationship: user?.role === 'admin' ? 'admin' : 'gp' };
  const out: Record<string, unknown> = {};
  for (const k of LP_LIST_FIELDS) out[k] = f[k] ?? null;
  return { ...out, can_manage: false, relationship: 'lp' };
}

// ---------- vc_funds CRUD ----------
funds.get('/', async (c) => {
  const user = await requireAuth(c);
  const status = c.req.query('status') || undefined;
  if (user.role === 'admin') {
    const list = await Funds.list(c.env, status);
    // An admin operates every fund through `requireFundGp`'s bypass.
    return c.json({ ok: true, items: (list.results || []).map((f: any) => ({ ...f, can_manage: true, relationship: 'admin' })) });
  }
  // D5318 H8: no claim here. The list is a read, and it used to write
  // (`UPDATE limited_partners ... LOWER(email)`) on every call. The claim runs
  // once, at sign-in (`claimLpRowsAtSignIn`) and when an LP row is written
  // for an address an account already holds (`claimLpRowsForAddress`). An
  // unclaimed row stays visible here through lpMembershipScope's email arm,
  // unchanged, so a caller sees the same funds either way.
  const scope = visibleFundsScope(user, { includeLp: true });
  const where = [scope.sql];
  const binds = [...scope.binds];
  if (status) { where.push('f.status = ?'); binds.push(status); }
  // `can_manage` (D371): whether `requireFundGp` would let this caller operate
  // the fund — the institutional tier, then the same GP-and-active-company
  // predicate the gate runs. The list carries LP-only funds too, and the fund
  // pages used to open `items[0]`, which 404'd whenever that was one of them.
  const manage = await manageScope(c, user);
  const rows = await c.env.DB.prepare(
    `SELECT f.*, CASE WHEN ${manage.sql} THEN 1 ELSE 0 END AS can_manage
       FROM vc_funds f WHERE ${where.join(' AND ')} ORDER BY f.created_at DESC`,
  ).bind(...manage.binds, ...binds).all();
  return c.json({
    ok: true,
    items: (rows.results || []).map((f: any) => fundListRow(f, user)),
  });
});

funds.get('/lp-portal', async (c) => {
  // LP-only self-view: own commitments, capital calls, distributions, performance.
  const user = await requireAuth(c);
  // listByUser selects the fund's GP-of-record and service-provider columns so a
  // quarterly report can name the responsible fiduciary without an admin call.
  const readOnly = c.req.query('view') === 'studio';
  if (!readOnly) await ensureFundGpColumns(c.env);

  // Claim first, then read. This handler is where the two LP predicates used to
  // meet: the positions came back on `user_id` alone while the capital calls
  // below matched the account email too, so a legacy LP saw calls for a fund
  // whose position the same page had just failed to find. Claiming links those
  // rows to the account once; every query beneath is then the same question,
  // asked once, through lpSelfScope.
  // Studio only sees account-linked rows. The portal claims any legacy email match.
  const actor = readOnly ? { ...user, email: undefined } : user;
  if (!readOnly) await claimLpRowsByEmail(c.env, Number(user.id), user.email);

  const my = await LPs.listByUser(c.env, actor);
  const lpRows: any[] = my.results || [];
  const unlinked = readOnly && Boolean(await c.env.DB.prepare(
    'SELECT 1 FROM limited_partners WHERE user_id IS NULL AND LOWER(email)=LOWER(?) LIMIT 1',
  ).bind(user.email ?? null).first());


  // D10454 (#10454): the history shown is the newest 200 rows across the
  // caller's funds (one more is read to know whether more exist). The totals,
  // DPI and TVPI come from a SQL aggregate over EVERY paid row per LP row, so an
  // LP with a longer history is never shown less than they were paid. A failed
  // read is `distributions_recorded: false` with null totals, never $0.
  let distRows: any[] = [];
  let distTruncated = false;
  let paidByLp: Map<number, number> | null = null;
  try {
    const window = await Distributions.listByUser(c.env, actor, DISTRIBUTION_HISTORY_LIMIT + 1);
    distTruncated = window.length > DISTRIBUTION_HISTORY_LIMIT;
    distRows = window.slice(0, DISTRIBUTION_HISTORY_LIMIT);
    paidByLp = await Distributions.paidCentsByLp(c.env, actor);
  } catch (e) {
    console.error('[funds] lp-portal distributions unreadable', e);
    distRows = [];
    distTruncated = false;
    paidByLp = null;
  }

  // Self-view, so lpSelfScope and not lpMembershipScope: an admin's own
  // portal must show their own positions, not the sum of everyone's.
  const callScope = lpSelfScope(actor);
  // D372: each line carries what the ledger (D371) knows about it — the cents
  // it owes, the cents received against it, the call's number and its fund —
  // so the My-commitment card can say called, due and uncalled without
  // guessing. A failed read is `capital_calls_recorded: false`, never an empty
  // list: "no calls" is a claim about the LP's money.
  let calls: any[] = [];
  let callsRecorded = true;
  try {
    calls = (await c.env.DB.prepare(
      `SELECT cc.*, lp.fund_id AS fund_id, f.name AS fund_name, fc.call_number AS call_number,
              COALESCE(cc.amount_cents, CAST(ROUND(cc.amount * 100) AS INTEGER)) AS owed_cents,
              COALESCE((SELECT SUM(r.amount_cents) FROM capital_call_receipts r WHERE r.capital_call_id = cc.id), 0)
                AS received_cents
         FROM capital_calls cc
         JOIN limited_partners lp ON lp.id = cc.limited_partner_id
         JOIN vc_funds f ON f.id = lp.fund_id
         LEFT JOIN fund_capital_calls fc ON fc.id = cc.fund_call_id
        WHERE ${callScope.sql}
        ORDER BY cc.created_at DESC LIMIT 200`
    ).bind(...callScope.binds).all()).results || [];
  } catch (e) {
    console.error('[funds] lp-portal calls unreadable', e);
    callsRecorded = false;
  }

  // D9017: a line whose receipted wire the bank reversed says so to its own
  // investor until a person resolves it: when it was seen and when it was
  // resolved, nothing more. Only the caller's own lines are read. A failed
  // read is `bank_reversals_recorded: false` and no line carries the field,
  // never a null that would say the bank reversed nothing.
  let reversalsRecorded = callsRecorded;
  try {
    if (calls.length) {
      const reversals = await reversalsForLines(c.env, calls.map((cc: any) => Number(cc.id)));
      calls = calls.map((cc: any) => ({ ...cc, bank_reversed: lineBankReversed(reversals, Number(cc.id)) }));
    }
  } catch (e) {
    console.error('[funds] lp-portal bank reversals unreadable', e);
    reversalsRecorded = false;
  }

  // D708 decision 11: each unpaid line on Fund I says where to pay, masked,
  // with the reference to quote, or why it cannot. Never the number: that is
  // `GET /:id/capital-calls/lines/:lineId/pay-instructions`, which records it.
  const fundI = calls.length ? await Funds.bySlug(c.env, FUND_I_SLUG) : null;
  const unpaidOnFundI = (cc: any) => fundI && Number(cc.fund_id) === Number(fundI.id)
    && cc.status !== 'paid' && Number(cc.received_cents) < Number(cc.owed_cents);
  if (calls.some(unpaidOnFundI)) {
    const pay = await payInstructionsFor(c.env, 'fund', 'capital_contribution');
    calls = calls.map((cc: any) => {
      if (!unpaidOnFundI(cc)) return { ...cc, pay_instructions: null };
      if (!pay.ok) return { ...cc, pay_instructions: { available: false, code: pay.code, message: pay.message } };
      return {
        ...cc,
        pay_instructions: {
          available: true,
          bank_name: pay.instructions.bank_name,
          beneficiary_name: pay.instructions.beneficiary_name,
          account_masked: pay.instructions.account_masked,
          reference: capitalCallReference(Number(cc.fund_id), Number(cc.limited_partner_id), Number(cc.id)),
          warning: pay.warning,
        },
      };
    });
  } else {
    calls = calls.map((cc: any) => ({ ...cc, pay_instructions: null }));
  }

  // Performance per-LP-row: TVPI = (returns + distributions) / invested ; DPI = distributions / invested
  const perfByLp = lpRows.map((lp: any) => {
    // D8534: only a paid distribution counts. A pending row is the split the
    // job computed, not money that reached the LP, so DPI and TVPI leave it out.
    // D10454: the LP row's own paid cents, from the aggregate (`lpPerformance`).
    const perf = lpPerformance(lp, paidByLp == null ? null : paidByLp.get(Number(lp.id)) ?? 0);
    const invested = perf.invested, returns = perf.returns;
    const { distributions_dollars: distSumDollars, tvpi, dpi } = perf;
    return {
      lp_id: lp.id,
      fund_id: lp.fund_id,
      fund_name: lp.fund_name,
      fund_slug: lp.fund_slug ?? null,
      commitment: invested + Math.max(0, Number(lp.commitment_amount || 0) - invested),
      invested_amount: invested,
      returns: returns,
      distributions_dollars: distSumDollars,
      tvpi,
      dpi,
      lpa_signed: !!lp.lpa_signed,
      lpa_signed_at: lp.lpa_signed_at ?? null,
      commitment_date: lp.commitment_date ?? null,
    };
  });

  return c.json({
    ok: true,
    lp_holdings: lpRows,
    ...(readOnly ? { unlinked_commitment: unlinked } : {}),
    capital_calls: calls,
    capital_calls_recorded: callsRecorded,
    bank_reversals_recorded: reversalsRecorded,
    distributions: distRows,
    /** D10454: true when the caller has more than the 200 distribution rows shown. */
    distributions_truncated: distTruncated,
    /** D10454: false when the distributions could not be read; totals, DPI and TVPI are then null. */
    distributions_recorded: paidByLp != null,
    performance: perfByLp,
    // The signer and the firms an LP-facing document names, per fund the caller
    // actually holds. Absent values stay null — the document says "not
    // recorded" rather than naming a fiduciary the database has not been told
    // about. See migration 163.
    funds: fundFacts(lpRows),
    // Who the report is for. The caller's own account, echoed so the document
    // never has to guess a name from a session the renderer cannot see.
    recipient: { name: user.name ?? null, email: user.email ?? null },
    // ISSUED periods only, for the funds this caller actually holds. The report
    // archive lists these; a draft period is the GP's working copy and is not an
    // LP-facing document until it is issued.
    report_periods: await issuedPeriods(c.env, lpRows.map((r: any) => r.fund_id)),
    // D712: the caller's own issued capital statements, matched on the LP rows above.
    ...statementsPart(await issuedStatements(c.env, lpRows.map((r: any) => Number(r.id)))),
    // D712 PR 2: and their issued management fee statements (#1782's PR 3 reads these).
    ...feeStatementsPart(await issuedStatements(c.env, lpRows.map((r: any) => Number(r.id)), 'mgmt_fee_statement')),
  });
});

/** Issued reporting periods for the given funds, newest first. */
async function issuedPeriods(env: Env, fundIds: number[]) {
  const ids = [...new Set(fundIds.filter((n) => Number.isFinite(n)))];
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  // `notes` carries the GP's letter and commentary for the period. It travels
  // with an ISSUED period on purpose: that letter is the document. `snapshot_json`
  // is deliberately NOT selected — it is the GP's frozen working copy of
  // fund-level figures, and the LP's report is rendered from the same live model
  // the workspace shows them.
  const r = await env.DB.prepare(
    `SELECT id, fund_id, period, period_start, period_end, issued_at, status, notes
       FROM fund_report_periods
      WHERE fund_id IN (${marks}) AND status = 'issued'
      ORDER BY period_end DESC LIMIT 40`
  ).bind(...ids).all().catch(() => ({ results: [] }));
  // D712: a period issued through the reporting queue carries its report's
  // frozen fund-level figures, without the list of statements. A period issued
  // here before the queue has none, and the renderer says Not recorded.
  const periodIds = (r.results || []).map((row: any) => Number(row.id));
  const frozen = new Map<number, any>();
  if (periodIds.length) {
    const reports = await env.DB.prepare(
      `SELECT report_period_id, figures_json FROM fund_report_drafts
        WHERE kind = 'lp_quarterly_report' AND status = 'issued' AND report_period_id IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(periodIds)).all<{ report_period_id: number; figures_json: string }>().catch(() => ({ results: [] as any[] }));
    for (const rep of reports.results || []) {
      const { statements: _statements, ...figures } = parseJson<Record<string, unknown>>(rep.figures_json, {});
      frozen.set(Number(rep.report_period_id), figures);
    }
  }
  return (r.results || []).map((row: any) => ({
    ...row,
    notes: undefined,
    narrative: parseJson<PeriodNarrative>(row?.notes, {}),
    figures: frozen.get(Number(row.id)) ?? null,
  }));
}

/**
 * D712: issued capital statements for the given LP rows, newest first. Only an
 * issued statement leaves the queue; a draft never does. A failed read is
 * `null`, never an empty list: "no statement" is a claim about the LP.
 */
async function issuedStatements(env: Env, lpIds: number[], kind: 'lp_capital_statement' | 'mgmt_fee_statement' = 'lp_capital_statement'): Promise<any[] | null> {
  const ids = [...new Set(lpIds.filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return [];
  const r = await env.DB.prepare(
    `SELECT uid, fund_id, limited_partner_id, report_period_id, period_label, period_start, period_end, revision,
            corrects_draft_id, issued_at, figures_json
       FROM fund_report_drafts
      WHERE kind = ? AND status = 'issued' AND audience = 'lp' AND limited_partner_id IN (SELECT value FROM json_each(?))
      ORDER BY period_end DESC, id DESC LIMIT 80`,
  ).bind(kind, JSON.stringify(ids)).all<any>().catch((e) => { console.error('[funds] issued statements unreadable', kind, (e as Error)?.message); return null; });
  if (!r) return null;
  return (r.results || []).map(({ figures_json, ...row }: any) => ({ ...row, figures: parseJson(figures_json, null) }));
}

/**
 * Per-fund GP-of-record + provider facts, keyed by fund id, from rows that
 * already carry them (LPs.listByUser joins vc_funds). Shared by the LP self-view
 * and the GP's per-LP report endpoint so both documents state the same thing.
 */
/** D10454: the distribution rows an LP's history shows; totals never come from this window. */
const DISTRIBUTION_HISTORY_LIMIT = 200;

/**
 * D10454 (#10454): one LP row's distributions total, TVPI and DPI, from the
 * aggregate of its paid cents (`paidCents`, null when unreadable). Shared by
 * `/lp-portal` and the GP's LP detail so the two copies of a statement can never
 * disagree. Cents are summed in SQL and converted to dollars once, here.
 * Nothing paid in, no multiple: null, not 0 (D372). An unreadable total gives
 * null totals and multiples, never $0 or 0.000x.
 */
function lpPerformance(lp: any, paidCents: number | null) {
  const invested = Number(lp.invested_amount || 0);
  const returns = Number(lp.returns || 0);
  if (paidCents == null) return { invested, returns, distributions_dollars: null, tvpi: null, dpi: null };
  const distributions = paidCents / 100;
  const tvpi = invested > 0 ? Number(((invested + returns + distributions) / invested).toFixed(3)) : null;
  const dpi = invested > 0 ? Number(((returns + distributions) / invested).toFixed(3)) : null;
  return { invested, returns, distributions_dollars: distributions, tvpi, dpi };
}

function fundFacts(rows: any[]) {
  const out: Record<string, any> = {};
  for (const r of rows) {
    if (out[r.fund_id]) continue;
    out[r.fund_id] = {
      fund_id: r.fund_id,
      name: r.fund_name ?? null,
      slug: r.fund_slug ?? null,
      vintage_year: r.fund_vintage ?? null,
      management_fee: r.management_fee ?? null,
      carried_interest: r.carried_interest ?? null,
      gp: {
        name: r.gp_name ?? null,
        title: r.gp_title ?? null,
        email: r.gp_email ?? null,
        entity: r.gp_entity ?? null,
        // D372: the GP of record's platform account, which "Email the GP"
        // opens an Email draft for (D1345, scoped by the own LP commitment).
        // `email` above is the fiduciary address as printed on the LPA, which
        // may not be an account at all. Only the LP's own funds reach here.
        contact_email: r.gp_account_email ?? null,
      },
      providers: {
        fund_admin: r.fund_admin ?? null,
        auditor: r.auditor ?? null,
        legal_counsel: r.legal_counsel ?? null,
        custodian: r.custodian ?? null,
        valuation_policy: r.valuation_policy ?? null,
      },
    };
  }
  return out;
}

funds.get('/syndication', async (c) => {
  // Lightweight co-invest opportunities: open marketplace listings + pending capital calls.
  const user = await requireAuth(c);
  // D370: investors, partners and admins — the roles a co-invest listing is
  // for. The pending CALLS carry fund money in their payloads, so they are
  // narrowed further below to the funds the caller is GP of record for.
  if (!(user.role === 'admin' || holdsLicence(user, 'investor') || holdsLicence(user, 'partner'))) {
    return refuse(c, 403, { code: 'investor_access_required', message: 'Co-invest listings are for investors, partners and the platform team.' });
  }
  // D614: co-invest discovery is Institutional, as the pricing page sells it.
  // The same check and 402 body as `requireInvestorTier`, so the client's
  // paywall opens; admins and partners bypass it there too.
  if (!userMeetsInvestorTier(user, 'institutional')) {
    return c.json(investorUpsell('institutional'), 402);
  }
  // T17 — clamp ?limit=N (default 20, max 50) for both lists.
  const limit = clampLimit(c.req.query('limit'), 20, 50);
  const listings = await c.env.DB.prepare(
    `SELECT l.id AS listing_id, l.subsidiary_id, l.shares, l.asking_price_cents, l.ai_valuation_cents,
            s.subsidiary_name
       FROM secondary_listings l
       JOIN subsidiaries s ON s.id = l.subsidiary_id
      WHERE l.status = 'open' AND l.shares > 0
      ORDER BY l.created_at DESC LIMIT ?`
  ).bind(limit).all().catch(() => ({ results: [] }));
  const gp = fundGpScope(user as any, null, 'f');
  const pendingCalls = await c.env.DB.prepare(
    // `queue_jobs` has no fund_id column — `Jobs.enqueue` puts it in the
    // payload. Naming it directly threw, and the catch below made this list
    // permanently empty, so no pending capital call ever surfaced here.
    //
    // D370: only calls on funds the caller runs (every call, for an admin —
    // `fundGpScope` is unscoped for them). A queued call names its amount.
    `SELECT id, json_extract(payload, '$.fund_id') AS fund_id, payload, created_at FROM queue_jobs
      WHERE job_type IN ('capital_call', 'capital_call_notice') AND status IN ('pending','processing')
        AND json_extract(payload, '$.fund_id') IN (SELECT f.id FROM vc_funds f WHERE ${gp.sql})
      ORDER BY created_at DESC LIMIT ?`
  ).bind(...gp.binds, limit).all().catch(() => ({ results: [] }));
  return c.json({
    ok: true,
    co_invest_listings: listings.results || [],
    pending_capital_calls: pendingCalls.results || [],
    limit,
  });
});

funds.get('/distributions', async (c) => {
  // The fund's GP, or an admin. fund_id is parsed BEFORE the gate because the
  // gate needs it — every handler below follows the same order for that reason.
  const fundId = parseInt(c.req.query('fund_id') || '0', 10);
  if (!fundId) return c.json({ error: 'fund_id required' }, 400);
  await requireFundGp(c, fundId);
  const items = await Distributions.listByFund(c.env, fundId, 200);
  return c.json({ ok: true, items });
});

// Fund analytics. The arithmetic and the honesty rules live in
// services/fundRollup.ts, including the scoped capital-call receipt read.
const FUND_ROLLUP_SQL = (where: string) =>
  `SELECT f.id, f.name, f.vintage_year, f.status, f.deployed_capital,
          f.total_commitment, f.management_fee, f.carried_interest,
          COALESCE(f.fund_size_cents, 0) AS fund_size_cents,
          (SELECT COUNT(*) FROM limited_partners lp WHERE lp.fund_id = f.id) AS lp_rows,
          (SELECT COALESCE(SUM(lp.invested_amount), 0) FROM limited_partners lp
            WHERE lp.fund_id = f.id) AS called_dollars,
          (SELECT COALESCE(SUM(d.amount_cents), 0) FROM fund_distributions d
            WHERE d.fund_id = f.id AND d.status = 'paid') AS distributed_cents
     FROM vc_funds f ${where}
    ORDER BY f.vintage_year DESC, f.id DESC`;

// The two sums are independent, so they are correlated subqueries rather than
// joins, which would multiply one fund's rows by the other's row count.
async function rollUpFunds(env: Env, fundId?: number, scope?: { sql: string; binds: Array<string | number> }): Promise<FundRollup[]> {
  const where: string[] = [];
  const binds: Array<string | number> = [];
  if (fundId) { where.push('f.id = ?'); binds.push(fundId); }
  if (scope) { where.push(scope.sql); binds.push(...scope.binds); }
  const stmt = env.DB.prepare(FUND_ROLLUP_SQL(where.length ? `WHERE ${where.join(' AND ')}` : ''));
  const rows = await (binds.length ? stmt.bind(...binds) : stmt).all<FundRollupRow>();
  return Promise.all((rows.results || []).map(row => readFundCapital(env, rollUpFundRow(row))));
}

// Family rollup. Registered before /:id so `analytics` is not read as an id.
funds.get('/analytics', async (c) => {
  // D370: the family rollup is the funds the caller runs (all of them, for an
  // admin). An LP's view of a fund is their own position, on /lp-portal.
  // D4636: "runs" is the operating gate's own scope (`manageScope`), the one
  // /funds/:id/analytics answers through, so the rollup and the per-fund read
  // agree on every fund.
  const user = await requireAuth(c);
  const items = await rollUpFunds(c.env, undefined, await manageScope(c, user));
  return c.json({
    ok: true,
    items,
    totals: totalFundRollups(items),
    unavailable: FUND_METRIC_UNAVAILABLE,
  });
});

funds.get('/:id/analytics', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  if (!fundId) return c.json({ error: 'invalid fund id' }, 400);
  // D370: the fund's GP of record, or an admin — the same gate as every GP
  // control. It was any signed-in role.
  await requireFundGp(c, fundId);
  const [fund] = await rollUpFunds(c.env, fundId);
  if (!fund) return c.json({ error: 'Fund not found' }, 404);
  return c.json({ ok: true, fund, unavailable: FUND_METRIC_UNAVAILABLE });
});

// /funds/:id MUST come AFTER all /funds/<word> handlers above.
/** D631: narrow page/read scope; LPs never receive draft reporting periods. */
async function fundPageAccess(c:any){
 const user=await requireAuth(c),id=reportId(c.req.param('id'));
 if(!id||!(user.role === 'admin' || holdsLicence(user, 'investor')))throw new FundReportRefusal('not_found',404);
 const fund=await c.env.DB.prepare('SELECT * FROM vc_funds WHERE id=?').bind(id).first();
 if(!fund)throw new FundReportRefusal('not_found',404);
 let denied:any=null;
 if(user.role==='admin'||fund.gp_user_id===user.id){
  try{await requireFundGp(c,id);return {user,fund,canManage:true};}
  catch(error){if(!(error instanceof Response))throw error;denied=error;}
 }
 const scope=lpMembershipScope(user);
 const lp=await c.env.DB.prepare(`SELECT 1 AS yes FROM limited_partners lp WHERE lp.fund_id=? AND ${scope.sql} LIMIT 1`).bind(id,...scope.binds).first();
 if(!lp){if(denied)throw denied;throw new FundReportRefusal('not_found',404);}
 return {user,fund,canManage:false};
}
function fundReportError(c:any,error:any){
 if(error instanceof Response)return error;
 if(error instanceof FundReportRefusal)return refuse(c,error.status,{code:'fund_report_refused',message:error.publicMessage});
 // D10653: a fund marked as a close rehearsal is issued from its close checklist; the store refuses this path for it.
 if(isRehearsalIssue(error))return refuse(c,409,{code:'fund_close_rehearsal',message:REHEARSAL_ISSUE_MESSAGE});
 const status=AUTH_ERROR_STATUSES[error?.message];
 if(status)return refuse(c,status,{code:'fund_access_refused',message:'This account cannot access that fund operation.'});
 return refuse(c,503,{code:'fund_report_unreadable',message:'Unreadable: the fund or reporting period could not be read or saved. Try again.',raw:error});
}
funds.get('/:id/page',async c=>{
 try{const {fund,canManage}=await fundPageAccess(c);return c.json(await readFundPage(c.env,fund,canManage));}
 catch(error){return fundReportError(c,error);}
});
funds.get('/:id/report-periods/:periodId',async c=>{
 try{const {user,fund,canManage}=await fundPageAccess(c);const id=reportId(c.req.param('periodId'));
  if(!id)throw new FundReportRefusal('not_found',404);
  // D6240: per-LP delivery is read only when `requireFundGp` admitted the caller (canManage); an LP's read records its opening.
  return c.json({period:await readFundPeriod(c.env,fund.id,id,canManage,canManage?undefined:user.id),can_manage:canManage});}
 catch(error){return fundReportError(c,error);}
});

funds.get('/:id', async (c) => {
  // D370: the fund's GP of record, or an admin. This returned the whole row —
  // size, deployed capital, the GP's email — plus the LP totals to any
  // signed-in role. An LP's own view of the fund is /lp-portal.
  const id = parseInt(c.req.param('id'), 10);
  await requireFundGp(c, id);
  const f = await Funds.getById(c.env, id);
  if (!f) return c.json({ error: 'not found' }, 404);
  // Compute LP count + invested totals at read time — denormalized lp_count
  // can drift under concurrent LP writes, so the read path is the source of truth.
  const agg = await c.env.DB.prepare(
    `SELECT COUNT(*) AS lp_count,
            COALESCE(SUM(commitment_amount),0) AS total_committed,
            COALESCE(SUM(invested_amount),0)   AS total_invested
       FROM limited_partners WHERE fund_id = ?`
  ).bind(id).first<{ lp_count: number; total_committed: number; total_invested: number }>();
  // LPA doc preview if any
  let lpa: any = null;
  if (f.lpa_doc_id) {
    lpa = await c.env.DB.prepare(
      `SELECT id, type, status, version, created_at, updated_at FROM legal_documents WHERE id = ?`
    ).bind(f.lpa_doc_id).first();
  }
  return c.json({
    ok: true,
    fund: { ...f, lp_count: agg?.lp_count ?? 0 },
    totals: { committed: agg?.total_committed ?? 0, invested: agg?.total_invested ?? 0 },
    lpa,
  });
});

/**
 * May this caller read THIS fund's LPA body?
 *
 * ONE definition, read by the metadata route and by the download route below.
 * Two copies of an entitlement check is how a download route ends up more
 * permissive than the screen that links to it — and the download is the half
 * that hands over the text.
 *
 * Admin, or an LP of this fund on the same predicate every other LP surface
 * uses, so a legacy LP is not refused the agreement they signed. The claim is
 * scoped to this fund: the read that justifies the write was about this fund
 * alone.
 */
async function mayReadLpa(env: Env, user: any, fundId: number): Promise<boolean> {
  if (user?.role === 'admin') return true;
  await claimLpRowsByEmail(env, Number(user?.id), user?.email, fundId);
  const scope = lpMembershipScope(user);
  const isLP = await env.DB.prepare(
    `SELECT 1 AS yes FROM limited_partners lp WHERE lp.fund_id = ? AND ${scope.sql} LIMIT 1`
  ).bind(fundId, ...scope.binds).first<{ yes: number }>();
  return !!isLP;
}

funds.get('/:id/lpa', async (c) => {
  // Security #8 — storage cleanup:
  // The LPA body is NEVER inlined in this JSON response, whatever the viewer's
  // role. An admin or an LP of this fund learns that a body EXISTS and fetches
  // it from `/:id/lpa/download`, which re-checks the same entitlement; a
  // non-LP gets metadata only.
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'), 10);
  const f = await Funds.getById(c.env, id);
  if (!f?.lpa_doc_id) return c.json({ error: 'No LPA on file yet' }, 404);
  const doc: any = await c.env.DB.prepare(
    `SELECT * FROM legal_documents WHERE id = ?`
  ).bind(f.lpa_doc_id).first();
  if (!doc) return c.json({ error: 'doc not found' }, 404);

  // The inline body comes off for everyone, before any branch below.
  const { content, ...rest } = doc;
  const safeDoc: any = { ...rest };

  if (!(await mayReadLpa(c.env, user, id))) {
    // Non-LP, non-admin: metadata only, minus the one column on this table
    // that points AT a body.
    //
    // D174 — WHAT THIS USED TO DESTRUCTURE, AND WHY IT WAS THEATRE. It read
    // `const { file_key, file_size, file_content_type, ...meta }`, under a
    // comment saying it dropped the first of those so a non-LP could not
    // attempt a download. Measured against production: `legal_documents` has
    // twelve columns and not one of those three is among them, and nothing
    // has ever written them — so it removed nothing, and the comment
    // described a defence that never had anything to defend. `file_url` is
    // the column that does exist, and it is the one worth withholding.
    const { file_url, ...meta } = safeDoc;
    return c.json({ ok: true, doc: meta, redacted: true });
  }

  // Admin or LP.
  //
  // D174 — WHY THIS REPORTS A BODY RATHER THAN MINTING A LINK, and it is a
  // correction to this route's own TODO as much as to its output. The TODO
  // said to port the FastAPI contract-minting flow into the worker so the
  // LPADrawer's `Download LPA` button would have a `content_url` to hit. That
  // port HAD shipped — the signed-download minter is used by dd, research,
  // jobs, admin_contracts and data_room — and minting here still could not
  // have worked: that minter binds an R2 object key, and an LPA is not in R2.
  // Its body is `legal_documents.content`, inline text written by the
  // `lpa_generation` queue job. So the TODO named a mechanism that was never
  // going to fit this document, and following it would have shipped a mint
  // whose guard is false on every row that exists.
  //
  // The button is served the way this repo already serves an authenticated
  // download — `api.downloadDataRoom`'s shape, whose own comment gives the
  // reason: a plain `<a>` click cannot set the session's header, so the SPA
  // fetches the blob and clicks it client-side. That re-checks entitlement on
  // every hit, where a signed token in a URL is replayable for its window.
  //
  // WHAT THE DRAWER SHOWED BEFORE ANY OF THIS. No `content_url` was ever sent
  // to anyone, so `FundsPage.jsx` fell to its `content_url`-absent branch for
  // EVERY reader and told an LP who had just passed the check above — and
  // every admin — "you are not an LP of this fund". A false claim about
  // entitlement, shown to exactly the two audiences who have it.
  const hasBody = typeof content === 'string' && content.trim().length > 0;
  return c.json({ ok: true, doc: safeDoc, content_available: hasBody });
});

funds.get('/:id/lpa/download', async (c) => {
  // The body, for a reader `mayReadLpa` allows — the one place it leaves the
  // database. It is never inlined in the metadata response above, so a drawer
  // that merely opens has not handed over the agreement.
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'), 10);
  const f = await Funds.getById(c.env, id);
  if (!f?.lpa_doc_id) return c.json({ error: 'No LPA on file yet' }, 404);
  if (!(await mayReadLpa(c.env, user, id))) {
    return c.json({ error: 'You are not an LP of this fund.', code: 'lpa_not_entitled' }, 403);
  }
  const row = await c.env.DB.prepare(
    `SELECT content, version FROM legal_documents WHERE id = ?`
  ).bind(f.lpa_doc_id).first<{ content: string | null; version: number | null }>();
  const body = typeof row?.content === 'string' ? row.content : '';
  if (!body.trim()) {
    // Deliberately a different answer from the 403 above: "we have nothing to
    // give you" and "you may not have it" are different facts about one click,
    // and collapsing them is the defect D174 exists to correct.
    return c.json({ error: 'No LPA body is stored for this fund.', code: 'lpa_no_body' }, 404);
  }
  // Recorded because this is the fund's constitutional document leaving the
  // store. Best-effort by construction — `logActivity` swallows its own
  // failures, and a download must not fail because its audit row did.
  await logActivity(c.env, Number(user.id), 'fund_lpa_downloaded', {
    entityType: 'vc_fund', entityId: id, metadata: { doc_id: f.lpa_doc_id },
  });
  // Built from two integers and never from stored text: a filename carrying a
  // quote or a newline would rewrite the response headers.
  const filename = `lpa-fund-${id}-v${Number(row?.version) || 1}.txt`;
  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
});

funds.post('/', async (c) => {
  // Nothing to own at call time, so this gates on tier alone and then RECORDS
  // ownership: a non-admin creator becomes the fund's GP of record, which is
  // what every other control here checks. An admin creating a fund on behalf
  // of a GP leaves gp_user_id unset for them to fill in, rather than silently
  // making the operator the fiduciary of record.
  const { user: creator, viaAdmin, companyId } = await requireFundCreator(c);
  await assertAdminAct(c, creator, 'fund.create');
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const invalid = validateCreateFields(c, body, {
    name: requiredText(200),
    vintage_year: optionalInteger,
    total_commitment: optionalNumber,
    deployed_capital: optionalNumber,
    lp_count: optionalInteger,
    fund_size_cents: optionalInteger,
    carried_interest: optionalNumber,
    management_fee: optionalNumber,
    status: optionalText(200),
  });
  if (invalid) return invalid;
  const f = await Funds.create(c.env, body);
  if (!f) return c.json({ error: 'create failed' }, 500);
  // Stamp the GP of record. Without this a non-admin creates a fund and is
  // then locked out of it by every other control on this router, since they
  // would own nothing — the fund would be operable only by an admin, which is
  // the state this task exists to remove.
  //
  // gp_name/title/email are deliberately NOT set from the account profile:
  // migration 163 is explicit that those are the strings AS THEY APPEAR ON THE
  // DOCUMENT, signed in a legal capacity, and guessing them would put an
  // unreviewed name on an LP-facing report. They stay unset and render as
  // "not recorded" until the GP enters them.
  //
  // The firm is stamped in the SAME statement, company scoping stage 7. One
  // UPDATE rather than a branch: `company_id = ?` bound to null writes NULL,
  // which is exactly the state a creator with no company selected should have,
  // and 195 reads as "this GP's fund under every company". Guessing their
  // primary company instead would put a firm on a fund they never named.
  if (!viaAdmin) {
    await ensureFundGpColumns(c.env);
    await c.env.DB.prepare(`UPDATE vc_funds SET gp_user_id = ?, company_id = ? WHERE id = ?`)
      .bind(creator.id, companyId, f.id).run();
    (f as any).gp_user_id = creator.id;
    (f as any).company_id = companyId;
  }
  await auditFundAct(c.env, creator, 'fund.create', { fund_id: f.id });
  // NO GP OF RECORD, NO LPA (D370, the Fabric canvas's F10 rule). The LPA is
  // the document a GP signs as fiduciary; generating one for a fund with no
  // GP of record puts an agreement with nobody's name behind it into the LP
  // record. An admin-created fund has none until a GP is named, so its LPA
  // waits — the response says so, and regenerate-lpa is the door once named.
  if (!(f as any).gp_user_id) {
    return c.json({
      ok: true,
      fund: f,
      lpa_status: 'blocked_no_gp',
      lpa_reason: 'No LPA is drafted until the fund has a general partner of record.',
    }, 201);
  }
  // Auto-generate LPA via job queue (non-blocking).
  await enqueueJob(c.env, 'lpa_generation', { fund_id: f.id });
  return c.json({ ok: true, fund: f, lpa_status: 'enqueued' }, 201);
});

/**
 * D714 — an activity row, written directly. It was written because
 * `logActivity` left `activity_logs.action` (NOT NULL) unset and recorded
 * nothing; #9015 fixed that, and this stays as it is. The act has already
 * happened, so this never throws.
 */
async function recordFundActivity(
  env: Env, userId: number, action: string, entityType: string, entityId: number, metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO activity_logs (user_id, action, action_type, entity_type, entity_id, metadata)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(userId, action, action, entityType, String(entityId), JSON.stringify(metadata)).run();
  } catch (e) {
    console.warn('[funds] activity row failed', action, (e as Error).message);
  }
}

/** A stored value and a requested one, compared as the column holds them (null included). */
const sameValue = (stored: unknown, next: unknown) => {
  const norm = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  return norm(stored) === norm(next);
};

/**
 * D714 — which act a PATCH is. Moving the Fund I slug decides which fund
 * the Fund I bank account pays, changing the GP of record hands every GP gate
 * to another account, and the distribution job withholds carry at
 * `carried_interest`; all three are Super Admin acts. Anything else is
 * `fund.write`.
 */
function fundPatchAct(fund: any, body: any): FundActKey {
  const has = (k: string) => body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, k);
  // D708 decision 13: the `spinout-fund-i` slug decides which fund the Fund's
  // bank account pays. Answered first, so a body that also moves the GP of
  // record is still refused on a branch Worker.
  if (has('slug')) {
    const was = fund?.slug ?? null;
    const next = body.slug ?? null;
    if (next !== was && (was === FUND_I_SLUG || next === FUND_I_SLUG)) return 'fund.slug_fund_i';
  }
  if (has('gp_user_id') && !sameValue(fund?.gp_user_id, body.gp_user_id)) return 'fund.gp_of_record';
  if (['carried_interest', 'management_fee'].some((k) => has(k) && !sameValue(fund?.[k], body[k]))) return 'fund.economics';
  return 'fund.write';
}

const FUND_REASON_MIN = 10;
const FUND_REASON_MAX = 500;

/** A PATCH's `reason`: null when absent, the trimmed text when 10–500 characters, else false. */
function fundPatchReason(body: any): string | null | false {
  if (!body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, 'reason')) return null;
  if (typeof body.reason !== 'string') return false;
  const text = body.reason.trim();
  return text.length >= FUND_REASON_MIN && text.length <= FUND_REASON_MAX ? text : false;
}

/** The fields that record who controls a fund or what it withholds: their old and new values are kept. */
const FUND_CONTROL_FIELDS = ['gp_user_id', 'carried_interest', 'management_fee'];

funds.patch('/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, id);
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  // D1161 (#3068): the console sends why a fund's economics change. Optional,
  // so a GP's own edit and every earlier caller keep working; when sent it is
  // checked before the gate, so a bad reason never costs a step-up, and it is
  // kept on the audit row. `FUND_PATCHABLE` never writes it to the fund.
  const reason = fundPatchReason(body);
  if (reason === false) {
    return refuse(c, 400, { code: 'reason_invalid', message: `A reason is ${FUND_REASON_MIN} to ${FUND_REASON_MAX} characters.` });
  }
  const act = fundPatchAct(gp.fund, body);
  await assertFundAct(c, gp, act);
  // D4812 follow-up (#4812): a new GP of record is an existing, active
  // account. Checked after the act's gate, so a caller who may not change the
  // GP never learns which accounts exist. Null (no GP named) stays allowed,
  // and any role may be named: a non-admin GP moves the fund to "run by an
  // outside GP", as before.
  if (act === 'fund.gp_of_record' && body.gp_user_id !== null) {
    const next = Number(body.gp_user_id);
    const named = Number.isSafeInteger(next) && next > 0 && String(body.gp_user_id) === String(next)
      ? await c.env.DB.prepare(`SELECT 1 AS ok FROM users WHERE id = ? AND is_active = 1`).bind(next).first<{ ok: number }>()
      : null;
    if (!named) {
      return refuse(c, 400, { code: 'gp_account_invalid', message: 'The general partner of record must be an existing, active account.' });
    }
  }
  const f = await Funds.update(c.env, id, body);
  // D714 decision 4: the edit wrote no audit row. The changed field names, and
  // for the control fields their old and new values.
  const before: any = gp.fund || {};
  const after: any = f || {};
  const fields = Object.keys(after).filter((k) => k !== 'updated_at' && k in before && before[k] !== after[k]);
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of FUND_CONTROL_FIELDS) if (fields.includes(k)) changes[k] = { from: before[k] ?? null, to: after[k] ?? null };
  await recordFundActivity(c.env, Number(gp.user.id), 'fund_updated', 'fund', id, { fields, changes, ...(reason ? { reason } : {}) });
  await auditFundAct(c.env, gp.user, act, { fund_id: id, fields, changes, ...(reason ? { reason } : {}) });
  return c.json({ ok: true, fund: f });
});

funds.post('/:id/regenerate-lpa', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, id);
  await assertFundAct(c, gp, 'fund.write');
  const { fund } = gp;
  if (!fund?.gp_user_id) {
    return refuse(c, 409, {
      code: 'no_gp_of_record',
      message: 'Name the fund\'s general partner of record before an LPA is drafted.',
    });
  }
  // Clear any prior LPA doc reference so the worker re-generates.
  await c.env.DB.prepare(`UPDATE vc_funds SET lpa_doc_id = NULL WHERE id = ?`).bind(id).run();
  const job = await Jobs.enqueue(c.env, 'lpa_generation', { fund_id: id });
  await auditFundAct(c.env, gp.user, 'fund.write', { fund_id: id, write: 'regenerate_lpa' });
  return c.json({ ok: true, enqueued_job: job });
});

// ---------- LPs ----------
funds.get('/:id/lps', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  await requireFundGp(c, id);
  const r = await LPs.listByFund(c.env, id);
  return c.json({ ok: true, items: r.results || [] });
});

// ---------- quarterly reporting periods ----------
//
// D631 freezes the GP narrative and a server-read fund snapshot when issued.
// Issue status does not claim pack delivery. The existing LP capital-account
// renderer still uses its live model; the new period reader returns the frozen
// narrative. A correcting period preserves the immutable original.

const shapePeriod = (row: any) => ({
  ...row,
  narrative: parseJson<PeriodNarrative>(row?.notes, {}),
  snapshot: parseJson<Record<string, unknown> | null>(row?.snapshot_json, null),
});

funds.get('/:id/report-periods', async (c) => {
 try{
  const fundId=reportId(c.req.param('id'));
  if(!fundId)throw new FundReportRefusal('not_found',404);
  await requireFundGp(c,fundId);
  const result=await c.env.DB.prepare('SELECT * FROM fund_report_periods WHERE fund_id=? ORDER BY period_end DESC LIMIT 40').bind(fundId).all();
  if(!result.success)throw new Error('Reporting periods unreadable');
  return c.json({ok:true,items:await withFundReportDelivery(c.env,(result.results||[]).map(shapePeriod))});
 }catch(error){return fundReportError(c,error);}
});

/** D631: a guarded draft write and its actor receipt commit together. Issued rows are immutable. */
funds.post('/:id/report-periods', async (c) => {
 try{
  const fundId=reportId(c.req.param('id'));
  if(!fundId)throw new FundReportRefusal('not_found',404);
  const gp=await requireFundGp(c,fundId);
  // D714: the body is read once, the draft act asserted, and the same body
  // saved. D712 decision 6: an admin issues only through the reporting queue;
  // saving a draft stays open to admins, and a non-admin GP of record still
  // issues here.
  const body=await c.req.json().catch(()=>null);
  await assertFundAct(c,gp,'fund_report.draft');
  if(gp.viaAdmin&&body?.issue===true)return refuse(c,409,{code:'issue_from_reporting_queue',message:'Admins issue a reporting period from the reporting queue.'});
  const result=await saveFundPeriod(c.env,fundId,gp.user.id,body);
  await auditFundAct(c.env,gp.user,'fund_report.draft',{fund_id:fundId,period_id:result.period?.id??null});
  return c.json({ok:true,period:result.period},result.created?201:200);
 }catch(error){return fundReportError(c,error);}
});

funds.delete('/:id/report-periods/:periodId', async (c) => {
 try{
  const fundId=reportId(c.req.param('id')), periodId=reportId(c.req.param('periodId'));
  if(!fundId||!periodId)throw new FundReportRefusal('not_found',404);
  const gp=await requireFundGp(c,fundId);
  await assertFundAct(c,gp,'fund_report.draft');
  const body=await c.req.json().catch(()=>null);
  await deleteFundPeriod(c.env,fundId,periodId,gp.user.id,body?.revision);
  await auditFundAct(c.env,gp.user,'fund_report.draft',{fund_id:fundId,period_id:periodId,deleted:true});
  return c.json({ok:true});
 }catch(error){return fundReportError(c,error);}
});

/**
 * GP view of ONE limited partner's reporting data, in the same shape
 * `/lp-portal` returns for the caller's own position — so the quarterly-report
 * renderer is one code path whether an LP downloads their own statement or the
 * GP produces it on their behalf.
 *
 * Admin-only, and deliberately narrow: it answers for a single named LP of a
 * single named fund, so it cannot be used to enumerate the LP register (that is
 * already what GET /:id/lps is for, under the same gate).
 */
funds.get('/:id/lp-report/:lpId', async (c) => {
  await ensureFundGpColumns(c.env);
  const fundId = parseInt(c.req.param('id'), 10);
  const lpId = parseInt(c.req.param('lpId'), 10);
  const { viaAdmin } = await requireFundGp(c, fundId);
  if (!Number.isFinite(fundId) || !Number.isFinite(lpId)) {
    return c.json({ error: 'bad id' }, 400);
  }

  // One row, and it must belong to the named fund: an LP id from another fund
  // would otherwise render under this fund's letterhead.
  const lp: any = await c.env.DB.prepare(
    `SELECT lp.*,
            COALESCE(u.name,  lp.name)  AS lp_display_name,
            COALESCE(u.email, lp.email) AS lp_display_email,
            f.name AS fund_name, f.status AS fund_status, f.carried_interest, f.management_fee,
            f.slug AS fund_slug, f.vintage_year AS fund_vintage,
            f.gp_name, f.gp_title, f.gp_email, f.gp_entity,
            f.fund_admin, f.auditor, f.legal_counsel, f.custodian, f.valuation_policy
       FROM limited_partners lp
       JOIN vc_funds f ON f.id = lp.fund_id
       LEFT JOIN users u ON u.id = lp.user_id
      WHERE lp.id = ? AND lp.fund_id = ?`
  ).bind(lpId, fundId).first();
  if (!lp) return c.json({ error: 'not found' }, 404);

  const calls = await c.env.DB.prepare(
    `SELECT * FROM capital_calls WHERE limited_partner_id = ? ORDER BY created_at DESC LIMIT 50`
  ).bind(lpId).all().catch(() => ({ results: [] }));

  // D10454 (#10454): the newest 200 rows are the history shown; the total is a
  // SQL aggregate over every paid row of this LP. A failed read is
  // `distributions_recorded: false` with null totals: the old read caught the
  // failure to an empty list, and the GP saw $0 distributed and 0.000x DPI.
  let dists: any[] = [];
  let distTruncated = false;
  let paidCents: number | null = null;
  try {
    const window = (await c.env.DB.prepare(
      `SELECT d.*, f.name AS fund_name
         FROM fund_distributions d JOIN vc_funds f ON f.id = d.fund_id
        WHERE d.lp_id = ? ORDER BY d.created_at DESC LIMIT ?`
    ).bind(lpId, DISTRIBUTION_HISTORY_LIMIT + 1).all()).results;
    if (!Array.isArray(window)) throw new Error('fund_distributions history unreadable');
    distTruncated = window.length > DISTRIBUTION_HISTORY_LIMIT;
    dists = window.slice(0, DISTRIBUTION_HISTORY_LIMIT);
    paidCents = await Distributions.paidCentsForLp(c.env, lpId);
  } catch (e) {
    console.error('[funds] lp detail distributions unreadable', e);
    dists = [];
    distTruncated = false;
    paidCents = null;
  }

  // Same arithmetic as /lp-portal — kept identical on purpose so the GP's copy
  // of a statement and the LP's own copy can never disagree: both call
  // `lpPerformance`. D8534: paid distributions only, as on the LP's portal.
  const perf = lpPerformance(lp, paidCents);
  const invested = perf.invested, returns = perf.returns;
  const { distributions_dollars: distSumDollars, tvpi, dpi } = perf;

  return c.json({
    ok: true,
    lp_holdings: [lp],
    capital_calls: calls.results || [],
    distributions: dists,
    distributions_truncated: distTruncated,
    distributions_recorded: paidCents != null,
    performance: [{
      lp_id: lp.id,
      fund_id: lp.fund_id,
      fund_name: lp.fund_name,
      fund_slug: lp.fund_slug ?? null,
      commitment: invested + Math.max(0, Number(lp.commitment_amount || 0) - invested),
      invested_amount: invested,
      returns,
      distributions_dollars: distSumDollars,
      tvpi,
      dpi,
      lpa_signed: !!lp.lpa_signed,
      commitment_date: lp.commitment_date ?? null,
    }],
    funds: fundFacts([lp]),
    recipient: { name: lp.lp_display_name ?? null, email: lp.lp_display_email ?? null },
    // D712: the LP's issued statements; for an admin, the live drafts by uid,
    // status and period only. Their figures come through the audited read.
    ...statementsPart(await issuedStatements(c.env, [lpId])),
    ...(viaAdmin ? { statement_drafts: await liveStatementDrafts(c.env, fundId, lpId) } : {}),
  });
});

const statementsPart = (rows: any[] | null) => ({ capital_statements: rows ?? [], capital_statements_recorded: rows !== null });
const feeStatementsPart = (rows: any[] | null) => ({ fee_statements: rows ?? [], fee_statements_recorded: rows !== null });

async function liveStatementDrafts(env: Env, fundId: number, lpId: number) {
  const r = await env.DB.prepare(
    `SELECT uid, status, period_label, period_start, period_end, revision FROM fund_report_drafts
      WHERE kind = 'lp_capital_statement' AND fund_id = ? AND limited_partner_id = ? AND status IN ('draft', 'prepared')
      ORDER BY period_end DESC, id DESC`,
  ).bind(fundId, lpId).all().catch(() => null);
  return r ? r.results || [] : null;
}

funds.post('/:id/lps', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const invalid = validateCreateFields(c, body, {
    name: optionalText(200),
    email: optionalText(320),
    commitment_amount: optionalNumber,
    invested_amount: optionalNumber,
    returns: optionalNumber,
    status: optionalText(200),
    first_call_cents: optionalNumber,
  });
  if (invalid) return invalid;
  if (body.user_id != null) return invalidField(c, 'user_id', 'An LP is linked to an account by email address, not by account id.');
  // D714: an LP with a first call issues a call — a Super Admin act — so a
  // plain Admin's request is refused whole, and nothing is written.
  const firstCall = !!(body?.first_call_cents && body.first_call_cents > 0);
  const act: FundActKey = firstCall ? 'capital_call.issue' : 'fund.write';
  await assertFundAct(c, gp, act);
  // D708 decision 9: a first call on Fund I is refused before the LP is
  // written, so the GP is not left with an LP and a call that never issued.
  if (firstCall) {
    const held = await assertFundCallPayable(c.env, [fundId]);
    if (held) return refuse(c, 409, { code: held.code, message: held.message });
    // #11210: nor one past the new LP's own commitment.
    if (body.first_call_cents > Math.round(Number(body.commitment_amount ?? 0) * 100)) {
      return refuse(c, 409, { code: 'call_exceeds_commitment', message: 'The first call cannot be more than the commitment. Nothing was saved.' });
    }
  }
  // The fields an LP record takes from the form, one by one. An account is
  // linked by its verified address (below), never by an id in the body.
  const { name, email, commitment_amount, invested_amount, returns, status } = body as Parameters<typeof LPs.create>[1];
  const lp = await LPs.create(c.env, { name, email, commitment_amount, invested_amount, returns, status, fund_id: fundId });
  if (!lp) return c.json({ error: 'create failed' }, 500);
  // D5318 H8: an account already holding this address is linked now, not at
  // its next sign-in.
  await claimLpRowsForAddress(c.env, (lp as any).email, fundId);
  // First-call automation: enqueue a notice immediately if amount provided.
  // Task #197 — `call_uid` identifies THIS call, so the job's ledger rows are
  // idempotent across retries without two presses colliding. See
  // `_capital_call_writes.ts` for why it cannot come from the job id.
  if (body?.first_call_cents && body.first_call_cents > 0) {
    await Jobs.enqueue(c.env, 'capital_call_notice', {
      fund_id: fundId,
      // #11209: the call is this LP's alone, not a split across the fund.
      lp_id: Number((lp as any).id),
      amount_cents: body.first_call_cents,
      call_uid: crypto.randomUUID(),
      due_date: body?.first_call_due_date || null,
      // D371: the call header records who issued it.
      issued_by: Number(user.id),
    });
  }
  await auditFundAct(c.env, user, act, {
    fund_id: fundId, lp_id: (lp as any)?.id ?? null, ...(firstCall ? { amount_cents: body.first_call_cents } : {}),
  });
  return c.json({ ok: true, lp }, 201);
});

// ---------- D553 (#1146): LP type and the comms log ----------
//
// Every route here is `requireFundGp`: the fund's own GP (or an admin), so
// another fund's LP is a 404 exactly as another fund is. Ids are bound,
// never interpolated. The actor is the session's user, never a body field.

funds.put('/:id/lps/:lpId/type', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const lpId = parseInt(c.req.param('lpId'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'fund.write');
  const body = await c.req.json().catch(() => ({} as any));
  let lpType;
  try { lpType = parseLpType(body?.lp_type); } catch (e) {
    if (e instanceof CommsInputError) return refuse(c, 400, { code: e.code, message: e.reason });
    throw e;
  }
  const r = await c.env.DB.prepare(
    `UPDATE limited_partners SET lp_type = ?, updated_at = datetime('now') WHERE id = ? AND fund_id = ?`,
  ).bind(lpType, lpId, fundId).run();
  if (Number((r as any)?.meta?.changes ?? 0) === 0) return c.json({ error: 'LP not found' }, 404);
  // The actor, written here directly. (`logActivity` left `activity_logs.action`
  // unset and recorded nothing until #9015; this insert predates that fix.)
  await c.env.DB.prepare(
    `INSERT INTO activity_logs (user_id, action, action_type, entity_type, entity_id, metadata)
     VALUES (?, 'lp_type_set', 'lp_type_set', 'limited_partner', ?, ?)`,
  ).bind(Number(user.id), String(lpId), JSON.stringify({ fund_id: fundId, lp_type: lpType })).run();
  await auditFundAct(c.env, user, 'fund.write', { fund_id: fundId, lp_id: lpId, write: 'lp_type' });
  return c.json({ ok: true, id: lpId, lp_type: lpType });
});

funds.get('/:id/comms', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  await requireFundGp(c, fundId);
  const lpRaw = c.req.query('lp');
  const lpId = lpRaw === undefined || lpRaw === '' ? null : Number(lpRaw);
  if (lpId !== null && (!Number.isInteger(lpId) || lpId <= 0)) {
    return refuse(c, 400, { code: 'lp_invalid', message: 'lp must be an LP id.' });
  }
  try {
    return c.json({ ok: true, ...(await listCommunications(c.env, fundId, lpId)) });
  } catch (e) {
    return refuse(c, 503, {
      code: 'comms_log_unreadable',
      message: "This fund's comms log could not be read. Nothing here says nothing was sent; try again.",
      raw: e,
    });
  }
});

funds.post('/:id/comms', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'fund.write');
  const body = await c.req.json().catch(() => ({} as any));
  let input;
  try { input = parseCommInput(body); } catch (e) {
    if (e instanceof CommsInputError) return refuse(c, 400, { code: e.code, message: e.reason });
    throw e;
  }
  const id = await addCommunication(c.env, fundId, Number(user.id), input);
  if (id === null) return c.json({ error: 'LP or call line not found on this fund' }, 404);
  await auditFundAct(c.env, user, 'fund.write', { fund_id: fundId, write: 'comms', comm_id: id });
  return c.json({ ok: true, id, logged_by: Number(user.id) }, 201);
});

funds.post('/lps/:lpId/sign-lpa', async (c) => {
  // LP signs their LPA. Binding signature → enforce KYC. Limited-access
  // users (kyc !== 'approved') are blocked; admins still pass through.
  const user = await requireApprovedKyc(c);
  const lpId = parseInt(c.req.param('lpId'), 10);
  const lp = await LPs.getById(c.env, lpId);
  if (!lp) return c.json({ error: 'LP not found' }, 404);
  if (user.role !== 'admin' && lp.user_id !== user.id) {
    return c.json({ error: 'Not your LP record' }, 403);
  }
  const updated = await LPs.signLPA(c.env, lpId);
  if (!updated) return c.json({ error: 'Already signed or could not sign' }, 409);
  await logActivity(c.env, user.id, 'lpa_signed', {
    entityType: 'limited_partner', entityId: lpId, metadata: { fund_id: lp.fund_id },
  }).catch(() => {});
  return c.json({ ok: true, lp: updated });
});

// ---------- Capital calls: issue, preview, receipts, ledger (D371) ----------

/** A real calendar date written YYYY-MM-DD, or null. */
function isoDate(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

/** The amount a request names, in cents: `amount_cents`, or `amount` in dollars. */
function requestCents(body: { amount_cents?: unknown; amount?: unknown }): number | null {
  const cents = body.amount_cents != null
    ? Number(body.amount_cents)
    : Math.round(Number(body.amount ?? NaN) * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

const BAD_AMOUNT = {
  code: 'invalid_amount',
  message: 'A capital call needs an amount above zero, in whole cents.',
};

/**
 * Issue a call: the header, one line per billed LP and the notices, written
 * now rather than queued. The route used to enqueue `capital_call_notice` and
 * answer before anything existed, so the page a GP issued from could not show
 * the call it had just made. The job still exists — an LP's first call is
 * enqueued from `POST /:id/lps` — and runs the same `issueFundCall`.
 *
 * `due_date` is passed through and NEVER DEFAULTED (task 197): a deadline an LP
 * acts on is one the GP typed. It must be a real date when given.
 */
funds.post('/:id/capital-call', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'capital_call.issue');
  const body = await c.req.json<{
    amount_cents?: number; amount?: number; note?: string; purpose?: string; due_date?: string;
  }>().catch(() => ({} as any));
  const amountCents = requestCents(body);
  if (amountCents === null) return refuse(c, 400, BAD_AMOUNT);
  const rawDue = typeof body.due_date === 'string' ? body.due_date.trim() : '';
  const dueDate = rawDue ? isoDate(rawDue) : null;
  if (rawDue && !dueDate) {
    return refuse(c, 400, { code: 'invalid_due_date', message: 'The due date must be a real date, written YYYY-MM-DD.' });
  }
  const purposeRaw = String(body.purpose ?? body.note ?? '').trim();
  const purpose = purposeRaw ? purposeRaw.slice(0, 500) : null;

  const issued = await issueFundCall(c.env, {
    fundId, amountCents, callUid: crypto.randomUUID(), dueDate, purpose, issuedBy: Number(user.id),
  });
  // D708 decision 9: Fund I with no payable account. Nothing was written.
  if (issued.held) return refuse(c, 409, issued.held);
  // #11210: a line would pass what its LP has left to call. Nothing was written.
  if (issued.overCommitment) {
    const { code, message, lines } = issued.overCommitment;
    return refuse(c, 409, { code, message, extra: { lines } });
  }
  if (!issued.call) {
    return refuse(c, 409, {
      code: 'no_billable_lps',
      message: 'This fund has no committed or active LP with a commitment, so a call would bill nobody. Add an LP first.',
    });
  }
  await logActivity(c.env, Number(user.id), 'capital_call_issued', {
    entityType: 'fund', entityId: fundId,
    metadata: { call_number: issued.call.call_number, amount_cents: amountCents, lines: issued.written.length },
  }).catch(() => {});
  await auditFundAct(c.env, user, 'capital_call.issue', {
    fund_id: fundId, call_number: issued.call.call_number, amount_cents: amountCents, lines: issued.written.length,
  });
  return c.json({ ok: true, call: issued.call, lines_written: issued.written.length, due_date: dueDate }, 201);
});

/**
 * What a call of this amount would ask each LP for, before it is issued. The
 * same `splitCall` the issue runs, over the same billed LPs, so the preview
 * and the ledger cannot disagree about a line.
 */
funds.post('/:id/capital-calls/preview', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  await assertFundAct(c, gp, 'capital_call.preview');
  const body = await c.req.json<{ amount_cents?: number; amount?: number }>().catch(() => ({} as any));
  const amountCents = requestCents(body);
  if (amountCents === null) return refuse(c, 400, BAD_AMOUNT);
  const lps = (await c.env.DB.prepare(
    `SELECT lp.id, lp.commitment_amount, lp.user_id,
            COALESCE(u.name, lp.name) AS name, COALESCE(u.email, lp.email) AS email,
            u.kyc_status AS kyc_status
       FROM limited_partners lp
       LEFT JOIN users u ON u.id = lp.user_id
      WHERE lp.fund_id = ? AND lp.status IN ('committed', 'active')
      ORDER BY lp.id`,
  ).bind(fundId).all<any>()).results || [];
  const split = splitCall(amountCents, lps);
  // #11210: what each LP has left to call, and whether this amount passes it.
  const uncalled = await uncalledByLp(c.env, fundId);
  const over = overCommitment(split, uncalled);
  const byId = new Map(lps.map((lp: any) => [Number(lp.id), lp]));
  const next = await c.env.DB.prepare(
    `SELECT COALESCE(MAX(call_number), 0) + 1 AS n FROM fund_capital_calls WHERE fund_id = ?`,
  ).bind(fundId).first<{ n: number }>();
  const who = (id: number) => {
    const lp: any = byId.get(id) || {};
    return {
      lp_id: id, name: lp.name ?? null, email: lp.email ?? null, has_account: lp.user_id != null,
      kyc_status: lp.user_id != null ? (lp.kyc_status ?? null) : null,
    };
  };
  await auditFundAct(c.env, gp.user, 'capital_call.preview', { fund_id: fundId, amount_cents: amountCents });
  return c.json({
    ok: true,
    amount_cents: amountCents,
    next_call_number: Number(next?.n ?? 1),
    total_commitment_cents: split.totalCommitmentCents,
    residual_cents: split.residualCents,
    residual_lp_id: split.residualLpId,
    lines: split.lines.map((l) => ({
      ...who(l.lpId), commitment_cents: l.commitmentCents, share_cents: l.shareCents, residual: l.residual,
      uncalled_cents: uncalled.get(l.lpId) ?? 0,
    })),
    exceeds_commitment: over ? { code: over.code, message: over.message, lp_ids: over.lines.map((l) => l.lp_id) } : null,
    excluded: split.excluded.map((x) => ({ ...who(x.lpId), reason: x.reason })),
    payment_instructions: await previewInstructions(c.env, fundId),
  });
});

/**
 * D708: what the call's notice will print, masked, or why the call cannot
 * issue. Null for a fund that is not Fund I, which the registry does not pay.
 */
async function previewInstructions(env: Env, fundId: number) {
  if (await fundPayeeOf(env, fundId) !== 'fund') return null;
  const pay = await payInstructionsFor(env, 'fund', 'capital_contribution');
  return pay.ok
    ? { ok: true, instructions: pay.instructions, warning: pay.warning }
    : { ok: false, code: pay.code, message: pay.message };
}

/** Every call on the fund, each with its LP lines, and the fund's call totals. */
funds.get('/:id/capital-calls', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const { fund } = await requireFundGp(c, fundId);
  try {
    const ledger = await readFundCalls(c.env, fundId, todayUtc());
    // D6238: each call as corrected, with who withdrew it and when.
    const calls = applyAmendments(ledger.calls, await readCallAmendments(c.env, fundId));
    return c.json({ ok: true, fund: { id: fund.id, name: fund.name }, today: todayUtc(), ...ledger, calls });
  } catch (e) {
    return refuse(c, 503, {
      code: 'call_ledger_unreadable',
      message: "This fund's call ledger could not be read. Nothing here says the fund has no calls; try again.",
      raw: e,
    });
  }
});

/** A positive integer id from a path segment, written as one, or null. */
function pathId(raw: string | undefined): number | null {
  return raw && /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}

const CALL_NOT_FOUND = { code: 'call_not_found', message: 'That call is not on this fund.' };

/**
 * D6238: one call — its header as corrected (with every correction and the
 * withdrawal, each with who and when), its lines, the receipts and comms
 * recorded against them, and the notices Axal issued on its lines, read from
 * the one notice record (`legal_notices`, routes/fund_notices.ts) as
 * summaries. Receipts, comms and notices are each read apart, so one that
 * fails reads Unreadable while the rest shows.
 */
funds.get('/:id/capital-calls/:callId', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const { fund } = await requireFundGp(c, fundId);
  const callId = pathId(c.req.param('callId'));
  if (callId === null) return refuse(c, 404, CALL_NOT_FOUND);
  let read;
  try {
    read = await readFundCall(c.env, fundId, callId, todayUtc());
  } catch (e) {
    return refuse(c, 503, {
      code: 'call_unreadable',
      message: 'This call could not be read. Nothing here says it has no lines; try again.',
      raw: e,
    });
  }
  if (!read) return refuse(c, 404, CALL_NOT_FOUND);
  let notices: { status: 'ready'; rows: any[] } | { status: 'unreadable'; rows: null };
  try {
    notices = { status: 'ready', rows: await callNoticeSummaries(c.env, fundId, callId) };
  } catch {
    notices = { status: 'unreadable', rows: null };
  }
  // D9017: the call's bank reversals in full, open ones first, so the GP can
  // resolve one, and each line's `bank_reversed` ({ detected_at, resolved_at }
  // or null). Read apart like the rest: unreadable, the lines carry no field
  // rather than a null that would say the bank reversed nothing.
  let bankReversals: { status: 'ready'; rows: BankReversalRow[] } | { status: 'unreadable'; rows: null };
  try {
    bankReversals = { status: 'ready', rows: await reversalsForLines(c.env, read.call.lines.map((l: any) => Number(l.id))) };
  } catch {
    bankReversals = { status: 'unreadable', rows: null };
  }
  const rows = bankReversals.rows;
  const call = rows ? { ...read.call, lines: read.call.lines.map((l: any) => ({ ...l, bank_reversed: lineBankReversed(rows, Number(l.id)) })) } : read.call;
  return c.json({ ok: true, fund: { id: fund.id, name: fund.name }, today: todayUtc(), ...read, call, bank_reversals: bankReversals, notices });
});

const REVERSAL_NOT_FOUND = { code: 'bank_reversal_not_found', message: 'That bank reversal is not on this fund.' };

/**
 * D9017: resolve a bank reversal on one of this fund's call lines, `{ note }`
 * (10 to 1,000 characters: what the GP or the Admin found and did). The GP of
 * record or an Admin; a support session is refused (`capital_call.bank_reversal`).
 * Who, when and the note are written on the reversal, which keeps them; the
 * receipt, the line, paid-in and deployed capital are not touched (D8534 b).
 */
funds.post('/:id/capital-calls/bank-reversals/:uid/resolve', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'capital_call.bank_reversal');
  const uid = c.req.param('uid');
  if (!/^[0-9a-f-]{8,64}$/i.test(uid)) return refuse(c, 404, REVERSAL_NOT_FOUND);
  const body = await readJsonObject(c, { allowEmpty: true });
  if (body instanceof Response) return body;
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (note.length < 10 || note.length > 1000) {
    return refuse(c, 400, {
      code: 'note_required',
      message: 'Say what you found and what was done, in 10 to 1,000 characters. The note is kept with your name.',
    });
  }
  const out = await resolveReversal(c.env, { fundId, uid, userId: Number(user.id), note });
  if (out.kind === 'not_found') return refuse(c, 404, REVERSAL_NOT_FOUND);
  if (out.kind === 'already_resolved') {
    return refuse(c, 409, {
      code: 'bank_reversal_resolved',
      message: 'This bank reversal is already resolved; its resolution is kept as it was recorded.',
      extra: { bank_reversal: out.reversal },
    });
  }
  // No note text in the audit row (decision 4: no bank or free text there).
  await auditFundAct(c.env, user, 'capital_call.bank_reversal', {
    fund_id: fundId, line_id: out.reversal.capital_call_id, reversal_uid: uid,
  });
  return c.json({ ok: true, bank_reversal: out.reversal });
});

/** The refusal for an amendment that did not happen. */
function amendRefusal(c: any, out: AmendOutcome) {
  switch (out.kind) {
    case 'not_found': return refuse(c, 404, CALL_NOT_FOUND);
    case 'withdrawn': return refuse(c, 409, { code: 'call_withdrawn', message: 'This call was withdrawn, so it cannot be corrected or withdrawn again.' });
    case 'no_change': return refuse(c, 409, { code: 'no_change', message: 'That is what the call already says, so nothing was recorded.' });
    case 'before_issue': return refuse(c, 400, {
      code: 'due_before_issue', message: 'The due date cannot be before the day the call was issued.', extra: { issued_on: out.issuedOn },
    });
    case 'has_receipts': return refuse(c, 409, {
      code: 'call_has_receipts',
      message: 'A receipt is recorded on this call, so it cannot be withdrawn. Correct its due date or purpose instead.',
    });
    case 'carries_fee': return refuse(c, 409, {
      code: 'call_carries_fee',
      message: 'A management-fee line is linked to this call, so it cannot be withdrawn.',
    });
    default: return null;
  }
}

/** A short reason from a request body, or null. */
function amendReason(body: any): string | null {
  const s = typeof body?.reason === 'string' ? body.reason.trim() : '';
  return s ? s.slice(0, 500) : null;
}

/**
 * D6238: correct an issued call's due date or purpose, `{ field, value,
 * reason? }`. The header stays as issued (migration 312 seals it); the
 * correction is its own append-only row, with who and when. A due date moves
 * onto the call's lines too. Notices already issued keep what they said.
 */
funds.post('/:id/capital-calls/:callId/correct', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'capital_call.correct');
  const callId = pathId(c.req.param('callId'));
  if (callId === null) return refuse(c, 404, CALL_NOT_FOUND);
  const body = await c.req.json<{ field?: string; value?: string; reason?: string }>().catch(() => ({} as any));
  const field = body.field === 'due_date' || body.field === 'purpose' ? body.field : null;
  if (!field) return refuse(c, 400, { code: 'invalid_field', message: 'A correction changes the due_date or the purpose.' });
  let value: string;
  if (field === 'due_date') {
    const due = isoDate(body.value);
    if (!due) return refuse(c, 400, { code: 'invalid_due_date', message: 'The due date must be a real date, written YYYY-MM-DD.' });
    value = due;
  } else {
    const raw = typeof body.value === 'string' ? body.value.trim() : '';
    if (!raw || raw.length > 500) {
      return refuse(c, 400, { code: 'invalid_purpose', message: 'The purpose is between 1 and 500 characters.' });
    }
    value = raw;
  }
  const reason = amendReason(body);
  const out = await correctFundCall(c.env, { fundId, callId, field, value, reason, recordedBy: Number(user.id) });
  if (out.kind !== 'recorded') return amendRefusal(c, out)!;
  await logActivity(c.env, Number(user.id), 'capital_call_corrected', {
    entityType: 'fund_capital_call', entityId: callId, metadata: { fund_id: fundId, field },
  }).catch(() => {});
  // No purpose or reason text in the audit row: the field and the call are enough to find it.
  await auditFundAct(c.env, user, 'capital_call.correct', { fund_id: fundId, call_id: callId, field });
  return c.json({ ok: true, amendment: out.amendment }, 201);
});

/**
 * D6238: withdraw a call that nothing has been paid against, `{ reason? }`.
 * Refused once a receipt is recorded on any line, a line is paid, or a
 * management-fee line is linked to one. Notices already issued are not
 * recalled: the call page says so before the GP confirms.
 */
funds.post('/:id/capital-calls/:callId/withdraw', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'capital_call.withdraw');
  const callId = pathId(c.req.param('callId'));
  if (callId === null) return refuse(c, 404, CALL_NOT_FOUND);
  const body = await c.req.json<{ reason?: string }>().catch(() => ({} as any));
  const out = await withdrawFundCall(c.env, { fundId, callId, reason: amendReason(body), recordedBy: Number(user.id) });
  if (out.kind !== 'recorded') return amendRefusal(c, out)!;
  await logActivity(c.env, Number(user.id), 'capital_call_withdrawn', {
    entityType: 'fund_capital_call', entityId: callId, metadata: { fund_id: fundId },
  }).catch(() => {});
  await auditFundAct(c.env, user, 'capital_call.withdraw', { fund_id: fundId, call_id: callId });
  return c.json({ ok: true, amendment: out.amendment }, 201);
});

/**
 * The fund's capital ledger — calls issued and receipts recorded, newest
 * first. `?lp=<id>` narrows it to one LP's history, and that LP must be on
 * this fund.
 */
funds.get('/:id/ledger', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  await requireFundGp(c, fundId);
  const lpRaw = c.req.query('lp');
  let lpId: number | null = null;
  if (lpRaw != null && lpRaw !== '') {
    lpId = /^\d+$/.test(lpRaw) ? Number(lpRaw) : NaN;
    const onFund = Number.isSafeInteger(lpId) && await c.env.DB.prepare(
      `SELECT 1 AS yes FROM limited_partners WHERE id = ? AND fund_id = ?`,
    ).bind(lpId, fundId).first();
    if (!onFund) return refuse(c, 404, { code: 'lp_not_on_fund', message: 'That LP is not on this fund.' });
  }
  try {
    const ledger = await readFundLedger(c.env, fundId, lpId);
    return c.json({ ok: true, lp_id: lpId, ...ledger });
  } catch (e) {
    return refuse(c, 503, {
      code: 'ledger_unreadable',
      message: "This fund's ledger could not be read. Nothing here says no money has moved; try again.",
      raw: e,
    });
  }
});

/**
 * D708 decision 11: the LP's own wire details for one open line on Fund I —
 * the full account number, the reference to quote and the warning. The
 * reveal is recorded before the number is decrypted, and a support session
 * never sees it. Another LP's line, a line on another fund, or a fund that is
 * not Fund I is the same 404 as a line that does not exist.
 */
funds.get('/:id/capital-calls/lines/:lineId/pay-instructions', async (c) => {
  c.header('Cache-Control', 'no-store');
  const user = await requireAuth(c);
  if ((await selectJwt(c))?.payload.impersonated_by) {
    return refuse(c, 403, {
      code: 'support_session_refused',
      message: 'A support session cannot see payment instructions. The LP opens them from their own account.',
    });
  }
  const fundId = parseInt(c.req.param('id'), 10);
  const lineId = parseInt(c.req.param('lineId'), 10);
  const notFound = () => refuse(c, 404, { code: 'call_line_not_found', message: 'That call line is not one of yours on this fund.' });
  if (!Number.isSafeInteger(fundId) || fundId <= 0 || !Number.isSafeInteger(lineId) || lineId <= 0) return notFound();
  const scope = lpSelfScope(user as any);
  const mine = await c.env.DB.prepare(
    `SELECT cc.id FROM capital_calls cc
       JOIN limited_partners lp ON lp.id = cc.limited_partner_id
      WHERE cc.id = ? AND ${scope.sql}`,
  ).bind(lineId, ...scope.binds).first();
  if (!mine) return notFound();
  const line = await readLine(c.env, lineId);
  if (!line || Number(line.fund_id) !== fundId || await fundPayeeOf(c.env, fundId) !== 'fund') return notFound();
  if (line.status === 'paid' || line.outstanding_cents <= 0) {
    return refuse(c, 409, { code: 'line_already_paid', message: 'This line is paid in full, so there is nothing to wire.' });
  }
  const pay = await revealPayInstructions(c.env, 'fund', 'capital_contribution', {
    actorUserId: Number(user.id), context: 'capital_call_line', contextRef: String(lineId),
  });
  if (!pay.ok) return refuse(c, 409, { code: pay.code, message: pay.message });
  return c.json({
    ok: true,
    line_id: lineId,
    outstanding_cents: line.outstanding_cents,
    instructions: pay.instructions,
    reference: capitalCallReference(fundId, Number(line.limited_partner_id), lineId),
    warning: pay.warning,
  });
});

/**
 * The GP records a wire against one LP's line: how much, the date it landed,
 * its reference. Append-only (migration 312); the line is paid once its
 * receipts reach what it owes. The line must be on this fund — a line id from
 * another fund is the same 404 as one that does not exist.
 */
funds.post('/:id/capital-calls/lines/:lineId/receipts', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const lineId = parseInt(c.req.param('lineId'), 10);
  const gp = await requireFundGp(c, fundId);
  const { user } = gp;
  await assertFundAct(c, gp, 'capital_call.receipt');
  const notFound = () => refuse(c, 404, { code: 'call_line_not_found', message: 'That call line is not on this fund.' });
  if (!Number.isSafeInteger(lineId) || lineId <= 0) return notFound();
  const line = await readLine(c.env, lineId);
  if (!line || Number(line.fund_id) !== fundId) return notFound();
  if (line.status === 'withdrawn') {
    return refuse(c, 409, { code: 'call_withdrawn', message: 'This line belongs to a withdrawn call, so nothing is owed on it.' });
  }

  const body = await c.req.json<{ amount_cents?: number; received_on?: string; reference?: string }>()
    .catch(() => ({} as any));
  const cents = Number(body.amount_cents);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return refuse(c, 400, { code: 'invalid_amount', message: 'A receipt is an amount above zero, in whole cents.' });
  }
  const receivedOn = isoDate(body.received_on);
  const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  if (!receivedOn || receivedOn > latest) {
    return refuse(c, 400, {
      code: 'invalid_received_on',
      message: 'The date the wire landed must be a real date, written YYYY-MM-DD, and not in the future.',
    });
  }
  const reference = String(body.reference ?? '').trim().slice(0, 120) || null;

  const outcome = await recordReceipt(c.env, {
    lineId, amount: cents, receivedOn, reference, source: 'receipt', recordedBy: Number(user.id),
  });
  if (outcome.kind === 'not_found') return notFound();
  if (outcome.kind === 'already_paid') {
    return refuse(c, 409, { code: 'line_already_paid', message: 'This line is already paid in full; nothing was recorded.' });
  }
  if (outcome.kind === 'exceeds_outstanding') {
    return refuse(c, 409, {
      code: 'receipt_exceeds_outstanding',
      message: 'That is more than this line still owes, so nothing was recorded. Record the amount outstanding, or less.',
      extra: { outstanding_cents: outcome.outstandingCents },
    });
  }
  await logActivity(c.env, Number(user.id), 'capital_call_receipt_recorded', {
    entityType: 'capital_call', entityId: lineId,
    metadata: { fund_id: fundId, amount_cents: cents, received_on: receivedOn, paid: outcome.paid },
  }).catch(() => {});
  // No reference: bank text never enters the audit row.
  await auditFundAct(c.env, user, 'capital_call.receipt', {
    fund_id: fundId, line_id: lineId, amount_cents: cents, received_on: receivedOn, paid: outcome.paid,
  });
  return c.json({ ok: true, receipt: outcome.receipt, line: outcome.line, paid: outcome.paid }, 201);
});

// ---------- Distributions ----------
funds.post('/distributions/execute', async (c) => {
  // Money movement: this fans cash out to a fund's LPs. The fund's own GP may
  // run it for their own fund; nobody may run it for anyone else's.
  //
  // fund_id arrives in the BODY, so the body is read before the gate — the
  // gate cannot know which fund is targeted until it has been. That ordering
  // is load-bearing: gating first and reading second would authorise against
  // a fund id nobody had supplied yet.
  //
  // fund_id stays REQUIRED for the original reason too: the worker refuses to
  // fan out across funds.
  //
  // D9757 (#9757): the Authenticate step and a safe retry. A GP of record who
  // is not an admin passes `assertFundAct` only with a fresh step-up
  // (`GP_STEP_UP_ACTS`), and must send `idempotency_key`; the execution, its
  // liquidity event and its job are one batch (`recordExecution`), so a retry
  // with the same key answers the first receipt and writes nothing.
  const body = await c.req.json<{
    fund_id: number;
    liquidity_event_id?: number;
    proceeds_cents: number;
    subsidiary_id?: number;
    idempotency_key?: string;
  }>();
  if (!body?.proceeds_cents || body.proceeds_cents <= 0) {
    return c.json({ error: 'proceeds_cents must be > 0' }, 400);
  }
  if (!body?.fund_id) {
    return c.json({ error: 'fund_id required (target a specific fund)' }, 400);
  }
  const gp = await requireFundGp(c, Number(body.fund_id));
  const { user } = gp;
  // D714: a Super Admin act, still asserted after the body read for the reason above.
  // D9757: a non-admin GP of record is asked for a fresh step-up here.
  await assertFundAct(c, gp, 'distribution.execute');
  const fundId = Number(gp.fund.id);
  const proceeds = Number(body.proceeds_cents);
  if (!Number.isSafeInteger(proceeds)) {
    return refuse(c, 400, { code: 'invalid_amount', message: 'A distribution needs proceeds above zero, in whole cents.' });
  }
  const optionalId = (v: unknown): number | null | false => {
    if (v === undefined || v === null || v === '' || v === 0) return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : false;
  };
  const eventId = optionalId(body.liquidity_event_id);
  const subsidiaryId = optionalId(body.subsidiary_id);
  if (eventId === false || subsidiaryId === false) {
    return refuse(c, 400, { code: 'invalid_reference', message: 'A liquidity event or subsidiary is named by its id, a whole number above zero.' });
  }
  const rawKey = body.idempotency_key;
  const key = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
  if (rawKey !== undefined && rawKey !== null && (key === null || !IDEMPOTENCY_KEY_RE.test(key))) {
    return refuse(c, 400, { code: 'invalid_idempotency_key', message: 'The confirmation key must be 16 to 128 letters, digits, hyphens or underscores.' });
  }
  // D9854 (#9854, owner answer A): with no liquidity event named, the Worker
  // writes a placeholder event per request, so two keyless requests would be
  // two events and every LP would be paid twice. The key is then required from
  // every caller, admins included; with a named event, the per-LP guard in
  // `recordDistributionEvent` folds a repeat, and only a GP of record needs it.
  if (!key && (!gp.viaAdmin || eventId === null)) {
    return refuse(c, 400, { code: 'idempotency_key_required', message: 'Confirm the distribution again: the request carried no confirmation key, so nothing was recorded.' });
  }

  const outcome = await recordExecution(c.env, {
    fundId, proceedsCents: proceeds, liquidityEventId: eventId, subsidiaryId,
    actorId: Number(user.id), idempotencyKey: key,
  }, () => refuseNewEvent(c.env, { fundId, carriedInterest: gp.fund?.carried_interest, liquidityEventId: eventId, proceedsCents: proceeds }));
  // D10900: what the job would refuse is refused before an execution is recorded.
  if (outcome.kind === 'refused') return refuse(c, 409, outcome.refusal);
  if (outcome.kind === 'key_reused') {
    return refuse(c, 409, {
      code: 'idempotency_key_reused',
      message: 'That confirmation key was already used for a different distribution, so nothing was recorded. Start a new confirmation.',
    });
  }
  const receipt = receiptOf(outcome.row);
  const job = receipt.job_id == null ? null
    : await c.env.DB.prepare(`SELECT * FROM queue_jobs WHERE id = ?`).bind(receipt.job_id).first();
  if (outcome.kind === 'recorded') {
    await logActivity(c.env, user.id, 'distribution_triggered', {
      entityType: 'fund', entityId: fundId,
      metadata: { proceeds_cents: proceeds, liquidity_event_id: receipt.liquidity_event_id, execution_uid: receipt.uid },
    }).catch(() => {});
    await auditFundAct(c.env, user, 'distribution.execute', {
      fund_id: fundId, proceeds_cents: proceeds, liquidity_event_id: receipt.liquidity_event_id, execution_uid: receipt.uid,
    });
  }
  return c.json({
    ok: true, enqueued_job: job, liquidity_event_id: receipt.liquidity_event_id,
    receipt, replayed: outcome.kind === 'replay',
  });
});

/**
 * D714 decision 3 — what Execute would write, before anyone presses it: the
 * basis returned, the profit, the carry withheld and the rate it used (and
 * whether that rate is the job's 0.20 default), each LP's line, and the cents
 * no line received. The same `splitDistribution` the `returns_distribution`
 * job runs, over the same LPs, so the two cannot disagree. Nothing is written.
 */
funds.post('/:id/distributions/preview', async (c) => {
  const fundId = parseInt(c.req.param('id'), 10);
  const gp = await requireFundGp(c, fundId);
  await assertFundAct(c, gp, 'distribution.preview');
  const body = await c.req.json<{ proceeds_cents?: number }>().catch(() => ({} as any));
  const proceeds = Number(body?.proceeds_cents);
  if (!Number.isSafeInteger(proceeds) || proceeds <= 0) {
    return refuse(c, 400, { code: 'invalid_amount', message: 'A distribution needs proceeds above zero, in whole cents.' });
  }
  // D10900: the split continues from the fund's running records. When they
  // cannot answer, the preview says why instead of showing a figure.
  const { lps, records, rebuilt, refusal } = await fundPosition(c.env, fundId, gp.fund?.carried_interest);
  if (refusal) return refuse(c, 409, refusal);
  const split = splitDistribution(proceeds, gp.fund?.carried_interest, lps, records);
  await auditFundAct(c.env, gp.user, 'distribution.preview', { fund_id: fundId, proceeds_cents: proceeds });
  return c.json({ ok: true, fund_id: fundId, ...split,
    // Earlier events this split continues from that Execute would record, rebuilt from their lines.
    rebuilt_events: rebuilt.map(({ entries: _entries, ...event }) => event),
    lines: split.lines.map((line) => ({ ...line, lp_name: lps.find((lp) => Number(lp.id) === line.lp_id)?.lp_name ?? null })),
  });
});

funds.post('/distributions/:id/mark-paid', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  // Only one caller moves the row from pending to paid: the UPDATE is conditional on
  // `status = 'pending'`, so a concurrent caller gets 409.
  const row = await c.env.DB.prepare(
    // fund_id joins the projection so ownership can be resolved: the path
    // parameter here identifies a DISTRIBUTION, not a fund, and marking one
    // paid credits an LP — so the gate has to run against the fund the row
    // actually belongs to, never against an id the caller supplied.
    `SELECT id, lp_id, amount_cents, status, fund_id FROM fund_distributions WHERE id = ?`
  ).bind(id).first<{ id: number; lp_id: number; amount_cents: number; status: string }>();
  if (!row) return c.json({ error: 'not found' }, 404);
  // Gate BEFORE the status check, so 'already settled' cannot confirm the
  // existence of another GP's distribution.
  const gp = await requireFundGp(c, Number((row as any).fund_id));
  await assertFundAct(c, gp, 'distribution.mark_paid');
  if (row.status !== 'pending') return c.json({ error: 'already settled' }, 409);

  // D8534 (owner answer, 2026-11-25): one conditional write. A second statement here once credited
  // `limited_partners.returns`, but it was gated on the row still being pending after this UPDATE had made it paid,
  // so it never fired; making it fire would count the payout twice, because DPI and TVPI already add paid
  // distributions to `returns`. The paid row is the record of the payout.
  const updRes = await c.env.DB.prepare(
    `UPDATE fund_distributions
        SET status = 'paid', distributed_at = datetime('now')
      WHERE id = ? AND status = 'pending'`
  ).bind(id).run();
  const changed = (updRes as any)?.meta?.changes ?? 0;
  if (!changed) return c.json({ error: 'lost race; already settled' }, 409);
  // D714 decision 4: mark-paid had no activity row, for any caller.
  const fundOfRow = Number((row as any).fund_id);
  await recordFundActivity(c.env, Number(gp.user.id), 'distribution_marked_paid', 'fund_distribution', id,
    { fund_id: fundOfRow, lp_id: row.lp_id, amount_cents: row.amount_cents });
  await auditFundAct(c.env, gp.user, 'distribution.mark_paid', {
    fund_id: fundOfRow, distribution_id: id, lp_id: row.lp_id, amount_cents: row.amount_cents,
  });
  return c.json({
    ok: true,
    distribution: { ...row, status: 'paid' },
  });
});

export default funds;
