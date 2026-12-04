// D8768 part 5 (#8768) — the skills directory's "Show: Published and yours · Can attach · Blocked" filter (TMS01),
// built on the owner's answer A of 2026-12-03. It reads the same `GET /api/teams/skills/yours` answer as the cards'
// agent line: Can attach keeps a published skill at least one of your agents can take, Blocked one that policy blocks
// for at least one of them. Until the read answers, when it fails, or when you manage no agent, those two list
// nothing and say why — a skill is never shown as attachable on a guess — and each empty state offers a way back.
//
// Names and figures are synthetic fixtures.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/skill_show_filter_8768.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act } from 'react';
import { useLocation } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import SkillsTab, { Directory } from '../src/pages/team/SkillsTab.jsx';
import { SHOWS, showCount, showEmptyWords, showFromParam, showSkills, showState } from '../src/pages/team/skillsModel.js';

const h = React.createElement;
const uid = (n) => String(n).padStart(32, 'f');
const counts = (attached, eligible, blocked, unreadable = 0) => ({
  listed: attached + eligible + blocked + unreadable, published: attached + eligible + blocked, attached, eligible, blocked, unreadable, drafts: 0,
});
const card = (n, over = {}) => ({
  uid: uid(n), scope: 'hq', slug: `skill-${n}`, status: 'published', version: 1, author: 'Axal', name: `[Skill ${n}]`,
  description: `Does thing ${n}.`, job: `Does thing ${n}.`, steps: [], tools: [], taxonomy: [], output_kind: 'brief', roles: [], used_by: 0, inputs: null, ...over,
});
// 1: one agent can take it, one blocked. 2: every agent blocked. 3: attached only. 4: a draft whose counts say eligible.
// 5: published, but the read did not judge it.
const SKILLS = [card(1), card(2), card(3), card(4, { status: 'draft', version: null }), card(5)];
const YOURS = { available: true, value: { agents: 2, skills: {
  [uid(1)]: counts(0, 1, 1), [uid(2)]: counts(0, 0, 2), [uid(3)]: counts(2, 0, 0), [uid(4)]: counts(0, 2, 0),
} } };
const names = (r) => r.list.map((s) => s.name);

test('showSkills: Can attach and Blocked from the per-agent counts; drafts and unjudged skills are never guessed in', () => {
  // Mutations checked: `eligible` read as `attached` → the attach assert fails; the draft guard dropped → [Skill 4]
  // appears under Can attach; an unjudged skill defaulted to a count → [Skill 5] appears; `blocked > 0` read as
  // "every agent blocked" (eligible === 0) → [Skill 1] leaves Blocked.
  assert.deepEqual(names(showSkills(SKILLS, YOURS, 'all')), ['[Skill 1]', '[Skill 2]', '[Skill 3]', '[Skill 4]', '[Skill 5]']);
  assert.deepEqual(names(showSkills(SKILLS, YOURS, 'attach')), ['[Skill 1]']);
  assert.deepEqual(names(showSkills(SKILLS, YOURS, 'blocked')), ['[Skill 1]', '[Skill 2]']);
  assert.deepEqual([showCount(SKILLS, YOURS, 'all'), showCount(SKILLS, YOURS, 'attach'), showCount(SKILLS, YOURS, 'blocked')], [5, 1, 2]);
});

test('showSkills: while read, on a failed read and with no agents, Can attach lists nothing and says which; All is untouched', () => {
  // Mutations checked: loading treated as an empty answer → the state assert reads 'ok'; a failed read falling
  // through to the counts → it lists skills; a caller with no agent answered 'ok' → no recovery words.
  const cases = [[null, 'loading'], [{ available: false, unreadable: true }, 'unreadable'],
    [{ available: false, refused: true, code: 'eligibility_unreadable' }, 'unreadable'], [{ available: true, value: { agents: 0, skills: {} } }, 'no-agents']];
  for (const [block, state] of cases) {
    assert.equal(showState(block), state);
    for (const show of ['attach', 'blocked']) {
      assert.deepEqual(showSkills(SKILLS, block, show), { list: [], state });
      assert.equal(showCount(SKILLS, block, show), null, `${state}: the figure is "—", never 0`);
    }
    assert.equal(showSkills(SKILLS, block, 'all').list.length, 5, `${state}: Published and yours never waits on the read`);
  }
  assert.match(showEmptyWords('attach', 'loading', 'in Finance'), /Nothing is shown as able to attach/);
  assert.match(showEmptyWords('attach', 'unreadable', 'in Finance'), /couldn’t be read/);
  assert.doesNotMatch(showEmptyWords('attach', 'unreadable', 'in Finance'), /No skills|None of your agents/);
  assert.match(showEmptyWords('attach', 'no-agents', 'in Finance'), /manage no agent/);
  assert.match(showEmptyWords('attach', 'ok', 'in Finance'), /^None of your agents can take a skill in Finance\. Blocked shows/);
  assert.equal(showEmptyWords('blocked', 'ok', 'in Finance'), 'Policy blocks no skill in Finance for your agents.');
  // Under Blocked, the waiting and failed states speak of blocking, never of attaching (review of #9771, finding 1).
  // Mutation checked: the two states answered whatever the choice → the doesNotMatch asserts fail.
  for (const state of ['loading', 'unreadable']) {
    assert.match(showEmptyWords('blocked', state, 'in Finance'), /shown as blocked/);
    assert.doesNotMatch(showEmptyWords('blocked', state, 'in Finance'), /attach/);
    assert.match(showEmptyWords('attach', state, 'in Finance'), /able to attach/);
  }
});

test('showFromParam and the choices: an unknown or missing &show= opens Published and yours', () => {
  // Mutation checked: an unknown value passed through → the 'everything' assert fails.
  assert.deepEqual(SHOWS.map(([k]) => k), ['all', 'attach', 'blocked']);
  assert.deepEqual(SHOWS.map(([, l]) => l), ['Published and yours', 'Can attach', 'Blocked']);
  assert.equal(showFromParam('attach'), 'attach');
  assert.equal(showFromParam('blocked'), 'blocked');
  assert.equal(showFromParam(null), 'all');
  assert.equal(showFromParam('everything'), 'all');
});

const value = { skills: SKILLS, areas: null, can_edit: false };
const base = { area: null, value, companyName: '[Atlas Orchard]', canNew: false, canAssign: true, onArea() {}, onBack() {}, onOpen() {}, onAssign() {}, onNew() {} };
const byId = (m, id) => m.nodes().filter((x) => m.props(x)?.['data-testid'] === id);
const textIn = (node) => (!node ? '' : node.childNodes?.length ? node.childNodes.map(textIn).join('') : String(node.nodeValue ?? node.textContent ?? ''));
const label = (m, id) => textIn(byId(m, id)[0]);
const cardIds = (m) => m.nodes().map((x) => String(m.props(x)?.['data-testid'] ?? '')).filter((t) => /^skill-card-f+[0-9]$/.test(t));

test('the directory: the Show choices with their figures, the filtered cards, and the choice handed up', async () => {
  // Mutations checked: Directory ignoring `show` → the attach render lists five cards; the figures read from the
  // list's length → "Can attach" reads 5; onShow not wired → `picked` stays empty.
  const picked = [];
  let m = await mountContracts(h(Directory, { ...base, yours: YOURS, show: 'attach', onShow: (k) => picked.push(k) }), '/x');
  try {
    assert.deepEqual(cardIds(m), [`skill-card-${uid(1)}`]);
    assert.equal(label(m, 'skills-show-attach'), 'Can attach1');
    assert.equal(label(m, 'skills-show-blocked'), 'Blocked2');
    assert.equal(label(m, 'skills-show-all'), 'Published and yours5');
    assert.equal(m.props(byId(m, 'skills-show-attach')[0])['aria-pressed'], true);
    await m.click('Blocked2');
    assert.deepEqual(picked, ['blocked']);
  } finally { await m.unmount(); }
  m = await mountContracts(h(Directory, { ...base, yours: YOURS, show: 'blocked', onShow() {} }), '/x');
  try { assert.deepEqual(cardIds(m), [`skill-card-${uid(1)}`, `skill-card-${uid(2)}`]); } finally { await m.unmount(); }
});

test('the directory: a failed read under Can attach shows no card, says why, and offers the way back; no Show without assign', async () => {
  // Mutations checked: the empty-state branch keyed on `skills-empty` → "No skills yet." appears; the recovery
  // button dropped → the click throws; the Show group drawn for a reader who cannot assign → its assert fails.
  const picked = [];
  let m = await mountContracts(h(Directory, { ...base, yours: { available: false, unreadable: true }, show: 'attach', onShow: (k) => picked.push(k) }), '/x');
  try {
    assert.deepEqual(cardIds(m), []);
    assert.equal(byId(m, 'skills-show-empty-unreadable').length, 1);
    assert.equal(byId(m, 'skills-empty').length, 0, 'never "No skills" for a read that did not answer');
    assert.equal(label(m, 'skills-show-attach'), 'Can attach—');
    await m.click('Show Published and yours');
    assert.deepEqual(picked, ['all']);
  } finally { await m.unmount(); }
  m = await mountContracts(h(Directory, { ...base, yours: { available: true, value: { agents: 2, skills: { [uid(2)]: counts(0, 0, 2) } } }, show: 'attach', onShow: (k) => picked.push(k) }), '/x');
  try {
    assert.equal(byId(m, 'skills-show-empty-ok').length, 1);
    await m.click('Show Blocked');
    assert.deepEqual(picked, ['all', 'blocked']);
  } finally { await m.unmount(); }
  m = await mountContracts(h(Directory, { ...base, canAssign: false, yours: YOURS, show: 'attach', onShow() {} }), '/x');
  try {
    assert.equal(byId(m, 'skills-show').length, 0);
    assert.equal(cardIds(m).length, 5, 'a reader who cannot assign sees the library as it is');
  } finally { await m.unmount(); }
});

// Review of #9771, finding 2: ‹ Areas leaves the directory and drops the Show choice from the address with the area.
// Mutation checked: onBack reverted to go({ area: null }) → `show=blocked` survives and the last assert fails.
test('the container: ‹ Areas clears &show= along with the area', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const { pathname } = new URL(String(u), 'http://x');
    const body = pathname === '/api/teams/skills' ? { roles: [], hq: SKILLS.map((s) => ({ ...s, tags: [] })), company: null, can_write_hq: false }
      : pathname === '/api/teams/skills/yours' ? YOURS.value : null;
    const status = body ? 200 : 404;
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) };
  };
  let here = null;
  const Probe = () => { here = useLocation(); return null; };
  const agentsBlock = { available: true, value: { can_manage: true, plan_ok: true, agents: [] } };
  const m = await mountContracts(h(React.Fragment, null, h(SkillsTab, { scope: { kind: 'hq' }, agentsBlock }), h(Probe)), '/team?tab=skills&area=all&show=blocked');
  try {
    for (let i = 0; i < 4; i += 1) await m.flush();
    const [back] = byId(m, 'skills-back');
    assert.ok(back, 'the directory is open with its ‹ Areas link');
    await act(async () => { m.props(back).onClick({ preventDefault() {}, stopPropagation() {} }); });
    for (let i = 0; i < 2; i += 1) await m.flush();
    const q = new URLSearchParams(here.search);
    assert.equal(q.get('area'), null);
    assert.equal(q.get('show'), null, 'the Show choice does not follow the reader back to the areas');
  } finally { await m.unmount(); globalThis.fetch = previous; }
});
