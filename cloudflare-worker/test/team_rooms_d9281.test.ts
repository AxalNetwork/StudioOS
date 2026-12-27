/**
 * D9281 (#9281) — team rooms: one shared room per company and per project, membership re-read on every read.
 *
 * What the issue's "Done when" asks the tests to cover:
 *   - a company-only member, a project-only member, and a person in both;
 *   - a removed member;
 *   - an agent from a sibling project;
 *   - history per decision 2 of the issue (the owner's answer 3: full history, a new member reads from the start).
 * Plus the owner's other answers: one room per space, a member deletes only their own message, and a removed
 * author stays named, marked "no longer on this team". And the migration's shape: company XOR project, one room per
 * space, a message's author kind.
 *
 * Real SQLite: the users fixture and this issue's migration, read from its file. Every name and id is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/team_rooms_d9281.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiBudgetFixture } from './_ai_budget_fixture.mjs';
import { createJWT } from '../src/auth.ts';
import teamRooms from '../src/routes/team_rooms.ts';
import { POSTS_PER_MINUTE, audienceLine, eraseRoomAuthorship, parseCites } from '../src/services/teamRooms.ts';

const SQL_9281 = readFileSync(new URL('../sql/migrations/202611291039_9281_team_rooms.sql', import.meta.url), 'utf8');

const JWT_SECRET = 'unit-test-jwt-secret-9281-rooms-abcdef';
// OWNER founds project OWN in COMPANY. COMPANY_ONLY is linked to the company and is in no project; PROJECT_ONLY is
// an accepted member of OWN and not linked to the company; BOTH is both; LEAVER is an accepted member of OWN until a
// test removes them; STRANGER is in nothing.
// ADMIN (user 1, the fixture's admin) is on no team; INVESTOR holds only the investor licence and is on OWN's roster.
const ADMIN = 1, OWNER = 2, COMPANY_ONLY = 4, PROJECT_ONLY = 5, BOTH = 6, LEAVER = 7, STRANGER = 8, INVESTOR = 3;
const COMPANY = 41, FOUNDER = 9, OWN = 5, SIBLING = 7;
// Agents: 1 is OWN's, 2 is the sibling project's, 3 is the company's, 4 was OWN's and is removed.
const AGENT_OWN = 1, AGENT_SIBLING = 2, AGENT_COMPANY = 3, AGENT_REMOVED = 4;

function world() {
  const { DB, db } = aiBudgetFixture();
  db.exec(`
    ALTER TABLE users ADD COLUMN founder_id INTEGER;
    ALTER TABLE users ADD COLUMN display_name TEXT;
    UPDATE users SET founder_id = ${FOUNDER}, name = 'Synthetic Owner' WHERE id = ${OWNER};
    UPDATE users SET name = 'Synthetic Leaver' WHERE id = ${LEAVER};
    CREATE TABLE user_sessions (jti TEXT, user_id INTEGER, factor TEXT, revoked_at TEXT, step_up_due_at TEXT, last_seen_at TEXT);
    INSERT INTO user_sessions (jti, user_id) SELECT 'jti-' || id, id FROM users WHERE id <= 10;
    CREATE TABLE company_profiles (id INTEGER PRIMARY KEY, company_name TEXT, archived_at TEXT);
    INSERT INTO company_profiles (id, company_name) VALUES (${COMPANY}, 'Synthetic Holdings'), (99, 'Synthetic Elsewhere');
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, founder_id INTEGER, company_id INTEGER, deleted_at TEXT);
    INSERT INTO projects (id, name, founder_id, company_id) VALUES
      (${OWN}, 'Project Atlas', ${FOUNDER}, ${COMPANY}),
      (${SIBLING}, 'Project Sibling', 77, ${COMPANY});
    CREATE TABLE user_company_links (user_id INTEGER, company_id INTEGER);
    -- User 10 is linked to another company only, so a company audience that ignored its company would count them.
    INSERT INTO user_company_links VALUES (${OWNER}, ${COMPANY}), (${COMPANY_ONLY}, ${COMPANY}), (${BOTH}, ${COMPANY}), (10, 99);
    CREATE TABLE project_members (id INTEGER PRIMARY KEY, project_id INTEGER, user_id INTEGER, role TEXT, status TEXT);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES
      (${OWN}, ${PROJECT_ONLY}, 'cofounder', 'accepted'),
      (${OWN}, ${BOTH}, 'cofounder', 'accepted'),
      (${OWN}, ${LEAVER}, 'cofounder', 'accepted'),
      (${OWN}, ${INVESTOR}, 'advisor', 'accepted');
    CREATE TABLE team_agents (id INTEGER PRIMARY KEY, scope_kind TEXT, company_id INTEGER, project_id INTEGER, status TEXT);
    INSERT INTO team_agents VALUES
      (${AGENT_OWN}, 'project', NULL, ${OWN}, 'active'),
      (${AGENT_SIBLING}, 'project', NULL, ${SIBLING}, 'active'),
      (${AGENT_COMPANY}, 'company', ${COMPANY}, NULL, 'active'),
      (${AGENT_REMOVED}, 'project', NULL, ${OWN}, 'removed');
  `);
  db.exec(SQL_9281);
  return { env: { JWT_SECRET, DB } as any, db };
}

async function call(env: any, method: string, path: string, body?: unknown, id = OWNER) {
  const role = id === ADMIN ? 'admin' : id === INVESTOR ? 'investor' : 'founder';
  const token = await createJWT(env, id, `u${id}@example.test`, role, undefined, `jti-${id}`);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const res = await teamRooms.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function open(env: any, scope: 'company' | 'project', id: number, as = OWNER) {
  const r = await call(env, 'POST', '/', { scope, id }, as);
  assert.ok(r.status === 201 || r.status === 200, JSON.stringify(r.json));
  return r.json.room.uid as string;
}

async function post(env: any, room: string, body: string, as = OWNER) {
  const r = await call(env, 'POST', `/${room}/messages`, { body }, as);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.message;
}

// ── who is in which room ───────────────────────────────────────────────────

test('a company-only member is in the company room and not the project room', async () => {
  const { env } = world();
  const company = await open(env, 'company', COMPANY);
  const project = await open(env, 'project', OWN);
  assert.equal((await call(env, 'GET', `/${company}/messages`, undefined, COMPANY_ONLY)).status, 200);
  assert.equal((await call(env, 'GET', `/${project}/messages`, undefined, COMPANY_ONLY)).status, 404, 'a company member reads a project room');
  assert.equal((await call(env, 'POST', `/${project}/messages`, { body: 'hi' }, COMPANY_ONLY)).status, 404);
  assert.equal((await call(env, 'GET', `/?scope=project&id=${OWN}`, undefined, COMPANY_ONLY)).status, 404);
});

test('a project-only member is in the project room and not the company room', async () => {
  const { env } = world();
  const company = await open(env, 'company', COMPANY);
  const project = await open(env, 'project', OWN);
  assert.equal((await call(env, 'GET', `/${project}/messages`, undefined, PROJECT_ONLY)).status, 200);
  assert.equal((await call(env, 'GET', `/${company}/messages`, undefined, PROJECT_ONLY)).status, 404, 'a project member reads its company room');
  assert.equal((await call(env, 'POST', '/', { scope: 'company', id: COMPANY }, PROJECT_ONLY)).status, 404);
});

test('a person in both reads both rooms, and each room counts only its own people and agents', async () => {
  const { env } = world();
  const company = await open(env, 'company', COMPANY);
  const project = await open(env, 'project', OWN);
  const c = await call(env, 'GET', `/${company}/messages`, undefined, BOTH);
  const p = await call(env, 'GET', `/${project}/messages`, undefined, BOTH);
  assert.equal(c.status, 200);
  assert.equal(p.status, 200);
  // Company: OWNER, COMPANY_ONLY, BOTH linked; the company's own agent only.
  assert.deepEqual(c.json.audience, { people: 3, agents: 1, line: '3 people, 1 agent' });
  // Project: the founder-owner, PROJECT_ONLY, BOTH, LEAVER; OWN's active agent only.
  assert.deepEqual(p.json.audience, { people: 4, agents: 1, line: '4 people, 1 agent' });
  assert.equal(p.json.room.space.scope, 'project');
  assert.equal(p.json.room.name, 'Everyone in Project Atlas');
});

test('a stranger gets 404 on every route, as a former member does', async () => {
  const { env } = world();
  const project = await open(env, 'project', OWN);
  const m = await post(env, project, 'Synthetic note');
  for (const [method, path, body] of [
    ['GET', `/?scope=project&id=${OWN}`],
    ['POST', '/', { scope: 'project', id: OWN }],
    ['GET', `/${project}/messages`],
    ['POST', `/${project}/messages`, { body: 'x' }],
    ['DELETE', `/${project}/messages/${m.uid}`],
  ] as const) {
    assert.equal((await call(env, method, path, body, STRANGER)).status, 404, `${method} ${path}`);
  }
  assert.equal((await call(env, 'GET', '/?scope=team&id=5')).status, 400);
});

// ── the owner's answers of 2026-11-29 ──────────────────────────────────────

test('an admin who is not on the team is kept out of both rooms, though their role reads the project', async () => {
  const { env } = world();
  const company = await open(env, 'company', COMPANY);
  const project = await open(env, 'project', OWN);
  for (const [method, path, body] of [
    ['GET', `/?scope=project&id=${OWN}`], ['GET', `/?scope=company&id=${COMPANY}`],
    ['POST', '/', { scope: 'project', id: OWN }],
    ['GET', `/${project}/messages`], ['GET', `/${company}/messages`],
    ['POST', `/${project}/messages`, { body: 'x' }],
  ] as const) {
    assert.equal((await call(env, method, path, body, ADMIN)).status, 404, `${method} ${path}`);
  }
});

test('an investor-only account on the roster cannot read the room and is not counted', async () => {
  const { env } = world();
  const project = await open(env, 'project', OWN);
  assert.equal((await call(env, 'GET', `/${project}/messages`, undefined, INVESTOR)).status, 404);
  const r = await call(env, 'GET', `/${project}/messages`);
  assert.deepEqual(r.json.audience, { people: 4, agents: 1, line: '4 people, 1 agent' }, 'the investor-only account is counted');
});

test('an erased account\'s messages keep their place and body, and no longer carry its name', async () => {
  const { env, db } = world();
  const project = await open(env, 'project', OWN);
  await post(env, project, 'Mine to keep', LEAVER);
  await post(env, project, 'Not erased', OWNER);
  await eraseRoomAuthorship(env, LEAVER);
  const rows = db.prepare('SELECT author_user_id, author_name, body FROM team_room_messages ORDER BY id').all() as any[];
  assert.deepEqual(rows.map((m) => [m.author_user_id, m.author_name, m.body]), [
    [LEAVER, null, 'Mine to keep'],
    [OWNER, 'Synthetic Owner', 'Not erased'],
  ]);
  const read = await call(env, 'GET', `/${project}/messages`);
  assert.equal(read.json.messages.find((m: any) => m.body === 'Mine to keep').author.name, 'Former member');
  // The manual account erasure (D1530) runs it.
  assert.match(readFileSync(new URL('../src/agents/erasure.ts', import.meta.url), 'utf8'), /eraseRoomAuthorship\(env, userId\)/);
});

// ── a removed member ───────────────────────────────────────────────────────

test('a removed member gets 404 on their next read, and their messages stay named, marked no longer on this team', async () => {
  const { env, db } = world();
  const project = await open(env, 'project', OWN);
  await post(env, project, 'Leaving soon', LEAVER);
  assert.equal((await call(env, 'GET', `/${project}/messages`, undefined, LEAVER)).status, 200);

  db.exec(`UPDATE project_members SET status = 'removed' WHERE user_id = ${LEAVER}`);
  db.exec(`UPDATE users SET name = 'Renamed Later' WHERE id = ${LEAVER}`);
  assert.equal((await call(env, 'GET', `/${project}/messages`, undefined, LEAVER)).status, 404, 'a removed member still reads');
  assert.equal((await call(env, 'POST', `/${project}/messages`, { body: 'still here?' }, LEAVER)).status, 404);

  const r = await call(env, 'GET', `/${project}/messages`);
  assert.equal(r.json.audience.people, 3, 'the removed member is still counted');
  const [msg] = r.json.messages;
  assert.equal(msg.body, 'Leaving soon');
  assert.deepEqual(msg.author, { kind: 'human', name: 'Synthetic Leaver', on_team: false, note: 'no longer on this team' });
});

// ── agents ─────────────────────────────────────────────────────────────────

test('an agent from a sibling project, or a removed one, is not in the room; its old message stays named', async () => {
  const { env, db } = world();
  const project = await open(env, 'project', OWN);
  const roomId = (db.prepare('SELECT id FROM team_rooms WHERE uid = ?').get(project) as any).id;
  db.prepare("INSERT INTO team_room_messages (uid, room_id, author_kind, author_agent_id, author_name, body) VALUES ('a-own', ?, 'agent', ?, 'Atlas Analyst', 'From the room''s agent')").run(roomId, AGENT_OWN);
  db.prepare("INSERT INTO team_room_messages (uid, room_id, author_kind, author_agent_id, author_name, body) VALUES ('a-gone', ?, 'agent', ?, 'Old Analyst', 'From a removed agent')").run(roomId, AGENT_REMOVED);
  db.prepare("INSERT INTO team_room_messages (uid, room_id, author_kind, author_agent_id, author_name, body) VALUES ('a-sib', ?, 'agent', ?, 'Sibling Analyst', 'Planted by a fixture')").run(roomId, AGENT_SIBLING);
  const r = await call(env, 'GET', `/${project}/messages`);
  assert.equal(r.json.audience.agents, 1, 'the sibling project\'s agent or the removed one is counted');
  const byUid = Object.fromEntries(r.json.messages.map((m: any) => [m.uid, m.author]));
  assert.equal(byUid['a-own'].on_team, true);
  assert.deepEqual(byUid['a-gone'], { kind: 'agent', name: 'Old Analyst', on_team: false, note: 'no longer on this team' });
  assert.equal(byUid['a-sib'].on_team, false, 'a sibling project\'s agent reads as on this team');
});

// ── history ────────────────────────────────────────────────────────────────

test('history: a member added later reads the room from its first message, page by page', async () => {
  const { env, db } = world();
  const project = await open(env, 'project', OWN);
  const roomId = (db.prepare('SELECT id FROM team_rooms WHERE uid = ?').get(project) as any).id;
  const ins = db.prepare("INSERT INTO team_room_messages (uid, room_id, author_kind, author_user_id, author_name, body, created_at) VALUES (?, ?, 'human', ?, 'Synthetic Owner', ?, '2026-11-01 10:00:00')");
  for (let i = 1; i <= 60; i++) ins.run(`m${i}`, roomId, OWNER, `message ${i}`);
  const NEWCOMER = 9;
  db.exec(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (${OWN}, ${NEWCOMER}, 'cofounder', 'accepted')`);
  const first = await call(env, 'GET', `/${project}/messages`, undefined, NEWCOMER);
  assert.equal(first.status, 200);
  assert.equal(first.json.messages.length, 50);
  assert.equal(first.json.messages[0].body, 'message 60');
  assert.equal(first.json.next_before, 'm11');
  const second = await call(env, 'GET', `/${project}/messages?before=${first.json.next_before}`, undefined, NEWCOMER);
  assert.deepEqual(second.json.messages.map((m: any) => m.body), Array.from({ length: 10 }, (_, i) => `message ${10 - i}`));
  assert.equal(second.json.next_before, null);
  assert.equal((await call(env, 'GET', `/${project}/messages?before=nope`, undefined, NEWCOMER)).status, 400);
});

// ── one room per space, posting and deleting ───────────────────────────────

test('one room per space: a second open answers the first room', async () => {
  const { env, db } = world();
  const a = await call(env, 'POST', '/', { scope: 'project', id: OWN });
  const b = await call(env, 'POST', '/', { scope: 'project', id: OWN, name: 'Another' }, PROJECT_ONLY);
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(b.json.created, false);
  assert.equal(a.json.room.uid, b.json.room.uid);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM team_rooms').get() as any).n, 1);
  const g = await call(env, 'GET', `/?scope=project&id=${OWN}`, undefined, BOTH);
  assert.equal(g.json.room.uid, a.json.room.uid);
  const none = await call(env, 'GET', `/?scope=company&id=${COMPANY}`);
  assert.equal(none.json.room, null);
  assert.equal(none.json.audience.line, '3 people, 1 agent');
});

test('a member deletes only their own message; it keeps its place and author', async () => {
  const { env, db } = world();
  const project = await open(env, 'project', OWN);
  const mine = await post(env, project, 'Mine', PROJECT_ONLY);
  const theirs = await post(env, project, 'Theirs', BOTH);
  assert.equal((await call(env, 'DELETE', `/${project}/messages/${theirs.uid}`, undefined, PROJECT_ONLY)).status, 403);
  assert.equal((await call(env, 'DELETE', `/${project}/messages/${mine.uid}`, undefined, PROJECT_ONLY)).status, 200);
  const r = await call(env, 'GET', `/${project}/messages`, undefined, PROJECT_ONLY);
  const byUid = Object.fromEntries(r.json.messages.map((m: any) => [m.uid, m]));
  assert.equal(byUid[mine.uid].deleted, true);
  assert.equal(byUid[mine.uid].body, null);
  assert.equal(byUid[mine.uid].author.kind, 'human');
  assert.equal(byUid[theirs.uid].body, 'Theirs');
  // The text is gone from the store, not only from the answer.
  assert.deepEqual({ ...(db.prepare('SELECT body, deleted_at IS NOT NULL AS gone FROM team_room_messages WHERE uid = ?').get(mine.uid) as any) }, { body: '', gone: 1 });
});

test('posting: a body is required and bounded, citations are shape-checked, and posting is rate-limited', async () => {
  const { env } = world();
  const project = await open(env, 'project', OWN);
  assert.equal((await call(env, 'POST', `/${project}/messages`, { body: '   ' })).status, 400);
  assert.equal((await call(env, 'POST', `/${project}/messages`, { body: 'x'.repeat(4001) })).status, 400);
  assert.equal((await call(env, 'POST', `/${project}/messages`, { body: 'x', cites: [{ kind: 'DROP TABLE', id: 1 }] })).status, 400);
  const cited = await call(env, 'POST', `/${project}/messages`, { body: 'See the pain', cites: [{ kind: 'pain', id: 12 }] });
  assert.equal(cited.status, 201);
  assert.deepEqual(cited.json.message.cites, [{ kind: 'pain', id: '12' }]);
  assert.equal(cited.json.message.mine, true);
  for (let i = 1; i < POSTS_PER_MINUTE; i++) await post(env, project, `n${i}`);
  const over = await call(env, 'POST', `/${project}/messages`, { body: 'one more' });
  assert.equal(over.status, 429);
  assert.equal(over.json.error, 'rate_limited');
});

test('an archived room takes no message', async () => {
  const { env, db } = world();
  const project = await open(env, 'project', OWN);
  db.exec("UPDATE team_rooms SET archived_at = datetime('now')");
  assert.equal((await call(env, 'POST', `/${project}/messages`, { body: 'x' })).status, 409);
});

// ── the helpers and the migration ──────────────────────────────────────────

test('helpers: the audience line and the citation shape', () => {
  assert.equal(audienceLine(1, 0), '1 person, 0 agents');
  assert.equal(audienceLine(3, 1), '3 people, 1 agent');
  assert.deepEqual(parseCites(undefined), []);
  assert.equal(parseCites(new Array(11).fill({ kind: 'pain', id: 1 })), null);
  assert.equal(parseCites([{ kind: 'pain', id: '../x y' }]), null);
});

test('migration: company XOR project, one room per space, and a message\'s author kind', () => {
  const { db } = world();
  const room = (uid: string, scope: string, company: number | null, project: number | null) =>
    () => db.prepare("INSERT INTO team_rooms (uid, scope_kind, company_id, project_id, name) VALUES (?, ?, ?, ?, 'r')").run(uid, scope, company, project);
  assert.doesNotThrow(room('r1', 'project', null, OWN));
  assert.doesNotThrow(room('r2', 'company', COMPANY, null));
  assert.throws(room('r3', 'project', COMPANY, OWN), /CHECK/);
  assert.throws(room('r4', 'company', null, null), /CHECK/);
  assert.throws(room('r5', 'project', null, OWN), /UNIQUE/);
  const msg = (kind: string, user: number | null, agent: number | null) =>
    () => db.prepare("INSERT INTO team_room_messages (uid, room_id, author_kind, author_user_id, author_agent_id, body) VALUES (?, 1, ?, ?, ?, 'b')").run(`m-${Math.random()}`, kind, user, agent);
  assert.doesNotThrow(msg('human', OWNER, null));
  assert.doesNotThrow(msg('agent', null, AGENT_OWN));
  assert.throws(msg('human', OWNER, AGENT_OWN), /CHECK/);
  assert.throws(msg('system', OWNER, null), /CHECK/);
  assert.throws(msg('bot', null, null), /CHECK/);
});
