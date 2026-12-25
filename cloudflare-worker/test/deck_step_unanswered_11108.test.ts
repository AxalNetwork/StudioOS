/**
 * D11108 part 3 (#11108): a deck step whose provider call never answered is not sent again.
 *
 *   1. Lost answer: the provider takes the call, the answer is lost, and nothing follows it: no retry, no other model.
 *   2. Process interruption: a driver dies with a call out → the rebuilt run stops the step; one that sent nothing runs.
 *   3. Late answer: it arrives after the run moved on, and writes nothing.
 *   4. Two drivers on one step make one call, and the one that lost does not end the step.
 *   5. Recovery: a call the provider refused is retried under the next key, and a call that was answered is never repeated.
 *   6. The same through the real router with the admission ledger on: one operation, its room kept.
 *   7. A step that ended while its driver waited for a slot sends nothing.
 *
 * An image step's calls are pinned in `deck_image_pipeline_d1505.test.ts`, whose fixture draws.
 *
 * Synthetic members and decks, SQLite D1, a fake model. Nothing waits.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/deck_step_unanswered_11108.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiBudgetFixture, setFixtureAllowance } from './_ai_budget_fixture.mjs';
import { withGuard } from './_guard_stub.mjs';
import { D1GenRuntime, stepRecordRef, type PlanLine } from '../src/services/decks/genRuntime.ts';
import { Governor } from '../src/services/decks/aiGovernor.ts';
import { stepExecutor } from '../src/services/decks/stepExecutor.ts';
import { run as realRun, __resetForTest } from '../src/services/aiRouter.ts';

const MIGRATIONS = ['525_ai_reservation_idempotency.sql', '632_ai_hold_context.sql', '716_deck_area_batches.sql', '752_deck_area_batches_seen.sql',
  '202611022120_deck_batch_runtime.sql', '202612230846_10617_ai_admissions.sql', '202612251850_11108_deck_step_call_key.sql'];
const USER = 7, DECK = 50, P = 5, LINE = 1000;
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

function world() {
  const f = aiBudgetFixture();
  f.db.exec('CREATE TABLE IF NOT EXISTS pitch_decks (id INTEGER PRIMARY KEY, project_id INTEGER, version INTEGER, slides TEXT, title TEXT, is_current INTEGER)');
  f.db.exec(`INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current) VALUES (${DECK}, ${P}, 1, '[]', 'Synthetic', 1)`);
  for (const m of MIGRATIONS) f.db.exec(readFileSync(new URL(`../sql/migrations/${m}`, import.meta.url), 'utf8'));
  setFixtureAllowance(f.db, 0);
  f.db.prepare('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES(?,?)').run(USER, 50_000_000);
  return { ...f, env: { DB: f.DB, ENVIRONMENT: 'development' } as any };
}
type World = ReturnType<typeof world>;

type Answer = 'ok' | 'silent' | 'busy' | '503' | 'refused' | 'die';
const failed = (model: string, status: number | undefined) => ({ ok: false, refusal: 'all_models_failed', usage: {}, attempts: [{ model, ok: false, called: true, status }] });
/** A provider that takes every call and answers by the script; the calls it took are what Axal pays for. */
function provider(w: World, script: Answer[] | ((n: number) => Answer | Promise<Answer>)) {
  const took: Array<{ key: string; model: string; ref: string }> = [];
  const run = async (_env: any, o: any): Promise<any> => {
    const n = took.push({ key: o.idempotencyKey, model: o.model, ref: o.rail.record }) - 1;
    const a = typeof script === 'function' ? await script(n) : script[n] ?? 'ok';
    if (a === 'die') return new Promise(() => {}); // the Worker stopped: nothing after this line ever runs
    if (a !== 'ok') return failed(o.model, { silent: undefined, busy: 429, 503: 503, refused: 400 }[a as 'silent']);
    const id = w.db.prepare('INSERT INTO ai_usage_logs (user_id, task, model, charged_microusd, reservation_uid, record_ref) VALUES (?, ?, ?, ?, ?, ?)')
      .run(USER, o.task, o.model, LINE, o.parentHold?.uid ?? null, o.rail.record).lastInsertRowid;
    return { ok: true, output: 'the area', usage: { model: o.model, fallback_used: false }, usageLogId: Number(id) };
  };
  return { took, run };
}
const governor = () => { const g = new Governor(); return { acquire: async (i: any) => g.acquire(i), release: async (id: string) => { g.release(id); } }; };
const runtime = (w: World, run: any, env = w.env) => new D1GenRuntime(env, stepExecutor(env, { run, governor: governor(), sleep: async () => {}, random: () => 0.5 }));
const lines = (n = 1): PlanLine[] => Array.from({ length: n }, (_, i) => ({ card_uid: `c${i}`, area_id: `a${i}`, element: 'body', kind: 'text', task: 'rail_write', model: MODEL, quote_microusd: LINE, input: { text: `synthetic brief ${i}`, option: 'deck:rewrite' } }));
async function admitted(w: World, rt: D1GenRuntime, key: string, plan = lines()) {
  const a = await rt.admit({ deckId: DECK, projectId: P, userId: USER, cls: 'areas', idemKey: key, lines: plan });
  assert.ok(a.ok);
  return (a as any).uid as string;
}
const step = (w: World, uid: string, seq = 0) => w.db.prepare('SELECT state, error_code, charged_microusd, call_key FROM deck_area_batch_steps WHERE batch_uid = ? AND seq = ?').get(uid, seq) as any;
const batch = (w: World, uid: string) => w.db.prepare('SELECT state, charged_microusd, reservation_uid FROM deck_area_batches WHERE uid = ?').get(uid) as any;
const balance = (w: World) => Number((w.db.prepare('SELECT balance_microusd FROM ai_topup_accounts WHERE user_id = ?').get(USER) as any).balance_microusd);
const until = async (ok: () => boolean) => { for (let i = 0; i < 200_000 && !ok(); i++) await new Promise((r) => setImmediate(r)); assert.ok(ok(), 'reached'); };

test('1. a call that never answered is the last: no retry, no other model, nothing charged, and the rest of the run goes on', async () => {
  // Mutation checked: the stop removed → the next candidate is called.
  const w = world();
  try {
    const before = balance(w);
    const x = provider(w, ['silent']);
    const rt = runtime(w, x.run);
    const uid = await admitted(w, rt, 'lost-0001', lines(2));
    const st = (await rt.startBatch(uid))!;
    assert.deepEqual(x.took.filter((c) => c.ref === stepRecordRef(uid, 0)).length, 1);
    assert.deepEqual([step(w, uid).state, step(w, uid).error_code, step(w, uid).charged_microusd], ['failed', 'outcome_unknown', 0]);
    assert.ok(step(w, uid).call_key, 'the key of the call that was out is kept');
    assert.deepEqual([step(w, uid, 1).state, st.state, st.charged_microusd], ['done', 'done', LINE]);
    assert.equal(before - balance(w), LINE, 'the answered step only');
    await rt.rebuild(uid); await rt.startBatch(uid);
    assert.equal(x.took.length, 2, 'a replay of the run sends nothing');
  } finally { w.db.close(); }
});

test('2. a driver that dies with a call out: the rebuilt run never sends it again; a step that sent nothing runs', async () => {
  // Mutation checked: rebuild putting every running step back to waiting → a second call for step 0.
  const w = world();
  try {
    const x = provider(w, ['die']);
    const uid = await admitted(w, runtime(w, x.run), 'crash-0001', lines(2));
    void runtime(w, x.run).startBatch(uid);
    await until(() => x.took.length === 1);
    // Step 1 was claimed by a driver that died while it waited for a slot: nothing of it was sent.
    w.db.prepare("UPDATE deck_area_batch_steps SET state = 'running', started_at = '2026-12-01 00:00:00' WHERE batch_uid = ? AND seq = 1").run(uid);
    const rt = runtime(w, x.run);
    await rt.rebuild(uid);
    assert.deepEqual([step(w, uid).state, step(w, uid).error_code, step(w, uid, 1).state], ['failed', 'outcome_unknown', 'waiting']);
    const st = (await rt.startBatch(uid))!;
    assert.deepEqual(x.took.map((c) => c.ref), [stepRecordRef(uid, 0), stepRecordRef(uid, 1)], 'one call each');
    assert.deepEqual([st.state, st.charged_microusd], ['done', LINE]);
  } finally { w.db.close(); }
});

test('2b. a driver that died after the answer was recorded: the step is done and charged once', async () => {
  const w = world();
  try {
    const x = provider(w, ['ok']);
    const rt = runtime(w, x.run);
    const uid = await admitted(w, rt, 'crash-0002');
    const parent = batch(w, uid).reservation_uid;
    w.db.prepare("UPDATE deck_area_batch_steps SET state = 'running', call_key = ? WHERE batch_uid = ?").run(`${stepRecordRef(uid, 0)}:0:0`, uid);
    await x.run(w.env, { task: 'rail_write', model: MODEL, parentHold: { uid: parent, userId: USER }, rail: { record: stepRecordRef(uid, 0) }, idempotencyKey: 'k' });
    await rt.rebuild(uid);
    const st = (await rt.startBatch(uid))!;
    assert.deepEqual([step(w, uid).state, st.charged_microusd, x.took.length], ['done', LINE, 1]);
  } finally { w.db.close(); }
});

test('3. an answer that arrives after the run gave up on it changes nothing', async () => {
  // Mutation checked: the state condition dropped from the step's end → the late answer writes done and charges.
  const w = world();
  try {
    const before = balance(w);
    let answer!: (a: Answer) => void;
    const x = provider(w, () => new Promise<Answer>((r) => { answer = r; }));
    const uid = await admitted(w, runtime(w, x.run), 'late-0001');
    const slow = runtime(w, x.run).startBatch(uid);
    await until(() => x.took.length === 1);
    const rt = runtime(w, x.run);
    await rt.rebuild(uid);
    assert.equal((await rt.startBatch(uid))!.state, 'failed');
    answer('ok');
    await slow;
    assert.deepEqual([step(w, uid).state, step(w, uid).error_code, step(w, uid).charged_microusd, batch(w, uid).charged_microusd], ['failed', 'outcome_unknown', 0, 0]);
    assert.deepEqual([x.took.length, balance(w)], [1, before]);
  } finally { w.db.close(); }
});

test('4. two drivers holding one step make one call, and the loser leaves the step to the other', async () => {
  // Mutation checked: the claim's `call_key` condition removed → two calls; the superseded skip removed → the step fails under its owner.
  const w = world();
  try {
    let answer!: (a: Answer) => void;
    const x = provider(w, () => new Promise<Answer>((r) => { answer = r; }));
    const uid = await admitted(w, runtime(w, x.run), 'two-0001');
    const owner = runtime(w, x.run).startBatch(uid);
    await until(() => x.took.length === 1);
    // The second driver read the step as waiting before the first claimed it, the shape a redelivery leaves.
    const real = w.env.DB;
    let handed = false;
    const DB = { ...real, batch: (s: any) => real.batch(s), prepare: (q: string) => {
      if (/^UPDATE deck_area_batch_steps SET state = 'running'/.test(q)) return { bind: () => ({ run: async () => ({ success: true, meta: { changes: 1 } }) }) };
      if (/AND s\.state = 'waiting'/.test(q)) return { bind: () => ({ first: async () => { if (handed) return null; handed = true; return w.db.prepare('SELECT * FROM deck_area_batch_steps WHERE batch_uid = ?').get(uid); } }) };
      return real.prepare(q);
    } };
    const st = (await runtime(w, x.run, { ...w.env, DB }).startBatch(uid))!;
    assert.deepEqual([handed, x.took.length, st.state, st.steps[0].state], [true, 1, 'running', 'running']);
    answer('ok');
    assert.equal((await owner)!.state, 'done');
    assert.deepEqual([step(w, uid).state, step(w, uid).charged_microusd], ['done', LINE]);
  } finally { w.db.close(); }
});

test('4b. a step that ended while its driver waited for a slot sends nothing', async () => {
  // Mutation checked: the claim without `state = 'running'` → one call for a stopped step.
  const w = world();
  try {
    const x = provider(w, ['ok']);
    const uid = await admitted(w, runtime(w, x.run), 'ended-0001');
    const waits = { acquire: async () => { w.db.prepare("UPDATE deck_area_batch_steps SET state = 'stopped', error_code = 'cancelled' WHERE batch_uid = ?").run(uid); return { ok: true, lease: { id: 'l' } } as any; }, release: async () => {} };
    await new D1GenRuntime(w.env, stepExecutor(w.env, { run: x.run as any, governor: waits, sleep: async () => {} })).startBatch(uid);
    assert.deepEqual([x.took.length, step(w, uid).state, step(w, uid).error_code, step(w, uid).call_key], [0, 'stopped', 'cancelled', null]);
  } finally { w.db.close(); }
});

test('5. a call the provider refused is retried under the next key, and falls back; the step charges once', async () => {
  // Mutation checked: every failure read as unanswered → one call and a failed step.
  for (const [name, script, keys] of [
    ['busy', ['busy', 'ok'], ['0:0', '0:1']], ['503 is a busy answer', ['503', 'ok'], ['0:0', '0:1']], ['refused', ['refused', 'ok'], ['0:0', '1:0']],
    ['busy, then silence', ['busy', 'silent', 'ok'], ['0:0', '0:1']],
  ] as Array<[string, Answer[], string[]]>) {
    const w = world();
    try {
      const x = provider(w, script);
      const rt = runtime(w, x.run);
      const uid = await admitted(w, rt, `again-0001`);
      const st = (await rt.startBatch(uid))!;
      const ref = stepRecordRef(uid, 0);
      assert.deepEqual(x.took.map((c) => c.key), keys.map((k) => `${ref}:${k}`), name);
      assert.deepEqual([st.state, st.charged_microusd], script.includes('silent') ? ['failed', 0] : ['done', LINE], name);
    } finally { w.db.close(); }
  }
});

test('5b. a driver that dies between two tries sent nothing that is unanswered, so the step runs again', async () => {
  // Mutation checked: the key left on after a known refusal → outcome_unknown.
  const w = world();
  try {
    const x = provider(w, ['busy', 'ok']);
    const env = w.env;
    const dying = new D1GenRuntime(env, stepExecutor(env, { run: x.run as any, governor: governor(), sleep: () => new Promise(() => {}) }));
    const uid = await admitted(w, dying, 'between-0001');
    void dying.startBatch(uid);
    await until(() => x.took.length === 1 && step(w, uid).call_key === null);
    const rt = runtime(w, x.run);
    await rt.rebuild(uid);
    assert.equal((await rt.startBatch(uid))!.state, 'done');
    assert.equal(x.took.length, 2);
  } finally { w.db.close(); }
});

const LEDGER = { AI_ADMISSION: 'on', AI_ADMISSION_LIMITS: JSON.stringify({ window_s: 600, platform_microusd: 50_000_000, tenant_microusd: 50_000_000, workloads: {} }) };
const routed = (w: World, answer: (n: number) => Promise<unknown>) => {
  __resetForTest();
  const calls: string[] = [];
  const env = { ...w.env, ...LEDGER, AI: withGuard({ run: async (model: string) => { calls.push(model); return answer(calls.length - 1); } }) };
  return { env, calls, ops: () => w.db.prepare('SELECT operation_id, status FROM ai_admissions ORDER BY first_seen_at, operation_id').all() as any[] };
};
const quiet = async (fn: () => Promise<void>) => { const { warn, error } = console; console.warn = console.error = () => {}; try { await fn(); } finally { console.warn = warn; console.error = error; } };

test('6. through the router with the ledger on: a lost answer, and a 503, are one operation that keeps its room', async () => {
  // Mutation checked: `admissionOn` dropped from `unanswered` → the 503 mints a second operation.
  await quiet(async () => {
    for (const err of [new Error('connection lost'), Object.assign(new Error('busy'), { status: 503 })]) {
      const w = world();
      try {
        const r = routed(w, async () => { throw err; });
        const rt = runtime(w, realRun, r.env);
        const uid = await admitted(w, rt, 'ledger-0001');
        await rt.startBatch(uid);
        assert.deepEqual([r.calls.length, step(w, uid).error_code], [1, 'outcome_unknown'], err.message);
        assert.deepEqual(r.ops().map((o) => [o.operation_id, o.status]), [[`u${USER}:${stepRecordRef(uid, 0)}:0:0`, 'reconcile']]);
      } finally { w.db.close(); }
    }
  });
});

test('6b. with the ledger on, a rebuilt step passes over the key the provider refused and answers under the next', async () => {
  // Mutation checked: a replayed key ending the step → step_replayed and no answer.
  await quiet(async () => {
    const w = world();
    try {
      let limited = true;
      const r = routed(w, async () => { if (limited) throw Object.assign(new Error('rate limited'), { status: 429 }); return { response: 'the area', usage: { prompt_tokens: 5, completion_tokens: 5 } }; });
      const dying = new D1GenRuntime(r.env, stepExecutor(r.env, { governor: governor(), sleep: () => new Promise(() => {}) }));
      const uid = await admitted(w, dying, 'ledger-0002');
      void dying.startBatch(uid);
      await until(() => r.ops()[0]?.status === 'released' && step(w, uid).call_key === null);
      limited = false;
      const rt = runtime(w, realRun, r.env);
      await rt.rebuild(uid);
      const st = (await rt.startBatch(uid))!;
      assert.equal(st.steps[0].state, 'done', st.steps[0].error_code ?? '');
      assert.deepEqual(r.ops().map((o) => o.status).sort(), ['released', 'settled']);
    } finally { w.db.close(); }
  });
});
