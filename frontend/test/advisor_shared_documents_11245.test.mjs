/**
 * #11245: the founder's list of documents sent to an advisor, on the Data room
 * tool's Access tab (`AdvisorGrantSection`).
 *
 *   · a failed read of the shares says so, never an empty list, and Retry reads
 *     it again: a founder who is told nothing is shared cannot withdraw it;
 *   · a failed read of the library says so, never "Your library is empty";
 *   · each read fails on its own: one failing leaves the other drawn;
 *   · a list read as empty shows neither message.
 *
 * Every record below is made up.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/advisor_shared_documents_11245.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import AdvisorGrantSection from '../src/pages/raise/AdvisorGrantSection.jsx';

const h = React.createElement;
const json = (body, status = 200) => ({
  ok: status < 400, status, headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});
const GRANT = { uid: 'g1', status: 'active', scope_project: true, advisor_email: 'avery@example.test', advisor_name: 'Avery', advisor_is_advisor: true };
const SHARE = { uid: 's1', document_uid: 'd1', title: 'Pricing teardown', kind: 'note', advisor_email: 'avery@example.test', advisor_is_advisor: true };
const DOC = { uid: 'd1', title: 'Pricing teardown' };
const SHARES = '/api/advisor-grants/p1/documents';
const LIBRARY = '/api/research/documents';
const EMPTY_LIBRARY = /Your library is empty/;

/** Mounts the section over `answers`, a path → response table the test may change. */
async function mount(answers) {
  const restore = installDocument();
  localStorage.setItem('user', JSON.stringify({ id: 1, role: 'founder', name: 'Fran' }));
  localStorage.setItem('token', 't-1');
  const previous = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u, init = {}) => {
    const path = new URL(String(u), 'http://x').pathname;
    const method = (init.method || 'GET').toUpperCase();
    seen.push(`${method} ${path}`);
    if (path === '/api/advisor-grants/p1') return json({ items: [GRANT] });
    return (answers[`${method} ${path}`] || answers[path] || (() => json({ items: [] })))();
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => root.render(h(MemoryRouter, null, h(AdvisorGrantSection, { projectUid: 'p1' }))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTestId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  return {
    seen, text: () => textOf(document.body), byTestId, textOf,
    async press(re, within = document.body) {
      const b = walk(within).find((n) => n.tagName === 'BUTTON' && typeof props(n)?.onClick === 'function' && re.test(textOf(n)));
      assert.ok(b, `no button ${re}`);
      await act(async () => { props(b).onClick({ preventDefault() {} }); });
      await settle();
    },
    async close() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
}

test('a failed read of the shares says so, and Retry brings back the row and its Withdraw', async () => {
  const answers = { [LIBRARY]: () => json({ items: [DOC] }), [SHARES]: () => json({ detail: 'Internal error' }, 500) };
  const m = await mount(answers);
  try {
    const failed = m.byTestId('shared-documents-unreadable');
    assert.ok(failed, 'the failure is drawn');
    assert.match(m.textOf(failed), /The documents you have sent could not be read\. That does not mean nothing is shared/);
    assert.doesNotMatch(m.text(), /Internal error/, 'no raw error');
    assert.equal(m.byTestId('share-documents-unreadable'), undefined, 'the library was read');

    answers[SHARES] = () => json({ items: [SHARE] });
    await m.press(/Retry/, failed);
    assert.equal(m.byTestId('shared-documents-unreadable'), undefined);
    assert.match(m.text(), /Sent to avery@example\.test/);

    answers[`DELETE ${SHARES}/s1`] = () => { answers[SHARES] = () => json({ items: [] }); return json({ ok: true }); };
    await m.press(/Withdraw/);
    assert.ok(m.seen.includes(`DELETE ${SHARES}/s1`), 'the share can be withdrawn by its uid');
    assert.doesNotMatch(m.text(), /Sent to avery@example\.test/);
    assert.equal(m.byTestId('shared-documents-unreadable'), undefined, 'an empty list is not a failure');
  } finally { await m.close(); }
});

test('a failed read of the library says so, never that it is empty, and leaves the shares drawn', async () => {
  const answers = { [LIBRARY]: () => json({ detail: 'Internal error' }, 500), [SHARES]: () => json({ items: [SHARE] }) };
  const m = await mount(answers);
  try {
    assert.match(m.textOf(m.byTestId('share-documents-unreadable')), /Your library could not be read\. That does not mean it is empty\./);
    assert.doesNotMatch(m.text(), EMPTY_LIBRARY);
    assert.match(m.text(), /Sent to avery@example\.test/);
    assert.equal(m.byTestId('shared-documents-unreadable'), undefined);

    answers[LIBRARY] = () => json({ items: [] });
    await m.press(/Retry/, m.byTestId('share-documents-unreadable'));
    assert.match(m.text(), EMPTY_LIBRARY, 'read, and empty');
  } finally { await m.close(); }
});

test('a list that stops loading after a withdrawal shows the failure, not the old row', async () => {
  const answers = { [SHARES]: () => json({ items: [SHARE] }) };
  const m = await mount(answers);
  try {
    answers[`DELETE ${SHARES}/s1`] = () => { answers[SHARES] = () => json({}, 500); return json({ ok: true }); };
    await m.press(/Withdraw/);
    assert.ok(m.byTestId('shared-documents-unreadable'));
    assert.doesNotMatch(m.text(), /Sent to avery@example\.test/);
  } finally { await m.close(); }
});
