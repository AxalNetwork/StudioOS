/**
 * #10447 (D10447): no message goes to the provider while a rate-limit cooldown is in force, even when a second
 * drain read its due list before the first drain recorded the cooldown. And an operation that keeps failing has
 * one episode, so one thread, however many days it lasts and whether or not it recovered in between.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/section_incident_outbox_claims_10447.test.ts
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { makeD1, onStatements } from './_d1_sqlite.mjs';
import { drainSectionIncidents, enqueueSectionIncident } from '../src/services/sectionIncidentOutbox';

const section = 'axalvc-superadmin-platform';
const channel = 'CTEST00001';
const team = 'TTEST00001';
const time = (minutes: number) => new Date(Date.UTC(2026, 10, 14) + minutes * 60_000);

/** Two pending episodes, and a provider that answers `replies` in turn, then accepts. */
async function fixture(t: TestContext) {
  const { DB, db } = makeD1(['202611141540_5979_section_incident_outbox.sql', '202612051032_5987_section_incident_recovery.sql',
    '202612231540_5679_section_incident_version_order.sql']
    .map((name) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8')).join('\n'));
  t.after(() => db.close());
  const env = { DB, SLACK_BOT_TOKEN: 'fixture', AXAL_SECTION_SLACK_TEAM_ID: team,
    AXAL_SECTION_SLACK_CHANNELS: JSON.stringify({ [section]: channel }) } as unknown as Env;
  const calls: string[] = [];
  const replies: Response[] = [];
  let accepted = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/api/auth.test') return Response.json({ ok: true, team_id: team, bot_id: 'BTEST00001' });
    if (path === '/api/users.conversations') return Response.json({ ok: true, channels: [{ id: channel, name: section,
      is_channel: true, is_private: true, is_archived: false, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }] });
    assert.equal(path, '/api/chat.postMessage');
    return replies.shift() ?? Response.json({ ok: true, channel, ts: `1794000000.00000${++accepted}` });
  });
  for (const id of ['1', '2']) {
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(env, { waitUntil: (task) => tasks.push(task) }, {
      episodeId: `episode-${id}`, eventId: `event-${id}`, fingerprint: `fingerprint-${id}`, section, kind: 'occurrence', at: time(0).getTime(),
    });
    await Promise.all(tasks);
  }
  return { env, calls, replies,
    posts: () => calls.filter((path) => path === '/api/chat.postMessage').length,
    rows: () => (db.prepare('SELECT episode_id, state, attempts, last_reason, claim_token FROM section_incident_outbox ORDER BY episode_id').all() as any[]).map((r) => ({ ...r })) };
}
const limited = () => new Response('', { status: 429, headers: { 'Retry-After': '1800' } });
const COOLED = [
  { episode_id: 'episode-1', state: 'pending', attempts: 1, last_reason: 'rate_limited', claim_token: null },
  { episode_id: 'episode-2', state: 'pending', attempts: 0, last_reason: null, claim_token: null },
];

test('a drain that read its due list before another drain was rate limited makes no provider call', async (t) => {
  const f = await fixture(t);
  f.replies.push(limited());
  let listed: string[] | null = null;
  let afterFirst = -1;
  // The second drain. Between its due list and its first claim, the first drain runs to the end.
  const second = { ...f.env, DB: onStatements(f.env.DB, (sql, st) => {
    if (!/^SELECT episode_id FROM section_incident_outbox\s+WHERE state = 'pending'/.test(sql)) return;
    const all = st.all;
    st.all = async () => {
      const due = await all();
      listed = due.results.map((r: { episode_id: string }) => r.episode_id);
      await drainSectionIncidents(f.env, time(0));
      afterFirst = f.calls.length;
      return due;
    };
  }) } as unknown as Env;
  await drainSectionIncidents(second, time(0));

  assert.deepEqual(listed, ['episode-1', 'episode-2'], 'the second drain had listed both before the cooldown');
  assert.equal(f.posts(), 1, 'only the first drain reached the provider');
  assert.equal(f.calls.length, afterFirst, 'the second drain made no call at all, not even a check');
  assert.deepEqual(f.rows(), COOLED, 'the row that lost the claim is pending, with no attempt spent and no claim left');

  await drainSectionIncidents(f.env, time(30));
  assert.equal(f.posts(), 3, 'once the cooldown is over each episode is sent once');
  assert.deepEqual(f.rows().map((r) => [r.state, r.attempts]), [['delivered', 0], ['delivered', 0]]);
});

test('control: the same two drains one after the other also stay quiet, then send each episode once', async (t) => {
  const f = await fixture(t);
  f.replies.push(limited());
  await drainSectionIncidents(f.env, time(0));
  const calls = f.calls.length;
  for (const minute of [0, 15, 29]) await drainSectionIncidents(f.env, time(minute));
  assert.equal(f.calls.length, calls, 'no call inside the cooldown');
  assert.deepEqual(f.rows(), COOLED);
  for (const minute of [30, 45]) await drainSectionIncidents(f.env, time(minute));
  assert.equal(f.posts(), 3);
  assert.deepEqual(f.rows().map((r) => r.state), ['delivered', 'delivered']);
});

test('only a rate limit cools the others down: another failure leaves the next episode claimable', async (t) => {
  const f = await fixture(t);
  f.replies.push(Response.json({ ok: false, error: 'fatal_error' }));
  await drainSectionIncidents(f.env, time(0));
  assert.equal(f.posts(), 2, 'the second episode is still sent');
  const [first, second] = f.rows();
  assert.notEqual(first.last_reason, 'rate_limited');
  assert.equal(second.state, 'delivered');
});

const DAY = 24 * 60;
const migrations = ['202611141540_5979_section_incident_outbox.sql', '202611160958_5984_section_incident_issue.sql',
  '202612051032_5987_section_incident_recovery.sql',
    '202612231540_5679_section_incident_version_order.sql'];

/** One operation, seen under a new episode id each day, as the request producer sends it. */
function operation(t: TestContext) {
  const { DB, db } = makeD1(migrations.map((name) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8')).join('\n'));
  t.after(() => db.close());
  const env = { DB, SLACK_BOT_TOKEN: 'fixture', AXAL_SECTION_SLACK_TEAM_ID: team,
    AXAL_SECTION_SLACK_CHANNELS: JSON.stringify({ [section]: channel }) } as unknown as Env;
  const posts: { text: string; thread_ts?: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth.test') return Response.json({ ok: true, team_id: team, bot_id: 'BTEST00001' });
    if (path === '/api/users.conversations') return Response.json({ ok: true, channels: [{ id: channel, name: section,
      is_channel: true, is_private: true, is_archived: false, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }] });
    posts.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true, channel, ts: `1794000000.00000${posts.length}` });
  });
  const observe = async (day: number, eventId: string, extra: Record<string, unknown> = {}) => {
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(env, { waitUntil: (task) => tasks.push(task) }, { episodeId: `request-a-day${day}`, eventId,
      fingerprint: 'operation-a', section, kind: 'occurrence', at: time(day * DAY).getTime(), ...extra } as any);
    await Promise.all(tasks);
  };
  return { db, posts, observe, drain: (day: number) => drainSectionIncidents(env, time(day * DAY + 1)),
    rows: () => db.prepare('SELECT * FROM section_incident_outbox ORDER BY episode_id').all() as any[] };
}
const recover = (db: any, episode: string, day: number) => db.prepare(`UPDATE section_incident_outbox
  SET is_open = 0, recovered = recovered + 1, recovered_ms = ? WHERE episode_id = ?`).run(time(day * DAY + 60).getTime(), episode);

test('one operation failing on four days, recovered once in between, keeps one episode, thread and issue', async (t) => {
  const f = operation(t);
  await f.observe(1, 'e1');
  await f.drain(1);
  f.db.prepare("UPDATE section_incident_outbox SET github_state = 'linked', github_issue = 77").run();
  recover(f.db, 'request-a-day1', 1);
  for (const day of [2, 3, 4]) {
    await f.observe(day, `e${day}`);
    await f.drain(day);
  }
  const rows = f.rows();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].episode_id, rows[0].occurrence_total, rows[0].is_open, rows[0].github_issue, rows[0].state],
    ['request-a-day1', 4, 1, 77, 'delivered']);
  assert.equal(rows[0].opened_ms, time(2 * DAY).getTime(), 'reopened on day 2, and an open episode keeps its opening time');
  assert.equal(rows[0].last_seen_ms, time(4 * DAY).getTime());
  assert.deepEqual(f.posts.map((p) => p.thread_ts), [undefined, '1794000000.000001', '1794000000.000001', '1794000000.000001']);
});

test('an event replayed under a later day is counted once, and a version joins the same episode', async (t) => {
  const f = operation(t);
  await f.observe(1, 'e1');
  await f.observe(2, 'e2');
  await f.observe(3, 'e2');
  assert.deepEqual(f.rows().map((r) => [r.occurrence_total, r.last_seen_ms]), [[2, time(2 * DAY).getTime()]]);
  await f.observe(3, 'v1', { kind: 'version', version: 'v1' });
  assert.deepEqual(f.rows().map((r) => [r.occurrence_total, r.version]), [[2, 'v1']]);
});

test('two first occurrences arriving together under different episode ids leave one row that counts both', async (t) => {
  const f = operation(t);
  await Promise.all([f.observe(1, 'e1'), f.observe(2, 'e2')]);
  assert.deepEqual(f.rows().map((r) => r.occurrence_total), [2]);
});

test('another operation, or the same one in another section, has its own episode', async (t) => {
  const f = operation(t);
  await f.observe(1, 'e1');
  await f.observe(1, 'e2', { episodeId: 'request-b-day1', fingerprint: 'operation-b' });
  await f.observe(1, 'e3', { episodeId: 'request-c-day1', section: 'axalvc-admin-programs' });
  const warned = t.mock.method(console, 'warn', () => {});
  await f.observe(1, 'e4', { fingerprint: 'operation-d' });
  assert.equal(warned.mock.callCount(), 0, 'a reused id is ignored, not a storage failure');
  assert.deepEqual(f.rows().map((r) => [r.episode_id, r.occurrence_total]),
    [['request-a-day1', 1], ['request-b-day1', 1], ['request-c-day1', 1]], 'an id already used by another operation is never written to');
});

test('where two rows already exist for an operation, the open one is used, else the last to recover', async (t) => {
  const f = operation(t);
  const add = f.db.prepare(`INSERT INTO section_incident_outbox (episode_id, fingerprint, section_slug, is_open, recovered_ms)
    VALUES (?, 'operation-a', '${section}', ?, ?)`);
  add.run('a', 0, 10); add.run('b', 0, 20); add.run('c', 0, 5);
  await f.observe(1, 'e1');
  assert.deepEqual(f.rows().map((r) => r.occurrence_total), [0, 1, 0], 'b recovered last');
  f.db.exec("UPDATE section_incident_outbox SET is_open = (episode_id = 'c')");
  await f.observe(2, 'e2');
  assert.deepEqual(f.rows().map((r) => r.occurrence_total), [0, 1, 1], 'c is open');
});
