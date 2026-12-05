/**
 * D8684 part 4 (#8684) — the Operating Partner's first-delivery journey, from empty Delivery to the next action and
 * back. Canvas: `design/incoming/Operating Partner First Delivery Page.dc.html`, boards OPO01 to OPO13.
 *
 *   · Empty Delivery reads the firm's catalogue and proposals and shows one next step: Add your first service (no
 *     offer), Review matching leads (an offer, no proposal waiting) or Open the proposal (one waiting). A failed read
 *     never picks a step: it says which read failed and keeps Open Pipeline with Try again.
 *   · Review before sending and Send proposal use the existing bid, `POST /needs/:id/quotes`. A 409 or 403 sends
 *     nothing and keeps the draft.
 *   · Back to Delivery keeps the firm, the engagement and keyboard focus: the board reopens the engagement (its close
 *     button takes focus) or focuses the next step, and says once where the partner came back from. A company
 *     switched while away is said, and the reads run again for the new firm.
 *
 * Synthetic firms and founders only, in brackets. Every read and write is a local stub; nothing leaves the process.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/op_delivery_journey_8684.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { ActiveCompanyContext } from '../src/contexts/ActiveCompanyContext.js';
import PartnerDeliveryBoardZone, { DeliveryEmpty } from '../src/pages/partner/delivery/BoardZone.jsx';
import { FromStudioBack } from '../src/pages/partner/FromStudioBack.jsx';
import PartnerProposalsZone from '../src/pages/partner/pipeline/ProposalsZone.jsx';
import LeadProposalDraft, { reviewOf, sendBody, sendRefusal } from '../src/pages/partner/pipeline/LeadProposalDraft.jsx';
import { isWaiting, nextStep, readProposals, readSummary } from '../src/pages/partner/delivery/deliveryNextStep.js';
import {
  deliveryReturnHref, readDeliveryReturn, returnStatus, saveDeliveryReturn, withFromDelivery,
} from '../src/pages/partner/delivery/deliveryReturn.js';

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const FIRM_A = { id: 11, uid: 'c-a', company_name: '[Firm A]' };
const FIRM_B = { id: 12, uid: 'c-b', company_name: '[Firm B]' };
const OFFER = { id: 1, title: '[Pricing sprint]' };
const proposal = (o = {}) => ({
  quote_id: 3, uid: 'Q-3', need_id: 9, client: '[Founder C]', need_title: '[Need C]', price_dollars: 12000, timeline_weeks: 6,
  shape: 'fixed_project', status: 'submitted', state: 'Sent', decided: false, engagement_uid: null, version: 1, ...o,
});
const ready = (rows) => ({ status: 'ready', rows });

function installSession(seed = {}) {
  const store = new Map(Object.entries(seed));
  const prev = globalThis.sessionStorage;
  globalThis.sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  return () => { globalThis.sessionStorage = prev; };
}

/** Where the router is, so a test reads the address a click went to. */
let where = null;
function Where() { where = useLocation(); return null; }

const RETURN_KEY = 'axal.partner.deliveryReturn';
async function mount(element, { url = '/', routes = [], company = FIRM_A, seed = {} } = {}) {
  const restoreDoc = installDocument('', { focus: true });
  const restoreSession = installSession(seed);
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, o = {}) => {
    const path = String(u); const method = o.method || 'GET'; const body = o.body ? JSON.parse(o.body) : null;
    calls.push({ path, method, body });
    for (const [re, answer] of routes) if (re.test(`${method} ${path}`)) return answer(path, body);
    return json({ items: [] });
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  const tree = (el, co) => h(ActiveCompanyContext.Provider, { value: { company: co, setCompany() {}, companies: [], setCompanies() {} } },
    h(MemoryRouter, { initialEntries: [url] }, h(Where), el));
  await act(async () => root.render(tree(element, company)));
  await settle();
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
  return {
    calls, by, all, props, settle, nodes, text: (n) => text(n ?? document.body),
    rerender: async (el, co) => { await act(async () => root.render(tree(el, co))); await settle(); },
    press: async (n) => { assert.ok(n, 'no such node'); await act(async () => { await props(n).onClick?.({ preventDefault() {}, button: 0, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false }); }); await settle(); },
    change: async (n, value) => { await act(async () => { props(n).onChange?.({ target: { value } }); }); await settle(); },
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = previous; restoreSession(); restoreDoc(); },
  };
}

// ── The model ───────────────────────────────────────────────────────────────

test('the next step follows the firm: no offer, an offer and no proposal, a proposal waiting', () => {
  const none = nextStep(ready([]), ready([]));
  assert.deepEqual([none.kind, none.step, none.label, none.to], ['no_offer', 0, 'Add your first service', '/offers/catalog?from=delivery']);
  const offer = nextStep(ready([OFFER]), ready([proposal({ state: 'Lost', decided: true })]));
  assert.deepEqual([offer.kind, offer.step, offer.label, offer.to], ['offer_no_proposal', 1, 'Review matching leads', '/pipeline/leads?from=delivery']);
  const waiting = nextStep(ready([OFFER]), ready([proposal({ state: 'Won', decided: true, uid: 'Q-1' }), proposal()]));
  assert.deepEqual([waiting.kind, waiting.step, waiting.label, waiting.to], ['waiting', 2, 'Open the proposal', '/pipeline/proposals?proposal=Q-3&from=delivery']);
  assert.match(waiting.why, /Your proposal to \[Founder C\] is waiting for their decision\./);
  // A waiting proposal is the next step even with an empty catalogue (the service may since have been removed).
  assert.equal(nextStep(ready([]), ready([proposal()])).kind, 'waiting');
  assert.equal(isWaiting(proposal({ decided: true })), false, 'a decided proposal is not waiting');
  assert.equal(nextStep({ status: 'loading' }, ready([])).kind, 'loading');
});

test('a failed read never chooses a step: it names the read and keeps Open Pipeline', () => {
  const cat = nextStep({ status: 'failed', rows: [] }, ready([proposal()]));
  assert.deepEqual([cat.kind, cat.label, cat.to, cat.step], ['catalogue_unavailable', 'Open Pipeline', '/pipeline/proposals?from=delivery', undefined]);
  assert.match(cat.why, /This is not a claim that it is empty\./);
  const props = nextStep(ready([OFFER]), { status: 'failed', rows: [] });
  assert.equal(props.kind, 'proposals_unavailable');
  assert.match(props.why, /^\[Pricing sprint\] is in your catalogue\. Your proposals could not be read/);
  assert.equal(readSummary({ status: 'failed', rows: [] }, ready([proposal(), proposal({ state: 'Lost', decided: true })])), 'catalogue: unavailable · proposals: 2 sent, 1 with no decision');
  assert.equal(readSummary(ready([]), ready([])), 'catalogue: none · proposals: none sent');
});

test('proposals are read page by page until one is waiting or the pages end', async () => {
  const pages = { null: { items: [proposal({ uid: 'Q-9', state: 'Lost', decided: true })], next_cursor: 'c2' }, c2: { items: [proposal({ uid: 'Q-8' })], next_cursor: 'c3' }, c3: { items: [proposal({ uid: 'Q-7' })], next_cursor: null } };
  const asked = [];
  const rows = await readProposals(async (c) => { asked.push(c); return pages[String(c)]; });
  assert.deepEqual(asked, [null, 'c2'], 'stops at the page with a waiting proposal');
  assert.deepEqual(rows.map((r) => r.uid), ['Q-9', 'Q-8']);
});

test('the return record keeps firm, engagement and trip; the status says a company switch', () => {
  const restore = installSession();
  try {
    assert.equal(withFromDelivery('/pipeline/proposals?proposal=Q-3'), '/pipeline/proposals?proposal=Q-3&from=delivery');
    saveDeliveryReturn({ companyId: 11, engagement: 'ENG-1', via: 'proposals' });
    const r = readDeliveryReturn();
    assert.deepEqual(r, { company_id: 11, engagement: 'ENG-1', via: 'proposals' });
    assert.equal(deliveryReturnHref(r), '/delivery/board?back=1&engagement=ENG-1');
    assert.equal(returnStatus(r, { engagementName: '[Founder C]', companyNow: 11 }), "Back from Pipeline › Proposals. [Founder C]'s engagement is open again.");
    assert.equal(returnStatus(r, { companyNow: 12, companyName: '[Firm B]' }), 'Back from Pipeline › Proposals. You switched company while away, so Delivery shows [Firm B].');
    assert.equal(returnStatus({ company_id: 11, via: 'offers' }, { next: { label: 'Review matching leads' }, companyNow: 11 }), 'Back from Offers. Next step: review matching leads.');
    assert.equal(deliveryReturnHref(null), '/delivery/board?back=1', 'no record still lands on Delivery');
  } finally { restore(); }
});

// ── Empty Delivery, mounted ─────────────────────────────────────────────────

const reads = ({ offers = [OFFER], proposals = [], failOffers = false, failProposals = false } = {}) => {
  const counts = { offers: 0, proposals: 0 };
  return {
    counts,
    offers: async () => { counts.offers += 1; if (failOffers) throw Object.assign(new Error('Unavailable'), { status: 500 }); return { items: offers }; },
    proposals: async () => { counts.proposals += 1; if (failProposals) throw Object.assign(new Error('Unavailable'), { status: 500 }); return { items: proposals, next_cursor: null }; },
  };
};

test('empty Delivery: each firm gets its one next step, and following it keeps the way back', async () => {
  for (const [r, kind, label, to] of [
    [reads({ offers: [] }), 'no_offer', 'Add your first service →', '/offers/catalog'],
    [reads(), 'offer_no_proposal', 'Review matching leads →', '/pipeline/leads'],
    [reads({ proposals: [proposal()] }), 'waiting', 'Open the proposal →', '/pipeline/proposals'],
  ]) {
    const s = await mount(h(DeliveryEmpty, { reads: r }));
    try {
      assert.equal(s.props(s.by('delivery-empty'))['data-next'], kind);
      const primary = s.by('delivery-next-primary');
      assert.equal(s.text(primary), label);
      assert.equal(s.all('delivery-next-primary').length, 1, 'one primary');
      assert.match(s.text(s.by('delivery-condition')), /^What creates a delivery: a founder accepting a proposal from your firm\./);
      await s.press(primary);
      assert.equal(where.pathname, to);
      assert.equal(new URLSearchParams(where.search).get('from'), 'delivery');
      assert.equal(readDeliveryReturn().company_id, FIRM_A.id, 'the trip records the firm it was made for');
    } finally { await s.unmount(); }
  }
});

test('a failed read: the catalogue or the proposals say so, Open Pipeline stays, and Try again reads again', async () => {
  const r = reads({ failOffers: true });
  const s = await mount(h(DeliveryEmpty, { reads: r }));
  try {
    assert.equal(s.props(s.by('delivery-empty'))['data-next'], 'catalogue_unavailable');
    assert.equal(s.text(s.by('delivery-next-state')), 'Unavailable');
    assert.equal(s.text(s.by('delivery-next-primary')), 'Open Pipeline →');
    assert.doesNotMatch(s.text(), /Add your first service/, 'an unreadable catalogue is not drawn as an empty one');
    assert.match(s.text(s.by('delivery-next-read')), /catalogue: unavailable/);
    const before = r.counts.offers;
    await s.press(s.by('delivery-next-retry'));
    assert.equal(r.counts.offers, before + 1, 'Try again reads the catalogue again');
  } finally { await s.unmount(); }

  const p = await mount(h(DeliveryEmpty, { reads: reads({ failProposals: true }) }));
  try {
    assert.equal(p.props(p.by('delivery-empty'))['data-next'], 'proposals_unavailable');
    assert.equal(p.text(p.by('delivery-next-state')), 'Partial · 1 of 2 reads');
    assert.doesNotMatch(p.text(), /Review matching leads/, 'with proposals unread, the step is not guessed');
  } finally { await p.unmount(); }
});

test('Back to Delivery on an empty board: focus lands on the next step, and the status is said once', async () => {
  const record = { company_id: FIRM_A.id, engagement: null, via: 'offers' };
  const s = await mount(h(DeliveryEmpty, { reads: reads(), returning: record }), { seed: { [RETURN_KEY]: JSON.stringify(record) } });
  try {
    const primary = s.by('delivery-next-primary');
    assert.equal(document.activeElement, primary, 'focus is on the new primary');
    assert.equal(s.text(s.by('delivery-return-status')), 'Back from Offers. Next step: review matching leads.');
    assert.equal(s.props(s.by('delivery-return-status'))['aria-live'], 'polite');
    assert.equal(readDeliveryReturn(), null, 'the record is used once');
  } finally { await s.unmount(); }
});

test('a company switched while away: the status names the firm now chosen, and its reads run again', async () => {
  const a = reads({ offers: [] });
  const b = reads({ proposals: [proposal({ client: '[Founder D]', uid: 'Q-4' })] });
  const page = (co, r) => h(DeliveryEmpty, { key: co.id, reads: r, returning: { company_id: FIRM_A.id, engagement: null, via: 'leads' } });
  const s = await mount(page(FIRM_A, a), { company: FIRM_A });
  try {
    assert.equal(s.props(s.by('delivery-empty'))['data-next'], 'no_offer');
    // App.jsx keys the page by the chosen company, so a switch remounts it: the same here.
    await s.rerender(page(FIRM_B, b), FIRM_B);
    assert.equal(b.counts.offers, 1); assert.equal(b.counts.proposals, 1);
    assert.equal(s.props(s.by('delivery-empty'))['data-next'], 'waiting', "[Firm B]'s own step, from its own reads");
    assert.match(s.text(s.by('delivery-next-why')), /\[Founder D\]/);
    assert.equal(s.text(s.by('delivery-return-status')), 'Back from Pipeline › Leads. You switched company while away, so Delivery shows [Firm B].');
  } finally { await s.unmount(); }
});

// ── The board round trip with an active engagement ──────────────────────────

const ENG = {
  engagement_id: 1, engagement_uid: 'ENG-1', quote_uid: 'Q-1', client: '[Founder C]', status: 'in_progress', mode: 'project',
  health: 'on_track', health_reasons: [], milestones_due_7d: 0, milestones_overdue: 0, open_blockers: 0, price: 12000,
};
const BOARD = [[/GET .*\/partner\/delivery\/board/, () => json({ items: [ENG], page: { total: 1, next_cursor: null } })]];

test('an active engagement: Open the proposal keeps it, Back to Delivery reopens it with focus on its sheet', async () => {
  const s = await mount(h(Routes, null, h(Route, { path: '/delivery/board', element: h(PartnerDeliveryBoardZone) })), { url: '/delivery/board?engagement=ENG-1', routes: BOARD });
  try {
    const link = s.by('delivery-sheet-open-proposal');
    assert.equal(s.props(link).href, '/pipeline/proposals?proposal=Q-1&from=delivery');
    await s.press(link);
    assert.deepEqual(readDeliveryReturn(), { company_id: FIRM_A.id, engagement: 'ENG-1', via: 'proposals' });
  } finally { await s.unmount(); }

  // The destination draws Back to Delivery, to the board with that engagement.
  const rec = JSON.stringify({ company_id: FIRM_A.id, engagement: 'ENG-1', via: 'proposals' });
  const back = await mount(h(FromStudioBack), { url: '/pipeline/proposals?proposal=Q-1&from=delivery', seed: { [RETURN_KEY]: rec } });
  try {
    assert.equal(back.text(back.by('link-back-to-delivery')), 'Back to Delivery');
    assert.equal(back.props(back.by('link-back-to-delivery')).href, '/delivery/board?back=1&engagement=ENG-1');
  } finally { await back.unmount(); }

  // Delivery, on return: the engagement's sheet is open, its close button has focus, one polite line says so.
  const r = await mount(h(Routes, null, h(Route, { path: '/delivery/board', element: h(PartnerDeliveryBoardZone) })), { url: '/delivery/board?back=1&engagement=ENG-1', routes: BOARD, seed: { [RETURN_KEY]: rec } });
  try {
    assert.ok(r.by('delivery-engagement-sheet'), 'the engagement is open again');
    assert.equal(r.props(document.activeElement)['aria-label'], 'Close engagement', 'focus is in the sheet, on its close button');
    assert.equal(document.activeElement.tagName, 'BUTTON');
    assert.equal(r.text(r.by('delivery-board-return-status')), "Back from Pipeline › Proposals. [Founder C]'s engagement is open again.");
    assert.equal(r.props(r.by('delivery-board-return-status'))['aria-live'], 'polite');
    assert.equal(new URLSearchParams(where.search).get('back'), null, 'the return is said once: ?back is dropped');
    assert.equal(new URLSearchParams(where.search).get('engagement'), 'ENG-1', 'the engagement stays selected');
    assert.equal(readDeliveryReturn(), null);
    assert.equal(r.all('delivery-primary').length, 1, 'with engagements, the board keeps its own primary bar');
  } finally { await r.unmount(); }
});

test('Back to Delivery with no engagement open: focus goes to the board, which keeps no sheet open', async () => {
  const rec = JSON.stringify({ company_id: FIRM_A.id, engagement: null, via: 'leads' });
  const s = await mount(h(Routes, null, h(Route, { path: '/delivery/board', element: h(PartnerDeliveryBoardZone) })), { url: '/delivery/board?back=1', routes: BOARD, seed: { [RETURN_KEY]: rec } });
  try {
    assert.equal(s.by('delivery-engagement-sheet'), undefined);
    assert.equal(document.activeElement, s.by('delivery-board'), 'focus is on the board, not lost to <body>');
    assert.equal(s.text(s.by('delivery-board-return-status')), 'Back from Pipeline › Leads.');
  } finally { await s.unmount(); }
});

test('an empty board draws one primary: the next step, not the board bar as well', async () => {
  const s = await mount(h(Routes, null, h(Route, { path: '/delivery/board', element: h(PartnerDeliveryBoardZone) })), {
    url: '/delivery/board', routes: [
      [/GET .*\/partner\/delivery\/board/, () => json({ items: [], page: { total: 0, next_cursor: null } })],
      [/GET .*\/services\/offerings/, () => json({ items: [OFFER], total: 1 })],
      [/GET .*\/partner\/pipeline\/proposals/, () => json({ items: [], next_cursor: null })],
    ],
  });
  try {
    assert.equal(s.all('delivery-primary').length, 0);
    assert.equal(s.props(s.by('delivery-empty'))['data-next'], 'offer_no_proposal');
    assert.ok(s.calls.some((c) => /\/services\/offerings\?mine=1$/.test(c.path)), 'the catalogue read is the firm\'s own');
  } finally { await s.unmount(); }
});

test('Pipeline › Proposals opens the proposal Delivery asked for, and says when it is not on the list', async () => {
  const routes = [[/GET .*\/partner\/pipeline\/proposals/, () => json({ items: [proposal()], next_cursor: null })]];
  const s = await mount(h(PartnerProposalsZone), { url: '/pipeline/proposals?proposal=Q-3&from=delivery', routes });
  try {
    assert.ok(s.by('proposal-sheet'), "the asked-for proposal's sheet is open");
    assert.match(s.text(s.by('proposal-sheet')), /\[Founder C\]/);
  } finally { await s.unmount(); }
  const m = await mount(h(PartnerProposalsZone), { url: '/pipeline/proposals?proposal=Q-GONE', routes });
  try {
    assert.equal(m.by('proposal-sheet'), undefined, 'nothing is opened');
    assert.match(m.text(m.by('proposal-not-found')), /^That proposal is not on this firm’s list, so nothing was opened\./);
  } finally { await m.unmount(); }
});

// ── Review before sending, Send proposal ────────────────────────────────────

const AI = { spend: null, loading: false };
const DRAFT = { shape: 'fixed_project', price_cents: 1250000, currency: 'USD', scope: '[Two-week pricing sprint]', origin: 'manual' };
const drafts = (draft = DRAFT) => {
  const log = [];
  return { log, get: async () => { log.push('get'); return { draft }; }, save: async () => { log.push('save'); return { draft }; }, discard: async () => { log.push('discard'); } };
};

test('review then send: the existing bid write gets the draft, as dollars, and nothing else', () => {
  assert.deepEqual(reviewOf(DRAFT), { price: 12500, deliverables: '[Two-week pricing sprint]', shape: 'fixed_project' });
  assert.deepEqual(sendBody(reviewOf(DRAFT), '6'), { price: 12500, deliverables: '[Two-week pricing sprint]', timeline_weeks: 6, notes: 'Shape: Fixed project' });
  assert.deepEqual(sendBody(reviewOf({ ...DRAFT, shape: null }), ''), { price: 12500, deliverables: '[Two-week pricing sprint]' });
  assert.match(reviewOf({ ...DRAFT, currency: 'EUR' }).error, /sent in US dollars, and this draft is priced in EUR/);
  assert.match(reviewOf({ ...DRAFT, price_cents: 0 }).error, /price above zero/);
  assert.match(reviewOf({ ...DRAFT, scope: '  ' }).error, /Add a scope/);
  assert.equal(sendRefusal({ status: 409, message: 'Need is not accepting quotes' }, '[Founder C]').text,
    '[Founder C] is no longer taking proposals. The founder accepted another quote or closed the need. Nothing was sent; your draft is kept.');
  assert.equal(sendRefusal({ status: 409, message: 'You already submitted a quote for this need' }, '[Founder C]').kind, 'duplicate');
  assert.match(sendRefusal({ status: 403, message: 'Partner role required' }, '[Founder C]').text, /^Only a partner on this firm can send proposals\..*Nothing was sent; your draft is kept\.$/);
});

const lead = (props) => h(LeadProposalDraft, { needId: 9, leadName: '[Founder C]', needTitle: '[Need C]', ai: AI, ...props });

test('Send proposal from the opportunity sheet: review, send once, then say it was sent', async () => {
  const sent = [];
  const api = drafts();
  const s = await mount(lead({ api, sendQuote: async (id, body) => { sent.push([id, body]); return { uid: 'Q-NEW' }; } }));
  try {
    await s.press(s.by('lead-draft-review'));
    assert.match(s.text(s.by('lead-proposal-review')), /^Review before sending/);
    assert.equal(s.text(s.by('review-to')), '[Founder C]');
    assert.equal(s.text(s.by('review-price')), '$12,500.00 · fixed project');
    assert.match(s.text(s.by('lead-proposal-review')), /What sending does: it records your bid on their need\. \[Founder C\] sees it in their marketplace and decides there\. No email is sent\./);
    assert.equal(sent.length, 0, 'reviewing sends nothing');
    await s.change(s.by('review-timeline'), '6w');
    await s.press(s.by('lead-proposal-send'));
    assert.deepEqual(sent, [[9, { price: 12500, deliverables: '[Two-week pricing sprint]', timeline_weeks: 6, notes: 'Shape: Fixed project' }]]);
    assert.match(s.text(s.by('lead-proposal-sent')), /^Proposal sent to \[Founder C\]\./);
    assert.match(s.text(document.activeElement), /^Proposal sent to/, 'focus moves to what happened, not to the page');
    assert.equal(s.props(s.by('lead-proposal-open')).href, '/pipeline/proposals?proposal=Q-NEW');
    assert.deepEqual(api.log, ['get'], 'the draft store is only read');
  } finally { await s.unmount(); }
});

test('a refused send: 409 and 403 send nothing, keep the draft, and say why', async () => {
  for (const [err, kind, line] of [
    [{ status: 409, message: 'Need is not accepting quotes' }, 'closed', /^\[Founder C\] is no longer taking proposals\./],
    [{ status: 403, message: 'Partner role required' }, 'forbidden', /^Only a partner on this firm can send proposals\./],
  ]) {
    const api = drafts();
    let closed = 0;
    const s = await mount(lead({ api, onClose: () => { closed += 1; }, sendQuote: async () => { throw Object.assign(new Error(err.message), err); } }));
    try {
      await s.press(s.by('lead-draft-review'));
      await s.press(s.by('lead-proposal-send'));
      const box = s.by('lead-proposal-refused');
      assert.equal(s.props(box)['data-kind'], kind);
      assert.equal(document.activeElement, box, 'the refusal takes focus, so it is read and Send being disabled strands nothing');
      assert.match(s.text(box), line);
      assert.match(s.text(box), /Nothing was sent; your draft is kept\./);
      assert.equal(s.by('lead-proposal-sent'), undefined);
      assert.deepEqual(api.log, ['get'], 'nothing discarded, nothing rewritten');
      if (kind === 'closed') {
        assert.equal(s.props(s.by('lead-proposal-send')).disabled, true, 'a closed need is not sent to again');
        await s.press(s.nodes().find((n) => n.tagName === 'BUTTON' && s.text(n) === 'Back to Leads'));
        assert.equal(closed, 1);
      }
      await s.press(s.by('lead-proposal-back'));
      assert.equal(s.text(s.by('lead-draft-label')), 'Draft proposal · not sent', 'the draft is still there');
    } finally { await s.unmount(); }
  }
});

test('a draft that cannot be sent says why and offers no Send', async () => {
  const s = await mount(lead({ api: drafts({ ...DRAFT, currency: 'EUR' }), sendQuote: async () => { throw new Error('must not send'); } }));
  try {
    await s.press(s.by('lead-draft-review'));
    assert.match(s.text(s.by('lead-proposal-review-error')), /priced in EUR/);
    assert.equal(s.props(s.by('lead-proposal-send')).disabled, true);
  } finally { await s.unmount(); }
});
