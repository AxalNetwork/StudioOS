/** D8770-p7 (#8770): Present and the print page draw a template's kept palette and faces, and the plain face without one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PresentCard } from '../src/pages/raise/pitch/PitchPresent.jsx';
import { StudioPrintCard } from '../src/pages/raise/pitch/PrintExtras.jsx';
import { cardOf } from '../src/pages/raise/pitch/presentExportModel.js';

const theme = { kind: 'neutral_dark', background: null, colours: { ground: '#121212', surface: '#1f1f1f', ink: '#f4f2ee', muted: '#b3afa8', hairline: '#363636', accent: '#e8ff5a', accent_ink: '#101010' }, fonts: { display: 'Syne', body: 'Archivo' } };
const grid = { c1: 1, c2: 6, r1: 1, r2: 2 };
const laid = { title: 'One', blocks: [{ id: 'h', kind: 'text', style: 'heading', text: 'Heading', grid }, { id: 'm', kind: 'metric', label: 'Pilots', value: '3', grid }], decor: [{ id: 'd', kind: 'shape', ref: 'circle', tone: 'accent', grid }] };
const fielded = { title: 'Two', fields: [{ key: 's', kind: 'subtitle', value: 'Sub' }, { key: 'g', kind: 'metric_grid', value: [{ label: 'Pilots', value: '3' }] }] };
const chrome = { confidential: true, lines: ['A footnote'] };
const html = (el) => renderToStaticMarkup(el).replace(/&quot;/g, '"');
const present = (s, t) => html(React.createElement(PresentCard, { card: cardOf(s, 0), sources: true, theme: t, chrome }));
const print = (s, t) => html(React.createElement(StudioPrintCard, { slide: s, index: 0, theme: t, chrome }));
const PLAIN = ['#fbfaf7', '#0f2a3d', '#6d28d9', '#64748b', '#e5e7eb', 'Outfit'];

test('a kept template is drawn in its own ground, ink, muted, accent and faces, on both faces of a card', () => {
  for (const [name, draw] of [['present', present], ['print', print]]) for (const s of [laid, fielded]) {
    const out = draw(s, theme), at = `${name} ${s.title}`;
    assert.match(out, /background:#121212;color:#f4f2ee/, at); assert.match(out, /font-family:"Archivo"/, at); assert.match(out, /font-family:"Syne"/, at);
    assert.match(out, /pointer-events:none;color:#b3afa8/, `${at}: the footnote reads on the ground`);
    for (const v of PLAIN) assert.ok(!out.includes(v), `${at} still draws ${v}`);
  }
  assert.match(present(fielded, theme), /color:#e8ff5a/); assert.match(print(fielded, theme), /color:#e8ff5a/);
  assert.match(present(fielded, theme), /border-color:#363636/); assert.match(print(fielded, theme), /border:2px solid #363636/);
  assert.match(print(laid, theme), /background:#e8ff5a;border-radius:50%/, 'decor takes the palette\'s tone');
});

test('any other theme draws the plain face, whatever it names', () => {
  for (const draw of [present, print]) for (const s of [laid, fielded]) {
    const plain = draw(s, null);
    assert.match(plain, /background:#fbfaf7;color:#0f2a3d/); assert.match(plain, /font-family:Outfit, sans-serif/); assert.match(plain, /pointer-events:none;color:#64748b/);
    for (const t of [{ kind: 'brand' }, { kind: 'brand', fonts: theme.fonts }, { ...theme, colours: { ground: '#121212' } }]) assert.equal(draw(s, t), plain);
  }
  assert.match(print(laid, null), /background:#6d28d9;border-radius:50%/); assert.match(print(fielded, null), /border:2px solid #e5e7eb/);
});
