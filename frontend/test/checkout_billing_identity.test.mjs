/**
 * #10438 — the Company and VAT number typed at /checkout reach the order, and
 * typing them never costs a request per keystroke, a second card form, or a
 * charge before they are recorded.
 *
 * The real `CheckoutPage.jsx` is mounted with its imports swapped for fixtures,
 * the way `checkout_requote_on_edit.test.mjs` does it. `createOrderIntent` is a
 * fake Worker the test answers by hand, and the pause runs on mocked timers. No
 * Stripe call, payment intent or network request is made.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/checkout_billing_identity.test.mjs
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync, existsSync } from 'node:fs';
import { transformWithOxc } from 'vite';
import { installDocument } from './_contracts_dom.mjs';
import { BILLING_MAX, IDENTITY_NOT_SAVED, IDENTITY_PAUSE_MS, billingFields, identityKey } from '../src/pages/checkout/billingIdentity.js';
import { quoteKey } from '../src/pages/checkout/checkoutQuote.js';

const CHECKOUT = '../src/pages/CheckoutPage.jsx';
const h = React.createElement;
const dataModule = (source) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const reactUrl = import.meta.resolve('react');
let moduleId = 0;

const proxies = dataModule(
  'import React from ' + JSON.stringify(reactUrl) + ';' +
  'export const api = new Proxy({}, {get(_t,k){return globalThis.__q10438.api[k]}});' +
  'export const aiBudgetApi = {topUp(){return Promise.reject(new Error("not used"))}};' +
  'export function useAuth(){return {user:{id:2,email:"member@example.test",name:"Fixture Member"}}}' +
  'export function useSettings(){return {effectiveTheme:"light"}}' +
  'export function getStripe(){return Promise.resolve(globalThis.__q10438.stripe)}' +
  'export function buildAppearance(){return {}}' +
  'export function useCart(){const s=globalThis.__q10438.store;return React.useSyncExternalStore(s.subscribe,s.get)}'
);
const stripeModule = dataModule(
  'import React from ' + JSON.stringify(reactUrl) + ';' +
  'export const Elements=({children})=>React.createElement(React.Fragment,null,children);' +
  'export const useStripe=()=>globalThis.__q10438.stripe;' +
  'export const useElements=()=>globalThis.__q10438.elements;' +
  'export function PaymentElement({onReady}){React.useEffect(()=>{globalThis.__q10438.cardMounts=(globalThis.__q10438.cardMounts||0)+1},[]);React.useEffect(()=>{onReady()},[onReady]);return React.createElement("div",null,"Fixture card element")}' +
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
    charges: 0,
    stripe: { confirmPayment: async () => (w.charges += 1, { paymentIntent: { id: 'pi_Fixture', status: 'succeeded' } }) },
    elements: { submit: async () => ({}) },
    api: {
      createOrderIntent: (body) => new Promise((resolve, reject) => pending.push({ body, resolve, reject })),
      confirmOrder: async () => ({}),
      validatePromo: async () => ({ valid: true }),
    },
  };
  globalThis.__q10438 = w;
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
  w.input = (id) => byTestId(id);
  w.type = async (id, value) => { await act(async () => props(byTestId(id)).onChange({ target: { value } })); await settle(); };
  w.blur = async (id) => { await act(async () => props(byTestId(id)).onBlur({})); await settle(); };
  w.pause = async (ms) => { await act(async () => mock.timers.tick(ms)); await settle(); };
  w.pay = async () => {
    const form = nodes().find((n) => n.tagName === 'FORM');
    await act(async () => { props(form).onSubmit({ preventDefault() {} }); }); await settle();
  };
  w.answerWith = async (over, i = pending.length - 1) => { pending[i].resolve({ ...workerQuote(pending[i].body), ...over }); await settle(); };
  w.mounts = () => w.cardMounts || 0;
  w.retry = async () => { await act(async () => props(byTestId('checkout-quote-retry')).onClick()); await settle(); };
  try { await check(w); }
  finally {
    await act(async () => root.unmount());
    globalThis.fetch = previousFetch;
    delete globalThis.__q10438;
    restoreDom();
    assert.deepEqual(unexpected, [], 'no network call is made');
  }
}


const COMPANY = 'checkout-company', VAT_NO = 'checkout-vat-number';
const cartOf = (start, check) => async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try { await withCheckout(start, check); } finally { mock.timers.reset(); }
};
const ONE = { items: [['price_A', 1]] };
const identityOf = (w, i = w.pending.length - 1) => [w.pending[i].body.billing_company, w.pending[i].body.billing_vat_number];

test('#10438 typing sends nothing per keystroke; a pause sends both fields once, for the same cart and the same card form', cartOf(ONE, async (w) => {
  await w.answer();
  assert.deepEqual(identityOf(w), [undefined, undefined], 'nothing typed, nothing sent');
  const mounts = w.mounts();
  for (const v of ['F', 'Fi', 'Fix', 'Fixture GmbH']) { await w.type(COMPANY, v); await w.pause(IDENTITY_PAUSE_MS - 1); }
  for (const v of ['D', 'DE', 'DE123']) await w.type(VAT_NO, v);
  assert.equal(w.pending.length, 1, 'seven keystrokes, no request');
  await w.pause(IDENTITY_PAUSE_MS);
  assert.equal(w.pending.length, 2, 'one request after the pause');
  assert.deepEqual(identityOf(w), ['Fixture GmbH', 'DE123']);
  const { billing_company: _c, billing_vat_number: _v, ...rest } = w.pending[1].body;
  assert.deepEqual(rest, w.pending[0].body, 'the same cart and nonce, so the Worker refreshes the same order');
  assert.equal(w.state(), 'current', 'the figures stay on screen while it saves');
  await w.answer();
  await w.pause(IDENTITY_PAUSE_MS * 3);
  assert.equal(w.pending.length, 2, 'a saved identity is not sent again');
  assert.equal(w.mounts(), mounts, 'the card form is not mounted again');
}));

test('#10438 leaving the input sends at once, and clearing a field sends the order without it', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'Fixture GmbH');
  await w.blur(COMPANY);
  assert.deepEqual(identityOf(w), ['Fixture GmbH', undefined]);
  await w.answer();
  await w.blur(COMPANY);
  assert.equal(w.pending.length, 2, 'leaving it again unchanged sends nothing');
  await w.type(COMPANY, '  ');
  await w.blur(COMPANY);
  assert.equal(w.pending.length, 3);
  assert.deepEqual(identityOf(w), [undefined, undefined]);
}));

test('#10438 Pay with text not yet sent records it first, then charges once', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'Fixture GmbH');
  await w.pay();
  assert.equal(w.pending.length, 2);
  assert.deepEqual(identityOf(w), ['Fixture GmbH', undefined]);
  assert.equal(w.charges, 0, 'not charged before the order has the company');
  assert.equal(props(w.input(COMPANY)).disabled, true, 'nothing more can be typed while paying');
  await w.answer();
  assert.equal(w.charges, 1);
}));

test('#10438 Pay does not charge when the identity could not be saved, and says so; a retry then charges', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(VAT_NO, 'DE123');
  await w.pay();
  await w.fail();
  assert.equal(w.charges, 0);
  assert.ok(w.text().includes(IDENTITY_NOT_SAVED));
  await w.pay();
  assert.equal(w.pending.length, 3, 'the same text is sent again');
  await w.answer();
  assert.equal(w.charges, 1);
}));

test('#10438 a save whose answer was lost is not trusted: clearing the field still sends before paying', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'Fixture GmbH');
  await w.blur(COMPANY);
  await w.fail();
  await w.type(COMPANY, '');
  await w.pay();
  assert.equal(w.charges, 0);
  assert.deepEqual(identityOf(w), [undefined, undefined]);
  await w.answer();
  assert.equal(w.charges, 1);
}));

test('#10438 an answer for another payment is not the one the card form is for, so it is not charged', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'Fixture GmbH');
  await w.pay();
  await w.answerWith({ client_secret: 'pi_other_secret' });
  assert.equal(w.charges, 0);
  assert.ok(w.text().includes(IDENTITY_NOT_SAVED));
}));

test('#10438 saves run one at a time, and the last text typed is the last one sent', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'First');
  await w.blur(COMPANY);
  await w.type(COMPANY, 'Second');
  await w.blur(COMPANY);
  assert.equal(w.pending.length, 2, 'the second save waits for the first');
  await w.answer();
  assert.equal(w.pending.length, 3);
  assert.deepEqual(identityOf(w), ['Second', undefined]);
}));

test('#10438 a cart edit carries the typed identity in its own request, and text typed while it is read is sent after', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'Fixture GmbH');
  await w.click('+');
  assert.equal(w.pending.length, 2);
  assert.deepEqual(identityOf(w), ['Fixture GmbH', undefined]);
  await w.type(VAT_NO, 'DE123');
  await w.blur(VAT_NO);
  await w.pause(IDENTITY_PAUSE_MS);
  assert.equal(w.pending.length, 2, 'no order to save to yet');
  await w.answer();
  await w.pause(IDENTITY_PAUSE_MS);
  assert.equal(w.pending.length, 3);
  assert.deepEqual(identityOf(w), ['Fixture GmbH', 'DE123']);
  assert.equal(w.pending[2].body.items[0].quantity, 2);
}));

test('#10438 a save still waiting when the cart is edited is dropped: the edit’s own request carries the text', cartOf(ONE, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'First');
  await w.blur(COMPANY);
  await w.type(COMPANY, 'Second');
  await w.blur(COMPANY);
  await w.click('+');
  assert.equal(w.pending.length, 3);
  assert.deepEqual(identityOf(w), ['Second', undefined]);
  await w.answer(1);
  assert.equal(w.pending.length, 3, 'nothing more is sent for the cart that was edited');
}));

test('#10438 a free order is issued by its quote: it takes what was typed, then stops offering the inputs', cartOf({ items: [['price_A', 2]], promo: 'FIX15' }, async (w) => {
  await w.answer();
  await w.type(COMPANY, 'Fixture GmbH');
  await w.click('−');
  assert.deepEqual(identityOf(w), ['Fixture GmbH', undefined]);
  await w.answer();
  assert.equal(w.freeEnabled(), true);
  assert.equal(w.input(COMPANY), undefined, 'text typed now would go nowhere');
  assert.equal(w.input(VAT_NO), undefined);
}));

test('#10438 the pure model, and the inputs stop where the Worker does', () => {
  assert.deepEqual(billingFields({ company: ' A ', vatNumber: '' }), { billing_company: 'A' });
  assert.deepEqual(billingFields(), {});
  assert.equal(identityKey({ company: 'A ' }), identityKey({ company: 'A', vatNumber: ' ' }));
  assert.equal(quoteKey({ company: 'A' }), quoteKey({}), 'the identity is no part of a quote');
  const worker = readFileSync(new URL('../../cloudflare-worker/src/services/orders.ts', import.meta.url), 'utf8');
  const caps = worker.match(/BILLING_TEXT_MAX = \{ name: \d+, company: (\d+), vatNumber: (\d+) \}/);
  assert.deepEqual([Number(caps[1]), Number(caps[2])], [BILLING_MAX.company, BILLING_MAX.vatNumber]);
});
