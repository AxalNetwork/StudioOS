// D8768 part 4 (#8768) — "Your 3 agents · 1 attached · 1 can attach · 1 blocked" on every directory card (TMS01),
// from `GET /api/teams/skills/yours`. While it is read the line reads "—", never 0 (TMS09); a failed read says it
// couldn't be read and guesses nothing; a caller who manages no agent and a draft card get no line. The library's
// cards render either way, so a failure here never hides a skill.
//
// Names and figures are synthetic fixtures.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/skill_card_agents_8768.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { Directory } from '../src/pages/team/SkillsTab.jsx';
import { skillsYours } from '../src/pages/team/agentsAdapter.js';
import { CARD_AGENTS_LOADING, CARD_AGENTS_UNREADABLE, cardAgentsLine } from '../src/pages/team/skillsModel.js';

const h = React.createElement;
const uid = (n) => String(n).padStart(32, 'e');
const counts = (attached, eligible, blocked, unreadable = 0) => ({
  listed: attached + eligible + blocked + unreadable, published: attached + eligible + blocked, attached, eligible, blocked, unreadable, drafts: 0,
});
const card = (n, over = {}) => ({
  uid: uid(n), scope: 'hq', slug: `skill-${n}`, status: 'published', version: 1, author: 'Axal', name: `[Skill ${n}]`,
  description: `Does thing ${n}.`, job: `Does thing ${n}.`, steps: [], tools: [], taxonomy: [], output_kind: 'brief', roles: [], used_by: 0, inputs: null, ...over,
});
const YOURS = { available: true, value: { agents: 3, skills: { [uid(1)]: counts(1, 1, 1), [uid(2)]: counts(0, 2, 0, 1) } } };

test('cardAgentsLine: the counts, "—" while read, a failure said, and no line where none belongs', () => {
  // Mutations checked: loading answered as zeros → the "—" assert fails; a failed read answered null → the
  // unreadable assert fails; the draft guard dropped → a draft card gets the loading line.
  assert.equal(cardAgentsLine(YOURS, card(1)), 'Your 3 agents · 1 attached · 1 can attach · 1 blocked');
  assert.equal(cardAgentsLine(YOURS, card(2)), 'Your 3 agents · 0 attached · 2 can attach · 0 blocked · 1 couldn’t be read');
  assert.equal(cardAgentsLine(null, card(1)), CARD_AGENTS_LOADING);
  assert.doesNotMatch(CARD_AGENTS_LOADING, /\b0\b/);
  assert.equal(cardAgentsLine({ available: false, unreadable: true }, card(1)), CARD_AGENTS_UNREADABLE);
  assert.equal(cardAgentsLine({ available: false, refused: true, code: 'eligibility_unreadable' }, card(1)), CARD_AGENTS_UNREADABLE);
  assert.equal(cardAgentsLine({ available: true, value: { agents: 0, skills: {} } }, card(1)), null, 'no agent to judge');
  assert.equal(cardAgentsLine(null, card(3, { status: 'draft', version: null })), null, 'a draft says why it can’t be attached instead');
  assert.equal(cardAgentsLine(YOURS, card(9)), null, 'a card the read did not judge gets no line, not a guess');
});

test('the adapter reads GET /api/teams/skills/yours for the company, and a 503 is a failure, not "no agents"', async () => {
  // Mutation checked: the company left off the URL → the path assert fails.
  const previous = globalThis.fetch;
  const store = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  if (!store) globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }; // the API client reads the token
  const seen = [];
  const answers = [{ status: 200, body: { agents: 3, skills: {} } }, { status: 503, body: { error: 'eligibility_unreadable', message: 'x' } }];
  globalThis.fetch = async (u) => {
    seen.push(String(u));
    const r = answers.shift();
    return { ok: r.status < 400, status: r.status, statusText: String(r.status), headers: { get: () => 'application/json' }, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  try {
    const ok = await skillsYours('co-1');
    assert.equal(ok.available, true);
    assert.match(seen[0], /\/api\/teams\/skills\/yours\?company=co-1$/);
    const failed = await skillsYours('co-1');
    assert.equal(failed.available, false);
    assert.equal(cardAgentsLine(failed, card(1)), CARD_AGENTS_UNREADABLE);
  } finally { globalThis.fetch = previous; if (!store) delete globalThis.localStorage; }
});

test('the directory draws the line on each published card, and the cards stay when the read fails', async () => {
  // Mutation checked: Directory not passing `yours` to its groups → the line asserts fail.
  const value = { skills: [card(1), card(2), card(3, { status: 'draft', version: null })], areas: null, can_edit: false };
  const props = { area: null, value, companyName: '[Atlas Orchard]', canNew: false, canAssign: true, onArea() {}, onBack() {}, onOpen() {}, onAssign() {}, onNew() {} };
  const line = (m, n) => m.nodes().filter((x) => m.props(x)?.['data-testid'] === `skill-agents-line-${uid(n)}`).map((x) => m.props(x).children);
  let m = await mountContracts(h(Directory, { ...props, yours: YOURS }), '/x');
  try {
    assert.deepEqual(line(m, 1), ['Your 3 agents · 1 attached · 1 can attach · 1 blocked']);
    assert.deepEqual(line(m, 3), [], 'no line on a draft');
  } finally { await m.unmount(); }
  m = await mountContracts(h(Directory, { ...props, yours: { available: false, unreadable: true } }), '/x');
  try {
    assert.deepEqual(line(m, 1), [CARD_AGENTS_UNREADABLE]);
    assert.equal(m.nodes().filter((x) => /^skill-card-e+[0-9]$/.test(String(m.props(x)?.['data-testid'] ?? ''))).length, 3, 'every card is still drawn');
  } finally { await m.unmount(); }
});
