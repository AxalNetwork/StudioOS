/**
 * D10451 (#10451) — FIRST USEFUL OUTPUT AND CONTINUED USE, BY CREATION-WEEK COHORT, AS COUNTS ONLY.
 *
 * The pricing kit (`documentation/product/FOUNDER_PRICING_RESEARCH_4656.md` §5) states its pilot thresholds on two
 * milestones no read counted: a first useful output within seven days of sign-up, and a repeat of it in days 31–60
 * after the first payment. This is that read, shaped like `activationFunnel.ts`: accounts grouped by the UTC Monday
 * week of `users.created_at`, each source its own read, and a pure fold the tests drive with invented rows. No route
 * or page calls it yet; serving it waits on the owner (#4656).
 *
 * THE OUTPUT IS A CLOSED LIST (`OUTPUT_KINDS`). Each kind names one store, its account column, its timestamp and the
 * predicate that tells a finished, persisted output from a draft. Its SQL is a constant written out here, so nothing
 * a caller sends reaches a query; an unknown kind is refused, never read as zero. Which kind stands for which founder
 * segment is the owner's choice under #4656.
 *
 *   deck_export         a `deck_exports` row (migration 537): one exported file of a deck, written only by
 *                       `routes/deck_exports.ts` once the file exists. The deck being edited is the draft and is not
 *                       in this table. Account `created_by`, time `created_at`.
 *   recorded_interview  an `interview_sessions` row (migration 438) of kind `interview` that has been stopped: status
 *                       past `draft` / `recording` / `paused` with a `stopped_at`, and consent not withdrawn. Account
 *                       `created_by_user_id`, time `stopped_at`, the moment the recording became an output.
 *
 * FIRST USEFUL OUTPUT: an account with at least one qualifying output in [created, created + 7 days), measured per
 * account. Denominator: every account created in the week.
 *
 * FIRST PAYMENT: the earliest `financial_events` row of kind `charge` (one row per captured charge; the invoice and
 * the PaymentIntent describe the same money and are not read, so nothing is counted twice) with `gross_cents > 0`,
 * an attributed `user_id`, not test mode (`livemode` 0) and not `excluded` by reconciliation. A charge whose refunds
 * (kind `refund`, same `charge_ref`) add up to its whole amount is not a payment; nor is one whose disputes withdrew
 * its whole amount and did not reinstate it (created minus won). A partly refunded charge is still a payment.
 * Complimentary or trial access writes no charge, so it never makes a payer; no record marks complimentary access
 * as such, so it is not counted apart (`complimentary` says so) rather than guessed.
 *
 * CONTINUED USE: among accounts with a first payment at or before the cutoff, those with a qualifying output in
 * [first payment + 30 days, first payment + 60 days), i.e. days 31 to 60. Denominator: every such payer, with or
 * without a repeat.
 *
 * MATURITY: the 7-day figure is `null`, `first_output_window_open: true`, until the cohort week's last possible
 * account has passed day 7 (week start + 14 days ≤ cutoff). The days 31–60 figure is `null` until every payer in the
 * cohort has passed day 60. The cutoff is an argument, so the tests are deterministic.
 *
 * FAILURE: the accounts read failing fails the whole read. The output store or the ledger failing costs only the
 * figures that need it, with `{ available: false, unreadable: true, reason }`: never 0, never a rate.
 *
 * WHAT LEAVES: week labels, counts, nulls and reasons. No account id, email, name or output content, and no read of
 * the browser funnel or its anonymous ids: this is the account population, never joined to browsers.
 */
import type { Env } from '../types';
import { weekAxis } from './activeAccounts';
import { cohortWeekOf } from './activationFunnel';

const DAY_MS = 86_400_000;

/** How many creation weeks the read covers by default: enough for a cohort to pass day 60 after a first-month payment. */
export const FIRST_OUTPUT_WEEKS = 16;

type OutputKind = { label: string; store: string; sql: string };

/**
 * The closed list. Each `sql` takes (from, to) — the creation-week window — and answers one row per qualifying
 * output of an account created in it: `account_id`, `at`. Constants only; no caller text is spliced in.
 */
export const OUTPUT_KINDS: Readonly<Record<string, OutputKind>> = Object.freeze({
  deck_export: {
    label: 'An exported deck',
    store: 'deck_exports',
    sql: `SELECT o.created_by AS account_id, o.created_at AS at
            FROM deck_exports o JOIN users u ON u.id = o.created_by
           WHERE datetime(u.created_at) >= datetime(?) AND datetime(u.created_at) < datetime(?)`,
  },
  recorded_interview: {
    label: 'A recorded interview',
    store: 'interview_sessions',
    sql: `SELECT o.created_by_user_id AS account_id, o.stopped_at AS at
            FROM interview_sessions o JOIN users u ON u.id = o.created_by_user_id
           WHERE datetime(u.created_at) >= datetime(?) AND datetime(u.created_at) < datetime(?)
             AND o.kind = 'interview'
             AND o.status NOT IN ('draft', 'recording', 'paused')
             AND o.stopped_at IS NOT NULL
             AND o.consent_withdrawn_at IS NULL`,
  },
});

export type OutputKindId = keyof typeof OUTPUT_KINDS;

/** The first qualifying charge per account created in the window, after refunds and lost disputes. */
const FIRST_PAYMENT_SQL = `
  SELECT c.user_id AS account_id, MIN(c.occurred_at) AS at
    FROM financial_events c JOIN users u ON u.id = c.user_id
   WHERE datetime(u.created_at) >= datetime(?) AND datetime(u.created_at) < datetime(?)
     AND c.kind = 'charge' AND c.gross_cents > 0 AND c.occurred_at IS NOT NULL
     AND COALESCE(c.livemode, 1) <> 0
     AND c.reconciliation_state <> 'excluded'
     AND c.charge_ref IS NOT NULL
     AND COALESCE((SELECT SUM(r.refund_cents) FROM financial_events r
                    WHERE r.kind = 'refund' AND r.charge_ref = c.charge_ref), 0) < c.gross_cents
     AND COALESCE((SELECT SUM(COALESCE(d.refund_cents, 0)) - SUM(COALESCE(d.gross_cents, 0)) FROM financial_events d
                    WHERE d.kind = 'dispute' AND d.charge_ref = c.charge_ref), 0) < c.gross_cents
   GROUP BY c.user_id`;

export type StepState = { available: true } | { available: false; unreadable: true; reason: string };

export type FirstOutputCohortRow = {
  /** The Monday the creation week starts, `YYYY-MM-DD`. */
  week: string;
  created: number;
  /** Accounts with a qualifying output within 7 days; `null` while the window is open or the store is unreadable. */
  first_output_7d: number | null;
  first_output_window_open: boolean;
  /** Accounts with a first payment at or before the cutoff; `null` when the ledger is unreadable. */
  payers: number | null;
  /** Payers with a qualifying output in days 31–60 after it; `null` while open or when either source is unreadable. */
  continued_use_31_60: number | null;
  continued_use_window_open: boolean;
};

export type FirstOutputCohortRead =
  | {
    available: true;
    kind: OutputKindId;
    cutoff: string;
    cohorts: FirstOutputCohortRow[];
    steps: { outputs: StepState; payments: StepState };
    complimentary: { recorded: false; reason: string };
  }
  | { available: false; unreadable: true; reason: string };

/** `YYYY-MM-DD HH:MM:SS` (SQLite) or ISO with `Z` → epoch ms; NaN when unreadable. Pure. */
export function msOf(t: unknown): number {
  if (t === null || t === undefined) return NaN;
  const s = String(t).trim().replace(' ', 'T');
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.slice(0, 19)}Z`);
}

type Account = { id: number; created_at: string };
type Stamp = { account_id: number; at: string };

/** Fold the rows into cohort counts. Pure; nothing per account survives it. */
export function foldFirstOutput(
  weeks: string[],
  accounts: Account[],
  outputs: Stamp[] | null,
  payments: Stamp[] | null,
  cutoffMs: number,
): FirstOutputCohortRow[] {
  const outputsBy = new Map<number, number[]>();
  for (const o of outputs || []) {
    const t = msOf(o.at);
    if (!Number.isFinite(t) || t > cutoffMs) continue;
    const id = Number(o.account_id);
    (outputsBy.get(id) || outputsBy.set(id, []).get(id)!).push(t);
  }
  const paidAt = new Map<number, number>();
  for (const p of payments || []) {
    const t = msOf(p.at);
    if (Number.isFinite(t) && t <= cutoffMs) paidAt.set(Number(p.account_id), t);
  }
  const has = (id: number, from: number, to: number) => (outputsBy.get(id) || []).some((t) => t >= from && t < to);

  type Acc = FirstOutputCohortRow & { lastPaid: number };
  const by = new Map<string, Acc>(weeks.map((w) => {
    const open = Date.parse(`${w}T00:00:00Z`) + 14 * DAY_MS > cutoffMs;
    return [w, {
      week: w, created: 0,
      first_output_7d: outputs && !open ? 0 : null, first_output_window_open: open,
      payers: payments ? 0 : null,
      continued_use_31_60: outputs && payments ? 0 : null, continued_use_window_open: false,
      lastPaid: -Infinity,
    }];
  }));
  for (const a of accounts) {
    const w = cohortWeekOf(a.created_at, weeks);
    const c = w ? by.get(w) : undefined;
    if (!c) continue;
    const id = Number(a.id);
    const created = msOf(a.created_at);
    c.created += 1;
    if (c.first_output_7d !== null && has(id, created, created + 7 * DAY_MS)) c.first_output_7d += 1;
    const paid = paidAt.get(id);
    if (paid === undefined || c.payers === null) continue;
    c.payers += 1;
    c.lastPaid = Math.max(c.lastPaid, paid);
    if (c.continued_use_31_60 !== null && has(id, paid + 30 * DAY_MS, paid + 60 * DAY_MS)) c.continued_use_31_60 += 1;
  }
  return weeks.map((w) => {
    const { lastPaid, ...c } = by.get(w)!;
    const open = lastPaid > -Infinity && lastPaid + 60 * DAY_MS > cutoffMs;
    return { ...c, continued_use_window_open: open, continued_use_31_60: open ? null : c.continued_use_31_60 };
  });
}

const why = (what: string, e: unknown) => `${what} could not be read: ${(e as Error)?.message || 'unknown'}.`;

/**
 * This database's cohorts for one output kind, as of `cutoff` (epoch ms). Never throws for a read: a failed source
 * is a stated state. Throws only for an output kind that is not on the closed list.
 */
export async function firstOutputCohort(
  env: Env, kind: string, cutoffMs: number = Date.now(), weeks: number = FIRST_OUTPUT_WEEKS,
): Promise<FirstOutputCohortRead> {
  if (!Object.prototype.hasOwnProperty.call(OUTPUT_KINDS, kind)) {
    throw new RangeError(`unknown output kind: ${JSON.stringify(kind)}; one of ${Object.keys(OUTPUT_KINDS).join(', ')}`);
  }
  const spec = OUTPUT_KINDS[kind];
  const axis = weekAxis(new Date(cutoffMs).toISOString(), weeks);

  let accounts: Account[];
  try {
    const q = await env.DB.prepare(
      `SELECT u.id, u.created_at FROM users u
        WHERE datetime(u.created_at) >= datetime(?) AND datetime(u.created_at) < datetime(?)`,
    ).bind(axis.from, axis.to).all<Account>();
    accounts = q.results || [];
  } catch (e) {
    return { available: false, unreadable: true, reason: why('The accounts', e) };
  }

  let outputs: Stamp[] | null = null;
  let outputsState: StepState = { available: true };
  try {
    outputs = (await env.DB.prepare(spec.sql).bind(axis.from, axis.to).all<Stamp>()).results || [];
  } catch (e) {
    outputsState = { available: false, unreadable: true, reason: why(`${spec.label} (${spec.store})`, e) };
  }

  let payments: Stamp[] | null = null;
  let paymentsState: StepState = { available: true };
  try {
    payments = (await env.DB.prepare(FIRST_PAYMENT_SQL).bind(axis.from, axis.to).all<Stamp>()).results || [];
  } catch (e) {
    paymentsState = { available: false, unreadable: true, reason: why('The payment ledger (financial_events)', e) };
  }

  return {
    available: true,
    kind: kind as OutputKindId,
    cutoff: new Date(cutoffMs).toISOString(),
    cohorts: foldFirstOutput(axis.weeks, accounts, outputs, payments, cutoffMs),
    steps: { outputs: outputsState, payments: paymentsState },
    complimentary: {
      recorded: false,
      reason: 'No record marks complimentary access; it writes no charge, so it is never counted as a payer.',
    },
  };
}
