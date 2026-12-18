/**
 * D6257-p2 (#6257) — the investor Network Overview and the states D6257 left
 * unbuilt: NW12 (figures, ties needing attention, reminders), NW12.1 (the empty
 * book with Add person), NW2.3 (Import contacts, drawn disabled until #7674),
 * NW6 (refusals: a support session, a role without asks, a 403 on the shared
 * relationship reads), NW7 (no credits, quota unreadable, quota used up), the
 * loading state, and the 390 px phone layout. Every read is stubbed.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/investor_network_overview_6257.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import { relationshipsApi } from '../src/lib/api/relationships.js';
import {
  attentionTies, bookIsEmpty, figureNote, figureValue, firstExpiry, nextQuarter, overviewFigures,
} from '../src/pages/investor/investorNetworkOverviewModel.js';
import { readRefusal } from '../src/pages/relationships/relationshipsModel.js';

const restoreDoc = installDocument();
const { default: InvestorNetworkOverview, AsksLine } = await import('../src/pages/investor/InvestorNetworkOverview.jsx');
const { default: InvestorNetworkWorkspace } = await import('../src/pages/investor/InvestorNetworkWorkspace.jsx');
const { default: IntroductionsDesk } = await import('../src/pages/relationships/IntroductionsDesk.jsx');
const { default: WhoKnowsStrip } = await import('../src/pages/relationships/WhoKnowsStrip.jsx');
restoreDoc();

const h = React.createElement;
const textOf = (node) => (!node ? '' : node.nodeType === 3 ? node.textContent || ''
  : node.childNodes?.length ? node.childNodes.map(textOf).join('') : node.textContent || '');
const propsOf = (node) => Object.entries(node).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
const flushOnce = () => act(async () => { await new Promise((r) => setImmediate(r)); });

async function render(element, { before } = {}) {
  const restore = installDocument();
  before?.();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/network'] }, element)); });
  await flushOnce();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const byTestId = (id) => nodes().find((n) => n.nodeType === 1 && propsOf(n)['data-testid'] === id) || null;
  const button = (label) => nodes().find((n) => n.nodeName === 'BUTTON' && textOf(n).trim() === label) || null;
  return {
    text: () => textOf(container), byTestId, button,
    click: async (node) => { assert.ok(node, 'nothing to click'); await act(async () => propsOf(node).onClick?.({ preventDefault() {} })); await flushOnce(); },
    submit: async (node) => { assert.ok(node, 'nothing to submit'); await act(async () => propsOf(node).onSubmit?.({ preventDefault() {} })); await flushOnce(); },
    type: async (node, value) => { assert.ok(node, 'nothing to type into'); await act(async () => propsOf(node).onChange?.({ target: { value } })); },
    async done() { await act(async () => root.unmount()); restore(); },
  };
}

function stub(target, impl) {
  const original = {};
  for (const [k, fn] of Object.entries(impl)) { original[k] = target[k]; target[k] = fn; }
  return () => Object.assign(target, original);
}

const NOW = Date.parse('2026-11-20T12:00:00Z');
const tie = (id, name, last = null) => ({ id, relationship_type: 'co_investor', last_interaction_at: last, other: { id: 100 + id, name, role: 'investor' } });
const rem = (uid, relationshipId, remindAt, over = {}) => ({ uid, relationship_id: relationshipId, remind_at: remindAt, done: false, note: `Note ${uid}`, ...over });
const personName = (row) => row?.other?.name || 'Not recorded';
const refused = (message) => Object.assign(new Error('refused'), { status: 403, data: message ? { message } : {} });

/* ------------------------------------------------------------------ the model */

// Mutation checked: an unreadable figure given value 0 (fails); a loading figure drawn as "0" (fails);
// a non-pending match counted (fails); a tie with no touch counted cold (fails).
test('NW12 model: a figure is a number only once its read answered; an unread source is never 0', () => {
  const loading = overviewFigures({ relationships: null, reminders: null, propositions: null, now: NOW });
  assert.deepEqual(loading.map((f) => [f.key, f.state, f.value]), [['ties', 'loading', null], ['cold', 'loading', null], ['due', 'loading', null], ['matches', 'loading', null]]);
  assert.deepEqual(loading.map(figureValue), ['…', '…', '…', '…']);
  assert.equal(figureNote(loading[0]), 'Reading…');

  const failed = overviewFigures({ relationships: [], relationshipsError: 'down', reminders: [], remindersError: 'down', propositions: [], introductionsError: 'down', now: NOW });
  assert.ok(failed.every((f) => f.state === 'unreadable' && f.value === null), 'a failed read carried a value');
  assert.deepEqual(failed.map(figureValue), ['?', '?', '?', '?']);
  assert.equal(figureNote(failed[2]), 'Could not be read. This is not zero.');

  const ready = overviewFigures({
    relationships: [tie(1, 'Eva', '2026-08-01T00:00:00Z'), tie(2, 'Hugo', '2026-11-10T00:00:00Z'), tie(3, 'Ada')],
    reminders: [rem('a', 1, '2026-11-19'), rem('b', 2, '2026-12-10'), rem('c', 3, '2026-11-01', { done: true })],
    propositions: [{ status: 'pending', expires_at: '2026-11-30T00:00:00Z' }, { status: 'pending', expires_at: '2026-11-25' }, { status: 'accepted' }],
    now: NOW,
  });
  assert.deepEqual(ready.map((f) => [f.key, f.value]), [['ties', 3], ['cold', 1], ['due', 1], ['matches', 2]]);
  assert.match(ready[3].sub, /first expires 2026-11-25$/);
  assert.equal(ready[0].href, '/network/relationships');
  assert.equal(ready[3].href, '/network/introductions');
  assert.equal(firstExpiry([{ status: 'accepted', expires_at: '2026-01-01' }]), null);
});

// Mutation checked: due reminders not sorted first (fails); a tie listed twice for two reminders (fails);
// an unread book returned as [] (fails); Q4 rolled into the same year (fails); an empty book claimed on a failed read (fails).
test('NW12 model: ties needing attention, the next quarter, and the empty book', () => {
  assert.equal(attentionTies(null, [], { now: NOW }), null);
  const rows = [tie(1, 'Eva', '2026-08-01T00:00:00Z'), tie(2, 'Hugo', '2026-11-10T00:00:00Z'), tie(3, 'Ada')];
  const list = attentionTies(rows, [rem('a', 2, '2026-11-18'), rem('b', 2, '2026-11-19')], { now: NOW });
  assert.deepEqual(list.map((x) => [x.row.id, x.cold, x.reminder?.uid || null]), [[2, false, 'a'], [1, true, null]]);
  assert.deepEqual(attentionTies(rows, null, { now: NOW }).map((x) => x.row.id), [1]);

  assert.deepEqual(nextQuarter('Q4 2026'), { label: 'Q1 2027', starts: '2027-01-01' });
  assert.deepEqual(nextQuarter('Q2 2027'), { label: 'Q3 2027', starts: '2027-07-01' });
  assert.equal(nextQuarter('this quarter'), null);

  assert.equal(bookIsEmpty([], ''), true);
  assert.equal(bookIsEmpty([], 'down'), false);
  assert.equal(bookIsEmpty(null, ''), false);
});

// Mutation checked: a 500 read as a refusal (fails); the server's message dropped (fails).
test('NW6 model: only a 403 is a refusal, and it says the server’s words', () => {
  assert.equal(readRefusal(refused('A support session cannot read or change a member’s shared relationships.')), 'A support session cannot read or change a member’s shared relationships.');
  assert.equal(readRefusal(refused()), 'This was refused.');
  assert.equal(readRefusal(Object.assign(new Error('x'), { status: 500 })), null);
  assert.equal(readRefusal(null), null);
});

/* ------------------------------------------------------------------ the Overview */

const overview = (over = {}) => h(InvestorNetworkOverview, {
  relationships: null, reminders: null, propositions: null, quota: { status: 'loading', value: null },
  personName, now: NOW, timeZone: 'UTC', onRetry() {}, onQuotaRetry() {}, ...over,
});

// The missing loading-state test (D6257 left it unwritten).
// Mutation checked: figures drawn "0" while loading (fails); the attention list drawn empty while loading (fails);
// the reminders drawn "No reminder is due" while loading (fails); the empty book shown before the read answers (fails).
test('NW12 loading: every figure reads …, the lists say Loading, and nothing claims an empty book', async () => {
  const page = await render(overview());
  try {
    for (const key of ['ties', 'cold', 'due', 'matches']) {
      assert.equal(textOf(page.byTestId(`overview-figure-${key}-value`)), '…', `${key} drew a number while loading`);
      assert.equal(propsOf(page.byTestId(`overview-figure-${key}`))['aria-busy'], 'true');
    }
    assert.ok(page.byTestId('overview-attention-loading'), 'ties needing attention not loading');
    assert.equal(page.byTestId('overview-attention-empty'), null);
    assert.ok(page.byTestId('overview-reminders-loading'), 'reminders not loading');
    assert.equal(page.byTestId('overview-reminders-none-due'), null);
    assert.equal(page.byTestId('overview-empty'), null, 'the empty book shown before the read answered');
    assert.ok(page.byTestId('overview-asks-loading'), 'the asks line not loading');
  } finally { await page.done(); }
});

// Mutation checked: Done not wired to the reminder (fails); unreadable reminders drawn as none due (fails);
// the cold tie dropped from attention (fails).
test('NW12: figures link to their records, attention lists the ties, reminders are grouped and Done works', async () => {
  const done = [];
  const page = await render(overview({
    relationships: [tie(1, 'Eva Example', '2026-08-01T00:00:00Z'), tie(2, 'Hugo Example', '2026-11-10T00:00:00Z')],
    reminders: [rem('a', 2, '2026-11-19'), rem('b', 1, '2026-12-10')],
    propositions: [{ status: 'pending' }],
    quota: { status: 'ready', value: { tier: 'pro', quarter: 'Q4 2026', used: 1, cap: 3, remaining: 2 } },
    onReminderDone: (uid) => done.push(uid),
  }));
  try {
    assert.deepEqual(['ties', 'cold', 'due', 'matches'].map((k) => textOf(page.byTestId(`overview-figure-${k}-value`))), ['2', '1', '1', '1']);
    assert.equal(propsOf(page.byTestId('overview-figure-matches')).href, '/network/introductions');
    assert.ok(page.byTestId('overview-attention-1') && page.byTestId('overview-attention-2'), 'a tie needing attention is missing');
    assert.match(textOf(page.byTestId('overview-attention-2')), /Reminder “Note a” due/);
    assert.match(textOf(page.byTestId('overview-reminders-due')), /Note a.*Hugo Example/);
    assert.match(textOf(page.byTestId('overview-reminders-upcoming')), /Note b.*Eva Example/);
    assert.match(textOf(page.byTestId('overview-asks-line')), /2 of 3 asks left this quarter \(Q4 2026\)/);
    assert.equal(page.byTestId('overview-asks-tiers'), null, 'Compare tiers offered with asks left');
    await page.click(page.byTestId('overview-reminder-done-a'));
    assert.deepEqual(done, ['a']);
  } finally { await page.done(); }

  const failed = await render(overview({ relationships: [tie(1, 'Eva Example', '2026-08-01T00:00:00Z')], reminders: [], remindersError: 'down', propositions: [] }));
  try {
    assert.ok(failed.byTestId('overview-reminders-unreadable'), 'unreadable reminders not said');
    assert.equal(failed.byTestId('overview-reminders-none-due'), null, 'unreadable reminders drawn as none due');
    assert.equal(textOf(failed.byTestId('overview-figure-due-value')), '?');
    assert.ok(failed.byTestId('overview-attention-1'), 'the cold tie dropped when reminders failed');
    assert.ok(failed.byTestId('overview-attention-reminders-unread'));
  } finally { await failed.done(); }
});

// Mutation checked: Add person not calling partnerBookAdd (fails); Import contacts enabled (fails);
// an empty name sent to the server (fails); a failed add claimed as saved (fails).
test('NW12.1 and NW2.3: the empty book offers Add person, which writes the partner book; Import contacts is off with its reason', async () => {
  const sent = [];
  let fail = false;
  const restore = stub(api, { partnerBookAdd: async (body) => { if (fail) throw Object.assign(new Error('x'), { data: { message: 'Name is required.' } }); sent.push(body); return { id: 9 }; } });
  let refreshed = 0;
  const page = await render(overview({ relationships: [], reminders: [], propositions: [], onRetry: () => { refreshed += 1; } }));
  try {
    assert.ok(page.byTestId('overview-empty'), 'the empty book is not drawn');
    const importBtn = page.byTestId('overview-import-contacts');
    assert.equal(propsOf(importBtn).disabled, true, 'Import contacts is offered');
    assert.match(textOf(page.byTestId('overview-import-reason')), /#7674/);
    await page.click(page.byTestId('overview-add-person'));
    await page.submit(page.byTestId('overview-add-person-form'));
    assert.deepEqual(sent, [], 'an empty name was sent');
    assert.match(textOf(page.byTestId('overview-add-error')), /A name is needed/);
    await page.type(page.byTestId('overview-add-name'), '  Lena Example ');
    await page.type(page.byTestId('overview-add-email'), 'lena@example.test');
    await page.submit(page.byTestId('overview-add-person-form'));
    assert.deepEqual(sent, [{ name: 'Lena Example', email: 'lena@example.test', role_title: null, organization: null }]);
    assert.ok(page.byTestId('overview-add-saved'), 'the add is not confirmed');
    assert.equal(refreshed, 1, 'the book was not read again');

    fail = true;
    await page.click(page.byTestId('overview-add-person'));
    await page.type(page.byTestId('overview-add-name'), 'Ivo Example');
    await page.submit(page.byTestId('overview-add-person-form'));
    assert.equal(textOf(page.byTestId('overview-add-error')), 'Name is required.');
    assert.equal(page.byTestId('overview-add-saved'), null, 'a failed add claimed as saved');
  } finally { await page.done(); restore(); }

  const failed = await render(overview({ relationships: [], relationshipsError: 'down', reminders: [], propositions: [] }));
  try { assert.equal(failed.byTestId('overview-empty'), null, 'a failed read drawn as an empty book'); } finally { await failed.done(); }
});

// Mutation checked: Done enabled during a support session (fails); Add person enabled (fails); the banner missing (fails).
test('NW6: a support session says so and turns every write on the Overview off', async () => {
  const page = await render(overview({
    relationships: [], reminders: [rem('a', 1, '2026-11-19')], propositions: [], supportSession: { actorName: 'Rae HQ' },
  }));
  try {
    assert.match(textOf(page.byTestId('overview-support-session')), /Rae HQ \(HQ\) is viewing this account/);
    assert.equal(propsOf(page.byTestId('overview-add-person')).disabled, true, 'Add person on in a support session');
    assert.equal(propsOf(page.byTestId('overview-add-person'))['aria-describedby'], 'overview-writes-off');
  } finally { await page.done(); }
  const withTies = await render(overview({
    relationships: [tie(1, 'Eva Example', '2026-11-10T00:00:00Z')], reminders: [rem('a', 1, '2026-11-19')], propositions: [], supportSession: { actorName: null },
  }));
  try { assert.equal(propsOf(withTies.byTestId('overview-reminder-done-a')).disabled, true, 'Done on in a support session'); } finally { await withTies.done(); }
});

// Mutation checked: a used-up quota without the next quarter (fails); Compare tiers missing (fails);
// an unreadable quota drawn as 0 left (fails); Try again not wired (fails).
test('NW7 on the Overview: the asks line used up, unreadable, and hidden for a role without asks', async () => {
  let retried = 0;
  const used = await render(h(AsksLine, { quota: { status: 'ready', value: { quarter: 'Q4 2026', used: 3, cap: 3, remaining: 0 } } }));
  try {
    assert.equal(textOf(used.byTestId('overview-asks-next')), 'Q1 2027 starts 2027-01-01');
    assert.equal(propsOf(used.byTestId('overview-asks-tiers')).href, '/pricing');
  } finally { await used.done(); }
  const bad = await render(h(AsksLine, { quota: { status: 'unreadable', value: null }, onRetry: () => { retried += 1; } }));
  try {
    assert.doesNotMatch(bad.text(), /\b0\b/, 'an unreadable quota drawn as 0');
    await bad.click(bad.byTestId('overview-asks-retry'));
    assert.equal(retried, 1);
  } finally { await bad.done(); }
  const none = await render(h(AsksLine, { quota: null }));
  try { assert.equal(none.text(), '', 'a role without asks shown an asks line'); } finally { await none.done(); }
});

/* ------------------------------------------------------------------ the page */

const NETWORK = ['partnerRelationships', 'partnerSummary', 'introPropositions', 'listIntroductions', 'partnerReminders', 'introductionsQuota', 'introductionsRequest', 'partnerReminderDone'];
async function mountPage(zone, overrides = {}, opts = {}) {
  const calls = [];
  const defaults = {
    partnerRelationships: async () => [],
    partnerSummary: async () => ({}),
    introPropositions: async () => ({ propositions: [], credits: { balance: 2 } }),
    listIntroductions: async () => ({ introductions: [] }),
    partnerReminders: async () => ({ items: [] }),
    introductionsQuota: async () => ({ used: 1, cap: 3, remaining: 2 }),
    introductionsRequest: async () => ({ ok: true }),
    partnerReminderDone: async () => ({}),
  };
  const restore = stub(api, Object.fromEntries(NETWORK.map((k) => [k, (...a) => { calls.push(k); return (overrides[k] || defaults[k])(...a); }])));
  const restoreRel = stub(relationshipsApi, { whoKnows: async () => ({ people: [] }), introRequests: async () => ({ sent: [], received: [] }), sharing: async () => ({ teams: [] }), summary: async () => ({}) });
  const page = await render(h(InvestorNetworkWorkspace, { embedded: true, zone, role: opts.role || 'investor', zoneFilters: () => [] }), opts);
  return { ...page, calls, async done() { await page.done(); restore(); restoreRel(); } };
}

// Mutation checked: the zero-credit state missing (fails); used-up quota without Compare tiers (fails);
// an unreadable quota with no Try again (fails); a 403 on asks drawn as "unavailable" (fails).
test('NW7 and NW6 on the Introductions zone: no credits, quota used up or unreadable, asks refused for the role', async () => {
  const zero = await mountPage('introductions', {
    introPropositions: async () => ({ propositions: [], credits: { balance: 0 } }),
    introductionsQuota: async () => ({ quarter: 'Q4 2026', used: 3, cap: 3, remaining: 0 }),
  });
  try {
    assert.ok(zero.byTestId('intro-credit-zero'), 'no credits is not said');
    assert.equal(propsOf(zero.byTestId('intro-credit-referrals')).href, '/referrals');
    assert.match(textOf(zero.byTestId('asks-quota-used')), /used all 3 asks for Q4 2026\. Q1 2027 starts 2027-01-01\./);
    assert.equal(propsOf(zero.byTestId('asks-quota-tiers')).href, '/pricing');
  } finally { await zero.done(); }

  let quotaReads = 0;
  const bad = await mountPage('introductions', {
    introductionsQuota: async () => { quotaReads += 1; throw new Error('down'); },
    listIntroductions: async () => { throw refused(); },
  });
  try {
    assert.ok(bad.byTestId('asks-quota-unreadable'), 'an unreadable quota is not said');
    const before = quotaReads;
    await bad.click(bad.byTestId('asks-quota-retry'));
    assert.equal(quotaReads, before + 1, 'Try again did not read the quota');
    assert.match(bad.text(), /Your role cannot open introduction asks/);
    assert.doesNotMatch(bad.text(), /Your recorded asks are unavailable/);
  } finally { await bad.done(); }
});

// Mutation checked: the Overview mounted on a zone (fails); the support guard ignored by the page (fails).
test('NW12 and NW6 on the page: the Overview shows only on the overview, and a support session turns its writes off', async () => {
  const zone = await mountPage('relationships');
  try { assert.equal(zone.byTestId('investor-network-overview'), null, 'the Overview drawn on a zone'); } finally { await zone.done(); }

  const support = await mountPage(undefined, {
    partnerRelationships: async () => [tie(1, 'Eva Example', '2026-11-10T00:00:00Z')],
    partnerReminders: async () => ({ items: [rem('a', 1, '2000-01-01')] }),
  }, {
    before: () => localStorage.setItem('supportSession', JSON.stringify({ actor_name: 'Rae HQ', expires_at: '2999-01-01T00:00:00.000Z' })), // D5614: a fixed future end, not the real clock
  });
  try {
    assert.ok(support.byTestId('investor-network-overview'), 'no Overview on the overview');
    assert.ok(support.byTestId('overview-support-session'), 'the page did not pass the support session');
    assert.equal(propsOf(support.byTestId('overview-reminder-done-a')).disabled, true, 'Done on in a support session');
    assert.equal(support.calls.includes('partnerReminderDone'), false);
  } finally { await support.done(); }
});

// Mutation checked: a 403 drawn as the generic error (fails); the server's message dropped (fails).
test('NW6: the team desk and Who knows them say Refused with the server’s words on a 403', async () => {
  const msg = 'A support session cannot read or change a member’s shared relationships.';
  const restore = stub(relationshipsApi, {
    introRequests: async () => { throw refused(msg); }, sharing: async () => ({ teams: [] }), summary: async () => ({}),
    whoKnows: async () => { throw refused(msg); },
  });
  const desk = await render(h(IntroductionsDesk, { variant: 'investor' }));
  try {
    assert.match(textOf(desk.byTestId('introductions-refused')), new RegExp(msg));
    assert.equal(desk.byTestId('introductions-error'), null, 'a refusal drawn as a failed read');
  } finally { await desk.done(); }
  const strip = await render(h(WhoKnowsStrip, { query: { person: 'lena@example.test' }, subject: 'Lena Example' }));
  try {
    assert.equal(textOf(strip.byTestId('who-knows-refused')), `Refused. ${msg}`);
  } finally { await strip.done(); restore(); }
});

/* ------------------------------------------------------------------ 390 px */

// The 390 px phone layout test. The bundle's CSS is not applied by the test DOM, so the rules a
// 390 px viewport reads are asserted: four figures become 2 by 2, both lists stack, every target
// is 44 px, and no Overview rule fixes a width wider than the phone.
// Mutation checked: the 640px figures rule set to 4 columns (fails); a 420px width on .inw-ov-fig (fails);
// the 44px target rule removed (fails).
test('390 px: the Overview reflows to a 2-by-2 figure grid, one column of lists, 44 px targets, nothing wider than the phone', () => {
  const css = readFileSync(new URL('../src/pages/investor/investorNetworkWorkspace.css', import.meta.url), 'utf8');
  const mediaBlock = (max) => {
    const out = [];
    const re = /@media\s*\(max-width:\s*(\d+)px\)\s*\{/g;
    for (const m of css.matchAll(re)) {
      if (Number(m[1]) !== max) continue;
      let depth = 1; let i = m.index + m[0].length;
      for (; i < css.length && depth; i += 1) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
      out.push(css.slice(m.index + m[0].length, i - 1));
    }
    return out.join('\n');
  };
  const phone = mediaBlock(640);
  const tablet = mediaBlock(860);
  assert.match(css, /\.inw-ov-figures\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/, 'desktop figures are not four across');
  assert.match(phone, /\.inw-ov-figures\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/, 'the figures are not 2 by 2 on a phone');
  assert.match(tablet, /\.inw-ov-grid\{grid-template-columns:minmax\(0,1fr\)\}/, 'the lists do not stack');
  assert.match(phone, /\.inw-ov-form\{grid-template-columns:minmax\(0,1fr\)\}/, 'the Add person form does not stack');
  assert.match(phone, /\.inw-ov-list button,\.inw-ov-line button\{min-height:44px\}/, 'targets are not 44 px on a phone');
  const ovRules = css.split('}').filter((r) => /\.inw-ov/.test(r));
  for (const rule of ovRules) {
    for (const [, prop, px] of rule.matchAll(/(?:^|[;{])((?:min-)?width):(\d+)px/g)) {
      assert.ok(Number(px) <= 390 - 32, `${prop}:${px}px is wider than a 390 px phone with its gutters: ${rule.trim()}`);
    }
  }
  for (const cls of ['inw-ov-figures', 'inw-ov-fig', 'inw-ov-grid', 'inw-ov-line']) {
    assert.match(css, new RegExp(`\\.${cls}\\{[^}]*min-width:0`), `.${cls} can push the page wider than the phone`);
  }
  assert.match(css, /\.dark \.inw-ov-fig\.bad/, 'the unreadable figure has no dark rule');
});
