/**
 * Task #6 — Founder subscription tier middleware.
 *
 * Three-tier ladder for founder accounts. D683 (owner, 2026-10-13): the paid
 * plans are the founder cycles in two groups, and each keeps everything below
 * it. The tier ids stay `growth` and `studio` (Stripe product metadata,
 * `users.subscription_tier`); what members read is the plan name.
 *   free    — "Free": 1 project, 5 interviews, 3 OKRs, read-only across most
 *             surfaces
 *   growth  — "Validate + Build": unlimited projects, interviews and OKRs,
 *             scoring runs, company lookups, wellbeing sessions
 *   studio  — "Raise + Grow": everything in Validate + Build, plus pitch deck
 *             save, share and premium templates, captable writes, advisor
 *             booking, co-marketing, compliance events, and capital, funds,
 *             reserves, waterfall, liquidity, legalcap, cofounder, 83(b), KYC,
 *             network-effects, partner insights, watchlist + decision journal,
 *             partner office hours
 *
 * D4729 (#4729): paid features follow each licence's own plan. Admin never hits the gate.
 * A caller who HOLDS Founder is checked against the Founder plan only, whatever
 * their primary licence is. Bypass when the licence is not held: a caller who does
 * not hold Founder and whose primary is partner, investor or advisor never hits it.
 * Mirrors the `requireMiPro` pattern in middleware/miAccess.ts: throws a
 * 402 Response (the global error handler returns it as-is).
 *
 * D4636 part 5 (#4636): one exemption from the Studio gate, `STUDIO_GP_READS`:
 * a founder who is GP of record of a fund passes it on the five position reads.
 */
import { founderPlanTier, founderTierCovers, holds } from '../services/licencePlans';
import type { Context } from 'hono';
import { planByKey } from '../services/planCatalogue';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { bindingKey, runSchemaBootstrap } from '../util/schemaBootstrap';
import { managedFundIds } from '../services/fundGpAccess';

export type Tier = 'free' | 'growth' | 'studio';

/** D4729: the bypass for a caller who does not hold Founder. Admin passes everything; a held Founder licence never bypasses. */
const BYPASS_ROLES = new Set<string>(['admin', 'partner', 'investor', 'advisor']);

/** What a member reads for each paid tier (D683). */
/** D1050: the plan names are the plan catalogue's (`services/planCatalogue.ts`). */
export const PLAN_NAME: Record<Exclude<Tier, 'free'>, string> = {
  growth: planByKey('founder:growth')!.name,
  studio: planByKey('founder:studio')!.name,
};

export const TIER_COPY: Record<Exclude<Tier, 'free'>, string> = {
  growth: 'This is on the Validate + Build plan. Upgrade to validate and build without limits.',
  studio: 'This is on the Raise + Grow plan. Upgrade for the pitch deck, cap table, capital, legal, and partner tooling.',
};

/**
 * D1050 (#2901): no price is typed here. The upsell names the plan by its
 * catalogue key (`plan_key`), and the price is read from Stripe's D1 mirror
 * on `GET /api/public/plans-and-packs`, as the paywall and Pricing read it.
 */
export const PLAN_KEY: Record<Exclude<Tier, 'free'>, string> = {
  growth: 'founder:growth',
  studio: 'founder:studio',
};

export interface TierUserCols {
  subscription_tier?: string | null;
  subscription_status?: string | null;
  subscription_renews_at?: string | null;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
}
export type TierUser = User & TierUserCols;

/** True when `userTier` covers `required`. */
export function tierCovers(userTier: string | null | undefined, required: Tier): boolean {
  return founderTierCovers(userTier, required);
}

/** True when `user` is allowed past a `required`-tier gate. */
export function userMeetsTier(user: User | null | undefined, required: Tier): boolean {
  if (!user) return false;
  if (String(user.role) === 'admin') return true;
  if (required === 'free') return true;
  // D4729: a caller who holds Founder is checked on the Founder plan only. No other held licence bypasses it.
  if (holds(user, 'founder')) return founderTierCovers(founderPlanTier(user as TierUser), required);
  if (BYPASS_ROLES.has(String(user.role))) return true;
  return founderTierCovers(founderPlanTier(user as TierUser), required);
}

/** Build the 402 payload the frontend renders as the upgrade modal. */
export function tierUpsell(required: Exclude<Tier, 'free'>) {
  return {
    error: 'tier_required',
    required,
    message: TIER_COPY[required],
    plan: { tier: required, name: PLAN_NAME[required], plan_key: PLAN_KEY[required] },
    checkout_path: '/api/billing/tier/checkout',
  };
}

/**
 * Inline guard — call from a route handler after `requireAuth` to gate a
 * single endpoint. Throws 402 Response, intercepted by Hono.
 */
export function ensureTier(user: User | null, required: Exclude<Tier, 'free'>): void {
  if (userMeetsTier(user, required)) return;
  throw new Response(JSON.stringify(tierUpsell(required)), {
    status: 402,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Hono middleware factory — mount at the router level, e.g.
 *   app.use('/api/capital/*', requireTier('studio'))
 *
 * Runs `requireAuth` itself so the underlying route handler still sees a
 * valid user (and so unauth'd callers get 401, not 402).
 */
export function requireTier(required: Exclude<Tier, 'free'>) {
  return async (c: Context<{ Bindings: Env }>, next: () => Promise<void>) => {
    const user = await requireAuth(c);
    if (userMeetsTier(user, required)) return next();
    if (required === 'studio' && await studioGpReadExempt(c, user)) return next();
    return c.json(tierUpsell(required), 402);
  };
}

/**
 * D4636 part 5 (#4636, owner 2026-11-14): the five position reads a founder who
 * is GP of record reaches without the Raise + Grow plan. `GET /api/positions`,
 * and `GET /api/positions/<one segment>`: `/marks`, `/analytics`,
 * `/kpi-compliance` and the detail `/:projectUid`, the only GET routes under
 * the prefix. No write, no other method, no other paywalled path.
 */
export const STUDIO_GP_READS: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: 'GET', path: /^\/api\/positions$/ },
  { method: 'GET', path: /^\/api\/positions\/[^/]+$/ },
];

/** One answer per request: `index.ts` mounts the gate on `p` and `p/*`, and both match the list. */
const GP_EXEMPT = new WeakMap<Request, Promise<boolean>>();

/**
 * True when a caller the Studio gate refused may pass it anyway: the request is
 * one of `STUDIO_GP_READS`, the caller holds Founder, and `managedFundIds` names
 * at least one fund they run. The fund lookup runs only on those five reads, and
 * only after the plan check failed. What they see is the handlers' own scope
 * (`positionScope`: their funds' companies only). Any failure of the lookup
 * keeps the paywall.
 */
async function studioGpReadExempt(c: Context<{ Bindings: Env }>, user: User): Promise<boolean> {
  if (!STUDIO_GP_READS.some((e) => e.method === c.req.method && e.path.test(c.req.path))) return false;
  if (!holds(user, 'founder')) return false;
  let answer = GP_EXEMPT.get(c.req.raw);
  if (!answer) {
    answer = managedFundIds(c, user).then((ids) => ids.length > 0, () => false);
    GP_EXEMPT.set(c.req.raw, answer);
  }
  return answer;
}

/**
 * Variant that only gates mutating methods. Used when a router has free-tier
 * read paths (e.g. captable view) but tier-gated writes.
 */
export function requireTierForMutations(required: Exclude<Tier, 'free'>) {
  const inner = requireTier(required);
  return async (c: Context<{ Bindings: Env }>, next: () => Promise<void>) => {
    const m = c.req.method.toUpperCase();
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
    return inner(c, next);
  };
}

const MIGRATED = new WeakMap<object, boolean>();
/** Idempotent column bootstrap — mirrors ensureMiPaywallSchema. */
export async function ensureTierSchema(env: Env): Promise<void> {
  if (MIGRATED.get(bindingKey(env))) return;
  const stmts = [
    `ALTER TABLE users ADD COLUMN subscription_tier TEXT NOT NULL DEFAULT 'free'`,
    `ALTER TABLE users ADD COLUMN subscription_status TEXT NOT NULL DEFAULT 'active'`,
    `ALTER TABLE users ADD COLUMN subscription_renews_at TIMESTAMP`,
    `ALTER TABLE users ADD COLUMN stripe_customer_id TEXT`,
    `ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_users_subscription_tier   ON users(subscription_tier)`,
    `CREATE INDEX IF NOT EXISTS idx_users_stripe_customer     ON users(stripe_customer_id)`,
    `CREATE INDEX IF NOT EXISTS idx_users_stripe_subscription ON users(stripe_subscription_id)`,
  ];
  // `users` is at D1's 100-column limit, so every ALTER here now raises "too
  // many columns" — including the ones whose column already exists, because
  // SQLite checks the limit before the duplicate-name test. This loop used to
  // rethrow that and take the whole router down with it. See
  // util/schemaBootstrap.ts.
  await runSchemaBootstrap(env, stmts);
  MIGRATED.set(bindingKey(env), true);
}

/** Free-tier hard limits enforced server-side in route handlers. */
export const FREE_TIER_LIMITS = {
  projects: 1,
  discoveryInterviews: 5,
  /**
   * D9279: conversations recorded from the chat box, per venture per UTC calendar month (the owner's answer of
   * 2026-11-29: ten a month, as proposed): their own allowance, never the interview cap.
   */
  conversationRecordings: 10,
  roadmapOkrs: 3,
} as const;

/**
 * D757 (#1898) — the free tier's interview cap, one check for every creator:
 * the 402 body when `userId` is a founder below Growth whose venture already
 * holds FREE_TIER_LIMITS.discoveryInterviews interviews, else null. The rule
 * and the body are the ones `POST /sessions` has always applied; the channel
 * intake's "Create interview from this chat" and an assistant's submission
 * reach it too.
 */
export async function interviewCapRefusal(env: Env, userId: number, projectId: number): Promise<ReturnType<typeof tierUpsell> | null> {
  await ensureTierSchema(env);
  const user = await env.DB.prepare(
    'SELECT id, role, subscription_tier, subscription_status, subscription_renews_at FROM users WHERE id = ?',
  ).bind(userId).first<TierUser>();
  if (!user) return null;
  // D4729: the cap applies to a member who holds Founder, not only to one whose primary licence is Founder.
  const { heldLicences } = await import('../services/accountLicences');
  const held = await heldLicences(env.DB, user);
  if (!held.includes('founder') || userMeetsTier({ ...user, licences: held } as TierUser, 'growth')) return null;
  // D9279: a conversation recorded from the chat box is not a customer interview and has its own allowance.
  const existing = await env.DB.prepare("SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'")
    .bind(projectId).first<{ n: number }>();
  return Number(existing?.n ?? 0) >= FREE_TIER_LIMITS.discoveryInterviews ? tierUpsell('growth') : null;
}

/**
 * D9279 (#9279) — the free tier's allowance for conversations recorded from the chat box (the owner's answer 1: its
 * own, not the interview cap): the 402 body when `userId` is a founder below Growth whose venture has already opened
 * FREE_TIER_LIMITS.conversationRecordings conversations this UTC calendar month, else null. A conversation from an
 * earlier month does not count. The same member test as `interviewCapRefusal`.
 */
export async function conversationCapRefusal(env: Env, userId: number, projectId: number): Promise<ReturnType<typeof tierUpsell> | null> {
  const a = await conversationAllowance(env, userId, projectId);
  return a.limit != null && a.used >= a.limit ? tierUpsell('growth') : null;
}

/** D9280 (#9280): the same count, said before Record: this month's conversations in the venture, and the plan's limit (null for none). */
export async function conversationAllowance(env: Env, userId: number, projectId: number): Promise<{ used: number; limit: number | null }> {
  await ensureTierSchema(env);
  const user = await env.DB.prepare(
    'SELECT id, role, subscription_tier, subscription_status, subscription_renews_at FROM users WHERE id = ?',
  ).bind(userId).first<TierUser>();
  const { heldLicences } = await import('../services/accountLicences');
  const held = user ? await heldLicences(env.DB, user) : [];
  const capped = !!user && held.includes('founder') && !userMeetsTier({ ...user, licences: held } as TierUser, 'growth');
  const existing = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM discovery_interviews
      WHERE project_id = ? AND kind = 'conversation' AND datetime(created_at) >= datetime('now', 'start of month')`,
  ).bind(projectId).first<{ n: number }>();
  return { used: Number(existing?.n ?? 0), limit: capped ? FREE_TIER_LIMITS.conversationRecordings : null };
}
