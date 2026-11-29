// D8768 part 4 (#8768) — "Your 3 agents · 1 attached · 1 can attach · 1 blocked" on every directory card:
// `GET /api/teams/skills/yours` (`services/agents/skillEligibilityBatch.ts`).
//
//   · it says, for every published skill, exactly what `GET /skills/:uid/assignable` says for that skill (the skill
//     page's line): eligible, a tool not approved, a suspension, attached, retired, a company skill, a missing version
//     (unreadable), and a capability HQ enforces, before and after that agent is granted it;
//   · it makes the same number of D1 requests for three skills as for nine;
//   · a caller who manages no agent gets none; another company's directory is 404; a failed read is 503, never counts.
//
// The schema is built once per run (`_schema_once.mjs`, D4133); synthetic names only. Each case names the mutations it
// was checked against.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/skill_eligibility_batch_8768.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { passHqGate } from './_hq_skill_gate.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import teamSkills from '../src/routes/team_skills.ts';
import teamAgents from '../src/routes/team_agents.ts';
import { yoursBySkill } from '../src/services/agents/skillEligibilityBatch.ts';

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const SUPER = 1, EDITOR = 10, STRANGER = 12, OTHER = 13;
const CFO = 'a'.repeat(32), IR = 'b'.repeat(32), PROJECT_CFO = 'c'.repeat(32);

function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, uid, email, name, role, founder_id, subscription_tier, subscription_status) VALUES (?, ?, ?, ?, ?, ?, 'growth', 'active')");
  user.run(SUPER, 'u-super', 'super@example.test', 'Sue Super', 'admin', null);
  user.run(2, 'u-reviewer', 'reviewer@example.test', 'Rae Reviewer', 'admin', null); // passHqGate's second Super Admin
  user.run(EDITOR, 'u-editor', 'editor@example.test', 'Eve Editor', 'founder', 100);
  user.run(STRANGER, 'u-stranger', 'stranger@example.test', 'Sam Stranger', 'founder', 102);
  user.run(OTHER, 'u-other', 'other@example.test', 'Ola Other', 'founder', 103);
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'co-uid-1', '[Atlas Orchard]'), (2, 'co-uid-2', '[Birch Lane]')`);
  const link = db.prepare('INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES (?, ?, ?, ?)');
  link.run('l1', EDITOR, 1, 'Founder'); link.run('l3', OTHER, 2, 'Founder');
  db.prepare('INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (7, ?, ?, 100, 1)').run('p7', '[Pilot]');
  db.exec(`INSERT OR IGNORE INTO skills (slug, category_slug, label) VALUES
    ('fp_and_a', 'finance_ops', 'FP&A'), ('investor_relations', 'capital_network', 'Investor relations'), ('contracts', 'legal_compliance', 'Contracts')`);
  const agent = db.prepare(`INSERT INTO team_agents (uid, scope_kind, company_id, project_id, role_key, persona_key, first_name, model_id, tool_grants_json, sponsor_user_id, monthly_cap_microusd, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${EDITOR}, 5000000, ${EDITOR})`);
  agent.run(CFO, 'company', 1, null, 'cfo', 'tessaly', 'Tessaly', MODEL, '[]');
  agent.run(IR, 'company', 1, null, 'investor_relations', 'vesta', 'Vesta', MODEL, JSON.stringify([{ integration_uid: 'i1', tool: 'hubspot.read_contacts' }]));
  agent.run(PROJECT_CFO, 'project', null, 7, 'cfo', 'kade', 'Kade', MODEL, '[]');
  agent.run('d'.repeat(32), 'company', 2, null, 'cfo', 'tessaly', 'Other', MODEL, '[]');
  db.exec('INSERT OR IGNORE INTO ai_agent_policy (id) VALUES (1)');
  const env = { DB: d1Over(db), JWT_SECRET: 'd8768-p4-fixture-only-secret', ENVIRONMENT: 'development', TEAM_AGENTS_ENABLED: 'true' } as any;
  return { db, env };
}
type W = ReturnType<typeof world>;

function app() {
  const a = new Hono();
  a.onError((e: any, c) => {
    const status = AUTH_ERROR_STATUSES[e?.message];
    return status ? c.json({ detail: e.message }, status) : c.json({ detail: 'Internal server error', m: String(e?.message) }, 500);
  });
  a.route('/api/teams', teamAgents);
  a.route('/api/teams', teamSkills);
  return a;
}
async function call(w: W, who: number, method: string, path: string, body?: unknown) {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await app().request(`/api/teams${path}`, { method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) }, w.env);
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as any, text };
}

const skill = (name: string, over: Record<string, unknown> = {}) => ({
  scope: 'hq', name, purpose: 'Reports cash on hand and runway from recorded balances and burn.',
  steps: ['Read the recorded balances', 'Write the runway'], tools: [], output_kind: 'brief', roles: ['cfo'],
  tags: [{ slug: 'fp_and_a', level: 'proficient' }], ...over,
});
async function publish(w: W, who: number, body: Record<string, unknown>) {
  const made = await call(w, who, 'POST', '/skills', body);
  assert.equal(made.status, 201, made.text);
  if (body.scope === 'hq') await passHqGate(w.db, made.body.skill.uid);
  const pub = await call(w, who, 'POST', `/skills/${made.body.skill.uid}/publish`);
  assert.equal(pub.status, 200, pub.text);
  return made.body.skill.uid as string;
}
const idOf = (w: W, uid: string) => (w.db.prepare('SELECT id FROM agent_skills WHERE uid = ?').get(uid) as any).id as number;

/** Every kind of answer the one rule gives, on published skills. */
async function library(w: W) {
  const plain = await publish(w, SUPER, skill('[Cash runway snapshot]'));
  const tool = await publish(w, SUPER, skill('[Investor update]', { tools: ['hubspot.read_contacts'], roles: ['investor_relations'], tags: [{ slug: 'investor_relations', level: 'working' }] }));
  const suspended = await publish(w, SUPER, skill('[Burn check]'));
  w.db.prepare(`INSERT INTO agent_skill_moderation (skill_id, action, version, reason, created_by) VALUES (?, 'suspend', 1, 'Synthetic suspension for the test.', ${SUPER})`).run(idOf(w, suspended));
  const attached = await publish(w, SUPER, skill('[Board pack]'));
  const put = await call(w, EDITOR, 'PUT', `/agents/${CFO}/skills`, { skills: [{ uid: attached }] });
  assert.equal(put.status, 200, put.text);
  const retired = await publish(w, SUPER, skill('[Old forecast]'));
  assert.equal((await call(w, EDITOR, 'PUT', `/agents/${PROJECT_CFO}/skills`, { skills: [{ uid: retired }] })).status, 200);
  w.db.prepare("UPDATE agent_skills SET status = 'retired' WHERE uid = ?").run(retired);
  const company = await publish(w, EDITOR, skill('[Orchard close checklist]', { scope: 'company', company: 'co-uid-1' }));
  const missing = await publish(w, SUPER, skill('[Lost version]'));
  // Version rows are immutable (a trigger keeps them): the skill names a version that has no row.
  w.db.prepare('UPDATE agent_skills SET current_version = 2 WHERE id = ?').run(idOf(w, missing));
  const draft = await call(w, SUPER, 'POST', '/skills', skill('[Clause draft]', { roles: ['general_counsel'], tags: [{ slug: 'contracts', level: 'working' }] }));
  assert.equal(draft.status, 201, draft.text);
  return { plain, tool, suspended, attached, retired, company, missing, draft: draft.body.skill.uid as string };
}

const strip = ({ drafts: _d, ...rest }: any) => rest;

async function sameAsAssignable(w: W, uids: string[]) {
  const yours = await call(w, EDITOR, 'GET', '/skills/yours?company=co-uid-1');
  assert.equal(yours.status, 200, yours.text);
  for (const uid of uids) {
    const page = await call(w, EDITOR, 'GET', `/skills/${uid}/assignable`);
    assert.equal(page.status, 200, page.text);
    assert.deepEqual(strip(yours.body.skills[uid]), strip(page.body.counts), `the card and the skill page agree on ${uid}`);
  }
  return yours.body;
}

test('every card says what its skill page says, state by state', async () => {
  // Mutations checked: the company-skill skip dropped → [Birch Lane]'s agent is counted on [Atlas Orchard]'s skill;
  // the batch's suspension predicate ignoring `cleared_at IS NULL` → the suspended skill reads
  // eligible; `companyOf` answering the agent's own company_id for a project agent → Kade drops out of the company
  // skill; the pinned map keyed by skill uid instead of id → the attached skill reads eligible; the missing version
  // answered from another version → `unreadable` becomes eligible; `pre.held` always true → the enforced tool reads
  // eligible for Tessaly.
  const w = world();
  const k = await library(w);
  const body = await sameAsAssignable(w, [k.plain, k.tool, k.suspended, k.attached, k.retired, k.company, k.missing]);
  assert.equal(body.agents, 3, 'the three agents the editor manages in [Atlas Orchard], never another company\'s');
  const line = (uid: string) => { const c = body.skills[uid]; return [c.attached, c.eligible, c.blocked, c.unreadable]; };
  assert.deepEqual(line(k.plain), [0, 3, 0, 0]);
  assert.deepEqual(line(k.tool), [0, 1, 2, 0], 'Vesta holds the tool; the other two are blocked');
  assert.deepEqual(line(k.suspended), [0, 0, 3, 0]);
  assert.deepEqual(line(k.attached), [1, 2, 0, 0]);
  assert.deepEqual(line(k.retired), [1, 0, 2, 0], 'Kade keeps it pinned; nobody else may take a retired skill');
  assert.deepEqual(line(k.company), [0, 3, 0, 0], 'the project agent counts inside its company');
  assert.deepEqual(line(k.missing), [0, 0, 0, 3], 'a missing version is unreadable, never eligible');
  assert.equal(body.skills[k.draft], undefined, 'a draft card has no agent line');

  // The editor also founds [Birch Lane]: its agent is theirs too, but a company skill counts only its own company's.
  w.db.prepare("INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES ('l4', ?, 2, 'Founder')").run(EDITOR);
  const both = await sameAsAssignable(w, [k.company, k.plain]);
  assert.equal(both.agents, 4);
  assert.deepEqual([both.skills[k.company].listed, both.skills[k.plain].listed], [3, 4], '[Orchard close checklist] is judged for its 3 agents only');
  w.db.prepare("DELETE FROM user_company_links WHERE uid = 'l4'").run();

  // HQ enforces capabilities: hubspot needs relationships.read, which Vesta does not hold yet.
  w.db.prepare('UPDATE ai_agent_policy SET capabilities_enforced = 1 WHERE id = 1').run();
  assert.deepEqual(strip((await sameAsAssignable(w, [k.tool, k.plain])).skills[k.tool]).eligible, 0);
  const vesta = (w.db.prepare('SELECT id FROM team_agents WHERE uid = ?').get(IR) as any).id;
  w.db.prepare(`INSERT INTO agent_capabilities (agent_id, capability, granted_by, grant_reason) VALUES (?, 'relationships.read', ${SUPER}, 'Synthetic grant.')`).run(vesta);
  assert.equal((await sameAsAssignable(w, [k.tool, k.plain])).skills[k.tool].eligible, 1, 'granted: she can take it');
});

test('a fixed number of D1 requests, whatever the number of skills', async () => {
  // Mutations checked: a per-skill `skillRunRefusal` instead of the preloaded rows → the counts differ; the version
  // read per pair → they differ.
  const counted = async (n: number) => {
    const w = world();
    for (let i = 0; i < n; i++) await publish(w, SUPER, skill(`[Skill ${i}]`, { tools: i % 2 ? ['hubspot.read_contacts'] : [] }));
    w.db.prepare('UPDATE ai_agent_policy SET capabilities_enforced = 1 WHERE id = 1').run();
    const agents = w.db.prepare("SELECT * FROM team_agents WHERE company_id = 1 OR project_id = 7").all() as any[];
    const skills = w.db.prepare('SELECT * FROM agent_skills ORDER BY id').all() as any[];
    let prepares = 0;
    const DB = w.env.DB;
    const env = { ...w.env, DB: { ...DB, prepare: (q: string) => { prepares++; return DB.prepare(q); } } };
    const out = await yoursBySkill(env, agents, skills, new Map([['fp_and_a', 'finance_ops']]));
    assert.equal(Object.keys(out).length, n);
    return prepares;
  };
  const three = await counted(3);
  assert.equal(await counted(9), three);
  assert.ok(three <= 6, `${three} requests`);
});

test('nobody to judge, another company, and a failed read', async () => {
  // Mutations checked: the membership check dropped → the stranger reads another company's directory; the catch
  // answering 200 with empty counts → the failed read looks like "no agents".
  const w = world();
  await publish(w, SUPER, skill('[Cash runway snapshot]'));
  const none = await call(w, STRANGER, 'GET', '/skills/yours');
  assert.equal(none.status, 200, none.text);
  assert.deepEqual(none.body, { agents: 0, skills: {} });
  assert.equal((await call(w, STRANGER, 'GET', '/skills/yours?company=co-uid-1')).status, 404);
  w.db.exec('DROP TABLE agent_skill_moderation');
  const failed = await call(w, EDITOR, 'GET', '/skills/yours?company=co-uid-1');
  assert.equal(failed.status, 503, failed.text);
  assert.equal(failed.body.code ?? failed.body.error, 'eligibility_unreadable');
});
