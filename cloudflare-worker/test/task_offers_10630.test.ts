/**
 * D10630 part 3 (#10630): a project task offered to a person moves only when that person accepts. Real SQLite on the
 * whole migrated schema, through the shipped routes; two projects, so an offer never crosses one. Every name is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/task_offers_10630.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import engine from '../src/routes/agent_engine.ts';
import teamAgents from '../src/routes/team_agents.ts';
import offers from '../src/routes/task_offers.ts';
import { seatEndStatements } from '../src/services/agents/teamRoster.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

// Pat owns both ventures. Ana and Ben are on the first one's team, Cy only on the second's, Hq is an admin with no seat.
const PAT = 10, ANA = 11, BEN = 12, CY = 13, HQ = 14, LEE = 15;
const T = (n: number) => String(n).repeat(32);

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, founder_id, subscription_tier, subscription_status) VALUES (?, ?, ?, ?, ?, ?, 'growth', 'active')");
  for (const [id, uid, name, role] of [[PAT, 'u-pat', 'Pat', 'founder'], [ANA, 'u-ana', 'Ana', 'founder'], [BEN, 'u-ben', 'Ben', 'founder'], [CY, 'u-cy', 'Cy', 'founder'], [HQ, 'u-hq', 'Hq', 'admin'], [LEE, 'u-lee', 'Lee', 'founder']] as const) {
    db.prepare('INSERT INTO founders (id, uid, name, email) VALUES (?, ?, ?, ?)').run(100 + id, `f-${id}`, name, `${uid}@example.test`);
    user.run(id, uid, `${uid}@example.test`, name, role, role === 'admin' ? null : 100 + id);
  }
  db.exec("INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-7', 'Project Seven', 110), (8, 'p-8', 'Project Eight', 110)");
  const seat = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'advisor', 'accepted')");
  seat.run(7, ANA); seat.run(7, BEN); seat.run(8, CY);
  db.prepare("INSERT INTO team_agents (id, uid, scope_kind, project_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by) VALUES (1, ?, 'project', 7, 'cmo', 'Vesta', 'm', ?, 5000000, ?)").run(T(9), PAT, PAT);
  const DB: any = d1Over(db);
  const env: any = { DB, JWT_SECRET: 'd10630-p3-fixture-only-secret', ENVIRONMENT: 'development', TEAM_AGENTS_ENABLED: 'true', AGENT_ENGINE: 'on' };
  return { db, env, DB };
}
type W = ReturnType<typeof world>;
async function call(w: W, who: number, method: string, path: string, body?: unknown) {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const app = new Hono<any>();
  app.onError((e: any, c) => c.json({ detail: e?.message }, AUTH_ERROR_STATUSES[e?.message] ?? 500));
  // As the Worker mounts them: the older routers first.
  app.route('/api/teams', teamAgents); app.route('/api/teams', engine); app.route('/api/teams', offers);
  const r = await app.request(`/api/teams${path}`, { method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, w.env);
  const text = await r.text();
  assert.doesNotMatch(text, /@example\.test|"(user_id|to_user_id|from_user_id|offered_by_user_id|assignee_user_id)"/, 'no email and no numeric id');
  const json = JSON.parse(text);
  return { status: r.status, body: json, code: json.code ?? json.error ?? json.detail };
}
const is = (r: { status: number; code: string; body: any }, status: number, code: string) => assert.deepEqual([r.status, r.code], [status, code], JSON.stringify(r.body));
/** Task `n` on project 7, held by a person, the agent or no one. */
function task(w: W, n: number, o: { person?: number; agent?: boolean; project?: number; column?: string; status?: string; review?: string; flagged?: boolean } = {}) {
  w.db.prepare(`INSERT INTO scope_tasks (id, uid, scope_kind, project_id, task_number, title, body, assignee_kind, assignee_user_id, assignee_agent_id, status, board_column, review_state, needs_reassignment, work_version, created_by_user_id)
    VALUES (?, ?, 'project', ?, ?, ?, 'The brief.', ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
    .run(n, T(n), o.project ?? 7, n, `Task ${n}`, o.person ? 'person' : o.agent ? 'agent' : 'none', o.person ?? null, o.agent ? 1 : null,
      o.status ?? 'open', o.column ?? 'backlog', o.review ?? null, o.flagged ? 1 : 0, PAT);
  return T(n);
}
const row = (w: W, n: number) => w.db.prepare('SELECT * FROM scope_tasks WHERE id = ?').get(n) as any;
const holder = (w: W, n: number) => { const t = row(w, n); return [t.assignee_kind, t.assignee_user_id, t.assignee_agent_id]; };
const offer = (w: W, n: number, o: Record<string, unknown> = {}, who = PAT) => call(w, who, 'POST', `/tasks/${T(n)}/offer`, { person_uid: 'u-ana', version: row(w, n).work_version, ...o });
const offered = async (w: W, n: number, o: Record<string, unknown> = {}) => { const r = await offer(w, n, o); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.offer.uid as string; };
const accept = (w: W, uid: string, n: number, who = ANA, version?: number) => call(w, who, 'POST', `/task-offers/${uid}/accept`, { version: version ?? row(w, n).work_version });
const statuses = (w: W) => (w.db.prepare('SELECT status FROM task_offers ORDER BY id').all() as any[]).map((x) => x.status);
const events = (w: W, n: number) => (w.db.prepare('SELECT actor_user_id AS by, kind, detail_json AS d FROM scope_task_events WHERE task_id = ? ORDER BY id').all(n) as any[]).map((e) => [e.by, e.kind, JSON.parse(e.d ?? '{}')]);
const inbox = (w: W, who: number) => (w.db.prepare("SELECT title FROM notifications_inbox WHERE user_id = ? AND type = 'task_offer' ORDER BY id").all(who) as any[]).map((x) => x.title);
/** Runs `change` once, between a request's reads and its batch. */
function before(w: W, change: () => unknown) {
  const batch = w.DB.batch.bind(w.DB); let done = false;
  w.env.DB = new Proxy(w.DB, { get: (t, k) => (k === 'batch' ? async (s: unknown[]) => { if (!done) { done = true; await change(); } return batch(s); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
}

test('an offer moves nothing; accepting moves the task, with who offered, who accepted and what they read on record', async () => {
  const w = world(); task(w, 1, { person: BEN, column: 'in_progress', status: 'in_progress' });
  const uid = await offered(w, 1, { note: 'Ben is on leave from Monday.' });
  assert.deepEqual([holder(w, 1), row(w, 1).work_version, statuses(w)], [['person', BEN, null], 1, ['pending']], 'the present holder keeps it');
  const seen = await call(w, ANA, 'GET', `/task-offers/${uid}`);
  assert.deepEqual([seen.body.offer.note, seen.body.offer.from.person.uid, seen.body.offer.offered_by.uid, seen.body.project.name, seen.body.task.body, seen.body.task.version],
    ['Ben is on leave from Monday.', 'u-ben', 'u-pat', 'Project Seven', 'The brief.', 1]);
  assert.deepEqual((await call(w, ANA, 'GET', '/task-offers')).body.items.map((i: any) => i.offer.uid), [uid]);
  const done = await accept(w, uid, 1);
  assert.deepEqual([done.status, done.body.offer.status, done.body.task.assignee.uid], [200, 'accepted', 'u-ana']);
  assert.deepEqual([holder(w, 1), row(w, 1).work_version, row(w, 1).board_column], [['person', ANA, null], 2, 'in_progress']);
  assert.deepEqual(events(w, 1).map(([by, kind, d]) => [by, kind, d.offer, d.offer_uid]), [[PAT, 'updated', 'offered', uid], [ANA, 'assigned', 'accepted', uid]]);
  assert.equal((w.db.prepare('SELECT accepted_version AS v FROM task_offers').get() as any).v, 1);
  assert.deepEqual([inbox(w, ANA), inbox(w, PAT)], [['You were offered a task'], ['Ana accepted a task']]);
  assert.deepEqual((await call(w, ANA, 'GET', '/task-offers')).body, { items: [], more: false });
});

test('declining leaves the task where it was; the reason reaches the editors and not the team’s activity', async () => {
  const w = world(); task(w, 1);
  const uid = await offered(w, 1);
  const no = await call(w, ANA, 'POST', `/task-offers/${uid}/decline`, { reason: 'I am at capacity.' });
  assert.deepEqual([no.status, no.body.offer.status, holder(w, 1)], [200, 'declined', ['none', null, null]]);
  const read = await call(w, PAT, 'GET', `/tasks/${T(1)}/offer`);
  assert.deepEqual([read.body.open, read.body.history.map((h: any) => [h.status, h.to.uid, h.decline_reason])], [null, [['declined', 'u-ana', 'I am at capacity.']]]);
  assert.doesNotMatch(JSON.stringify(events(w, 1)), /capacity/);
  is(await accept(w, uid, 1), 409, 'not_open');
  // Someone else can be asked, and a decline needs no reason.
  const second = await offered(w, 1, { person_uid: 'u-ben' });
  assert.equal((await call(w, BEN, 'POST', `/task-offers/${second}/decline`, {})).status, 200);
  assert.deepEqual(statuses(w), ['declined', 'declined']);
});

test('accepting twice, together or later, assigns once', async () => {
  const w = world(); task(w, 1);
  const uid = await offered(w, 1);
  const both = await Promise.all([accept(w, uid, 1, ANA, 1), accept(w, uid, 1, ANA, 1)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  is(await accept(w, uid, 1), 409, 'not_open');
  assert.deepEqual([events(w, 1).filter(([, k]) => k === 'assigned').length, row(w, 1).work_version, inbox(w, PAT).length], [1, 2, 1]);
  // A second accept that lands between the first one's reads and its write.
  task(w, 2); const again = await offered(w, 2);
  before(w, () => { const env = w.env; w.env = { ...env, DB: w.DB }; const r = accept(w, again, 2, ANA, 1); w.env = env; return r; });
  is(await accept(w, again, 2, ANA, 1), 409, 'not_open');
  assert.equal(events(w, 2).filter(([, k]) => k === 'assigned').length, 1);
});

test('only the person asked can read, accept or decline; anyone else is told there is no such offer', async () => {
  const w = world(); task(w, 1);
  const uid = await offered(w, 1);
  for (const who of [BEN, CY, PAT, HQ, LEE]) {
    is(await call(w, who, 'GET', `/task-offers/${uid}`), 404, 'not_found');
    is(await accept(w, uid, 1, who), 404, 'not_found');
    is(await call(w, who, 'POST', `/task-offers/${uid}/decline`, {}), 404, 'not_found');
    assert.deepEqual((await call(w, who, 'GET', '/task-offers')).body.items, []);
  }
  assert.deepEqual([statuses(w), holder(w, 1)], [['pending'], ['none', null, null]]);
});

test('only a project editor offers, reads the record or withdraws; another project’s task does not exist', async () => {
  const w = world(); task(w, 1); task(w, 2, { project: 8 });
  await offered(w, 1);
  for (const [method, body] of [['GET'], ['POST', { person_uid: 'u-ben', version: 1 }], ['DELETE']] as const) {
    is(await call(w, ANA, method, `/tasks/${T(1)}/offer`, body), 403, 'not_manager');
    is(await call(w, ANA, method, `/tasks/${T(2)}/offer`, body), 404, 'not_found');
    is(await call(w, PAT, method, `/tasks/${T(5)}/offer`, body), 404, 'not_found');
  }
  assert.deepEqual(statuses(w), ['pending']);
});

test('only someone on this team can be offered a task', async () => {
  const w = world(); task(w, 1, { person: ANA });
  for (const person_uid of ['u-cy', 'u-lee', 'u-nobody', '', null, 7]) is(await offer(w, 1, { person_uid }), 422, 'assignee_not_member');
  is(await offer(w, 1, { person_uid: 'u-hq' }), 422, 'read_only_admin');
  is(await offer(w, 1), 409, 'already_theirs');
  w.db.exec(`UPDATE users SET is_active = 0 WHERE id = ${BEN}`);
  is(await offer(w, 1, { person_uid: 'u-ben' }), 422, 'assignee_not_member');
  assert.deepEqual(statuses(w), []);
});

test('the request is checked: version, note and reason', async () => {
  const w = world(); task(w, 1);
  for (const version of [undefined, null, '1', 1.5, -1]) is(await offer(w, 1, { version }), 400, 'version_required');
  is(await offer(w, 1, { version: 2 }), 409, 'task_changed');
  for (const note of [7, 'x'.repeat(501)]) is(await offer(w, 1, { note }), 400, 'invalid_note');
  const uid = await offered(w, 1, { note: '   ' });
  assert.equal((await call(w, ANA, 'GET', `/task-offers/${uid}`)).body.offer.note, null);
  is(await call(w, ANA, 'POST', `/task-offers/${uid}/accept`, {}), 400, 'version_required');
  is(await call(w, ANA, 'POST', `/task-offers/${uid}/decline`, { reason: 'x'.repeat(501) }), 400, 'invalid_reason');
  assert.deepEqual(statuses(w), ['pending']);
});

test('one open offer a task: a second is refused, also when it lands between the first one’s read and write; withdrawing frees it', async () => {
  const w = world(); task(w, 1);
  const uid = await offered(w, 1);
  is(await offer(w, 1, { person_uid: 'u-ben' }), 409, 'offer_open');
  assert.equal((await call(w, PAT, 'DELETE', `/tasks/${T(1)}/offer`)).body.offer.status, 'cancelled');
  is(await call(w, PAT, 'DELETE', `/tasks/${T(1)}/offer`), 409, 'not_open');
  is(await accept(w, uid, 1), 409, 'not_open');
  before(w, () => { const env = w.env; w.env = { ...env, DB: w.DB }; const r = offer(w, 1); w.env = env; return r; });
  is(await offer(w, 1, { person_uid: 'u-ben' }), 409, 'offer_open');
  assert.deepEqual([statuses(w), holder(w, 1)], [['cancelled', 'pending'], ['none', null, null]]);
});

test('a stale version is refused, whether the task changed before the accept or during it', async () => {
  const w = world(); task(w, 1);
  const uid = await offered(w, 1);
  assert.equal((await call(w, PAT, 'PATCH', `/tasks/${T(1)}`, { title: 'A larger task' })).status, 200);
  is(await accept(w, uid, 1, ANA, 1), 409, 'task_changed');
  before(w, () => w.db.exec("UPDATE scope_tasks SET title = 'Larger still', work_version = work_version + 1 WHERE id = 1"));
  is(await accept(w, uid, 1), 409, 'task_changed');
  assert.deepEqual([holder(w, 1), statuses(w)], [['none', null, null], ['pending']]);
  // Reading it again and accepting that version works: the offer still stands.
  w.env.DB = w.DB;
  assert.equal((await accept(w, uid, 1)).status, 200);
});

test('someone else given the task first makes the offer stale, also when it comes back to the first holder', async () => {
  const w = world(); task(w, 1, { person: BEN });
  const uid = await offered(w, 1);
  const give = (assignee: unknown) => call(w, PAT, 'PATCH', `/tasks/${T(1)}`, { assignee });
  assert.equal((await give(null)).status, 200);
  is(await accept(w, uid, 1), 409, 'offer_stale');
  assert.equal((await give({ kind: 'person', uid: 'u-ben' })).status, 200);
  is(await accept(w, uid, 1), 409, 'offer_stale');
  assert.deepEqual((await call(w, ANA, 'GET', '/task-offers')).body.items, [], 'an offer that cannot be accepted is not listed');
  // The stale one makes way for a new one.
  const fresh = await offered(w, 1);
  assert.deepEqual(statuses(w), ['superseded', 'pending']);
  is(await accept(w, uid, 1), 409, 'not_open');
  before(w, () => w.db.exec("UPDATE scope_tasks SET assignee_user_id = 13 WHERE id = 1"));
  is(await accept(w, fresh, 1), 409, 'offer_stale');
});

test('a person who left the team, or was deactivated, cannot accept; also when that lands during the accept', async () => {
  const w = world(); task(w, 1); task(w, 2);
  const [one, two] = [await offered(w, 1), await offered(w, 2)];
  before(w, () => w.db.exec(`DELETE FROM project_members WHERE user_id = ${ANA}`));
  is(await accept(w, one, 1), 409, 'access_changed');
  w.env.DB = w.DB;
  is(await accept(w, two, 2), 404, 'not_found');
  assert.deepEqual([holder(w, 1), holder(w, 2), statuses(w)], [['none', null, null], ['none', null, null], ['pending', 'pending']]);
  const read = await call(w, PAT, 'GET', `/tasks/${T(1)}/offer`);
  assert.equal(read.body.open.to_on_team, false, 'the editor sees that the person asked has left');
});

test('an offer dies with its maker’s right to assign work, before or during the accept', async () => {
  const w = world(); task(w, 1); task(w, 2);
  const [one, two] = [await offered(w, 1), await offered(w, 2)];
  // Pat's venture passes to Lee, so Pat no longer edits it.
  before(w, () => w.db.exec('UPDATE projects SET founder_id = 115 WHERE id = 7'));
  is(await accept(w, one, 1), 409, 'access_changed');
  w.env.DB = w.DB;
  is(await accept(w, two, 2), 409, 'offer_lapsed');
  assert.deepEqual([holder(w, 1), holder(w, 2)], [['none', null, null], ['none', null, null]]);
  // The new editor withdraws it and asks again.
  assert.equal((await call(w, LEE, 'DELETE', `/tasks/${T(2)}/offer`)).status, 200);
  const r = await offer(w, 2, {}, LEE);
  assert.equal((await accept(w, r.body.offer.uid, 2)).status, 200);
});

test('a closed task cannot be offered or accepted', async () => {
  const w = world(); task(w, 1); task(w, 2, { status: 'done', column: 'done' });
  is(await offer(w, 2), 409, 'task_closed');
  const uid = await offered(w, 1);
  assert.equal((await call(w, PAT, 'PATCH', `/tasks/${T(1)}`, { state: 'closed', close_reason: 'not_planned' })).status, 200);
  is(await accept(w, uid, 1), 409, 'task_closed');
  assert.deepEqual(holder(w, 1), ['none', null, null]);
});

test('an agent’s live run or undecided proposal ends before a person takes its task', async () => {
  const w = world(); task(w, 1, { agent: true });
  const run = (status: string) => w.db.prepare(`INSERT INTO agent_task_runs (uid, task_id, agent_id, attempt, status) VALUES (?, 1, 1, (SELECT COUNT(*) + 1 FROM agent_task_runs), ?)`).run(`r-${status}`, status);
  const proposal = () => w.db.prepare("INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, status, agent_id, task_id) VALUES ('pr-1', 10, '/team', 'draft:x', 'draft', '{}', 'proposed', 1, 1)").run();
  run('running');
  is(await offer(w, 1), 409, 'agent_working');
  w.db.exec("UPDATE agent_task_runs SET status = 'done'");
  const uid = await offered(w, 1);
  before(w, proposal);
  is(await accept(w, uid, 1), 409, 'agent_working');
  w.env.DB = w.DB;
  is(await accept(w, uid, 1), 409, 'agent_working');
  w.db.exec("UPDATE ai_rail_proposals SET status = 'discarded'");
  before(w, () => run('admitted'));
  is(await accept(w, uid, 1), 409, 'agent_working');
  w.db.exec("UPDATE agent_task_runs SET status = 'cancelled'"); w.env.DB = w.DB;
  const done = await accept(w, uid, 1);
  assert.deepEqual([done.status, done.body.offer.from.agent.name, holder(w, 1)], [200, 'Vesta', ['person', ANA, null]]);
});

test('work whose holder left waits for a new one: it cannot go on, can be closed, and an accept clears the wait and the old approval', async () => {
  const w = world(); task(w, 1, { person: BEN, column: 'ready', review: 'approved' }); task(w, 2, { person: BEN, column: 'in_review', status: 'waiting_decision' }); task(w, 3, { person: ANA, column: 'ready' });
  await w.DB.batch(seatEndStatements(w.env, 7, BEN, PAT));
  w.db.exec(`DELETE FROM project_members WHERE user_id = ${BEN}`);
  const move = (n: number, column: string) => call(w, PAT, 'PATCH', `/tasks/${T(n)}/move`, { column });
  for (const column of ['in_progress', 'in_review']) is(await move(1, column), 409, 'needs_new_holder');
  is(await move(2, 'in_progress'), 409, 'needs_new_holder');
  assert.equal((await move(3, 'in_progress')).status, 200, 'a teammate’s work goes on');
  assert.equal((await call(w, PAT, 'PATCH', `/tasks/${T(1)}`, { title: 'Task 1, shorter' })).status, 200, 'it can still be edited');
  assert.equal((await move(2, 'done')).status, 200, 'an editor can close finished work');
  const uid = await offered(w, 1);
  assert.equal((await accept(w, uid, 1)).status, 200);
  assert.deepEqual([holder(w, 1), row(w, 1).needs_reassignment, row(w, 1).review_state], [['person', ANA, null], 0, null]);
  assert.deepEqual(events(w, 1).at(-1), [ANA, 'updated', { change: events(w, 1).at(-1)![2].change, approval: 'stale', reason: 'holder_changed' }]);
  assert.equal((await move(1, 'in_progress')).status, 200, 'and it goes on');
});

test('a holder who leaves while an editor moves their task still stops it', async () => {
  const w = world(); task(w, 1, { person: BEN, column: 'ready' });
  before(w, () => w.db.exec('UPDATE scope_tasks SET needs_reassignment = 1 WHERE id = 1'));
  is(await call(w, PAT, 'PATCH', `/tasks/${T(1)}/move`, { column: 'in_progress' }), 409, 'needs_new_holder');
  assert.equal(row(w, 1).board_column, 'ready');
});

test('someone who left and came back can be offered the task they still hold on paper', async () => {
  const w = world(); task(w, 1, { person: ANA, flagged: true });
  const uid = await offered(w, 1);
  assert.equal((await accept(w, uid, 1)).status, 200);
  assert.deepEqual([holder(w, 1), row(w, 1).needs_reassignment], [['person', ANA, null], 0]);
});

test('with the board switched off, no route answers and nothing is written', async () => {
  const w = world(); task(w, 1);
  for (const [off, code] of [[{ AGENT_ENGINE: 'off' }, 'agent_engine_off'], [{ TEAM_AGENTS_ENABLED: 'false' }, 'team_agents_off']] as const) {
    const env = w.env; w.env = { ...env, ...off };
    is(await offer(w, 1), 404, code);
    is(await call(w, ANA, 'GET', '/task-offers'), 404, code);
    is(await call(w, ANA, 'POST', '/task-offers/x/accept', { version: 1 }), 404, code);
    w.env = env;
  }
  assert.deepEqual(statuses(w), []);
});

test('a support session reads an offer and cannot make or answer one', async () => {
  const { acceptOffer, cancelOffer, declineOffer, offerTask } = await import('../src/services/agents/taskOffers.ts');
  const w = world(); task(w, 1); task(w, 2);
  const uid = await offered(w, 1);
  const as = (id: number) => ({ ...(w.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any), support_session: true });
  for (const r of [await acceptOffer(w.env, as(ANA), uid, 1), await declineOffer(w.env, as(ANA), uid, null), await cancelOffer(w.env, as(PAT), T(1)), await offerTask(w.env, as(PAT), T(2), as(ANA), { version: 1, note: null })]) {
    assert.deepEqual([r.ok, (r as any).code], [false, 'support_read_only']);
  }
  assert.deepEqual(statuses(w), ['pending']);
});
