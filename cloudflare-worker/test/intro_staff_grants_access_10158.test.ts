/**
 * #10158: the access states an HQ screen for Network operator grants and reviewer access would have to show, read
 * from the routes D9067 built (`GET/POST/DELETE /api/intro-requests/operator/grants…`). This pins the read and
 * interaction contract the design rests on; it builds no screen and grants nothing real. It adds the states D9067's
 * own test (`intro_operator_grants_9067.test.ts`) does not reach: no session, a member, a granted operator, a branch
 * deployment, an empty list, a stale or password-only session, the revoke's own refusals, a 500-character reason, a
 * grant whose holder stopped being an active HQ admin, and an unreadable store. The error handler is the app's own
 * mapping (`util/authErrors.ts`), so each refusal is the body the SPA would receive. Synthetic accounts only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import router, { mount } from '../src/routes/intro_requests.ts';
import { AUTH_ERROR_STATUSES, STEP_UP_REQUIRED, isUnauthenticated, stepUpRefusalBody, unauthenticatedBody } from '../src/util/authErrors.ts';

const SECRET = ['intro', 'grants', '10158', 'synthetic', 'seed'].join('-');
const MEMBER = 1015801, ADMIN = 1015802, OPERATOR = 1015803, REVIEWER = 1015804, SUPER = 1015805, LAPSED = 1015806, INACTIVE = 1015807;

/** Sessions: `totp` fresh, `stale` a TOTP login 20 minutes old, `stepped` that stale login with a fresh step-up,
 *  `password` a fresh password login, `pwstep` a password login with a fresh step-up. */
type Session = 'totp' | 'stale' | 'stepped' | 'password' | 'pwstep' | 'none';

function fixture(env: Record<string, unknown> = {}, grants = true) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const people: Array<[number, string, string, number]> = [
    [MEMBER, 'member', 'founder', 1], [ADMIN, 'admin', 'admin', 1], [OPERATOR, 'operator', 'admin', 1], [REVIEWER, 'reviewer', 'admin', 1],
    [SUPER, 'super', 'admin', 1], [LAPSED, 'lapsed', 'admin', 1], [INACTIVE, 'inactive', 'admin', 0],
  ];
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES ${people.map(([id, k, role, on]) => `(${id},'10158-${k}@example.test','Synthetic ${k}','${role}',${on})`).join(',')};
    INSERT INTO super_admins(user_id) VALUES (${SUPER});`);
  if (grants) db.exec(`INSERT INTO network_intro_staff_grants(uid,user_id,kind,granted_by,reason,granted_at) VALUES
      ('g-rev',${REVIEWER},'reviewer',${SUPER},'Synthetic reviewer grant','2026-12-01 09:00:00'),
      ('g-op',${OPERATOR},'operator',${SUPER},'Synthetic operator grant','2026-12-02 09:00:00'),
      ('g-lapsed',${LAPSED},'operator',${SUPER},'Synthetic grant before the role changed','2026-12-01 08:00:00');
    INSERT INTO network_intro_staff_grants(uid,user_id,kind,granted_by,reason,granted_at,revoked_by,revoked_at,revoke_reason) VALUES
      ('g-old',${ADMIN},'operator',${SUPER},'Synthetic ended grant','2026-11-20 09:00:00',${SUPER},'2026-11-25 09:00:00','Synthetic end');`);
  const sessions: Array<[Session, string, string, string | null]> = [
    ['totp', 'totp', "datetime('now')", null], ['stale', 'totp', "datetime('now','-20 minutes')", null],
    ['stepped', 'totp', "datetime('now','-20 minutes')", "datetime('now')"], ['password', 'password', "datetime('now')", null],
    ['pwstep', 'password', "datetime('now','-20 minutes')", "datetime('now')"],
  ];
  for (const who of [SUPER, ADMIN])
    for (const [s, factor, created, stepped] of sessions)
      db.exec(`INSERT INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (${who}, '${s}-10158-${who}', '${factor}', ${created}, ${stepped ?? 'NULL'})`);
  const app = new Hono().route(mount.path, router);
  // The app's own mapping (index.ts app.onError), reduced to the branches these routes can reach.
  app.onError((e: any, c) => {
    const m = e?.message ?? '';
    if (m === STEP_UP_REQUIRED) return c.json(stepUpRefusalBody(e), 403);
    if (isUnauthenticated(e)) return c.json(unauthenticatedBody(), 401);
    const mapped = AUTH_ERROR_STATUSES[m];
    if (mapped) return c.json({ detail: m }, mapped);
    return c.json({ detail: 'Unavailable' }, 500);
  });
  return { db, app, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', ...env } as any };
}
type F = ReturnType<typeof fixture>;

async function call(f: F, method: string, path: string, who: number | null, session: Session = 'none', body?: unknown, raw?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who !== null) {
    const claims: Record<string, unknown> = { user_id: who, ...(session === 'none' ? {} : { jti: `${session}-10158-${who}` }) };
    headers.Authorization = 'Bearer ' + await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  }
  const r = await f.app.request(`/api/intro-requests${path}`, { method, headers, ...(raw !== undefined ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) as any };
}
const grantRows = (f: F) => (f.db.prepare('SELECT uid, user_id, kind, revoked_at FROM network_intro_staff_grants ORDER BY uid').all() as any[]);
const auditCount = (f: F) => (f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE action LIKE 'network_intro_%'").get() as any)?.n ?? 0;
const ok = { kind: 'operator', reason: 'Synthetic reason' };

test('read: only a Super Admin on HQ lists grants; every other viewer gets a refusal the screen can name, never a list', async () => {
  const f = fixture();
  try {
    const cases: Array<[string, number | null, F, number, (b: any) => void]> = [
      ['no session', null, f, 401, (b) => assert.equal(b.error, 'unauthenticated')],
      ['a member', MEMBER, f, 403, (b) => assert.equal(b.detail, 'Admin required')],
      ['a plain HQ admin', ADMIN, f, 403, (b) => assert.equal(b.detail, 'Super admin required')],
      ['a granted operator', OPERATOR, f, 403, (b) => assert.equal(b.detail, 'Super admin required')],
      ['a granted reviewer', REVIEWER, f, 403, (b) => assert.equal(b.detail, 'Super admin required')],
    ];
    const branch = fixture({ BRANCH_CODE: 'synthetic-branch' });
    cases.push(['a Super Admin on a branch deployment', SUPER, branch, 403, (b) => assert.equal(b.detail, 'HQ only')]);
    for (const [who, id, ff, status, check] of cases) {
      const r = await call(ff, 'GET', '/operator/grants', id);
      assert.equal(r.status, status, who);
      check(r.body);
      assert.equal(r.body.grants, undefined, `${who}: no list`);
    }
    branch.db.close();
  } finally { f.db.close(); }
});

test('read: an empty store is a true empty list; the list carries grants in force only, by kind then date, with no contact field', async () => {
  const empty = fixture({}, false);
  try {
    const r = await call(empty, 'GET', '/operator/grants', SUPER);
    assert.deepEqual([r.status, r.body], [200, { grants: [] }]);
  } finally { empty.db.close(); }
  const f = fixture();
  try {
    const r = await call(f, 'GET', '/operator/grants', SUPER);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.grants.map((g: any) => g.uid), ['g-lapsed', 'g-op', 'g-rev'], 'operator before reviewer, oldest first; the ended grant is not listed');
    const uidOf = (f.db.prepare('SELECT uid FROM users WHERE id = ?').get(OPERATOR) as any).uid;
    assert.deepEqual(r.body.grants[1], {
      uid: 'g-op', kind: 'operator', user: { id: OPERATOR, uid: uidOf, name: 'Synthetic operator', hq_admin: true },
      granted_by: SUPER, granted_by_name: 'Synthetic super', granted_at: '2026-12-02 09:00:00', reason: 'Synthetic operator grant',
      revoked_by: null, revoked_by_name: null, revoked_at: null,
    });
    assert.ok(!/@example\.test/.test(r.text), 'no email address in the list');
    // N3 A: the granter comes with a name beside the id, read from the granter's own row, never an email.
    assert.equal(typeof r.body.grants[0].granted_by, 'number');
    f.db.exec(`UPDATE users SET name = 'Synthetic renamed super' WHERE id = ${SUPER}`);
    const renamed = await call(f, 'GET', '/operator/grants', SUPER);
    assert.deepEqual(renamed.body.grants.map((g: any) => g.granted_by_name), ['Synthetic renamed super', 'Synthetic renamed super', 'Synthetic renamed super']);
  } finally { f.db.close(); }
});

test('write bar: a password session, a TOTP login past fifteen minutes, or a plain admin is refused before anything is written', async () => {
  const f = fixture();
  try {
    const before = JSON.stringify(grantRows(f));
    const g = await call(f, 'POST', `/operator/grants/${ADMIN}`, SUPER, 'password', ok);
    assert.deepEqual([g.status, g.body.detail], [403, 'TOTP required'], 'a password login is not enough');
    const pw = await call(f, 'POST', `/operator/grants/${ADMIN}`, SUPER, 'pwstep', ok);
    assert.deepEqual([pw.status, pw.body.detail], [403, 'TOTP required'], 'a step-up does not turn a password login into a TOTP one');
    const stale = await call(f, 'POST', `/operator/grants/${ADMIN}`, SUPER, 'stale', ok);
    assert.equal(stale.status, 403);
    assert.equal(stale.body.code, 'step_up_required', 'the screen can prompt for a step-up and retry');
    assert.equal(stale.body.ttl_minutes ?? stale.body.ttlMinutes ?? 15, 15);
    const rv = await call(f, 'DELETE', `/operator/grants/${OPERATOR}/operator`, SUPER, 'stale', { reason: 'Synthetic end' });
    assert.deepEqual([rv.status, rv.body.code], [403, 'step_up_required']);
    const plain = await call(f, 'POST', `/operator/grants/${ADMIN}`, ADMIN, 'totp', ok);
    assert.deepEqual([plain.status, plain.body.detail], [403, 'Super admin required']);
    assert.equal(JSON.stringify(grantRows(f)), before);
    assert.equal(auditCount(f), 0);
    // The same stale login after a fresh step-up passes.
    const after = await call(f, 'POST', `/operator/grants/${ADMIN}`, SUPER, 'stepped', ok);
    assert.equal(after.status, 201, JSON.stringify(after.body));
  } finally { f.db.close(); }
});

test('the reason: up to 500 characters, required on a revoke too; refusals name their code and change nothing', async () => {
  const f = fixture();
  try {
    const before = JSON.stringify(grantRows(f));
    const refusals: Array<[string, string, unknown, string | undefined, number, string]> = [
      ['POST', `/operator/grants/${ADMIN}`, { kind: 'operator', reason: 'x'.repeat(501) }, undefined, 400, 'grant_reason_required'],
      ['POST', `/operator/grants/${ADMIN}`, { kind: 'operator' }, undefined, 400, 'grant_reason_required'],
      ['POST', `/operator/grants/${ADMIN}`, undefined, 'not json', 400, 'invalid_json'],
      ['POST', '/operator/grants/abc', ok, undefined, 400, 'user_invalid'],
      ['POST', `/operator/grants/${INACTIVE}`, ok, undefined, 404, 'grantee_not_hq_admin'],
      ['POST', `/operator/grants/${MEMBER}`, ok, undefined, 404, 'grantee_not_hq_admin'],
      ['DELETE', `/operator/grants/${OPERATOR}/operator`, { reason: '   ' }, undefined, 400, 'grant_reason_required'],
      ['DELETE', `/operator/grants/${OPERATOR}/operator`, {}, undefined, 400, 'grant_reason_required'],
      ['DELETE', `/operator/grants/${OPERATOR}/auditor`, { reason: 'Synthetic end' }, undefined, 400, 'grant_kind_invalid'],
    ];
    for (const [m, p, b, raw, status, code] of refusals) {
      const r = await call(f, m, p, SUPER, 'totp', b, raw);
      assert.deepEqual([r.status, r.body.error], [status, code], `${m} ${p} ${raw ?? JSON.stringify(b)?.slice(0, 40)}`);
      assert.equal(typeof r.body.message, 'string', 'a sentence the screen can show');
    }
    assert.equal(JSON.stringify(grantRows(f)), before);
    assert.equal(auditCount(f), 0);
    const max = await call(f, 'POST', `/operator/grants/${ADMIN}`, SUPER, 'totp', { kind: 'reviewer', reason: 'y'.repeat(500) });
    assert.equal(max.status, 201);
    assert.equal(max.body.grant.reason.length, 500);
    // A revoke of a grant not held answers "already", with no grant and no receipt.
    const none = await call(f, 'DELETE', `/operator/grants/${ADMIN}/operator`, SUPER, 'totp', { reason: 'Synthetic end' });
    assert.deepEqual([none.status, none.body], [200, { grant: null, already: true }]);
    assert.equal(auditCount(f), 1);
  } finally { f.db.close(); }
});

test('a grant whose holder is no longer an active HQ admin stays listed in force, while every desk route refuses that holder', async () => {
  const f = fixture();
  try {
    f.db.exec(`UPDATE users SET role = 'investor' WHERE id = ${LAPSED}`);
    const list = await call(f, 'GET', '/operator/grants', SUPER);
    const lapsed = list.body.grants.find((g: any) => g.uid === 'g-lapsed');
    assert.ok(lapsed, 'still listed');
    assert.equal(lapsed.revoked_at, null);
    // N2 A: the list marks the holder as no longer an HQ admin; the others stay marked as HQ admins.
    assert.equal(lapsed.user.hq_admin, false, 'marked: not an HQ admin');
    assert.deepEqual(list.body.grants.filter((g: any) => g.uid !== 'g-lapsed').map((g: any) => g.user.hq_admin), [true, true]);
    f.db.exec(`UPDATE users SET role = 'admin', is_active = 0 WHERE id = ${LAPSED}`);
    const inactive = await call(f, 'GET', '/operator/grants', SUPER);
    assert.equal(inactive.body.grants.find((g: any) => g.uid === 'g-lapsed').user.hq_admin, false, 'an inactive admin is not an HQ admin either');
    f.db.exec(`UPDATE users SET role = 'investor', is_active = 1 WHERE id = ${LAPSED}`);
    const q = await call(f, 'GET', '/operator/queue', LAPSED);
    assert.equal(q.status, 403, 'the holder cannot use it');
    // The Super Admin can still revoke it, with a reason and a receipt.
    const rv = await call(f, 'DELETE', `/operator/grants/${LAPSED}/operator`, SUPER, 'totp', { reason: 'Synthetic tidy-up' });
    assert.deepEqual([rv.status, rv.body.already], [200, false]);
    // N3 A: the revoke's answer names the revoker as well as the granter.
    assert.deepEqual([rv.body.grant.revoked_by, rv.body.grant.revoked_by_name, rv.body.grant.granted_by_name], [SUPER, 'Synthetic super', 'Synthetic super']);
    assert.equal(rv.body.grant.user.hq_admin, false);
  } finally { f.db.close(); }
});

test('failed: an unreadable grants store refuses the read as grants_unavailable (503), never an empty list', async () => {
  const f = fixture();
  try {
    f.db.exec('DROP TABLE network_intro_staff_grants');
    const r = await call(f, 'GET', '/operator/grants', SUPER);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'grants_unavailable');
    assert.match(r.body.message, /could not be read/);
    assert.ok(!/no such table|SQLITE/i.test(r.text), 'the store\'s own error text never reaches the body');
    assert.equal(r.body.grants, undefined);
    // N4 names the read only: a write that cannot reach the store stays the app's 500.
    const w = await call(f, 'POST', `/operator/grants/${ADMIN}`, SUPER, 'totp', ok);
    assert.equal(w.status, 500);
    assert.equal(w.body.grant, undefined);
  } finally { f.db.close(); }
});
