/**
 * D10633 part 2 (#10633): the notices of a review case. One inbox row per notice however often the job runs, one
 * reminder a day outside quiet hours in any timezone, and none once the case has left the person it was for.
 * The clock is the test's own: every instant below is written out.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { KEY, OTHER, OWNER, REVIEWER, fixture } from './_review_cases_10633.ts';
import { deliverNotice, runReviewNoticeJob, sweepReviewCases } from '../src/services/reviewCaseNotices.ts';
import { reminderWindow } from '../src/services/reviewCases.ts';
import { handleJob } from '../src/services/queueWorker.ts';

const settings = (f: any, who: number, over: Record<string, string>) => {
  f.db.prepare('INSERT INTO user_settings(user_id) VALUES(?) ON CONFLICT(user_id) DO NOTHING').run(who);
  for (const [k, v] of Object.entries(over)) f.db.exec(`UPDATE user_settings SET ${k}='${v}' WHERE user_id=${who}`);
};
const reminders = (f: any) => f.events('delivered').filter((e: any) => e.event_key.startsWith('reminder:')).map((e: any) => e.occurred_at);

test('a notice names no venture, case or evidence, and opens the case at the revision last seen', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  await f.ok(f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } }));
  await f.sent();
  await f.tick('2026-12-02T09:00:00Z');
  await f.ok(f.decide(uid, f.back), 201);
  const [assigned, reminder] = f.inbox();
  assert.deepEqual([assigned.title, assigned.link, assigned.category, assigned.created_at], ['A shortlist is waiting for your review', `/inbox?case=${uid}&rev=1`, 'review', '2026-12-01 09:00:00']);
  assert.deepEqual([reminder.title, reminder.link], ['A review waiting on you is due soon', `/inbox?case=${uid}&rev=1`]);
  assert.match(reminder.body, /changed since you last opened it/);
  assert.deepEqual(f.inbox(OWNER).map((n: any) => [n.title, n.link]), [['Your shortlist was returned', `/inbox?case=${uid}&rev=2`]]);
  for (const n of [...f.inbox(), ...f.inbox(OWNER)]) {
    assert.doesNotMatch(JSON.stringify(n), new RegExp(`TITLE_MARK|VENTURE_MARK|Fund|Founder A|closed|${KEY}`));
    assert.deepEqual(Object.keys(JSON.parse(n.payload)), ['case_uid', 'revision', 'correlation_id', 'notice']);
  }
});

test('the queue delivering one job twice makes one inbox row and is counted; a late job for the same window is not', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  f.at('2026-12-02T09:00:00Z');
  await sweepReviewCases(f.env, new Date('2026-12-02T09:00:00Z'));
  await sweepReviewCases(f.env, new Date('2026-12-02T09:05:00Z'));
  assert.equal(f.queue.length, 2);
  assert.notEqual(f.queue[0].idempotency_key, f.queue[1].idempotency_key);
  const [first, late] = f.queue.map((m) => m.payload), now = new Date('2026-12-02T09:06:00Z');
  assert.equal(f.queue[0].job_type, 'review_notice');
  assert.equal(await runReviewNoticeJob(f.env, first, now), 'delivered');
  assert.equal(await runReviewNoticeJob(f.env, first, now), 'repeated');
  assert.equal(await runReviewNoticeJob(f.env, late, now), 'skipped');
  assert.equal(f.inbox().length, 2);
  assert.deepEqual((await f.view(uid)).records.delivered, { state: 'done', at: '2026-12-02T09:06:00Z', times: 2 });
});

test('the queue worker runs a review notice, and refuses one without its keys', async (t) => {
  const f = fixture(t);
  await f.sent();
  const job = (payload: unknown) => ({ job_type: 'review_notice', payload: JSON.stringify(payload) }) as any;
  await assert.rejects(handleJob(f.env, job({})), /review_notice_job_invalid/);
  await handleJob(f.env, job({ case_uid: '0'.repeat(32), assignment_uid: null, notice_key: 'notice:assigned:x', tick: 't' }));
  assert.equal(f.inbox().length, 1);
});

test('an inbox that cannot be written records a failure, leaves the case waiting, and the next sweep delivers', async (t) => {
  const f = fixture(t);
  const stop = f.breakWrites('INSERT INTO notifications_inbox');
  const { uid } = await f.sent();
  assert.deepEqual([f.events('delivered'), f.events('delivery_failed').map((e) => e.detail), f.inbox()], [[], ['store_error'], []]);
  const c = await f.view(uid);
  assert.deepEqual([c.waiting_on.you, c.actions.accept, c.records.delivered.state], [true, null, 'failed']);
  await assert.rejects(f.tick('2026-12-01T09:05:00Z'), /store down/);
  assert.equal(f.events('delivery_failed').length, 2);
  stop();
  f.queue.length = 0;
  assert.deepEqual((await f.tick('2026-12-01T09:10:00Z')).outcomes, ['delivered']);
  assert.deepEqual([f.inbox().length, (await f.view(uid)).records.delivered.state], [1, 'done']);
  assert.deepEqual((await f.tick('2026-12-01T09:15:00Z')).jobs, []);
});

test('a notice that failed five times is left as failed', async (t) => {
  const f = fixture(t);
  f.breakWrites('INSERT INTO notifications_inbox');
  await f.sent();
  for (const m of ['05', '10', '15', '20']) await assert.rejects(f.tick(`2026-12-01T09:${m}:00Z`), /store down/);
  f.queue.length = 0;
  assert.deepEqual([f.events('delivery_failed').length, (await f.tick('2026-12-01T09:25:00Z')).jobs], [5, []]);
});

test('a failed notice never turns a recorded decision into an error', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const stop = f.breakWrites('INSERT INTO notifications_inbox');
  const r = await f.decide(uid);
  stop();
  assert.deepEqual([r.status, r.body.case.records.decided.state, r.body.case.records.effect.state], [201, 'done', 'confirmed']);
  await f.tick('2026-12-01T09:05:00Z');
  assert.deepEqual(f.inbox(OWNER).map((n: any) => n.title), ['Your shortlist was accepted']);
});

test('the sender hears about a diligence accept, which closes its own request', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent(f.DD);
  await f.ok(f.decide(uid), 201);
  assert.deepEqual(f.inbox(OWNER).map((n: any) => n.title), ['Your diligence answer was accepted']);
  // A sender who may no longer open the case is not told.
  const g = fixture(t);
  const s = await g.sent(g.DD);
  const done = g.race('SELECT d.id AS decision_id', 'UPDATE projects SET founder_id=6');
  await g.decide(s.uid, g.back);
  done();
  assert.deepEqual(g.inbox(OWNER), []);
});

test('quiet hours hold a reminder without using its window, in the sweep and in the job', async (t) => {
  const f = fixture(t);
  settings(f, REVIEWER, { quiet_hours_start: '22:00', quiet_hours_end: '08:00' });
  // The first window opens at 23:00, inside quiet hours.
  const { uid } = await f.sent({ due_at: '2026-12-03T23:00:00Z' });
  await f.run('2026-12-02T22:55:00Z', '2026-12-03T08:00:00Z');
  assert.deepEqual(reminders(f), []);
  const list = await f.ok(f.req('', { who: REVIEWER }));
  assert.deepEqual([list.quiet, list.next_reminder.at], [{ start: '22:00', end: '08:00', time_zone: 'UTC' }, '2026-12-03T08:00:00Z']);
  assert.equal((await f.view(uid)).reminder.next_at, '2026-12-03T08:00:00Z');
  assert.deepEqual((await f.tick('2026-12-03T08:00:00Z')).outcomes, ['delivered']);
  assert.deepEqual(reminders(f), ['2026-12-03 08:00:00']);

  const g = fixture(t);
  await g.sent();
  await sweepReviewCases(g.env, new Date('2026-12-02T09:00:00Z'));
  settings(g, REVIEWER, { quiet_hours_start: '09:00', quiet_hours_end: '09:20' });
  const job = g.queue.splice(0)[0].payload;
  assert.equal(await runReviewNoticeJob(g.env, job, new Date('2026-12-02T09:01:00Z')), 'quiet');
  assert.deepEqual(g.events('delivery_failed').concat(g.events('delivered').slice(1)), []);
  assert.deepEqual((await g.tick('2026-12-02T09:15:00Z')).jobs, []);
  assert.deepEqual((await g.tick('2026-12-02T09:20:00Z')).outcomes, ['delivered']);
});

test('a notice sent in quiet hours reaches the inbox and no phone or open page', async (t) => {
  const pushed = async (over: Record<string, string>) => {
    const f = fixture(t);
    const seen: string[] = [];
    // The two ways out of the inbox: the live page's frame, and the member's web push devices.
    const frame = { fetch: async (_url: unknown, init: any) => { seen.push(`page:${JSON.parse(init.body).user_id}`); return new Response('{}'); } }, other = { fetch: async () => new Response('{}') };
    f.env.PIPELINE_ROOM = { idFromName: (name: string) => name, get: (name: string) => (name === 'overview' ? frame : other) };
    const prepare = f.env.DB.prepare;
    f.env.DB.prepare = (q: string) => { const st = prepare(q); if (/FROM push_subscriptions WHERE user_id/.test(q)) { const bind = st.bind.bind(st); st.bind = (...a: any[]) => { seen.push(`push:${a[0]}`); return bind(...a); }; } return st; };
    for (const who of [REVIEWER, OWNER]) settings(f, who, over);
    const { uid } = await f.sent({ due_at: null });
    await f.sent({ due_at: null });
    await f.ok(f.decide(uid, f.back), 201);
    assert.deepEqual([f.inbox().length, f.inbox(OWNER).length], [2, 1]);
    return seen;
  };
  // The test's clock reads 09:00 in UTC.
  assert.deepEqual(await pushed({ quiet_hours_start: '08:00', quiet_hours_end: '10:00' }), []);
  assert.deepEqual(await pushed({ quiet_hours_start: '22:00', quiet_hours_end: '08:00' }), [REVIEWER, REVIEWER, OWNER].flatMap((who) => [`page:${who}`, `push:${who}`]));
});

test('a reminder is not sent when quiet hours cannot be read', async (t) => {
  const f = fixture(t);
  await f.sent();
  const stop = f.breakWrites('SELECT * FROM user_settings');
  const swept = await sweepReviewCases(f.env, new Date('2026-12-02T09:00:00Z'));
  assert.deepEqual([swept.queued, swept.failed], [0, 1]);
  const due = Date.parse('2026-12-03T09:00:00Z') / 1000;
  await assert.rejects(runReviewNoticeJob(f.env, { case_uid: f.live().uid, assignment_uid: f.live().assignment, notice_key: `reminder:${due}:0`, tick: 'x' }, new Date('2026-12-02T09:00:00Z')), /store down/);
  stop();
  assert.deepEqual(reminders(f), []);
});

test('an overdue case is reminded once a day for as long as it waits, and never after the decision', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent({ due_at: '2026-12-02T09:30:00Z' });
  await f.run('2026-12-01T09:05:00Z', '2026-12-07T09:30:00Z');
  const sent = reminders(f);
  // The window opened half an hour after the assigned notice, so the first waits 20 hours from it.
  assert.deepEqual(sent, ['2026-12-02 05:00:00', '2026-12-03 01:00:00', '2026-12-03 21:00:00', '2026-12-04 17:00:00', '2026-12-05 13:00:00', '2026-12-06 09:30:00']);
  const windows = sent.map((s: string) => reminderWindow(Date.parse('2026-12-02T09:30:00Z'), Date.parse(`${s.replace(' ', 'T')}Z`)));
  assert.equal(new Set(windows).size, windows.length);
  assert.match(f.inbox().at(-1).title, /overdue/);
  await f.ok(f.decide(uid), 201);
  await f.run('2026-12-07T09:30:00Z', '2026-12-09T09:30:00Z');
  assert.deepEqual(reminders(f), sent);
});

test('no reminder lands within 20 hours of the assigned notice, a re-send or a new due time', async (t) => {
  const f = fixture(t);
  await f.sent({ due_at: '2026-12-01T15:00:00Z' });
  // Nothing is queued that could not be sent.
  assert.deepEqual((await f.tick('2026-12-01T09:05:00Z')).jobs, []);
  await f.run('2026-12-01T09:05:00Z', '2026-12-02T05:00:00Z');
  assert.deepEqual(reminders(f), []);
  assert.equal((await f.ok(f.req('', { who: REVIEWER }))).next_reminder.at, '2026-12-02T05:00:00Z');
  await f.tick('2026-12-02T05:00:00Z');
  assert.deepEqual(reminders(f), ['2026-12-02 05:00:00']);
  // A new due time opens other windows. The rest still counts from the last notice.
  await f.sent({ due_at: '2026-12-02T20:00:00Z' });
  await f.run('2026-12-02T05:05:00Z', '2026-12-03T01:00:00Z');
  assert.equal(reminders(f).length, 1);
  // A job queued before that reminder went out is stopped by the claim itself.
  const l = f.live();
  assert.equal(await deliverNotice(f.env, { caseUid: l.uid, noticeKey: `reminder:${Date.parse('2026-12-02T20:00:00Z') / 1000}:0`, assignmentUid: l.assignment, tick: 'x' }, new Date('2026-12-02T10:00:00Z')), 'skipped');
  await f.tick('2026-12-03T01:00:00Z');
  assert.equal(reminders(f).length, 2);
});

test('a change of timezone moves no due time and opens no second window', async (t) => {
  const f = fixture(t);
  settings(f, REVIEWER, { timezone: 'Europe/Paris', quiet_hours_start: '22:00', quiet_hours_end: '08:00', quiet_hours_tz: 'Europe/Paris' });
  const { uid } = await f.sent();
  await f.run('2026-12-02T09:00:00Z', '2026-12-02T10:00:00Z');
  assert.deepEqual(reminders(f), ['2026-12-02 09:00:00']);
  settings(f, REVIEWER, { timezone: 'Asia/Tokyo' });
  await f.run('2026-12-02T10:00:00Z', '2026-12-02T14:00:00Z');
  settings(f, REVIEWER, { quiet_hours_tz: 'America/Los_Angeles' });
  await f.run('2026-12-02T14:00:00Z', '2026-12-03T09:00:00Z');
  const c = await f.view(uid);
  assert.deepEqual([reminders(f).length, c.due_at, c.time_zone], [1, '2026-12-03T09:00:00Z', 'Asia/Tokyo']);
});

// The clocks go forward over the end of quiet hours, then back over it. In each, one reminder, at the first real minute outside.
for (const [what, zone, end, sentAt, due, from, to, want] of [
  ['forward in New York', 'America/New_York', '02:30', '2027-03-12T09:00:00Z', '2027-03-15T05:00:00Z', '2027-03-14T05:00:00Z', '2027-03-14T12:00:00Z', '2027-03-14 07:00:00'],
  ['back in New York', 'America/New_York', '01:30', '2026-10-30T00:00:00Z', '2026-11-02T04:00:00Z', '2026-11-01T04:00:00Z', '2026-11-01T12:00:00Z', '2026-11-01 05:30:00'],
  ['forward in Paris', 'Europe/Paris', '02:30', '2027-03-26T09:00:00Z', '2027-03-29T00:00:00Z', '2027-03-28T00:00:00Z', '2027-03-28T12:00:00Z', '2027-03-28 01:00:00'],
  ['back in Paris', 'Europe/Paris', '02:30', '2027-10-29T09:00:00Z', '2027-10-31T23:00:00Z', '2027-10-30T23:00:00Z', '2027-10-31T12:00:00Z', '2027-10-31 00:30:00'],
] as const) {
  test(`the clocks going ${what}: one reminder, outside quiet hours`, async (t) => {
    const f = fixture(t);
    settings(f, REVIEWER, { quiet_hours_start: '22:00', quiet_hours_end: end, quiet_hours_tz: zone });
    f.at(sentAt);
    await f.sent({ due_at: due });
    await f.run(from, to);
    assert.deepEqual(reminders(f), [want]);
  });
}

test('the reminder queued for a replaced reviewer delivers nothing to anyone', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  await sweepReviewCases(f.env, new Date('2026-12-02T09:00:00Z'));
  const job = f.queue.splice(0)[0].payload;
  f.at('2026-12-02T09:01:00Z');
  await f.ok(f.reassign(uid, OTHER));
  assert.equal(await runReviewNoticeJob(f.env, job, new Date('2026-12-02T09:02:00Z')), 'skipped');
  assert.deepEqual([f.inbox().length, f.inbox(OTHER).map((n: any) => n.title)], [1, ['A shortlist is waiting for your review']]);
  await f.run('2026-12-02T09:05:00Z', '2026-12-03T05:00:00Z');
  assert.deepEqual([f.inbox().length, f.inbox(OTHER).length], [1, 1]);

  // Even when the new reviewer has had no notice yet, the old job is not theirs.
  const g = fixture(t);
  const s = await g.sent();
  await sweepReviewCases(g.env, new Date('2026-12-02T09:00:00Z'));
  const old = g.queue.splice(0)[0].payload;
  const stop = g.breakWrites('INSERT INTO notifications_inbox');
  await g.ok(g.reassign(s.uid, OTHER));
  stop();
  assert.equal(await runReviewNoticeJob(g.env, old, new Date('2026-12-02T09:02:00Z')), 'skipped');
  assert.deepEqual(g.inbox(OTHER), []);
});

test('a reassign between the job’s read and its write stops the reminder', async (t) => {
  const f = fixture(t);
  await f.sent();
  await sweepReviewCases(f.env, new Date('2026-12-02T09:00:00Z'));
  const job = f.queue.splice(0)[0].payload;
  const done = f.race('SELECT notification_prefs', `UPDATE review_case_assignments SET ended_at='2026-12-02 09:01:00'; INSERT INTO review_case_assignments(uid,case_id,reviewer_user_id,revision) SELECT lower(hex(randomblob(16))),id,712,1 FROM review_cases`);
  assert.equal(await runReviewNoticeJob(f.env, job, new Date('2026-12-02T09:01:00Z')), 'skipped');
  done();
  assert.equal(f.inbox().length, 1);
});

for (const [what, sql] of [
  ['the reviewer has left', "UPDATE project_members SET status='removed' WHERE user_id=703"],
  ['the reviewer is inactive', 'UPDATE users SET is_active=0 WHERE id=703'],
  ['the project is archived', "UPDATE research_projects SET status='archived', archived_at=datetime('now')"],
  ['the study is unlinked', 'UPDATE research_studies SET venture_project_id=NULL'],
  ['the venture is deleted', "UPDATE projects SET deleted_at='2026-12-01'"],
] as const) {
  test(`no reminder is queued or delivered once ${what}`, async (t) => {
    const f = fixture(t);
    await f.sent();
    await sweepReviewCases(f.env, new Date('2026-12-02T09:00:00Z'));
    const job = f.queue.splice(0)[0].payload;
    f.db.exec(sql);
    assert.equal(await runReviewNoticeJob(f.env, job, new Date('2026-12-02T09:01:00Z')), 'skipped');
    assert.deepEqual((await f.tick('2026-12-02T09:05:00Z')).jobs, []);
    assert.equal(f.inbox().length, 1);
  });
}
test('a decision between the job’s read and its write stops the reminder', async (t) => {
  const f = fixture(t);
  await f.sent();
  await sweepReviewCases(f.env, new Date('2026-12-02T09:00:00Z'));
  const job = f.queue.splice(0)[0].payload;
  const done = f.race('SELECT notification_prefs', `INSERT INTO review_case_decisions(uid,case_id,revision,assignment_id,reviewer_user_id,kind,request_id,request_sha256)
    SELECT lower(hex(randomblob(16))),a.case_id,1,a.id,703,'accept','race-request',r.request_sha256 FROM review_case_assignments a JOIN review_case_revisions r ON r.case_id=a.case_id`);
  assert.equal(await runReviewNoticeJob(f.env, job, new Date('2026-12-02T09:01:00Z')), 'skipped');
  done();
  assert.equal(f.inbox().length, 1);
});

test('someone who turned review notices off reads as off, not failed, and is not tried again', async (t) => {
  const f = fixture(t);
  f.db.exec(`UPDATE users SET notification_prefs='{"review_case":{"in_app":false}}' WHERE id=703`);
  const { uid } = await f.sent();
  assert.deepEqual([(await f.view(uid)).records.delivered.state, f.events('delivery_failed').map((e) => e.detail), f.inbox()], ['off', ['notifications_off'], []]);
  assert.deepEqual((await f.tick('2026-12-01T09:05:00Z')).jobs, []);
});

test('no due time means no reminder, and a later revision is told at once', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent({ due_at: null });
  await f.run('2026-12-02T09:00:00Z', '2026-12-02T12:00:00Z');
  assert.equal(f.inbox().length, 1);
  const c = await f.view(uid);
  assert.deepEqual([c.due_at, c.reminder], [null, { policy: 'none', next_at: null, stopped: null }]);
  await f.sent({ due_at: null });
  assert.deepEqual(f.inbox().map((n: any) => n.title), ['A shortlist is waiting for your review', 'A review changed since you last opened it']);
  // With a due time, the next reminder says it instead.
  await f.sent({ due_at: '2026-12-09T09:00:00Z' });
  assert.equal(f.inbox().length, 2);
  // After a decision the reviewer is told at once either way.
  await f.ok(f.decide(uid, f.back), 201);
  await f.sent({ due_at: '2026-12-09T09:00:00Z' });
  assert.equal(f.inbox().length, 3);
});

test('people in quiet hours do not hold the places of those who are not', async (t) => {
  const f = fixture(t);
  await f.sent();
  settings(f, REVIEWER, { quiet_hours_start: '00:00', quiet_hours_end: '23:59' });
  // 620 older cases for the quiet reviewer, then one for the other.
  f.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i+1 FROM n WHERE i<1620)
      INSERT INTO dd_requests(id,case_id,title) SELECT i,5,'R' FROM n;
    INSERT INTO review_cases(id,uid,kind,project_id,dd_request_id,sender_user_id,correlation_id) SELECT id,lower(hex(randomblob(16))),'diligence',81,id,701,'rc-bulk-'||id FROM dd_requests WHERE id>=1000;
    INSERT INTO review_case_revisions(case_id,revision,title,items_json,items_sha256,due_at,reminder_policy,request_id,request_sha256,sender_user_id)
      SELECT id,1,'R','[]',lower(hex(randomblob(32))),CASE id WHEN 1620 THEN '2026-12-02 12:00:00' ELSE '2026-12-02 11:00:00' END,'daily','bulk-req-'||id,lower(hex(randomblob(32))),701 FROM review_cases WHERE id>=1000;
    INSERT INTO review_case_assignments(uid,case_id,reviewer_user_id,revision,assigned_at) SELECT lower(hex(randomblob(16))),id,CASE id WHEN 1620 THEN 712 ELSE 703 END,1,'2026-11-01 00:00:00' FROM review_cases WHERE id>=1000`);
  const swept = await sweepReviewCases(f.env, new Date('2026-12-02T10:00:00Z'));
  assert.deepEqual([swept.queued, f.queue.map((m) => m.payload.notice_key)], [1, [`reminder:${Date.parse('2026-12-02T12:00:00Z') / 1000}:0`]]);
});
