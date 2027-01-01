/**
 * #10413 (D10413): the `github.repos` and `vercel.deployments` agent readers answer only what is connected to the run's
 * own venture, for its team, from the rows already synced. Synthetic ventures on the real migrated schema, read
 * through `readOne` as a run reads them. No provider is called.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_reader_build_connections.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { isWithheld, READ_MAX, readOne, type ReadContext } from '../src/services/agents/reads.ts';
import { DEPLOYMENT_LIMIT, REPOSITORY_LIMIT } from '../src/services/agents/readerBuildConnections.ts';
import { context, load } from '../src/agents/loop.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { PROJECT, SPONSOR, fakeAgentRun, loopDeps, world } from './_agent_engine_fixture.ts';

after(removeMigratedDatabases);
const REPOS = 'github.repos', DEPLOYS = 'vercel.deployments';
const SHA = 'a'.repeat(40), READ_AT = '2026-12-20 08:00:00';

/** Company 1 (member 2 founds project 1, member 4 holds a seat) and company 2 (member 3, project 5). Member 6 is on no team. */
function fixture() {
  const db = migratedDatabase();
  const u = db.prepare('INSERT INTO users(id, role, founder_id, name, email, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  for (const [id, role, fid] of [[2, 'founder', 100], [3, 'founder', 300], [4, 'founder', null], [6, 'admin', null]] as const) u.run(id, role, fid, `Synthetic member ${id}`, `synthetic-${id}@example.invalid`);
  const co = db.prepare('INSERT INTO company_profiles(id, uid, company_name) VALUES (?, ?, ?)');
  co.run(1, 'c'.repeat(32), 'Synthetic One'); co.run(2, 'd'.repeat(32), 'Synthetic Two');
  const seat = db.prepare("INSERT INTO user_company_links(uid, user_id, company_id, role_in_company, is_primary_admin) VALUES (lower(hex(randomblob(16))), ?, ?, 'Member', 0)");
  seat.run(2, 1); seat.run(4, 1); seat.run(3, 2);
  db.exec("INSERT INTO projects(id,name,founder_id,company_id) VALUES (1,'Synthetic venture',100,1),(5,'Other venture',300,2),(9,'Second venture',100,1)");
  const connect = (id: number, provider: 'github' | 'vercel', o: { user?: number; company?: number; project?: number | null; repositories?: string[]; status?: string; synced?: string | null; error?: string | null; enabled?: number } = {}) => {
    db.prepare(`INSERT INTO integrations(id, uid, user_id, provider_key, status, auth_type, config_json, last_synced_at, last_error_at) VALUES (?, ?, ?, ?, ?, 'oauth2', ?, ?, ?)`)
      .run(id, `int-${id}`, o.user ?? 2, provider, o.status ?? 'active', JSON.stringify({ project_id: o.project === undefined ? 1 : o.project, repositories: o.repositories ?? [], projects: ['prj_web'] }), o.synced === undefined ? READ_AT : o.synced, o.error ?? null);
    db.prepare('INSERT OR REPLACE INTO integration_companies(integration_id, company_id, enabled) VALUES (?, ?, ?)').run(id, o.company ?? 1, o.enabled ?? 1);
  };
  const facts = (id: number, repository: string, o: { project?: number; kind?: 'personal' | 'organisation'; licence?: string | null } = {}) => db
    .prepare('INSERT INTO github_repo_facts(integration_id, project_id, repository, owner_kind, owner_login, licence, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, o.project ?? 1, repository, o.kind ?? 'organisation', repository.split('/')[0], o.licence === undefined ? 'MIT' : o.licence, READ_AT);
  const fed = (id: number, kind: string, external: string, project = 1) => db
    .prepare("INSERT INTO connector_fed_items(integration_id, project_id, module, kind, external_id) VALUES (?, ?, 'synthetic', ?, ?)").run(id, project, kind, external);
  const vproject = (id: number, key: string, o: { project?: number; name?: string; state?: string } = {}) => db
    .prepare("INSERT INTO vercel_projects(integration_id, project_id, vercel_project_id, name, production_domain, live_state, live_since) VALUES (?, ?, ?, ?, 'private.example.invalid', ?, '2026-12-01T00:00:00Z')")
    .run(id, o.project ?? 1, key, o.name ?? key, o.state ?? 'live');
  const deploy = (id: number, uid: string, o: { project?: number; key?: string; target?: string; state?: string; at?: string; sha?: string | null; pr?: number | null } = {}) => db
    .prepare(`INSERT INTO vercel_deployments(integration_id, project_id, vercel_project_id, deployment_id, target, state, created_at, commit_sha, branch, pr_number, repository, preview_url, error_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'private-branch', ?, 'private-person/web', 'https://preview.example.invalid', 'PRIVATE_CODE')`)
    .run(id, o.project ?? 1, o.key ?? 'prj_web', uid, o.target ?? 'production', o.state ?? 'READY', o.at ?? '2026-12-10T00:00:00.000Z', o.sha === undefined ? SHA : o.sha, o.pr ?? null);
  const env: any = { DB: d1Over(db) };
  const ctx = (sponsor = 2, project: number | null = 1): ReadContext => ({
    scope: (project ? { kind: 'project', id: project, name: 'Synthetic', founder_id: 100, company_id: 1 } : { kind: 'company', id: 1, uid: 'c'.repeat(32), name: 'Synthetic One' }) as any,
    agent: { id: 70, sponsor_user_id: sponsor } as any, projectId: project,
  });
  const read = (key: string, ...a: Parameters<typeof ctx>) => readOne(env, key, ctx(...a)) as Promise<any>;
  return { db, env, connect, facts, fed, vproject, deploy, ctx, read, close: () => db.close() };
}
const withF = (fn: (f: ReturnType<typeof fixture>) => Promise<void>) => async () => { const f = fixture(); try { await fn(f); } finally { f.close(); } };

test('github.repos: this venture’s chosen repositories, with their recorded facts and counts', withF(async (f) => {
  f.connect(41, 'github', { repositories: ['acme/web', 'acme/API', 'acme/fresh'] });
  f.facts(41, 'acme/web'); f.facts(41, 'acme/API', { licence: null }); f.facts(41, 'acme/dropped');
  for (const [kind, id] of [['issue', 'issue:acme/web#1'], ['issue', 'issue:acme/web#2'], ['pull_request', 'pull:acme/web#3'], ['release', 'release:acme/web@77'], ['issue', 'issue:acme/dropped#1'], ['issue', 'issue:acme/web_x#1'], ['stack', 'stack:1:acme/web']]) f.fed(41, kind, id);
  f.fed(41, 'issue', 'issue:acme/web#9', 9);
  // Another company's connection, with a repository of the same name.
  f.connect(42, 'github', { user: 3, company: 2, project: 5, repositories: ['other/secret', 'acme/web'] }); f.facts(42, 'other/secret', { project: 5 }); f.fed(42, 'issue', 'issue:acme/web#5', 5);
  const r = await f.read(REPOS);
  assert.equal(r.untrusted, true);
  assert.deepEqual(r.data.records, [
    { repository: 'acme/API', owner_kind: 'organisation', licence: null, licence_note: 'No licence file', issues: 0, pull_requests: 0, releases: 0, at: READ_AT },
    { repository: 'fresh', owner_kind: null, licence: null, issues: null, pull_requests: null, releases: null, at: null, missing: ['owner_kind', 'licence', 'at'] },
    { repository: 'acme/web', owner_kind: 'organisation', licence: 'MIT', issues: 2, pull_requests: 1, releases: 1, at: READ_AT },
  ]);
  assert.deepEqual(r.data.coverage, { returned: 3, total: 3, omitted: 0, complete: true });
  assert.deepEqual(r.data.connection, { as_of: READ_AT, reconnect: null });
  assert.deepEqual(r.data.missing_fields, ['owner_kind', 'licence', 'at']);
  for (const s of ['dropped', 'secret']) assert.ok(!JSON.stringify(r).includes(s), s);
}));

test('github.repos: a personal account is named by its kind, never by its login', withF(async (f) => {
  f.connect(41, 'github', { repositories: ['private-person/side', 'unread-person/new'] }); f.facts(41, 'private-person/side', { kind: 'personal' });
  const r = await f.read(REPOS);
  assert.deepEqual(r.data.records.map((x: any) => [x.repository, x.owner_kind]), [['side', 'personal'], ['new', null]]);
  assert.ok(!/private-person|unread-person|example\.invalid|Synthetic member/.test(JSON.stringify(r)));
}));

test('github.repos: the same repository on two teammates’ connections is one, from the one that read it', withF(async (f) => {
  f.connect(41, 'github', { repositories: ['acme/web'], synced: '2026-12-22 00:00:00' }); f.connect(43, 'github', { user: 4, repositories: ['Acme/Web'] }); f.facts(43, 'Acme/Web');
  f.fed(43, 'issue', 'issue:Acme/Web#1');
  const r = await f.read(REPOS);
  assert.deepEqual(r.data.records.map((x: any) => [x.repository, x.issues]), [['Acme/Web', 1]]); assert.equal(r.data.coverage.total, 1);
  assert.equal(r.data.connection.as_of, READ_AT, 'the older of the two reads');
  // The other way round: the later connection has not read it, so the first one's record stays.
  f.connect(45, 'github', { user: 3, repositories: ['ACME/WEB'] });
  f.db.exec("INSERT INTO user_company_links(uid, user_id, company_id, role_in_company, is_primary_admin) VALUES ('joins', 3, 1, 'Member', 0)");
  assert.deepEqual((await f.read(REPOS)).data.records.map((x: any) => [x.repository, x.issues]), [['Acme/Web', 1]]);
}));

test('vercel.deployments: this venture’s projects and newest deployments, and nothing private', withF(async (f) => {
  f.connect(51, 'vercel'); f.vproject(51, 'prj_web', { name: 'web' }); f.vproject(51, 'prj_docs', { name: 'docs', state: 'not_deployed' });
  f.deploy(51, 'dpl_old', { at: '2026-12-01T00:00:00.000Z' }); f.deploy(51, 'dpl_new', { state: 'ERROR', at: '2026-12-11T00:00:00.000Z', sha: null });
  f.deploy(51, 'dpl_pr', { target: 'preview', at: '2026-12-12T00:00:00.000Z', pr: 12 }); f.deploy(51, 'dpl_gone', { key: 'prj_gone' });
  f.connect(52, 'vercel', { user: 3, company: 2, project: 5 }); f.vproject(52, 'prj_web', { project: 5, name: 'other-web' }); f.deploy(52, 'dpl_other', { project: 5 });
  const r = await f.read(DEPLOYS);
  assert.deepEqual(r.data.projects, [
    { name: 'docs', state: 'not_deployed', since: '2026-12-01T00:00:00Z', latest_production: null },
    { name: 'web', state: 'live', since: '2026-12-01T00:00:00Z', latest_production: { state: 'ERROR', at: '2026-12-11T00:00:00.000Z', commit: null } },
  ]);
  assert.deepEqual(r.data.records, [
    { ref: 'deployment:dpl_pr', project: 'web', target: 'preview', state: 'READY', at: '2026-12-12T00:00:00.000Z', commit: SHA, pull_request: 12 },
    { ref: 'deployment:dpl_new', project: 'web', target: 'production', state: 'ERROR', at: '2026-12-11T00:00:00.000Z', commit: null, pull_request: null },
    { ref: 'deployment:dpl_old', project: 'web', target: 'production', state: 'READY', at: '2026-12-01T00:00:00.000Z', commit: SHA, pull_request: null },
  ]);
  assert.deepEqual(r.data.coverage, { returned: 3, total: 3, omitted: 0, complete: true });
  assert.ok(!/private|example\.invalid|PRIVATE_CODE|other/i.test(JSON.stringify(r)));
}));

test('no connection, one turned off, one for another venture and one with nothing chosen each give a reason, never an empty list', withF(async (f) => {
  const why = async (key: string) => { const r = await f.read(key); assert.ok(isWithheld(r.data), key); assert.deepEqual(Object.keys(r.data).sort(), ['reason', 'withheld']); return r.data.reason; };
  const none = { [REPOS]: 'No GitHub connection reads this venture, so no repository is on record.', [DEPLOYS]: 'No Vercel connection reads this venture, so no deployment is on record.' };
  const check = async (label: string) => { for (const k of [REPOS, DEPLOYS]) assert.equal(await why(k), none[k], `${label} ${k}`); };
  await check('none');
  f.connect(41, 'github', { repositories: ['acme/web'] }); f.facts(41, 'acme/web'); f.connect(51, 'vercel'); f.vproject(51, 'prj_web'); f.deploy(51, 'dpl_1');
  for (const k of [REPOS, DEPLOYS]) assert.equal((await f.read(k)).data.records.length, 1);
  f.db.exec('UPDATE integration_companies SET enabled = 0'); await check('turned off for the company'); f.db.exec('UPDATE integration_companies SET enabled = 1');
  f.db.exec("UPDATE integrations SET status = 'disconnected'"); await check('disconnected'); f.db.exec("UPDATE integrations SET status = 'active'");
  f.db.exec("UPDATE integrations SET config_json = json_set(config_json, '$.project_id', 9)"); await check('moved to another venture'); f.db.exec("UPDATE integrations SET config_json = json_set(config_json, '$.project_id', 1)");
  f.db.exec('DELETE FROM user_company_links WHERE user_id = 2'); await check('its owner left the company');
  f.db.exec("INSERT INTO user_company_links(uid, user_id, company_id, role_in_company, is_primary_admin) VALUES ('back', 2, 1, 'Member', 0)");
  f.db.exec("UPDATE integrations SET config_json = json_set(config_json, '$.repositories', json('[]'))"); f.db.exec('DELETE FROM vercel_projects');
  assert.equal(await why(REPOS), 'GitHub is connected to this venture, and no repository is chosen on it yet.');
  assert.equal(await why(DEPLOYS), 'Vercel is connected to this venture, and has not brought any project yet.');
}));

test('rows left from another venture, a connection turned off, or one of another company never reach the answer', withF(async (f) => {
  // Connection 41 and 51 fed project 9 before they were moved to project 1.
  f.connect(41, 'github', { repositories: ['acme/web'] }); f.facts(41, 'acme/web', { project: 9, licence: 'LEFT-OVER' });
  f.connect(51, 'vercel'); f.vproject(51, 'prj_web', { name: 'web' }); f.deploy(51, 'dpl_now'); f.vproject(51, 'prj_web', { project: 9, name: 'left-over' }); f.deploy(51, 'dpl_left', { project: 9 });
  // A teammate's connections were turned off for the company; their rows are still there.
  f.connect(43, 'github', { user: 4, repositories: ['acme/off'], enabled: 0 }); f.facts(43, 'acme/off');
  f.connect(53, 'vercel', { user: 4, enabled: 0 }); f.vproject(53, 'prj_off', { name: 'off' }); f.deploy(53, 'dpl_off', { key: 'prj_off' });
  // Another company's member names this venture in their own connection.
  f.connect(44, 'github', { user: 3, company: 2, repositories: ['other/web'] }); f.facts(44, 'other/web');
  f.connect(54, 'vercel', { user: 3, company: 2 }); f.vproject(54, 'prj_x', { name: 'other-web' }); f.deploy(54, 'dpl_x', { key: 'prj_x' });
  const g = await f.read(REPOS), v = await f.read(DEPLOYS);
  assert.deepEqual(g.data.records.map((x: any) => [x.repository, x.licence]), [['web', null]]);
  assert.deepEqual(v.data.projects.map((x: any) => x.name), ['web']); assert.deepEqual(v.data.records.map((x: any) => x.ref), ['deployment:dpl_now']); assert.equal(v.data.coverage.total, 1);
}));

test('a connection whose sign-in failed says since when, and still answers what it last read', withF(async (f) => {
  const error = '2026-12-21 09:00:00';
  f.connect(41, 'github', { repositories: ['acme/web'], status: 'error', error }); f.facts(41, 'acme/web'); f.connect(51, 'vercel', { status: 'error', error }); f.vproject(51, 'prj_web', { name: 'web' }); f.deploy(51, 'dpl_1');
  const g = await f.read(REPOS), v = await f.read(DEPLOYS);
  assert.deepEqual(g.data.connection, { as_of: READ_AT, reconnect: { since: error, project: null } }); assert.equal(g.data.records.length, 1);
  assert.deepEqual(v.data.connection, { as_of: READ_AT, reconnect: { since: error, project: 'web' } }); assert.equal(v.data.records.length, 1);
}));

test('only the venture’s team: a teammate reads it; an outsider, an admin, a gone sponsor and a run about no venture do not', withF(async (f) => {
  f.connect(41, 'github', { repositories: ['acme/web'] }); f.facts(41, 'acme/web'); f.connect(51, 'vercel'); f.vproject(51, 'prj_web'); f.deploy(51, 'dpl_1');
  for (const [key, team, none] of [[REPOS, "Only the venture's team reads its repositories.", 'Repositories are connected to a venture, and this run is about none.'], [DEPLOYS, "Only the venture's team reads its deployments.", 'Deployments are connected to a venture, and this run is about none.']]) {
    assert.equal((await f.read(key, 4)).data.records.length, 1, 'a teammate');
    for (const who of [3, 6, 99]) assert.deepEqual((await f.read(key, who)).data, { withheld: true, reason: team }, `${key} ${who}`);
    assert.deepEqual((await f.read(key, 2, null)).data, { withheld: true, reason: none });
  }
}));

test('a failed query throws, and is never an empty list', withF(async (f) => {
  f.connect(41, 'github', { repositories: ['acme/web'] }); f.connect(51, 'vercel'); f.vproject(51, 'prj_web');
  f.db.exec('ALTER TABLE github_repo_facts RENAME TO gone_1'); await assert.rejects(f.read(REPOS), /github_repo_facts/);
  f.db.exec('ALTER TABLE vercel_deployments RENAME TO gone_2'); await assert.rejects(f.read(DEPLOYS), /vercel_deployments/);
  f.db.exec('ALTER TABLE integration_companies RENAME TO gone_3'); for (const k of [REPOS, DEPLOYS]) await assert.rejects(f.read(k), /integration_companies/);
}));

test('a long list fits a run, and says how much was left out', withF(async (f) => {
  const names = Array.from({ length: REPOSITORY_LIMIT + 6 }, (_, i) => `acme/${String(i).padStart(2, '0')}-${'r'.repeat(60)}`);
  f.connect(41, 'github', { repositories: names }); for (const n of names) f.facts(41, n);
  f.connect(51, 'vercel'); f.vproject(51, 'prj_web', { name: 'w'.repeat(100) });
  for (let i = 0; i < DEPLOYMENT_LIMIT + 5; i += 1) f.deploy(51, `dpl_${'x'.repeat(28)}${String(i).padStart(2, '0')}`, { at: `2026-12-10T00:00:${String(i).padStart(2, '0')}.000Z`, target: 'preview' });
  for (const [key, limit, total] of [[REPOS, REPOSITORY_LIMIT, REPOSITORY_LIMIT + 6], [DEPLOYS, DEPLOYMENT_LIMIT, DEPLOYMENT_LIMIT + 5]] as const) {
    const r = await f.read(key);
    assert.ok(new TextEncoder().encode(JSON.stringify(r.data)).length <= READ_MAX, key); assert.ok(!r.truncated, key);
    assert.deepEqual(r.data.coverage, { returned: limit, total, omitted: total - limit, complete: false }); assert.equal(r.data.records.length, limit);
  }
  assert.ok((await f.read(DEPLOYS)).data.records[0].ref.endsWith(String(DEPLOYMENT_LIMIT + 4)), 'the newest is first');
}));

test('a default CTO agent’s run is no longer refused for a missing reader', async () => {
  const w = world();
  try {
    w.agent(80, 'cto'); w.task(800, 80);
    const a = await w.runtime.admit({ kind: 'project', id: PROJECT }, { agentId: 80, taskId: 800, by: SPONSOR, source: 'person' });
    assert.ok(a.ok, JSON.stringify(a));
    const d = loopDeps(w, fakeAgentRun(w).fn);
    assert.ok((await load(d, a.run.uid)).go);
    assert.equal((await context(d, a.run.uid)).go, true);
  } finally { w.close(); }
});
