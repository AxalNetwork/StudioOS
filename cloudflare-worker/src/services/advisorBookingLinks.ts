/**
 * D11249 (#11249) — what an advisor's booking link must point at before anyone can open it: one of their session types
 * that is on and priced, free or included, and, for a cohort link, a Lab cohort that exists. The create and change
 * routes refuse anything else, the advisor's own list names what is wrong with an older link, and the public open and
 * book routes (`usableBookingLink` in routes/advisors.ts) share `typeIsBookable`.
 */
import type { Env } from '../types';
import { jsonList } from '../util/boundParams';

type TypeFacts = { is_active: number; is_included?: number | null; is_free_intro: number; price_cents: number | null };
type LinkTarget = { session_type_id: number | null; audience: string; cohort_ref: string | null };

export type LinkProblem = { code: 'session_type_missing' | 'session_type_not_bookable' | 'cohort_not_found'; message: string };
export type LinkFacts = { problem: LinkProblem | null; cohort: { year: number; month: number } | null };
export type TargetRefusal = { status: 400 | 404; code: string; message: string; field: string };

/** On, and sold at a price, free or included. */
export function typeIsBookable(t: TypeFacts | null | undefined): boolean {
  return !!t && !!t.is_active && (!!t.is_included || !!t.is_free_intro || t.price_cents != null);
}

/** The cohort cycle a stored reference names, or null. It is an id, never a label matched loosely. */
export function cohortIdOf(ref: unknown): number | null {
  const s = String(ref ?? '').trim();
  return /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null;
}

const MISSING: LinkProblem = { code: 'session_type_missing', message: 'Nobody can open this link: it names no session type.' };
const NOT_BOOKABLE: LinkProblem = { code: 'session_type_not_bookable', message: 'Nobody can open this link: its session type is off, has no price or no longer exists.' };
const NO_COHORT: LinkProblem = { code: 'cohort_not_found', message: 'Nobody can open this link: the cohort it names is not a cohort on record.' };

/**
 * By link id: what stops the link from opening, or null, and the cohort it names. Payout verification is its own,
 * temporary state and is not a problem here.
 */
export async function linkFacts(env: Env, advisorId: number, links: Array<LinkTarget & { id: number }>): Promise<Map<number, LinkFacts>> {
  const types = new Map<number, TypeFacts>();
  if (links.some((l) => l.session_type_id != null)) {
    const rows = await env.DB.prepare('SELECT * FROM advisor_session_types WHERE advisor_id = ?').bind(advisorId).all<TypeFacts & { id: number }>();
    for (const t of rows.results || []) types.set(Number(t.id), t);
  }
  const wanted = links.filter((l) => l.audience === 'cohort').map((l) => cohortIdOf(l.cohort_ref)).filter((id): id is number => id !== null);
  const cohorts = new Map<number, { year: number; month: number }>();
  if (wanted.length) {
    const rows = await env.DB.prepare('SELECT id, year, month FROM cohort_cycles WHERE id IN (SELECT value FROM json_each(?))').bind(jsonList(wanted)).all<{ id: number; year: number; month: number }>();
    for (const r of rows.results || []) cohorts.set(Number(r.id), { year: r.year, month: r.month });
  }
  return new Map(links.map((l) => {
    const cohort = (l.audience === 'cohort' && cohorts.get(cohortIdOf(l.cohort_ref) ?? 0)) || null;
    const problem = l.session_type_id == null ? MISSING
      : !typeIsBookable(types.get(Number(l.session_type_id))) ? NOT_BOOKABLE
        : l.audience === 'cohort' && !cohort ? NO_COHORT : null;
    return [l.id, { problem, cohort }];
  }));
}

/** The session type a link may sell: the advisor's own, and bookable now. */
export async function checkSessionType(env: Env, advisorId: number, value: unknown): Promise<{ id: number } | TargetRefusal> {
  if (value == null || value === '') {
    return { status: 400, code: 'session_type_required', field: 'session_type_id', message: 'Choose the session type this link sells.' };
  }
  const t = await env.DB.prepare('SELECT * FROM advisor_session_types WHERE id = ? AND advisor_id = ?')
    .bind(Number(value), advisorId).first<TypeFacts & { id: number }>();
  // Someone else's session type is not an option this advisor may sell.
  if (!t) return { status: 404, code: 'session_type_not_found', field: 'session_type_id', message: 'Session type not found' };
  if (!typeIsBookable(t)) {
    return { status: 400, code: 'session_type_not_bookable', field: 'session_type_id', message: 'This session type is not bookable yet. Switch it on and set a price, or mark it free or included.' };
  }
  return { id: Number(t.id) };
}

/** The cohort a link may admit: one an admin has assigned this advisor to, as `GET /me/cohort` lists them. */
export async function checkCohort(env: Env, advisorUserId: number, value: unknown): Promise<{ ref: string } | TargetRefusal> {
  const id = cohortIdOf(value);
  const assigned = id === null ? null : await env.DB.prepare(
    `SELECT c.id FROM advisor_cohort_assignments a JOIN cohort_cycles c ON c.id = a.cohort_cycle_id
      WHERE a.advisor_user_id = ? AND a.cohort_cycle_id = ? AND a.is_active = 1`,
  ).bind(advisorUserId, id).first<{ id: number }>();
  if (!assigned) {
    return { status: 400, code: 'cohort_not_assigned', field: 'cohort_ref', message: 'cohort_ref must be one of the cohorts you are assigned to.' };
  }
  return { ref: String(id) };
}
