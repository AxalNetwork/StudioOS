/**
 * D4667 (#4667, second slice): the skill readiness surface for HQ (#4537) and discovery (#4538), on the mounted
 * `/api/teams` router over the real migrated schema. Synthetic records; no model runs and nothing is read from a
 * connector.
 *
 *   · `GET /skills/inputs` is the static matrix: every input, its read and whether a reader is built;
 *   · `GET /agents/:uid/skills/:slug/readiness` is the preflight read as the agent's sponsor, for the team only, with
 *     statuses and reasons and none of the records' figures;
 *   · an unknown skill, a bad period and a project outside a company agent's company are refused.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import teamAgents from '../src/routes/team_agents.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { world, hex, AGENT, COMPANY, MEMBER, PROJECT, SPONSOR, STRANGER } from './_agent_engine_fixture.ts';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { roleOf } from '../src/services/agents/catalogue.ts';

after(removeMigratedDatabases);
type W = ReturnType<typeof world>;

async function call(w: W, who: number, path: string) {
  const a = new Hono();
  a.onError((e: any, c) => { const s = AUTH_ERROR_STATUSES[e?.message]; return s ? c.json({ detail: e.message }, s) : c.json({ detail: 'Internal server error', m: String(e?.message) }, 500); });
  a.route('/api/teams', teamAgents);
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await a.request(`/api/teams${path}`, { headers: { Authorization: `Bearer ${jwt}` } }, w.env);
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as any, text };
}

test('the matrix lists the ten skills with each input\'s read and reader; the typed readers are built', async () => {
  const w = world();
  try {
    const r = await call(w, SPONSOR, '/skills/inputs');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.skills.length, 10);
    const cash = r.body.skills.find((s: any) => s.slug === 'cash-runway-snapshot');
    assert.deepEqual(cash.inputs.map((i: any) => [i.read, i.reader]), [['mercury.balances', 'built'], ['grow.burn', 'built']]);
  } finally { w.close(); }
});

test('readiness: the team reads the preflight as the sponsor, with statuses and no figures; others are refused', async () => {
  const w = world();
  try {
    w.agent(AGENT, 'cfo');
    w.db.prepare("INSERT INTO mercury_grow_facts(integration_id, project_id, module, kind, period, amount_cents, as_of) VALUES (1, ?, 'durable_company_building', 'cash', 'current', 98765432, ?)")
      .run(PROJECT, new Date().toISOString().slice(0, 10));
    const uid = hex(AGENT, 'b');
    const r = await call(w, SPONSOR, `/agents/${uid}/skills/monthly-investor-update/readiness`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.readiness.slug, 'monthly-investor-update');
    assert.equal(r.body.readiness.inputs.find((i: any) => i.read === 'mercury.balances').status, 'available');
    assert.ok(!r.text.includes('98765432'), 'statuses and reasons only: never a figure');
    assert.ok(['ready', 'conditional', 'not_ready'].includes(r.body.readiness.state));

    assert.equal((await call(w, STRANGER, `/agents/${uid}/skills/monthly-investor-update/readiness`)).status, 403);
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/write-a-poem/readiness`)).body.error, 'unknown_skill');
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/monthly-investor-update/readiness?from=2026-10`)).body.error, 'invalid_period');
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/monthly-investor-update/readiness?from=2026-11-01&to=2026-10-01`)).body.error, 'invalid_period');
    assert.equal((await call(w, SPONSOR, `/agents/${hex(999, 'b')}/skills/monthly-investor-update/readiness`)).status, 404);
  } finally { w.close(); }
});

test('a company agent reads a venture only when it is the company\'s', async () => {
  const w = world();
  try {
    w.agent(AGENT + 1, 'cfo', { scope: 'company' });
    w.db.prepare("INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES ('ucl-4667', ?, ?, 'founder')").run(SPONSOR, COMPANY);
    w.db.exec("INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (99, 'p99', 'Elsewhere', 100, NULL)");
    const uid = hex(AGENT + 1, 'b');
    const own = await call(w, SPONSOR, `/agents/${uid}/skills/cash-runway-snapshot/readiness?project=${PROJECT}`);
    assert.equal(own.status, 200, own.text);
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/cash-runway-snapshot/readiness?project=99`)).body.error, 'project_not_in_company');
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/cash-runway-snapshot/readiness?project=1%20OR%201`)).body.error, 'invalid_project');
  } finally { w.close(); }
});

test('D9602: a company agent\'s readiness for a project is answered to a member who can open it, for a sponsor who can', async () => {
  // Mutations checked: the asker's project check dropped → the member who is not on Kestrel reads its readiness;
  // the sponsor's check dropped → readiness is answered for an agent whose sponsor cannot open the project.
  const w = world();
  try {
    const link = w.db.prepare('INSERT INTO user_company_links (uid, user_id, company_id, role_in_company) VALUES (?, ?, ?, ?)');
    link.run('ucl-9602-a', SPONSOR, COMPANY, 'founder'); link.run('ucl-9602-b', MEMBER, COMPANY, 'member');
    w.agent(AGENT + 1, 'cfo', { scope: 'company' });                    // sponsored by Kestrel's owner
    w.agent(AGENT + 2, 'ceo', { scope: 'company', sponsor: MEMBER });   // sponsored by a member who is not on Kestrel
    const owned = hex(AGENT + 1, 'b'), members = hex(AGENT + 2, 'b');
    const path = (uid: string, project?: number) => `/agents/${uid}/skills/cash-runway-snapshot/readiness${project ? `?project=${project}` : ''}`;

    // The member reads the company agent's readiness, and not for a project they cannot open: as if it were not the company's.
    assert.equal((await call(w, MEMBER, path(owned))).status, 200);
    const closed = await call(w, MEMBER, path(owned, PROJECT));
    assert.deepEqual([closed.status, closed.body.error, closed.body.readiness], [404, 'project_not_in_company', undefined], closed.text);
    // The owner can open Kestrel; the agent's sponsor cannot, so the agent cannot work on it.
    const unsponsored = await call(w, SPONSOR, path(members, PROJECT));
    assert.deepEqual([unsponsored.status, unsponsored.body.error, unsponsored.body.readiness], [409, 'sponsor_not_on_project', undefined], unsponsored.text);
    assert.equal((await call(w, SPONSOR, path(owned, PROJECT))).status, 200, 'the owner, for an agent they sponsor');

    // On Kestrel, the member reads it, and their agent can work on it.
    w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(PROJECT, MEMBER);
    assert.equal((await call(w, MEMBER, path(owned, PROJECT))).status, 200);
    assert.equal((await call(w, SPONSOR, path(members, PROJECT))).status, 200);
    // A sponsor who is no longer active reads nothing.
    w.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(MEMBER);
    assert.equal((await call(w, SPONSOR, path(members, PROJECT))).body.error, 'sponsor_not_on_project');
  } finally { w.close(); }
});

test('D4667-p3: readiness names the one data-room document a run would work on, and refuses anything else as a document', async () => {
  const w = world();
  try {
    w.agent(AGENT, 'general_counsel');
    const doc = '6'.repeat(32);
    w.db.prepare("INSERT INTO data_room_files (id, uid, project_id, name, r2_key, updated_at) VALUES (80, ?, ?, 'Synthetic NDA.pdf', 'data-room/p7/nda', '2026-11-01 09:00:00')").run(doc, PROJECT);
    w.db.prepare("INSERT INTO data_room_search_state (file_id, project_id, status, passages, indexed_at) VALUES (80, ?, 'indexed', 1, '2026-11-01 10:00:00')").run(PROJECT);
    w.db.prepare("INSERT INTO data_room_passages (project_id, file_id, seq, text, vector_id) VALUES (?, 80, 0, 'Synthetic confidential terms 4411.', 'drf:80:0')").run(PROJECT);
    const uid = hex(AGENT, 'b');
    const input = (r: any) => r.body.readiness.inputs.find((i: any) => i.read === 'data_room.index');
    const none = await call(w, SPONSOR, `/agents/${uid}/skills/contract-clause-extraction/readiness`);
    assert.deepEqual([none.status, input(none).status, input(none).reason], [200, 'missing', 'not_selected'], none.text);
    // Mutation checked: the query not passed to the preflight → the document stays not_selected.
    const one = await call(w, SPONSOR, `/agents/${uid}/skills/contract-clause-extraction/readiness?document=data_room_file:${doc}`);
    assert.equal(input(one).status, 'available', one.text);
    assert.ok(!one.text.includes('4411'), 'statuses and reasons only: never the document\'s text');
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/contract-clause-extraction/readiness?document=1%20OR%201`)).body.error, 'invalid_document');
  } finally { w.close(); }
});

test('D4667-p4: readiness names the one fund a run would read, for a quarter, and refuses anything else as a fund', async () => {
  const w = world();
  try {
    w.agent(AGENT, 'cfo');
    w.db.prepare(`INSERT INTO team_rulebooks (uid, scope_kind, project_id, role_key, version, rules_json, created_by)
      VALUES ('book-route-p4', 'project', ?, 'cfo', 1, ?, ?)`).run(PROJECT, JSON.stringify({ ...roleOf('cfo')!.default_rules, reads: ['fund.performance', 'grow.records'] }), SPONSOR);
    w.db.exec(`INSERT INTO vc_funds (id, name, vintage_year, status, gp_user_id, company_id) VALUES (5, 'Synthetic Fund I', 2025, 'investing', ${SPONSOR}, ${COMPANY});
      INSERT INTO fund_capital_calls (uid, fund_id, call_number, amount_cents, line_count, created_at) VALUES ('call-route', 5, 1, 77123400, 1, '2026-08-15 09:00:00');`);
    const uid = hex(AGENT, 'b');
    const input = (r: any) => r.body.readiness.inputs.find((i: any) => i.read === 'fund.performance');
    const none = await call(w, SPONSOR, `/agents/${uid}/skills/lp-quarterly-letter-draft/readiness`);
    assert.deepEqual([none.status, input(none).status, input(none).reason], [200, 'missing', 'not_selected'], none.text);
    // Mutation checked: the query not passed to the preflight → the fund stays not_selected.
    const one = await call(w, SPONSOR, `/agents/${uid}/skills/lp-quarterly-letter-draft/readiness?fund=vc_fund:5&to=2026-09-30`);
    assert.equal(input(one).status, 'partial', one.text);
    assert.ok(!one.text.includes('77123400'), 'statuses and reasons only: never the fund\'s figures');
    assert.equal(input(await call(w, SPONSOR, `/agents/${uid}/skills/lp-quarterly-letter-draft/readiness?fund=vc_fund:6`)).reason, 'not_found');
    assert.equal((await call(w, SPONSOR, `/agents/${uid}/skills/lp-quarterly-letter-draft/readiness?fund=5%20OR%201`)).body.error, 'invalid_fund');
  } finally { w.close(); }
});
