/**
 * D9789 (#9789, canvas D4839-p2 PS-18 to PS-22) — the Buttons panel on Share & analytics. Invented cards and counts;
 * the reads are handed in, so nothing leaves the test.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_buttons_panel_9789.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { renderedText } from './_renderedText.mjs';
import { codeOnly } from './_codeOnly.mjs';

const m = await import('../src/pages/raise/pitch/buttonsPanelModel.js');
const { ButtonsPanelView } = await import('../src/pages/raise/pitch/ButtonsPanel.jsx');
const src = (p) => codeOnly(readFileSync(resolve(process.cwd(), p), 'utf8'));

const SLIDES = [
  { uid: 'c-intro', title: '[Intro]', blocks: [{ id: 'h1', kind: 'text', text: 'x' }] },
  { uid: 'c-product', title: '[Product]', blocks: [{ id: 'b1', kind: 'button', label: '[See the pilot results]' }] },
  { uid: 'c-ask', title: '[The ask]', blocks: [{ id: 'b2', kind: 'button', label: '[Book a call]' }] },
];
const ok = (data) => ({ status: 'ok', data });
const deck = (slides = SLIDES) => ok({ id: 7, slides });
const clicks = (buttons) => ok({ available: true, value: { buttons } });
const view = (props) => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(ButtonsPanelView, { version: 7, projectId: 3, ...props })));
  return { html, text: renderedText(html) };
};

test('each button of the version is named with its card, sorted by presses', () => {
  const rows = m.buttonRows(SLIDES, { buttons: [
    { card_uid: 'c-ask', block_id: 'b2', clicks: 7, viewers: 6 }, { card_uid: 'c-product', block_id: 'b1', clicks: 4, viewers: 4 },
  ] });
  assert.deepEqual(rows.map((r) => [r.label, r.card, r.presses, r.visits, r.gone]), [
    ['[Book a call]', 'Card 3 · [The ask]', 7, 6, false],
    ['[See the pilot results]', 'Card 2 · [Product]', 4, 4, false],
  ]);
  const { text } = view({ clicks: clicks([{ card_uid: 'c-ask', block_id: 'b2', clicks: 7, viewers: 6 }]), deck: deck() });
  assert.match(text, /Button presses/);
  assert.match(text, /v7 · all links · since first shared/);
  assert.match(text, /\[Book a call\]/);
  assert.match(text, /Visits that pressed it/);
  assert.match(text, /Sorted by presses\. A press counts once per visit per button\./);
});

test('presses above visits are drawn as they are, never clamped', () => {
  const rows = m.buttonRows(SLIDES, { buttons: [{ card_uid: 'c-ask', block_id: 'b2', clicks: 9, viewers: 2 }] });
  assert.equal(rows[0].presses, 9);
  assert.equal(rows[0].visits, 2);
  const { html } = view({ clicks: clicks([{ card_uid: 'c-ask', block_id: 'b2', clicks: 9, viewers: 2 }]), deck: deck() });
  assert.match(html, /data-testid="buttons-presses">9</);
  assert.match(html, /data-testid="buttons-visits">2</);
});

test('a deleted button keeps its row and its count; its card is named while the card remains', () => {
  const rows = m.buttonRows(SLIDES, { buttons: [
    { card_uid: 'c-gone', block_id: 'b9', clicks: 2, viewers: 2 }, { card_uid: 'c-intro', block_id: 'b8', clicks: 1, viewers: 1 },
  ] });
  const gone = rows.filter((r) => r.gone);
  assert.equal(gone.length, 2);
  assert.deepEqual(gone.map((r) => [r.card, r.presses]), [[null, 2], ['Card 1 · [Intro]', 1]]);
  assert.equal(m.panelState(clicks([{ card_uid: 'c-gone', block_id: 'b9', clicks: 2, viewers: 2 }]), deck([])), 'rows',
    'a version with no buttons still shows a deleted button\'s presses');
  const { text } = view({ clicks: clicks([{ card_uid: 'c-gone', block_id: 'b9', clicks: 2, viewers: 2 }]), deck: deck() });
  assert.match(text, /A button no longer in this version/);
  assert.match(text, /Card not recorded/);
});

test('a measured zero draws zeros under a line saying so, apart from No buttons and Unavailable', () => {
  const zero = view({ clicks: clicks([]), deck: deck() });
  assert.match(zero.html, /data-state="zero"/);
  assert.match(zero.text, /2 buttons in this version, no presses yet\./);
  assert.match(zero.text, /Measured: v7 has 2 buttons/);
  assert.equal((zero.html.match(/data-testid="buttons-presses">0</g) || []).length, 2);

  const none = view({ clicks: clicks([]), deck: deck([SLIDES[0]]) });
  assert.match(none.html, /data-state="no-buttons"/);
  assert.match(none.text, /No buttons in this version/);
  assert.match(none.text, /Open the editor/);
  assert.match(none.html, /href="\/raise\/pitch\/edit\?project_id=3"/);
  assert.doesNotMatch(none.html, /buttons-presses/, 'no row and no 0');

  const failed = view({ clicks: ok({ available: false, unreadable: true, reason: 'x' }), deck: deck() });
  assert.match(failed.html, /data-state="clicks-unreadable"/);
  assert.match(failed.text, /Button clicks could not be read\./);
  assert.match(failed.text, /Not zero: the read failed\. The rest of analytics stays\./);
  assert.match(failed.text, /Try again/);
  assert.doesNotMatch(failed.html, /buttons-presses|buttons-zero/);
});

test('a failed read of the cards is Unavailable too, and every state is told apart', () => {
  assert.equal(m.panelState({ status: 'error' }, deck()), 'clicks-unreadable');
  assert.equal(m.panelState(clicks([]), { status: 'error' }), 'cards-unreadable');
  assert.equal(m.panelState({ status: 'loading' }, deck()), 'loading');
  assert.equal(m.panelState(clicks([]), { status: 'loading' }), 'loading');
  assert.equal(m.panelState(clicks([]), { status: 'idle' }), 'loading');
  const cards = view({ clicks: clicks([]), deck: { status: 'error' } });
  assert.match(cards.text, /This version’s cards could not be read\./);
  const loading = view({ clicks: { status: 'loading' }, deck: deck() });
  assert.match(loading.text, /Reading button presses…/);
  assert.doesNotMatch(loading.html, /buttons-presses/);
});

test('a phone reads cards, not a table; per investor and per period are said to be not available yet', () => {
  const { html, text } = view({ clicks: clicks([{ card_uid: 'c-ask', block_id: 'b2', clicks: 7, viewers: 6 }]), deck: deck() });
  assert.match(html, /<table class="hidden [^"]*sm:table" data-testid="buttons-table"/);
  assert.match(html, /<ul class="[^"]*sm:hidden" data-testid="buttons-cards"/);
  assert.match(text, /By investor and by period: not available yet\./);
});

test('the studio mounts the panel under the share board, and the panel reads through the adapter', () => {
  assert.match(src('frontend/src/pages/raise/pitch/PitchStudio.jsx'), /<ButtonsPanel deckId=\{current\.id\} deck=\{reads\.deck\}/);
  const panel = src('frontend/src/pages/raise/pitch/ButtonsPanel.jsx');
  assert.match(panel, /buttonClicks\(deckId\)/);
  assert.doesNotMatch(panel, /fetch\(/);
});

test('a full answer (the route lists at most 200 buttons) leaves an unlisted button Not recorded, never 0', () => {
  assert.equal(m.CLICKS_CAP, 200);
  assert.match(readFileSync(resolve(process.cwd(), 'cloudflare-worker/src/routes/deck_media.ts'), 'utf8'), /GROUP BY ref_id ORDER BY clicks DESC LIMIT 200/,
    'the cap mirrors the route');
  const full = Array.from({ length: 200 }, (_, i) => ({ card_uid: 'c-old', block_id: `gone${i}`, clicks: 300 - i, viewers: 1 }));
  full[0] = { card_uid: 'c-ask', block_id: 'b2', clicks: 400, viewers: 3 };
  const rows = m.buttonRows(SLIDES, { buttons: full });
  const product = rows.find((r) => r.key === 'c-product:b1');
  assert.deepEqual([product.presses, product.visits], [null, null]);
  assert.equal(rows[0].key, 'c-ask:b2');
  assert.equal(rows.at(-1).key, 'c-product:b1', 'Not recorded sorts after every count');
  const v = view({ clicks: clicks(full), deck: deck() });
  assert.match(v.html, /data-state="rows"/);
  assert.match(v.html, /data-testid="buttons-presses"[^>]*>Not recorded</);
  // One short of the cap: the answer is complete, so an unlisted button is a measured 0.
  const short = m.buttonRows(SLIDES, { buttons: full.slice(0, 199) });
  assert.equal(short.find((r) => r.key === 'c-product:b1').presses, 0);
});
