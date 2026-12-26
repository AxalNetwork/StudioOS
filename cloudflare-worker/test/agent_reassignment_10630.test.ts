/**
 * D10630 part 2 (#10630): an agent changes sponsor only when the new one accepts, against one revision. Real SQLite on
 * the whole migrated schema, through the shipped routes; two teams, so a request never crosses one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import reassignments from '../src/routes/agent_reassignments.ts';
import teamAgents from '../src/routes/team_agents.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { decideRail, proposeRail } from '../src/services/railProposals.ts';
import { acceptDraft, discardDraft, proposeTaskDraft } from '../src/services/agents/workItems.ts';
import { acceptPlan } from '../src/services/agents/planner.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const EVE = 10, NIA = 17, MAX = 11, LEE = 18, SAM = 12, POOR = 19; // Sam is on the other team; Max cannot manage; Lee is a third editor; Poor has no tokens
const CAP = 5_000_000;
const AG = (n: number) => String(n).repeat(32);
const REASON = 'Eve is moving to the board.';

const dir = mkdtempSync(join(tmpdir(), 'reassignment-10630-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const open = (file: string) => {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY;');
  return db;
};
let copies = 0;
/** The migrated schema and the two teams, built once and copied for each case. */
const seeded = (() => {
  const db = open(join(dir, 'seed.db'));
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, founder_id, subscription_tier, subscription_status) VALUES (?, ?, ?, ?, 'founder', ?, 'growth', 'active')");
  for (const [id, uid, name] of [[EVE, 'u-eve', 'Eve'], [NIA, 'u-nia', 'Nia'], [MAX, 'u-max', 'Max'], [LEE, 'u-lee', 'Lee'], [SAM, 'u-sam', 'Sam'], [POOR, 'u-poor', 'Pip']] as const) {
    user.run(id, uid, `${uid}@example.test`, name, 100 + id);
    db.prepare('INSERT INTO founders (id, uid, name, email) VALUES (?, ?, ?, ?)').run(100 + id, `f-${id}`, name, `${uid}@example.test`);
    if (id !== POOR) db.prepare('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES(?,50000000)').run(id);
  }
  db.prepare("DELETE FROM ai_licence_caps WHERE licence_key = 'founder:growth'").run();
  db.prepare("INSERT INTO ai_licence_caps(licence_key,daily_microusd,monthly_microusd,recorded_by) VALUES('founder:growth',0,0,1)").run();
  db.prepare("INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'co-1', 'Acme'), (2, 'co-2', 'Other')").run();
  const link = db.prepare('INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES (?, ?, ?, ?)');
  link.run('l1', EVE, 1, 'Admin'); link.run('l2', NIA, 1, 'Admin'); link.run('l3', MAX, 1, 'Member'); link.run('l4', LEE, 1, 'Admin');
  link.run('l5', SAM, 2, 'Admin'); link.run('l6', POOR, 1, 'Admin');
  const agent = db.prepare("INSERT INTO team_agents (id, uid, scope_kind, company_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by) VALUES (?, ?, 'company', ?, ?, ?, 'm', ?, ?, ?)");
  agent.run(1, AG(1), 1, 'cfo', 'Vesta', EVE, CAP, EVE); agent.run(2, AG(2), 2, 'cfo', 'Orrin', SAM, CAP, SAM); agent.run(3, AG(3), 1, 'ceo', 'Ida', EVE, CAP, EVE);
  db.close();
  return join(dir, 'seed.db');
})();

function world() {
  const file = join(dir, `${++copies}.db`);
  copyFileSync(seeded, file);
  const db = open(file);
  const DB: any = d1Over(db);
  const env: any = { DB, JWT_SECRET: 'd10630-fixture-only-secret', ENVIRONMENT: 'development', TEAM_AGENTS_ENABLED: 'true', AGENT_ENGINE: 'off' };
  return { db, env, DB };
}
type W = ReturnType<typeof world>;
async function call(w: W, who: number, method: string, path: string, body?: unknown, alone = false, support = false) {
  const jwt = await new SignJWT({ user_id: who, ...(support ? { impersonated_by: 1 } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const app = new Hono<any>();
  app.onError((e: any, c) => c.json({ detail: e?.message }, AUTH_ERROR_STATUSES[e?.message] ?? 500));
  // As the Worker mounts them: the older router first. `alone` is this router's own switch.
  if (!alone) app.route('/api/teams', teamAgents);
  app.route('/api/teams', reassignments);
  const r = await app.request(`/api/teams${path}`, { method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, w.env);
  const text = await r.text();
  assert.doesNotMatch(text, /@example\.test|"(user_id|to_user_id|from_user_id|sponsor_user_id|requested_by_user_id)"/, 'no email and no numeric id');
  const json = JSON.parse(text);
  return { status: r.status, body: json, code: json.code ?? json.error ?? json.detail };
}
const ask = (w: W, o: Record<string, unknown> = {}, who = EVE, agent = AG(1)) => call(w, who, 'POST', `/agents/${agent}/reassignment`, { sponsor_uid: 'u-nia', revision: 1, reason: REASON, ...o });
const accept = (w: W, uid: string, o: Record<string, unknown> = {}, who = NIA) => call(w, who, 'POST', `/reassignments/${uid}/accept`, { revision: 1, accept_scope: true, monthly_cap_microusd: 2_000_000, ...o });
const agentRow = (w: W, id = 1) => w.db.prepare('SELECT * FROM team_agents WHERE id = ?').get(id) as any;
const events = (w: W, id = 1) => (w.db.prepare('SELECT kind FROM team_agent_events WHERE agent_id = ? ORDER BY id').all(id) as any[]).map((e) => e.kind);
const statuses = (w: W) => (w.db.prepare('SELECT status FROM agent_reassignments ORDER BY id').all() as any[]).map((x) => x.status);
const is = (r: { status: number; code: string }, status: number, code: string) => assert.deepEqual([r.status, r.code], [status, code]);
/** Runs `change` once, between a request's reads and its batch. */
function before(w: W, change: () => unknown) {
  const batch = w.DB.batch.bind(w.DB); let done = false;
  w.env.DB = new Proxy(w.DB, { get: (t, k) => (k === 'batch' ? async (s: unknown[]) => { if (!done) { done = true; await change(); } return batch(s); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
}
const draft = (w: W, agentId = 1, userId = EVE) => proposeRail(w.env, { userId, page: '/team', option: 'draft:note', kind: 'draft', payload: { text: 'x' }, agentId } as any);
const task = (w: W, uid: string, o: { agent?: number; project?: number | null; status?: string } = {}) => Number(w.db.prepare(
  "INSERT INTO scope_tasks (uid, scope_kind, company_id, title, context_project_id, assignee_kind, assignee_agent_id, status) VALUES (?, 'company', ?, ?, ?, 'agent', ?, ?)",
).run(uid, o.agent === 2 ? 2 : 1, `Title ${uid}`, o.project ?? null, o.agent ?? 1, o.status ?? 'open').lastInsertRowid);

test('asking pauses the agent and moves nothing; accepting moves the sponsor, cap and revision together', async () => {
  const w = world();
  const asked = await ask(w);
  assert.equal(asked.status, 201, JSON.stringify(asked.body));
  let a = agentRow(w);
  assert.deepEqual([a.status, a.paused_reason, a.sponsor_user_id, a.monthly_cap_microusd, a.assignment_revision], ['paused', 'handoff', EVE, CAP, 1]);
  const list = await call(w, NIA, 'GET', '/reassignments');
  assert.deepEqual(list.body.items.map((i: any) => [i.request.uid, i.agent.name, i.agent.team.name]), [[asked.body.request.uid, 'Vesta', 'Acme']]);
  is(await call(w, EVE, 'PATCH', `/agents/${AG(1)}`, { status: 'active' }), 409, 'handoff_open');
  const done = await accept(w, asked.body.request.uid);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  a = agentRow(w);
  assert.deepEqual([a.status, a.paused_reason, a.sponsor_user_id, a.monthly_cap_microusd, a.assignment_revision], ['active', null, NIA, 2_000_000, 2]);
  assert.deepEqual(events(w), ['paused', 'sponsor_changed', 'cap_changed', 'resumed']);
  assert.equal(agentRow(w, 3).status, 'active', 'the sponsor’s other agent goes on');
  is(await accept(w, asked.body.request.uid), 409, 'not_open');
  assert.deepEqual((await call(w, NIA, 'GET', '/reassignments')).body.items, []);
});

test('across teams: another team cannot see, ask for, be asked, accept, decline or cancel', async () => {
  const w = world();
  is(await call(w, SAM, 'GET', `/agents/${AG(1)}/reassignment`), 404, 'not_found');
  is(await ask(w, {}, SAM), 404, 'not_found');
  is(await call(w, SAM, 'DELETE', `/agents/${AG(1)}/reassignment`), 404, 'not_found');
  // A real person elsewhere and nobody at all get one answer, so the form cannot be used to look people up.
  for (const who of ['u-sam', 'u-none']) {
    is(await ask(w, { sponsor_uid: who }), 422, 'sponsor_not_member');
    is(await call(w, EVE, 'GET', `/agents/${AG(1)}/reassignment?to=${who}`), 422, 'sponsor_not_member');
  }
  const uid = (await ask(w)).body.request.uid;
  for (const who of [SAM, LEE, EVE]) {
    is(await call(w, who, 'GET', `/reassignments/${uid}`), 404, 'not_found');
    is(await accept(w, uid, {}, who), 404, 'not_found');
    is(await call(w, who, 'POST', `/reassignments/${uid}/decline`, { reason: 'no' }), 404, 'not_found');
    assert.deepEqual((await call(w, who, 'GET', '/reassignments')).body.items, []);
  }
  assert.deepEqual([statuses(w), agentRow(w).sponsor_user_id], [['pending'], EVE]);
  w.db.prepare('DELETE FROM user_company_links WHERE user_id = ?').run(NIA);
  is(await accept(w, uid), 404, 'not_found');
  assert.deepEqual((await call(w, NIA, 'GET', '/reassignments')).body.items, [], 'someone who left the team is shown none of it');
});

test('a member who cannot manage neither asks nor sponsors, nor does one with no tokens', async () => {
  const w = world();
  is(await ask(w, {}, MAX), 403, 'not_manager');
  is(await call(w, MAX, 'GET', `/agents/${AG(1)}/reassignment`), 403, 'not_manager');
  is(await ask(w, { sponsor_uid: 'u-max' }), 422, 'sponsor_cannot_manage');
  is(await ask(w, { sponsor_uid: 'u-poor' }), 422, 'sponsor_no_tokens');
  is(await ask(w, { sponsor_uid: 'u-eve' }), 409, 'same_sponsor');
  assert.deepEqual([statuses(w), agentRow(w).status], [[], 'active']);
});

test('two leads asking at once leave one request, one pause and one refusal', async () => {
  const w = world();
  const both = await Promise.all([ask(w), ask(w, { sponsor_uid: 'u-lee' }, NIA)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(both.find((r) => r.status === 409)!.code, 'handoff_open');
  assert.deepEqual([statuses(w), events(w)], [['pending'], ['paused']]);
});

test('accept, cancel and decline at once leave one outcome, and the agent matches it', async () => {
  for (const order of [0, 1, 2]) {
    const w = world();
    const uid = (await ask(w)).body.request.uid;
    const acts = [() => accept(w, uid), () => call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`), () => call(w, NIA, 'POST', `/reassignments/${uid}/decline`, { reason: 'Not now' })];
    const got = await Promise.all([...acts.slice(order), ...acts.slice(0, order)].map((f) => f()));
    assert.equal(got.filter((r) => r.status === 200).length, 1, JSON.stringify(got.map((r) => [r.status, r.code])));
    const a = agentRow(w), s = statuses(w)[0];
    assert.deepEqual([a.sponsor_user_id, a.status, a.assignment_revision], s === 'accepted' ? [NIA, 'active', 2] : s === 'cancelled' ? [EVE, 'active', 1] : [EVE, 'paused', 1], s);
  }
});

test('two accepts at once change the sponsor once and log it once', async () => {
  const w = world();
  const uid = (await ask(w)).body.request.uid;
  const both = await Promise.all([accept(w, uid), accept(w, uid, { monthly_cap_microusd: 1_000_000 })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const a = agentRow(w), won = both.find((r) => r.status === 200)!;
  assert.deepEqual([a.assignment_revision, a.monthly_cap_microusd], [2, won.body.request.accepted_cap_microusd]);
  assert.equal(events(w).filter((k) => k === 'sponsor_changed').length, 1);
});

test('a rival decision between the read and the write wins, and the loser writes and logs nothing', async () => {
  const cancel = (w: W) => call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`);
  const decline = (w: W, uid: string) => call(w, NIA, 'POST', `/reassignments/${uid}/decline`, { reason: 'Not now' });
  const cases: [string, (w: W, uid: string) => ReturnType<typeof call>, (w: W, uid: string) => ReturnType<typeof call>, string][] = [
    ['accept loses to accept', accept, (w, uid) => accept(w, uid, { monthly_cap_microusd: 1_000_000 }), 'accepted'],
    ['accept loses to decline', accept, decline, 'declined'],
    ['accept loses to cancel', accept, cancel, 'cancelled'],
    ['cancel loses to accept', cancel, accept, 'accepted'],
    ['cancel loses to decline', cancel, decline, 'declined'],
  ];
  for (const [what, loser, winner, status] of cases) {
    const w = world();
    const uid = (await ask(w)).body.request.uid;
    let after: unknown[] = [];
    const state = () => [agentRow(w), w.db.prepare('SELECT * FROM agent_reassignments').all(), events(w)];
    before(w, async () => { assert.equal((await winner(w, uid)).status, 200, what); after = state(); });
    is(await loser(w, uid), 409, 'not_open');
    assert.deepEqual([state(), statuses(w)], [after, [status]], what);
  }
  // The request was cancelled and a new one made meanwhile: the late cancel does not resume the agent under it.
  const w = world();
  await ask(w);
  before(w, async () => { await cancel(w); assert.equal((await ask(w, { sponsor_uid: 'u-lee' })).status, 201); });
  is(await cancel(w), 409, 'not_open');
  assert.deepEqual([statuses(w), agentRow(w).status, agentRow(w).paused_reason], [['cancelled', 'pending'], 'paused', 'handoff']);
});

test('the person asked must still be able to sponsor when they accept', async () => {
  const w = world();
  const uid = (await ask(w)).body.request.uid;
  w.db.prepare("UPDATE user_company_links SET role_in_company = 'Member' WHERE user_id = ?").run(NIA);
  is(await accept(w, uid), 422, 'sponsor_cannot_manage');
  w.db.prepare("UPDATE user_company_links SET role_in_company = 'Admin' WHERE user_id = ?").run(NIA);
  w.db.prepare('UPDATE ai_topup_accounts SET balance_microusd = 0 WHERE user_id = ?').run(NIA);
  is(await accept(w, uid), 422, 'sponsor_no_tokens');
  assert.deepEqual([statuses(w), agentRow(w).sponsor_user_id], [['pending'], EVE]);
});

test('a change between the read and the write refuses the write, whatever changed', async () => {
  const changes: Record<string, (w: W) => void> = {
    'another sponsor': (w) => w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 1').run(LEE),
    'another sponsor and back': (w) => { for (const id of [LEE, EVE]) w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 1').run(id); },
    'removed': (w) => w.db.prepare("UPDATE team_agents SET status = 'removed' WHERE id = 1").run(),
    'paused for another reason': (w) => w.db.prepare("UPDATE team_agents SET paused_reason = 'persona_retired' WHERE id = 1").run(),
    'a lower cap': (w) => w.db.prepare('UPDATE team_agents SET monthly_cap_microusd = 1000 WHERE id = 1').run(),
    'another tool': (w) => w.db.prepare("UPDATE team_agents SET tool_grants_json = '[{}]' WHERE id = 1").run(),
    'the new sponsor lost their role': (w) => w.db.prepare("UPDATE user_company_links SET role_in_company = 'Member' WHERE user_id = ?").run(NIA),
    'the new sponsor left': (w) => w.db.prepare('DELETE FROM user_company_links WHERE user_id = ?').run(NIA),
  };
  for (const [what, change] of Object.entries(changes)) {
    const w = world();
    const uid = (await ask(w)).body.request.uid;
    before(w, () => change(w));
    is(await accept(w, uid), 409, 'revision_stale');
    assert.deepEqual([statuses(w)[0], agentRow(w).sponsor_user_id === NIA], ['pending', false], what);
    assert.ok(!events(w).includes('sponsor_changed'), what);
  }
  const w = world();
  before(w, () => changes['another sponsor'](w));
  is(await ask(w), 409, 'revision_stale');
  assert.deepEqual([statuses(w), agentRow(w).status], [[], 'active'], 'a stale request pauses nothing');
});

test('a direct sponsor change raises the revision, so the open request dies and the next one replaces it', async () => {
  const w = world();
  const first = (await ask(w)).body.request.uid;
  const put = await call(w, EVE, 'PUT', `/agents/${AG(1)}/sponsor`, { sponsor_uid: 'u-lee', reason: REASON });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(agentRow(w).assignment_revision, 2);
  is(await accept(w, first), 409, 'revision_stale');
  is(await accept(w, first, { revision: 2 }), 409, 'revision_stale');
  assert.deepEqual((await call(w, NIA, 'GET', '/reassignments')).body.items, []);
  is(await ask(w), 409, 'revision_stale');
  is(await ask(w, { sponsor_uid: 'u-poor' }), 409, 'revision_stale');
  assert.equal((await ask(w, { revision: 2 })).status, 201);
  assert.deepEqual(statuses(w), ['superseded', 'pending']);
});

test('the new sponsor accepts the scope and their own cap, never above the agent’s', async () => {
  const w = world();
  const uid = (await ask(w)).body.request.uid;
  is(await accept(w, uid, { accept_scope: undefined }), 400, 'scope_not_accepted');
  for (const cap of [undefined, 0, -1, 1.5, '5']) is(await accept(w, uid, { monthly_cap_microusd: cap }), 400, 'invalid_cap');
  is(await accept(w, uid, { monthly_cap_microusd: CAP + 1 }), 422, 'cap_above_agent');
  is(await accept(w, uid, { revision: undefined }), 400, 'revision_required');
  assert.equal(agentRow(w).sponsor_user_id, EVE);
  assert.equal((await accept(w, uid, { monthly_cap_microusd: CAP })).status, 200);
  assert.deepEqual(events(w), ['paused', 'sponsor_changed', 'resumed'], 'an unchanged cap is not logged as a change');
});

test('a declined agent stays paused; a cancelled one resumes only what the request paused', async () => {
  const w = world();
  const uid = (await ask(w)).body.request.uid;
  is(await call(w, NIA, 'POST', `/reassignments/${uid}/decline`, { reason: ' ' }), 400, 'reason_required');
  const said = await call(w, NIA, 'POST', `/reassignments/${uid}/decline`, { reason: 'No room this month' });
  assert.deepEqual([said.body.request.status, said.body.request.decline_reason, agentRow(w).status, agentRow(w).sponsor_user_id], ['declined', 'No room this month', 'paused', EVE]);
  is(await call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`), 409, 'not_open');
  assert.deepEqual((await call(w, NIA, 'GET', '/reassignments')).body.items, [], 'a declined request is off their list');
  await ask(w);
  await call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`);
  assert.equal(agentRow(w).status, 'paused', 'the second request found it paused, so cancelling it resumes nothing');
  assert.equal((await call(w, EVE, 'PATCH', `/agents/${AG(1)}`, { status: 'active' })).status, 200, 'its sponsor can resume it once nobody is being asked');

  await ask(w);
  assert.equal((await call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`)).status, 200);
  assert.equal(agentRow(w).status, 'active');
  // Paused by a person before the request: cancelling leaves it paused.
  w.db.prepare("UPDATE team_agents SET status = 'paused', paused_reason = 'manual' WHERE id = 1").run();
  await ask(w);
  await call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`);
  assert.deepEqual([agentRow(w).status, agentRow(w).paused_reason], ['paused', 'manual']);
  assert.equal(events(w).filter((k) => k === 'paused').length, 2, 'an agent already paused is not logged as paused again');
  const count = events(w).filter((k) => k === 'resumed').length;
  // Paused by the request, then retired by HQ meanwhile: cancelling does not undo HQ's pause or log a resume.
  w.db.prepare("UPDATE team_agents SET status = 'active', paused_reason = NULL WHERE id = 1").run();
  await ask(w);
  w.db.prepare("UPDATE team_agents SET paused_reason = 'persona_retired' WHERE id = 1").run();
  await call(w, EVE, 'DELETE', `/agents/${AG(1)}/reassignment`);
  assert.deepEqual([agentRow(w).paused_reason, events(w).filter((k) => k === 'resumed').length], ['persona_retired', count]);
});

test('accepting resumes an agent whose sponsor had left', async () => {
  const w = world();
  w.db.prepare("UPDATE team_agents SET status = 'paused', paused_reason = 'sponsor_left' WHERE id = 1").run();
  await accept(w, (await ask(w)).body.request.uid);
  assert.deepEqual([agentRow(w).sponsor_user_id, agentRow(w).status, agentRow(w).paused_reason], [NIA, 'active', null]);
});

test('accepting leaves a manual pause in place', async () => {
  const w = world();
  w.db.prepare("UPDATE team_agents SET status = 'paused', paused_reason = 'manual' WHERE id = 1").run();
  await accept(w, (await ask(w)).body.request.uid);
  assert.deepEqual([agentRow(w).sponsor_user_id, agentRow(w).status, agentRow(w).paused_reason], [NIA, 'paused', 'manual']);
});

test('the old sponsor’s tools are dropped only when the lead says so', async () => {
  const w = world();
  w.db.prepare("UPDATE team_agents SET tool_grants_json = '[{},{}]' WHERE id = 1").run();
  is(await ask(w), 422, 'sponsor_tools');
  const asked = await ask(w, { drop_tools: true });
  assert.equal(asked.body.request.tools_dropped, 2);
  await accept(w, asked.body.request.uid);
  assert.equal(agentRow(w).tool_grants_json, '[]');
  const w2 = world();
  const uid = (await ask(w2)).body.request.uid;
  w2.db.prepare("UPDATE team_agents SET tool_grants_json = '[{}]' WHERE id = 1").run();
  is(await accept(w2, uid), 409, 'tools_changed');
});

test('a sponsor change landing just before a proposal is kept stops it', async () => {
  // The change runs as the deciding statement is executed: after every check before it.
  const racing = (w: W, change: () => void) => {
    let done = false;
    const fire = (sql: string) => { if (!done && /UPDATE ai_rail_proposals\s+SET status = \?/.test(sql)) { done = true; change(); } };
    w.env.DB = new Proxy(w.DB, { get: (t, k) => (k === 'prepare'
      ? (sql: string) => { const s = t.prepare(sql); return new Proxy(s, { get: (x: any, m) => (m === 'bind' ? (...b: unknown[]) => { fire(sql); return x.bind(...b); } : typeof x[m] === 'function' ? x[m].bind(x) : x[m]) }); }
      : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    return () => done;
  };
  const moved = (w: W) => () => { w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 1').run(NIA); };
  const returned = (w: W) => () => { w.db.prepare("INSERT INTO team_agent_events (agent_id, actor_user_id, kind, created_at) VALUES (1, ?, 'sponsor_changed', datetime('now', '+1 minute'))").run(EVE); };
  for (const change of [moved, returned]) {
    for (const decision of ['accept', 'edit'] as const) {
      const w = world(); const p = (await draft(w))!;
      const fired = racing(w, change(w));
      is(await call(w, EVE, 'POST', `/queue/${p.uid}/decide`, { decision, payload: { text: 'y' } }), 409, 'approval_stale');
      const own = world(); const q = (await draft(own))!;
      const ownFired = racing(own, change(own));
      assert.equal(await decideRail(own.env, EVE, q.uid, decision, { text: 'y' }), null);
      assert.ok(fired() && ownFired(), 'the change landed inside the decision');
      for (const [x, uid] of [[w, p.uid], [own, q.uid]] as const) assert.equal((x.db.prepare('SELECT status FROM ai_rail_proposals WHERE uid = ?').get(uid) as any).status, 'proposed');
    }
  }
  // Discarding stays open to the queue, and an unmoved agent's proposal is kept with its decider, whatever happened to another agent.
  const w = world(); const p = (await draft(w))!;
  w.db.prepare("INSERT INTO team_agent_events (agent_id, actor_user_id, kind, created_at) VALUES (3, ?, 'sponsor_changed', datetime('now', '+1 minute'))").run(EVE);
  assert.equal((await call(w, EVE, 'POST', `/queue/${p.uid}/decide`, { decision: 'accept' })).status, 200);
  assert.deepEqual({ ...(w.db.prepare('SELECT status, decided_by_user_id AS by FROM ai_rail_proposals WHERE uid = ?').get(p.uid) as any) }, { status: 'accepted', by: EVE });
});

test('a proposal made for the old sponsor can be discarded, never approved, from the queue or by the old sponsor', async () => {
  const w = world();
  const [p1, p2, p3] = [await draft(w), await draft(w), await draft(w, 3)];
  await accept(w, (await ask(w)).body.request.uid);
  for (const decision of ['accept', 'edit']) is(await call(w, NIA, 'POST', `/queue/${p1.uid}/decide`, { decision, payload: { text: 'y' } }), 409, 'approval_stale');
  assert.equal(await decideRail(w.env, EVE, p1.uid, 'accept'), null, 'the member route is not a way round it');
  assert.equal((await call(w, NIA, 'POST', `/queue/${p1.uid}/decide`, { decision: 'discard' })).status, 200);
  assert.ok(await decideRail(w.env, EVE, p3.uid, 'accept'), 'another agent’s proposal is untouched');
  // The first sponsor back again: what was proposed before they left is still stale.
  w.db.prepare("UPDATE ai_rail_proposals SET created_at = datetime('now', '-1 hour') WHERE uid = ?").run(p2.uid);
  w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 1').run(EVE);
  is(await call(w, EVE, 'POST', `/queue/${p2.uid}/decide`, { decision: 'accept' }), 409, 'approval_stale');
  w.db.prepare("UPDATE team_agent_events SET created_at = datetime('now', '-2 hours') WHERE kind = 'sponsor_changed'").run();
  assert.equal((await call(w, EVE, 'POST', `/queue/${p2.uid}/decide`, { decision: 'accept' })).status, 200, 'one made after the last change can be approved');
});

test('the impact names each open task, keeps closed projects closed, and leaves holds with their payer', async () => {
  const w = world();
  // Project 7 is the company's, and Eve's own: Nia cannot open it.
  w.db.prepare("INSERT INTO projects (id, name, founder_id, company_id) VALUES (7, 'Solo', ?, 1)").run(100 + EVE);
  const waiting = task(w, 't-wait'); task(w, 't-solo', { project: 7 }); task(w, 't-done', { status: 'done' }); task(w, 't-ida', { agent: 3 }); task(w, 't-other', { agent: 2 });
  const p = await draft(w);
  w.db.prepare('UPDATE ai_rail_proposals SET task_id = ? WHERE uid = ?').run(waiting, p.uid);
  w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt) VALUES ('run-1', 1, ?, 1), ('run-3', 3, ?, 2)").run(waiting, waiting);
  const hold = w.db.prepare("INSERT INTO ai_budget_reservations (uid, user_id, day_key, month_key, included_microusd, topup_microusd, status, expires_at, execution_id) VALUES (?, ?, 'd', 'm', ?, ?, ?, '2099-01-01', ?)");
  hold.run('h1', EVE, 100, 20, 'pending', 'run-1'); hold.run('h2', EVE, 0, 5, 'review', 'run-1'); hold.run('h3', EVE, 0, 900, 'pending', 'run-3');
  const got = await call(w, EVE, 'GET', `/agents/${AG(1)}/reassignment?to=u-nia`);
  assert.equal(got.status, 200, JSON.stringify(got.body));
  assert.deepEqual(got.body.impact.tasks.map((t: any) => [t.uid, t.effect, t.new_sponsor_can_open]), [['t-wait', 'approval_stale', true], ['t-solo', 'pauses', false]]);
  assert.deepEqual(got.body.impact.held, [{ payer: { uid: 'u-eve', name: 'Eve' }, held_microusd: 125 }]);
  assert.deepEqual([got.body.impact.approvals_open, got.body.impact.hidden, got.body.impact.more, got.body.request], [1, 0, false, null]);
  const uid = (await ask(w)).body.request.uid;
  const seen = await call(w, NIA, 'GET', `/reassignments/${uid}`);
  assert.deepEqual([seen.body.impact.tasks.map((t: any) => t.uid), seen.body.impact.hidden], [['t-wait'], 1]);
  assert.doesNotMatch(JSON.stringify(seen.body), /t-solo|Solo/, 'a project the new sponsor cannot open is counted, not named');
  await accept(w, uid);
  assert.deepEqual((w.db.prepare('SELECT uid, user_id FROM ai_budget_reservations ORDER BY uid').all() as any[]).map((h) => [h.uid, h.user_id]), [['h1', EVE], ['h2', EVE], ['h3', EVE]]);
});

test('a support session reads a request and cannot decline it for the member', async () => {
  const w = world();
  const uid = (await ask(w)).body.request.uid;
  const decline = (support: boolean) => call(w, NIA, 'POST', `/reassignments/${uid}/decline`, { reason: 'Not now' }, false, support);
  assert.equal((await call(w, NIA, 'GET', `/reassignments/${uid}`, undefined, false, true)).status, 200);
  is(await decline(true), 403, 'support_read_only');
  assert.deepEqual(statuses(w), ['pending']);
  assert.equal((await decline(false)).status, 200);
});

test('an edit that read the agent before the accept is refused, and the accepted cap stands', async () => {
  // The rival runs as the edit's own UPDATE is executed: after everything it read.
  const racing = (w: W, change: () => unknown) => {
    let done = false;
    w.env.DB = new Proxy(w.DB, { get: (t, k) => (k === 'prepare'
      ? (sql: string) => { const st = t.prepare(sql); return !/UPDATE team_agents SET status = \?, paused_reason = \?, monthly/.test(sql) ? st : {
        bind: (...b: unknown[]) => ({ run: async () => { if (!done) { done = true; await change(); } return st.bind(...b).run(); } }) }; }
      : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    return () => done;
  };
  const edit = (w: W) => call(w, EVE, 'PATCH', `/agents/${AG(1)}`, { first_name: 'Vee' });
  const w = world();
  const uid = (await ask(w)).body.request.uid;
  const landed = racing(w, async () => assert.equal((await accept(w, uid, { monthly_cap_microusd: 1_000_000 })).status, 200));
  is(await edit(w), 409, 'agent_changed_meanwhile');
  assert.ok(landed());
  let a = agentRow(w);
  assert.deepEqual([a.sponsor_user_id, a.monthly_cap_microusd, a.status, a.paused_reason, a.first_name], [NIA, 1_000_000, 'active', null, 'Vesta']);
  // Each value it would write back is one it read, and so is the sponsor.
  for (const set of ['monthly_cap_microusd = 1000', "status = 'paused'", "paused_reason = 'manual'", `sponsor_user_id = ${LEE}`]) {
    const x = world();
    racing(x, () => x.db.prepare(`UPDATE team_agents SET ${set} WHERE id = 1`).run());
    is(await edit(x), 409, 'agent_changed_meanwhile');
    assert.equal(agentRow(x).first_name, 'Vesta', set);
  }
  // A lost edit logs nothing; one with no rival is kept, on a paused agent too.
  const y = world();
  racing(y, () => y.db.prepare('UPDATE team_agents SET monthly_cap_microusd = 1000 WHERE id = 1').run());
  is(await call(y, EVE, 'PATCH', `/agents/${AG(1)}`, { status: 'paused' }), 409, 'agent_changed_meanwhile');
  assert.deepEqual(events(y), []);
  y.env.DB = y.DB;
  assert.equal((await call(y, EVE, 'PATCH', `/agents/${AG(1)}`, { status: 'paused' })).status, 200);
  assert.equal((await edit(y)).status, 200);
  a = agentRow(y);
  assert.deepEqual([a.first_name, a.status, a.paused_reason], ['Vee', 'paused', 'manual']);
});

test('a run still going ends with the sponsor it was charged to, and its task opens again', async () => {
  const ways: Record<string, (w: W) => Promise<unknown>> = {
    accept: async (w) => assert.equal((await accept(w, (await ask(w)).body.request.uid)).status, 200),
    direct: async (w) => assert.equal((await call(w, EVE, 'PUT', `/agents/${AG(1)}/sponsor`, { sponsor_uid: 'u-nia', reason: REASON })).status, 200),
  };
  for (const [what, change] of Object.entries(ways)) {
    const w = world();
    const ids = Object.fromEntries((['running', 'admitted', 'waiting_decision', 'done'] as const).map((s) => [s, task(w, `t-${s}`, { status: s === 'waiting_decision' || s === 'done' ? s : 'in_progress' })]));
    const idle = task(w, 't-idle', { status: 'in_progress' }), ida = task(w, 't-ida', { agent: 3, status: 'in_progress' });
    w.db.prepare("UPDATE scope_tasks SET scope_kind = 'project', company_id = NULL, project_id = 7, board_column = 'in_progress' WHERE id = ?").run(ids.running);
    // Two lanes, so both live states are held at once.
    const run = w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, lane, ended_at) VALUES (?, ?, ?, 1, ?, ?, ?)");
    run.run('run-running', 1, ids.running, 'running', 0, null); run.run('run-admitted', 1, ids.admitted, 'admitted', 1, null);
    run.run('run-waiting', 1, ids.waiting_decision, 'waiting_decision', 0, null); run.run('run-done', 1, ids.done, 'done', 0, '2026-01-01');
    run.run('run-ida', 3, ida, 'running', 0, null);
    if (what === 'accept') {
      const seen = await call(w, EVE, 'GET', `/agents/${AG(1)}/reassignment`);
      assert.deepEqual(seen.body.impact.tasks.map((t: any) => [t.uid, t.effect]),
        [['t-running', 'run_ends'], ['t-admitted', 'run_ends'], ['t-waiting_decision', 'pauses'], ['t-idle', 'pauses']]);
    }
    const told: unknown[] = [];
    w.env.AGENT_SCOPE = { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => { const b: any = await r.json(); told.push([new URL(r.url).pathname, b.run.run_uid, b.run.status]); return Response.json({ ok: true }); } }) };
    await change(w);
    assert.deepEqual(told, [['/track', 'run-running', 'cancelled'], ['/track', 'run-admitted', 'cancelled']], `${what}: the live board drops both`);
    const runs = w.db.prepare('SELECT uid, status, refusal, ended_at IS NOT NULL AS ended, json_array_length(steps_json) AS lines FROM agent_task_runs ORDER BY id').all().map((r) => Object.values(r as object));
    assert.deepEqual(runs, [
      ['run-running', 'cancelled', 'sponsor_changed', 1, 1], ['run-admitted', 'cancelled', 'sponsor_changed', 1, 1],
      ['run-waiting', 'waiting_decision', null, 0, 0], ['run-done', 'done', null, 1, 0], ['run-ida', 'running', null, 0, 0],
    ], what);
    const st = (id: number) => (w.db.prepare('SELECT status, board_column AS col FROM scope_tasks WHERE id = ?').get(id) as any);
    assert.deepEqual([ids.running, ids.admitted, ids.waiting_decision, ids.done, idle, ida].map((id) => st(id).status), ['open', 'open', 'waiting_decision', 'done', 'in_progress', 'in_progress'], what);
    assert.deepEqual([st(ids.running).col, st(ids.admitted).col], ['ready', null], what);
  }
  // A refused accept, and a direct change that lost, end nothing.
  const w = world(); const t = task(w, 't-run', { status: 'in_progress' });
  w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES ('run-1', 1, ?, 1, 'running')").run(t);
  const live = () => (w.db.prepare("SELECT status FROM agent_task_runs WHERE uid = 'run-1'").get() as any).status + (w.db.prepare('SELECT status FROM scope_tasks WHERE id = ?').get(t) as any).status;
  const uid = (await ask(w)).body.request.uid;
  before(w, () => w.db.prepare('UPDATE team_agents SET monthly_cap_microusd = 1000 WHERE id = 1').run());
  is(await accept(w, uid), 409, 'revision_stale');
  assert.equal(live(), 'runningin_progress');
  // Two accepts at once: the loser leaves a run the new sponsor has already started.
  const w2 = world(); const own = task(w2, 't-own', { status: 'in_progress' }), twice = (await ask(w2)).body.request.uid;
  before(w2, async () => {
    assert.equal((await accept(w2, twice)).status, 200);
    w2.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES ('run-own', 1, ?, 1, 'running')").run(own);
  });
  is(await accept(w2, twice), 409, 'not_open');
  assert.deepEqual([(w2.db.prepare("SELECT status FROM agent_task_runs WHERE uid = 'run-own'").get() as any).status, (w2.db.prepare('SELECT status FROM scope_tasks WHERE id = ?').get(own) as any).status], ['running', 'in_progress']);
  // A rival gave it to Lee, or to Nia by way of Lee: this change lost, so it ends nothing.
  for (const rival of [[LEE], [EVE, LEE, NIA]]) {
    w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 1').run(EVE);
    before(w, () => { for (const id of rival) w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 1').run(id); });
    is(await call(w, EVE, 'PUT', `/agents/${AG(1)}/sponsor`, { sponsor_uid: 'u-nia', reason: REASON }), 409, 'sponsor_changed_meanwhile');
    assert.equal(live(), 'runningin_progress');
  }
});

test('the preview shows the active schedule and the month’s spend, and only counts work on a project the reader cannot open', async () => {
  const w = world();
  w.db.prepare("INSERT INTO projects (id, name, founder_id, company_id) VALUES (7, 'Solo', ?, 1)").run(100 + EVE);
  w.db.prepare("INSERT INTO pitch_decks (id, project_id, title, slides) VALUES (70, 7, 'Solo deck', '[]')").run();
  const duty = w.db.prepare("INSERT INTO agent_duties (uid, agent_id, kind, template_key, title, cadence, weekday, hour_utc, minute_utc, zone, local_time, skill_id, skill_version, target_kind, target_id, next_due_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2099-01-05 08:00:00', ?)");
  duty.run('d-daily', 1, 'duty', 'cfo.a', 'Runway note', 'daily', null, 8, 0, null, null, null, null, null, null, 'active');
  duty.run('d-deck', 1, 'session', null, 'Review · Solo deck', 'weekly', 1, 7, 30, 'Europe/Paris', '08:30', 1, 1, 'deck', '70', 'active');
  duty.run('d-paused', 1, 'duty', 'cfo.b', 'Paused', 'daily', null, 8, 0, null, null, null, null, null, null, 'paused');
  duty.run('d-ida', 3, 'duty', 'ceo.a', 'Ida’s', 'daily', null, 8, 0, null, null, null, null, null, null, 'active');
  w.db.prepare("INSERT INTO ai_usage_logs (task, model, agent_id, charged_microusd) VALUES ('t', 'm', 1, 700), ('t', 'm', 1, 50), ('t', 'm', 3, 9000)").run();
  const lead = await call(w, EVE, 'GET', `/agents/${AG(1)}/reassignment?to=u-nia`);
  assert.equal(lead.status, 200, JSON.stringify(lead.body));
  assert.deepEqual(lead.body.impact.duties.map((d: any) => [d.uid, d.title, d.cadence, d.weekday, d.time, d.zone, d.new_sponsor_can_open]),
    [['d-daily', 'Runway note', 'daily', null, '08:00', 'UTC', true], ['d-deck', 'Review · Solo deck', 'weekly', 1, '08:30', 'Europe/Paris', false]]);
  assert.deepEqual([lead.body.impact.duties_hidden, lead.body.impact.month_spend], [0, { available: true, value_microusd: 750 }]);
  const uid = (await ask(w)).body.request.uid;
  const seen = await call(w, NIA, 'GET', `/reassignments/${uid}`);
  assert.deepEqual([seen.body.impact.duties.map((d: any) => d.uid), seen.body.impact.duties_hidden], [['d-daily'], 1]);
  assert.doesNotMatch(JSON.stringify(seen.body), /d-deck|Solo/);
  w.db.prepare('UPDATE ai_usage_logs SET charged_microusd = NULL WHERE agent_id = 1').run();
  assert.deepEqual((await call(w, NIA, 'GET', `/reassignments/${uid}`)).body.impact.month_spend, { available: false }, 'an unknown spend is never 0');
  w.db.exec('ALTER TABLE agent_duties RENAME TO gone');
  is(await call(w, NIA, 'GET', `/reassignments/${uid}`), 503, 'impact_unreadable');
});

test('a task draft or a plan made for the old sponsor cannot be accepted by its own route either', async () => {
  const setup = async () => {
    const w = world();
    w.db.prepare("INSERT INTO projects (id, name, founder_id) VALUES (7, 'Solo', ?)").run(100 + EVE);
    w.db.prepare("INSERT INTO team_agents (id, uid, scope_kind, project_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by) VALUES (7, ?, 'project', 7, 'cfo', 'Pia', 'm', ?, ?, ?)").run(AG(7), EVE, CAP, EVE);
    w.db.prepare("INSERT INTO scope_goals (id, uid, scope_kind, project_id, title, created_by) VALUES (5, 'g-5', 'project', 7, 'Goal', ?)").run(EVE);
    const eve = w.db.prepare('SELECT * FROM users WHERE id = ?').get(EVE) as any;
    const s: any = { kind: 'project', id: 7, ref: '7', name: 'Solo', company_id: null, founder_id: 100 + EVE };
    const plan = { items: [{ title: 'One', module: null, suggested_assignee: { person: null }, depends_on: [], due_in_days: null }], dropped: [] };
    const p = (await proposeRail(w.env, { userId: EVE, page: '/team', option: 'propose:goal-plan', record: 'goal:g-5', kind: 'draft', payload: { goal: 'g-5', plan }, agentId: 7 } as any))!;
    const goal = w.db.prepare('SELECT * FROM scope_goals WHERE id = 5').get() as any;
    return { w, s, eve, d: await proposeTaskDraft(w.env, 7, { title: 'Reconcile' }), p, goal };
  };
  type X = Awaited<ReturnType<typeof setup>>;
  const draftCode = (x: X) => acceptDraft(x.w.env, x.s, x.d, x.eve).then(() => 'ok', (e: any) => e.code ?? String(e));
  const planCode = async (x: X) => { const r: any = await acceptPlan(x.w.env, x.s, x.goal, x.p.uid, {}, x.eve); return r.ok ? 'ok' : r.code; };
  const tasks = (x: X) => (x.w.db.prepare('SELECT COUNT(*) AS n FROM scope_tasks').get() as any).n;
  const move = (x: X) => { x.w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = 7').run(NIA); };
  const seen = await setup(); move(seen);
  assert.deepEqual([await draftCode(seen), await planCode(seen), tasks(seen)], ['approval_stale', 'approval_stale', 0]);
  assert.equal((await discardDraft(seen.w.env, seen.s, seen.d, { reason: 'Old' }, seen.eve)).status, 'discarded');
  const back = await setup(); // the first sponsor again, after someone else
  back.w.db.prepare("INSERT INTO team_agent_events (agent_id, actor_user_id, kind, created_at) VALUES (7, ?, 'sponsor_changed', datetime('now', '+1 minute'))").run(EVE);
  assert.deepEqual([await draftCode(back), await planCode(back), tasks(back)], ['approval_stale', 'approval_stale', 0]);
  // The sponsor changes as the claim is executed.
  for (const code of [draftCode, planCode]) {
    const x = await setup(); let done = false;
    const fire = (sql: string) => { if (!done && /UPDATE ai_rail_proposals SET status = \?/.test(sql)) { done = true; move(x); } };
    x.w.env.DB = new Proxy(x.w.DB, { get: (t, k) => (k === 'prepare' ? (sql: string) => { fire(sql); return t.prepare(sql); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    assert.deepEqual([await code(x), done, tasks(x)], ['approval_stale', true, 0]);
  }
  const fine = await setup();
  assert.deepEqual([await draftCode(fine), await planCode(fine), tasks(fine)], ['ok', 'ok', 2]);
});

test('an impact that cannot be read says so, and never answers an empty list', async () => {
  const w = world();
  w.db.exec('DROP TABLE agent_task_runs');
  is(await call(w, EVE, 'GET', `/agents/${AG(1)}/reassignment`), 503, 'impact_unreadable');
});

test('off with the team agents switch', async () => {
  const w = world(); w.env.TEAM_AGENTS_ENABLED = 'false';
  for (const [m, p] of [['GET', '/reassignments'], ['GET', '/reassignments/x'], ['POST', '/reassignments/x/accept'], ['GET', `/agents/${AG(1)}/reassignment`]] as const) {
    is(await call(w, EVE, m, p, m === 'POST' ? {} : undefined, true), 404, 'team_agents_off');
  }
});
