/**
 * D9069 (#9069): the operator and reviewer side of introductions through Axal. The pure rules in
 * `pages/introOperator/operatorModel.js`, and the real pages mounted with `fetch` stubbed, on synthetic records only:
 *
 *   · the operator never sees the requester's private notes, even if a read carried one;
 *   · the recorded contact is its own visible action: its own button, its own confirmation, one idempotency key kept
 *     through a lost answer, and no other action records contact;
 *   · a save the Worker refuses with revision_conflict says someone else saved first, shows the newer case and keeps
 *     what was typed; a competing readiness decision says someone else decided first and keeps the choice;
 *   · who may read is the Worker's: a refused read shows the refusal, and a refused write closes the writes;
 *   · the page's moves are the Worker's OPERATOR_TRANSITIONS.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/intro_operator_reviewer_9069.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { register } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';

register(new URL('./_airailRender-hook.mjs', import.meta.url));
const M = await import('../src/pages/introOperator/operatorModel.js');
const { AuthProvider } = await import('../src/hooks/useAuthSync.jsx');
const { default: OperatorQueuePage } = await import('../src/pages/introOperator/OperatorQueuePage.jsx');
const { default: OperatorCasePage } = await import('../src/pages/introOperator/OperatorCasePage.jsx');
const { default: ReviewerQueuePage } = await import('../src/pages/introOperator/ReviewerQueuePage.jsx');
const { default: ReviewerCasePage } = await import('../src/pages/introOperator/ReviewerCasePage.jsx');

const h = React.createElement;
const tick = () => new Promise((r) => setTimeout(r, 0));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refusal = (status, error, message) => json({ error, message }, status);

/* ---------- synthetic records ---------- */

const ME = { id: 41, role: 'admin', name: 'Operator Example' };
const CASE = {
  uid: 'ir_synthetic9069', service_type: 'directory_introduction', state: 'in_review', next_actor: 'operator', revision: 5,
  target: { kind: 'directory_person', entry_uid: 'p-synthetic', display_name: 'Person Example', provisional_uid: null, provisional_status: null, organization_entry_uid: null, organization_name: null, recipient_identified: true },
  purpose: 'Synthetic purpose', shareable_brief: 'Synthetic brief', consent_status: 'not_asked', outcome_note: null, operator_assigned: true,
  policy_version: 1, created_at: '2026-11-27 09:00:00', updated_at: '2026-11-27 09:05:00', submitted_at: '2026-11-27 09:01:00', closed_at: null,
  requester_user_id: 7, operator_user_id: ME.id,
  policy_snapshot: { uid: 'pol', version: 1, requirements: ['professional_profile', 'capacity'], checked_at: '2026-11-27T09:01:00.000Z' },
  events: [{ type: 'submitted', from_state: 'draft', to_state: 'submitted', by: 'requester', at: '2026-11-27 09:01:00', detail: {}, visibility: 'requester', actor_user_id: 7 }],
  contact_attempts: [],
};

/* ---------- the pure rules ---------- */

test('the page offers the Worker’s moves: OPERATOR_TRANSITIONS matches the service', () => {
  const src = readFileSync('cloudflare-worker/src/services/introductionRequests.ts', 'utf8');
  const block = src.slice(src.indexOf('export const OPERATOR_TRANSITIONS'), src.indexOf('};', src.indexOf('export const OPERATOR_TRANSITIONS')));
  const worker = Object.fromEntries([...block.matchAll(/(\w+): \[([^\]]*)\]/g)].map(([, k, v]) => [k, [...v.matchAll(/'(\w+)'/g)].map((x) => x[1])]));
  assert.ok(Object.keys(worker).length >= 8, 'the service table was read');
  assert.deepEqual({ ...M.OPERATOR_TRANSITIONS }, worker);
});

test('case actions come from the case’s state and operator, and a refused write closes them all', () => {
  const unassigned = { ...CASE, state: 'submitted', operator_user_id: null };
  assert.equal(M.caseActions(unassigned, ME.id).assign, true);
  assert.equal(M.caseActions({ ...unassigned, operator_user_id: 9 }, ME.id).assign, false, 'taken by another');
  assert.deepEqual(M.caseActions(CASE, ME.id).moves, ['needs_information', 'outreach_ready', 'unavailable']);
  assert.deepEqual(M.caseActions({ ...CASE, operator_user_id: 9 }, ME.id).moves, [], 'not mine: no moves');
  assert.equal(M.caseActions(CASE, ME.id).contact, false, 'no contact before outreach_ready');
  assert.equal(M.caseActions({ ...CASE, state: 'outreach_ready' }, ME.id).contact, true);
  const open = { ...CASE, state: 'contacted', contact_attempts: [{ uid: 'a1', delivery_state: 'uncertain' }] };
  assert.deepEqual([M.caseActions(open, ME.id).contact, M.caseActions(open, ME.id).reconcile], [false, true], 'settle an open attempt first');
  assert.equal(M.caseActions(CASE, ME.id).recipient, true);
  assert.deepEqual(M.caseActions(CASE, ME.id, true), { assign: false, moves: [], recipient: false, contact: false, mine: false, reconcile: false });
  assert.equal(M.ownerWord({ operator_user_id: null }, 1).word, 'Unassigned');
  assert.equal(M.ownerWord({ operator_user_id: 1 }, 1).word, 'You');
  assert.equal(M.ownerWord({ operator_user_id: 2 }, 1).word, 'Another operator');
  assert.match(M.operatorRefusal({ status: 409, code: 'revision_conflict' }), /^Someone else saved first\./);
  assert.match(M.operatorRefusal({ status: 409, code: 'readiness_not_awaiting_review' }), /^Someone else decided first\./);
  assert.equal(M.operatorRefusal({ status: 500, message: 'raw' }), 'Not saved. What you typed is kept here.');
  assert.equal(M.waitingDays('2026-11-20 00:00:00', Date.parse('2026-11-23T12:00:00Z')), 3);
});

/* ---------- mounting a page with fetch stubbed ---------- */

async function mount(element, url, path, route) {
  const restoreDoc = installDocument();
  globalThis.localStorage?.setItem?.('user', JSON.stringify(ME));
  const prevMatch = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init = {}) => {
    const full = String(u).replace(/^.*?\/api(?=\/)/, '');
    const [p, query = ''] = full.split('?');
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    if (p === '/auth/me') return json(ME);
    calls.push({ method, path: p, query, body });
    const out = await route(method, p, body, query);
    return out instanceof Response ? out : json(out ?? {});
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(Routes, null, h(Route, { path, element })))));
  });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join(' ') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await tick(); }); };
  await settle();
  return {
    calls,
    settle,
    text: () => textOf(container).replace(/\s+/g, ' ').trim(),
    buttons: (label) => walk(container).filter((n) => n.tagName === 'BUTTON' && textOf(n).replace(/\s+/g, ' ').trim() === label),
    inputs: (tag, pred = () => true) => walk(container).filter((n) => n.tagName === tag && pred(n)),
    props,
    async click(node, what) {
      assert.ok(node, `${what} is drawn`);
      assert.ok(!props(node).disabled, `${what} can be used`);
      await act(async () => { props(node).onClick?.({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    },
    async change(node, value, what) {
      assert.ok(node, `${what} is drawn`);
      await act(async () => { props(node).onChange?.({ target: { value, checked: value } }); });
      await settle();
    },
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = orig; globalThis.matchMedia = prevMatch; globalThis.localStorage?.removeItem?.('user'); restoreDoc(); },
  };
}
const caseAt = (route) => mount(h(OperatorCasePage), `/hq/network/introductions/${CASE.uid}`, '/hq/network/introductions/:uid', route);

test('case: the requester’s private notes are never shown, even when a read carries them', async () => {
  const m = await caseAt((method, p) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: { ...CASE, private_notes: 'SYNTHETIC PRIVATE NOTE' } };
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(m.text(), /Member #7 → Person Example/);
    assert.match(m.text(), /Synthetic purpose/);
    assert.doesNotMatch(m.text(), /SYNTHETIC PRIVATE NOTE/);
    assert.match(m.text(), /Theirs only\. It is not part of this case and never shown here\./);
  } finally { await m.unmount(); }
});

test('case: a conflicting save says someone else saved first, shows the newer case and keeps the typed question', async () => {
  let current = CASE;
  const moves = [];
  const m = await caseAt((method, p, body) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: current };
    if (method === 'POST' && p === `/intro-requests/operator/requests/${CASE.uid}/move`) {
      moves.push(body);
      if (moves.length === 1) { current = { ...CASE, revision: 6, updated_at: '2026-11-27 09:30:00' }; return refusal(409, 'revision_conflict', 'raw server words'); }
      return { request: { ...current, state: 'needs_information', revision: 7 } };
    }
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    await m.click(m.buttons('Request information')[0], 'Request information');
    const area = () => m.inputs('TEXTAREA')[0];
    await m.change(area(), 'Which person do you mean?', 'question');
    await m.click(m.buttons('Request information').at(-1), 'save Request information');
    assert.deepEqual(moves[0], { expected_revision: 5, to: 'needs_information', question: 'Which person do you mean?' });
    assert.match(m.text(), /Someone else saved first\. The case changed before your save arrived \(now revision 6, In review\)/);
    assert.match(m.text(), /what you typed is kept/);
    assert.doesNotMatch(m.text(), /raw server words/);
    assert.equal(m.props(area()).value, 'Which person do you mean?', 'the typed question is kept');
    await m.click(m.buttons('Request information').at(-1), 'save again');
    assert.equal(moves[1].expected_revision, 6, 'the second save sends the newer revision');
    assert.match(m.text(), /Needs information/);
  } finally { await m.unmount(); }
});

test('case: contact is its own confirmed action, sends nothing else, and keeps one key through a lost answer', async () => {
  const ready = { ...CASE, state: 'outreach_ready' };
  let mode = 'lost';
  const m = await caseAt((method, p) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: mode === 'done' ? { ...ready, state: 'contacted', revision: 6 } : ready };
    if (method === 'POST' && p === `/intro-requests/operator/requests/${CASE.uid}/contact-attempts`) {
      if (mode === 'lost') throw new TypeError('network down');
      mode = 'done';
      return json({ attempt: { uid: 'ica_1' }, replayed: false }, 201);
    }
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(m.text(), /Contact with Person Example is recorded only by Record contact/);
    assert.equal(m.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/intro-requests')).length, 0, 'opening the case records nothing');
    await m.click(m.buttons('Record contact')[0], 'Record contact');
    const record = () => m.buttons('Record contact').at(-1);
    assert.ok(m.props(record()).disabled, 'no channel and no confirmation: Record stays off');
    await m.change(m.inputs('INPUT', (n) => m.props(n).value === 'phone')[0], 'phone', 'channel');
    assert.ok(m.props(record()).disabled, 'no confirmation yet: Record stays off');
    await m.change(m.inputs('INPUT', (n) => m.props(n).type === 'checkbox')[0], true, 'confirmation');
    await m.click(record(), 'confirm Record contact');
    const posts = () => m.calls.filter((c) => c.path.endsWith('/contact-attempts'));
    assert.equal(posts().length, 1);
    assert.equal(posts()[0].body.channel, 'phone');
    assert.equal(posts()[0].body.expected_revision, 5);
    assert.match(posts()[0].body.idempotency_key, /^ir-.{8,}/);
    assert.match(m.text(), /The answer did not arrive\. What you typed is kept/);
    assert.doesNotMatch(m.text(), /Not saved\. The answer did not arrive/, 'a lost answer is not called unsaved');
    mode = 'answer';
    await m.click(record(), 'retry Record contact');
    assert.equal(posts().length, 2);
    assert.equal(posts()[1].body.idempotency_key, posts()[0].body.idempotency_key, 'the retry reuses the first key');
    assert.match(m.text(), /Contact with Person Example recorded\. Nothing was sent\./);
    assert.ok(m.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/intro-requests')).every((c) => c.path.endsWith('/contact-attempts')), 'no other write was sent');
  } finally { await m.unmount(); }
});

test('case: a refused write for a grant closes the writes; another operator’s case offers none', async () => {
  const m = await caseAt((method, p) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: CASE };
    if (method === 'POST' && p.endsWith('/move')) return refusal(403, 'operator_grant_required', 'raw');
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    await m.click(m.buttons('Mark ready for outreach')[0], 'Mark ready for outreach');
    await m.click(m.buttons('Mark ready for outreach').at(-1), 'save');
    assert.match(m.text(), /Working a request needs the operator grant/);
    assert.equal(m.buttons('Request information').length, 0, 'no write is offered after the Worker refused one');
  } finally { await m.unmount(); }
  const other = await caseAt((method, p) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: { ...CASE, operator_user_id: 99 } };
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(other.text(), /Another operator is assigned\. Only they can act on this case/);
    assert.equal(other.buttons('Request information').length + other.buttons('Mark ready for outreach').length, 0);
  } finally { await other.unmount(); }
});

test('queue: each view’s count is its own read’s total, and a take sends the revision read', async () => {
  const row = { ...CASE, state: 'submitted', operator_user_id: null, revision: 2 };
  const m = await mount(h(OperatorQueuePage), '/hq/network/introductions', '/hq/network/introductions', (method, p, body, q) => {
    if (method === 'GET' && p === '/intro-requests/operator/queue') {
      if (q.startsWith('state=submitted')) return { total: 3, items: q.includes('limit=1') ? [] : [row], next_cursor: null };
      if (q.startsWith('mine=1')) return { total: 6, items: [], next_cursor: null };
      return refusal(500, 'boom', 'raw');
    }
    if (method === 'POST' && p.endsWith('/assign')) { assert.deepEqual(body, { expected_revision: 2 }); return refusal(409, 'request_not_awaiting_assignment', 'raw'); }
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(m.text(), /3 Unassigned 6 Assigned to me/);
    assert.match(m.text(), /Unreadable|could not be read|Unavailable/i, 'the failed count says so');
    assert.doesNotMatch(m.text(), /SYNTHETIC/);
    await m.click(m.buttons('Take this case')[0], 'Take this case');
    assert.match(m.text(), /Not taken\. Someone else took this case first\./);
  } finally { await m.unmount(); }
});

test('queue and reviewer: a read the Worker refuses shows the refusal and nothing else', async () => {
  const q = await mount(h(OperatorQueuePage), '/hq/network/introductions', '/hq/network/introductions', () => refusal(403, 'network_staff_required', 'raw'));
  try {
    assert.match(q.text(), /open to named operators and Network reviewers/);
    assert.equal(q.buttons('Take this case').length, 0);
  } finally { await q.unmount(); }
  const r = await mount(h(ReviewerQueuePage), '/hq/network/requester-reviews', '/hq/network/requester-reviews', () => refusal(403, 'reviewer_entitlement_required', 'raw'));
  try {
    assert.match(r.text(), /Requester reviews are open to Network reviewers/);
    assert.doesNotMatch(r.text(), /Nothing is waiting for review/, 'a refusal is never an empty queue');
  } finally { await r.unmount(); }
});

test('reviewer: a competing decision says someone else decided first and keeps the choice', async () => {
  const item = { user_id: 7, requirement_key: 'professional_profile', value: { headline: 'Synthetic headline' }, has_evidence_ref: false, updated_at: '2026-11-25 10:00:00' };
  const decisions = [];
  const m = await mount(h(ReviewerCasePage), '/hq/network/requester-reviews/7/professional_profile', '/hq/network/requester-reviews/:userId/:key', (method, p, body) => {
    if (method === 'GET' && p === '/intro-requests/operator/readiness') return { total: 1, items: [item] };
    if (method === 'POST' && p === '/intro-requests/operator/readiness/7/professional_profile') { decisions.push(body); return refusal(409, 'readiness_not_awaiting_review', 'raw'); }
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(m.text(), /Synthetic headline/);
    const record = () => m.buttons('Record decision').at(-1);
    assert.ok(m.props(record()).disabled, 'no choice: no decision');
    const approve = () => m.inputs('INPUT', (n) => m.props(n).value === 'approved')[0];
    await m.change(approve(), 'approved', 'Approve');
    await m.click(record(), 'Record decision');
    assert.deepEqual(decisions, [{ decision: 'approved' }]);
    assert.match(m.text(), /Someone else decided first\./);
    assert.match(m.text(), /Your decision \(Approve\) was not saved and stays selected below\./);
    assert.equal(m.props(approve()).checked, true, 'the choice stays selected');
    assert.ok(m.buttons('Record decision').every((b) => m.props(b).disabled), 'a decided case takes no second decision');
  } finally { await m.unmount(); }
});

/* ---------- D9069-p2 (#9664): the display names the Worker serves, and Member #<id> without one ---------- */

test('personLabel: the served name, else Member #<id>; a blank name is no name', () => {
  assert.equal(M.personLabel('Ada Example', 7), 'Ada Example');
  assert.equal(M.personLabel('  Ada Example  ', 7), 'Ada Example');
  assert.equal(M.personLabel(null, 7), 'Member #7');
  assert.equal(M.personLabel('   ', 7), 'Member #7');
  assert.equal(M.personLabel(undefined, null), null);
});

test('case: the title and each event name the person when the Worker serves a name, and fall back to Member #<id>', async () => {
  const named = {
    ...CASE, requester_name: 'Ada Example', operator_name: 'Operator Example',
    events: [
      { ...CASE.events[0], actor_name: 'Ada Example' },
      { type: 'assigned', from_state: 'submitted', to_state: 'in_review', by: 'operator', at: '2026-11-27 09:02:00', detail: {}, visibility: 'operator', actor_user_id: 99, actor_name: null },
    ],
  };
  const m = await caseAt((method, p) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: named };
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(m.text(), /Ada Example → Person Example/);
    assert.doesNotMatch(m.text(), /Member #7/, 'a served name replaces the id');
    assert.match(m.text(), /The requester submitted the request Ada Example · The requester sees this/);
    assert.match(m.text(), /An operator took the case Member #99 · Axal only/, 'a null name keeps the id');
  } finally { await m.unmount(); }
  const plain = await caseAt((method, p) => {
    if (method === 'GET' && p === `/intro-requests/operator/requests/${CASE.uid}`) return { request: { ...CASE, requester_name: null } };
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(plain.text(), /Member #7 → Person Example/);
    assert.match(plain.text(), /The requester submitted the request Member #7 · The requester sees this/);
  } finally { await plain.unmount(); }
});

test('queues: a row names the member when served, else Member #<id>', async () => {
  const rows = [{ ...CASE, uid: 'ir_named', requester_name: 'Ada Example' }, { ...CASE, uid: 'ir_plain', requester_user_id: 8, requester_name: null }];
  const q = await mount(h(OperatorQueuePage), '/hq/network/introductions', '/hq/network/introductions', (method, p) => {
    if (method === 'GET' && p === '/intro-requests/operator/queue') return { total: 2, items: rows, next_cursor: null };
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(q.text(), /Ada Example/);
    assert.doesNotMatch(q.text(), /Member # ?7/);
    assert.match(q.text(), /Member # ?8/);
  } finally { await q.unmount(); }
  const items = [
    { user_id: 7, member_name: 'Ada Example', reviewer_name: null, requirement_key: 'capacity', value: {}, has_evidence_ref: false, updated_at: '2026-11-25 10:00:00' },
    { user_id: 8, member_name: null, reviewer_name: null, requirement_key: 'capacity', value: {}, has_evidence_ref: false, updated_at: '2026-11-25 10:00:00' },
  ];
  const r = await mount(h(ReviewerQueuePage), '/hq/network/requester-reviews', '/hq/network/requester-reviews', (method, p) => {
    if (method === 'GET' && p === '/intro-requests/operator/readiness') return { total: 2, items };
    throw new Error(`unexpected ${method} ${p}`);
  });
  try {
    assert.match(r.text(), /Ada Example/);
    assert.doesNotMatch(r.text(), /Member # ?7/);
    assert.match(r.text(), /Member # ?8/);
  } finally { await r.unmount(); }
});

test('reviewer case: the title and breadcrumb name the member when served, else Member #<id>', async () => {
  const at = (item) => mount(h(ReviewerCasePage), '/hq/network/requester-reviews/7/capacity', '/hq/network/requester-reviews/:userId/:key', (method, p) => {
    if (method === 'GET' && p === '/intro-requests/operator/readiness') return { total: 1, items: [item] };
    throw new Error(`unexpected ${method} ${p}`);
  });
  const base = { user_id: 7, requirement_key: 'capacity', value: { capacity: 'Synthetic capacity' }, has_evidence_ref: false, updated_at: '2026-11-25 10:00:00', reviewer_name: null };
  const m = await at({ ...base, member_name: 'Ada Example' });
  try {
    const t = m.text();
    assert.equal((t.match(/Ada Example · /g) || []).length + (t.match(/ · Ada Example/g) || []).length, 2, 'title and breadcrumb both name the member');
    assert.doesNotMatch(t, /Member #7/);
  } finally { await m.unmount(); }
  const plain = await at({ ...base, member_name: null });
  try {
    const t = plain.text();
    assert.equal((t.match(/Member #7 · /g) || []).length + (t.match(/ · Member #7/g) || []).length, 2, 'title and breadcrumb keep the id');
  } finally { await plain.unmount(); }
});

/* ---------- source rules ---------- */

test('the operator pages never read private notes, never send, and call only mounted operator routes', () => {
  const dir = 'frontend/src/pages/introOperator';
  const files = readdirSync(dir).filter((f) => /\.(jsx?|mjs)$/.test(f));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const src = codeOnly(readFileSync(`${dir}/${f}`, 'utf8'));
    assert.doesNotMatch(src, /private_notes/, `${f} reads the requester's private notes`);
    assert.doesNotMatch(src, /transport|\.send\(|\b(e|err|error)\??\.message\b/, `${f} sends or shows a raw message`);
  }
  const client = codeOnly(readFileSync('frontend/src/lib/api/introRequestsOperator.js', 'utf8'));
  for (const m of client.matchAll(/`(\/intro-requests[^`]*)`|'(\/intro-requests[^']*)'/g)) {
    assert.match(m[1] || m[2], /^\/intro-requests\/operator\//, 'every call is an operator route');
  }
  const routes = readFileSync('frontend/src/routes/networkIntroOperator.jsx', 'utf8');
  assert.doesNotMatch(codeOnly(routes), /hqOnly\(/, 'the route does not narrow the Worker’s grant to Super Admins');
});
