/** D8770-p6 (#8770): the editor draws a template's kept palette and faces; every other theme draws as it did. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cardColours, THEME_COLOURS } from '../src/pages/raise/pitch/editorModel.js';
import { faceTheme, fontsHref, keptFace } from '../src/pages/raise/pitch/deckFace.js';
import { BlockView } from '../src/pages/raise/pitch/BlockGrid.jsx';

const colours = { ground: '#121212', surface: '#1f1f1f', ink: '#f4f2ee', muted: '#b3afa8', hairline: '#363636', accent: '#e8ff5a', accent_ink: '#121212' };
const theme = { kind: 'neutral_dark', background: null, colours, chart: ['#e8ff5a', '#8fd19e'], fonts: { display: 'Syne', body: 'Inter' } };
const kit = { palette: { bg: '#fefefe', ink: '#010101', accent: '#ff0000', secondary: '#777777' } };

test('a kept palette is what the card is drawn in, whatever the kit or the kind says', () => {
  for (const kind of ['neutral_dark', 'neutral_light', 'brand']) {
    const c = cardColours({ ...theme, kind }, kit);
    assert.deepEqual([c.bg, c.ink, c.accent, c.accent_ink, c.muted, c.surface, c.hairline], ['#121212', '#f4f2ee', '#e8ff5a', '#121212', '#b3afa8', '#1f1f1f', '#363636'], kind);
    assert.deepEqual(c.chart, theme.chart); assert.match(c.display, /^"Syne", /); assert.match(c.body, /^"Inter", /);
  }
});

test('without a whole palette nothing changes: the kit, the named themes and the neutral ones read as before', () => {
  assert.deepEqual(cardColours({ kind: 'brand', fonts: theme.fonts }, kit), { bg: '#fefefe', ink: '#010101', accent: '#ff0000', muted: '#777777' });
  assert.deepEqual(cardColours(null, null), { bg: '#ffffff', ink: '#0f2a3d', accent: '#6d28d9', muted: '#6b7280' });
  assert.deepEqual(cardColours({ kind: 'sand' }, kit), { ...THEME_COLOURS.sand });
  for (const k of ['ground', 'surface', 'ink', 'muted', 'hairline', 'accent']) assert.equal(keptFace({ ...theme, colours: { ...colours, [k]: 'red' } }), null, k);
  assert.equal(faceTheme({ kind: 'brand', fonts: theme.fonts }), null, 'no face is fetched for a deck that draws none');
  assert.match(fontsHref(faceTheme(theme)), /family=Syne:.*family=Inter:/);
});

test('words on a button take the accent\'s own ink, white when the theme names none', () => {
  for (const block of [{ id: 'b', kind: 'button', label: 'Go' }, { id: 'l', kind: 'link', label: 'Go' }]) {
    const html = (c) => renderToStaticMarkup(React.createElement(BlockView, { block, colours: c }));
    assert.match(html(cardColours(theme, null)), /background:#e8ff5a;color:#121212/, block.kind);
    assert.match(html(cardColours(null, null)), /background:#6d28d9;color:#ffffff/, block.kind);
  }
});
