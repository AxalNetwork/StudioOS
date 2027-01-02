/**
 * Investment Decision / IC record (Commit stage).
 *
 * One per-deal object that unifies the IC memo, proposed terms, member votes,
 * the final decision, and the post-hoc outcome — data that today is smeared
 * across Pipeline votes, the Scoring deal-memo, and Watchlist decision fields.
 *
 * Mounted at /api/ic. Readers/writers are admin/partner/investor. Investor
 * callers are professional-tier gated in index.ts (INVESTOR_PRO_PREFIXES),
 * matching Deal Flow / Pipeline.
 *
 * THE LICENCE IS NOT THE SCOPE, and for a while this file behaved as though it
 * were. `canUseIc` says whether an account may use the Commit stage at all;
 * until migration 219 nothing said WHOSE decisions it may use it on, so every
 * read here ran unfiltered — `GET /` was `WHERE 1=1`, `GET /:uid` matched on
 * the uid alone, and `POST /:uid/vote` let an outsider vote into another
 * committee's tally. `icDecisionScope` is now on every query that touches
 * `ic_decisions`, read and write, and it is the ONLY thing standing between one
 * firm's memo and another's.
 *
 * A ROW OUTSIDE THE SCOPE IS 404, NEVER 403 — because the scope lives in the
 * WHERE clause rather than in a branch after the load, the two answers are
 * literally the same code path and there is nothing to forget. That matches
 * `requireOwnEngagement` and `requireOwnQuote`, whose own comment says it: a
 * 403 confirms to a non-owner that the row exists.
 */
import { investorPreviewRefusal } from '../util/investorPreview';
import { Hono } from 'hono';
import { findableBy } from '../services/investorFindable';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { icDecisionScope } from '../services/tenancyScope';
import { activeCompanyFor } from '../middleware/activeCompany';
import { heldLicences } from '../services/accountLicences';
import { refuse } from '../util/refusal';
import { isAdmin, isInvestor, isPartner, mapError, nowIso, newUid, jload } from './_t13t14t15_helpers';

const r = new Hono<{ Bindings: Env }>();

type DecisionRow = {
  id: number; uid: string; project_id: number | null; deal_id: number | null;
  title: string; memo: string | null; terms_json: string | null;
  status: string; decision: string | null; outcome: string | null;
  created_by: number | null; decided_at: string | null;
  dd_case_id: number | null;
  created_at: string; updated_at: string;
  // Migration 219: the firm the decision belongs to; null for an author with none.
  company_id?: number | null;
  // D10465: the meeting the decision was taken in, stored when it is recorded.
  // Null for a decision recorded before that, which reads as not linked.
  meeting_id?: number | null;
};

export type VoteRow = {
  vote: string; rationale: string | null; user_id: number;
  created_at: string; user_name: string | null;
};

export type ConditionRow = {
  uid: string; body: string; status: string;
  created_by: number; created_at: string;
  resolved_at: string | null; resolved_by: number | null;
  // D6156: who answers for meeting it — a platform user, a named party, both or neither (null before the migration).
  owner_user_id: number | null; owner_label: string | null;
};

/** D6143: one member on a decision's voting roster (`ic_decision_voters`). */
export type VoterRow = {
  user_id: number; name: string | null; added_by: number; added_at: string;
};

/**
 * D6143 — the roster's figures, from the roster and the votes already read.
 * Pure, so the arithmetic is tested without a database.
 *
 * NO ROSTER IS NOT ZERO. A decision opened before D6143, or one whose author
 * set none, has no list of who may vote, so every figure is null with the
 * reason, never 0: a zero would say "nobody may vote", which is false.
 *
 * With a roster: `eligible` is its size; `voted` is the members who cast
 * yes, no or abstain (an abstention is a vote cast); `recused` is the
 * members who declared a conflict; `to_vote` is the members with no vote at
 * all, and `not_voted` names them. `counted` is the tally's denominator:
 * eligible less recused. A recusal leaves it; an abstention stays in it.
 * `off_roster` counts votes from members not on the roster (cast before the
 * roster was set), so no vote is silently dropped from the record.
 */
export function rosterSummary(voters: VoterRow[], votes: Array<Pick<VoteRow, 'user_id' | 'vote'>>): any {
  if (!voters.length) {
    return {
      available: false,
      eligible: null, voted: null, recused: null, to_vote: null, counted: null,
      not_voted: null, off_roster: null, members: [],
      reason: 'No voting roster is set for this decision, so who may vote is not recorded. '
        + 'The person who opened it, or an Admin, picks the voters from the firm’s Investor licence holders.',
    };
  }
  const voteOf = new Map<number, string>();
  for (const v of votes) voteOf.set(Number(v.user_id), String(v.vote));
  const onRoster = new Set(voters.map((m) => Number(m.user_id)));
  let voted = 0;
  let recused = 0;
  const notVoted: Array<{ user_id: number; name: string | null }> = [];
  for (const m of voters) {
    const v = voteOf.get(Number(m.user_id));
    if (v === 'recused') recused += 1;
    else if (v) voted += 1;
    else notVoted.push({ user_id: Number(m.user_id), name: m.name ?? null });
  }
  return {
    available: true,
    eligible: voters.length,
    voted,
    recused,
    to_vote: notVoted.length,
    counted: voters.length - recused,
    not_voted: notVoted,
    off_roster: votes.filter((v) => !onRoster.has(Number(v.user_id))).length,
    members: voters.map((m) => ({
      user_id: Number(m.user_id), name: m.name ?? null, added_by: m.added_by, added_at: m.added_at,
      vote: voteOf.get(Number(m.user_id)) ?? null,
    })),
  };
}

/** D10718: a quorum rule: met when present / roster is MORE than num / den. */
export type QuorumRule = { num: number; den: number; is_default: boolean; copied_at: string | null };
type RosterVote = Pick<VoteRow, 'user_id' | 'vote'>;

/** D10400: the owner's rule, for a firm that has set none: more than half of the roster present. */
export const DEFAULT_QUORUM = { num: 1, den: 2 } as const;

const NO_RULE = 'no quorum rule recorded';
const NO_ROSTER = 'no roster, quorum not checkable';

/**
 * D10718 — D10400's rule applied to one decision. Pure, so the arithmetic is
 * tested without a database.
 *
 * PRESENT is a roster member who cast yes, no or abstain; a recusal, no vote
 * and an off-roster vote are not. VOTES CAST, for approval, are the roster's
 * yes and no only, so an abstention neither approves nor blocks and a tie
 * fails. `rule` is the decision's own copy, never the firm's rule today.
 * Without a rule, or without a roster, nothing is called met or unmet: the
 * figures that cannot be known are null and `statement` says which is missing.
 */
export function quorumSummary(rule: QuorumRule | null, voters: Array<Pick<VoterRow, 'user_id'>>, votes: RosterVote[]): any {
  const onRoster = new Set(voters.map((m) => Number(m.user_id)));
  const counted = votes.filter((v) => onRoster.has(Number(v.user_id)));
  const n = (...kinds: string[]) => counted.filter((v) => kinds.includes(String(v.vote))).length;
  const size = voters.length;
  const present = size ? n('yes', 'no', 'abstain') : null;
  const needed = rule && size ? Math.floor((size * rule.num) / rule.den) + 1 : null;
  const met = needed == null || present == null ? null : present >= needed;
  const yes = size ? n('yes') : null;
  const no = size ? n('no') : null;
  const share = rule ? (rule.num * 2 === rule.den ? 'half' : `${rule.num}/${rule.den}`) : null;
  const missing = [rule ? null : NO_RULE, size ? null : NO_ROSTER].filter(Boolean).join('; ');
  return {
    available: true,
    state: !rule ? 'no_rule' : !size ? 'no_roster' : met ? 'met' : 'not_met',
    rule: rule ? {
      threshold: { num: rule.num, den: rule.den },
      text: `More than ${share} of the roster present`,
      source: rule.is_default ? 'default' : 'firm',
      copied_at: rule.copied_at,
    } : null,
    roster: size || null,
    present,
    needed,
    met,
    approval: { yes, no, votes_cast: yes == null || no == null ? null : yes + no, majority: yes == null || no == null ? null : yes > no },
    statement: missing || `${met ? 'Quorum met' : 'Quorum not met'}: ${present} of ${size} present, ${needed} needed. `
      + `Rule: more than ${share} of the roster present (${rule!.is_default ? 'the default: the firm had set none' : 'set by the firm'}).`,
  };
}

/** D10718 — the rule copied onto a decision when its voting opened, or null when none was. A failed read throws. */
async function copiedQuorumRule(env: Env, decisionId: number): Promise<QuorumRule | null> {
  const row = await env.DB.prepare(
    'SELECT threshold_num, threshold_den, is_default, copied_at FROM ic_decision_quorum_rules WHERE ic_decision_id = ?'
  ).bind(decisionId).first<{ threshold_num: number; threshold_den: number; is_default: number; copied_at: string }>();
  return row ? {
    num: Number(row.threshold_num), den: Number(row.threshold_den), is_default: Number(row.is_default) === 1, copied_at: row.copied_at,
  } : null;
}

/** D10718 — the rule a firm's decisions get when voting opens now: its own, or the default named as such. */
async function firmQuorumRule(env: Env, companyId: number): Promise<QuorumRule> {
  const row = await env.DB.prepare('SELECT threshold_num, threshold_den FROM ic_quorum_rules WHERE company_id = ?')
    .bind(companyId).first<{ threshold_num: number; threshold_den: number }>();
  return row
    ? { num: Number(row.threshold_num), den: Number(row.threshold_den), is_default: false, copied_at: null }
    : { ...DEFAULT_QUORUM, is_default: true, copied_at: null };
}

/**
 * D10718 — copy the firm's rule onto a decision, in the same batch as (and
 * after) the UPDATE that takes it out of `draft`. A copy already there stays.
 * A decision with no firm has no firm rule to copy.
 */
function copyQuorumRule(env: Env, decisionId: number, at: string) {
  return env.DB.prepare(
    `INSERT INTO ic_decision_quorum_rules (ic_decision_id, threshold_num, threshold_den, is_default, copied_at)
     SELECT d.id, COALESCE(q.threshold_num, ?), COALESCE(q.threshold_den, ?), CASE WHEN q.company_id IS NULL THEN 1 ELSE 0 END, ?
       FROM ic_decisions d LEFT JOIN ic_quorum_rules q ON q.company_id = d.company_id
      WHERE d.id = ? AND d.company_id IS NOT NULL AND d.status <> 'draft'
     ON CONFLICT(ic_decision_id) DO NOTHING`
  ).bind(DEFAULT_QUORUM.num, DEFAULT_QUORUM.den, at, decisionId);
}

/** D10718 — the quorum block for one decision. A failed read is `available: false`, never 'no rule recorded'. */
async function quorumBlock(env: Env, decisionId: number, voters: VoterRow[], votes: RosterVote[]): Promise<any> {
  try {
    return quorumSummary(await copiedQuorumRule(env, decisionId), voters, votes);
  } catch {
    return { available: false, reason: 'The quorum rule for this decision could not be read. Nothing is known either way.' };
  }
}

/** D10718 — the sentence for each refusal the quorum rule sends. */
export const IC_QUORUM_REFUSALS = {
  roster_required: 'Voting needs a voting roster first. The person who opened this decision, or an Admin, picks who votes.',
  quorum_not_met: 'Quorum is not met, so no decision can be recorded. Nothing was changed.',
  approval_not_reached: 'Invest needs more yes than no among the votes cast; a tie fails. Nothing was changed.',
  quorum_changed: 'The votes or the roster changed while this was being recorded. Read the decision again: nothing was changed.',
  roster_closed: 'This decision has been recorded, so its roster no longer changes: its quorum result stands on it.',
} as const;

/** D6143 — a decision's roster, oldest first. Reached only through a decision already loaded under the scope. */
async function loadVoters(env: Env, decisionId: number): Promise<VoterRow[]> {
  const rows = await env.DB.prepare(
    `SELECT dv.user_id, u.name AS name, dv.added_by, dv.added_at
       FROM ic_decision_voters dv LEFT JOIN users u ON u.id = dv.user_id
      WHERE dv.ic_decision_id = ? ORDER BY dv.added_at ASC, dv.id ASC`
  ).bind(decisionId).all<VoterRow>();
  return (rows.results || []) as VoterRow[];
}

/**
 * D6143 — who may be put on a roster: the owner's answer to Q4 of the #6153
 * brief (D6153-p2) is that the author picks the voters, offered from the
 * firm's Investor licence holders. So a voter is a member of the decision's
 * firm (`user_company_links`, the membership `icDecisionScope` reads, so
 * every voter can already see the decision) who holds the Investor licence.
 * A decision with no firm has no such list.
 *
 * D10464: ELIGIBILITY BEFORE THE CUT. This read used to take the first 200
 * active members by name and only then ask `heldLicences` about each, so an
 * eligible member who sorted 201st was never offered (and, through
 * `checkRoster`, never accepted). The Investor licence is now decided in the
 * WHERE clause across every active member of the firm, and only the eligible
 * list is cut. The clause is `heldLicences`' own statement asked of the one
 * licence, against the joined user, not a second rule: a grant in
 * `account_licences` not revoked, or an Investor primary (`users.role`) with
 * no `licences` row out of force. `ic_roster_eligibility_beyond_200.test.ts`
 * holds the two to the same answer for a live grant, a revoked grant, a
 * primary in force and a suspended primary. `heldLicences`' fallbacks for a
 * database without those tables are not copied: production has both.
 * `total` is how many are eligible, so the payload says when the offer was cut.
 */
const ROSTER_OFFER_LIMIT = 200;
async function rosterCandidates(env: Env, companyId: number): Promise<{ rows: Array<{ user_id: number; name: string | null }>; total: number }> {
  const rows = await env.DB.prepare(
    `SELECT u.id, u.name, COUNT(*) OVER () AS eligible_total FROM users u
      WHERE COALESCE(u.is_active, 1) = 1
        AND EXISTS (SELECT 1 FROM user_company_links ucl WHERE ucl.user_id = u.id AND ucl.company_id = ?)
        AND (EXISTS (SELECT 1 FROM account_licences g
                      WHERE g.user_id = u.id AND g.licence = 'investor' AND g.revoked_at IS NULL)
             OR (lower(COALESCE(u.role, '')) = 'investor' AND NOT EXISTS (
                   SELECT 1 FROM licences l
                    WHERE l.licence_family = 'user' AND l.holder_type = 'user' AND l.holder_id = CAST(u.id AS TEXT)
                      AND l.licence_type = 'investor' AND l.status NOT IN ('active', 'renewal_pending'))))
      ORDER BY u.name ASC, u.id ASC LIMIT ?`
  ).bind(companyId, ROSTER_OFFER_LIMIT).all<{ id: number; name: string | null; eligible_total: number }>();
  const list = (rows.results || []) as Array<{ id: number; name: string | null; eligible_total: number }>;
  return {
    rows: list.map((u) => ({ user_id: Number(u.id), name: u.name ?? null })),
    total: list.length ? Number(list[0].eligible_total) : 0,
  };
}

/** D10464: the roster payload's candidate fields — the offered list, how many are eligible, and whether it was cut. */
function candidateFields(found: { rows: Array<{ user_id: number; name: string | null }>; total: number } | null): Record<string, unknown> {
  if (!found) return { candidates: null, candidates_total: null, candidates_cut: null };
  return { candidates: found.rows, candidates_total: found.total, candidates_cut: found.total > found.rows.length };
}

type RosterCheck = { ok: true; ids: number[] } | { ok: false; status: 400 | 409; body: Record<string, unknown> };

/**
 * D6143 — the user ids a roster write sent, checked against the firm's
 * Investor licence holders. D10464: checked BY ID, not against the offered
 * page: one read finds which of the (at most fifty) ids are active members of
 * the decision's firm, and `heldLicences` answers the Investor licence for
 * each of them, so a member the offer cut is still accepted.
 */
async function checkRoster(env: Env, companyId: number | null, raw: unknown): Promise<RosterCheck> {
  const list = Array.isArray(raw) ? raw : null;
  const ids = list ? [...new Set(list.map((x) => Number(x)))] : [];
  if (!list || !ids.length || ids.length > 50 || ids.some((n) => !Number.isInteger(n) || n <= 0)) {
    return { ok: false, status: 400, body: {
      error: 'roster_invalid',
      message: 'A voting roster names between one and fifty members.',
    } };
  }
  if (companyId == null) {
    return { ok: false, status: 409, body: {
      error: 'roster_needs_firm',
      message: 'This decision belongs to no firm, so there are no Investor licence holders to pick voters from.',
    } };
  }
  const members = await env.DB.prepare(
    `SELECT u.id, u.role FROM users u
      WHERE u.id IN (SELECT value FROM json_each(?)) AND COALESCE(u.is_active, 1) = 1
        AND EXISTS (SELECT 1 FROM user_company_links ucl WHERE ucl.user_id = u.id AND ucl.company_id = ?)`
  ).bind(JSON.stringify(ids), companyId).all<{ id: number; role: string }>();
  const allowed = new Set<number>();
  for (const u of (members.results || []) as Array<{ id: number; role: string }>) {
    if ((await heldLicences(env.DB, { id: Number(u.id), role: u.role })).includes('investor')) allowed.add(Number(u.id));
  }
  const refused = ids.filter((n) => !allowed.has(n));
  if (refused.length) {
    return { ok: false, status: 400, body: {
      error: 'roster_voter_not_eligible',
      message: 'Voters are picked from the firm’s Investor licence holders. Someone on this list is not one.',
      user_ids: refused,
    } };
  }
  return { ok: true, ids };
}

function canUseIc(user: User): boolean {
  return isAdmin(user) || isInvestor(user) || isPartner(user);
}

/**
 * The decision at `uid`, if this caller may see it at all. `null` otherwise,
 * and every caller turns that into the same 404 it already returned for a uid
 * that does not exist.
 *
 * ONE LOADER FOR ALL THREE SINGLE-ROW ENDPOINTS. Detail, update and vote each
 * used to run their own `SELECT * FROM ic_decisions WHERE uid = ?`; three
 * copies of a query is three chances for the next one to be written without the
 * predicate, which is exactly how the vote endpoint came to be the most open of
 * the five. There is now one place to get this right and one place to read it.
 *
 * The scope fragment reaches the query TEXT through `where`, the interpolation
 * this file already carries in `scripts/sql-prepare-baseline.json`. It is
 * literal SQL from `services/tenancyScope.ts` with every value bound as `?` —
 * nothing from the request is in it.
 */
async function loadDecision(env: Env, user: User, uid: string): Promise<DecisionRow | null> {
  const scope = icDecisionScope(user);
  const where = `d.uid = ? AND ${scope.sql}`;
  return env.DB.prepare(`SELECT d.* FROM ic_decisions d WHERE ${where}`)
    .bind(uid, ...scope.binds).first<DecisionRow>();
}

/**
 * The newest decisions this caller may see, with their votes — the ONE scoped
 * list read of `ic_decisions`, exported so the second caller does not write a
 * second copy of the predicate.
 *
 * `routes/research.ts` needs exactly this for the `deals/commit` AI band: the
 * decision to draft an IC memo from, and the votes to attribute reasons to. It
 * could have run its own `SELECT ... WHERE ${scope.sql}`, and that is precisely
 * what this file's header warns against — "three copies of a query is three
 * chances for the next one to be written without the predicate". A draft
 * surface reading `ic_decisions` unscoped would hand another committee's
 * deliberations to a model on this caller's behalf: the hole migration 219
 * closed, reopened through a side door.
 *
 * It also keeps the `${where}` interpolation in the one file whose entry
 * `scripts/sql-prepare-baseline.json` already carries. That is a consequence of
 * the design rather than the reason for it, but the gate and the rule agree
 * here, which is the point of the gate.
 */
type DetailedDecision = DecisionRow & { votes: VoteRow[]; conditions: ConditionRow[]; voters: VoterRow[] };

export async function scopedDecisions(
  env: Env, user: User, limit = 100,
): Promise<DetailedDecision[]> {
  const scope = icDecisionScope(user);
  const where = scope.sql;
  // `limit` is a clamped integer from this module's own callers, never from a
  // request, and it is bound rather than interpolated regardless.
  const rows = await env.DB.prepare(
    `SELECT d.* FROM ic_decisions d WHERE ${where} ORDER BY d.updated_at DESC LIMIT ?`
  ).bind(...scope.binds, Math.max(1, Math.min(500, Math.trunc(limit)))).all<DecisionRow>();
  return withDetail(env, (rows.results || []) as DecisionRow[]);
}

/**
 * D10464 — how many decisions this caller may see in all, under the same
 * predicate, so the commit room can say what its recent-history list was cut
 * from rather than let the page imply the history is the whole set.
 */
async function scopedDecisionCount(env: Env, user: User): Promise<number> {
  const scope = icDecisionScope(user);
  const where = scope.sql;
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ic_decisions d WHERE ${where}`)
    .bind(...scope.binds).first<{ n: number }>();
  return Number(row?.n) || 0;
}

/**
 * D10464 — the decisions the caller still has to vote on, decided in SQL
 * before any limit. Not decided, the caller on the roster
 * (`ic_decision_voters`), and no row of theirs in `ic_votes` (a recusal is a
 * row, so a recused member is not asked again), all under `icDecisionScope`.
 * The commit room used to work this out on the page from the 100 most
 * recently updated decisions, so an older open decision past that page
 * dropped off the member's list. `total` counts every match; `rows` is the
 * newest `limit` of them, undetailed: the commit room reuses the history
 * list's summary for a decision on both, and reads the detail of the rest.
 */
async function decisionsToVote(env: Env, user: User, limit = 100): Promise<{ total: number; rows: DecisionRow[] }> {
  const scope = icDecisionScope(user);
  const where = `${scope.sql} AND d.status IS NOT 'decided'
    AND EXISTS (SELECT 1 FROM ic_decision_voters dv WHERE dv.ic_decision_id = d.id AND dv.user_id = ?)
    AND NOT EXISTS (SELECT 1 FROM ic_votes mv WHERE mv.ic_decision_id = d.id AND mv.user_id = ?)`;
  const rows = await env.DB.prepare(
    `SELECT d.*, COUNT(*) OVER () AS to_vote_total FROM ic_decisions d WHERE ${where}
      ORDER BY d.updated_at DESC, d.id DESC LIMIT ?`
  ).bind(...scope.binds, user.id, user.id, Math.max(1, Math.min(500, Math.trunc(limit))))
    .all<DecisionRow & { to_vote_total: number }>();
  const found = (rows.results || []) as Array<DecisionRow & { to_vote_total: number }>;
  const total = found.length ? Number(found[0].to_vote_total) : 0;
  return { total, rows: found.map(({ to_vote_total: _n, ...d }) => d as DecisionRow) };
}

/** Each decision's votes, conditions and roster, read through the decision already loaded under the scope. */
async function withDetail(env: Env, rows: DecisionRow[]): Promise<DetailedDecision[]> {
  const out: DetailedDecision[] = [];
  for (const d of rows) {
    const votes = await env.DB.prepare(
      `SELECT v.vote, v.rationale, v.user_id, v.created_at, u.name AS user_name
         FROM ic_votes v LEFT JOIN users u ON u.id = v.user_id
        WHERE v.ic_decision_id = ? ORDER BY v.created_at ASC`
    ).bind(d.id).all<VoteRow>();
    // The conditions ride the same read: a condition is visible exactly when
    // its decision is, so no second predicate exists to forget.
    const conditions = await env.DB.prepare(
      `SELECT uid, body, status, created_by, created_at, resolved_at, resolved_by, owner_user_id, owner_label
         FROM ic_conditions WHERE ic_decision_id = ? ORDER BY created_at ASC`
    ).bind(d.id).all<ConditionRow>();
    // D6143: the roster rides the same read, for the same reason.
    const voters = await loadVoters(env, d.id);
    out.push({ ...d, votes: (votes.results || []) as VoteRow[], conditions: (conditions.results || []) as ConditionRow[], voters });
  }
  return out;
}

/**
 * D467 — THE WIRE GATE'S COUNT, SPLIT BY WHAT THIS CALLER MAY SEE.
 *
 * `POST /api/deals/:id/transfers` (D462) refuses while an IC condition on the
 * deal is open. It used to count those conditions across every firm's
 * decisions on the deal and put the number in its 409, so a partner learned
 * how many open conditions ANOTHER firm's committee had on a deal they shared.
 * D467 scopes IC work by firm, so the count the caller is told goes through
 * `icDecisionScope` like every other IC read — which is why this lives in this
 * file rather than in `deals.ts`.
 *
 * `hidden` is the open conditions on decisions this caller may not see. The
 * gate still refuses on them (a wire is not the place to weaken a fraud
 * control) but says nothing about how many there are or whose they are.
 *
 * A failed read THROWS. It used to be caught into 0, which let the wire
 * through on a read that never happened.
 */
export async function openConditionsOnDeal(
  env: Env, user: User, dealId: number,
): Promise<{ visible: number; hidden: number }> {
  const scope = icDecisionScope(user);
  const where = `d.deal_id = ? AND cond.status = 'open' AND ${scope.sql}`;
  const visible = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ic_conditions cond JOIN ic_decisions d ON d.id = cond.ic_decision_id WHERE ${where}`
  ).bind(dealId, ...scope.binds).first<{ n: number }>();
  const total = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ic_conditions cond JOIN ic_decisions d ON d.id = cond.ic_decision_id
      WHERE d.deal_id = ? AND cond.status = 'open'`
  ).bind(dealId).first<{ n: number }>();
  const v = Number(visible?.n) || 0;
  return { visible: v, hidden: Math.max(0, (Number(total?.n) || 0) - v) };
}

async function tally(env: Env, decisionId: number): Promise<{ yes: number; no: number; abstain: number; recused: number }> {
  const rows = await env.DB.prepare(
    'SELECT vote, COUNT(*) AS n FROM ic_votes WHERE ic_decision_id = ? GROUP BY vote'
  ).bind(decisionId).all<{ vote: string; n: number }>();
  // A RECUSAL IS COUNTED BESIDE THE TALLY, NEVER IN IT. The voter declared a
  // conflict and leaves the yes/no/abstain denominator — an abstention is a
  // vote cast and stays in it. The two were one value before `recused`
  // joined the vocabulary, which is the conflation the ID3 artboard's note
  // is written against.
  const out = { yes: 0, no: 0, abstain: 0, recused: 0 };
  for (const row of (rows.results || [])) {
    if (row.vote in out) (out as any)[row.vote] = Number(row.n) || 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// D10465 — the meeting a decision was taken in, and the decision's versions.
//
// THE MEETING IS STORED, NOT LOOKED UP. A decision's roster and minutes used
// to come from the deal's newest `ic_meetings` row, so scheduling a later
// meeting for the deal replaced what a decision already taken showed. When a
// decision is recorded, `PUT /:uid` now stores the meeting it was taken in on
// `ic_decisions.meeting_id`: the one the author names, or the deal's meeting
// at that moment (`dealMeetingNow`). A recorded decision reads only that
// meeting; one recorded before the store reads as not linked, and no meeting
// is guessed for it. An undecided decision has no stored meeting yet and
// shows the deal's meeting at this moment, the one recording would store.
// Every other meeting for the deal after the one shown is listed apart.
// ---------------------------------------------------------------------------

type MeetingRow = {
  id: number; uid: string; title: string | null; start_at: string | null; status: string | null;
  organizer_user_id: number | null; minutes: string | null;
  minutes_recorded_at: string | null; minutes_recorded_by: number | null;
};

/**
 * The deal's meeting at this moment: the newest one that has started and was
 * not cancelled, else the soonest one still to come. A cancelled meeting is
 * never where a decision was taken.
 */
async function dealMeetingNow(env: Env, dealId: number): Promise<MeetingRow | null> {
  return env.DB.prepare(
    `SELECT id, uid, title, start_at, status, organizer_user_id, minutes, minutes_recorded_at, minutes_recorded_by
       FROM ic_meetings
      WHERE deal_id = ? AND status <> 'cancelled'
      ORDER BY CASE WHEN datetime(start_at) <= datetime('now') THEN 0 ELSE 1 END,
               CASE WHEN datetime(start_at) <= datetime('now') THEN datetime(start_at) END DESC,
               datetime(start_at) ASC, id DESC
      LIMIT 1`
  ).bind(dealId).first<MeetingRow>();
}

async function meetingById(env: Env, id: number): Promise<MeetingRow | null> {
  return env.DB.prepare(
    `SELECT id, uid, title, start_at, status, organizer_user_id, minutes, minutes_recorded_at, minutes_recorded_by
       FROM ic_meetings WHERE id = ?`
  ).bind(id).first<MeetingRow>();
}

/** A meeting the author may name for this decision: one of its deal's, not cancelled. */
async function namedDealMeeting(env: Env, d: DecisionRow, meetingUid: string): Promise<MeetingRow | null> {
  if (d.deal_id == null) return null;
  return env.DB.prepare(
    `SELECT id, uid, title, start_at, status, organizer_user_id, minutes, minutes_recorded_at, minutes_recorded_by
       FROM ic_meetings WHERE uid = ? AND deal_id = ? AND status <> 'cancelled'`
  ).bind(meetingUid, d.deal_id).first<MeetingRow>();
}

const NOT_LINKED = {
  room: 'No IC meeting is linked to this decision, so no attendee roster can be read.',
  minutes: 'No IC meeting is linked to this decision, so there are no minutes to read.',
};
const NO_DEAL_MEETING = {
  room: 'No IC meeting is linked to this decision’s deal, so no attendee roster can be read.',
  minutes: 'No IC meeting is linked to this decision’s deal, so there are no minutes to read.',
};

/** Who was invited to `meeting` and what it concluded, in the shapes the commit room has always served. */
async function roomAndMinutes(env: Env, user: User, meeting: MeetingRow): Promise<{ room: any; minutes: any }> {
  // WHO WAS IN THE ROOM, WHICH IS NOT WHO MAY VOTE. `ic_meeting_attendees`
  // is a real invited roster with an RSVP. It is the closest thing the schema
  // has to the artboard's "Eligible voters", and it is NOT that: an invitation
  // is not a voting entitlement, and labelling it as one would invent a
  // governance rule the product does not enforce.
  const att = await env.DB.prepare(
    'SELECT rsvp, COUNT(*) AS n FROM ic_meeting_attendees WHERE meeting_id = ? GROUP BY rsvp'
  ).bind(meeting.id).all<{ rsvp: string; n: number }>().catch(() => null);
  const byRsvp: Record<string, number> = {};
  let invited = 0;
  for (const a of ((att?.results || []) as any[])) {
    byRsvp[String(a.rsvp)] = Number(a.n) || 0;
    invited += Number(a.n) || 0;
  }
  const room = {
    available: true,
    invited,
    by_rsvp: byRsvp,
    meeting_uid: meeting.uid,
    meeting_title: meeting.title ?? null,
    starts_at: meeting.start_at ?? null,
    status: meeting.status ?? null,
  };
  // Minutes (migration 334): what the room concluded, written after it. The
  // organiser or an admin records them; everyone who can see the decision
  // reads them. Unrecorded is a state, not an absence of the store.
  let recordedByName: string | null = null;
  if (meeting.minutes_recorded_by != null) {
    const recorder = await env.DB.prepare('SELECT name FROM users WHERE id = ?')
      .bind(meeting.minutes_recorded_by).first<{ name: string }>().catch(() => null);
    recordedByName = recorder?.name ?? null;
  }
  const minutes = {
    available: true,
    meeting_uid: meeting.uid,
    meeting_title: meeting.title ?? null,
    recorded: meeting.minutes != null && String(meeting.minutes).trim().length > 0,
    minutes: meeting.minutes ?? null,
    recorded_by: recordedByName,
    recorded_at: meeting.minutes_recorded_at ?? null,
    may_record: meeting.organizer_user_id === user.id || isAdmin(user),
  };
  return { room, minutes };
}

/**
 * The meeting block for one decision the caller may already see:
 * `source` is `stored` (recorded, with its meeting), `deal` (not yet recorded:
 * the deal's meeting at this moment) or `none`. `later_meetings` are the deal's
 * other meetings that start after the one shown, cancelled ones included,
 * never in its place. `may_link` is true for the author or an Admin on a
 * recorded decision with no stored meeting, with the deal's meetings to pick
 * from. A failed read is `available: false`, never 'not linked'.
 */
export async function meetingBlock(env: Env, user: User, d: DecisionRow): Promise<any> {
  try {
    const decided = d.status === 'decided';
    // Selected with `d.*`, so a database without the column is one that cannot say.
    if (decided && d.meeting_id === undefined) throw new Error('ic_decisions.meeting_id is not readable');
    let meeting: MeetingRow | null = null;
    let source: 'stored' | 'deal' | 'none' = 'none';
    if (decided) {
      if (d.meeting_id != null) { meeting = await meetingById(env, Number(d.meeting_id)); source = meeting ? 'stored' : 'none'; }
    } else if (d.deal_id != null) {
      meeting = await dealMeetingNow(env, Number(d.deal_id));
      source = meeting ? 'deal' : 'none';
    }
    const mayLink = decided && d.meeting_id == null && d.deal_id != null
      && (d.created_by === user.id || isAdmin(user));
    const block: any = { available: true, source, meeting: null, later_meetings: [], may_link: mayLink };
    if (meeting) {
      const { room, minutes } = await roomAndMinutes(env, user, meeting);
      block.meeting = { uid: meeting.uid, title: meeting.title ?? null, start_at: meeting.start_at ?? null, status: meeting.status ?? null };
      block.room = room;
      block.minutes = minutes;
      if (d.deal_id != null && meeting.start_at != null) {
        const later = await env.DB.prepare(
          `SELECT uid, title, start_at, status, cancel_reason FROM ic_meetings
            WHERE deal_id = ? AND id <> ? AND datetime(start_at) > datetime(?)
            ORDER BY datetime(start_at) ASC, id ASC LIMIT 50`
        ).bind(d.deal_id, meeting.id, meeting.start_at).all<any>();
        block.later_meetings = later.results || [];
      }
    } else {
      const words = decided ? NOT_LINKED : NO_DEAL_MEETING;
      block.reason = decided
        ? 'No IC meeting is linked to this decision. It was recorded without one, and none is guessed.'
        : 'No IC meeting is linked to this decision’s deal.';
      block.room = { available: false, reason: words.room };
      block.minutes = { available: false, reason: words.minutes };
    }
    if (mayLink) {
      const options = await env.DB.prepare(
        `SELECT uid, title, start_at, status FROM ic_meetings
          WHERE deal_id = ? AND status <> 'cancelled'
          ORDER BY datetime(start_at) DESC, id DESC LIMIT 50`
      ).bind(d.deal_id).all<any>();
      block.deal_meetings = options.results || [];
    }
    return block;
  } catch {
    const reason = 'The meeting this decision was taken in could not be read.';
    return {
      available: false, reason, later_meetings: null, may_link: false,
      room: { available: false, reason }, minutes: { available: false, reason },
    };
  }
}

/** A closed version's ballots as stored, oldest first; null when the snapshot cannot be read. */
function ballotsOf(json: string | null): any[] | null {
  const rows = jload(json, null);
  return Array.isArray(rows) ? rows : null;
}

/** Yes/no/abstain/recused counted from a ballot snapshot, the way `tally` counts live votes. */
function ballotTally(ballots: any[] | null): { yes: number; no: number; abstain: number; recused: number } | null {
  if (!ballots) return null;
  const out = { yes: 0, no: 0, abstain: 0, recused: 0 };
  for (const b of ballots) if (b && String(b.vote) in out) (out as any)[String(b.vote)] += 1;
  return out;
}

/**
 * The decision's versions, oldest first. Empty `rows` is a decision never
 * amended: it has one version, the record itself. A closed row is as it
 * stood when it closed, with its ballots; the current row takes its decision,
 * outcome and date from the live record. A failed read is
 * `available: false`, never an empty history.
 */
async function versionsBlock(env: Env, d: DecisionRow): Promise<any> {
  try {
    const rows = await env.DB.prepare(
      `SELECT v.uid, v.version, v.status, v.decision, v.outcome, v.decided_at, v.ballots_json, v.opened_at,
              v.amended_by, au.name AS amended_by_name, v.reason, v.closed_at, v.closed_by, cu.name AS closed_by_name,
              m.uid AS meeting_uid, m.title AS meeting_title, m.start_at AS meeting_start_at
         FROM ic_decision_versions v
         LEFT JOIN users au ON au.id = v.amended_by
         LEFT JOIN users cu ON cu.id = v.closed_by
         LEFT JOIN ic_meetings m ON m.id = v.meeting_id
        WHERE v.ic_decision_id = ? ORDER BY v.version ASC`
    ).bind(d.id).all<any>();
    const list = (rows.results || []) as any[];
    return {
      available: true,
      current_version: list.length ? Math.max(...list.map((v) => Number(v.version) || 0)) : 1,
      rows: list.map((v) => {
        const current = v.status === 'current';
        const ballots = current ? null : ballotsOf(v.ballots_json);
        return {
          uid: v.uid,
          version: Number(v.version),
          status: current ? 'current' : 'closed',
          decision: current ? d.decision : v.decision,
          outcome: current ? d.outcome : v.outcome,
          decided_at: current ? d.decided_at : v.decided_at,
          opened_at: v.opened_at,
          amended_by: v.amended_by != null ? { id: v.amended_by, name: v.amended_by_name ?? null } : null,
          reason: v.reason ?? null,
          closed_at: v.closed_at ?? null,
          closed_by: v.closed_by != null ? { id: v.closed_by, name: v.closed_by_name ?? null } : null,
          meeting: current || !v.meeting_uid ? null
            : { uid: v.meeting_uid, title: v.meeting_title ?? null, start_at: v.meeting_start_at ?? null },
          ballots,
          tally: ballotTally(ballots),
        };
      }),
    };
  } catch {
    return { available: false, reason: 'The revision history could not be read. Nothing is known either way.' };
  }
}

async function dto(env: Env, d: DecisionRow, opts: { votes?: boolean; user?: User } = {}): Promise<any> {
  const proj = d.project_id
    ? await env.DB.prepare('SELECT id, uid, name, sector, stage, status FROM projects WHERE id = ? AND deleted_at IS NULL').bind(d.project_id).first<any>()
    : null;
  const base: any = {
    id: d.id, uid: d.uid, project_id: d.project_id, deal_id: d.deal_id,
    project: proj || null,
    title: d.title, memo: d.memo, terms: jload(d.terms_json, null),
    status: d.status, decision: d.decision, outcome: d.outcome,
    created_by: d.created_by, decided_at: d.decided_at,
    dd_case_id: d.dd_case_id ?? null,
    created_at: d.created_at, updated_at: d.updated_at,
    tally: await tally(env, d.id),
  };
  if (d.dd_case_id != null) {
    base.dd_case = await env.DB.prepare('SELECT uid, subject_label, status FROM dd_cases WHERE id = ?')
      .bind(d.dd_case_id).first<any>().catch(() => null);
  }
  if (opts.votes) {
    const votes = await env.DB.prepare(
      `SELECT v.vote, v.rationale, v.user_id, v.created_at, u.name AS user_name
         FROM ic_votes v LEFT JOIN users u ON u.id = v.user_id
        WHERE v.ic_decision_id = ? ORDER BY v.created_at ASC`
    ).bind(d.id).all<any>();
    base.votes = votes.results || [];
    // The decision's conditions (migration 334), oldest first — the record a
    // later stage checks.
    const conditions = await env.DB.prepare(
      `SELECT cond.uid, cond.body, cond.status, cond.created_by, cond.created_at,
              cond.resolved_at, cond.resolved_by, cu.name AS created_by_name, ru.name AS resolved_by_name,
              cond.owner_user_id, ou.name AS owner_name, cond.owner_label
         FROM ic_conditions cond
         LEFT JOIN users cu ON cu.id = cond.created_by
         LEFT JOIN users ru ON ru.id = cond.resolved_by
         LEFT JOIN users ou ON ou.id = cond.owner_user_id
        WHERE cond.ic_decision_id = ? ORDER BY cond.created_at ASC`
    ).bind(d.id).all<any>();
    base.conditions = conditions.results || [];
    // D6143: eligible, voted, recused, to vote and who has not voted.
    const voters = await loadVoters(env, d.id);
    base.roster = rosterSummary(voters, base.votes);
    // D10718: the rule copied when voting opened, who was present and whether quorum was met.
    base.quorum = await quorumBlock(env, d.id, voters, base.votes);
    // D10465: the versions, oldest first, and the meeting it was taken in.
    base.versions = await versionsBlock(env, d);
    if (opts.user) base.meeting = await meetingBlock(env, opts.user, d);
  }
  return base;
}

// ---------------------------------------------------------------------------
// GET /api/ic  — list decisions (filter by status / project_id)
// ---------------------------------------------------------------------------
r.get('/', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const status = c.req.query('status');
    const projectId = c.req.query('project_id');
    // The scope OPENS the clause rather than being appended after the reader's
    // filters. Same rows either way; the ordering is so that the one condition
    // that must never be absent is the first thing in the string, not the last
    // of a run of conditional `+=`s where the next filter could be added below
    // it and the predicate quietly left behind. `1=1` is gone with it — a base
    // that matches everything is only ever one deleted line away from being the
    // whole clause, which is what this endpoint shipped as.
    const scope = icDecisionScope(user);
    const params: any[] = [...scope.binds];
    let where = scope.sql;
    if (status) { where += ' AND d.status = ?'; params.push(status); }
    if (projectId) { where += ' AND d.project_id = ?'; params.push(Number(projectId)); }
    const rows = await c.env.DB.prepare(
      `SELECT d.* FROM ic_decisions d WHERE ${where} ORDER BY d.updated_at DESC LIMIT 500`
    ).bind(...params).all<DecisionRow>();
    const items: any[] = [];
    for (const d of (rows.results || []) as DecisionRow[]) items.push(await dto(c.env, d));
    return c.json({ items });
  } catch (e) { return mapError(c, e); }
});

// POST /api/ic  — create a decision (optionally seed memo from scoring deal-memo)
r.post('/', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    const title = body.title ? String(body.title).slice(0, 300) : null;
    if (!title) return c.json({ detail: 'title required' }, 400);
    const projectId = body.project_id != null ? Number(body.project_id) : null;
    if (projectId != null && Number.isFinite(projectId)) {
      const proj = await c.env.DB.prepare('SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(projectId).first<{ id: number }>();
      if (!proj) return c.json({ detail: 'Project not found' }, 404);
      // D702 — the decision's response names the venture, so an investor may
      // not point one at a venture its founder keeps to introductions.
      if (!(await findableBy(c.env, user, projectId))) return c.json({ detail: 'Project not found' }, 404);
    }
    // `deal_id` was the one foreign key on this row that nothing checked, so a
    // create could point a decision at any integer — and that id is copied
    // straight into `decision_journal_entries.deal_id` by the vote handler
    // below. Checked the same way `project_id` is, one line above: existence
    // only. Which deals a caller may see is the Deal Flow surface's question
    // and `deals` carries no company column by design (migration 194 says why);
    // what this closes is a decision that references a row that is not there.
    const dealId = body.deal_id != null ? Number(body.deal_id) : null;
    if (dealId != null && Number.isFinite(dealId)) {
      const deal = await c.env.DB.prepare('SELECT id FROM deals WHERE id = ?').bind(dealId).first<{ id: number }>();
      if (!deal) return c.json({ detail: 'Deal not found' }, 404);
    }
    let memo = body.memo ? String(body.memo).slice(0, 20000) : null;
    // Optional: seed the memo from the latest stored scoring deal-memo. Main
    // stores deal memos as structured columns in `deal_memos` (not a single
    // free-text blob), so compose a readable memo from the narrative fields.
    if (!memo && (body.from_scoring || c.req.query('from_scoring')) && projectId != null) {
      const dm = await c.env.DB.prepare(
        "SELECT problem, solution, why_now, key_insight, risks FROM deal_memos WHERE project_id = ? ORDER BY created_at DESC LIMIT 1"
      ).bind(projectId).first<any>().catch(() => null);
      if (dm) {
        const parts: string[] = [];
        if (dm.problem) parts.push(`Problem: ${dm.problem}`);
        if (dm.solution) parts.push(`Solution: ${dm.solution}`);
        if (dm.why_now) parts.push(`Why now: ${dm.why_now}`);
        if (dm.key_insight) parts.push(`Key insight: ${dm.key_insight}`);
        if (dm.risks) parts.push(`Risks: ${dm.risks}`);
        if (parts.length) memo = parts.join('\n\n').slice(0, 20000);
      }
    }
    const termsJson = body.terms != null ? JSON.stringify(body.terms) : null;
    // Task #83 — an IC decision may carry the Due-Diligence case it was formed
    // from, so the Diligence → Commit hand-off is a real link, not a re-search.
    let ddCaseId: number | null = null;
    if (body.dd_case_id != null && Number.isFinite(Number(body.dd_case_id))) {
      const cs = await c.env.DB.prepare('SELECT id FROM dd_cases WHERE id = ?').bind(Number(body.dd_case_id)).first<{ id: number }>();
      if (cs) ddCaseId = Number(cs.id);
    }
    // The firm this decision belongs to (migration 219), taken from the
    // creator's VERIFIED active company — `activeCompanyFor` checks the header
    // against `user_company_links` and returns null for any claim that does not
    // hold, so a forged `X-Company-Id` files the row under nobody rather than
    // under someone else. Null is a real state: the creator has no company, or
    // has not chosen one, and `icDecisionScope` then shows the row to them and
    // to whoever votes on it — never to a firm at large.
    const companyId = await activeCompanyFor(c, user);
    // D6143 (Q4 A): the author may pick the voters when opening. Checked
    // before anything is written, so a refused roster opens no decision.
    let rosterIds: number[] = [];
    if (body.voter_user_ids != null) {
      const checked = await checkRoster(c.env, companyId, body.voter_user_ids);
      if (!checked.ok) return c.json(checked.body, checked.status);
      rosterIds = checked.ids;
    }
    const uid = newUid();
    const ins = await c.env.DB.prepare(
      `INSERT INTO ic_decisions (uid, project_id, deal_id, dd_case_id, title, memo, terms_json, status, created_by, company_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`
    ).bind(uid, projectId, dealId, ddCaseId, title, memo, termsJson, user.id, companyId, nowIso(), nowIso()).run();
    const newId = Number((ins as any).meta?.last_row_id);
    if (rosterIds.length) {
      const at = nowIso();
      await c.env.DB.batch(rosterIds.map((voterId) => c.env.DB.prepare(
        'INSERT OR IGNORE INTO ic_decision_voters (ic_decision_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)'
      ).bind(newId, voterId, user.id, at)));
    }
    const d = await c.env.DB.prepare('SELECT * FROM ic_decisions WHERE id = ?')
      .bind(newId).first<DecisionRow>();
    return c.json(await dto(c.env, d!, { votes: true, user }), 201);
  } catch (e) { return mapError(c, e); }
});

/**
 * D1246 (#3261) — "Send to IC" from a decided Due Diligence case (#2385 owner
 * question 5): a draft decision with the case attached, written here so the
 * insert, its company scope and its project check stay in the one file that
 * owns `ic_decisions`. `POST /api/dd/cases/:uid/ic` calls it after its own
 * gates (Admin or the case lead, a decided case, none sent yet); this adds
 * the Commit stage's own: `canUseIc`, and that an investor may point a
 * decision only at a venture they can find (D702).
 */
export async function createIcRecordForCase(
  c: any,
  user: User,
  args: { title: string; projectId: number | null; dealId: number | null; ddCaseId: number },
): Promise<{ ok: true; uid: string; status: string } | { ok: false; status: 403 | 404; error: string }> {
  if (!canUseIc(user)) return { ok: false, status: 403, error: 'Only an Admin, a partner or an investor can open an IC record.' };
  const projectId = args.projectId != null && Number.isFinite(args.projectId) ? args.projectId : null;
  if (projectId != null) {
    const proj = await c.env.DB.prepare('SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(projectId).first();
    if (!proj || !(await findableBy(c.env, user, projectId))) return { ok: false, status: 404, error: 'The startup this case is about could not be found.' };
  }
  let dealId = args.dealId != null && Number.isFinite(args.dealId) ? args.dealId : null;
  if (dealId != null) {
    const deal = await c.env.DB.prepare('SELECT id FROM deals WHERE id = ?').bind(dealId).first();
    if (!deal) dealId = null;
  }
  const companyId = await activeCompanyFor(c, user);
  const uid = newUid();
  await c.env.DB.prepare(
    `INSERT INTO ic_decisions (uid, project_id, deal_id, dd_case_id, title, memo, terms_json, status, created_by, company_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, 'draft', ?, ?, ?, ?)`
  ).bind(uid, projectId, dealId, args.ddCaseId, args.title.slice(0, 300), user.id, companyId, nowIso(), nowIso()).run();
  return { ok: true, uid, status: 'draft' };
}

/**
 * D1246 — the IC record a Due Diligence case was sent to, through IC's own
 * scope: a case lead who cannot open the record in IC does not learn its uid
 * from the case either.
 */
export async function icRecordForCase(env: Env, user: User, caseId: number): Promise<{ uid: string; status: string } | null> {
  const scope = icDecisionScope(user);
  const row = await env.DB.prepare(
    `SELECT d.uid, d.status FROM ic_decisions d WHERE d.dd_case_id = ? AND ${scope.sql} ORDER BY d.id DESC LIMIT 1`
  ).bind(caseId, ...scope.binds).first<{ uid: string; status: string }>();
  return row ? { uid: String(row.uid), status: String(row.status) } : null;
}

/**
 * D1246 — whether a case has gone to IC at all, whoever's firm holds the
 * record. A case goes once; this answers yes or no and returns nothing of
 * the record, so it needs no scope.
 */
export async function caseSentToIc(env: Env, caseId: number): Promise<boolean> {
  const row = await env.DB.prepare('SELECT 1 AS x FROM ic_decisions WHERE dd_case_id = ? LIMIT 1').bind(caseId).first();
  return !!row;
}

// ---------------------------------------------------------------------------
// GET /api/ic/commit-room — canvas ID3, the desk behind `/deals/commit`.
//
// REGISTERED BEFORE `/:uid` ON PURPOSE. Hono matches in registration order, so
// a literal that lands after a parameter is unreachable — `commit-room` would
// be read as a uid and 404. Same ordering care `/deals/screening` needs ahead
// of `/deals/:id`.
//
// AND IT LIVES IN THIS FILE RATHER THAN `deals.ts` FOR ONE REASON: the scope.
// `icDecisionScope` is what stands between one firm's memo and another's, and
// this file's own header says three copies of a query is three chances for the
// next one to be written without the predicate. A commit-room read in a file
// that does not import the scope helper is exactly how that hole gets reopened.
//
// THE OPS ROW UNDER THIS ARTBOARD CARRIED A FALSE REASON, the same defect ID2
// found one zone earlier. `investorZoneActions` marked `Close vote` unbuilt
// because "no vote is opened here, so none can be closed". A vote is opened
// and closed, both stored and both served:
//
//   `POST /api/ic/:uid/vote` moves a decision from `draft` to `voting` on the
//   first vote cast. `PUT /api/ic/:uid` with a `decision` forces `decided`
//   and stamps `decided_at`.
//
// What is missing is a SCREEN, which is a much narrower claim and the one the
// table now makes.
//
// WHAT THE ARTBOARD DRAWS THAT NO STORE HELD when this route was written —
// recusal, conditions, quorum and minutes — was first returned as an explicit
// unavailable-with-reason rather than omitted. D461 (wave 8) built three of
// the four: `recused` is a vote value with its declaration required as the
// rationale, conditions are their own table, and minutes live on the meeting.
// QUORUM is stored since D10718: the firm's rule is copied onto a decision
// when its voting opens, and each row states that copy and its result.
//
// RECUSAL IS THE ONE THAT MUST NOT BE FAKED, and the distinction the
// artboard's note makes load-bearing survives the build: an abstention is a
// vote CAST — the voter was counted and declined — while a recusal is a
// declared conflict that removes the voter from the DENOMINATOR. Mapping one
// onto the other would put a false statement about a conflict of interest on
// a fund's screen, which is why they are different values with different
// arithmetic rather than two spellings of one.
// ---------------------------------------------------------------------------
r.get('/commit-room', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);

    // THE SAME LIST READ `research.ts` USES, not a second copy of it. That is
    // the whole reason `scopedDecisions` is exported rather than inlined here.
    const list = await scopedDecisions(c.env, user, 100);
    // D10464: what the history list was cut from, and the decisions the caller
    // still has to vote on, filtered in SQL before any limit.
    const inScope = await scopedDecisionCount(c.env, user);
    const toVote = await decisionsToVote(c.env, user, 100);

    // One decision as the commit room lists it: the history rows and the
    // 'mine to vote' rows share this shape.
    const summarize = async (d: DetailedDecision): Promise<any> => {
      const cast = d.votes;
      const proj = d.project_id
        ? await c.env.DB.prepare('SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL')
          .bind(d.project_id).first<{ name: string }>().catch(() => null)
        : null;
      return {
        uid: d.uid,
        title: d.title,
        project_name: proj?.name ?? null,
        deal_id: d.deal_id ?? null,
        // WHO MAY CLOSE THIS ONE, and the reason it travels with the summary.
        // `PUT /:uid` admits the decision's author and an admin, and refuses a
        // colleague with a 403 — a rule about authorship inside a firm, not a
        // tenancy boundary. Without this field the Commit page would have to
        // offer the close form to everyone who can SEE the decision and let the
        // 403 be the explanation, which is a control teaching a reader it is
        // dead by failing. Additive: no existing consumer reads it.
        created_by: d.created_by ?? null,
        status: d.status,
        decision: d.decision ?? null,
        decided_at: d.decided_at ?? null,
        votes_cast: cast.length,
        rationales: cast.filter((v) => String(v.rationale || '').trim().length > 0).length,
        tally: await tally(c.env, d.id),
        votes: cast.map((v) => ({
          user_id: v.user_id,
          user_name: v.user_name ?? null,
          vote: v.vote,
          rationale: String(v.rationale || '').trim() || null,
          created_at: v.created_at,
        })),
        conditions: {
          open: (d.conditions || []).filter((cond) => cond.status === 'open').length,
          total: (d.conditions || []).length,
        },
        // D6143: who may vote, from the decision's roster; null with a reason when it has none.
        roster: rosterSummary(d.voters, cast),
        // D10718: the decision's own copy of the rule, and its result.
        quorum: await quorumBlock(c.env, d.id, d.voters, cast),
      };
    };

    const byStatus: Record<string, number> = { draft: 0, voting: 0, decided: 0 };
    const summaries: any[] = [];
    let rationalesRecorded = 0;
    let votesTotal = 0;

    for (const d of list) {
      if (d.status in byStatus) byStatus[d.status] += 1;
      const cast = d.votes;
      votesTotal += cast.length;
      // A rationale is NOT NULL-able in the column and not required by the
      // vote endpoint, so "how many carry one" is a real, countable fact —
      // and it is the fact the artboard's `Rationale required` claim needs
      // checking against. Blank-but-present counts as absent: a rationale of
      // spaces is not a reason.
      rationalesRecorded += cast.filter((v) => String(v.rationale || '').trim().length > 0).length;
      summaries.push(await summarize(d));
    }
    // A decision already summarised for the history list is not read twice.
    const byUid = new Map(summaries.map((row) => [row.uid, row]));
    const toVoteRows: any[] = [];
    for (const d of toVote.rows) toVoteRows.push(byUid.get(d.uid) ?? await summarize((await withDetail(c.env, [d]))[0]));

    // The newest decision in scope is what the artboard's first chip shows.
    // "This deal" on a page that is not scoped to one deal means the decision
    // most recently touched, and the page says so rather than implying the
    // reader picked it.
    const current = summaries[0] ?? null;

    // D10465: the room and the minutes come from the meeting the current
    // decision was taken in (stored when it was recorded), or, while it is
    // undecided, the deal's meeting at this moment. The deal's later
    // meetings are listed apart and never replace it. With none: 'No IC
    // meeting is linked', and nothing is guessed for an older record.
    let room: any = { available: false, reason: NO_DEAL_MEETING.room };
    let minutes: any = { available: false, reason: NO_DEAL_MEETING.minutes };
    let laterMeetings: any = { available: true, rows: [] };
    if (list[0]) {
      const block = await meetingBlock(c.env, user, list[0]);
      // An invitation is not a vote: the commit room says so beside the count.
      room = block.room.available
        ? { ...block.room, note: 'An invitation to the meeting, not an entitlement to vote. Who may vote is the decision’s own roster.' }
        : block.room;
      minutes = block.minutes;
      laterMeetings = block.available
        ? { available: true, rows: block.later_meetings }
        : { available: false, reason: block.reason };
    }

    return c.json({
      decisions: {
        available: true,
        total: list.length,
        // D10464: the history list is the newest `limit` of `in_scope`
        // decisions, so the page never implies it is the whole set.
        in_scope: inScope,
        limit: 100,
        by_status: byStatus,
        rows: summaries,
      },
      // D10464: its own list with its own count, separate from the history.
      // `total` counts every open decision whose roster names the caller with
      // no vote of theirs; `rows` is the newest `limit` of them.
      mine_to_vote: {
        available: true,
        total: toVote.total,
        limit: 100,
        rows: toVoteRows,
      },
      current,
      // The artboard says "Rationale required". Since D494 the vote endpoint
      // refuses a vote without one; the column stays nullable, so a vote cast
      // before then may carry none. Both facts are reported, so the count is
      // what was written and `enforced` is the rule new votes meet.
      rationale: {
        recorded: rationalesRecorded,
        total: votesTotal,
        enforced: true,
        note: 'POST /api/ic/:uid/vote refuses a vote without a rationale (D494). '
          + 'Votes cast before that may carry none, so the count is what was actually written.',
      },
      room,
      // RECUSAL IS A REAL VALUE NOW (D461). `ic_votes.vote` carries no CHECK,
      // so `recused` joined the vocabulary at the vote endpoint with the
      // declaration required as its rationale; the tally counts recusals
      // beside the denominator and never in it.
      recusal: {
        available: true,
        recused: list.reduce((n, d) => n + d.votes.filter((v) => v.vote === 'recused').length, 0),
        note: 'A recusal is a declared conflict: the voter writes the declaration as the vote’s rationale, '
          + 'is counted as recused, and leaves the yes/no/abstain denominator. An abstention is a vote cast '
          + 'and stays in it.',
      },
      // CONDITIONS ARE A STORE NOW (migration 334): one row per condition on a
      // decision, open | met | waived, and an open one is what ID4's Blocking
      // chip reads.
      conditions: {
        available: true,
        rows: list.flatMap((d) => (d.conditions || []).map((cond) => ({
          ...cond,
          decision_uid: d.uid,
          decision_title: d.title,
          deal_id: d.deal_id ?? null,
        }))),
      },
      minutes,
      later_meetings: laterMeetings,
      // D10718: the current decision's, like `room` and `minutes`; each row carries its own.
      quorum: current?.quorum ?? { available: false, reason: 'No decision is on record here, so there is no quorum to state.' },
      // The correction this artboard is really about, carried in the payload so
      // the page states it from the record rather than from a comment.
      close_vote: {
        served: true,
        screen: false,
        note: 'A vote opens when the first vote is cast (POST /api/ic/:uid/vote moves draft → voting) and closes '
          + 'when a decision is set (PUT /api/ic/:uid forces decided and stamps decided_at). Both are served; '
          + 'no screen offers the form yet.',
      },
    });
  } catch (e) { return mapError(c, e); }
});

// ---------------------------------------------------------------------------
// GET /api/ic/conditions — the conditions on every decision this caller may
// see, joined to the deal each could block. Canvas ID3's Conditions chip and
// ID4's Blocking chip read the same rows.
//
// REGISTERED BEFORE `/:uid`, like `commit-room`: Hono matches in registration
// order and `conditions` would otherwise be read as a decision uid. The scope
// is the decisions' own — a condition is visible exactly when its decision is,
// so the join carries `icDecisionScope` rather than a second predicate.
// ---------------------------------------------------------------------------
r.get('/conditions', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const status = String(c.req.query('status') || '');
    const scope = icDecisionScope(user);
    const params: any[] = [...scope.binds];
    let where = scope.sql;
    if (['open', 'met', 'waived'].includes(status)) { where += ' AND cond.status = ?'; params.push(status); }
    const rows = await c.env.DB.prepare(
      `SELECT cond.id, cond.uid, cond.ic_decision_id, cond.body, cond.status,
              cond.created_by, cond.created_at, cond.resolved_at, cond.resolved_by,
              d.title AS decision_title, d.deal_id AS deal_id,
              cu.name AS created_by_name, ru.name AS resolved_by_name,
              cond.owner_user_id, ou.name AS owner_name, cond.owner_label
         FROM ic_conditions cond
         JOIN ic_decisions d ON d.id = cond.ic_decision_id
         LEFT JOIN users cu ON cu.id = cond.created_by
         LEFT JOIN users ru ON ru.id = cond.resolved_by
         LEFT JOIN users ou ON ou.id = cond.owner_user_id
        WHERE ${where}
        ORDER BY cond.created_at DESC LIMIT 500`
    ).bind(...params).all<any>();
    return c.json({ items: rows.results || [] });
  } catch (e) { return mapError(c, e); }
});

// GET /api/ic/:uid — detail with votes
r.get('/:uid', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const d = await loadDecision(c.env, user, c.req.param('uid'));
    if (!d) return c.json({ detail: 'Not found' }, 404);
    return c.json(await dto(c.env, d, { votes: true, user }));
  } catch (e) { return mapError(c, e); }
});

// PUT /api/ic/:uid — update memo/terms/status/decision/outcome (creator or admin)
r.put('/:uid', async (c) => {
  try {
    const user = await requireAuth(c);
    const body = await c.req.json().catch(() => ({} as any));
    if (body?.status !== undefined || body?.decision !== undefined || body?.outcome !== undefined) {
      const previewRefusal = investorPreviewRefusal(c, user);
      if (previewRefusal) return previewRefusal;
    }
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const d = await loadDecision(c.env, user, c.req.param('uid'));
    if (!d) return c.json({ detail: 'Not found' }, 404);
    // 403 here and 404 above, deliberately. The load has already established
    // the caller is entitled to SEE this decision — they wrote it, they are on
    // its committee, or it is their firm's — so "you may not edit this one" is
    // a rule about authorship inside a firm, not a tenancy boundary, and
    // telling a colleague the row exists gives away nothing they cannot read.
    if (d.created_by !== user.id && !isAdmin(user)) return c.json({ detail: 'Forbidden' }, 403);
    const title = body.title !== undefined ? (body.title ? String(body.title).slice(0, 300) : d.title) : d.title;
    const memo = body.memo !== undefined ? (body.memo ? String(body.memo).slice(0, 20000) : null) : d.memo;
    const termsJson = body.terms !== undefined ? (body.terms != null ? JSON.stringify(body.terms) : null) : d.terms_json;
    let status = d.status;
    if (body.status && ['draft', 'voting', 'decided'].includes(body.status)) status = body.status;
    let decision = d.decision;
    let decidedAt = d.decided_at;
    // D10465: recording stores the meeting the decision was taken in.
    let recording = false;
    if (body.decision !== undefined) {
      decision = body.decision && ['invest', 'pass', 'defer'].includes(body.decision) ? body.decision : null;
      // A RECORDED DECISION IS NEVER OVERWRITTEN. A different decision on a
      // decided record is an amendment: it closes the current version with
      // its date, outcome, ballots and meeting, and opens a new one.
      if (d.status === 'decided' && decision !== d.decision) {
        return amendDecision(c, user, d, body, decision, { title, memo, termsJson });
      }
      if (decision) { recording = d.status !== 'decided'; status = 'decided'; decidedAt = decidedAt || nowIso(); }
    }
    // D10465: `meeting_uid` names the meeting — when recording, in place of
    // the deal's meeting at this moment; on a recorded decision with no stored
    // meeting (one recorded before the store), to link one. Checked before
    // anything is written.
    let named: MeetingRow | null = null;
    if (body.meeting_uid != null && body.meeting_uid !== '') {
      if (!recording && status !== 'decided') {
        return refuse(c, 409, { code: 'meeting_link_needs_decision', message: IC_REFUSALS.meeting_link_needs_decision });
      }
      named = await namedDealMeeting(c.env, d, String(body.meeting_uid));
      if (!named) return refuse(c, 400, { code: 'meeting_not_for_deal', message: IC_REFUSALS.meeting_not_for_deal });
      if (!recording && d.meeting_id != null && Number(d.meeting_id) !== Number(named.id)) {
        return refuse(c, 409, { code: 'meeting_already_linked', message: IC_REFUSALS.meeting_already_linked });
      }
    }
    let outcome = d.outcome;
    if (body.outcome !== undefined) {
      outcome = body.outcome && ['open', 'vindicated', 'regret'].includes(body.outcome) ? body.outcome : null;
    }
    let ddCaseId = d.dd_case_id;
    if (body.dd_case_id !== undefined) {
      ddCaseId = null;
      if (body.dd_case_id != null && Number.isFinite(Number(body.dd_case_id))) {
        const cs = await c.env.DB.prepare('SELECT id FROM dd_cases WHERE id = ?').bind(Number(body.dd_case_id)).first<{ id: number }>();
        if (cs) ddCaseId = Number(cs.id);
      }
    }
    // D10718 — THE QUORUM RULE (D10400). Leaving `draft` opens voting: it needs
    // a roster, and copies the firm's rule. Reaching `decided`, whether by a
    // `decision` or by `status` alone, is checked against the decision's copy.
    // A decision with no copy (its voting opened before the rule, or it has no
    // firm and so no firm rule) has nothing to check and reads so.
    const closing = status === 'decided' && d.status !== 'decided';
    const opening = d.status === 'draft' && status !== 'draft' && d.company_id != null;
    let checked: { roster: number; present: number; yes: number; no: number } | null = null;
    if (opening || closing) {
      const voters = await loadVoters(c.env, d.id);
      if (opening && !voters.length) return refuse(c, 409, { code: 'roster_required', message: IC_QUORUM_REFUSALS.roster_required });
      const rule = closing
        ? await copiedQuorumRule(c.env, d.id) ?? (opening ? await firmQuorumRule(c.env, Number(d.company_id)) : null)
        : null;
      if (rule) {
        const cast = await c.env.DB.prepare('SELECT user_id, vote FROM ic_votes WHERE ic_decision_id = ?')
          .bind(d.id).all<{ user_id: number; vote: string }>();
        const q = quorumSummary(rule, voters, (cast.results || []) as RosterVote[]);
        if (!q.met) return refuse(c, 409, { code: 'quorum_not_met', message: `${IC_QUORUM_REFUSALS.quorum_not_met} ${q.statement}` });
        if (decision === 'invest' && !q.approval.majority) {
          return refuse(c, 409, { code: 'approval_not_reached', message: IC_QUORUM_REFUSALS.approval_not_reached });
        }
        checked = { roster: q.roster, present: q.present, yes: q.approval.yes, no: q.approval.no };
      }
    }
    const at = nowIso();
    const fields = [title, memo, termsJson, status, decision, outcome, decidedAt, ddCaseId, at, d.id];
    // The write repeats the figures it was checked on, so a vote or a roster
    // change landing in between stops it rather than being recorded over.
    const update = checked
      ? c.env.DB.prepare(
        `UPDATE ic_decisions SET title=?, memo=?, terms_json=?, status=?, decision=?, outcome=?, decided_at=?, dd_case_id=?, updated_at=?
          WHERE id=?
            AND (SELECT COUNT(*) FROM ic_decision_voters dv WHERE dv.ic_decision_id = ic_decisions.id) = ?
            AND (SELECT COUNT(*) FROM ic_votes v JOIN ic_decision_voters dv ON dv.ic_decision_id = v.ic_decision_id AND dv.user_id = v.user_id
                  WHERE v.ic_decision_id = ic_decisions.id AND v.vote IN ('yes', 'no', 'abstain')) = ?
            AND (SELECT COUNT(*) FROM ic_votes v JOIN ic_decision_voters dv ON dv.ic_decision_id = v.ic_decision_id AND dv.user_id = v.user_id
                  WHERE v.ic_decision_id = ic_decisions.id AND v.vote = 'yes') = ?
            AND (SELECT COUNT(*) FROM ic_votes v JOIN ic_decision_voters dv ON dv.ic_decision_id = v.ic_decision_id AND dv.user_id = v.user_id
                  WHERE v.ic_decision_id = ic_decisions.id AND v.vote = 'no') = ?`
      ).bind(...fields, checked.roster, checked.present, checked.yes, checked.no)
      : c.env.DB.prepare(
        `UPDATE ic_decisions SET title=?, memo=?, terms_json=?, status=?, decision=?, outcome=?, decided_at=?, dd_case_id=?, updated_at=? WHERE id=?`
      ).bind(...fields);
    if (opening) await c.env.DB.batch([update, copyQuorumRule(c.env, d.id, at)]);
    else await update.run();
    if (checked) {
      const after = await c.env.DB.prepare('SELECT status FROM ic_decisions WHERE id = ?').bind(d.id).first<{ status: string }>();
      if (after?.status !== 'decided') return refuse(c, 409, { code: 'quorum_changed', message: IC_QUORUM_REFUSALS.quorum_changed });
    }
    // The meeting is stored once and never replaced: a later meeting for the
    // deal, or a second link, leaves it as it was.
    const meetingToStore = named ?? (recording && d.deal_id != null ? await dealMeetingNow(c.env, Number(d.deal_id)) : null);
    if (meetingToStore) {
      await c.env.DB.prepare('UPDATE ic_decisions SET meeting_id = ? WHERE id = ? AND meeting_id IS NULL')
        .bind(meetingToStore.id, d.id).run();
    }
    const fresh = await c.env.DB.prepare('SELECT * FROM ic_decisions WHERE id = ?').bind(d.id).first<DecisionRow>();
    return c.json(await dto(c.env, fresh!, { votes: true, user }));
  } catch (e) { return mapError(c, e); }
});

/**
 * D10465 — the sentence for each refusal the amendment and meeting link
 * send. `frontend/src/pages/icDecisionModel.js` keeps the same codes in
 * `AMEND_REFUSALS`, and `ic_decision_amendment_10465.test.ts` holds the two
 * lists together.
 */
export const IC_REFUSALS = {
  amendment_reason_required: 'An amendment needs a reason. Nothing was changed.',
  amendment_decision_invalid: 'An amendment names the new decision: invest, pass or defer. Nothing was changed.',
  amendment_conflict: 'This decision changed while you were amending it. Read it again: nothing was changed.',
  meeting_link_needs_decision: 'A meeting is stored with a decision when it is recorded. Record the decision first.',
  meeting_not_for_deal: 'Name a meeting of this decision’s deal that was not cancelled.',
  meeting_already_linked: 'This decision already has the meeting it was taken in. A stored meeting is not replaced.',
} as const;

/**
 * D10465 — amend a recorded decision: `PUT /:uid` with a different
 * `decision` on a decided record. The caller is already the author or an
 * Admin. One batch, so D1 runs it as one transaction:
 *
 *   1. a decision never amended gets its version 1 row (it has always been
 *      version 1; the row is written only now);
 *   2. the current version closes with the record's decision, outcome,
 *      decided date and meeting as they stand, and its ballots as a snapshot;
 *   3. the next version opens, current, with who amended, when and why;
 *   4. the live ballots are cleared: votes on the closed version stay with it;
 *   5. the record takes the new decision, awaiting review (`voting`), with no
 *      outcome, no decided date and no meeting until it is recorded again.
 *
 * Every statement is guarded on the record still being decided with the
 * decision this request read, so a second amendment racing this one changes
 * nothing and is told so. The decision-journal entries are left as written.
 */
async function amendDecision(
  c: any, user: User, d: DecisionRow, body: any, next: string | null,
  fields: { title: string; memo: string | null; termsJson: string | null },
): Promise<Response> {
  if (!next) return refuse(c, 400, { code: 'amendment_decision_invalid', message: IC_REFUSALS.amendment_decision_invalid });
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : '';
  if (!reason) return refuse(c, 400, { code: 'amendment_reason_required', message: IC_REFUSALS.amendment_reason_required });
  if (body.meeting_uid != null && body.meeting_uid !== '') {
    return refuse(c, 409, { code: 'meeting_link_needs_decision', message: IC_REFUSALS.meeting_link_needs_decision });
  }
  const at = nowIso();
  const openedUid = newUid();
  const db = c.env.DB;
  await db.batch([
    db.prepare(
      `INSERT INTO ic_decision_versions (uid, ic_decision_id, version, status, opened_at)
       SELECT ?, ?, 1, 'current', ?
        WHERE NOT EXISTS (SELECT 1 FROM ic_decision_versions WHERE ic_decision_id = ?)
          AND EXISTS (SELECT 1 FROM ic_decisions WHERE id = ? AND status = 'decided' AND decision IS ?)`
    ).bind(newUid(), d.id, d.created_at, d.id, d.id, d.decision),
    db.prepare(
      `UPDATE ic_decision_versions
          SET status = 'closed',
              decision = (SELECT decision FROM ic_decisions WHERE id = ?),
              outcome = (SELECT outcome FROM ic_decisions WHERE id = ?),
              decided_at = (SELECT decided_at FROM ic_decisions WHERE id = ?),
              meeting_id = (SELECT meeting_id FROM ic_decisions WHERE id = ?),
              ballots_json = (
                SELECT json_group_array(json_object(
                         'user_id', b.user_id, 'user_name', b.user_name, 'vote', b.vote,
                         'rationale', b.rationale, 'created_at', b.created_at))
                  FROM (SELECT v.user_id, u.name AS user_name, v.vote, v.rationale, v.created_at
                          FROM ic_votes v LEFT JOIN users u ON u.id = v.user_id
                         WHERE v.ic_decision_id = ? ORDER BY v.created_at ASC, v.id ASC) b),
              closed_at = ?, closed_by = ?
        WHERE ic_decision_id = ? AND status = 'current'
          AND EXISTS (SELECT 1 FROM ic_decisions WHERE id = ? AND status = 'decided' AND decision IS ?)`
    ).bind(d.id, d.id, d.id, d.id, d.id, at, user.id, d.id, d.id, d.decision),
    db.prepare(
      `INSERT INTO ic_decision_versions (uid, ic_decision_id, version, status, decision, opened_at, amended_by, reason)
       SELECT ?, ?, (SELECT COALESCE(MAX(version), 0) + 1 FROM ic_decision_versions WHERE ic_decision_id = ?),
              'current', ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM ic_decisions WHERE id = ? AND status = 'decided' AND decision IS ?)`
    ).bind(openedUid, d.id, d.id, next, at, user.id, reason, d.id, d.decision),
    db.prepare(
      `DELETE FROM ic_votes WHERE ic_decision_id = ?
          AND EXISTS (SELECT 1 FROM ic_decisions WHERE id = ? AND status = 'decided' AND decision IS ?)`
    ).bind(d.id, d.id, d.decision),
    db.prepare(
      `UPDATE ic_decisions
          SET title = ?, memo = ?, terms_json = ?, status = 'voting', decision = ?, outcome = NULL,
              decided_at = NULL, meeting_id = NULL, updated_at = ?
        WHERE id = ? AND status = 'decided' AND decision IS ?`
    ).bind(fields.title, fields.memo, fields.termsJson, next, at, d.id, d.decision),
  ]);
  const opened = await db.prepare('SELECT 1 AS x FROM ic_decision_versions WHERE uid = ?').bind(openedUid).first();
  if (!opened) return refuse(c, 409, { code: 'amendment_conflict', message: IC_REFUSALS.amendment_conflict });
  const fresh = await db.prepare('SELECT * FROM ic_decisions WHERE id = ?').bind(d.id).first();
  return c.json(await dto(c.env, fresh as DecisionRow, { votes: true, user }));
}

// POST /api/ic/:uid/vote — upsert the caller's vote
r.post('/:uid/vote', async (c) => {
  try {
    const user = await requireAuth(c);
    const previewRefusal = investorPreviewRefusal(c, user);
    if (previewRefusal) return previewRefusal;
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const d = await loadDecision(c.env, user, c.req.param('uid'));
    if (!d) return c.json({ detail: 'Not found' }, 404);
    const body = await c.req.json().catch(() => ({} as any));
    const vote = String(body.vote || '').toLowerCase();
    // `recused` needs no migration: ic_votes.vote carries no CHECK, and the
    // vocabulary is enforced here. What it DOES need is the declaration — a
    // recusal with no conflict written down is an unattributed change to the
    // denominator, so the rationale is required for this one value.
    if (!['yes', 'no', 'abstain', 'recused'].includes(vote)) return c.json({ detail: 'vote must be yes|no|abstain|recused' }, 400);
    // D6143: WHERE A ROSTER EXISTS, ONLY ITS MEMBERS VOTE OR RECUSE. A
    // decision already in voting with no roster keeps the rule it had: anyone
    // who may see it may vote.
    const roster = await loadVoters(c.env, d.id);
    if (roster.length && !roster.some((m) => Number(m.user_id) === Number(user.id))) {
      return c.json({
        error: 'not_on_roster',
        message: 'This decision has a voting roster and you are not on it. The person who opened it, or an Admin, picks who votes.',
      }, 403);
    }
    // D10718: this vote would open voting, and opening needs a roster. A
    // decision with no firm can hold no roster and keeps the rule it had.
    if (d.status === 'draft' && d.company_id != null && !roster.length) {
      return refuse(c, 409, { code: 'roster_required', message: IC_QUORUM_REFUSALS.roster_required });
    }
    // D7920: scope/roster checks still run first. A decided record accepts no
    // later vote or recusal, including a stale client replay.
    const votingClosed = () => c.json({
      error: 'voting_closed',
      message: 'Voting is closed because this decision has been recorded. No later vote or recusal is recorded.',
    }, 409);
    if (d.status === 'decided') return votingClosed();
    const rationale = body.rationale ? String(body.rationale).slice(0, 2000) : null;
    if (vote === 'recused' && !rationale?.trim()) {
      return c.json({
        error: 'recusal_requires_declaration',
        message: 'A recusal records the conflict it declares. Write the declaration as the rationale.',
      }, 400);
    }
    // D468 — A RECUSAL IS FINAL. The member declared a conflict and left the
    // denominator; a later yes/no/abstain (or a fresh recusal rewriting the
    // declaration, or the same one replayed) would erase or blur that record,
    // and an upsert used to do exactly that. Voting first and recusing later
    // is still allowed — that is a member declaring a conflict.
    //
    // Two checks, because each covers what the other cannot. The read BEFORE
    // the write refuses any vote on a standing recusal, an identical replay
    // included; a row compared AFTER the write cannot, because an identical
    // replay leaves it equal to the request. The guard IN the upsert
    // (`WHERE ic_votes.vote <> 'recused'`) covers a recusal that lands
    // between that read and this write: the recused row is never updated, and
    // no returned row is the refusal. RETURNING works even when a driver
    // does not include a change count in its metadata.
    const prior = await c.env.DB.prepare('SELECT vote FROM ic_votes WHERE ic_decision_id = ? AND user_id = ?')
      .bind(d.id, user.id).first<{ vote: string }>();
    let refused = prior?.vote === 'recused';
    // D494 (#1023): EVERY vote records its reason. The ID3 artboard says
    // "Rationale required" and D461 left it as the owner's call; #1023 settles
    // it — refuse a blank one. The column stays nullable, because votes cast
    // before this have none and are not rewritten.
    // A standing recusal is refused first, below, whatever the rationale.
    if (!refused && !rationale?.trim()) {
      return c.json({
        error: 'rationale_required',
        message: 'Every vote records its reason. Write the rationale before voting.',
      }, 400);
    }
    if (!refused) {
      const write = await c.env.DB.prepare(
        `INSERT INTO ic_votes (ic_decision_id, user_id, vote, rationale, created_at)
         SELECT ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM ic_decisions WHERE id = ? AND status <> 'decided')
         ON CONFLICT(ic_decision_id, user_id) DO UPDATE SET vote=excluded.vote, rationale=excluded.rationale, created_at=excluded.created_at
          WHERE ic_votes.vote <> 'recused'
         RETURNING id`
      ).bind(d.id, user.id, vote, rationale, nowIso(), d.id).first<{ id: number }>();
      refused = !write;
      // The initial read may predate a concurrent recording. The SQL above
      // orders the vote against that recording in one atomic statement and
      // gates inserts AND conflict updates. Refuse before touching the journal.
      if (refused) {
        const current = await c.env.DB.prepare('SELECT status FROM ic_decisions WHERE id = ?')
          .bind(d.id).first<{ status: string }>();
        if (current?.status === 'decided') return votingClosed();
      }
    }
    if (refused) {
      return c.json({
        error: 'recusal_is_final',
        message: 'You recused yourself from this decision. A recusal is final: it and its declaration stand, and no later vote is recorded.',
      }, 409);
    }
    // First vote moves a draft into the voting stage, and copies the firm's
    // quorum rule onto it in the same transaction (D10718).
    if (d.status === 'draft') {
      const at = nowIso();
      const open = c.env.DB.prepare("UPDATE ic_decisions SET status='voting', updated_at=? WHERE id=? AND status='draft'").bind(at, d.id);
      if (d.company_id != null) await c.env.DB.batch([open, copyQuorumRule(c.env, d.id, at)]);
      else await open.run();
    }
    // Task #83 — auto-draft a PRIVATE decision-journal entry for the voter, so
    // every IC vote lands in the ledger (audit ⑧) without re-typing. It is a
    // draft the voter can later refine on the Watchlist/Journal surface.
    // Idempotent per (owner_user_id, ic_decision_id) via the partial unique
    // index from migration 142: re-voting UPDATES the same draft. Never let a
    // journal failure fail the vote — the vote is the source of truth.
    //
    // A RECUSAL IS EXCLUDED, because it is not a decision: the map has no key
    // for it and no journal row may claim one. The recusal's own record is the
    // vote row, declaration included. If an auto-draft already exists from an
    // earlier vote, it is now false — remove it when it still carries only the
    // auto-generated fallback thesis (nothing hand-written is lost), and
    // otherwise re-mark it 'other' so the ledger stops saying invest/pass/
    // defer while keeping the voter's own words.
    //
    // D624 — A GRADED ENTRY IS NEVER CHANGED WITHOUT A TRACE. Once an entry's
    // outcome is recorded (`outcome_recorded_at`), this path follows the
    // journal's own PUT (D618, `journal.ts`): a re-vote that changes the
    // thesis or the decision stamps `edited_after_outcome_at`, and one that
    // changes nothing does not. A recusal never deletes a graded entry, even
    // one still carrying the fallback thesis: it re-marks it 'other' and
    // stamps it. Nothing here blocks the vote; the vote stays the source of
    // truth, and the journal only records that its graded words moved.
    if (d.project_id != null && vote !== 'recused') {
      try {
        const decisionMap: Record<string, string> = { yes: 'invest', no: 'pass', abstain: 'defer' };
        const journalDecision = decisionMap[vote];
        const thesis = (rationale && rationale.trim().length >= 3)
          ? rationale.trim().slice(0, 4000)
          : `IC vote (${vote}) on "${d.title}"`;
        const existing = await c.env.DB.prepare(
          `SELECT id, thesis, decision, outcome_recorded_at, edited_after_outcome_at
             FROM decision_journal_entries WHERE owner_user_id = ? AND ic_decision_id = ?`
        ).bind(user.id, d.id).first<JournalDraftRow>();
        if (existing) {
          // Keep the voter's hand-edited thesis unless they supplied a fresh rationale.
          const nextThesis = (rationale && rationale.trim().length >= 3) ? thesis : existing.thesis;
          const now = nowIso();
          await c.env.DB.prepare(
            'UPDATE decision_journal_entries SET decision=?, thesis=?, edited_after_outcome_at=?, updated_at=? WHERE id=?'
          ).bind(
            journalDecision, nextThesis,
            gradedStamp(existing, { thesis: nextThesis, decision: journalDecision }, now),
            now, existing.id,
          ).run();
        } else {
          await c.env.DB.prepare(
            `INSERT INTO decision_journal_entries
               (uid, owner_user_id, project_id, deal_id, ic_decision_id, decision, conviction, thesis, outcome_status, decided_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, '3', ?, 'pending', ?, ?, ?)`
          ).bind(newUid(), user.id, d.project_id, d.deal_id, d.id, journalDecision, thesis, nowIso(), nowIso(), nowIso()).run();
        }
      } catch { /* journal is best-effort; never block the vote */ }
    } else if (d.project_id != null && vote === 'recused') {
      try {
        const existing = await c.env.DB.prepare(
          `SELECT id, thesis, decision, outcome_recorded_at, edited_after_outcome_at
             FROM decision_journal_entries WHERE owner_user_id = ? AND ic_decision_id = ?`
        ).bind(user.id, d.id).first<JournalDraftRow>();
        if (existing) {
          if (existing.outcome_recorded_at == null && String(existing.thesis || '').startsWith('IC vote (')) {
            // The fallback thesis carries nothing hand-written; the draft
            // exists only as the old vote's shadow and is now false.
            await c.env.DB.prepare('DELETE FROM decision_journal_entries WHERE id = ?').bind(existing.id).run();
          } else {
            const now = nowIso();
            await c.env.DB.prepare(
              "UPDATE decision_journal_entries SET decision='other', edited_after_outcome_at=?, updated_at=? WHERE id=?"
            ).bind(gradedStamp(existing, { thesis: existing.thesis, decision: 'other' }, now), now, existing.id).run();
          }
        }
      } catch { /* same rule: never block the vote on the journal */ }
    }
    const fresh = await c.env.DB.prepare('SELECT * FROM ic_decisions WHERE id = ?').bind(d.id).first<DecisionRow>();
    return c.json(await dto(c.env, fresh!, { votes: true, user }));
  } catch (e) { return mapError(c, e); }
});


/** The journal columns the vote handler reads to keep D624's rule. */
type JournalDraftRow = {
  id: number; thesis: string; decision: string;
  outcome_recorded_at: string | null; edited_after_outcome_at: string | null;
};

/**
 * D624 — the `edited_after_outcome_at` a vote writes: `now` when the entry's
 * outcome is recorded and the vote changes its thesis or decision, otherwise
 * whatever was there. The journal's PUT rule (D618), narrowed to the two
 * graded fields a vote can move. Pure.
 */
export function gradedStamp(
  entry: Pick<JournalDraftRow, 'thesis' | 'decision' | 'outcome_recorded_at' | 'edited_after_outcome_at'>,
  next: { thesis: string; decision: string },
  now: string,
): string | null {
  const changed = entry.outcome_recorded_at != null
    && (next.thesis !== entry.thesis || next.decision !== entry.decision);
  return changed ? now : (entry.edited_after_outcome_at ?? null);
}

// ---------------------------------------------------------------------------
// D6143 — the voting roster. Read by anyone who may see the decision; set by
// its author or an Admin, the rule `PUT /:uid` already applies. Both reach
// the decision only through `loadDecision`, so a decision outside the
// caller's scope is the same 404 as one that does not exist.
// ---------------------------------------------------------------------------

// GET /api/ic/:uid/roster — the roster and its figures; the candidates (the
// firm's Investor licence holders) only for whoever may set it.
r.get('/:uid/roster', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const d = await loadDecision(c.env, user, c.req.param('uid'));
    if (!d) return c.json({ detail: 'Not found' }, 404);
    const votes = await c.env.DB.prepare('SELECT user_id, vote FROM ic_votes WHERE ic_decision_id = ?')
      .bind(d.id).all<{ user_id: number; vote: string }>();
    const mayEdit = d.created_by === user.id || isAdmin(user);
    const companyId = d.company_id ?? null;
    return c.json({
      roster: rosterSummary(await loadVoters(c.env, d.id), (votes.results || []) as any[]),
      may_edit: mayEdit,
      ...candidateFields(mayEdit && companyId != null ? await rosterCandidates(c.env, Number(companyId)) : null),
    });
  } catch (e) { return mapError(c, e); }
});

// PUT /api/ic/:uid/roster — replace the roster with `user_ids`.
r.put('/:uid/roster', async (c) => {
  try {
    const user = await requireAuth(c);
    const previewRefusal = investorPreviewRefusal(c, user);
    if (previewRefusal) return previewRefusal;
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const d = await loadDecision(c.env, user, c.req.param('uid'));
    if (!d) return c.json({ detail: 'Not found' }, 404);
    if (d.created_by !== user.id && !isAdmin(user)) return c.json({ detail: 'Forbidden' }, 403);
    // D10718: a recorded decision's quorum result is read from its roster, so the roster stands with it.
    if (d.status === 'decided' && await copiedQuorumRule(c.env, d.id)) {
      return refuse(c, 409, { code: 'roster_closed', message: IC_QUORUM_REFUSALS.roster_closed });
    }
    const body = await c.req.json().catch(() => ({} as any));
    const checked = await checkRoster(c.env, d.company_id ?? null, body?.user_ids);
    if (!checked.ok) return c.json(checked.body, checked.status);
    // A member who has voted or recused stays on the roster: removing them
    // would leave a vote in the tally from someone the roster says may not vote.
    const votes = await c.env.DB.prepare('SELECT user_id, vote FROM ic_votes WHERE ic_decision_id = ?')
      .bind(d.id).all<{ user_id: number; vote: string }>();
    const voteRows = (votes.results || []) as Array<{ user_id: number; vote: string }>;
    const wanted = new Set(checked.ids);
    const omitted = voteRows.map((v) => Number(v.user_id)).filter((n) => !wanted.has(n));
    if (omitted.length) {
      return c.json({
        error: 'roster_omits_voter',
        message: 'A member who has voted or recused stays on the roster. Keep everyone who has already voted.',
        user_ids: omitted,
      }, 409);
    }
    const current = await loadVoters(c.env, d.id);
    const have = new Set(current.map((m) => Number(m.user_id)));
    const at = nowIso();
    const stmts = [
      ...current.filter((m) => !wanted.has(Number(m.user_id))).map((m) => c.env.DB.prepare(
        'DELETE FROM ic_decision_voters WHERE ic_decision_id = ? AND user_id = ?'
      ).bind(d.id, m.user_id)),
      ...checked.ids.filter((n) => !have.has(n)).map((n) => c.env.DB.prepare(
        'INSERT OR IGNORE INTO ic_decision_voters (ic_decision_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)'
      ).bind(d.id, n, user.id, at)),
    ];
    if (stmts.length) await c.env.DB.batch(stmts);
    return c.json({
      roster: rosterSummary(await loadVoters(c.env, d.id), voteRows),
      may_edit: true,
      ...candidateFields(await rosterCandidates(c.env, Number(d.company_id))),
    });
  } catch (e) { return mapError(c, e); }
});

// ---------------------------------------------------------------------------
// Conditions (migration 334) — the record a later stage can block on.
// ---------------------------------------------------------------------------

// POST /api/ic/:uid/conditions — add one to a decision the caller may see.
// Seeing the decision is the gate: a condition is proposed in the room, and
// the room is everyone the decision is scoped to. Resolving one is the
// narrower act, on the resolve route below.
r.post('/:uid/conditions', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const d = await loadDecision(c.env, user, c.req.param('uid'));
    if (!d) return c.json({ detail: 'Not found' }, 404);
    const body = await c.req.json().catch(() => ({} as any));
    const text = body?.body != null ? String(body.body).trim().slice(0, 2000) : '';
    if (!text) {
      return c.json({
        error: 'condition_body_required',
        message: 'A condition is the sentence a later stage checks — write it.',
      }, 400);
    }
    // D6156: the owner DE07 draws — a platform user, a named party such as
    // 'Founder', both or neither. Neither sent reads null, never a default.
    let ownerUserId: number | null = null;
    if (body?.owner_user_id != null && body.owner_user_id !== '') {
      const n = Number(body.owner_user_id);
      const found = Number.isInteger(n) && n > 0
        ? await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(n).first()
        : null;
      if (!found) {
        return c.json({
          error: 'condition_owner_unknown',
          message: 'The owner is a platform user. Name a user who exists, or write the owner as a label.',
        }, 400);
      }
      ownerUserId = n;
    }
    const ownerLabel = body?.owner_label != null ? String(body.owner_label).trim().slice(0, 120) || null : null;
    const uid = newUid();
    const ins = await c.env.DB.prepare(
      `INSERT INTO ic_conditions (uid, ic_decision_id, body, status, created_by, created_at, owner_user_id, owner_label)
       VALUES (?, ?, ?, 'open', ?, ?, ?, ?)`
    ).bind(uid, d.id, text, user.id, nowIso(), ownerUserId, ownerLabel).run();
    const row = await c.env.DB.prepare(
      `SELECT cond.*, cu.name AS created_by_name, ou.name AS owner_name FROM ic_conditions cond
        LEFT JOIN users cu ON cu.id = cond.created_by
        LEFT JOIN users ou ON ou.id = cond.owner_user_id WHERE cond.id = ?`
    ).bind((ins as any).meta?.last_row_id).first<any>();
    return c.json({ item: row }, 201);
  } catch (e) { return mapError(c, e); }
});

// PATCH /api/ic/conditions/:uid — mark met or waived, or set back to open.
// The decision's author or an admin: resolving a condition is what unblocks
// the wire, so it sits with whoever may close the vote, not with the room.
r.patch('/conditions/:uid', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const cond = await c.env.DB.prepare('SELECT * FROM ic_conditions WHERE uid = ?')
      .bind(c.req.param('uid')).first<any>();
    if (!cond) return c.json({ detail: 'Not found' }, 404);
    // The scope check rides on the decision: a condition on a decision this
    // caller may not see is the same 404 as the decision itself. The fragment
    // reaches the query through `where`, the interpolation this file already
    // carries in scripts/sql-prepare-baseline.json — literal SQL from
    // tenancyScope with every value bound.
    const scope = icDecisionScope(user);
    const where = `d.id = ? AND ${scope.sql}`;
    const d = await c.env.DB.prepare(`SELECT d.* FROM ic_decisions d WHERE ${where}`)
      .bind(cond.ic_decision_id, ...scope.binds).first<DecisionRow>();
    if (!d) return c.json({ detail: 'Not found' }, 404);
    if (d.created_by !== user.id && !isAdmin(user)) return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    const status = String(body?.status || '');
    if (!['open', 'met', 'waived'].includes(status)) {
      return c.json({
        error: 'condition_status_invalid',
        message: 'A condition is open, met or waived.',
      }, 400);
    }
    const resolving = status !== 'open';
    await c.env.DB.prepare(
      'UPDATE ic_conditions SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?'
    ).bind(status, resolving ? nowIso() : null, resolving ? user.id : null, cond.id).run();
    const row = await c.env.DB.prepare(
      `SELECT cond.*, cu.name AS created_by_name, ru.name AS resolved_by_name, ou.name AS owner_name FROM ic_conditions cond
        LEFT JOIN users cu ON cu.id = cond.created_by LEFT JOIN users ru ON ru.id = cond.resolved_by
        LEFT JOIN users ou ON ou.id = cond.owner_user_id
       WHERE cond.id = ?`
    ).bind(cond.id).first<any>();
    return c.json({ item: row });
  } catch (e) { return mapError(c, e); }
});

// ---------------------------------------------------------------------------
// Minutes (migration 334) — what the room concluded, written after it.
// ---------------------------------------------------------------------------

// PATCH /api/ic/meetings/:uid/minutes — record or replace the minutes. The
// organiser or an admin writes them; the room reads them through the
// commit-room payload, which reaches the meeting only through a decision it
// may already see.
r.patch('/meetings/:uid/minutes', async (c) => {
  try {
    const user = await requireAuth(c);
    if (!canUseIc(user)) return c.json({ detail: 'Forbidden' }, 403);
    const m = await c.env.DB.prepare('SELECT * FROM ic_meetings WHERE uid = ?')
      .bind(c.req.param('uid')).first<any>();
    if (!m) return c.json({ detail: 'Not found' }, 404);
    if (m.organizer_user_id !== user.id && !isAdmin(user)) return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    if (body?.minutes != null && typeof body.minutes !== 'string') {
      return c.json({ error: 'minutes_invalid', message: 'Minutes are the room’s own text.' }, 400);
    }
    const minutes = body?.minutes != null ? String(body.minutes).slice(0, 20000) : null;
    const recording = minutes != null && minutes.trim().length > 0;
    await c.env.DB.prepare(
      'UPDATE ic_meetings SET minutes = ?, minutes_recorded_by = ?, minutes_recorded_at = ?, updated_at = ? WHERE id = ?'
    ).bind(recording ? minutes : null, recording ? user.id : null, recording ? nowIso() : null, nowIso(), m.id).run();
    const fresh = await c.env.DB.prepare(
      `SELECT m.uid, m.title, m.start_at, m.status, m.minutes, m.minutes_recorded_at, u.name AS minutes_recorded_by_name
         FROM ic_meetings m LEFT JOIN users u ON u.id = m.minutes_recorded_by WHERE m.id = ?`
    ).bind(m.id).first<any>();
    return c.json({ item: fresh });
  } catch (e) { return mapError(c, e); }
});

export default r;
