/**
 * D9021 (#9021, part of #6006): the producer of Problem discovery's grouping proposals, with a STUBBED model.
 * Off by default and closed without an approved model; venture writers only; one hold on the member's budget;
 * every set stored through `proposeGrouping` under a deterministic key; bounds on members, sources and title;
 * no theme and no alias written. The real migrated schema in memory, the mounted router, real tokens. No live
 * model is reachable from here: the only model is the stub this file installs.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/pain_grouping_producer_9021.test.ts
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import type { DatabaseSync } from 'node:sqlite';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import grouping from '../src/routes/pain_grouping_proposals.ts';
import { MAX_GROUPING_MEMBERS, MAX_GROUPING_SOURCES, MAX_GROUPING_TITLE } from '../src/services/painGroupingProposals.ts';
import {
  MAX_RUN_GROUPINGS, MAX_RUN_QUOTE_USD, PRODUCER_SWITCH, SOURCE_KEY_PREFIX, groupingModel, groupingSourceKey,
  setGroupingModelForTests, type GroupingModelInput,
} from '../src/services/painGroupingProducer.ts';
import { writeSpendLimit } from '../src/services/aiSpendLimit.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { openSchema } from './_schema_once.mjs';

const KEY = ['fixture', 'key', 'for', 'd9021', 'tests'].join('-');
const roles: Record<number, string> = { 10: 'founder', 20: 'founder', 30: 'admin', 40: 'partner', 50: 'investor' };

/**
 * Venture 1 (founder 10): themes 11 and 12 ("Paper forms everywhere" already in 12); interviews 1, 2, 3.
 * Venture 2 (founder 20): interview 9, theme 22. Founder 10 pays a $200 plan, so a $50 monthly allowance.
 */
function seeded(): DatabaseSync {
  const db = openSchema();
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  for (const [id, role, founder] of [[10, 'founder', 1001], [20, 'founder', 1002], [30, 'admin', null], [40, 'partner', null], [50, 'investor', null]] as const) {
    u.run(id, role, `User ${id}`, `user${id}@example.test`, founder);
  }
  db.exec(`
    INSERT INTO projects (id, name, founder_id) VALUES (1, 'Project One', 1001), (2, 'Project Two', 1002);
    INSERT INTO pain_groups (id, project_id, title, sort_order) VALUES (11, 1, 'Slow dispatch', 0), (12, 1, 'Paper forms', 1), (22, 2, 'Theirs', 0);
    INSERT INTO pain_group_aliases (project_id, group_id, phrase_norm, display_phrase) VALUES
      (1, 12, 'paper forms everywhere', 'Paper forms everywhere'), (2, 22, 'theirs', 'Theirs');
    INSERT INTO discovery_interviews (id, project_id, interviewee_name, pains_json, quote_consent) VALUES
      (1, 1, 'Iris Example', '["Dispatch is slow", "We wait on dispatch", "Secret pricing pain"]', 0),
      (2, 1, 'Jon Example', '["Dispatch is slow", "Paper forms everywhere", "Calls get lost"]', 1),
      (3, 1, 'Kim Example', '["we wait on dispatch", "Calls get lost"]', 1),
      (9, 2, 'Other Example', '["Their own pain"]', 1);
    INSERT INTO member_subscription_amounts (subscription_id, user_id, plan_family, amount_cents, currency, interval, interval_count, status)
      VALUES ('sub_fixture_10', 10, 'founder', 20000, 'usd', 'month', 1, 'active');
  `);
  return db;
}

type Stub = { calls: GroupingModelInput[]; answer: (input: GroupingModelInput) => unknown };
/** Install a stubbed model answering `answer`; its calls are recorded. */
function stub(answer: Stub['answer'], over: { quoteUsd?: number; cost?: number; throws?: boolean } = {}): Stub {
  const s: Stub = { calls: [], answer };
  setGroupingModelForTests({
    id: 'stub-grouping-model', quoteUsd: over.quoteUsd ?? 0.05,
    async group(input) {
      s.calls.push(input);
      if (over.throws) throw new Error('stub failure');
      return { groupings: s.answer(input), ...(over.cost === undefined ? {} : { cost_usd: over.cost }) };
    },
  });
  return s;
}
afterEach(() => setGroupingModelForTests(null));

const ON = { [PRODUCER_SWITCH]: 'on' };
async function call(db: DatabaseSync, who: number, method: string, path: string, vars: Record<string, unknown> = ON) {
  const app = new Hono<any>();
  app.route('/api/progress/pain-grouping-proposals', grouping);
  app.onError((error: Error, c) => c.json({ detail: error.message }, error.message === 'Forbidden' ? 403 : 500));
  const token = await new SignJWT({ user_id: who, role: roles[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await withThrownResponses(() => app.request(`/api/progress/pain-grouping-proposals${path}`, { method, headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
    } }, { DB: d1Over(db), JWT_SECRET: KEY, ENVIRONMENT: 'development', ...vars } as any));
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { [console.warn, console.error] = saved; }
}
const produce = (db: DatabaseSync, who = 10, vars: Record<string, unknown> = ON) => call(db, who, 'POST', '/1/produce', vars);

const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n as number;
const proposals = (db: DatabaseSync) => db.prepare('SELECT id, project_id, status, target_group_id, target_title, members_json, source_key FROM pain_grouping_proposals ORDER BY id').all() as any[];
const holds = (db: DatabaseSync) => db.prepare('SELECT user_id, status, included_microusd, topup_microusd, actual_included_microusd, actual_topup_microusd FROM ai_budget_reservations ORDER BY rowid').all() as any[];
const curated = (db: DatabaseSync) => ({
  groups: db.prepare('SELECT id, project_id, title, sort_order FROM pain_groups ORDER BY id').all(),
  aliases: db.prepare('SELECT project_id, group_id, phrase_norm, display_phrase FROM pain_group_aliases ORDER BY project_id, phrase_norm').all(),
});

/** Two sets: the dispatch phrases to theme 11, and "Calls get lost" under a new title. */
const TWO = () => [
  { group_id: 11, phrases: ['Dispatch is slow', 'We wait on dispatch'] },
  { new_title: 'Lost calls', phrases: ['Calls get lost'] },
];

test('the switch is off by default: the trigger refuses and the model is never called, nothing held or stored', async () => {
  for (const vars of [{}, { [PRODUCER_SWITCH]: 'off' }, { [PRODUCER_SWITCH]: 'true' }, { [PRODUCER_SWITCH]: '1' }, { [PRODUCER_SWITCH]: 'ON' }]) {
    const db = seeded();
    const s = stub(TWO);
    const r = await produce(db, 10, vars);
    assert.equal(r.status, 403, JSON.stringify(vars));
    assert.equal(r.body.error, 'producer_off');
    assert.equal(s.calls.length, 0, 'no model call with the switch off');
    assert.equal(count(db, 'pain_grouping_proposals'), 0);
    assert.equal(count(db, 'ai_budget_reservations'), 0, 'no hold with the switch off');
  }
});

test('with the switch on and no approved model the trigger fails closed; a model with no positive quote under the cap is not configured', async () => {
  const db = seeded();
  const none = await produce(db);
  assert.equal(none.status, 503);
  assert.equal(none.body.error, 'producer_unconfigured');
  assert.equal(groupingModel(), null, 'production has no model');
  for (const quoteUsd of [0, -1, Number.NaN, MAX_RUN_QUOTE_USD + 0.01]) {
    const s = stub(TWO, { quoteUsd });
    const r = await produce(db);
    assert.equal(r.status, 503, String(quoteUsd));
    assert.equal(r.body.error, 'producer_unconfigured');
    assert.equal(s.calls.length, 0, 'an unmetered or over-cap model is never called');
  }
  const at = stub(TWO, { quoteUsd: MAX_RUN_QUOTE_USD });
  assert.notEqual(groupingModel(), null, 'a quote at the cap is configured');
  assert.equal(at.calls.length, 0);
  assert.equal(count(db, 'pain_grouping_proposals'), 0);
  assert.equal(count(db, 'ai_budget_reservations'), 0);
});

test('AI switched off platform-wide refuses before any hold or call', async () => {
  const db = seeded();
  const s = stub(TWO);
  const r = await produce(db, 10, { ...ON, AI_SPEND: { get: async () => '1' } });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'kill_switch');
  assert.equal(s.calls.length, 0);
  assert.equal(count(db, 'ai_budget_reservations'), 0);
});

test('with the switch on and a stub, proposals are stored and read back from GET, and a second run stores none twice', async () => {
  const db = seeded();
  const s = stub(TWO);
  const first = await produce(db);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.stored.length, 2);
  assert.deepEqual(first.body.replayed, []);
  assert.equal(s.calls.length, 1);

  const read = await call(db, 10, 'GET', '/1');
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.proposals.map((p: any) => [p.id, p.status, p.target_group_id, p.target_title,
    p.members.map((m: any) => [m.phrase, m.sources.map((x: any) => x.interview_id)])]), [
    [first.body.stored[0], 'pending', 11, 'Slow dispatch', [['Dispatch is slow', [1, 2]], ['We wait on dispatch', [1, 3]]]],
    [first.body.stored[1], 'pending', null, 'Lost calls', [['Calls get lost', [2, 3]]]],
  ]);
  for (const p of proposals(db)) {
    assert.ok(p.source_key.startsWith(SOURCE_KEY_PREFIX), 'every stored set carries the producer\'s key');
    assert.equal(p.project_id, 1);
  }

  // The same answer in another order, with another casing: the same sets, so the same keys.
  s.answer = () => [
    { new_title: '  lost   CALLS ', phrases: ['calls get lost'] },
    { group_id: 11, phrases: ['we wait on dispatch', 'DISPATCH IS SLOW'] },
  ];
  const again = await produce(db);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.stored, [], 'a replay stores nothing');
  assert.deepEqual([...again.body.replayed].sort(), [...first.body.stored].sort(), 'it answers the proposals already stored');
  assert.equal(count(db, 'pain_grouping_proposals'), 2);

  // A set a writer discarded is not proposed again.
  const discard = await call(db, 10, 'POST', `/1/${first.body.stored[1]}/discard`);
  assert.equal(discard.status, 200);
  const third = await produce(db);
  assert.deepEqual(third.body.stored, []);
  assert.equal(count(db, 'pain_grouping_proposals'), 2);
  assert.equal(proposals(db)[1].status, 'discarded');
});

test('the source key is deterministic: member and source order do not change it, a different target or member does', async () => {
  const a = await groupingSourceKey({ group_id: 11 }, [{ norm: 'b', interview_ids: [3, 1] }, { norm: 'a', interview_ids: [2] }]);
  const b = await groupingSourceKey({ group_id: 11 }, [{ norm: 'a', interview_ids: [2] }, { norm: 'b', interview_ids: [1, 3] }]);
  assert.equal(a, b);
  assert.match(a, /^pgp:v1:[0-9a-f]{64}$/);
  assert.ok(a.length <= 120, 'within the ingress key cap');
  assert.notEqual(a, await groupingSourceKey({ group_id: 12 }, [{ norm: 'a', interview_ids: [2] }, { norm: 'b', interview_ids: [1, 3] }]));
  assert.notEqual(a, await groupingSourceKey({ group_id: 11 }, [{ norm: 'a', interview_ids: [2] }, { norm: 'b', interview_ids: [1] }]));
  assert.notEqual(a, await groupingSourceKey({ group_id: 11 }, [{ norm: 'a', interview_ids: [2] }]));
  assert.equal(await groupingSourceKey({ new_title: 'Lost  Calls' }, [{ norm: 'a', interview_ids: [1] }]),
    await groupingSourceKey({ new_title: ' lost calls ' }, [{ norm: 'a', interview_ids: [1] }]));
  assert.notEqual(await groupingSourceKey({ new_title: 'Lost calls' }, [{ norm: 'a', interview_ids: [1] }]),
    await groupingSourceKey({ new_title: 'Lost call' }, [{ norm: 'a', interview_ids: [1] }]));
});

test('no proposal writes a theme or an alias, an existing-theme set or a new-title set alike', async () => {
  const db = seeded();
  const before = curated(db);
  const activity = count(db, 'activity_logs');
  stub(TWO);
  const r = await produce(db);
  assert.equal(r.status, 200);
  assert.equal(r.body.stored.length, 2);
  assert.deepEqual(curated(db), before, 'no theme and no alias was written');
  assert.equal(count(db, 'activity_logs'), activity, 'no activity row either');
  assert.ok(proposals(db).every((p) => p.status === 'pending'));
});

test('only the venture\'s writers run it: a partner, an investor and another venture\'s founder are refused with no call', async () => {
  for (const who of [40, 50, 20]) {
    const db = seeded();
    const s = stub(TWO);
    const r = await produce(db, who);
    assert.equal(r.status, 403, String(who));
    assert.equal(r.body.error, 'forbidden');
    assert.equal(s.calls.length, 0);
    assert.equal(count(db, 'pain_grouping_proposals'), 0);
    assert.equal(count(db, 'ai_budget_reservations'), 0);
  }
  const db = seeded();
  stub(TWO);
  const admin = await produce(db, 30);
  assert.equal(admin.status, 200, 'an admin is a writer');
  assert.equal(admin.body.stored.length, 2);
  const missing = await call(db, 10, 'POST', '/999/produce');
  assert.equal(missing.status, 404);
});

test('the model reads only the unassigned phrases\' wording and the venture\'s themes, never an interview or a name', async () => {
  const db = seeded();
  db.exec(`INSERT INTO discovery_interviews (id, project_id, interviewee_name, pains_json, quote_consent, kind)
    VALUES (4, 1, 'Team Meeting', '["Team meeting pain"]', 1, 'conversation')`);
  const s = stub(() => []);
  const r = await produce(db);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stored, []);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0], {
    phrases: [{ phrase: 'Dispatch is slow' }, { phrase: 'We wait on dispatch' }, { phrase: 'Secret pricing pain' }, { phrase: 'Calls get lost' }],
    themes: [{ group_id: 11, title: 'Slow dispatch' }, { group_id: 12, title: 'Paper forms' }],
  });
  assert.doesNotMatch(JSON.stringify(s.calls[0]), /Example|interview|Their own pain|Theirs|Team meeting/, 'a conversation is not an interview');
});

test('with nothing unassigned there is no hold and no call', async () => {
  const db = seeded();
  db.exec(`UPDATE discovery_interviews SET pains_json = '["Paper forms everywhere"]' WHERE project_id = 1`);
  const s = stub(TWO);
  const r = await produce(db);
  assert.equal(r.status, 200);
  assert.equal(r.body.called, false);
  assert.equal(s.calls.length, 0);
  assert.equal(count(db, 'ai_budget_reservations'), 0);
});

test('the model\'s answer is bounded: phrases it invents, assigned phrases, foreign themes, two targets, and a title over the cap', async () => {
  const db = seeded();
  const long = `${'Very long title '.repeat(20)}end`;
  stub(() => [
    { group_id: 22, phrases: ['Dispatch is slow'] },                                   // 0: another venture's theme
    { group_id: 11, new_title: 'Both', phrases: ['Dispatch is slow'] },                // 1: two targets
    { phrases: ['Dispatch is slow'] },                                                 // 2: no target
    { new_title: '   ', phrases: ['Dispatch is slow'] },                               // 3: a blank title
    { group_id: 11, phrases: ['Made up phrase', 'Paper forms everywhere', 'Their own pain'] }, // 4: nothing it may name
    { new_title: long, phrases: ['Dispatch is slow', 'Made up phrase'] },              // 5: stored, cut, invented phrase dropped
    { group_id: 11, phrases: ['dispatch is slow', 'We wait on dispatch'] },            // 6: "Dispatch is slow" already went to set 5
    'not a set',                                                                       // 7
  ]);
  const r = await produce(db);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.skipped, [
    { index: 0, reason: 'unknown_theme' }, { index: 1, reason: 'invalid_target' }, { index: 2, reason: 'invalid_target' },
    { index: 3, reason: 'invalid_target' }, { index: 4, reason: 'no_members' }, { index: 7, reason: 'invalid_target' },
  ]);
  assert.equal(r.body.stored.length, 2);
  const [cut, rest] = proposals(db);
  assert.equal(cut.target_title, long.slice(0, MAX_GROUPING_TITLE).trim());
  assert.ok(cut.target_title.length <= MAX_GROUPING_TITLE);
  assert.deepEqual(JSON.parse(cut.members_json).map((m: any) => m.phrase), ['Dispatch is slow'], 'an invented phrase is dropped');
  assert.deepEqual(JSON.parse(rest.members_json).map((m: any) => m.phrase), ['We wait on dispatch'], 'one target per phrase per run');
  assert.equal(rest.target_group_id, 11);

  // A title that differs only past the cap is the same set: the key is taken on the cut title.
  stub(() => [{ new_title: `${long} but longer still`, phrases: ['Dispatch is slow'] }]);
  const again = await produce(db);
  assert.deepEqual(again.body.stored, [], 'the same cut title replays');
  assert.deepEqual(again.body.replayed, [cut.id]);
});

test(`a set of more than ${MAX_GROUPING_MEMBERS} phrases, or drawing on more than ${MAX_GROUPING_SOURCES} interviews, is skipped whole; at the limits it is stored`, async () => {
  const db = seeded();
  const many = Array.from({ length: MAX_GROUPING_MEMBERS + 1 }, (_, i) => `Pain number ${i + 1}`);
  db.prepare('INSERT INTO discovery_interviews (id, project_id, interviewee_name, pains_json, quote_consent) VALUES (?, 1, ?, ?, 1)')
    .run(100, 'Many Example', JSON.stringify(many));
  const ins = db.prepare('INSERT INTO discovery_interviews (id, project_id, interviewee_name, pains_json, quote_consent) VALUES (?, 1, ?, ?, 1)');
  for (let i = 0; i < MAX_GROUPING_SOURCES + 1; i++) ins.run(200 + i, `Wide ${i}`, JSON.stringify([i < MAX_GROUPING_SOURCES ? 'Said by thirty' : 'Other', 'Said by thirty one']));
  stub(() => [
    { new_title: 'Too many', phrases: many },
    { new_title: 'Too wide', phrases: ['Said by thirty one'] },
    { new_title: 'At the source limit', phrases: ['Said by thirty'] },
    { new_title: 'At the member limit', phrases: many.slice(0, MAX_GROUPING_MEMBERS) },
  ]);
  const r = await produce(db);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.skipped, [{ index: 0, reason: 'too_many_members' }, { index: 1, reason: 'too_many_sources' }]);
  const stored = proposals(db);
  assert.deepEqual(stored.map((p) => p.target_title), ['At the source limit', 'At the member limit']);
  assert.equal(JSON.parse(stored[0].members_json)[0].interview_ids.length, MAX_GROUPING_SOURCES);
  assert.equal(JSON.parse(stored[1].members_json).length, MAX_GROUPING_MEMBERS);
});

test(`one run stores at most ${MAX_RUN_GROUPINGS} sets`, async () => {
  const db = seeded();
  const phrases = Array.from({ length: MAX_RUN_GROUPINGS + 2 }, (_, i) => `Run pain ${i + 1}`);
  db.prepare('INSERT INTO discovery_interviews (id, project_id, interviewee_name, pains_json, quote_consent) VALUES (50, 1, ?, ?, 1)')
    .run('Run Example', JSON.stringify(phrases));
  stub(() => phrases.map((p) => ({ new_title: `Theme for ${p}`, phrases: [p] })));
  const r = await produce(db);
  assert.equal(r.body.stored.length, MAX_RUN_GROUPINGS);
  assert.deepEqual(r.body.skipped, [{ index: MAX_RUN_GROUPINGS, reason: 'over_run_limit' }, { index: MAX_RUN_GROUPINGS + 1, reason: 'over_run_limit' }]);
  assert.equal(count(db, 'pain_grouping_proposals'), MAX_RUN_GROUPINGS);
});

test('the spend cap is honoured: a member\'s spend limit or an empty allowance refuses the hold, and the model is never called', async () => {
  {
    const db = seeded();
    const env = { DB: d1Over(db) } as any;
    await writeSpendLimit(env, 10, 10_000, { 50: false, 80: false, 100: false });
    const s = stub(TWO, { quoteUsd: 0.05 });
    const r = await produce(db);
    assert.equal(r.status, 402);
    assert.equal(r.body.error, 'spend_limit');
    assert.equal(s.calls.length, 0, 'a refused hold calls nothing');
    assert.equal(count(db, 'pain_grouping_proposals'), 0, 'and stores nothing');
    assert.equal(count(db, 'ai_budget_reservations'), 0, 'and holds nothing');
  }
  {
    const db = seeded();
    db.exec('DELETE FROM member_subscription_amounts');
    const s = stub(TWO);
    const r = await produce(db);
    assert.equal(r.status, 402);
    assert.equal(r.body.error, 'budget_user_month');
    assert.equal(s.calls.length, 0);
    assert.equal(count(db, 'pain_grouping_proposals'), 0);
  }
  {
    const db = seeded();
    db.exec("INSERT INTO member_ai_pauses (user_id, reason, paused_by) VALUES (10, 'Fixture pause for the test', 30)");
    const s = stub(TWO);
    const r = await produce(db);
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'ai_paused');
    assert.equal(s.calls.length, 0);
  }
});

test('a run is held at the model\'s quote and settled at its reported cost, never above the quote; a failed call is refunded and stores nothing', async () => {
  {
    const db = seeded();
    stub(TWO, { quoteUsd: 0.05, cost: 0.02 });
    assert.equal((await produce(db)).status, 200);
    const [h] = holds(db);
    assert.equal(h.user_id, 10);
    assert.equal(h.included_microusd + h.topup_microusd, 50_000, 'held at the quote');
    assert.equal(h.status, 'settled');
    assert.equal(h.actual_included_microusd + h.actual_topup_microusd, 20_000, 'charged what it reported');
  }
  {
    const db = seeded();
    stub(TWO, { quoteUsd: 0.05, cost: 9 });
    assert.equal((await produce(db)).status, 200);
    const [h] = holds(db);
    assert.equal(h.status, 'settled');
    assert.equal(h.actual_included_microusd + h.actual_topup_microusd, 50_000, 'never more than the quote');
  }
  {
    const db = seeded();
    stub(TWO, { quoteUsd: 0.05 });
    assert.equal((await produce(db)).status, 200);
    const [h] = holds(db);
    assert.equal(h.actual_included_microusd + h.actual_topup_microusd, 50_000, 'no reported cost is charged at the quote');
  }
  {
    const db = seeded();
    const s = stub(TWO, { throws: true });
    const r = await produce(db);
    assert.equal(r.status, 502);
    assert.equal(r.body.error, 'producer_failed');
    assert.equal(s.calls.length, 1);
    assert.equal(count(db, 'pain_grouping_proposals'), 0);
    const [h] = holds(db);
    assert.equal(h.status, 'refunded');
    assert.equal((h.actual_included_microusd ?? 0) + (h.actual_topup_microusd ?? 0), 0, 'nothing charged');
  }
  {
    const db = seeded();
    stub(() => ({ not: 'a list' }));
    const r = await produce(db);
    assert.equal(r.status, 502);
    assert.equal(r.body.error, 'producer_unreadable');
    assert.equal(count(db, 'pain_grouping_proposals'), 0);
  }
});
