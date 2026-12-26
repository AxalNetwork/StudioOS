/**
 * #9817 part 3 — Eadwyn's suggested lane limits (`routes/partner_limit_drafts.ts`, `services/partnerLimitDrafts.ts`):
 * what the run is sent, what an answer must be, who may ask, what it costs, and that no limit is ever written. The
 * real routes over the migrated schema; `env.AI` is a stub. Every firm, person and figure is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_limit_drafts_9817.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { withGuard } from './_guard_stub.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { __resetForTest } from '../src/services/aiRouter.ts';
import { AI_LICENCE_KEYS } from '../src/services/aiBudget.ts';
import limitDrafts, { mount } from '../src/routes/partner_limit_drafts.ts';
import partnerPipeline, { WIP_STAGES, laneLimitOk } from '../src/routes/partner_pipeline.ts';
import railProposals from '../src/routes/ai_rail_proposals.ts';
import { limitDraftFrom, limitFacts } from '../src/services/partnerLimitDrafts.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

test.after(() => removeMigratedDatabases());

const BASE = '/api/partner/pipeline/limit-drafts';
const NOW = Date.UTC(2026, 11, 20, 12);
const [ANA, BEN, OTHER, FOUNDER] = [80, 81, 82, 83];
const lanesOf = (over: Record<string, unknown> = {}) => ({
  scoping: { suggested_limit: 4, reason: '3 are open against a limit of 2, and 1 had no recorded move for 7 days or more.' },
  terms: { suggested_limit: 0, reason: '1 is open.' },
  legal: { suggested_limit: null, reason: 'None is open, so there is nothing to suggest from.' },
  ready_to_sign: { suggested_limit: null, reason: 'None is open.' },
  ...over,
});
const said = (over?: Record<string, unknown>) => JSON.stringify({ lanes: lanesOf(over) });

function world(answer = said()) {
  __resetForTest();
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO partners (id, name, email) VALUES (1, '[Firm A]', 'a@example.invalid'), (2, '[Firm B]', 'b@example.invalid');
    INSERT INTO users (id, name, email, role, partner_id) VALUES
      (${ANA}, '[Ana]', 'ana@example.invalid', 'partner', 1), (${BEN}, '[Ben]', 'ben@example.invalid', 'partner', 1),
      (${OTHER}, '[Other]', 'other@example.invalid', 'partner', 2), (${FOUNDER}, '[Founder]', 'founder@example.invalid', 'founder', NULL);
    INSERT INTO founders (id, name, email) VALUES (5, '[Secret Client]', 'client@example.invalid');
    INSERT INTO partner_negotiation_wip_limits (partner_id, stage, wip_limit) VALUES (1, 'scoping', 2), (2, 'legal', 9);`);
  let id = 0;
  const add = (partner: number, stage: string, day: string, status = 'submitted') => {
    id += 1;
    db.prepare("INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description) VALUES (?, ?, 9, 5, 'engineering', '[Secret need]', 'x')").run(id, `need-${id}`);
    db.prepare("INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, status) VALUES (?, ?, ?, ?, 98765, 'x', ?)").run(id, `quote-${id}`, id, partner, status);
    db.prepare("INSERT INTO quote_negotiations (uid, quote_id, stage, ball, last_moved_at) VALUES (?, ?, ?, 'us', ?)").run(`neg-${id}`, id, stage, day);
  };
  // Scoping: three open (20, 6 and 0 days), and one whose quote is already decided. Terms: one at exactly 7 days.
  add(1, 'scoping', '2026-11-30T12:00:00Z'); add(1, 'scoping', '2026-12-14T11:00:00Z'); add(1, 'scoping', '2026-12-20T09:00:00Z'); add(1, 'scoping', '2026-01-01T00:00:00Z', 'rejected');
  add(1, 'terms', '2026-12-13T12:00:00Z'); add(1, 'closed', '2026-12-01T00:00:00Z');
  add(2, 'legal', '2026-10-01T00:00:00Z');
  for (const u of [ANA, BEN, OTHER]) db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)').run(u);
  for (const key of AI_LICENCE_KEYS) db.prepare('INSERT OR IGNORE INTO ai_licence_caps (licence_key, daily_microusd, monthly_microusd, recorded_by) VALUES (?, 0, 0, 1)').run(key);
  const w = { answer, sent: [] as string[] };
  const env: any = { JWT_SECRET: 'unit-test-jwt-secret-0123456789-abcdef', ENVIRONMENT: 'development', DB: d1Over(db) };
  env.AI = withGuard({ run: async (_model: string, input: any) => { w.sent.push(JSON.stringify(input.messages ?? input)); return { response: w.answer, usage: { prompt_tokens: 300, completion_tokens: 100 } }; } });
  const app = new Hono<any>();
  app.onError((e: any, c) => c.json({ detail: e.message }, (AUTH_ERROR_STATUSES[e?.message] || 500) as any));
  app.route('/api/partner/pipeline', partnerPipeline).route(mount.path, limitDrafts).route('/api/ai/rail/proposals', railProposals);
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET));
    const r = await app.request(path, { method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: r.status, body: await r.json() as any };
  };
  const ask = async (who = ANA) => {
    const q = await call(who, 'POST', `${BASE}/quote`, {}); assert.equal(q.status, 200, JSON.stringify(q.body));
    const r = await call(who, 'POST', `${BASE}/run`, { confirm_quote: q.body.quote.confirm_quote }); assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const limits = () => JSON.stringify([db.prepare('SELECT * FROM partner_negotiation_wip_limits ORDER BY partner_id, stage').all(), db.prepare('SELECT * FROM partner_negotiation_wip_limit_changes').all()]);
  return Object.assign(w, { db, env, call, ask, limits });
}
const at = (t: any) => t.mock.timers.enable({ apis: ['Date'], now: NOW });
const codeOf = (r: any) => [r.status, r.body.error ?? r.body.code ?? r.body.detail];

test('the run is sent the firm’s own numbers and no client, title or price', async (t) => {
  at(t); const w = world(); await w.ask();
  const facts = JSON.parse(JSON.parse(w.sent.at(-1)!).at(-1).content);
  assert.deepEqual(facts, { stalled_after_days: 7, lanes: {
    scoping: { limit: 2, open: 3, stalled: 1, no_move_recorded: 0, days_since_last_move: [20, 6, 0] },
    terms: { limit: null, open: 1, stalled: 1, no_move_recorded: 0, days_since_last_move: [7] },
    legal: { limit: null, open: 0, stalled: 0, no_move_recorded: 0, days_since_last_move: [] },
    ready_to_sign: { limit: null, open: 0, stalled: 0, no_move_recorded: 0, days_since_last_move: [] },
  } });
  assert.doesNotMatch(w.sent.join(), /Secret|98765|example\.invalid/);
});

test('an open negotiation with no recorded move is counted as that, never as 0 days', () => {
  assert.deepEqual(limitFacts(['terms'], {}, [{ stage: 'terms', days: null }, { stage: 'terms', days: 8 }, { stage: 'legal', days: 1 }]).lanes,
    { terms: { limit: null, open: 2, stalled: 1, no_move_recorded: 1, days_since_last_move: [8] } });
});

test('an answer is kept whole or dropped whole', () => {
  const facts = limitFacts(WIP_STAGES, { scoping: 2 }, [{ stage: 'scoping', days: 20 }, { stage: 'scoping', days: 6 }, { stage: 'scoping', days: 0 }, { stage: 'terms', days: 7 }]);
  const read = (over?: Record<string, unknown>) => limitDraftFrom(said(over), facts, laneLimitOk);
  assert.deepEqual(read()!.scoping, { from: 2, suggested_limit: 4, reason: lanesOf().scoping.reason }); assert.deepEqual(read()!.terms.suggested_limit, 0, '0 is a limit');
  assert.ok(limitDraftFrom(`Here it is:\n${said()}\nDone.`, facts, laneLimitOk), 'words around the object are ignored');
  assert.ok(read({ terms: { suggested_limit: 12, reason: 'Set it to 12: 1 is open.' } }), 'a reason may name the limit it suggests');
  const ok = lanesOf().terms;
  for (const bad of [{ ...ok, suggested_limit: -1 }, { ...ok, suggested_limit: 1.5 }, { ...ok, suggested_limit: '3' }, { ...ok, suggested_limit: 2 ** 53 }, { reason: ok.reason }, { ...ok, reason: '' }, { suggested_limit: 1 },
    { ...ok, reason: '12 have waited too long.' }, null, 3]) assert.equal(read({ terms: bad }), null, JSON.stringify(bad));
  assert.equal(read({ closed: ok }), null, 'a lane the board does not have');
  const { terms: _, ...three } = lanesOf(); assert.equal(limitDraftFrom(JSON.stringify({ lanes: three }), facts, laneLimitOk), null, 'a missing lane');
  assert.equal(limitDraftFrom(JSON.stringify({ lanes: { ...three, closed: ok } }), facts, laneLimitOk), null, 'four lanes, but not these four');
  for (const junk of ['', 'no', '{}', '{"lanes":null}', undefined]) assert.equal(limitDraftFrom(junk, facts, laneLimitOk), null);
});

test('a suggestion is stored for its asker and writes no limit; Accept writes none either', async (t) => {
  at(t); const w = world(), before = w.limits(), { proposal: p, cost } = await w.ask();
  assert.deepEqual([p.kind, p.status, p.rail_option, p.record_ref, p.payload.proposal], ['proposal', 'proposed', 'propose:lane-limits', 'partner:1', 'lane_limits']);
  assert.deepEqual([p.payload.lanes.scoping.from, p.payload.lanes.scoping.suggested_limit], [2, 4]); assert.ok(Number.isSafeInteger(cost.charged_microusd) && cost.charged_microusd > 0);
  assert.equal((await w.call(ANA, 'GET', BASE)).body.proposal.uid, p.uid); assert.equal((await w.call(BEN, 'GET', BASE)).body.proposal, null, 'a colleague’s is not shown');
  assert.equal((await w.call(ANA, 'POST', `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' })).status, 200);
  assert.equal((await w.call(ANA, 'GET', BASE)).body.proposal, null, 'decided, so no longer open'); assert.equal(w.limits(), before);
});

test('a new suggestion replaces the open one; an unusable answer stores nothing and leaves the open one', async (t) => {
  at(t); const w = world(), one = (await w.ask()).proposal, two = (await w.ask()).proposal;
  const rows = () => (w.db.prepare('SELECT uid, status FROM ai_rail_proposals ORDER BY id').all() as any[]).map((r) => [r.uid, r.status]);
  assert.deepEqual(rows(), [[one.uid, 'withdrawn'], [two.uid, 'proposed']]);
  w.answer = said({ terms: { suggested_limit: 3, reason: 'It has been over for 41 days.' } }); const failed = await w.ask();
  assert.equal(failed.proposal, null); assert.ok(failed.cost.charged_microusd > 0, 'and the cost is still said'); assert.deepEqual(rows(), [[one.uid, 'withdrawn'], [two.uid, 'proposed']]);
});

test('no run without the price the person saw, and a changed board needs a new price', async (t) => {
  at(t); const w = world(), q = (await w.call(ANA, 'POST', `${BASE}/quote`, {})).body.quote;
  for (const body of [undefined, {}, { confirm_quote: 'x' }]) { const r = await w.call(ANA, 'POST', `${BASE}/run`, body); assert.deepEqual(codeOf(r), [402, 'quote_required']); assert.equal(r.body.quote.confirm_quote, q.confirm_quote); }
  assert.deepEqual(codeOf(await w.call(BEN, 'POST', `${BASE}/run`, { confirm_quote: q.confirm_quote })), [402, 'quote_required'], 'another person’s price');
  await w.call(BEN, 'PUT', '/api/partner/pipeline/negotiations/wip-limits/scoping', { limit: 5 });
  assert.deepEqual(codeOf(await w.call(ANA, 'POST', `${BASE}/run`, { confirm_quote: q.confirm_quote })), [402, 'quote_required']); assert.equal(w.sent.length, 0, 'the model was never called');
});

test('Eadwyn off, no allowance, and nothing open are refused before any charge', async (t) => {
  at(t); const w = world(), q = (await w.call(ANA, 'POST', `${BASE}/quote`, {})).body.quote;
  w.db.prepare("INSERT INTO ai_rail_preferences (uid, user_id, section, task, mode) VALUES ('off', ?, 'partner · negotiations', '', 'manual')").run(ANA);
  assert.deepEqual(codeOf(await w.call(ANA, 'POST', `${BASE}/run`, { confirm_quote: q.confirm_quote })), [403, 'assist_off']); w.db.exec('DELETE FROM ai_rail_preferences');
  w.db.exec('UPDATE ai_topup_accounts SET balance_microusd = 0'); const again = (await w.call(ANA, 'POST', `${BASE}/quote`, {})).body.quote;
  assert.equal((await w.call(ANA, 'POST', `${BASE}/run`, { confirm_quote: again.confirm_quote })).status, 402);
  // One more than a read holds is refused, not suggested from in part.
  w.db.exec(`WITH RECURSIVE k(i) AS (SELECT 1000 UNION ALL SELECT i + 1 FROM k WHERE i < 1995) INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables) SELECT i, 'many-' || i, i, 1, 1, 'x' FROM k`);
  w.db.exec("INSERT INTO quote_negotiations (uid, quote_id, stage, ball, last_moved_at) SELECT 'm-' || id, id, 'legal', 'us', '2026-12-19' FROM quotes WHERE id >= 1000");
  assert.deepEqual(codeOf(await w.call(ANA, 'POST', `${BASE}/quote`, {})), [409, 'too_many_open']);
  w.db.exec('DELETE FROM quote_negotiations WHERE quote_id = 1000'); assert.equal((await w.call(ANA, 'POST', `${BASE}/quote`, {})).status, 200, 'a thousand is read');
  w.db.exec("UPDATE quotes SET status = 'rejected' WHERE partner_id = 1"); assert.deepEqual(codeOf(await w.call(ANA, 'POST', `${BASE}/quote`, {})), [409, 'nothing_to_propose']);
  assert.equal(w.sent.length, 0);
});

test('only a partner of a firm may ask, and never about another firm', async (t) => {
  at(t); const w = world(), p = (await w.ask()).proposal;
  for (const [method, path] of [['GET', ''], ['POST', '/quote'], ['POST', '/run']]) assert.equal((await w.call(FOUNDER, method, `${BASE}${path}`, method === 'GET' ? undefined : {})).status, 403, path);
  assert.equal((await w.call(OTHER, 'GET', BASE)).body.proposal, null); assert.equal((await w.call(OTHER, 'POST', `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' })).status, 409);
  w.sent.length = 0; await w.call(OTHER, 'POST', `${BASE}/run`, { confirm_quote: (await w.call(OTHER, 'POST', `${BASE}/quote`, {})).body.quote.confirm_quote });
  assert.match(w.sent.at(-1)!, /limit\\?":9/); assert.doesNotMatch(w.sent.at(-1)!, /limit\\?":2/);
});
