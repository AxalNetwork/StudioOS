/**
 * #6984 (X2) — the role and plan a visitor chose on a public button travel into sign-up, and /register says them.
 *
 *   · each paid plan on the four doors opens /register with its plan and interval (`registerPathFor`,
 *     as Pricing's cards do), and that plan is named in the register context line; a free plan keeps the lane link;
 *   · Pricing's closing "Get started" keeps the active tab's role; the Institutional card asks on the invest topic;
 *   · an address lane wins and heads the form; a stored lane under 24 hours only pre-selects the question (D8676);
 *   · the context line names a plan only when the catalogue read returned it.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/register_intent_6984.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { PLAN_CARDS } from '../src/lib/sitePricing.js';
import { planCards, closingRegisterPath, PRICING_TABS } from '../src/lib/pricingModel.js';
import { planIntentFrom } from '../src/lib/planIntent.js';
import { sanitizeNextPath } from '../src/lib/pendingNext.js';
import { RegistrationContext, RegistrationPlanBlock } from '../src/components/auth/RegistrationPlan.jsx';
import { INTENT_TTL_MS, LANES, registerContextLine, roleEntry } from '../src/lib/registerCopy.js';
import { PricingBody } from '../src/pages/PricingPage.jsx';
import { publicPricingApi } from '../src/lib/api/publicPricing.js';

const { default: DoorPage, resolvePlans, pricedCatalogue } = await import('../src/pages/site/DoorPage.jsx');
const { DOORS } = await import('../src/lib/siteDoors.js');

const h = React.createElement;
const price = (unit_amount, interval) => ({ price_id: `price_${unit_amount}_${interval}`, unit_amount, currency: 'usd', interval, interval_count: 1, allowance_microusd: 1_000_000 });
const plan = (key, month, year) => ({
  family: key.split(':')[0], licence_key: key, product_id: `prod_${key}`, plan_name: key, free: false,
  prices: [month && price(month, 'month'), year && price(year, 'year')].filter(Boolean),
  monthly: month ? { unit_amount: month, currency: 'usd', allowance_microusd: 1_000_000 } : null,
  yearly: year ? { unit_amount: year, currency: 'usd', allowance_microusd: 1_000_000 } : null,
  catalogue: { key },
});
const READ = { plans: [plan('founder:growth', 2000, 20400), plan('founder:studio', 10000, 96000), plan('investor:professional', 25000, null)], packs: [] };
const DOOR_READ = { status: 'ready', data: READ }; // the door's plans read (`usePlansRead`)
const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
const unamp = (s) => s.replace(/&amp;/g, '&');

// The register page's step-1 head, mounted for real: RegisterPage itself reads `import.meta.env` at load and cannot be
// imported here, so its wiring is pinned in source below. D8676: the form's lane is the address's (`roleEntry`).
function Register({ search, api, saved = null, now }) {
  const [selection, setSelection] = React.useState(null);
  const lane = roleEntry(search, saved, now).lane;
  const intent = planIntentFrom(search);
  return h('div', null, h(RegistrationContext, { lane, selection: intent ? selection : null }),
    h(RegistrationPlanBlock, { intent, lane, onSelection: setSelection, api }));
}
async function mountRegister(search, read = READ, saved = null, now = undefined) {
  const restore = installDocument(search);
  const api = { plansAndPacks: async () => { if (read instanceof Error) throw read; return read; } };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, null, h(Register, { search, api, saved, now }))));
  await settle();
  const by = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  return { by, close: async () => { await act(async () => root.unmount()); restore(); } };
}

// ------------------------------------------------------------ audience pages

test('every paid plan on the four doors opens /register with its plan, interval and lane; the free plan keeps the lane link', () => {
  // D6985: the investor door draws Pricing's Investor Plus card, and the partner and advisor doors their Pro cards.
  const want = {
    founders: { lane: 'founder', paid: { growth: 'founder:growth', studio: 'founder:studio' } },
    investors: { lane: 'investor', paid: { plus: 'investor:plus', professional: 'investor:professional' } },
    partners: { lane: 'partner', paid: { pro: 'partner:pro' } },
    advisors: { lane: 'advisor', paid: { pro: 'advisor:pro' } },
  };
  for (const [k, { lane, paid }] of Object.entries(want)) {
    const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: [DOORS[k].path] }, h(DoorPage, { door: k })));
    const cards = [...html.matchAll(/data-tier="([a-z]+)"[\s\S]*?class="ax-btn ax-door-plan-cta" href="([^"]+)"/g)].map((m) => [m[1], unamp(m[2])]);
    const seenPaid = [];
    for (const [tier, href] of cards) {
      if (resolvePlans(DOORS[k]).find((p) => p.tier === tier)?.price === 'Custom') continue;
      const u = new URL(href, 'https://x.test');
      assert.equal(u.pathname, '/register', `${k} ${tier}`);
      assert.equal(u.searchParams.get('lane'), lane, `${k} ${tier}: the lane travels`);
      if (paid[tier]) {
        seenPaid.push(tier);
        assert.deepEqual(planIntentFrom(u.search), { planKey: paid[tier], interval: 'monthly' }, `${k} ${tier}: the plan and interval travel`);
        const next = u.searchParams.get('next');
        assert.ok(sanitizeNextPath(next), `${k} ${tier}: next is same-origin`);
        assert.equal(new URL(next, 'https://x.test').searchParams.get('checkout'), paid[tier]);
      } else {
        assert.equal(href, `/register?lane=${lane}`, `${k} ${tier}: a free plan keeps the lane link`);
      }
    }
    assert.deepEqual(seenPaid.sort(), Object.keys(paid).sort(), `${k}: every paid plan was found`);
  }
  // With a price read, the amount the door showed travels as `seen`, as on Pricing.
  const priced = resolvePlans(DOORS.founders, pricedCatalogue(DOOR_READ)).find((p) => p.tier === 'studio');
  const next = new URL(new URL(priced.to, 'https://x.test').searchParams.get('next'), 'https://x.test');
  assert.equal(next.searchParams.get('seen'), '10000');
});

test('the plan a door button carries is named in the register context line, with the role', async () => {
  for (const [k, tier, line] of [
    ['founders', 'growth', 'You are signing up as a founder. Plan: Validate + Build, monthly.'],
    ['founders', 'studio', 'You are signing up as a founder. Plan: Raise + Grow, monthly.'],
    ['investors', 'professional', 'You are signing up as an investor. Plan: Investor Pro, monthly.'],
  ]) {
    const to = resolvePlans(DOORS[k], pricedCatalogue(DOOR_READ)).find((p) => p.tier === tier).to;
    const m = await mountRegister(to.slice(to.indexOf('?')));
    try {
      assert.equal(text(m.by('register-context')), line, `${k} ${tier}`);
    } finally { await m.close(); }
  }
});

// ------------------------------------------------------------------ Pricing

test('Pricing\'s closing button keeps the tab\'s role; the Institutional card opens contact on the invest topic', async () => {
  assert.equal(closingRegisterPath('investor'), '/register?lane=investor');
  assert.equal(closingRegisterPath('founder'), '/register?lane=founder');
  assert.equal(closingRegisterPath('advisor'), '/register?lane=advisor');
  assert.equal(closingRegisterPath('operating-partner'), '/register?lane=partner');
  assert.equal(closingRegisterPath('models'), '/register', 'Models names no role');
  for (const t of PRICING_TABS) if (t.family) assert.ok(LANES.includes(t.family), `${t.key}: its lane is one /register accepts`);

  const inst = planCards(READ, PLAN_CARDS.investor, { billing: 'monthly', signedIn: false, tab: 'investor' }).cards.find((c) => c.id === 'institutional');
  assert.equal(inst.button.to, '/contact?topic=invest');

  // Mounted: a visitor on the investor tab.
  const restore = installDocument();
  const createEl = document.createElement.bind(document);
  document.createElement = (tag) => { const n = createEl(tag); n.querySelector = () => null; return n; };
  const saved = { ...publicPricingApi };
  publicPricingApi.plansAndPacks = async () => READ;
  publicPricingApi.aiModels = async () => ({ models: [] });
  const container = document.createElement('div'); const root = createRoot(container);
  const by = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/pricing?for=investor'] }, h(PricingBody, null))));
    await settle(8);
    assert.equal(props(by('pricing-closing-start')).href, '/register?lane=investor');
  } finally { await act(async () => root.unmount()); Object.assign(publicPricingApi, saved); restore(); }
});

// -------------------------------------------------------------- stored lane

test('a stored lane older than 24 hours is ignored; a URL lane overrides a stored one; an entry with no time is expired', () => {
  // D8676 (#8676): the same 24-hour rule, now deciding only what the question pre-selects; only the address opens a form.
  const now = Date.UTC(2026, 10, 22, 12);
  const investor = (age) => ({ lane: 'investor', ts: now - age });
  const remembered = (search, saved) => roleEntry(search, saved, now).remembered?.lane ?? null;
  assert.equal(remembered('', investor(INTENT_TTL_MS + 1)), null, 'older than 24 hours');
  assert.equal(remembered('', investor(INTENT_TTL_MS)), null, 'exactly 24 hours is not under 24');
  assert.equal(remembered('', investor(INTENT_TTL_MS - 1)), 'investor', 'under 24 hours is pre-selected');
  assert.equal(roleEntry('', investor(60_000), now).lane, null, 'and never opens its form');
  assert.deepEqual(roleEntry('?lane=founder', investor(60_000), now), { step: 'form', lane: 'founder', remembered: null }, 'the address wins');
  assert.equal(roleEntry('?lane=founder', investor(INTENT_TTL_MS * 9), now).lane, 'founder');
  assert.equal(remembered('', { lane: 'investor' }), null, 'no timestamp: expired');
  assert.equal(remembered('', { lane: 'investor', ts: now + 60_000 }), null, 'a time in the future is not trusted');
  assert.equal(remembered('', { lane: 'admin', ts: now }), null, 'a stored value that is not a lane');
  assert.equal(roleEntry('?lane=admin', investor(1000), now).lane, null, 'an address value that is not a lane names none');
  assert.equal(remembered('?lane=admin', investor(1000)), null, 'and asks with nothing selected');
  assert.equal(remembered('', null), null);
});

test('RegisterPage reads its lane from the address and stores only an address lane, with its time', () => {
  // D8676 (#8676): `useRegisterRole` reads the address (`roleEntry`) and stores its lane; register_role_8676 mounts it.
  const page = readFileSync('frontend/src/pages/RegisterPage.jsx', 'utf8');
  assert.match(page, /const role = useRegisterRole\(/);
  assert.doesNotMatch(page, /saved\?\.lane/, 'the stored lane is never read past the 24-hour rule');
  const hook = readFileSync('frontend/src/components/auth/RegisterRole.jsx', 'utf8');
  assert.match(hook, /const entry = roleEntry\(location\.search, saved, now\(\)\);/);
  assert.match(hook, /if \(lane\) \{\s*\/\/[^\n]*\n\s*try \{ storage\?\.setItem\(INTENT_KEY, JSON\.stringify\(\{ lane, ts: now\(\) \}\)\); \} catch \{\}/);
  // S1: the membership steps line stays (D8676 moves it into "What happens after you sign up").
  assert.match(page, /data-testid="register-membership-steps">\{MEMBERSHIP_STEPS\}/);
});

test('a plain /register after an old investor click does not say investor', async () => {
  const now = Date.UTC(2026, 10, 22, 12);
  const m = await mountRegister('', READ, { lane: 'investor', ts: now - INTENT_TTL_MS - 1000 }, now);
  // The line's text, not the node: a DOM node in a failure message is inspected whole.
  try { assert.equal(m.by('register-context') ? text(m.by('register-context')) : null, null); } finally { await m.close(); }
  // D8676 (#8676): a fresh one no longer heads the form either; it pre-selects the question (register_role_8676).
  const f = await mountRegister('', READ, { lane: 'investor', ts: now - 60_000 }, now);
  try { assert.equal(f.by('register-context') ? text(f.by('register-context')) : null, null); } finally { await f.close(); }
  const g = await mountRegister('?lane=investor', READ, null, now);
  try { assert.equal(text(g.by('register-context')), 'You are signing up as an investor.'); } finally { await g.close(); }
});

// ------------------------------------------------------- the context line

test('the context line never shows a plan the catalogue does not return', async () => {
  assert.equal(registerContextLine('founder', { state: 'unavailable', name: 'Raise + Grow', interval: 'monthly' }), 'You are signing up as a founder.');
  assert.equal(registerContextLine('founder', { state: 'unreadable', name: 'Raise + Grow', interval: 'monthly' }), 'You are signing up as a founder.');
  assert.equal(registerContextLine('founder', { state: 'ready', name: 'Raise + Grow', interval: 'yearly' }), 'You are signing up as a founder. Plan: Raise + Grow, yearly.');
  assert.equal(registerContextLine(null, null), null);
  assert.equal(registerContextLine('lp', null), 'You are signing up as an LP.');
  const search = '?lane=founder&plan=founder%3Astudio&interval=yearly';
  for (const [read, want] of [
    [{ plans: [plan('founder:growth', 2000, 20400)], packs: [] }, 'You are signing up as a founder.'], // not sold
    [new Error('down'), 'You are signing up as a founder.'], // could not be read
    [{ plans: [plan('founder:studio', 10000, null)], packs: [] }, 'You are signing up as a founder.'], // no yearly price
    [READ, 'You are signing up as a founder. Plan: Raise + Grow, yearly.'],
  ]) {
    const m = await mountRegister(search, read);
    try { assert.equal(text(m.by('register-context')), want); } finally { await m.close(); }
  }
  const unknown = await mountRegister('?lane=founder&plan=founder%3Anope&interval=monthly');
  try { assert.doesNotMatch(text(unknown.by('register-context')), /Plan:/); } finally { await unknown.close(); }
});
