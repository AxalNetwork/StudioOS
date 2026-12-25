/**
 * D1496 — a team agent's scope, its gates, its rule book in force and its
 * month's spend: the reads `routes/team_agents.ts` (part 1), `agentRun.ts`
 * (part 2) and #3742's engine share, so a gate is written once.
 *
 * `:scope` is `company` (by uid) or `project` (by numeric id).
 *
 * GATES. Read: a company's `user_company_links` row (or HQ's admin); a
 * project's `canAccessProject`. Manage: the company's `canEdit`; the
 * project's `isProjectManager`, called and never reimplemented, so the
 * company branch #3697 part 2 adds reaches agents unchanged.
 *
 * Spend is `{ available: false }` when its read fails or a run's charge is
 * unrecorded, never 0.
 */
import type { Env, User } from '../../types';
import { canAccessProject, canManageProject, isProjectManager, readMembershipFacts } from '../projectAccess';
import { companyWriteDenial } from '../companyAccess';
import { isAdmin } from '../../routes/_t13t14t15_helpers';
import { roleOf, type Rules } from './catalogue';

export type Scope = { kind: 'company'; id: number; uid: string; name: string } | { kind: 'project'; id: number; name: string; founder_id: number | null; company_id: number | null };
export type AgentRow = {
  /** D4424: absent on old fixtures; existing agents default to platform in D1. */
  source?: 'platform' | 'mcp_client';
  id: number; uid: string; scope_kind: 'company' | 'project'; company_id: number | null; project_id: number | null;
  role_key: string; first_name: string | null; last_name: string | null; model_id: string; tool_grants_json: string;
  /** D4117: one of the 16 personas (`personas.ts`); null only for a role the backfill had no persona for. */
  persona_key?: string | null;
  sponsor_user_id: number; monthly_cap_microusd: number; status: 'active' | 'paused' | 'removed'; paused_reason: string | null;
  created_at: string; updated_at: string; removed_at: string | null;
  /** D8913: the registry manifest version a deployed copy is held to; null or absent for any other agent. */
  registry_name?: string | null; registry_version?: string | null;
};
export type Spend = { available: false } | { available: true; value_microusd: number };

export async function loadScope(env: Env, kind: string, id: string): Promise<Scope | null> {
  if (kind === 'company') {
    const row = await env.DB.prepare('SELECT id, uid, company_name, archived_at FROM company_profiles WHERE uid = ?')
      .bind(id).first<{ id: number; uid: string; company_name: string; archived_at: string | null }>();
    return row && !row.archived_at ? { kind: 'company', id: row.id, uid: row.uid, name: row.company_name } : null;
  }
  if (kind === 'project' && /^[1-9][0-9]{0,15}$/.test(id)) {
    const row = await env.DB.prepare('SELECT id, name, founder_id, company_id FROM projects WHERE id = ?')
      .bind(Number(id)).first<{ id: number; name: string; founder_id: number | null; company_id: number | null }>();
    return row ? { kind: 'project', ...row } : null;
  }
  return null;
}

export async function scopeOfAgent(env: Env, a: Pick<AgentRow, 'scope_kind' | 'company_id' | 'project_id'>): Promise<Scope | null> {
  if (a.scope_kind === 'company') {
    const row = await env.DB.prepare('SELECT uid FROM company_profiles WHERE id = ?').bind(a.company_id).first<{ uid: string }>();
    return row ? loadScope(env, 'company', row.uid) : null;
  }
  return loadScope(env, 'project', String(a.project_id));
}

export async function canRead(env: Env, s: Scope, user: User): Promise<boolean> {
  if (s.kind === 'company') {
    if (isAdmin(user)) return true;
    const link = await env.DB.prepare('SELECT 1 AS ok FROM user_company_links WHERE company_id = ? AND user_id = ?')
      .bind(s.id, user.id).first<{ ok: number }>();
    return !!link;
  }
  return canAccessProject(env, user, s);
}

/**
 * D9602 (#9602, the owner's decision of 2026-11-30): the project a company agent may work on. It is the company's
 * own, AND every person in `people` can open it (`canAccessProject`): the sponsor a run reads as, and where a
 * person sets or asks about the project, that person. A company narrows what its members read and never opens a
 * project, so the company's own authority is not enough. `none`: not this company's project. `closed`: the
 * company's, and one of `people` cannot open it.
 */
export async function companyAgentProject(
  env: Env, s: { id: number }, projectId: unknown, people: ReadonlyArray<Pick<User, 'id' | 'role' | 'founder_id'>>,
): Promise<{ ok: true; id: number } | { ok: false; why: 'none' | 'closed' }> {
  const p = Number.isSafeInteger(projectId)
    ? await env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND company_id = ?').bind(projectId, s.id)
      .first<{ id: number; founder_id: number | null }>()
    : null;
  if (!p) return { ok: false, why: 'none' };
  for (const person of people) if (!(await canAccessProject(env, person, p))) return { ok: false, why: 'closed' };
  return { ok: true, id: p.id };
}

export async function canManage(env: Env, s: Scope, user: User, opts: { agentRoster?: boolean } = {}): Promise<boolean> {
  if (s.kind === 'company') return (await companyWriteDenial(env, { id: s.id }, user, !!user.support_session)) == null;
  if (opts.agentRoster) return canManageProject(env, user, s, !!user.support_session);
  return isProjectManager(user, s);
}

/**
 * D10503 (#10503): the one rule for whether `user` may stand behind an agent of scope `s`, at every step of a run:
 * choosing a sponsor (`sponsor.ts`), admission (`agentRun.ts`), the engine's preflight (`agents/loop.ts`) and compute
 * authorization (`computeBridge.ts`). It is the manage right, never the read right, and never a support session's.
 * Pass the active `users` row; null is a refusal.
 */
export async function maySponsor(env: Env, s: Scope, user: User | null): Promise<boolean> {
  return !!user && !user.support_session && canManage(env, s, user);
}

/**
 * D1614 W8 (#3994): true when the user holds a seat on this scope's Team — a
 * project's accepted `project_members` or its founder-owner, a company's
 * `user_company_links`. Not the read gate: an admin reads from HQ without a seat.
 */
export async function onTeam(env: Env, s: Scope, userId: number): Promise<boolean> {
  if (s.kind === 'company') {
    const r = await env.DB.prepare('SELECT 1 AS ok FROM user_company_links WHERE company_id = ? AND user_id = ?').bind(s.id, userId).first<{ ok: number }>();
    return !!r;
  }
  const r = await env.DB.prepare(
    `SELECT 1 AS ok FROM project_members WHERE project_id = ? AND user_id = ? AND status = 'accepted'
     UNION ALL
     SELECT 1 FROM users u WHERE u.id = ? AND u.role = 'founder' AND u.founder_id IS NOT NULL AND u.founder_id = ?
     LIMIT 1`,
  ).bind(s.id, userId, userId, s.founder_id ?? -1).first<{ ok: number }>();
  return !!r;
}

export const scopeCols = (s: Scope): [number | null, number | null] => (s.kind === 'company' ? [s.id, null] : [null, s.id]);

// ── Rule books ──────────────────────────────────────────────────────────────

export type BookRow = { version: number; rules_json: string; created_at: string; by_uid: string | null; by_name: string | null };

export async function bookRows(env: Env, s: Scope, roleKey: string): Promise<BookRow[]> {
  const [companyId, projectId] = scopeCols(s);
  const r = await env.DB.prepare(
    `SELECT b.version, b.rules_json, b.created_at, u.uid AS by_uid, u.name AS by_name
       FROM team_rulebooks b LEFT JOIN users u ON u.id = b.created_by
      WHERE b.scope_kind = ? AND IFNULL(b.company_id, 0) = ? AND IFNULL(b.project_id, 0) = ? AND b.role_key = ?
      ORDER BY b.version DESC`,
  ).bind(s.kind, companyId ?? 0, projectId ?? 0, roleKey).all<BookRow>();
  return r.results ?? [];
}

/** The rule book in force: the highest version, else the catalogue's default (version 0). */
export async function effectiveBook(env: Env, s: Scope, roleKey: string): Promise<{ rules: Rules; version: number }> {
  const role = roleOf(roleKey);
  const [top] = await bookRows(env, s, roleKey);
  if (top) {
    try { return { rules: JSON.parse(top.rules_json), version: top.version }; } catch { /* a corrupt row falls back to the default */ }
  }
  return { rules: role!.default_rules, version: 0 };
}

// ── Agents ──────────────────────────────────────────────────────────────────

/** The first instant of the current UTC month, as `ai_usage_logs.created_at` writes it. */
export function monthStart(now = new Date()): string {
  const start = new Date(now); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
  return start.toISOString().slice(0, 19).replace('T', ' ');
}

/** The agent's charges this UTC month: the sum of its runs' `charged_microusd`. */
export async function monthSpend(env: Env, agentId: number): Promise<Spend> {
  try {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS runs, SUM(charged_microusd) AS charged,
              SUM(CASE WHEN charged_microusd IS NULL THEN 1 ELSE 0 END) AS unrecorded
         FROM ai_usage_logs WHERE agent_id = ? AND created_at >= ?`,
    ).bind(agentId, monthStart()).first<{ runs: number; charged: number | null; unrecorded: number | null }>();
    if (!row) return { available: false };
    // A run whose charge is not recorded makes the month's sum unknown, not smaller.
    if (Number(row.unrecorded) > 0) return { available: false };
    return { available: true, value_microusd: row.runs ? Number(row.charged) : 0 };
  } catch {
    return { available: false };
  }
}

export async function agentByUid(env: Env, uid: string): Promise<AgentRow | null> {
  if (!/^[a-f0-9]{32}$/.test(uid)) return null;
  return env.DB.prepare('SELECT * FROM team_agents WHERE uid = ?').bind(uid).first<AgentRow>();
}

/** One audit row. `usageLogId` and `proposalUid` are a run's (part 2). */
export async function logEvent(env: Env, agentId: number, actor: number | null, kind: string, detail?: unknown, run?: { usageLogId?: number | null; proposalUid?: string | null }) {
  await env.DB.prepare('INSERT INTO team_agent_events (agent_id, actor_user_id, kind, usage_log_id, proposal_uid, detail_json) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(agentId, actor, kind, run?.usageLogId ?? null, run?.proposalUid ?? null, detail === undefined ? null : JSON.stringify(detail)).run();
}

/**
 * D9602 part 2 (#9602): which of these projects `user` cannot open. What a company task, its runs and its proposals
 * say about a project is for the people who can open that project (`canAccessProject`: its owner, an accepted
 * member, an administrator); a seat in the company is not enough. A project whose row is gone can be opened by
 * nobody, so it stays closed to everyone but an administrator: what was written about it does not become the
 * company's because the project went away.
 */
export async function closedProjects(
  env: Env, user: Pick<User, 'id' | 'role' | 'founder_id'>, projectIds: Iterable<number | null | undefined>,
): Promise<Set<number>> {
  const ids = [...new Set([...projectIds].filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0))];
  const closed = new Set<number>();
  if (!ids.length) return closed;
  const rows = (await env.DB.prepare('SELECT id, founder_id FROM projects WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))')
    .bind(JSON.stringify(ids)).all<{ id: number; founder_id: number | null }>()).results ?? [];
  const membership = await readMembershipFacts(env, user.id, rows.map((r) => r.id));
  for (const p of rows) if (!(await canAccessProject(env, user, p, { membership }))) closed.add(p.id);
  if (user.role !== 'admin') {
    const found = new Set(rows.map((r) => r.id));
    for (const id of ids) if (!found.has(id)) closed.add(id);
  }
  return closed;
}
