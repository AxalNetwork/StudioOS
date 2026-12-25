/** D10826 (#10826): Distribution's Ask panel and shared notes to DS10, DS11, MK12 and MK13: the Safe and One by one chips, what bulk sends, the three missing-data words, each note's one control, and a permission still being read. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import { distributionStates, DISTRIBUTION_COPY } from '../src/pages/cycles/distribution/distributionStates.js';
import DistributionStates from '../src/pages/cycles/distribution/DistributionStates.jsx';
import DistributionTabs from '../src/pages/cycles/distribution/DistributionTabs.jsx';
import WaitingForYou from '../src/pages/cycles/distribution/WaitingForYou.jsx';
import { acceptWay, proposalLabel, waitingEyebrow, DISTRIBUTION_OPTION } from '../src/pages/cycles/distribution/distributionAskModel.js';
import { cyclesWrite } from '../src/lib/api/cycles.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { growDistributionAsk } from '../src/lib/api/growDistributionAsk.js';
import { useAskRail, __resetEadwynPanelForTest } from '../src/ui/eadwynPanel.js';

const h = React.createElement;
const p = (uid, kind = 'post', extra = {}) => ({ uid, status: 'proposed', rail_option: DISTRIBUTION_OPTION, payload: { version: 1, project: 7, campaign_uid: null, target: 'form', kind, text: `Synthetic ${kind} ${uid}`, sources: [], ...extra } });
const state = (props) => distributionStates({ canWrite: true, search: '?project_id=7', ...props });
const html = (model, props) => renderToStaticMarkup(h(MemoryRouter, null, h(DistributionStates, { model, ...props })));
const note = (model, key) => model.notes.find((n) => n.key === key);
const byId = (m, id) => m.nodes().filter((n) => m.props(n)?.['data-testid'] === id);
const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
/** The panel tells the header after each decision; the test document has no event target of its own. */
async function mountPanel(el) {
  const m = await mountContracts(el); globalThis.window.dispatchEvent = () => true;
  return m;
}

test('each kind is Safe or One by one exactly as the bulk rule decides', () => {
  assert.deepEqual(['post', 'subject_line', 'newsletter', 'reply', 'ad_creative', 'outreach_email', 'campaign_fields'].map((k) => acceptWay(p('a', k))),
    ['Safe', 'Safe', 'Safe', 'One by one', 'One by one', 'One by one', 'One by one']);
  assert.equal(acceptWay(p('money', 'post', { budget: 1 })), 'One by one');
});

test('an ad creative names its placement as Ads does', () => {
  assert.equal(proposalLabel(p('a', 'ad_creative', { placement: 'google_search_text', creative_field: 'headline' })), 'Ad creative · Google Search · headline');
  assert.equal(proposalLabel(p('a', 'ad_creative', { placement: 'new_place' })), 'Ad creative · new place');
});

test('the eyebrow counts only what was read; loading, unreadable and zero are three things', () => {
  assert.equal(waitingEyebrow(null, false), 'DISTRIBUTION · LOADING');
  assert.equal(waitingEyebrow(null, true), 'DISTRIBUTION · UNREADABLE');
  assert.equal(waitingEyebrow([], false), 'DISTRIBUTION · 0 PROPOSALS');
  assert.equal(waitingEyebrow([p('a')], false), 'DISTRIBUTION · 1 PROPOSAL');
  assert.equal(waitingEyebrow([p('a'), p('b')], false), 'DISTRIBUTION · 2 PROPOSALS');
});

test('the panel draws a chip and a channel name on each row, and bulk sends every safe row fifty at a time', async () => {
  const rows = [p('li', 'post', { channel_uid: 'c1' }), p('gone', 'post', { channel_uid: 'c9' }), p('r', 'reply'), ...Array.from({ length: 50 }, (_, n) => p(`s${n}`, 'subject_line'))];
  const sent = [], kept = [], read = []; let open = rows;
  const api = { proposals: async () => ({ proposals: open }), acceptSafe: async (b) => { sent.push(b.uids); open = open.filter((r) => !b.uids.includes(r.uid)); return { results: b.uids.map((uid) => ({ status: 200, proposal: { uid } })) }; } };
  const readChannels = async (id) => { read.push(id); return { channels: [{ uid: 'c1', name: 'LinkedIn' }] }; };
  const m = await mountPanel(h(WaitingForYou, { projectId: 7, api, readChannels, onAccept: (r) => kept.push(...r) }));
  try {
    await m.flush(); await m.flush();
    const card = (uid) => textOf(byId(m, `distribution-proposal-${uid}`)[0]);
    assert.match(card('li'), /^Post · LinkedInSafe/);
    assert.match(card('gone'), /^PostSafe/, 'a channel that is not in the list is left out, not guessed');
    assert.match(card('r'), /^ReplyOne by one/);
    assert.deepEqual(read, [7]);
    await m.click('Accept all safe (52)'); for (let n = 0; n < 6; n += 1) await m.flush();
    assert.deepEqual(sent.map((s) => s.length), [50, 2]);
    assert.ok(!sent.flat().includes('r'));
    assert.equal(kept.length, 52);
    assert.match(m.text(), /DISTRIBUTION · 1 PROPOSAL/);
  } finally { await m.unmount(); }
});

test('one refusal in an early batch is still said after a later batch succeeds; the foot says what Safe means', async () => {
  let open = Array.from({ length: 51 }, (_, n) => p(`s${n}`)), calls = 0;
  const api = { proposals: async () => ({ proposals: open }), acceptSafe: async (b) => { const bad = calls++ === 0 ? b.uids[0] : null; open = open.filter((r) => r.uid === 's0' || !b.uids.includes(r.uid)); return { results: b.uids.map((uid) => (uid === bad ? { status: 409 } : { status: 200, proposal: { uid } })) }; } };
  const kept = [], m = await mountPanel(h(WaitingForYou, { projectId: 7, api, onAccept: (r) => kept.push(...r) }));
  try {
    await m.flush();
    assert.match(m.text(), /Safe means post copy, subject lines and newsletter draft text only\. Accept places the text; nothing is sent, posted or spent until you press it yourself\./);
    assert.doesNotMatch(m.text(), /Some proposals/);
    await m.click('Accept all safe (51)'); for (let n = 0; n < 6; n += 1) await m.flush();
    assert.equal(calls, 2); assert.equal(kept.length, 50);
    assert.match(m.text(), /Some proposals could not be accepted/);
  } finally { await m.unmount(); }
});

test('a bulk accept that breaks half way says so and reads the rows again', async () => {
  let open = Array.from({ length: 51 }, (_, n) => p(`s${n}`)), calls = 0;
  const api = { proposals: async () => ({ proposals: open }), acceptSafe: async (b) => { if (++calls === 2) throw new Error('PRIVATE'); open = open.slice(50); return { results: b.uids.map((uid) => ({ status: 200, proposal: { uid } })) }; } };
  const m = await mountPanel(h(WaitingForYou, { projectId: 7, api }));
  try {
    await m.flush(); await m.click('Accept all safe (51)'); for (let n = 0; n < 6; n += 1) await m.flush();
    assert.equal(calls, 2);
    assert.match(m.text(), /Some proposals could not be accepted/);
    assert.match(m.text(), /Accept all safe \(1\)/);
    assert.doesNotMatch(m.text(), /PRIVATE/);
  } finally { await m.unmount(); }
});

test('Beehiiv is a known provider, and nothing it was given is called posted', () => {
  assert.equal(note(state({ providerFailure: { failed: true, provider: 'beehiiv' } }), 'provider').text, 'Beehiiv did not answer. Nothing was sent.');
  assert.equal(note(state({ providerFailure: { failed: true, provider: 'linkedin' } }), 'provider').text, 'LinkedIn did not answer. Nothing was posted.');
});

test('budget reached links to the budget step for a writer only; not connected links to Channels', () => {
  const campaign = { uid: 'a b', name: 'Synthetic push', status: 'paused', budget_used_pct: 100 };
  assert.deepEqual(note(state({ campaign }), 'budget').action, { label: 'Change the budget', href: '/grow/distribution/campaigns/new?project_id=7&edit=a%20b&step=budget' });
  assert.equal(note(state({ campaign, search: '' }), 'budget').action.href, '/grow/distribution/campaigns/new?edit=a%20b&step=budget');
  assert.equal(note(state({ campaign, canWrite: false }), 'budget').action, undefined);
  assert.equal(note(state({ campaign: { ...campaign, uid: undefined } }), 'budget').action, undefined);
  const markup = html(state({ campaign, connection: { key: 'linkedin', status: 'not_connected' } }));
  assert.match(markup, /href="\/grow\/distribution\/channels\?project_id=7"[^>]*>Open Channels<\/a>/);
  assert.match(markup, /step=budget"[^>]*>Change the budget<\/a>/);
});

test('AI off, paused and out of tokens leave manual work on and say so', () => {
  const budget = { licence: 'founder', daily_microusd: 0, monthly_microusd: 0, day_spend_microusd: 0, month_spend_microusd: 0, balance_microusd: 0, day_reserved_microusd: 0, month_reserved_microusd: 0, topup_reserved_microusd: 0, held_for_review: [] };
  const off = state({ aiOff: true }), paused = state({ budgetReading: { budget: { ...budget, ai_paused: true } } }), out = state({ budgetReading: { budget } });
  for (const m of [off, paused, out]) assert.deepEqual(m.manual, { disabled: false, reason: null });
  assert.equal(note(off, 'off').text, 'AI is switched off. Everything manual still works.');
  assert.match(html(paused), /<strong>AI is paused for your studio\.<\/strong> Everything manual still works\./);
  assert.equal(out.outOfTokens, true); assert.equal(paused.outOfTokens, false);
});

test('a permission still being read draws no failure; a failed one offers Try again; a reader sees Read only', () => {
  const loading = state({ canWrite: null, permissionState: 'loading' });
  assert.deepEqual(loading.manual, { disabled: true, reason: DISTRIBUTION_COPY.checking });
  assert.deepEqual(loading.notes, []);
  const failed = html(state({ canWrite: null, permissionState: 'unreadable' }), { onRetry() {} });
  assert.match(failed, /could not be verified/); assert.match(failed, /Try again/);
  const reader = html(state({ canWrite: false, permissionState: 'ready' }), { onRetry() {} });
  assert.match(reader, /<\/span>Read only<\/span>/); assert.doesNotMatch(reader, /Try again/);
  const admin = html(state({ canWrite: false, permissionState: 'ready', role: 'admin' }));
  assert.match(admin, /is-amber/); assert.doesNotMatch(admin, /<\/span>Read only<\/span>/);
});

test('a plan lock gives its reason once', () => {
  const markup = html(state({ requiredTier: 'growth', user: { role: 'founder', subscription_tier: 'free' } }));
  assert.equal(markup.match(/part of the Growth plan/g).length, 1);
});

test('the mounted header reads Reporting, Ask, New campaign; it retries a failed permission and names empty tokens', async () => {
  const saved = { proposals: growDistributionAsk.proposals, permission: cyclesWrite.formOptions, mine: aiBudgetApi.mine, topUp: aiBudgetApi.topUp };
  const budget = { licence: 'founder', daily_microusd: 0, monthly_microusd: 0, day_spend_microusd: 0, month_spend_microusd: 0, balance_microusd: 0, day_reserved_microusd: 0, month_reserved_microusd: 0, topup_reserved_microusd: 0, held_for_review: [] };
  let reads = 0, settle;
  growDistributionAsk.proposals = async () => { throw new Error('PRIVATE'); };
  cyclesWrite.formOptions = () => { reads += 1; return reads === 1 ? new Promise((_, no) => { settle = no; }) : Promise.resolve({ can_write: true }); };
  aiBudgetApi.mine = async () => budget; aiBudgetApi.topUp = async () => ({});
  function Rail() { useAskRail(true, 'Founder · Grow · Distribution', 'Distribution'); return null; }
  __resetEadwynPanelForTest();
  const m = await mountContracts(h(React.Fragment, null, h(Rail), h(DistributionTabs, { search: '?project_id=7', role: 'founder', action: { label: '+ New campaign', href: '/new' } }, 'Manual work')));
  try {
    await m.flush();
    assert.doesNotMatch(m.text(), /could not be verified/, 'nothing has failed yet');
    await React.act(async () => settle(new Error('PRIVATE'))); await m.flush();
    assert.match(m.text(), /could not be verified/);
    await m.click('Try again'); await m.flush();
    assert.equal(reads, 2); assert.doesNotMatch(m.text(), /could not be verified/);
    const text = m.text();
    assert.ok(text.indexOf('Reporting') < text.indexOf('No AI tokens left this month.') && text.indexOf('No AI tokens left this month.') < text.indexOf('+ New campaign'), text);
    assert.match(text, /Add tokens/); assert.match(text, /Manual work/);
    assert.doesNotMatch(text, /waiting|PRIVATE/, 'an unread count draws no chip');
  } finally { await m.unmount(); Object.assign(growDistributionAsk, { proposals: saved.proposals }); cyclesWrite.formOptions = saved.permission; Object.assign(aiBudgetApi, { mine: saved.mine, topUp: saved.topUp }); __resetEadwynPanelForTest(); }
});

test('while the ventures are still being read the page says nothing about write access', async () => {
  // CycleRoute mounts the tabs with no venture and no `project_id` until its ventures read answers: every first load.
  const m = await mountContracts(h(DistributionTabs, { search: '', projectId: null, loading: true, role: 'founder' }));
  try {
    await m.flush();
    assert.doesNotMatch(m.text(), /could not be verified/, 'nothing has failed: nothing was asked yet');
  } finally { await m.unmount(); }
});
