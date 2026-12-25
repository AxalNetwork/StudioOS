/**
 * #10615 (D10615): accepted work, counted from dated verdicts. Every table and index production has is built
 * (`migratedDatabase`), so each named column is proved to exist. Every account, packet and verdict here is invented;
 * the cutoffs are fixed.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/accepted_work_10615.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { acceptedWork, continuationOf, foldAcceptedWork, medianOf, parseCutoff } from '../src/services/acceptedWork.ts';
import type { PacketFact } from '../src/services/researchPackets.ts';
import adminHq from '../src/routes/admin_hq.ts';
import { accepted } from '../../frontend/test/_acceptedWork_10615.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(() => removeMigratedDatabases());

const DAY = 86_400_000;
/** Tuesday 2026-11-24 10:00 UTC: the cohort of Monday 2026-11-23. */
const T0 = Date.parse('2026-11-24T10:00:00Z');
const WEEK = '2026-11-23';
const CUTOFF = Date.parse('2026-12-15T00:00:00Z');
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

let packet = 0;
type Said = [kind: 'accept' | 'return' | 'decline', at: number, reopened?: number];
/** One packet: each version is [frozen at, its verdicts], in days from T0. */
function sent(account: number, versions: [number, ...Said[]][], role = 'founder'): PacketFact[] {
  packet += 1;
  return versions.flatMap(([frozen, ...said], i) => {
    const base = { packet_id: packet, account_id: account, account_role: role, version: i + 1, frozen_at: sql(T0 + frozen * DAY) };
    if (!said.length) return [{ ...base, decision_kind: null, decided_at: null, reopened_at: null, review_minutes: null }];
    return said.map(([kind, at, reopened]) => ({ ...base, decision_kind: kind, decided_at: sql(T0 + at * DAY), reopened_at: reopened === undefined ? null : sql(T0 + reopened * DAY), review_minutes: null }));
  });
}
const only = (facts: PacketFact[], cutoff = CUTOFF, known = cutoff) => {
  const all = foldAcceptedWork(facts, cutoff, known);
  assert.equal(all.length, 1);
  return all[0];
};
const second = 1 / 86_400;

test('seven completed of seven mature requests, and four accepting of eight mature accounts, each on its own', () => {
  const requests = only([1, 2, 3, 4, 5, 6, 7].flatMap((id) => sent(id, [[0, [id % 2 ? 'return' : 'decline', 3]]])));
  assert.deepEqual([requests.verdict.completed, requests.verdict.mature_requests], [7, 7]);
  assert.equal(requests.first_acceptance.numerator, 0, 'a verdict that is not an accept is not an acceptance');
  const accounts = only([1, 2, 3, 4, 5, 6, 7, 8].flatMap((id) => sent(id, [[0, ...(id <= 4 ? [['accept', 2] as Said] : [])]])));
  assert.deepEqual([accounts.first_acceptance.numerator, accounts.first_acceptance.denominator], [4, 8]);
});

test('each window takes its first second and stops before its last day', () => {
  const at = (when: number) => only(sent(1, [[0, ['accept', when]]]));
  assert.equal(at(0).first_acceptance.numerator, 1);
  assert.equal(at(7 - second).first_acceptance.numerator, 1);
  assert.equal(at(7).first_acceptance.numerator, 0);
  assert.equal(at(7).verdict.completed, 0);
  const again = (when: number) => only([...sent(1, [[0, ['accept', 1]]]), ...sent(1, [[5, ['accept', when]]])]).different_packet.numerator;
  assert.deepEqual([again(7 - second), again(7), again(14 - second), again(14)], [0, 1, 1, 0]);
  assert.equal(only(sent(1, [[0, ['accept', 14]]])).accepted_packets, 0);
});

test('a packet sent again counts once, and accepting it again is not a different packet', () => {
  const c = only(sent(1, [[0, ['return', 1]], [2, ['accept', 3, 4], ['accept', 8]], [9, ['accept', 10]]]), CUTOFF, T0 + 3.5 * DAY);
  assert.deepEqual([c.accepted_packets, c.resubmissions_collapsed], [1, 1]);
  assert.equal(c.first_acceptance.numerator, 1);
  assert.equal(c.different_packet.numerator, 0);
  assert.deepEqual([c.verdict.completed, c.verdict.mature_requests], [1, 1]);
});

test('a second accept with none in the first week is not a return', () => {
  assert.equal(only(sent(1, [[0, ['accept', 8]]])).different_packet.numerator, 0);
});

test('an account that has not reached a window is left out of it, and the date it will is given', () => {
  const early = only([...sent(1, [[0, ['accept', 1]]]), ...sent(2, [[3]])], T0 + 8 * DAY);
  assert.deepEqual([early.first_acceptance.numerator, early.first_acceptance.denominator, early.first_acceptance.immature], [1, 1, 1]);
  assert.equal(early.first_acceptance.first_mature_on, '2026-12-05', 'day 7 ends 4 December at 10:00, so the next midnight counts it');
  assert.deepEqual([early.different_packet.denominator, early.different_packet.immature], [0, 2]);
  assert.deepEqual([early.verdict.mature_requests, early.verdict.immature], [1, 1]);
  assert.equal(early.window_open, true);
  const edge = only(sent(1, [[0]]), T0 + 7 * DAY);
  assert.equal(edge.first_acceptance.denominator, 1, 'a window that ends at the cutoff has ended');
  assert.equal(only(sent(1, [[0]]), T0 + 7 * DAY - 1000).first_acceptance.denominator, 0);
});

test('staff and accounts that are not founders are excluded with their reason, and what no record holds is null', () => {
  const c = only([...sent(1, [[0, ['accept', 1]]]), ...sent(2, [[0, ['accept', 1]]], 'admin'), ...sent(3, [[0, ['accept', 1]]], 'investor')]);
  assert.deepEqual([c.accounts, c.excluded, c.accepted_packets, c.first_acceptance.denominator], [1, 2, 1, 1]);
  assert.deepEqual(c.exclusions.map((e) => [e.reason, e.count]), [['staff', 1], ['not_founder', 1], ['withdrew', null], ['institutional', null]]);
});

test('review effort: open requests and rework are counted, minutes nobody recorded stay null', () => {
  const c = only([...sent(1, [[0, ['return', 1]], [2]]), ...sent(2, [[0, ['accept', 1]]]), ...sent(3, [[0]]), ...sent(4, [[0, ['accept', 1, 2]]])]);
  assert.deepEqual([c.review.open, c.review.reviews, c.review.rework], [3, 3, 1]);
  assert.deepEqual([c.review.median_human_min, c.review.human_missing, c.review.median_machine_min], [null, 3, null]);
});

test('a median by hand: one missing observation is counted as missing, never as zero', () => {
  assert.deepEqual(medianOf([34, null, 10, 50]), { median: 34, missing: 1 });
  assert.deepEqual(medianOf([10, 20, null]), { median: 15, missing: 1 });
  assert.deepEqual(medianOf([0, 0, 9]), { median: 0, missing: 0 });
  assert.deepEqual(medianOf([null, null]), { median: null, missing: 2 });
});

test('continuation shows all three counts and withholds the rate until every answer is in', () => {
  const closes = '2027-01-12T00:00:00.000Z';
  const open = continuationOf({ asked: 8, yes: 3, no: 1, window_closes_utc: closes });
  assert.ok(open.recorded);
  assert.deepEqual([open.yes, open.no, open.unknown, open.answered, open.rate], [3, 1, 4, 4, null]);
  const full = continuationOf({ asked: 5, yes: 3, no: 2, window_closes_utc: closes });
  assert.ok(full.recorded);
  assert.deepEqual([full.unknown, full.rate], [0, { numerator: 3, denominator: 5 }]);
  const none = continuationOf({ asked: 0, yes: 0, no: 0, window_closes_utc: closes });
  assert.ok(none.recorded);
  assert.equal(none.rate, null);
  assert.deepEqual(continuationOf(null).recorded, false);
});

test('a verdict reopened later is not known to the earlier cutoff', () => {
  const facts = [...sent(1, [[0, ['accept', 2, 10]]]), ...sent(2, [[0, ['accept', 2]]])];
  assert.equal(only(facts, Date.parse('2026-12-04T00:00:00Z')).first_acceptance.numerator, 2, 'the earlier cutoff still counts it');
  assert.equal(only(facts).first_acceptance.numerator, 1);
});

test('review minutes: the median is per packet over all its verdicts, and one blank leaves the packet out', () => {
  const timed = (facts: PacketFact[], ...minutes: (number | null)[]) => facts.map((f, i) => ({ ...f, review_minutes: minutes[i] ?? null }));
  const c = only([
    ...timed(sent(1, [[0, ['return', 1]], [2, ['accept', 3]]]), 20, 14), // 34
    ...timed(sent(2, [[0, ['accept', 1]]]), 10),
    ...timed(sent(3, [[0, ['decline', 1]]]), 50),
    ...timed(sent(4, [[0, ['return', 1]], [2, ['accept', 3]]]), 90, null),
    ...timed(sent(5, [[0, ['accept', 1]]]), 0), // a written zero is a zero
    ...sent(6, [[0]]),
  ]);
  assert.deepEqual([c.review.reviews, c.review.human_missing, c.review.median_human_min, c.review.median_machine_min], [5, 1, 22, null]);
});

test('continuation: only accounts past day 14, the newest answer known at the time, and everyone else unknown', () => {
  const facts = [1, 2, 3].flatMap((id) => sent(id, [[0, ['accept', 1]]])).concat(sent(4, [[5]]));
  const said = (account_id: number, answer: 'yes' | 'no' | 'unknown', at: number) => ({ account_id, answer, recorded_at: sql(T0 + at * DAY) });
  const at = (days: number, answers: ReturnType<typeof said>[], known?: number) => foldAcceptedWork(facts, T0 + days * DAY, T0 + (known ?? days) * DAY, answers)[0].continuation;
  const answers = [said(1, 'no', 15), said(1, 'yes', 16), said(2, 'no', 17), said(4, 'yes', 6)];
  const c = at(18, answers);
  assert.ok(c.recorded);
  assert.deepEqual([c.asked, c.yes, c.no, c.unknown, c.rate], [3, 1, 1, 1, null]);
  assert.equal(c.window_closes_utc, '2027-01-06T00:00:00.000Z', 'day 42 ends at 10:00 on 5 January');
  const early = at(15.5, answers);
  assert.ok(early.recorded);
  assert.deepEqual([early.yes, early.no], [0, 1]);
  const late = at(15.5, answers, 18);
  assert.ok(late.recorded);
  assert.deepEqual([late.yes, late.no], [1, 1], 'counted again with what was recorded later');
  assert.equal(at(18, [said(2, 'unknown', 15)]).recorded, true, 'asked with no answer yet is a record');
  const none = at(18, []);
  assert.ok(!none.recorded);
  assert.match(none.reason, /No follow-up answer is recorded/);
  const young = at(13, answers);
  assert.ok(!young.recorded);
  assert.match(young.reason, /has reached day 14/);
  assert.equal(at(14, [said(1, 'yes', 13)]).recorded, true, 'day 14 ends at the cutoff');
});

test('the cutoff is a real UTC day, today or earlier', () => {
  const now = Date.parse('2026-12-15T09:30:00Z');
  assert.equal(parseCutoff(undefined, now), CUTOFF);
  assert.equal(parseCutoff('2026-12-15', now), CUTOFF);
  for (const bad of ['2026-12-16', '2026-02-30', '2026-12-15T00:00:00Z', 'yesterday', '2026-1-1']) assert.equal(parseCutoff(bad, now), null, bad);
});

/* ---------------------------------------------------------------- over the real tables */

function seeded() {
  const db = migratedDatabase();
  const user = (id: number, role = 'founder') => db.prepare('INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)').run(id, `Invented Person ${id}`, `person${id}@example.test`, role);
  for (const id of [901, 902, 903]) user(id);
  user(904, 'admin');
  const digest = 'a'.repeat(64);
  const send = (id: number, owner: number, at: number, verdict?: [string, number], reopened?: number) => {
    db.prepare("INSERT INTO research_projects (id, uid, owner_user_id, created_by, title, question) VALUES (?, ?, ?, ?, 'Invented study', 'SECRET QUESTION')").run(id, `rp-invented-${id}`, owner, owner);
    db.prepare('INSERT INTO research_study_reports (id, uid, project_id, version, part_count, bytes, taken_by) VALUES (?, ?, ?, 1, 1, 1, ?)').run(id, `sr-invented-${id}`, id, owner);
    db.prepare("INSERT INTO research_packets (id, uid, project_id, title, purpose, rubric_json) VALUES (?, ?, ?, 'SECRET TITLE', 'p', '[]')").run(id, `pk-invented-${id}`, id);
    db.prepare("INSERT INTO research_packet_versions (id, uid, packet_id, version, report_id, title, purpose, rubric_json, rendition_key, rendition_sha256, work_minutes, frozen_at) VALUES (?, ?, ?, 1, ?, 'SECRET TITLE', 'p', '[]', 'k', ?, 55, ?)")
      .run(id, `pv-invented-${id}`, id, id, digest, sql(at));
    if (!verdict) return;
    db.prepare("INSERT INTO research_packet_decisions (id, uid, packet_id, version_id, reviewer_user_id, kind, reason, rubric_met_json, request_id, request_sha256, recorded_at) VALUES (?, ?, ?, ?, 904, ?, 'SECRET REASON', '[]', ?, ?, ?)")
      .run(id, `pd-invented-${id}`, id, id, verdict[0], `rq-invented-${id}`, digest, sql(verdict[1]));
    if (reopened) db.prepare("INSERT INTO research_packet_reopenings (packet_id, decision_id, reason, reopened_at) VALUES (?, ?, 'SECRET REASON', ?)").run(id, id, sql(reopened));
  };
  send(1, 901, T0, ['accept', T0 + DAY]);
  send(2, 901, T0 + 6 * DAY, ['accept', T0 + 8 * DAY]);
  send(3, 902, T0, ['accept', T0 + DAY], T0 + 10 * DAY);
  send(4, 903, T0 + 14 * DAY);
  send(5, 904, T0, ['accept', T0 + DAY]);
  // 906 first asked 40 weeks ago: outside the listed cohorts, and a new packet does not make it a new account.
  user(906);
  send(6, 906, T0 - 280 * DAY);
  send(7, 906, T0 + DAY, ['accept', T0 + 2 * DAY]);
  return { db, env: { DB: d1Over(db) } as never };
}

test('the read over the migrated tables: counts, the default pair, the revision, and nothing that names anyone', async () => {
  const { env } = seeded();
  const read = await acceptedWork(env, CUTOFF, CUTOFF + 9 * 3_600_000, []);
  assert.ok(read?.available);
  assert.equal(read.snapshot.id, 'AW1-2026-12-15');
  assert.equal(read.snapshot.stale, false);
  assert.deepEqual(read.cohorts.map((c) => [c.id, c.accounts]), [['2026-12-07', 1], [WEEK, 2]]);
  const [newer, older] = read.compared;
  assert.deepEqual([newer.first_acceptance.denominator, newer.first_acceptance.immature], [0, 1]);
  assert.deepEqual([older.accepted_packets, older.first_acceptance.numerator, older.first_acceptance.denominator, older.different_packet.numerator, older.excluded], [2, 1, 2, 1, 1]);
  assert.deepEqual([read.revisions, read.snapshot.stored_at, read.snapshot.latest_stored], [[], null, null], 'nothing is stored until the daily step runs');
  assert.equal(read.purchases.recorded, false);
  assert.equal(older.review.median_human_min, null, 'the sender\'s 55 minutes are not the reviewer\'s');
  assert.doesNotMatch(JSON.stringify(read), /SECRET|Invented|example\.test|90[1-4]|invented/);
});

test('an older cutoff is marked stale and answers from what was known then', async () => {
  const { env } = seeded();
  const read = await acceptedWork(env, Date.parse('2026-12-04T00:00:00Z'), CUTOFF, []);
  assert.ok(read?.available);
  assert.deepEqual([read.snapshot.stale, read.snapshot.latest.cutoff, read.revisions.length], [true, '2026-12-15', 0]);
  assert.equal(read.compared[0].first_acceptance.numerator, 2);
});

test('a store that cannot be read is unreadable, never a zero; an empty one lists no cohort', async () => {
  const { db, env } = seeded();
  db.exec('DELETE FROM research_projects');
  const empty = await acceptedWork(env, CUTOFF, CUTOFF, []);
  assert.ok(empty?.available);
  assert.deepEqual([empty.cohorts, empty.compared], [[], []]);
  db.exec('DROP TABLE research_packet_reopenings');
  const failed = await acceptedWork(env, CUTOFF, CUTOFF, []);
  assert.deepEqual([failed?.available, 'compared' in failed!], [false, false]);
});

/** Every path in a value, with arrays read through their first item. */
const shape = (v: unknown, at = ''): string[] => (v === null || typeof v !== 'object' ? [at]
  : Array.isArray(v) ? (v.length ? shape(v[0], `${at}[]`) : [`${at}[]`])
    : Object.entries(v).flatMap(([k, x]) => shape(x, `${at}.${k}`)));

test('the read the page tests render has exactly the shape this one answers', async () => {
  const { db, env } = seeded();
  db.exec(`UPDATE users SET role = 'founder' WHERE id = 904; INSERT INTO hq_accepted_work_snapshots (id, cutoff, rules_version, cohorts_json, sha256) VALUES (1, '2026-12-07', 1, '[]', '${'a'.repeat(64)}');
    INSERT INTO hq_accepted_work_corrections (snapshot_id, cohort, measure, was_value, was_of, now_value, now_of, why, recorded_on) VALUES (1, '${WEEK}', 'First acceptance', 5, 8, 4, 8, 'reopened', '2026-12-10')`);
  assert.deepEqual(shape(accepted()).sort(), shape(await acceptedWork(env, CUTOFF, CUTOFF, [WEEK])).sort());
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
/** 904 holds the elevation, 905 is an admin without it, 901 is a founder. */
async function get(query: string, as: number | null) {
  const { db } = seeded();
  db.exec("INSERT INTO users (id, name, email, role) VALUES (905, 'Invented Admin', 'admin905@example.test', 'admin')");
  db.exec('DELETE FROM super_admins; INSERT INTO super_admins (user_id) VALUES (904)');
  const token = as === null ? null : await new SignJWT({ user_id: as, role: as === 901 ? 'founder' : 'admin' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const r = await app.request(`/analytics?view=accepted-work${query}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {},
    { JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', DB: d1Over(db) } as never);
  return { status: r.status, body: await r.json() as Record<string, any> };
}

test('only a Super Admin reads it, and the gate answers before a bad cutoff is explained', async () => {
  assert.equal((await get('&cutoff=nonsense', null)).status, 401);
  for (const as of [901, 905]) {
    const r = await get('&cutoff=nonsense', as);
    assert.equal(r.status, 403);
    assert.equal(r.body.accepted_work, undefined);
  }
});

test('the route: a chosen cutoff and pair, and a refusal that says what to change', async () => {
  const ok = await get(`&cutoff=2026-12-04&cohorts=${WEEK}`, 904);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.view, 'accepted-work');
  assert.deepEqual(ok.body.accepted_work.compared.map((c: { id: string }) => c.id), [WEEK]);
  assert.equal(ok.body.active_accounts, undefined, 'the account activity view is not read with it');
  for (const [query, code] of [['&cutoff=2026-02-30', 'bad_cutoff'], ['&cohorts=2020-01-06', 'bad_cohorts'], ['&cohorts=a,b,c', 'bad_cohorts']]) {
    const r = await get(query, 904);
    assert.deepEqual([r.status, r.body.error], [400, code]);
    assert.ok(r.body.message);
  }
  assert.match((await get('&cohorts=a,b,c', 904)).body.message, /one or two/);
});
