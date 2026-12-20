/**
 * D9862 (#9862): text in the listed dark views reads at least 4.5:1. The admin
 * phone back link and the Founder badge get a light violet in dark mode; the
 * Build, Grow and Network page sheets give their crumbs, small uppercase labels
 * and muted notes a dark colour; the Network cards stay light in dark mode, so
 * their muted text is darker on them.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/dark_contrast_9862.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const sheet = (name) => read(`../src/pages/founder/${name}.css`).replace(/\/\*[\s\S]*?\*\//g, '');

function luminance(hex) {
  const v = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}
const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/** The colour the last rule naming `selector` (exactly, in its list) gives it. */
function colourOf(css, selector) {
  let found = null;
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = sel.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    const colour = body.match(/(?:^|;)\s*color:\s*(#[0-9a-f]{6})/i);
    if (colour && list.includes(selector)) found = colour[1];
  }
  return found;
}

function assertReads(css, selectors, backgrounds) {
  for (const selector of selectors) {
    const colour = colourOf(css, selector);
    assert.ok(colour, `${selector} has a colour`);
    for (const bg of backgrounds) {
      const r = ratio(colour, bg);
      assert.ok(r >= 4.5, `${selector} ${colour} on ${bg} reads ${r.toFixed(2)}:1`);
    }
  }
}

test('the admin phone back link has a dark violet', () => {
  const tag = read('../src/ui/AdminPageHeader.jsx').match(/<Link[^>]*data-testid="admin-page-back"/)[0];
  assert.match(tag, /\btext-axal-violet dark:text-violet-300\b/);
});

test('the Founder badge reads on its dark tint', () => {
  assertReads(sheet('founderWorkspace'), ['.dark .founder-product'], ['#241d38']);
});

test('Build Board: crumb, labels and notes read on every dark surface', () => {
  assertReads(sheet('founderBuildBoard'), ['.dark .fb-board-crumb', '.dark .fb-board-crumb a', '.dark .fb-label', '.dark .fb-card-head > span',
    '.dark .fb-stat > span', '.dark .fb-rail-block > span', '.dark .fb-board th', '.dark .fb-stat.is-muted strong', '.dark .fb-unavailable-state',
    '.dark .fb-evidence-row small', '.dark .fb-rail-foot'], ['#201c29', '#25202f', '#2a2631', '#2b2337']);
});

test('Build KPIs: crumb, labels, notes and the coverage month read on every dark surface', () => {
  assertReads(sheet('founderBuildKpi'), ['.dark .fb-kpi-crumb', '.dark .fb-kpi-crumb a', '.dark .fb-kpi-label', '.dark .fb-kpi-card-head>span',
    '.dark .fb-kpi-stat>span', '.dark .fb-kpi-rail-block>span', '.dark .fb-kpi th', '.dark .fb-kpi-stat.is-muted strong', '.dark .fb-kpi-coverage-row strong',
    '.dark .fb-kpi-rail-foot'], ['#201c29', '#25202f', '#2a2631', '#2b2337']);
});

test('Grow Focus: crumb, labels, table heads, notes and the composer link read on every dark surface', () => {
  assertReads(sheet('founderGrowFocus'), ['.dark .fg-focus-crumb', '.dark .fg-focus-crumb a', '.dark .fg-focus-context span', '.dark .fg-focus-stat span',
    '.dark .fg-focus-stat small', '.dark .fg-focus-table-wrap th', '.dark .fg-focus-table-wrap td small', '.dark .fg-focus .a5-head>span', '.dark .fg-focus .a5-link'],
  ['#292530', '#302a37', '#322d39', '#2b2631']);
  assertReads(sheet('founderGrowDesk'), ['.dark .a5-rail-title', '.dark .a5-rail span'], ['#292530']);
});

test('Network: the light cards keep muted text at 4.5:1 or better', () => {
  const intro = sheet('founderNetworkIntroductions');
  const rel = sheet('founderNetworkRelationships');
  assertReads(intro, ['.fn-intro-context span', '.fn-intro-context small'], ['#ffffff', '#fbfafb', '#f5f3f0']);
  assertReads(rel, ['.fn-rel-context span', '.fn-rel-context small', '.fn-rel-stats span', '.fn-rel-stats small', '.fn-rel-card-head>span'],
    ['#ffffff', '#fbfafb', '#f5f3f0']);
});
