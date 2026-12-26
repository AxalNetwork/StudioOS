/**
 * #10615 (D10615 part 3): the stored weekly snapshot, the corrections recorded against it, the follow-up answers and
 * the reviewer's minutes, over the fully migrated schema. Every account, packet and answer is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/accepted_work_records_10615.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { acceptedWork } from '../src/services/acceptedWork.ts';
import { keepAcceptedWork, recordFollowUp } from '../src/services/acceptedWorkRecords.ts';
import { requestSha, type Decision } from '../src/services/researchPackets.ts';
import adminHq from '../src/routes/admin_hq.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(() => removeMigratedDatabases());

const DAY = 86_400_000;
/** Tuesday 2026-11-24 10:00 UTC: the cohort of Monday 2026-11-23. */
const T0 = Date.parse('2026-11-24T10:00:00Z');
const WEEK = '2026-11-23';
/** Monday 14 December, 03:25: the daily step's own minute. */
const RUN = Date.parse('2026-12-14T03:25:00Z');
const MONDAY = Date.parse('2026-12-14T00:00:00Z');
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const digest = 'a'.repeat(64);

function world() {
  const db = migratedDatabase();
  const user = (id: number, role = 'founder') => db.prepare('INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)').run(id, `Invented Person ${id}`, `person${id}@example.test`, role);
  for (const id of [901, 902, 903]) user(id);
  user(904, 'admin');
  const send = (id: number, owner: number, at: number, acceptedAt?: number, minutes: number | null = null) => {
    db.prepare("INSERT INTO research_projects (id, uid, owner_user_id, created_by, title, question) VALUES (?, ?, ?, ?, 'Invented study', 'q')").run(id, `rp-invented-${id}`, owner, owner);
    db.prepare('INSERT INTO research_study_reports (id, uid, project_id, version, part_count, bytes, taken_by) VALUES (?, ?, ?, 1, 1, 1, ?)').run(id, `sr-invented-${id}`, id, owner);
    db.prepare("INSERT INTO research_packets (id, uid, project_id, title, purpose, rubric_json) VALUES (?, ?, ?, 't', 'p', '[]')").run(id, `pk-invented-${id}`, id);
    db.prepare("INSERT INTO research_packet_versions (id, uid, packet_id, version, report_id, title, purpose, rubric_json, rendition_key, rendition_sha256, frozen_at) VALUES (?, ?, ?, 1, ?, 't', 'p', '[]', 'k', ?, ?)")
      .run(id, `pv-invented-${id}`, id, id, digest, sql(at));
    if (acceptedAt) db.prepare("INSERT INTO research_packet_decisions (id, uid, packet_id, version_id, reviewer_user_id, kind, rubric_met_json, request_id, request_sha256, recorded_at, review_minutes) VALUES (?, ?, ?, ?, 904, 'accept', '[]', ?, ?, ?, ?)")
      .run(id, `pd-invented-${id}`, id, id, `rq-invented-${id}`, digest, sql(acceptedAt), minutes);
  };
  send(1, 901, T0, T0 + DAY, 30);
  send(2, 902, T0, T0 + DAY, 10);
  send(3, 903, T0);
  const reopen = (id: number, at: number) => db.prepare("INSERT INTO research_packet_reopenings (packet_id, decision_id, reason, reopened_at) VALUES (?, ?, 'r', ?)").run(id, id, sql(at));
  const answer = (id: number, what: string, at: number) => db.prepare('INSERT INTO hq_account_follow_ups (account_user_id, answer, recorded_by, recorded_at) VALUES (?, ?, 904, ?)').run(id, what, sql(at));
  const env = { DB: d1Over(db) } as never;
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, any>[];
  const ledger = () => rows('hq_accepted_work_corrections').map((c) => [c.measure, c.was_value, c.was_of, c.now_value, c.now_of, c.why]);
  const read = async (cutoff = MONDAY, now = RUN) => { const r = await acceptedWork(env, cutoff, now, [WEEK]); assert.ok(r?.available); return r; };
  return { db, env, send, reopen, answer, rows, ledger, read, run: (now = RUN) => keepAcceptedWork(env, now) };
}

test('the daily step stores Monday once, and the read answers from it', async () => {
  const w = world();
  assert.deepEqual(await w.run(), { stored: 1, corrected: 0, unreadable: 0 });
  assert.deepEqual(await w.run(), { stored: 0, corrected: 0, unreadable: 0 });
  assert.deepEqual(await w.run(RUN + 3 * DAY), { stored: 0, corrected: 0, unreadable: 0 }, 'the same week keeps the same snapshot');
  const [row] = w.rows('hq_accepted_work_snapshots');
  assert.equal(row.cutoff, '2026-12-14');
  assert.doesNotMatch(row.cohorts_json, /90[1-4]|Invented|account_id/);
  const live = await w.read(MONDAY + DAY, RUN + DAY);
  assert.deepEqual([live.snapshot.stored_at, live.snapshot.latest_stored], [null, { id: 'AW1-2026-12-14', cutoff: '2026-12-14' }]);
  const kept = await w.read();
  assert.ok(kept.snapshot.stored_at);
  assert.deepEqual([kept.compared[0].first_acceptance.numerator, kept.compared[0].first_acceptance.denominator], [2, 3]);
  assert.deepEqual([kept.compared[0].review.median_human_min, kept.compared[0].review.human_missing], [20, 0]);
});

test('a step that missed Monday stores it later, as it stood then', async () => {
  const w = world();
  w.reopen(1, MONDAY + DAY);
  assert.equal((await w.run(RUN + 2 * DAY)).stored, 1);
  assert.equal((await w.read()).compared[0].first_acceptance.numerator, 2, 'the snapshot does not know of the reopening');
  assert.deepEqual(w.ledger().map((l) => l[0]), ['Open requests', 'Accepted packets', 'First acceptance'], 'the correction does');
});

test('a reopening is recorded against the earlier snapshot, which keeps its counts; the next change starts from the last one', async () => {
  const w = world();
  await w.run();
  w.reopen(1, MONDAY + DAY);
  assert.deepEqual(await w.run(RUN + 2 * DAY), { stored: 0, corrected: 3, unreadable: 0 });
  assert.deepEqual(w.ledger(), [['Open requests', 1, null, 2, null, 'reopened'], ['Accepted packets', 2, null, 1, null, 'reopened'], ['First acceptance', 2, 3, 1, 3, 'reopened']]);
  assert.equal((await w.run(RUN + 3 * DAY)).corrected, 0, 'one change, one correction');
  w.reopen(2, MONDAY + 3 * DAY);
  await w.run(RUN + 4 * DAY);
  assert.deepEqual(w.ledger().slice(3), [['Open requests', 2, null, 3, null, 'reopened'], ['Accepted packets', 1, null, 0, null, 'reopened'], ['First acceptance', 1, 3, 0, 3, 'reopened']]);
  const read = await w.read(MONDAY, RUN + 4 * DAY);
  assert.equal(read.compared[0].first_acceptance.numerator, 2);
  assert.deepEqual(read.revisions[0], { recorded_on: '2026-12-18', cohort: WEEK, measure: 'First acceptance', snapshot: 'AW1-2026-12-14', cutoff: '2026-12-14',
    was: { value: 1, of: 3 }, now: { value: 0, of: 3 }, why: 'A verdict was reopened after this snapshot.' });
  const before = await acceptedWork(w.env, MONDAY - 7 * DAY, RUN + 4 * DAY, [WEEK]);
  assert.ok(before?.available);
  assert.deepEqual(before.revisions, [], 'an earlier cutoff lists nothing about a later snapshot');
});

test('a reopening that only opens a request again is a correction too: an accept after day 14', async () => {
  // Mutation checked: 'Open requests' left out of `figuresOf` → nothing is recorded and the page says no figure moved.
  const w = world();
  w.db.exec("INSERT INTO users (id, name, email, role) VALUES (905, 'Invented Late', 'l@example.test', 'founder')");
  w.send(5, 905, T0, T0 + 15 * DAY);
  await w.run();
  assert.equal((await w.read()).compared[0].review.open, 1, 'the packet no one decided');
  w.reopen(5, MONDAY + DAY);
  assert.equal((await w.run(RUN + 2 * DAY)).corrected, 1);
  assert.deepEqual(w.ledger(), [['Open requests', 1, null, 2, null, 'reopened']]);
  assert.equal((await w.read(MONDAY, RUN + 2 * DAY)).compared[0].review.open, 1, 'the snapshot keeps its count');
});

test('a step that missed whole weeks stores each Monday it missed, as it stood then', async () => {
  // Mutation checked: only the latest Monday stored → 21 December has no snapshot, for good.
  const w = world();
  await w.run();
  w.reopen(1, MONDAY + 9 * DAY);
  assert.equal((await w.run(RUN + 15 * DAY)).stored, 2);
  assert.deepEqual(w.rows('hq_accepted_work_snapshots').map((s) => s.cutoff), ['2026-12-14', '2026-12-21', '2026-12-28']);
  assert.equal((await w.read(MONDAY + 7 * DAY, RUN + 15 * DAY)).compared[0].accepted_packets, 2, 'the missed one does not know of the reopening');
  assert.equal((await w.run(RUN + 15 * DAY)).stored, 0);
});

test('an account that leaves the cohort moves the review minutes and the rework count too', async () => {
  // Mutation checked: either figure left out of `figuresOf` → its row is missing.
  const w = world();
  await w.run();
  w.db.exec("UPDATE users SET role = 'investor' WHERE id = 901");
  await w.run(RUN + DAY);
  const moved = Object.fromEntries(w.ledger().map(([measure, ...rest]) => [measure, rest]));
  assert.deepEqual(moved['Median human review'], [20, null, 10, null, 'accounts']);
  assert.deepEqual(moved['Reviews with rework'], [0, 2, 0, 1, 'accounts']);
});

test('a step that missed more than the window stores only the Mondays inside it', async () => {
  // Mutation checked: no lower limit → Mondays older than the facts this step reads are stored as empty.
  const w = world();
  await w.run();
  const { stored } = await w.run(RUN + 40 * 7 * DAY);
  assert.equal(stored, 27, 'the latest Monday and the 26 before it');
  assert.equal(w.rows('hq_accepted_work_snapshots')[1].cutoff, '2027-03-22');
});

test('a late follow-up answer is a correction; a changed account says so; one that comes back says that', async () => {
  const w = world();
  w.answer(901, 'yes', T0 + 15 * DAY);
  await w.run();
  w.answer(902, 'no', MONDAY + DAY);
  await w.run(RUN + 2 * DAY);
  assert.deepEqual(w.ledger(), [['Came back, no', 0, 3, 1, 3, 'follow_up']]);
  w.db.exec("UPDATE users SET role = 'investor' WHERE id = 903");
  await w.run(RUN + 3 * DAY);
  assert.deepEqual(w.ledger().slice(1).map((l) => [l[0], l[4], l[5]]), [['Open requests', null, 'accounts'], ['First acceptance', 2, 'accounts'], ['Different packet', 2, 'accounts'], ['Verdict in 7 days', 2, 'accounts'], ['Came back, yes', 2, 'accounts'], ['Came back, no', 2, 'both']]);
  w.db.exec("UPDATE users SET role = 'founder' WHERE id = 903");
  await w.run(RUN + 4 * DAY);
  assert.deepEqual(w.ledger().slice(7).map((l) => [l[0], l[4], l[5]]), [['Open requests', null, 'restored'], ['First acceptance', 3, 'restored'], ['Different packet', 3, 'restored'], ['Verdict in 7 days', 3, 'restored'], ['Came back, yes', 3, 'restored'], ['Came back, no', 3, 'follow_up']]);
});

test('a first answer after the snapshot moves it from nothing recorded, and deleting an account keeps the stored count', async () => {
  const w = world();
  await w.run();
  w.answer(901, 'yes', MONDAY + DAY);
  await w.run(RUN + 2 * DAY);
  assert.deepEqual(w.ledger(), [['Came back, yes', null, null, 1, 3, 'follow_up'], ['Came back, no', null, null, 0, 3, 'follow_up']]);
  w.db.exec('PRAGMA foreign_keys = ON; DELETE FROM research_projects');
  assert.deepEqual((await w.run(RUN + 3 * DAY)).unreadable, 0);
  const read = await w.read(MONDAY, RUN + 3 * DAY);
  assert.deepEqual([read.compared[0].accepted_packets, read.revisions.find((r) => r.measure === 'Accepted packets')?.now.value], [2, 0]);
});

test('a stored snapshot takes no update or delete; one that no longer matches its fingerprint is not shown', async () => {
  const w = world();
  await w.run();
  w.reopen(1, MONDAY + DAY);
  await w.run(RUN + 2 * DAY);
  w.answer(901, 'yes', MONDAY);
  for (const [statement, want] of [
    ["UPDATE hq_accepted_work_snapshots SET cohorts_json = '[]'", /snapshot_stored/], ['DELETE FROM hq_accepted_work_snapshots', /snapshot_stored/],
    ['UPDATE hq_accepted_work_corrections SET now_value = 9', /append_only/], ['DELETE FROM hq_accepted_work_corrections', /append_only/],
    ["UPDATE hq_account_follow_ups SET answer = 'no'", /append_only/], ['UPDATE research_packet_decisions SET review_minutes = 5', /append_only/],
  ] as const) assert.throws(() => w.db.exec(statement), want, statement);
  w.db.exec("DROP TRIGGER hq_accepted_work_snapshots_no_update; UPDATE hq_accepted_work_snapshots SET cohorts_json = '[]'");
  const altered = await acceptedWork(w.env, MONDAY, RUN, []);
  assert.ok(altered && !altered.available);
  assert.match(altered.reason, /no longer matches its fingerprint/);
  assert.equal((await w.run(RUN + 3 * DAY)).unreadable, 1);
});

test('an answer is taken from day 14, for a founder with a request, and the same one is not written twice', async () => {
  const w = world();
  w.send(4, 901, T0 + 13 * DAY); // a newer request does not restart the account
  w.db.exec("INSERT INTO users (id, name, email, role) VALUES (905, 'Invented New', 'n@example.test', 'founder'), (906, 'Invented Idle', 'i@example.test', 'founder')");
  w.send(5, 905, T0 + 1000);
  w.send(6, 904, T0);
  const say = (id: number, a: 'yes' | 'no' | 'unknown') => recordFollowUp(w.env, id, a, 904, T0 + 14 * DAY);
  assert.deepEqual([await say(901, 'unknown'), await say(901, 'yes'), await say(901, 'yes'), await say(901, 'no'), await say(901, 'yes')], ['recorded', 'recorded', 'unchanged', 'recorded', 'recorded']);
  assert.deepEqual([await say(905, 'yes'), await say(906, 'yes'), await say(904, 'yes'), await say(999, 'yes')], ['early', 'missing', 'missing', 'missing']);
  assert.deepEqual(w.rows('hq_account_follow_ups').map((r) => [r.account_user_id, r.answer, r.recorded_by, r.recorded_at]), ['unknown', 'yes', 'no', 'yes'].map((a) => [901, a, 904, '2026-12-08 10:00:00']));
});

/* ---------------------------------------------------------------- the route */

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const app = new Hono();
app.route('/', adminHq);
app.onError((err, c) => {
  const s = ({ Unauthorized: 401, 'Admin required': 403, 'Super admin required': 403 } as Record<string, 401 | 403>)[err.message];
  if (s) return c.json({ detail: err.message }, s);
  throw err;
});

test('only a Super Admin records an answer, and a refusal says what to change', async () => {
  const w = world();
  w.db.exec(`INSERT INTO users (id, name, email, role) VALUES (905, 'Invented Admin', 'a@example.test', 'admin'), (907, 'Invented New', 'n@example.test', 'founder'); DELETE FROM super_admins; INSERT INTO super_admins (user_id) VALUES (904)`);
  w.send(7, 907, Date.parse('2126-01-01T00:00:00Z')); // day 14 is never past
  const post = async (as: number | null, body: unknown) => {
    const token = as === null ? null : await new SignJWT({ user_id: as, role: as === 901 ? 'founder' : 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const r = await app.request('/analytics/follow-ups', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) },
      { JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', DB: d1Over(w.db) } as never);
    return { status: r.status, body: await r.json() as Record<string, any> };
  };
  const good = { account_user_id: 901, answer: 'yes' };
  assert.deepEqual([(await post(null, good)).status, (await post(901, good)).status, (await post(905, good)).status], [401, 403, 403]);
  assert.equal(w.rows('hq_account_follow_ups').length, 0);
  for (const [body, status, code] of [
    [{ ...good, answer: 'maybe' }, 400, 'follow_up_invalid'], [{ ...good, account_user_id: '901' }, 400, 'follow_up_invalid'], [null, 400, 'body_not_object'],
    [{ ...good, account_user_id: 777 }, 404, 'follow_up_account_not_found'], [{ ...good, account_user_id: 907 }, 409, 'follow_up_too_early'],
  ] as const) {
    const r = await post(904, body);
    assert.deepEqual([r.status, r.body.error], [status, code]);
    assert.ok(r.body.message);
  }
  const done = await post(904, good);
  assert.deepEqual([done.status, done.body], [201, { recorded: true, answer: 'yes' }]);
  assert.deepEqual((await post(904, good)).body, { recorded: false, answer: 'yes' });
  const logged = w.db.prepare("SELECT details FROM activity_logs WHERE action = 'hq_account_follow_up_recorded'").all();
  assert.equal(logged.length, 1, 'one record, one audit line');
});

test('a decision with no minutes keeps the digest it had before the field existed', async () => {
  const d: Decision = { version: 1, kind: 'accept', item_key: null, reason: null, next_owner_user_id: null, rubric_met: [0], review_minutes: null };
  const old = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['pk', 1, 'accept', null, null, null, [0]])))).toString('hex');
  assert.equal(await requestSha('pk', d), old);
  assert.notEqual(await requestSha('pk', { ...d, review_minutes: 0 }), old);
});
