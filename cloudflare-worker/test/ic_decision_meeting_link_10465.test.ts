/**
 * D10465 (#10465) — a recorded decision keeps the meeting it was taken in.
 *
 * The commit room found a decision's meeting by the deal's newest
 * `ic_meetings` row, so scheduling a later meeting for the deal replaced the
 * roster and minutes shown for a decision already taken. Recording now stores
 * the meeting on `ic_decisions.meeting_id`; the reads use it, list the deal's
 * later meetings apart, and read a decision recorded before the store as not
 * linked until its author or an Admin links one.
 *
 * Meetings are scheduled, cancelled and rescheduled with the statements
 * `routes/calendar.ts` runs. The schema is the real one (`_schema_once.mjs`).
 * Every name is invented; addresses are on synthetic.invalid.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/ic_decision_meeting_link_10465.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import ic from '../src/routes/ic.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 61;
const COLLEAGUE = 62;
const ADMIN = 63;
const FIRM = 71;
const PROJECT = 72;
const DEAL = 73;
const OTHER_DEAL = 74;
const DEC = 'dec-meeting';
const HELD = 'mtg-held';

function coerce(a: any[]): any[] {
  return a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));
}
function makeD1(db: InstanceType<typeof DatabaseSync>) {
  return {
    prepare(sql: string) {
      let b: any[] = [];
      const api: any = {
        bind: (...x: any[]) => { b = coerce(x); return api; },
        async first() { return db.prepare(sql).get(...b) ?? null; },
        async all() { return { results: db.prepare(sql).all(...b) }; },
        runSync() {
          const r = db.prepare(sql).run(...b);
          return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
        },
        async run() { return api.runSync(); },
      };
      return api;
    },
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async batch(stmts: any[]) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s.runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  u.run(AUTHOR, 'investor', 'Ann Author', 'ann@synthetic.invalid');
  u.run(COLLEAGUE, 'investor', 'Col League', 'col@synthetic.invalid');
  u.run(ADMIN, 'admin', 'Ada Admin', 'ada@synthetic.invalid');
  const link = db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)');
  for (const id of [AUTHOR, COLLEAGUE]) link.run(`ucl-${id}`, FIRM, id);
  db.prepare('INSERT INTO projects (id, uid, name) VALUES (?, ?, ?)').run(PROJECT, 'p-meeting', 'Synthetic Labs');
  db.prepare('INSERT INTO deals (id, uid, project_id) VALUES (?, ?, ?)').run(DEAL, 'deal-meeting', PROJECT);
  db.prepare('INSERT INTO deals (id, uid, project_id) VALUES (?, ?, ?)').run(OTHER_DEAL, 'deal-other', PROJECT);
  schedule(db, HELD, '2026-11-10T14:00:00Z');
  db.prepare('INSERT INTO ic_meeting_attendees (meeting_id, user_id, rsvp) VALUES ((SELECT id FROM ic_meetings WHERE uid = ?), ?, ?)')
    .run(HELD, COLLEAGUE, 'accepted');
  db.prepare(
    `INSERT INTO ic_decisions (uid, project_id, deal_id, title, status, created_by, company_id, created_at, updated_at)
     VALUES (?, ?, ?, 'Synthetic Labs · Seed', 'voting', ?, ?, '2026-11-05T09:00:00Z', '2026-11-05T09:00:00Z')`,
  ).run(DEC, PROJECT, DEAL, AUTHOR, FIRM);

  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) };
  async function call(user: number, method: string, path: string, body?: unknown) {
    const tok = await new SignJWT({ user_id: user, role: user === ADMIN ? 'admin' : 'investor' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(JWT_SECRET));
    const res = await ic.request(path, {
      method,
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    return { status: res.status, body: await res.json() as any };
  }
  return { db, call };
}

/** `POST /api/calendar/ic-meetings`'s insert, for `deal` (this file's deal unless named). */
function schedule(db: InstanceType<typeof DatabaseSync>, uid: string, startAt: string, deal = DEAL) {
  db.prepare(
    `INSERT INTO ic_meetings (uid, title, start_at, duration_min, deal_id, organizer_user_id, location_kind, status)
     VALUES (?, ?, ?, 60, ?, ?, 'video', 'scheduled')`,
  ).run(uid, `IC ${uid}`, startAt, deal, AUTHOR);
}
/** `routes/calendar.ts`'s cancel and reschedule. */
const cancel = (db: InstanceType<typeof DatabaseSync>, uid: string) => db.prepare(
  "UPDATE ic_meetings SET status = 'cancelled', cancelled_at = '2026-11-20T09:00:00Z', cancel_reason = 'Founder unavailable', updated_at = '2026-11-20T09:00:00Z' WHERE uid = ?",
).run(uid);
const reschedule = (db: InstanceType<typeof DatabaseSync>, uid: string, startAt: string) => db.prepare(
  "UPDATE ic_meetings SET start_at = ?, updated_at = '2026-11-21T09:00:00Z' WHERE uid = ?",
).run(startAt, uid);

/** The decision recorded in the held meeting, with minutes written after it. */
async function decidedInHeldMeeting() {
  const w = world();
  const minutes = await w.call(AUTHOR, 'PATCH', `/meetings/${HELD}/minutes`, { minutes: 'Approved: synthetic minutes of the held meeting.' });
  assert.equal(minutes.status, 200);
  // A meeting already scheduled for later is not the one the decision is taken in.
  schedule(w.db, 'mtg-booked-ahead', '2099-01-10T10:00:00Z');
  const rec = await w.call(AUTHOR, 'PUT', `/${DEC}`, { decision: 'invest' });
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  return w;
}

test('a recorded decision keeps its meeting and minutes when later meetings are scheduled, cancelled and rescheduled', async () => {
  const w = await decidedInHeldMeeting();
  assert.equal((w.db.prepare('SELECT m.uid FROM ic_decisions d JOIN ic_meetings m ON m.id = d.meeting_id WHERE d.uid = ?').get(DEC) as any)?.uid, HELD,
    'recording stored the meeting that had been held, not the one booked ahead');
  schedule(w.db, 'mtg-follow-up', '2099-02-24T15:00:00Z');
  cancel(w.db, 'mtg-follow-up');
  schedule(w.db, 'mtg-second', '2099-03-01T10:00:00Z');
  reschedule(w.db, 'mtg-second', '2099-03-09T10:00:00Z');

  const detail = await w.call(COLLEAGUE, 'GET', `/${DEC}`);
  assert.equal(detail.status, 200);
  const m = detail.body.meeting;
  assert.equal(m.available, true);
  assert.equal(m.source, 'stored');
  assert.equal(m.meeting.uid, HELD);
  assert.equal(m.room.invited, 1, 'the roster is the held meeting’s');
  assert.equal(m.minutes.meeting_uid, HELD);
  assert.match(m.minutes.minutes, /held meeting/);
  assert.deepEqual(
    m.later_meetings.map((x: any) => [x.uid, x.status]),
    [['mtg-booked-ahead', 'scheduled'], ['mtg-follow-up', 'cancelled'], ['mtg-second', 'scheduled']],
    'the later meetings are listed apart, in order, the cancelled one with its status',
  );
  assert.equal(m.later_meetings[1].cancel_reason, 'Founder unavailable');

  const room = await w.call(COLLEAGUE, 'GET', '/commit-room');
  assert.equal(room.status, 200);
  assert.equal(room.body.current.uid, DEC);
  assert.equal(room.body.room.meeting_title, `IC ${HELD}`, 'the commit room reads the stored meeting, not the newest');
  assert.equal(room.body.minutes.meeting_uid, HELD);
  assert.match(room.body.minutes.minutes, /held meeting/);
  assert.deepEqual(room.body.later_meetings.rows.map((x: any) => x.uid), ['mtg-booked-ahead', 'mtg-follow-up', 'mtg-second']);
});

test('a decision recorded before the store reads as not linked, and no meeting is guessed', async () => {
  const w = world();
  // As migration 202612191458_10465 leaves an older record: decided, no meeting.
  w.db.prepare("UPDATE ic_decisions SET status = 'decided', decision = 'pass', decided_at = '2026-11-12T10:00:00Z' WHERE uid = ?").run(DEC);
  const detail = await w.call(COLLEAGUE, 'GET', `/${DEC}`);
  const m = detail.body.meeting;
  assert.equal(m.available, true);
  assert.equal(m.source, 'none');
  assert.equal(m.meeting, null);
  assert.match(m.room.reason, /^No IC meeting is linked/);
  assert.equal(m.minutes.available, false);
  assert.match(m.minutes.reason, /^No IC meeting is linked/);
  assert.equal(m.may_link, false, 'a colleague may not link one');
  assert.equal(m.deal_meetings, undefined);

  const room = await w.call(COLLEAGUE, 'GET', '/commit-room');
  assert.equal(room.body.room.available, false);
  assert.match(room.body.room.reason, /^No IC meeting is linked/);
  assert.equal(room.body.minutes.available, false, 'the deal’s meeting is not borrowed');

  const own = await w.call(AUTHOR, 'GET', `/${DEC}`);
  assert.equal(own.body.meeting.may_link, true, 'its author may link one');
  assert.deepEqual(own.body.meeting.deal_meetings.map((x: any) => x.uid), [HELD]);
});

test('the author or an Admin links a meeting to an older record once; it is then never replaced', async () => {
  const w = world();
  w.db.prepare("UPDATE ic_decisions SET status = 'decided', decision = 'pass', decided_at = '2026-11-12T10:00:00Z' WHERE uid = ?").run(DEC);
  schedule(w.db, 'mtg-other-deal', '2026-11-11T10:00:00Z', OTHER_DEAL);
  schedule(w.db, 'mtg-cancelled', '2026-11-09T10:00:00Z');
  cancel(w.db, 'mtg-cancelled');
  schedule(w.db, 'mtg-later', '2026-11-30T10:00:00Z');

  assert.equal((await w.call(COLLEAGUE, 'PUT', `/${DEC}`, { meeting_uid: HELD })).status, 403);
  for (const uid of ['mtg-other-deal', 'mtg-cancelled', 'mtg-nowhere']) {
    const r = await w.call(AUTHOR, 'PUT', `/${DEC}`, { meeting_uid: uid });
    assert.equal(r.status, 400, uid);
    assert.equal(r.body.error, 'meeting_not_for_deal', uid);
  }
  const linked = await w.call(ADMIN, 'PUT', `/${DEC}`, { meeting_uid: HELD });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.meeting.source, 'stored');
  assert.equal(linked.body.meeting.meeting.uid, HELD);
  assert.equal(linked.body.decision, 'pass', 'linking changes nothing else');

  const again = await w.call(AUTHOR, 'PUT', `/${DEC}`, { meeting_uid: 'mtg-later' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'meeting_already_linked');
  assert.equal((await w.call(AUTHOR, 'GET', `/${DEC}`)).body.meeting.meeting.uid, HELD);
});

test('an undecided decision shows the deal’s meeting at this moment; the author may name another when recording', async () => {
  const w = world();
  schedule(w.db, 'mtg-earlier', '2026-10-01T10:00:00Z');
  schedule(w.db, 'mtg-ahead', '2099-01-10T10:00:00Z');
  const open = await w.call(COLLEAGUE, 'GET', `/${DEC}`);
  assert.equal(open.body.meeting.source, 'deal');
  assert.equal(open.body.meeting.meeting.uid, HELD, 'the newest meeting that has been held');
  assert.deepEqual(open.body.meeting.later_meetings.map((x: any) => x.uid), ['mtg-ahead']);

  const early = await w.call(AUTHOR, 'PUT', `/${DEC}`, { meeting_uid: 'mtg-earlier' });
  assert.equal(early.status, 409);
  assert.equal(early.body.error, 'meeting_link_needs_decision');

  const rec = await w.call(AUTHOR, 'PUT', `/${DEC}`, { decision: 'invest', meeting_uid: 'mtg-earlier' });
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.equal(rec.body.meeting.source, 'stored');
  assert.equal(rec.body.meeting.meeting.uid, 'mtg-earlier', 'the one the author named');
});

test('a deal with no meeting keeps today’s wording', async () => {
  const w = world();
  w.db.prepare('DELETE FROM ic_meeting_attendees').run();
  w.db.prepare('DELETE FROM ic_meetings').run();
  const rec = await w.call(AUTHOR, 'PUT', `/${DEC}`, { decision: 'invest' });
  assert.equal(rec.status, 200);
  assert.equal(rec.body.meeting.source, 'none');
  assert.equal(w.db.prepare('SELECT meeting_id FROM ic_decisions WHERE uid = ?').get(DEC)?.meeting_id, null);
  const room = await w.call(AUTHOR, 'GET', '/commit-room');
  assert.match(room.body.minutes.reason, /^No IC meeting is linked/);
});
