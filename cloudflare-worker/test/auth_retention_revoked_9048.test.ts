/**
 * #9048 — after the sign-in retention sweep (D9047, `services/ipUaRetention.ts`), a revoked session's token is still
 * refused, and its revocation record is intact.
 *
 * The sweep never deletes a `user_sessions` row: for an ended session it clears `ip` and `user_agent` only. Revocation
 * is enforced by `jti` (`sessionStanding` in `auth.ts`: `SELECT revoked_at FROM user_sessions WHERE jti = ?`), so a
 * sweep that deleted or rewrote the row would let a revoked token through, or turn `session_revoked` into
 * `session_unknown`. This runs the real sweep at two fixed clocks against real authentication:
 *
 *   · at the moment of revocation, inside the 90-day window: the row is untouched;
 *   · 90 days and an hour later, past the window: `ip` and `user_agent` are cleared and `revoked_at` is not.
 *
 * After each, the revoked token is refused as `session_revoked`, and an unrevoked control session still opens.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/auth_retention_revoked_9048.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import { d1Over } from './_d1_sqlite.mjs';
import { freshSchema } from './_schema_once.mjs';
import { requireAuth, sessionStanding } from '../src/auth.ts';
import { sweepIpUaRetention, SESSION_IP_UA_RETENTION_DAYS } from '../src/services/ipUaRetention.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef'; // synthetic test fixture
const REVOKED = 40, CONTROL = 41;
const DAY = 86_400_000, HOUR = 3_600_000;
// Fixed clocks: the revocation, a sweep at that moment, and one 90 days and an hour on.
const REVOKED_AT = '2026-11-01 12:00:00';
const AT_REVOCATION = new Date('2026-11-01T12:00:00Z');

function world() {
  const db = freshSchema({ dqs: true });
  db.exec('PRAGMA foreign_keys = OFF;');
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(REVOKED, 'founder', 'Rae Revoked', 'rae@example.test');
  u.run(CONTROL, 'founder', 'Cal Control', 'cal@example.test');
  const s = db.prepare(`INSERT INTO user_sessions (jti, user_id, factor, created_at, ip, user_agent, revoked_at)
    VALUES (?, ?, 'password', ?, '192.0.2.40', 'TestAgent/9048', ?)`);
  // Revoked an hour after it was minted, while its token was still valid: an otherwise unexpired session.
  s.run('jti-revoked', REVOKED, '2026-11-01 11:00:00', REVOKED_AT);
  // The control is minted by the database's own clock, so authentication reads it as a live session.
  db.prepare(`INSERT INTO user_sessions (jti, user_id, factor, created_at, ip, user_agent)
    VALUES ('jti-control', ?, 'password', datetime('now'), '192.0.2.41', 'TestAgent/9048')`).run(CONTROL);
  return db;
}

async function sign(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

/** Which account the token opens the ordinary door as (`requireAuth`), or null when it is refused. */
async function opensAs(env: any, token: string): Promise<number | null> {
  const a = new Hono();
  a.get('/me', async (c) => c.json({ id: (await requireAuth(c as any)).id }));
  a.onError((_e, c) => c.json({ detail: 'refused' }, 401));
  const res = await a.fetch(new Request('http://x/me', { headers: { Authorization: `Bearer ${token}` } }), env);
  return res.status === 200 ? Number(((await res.json()) as any).id) : null;
}

const rowOf = (db: any, jti: string) => ({ ...(db.prepare('SELECT jti, revoked_at, ip, user_agent FROM user_sessions WHERE jti = ?').get(jti) as any) });

test('a revoked session inside its token lifetime is still refused after the sweep, at both clocks; the control still opens', async () => {
  const db = world();
  const env = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any;
  const revokedToken = await sign({ user_id: REVOKED, role: 'founder', jti: 'jti-revoked' });
  const controlToken = await sign({ user_id: CONTROL, role: 'founder', jti: 'jti-control' });
  const revokedAt = rowOf(db, 'jti-revoked').revoked_at;
  assert.ok(revokedAt, 'the session is revoked');

  // Before any sweep: the revoked token is refused for its revocation, the control opens.
  assert.equal(await opensAs(env, revokedToken), null);
  assert.equal(await opensAs(env, controlToken), CONTROL);

  // 1. Swept at the revocation's own moment: inside the window, nothing about the session changes.
  await sweepIpUaRetention(env, AT_REVOCATION);
  assert.deepEqual(rowOf(db, 'jti-revoked'), { jti: 'jti-revoked', revoked_at: revokedAt, ip: '192.0.2.40', user_agent: 'TestAgent/9048' });
  assert.equal(await opensAs(env, revokedToken), null);
  assert.deepEqual(await sessionStanding(env, { user_id: REVOKED, jti: 'jti-revoked' } as any, { id: REVOKED } as any), { ok: false, reason: 'session_revoked' });

  // 2. Swept past the window (a fixed clock 90 days and an hour on): the address and browser string go, the row and its
  // revocation stay. Mutation checked: delete ended sessions instead of clearing ip/user_agent → the row is gone,
  // the reason reads session_unknown, and this fails.
  // 90 days and an hour after the revocation: past the revoked-session window, and still inside the window that
  // runs from minting (90 days after the token's 24-hour lifetime), so only the revocation rule reaches the row.
  const later = new Date(AT_REVOCATION.getTime() + SESSION_IP_UA_RETENTION_DAYS * DAY + HOUR);
  const r = await sweepIpUaRetention(env, later);
  assert.ok(r.sessions_cleared.readable && r.sessions_cleared.changed >= 1, 'the sweep reached the revoked session');
  assert.deepEqual(rowOf(db, 'jti-revoked'), { jti: 'jti-revoked', revoked_at: revokedAt, ip: null, user_agent: null },
    'the revocation record is intact; only ip and user_agent are cleared');
  assert.equal(await opensAs(env, revokedToken), null, 'the revoked token is still refused');
  assert.deepEqual(await sessionStanding(env, { user_id: REVOKED, jti: 'jti-revoked' } as any, { id: REVOKED } as any), { ok: false, reason: 'session_revoked' },
    'refused for its revocation, not as an unknown session');

  // The control was never revoked: the sweep neither revokes nor removes it, and its token still opens.
  assert.equal(rowOf(db, 'jti-control').revoked_at, null);
  assert.equal(await opensAs(env, controlToken), CONTROL);

  // A second run at the same clock changes nothing more.
  const again = await sweepIpUaRetention(env, later);
  assert.equal(again.sessions_cleared.changed, 0);
  assert.equal(await opensAs(env, revokedToken), null);
});
