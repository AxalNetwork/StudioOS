// D9154 (#9154) — CP10 `ubD`: an Admin uploads the receiving bank's
// confirmation of a credit on Contracts › Closings, records it as
// `bank_confirmation` evidence by the key the upload answers, retries only the
// second step when it alone fails, and downloads the stored PDF from the
// receipt drawer.
//
// Every read and act is stubbed; nothing here reaches a bank. Fixtures are fake.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/closing_bank_confirmation_9154.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import { AdminClosingPage } from '../src/pages/closing/ClosingsPages.jsx';
import {
  BANK_CONFIRMATION_MAX_BYTES, BANK_WORDS, confirmationEvidenceBody, confirmationFileError,
} from '../src/pages/closing/roomModel.js';

const h = React.createElement;
const KEY = `closing-confirmations/c1/l1/${'ab12'.repeat(8)}.pdf`;
const response = (body, status = 200) => ({
  ok: status < 400, status, headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
  blob: async () => new Blob([JSON.stringify(body)]),
});
const refuse = (code, message, status) => Object.assign(new Error(message), { code, status });
const pdfFile = (size = 2048, name = 'confirmation.pdf', type = 'application/pdf') => ({ name, type, size });

/* ------------------------------------------------------------------ *
 * The model
 * ------------------------------------------------------------------ */

test('the file check mirrors the Worker: a PDF of at most 10 MB, the same limit', () => {
  const worker = readFileSync('cloudflare-worker/src/services/closings.ts', 'utf8');
  assert.match(worker, /BANK_CONFIRMATION_MAX_BYTES = 10 \* 1024 \* 1024;/);
  assert.equal(BANK_CONFIRMATION_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(confirmationFileError(pdfFile()), null);
  assert.equal(confirmationFileError(pdfFile(5, 'scan.PDF', '')), null, 'a .pdf name with no browser type');
  assert.equal(confirmationFileError(pdfFile(BANK_CONFIRMATION_MAX_BYTES)), null, 'exactly 10 MB');
  assert.equal(confirmationFileError(pdfFile(BANK_CONFIRMATION_MAX_BYTES + 1)), BANK_WORDS.size);
  assert.equal(confirmationFileError(pdfFile(5, 'photo.png', 'image/png')), BANK_WORDS.type);
  assert.equal(confirmationFileError(pdfFile(0)), BANK_WORDS.pick);
  assert.equal(confirmationFileError(null), BANK_WORDS.pick);
});

test('the evidence body names only a key in a line’s confirmation folder', () => {
  assert.deepEqual(confirmationEvidenceBody({ file_key: KEY }), { kind: 'bank_confirmation', source_ref: `file:${KEY}` });
  for (const bad of [null, {}, { file_key: 'kyc/1/a.pdf' }, { file_key: `closing-confirmations/c1/l1/../l2/${'a'.repeat(32)}.pdf` },
    { file_key: `closing-confirmations/c1/l1/${'a'.repeat(32)}.png` }, { file_key: `${KEY} ` }]) {
    assert.equal(confirmationEvidenceBody(bad), null, JSON.stringify(bad));
  }
});

/* ------------------------------------------------------------------ *
 * Mounted
 * ------------------------------------------------------------------ */

async function mount(element, routes, { url = '/', user = { id: 4, role: 'admin', is_super_admin: 0 } } = {}) {
  const restore = installDocument();
  const prev = globalThis.fetch;
  const prevUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const saved = [];
  URL.createObjectURL = () => 'blob:stub';
  URL.revokeObjectURL = () => {};
  const asked = [];
  globalThis.fetch = async (u, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const path = String(u).replace(/^.*\/api/, '').split('?')[0];
    const form = typeof FormData !== 'undefined' && init.body instanceof FormData;
    const body = form ? { file: init.body.get('file') } : init.body ? JSON.parse(init.body) : null;
    asked.push({ method, path, body, form });
    const hit = routes[`${method} ${path}`] ?? (method === 'GET' ? routes[path] : undefined);
    const value = typeof hit === 'function' ? hit(body) : hit;
    if (value instanceof Error) return response({ message: value.message, code: value.code }, value.status || 500);
    return response(value ?? {}, method === 'POST' ? 201 : 200);
  };
  localStorage.setItem('user', JSON.stringify({ name: 'A', email: 'a@example.com', ...user }));
  const el = document.createElement('div'); document.body.appendChild(el);
  // The DOM shim's anchors have no click(): record each download the page starts.
  const create = document.createElement.bind(document);
  document.createElement = (tag, ...rest) => {
    const n = create(tag, ...rest);
    if (String(tag).toLowerCase() === 'a') { n.click = () => saved.push(n.download); n.remove = n.remove || (() => n.parentNode?.removeChild(n)); }
    return n;
  };
  const root = createRoot(el);
  const flush = async () => { await act(async () => { for (let i = 0; i < 14; i += 1) await new Promise((r) => setImmediate(r)); }); };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, element))));
  await flush();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(el).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : (n.childNodes || []).map(txt).join(' ') || n.textContent || '');
  return {
    asked, saved, has: (id) => !!by(id),
    props: (id) => pr(by(id)),
    text: (id) => txt(id ? by(id) : el).replace(/\s+/g, ' ').trim(),
    posts: (path) => asked.filter((a) => a.method === 'POST' && (!path || a.path === path)),
    async click(id) { const p = pr(by(id)); assert.ok(p.onClick, `no ${id} to click`); assert.ok(!p.disabled, `${id} is disabled`); await act(async () => { p.onClick({ preventDefault() {} }); }); await flush(); },
    async pick(id, file) { const p = pr(by(id)); assert.ok(p.onChange, `no ${id} to change`); await act(async () => { p.onChange({ target: { files: [file] } }); }); await flush(); },
    async drop(id, file) { const p = pr(by(id)); assert.ok(p.onDrop, `no ${id} to drop on`); await act(async () => { p.onDrop({ preventDefault() {}, dataTransfer: { files: [file] } }); }); await flush(); },
    async close() {
      await act(async () => root.unmount()); globalThis.fetch = prev; localStorage.removeItem('user');
      URL.createObjectURL = prevUrl.create; URL.revokeObjectURL = prevUrl.revoke;
      restore();
    },
  };
}

const L1 = { uid: 'l1', commitment_id: 31, investor_user_id: 41, investor_name: 'Fund I', route: 'direct', amount_cents: 40000000, currency: 'USD', status: 'open', evidence: [] };
const CLOSING = (over = {}) => ({
  uid: 'c1', deal_id: 7, project_id: 5, round_label: 'Seed', instrument: 'Post-money SAFE', currency: 'USD', status: 'open',
  deadline: '2026-11-30', reach: 'all', total_cents: 40000000, line_count: 1, captable: { state: 'not_ready' }, lines: [L1], events: [], ...over,
});
const RECEIVED_L1 = { ...L1, status: 'received', evidence: [{ uid: 'e5', kind: 'bank_confirmation', side: 'receiving', file_key: KEY, recorded_by: 4, created_at: '2026-11-20' }] };
const BASE = {
  '/closings': { closings: [{ uid: 'c1', deal_id: 7, project_name: 'Acme Robotics', round_label: 'Seed', status: 'open' }] },
  '/legal/esign/staged/line/31': { envelopes: [] },
  '/deals': [{ id: 7, founder_user_id: 3, project_name: 'Acme Robotics' }],
  '/fund-admin/access': { acts: [{ act: 'closing.evidence', allowed: true, sentence: null }] },
};
const live = (extra = {}) => {
  const routes = { ...BASE, ...extra };
  routes['/closings/c1'] = () => (routes.__posted ? CLOSING({ lines: [RECEIVED_L1] }) : CLOSING());
  return routes;
};
const at = (routes) => mount(h(Routes, null, h(Route, { path: '/admin/contracts/closings/:dealId', element: h(AdminClosingPage) })), routes, { url: '/admin/contracts/closings/7' });
const UPLOAD = '/closings/c1/lines/l1/bank-confirmation';
const EVIDENCE = '/closings/c1/lines/l1/evidence';

test('ubD: no file, no upload; a PDF is stored, then recorded by its key, and the line reads Received from the re-read', async () => {
  const routes = live({ [`POST ${UPLOAD}`]: { file_key: KEY, source_ref: `file:${KEY}` } });
  routes[`POST ${EVIDENCE}`] = () => { routes.__posted = true; return { uid: 'e5' }; };
  const v = await at(routes);
  try {
    await v.click('closing-line-receipt-btn-l1');
    await v.click('closing-receipt-upload-bank');
    assert.ok(v.has('closing-evidence-bank-dialog'));
    assert.match(v.text('closing-evidence-bank-drop'), /Drop the PDF here, or browse/);
    assert.match(v.text('closing-evidence-bank-drop'), /The receiving bank’s confirmation of the credit/);
    assert.match(v.text('closing-evidence-bank-changes'), /^What changes: the PDF is stored for this line and added as Document evidence/);
    assert.equal(v.props('closing-evidence-bank-upload').disabled, true, 'nothing chosen, nothing to upload');
    assert.equal(v.props('closing-evidence-bank-file').accept, 'application/pdf,.pdf');
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'wire-confirmation.pdf', { type: 'application/pdf' });
    await v.pick('closing-evidence-bank-file', file);
    assert.match(v.text('closing-evidence-bank-chosen'), /^wire-confirmation\.pdf · 1 KB$/);
    assert.ok(!v.posts().length, 'choosing a file writes nothing');
    await v.click('closing-evidence-bank-upload');
    const ups = v.posts(UPLOAD);
    assert.equal(ups.length, 1);
    assert.ok(ups[0].form, 'sent as multipart');
    assert.equal(ups[0].body.file.name, 'wire-confirmation.pdf');
    assert.deepEqual(v.posts(EVIDENCE).map((a) => a.body), [{ kind: 'bank_confirmation', source_ref: `file:${KEY}` }]);
    assert.ok(v.asked.findIndex((a) => a.path === UPLOAD) < v.asked.findIndex((a) => a.path === EVIDENCE), 'stored first, then recorded');
    assert.ok(!v.has('closing-evidence-bank-dialog'));
    assert.match(v.text('closing-receipt-status'), /Received/);
    assert.match(v.text('closing-evidence-e5'), /Document · A bank confirmation file/);
  } finally { await v.close(); }
});

test('stored but not recorded says so, and the retry records it without storing a second file', async () => {
  const routes = live({ [`POST ${UPLOAD}`]: { file_key: KEY, source_ref: `file:${KEY}` } });
  routes[`POST ${EVIDENCE}`] = refuse('confirmation_not_found', 'No bank confirmation stored for this line has that key.', 404);
  const v = await at(routes);
  try {
    await v.click('closing-line-receipt-btn-l1');
    await v.click('closing-receipt-upload-bank');
    await v.drop('closing-evidence-bank-drop', pdfFile());
    await v.click('closing-evidence-bank-upload');
    assert.equal(v.text('closing-evidence-bank-saved'), BANK_WORDS.saved);
    assert.equal(v.text('closing-evidence-bank-error'), 'No bank confirmation stored for this line has that key.');
    assert.equal(v.text('closing-evidence-bank-upload'), 'Record it on the line again');
    assert.equal(v.props('closing-evidence-bank-file').disabled, true, 'the stored file cannot be swapped');
    routes[`POST ${EVIDENCE}`] = () => { routes.__posted = true; return { uid: 'e5' }; };
    await v.click('closing-evidence-bank-upload');
    assert.equal(v.posts(UPLOAD).length, 1, 'the file is stored once');
    assert.equal(v.posts(EVIDENCE).length, 2);
    assert.ok(!v.has('closing-evidence-bank-dialog'));
  } finally { await v.close(); }
});

test('an answer with no usable key is stored-not-recorded, and records nothing', async () => {
  const v = await at(live({ [`POST ${UPLOAD}`]: { file_key: 'kyc/9/a.pdf' } }));
  try {
    await v.click('closing-line-receipt-btn-l1');
    await v.click('closing-receipt-upload-bank');
    await v.pick('closing-evidence-bank-file', pdfFile());
    await v.click('closing-evidence-bank-upload');
    assert.equal(v.text('closing-evidence-bank-error'), `${BANK_WORDS.saved} ${BANK_WORDS.noKey}`);
    assert.equal(v.posts(EVIDENCE).length, 0);
  } finally { await v.close(); }
});

test('a wrong file is refused here before any upload; the Worker’s refusal keeps the dialog open with nothing recorded', async () => {
  const routes = live({ [`POST ${UPLOAD}`]: refuse('confirmation_type', 'Upload the bank confirmation as a PDF.', 415) });
  const v = await at(routes);
  try {
    await v.click('closing-line-receipt-btn-l1');
    await v.click('closing-receipt-upload-bank');
    await v.pick('closing-evidence-bank-file', pdfFile(10, 'photo.png', 'image/png'));
    assert.equal(v.text('closing-evidence-bank-error'), BANK_WORDS.type);
    await v.click('closing-evidence-bank-upload');
    assert.equal(v.posts().length, 0, 'a PNG is never sent');
    await v.pick('closing-evidence-bank-file', pdfFile(BANK_CONFIRMATION_MAX_BYTES + 1));
    assert.equal(v.text('closing-evidence-bank-error'), BANK_WORDS.size);
    await v.pick('closing-evidence-bank-file', pdfFile());
    assert.ok(!v.has('closing-evidence-bank-error'));
    await v.click('closing-evidence-bank-upload');
    assert.equal(v.text('closing-evidence-bank-error'), 'Upload the bank confirmation as a PDF.');
    assert.ok(!v.has('closing-evidence-bank-saved'), 'nothing was stored, so nothing says it was');
    assert.ok(v.has('closing-evidence-bank-dialog'));
    assert.equal(v.posts(EVIDENCE).length, 0);
  } finally { await v.close(); }
});

test('the drawer downloads a stored confirmation through the Worker, and a refusal is its sentence', async () => {
  const routes = live();
  routes.__posted = true;
  routes['/closings/c1/evidence/e5/file'] = { pdf: true };
  const v = await at(routes);
  try {
    await v.click('closing-line-receipt-btn-l1');
    assert.equal(v.text('closing-evidence-open-e5'), BANK_WORDS.open);
    await v.click('closing-evidence-open-e5');
    assert.equal(v.asked.filter((a) => a.method === 'GET' && a.path === '/closings/c1/evidence/e5/file').length, 1);
    assert.deepEqual(v.saved, ['bank-confirmation-e5.pdf'], 'the PDF is saved under its piece’s name');
    assert.ok(!v.has('closing-evidence-open-error-e5'), v.text('closing-evidence-open-error-e5'));
    routes['/closings/c1/evidence/e5/file'] = refuse('confirmation_unreadable', 'The bank confirmation could not be read from storage.', 404);
    await v.click('closing-evidence-open-e5');
    assert.equal(v.text('closing-evidence-open-error-e5'), 'The bank confirmation could not be read from storage.');
  } finally { await v.close(); }
});

test('an Admin the act table refuses gets neither the upload nor the download', async () => {
  const routes = live({ '/fund-admin/access': { acts: [{ act: 'closing.evidence', allowed: false, sentence: 'Not yours to record.' }] } });
  routes.__posted = true;
  const v = await at(routes);
  try {
    await v.click('closing-line-receipt-btn-l1');
    assert.ok(!v.has('closing-receipt-upload-bank'));
    assert.ok(!v.has('closing-evidence-open-e5'));
  } finally { await v.close(); }
});
