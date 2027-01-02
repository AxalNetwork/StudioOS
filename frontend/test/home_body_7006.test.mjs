/**
 * D7006 (#7006): the front page's body, built to `design/incoming/public-site-home/` (D6977).
 *
 *   - "Live" and "Coming soon" come from code: a live step names a route the app serves, and the investor's evidence
 *     stays "Coming soon" while no evidence route admits an investor;
 *   - the cohort card in each state HP-02 draws, with no state read as another;
 *   - the essay card only for a published essay;
 *   - the demonstration labelled fictional, naming no assistant;
 *   - the buttons and links, and no typed count, date or price.
 *
 * The rendered checks (contrast, widths, targets, zoom) are `frontend/tests/visual/home_7006.spec.mjs`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/home_body_7006.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readRoutesSource } from './_routesSource.mjs';
import { codeOnly } from './_codeOnly.mjs';
import * as home from '../src/lib/siteHome.js';
import LandingPage, { CohortCard, FirmAndProduct, LiveTag } from '../src/pages/LandingPage.jsx';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const render = (el) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/'] }, el));
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const PAGE = render(h(LandingPage));
const MAIN = PAGE.slice(PAGE.indexOf('<main'), PAGE.indexOf('</main>'));
const section = (id) => { const i = MAIN.indexOf(`aria-labelledby="${id}"`); return MAIN.slice(i, MAIN.indexOf('</section>', i)); };

/** Each `<Route path>` with the source up to the next one. */
const ROUTES = (() => {
  const src = codeOnly(readRoutesSource());
  const at = [...src.matchAll(/<Route\s+path="([^"]*)"/g)];
  return at.map((m, i) => ({ path: m[1], body: src.slice(m.index, at[i + 1]?.index) }));
})();
const served = (path) => ROUTES.some((r) => r.path === path && !/element=\{<Navigate\b/.test(r.body));

test('a live step names a route the app serves, and the chips follow it', () => {
  assert.deepEqual(home.HOME_STEPS.map(home.isLive), [true, true, Boolean(home.INVESTOR_EVIDENCE_ROUTE)]);
  for (const s of home.HOME_STEPS.filter(home.isLive)) assert.ok(served(s.route), `${s.title} is live at ${s.route}, which App.jsx must serve`);
  assert.equal(served('/no-such-page'), false);
  const how = section('ax-how-h');
  assert.deepEqual([...how.matchAll(/ax-hm-tag is-(live|soon)/g)].map((m) => m[1]), home.HOME_STEPS.map((s) => (home.isLive(s) ? 'live' : 'soon')));
  assert.match(render(h(LiveTag, { live: true })), /aria-hidden="true">✓<\/span>Live/);
  assert.equal(text(render(h(LiveTag, { live: false }))), 'Coming soon');
});

test('the investor side says Coming soon exactly while no evidence route admits an investor', () => {
  const open = ROUTES.filter((r) => /evidence/.test(r.path) && /roles=\{\[[^\]]*'investor'/.test(r.body)).map((r) => r.path);
  if (home.INVESTOR_EVIDENCE_ROUTE) assert.ok(open.includes(home.INVESTOR_EVIDENCE_ROUTE) && served(home.INVESTOR_EVIDENCE_ROUTE), 'the named route must admit an investor');
  else assert.deepEqual(open, [], 'an investor can open the evidence now: name the route in INVESTOR_EVIDENCE_ROUTE');
  const roles = section('ax-roles-h');
  assert.equal(roles.includes('Coming soon'), !home.INVESTOR_EVIDENCE_ROUTE);
  assert.equal(roles.split('Coming soon').length - 1, home.INVESTOR_EVIDENCE_ROUTE ? 0 : 1, 'on the Investors card only');
  assert.ok(roles.indexOf('Coming soon') < 0 || (roles.indexOf('Coming soon') > roles.indexOf('is-investors') && roles.indexOf('Coming soon') < roles.indexOf('is-partners')));
});

const COHORT = { open: true, name: 'Synthetic cohort', startLabel: 'March 1, 2031', endLabel: 'March 29, 2031', deadlineLabel: 'February 22, 2031', places: 17, placesUnreadable: false };
const card = (read) => render(h(CohortCard, { read }));
const ok = (over = {}) => card({ status: 'ok', cohort: { ...COHORT, ...over }, retry() {} });

test('the cohort card, open: the record\'s name, start, deadline and places', () => {
  assert.equal(text(ok()), 'Cohort Synthetic cohort Starts March 1, 2031 Apply by February 22, 2031 Places 17');
});

test('the cohort card, blank: Not recorded for each value, and never closed or zero', () => {
  const t = text(ok({ name: null, startLabel: null, deadlineLabel: null, places: null }));
  assert.equal(t.match(/Not recorded/g).length, 4);
  assert.doesNotMatch(t, /closed|Unavailable|\b0\b/i);
  assert.match(text(ok({ places: 0 })), /Places \S* ?Not recorded/, 'a zero is not a number of places');
  assert.match(text(ok({ places: null, placesUnreadable: true })), /Places \S* ?Unavailable/, 'a count the Worker could not read is not a blank');
});

test('the cohort card, closed: says so, with no date and no error', () => {
  const html = card({ status: 'ok', cohort: { open: false, name: null }, retry() {} });
  assert.match(text(html), /Applications are closed\. The next cohort date is not set yet\./);
  assert.doesNotMatch(html, /Unavailable|Not recorded|Try again|<dl/);
});

test('the cohort card, failed: Unavailable, not closed, with Try again', () => {
  for (const read of [{ status: 'error', cohort: null, retry() {} }, { status: 'ok', cohort: null, retry() {} }]) {
    const html = card(read);
    assert.match(text(html), /Unavailable.*We could not load the cohort dates\. This is not a statement that applications are closed\./);
    assert.match(html, /<button type="button"[^>]*>.*Try again<\/button>/);
    assert.match(html, /role="status"/);
    assert.doesNotMatch(html, /Applications are closed\.|Not recorded|<dl/);
  }
});

test('the cohort card, loading: busy, said once, and no value', () => {
  const html = card({ status: 'loading', cohort: null, retry() {} });
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /Loading the cohort dates/);
  assert.match(html, /<dl[^>]*aria-hidden="true"/);
  assert.doesNotMatch(text(html), /closed|Unavailable|Not recorded|\d/);
});

test('the Lab band offers the programme and names no week', () => {
  const lab = section('ax-lab-h');
  assert.match(lab, /href="\/spinout-lab"[^>]*>See the programme →/);
  assert.match(text(lab), /A four-week programme for founders\./);
  assert.doesNotMatch(lab, /Test demand|Prepare to raise|Week \d/);
});

test('an essay card only for a published essay, with what its record holds', () => {
  assert.doesNotMatch(render(h(FirmAndProduct, { essay: null })), /home-essay|has-essay|Unavailable|Essay/);
  const html = render(h(FirmAndProduct, { essay: { slug: 'a-b', title: 'Synthetic essay', author: 'Synthetic Author', published_at: '2031-01-15T12:00:00Z' } }));
  assert.match(html, /has-essay/);
  assert.match(html, /href="\/articles\/a-b"/);
  assert.match(text(html), /Essay Synthetic essay Synthetic Author · January 15, 2031 Read the essay →/);
  const blank = text(render(h(FirmAndProduct, { essay: { slug: 'a-b', title: 'Synthetic essay', author: null, published_at: null } })));
  assert.match(blank, /Author not recorded · Date not recorded/);
  assert.doesNotMatch(MAIN, /home-essay/, 'nothing is drawn while the read is out');
});

test('the demonstration is labelled fictional and names no assistant', () => {
  const t = text(section('ax-demo-h'));
  assert.match(t, /Demonstration · fictional company \[Company A\]/);
  assert.match(t, /This is a made-up example\. StudioOS does not check that what a customer said is true\./);
  assert.doesNotMatch(t, /Eadwyn/);
  assert.equal(t.split(home.HOME_DEMO.quote).length - 1, 2, 'the slide\'s source is the same words the customer said');
  assert.match(home.HOME_DEMO.quote, /^“\[.*\]”$/);
});

test('the buttons: founders first, the on-page links land on sections, and none opens /directory', () => {
  const hero = section('ax-hero-h');
  const hrefs = (s) => [...s.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs(hero), ['/for-founders', '#how', '#roles']);
  assert.deepEqual(hrefs(section('ax-close-h')), ['/for-founders', '/contact']);
  assert.deepEqual(hrefs(section('ax-roles-h')), ['/for-founders', '/for-investors', '/for-service-partners', '/for-advisors', '/lp-portal', '/administrators', '/influencers']);
  assert.ok(!hrefs(MAIN).includes('/directory'));
  for (const to of hrefs(MAIN)) {
    if (to.startsWith('#')) assert.ok(MAIN.includes(`id="${to.slice(1)}"`), `${to} is on the page`);
    else assert.ok(served(to), `${to} is a page the app serves`);
  }
});

test('no count, date or price is typed, and the firm is a venture firm', () => {
  const words = text(MAIN).replace(home.HOME_DEMO.who, '').replace(/[123] (Live|Coming soon)|[123](?= )/g, '');
  assert.doesNotMatch(words, /\d/, 'the only figures drawn before a read are the step numbers and the fictional interview');
  assert.doesNotMatch(words, /[$€£]|per month|venture studio/i);
  assert.match(words, /Axal VC is a Geneva-based venture firm investing at pre-seed\./);
  assert.doesNotMatch(codeOnly(read('pages/LandingPage.jsx')), /\b(19|20)\d\d\b/);
});

test('the newsletter block is the page\'s last section, inside main', () => {
  assert.ok(MAIN.indexOf('data-testid="nl-block"') > MAIN.indexOf('id="ax-close-h"'));
  assert.equal(PAGE.split('data-testid="nl-block"').length - 1, 1);
});
