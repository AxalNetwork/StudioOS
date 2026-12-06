/**
 * D4535 part 3 (#4535): HQ › AI agents › Operations › Workflow runs — the Super Admin read of skill workflow
 * runs across every scope, for the run timeline (canvas D4137-p5, SA25 to SA31; Q1 A: only Super Admins open a
 * run, in HQ). Mounts itself at `/api/admin/ai-agents/workflow-runs`.
 *
 *   GET /            → { runs: [{ uid, status, workflow { slug, name, version }, scope { kind, company_name, project_name },
 *                        started_by { uid, name } | null, started_at, ended_at, cancel_requested_at,
 *                        nodes: { not_started, pending, running, … } | null, plan_unreadable }], next_cursor }
 *     ?cursor=<next_cursor>   the next page, newest first
 *   GET /:uid        → { run, budget, levels, nodes: [{ key, title, depends_on, skill, agent, policy, state, reason,
 *                        readiness, output, attempts: [{ uid, attempt, status, refusal, admitted_at, started_at | null, model, charged_microusd, … }] | null }],
 *                        attempts_unreadable, brief: { assembled, proposal_uid, notice, sections }, cost_totals: null }
 *                      404 not_found for no such run (or a uid that is not one)
 *
 * READ ONLY. No start, run, cancel, retry or decide route is here: those stay behind D4535 §8's gates (#4533
 * qualified-version evidence, #4536 measured budgets) and the execution slice. `services/agents/workflowRunReads.ts`
 * reads the stored run, its node rows and their attempts; a value with no row is null ("Not recorded"), never 0.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireSuperAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { listWorkflowRuns, workflowRunDetail } from '../services/agents/workflowRunReads';

const r = new Hono<{ Bindings: Env }>();

r.get('/', async (c) => {
  await requireSuperAdmin(c);
  const cursor = c.req.query('cursor');
  if (cursor != null && !/^[1-9][0-9]{0,15}$/.test(cursor)) return refuse(c, 400, { code: 'invalid_cursor', message: 'That page marker is not one this list gave.' });
  return c.json(await listWorkflowRuns(c.env, { cursor }));
});

r.get('/:uid', async (c) => {
  await requireSuperAdmin(c);
  const detail = await workflowRunDetail(c.env, c.req.param('uid'));
  if (!detail) return refuse(c, 404, { code: 'not_found', message: 'No such workflow run.' });
  return c.json(detail);
});

export const mount: RouteMount = { path: '/api/admin/ai-agents/workflow-runs', router: r };
export default r;
