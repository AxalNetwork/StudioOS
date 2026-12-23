/** #10819 (D10819): one asset row per channel, the Assets gate, one Needs you card, sourced spend and the drawn errors. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import * as model from '../src/pages/cycles/distribution/campaignModel.js';
import { CampaignDetail } from '../src/pages/cycles/distribution/CampaignSheet.jsx';
import { CampaignStep, ScheduleReview } from '../src/pages/cycles/distribution/CampaignSteps.jsx';
import NewCampaignPage from '../src/pages/cycles/distribution/NewCampaignPage.jsx';
import CampaignsTab, { CampaignsNeedYou } from '../src/pages/cycles/distribution/CampaignsTab.jsx';
import { mountContracts } from './_contracts_dom.mjs';
import { __resetEadwynPanelForTest } from '../src/ui/eadwynPanel.js';

const h = React.createElement;
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const originalDispatch = globalThis.dispatchEvent; globalThis.dispatchEvent = () => true;
test.after(() => { globalThis.dispatchEvent = originalDispatch; });
const CHANNELS = [{ uid: 'li', name: 'LinkedIn', kind: 'organic' }, { uid: 'news', name: 'Newsletter', kind: 'newsletter' }];
const draftOf = (over = {}) => ({ ...model.emptyDraft(), name: 'Spring', goal: 'demos', audience_kind: 'none', utm_campaign: 'spring', channels: CHANNELS, ...over });
const proposal = (uid, channel_uid, text, over = {}) => ({ uid, status: 'proposed', rail_option: 'draft:distribution', payload: { version: 1, project: 7, campaign_uid: null, target: 'form', kind: 'post', channel_uid, text, sources: [], ...over } });

test('Assets holds Continue until each channel has a piece or is skipped, and names how many are not decided', () => {
  assert.match(model.stepReason(4, draftOf()), /: 2 channels not decided\.$/);
  assert.match(model.stepReason(4, draftOf({ assets: { li: 'A post' } })), /: 1 channel not decided\.$/);
  assert.match(model.stepReason(4, draftOf({ assets: { li: '   ' }, skipped: { news: true } })), /: 1 channel not decided\.$/);
  assert.equal(model.stepReason(4, draftOf({ assets: { li: 'A post' }, skipped: { news: true } })), null);
  assert.equal(model.stepReason(4, draftOf({ channels: [] })), null);
  const linked = { links: [{ kind: 'content_item', uid: 'a', channel_uid: 'li' }, { kind: 'content_item', uid: 'b', channel: { uid: 'news' } }] };
  assert.equal(model.stepReason(4, draftOf(linked)), null, 'a linked piece decides its own channel');
  assert.match(model.stepReason(4, draftOf({ links: [{ kind: 'publish_draft', uid: 'a' }] })), /2 channels/, 'a piece with no channel decides none');
  assert.match(model.stepReason(4, draftOf({ creatives: { 'google_search_text:body': { channel_uid: 'li', text: '' } } })), /2 channels/);
});

test('a proposal belongs to its own channel and never decides it', () => {
  const rows = [proposal('a', 'li', 'x'), proposal('b', 'news', 'x'), proposal('c', 'li', 'x', { target: 'campaign' }), { ...proposal('d', 'li', 'x'), status: 'accepted' }];
  assert.deepEqual(model.channelProposals(rows, 'li').map((p) => p.uid), ['a']);
  const out = html(h(CampaignStep, { step: 4, draft: draftOf(), proposals: rows, options: {}, onChange() {} }));
  assert.match(out, /aria-label="LinkedIn asset" data-state="proposal"/);
  assert.equal(out.match(/data-testid="distribution-proposal-/g).length, 2, 'each row draws only its own open proposal');
  assert.match(html(h(CampaignStep, { step: 4, draft: draftOf(), proposals: false, options: {}, onChange() {} })), /Unreadable: waiting drafts could not be read/);
});

test('Needs you is one card with four kinds; an unreadable count says so and a zero draws no row', () => {
  const campaigns = [{ uid: 'a', name: 'Waitlist', status: 'draft', utm_campaign: null }, { uid: 'b', name: 'Launch', status: 'paused', utm_campaign: 'l', budget_used_pct: 100 }, { uid: 'c', name: 'Fine', status: 'active', utm_campaign: 'f', budget_used_pct: 100 }];
  const card = (props) => html(h(CampaignsNeedYou, { search: '?project_id=7', ...props }));
  const full = card({ campaigns, replies: { state: 'ready', count: 4 }, due: { state: 'ready', rows: [{ state: 'due' }, { state: 'waiting' }] } });
  assert.equal(full.match(/<section/g).length, 1);
  assert.deepEqual([...full.matchAll(/cm-tag">([A-Z]+)/g)].map((m) => m[1]), ['UTM', 'BUDGET', 'REPLIES', 'SEQUENCE']);
  assert.match(full, /4 replies wait\./); assert.match(full, /1 step due\./);
  assert.match(full, /new\?project_id=7&amp;edit=b&amp;step=budget/);
  const broken = card({ unreadable: true, replies: { state: 'unreadable' }, due: { state: 'unreadable' } });
  assert.match(broken, /Unreadable: campaigns that need/); assert.match(broken, /Unreadable: replies could not be counted/); assert.match(broken, /Unreadable: due sequence steps could not be counted/);
  assert.equal(card({ replies: { state: 'ready', count: 0 }, due: { state: 'ready', rows: [] } }), '');
  assert.equal(card({ replies: { state: 'loading', count: null }, due: { state: 'loading', rows: null } }), '');
});

test('a filter keeps the search box and never hides what needs you', async () => {
  const reads = []; let release;
  const api = { campaigns: (pid, f) => { reads.push(f); return f.status === 'ended' ? new Promise((r) => { release = () => r({ campaigns: [], counts: { all: 1 } }); }) : Promise.resolve({ campaigns: [{ uid: 'a', name: 'Waitlist', status: 'draft', goal: 'signups', utm_campaign: null, channels: [], items: {} }], counts: { all: 1 } }); } };
  const m = await mountContracts(h(CampaignsTab, { projectId: 7, role: 'founder', api, readPermission: async () => ({ can_write: true }), inboxApi: { unread: async () => { throw new Error('down'); } }, sequencesApi: { due: async () => ({ rows: [{ state: 'due' }] }) } }), '/grow/distribution/campaigns?project_id=7');
  try {
    await m.flush(); await m.flush();
    assert.match(m.text(), /Unreadable: replies could not be counted/); assert.match(m.text(), /1 step due/);
    const ended = m.nodes().find((n) => m.props(n)?.role === 'radio' && m.props(n).children?.[0] === 'Ended');
    await act(async () => { m.props(ended).onClick(); }); await m.flush();
    assert.match(m.text(), /Loading campaigns/);
    assert.ok(m.nodes().some((n) => n.tagName === 'INPUT' && m.props(n)?.type === 'search'), 'the search box stays while the list loads');
    await act(async () => { release(); }); await m.flush();
    assert.match(m.text(), /No campaigns match/); assert.match(m.text(), /Waitlist has no UTM tag/);
  } finally { await m.unmount(); }
});

test('the sheet names who recorded the spend, the budget type, and an unreadable spend', () => {
  const spend = (over) => model.channelSpend({ spend_cents: 32000, spend_source: 'mercury', ...over });
  assert.equal(spend(), '$320 · Mercury'); assert.equal(spend({ spend_source: 'manual' }), '$320 · Manual'); assert.equal(spend({ spend_source: 'mixed' }), '$320 · Mercury and Manual');
  assert.equal(spend({ spend_cents: 0, spend_source: 'manual' }), '$0 · Manual');
  assert.equal(spend({ spend_cents: null, spend_source: null, spend_reason: 'Not recorded: no spend entered for these months' }), 'Not recorded');
  assert.equal(spend({ spend_cents: null, spend_reason: 'Unreadable: channel spend could not be read' }), 'Unreadable');
  const out = html(h(CampaignDetail, { canWrite: true, campaign: { status: 'active', goal: 'demos', utm_campaign: 's', channels: [{ uid: 'g', name: 'Google Search', planned_budget_cents: 4000, budget_type: 'daily', spend_cents: 32000, spend_source: 'mercury' }] } }));
  assert.match(out, /\$40 a day/); assert.match(out, /\$320 · Mercury/); assert.match(out, /Contacts tagged.*lifetime/);
  assert.equal(model.plannedBudget(null, 'daily'), 'Not set');
});

test('the drawn errors, and a schedule that says what each channel gets', () => {
  const out = html(h(CampaignStep, { step: 3, draft: draftOf({ starts_on: '2027-01-15', ends_on: '2027-01-10', channels: [{ ...CHANNELS[0], starts_on: '2027-01-02', ends_on: '2027-01-01' }, CHANNELS[1]] }), options: {} }));
  assert.equal(out.match(/The end date is before the start date\./g).length, 2);
  assert.match(html(h(CampaignStep, { step: 2, draft: draftOf({ utm_conflict: true }), options: {} })), /This UTM tag is already used by another campaign of this venture/);
  const plan = html(h(ScheduleReview, { draft: draftOf({ assets: { li: 'A post' }, skipped: { news: true }, starts_on: '2027-01-05', ends_on: '2027-01-31', channels: [{ ...CHANNELS[0], amount: '400', budget_type: 'lifetime' }, CHANNELS[1]] }), options: {} }));
  assert.match(plan, /LinkedIn<\/th><td>Text in this plan<\/td><td>5 Jan to 31 Jan<\/td><td>\$400 lifetime/);
  assert.match(plan, /Newsletter<\/th><td>Skipped/);
});

test('a proposal is decided in its row: accept fills the text, a failed decision keeps it, skip frees Continue, and Schedule only drafts', async () => {
  const rows = [proposal('a', 'li', 'A day a week back.'), proposal('b', 'news', 'This month.')], decided = [], writes = []; let fail = true, runs = 0;
  const askApi = { quote: async () => ({ estimate: { hold_microusd: 400000, model: 'fixture' } }), run: async () => { runs += 1; return { proposals: rows, receipt: { held_microusd: 400000, charged_microusd: 120000 } }; }, proposals: async () => ({ proposals: [] }),
    decide: async (uid, b) => { decided.push([uid, b.decision]); if (fail) { fail = false; throw new Error('down'); } return { proposal: { ...rows.find((p) => p.uid === uid), status: 'accepted' } }; } };
  const api = { campaign: async (pid, body) => { writes.push(['create', body]); return { uid: 'plan' }; }, campaignUpdate: async (...a) => writes.push(['update', a[2]]), campaignChannel: async () => {}, campaignItem: async () => {} };
  const publish = { createDraft: async (b) => { writes.push(['draft', b.text]); return { uid: `d${writes.length}` }; }, saveDraft: async () => {} };
  const m = await mountContracts(h(NewCampaignPage, { projectId: 7, role: 'founder', api, publish, askApi, loadOptions: async () => ({ can_write: true, channels: CHANNELS, segments: [], pieces: [], drafts: [] }) }), '/grow/distribution/campaigns/new?project_id=7');
  const settle = async () => { for (let i = 0; i < 5; i += 1) await m.flush(); };
  const row = (name) => m.nodes().find((n) => m.props(n)?.['aria-label'] === `${name} asset`);
  const press = async (name, label) => { const find = (n) => n.tagName === 'BUTTON' && [].concat(m.props(n)?.children ?? '').join('') === label ? n : (n.childNodes || []).map(find).find(Boolean); await act(async () => { m.props(find(row(name))).onClick(); }); await settle(); };
  const next = () => m.props(m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.children === 'Continue'));
  try {
    await settle(); await m.fill('Name', 'Spring'); await m.click('DemosBooked demos'); await m.click('Continue'); await m.click('No segmentPlan without a defined audience'); await m.click('Continue');
    for (const box of m.nodes().filter((n) => n.tagName === 'INPUT' && m.props(n)?.type === 'checkbox')) await act(async () => { m.props(box).onChange(); });
    await m.click('Continue'); await m.click('Continue'); await settle();
    assert.equal(next().disabled, true); assert.match(m.text(), /2 channels not decided/);
    await m.click('Ask Eadwyn to draft for each channel'); await settle();
    const run = m.nodes().filter((n) => n.tagName === 'BUTTON' && m.props(n)?.children === 'Ask Eadwyn to draft for each channel').at(-1);
    await act(async () => { m.props(run).onClick(); }); await settle();
    assert.equal(runs, 1); assert.equal(m.nodes().some((n) => m.props(n)?.['data-testid'] === 'distribution-ask'), false, 'the Ask closes once its drafts exist');
    assert.match(m.text(), /Charged \$0\.12 of \$0\.40? held/);
    assert.equal(m.props(row('LinkedIn'))['data-state'], 'proposal'); assert.equal(next().disabled, true, 'a proposal decides nothing');
    await press('LinkedIn', 'Accept');
    assert.match(m.text(), /could not be decided/); assert.equal(m.props(row('LinkedIn'))['data-state'], 'proposal');
    await m.click('Save draft'); await settle(); assert.equal(m.props(row('LinkedIn'))['data-state'], 'proposal', 'a draft asked for before the first save stays decidable after it');
    await press('LinkedIn', 'Accept');
    assert.equal(m.props(row('LinkedIn'))['data-state'], 'piece'); assert.match(m.text(), /Not saved/); assert.match(m.text(), /1 channel not decided/);
    await press('Newsletter', 'Skip Newsletter');
    assert.equal(next().disabled, false); assert.match(m.text(), /The skip is not saved/);
    await press('Newsletter', 'Undo skip'); assert.equal(next().disabled, true); await press('Newsletter', 'Skip Newsletter');
    await m.click('Save draft'); await settle(); assert.match(m.text(), /Saved/); assert.doesNotMatch(m.text(), /Not saved/);
    await m.click('Continue'); assert.match(m.text(), /1 accepted · 1 waiting/); await m.click('Schedule'); await settle();
    assert.deepEqual(decided, [['a', 'accept'], ['a', 'accept']]);
    assert.deepEqual(writes.filter((w) => w[0] === 'draft'), [['draft', 'A day a week back.']]);
    assert.ok(writes.filter((w) => w[0] !== 'draft').every((w) => w[1].status === undefined), 'nothing is activated');
  } finally { await m.unmount(); __resetEadwynPanelForTest(); }
});
