/**
 * D8684 part 3 (#8684, OPO08): a won proposal opens its own engagement on Delivery. The Worker names the engagement
 * by uid on each proposal row (`engagement_uid`, routes/partner_pipeline.ts), and `?engagement=<uid>` opens that
 * engagement's sheet on Board, the address a Board row already uses (BoardZone.jsx). A row read before the uid was
 * served still reaches Delivery, on the whole board.
 *
 * Run: node --import ./frontend/test/_deck-loader.mjs --test frontend/test/op_first_delivery_8684.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { engagementHref, nextAction } from '../src/pages/partner/pipeline/proposalsFollowUp.js';

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

test('a won proposal with an engagement uid opens that engagement on Board', () => {
  const won = { status: 'accepted', state: 'Won', engagement_id: 9, engagement_uid: 'eng_a1 b/2' };
  assert.equal(engagementHref(won), '/delivery/board?engagement=eng_a1%20b%2F2', 'the uid is encoded into the address');
  assert.deepEqual(nextAction(won), { key: 'delivery', label: 'Open Delivery', to: '/delivery/board?engagement=eng_a1%20b%2F2' });
});

test('without a uid the link falls back to the whole board, never to a broken address', () => {
  for (const uid of [undefined, null, '', '   ']) {
    assert.equal(engagementHref({ engagement_id: 9, engagement_uid: uid }), '/delivery/board', JSON.stringify(uid));
  }
  assert.equal(engagementHref(null), '/delivery/board');
});

test('Board reads the same parameter, and the proposal sheet links through the helper', () => {
  assert.match(read('pages/partner/delivery/BoardZone.jsx'), /n\.set\('engagement', String\(row\.engagement_uid \|\| row\.engagement_id\)\)/,
    'Board selects a row by ?engagement=<uid>');
  const zone = read('pages/partner/pipeline/ProposalsZone.jsx');
  assert.match(zone, /<Link to=\{engagementHref\(row\)\}[^>]*>The engagement is on Delivery<\/Link>/);
  assert.doesNotMatch(zone, /<Link to="\/delivery\/board"/, 'a fixed link to the whole board is back');
});
