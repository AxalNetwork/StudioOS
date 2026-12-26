/**
 * #6065: New deck's outline goes into a stage's order by the same rule, and from the same orders, as a saved
 * deck's Reorder for stage. The page's `rowsForStage` is held to the Worker's `reorderForStage` here.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/new_deck_stage_order_6065.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCS, STAGES } from '../../cloudflare-worker/src/services/narrative/arcs.ts';
import { reorderForStage } from '../../cloudflare-worker/src/services/decks/deckActions.ts';
import { CARD_CATALOGUE } from '../../cloudflare-worker/src/services/decks/newDeck.ts';
import { rowsForStage, stageOf, stageOrders } from '../src/pages/raise/pitch/newDeckModel.js';

const row = (card, n = 0) => ({ card, title: `${card} ${n}` });
const all = CARD_CATALOGUE.map((c) => row(c.card));
const OUTLINES = {
  'the whole catalogue': all,
  'the whole catalogue, backwards': [...all].reverse(),
  'a card twice': [row('team'), row('traction', 1), row('problem'), row('traction', 2), row('title')],
  'a card no stage names, first and in the middle': [row('own_a'), row('team'), row('own_b'), row('title')],
  'one card': [row('team')],
  'no card': [],
};

test('the page puts an outline in the order the saved deck action would, for every stage', () => {
  for (const stage of STAGES) for (const [name, rows] of Object.entries(OUTLINES)) {
    const want = reorderForStage(rows, ARCS[stage].order, (r) => r.card).slides;
    const got = rowsForStage(rows, ARCS[stage].order);
    assert.deepEqual(got, want, `${stage}: ${name}`);
    assert.equal(got.length, rows.length);
    assert.equal(rowsForStage(got, ARCS[stage].order), got, 'an outline already in order comes back as it is');
  }
});

test('a stage is read from the brief, never guessed', () => {
  const stage_orders = STAGES.map((id) => ({ id, label: id, order: ARCS[id].order }));
  for (const id of ['pre_seed', 'seed', 'series_a']) assert.equal(stageOf({ stage_orders, inferred: { stage: id } }), id);
  assert.equal(stageOf({ stage_orders, inferred: { stage: 'later' } }), 'series_b_plus');
  assert.equal(stageOf({ stage_orders, inferred: { stage: null } }), null);
  assert.equal(stageOf({ stage_orders }), null);
  assert.equal(stageOf({ inferred: { stage: 'seed' } }), null);
  assert.deepEqual(stageOrders({}), []);
});
