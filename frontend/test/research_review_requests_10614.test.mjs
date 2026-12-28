/**
 * D10614 part 4 (#10614): "Request review" under an Ask answer, and the Super Admin's Corrections list. A note is kept
 * when a request does not send, a failed read is never shown as none, and the list is reached from the Library only by
 * a Super Admin.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_review_requests_10614.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act, useState } from 'react';
import CorrectionsPage from '../src/pages/research/CorrectionsPage.jsx';
import ReviewRequests from '../src/pages/research/ReviewRequests.jsx';
import { NOTE_LIMIT, requestLine, sourceLine, subjectLine } from '../src/pages/research/reviewRequestWords.js';
import { researchReviewRequestsApi as client } from '../src/lib/api/researchReviewRequests.js';
import { REVIEW_REFUSALS } from '../../cloudflare-worker/src/routes/research_review_requests.ts';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';

const h = React.createElement;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const button = (ui, label) => ui.nodes().find((n) => ui.props(n)?.type && ui.props(n).onClick !== undefined && textOf(n).startsWith(label)) || null;
const tag = (ui, name) => ui.nodes().filter((n) => String(n.tagName || n.nodeName).toLowerCase() === name);
const OPEN = { uid: 'r1', n: 1, subject: 'correction', note: 'Look', requested_at: '2026-12-02 09:00:00', reviewed_at: null };
const ready = (over = {}) => ({ state: 'ready', offered: [{ n: 1, subject: 'correction' }, { n: 3, subject: 'withdrawal' }], items: [], ...over });

function Host({ reviews }) {
  const [answer, setAnswer] = useState({ uid: 'a', reviews });
  return h(ReviewRequests, { answer, onSent: (next) => setAnswer((a) => ({ ...a, reviews: next })) });
}
async function mount(node, stubs = {}) {
  const original = { ...client };
  Object.assign(client, stubs);
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/research'] }, node)); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const settle = async () => { for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  return {
    settle, nodes: () => walk(container),
    props: (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1],
    focused: () => textOf(document.activeElement),
    async close() { await act(async () => root.unmount()); restore(); Object.assign(client, original); },
  };
}

test('the words say what a request is about, where it stands and what relies on the source', () => {
  assert.deepEqual([{ n: 1, subject: 'correction' }, { n: 3, subject: 'withdrawal' }, { n: 4, subject: 'no_version' }].map(subjectLine),
    ['The change to citation 1', 'The withdrawal of citation 3', 'Citation 4, which has no version recorded']);
  assert.equal(requestLine(OPEN), 'Review of citation 1 requested 2026-12-02. Waiting for a reviewer.');
  assert.equal(requestLine({ ...OPEN, reviewed_at: '2026-12-03 10:00:00' }), 'Review of citation 1 requested 2026-12-02. Reviewed 2026-12-03.');
  assert.equal(sourceLine({ subject: 'correction', cited_version: 1, current_version: 2, dependent: 1, independent: 0 }), 'Read v1, now v2 · 1 conclusion relied on it alone');
  assert.equal(sourceLine({ subject: 'withdrawal', dependent: 0, independent: 2 }), '0 conclusions relied on it alone, 2 conclusions also cite another source');
  assert.equal(sourceLine({ subject: 'no_version', dependent: null, independent: null }), 'Conclusions that rely on it could not be counted');
  assert.equal(REVIEW_REFUSALS.note_too_long.includes(String(NOTE_LIMIT)), true);
});

test('nothing is drawn when there is nothing to ask, and a failed read is said', async () => {
  for (const reviews of [undefined, { state: 'not_offered', offered: [], items: [] }, ready({ offered: [] })]) {
    const m = await mount(h(Host, { reviews }));
    try { assert.ok(!byTid(m, 'ask-reviews-a')); } finally { await m.close(); }
  }
  const m = await mount(h(Host, { reviews: { state: 'unreadable', offered: [], items: [] } }));
  try {
    assert.match(textOf(byTid(m, 'ask-reviews-a')), /Review requests.*not a claim that you asked for none/);
    assert.ok(!byTid(m, 'ask-review-open-a'));
  } finally { await m.close(); }
});

test('a request sends the chosen citation and the note; one that fails keeps the note and can be tried again', async () => {
  const sent = [];
  let fail = Object.assign(new Error('network'), {});
  const m = await mount(h(Host, { reviews: ready() }), {
    send: async (body) => { sent.push(body); if (fail) throw fail; return { reviews: ready({ offered: [], items: [{ ...OPEN, n: 3, subject: 'withdrawal' }] }) }; },
  });
  const submit = async () => { await act(async () => { await m.props(tag(m, 'form')[0]).onSubmit({ preventDefault() {} }); }); await m.settle(); };
  try {
    await act(async () => { m.props(byTid(m, 'ask-review-open-a')).onClick(); });
    const radios = tag(m, 'input');
    assert.deepEqual(radios.map((r) => m.props(r).checked), [true, false]);
    await act(async () => { m.props(radios[1]).onChange(); });
    await act(async () => { m.props(tag(m, 'textarea')[0]).onChange({ target: { value: 'Look at this' } }); });
    await submit();
    assert.match(textOf(byTid(m, 'request-review-error')), /could not confirm that this was sent\. Your note is kept\./);
    assert.equal(m.props(tag(m, 'textarea')[0]).value, 'Look at this');
    fail = Object.assign(new Error(REVIEW_REFUSALS.already_requested), { status: 409, code: 'already_requested' });
    await submit();
    assert.match(textOf(byTid(m, 'request-review-error')), /already asked for a review of this citation/);
    fail = null;
    await submit();
    assert.deepEqual(sent, Array(3).fill({ answer_uid: 'a', n: 3, note: 'Look at this' }));
    assert.equal(tag(m, 'form').length, 0, 'the sheet closed');
    assert.match(textOf(byTid(m, 'ask-reviews-a')), /Review of citation 3 requested 2026-12-02\. Waiting for a reviewer\./);
    assert.ok(!byTid(m, 'ask-review-open-a'));
    assert.match(m.focused(), /Review of citation 3 requested/, 'the button is gone, so focus goes to what replaced it');
  } finally { await m.close(); }
});

const LISTED = { uid: 'r1', n: 1, subject: 'correction', source: 'doc-1', withheld_reason: null, cited_version: 1, current_version: 2, dependent: 1, independent: 0, note: 'Look', requested_at: '2026-12-02 09:00:00', requested_by: { id: 3, name: 'Holder' }, reviewed_at: null, reviewed_by: null };

test('the reviewer’s list shows each request, pages, and drops one that was marked reviewed', async () => {
  const marked = [];
  let fail = true;
  const m = await mount(h(CorrectionsPage), {
    list: async (state, cursor) => (state === 'reviewed'
      ? { items: [{ ...LISTED, uid: 'r9', reviewed_at: '2026-12-03 10:00:00', reviewed_by: { id: 1, name: null } }], open: 1, next_cursor: null }
      : cursor ? { items: [{ ...LISTED, uid: 'r0', note: null, requested_by: { id: 4, name: null } }], open: 2, next_cursor: null } : { items: [LISTED], open: 2, next_cursor: 'c' }),
    reviewed: async (uid) => { marked.push(uid); if (fail) throw new Error('down'); return { item: {} }; },
  });
  try {
    assert.match(textOf(byTid(m, 'research-correction-r1')), /Citation 1, asked by Holder.*▲ Changed.*Asked 2026-12-02 · Source doc-1.*Read v1, now v2.*Look/);
    assert.equal(textOf(button(m, 'Waiting')), 'Waiting · 2');
    await act(async () => { await m.props(button(m, 'Show older')).onClick(); }); await m.settle();
    assert.match(textOf(byTid(m, 'research-correction-r0')), /asked by User 4.*No note was sent/);
    const mark = async () => { const row = byTid(m, 'research-correction-r1'); const b = m.nodes().find((n) => textOf(n) === 'Mark reviewed' && m.props(n)?.['aria-label'] === 'Mark reviewed: citation 1, asked by Holder'); assert.ok(row && b); await act(async () => { await m.props(b).onClick(); }); await m.settle(); };
    await mark();
    assert.match(textOf(byTid(m, 'research-correction-r1')), /was not confirmed/);
    fail = false;
    await mark();
    assert.deepEqual(marked, ['r1', 'r1']);
    assert.ok(!byTid(m, 'research-correction-r1'));
    assert.equal(textOf(button(m, 'Waiting')), 'Waiting · 1');
    assert.match(textOf(byTid(m, 'research-corrections')), /Marked reviewed: citation 1, asked by Holder\./);
    assert.match(m.focused(), /^Marked reviewed/);
    await act(async () => { m.props(button(m, 'Reviewed')).onClick(); }); await m.settle();
    assert.match(textOf(byTid(m, 'research-correction-r9')), /Reviewed 2026-12-03 by User 1\./);
  } finally { await m.close(); }
});

test('an empty list, a failed read and a refusal are three different pages', async () => {
  const page = async (list) => {
    const m = await mount(h(CorrectionsPage), { list });
    try { return { empty: !!byTid(m, 'research-corrections-empty'), page: !!byTid(m, 'research-corrections'), whole: textOf(byTid(m, 'research-corrections')) }; } finally { await m.close(); }
  };
  const empty = await page(async () => ({ items: [], open: 0, next_cursor: null }));
  assert.match(empty.whole, /No requests are waiting/);
  const failed = await page(async () => { throw Object.assign(new Error('x'), { status: 503 }); });
  assert.deepEqual([failed.empty, failed.page], [false, true]);
  assert.match(failed.whole, /not a claim that there are none/);
  assert.equal((await page(async () => { throw Object.assign(new Error('x'), { status: 403 }); })).page, false);
});

test('the page is a Super Admin’s on HQ, and only they get the door in the Library', () => {
  assert.match(read('../src/routes/researchCorrections.jsx'), /path="\/research\/library\/corrections" element=\{guard\(\['admin'\], hqOnly\(<CorrectionsPage \/>\)\)\}/);
  assert.match(read('../src/pages/research/LibraryZone.jsx'), /\{isSuperAdminUser\(user\) \? \(\s*<Card [^>]*data-testid="research-corrections-door">/);
  assert.match(read('../src/pages/research/AskZone.jsx'), /<ReviewRequests answer=\{t\} onSent=\{\(reviews\) => showReviews\(t\.uid, reviews\)\} \/>/);
});
