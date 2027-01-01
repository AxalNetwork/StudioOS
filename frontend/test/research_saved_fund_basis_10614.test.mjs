/**
 * D10614 part 7 (#10614) — the saved fund's card: which public facts moved since the save, in words, in every state.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_saved_fund_basis_10614.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { PublicRecordCard } from '../src/pages/research/FundIdentity.jsx';
import { factLabel, factReason } from '../src/pages/research/savedFundBasisRead.js';

const fact = (over = {}) => ({ fact: 'initial_cheque', source: 'Invented list A', state: 'same', changes: [], earlier_period: false, independent: false,
  stated_then: '2026-11-01', stated_now: '2026-11-01', terms: { then: 'republish allowed', now: 'republish allowed' }, ...over });
const ok = (facts) => ({ state: 'ok', taken_at: '2026-11-05T10:00:00.000Z', facts });
const html = (basis, record = { state: 'ok', record: { uid: 'x', name: 'Invented' } }) =>
  renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(PublicRecordCard, { record, basis })));
const text = (basis, record) => html(basis, record).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/&#x27;/g, "'");

test('only the facts that moved are listed, each with its reason, and the rest are counted', () => {
  const t = text(ok([
    fact({ state: 'changed', changes: ['amount', 'currency'], stated_now: '2026-12-01' }),
    fact({ fact: 'manager_aum', state: 'changed', changes: ['amount'], earlier_period: true }),
    fact({ fact: 'hq', state: 'removed', stated_now: null }),
    fact({ fact: 'website', source: 'UNMOVED_SOURCE' }), fact({ fact: 'name', source: 'UNMOVED_SOURCE' }),
  ]));
  assert.match(t, /3 of the 5 public facts recorded on 2026-11-05 changed or can no longer be shown\. Your own notes are unchanged\./);
  assert.match(t, /Invented list A changed the amount and the currency\. Dated 2026-11-01 when saved, 2026-12-01 now\./);
  assert.match(t, /changed the amount for an earlier period\./);
  assert.match(t, /Headquarters ▲ Affected Invented list A no longer states it\./);
  assert.match(t, /The other 2 have not changed\./);
  assert.doesNotMatch(t, /UNMOVED_SOURCE/);
});

test('a fact another list still states the same is Intact · independent, not Affected', () => {
  const t = text(ok([fact({ state: 'changed', changes: ['amount'], independent: true }), fact({ source: 'B' })]));
  assert.match(t, /✓ Intact · independent/);
  assert.match(t, /Another list still states the same as when you saved it\./);
  assert.doesNotMatch(t, /Affected/);
});

test('narrowed terms name both verdicts; a list withheld for another reason does not claim a change of terms', () => {
  assert.equal(factReason(fact({ state: 'withheld', terms: { then: 'republish allowed', now: 'cite only' } })),
    'Withheld. The terms of Invented list A went from “republishing allowed” to “cite only”.');
  assert.equal(factReason(fact({ state: 'withheld', terms: { then: 'cite only', now: 'cite only' } })), 'Withheld. The terms of Invented list A do not let it be shown.');
  assert.equal(factReason(fact({ state: 'withheld', terms: { then: 'cite only', now: null } })), 'Withheld. The terms of Invented list A do not let it be shown.');
});

test('nothing moved, nothing held, no version recorded and unreadable are four different answers', () => {
  assert.match(text(ok([fact()])), /The one public fact recorded on 2026-11-05 has not changed\./);
  assert.match(text(ok([fact(), fact({ fact: 'hq' })])), /None of the 2 public facts recorded on 2026-11-05 has changed\./);
  assert.match(text(ok([])), /held no public fact for this fund on 2026-11-05/);
  assert.match(text({ state: 'not_recorded' }), /No version recorded\./);
  for (const bad of [{ state: 'unreadable' }, { state: 'ok' }]) {
    const t = text(bad);
    assert.match(t, /This does not mean that nothing changed\./);
    assert.doesNotMatch(t, /None of the/);
  }
});

test('a fund with no catalogue link shows nothing, and a withdrawn public record still shows what moved', () => {
  for (const none of [undefined, { state: 'not_linked' }]) assert.doesNotMatch(html(none), /fund-saved-basis/);
  const t = text(ok([fact({ state: 'withheld', terms: { then: 'cite only', now: 'not allowed' } })]), { state: 'withdrawn', record: null, reason: 'Taken down.' });
  assert.match(t, /The public record was withdrawn\..*Affected.*“not allowed”/);
});

test('every fact the Worker can record has a label, and the dossier passes the basis to the card', () => {
  const worker = readFileSync('cloudflare-worker/src/services/researchFundObservations.ts', 'utf8');
  const served = [...worker.slice(worker.indexOf('export const SERVED_FACTS'), worker.indexOf('];', worker.indexOf('export const SERVED_FACTS'))).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(served.length > 10);
  for (const f of [...served, 'name', 'website', 'hq', 'fund_number', 'fund_year', 'fund_size']) assert.match(factLabel(f), /^[A-Z]/, f);
  assert.match(readFileSync('frontend/src/pages/research/FundDossier.jsx', 'utf8'), /<PublicRecordCard record=\{fund\.public_record\} basis=\{fund\.saved_basis\} \/>/);
});
