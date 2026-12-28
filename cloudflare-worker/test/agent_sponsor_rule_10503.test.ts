/** D10503 (#10503): one sponsor rule at admission, the engine's preflight and compute authorization. All data synthetic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeWorld } from './_compute_world_4557.ts';
import { AGENT, COMPANY, MEMBER, PROJECT, SPONSOR, fakeAgentRun, loopDeps } from './_agent_engine_fixture.ts';
import { authorizeCompute, cancelComputeRun, createComputeRequest, dispatchCompute, readyComputeRequest, uploadComputeInput } from '../src/services/agents/computeBridge.ts';
import { computeTarget } from '../src/services/agents/computeHost.ts';
import { context, load, runStep, runTaskLoop } from '../src/agents/loop.ts';
import { agentRun } from '../src/services/agents/agentRun.ts';
import { sponsorRefusal } from '../src/services/agents/sponsor.ts';
import { READERS } from '../src/services/agents/reads.ts';
import { canRead, loadScope, maySponsor, scopeOfAgent } from '../src/services/agents/teams.ts';
import { removeMigratedDatabases } from './_storage_schema.ts';

test.after(() => removeMigratedDatabases());
type W = Awaited<ReturnType<typeof computeWorld>>;
const COMPANY_AGENT = 51;
const noModel = async () => { throw Error('compute_must_not_fall_back_to_generation'); };

/** Each scope with its agent, and the change that takes the manage right and leaves the read right. */
const SCOPES = {
  company: {
    agent: COMPANY_AGENT, task: 301, scope: { kind: 'company' as const, id: COMPANY },
    // An editor's seat becomes a plain member's: the seat stays.
    demote: (w: W) => w.db.prepare("UPDATE user_company_links SET role_in_company = 'Member' WHERE company_id = ? AND user_id = ?").run(COMPANY, SPONSOR),
  },
  project: {
    agent: AGENT, task: 201, scope: { kind: 'project' as const, id: PROJECT },
    // An owner transfer (routes/project_lifecycle.ts): the previous owner is left a co-founder seat.
    demote: (w: W) => {
      w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(PROJECT, SPONSOR);
      w.db.prepare("INSERT OR IGNORE INTO founders (id, uid, name, email) VALUES (101, 'f-101', 'Max Member', 'member@example.test')").run();
      w.db.prepare('UPDATE projects SET founder_id = 101 WHERE id = ?').run(PROJECT);
    },
  },
};
type Place = (typeof SCOPES)[keyof typeof SCOPES];

async function teamWorld() {
  const w = await computeWorld();
  w.db.prepare("INSERT INTO user_company_links (uid, user_id, company_id, role_in_company, is_primary_admin) VALUES ('link-sponsor', ?, ?, 'Admin', 0)").run(SPONSOR, COMPANY);
  w.agent(COMPANY_AGENT, 'ceo', { scope: 'company' });
  w.task(301, COMPANY_AGENT, { scope: 'company' });
  return w;
}
const user = (w: W, id = SPONSOR) => w.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
const agentRow = (w: W, id: number) => w.db.prepare('SELECT * FROM team_agents WHERE id = ?').get(id) as any;
const count = (w: W, table: string) => (w.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
const code = (r: any) => (r.ok ? 'ok' : r.code);

async function admitted(w: W, p: Place) {
  const a = await w.runtime.admit(p.scope, { agentId: p.agent, taskId: p.task, by: SPONSOR, source: 'person' });
  assert.ok(a.ok, JSON.stringify(a));
  return a.run.uid as string;
}
async function requested(w: W, p: Place) {
  const request = await createComputeRequest(w.env, w.user(), p.task, { workload: 'python', operation: 'sum', inputs: [{ name: 'values.json', bytes: 7 }] });
  await uploadComputeInput(w.env, w.user(), request.uid, 'values.json', new Request('https://synthetic/upload', { method: 'PUT', body: '[1,2,3]' }));
  await readyComputeRequest(w.env, w.user(), request.uid);
  const runUid = await admitted(w, p);
  await w.runtime.startRun(p.scope, runUid);
  return runUid;
}
async function dispatched(w: W, p: Place) {
  const runUid = await requested(w, p);
  await load(loopDeps(w, noModel), runUid);
  await dispatchCompute(w.env, runUid);
  const job = w.db.prepare('SELECT * FROM agent_compute_jobs WHERE run_uid = ?').get(runUid) as any;
  const meta = w.db.prepare('SELECT * FROM agent_compute_executions WHERE job_uid = ?').get(job.uid) as any;
  const admission = { job_uid: job.uid, spec: JSON.parse(meta.spec_json), sponsor: JSON.parse(meta.sponsor_json) };
  const { security } = w.hosts.get(job.uid)!;
  assert.deepEqual(await security.register(admission.spec, admission.sponsor), { ok: true, value: true });
  return { runUid, job, admission, security };
}
/** The compute host, with its calls listed. */
function hostCalls(w: W) {
  const calls: string[] = [], real = w.env.AGENT_COMPUTE_HOST;
  w.env.AGENT_COMPUTE_HOST = { fetch: (r: Request) => { calls.push(new URL(r.url).pathname); return real.fetch(r); } };
  return calls;
}
function countedReads() {
  const seen: string[] = [];
  const readers = Object.fromEntries(Object.entries(READERS).map(([k, fn]) => [k, (...a: any[]) => { seen.push(k); return (fn as any)(...a); }])) as typeof READERS;
  return { seen, readers };
}

for (const [name, place] of Object.entries(SCOPES)) {
  test(`${name}: a sponsor who can still read but no longer manage is refused at the preflight, before a read or a run`, async () => {
    const w = await teamWorld();
    try {
      const uid = await admitted(w, place), reads = countedReads(), run = fakeAgentRun(w as any);
      const d = loopDeps(w as any, run.fn, reads.readers);
      assert.ok((await load(d, uid)).go);
      place.demote(w);
      const scope = (await scopeOfAgent(w.env, agentRow(w, place.agent)))!;
      assert.equal(await canRead(w.env, scope, user(w)), true, 'the seat still reads, so the read rule would pass');
      assert.deepEqual(await context(d, uid), { go: false, status: 'refused', refusal: 'sponsor_lost_access' });
      assert.deepEqual(reads.seen, []);
      assert.equal(run.state.calls, 0);
      const a = agentRow(w, place.agent);
      assert.deepEqual([a.status, a.paused_reason], ['paused', 'sponsor_left']);
      const steps = JSON.parse((w.db.prepare('SELECT steps_json FROM agent_task_runs WHERE uid = ?').get(uid) as any).steps_json);
      assert.equal(steps.at(-1).summary, 'The sponsor can no longer manage this team.');
    } finally { w.close(); }
  });

  test(`${name}: the run step checks the same rule again`, async () => {
    const w = await teamWorld();
    try {
      const uid = await admitted(w, place), reads = countedReads(), run = fakeAgentRun(w as any);
      const d = loopDeps(w as any, run.fn, reads.readers);
      assert.ok((await load(d, uid)).go); assert.ok((await context(d, uid)).go);
      place.demote(w);
      assert.deepEqual(await runStep(d, uid), { go: false, status: 'refused', refusal: 'sponsor_lost_access' });
      assert.deepEqual([reads.seen.length, run.state.calls], [0, 0]);
    } finally { w.close(); }
  });

  test(`${name}: admission refuses that sponsor and pauses the agent`, async () => {
    const w = await teamWorld();
    try {
      place.demote(w);
      const r = await agentRun(w.env, { agent: agentRow(w, place.agent), module: 'product-roadmap', option: 'draft:build/plan', prompt: 'x', runUid: 'synthetic-run' } as any);
      assert.deepEqual([r.ok, (r as any).status, (r as any).code], [false, 403, 'sponsor_lost_access']);
      assert.equal(agentRow(w, place.agent).paused_reason, 'sponsor_left');
    } finally { w.close(); }
  });

  test(`${name}: compute authorization refuses that sponsor, an older grant is dead, and the run can still be cancelled`, async () => {
    const w = await teamWorld();
    try {
      const { runUid, job, admission, security } = await dispatched(w, place);
      assert.equal((await authorizeCompute(w.env, job.uid, admission)).allowed, true, 'control: allowed while they manage');
      const target = computeTarget(admission, 'executor.complete');
      const grant = await security.issue(target); assert.ok(grant.ok);
      place.demote(w);
      // The revision D10501 raises would refuse the old grant on its own. Put it back, so only the rule can refuse.
      w.db.prepare('DELETE FROM agent_authz_revisions WHERE member_id = ?').run(SPONSOR);
      const calls = hostCalls(w), charged = count(w, 'ai_usage_logs'), jobs = count(w, 'agent_compute_jobs');
      assert.equal((await authorizeCompute(w.env, job.uid, admission)).allowed, false);
      assert.equal(code(await security.redeem(grant.value.token, target)), 'sponsor_not_authorized');
      assert.equal(code(await security.issue(target)), 'sponsor_not_authorized');
      assert.deepEqual([calls, count(w, 'ai_usage_logs'), count(w, 'agent_compute_jobs')], [[], charged, jobs]);
      await cancelComputeRun(w.env, runUid);
      assert.deepEqual(calls, ['/cancel']);
      assert.equal((w.db.prepare('SELECT status FROM agent_compute_jobs WHERE uid = ?').get(job.uid) as any).status, 'cancelled');
      assert.equal((w.db.prepare('SELECT cleanup_required FROM agent_compute_executions WHERE job_uid = ?').get(job.uid) as any).cleanup_required, 0);
    } finally { w.close(); }
  });

  test(`${name}: control, a sponsor who still manages completes the same job`, async () => {
    const w = await teamWorld();
    try {
      const uid = await requested(w, place), saved = new Map<string, unknown>();
      const done = await runTaskLoop(uid, {
        async do<T>(step: string, _config: unknown, fn: () => Promise<T>) { if (!saved.has(step)) saved.set(step, await fn()); return saved.get(step) as T; },
        async waitForEvent<T>(_name: string, o: { type: string }) {
          if (o.type !== 'compute') throw Error('synthetic_no_human_decision');
          await w.runAlarms(); return { payload: { job_uid: 'metadata-only' } as T };
        },
      } as any, loopDeps(w as any, noModel));
      assert.equal((done as any).status, 'waiting_decision');
      assert.equal((w.db.prepare('SELECT status FROM agent_compute_jobs WHERE run_uid = ?').get(uid) as any).status, 'succeeded');
    } finally { w.close(); }
  });
}

test('a support session is never a sponsor, in either scope, whatever the member it acts as may do', async () => {
  const w = await teamWorld();
  try {
    const scopes = [(await loadScope(w.env, 'company', 'co-1'))!, (await scopeOfAgent(w.env, agentRow(w, AGENT)))!];
    for (const s of scopes) {
      assert.equal(await maySponsor(w.env, s, user(w)), true);
      const support = { ...user(w), support_session: true };
      assert.equal(await maySponsor(w.env, s, support), false, s.kind);
      assert.equal((await sponsorRefusal(w.env, s, support, async () => true))?.code, 'sponsor_cannot_manage');
      assert.equal(await maySponsor(w.env, s, null), false);
      assert.equal(await maySponsor(w.env, s, user(w, MEMBER)), false, 'nor is a person with no part in the team');
    }
  } finally { w.close(); }
});
