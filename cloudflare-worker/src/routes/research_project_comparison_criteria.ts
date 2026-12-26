/**
 * D7841 (#7841) — a comparison's chosen rows and its table: read the rows on offer and the ones chosen, replace the
 * choice, and read one comparison's table. Mounted at `/api/research/projects`; every path here starts
 * `/:uid/comparisons/`, so no static path another router answers there is reached.
 *
 * OWNER-SCOPED. The project is read through `checkProjectOwner` and the comparison by its project and owner, so another
 * member's project or comparison is a 404 like one that does not exist. Every signed-in owner may choose rows; the
 * values follow the access decision of D7824, in the table builder.
 *
 * A CHOICE IS REPLACED WHOLE OR NOT AT ALL, and an archived project refuses it (409 `project_archived`).
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import {
  CRITERIA_LIMIT, chosenKeys, chosenRows, offeredCriteria, readCriteria, replaceCriteria, type ComparisonRef, type CriteriaError,
} from '../services/researchComparisonCriteria';
import { comparisonTable } from '../services/researchComparisonTable';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { checkProjectOwner } from './research_projects';

const criteria = new Hono<{ Bindings: Env }>();

const REFUSALS: Record<CriteriaError['code'], string> = {
  criteria_required: 'Send the chosen rows as a list of keys.',
  too_many_criteria: `A comparison shows at most ${CRITERIA_LIMIT} rows.`,
  duplicate_criterion: 'Each row can be chosen once.',
  unknown_criterion: 'One or more of these rows is not offered for this comparison.',
};
const notFound = (c: Context<{ Bindings: Env }>) => refuse(c, 404, { code: 'not_found', message: 'This comparison was not found.' });
const archived = (c: Context<{ Bindings: Env }>) => refuse(c, 409, { code: 'project_archived', message: 'This project is archived, so its comparisons cannot be changed.' });

/** The caller's own comparison and its project, or null: another member's reads as none. */
async function ownComparison(c: Context<{ Bindings: Env }>, userId: number) {
  const project = await checkProjectOwner(c.env, c.req.param('uid') || '', userId);
  if (!project) return null;
  const comparison = await c.env.DB.prepare(
    'SELECT id, uid, kind, title FROM research_project_comparisons WHERE uid = ? AND project_id = ? AND owner_user_id = ?',
  ).bind(c.req.param('comparisonUid') || '', project.id, userId).first<ComparisonRef>();
  return comparison ? { project, comparison } : null;
}

const answer = (comparison: ComparisonRef, keys: string[]) => {
  const { rows, retired } = chosenRows(comparison.kind, keys);
  const item = ({ key, label, group, optional }: (typeof rows)[number]) => ({ key, label, group, optional });
  return {
    comparison: { uid: comparison.uid, kind: comparison.kind, title: comparison.title },
    chosen: rows.map((r) => r.key), ...(retired.length ? { retired } : {}),
    offered: offeredCriteria(comparison.kind).map(item), limit: CRITERIA_LIMIT,
  };
};

criteria.get('/:uid/comparisons/:comparisonUid/criteria', async (c) => {
  const user = await requireAuth(c);
  const own = await ownComparison(c, user.id);
  if (!own) return notFound(c);
  return c.json(answer(own.comparison, await chosenKeys(c.env, own.comparison.id)));
});

criteria.put('/:uid/comparisons/:comparisonUid/criteria', async (c) => {
  const user = await requireAuth(c);
  const own = await ownComparison(c, user.id);
  if (!own) return notFound(c);
  if (own.project.status === 'archived') return archived(c);
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const read = readCriteria(own.comparison.kind, body.criteria);
  if ('error' in read) {
    const { code, ...extra } = read.error;
    return refuse(c, 400, { code, message: REFUSALS[code], extra });
  }
  const before = await chosenKeys(c.env, own.comparison.id);
  if (JSON.stringify(before) === JSON.stringify(read.keys)) return c.json({ ok: true, changed: false, ...answer(own.comparison, before) });
  if (await replaceCriteria(c.env, own.comparison, user.id, read.keys) === 'closed') {
    return (await ownComparison(c, user.id)) ? archived(c) : notFound(c);
  }
  await logAdminAction(c.env, user.id, user.email, 'research_comparison_criteria_chosen', {
    project_uid: own.project.uid, comparison_uid: own.comparison.uid, count: read.keys.length,
  });
  return c.json({ ok: true, changed: true, ...answer(own.comparison, read.keys) });
});

criteria.get('/:uid/comparisons/:comparisonUid/table', async (c) => {
  const user = await requireAuth(c);
  const own = await ownComparison(c, user.id);
  if (!own) return notFound(c);
  return c.json(await comparisonTable(c.env, user, own.comparison));
});

export const mount: RouteMount = { path: '/api/research/projects', router: criteria };
export default criteria;
