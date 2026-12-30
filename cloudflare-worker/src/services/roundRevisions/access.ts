/**
 * D10647 part 2 (#10647): who reaches a venture's round revisions, which hold its cap table and its commitments.
 *
 * The strictest of the gates those figures already sit behind, D1191's on the raise pipeline: the venture's owner and
 * its accepted co-founders. Staff, an advisor, anyone holding an investor licence and a stranger do not. A gap can be
 * assigned only to somebody who passes the same check, so nobody is made responsible for a page they cannot open.
 */
import type { Env, User } from '../../types';
import type { ProjectRef } from '../../routes/_founder_validate_helpers';
import { heldLicences } from '../accountLicences';
import { capitalInvestor, capitalOwner, capitalStaff } from '../capRelAccess';
import { getProjectMembershipRole } from '../projectAccess';

export type Reach = 'owner' | 'member';

export async function roundReach(env: Env, project: ProjectRef, user: User): Promise<Reach | null> {
  if (capitalStaff(user) || capitalInvestor(user)) return null;
  if (capitalOwner(project, user)) return 'owner';
  const role = await getProjectMembershipRole(env, project.id, user.id);
  return role === 'owner' || role === 'cofounder' ? 'member' : null;
}

export type Person = { user_id: number; name: string | null };

/** Everyone a gap on this venture can be assigned to, each through `roundReach`. */
export async function peopleOn(env: Env, project: ProjectRef): Promise<Person[]> {
  const rows = (await env.DB.prepare(
    `SELECT * FROM users WHERE is_active = 1 AND ((? IS NOT NULL AND founder_id = ?)
        OR id IN (SELECT user_id FROM project_members WHERE project_id = ? AND status = 'accepted' AND role IN ('owner', 'cofounder')))
      ORDER BY id LIMIT 200`,
  ).bind(project.founder_id, project.founder_id, project.id).all<User & { name: string | null }>()).results ?? [];
  const out: Person[] = [];
  for (const row of rows) {
    const user = { ...row, licences: await heldLicences(env.DB, row) } as User;
    if (await roundReach(env, project, user)) out.push({ user_id: Number(row.id), name: row.name ?? null });
  }
  return out;
}
