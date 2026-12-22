/**
 * #10447 (D10447): no message goes to the provider while a rate-limit cooldown is in force, even when a second
 * drain read its due list before the first drain recorded the cooldown.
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
  const { DB, db } = makeD1(['202611141540_5979_section_incident_outbox.sql', '202612051032_5987_section_incident_recovery.sql']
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
