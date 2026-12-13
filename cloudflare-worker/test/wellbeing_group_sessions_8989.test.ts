/**
 * D8989 part 1 (#8989): the Worker side of the facilitator and HQ group-session screens, on the real routers over
 * node:sqlite. A cancel after the start is refused; a cancel records which side did it and who; HQ's cancel tells the
 * facilitator; notices write the session's own zone; the "A seat was reserved" notice opens the session; and HQ's
 * read lists every facilitator's sessions as counts, with names only on request and only after the read is recorded.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SignJWT } from 'jose';

import { groupSessions, facilitator, sessionTimeLabel, facilitatorSessionLink } from '../src/routes/wellbeing_group_sessions.ts';
import hqRouter, { ATTENDEE_READ_ACTION } from '../src/routes/wellbeing_group_sessions_hq.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';

// The app maps a thrown auth error to its status (index.ts onError); a bare router would answer 500.
const hq = new Hono();
hq.onError((err: any, c: any) => {
  const status = AUTH_ERROR_STATUSES[err?.message];
  return status ? c.json({ error: err.message }, status) : c.json({ error: 'unexpected' }, 500);
});
hq.route('/', hqRouter);

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const MIA = 1, OTTO = 2, FAC = 10, OTHER_FAC = 11, ADMIN = 20;
const ROLE: Record<number, string> = { [MIA]: 'founder', [OTTO]: 'founder', [FAC]: 'advisor', [OTHER_FAC]: 'advisor', [ADMIN]: 'admin' };
const NOW = Date.parse('2026-11-17T12:00:00Z');
const START = '2026-11-19T15:00:00.000Z';
test.beforeEach(() => { mock.timers.enable({ apis: ['Date'], now: NOW }); });
test.afterEach(() => { mock.timers.reset(); });

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const BASELINE = read('cloudflare-worker/sql/schema_baseline.sql');
const ddl = (name: string) => {
  const at = `\n${BASELINE}`.indexOf(`\nCREATE TABLE ${name} (`);
  assert.ok(at >= 0, `${name} is not in schema_baseline.sql`);
  return BASELINE.slice(at, BASELINE.indexOf(');', at) + 2);
};

function setup() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, email TEXT, name TEXT,
             is_active INTEGER NOT NULL DEFAULT 1, jwt_min_iat INTEGER, subscription_tier TEXT, subscription_status TEXT);
           CREATE TABLE super_admins (user_id INTEGER PRIMARY KEY);
           CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, type TEXT, title TEXT, body TEXT, link TEXT, payload TEXT, created_at TEXT);`);
  db.exec(ddl('experts'));
  for (const m of ['202611171724_7120_wellbeing_group_sessions', '202611301641_8989_group_session_cancelled_by']) {
    db.exec(read(`cloudflare-worker/sql/migrations/${m}.sql`));
  }
  const u = db.prepare('INSERT INTO users (id, role, email, name) VALUES (?, ?, ?, ?)');
  for (const [id, name] of [[MIA, 'Mia'], [OTTO, null], [FAC, 'Fay Facilitator'], [OTHER_FAC, 'Oz Other'], [ADMIN, 'Ada Admin']] as const) {
    u.run(id, ROLE[id], `user${id}@example.test`, name);
  }
  const e = db.prepare(`INSERT INTO experts (uid, user_id, name, headline, is_active, verified, profile_completion_pct, hidden_by_admin, categories_json, languages_json)
                        VALUES (?, ?, ?, 'Synthetic', 1, 1, 90, ?, ?, '["en"]')`);
  e.run('fay', FAC, 'Fay Facilitator', 0, '["nutritionist","mindfulness_coach"]');
  e.run('oz', OTHER_FAC, 'Oz Other', 0, '["nutritionist"]');
  return db;
}
const envOf = (db: any, opts: { failAudit?: boolean } = {}) => {
  const DB = d1Over(db);
  if (opts.failAudit) {
    const prepare = DB.prepare.bind(DB);
    DB.prepare = (sql: string) => {
      if (/INSERT INTO admin_audit_log/.test(sql)) throw new Error('audit store down');
      return prepare(sql);
    };
  }
  return { JWT_SECRET, ENVIRONMENT: 'development', DB } as any;
};

async function call(router: any, e: any, method: string, path: string, who: number, body?: unknown) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const headers: Record<string, string> = { Authorization: `Bearer ${tok}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const w = console.warn, er = console.error, i = console.info, l = console.log;
  console.warn = () => {}; console.error = () => {}; console.info = () => {}; console.log = () => {};
  try {
    const res = await router.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, e);
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text };
  } finally { console.warn = w; console.error = er; console.info = i; console.log = l; }
}
const draft = (extra: Record<string, unknown> = {}) => ({
  support_type: 'nutrition', title: 'Eating well under pressure', description: 'A small group.', language: 'en',
  timezone: 'Europe/Paris', starts_at: START, duration_minutes: 60, capacity: 3, cancellation_hours: 24, ...extra,
});
async function schedule(e: any, who = FAC, extra: Record<string, unknown> = {}) {
  const r = await call(facilitator, e, 'POST', '/', who, draft(extra));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.uid as string;
}
const reserve = (e: any, uid: string, who: number) => call(groupSessions, e, 'POST', `/${uid}/reserve`, who, {});
const notices = (db: any, userId: number) =>
  db.prepare('SELECT type, title, body, link FROM notifications_inbox WHERE user_id = ? ORDER BY id').all(userId) as any[];
const row = (db: any, uid: string) => ({ ...db.prepare('SELECT status, cancelled_by, cancelled_by_user_id FROM wellbeing_group_sessions WHERE uid = ?').get(uid) as any });

test('the session time in a notice is the session’s own zone, named; an unknown zone falls back to UTC, named', () => {
  assert.equal(sessionTimeLabel(START, 'Europe/Paris'), 'Thu 19 Nov, 16:00 (Europe/Paris)');
  assert.equal(sessionTimeLabel(START, 'America/New_York'), 'Thu 19 Nov, 10:00 (America/New_York)');
  assert.equal(sessionTimeLabel(START, 'Not/AZone'), 'Thu 19 Nov, 15:00 (UTC)');
  assert.equal(facilitatorSessionLink('abc'), '/wellbeing/practice/group-sessions/abc');
});

test('a reserved seat tells the facilitator with a link to that session on their practice tab', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  assert.equal((await reserve(e, uid, MIA)).status, 201);
  const [n] = notices(db, FAC);
  assert.equal(n.type, 'wellbeing_group_reservation');
  assert.equal(n.link, `/wellbeing/practice/group-sessions/${uid}`);
  assert.doesNotMatch(n.body, /Mia|user1@/, 'the facilitator’s notice names no member');
  // The member's own notice writes the session's zone, never GMT.
  const [m] = notices(db, MIA);
  assert.match(m.body, /Thu 19 Nov, 16:00 \(Europe\/Paris\)/);
  assert.doesNotMatch(m.body, /GMT/);
});

test('the facilitator’s cancel records the facilitator, tells each member in the session’s zone, and not the facilitator', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  await reserve(e, uid, MIA); await reserve(e, uid, OTTO);
  const before = notices(db, FAC).length;
  const r = await call(groupSessions, e, 'POST', `/${uid}/cancel`, FAC, { reason: 'I am unwell.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.told, 2);
  assert.equal(r.body.cancelled_by, 'facilitator');
  assert.deepEqual(row(db, uid), { status: 'cancelled', cancelled_by: 'facilitator', cancelled_by_user_id: FAC });
  for (const who of [MIA, OTTO]) {
    const last = notices(db, who).at(-1);
    assert.equal(last.type, 'wellbeing_group_cancelled');
    assert.equal(last.body, 'Eating well under pressure, Thu 19 Nov, 16:00 (Europe/Paris). I am unwell.');
  }
  assert.equal(notices(db, FAC).length, before, 'the facilitator who cancelled is not told of their own cancel');
  const mine = await call(facilitator, e, 'GET', '/', FAC);
  assert.equal(mine.body.sessions[0].cancelled_by, 'facilitator');
});

test('HQ’s cancel records HQ and the admin, and tells the facilitator, with the count and a link to the session', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  await reserve(e, uid, MIA);
  const r = await call(groupSessions, e, 'POST', `/${uid}/cancel`, ADMIN, { reason: 'The room is closed.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cancelled_by, 'hq');
  assert.deepEqual(row(db, uid), { status: 'cancelled', cancelled_by: 'hq', cancelled_by_user_id: ADMIN });
  const told = notices(db, FAC).at(-1);
  assert.equal(told.type, 'wellbeing_group_cancelled_by_hq');
  assert.equal(told.title, 'HQ cancelled one of your sessions');
  assert.equal(told.body, 'Eating well under pressure, Thu 19 Nov, 16:00 (Europe/Paris). The room is closed. 1 member was told, each on their own.');
  assert.equal(told.link, `/wellbeing/practice/group-sessions/${uid}`);
  // Someone who is neither the facilitator nor HQ still gets 404, and changes nothing.
  const uid2 = await schedule(e);
  assert.equal((await call(groupSessions, e, 'POST', `/${uid2}/cancel`, OTHER_FAC, { reason: 'x' })).status, 404);
  assert.equal(row(db, uid2).status, 'scheduled');
});

test('a session that has started cannot be cancelled, by its facilitator or by HQ, and nothing changes', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  await reserve(e, uid, MIA);
  const notesBefore = notices(db, MIA).length;
  mock.timers.setTime(Date.parse(START) + 60_000);
  for (const who of [FAC, ADMIN]) {
    const r = await call(groupSessions, e, 'POST', `/${uid}/cancel`, who, { reason: 'Too late.' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'session_started');
  }
  assert.deepEqual(row(db, uid), { status: 'scheduled', cancelled_by: null, cancelled_by_user_id: null });
  assert.equal(notices(db, MIA).length, notesBefore, 'no member is told of a cancel that did not happen');
  // Exactly at the start counts as started.
  const db2 = setup(); const e2 = envOf(db2);
  mock.timers.setTime(NOW);
  const uid2 = await schedule(e2);
  mock.timers.setTime(Date.parse(START));
  assert.equal((await call(groupSessions, e2, 'POST', `/${uid2}/cancel`, FAC, { reason: 'x' })).body.error, 'session_started');
});

test('a second cancel is 409 session_cancelled and keeps who cancelled first; a missing reason changes nothing', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  assert.equal((await call(groupSessions, e, 'POST', `/${uid}/cancel`, FAC, { reason: '  ' })).body.error, 'reason_required');
  assert.equal(row(db, uid).status, 'scheduled');
  assert.equal((await call(groupSessions, e, 'POST', `/${uid}/cancel`, FAC, { reason: 'Unwell.' })).status, 200);
  const again = await call(groupSessions, e, 'POST', `/${uid}/cancel`, ADMIN, { reason: 'Also.' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'session_cancelled');
  assert.deepEqual(row(db, uid), { status: 'cancelled', cancelled_by: 'facilitator', cancelled_by_user_id: FAC });
});

test('HQ’s list: every facilitator’s sessions by state, seat counts, filters, and never a member’s name or email', async () => {
  const db = setup(); const e = envOf(db);
  const a = await schedule(e, FAC, { title: 'Later one', starts_at: '2026-11-25T09:00:00.000Z' });
  const b = await schedule(e, FAC);
  const c2 = await schedule(e, OTHER_FAC, { title: 'Oz session', capacity: 2 });
  const gone = await schedule(e, FAC, { title: 'Gone' });
  await reserve(e, b, MIA); await reserve(e, b, OTTO); await reserve(e, c2, MIA);
  await call(groupSessions, e, 'POST', `/${gone}/cancel`, FAC, { reason: 'Unwell.' });

  const up = await call(hq, e, 'GET', '/?state=upcoming', ADMIN);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.deepEqual(up.body.counts, { upcoming: 3, past: 0, cancelled: 1 });
  assert.deepEqual(new Set(up.body.sessions.slice(0, 2).map((s: any) => s.uid)), new Set([b, c2]));
  assert.equal(up.body.sessions.at(-1).uid, a, 'upcoming reads soonest first');
  assert.deepEqual(up.body.seats, { reserved: 3, capacity: 3 + 2 + 3 });
  assert.deepEqual(up.body.facilitators, [{ uid: 'fay', name: 'Fay Facilitator' }, { uid: 'oz', name: 'Oz Other' }]);
  const one = up.body.sessions.find((s: any) => s.uid === b);
  assert.equal(one.reserved, 2);
  assert.equal(one.facilitator.listed, true);
  assert.doesNotMatch(up.text, /Mia|user1@|user2@|attendees/, 'the list carries no member’s name or email');

  const cancelled = await call(hq, e, 'GET', '/?state=cancelled', ADMIN);
  assert.deepEqual(cancelled.body.sessions.map((s: any) => [s.uid, s.cancelled_by]), [[gone, 'facilitator']]);
  const oz = await call(hq, e, 'GET', '/?state=upcoming&facilitator=oz', ADMIN);
  assert.deepEqual(oz.body.sessions.map((s: any) => s.uid), [c2]);
  assert.deepEqual(oz.body.counts, { upcoming: 1, past: 0, cancelled: 0 });

  mock.timers.setTime(Date.parse(START) + 3_600_000);
  const past = await call(hq, e, 'GET', '/?state=past', ADMIN);
  assert.deepEqual(new Set(past.body.sessions.map((s: any) => s.uid)), new Set([b, c2]));

  assert.equal((await call(hq, e, 'GET', '/?state=soon', ADMIN)).body.error, 'invalid_state');
  assert.equal((await call(hq, e, 'GET', '/?support_type=astrology', ADMIN)).body.error, 'invalid_support_type');
  for (const who of [FAC, MIA]) {
    const r = await call(hq, e, 'GET', '/', who);
    assert.ok(r.status === 401 || r.status === 403, `${who} is refused (${r.status})`);
  }
  const single = await call(hq, e, 'GET', `/${b}`, ADMIN);
  assert.equal(single.body.reserved, 2);
  assert.doesNotMatch(single.text, /Mia|user1@/);
  assert.equal((await call(hq, e, 'GET', '/nope', ADMIN)).status, 404);
});

test('HQ reads who reserved one session at a time, and each read is recorded before a name is returned', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  await reserve(e, uid, MIA); await reserve(e, uid, OTTO);
  const r = await call(hq, e, 'POST', `/${uid}/attendees`, ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.attendees.map((a: any) => [a.name, a.email]), [['Mia', 'user1@example.test'], [null, 'user2@example.test']]);
  assert.deepEqual(r.body.recorded, { by: { id: ADMIN, name: 'Ada Admin' }, at: new Date(NOW).toISOString() });
  const audit = db.prepare('SELECT admin_user_id, action, filters_json FROM admin_audit_log').all() as any[];
  assert.equal(audit.length, 1);
  assert.equal(audit[0].admin_user_id, ADMIN);
  assert.equal(audit[0].action, ATTENDEE_READ_ACTION);
  assert.deepEqual(JSON.parse(audit[0].filters_json), { session_uid: uid, reserved: 2, at: new Date(NOW).toISOString() });
  await call(hq, e, 'POST', `/${uid}/attendees`, ADMIN);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get() as any).n, 2, 'every read is its own record');

  // A non-admin, the facilitator included, reads no name here and leaves no record.
  for (const who of [FAC, MIA]) {
    const x = await call(hq, e, 'POST', `/${uid}/attendees`, who);
    assert.ok(x.status === 401 || x.status === 403, `${who} is refused (${x.status})`);
    assert.doesNotMatch(x.text, /Mia|user1@/);
  }
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get() as any).n, 2);
});

test('when the read cannot be recorded, HQ is shown no name at all', async () => {
  const db = setup();
  const uid = await schedule(envOf(db));
  await reserve(envOf(db), uid, MIA);
  const r = await call(hq, envOf(db, { failAudit: true }), 'POST', `/${uid}/attendees`, ADMIN);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'attendee_read_not_recorded');
  assert.doesNotMatch(r.text, /Mia|user1@/);
});

test('the facilitator’s read says what the schedule form may offer: the kinds the profile allows, its languages and zones', async () => {
  const db = setup(); const e = envOf(db);
  db.prepare(`UPDATE experts SET languages_json = '["en","pt"]', timezones_json = '["Europe/Lisbon"]' WHERE uid = 'fay'`).run();
  const r = await call(facilitator, e, 'GET', '/', FAC);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.schedule_options.support_types, [
    { key: 'nutrition', label: 'General nutrition support' },
    { key: 'mindfulness', label: 'Mindfulness and grounding' },
  ]);
  assert.deepEqual(r.body.schedule_options.languages, ['en', 'pt']);
  assert.deepEqual(r.body.schedule_options.timezones, ['Europe/Lisbon']);
  assert.deepEqual(r.body.schedule_options.limits.capacity, [2, 50]);
  // A profile with no zones on record returns none, never a made-up default.
  const oz = await call(facilitator, e, 'GET', '/', OTHER_FAC);
  assert.deepEqual(oz.body.schedule_options.timezones, []);
  assert.deepEqual(oz.body.schedule_options.support_types.map((t: any) => t.key), ['nutrition']);
});

// #8989 journey checks (part 4): the bounds and gates the facilitator and HQ screens rely on.
test('a group holds 2 to 50 seats: 50 is scheduled, 0, 1 and 51 are refused, and nothing is written for a refusal', async () => {
  const db = setup(); const e = envOf(db);
  for (const capacity of [0, 1, 51]) {
    const r = await call(facilitator, e, 'POST', '/', FAC, draft({ capacity }));
    assert.deepEqual([r.status, r.body.error], [400, 'invalid_capacity'], `capacity ${capacity}`);
  }
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM wellbeing_group_sessions').get() as any).n, 0, 'a refused draft wrote a session');
  const uid = await schedule(e, FAC, { capacity: 50 });
  assert.equal(row(db, uid).status, 'scheduled');
});

test('HQ cannot schedule for a facilitator: an admin with no expert profile is refused and nothing is written', async () => {
  const db = setup(); const e = envOf(db);
  const r = await call(facilitator, e, 'POST', '/', ADMIN, draft());
  assert.deepEqual([r.status, r.body.error], [404, 'not_an_expert']);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM wellbeing_group_sessions').get() as any).n, 0);
});

test('a cancel needs a reason a member can read: blank or whitespace is refused and the session stays scheduled', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  for (const reason of ['', '   ', undefined]) {
    const r = await call(groupSessions, e, 'POST', `/${uid}/cancel`, FAC, reason === undefined ? {} : { reason });
    assert.deepEqual([r.status, r.body.error], [400, 'reason_required'], JSON.stringify(reason));
  }
  assert.equal(row(db, uid).status, 'scheduled');
});

test('a member, or another facilitator, cannot cancel a session that is not theirs: it reads as not found and stays scheduled', async () => {
  const db = setup(); const e = envOf(db);
  const uid = await schedule(e);
  for (const who of [MIA, OTHER_FAC]) {
    const r = await call(groupSessions, e, 'POST', `/${uid}/cancel`, who, { reason: 'Not mine to cancel.' });
    assert.equal(r.status, 404, `${who} got ${r.status}`);
  }
  assert.equal(row(db, uid).status, 'scheduled');
});
