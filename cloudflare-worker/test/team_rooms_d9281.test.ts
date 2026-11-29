/**
 * D9281 (#9281) — team rooms: one room per company and one per project, with membership re-read on every request.
 *
 * What the issue's "Done when" asks the tests to cover:
 *   - a company-only member, a project-only member, and a person in both;
 *   - a removed member;
 *   - an agent from a sibling project;
 *   - history per decision 3 (a new member reads the room from its first message).
 * Plus the owner's other answers (one room per space; a member deletes only their own messages; a removed author
 * stays named, marked "no longer on this team"), the audience line, the posting limit, staff and support sessions,
 * and the migration's company-XOR-project CHECK and project cascade.
 *
 * The real migrated schema (`_schema_once.mjs`). Every name and id here is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/team_rooms_d9281.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import teamRooms from '../src/routes/team_rooms.ts';
import { audienceLine, postAgentMessage, POSTS_PER_MINUTE } from '../src/services/teamRooms.ts';

const JWT_SECRET = ['synthetic', '9281', 'team', 'rooms', 'not', 'a', 'credential'].join('-');
const COMPANY = 41, OTHER_COMPANY = 42, ATLAS = 5, SIBLING = 7;
// Ada is in the company only; Ben is on Atlas only; Cy is in the company and owns Atlas; Dee is a stranger;
// Eve joins Atlas late; Hal is an admin on no team.
const HAL = 1, ADA = 2, BEN = 3, CY = 4, DEE = 5, EVE = 6;
const ATLAS_AGENT = 71, SIBLING_AGENT = 72, COMPANY_AGENT = 73;

function world() {
  const db = openSchema();
  const user = db.prepare('INSERT INTO users (id, uid, role, founder_id, name, display_name, email, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)');
  user.run(HAL, 'u-hal', 'admin', null, 'Hal Staff', null, 'hal@example.invalid');
  user.run(ADA, 'u-ada', 'founder', null, 'Ada Company', null, 'ada@example.invalid');
  user.run(BEN, 'u-ben', 'founder', null, 'Ben Project', 'Ben P.', 'ben@example.invalid');
  user.run(CY, 'u-cy', 'founder', 100, 'Cy Both', null, 'cy@example.invalid');
  user.run(DEE, 'u-dee', 'founder', null, 'Dee Stranger', null, 'dee@example.invalid');
  user.run(EVE, 'u-eve', 'founder', null, 'Eve Late', null, 'eve@example.invalid');
  db.prepare('INSERT INTO company_profiles (id, uid, company_name) VALUES (?, ?, ?), (?, ?, ?)').run(COMPANY, 'co-41', 'Synthetic Holdings', OTHER_COMPANY, 'co-42', 'Synthetic Other');
  db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?), (?, ?, ?)').run('l1', COMPANY, ADA, 'l2', COMPANY, CY);
  db.prepare('INSERT INTO projects (id, name, founder_id, company_id) VALUES (?, ?, ?, ?), (?, ?, ?, ?)')
    .run(ATLAS, 'Project Atlas', 100, COMPANY, SIBLING, 'Project Sibling', 101, COMPANY);
  db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(ATLAS, BEN);
  const agent = db.prepare(
    `INSERT INTO team_agents (id, uid, scope_kind, company_id, project_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by)
     VALUES (?, ?, ?, ?, ?, 'analyst', ?, 'synthetic-model', ?, 1000000, ?)`,
  );
  agent.run(ATLAS_AGENT, 'agent-atlas', 'project', null, ATLAS, 'Iris', CY, CY);
  agent.run(SIBLING_AGENT, 'agent-sibling', 'project', null, SIBLING, 'Juno', CY, CY);
  agent.run(COMPANY_AGENT, 'agent-company', 'company', COMPANY, null, 'Kit', CY, CY);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  const app = new Hono<any>().route('/api/team-rooms', teamRooms);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  return { db, env, app };
}
type W = ReturnType<typeof world>;

async function call(w: W, who: number, method: string, path: string, body?: unknown, claims: Record<string, unknown> = {}) {
  const jwt = await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await w.app.request(`/api/team-rooms${path}`, {
    method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, w.env);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function open(w: W, who: number, scope: 'company' | 'project', id: number) {
  const r = await call(w, who, 'POST', '', { scope, id });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  return r.body.room.uid as string;
}
const post = (w: W, who: number, uid: string, body: string, mentions?: string[]) =>
  call(w, who, 'POST', `/${uid}/messages`, mentions ? { body, mentions } : { body });
const read = (w: W, who: number, uid: string, q = '') => call(w, who, 'GET', `/${uid}/messages${q}`);

test('a company-only member is in the company room and not in a project room under it', async () => {
  // Mutation checked: memberSpace skipping the people test → Hal (admin) reads Atlas.
  const w = world();
  try {
    const company = await open(w, ADA, 'company', COMPANY);
    assert.equal((await post(w, ADA, company, 'Company-wide note')).status, 201);
    const atlas = await open(w, CY, 'project', ATLAS);
    assert.deepEqual([(await read(w, ADA, company)).status, (await read(w, ADA, company)).body.messages.length], [200, 1]);
    const list = await call(w, ADA, 'GET', `?scope=project&id=${ATLAS}`);
    assert.deepEqual([list.status, list.body.error], [403, 'space_not_member']);
    const r = await read(w, ADA, atlas);
    assert.deepEqual([r.status, r.body.error], [404, 'room_not_found']);
    assert.equal((await post(w, ADA, atlas, 'nope')).status, 404);
    // Staff: an admin may read any project through canAccessProject, but is not on Atlas's team.
    assert.deepEqual([(await read(w, HAL, atlas)).status, (await call(w, HAL, 'GET', `?scope=project&id=${ATLAS}`)).status], [404, 403]);
    assert.equal((await read(w, DEE, company)).status, 404);
  } finally { w.db.close(); }
});

test('a project-only member is in the project room and not in its company room', async () => {
  // Mutation checked: readTeam's project branch dropping project_members → Ben is refused Atlas.
  const w = world();
  try {
    const atlas = await open(w, BEN, 'project', ATLAS);
    assert.equal((await post(w, BEN, atlas, 'Atlas standup')).status, 201);
    const company = await open(w, ADA, 'company', COMPANY);
    assert.equal((await read(w, BEN, atlas)).body.messages[0].body, 'Atlas standup');
    assert.deepEqual([(await read(w, BEN, company)).status, (await call(w, BEN, 'POST', '', { scope: 'company', id: COMPANY })).status], [404, 403]);
  } finally { w.db.close(); }
});

test('a person in both reads two separate rooms, each with its own messages and audience', async () => {
  // Mutation checked: roomOfSpace ignoring the space → Atlas opens the company's room; readTeam counting removed
  // agents → Kit still counts; audienceLine's singular dropped → "1 agents"; the owner branch dropped → Cy is refused.
  const w = world();
  try {
    const company = await open(w, CY, 'company', COMPANY);
    const atlas = await open(w, CY, 'project', ATLAS);
    assert.notEqual(company, atlas);
    await post(w, CY, company, 'In the company');
    await post(w, CY, atlas, 'In Atlas');
    const c = await read(w, CY, company), a = await read(w, CY, atlas);
    assert.deepEqual(c.body.messages.map((m: any) => m.body), ['In the company']);
    assert.deepEqual(a.body.messages.map((m: any) => m.body), ['In Atlas']);
    // Company: Ada and Cy, and Kit. Atlas: Cy (owner) and Ben, and Iris; the sibling's Juno is in neither.
    assert.deepEqual(c.body.room.audience, { people: 2, agents: 1, line: '2 people, 1 agent' });
    assert.deepEqual(a.body.room.audience, { people: 2, agents: 1, line: '2 people, 1 agent' });
    assert.equal(a.body.room.name, 'Everyone in Project Atlas');
    assert.deepEqual(a.body.room.space, { scope: 'project', id: ATLAS, name: 'Project Atlas' });
    w.db.prepare("UPDATE team_agents SET status = 'removed' WHERE id = ?").run(COMPANY_AGENT);
    assert.equal((await read(w, CY, company)).body.room.audience.line, '2 people, 0 agents');
    // One room per space: opening it again returns the same room.
    const again = await call(w, ADA, 'POST', '', { scope: 'company', id: COMPANY });
    assert.deepEqual([again.status, again.body.created, again.body.room.uid], [200, false, company]);
    const listed = await call(w, ADA, 'GET', `?scope=company&id=${COMPANY}`);
    assert.deepEqual(listed.body.rooms.map((r: any) => r.uid), [company]);
    assert.equal(audienceLine(1, 1), '1 person, 1 agent');
    assert.equal(audienceLine(3, 2), '3 people, 2 agents');
  } finally { w.db.close(); }
});

test('a removed member reads 404, as a stranger does, and their messages keep their name', async () => {
  // Mutation checked: readTeam ignoring project_members.status → Ben still reads; publicMessage not reading the team
  // → Ben's message reads as on the team; authorName ignoring display_name → the stored name is not "Ben P."; the
  // company's is_active filter dropped → the disabled account still counts.
  const w = world();
  try {
    const atlas = await open(w, CY, 'project', ATLAS);
    assert.equal((await post(w, BEN, atlas, 'Before I left')).status, 201);
    w.db.prepare("UPDATE project_members SET status = 'removed', removed_at = datetime('now') WHERE project_id = ? AND user_id = ?").run(ATLAS, BEN);
    w.db.prepare("UPDATE users SET display_name = 'Renamed Later' WHERE id = ?").run(BEN);
    const gone = await read(w, BEN, atlas);
    assert.deepEqual([gone.status, gone.body.error], [404, 'room_not_found']);
    const stranger = await read(w, DEE, atlas);
    assert.deepEqual([stranger.status, stranger.body], [gone.status, gone.body], 'a former member reads what a stranger reads');
    assert.equal((await post(w, BEN, atlas, 'Still here?')).status, 404);
    const seen = (await read(w, CY, atlas)).body.messages[0];
    assert.deepEqual(seen.author, { kind: 'human', name: 'Ben P.', on_team: false, note: 'no longer on this team', is_you: false });
    assert.equal(seen.body, 'Before I left');
    // An account that is disabled is off the team too.
    w.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(ADA);
    const company = await open(w, CY, 'company', COMPANY);
    assert.equal((await read(w, CY, company)).body.room.audience.people, 1);
  } finally { w.db.close(); }
});

test('an agent from a sibling project neither posts in nor can be mentioned in a project room', async () => {
  // Mutation checked: readTeam's scope filter dropped → Juno posts in Atlas; checkMentions accepting any uid →
  // the sibling mention is stored; postAgentMessage accepting a paused agent → the paused post lands.
  const w = world();
  try {
    const atlas = await open(w, CY, 'project', ATLAS);
    assert.deepEqual(await postAgentMessage(w.env, atlas, SIBLING_AGENT, 'From the sibling'), { ok: false, code: 'agent_not_in_room' });
    assert.deepEqual(await postAgentMessage(w.env, atlas, COMPANY_AGENT, 'From the company'), { ok: false, code: 'agent_not_in_room' });
    const sibling = await post(w, CY, atlas, '@Juno look', ['agent-sibling']);
    assert.deepEqual([sibling.status, sibling.body.error], [400, 'mention_not_in_room']);
    const own = await post(w, CY, atlas, '@Iris look', ['agent-atlas']);
    assert.deepEqual([own.status, own.body.message.mentions], [201, ['agent-atlas']]);
    const r = await postAgentMessage(w.env, atlas, ATLAS_AGENT, 'Looked.', [{ kind: 'project', id: ATLAS }]);
    assert.equal(r.ok, true);
    w.db.prepare("UPDATE team_agents SET status = 'paused' WHERE id = ?").run(ATLAS_AGENT);
    assert.deepEqual(await postAgentMessage(w.env, atlas, ATLAS_AGENT, 'Paused'), { ok: false, code: 'agent_not_in_room' });
    assert.equal((await post(w, CY, atlas, '@Iris', ['agent-atlas'])).body.error, 'mention_not_in_room');
    w.db.prepare("UPDATE team_agents SET status = 'removed' WHERE id = ?").run(ATLAS_AGENT);
    const agentMsg = (await read(w, CY, atlas)).body.messages.find((m: any) => m.author.kind === 'agent');
    assert.deepEqual(agentMsg.author, { kind: 'agent', name: 'Iris', on_team: false, note: 'no longer on this team', is_you: false });
    assert.deepEqual(agentMsg.cites, [{ kind: 'project', id: ATLAS }]);
    assert.equal((await post(w, CY, atlas, 'x', ['a', 'b', 'c', 'd', 'e', 'f'])).body.error, 'mentions_invalid');
  } finally { w.db.close(); }
});

test('a new member reads the whole history, from the first message, a page at a time', async () => {
  // Mutation checked: pageMessages ordering ascending → the first page is the oldest; next_before always null →
  // the second page cannot be asked for; a before uid from another room accepted → before_invalid is not sent.
  const w = world();
  try {
    const atlas = await open(w, CY, 'project', ATLAS);
    for (let i = 1; i <= 5; i++) assert.equal((await post(w, CY, atlas, `m${i}`)).status, 201);
    assert.equal((await read(w, EVE, atlas)).status, 404, 'not yet a member');
    w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(ATLAS, EVE);
    const first = await read(w, EVE, atlas, '?limit=2');
    assert.deepEqual(first.body.messages.map((m: any) => m.body), ['m4', 'm5']);
    const second = await read(w, EVE, atlas, `?limit=2&before=${first.body.next_before}`);
    assert.deepEqual(second.body.messages.map((m: any) => m.body), ['m2', 'm3']);
    const last = await read(w, EVE, atlas, `?limit=2&before=${second.body.next_before}`);
    assert.deepEqual([last.body.messages.map((m: any) => m.body), last.body.next_before], [['m1'], null]);
    const company = await open(w, CY, 'company', COMPANY);
    const elsewhere = (await post(w, CY, company, 'company')).body.message.uid;
    assert.equal((await read(w, EVE, atlas, `?before=${elsewhere}`)).body.error, 'before_invalid');
  } finally { w.db.close(); }
});

test('a member deletes only their own message; its body is cleared and its place kept', async () => {
  // Mutation checked: the author test dropped → Ben deletes Cy's message; the body kept on delete → it still reads.
  const w = world();
  try {
    const atlas = await open(w, CY, 'project', ATLAS);
    const mine = (await post(w, BEN, atlas, 'Typo here')).body.message.uid;
    const theirs = (await post(w, CY, atlas, 'Keep this')).body.message.uid;
    const refused = await call(w, BEN, 'DELETE', `/${atlas}/messages/${theirs}`);
    assert.deepEqual([refused.status, refused.body.error], [403, 'message_not_yours']);
    assert.equal((await call(w, BEN, 'DELETE', `/${atlas}/messages/${mine}`)).status, 200);
    const msgs = (await read(w, CY, atlas)).body.messages;
    assert.deepEqual(msgs.map((m: any) => [m.body, m.deleted]), [[null, true], ['Keep this', false]]);
    const stored = w.db.prepare('SELECT body, deleted_at FROM team_room_messages WHERE uid = ?').get(mine) as any;
    assert.equal(stored.body, null);
    assert.ok(stored.deleted_at);
    assert.equal((await call(w, BEN, 'DELETE', `/${atlas}/messages/nosuch`)).body.error, 'message_not_found');
  } finally { w.db.close(); }
});

test('posting is checked and limited; a support session reads but never writes', async () => {
  // Mutation checked: the rate test dropped → the 21st post lands; the count not keyed by author → Ben is limited by
  // Cy; writeRefusal dropped → the support session posts; the length test dropped → the long body is a 500.
  const w = world();
  try {
    const atlas = await open(w, CY, 'project', ATLAS);
    assert.equal((await post(w, CY, atlas, '   ')).body.error, 'message_empty');
    assert.equal((await post(w, CY, atlas, 'x'.repeat(4001))).body.error, 'message_too_long');
    for (let i = 0; i < POSTS_PER_MINUTE; i++) assert.equal((await post(w, CY, atlas, `p${i}`)).status, 201);
    const limited = await post(w, CY, atlas, 'one too many');
    assert.deepEqual([limited.status, limited.body.error], [429, 'room_rate_limited']);
    assert.equal((await post(w, BEN, atlas, 'Ben is not limited by Cy')).status, 201);
    const support = { impersonated_by: HAL };
    assert.equal((await call(w, BEN, 'GET', `/${atlas}/messages`, undefined, support)).status, 200);
    const refused = await call(w, BEN, 'POST', `/${atlas}/messages`, { body: 'as Ben' }, support);
    assert.deepEqual([refused.status, refused.body.error], [403, 'support_session_refused']);
    assert.equal((await call(w, BEN, 'POST', '', { scope: 'project', id: ATLAS }, support)).status, 403);
    assert.equal((await call(w, CY, 'POST', '', { scope: 'team', id: 1 })).body.error, 'space_invalid');
    assert.equal((await call(w, CY, 'POST', '', { scope: 'company', id: COMPANY, name: '' })).body.error, 'room_name_invalid');
  } finally { w.db.close(); }
});

test('the migration holds company XOR project, one live room per space, and a project room goes with its project', async () => {
  // Mutation checked: the XOR CHECK removed → both inserts land; ON DELETE CASCADE removed → the room outlives Atlas.
  const w = world();
  try {
    const ins = w.db.prepare('INSERT INTO team_rooms (uid, scope_kind, company_id, project_id, name, created_by) VALUES (?, ?, ?, ?, ?, ?)');
    assert.throws(() => ins.run('r-both', 'project', COMPANY, ATLAS, 'Both', CY), /CHECK/);
    assert.throws(() => ins.run('r-none', 'company', null, null, 'None', CY), /CHECK/);
    const atlas = await open(w, CY, 'project', ATLAS);
    assert.throws(() => ins.run('r-two', 'project', null, ATLAS, 'Second', CY), /UNIQUE/);
    await post(w, CY, atlas, 'goes with the project');
    w.db.exec('PRAGMA foreign_keys = ON;');
    w.db.prepare('DELETE FROM project_members WHERE project_id = ?').run(ATLAS);
    w.db.prepare('DELETE FROM team_agents WHERE project_id = ?').run(ATLAS);
    w.db.prepare('DELETE FROM projects WHERE id = ?').run(ATLAS);
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM team_rooms').get() as any).n, 0);
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM team_room_messages').get() as any).n, 0);
  } finally { w.db.close(); }
});
