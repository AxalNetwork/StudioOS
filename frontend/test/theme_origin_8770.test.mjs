// D8770-p5 (#8770, Q5 = A, board PTP06): the Theme sheet names the template a version's theme came from.
// The Worker side (written on Keep, dropped by another theme, kept from outside readers) is
// cloudflare-worker/test/theme_on_keep_8770.test.ts.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/theme_origin_8770.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { THEME_LABELS, themeOriginLines } from '../src/pages/raise/pitch/editorModel.js';
import { keepSettings, withConfidential } from '../src/pages/raise/pitch/complianceModel.js';
import { withLanguage } from '../src/pages/raise/pitch/deckLanguage.js';
import { ThemeSheet } from '../src/pages/raise/pitch/DeckSheets.jsx';

const year = new Date().getFullYear(); // clock-ok: relative
const origin = { template_uid: 'tpl_hq_kitchen_table', name: 'Kitchen Table', kept_at: `${year}-06-15T12:00:00.000Z` };
const theme = { kind: 'neutral_light', background: null, origin };
const model = { themes: Object.keys(THEME_LABELS), audiences: [] };
const sheet = (t, extra = {}) => renderToStaticMarkup(React.createElement(ThemeSheet, {
  model, theme: t, audience: null, kit: { status: 'ok', data: { kit: null } }, readOnly: false,
  onTheme() {}, onAudience() {}, onApplyAll() {}, onClose() {}, ...extra }));
const checked = (html) => [...html.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]).filter((i) => /checked=""/.test(i)).map((i) => /data-testid="([^"]+)"/.exec(i)[1]);

test('the lines name the template, its colours and the day; no origin or a broken one gives none', () => {
  assert.deepEqual(themeOriginLines(theme), { label: 'Kitchen Table · Neutral light', from: 'From the template you used on 15 Jun.' });
  assert.match(themeOriginLines({ ...theme, origin: { ...origin, kept_at: '2020-06-15T12:00:00.000Z' } }).from, /15 Jun 2020/);
  assert.equal(themeOriginLines({ ...theme, kind: 'brand' }).label, 'Kitchen Table · your brand colours');
  for (const t of [null, { kind: 'sand' }, { ...theme, origin: {} }, { ...theme, origin: { ...origin, kept_at: 'x' } }]) assert.equal(themeOriginLines(t), null);
});

test('the sheet draws it as the one theme in use, so choosing its own colours is a real choice', () => {
  const html = sheet(theme);
  assert.deepEqual(checked(html), ['pitch-theme-template']);
  assert.match(html, /Kitchen Table · Neutral light/);
  assert.match(html, /From the template you used on 15 Jun\./);
  const plain = sheet({ kind: 'neutral_light', background: null });
  assert.deepEqual(checked(plain), ['pitch-theme-neutral_light']);
  assert.doesNotMatch(plain, /From the template/);
});

test('a setting keeps where the theme came from; another theme drops it', () => {
  assert.deepEqual(withConfidential(theme, false).origin, origin);
  assert.deepEqual(withLanguage(theme, 'ar').origin, origin);
  assert.equal('origin' in keepSettings({ kind: 'sand', background: null }, { ...theme, lang: 'fr' }), false);
});
