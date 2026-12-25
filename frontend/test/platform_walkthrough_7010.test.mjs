/**
 * #7010 (D7010) — `/platform`, `/intelligence` and `/demo` built to boards
 * SITE-01 to SITE-08 of the Public Site Platform canvas (D6980).
 *
 * This pins the issue's acceptance:
 *   - `/platform` opens on two examples, each labelled Demonstration with its
 *     three panels, and each link they show is one the code makes;
 *   - no tool card is a link; each says Members only; the module count is
 *     printed once and the scoring count is `DIMENSIONS.length`;
 *   - the Eadwyn example comes before Research and the model list, each line of
 *     its summary sits beside the note it comes from, and the AI task it shows
 *     exists;
 *   - `/demo` says a time is being requested, with three distinct subjects, and
 *     the form takes the calendar's place when it does not load.
 * The form's Sending, Sent and Failed states are driven in a browser by
 * `frontend/tests/visual/platform_walkthrough_7010.spec.mjs`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/platform_walkthrough_7010.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';

const { default: PlatformPage } = await import('../src/pages/site/PlatformPage.jsx');
const { default: IntelligencePage } = await import('../src/pages/site/IntelligencePage.jsx');
const { default: DemoPage, Calendar, SUBJECTS, failureReason } = await import('../src/pages/DemoPage.jsx');
const { DEMONSTRATION_LABEL } = await import('../src/pages/site/Demonstration.jsx');
const { FUNDS_EXAMPLE, PLATFORM_LAYERS } = await import('../src/lib/siteFirm.js');
const { EADWYN_EXAMPLE } = await import('../src/lib/siteIntelligence.js');
const { PLATFORM_MODULE_COUNT } = await import('../src/lib/siteModules.js');
const { DIMENSIONS } = await import('../src/lib/scoringViewModel.js');

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const render = (Page, path, props) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [path] }, h(Page, props)));
const main = (html) => /<main[\s\S]*<\/main>/.exec(html)[0];
const words = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, '\'').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const count = (s, needle) => s.split(needle).length - 1;
const section = (html, id) => new RegExp(`<section id="${id}"[\\s\\S]*?</section>`).exec(html)[0];

const PLATFORM = main(render(PlatformPage, '/platform'));
const EADWYN = main(render(IntelligencePage, '/intelligence'));
const DEMO = main(render(DemoPage, '/demo'));

/* ---------------------------------------------------------------- /platform */

test('two examples come before the tools, each labelled Demonstration with its three panels', () => {
  const order = ['id="fx-quote"', 'id="fx-funds"', 'id="fx-tools-h"'].map((s) => PLATFORM.indexOf(s));
  assert.ok(order.every((n) => n > 0) && order[0] < order[1] && order[1] < order[2], String(order));
  assert.match(DEMONSTRATION_LABEL, /^Demonstration · fictional/);
  for (const [id, first] of [['fx-quote', 'What the customer said'], ['fx-funds', 'What the founder entered']]) {
    const s = section(PLATFORM, id);
    assert.equal(count(s, DEMONSTRATION_LABEL), 1, id);
    assert.deepEqual([...s.matchAll(/<h3[^>]*>([^<]+)</g)].map((m) => m[1]), [first, 'The slide built from it', 'What this example does not show'], id);
  }
  assert.doesNotMatch(words(PLATFORM + EADWYN + DEMO), /[[\]]/, 'no canvas placeholder ships');
});

test('each example shows a link the deck makes', () => {
  const deck = read('cloudflare-worker/src/services/decks/spinoutDeckData.ts');
  assert.match(deck, /const quote0 = \(src\.validation\?\.quotes \|\| \[\]\)\[0\];/, 'the Problem slide takes a discovery quote');
  assert.match(deck, /quoteAttr = \[quote0\.name, quote0\.role\]/, 'and names its source by name and role');
  assert.match(deck, /funds = useOfFunds\.slice\(0, 5\)/, 'the Ask slide takes the founder\'s own allocation');
  assert.equal(FUNDS_EXAMPLE.split.reduce((n, p) => n + p.v, 0), 100);
});

test('no tool card is a link, and each says Members only', () => {
  const tools = PLATFORM_LAYERS.flatMap((g) => g.mods);
  const block = PLATFORM.slice(PLATFORM.indexOf('id="fx-tools-h"'), PLATFORM.indexOf('id="fx-end-h"'));
  const cards = block.match(/<article[\s\S]*?<\/article>/g);
  assert.equal(cards.length, tools.length);
  assert.equal(tools.length, 12);
  assert.doesNotMatch(block, /<a\b|<button\b|href=/, 'nothing in the tool list navigates');
  for (const t of tools) assert.ok(!PLATFORM.includes(t.to), `${t.to} is guarded and not linked`);
  cards.forEach((c, i) => {
    assert.match(words(c), /Members only · sign in to open/);
    const tip = /aria-describedby="([^"]+)"/.exec(c)[1];
    assert.ok(c.includes(`id="${tip}" role="tooltip"`), `${tools[i].t}: the tooltip is the card's description`);
    assert.match(c, /tabindex="0"/);
  });
  for (const t of tools.filter((x) => x.img)) assert.ok(existsSync(resolve(process.cwd(), `frontend/public/site/tool-${t.img}.webp`)), t.img);
});

test('the counts are read from the code, and the module count is printed once', () => {
  const page = words(PLATFORM);
  assert.ok(page.includes(`Venture scoring · ${DIMENSIONS.length} dimensions`));
  assert.equal(count(page, `${PLATFORM_MODULE_COUNT} modules`), 1);
  assert.equal(count(page, 'modules'), 1);
  assert.doesNotMatch(read('frontend/src/lib/siteFirm.js'), /'Venture scoring · \d/, 'never typed');
  assert.doesNotMatch(read('frontend/src/pages/site/PlatformPage.jsx'), /\d+ modules/, 'never typed');
});

/* ------------------------------------------------------------ /intelligence */

test('the Eadwyn example comes first, then Research, then the model list', () => {
  const order = ['id="ei-example"', 'id="ei-research"', 'id="ei-models"'].map((s) => EADWYN.indexOf(s));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], String(order));
  const s = section(EADWYN, 'ei-example');
  assert.equal(count(s, DEMONSTRATION_LABEL), 1);
  assert.equal(count(s, '<h3'), 3);
});

test('each summary line sits beside its note, and Eadwyn is credited with a task the router has', () => {
  assert.equal(EADWYN_EXAMPLE.lines.length, 3);
  for (const l of EADWYN_EXAMPLE.lines) assert.ok(l.note && l.line, 'a line with no note is not drawn');
  const s = words(section(EADWYN, 'ei-example'));
  for (const l of EADWYN_EXAMPLE.lines) assert.ok(s.includes(l.note) && s.includes(l.line));
  assert.doesNotMatch(s, /hours a day|has not tried|Discard/, 'the lines no note says, and the control the owner dropped');
  assert.match(read('cloudflare-worker/src/services/aiRouter.ts'), /^ {2}summarise_interview: \{/m);
  const service = read('cloudflare-worker/src/services/interviewStructuring.ts');
  assert.match(service, /task: 'summarise_interview'/);
  assert.match(service, /mode === 'thread' \? THREAD_SUMMARY_PROMPT/, 'it reads written notes, as the example shows');
});

test('Eadwyn\'s copy never says advisor, advice or recommendation', () => {
  assert.doesNotMatch(words(EADWYN), /advis|advice|recommend/i);
});

/* -------------------------------------------------------------------- /demo */

test('/demo says a time is being requested, with three distinct subjects', () => {
  const page = words(DEMO);
  assert.match(DEMO, /<h1[^>]*>Request a walkthrough\.<\/h1>/);
  assert.match(DEMO, /<button type="submit"[^>]*>Request a time →<\/button>/);
  assert.doesNotMatch(page, /see it live|book a|demo\b/i);
  assert.equal(new Set(SUBJECTS.map((s) => s.label)).size, 3);
  assert.equal(new Set(SUBJECTS.map((s) => s.desc)).size, 3);
  assert.deepEqual([...DEMO.matchAll(/name="subject"[^>]*value="([^"]+)"/g)].map((m) => m[1]), ['product', 'investor', 'partnership']);
  const worker = read('cloudflare-worker/src/routes/public.ts');
  assert.ok(worker.includes("!['product', 'investor', 'partnership'].includes(topic)"), 'the subjects the Worker accepts');
});

test('?topic= picks the subject, and an unknown one is the product walkthrough', () => {
  const picked = (path) => /<input[^>]*checked=""[^>]*value="([^"]+)"|<input[^>]*value="([^"]+)"[^>]*checked=""/.exec(render(DemoPage, path)).slice(1).find(Boolean);
  assert.equal(picked('/demo?topic=investor'), 'investor');
  assert.equal(picked('/demo?topic=partnership'), 'partnership');
  assert.equal(picked('/demo?topic=nope'), 'product');
});

test('a failure gives the reason that is true', () => {
  assert.equal(failureReason(new TypeError('Failed to fetch')), 'We could not reach our server.');
  assert.equal(failureReason({ status: 400, message: 'valid email required' }), 'Valid email required.');
  assert.equal(failureReason({ status: 429, message: 'x' }), 'Too many requests were sent. Try again in a minute.');
  assert.equal(failureReason({ status: 500, message: 'D1_ERROR: x' }), 'Our server could not record it.');
});

test('the calendar offers a booking, and gives way to the form when it does not load', async (t) => {
  const html = main(render(DemoPage, '/demo', { calendarUrl: 'https://calendar.example/axal' }));
  assert.match(html, /<h1[^>]*>Book a walkthrough\.<\/h1>/);
  assert.match(html, /<iframe[^>]*src="https:\/\/calendar\.example\/axal\?/);
  assert.doesNotMatch(html, /<form/);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = async (load) => {
    const restore = installDocument();
    const box = document.createElement('div');
    const root = createRoot(box);
    let lost = 0;
    try {
      await act(async () => root.render(h(Calendar, { url: 'https://calendar.example/axal', topic: 'product', onLost: () => { lost += 1; }, waitMs: 1000 })));
      const frame = box.childNodes[0].childNodes[0];
      if (load) frame[Object.keys(frame).find((k) => k.startsWith('__reactProps'))].onLoad();
      t.mock.timers.tick(1001);
      await act(async () => root.unmount());
    } finally { restore(); }
    return lost;
  };
  assert.equal(await run(false), 1, 'nothing loaded in time');
  assert.equal(await run(true), 0, 'a calendar that loaded stays');
});
