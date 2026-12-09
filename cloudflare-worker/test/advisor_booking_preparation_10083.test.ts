/**
 * #10083 (D10083, part of #8732) — a founder's preparation for one booked advisor session.
 *
 * The real router runs over node:sqlite with the full migrated schema. Every person, booking, question and link is
 * synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/advisor_booking_preparation_10083.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import preparation, { mount, MAX_MATERIALS, MAX_QUESTIONS_CHARS } from '../src/routes/advisors_preparation.ts';
import advisors from '../src/routes/advisors.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = ['unit', 'test', '10083', 'booking', 'preparation', 'fixture'].join('-');
// Founders, advisors (each with an advisor row), and an admin.
const FRAN = 20, OLLIE = 21, ADA = 30, BEA = 31, ROOT = 40;
const ADA_ROW = 300, BEA_ROW = 301;
// Fran's booking with Ada, Ollie's booking with Bea, and Fran's cancelled booking with Ada.
const MINE = 501, THEIRS = 502, CLOSED = 503;

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, advisor_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(FRAN, 'founder', 'Fran Founder', 'fran@example.invalid', null);
  u.run(OLLIE, 'founder', 'Ollie Other', 'ollie@example.invalid', null);
  u.run(ADA, 'advisor', 'Ada Advisor', 'ada@example.invalid', ADA_ROW);
  u.run(BEA, 'advisor', 'Bea Advisor', 'bea@example.invalid', BEA_ROW);
  u.run(ROOT, 'admin', 'Root Admin', 'root@example.invalid', null);
  const a = db.prepare("INSERT INTO advisors (id, uid, user_id, display_name, email) VALUES (?, ?, ?, ?, ?)");
  a.run(ADA_ROW, 'adv-ada', ADA, 'Ada Advisor', 'ada@example.invalid');
  a.run(BEA_ROW, 'adv-bea', BEA, 'Bea Advisor', 'bea@example.invalid');
  const b = db.prepare("INSERT INTO advisor_bookings (id, uid, slot_id, advisor_id, founder_user_id, topic, notes, status) VALUES (?, ?, ?, ?, ?, 'Pricing', 'Booking-time note', ?)");
  b.run(MINE, 'bk-mine', 1, ADA_ROW, FRAN, 'confirmed');
  b.run(THEIRS, 'bk-theirs', 2, BEA_ROW, OLLIE, 'pending');
  b.run(CLOSED, 'bk-closed', 3, ADA_ROW, FRAN, 'cancelled');
  const hook: { before: ((sql: string) => void) | null } = { before: null };
  const base = d1Over(db) as any;
  const DB = { ...base, prepare(sql: string) { hook.before?.(sql); return base.prepare(sql); }, batch: base.batch?.bind(base) };
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB };
  return { db, env, hook };
}

const app = new Hono<any>();
app.route('/api/advisors', preparation);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, (AUTH_ERROR_STATUSES[err?.message] || 500) as any));

const ROLE: Record<number, string> = { [FRAN]: 'founder', [OLLIE]: 'founder', [ADA]: 'advisor', [BEA]: 'advisor', [ROOT]: 'admin' };
async function call(env: any, who: number, method: string, id: number | string, body?: unknown) {
  const token = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
    .setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(`/api/advisors/bookings/${id}/preparation`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const quiet = async <T>(fn: () => Promise<T>) => {
  const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.error = e; console.warn = w; }
};
const rows = (db: DatabaseSync) => db.prepare('SELECT booking_id, questions, materials_json, revision FROM advisor_booking_preparations ORDER BY booking_id').all().map((r: any) => ({ ...r }));
const LINK = { label: 'Pricing model', url: 'https://example.invalid/docs/pricing-model' };

// Mutation checked: a missing row read as recorded (fails); `materials: []` instead of null when not recorded (fails).
test('nothing prepared yet reads not_recorded for both parties, with no list and revision 0', async () => {
  const { env } = fixture();
  for (const who of [FRAN, ADA]) {
    const r = await call(env, who, 'GET', MINE);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, {
      booking_id: MINE,
      preparation: { state: 'not_recorded', questions: null, materials: null, revision: 0, updated_at: null },
    });
  }
});

// Mutation checked: the revision guard dropped from the update (a stale save overwrites, fails); the revision not
// incremented (fails); the advisor allowed to write (fails).
test('the founder saves, the advisor reads it, and a stale save changes nothing', async () => {
  const { db, env } = fixture();
  const first = await call(env, FRAN, 'PUT', MINE, { revision: 0, questions: '  How should we price the pilot?  ', materials: [LINK] });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.preparation.state, 'recorded');
  assert.equal(first.body.preparation.questions, 'How should we price the pilot?');
  assert.deepEqual(first.body.preparation.materials, [LINK]);
  assert.equal(first.body.preparation.revision, 1);

  const seen = await call(env, ADA, 'GET', MINE);
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.body.preparation.materials, [LINK]);
  assert.equal(seen.body.preparation.questions, 'How should we price the pilot?');

  const second = await call(env, FRAN, 'PUT', MINE, { revision: 1, questions: 'And the annual plan?', materials: [] });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.preparation.revision, 2);

  // Another tab still holds revision 1.
  const stale = await call(env, FRAN, 'PUT', MINE, { revision: 1, questions: 'Old tab text', materials: [] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'preparation_conflict');
  // A second first save loses too.
  assert.equal((await call(env, FRAN, 'PUT', MINE, { revision: 0, questions: 'x' })).body.error, 'preparation_conflict');
  assert.deepEqual(rows(db), [{ booking_id: MINE, questions: 'And the annual plan?', materials_json: '[]', revision: 2 }]);

  const advisorWrite = await call(env, ADA, 'PUT', MINE, { revision: 2, questions: 'Written by the advisor' });
  assert.equal(advisorWrite.status, 403);
  assert.equal(advisorWrite.body.error, 'preparation_founder_only');
  assert.equal(rows(db)[0].questions, 'And the annual plan?');
});

// Mutation checked: the founder check removed (another founder reads, fails); the advisor check widened to any
// advisor (fails); admins let through (fails); 403 instead of 404 for a stranger (fails).
test('tenant isolation: another founder, another advisor and an admin get 404 and write nothing', async () => {
  const { db, env } = fixture();
  assert.equal((await call(env, OLLIE, 'PUT', THEIRS, { revision: 0, questions: 'Ollie asks', materials: [] })).status, 200);
  for (const [who, id] of [[OLLIE, MINE], [BEA, MINE], [ROOT, MINE], [FRAN, THEIRS], [ADA, THEIRS], [ROOT, THEIRS]] as const) {
    for (const method of ['GET', 'PUT']) {
      const r = await call(env, who, method, id, method === 'PUT' ? { revision: 0, questions: 'intruder', materials: [] } : undefined);
      assert.equal(r.status, 404, `${who} ${method} ${id}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, 'booking_not_found');
      assert.equal(JSON.stringify(r.body).includes('Ollie asks'), false);
    }
  }
  for (const id of [999, 'abc', 0]) assert.equal((await call(env, FRAN, 'GET', id)).status, 404);
  assert.deepEqual(rows(db).map((r: any) => [r.booking_id, r.questions]), [[THEIRS, 'Ollie asks']]);
});

// Mutation checked: an emptied save read as recorded (fails); a failed read answered as not_recorded (fails).
test('an emptied preparation reads not_recorded again, and a failed read answers 503 unavailable', async () => {
  const { env, hook } = fixture();
  assert.equal((await call(env, FRAN, 'PUT', MINE, { revision: 0, questions: 'Q', materials: [LINK] })).status, 200);
  const emptied = await call(env, FRAN, 'PUT', MINE, { revision: 1, questions: '   ', materials: [] });
  assert.equal(emptied.status, 200, JSON.stringify(emptied.body));
  assert.deepEqual(emptied.body.preparation, { state: 'not_recorded', questions: null, materials: null, revision: 2, updated_at: emptied.body.preparation.updated_at });
  assert.equal(typeof emptied.body.preparation.updated_at, 'string');

  hook.before = (sql) => { if (/FROM advisor_booking_preparations/.test(sql)) throw new Error('D1_ERROR: synthetic read failure'); };
  const failed = await quiet(() => call(env, ADA, 'GET', MINE));
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, 'preparation_unavailable');
  assert.equal(JSON.stringify(failed.body).includes('synthetic read failure'), false, 'the raw error is not sent');
});

// Mutation checked: http links accepted (fails); the open-status check removed (a cancelled booking saves, fails); the
// ownership re-read removed from the write (the booking closed mid-save is written, fails).
test('a save is refused when malformed, when the booking is closed, and when it closes during the save', async () => {
  const { db, env, hook } = fixture();
  const bad: [unknown, string][] = [
    [{ questions: 'no revision' }, 'preparation_revision_required'],
    [{ revision: -1, questions: 'q' }, 'preparation_revision_required'],
    [{ revision: 0, questions: 42 }, 'preparation_invalid'],
    [{ revision: 0, questions: 'x'.repeat(MAX_QUESTIONS_CHARS + 1) }, 'preparation_invalid'],
    [{ revision: 0, materials: [{ label: 'Plain', url: 'http://example.invalid/a' }] }, 'preparation_invalid'],
    [{ revision: 0, materials: [{ label: '', url: 'https://example.invalid/a' }] }, 'preparation_invalid'],
    [{ revision: 0, materials: Array.from({ length: MAX_MATERIALS + 1 }, (_, i) => ({ label: `L${i}`, url: `https://example.invalid/${i}` })) }, 'preparation_invalid'],
    [{ revision: 0, materials: 'not a list' }, 'preparation_invalid'],
  ];
  for (const [body, code] of bad) {
    const r = await call(env, FRAN, 'PUT', MINE, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(r.body.error, code);
    assert.equal(typeof r.body.message, 'string');
  }
  const closed = await call(env, FRAN, 'PUT', CLOSED, { revision: 0, questions: 'too late' });
  assert.equal(closed.status, 409);
  assert.equal(closed.body.error, 'booking_closed');
  // The closed booking's founder and advisor can still read it.
  assert.equal((await call(env, ADA, 'GET', CLOSED)).body.preparation.state, 'not_recorded');

  hook.before = (sql) => { if (/INSERT INTO advisor_booking_preparations/.test(sql)) db.exec(`UPDATE advisor_bookings SET status = 'cancelled' WHERE id = ${MINE}`); };
  const raced = await call(env, FRAN, 'PUT', MINE, { revision: 0, questions: 'raced' });
  assert.equal(raced.status, 409);
  assert.equal(raced.body.error, 'preparation_conflict');
  assert.deepEqual(rows(db), []);
});

test('the router mounts under both advisor prefixes, ahead of the frozen advisors hub', () => {
  assert.deepEqual(mount.map((m) => [m.path, m.router === preparation, m.before?.includes(advisors)]), [
    ['/api/advisors', true, true],
    ['/api/mentors', true, true],
  ]);
});
