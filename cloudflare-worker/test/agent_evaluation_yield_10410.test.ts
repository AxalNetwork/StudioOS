/**
 * #10410 (D10410) — the board's unchanged acceptance, editing effort, task yield and reopened tasks, over a synthetic
 * 200-task cohort (`fixtures/agent_cohort_yield_10410.json`) on the migrated schema.
 *
 *  · each ratio is reproduced with its named denominator, beside today's `acceptance`, which does not change;
 *  · one task counts once; refused, failed, cancelled and expired tasks are in the yield's denominator; pending ones
 *    are not; a proposal with no recorded link is counted apart;
 *  · a task taken back from done is not an unchanged acceptance;
 *  · nothing is rated under 10; a missing payload is never zero effort; no proposal text is returned;
 *  · a late decision changes the next reading, and each reading says when it was taken.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_evaluation_yield_10410.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT, COMPANY, PROJECT, SPONSOR, hex, world, type World } from './_agent_engine_fixture.ts';
import { EFFORT_PAGE, MIN_DECISIONS, editingEffort, evaluateScope, sqlTime, yieldOf, type YieldCounts } from '../src/services/agents/evaluation.ts';
import { taskByUid, updateTask } from '../src/services/agents/tasks.ts';
import { updateWorkTask } from '../src/services/agents/workBoard.ts';

test.after(() => removeMigratedDatabases());

const NOW = new Date('2030-03-20T12:00:00Z');
const SCOPE = { kind: 'project' as const, id: PROJECT, name: 'Kestrel', founder_id: 100, company_id: 1 };
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/agent_cohort_yield_10410.json', import.meta.url), 'utf8'));
const X = FIXTURE.expected;
const MADE = '2030-03-05 09:00:00', DECIDED = '2030-03-06 09:00:00', LATER = '2030-03-07 09:00:00';
const BEFORE = '{"title":"PRIVATEWORD","text":"alpha beta gamma"}', AFTER = '{"title":"PRIVATEWORD","text":"alpha beta delta"}';

const COLUMN: Record<string, string> = { open: 'ready', blocked: 'ready', in_progress: 'in_progress', waiting_decision: 'in_review', done: 'done', cancelled: 'done' };
const setTask = (w: World, id: number, status = 'open', at = MADE) => w.db.prepare(
  'UPDATE scope_tasks SET status = ?, board_column = CASE WHEN board_column IS NULL THEN NULL ELSE ? END, created_at = ? WHERE id = ?').run(status, COLUMN[status], at, id);
let seq = 0; let lane = 0;
function run(w: World, agent: number, task: number, attempt: number, status: string, o: { refusal?: string | null; at?: string; context?: number } = {}) {
  const uid = `run-${task}-${attempt}`;
  w.db.prepare('INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, refusal, created_at, context_project_id, lane) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uid, agent, task, attempt, status, o.refusal ?? null, o.at ?? MADE, o.context ?? null, ['admitted', 'running'].includes(status) ? (lane = (lane + 1) % 50) : 0);
  return uid;
}
function proposal(w: World, agent: number, status: string, o: { task?: number | null; run?: string | null; decided?: string | null; at?: string; payload?: string } = {}) {
  seq += 1;
  const kept = ['accepted', 'edited', 'discarded'].includes(status);
  w.db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, decided_payload_json, status, decided_at, created_at, agent_id, task_id, run_key)
    VALUES (?, ?, 'Founder · Build', 'draft:build/plan', 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(`y-${seq}`, SPONSOR, o.payload ?? BEFORE, o.decided ?? null, status, kept ? DECIDED : null, o.at ?? MADE, agent, o.task ?? null, o.run ? `agent:${o.run}` : null);
  return `y-${seq}`;
}
const reopen = (w: World, task: number, at = LATER, d: object = { from: 'done', to: 'open' }) => w.db.prepare(
  "INSERT INTO scope_task_events (task_id, actor_user_id, kind, detail_json, created_at) VALUES (?, ?, 'status', ?, ?)").run(task, SPONSOR, JSON.stringify(d), at);
const board = async (w: World, now = NOW, hidden: number[] = []) => evaluateScope(w.env, SCOPE, 30, now, hidden);
const ceo = async (w: World, now = NOW, hidden: number[] = []) => (await board(w, now, hidden)).roles.find((r) => r.role_key === 'ceo')!;

/** The fixture's groups as rows. Odd tasks tie their proposals by `task_id`, even ones by `run_key`. */
function seed(w: World) {
  let id = 1000; let edits = 0;
  w.db.exec('BEGIN');
  for (const g of FIXTURE.groups) {
    for (let i = 0; i < g.n; i += 1) {
      id += 1;
      w.task(id, AGENT); setTask(w, id, g.task ?? 'open');
      const runs = g.attempts.map((s: string, k: number) => run(w, AGENT, id, k + 1, s, { refusal: g.refusal ?? null }));
      g.proposals.forEach((s: string, k: number) => {
        // One edited proposal has no decided payload.
        const decided = s === 'edited' ? ((edits += 1) === 1 ? null : AFTER) : null;
        proposal(w, AGENT, s, id % 2 ? { task: id, decided } : { run: runs[k], decided });
      });
      if (g.reopened) reopen(w, id);
    }
  }
  for (let i = 0; i < FIXTURE.unlinked_proposals; i += 1) proposal(w, AGENT, 'accepted');
  w.db.exec('COMMIT');
}

test('200 tasks: every ratio, each over its own named denominator', async () => {
  const w = world();
  try {
    w.agent(AGENT); w.agent(51, 'cto'); seed(w);
    const r = await ceo(w);
    assert.deepEqual([r.decided, r.acceptance], [X.decided, X.acceptance], 'acceptance keeps its meaning: an edit is an acceptance');
    assert.deepEqual(r.accepted_unchanged, { rate: X.accepted_unchanged, n: X.decided, of: 'decided_proposals' });
    assert.deepEqual(r.task_yield, { rate: X.task_yield, n: X.ended, of: 'ended_tasks', accepted: X.tasks_accepted, pending: X.pending });
    assert.deepEqual(r.reopened, { count: X.reopened, n: X.tasks });
    assert.deepEqual(r.editing_effort, { available: true, median: X.editing_effort, n: X.edits_measured, not_read: X.edits_not_read });
    assert.equal(r.unlinked_proposals, FIXTURE.unlinked_proposals);
    const b = await board(w);
    assert.ok(!JSON.stringify(b).includes('PRIVATEWORD'), 'no proposal text leaves the function');
    const cto = b.roles.find((x) => x.role_key === 'cto')!;
    assert.deepEqual([cto.task_yield, cto.accepted_unchanged.rate, cto.reopened], [{ rate: null, n: 0, of: 'ended_tasks', accepted: 0, pending: 0 }, null, { count: 0, n: 0 }]);
  } finally { w.close(); }
});

test('one task counts once, by a recorded link only; links that name two tasks place it in neither', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    w.task(200, AGENT); setTask(w, 200, 'done'); const r1 = run(w, AGENT, 200, 1, 'done'); const r2 = run(w, AGENT, 200, 2, 'done');
    proposal(w, AGENT, 'accepted', { task: 200, run: r1 }); proposal(w, AGENT, 'accepted', { run: r2 });
    w.task(201, AGENT); setTask(w, 201); run(w, AGENT, 201, 1, 'refused', { refusal: 'daily_limit' });
    const r3 = run(w, AGENT, 200, 3, 'done'); proposal(w, AGENT, 'accepted', { task: 201, run: r3 }); // names both
    proposal(w, AGENT, 'accepted', { run: 'run-that-is-not-there' });
    const r = await ceo(w);
    assert.deepEqual([r.task_yield.accepted, r.task_yield.n, r.task_yield.pending], [1, 2, 0]);
    assert.equal(r.unlinked_proposals, 2);
  } finally { w.close(); }
});

test('which tasks have ended: refused, failed, cancelled, expired and discarded; a live one is pending', async () => {
  const w = world();
  try {
    w.agent(AGENT); w.agent(51, 'cto');
    const t = (id: number, status = 'open', at = MADE) => { w.task(id, AGENT); setTask(w, id, status, at); };
    const one = async () => { const y = (await ceo(w)).task_yield; return [y.n, y.pending]; };
    const step = async (name: string, add: () => void, ended: number, pending: number) => {
      const [n, p] = await one(); add(); const [n2, p2] = await one();
      assert.deepEqual([n2 - n, p2 - p], [ended, pending], name);
    };
    for (const [i, s] of ['refused', 'failed', 'cancelled', 'halted', 'scope_moved', 'step_lost', 'done'].entries()) {
      await step(`last run ${s}`, () => { t(300 + i); run(w, AGENT, 300 + i, 1, s); }, 1, 0);
    }
    for (const [i, s] of ['admitted', 'running', 'waiting_decision'].entries()) {
      await step(`last run ${s}`, () => { t(320 + i, 'in_progress'); run(w, AGENT, 320 + i, 1, 'failed'); run(w, AGENT, 320 + i, 2, s); }, 0, 1);
    }
    await step('decision expired', () => { t(330, 'blocked'); run(w, AGENT, 330, 1, 'waiting_decision', { refusal: 'decision_expired' }); }, 1, 0);
    await step('never run', () => t(331), 0, 1);
    await step('never run, cancelled', () => t(332, 'cancelled'), 1, 0);
    await step('no run, its proposal discarded', () => { t(333); proposal(w, AGENT, 'discarded', { task: 333 }); }, 1, 0);
    await step('no run, its proposal still open', () => { t(334); proposal(w, AGENT, 'proposed', { task: 334 }); }, 0, 1);
    await step('made before the window', () => t(335, 'done', '2029-12-01 09:00:00'), 0, 0);
    await step('made before the window, run in it', () => { t(336, 'open', '2029-12-01 09:00:00'); run(w, AGENT, 336, 1, 'refused'); }, 1, 0);
    // Another role's work on the task is not this role's.
    await step('another role ran and proposed it', () => { t(337); run(w, 51, 337, 1, 'done'); proposal(w, 51, 'accepted', { task: 337 }); }, 0, 1);
    const cto = (await board(w)).roles.find((x) => x.role_key === 'cto')!;
    assert.deepEqual([cto.task_yield.accepted, cto.task_yield.n], [1, 1]);
  } finally { w.close(); }
});

test('reopened: what the two task writers record; a proposal accepted after the reopening stands', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    const user = { id: SPONSOR, role: 'founder', founder_id: 100 } as any;
    // The real writers: taking a task out of done records a status event from done.
    w.task(400, AGENT, { board: null }); setTask(w, 400, 'done');
    await updateTask(w.env, (await taskByUid(w.env, hex(400, 'c')))!, { status: 'open' }, SPONSOR);
    assert.equal((await ceo(w)).reopened.count, 1, 'tasks.ts');
    w.task(401, AGENT); setTask(w, 401, 'done'); w.db.exec("UPDATE scope_tasks SET close_reason = 'completed' WHERE id = 401");
    await updateWorkTask(w.env, (await taskByUid(w.env, hex(401, 'c'))) as any, { column: 'in_review' }, { user });
    assert.equal((await ceo(w)).reopened.count, 2, 'workBoard.ts');
    // Not a reopening: done to cancelled; blocked to open.
    w.task(402, AGENT); setTask(w, 402, 'cancelled'); reopen(w, 402, LATER, { from: 'done', to: 'cancelled' }); reopen(w, 402, LATER, { from: 'blocked', to: 'open' });
    assert.equal((await ceo(w)).reopened.count, 2);
    // Ten accepted; one task reopened after its decision, one before.
    for (let i = 0; i < 10; i += 1) { w.task(410 + i, AGENT); setTask(w, 410 + i, 'done'); proposal(w, AGENT, 'accepted', { task: 410 + i }); }
    reopen(w, 410, LATER); reopen(w, 411, '2030-03-05 10:00:00');
    const r = await ceo(w);
    assert.deepEqual([r.accepted_unchanged, r.acceptance, r.reopened.count], [{ rate: 0.9, n: 10, of: 'decided_proposals' }, 1, 4]);
  } finally { w.close(); }
});

test('the floor: under 10 nothing is rated, and the count still shows', () => {
  const c = (o: Partial<YieldCounts> = {}): YieldCounts => ({ decided: 9, unchanged: 9, edited: 2, unlinked: 0, efforts: [0.1, 0.3], effortNotRead: 0, tasks: { ended: 9, accepted: 9, pending: 3, reopened: 0 }, ...o });
  const under = yieldOf(c());
  assert.deepEqual(under.accepted_unchanged, { rate: null, n: 9, of: 'decided_proposals' });
  assert.deepEqual(under.task_yield, { rate: null, n: 9, of: 'ended_tasks', accepted: 9, pending: 3 });
  assert.deepEqual(under.editing_effort, { available: false, reason: 'too_few_decisions', n: 2, not_read: 0 });
  const at = yieldOf(c({ decided: MIN_DECISIONS, tasks: { ended: MIN_DECISIONS, accepted: 5, pending: 3, reopened: 0 } }));
  assert.deepEqual([at.accepted_unchanged.rate, at.task_yield.rate, at.editing_effort], [0.9, 0.5, { available: true, median: 0.2, n: 2, not_read: 0 }]);
});

test('editing effort: the measure, and never 0 for a payload that is not there', () => {
  assert.deepEqual(editingEffort(BEFORE, AFTER), { available: true, value: 0.25 });
  assert.deepEqual(editingEffort(BEFORE, BEFORE), { available: true, value: 0 });
  assert.deepEqual(editingEffort('{"a":"one two"}', '{"b":"three"}'), { available: true, value: 1 }, 'keys are not words of the proposal');
  assert.deepEqual(editingEffort('{"items":[{"n":1},{"n":2}]}', '{"items":[{"n":1}]}').available && (editingEffort('{"items":[{"n":1},{"n":2}]}', '{"items":[{"n":1}]}') as any).value.toFixed(3), '0.333');
  for (const [a, b] of [[BEFORE, null], [null, AFTER], [BEFORE, 'not json'], [BEFORE, 'null'], [BEFORE, '"text"']] as const) {
    assert.deepEqual(editingEffort(a, b), { available: false, reason: 'payload_not_recorded' });
  }
  const c = { decided: 12, unchanged: 5, unlinked: 0, tasks: { ended: 0, accepted: 0, pending: 0, reopened: 0 } };
  assert.deepEqual(yieldOf({ ...c, edited: 3, efforts: [], effortNotRead: 3 }).editing_effort, { available: false, reason: 'payload_not_recorded', n: 0, not_read: 3 });
  assert.deepEqual(yieldOf({ ...c, edited: 0, efforts: [], effortNotRead: 0 }).editing_effort, { available: false, reason: 'no_edited_proposals', n: 0, not_read: 0 });
  assert.deepEqual(yieldOf({ ...c, edited: 3, efforts: [0.1, 0.2], effortNotRead: 0 }).editing_effort, { available: false, reason: 'row_cap_reached', n: 2, not_read: 0 });
});

test('edited proposals are read past one page', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    w.db.exec('BEGIN'); for (let i = 0; i < EFFORT_PAGE * 2 + 5; i += 1) proposal(w, AGENT, 'edited', { decided: AFTER }); w.db.exec('COMMIT');
    assert.deepEqual((await ceo(w)).editing_effort, { available: true, median: 0.25, n: EFFORT_PAGE * 2 + 5, not_read: 0 });
  } finally { w.close(); }
});

test('hidden projects stay out of the task figures', async () => {
  const w = world();
  try {
    const company = { kind: 'company' as const, id: COMPANY, name: 'Acme' } as any;
    w.agent(60, 'cfo', { scope: 'company' });
    const at = (id: number) => { w.task(id, 60, { scope: 'company', contextProject: PROJECT }); setTask(w, id, 'done'); };
    at(500); w.task(501, 60, { scope: 'company' }); setTask(w, 501, 'done'); run(w, 60, 501, 1, 'done', { context: PROJECT });
    w.task(502, 60, { scope: 'company' }); setTask(w, 502, 'done');
    const n = async (hidden: number[]) => (await evaluateScope(w.env, company, 30, NOW, hidden)).roles.find((r) => r.role_key === 'cfo')!.task_yield.n;
    assert.deepEqual([await n([]), await n([PROJECT])], [3, 1], 'by the task and by its run');
  } finally { w.close(); }
});

test('the linked counts read the same proposals as the decided ones: hidden projects and older rows stay out', async () => {
  const w = world();
  try {
    const company = { kind: 'company' as const, id: COMPANY, name: 'Acme' } as any;
    w.agent(60, 'cfo', { scope: 'company' });
    for (let i = 0; i < 10; i += 1) { w.task(520 + i, 60, { scope: 'company' }); setTask(w, 520 + i, 'done'); proposal(w, 60, 'accepted', { task: 520 + i }); }
    // Accepted and then taken back, in a project that can be hidden: one by its task, one by its run.
    w.task(540, 60, { scope: 'company', contextProject: PROJECT }); setTask(w, 540, 'open'); proposal(w, 60, 'accepted', { task: 540 }); reopen(w, 540);
    w.task(541, 60, { scope: 'company' }); setTask(w, 541, 'open'); proposal(w, 60, 'accepted', { run: run(w, 60, 541, 1, 'done', { context: PROJECT }) }); reopen(w, 541);
    // Made before the window: no link, so it would show as unlinked.
    proposal(w, 60, 'accepted', { at: '2030-01-05 09:00:00' });
    const read = async (hidden: number[]) => { const r = (await evaluateScope(w.env, company, 30, NOW, hidden)).roles.find((x) => x.role_key === 'cfo')!; return [r.accepted_unchanged.rate, r.accepted_unchanged.n, r.unlinked_proposals]; };
    assert.deepEqual(await read([]), [0.833, 12, 0]);
    assert.deepEqual(await read([PROJECT]), [1, 10, 0]);
  } finally { w.close(); }
});

test('a late decision changes the next reading; nothing stores the first, and each says when it was taken', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    for (let i = 0; i < 10; i += 1) { w.task(600 + i, AGENT); setTask(w, 600 + i, 'waiting_decision'); run(w, AGENT, 600 + i, 1, 'waiting_decision'); }
    for (let i = 0; i < 9; i += 1) proposal(w, AGENT, 'accepted', { task: 600 + i });
    const late = proposal(w, AGENT, 'proposed', { task: 609 });
    const first = await board(w, NOW);
    w.db.prepare("UPDATE ai_rail_proposals SET status = 'accepted', decided_at = '2030-03-20 12:00:00' WHERE uid = ?").run(late);
    const second = await board(w, new Date(NOW.getTime() + 1)); // the same second
    assert.deepEqual([first.roles[0].decided, second.roles[0].decided], [9, 10]);
    assert.deepEqual([first.roles[0].task_yield.rate, second.roles[0].task_yield.rate], [null, 1]);
    assert.deepEqual([first.as_of, second.as_of], ['2030-03-20T12:00:00.000Z', '2030-03-20T12:00:00.001Z']);
    assert.notEqual(first.as_of, second.as_of);
    for (const b of [first, second]) assert.deepEqual([b.window_from, b.window_to], [sqlTime(new Date('2030-02-18T12:00:00Z')), '2030-03-20 12:00:00']);
    // The first reading is only in the caller's hands: read again as of the same moment, the board gives the new count.
    assert.equal((await board(w, NOW)).roles[0].decided, 10);
  } finally { w.close(); }
});
