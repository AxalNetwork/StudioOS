/**
 * D5454 part 7 (#5454) — a company always has at least one real project: `POST /company/create` writes its first one
 * in the same batch, and a company's only live project is neither moved out nor deleted. Real routes over SQLite;
 * every person, company and project is made up (`_portfolio_d1415_fixture.ts`).
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/company_first_project_5454.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { ADA, CY, DEE, EVE, NORTH, SOUTH, WEST, VENTURE, SOLO, PRIVATE, call, envOf, fixture } from './_portfolio_d1415_fixture.ts';
import adminRoutes from '../src/routes/admin.ts';
import { planFirstProject } from '../src/services/companyProjectRule.ts';

const n = (db: any, sql: string, ...a: any[]) => Number((db.prepare(sql).get(...a) as any).n);
const project = (db: any, id: number) => ({ ...(db.prepare('SELECT company_id, slug, deleted_at FROM projects WHERE id = ?').get(id) as any) });
const paid = (db: any) => db.exec("UPDATE users SET subscription_tier = 'growth'");
const beside = (db: any, id: number, company: number, founder = 101) =>
  db.prepare("INSERT INTO projects (id, name, founder_id, company_id) VALUES (?, 'Beside', ?, ?)").run(id, founder, company);
const create = (env: any, who: number, first_project?: unknown, extra = {}) =>
  call(env, who, 'POST', '/api/company/create', { company_name: 'Tidewater', ...(first_project === undefined ? {} : { first_project }), ...extra });
const rows = (db: any) => ['company_profiles', 'user_company_links', 'projects', 'deals', 'company_membership_events', 'activity_logs', 'slug_history']
  .map((t) => n(db, `SELECT COUNT(*) AS n FROM ${t}`));

test('a new first project: the company, its admin, the project, its deal and its log line land together', async () => {
  const db = fixture(); paid(db); const env = envOf(db);
  const res = await create(env, ADA, { name: '  Tide One ' });
  assert.equal(res.status, 200, res.text);
  const co = (db.prepare("SELECT id FROM company_profiles WHERE company_name = 'Tidewater'").get() as any).id;
  const p = db.prepare('SELECT id, name, founder_id, stage, slug FROM projects WHERE company_id = ?').all(co) as any[];
  assert.deepEqual(p.map(({ id, ...r }) => r), [{ name: 'Tide One', founder_id: 101, stage: 'idea', slug: 'tide-one' }]);
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM deals WHERE project_id = ? AND status = 'applied'", p[0].id), 1);
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM activity_logs WHERE project_id = ? AND action = 'project_created'", p[0].id), 1);
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM company_membership_events WHERE company_id = ? AND kind = 'join'", co), 1);
});

test('a standalone project as the first: it moves in with its address, its event, one owed step, and its room access ended', async () => {
  const db = fixture(); const env = envOf(db); // Ada is on Free: moving a project she holds needs no plan space.
  db.prepare("INSERT INTO data_room_grants (uid, project_id, investor_user_id, granted_by_user_id) VALUES ('g-1', ?, ?, ?)").run(SOLO, CY, ADA);
  const res = await create(env, ADA, { id: SOLO });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(project(db, SOLO), { company_id: res.body.id, slug: 'solo', deleted_at: null });
  const ev = db.prepare("SELECT company_id, before_json, after_json FROM company_membership_events WHERE kind = 'project_move'").all() as any[];
  assert.deepEqual(ev.map((e) => [e.company_id, JSON.parse(e.before_json), JSON.parse(e.after_json)]), [[res.body.id, { company_id: null }, { company_id: res.body.id }]]);
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM data_room_grants WHERE status = 'active'"), 0);
  assert.deepEqual({ ...(db.prepare('SELECT project_id, from_company_id, to_company_id, status FROM project_move_followups').get() as any) },
    { project_id: SOLO, from_company_id: null, to_company_id: res.body.id, status: 'done' });
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM slug_history WHERE slug = 'solo' AND scope_company_id IS NULL"), 1, 'the old address still resolves');
});

test('no company is written without a project the caller may use', async () => {
  const db = fixture(); const env = envOf(db); const before = rows(db);
  const cases: [string, number, unknown, number, string][] = [
    ['none sent', ADA, undefined, 400, 'first_project_required'],
    ['a blank name', ADA, { name: '   ' }, 400, 'first_project_required'],
    ['a name too long', ADA, { name: 'x'.repeat(201) }, 400, 'first_project_invalid'],
    ['an id that is not one', ADA, { id: 'eleven' }, 400, 'first_project_invalid'],
    ['a project already in a company', ADA, { id: VENTURE }, 404, 'first_project_not_found'],
    ['another founder\'s standalone project', DEE, { id: SOLO }, 404, 'first_project_not_found'],
    ['an admin naming a founder\'s project', EVE, { id: SOLO }, 404, 'first_project_not_found'],
    ['no such project', ADA, { id: 9999 }, 404, 'first_project_not_found'],
  ];
  for (const [label, who, first, status, code] of cases) {
    const res = await create(env, who, first);
    assert.deepEqual([res.status, res.body.error], [status, code], label);
  }
  db.prepare("UPDATE projects SET deleted_at = '2026-12-01' WHERE id = ?").run(SOLO);
  assert.equal((await create(env, ADA, { id: SOLO })).status, 404, 'one in the trash');
  db.prepare('UPDATE projects SET deleted_at = NULL WHERE id = ?').run(SOLO);
  assert.equal((await create(env, ADA, { name: 'Second' })).status, 402, 'Free holds one project, so a new one asks for a plan');
  assert.equal((await create(env, DEE, { name: 'Second' })).status, 402, 'at exactly one, too');
  assert.deepEqual(rows(db), before);
});

test('a project that leaves standalone between the read and the write takes the company down with it', async () => {
  const db = fixture(); const env = envOf(db); const before = rows(db);
  const inner = env.DB;
  env.DB = { ...inner, batch(s: any[]) { db.prepare('UPDATE projects SET company_id = ? WHERE id = ?').run(SOUTH, SOLO); return inner.batch(s); } };
  const res = await create(env, ADA, { id: SOLO });
  assert.deepEqual([res.status, res.body.error], [409, 'conflict'], res.text);
  assert.equal(project(db, SOLO).company_id, SOUTH);
  assert.deepEqual(rows(db), before);
});

test('a company\'s only live project is not moved out, to nowhere or to another company; with another beside it, it is', async () => {
  const db = fixture(); const env = envOf(db);
  beside(db, 90, NORTH); db.prepare("UPDATE projects SET deleted_at = '2026-12-01' WHERE id = 90").run(); // one in the trash does not count
  for (const to of [null, SOUTH]) {
    const res = await call(env, ADA, 'POST', `/api/projects/${VENTURE}/move`, { company_id: to });
    assert.deepEqual([res.status, res.body.error], [409, 'last_project']);
  }
  assert.equal(project(db, VENTURE).company_id, NORTH);
  beside(db, 91, NORTH);
  assert.equal((await call(env, ADA, 'POST', `/api/projects/${VENTURE}/move`, { company_id: SOUTH })).status, 200);
});

test('two moves at once leave one project behind', async () => {
  const db = fixture(); const env = envOf(db); beside(db, 91, NORTH);
  const inner = env.DB; const held: (() => void)[] = [];
  // Both requests pass their checks, then their batches run one after the other.
  env.DB = { ...inner, async batch(s: any[]) { await new Promise<void>((go) => { held.push(go); if (held.length === 2) held.forEach((f) => f()); }); return inner.batch(s); } };
  const out = await Promise.all([VENTURE, 91].map((id) => call(env, ADA, 'POST', `/api/projects/${id}/move`, { company_id: null })));
  assert.deepEqual(out.map((r) => r.status).sort(), [200, 409]);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM projects WHERE company_id = ? AND deleted_at IS NULL', NORTH), 1);
});

test('a company\'s only live project is not deleted, by its owner or an admin, softly or for good', async () => {
  const db = fixture(); const env = envOf(db);
  // HQ changes a company's projects only with a seat there (D5366), so the admin has one.
  db.prepare("INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin) VALUES ('l-eve', ?, ?, 'Admin', 0)").run(WEST, EVE);
  for (const [who, path] of [[DEE, ''], [EVE, ''], [EVE, '?hard=true']] as const) {
    const res = await call(env, who, 'DELETE', `/api/projects/${PRIVATE}${path}`);
    assert.deepEqual([res.status, res.body.error], [409, 'last_project'], `${who}${path}: ${res.text}`);
  }
  assert.deepEqual(project(db, PRIVATE), { company_id: WEST, slug: 'private', deleted_at: null });
  beside(db, 92, WEST, 104);
  assert.equal((await call(env, DEE, 'DELETE', `/api/projects/${PRIVATE}`)).status, 200);
  assert.equal((await call(env, DEE, 'DELETE', '/api/projects/92')).status, 409, 'the one left is now the last');
  assert.equal((await call(env, DEE, 'DELETE', `/api/projects/${PRIVATE}`)).body.already_trashed, true);
  assert.equal((await call(env, ADA, 'DELETE', `/api/projects/${SOLO}`)).status, 200, 'a standalone project is free to go');
});

test('two deletes at once leave one project behind', async () => {
  const db = fixture(); const env = envOf(db); beside(db, 92, WEST, 104);
  // The other project goes just before this delete's own write.
  const inner = env.DB;
  env.DB = { ...inner, prepare(sql: string) {
    if (sql.startsWith('UPDATE projects SET deleted_at = CURRENT_TIMESTAMP')) db.prepare("UPDATE projects SET deleted_at = '2026-12-24' WHERE id = 92").run();
    return inner.prepare(sql);
  } };
  const res = await call(env, DEE, 'DELETE', `/api/projects/${PRIVATE}`);
  assert.deepEqual([res.status, res.body.error], [409, 'last_project']);
  assert.equal(project(db, PRIVATE).deleted_at, null);
});

test('the HQ permanent delete refuses a company\'s only live project before it removes anything', async () => {
  const db = fixture(); const env = envOf(db);
  const token = await new SignJWT({ user_id: EVE, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const app = new Hono(); app.route('/api/admin', adminRoutes);
  const res = await app.request(`/api/admin/projects/${PRIVATE}/hard-delete`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }, env);
  assert.deepEqual([res.status, ((await res.json()) as any).error], [409, 'last_project']);
  assert.equal(project(db, PRIVATE).company_id, WEST);
});

test('a support session creates neither a company nor a project', async () => {
  const c: any = { env: envOf(fixture()), json: (body: any, status: number) => new Response(JSON.stringify(body), { status }), get: () => undefined, req: { header: () => undefined } };
  const out = await planFirstProject(c, { id: ADA } as any, { id: SOLO }, 'new-co', true, async () => 101);
  assert.ok(out instanceof Response);
  assert.deepEqual([out.status, ((await out.json()) as any).error], [403, 'support_read_only']);
});

// The owner, 2026-12-26 (question 28 on #1008): only people who can own a project are asked for one.
for (const role of ['partner', 'investor', 'advisor', 'admin']) {
  test(`${role}: the company is made with no project, and one nobody would own is refused`, async () => {
    const db = fixture(); db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, CY); const env = envOf(db); const before = rows(db);
    const named = await create(env, CY, { name: 'Orphan' });
    assert.deepEqual([named.status, named.body.error], [403, 'first_project_needs_founder']);
    assert.equal((await create(env, CY, { id: SOLO })).body.error, 'first_project_not_found');
    assert.deepEqual(rows(db), before);
    const res = await create(env, CY);
    assert.equal(res.status, 200, res.text);
    assert.equal(n(db, 'SELECT COUNT(*) AS n FROM projects WHERE company_id = ?', res.body.id), 0);
    assert.equal(n(db, 'SELECT COUNT(*) AS n FROM user_company_links WHERE company_id = ? AND user_id = ? AND is_primary_admin = 1', res.body.id, CY), 1);
  });
}

test('a support session acting for a partner makes no company, though none asks it for a project', async () => {
  const db = fixture(); db.prepare("UPDATE users SET role = 'partner' WHERE id = ?").run(CY); const env = envOf(db); const before = rows(db);
  const token = await new SignJWT({ user_id: CY, role: 'partner', impersonated_by: EVE }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const res = await call(env, CY, 'POST', '/api/company/create', { company_name: 'Tidewater' }, { Authorization: `Bearer ${token}` });
  assert.deepEqual([res.status, res.body.error], [403, 'support_read_only']);
  assert.deepEqual(rows(db), before);
});
