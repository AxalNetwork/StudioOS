// D4594 part 3 (#4594) — hosted Stage A's pure half (`stageARun.mjs`).
//   1. names are the run's own, and a non-run id is refused;
//   2. the rendered config: flat, workers.dev, no route, no cron, no browser, no service, every identity the run's;
//      it passes the real #4566 preflight as `isolated` with a matching observation, and NOT otherwise;
//   3. `checkFlat` refuses every way the config could reach production;
//   4. `reconcile` fails on a pending hold, a duplicate, settled ≠ charged, a live run, no proposal or a failed read.
//
//   node --test scripts/lib/stageARun.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CEILINGS, EXPECTED_WRITES, SKILL_RUNTIME_VARS, SPEND_READS, SPEND_SOURCE, STAGE_A_ENV, STAGE_A_VARS, TEARDOWN, ceilingsVerdict, checkFlat,
  compareWrites, envView, extraSeed, fixtureIds, reconcile, renderFlat, skillRunVerdict, skillSeed, snapshotOf, snapshotSql, spendVerdict,
  stageANames, stageASections, thenTeardown, timeLimit, toCreate, withinLimit,
} from './stageARun.mjs';
import { buildFresh, postCutoffMigrations } from '../check-baseline-drift.mjs';
import { runMark, seedStatements, toSqlFile } from './agentSyntheticFixtures.mjs';
import { preflight } from './previewIsolation.mjs';
import { parseToml } from './branchConfig.mjs';

const TOML = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const RUN = 'abc123';
const IDS = { d1: '11111111-2222-3333-4444-555555555555', kv: { TOKENS: 'a'.repeat(32), RATE_LIMITS: 'b'.repeat(32), OAUTH_KV: 'c'.repeat(32) } };
const rendered = () => stageASections(TOML, RUN, IDS);
const observation = (r, over = {}) => {
  const t = toCreate(r);
  return {
    taken_at: '2026-11-13T00:00:00Z', account_permissions: ['d1:read'], worker: r.names.worker,
    d1: { DB: { database_id: IDS.d1, database_name: r.names.d1.name } }, kv: IDS.kv,
    queues: t.queues, workflows: t.workflows, r2: t.buckets, secrets: ['JWT_SECRET'], vars: {}, inference: 'stub', browser: 'unused',
    ...over,
  };
};

test('names: every resource carries the run, and a non-run id is refused', () => {
  const n = stageANames(RUN);
  assert.equal(n.worker, 'studioos-s4594-abc123');
  assert.deepEqual(n.d1, { id: 'abc123-src', name: 'studioos-rehearsal-abc123-src' }, 'a #4591 rehearsal side, so migrate-d1 --rehearsal provisions it');
  assert.equal(n.queue('studioos-agent-queue-preview'), 'studioos-agent-queue-s4594-abc123');
  assert.equal(n.queue('studioos-agent-queue-preview-dlq'), 'studioos-agent-queue-s4594-abc123-dlq');
  assert.equal(n.workflow('studioos-agent-task-preview'), 'studioos-agent-task-s4594-abc123');
  assert.equal(n.bucket('studioos-files-preview'), 'studioos-files-s4594-abc123');
  assert.throws(() => n.queue('studioos-agent-queue'), /not a preview queue/, 'production\'s queue name is never renamed into the run');
  for (const bad of ['', 'ABC123', 'abc', 'a'.repeat(21), 'abc-12', "abc'1", undefined]) assert.throws(() => stageANames(bad), /run id/, String(bad));
  // The routes a hosted run calls look an agent, a task and a skill up by 32 hex digits and answer 404 to anything else (D4594 part 5).
  const ids = fixtureIds(RUN);
  assert.equal(ids.sponsorEmail, 'syn-abc123-t0@synthetic.invalid');
  for (const k of ['agentUid', 'taskUid', 'skillUid']) assert.match(ids[k], /^[a-f0-9]{32}$/, k);
  assert.equal(new Set([ids.agentUid, ids.taskUid, ids.skillUid]).size, 3, 'three different rows');
  const other = fixtureIds('abc124');
  for (const k of ['agentUid', 'taskUid', 'skillUid']) assert.notEqual(ids[k].slice(0, 20), other[k].slice(0, 20), `${k}: another run has another mark`);
});

test('the config: flat, on workers.dev, no route, no cron, no browser, every identity the run\'s, the engine and the stub on', () => {
  const r = rendered();
  const flat = renderFlat(r);
  assert.equal(checkFlat(flat, TOML), true);
  const { root, sections } = parseToml(flat);
  assert.equal(root.get('name'), '"studioos-s4594-abc123"');
  assert.equal(root.get('workers_dev'), 'true');
  assert.ok(!sections.some((s) => /^(routes|services|tail_consumers|browser|vectorize|analytics_engine_datasets|assets)$/.test(s.name) || s.name.startsWith('env.')), 'nothing that routes, calls out or shares a store');
  assert.equal(sections.find((s) => s.name === 'triggers').kv.get('crons'), '[]');
  const vars = sections.find((s) => s.name === 'vars').kv;
  for (const [k, v] of Object.entries(STAGE_A_VARS)) assert.equal(vars.get(k), JSON.stringify(v), k);
  assert.ok(!sections.some((s) => s.name === 'durable_objects.bindings' && s.kv.has('script_name')), 'no other Worker\'s Durable Object');
  // D7147 part 2: staging has no meeting-bot binding, so there is none to drop; one added back is still dropped.
  assert.ok(!r.dropped.includes('durable_objects.bindings:MEETING_BOT_CONTAINER'));
  const PIPE = '[[env.preview.durable_objects.bindings]]\nname       = "PIPELINE_ROOM"';
  assert.equal(TOML.split(PIPE).length, 2);
  const withBot = stageASections(TOML.replace(PIPE, '[[env.preview.durable_objects.bindings]]\nname = "MEETING_BOT_CONTAINER"\nclass_name = "MeetingBotContainer"\nscript_name = "studioos-meeting-bot-preview"\n\n' + PIPE), RUN, IDS);
  assert.ok(withBot.dropped.includes('durable_objects.bindings:MEETING_BOT_CONTAINER'));
  assert.ok(r.dropped.includes('browser') && r.dropped.includes('triggers'));
  const plan = toCreate(r);
  assert.equal(plan.d1, 'studioos-rehearsal-abc123-src');
  for (const name of [...plan.queues, ...plan.workflows, ...plan.buckets]) assert.match(name, /-s4594-abc123(-dlq)?$/, name);
  assert.ok(plan.queues.includes('studioos-agent-queue-s4594-abc123-dlq'), 'the agent DLQ is the run\'s own');
  assert.throws(() => stageASections(TOML, RUN, { ...IDS, d1: 'REPLACE_WITH_PREVIEW_D1_ID' }), /database id/);
  assert.throws(() => stageASections(TOML, RUN, { ...IDS, kv: { TOKENS: 'x' } }), /no namespace was created/);
});

test('the real #4566 preflight: isolated with a matching observation, and nothing less otherwise', () => {
  const r = rendered();
  const view = envView(TOML, r);
  assert.equal(preflight(view, { env: STAGE_A_ENV, observed: observation(r) }).verdict, 'isolated');
  // Mutation checked: the inference stub not observed, an outbound secret, a queue not seen, a missing permission list.
  assert.equal(preflight(view, { env: STAGE_A_ENV, observed: observation(r, { inference: 'live' }) }).verdict, 'unsafe');
  assert.equal(preflight(view, { env: STAGE_A_ENV, observed: observation(r, { secrets: ['JWT_SECRET', 'RESEND_API_KEY'] }) }).verdict, 'unsafe');
  assert.equal(preflight(view, { env: STAGE_A_ENV, observed: observation(r, { queues: [] }) }).verdict, 'unsafe');
  assert.equal(preflight(view, { env: STAGE_A_ENV, observed: observation(r, { account_permissions: undefined }) }).verdict, 'unverified');
  assert.equal(preflight(view, { env: STAGE_A_ENV, observed: null }).verdict, 'unverified');
});

test('checkFlat refuses every way the config could reach production', () => {
  const flat = renderFlat(rendered());
  const refuse = (text, re) => assert.throws(() => checkFlat(text, TOML), re);
  refuse(`${flat}\n[[routes]]\npattern = "axal.vc"\ncustom_domain = true\n`, /route/);
  refuse(flat.replace('APP_URL = "https://studioos-s4594-abc123.workers.dev"', 'APP_URL = "https://axal.vc"'), /axal\.vc host/);
  refuse(flat.replace('workers_dev = true', 'workers_dev = false'), /workers\.dev/);
  refuse(flat.replace('crons = []', 'crons = ["* * * * *"]'), /crons/);
  refuse(`${flat}\n[browser]\nbinding = "BROWSER"\n`, /shared or outbound/);
  refuse(`${flat}\n[[services]]\nbinding = "HQ"\nservice = "studioos"\n`, /shared or outbound/);
  refuse(`${flat}\n[env.production]\nname = "x"\n`, /\[env\.\*\]/);
  refuse(flat.replace('name = "studioos-s4594-abc123"', 'name = "studioos"'), /production's studioos/);
  // A production identity read from wrangler.toml itself, never a hard-coded list.
  const prodQueue = /\[\[env\.production\.queues\.producers\]\][\s\S]*?queue\s*=\s*"([^"]+)"/.exec(TOML)[1];
  refuse(flat.replace('"studioos-agent-queue-s4594-abc123"', JSON.stringify(prodQueue)), /names production's/);
  const prodDb = /\[\[env\.production\.d1_databases\]\][\s\S]*?database_id\s*=\s*"([^"]+)"/.exec(TOML)[1];
  refuse(flat.replace(IDS.d1, prodDb), /names production's/);
});

test('the extra seed: the sponsor\'s plan and the licence cap row only, synthetic and bound', () => {
  const s = extraSeed(RUN);
  assert.equal(s.length, 2);
  for (const x of s) assert.deepEqual(x.args, ['syn-abc123-t0@synthetic.invalid']);
  assert.throws(() => extraSeed("x'; DROP TABLE users; --"), /run id/);
});

test('reconcile: one proposal and one settled hold per key, settled equals charged, no pending hold, no live run', () => {
  const good = {
    holds: [{ idempotency_key: 'agent:r1:run', status: 'settled', actual: 120 }, { idempotency_key: 'k2', status: 'settled', actual: 80 }],
    usage: [{ id: 1, charged_microusd: 120 }, { id: 2, charged_microusd: 80 }],
    proposals: [{ uid: 'p1', run_key: 'agent:r1' }, { uid: 'p2', run_key: 'manual:1' }],
    runs: [{ uid: 'r1', status: 'done' }],
  };
  const ok = reconcile(good);
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual([ok.counts.settled_microusd, ok.counts.charged_microusd, ok.counts.proposals], [200, 200, 2]);
  const bad = (over, re) => { const v = reconcile({ ...good, ...over }); assert.equal(v.ok, false); assert.match(v.reason, re); };
  bad({ holds: [...good.holds, { idempotency_key: 'k3', status: 'pending', actual: 0 }] }, /pending/);
  bad({ proposals: [...good.proposals, { uid: 'p3', run_key: 'agent:r1' }] }, /more than one proposal/);
  bad({ holds: [...good.holds, { idempotency_key: 'k2', status: 'settled', actual: 0 }] }, /settled more than once/);
  bad({ usage: [{ id: 1, charged_microusd: 999 }] }, /settled 200 is not charged 999/);
  bad({ runs: [{ uid: 'r1', status: 'running' }] }, /still live/);
  bad({ proposals: [] }, /no proposal/);
  assert.equal(reconcile({ ...good, usage: null }).ok, false, 'a failed read is a failure, never a pass');
});

test('the ceilings are the owner\'s decision 2 = A', () => {
  assert.deepEqual({ ...CEILINGS }, { wallClockMs: 3_600_000, d1RowsWritten: 1000, modelSpendMicrousd: 0, lifecyclesPerPath: 1 });
});

test('#4555 pass: the SDK variable is the redeploy\'s only change, and the flat config still passes checkFlat', () => {
  const plain = renderFlat(stageASections(TOML, RUN, IDS));
  const sdk = renderFlat(stageASections(TOML, RUN, IDS, { skillRuntime: true }));
  assert.equal(checkFlat(sdk, TOML), true);
  const a = plain.split('\n'); const b = sdk.split('\n');
  const added = b.filter((l) => !a.includes(l));
  assert.deepEqual(added, ['AGENT_SKILL_RUNTIME = "cloudflare_sdk"'], 'one line differs, and no identity');
  assert.deepEqual(a.filter((l) => !b.includes(l)), []);
  assert.deepEqual({ ...SKILL_RUNTIME_VARS }, { AGENT_SKILL_RUNTIME: 'cloudflare_sdk' });
  assert.doesNotMatch(plain, /AGENT_SKILL_RUNTIME/, 'off unless the pass asks for it');
});

test('#4555 pass: the seed lands on the committed schema with foreign keys on, and pins version 1 to the agent', () => {
  const ROOT = new URL('../../', import.meta.url).pathname;
  const db = buildFresh(readFileSync(new URL('../../cloudflare-worker/sql/schema_baseline.sql', import.meta.url), 'utf8'), postCutoffMigrations(ROOT).map((m) => m.sql));
  try {
    db.exec(toSqlFile([...seedStatements({ run: RUN, tenants: 1, agentsPerTenant: 1, tasksPerAgent: 2 }), ...extraSeed(RUN), ...skillSeed(RUN)]));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const link = db.prepare(`SELECT l.version, s.status, s.scope, s.uid, a.uid AS agent FROM agent_skill_links l
      JOIN agent_skills s ON s.id = l.skill_id JOIN team_agents a ON a.id = l.agent_id`).all();
    assert.deepEqual(link.map((r) => ({ ...r })), [{ version: 1, status: 'published', scope: 'hq', uid: fixtureIds(RUN).skillUid, agent: fixtureIds(RUN).agentUid }]);
    const v = db.prepare('SELECT version, roles_json FROM agent_skill_versions').get();
    assert.deepEqual([v.version, JSON.parse(v.roles_json)], [1, ['ceo']], 'the agent\'s own role (fixture agent 0 is the ceo)');
    for (const x of skillSeed(RUN)) for (const a of x.args) assert.ok(/abc123|synthetic|Synthetic/.test(String(a)) || String(a).startsWith(runMark(RUN)), 'every value is synthetic');
  } finally { db.close(); }
  assert.throws(() => skillSeed("x'; --"), /run id/);
});

test('#4555 pass: a skill run\'s verdict needs one usage row on the pinned version and the runtime it asked for', () => {
  const one = [{ skill_version: 1 }];
  assert.deepEqual(skillRunVerdict({ event: {}, usage: one, want: 'legacy' }), { ok: true, reason: null, runtime: 'legacy', fallback: null });
  const sdk = skillRunVerdict({ event: { skill_runtime: { runtime: 'cloudflare_sdk', fallback: null } }, usage: one, want: 'cloudflare_sdk' });
  assert.equal(sdk.ok, true); assert.equal(sdk.runtime, 'cloudflare_sdk');
  const fell = skillRunVerdict({ event: { skill_runtime: { runtime: 'legacy', fallback: 'sdk_error' } }, usage: one, want: 'cloudflare_sdk' });
  assert.deepEqual([fell.ok, fell.fallback], [true, 'sdk_error'], 'a recorded fallback is a result, reported as such');
  const bad = (x, re) => { const v = skillRunVerdict(x); assert.equal(v.ok, false); assert.match(v.reason, re); };
  bad({ event: {}, usage: one, want: 'cloudflare_sdk' }, /names no runtime/);
  bad({ event: { skill_runtime: { runtime: 'cloudflare_sdk' } }, usage: one, want: 'legacy' }, /asked for legacy/);
  bad({ event: {}, usage: [{ skill_version: 2 }], want: 'legacy' }, /not the pinned 1/);
  bad({ event: {}, usage: [...one, ...one], want: 'legacy' }, /2 usage rows/);
  bad({ event: null, usage: one, want: 'legacy' }, /could not be read/);
});

// ── D10414: the three ceilings are read, not stated ─────────────────────────

/** A clock and one timer that only move when told to. */
function fakeTime() {
  let t = 1000; let pending = null;
  return {
    now: () => t,
    timer: (fn, ms) => { pending = { fn, at: t + ms }; return pending; },
    clear: (h) => { if (pending === h) pending = null; },
    /** Time passes; the timer fires if it is due (`held`: a synchronous step kept it from firing). */
    pass(ms, { held = false } = {}) { t += ms; if (!held && pending && pending.at <= t) { const p = pending; pending = null; p.fn(); } },
    armed: () => pending !== null,
  };
}
const MIN = 60_000;

test('time: a budget is the smaller of the cap and what is left, and never 0, which a spawn reads as no limit', () => {
  const c = fakeTime();
  const l = timeLimit({ limitMs: CEILINGS.wallClockMs, now: c.now });
  assert.equal(l.budget(5000, 'x'), 5000);
  c.pass(59 * MIN);
  assert.deepEqual([l.left(), l.budget(Infinity, 'x'), l.budget(10 * MIN, 'x')], [MIN, MIN, MIN]);
  c.pass(MIN - 0.5);
  assert.throws(() => l.budget(Infinity, 'the deploy'), /60-minute ceiling ran out before the deploy/, 'under a millisecond is nothing, not 0');
  c.pass(5 * MIN);
  assert.equal(l.left(), 0);
});

test('time: a step that outlives the ceiling is aborted and teardown still runs, on its own allowance', async () => {
  const c = fakeTime();
  const l = timeLimit({ limitMs: CEILINGS.wallClockMs, now: c.now });
  const seen = [];
  const ran = thenTeardown(async () => {
    await withinLimit('create', l, () => { c.pass(50 * MIN); seen.push('create'); }, c);
    const stuck = withinLimit('workflow_path', l, () => new Promise(() => {}), c);
    await Promise.resolve();
    c.pass(10 * MIN);
    await stuck;
    seen.push('a step after the ceiling');
  }, () => {
    const own = timeLimit({ limitMs: TEARDOWN.allowanceMs, now: c.now });
    seen.push(`teardown ${own.budget(TEARDOWN.perCallMs, 'a delete')}`);
    c.pass(TEARDOWN.allowanceMs);
    assert.throws(() => own.budget(TEARDOWN.perCallMs, 'the next delete'), /ran out/, 'and it is bounded');
  });
  const { error, teardownError } = await ran;
  assert.match(error.message, /wall-clock ceiling ran out/);
  assert.equal(teardownError, null);
  assert.deepEqual(seen, ['create', `teardown ${2 * MIN}`]);
  await assert.rejects(withinLimit('later', l, () => seen.push('later'), c), /ran out before later/);
  assert.equal(seen.includes('later'), false, 'no step starts after the ceiling');
});

test('time: a synchronous step that finished late fails; a step\'s own error and its timer are kept straight', async () => {
  const c = fakeTime();
  const l = timeLimit({ limitMs: 10 * MIN, now: c.now });
  await assert.rejects(withinLimit('s', l, () => { throw new Error('its own'); }, c), /^Error: its own$/);
  assert.equal(await withinLimit('s', l, () => 7, c), 7);
  assert.equal(c.armed(), false, 'the timer is cleared');
  await assert.rejects(withinLimit('s', l, () => { c.pass(11 * MIN, { held: true }); return 7; }, c), /ceiling ran out/);
  const both = await thenTeardown(() => { throw new Error('body'); }, () => { throw new Error('down'); });
  assert.deepEqual([both.error.message, both.teardownError.message], ['body', 'down']);
});

const USAGE = [
  { id: 1, guard_for: null, prompt_tokens: 40, completion_tokens: 10, est_cost_usd: 0.0000342, charged_microusd: 35, reservation_uid: 'h1', stub: 1 },
  { id: 2, guard_for: 1, prompt_tokens: 0, completion_tokens: 0, est_cost_usd: 0, charged_microusd: 0, reservation_uid: 'h1', stub: 0 },
];
const HOLDS = [{ uid: 'h1', status: 'settled', actual: 35 }];

test('spend: 0 real beside the synthetic charge, with its one source named', () => {
  const v = spendVerdict({ usage: USAGE, holds: HOLDS });
  assert.deepEqual(v, { model_spend_microusd: 0, synthetic_charge_microusd: 35, source: SPEND_SOURCE, sources_read: 1, usage_rows: 2, stub_rows: 1, ok: true, reason: null });
  assert.match(v.source, /the run's own D1/);
  assert.match(SPEND_READS.usage, /synthetic inference stub/);
});

test('spend: any real spend fails, whichever ledger shows it', () => {
  const row = { ...USAGE[0], id: 3, reservation_uid: 'h2', stub: 0 };
  const fails = (usage, holds, spend, re) => { const v = spendVerdict({ usage, holds }); assert.deepEqual([v.ok, v.model_spend_microusd], [false, spend]); assert.match(v.reason, re); };
  fails([...USAGE, row], HOLDS, 35, /real model spend is 35/);
  fails([...USAGE, row], [...HOLDS, { uid: 'h2', status: 'settled', actual: 35 }], 35, /spend is 35/);
  fails([...USAGE, { ...row, charged_microusd: 0, est_cost_usd: 0.0000001 }], HOLDS, 1, /spend is 1/);
  fails([...USAGE, { ...row, charged_microusd: 0, est_cost_usd: 0 }], HOLDS, 0, /1 usage row\(s\) the stub did not answer/);
  fails([USAGE[0], { ...USAGE[1], prompt_tokens: 90 }], HOLDS, 0, /did not answer/);
  fails([USAGE[0], { ...USAGE[1], guard_for: 9 }], HOLDS, 0, /did not answer/);
  fails(USAGE, [...HOLDS, { uid: 'h9', status: 'settled', actual: 12 }], 12, /spend is 12/);
  fails(USAGE, [...HOLDS, { uid: 'h9', status: 'pending', actual: 0 }], 0, /still open/);
});

test('spend: a reading that is missing, empty or not a number is unreadable, never 0, and claims no source', () => {
  for (const reads of [null, {}, { usage: USAGE }, { holds: HOLDS }, { usage: [], holds: [] }, { usage: [{ ...USAGE[0], charged_microusd: null }], holds: HOLDS }, { usage: [{ ...USAGE[0], est_cost_usd: 'x' }], holds: HOLDS },
    { usage: [{ ...USAGE[0], stub: undefined }], holds: HOLDS }, { usage: USAGE, holds: [{ uid: 'h1', status: 'settled', actual: null }] }]) {
    const v = spendVerdict(reads);
    assert.deepEqual([v.ok, v.model_spend_microusd, v.sources_read], [false, null, 0], JSON.stringify(reads));
    assert.match(v.reason, /could not be read/);
  }
});

const T = [{ name: 'a', sql: 'CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT)' }, { name: 'k', sql: 'CREATE TABLE k (id TEXT PRIMARY KEY) WITHOUT ROWID' }];
const snapT = (a, k = []) => snapshotOf(T, [a.map(([r, v]) => ({ __rowid: r, v })), k.map((id) => ({ id }))]);
const BASE_ROWS = [[1, 'x'], [2, 'y']];

test('writes: an update with no net change, an insert offset by a delete and an unexpected table are each reported', () => {
  const before = snapT(BASE_ROWS, ['p']);
  const cmp = (after, expected) => compareWrites(before, after, expected);
  assert.deepEqual(cmp(snapT(BASE_ROWS, ['p']), {}), { ok: true, reason: null, rows_changed: 0, tables: {} });
  const upd = cmp(snapT([[1, 'x'], [2, 'z']], ['p']), {});
  assert.equal(upd.reason, 'unexpected change: a: 0 inserted, 1 updated, 0 deleted, row count unchanged');
  assert.notEqual(upd.tables.a.digest_before, upd.tables.a.digest_after);
  assert.equal(cmp(snapT([[1, 'x'], [3, 'y']], ['p']), { a: { insert: [0, 5], update: [0, 5] } }).reason, 'a: 1 inserted, 0 updated, 1 deleted, row count unchanged', 'a delete is never expected');
  assert.match(cmp(snapT(BASE_ROWS, ['q']), {}).reason, /unexpected change: k: 1 inserted, 0 updated, 1 deleted/);
  assert.match(cmp(snapT([...BASE_ROWS, [3, 'n']], ['p']), { k: { insert: [0, 1] } }).reason, /unexpected change: a: 1 inserted/);
});

test('writes: counts must be inside their bounds, a table may not appear or vanish, and an unread side fails', () => {
  const before = snapT(BASE_ROWS);
  const plus = (n) => snapT([...BASE_ROWS, ...Array.from({ length: n }, (_, i) => [10 + i, 'n'])]);
  const want = { a: { insert: [1, 2] } };
  assert.deepEqual([0, 1, 2, 3].map((n) => compareWrites(before, plus(n), want).ok), [false, true, true, false]);
  assert.equal(compareWrites(before, plus(2), want).rows_changed, 2);
  assert.match(compareWrites(before, plus(1), { ...want, gone: { insert: [1, 1] } }).reason, /^gone: 0 inserted/, 'an expected table the schema no longer has');
  assert.match(compareWrites(before, { ...before, extra: snapT([]).a }, {}).reason, /extra was created/);
  assert.match(compareWrites(before, { a: before.a }, {}).reason, /k was dropped/);
  for (const [a, b] of [[null, before], [before, null], [undefined, undefined], [{}, {}]]) assert.match(compareWrites(a, b, {}).reason, /could not be read/);
  assert.throws(() => snapshotOf(T, [[]]), /could not all be read/);
  assert.throws(() => snapshotOf(T, [[], undefined]), /could not all be read/);
  assert.throws(() => snapshotOf(T, [[{ v: 'x' }], []]), /without its rowid/);
});

test('writes: a snapshot reads the rowid where there is one, and keeps digests, never a value', () => {
  assert.deepEqual(snapshotSql(T), ['SELECT rowid AS "__rowid", * FROM "a"', 'SELECT * FROM "k"']);
  assert.doesNotMatch(JSON.stringify(snapT([[1, 'private-value']], ['another-value'])), /-value/);
  for (const [t, w] of Object.entries(EXPECTED_WRITES)) assert.ok(!('delete' in w) && (w.insert ?? w.update)[0] >= 1, `${t}: something must be written`);
});

test('ceilings: each reading fails the step on its own, a missing one included, and the summary keeps what was read', () => {
  const spend = spendVerdict({ usage: USAGE, holds: HOLDS });
  const writes = { ok: true, reason: null, rows_changed: 70, tables: {} };
  const good = ceilingsVerdict({ spend, writes, elapsedMs: 5 });
  assert.deepEqual(good, { ok: true, reason: null, measured: { spend, writes, elapsed_ms: 5 } });
  const bad = (over, re) => { const v = ceilingsVerdict({ spend, writes, elapsedMs: 5, ...over }); assert.equal(v.ok, false); assert.match(v.reason, re); };
  bad({ spend: spendVerdict(null) }, /spend could not be read/); bad({ spend: null }, /spend could not be read/);
  bad({ writes: compareWrites(null, null) }, /writes could not be read/); bad({ writes: undefined }, /writes could not be read/);
  bad({ writes: { ...writes, rows_changed: 1001 } }, /1001 rows, over 1000/);
  bad({ elapsedMs: CEILINGS.wallClockMs + 1 }, /wall-clock/); bad({ elapsedMs: undefined }, /wall-clock/);
});

test('the harness: no stated spend or write figure, no command without a time limit, teardown outside the run\'s limit', () => {
  const src = readFileSync(new URL('../agent-stage-a.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /model_spend_microusd:\s*0|Not recorded/);
  const spawns = src.split('\n').filter((l) => /spawnSync\(/.test(l));
  assert.ok(spawns.length >= 4);
  for (const l of spawns) assert.match(l, /\btimeout\b/, l.trim());
  assert.match(src, /AbortSignal\.timeout\(RUN_LIMIT\.budget\(/);
  assert.match(src, /return withinLimit\(name, RUN_LIMIT, fn\)/);
  assert.match(src, /await thenTeardown\(async \(\) => \{/);
  assert.match(src, /^\}, teardown\);$/m);
  assert.match(src, /timeout: own\.budget\(TEARDOWN\.perCallMs/);
  assert.match(src, /ceilingsVerdict\(\{ spend, writes, elapsedMs/);
});
