/**
 * D5456 part 3 (#5456, ADP-02 of #5453) — the project and lead pickers a private deal preparation is created and
 * edited with: bounded, server-searched and keyset-paged reads, so every record past the first page is reachable
 * and nothing is filtered in the browser.
 *
 * AUTHORISED. The route serves these only to a caller holding D5454's `read` capability on preparations (a platform
 * admin on this deployment), the same gate as the queue. They are not a general directory: a project row carries
 * only what choosing an issuer needs (its name, its linked company and whether that company is archived), and a
 * lead row only an active admin or partner's id and name, never an email; an investor row (#10167) only an active
 * investor's id and name, never an email. "Investor" is the licence, read as `heldLicences` reads it (D4472, D5058): the
 * primary role unless its `licences` row is not in force, or a live `account_licences` grant (owner, 2026-12-10, answer A
 * on #10167: any active investor account; a private preparation has no deal to be related to yet).
 *
 * A FAILED READ IS NOT EMPTY. A query that throws propagates; the route answers 503 `picker_unavailable`, which the
 * screen shows as "unavailable" with a retry, never as "no projects".
 */
import type { Env } from '../types';
import { likeNeedle } from '../util/likeSearch';

export const PICKER_PAGE_MAX = 50;
export const PICKER_DEFAULT_LIMIT = 20;
export const PICKER_QUERY_MAX = 80;
/** Who may lead a deal: the same roles `GET /api/deals/lead-partners` offers, and only active accounts. */
export const LEAD_ROLES = ['admin', 'partner'] as const;

export type PickerPage<T> = { items: T[]; next_cursor: string | null };
export type ProjectChoice = { id: number; name: string | null; company_id: number | null; company_name: string | null; company_archived: boolean };
export type LeadChoice = { id: number; name: string | null };
export type InvestorChoice = { id: number; name: string | null };
/** The most ids one `ids` lookup names: an audience's own bound (D5457's `RECIPIENTS_MAX`). */
export const INVESTOR_IDS_MAX = 25;

/** A picker query the route refuses with 400 and `code`, before any read. */
export class PickerInputInvalid extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

/**
 * The `ids` of an investor lookup (#10167 part 2): undefined when absent or blank, else 1 to 25 distinct positive
 * decimal ids, comma-separated. Anything else is refused rather than read as "every investor": a malformed lookup
 * that answered the first page would report saved recipients as listed when they are not.
 */
export function investorIdsOf(raw: unknown): number[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^\d{1,15}(,\d{1,15})*$/.test(raw)) throw new PickerInputInvalid('invalid_ids');
  const ids = [...new Set(raw.split(',').map(Number))];
  if (ids.length > INVESTOR_IDS_MAX || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new PickerInputInvalid('invalid_ids');
  return ids.sort((a, b) => a - b);
}

function limitOf(raw: unknown): number {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, PICKER_PAGE_MAX) : PICKER_DEFAULT_LIMIT;
}

/** The id to continue after, or null. A cursor is the last id of the previous page, as a decimal string. */
function afterOf(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 ? n : null;
}

/**
 * A trimmed search with LIKE's wildcards escaped and capped at D1's 50 bytes (the shared `likeSearch` helper,
 * D9167), or null for "everything". One character is enough: a picker is browsed as well as searched, and blank
 * already means "every page".
 */
export function likePattern(raw: unknown): string | null {
  return typeof raw === 'string' ? likeNeedle(raw.slice(0, PICKER_QUERY_MAX), 1) : null;
}

/** Projects that can be chosen as a preparation's issuer: not deleted, name-searched, ordered by id. */
export async function pickPreparationProjects(env: Env, opts: { q?: unknown; cursor?: unknown; limit?: unknown }): Promise<PickerPage<ProjectChoice>> {
  const limit = limitOf(opts.limit);
  const after = afterOf(opts.cursor);
  const like = likePattern(opts.q);
  const res = await env.DB.prepare(
    `SELECT p.id, p.name, p.company_id, c.company_name, c.archived_at
       FROM projects p LEFT JOIN company_profiles c ON c.id = p.company_id
      WHERE p.deleted_at IS NULL AND (? IS NULL OR p.id > ?) AND (? IS NULL OR p.name LIKE ? ESCAPE '\\')
      ORDER BY p.id ASC LIMIT ?`,
  ).bind(after, after, like, like, limit + 1).all<any>();
  const rows = res.results || [];
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({
      id: Number(r.id), name: r.name ?? null, company_id: r.company_id == null ? null : Number(r.company_id),
      company_name: r.company_name ?? null, company_archived: !!r.archived_at,
    })),
    next_cursor: rows.length > limit && page.length ? String(page[page.length - 1].id) : null,
  };
}

/** Active admins and partners who can lead a deal: name-searched, ordered by id, no email. */
export async function pickPreparationLeads(env: Env, opts: { q?: unknown; cursor?: unknown; limit?: unknown }): Promise<PickerPage<LeadChoice>> {
  const limit = limitOf(opts.limit);
  const after = afterOf(opts.cursor);
  const like = likePattern(opts.q);
  const res = await env.DB.prepare(
    `SELECT id, name FROM users
      WHERE role IN ('admin', 'partner') AND is_active = 1 AND (? IS NULL OR id > ?) AND (? IS NULL OR name LIKE ? ESCAPE '\\')
      ORDER BY id ASC LIMIT ?`,
  ).bind(after, after, like, like, limit + 1).all<any>();
  const rows = res.results || [];
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ id: Number(r.id), name: r.name ?? null })),
    next_cursor: rows.length > limit && page.length ? String(page[page.length - 1].id) : null,
  };
}

/**
 * #10167 (part of #5460): active investors an invited audience can name, name-searched, ordered by id, no email.
 * It narrows the CHOICE only. Who may receive is still decided where it always was: readiness, publication,
 * dispatch and retrieval re-read every recipient (D5457, D5458), readiness by this same rule, so a listed investor can still fail there and an
 * id saved another way is still checked.
 *
 * With `ids` (#10167 part 2) it answers which of those ids the picker would list, under the same rule, so the
 * Audience tab can name a saved recipient and mark one that is no longer listed instead of dropping it. It is the
 * same read narrowed to at most 25 ids, never a wider one: an id it does not return is inactive, unknown or not
 * an investor, and the answer does not say which.
 */
export async function pickPreparationInvestors(env: Env, opts: { q?: unknown; cursor?: unknown; limit?: unknown; ids?: unknown }): Promise<PickerPage<InvestorChoice>> {
  const ids = investorIdsOf(opts.ids);
  const limit = ids ? ids.length : limitOf(opts.limit);
  const after = ids ? null : afterOf(opts.cursor);
  const like = ids ? null : likePattern(opts.q);
  const only = ids ? JSON.stringify(ids) : null;
  const res = await env.DB.prepare(
    `SELECT u.id, u.name FROM users u
      WHERE u.is_active = 1 AND (
        (u.role = 'investor' AND NOT EXISTS (SELECT 1 FROM licences l WHERE l.licence_family = 'user' AND l.holder_type = 'user'
           AND l.holder_id = CAST(u.id AS TEXT) AND l.licence_type = 'investor' AND l.status NOT IN ('active', 'renewal_pending')))
        OR EXISTS (SELECT 1 FROM account_licences g WHERE g.user_id = u.id AND g.licence = 'investor' AND g.revoked_at IS NULL))
        AND (? IS NULL OR u.id > ?) AND (? IS NULL OR u.name LIKE ? ESCAPE '\\')
        AND (? IS NULL OR u.id IN (SELECT value FROM json_each(?)))
      ORDER BY u.id ASC LIMIT ?`,
  ).bind(after, after, like, like, only, only, limit + 1).all<any>();
  const rows = res.results || [];
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ id: Number(r.id), name: r.name ?? null })),
    next_cursor: rows.length > limit && page.length ? String(page[page.length - 1].id) : null,
  };
}

/** Whether `userId` may be named as a deal's lead now: an active admin or partner. */
export async function isEligibleLead(env: Env, userId: number): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM users WHERE id = ? AND role IN ('admin', 'partner') AND is_active = 1`)
    .bind(userId).first<{ ok: number }>();
  return !!row;
}
