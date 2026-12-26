/**
 * D9747 (#9747) — is a branch's quarter whole? Only HQ knows which sales it has not delivered, so the branch asks
 * (`forwardedSales`) before it calls a quarter complete. No answer is not a yes.
 *
 * Apart from `billingForward.ts` on purpose: `rpc/branchOps.ts` reads this, the fund modules reach `branchOps.ts`, and
 * no fund module may reach Stripe code (D707). So this file imports neither the forwarder nor the ledger's writer.
 */
import type { Env } from '../types';
import { authenticateBranch } from '../rpc/hqOps';
import { branchOf } from '../util/branch';
import { withDeadline } from '../util/deadline';
import { BRANCH_DEADLINE_MS } from './branches';

/**
 * HQ's answer to a branch about one quarter: how many of its customers' live subscription invoices the branch does not
 * hold (queued, refused, or never queued), and whether HQ's own ledger covers the quarter. Counts only.
 */
export async function forwardedSales(env: Env, callerCode: string, secret: string, start: string, end: string): Promise<{ covered: boolean; missing: number }> {
  const who = await authenticateBranch(env, callerCode, secret);
  if (![start, end].every((d) => /^\d{4}-(01|04|07|10)-01$/.test(String(d))) || start >= end) throw new Error('rpc: forwardedSales takes a quarter');
  const coverage = await env.DB.prepare("SELECT coverage_starts_at AS at FROM financial_event_coverage WHERE source = 'stripe'").first<{ at: string }>();
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM financial_events e LEFT JOIN stripe_event_forwards f ON f.event_id = e.source_event_id
      WHERE e.source = 'stripe' AND e.kind = 'invoice' AND e.livemode IS NOT 0 AND (e.revenue_stream IN ('tier', 'investor', 'mi') OR e.revenue_stream IS NULL)
        AND e.occurred_at >= ? AND e.occurred_at < ?
        AND CASE WHEN f.id IS NOT NULL THEN f.branch_code = ? AND f.state <> 'delivered'
            ELSE EXISTS (SELECT 1 FROM stripe_customer_branches b WHERE b.customer_ref = e.customer_ref AND b.branch_code = ?
              AND b.state IN ('live', 'ended') AND b.effective_from <= e.occurred_at AND (b.effective_to IS NULL OR b.effective_to > e.occurred_at)) END`,
  ).bind(start, end, who.code, who.code).first<{ n: number }>();
  if (!row) throw new Error('rpc: the forwarded sales could not be counted');
  return { covered: !!coverage && Date.parse(coverage.at) <= Date.parse(start), missing: Number(row.n) };
}

type HqForwards = { forwardedSales?: (callerCode: string, secret: string, start: string, end: string) => Promise<{ covered: boolean; missing: number }> };

/** On a branch: why HQ does not confirm that it sent every sale of the quarter, or null when it does. */
export async function forwardingGap(env: Env, start: string, end: string, deadlineMs = BRANCH_DEADLINE_MS): Promise<string | null> {
  const unconfirmed = 'HQ did not confirm that every sale of this period was forwarded, so some may be missing (D9747).';
  const code = branchOf(env);
  const secret = String(env.RPC_SECRET ?? '').trim();
  const hq = (env as { HQ?: HqForwards }).HQ;
  if (!code || !secret || !hq || typeof hq.forwardedSales !== 'function') return unconfirmed;
  try {
    const a = await withDeadline(hq.forwardedSales(code, secret, start, end), deadlineMs, 'forwarded sales');
    if (a?.covered !== true || !Number.isSafeInteger(a.missing)) return unconfirmed;
    return a.missing === 0 ? null : `HQ has not delivered ${a.missing} subscription ${a.missing === 1 ? 'invoice' : 'invoices'} of this period to this branch (D9747).`;
  } catch { return unconfirmed; }
}
