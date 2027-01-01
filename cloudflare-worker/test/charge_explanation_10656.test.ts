/**
 * D10656 part 3 (#10656): one cart order's charge explained over the real route, from records the real payment webhook
 * wrote. Events and members are invented; no provider answers.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/charge_explanation_10656.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import billing from '../src/routes/billing.ts';
import { mount } from '../src/routes/access_explanation.ts';
import { explainCharge } from '../src/services/chargeExplanation.ts';

const NOW = Date.UTC(2030, 0, 15, 12);
mock.timers.enable({ apis: ['Date'], now: NOW });
globalThis.fetch = (async () => new Response('{}', { status: 500 })) as any;

const ME = 2, OTHER = 3, SECRET = 'd10656-fixture-only-secret', PI = 'pi_fixture1', AT = new Date(NOW);
const LINES = ['price_course', 'price_licence'].map((id) => ({ price_id: id, product_id: `prod_${id}`, name: id, kind: 'alacarte', quantity: 1, unit_amount: 2500, line_total: 2500 }));

const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(db);
for (const id of [ME, OTHER]) db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (?, 'founder', 'Buyer', ?, 1)").run(id, `buyer${id}@example.invalid`);
const env: any = { DB: d1Over(db), ENVIRONMENT: 'development', JWT_SECRET: SECRET, STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_SECRET_KEY: 'sk_test_fixture' };

function reset(lines: any[] = LINES) {
  db.exec('PRAGMA foreign_keys = OFF; DROP TRIGGER IF EXISTS ai_credit_ledger_no_delete;');
  for (const t of ['order_reversals', 'order_effects', 'user_products', 'orders', 'ai_credit_ledger', 'ai_topup_purchases']) db.exec(`DELETE FROM ${t}`);
  db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, vat_cents, total_cents, items_json, payment_intent_id, created_at)
    VALUES ('id_1', 'MRD-1', ?, 'pending', 'usd', 4800, 200, 5000, ?, ?, '2020-01-01 09:00:00')`).run(ME, JSON.stringify(lines), PI);
}
let n = 0;
async function send(type: string, object: Record<string, unknown>) {
  const body = JSON.stringify({ id: `evt_${++n}`, livemode: false, type, data: { object } });
  const t = Math.floor(NOW / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('whsec_fixture'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`))).toString('hex');
  const r = await billing.request('/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${mac}`, 'content-type': 'application/json' }, body }, env);
  assert.equal(r.status, 200, `${type}: ${await r.text()}`);
}
const meta = { kind: 'cart_order', order_ref: 'MRD-1', user_id: String(ME) };
const EV: Record<string, [string, Record<string, unknown>]> = {
  paid: ['payment_intent.succeeded', { id: PI, currency: 'usd', amount: 5000, metadata: meta }],
  part: ['charge.refunded', { id: 'ch_1', payment_intent: PI, currency: 'usd', amount: 5000, amount_refunded: 2000 }],
  full: ['charge.refunded', { id: 'ch_1', payment_intent: PI, currency: 'usd', amount: 5000, amount_refunded: 5000 }],
  open: ['charge.dispute.created', { id: 'dp_1', payment_intent: PI, charge: 'ch_1', amount: 5000, currency: 'usd', status: 'needs_response' }],
  won: ['charge.dispute.closed', { id: 'dp_1', payment_intent: PI, charge: 'ch_1', amount: 5000, currency: 'usd', status: 'won' }],
  lost: ['charge.dispute.closed', { id: 'dp_1', payment_intent: PI, charge: 'ch_1', amount: 5000, currency: 'usd', status: 'lost' }],
};
const run = async (...names: string[]) => { reset(); for (const e of names) await send(...EV[e]); };
const mine = async () => (await explainCharge(env, ME, 'MRD-1', AT))!;
const kinds = (r: any) => r.timeline.map((e: any) => e.kind);
async function get(ref: string, user: number | null, e: any = env) {
  const a = new Hono();
  a.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message] ?? 500) as any));
  a.route(mount.path, mount.router);
  const headers: Record<string, string> = {};
  if (user != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: user }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  const r = await a.request(`${mount.path}/charges/${ref}`, { headers }, e);
  return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as any };
}
const permutations = (xs: string[]): string[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));

test('a partial refund: charged, refunded and net add up, the licence stays, and the two missing dates are Not recorded', async () => {
  await run('paid', 'part');
  db.exec("UPDATE orders SET paid_at = '2030-01-01 09:01:00'; UPDATE user_products SET activated_at = '2030-01-01 09:01:00'; UPDATE order_reversals SET created_at = '2030-01-09 11:05:00', updated_at = '2030-01-09 11:05:00'");
  const r = await mine();
  assert.deepEqual(r.amounts, { charged_cents: 5000, refunded_cents: 2000, lost_dispute_cents: 0, open_dispute_cents: 0, net_cents: 3000, net_reason: null });
  assert.deepEqual(r.licences.map((l) => [l.label, l.state]), [['price_course', 'active'], ['price_licence', 'active']]);
  assert.deepEqual(r.refunds, [{ state: 'partial', amount_cents: 2000, first_recorded_at: '2030-01-09T11:05:00.000Z', last_recorded_at: '2030-01-09T11:05:00.000Z',
    requested_at: null, requested_reason: 'Not recorded', settled_at: null, settled_reason: 'Not recorded' }]);
  assert.deepEqual(kinds(r), ['ordered', 'paid', 'licence_added', 'licence_added', 'refund_recorded']);
  assert.equal(r.timeline[0].at, '2020-01-01T09:00:00.000Z');
});

test('every order of a payment, a refund and a dispute explains the same, and nothing late restores a licence', async () => {
  for (const [set, net, state, refunded, lost] of [
    [['paid', 'part', 'full'], 0, 'removed_on_record', 5000, 0],
    [['paid', 'open', 'lost'], 0, 'removed_on_record', 0, 5000],
    [['paid', 'open', 'won', 'part'], 3000, 'active', 2000, 0],
  ] as const) {
    const seen = new Set<string>();
    for (const seq of permutations([...set])) {
      await run(...seq, ...seq);
      const r = await mine();
      assert.deepEqual([r.amounts.net_cents, r.amounts.refunded_cents, r.amounts.lost_dispute_cents], [net, refunded, lost], seq.join(' > '));
      assert.deepEqual([...new Set(r.licences.map((l) => l.state))], [state], seq.join(' > '));
      seen.add(JSON.stringify([r.amounts, r.licences.map((l) => l.state), r.disputes.map((d) => d.state)]));
    }
    assert.equal(seen.size, 1, set.join(', '));
  }
});

test('a removed licence is removed on record, never stated as fact, because a second payment may stand', async () => {
  await run('paid', 'full');
  const [l] = (await mine()).licences;
  assert.equal(l.state, 'removed_on_record');
  assert.match(l.removal_reason!, /^Not verified: a second payment/);
  assert.ok(l.removed_at);
});

test('a refund of another payment for the order is reported apart and does not lower the net', async () => {
  await run('paid');
  assert.equal((await mine()).other_payment.seen, false);
  await send('charge.refunded', { id: 'ch_2', payment_intent: 'pi_second', currency: 'usd', amount: 5000, amount_refunded: 5000, metadata: meta });
  const r = await mine();
  assert.deepEqual([r.amounts.net_cents, r.amounts.refunded_cents, r.refunds, r.other_payment.seen], [5000, 0, [], true]);
  assert.ok(!kinds(r).includes('refund_recorded'));
  db.prepare("INSERT INTO order_reversals (order_ref, source_ref, payment_intent_id, kind, state, amount_cents) VALUES ('MRD-1', 'dp_2', 'pi_second', 'dispute', 'lost', 5000)").run();
  const lost = await mine();
  assert.deepEqual([lost.amounts.net_cents, lost.disputes], [5000, []]);
});

test('a second token pack payment that was credited is seen', async () => {
  pack([]);
  assert.equal((await mine()).other_payment.seen, false);
  const second = db.prepare(`INSERT INTO ai_topup_purchases(payment_intent_id, order_ref, user_id, price_id, credit_microusd, expected_total_cents, currency, credited_at)
    VALUES (?, 'MRD-1', ?, 'price_pack', 50000000, 5000, 'usd', ?)`);
  second.run('pi_opened', ME, null);
  assert.equal((await mine()).other_payment.seen, false, 'a checkout that was only opened is not a payment');
  second.run('pi_second', ME, '2030-01-01 09:05:00');
  assert.equal((await mine()).other_payment.seen, true);
});

test('events recorded in one second keep the order they happened in', async () => {
  pack([['refund', -1, 'rf:ch_9:5000', '2030-01-01 09:01:00'], ['purchase', 50_000_000, `pi:${PI}`, '2030-01-01 09:01:00']]);
  db.exec("UPDATE orders SET created_at = '2030-01-01 09:01:00'");
  assert.deepEqual(kinds(await mine()), ['ordered', 'paid', 'tokens_added', 'refund_recorded', 'tokens_taken_back']);
  assert.equal((await mine()).refunds[0].state, 'full');
});

test('an open dispute is shown and leaves the net; a refund and a lost dispute that overlap are Not verified', async () => {
  await run('paid', 'open');
  const open = await mine();
  assert.deepEqual([open.amounts.open_dispute_cents, open.amounts.net_cents, open.licences[0].state], [5000, 5000, 'active']);
  assert.deepEqual(kinds(open).slice(-1), ['dispute_opened']);
  await run('paid', 'part', 'lost');
  const both = await mine();
  assert.deepEqual([both.amounts.net_cents, both.amounts.net_reason], [null, 'Not verified']);
  assert.ok(!kinds(both).includes('dispute_opened'), 'no opening was recorded, so none is invented');
});

test('an unpaid order has no charge and no net, and a licence past its end reads ended', async () => {
  reset();
  const r = await mine();
  assert.deepEqual([r.status, r.amounts.charged_cents, r.amounts.net_cents, r.amounts.net_reason], ['pending', null, null, 'Not paid']);
  assert.deepEqual(kinds(r), ['ordered']);
  await run('paid');
  db.exec("UPDATE user_products SET expires_at = '2030-01-15 12:00:00' WHERE price_id = 'price_course'; UPDATE user_products SET expires_at = '2030-01-15 12:00:01' WHERE price_id = 'price_licence'");
  assert.deepEqual((await mine()).licences.map((l) => l.state).sort(), ['active', 'ended']);
});

test('the invoice is compared with the charge only when there is one', async () => {
  await run('paid');
  db.exec('UPDATE orders SET invoice_number = NULL');
  assert.deepEqual((await mine()).invoice, { number: null, reason: 'Not recorded', matches_charge: null });
  db.exec("UPDATE orders SET invoice_number = 'INV-1'");
  assert.deepEqual((await mine()).invoice, { number: 'INV-1', reason: null, matches_charge: true });
  db.exec('UPDATE orders SET vat_cents = 0');
  assert.equal((await mine()).invoice.matches_charge, false);
});

/** A paid token-pack order whose refunds were recorded before D10440, so only in the AI ledger. */
function pack(rows: [string, number, string, string, number?][], dispute: string | null = null) {
  reset([]);
  db.exec("UPDATE orders SET status = 'paid', paid_at = '2030-01-01 09:01:00'");
  db.prepare(`INSERT INTO ai_topup_purchases(payment_intent_id, order_ref, user_id, price_id, credit_microusd, expected_total_cents, currency, credited_at, dispute_state, updated_at)
    VALUES (?, 'MRD-1', ?, 'price_pack', 50000000, 5000, 'usd', '2030-01-01 09:02:00', ?, '2030-01-12 00:00:00')`).run(PI, ME, dispute);
  for (const [kind, delta, ref, at, short] of rows) {
    db.prepare(`INSERT INTO ai_credit_ledger(user_id, kind, delta_microusd, source_ref, payment_intent_id, shortfall_microusd, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, 'payment_webhook', ?)`)
      .run(ME, kind, delta, ref, PI, short ?? 0, at);
  }
}

test('a token pack: the ledger gives the refund total once per charge, and what was already used', async () => {
  pack([['purchase', 50_000_000, `pi:${PI}`, '2030-01-01 09:02:00'], ['refund', -10_000_000, 'rf:ch_9:1000', '2030-01-05 00:00:00'],
    ['refund', -5_000_000, 'rf:ch_9:2500', '2030-01-06 00:00:00', 10_000_000]]);
  const r = await mine();
  assert.deepEqual([r.amounts.refunded_cents, r.amounts.net_cents], [2500, 2500], 'the running total, not the sum of its steps');
  assert.equal(r.refunds[0].state, 'partial');
  assert.deepEqual(r.refunds.map((x) => [x.first_recorded_at, x.last_recorded_at]), [['2030-01-05T00:00:00.000Z', '2030-01-06T00:00:00.000Z']]);
  assert.deepEqual(kinds(r), ['ordered', 'paid', 'tokens_added', 'tokens_taken_back', 'refund_recorded', 'tokens_taken_back']);
  assert.deepEqual(r.timeline.at(-1), { at: '2030-01-06T00:00:00.000Z', kind: 'tokens_taken_back', microusd: 5_000_000, shortfall_microusd: 10_000_000 });
  // The same charge in both records counts once.
  db.prepare("INSERT INTO order_reversals (order_ref, source_ref, payment_intent_id, kind, state, amount_cents, created_at, updated_at) VALUES ('MRD-1', 'ch_9', ?, 'refund', 'partial', 2500, '2030-01-06 00:00:00', '2030-01-06 00:00:00')").run(PI);
  const merged = await mine();
  assert.deepEqual([merged.amounts.refunded_cents, merged.refunds.length, merged.refunds[0].first_recorded_at], [2500, 1, '2030-01-05T00:00:00.000Z']);
});

test('a pack dispute from before the amounts were kept: its amount is Not recorded, so a loss leaves the net unverified', async () => {
  pack([['dispute', -50_000_000, 'dp:dp_8', '2030-01-10 00:00:00']], 'lost');
  const lost = await mine();
  assert.deepEqual(lost.disputes.map((d) => [d.state, d.amount_cents, d.amount_reason]), [['lost', null, 'Not recorded']]);
  assert.deepEqual([lost.amounts.lost_dispute_cents, lost.amounts.net_cents, lost.amounts.net_reason], [null, null, 'Not verified']);
  assert.deepEqual(kinds(lost).slice(-1), ['dispute_lost']);
  pack([['dispute', -1, 'dp:dp_7', '2030-01-10 00:00:00']], 'open');
  assert.deepEqual([(await mine()).amounts.open_dispute_cents, (await mine()).amounts.net_cents], [null, 5000]);
  pack([['dispute', -1, 'dp:dp_6', '2030-01-10 00:00:00'], ['dispute_won', 1, 'dw:dp_6', '2030-01-11 00:00:00']], 'lost');
  const won = await mine();
  assert.deepEqual([won.disputes[0].state, won.amounts.net_cents], ['won', 5000]);
  assert.deepEqual(kinds(won).slice(-2), ['dispute_won', 'tokens_returned']);
});

test('the route: the caller\'s order only, no provider id, no caching, and a failed read is Unreadable', async () => {
  await run('paid', 'part', 'open');
  const r = await get('MRD-1', ME);
  assert.deepEqual([r.status, r.cache, r.body.order_ref, r.body.payer], [200, 'private, no-store', 'MRD-1', 'you']);
  assert.doesNotMatch(JSON.stringify(r.body), /pi_|ch_1|dp_1|example\.invalid/);
  const [theirs, none] = [await get('MRD-1', OTHER), await get('MRD-404', ME)];
  assert.equal(theirs.status, 404);
  assert.deepEqual(theirs, none, 'another member\'s order and a missing one read the same');
  assert.equal(theirs.body.error, 'order_not_found');
  assert.equal((await get('MRD-1', null)).status, 401);
  const broken = { ...env, DB: { prepare: (s: string) => env.DB.prepare(s), batch: async () => { throw new Error('D1 secret detail'); } } };
  const bad = await get('MRD-1', ME, broken);
  assert.deepEqual([bad.status, bad.body.error], [503, 'charge_unreadable']);
  assert.doesNotMatch(JSON.stringify(bad.body), /secret detail/);
  const partial = { ...env, DB: { prepare: (q: string) => env.DB.prepare(q), batch: async (q: any) => (await env.DB.batch(q)).map((x: any, i: number) => (i === 0 ? { success: false, results: [] } : x)) } };
  assert.equal((await get('MRD-1', ME, partial)).status, 503, 'one failed read is not an empty list');
});

test('it writes nothing', async () => {
  await run('paid', 'part');
  const all = () => JSON.stringify(['orders', 'order_reversals', 'user_products', 'order_effects', 'ai_topup_purchases'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
  const before = all();
  await get('MRD-1', ME);
  assert.equal(all(), before);
});
