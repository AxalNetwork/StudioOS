/**
 * #5983 (part of #5679): the eight-audience fixture for section incidents.
 *
 * For each audience one trusted event goes the whole way: the producer's
 * shape, the D5980 rules, the D5979 outbox, `sendVerifiedSection` and a fake
 * Slack. The stored receipt must hold the channel configured for that slug and
 * the message ts Slack answered. A replay sends nothing and keeps the receipt.
 *
 * The rules' recovery stage reaches the outbox as a `recovery` observation,
 * which D5987 records and nothing more: it posts nothing and the episode stays
 * open. Only `sectionIncidentRecovery.ts` recovers an episode, after a later
 * deploy and fresh healthy evidence, and its reply in the original thread is
 * tested in `section_incident_recovery_5987.test.ts`.
 *
 * Every event, ID, channel and team is synthetic. Slack is a fetch fake, and
 * nothing leaves the process.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { makeD1 } from './_d1_sqlite.mjs';
import { decideSectionIncident } from '../src/services/sectionIncidentRules';
import { drainSectionIncidents, enqueueSectionIncident } from '../src/services/sectionIncidentOutbox';
import { sendVerifiedSection } from '../src/services/sectionSlackPreview';
import { deliverSecurityTriage5680, type TriageGrant, type TriageInput, type TriagePolicy } from '../src/services/securityTriage5680';

const team = 'TFIXTURE01';
const time = (minutes: number) => new Date(Date.UTC(2026, 11, 5) + minutes * 60_000);

/** One section per audience, each a mapped D5677/D5682 slug, and its own configured channel. */
const AUDIENCES = [
  ['superadmin', 'revenue', 'subsystem'],
  ['admin', 'approvals', 'verified_profile'],
  ['founder', 'validate', 'server_operation'],
  ['investor', 'axal-vc-fund', 'verified_profile'],
  ['partner', 'delivery', 'server_operation'],
  ['advisor', 'practice', 'verified_profile'],
  ['explorer', 'email', 'server_operation'],
  ['all', 'billing', 'subsystem'],
] as const;
const SECURITY = 'axalvc-superadmin-security';
const CHANNELS: Record<string, string> = Object.fromEntries([
  ...AUDIENCES.map(([audience, section], i) => [`axalvc-${audience}-${section}`, `C5983AUD${String(i).padStart(2, '0')}`]),
  [SECURITY, 'C5983SEC01'],
]);

type Room = { id: string; name: string; is_channel?: boolean; is_private?: boolean; is_archived?: boolean;
  is_shared?: boolean; is_ext_shared?: boolean; is_pending_ext_shared?: boolean };
type Post = { channel: string; text: string; thread_ts?: string };

/** A private, unshared, unarchived room named for its slug: what `sendVerifiedSection` accepts. */
const room = (slug: string): Room => ({ id: CHANNELS[slug], name: slug, is_channel: true, is_private: true,
  is_archived: false, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false });

function fixture(t: TestContext) {
  const { DB, db } = makeD1(['202611141540_5979_section_incident_outbox.sql', '202612051032_5987_section_incident_recovery.sql',
    '202612231540_5679_section_incident_version_order.sql']
    .map(name => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8')).join('\n'));
  t.after(() => db.close());
  const env = { DB, SLACK_BOT_TOKEN: 'fixture-token', AXAL_SECTION_SLACK_TEAM_ID: team,
    AXAL_SECTION_SLACK_CHANNELS: JSON.stringify(CHANNELS) } as unknown as Env;
  const calls: string[] = [];
  const bodies: string[] = [];
  const posts: Post[] = [];
  let rooms: Room[] = Object.keys(CHANNELS).map(room);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (init.body != null) bodies.push(String(init.body));
    if (path === '/api/auth.test') return Response.json({ ok: true, team_id: team, bot_id: 'BFIXTURE01' });
    if (path === '/api/users.conversations') return Response.json({ ok: true, channels: rooms });
    assert.equal(path, '/api/chat.postMessage', 'the fake Slack answers three methods only');
    const body = JSON.parse(String(init.body)) as Post;
    posts.push(body);
    return Response.json({ ok: true, channel: body.channel, ts: `1796000000.${String(posts.length).padStart(6, '0')}` });
  });

  /**
   * A trusted producer, in the shape `sectionIncidentRequestProducer.ts` uses: it
   * verified identity and scope, asks the rules, and registers the outbox write
   * as a background task. (The request producer maps no audience yet, #5682, so
   * this one carries the audience and section a verified profile would.)
   */
  async function produce(observed: Parameters<typeof decideSectionIncident>[0], ids: { episodeId: string; eventId: string; fingerprint: string }) {
    const decision = decideSectionIncident(observed);
    if (decision.action !== 'episode') return decision.action;
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(env, { waitUntil: task => tasks.push(task) }, {
      ...ids, section: decision.event.slug, kind: decision.stage === 'impact' ? 'occurrence' : 'recovery',
    });
    await Promise.all(tasks);
    return 'enqueued' as const;
  }
  return {
    env, calls, bodies, posts, produce,
    setRooms: (next: Room[]) => { rooms = next; },
    drain: (minutes: number) => drainSectionIncidents(env, time(minutes)),
    rows: () => db.prepare('SELECT * FROM section_incident_outbox ORDER BY episode_id').all() as Array<Record<string, unknown>>,
    observations: () => db.prepare('SELECT episode_id, event_id, kind FROM section_incident_observations ORDER BY event_id').all() as Array<Record<string, unknown>>,
  };
}

for (const [audience, section, source] of AUDIENCES) {
  const slug = `axalvc-${audience}-${section}`;
  test(`#5983 ${audience}: one trusted event reaches ${slug}'s channel once, replays send nothing, and a producer's recovery posts nothing`, async t => {
    const f = fixture(t);
    const ids = { episodeId: `episode-${audience}`, eventId: `impact-${audience}`, fingerprint: `fingerprint-${audience}` };
    const impact = { source, audience, section, outcome: 'confirmed_impact', occurrences: 1 };

    assert.equal(await f.produce(impact, ids), 'enqueued');
    assert.equal(await f.drain(0), 'checked');
    assert.equal(f.posts.length, 1, 'one send for the first observation');
    assert.deepEqual(f.posts[0], { channel: CHANNELS[slug], text: 'Incident opened. Recorded occurrences: 1.' },
      'the root goes to the channel configured for this slug, outside any thread');
    const [row] = f.rows();
    const receipt = { channel_id: CHANNELS[slug], message_ts: '1796000000.000001' };
    assert.deepEqual({ section_slug: row.section_slug, channel_id: row.channel_id, message_ts: row.message_ts, state: row.state },
      { section_slug: slug, ...receipt, state: 'delivered' }, 'the stored receipt is the configured channel and Slack\'s ts');

    // Replay: the same observation again, from the producer and straight into the outbox, then two more drains.
    assert.equal(await f.produce(impact, ids), 'enqueued');
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(f.env, { waitUntil: task => tasks.push(task) }, { ...ids, section: slug, kind: 'occurrence' });
    await Promise.all(tasks);
    await f.drain(15);
    await f.drain(30);
    assert.equal(f.posts.length, 1, 'a replayed event sends nothing new');
    assert.deepEqual({ channel_id: f.rows()[0].channel_id, message_ts: f.rows()[0].message_ts, occurrence_total: f.rows()[0].occurrence_total },
      { ...receipt, occurrence_total: 1 }, 'and the receipt is unchanged');

    // Recovery: the rules' recovery stage, as an outbox `recovery` observation for the same episode.
    // D5987 records it and nothing more; sectionIncidentRecovery.ts alone recovers an episode.
    const recovery = { ...ids, eventId: `recovery-${audience}` };
    assert.equal(await f.produce({ ...impact, outcome: 'recovery' }, recovery), 'enqueued');
    await f.drain(45);
    assert.equal(await f.produce({ ...impact, outcome: 'recovery' }, recovery), 'enqueued');
    await f.drain(60);
    assert.equal(f.posts.length, 1, 'a producer\'s recovery observation posts nothing');
    assert.deepEqual(f.observations().filter(o => o.kind === 'recovery').map(o => ({ ...o })), [{ episode_id: ids.episodeId, event_id: recovery.eventId, kind: 'recovery' }],
      'the recovery observation is recorded once, on the same episode');
    const done = f.rows()[0];
    assert.deepEqual({ channel_id: done.channel_id, message_ts: done.message_ts, recovered: done.recovered, is_open: done.is_open, state: done.state },
      { ...receipt, recovered: 0, is_open: 1, state: 'delivered' }, 'the episode stays open and keeps its root receipt');
    assert.ok(f.posts.every(p => p.channel === CHANNELS[slug]), 'no other audience\'s channel was written to');
  });
}

test('#5983 an archived, renamed, shared or missing destination sends nothing and leaves a visible ledger state', async t => {
  const slug = 'axalvc-founder-validate';
  const event = { source: 'server_operation', audience: 'founder', section: 'validate', outcome: 'confirmed_impact', occurrences: 1 };
  const others = Object.keys(CHANNELS).filter(s => s !== slug).map(room);
  const cases: Array<[string, (f: ReturnType<typeof fixture>) => void, string]> = [
    ['archived', f => f.setRooms([...others, { ...room(slug), is_archived: true }]), 'destination_unverified'],
    ['renamed', f => f.setRooms([...others, { ...room(slug), name: 'axalvc-founder-validate-old' }]), 'destination_unverified'],
    ['shared in the workspace', f => f.setRooms([...others, { ...room(slug), is_shared: true }]), 'destination_unverified'],
    ['shared through Slack Connect', f => f.setRooms([...others, { ...room(slug), is_ext_shared: true }]), 'destination_unverified'],
    ['pending an external share', f => f.setRooms([...others, { ...room(slug), is_pending_ext_shared: true }]), 'destination_unverified'],
    ['missing from Slack', f => f.setRooms(others), 'destination_unverified'],
    ['missing from the configuration', f => {
      const { [slug]: _gone, ...rest } = CHANNELS;
      f.env.AXAL_SECTION_SLACK_CHANNELS = JSON.stringify(rest);
    }, 'unknown_section'],
  ];
  for (const [name, arrange, reason] of cases) {
    await t.test(name, async st => {
      const f = fixture(st);
      arrange(f);
      assert.equal(await f.produce(event, { episodeId: 'episode-destination', eventId: 'impact', fingerprint: 'fingerprint' }), 'enqueued');
      await f.drain(0);
      assert.equal(f.posts.length, 0, `${name}: no send`);
      assert.equal(f.calls.filter(c => c === '/api/chat.postMessage').length, 0);
      const [row] = f.rows();
      assert.deepEqual({ state: row.state, last_reason: row.last_reason, channel_id: row.channel_id, message_ts: row.message_ts },
        { state: 'pending', last_reason: reason, channel_id: null, message_ts: null }, `${name}: the ledger says why, with no receipt`);
    });
  }
});

test('#5983 raw payloads make zero Slack calls: free text, IDs and URLs never reach the sender', async t => {
  const f = fixture(t);
  const trusted = { source: 'server_operation', audience: 'investor', section: 'axal-vc-fund', outcome: 'confirmed_impact', occurrences: 1 };
  const ids = { episodeId: 'episode-raw', eventId: 'event-raw', fingerprint: 'fingerprint-raw' };
  // Raw values where the rules read codes: dropped before the outbox.
  for (const raw of [
    { ...trusted, source: 'Customer jane@example.test says the page broke' },
    { ...trusted, source: 'browser' },
    { ...trusted, outcome: 'https://app.example.test/deals/42?token=abc' },
    { ...trusted, occurrences: 'user_8b1f2e' },
    { ...trusted, occurrences: Number.NaN },
  ]) assert.equal(await f.produce(raw, ids), 'drop', JSON.stringify(raw));
  // Raw values where the outbox reads identifiers: never stored.
  for (const raw of [
    { episodeId: 'https://app.example.test/x', eventId: 'e', fingerprint: 'f', section: 'axalvc-investor-axal-vc-fund' },
    { episodeId: 'episode', eventId: 'user 42 typed this', fingerprint: 'f', section: 'axalvc-investor-axal-vc-fund' },
    { episodeId: 'episode', eventId: 'e', fingerprint: 'a/b?c=d', section: 'axalvc-investor-axal-vc-fund' },
    { episodeId: 'episode', eventId: 'e', fingerprint: 'f', section: 'axalvc-investor-axal-vc-fund?token=abc' },
    { episodeId: 'episode', eventId: 'e', fingerprint: 'f', section: 'https://app.example.test' },
  ]) {
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(f.env, { waitUntil: task => tasks.push(task) }, { ...raw, kind: 'occurrence' });
    await Promise.all(tasks);
  }
  const tasks: Promise<unknown>[] = [];
  enqueueSectionIncident(f.env, { waitUntil: task => tasks.push(task) },
    { ...ids, section: 'axalvc-investor-axal-vc-fund', kind: 'version', version: 'v1 <script>alert(1)</script>' });
  await Promise.all(tasks);
  assert.deepEqual(f.rows(), [], 'nothing raw was stored');
  assert.equal(await f.drain(0), 'checked');
  assert.deepEqual(f.calls, [], 'the fake Slack was never called');
});

test('#5983 extra raw fields on a trusted event are discarded: the one send carries none of them', async t => {
  const f = fixture(t);
  const raw = ['jane@example.test', 'https://app.example.test/deals/42', 'user_8b1f2e', 'the founder typed this'];
  const event = { source: 'server_operation', audience: 'investor', section: 'axal-vc-fund', outcome: 'confirmed_impact', occurrences: 1,
    detail: raw[3], url: raw[1], userId: raw[2], email: raw[0] };
  assert.equal(await f.produce(event, { episodeId: 'episode-extra', eventId: 'event-extra', fingerprint: 'fingerprint-extra' }), 'enqueued');
  await f.drain(0);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].channel, CHANNELS['axalvc-investor-axal-vc-fund']);
  for (const value of raw) assert.ok(f.bodies.every(b => !b.includes(value)), `"${value}" reached Slack`);
});

test('#5983 security-labelled (restricted) events make zero Slack calls whenever D5680 withholds them', async t => {
  const f = fixture(t);
  const caseId = 'case_FIXTURE0000000001';
  const input: TriageInput = { kind: 'signin', domain: 'authentication', state: 'firing', count: 9, corroborated: true, caseId };
  const policy: TriagePolicy = { approved: true, minimumCount: 3, existenceSensitive: true, genericImpactAllowed: false };
  const grant: TriageGrant = { verified: true, private: true, slackConnect: false, recipientAllowed: true, tenantScopeKnown: true,
    teamMatches: true, purpose: 'restricted-case', domain: 'authentication', caseId, channelId: CHANNELS[SECURITY] };
  let published = 0;
  // The fake sender: whatever D5680 publishes goes to the security section through the verified path.
  const publish = async (_route: string, payload: unknown) => {
    published += 1;
    const sent = await sendVerifiedSection(f.env, SECURITY, JSON.stringify(payload));
    return sent.ok ? { state: 'pending', key: 'a'.repeat(64) } : { state: 'failed' };
  };
  for (const [name, i, p, g] of [
    ['policy not approved', input, { ...policy, approved: false }, grant],
    ['grant unverified', input, policy, { ...grant, verified: false }],
    ['channel not private', input, policy, { ...grant, private: false }],
    ['Slack Connect', input, policy, { ...grant, slackConnect: true }],
    ['recipient not allowed', input, policy, { ...grant, recipientAllowed: false }],
    ['tenant scope unknown', input, policy, { ...grant, tenantScopeKnown: false }],
    ['another team', input, policy, { ...grant, teamMatches: false }],
    ['another domain', input, policy, { ...grant, domain: 'payments' }],
    ['another case', input, policy, { ...grant, caseId: 'case_FIXTURE0000000002' }],
    ['a raw case reference', { ...input, caseId: 'https://app.example.test/case/1' }, policy, { ...grant, caseId: 'https://app.example.test/case/1' }],
    ['below the minimum count', { ...input, count: 1 }, policy, grant],
    ['not corroborated', { ...input, corroborated: false }, policy, grant],
    ['recovery without verified evidence', { ...input, state: 'recovery' }, policy, grant],
    ['generic impact while existence is sensitive', input, { ...policy, genericImpactAllowed: true }, { ...grant, purpose: 'generic-impact' }],
  ] as Array<[string, TriageInput, TriagePolicy, TriageGrant]>) {
    const result = await deliverSecurityTriage5680(i, p, async () => g, publish);
    assert.equal(published, 0, `${name}: D5680 handed a restricted payload to the sender`);
    assert.deepEqual(f.calls, [], `${name}: the fake Slack was called`);
    assert.notEqual(result.state, 'pending', `${name}: withheld, not published`);
  }
});
