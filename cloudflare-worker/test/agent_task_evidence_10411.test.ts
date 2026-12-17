/**
 * #10411 part 1 (D10411) — one task's evidence, grouped under its parent task by recorded links only.
 *
 *  · attempts, guard rows, an account fallback and a retry under one parent; the retry is not a second request;
 *  · a usage row with no recorded parent is unattributed, never dropped and never placed by time;
 *  · links that name two tasks leave the row unattributed;
 *  · attributed + unattributed equals the rows read, for every kind, and every row is in exactly one place;
 *  · a row of another scope, of no agent, or of an HQ skill evaluation is refused: never merged;
 *  · the identity map's columns exist on the migrated schema (the rows are read back through them), and the
 *    `run` event's `accounts_tried` field is what `agentRun.ts` writes;
 *  · the D4536 skill analytics path does not import this file.
 *
 * Every row is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_task_evidence_10411.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT, COMPANY, PROJECT, SPONSOR, world } from './_agent_engine_fixture.ts';
import {
  ACCOUNTS_TRIED_FIELD, EVIDENCE_KINDS, EVIDENCE_LINKS, TaskEvidenceScopeError, groupTaskEvidence,
  type EvidenceInput, type TaskEvidenceResult,
} from '../src/services/agents/taskEvidence.ts';

test.after(() => removeMigratedDatabases());

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const SCOPE = { kind: 'project' as const, id: PROJECT };
const agentRow = (id: number, project = PROJECT) => ({ id, scope_kind: 'project', company_id: null, project_id: project });
const taskRow = (id: number) => ({ id, uid: `t${id}`, scope_kind: 'project', company_id: null, project_id: PROJECT });
const run = (id: number, task: number | null, attempt: number, o: Partial<EvidenceInput['runs'][number]> = {}) =>
  ({ id, uid: `r${id}`, agent_id: AGENT, task_id: task, attempt, status: 'done', refusal: null, usage_log_id: null, proposal_uid: null, ...o });
const usage = (id: number, guard_for: number | null = null) => ({ id, agent_id: AGENT, guard_for });
const event = (id: number, kind: string, o: Partial<EvidenceInput['events'][number]> = {}) =>
  ({ id, agent_id: AGENT, kind, usage_log_id: null, proposal_uid: null, detail_json: null, ...o });
const proposal = (id: number, o: Partial<EvidenceInput['proposals'][number]> = {}) =>
  ({ id, uid: `p${id}`, agent_id: AGENT, task_id: null, run_key: null, usage_log_id: null, status: 'proposed', decided_at: null, decided_by_user_id: null, ...o });

/** One task, three attempts: a refusal with no usage, a failure with an earlier account, a retry that proposed. */
function story(): EvidenceInput {
  return {
    scope: SCOPE,
    agents: [agentRow(AGENT)],
    tasks: [taskRow(300), taskRow(301)],
    runs: [
      run(1, 300, 1, { status: 'refused', refusal: 'daily_limit' }),
      run(2, 300, 2, { status: 'failed', usage_log_id: 11 }),
      run(3, 300, 3, { usage_log_id: 12, proposal_uid: 'p40' }),
      run(4, 999, 1), // a task this read does not hold
    ],
    usage: [
      usage(10),        // the earlier account's attempt: nothing records which run it was
      usage(11), usage(12), usage(13, 12), usage(14, 12),
      usage(15),        // made the same second as run 3, linked to nothing
      usage(16, 10),    // a guard row of the unattributed attempt
      usage(17, 99),    // a guard row whose parent was not read
    ],
    events: [
      event(20, 'run', { usage_log_id: 12, proposal_uid: 'p40', detail_json: JSON.stringify({ [ACCOUNTS_TRIED_FIELD]: 2 }) }),
      event(21, 'refused', { detail_json: JSON.stringify({ code: 'daily_limit' }) }), // carries no run, usage or proposal
      event(22, 'proposal_accepted', { proposal_uid: 'p40' }),
    ],
    proposals: [
      proposal(40, { task_id: 300, run_key: 'agent:r3', usage_log_id: 12, status: 'accepted', decided_at: '2030-03-10 12:00:00', decided_by_user_id: SPONSOR }),
      proposal(41, { task_id: 301, run_key: 'agent:r3' }), // its links name two tasks
      proposal(42),
    ],
  };
}

/** Every row read is in exactly one place: a parent or the unattributed list. */
function placedOnce(input: EvidenceInput, r: TaskEvidenceResult) {
  const where = new Map<string, number>();
  const put = (k: string) => where.set(k, (where.get(k) ?? 0) + 1);
  for (const g of r.parents) {
    g.attempts.forEach((a) => put(`run:${input.runs.find((x) => x.uid === a.uid)!.id}`));
    g.usage.forEach((id) => put(`usage:${id}`)); g.guards.forEach((id) => put(`guard:${id}`)); g.events.forEach((id) => put(`event:${id}`));
    [g.proposal?.uid, ...g.other_proposals].filter(Boolean).forEach((uid) => put(`proposal:${input.proposals.find((x) => x.uid === uid)!.id}`));
  }
  for (const u of r.unattributed) put(`${u.kind}:${u.id}`);
  const all = [
    ...input.runs.map((x) => `run:${x.id}`), ...input.usage.map((x) => `${x.guard_for == null ? 'usage' : 'guard'}:${x.id}`),
    ...input.events.map((x) => `event:${x.id}`), ...input.proposals.map((x) => `proposal:${x.id}`),
  ];
  assert.deepEqual([...where.keys()].sort(), [...all].sort(), 'every row is placed, none invented');
  assert.ok([...where.values()].every((n) => n === 1), 'no row is placed twice');
  for (const k of EVIDENCE_KINDS) assert.equal(r.counts[k].attributed + r.counts[k].unattributed, r.counts[k].read, `${k}: attributed + unattributed = read`);
}

test('one parent: attempts, guards, an account fallback and a retry; the retry is not a second request', () => {
  // Mutation checked: counting each attempt as a request (requests = attempts.length) → requests 3, and this fails.
  const input = story();
  const r = groupTaskEvidence(input);
  const t = r.parents.find((g) => g.task.id === 300)!;
  assert.deepEqual(t.attempts.map((a) => [a.uid, a.attempt, a.status]), [['r1', 1, 'refused'], ['r2', 2, 'failed'], ['r3', 3, 'done']]);
  assert.deepEqual([t.requests, t.retries, t.account_fallbacks], [1, 2, 1]);
  assert.deepEqual([t.usage, t.guards, t.events], [[11, 12], [13, 14], [20, 22]]);
  assert.deepEqual([t.proposal, t.decision], [{ uid: 'p40', status: 'accepted' }, { status: 'accepted', decided_at: '2030-03-10 12:00:00', decided_by_user_id: SPONSOR }]);
  assert.deepEqual(r.parents.find((g) => g.task.id === 301)!.attempts, [], 'a task with nothing yet keeps its row');
  placedOnce(input, r);
});

test('no recorded link: unattributed with why, never dropped, never guessed', () => {
  // Mutation checked: skipping `miss` for a usage row with no link → it disappears and placedOnce fails;
  // settling disagreeing links by the first one → p41 lands under task 301.
  const input = story();
  const r = groupTaskEvidence(input);
  const why = Object.fromEntries(r.unattributed.map((u) => [`${u.kind}:${u.id}`, u.why]));
  assert.deepEqual(why, {
    'run:4': 'no_link', 'usage:10': 'no_link', 'usage:15': 'no_link', 'guard:16': 'parent_unattributed', 'guard:17': 'no_link',
    'event:21': 'no_link', 'proposal:41': 'links_disagree', 'proposal:42': 'no_link',
  });
  assert.deepEqual(r.counts, {
    run: { read: 4, attributed: 3, unattributed: 1 },
    usage: { read: 4, attributed: 2, unattributed: 2 },
    guard: { read: 4, attributed: 2, unattributed: 2 },
    event: { read: 3, attributed: 2, unattributed: 1 },
    proposal: { read: 3, attributed: 1, unattributed: 2 },
  });
  assert.doesNotMatch(src('services/agents/taskEvidence.ts').replace(/\/\*[\s\S]*?\*\//g, ''), /created_at|Date\.|getTime/, 'nothing is placed by time');
});

test('one owner per result: another scope, no agent, or an HQ evaluation is refused, never merged', () => {
  // Mutation checked: dropping the owner check on usage rows → the HQ row is grouped as unattributed and nothing throws.
  const refuse = (mut: (i: EvidenceInput) => void, kind: string) => {
    const input = story(); mut(input);
    assert.throws(() => groupTaskEvidence(input), (e: unknown) => e instanceof TaskEvidenceScopeError && e.kind === kind);
  };
  refuse((i) => { i.agents.push(agentRow(51, 8)); }, 'agent');
  refuse((i) => { i.tasks.push({ ...taskRow(302), scope_kind: 'company', company_id: COMPANY, project_id: null }); }, 'task');
  refuse((i) => { i.usage.push({ id: 18, agent_id: null, guard_for: null }); }, 'usage');
  refuse((i) => { i.runs.push(run(5, 300, 4, { agent_id: 51 })); }, 'run');
  refuse((i) => { i.evalResults = [{ id: 1, usage_log_id: 11 }]; }, 'usage');
  refuse((i) => { i.events.push(event(23, 'run', { agent_id: 51 })); }, 'event');
  refuse((i) => { i.proposals.push(proposal(43, { agent_id: null })); }, 'proposal');
});

test('the identity map exists on main: rows written through the migrations, read back through EVIDENCE_LINKS', async () => {
  // A link the map names that is not a column fails the SELECT; the same story read back groups the same way.
  const w = world();
  try {
    w.agent(AGENT); w.task(300, AGENT); w.task(301, AGENT);
    const at = '2030-03-10 10:00:00';
    const log = (guard: number | null) => Number(w.db.prepare(`INSERT INTO ai_usage_logs (user_id, task, model, est_cost_usd, created_at, charged_microusd, agent_id, guard_for)
      VALUES (?, 'agent', 'm', 0, ?, 1, ?, ?)`).run(SPONSOR, at, AGENT, guard).lastInsertRowid);
    const earlier = log(null); const failed = log(null); const kept = log(null); log(kept); log(kept); const stray = log(null);
    const runIns = w.db.prepare(`INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, usage_log_id, proposal_uid, refusal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    runIns.run('r1', AGENT, 300, 1, 'refused', null, null, 'daily_limit', at);
    runIns.run('r2', AGENT, 300, 2, 'failed', failed, null, null, at);
    runIns.run('r3', AGENT, 300, 3, 'done', kept, 'p40', null, at);
    w.db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, status, decided_at, created_at, agent_id, task_id, run_key, usage_log_id, decided_by_user_id)
      VALUES ('p40', ?, 'Founder · Build', 'draft:build/plan', 'draft', '{}', 'accepted', ?, ?, ?, 300, 'agent:r3', ?, ?)`).run(SPONSOR, at, at, AGENT, kept, SPONSOR);
    const ev = w.db.prepare(`INSERT INTO team_agent_events (agent_id, actor_user_id, kind, usage_log_id, proposal_uid, detail_json) VALUES (?, ?, ?, ?, ?, ?)`);
    ev.run(AGENT, SPONSOR, 'run', kept, 'p40', JSON.stringify({ [ACCOUNTS_TRIED_FIELD]: 2 }));
    ev.run(AGENT, SPONSOR, 'refused', null, null, JSON.stringify({ code: 'daily_limit' }));
    const read = (table: keyof typeof EVIDENCE_LINKS) => w.db.prepare(`SELECT ${EVIDENCE_LINKS[table].join(', ')} FROM ${table} ORDER BY id`).all() as any[];
    const r = groupTaskEvidence({
      scope: SCOPE, agents: read('team_agents'), tasks: read('scope_tasks'), runs: read('agent_task_runs'), usage: read('ai_usage_logs'),
      events: read('team_agent_events'), proposals: read('ai_rail_proposals'), evalResults: read('agent_skill_eval_results'),
    });
    const t = r.parents.find((g) => g.task.id === 300)!;
    assert.deepEqual([t.attempts.length, t.requests, t.retries, t.account_fallbacks, t.usage, t.guards.length, t.decision?.status], [3, 1, 2, 1, [failed, kept], 2, 'accepted']);
    assert.deepEqual(r.unattributed.filter((u) => u.kind === 'usage').map((u) => u.id), [earlier, stray], 'same second as a run, still unattributed');
    for (const k of EVIDENCE_KINDS) assert.equal(r.counts[k].attributed + r.counts[k].unattributed, r.counts[k].read);
  } finally { w.close(); }
  // The event fields: what the run path writes.
  const runPath = src('services/agents/agentRun.ts');
  assert.match(runPath, new RegExp(`${ACCOUNTS_TRIED_FIELD}: r\\.attempts\\.length`), 'the run event records accounts_tried');
  assert.match(src('services/agents/teams.ts'), /INSERT INTO team_agent_events \(agent_id, actor_user_id, kind, usage_log_id, proposal_uid, detail_json\)/);
});

test('the D4536 boundary: the skill analytics path does not import the task evidence read', () => {
  for (const f of ['services/agents/skillCoverage.ts', 'services/agents/skillExecutions.ts', 'routes/admin_hq_skills.ts', 'routes/team_skill_analytics.ts']) {
    assert.doesNotMatch(src(f), /taskEvidence/, `${f} imports taskEvidence`);
  }
  assert.doesNotMatch(src('services/agents/taskEvidence.ts').replace(/\/\*[\s\S]*?\*\//g, ''), /^import /m, 'a pure function: no imports, no queries');
});
