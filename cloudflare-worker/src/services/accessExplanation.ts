/**
 * D10656 (#10656): why a member has a tool today, and what their AI token holds came to. Read only: it explains the
 * plan columns on the member's own row and `ai_budget_reservations`, and stores nothing.
 *
 * The founder lens's sources are the grounds its own gate finds (`util/marketIntelTier.ts` `fullLensGrounds`), so the
 * explanation cannot disagree with the gate. What has no store is null with a reason, never a guess: when a plan began,
 * the policy version it was bought under (#4653), and a licence as a source (#5059).
 *
 * A payer is 'you' or 'another_party' and nothing more. No name, email, card or account id of anyone is returned.
 */
import type { Env } from '../types';
import { fullLensGrounds, type FullLensGround, type MIUser } from '../util/marketIntelTier';

export const NOT_RECORDED = 'Not recorded';
type Payer = 'you' | 'another_party' | null;
/** What a stored date means. A plan's period can end in a renewal or in a stop; the row does not say which. */
type DateMeaning = 'ends' | 'trial_ends' | 'period_ends';

export interface AccessSource {
  kind: FullLensGround;
  /** The role, or the plan tier, as stored. */
  value: string;
  /** The subscription's stored status. Null for a role, which has none. */
  status: string | null;
  effective_from: null;
  effective_from_reason: string;
  effective_to: string | null;
  effective_to_meaning: DateMeaning | null;
  effective_to_reason: string | null;
  /** True when the stored date is in the past and the source still grants access. */
  past_date: boolean;
  payer: Payer;
  payer_reason: string | null;
}

/** The columns `SELECT * FROM users` carries that no shared user type names. */
type PlanRow = MIUser & { stripe_subscription_id?: string | null; investor_stripe_subscription_id?: string | null };

/** A stored timestamp (ISO, or SQLite's UTC `YYYY-MM-DD HH:MM:SS`) as ISO, or null when it is not a date. */
export function iso(value: unknown): string | null {
  if (value == null || value === '') return null;
  const text = String(value);
  const at = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

const PARTNER_PAID = new Set(['partner_grant', 'partner_referral']);

function planSource(kind: FullLensGround, value: string, status: string | null, date: unknown, meaning: DateMeaning, payer: Payer, now: Date): AccessSource {
  const to = iso(date);
  return {
    kind, value, status,
    effective_from: null, effective_from_reason: NOT_RECORDED,
    effective_to: to, effective_to_meaning: to ? meaning : null, effective_to_reason: to ? null : NOT_RECORDED,
    past_date: to != null && Date.parse(to) <= now.getTime(),
    payer, payer_reason: payer ? null : NOT_RECORDED,
  };
}

function sourceOf(ground: FullLensGround, user: PlanRow, now: Date): AccessSource {
  if (ground === 'role') {
    return {
      kind: 'role', value: String(user.role), status: null,
      effective_from: null, effective_from_reason: NOT_RECORDED,
      effective_to: null, effective_to_meaning: null, effective_to_reason: 'No end date',
      past_date: false, payer: null, payer_reason: 'Not a purchase',
    };
  }
  if (ground === 'founder_plan') {
    const status = user.subscription_status ?? null;
    const partner = PARTNER_PAID.has(String(status));
    return planSource(ground, String(user.subscription_tier).toLowerCase(), status, user.subscription_renews_at,
      partner ? 'ends' : 'period_ends', partner ? 'another_party' : user.stripe_subscription_id ? 'you' : null, now);
  }
  const status = user.investor_subscription_status ?? null;
  const partner = PARTNER_PAID.has(String(status));
  const trial = String(status).toLowerCase() === 'trialing';
  // An Investor seat is paid for by the account that gave it.
  const other = partner || Number(user.investor_seat_primary_user_id ?? 0) > 0;
  return planSource(ground, String(user.investor_tier).toLowerCase(), status,
    trial ? user.investor_trial_ends_at : user.investor_subscription_renews_at,
    trial ? 'trial_ends' : partner ? 'ends' : 'period_ends',
    other ? 'another_party' : user.investor_stripe_subscription_id ? 'you' : null, now);
}

/** Longest-lasting first (owner question Q1, drawn as A): no end date, then the latest date, then no recorded date. */
function byLength(a: AccessSource, b: AccessSource): number {
  const rank = (s: AccessSource) => (s.kind === 'role' ? 0 : s.effective_to ? 1 : 2);
  return rank(a) - rank(b) || String(b.effective_to ?? '').localeCompare(String(a.effective_to ?? ''));
}

export function explainFounderLens(user: MIUser, now = new Date()) {
  const sources = fullLensGrounds(user).map((g) => sourceOf(g, user as PlanRow, now)).sort(byLength);
  return {
    tool: 'founder_lens' as const,
    allowed: sources.length > 0,
    sources,
    /** Kinds of source the platform does not record yet, so an empty list is never read as "no licence". */
    not_recorded: [{ kind: 'licence' as const, reason: NOT_RECORDED }],
    policy: { version: null, effective_from: null, reason: NOT_RECORDED },
    as_of: now.toISOString(),
  };
}

export const HOLDS_LISTED = 100;
const count = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('AI holds unreadable');
  return n;
};

/**
 * The member's holds taken this month (UTC), and any older one still open. For each and in total:
 * reserved = consumed + released + unconfirmed, in integer micro-USD. The four totals are summed separately over every
 * hold in range, so `reconciles` is a check and not a restatement; the list stops at `HOLDS_LISTED`.
 *
 * Unlike `memberHolds` this releases nothing: a pending hold past its expiry stays unconfirmed, marked `expired`, until
 * the budget's own reader settles it.
 */
export async function explainAiHolds(env: Env, userId: number, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const [list, sums] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT uid, created_at, updated_at, expires_at, status, surface, operation,
        included_microusd + topup_microusd AS reserved,
        COALESCE(actual_included_microusd, 0) + COALESCE(actual_topup_microusd, 0) AS consumed
      FROM ai_budget_reservations
      WHERE user_id = ? AND (month_key = ? OR status IN ('pending', 'review'))
      ORDER BY created_at DESC, uid LIMIT ?`).bind(userId, month, HOLDS_LISTED + 1),
    env.DB.prepare(`SELECT COUNT(*) AS holds,
        COALESCE(SUM(included_microusd + topup_microusd), 0) AS reserved,
        COALESCE(SUM(COALESCE(actual_included_microusd, 0) + COALESCE(actual_topup_microusd, 0)), 0) AS consumed,
        COALESCE(SUM(CASE WHEN status IN ('settled', 'refunded')
          THEN included_microusd - actual_included_microusd + topup_microusd - actual_topup_microusd ELSE 0 END), 0) AS released,
        COALESCE(SUM(CASE WHEN status IN ('pending', 'review') THEN included_microusd + topup_microusd ELSE 0 END), 0) AS unconfirmed
      FROM ai_budget_reservations
      WHERE user_id = ? AND (month_key = ? OR status IN ('pending', 'review'))`).bind(userId, month),
  ]);
  const total = sums?.results?.[0];
  if (list?.success !== true || sums?.success !== true || !total) throw new Error('AI holds unreadable');
  const totals = {
    reserved_microusd: count(total.reserved), consumed_microusd: count(total.consumed),
    released_microusd: count(total.released), unconfirmed_microusd: count(total.unconfirmed),
  };
  const holds = list.results.slice(0, HOLDS_LISTED).map((r: any) => {
    const open = r.status === 'pending' || r.status === 'review';
    const reserved = count(r.reserved), consumed = count(r.consumed);
    const expires = iso(r.expires_at);
    return {
      uid: r.uid as string, started_at: iso(r.created_at), settled_at: open ? null : iso(r.updated_at),
      surface: (r.surface ?? null) as string | null, operation: (r.operation ?? null) as string | null,
      reserved_microusd: reserved, consumed_microusd: consumed,
      released_microusd: open ? 0 : count(reserved - consumed), unconfirmed_microusd: open ? reserved : 0,
      unconfirmed_reason: !open ? null : r.status === 'review' ? 'review'
        : expires != null && Date.parse(expires) <= now.getTime() ? 'expired' : 'running',
    };
  });
  return {
    month, holds, holds_total: count(total.holds), truncated: list.results.length > HOLDS_LISTED, totals,
    reconciles: totals.reserved_microusd === totals.consumed_microusd + totals.released_microusd + totals.unconfirmed_microusd,
    as_of: now.toISOString(),
  };
}
