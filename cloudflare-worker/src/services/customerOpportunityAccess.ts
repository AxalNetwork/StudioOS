/**
 * D10640 (#10640): who may see and change what on one customer opportunity. Four functions (sales, delivery, support,
 * finance) are granted per person by the opportunity's owner or the venture's owner, and every read and write asks
 * this file again, so a revoked grant or a removed team member stops at the next request.
 */
import type { Env, User } from '../types';
import { canAccessProject, isProjectManager } from './projectAccess';

export const DUTIES = ['sales', 'delivery', 'support', 'finance'] as const;
export type Duty = typeof DUTIES[number];
export const PARTS = ['next_action', 'scope', 'deliverables', 'collection', 'recovery', 'renewal', 'review'] as const;
export type Part = typeof PARTS[number];
/** Weakest first. Every one before `read` is a read with something left out. */
export const LEVELS = ['signed_price', 'no_price', 'terms_signed_price', 'acceptance', 'totals', 'refund_line', 'read', 'edit'] as const;
export type Level = typeof LEVELS[number];

/** Board COR-20, cell by cell. A part a function does not name is denied to it. */
const TABLE: Record<Duty, Partial<Record<Part, Level>>> = {
  sales: { next_action: 'edit', scope: 'edit', deliverables: 'read', collection: 'totals', recovery: 'read', renewal: 'edit', review: 'edit' },
  delivery: { next_action: 'read', scope: 'no_price', deliverables: 'edit', recovery: 'edit', review: 'edit' },
  support: { next_action: 'read', scope: 'read', deliverables: 'read', recovery: 'edit', renewal: 'read', review: 'edit' },
  finance: { scope: 'signed_price', deliverables: 'acceptance', collection: 'edit', recovery: 'refund_line', renewal: 'read' },
};
export type Access = Record<Part, Level | null>;

/**
 * What a set of functions reaches together: the strongest level per part. Delivery with finance reads the
 * terms and the signed price, and still not what an unsigned version asked.
 */
export function accessFor(duties: readonly Duty[]): Access {
  const out = Object.fromEntries(PARTS.map((p) => [p, null])) as Access;
  for (const part of PARTS) {
    const held = duties.map((d) => TABLE[d][part]).filter((l): l is Level => !!l);
    if (held.includes('no_price') && held.includes('signed_price')) held.push('terms_signed_price');
    out[part] = held.sort((a, b) => LEVELS.indexOf(b) - LEVELS.indexOf(a))[0] ?? null;
  }
  return out;
}

export type Venture = { id: number; founder_id: number | null };

/** The venture when this person may read it now; null hides that it exists. Staff reach none: these are a venture's own customers. */
export async function ventureFor(env: Env, user: User, raw: unknown): Promise<{ venture: Venture; write: boolean; manager: boolean } | null> {
  if (!/^[1-9]\d{0,14}$/.test(String(raw ?? '')) || user.role === 'admin') return null;
  const venture = await env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(Number(raw)).first<Venture>();
  if (!venture || !(await canAccessProject(env, user, venture))) return null;
  return { venture, write: await canAccessProject(env, user, venture, { write: true }), manager: isProjectManager(user, venture) };
}

/** The people who may own an opportunity or hold a function: the venture's founder and its accepted owners and co-founders. */
export const TEAM_SQL = `SELECT u.id, u.name, NULL AS joined FROM users u JOIN projects p ON p.id = ?1 AND p.founder_id = u.founder_id
    WHERE u.is_active = 1 AND u.founder_id IS NOT NULL
  UNION ALL
  SELECT u.id, u.name, m.accepted_at AS joined FROM project_members m JOIN users u ON u.id = m.user_id JOIN projects p ON p.id = m.project_id
    WHERE m.project_id = ?1 AND m.status = 'accepted' AND m.removed_at IS NULL AND m.role IN ('owner', 'cofounder') AND u.is_active = 1
      AND (p.founder_id IS NULL OR u.founder_id IS NULL OR u.founder_id <> p.founder_id)`;
export type Mate = { id: number; name: string | null; joined: string | null };
export async function team(env: Env, projectId: number): Promise<Mate[]> {
  return (await env.DB.prepare(TEAM_SQL).bind(projectId).all<Mate>()).results ?? [];
}

/**
 * The functions each person holds on a venture's opportunities now. A grant counts only while its holder is on the
 * team, and not when it is older than their present membership: someone removed and added again is granted again.
 */
export async function grantsOf(env: Env, projectId: number, mates: Mate[]): Promise<Map<number, Map<number, Duty[]>>> {
  const rows = (await env.DB.prepare(`SELECT g.opportunity_id, g.user_id, g.duty, g.granted_at FROM customer_opportunity_grants g
      JOIN customer_opportunities o ON o.id = g.opportunity_id WHERE o.project_id = ? AND g.revoked_at IS NULL ORDER BY g.id`)
    .bind(projectId).all<{ opportunity_id: number; user_id: number; duty: Duty; granted_at: string }>()).results ?? [];
  const joined = new Map(mates.map((m) => [m.id, m.joined]));
  const at = (s: string) => Date.parse(/[TZ]/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  const out = new Map<number, Map<number, Duty[]>>();
  for (const g of rows) {
    if (!joined.has(g.user_id)) continue;
    const since = joined.get(g.user_id);
    if (since && at(g.granted_at) < at(since)) continue;
    const byUser = out.get(g.opportunity_id) ?? new Map<number, Duty[]>();
    byUser.set(g.user_id, [...(byUser.get(g.user_id) ?? []), g.duty]); out.set(g.opportunity_id, byUser);
  }
  return out;
}
