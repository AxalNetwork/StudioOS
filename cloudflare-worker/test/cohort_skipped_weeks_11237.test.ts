/**
 * D11237 (#11237): a Lab week whose deadline passed while an earlier week was
 * failed or in grace is decided once that week passes. The real cron tick and
 * the real admin routes run over the fully migrated schema; every value is
 * invented, and a write fails through a trigger, as a failed D1 batch would.
 *
 *   · an admin pass, and a grace that ends after the next deadline, both lead to
 *     a decision, its notice and its reached-week row on the next tick;
 *   · weeks are decided in order, to the first fail, by their own deadlines;
 *   · a decision that throws is run again, whole, at a deadline, at the end of a
 *     grace and in the catch-up;
 *   · an ordinary pass owes nothing, and a founder who left is not decided.
 */
import test, { after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import adminCohort from '../src/routes/admin_cohort.ts';
import { cycleWeekWindows, getCohortGate, runCohortTimingTick } from '../src/services/cohortTiming.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';

after(() => removeMigratedDatabases());

const KEY = 'synthetic-secret-0123456789-abcdef-0123';
const ADMIN = 1, ANA = 2, BEN = 3, CYCLE = 11;
const HOUR = 3_600_000;
const WEEKS = cycleWeekWindows(2026, 11);
const sql = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
/** One minute after week `n`'s deadline. */
const past = (n: number): number => WEEKS[n - 1].deadlineMs + 60_000;
const WORK: Record<number, string[]> = {
  1: ['project_created', 'customer_interview_logged_1', 'customer_interview_logged_2', 'customer_interview_logged_3'],
  2: ['okrs_created', 'brand_basics_filled', 'pitch_deck_drafted'],
  3: ['scoring_run_completed', 'cofounder_request_sent'],
};

const app = new Hono<any>();
app.route('/api/admin/cohort', adminCohort);

function world(t: TestContext) {
  const db = migratedDatabase();
  const env = { DB: d1Over(db), JWT_SECRET: KEY, ENVIRONMENT: 'test' } as any;
  for (const [id, role] of [[ADMIN, 'admin'], [ANA, 'founder'], [BEN, 'founder']] as const) {
    db.prepare(`INSERT INTO users (id, role, name, email, is_active, spinout_lab_active, spinout_lab_week)
                VALUES (?, ?, 'Synthetic', ?, 1, ?, 1)`).run(id, role, `synthetic${id}@example.test`, role === 'founder' ? 1 : 0);
  }
  db.prepare(`INSERT INTO cohort_cycles (id, year, month, start_at, end_at, status) VALUES (?, 2026, 11, ?, ?, 'active')`)
    .run(CYCLE, sql(WEEKS[0].unlockMs), sql(WEEKS[3].deadlineMs));
  for (const w of WEEKS) {
    db.prepare('INSERT INTO week_windows (cohort_cycle_id, week_number, unlock_at, deadline_at) VALUES (?, ?, ?, ?)')
      .run(CYCLE, w.week, sql(w.unlockMs), sql(w.deadlineMs));
  }
  for (const id of [ANA, BEN]) {
    db.prepare(`INSERT INTO spinout_lab_enrollments (user_id, kind, cohort_cycle_id, cycle_source, started_at) VALUES (?, 'cohort', ?, 'assigned', ?)`)
      .run(id, CYCLE, sql(WEEKS[0].unlockMs));
  }
  t.mock.timers.enable({ apis: ['Date'], now: WEEKS[0].unlockMs });
  t.mock.method(globalThis, 'fetch', async () => new Response('Providers are stubbed', { status: 599 }));
  t.mock.method(console, 'error', () => {});
  const one = (q: string, ...b: any[]) => db.prepare(q).get(...b) as any;
  return {
    db, env,
    tick: async (ms: number) => { t.mock.timers.setTime(ms); await runCohortTimingTick(env, new Date(ms)); },
    work: (week: number, atMs: number, user = ANA) => {
      for (const k of WORK[week]) {
        db.prepare('INSERT INTO spinout_lab_milestones (user_id, week, milestone_key, completed_at) VALUES (?, ?, ?, ?)').run(user, week, k, sql(atMs));
      }
    },
    admin: async (path: string, body: object, atMs: number) => {
      t.mock.timers.setTime(atMs);
      const jwt = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
      const res = await app.request(`/api/admin/cohort/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
        body: JSON.stringify({ user_id: ANA, cycle_id: CYCLE, reason: 'Synthetic review', ...body }),
      }, env);
      assert.equal(res.status, 200, await res.clone().text());
    },
    /** `1:failed 2:passed` — the founder's decided weeks. */
    weeks: (user = ANA) => (db.prepare('SELECT week_number, status FROM company_week_status WHERE user_id = ? ORDER BY week_number').all(user) as any[])
      .map((r) => `${r.week_number}:${r.status}`).join(' '),
    reached: (week: number) => one('SELECT COUNT(*) AS n FROM spinout_week_reached WHERE user_id = ? AND week_number = ?', ANA, week).n,
    notices: (week: number) => one(`SELECT COUNT(*) AS n FROM notifications_inbox WHERE user_id = ? AND type IN ('cohort_week_passed', 'cohort_week_failed') AND title LIKE ?`, ANA, `Week ${week} %`).n,
    logged: (week: number) => (db.prepare(`SELECT from_status, to_status FROM stage_transition_log WHERE user_id = ? AND week_number = ? AND triggered_by = 'scheduler' ORDER BY id`).all(ANA, week) as any[])
      .map((r) => `${r.from_status}>${r.to_status}`).join(' '),
    openJobs: () => one(`SELECT COUNT(*) AS n FROM scheduled_jobs_audit WHERE status = 'started'`).n,
    labWeek: () => one('SELECT spinout_lab_week AS n FROM users WHERE id = ?', ANA).n,
    /** Every scheduler decision fails until `mend`: the audit line is refused, so the batch is. */
    breakDecisions: (user = ANA) => db.exec(`CREATE TRIGGER broken BEFORE INSERT ON stage_transition_log WHEN NEW.user_id = ${user} AND NEW.triggered_by = 'scheduler' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`),
    mend: () => db.exec('DROP TRIGGER broken'),
  };
}

test('an admin pass after the next deadline: the next tick decides the skipped week, with its notice and reached row', async (t) => {
  const w = world(t);
  await w.tick(past(1));
  await w.tick(past(2));
  assert.equal(w.weeks(), '1:failed', 'week 2 is not decided while week 1 is failed');

  await w.admin('override', { week: 1, decision: 'pass' }, past(2) + HOUR);
  assert.equal((await getCohortGate(w.env, ANA))!.max_week, 3, 'an undecided week holds nobody back: why it must be decided');
  await w.tick(past(2) + HOUR + 60_000);

  assert.equal(w.weeks(), '1:passed 2:failed');
  assert.equal(w.notices(2), 1);
  assert.equal(w.reached(2), 1);
  assert.equal(w.logged(2), 'pending>failed');
  const gate = (await getCohortGate(w.env, ANA))!;
  assert.deepEqual([gate.max_week, gate.frozen, gate.frozen_week], [2, true, 2]);
  assert.equal(w.weeks(BEN), '1:failed', 'another founder is untouched');

  await w.tick(past(2) + 2 * HOUR);
  assert.equal(w.notices(2), 1, 'decided once');
  assert.equal(w.openJobs(), 0);
});

test('skipped weeks are decided in order by their own deadlines, and the first fail stops it', async (t) => {
  const w = world(t);
  w.work(2, WEEKS[1].deadlineMs);          // on time, to the second
  w.work(3, WEEKS[2].deadlineMs + 1_000);  // one second late
  for (const n of [1, 2, 3, 4]) await w.tick(past(n));
  assert.equal(w.weeks(), '1:failed');

  await w.admin('override', { week: 1, decision: 'pass' }, past(4) + HOUR);
  await w.tick(past(4) + HOUR + 60_000);
  assert.equal(w.weeks(), '1:passed 2:passed 3:failed', 'week 4 waits for week 3');
  assert.equal(w.labWeek(), 3);

  await w.admin('override', { week: 3, decision: 'pass' }, past(4) + 2 * HOUR);
  await w.tick(past(4) + 2 * HOUR + 60_000);
  assert.equal(w.weeks(), '1:passed 2:passed 3:passed 4:failed', 'a closed cycle is caught up too');
  await w.tick(past(4) + 3 * HOUR);
  assert.equal(w.openJobs(), 0);
});

test('a grace that ends after the next deadline leads to that week in the same tick', async (t) => {
  const w = world(t);
  await w.tick(past(1));
  await w.admin('grace', { week: 1, hours: 168 }, past(1) + HOUR);
  const ends = past(1) + 169 * HOUR;
  w.work(1, ends - HOUR);
  w.work(2, WEEKS[1].deadlineMs - HOUR);
  await w.tick(past(2));
  assert.equal(w.weeks(), '1:grace');

  await w.tick(ends + 60_000);
  assert.equal(w.weeks(), '1:passed 2:passed');
  assert.equal(w.logged(1), 'pending>failed grace>passed');
  assert.deepEqual([w.notices(2), w.reached(2), w.labWeek()], [1, 1, 3]);
});

test('a grace decision that throws stays in grace, writes nothing, and is run again whole', async (t) => {
  const w = world(t);
  await w.tick(past(1));
  await w.admin('grace', { week: 1, hours: 24 }, past(1) + HOUR);
  const ends = past(1) + 25 * HOUR;
  w.work(1, ends - HOUR);
  const snapshots = () => (w.db.prepare('SELECT COUNT(*) AS n FROM deliverable_snapshots WHERE user_id = ?').get(ANA) as any).n;
  const before = snapshots();
  w.breakDecisions();
  await w.tick(ends + 60_000);
  assert.equal(w.weeks(), '1:grace');
  assert.deepEqual([snapshots(), w.labWeek()], [before, 1], 'nothing of a failed decision is kept');

  w.mend();
  await w.tick(ends + 120_000);
  assert.equal(w.weeks(), '1:passed');
  assert.deepEqual([snapshots(), w.labWeek(), w.openJobs()], [before + 4, 2, 0]);
});

test('a deadline decision that throws for one founder is caught up; the others are decided on time', async (t) => {
  const w = world(t);
  w.work(1, WEEKS[0].deadlineMs - HOUR);
  w.breakDecisions();
  await w.tick(past(1));
  assert.equal(w.weeks(), '');
  assert.equal(w.weeks(BEN), '1:failed');
  await w.tick(past(1) + 60_000);
  assert.equal(w.openJobs(), 1, 'a catch-up that throws stays open');

  w.mend();
  await w.tick(past(1) + 120_000);
  assert.equal(w.weeks(), '1:passed');
  assert.deepEqual([w.notices(1), w.openJobs()], [1, 0]);
});

test('only the founder whose week passed is caught up', async (t) => {
  const w = world(t);
  await w.tick(past(1));
  await w.tick(past(2));
  w.db.prepare(`DELETE FROM company_week_status WHERE user_id = ?`).run(ANA);  // undecided, and no job asks for it
  await w.admin('override', { user_id: BEN, week: 1, decision: 'pass' }, past(2) + HOUR);
  await w.tick(past(2) + 2 * HOUR);
  assert.equal(w.weeks(BEN), '1:passed 2:failed');
  assert.equal(w.weeks(ANA), '');
});

test('an ordinary pass owes no catch-up, and never moves a founder back', async (t) => {
  const w = world(t);
  w.work(1, WEEKS[0].deadlineMs - HOUR);
  w.db.prepare('UPDATE users SET spinout_lab_week = 3 WHERE id = ?').run(ANA);
  await w.tick(past(1));
  assert.equal(w.labWeek(), 3);
  await w.admin('override', { week: 1, decision: 'pass' }, past(1) + HOUR);
  assert.equal(w.weeks(), '1:passed');
  assert.equal((w.db.prepare(`SELECT COUNT(*) AS n FROM scheduled_jobs_audit WHERE job_type = 'week_catch_up'`).get() as any).n, 0);
});

test('a week passed a second time is caught up again', async (t) => {
  const w = world(t);
  w.work(2, WEEKS[1].deadlineMs - HOUR);
  await w.tick(past(1));
  await w.tick(past(2));
  await w.admin('override', { week: 1, decision: 'pass' }, past(2) + HOUR);
  await w.tick(past(2) + 2 * HOUR);
  assert.equal(w.weeks(), '1:passed 2:passed');
  await w.admin('override', { week: 1, decision: 'fail' }, past(2) + 3 * HOUR);
  await w.tick(past(3));
  await w.admin('override', { week: 1, decision: 'pass' }, past(3) + HOUR);
  await w.tick(past(3) + 2 * HOUR);
  assert.equal(w.weeks(), '1:passed 2:passed 3:failed');
});

test('a grace that ends behind a failed week waits, then counts work done in the grace', async (t) => {
  const w = world(t);
  await w.tick(past(1));
  await w.admin('grace', { week: 2, hours: 168 }, past(1) + 24 * HOUR);
  const ends = past(1) + 192 * HOUR;
  w.work(2, ends - HOUR);  // after week 2's deadline, inside the grace
  await w.tick(ends + 60_000);
  assert.equal(w.weeks(), '1:failed 2:grace');
  await w.admin('override', { week: 1, decision: 'pass' }, ends + HOUR);
  await w.tick(ends + 2 * HOUR);
  assert.equal(w.weeks(), '1:passed 2:passed');
});

test('a founder who has left the cycle is not decided in it, and the job closes', async (t) => {
  const w = world(t);
  await w.tick(past(1));
  await w.tick(past(2));
  await w.admin('override', { week: 1, decision: 'pass' }, past(2) + HOUR);
  w.db.prepare('UPDATE users SET spinout_lab_active = 0 WHERE id = ?').run(ANA);
  await w.tick(past(2) + 2 * HOUR);
  assert.equal(w.weeks(), '1:passed');
  assert.deepEqual([w.notices(2), w.openJobs()], [0, 0]);
});
