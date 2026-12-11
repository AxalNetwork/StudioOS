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
 *   - each card's feature list exactly the catalogue's (`data/pricing.js`), as
 *     on main, and "Payouts through Stripe Connect" and "Verification badges"
 *     off the partner page (D676);
 *   - the highlighted card being Pricing's;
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
import { renderedText } from './_renderedText.mjs';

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
const text = (html) => renderedText(html.replaceAll('&quot;', '"'));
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
    const link = /<a data-testid="door-aside-pricing" href="([^"]+)"[^>]*>([^<]*)<\/a>/.exec(aside);
    assert.deepEqual(link?.slice(1), [amp(to), linkText], `${k}: links ${to}`);
  }
  assert.deepEqual(DOORS.partners.secondary, { t: 'Compare partner plans', to: '/pricing?for=operating-partner' });
  assert.ok(PAGES.partners.includes('href="/pricing?for=operating-partner"'));
  // The advisor contact stays on the advise topic.
  assert.equal(DOORS.advisors.aside.to, '/contact?topic=advise');
});

test("each card lists exactly the catalogue's features; the partner page claims no Stripe Connect payouts or badges", () => {
  // What renders today (D6985 leaves the choice to the owner): a card lists the features `data/pricing.js` has for its
  // tier, as on main, and a card that catalogue lacks lists none. A list that drifts from the catalogue fails here.
  const CATALOGUE_TIERS = { founder: FOUNDER_TIERS, investor: INVESTOR_TIERS };
  const bare = (li) => text(li.replace(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, '')).trim();
  let listed = 0;
  for (const k of DOOR_ORDER) {
    for (const c of PLAN_CARDS[TAB[k]]) {
      const card = PAGES[k].slice(PAGES[k].indexOf(`data-tier="${c.id}"`));
      const one = card.slice(0, card.indexOf('ax-door-plan-cta'));
      const ul = /<ul class="ax-door-plan-feats">([\s\S]*?)<\/ul>/.exec(one);
      const drawn = ul ? [...ul[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => bare(m[1])) : [];
      const want = CATALOGUE_TIERS[TAB[k]]?.find((t) => t.id === c.id)?.features || [];
      assert.deepEqual(drawn, want, `${k} ${c.id}: the card lists the catalogue's features, no more, no fewer`);
      listed += drawn.length;
    }
  }
  assert.ok(listed > 10, 'the lists were compared');
  for (const k of ['partners', 'advisors']) assert.doesNotMatch(PAGES[k], /ax-door-plan-feats/, `${k}: no card carries a list`);
  assert.doesNotMatch(text(PAGES.partners), /Payouts through Stripe Connect/);
  assert.doesNotMatch(text(PAGES.partners), /Verification badges/i);
  assert.doesNotMatch(DOORS_SRC.replace(/\/\/.*$/gm, ''), /Stripe Connect|Verification badges/);
});

test("the highlighted card is Pricing's", () => {
  const hi = (k) => [...PAGES[k].matchAll(/class="ax-door-plan is-hi" data-tier="([a-z-]+)"/g)].map((m) => m[1]);
  for (const k of DOOR_ORDER) {
    assert.deepEqual(hi(k), PLAN_CARDS[TAB[k]].filter((c) => c.highlight).map((c) => c.id), `${k}: Pricing's highlight`);
  }
  assert.deepEqual(DOOR_ORDER.map((k) => hi(k)), [['growth'], ['professional'], ['pro'], ['pro']]);
  // Where Pricing's card says nothing, the door's own words decide.
  const quiet = { advisor: [{ id: 'pro', name: 'Advisor Pro', priceMonthly: null }] };
  assert.equal(resolvePlans({ ...DOORS.advisors, plans: [{ id: 'pro', highlight: true }] }, quiet)[0].highlight, true);
  assert.equal(resolvePlans(DOORS.advisors, quiet)[0].highlight, false);
  // Where it says, it wins.
  assert.equal(resolvePlans({ ...DOORS.advisors, plans: [{ id: 'pro', highlight: true }] }, { advisor: [{ ...quiet.advisor[0], highlight: false }] })[0].highlight, false);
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
