// D4535 part 3 (#4535) — HQ › AI agents › Operations › Workflow runs: the Super Admin read of skill workflow runs
// across every scope, for the run timeline (D4137-p5, SA25 to SA31). Worker: routes/admin_workflow_runs.ts
// (/api/admin/ai-agents/workflow-runs), Super Admin only (403 otherwise). Read only: no start, cancel, retry or
// decide method exists, because no such route does.
//   GET /admin/ai-agents/workflow-runs?cursor=   → { runs: [{ uid, status, workflow, scope, started_by, started_at, ended_at,
//                                                   cancel_requested_at, nodes, plan_unreadable }], next_cursor }
//   GET /admin/ai-agents/workflow-runs/:uid      → { run, budget, levels, nodes, attempts_unreadable, brief, cost_totals: null }
//                                                  404 not_found
import { request } from '../api.js';

const enc = encodeURIComponent;
const BASE = '/admin/ai-agents/workflow-runs';

export const adminWorkflowRunsApi = {
  workflowRuns: ({ cursor } = {}, options) => request(cursor ? `${BASE}?cursor=${enc(cursor)}` : BASE, options),
  workflowRun: (uid, options) => request(`${BASE}/${enc(uid)}`, options),
};
