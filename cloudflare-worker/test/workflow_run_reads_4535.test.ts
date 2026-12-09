// D4535 part 3 (#4535): GET /api/admin/ai-agents/workflow-runs and /:uid, HQ's read of skill workflow runs across
// every scope for the run timeline (D4137-p5, SA25 to SA31).
//
//   · Super Admins only: an HQ admin without the elevation and a founder are refused, before any read;
//   · the list is newest first across company and project scopes, pages by cursor, counts each node's stored state
//     and counts a planned node with no row as not started; no email appears;
//   · the detail reads the stored plan, the node rows and their attempts: a node with no row is not_started and
//     says why (readiness()), an attempt with no usage row has no model and no charge (null, never 0);
//   · a cancel request makes every node not yet started unrunnable; the brief is not assembled until a proposal is
//     recorded; cost totals are null (#4536);
//   · a uid that is not a run is 404; no write route exists.
//
// Real SQLite with the migrations the read touches. Every name, uid and email is made up.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/workflow_run_reads_4535.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { makeD1 } from './_d1_sqlite.mjs';
import { stripForeignKeys, tableFromBaseline } from './_baseline.mjs';
import { AI_LOG_SCHEMA } from './_ai_budget_fixture.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import router, { mount } from '../src/routes/admin_workflow_runs.ts';
import {
  STARTUP_ASSESSMENT_SKILLS, planRun, startupAssessment,
  type AgentFact, type SkillFact, type StartupNode, type ValidationContext,
} from '../src/services/agents/skillWorkflow.ts';
import { admitRun, publishDraft, readVersion, saveDraft } from '../src/services/agents/skillWorkflowStore.ts';
import { RUNS_PAGE } from '../src/services/agents/workflowRunReads.ts';

const sql = (f: string) => readFileSync(new URL(`../sql/${f}`, import.meta.url), 'utf8');
const STORE = readdirSync(new URL('../sql/migrations/', import.meta.url)).find((f) => f.endsWith('_skill_workflow_store.sql'))!;
const BASELINE = sql('schema_baseline.sql');
const SUPER = 1, HQ_ADMIN = 2, FOUNDER = 3;
const COMPANY = 41, PROJECT = 7;
const hex = (c: string) => c.repeat(32);
const UIDS: Record<StartupNode, string> = { market_research: hex('1'), financial_analysis: hex('2'), product_assessment: hex('3'), legal_compliance_review: hex('4') };
const WF = hex('a');
const HQ = { scope: 'hq', company_id: null } as const;

function ctx(project: number | null = PROJECT): ValidationContext {
  const nodes = Object.keys(UIDS) as StartupNode[];
  const skills: Record<string, SkillFact> = Object.fromEntries(nodes.map((n) => {
    const s = STARTUP_ASSESSMENT_SKILLS[n];
    return [UIDS[n], { uid: UIDS[n], slug: s.slug, scope: 'hq', company_id: null, status: 'published', readable: true,
      versions: [{ version: 1, published: true, suspended: false, roles: [s.role_key], tools: [...s.tools], output_kind: 'brief', content_hash: `h-${n}`, qualified: true }] }];
  }));
  const agents: Record<string, AgentFact> = Object.fromEntries(nodes.map((n) => {
    const s = STARTUP_ASSESSMENT_SKILLS[n];
    return [s.role_key, { uid: `agent-${n}`, role_key: s.role_key, company_id: COMPANY, status: 'active', grants: [...s.tools], pins: { [UIDS[n]]: 1 }, model: 'm' }];
  }));
  return { scope: { company_id: COMPANY, project_id: project }, skills, agents };
}

async function world() {
  const { DB, db } = makeD1(['users', 'company_profiles', 'user_company_links', 'projects', 'activity_logs'].map((t) => stripForeignKeys(tableFromBaseline(BASELINE, t))).join('\n')
    + AI_LOG_SCHEMA + sql('migrations/506_ai_rail_proposals.sql'));
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(sql('migrations/199_super_admin.sql'));
  db.exec(sql('migrations/712_team_agents.sql'));
  db.exec(sql('migrations/202611021724_team_agents_persona.sql'));
  db.exec(sql('migrations/759_agent_skills.sql'));
  db.exec(sql('migrations/727_scope_goals_and_tasks.sql'));
  db.exec(sql('migrations/728_agent_engine.sql'));
  db.exec(sql(`migrations/${STORE}`));
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, subscription_tier, subscription_status) VALUES (?, ?, ?, ?, ?, 'growth', 'active')");
  user.run(SUPER, 'u-super', 'super@example.test', 'Sue Super', 'admin');
  user.run(HQ_ADMIN, 'u-admin', 'admin@example.test', 'Hal Admin', 'admin');
  user.run(FOUNDER, 'u-founder', 'founder@example.test', 'Fay Founder', 'founder');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (${COMPANY}, 'co-41', 'Acme Kelp')`);
  db.exec(`INSERT INTO projects (id, uid, name, company_id) VALUES (${PROJECT}, 'pr-7', 'Kelp pilot', ${COMPANY})`);
  for (const n of Object.keys(UIDS) as StartupNode[]) {
    db.prepare(`INSERT INTO agent_skills (uid, scope, slug, name, purpose, steps_json, allowed_tools_json, output_kind, status, current_version, created_by)
      VALUES (?, 'hq', ?, ?, 'A made-up purpose.', '["Read"]', '[]', 'brief', 'published', 1, ${SUPER})`).run(UIDS[n], STARTUP_ASSESSMENT_SKILLS[n].slug, `Skill ${n}`);
  }
  db.prepare(`INSERT INTO team_agents (uid, scope_kind, company_id, role_key, first_name, last_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by)
    VALUES ('agent-financial_analysis', 'company', ${COMPANY}, 'cfo', 'Fin', 'Helper', 'm', ${SUPER}, 1000000, ${SUPER})`).run();
  const env: any = { DB, JWT_SECRET: 'd4535-p3-fixture-only-secret', ENVIRONMENT: 'development' };
  assert.deepEqual(await saveDraft(env, SUPER, HQ, startupAssessment(UIDS, { uid: WF })), { ok: true, uid: WF, created: true });
  assert.ok((await publishDraft(env, SUPER, HQ, WF, ctx())).ok);
  const def = (await readVersion(env, HQ, WF, 1))!.definition;
  const admit = async (key: string, scope: any) => {
    const p = await planRun(def, ctx(scope.kind === 'project' ? scope.project_id : null), key);
    assert.ok(p.ok, JSON.stringify(p));
    const r = await admitRun(env, SUPER, HQ, scope, (p as any).plan);
    assert.ok(r.ok, JSON.stringify(r));
    return { uid: (r as any).run.uid as string, id: Number(db.prepare('SELECT id FROM agent_skill_workflow_runs WHERE uid = ?').get((r as any).run.uid)!.id) };
  };
  return { db, env, admit };
}

function app() {
  const a = new Hono<any>();
  a.onError((err: any, c: any) => {
    const status = AUTH_ERROR_STATUSES[err?.message as keyof typeof AUTH_ERROR_STATUSES];
    if (status) return c.json({ error: err.message }, status);
    throw err;
  });
  a.route(mount.path, router);
  return a;
}
async function call(env: any, who: number, path = '', method = 'GET') {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const r = await app().request(`/api/admin/ai-agents/workflow-runs${path}`, { method, headers: { Authorization: `Bearer ${jwt}` } }, env);
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: r.status, body, text };
}

/** Node rows and attempts as the execution slice would write them (no route here writes either). */
function execute(db: any, runId: number) {
  const task = (title: string) => Number(db.prepare(`INSERT INTO scope_tasks (uid, scope_kind, company_id, title) VALUES (?, 'company', ${COMPANY}, ?)`).run(`t-${runId}-${title}`, title).lastInsertRowid);
  const node = db.prepare('INSERT INTO agent_skill_workflow_run_nodes (run_id, node_key, task_id, state, reason) VALUES (?, ?, ?, ?, ?)');
  const tMr = task('mr'), tFa = task('fa');
  node.run(runId, 'market_research', tMr, 'succeeded', null);
  node.run(runId, 'financial_analysis', tFa, 'failed', 'read_unavailable');
  db.prepare(`INSERT INTO ai_usage_logs (id, user_id, task, model, charged_microusd, created_at) VALUES (900, ${SUPER}, 'agent_run', 'model-a', 410000, '2026-11-27 09:15:41')`).run();
  const att = db.prepare(`INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, refusal, usage_log_id, started_at, ended_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)`);
  att.run(`run-${runId}-mr-1`, tMr, 1, 'done', null, 900, '2026-11-27 09:12:08', '2026-11-27 09:15:41');
  att.run(`run-${runId}-fa-1`, tFa, 1, 'failed', 'read_unavailable', null, '2026-11-27 09:12:08', '2026-11-27 09:12:40');
  att.run(`run-${runId}-fa-2`, tFa, 2, 'failed', 'read_unavailable', null, '2026-11-27 09:13:02', '2026-11-27 09:13:29');
}

test('only a Super Admin reads workflow runs; an HQ admin and a founder are refused before any read', async () => {
  const w = await world();
  for (const who of [HQ_ADMIN, FOUNDER]) {
    assert.equal((await call(w.env, who)).status, 403);
    assert.equal((await call(w.env, who, `/${hex('f')}`)).status, 403);
  }
  // Mutation checked: drop requireSuperAdmin from either route → 200 here.
  const ok = await call(w.env, SUPER);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { runs: [], next_cursor: null }, 'no run is an empty list, not an error');
});

test('the list is newest first across scopes, counts stored states and names no email', async () => {
  const w = await world();
  const a = await w.admit('request-0001', { kind: 'company', company_id: COMPANY });
  const b = await w.admit('request-0002', { kind: 'project', project_id: PROJECT });
  execute(w.db, a.id);
  const { body } = await call(w.env, SUPER);
  assert.deepEqual(body.runs.map((r: any) => r.uid), [b.uid, a.uid]);
  const [pr, co] = body.runs;
  assert.deepEqual(pr.scope, { kind: 'project', company_name: 'Acme Kelp', project_name: 'Kelp pilot' });
  assert.deepEqual(co.scope, { kind: 'company', company_name: 'Acme Kelp', project_name: null });
  assert.deepEqual(co.workflow, { slug: 'startup-assessment', name: 'Startup Assessment', version: 1 });
  assert.deepEqual(co.started_by, { uid: 'u-super', name: 'Sue Super' });
  // Mutation checked: counting a planned node with no row as pending → not_started 0 here.
  assert.equal(co.nodes.not_started, 2);
  assert.equal(co.nodes.succeeded, 1);
  assert.equal(co.nodes.failed, 1);
  assert.equal(pr.nodes.not_started, 4);
  assert.doesNotMatch(JSON.stringify(body), /@example\.test/);
});

test('the list pages by cursor and refuses a cursor it did not give', async () => {
  const w = await world();
  for (let i = 0; i < RUNS_PAGE + 2; i++) await w.admit(`request-${String(i).padStart(4, '0')}`, { kind: 'company', company_id: COMPANY });
  const first = await call(w.env, SUPER);
  assert.equal(first.body.runs.length, RUNS_PAGE);
  assert.ok(first.body.next_cursor);
  const second = await call(w.env, SUPER, `?cursor=${first.body.next_cursor}`);
  assert.equal(second.body.runs.length, 2);
  assert.equal(second.body.next_cursor, null);
  assert.equal(new Set([...first.body.runs, ...second.body.runs].map((r: any) => r.uid)).size, RUNS_PAGE + 2);
  assert.equal((await call(w.env, SUPER, '?cursor=abc')).status, 400);
});

test('an attempt is started only when its start was recorded; one admitted and not yet run has no start', async () => {
  const w = await world();
  const a = await w.admit('request-0003', { kind: 'company', company_id: COMPANY });
  execute(w.db, a.id);
  const t = Number(w.db.prepare(`INSERT INTO scope_tasks (uid, scope_kind, company_id, title) VALUES ('t-pa', 'company', ${COMPANY}, 'pa')`).run().lastInsertRowid);
  w.db.prepare("INSERT INTO agent_skill_workflow_run_nodes (run_id, node_key, task_id, state, reason) VALUES (?, 'product_assessment', ?, 'running', NULL)").run(a.id, t);
  w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, created_at) VALUES ('run-pa-1', 1, ?, 1, 'admitted', '2026-11-27 09:20:00')").run(t);
  const { body } = await call(w.env, SUPER, `/${a.uid}`);
  const by = Object.fromEntries(body.nodes.map((n: any) => [n.key, n]));
  // Mutation checked: serve `started_at: a.started_at ?? a.created_at` again → '2026-11-27 09:20:00' here.
  assert.deepEqual(by.product_assessment.attempts.map((x: any) => [x.status, x.admitted_at, x.started_at, x.ended_at]),
    [['admitted', '2026-11-27 09:20:00', null, null]]);
  // A recorded start is served as recorded, with the admission time beside it.
  const mr = by.market_research.attempts[0];
  assert.equal(mr.started_at, '2026-11-27 09:12:08');
  assert.equal(typeof mr.admitted_at, 'string');
});

test('the detail reads the plan, the node rows and their attempts; no row is not started and says why', async () => {
  const w = await world();
  const a = await w.admit('request-0001', { kind: 'company', company_id: COMPANY });
  execute(w.db, a.id);
  const { status, body } = await call(w.env, SUPER, `/${a.uid}`);
  assert.equal(status, 200);
  assert.equal(body.run.workflow.slug, 'startup-assessment');
  assert.equal(body.run.workflow.definition_hash.length, 64);
  assert.ok(body.budget.max_total_cost_cents > 0, 'the plan’s ceiling');
  assert.equal(body.cost_totals, null, 'totals wait on #4536');
  assert.deepEqual(body.levels.flat().sort(), Object.keys(UIDS).sort());
  const by = Object.fromEntries(body.nodes.map((n: any) => [n.key, n]));
  const mr = by.market_research;
  assert.equal(mr.state, 'succeeded');
  assert.equal(mr.skill.slug, 'market-entry-brief');
  assert.equal(mr.skill.version, 1);
  assert.deepEqual(mr.attempts.map((x: any) => [x.attempt, x.status, x.model, x.charged_microusd]), [[1, 'done', 'model-a', 410000]]);
  const fa = by.financial_analysis;
  assert.equal(fa.state, 'failed');
  assert.equal(fa.reason, 'read_unavailable');
  assert.equal(fa.agent.name, 'Fin Helper');
  assert.equal(fa.policy.attempts_allowed, 2);
  // Mutation checked: COALESCE the charge to 0 → 0 here; an attempt with no usage row has no model and no charge.
  assert.deepEqual(fa.attempts.map((x: any) => [x.attempt, x.refusal, x.model, x.charged_microusd]), [[1, 'read_unavailable', null, null], [2, 'read_unavailable', null, null]]);
  // Product assessment depends on market research (succeeded), so it may run; legal review has no row either.
  assert.equal(by.product_assessment.state, 'not_started');
  assert.deepEqual(by.product_assessment.attempts, []);
  assert.equal(by.product_assessment.output, null);
  assert.equal(by.legal_compliance_review.readiness.status, 'runnable');
  assert.equal(body.brief.assembled, false);
  assert.ok(body.brief.sections.length >= 4);
  assert.ok(body.brief.notice.startsWith('A proposal for human review'));
  assert.doesNotMatch(JSON.stringify(body), /@example\.test/);
});

test('after a cancel request nothing not yet started may run; a recorded brief reads as assembled', async () => {
  const w = await world();
  const a = await w.admit('request-0001', { kind: 'company', company_id: COMPANY });
  execute(w.db, a.id);
  w.db.prepare("UPDATE agent_skill_workflow_runs SET status = 'running', cancel_requested_at = '2026-11-27 09:20:00', brief_proposal_uid = 'prop-1' WHERE id = ?").run(a.id);
  const { body } = await call(w.env, SUPER, `/${a.uid}`);
  assert.equal(body.run.cancel_requested_at, '2026-11-27 09:20:00');
  const pa = body.nodes.find((n: any) => n.key === 'product_assessment');
  // Mutation checked: not passing `cancelled` to readiness() → runnable here.
  assert.deepEqual(pa.readiness, { key: 'product_assessment', status: 'unrunnable', reason: 'run_cancelled' });
  assert.deepEqual([body.brief.assembled, body.brief.proposal_uid], [true, 'prop-1']);
});

test('a uid that is not a run is 404, and no write route exists', async () => {
  const w = await world();
  const a = await w.admit('request-0001', { kind: 'company', company_id: COMPANY });
  assert.equal((await call(w.env, SUPER, `/${hex('f')}`)).status, 404);
  assert.equal((await call(w.env, SUPER, '/not-a-uid')).status, 404);
  for (const [method, path] of [['POST', ''], ['POST', `/${a.uid}/cancel`], ['POST', `/${a.uid}`], ['DELETE', `/${a.uid}`], ['PUT', `/${a.uid}`]]) {
    assert.equal((await call(w.env, SUPER, path, method)).status, 404, `${method} ${path}`);
  }
  assert.equal(w.db.prepare('SELECT status FROM agent_skill_workflow_runs WHERE uid = ?').get(a.uid)!.status, 'admitted');
});
