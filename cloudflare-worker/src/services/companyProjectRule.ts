/**
 * D5454 part 7 (#5454): a company always has at least one real project (the owner, 2026-11-10 and 2026-12-24), when
 * the person creating it can own one (the owner, 2026-12-26). Partner and investor firms are created without.
 *
 *   ownsProjects       whether this person can own a project: they hold the founder licence.
 *   planFirstProject   what `POST /company/create` writes beside the company, in the same batch: a new project, or a
 *                      standalone one the creator owns. Nothing is written when either cannot be.
 *   isLastProject      true for a company's only live project, which cannot be moved out or deleted.
 *
 * Companies from before this rule may still hold none. Nothing here backfills one or makes a placeholder.
 */
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { holdsLicence } from './accountLicences';
import { ensureTier, ensureTierSchema, FREE_TIER_LIMITS, userMeetsTier } from '../middleware/requireTier';
import { refuse } from '../util/refusal';
import { schedulePush } from '../integrations/autopush';
import { runFollowup } from './agents/transfer';
import { ownerUserId, projectMoveStatements } from './projectMove';
import { generateSlug, slugify, checkSlug } from './slugs';

type Ctx = Context<{ Bindings: Env }>;
type Choice = { id: number } | { name: string };

export const LAST_PROJECT = {
  code: 'last_project',
  message: 'This is the only project in its company, and a company keeps at least one. Add another project to the company first, or rename this one.',
} as const;

/** Beside `projects`: its company, if it has one, holds another live project. The same rule as `isLastProject`, inside a write. */
export const COMPANY_KEEPS_ONE = `(projects.company_id IS NULL OR EXISTS (
  SELECT 1 FROM projects other WHERE other.company_id = projects.company_id AND other.id <> projects.id AND other.deleted_at IS NULL))`;

export async function isLastProject(env: Pick<Env, 'DB'>, projectId: number): Promise<boolean> {
  return !!(await env.DB.prepare(`SELECT 1 AS last FROM projects WHERE id = ? AND deleted_at IS NULL AND NOT ${COMPANY_KEEPS_ONE}`)
    .bind(projectId).first());
}

export const SUPPORT_CREATES_NOTHING = { code: 'support_read_only', message: 'A support session cannot create a company or a project.' } as const;

/** Only a founder record owns a project, so a project made for anyone else would belong to nobody. */
export const ownsProjects = (user: User): boolean => holdsLicence(user, 'founder');

/** The body's `first_project`: `{ id }` of a standalone project, or `{ name }` of a new one. */
export function readFirstProject(raw: unknown): { choice: Choice } | { code: string; message: string } {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (p && p.id !== undefined && p.id !== null) {
    return typeof p.id === 'number' && Number.isSafeInteger(p.id) && p.id > 0
      ? { choice: { id: p.id } }
      : { code: 'first_project_invalid', message: 'Choose one of your standalone projects, or name a new one.' };
  }
  const name = typeof p?.name === 'string' ? p.name.trim() : '';
  if (!name) return { code: 'first_project_required', message: 'Name the first project in this company, or choose one of your standalone projects.' };
  if (name.length > 200) return { code: 'first_project_invalid', message: 'Project names must be at most 200 characters.' };
  return { choice: { name } };
}

export type FirstProjectPlan = {
  /** Batch these after the statement that inserts the company `companyUid`. */
  statements: D1PreparedStatement[];
  /** Once the batch has committed. Best effort; never throws. */
  committed: (results: D1Result[]) => Promise<void>;
};

/** Checks the choice and binds its statements. A refusal comes back as a Response and nothing is written. */
export async function planFirstProject(
  c: Ctx, user: User, choice: Choice, companyUid: string, support: boolean, founderIdFor: () => Promise<number | null>,
): Promise<FirstProjectPlan | Response> {
  if (support) return refuse(c, 403, SUPPORT_CREATES_NOTHING);
  if (!('id' in choice) && !ownsProjects(user)) {
    return refuse(c, 403, { code: 'first_project_needs_founder', message: 'Only a founder can own a project. Create the company without one.' });
  }
  return 'id' in choice ? existingProject(c, user, choice.id, companyUid) : newProject(c, user, choice.name, companyUid, founderIdFor);
}

async function existingProject(c: Ctx, user: User, id: number, companyUid: string): Promise<FirstProjectPlan | Response> {
  const project = await c.env.DB.prepare('SELECT id, founder_id, slug FROM projects WHERE id = ? AND company_id IS NULL AND deleted_at IS NULL')
    .bind(id).first<{ id: number; founder_id: number | null; slug: string | null }>();
  // The new company has one member, its creator, and a project only sits in a company its owner belongs to.
  if (!project || (await ownerUserId(c.env, project.founder_id)) !== user.id) {
    return refuse(c, 404, { code: 'first_project_not_found', message: 'That is not one of your standalone projects. Choose another, or name a new one.' });
  }
  return {
    statements: projectMoveStatements(c.env, { projectId: project.id, from: null, newCompanyUid: companyUid, actorUserId: user.id, slug: project.slug }),
    committed: async (results) => { await runFollowup(c.env, Number(results[results.length - 1]?.meta?.last_row_id)); },
  };
}

async function newProject(c: Ctx, user: User, name: string, companyUid: string, founderIdFor: () => Promise<number | null>): Promise<FirstProjectPlan | Response> {
  const env = c.env;
  // The same cap as `POST /projects`: Free holds one active project, wherever it sits.
  if (!userMeetsTier(user, 'growth')) {
    await ensureTierSchema(env);
    const held = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL
        AND founder_id = COALESCE(?, (SELECT id FROM founders WHERE email = ?))`,
    ).bind(user.founder_id ?? null, user.email).first<{ n: number }>();
    if (Number(held?.n ?? 0) >= FREE_TIER_LIMITS.projects) ensureTier(user, 'growth'); // throws the 402 the plans dialog opens on
  }
  const founderId = await founderIdFor();
  // A new company holds no address yet, so only a reserved or empty word needs another.
  const base = slugify(name);
  const slug = checkSlug(base).ok ? base : await generateSlug(env, 'project', name, null);
  return {
    statements: [
      env.DB.prepare(`INSERT INTO projects (name, stage, founder_id, company_id, slug) SELECT ?, 'idea', ?, cp.id, ? FROM company_profiles cp WHERE cp.uid = ?`)
        .bind(name, founderId, slug, companyUid),
      env.DB.prepare(`INSERT INTO deals (project_id, status) SELECT p.id, 'applied' FROM projects p JOIN company_profiles cp ON cp.id = p.company_id WHERE cp.uid = ?`).bind(companyUid),
      env.DB.prepare(`INSERT INTO activity_logs (project_id, action, details) SELECT p.id, 'project_created', ? FROM projects p JOIN company_profiles cp ON cp.id = p.company_id WHERE cp.uid = ?`)
        .bind(`Project '${name}' submitted`, companyUid),
    ],
    committed: async () => {
      // What `POST /projects` does after its insert: the search index, then the owner's own CRM.
      try {
        const row = await env.DB.prepare(`SELECT p.id FROM projects p JOIN company_profiles cp ON cp.id = p.company_id WHERE cp.uid = ?`).bind(companyUid).first<{ id: number }>();
        if (!row) return;
        const { Jobs } = await import('../models/jobs');
        await Jobs.enqueue(env, 'embed_entity', { type: 'project', id: row.id }).catch(() => {});
        const owner = await ownerUserId(env, founderId);
        if (owner == null) return;
        for (const providerKey of ['hubspot', 'salesforce']) {
          schedulePush({ c, user: { id: owner } as User, providerKey, payload: { project_id: row.id }, eventType: 'auto_push:project_created' });
        }
      } catch (e) { console.warn('[company:create] first project follow-up failed', (e as Error)?.name); }
    },
  };
}
