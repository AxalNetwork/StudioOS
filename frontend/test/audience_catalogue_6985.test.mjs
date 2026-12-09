/**
 * D6985 (#6985) — the four audience pages take their plans from Pricing.
 *
 * `/for-founders`, `/for-investors`, `/for-service-partners` and
 * `/for-advisors` (`pages/site/DoorPage.jsx` over `lib/siteDoors.js`) draw the
 * cards `/pricing` draws for their tab (`PLAN_CARDS` in `lib/sitePricing.js`):
 * the same plans, keys and order, priced by the same plans read. This pins:
 *   - each page's plan ids and plan keys equal Pricing's for its tab, in
 *     both directions (a card Pricing adds shows up, a card it drops goes);
 *   - the investor page's order: Investor Basic, Investor Plus, Investor Pro,
 *     Institutional;
 *   - the partner and advisor asides, word for word, and their Pricing links;
 *   - no Pricing feature bullet copied onto a page, and "Payouts through
 *     Stripe Connect" and "Verification badges" off the partner page (D676);
 *   - the phrases this change removed staying out.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/audience_catalogue_6985.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const ROOT = process.cwd();
const DOORS_SRC = readFileSync(resolve(ROOT, 'frontend/src/lib/siteDoors.js'), 'utf8');

const { default: DoorPage, resolvePlans, PRICING_TABS } = await import('../src/pages/site/DoorPage.jsx');
const { DOORS, DOOR_ORDER } = await import('../src/lib/siteDoors.js');
const { PLAN_CARDS } = await import('../src/lib/sitePricing.js');
const { planKeyOfSpec } = await import('../src/lib/planIntent.js');
const { FOUNDER_TIERS, INVESTOR_TIERS } = await import('../src/data/pricing.js');

const h = React.createElement;
const render = (k) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [DOORS[k].path] }, h(DoorPage, { door: k })));
const PAGES = Object.fromEntries(DOOR_ORDER.map((k) => [k, render(k)]));
const amp = (s) => s.replace(/&/g, '&amp;');
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const drawnTiers = (html) => [...html.matchAll(/data-tier="([a-z-]+)"/g)].map((m) => m[1]);

const TAB = { founders: 'founder', investors: 'investor', partners: 'operating-partner', advisors: 'advisor' };

test('each audience page names its Pricing tab', () => {
  assert.deepEqual(DOOR_ORDER.map((k) => DOORS[k].pricingTab), DOOR_ORDER.map((k) => TAB[k]));
  for (const k of DOOR_ORDER) assert.ok(PRICING_TABS.includes(DOORS[k].pricingTab), `${k}: a tab /pricing draws`);
  assert.doesNotMatch(DOORS_SRC, /\bcatalogue:/, 'no door keeps the old data/pricing catalogue key');
});

test("each page's plans are Pricing's cards for its tab, in both directions", () => {
  for (const k of DOOR_ORDER) {
    const cards = PLAN_CARDS[TAB[k]];
    const plans = resolvePlans(DOORS[k]);
    // Same ids, same order: nothing Pricing lacks, nothing Pricing has left out.
    assert.deepEqual(plans.map((p) => p.tier), cards.map((c) => c.id), `${k}: plan ids`);
    assert.deepEqual(drawnTiers(PAGES[k]), cards.map((c) => c.id), `${k}: the cards drawn`);
    // Same names, and the same plan keys a paid card carries to registration.
    assert.deepEqual(plans.map((p) => p.name), cards.map((c) => c.name), `${k}: plan names`);
    for (const c of cards) {
      const key = planKeyOfSpec(c);
      if (!key) continue;
      const card = PAGES[k].slice(PAGES[k].indexOf(`data-tier="${c.id}"`));
      const href = /class="ax-btn ax-door-plan-cta" href="([^"]+)"/.exec(card)[1].replace(/&amp;/g, '&');
      assert.equal(new URL(href, 'https://x.test').searchParams.get('plan'), key, `${k} ${c.id}: the plan key is Pricing's`);
    }
    // Every word a door keeps for a plan belongs to a card Pricing has.
    for (const p of DOORS[k].plans) assert.ok(cards.some((c) => c.id === p.id), `${k}: words for "${p.id}", which Pricing does not sell`);
  }
  // A card Pricing adds shows up; a card it drops goes.
  const extra = { 'operating-partner': [{ id: 'free', name: 'Partner Basic', free: true, priceMonthly: 0 }, { id: 'team', name: 'Team', priceMonthly: null }] };
  assert.deepEqual(resolvePlans(DOORS.partners, extra).map((p) => p.tier), ['free', 'team']);
  assert.deepEqual(resolvePlans(DOORS.investors, { investor: [] }), []);
});

test('the investor page shows four plans in Pricing\'s order', () => {
  assert.deepEqual(drawnTiers(PAGES.investors), ['free', 'plus', 'professional', 'institutional']);
  const names = [...PAGES.investors.matchAll(/<h3 class="ax-door-plan-name">([^<]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(names, ['Investor Basic', 'Investor Plus', 'Investor Pro', 'Institutional']);
  // #6983: Institutional stays priced by agreement, with the contact on the invest topic.
  const inst = resolvePlans(DOORS.investors).find((p) => p.tier === 'institutional');
  assert.deepEqual([inst.price, inst.period, inst.cta, inst.to], ['Custom', 'Pricing agreed with Axal VC', 'Contact Axal VC', '/contact?topic=invest']);
});

test('the partner and advisor asides send the visitor to Pricing for the price', () => {
  const want = {
    partners: ['Listing is free. Operating Partner Pro is a paid plan; see Pricing for the price.', 'Compare partner plans', '/pricing?for=operating-partner'],
    advisors: ['Advising is free to join. Advisor Pro is a paid plan; see Pricing for the price.', 'Compare advisor plans', '/pricing?for=advisor'],
  };
  for (const [k, [sentence, linkText, to]] of Object.entries(want)) {
    const html = PAGES[k];
    const aside = html.slice(html.indexOf('class="ax-door-aside-box"'), html.indexOf('class="ax-door-aside-cta"'));
    const title = text(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(aside)[1]);
    const para = text(/<p[^>]*>([\s\S]*?)<\/p>/.exec(aside)[1]);
    assert.equal(`${title} ${para}`, `${sentence} ${linkText}`, `${k}: the aside reads "${sentence}"`);
    assert.match(aside, new RegExp(`<a data-testid="door-aside-pricing" href="${amp(to).replace(/[?]/g, '\\?')}"[^>]*>${linkText}</a>`), `${k}: links ${to}`);
  }
  assert.deepEqual(DOORS.partners.secondary, { t: 'Compare partner plans', to: '/pricing?for=operating-partner' });
  assert.ok(PAGES.partners.includes('href="/pricing?for=operating-partner"'));
  // The advisor contact stays on the advise topic.
  assert.equal(DOORS.advisors.aside.to, '/contact?topic=advise');
});

test("no page copies Pricing's feature bullets; the partner page claims no Stripe Connect payouts or badges", () => {
  let checked = 0;
  const paywall = new Set([...FOUNDER_TIERS, ...INVESTOR_TIERS].flatMap((t) => t.features));
  for (const k of DOOR_ORDER) {
    // The plan cards only: a chapter may say what a plan includes in its own words.
    const plans = PAGES[k].slice(PAGES[k].indexOf('id="door-pricing"'), PAGES[k].indexOf('id="ax-door-tokens-h"'));
    assert.ok(plans.length > 0, `${k}: has a plans section`);
    const items = new Set([...plans.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => text(m[1].replace(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, '')).trim()));
    for (const c of PLAN_CARDS[TAB[k]]) {
      for (const f of c.feats || []) {
        const line = typeof f === 'string' ? f : f.t;
        if (!line || paywall.has(line)) continue;
        checked += 1;
        assert.ok(!items.has(line), `${k}: copies Pricing's bullet "${line}"`);
      }
    }
  }
  assert.ok(checked > 10, 'the bullets were compared');
  // The founder cards keep the paywall's list, so the comparison sees real items.
  assert.ok(text(PAGES.founders).includes(FOUNDER_TIERS[0].features[0]));
  assert.doesNotMatch(text(PAGES.partners), /Payouts through Stripe Connect/);
  assert.doesNotMatch(text(PAGES.partners), /Verification badges/i);
  assert.doesNotMatch(DOORS_SRC.replace(/\/\/.*$/gm, ''), /Stripe Connect|Verification badges/);
});

test('the removed phrases stay out', () => {
  const gone = [
    /funded founders/i,
    /no price grid/i,
    /no plan grid/i,
    /A human role, not a plan/,
    /no listed hourly price/,
    /Professional opens the full deal flow/,
    /Browse the marketplace/,
  ];
  for (const re of gone) {
    assert.doesNotMatch(DOORS_SRC, re, `siteDoors.js still says ${re}`);
    for (const k of DOOR_ORDER) assert.doesNotMatch(text(PAGES[k]), re, `${k} still says ${re}`);
  }
  // "founders" took their place in all four spots.
  assert.equal(DOORS.partners.h1, 'Get in front of founders who need what you do.');
  assert.match(DOORS.partners.problem, /^Finding founders at the moment/);
  assert.ok(DOORS.partners.aside.items.includes('Answer live requests from founders'));
  assert.ok(DOORS.partners.chapters.some((c) => c.d === 'Live requests come from founders who need what you do.'));
});
