import { heldLicences } from '../services/accountLicences';
/**
 * D1137 (#3017, part 3 of #2422) — a venture's company and its owner: the
 * "assignment UI" `services/tenancyScope.ts` waits for. Mounted at
 * /api/projects beside `projects.ts`.
 *
 *   POST /api/projects/:id/move      — { company_id }: to a company the owner
 *                                      belongs to (owner question 8 A), or
 *                                      `null` to take it out of its company
 *   POST /api/projects/:id/transfer  — { user_id }: the owner seat to a
 *                                      co-founder of the venture who has a
 *                                      founder account
 *
 * Only the venture's owner (its founder account) or an admin does either,
 * `isProjectManager`'s rule (D889). Each change and its membership event are
 * one batch (migration 597).
 *
 * A VENTURE ONLY SITS IN A COMPANY ITS OWNER BELONGS TO. `projects.company_id`
 * is the founder's company (`tenancyScope.companyScope`), so a move checks the
 * owner's link, and a transfer to a co-founder who does not belong to the
 * venture's company is refused until the venture is moved: the dialog says
 * what to do, and nothing changes the company behind the owner's back. An
 * archived company takes no venture.
 */
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { isProjectManager, ensureProjectMembershipSchema } from '../services/projectAccess';
import { membershipEvent } from '../services/companyMembershipEvents';
import { runDecision, decisionGuard, clearGuard } from '../services/decisionBatch';
import { runFollowup, sponsorsLeft } from '../services/agents/transfer';
import { isLastProject, LAST_PROJECT } from '../services/companyProjectRule';
import { isStale, ownerUserId, projectMoveStatements, renameGuard } from '../services/projectMove';
import { checkSlug, slugHolder, retireSlug, projectPath } from '../services/slugs';
import { refuse } from '../util/refusal';
import { archivedById, archivedRefusal, companyWriteDenial, denialBody, isArchived, isSupportSession } from '../services/companyAccess';

const r = new Hono<{ Bindings: Env }>();

type ProjectRow = { id: number; founder_id: number | null; company_id: number | null; slug: string | null };

async function managedProject(env: Env, raw: string, user: User, support: boolean, ownerOnly = false): Promise<{ project: ProjectRow } | { status: 400 | 403 | 404; body: Record<string, unknown> }> {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) return { status: 400, body: { detail: 'Invalid project id' } };
  const project = await env.DB.prepare('SELECT id, founder_id, company_id, slug FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(id).first<ProjectRow>();
  if (!project) return { status: 404, body: { detail: 'Project not found' } };
  if (project.company_id != null) {
    const denial = await companyWriteDenial(env, { id: project.company_id }, user, support);
    if (denial) return { status: 403, body: denialBody(denial) };
  }
  if (support || ((ownerOnly || project.company_id == null) && !isProjectManager(user, project))) {
    return { status: 403, body: { detail: 'Only the venture\'s owner can do this' } };
  }
  return { project };
}

async function belongs(env: Env, userId: number, companyId: number): Promise<boolean> {
  const row = await env.DB.prepare('SELECT 1 AS ok FROM user_company_links WHERE user_id = ? AND company_id = ? LIMIT 1')
    .bind(userId, companyId).first<{ ok: number }>();
  return Boolean(row);
}

r.post('/:id/move', async (c) => {
  const user = await requireAuth(c);
  const g = await managedProject(c.env, c.req.param('id'), user, await isSupportSession(c));
  if ('status' in g) return c.json(g.body, g.status);
  const body = await c.req.json().catch(() => ({} as any));
  if (!body || !('company_id' in body)) return c.json({ detail: 'company_id is required (null takes the venture out of its company)' }, 400);
  const to = body.company_id === null ? null : Number(body.company_id);
  if (to !== null && (!Number.isSafeInteger(to) || to <= 0)) return c.json({ detail: 'company_id must be a company id or null' }, 400);
  const from = g.project.company_id ?? null;
  if (to === from) return c.json({ detail: 'The venture is already there', code: 'unchanged' }, 409);
  let owner: number | null = null;
  if (to !== null) {
    owner = await ownerUserId(c.env, g.project.founder_id);
    if (owner == null) return c.json({ detail: 'This venture has no owner account to check the company against', code: 'no_owner' }, 409);
    const company = await c.env.DB.prepare('SELECT id, archived_at FROM company_profiles WHERE id = ?').bind(to).first<{ id: number; archived_at: string | null }>();
    // A company the owner does not belong to reads as not found, so the route confirms no company it does not name.
    if (!company || !(await belongs(c.env, owner, to))) return c.json({ detail: 'The venture\'s owner does not belong to that company', code: 'not_owner_company' }, 404);
    if (isArchived(company)) return archivedRefusal(c); // #4963: the shared archived rule
  }
  // #4963: a venture leaves an archived company only once the company is restored, as every write to it waits.
  if (from !== null && (await archivedById(c.env, from))) return archivedRefusal(c);
  // D5454 part 7: a company keeps at least one project. `moveGuard` checks it again inside the write.
  if (from !== null && (await isLastProject(c.env, g.project.id))) return refuse(c, 409, LAST_PROJECT);
  // D1415: a project slug is unique within its scope. A move into a scope that
  // already holds it (current or retired) is refused, changing nothing; else
  // the old address is retired in the same batch, so it still resolves.
  const slug = g.project.slug;
  if (slug) {
    const holder = await slugHolder(c.env, 'project', slug, to);
    if (holder != null && holder !== g.project.id) {
      return refuse(c, 409, { code: 'slug_taken', message: 'A project there already has this project\'s address. Change this project\'s slug first, then move it.' });
    }
  }
  // D1415 Part 3: the one writer of `projects.company_id`, shared with the filing (`services/projectMove.ts`).
  // D8525: the batch commits only if the venture is still where the checks above read it (`moveGuard`); else 409, nothing written.
  let results: D1Result[];
  try {
    results = await c.env.DB.batch(projectMoveStatements(c.env, { projectId: g.project.id, from, to, owner, actorUserId: user.id, slug }));
  } catch (e) {
    if (isStale(e)) return conflict(c, g.project.id);
    throw e;
  }
  // #3850 (E6): only once the batch committed: in-flight runs end `scope_moved`, the boards and teams are told.
  // D8525: the batch's last statement recorded the step as owed; a failure here leaves it for the tick.
  await runFollowup(c.env, Number(results[results.length - 1]?.meta?.last_row_id));
  return c.json({ project_id: g.project.id, company_id: to, previous_company_id: from });
});

/** D8525: the venture changed between the route's read and its write. Nothing was written; the client rereads. */
async function conflict(c: any, projectId: number) {
  const now = await c.env.DB.prepare('SELECT company_id, slug FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(projectId).first();
  return c.json({
    detail: 'This venture changed while you were saving. Nothing was changed: reload it and try again.',
    code: 'conflict',
    project: now ? { id: projectId, company_id: now.company_id ?? null, slug: now.slug ?? null } : null,
  }, 409);
}

/** The company a project sits in, for its path: uid and slug, or null for standalone. */
const companyOfProject = (env: Env, companyId: number | null) => companyId == null
  ? Promise.resolve(null)
  : env.DB.prepare('SELECT uid, slug FROM company_profiles WHERE id = ?').bind(companyId).first<{ uid: string; slug: string | null }>();

const SLUG_MESSAGES: Record<string, string> = {
  slug_invalid: 'A slug is 1 to 50 lower-case letters, digits and hyphens, and starts and ends with a letter or digit.',
  slug_reserved: 'That word is used by the address itself. Choose another.',
};

// D1415 — the project's slug, unique within its current scope. The old slug is
// retired in the same batch and keeps resolving to this project.
r.put('/:id/slug', async (c) => {
  const user = await requireAuth(c);
  const g = await managedProject(c.env, c.req.param('id'), user, await isSupportSession(c));
  if ('status' in g) return c.json(g.body, g.status);
  const body = (await c.req.json().catch(() => ({}))) as { slug?: unknown };
  const s = checkSlug(body.slug);
  if (!s.ok) return refuse(c, 400, { code: s.code, message: SLUG_MESSAGES[s.code] });
  const scope = g.project.company_id ?? null;
  const company = await companyOfProject(c.env, scope);
  const previous = g.project.slug;
  if (previous === s.slug) return c.json({ slug: s.slug, path: projectPath(g.project, company), previous_slug: previous });
  const holder = await slugHolder(c.env, 'project', s.slug, scope);
  const taken = () => refuse(c, 409, { code: 'slug_taken', message: 'Another project here holds that address. Choose another.' });
  if (holder != null && holder !== g.project.id) return taken();
  try {
    await c.env.DB.batch([
      // D8525: compare and set: still in the scope the check read, still with the slug it replaces.
      renameGuard(c.env, g.project.id, scope, previous),
      c.env.DB.prepare('UPDATE projects SET slug = ? WHERE id = ? AND company_id IS ? AND slug IS ?').bind(s.slug, g.project.id, scope, previous),
      ...(previous ? [retireSlug(c.env, 'project', previous, g.project.id, scope, user.id)] : []),
    ]);
  } catch (e) {
    if (isStale(e)) return conflict(c, g.project.id);
    if (/UNIQUE constraint failed/i.test(String((e as Error)?.message))) return taken();
    throw e;
  }
  return c.json({ slug: s.slug, path: projectPath({ id: g.project.id, slug: s.slug }, company), previous_slug: previous });
});

r.post('/:id/transfer', async (c) => {
  const user = await requireAuth(c);
  const g = await managedProject(c.env, c.req.param('id'), user, await isSupportSession(c), true);
  if ('status' in g) return c.json(g.body, g.status);
  const body = await c.req.json().catch(() => ({} as any));
  const targetId = Number(body?.user_id);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) return c.json({ detail: 'user_id is required' }, 400);
  await ensureProjectMembershipSchema(c.env);
  const seat = await c.env.DB.prepare(
    `SELECT pm.role, u.role AS account_role, u.founder_id, u.is_active
       FROM project_members pm JOIN users u ON u.id = pm.user_id
      WHERE pm.project_id = ? AND pm.user_id = ? AND pm.status = 'accepted'`,
  ).bind(g.project.id, targetId).first<{ role: string; account_role: string; founder_id: number | null; is_active: number }>();
  if (!seat || seat.role !== 'cofounder') return c.json({ detail: 'The owner seat goes to a co-founder of this venture', code: 'not_cofounder' }, 404);
  if (!(await heldLicences(c.env.DB, { id: targetId, role: seat.account_role })).includes('founder') || seat.founder_id == null || !Number(seat.is_active)) {
    return c.json({ detail: 'That co-founder has no founder account to own the venture', code: 'no_founder_account' }, 409);
  }
  if (Number(seat.founder_id) === Number(g.project.founder_id)) return c.json({ detail: 'That person already owns the venture', code: 'unchanged' }, 409);
  const companyId = g.project.company_id ?? null;
  if (companyId != null && !(await belongs(c.env, targetId, companyId))) {
    return c.json({
      detail: 'The new owner does not belong to this venture\'s company. Move the venture to a company they belong to, or out of its company, first.',
      code: 'owner_not_in_company',
    }, 409);
  }
  const previousOwner = await ownerUserId(c.env, g.project.founder_id);
  // D8528: the owner change is the decision, guarded on what was read: the same owner and company, and the new
  // owner still belonging to that company. If either changed in another request, nothing below is written.
  const outcome = await runDecision(c.env, [
    c.env.DB.prepare(
      `UPDATE projects SET founder_id = ? WHERE id = ? AND founder_id IS ? AND company_id IS ?
         AND (company_id IS NULL OR EXISTS (SELECT 1 FROM user_company_links WHERE user_id = ? AND company_id = projects.company_id))`,
    ).bind(seat.founder_id, g.project.id, g.project.founder_id, companyId, targetId),
    decisionGuard(c.env),
    // The previous owner keeps a seat, as a co-founder.
    ...(previousOwner != null ? [c.env.DB.prepare(
      `INSERT INTO project_members (project_id, user_id, role, status, source, accepted_at)
       VALUES (?, ?, 'cofounder', 'accepted', 'owner_transfer', datetime('now'))
       ON CONFLICT(project_id, user_id) DO UPDATE SET role = 'cofounder', status = 'accepted', removed_at = NULL, updated_at = datetime('now')`,
    ).bind(g.project.id, previousOwner)] : []),
    c.env.DB.prepare(`UPDATE project_members SET role = 'owner', updated_at = datetime('now') WHERE project_id = ? AND user_id = ?`)
      .bind(g.project.id, targetId),
    membershipEvent(c.env, {
      kind: 'project_transfer', projectId: g.project.id, companyId, actorUserId: user.id, targetUserId: targetId,
      before: { owner_user_id: previousOwner }, after: { owner_user_id: targetId },
    }),
    clearGuard(c.env),
  ]);
  if (outcome.lost) {
    if (companyId != null && !(await belongs(c.env, targetId, companyId))) {
      return c.json({
        detail: 'The new owner does not belong to this venture\'s company. Move the venture to a company they belong to, or out of its company, first.',
        code: 'owner_not_in_company',
      }, 409);
    }
    return c.json({ detail: 'The venture changed while this was being sent. Reload it and try again.', code: 'venture_changed' }, 409);
  }
  // #3850 (E6): the project's agents the previous owner sponsored pause `sponsor_left` when they can no longer manage the team.
  try {
    const { pauseAgent } = await import('../agents/engine');
    const { canManage, loadScope } = await import('../services/agents/teams');
    await sponsorsLeft(c.env, g.project.id, previousOwner, (env, agentId) => pauseAgent(env, agentId, 'sponsor_left'), async (env, userId) => {
      const s = await loadScope(env, 'project', String(g.project.id));
      const sponsor = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(userId).first<any>();
      return Boolean(s && sponsor && (await canManage(env, s, sponsor)));
    });
  } catch (e) { console.warn('[agents] sponsor_check_failed', (e as Error)?.name); }
  return c.json({ project_id: g.project.id, owner_user_id: targetId, previous_owner_user_id: previousOwner });
});

export default r;
