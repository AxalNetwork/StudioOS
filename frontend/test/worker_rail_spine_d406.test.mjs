/**
 * D406, D9834 (#9834 part 1, ERL-06 to ERL-08) — the collapsed rail's spine: the word "Eadwyn" turned up
 * the 44px column and, as a badge, the number of proposals waiting on this page. It replaced D406's
 * status dot and vertical spend: the month's spend is in the settings sheet with the rest of the usage.
 *
 * Every state is rendered with react-dom/server and read as markup. A count that is unknown (the read has
 * not answered, or failed) draws no badge: it is never shown as 0.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/worker_rail_spine_d406.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderedText } from './_renderedText.mjs';
import { RailSpine } from '../src/ui/WorkerRail.jsx';
import { spineLabel, waitingCount } from '../src/ui/railShell.js';

const html = (props) => renderToStaticMarkup(React.createElement(RailSpine, props));
const CSS = readFileSync(resolve(process.cwd(), 'frontend/src/ui/workerRail.css'), 'utf8');
const RAIL = readFileSync(resolve(process.cwd(), 'frontend/src/ui/WorkerRail.jsx'), 'utf8');
const row = (uid, status = 'proposed') => ({ uid, status, kind: 'draft', rail_option: 'draft:x', created_at: '2026-12-01 10:00:00' });

test('the spine reads "Eadwyn" and badges the proposals waiting', () => {
  const two = html({ count: 2 });
  assert.match(two, /<span class="fwr-spine-word" aria-hidden="true">Eadwyn<\/span>/);
  assert.match(two, /data-testid="badge-worker-rail-spine">2<\/span>/);
  assert.equal(renderedText(html({ count: 1 })).includes('Open Eadwyn: 1 proposal waiting'), true);
  assert.match(renderedText(two), /Open Eadwyn: 2 proposals waiting/);
});

test('none waiting, or a count not yet known, draws no badge and never a 0', () => {
  for (const count of [0, null, undefined]) {
    const h = html({ count });
    assert.doesNotMatch(h, /badge-worker-rail-spine/, String(count));
    assert.doesNotMatch(renderedText(h), /\b0\b/, String(count));
    assert.match(renderedText(h), /Open Eadwyn$/);
  }
  assert.equal(spineLabel(0), 'Open Eadwyn');
});

test('the count is the read\'s rows still proposed; a pending or failed read is unknown', () => {
  assert.equal(waitingCount({ loading: false, error: false, list: [row('a'), row('b'), row('c', 'accepted')] }), 2);
  assert.equal(waitingCount({ loading: true, list: [] }), null);
  assert.equal(waitingCount({ loading: false, error: true, list: [] }), null);
  assert.equal(waitingCount({ loading: false, error: false, list: [] }), 0);
  // The rail passes the same count to the spine and to the toggle's name.
  assert.match(RAIL, /<RailSpine count=\{waiting\} \/>/);
  assert.match(RAIL, /title=\{collapsed \? spineLabel\(waiting\) : 'Collapse Eadwyn'\}/);
});

test('the spine names no model, no price and no spend', () => {
  const h = html({ count: 3 });
  assert.doesNotMatch(h, /@cf\/|llama|\/ M in|per million|\$/i);
  assert.doesNotMatch(RAIL, /spineSpend|useAiSpend|fwr-spine-dot/);
});

test('the spine draws only on the collapsed desktop rail', () => {
  assert.match(CSS, /\.fwr-spine \{ display: none; \}/);
  const at = CSS.indexOf('aside.fwr[data-collapsed="true"] .fwr-spine {');
  assert.ok(at > 0, 'the spine is never shown');
  const media = CSS.lastIndexOf('@media (min-width: 1024px)', at);
  assert.ok(media > 0 && CSS.indexOf('\n}\n', media) > at, 'the spine shows outside the desktop breakpoint');
});
