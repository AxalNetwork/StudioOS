/**
 * #10437 — the checkout summary shows the Worker's latest quote after every
 * edit, and payment waits until the quote on screen is for the cart as it is.
 *
 * The real `CheckoutPage.jsx` is mounted with its imports swapped for fixtures
 * (the method `checkout_token_pack_d755.test.mjs` uses). `createOrderIntent` is
 * a fake Worker: it prices the cart, applies the promo and VAT the way
 * `POST /api/orders/intent` does, and answers only when the test says so,
 * in any order. No Stripe call, payment intent or network request is made.
 *
 * The stored promo starts with a browser-computed `discount_cents` of 999 that
 * matches no quote, so a summary drawn from it, or from browser arithmetic,
 * fails these checks.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/checkout_requote_on_edit.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync, existsSync } from 'node:fs';
import { transformWithOxc } from 'vite';
import { installDocument } from './_contracts_dom.mjs';
import { canPay, promoRefusalOf, quoteFromIntent, quoteKey, quoteView } from '../src/pages/checkout/checkoutQuote.js';

const CHECKOUT = '../src/pages/CheckoutPage.jsx';
const h = React.createElement;
const dataModule = (source) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const reactUrl = import.meta.resolve('react');
let moduleId = 0;

const proxies = dataModule(
  'import React from ' + JSON.stringify(reactUrl) + ';' +
  'export const api = new Proxy({}, {get(_t,k){return globalThis.__q10437.api[k]}});' +
  'export const aiBudgetApi = {topUp(){return Promise.reject(new Error("not used"))}};' +
  'export function useAuth(){return {user:{id:2,email:"member@example.test",name:"Fixture Member"}}}' +
  'export function useSettings(){return {effectiveTheme:"light"}}' +
  'export function getStripe(){return Promise.resolve(globalThis.__q10437.stripe)}' +
  'export function buildAppearance(){return {}}' +
  'export function useCart(){const s=globalThis.__q10437.store;return React.useSyncExternalStore(s.subscribe,s.get)}'
);
const stripeModule = dataModule(
  'import React from ' + JSON.stringify(reactUrl) + ';' +
  'export const Elements=({children})=>React.createElement(React.Fragment,null,children);' +
  'export const useStripe=()=>globalThis.__q10437.stripe;' +
  'export const useElements=()=>globalThis.__q10437.elements;' +
  'export function PaymentElement({onReady}){React.useEffect(()=>{onReady()},[onReady]);return React.createElement("div",null,"Fixture card element")}' +
  'export const AddressElement=({onChange})=>React.createElement("button",{type:"button",onClick:()=>onChange({value:{address:{country:"DE"}}})},"Use DE billing address");'
);
const mockedImports = {
  '../lib/api': proxies, '../lib/api/aiBudget': proxies, '../hooks/useAuthSync': proxies,
  '../contexts/SettingsContext': proxies, '../lib/stripe': proxies,
  '../components/products/useCart': proxies, '@stripe/react-stripe-js': stripeModule,
};
async function loadPage() {
  const file = new URL(CHECKOUT, import.meta.url);
  const { code } = await transformWithOxc(readFileSync(file, 'utf8'), file.pathname, { jsx: { runtime: 'automatic' } });
  const source = code.replace(/^((?:import\s+[^'";]+|export\s*\{[^}]*\})\s+from\s*['"])([^'"]+)(['"])/gm, (_m, prefix, spec, quote) => {
    let target = mockedImports[spec];
    if (!target && spec.startsWith('.')) {
      const full = new URL(spec, file);
      target = [full.href, ...['.js', '.jsx', '.mjs'].map((ext) => full.href + ext)].find((url) => existsSync(new URL(url)));
      assert.ok(target, 'relative import exists: ' + spec);
    }
    return prefix + (target || import.meta.resolve(spec)) + quote;
  });
  return import(dataModule(source + '\n// fixture module ' + ++moduleId));
}

// --- The fake Worker: POST /api/orders/intent's arithmetic, on invented prices. -------------------
const LINES = {
  price_A: { price_id: 'price_A', name: 'Fixture item A', unit_amount: 1000, currency: 'usd', cycle: 'onetime' },
  price_B: { price_id: 'price_B', name: 'Fixture item B', unit_amount: 2500, currency: 'usd', cycle: 'onetime' },
};
const PROMOS = { PCT20: { percent_off: 20, eligible: ['price_A'] }, FIX15: { amount_off: 1500, eligible: ['price_A'] } };
const VAT = { DE: 0.19 };
function workerQuote(body) {
  const subtotal = body.items.reduce((s, l) => s + LINES[l.price_id].unit_amount * l.quantity, 0);
  let discount = 0;
  if (body.promo_code) {
    const p = PROMOS[body.promo_code];
    if (!p || !body.items.some((l) => p.eligible.includes(l.price_id))) {
      const e = new Error("This code doesn't apply to these items.");
      e.status = 400; e.data = { error: 'promo_invalid', reason: 'product_not_eligible' };
      throw e;
    }
    discount = p.percent_off ? Math.round(subtotal * p.percent_off / 100) : Math.min(p.amount_off, subtotal);
  }
  const vat = Math.round(Math.max(0, subtotal - discount) * (VAT[body.billing_country] || 0));
  const total = subtotal - discount + vat;
  return { order_ref: 'ORD-FIXTURE', currency: 'usd', subtotal, discount_cents: discount, vat_cents: vat, total,
    free: total <= 0, ...(total > 0 ? { client_secret: 'pi_fixture_secret' } : {}) };
}

const textOf = (n) => !n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '';
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
async function settle() { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); }

async function withCheckout(start, check) {
  const restoreDom = installDocument();
  const createText = document.createTextNode.bind(document);
  document.createTextNode = (value) => {
    const node = createText(value);
    Object.defineProperty(node, 'nodeValue', { get: () => node.textContent, set: (v) => { node.textContent = String(v); } });
    return node;
  };
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const node = createElement(tag);
    Object.defineProperty(node, 'textContent', {
      get: () => node.childNodes.map((child) => child.textContent || '').join(''),
      set: (value) => {
        for (const child of node.childNodes) child.parentNode = null;
        node.childNodes = [];
        if (String(value)) node.appendChild(document.createTextNode(String(value)));
      },
    });
    return node;
  };
  const previousFetch = globalThis.fetch;
  const unexpected = [];
  globalThis.fetch = async (...args) => { unexpected.push(String(args[0])); throw new Error('Unexpected network call'); };

  const listeners = new Set();
  let cart;
  const publish = (next) => { cart = next; listeners.forEach((l) => l()); };
  const makeCart = (items, promo) => ({
    items, promo, currency: 'usd',
    subtotal: items.reduce((s, l) => s + l.unit_amount * l.quantity, 0),
    changeQty: (id, d) => publish(makeCart(items.map((l) => (l.price_id === id ? { ...l, quantity: Math.max(1, l.quantity + d) } : l)), promo)),
    remove: (id) => publish(makeCart(items.filter((l) => l.price_id !== id), promo)),
    setPromo: (p) => publish(makeCart(items, p)),
    clear: () => publish(makeCart([], null)),
    add: () => {},
  });
  cart = makeCart(start.items.map(([id, q]) => ({ ...LINES[id], quantity: q })), start.promo ? { code: start.promo, discount_cents: 999 } : null);
  const pending = [];
  const w = {
    pending,
    store: { subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); }, get: () => cart },
    stripe: { confirmPayment: async () => ({ paymentIntent: { id: 'pi_Fixture', status: 'succeeded' } }) },
    elements: { submit: async () => ({}) },
    api: {
      createOrderIntent: (body) => new Promise((resolve, reject) => pending.push({ body, resolve, reject })),
      confirmOrder: async () => ({}),
      validatePromo: async () => ({ valid: true }),
    },
  };
  globalThis.__q10437 = w;
  const page = await loadPage();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/checkout'] },
    h(Routes, null, h(Route, { path: '/checkout', element: h(page.default) }), h(Route, { path: '*', element: null })))));
  await settle();

  const nodes = () => walk(container);
  const byTestId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  w.cart = () => cart;
  w.state = () => props(byTestId('checkout-totals'))['data-quote-state'];
  w.figure = (id) => { const n = byTestId(id); return n ? textOf(n).replace(/\s+/g, ' ').trim() : null; };
  w.text = () => textOf(container).replace(/\s+/g, ' ').trim();
  w.answer = async (i = pending.length - 1) => {
    const p = pending[i];
    try { p.resolve(workerQuote(p.body)); } catch (e) { p.reject(e); }
    await settle();
  };
  w.fail = async (i = pending.length - 1) => { pending[i].reject(Object.assign(new Error('Service unavailable'), { status: 503 })); await settle(); };
  w.edit = async (fn) => { await act(async () => fn(cart)); await settle(); };
  w.payButton = () => nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Pay & complete order');
  w.payEnabled = () => { const b = w.payButton(); return !!b && !props(b).disabled; };
  w.freeEnabled = () => { const b = byTestId('checkout-complete-free'); return !!b && !props(b).disabled; };
  w.click = async (label) => {
    const n = nodes().find((x) => x.tagName === 'BUTTON' && textOf(x).trim() === label);
    assert.ok(n, 'button exists: ' + label);
    await act(async () => { await props(n).onClick({ preventDefault() {} }); }); await settle();
  };
  w.retry = async () => { await act(async () => props(byTestId('checkout-quote-retry')).onClick()); await settle(); };
  try { await check(w); }
  finally {
    await act(async () => root.unmount());
    globalThis.fetch = previousFetch;
    delete globalThis.__q10437;
    restoreDom();
    assert.deepEqual(unexpected, [], 'no network call is made');
  }
}

/** The figures on screen equal the quote the fake Worker gave for the last request. */
function assertShowsQuote(w, label) {
  const q = workerQuote(w.pending.at(-1).body);
  assert.equal(w.state(), 'current', `${label}: the quote is current`);
  assert.equal(w.figure('checkout-subtotal'), `$${(q.subtotal / 100).toFixed(2)}`, `${label}: subtotal`);
  assert.equal(w.figure('checkout-discount'), q.discount_cents ? `−$${(q.discount_cents / 100).toFixed(2)}` : null, `${label}: discount`);
  assert.equal(w.figure('checkout-vat'), `$${(q.vat_cents / 100).toFixed(2)}`, `${label}: VAT`);
  assert.equal(w.figure('checkout-total'), `$${(q.total / 100).toFixed(2)}`, `${label}: total`);
}

test('#10437 a percent code, then a quantity increase: the rows update from the new quote, and Pay waits for it', async () => {
  await withCheckout({ items: [['price_A', 1]], promo: 'PCT20' }, async (w) => {
    assert.equal(w.state(), 'updating', 'nothing is drawn before the first quote');
    assert.equal(w.figure('checkout-total'), 'Updating…');
    assert.equal(w.payEnabled(), false);
    await w.answer();
    assertShowsQuote(w, 'first quote');
    assert.equal(w.figure('checkout-discount'), '−$2.00', 'the quote’s discount, not the stored 999');
    assert.equal(w.payEnabled(), true);
    await w.click('+');
    assert.equal(w.pending.at(-1).body.items[0].quantity, 2);
    assert.equal(w.state(), 'updating', 'the old total is not shown as current after an edit');
    assert.equal(w.figure('checkout-total'), 'Updating…');
    assert.equal(w.payEnabled(), false, 'Pay waits for the new quote');
    await w.answer();
    assertShowsQuote(w, 'after the increase');
    assert.equal(w.figure('checkout-discount'), '−$4.00');
    assert.equal(w.payEnabled(), true);
  });
});

test('#10437 a late answer for an older cart never replaces the newer one', async () => {
  await withCheckout({ items: [['price_A', 1]], promo: 'PCT20' }, async (w) => {
    await w.answer();
    await w.click('+');
    await w.click('+');
    assert.equal(w.pending.length, 3);
    await w.answer(2);
    assertShowsQuote(w, 'newest');
    await w.answer(1);
    assert.equal(w.figure('checkout-total'), '$24.00', 'the quantity-3 quote stays');
    assert.equal(w.payEnabled(), true);
  });
});

test('#10437 a fixed-amount code, then a quantity decrease below the amount: the capped discount and the free order', async () => {
  await withCheckout({ items: [['price_A', 2]], promo: 'FIX15' }, async (w) => {
    await w.answer();
    assertShowsQuote(w, 'two items');
    assert.equal(w.figure('checkout-total'), '$5.00');
    await w.click('−');
    assert.equal(w.freeEnabled(), false);
    assert.equal(w.payEnabled(), false);
    await w.answer();
    assertShowsQuote(w, 'one item');
    assert.equal(w.figure('checkout-discount'), '−$10.00', 'the discount is capped at the new subtotal');
    assert.equal(w.figure('checkout-total'), '$0.00');
    assert.equal(w.freeEnabled(), true, 'Complete free order is offered for the current quote only');
  });
});

test('#10437 removing the only discounted item: the refused code is cleared with its reason and a quote without it is read', async () => {
  await withCheckout({ items: [['price_A', 1], ['price_B', 1]], promo: 'PCT20' }, async (w) => {
    await w.answer();
    assertShowsQuote(w, 'both items');
    const removeA = () => w.cart().remove('price_A');
    await w.edit(removeA);
    assert.equal(w.pending.at(-1).body.promo_code, 'PCT20');
    await w.answer();
    assert.equal(w.cart().promo, null, 'the refused code is cleared');
    assert.match(w.text(), /This code doesn't apply to these items\./);
    assert.equal(w.pending.at(-1).body.promo_code, undefined, 'a quote without the code is read');
    assert.equal(w.payEnabled(), false);
    await w.answer();
    assertShowsQuote(w, 'without the code');
    assert.equal(w.figure('checkout-discount'), null);
    assert.equal(w.payEnabled(), true);
  });
});

test('#10437 a billing-country change that changes VAT: the VAT row is the quote’s, and Pay waits for it', async () => {
  await withCheckout({ items: [['price_B', 1]] }, async (w) => {
    await w.answer();
    assertShowsQuote(w, 'no country');
    assert.equal(w.payEnabled(), true);
    await w.click('Use DE billing address');
    assert.equal(w.pending.at(-1).body.billing_country, 'DE');
    assert.equal(w.state(), 'updating');
    assert.equal(w.payEnabled(), false);
    await w.answer();
    assertShowsQuote(w, 'DE');
    assert.equal(w.figure('checkout-vat'), '$4.75');
    assert.match(w.text(), /VAT \(19%\)/);
    assert.equal(w.payEnabled(), true);
  });
});

test('#10437 a failed quote read says the total could not be read, shows no earlier total, and retries', async () => {
  await withCheckout({ items: [['price_A', 1]], promo: 'PCT20' }, async (w) => {
    await w.answer();
    assert.equal(w.figure('checkout-total'), '$8.00');
    await w.click('+');
    await w.fail();
    assert.equal(w.state(), 'unreadable');
    assert.match(w.text(), /The total could not be read\./);
    assert.equal(w.figure('checkout-total'), '—', 'the earlier total is not left on screen as if current');
    assert.doesNotMatch(w.text(), /\$8\.00/);
    assert.equal(w.payEnabled(), false);
    await w.retry();
    assert.equal(w.pending.length, 3);
    await w.answer();
    assertShowsQuote(w, 'after the retry');
    assert.equal(w.payEnabled(), true);
  });
});

test('#10437 the pure model: the key covers lines, quantities, code and country; only a current quote may be paid', () => {
  const base = { items: [{ price_id: 'a', quantity: 1 }, { price_id: 'b', quantity: 2 }], promoCode: 'pct20', billingCountry: 'de' };
  const key = quoteKey(base);
  assert.equal(quoteKey({ ...base, items: [...base.items].reverse(), promoCode: ' PCT20 ', billingCountry: 'DE' }), key, 'order and case do not matter');
  for (const changed of [
    { ...base, items: [{ price_id: 'a', quantity: 2 }, base.items[1]] },
    { ...base, items: [base.items[1]] },
    { ...base, promoCode: '' },
    { ...base, billingCountry: 'FR' },
  ]) assert.notEqual(quoteKey(changed), key);
  const q = quoteFromIntent({ subtotal: 500, discount_cents: 100, vat_cents: 76, total: 476, currency: 'eur' }, key);
  assert.deepEqual(quoteView({ quote: q, currentKey: key }).figures, { subtotal: 500, discount: 100, vat: 76, total: 476, currency: 'eur', free: false });
  assert.equal(canPay(quoteView({ quote: q, currentKey: key })), true);
  assert.equal(canPay(quoteView({ quote: q, currentKey: quoteKey({ ...base, billingCountry: 'FR' }) })), false);
  assert.equal(canPay(quoteView({ quote: q, currentKey: key, reading: true })), false);
  assert.equal(canPay(quoteView({ quote: q, currentKey: key, failed: true })), false);
  assert.equal(quoteFromIntent({ order_ref: 'x' }, key), null, 'an answer without a total is no quote');
  assert.equal(promoRefusalOf({ data: { error: 'promo_invalid', reason: 'expired' } }), 'expired');
  assert.equal(promoRefusalOf({ data: { error: 'intent_failed' } }), null);
});
