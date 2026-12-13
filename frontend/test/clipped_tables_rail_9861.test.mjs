/**
 * D9861 (#9861): at 1440 nothing on /admin/platform/allowances or in the Eadwyn
 * rail's "On this page" list is cut off. The plans and the catalogue share the
 * wide column, one above the other; the plans' Daily and Monthly columns are
 * narrower so Source has the room, and a longer Source wraps in its pill. In the
 * rail an option's words sit on one line with its model under them, wrapping.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/clipped_tables_rail_9861.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlansCard } from '../src/pages/hq/PlatformAllowancesPage.jsx';

const h = React.createElement;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const page = read('../src/pages/hq/PlatformAllowancesPage.jsx');
const css = read('../src/ui/workerRail.css');
const rule = (selector) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `${selector} has a rule`);
  return css.slice(at, css.indexOf('}', at));
};

test('the plans and the catalogue are stacked in the wide column, not side by side', () => {
  const column = page.match(/<div className="([^"]*)" data-testid="hq-allowances-plans-column">\s*<PlansCard[^\n]*\n\s*<CatalogueCard caps=\{caps\} \/>\s*<\/div>/);
  assert.ok(column, 'PlansCard then CatalogueCard inside one column');
  for (const c of ['flex', 'min-w-0', 'flex-col']) assert.ok(column[1].split(' ').includes(c), `the column has ${c}`);
});

test('a long Source wraps inside its pill, and Daily and Monthly leave it the room', () => {
  const caps = { status: 'ready', data: { plans: [{ licence_key: 'founder_free', source: 'computed', editable: false }] } };
  const html = renderToStaticMarkup(h(PlansCard, { caps, editing: null, onEdit() {} }));
  const tag = html.match(/<span[^>]*data-testid="hq-allowance-source"[^>]*>/)?.[0];
  const pill = tag?.match(/class="([^"]*)"/);
  assert.ok(pill, 'the Source pill is drawn');
  const classes = pill[1].split(/\s+/);
  for (const c of ['max-w-full', '!whitespace-normal', '!rounded-lg']) assert.ok(classes.includes(c), `the pill has ${c}`);
  const grids = [...html.matchAll(/class="grid (grid-cols-\[[^\]]*\])/g)].map((m) => m[1]);
  assert.equal(grids.length, 2, 'the heading and the one row');
  for (const g of grids) assert.equal(g, 'grid-cols-[minmax(0,1.4fr)_64px_76px_minmax(0,1.8fr)_44px]');
});

test('a rail option puts its model under its words, and both wrap inside the rail', () => {
  const option = rule('.fwr-option');
  assert.match(option, /flex-direction: column/);
  assert.match(option, /min-width: 0/);
  const model = rule('.fwr-option-model');
  assert.doesNotMatch(model, /nowrap/, 'the model name is not kept on one line');
  assert.match(model, /overflow-wrap: anywhere/);
  assert.match(model, /max-width: 100%/);
  assert.match(rule('.fwr-option-label'), /overflow-wrap: anywhere/);
});
