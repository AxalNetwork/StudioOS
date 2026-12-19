/**
 * #10451 (D10451) — first useful output within 7 days and continued use in days 31–60 after the first payment, by
 * creation-week cohort, as counts only. Real SQLite with every table and index production has
 * (`migratedDatabase`), so each named table and column is proved to exist. Every account, deck, interview and
 * charge here is invented; the cutoff is fixed.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/first_output_cohort_10451.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { firstOutputCohort, foldFirstOutput, OUTPUT_KINDS, msOf } from '../src/services/firstOutputCohort.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(() => removeMigratedDatabases());

const here = dirname(fileURLToPath(import.meta.url));
const CUTOFF = Date.parse('2026-12-15T12:00:00Z');
const DAY = 86_400_000;
const sqlAt = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const isoAt = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Week of Monday 2026-09-07: accounts 7001–7010, all created Tuesday 2026-09-08 10:00 UTC. */
const OLD = '2026-09-07';
const CREATED = Date.parse('2026-09-08T10:00:00Z');
/** Week of Monday 2026-11-02: one payer whose day 60 is after the cutoff. */
const MID = '2026-11-02';
/** Week of Monday 2026-12-07: its 7-day window is still open at the cutoff. */
const NEW = '2026-12-07';

function fixture() {
  const db = migratedDatabase();
  let n = 0;
  const user = (id: number, created: number) => db.prepare('INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)')
    .run(id, `Invented Person ${id}`, `person${id}@example.test`, sqlAt(created));
  const deckExport = (by: number, at: number) => db.prepare(
    "INSERT INTO deck_exports (deck_id, format, content_hash, created_by, created_at) VALUES (1, 'pdf', ?, ?, ?)",
  ).run('a'.repeat(63) + String(n++ % 10), by, sqlAt(at));
  const interview = (by: number, status: string, stoppedAt: number | null, extra: { kind?: string; withdrawn?: boolean } = {}) => db.prepare(
    `INSERT INTO interview_sessions (uid, interview_id, project_id, created_by_user_id, channel, status, stopped_at, kind, consent_withdrawn_at, created_at)
     VALUES (?, 1, 1, ?, 'video', ?, ?, ?, ?, ?)`,
  ).run(`is-${n++}`, by, status, stoppedAt === null ? null : sqlAt(stoppedAt), extra.kind ?? 'interview',
    extra.withdrawn ? sqlAt(CREATED + DAY) : null, sqlAt(CREATED));
  const money = (kind: string, user: number, charge: string, at: number, o: { gross?: number; refund?: number; live?: 0 | 1; state?: string } = {}) => {
    const gross = o.gross ?? 0; const refund = o.refund ?? 0;
    db.prepare(`INSERT INTO financial_events (uid, source, source_event_id, source_event_type, kind, livemode, charge_ref, user_id,
                  currency, gross_cents, refund_cents, net_cents, occurred_at, reconciliation_state)
                VALUES (?, 'stripe', ?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?)`)
      .run(`fe-${n}`, `evt_${n++}`, `${kind}.event`, kind, o.live ?? 1, charge, user, gross, refund, gross - refund, isoAt(at), o.state ?? 'pending');
  };
  db.exec("INSERT INTO financial_event_coverage (source, coverage_starts_at) VALUES ('stripe', '2026-01-01T00:00:00Z')");

  for (let id = 7001; id <= 7010; id += 1) user(id, CREATED);
  const PAY = Date.parse('2026-09-10T09:00:00Z');
  // 7001: an export on day 3 (first output); pays; an export on day 31 after paying (continued use).
  deckExport(7001, CREATED + 2 * DAY);
  money('charge', 7001, 'ch_1', PAY, { gross: 2000 });
  deckExport(7001, PAY + 30.5 * DAY);
  // 7002: an export on day 8 only: too late for the 7-day figure.
  deckExport(7002, CREATED + 7 * DAY + 3_600_000);
  // 7003: an interview saved as a draft, one still recording, a conversation, a withdrawn one; and one stopped on day 2.
  interview(7003, 'draft', null);
  interview(7003, 'paused', CREATED + DAY); // a stray stopped_at on a session that is not stopped: still not an output
  interview(7003, 'recording', null);
  interview(7003, 'stopped', CREATED + DAY, { kind: 'conversation' });
  interview(7003, 'transcribed', CREATED + DAY, { withdrawn: true });
  interview(7003, 'stopped', CREATED + 1.5 * DAY);
  // 7004: pays, never repeats: in the continued-use denominator, not its numerator.
  money('charge', 7004, 'ch_4', PAY, { gross: 2000 });
  // 7005: pays; exports on day 30 and on day 61 after paying, neither in days 31–60.
  money('charge', 7005, 'ch_5', PAY, { gross: 2000 });
  deckExport(7005, PAY + 29.5 * DAY);
  deckExport(7005, PAY + 60.5 * DAY);
  // 7006: complimentary — a 100%-off charge and invoice of 0. Not a payer.
  money('charge', 7006, 'ch_6', PAY, { gross: 0 });
  money('invoice', 7006, 'ch_6', PAY, { gross: 0 });
  // 7007: a first charge refunded in full, then a real one eleven days later. The first payment is the second one,
  // so an export 35 days after the refunded charge is only day 25 after the real one.
  const REFUNDED = Date.parse('2026-09-09T09:00:00Z');
  money('charge', 7007, 'ch_7a', REFUNDED, { gross: 2000 });
  money('refund', 7007, 'ch_7a', REFUNDED + DAY, { refund: 1500 });
  money('refund', 7007, 'ch_7a', REFUNDED + 2 * DAY, { refund: 500 });
  money('charge', 7007, 'ch_7b', REFUNDED + 11 * DAY, { gross: 2000 });
  deckExport(7007, REFUNDED + 35 * DAY);
  // 7008: a test-mode charge only. Not a payer.
  money('charge', 7008, 'ch_8', PAY, { gross: 2000, live: 0 });
  // 7009: a charge refunded in part. Still a payer. 7010: a charge disputed and withdrawn in full, not won. Not a payer.
  money('charge', 7009, 'ch_9', PAY, { gross: 2000 });
  money('refund', 7009, 'ch_9', PAY + DAY, { refund: 500 });
  money('charge', 7010, 'ch_10', PAY, { gross: 2000 });
  money('dispute', 7010, 'ch_10', PAY + DAY, { refund: 2000 });
  // An excluded charge (reconciliation) for 7008 too: still not a payer.
  money('charge', 7008, 'ch_8b', PAY, { gross: 2000, state: 'excluded' });

  // MID: 7011 created 2026-11-03, pays 2026-11-04: day 60 is 2027-01-03, after the cutoff.
  user(7011, Date.parse('2026-11-03T10:00:00Z'));
  money('charge', 7011, 'ch_11', Date.parse('2026-11-04T10:00:00Z'), { gross: 2000 });
  // NEW: 7012 created 2026-12-08, an export the same day: the 7-day window is open at the cutoff.
  user(7012, Date.parse('2026-12-08T10:00:00Z'));
  deckExport(7012, Date.parse('2026-12-08T12:00:00Z'));
  return db;
}

const envOf = (db: any, fail: RegExp | null = null) => {
  const d1 = d1Over(db);
  return {
    DB: {
      prepare(sql: string) {
        if (fail && fail.test(sql)) throw new Error('D1_ERROR: no such table');
        return d1.prepare(sql);
      },
    },
  } as any;
};
const cohort = (read: any, week: string) => {
  assert.equal(read.available, true);
  const c = read.cohorts.find((x: any) => x.week === week);
  assert.ok(c, `no cohort ${week}`);
  return c;
};

test('exported decks: the 7-day figure, payers and continued use for a closed cohort', async () => {
  const read: any = await firstOutputCohort(envOf(fixture()), 'deck_export', CUTOFF);
  const c = cohort(read, OLD);
  assert.equal(c.created, 10);
  assert.equal(c.first_output_7d, 1, 'only 7001 exported within 7 days; 7002 on day 8 does not count');
  assert.equal(c.first_output_window_open, false);
  assert.equal(c.payers, 5, '7001, 7004, 7005, 7007 (after its refunded charge) and 7009; not 7006, 7008 or 7010');
  assert.equal(c.continued_use_31_60, 1, 'only 7001: 7005 exported on days 30 and 61, 7007 only on day 25 after its real payment');
  assert.equal(c.continued_use_window_open, false);
  assert.deepEqual(read.steps, { outputs: { available: true }, payments: { available: true } });
});

test('recorded interviews: a draft, a recording, a conversation and a withdrawn one are not outputs', async () => {
  const read: any = await firstOutputCohort(envOf(fixture()), 'recorded_interview', CUTOFF);
  const c = cohort(read, OLD);
  assert.equal(c.first_output_7d, 1, '7003 stopped an interview on day 2');
  assert.equal(c.continued_use_31_60, 0);
  const db = fixture();
  db.exec("DELETE FROM interview_sessions WHERE kind = 'interview' AND status = 'stopped'");
  const without: any = await firstOutputCohort(envOf(db), 'recorded_interview', CUTOFF);
  assert.equal(cohort(without, OLD).first_output_7d, 0, 'a draft, a recording, a conversation or a withdrawn interview counted');
});

test('an open window is null, not a floor: the 7-day window and day 60 of every payer', async () => {
  const read: any = await firstOutputCohort(envOf(fixture()), 'deck_export', CUTOFF);
  const fresh = cohort(read, NEW);
  assert.equal(fresh.created, 1);
  assert.equal(fresh.first_output_7d, null, '7012 exported on day 1 but the week has not passed day 7');
  assert.equal(fresh.first_output_window_open, true);
  const mid = cohort(read, MID);
  assert.equal(mid.payers, 1);
  assert.equal(mid.continued_use_31_60, null, 'a payer short of day 60 produced a figure');
  assert.equal(mid.continued_use_window_open, true);
  assert.equal(mid.first_output_7d, 0);
  const empty = read.cohorts.find((x: any) => x.created === 0 && x.week < MID);
  assert.deepEqual([empty.payers, empty.continued_use_31_60, empty.continued_use_window_open], [0, 0, false]);
});

test('an unreadable source is a named reason for its own figures, never 0', async () => {
  const noDecks: any = await firstOutputCohort(envOf(fixture(), /deck_exports/), 'deck_export', CUTOFF);
  const a = cohort(noDecks, OLD);
  assert.deepEqual([a.created, a.first_output_7d, a.continued_use_31_60, a.payers], [10, null, null, 5]);
  assert.equal(noDecks.steps.outputs.available, false);
  assert.equal(noDecks.steps.outputs.unreadable, true);
  assert.match(noDecks.steps.outputs.reason, /deck_exports/);
  const noLedger: any = await firstOutputCohort(envOf(fixture(), /financial_events/), 'deck_export', CUTOFF);
  const b = cohort(noLedger, OLD);
  assert.deepEqual([b.first_output_7d, b.payers, b.continued_use_31_60], [1, null, null]);
  assert.match(noLedger.steps.payments.reason, /financial_events/);
  const noAccounts: any = await firstOutputCohort(envOf(fixture(), /FROM users u\s+WHERE/), 'deck_export', CUTOFF);
  assert.equal(noAccounts.available, false);
  assert.equal(noAccounts.unreadable, true);
  assert.ok(!('cohorts' in noAccounts));
});

test('an output kind off the closed list is refused, never read as zero', async () => {
  for (const kind of ['decks', 'interview', '', 'toString', '__proto__', "deck_export' OR 1=1"]) {
    await assert.rejects(firstOutputCohort(envOf(fixture()), kind, CUTOFF), RangeError, `accepted ${JSON.stringify(kind)}`);
  }
  assert.deepEqual(Object.keys(OUTPUT_KINDS).sort(), ['deck_export', 'recorded_interview']);
  assert.ok(Object.isFrozen(OUTPUT_KINDS));
});

test('only week labels, counts, nulls and reasons leave the read', async () => {
  const read: any = await firstOutputCohort(envOf(fixture()), 'deck_export', CUTOFF);
  const json = JSON.stringify(read);
  for (let id = 7001; id <= 7012; id += 1) {
    assert.ok(!json.includes(String(id)), `account id ${id} left the read`);
    assert.ok(!json.includes(`person${id}@example.test`), `an email left the read`);
  }
  assert.doesNotMatch(json, /Invented Person|ch_\d|evt_/);
  for (const c of read.cohorts) {
    assert.deepEqual(Object.keys(c).sort(), ['continued_use_31_60', 'continued_use_window_open', 'created', 'first_output_7d', 'first_output_window_open', 'payers', 'week']);
    for (const [k, v] of Object.entries(c)) {
      if (k === 'week') assert.match(String(v), /^\d{4}-\d{2}-\d{2}$/);
      else assert.ok(v === null || typeof v === 'number' || typeof v === 'boolean', `${k} is ${typeof v}`);
    }
  }
});

test('the day boundaries of the pure fold: day 7 counts, day 8 does not; days 31 and 60 count, 30 and 61 do not', () => {
  const week = '2026-09-07'; const created = Date.parse('2026-09-08T00:00:00Z'); const paid = Date.parse('2026-09-09T00:00:00Z');
  const acct = [{ id: 1, created_at: sqlAt(created) }];
  const run = (outAt: number[], pay = true) => foldFirstOutput([week, '2026-09-14'], acct,
    outAt.map((t) => ({ account_id: 1, at: sqlAt(t) })), pay ? [{ account_id: 1, at: isoAt(paid) }] : [], CUTOFF)[0];
  assert.equal(run([created + 7 * DAY - 1000]).first_output_7d, 1, 'the last second of day 7');
  assert.equal(run([created + 7 * DAY]).first_output_7d, 0, 'the first second of day 8');
  assert.equal(run([paid + 30 * DAY]).continued_use_31_60, 1, 'the first second of day 31');
  assert.equal(run([paid + 60 * DAY - 1000]).continued_use_31_60, 1, 'the last second of day 60');
  assert.equal(run([paid + 30 * DAY - 1000]).continued_use_31_60, 0, 'day 30');
  assert.equal(run([paid + 60 * DAY]).continued_use_31_60, 0, 'day 61');
  const unpaid = run([created + DAY], false);
  assert.deepEqual([unpaid.payers, unpaid.continued_use_31_60], [0, 0], 'an account that never paid is not a payer');
  assert.ok(Number.isNaN(msOf(null)) && msOf('2026-09-08 00:00:00') === created && msOf('2026-09-08T00:00:00Z') === created);
});

test('the read names neither the browser funnel table nor its anonymous id', () => {
  const src = readFileSync(resolve(here, '../src/services/firstOutputCohort.ts'), 'utf8');
  assert.doesNotMatch(src, /funnel_events/);
  assert.doesNotMatch(src, /anon_id/);
});
