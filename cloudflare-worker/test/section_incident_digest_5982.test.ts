/**
 * D5982 (#5982): count-only section outcomes as bounded counters and one counts-only digest per
 * section per window. Slack is a fake `fetch`: nothing leaves the process. Every section, channel
 * and team id is invented.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/section_incident_digest_5982.test.ts
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { makeD1 } from './_d1_sqlite.mjs';
import { compareMigrations } from '../../scripts/lib/migrationPlan.mjs';
import { decideSectionIncident } from '../src/services/sectionIncidentRules';
import { drainSectionIncidents, enqueueSectionIncident } from '../src/services/sectionIncidentOutbox';
import {
  DIGEST_COUNT_CAP, DIGESTS_PER_PASS, DIGEST_WINDOW_MS, countSectionIncident, digestKey, drainSectionDigests,
  recordSectionIncidentCount,
} from '../src/services/sectionIncidentDigest';

const team = 'TTEST00001';
const PLATFORM = 'axalvc-superadmin-platform';
const DEALS = 'axalvc-investor-deals';
const CHANNELS: Record<string, string> = {
  [PLATFORM]: 'CTEST00001', [DEALS]: 'CTEST00002', 'axalvc-founder-raise': 'CTEST00003',
  'axalvc-partner-pipeline': 'CTEST00004', 'axalvc-advisor-practice': 'CTEST00005', 'axalvc-admin-programs': 'CTEST00006',
  'axalvc-superadmin-security': 'CTEST00007',
};
const migration = (name: string) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8');
/** Minutes after 2026-12-05 09:00 UTC. */
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 5, 9) + minutes * 60_000);

type Reply = 'ok' | 'unavailable' | 'unconfirmed' | { rateLimited: number };

function fixture(t: TestContext) {
  // Every section-incident migration in order, so a later column on the outbox (D5987's opened_ms) is present.
  const { DB, db } = makeD1(readdirSync(new URL('../sql/migrations/', import.meta.url))
    .filter(name => /^\d{12}_\d+_section_incident_[a-z_]+\.sql$/.test(name)).sort(compareMigrations).map(migration).join('\n'));
  t.after(() => db.close());
  const env = { DB, SLACK_BOT_TOKEN: 'fixture', AXAL_SECTION_SLACK_TEAM_ID: team,
    AXAL_SECTION_SLACK_CHANNELS: JSON.stringify(CHANNELS) } as unknown as Env;
  const byId = Object.fromEntries(Object.entries(CHANNELS).map(([slug, id]) => [id, slug]));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const replies: Reply[] = [];
  let calls = 0;
  let serial = 1;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls += 1;
    const path = new URL(url).pathname;
    // A definite failure is the preflight's: a 503 on the post itself is ambiguous (it may have landed).
    if (path === '/api/auth.test') {
      if (replies[0] === 'unavailable') { replies.shift(); return new Response('', { status: 503 }); }
      return Response.json({ ok: true, team_id: team, bot_id: 'BTEST00001' });
    }
    if (path === '/api/users.conversations') return Response.json({ ok: true, channels: Object.entries(CHANNELS).map(([name, id]) => ({
      id, name, is_channel: true, is_private: true, is_archived: false, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false })) });
    assert.equal(path, '/api/chat.postMessage');
    const body = JSON.parse(String(init.body));
    const reply = replies.shift() ?? 'ok';
    if (typeof reply === 'object') return new Response('', { status: 429, headers: { 'retry-after': String(reply.rateLimited) } });
    posts.push(body);
    if (reply === 'unconfirmed') return Response.json({ ok: true, channel: body.channel });
    assert.ok(byId[body.channel], 'a post went to a channel outside the fixture');
    return Response.json({ ok: true, channel: body.channel, ts: `1794000000.${String(serial++).padStart(6, '0')}` });
  });
  const count = (audience: string, section: string, outcome: string, minutes: number, occurrences = 1, extra: Record<string, unknown> = {}) =>
    countSectionIncident(env, decideSectionIncident({ source: 'server_operation', audience, section, outcome, occurrences, ...extra } as any), at(minutes));
  return {
    env, db, posts, replies, count, calls: () => calls,
    digest: (minutes: number) => drainSectionDigests(env, at(minutes)),
    counters: () => db.prepare('SELECT section_slug, operation, window_start, count FROM section_incident_counters ORDER BY section_slug, operation, window_start').all() as any[],
    digests: () => db.prepare('SELECT * FROM section_incident_digests ORDER BY window_start, section_slug').all() as any[],
  };
}

test('a count-only decision increments one bounded counter per section, operation and window, with no Slack call', async t => {
  const f = fixture(t);
  assert.equal(await f.count('investor', 'deals', 'expected_4xx', 1), 'counted');
  assert.equal(await f.count('investor', 'deals', 'expected_4xx', 20, 3), 'counted');
  assert.equal(await f.count('investor', 'deals', 'failure', 30), 'counted');
  assert.equal(await f.count('nobody', 'nowhere', 'expected_4xx', 40), 'counted', 'unmapped goes to platform triage');
  // Not count-only: confirmed impact is an episode, a mapped ok is dropped.
  assert.equal(await f.count('investor', 'deals', 'confirmed_impact', 41), 'skipped');
  assert.equal(await f.count('investor', 'deals', 'ok', 42), 'skipped');
  const start = at(0).getTime();
  assert.deepEqual(f.counters().map(r => ({ ...r })), [
    { section_slug: DEALS, operation: 'server_operation.expected_4xx', window_start: start, count: 4 },
    { section_slug: DEALS, operation: 'server_operation.failure', window_start: start, count: 1 },
    { section_slug: PLATFORM, operation: 'server_operation.expected_4xx', window_start: start, count: 1 },
  ]);
  assert.equal(f.calls(), 0, 'counting never calls Slack');
  // The request-path form registers the write and does not wait for it.
  const tasks: Promise<unknown>[] = [];
  recordSectionIncidentCount(f.env, { waitUntil: p => tasks.push(p) }, decideSectionIncident({ source: 'subsystem', audience: 'investor', section: 'deals', outcome: 'expected_4xx', occurrences: 2 }), at(50));
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
  assert.equal(f.counters().find(r => r.operation === 'subsystem.expected_4xx').count, 2);
});

test('window roll-over: each closed window is digested once, after its grace, with its own counts', async t => {
  const f = fixture(t);
  await f.count('investor', 'deals', 'expected_4xx', 59, 2);
  await f.count('investor', 'deals', 'expected_4xx', 60, 5);
  assert.equal(new Set(f.counters().map(r => r.window_start)).size, 2, '09:59 and 10:00 are two windows');
  assert.equal(await f.digest(62), 'checked');
  assert.equal(f.posts.length, 0, 'the 09:00 window is still within its five-minute grace');
  await f.digest(65);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].channel, CHANNELS[DEALS]);
  assert.equal(f.posts[0].thread_ts, undefined, 'a digest is its own message, never in an incident thread');
  assert.equal(f.posts[0].text, '[axalvc][investor][deals][digest] Counts only, 2026-12-05 09:00 to 2026-12-05 10:00 UTC. expected 4xx (server operation): 2.');
  // Repeated passes never post the same window twice.
  for (const m of [70, 90, 110]) await f.digest(m);
  assert.equal(f.posts.length, 1);
  await f.digest(125);
  assert.equal(f.posts.length, 2);
  assert.match(f.posts[1].text, /10:00 to 2026-12-05 11:00 UTC\. expected 4xx \(server operation\): 5\.$/);
  await f.digest(200);
  assert.equal(f.posts.length, 2);
  assert.deepEqual(f.digests().map(d => d.state), ['delivered', 'delivered']);
});

test('the caps: a counter saturates and reads "at least"; one pass sends at most DIGESTS_PER_PASS', async t => {
  const f = fixture(t);
  await f.count('investor', 'deals', 'expected_4xx', 1, DIGEST_COUNT_CAP - 1);
  await f.count('investor', 'deals', 'expected_4xx', 2, 50);
  await f.count('investor', 'deals', 'expected_4xx', 3, 1_000_000);
  assert.equal(f.counters()[0].count, DIGEST_COUNT_CAP);
  for (const [audience, section] of [['founder', 'raise'], ['partner', 'pipeline'], ['advisor', 'practice'], ['admin', 'programs']]) {
    await f.count(audience, section, 'failure', 10);
  }
  await f.digest(65);
  assert.equal(f.posts.length, DIGESTS_PER_PASS);
  await f.digest(66);
  assert.equal(f.posts.length, 5, 'the rest go on the next pass');
  const deals = f.posts.find(p => p.channel === CHANNELS[DEALS])!;
  assert.match(deals.text, new RegExp(`expected 4xx \\(server operation\\): at least ${DIGEST_COUNT_CAP}\\.$`));
  assert.equal(new Set(f.posts.map(p => p.channel)).size, 5, 'one digest per section');
});

test('an empty window posts nothing and creates no digest row', async t => {
  const f = fixture(t);
  assert.equal(await f.digest(65), 'checked');
  await f.count('investor', 'deals', 'expected_4xx', 61);
  for (const m of [65, 125, 185]) await f.digest(m);
  assert.equal(f.posts.length, 1, 'only the window that had a count');
  assert.deepEqual(f.digests().map(d => [d.section_slug, d.window_start]), [[DEALS, at(60).getTime()]]);
  assert.equal(f.calls(), 3, 'auth, channel check and one post: the empty windows made no call');
});

test('missing bindings or a branch Worker: nothing is counted and nothing is sent', async t => {
  const f = fixture(t);
  for (const name of ['SLACK_BOT_TOKEN', 'AXAL_SECTION_SLACK_TEAM_ID', 'AXAL_SECTION_SLACK_CHANNELS'] as const) {
    const saved = (f.env as any)[name];
    delete (f.env as any)[name];
    assert.equal(await f.count('investor', 'deals', 'expected_4xx', 1), 'off', `${name} unset`);
    assert.equal(await f.digest(65), 'unconfigured', `${name} unset`);
    (f.env as any)[name] = saved;
  }
  (f.env as any).BRANCH_CODE = 'fr';
  assert.equal(await f.count('investor', 'deals', 'expected_4xx', 1), 'off');
  assert.equal(await f.digest(65), 'unconfigured');
  delete (f.env as any).BRANCH_CODE;
  assert.equal(f.counters().length, 0);
  // A section with no channel in the map: counted, never posted.
  f.env.AXAL_SECTION_SLACK_CHANNELS = JSON.stringify({ [PLATFORM]: CHANNELS[PLATFORM] });
  await f.count('investor', 'deals', 'expected_4xx', 1);
  await f.digest(65);
  assert.equal(f.digests()[0].last_reason, 'unknown_section');
  assert.equal(f.calls(), 0);
});

test('restricted and raw payloads: security is never counted, and no event text reaches a digest', async t => {
  const f = fixture(t);
  const raw = { detail: 'jane@example.invalid /api/deals/42?token=abc', url: 'https://example.invalid/x', id: 'user-123', message: 'Secret text' };
  assert.equal(await f.count('superadmin', 'security', 'expected_4xx', 1, 1, raw), 'skipped', 'D5680: security is restricted');
  assert.equal(await f.count('investor', 'deals', 'expected_4xx', 2, 1, raw), 'counted');
  // Forged decisions outside the vocabulary are not counted.
  const forged = (event: Record<string, unknown>) => countSectionIncident(f.env, { action: 'count_only', event } as any, at(3));
  assert.equal(await forged({ slug: DEALS, source: 'browser', outcome: 'expected_4xx', occurrences: 1 }), 'skipped');
  assert.equal(await forged({ slug: DEALS, source: 'server_operation', outcome: 'jane@example.invalid', occurrences: 1 }), 'skipped');
  assert.equal(await forged({ slug: 'https://example.invalid', source: 'server_operation', outcome: 'expected_4xx', occurrences: 1 }), 'skipped');
  assert.equal(await forged({ slug: DEALS, source: 'server_operation', outcome: 'expected_4xx', occurrences: -4 }), 'skipped');
  assert.equal(digestKey({ action: 'episode', stage: 'impact', event: { slug: DEALS } } as any), null);
  assert.deepEqual(f.counters().map(r => Object.keys(r).sort()), [['count', 'operation', 'section_slug', 'window_start']]);
  await f.digest(65);
  assert.equal(f.posts.length, 1);
  const text = f.posts[0].text;
  for (const leaked of ['jane', 'example.invalid', '/api/', 'token', 'user-123', 'Secret', 'security']) {
    assert.equal(text.includes(leaked), false, `the digest carried "${leaked}"`);
  }
  assert.ok(!f.posts.some(p => p.channel === CHANNELS['axalvc-superadmin-security']));
});

test('retry after a failed send follows the outbox rules', async t => {
  const f = fixture(t);
  await f.count('investor', 'deals', 'expected_4xx', 1);
  f.replies.push('unavailable');
  await f.digest(65);
  let row = f.digests()[0];
  assert.deepEqual([row.state, row.attempts, row.last_reason], ['pending', 1, 'provider_unavailable']);
  assert.equal(row.next_at, at(65).getTime() + 15 * 60_000);
  await f.digest(79);
  assert.equal(f.posts.length, 0, 'not before its backoff');
  await f.digest(80);
  assert.equal(f.posts.length, 1, 'the retry sends once');
  row = f.digests()[0];
  assert.deepEqual([row.state, row.channel_id], ['delivered', CHANNELS[DEALS]]);
  await f.digest(200);
  assert.equal(f.posts.length, 1);

  // Retry-After is honoured, and a 429 stops the rest of the pass.
  await f.count('founder', 'raise', 'failure', 181);
  await f.count('partner', 'pipeline', 'failure', 181);
  f.replies.push({ rateLimited: 3600 });
  await f.digest(245);
  assert.equal(f.posts.length, 1);
  assert.equal(f.digests().filter(d => d.state === 'pending' && d.attempts === 0).length, 1, 'the pass stopped at the 429');
  await f.digest(275);
  assert.equal(f.posts.length, 1, 'every digest waits out the Retry-After');
  await f.digest(306);
  assert.equal(f.posts.length, 3);

  // An ambiguous post is never resent.
  await f.count('admin', 'programs', 'failure', 361);
  f.replies.push('unconfirmed');
  await f.digest(425);
  const before = f.posts.length;
  for (const m of [500, 700, 900]) await f.digest(m);
  assert.equal(f.posts.length, before);
  assert.equal(f.digests().find(d => d.section_slug === 'axalvc-admin-programs').state, 'uncertain');

  // Five definite failures exhaust it.
  await f.count('advisor', 'practice', 'failure', 961);
  for (let i = 0; i < 5; i++) f.replies.push('unavailable');
  for (const m of [1025, 1040, 1070, 1130, 1250, 1500, 2000]) await f.digest(m);
  const last = f.digests().find(d => d.section_slug === 'axalvc-advisor-practice');
  assert.deepEqual([last.state, last.attempts], ['exhausted', 5]);
});

test('digests never delay or reorder incident-thread messages', async t => {
  const f = fixture(t);
  const incident = (eventId: string) => {
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(f.env, { waitUntil: p => tasks.push(p) }, { episodeId: 'episode-1', eventId, fingerprint: 'fp-1', section: DEALS, kind: 'occurrence' });
    return Promise.all(tasks);
  };
  await f.count('investor', 'deals', 'expected_4xx', 1);
  await incident('a');
  // An incident message is due: the digest pass defers and posts nothing.
  assert.equal(await f.digest(65), 'deferred');
  assert.equal(f.posts.length, 0);
  await drainSectionIncidents(f.env, at(65));
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0].text, /^Incident opened\./);
  const root = f.posts[0];

  // The digest is rate limited; the incident's next update is sent at once regardless.
  f.replies.push({ rateLimited: 7200 });
  assert.equal(await f.digest(66), 'checked');
  await incident('b');
  await drainSectionIncidents(f.env, at(81));
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[1].text, 'Incident recurred. Recorded occurrences: 2.');
  assert.equal(f.posts[1].channel, root.channel);
  assert.ok(f.posts[1].thread_ts, 'the update is in the incident thread');

  // While the outbox itself backs off a rate limit, the digest waits too, so it cannot take the slot.
  await incident('c');
  f.replies.push({ rateLimited: 600 });
  await drainSectionIncidents(f.env, at(200));
  assert.equal(await f.digest(201), 'deferred');
  await drainSectionIncidents(f.env, at(215));
  assert.equal(f.posts.at(-1)!.text, 'Incident recurred. Recorded occurrences: 3.');
  assert.equal(await f.digest(216), 'checked');
  assert.match(f.posts.at(-1)!.text, /\[digest\]/);
  // Thread order is the incident's own: opened, then each recurrence, with the digest outside the thread.
  assert.deepEqual(f.posts.filter(p => !/\[digest\]/.test(p.text)).map(p => p.text), [
    'Incident opened. Recorded occurrences: 1.', 'Incident recurred. Recorded occurrences: 2.', 'Incident recurred. Recorded occurrences: 3.',
  ]);
  assert.ok(f.posts.filter(p => /\[digest\]/.test(p.text)).every(p => p.thread_ts === undefined));
  // The outbox never read the digest table: its rows carry no digest state.
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM section_incident_outbox WHERE last_reason = 'rate_limited' AND next_at > ?").get(at(216).getTime()).n, 0);
  assert.equal(DIGEST_WINDOW_MS, 3_600_000);
});
