/**
 * D6709 (#6709, INC19–INC22, INC24D–E) — the founder's case tracker after
 * payment, against synthetic local cases only (`.invalid` people, fixture
 * registries). Rendered statically for each state, and mounted once over a
 * stubbed client for the request and approval sheets.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/incorporate_case_tracker_6709.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';

const model = await import('../src/pages/incorporate/caseTrackerModel.js');
const { CaseTrackerView, default: CaseTracker } = await import('../src/pages/incorporate/CaseTracker.jsx');
const { default: IncorporationTimeline } = await import('../src/pages/incorporate/IncorporationTimeline.jsx');

const h = React.createElement;
const NOW = new Date('2026-11-15T10:00:00Z');
const ready = (value) => ({ read: 'ready', value });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

function kase(stage, extra = {}) {
  return { case: { uid: 'fc_fixture', project_id: 7, company_id: null, stage, revision: 9, waiting_on: 'partner', held: false, message: null, ...extra }, answers: null, prefill: null, options: null };
}
const REQ = {
  proof: { uid: 'fr_proof', case_uid: 'fc_fixture', kind: 'document', title: 'Proof of address · Founder A', body: 'Your formation partner confirms each director’s home address before filing.', due_on: '2026-11-20', state: 'open', asked_by: 'partner', created_at: '2026-11-12 09:00:00' },
  identity: { uid: 'fr_id', case_uid: 'fc_fixture', kind: 'identity', title: 'Identity check · Founder A', state: 'open', asked_by: 'partner', created_at: '2026-11-10 09:00:00' },
  approval: { uid: 'fr_pack', case_uid: 'fc_fixture', kind: 'approval', title: 'Approve your filing pack', state: 'open', asked_by: 'partner', bound_sha256: 'a'.repeat(64), created_at: '2026-11-18 09:00:00' },
};
const EVENTS = { events: [
  { id: 1, at: '2026-11-02 12:00:00', party: 'system', kind: 'note', to_stage: 'paid', visibility: 'all', detail: {} },
  { id: 2, at: '2026-11-03 12:00:00', party: 'hq', kind: 'note', to_stage: 'preparing', visibility: 'all', detail: {} },
  { id: 3, at: '2026-11-12 09:00:00', party: 'partner', kind: 'request_opened', visibility: 'all', detail: { title: 'Proof of address' } },
] };
const DOCS = { documents: [
  { uid: 'fd_articles', class: 'filing', title: 'Articles of association', template_key: 'articles', signing: null },
  { uid: 'fd_consent_a', class: 'consent', title: 'Consent to act · Founder A', template_key: 'consent_to_act', person: { name: 'Founder A' }, signing: { state: 'completed' } },
] };

function draw(view, { requests = [], timeline = EVENTS, documents = DOCS, phone = false, ...rest } = {}) {
  return text(renderToStaticMarkup(h(MemoryRouter, null, h(CaseTrackerView, {
    view: ready(view), requests: ready({ requests }), timeline: ready(timeline), documents: ready(documents), phone, now: NOW, ...rest,
  }))));
}
const raw = (view, { requests = [], timeline = EVENTS, documents = DOCS, ...rest } = {}) => renderToStaticMarkup(h(MemoryRouter, null, h(CaseTrackerView, {
  view: ready(view), requests: ready({ requests }), timeline: ready(timeline), documents: ready(documents), now: NOW, ...rest,
})));

// ---------------------------------------------------------------- the stage mapping

test('the eight steps map every post-payment stage, and only those open on the tracker', () => {
  assert.deepEqual(model.STEPS.map((s) => s.label), ['Answers', 'Choice', 'Details', 'Paid', 'Being prepared', 'Approved and signed', 'With the registry', 'Registered']);
  const want = { paid: 'Paid', preparing: 'Being prepared', ready_to_file: 'Approved and signed', submitted: 'With the registry', registry_query: 'With the registry', registered: 'Registered', activating: 'Registered', handed_off: 'Registered' };
  for (const [stage, label] of Object.entries(want)) {
    assert.equal(model.STEPS[model.stepOf(stage)].label, label, stage);
    assert.equal(model.isTrackerStage(stage), true, stage);
  }
  for (const stage of ['draft', 'options_shown', 'chosen', 'structure_review', 'details', 'quoted']) assert.equal(model.isTrackerStage(stage), false, stage);
  const rows = model.stepRows('preparing', { dates: model.stepDates(EVENTS.events) });
  assert.deepEqual(rows.map((r) => r.state), ['done', 'done', 'done', 'done', 'current', 'future', 'future', 'future']);
  assert.equal(rows[4].note, 'since 3 Nov', 'the date the case entered its step, from the founder’s own timeline');
  assert.equal(model.stepRows('registered')[7].state, 'done');
});

// ---------------------------------------------------------------- the founder's question

test('no open request: who has the case, “Nothing needed from you” and no primary action', () => {
  const html = raw(kase('preparing'));
  const t = text(html);
  assert.match(t, /With your formation partner since 3 Nov · preparing your filing/);
  assert.match(t, /Nothing needed from you/);
  assert.match(t, /0 open/);
  assert.doesNotMatch(html, /data-testid="tracker-primary"/);
  assert.match(html, /data-testid="tracker-filings-unrecorded"/, 'a read without case.filings is Not recorded, not none');
  assert.match(t, /Articles of association/);
  assert.match(t, /3 Nov 2026 Being prepared Axal VC/, 'the timeline names who recorded each event');
});

test('an open request is the one primary action; an identity check shows its state and no action', () => {
  const html = raw(kase('preparing', { waiting_on: 'founder' }), { requests: [REQ.identity, REQ.proof] });
  const t = text(html);
  assert.match(t, /Waiting for you 1 request is open\. The case does not move until you answer\./);
  assert.match(t, /1 request · 1 check/);
  assert.equal((html.match(/data-testid="tracker-primary"/g) || []).length, 1, 'one primary action');
  assert.match(t, /Answer your formation partner’s request/);
  assert.match(t, /Asked by your formation partner · 12 Nov 2026 · due Fri 20 Nov 2026 · 5 days left/);
  assert.match(html, /data-testid="need-state-fr_id"[^>]*>.*?Pending with your formation partner/);
  assert.match(t, /verifies identity in its own system\. Nothing is uploaded here\./);
  assert.doesNotMatch(html, /need-open-fr_id/, 'an identity check has no button');
  const verified = text(raw(kase('preparing'), { requests: [{ ...REQ.identity, state: 'accepted' }] }));
  assert.match(verified, /Nothing needed from you/, 'a closed identity check is no longer something to do');
  assert.deepEqual(model.identityState({ ...REQ.identity, state: 'accepted' }).word, 'Verified');
});

test('the request sheet: what, by whom, why, due, a document already uploaded; no chat, no file sent from here', () => {
  const html = raw(kase('preparing', { waiting_on: 'founder' }), { requests: [REQ.proof], openSheet: 'fr_proof', ventureDocuments: ready([{ id: 41, title: 'Utility bill.pdf' }]) });
  const t = text(html);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="request-sheet-title"/);
  assert.match(t, /Request from your formation partner/);
  assert.match(t, /Why Your formation partner confirms/);
  assert.match(t, /Due Fri 20 Nov 2026/);
  assert.match(t, /Upload the document to your company first, then choose it here/);
  assert.match(t, /No chat\. Your answer goes to your formation partner with the document\./);
  assert.match(html, /<option value="41">Utility bill\.pdf<\/option>/);
  assert.match(html, /<button[^>]*disabled=""[^>]*data-testid="request-send"/, 'Send waits for a document');
});

test('the filing-pack approval sheet: documents, appointees, and nothing filed before approval', () => {
  const html = raw(kase('ready_to_file', { waiting_on: 'founder' }), { requests: [REQ.approval], openSheet: 'fr_pack' });
  const t = text(html);
  assert.match(t, /Waiting for you · approve your filing pack/);
  assert.match(t, /Approve your filing pack/);
  assert.match(t, /Documents to be filed Articles of association/);
  assert.match(t, /Appointees Founder A ✓ Consented to act/);
  assert.match(t, /Nothing is submitted to the registry before you approve\./);
  assert.match(html, /data-testid="approve-not-yet"/);
  assert.match(html, /data-testid="step-signed" class="[^"]*" aria-current="step"|aria-current="step"[^>]*data-state="current"[^>]*data-testid="step-signed"/);
});

test('a registry question shows what the registry asked and who answers it', () => {
  const view = kase('registry_query', { filings: [{ uid: 'ff_1', registry: 'Fixture Registry', reference: 'REF-0001', submitted_on: '2026-11-20', state: 'registry_query', query: 'Confirm the registered office address', query_on: '2026-11-21' }] });
  const t = draw(view);
  assert.match(t, /Fixture Registry/);
  assert.match(t, /REF-0001/);
  assert.match(t, /The registry asked a question/);
  assert.match(t, /The registry asked: “Confirm the registered office address”/);
  assert.match(t, /Recorded on 21 Nov 2026\. Your formation partner answers the registry; it may ask you for something\./);
  assert.match(raw(view), /data-state="current" data-testid="step-registry"/);
  const unasked = draw(kase('registry_query', { filings: [{ registry: 'Fixture Registry', state: 'registry_query' }] }));
  assert.match(unasked, /The registry asked a question\./, 'without the question text the line says only that one was asked');
});

// ---------------------------------------------------------------- closed and held

test('a rejection quotes the recorded reason, stops the registry step, and hides the requests', () => {
  const view = kase('submitted', { closed: { reason: 'rejected', at: '2026-11-22', recorded_reason: 'The proposed name is too like an existing company' } });
  const html = raw(view, { requests: [REQ.proof] });
  const t = text(html);
  assert.match(t, /Rejected by the registry/);
  assert.match(t, /Reason as recorded: “The proposed name is too like an existing company”\./);
  assert.match(t, /Recorded on 22 Nov 2026\. Next: your formation partner can correct and resubmit, or Axal VC reviews a refund\./);
  assert.match(html, /data-state="failed" data-testid="step-registry"/);
  assert.match(t, /✕ With the registry Rejected/);
  assert.doesNotMatch(html, /tracker-needs/, 'a closed case asks nothing');
  const bare = text(raw(kase('submitted', { closed: { reason: 'rejected', at: '2026-11-22' } })));
  assert.match(bare, /Reason: ○ Not recorded/, 'no reason recorded is said, never invented');
  const cancelled = text(raw(kase('preparing', { filings: [], closed: { reason: 'cancelled', at: '2026-11-16' } })));
  assert.match(cancelled, /⊘ Cancelled Cancelled Recorded by Axal VC on 16 Nov 2026\. Nothing was filed\. Your answers stay saved\./);
  assert.match(text(raw(kase('preparing', { closed: { reason: 'not_taken' } }))), /We cannot take this case\. Contact Axal\. No reason is shown on this screen\./);
  assert.match(text(raw(kase('submitted', { closed: { reason: 'rejected', refund_review: true } }))), /Refund under review/);
});

test('a held case shows only “We are checking your details”, never why', () => {
  const view = kase('preparing', { held: true, message: 'We are checking your details', held_reason: 'SECRET-LIST-HIT', waiting_on: 'hq' });
  const t = draw(view, { requests: [REQ.proof] });
  assert.match(t, /With Axal We are checking your details The case is with Axal VC\. Your requests are below\./);
  assert.match(draw(view), /We are checking your details The case is with Axal VC\. Nothing needed from you\./, 'with nothing open, nothing is needed');
  assert.doesNotMatch(t, /SECRET-LIST-HIT|restricted|sanction/i);
  assert.match(t, /Proof of address/, 'open requests stay answerable while the case is checked');
});

test('a rejected case still open for another attempt keeps what it asks; a closed one hides it', () => {
  const rejected = (extra) => draw(kase('submitted', { closed: { reason: 'rejected', at: '2026-12-08', recorded_reason: 'The name is taken', ...extra } }), { requests: [REQ.proof] });
  assert.match(rejected({ case_open: true }), /The name is taken.*Proof of address · Founder A/);
  assert.doesNotMatch(rejected({}), /Proof of address · Founder A/);
});

test('a cancelled case says nothing was filed only when no filing is recorded', () => {
  const cancelled = (filings) => draw(kase('submitted', { filings, closed: { reason: 'cancelled', at: '2026-12-08' } }));
  assert.match(cancelled([]), /Nothing was filed\./);
  const unread = cancelled(undefined);
  assert.doesNotMatch(unread, /Nothing was filed/, 'a read without the filings list proves nothing');
  assert.match(unread, /Your answers stay saved\./);
  const filed = cancelled([{ uid: 'f1', registry: 'Fixture Registry', state: 'withdrawn', submitted_on: '2026-12-01' }]);
  assert.doesNotMatch(filed, /Nothing was filed/);
  assert.match(filed, /⊘ Withdrawn/);
});

test('Tab and Shift+Tab stay inside an open sheet, from its title and from both ends', () => {
  const [a, b, c] = ['a', 'b', 'c'];
  const title = 'title';
  assert.deepEqual([[title, false], [a, false], [c, false], [title, true], [a, true], [c, true]].map(([at, back]) => model.sheetTabStop([a, b, c], at, back)),
    [a, null, a, c, c, null]);
  assert.equal(model.sheetTabStop([], title, false), null);
});

// ---------------------------------------------------------------- durations

test('a duration is shown only when the read carries one', () => {
  for (const missing of [undefined, null, '12', Number.NaN, -1]) {
    const t = draw(kase('preparing', missing === undefined ? {} : { expected_days: missing }));
    assert.match(t, /Expected time: ○ Not recorded/, String(missing));
    assert.doesNotMatch(t, /\b0 days\b/);
  }
  assert.match(draw(kase('preparing', { expected_days: 12 })), /Expected time: 12 days/);
  assert.deepEqual(model.recordedDuration(1), { recorded: true, text: '1 day' });
});

// ---------------------------------------------------------------- registered

test('registered with the optional pack items: the record, what was written and each after-registration item', () => {
  const view = kase('registered', {
    registration: { registry: 'Fixture Registry', number: 'FX-000123', registry_date: '2026-11-24', certificate_document_uid: 'fd_cert', legal_name: 'Fixture Co', company_uid: 'co_fixture' },
    after_registration: [
      { key: 'ein', title: 'Tax number (EIN)', line: 'Applied for after registration' },
      { key: '83b_election', title: '83(b) election', line: '30 calendar days from each founder’s grant date · check with counsel' },
      { key: 'bank_account', title: 'Bank account', line: 'Connected in Operating systems' },
    ],
  });
  const html = raw(view);
  const t = text(html);
  assert.match(t, /Fixture Co is registered/);
  assert.match(t, /Registry Fixture Registry Registration number FX-000123 Registry date 24 Nov 2026 Certificate In your documents/);
  assert.match(t, /3 items · from the pack/);
  for (const k of ['ein', '83b_election', 'bank_account']) assert.match(html, new RegExp(`data-testid="after-${k}"`));
  assert.match(html, /href="\/companies\/co_fixture|data-testid="registered-open-company"/);
  assert.doesNotMatch(html, /tracker-needs|tracker-top/, 'no top line and nothing to do once registered');
  assert.equal((html.match(/data-state="done"/g) || []).length, 8);
  const flags = model.afterRegistration(view);
  assert.equal(flags.bank, true); assert.equal(flags.election83b, true);

  const bare = raw(kase('registered', { registration: { registry: 'Fixture Registry' } }));
  const bt = text(bare);
  assert.match(bt, /Your company is registered/);
  assert.match(bare, /data-testid="after-registration-unrecorded"/, 'a read without the list says Not recorded');
  assert.doesNotMatch(bt, /No suggested filings yet/, 'an omitted list is never a verified empty one');
  assert.doesNotMatch(bare, /after-bank_account|after-83b_election/);
  assert.ok((bt.match(/Not recorded/g) || []).length >= 4, 'each missing fact is Not recorded');
  assert.doesNotMatch(bare, /registered-open-company/, 'no company to open without its record');
});

test('an omitted filings or after-registration field is Not recorded; an explicit empty list is "none yet"', () => {
  // Filings: submitted with the field omitted, then with an explicit [].
  assert.equal(model.filingRows(kase('submitted')), null);
  assert.deepEqual(model.filingRows(kase('submitted', { filings: [] })), []);
  const omitted = raw(kase('submitted'));
  assert.match(omitted, /data-testid="tracker-filings-unrecorded"/);
  assert.doesNotMatch(omitted, /tracker-filings-none|No filing recorded yet/);
  const empty = raw(kase('submitted', { filings: [] }));
  assert.match(empty, /data-testid="tracker-filings-none"/);
  assert.doesNotMatch(empty, /tracker-filings-unrecorded/);
  // On a phone the disclosure row says the same.
  assert.match(draw(kase('submitted'), { phone: true }), /Filings Not recorded/);
  assert.match(draw(kase('submitted', { filings: [] }), { phone: true }), /Filings No filing recorded yet/);

  // After registration: registered with the field omitted, then with an explicit [].
  const reg = { registration: { registry: 'Fixture Registry' } };
  assert.equal(model.afterRegistration(kase('registered', reg)).recorded, false);
  assert.equal(model.afterRegistration(kase('registered', { ...reg, after_registration: [] })).recorded, true);
  const none = raw(kase('registered', { ...reg, after_registration: [] }));
  assert.match(none, /data-testid="after-registration-none"/);
  assert.match(text(none), /No suggested filings yet/);
  assert.doesNotMatch(none, /after-registration-unrecorded/);
  const missing = raw(kase('registered', reg));
  assert.match(missing, /data-testid="after-registration-unrecorded"/);
  assert.doesNotMatch(missing, /after-registration-none/);
});

// ---------------------------------------------------------------- each block fails on its own

test('a failed read fails only its block', () => {
  const t = text(renderToStaticMarkup(h(MemoryRouter, null, h(CaseTrackerView, {
    view: ready(kase('preparing', { waiting_on: 'founder' })), requests: ready({ requests: [REQ.proof] }), timeline: { read: 'unread' }, documents: { read: 'unread' }, now: NOW,
  }))));
  assert.match(t, /Proof of address/);
  assert.match(t, /The timeline could not be read/);
  assert.match(t, /Documents could not be read/);
  const reqs = text(renderToStaticMarkup(h(MemoryRouter, null, h(CaseTrackerView, { view: ready(kase('preparing')), requests: { read: 'unread' }, now: NOW }))));
  assert.match(reqs, /Your requests could not be read This does not mean nothing is asked of you\./);
  assert.doesNotMatch(reqs, /Nothing needed from you/, 'a failed read is never “nothing to do”');
});

// ---------------------------------------------------------------- phone

test('phone: the subject first, disclosure rows, and the primary action pinned', () => {
  const html = raw(kase('preparing', { waiting_on: 'founder' }), { requests: [REQ.proof, REQ.identity], phone: true });
  const t = text(html);
  assert.match(t, /Steps 5 of 8 · Being prepared/);
  assert.match(t, /Filings Not recorded/);
  assert.match(t, /Timeline 3 events/);
  // Pinned above the tab bar, which covered it at `bottom-0` (D10958).
  assert.match(html, /<div style="bottom:var\(--mobile-tabbar-h, 0px\)" class="fixed inset-x-0 z-20[^"]*"><button[^>]*h-12 w-full[^>]*data-testid="tracker-primary"/);
  assert.equal((html.match(/data-testid="tracker-primary"/g) || []).length, 1);
  const sheet = raw(kase('ready_to_file', { waiting_on: 'founder' }), { requests: [REQ.approval], openSheet: 'fr_pack', phone: true });
  assert.match(sheet, /rounded-t-2xl/, 'a bottom sheet on a phone');
  assert.match(text(sheet), /Approval · before the registry/);
});

// ---------------------------------------------------------------- the legacy timeline

test('a legacy US order keeps the legacy timeline; a case order opens the tracker', () => {
  const order = { id: 5, jurisdiction: 'us_de', status: 'filed', company_name: 'Legacy Fixture Inc' };
  const legacy = renderToStaticMarkup(h(MemoryRouter, null, h(IncorporationTimeline, { order, projectId: 7 })));
  assert.match(legacy, /data-testid="incorporation-timeline"/);
  assert.doesNotMatch(legacy, /case-tracker/);
  const hq = renderToStaticMarkup(h(MemoryRouter, null, h(IncorporationTimeline, { order, projectId: 7, readOnly: true })));
  assert.match(hq, /data-testid="incorporation-timeline"/, 'the HQ read is unchanged');
  const tracked = renderToStaticMarkup(h(MemoryRouter, null, h(IncorporationTimeline, { order, projectId: 7, caseUid: 'fc_fixture' })));
  assert.match(tracked, /data-testid="case-tracker"/);
  assert.doesNotMatch(tracked, /incorporation-timeline/);
});

// ---------------------------------------------------------------- mounted over a stubbed client

async function mount(client, props = {}) {
  const restore = installDocument();
  const previous = { matchMedia: globalThis.matchMedia };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(h(MemoryRouter, null, h(CaseTracker, { caseUid: 'fc_fixture', projectId: 7, client, ...props }))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props$ = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTest = (id) => walk(container).find((n) => n.getAttribute?.('data-testid') === id || n.attributes?.['data-testid'] === id || props$(n)?.['data-testid'] === id);
  return {
    text: () => textOf(container),
    async click(id) { const b = byTest(id); assert.ok(b, `no ${id}`); await act(async () => { props$(b).onClick(); }); await settle(); },
    async unmount() { await act(async () => root.unmount()); globalThis.matchMedia = previous.matchMedia; restore(); },
  };
}

function stub({ requests = [REQ.approval], stage = 'ready_to_file' } = {}) {
  const calls = [];
  let open = [...requests];
  const client = {
    cases: { get: async (uid) => { calls.push(['case', uid]); return kase(stage, { waiting_on: 'founder' }); } },
    requests: {
      list: async (q) => { calls.push(['requests', q.caseUid]); return { requests: open }; },
      timeline: async (uid) => { calls.push(['timeline', uid]); return EVENTS; },
      answer: async (uid, body) => { calls.push(['answer', uid, body]); open = open.filter((r) => r.uid !== uid); return { request: { uid, state: 'answered' } }; },
    },
    documents: { list: async (uid) => { calls.push(['documents', uid]); return DOCS; } },
    ventureDocuments: async (pid) => { calls.push(['venture', pid]); return { documents: [{ id: 41, title: 'Utility bill.pdf' }] }; },
  };
  return { client, calls };
}

test('approving sends the bound SHA-256 as the approval request’s answer, then re-reads the case', async () => {
  const { client, calls } = stub();
  const page = await mount(client);
  try {
    assert.deepEqual(calls.slice(0, 4).map((c) => c[0]).sort(), ['case', 'documents', 'requests', 'timeline']);
    assert.match(page.text(), /Waiting for you · approve your filing pack/);
    await page.click('tracker-primary');
    assert.match(page.text(), /Nothing is submitted to the registry before you approve\./);
    assert.ok(!calls.some((c) => c[0] === 'venture'), 'the pack sheet reads the case documents, not the venture’s');
    await page.click('approve-send');
    assert.deepEqual(calls.find((c) => c[0] === 'answer'), ['answer', 'fr_pack', { sha256: 'a'.repeat(64) }]);
    assert.match(page.text(), /Nothing needed from you/, 'the answered request is gone after the re-read');
  } finally { await page.unmount(); }
});

test('an identity request is never answered from the tracker', async () => {
  const { client, calls } = stub({ requests: [REQ.identity], stage: 'preparing' });
  const page = await mount(client);
  try {
    assert.match(page.text(), /Pending with your formation partner/);
    assert.ok(!page.text().includes('Answer your formation partner’s request'));
    assert.ok(!calls.some((c) => c[0] === 'answer'));
  } finally { await page.unmount(); }
});

test('a case reopened after payment opens on the tracker, not on the answers step', async () => {
  const { default: CaseFlow } = await import('../src/pages/incorporate/CaseFlow.jsx');
  const store = new Map();
  const prevStore = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  const { client: tracker, calls } = stub({ requests: [REQ.proof], stage: 'preparing' });
  const flowCalls = [];
  const client = {
    cases: { create: async (s) => { flowCalls.push(['create', s]); return kase('preparing'); }, options: async () => { flowCalls.push(['options']); return { options: [] }; } },
    catalogue: { get: async () => ({ forms: [] }) },
    tracker,
  };
  const restore = installDocument();
  const prevMatch = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(h(MemoryRouter, null, h(CaseFlow, { projectId: 7, client }))); });
    for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); });
    const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
    const t = textOf(container);
    assert.match(t, /Your company · in formation/);
    assert.match(t, /Answer your formation partner’s request/);
    assert.doesNotMatch(t, /Show my options/, 'not the answers step');
    assert.ok(calls.some((c) => c[0] === 'requests'), 'the tracker read the case’s requests');
    assert.ok(!flowCalls.some((c) => c[0] === 'options'), 'no options are read for a paid case');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch; globalThis.matchMedia = prevMatch; globalThis.localStorage = prevStore;
    restore();
  }
});
