/**
 * D9828 (#9828) — HQ's deck run reads beside the refund (D9098):
 *
 *   1. Each read is HQ Admin only (a founder, their own run included, and a
 *      member get 403) and each is audited, naming the member and never a figure.
 *   2. The run read gives the run, its steps and the hold before the press,
 *      and never a balance or a refund's reason.
 *   3. A member's runs are listed directly, past the 100 newest usage rows,
 *      and paging is stable when runs start in the same second.
 *   4. A refund appears in the earlier-refunds read with its amount and date,
 *      and that list pages stably too.
 *   5. Bad input: an unknown run or member is 404, a limit out of range or a
 *      cursor this list did not give is 400.
 *
 * Invented members, amounts and reasons only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deck_run_reads_9828.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { aiBudgetFixture, setFixtureAllowance } from './_ai_budget_fixture.mjs';
import { D1GenRuntime, type PlanLine } from '../src/services/decks/genRuntime.ts';
import { settleAiReservation } from '../src/services/aiBudget.ts';
import { decodeCursor, encodeCursor, parseRefundRef, refundBatch } from '../src/services/decks/batchRefund.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import budgetRoute from '../src/routes/ai_budget.ts';

const M = (n: string) => readFileSync(`cloudflare-worker/sql/migrations/${n}`, 'utf8');
const SUPER = 1, MEMBER = 2, FOUNDER = 7, OTHER = 8, PLAIN_ADMIN = 101, P = 5;
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const REASON = 'The invented build failed on our side';

function world() {
  const f = aiBudgetFixture();
  f.db.exec(['525_ai_reservation_idempotency.sql', '632_ai_hold_context.sql'].map(M).join('\n'));
  f.db.exec('CREATE TABLE IF NOT EXISTS pitch_decks (id INTEGER PRIMARY KEY, project_id INTEGER, version INTEGER, slides TEXT, title TEXT, is_current INTEGER)');
  f.db.exec(`INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current) VALUES (50, ${P}, 1, '[]', 'A', 1), (51, ${P + 1}, 1, '[]', 'B', 1)`);
  f.db.exec(M('716_deck_area_batches.sql'));
  f.db.exec(M('752_deck_area_batches_seen.sql'));
  f.db.exec(M('202611022120_deck_batch_runtime.sql'));
  f.db.exec(M('202612251850_11108_deck_step_call_key.sql'));
  f.db.exec(M('202611040743_deck_batch_stop_reason.sql'));
  setFixtureAllowance(f.db, 0);
  f.db.prepare("INSERT INTO users(id,email,name,role,is_super_admin) VALUES(?,?,?,?,0)").run(PLAIN_ADMIN, 'plain@example.invalid', 'Plain Admin', 'admin');
  for (const u of [FOUNDER, OTHER]) f.db.prepare('INSERT INTO ai_topup_accounts(user_id, balance_microusd) VALUES (?, ?)').run(u, 50_000_000);
  const env = { DB: f.DB, JWT_SECRET: 'd9828-reads-fixture-only-secret', ENVIRONMENT: 'development' } as any;
  return { ...f, env };
}
const lines = (n: number): PlanLine[] => Array.from({ length: n }, (_, i) => ({ card_uid: `c${i}`, area_id: `a${i}`, element: 'body', kind: 'text', task: 'rail_write', model: MODEL, quote_microusd: 1000 }));

/** A run that ran and settled: step 0 charged 400, step 1 charged 300, step 2 failed and charged nothing. */
async function settledRun(f: any, idem: string, userId = FOUNDER, deckId = 50) {
  const rt = new D1GenRuntime({ DB: f.DB } as any, async () => ({ ok: true, charged_microusd: 0 }));
  const a = await rt.admit({ deckId, projectId: P, userId, cls: 'deck_build', idemKey: idem, lines: lines(3) });
  assert.equal(a.ok, true, JSON.stringify(a));
  if (!a.ok) throw new Error('not admitted');
  f.db.prepare("UPDATE deck_area_batch_steps SET state = 'done', charged_microusd = 400, input = 'founder words', result = 'founder slide' WHERE batch_uid = ?1 AND seq = 0").run(a.uid);
  f.db.prepare("UPDATE deck_area_batch_steps SET state = 'done', charged_microusd = 300 WHERE batch_uid = ?1 AND seq = 1").run(a.uid);
  f.db.prepare("UPDATE deck_area_batch_steps SET state = 'failed', charged_microusd = 0, error_code = 'model_error' WHERE batch_uid = ?1 AND seq = 2").run(a.uid);
  await settleAiReservation({ DB: f.DB } as any, { uid: a.reservation_uid!, userId }, 700, false);
  f.db.prepare("UPDATE deck_area_batches SET state = 'failed', stop_reason = 'step_failed', charged_microusd = 700, settled_at = datetime('now') WHERE uid = ?1").run(a.uid);
  return { uid: a.uid, reservation: a.reservation_uid! };
}

function app() {
  const a = new Hono();
  a.onError((e: any, c) => {
    const status = AUTH_ERROR_STATUSES[e?.message];
    return status ? c.json({ detail: e.message }, status) : c.json({ detail: 'Internal server error' }, 500);
  });
  a.route('/api/ai-budget', budgetRoute);
  return a;
}
async function get(f: any, path: string, user: number) {
  const jwt = await new SignJWT({ user_id: user }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(f.env.JWT_SECRET));
  const r = await app().request(`/api/ai-budget${path}`, { headers: { Authorization: `Bearer ${jwt}` } }, f.env);
  const text = await r.text();
  return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
}
const auditRows = (f: any, action: string) => f.db.prepare('SELECT details, actor, user_id FROM activity_logs WHERE action = ? ORDER BY id').all(action) as any[];

test('1. each read is HQ Admin only and audited; a founder cannot read their own run', async () => {
  // Mutation checked: requireHqAdmin → requireAuth on each route → the founder reads (200), caught here.
  const f = world();
  try {
    const run = await settledRun(f, 'reads-run-1');
    const paths = [`/deck-batches/${run.uid}`, `/members/${FOUNDER}/deck-batches`, `/members/${FOUNDER}/deck-refunds`];
    for (const p of paths) {
      for (const user of [FOUNDER, MEMBER]) assert.equal((await get(f, p, user)).status, 403, `${p} as ${user}`);
      for (const user of [PLAIN_ADMIN, SUPER]) assert.equal((await get(f, p, user)).status, 200, `${p} as ${user}`);
    }
    for (const action of ['ai_deck_batch_read', 'ai_member_deck_batches_read', 'ai_member_deck_refunds_read']) {
      const rows = auditRows(f, action);
      assert.equal(rows.length, 2, `${action}: one line per allowed read, none for a refused one`);
      for (const row of rows) {
        const d = JSON.parse(row.details);
        assert.equal(d.member_id, FOUNDER);
        assert.ok(Object.keys(d).every((k) => k === 'member_id' || k === 'batch_uid'), `the audit line names no figure: ${row.details}`);
      }
    }
    assert.equal(JSON.parse(auditRows(f, 'ai_deck_batch_read')[0].details).batch_uid, run.uid);
  } finally { f.db.close(); }
});

test('2. the run read: the run, its steps and the hold; never a balance, a refund reason or the founder\'s content', async () => {
  // Mutation checked: the hold's `settled_microusd` read from `included_microusd` → 1000·3 held, not 700 settled, caught.
  const f = world();
  try {
    const run = await settledRun(f, 'reads-run-2');
    const before = await get(f, `/deck-batches/${run.uid}`, PLAIN_ADMIN);
    assert.equal(before.status, 200, before.text);
    const b = before.body;
    assert.deepEqual([b.batch.uid, b.batch.state, b.batch.stop_reason, b.batch.class, b.batch.charged_microusd, b.member_id],
      [run.uid, 'failed', 'step_failed', 'deck_build', 700, FOUNDER]);
    assert.deepEqual(b.steps.map((s: any) => [s.seq, s.state, s.charged_microusd, s.error_code]),
      [[0, 'done', 400, null], [1, 'done', 300, null], [2, 'failed', 0, 'model_error']]);
    assert.deepEqual([b.hold.uid, b.hold.status, b.hold.held_microusd, b.hold.settled_microusd], [run.reservation, 'settled', 3000, 700]);
    assert.deepEqual([b.refunds, b.refunded_microusd], [[], 0]);

    await refundBatch(f.env, { batchUid: run.uid, actorId: SUPER, reason: REASON });
    const after = await get(f, `/deck-batches/${run.uid}`, PLAIN_ADMIN);
    assert.deepEqual(after.body.refunds.map((x: any) => [x.seq, x.refunded_microusd, x.actor_id]), [[0, 400, SUPER], [1, 300, SUPER]], 'by step');
    assert.equal(after.body.refunded_microusd, 700);
    assert.ok(after.body.refunds.every((x: any) => typeof x.at === 'string' && x.at.length >= 10));
    for (const res of [before, after]) {
      assert.doesNotMatch(res.text, /balance/i, 'no balance anywhere in the body');
      assert.doesNotMatch(res.text, /invented build failed|"reason"/, 'no refund reason');
      assert.doesNotMatch(res.text, /founder words|founder slide|"input"|"result"/, 'no step input or result');
    }
  } finally { f.db.close(); }
});

test('3. a member\'s runs are listed directly, past the 100 newest usage rows, and paging is stable when times tie', async () => {
  // Mutation checked: the keyset's tie-break (`created_at = ?3 AND uid < ?4`) removed → page 2 is empty and a run is lost, caught.
  const f = world();
  try {
    const runs = [];
    for (let i = 0; i < 5; i++) runs.push(await settledRun(f, `reads-3-${i}`));
    await settledRun(f, 'reads-3-other', OTHER, 51);
    // Every run in the same second, so only the uid orders them.
    f.db.prepare("UPDATE deck_area_batches SET created_at = '2026-11-20 10:00:00' WHERE created_by = ?").run(FOUNDER);
    // 120 newer usage rows: HQ's month list stops at 100 and never reaches a run's rows.
    const ins = f.db.prepare("INSERT INTO ai_usage_logs(user_id, task, model, created_at, charged_microusd) VALUES (?, 'rail_write', ?, '2026-11-25 10:00:00', 10)");
    for (let i = 0; i < 120; i++) ins.run(FOUNDER, MODEL);
    const month = await get(f, `/members/${FOUNDER}/runs?month=2026-11`, PLAIN_ADMIN);
    assert.equal(month.body.runs_truncated, true);

    const seen: string[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const q = `?limit=2${cursor ? `&before=${cursor}` : ''}`;
      const res = await get(f, `/members/${FOUNDER}/deck-batches${q}`, PLAIN_ADMIN);
      assert.equal(res.status, 200, res.text);
      for (const it of res.body.items) {
        assert.equal(it.steps, 3);
        assert.equal(it.charged_microusd, 700);
        assert.equal(it.hold_status, 'settled');
      }
      seen.push(...res.body.items.map((x: any) => x.uid));
      cursor = res.body.next_before;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 3);
    assert.deepEqual(seen, runs.map((r) => r.uid).sort().reverse(), 'every run once, newest (then highest uid) first');
    assert.doesNotMatch(JSON.stringify(seen), /reads-3-other/);

    await refundBatch(f.env, { batchUid: runs[0].uid, actorId: PLAIN_ADMIN, reason: REASON });
    const all = await get(f, `/members/${FOUNDER}/deck-batches?limit=100`, PLAIN_ADMIN);
    assert.equal(all.body.items.length, 5, 'another member\'s run is not listed');
    assert.equal(all.body.next_before, null);
    assert.equal(all.body.items.find((x: any) => x.uid === runs[0].uid).refunded_microusd, 700);
    assert.ok(all.body.items.filter((x: any) => x.uid !== runs[0].uid).every((x: any) => x.refunded_microusd === 0));
  } finally { f.db.close(); }
});

test('4. a refund appears in the earlier-refunds read with its amount and date, paged stably', async () => {
  // Mutation checked: the refunds read without `user_id = ?1` → OTHER's refund is listed for FOUNDER, caught.
  const f = world();
  try {
    const a = await settledRun(f, 'reads-4-a');
    const b = await settledRun(f, 'reads-4-b');
    const other = await settledRun(f, 'reads-4-other', OTHER, 51);
    await refundBatch(f.env, { batchUid: a.uid, actorId: PLAIN_ADMIN, reason: REASON });
    await refundBatch(f.env, { batchUid: b.uid, actorId: SUPER, reason: REASON });
    await refundBatch(f.env, { batchUid: other.uid, actorId: SUPER, reason: REASON });
    // Every refund in the same second, so only the uid orders them. The ledger is append-only in
    // production; the test lifts that trigger for this one rewrite of the times and puts it back.
    f.db.exec('DROP TRIGGER ai_credit_ledger_no_update');
    f.db.prepare("UPDATE ai_credit_ledger SET created_at = '2026-11-24 09:00:00' WHERE kind = 'adjustment' AND user_id = ?").run(FOUNDER);
    f.db.exec("CREATE TRIGGER ai_credit_ledger_no_update BEFORE UPDATE ON ai_credit_ledger BEGIN SELECT RAISE(ABORT, 'ai_credit_ledger is append-only (D755).'); END");

    const all = await get(f, `/members/${FOUNDER}/deck-refunds?limit=100`, PLAIN_ADMIN);
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.items.length, 4);
    assert.deepEqual(all.body.items.map((x: any) => [x.batch_uid, x.seq, x.refunded_microusd]).sort(),
      [[a.uid, 0, 400], [a.uid, 1, 300], [b.uid, 0, 400], [b.uid, 1, 300]].sort());
    assert.ok(all.body.items.every((x: any) => x.at === '2026-11-24 09:00:00'));
    assert.deepEqual(all.body.items.filter((x: any) => x.batch_uid === a.uid).map((x: any) => x.actor_id), [PLAIN_ADMIN, PLAIN_ADMIN]);
    assert.doesNotMatch(all.text, /balance|invented build failed|"reason"/i);

    const seen: string[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const res = await get(f, `/members/${FOUNDER}/deck-refunds?limit=3${cursor ? `&before=${cursor}` : ''}`, PLAIN_ADMIN);
      seen.push(...res.body.items.map((x: any) => x.uid));
      cursor = res.body.next_before;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 2);
    assert.deepEqual(seen, all.body.items.map((x: any) => x.uid), 'the pages join into the one list, no gap and no repeat');

    // A goodwill adjustment is not a deck refund.
    f.db.prepare("INSERT INTO ai_credit_ledger(user_id, kind, delta_microusd, source_ref, actor, reason) VALUES (?, 'adjustment', 5000, 'adj:goodwill-key-0001', '1', 'An invented goodwill credit')").run(FOUNDER);
    assert.equal((await get(f, `/members/${FOUNDER}/deck-refunds`, PLAIN_ADMIN)).body.items.length, 4);
  } finally { f.db.close(); }
});

test('5. an unknown run or member is 404; a limit or cursor this list did not give is 400', async () => {
  const f = world();
  try {
    await settledRun(f, 'reads-run-5');
    const unknown = await get(f, '/deck-batches/00000000-0000-0000-0000-000000000000', PLAIN_ADMIN);
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'batch_not_found']);
    assert.deepEqual([(await get(f, '/deck-batches/x', PLAIN_ADMIN)).status], [404]);
    for (const path of ['deck-batches', 'deck-refunds']) {
      assert.equal((await get(f, `/members/99999/${path}`, PLAIN_ADMIN)).body.error, 'ai_member_not_found');
      for (const lim of ['0', '101', 'x', '2.5']) {
        const r = await get(f, `/members/${FOUNDER}/${path}?limit=${lim}`, PLAIN_ADMIN);
        assert.deepEqual([r.status, r.body.error], [400, 'invalid_limit'], `limit ${lim}`);
      }
      for (const bad of ['%%%', encodeCursor('yesterday', 'abc'), encodeCursor('2026-11-20 10:00:00', "x' OR 1=1")]) {
        const r = await get(f, `/members/${FOUNDER}/${path}?before=${encodeURIComponent(bad)}`, PLAIN_ADMIN);
        assert.deepEqual([r.status, r.body.error], [400, 'invalid_cursor'], `cursor ${bad}`);
      }
    }
  } finally { f.db.close(); }
});

test('6. the cursor and the refund reference round-trip', () => {
  const c = encodeCursor('2026-11-20 10:00:00', 'abc-123');
  assert.match(c, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(c), { at: '2026-11-20 10:00:00', uid: 'abc-123' });
  assert.equal(decodeCursor(undefined), null);
  assert.deepEqual(parseRefundRef('adj:deck-refund:1b2c-3d:12'), { batch_uid: '1b2c-3d', seq: 12 });
  assert.equal(parseRefundRef('adj:goodwill:1'), null);
  assert.equal(parseRefundRef('adj:deck-refund:abc:x'), null);
});

test('7. the client calls the three routes, and the routes stay HQ Admin', () => {
  const client = readFileSync('frontend/src/lib/api/aiBudget.js', 'utf8');
  assert.match(client, /deckBatch: \(uid\) => request\(`\/ai-budget\/deck-batches\/\$\{enc\(uid\)\}`\)/);
  assert.match(client, /`\/ai-budget\/members\/\$\{enc\(userId\)\}\/deck-batches\$\{pageQuery\(before, limit\)\}`/);
  assert.match(client, /`\/ai-budget\/members\/\$\{enc\(userId\)\}\/deck-refunds\$\{pageQuery\(before, limit\)\}`/);
  const route = readFileSync('cloudflare-worker/src/routes/ai_budget.ts', 'utf8');
  const runRead = route.slice(route.indexOf("r.get('/deck-batches/:uid'"));
  assert.match(runRead.slice(0, 200), /requireHqAdmin\(c\)/);
  const page = route.slice(route.indexOf('async function memberDeckPage'));
  assert.match(page.slice(0, 300), /requireHqAdmin\(c\)/);
});
