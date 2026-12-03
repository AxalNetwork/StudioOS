/**
 * D6139 part 2 (#6139) — KYC & KYB › Accreditation: the letters the fund team
 * reviews, over part 1's routes (`routes/trust_accreditation.ts`).
 *
 * The model's rules, then the tab mounted against the Worker's own shapes
 * through a stubbed fetch. Every member and admin is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/kyc_accreditation_6139.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import KycAccreditation from '../src/pages/admin/kyc/KycAccreditation.jsx';
import { KycTabBody } from '../src/pages/admin/kyc/KycTabs.jsx';
import {
  CHIPS, STATE_WORD, acceptLine, accreditationMonths, allowed, doneLine, letterRow, listLead, reasonProblem, refusalWord, retentionLine,
} from '../src/pages/admin/kyc/accreditationModel.js';
import { viewOf } from '../src/pages/admin/kyc/kycModel.js';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const ADMIN = { id: 2, name: 'Ada Admin', role: 'admin', is_super_admin: 0 };

/* ------------------------------------------------------------------ *
 * The Worker's shapes (routes/trust_accreditation.ts, memberEvidence)
 * ------------------------------------------------------------------ */

const L = (over = {}) => ({
  id: 7, basis: 'cpa_letter', basis_label: 'Letter from a CPA', file_name: 'letter.pdf', uploaded_at: '2026-11-20T09:00:00.000Z',
  status: 'submitted', reviewed_at: null, expires_at: null, review_reason: null, content_type: 'application/pdf', size_bytes: 245_760,
  member: { id: 41, name: 'Ines Investor' }, kept_until: null, ...over,
});
const OPEN = () => ({
  items: [L(), L({ id: 8, status: 'in_review', reviewed_at: '2026-11-21T10:00:00.000Z', basis: 'attorney_letter', basis_label: 'Letter from an attorney', member: { id: 42, name: null } })],
  retention: { investor_record_months: null },
});
const ALL = () => ({
  items: [
    ...OPEN().items,
    L({ id: 5, status: 'accepted', reviewed_at: '2026-11-01T10:00:00.000Z', expires_at: '2027-11-01T10:00:00.000Z', member: { id: 43, name: 'Omar Owner' } }),
    L({ id: 4, status: 'sent_back', reviewed_at: '2026-10-20T10:00:00.000Z', review_reason: 'The letter is not signed by the CPA.', member: { id: 44, name: 'Pia Partner' } }),
  ],
  retention: { investor_record_months: null },
});
const PERIODS = { periods: [{ key: 'kyc_v1', months: 24 }, { key: 'accreditation_v1', label: 'Accreditation evidence', months: 12, applied: true }], can_change: false };

/* ------------------------------------------------------------------ *
 * The model
 * ------------------------------------------------------------------ */

test('the tab has its own address under KYC & KYB', () => {
  assert.deepEqual(viewOf('/admin/kyc/accreditation'), { tab: 'accreditation', person: null, business: null });
  const page = read('frontend/src/pages/admin/ConsolePages.jsx');
  assert.ok(page.includes('<HeaderTab to="/admin/kyc/accreditation" data-testid="kyc-tab-accreditation">Accreditation</HeaderTab>'));
  assert.match(read('frontend/src/App.jsx'), /<Route path="\/admin\/kyc\/:tab" element=\{guard\(\['admin'\], <KycPage \/>\)\} \/>/, 'the existing tab route reaches it');
});

test('every state the Worker can return has a word; chips are Waiting and All', () => {
  // EVIDENCE_STATES in services/accreditationEvidence.ts.
  const src = read('cloudflare-worker/src/services/accreditationEvidence.ts');
  const states = /EVIDENCE_STATES = \[([^\]]+)\]/.exec(src)[1].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1));
  assert.deepEqual(Object.keys(STATE_WORD).sort(), states.sort());
  assert.deepEqual(CHIPS.map((c) => c.key), ['open', 'all']);
});

test('what a reviewer may do: open letters only, and never their own', () => {
  assert.deepEqual(allowed(L(), 2), { open: true, start: true, accept: true, sendBack: true, own: false });
  assert.deepEqual(allowed(L({ status: 'in_review' }), 2), { open: true, start: false, accept: true, sendBack: true, own: false });
  for (const s of ['accepted', 'sent_back', 'expired']) {
    const a = allowed(L({ status: s }), 2);
    assert.deepEqual([a.start, a.accept, a.sendBack], [false, false, false], s);
  }
  // Mutation checked: drop the own check → the reviewer's own letter offers Accept.
  const own = allowed(L({ member: { id: 2, name: 'Ada Admin' } }), 2);
  assert.deepEqual([own.start, own.accept, own.sendBack, own.own], [false, false, false, true]);
  assert.equal(allowed(L({ member: { id: '2' } }), 2).own, true, 'ids compare as numbers');
});

test('a row: who, basis, file, state, decision, and kept-until only from the Worker', () => {
  const r = letterRow(L());
  assert.deepEqual([r.who, r.basis, r.uploaded, r.file, r.state, r.decided, r.kept], ['Ines Investor', 'Letter from a CPA', '20 Nov 2026', 'PDF · 240 KB', 'New', null, null]);
  assert.equal(letterRow(L({ member: { id: 42, name: null } })).who, 'Account 42');
  const acc = letterRow(L({ status: 'accepted', expires_at: '2027-11-01T10:00:00.000Z' }));
  assert.deepEqual([acc.decided, acc.kept], ['Valid until 1 Nov 2027', 'Kept for a period not set yet']);
  // Mutation checked: compute a kept-until date from expires_at → a date appears with #5510 unset.
  assert.equal(letterRow(L({ status: 'accepted', expires_at: '2027-11-01T10:00:00.000Z', kept_until: '2034-11-01T10:00:00.000Z' })).kept, 'Kept until 1 Nov 2034');
  assert.equal(letterRow(L({ status: 'expired', expires_at: '2026-11-01T00:00:00.000Z' })).decided, 'Expired 1 Nov 2026');
  const back = letterRow(L({ status: 'sent_back', reviewed_at: '2026-10-20T10:00:00.000Z', review_reason: 'Not signed.' }));
  assert.deepEqual([back.decided, back.reason], ['Sent back 20 Oct 2026', 'Not signed.']);
  assert.equal(letterRow(L({ review_reason: 'leak' })).reason, null, 'a reason shows only on a sent-back letter');
  assert.equal(letterRow(L({ status: 'mystery' })).state, 'Not recorded');
});

test('retention: #5510 unset says so; the accept line names HQ’s period or says it is HQ’s', () => {
  assert.match(retentionLine({ investor_record_months: null }), /not set yet\. No letter is deleted until it is\.$/);
  assert.equal(retentionLine({ investor_record_months: 84 }), 'A letter is kept for its accreditation period plus 84 months.');
  assert.equal(accreditationMonths(PERIODS), 12);
  assert.equal(accreditationMonths(null), null);
  assert.equal(acceptLine({ who: 'Ines Investor' }, 12), 'Ines Investor’s accreditation requirement is met for 12 months from today. They see it on their Trust page.');
  assert.match(acceptLine({ who: 'Ines Investor' }, null), /for the accreditation period HQ sets/);
});

test('leads, reason bounds, refusals and the done lines', () => {
  assert.equal(listLead([], 'open'), 'No letter is waiting for a decision.');
  assert.equal(listLead([1, 2], 'open'), '2 letters are waiting for a decision, oldest first.');
  assert.equal(listLead([1], 'all'), '1 letter, waiting ones first.');
  // Mutation checked: min 9 → a nine-character reason passes.
  assert.match(reasonProblem('123456789'), /10 to 500/);
  assert.equal(reasonProblem('1234567890'), null);
  assert.match(reasonProblem('x'.repeat(501)), /10 to 500/);
  assert.equal(refusalWord({ code: 'own_letter' }), 'Another reviewer decides your own letter.');
  assert.match(refusalWord({ code: 'step_up_required' }), /nothing was decided/);
  assert.match(refusalWord({ status: 423 }), /paused studio/);
  assert.match(refusalWord({ code: 'letter_decided' }), /already decided/);
  assert.equal(refusalWord({ message: 'Odd.' }), 'Odd.');
  assert.equal(doneLine({ status: 'accepted', expires_at: '2027-11-30T10:00:00.000Z' }, { who: 'Ines Investor' }), 'Accepted. Ines Investor is accredited until 30 Nov 2027.');
  assert.equal(doneLine({ status: 'sent_back' }, { who: 'Ines Investor' }), 'Sent back to Ines Investor with your reason.');
});

test('the security ledger reads and names every accreditation action the Worker logs', async () => {
  const route = read('cloudflare-worker/src/routes/trust_accreditation.ts');
  const logged = [...new Set([...route.matchAll(/'(accreditation_(?:queue|document)_access|accreditation_(?:review_started|accepted|sent_back))'/g)].map((m) => m[1]))].sort();
  assert.equal(logged.length, 5);
  const feed = read('cloudflare-worker/src/services/adminSecurity/governanceFeed.ts');
  const list = feed.slice(feed.indexOf('const ACTOR_SIDE_ACTIONS = ['), feed.indexOf('];', feed.indexOf('const ACTOR_SIDE_ACTIONS = [')));
  const { eventLabel } = await import('../src/pages/hq/security/eventsModel.js');
  for (const a of logged) {
    assert.ok(list.includes(`'${a}'`), `${a} in ACTOR_SIDE_ACTIONS`);
    assert.doesNotMatch(eventLabel({ source: 'activity_logs', action: a }).label, /^Accreditation (queue|document) access$|_/, `${a} has a word, not its id`);
    assert.match(eventLabel({ source: 'activity_logs', action: a }).label, /^Accreditation letters? /);
  }
});

/* ------------------------------------------------------------------ *
 * Mounted
 * ------------------------------------------------------------------ */

const response = (body, status = 200) => ({
  ok: status < 400, status, type: 'basic', redirected: false,
  headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
  json: async () => body, text: async () => JSON.stringify(body),
});
const blob = () => ({
  ok: true, status: 200, type: 'basic', redirected: false,
  headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/pdf' : null) },
  blob: async () => ({ size: 4 }),
});

function handler(over = {}) {
  return (url, options = {}) => {
    for (const [k, f] of Object.entries(over)) if (url.includes(k) && (!f.method || f.method === (options.method || 'GET'))) return f.answer(url, options);
    if (url.includes('/api/kyc/admin/accreditation?status=all')) return response(ALL());
    if (url.includes('/api/kyc/admin/accreditation?status=open')) return response(OPEN());
    if (/\/api\/kyc\/admin\/accreditation\/\d+\/file/.test(url)) return blob();
    if (url.includes('/api/kyc/admin/periods')) return response(PERIODS);
    return response({});
  };
}

async function mounted(element, { handle = handler() } = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, open: globalThis.open, alert: globalThis.alert, confirm: globalThis.confirm, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const requests = [];
  const popups = [];
  globalThis.fetch = async (u, options = {}) => {
    requests.push({ url: String(u), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    return handle(String(u), options);
  };
  globalThis.open = (...a) => { popups.push(['open', ...a]); return null; };
  globalThis.alert = (...a) => popups.push(['alert', ...a]);
  globalThis.confirm = (...a) => { popups.push(['confirm', ...a]); return true; };
  URL.createObjectURL = () => 'blob:letter';
  URL.revokeObjectURL = () => {};
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, null, element)));
  const flush = () => act(async () => { for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r)); });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props_ = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => nodes().find((n) => props_(n)['data-testid'] === id);
  return {
    requests, popups, flush, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)), all: () => text(document.body),
    count: (id) => nodes().filter((n) => props_(n)['data-testid'] === id).length,
    click: async (id) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props_(n).onClick({ preventDefault() {} }); }); await flush(); },
    change: async (id, value) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props_(n).onChange({ target: { value } }); }); await flush(); },
    async close() {
      await act(async () => root.unmount());
      Object.assign(globalThis, { fetch: previous.fetch, open: previous.open, alert: previous.alert, confirm: previous.confirm });
      URL.createObjectURL = previous.create; URL.revokeObjectURL = previous.revoke;
      restore();
    },
  };
}
const writes = (r) => r.requests.filter((q) => q.method !== 'GET' && q.url.startsWith('/api/kyc/'));

test('mounted: the waiting letters, oldest first, with no file in the list and nothing written', async () => {
  const r = await mounted(h(KycAccreditation, { me: ADMIN }));
  try {
    assert.ok(r.requests.some((q) => q.url === '/api/kyc/admin/accreditation?status=open'));
    assert.equal(r.count('kyc-accr-row'), 2);
    assert.equal(r.textOf('kyc-accr-lead'), '2 letters are waiting for a decision, oldest first.');
    assert.equal(r.textOf('kyc-accr-state-7'), 'New');
    assert.equal(r.textOf('kyc-accr-state-8'), 'In review');
    assert.equal(r.textOf('kyc-accr-who-8'), 'Account 42');
    assert.ok(r.has('kyc-accr-start-7') && !r.has('kyc-accr-start-8'), 'only a new letter is marked In review');
    assert.match(r.textOf('kyc-accr-retention'), /not set yet/);
    assert.deepEqual(writes(r), []);
    await r.click('kyc-accr-chip-all');
    assert.ok(r.requests.some((q) => q.url === '/api/kyc/admin/accreditation?status=all'));
    assert.equal(r.count('kyc-accr-row'), 4);
    assert.equal(r.textOf('kyc-accr-decided-5'), 'Valid until 1 Nov 2027 · Kept for a period not set yet');
    assert.equal(r.textOf('kyc-accr-reason-4'), 'Reason given: The letter is not signed by the CPA.');
    assert.ok(!r.has('kyc-accr-accept-5') && !r.has('kyc-accr-sendback-4'), 'a decided letter offers no decision');
    assert.deepEqual(r.popups, []);
  } finally { await r.close(); }
});

test('mounted: Open letter reads the bytes into the page’s viewer, never a new tab', async () => {
  const r = await mounted(h(KycAccreditation, { me: ADMIN }));
  try {
    await r.click('kyc-accr-open-8');
    // Mutation checked: read a fixed letter → the request names another id.
    assert.deepEqual(r.requests.filter((q) => q.url.includes('/file')).map((q) => q.url), ['/api/kyc/admin/accreditation/8/file']);
    assert.ok(r.has('kyc-viewer-page'));
    assert.match(r.textOf('kyc-viewer-watermark'), /Viewed by Ada Admin/);
    assert.deepEqual(r.popups, []);
  } finally { await r.close(); }
});

test('mounted: Accept names HQ’s period, sends one decision, and reads the list again', async () => {
  const r = await mounted(h(KycAccreditation, { me: ADMIN }), { handle: handler({
    '/api/kyc/admin/accreditation/7/decision': { method: 'POST', answer: () => response({ id: 7, status: 'accepted', expires_at: '2027-11-30T10:00:00.000Z', period_months: 12 }) },
  }) });
  try {
    await r.click('kyc-accr-accept-7');
    assert.match(r.textOf('kyc-accr-accept-line'), /for 12 months from today/);
    assert.deepEqual(writes(r), [], 'nothing is decided before the dialog’s button');
    const before = r.requests.filter((q) => q.url.includes('status=open')).length;
    await r.click('kyc-accr-acceptdlg-go');
    assert.deepEqual(writes(r).map((q) => [q.method, q.url, q.body]), [['POST', '/api/kyc/admin/accreditation/7/decision', { decision: 'accept' }]]);
    assert.equal(r.textOf('kyc-accr-done'), 'Accepted. Ines Investor is accredited until 30 Nov 2027.');
    assert.ok(r.requests.filter((q) => q.url.includes('status=open')).length > before, 'the list is read again');
  } finally { await r.close(); }
});

test('mounted: Send back needs 10 to 500 characters and says a refusal in words', async () => {
  const r = await mounted(h(KycAccreditation, { me: ADMIN }), { handle: handler({
    '/api/kyc/admin/accreditation/8/decision': { method: 'POST', answer: () => response({ error: 'Another reviewer decides your own letter.', code: 'own_letter' }, 403) },
  }) });
  try {
    await r.click('kyc-accr-sendback-8');
    await r.change('kyc-accr-sendback-reason', 'Too short');
    assert.match(r.textOf('kyc-accr-sendback-hint'), /10 to 500/);
    await r.click('kyc-accr-sendback-go');
    assert.deepEqual(writes(r), [], 'a short reason sends nothing');
    await r.change('kyc-accr-sendback-reason', '  The letter is not signed.  ');
    await r.click('kyc-accr-sendback-go');
    assert.deepEqual(writes(r).map((q) => q.body), [{ decision: 'send_back', reason: 'The letter is not signed.' }]);
    assert.equal(r.textOf('kyc-accr-sendback-refused'), 'Another reviewer decides your own letter.');
    assert.ok(r.has('kyc-accr-sendback'), 'the dialog stays open on a refusal');
  } finally { await r.close(); }
});

test('mounted: a reviewer’s own letter offers no decision; a failed read is not an empty list', async () => {
  let fail = true;
  const r = await mounted(h(KycAccreditation, { me: { ...ADMIN, id: 41 } }), { handle: handler({
    '/api/kyc/admin/accreditation?status=open': { answer: () => (fail ? response({ error: 'Unreadable.' }, 503) : response(OPEN())) },
  }) });
  try {
    assert.ok(r.has('kyc-accr-failed'));
    assert.ok(!r.has('kyc-accr-lead'), 'never “No letter is waiting” after a failed read');
    assert.match(r.all(), /This is not a sign that there are none/);
    fail = false;
    await r.click('kyc-accr-failed-retry');
    assert.ok(r.has('kyc-accr-own-7'));
    assert.ok(!r.has('kyc-accr-accept-7') && !r.has('kyc-accr-start-7') && !r.has('kyc-accr-sendback-7'));
    assert.ok(r.has('kyc-accr-accept-8'), 'someone else’s letter is still decided');
  } finally { await r.close(); }
});

test('mounted: KYC & KYB’s body draws Accreditation at its address', async () => {
  const r = await mounted(h(KycTabBody, { view: viewOf('/admin/kyc/accreditation'), people: null }));
  try {
    assert.ok(r.has('kyc-accreditation'));
    assert.ok(!r.has('kyc-people'));
  } finally { await r.close(); }
});
