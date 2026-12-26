/**
 * D10614 part 3 (#10614): Ask shows which conclusions of an answer a changed or withdrawn source touches, and shows
 * nothing while every source holds. Asking again fills the question and runs nothing.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/answer_conclusions_10614.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import AskZone from '../src/pages/research/AskZone.jsx';
import { api } from '../src/lib/api.js';
import { RailPageProvider } from '../src/ui/railCrumbs.js';
import { CONCLUSION_LABELS, conclusionReason, conclusionsNotice } from '../src/pages/research/conclusionWords.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const ref = (n, state) => ({ n, state });
const A = { text: 'Fund A paid 4', state: 'affected', refs: [ref(1, 'changed')] };
const B = { text: 'Fund B paid 2', state: 'intact', refs: [ref(2, 'same')] };
const C = { text: 'Fund C paid none', state: 'independent', refs: [ref(1, 'changed'), ref(3, 'same')] };
const LOST = { text: 'Fund D closed', state: 'affected', refs: [ref(4, 'lost')] };
const UNKNOWN = { text: 'Fund E grew', state: 'unchecked', refs: [ref(5, 'unknown'), ref(6, 'unknown')] };

test('the notice says what happened to the sources and how many conclusions relied on it; nothing when all hold', () => {
  const text = (...conclusions) => conclusionsNotice({ conclusions })?.text ?? null;
  assert.equal(text(A, B, C), 'A source this answer cites has changed. 1 of 3 conclusions relied on it. The answer is kept as given.');
  assert.equal(text(C), 'A source this answer cites has changed. No conclusion relied on it alone. The answer is kept as given.');
  assert.equal(text(LOST), 'A source this answer cites can no longer be read. 1 of 1 conclusion relied on it. The answer is kept as given.');
  assert.equal(text(A, LOST), 'Sources this answer cites have changed or can no longer be read. 2 of 2 conclusions relied on them. The answer is kept as given.');
  assert.equal(text(UNKNOWN), 'A source this answer cites could not be compared with what the answer read. The answer is kept as given.');
  assert.deepEqual([text(B), text(), conclusionsNotice({}), conclusionsNotice(null)], [null, null, null, null]);
});

test('each reason names its citations by what happened to them', () => {
  assert.equal(conclusionReason(C), 'Relies on citation 1, whose file changed after the answer; and on citation 3, which did not change.');
  assert.equal(conclusionReason(LOST), 'Relies on citation 4, which can no longer be read here.');
  assert.equal(conclusionReason(UNKNOWN), 'Relies on citations 5, 6, which could not be compared with what the answer read.');
  assert.deepEqual(['affected', 'independent', 'intact', 'unchecked'].map((s) => CONCLUSION_LABELS[s].label), ['Affected', 'Intact · independent', 'Intact', 'Not checked']);
});

async function mountAsk(conclusions) {
  const original = { research: api.research, aiPricing: api.aiPricing };
  const asked = [];
  const item = { uid: 'a', question: 'Who paid out?', reason: 'answered', answer: 'Fund A paid 4 [1].', cost_usd: 0, citations: [{ n: 1, title: 'Report', document_uid: 'd-1', passage: 'words', cited: true }], conclusions };
  api.aiPricing = async () => null;
  api.research = {
    ...original.research,
    documents: async () => ({ indexed: 1, items: [{ uid: 'd-1', title: 'Report', index_state: 'indexed', in_ask: true }] }),
    askSessions: async () => ({ session: { uid: 's-1' }, items: [item], totals: { asked: 1, answered: 1, no_source: 0, cost_usd: 0 } }),
    ask: async (q) => { asked.push(q); return {}; },
  };
  const m = await mountContracts(h(RailPageProvider, { role: 'founder' }, h(AskZone)), '/research/ask');
  for (let i = 0; i < 4; i += 1) await m.flush();
  return { ...m, asked, async close() { await m.unmount(); Object.assign(api, original); } };
}

test('the page lists every conclusion with its mark, and asking again fills the question without sending it', async () => {
  const m = await mountAsk([A, B, C]);
  try {
    assert.match(textOf(byTid(m, 'ask-conclusions-a-notice')), /1 of 3 conclusions relied on it/);
    const rows = [0, 1, 2].map((i) => textOf(byTid(m, `ask-conclusions-a-${i}`)));
    assert.match(rows[0], /^Fund A paid 4Relies on citation 1.*▲ Affected$/);
    assert.match(rows[1], /✓ Intact$/);
    assert.match(rows[2], /✓ Intact · independent$/);
    assert.match(textOf(byTid(m, 'ask-conclusions-a')), /not a check that the source supports the statement/);
    await act(async () => { m.props(byTid(m, 'ask-conclusions-a-again')).onClick(); });
    assert.equal(m.props(m.nodes().find((n) => m.props(n)?.id === 'ask-question')).value, 'Who paid out?');
    assert.deepEqual(m.asked, []);
  } finally { await m.close(); }
});

test('no list while every source holds, and no offer to ask again of a source that is gone', async () => {
  for (const conclusions of [[B], undefined]) {
    const m = await mountAsk(conclusions);
    try { assert.equal(byTid(m, 'ask-conclusions-a'), null); } finally { await m.close(); }
  }
  const lost = await mountAsk([LOST]);
  try {
    assert.ok(byTid(lost, 'ask-conclusions-a'));
    assert.equal(byTid(lost, 'ask-conclusions-a-again'), null);
  } finally { await lost.close(); }
});
