/**
 * D6866-p3 (#6866): an investor reads only the transfers recorded against their own closing line, so the
 * transfer views say "for you" when the Worker answers `scope: 'own'`, and keep the deal-wide words for staff.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deals_transfer_scope_6866.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderedText } from './_renderedText.mjs';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const { TransfersView } = await import('../src/components/deals/DealTransfersTab.jsx');
const { STATES } = await import('../src/components/deals/dealRoomCopy.js');
const h = React.createElement;
const html = (state) => renderToStaticMarkup(h(MemoryRouter, null, h(TransfersView, { dealId: 1, state, onRetry() {}, canRecord: false })));
const text = renderedText;

test('the deal room\'s Transfers tab: an empty own-scope read says no wire is recorded for you, not for the round', () => {
  const own = text(html({ loading: false, error: false, rows: [], own: true }));
  assert.ok(own.includes(STATES.transfers.emptyOwn), own);
  assert.ok(!own.includes(STATES.transfers.empty));
  const deal = text(html({ loading: false, error: false, rows: [], own: false }));
  assert.ok(deal.includes(STATES.transfers.empty), deal);
  assert.ok(!deal.includes('for you'));
});

test('the Tab keeps the read\'s scope, and the closing room and workspace word an investor\'s read as theirs', () => {
  const tab = readFileSync(new URL('../src/components/deals/DealTransfersTab.jsx', import.meta.url), 'utf8');
  assert.match(tab, /own: r\?\.scope === 'own'/);
  const room = readFileSync(new URL('../src/pages/closing/ClosingRoom.jsx', import.meta.url), 'utf8');
  assert.match(room, /const own = read\.data\?\.scope === 'own'/);
  assert.match(room, /own \? 'No transfer has been recorded for you on this deal\.'/);
  const ws = readFileSync(new URL('../src/pages/investor/deals/ClosingWorkspace.jsx', import.meta.url), 'utf8');
  assert.match(ws, /investor \? 'No transfer is recorded for you on this deal yet\.'/);
  assert.match(ws, /recorded\{investor \? ' for you' : ''\}/);
});
