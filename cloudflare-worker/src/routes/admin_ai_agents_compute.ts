/** #5570 — Super Admin planning reads over the existing workspace admission coordinator. */
import { Hono } from 'hono';
import { requireSuperAdmin } from '../auth';
import type { Env } from '../types';
import { doNamespace } from '../util/doNamespace';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { WORKSPACE_ADMISSION_OBJECT } from '../services/agents/workspaceAdmissionClient';
import type { PlanningLease, WorkspacePlanning } from '../services/agents/workspacePlanning';
import { workspaceReference } from '../services/agents/workspaceSpec';

const r = new Hono<{ Bindings: Env }>();
r.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await requireSuperAdmin(c);
  await next();
});

async function readPlanning<T>(env: Env, path: string): Promise<{ status: 'ready'; value: T } | { status: 'missing' | 'unavailable' }> {
  if (!env.WORKSPACE_ADMISSION) return { status: 'unavailable' };
  try {
    const ns = doNamespace(env, env.WORKSPACE_ADMISSION);
    const response = await ns.getByName(WORKSPACE_ADMISSION_OBJECT).fetch('https://workspace-admission' + path);
    if (response.status === 404 && path.startsWith('/planning/leases/')) {
      const body = await response.json<{ error?: string }>();
      if (body.error === 'lease_not_found') return { status: 'missing' };
    }
    if (response.ok) {
      const body = await response.json<{ value?: T }>();
      if (body?.value && typeof body.value === 'object') return { status: 'ready', value: body.value };
    }
  } catch {
    return { status: 'unavailable' };
  }
  return { status: 'unavailable' };
}

r.get('/', async (c) => {
  const [registry, policyRead, coordinator] = await Promise.all([
    Promise.resolve().then(() => c.env.DB.prepare("SELECT COUNT(*) AS n FROM team_agents WHERE status <> 'removed'").first<{ n: number }>()).catch(() => null),
    Promise.resolve().then(() => c.env.DB.prepare(
      `SELECT paused, workspace_agents_cap AS agents_cap, workspace_live_agents_cap AS live_agents_cap,
              workspace_ai_spend_cap_cents AS ai_spend_cap_cents, workspace_compute_spend_cap_cents AS compute_spend_cap_cents
       FROM ai_agent_policy WHERE id = 1`,
    ).first<{ paused: number; agents_cap: number | null; live_agents_cap: number | null; ai_spend_cap_cents: number | null; compute_spend_cap_cents: number | null }>())
      .then(value => ({ value }), () => null),
    readPlanning<WorkspacePlanning>(c.env, '/planning'),
  ]);
  const policy = policyRead?.value;
  return c.json({
    registered_agents: registry?.n ?? null,
    policy_readable: policyRead !== null,
    policy: policy ? { ...policy, paused: policy.paused === 1 ? true : policy.paused === 0 ? false : null } : null,
    coordinator: coordinator.status === 'ready' ? coordinator.value : null,
  });
});

r.get('/leases/:uid', async (c) => {
  const uid = c.req.param('uid');
  if (!workspaceReference(uid)) return refuse(c, 400, { code: 'invalid_workspace_run', message: 'Enter a valid workspace run reference.' });
  const result = await readPlanning<PlanningLease>(c.env, '/planning/leases/' + encodeURIComponent(uid));
  if (result.status === 'ready') return c.json({ lease: result.value });
  if (result.status === 'missing') return refuse(c, 404, { code: 'lease_not_found', message: 'No admission record was found for this run.' });
  return refuse(c, 503, { code: 'planning_unavailable', message: 'Admission records are temporarily unavailable.' });
});

export const mount: RouteMount = { path: '/api/admin/ai-agents/compute', router: r };
export default r;
