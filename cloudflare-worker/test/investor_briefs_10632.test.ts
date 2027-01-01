/**
 * D10632 part 2 (#10632): the investor brief's versions, who may read them, and the fund directory query made from
 * one, over the migrated schema with signed requests. Every venture, person, fund and figure here is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/investor_briefs_10632.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/investor_briefs.ts';
import { directoryQuery, readBrief, saveBrief } from '../src/services/investorBrief.ts';
import { parseDirectoryQuery } from '../src/services/researchFundDirectory.ts';
import { matchRead } from '../src/services/capRelReads.ts';

const JWT_SECRET = 'synthetic-10632-only-not-a-real-credential'.repeat(2);
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, STRANGER = 4, INVESTOR = 5, ADMIN = 6, PROJECT = 50, OTHER = 51;

function world() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FOUNDER, 'founder', 'Fay', 'fay@example.test', 10); u.run(COFOUNDER, 'founder', 'Cid', 'cid@example.test', 20);
  u.run(ADVISOR, 'advisor', 'Ava', 'ava@example.test', null); u.run(STRANGER, 'founder', 'Sol', 'sol@example.test', 40);
  u.run(INVESTOR, 'investor', 'Ivy', 'ivy@example.test', null); u.run(ADMIN, 'admin', 'Ada', 'ada@example.test', null);
  const p = db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)');
  p.run(PROJECT, 'Venture', 10); p.run(OTHER, 'Other', 40);
  const m = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, 'accepted')");
  m.run(PROJECT, COFOUNDER, 'cofounder'); m.run(PROJECT, ADVISOR, 'advisor'); m.run(PROJECT, INVESTOR, 'investor');
  const k = db.prepare(`INSERT OR REPLACE INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of) VALUES (?, ?, 1, 'Made up', 'Made up', '2026-12-25')`);
  k.run('climate-tech', 'Climate tech'); k.run('fintech', 'Fintech');
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  return { db, env, count: () => Number((db.prepare('SELECT COUNT(*) AS n FROM founder_investor_briefs').get() as any).n) };
}

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function call(env: any, method: string, path: string, who: number | null, body?: unknown, claims: object = {}) {
  const headers: Record<string, string> = body === undefined ? {} : { 'content-type': 'application/json' };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(`/api/investor-briefs${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: res.status, body: await res.json() as any, cache: res.headers.get('cache-control') };
}

const FULL = { cheque: { min: 250000, max: 750000, currency: 'usd' }, stage: 'seed', invests_in: ['ie', 'GB', 'europe', 'IE'], focus: ['Fintech', 'climate-tech'], role: 'either', exclusions: ['Funds already in the cap table'] };
const code = (e: any) => [e.status, e.code, e.extra?.field];
/** The refusal a route answered with. */
const why = (a: any) => ({ ...a.body, code: a.body?.error });
const refused = (input: any) => { try { readBrief(input); } catch (e) { return code(e); } return null; };

test('a venture with no brief says not recorded; the first save is v1 with everything in the directory’s own words', async () => {
  const { env, db } = world();
  const none = await call(env, 'GET', `/${PROJECT}`, FOUNDER);
  assert.deepEqual([none.status, none.body, none.cache], [200, { state: 'not_recorded', current: null, versions: [], versions_cut: false }, 'private, no-store']);
  const made = await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, ...FULL });
  assert.deepEqual([made.status, made.body.state, made.body.version, made.body.saved_by_you], [200, 'created', 1, true]);
  assert.deepEqual(made.body.brief, { cheque: { min: 250000, max: 750000, currency: 'USD' }, stage: 'seed', invests_in: ['Europe', 'GB', 'IE'], focus: ['climate-tech', 'fintech'], role: 'either', exclusions: ['Funds already in the cap table'] });
  assert.deepEqual(made.body.not_recorded, []);
  const log = db.prepare("SELECT project_id, user_id, details, actor FROM activity_logs WHERE entity_type = 'raise.investor-brief'").all().map((x) => ({ ...x }));
  assert.deepEqual(log, [{ project_id: PROJECT, user_id: FOUNDER, details: 'Saved investor brief v1.', actor: `user:${FOUNDER}` }]);
});

test('an edit is the next version and the earlier one stays; the same content writes nothing; a left-out field is not recorded', async () => {
  const { env, count } = world();
  await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, ...FULL });
  const same = await call(env, 'POST', `/${PROJECT}`, COFOUNDER, { base_version: 1, ...FULL, invests_in: ['Europe', 'IE', 'GB'] });
  assert.deepEqual([same.body.state, same.body.version, same.body.saved_by_you, count()], ['unchanged', 1, false, 1]);
  const two = await call(env, 'POST', `/${PROJECT}`, COFOUNDER, { base_version: 1, stage: 'series_a' });
  assert.deepEqual([two.body.state, two.body.version, two.body.not_recorded], ['created', 2, ['cheque', 'invests_in', 'focus', 'role', 'exclusions']]);
  const now = await call(env, 'GET', `/${PROJECT}`, FOUNDER);
  assert.deepEqual([now.body.current.version, now.body.versions.map((v: any) => [v.version, v.saved_by_you])], [2, [[2, false], [1, true]]]);
  const one = await call(env, 'GET', `/${PROJECT}/versions/1`, FOUNDER);
  assert.deepEqual([one.body.version, one.body.brief.stage], [1, 'seed']);
  const gone = await call(env, 'GET', `/${PROJECT}/versions/9`, FOUNDER);
  assert.deepEqual([gone.status, why(gone).code], [404, 'version_not_found']);
});

test('a save over a version someone replaced is refused and names the current one; two at once leave one winner', async () => {
  const { env, count, db } = world();
  await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, stage: 'seed' });
  await call(env, 'POST', `/${PROJECT}`, COFOUNDER, { base_version: 1, stage: 'series_a' });
  for (const base_version of [1, 0, 7]) {
    const stale = await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version, stage: 'series_b' });
    assert.deepEqual([stale.status, why(stale).code, why(stale).version, count()], [409, 'brief_changed', 2, 2]);
  }
  const both = await Promise.allSettled(['growth', 'pre_seed'].map((stage) => saveBrief(env, PROJECT, { id: FOUNDER } as any, { base_version: 2, stage })));
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(count(), 3);
  assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE entity_type = 'raise.investor-brief'").get() as any).n), 3);
  for (const base_version of [undefined, -1, '2', 1.5]) assert.equal((await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version, stage: 'seed' })).body.error, 'base_version_required');
});

test('one market written two ways is one market, so the directory still filters by it', () => {
  const b = readBrief({ focus: ['Fintech', 'fintech', ' FINTECH '] });
  assert.deepEqual(b.focus, ['fintech']);
  assert.deepEqual(directoryQuery(b), { query: { focus: 'fintech' }, not_applied: [] });
});

test('a saved version cannot be changed, and a deleted venture’s brief cannot be read', async () => {
  const { env, db, count } = world();
  await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, stage: 'seed' });
  assert.throws(() => db.exec(`UPDATE founder_investor_briefs SET body_json = '{}'`), /founder_investor_brief_immutable/);
  db.exec(`PRAGMA foreign_keys = ON; UPDATE projects SET deleted_at = '2026-12-25' WHERE id = ${PROJECT}`);
  assert.equal((await call(env, 'GET', `/${PROJECT}`, FOUNDER)).status, 404);
  assert.equal(count(), 1);
});

test('only the people who work the venture’s raise can read or write; everyone else gets one answer', async () => {
  const { env, count } = world();
  await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, stage: 'seed' });
  assert.equal((await call(env, 'GET', `/${PROJECT}`, COFOUNDER)).status, 200);
  const answers = [];
  for (const who of [ADVISOR, STRANGER, INVESTOR, ADMIN]) {
    for (const [method, path, body] of [['GET', `/${PROJECT}`], ['GET', `/${PROJECT}/versions/1`], ['POST', `/${PROJECT}`, { base_version: 1, stage: 'growth' }]] as const) answers.push(await call(env, method, path, who, body));
  }
  answers.push(await call(env, 'GET', '/999', FOUNDER), await call(env, 'GET', '/x', FOUNDER), await call(env, 'GET', `/${PROJECT}`, FOUNDER, undefined, { impersonated_by: ADMIN }));
  for (const a of answers) assert.deepEqual([a.status, why(a).code], [404, 'project_not_found']);
  assert.equal(count(), 1);
  assert.equal((await call(env, 'GET', `/${PROJECT}`, null)).status, 401);
  assert.equal((await call(env, 'GET', `/${OTHER}`, FOUNDER)).status, 404);
  // Each venture's versions are its own, though both have a v1.
  await call(env, 'POST', `/${OTHER}`, STRANGER, { base_version: 0, stage: 'growth' });
  for (const [who, project, stage] of [[FOUNDER, PROJECT, 'seed'], [STRANGER, OTHER, 'growth']] as const) {
    assert.equal((await call(env, 'GET', `/${project}/versions/1`, who)).body.brief.stage, stage);
    assert.equal((await call(env, 'GET', `/${project}`, who)).body.versions.length, 1);
  }
});

test('a value outside the platform’s vocabulary is refused and names its field', async () => {
  assert.deepEqual(refused({ stage: 'late_stage' }), [400, 'invalid_brief', 'stage']);
  assert.deepEqual(refused({ stage: 'none' }), [400, 'invalid_brief', 'stage']);
  assert.deepEqual(refused({ invests_in: ['Atlantis'] }), [400, 'invalid_brief', 'invests_in']);
  assert.deepEqual(refused({ invests_in: ['none'] }), [400, 'invalid_brief', 'invests_in']);
  assert.deepEqual(refused({ invests_in: 'GB' }), [400, 'invalid_brief', 'invests_in']);
  assert.deepEqual(refused({ invests_in: Array.from({ length: 11 }, (_, i) => `A${String.fromCharCode(65 + i)}`) }), [400, 'invalid_brief', 'invests_in']);
  assert.equal(readBrief({ invests_in: Array.from({ length: 10 }, (_, i) => `A${String.fromCharCode(65 + i)}`) }).invests_in.length, 10);
  assert.deepEqual(refused({ cheque: { min: 1, max: 2 } }), [400, 'invalid_brief', 'cheque']);
  assert.deepEqual(refused({ cheque: { min: 3, max: 2, currency: 'USD' } }), [400, 'invalid_brief', 'cheque']);
  assert.deepEqual(refused({ cheque: { min: 0, max: 2, currency: 'USD' } }), [400, 'invalid_brief', 'cheque']);
  assert.deepEqual(refused({ cheque: { min: 1.5, max: 2, currency: 'USD' } }), [400, 'invalid_brief', 'cheque']);
  assert.deepEqual(refused({ cheque: { min: 1, max: 2, currency: 'dollars' } }), [400, 'invalid_brief', 'cheque']);
  assert.deepEqual(refused({ cheque: { min: 1, max: 2_000_000_000_000, currency: 'USD' } }), [400, 'invalid_brief', 'cheque']);
  assert.deepEqual(refused({ role: 'boss' }), [400, 'invalid_brief', 'role']);
  assert.deepEqual(refused({ exclusions: ['x'.repeat(201)] }), [400, 'invalid_brief', 'exclusions']);
  assert.equal(refused({ exclusions: ['x'.repeat(200)] }), null);
  assert.deepEqual(refused({ exclusions: Array.from({ length: 21 }, (_, i) => `${i}`) }), [400, 'invalid_brief', 'exclusions']);
  assert.deepEqual(refused({ invests_in: [], exclusions: [] }), [400, 'empty_brief', undefined]);
  const { env, count } = world();
  const market = await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, focus: ['fintech', 'made-up'] });
  assert.deepEqual([market.status, why(market).code, why(market).field, count()], [400, 'invalid_brief', 'focus', 0]);
  assert.match(why(market).message, /made-up/);
});

test('the directory query carries what the directory can apply and says what it cannot', () => {
  const b = readBrief(FULL);
  const wide = directoryQuery(b);
  assert.deepEqual(wide.query, { stage: 'seed' });
  assert.deepEqual(wide.not_applied.map((x) => x.field), ['cheque', 'invests_in', 'focus', 'role', 'exclusions']);
  assert.ok(wide.not_applied.every((x) => x.reason));
  const picked = directoryQuery(b, { cheque: '250000', invests_in: 'Europe', focus: 'fintech' });
  assert.deepEqual(picked.query, { stage: 'seed', cheque: '250000', cheque_currency: 'USD', invests_in: 'Europe', focus: 'fintech' });
  assert.deepEqual(picked.not_applied.map((x) => x.field), ['role', 'exclusions']);
  assert.equal(directoryQuery(b, { cheque: '750000' }).query.cheque, '750000');
  for (const p of [{ cheque: '249999' }, { cheque: '750001' }, { cheque: 'none' }, { cheque: '' }, { invests_in: 'FR' }, { focus: 'health' }]) assert.throws(() => directoryQuery(b, p), (e: any) => e.code === 'outside_brief' && e.extra.field === Object.keys(p)[0]);
  const one = directoryQuery(readBrief({ cheque: { min: 500000, max: 500000, currency: 'GBP' }, invests_in: ['gb'], focus: ['fintech'] }));
  assert.deepEqual(one, { query: { cheque: '500000', cheque_currency: 'GBP', invests_in: 'GB', focus: 'fintech' }, not_applied: [] });
  assert.throws(() => directoryQuery(readBrief({ stage: 'seed' }), { cheque: '5' }), (e: any) => e.code === 'outside_brief');
});

test('both directory reads take the query as it is: the parser keeps every value, and Match answers for it', async () => {
  const { env } = world();
  await call(env, 'POST', `/${PROJECT}`, FOUNDER, { base_version: 0, ...FULL });
  const { body } = await call(env, 'GET', `/${PROJECT}?cheque=500000&invests_in=GB&focus=climate-tech`, FOUNDER);
  const q = body.current.directory.query;
  const parsed = parseDirectoryQuery((k) => q[k]);
  assert.deepEqual([parsed.stage, parsed.cheque, parsed.cheque_currency, parsed.invests_in, parsed.focus], ['seed', 500000, 'USD', { vocabulary: 'country', term: 'GB' }, 'climate-tech']);
  const match: any = await matchRead(env, { projectId: PROJECT, callerUserId: FOUNDER, get: (k) => q[k] });
  assert.ok(Array.isArray(match.items ?? match.funds), Object.keys(match).join());
  assert.equal((await call(env, 'GET', `/${PROJECT}?cheque=1`, FOUNDER)).body.error, 'outside_brief');
  assert.equal((await call(env, 'GET', `/${PROJECT}/versions/1?focus=fintech`, FOUNDER)).body.directory.query.focus, 'fintech');
});

test('a store that cannot be read says so, and is never an empty brief', async () => {
  const { env, db } = world();
  db.exec('DROP TABLE founder_investor_briefs');
  for (const [method, body] of [['GET'], ['POST', { base_version: 0, stage: 'seed' }]] as const) {
    const a = await call(env, method, `/${PROJECT}`, FOUNDER, body);
    assert.deepEqual([a.status, why(a).code], [503, 'brief_unreadable']);
  }
});
