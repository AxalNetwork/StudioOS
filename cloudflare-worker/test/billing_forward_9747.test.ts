/**
 * D9747 (#9747) — HQ's customer-to-branch registry and the signed forwarding of Stripe events.
 *
 * Three databases with the whole migrated schema: HQ and two branches, `fr` and `ae`. Events enter through HQ's real
 * webhook route, the real sweep signs and sends them, and each branch's real intake records them. Every payment,
 * customer and key is synthetic, and a write to Stripe or a call to anything else fails the run.
 *
 *   F1  switched off, a branch customer's event queues nothing and the sweep sends nothing
 *   F2  a verified customer's events reach their branch only, once, with currency and amounts kept and no personal data
 *   F3  a replay, a lost answer and a second sweep record one row each
 *   F4  a transfer: later sales go to the new branch, and a refund or dispute follows its own sale
 *   F5  HQ's own customer, a proposal and an event before the start date are not forwarded; an unknown dispute waits for a person
 *   F6  a branch that is unbound, unprovisioned or failing keeps its events queued, and holds nobody else's
 *   F7  the branch refuses a changed body, another branch's message, another branch's key, an old one and a malformed one
 *   F8  a missing amount stays missing, and a branch that joined mid-quarter reports `incomplete`, never a whole figure
 *   F10 a refund or dispute whose sale HQ kept stays at HQ
 *   F11 a quarter is whole only when HQ confirms every invoice was delivered
 *   R1  the registry: one owner at a time, proposals route nothing, overlaps and stale decisions are refused, history is kept
 *   R2  the routes: Super Admin with a fresh step-up only; the view names the switch and the faults; HQ only
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/billing_forward_9747.test.ts
 */
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import billing from '../src/routes/billing.ts';
import { mount } from '../src/routes/admin_billing_branches.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { decideBinding, endBinding, proposeBinding, transferBinding } from '../src/services/billingBranches.ts';
import { branchForwardSecret, deliverStripeForwards, recordForwardedStripeEvent, signForBranch } from '../src/services/billingForward.ts';
import { forwardedSales } from '../src/services/billingForwardGap.ts';
import { deriveBranchSecret } from '../../scripts/billing-forward-secret.mjs';
import { branchRevenueSummary } from '../src/rpc/branchOps.ts';
import { sha256Hex } from '../src/rpc/secret.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const KEY = 'synthetic-forward-key-not-a-secret';
const SUPER = 1, ADMIN = 2;
const T0 = Date.parse('2026-12-01T10:00:00Z');
const sec = (ms: number) => Math.floor(ms / 1000);
const HOUR = 3_600_000;

// HQ's own refund handler reads the payment from Stripe before this feature runs; those reads are answered here. A
// write to Stripe, or a call to anything else, is recorded and fails the run.
const calledOut: string[] = [];
const realFetch = globalThis.fetch;
before(() => { globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(typeof input === 'string' ? input : input?.url), method = String(init.method ?? 'GET').toUpperCase();
  if (method === 'GET' && url.startsWith('https://api.stripe.com/v1/')) return new Response(JSON.stringify({ id: 'pi_stub', metadata: {} }), { headers: { 'content-type': 'application/json' } });
  calledOut.push(`${method} ${url}`);
  throw new Error('no network in this suite');
}) as any; });
after(() => { globalThis.fetch = realFetch; assert.deepEqual(calledOut, []); });

function database(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  // The ledger's coverage row is stamped when a database is migrated; these were migrated long before the events.
  db.exec("DROP TRIGGER trg_financial_event_coverage_immutable; UPDATE financial_event_coverage SET coverage_starts_at = '2026-01-01T00:00:00Z'");
  return db;
}
// Each database is built once; every world runs inside a savepoint that `close` rolls back, schema changes included.
const BUILT = [database(), database(), database()] as const;
async function world(over: Record<string, unknown> = {}) {
  const [hq, fr, ae] = BUILT;
  for (const d of BUILT) d.exec('SAVEPOINT world');
  hq.exec(`INSERT INTO users (id, role, name, email, is_active) VALUES (1, 'admin', 'Sue Super', 'sue@example.test', 1), (2, 'admin', 'Ada Admin', 'ada@example.test', 1);
    INSERT INTO super_admins (user_id) VALUES (1);
    INSERT INTO licence_deployments (licence_uid, code, hostname, worker_name, d1_name, status) VALUES
      ('lic-fr', 'fr', 'fr.example.test', 'w-fr', 'd-fr', 'live'), ('lic-ae', 'ae', 'ae.example.test', 'w-ae', 'd-ae', 'live');`);
  // Account 5 is somebody else in each database, so an HQ account id must never travel.
  fr.exec("INSERT INTO users (id, role, name, email, is_active, stripe_customer_id) VALUES (5, 'founder', 'Not The Payer', 'five@example.test', 1, NULL), (6, 'founder', 'Fleur Payer', 'fleur@example.test', 1, 'cus_fleur')");
  for (const code of ['fr', 'ae']) hq.prepare('UPDATE licence_deployments SET rpc_secret_hash = ? WHERE code = ?').run(await sha256Hex(`rpc-${code}`), code);
  const hqBinding = { forwardedSales: (...a: [string, string, string, string]) => forwardedSales(env, ...a) };
  const branchEnv = async (db: DatabaseSync, code: string) => ({ DB: d1Over(db), BRANCH_CODE: code, BILLING_FORWARD_SECRET: await branchForwardSecret(KEY, code), RPC_SECRET: `rpc-${code}`, HQ: hqBinding }) as any;
  const frEnv = await branchEnv(fr, 'fr'), aeEnv = await branchEnv(ae, 'ae');
  const stub = (e: any) => ({ recordForwardedStripeEvent: (m: any) => recordForwardedStripeEvent(e, m, clock.now) });
  const clock = { now: T0 };
  const env = {
    DB: d1Over(hq), JWT_SECRET, ENVIRONMENT: 'test', STRIPE_SECRET_KEY: 'sk_test_synthetic', BILLING_EVENT_FORWARDING: 'on', BILLING_FORWARD_KEY: KEY,
    BRANCH_FR: stub(frEnv), BRANCH_AE: stub(aeEnv), ...over,
  } as any;
  return { hq, fr, ae, env, frEnv, aeEnv, clock, close: () => { for (const d of BUILT) d.exec('ROLLBACK TO world; RELEASE world'); } };
}
type World = Awaited<ReturnType<typeof world>>;

const app = new Hono();
app.route('/api/billing', billing as any);
app.route(mount.path, mount.router as any);
app.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message ?? ''] ?? 500) as any));

let seq = 0;
async function webhook(w: World, type: string, object: Record<string, unknown>, at: number, extra: Record<string, unknown> = {}, id = `evt_${++seq}`) {
  const res = await app.request('/api/billing/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, livemode: false, type, created: sec(at), data: { object, ...extra } }) }, w.env);
  assert.equal(res.status, 200, `${type} ${id}: ${await res.clone().text()}`);
  return { id, status: res.status, body: await res.json() as any };
}
const invoice = (n: string, cus: string | null, over: Record<string, unknown> = {}) => ({
  id: `in_${n}`, object: 'invoice', customer: cus, amount_paid: 4900, currency: 'eur', charge: `ch_${n}`, payment_intent: `pi_${n}`,
  customer_name: 'Fleur Payer', customer_email: 'fleur@example.test', customer_address: { line1: '1 Rue Synthetic' },
  subscription_details: { metadata: { kind: 'tier', user_id: '5', company_id: '9', project_id: '8' } }, ...over,
});
const charge = (n: string, cus: string | null, at: number, over: Record<string, unknown> = {}) => ({
  id: `ch_${n}`, object: 'charge', customer: cus, amount: 4900, amount_captured: 4900, captured: true, currency: 'eur', created: sec(at), invoice: `in_${n}`, payment_intent: `pi_${n}`,
  billing_details: { email: 'fleur@example.test', name: 'Fleur Payer' }, payment_method_details: { card: { last4: '4242' } }, metadata: { user_id: '5' }, ...over,
});
const ledger = (db: DatabaseSync) => db.prepare('SELECT * FROM financial_events ORDER BY id').all() as any[];
const queue = (w: World) => w.hq.prepare('SELECT * FROM stripe_event_forwards ORDER BY id').all() as any[];
const sweep = (w: World, at = w.clock.now) => { w.clock.now = at; return deliverStripeForwards(w.env, at, 200); };
async function own(w: World, customer: string, code: string, from = '2026-11-01T00:00:00Z') {
  const p: any = await proposeBinding(w.env, { customer_ref: customer, branch_code: code, source: 'operator', effective_from: from, reason: 'Synthetic.', actor_user_id: SUPER }, T0);
  assert.equal(p.ok, true, JSON.stringify(p));
  const v: any = await decideBinding(w.env, p.uid, 'verify', SUPER, T0);
  assert.equal(v.ok, true, JSON.stringify(v));
  return p.uid as string;
}

test('F1 · switched off, nothing is queued or sent; only the exact word `on` switches it', async () => {
  for (const flag of [undefined, '', 'true', 'ON', '1']) {
    const w = await world({ BILLING_EVENT_FORWARDING: flag });
    try {
      await own(w, 'cus_fleur', 'fr');
      assert.equal((await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0)).status, 200);
      assert.equal(ledger(w.hq).length, 1, 'HQ still records its own ledger row');
      assert.deepEqual([queue(w).length, await sweep(w), ledger(w.fr).length], [0, { delivered: 0, waiting: 0, refused: 0 }, 0], `flag ${flag}`);
    } finally { w.close(); }
  }
  const noKey = await world({ BILLING_FORWARD_KEY: undefined });
  try {
    await own(noKey, 'cus_fleur', 'fr');
    await webhook(noKey, 'invoice.paid', invoice('a', 'cus_fleur'), T0);
    await sweep(noKey);
    assert.deepEqual([queue(noKey)[0].state, queue(noKey)[0].attempts, ledger(noKey.fr).length], ['queued', 0, 0], 'without the key it queues and never sends unsigned');
  } finally { noKey.close(); }
});

test('F2 · each verified customer\'s events reach their own branch, once, in their own currency, with no personal data or HQ account id', async () => {
  const w = await world();
  try {
    await own(w, 'cus_fleur', 'fr');
    await own(w, 'cus_amir', 'ae');
    await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0);
    await webhook(w, 'charge.succeeded', charge('a', 'cus_fleur', T0), T0);
    await webhook(w, 'invoice.paid', invoice('b', 'cus_amir', { currency: 'aed', amount_paid: 18000 }), T0);
    await webhook(w, 'customer.updated', { id: 'cus_fleur', object: 'customer', email: 'fleur@example.test' }, T0);
    assert.deepEqual(await sweep(w), { delivered: 3, waiting: 0, refused: 0 });
    const pick = (r: any) => [r.kind, r.customer_ref, r.currency, r.gross_cents, r.revenue_stream, r.licence_uid];
    assert.deepEqual(ledger(w.fr).map(pick), [['invoice', 'cus_fleur', 'EUR', 4900, 'tier', 'lic-fr'], ['charge', 'cus_fleur', 'EUR', 4900, null, 'lic-fr']]);
    assert.deepEqual(ledger(w.ae).map(pick), [['invoice', 'cus_amir', 'AED', 18000, 'tier', 'lic-ae']]);
    // The branch knows its own account by the customer id, never HQ's account 5.
    assert.deepEqual(ledger(w.fr).map((r) => [r.user_id, r.company_id, r.project_id]), [[6, null, null], [6, null, null]]);
    // HQ's ledger is the same events; only the attribution differs.
    const amounts = (rows: any[]) => rows.map((r) => [r.source_event_id, r.kind, r.livemode, r.currency, r.gross_cents, r.refund_cents, r.net_cents, r.occurred_at, r.object_ref, r.charge_ref, r.payment_intent_ref, r.invoice_ref, r.customer_ref]);
    assert.deepEqual([...amounts(ledger(w.fr)), ...amounts(ledger(w.ae))], amounts(ledger(w.hq)));
    for (const q of queue(w)) for (const s of ['Fleur', 'example.test', 'Synthetic', '4242', 'user_id', 'company_id', 'project_id']) assert.ok(!q.body.includes(s), `the queued event carries ${s}`);
  } finally { w.close(); }
});

test('F3 · a replayed webhook, a lost answer and a second sweep add nothing', async () => {
  const w = await world();
  try {
    await own(w, 'cus_fleur', 'fr');
    const first = await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0);
    w.hq.prepare('UPDATE stripe_webhook_events SET handled_at = NULL WHERE event_id = ?').run(first.id);
    assert.equal((await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0, {}, first.id)).status, 200);
    assert.equal(queue(w).length, 1);
    const real = w.env.BRANCH_FR.recordForwardedStripeEvent;
    w.env.BRANCH_FR.recordForwardedStripeEvent = async (m: any) => { await real(m); throw new Error('the answer was lost'); };
    assert.deepEqual(await sweep(w), { delivered: 0, waiting: 1, refused: 0 });
    assert.deepEqual([ledger(w.fr).length, queue(w)[0].state, queue(w)[0].last_error], [1, 'queued', 'unreachable']);
    w.env.BRANCH_FR.recordForwardedStripeEvent = real;
    assert.deepEqual(await sweep(w, T0 + 1000), { delivered: 0, waiting: 0, refused: 0 }, 'it waits before trying again');
    assert.deepEqual(await sweep(w, T0 + HOUR), { delivered: 1, waiting: 0, refused: 0 });
    assert.deepEqual(await sweep(w, T0 + 2 * HOUR), { delivered: 0, waiting: 0, refused: 0 });
    assert.equal(ledger(w.fr).length, 1, 'one payment, one row');
  } finally { w.close(); }
});

test('F4 · after a transfer, new sales go to the new branch and a refund or dispute follows its own sale', async () => {
  const w = await world();
  try {
    const uid = await own(w, 'cus_fleur', 'fr');
    await webhook(w, 'charge.succeeded', charge('old', 'cus_fleur', T0), T0);
    const moved: any = await transferBinding(w.env, uid, { branch_code: 'ae', reason: 'The company moved.' }, SUPER, T0 + HOUR);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    await webhook(w, 'charge.succeeded', charge('new', 'cus_fleur', T0 + 2 * HOUR), T0 + 2 * HOUR);
    await webhook(w, 'charge.refunded', charge('old', 'cus_fleur', T0, { amount_refunded: 900 }), T0 + 3 * HOUR, { previous_attributes: { amount_refunded: 0 } });
    await webhook(w, 'charge.dispute.created', { id: 'dp_1', object: 'dispute', charge: 'ch_old', payment_intent: 'pi_old', amount: 4000, currency: 'eur', status: 'needs_response' }, T0 + 4 * HOUR);
    // A sale made before the transfer whose own event never reached HQ: its refund is dated by the charge.
    await webhook(w, 'charge.refunded', charge('unseen', 'cus_fleur', T0 + 60_000, { amount_refunded: 100, invoice: null }), T0 + 5 * HOUR, { previous_attributes: { amount_refunded: 0 } });
    assert.equal((await sweep(w, T0 + 6 * HOUR)).delivered, 5);
    const pick = (r: any) => [r.kind, r.charge_ref, r.gross_cents, r.refund_cents, r.customer_ref];
    assert.deepEqual(ledger(w.fr).map(pick), [['charge', 'ch_old', 4900, 0, 'cus_fleur'], ['refund', 'ch_old', 0, 900, 'cus_fleur'], ['dispute', 'ch_old', 0, 4000, 'cus_fleur'], ['refund', 'ch_unseen', 0, 100, 'cus_fleur']]);
    assert.deepEqual(ledger(w.ae).map(pick), [['charge', 'ch_new', 4900, 0, 'cus_fleur']]);
  } finally { w.close(); }
});

test('F5 · HQ\'s own customer, a proposal and a payment before the start date stay at HQ; a dispute HQ cannot place waits for a person', async () => {
  const w = await world();
  try {
    await own(w, 'cus_fleur', 'fr', '2026-12-01T10:00:00Z');
    await proposeBinding(w.env, { customer_ref: 'cus_maybe', branch_code: 'fr', source: 'backfill', effective_from: '2026-01-01T00:00:00Z', reason: 'Synthetic.', actor_user_id: SUPER }, T0);
    await webhook(w, 'invoice.paid', invoice('hq', 'cus_hq'), T0);
    await webhook(w, 'invoice.paid', invoice('maybe', 'cus_maybe'), T0);
    await webhook(w, 'invoice.paid', invoice('none', null), T0);
    await webhook(w, 'invoice.paid', invoice('early', 'cus_fleur'), T0 - 1000);
    await webhook(w, 'charge.refunded', charge('early', 'cus_fleur', T0 - 1000, { amount_refunded: 100 }), T0 + HOUR, { previous_attributes: { amount_refunded: 0 } });
    assert.equal(queue(w).length, 0);
    await webhook(w, 'charge.dispute.created', { id: 'dp_2', object: 'dispute', charge: 'ch_unknown', amount: 100, currency: 'eur', status: 'needs_response' }, T0);
    assert.deepEqual(queue(w).map((q) => [q.state, q.branch_code, q.body]), [['unresolved', null, null]]);
    await webhook(w, 'invoice.paid', invoice('at', 'cus_fleur'), T0);
    assert.deepEqual(await sweep(w), { delivered: 1, waiting: 0, refused: 0 }, 'the start instant itself belongs to the branch');
    assert.equal(ledger(w.hq).length, 7, 'HQ\'s own ledger holds every one of them');
  } finally { w.close(); }
});

test('F6 · an unbound, unprovisioned or failing branch keeps its events queued and holds up nobody else\'s', async () => {
  for (const [name, breakIt, error] of [
    ['unbound', (w: World) => { delete w.env.BRANCH_FR; }, 'not_bound'],
    ['unprovisioned', (w: World) => { delete w.frEnv.BILLING_FORWARD_SECRET; }, 'not_provisioned'],
    ['store down', (w: World) => { w.fr.exec("CREATE TRIGGER down BEFORE INSERT ON financial_events BEGIN SELECT RAISE(ABORT, 'down'); END"); }, 'unreachable'],
    ['silent', (w: World) => { w.env.BRANCH_FR.recordForwardedStripeEvent = () => new Promise(() => {}); }, 'unreachable'],
  ] as Array<[string, (w: World) => void, string]>) {
    const w = await world();
    try {
      await own(w, 'cus_fleur', 'fr');
      await own(w, 'cus_amir', 'ae');
      breakIt(w);
      await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0);
      await webhook(w, 'charge.succeeded', charge('a', 'cus_fleur', T0), T0);
      await webhook(w, 'invoice.paid', invoice('b', 'cus_amir'), T0);
      assert.deepEqual(await sweep(w), { delivered: 1, waiting: 2, refused: 0 }, name);
      assert.deepEqual(queue(w).map((q) => [q.state, q.last_error]), [['queued', error], ['queued', error], ['delivered', null]], name);
      assert.deepEqual([ledger(w.fr).length, ledger(w.ae).length], [0, 1], name);
    } finally { w.close(); }
  }
  // The wait grows and stops growing at six hours.
  const w = await world();
  try {
    await own(w, 'cus_fleur', 'fr');
    delete w.env.BRANCH_FR;
    await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0);
    let at = T0;
    const waits: number[] = [];
    for (let i = 0; i < 12; i += 1) { await sweep(w, at); const next = Date.parse(queue(w)[0].next_attempt_at); waits.push((next - at) / 60_000); at = next; }
    assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 64, 128, 256, 360, 360, 360]);
  } finally { w.close(); }
});

test('F7 · the branch refuses a changed body, another branch\'s message or key, an old message and a malformed event; HQ\'s own tier has no intake', async () => {
  const w = await world();
  try {
    const body = JSON.stringify({ id: 'evt_x', type: 'invoice.paid', livemode: false, created: sec(T0), data: { object: invoice('x', 'cus_fleur') } });
    const good = await signForBranch(KEY, 'fr', body, T0);
    assert.equal(deriveBranchSecret(KEY, 'fr'), await branchForwardSecret(KEY, 'fr'), 'the operator script derives what the Worker checks');
    const send = (m: any, e = w.frEnv, at = T0) => recordForwardedStripeEvent(e, m, at);
    const code = async (p: Promise<any>) => { const r = await p; return r.ok ? 'ok' : r.code; };
    assert.equal(await code(send({ ...good, body: body.replace('4900', '9900') })), 'bad_signature');
    assert.equal(await code(send({ ...good, sent_at: T0 + 1 })), 'bad_signature');
    assert.equal(await code(send({ ...good, signature: '' })), 'bad_signature');
    assert.equal(await code(send(await signForBranch('another-key', 'fr', body, T0))), 'bad_signature');
    assert.equal(await code(send(good, w.aeEnv)), 'wrong_branch');
    assert.equal(await code(send({ ...good, branch: 'ae' }, w.aeEnv)), 'bad_signature', 'fr\'s signature does not open ae');
    assert.equal(await code(send(good, w.frEnv, T0 + 10 * 60_000 + 1)), 'stale');
    for (const bad of ['{', 'null', '{"id":"evt_y","type":"customer.created","data":{"object":{}}}', '{"id":"","type":"invoice.paid","data":{"object":{}}}', '{"id":"evt_y","type":"invoice.paid"}']) {
      assert.equal(await code(send(await signForBranch(KEY, 'fr', bad, T0))), 'invalid_event', bad);
    }
    assert.equal(ledger(w.fr).length + ledger(w.ae).length, 0);
    assert.deepEqual(await send(good), { ok: true, recorded: true });
    assert.deepEqual(await send(good), { ok: true, recorded: false }, 'the same event counts once');
    await assert.rejects(send(good, w.env), /only live on a branch/);
    // An event the branch calls invalid stops; it is not sent again.
    await own(w, 'cus_fleur', 'fr');
    await webhook(w, 'invoice.paid', invoice('z', 'cus_fleur'), T0);
    w.hq.exec("UPDATE stripe_event_forwards SET body = '{}'");
    assert.deepEqual([await sweep(w), queue(w)[0].state, queue(w)[0].last_error], [{ delivered: 0, waiting: 0, refused: 1 }, 'refused', 'invalid_event']);
  } finally { w.close(); }
});

test('F8 · a missing amount stays missing; a branch reports its measured gross, `incomplete` from mid-quarter, and `not_recorded` with nothing', async () => {
  const w = await world();
  try {
    const subs = async (db: any) => (await branchRevenueSummary(db, '2026-Q4')).streams.find((s: any) => s.stream === 'subscriptions') as any;
    const empty = await subs(w.frEnv);
    assert.deepEqual([empty.gross_cents, empty.state], [null, 'not_recorded']);
    assert.doesNotMatch(empty.reason, /empty by design/, 'a provisioned branch is not described as unprovisioned');
    assert.match((await subs({ ...w.frEnv, BILLING_FORWARD_SECRET: undefined })).reason, /empty by design/);
    await own(w, 'cus_fleur', 'fr');
    // Test-mode rows are not revenue, so these are stamped live as production's are.
    const live = async (n: string, over = {}) => { await webhook(w, 'invoice.paid', invoice(n, 'cus_fleur', over), T0); w.hq.exec("UPDATE stripe_event_forwards SET body = replace(body, '\"livemode\":false', '\"livemode\":true')"); };
    await live('a');
    await sweep(w);
    const one = await subs(w.frEnv);
    assert.deepEqual([one.gross_cents, one.currency, one.state], [4900, 'EUR', 'incomplete']);
    assert.match(one.reason, /HQ forwarded the first Stripe event to this branch on/);
    // The same rows, first forwarded before the quarter began, are a whole figure.
    w.fr.exec("DROP TRIGGER trg_financial_events_immutable; UPDATE financial_events SET recorded_at = '2026-09-30T23:59:59Z'");
    assert.deepEqual([(await subs(w.frEnv)).state, (await subs(w.frEnv)).gross_cents], ['complete', 4900]);
    await live('b', { amount_paid: undefined });
    await sweep(w);
    assert.deepEqual(ledger(w.fr).map((r) => r.gross_cents), [4900, null], 'never 0');
    assert.equal((await subs(w.frEnv)).state, 'incomplete');
  } finally { w.close(); }
});

test('R1 · one owner at a time: overlaps, stale decisions and bad input are refused, a transfer leaves no gap, and history cannot be edited', async () => {
  const w = await world();
  try {
    const propose = (over: Record<string, unknown> = {}) => proposeBinding(w.env, {
      customer_ref: 'cus_fleur', branch_code: 'fr', source: 'backfill', effective_from: '2026-11-01T00:00:00Z', reason: 'Checked against the contract.', actor_user_id: SUPER, ...over,
    } as any, T0) as Promise<any>;
    for (const [over, code] of [
      [{ customer_ref: 'fleur@example.test' }, 'invalid_customer'], [{ branch_code: 'hq' }, 'invalid_branch'], [{ branch_code: 'zz' }, 'unknown_branch'],
      [{ source: 'transfer' }, 'invalid_source'], [{ effective_from: '2026-11-01' }, 'invalid_date'], [{ effective_from: '2026-02-31T00:00:00Z' }, 'invalid_date'],
      [{ effective_from: '2027-01-01T00:00:00Z' }, 'invalid_date'], [{ reason: '  ' }, 'reason_required'],
    ] as Array<[any, string]>) assert.equal((await propose(over)).code, code, JSON.stringify(over));
    const a = await propose();
    assert.equal((await propose()).code, 'already_proposed');
    const b = await propose({ branch_code: 'ae' });
    const both = await Promise.all([decideBinding(w.env, a.uid, 'verify', SUPER, T0), decideBinding(w.env, b.uid, 'verify', SUPER, T0)]) as any[];
    assert.deepEqual(both.map((r) => (r.ok ? r.state : r.code)), ['live', 'overlaps_owner'], 'two verifications in flight leave one owner');
    assert.equal(((await decideBinding(w.env, a.uid, 'reject', SUPER, T0)) as any).code, 'binding_not_open');
    assert.equal(((await decideBinding(w.env, b.uid, 'reject', SUPER, T0)) as any).state, 'rejected');
    assert.equal(((await transferBinding(w.env, a.uid, { branch_code: 'fr', reason: 'x' }, SUPER, T0)) as any).code, 'same_branch');
    const race = await Promise.all([0, 1].map(() => transferBinding(w.env, a.uid, { branch_code: 'ae', reason: 'Moved.' }, SUPER, T0))) as any[];
    assert.deepEqual(race.map((r) => r.ok || r.code).sort(), ['binding_not_open', true], 'two transfers in flight move the customer once');
    const t = race.find((r) => r.ok);
    const rows = w.hq.prepare("SELECT uid, branch_code, licence_uid, state, effective_from, effective_to FROM stripe_customer_branches WHERE state IN ('live','ended') ORDER BY id").all().map((r: any) => ({ ...r }));
    assert.deepEqual(rows, [
      { uid: a.uid, branch_code: 'fr', licence_uid: 'lic-fr', state: 'ended', effective_from: '2026-11-01T00:00:00Z', effective_to: '2026-12-01T10:00:00Z' },
      { uid: t.uid, branch_code: 'ae', licence_uid: 'lic-ae', state: 'live', effective_from: '2026-12-01T10:00:00Z', effective_to: null },
    ]);
    const back = await propose({ effective_from: '2026-11-15T00:00:00Z' });
    assert.equal(((await decideBinding(w.env, back.uid, 'verify', SUPER, T0)) as any).code, 'overlaps_owner');
    // Returned to HQ: later payments stay there, and the closed periods still cannot be claimed by another branch.
    assert.equal(((await endBinding(w.env, t.uid, { reason: ' ' }, SUPER, T0 + HOUR)) as any).code, 'reason_required');
    assert.deepEqual(await endBinding(w.env, t.uid, { reason: 'Linked by mistake.' }, SUPER, T0 + HOUR), { ok: true, uid: t.uid, effective_to: '2026-12-01T11:00:00Z' });
    assert.equal(((await endBinding(w.env, t.uid, { reason: 'Again.' }, SUPER, T0 + HOUR)) as any).code, 'binding_not_open');
    await webhook(w, 'invoice.paid', invoice('after', 'cus_fleur'), T0 + HOUR);
    assert.equal(queue(w).length, 0);
    assert.equal(((await decideBinding(w.env, back.uid, 'verify', SUPER, T0 + HOUR)) as any).code, 'overlaps_owner', 'an ended owner still holds its period');
    const again = await proposeBinding(w.env, { customer_ref: 'cus_fleur', branch_code: 'ae', source: 'operator', effective_from: '2026-12-01T11:00:01Z', reason: 'Joined.', actor_user_id: SUPER }, T0 + HOUR + 1000) as any;
    assert.equal(((await decideBinding(w.env, again.uid, 'verify', SUPER, T0 + HOUR + 1000)) as any).state, 'live', 'after the last payment HQ kept it is free');
    for (const sql of ["UPDATE stripe_customer_branches SET branch_code = 'ae' WHERE state = 'ended'", "UPDATE stripe_customer_branches SET effective_from = '2020-01-01T00:00:00Z' WHERE state = 'live'",
      "UPDATE stripe_customer_branches SET state = 'live', effective_to = NULL WHERE state = 'ended'", 'DELETE FROM stripe_customer_branches']) assert.throws(() => w.hq.exec(sql), /kept|keeps its owner/, sql);
    assert.deepEqual((w.hq.prepare("SELECT action FROM admin_audit_log ORDER BY id").all() as any[]).map((r) => r.action), ['billing_branch_verified', 'billing_branch_rejected', 'billing_branch_transferred', 'billing_branch_ended', 'billing_branch_verified']);
    assert.equal(((await proposeBinding(w.frEnv, { customer_ref: 'cus_x', branch_code: 'fr', source: 'operator', effective_from: '2026-11-01T00:00:00Z', reason: 'x', actor_user_id: 1 }, T0)) as any).code, 'not_hq');
  } finally { w.close(); }
});

test('R3 · a start date that covers a payment HQ kept is refused, so no sale goes missing from a figure called complete', async () => {
  const w = await world();
  try {
    await webhook(w, 'invoice.paid', invoice('kept', 'cus_fleur'), T0 - HOUR);
    const propose = (from: string) => proposeBinding(w.env, { customer_ref: 'cus_fleur', branch_code: 'fr', source: 'backfill', effective_from: from, reason: 'Synthetic.', actor_user_id: SUPER }, T0) as Promise<any>;
    const early = await propose('2026-11-01T00:00:00Z');
    assert.equal(((await decideBinding(w.env, early.uid, 'verify', SUPER, T0)) as any).code, 'payments_kept_at_hq');
    assert.equal(((await decideBinding(w.env, early.uid, 'reject', SUPER, T0)) as any).state, 'rejected');
    // From after it the link stands, and the kept payment's refund stays beside its sale at HQ.
    const later = await propose('2026-12-01T09:00:01Z');
    assert.equal(((await decideBinding(w.env, later.uid, 'verify', SUPER, T0)) as any).state, 'live');
    await webhook(w, 'charge.refunded', charge('kept', 'cus_fleur', T0 - HOUR, { amount_refunded: 900 }), T0, { previous_attributes: { amount_refunded: 0 } });
    assert.equal(queue(w).length, 0);
  } finally { w.close(); }
});

test('F9 · a dispute on HQ\'s own guest payment, which names no customer, is not left waiting for a person', async () => {
  const w = await world();
  try {
    await webhook(w, 'charge.succeeded', charge('guest', null, T0), T0);
    await webhook(w, 'charge.dispute.created', { id: 'dp_3', object: 'dispute', charge: 'ch_guest', amount: 4900, currency: 'eur', status: 'needs_response' }, T0 + HOUR);
    assert.equal(queue(w).length, 0);
  } finally { w.close(); }
});

test('F10 · switched on after a sale, its refund and dispute stay at HQ beside it', async () => {
  const w = await world({ BILLING_EVENT_FORWARDING: undefined });
  try {
    await own(w, 'cus_fleur', 'fr');
    await webhook(w, 'charge.succeeded', charge('kept', 'cus_fleur', T0), T0);
    // Only the invoice id links this sale to its refund.
    await webhook(w, 'invoice.paid', invoice('only', 'cus_fleur', { charge: null, payment_intent: null }), T0);
    w.env.BILLING_EVENT_FORWARDING = 'on';
    for (const n of ['kept', 'only']) await webhook(w, 'charge.refunded', charge(n, 'cus_fleur', T0, { amount_refunded: 4900 }), T0 + HOUR, { previous_attributes: { amount_refunded: 0 } });
    await webhook(w, 'charge.dispute.created', { id: 'dp_4', object: 'dispute', charge: 'ch_kept', amount: 4900, currency: 'eur', status: 'needs_response' }, T0 + HOUR);
    assert.deepEqual(queue(w).map((q) => [q.event_type, q.state]), []);
    // A sale after the switch still goes, and its refund with it.
    await webhook(w, 'charge.succeeded', charge('sent', 'cus_fleur', T0 + HOUR), T0 + HOUR);
    await webhook(w, 'charge.refunded', charge('sent', 'cus_fleur', T0 + HOUR, { amount_refunded: 100 }), T0 + 2 * HOUR, { previous_attributes: { amount_refunded: 0 } });
    assert.deepEqual(queue(w).map((q) => [q.event_type, q.branch_code]), [['charge.succeeded', 'fr'], ['charge.refunded', 'fr']]);
  } finally { w.close(); }
});

test('F11 · a branch calls a quarter whole only when HQ confirms it delivered every invoice', async () => {
  const w = await world();
  try {
    const subs = async (e: any = w.frEnv) => (await branchRevenueSummary(e, '2026-Q4')).streams.find((s: any) => s.stream === 'subscriptions') as any;
    // The forwarded rows are aged as F8 does, and made live as production's are.
    const sale = async (n: string, cus = 'cus_fleur') => { await webhook(w, 'invoice.paid', { ...invoice(n, cus) }, T0); w.hq.exec("UPDATE stripe_event_forwards SET body = replace(body, '\"livemode\":false', '\"livemode\":true')"); };
    // The ledger's writer puts its own triggers back, so they are dropped each time rows are aged.
    const open = 'DROP TRIGGER IF EXISTS trg_financial_events_immutable; DROP TRIGGER IF EXISTS trg_financial_events_kept; ';
    const settle = () => { w.hq.exec(`${open}UPDATE financial_events SET livemode = 1`); w.fr.exec(`${open}UPDATE financial_events SET recorded_at = '2026-09-30T23:59:59Z'`); };
    await own(w, 'cus_fleur', 'fr');
    await own(w, 'cus_amir', 'ae');
    await sale('a'); await sweep(w); await sale('hq', 'cus_hq'); await sale('ae', 'cus_amir'); settle();
    assert.deepEqual([(await subs()).state, (await subs()).gross_cents], ['complete', 4900], 'another branch\'s queued sale and HQ\'s own are not this branch\'s gap');
    await sale('b'); settle();
    const queued = await subs();
    assert.deepEqual([queued.state, queued.gross_cents, queued.reason], ['incomplete', 4900, 'HQ has not delivered 1 subscription invoice of this period to this branch (D9747).']);
    await sweep(w, T0 + HOUR); settle();
    assert.equal((await subs()).state, 'complete');
    // Switched off for one sale and on again: that sale never arrives, and the quarter says so.
    w.env.BILLING_EVENT_FORWARDING = undefined;
    await sale('c'); await sale('ae2', 'cus_amir'); settle();
    w.env.BILLING_EVENT_FORWARDING = 'on';
    await sale('d'); await sweep(w, T0 + 2 * HOUR); settle();
    assert.deepEqual([(await subs()).state, (await subs()).gross_cents], ['incomplete', 14700]);
    assert.match((await subs()).reason, /not delivered 1 subscription invoice /, 'another branch\'s missed sale is not counted here');
    w.hq.exec("DELETE FROM financial_events WHERE object_ref = 'in_c'");
    assert.equal((await subs()).state, 'complete');
    // No answer is not a yes.
    const silent = { forwardedSales: async () => { throw new Error('down'); } };
    for (const over of [{ HQ: undefined }, { HQ: silent }, { HQ: { forwardedSales: async () => ({ covered: true }) } }, { RPC_SECRET: '' }, { RPC_SECRET: 'rpc-ae' }]) {
      const s = await subs({ ...w.frEnv, ...over });
      assert.deepEqual([s.state, s.gross_cents], ['incomplete', 14700], JSON.stringify(over));
      assert.match(s.reason, /HQ did not confirm/);
    }
    await assert.rejects(forwardedSales(w.env, 'fr', 'rpc-ae', '2026-10-01', '2027-01-01'), /wrong secret/);
    await assert.rejects(forwardedSales(w.env, 'fr', 'rpc-fr', '2026-10-02', '2027-01-01'), /takes a quarter/);
    w.hq.exec("DROP TRIGGER trg_financial_event_coverage_immutable; UPDATE financial_event_coverage SET coverage_starts_at = '2026-11-10T00:00:00Z'");
    assert.equal((await subs()).state, 'incomplete', 'HQ\'s own ledger began inside the quarter');
  } finally { w.close(); }
});

test('R2 · the routes: Super Admin only, writes need a TOTP session and a fresh step-up, and the view names the switch and the faults', async () => {
  const w = await world();
  try {
    mock.timers.enable({ apis: ['Date'], now: T0 });
    w.hq.exec(`INSERT INTO user_sessions (user_id, jti, factor, assurance_level, created_at) VALUES (1, 'totp-1', 'totp', 'totp', '2026-12-01 09:59:00'), (2, 'totp-2', 'totp', 'totp', '2026-12-01 09:59:00'),
      (1, 'plain-1', 'magic_link', 'email', '2026-12-01 09:59:00'), (1, 'totp-old', 'totp', 'totp', '2026-12-01 09:44:59')`);
    const token = (id: number, claims: Record<string, unknown>) => new SignJWT({ user_id: id, role: 'admin', ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const strong = { jti: 'totp-1', factor: 'totp' };
    const call = async (auth: string | null, path: string, body?: unknown, e = w.env) => {
      const res = await app.request(`${mount.path}${path.replace(/^\/(?=\?|$)/, '')}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) }, e);
      return { status: res.status, body: await res.json() as any };
    };
    const good = { customer_ref: 'cus_fleur', branch_code: 'fr', source: 'operator', effective_from: '2026-11-01T00:00:00Z', reason: 'Checked.' };
    const sue = await token(SUPER, strong);
    for (const [who, auth] of [['nobody', null], ['an admin', await token(ADMIN, { jti: 'totp-2', factor: 'totp' })]] as Array<[string, string | null]>) {
      for (const [path, body] of [['/', undefined], ['/forwards', undefined], ['/', good], ['/x/verify', {}], ['/x/reject', {}], ['/x/transfer', {}], ['/x/end', {}]] as Array<[string, unknown]>) {
        assert.ok([401, 403].includes((await call(auth, path, body)).status), `${who} ${path}`);
      }
    }
    for (const claims of [{ jti: 'plain-1', factor: 'magic_link' }, { jti: 'totp-old', factor: 'totp' }]) {
      const no = await call(await token(SUPER, claims), '/', good);
      assert.ok([401, 403].includes(no.status), `${JSON.stringify(claims)}: ${no.status} ${JSON.stringify(no.body)}`);
    }
    assert.equal(w.hq.prepare('SELECT COUNT(*) AS n FROM stripe_customer_branches').get()!.n, 0);

    const made = await call(sue, '/', good);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await call(sue, `/${made.body.uid}/verify`, {})).body.state, 'live');
    const moved = await call(sue, `/${made.body.uid}/transfer`, { branch_code: 'ae', reason: 'Moved.' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const late = await call(sue, `/${made.body.uid}/transfer`, { branch_code: 'ae', reason: 'Moved.' });
    assert.deepEqual([late.status, late.body.error], [409, 'binding_not_open']);
    assert.match(late.body.message, /Nothing was changed/);
    assert.deepEqual((await call(sue, '/?customer=cus_fleur')).body.items.map((i: any) => [i.branch_code, i.state]), [['ae', 'live'], ['fr', 'ended']]);
    assert.deepEqual((await call(sue, '/?state=live&branch=fr')).body.items, []);
    assert.equal((await call(sue, '/?state=nonsense')).status, 400);

    delete w.env.BRANCH_AE;
    await webhook(w, 'invoice.paid', invoice('a', 'cus_fleur'), T0 + HOUR);
    await sweep(w, T0 + HOUR);
    const view = (await call(sue, '/forwards')).body;
    assert.deepEqual([view.switched_on, view.key_set, view.counts, view.attention.map((a: any) => [a.branch_code, a.last_error])], [true, true, { queued: 1 }, [['ae', 'not_bound']]]);
    assert.ok(!JSON.stringify(view).includes(KEY), 'the key is never shown');
    assert.equal((await call(sue, '/forwards', undefined, { ...w.env, BILLING_EVENT_FORWARDING: undefined })).body.switched_on, false);
  } finally { mock.timers.reset(); w.close(); }
});
