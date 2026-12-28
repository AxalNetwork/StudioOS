/**
 * D5458 part 6 (#5458) — who a deal is listed to, for one caller. The owner's decision of 2026-12-23: a release to an
 * invited audience is listed only to its invited or committed investors, the deal staff and the venture's own founder.
 *
 * `dealPreparation.ts` keeps such a release out of discovery for everyone (`hiddenDealIds('discovery')`), which is
 * right for a reader with no one behind it: a public count, a search index, a stored score. A reader that knows its
 * caller asks here instead, and gets back the deals the caller is on (`dealAudience`, the deal page's own rule).
 */
import type { Env, User } from '../types';
import { dealAudience, dealAudiences, isDealOwner, isDealStaff } from './dealAccess';
import { dealHiddenFrom, dealInvitedOnly, hiddenDealIds, invitedReleaseDealIds } from './dealPreparation';

/** The deals this caller's list, and every count over that list, leaves out. */
export async function dealsUnlistedTo(env: Env, user: User): Promise<Set<number>> {
  const nobody = await hiddenDealIds(env, 'transactional');
  if (isDealStaff(user)) return nobody;
  const unlisted = await hiddenDealIds(env, 'discovery');
  const maybe = [...unlisted].filter((id) => !nobody.has(id));
  if (!maybe.length) return unlisted;
  const rows = (await env.DB.prepare(
    'SELECT d.id, p.founder_id FROM deals d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))',
  ).bind(JSON.stringify(maybe)).all<{ id: number; founder_id: number | null }>()).results || [];
  for (const [id, audience] of await dealAudiences(env, user, rows)) if (audience !== 'none') unlisted.delete(id);
  return unlisted;
}

/**
 * Whether one deal is offered to this caller as a live deal: in discovery, or released to an audience they are on. An
 * ended release is offered to nobody, as before.
 */
export async function dealOfferedTo(env: Env, user: User, dealId: number): Promise<boolean> {
  if (!(await dealHiddenFrom(env, dealId, 'discovery'))) return true;
  if (!(await dealInvitedOnly(env, dealId))) return false;
  const row = await env.DB.prepare('SELECT p.founder_id FROM deals d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id = ?')
    .bind(dealId).first<{ founder_id: number | null }>();
  return !!row && (await dealAudience(env, user, dealId, row.founder_id)) !== 'none';
}

/** What the list and the deal page say of a released deal to an investor on it whose NDA with the venture is not in force: the teaser. */
export const TEASER_ROW_KEYS = ['id', 'uid', 'status', 'created_at', 'updated_at', 'stage_changed_at', 'project_id', 'project_name', 'project_sector', 'instrument', 'currency', 'is_member', 'can_read'] as const;
export function teaserRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { nda_required: true };
  for (const k of TEASER_ROW_KEYS) if (Object.hasOwn(row, k)) out[k] = row[k];
  return out;
}

/**
 * The venture founders with an NDA in force with this reader, for a list of rows: `hasActiveDealNda`'s predicate over
 * a bound set.
 */
async function foundersWithNda(env: Env, readerId: number, founderIds: readonly (number | null | undefined)[]): Promise<Set<number>> {
  const ids = [...new Set(founderIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return new Set();
  const rows = (await env.DB.prepare(
    `SELECT DISTINCT owner.founder_id FROM pairwise_ndas n JOIN users owner ON owner.id = n.party_a_user_id
      WHERE owner.founder_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) AND COALESCE(owner.is_active, 1) = 1 AND n.party_b_user_id = ?
        AND n.status = 'active' AND (n.valid_until IS NULL OR datetime(n.valid_until) > datetime('now'))`,
  ).bind(JSON.stringify(ids), readerId).all<{ founder_id: number }>()).results || [];
  return new Set(rows.map((r) => Number(r.founder_id)));
}

/** Owner, 2026-12-23 ("Hide terms before NDA"): what every reader says in place of a withheld term. */
export const TERMS_WITHHELD = 'Shown once your NDA with the venture is in force.';

type DealRef = { id: number; founder_id: number | null | undefined };

/**
 * The deals whose terms are withheld from one investor: released to an invited audience (a release since withdrawn or
 * archived included), with no NDA in force between them and the venture. For a reader that serves investors only and holds just their id; staff and the venture's own
 * founder are `termsWithheldFrom`'s to let through. A read that fails throws, so no caller sends terms past it.
 */
export async function termsWithheldFromInvestor(env: Env, investorId: number, deals: readonly DealRef[]): Promise<Set<number>> {
  if (!deals.length) return new Set();
  const invited = await invitedReleaseDealIds(env);
  const gated = deals.filter((d) => invited.has(Number(d.id)));
  if (!gated.length) return new Set();
  const cleared = await foundersWithNda(env, investorId, gated.map((d) => d.founder_id));
  return new Set(gated.filter((d) => !cleared.has(Number(d.founder_id))).map((d) => Number(d.id)));
}

/** The same, for any signed-in reader: deal staff and the venture's own founder always read the terms. */
export async function termsWithheldFrom(env: Env, user: User, deals: readonly DealRef[]): Promise<Set<number>> {
  if (isDealStaff(user)) return new Set();
  return termsWithheldFromInvestor(env, Number(user.id), deals.filter((d) => !isDealOwner(user, d.founder_id)));
}

/** Every deal whose terms are withheld from this reader, for a figure that adds terms up over many deals. */
export async function allTermsWithheldFrom(env: Env, user: User): Promise<Set<number>> {
  if (isDealStaff(user)) return new Set();
  const invited = await invitedReleaseDealIds(env);
  if (!invited.size) return new Set();
  const rows = (await env.DB.prepare(
    'SELECT d.id, p.founder_id FROM deals d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))',
  ).bind(JSON.stringify([...invited])).all<DealRef>()).results || [];
  return termsWithheldFrom(env, user, rows);
}

/**
 * The deals released to an invited audience (ended releases included) that this caller is not on. A firm's shared deal
 * flow asks it: one seat's invitation is not an invitation of the whole firm.
 */
export async function invitedReleasesNotFor(env: Env, user: User, deals: readonly DealRef[]): Promise<Set<number>> {
  if (!deals.length || isDealStaff(user)) return new Set();
  const invited = await invitedReleaseDealIds(env);
  const gated = deals.filter((d) => invited.has(Number(d.id)));
  if (!gated.length) return new Set();
  return new Set([...await dealAudiences(env, user, gated as DealRef[])].filter(([, audience]) => audience === 'none').map(([id]) => id));
}
