/**
 * What a branch answers when HQ asks — as plain functions (D108).
 *
 * WHY THE LOGIC IS NOT IN THE ENTRYPOINT CLASS. `WorkerEntrypoint` comes from
 * `cloudflare:workers`, a module that only exists inside the Workers runtime,
 * so a test that imported the class could not run under `node --test` at all.
 * Every fact these functions compute would then be verified only by deploying,
 * which for a cross-tier read is exactly the wrong place to find out. The class
 * in `rpc/index.ts` is a four-line delegation; the behaviour is here, and the
 * tests exercise it against a real D1 shim.
 *
 * EVERY FUNCTION READS THE BRANCH'S OWN DATABASE AND NOTHING ELSE. That is not
 * a rule this file enforces — it is the only database bound to the Worker these
 * run on (D.2). There is no global view underneath to leak, which is the first
 * of the subsidiary canvas's four wall rules and the reason the whole
 * programme chose a Worker per branch over a `branch_id` column.
 *
 * AN UNMEASURED NUMBER IS NULL WITH A REASON, NEVER A ZERO. Seats used and
 * revenue month-to-date both have no store on a branch yet. HQ's Home draws a
 * card per branch, and a zero there would read as "this territory sold
 * nothing" rather than "nobody has built this yet" — the same rule
 * `DERIVED_UNAVAILABLE` states for the licence page.
 */
import { nextObligationsByFund } from '../services/entityObligations';
import type { Env } from '../types';
import { branchOf, BRANCH_CODE_RE } from '../util/branch';
import { laneCounts } from '../services/approvalSources';
import { REQUEST_FORMAT } from '../services/escalationRequests';
// ONE DEFINITION OF "PAST SLA", shared across the tier boundary. It is a pure
// function of a date, so importing it costs nothing and restating it would let
// HQ's board and the branch's lane disagree about which items are late — with
// both screens confident.
import { escalationSlaBand } from './hqOps';
// ONE COMPARISON FOR BOTH DIRECTIONS (D120). See `secret.ts`'s header for why
// the digest and the refusals are shared rather than written twice.
import { sha256Hex, verifySecret } from './secret';
import { createJWT, loadSuperAdminFlag, jwtMinIatFloor } from '../auth';
import { revokeAllGrants } from '../mcp/grants';
import { likeNeedle } from '../util/likeSearch';
import { activeAccountsInWeek, weekAxis } from '../services/activeAccounts';
import { rollUpFundRow, ratioOrNull } from '../services/fundRollup';
import {
  applicationAges, DECISION_WINDOW_DAYS, referralAges, type ApplicationAges, type ReferralAges,
} from '../services/approvalAge';
import { readBranchAdminTickets, type BranchTicketsRead } from '../services/supportQueues';
import {
  readSlaPolicyVersion, parseSlaPolicyCopy, applySlaPolicyCopy, type SlaPolicyVersionRead,
} from '../services/supportSlaPolicy';
import { activationFunnel, type ActivationRead } from '../services/activationFunnel';
import { applyGameSet, readGameHoldings, type GameSet, type GameHoldings } from '../services/gameLibrary';
import { notifyRequestAnswer } from '../services/escalationAnswerNotice';
import { countsOnly, insightsParams, type InsightsLoader } from '../services/insightsScope';
import { programsParams, type ProgramsLoader } from '../services/programCatalogue';
import { subscriptionRevenue } from '../services/subscriptionRevenue';
import { forwardingGap } from '../services/billingForwardGap';
import {
  aiPeriodGaps, aiReportLine, licenceAiPeriod, runLicenceUid, type LicenceAiPeriod,
} from '../services/aiLicenceAttribution';
import { coverageFor, sqliteUtc } from '../services/revenueReadModel';
import type { AiUsageReport } from './hqOps';
import { normalizeEmail } from '../util/accountEmail';

/** Every branch answer carries the code, because a binding does not (D.7). */
export type BranchAnswer<T> = T & { branch: string; as_of: string };

export type BranchHealth = {
  ok: boolean;
  /** The licence copy's age, or null when HQ has not pushed one. */
  licence_pushed_at: string | null;
  licence_status: string | null;
  db_ok: boolean;
  /** Set when WORKER_DEPLOY_VERSION is bound on this Worker; else null. */
  deploy_version: string | null;
  /**
   * D5925 (#5925): the HQ revision this branch's own licence copy holds
   * (`branch_licence.hq_revision`), read from the branch's table rather than
   * remembered from a push answer. Null when the branch holds no numbered copy.
   * A build before D5925 omits the key, and HQ reads that as "does not report".
   */
  licence_revision?: number | null;
  /** D5925: whether that copy is complete or was written in part (#4686's `copy_state`); null when not recorded. */
  licence_copy_state?: 'complete' | 'partial' | null;
  /** Present only when something is wrong; never a stack trace. */
  detail?: string;
};

export type BranchOverview = {
  accounts: { total: number; by_role: Record<string, number> };
  /**
   * A number on a branch, null on HQ, and the difference is structural rather
   * than a gap to close (D127). A branch can count its own seats because every
   * user in that D1 *is* the branch's; HQ cannot, because no account names a
   * licence (U1). The union is what forces every consumer to handle both.
   */
  seats_used: number | null;
  seats_used_reason: string;
  backlog: { count: number; oldest_at: string | null } | null;
  backlog_reason?: string;
  revenue_mtd_cents: null;
  revenue_reason: string;
  suspended: boolean;
  /**
   * D210 — distinct signed-in accounts in the last COMPLETE week, counted from
   * this branch's own `activity_logs` under `activityLogged()`'s rule, and the
   * Monday that week began. HQ medians this across branches as
   * `active_accounts_week`, and only across branches reporting the same Monday.
   * `null` with its reason when the log is unreadable or began inside the week.
   */
  active_accounts_week: number | null;
  active_accounts_week_of: string;
  active_accounts_week_reason?: string;
};

/**
 * Refuse to answer on HQ.
 *
 * Every method re-checks rather than trusting that the binding only exists on
 * one tier, because `wrangler.toml` is edited by hand and by a generator, and
 * a service binding pointed at the wrong script is a configuration mistake
 * that would otherwise succeed. Thrown, not returned: a caller that ignored a
 * flag would report HQ's own numbers as a branch's.
 */
function requireBranch(env: Env): string {
  const code = branchOf(env);
  if (!code) throw new Error('HqEntrypoint is only live on a branch');
  return code;
}

const nowIso = () => new Date().toISOString();

/** The singleton licence copy's status and age, or nulls. Never throws. */
async function licenceCopy(env: Env): Promise<{ status: string | null; pushed_at: string | null; revision: number | null; copy_state: 'complete' | 'partial' | null }> {
  // D5925: the revision and copy state are read on their own, so a branch
  // whose table predates those columns still answers its status and age.
  let revision: number | null = null;
  let copy_state: 'complete' | 'partial' | null = null;
  try {
    const r = await env.DB.prepare('SELECT hq_revision, copy_state FROM branch_licence WHERE id = 1')
      .first<{ hq_revision: number | null; copy_state: string | null }>();
    revision = r && Number.isSafeInteger(Number(r.hq_revision)) && Number(r.hq_revision) > 0 ? Number(r.hq_revision) : null;
    copy_state = r?.copy_state === 'complete' || r?.copy_state === 'partial' ? r.copy_state : null;
  } catch { /* columns not applied on this branch: not recorded */ }
  try {
    const row = await env.DB.prepare('SELECT status, pushed_at FROM branch_licence WHERE id = 1')
      .first<{ status: string; pushed_at: string }>();
    return { status: row?.status ?? null, pushed_at: row?.pushed_at ?? null, revision, copy_state };
  } catch {
    // Migration 256 not applied, or the push has not happened. Both read as
    // "no copy", which the caller renders as a provisioning state rather than
    // as a licence that does not exist.
    return { status: null, pushed_at: null, revision: null, copy_state: null };
  }
}

/**
 * Is this deployment answering, and does its database work?
 *
 * DELIBERATELY DOES A REAL QUERY. A method that returned `{ok: true}` without
 * touching D1 would answer "healthy" for a Worker whose database binding is
 * wrong — which is the failure a health check on a freshly provisioned branch
 * exists to catch.
 */
export async function branchHealth(env: Env): Promise<BranchAnswer<BranchHealth>> {
  const branch = requireBranch(env);
  let dbOk = false;
  let detail: string | undefined;
  try {
    await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    dbOk = true;
  } catch (e) {
    detail = String((e as Error).message || e).slice(0, 200);
  }
  const licence = await licenceCopy(env);
  const deployVersion = String(env.WORKER_DEPLOY_VERSION || '').trim() || null;
  return {
    ok: dbOk,
    db_ok: dbOk,
    licence_status: licence.status,
    licence_pushed_at: licence.pushed_at,
    licence_revision: licence.revision,
    licence_copy_state: licence.copy_state,
    deploy_version: deployVersion,
    ...(detail ? { detail } : {}),
    branch,
    as_of: nowIso(),
  };
}

/**
 * The local approval queues (four until D215, eleven since), as one backlog count and the oldest item's age.
 *
 * WHY IT IS ONE NUMBER AND NOT FOUR. H1's health card draws "backlog + oldest
 * item age", and S1 orders queue pressure by the OLDEST item rather than by
 * count — both want the queue as one pressure reading. The per-queue split is
 * S3's board, which PR 13 builds over a read model; duplicating a partial
 * version of it here would be a second answer to the same question.
 *
 * A TABLE THAT CANNOT BE READ SUBTRACTS THE WHOLE ANSWER. If one of them
 * is missing, the count is not "the others" — that is a smaller number
 * presented as the backlog, which is worse than no number. It returns null
 * with a reason naming what could not be read.
 */
async function backlogOf(env: Env): Promise<{ backlog: BranchOverview['backlog']; reason?: string }> {
  // THE SOURCE LIST MOVED TO `services/approvalSources.ts` (D130) AND THIS
  // READS IT. It used to be declared here, with its tables, its status
  // vocabularies and the `PRE_VERDICT_STATUSES`-minus-`'draft'` rule written
  // out — and the docblock above already said S3's board would need the same
  // four. Two lists would have been two definitions of "open", disagreeing
  // where nobody would look: the number above the board would stop matching
  // the rows in it, and both would look right on their own.
  //
  // The one thing that does NOT move is what each reader does with a failure.
  // The board keeps the lanes it could read, because those rows are real work
  // somebody should see. A backlog COUNT cannot: a sum missing a term is a
  // smaller number presented as the total, which is worse than no number. So
  // the shared list supplies the predicate and each caller supplies its own
  // honesty rule.
  // THE COUNT QUERIES RUN IN ONE PLACE (D131). `laneCounts` is those same
  // `countSql` reads kept un-summed, because S1's queue-pressure block needs
  // them per lane; summing its output here means the total and the parts are
  // one measurement rather than two that agree today. That is D129's argument
  // for `seats_used_by_type`, applied to the second figure both tiers read.
  let count = 0;
  let oldest: string | null = null;
  const unreadable: string[] = [];
  for (const lane of await laneCounts(env)) {
    if (lane.count === null) { unreadable.push(lane.label); continue; }
    count += lane.count;
    const o = lane.oldest_at;
    if (o && (oldest === null || o < oldest)) oldest = o;
  }
  if (unreadable.length) {
    return {
      backlog: null,
      reason:
        `The backlog is the sum of every approval queue and ${unreadable.join(', ')} could not be read on this `
        + 'branch, so the total would be smaller than the truth rather than unknown.',
    };
  }
  return { backlog: { count, oldest_at: oldest } };
}

/**
 * The `users.role` values a licence sells a seat for (D127).
 *
 * KEPT IN STEP WITH THE LEDGER BY A TEST, NOT BY CARE.
 * `licence_seats.seat_type` (migration 187) is the contract's own vocabulary,
 * and `branch_seats_from_role.test.ts` parses that CHECK constraint out of the
 * baseline and asserts it equals this list. A fifth seat type added to the
 * ledger without being added here would silently under-count every branch's
 * seats — a figure HQ reads next to what it sold.
 */
export const SEAT_ROLES = ['founder', 'investor', 'advisor', 'partner'] as const;

/**
 * The per-branch figures HQ's Home draws in one card (H1).
 */
export async function branchOverview(env: Env): Promise<BranchAnswer<BranchOverview>> {
  const branch = requireBranch(env);

  const roles = await env.DB.prepare(
    'SELECT role, COUNT(*) AS n FROM users WHERE is_active = 1 GROUP BY role',
  ).all<{ role: string; n: number }>();
  const byRole: Record<string, number> = {};
  let total = 0;
  for (const row of roles.results || []) {
    const n = Number(row.n) || 0;
    byRole[String(row.role)] = n;
    total += n;
  }

  const { backlog, reason } = await backlogOf(env);
  const licence = await licenceCopy(env);
  const weekOf = weekAxis(nowIso(), 2).last_complete;
  const active = await activeAccountsInWeek(env, weekOf);

  // SEATS USED IS A SUM OF FOUR NUMBERS ALREADY IN HAND (D127), and the
  // definition is the product owner's rather than a measurement: a seat is a
  // consequence of `users.role`. `licence_seats.seat_type` admits exactly
  // `founder`, `investor`, `advisor`, `partner` (migration 187), and
  // `users.role` admits those four plus `admin` and `exploring` — the two that
  // hold no seat, which is precisely what S2's Exploring board describes. So
  // the seat-holding roles are the intersection, and `SEAT_ROLES` below is
  // checked against the migration by a test rather than trusted.
  //
  // `WHERE is_active = 1` above answers the question by construction: a
  // deactivated account does not hold a seat.
  const seatsUsed = SEAT_ROLES.reduce((sum, role) => sum + (byRole[role] || 0), 0);

  return {
    accounts: { total, by_role: byRole },
    seats_used: seatsUsed,
    seats_used_reason:
      'Seats used is the count of active accounts whose role is one a licence sells a seat for '
      + `(${SEAT_ROLES.join(', ')}). Role is not the same thing as a licensed seat: there is no seat `
      + 'ledger, so no seat has an id, nobody is assigned or released, and a vacant seat cannot be '
      + 'shown. This is a definition, and it is the one this figure means.',
    backlog,
    ...(reason ? { backlog_reason: reason } : {}),
    revenue_mtd_cents: null,
    revenue_reason:
      'This branch reports its previous and current quarter to HQ every morning (D266), stream by '
      + 'stream, and nothing totals a month to date. A stream is measured only where this database '
      + 'records amounts: subscriptions from its own financial ledger, which stays empty while the '
      + 'branch receives no Stripe webhooks (D5947).',
    suspended: String(licence.status || '').toLowerCase() === 'suspended',
    active_accounts_week: active.value,
    active_accounts_week_of: weekOf,
    ...(active.reason ? { active_accounts_week_reason: active.reason } : {}),
    branch,
    as_of: nowIso(),
  };
}

export type BranchAccountHit = {
  id: number; name: string | null; email: string | null; role: string; is_active: number; created_at: string | null;
  // D260 — the three states HQ's Team table names on a branch hit. Each is the
  // branch's own column, read as stored: `kyc_status` NULL stays NULL (not
  // recorded, never "not started"), and `access_level` is 'limited' or NULL.
  kyc_status: string | null;
  access_level: string | null;
  spinout_lab_active: number;
  spinout_lab_admitted: number;
};

/**
 * H4's cross-branch search, as one branch answers it.
 *
 * THE QUERY IS BOUNDED AND THE MATCH IS A PREFIX-FREE `LIKE`. HQ fans this out
 * to every branch on every keystroke-driven search, so an unbounded scan here
 * is N unbounded scans there. `limit` is clamped rather than trusted: the
 * caller is another Worker in the same account, which makes it trusted for
 * authorisation and not for arithmetic.
 */
export async function branchSearchAccounts(
  env: Env, q: string, limit = 20,
): Promise<BranchAnswer<{ results: BranchAccountHit[]; truncated: boolean }>> {
  const branch = requireBranch(env);
  const cap = Math.max(1, Math.min(50, Number(limit) || 20));
  // The escaping lives in `util/likeSearch` (D128) — it was written identically
  // here, in `admin_partners.ts` and in `public.ts`, and `/admin/users` would
  // have been the fourth. `null` is the "too short to search on" answer, which
  // must be branched on rather than passed along: `%%` matches every row.
  const like = likeNeedle(q);
  if (like === null) {
    return { results: [], truncated: false, branch, as_of: nowIso() };
  }
  // D260 — KYC, access and Lab state ride on the hit, so HQ can say which of
  // the branch's own admin acts an account is waiting on. A founder with no
  // `user_spinout_flags` row has never been admitted: the table's own DEFAULT
  // is 0 and every admission writes a row, so COALESCE states that default
  // rather than inventing a figure.
  const rows = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.role, u.is_active, u.created_at,
            u.kyc_status, u.access_level, u.spinout_lab_active,
            COALESCE(f.spinout_lab_admitted, 0) AS spinout_lab_admitted
       FROM users u
       LEFT JOIN user_spinout_flags f ON f.user_id = u.id
      WHERE u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\'
      ORDER BY u.id DESC
      LIMIT ?`,
  ).bind(like, like, cap + 1).all<BranchAccountHit>();
  const all = rows.results || [];
  return {
    results: all.slice(0, cap),
    truncated: all.length > cap,
    branch,
    as_of: nowIso(),
  };
}

export type LicenceCopyAnswer = BranchAnswer<{
  applied: boolean;
  /** #4686 — the HQ revision this branch holds after the call (absent on an unnumbered push). */
  hq_revision?: number | null;
  /** #4686 — the push carried a revision older than the one held; the copy was kept. */
  stale?: boolean;
  /** #4686 — `false` only when a required section of the copy was not written. */
  ok?: boolean;
  partial?: boolean;
  failed_sections?: string[];
  reason?: string;
}>;

/** The optional sections of the copy, each in its own write (migrations 512, 554, 555). */
const COPY_SECTIONS = [
  { key: 'terms_json', name: 'terms' },
  { key: 'program_grants_json', name: 'program_grants' },
  { key: 'partner_deal_types_json', name: 'partner_deal_types' },
  // D5032 (#5032) — HQ's ticket SLA policy, written to this branch's own
  // `hq_support_sla_tiers` with its version, ordered by that version.
  { key: 'support_sla_json', name: 'support_sla' },
] as const;

/**
 * HQ pushes this branch its licence; the branch writes the copy (migration
 * 256/257).
 *
 * `pushed_at` COMES FROM HQ AND IS NOT STAMPED HERE. It is the moment HQ
 * asserted the content, so a retry that rewrites the row keeps the age of the
 * fact rather than resetting it — migration 256 says this and it is the whole
 * value of the column.
 */
export async function applyLicenceCopy(
  env: Env, record: Record<string, unknown>,
): Promise<LicenceCopyAnswer> {
  const branch = requireBranch(env);
  const s = (k: string) => {
    const v = record[k];
    return v === undefined || v === null ? null : String(v);
  };
  const n = (k: string) => {
    const v = Number(record[k]);
    return Number.isFinite(v) ? v : null;
  };
  const pushedAt = s('pushed_at') || nowIso();
  // #4686 — HQ's licence revision, a monotonic integer. When the push carries
  // one the copy is ordered by it ALONE: `pushed_at` is a timestamp that SQLite
  // compares to the second, so two pushes inside one second were "equal" and the
  // older could overwrite the newer. A push without one (an HQ build that
  // predates this) keeps the `pushed_at` rule below.
  const revRaw = record.hq_revision;
  const revision = revRaw === undefined || revRaw === null ? null : Number(revRaw);
  if (revision !== null && (!Number.isInteger(revision) || revision < 1)) {
    throw new Error('rpc: hq_revision must be a positive integer');
  }
  const keysSent = COPY_SECTIONS.filter((x) => Object.prototype.hasOwnProperty.call(record, x.key));
  let wrote: number;
  if (revision !== null) {
    const res = await env.DB.prepare(
    // D137 — the five columns migration 265 adds ride here, because a column
    // the push does not bind is a column that stays NULL however many times HQ
    // pushes. `registered_address`, `signatory_name`, `signatory_title`,
    // `term_years` and `terminated_at` are the five `MyLicencePage` reads and
    // the copy never carried.
    //
    // D206 — and `kind` (migration 284), for the same reason: the branch's
    // escalation drawer and route read it to know which kinds exist for this
    // licence. Stored as HQ sent it, with no default and no check — a value
    // this build does not recognise reads as unknown, not as a refusal.
    `INSERT INTO branch_licence
       (id, licence_uid, licence_ref, legal_entity, brand_name, territory, status, seats_json,
        revenue_share_bps, token_split_bps, annual_fee_cents, currency, term_start, term_end,
        renewal_at, template_version, suspended_at, suspended_note,
        registered_address, signatory_name, signatory_title, term_years, terminated_at,
        kind, pushed_at, hq_revision, copy_state, copy_failed_sections, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'partial', NULL, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       licence_uid = excluded.licence_uid, licence_ref = excluded.licence_ref,
       legal_entity = excluded.legal_entity, brand_name = excluded.brand_name,
       territory = excluded.territory, status = excluded.status, seats_json = excluded.seats_json,
       revenue_share_bps = excluded.revenue_share_bps, token_split_bps = excluded.token_split_bps,
       annual_fee_cents = excluded.annual_fee_cents, currency = excluded.currency,
       term_start = excluded.term_start, term_end = excluded.term_end,
       renewal_at = excluded.renewal_at, template_version = excluded.template_version,
       suspended_at = excluded.suspended_at, suspended_note = excluded.suspended_note,
       registered_address = excluded.registered_address,
       signatory_name = excluded.signatory_name, signatory_title = excluded.signatory_title,
       term_years = excluded.term_years, terminated_at = excluded.terminated_at,
       kind = excluded.kind,
       pushed_at = excluded.pushed_at, hq_revision = excluded.hq_revision,
       copy_state = 'partial', copy_failed_sections = NULL, updated_at = datetime('now')
     -- #4686 — ordered by HQ's revision ALONE. A push numbered below the one this
     -- branch holds changes nothing, however close its timestamp: datetime()
     -- truncates to the second, so the old rule let an older copy written in the
     -- same second as a newer one overwrite it. An EQUAL revision is a re-send
     -- of the same assertion and is applied again (idempotent).
     WHERE branch_licence.hq_revision IS NULL
        OR excluded.hq_revision >= branch_licence.hq_revision`,
    ).bind(
    s('licence_uid') ?? '', s('licence_ref'), s('legal_entity'), s('brand_name'),
    s('territory') ?? '', s('status') ?? 'active', s('seats_json'),
    n('revenue_share_bps'), n('token_split_bps'), n('annual_fee_cents'), s('currency'),
    s('term_start'), s('term_end'), s('renewal_at'), s('template_version'),
    s('suspended_at'), s('suspended_note'),
    s('registered_address'), s('signatory_name'), s('signatory_title'),
    n('term_years'), s('terminated_at'), s('kind'), pushedAt, revision,
    ).run();
    wrote = Number(res?.meta?.changes ?? 0);
    if (wrote === 0) {
      // The branch holds a LATER revision: keep it, and say so.
      const held = await env.DB.prepare('SELECT hq_revision FROM branch_licence WHERE id = 1')
        .first<{ hq_revision: number | null }>();
      return { applied: false, stale: true, hq_revision: held?.hq_revision ?? null, branch, as_of: pushedAt };
    }
  } else {
    await env.DB.prepare(
    // D137 — the five columns migration 265 adds ride here, because a column
    // the push does not bind is a column that stays NULL however many times HQ
    // pushes. `registered_address`, `signatory_name`, `signatory_title`,
    // `term_years` and `terminated_at` are the five `MyLicencePage` reads and
    // the copy never carried.
    //
    // D206 — and `kind` (migration 284), for the same reason: the branch's
    // escalation drawer and route read it to know which kinds exist for this
    // licence. Stored as HQ sent it, with no default and no check — a value
    // this build does not recognise reads as unknown, not as a refusal.
    `INSERT INTO branch_licence
       (id, licence_uid, licence_ref, legal_entity, brand_name, territory, status, seats_json,
        revenue_share_bps, token_split_bps, annual_fee_cents, currency, term_start, term_end,
        renewal_at, template_version, suspended_at, suspended_note,
        registered_address, signatory_name, signatory_title, term_years, terminated_at,
        kind, pushed_at, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       licence_uid = excluded.licence_uid, licence_ref = excluded.licence_ref,
       legal_entity = excluded.legal_entity, brand_name = excluded.brand_name,
       territory = excluded.territory, status = excluded.status, seats_json = excluded.seats_json,
       revenue_share_bps = excluded.revenue_share_bps, token_split_bps = excluded.token_split_bps,
       annual_fee_cents = excluded.annual_fee_cents, currency = excluded.currency,
       term_start = excluded.term_start, term_end = excluded.term_end,
       renewal_at = excluded.renewal_at, template_version = excluded.template_version,
       suspended_at = excluded.suspended_at, suspended_note = excluded.suspended_note,
       registered_address = excluded.registered_address,
       signatory_name = excluded.signatory_name, signatory_title = excluded.signatory_title,
       term_years = excluded.term_years, terminated_at = excluded.terminated_at,
       kind = excluded.kind,
       pushed_at = excluded.pushed_at, updated_at = datetime('now')
     -- D272 — HQ now RE-SENDS a push that did not land, so two pushes can
     -- arrive out of order. An older copy never overwrites a newer one:
     -- pushed_at is HQ's clock for when it asserted the content.
     WHERE branch_licence.pushed_at IS NULL
        OR datetime(excluded.pushed_at) >= datetime(branch_licence.pushed_at)`,
  ).bind(
    s('licence_uid') ?? '', s('licence_ref'), s('legal_entity'), s('brand_name'),
    s('territory') ?? '', s('status') ?? 'active', s('seats_json'),
    n('revenue_share_bps'), n('token_split_bps'), n('annual_fee_cents'), s('currency'),
    s('term_start'), s('term_end'), s('renewal_at'), s('template_version'),
    s('suspended_at'), s('suspended_note'),
    s('registered_address'), s('signatory_name'), s('signatory_title'),
    n('term_years'), s('terminated_at'), s('kind'), pushedAt,
  ).run();
  }
  // D797 / D984 / D986 — the terms schedule (migration 512), the program grants
  // (554) and the partner deal types (555) each ride in their own write, so a
  // branch that has not applied one still takes the rest of its copy. Each is
  // written only when HQ sent the key, and only onto the copy THIS push wrote
  // (its revision, or its `pushed_at` on an unnumbered push), so an older push
  // arriving late never overwrites newer sections.
  //
  // #4686 — A SECTION THAT FAILED TO WRITE IS NO LONGER A WARNING. The old code
  // logged and answered `{applied: true}`, so HQ cleared the retry and the
  // branch kept the previous section for ever. The failure is collected, the
  // copy is marked `partial` on the branch itself (visible to anything that
  // reads it, and it survives a crash), and the answer is `ok: false` so HQ keeps
  // the push pending.
  const failed: string[] = [];
  for (const sec of keysSent) {
    try {
      // One literal statement per section — the column name never reaches SQL text.
      let res: { meta?: { changes?: number } } | undefined;
      if (sec.key === 'support_sla_json') {
        // Ordered by the policy's own version, not the copy's revision: an
        // older policy never replaces a newer one, and a stale copy is not a
        // failure (the branch already holds a later policy).
        const parsed = parseSlaPolicyCopy(record[sec.key]);
        if (!parsed.ok) throw new Error(parsed.error);
        await applySlaPolicyCopy(env, parsed.value);
        continue;
      }
      if (sec.key === 'terms_json') {
        res = revision !== null
          ? await env.DB.prepare('UPDATE branch_licence SET terms_json = ? WHERE id = 1 AND hq_revision = ?').bind(s(sec.key), revision).run()
          : await env.DB.prepare('UPDATE branch_licence SET terms_json = ? WHERE id = 1 AND pushed_at = ?').bind(s(sec.key), pushedAt).run();
      } else if (sec.key === 'program_grants_json') {
        res = revision !== null
          ? await env.DB.prepare('UPDATE branch_licence SET program_grants_json = ? WHERE id = 1 AND hq_revision = ?').bind(s(sec.key), revision).run()
          : await env.DB.prepare('UPDATE branch_licence SET program_grants_json = ? WHERE id = 1 AND pushed_at = ?').bind(s(sec.key), pushedAt).run();
      } else {
        res = revision !== null
          ? await env.DB.prepare('UPDATE branch_licence SET partner_deal_types_json = ? WHERE id = 1 AND hq_revision = ?').bind(s(sec.key), revision).run()
          : await env.DB.prepare('UPDATE branch_licence SET partner_deal_types_json = ? WHERE id = 1 AND pushed_at = ?').bind(s(sec.key), pushedAt).run();
      }
      // Zero rows on a numbered push: a newer revision took the row between the
      // two writes. That copy is the newer one's to complete, not a failure here.
      void res;
    } catch (e) {
      failed.push(sec.name);
      console.warn('[branchOps] branch_licence.%s not written', sec.key, (e as Error).message);
    }
  }
  if (revision !== null) {
    try {
      if (failed.length === 0) {
        await env.DB.prepare(
          "UPDATE branch_licence SET copy_state = 'complete', copy_failed_sections = NULL WHERE id = 1 AND hq_revision = ?",
        ).bind(revision).run();
      } else {
        await env.DB.prepare(
          "UPDATE branch_licence SET copy_state = 'partial', copy_failed_sections = ? WHERE id = 1 AND hq_revision = ?",
        ).bind(failed.join(','), revision).run();
      }
    } catch (e) {
      // The marker could not be written. Without it the copy still reads as
      // `partial` (it was written that way), which is the safe side.
      if (failed.length === 0) failed.push('copy_state');
      console.warn('[branchOps] branch_licence.copy_state not written', (e as Error).message);
    }
  }
  if (failed.length) {
    return {
      ok: false, applied: false, partial: true, failed_sections: failed,
      reason: `The branch wrote the licence but not ${failed.join(', ')}; it is not a full copy.`,
      hq_revision: revision, branch, as_of: pushedAt,
    };
  }
  return { applied: true, ...(revision !== null ? { hq_revision: revision } : {}), branch, as_of: pushedAt };
}

/**
 * D206 — the kind of licence this branch runs under, as its own copy says
 * (migration 284), or null when the copy does not say.
 *
 * FAILS OPEN, where HQ's read of the same fact fails closed, and the two are
 * the same rule seen from each end. HQ's ledger is the authority and checks
 * every gated escalation itself before it records one, so a branch that cannot
 * read its copy — no row yet, a database without 284, a pushed value it does
 * not recognise — loses nothing by offering every kind and letting HQ decide.
 * Failing closed HERE would take a kind away from a branch on the strength of
 * a read that proves nothing about its licence.
 */
export async function branchLicenceKind(env: Env): Promise<string | null> {
  try {
    const row = await env.DB.prepare('SELECT kind FROM branch_licence WHERE id = 1')
      .first<{ kind: string | null }>();
    const kind = typeof row?.kind === 'string' ? row.kind.trim().toLowerCase() : '';
    return kind || null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * H5 — what a branch can say about its own money (D111)               *
 * ------------------------------------------------------------------ */

/**
 * D5947: the words the revenue read model (D5950) uses, so HQ stores and shows
 * one vocabulary. `complete` and `incomplete` carry a figure (or a NULL one when
 * the rows had no amount); the other three never do.
 */
export const STREAM_STATES = ['complete', 'incomplete', 'not_recorded', 'not_available', 'unreadable'] as const;
export type StreamState = (typeof STREAM_STATES)[number];

export type StreamReport = {
  stream: string;
  gross_cents: number | null;
  /**
   * The figure's own currency. On a NULL figure it is a placeholder the column
   * needs (migration 260: NOT NULL DEFAULT 'EUR') and means nothing.
   */
  currency: string;
  available: boolean;
  is_estimate?: boolean;
  estimate_basis?: string;
  reason?: string;
  /** D5947 — whether the figure is whole, partial or absent, and why. */
  state: StreamState;
  /** D5947 — what the figure was read from, or `none` when this branch has no store for the stream. */
  source: string;
  /** D5947 — when this branch read that source. */
  source_as_of: string;
};

/** D5947 — the ledger the subscriptions stream is read from (the D5946 reader). */
export const SUBSCRIPTION_SOURCE = 'financial_events';

/**
 * What this branch billed in a period, per stream, with the unavailable ones
 * named rather than zeroed.
 *
 * Read against the schema on 2026-09-15 (D111) and again on 2026-11-16 (D5947):
 *
 *   subscriptions  MEASURED FROM THE BRANCH'S OWN LEDGER WHEN IT HAS ONE.
 *                  `financial_events` (D5299) exists in every database, and
 *                  the D5946 reader totals one quarter of it per currency.
 *                  But only the Stripe webhook writes those rows, and a
 *                  branch is provisioned with no STRIPE_WEBHOOK_SECRET
 *                  (branch-provision.yml's secret bundle carries none), so
 *                  its webhook refuses every event and its ledger is empty BY
 *                  DESIGN. That is reported as `not_recorded` with that
 *                  reason — never as a zero, and never as a figure from HQ's
 *                  ledger, which is not this branch's to read.
 *   licence_fees   A branch charges no onward licence fee in the product. The
 *                  annual fee flows the other way, from the branch to HQ, and
 *                  it is a term of the licence rather than something the
 *                  branch bills.
 *   token_margin   `ai_usage_logs.est_cost_usd` is a COST and is real. What
 *                  tokens were BILLED at is stored nowhere, so a margin cannot
 *                  be derived — only the cost reported, flagged as an estimate
 *                  with its basis, and never presented as invoiced.
 *
 * REPORTING THE COST AS `token_margin` WOULD BE A LIE, so it is not. The
 * stream is reported unavailable with the cost carried in `estimate_basis`,
 * which is the one shape that gives HQ the number it has without letting a
 * statement sum it as revenue.
 *
 * `engagement_invoices` is deliberately NOT read here even though it carries
 * `total_cents`: it is a partner billing a founder, not the branch billing
 * anyone. Summing it would report other people's trade as the subsidiary's.
 */
export async function branchRevenueSummary(
  env: Env, period: string,
): Promise<BranchAnswer<{ period: string; streams: StreamReport[] }>> {
  const code = branchOf(env);
  if (!code) throw new Error('branchRevenueSummary is only live on a branch');

  // THE PERIOD IS VALIDATED HERE, NOT WHERE IT IS USED. `quarterBounds` throws
  // on a period it cannot parse, and the only call to it sits inside a
  // try/catch that turns any throw into "the usage log could not be read" — so
  // a nonsense period would have produced a plausible summary with a false
  // reason attached, and HQ would have drawn a statement over a window nobody
  // meant. Refusing up front is the only place the caller learns the truth.
  const bounds = quarterBounds(period);
  const readAt = new Date().toISOString();

  const streams: StreamReport[] = [
    await subscriptionStream(env, String(period).trim(), bounds, readAt),
    {
      stream: 'licence_fees',
      gross_cents: null,
      currency: 'EUR',
      available: false,
      state: 'not_available',
      source: 'none',
      source_as_of: readAt,
      reason:
        'A subsidiary charges no onward licence fee in the product — the annual fee is a term of '
        + 'its own licence and flows to HQ, so there is nothing for this branch to report.',
    },
  ];

  // The one figure that IS measured, reported as a cost and named as one.
  try {
    const q = await env.DB.prepare(
      `SELECT COALESCE(SUM(est_cost_usd), 0) AS cost, COUNT(*) AS calls
         FROM ai_usage_logs WHERE datetime(created_at) >= datetime(?) AND datetime(created_at) < datetime(?)`,
    ).bind(...bounds).first<{ cost: number; calls: number }>();
    const costCents = Math.round((Number(q?.cost) || 0) * 100);
    streams.push({
      stream: 'token_margin',
      gross_cents: null,
      currency: 'USD',
      available: false,
      is_estimate: true,
      state: 'not_available',
      source: 'ai_usage_logs',
      source_as_of: readAt,
      estimate_basis:
        `Inference COST for the period was USD ${(costCents / 100).toFixed(2)} over `
        + `${Number(q?.calls) || 0} calls (ai_usage_logs.est_cost_usd).`,
      reason:
        'The margin on tokens cannot be derived: the cost is recorded and what tokens were billed '
        + 'at is not. The cost is carried in estimate_basis so HQ has the number it does have, '
        + 'without a statement summing a cost as revenue.',
    });
  } catch {
    streams.push({
      stream: 'token_margin',
      gross_cents: null,
      currency: 'USD',
      available: false,
      state: 'unreadable',
      source: 'ai_usage_logs',
      source_as_of: readAt,
      reason: 'The AI usage log could not be read on this branch.',
    });
  }

  return { branch: code, as_of: readAt, period: String(period), streams };
}

/**
 * D5947 — the subscriptions stream, from this branch's own `financial_events`
 * through the D5946 reader (`subscriptionRevenue`), which already keeps
 * currencies apart, sums one kind, and names a coverage gap.
 *
 * ONE ROW PER STREAM AT HQ (migration 260's key), so one currency per stream:
 *   · one currency in the period: its gross, in that currency, with the
 *     reader's own state — `incomplete` when the quarter began before the
 *     ledger's coverage start or a row has no amount or no stream;
 *   · two or more: the licence's own currency is reported when the ledger has
 *     it, the stream is `incomplete`, and the other currencies are named in the
 *     reason, never added in. With no licence currency among them the figure
 *     is NULL;
 *   · no row at all: NULL and `not_recorded`. An empty ledger has no currency
 *     to state a zero in, and on a branch with no Stripe webhook it is empty by
 *     design, which the reason says.
 */
async function subscriptionStream(
  env: Env, period: string, bounds: [string, string], readAt: string,
): Promise<StreamReport> {
  const out = await ledgerSubscriptionStream(env, period, bounds, readAt);
  // D9747: a branch with no webhook of its own holds only what HQ forwarded, and its ledger's coverage row dates the
  // migration, not the first forward. A period that began before the first forwarded event may be missing sales, and
  // so may any other until HQ confirms it delivered them all.
  if (out.state !== 'complete' || String(env.STRIPE_WEBHOOK_SECRET ?? '').trim()) return out;
  const first = await env.DB.prepare("SELECT MIN(recorded_at) AS at FROM financial_events WHERE source = 'stripe'").first<{ at: string | null }>();
  if (!first?.at || Date.parse(first.at) <= Date.parse(bounds[0])) {
    const gap = await forwardingGap(env, bounds[0].slice(0, 10), bounds[1].slice(0, 10));
    return gap ? { ...out, state: 'incomplete', reason: gap } : out;
  }
  return { ...out, state: 'incomplete', reason: `HQ forwarded the first Stripe event to this branch on ${first.at}, so sales earlier in ${period} may be missing (D9747).` };
}

async function ledgerSubscriptionStream(
  env: Env, period: string, bounds: [string, string], readAt: string,
): Promise<StreamReport> {
  const base = { stream: 'subscriptions', source: SUBSCRIPTION_SOURCE, source_as_of: readAt };
  const absent = (state: StreamState, reason: string): StreamReport => ({
    ...base, gross_cents: null, currency: 'EUR', available: false, state, reason,
  });
  // Date-only bounds, the form HQ's summary hands the same reader (`quarterFromKey`).
  const read = await subscriptionRevenue(env, { key: period, start: bounds[0].slice(0, 10), end: bounds[1].slice(0, 10) });
  if (read.state === 'unreadable') return absent('unreadable', read.reason);
  if (read.state === 'not_recorded') return absent('not_recorded', read.reason);

  const currencies = read.by_currency;
  if (!currencies.length) {
    const noWebhook = !String(env.STRIPE_WEBHOOK_SECRET ?? '').trim() && !String(env.BILLING_FORWARD_SECRET ?? '').trim();
    if (noWebhook && read.unattributed_rows === 0 && read.missing_amount_rows === 0) {
      return absent('not_recorded',
        'This branch receives no Stripe webhooks — it is provisioned without STRIPE_WEBHOOK_SECRET, so its '
        + 'webhook refuses every event — and its financial ledger is empty by design. Subscription revenue '
        + 'for this licence is not recorded here, not zero (D5947).');
    }
    return absent(read.state === 'incomplete' ? 'incomplete' : 'not_recorded',
      read.reason
      ?? `No subscription invoice is recorded in this branch's financial ledger for ${period}. An empty ledger `
        + 'has no currency to state a figure in, so none is reported (D5947).');
  }

  if (currencies.length === 1) {
    const [only] = currencies;
    return {
      ...base,
      gross_cents: only.gross_cents,
      currency: only.currency,
      available: only.gross_cents !== null,
      state: read.state,
      ...(read.reason ? { reason: read.reason } : {}),
    };
  }

  let licenceCurrency = '';
  try {
    const row = await env.DB.prepare('SELECT currency FROM branch_licence WHERE id = 1')
      .first<{ currency: string | null }>();
    licenceCurrency = String(row?.currency ?? '').trim().toUpperCase();
  } catch { /* no licence currency: the figure stays NULL below */ }
  const primary = currencies.find((c) => c.currency === licenceCurrency) ?? null;
  const others = currencies.filter((c) => c !== primary)
    .map((c) => `${c.currency} ${c.gross_cents === null ? '(no amount recorded)' : `${c.gross_cents} minor units`}`);
  const reason = [
    primary
      ? `Subscriptions were collected in ${currencies.length} currencies in ${period}; HQ stores one figure per `
        + `stream, so this is the ${primary.currency} figure (the licence's currency) and the rest is reported `
        + `here, not added in: ${others.join(', ')} (D5947).`
      : `Subscriptions were collected in ${currencies.length} currencies in ${period} and none is the licence's `
        + `own; HQ stores one figure per stream, so none is reported as the stream's gross: ${others.join(', ')} (D5947).`,
    read.reason,
  ].filter(Boolean).join(' ');
  return {
    ...base,
    gross_cents: primary?.gross_cents ?? null,
    currency: primary?.currency ?? 'EUR',
    available: (primary?.gross_cents ?? null) !== null,
    state: 'incomplete',
    reason,
  };
}

/** D9748 — what the AI section of a usage report says it was read from. */
export const AI_REPORT_SOURCE = 'ai_budget_reservations, ai_usage_logs (licenceAiPeriod, D5948)';

/**
 * D9748 — this branch's AI billed, cost and margin for a period, per currency, for HQ's usage report.
 *
 * Read by D5948's `licenceAiPeriod` over this branch's own database and kept to this branch's own licence
 * (`runLicenceUid`: `branch_licence` row 1). Runs stamped with another licence are counted in the line's reason, never
 * added to it. The report names no licence: HQ files it under the caller it authenticated.
 *
 *   · An uncosted licence (no usage row for any run) reports billed, cost and margin null, never 0 (`aiReportLine`).
 *   · Unattributed runs, pre-migration runs and a partial or unknown attribution start make the line `incomplete`.
 *   · No run naming the licence in the period: no line, state `not_recorded`.
 *   · A failed read, or no licence uid on the branch's copy: `unreadable`, and HQ keeps what it holds.
 *
 * NEVER THROWS, so a failed AI read cannot cost the report its streams.
 */
export async function branchAiReport(env: Env, period: string): Promise<AiUsageReport> {
  const readAt = new Date().toISOString();
  const base = { source: AI_REPORT_SOURCE, source_as_of: readAt };
  const unreadable = (reason: string): AiUsageReport => ({
    ...base, state: 'unreadable', reason, attribution_started_at: null, unattributed_runs: null, pre_migration_runs: null, lines: [],
  });
  let bounds: [string, string];
  try { bounds = quarterBounds(period); } catch (e) { return unreadable((e as Error).message); }
  const quarter = { key: String(period).trim(), start: bounds[0].slice(0, 10), end: bounds[1].slice(0, 10) };
  let p: LicenceAiPeriod;
  try {
    // Date-only bounds, as the read model passes them: a SQLite `datetime('now')` stamp on the first day sorts below the ISO `T`.
    p = await licenceAiPeriod(env, { start: quarter.start, end: quarter.end });
  } catch {
    return unreadable('The AI holds and usage log could not be read by licence on this branch.');
  }
  const own = await runLicenceUid(env);
  const meta = {
    ...base, attribution_started_at: p.attribution_started_at,
    unattributed_runs: p.unattributed_runs, pre_migration_runs: p.pre_migration_runs,
  };
  if (!own) {
    return { ...meta, state: 'unreadable', reason: 'This branch\'s licence copy names no licence, so its AI runs cannot be matched to it.', lines: [] };
  }
  const coverage = coverageFor(sqliteUtc(p.attribution_started_at), quarter, 'ai_licence_attribution_start');
  const mine = p.licences.find((l) => l.licence_uid === own);
  const otherRuns = p.licences.filter((l) => l.licence_uid !== own).reduce((a, l) => a + l.runs, 0);
  const gaps = aiPeriodGaps(p, coverage.state);
  if (otherRuns) gaps.push(`${otherRuns} runs on this branch name another licence and are not in this figure.`);
  if (!mine) {
    return {
      ...meta, state: 'not_recorded', lines: [],
      reason: [coverage.state === 'none'
        ? `Runs began naming their licence on ${coverage.recorded_from}, after ${quarter.key}.`
        : `No AI run settled in ${quarter.key} names this branch's licence.`, ...gaps].join(' '),
    };
  }
  const line = aiReportLine(mine, gaps);
  return { ...meta, state: line.state, reason: line.reason, lines: [line] };
}

/** The half-open [start, end) ISO bounds of a 'YYYY-Qn' period. */
function quarterBounds(period: string): [string, string] {
  const m = /^(\d{4})-Q([1-4])$/.exec(String(period || '').trim());
  if (!m) throw new Error(`branchRevenueSummary: ${JSON.stringify(period)} is not a period (YYYY-Qn)`);
  const y = Number(m[1]);
  const q = Number(m[2]) - 1;
  return [
    new Date(Date.UTC(y, q * 3, 1)).toISOString(),
    new Date(Date.UTC(y, q * 3 + 3, 1)).toISOString(),
  ];
}

/**
 * Store the promo ceiling HQ pushed, as a dated copy (migration 256).
 *
 * `issued_cents` IS LEFT ALONE. The branch owns that figure — it issues the
 * codes — and a push that reset it to HQ's last-known value would erase the
 * branch's own count every time HQ changed the ceiling.
 */
export async function applyPromoCeiling(
  env: Env, c: { period: string; ceiling_cents: number; currency: string; pushed_at: string },
): Promise<{ ok: true }> {
  if (!branchOf(env)) throw new Error('applyPromoCeiling is only live on a branch');
  await env.DB.prepare(
    `INSERT INTO branch_promo_ceiling (id, period, ceiling_cents, currency, pushed_at, updated_at)
     VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       period = excluded.period, ceiling_cents = excluded.ceiling_cents,
       currency = excluded.currency, pushed_at = excluded.pushed_at,
       updated_at = excluded.updated_at`,
  ).bind(
    String(c.period), Math.trunc(Number(c.ceiling_cents) || 0),
    String(c.currency || 'EUR').toUpperCase().slice(0, 3),
    String(c.pushed_at), new Date().toISOString(),
  ).run();
  return { ok: true };
}

/**
 * Store the master template library HQ pushed, as a dated copy (migration 268,
 * D147).
 *
 * THE WHOLE LIBRARY IS ONE PUSH, AND THAT IS WHAT MAKES WITHDRAWAL POSSIBLE.
 * `applyPromoCeiling` above upserts one row and can stop there because there is
 * only ever one. A library is a SET, so a push that only ever inserted and
 * updated would leave a template HQ archived-and-removed on the branch forever,
 * and the branch would go on offering a document HQ has withdrawn. So the write
 * is a reload — empty, then insert what HQ sent — in one `DB.batch`, which runs
 * as a single transaction: the DELETE only takes effect if every INSERT after
 * it does, so a push that fails part-way leaves the previous library standing
 * rather than an empty picker.
 *
 * AN EMPTY PUSH IS A REAL PUSH. HQ sending zero templates means HQ's library is
 * empty, which is a true statement about HQ and must reach the branch; the row
 * this writes into `branch_templates_sync` is what lets the page tell "HQ has
 * nothing" apart from "HQ has never pushed". Those are different sentences and
 * only one of them is about HQ.
 *
 * `pushed_at` IS HQ'S STAMP, never this database's write time — migration 256's
 * rule, so an "as of" never gets younger than the fact it reports.
 */
export async function applyTemplateCopy(
  env: Env,
  p: { templates: Array<Record<string, unknown>>; pushed_at: string },
): Promise<{ ok: true; stored: number; withdrawn: number }> {
  if (!branchOf(env)) throw new Error('publishTemplate is only live on a branch');

  const pushedAt = String(p?.pushed_at || new Date().toISOString());
  const now = new Date().toISOString();

  // Coerced at the boundary, the way every other apply* here does it: the
  // caller is another Worker in the same account, which makes it trusted for
  // authorisation and not for arithmetic.
  const rows = (Array.isArray(p?.templates) ? p.templates : [])
    .map((t) => ({
      slug: String((t as any)?.slug || '').trim().slice(0, 120),
      title: String((t as any)?.title || '').trim().slice(0, 300),
      category: String((t as any)?.category || '').trim().slice(0, 40) || null,
      version: Math.max(1, Math.trunc(Number((t as any)?.version) || 1)),
    }))
    .filter((t) => t.slug && t.title);

  // WHAT FELL OUT OF THE PUSH, COMPUTED AS A SET DIFFERENCE IN JS.
  //
  // Two SQL forms were tried first and both are wrong here. `DELETE … WHERE
  // slug NOT IN (…)` builds its placeholder list with `${…}`, which lands in
  // the query TEXT where no binding protects it — `check-sql-prepare` refuses
  // it, correctly. And `DELETE … WHERE updated_at < ?` against this push's own
  // stamp looks exact and is not: two pushes inside the same millisecond share
  // a stamp, the comparison is false for every row, and NOTHING is withdrawn.
  // That is a silently inert sweep, and the test that caught it was flaky
  // rather than failing — which is worse than either.
  //
  // So the write is a reload — empty the table, insert what HQ sent — and the
  // count is arithmetic on two sets. `DB.batch` runs its statements in one
  // transaction, so a push that fails part-way rolls back rather than leaving
  // the picker empty; the DELETE can only take effect if every INSERT after it
  // does too.
  const existing = await env.DB.prepare('SELECT slug FROM branch_templates').all<{ slug: string }>();
  const incoming = new Set(rows.map((t) => t.slug));
  const withdrawn = (existing.results || []).filter((r) => !incoming.has(String(r.slug))).length;

  const statements = [
    env.DB.prepare('DELETE FROM branch_templates'),
    ...rows.map((t) => env.DB.prepare(
      `INSERT INTO branch_templates (slug, title, category, version, pushed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(t.slug, t.title, t.category, t.version, pushedAt, now)),
    // The sync row, so "HQ pushed an empty library" is distinguishable from
    // "HQ has never pushed". In the SAME batch as the library: a stamp that
    // survived a failed library write would date a library that is not there.
    env.DB.prepare(
      `INSERT INTO branch_templates_sync (id, pushed_at, count, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         pushed_at = excluded.pushed_at, count = excluded.count, updated_at = excluded.updated_at`,
    ).bind(pushedAt, rows.length, now),
  ];

  await env.DB.batch(statements);
  return { ok: true, stored: rows.length, withdrawn };
}


/**
 * Store the anonymised benchmarks HQ pushed, as a dated copy (migration 256,
 * D148).
 *
 * MIGRATION 256 CREATED THIS TABLE AND NOTHING EVER WROTE TO IT (#252). The
 * shape is `applyTemplateCopy`'s above and for the same reason: a benchmark set
 * is a SET, so a push that only upserted could never retire a metric HQ stopped
 * publishing — and a metric HQ withheld because it fell below the k-threshold
 * is exactly the one that must disappear from the screen rather than linger at
 * its last value. The write is a reload of THIS PERIOD, in one `DB.batch`.
 *
 * SCOPED TO THE PERIOD, NOT THE WHOLE TABLE. `branch_benchmarks` is keyed on
 * `metric_key` alone (migration 256), so a period is a property of the row
 * rather than part of its identity: HQ publishes one period at a time and the
 * table holds the latest. Deleting only this period's rows would therefore
 * leave last quarter's medians standing beside this quarter's under the same
 * keys — which is not a thing the primary key allows. So the reload clears the
 * table and writes what HQ sent, and `period` is what the screen prints beside
 * the tick.
 *
 * `pushed_at` IS HQ'S STAMP, never this database's write time — migration 256's
 * own rule, so a median's age is the age of the computation and not of the row.
 */
export async function applyBenchmarks(
  env: Env,
  p: { rows: Array<Record<string, unknown>>; period: string; pushed_at: string },
): Promise<{ ok: true; stored: number }> {
  if (!branchOf(env)) throw new Error('applyBenchmarks is only live on a branch');

  const pushedAt = String(p?.pushed_at || new Date().toISOString());
  const now = new Date().toISOString();
  const period = String(p?.period || '');

  const rows = (Array.isArray(p?.rows) ? p.rows : [])
    .map((r) => ({
      metric_key: String((r as any)?.metric_key || '').trim().slice(0, 80),
      label: String((r as any)?.label || '').trim().slice(0, 200),
      median_value: Number((r as any)?.median_value),
      unit: String((r as any)?.unit || '').trim().slice(0, 40),
      n_branches: Math.trunc(Number((r as any)?.n_branches) || 0),
      period: String((r as any)?.period || period).trim().slice(0, 20),
    }))
    // A ROW WITHOUT ITS `n` IS DROPPED, not stored with a zero. The count is
    // what lets the screen say "of N branches" instead of implying a population
    // it does not know — migration 256 says so in as many words — so a median
    // that arrives without one is not publishable at all.
    .filter((r) => r.metric_key && Number.isFinite(r.median_value) && r.n_branches > 0);

  await env.DB.batch([
    env.DB.prepare('DELETE FROM branch_benchmarks'),
    ...rows.map((r) => env.DB.prepare(
      `INSERT INTO branch_benchmarks
         (metric_key, label, median_value, unit, n_branches, period, pushed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(r.metric_key, r.label, r.median_value, r.unit, r.n_branches, r.period, pushedAt, now)),
  ]);

  return { ok: true, stored: rows.length };
}

/* ------------------------------------------------------------------ *
 * The branch's own escalation lane (D112)                             *
 * ------------------------------------------------------------------ */

export type BranchEscalationRow = {
  id: number;
  hq_uid: string | null;
  kind: string;
  subject: string;
  subject_ref: string | null;
  /** D275 — `localises`, `changes`, or null: not recorded (every row before migration 296). */
  relation: string | null;
  detail: string | null;
  raised_by_name: string | null;
  status: string;
  delivery_error: string | null;
  hq_decision?: string | null;
  due_at: string | null;
  answer: string | null;
  answered_by_name: string | null;
  answered_at: string | null;
  pushed_at: string | null;
  created_at: string;
};

/**
 * Store HQ's decision on an escalation this branch raised (migration 261).
 *
 * MATCHED ON `hq_uid`, WHICH IS HQ'S OWN. The branch's row id means nothing at
 * HQ, so a push keyed on it would be a push into a row number that happens to
 * exist here — on the wrong escalation, silently. A push for a uid this branch
 * has no row for is reported rather than inserted: a branch inventing a local
 * row from a push would show an escalation nobody here raised.
 *
 * `pushed_at` IS HQ'S STAMP, not this database's write time, so "as of" never
 * gets younger than the decision it reports (migration 256's rule).
 */
export async function applyEscalationAnswer(
  env: Env,
  a: {
    hq_uid: string; answer: string; answered_by_name: string;
    answered_at: string; status: string; pushed_at: string;
  },
): Promise<{ ok: boolean; reason?: string }> {
  if (!branchOf(env)) throw new Error('applyEscalationAnswer is only live on a branch');

  const uid = String(a?.hq_uid ?? '').trim();
  if (!uid) throw new Error('applyEscalationAnswer: hq_uid is required');

  const res = await env.DB.prepare(
    `UPDATE branch_escalations
        SET answer = ?, answered_by_name = ?, answered_at = ?, status = ?,
            pushed_at = ?, updated_at = ?,
            detail = CASE WHEN kind = 'program_grant' AND substr(detail, 1, 5) = '{"v":' AND json_valid(detail)
                     THEN CASE WHEN json_extract(detail, '$.v') = ? THEN json_set(detail, '$.hq_decision', ?) ELSE detail END
                     ELSE detail END
      WHERE hq_uid = ?`,
  ).bind(
    String(a.answer ?? '').slice(0, 4000),
    String(a.answered_by_name ?? '').slice(0, 200) || null,
    String(a.answered_at ?? ''),
    // The branch stores two states. A pushed status other than 'open' is
    // decided here, including a 'withdrawn' an older HQ might still send.
    // That word is the branch taking its request back, not one of HQ's
    // decisions; collapsing it keeps this CHECK from growing a second list.
    String(a.status ?? '') === 'open' ? 'open' : 'answered',
    String(a.pushed_at ?? ''), nowIso(), REQUEST_FORMAT,
    // The existing branch status collapses all final decisions into "answered". Keep HQ's word
    // alongside this structured program request so a decline cannot look like a grant approval.
    ['answered', 'declined', 'withdrawn'].includes(a.status) ? a.status : null, uid,
  ).run();

  const changed = Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0);
  if (!changed) {
    return {
      ok: false,
      reason: `This branch has no escalation with HQ uid ${uid}, so there is nothing to answer. `
        + 'The row is not created from the push: a local row invented here would show an '
        + 'escalation nobody at this branch raised.',
    };
  }

  // D799 — THE RAISER IS TOLD, HERE. Their account is on this database, which
  // HQ cannot write, so the branch writes the bell notice when the decision
  // lands. Best effort: a notice that did not land does not undo the decision.
  try {
    const row = await env.DB.prepare(
      `SELECT hq_uid AS uid, kind, subject, status, answer, raised_by_user_id
         FROM branch_escalations WHERE hq_uid = ?`,
    ).bind(uid).first<{
      uid: string; kind: string; subject: string; status: string; answer: string | null; raised_by_user_id: number | null;
    }>();
    if (row) await notifyRequestAnswer(env, { ...row, status: String(a.status ?? '') === 'declined' ? 'declined' : row.status });
  } catch { /* the decision is stored; the notice is best effort */ }
  return { ok: true };
}

/** S3's To-HQ lane: what this branch raised, newest first, with the SLA band. */
export async function branchEscalations(
  env: Env, limit = 50, program: string | null = null,
): Promise<BranchAnswer<{ items: Array<BranchEscalationRow & { sla: 'ok' | 'due_soon' | 'past' }>; complete: boolean }>> {
  const code = requireBranch(env);
  const cap = Math.max(1, Math.min(200, Number(limit) || 50));
  const rows = await env.DB.prepare(
    `SELECT id, hq_uid, kind, subject, subject_ref, relation, detail, raised_by_name, status,
            delivery_error, due_at, answer, answered_by_name, answered_at, pushed_at, created_at,
            CASE WHEN kind = 'program_grant' AND json_valid(detail) THEN json_extract(detail, '$.hq_decision') END AS hq_decision
       FROM branch_escalations
      WHERE (? IS NULL OR (kind IN ('program_grant', 'program_terms_change', 'program_end')
          AND CASE WHEN substr(detail, 1, 5) = '{"v":' AND json_valid(detail)
               THEN json_extract(detail, '$.v') = ? AND json_extract(detail, '$.request.program') = ? ELSE 0 END))
      ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(program, REQUEST_FORMAT, program, cap + 1).all<BranchEscalationRow>();

  const now = Date.now();
  return {
    branch: code,
    as_of: nowIso(),
    // THE SAME BAND FUNCTION HQ USES, imported rather than restated — two
    // definitions of "past SLA" is how the two tiers come to disagree about
    // which items are late.
    complete: (rows.results || []).length <= cap,
    items: (rows.results || []).slice(0, cap).map((r) => ({ ...r, sla: escalationSlaBand(r, now) })),
  };
}

/* ------------------------------------------------------------------ *
 * H24 — which funds a deployment runs (D245)                          *
 * ------------------------------------------------------------------ */

/** How many funds one registry read lists before it says it stopped. */
export const FUNDS_REGISTRY_CAP = 200;

/** The GP-of-record fields F10 names, in the canvas's order (`emptyGP`). */
export const GP_RECORD_FIELDS = ['gp_name', 'gp_title', 'gp_entity', 'fund_admin', 'auditor'] as const;
export type GpRecordField = typeof GP_RECORD_FIELDS[number];

/**
 * F10's honesty states for one fund, computed on the database that holds it.
 * Booleans, field names and a period label — FUND-LEVEL FACTS ONLY, never a
 * person's name, email or anything about an LP (the RPC takes no secret).
 */
export type RegistryFlags = {
  /** `gp_user_id` is null: the fund exists, and cannot issue an LPA (D370). */
  no_gp_of_record: boolean;
  /** `custodian` holds a non-blank value. */
  custodian_recorded: boolean;
  /** Which of GP_RECORD_FIELDS are unset or blank, in that order. */
  gp_fields_unset: GpRecordField[];
  /** `lpa_doc_id` is set. The document's own status is not read. */
  lpa_on_file: boolean;
  /**
   * The newest DRAFT period when it is newer than the newest issued one (or
   * none has issued); null when there is no such draft. Absent when the
   * periods could not be read — see `periods_available`.
   */
  draft_not_issued?: { period: string; period_end: string } | null;
};

export type RegistryFund = {
  id: number;
  name: string;
  /** The fund's stage, as `vc_funds.status` stores it. */
  status: string;
  /** `vc_funds.vintage_year`, or null when none is recorded. */
  vintage_year: number | null;
  /** The GP's legal entity (migration 163), or null when none is recorded. */
  gp_entity: string | null;
  /**
   * The committed figure, in minor units of a currency NOTHING RECORDS: no
   * fund table has a currency column. Null when neither store holds one.
   */
  committed_minor: number | null;
  /** Which column the figure came from, so the page can say so. */
  committed_source: 'fund_size_cents' | 'total_commitment' | null;
  /**
   * The newest ISSUED report period, null when none has issued. Absent (not
   * null) when the periods could not be read — see `periods_available`.
   */
  last_issued?: { period: string; period_end: string; issued_at: string | null } | null;
  /**
   * Σ every call line on the fund, in the same unrecorded minor units. Absent
   * when the call lines could not be read — see `calls_available`.
   */
  called_minor?: number;
  /**
   * called ÷ committed, both this fund's own figures in its own currency.
   * Null when no committed figure is recorded; absent when the calls could
   * not be read.
   */
  called_ratio?: number | null;
  /** Σ PAID distributions. Absent when they could not be read. */
  distributed_minor?: number;
  /**
   * distributed ÷ called. Null when nothing has been called; absent when
   * either sum could not be read.
   */
  dpi?: number | null;
  /**
   * D376 — the jurisdiction of the fund's vehicle entity (`vc_funds.
   * vehicle_entity_id`, migration 314). Null when no vehicle is linked or it
   * records none; absent when the entities could not be read.
   */
  jurisdiction?: string | null;
  /** The same, for the fund's linked GP entity (`gp_entity_id`). */
  gp_entity_jurisdiction?: string | null;
  /**
   * D417 — the earliest OPEN filing deadline across the fund's linked GP and
   * vehicle entities (F2's store, migration 374): its kind, its date and the
   * days left (negative when overdue). Null when neither entity has an open,
   * dated obligation or none is linked; absent when the store could not be
   * read — see `obligations_available`. No title or note crosses the RPC.
   */
  next_obligation?: { kind: string; due_date: string; days_left: number } | null;
  flags: RegistryFlags;
};

export type FundsRegistry = {
  funds: RegistryFund[];
  /** False when the list was cut at FUNDS_REGISTRY_CAP. */
  complete: boolean;
  periods_available: boolean;
  periods_reason?: string;
  calls_available: boolean;
  calls_reason?: string;
  distributions_available: boolean;
  distributions_reason?: string;
  entities_available: boolean;
  entities_reason?: string;
  obligations_available: boolean;
  obligations_reason?: string;
};

const blank = (v: unknown) => typeof v !== 'string' || v.trim() === '';
const readError = (e: unknown) => String((e as Error)?.message || e).slice(0, 200);

/**
 * D245 — the funds THIS database holds, for HQ's registry (canvas H24).
 * D375 — and what HQ's oversight view needs of each (Fabric F6 and F10).
 *
 * TIER-NEUTRAL ON PURPOSE. A branch answers it over `fundsRegistry`, and HQ
 * reads its own row through the same function, so the "HQ" row and a branch's
 * rows are one definition of what a registry row is. Which branch a fund
 * belongs to is not a column — no fund table carries a branch, a licence or a
 * territory — it is WHICH DATABASE answered.
 *
 * FUND-LEVEL FACTS ONLY. The RPC takes no secret, so what it returns is what
 * any Worker in the account may read: each fund's own figures, stage, vintage
 * and flags. Never an LP's name, email or per-LP figure, and never the GP's
 * name or email — F10 needs to know THAT `gp_name` is unset, not what it says.
 *
 * COMMITTED IS THE FUNDS PRODUCT'S OWN FIGURE. `rollUpFundRow` already decides
 * it — `fund_size_cents` once set, else the legacy `total_commitment` dollars —
 * so this asks it rather than restating the rule. Both columns default to 0,
 * so 0 in both cannot be told apart from "never set": that reads as null, not
 * recorded, rather than as a fund with nothing committed. The unit is minor
 * units of a currency that is NOT recorded: there is no currency column, so
 * the figure travels with its unit stated as unknown and nothing sums it.
 *
 * CALLED IS THE CALL LEDGER'S FIGURE (D371). Each line's owed cents, exact on
 * a line written since migration 312 and rounded from its dollars before it —
 * the same expression as `OWED_CENTS_SQL` in services/fundCallLedger.ts — summed
 * per fund as `readFundCalls` sums `called_cents`. Called ÷ committed divides
 * one fund's two figures in that fund's own currency, so it is a real ratio
 * even though neither figure's currency is recorded.
 *
 * EACH SECOND TABLE IS ITS OWN READ. Report periods, call lines,
 * distributions and (D376) the linked entities each answer or fail alone; a failure leaves the funds
 * answering, with that field absent and a reason on the registry — unknown,
 * never "none" and never 0.
 */
export async function readFundsRegistry(env: Env): Promise<FundsRegistry> {
  const rows = await env.DB.prepare(
    `SELECT id, name, status, vintage_year, fund_size_cents, total_commitment,
            gp_user_id, gp_name, gp_title, gp_entity, fund_admin, auditor, custodian, lpa_doc_id
       FROM vc_funds
      ORDER BY name COLLATE NOCASE, id
      LIMIT ?`,
  ).bind(FUNDS_REGISTRY_CAP + 1).all<{
    id: number; name: string; status: string | null; vintage_year: number | null;
    fund_size_cents: number | null; total_commitment: number | null;
    gp_user_id: number | null; gp_name: string | null; gp_title: string | null; gp_entity: string | null;
    fund_admin: string | null; auditor: string | null; custodian: string | null; lpa_doc_id: number | null;
  }>();
  const all = rows.results || [];
  const complete = all.length <= FUNDS_REGISTRY_CAP;
  const kept = complete ? all : all.slice(0, FUNDS_REGISTRY_CAP);

  const funds: RegistryFund[] = kept.map((r) => {
    const committed = rollUpFundRow({
      id: r.id, name: r.name, vintage_year: null, status: String(r.status || ''),
      total_commitment: r.total_commitment, fund_size_cents: r.fund_size_cents,
      deployed_capital: null, lp_rows: null, called_dollars: null, distributed_cents: null,
      management_fee: null, carried_interest: null,
    }).committed_cents;
    const source = Number(r.fund_size_cents) > 0
      ? 'fund_size_cents' as const
      : Number(r.total_commitment) > 0 ? 'total_commitment' as const : null;
    const gp = typeof r.gp_entity === 'string' ? r.gp_entity.trim() : '';
    const vintage = Number(r.vintage_year);
    return {
      id: Number(r.id),
      name: String(r.name),
      status: String(r.status || ''),
      vintage_year: r.vintage_year != null && Number.isInteger(vintage) && vintage > 0 ? vintage : null,
      gp_entity: gp || null,
      committed_minor: source ? committed : null,
      committed_source: source,
      flags: {
        no_gp_of_record: r.gp_user_id == null,
        custodian_recorded: !blank(r.custodian),
        gp_fields_unset: GP_RECORD_FIELDS.filter((k) => blank(r[k])),
        lpa_on_file: r.lpa_doc_id != null,
      },
    };
  });

  let periodsAvailable = true;
  let periodsReason: string | undefined;
  let callsAvailable = true;
  let callsReason: string | undefined;
  let distributionsAvailable = true;
  let distributionsReason: string | undefined;
  let entitiesAvailable = true;
  let entitiesReason: string | undefined;
  let obligationsAvailable = true;
  let obligationsReason: string | undefined;
  if (funds.length) {
    try {
      // The newest period of each STATUS per fund: the issued one is the last
      // issue, and a draft newer than it is F10's "drafted, not issued".
      const latest = await env.DB.prepare(
        `SELECT fund_id, status, period, period_end, issued_at FROM (
           SELECT fund_id, status, period, period_end, issued_at,
                  ROW_NUMBER() OVER (PARTITION BY fund_id, status ORDER BY period_end DESC, id DESC) AS rn
             FROM fund_report_periods
            WHERE status IN ('issued', 'draft')
         ) WHERE rn = 1`,
      ).all<{ fund_id: number; status: string; period: string; period_end: string; issued_at: string | null }>();
      const issued = new Map<number, any>();
      const draft = new Map<number, any>();
      for (const p of latest.results || []) (p.status === 'issued' ? issued : draft).set(Number(p.fund_id), p);
      for (const f of funds) {
        const p = issued.get(f.id);
        f.last_issued = p
          ? { period: String(p.period), period_end: String(p.period_end), issued_at: p.issued_at ?? null }
          : null;
        const d = draft.get(f.id);
        f.flags.draft_not_issued = d && (!p || String(d.period_end) > String(p.period_end))
          ? { period: String(d.period), period_end: String(d.period_end) }
          : null;
      }
    } catch (e) {
      periodsAvailable = false;
      periodsReason = 'The fund report periods could not be read on this database, so when each fund '
        + `last issued is unknown rather than never: ${readError(e)}`;
    }

    try {
      const called = await env.DB.prepare(
        `SELECT lp.fund_id AS fund_id,
                SUM(COALESCE(cc.amount_cents, CAST(ROUND(cc.amount * 100) AS INTEGER))) AS called_minor
           FROM capital_calls cc
           JOIN limited_partners lp ON lp.id = cc.limited_partner_id
          GROUP BY lp.fund_id`,
      ).all<{ fund_id: number; called_minor: number | null }>();
      const byFund = new Map((called.results || []).map((x) => [Number(x.fund_id), Number(x.called_minor)]));
      for (const f of funds) {
        // No line on the fund is a real zero: the ledger answered, and nothing is called.
        f.called_minor = byFund.get(f.id) ?? 0;
        f.called_ratio = f.committed_minor == null ? null : ratioOrNull(f.called_minor, f.committed_minor);
      }
    } catch (e) {
      callsAvailable = false;
      callsReason = 'The capital call lines could not be read on this database, so how much of each fund '
        + `is called is unknown rather than nothing: ${readError(e)}`;
    }

    try {
      const paid = await env.DB.prepare(
        `SELECT fund_id, SUM(amount_cents) AS distributed_minor
           FROM fund_distributions
          WHERE status = 'paid'
          GROUP BY fund_id`,
      ).all<{ fund_id: number; distributed_minor: number | null }>();
      const byFund = new Map((paid.results || []).map((x) => [Number(x.fund_id), Number(x.distributed_minor)]));
      for (const f of funds) {
        f.distributed_minor = byFund.get(f.id) ?? 0;
        if (f.called_minor !== undefined) f.dpi = ratioOrNull(f.distributed_minor, f.called_minor);
      }
    } catch (e) {
      distributionsAvailable = false;
      distributionsReason = 'The fund distributions could not be read on this database, so what each fund '
        + `has paid out is unknown rather than nothing: ${readError(e)}`;
    }

    // D376 — a fund's jurisdiction is its vehicle entity's, and its GP's is
    // the GP entity's (migration 314's two links). Only the jurisdiction
    // leaves: no entity name, number, agent or officer crosses the RPC.
    try {
      const linked = await env.DB.prepare(
        `SELECT f.id AS fund_id, ve.jurisdiction AS vehicle_jurisdiction, ge.jurisdiction AS gp_jurisdiction
           FROM vc_funds f
           LEFT JOIN entities ve ON ve.id = f.vehicle_entity_id
           LEFT JOIN entities ge ON ge.id = f.gp_entity_id`,
      ).all<{ fund_id: number; vehicle_jurisdiction: string | null; gp_jurisdiction: string | null }>();
      const byFund = new Map((linked.results || []).map((x) => [Number(x.fund_id), x]));
      for (const f of funds) {
        const x = byFund.get(f.id);
        f.jurisdiction = x && !blank(x.vehicle_jurisdiction) ? String(x.vehicle_jurisdiction).trim() : null;
        f.gp_entity_jurisdiction = x && !blank(x.gp_jurisdiction) ? String(x.gp_jurisdiction).trim() : null;
      }
    } catch (e) {
      entitiesAvailable = false;
      entitiesReason = 'The fund entities could not be read on this database, so each fund\'s jurisdiction '
        + `is unknown rather than unrecorded: ${readError(e)}`;
    }

    // D417 — the next filing deadline, from F2's store. Its own read: a
    // database without migration 374 still answers, with this unknown.
    try {
      const next = await nextObligationsByFund(env, new Date().toISOString().slice(0, 10));
      for (const f of funds) f.next_obligation = next.get(f.id) ?? null;
    } catch (e) {
      obligationsAvailable = false;
      obligationsReason = 'The entity obligations could not be read on this database, so each fund\'s next '
        + `filing deadline is unknown rather than none: ${readError(e)}`;
    }
  }

  return {
    funds,
    complete,
    periods_available: periodsAvailable,
    ...(periodsReason ? { periods_reason: periodsReason } : {}),
    calls_available: callsAvailable,
    ...(callsReason ? { calls_reason: callsReason } : {}),
    distributions_available: distributionsAvailable,
    ...(distributionsReason ? { distributions_reason: distributionsReason } : {}),
    entities_available: entitiesAvailable,
    ...(entitiesReason ? { entities_reason: entitiesReason } : {}),
    obligations_available: obligationsAvailable,
    ...(obligationsReason ? { obligations_reason: obligationsReason } : {}),
  };
}

/**
 * The branch's answer to HQ's `fundsRegistry` call: its own funds, stamped
 * with its code and the time it read them. A READ, SO IT TAKES NO SECRET — the
 * rule `rpc/index.ts`'s header gives for `overview` and `searchAccounts`:
 * "callable by any Worker in the account" costs at most a read of fund names
 * and figures HQ may already see, which is the class's accepted exposure.
 */
export async function branchFundsRegistry(env: Env): Promise<BranchAnswer<FundsRegistry>> {
  const branch = requireBranch(env);
  const read = await readFundsRegistry(env);
  return { branch, as_of: nowIso(), ...read };
}

/**
 * D483 — this branch's referral decision ages, for HQ's H15.
 *
 * The same read the branch's own Analytics page uses
 * (`services/approvalAge.ts`), so the median HQ prints for this branch is the
 * one this branch prints. Only durations travel: no submission id, account or
 * name. No secret, on `rpc/index.ts`'s rule for reads: "callable by any Worker
 * in the account" costs at most a list of anonymous hours. D10429 adds the LP
 * and cohort application lanes' first-decision hours on the same terms.
 */
export async function branchApprovalAges(
  env: Env,
): Promise<BranchAnswer<{ window_days: number; referrals: ReferralAges; applications: ApplicationAges[] }>> {
  const branch = requireBranch(env);
  const nowMs = Date.now();
  return {
    branch,
    as_of: new Date(nowMs).toISOString(),
    window_days: DECISION_WINDOW_DAYS,
    referrals: await referralAges(env, nowMs),
    // D10429: LP and cohort first-decision hours, durations only.
    applications: await applicationAges(env, nowMs),
  };
}

/**
 * D486 — this branch's activation funnel by creation week, for HQ's H15.
 * Counts only (`services/activationFunnel.ts` says what travels). A read, so
 * no secret, on `rpc/index.ts`'s rule.
 */
export async function branchActivation(env: Env): Promise<BranchAnswer<{ activation: ActivationRead }>> {
  const branch = requireBranch(env);
  const nowMs = Date.now();
  return { branch, as_of: new Date(nowMs).toISOString(), activation: await activationFunnel(env, nowMs) };
}

/**
 * D893 (#2662) — Admin › Insights over this branch's own database, for HQ's
 * Super Admin scope. The same read HQ makes over its own (`load`, #2660's
 * loader), with the contract's parameters only, and counts only: the read is
 * stripped of every personal key before it leaves (`countsOnly`). A read, so
 * no secret, on `rpc/index.ts`'s rule.
 */
export async function branchInsights(
  env: Env,
  params: unknown,
  load: InsightsLoader,
): Promise<BranchAnswer<{ insights: Record<string, unknown> }>> {
  const branch = requireBranch(env);
  const query = params && typeof params === 'object' ? params as Record<string, string | undefined> : {};
  const read = await load(env, insightsParams(query));
  return { branch, as_of: nowIso(), insights: countsOnly(read) as Record<string, unknown> };
}

/**
 * D954 (#2787) — Admin › Programs' catalogue over this branch's own database,
 * for HQ's Super Admin scope. The same read HQ makes over its own (`load`),
 * with the contract's parameters only, and counts only: stripped of every
 * personal key before it leaves (`countsOnly`), so it answers program keys and
 * counts and HQ adds the names from its registry. A read, so no secret.
 */
export async function branchPrograms(
  env: Env,
  params: unknown,
  load: ProgramsLoader,
): Promise<BranchAnswer<{ programs: Record<string, unknown> }>> {
  const branch = requireBranch(env);
  const query = params && typeof params === 'object' ? params as Record<string, string | undefined> : {};
  const read = await load(env, programsParams(query));
  return { branch, as_of: nowIso(), programs: countsOnly(read) as Record<string, unknown> };
}

/**
 * D487 — HQ's published games, pushed whole; `services/gameLibrary.ts` says
 * what is stored and what is withdrawn. An HQ-authored push, so no secret, on
 * `rpc/index.ts`'s rule for `publishTemplate`.
 */
export async function applyGames(env: Env, p: GameSet) {
  if (!branchOf(env)) throw new Error('publishGames is only live on a branch');
  return applyGameSet(env, p);
}

/** D487 — which games this branch holds and each one's completed runs, for H18. A read, no secret. */
export async function branchGameHoldings(env: Env): Promise<BranchAnswer<{ holdings: GameHoldings }>> {
  const branch = requireBranch(env);
  return { branch, as_of: nowIso(), holdings: await readGameHoldings(env) };
}

/**
 * D485 — the tickets this branch's administrators filed on its own host, for
 * HQ · Support (H22). `readBranchAdminTickets` says whose and what travels.
 * A read, so no secret, on `rpc/index.ts`'s rule: HQ's Super Admin page is
 * the reader, and the class's accepted exposure is a read of branch data.
 */
export async function branchOpenTickets(
  env: Env,
): Promise<BranchAnswer<{ tickets: BranchTicketsRead; sla_policy: SlaPolicyVersionRead }>> {
  const branch = requireBranch(env);
  // D5032 (#5032) — and which version of HQ's SLA policy this branch bands its
  // tickets with, so HQ · Support can say which branches are current. A
  // branch on an older deploy omits the key, and HQ reads that as unreported.
  const [tickets, slaPolicy] = await Promise.all([readBranchAdminTickets(env), readSlaPolicyVersion(env)]);
  return { branch, as_of: nowIso(), tickets, sla_policy: slaPolicy };
}

/* ------------------------------------------------------------------ *
 * The cross-host support session (D120)                               *
 * ------------------------------------------------------------------ */

/**
 * Verify that the caller really is HQ.
 *
 * THIS IS THE ONE AUTHENTICATED THING ON `HqEntrypoint`, AND IT HAD TO BE. Read
 * `rpc/index.ts`'s header: *"An entrypoint is callable by any Worker in the
 * account."* For `health`, `overview` and the `apply*` pushes that is tolerable
 * — the worst a rogue Worker in our own account achieves is reading branch data
 * or overwriting a licence copy with another licence copy. Opening a session as
 * an arbitrary user is a different kind of thing entirely, so it does not get
 * to rely on the same assumption.
 *
 * THE MIRROR IMAGE OF `authenticateBranch`, AND SET UP THE SAME WAY.
 * `branch-provision.yml` generates `HQ_RPC_SECRET` once, puts the plaintext on
 * HQ and the digest on the branch as `HQ_RPC_SECRET_HASH`. Both halves are
 * written by the same run, which is the point: pushing the hash over
 * `applyLicence` at runtime would mean using the unauthenticated channel to
 * establish the authentication for it.
 *
 * A BRANCH WITH NO HASH REFUSES. Same default as the other direction and for
 * the same reason — a null means nobody has provisioned this leg, which is
 * exactly when a default-open turns the control off on the deployments nobody
 * has audited.
 *
 * WHAT IT DOES NOT ESTABLISH, stated because the gap is the whole design: the
 * secret proves the call came from HQ's Worker. It proves nothing about the
 * person. `requireFactor(c,'totp')`, `requireStepUp(c)` and `requireAdmin(c)`
 * are facts about an HQ operator's browser session, and a branch cannot see a
 * session on another host at all. HQ's own route runs all three BEFORE it
 * reaches the binding; the branch's trust in that is exactly what this secret
 * buys, and nothing more.
 */
export async function authenticateHq(env: Env, secret: string): Promise<string> {
  const code = requireBranch(env);
  const verdict = await verifySecret(secret, env.HQ_RPC_SECRET_HASH);
  if (verdict === 'no_hash') {
    throw new Error(
      `rpc: ${code} has no HQ_RPC_SECRET_HASH, so a call claiming to be HQ cannot be verified. `
      + 'Re-run branch-provision.yml for this code, or set the hash from the HQ_RPC_SECRET the '
      + 'provisioning run generated.',
    );
  }
  if (verdict === 'no_secret') throw new Error('rpc: HQ presented no secret');
  if (verdict !== 'ok') throw new Error('rpc: HQ presented the wrong secret');
  return code;
}

/** Minutes a support session lasts, and the window to redeem the code. */
export const SUPPORT_SESSION_MINUTES = 30;
export const SUPPORT_CODE_TTL_MINUTES = 5;
/** The one reason length, enforced at HQ and again here. */
export const SUPPORT_REASON_MIN = 10;

export type SupportSessionRequest = {
  hq_actor_name: string;
  /** HQ's own user id, carried as OPAQUE TEXT for HQ's audit trail. Never joined. */
  hq_actor_ref?: string | null;
  target_user_id: number;
  reason: string;
};

export type SupportSessionOffer = {
  code: string;
  expires_at: string;
  redeem_path: string;
  /** D441 — whether the notice reached the person's inbox. Reported, never assumed. */
  target_notified: boolean;
  target: { id: number; name: string | null; email: string | null; role: string };
};

/** 48 hex characters from the CSPRNG — the code IS the credential for its window. */
function newHandoffCode(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Authorise HQ to open a support session on this branch, and hand back a
 * one-time code.
 *
 * NAMED FOR WHAT IT DOES. Plan F.5 called this `mintSupportSession`; it does
 * not mint a session. The JWT is created at redeem (see `redeemSupportCode`),
 * which buys two things worth the rename: no bearer credential is ever stored
 * at rest, and the 30-minute clock starts when the operator actually begins
 * rather than when HQ pressed a button and walked away.
 *
 * THE THREE RULES THE BRANCH CAN ACTUALLY CHECK, and they are checked here
 * rather than trusted from HQ — not because HQ is suspected, but because a
 * caller-side-only rule is a convention and this side is where the row gets
 * written:
 *   1. the reason, >= 10 characters, the same bar `admin.ts` sets locally;
 *   2. the target exists on THIS branch and is active;
 *   3. the target is not carrying a `super_admins` row.
 *
 * WHY (3) READS THE TABLE DIRECTLY INSTEAD OF ASKING `isSuperAdmin`. On a
 * branch `hydrateSuperAdmin` returns 0 unconditionally and never queries
 * (D106) — that one line is what closes HQ's console on a subsidiary. So a
 * holder-vs-holder check written the way `admin.ts:1471` writes it would be a
 * branch that can never fire: it would read 0 for every target, including the
 * one case worth catching. `loadSuperAdminFlag` asks the table, so the guard is
 * real. And the case IS worth catching: D106's own header says one
 * `INSERT INTO super_admins` on a branch database is the escalation the
 * deployment-level refusal exists to survive. A row there means something is
 * wrong with this database; opening a session as that account is not the move.
 *
 * THE OTHER HALF OF `admin.ts`'s HOLDER RULE DOES NOT TRANSFER, and pretending
 * it did would be the misleading kind of thoroughness. At HQ the rule is "only
 * a Super Admin may impersonate a Super Admin", which exists because a plain
 * admin borrowing the franchisor's account is an escalation. Across this
 * boundary there is nobody above HQ to escalate to — supporting a branch's own
 * administrator is the ordinary case, not a privilege grab.
 */
/**
 * Tell the account HQ just authorised a session on (D441).
 *
 * Mirrors D248's notice without editing notify.ts. `security` is a critical
 * category, so quiet hours cannot hold it. The session has not started yet —
 * the code is redeemed later — so the sentence says "authorised" and names
 * 30 minutes as the length once it is opened. A failure here is logged and
 * reported as false; it does not fail the authorisation.
 */
async function tellBranchOfSupportSession(
  env: Env, targetId: number, actor: string, reason: string, branch: string,
): Promise<boolean> {
  try {
    const { notify } = await import('../services/notify');
    const rowId = await notify(env, {
      userId: targetId,
      type: 'hq_branch_support_session',
      title: 'Axal VC HQ authorised a support session on your account',
      body: `${actor} authorised a support session on your account on this branch. When they open it, they can see and act as you for ${SUPPORT_SESSION_MINUTES} minutes. The reason they gave: "${reason}". If you did not expect this, sign out everywhere from your Security settings, which ends a session that has started, and contact Axal.`,
      link: '/account/security',
      payload: {
        hq_actor_name: actor,
        reason,
        minutes: SUPPORT_SESSION_MINUTES,
        branch,
      },
      channels: ['in_app', 'email'],
      category: 'security',
    });
    return rowId !== null;
  } catch (e) {
    console.warn('[rpc:openSupportSession] target notice failed', (e as Error).message);
    return false;
  }
}

export async function openSupportSession(
  env: Env, secret: string, req: SupportSessionRequest,
): Promise<BranchAnswer<SupportSessionOffer>> {
  const branch = await authenticateHq(env, secret);

  const reason = String(req?.reason ?? '').trim().slice(0, 200);
  if (reason.length < SUPPORT_REASON_MIN) {
    throw new Error(
      `rpc: a support session needs a reason of at least ${SUPPORT_REASON_MIN} characters, `
      + 'recorded against the session on both sides.',
    );
  }
  const actor = String(req?.hq_actor_name ?? '').trim().slice(0, 200);
  if (!actor) throw new Error('rpc: a support session needs the name of the HQ operator opening it');

  const targetId = Number(req?.target_user_id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw new Error('rpc: a support session needs the id of an account on this branch');
  }
  const target = await env.DB.prepare(
    'SELECT id, name, email, role, is_active FROM users WHERE id = ?',
  ).bind(targetId).first<{ id: number; name: string | null; email: string | null; role: string; is_active: number }>();
  if (!target) throw new Error(`rpc: ${branch} holds no account with id ${targetId}`);
  if (Number(target.is_active ?? 1) === 0) {
    throw new Error(`rpc: account ${targetId} is deactivated on ${branch}, so a session cannot be opened as it`);
  }

  if (await loadSuperAdminFlag(env, targetId)) {
    throw new Error(
      `rpc: account ${targetId} carries a super_admins row on ${branch}. A branch database is `
      + 'bootstrapped past migration 207 and should have none (D106), so this is a state to '
      + 'investigate rather than a session to open.',
    );
  }

  const code = newHandoffCode();
  // THE EXPIRY IS COMPUTED BY SQLITE, NOT BY JAVASCRIPT, AND THIS IS A
  // CORRECTNESS FIX RATHER THAN A STYLE CHOICE. `new Date().toISOString()`
  // produces `2026-09-16T06:55:57.859Z`; `CURRENT_TIMESTAMP` produces
  // `2026-09-16 07:00:57`. Compared as TEXT — which is all SQLite does — the
  // date halves match and position 10 decides it: 'T' (0x54) beats ' ' (0x20),
  // so an ISO string is GREATER than the current timestamp whatever time it
  // carries. Verified rather than reasoned about: a value five minutes past
  // still answered 1 for `e > CURRENT_TIMESTAMP`. A TTL written that way does
  // not expire until the UTC date rolls over.
  //
  // So both sides come from one clock in one format: `datetime('now', …)` here
  // and `expires_at > datetime('now')` at redeem. `RETURNING` hands back the
  // value that was actually stored, so what HQ shows is what the branch will
  // enforce rather than a second computation of the same intent.
  const row = await env.DB.prepare(
    `INSERT INTO support_handoff_codes
       (code_hash, target_user_id, hq_actor_name, hq_actor_ref, reason, expires_at)
     VALUES (?, ?, ?, ?, ?, datetime('now', ?))
     RETURNING expires_at`,
  ).bind(
    await sha256Hex(code), targetId, actor,
    req?.hq_actor_ref == null ? null : String(req.hq_actor_ref).slice(0, 64),
    reason, `+${SUPPORT_CODE_TTL_MINUTES} minutes`,
  ).first<{ expires_at: string }>();
  const expiresAt = row?.expires_at ?? '';

  // The branch's own audit row for the AUTHORISATION. The session itself gets
  // its own row at redeem — the two are different events and an operator who
  // asked for a code and never used it should be visible as exactly that.
  try {
    await env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, ?)`,
    ).bind(
      'hq_support_authorised',
      JSON.stringify({ hq_actor_name: actor, reason, expires_at: expiresAt, branch }),
      `hq:${actor}`.slice(0, 200),
      targetId,
    ).run();
  } catch (e) {
    console.warn('[rpc:openSupportSession] audit row failed', (e as Error).message);
  }

  // D441 — the person on the branch is told. D259 filed this and left it:
  // openSupportSession imported no notify function, so the session was
  // recorded and the account heard nothing. The notice is best-effort.
  // D111: a side effect after a recorded act never turns that act into a
  // failed request. notify.ts is not edited; this calls it.
  const targetNotified = await tellBranchOfSupportSession(env, targetId, actor, reason, branch);

  return {
    code,
    expires_at: expiresAt,
    target_notified: targetNotified,
    // The PATH, not a URL. The branch knows its own hostname from APP_URL, but
    // HQ is the side that has to open the browser and already holds the
    // registry entry — so it builds the link, and there is one place that does.
    //
    // `/support/session`, NOT `/support`: the bare path is already the SPA's
    // help-centre redirect, so a link there would lose the code to /help.
    redeem_path: `/support/session?code=${code}`,
    target: { id: target.id, name: target.name, email: target.email, role: target.role },
    branch,
    as_of: nowIso(),
  };
}

export type RedeemedSupportSession = {
  token: string;
  jti: string;
  expires_at: string;
  reason: string;
  hq_actor_name: string;
  target: { id: number; name: string | null; email: string | null; role: string };
};

/**
 * Swap a one-time code for a session, or refuse.
 *
 * THE CLAIM IS ONE ATOMIC STATEMENT, on the `magic/verify` precedent
 * (`routes/auth.ts:1261`): the `UPDATE … WHERE used_at IS NULL AND expires_at >
 * CURRENT_TIMESTAMP RETURNING …` both consumes the code and tells us whether we
 * were the one who consumed it. A read-then-write would leave a window in which
 * two redeems of the same code both pass, which for a session-minting endpoint
 * is the whole control.
 *
 * `factor = 'hq_support'` IS A REAL GATE, NOT A LABEL. `requireFactor` reads
 * `user_sessions.factor` by jti and fails closed (`auth.ts:708-730`), so a
 * support session satisfies `requireFactor(c,'totp')` nowhere — every branch
 * route behind TOTP or a step-up stays shut to HQ. That is the property worth
 * having, and it costs one column value because the mechanism already exists.
 *
 * NO `impersonated_by` CLAIM, AND THIS IS DELIBERATE. `createJWT` would happily
 * carry one, but the only id HQ could put there is an HQ user id, and
 * `admin_escalations.ts:77-80` already states the rule for this boundary: the
 * two id spaces are unrelated, so an id sent across names whoever holds it
 * locally. Every consumer of the claim was checked rather than assumed —
 * `pickAuthToken` (precedence, and the redeem route clears the jar so there is
 * never a second candidate), `selectJwt`'s audit blob, and
 * `recoveryCoolOff`, which keys off the impersonated user and never reads it.
 * None of them needs a resolvable id, and none of them would be improved by a
 * wrong one. The session's identity as a support session lives in
 * `user_sessions.factor` and its `impersonation_sessions` row, both of which
 * are local and both of which are read.
 */
export async function redeemSupportCode(
  env: Env, code: string,
): Promise<RedeemedSupportSession> {
  const branch = requireBranch(env);
  const presented = String(code ?? '').trim();
  if (!presented) throw new Error('support: no code was presented');

  const claimed = await env.DB.prepare(
    // `datetime('now')`, matching how `expires_at` was written — see the note in
    // `openSupportSession`. Comparing against `CURRENT_TIMESTAMP` would be the
    // same string comparison with a different format on each side, and an
    // expired code would read as live until the UTC date changed.
    `UPDATE support_handoff_codes SET used_at = datetime('now')
       WHERE code_hash = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')
       RETURNING target_user_id, hq_actor_name, reason`,
  ).bind(await sha256Hex(presented)).first<{
    target_user_id: number; hq_actor_name: string; reason: string;
  }>();
  // ONE MESSAGE FOR ALL THREE FAILURES — unknown, already used, expired. Telling
  // them apart would tell an unauthenticated caller which codes have existed.
  if (!claimed) throw new Error('support: this link is not valid. Ask HQ to start a new support session.');

  const target = await env.DB.prepare(
    'SELECT id, name, email, role, is_active FROM users WHERE id = ?',
  ).bind(claimed.target_user_id).first<{
    id: number; name: string | null; email: string | null; role: string; is_active: number;
  }>();
  // Re-checked at redeem, not only at authorisation: the account can be
  // deactivated in the minutes between, and the code would still be unused.
  if (!target || Number(target.is_active ?? 1) === 0) {
    throw new Error('support: that account is no longer active on this branch.');
  }

  // D4669 — THE RECORD AND THE SESSION ROW FIRST, THEN THE TOKEN. The token
  // names both (`sid` and `jti`) and every request re-reads them, so ending
  // the support session or revoking its row ends the access. Either write
  // failing refuses the redeem: a support token nobody could end, or one the
  // branch's own audit does not show, is not issued. The code is already
  // spent by then, which is the safe side: HQ starts a new session.
  let supportSessionId: number | null = null;
  try {
    const { ensureCohortTimingSchema } = await import('../services/cohortTiming');
    await ensureCohortTimingSchema(env);
    const ins = await env.DB.prepare(
      `INSERT INTO impersonation_sessions (admin_user_id, target_user_id, context) VALUES (?, ?, ?)`,
    ).bind(
      // ZERO, DELIBERATELY. The column is NOT NULL with no foreign key, and no
      // user in THIS database opened this session. A real HQ id here would be
      // joinable to a local `users` row and would name the wrong person with
      // complete confidence; 0 matches nobody, because AUTOINCREMENT starts at
      // 1. The actor travels as a name, in `context`, where it cannot be joined.
      0, target.id,
      `hq_support:${claimed.hq_actor_name}|${claimed.reason}`.slice(0, 500),
    ).run();
    supportSessionId = Number(ins.meta?.last_row_id ?? 0) || null;
  } catch (e) {
    console.warn('[rpc:redeemSupportCode] impersonation row failed', (e as Error).message);
  }
  if (supportSessionId === null) {
    throw new Error('support-unavailable: the support session could not be recorded on this branch, so it was not opened. Ask HQ to start a new support session.');
  }

  const jti = crypto.randomUUID();
  try {
    await env.DB.prepare(
      `INSERT INTO user_sessions (user_id, jti, factor, assurance_level) VALUES (?, ?, 'hq_support', 'hq_support')`,
    ).bind(target.id, jti).run();
  } catch (e) {
    console.warn('[rpc:redeemSupportCode] session row failed', (e as Error).message);
    try {
      await env.DB.prepare(
        "UPDATE impersonation_sessions SET ended_at = datetime('now') WHERE id = ? AND ended_at IS NULL",
      ).bind(supportSessionId).run();
    } catch { /* the record stays open; no token was minted for it */ }
    throw new Error('support-unavailable: the support session could not be recorded on this branch, so it was not opened. Ask HQ to start a new support session.');
  }

  const token = await createJWT(
    env, target.id, String(target.email ?? ''), target.role, undefined, jti,
    `${SUPPORT_SESSION_MINUTES}m`, supportSessionId,
  );
  const expiresAt = new Date(Date.now() + SUPPORT_SESSION_MINUTES * 60_000).toISOString();

  try {
    await env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, ?)`,
    ).bind(
      'hq_support_session_opened',
      JSON.stringify({
        hq_actor_name: claimed.hq_actor_name, reason: claimed.reason, branch, expires_at: expiresAt,
      }),
      `hq:${claimed.hq_actor_name}`.slice(0, 200),
      target.id,
    ).run();
  } catch (e) {
    console.warn('[rpc:redeemSupportCode] audit row failed', (e as Error).message);
  }

  return {
    token,
    jti,
    expires_at: expiresAt,
    reason: claimed.reason,
    hq_actor_name: claimed.hq_actor_name,
    target: { id: target.id, name: target.name, email: target.email, role: target.role },
  };
}

/* ------------------------------------------------------------------ *
 * D.6 — moving an account between branches (D121)                     *
 * ------------------------------------------------------------------ */

/**
 * WHAT A "MOVE" IS HERE, AND WHAT IT DELIBERATELY IS NOT. D.6 chose re-invite
 * over record migration: the account is closed where it lives and invited on
 * the destination, and **projects, deals and documents stay where they were**,
 * readable by HQ. The two databases cannot see each other (D.2), so a true
 * migration means copying rows across a boundary and rewriting every reference
 * on both sides. A half-done one — some rows moved, some left, foreign keys
 * pointing into a database that is not bound — is worse than none, and that is
 * the reason the decision reads the way it does rather than a limitation being
 * worked around.
 *
 * SO THE TWO HALVES ARE INDEPENDENT, and the route reports them separately
 * (the D111 precedent `admin_escalations.ts` follows for the same reason). The
 * source deactivation is a completed fact whether or not the destination is
 * reachable; collapsing them into one outcome would make an unreachable
 * destination look like a move that never happened, and an operator would do it
 * again — against an account that is already closed.
 *
 * BOTH METHODS AUTHENTICATE. One deactivates an account and the other creates
 * an invitation to one; each is at least as privileged as `openSupportSession`.
 * An unauthenticated `HqEntrypoint` method that deactivates accounts would be
 * exactly the hole D120 closed, reopened one PR later.
 */

/** How long a moved-account invitation stays open. */
export const INVITATION_TTL_DAYS = 14;
/** The one reason length, shared with the support session (D120). */
export const MOVE_REASON_MIN = SUPPORT_REASON_MIN;

const newInvitationUid = () => `inv_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

/** The source's own record of one move. `moveChecks.ts` matches on it, so both build it here (D11265). */
export const moveOutDetail = (destination: string, actor: string, reason: string) =>
  `Moved to ${destination} by ${actor}: ${reason}`;

export type MoveOutRequest = {
  hq_actor_name: string;
  target_user_id: number;
  reason: string;
  /** The branch the account is moving TO, for the target's own audit line. */
  destination_code: string;
};

export type MoveOutResult = BranchAnswer<{
  moved_out: true;
  target: { id: number; name: string | null; email: string | null; role: string };
}>;

/**
 * Close an account on this branch because it is moving to another one.
 *
 * NOT `toggle-active`. `admin.ts`'s existing deactivation writes the right two
 * audit rows — one for the actor, one addressed to the person — but carries no
 * reason, and D.6 requires one. The reason is the field that makes the record
 * answer the question it exists to answer; the same argument `admin.ts` makes
 * for the support session's own reason, which is why this does not simply call
 * through to it.
 *
 * AND THE PERSON IS TOLD WHERE THEY ARE GOING. An account told only that it was
 * deactivated has been told something true and useless — worse, something
 * misleading, because it reads as a suspension. Their row names the destination.
 */
export async function moveAccountOut(
  env: Env, secret: string, req: MoveOutRequest,
): Promise<MoveOutResult> {
  const branch = await authenticateHq(env, secret);

  const reason = String(req?.reason ?? '').trim().slice(0, 300);
  if (reason.length < MOVE_REASON_MIN) {
    throw new Error(
      `rpc: moving an account needs a reason of at least ${MOVE_REASON_MIN} characters, `
      + 'recorded on both sides.',
    );
  }
  const actor = String(req?.hq_actor_name ?? '').trim().slice(0, 200);
  if (!actor) throw new Error('rpc: moving an account needs the name of the HQ operator doing it');

  const destination = String(req?.destination_code ?? '').trim().toLowerCase();
  if (!BRANCH_CODE_RE.test(destination)) {
    throw new Error('rpc: a move needs a valid destination branch code');
  }
  if (destination === branch) {
    throw new Error(`rpc: ${branch} is already where this account lives, so there is nothing to move`);
  }

  const targetId = Number(req?.target_user_id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw new Error('rpc: a move needs the id of an account on this branch');
  }
  const target = await env.DB.prepare(
    'SELECT id, name, email, role, is_active FROM users WHERE id = ?',
  ).bind(targetId).first<{ id: number; name: string | null; email: string | null; role: string; is_active: number }>();
  if (!target) throw new Error(`rpc: ${branch} holds no account with id ${targetId}`);
  // ALREADY INACTIVE IS A REFUSAL, NOT A NO-OP. A second move of the same
  // account would write a second invitation on the destination and a second
  // pair of audit rows, for a person who left the first time — so the state is
  // reported rather than silently re-applied.
  if (Number(target.is_active ?? 1) === 0) {
    throw new Error(
      `rpc: account ${targetId} is already deactivated on ${branch}. If a previous move did not `
      + 'finish, invite them on the destination rather than moving them out again.',
    );
  }

  // D133 — AN ADMINISTRATOR IS NOT MOVED, THEY ARE UNBOUND, and the refusal
  // lives HERE rather than only on the HQ route. Today the only thing stopping
  // this is `admin_support_sessions.ts`'s `requireSuperAdmin`, which is a
  // property of one caller rather than of the operation: an entrypoint is
  // "callable by any Worker in the account" (`rpc/index.ts`), so a control that
  // exists only at the route is a control the RPC does not have.
  //
  // AND IT IS THE WRONG TOOL EVEN FOR THE SUPER ADMIN. Deactivating a branch's
  // administrator would leave `licence_admins` pointing at a dormant account
  // and the subsidiary with nobody able to sign in — the licence-side unbind is
  // what handles that, deliberately and with the demote step in front of it.
  // `openSupportSession` already refuses an elevated target for the sibling
  // reason; this is the same refusal one tier down.
  if (String(target.role).toLowerCase() === 'admin') {
    throw new Error(
      `rpc: account ${targetId} administers ${branch}. An administrator is unbound from their `
      + 'licence at HQ, not moved out as an ordinary account.',
    );
  }

  await env.DB.prepare('UPDATE users SET is_active = 0 WHERE id = ?').bind(targetId).run();

  // TWO ROWS, the shape `admin.ts:1770-1771` already uses: one for what the
  // operator did, one addressed to the person it happened to.
  const detail = moveOutDetail(destination, actor, reason);
  try {
    await env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, ?)`,
    ).bind('hq_account_moved_out', detail, `hq:${actor}`.slice(0, 200), targetId).run();
    await env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, ?)`,
    ).bind(
      'account_status_changed',
      `Your account here was closed because it is moving to ${destination}. `
      + 'Your projects, deals and documents stay with this branch.',
      `hq:${actor}`.slice(0, 200), targetId,
    ).run();
  } catch (e) {
    console.warn('[rpc:moveAccountOut] audit rows failed', (e as Error).message);
  }

  return {
    moved_out: true,
    target: { id: target.id, name: target.name, email: target.email, role: target.role },
    branch,
    as_of: nowIso(),
  };
}

/** D262 — the reason an unbind needs, the same bar as a support session and a move. */
export const UNBIND_REASON_MIN = SUPPORT_REASON_MIN;

export type UnbindRequest = {
  hq_actor_name: string;
  /**
   * One administrator of this branch. Omitted, EVERY active administrator:
   * that is licence termination's call, where the whole branch loses its right
   * to administer anyone.
   */
  target_user_id?: number | null;
  reason: string;
};

export type UnbindResult = BranchAnswer<{
  unbound: Array<{ id: number; name: string | null; email: string | null }>;
  /** Accounts left as they were, each with why. Only the no-target form skips. */
  skipped: Array<{ id: number; reason: string }>;
}>;

/**
 * D262 — HQ takes the admin role off an account that lives on THIS branch.
 *
 * WHY THIS EXISTS. HQ's demote, toggle-active and licence termination all act
 * on HQ's own database: `deprovisionLicenceAdmins` reads HQ's
 * `licence_admins JOIN users`, so a branch's administrator, whose account lives
 * here, was never touched. Terminating a licence pushes `terminated`, which the
 * branch stores, and the freeze reacts only to `suspended` — so a terminated
 * branch's principal kept the admin role and every gated write. `moveAccountOut`
 * already refuses an administrator and says to unbind at HQ; until D262 there
 * was nothing at HQ to unbind with.
 *
 * D145'S SHAPE, ONE BRANCH DOWN. One UPDATE per account setting
 * `role = 'exploring', is_active = 0`, guarded `AND role = 'admin'` so a row
 * that changed underneath it is reported rather than overwritten. Deactivated
 * as well as demoted: `requireAuth` refuses an inactive account, so the
 * principal's session stops at the next request rather than living on as an
 * ordinary account with an admin's history.
 *
 * THE BRANCH CHECKS WHAT IT CAN, as `openSupportSession` does: the caller is
 * HQ (`authenticateHq`, first), the reason is at least ten characters, the
 * target is an active administrator here, and it carries no `super_admins`
 * row (a branch should have none, D106, so a row is a state to investigate
 * rather than an account to strip). The operator's TOTP, step-up and elevation
 * are HQ's to check before the binding is touched, and nothing here pretends
 * otherwise.
 *
 * TWO ROWS PER ACCOUNT, `moveAccountOut`'s shape: one for what the operator
 * did, one addressed to the person, both with actor `hq:<name>`.
 */
export async function unbindAdmin(
  env: Env, secret: string, req: UnbindRequest,
): Promise<UnbindResult> {
  const branch = await authenticateHq(env, secret);

  const reason = String(req?.reason ?? '').trim().slice(0, 300);
  if (reason.length < UNBIND_REASON_MIN) {
    throw new Error(
      `rpc: unbinding an administrator needs a reason of at least ${UNBIND_REASON_MIN} characters, `
      + 'recorded on both sides.',
    );
  }
  const actor = String(req?.hq_actor_name ?? '').trim().slice(0, 200);
  if (!actor) throw new Error('rpc: unbinding an administrator needs the name of the HQ operator doing it');

  type Row = { id: number; name: string | null; email: string | null; role: string; is_active: number };
  const named = req?.target_user_id !== undefined && req?.target_user_id !== null;
  let targets: Row[];
  if (named) {
    const targetId = Number(req.target_user_id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new Error('rpc: an unbind needs the id of an administrator on this branch');
    }
    const t = await env.DB.prepare(
      'SELECT id, name, email, role, is_active FROM users WHERE id = ?',
    ).bind(targetId).first<Row>();
    if (!t) throw new Error(`rpc: ${branch} holds no account with id ${targetId}`);
    if (String(t.role).toLowerCase() !== 'admin') {
      throw new Error(`rpc: account ${targetId} is not an administrator of ${branch}, so there is nothing to unbind`);
    }
    if (Number(t.is_active ?? 1) === 0) {
      throw new Error(`rpc: account ${targetId} is already deactivated on ${branch}`);
    }
    if (await loadSuperAdminFlag(env, targetId)) {
      throw new Error(
        `rpc: account ${targetId} carries a super_admins row on ${branch}. A branch database should `
        + 'have none (D106), so this is a state to investigate rather than an account to unbind.',
      );
    }
    targets = [t];
  } else {
    const res = await env.DB.prepare(
      "SELECT id, name, email, role, is_active FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id",
    ).all<Row>();
    targets = res.results ?? [];
  }

  const unbound: Array<{ id: number; name: string | null; email: string | null }> = [];
  const skipped: Array<{ id: number; reason: string }> = [];
  for (const t of targets) {
    if (!named && await loadSuperAdminFlag(env, t.id)) {
      skipped.push({ id: t.id, reason: 'Carries a super_admins row, which a branch should not have (D106); left for investigation.' });
      continue;
    }
    // #4686 — THE ROLE CHANGE AND ITS TWO AUDIT ROWS ARE ONE BATCH. They used to
    // be three writes with the audit in a try/catch that only warned, so a
    // failure after the UPDATE left a deactivated administrator with no record
    // of who removed them — and, because a repeat finds no active admin, nothing
    // would ever write it. The audit rows are inserted only `WHERE changes() > 0`
    // (the rows the previous statement in this batch changed), so a repeat, or a
    // row another request already unbound, writes no second pair.
    const actorTag = `hq:${actor}`.slice(0, 200);
    const out = await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET role = 'exploring', is_active = 0 WHERE id = ? AND role = 'admin' AND is_active = 1",
      ).bind(t.id),
      env.DB.prepare(
        'INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, ?, ?, ? WHERE changes() > 0',
      ).bind('hq_admin_unbound', `Unbound as administrator of ${branch} by ${actor}: ${reason}`, actorTag, t.id),
      env.DB.prepare(
        'INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, ?, ?, ? WHERE changes() > 0',
      ).bind('your_role_changed',
        `Your administrator role on this branch was removed by HQ and your account deactivated. Reason: ${reason}`,
        actorTag, t.id),
    ]);
    if (Number(out?.[0]?.meta?.changes ?? 0) === 0) {
      skipped.push({ id: t.id, reason: 'Changed while this ran: no longer an active administrator, so left as it is.' });
      continue;
    }
    unbound.push({ id: t.id, name: t.name, email: t.email });
  }

  return { unbound, skipped, branch, as_of: nowIso() };
}

/**
 * D4669 part 2 (#4669, the owner's option B, 2026-11-10) — HQ signs accounts
 * out ON THIS BRANCH, on request.
 *
 * WHY THIS EXISTS. HQ's emergency sign-outs write HQ's own database. A branch
 * is its own Worker over its own D1, with its own accounts and sessions, so
 * until this every HQ answer listed each bound branch as `not_reached`. Option
 * B: HQ may reach a branch when the operator asks it to, and each branch says
 * what it did.
 *
 * THE SAME PRIMITIVE THE BRANCH'S OWN ADMIN USES. A sign-out raises the
 * account's `jwt_min_iat`, which every request re-reads, so every token issued
 * before it is refused from its next request — including any support session
 * opened as that account, which is held to the same floor (D4669 part 1).
 * Nothing here mints, reads or forwards a token.
 *
 * ONE BATCH: the write and its audit row. The audit row is inserted only
 * `WHERE changes() > 0` for one account, and always for the whole branch (an
 * act that found no active account is still an act HQ took), and it carries
 * the count the UPDATE changed. A batch is all-or-nothing on D1, so a sign-out
 * without its record, or a record of a sign-out that did not happen, cannot
 * exist.
 *
 * A RETRY IS THE SAME ACT. HQ sends one `op_key` per operator request and
 * resends it when a branch did not answer in time. A key already on record is
 * answered with that record (`replayed: true`) and writes nothing: the first
 * attempt may well have landed, and HQ could not tell.
 *
 * WHAT THE BRANCH CHECKS, as `unbindAdmin` does: the caller is HQ
 * (`authenticateHq`, first), the reason is at least ten characters, the
 * operator is named, the key is well formed, and the target is an account
 * here. TOTP, step-up and elevation are HQ's to check before the binding is
 * touched, and nothing here pretends otherwise.
 *
 * Every refusal is thrown BEFORE the batch, so a thrown `rpc:` error always
 * means nothing changed on this branch. HQ relies on that to report `failed`
 * rather than `unreachable`.
 */
export const EMERGENCY_REASON_MIN = SUPPORT_REASON_MIN;
export const EMERGENCY_OP_KEY_RE = /^op_[0-9a-f]{32}$/;
export const EMERGENCY_SIGN_OUT_ACTION = 'hq_emergency_sign_out';

export type EmergencySignOutTarget =
  | { kind: 'all' }
  | { kind: 'account'; user_id?: number | null; email?: string | null };

export type EmergencySignOutRequest = {
  hq_actor_name: string;
  reason: string;
  op_key: string;
  target: EmergencySignOutTarget;
};

export type EmergencySignOutResult = BranchAnswer<{
  /** Accounts whose sessions this act ended. 0 when no matching active account was found. */
  affected: number;
  /** True when the key was already on record: the answer is that record, and nothing was written now. */
  replayed: boolean;
  /** Why `affected` is 0, when it is: `no_account` (no account holds the target here). */
  note: 'no_account' | null;
  /** The floor written, in seconds; null on a replay or when nothing was written. */
  revoked_at: number | null;
}>;

const opTag = (key: string) => `[op:${key}]`;

export async function emergencySignOut(
  env: Env, secret: string, req: EmergencySignOutRequest,
): Promise<EmergencySignOutResult> {
  const branch = await authenticateHq(env, secret);

  const reason = String(req?.reason ?? '').trim().slice(0, 300);
  if (reason.length < EMERGENCY_REASON_MIN) {
    throw new Error(`rpc: a sign-out from HQ needs a reason of at least ${EMERGENCY_REASON_MIN} characters, recorded here.`);
  }
  const actor = String(req?.hq_actor_name ?? '').trim().slice(0, 200);
  if (!actor) throw new Error('rpc: a sign-out from HQ needs the name of the HQ operator doing it');
  const key = String(req?.op_key ?? '');
  if (!EMERGENCY_OP_KEY_RE.test(key)) throw new Error('rpc: a sign-out from HQ needs its operation key, so a retry is recognised');
  const target = req?.target;
  if (!target || (target.kind !== 'all' && target.kind !== 'account')) {
    throw new Error('rpc: a sign-out from HQ names its target: every account, or one account');
  }

  // A key already on record: answer it, write nothing. The count is read back
  // from the row the first attempt wrote, so a replay reports what happened.
  const prior = await env.DB.prepare(
    'SELECT details, user_id FROM activity_logs WHERE action = ? AND instr(details, ?) > 0 ORDER BY id LIMIT 1',
  ).bind(EMERGENCY_SIGN_OUT_ACTION, opTag(key)).first<{ details: string; user_id: number | null }>();
  if (prior) {
    const m = /affected=(\d+)/.exec(String(prior.details));
    const affected = m ? Number(m[1]) : 0;
    return {
      affected, replayed: true, note: affected === 0 && target.kind === 'account' ? 'no_account' : null,
      revoked_at: null, branch, as_of: nowIso(),
    };
  }

  const floor = jwtMinIatFloor();
  const actorTag = `hq:${actor}`.slice(0, 200);
  const tail = ` by ${actor}: ${reason} ${opTag(key)}`;

  if (target.kind === 'all') {
    const out = await env.DB.batch([
      env.DB.prepare('UPDATE users SET jwt_min_iat = ? WHERE is_active = 1').bind(floor),
      env.DB.prepare(
        "INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, 'Every account on ' || ? || ' signed out from HQ, affected=' || changes() || ?, ?, NULL",
      ).bind(EMERGENCY_SIGN_OUT_ACTION, branch, tail, actorTag),
    ]);
    const affected = Number(out?.[0]?.meta?.changes ?? 0);
    return { affected, replayed: false, note: null, revoked_at: floor, branch, as_of: nowIso() };
  }

  // One account, named by this branch's own id or by email. HQ's ids mean
  // nothing here: a person's account on a branch is a different row in a
  // different database, so an email is how HQ names the same person across
  // branches, and an id is how it names an account it found on this one.
  type Row = { id: number; email: string | null };
  let row: Row | null = null;
  if (target.user_id !== undefined && target.user_id !== null) {
    const id = Number(target.user_id);
    if (!Number.isInteger(id) || id <= 0) throw new Error('rpc: a sign-out from HQ names an account by a positive id');
    row = await env.DB.prepare('SELECT id, email FROM users WHERE id = ?').bind(id).first<Row>();
    if (!row) throw new Error(`rpc: ${branch} holds no account with id ${id}`);
  } else {
    const email = normalizeEmail(target.email).slice(0, 320);
    if (!email || !email.includes('@')) throw new Error('rpc: a sign-out from HQ names an account by its id here or its email');
    row = await env.DB.prepare('SELECT id, email FROM users WHERE lower(email) = ? ORDER BY id LIMIT 1').bind(email).first<Row>();
  }

  if (!row) {
    // No account holds that email here: nothing to sign out, and the branch
    // says so as a fact rather than an error. The act is still recorded, so a
    // retry of it is recognised and HQ's record and the branch's agree.
    await env.DB.prepare(
      'INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, NULL)',
    ).bind(EMERGENCY_SIGN_OUT_ACTION, `No account on ${branch} matched the sign-out from HQ, affected=0${tail}`, actorTag).run();
    return { affected: 0, replayed: false, note: 'no_account', revoked_at: null, branch, as_of: nowIso() };
  }

  const out = await env.DB.batch([
    env.DB.prepare('UPDATE users SET jwt_min_iat = ? WHERE id = ?').bind(floor, row.id),
    env.DB.prepare(
      "INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, 'Signed out of every session on ' || ? || ' from HQ, affected=' || changes() || ?, ?, ?",
    ).bind(EMERGENCY_SIGN_OUT_ACTION, branch, tail, actorTag, row.id),
    // Addressed to the person, as `unbindAdmin`'s second row is. The account
    // was read a moment ago and the UPDATE is by id, so it always lands.
    env.DB.prepare(
      'INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, ?)',
    ).bind('your_sessions_ended', `HQ signed you out of every session on this branch. Reason: ${reason}`, actorTag, row.id),
  ]);
  const affected = Number(out?.[0]?.meta?.changes ?? 0);
  // D666: an AI assistant's grant ends with the account's sessions. Each tool
  // call also refuses a grant older than the floor, so this is belt and braces
  // and its failure leaves no working connection behind.
  try { await revokeAllGrants(env, row.id); } catch (e) { console.warn('[rpc:emergencySignOut] grant revoke failed; the floor still refuses them', (e as Error).message); }
  return { affected, replayed: false, note: null, revoked_at: floor, branch, as_of: nowIso() };
}

export type InviteRequest = {
  hq_actor_name: string;
  email: string;
  name?: string | null;
  role?: string | null;
  /** Where they are arriving from, so the destination sees a move, not an application. */
  moved_from_code?: string | null;
  reason?: string | null;
  /**
   * D5043 — HQ's move operation uid (`mvop_…`). When it names an invitation
   * this branch already stored for the same move, that invitation is answered
   * again (`reused: true`) instead of a second row being written.
   */
  move_ref?: string | null;
};

export type InviteResult = BranchAnswer<{
  uid: string;
  email: string;
  expires_at: string;
  /** What the mailer actually did. See migration 263 and `company_invitations`. */
  email_sent: boolean;
  email_reason?: string;
  /**
   * The invitation link, AND ONLY WHEN THE MESSAGE DID NOT LEAVE.
   *
   * Telling an operator to "pass the link on by hand" while never showing it
   * to them is a dead end dressed as guidance — the first version of this did
   * exactly that. So the link travels, narrowly: to an authenticated
   * super-admin, over the private binding, only on the path where the person
   * cannot otherwise be reached. On the happy path it is omitted entirely,
   * because then it is in the one place it belongs, which is their inbox.
   */
  invite_link?: string;
  /** D5043 — true when this answers an invitation stored earlier for the same `move_ref`. */
  reused?: boolean;
  /** D5043 — the reused invitation has already been accepted: the person is here. */
  accepted?: boolean;
}>;

/** D5043 — HQ's move operation uid, as `services/accountMoves.ts` mints it. */
export const MOVE_REF_RE = /^mvop_[0-9a-f]{20}$/;

/** A fresh invitation token. Prefixed so it cannot be mistaken for its own digest (below). */
const newInvitationToken = () => `invt_${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '');

/**
 * Send the invitation message and record what the mailer did. Never throws:
 * a send failure leaves the invitation stored, and says so.
 */
async function sendInvitation(
  env: Env, branch: string, actor: string, uid: string, email: string, rawToken: string,
  movedFrom: string | null, reused: boolean,
): Promise<{ sent: boolean; emailReason?: string; link: string }> {
  const base = String(env.APP_URL || '').replace(/\/+$/, '');
  // /join/:token, NOT /invite/:token. The second path is the events RSVP
  // page (App.jsx), and the Worker's only /invite/:token handler is the
  // public events router. A move invitation sent there asks the person to
  // respond to an event. D441.
  const link = `${base}/join/${rawToken}`;

  let sent = false;
  let emailReason: string | undefined;
  try {
    // D8536 part 3: under the delivery contract. The subject is this
    // invitation row, the attempt is its token's issuance (a re-sent move
    // mints a new token, so it is a new attempt), and the address is the one
    // the pending row names, never the parameter.
    const { sendCompanyInvitationEmailBound } = await import('../services/email');
    const { issuanceOf } = await import('../services/email/deliveryContract');
    const r = await sendCompanyInvitationEmailBound(
      env,
      { flow: 'invitation', subject: { kind: 'branch_invitation', id: uid }, attempt: await issuanceOf(rawToken) },
      { companyName: String(env.BRANCH_NAME || branch), inviterName: actor, link },
    );
    sent = r.state === 'accepted';
    if (!sent) {
      emailReason = 'This branch has no mail sender configured, so the invitation exists and '
        + 'nobody has been told about it. Pass the link on by hand, or set the mail credentials.';
    }
  } catch (e) {
    emailReason = `The invitation was stored and the message failed to send: ${(e as Error).message}`;
    console.warn('[rpc:inviteAccount] send failed', (e as Error).message);
  }

  try {
    await env.DB.prepare('UPDATE branch_invitations SET email_sent = ?, updated_at = ? WHERE uid = ?')
      .bind(sent ? 1 : 0, nowIso(), uid).run();
    await env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, NULL)`,
    ).bind(
      'hq_account_invited',
      JSON.stringify({ uid, branch, moved_from: movedFrom, email_sent: sent, ...(reused ? { reused: true } : {}) }),
      `hq:${actor}`.slice(0, 200),
    ).run();
  } catch (e) {
    console.warn('[rpc:inviteAccount] post-send write failed', (e as Error).message);
  }
  return { sent, emailReason, link };
}

/**
 * Invite an email onto this branch (migration 263).
 *
 * `email_sent` IS REPORTED, NEVER ASSUMED. Every sender in `services/email.ts`
 * returns `false` when the Gmail credentials are unset rather than throwing, and
 * a branch that has not had its mail configured is a real and likely state
 * during provisioning. An invitation nobody was told about is a different thing
 * from one that is merely unanswered — migration 236 says exactly that, and HQ
 * needs to see which so it can pass the link on by hand.
 *
 * D5043 — ONE INVITATION PER MOVE. With a `move_ref`, an invitation this
 * branch already stored for that move is answered again rather than a second
 * one written, and that lookup runs BEFORE the active-account refusal: a
 * person who accepted our own invitation is active here because of it, which
 * is the move finished, not a conflict. A pending one whose message left is
 * returned as it is (its link is in their inbox, and a new token would break
 * it). A pending one whose message did not leave gets a new token and a new
 * send: its only link went out in an answer HQ did not keep, or never heard.
 */
export async function inviteAccount(
  env: Env, secret: string, req: InviteRequest,
): Promise<InviteResult> {
  const branch = await authenticateHq(env, secret);

  const actor = String(req?.hq_actor_name ?? '').trim().slice(0, 200);
  if (!actor) throw new Error('rpc: an invitation needs the name of the HQ operator sending it');

  // Normalised HERE as well as at the caller, because this is the side that
  // writes the row the unique index and the accept-time match both read.
  const email = normalizeEmail(req?.email).slice(0, 320);
  if (!email || !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email)) {
    throw new Error('rpc: an invitation needs a valid email address');
  }

  const movedFrom = req?.moved_from_code == null ? null : String(req.moved_from_code).trim().toLowerCase().slice(0, 32);
  const moveRef = MOVE_REF_RE.test(String(req?.move_ref ?? '')) ? String(req.move_ref) : null;

  if (moveRef) {
    const prior = await env.DB.prepare(
      `SELECT uid, email, status, email_sent, expires_at, datetime(expires_at) > datetime('now') AS live
         FROM branch_invitations WHERE move_ref = ? ORDER BY id DESC LIMIT 1`,
    ).bind(moveRef).first<{ uid: string; email: string; status: string; email_sent: number; expires_at: string; live: number }>();
    if (prior && prior.email === email && prior.status === 'accepted') {
      return {
        uid: prior.uid, email, expires_at: prior.expires_at, email_sent: Number(prior.email_sent) === 1,
        reused: true, accepted: true, branch, as_of: nowIso(),
      };
    }
    if (prior && prior.email === email && prior.status === 'pending' && Number(prior.live) === 1) {
      if (Number(prior.email_sent) === 1) {
        return {
          uid: prior.uid, email, expires_at: prior.expires_at, email_sent: true,
          reused: true, branch, as_of: nowIso(),
        };
      }
      // The active-account refusal still holds before a new token is issued.
      const activeNow = await env.DB.prepare(
        'SELECT id FROM users WHERE LOWER(email) = ? AND is_active = 1 ORDER BY id LIMIT 1',
      ).bind(normalizeEmail(email)).first<{ id: number }>();
      if (activeNow) throw new Error(`rpc: ${email} already has an active account on ${branch}`);
      const rawToken = newInvitationToken();
      await env.DB.prepare('UPDATE branch_invitations SET token_hash = ?, updated_at = ? WHERE uid = ?')
        .bind(await sha256Hex(rawToken), nowIso(), prior.uid).run();
      const out = await sendInvitation(env, branch, actor, prior.uid, email, rawToken, movedFrom, true);
      return {
        uid: prior.uid, email, expires_at: prior.expires_at, email_sent: out.sent,
        ...(out.emailReason ? { email_reason: out.emailReason } : {}),
        ...(out.sent ? {} : { invite_link: out.link }),
        reused: true, branch, as_of: nowIso(),
      };
    }
  }

  const existing = await env.DB.prepare(
    'SELECT id FROM users WHERE LOWER(email) = ? AND is_active = 1 ORDER BY id LIMIT 1',
  ).bind(normalizeEmail(email)).first<{ id: number }>();
  if (existing) {
    throw new Error(`rpc: ${email} already has an active account on ${branch}`);
  }

  // PREFIXED SO IT CANNOT BE MISTAKEN FOR ITS OWN DIGEST. Two UUIDs with the
  // dashes stripped are exactly 64 hex characters — the same shape a SHA-256
  // hex digest has — so a bug that stored the raw token instead of the hash
  // would look completely correct in the table AND pass any assertion that
  // checked the column's shape. That is not hypothetical: the first version
  // of this code was mutated to store the raw token and the test could not
  // tell. The prefix makes the two distinguishable at a glance and in an
  // assertion, and costs nothing.
  const rawToken = newInvitationToken();
  const uid = newInvitationUid();
  const row = await env.DB.prepare(
    `INSERT INTO branch_invitations
       (uid, email, name, role, token_hash, moved_from_code, reason, invited_by_name, expires_at, move_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?), ?)
     RETURNING expires_at`,
  ).bind(
    uid, email,
    req?.name == null ? null : String(req.name).slice(0, 200),
    String(req?.role ?? 'exploring').slice(0, 40),
    await sha256Hex(rawToken),
    movedFrom,
    req?.reason == null ? null : String(req.reason).slice(0, 300),
    actor,
    `+${INVITATION_TTL_DAYS} days`,
    moveRef,
  ).first<{ expires_at: string }>();

  const out = await sendInvitation(env, branch, actor, uid, email, rawToken, movedFrom, false);

  return {
    uid,
    email,
    expires_at: row?.expires_at ?? '',
    email_sent: out.sent,
    ...(out.emailReason ? { email_reason: out.emailReason } : {}),
    ...(out.sent ? {} : { invite_link: out.link }),
    branch,
    as_of: nowIso(),
  };
}
