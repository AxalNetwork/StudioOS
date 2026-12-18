/**
 * D10429 (#10429) — LP and cohort application decisions as append-only
 * events, written in the same batch as each status write, and the age read
 * that times each application's FIRST decision from them.
 *
 * node:sqlite over the production baseline plus the migrations the Lab's
 * routes read and this issue's migration. Synthetic people and dates only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import admin from '../src/routes/admin.ts';
import cohort from '../src/routes/admin_cohort.ts';
import adminLpApplications from '../src/routes/admin_lp_applications.ts';
import { branchApprovalAges } from '../src/rpc/branchOps.ts';
import { applicationAges, APPROVAL_AGE_NOT_RECORDED, DECISION_WINDOW_DAYS } from '../src/services/approvalAge.ts';
import {
  APPLICATION_DECISION_SINCE, cohortActivationEvent, cohortRollEvent, cohortWithdrawEvents,
} from '../src/services/applicationDecisionEvents.ts';
import { AUTH_ERROR_STATUSES, branchSuspendedBody } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';

const KEY = 'test'.repeat(16);
const MIGRATION = '202612151158_10429_approval_decision_events';
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const baseline = read('../sql/schema_baseline.sql');
globalThis.fetch = async () => new Response('Providers are stubbed', { status: 599 });

const H = 3_600_000;
const stamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

/** Admin 1; founders 2 and 3; LP applicant 4. Cycles 1 and 3 open. Applicants 1 and 2 pending in cycle 1, applied 48h ago. */
function world(opts: { events?: boolean } = {}) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  db.exec(baseline);
  const ms = ['313_lab_host_applications', '315_spinout_application_lifecycle', '316_spinout_application_interviews', '256_branch_local_copies'];
  if (opts.events !== false) ms.push(MIGRATION);
  for (const m of ms) db.exec(read(`../sql/migrations/${m}.sql`));
  for (const [id, role] of [[1, 'admin'], [2, 'founder'], [3, 'founder'], [4, 'investor'], [5, 'founder']] as const) {
    db.prepare('INSERT INTO users(id,role,name,email,is_active) VALUES(?,?,?,?,1)').run(id, role, 'Synthetic', `synthetic${id}@example.test`);
  }
  db.exec(`INSERT INTO cohort_cycles(id,year,month,start_at,end_at,app_status) VALUES
    (1,2035,1,'2035-01-01 05:00:00','2035-02-01 05:00:00','open'),
    (3,2035,3,'2035-03-01 05:00:00','2035-04-01 05:00:00','open')`);
  const applied = stamp(Date.now() - 48 * H); // clock-ok: relative
  for (const [id, user] of [[1, 2], [2, 3]]) {
    db.prepare("INSERT INTO spinout_applications(id,user_id,company_name,idea,created_at) VALUES(?,?,'Synthetic','Synthetic',?)").run(id, user, applied);
    db.prepare('INSERT INTO cohort_applicants(id,application_id,user_id,cohort_cycle_id,created_at) VALUES(?,?,?,1,?)').run(id, id, user, applied);
  }
  db.exec("INSERT INTO cohort_settings(key,value) VALUES('max_cohort_size','5')");
  db.prepare("INSERT INTO lp_applications(id,user_id,investor_type,accredited,status,created_at) VALUES(1,4,'individual',1,'pending',?)")
    .run(stamp(Date.now() - 10 * H)); // clock-ok: relative
  const env: any = { DB: d1Over(db), JWT_SECRET: KEY, ENVIRONMENT: 'test' };
  return { db, env };
}

const app = new Hono<any>();
app.route('/api/admin/lp-applications', adminLpApplications);
app.route('/api/admin/cohort', cohort);
app.route('/api/admin', admin);
app.onError((e: any, c) => {
  const status = AUTH_ERROR_STATUSES[e.message];
  return status === 423 ? c.json(branchSuspendedBody(e), 423) : c.json({ error: status ? e.message : 'Request failed' }, status || 500);
});
async function call(w: any, method: string, path: string, body: unknown) {
  const jwt = await new SignJWT({ user_id: 1, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
  const res = await app.request(path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify(body),
  }, w.env);
  return { status: res.status, body: await res.json() as any };
}
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const err = console.error; const warn = console.warn;
  console.error = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.error = err; console.warn = warn; }
};
const events = (w: any, lane: string) =>
  w.db.prepare('SELECT * FROM application_decision_events WHERE lane = ? ORDER BY id').all(lane) as any[];
const one = (w: any, sql: string, ...a: any[]) => w.db.prepare(sql).get(...a) as any;
const lpReview = (w: any, status: string, note?: string) =>
  quiet(() => call(w, 'PATCH', '/api/admin/lp-applications/1', { status, ...(note ? { review_note: note } : {}) }));
const decide = (w: any, id: number, status: string) =>
  quiet(() => call(w, 'POST', `/api/admin/cohort/applications/${id}/decide`, { status, reason: 'Synthetic reason' }));
const lane = (ages: any[], key: string) => ages.find((l) => l.key === key);

// ---------------------------------------------------------------------------
// The writers
// ---------------------------------------------------------------------------

test('LP: approved then reversed is two events, a note with no change of status adds none, and the age is the first decision', async () => {
  const w = world();
  assert.equal((await lpReview(w, 'approved')).status, 200);
  assert.equal((await lpReview(w, 'approved', 'A note, no new status')).status, 200);
  assert.equal((await lpReview(w, 'declined', 'Reversed on review')).status, 200);
  const ev = events(w, 'lp_applications');
  assert.deepEqual(ev.map((e) => [e.item_id, e.row_id, e.from_status, e.to_status, e.decided_by]),
    [[1, 1, 'pending', 'approved', 'admin:1'], [1, 1, 'approved', 'declined', 'admin:1']]);
  assert.equal(ev[0].requested_at, one(w, 'SELECT created_at FROM lp_applications WHERE id = 1').created_at);

  // The age is the FIRST decision's: request 10h ago, decided now, not the reversal.
  const ages = await applicationAges(w.env, Date.now()); // clock-ok: relative
  const lp = lane(ages, 'lp_applications');
  assert.equal(lp.available, true);
  assert.equal(lp.n, 1);
  assert.ok(Math.abs(lp.hours[0] - 10) <= 0.1, `first decision ~10h after the request, got ${lp.hours[0]}`);
});

test('LP: the age read takes the first event\'s time when a later reversal is a day later', async () => {
  const w = world();
  // A fixed clock five days after the events began, so every stamp is after `since`.
  const now = Date.parse(`${APPLICATION_DECISION_SINCE}T00:00:00Z`) + 5 * 24 * H;
  const ins = w.db.prepare(`INSERT INTO application_decision_events (lane,item_id,row_id,requested_at,from_status,to_status,decided_by,created_at)
    VALUES ('lp_applications', 7, 7, ?, ?, ?, 'admin:1', ?)`);
  ins.run(stamp(now - 30 * H), 'in_review', 'approved', stamp(now - 24 * H)); // first decision: 6h
  ins.run(stamp(now - 30 * H), 'approved', 'declined', stamp(now - 1 * H));    // reversal: would read 29h
  const lp = lane(await applicationAges(w.env, now), 'lp_applications');
  assert.deepEqual(lp.hours, [6]);
  assert.equal(lp.median_hours, 6);
});

test('cohort: declined, decided again, then moved keeps the first decision and the application\'s own request time', async () => {
  const w = world();
  assert.equal((await decide(w, 1, 'rejected')).status, 200);
  assert.equal((await decide(w, 1, 'approved')).status, 200);
  const moved = await quiet(() => call(w, 'POST', '/api/admin/cohort/applications/1/move', { cycle_id: 3, reason: 'Synthetic move' }));
  assert.equal(moved.status, 200, JSON.stringify(moved));
  const ev = events(w, 'cohort_applications');
  assert.deepEqual(ev.map((e) => [e.item_id, e.row_id, e.from_status, e.to_status, e.decided_by]), [
    [1, 1, 'pending', 'rejected', 'admin:1'],
    [1, 1, 'rejected', 'approved', 'admin:1'],
    [1, 1, 'approved', 'rolled_forward', 'admin:1'],
  ]);
  const applied = one(w, 'SELECT created_at FROM spinout_applications WHERE id = 1').created_at;
  assert.ok(ev.every((e) => e.requested_at === applied), 'every move carries the application\'s request time');

  // The moved row is new, with a new created_at; deciding it again keeps the
  // application's request time, so the roll shortens nothing.
  const newRow = one(w, 'SELECT id, created_at FROM cohort_applicants WHERE application_id = 1 AND cohort_cycle_id = 3');
  assert.notEqual(newRow.created_at, applied);
  assert.equal((await decide(w, newRow.id, 'waitlisted')).status, 200);
  const last = events(w, 'cohort_applications').at(-1);
  assert.deepEqual([last.item_id, last.row_id, last.from_status, last.to_status], [1, newRow.id, 'approved', 'waitlisted']);
  assert.equal(last.requested_at, applied);

  const c = lane(await applicationAges(w.env, Date.now()), 'cohort_applications'); // clock-ok: relative
  assert.equal(c.n, 1, 'one application, timed once');
  assert.ok(Math.abs(c.hours[0] - 48) <= 0.1, `48h from the application, not from the moved row; got ${c.hours[0]}`);
});

test('cohort: an admission with no application writes its event from no status, and it is not timed', async () => {
  const w = world();
  const r = await quiet(() => call(w, 'POST', '/api/admin/cohort/applications/admit', { user_id: 5, cycle_id: 3, reason: 'Synthetic admit' }));
  assert.equal(r.status, 201, JSON.stringify(r));
  const ev = events(w, 'cohort_applications');
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].from_status, ev[0].to_status, ev[0].decided_by], [null, 'approved', 'admin:1']);
  const c = lane(await applicationAges(w.env, Date.now()), 'cohort_applications'); // clock-ok: relative
  assert.equal(c.n, 0);
  assert.equal(c.not_timed, 1);
  assert.equal(c.median_hours, null);
});

test('scheduler rolls, activation and withdrawal: each builder writes one event per row its UPDATE moves, in one batch', async () => {
  const w = world();
  const db = w.env.DB;
  // Roll applicant 2 (pending) as the scheduler does.
  await db.batch([
    cohortRollEvent(db, { rowId: 2, actor: 'system' }),
    db.prepare("UPDATE cohort_applicants SET status = 'rolled_forward', decided_by = 'system' WHERE id = ? AND status != 'rolled_forward'").bind(2),
  ]);
  // A second roll of the same row moves nothing and records nothing.
  await db.batch([
    cohortRollEvent(db, { rowId: 2, actor: 'system' }),
    db.prepare("UPDATE cohort_applicants SET status = 'rolled_forward' WHERE id = ? AND status != 'rolled_forward'").bind(2),
  ]);
  // Activate applicant 1 once approved.
  w.db.exec("UPDATE cohort_applicants SET status = 'approved' WHERE id = 1");
  await db.batch([
    cohortActivationEvent(db, { rowId: 1 }),
    db.prepare("UPDATE cohort_applicants SET status = 'activated' WHERE id = ? AND status = 'approved'").bind(1),
  ]);
  // A withdrawal of an application with two waiting rows writes two events.
  w.db.exec(`INSERT INTO spinout_applications(id,user_id,company_name,idea,status) VALUES(9,5,'S','S','withdrawn');
    INSERT INTO cohort_applicants(id,application_id,user_id,cohort_cycle_id,status) VALUES(9,9,5,1,'pending'),(10,9,5,3,'waitlisted')`);
  await db.batch([
    cohortWithdrawEvents(db, { applicationId: 9, actor: 'user:5' }),
    db.prepare("UPDATE cohort_applicants SET status = 'withdrawn' WHERE application_id = ? AND status IN ('pending','waitlisted') AND (SELECT status FROM spinout_applications WHERE id = ?) = 'withdrawn'").bind(9, 9),
  ]);
  assert.deepEqual(events(w, 'cohort_applications').map((e) => [e.row_id, e.from_status, e.to_status, e.decided_by]), [
    [2, 'pending', 'rolled_forward', 'system'],
    [1, 'approved', 'activated', 'system'],
    [9, 'pending', 'withdrawn', 'user:5'],
    [10, 'waitlisted', 'withdrawn', 'user:5'],
  ]);
});

test('every status write on the two lanes sits in a batch with its event builder (checked per writer)', () => {
  const BUILDERS = /lpReviewEvent|cohortEventAfterUpdate|cohortRollEvent|cohortActivationEvent|cohortWithdrawEvents|cohortAdmitEvent/;
  const files = [
    '../src/routes/admin_lp_applications.ts', '../src/services/labDecisions.ts', '../src/services/cohortApplications.ts',
    '../src/routes/spinout_lab.ts', '../src/routes/admin_lab_writes.ts',
  ];
  const writes = /UPDATE lp_applications\s+SET status|UPDATE cohort_applicants SET status|INSERT INTO cohort_applicants \(application_id, user_id, cohort_cycle_id, status, decided_at/g;
  let found = 0;
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(writes)) {
      found += 1;
      const at = m.index!;
      const open = src.lastIndexOf('batch([', at);
      const closeBefore = src.lastIndexOf(']);', at);
      assert.ok(open > closeBefore, `${f}: the write at ${at} is not inside a batch`);
      const close = src.indexOf(']);', at);
      assert.match(src.slice(open, close), BUILDERS, `${f}: the write at ${at} has no event in its batch`);
    }
  }
  // 1 LP review, 1 decide, 2 scheduler rolls, 1 activation, 1 withdrawal, 1 move, 1 admission.
  assert.equal(found, 8);
});

test('the status write and its event are one batch: when the event cannot be written, the status does not change', async () => {
  const w = world();
  w.db.exec("CREATE TRIGGER refuse_event BEFORE INSERT ON application_decision_events BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
  const lp = await lpReview(w, 'approved');
  assert.notEqual(lp.status, 200);
  assert.equal(one(w, 'SELECT status FROM lp_applications WHERE id = 1').status, 'pending');
  const c = await decide(w, 1, 'approved');
  assert.notEqual(c.status, 200);
  assert.equal(one(w, 'SELECT status FROM cohort_applicants WHERE id = 1').status, 'pending');
  assert.equal(one(w, 'SELECT COUNT(*) AS n FROM cohort_cycle_events').n, 0);
});

test('the events cannot be rewritten or deleted', () => {
  const w = world();
  w.db.exec("INSERT INTO application_decision_events (lane,item_id,row_id,to_status,decided_by) VALUES ('lp_applications',1,1,'approved','admin:1')");
  assert.throws(() => w.db.exec("UPDATE application_decision_events SET to_status = 'declined'"), /append-only/);
  assert.throws(() => w.db.exec('DELETE FROM application_decision_events'), /append-only/);
});

// ---------------------------------------------------------------------------
// The age read
// ---------------------------------------------------------------------------

test('hours from the events only: never reviewed_at or decided_at, never a decision before since, never 0 for none', async () => {
  const w = world();
  const now = Date.now(); // clock-ok: relative
  // Decided inside the window by their columns, with no event: not timed.
  w.db.prepare("UPDATE lp_applications SET status = 'approved', reviewed_at = ? WHERE id = 1").run(stamp(now - 2 * H));
  w.db.prepare("UPDATE cohort_applicants SET status = 'approved', decided_at = ? WHERE id = 1").run(stamp(now - 2 * H));
  let ages = await applicationAges(w.env, now);
  for (const key of ['lp_applications', 'cohort_applications']) {
    const l = lane(ages, key);
    assert.equal(l.available, true);
    assert.equal(l.n, 0, `${key}: no event, no figure, whatever the columns say`);
    assert.equal(l.median_hours, null, `${key}: none decided is no figure, never 0`);
    assert.equal(l.since, APPLICATION_DECISION_SINCE);
    assert.match(l.reason, new RegExp(`before ${APPLICATION_DECISION_SINCE} are not recorded`));
  }

  // Decided before the events began, reversed after: the first decision is
  // not recorded, so it is not timed (and is counted as such).
  const ins = w.db.prepare(`INSERT INTO application_decision_events (lane,item_id,row_id,requested_at,from_status,to_status,decided_by,created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'admin:1', ?)`);
  ins.run('lp_applications', 1, 1, stamp(now - 400 * H), 'approved', 'declined', stamp(now - H));
  // An event stamped before `since`, inside the window: not timed.
  const beforeSince = Date.parse(`${APPLICATION_DECISION_SINCE}T00:00:00Z`) - H;
  ins.run('lp_applications', 2, 2, stamp(beforeSince - 5 * H), 'pending', 'approved', stamp(beforeSince));
  // One recorded decision: 5h.
  ins.run('lp_applications', 3, 3, stamp(now - 7 * H), 'pending', 'approved', stamp(now - 2 * H));
  ages = await applicationAges(w.env, Math.max(now, beforeSince + 2 * H));
  const lp = lane(ages, 'lp_applications');
  assert.deepEqual(lp.hours, [5]);
  assert.equal(lp.not_timed, 1);
  assert.equal(lp.window_days, DECISION_WINDOW_DAYS);
});

test('a missing or unreadable event table makes each lane unreadable with its reason, never zero or empty', async () => {
  const w = world({ events: false });
  const ages = await quiet(() => applicationAges(w.env, Date.now())); // clock-ok: relative
  assert.equal(ages.length, 2);
  for (const l of ages) {
    assert.equal(l.available, false);
    assert.equal((l as any).unreadable, true);
    assert.equal(l.median_hours, null);
    assert.match(l.reason, /could not be read/);
  }
});

test('what a branch sends HQ is durations only: no item, person or note', async () => {
  const w = world();
  assert.equal((await lpReview(w, 'declined', 'A private note about the applicant')).status, 200);
  assert.equal((await decide(w, 1, 'approved')).status, 200);
  const answer: any = await branchApprovalAges({ ...w.env, BRANCH_CODE: 'de' } as any);
  assert.equal(answer.applications.length, 2);
  for (const l of answer.applications) {
    assert.deepEqual(Object.keys(l).sort(),
      ['available', 'hours', 'key', 'label', 'median_hours', 'n', 'not_timed', 'reason', 'since', 'truncated', 'window_days']);
    assert.ok(l.hours.every((h: unknown) => typeof h === 'number'));
    assert.equal(l.n, 1);
  }
  const text = JSON.stringify(answer.applications);
  assert.doesNotMatch(text, /private note|Synthetic|synthetic\d@|admin:1/);
  // HQ still says it does not pool these lanes, with the day they began.
  assert.deepEqual(APPROVAL_AGE_NOT_RECORDED.map((q) => [q.key, q.since]),
    [['lp_applications', APPLICATION_DECISION_SINCE], ['cohort_applications', APPLICATION_DECISION_SINCE]]);
});
