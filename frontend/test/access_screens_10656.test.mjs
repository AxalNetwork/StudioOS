// D10656 part 4 (#10656): "Why I have access", "AI tokens held" and "Where this charge came from", mounted over the
// Worker's own services and the migrated schema. Every member, plan and figure is made up.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/access_screens_10656.test.mjs
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { openSchema } from '../../cloudflare-worker/test/_schema_once.mjs';
import { d1Over } from '../../cloudflare-worker/test/_d1_sqlite.mjs';
import { explainAiHolds, explainFounderLens } from '../../cloudflare-worker/src/services/accessExplanation.ts';
import { explainCharge } from '../../cloudflare-worker/src/services/chargeExplanation.ts';
import { DETAILS_MAX, SUPPORT_REASONS as WORKER_REASONS, fileSupportRequest, parseSupportAsk } from '../../cloudflare-worker/src/services/supportRequests.ts';
import { SUPPORT_DETAILS_MAX, SUPPORT_REASONS } from '../src/pages/account/accessModel.js';
import { AccessCard, HeldTokensCard, WhyAccess } from '../src/pages/account/AccessReasons.jsx';
import { OrdersCard } from '../src/pages/account/AccountBilling.jsx';

const h = React.createElement, NOW = new Date('2026-12-18T12:00:00Z'), ME = 2;
// The plan rule reads the clock itself, so the clock is this file's own day.
mock.timers.enable({ apis: ['Date'], now: NOW });
const wire = (x) => JSON.parse(JSON.stringify(x));
const fail = (status) => async () => { throw Object.assign(new Error('secret 815'), { status }); };
const founder = (o = {}) => ({ id: ME, role: 'founder', email: 'me@example.test', licences: ['founder'], subscription_tier: 'growth', subscription_status: 'active', subscription_renews_at: '2027-01-01T12:00:00Z', stripe_subscription_id: 'sub_secret', ...o });
const lens = (user) => ({ founderLens: async () => wire(explainFounderLens(user, NOW)) });

async function page(element, run) {
  const restore = installDocument(), previous = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const n = create(tag); n.querySelector = () => null; n.querySelectorAll = () => []; n.focus = () => {}; n.children = []; return n; };
  document.body.style = { overflow: 'auto', paddingRight: '' }; document.getElementById = () => null;
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  const flush = () => act(async () => { for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r)); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(box).find((n) => pr(n)['data-testid'] === id);
  const must = (id) => { const n = by(id); assert.ok(n, `no ${id}`); return n; };
  await act(async () => root.render(h(MemoryRouter, null, element))); await flush();
  try { await run({ by, text: () => text(box), textOf: (id) => text(must(id)), async fire(id, name, e = {}) { await act(async () => pr(must(id))[name]({ preventDefault() {}, stopPropagation() {}, ...e })); await flush(); }, async click(id) { await act(async () => pr(must(id)).onClick({ preventDefault() {}, stopPropagation() {} })); await flush(); } }); }
  finally { await act(async () => root.unmount()); globalThis.matchMedia = previous; restore(); }
}

test('two sources: each with its own date and payer, another payer hidden, and today between the dates', async () => {
  const user = founder({ role: 'investor', licences: ['investor', 'founder'], investor_tier: 'plus', investor_subscription_status: 'partner_grant', investor_subscription_renews_at: '2026-12-31T12:00:00Z' });
  await page(h(AccessCard, { client: lens(user) }), async (v) => {
    assert.match(v.textOf('access-headline'), /^2 sources give you the founder lens/);
    assert.match(v.textOf('access-source-founder_plan'), /Founder plan · Validate \+ Build.*Paid period ends 1 Jan 2027 · Paid by: You✓ Active/);
    assert.match(v.textOf('access-source-investor_plan'), /Investor plan · Plus.*Ends 31 Dec 2026 · Paid by: Another party · details hidden/);
    assert.match(v.textOf('access-timeline'), /18 Dec 2026Today31 Dec 2026Investor plan · Plus: ends1 Jan 2027Founder plan/);
    assert.match(v.text(), /Not recorded: when each source began, a licence as a source, and the policy version/);
    assert.doesNotMatch(v.text(), /sub_secret|example\.test|renews/, 'the row does not say whether a paid period renews');
  });
});

test('a source past its date still gives access and says so; a role has no payer; none is said plainly', async () => {
  await page(h(AccessCard, { client: lens(founder({ subscription_renews_at: '2026-12-01T12:00:00Z', stripe_subscription_id: null })) }), async (v) => {
    assert.match(v.textOf('access-source-founder_plan'), /Paid period ended 1 Dec 2026 · Paid by: Not recorded! Past its date, still active/); assert.match(v.textOf('access-timeline'), /1 Dec 2026.*paid period ended18 Dec 2026Today$/); assert.match(v.textOf('access-headline'), /^One source/);
  });
  await page(h(AccessCard, { client: lens(founder({ role: 'admin', subscription_tier: 'free' })) }), async (v) => { assert.match(v.textOf('access-source-role'), /Account role · Admin.*No end date · Paid by: Not a purchase/); assert.ok(!v.by('access-timeline')); });
  await page(h(AccessCard, { client: lens(founder({ subscription_tier: 'free' })) }), async (v) => { assert.match(v.textOf('access-headline'), /Nothing on your account gives you the founder lens today/); assert.match(v.text(), /Not recorded:.*a licence as a source/); });
});

test('the sheet beside the tool reads only when opened; a failed read is not "no access", and Refresh reads again', async () => {
  let reads = 0;
  const client = { founderLens: async () => { reads += 1; if (reads === 1) return fail(503)(); return wire(explainFounderLens(founder(), NOW)); } };
  await page(h(WhyAccess, { client }), async (v) => {
    assert.equal(reads, 0); await v.click('button-why-access'); assert.equal(reads, 1);
    assert.match(v.textOf('access-sheet'), /not a claim that you have no access/); assert.doesNotMatch(v.text(), /815|Nothing on your account/);
  });
  await page(h(WhyAccess, { client }), async (v) => { await v.click('button-why-access'); assert.match(v.textOf('access-headline'), /^One source/); await v.click('access-refresh'); assert.equal(reads, 3); });
});

test('the held tokens: four parts from the stored holds, open ones with why, none and unreadable apart', async () => {
  const db = openSchema(), env = { DB: d1Over(db) };
  db.exec("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Me', 'me@example.test', 1)");
  const client = { aiHolds: async () => wire(await explainAiHolds(env, ME, NOW)) };
  await page(h(HeldTokensCard, { client }), async (v) => { assert.match(v.textOf('held-none'), /No AI tokens have been held this month/); assert.doesNotMatch(v.text(), /\$0/); });
  const base = wire(await explainAiHolds(env, ME, NOW));
  const totals = { reserved_microusd: 3_000_000, consumed_microusd: 1_200_000, released_microusd: 800_000, unconfirmed_microusd: 1_000_000 };
  const hold = (uid, o) => ({ uid, started_at: '2026-12-16T14:02:00Z', settled_at: null, surface: 'ai', operation: 'x', reserved_microusd: 500_000, consumed_microusd: 0, released_microusd: 0, unconfirmed_microusd: 500_000, unconfirmed_reason: 'running', ...o });
  const holds = [hold('a'), hold('b', { unconfirmed_reason: 'review', surface: null }), hold('c', { unconfirmed_reason: null, unconfirmed_microusd: 0 })];
  await page(h(HeldTokensCard, { client: { aiHolds: async () => ({ ...base, totals, holds, holds_total: 140, truncated: true, reconciles: false }) } }), async (v) => {
    assert.deepEqual(['reserved', 'consumed', 'released', 'unconfirmed'].map((k) => /\$[\d.]+/.exec(v.textOf(`held-${k}`))[0]), ['$3.00', '$1.20', '$0.80', '$1.00']);
    assert.match(v.textOf('held-open'), /^AI run16 Dec 2026, \d\d:\d\d · The run has not been settled yet\$0\.50What took it is not recorded.*Held while it is checked\$0\.50$/);
    assert.match(v.textOf('held-unreconciled'), /do not add up/); assert.match(v.text(), /newest 3 are listed.*cover all 140/);
  });
  await page(h(HeldTokensCard, { client: { aiHolds: fail(503) } }), async (v) => { assert.match(v.text(), /not a claim that nothing is held/); assert.ok(!v.by('held-none')); });
});

test('where a charge came from: the order’s own amounts, its invoice, the dates, and what is not recorded', async () => {
  const db = openSchema(), env = { DB: d1Over(db) };
  db.exec(`INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Me', 'me@example.test', 1), (3, 'founder', 'Other', 'other@example.test', 1);
    INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents, vat_cents, total_cents, items_json, payment_intent_id, invoice_number, created_at, paid_at) VALUES
      ('o1', 'MRD-1', 2, 'paid', 'eur', 4800, 0, 200, 5000, '[]', 'pi_secret', 'INV-1', '2026-11-14 10:12:00', '2026-11-14 10:13:00'), ('o2', 'MRD-2', 3, 'paid', 'eur', 1, 0, 0, 1, '[]', 'pi_other', NULL, '2026-11-14 10:12:00', NULL);
    INSERT INTO order_reversals (source_ref, order_ref, payment_intent_id, kind, state, amount_cents, created_at, updated_at) VALUES ('ch_secret', 'MRD-1', 'pi_secret', 'refund', 'partial', 2000, '2026-12-09 11:05:00', '2026-12-09 11:05:00');`);
  const client = { charge: async (ref) => { const r = await explainCharge(env, ME, ref, NOW); if (!r) return fail(404)(); return wire(r); } };
  const orders = { status: 'ready', reload() {}, data: { orders: [{ order_ref: 'MRD-1', status: 'paid', total: 5000, currency: 'eur', created_at: '2026-11-14', items: [{ name: 'Course' }] }, { order_ref: 'MRD-2', status: 'paid', total: 1, currency: 'eur', items: [] }] } };
  const card = h(OrdersCard, { orders, chargeClient: client });
  await page(card, async (v) => {
    assert.ok(!v.by('charge-sheet')); await v.click('button-charge-MRD-1');
    assert.match(v.textOf('charge-sheet'), /Order MRD-1.*Course/); assert.match(v.textOf('charge-charged'), /€50\.00/); assert.match(v.textOf('charge-refunded'), /€20\.00/); assert.match(v.textOf('charge-net'), /€30\.00/);
    assert.match(v.textOf('charge-invoice'), /✓ Matches invoice INV-1/); assert.match(v.textOf('charge-timeline'), /Ordered14 Nov 2026.*Paid by you · €50\.00.*Refund recorded · €20\.00 in total9 Dec 2026/);
    assert.match(v.text(), /When it was asked for, and when your bank settled it, are not recorded/); assert.doesNotMatch(v.text(), /secret/); assert.ok(!v.by('charge-removed') && !v.by('charge-other-payment'));
  });
  await page(card, async (v) => { await v.click('button-charge-MRD-2'); assert.match(v.textOf('charge-not-found'), /No order of yours/); });
  // A lost dispute beside the refund is more than was charged: the net is a reason and never a number.
  db.exec(`INSERT INTO order_reversals (source_ref, order_ref, payment_intent_id, kind, state, amount_cents, created_at, updated_at) VALUES ('dp_1', 'MRD-1', 'pi_secret', 'dispute', 'lost', 5000, '2026-12-10 11:05:00', '2026-12-11 11:05:00'), ('dp_2', 'MRD-1', 'pi_second', 'dispute', 'open', 5000, '2026-12-12 11:05:00', '2026-12-12 11:05:00');
    INSERT INTO user_products (id, user_id, product_id, label, quantity, order_ref, activated_at, revoked_at) VALUES ('up1', 2, 'prod_1', 'Course', 1, 'MRD-1', '2026-11-14 10:13:00', '2026-12-11 11:05:00');
    UPDATE orders SET subtotal_cents = 4700 WHERE order_ref = 'MRD-1';`);
  await page(card, async (v) => {
    await v.click('button-charge-MRD-1'); assert.match(v.textOf('charge-net'), /^NetNot verified$/); assert.match(v.textOf('charge-lost'), /€50\.00/); assert.match(v.textOf('charge-invoice'), /! Does not match/);
    assert.match(v.textOf('charge-timeline'), /Course marked removed · Not verified/); assert.match(v.textOf('charge-removed'), /not verified/); assert.match(v.textOf('charge-other-payment'), /Another payment was made/);
  });
  await page(h(OrdersCard, { orders, chargeClient: { charge: fail(503) } }), async (v) => { await v.click('button-charge-MRD-1'); assert.match(v.textOf('charge-sheet'), /not a claim that nothing was charged or refunded/); });
});

/** `askSupport` over the Worker's own rules and schema. */
function support() {
  const db = openSchema(), env = { DB: d1Over(db) }, bodies = [];
  db.exec(`INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Me', 'me@example.test', 1);
    INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, vat_cents, total_cents, items_json, payment_intent_id, created_at, paid_at) VALUES ('o1', 'MRD-1', 2, 'paid', 'eur', 4800, 200, 5000, '[{"name":"Course"}]', 'pi_secret', '2026-11-14 10:12:00', '2026-11-14 10:13:00');`);
  const askSupport = async (body) => {
    bodies.push(body); const parsed = parseSupportAsk(wire(body)); if (!parsed.ok) throw Object.assign(new Error(parsed.error), { status: 400 });
    const f = await fileSupportRequest(env, { id: ME, name: 'Me' }, parsed.value); if (f.state === 'order_not_found') return fail(404)();
    return wire({ reference: f.reference, about: f.about, asked_at: f.ticket.created_at, ticket_id: f.ticket.id, already_sent: f.state === 'already_filed' });
  };
  return { db, env, bodies, askSupport, rows: () => db.prepare('SELECT * FROM tickets').all() };
}

test('asking about a charge: the choices are the Worker’s, one is needed, and the reference comes back', async () => {
  assert.deepEqual(SUPPORT_REASONS.map((r) => [r.id, r.label.replaceAll('’', "'")]), Object.entries(WORKER_REASONS)); assert.equal(SUPPORT_DETAILS_MAX, DETAILS_MAX);
  const s = support(), orders = { status: 'ready', reload() {}, data: { orders: [{ order_ref: 'MRD-1', status: 'paid', total: 5000, currency: 'eur', items: [{ name: 'Course' }] }] } };
  const client = { charge: async (ref) => wire(await explainCharge(s.env, ME, ref, NOW)), askSupport: s.askSupport };
  await page(h(OrdersCard, { orders, chargeClient: client }), async (v) => {
    await v.click('button-charge-MRD-1'); await v.click('charge-ask');
    assert.match(v.textOf('support-form'), /safe reference, not your records.*This charge: Course.*I don’t recognise this charge/); assert.ok(!v.by('charge-body'));
    await v.fire('support-form', 'onSubmit'); assert.match(v.textOf('support-form'), /Choose what looks wrong\./); assert.equal(s.bodies.length, 0);
    await v.fire('support-refund_or_credit', 'onChange'); await v.fire('support-details', 'onChange', { target: { value: ' My words ' } }); await v.fire('support-form', 'onSubmit');
    assert.equal(s.bodies[0].details, 'My words'); const [t] = s.rows(); assert.match(t.description, /About: Course, ordered 2026-11-14\nReason: A refund or credit looks wrong\n\nMy words$/);
    assert.equal(v.textOf('support-reference'), t.support_reference); assert.match(v.textOf('support-sent'), /AboutCourse, ordered 2026-11-14.*copied to a public tracker/);
    await v.click('support-done'); assert.ok(v.by('charge-body') && !v.by('support-sent'));
  });
});

test('a lost answer is sent again under the same key; a changed request gets its own; a refusal keeps the Worker’s words', async () => {
  const s = support(); let mode = 'lost';
  const client = { founderLens: fail(503), askSupport: async (b) => { if (mode === 'refuse') throw Object.assign(new Error('Too many requests.'), { status: 429 }); const r = await s.askSupport(b); if (mode === 'lost') throw new Error('Failed to fetch'); return r; } };
  await page(h(AccessCard, { client }), async (v) => {
    await v.click('access-ask'); assert.ok(v.by('support-sheet')); await v.fire('support-access', 'onChange'); await v.fire('support-form', 'onSubmit');
    assert.match(v.textOf('support-form'), /could not confirm that your request was sent.*not be filed twice/); assert.doesNotMatch(v.text(), /Failed to fetch/);
    mode = 'refuse'; await v.fire('support-form', 'onSubmit'); assert.match(v.textOf('support-form'), /Too many requests/);
    mode = 'ok'; await v.fire('support-form', 'onSubmit'); assert.ok(v.by('support-sent'));
    assert.equal(s.rows().length, 1); assert.deepEqual([s.bodies[0].about, s.bodies[0].order_ref, s.bodies[1].request_key], ['founder_lens', null, s.bodies[0].request_key]);
    await v.click('support-done'); assert.ok(!v.by('support-sheet'));
  });
  mode = 'lost';
  await page(h(WhyAccess, { client: { ...client, founderLens: async () => wire(explainFounderLens(founder(), NOW)) } }), async (v) => {
    await v.click('button-why-access'); await v.click('access-ask'); await v.fire('support-access', 'onChange'); await v.fire('support-form', 'onSubmit');
    mode = 'ok'; await v.fire('support-something_else', 'onChange'); await v.fire('support-form', 'onSubmit');
    assert.notEqual(s.bodies.at(-1).request_key, s.bodies.at(-2).request_key); assert.equal(s.rows().length, 3);
    await v.click('support-done'); assert.ok(v.by('access-reasons'));
  });
});
