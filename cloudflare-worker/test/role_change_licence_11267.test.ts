/**
 * D11267 (#11267): a role change gives the account the licence its new role names, over real SQLite and every migration.
 *
 * Pinned:
 *   - grant Investor, revoke it, change the role to investor: the licence is held, its row is active at the next
 *     revision, and one event says so. The same through the Exploring queue's assign-role;
 *   - a role with no licence row gets one; a row that is active, or that a person suspended or that expired, is not
 *     touched, and saving the same role again re-opens nothing;
 *   - `GET /api/admin/accounts/:id/licences` and `heldLicences` name the same licences for every lifecycle status, and
 *     a withheld primary is listed with its status.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/role_change_licence_11267.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import licences from '../src/routes/account_licences.ts';
import adminRoutes from '../src/routes/admin.ts';
import exploring from '../src/routes/admin_exploring.ts';
import { heldLicences, grantLicence, revokeLicence } from '../src/services/accountLicences.ts';

const SECRET = ['d11267', 'role', 'change', 'fixture', 'secret'].join('-');
const ADMIN = 1, FOUNDER = 10, EXPLORER = 11;

function fixture() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(ADMIN, 'admin', 'Admin One', 'admin1@example.test');
  u.run(FOUNDER, 'founder', 'Founder Ten', 'founder10@example.test');
  u.run(EXPLORER, 'exploring', 'Explorer Eleven', 'explorer11@example.test');
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${ADMIN})`);
  for (const id of [ADMIN, FOUNDER]) db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))").run(id, `totp-${id}`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const app = new Hono<any>();
  app.route('/api', licences).route('/api/admin/exploring', exploring).route('/api/admin', adminRoutes);
  async function call(who: number, method: string, path: string, body?: unknown) {
    const token = await new SignJWT({ user_id: who, jti: `totp-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    const saved = [console.warn, console.error, console.info]; console.warn = () => {}; console.error = () => {}; console.info = () => {};
    try {
      const pending: Promise<unknown>[] = [];
      const res = await withThrownResponses(() => app.request(path, {
        method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, env, { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} } as any));
      await Promise.allSettled(pending);
      let json: any = null; try { json = await res.json(); } catch { json = null; }
      return { status: res.status, body: json };
    } finally { [console.warn, console.error, console.info] = saved; }
  }
  const row = (id: number, type = 'investor') => {
    const r = db.prepare("SELECT status, revision, updated_by_user_id FROM licences WHERE licence_family = 'user' AND holder_id = ? AND licence_type = ?").get(String(id), type) as any;
    return r ? { ...r } : null;
  };
  const events = (id: number, type = 'investor') => (db.prepare(
    'SELECT action, from_status, to_status, revision, reason, actor_id FROM user_licence_events WHERE user_id = ? AND licence_type = ? ORDER BY id').all(id, type) as any[]).map((r) => ({ ...r }));
  const held = async (id: number) => heldLicences(env.DB, { ...(db.prepare('SELECT id, role FROM users WHERE id = ?').get(id) as any) });
  return { db, env, call, row, events, held };
}
const change = (userId: number, licence = 'investor') => ({ userId, licence, actorId: ADMIN, source: 'admin' });
const setRole = (f: ReturnType<typeof fixture>, role: string, id = FOUNDER) => f.call(ADMIN, 'PATCH', `/api/admin/users/${id}/role`, { role });
const setStatus = (f: ReturnType<typeof fixture>, status: string, id = FOUNDER, type = 'investor') =>
  f.db.prepare("UPDATE licences SET status = ?, revision = revision + 1 WHERE licence_family = 'user' AND holder_id = ? AND licence_type = ?").run(status, String(id), type);
/** Grants Investor and takes it back: the row is terminated at revision 1. */
async function grantedThenRevoked(f: ReturnType<typeof fixture>, id: number) {
  assert.equal(await grantLicence(f.env.DB, change(id)), 'granted');
  assert.equal(await revokeLicence(f.env.DB, change(id)), 'revoked');
  assert.deepEqual([f.row(id).status, f.row(id).revision], ['terminated', 1]);
}

test('grant Investor, revoke it, change the role to investor: the licence is held, with one new event', async () => {
  const f = fixture();
  await grantedThenRevoked(f, FOUNDER);
  const before = f.events(FOUNDER).length;
  const r = await setRole(f, 'investor');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await f.held(FOUNDER), ['investor']);
  assert.deepEqual(f.row(FOUNDER), { status: 'active', revision: 2, updated_by_user_id: ADMIN });
  const events = f.events(FOUNDER);
  assert.equal(events.length, before + 1);
  assert.deepEqual(events.at(-1), { action: 'grant', from_status: 'terminated', to_status: 'active', revision: 2,
    reason: 'The account’s role was changed to this licence (admin_role_change).', actor_id: ADMIN });
});

test('the same through assign-role from the Exploring queue', async () => {
  const f = fixture();
  await grantedThenRevoked(f, EXPLORER);
  f.db.exec(`INSERT INTO esign_envelopes (id, envelope_uuid, user_id, document_type, document_title, document_body, body_sha256, status, completed_at, created_by)
      VALUES (700, 'synthetic-700', ${EXPLORER}, 'synthetic', 'Synthetic agreement', 'Synthetic text', 'synthetic', 'completed', datetime('now'), ${ADMIN});
    INSERT INTO user_role_review (user_id, binding_envelope_id) VALUES (${EXPLORER}, 700);`);
  const r = await f.call(ADMIN, 'POST', `/api/admin/exploring/users/${EXPLORER}/assign-role`, { role: 'investor' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await f.held(EXPLORER), ['investor']);
  assert.deepEqual(f.row(EXPLORER), { status: 'active', revision: 2, updated_by_user_id: ADMIN });
  assert.equal(f.events(EXPLORER).at(-1).reason, 'The account’s role was changed to this licence (exploring_assign_role).');
});

test('a role with no licence row gets one, and its event; partner is the Operating Partner licence', async () => {
  const f = fixture();
  assert.equal((await setRole(f, 'partner')).status, 200);
  assert.deepEqual(f.row(FOUNDER, 'operating_partner'), { status: 'active', revision: 0, updated_by_user_id: null });
  assert.deepEqual(f.events(FOUNDER, 'operating_partner').map((e) => [e.action, e.from_status, e.to_status, e.revision]), [['grant', null, 'active', 0]]);
  assert.deepEqual(await f.held(FOUNDER), ['partner']);
});

test('an active row is left as it is, and no event is written', async () => {
  const f = fixture();
  await grantLicence(f.env.DB, change(FOUNDER));
  const [row, events] = [f.row(FOUNDER), f.events(FOUNDER)];
  assert.equal((await setRole(f, 'investor')).status, 200);
  assert.deepEqual(f.row(FOUNDER), row);
  assert.deepEqual(f.events(FOUNDER), events);
});

test('a role change does not lift a suspension, renew an expired licence or start a proposed one', async () => {
  for (const status of ['suspended', 'expired', 'proposed']) {
    const f = fixture();
    await grantLicence(f.env.DB, change(FOUNDER));
    setStatus(f, status);
    f.db.exec(`UPDATE account_licences SET revoked_at = datetime('now') WHERE user_id = ${FOUNDER}`);
    const [row, events] = [f.row(FOUNDER), f.events(FOUNDER)];
    assert.equal((await setRole(f, 'investor')).status, 200);
    assert.deepEqual(f.row(FOUNDER), row, status);
    assert.deepEqual(f.events(FOUNDER), events, status);
    assert.deepEqual(await f.held(FOUNDER), [], status);
  }
});

test('saving the role an account already has re-opens nothing: an ended primary licence stays ended', async () => {
  const f = fixture();
  assert.equal((await setRole(f, 'investor')).status, 200);
  setStatus(f, 'terminated');
  assert.equal((await setRole(f, 'investor')).status, 200);
  assert.equal(f.row(FOUNDER).status, 'terminated');
  assert.deepEqual(await f.held(FOUNDER), []);
});

test('saving the same role again creates no licence row for an account that has none', async () => {
  const f = fixture();
  assert.equal((await setRole(f, 'founder')).status, 200);
  assert.equal(f.row(FOUNDER, 'founder'), null);
  assert.deepEqual(f.events(FOUNDER, 'founder'), []);
});

test('a role change touches only that account and only that licence', async () => {
  const f = fixture();
  await grantedThenRevoked(f, FOUNDER);
  await grantedThenRevoked(f, EXPLORER);
  await grantLicence(f.env.DB, change(FOUNDER, 'advisor'));
  await revokeLicence(f.env.DB, change(FOUNDER, 'advisor'));
  assert.equal((await setRole(f, 'investor')).status, 200);
  assert.equal(f.row(EXPLORER).status, 'terminated');
  assert.equal(f.row(FOUNDER, 'advisor').status, 'terminated');
  assert.equal((f.db.prepare('SELECT role FROM users WHERE id = ?').get(EXPLORER) as any).role, 'exploring');
});

test('the role and the licence are one write: when the licence cannot be recorded, the role does not change', async () => {
  const f = fixture();
  await grantedThenRevoked(f, FOUNDER);
  f.db.exec("CREATE TRIGGER synthetic_refusal BEFORE INSERT ON user_licence_events BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  assert.notEqual((await setRole(f, 'investor')).status, 200);
  assert.equal((f.db.prepare('SELECT role FROM users WHERE id = ?').get(FOUNDER) as any).role, 'founder');
  assert.equal(f.row(FOUNDER).status, 'terminated');
});

test('and when the role cannot be written, the licence stays ended', async () => {
  const f = fixture();
  await grantedThenRevoked(f, FOUNDER);
  const events = f.events(FOUNDER);
  f.db.exec("CREATE TRIGGER synthetic_refusal BEFORE UPDATE OF role ON users BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  assert.notEqual((await setRole(f, 'investor')).status, 200);
  assert.equal(f.row(FOUNDER).status, 'terminated');
  assert.deepEqual(f.events(FOUNDER), events);
});

test('moving to exploring changes the role and writes no licence', async () => {
  const f = fixture();
  const n = () => Number((f.db.prepare('SELECT COUNT(*) AS n FROM licences').get() as any).n);
  const before = n();
  assert.equal((await setRole(f, 'exploring')).status, 200);
  assert.equal(n(), before);
  assert.equal((f.db.prepare('SELECT role FROM users WHERE id = ?').get(FOUNDER) as any).role, 'exploring');
});

test('the account view and heldLicences agree for every status, and a withheld primary is listed with its status', async () => {
  for (const status of ['proposed', 'active', 'suspended', 'renewal_pending', 'expired', 'terminated']) {
    const f = fixture();
    assert.equal((await setRole(f, 'investor')).status, 200);
    await grantLicence(f.env.DB, change(FOUNDER, 'advisor'));
    if (status !== 'active') setStatus(f, status);
    const inForce = ['active', 'renewal_pending'].includes(status);
    {
      const { body } = await f.call(ADMIN, 'GET', `/api/admin/accounts/${FOUNDER}/licences`);
      assert.deepEqual(body.held.map((h: any) => h.licence), await f.held(FOUNDER), status);
      assert.deepEqual(body.held.map((h: any) => h.licence), inForce ? ['investor', 'advisor'] : ['advisor'], status);
      assert.deepEqual(body.withheld, inForce ? [] : [{ licence: 'investor', label: 'Investor', is_primary: true, status }], status);
      assert.equal(body.primary, 'investor');
      assert.deepEqual(body.addable.map((a: any) => a.licence), ['founder', 'partner'], 'a withheld primary is not offered as one to add');
    }
    const own = (await f.call(FOUNDER, 'GET', '/api/account/licences')).body;
    assert.deepEqual(own.held.map((h: any) => h.licence), await f.held(FOUNDER));
    assert.equal(own.withheld.length, inForce ? 0 : 1);
  }
});
