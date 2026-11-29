import { holdsLicence, holdsOnlyLicence } from './accountLicences';
import { companyWriteDenial } from './companyAccess';
// Task #1 (Spin-Out Teams Collaboration) — shared project membership + access.
//
// A Spin-Out project was single-founder via projects.founder_id. This module
// adds an ADDITIVE membership layer (see sql/migrations/119_project_membership.sql)
// and the single source-of-truth access predicate that unions:
//   - founder_id ownership (the original owner), AND
//   - accepted project_members rows (co-founders + advisors).
//
// Access rules (prod / Worker):
//   - admin             → studio staff, full read + write.
//   - partner           → D889 (#2438): an Operating Partner, an outside role an
//                         admin approves, not studio staff. Treated like any
//                         other user: an accepted project_members row is the
//                         only way in, with that row's role (owner or
//                         cofounder edits, advisor reads).
//   - investor-only     → NO access here; their ONLY path is the fail-closed,
//                         NDA-gated maskFounderForInvestor view. Never granted
//                         membership-based read/write.
//   - founder owner     → read + write (founder_id match).
//   - cofounder member  → read + write of project DATA (not privileged
//                         stage/status/playbook_week fields).
//   - advisor member    → read + advisory access; NOT a project-data editor.
//
// Member MANAGEMENT (invite/add/remove) is the founder-owner + admin only — a
// co-founder, an advisor or a partner can never alter the roster (D889).

import type { Env, User } from '../types';
import { getSQL } from '../db';
import { bindingKey } from '../util/schemaBootstrap';

// New founders (Spin-Out Lab active, pre-incorporation) cannot manage
// co-founders/advisors until they reach this lab week. Existing founders
// (lab inactive) are unlocked immediately. One knob, referenced everywhere.
export const TEAM_BUILDING_MIN_LAB_WEEK = 2;

export type MemberRole = 'owner' | 'cofounder' | 'advisor';

// Lazy bootstrap — keyed per-DB via a WeakMap so a reload-during-dev re-runs
// cleanly. Mirrors the ensureProject*Columns pattern in routes/projects.ts.
//
// CORRECTED IN #204, AND THE COMMENT ABOVE WAS THE TELL. It said "keyed per-DB"
// and "mirrors routes/projects.ts", and it was keyed on `env` — the whole
// environment object, which is neither the database nor what projects.ts uses
// (`env.DB as unknown as object`, seven times over). The cache was therefore
// about the wrong thing in both directions: two bindings arriving with one
// `env` share an entry that describes only the first, and a fresh `env` per
// request never hits, so the ten-statement bootstrap re-runs every time.
// Found by `scripts/check-schema-readiness.mjs` on its first run.
const _membershipReady = new WeakMap<object, true>();

export async function ensureProjectMembershipSchema(env: Env): Promise<void> {
  if (_membershipReady.has(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS project_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'cofounder',
      status TEXT NOT NULL DEFAULT 'accepted',
      source TEXT,
      invitation_id INTEGER,
      cofounder_connection_id INTEGER,
      added_by_user_id INTEGER,
      accepted_at TEXT,
      removed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_project_members_pair ON project_members (project_id, user_id)`,
    `CREATE INDEX IF NOT EXISTS ix_project_members_user ON project_members (user_id, status)`,
    `CREATE INDEX IF NOT EXISTS ix_project_members_project ON project_members (project_id, status)`,
    `CREATE TABLE IF NOT EXISTS project_member_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'cofounder',
      status TEXT NOT NULL DEFAULT 'pending',
      source TEXT,
      invitee_user_id INTEGER,
      invitee_email TEXT,
      token_hash TEXT,
      cofounder_connection_id INTEGER,
      invited_by_user_id INTEGER,
      accepted_by_user_id INTEGER,
      expires_at TEXT,
      accepted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_pmi_token ON project_member_invitations (token_hash)`,
    `CREATE INDEX IF NOT EXISTS ix_pmi_project ON project_member_invitations (project_id, status)`,
    `CREATE INDEX IF NOT EXISTS ix_pmi_invitee_user ON project_member_invitations (invitee_user_id, status)`,
    `CREATE INDEX IF NOT EXISTS ix_pmi_invitee_email ON project_member_invitations (invitee_email, status)`,
  ];
  for (const s of stmts) {
    try { await env.DB.exec(s.replace(/\s+/g, ' ').trim()); } catch (_e) { /* idempotent */ }
  }
  _membershipReady.set(bindingKey(env), true);
}

/** SHA-256 hex of a raw token. Link/email invitations store only the hash. */
export async function hashInviteToken(token: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Normalize an email for matching/storage: trim + lowercase. */
export function normalizeEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
}

/** The accepted membership role for a user on a project, or null. */
export async function getProjectMembershipRole(
  env: Env,
  projectId: number,
  userId: number,
): Promise<MemberRole | null> {
  await ensureProjectMembershipSchema(env);
  const sql = getSQL(env);
  try {
    const rows = await sql`SELECT role FROM project_members WHERE project_id = ${projectId} AND user_id = ${userId} AND status = 'accepted' LIMIT 1`;
    return rows.length ? (rows[0].role as MemberRole) : null;
  } finally {
    await sql.end();
  }
}

/**
 * D7721 (#7721): the caller's accepted membership roles on many projects, read
 * in ONE statement. The result is a request-local fact table for the gates
 * below (`canAccessProject`, and `canEditProjectData` in routes/projects.ts):
 * a project id it holds answers from it, one it lacks falls back to
 * `getProjectMembershipRole`. It only removes the per-venture statement; the
 * predicates that read a role are the same ones every other caller runs.
 * Never stored, never taken from a request.
 */
export type MembershipFacts = { readonly userId: number; readonly roles: ReadonlyMap<number, MemberRole | null> };
export const MEMBERSHIP_FACTS_MAX = 500;

export async function readMembershipFacts(env: Env, userId: number, projectIds: readonly number[]): Promise<MembershipFacts> {
  const ids = [...new Set(projectIds.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, MEMBERSHIP_FACTS_MAX);
  const roles = new Map<number, MemberRole | null>(ids.map((id) => [id, null]));
  if (!ids.length) return { userId, roles };
  await ensureProjectMembershipSchema(env);
  const rows = await env.DB.prepare(
    `SELECT project_id, role FROM project_members
      WHERE user_id = ? AND status = 'accepted' AND project_id IN (SELECT value FROM json_each(?))`,
  ).bind(userId, JSON.stringify(ids)).all<{ project_id: number; role: MemberRole }>();
  for (const r of rows.results || []) roles.set(Number(r.project_id), r.role);
  return { userId, roles };
}

/** The caller's role on one project: from the facts when they were read for this user and cover it, else one read. */
export async function membershipRoleFor(
  env: Env, projectId: number, userId: number, facts?: MembershipFacts,
): Promise<MemberRole | null> {
  if (facts && facts.userId === userId && facts.roles.has(projectId)) return facts.roles.get(projectId) ?? null;
  return getProjectMembershipRole(env, projectId, userId);
}

/** Project ids where the user is an accepted member (any role). */
export async function getMemberProjectIds(env: Env, userId: number): Promise<number[]> {
  await ensureProjectMembershipSchema(env);
  const sql = getSQL(env);
  try {
    const rows = await sql`SELECT project_id FROM project_members WHERE user_id = ${userId} AND status = 'accepted'`;
    return rows.map((r: any) => Number(r.project_id));
  } finally {
    await sql.end();
  }
}

/**
 * Single source-of-truth access predicate. `write=true` additionally requires
 * data-editor rights (owner or co-founder; advisors are read-only on data).
 *
 * Investor-only accounts are denied here — their project view is the masked,
 * NDA-gated fallback in GET /api/projects/:id. D4472 lets independently held
 * licences use their existing owner/member rights, never a bare profile ID.
 * D7721: `opts.membership` lets a caller checking many projects pass the facts
 * `readMembershipFacts` read once; the predicate is unchanged.
 */
export async function canAccessProject(
  env: Env,
  user: Pick<User, 'id' | 'role' | 'founder_id'>,
  project: { id: number; founder_id: number | null },
  opts: { write?: boolean; membership?: MembershipFacts } = {},
): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (holdsOnlyLicence(user, 'investor')) return false;
  if (holdsLicence(user, 'founder') && !!user.founder_id && project.founder_id === user.founder_id) return true;
  // D7721: `membership` is the request's batch of facts (readMembershipFacts); absent, the one read as before.
  const role = await membershipRoleFor(env, project.id, user.id, opts.membership);
  if (!role) return false;
  if (opts.write && role === 'advisor') return false;
  return true;
}

/** True iff the user may MANAGE the roster (invite/add/remove): the founder-owner or an admin (D889). */
export function isProjectManager(
  user: Pick<User, 'role' | 'founder_id'>,
  project: { founder_id: number | null },
): boolean {
  if (user.role === 'admin') return true;
  return holdsLicence(user, 'founder') && !!user.founder_id && project.founder_id === user.founder_id;
}

/** D5329: only project management inherits the current company's write authority. */
export async function canManageProject(
  env: Env,
  user: User,
  project: { founder_id: number | null; company_id: number | null },
  support: boolean,
): Promise<boolean> {
  if (support) return false;
  if (project.company_id == null) return isProjectManager(user, project);
  if (holdsLicence(user, 'founder') && !!user.founder_id && project.founder_id === user.founder_id) return true;
  return (await companyWriteDenial(env, { id: project.company_id }, user, support)) === null;
}

/**
 * Stage gate for member management. A NEW founder (Spin-Out Lab active and not
 * yet incorporated) cannot build a team until they reach TEAM_BUILDING_MIN_LAB_WEEK;
 * EXISTING founders (lab inactive) and studio staff are unlocked immediately.
 *
 * `user` is the calling MANAGER (owner). An admin bypasses the gate entirely.
 */
export function evaluateTeamGate(user: {
  role: string;
  spinout_lab_active?: number | null;
  spinout_lab_week?: number | null;
  is_incorporated?: number | null;
}): { locked: boolean; reason: string | null; unlock_week: number } {
  if (user.role === 'admin') {
    return { locked: false, reason: null, unlock_week: TEAM_BUILDING_MIN_LAB_WEEK };
  }
  const labActive = Number(user.spinout_lab_active ?? 0) === 1;
  const incorporated = Number(user.is_incorporated ?? 0) === 1;
  // Existing founder (or graduate): unlocked.
  if (!labActive || incorporated) {
    return { locked: false, reason: null, unlock_week: TEAM_BUILDING_MIN_LAB_WEEK };
  }
  const week = Number(user.spinout_lab_week ?? 1);
  if (week >= TEAM_BUILDING_MIN_LAB_WEEK) {
    return { locked: false, reason: null, unlock_week: TEAM_BUILDING_MIN_LAB_WEEK };
  }
  return {
    locked: true,
    reason: `Co-founder and advisor invites unlock in Week ${TEAM_BUILDING_MIN_LAB_WEEK} of the Spin-Out Lab. Keep going — you're in Week ${week}.`,
    unlock_week: TEAM_BUILDING_MIN_LAB_WEEK,
  };
}
