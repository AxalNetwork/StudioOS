// D4537 part 6 (#4537; canvas D4956-p1, SK-26 and SK-27): Eadwyn's proposals on the skill's restore, on stubbed
// Worker answers. Every skill, version and name is synthetic.
//
//   1. Asking is a quote, then a run with that quote; "Not now" runs nothing.
//   2. Accept opens the restore on the proposed version and sends no restore; Dismiss leaves nothing.
//   3. A suggested reason is never in the field until asked, and cannot be sent as written (owner Q2, A).
//   4. A proposal made on another draft is not shown.
//   5. Unavailable, refused and a changed cost each say so; the restore stays usable.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_skill_restore_proposals_4537.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { adminHqSkillsApi } from '../src/lib/api/adminHqSkills.js';
import SkillRestore, { RestoreDialog } from '../src/pages/hq/aiAgents/SkillRestore.jsx';
import { proposalIsCurrent, readLine, stillSuggested } from '../src/pages/hq/aiAgents/restoreModel.js';

const h = React.createElement;
const DRAFT = 'd'.repeat(64);
const SKILL = { uid: 'sk-1', name: 'Example skill', status: 'published', version: 2, draft_hash: DRAFT };
const VERSIONS = [{ version: 1, published_at: '2026-10-12' }, { version: 2, published_at: '2026-10-28' }];
const QUOTE = { hold_microusd: 4200, model: 'm' };
const SUGGESTED = 'Drops the second step.';
const find = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
const refused = (status, data) => Object.assign(new Error('refused'), { status, data });
const answer = (proposal, draft_hash = DRAFT) => ({ basis: { draft_hash, versions: [2, 1] }, proposal, receipt: { held_microusd: 4200, charged_microusd: 1100 } });

async function mounted(el, reply) {
  const real = { ...adminHqSkillsApi };
  const asked = [], restored = [];
  adminHqSkillsApi.diff = async () => ({ frontmatter: [], steps: [] });
  adminHqSkillsApi.pins = async () => ({ versions: [], agents: [] });
  adminHqSkillsApi.restore = async (uid, o) => { restored.push(o); return { from_version: 1 }; };
  adminHqSkillsApi.restoreProposals = async (uid, body) => { asked.push({ uid, ...body }); return body.estimate ? { estimate: QUOTE } : reply(asked.length); };
  const ui = await mountContracts(el);
  await ui.flush();
  return { ui, asked, restored, async done() { await ui.unmount(); Object.assign(adminHqSkillsApi, real); } };
}
const page = (skill = SKILL, reload = () => {}) => h(SkillRestore, { data: { skill, versions: VERSIONS, timeline: { rows: [] } }, restored: null, onRestored: () => {}, reload });
const dialog = () => h(RestoreDialog, { skill: SKILL, versions: VERSIONS, initialVersion: 1, onClose: () => {}, onRestored: () => {}, onReload: () => {} });

test('a version: quoted, then run with that quote; Accept opens the restore on it and sends none', async () => {
  const m = await mounted(page(), () => answer({ version: 1, why: 'v1 has one step.' }));
  try {
    await m.ui.click('Ask Eadwyn for a version…');
    assert.match(m.ui.text(), /holds up to \$0\.0042 of your AI tokens/);
    await m.ui.click('Not now');
    assert.equal(m.asked.length, 1, 'nothing ran');
    await m.ui.click('Ask Eadwyn for a version…');
    await m.ui.click('Ask Eadwyn');
    assert.deepEqual(m.asked[2], { uid: 'sk-1', kind: 'version', quote: QUOTE });
    assert.match(m.ui.text(), /v1 v1 has one step\./);
    assert.match(m.ui.text(), /Read the draft, v2 and v1\. Charged \$0\.0011\./);
    await m.ui.click('Accept · opens the restore on v1');
    assert.equal(m.ui.props(find(m.ui, 'restore-version')[0]).value, 1);
    assert.equal(m.ui.props(find(m.ui, 'restore-reason')[0]).value, '');
    assert.equal(m.restored.length, 0);
  } finally { await m.done(); }
});

test('Dismiss clears the proposal; a skill with nothing to restore has no panel', async () => {
  const m = await mounted(page(), () => answer({ version: 1, why: 'Shorter.' }));
  try {
    await m.ui.click('Ask Eadwyn for a version…'); await m.ui.click('Ask Eadwyn');
    await m.ui.click('Dismiss');
    assert.equal(find(m.ui, 'restore-proposal-card').length, 0);
    assert.equal(m.restored.length, 0);
  } finally { await m.done(); }
  const retired = await mounted(page({ ...SKILL, status: 'retired' }), () => null);
  try { assert.equal(find(retired.ui, 'restore-proposal').length, 0); } finally { await retired.done(); }
});

test('a suggested reason waits beside the field, and must be changed before Restore enables', async () => {
  const m = await mounted(dialog(), () => answer({ reason: SUGGESTED }));
  const value = () => m.ui.props(find(m.ui, 'restore-reason')[0]).value;
  const off = () => m.ui.props(find(m.ui, 'restore-go')[0]).disabled;
  try {
    await m.ui.click('Ask Eadwyn to suggest a reason…'); await m.ui.click('Ask Eadwyn');
    assert.deepEqual(m.asked[1], { uid: 'sk-1', kind: 'reason', from_version: 1, quote: QUOTE });
    assert.match(m.ui.text(), /“Drops the second step\.”/);
    assert.equal(value(), '', 'never pre-filled');
    await m.ui.click('Edit in the field');
    assert.equal(value(), SUGGESTED);
    assert.equal(off(), true);
    assert.match(m.ui.text(), /Change them before you restore/);
    await m.ui.fill('Reason', ` ${SUGGESTED}  `);
    assert.equal(off(), true, 'spaces are not a change');
    await m.ui.fill('Reason', `${SUGGESTED} It confused two teams.`);
    assert.equal(off(), false);
    await m.ui.click('Restore v1 as draft');
    assert.equal(m.restored[0].reason, `${SUGGESTED} It confused two teams.`);
  } finally { await m.done(); }
});

test('a second suggestion does not free the first', async () => {
  let n = 0;
  const m = await mounted(dialog(), () => { n += 1; return answer({ reason: `Suggestion number ${n}.` }); });
  try {
    for (let i = 0; i < 2; i += 1) {
      await m.ui.click('Ask Eadwyn to suggest a reason…'); await m.ui.click('Ask Eadwyn');
      await m.ui.click('Edit in the field'); await m.ui.click('Discard');
    }
    await m.ui.fill('Reason', 'Suggestion number 1.');
    assert.equal(m.ui.props(find(m.ui, 'restore-go')[0]).disabled, true);
  } finally { await m.done(); }
});

test('a proposal made on another draft is not shown, and Reload reads the skill again', async () => {
  let reloads = 0;
  const m = await mounted(page(SKILL, () => { reloads += 1; }), () => answer({ version: 1, why: 'Shorter.' }, 'e'.repeat(64)));
  try {
    await m.ui.click('Ask Eadwyn for a version…'); await m.ui.click('Ask Eadwyn');
    assert.match(m.ui.text(), /The draft changed since this page was read/);
    assert.doesNotMatch(m.ui.text(), /Shorter/);
    await m.ui.click('Reload');
    assert.equal(reloads, 1);
  } finally { await m.done(); }
});

test('a changed cost is asked again; unavailable and refused say so', async () => {
  const replies = [
    () => { throw refused(409, { error: 'quote_changed', message: 'x', estimate: { hold_microusd: 9000, model: 'm' } }); },
    () => { throw refused(503, { error: 'proposals_unavailable', message: 'Eadwyn could not be reached. Nothing was proposed, and nothing was charged.' }); },
    () => { throw new Error('socket hang up'); },
    () => { throw refused(403, { error: 'assist_off', message: 'Eadwyn is off for you.' }); },
  ];
  const m = await mounted(page(), () => replies.shift()());
  try {
    await m.ui.click('Ask Eadwyn for a version…'); await m.ui.click('Ask Eadwyn');
    assert.match(m.ui.text(), /The cost changed since you looked\. This read holds up to \$0\.0090/);
    await m.ui.click('Ask Eadwyn');
    assert.deepEqual(m.asked[2].quote, { hold_microusd: 9000, model: 'm' });
    assert.match(m.ui.text(), /Eadwyn is unavailable\. Eadwyn could not be reached\..*Restore still works without Eadwyn\./);
    await m.ui.click('Try again');
    await m.ui.click('Ask Eadwyn for a version…'); await m.ui.click('Ask Eadwyn');
    assert.match(m.ui.text(), /Eadwyn is unavailable/);
    assert.doesNotMatch(m.ui.text(), /socket/);
    await m.ui.click('Try again');
    await m.ui.click('Ask Eadwyn for a version…'); await m.ui.click('Ask Eadwyn');
    assert.match(m.ui.text(), /Eadwyn is off for you\./);
    assert.equal(find(m.ui, 'restore-proposal-refused').length, 1);
    assert.ok(find(m.ui, 'restore-open').length > 0);
  } finally { await m.done(); }
});

test('while a read runs it says so and cannot be sent twice; a crash is not quoted', async () => {
  let fail;
  const m = await mounted(page(), () => new Promise((_, reject) => { fail = reject; }));
  try {
    await m.ui.click('Ask Eadwyn for a version…'); await m.ui.click('Ask Eadwyn');
    assert.match(m.ui.text(), /Eadwyn is reading the versions…/);
    assert.equal(find(m.ui, 'restore-proposal-run').length, 0);
    fail(refused(500, { message: 'A crash nobody wrote for a reader.' }));
    await m.ui.flush();
    assert.match(m.ui.text(), /Eadwyn could not be reached\. Nothing was proposed\./);
    assert.doesNotMatch(m.ui.text(), /crash/);
  } finally { await m.done(); }
});

test('the rules behind them', () => {
  assert.equal(stillSuggested('', ['']), false);
  assert.equal(stillSuggested('a  b', ['a b']), true);
  assert.equal(proposalIsCurrent({ basis: {} }, {}), false, 'two missing hashes are not a match');
  assert.equal(readLine({ versions: [1] }), 'Read the draft and v1.');
});
