/**
 * D5918 part 2 (#5918, Deals v2 board DE18): the shared Eadwyn rail on the Deals pages. Its foot says Eadwyn never
 * makes the investment decision; no model or price shows outside the settings sheet; and a task DE18 draws is offered
 * only once something runs it (the ones left out are named in D5918-p2.md).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deals_rail_tasks_5918.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import InvestorDealsRoutes, { DEALS_TRUST } from '../src/workspaces/investor/InvestorDealsRoutes.jsx';
import { INVESTOR_RAIL_OPTIONS } from '../src/lib/railOptions/investor.js';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const canvas = read('design/incoming/Deals v2 Page.dc.html');
const drawn = [...canvas.match(/const PROMPTS = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

for (const path of ['/deals', '/deals/compare', '/deals/rooms', '/deals/screening', '/deals/commit', '/deals/closing']) {
  test(`${path}: one shared rail, DE18's foot line, and no model or price in it`, () => {
    const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: [path] }, h(InvestorDealsRoutes)));
    assert.equal(html.match(/data-testid="worker-rail"/g)?.length, 1, 'the shared rail, once');
    const rail = html.slice(html.indexOf('data-testid="worker-rail"'));
    assert.ok(rail.includes(DEALS_TRUST));
    assert.doesNotMatch(rail, /llama|mistral|glm-|gpt-oss|All models|Add tokens/i);
  });
}

test('the foot line is the canvas’s own sentence', () => {
  assert.ok(canvas.includes(DEALS_TRUST));
});

test('DE18’s five tasks: none is offered by the Deals rail, and each is named as left out', () => {
  assert.equal(drawn.length, 5);
  const offered = INVESTOR_RAIL_OPTIONS.filter((o) => o.page.startsWith('Investor · Deals')).map((o) => o.label);
  const part = read('documentation/architecture/decisions/D5918-p2.md');
  for (const task of drawn) {
    assert.ok(!offered.includes(task), `${task} now runs on Deals: take it off D5918-p2.md's list and this test`);
    assert.ok(part.includes(`**${task}**`), `D5918-p2.md names ${task}`);
  }
  assert.match(read('documentation/architecture/decisions/D4815.md'), /D5918-p2\.md/);
});
