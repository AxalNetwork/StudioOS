/**
 * #10615 (D10615 part 5): the reads behind the Follow-up answers page and Eadwyn's draft of the question, over the
 * fully migrated schema. Every person, venture, packet and answer is invented; env.AI is a stub that keeps each prompt.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/follow_up_answers_10615.test.ts
 */
import test, { after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import adminHq from '../src/routes/admin_hq.ts';
import { __resetForTest } from '../src/services/aiRouter.ts';
import { followUpAccount, followUpCohorts, nextSnapshot, spansOf, toAnswer } from '../src/services/followUpAnswers.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(() => removeMigratedDatabases());

const DAY = 86_400_000;
/** Tuesday 2026-11-24 10:00 UTC: the cohort of Monday 2026-11-23. */
const T0 = Date.parse('2026-11-24T10:00:00Z');
const NOW = Date.parse('2026-12-15T12:00:00Z');
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const digest = 'a'.repeat(64);
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

function world() {
  __resetForTest();
  const db = migratedDatabase();
  const user = (id: number, role: string, founder: number | null = null) => db.prepare('INSERT INTO users (id, name, email, role, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)').run(id, `Invented Person ${id}`, `person${id}@example.test`, role, founder);
  user(901, 'founder', 71); user(902, 'founder', 72); user(903, 'founder'); user(904, 'admin'); user(905, 'admin'); user(906, 'investor');
  db.exec(`INSERT INTO projects (id, name, founder_id, deleted_at) VALUES (1, 'Invented Venture One', 71, NULL), (2, 'Invented Gone', 71, '2026-10-01'), (3, 'Invented Venture Two', 72, NULL);
    DELETE FROM super_admins; INSERT INTO super_admins (user_id) VALUES (904)`);
  const send = (id: number, owner: number, at: number, extra: { again?: number; accepted?: number } = {}) => {
    db.prepare("INSERT INTO research_projects (id, uid, owner_user_id, created_by, title, question) VALUES (?, ?, ?, ?, 'Invented secret study', 'q')").run(id, `rp-invented-${id}`, owner, owner);
    db.prepare('INSERT INTO research_study_reports (id, uid, project_id, version, part_count, bytes, taken_by) VALUES (?, ?, ?, 1, 1, 1, ?)').run(id, `sr-invented-${id}`, id, owner);
    db.prepare("INSERT INTO research_packets (id, uid, project_id, title, purpose, rubric_json) VALUES (?, ?, ?, 'Invented secret title', 'p', '[]')").run(id, `pk-invented-${id}`, id);
    const version = (n: number, when: number) => db.prepare("INSERT INTO research_packet_versions (id, uid, packet_id, version, report_id, title, purpose, rubric_json, rendition_key, rendition_sha256, frozen_at) VALUES (?, ?, ?, ?, ?, 't', 'p', '[]', 'k', ?, ?)")
      .run(id * 10 + n, `pv-invented-${id}-${n}`, id, n, id, digest, sql(when));
    version(1, at);
    if (extra.again) version(2, extra.again);
    if (extra.accepted) db.prepare("INSERT INTO research_packet_decisions (id, uid, packet_id, version_id, reviewer_user_id, kind, rubric_met_json, request_id, request_sha256, recorded_at) VALUES (?, ?, ?, ?, 904, 'accept', '[]', ?, ?, ?)")
      .run(id, `pd-invented-${id}`, id, id * 10 + 1, `rq-invented-${id}`, digest, sql(extra.accepted));
  };
  const answer = (id: number, what: string, at: number, by = 904) => db.prepare('INSERT INTO hq_account_follow_ups (account_user_id, answer, recorded_by, recorded_at) VALUES (?, ?, ?, ?)').run(id, what, by, sql(at));
  return { db, env: { DB: d1Over(db) } as never, send, answer };
}

test('accounts are grouped by cohort, and only a yes or a no settles one', async () => {
  const w = world();
  w.send(1, 901, T0, { again: T0 + 15 * DAY }); // a second version after day 14 is not new work
  w.send(2, 901, T0 + 14 * DAY); // day 14 itself counts
  w.send(3, 901, T0 + 16 * DAY);
  w.send(4, 902, T0 + DAY);
  w.send(5, 903, T0 + 14 * DAY);
  w.send(6, 906, T0); // not a founder
  w.send(7, 904, T0);
  w.answer(901, 'unknown', T0 + 15 * DAY);
  w.answer(902, 'yes', T0 + 16 * DAY, 905);
  const cohorts = await followUpCohorts(w.env, NOW, 904);
  assert.deepEqual(cohorts.map((c) => [c.id, c.asked, c.answered, c.closed, c.window_closes_utc, c.accounts.map((a) => a.id)]), [
    ['2026-12-07', 0, 0, false, null, [903]],
    ['2026-11-23', 2, 1, false, '2027-01-07T00:00:00.000Z', [901, 902]],
  ]);
  assert.equal(toAnswer(cohorts), 1);
  const [one, two] = cohorts[1].accounts;
  assert.deepEqual([one.name, one.ventures, one.day14_at, one.packets_since, one.latest_packet_at], ['Invented Person 901', ['Invented Venture One'], '2026-12-08T10:00:00.000Z', 2, '2026-12-10T10:00:00.000Z']);
  assert.deepEqual([one.latest?.answer, one.latest?.by_you, two.latest?.by, two.latest?.by_you], ['unknown', true, 'Invented Person 905', false]);
  assert.deepEqual([cohorts[0].accounts[0].reached, cohorts[0].accounts[0].ventures], [false, []]);
  assert.equal((await followUpCohorts(w.env, Date.parse('2027-01-07T00:00:00Z'), 904)).find((c) => c.id === '2026-11-23')?.closed, true, 'the window ends at its own midnight');
});

test('the list holds the cohorts the next snapshot will, and no older one', async () => {
  const w = world();
  w.send(1, 901, T0);
  const ids = async (now: number) => (await followUpCohorts(w.env, now, 904)).map((c) => c.id);
  const lastHeld = Date.parse('2026-11-23T00:00:00Z') + 26 * 7 * DAY;
  assert.deepEqual(await ids(lastHeld - 1), ['2026-11-23']);
  assert.deepEqual(await ids(lastHeld), []);
});

test('each answer says which weekly snapshots it counts in', () => {
  const at = (when: string, answer: 'yes' | 'no' | 'unknown') => ({ answer, recorded_at: when, by: null, by_you: false });
  const spans = (...answers: ReturnType<typeof at>[]) => spansOf(answers, '2026-11-23').map((s) => [s.answer, s.counts]);
  assert.deepEqual(spans(at('2026-12-09T10:00:00.000Z', 'unknown'), at('2026-12-29T10:00:00.000Z', 'no'), at('2026-12-30T10:00:00.000Z', 'yes')), [
    ['yes', { first: '2027-01-04', last: null }],
    ['no', null], // replaced before a Monday
    ['unknown', { first: '2026-12-14', last: '2026-12-28' }],
  ]);
  assert.equal(nextSnapshot(Date.parse('2026-12-14T00:00:00Z')), Date.parse('2026-12-21T00:00:00Z'), 'an answer at the cutoff is after it');
  assert.deepEqual(spans(at('2027-05-23T10:00:00.000Z', 'yes'))[0][1], { first: '2027-05-24', last: null });
  assert.equal(spans(at('2027-05-24T10:00:00.000Z', 'yes'))[0][1], null, 'the cohort has left every later snapshot');
});

test('one account shows every answer newest first and its first standing acceptance; an unknown id is null', async () => {
  const w = world();
  w.send(1, 901, T0, { accepted: T0 + DAY });
  w.send(2, 901, T0 + 2 * DAY, { accepted: T0 + 3 * DAY });
  w.answer(901, 'unknown', T0 + 15 * DAY);
  w.answer(901, 'no', T0 + 16 * DAY, 905);
  const one = (await followUpAccount(w.env, 901, NOW, 904))!;
  assert.deepEqual([one.cohort, one.first_accepted_at, one.account.latest?.answer], ['2026-11-23', '2026-11-25T10:00:00.000Z', 'no']);
  assert.deepEqual(one.answers.map((a) => [a.answer, a.by]), [['no', 'Invented Person 905'], ['unknown', 'Invented Person 904']]);
  w.db.prepare("INSERT INTO research_packet_reopenings (packet_id, decision_id, reason, reopened_at) VALUES (1, 1, 'r', ?)").run(sql(T0 + 4 * DAY));
  assert.equal((await followUpAccount(w.env, 901, NOW, 904))?.first_accepted_at, '2026-11-27T10:00:00.000Z', 'a reopened verdict no longer stands');
  w.db.exec('PRAGMA foreign_keys = ON; UPDATE hq_account_follow_ups SET recorded_by = NULL WHERE recorded_by = 905');
  assert.equal((await followUpAccount(w.env, 901, NOW, 904))?.answers[0].by, null);
  w.send(3, 906, T0);
  assert.deepEqual([await followUpAccount(w.env, 906, NOW, 904), await followUpAccount(w.env, 903, NOW, 904), await followUpAccount(w.env, 999, NOW, 904)], [null, null, null]);
});

/* --------------------------------------------------------------- the routes */

const app = new Hono();
app.route('/', adminHq);
app.onError((err, c) => {
  const s = ({ Unauthorized: 401, 'Admin required': 403, 'Super admin required': 403 } as Record<string, 401 | 403>)[err.message];
  if (s) return c.json({ detail: err.message }, s);
  throw err;
});

/** At `NOW`: 901 is past day 14 and 903 is not. The clock is held there, so no day this runs on can change it. */
function served(t: TestContext, answer = JSON.stringify({ text: 'Have you come back? A yes or no is enough.' })) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const w = world();
  w.send(1, 901, T0, { accepted: T0 + DAY });
  w.send(2, 903, T0 + 14 * DAY);
  w.db.exec("INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (904, 5000000)");
  const prompts: string[] = [];
  const AI = withGuard({ run: async (_m: string, input: any) => { prompts.push((input?.messages || []).map((m: any) => String(m.content || '')).join('\n')); return { response: answer, usage: { prompt_tokens: 80, completion_tokens: 40 } }; } });
  const env = { JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', DB: d1Over(w.db), AI } as never;
  const call = async (as: number | null, method: string, path: string, body?: unknown, support = false) => {
    const token = as === null ? null : await new SignJWT({ user_id: as, role: as > 903 && as < 906 ? 'admin' : 'founder', ...(support ? { impersonated_by: 905 } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const r = await app.request(path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: r.status, body: await r.json() as Record<string, any> };
  };
  const runs = () => w.db.prepare("SELECT user_id, surface FROM ai_usage_logs WHERE guard_for IS NULL AND task = 'mail_draft'").all() as Record<string, unknown>[];
  return { ...w, call, prompts, runs };
}
const LIST = '/analytics/follow-ups';

test('only a Super Admin reads a name, and the Accepted work tab gets a number and no name', async (t) => {
  const s = served(t);
  for (const [method, path, body] of [['GET', LIST], ['GET', `${LIST}/901`], ['POST', `${LIST}/901/draft`, { estimate: true }]] as const) {
    for (const [as, status] of [[null, 401], [901, 403], [905, 403]] as const) {
      const r = await s.call(as, method, path, body);
      assert.equal(r.status, status, `${method} ${path} as ${as}`);
      assert.doesNotMatch(JSON.stringify(r.body), /Invented/);
    }
  }
  const list = await s.call(904, 'GET', LIST);
  assert.deepEqual([list.status, list.body.to_answer, list.body.can_record], [200, 1, true]);
  assert.match(JSON.stringify(list.body), /Invented Person 901.*Invented Venture One/);
  assert.doesNotMatch(JSON.stringify(list.body), /example\.test|secret/);
  const tab = await s.call(904, 'GET', '/analytics?view=accepted-work');
  assert.deepEqual(tab.body.follow_ups, { to_answer: 1 });
  assert.doesNotMatch(JSON.stringify(tab.body), /Invented/);
});

test('an account that is not there, or not at day 14, says so; a failed read is not an empty list', async (t) => {
  const s = served(t);
  for (const id of ['999', '0', 'abc', '906']) assert.deepEqual([(await s.call(904, 'GET', `${LIST}/${id}`)).status, (await s.call(904, 'POST', `${LIST}/${id}/draft`, {})).body.error], [404, 'follow_up_account_not_found'], id);
  const early = await s.call(904, 'GET', `${LIST}/903`);
  assert.deepEqual([early.status, early.body.account.reached], [200, false]);
  assert.deepEqual((await s.call(904, 'POST', `${LIST}/903/draft`, {})).body.error, 'follow_up_too_early');
  assert.equal(s.prompts.length, 0);
  s.db.exec('ALTER TABLE hq_account_follow_ups RENAME TO hq_account_follow_ups_gone');
  const list = await s.call(904, 'GET', LIST);
  assert.deepEqual([list.status, list.body.error], [503, 'follow_ups_unreadable']);
  assert.equal((await s.call(904, 'GET', `${LIST}/901`)).status, 503);
  assert.deepEqual((await s.call(904, 'GET', '/analytics?view=accepted-work')).body.follow_ups, { to_answer: null });
});

test('the draft is quoted before it runs, carries dates and no name to the model, and records nothing', async (t) => {
  const s = served(t);
  const quote = await s.call(904, 'POST', `${LIST}/901/draft`, { estimate: true });
  assert.ok(quote.body.estimate.hold_microusd > 0);
  assert.deepEqual([s.prompts.length, s.runs().length], [0, 0]);
  const run = await s.call(904, 'POST', `${LIST}/901/draft`, {});
  assert.deepEqual([run.status, run.body.draft.text, run.body.draft.proposal], [200, 'Hello Invented Person 901, Have you come back? A yes or no is enough.', true]);
  assert.equal(s.prompts.length, 1);
  assert.doesNotMatch(s.prompts[0], /Invented|secret|example\.test|901/);
  assert.match(s.prompts[0], /First packet accepted on: \d{4}-\d{2}-\d{2}/);
  assert.deepEqual(s.runs().map((r) => ({ ...r })), [{ user_id: 904, surface: '/admin/analytics/follow-ups' }]);
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM hq_account_follow_ups').get() as { n: number }).n, 0);
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM mail_drafts').get() as { n: number }).n, 0);
});

test('an answer from the model that is not a draft is refused, not shown', async (t) => {
  for (const reply of ['I cannot do that.', '{"text": "  "}', '{"text": 7}', '{not json}']) {
    const s = served(t, reply);
    const r = await s.call(904, 'POST', `${LIST}/901/draft`, {});
    assert.deepEqual([r.status, r.body.error], [503, 'draft_unreadable'], reply);
    t.mock.timers.reset();
  }
});

test('a support session reads the page, is told it cannot record, and gets no draft', async (t) => {
  const s = served(t);
  for (const path of [LIST, `${LIST}/901`]) assert.equal((await s.call(904, 'GET', path, undefined, true)).body.can_record, false, path);
  const r = await s.call(904, 'POST', `${LIST}/901/draft`, {}, true);
  assert.deepEqual([r.status, r.body.error, s.prompts.length], [403, 'support_read_only', 0]);
});
