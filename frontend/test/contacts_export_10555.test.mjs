/** D10555 (#10555): the Export CSV button on both screens that show the member's own contacts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { readCounter, waitForAct } from './_waitUntil.mjs';
import { readFileSync } from 'node:fs';
import { EXPORT_SAYS } from '../src/pages/ContactsExport.jsx';
import NetworkContacts from '../src/pages/NetworkContacts.jsx';
import FounderRelationshipBook from '../src/pages/founder/FounderRelationshipBook.jsx';
import { api } from '../src/lib/api.js';
import { contactsBookApi } from '../src/lib/api/contacts.js';

const h = React.createElement;
const ROW = { id: 1, name: 'Example Ada', email: null, company: null, title: null, sources: [], notes: 0, open_tasks: 0, overdue_tasks: 0, created_at: '2026-10-01 09:00:00' };

async function mount(Screen, books) {
  const restore = installDocument();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  // The screens start their read from a timer: wait until one has started and every answer is in.
  const reads = readCounter(); let started = 0;
  const book = reads.wrap((...a) => { started += 1; return books.book(...a); });
  const settle = () => waitForAct(() => started > 0 && reads.out === 0, { label: 'the book read' });
  await act(async () => root.render(h(MemoryRouter, null, h(Screen, { books: { ...books, book } }))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  return {
    props: (id) => props(by(id)), text: (id) => text(by(id)), has: (id) => !!by(id), settle,
    async press(id) { await act(async () => { props(by(id)).onClick(); }); await settle(); },
    async change(id, value) { await act(async () => { props(by(id)).onChange({ target: { value, checked: value } }); }); await settle(); },
    async close() { await act(async () => root.unmount()); restore(); },
  };
}
const booksOf = (total, exportCsv) => ({ book: async () => ({ total, page: 1, page_size: 50, contacts: total ? [ROW] : [] }), exportCsv });

test('the founder book exports exactly the search and filters on screen, and says what was downloaded', async () => {
  const calls = [];
  const v = await mount(FounderRelationshipBook, booksOf(2, async (...a) => { calls.push(a); return { filename: 'my-contacts-2026-12-23.csv', rows: 2 }; }));
  try {
    await v.change('nw2-source', 'linkedin_csv');
    await v.change('nw2-open-only', true);
    await v.change('nw2-search', ' ada ');
    await v.press('contacts-export');
    assert.deepEqual(calls, [['ada', { source: 'linkedin_csv', follow_up: 'open' }]]);
    assert.equal(v.text('contacts-export-note'), 'Downloaded 2 contacts as my-contacts-2026-12-23.csv.');
  } finally { await v.close(); }
});

test('the other members\' contacts list exports too; a refusal gives its reason, not a download', async () => {
  const v = await mount(NetworkContacts, booksOf(1, async () => { throw new Error('One file holds up to 20,000 contacts.'); }));
  try {
    await v.press('contacts-export');
    assert.equal(v.props('contacts-export-note').role, 'alert');
    assert.equal(v.text('contacts-export-note'), 'One file holds up to 20,000 contacts.');
    assert.equal(v.text('contacts-export'), 'Export CSV');
  } finally { await v.close(); }
});

test('an empty book and an unreadable one cannot be exported', async () => {
  for (const [books, title] of [
    [booksOf(0, async () => assert.fail('exported')), /no contact to export/],
    [{ ...booksOf(1, async () => assert.fail('exported')), book: async () => { throw new Error('down'); } }, /Your note text is not in the file/],
  ]) {
    const v = await mount(NetworkContacts, books);
    try { assert.equal(v.props('contacts-export').disabled, true); assert.match(v.props('contacts-export').title, title); } finally { await v.close(); }
  }
});

test('the client asks the Worker route with the same query the list sends, without a page', async () => {
  const previous = api._downloadCsv;
  const asked = [];
  api._downloadCsv = async (...a) => { asked.push(a); return { filename: 'x', rows: 0 }; };
  try {
    await contactsBookApi.exportCsv('a&b', { source: 'csv', follow_up: 'open' });
    assert.deepEqual(asked, [['/contacts/book/export.csv?source=csv&follow_up=open&q=a%26b', 'my-contacts.csv']]);
  } finally { api._downloadCsv = previous; }
});

test('the button says every kind of column the Worker writes', () => {
  const worker = readFileSync(new URL('../../cloudflare-worker/src/services/linkedinCsvImport.ts', import.meta.url), 'utf8');
  const columns = [...worker.match(/BOOK_EXPORT_HEADER = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.equal(columns.length, 11);
  const said = { 'Connected on': 'dates', 'Added at (UTC)': 'dates', 'Next follow-up due': 'dates', Notes: 'number of notes', 'Open follow-ups': 'follow-ups' };
  for (const c of columns) assert.ok(EXPORT_SAYS.toLowerCase().includes((said[c] || c).toLowerCase()), c);
});
