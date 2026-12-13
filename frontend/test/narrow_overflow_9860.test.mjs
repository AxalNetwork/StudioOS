/**
 * D9860 (#9860): at 390px, /status and /admin/kyc/audit are no wider than the
 * screen. The 90-day strip is 269px of 2px cells a pixel apart below 640px and
 * scrolls inside its own named, focusable box when a screen is narrower still;
 * the KYC chart's screen-reader table is hidden by a wrapper, because a table
 * lays out at its content's width whatever `sr-only` sets on the table itself.
 * The Programs and Trust tab rows already scroll inside their own rails.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/narrow_overflow_9860.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HistoryStrip } from '../src/pages/StatusPage.jsx';
import { TwoColumns } from '../src/pages/admin/kyc/KycParts.jsx';

const h = React.createElement;
const days = Array.from({ length: 90 }, (_, i) => ({ day: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}`, status: 'no_incident' }));
const classesOf = (html, pattern) => (html.match(pattern) || [])[1]?.split(/\s+/) || [];

test('the 90-day strip fits a 390px phone and scrolls inside its own named box below that', () => {
  const html = renderToStaticMarkup(h(HistoryStrip, { cells: days, service: 'API and database' }));
  const box = html.match(/^<div ([^>]*)>/)[1];
  assert.match(box, /role="region"/);
  assert.match(box, /tabindex="0"/);
  assert.match(box, /aria-label="API and database: 90-day incident history"/);
  const boxClasses = classesOf(html, /^<div class="([^"]*)"/);
  for (const c of ['min-w-0', 'max-w-full', 'overflow-x-auto']) assert.ok(boxClasses.includes(c), `the box has ${c}`);
  const strip = classesOf(html, /<div class="([^"]*)" aria-label="90-day incident history" role="img"/);
  assert.ok(strip.includes('gap-px') && strip.includes('sm:gap-[2px]'), 'cells sit a pixel apart below 640px');
  const cells = [...html.matchAll(/<span data-day="[^"]*" title="[^"]*" class="([^"]*)"/g)].map((m) => m[1].split(/\s+/));
  assert.equal(cells.length, 90);
  for (const cell of cells) assert.ok(cell.includes('w-[2px]') && cell.includes('sm:w-[3px]'), 'each cell is 2px wide below 640px');
  // 90 cells of 2px and 89 gaps of 1px: the strip a 390px phone draws.
  assert.ok(90 * 2 + 89 * 1 <= 390 - 2 * 16 - 2 * 16 - 2, 'the narrow strip fits inside the page and card padding at 390px');
});

test('the strip without a service name keeps the plain label', () => {
  const html = renderToStaticMarkup(h(HistoryStrip, { cells: days }));
  assert.match(html, /^<div [^>]*aria-label="90-day incident history"/);
});

test('the KYC chart hides its screen-reader table with a wrapper, not on the table', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ key: `d${i}`, label: `Nov ${i + 1}`, looks: i % 4, decisions: i % 3 }));
  const html = renderToStaticMarkup(h(TwoColumns, { rows, testId: 'kyc-audit-chart-bars',
    a: { key: 'looks', word: 'looks', legend: 'Looks: lists, cases, values and documents opened', cls: 'bg-violet-600' },
    b: { key: 'decisions', word: 'decisions', legend: 'Decisions', cls: 'bg-sky-400' } }));
  assert.match(html, /<div class="sr-only" data-testid="kyc-audit-chart-bars-table"><table>/);
  assert.doesNotMatch(html, /<table[^>]*class=/, 'no class on the table itself');
  // Every value is still read out.
  assert.equal((html.match(/<tr>/g) || []).length, 31);
  assert.match(html, /<td>Nov 30<\/td><td>1<\/td><td>2<\/td>/);
});
