/**
 * D10629 part 2 (#10629): one setup checklist for the onboarding form, Studio and Eadwyn.
 *
 * It answers three things for one member in one context: what is outstanding, the first task they may
 * do now, and whether a reviewer has looked at their work yet. Required answers, review, permission and
 * budget are separate checks, because a different person clears each one.
 *
 * RULES
 *   · Each check is read on its own. One that fails says `unreadable`, never "done" and never "missing",
 *     and setup is complete only when every check was read and passes.
 *   · This only reads decisions made elsewhere: licences (D5058), the investor plan (D4729), the LP
 *     application (D165) and membership review. It grants, extends and decides nothing.
 *   · No stored answer leaves here. A missing answer is a key and a label, so an investor's accreditation
 *     status is never in the response.
 *   · A reviewed outcome is a dated record another person made. A tour, a save or a sign-in is not one.
 *   · HQ is its own scope: an admin account with no member licence has no context here.
 */
import type { Env, User } from '../types';
import { LICENCE_ORDER, holdsLicence, type Licence } from './accountLicences';
import { getSuggestedRole } from './exploringSchema';
import { loadAiBudget, aiPaused } from './aiBudget';
import { canAccessProject } from './projectAccess';
import { effectiveInvestorTier, INVESTOR_QUOTAS, type InvestorUser } from '../middleware/requireInvestorTier';
import { FUND_I_SLUG } from './payInstructions';
import { reportPrivateError } from '../util/errorPrivacy';
import { contradictions, missingAnswers, readDraft, type DraftFlow, type OnboardingDraft } from './onboardingDrafts';

export const CONTEXTS = ['founder', 'investor_lp', 'investor_fund', 'partner', 'advisor'] as const;
export type SetupContext = (typeof CONTEXTS)[number];
const LICENCE_OF: Record<SetupContext, Licence> = {
  founder: 'founder', investor_lp: 'investor', investor_fund: 'investor', partner: 'partner', advisor: 'advisor',
};
const FLOW_OF: Partial<Record<SetupContext, DraftFlow>> = {
  founder: 'founder', investor_lp: 'investor', investor_fund: 'investor', partner: 'partner',
};

export type Check = {
  key: 'required_answers' | 'review' | 'permission' | 'services' | 'availability' | 'ai_budget';
  state: string;
  /** Whether this check lets setup be complete. False whenever it could not be read. */
  passes: boolean;
  [detail: string]: unknown;
};
type Task = { key: string; label: string; route: string; step?: number; total_steps?: number };

/** The contexts this member may set up, in a fixed order. Empty for an account that is HQ only. */
export async function setupContexts(env: Env, user: User): Promise<SetupContext[]> {
  const role = String(user.role || '').toLowerCase();
  const own = role === 'exploring' ? await getSuggestedRole(env, user.id) : role;
  const licences = LICENCE_ORDER.filter((l) => l === own || (role !== 'exploring' && !!user.licences?.includes(l)));
  return CONTEXTS.filter((c) => licences.includes(LICENCE_OF[c]));
}

/** One read, on its own: a failure becomes `unreadable` and is logged without the member's data. */
async function guarded(key: Check['key'], read: () => Promise<Omit<Check, 'key'>>): Promise<Check> {
  try { return { key, ...(await read()) } as Check; }
  catch (e) { reportPrivateError('map_error', e, `${key}_unreadable`); return { key, state: 'unreadable', passes: false }; }
}

type AdvisorRow = { id: number; bio: string | null; expertise_json: string | null };
const advisorRow = (env: Env, userId: number) =>
  env.DB.prepare('SELECT id, bio, expertise_json FROM advisors WHERE user_id = ?').bind(userId).first<AdvisorRow>();

async function requiredAnswers(env: Env, user: User, context: SetupContext, draft: OnboardingDraft | null): Promise<Omit<Check, 'key'>> {
  const flow = FLOW_OF[context];
  if (!flow) {
    const row = await advisorRow(env, user.id);
    const topics = row?.expertise_json ? JSON.parse(row.expertise_json) : [];
    const missing = [
      ...(Array.isArray(topics) && topics.length ? [] : [{ key: 'expertise', label: 'Expertise', step: 'profile' }]),
      ...(row?.bio?.trim() ? [] : [{ key: 'bio', label: 'Short bio', step: 'profile' }]),
    ];
    return { state: missing.length ? 'needs_you' : 'done', passes: !missing.length, missing, contradictions: [] };
  }
  // A finished wizard stays finished: it may have asked fewer questions than today's, or let a step be skipped.
  if (draft?.completed_at) return { state: 'done', passes: true, missing: [], contradictions: [] };
  // So does the older chat setup, which released the same gate for the member's own role and kept no draft.
  if (!draft && (['exploring', LICENCE_OF[context]].includes(String(user.role).toLowerCase()))
    && await one(env, `SELECT 1 AS yes FROM onboarding_progress WHERE user_id = ? AND flow = 'chat' AND completed_at IS NOT NULL`, user.id)) {
    return { state: 'done', passes: true, missing: [], contradictions: [] };
  }
  const missing = missingAnswers(flow, draft?.data ?? {});
  const against = contradictions(flow, draft?.data ?? {});
  // Every answer given is still not a finished brief: the member has yet to send it.
  return { state: 'needs_you', passes: false, missing, contradictions: against, ready_to_finish: !missing.length && !against.length };
}

async function review(env: Env, user: User, context: SetupContext): Promise<Omit<Check, 'key'>> {
  const row = await env.DB.prepare('SELECT onboarded_at, assigned_at FROM user_role_review WHERE user_id = ?')
    .bind(user.id).first<{ onboarded_at: string | null; assigned_at: string | null }>();
  if (String(user.role).toLowerCase() === 'exploring') {
    return { state: 'in_review', passes: false, subject: 'membership', submitted_at: row?.onboarded_at ?? null };
  }
  if (context !== 'investor_lp') {
    // The licence is held, so nothing is waiting. The date is there only when a review recorded one.
    return row?.assigned_at
      ? { state: 'approved', passes: true, subject: 'membership', decided_at: row.assigned_at }
      : { state: 'not_recorded', passes: true, subject: 'membership' };
  }
  const app = await env.DB.prepare('SELECT status, created_at, reviewed_at FROM lp_applications WHERE user_id = ? AND fund_slug = ?')
    .bind(user.id, FUND_I_SLUG).first<{ status: string; created_at: string; reviewed_at: string | null }>();
  const subject = 'lp_application';
  if (!app || app.status === 'withdrawn') return { state: 'not_yet', passes: false, subject };
  if (app.status === 'approved' || app.status === 'declined') {
    return { state: app.status, passes: app.status === 'approved', subject, decided_at: app.reviewed_at };
  }
  return { state: 'in_review', passes: false, subject, submitted_at: app.created_at };
}

/** A licence that is not in force names what ended, when, and who can put it right. */
async function permission(env: Env, user: User, context: SetupContext, venture: Venture | null): Promise<Omit<Check, 'key'>> {
  const licence = LICENCE_OF[context];
  if (String(user.role).toLowerCase() === 'exploring') return { state: 'not_yet', passes: false, scope: 'licence', reason: 'membership_review' };
  const row = await env.DB.prepare(
    `SELECT status, ends_on FROM licences WHERE licence_family = 'user' AND holder_type = 'user' AND holder_id = ? AND licence_type = ?`,
  ).bind(String(user.id), licence === 'partner' ? 'operating_partner' : licence).first<{ status: string; ends_on: string | null }>();
  if (!holdsLicence(user, licence)) {
    const state = row?.status === 'expired' || row?.status === 'suspended' ? row.status : 'ended';
    return { state, passes: false, scope: 'licence', licence, ended_on: row?.status === 'expired' ? row.ends_on : null, renewed_by: { kind: 'axal_team' } };
  }
  if (context === 'investor_fund') {
    const account = user as InvestorUser;
    if (effectiveInvestorTier(account) !== 'institutional') {
      return { state: 'no_licence', passes: false, scope: 'plan', reason: 'institutional_required' };
    }
    // Seats belong to the account that bought them; a colleague's own seat count is not theirs to read.
    if (account.investor_seat_primary_user_id == null) {
      const seats = await env.DB.prepare('SELECT COUNT(*) AS n FROM investor_seats WHERE primary_user_id = ? AND revoked_at IS NULL')
        .bind(user.id).first<{ n: number }>();
      if (!seats) throw new Error('Investor seats unreadable');
      return { state: 'granted', passes: true, scope: 'plan', ends_on: row?.ends_on ?? null, seats: { used: Number(seats.n), cap: INVESTOR_QUOTAS.institutional.seats } };
    }
  }
  if (venture && !venture.open) {
    return { state: 'ended', passes: false, scope: 'venture', venture: { id: venture.id, name: venture.name },
      ended_on: venture.removed_at, renewed_by: { kind: 'venture_owner', name: venture.owner } };
  }
  return { state: 'granted', passes: true, scope: 'licence', ends_on: row?.ends_on ?? null };
}

async function budget(env: Env, user: User): Promise<Omit<Check, 'key'>> {
  if (await aiPaused(env, user.id)) return { state: 'paused', passes: true };
  const b = await loadAiBudget(env, user.id);
  // A cap lowered after spending can leave the month over it; that is none left, not a negative.
  const included = Math.max(0, b.monthly_microusd - b.month_spend_microusd - b.month_reserved_microusd);
  const balance = Math.max(0, b.balance_microusd);
  if (b.monthly_microusd === 0 && balance === 0 && (!b.plan || b.plan.parts.length === 0)) return { state: 'not_recorded', passes: true };
  return { state: included + balance > 0 ? 'available' : 'none_left', passes: true,
    remaining_microusd: included + balance, allowance_microusd: b.monthly_microusd };
}

type Venture = { id: number; name: string; open: boolean; owner: string | null; removed_at: string | null };
/**
 * The venture asked for, or the one saved with the draft. One the member was never part of is null, the
 * same as one that does not exist, so its name is never confirmed.
 */
async function readVenture(env: Env, user: User, id: number): Promise<Venture | null> {
  const p = await env.DB.prepare(
    `SELECT p.id, p.name, p.founder_id, f.name AS owner, m.status AS member_status, m.removed_at
       FROM projects p LEFT JOIN founders f ON f.id = p.founder_id
       LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
      WHERE p.id = ? AND p.deleted_at IS NULL`,
  ).bind(user.id, id).first<{ id: number; name: string; founder_id: number | null; owner: string | null; member_status: string | null; removed_at: string | null }>();
  if (!p) return null;
  const mine = holdsLicence(user, 'founder') && !!user.founder_id && p.founder_id === user.founder_id;
  // An HQ account can open every venture; that is not membership, so only an accepted member's access counts.
  const open = mine || (p.member_status === 'accepted' && await canAccessProject(env, user, p));
  if (!open && p.member_status !== 'removed') return null;
  return { id: Number(p.id), name: p.name, open, owner: p.owner, removed_at: p.removed_at };
}

const one = async <T>(env: Env, sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).first<T>();
const partnerIdOf = (user: User) => (user as User & { partner_id?: number | null }).partner_id ?? null;

async function services(env: Env, user: User): Promise<Omit<Check, 'key'>> {
  const row = await one<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM service_offerings WHERE owner_user_id = ? AND is_active = 1', user.id);
  if (!row) throw new Error('Services unreadable');
  return { state: row.n ? 'done' : 'needs_you', passes: row.n > 0, count: Number(row.n) };
}
async function availability(env: Env, user: User): Promise<Omit<Check, 'key'>> {
  const row = await one<{ n: number }>(env,
    `SELECT COUNT(*) AS n FROM advisor_office_hour_slots s JOIN advisors a ON a.id = s.advisor_id
      WHERE a.user_id = ? AND s.is_cancelled = 0 AND datetime(s.starts_at) > datetime('now')`, user.id);
  if (!row) throw new Error('Availability unreadable');
  // No open slot is a real zero and does not block: a founder can still ask for a session.
  return { state: row.n ? 'done' : 'none', passes: true, count: Number(row.n) };
}

type Outcome = { state: 'recorded' | 'not_yet' | 'not_recorded' | 'unreadable'; at?: string; kind?: string };
/** The first dated record another person made about this member's work, for this context. */
async function firstOutcome(env: Env, user: User, context: SetupContext): Promise<Outcome> {
  try {
    let row: { at: string | null } | null;
    let kind: string;
    if (context === 'founder') {
      kind = 'venture_reviewed';
      row = !user.founder_id ? null : await one(env,
        `SELECT MIN(s.admin_reviewed_at) AS at FROM score_snapshots s JOIN projects p ON p.id = s.project_id
          WHERE p.founder_id = ? AND p.deleted_at IS NULL AND s.is_sandbox = 0 AND s.admin_reviewed_by IS NOT NULL AND s.admin_reviewed_by <> ?`, user.founder_id, user.id);
    } else if (context === 'investor_lp') {
      kind = 'lp_application_reviewed';
      row = await one(env, `SELECT reviewed_at AS at FROM lp_applications
        WHERE user_id = ? AND fund_slug = ? AND status IN ('approved', 'declined') AND reviewed_by IS NOT NULL`, user.id, FUND_I_SLUG);
    } else if (context === 'partner') {
      kind = 'delivery_signed_off';
      row = !partnerIdOf(user) ? null : await one(env,
        `SELECT MIN(d.signed_off_at) AS at FROM engagement_deliverables d JOIN engagements e ON e.id = d.engagement_id WHERE e.partner_id = ?`, partnerIdOf(user));
    } else if (context === 'advisor') {
      kind = 'session_held';
      row = await one(env, `SELECT MIN(s.starts_at) AS at FROM advisor_bookings b JOIN advisors a ON a.id = b.advisor_id
        JOIN advisor_office_hour_slots s ON s.id = b.slot_id WHERE a.user_id = ? AND b.status = 'completed'`, user.id);
    } else {
      // Nothing on main records a review of a fund manager's own work.
      return { state: 'not_recorded' };
    }
    return row?.at ? { state: 'recorded', at: row.at, kind } : { state: 'not_yet' };
  } catch (e) {
    reportPrivateError('map_error', e, 'first_outcome_unreadable');
    return { state: 'unreadable' };
  }
}

const WIZARD: Record<DraftFlow, { route: string; label: string }> = {
  founder: { route: '/onboarding/founder', label: 'your brief' },
  investor: { route: '/onboarding/investor', label: 'your investor setup' },
  partner: { route: '/onboarding/partner', label: 'your firm setup' },
};

/** The one thing to do next. Every route here exists on main for the role that is sent to it. */
async function nextTask(env: Env, user: User, context: SetupContext, checks: Check[], draft: OnboardingDraft | null, outcome: Outcome): Promise<Task | null> {
  const flow = FLOW_OF[context];
  if (flow && !checks.find((c) => c.key === 'required_answers')!.passes) {
    const w = WIZARD[flow];
    return draft
      ? { key: `resume_${flow}`, label: `Resume ${w.label}`, route: w.route, step: draft.step, total_steps: draft.total_steps }
      : { key: `start_${flow}`, label: `Start ${w.label}`, route: w.route };
  }
  if (context === 'founder') return { key: 'open_validate', label: 'Open Validate', route: '/validate' };
  if (context === 'investor_lp') return { key: 'read_fund', label: 'Read about the fund', route: '/spinout-lab/investor-workspace' };
  if (context === 'investor_fund') return { key: 'open_fund', label: 'Open Fund', route: '/funds' };
  if (context === 'partner') {
    if (!checks.find((c) => c.key === 'services')!.passes) return { key: 'add_service', label: 'Add your first service', route: '/offers/catalog' };
    const open = !partnerIdOf(user) ? null : await one<{ id: number }>(env,
      'SELECT id FROM engagements WHERE partner_id = ? AND cancelled_at IS NULL AND delivered_at IS NULL LIMIT 1', partnerIdOf(user));
    return open || outcome.state === 'recorded'
      ? { key: 'open_delivery', label: 'Open your delivery board', route: '/delivery/board' }
      : { key: 'open_leads', label: 'Open your leads', route: '/pipeline/leads' };
  }
  const request = await one<{ id: number }>(env,
    `SELECT b.id FROM advisor_bookings b JOIN advisors a ON a.id = b.advisor_id WHERE a.user_id = ? AND b.status = 'pending' ORDER BY datetime(b.created_at), b.id LIMIT 1`, user.id);
  return request
    ? { key: 'answer_request', label: 'Open the session request', route: `/calendar/item/advisor_booking/${Number(request.id)}` }
    : { key: 'open_sessions', label: 'Open your sessions', route: '/practice/sessions' };
}

/** The checklist for one context. `ventureId` is the venture the page has selected, when it has one. */
export async function loadSetup(env: Env, user: User, context: SetupContext, contexts: SetupContext[], ventureId: number | null) {
  const flow = FLOW_OF[context];
  let draft: OnboardingDraft | null = null;
  let draftState = flow ? 'none' : 'unavailable';
  if (flow) {
    try { draft = await readDraft(env, user.id, flow); draftState = draft ? 'saved' : 'none'; }
    catch (e) { reportPrivateError('map_error', e, 'draft_unreadable'); draftState = 'unreadable'; }
  }
  let venture: Venture | null = null;
  let ventureState: 'none' | 'selected' | 'ended' | 'unreadable' = 'none';
  const wanted = context === 'founder' ? ventureId ?? draft?.project_id ?? null : null;
  if (wanted != null) {
    try { venture = await readVenture(env, user, wanted); ventureState = !venture ? 'none' : venture.open ? 'selected' : 'ended'; }
    catch (e) { reportPrivateError('map_error', e, 'venture_unreadable'); ventureState = 'unreadable'; }
  }
  const [answers, reviewed, allowed, extra, ai, outcome] = await Promise.all([
    guarded('required_answers', async () => { if (draftState === 'unreadable') throw new Error('Draft unreadable'); return requiredAnswers(env, user, context, draft); }),
    guarded('review', () => review(env, user, context)),
    guarded('permission', async () => { if (ventureState === 'unreadable') throw new Error('Venture unreadable'); return permission(env, user, context, venture); }),
    context === 'partner' ? guarded('services', () => services(env, user))
      : context === 'advisor' ? guarded('availability', () => availability(env, user)) : null,
    guarded('ai_budget', () => budget(env, user)),
    firstOutcome(env, user, context),
  ]);
  const checks = [answers, ...(extra ? [extra] : []), reviewed, allowed, ai];

  // A task is offered only when the checks it depends on were read, so a failed read never sends anyone anywhere.
  const exploring = String(user.role).toLowerCase() === 'exploring';
  const wizardOpen = exploring && !!flow && !answers.passes;
  let task: Task | null = null;
  let blocked: { reason: string; check: Check['key'] } | null = null;
  const unread = [answers, ...(extra ? [extra] : []), allowed].find((c) => c.state === 'unreadable');
  if (unread) blocked = { reason: 'unreadable', check: unread.key };
  else if (exploring && !wizardOpen) blocked = { reason: 'review_pending', check: 'review' };
  else if (!allowed.passes && !wizardOpen) blocked = { reason: allowed.state, check: 'permission' };
  else {
    try { task = await nextTask(env, user, context, checks, draft, outcome); }
    catch (e) { reportPrivateError('map_error', e, 'next_task_unreadable'); blocked = { reason: 'unreadable', check: context === 'advisor' ? 'availability' : 'services' }; }
  }
  return {
    context, contexts,
    draft: { state: draftState, step: draft?.step ?? null, total_steps: draft?.total_steps ?? null, saved_at: draft?.saved_at ?? null, revision: draft?.revision ?? 0 },
    venture: { state: ventureState, id: venture?.id ?? null, name: venture?.name ?? null },
    checks,
    complete: checks.every((c) => c.passes),
    first_task: task,
    blocked: blocked && { ...blocked, other_contexts: contexts.filter((c) => c !== context) },
    first_outcome: outcome,
  };
}
