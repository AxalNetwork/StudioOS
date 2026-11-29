/**
 * D8769-p4 (#8769, owner Q6 A): an agent's profile names its last accepted output by kind and day only, to
 * anyone who can read the team. Real SQLite with migrations 506 and 712 over the baseline's tables; every
 * person, company and proposal is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/team_agent_last_accepted_8769.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { makeD1 } from './_d1_sqlite.mjs';
import { addColumnsFrom, stripForeignKeys, tableFromBaseline } from './_baseline.mjs';
import { AI_LOG_SCHEMA } from './_ai_budget_fixture.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import teamAgents, { lastAccepted } from '../src/routes/team_agents.ts';

const sql = (f: string) => readFileSync(new URL(`../sql/${f}`, import.meta.url), 'utf8');
const BASELINE = sql('schema_baseline.sql');
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const EDITOR = 10, MEMBER = 11, STRANGER = 12;
const CO = '/company/co-uid-1';
const SECRET_TEXT = 'Synthetic accepted brief text that must never leave the Worker';

function world() {
  const { DB, db } = makeD1(
    ['users', 'company_profiles', 'user_company_links', 'projects', 'integrations'].map((t) => stripForeignKeys(tableFromBaseline(BASELINE, t))).join('\n')
    + AI_LOG_SCHEMA + sql('migrations/506_ai_rail_proposals.sql'),
  );
  addColumnsFrom(db, sql('migrations/597_company_archive_and_events.sql'), 'company_profiles');
  db.exec(sql('migrations/712_team_agents.sql'));
  db.exec(sql('migrations/202611021724_team_agents_persona.sql'));
  db.exec(stripForeignKeys(sql('migrations/727_scope_goals_and_tasks.sql')));
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, founder_id, subscription_tier, subscription_status) VALUES (?, ?, ?, ?, 'founder', ?, 'growth', 'active')");
  user.run(EDITOR, 'u-editor', 'editor@example.test', 'Eve Editor', 100);
  user.run(MEMBER, 'u-member', 'member@example.test', 'Max Member', 101);
  user.run(STRANGER, 'u-stranger', 'stranger@example.test', 'Sam Stranger', 102);
  db.prepare("INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'co-uid-1', 'Acme')").run();
  const link = db.prepare("INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES (?, ?, 1, ?)");
  link.run('l1', EDITOR, 'Founder'); link.run('l2', MEMBER, 'Member');
  const env: any = { DB, JWT_SECRET: 'd8769-fixture-only-secret', ENVIRONMENT: 'development', TEAM_AGENTS_ENABLED: 'true' };
  return { db, env };
}
type W = ReturnType<typeof world>;
const app = new Hono();
app.onError((e: any, c) => { const status = AUTH_ERROR_STATUSES[e?.message]; return status ? c.json({ detail: e.message }, status) : c.json({ detail: 'Internal server error' }, 500); });
app.route('/api/teams', teamAgents);
async function call(w: W, who: number, method: string, path: string, body?: unknown) {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await app.request(`/api/teams${path}`, { method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, w.env);
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as any, text };
}
async function agentIn(w: W, role = 'cfo') {
  const a = await call(w, EDITOR, 'POST', `${CO}/agents`, { role_key: role, first_name: 'Carla', last_name: 'Cash', model_id: MODEL, monthly_cap_microusd: 5_000_000 });
  assert.equal(a.status, 201, a.text);
  return { uid: a.body.agent.uid as string, id: Number((w.db.prepare('SELECT id FROM team_agents WHERE uid = ?').get(a.body.agent.uid) as any).id) };
}
const propose = (w: W, uid: string, agentId: number | null, kind: string, status: string, decidedAt: string | null) =>
  w.db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, decided_payload_json, agent_id, status, decided_at)
    VALUES (?, ?, 'Founder · Raise · Cap table', 'draft:raise/capital', ?, ?, ?, ?, ?, ?)`)
    .run(uid, EDITOR, kind, JSON.stringify({ text: SECRET_TEXT }), JSON.stringify({ text: SECRET_TEXT }), agentId, status, decidedAt);

test('the profile names the newest accepted or edited output by kind and day, never its text, to a team member who does not manage it', async () => {
  const w = world();
  const a = await agentIn(w), other = await agentIn(w, 'cto');
  propose(w, 'p-old', a.id, 'proposal', 'accepted', '2026-11-20 09:00:00');
  // Accepted with the person's edits counts as accepted; stored in ISO form, it still sorts by time.
  propose(w, 'p-edited', a.id, 'draft', 'edited', '2026-11-26T08:30:00.000Z');
  // Newer, but not accepted: proposed, discarded and withdrawn never count.
  propose(w, 'p-open', a.id, 'note', 'proposed', null);
  propose(w, 'p-discarded', a.id, 'note', 'discarded', '2026-11-28 10:00:00');
  propose(w, 'p-withdrawn', a.id, 'note', 'withdrawn', '2026-11-28 11:00:00');
  // Another agent's newer acceptance is not this agent's.
  propose(w, 'p-other', other.id, 'note', 'accepted', '2026-11-29 07:00:00');
  for (const who of [MEMBER, EDITOR]) {
    const r = await call(w, who, 'GET', `/agents/${a.uid}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.can_manage, who === EDITOR);
    assert.deepEqual(r.body.last_accepted, { available: true, value: { kind: 'draft', decided_at: '2026-11-26T08:30:00.000Z' } });
    assert.equal(r.text.includes(SECRET_TEXT), false, 'the accepted text never leaves the Worker');
  }
  assert.deepEqual((await call(w, MEMBER, 'GET', `/agents/${other.uid}`)).body.last_accepted, { available: true, value: { kind: 'note', decided_at: '2026-11-29 07:00:00' } });
  // Someone outside the team reads nothing of it.
  const stranger = await call(w, STRANGER, 'GET', `/agents/${a.uid}`);
  assert.equal(stranger.status, 403);
  assert.equal(stranger.text.includes('last_accepted'), false);
});

test('nothing accepted yet is a value; a read that fails is not available, never "nothing"', async () => {
  const w = world();
  const a = await agentIn(w);
  propose(w, 'p-open', a.id, 'draft', 'proposed', null);
  propose(w, 'p-undated', a.id, 'draft', 'accepted', null);
  assert.deepEqual((await call(w, MEMBER, 'GET', `/agents/${a.uid}`)).body.last_accepted, { available: true, value: null });
  const broken: any = { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('synthetic read failure'); } }) }) };
  assert.deepEqual(await lastAccepted(broken, a.id), { available: false });
  w.db.exec('DROP TABLE ai_rail_proposals');
  const r = await call(w, MEMBER, 'GET', `/agents/${a.uid}`);
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.proposals, r.body.last_accepted], [null, { available: false }]);
});

test('the newest by time wins, even when the stored text sorts the other way or it was written first', async () => {
  const w = world();
  const a = await agentIn(w);
  // Written first, with a space; the other is ISO with a "T", which sorts after a space as text.
  propose(w, 'p-later', a.id, 'proposal', 'accepted', '2026-11-26 09:00:00');
  propose(w, 'p-earlier', a.id, 'note', 'accepted', '2026-11-26T08:30:00.000Z');
  assert.deepEqual((await call(w, MEMBER, 'GET', `/agents/${a.uid}`)).body.last_accepted, { available: true, value: { kind: 'proposal', decided_at: '2026-11-26 09:00:00' } });
});
