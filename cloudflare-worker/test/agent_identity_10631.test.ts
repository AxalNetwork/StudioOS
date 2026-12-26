/**
 * D10631 part 2 (#10631): the "Who can act" card. Real SQLite on the whole migrated schema, through the shipped routes:
 * whom an assistant acts for, what it may read and who can step in, each saying so itself when it cannot be read.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import teamAgents from '../src/routes/team_agents.ts';
import identity, { mount } from '../src/routes/team_agent_identity.ts';
import { PERSONAS } from '../src/services/agents/personas.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

// Eve and Nia edit Acme; Max is a plain member; Gus edits it with a closed account; Sam is on another team; Pat owns Solo, Al advises it; Ada is HQ.
const ADA = 1, EVE = 10, NIA = 11, MAX = 12, GUS = 13, SAM = 14, PAT = 15, AL = 16;
const AG = (n: number) => String(n).repeat(32);
const SRV = 'c'.repeat(32), PIN = 'f'.repeat(64);

const dir = mkdtempSync(join(tmpdir(), 'identity-10631-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const open = (file: string) => {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY;');
  return db;
};
let copies = 0;
const seeded = (() => {
  const db = open(join(dir, 'seed.db'));
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, founder_id, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const [id, name, role, active] of [[ADA, 'Ada', 'admin', 1], [EVE, 'Eve', 'founder', 1], [NIA, 'Nia', 'founder', 1], [MAX, 'Max', 'founder', 1],
    [GUS, 'Gus', 'founder', 0], [SAM, 'Sam', 'founder', 1], [PAT, 'Pat', 'founder', 1], [AL, 'Al', 'advisor', 1]] as const) {
    user.run(id, `u-${name.toLowerCase()}`, `${name}@example.test`, name, role, role === 'founder' ? 100 + id : null, active);
  }
  db.prepare("INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'co-1', 'Acme'), (2, 'co-2', 'Other')").run();
  const link = db.prepare('INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES (?, ?, ?, ?)');
  link.run('l1', EVE, 1, 'Admin'); link.run('l2', NIA, 1, 'Owner'); link.run('l3', MAX, 1, 'Member'); link.run('l4', GUS, 1, 'Admin'); link.run('l5', SAM, 2, 'Admin');
  db.prepare("INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (8, 'p8', 'Solo', ?, NULL)").run(100 + PAT);
  db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (8, ?, 'advisor', 'accepted')").run(AL);
  const agent = db.prepare(`INSERT INTO team_agents (id, uid, scope_kind, company_id, project_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by, tool_grants_json, status, paused_reason, source)
    VALUES (?, ?, ?, ?, ?, 'cfo', ?, 'm', ?, 5000000, ?, ?, ?, ?, ?)`);
  const grants = JSON.stringify(['read_ledger', 'old_report'].map((tool) => ({ integration_uid: SRV, tool })));
  agent.run(1, AG(1), 'company', 1, null, 'Vesta', EVE, EVE, grants, 'active', null, 'platform');
  agent.run(2, AG(2), 'project', null, 8, 'Orrin', PAT, PAT, '[]', 'paused', 'cap', 'platform');
  db.prepare(`INSERT INTO integrations (uid, user_id, provider_key, display_name, status, auth_type, config_json, capabilities_json, scopes_json)
    VALUES ('i1', ?, ?, 'Ledger', 'active', 'mcp_oauth', ?, '[]', '[]')`).run(EVE, `custom:${SRV}`, JSON.stringify({
    pattern: 'mcp', url: 'https://ledger.example/mcp', hosts: ['ledger.example'], accepted_scopes: [], approved: { read_ledger: PIN, old_report: PIN }, drift: [{ tool: 'old_report', why: 'changed' }] }));
  db.close();
  return join(dir, 'seed.db');
})();

function world() {
  const file = join(dir, `${++copies}.db`);
  copyFileSync(seeded, file);
  const db = open(file);
  const DB: any = d1Over(db);
  const env: any = { DB, JWT_SECRET: 'd10631-fixture-only-secret', ENVIRONMENT: 'development', TEAM_AGENTS_ENABLED: 'true', CUSTOM_MCP_ENABLED: 'true' };
  return { db, env, DB };
}
type W = ReturnType<typeof world>;
async function get(w: W, who: number, path: string, alone = false) {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const app = new Hono<any>();
  app.onError((e: any, c) => c.json({ detail: e?.message }, AUTH_ERROR_STATUSES[e?.message] ?? 500));
  // As the Worker mounts them: the older router first. `alone` is this router's own switch.
  if (!alone) app.route('/api/teams', teamAgents);
  app.route(mount.path, identity);
  const r = await app.request(`/api/teams${path}`, { headers: who ? { Authorization: `Bearer ${jwt}` } : {} }, w.env);
  const text = await r.text();
  assert.doesNotMatch(text, /@example\.test|ledger\.example|"(user_id|sponsor_user_id)"/i, 'no email, no numeric user id and no server address');
  return { status: r.status, body: JSON.parse(text), text };
}
const names = (part: any) => part.people.map((p: any) => p.name);
/** Every statement matching `re` fails, as an outage of that one read would. */
function breaks(w: W, re: RegExp) {
  const prepare = w.DB.prepare.bind(w.DB); let hits = 0;
  w.env.DB = new Proxy(w.DB, { get: (t, k) => (k === 'prepare' ? (q: string) => { if (re.test(q)) { hits += 1; throw new Error('D1_ERROR: network'); } return prepare(q); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  return () => hits;
}

test('a team agent: who it is, whom it acts for, its tools and the editors who can step in', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 26, 12, 30) });
  const w = world();
  const r = await get(w, MAX, `/agents/${AG(1)}/identity`);
  assert.equal(r.status, 200, r.text);
  const { as_of, ...card } = r.body.card;
  assert.equal(as_of, '2026-12-26T12:30:00.000Z', 'the time of this read');
  assert.deepEqual(card, {
    who: { kind: 'team_agent', label: 'AI assistant', name: 'Vesta', uid: AG(1), role_key: 'cfo', outside: false },
    venture: { kind: 'company', id: 'co-1', name: 'Acme' },
    acts_for: { read: 'ok', person: { uid: 'u-eve', name: 'Eve' }, can_act: true },
    may_read: { read: 'ok', basis: 'grants', tools: [{ tool: 'read_ledger', server: 'Ledger', state: 'ready' }, { tool: 'old_report', server: 'Ledger', state: 'disconnected' }] },
    can_step_in: { read: 'ok', people: [{ uid: 'u-eve', name: 'Eve' }, { uid: 'u-nia', name: 'Nia' }], more: false },
    state: { read: 'ok', status: 'active', paused_reason: null },
  });
});

test('Eadwyn in the chat acts for whoever is signed in, and says no stop is recorded', async () => {
  const w = world();
  const r = await get(w, AL, '/project/8/identity');
  assert.equal(r.status, 200, r.text);
  const { as_of: _, ...card } = r.body.card;
  assert.deepEqual(card, {
    who: { kind: 'eadwyn', label: 'AI assistant', name: 'Eadwyn', uid: null, role_key: null, outside: false },
    venture: { kind: 'project', id: 8, name: 'Solo' },
    acts_for: { read: 'ok', person: { uid: 'u-al', name: 'Al' }, can_act: true },
    may_read: { read: 'ok', basis: 'member' },
    // The advisor is on the team and cannot manage it.
    can_step_in: { read: 'ok', people: [{ uid: 'u-pat', name: 'Pat' }], more: false },
    state: { read: 'not_recorded' },
  });
  assert.equal((await get(w, MAX, '/company/co-1/identity')).body.card.acts_for.person.uid, 'u-max');
});

test('someone who cannot open the venture gets the answer a missing one gets', async () => {
  const w = world();
  for (const [closed, missing] of [[`/agents/${AG(1)}/identity`, `/agents/${AG(9)}/identity`], ['/company/co-1/identity', '/company/co-none/identity'], ['/project/8/identity', '/project/99/identity']]) {
    const a = await get(w, SAM, closed), b = await get(w, SAM, missing);
    assert.deepEqual([a.status, a.body], [404, b.body]);
    assert.equal(b.status, 404);
  }
  assert.equal((await get(w, 0, '/company/co-1/identity')).status, 401);
  assert.equal((await get(w, ADA, '/company/co-1/identity')).status, 200, 'HQ reads it');
  w.db.prepare("UPDATE team_agents SET status = 'removed' WHERE id = 1").run();
  assert.equal((await get(w, EVE, `/agents/${AG(1)}/identity`)).status, 404, 'a removed agent has no card');
});

test('HQ reads the card and is not listed as someone on the team who can step in', async () => {
  const w = world();
  assert.deepEqual(names((await get(w, ADA, '/project/8/identity')).body.card.can_step_in), ['Pat']);
});

for (const [why, change] of [
  ['lost the role', (w: W) => w.db.prepare("UPDATE user_company_links SET role_in_company = 'Member' WHERE user_id = ?").run(EVE)],
  ['left the team', (w: W) => w.db.prepare('DELETE FROM user_company_links WHERE user_id = ?').run(EVE)],
  ['closed their account', (w: W) => w.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(EVE)],
] as const) {
  test(`a sponsor who ${why} is not named, and cannot act or step in`, async () => {
    const w = world();
    change(w);
    const r = await get(w, NIA, `/agents/${AG(1)}/identity`);
    assert.deepEqual(r.body.card.acts_for, { read: 'ok', person: null, can_act: false, reason: 'sponsor_cannot_act' });
    assert.deepEqual(names(r.body.card.can_step_in), ['Nia']);
    assert.doesNotMatch(r.text, /Eve/);
  });
}

test('an agent goes by its persona, as HQ named it; unread, by the name the team gave it', async () => {
  const w = world();
  const name = async () => (await get(w, NIA, `/agents/${AG(1)}/identity`)).body.card.who.name;
  const p = PERSONAS[0];
  w.db.prepare('UPDATE team_agents SET persona_key = ? WHERE id = 1').run(p.key);
  assert.equal(await name(), p.name);
  w.db.prepare("INSERT INTO ai_persona_settings (persona_key, name, updated_by) VALUES (?, 'Renamed', ?)").run(p.key, ADA);
  assert.equal(await name(), 'Renamed');
  breaks(w, /FROM ai_persona_settings/);
  assert.equal(await name(), 'Vesta');
});

test('a paused agent says why, and a granted tool the company no longer allows says so', async () => {
  const w = world();
  const paused = (await get(w, PAT, `/agents/${AG(2)}/identity`)).body.card;
  assert.deepEqual(paused.state, { read: 'ok', status: 'paused', paused_reason: 'cap' });
  assert.deepEqual(paused.may_read, { read: 'ok', basis: 'grants', tools: [] });
  w.db.prepare("INSERT INTO team_allowlists (scope_kind, scope_id, tool_grants_json, updated_by) VALUES ('company', 1, '[]', ?)").run(NIA);
  assert.deepEqual((await get(w, NIA, `/agents/${AG(1)}/identity`)).body.card.may_read.tools.map((t: any) => t.state), ['not_allowed', 'not_allowed']);
});

test('tools are the sponsor’s own: with their connection off or switched off, none is ready', async () => {
  for (const change of [(w: W) => { w.env.CUSTOM_MCP_ENABLED = 'false'; }, (w: W) => w.db.prepare("UPDATE integrations SET status = 'revoked'").run(),
    (w: W) => w.db.prepare('UPDATE integrations SET user_id = ?').run(NIA)]) {
    const w = world();
    change(w);
    assert.deepEqual((await get(w, NIA, `/agents/${AG(1)}/identity`)).body.card.may_read.tools.map((t: any) => t.state), ['disconnected', 'disconnected']);
  }
});

test('an outside assistant’s reads are not recorded here', async () => {
  const w = world();
  w.db.prepare("UPDATE team_agents SET source = 'mcp_client' WHERE id = 1").run();
  const card = (await get(w, EVE, `/agents/${AG(1)}/identity`)).body.card;
  assert.deepEqual([card.who.outside, card.may_read], [true, { read: 'not_recorded' }]);
});

test('a part that cannot be read says so, and the others still answer', async () => {
  const reads: [string, RegExp][] = [
    ['can_step_in', /SELECT u\.\* FROM users u JOIN user_company_links/],
    ['acts_for', /SELECT \* FROM users WHERE id = \? AND is_active = 1$/],
    ['may_read', /FROM integrations WHERE user_id = \? AND provider_key LIKE/],
    ['may_read', /FROM team_allowlists/],
  ];
  for (const [part, re] of reads) {
    const w = world();
    const hits = breaks(w, re);
    const r = await get(w, NIA, `/agents/${AG(1)}/identity`);
    assert.equal(r.status, 200, r.text);
    assert.ok(hits() > 0, `${part}: the read was broken`);
    for (const p of ['acts_for', 'may_read', 'can_step_in', 'state']) assert.equal(r.body.card[p].read, p === part ? 'unreadable' : 'ok', `${part} broken: ${p}`);
    assert.deepEqual(r.body.card[part], { read: 'unreadable' }, 'nothing that looks like an empty answer');
  }
  for (const bad of ['not json', '{}', '[{"tool":"read_ledger"}]']) {
    const w = world();
    w.db.prepare('UPDATE team_agents SET tool_grants_json = ? WHERE id = 1').run(bad);
    assert.deepEqual((await get(w, NIA, `/agents/${AG(1)}/identity`)).body.card.may_read, { read: 'unreadable' }, bad);
  }
});

test('a team larger than was checked says there may be more', async () => {
  const w = world();
  for (let i = 0; i < 100; i += 1) {
    w.db.prepare("INSERT INTO users (id, uid, email, name, role, is_active) VALUES (?, ?, ?, 'Zed', 'founder', 1)").run(500 + i, `z-${i}`, `z${i}@example.test`);
    w.db.prepare("INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES (?, ?, 1, 'Member')").run(`z-${i}`, 500 + i);
  }
  const part = (await get(w, NIA, '/company/co-1/identity')).body.card.can_step_in;
  assert.deepEqual([names(part), part.more], [['Eve', 'Nia'], true]);
});

test('with team agents switched off there is no card', async () => {
  const w = world();
  w.env.TEAM_AGENTS_ENABLED = 'false';
  for (const path of ['/company/co-1/identity', `/agents/${AG(1)}/identity`]) {
    const r = await get(w, EVE, path, true);
    assert.deepEqual([r.status, r.body], [404, { error: 'team_agents_off' }]);
  }
});
