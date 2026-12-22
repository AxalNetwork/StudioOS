// D10628 (#10628) — the export preview sheet: what it shows before a download,
// what each refusal says, that nothing is saved unless both files are whole,
// and where focus goes. Synthetic data in the Worker's own shape
// (cloudflare-worker/src/services/dataExport.ts).
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/export_preview_10628.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { mountForm, propsOf, textOf } from './_form_d695.mjs';
import CycleRoute from '../src/pages/cycles/CycleRoute.jsx';
import ExportPreviewButton, { ExportPreviewSheet } from '../src/components/ExportPreview.jsx';
import { announcement, blockedReason, cellNotes, downloadFailure, outcome, previewFailure, rowsLine } from '../src/components/exportPreviewModel.js';
import { checkExportFiles, saveExportFiles } from '../src/lib/exportFiles.js';
import { capTableRegisterApi } from '../src/lib/api/capTableRegister.js';
import { useOfFundsApi } from '../src/lib/api/useOfFunds.js';

const h = React.createElement;
const PREVIEW = {
  manifest_version: 1, kind: 'cap_table', made_at: '2026-12-20T10:02:00Z', preview: 'v1.a.b.c', manifest_file: 'cap.manifest.txt',
  title: 'Cap table', selection: 'Holders and securities of Venture Ten that you can see', as_of: '2026-12-20 (UTC), the day the record was read',
  file: { name: 'cap.csv', format: 'CSV', encoding: 'UTF-8', media_type: 'text/csv; charset=utf-8' },
  counts: [{ label: 'Holders', value: '4' }, { label: 'Securities', value: '3' }], withheld: { count: 2, what: 'holders' },
  totals: [{ label: 'Total shares (holders listed)', value: '963' }], currency: 'None. This file counts shares and holds no money.', dates: [],
  columns: [
    { section: 'Holders', name: 'Shares', meaning: 'Shares held.', unit: 'whole shares', not_recorded: 0, zero: 0 },
    { section: 'Holders', name: 'Options', meaning: 'Options granted.', unit: 'whole options', not_recorded: 1, zero: 4 },
  ],
  layout: 'Holders, then securities.', omissions: [{ kind: 'withheld', title: '2 holders withheld', text: 'Counted, never named, and not in the total.' }],
  destinations: [{ fit: 'yes', text: 'Spreadsheet apps.' }], formats: [{ name: 'CSV', offered: true, reason: null }, { name: 'XLSX', offered: false, reason: 'Not offered.' }],
  reimport: "StudioOS can't import this file back.", empty: false,
};
const file = (role, name, mediaType, text) => ({ role, name, media_type: mediaType, text, bytes: new TextEncoder().encode(text).byteLength, sha256: 'x' });
const FILES = { files: [file('data', 'cap.csv', 'text/csv; charset=utf-8', 'Holder\r\nZoë\r\n'), file('manifest', 'cap.manifest.txt', 'text/plain; charset=utf-8', 'Manifest version: 1\r\n')] };
const refusal = (status, code, message = '') => Object.assign(new Error(message || code), { status, code, data: { error: code, code, message } });

/** The sheet over stubbed calls. `load` and `download` are queues: a value answers, an Error refuses, a promise waits. */
async function sheet({ load = [PREVIEW], download = [FILES], phone = false } = {}) {
  const seen = { loads: 0, seals: [], signals: [], saved: [], closed: 0 };
  const next = async (queue) => { const v = await (queue.length > 1 ? queue.shift() : queue[0]); if (v instanceof Error) throw v; return v; };
  const v = await mountForm(h(ExportPreviewSheet, {
    name: 'Cap table', onClose: () => { seen.closed++; },
    load: ({ signal }) => { seen.loads++; seen.signals.push(signal); return next(load); },
    download: (seal, { signal }) => { seen.seals.push(seal); seen.signals.push(signal); return next(download); },
    save: (answer) => { seen.saved.push(answer); return answer.files.map((f) => f.name); },
  }), { modal: true, phone });
  await v.flush();
  const press = async (id) => { const n = v.by(id); assert.ok(n, `no ${id}`); await act(async () => { await propsOf(n).onClick?.({ preventDefault() {} }); }); await v.flush(); };
  return { ...v, seen, press, focus: () => propsOf(v.doc.activeElement)['data-testid'], said: (kind) => textOf(v.by(`export-preview-${kind}`)) };
}

test('the preview shows scope, meanings, units, empties, zeros, omissions and the re-import limit before any download', async () => {
  const v = await sheet();
  try {
    assert.equal(v.focus(), 'export-preview-title', 'focus starts on the title');
    const text = v.text();
    for (const s of [PREVIEW.selection, PREVIEW.as_of, '4 holders, 3 securities (not counting 2 withheld)', '963', 'None. This file counts shares', 'CSV · UTF-8 · text/csv', 'cap.csv',
      'Shares held.', 'whole shares', 'Not recorded in 1 row', 'Zero in 4 rows', '2 holders withheld', 'Spreadsheet apps.', "StudioOS can't import this file back.", 'Your access is checked again when you download.']) {
      assert.ok(text.includes(s), `missing: ${s}`);
    }
    const xlsx = v.by('export-preview-format-xlsx');
    assert.equal(propsOf(xlsx)['aria-disabled'], 'true');
    assert.ok(!propsOf(xlsx).disabled, 'it stays focusable, so its reason can be read');
    assert.deepEqual([v.seen.seals, v.seen.saved], [[], []]);
  } finally { await v.unmount(); }
});

test('download sends the preview back, saves both files once and names them', async () => {
  const v = await sheet();
  try {
    await v.press('export-preview-download');
    assert.deepEqual(v.seen.seals, ['v1.a.b.c']);
    assert.equal(v.seen.saved.length, 1);
    assert.ok(v.by('export-preview-done'));
    assert.match(v.text(), /Downloaded.*cap\.csv and cap\.manifest\.txt/);
    assert.equal(v.said('polite'), 'Downloaded the CSV and its manifest.');
    assert.equal(v.focus(), 'export-preview-close-foot');
  } finally { await v.unmount(); }
});

test('each refusal opens its own state, alerts, saves nothing and offers only what can help', async () => {
  for (const [error, state, action] of [
    [refusal(403, 'export_access_lost'), 'access-lost', null],
    [refusal(409, 'export_access_changed'), 'access-changed', 'refresh'],
    [refusal(409, 'export_preview_stale'), 'stale', 'refresh'],
    [refusal(400, 'export_preview_invalid'), 'stale', 'refresh'],
    [refusal(500, 'cap_register_export_failed'), 'failed', 'retry'],
    [new Error('network'), 'failed', 'retry'],
  ]) {
    const v = await sheet({ download: [error, FILES] });
    try {
      await v.press('export-preview-download');
      assert.ok(v.by(`export-preview-${state}`), `${error.message} → ${state}`);
      assert.match(v.text(), /Nothing was downloaded/);
      assert.match(v.said('alert'), /Nothing was downloaded/);
      assert.equal(v.seen.saved.length, 0);
      assert.equal(!!v.by('export-preview-refresh'), action === 'refresh');
      assert.equal(!!v.by('export-preview-retry'), action === 'retry');
      assert.equal(v.focus(), action ? `export-preview-${action}` : 'export-preview-close-foot');
      if (action === 'refresh') { await v.press('export-preview-refresh'); assert.equal(v.seen.loads, 2); assert.ok(v.by('export-preview-ready')); assert.equal(v.focus(), 'export-preview-title'); }
      if (action === 'retry') { await v.press('export-preview-retry'); assert.equal(v.seen.loads, 1, 'the preview is kept'); assert.equal(v.seen.saved.length, 1); }
    } finally { await v.unmount(); }
  }
});

test('Cancel while the file is prepared drops its answer, and a second press sends nothing', async () => {
  let answer; const slow = new Promise((r) => { answer = r; });
  const v = await sheet({ download: [slow] });
  try {
    await act(async () => { propsOf(v.by('export-preview-download')).onClick(); });
    assert.match(textOf(v.by('export-preview-download')), /Preparing the file/);
    await act(async () => { propsOf(v.by('export-preview-download')).onClick(); });
    assert.equal(v.seen.seals.length, 1);
    await act(async () => { propsOf(v.by('export-preview-cancel')).onClick(); });
    assert.ok(v.seen.signals.at(-1).aborted);
    answer(FILES); await v.flush();
    assert.equal(v.seen.saved.length, 0, 'a cancelled file is never saved');
    assert.equal(v.seen.closed, 0, 'the preview stays open');
    assert.ok(v.by('export-preview-ready'));
  } finally { await v.unmount(); }
});

test('loading, empty, unreadable, denied and incomplete: Download does nothing and says why', async () => {
  const cases = [
    [new Promise(() => {}), 'loading', /waits until the preview has loaded/],
    [{ ...PREVIEW, empty: true }, 'empty', /nothing to export/],
    [refusal(500, 'cap_register_export_failed'), 'unreadable', /could not be read/],
    [refusal(403, 'export_not_shared', 'You can view this cap table but not export it.'), 'denied', /unavailable with your access/],
    [refusal(409, 'forecast_incomplete', 'The saved forecast is missing a driver.'), 'incomplete', /missing a driver/],
    [refusal(404, 'no_financial_model'), 'empty', /nothing to export/],
  ];
  for (const [load, state, why] of cases) {
    const v = await sheet({ load: [load] });
    try {
      assert.ok(v.by(`export-preview-${state}`), state);
      const go = v.by('export-preview-download');
      assert.equal(propsOf(go)['aria-disabled'], 'true', state);
      assert.equal(propsOf(go)['aria-describedby'], propsOf(v.by('export-preview-foot')).id);
      assert.match(textOf(v.by('export-preview-foot')), why);
      await v.press('export-preview-download');
      assert.equal(v.seen.seals.length, 0, `${state}: nothing is asked for`);
      if (state === 'unreadable') { assert.match(v.text(), /Unavailable/); await v.press('export-preview-reread'); assert.equal(v.seen.loads, 2); }
    } finally { await v.unmount(); }
  }
});

test('on a phone the columns are their own screen: Escape goes back, not out, and focus returns to what opened it', async () => {
  const v = await sheet({ phone: true });
  try {
    await v.press('export-preview-open-columns');
    assert.ok(v.by('export-preview-columns-view'));
    assert.equal(v.nodes().filter((n) => propsOf(n)['data-testid'] === 'export-preview-column-card').length, 2);
    assert.equal(v.focus(), 'export-preview-title');
    await v.escape(); await v.flush();
    assert.equal(v.seen.closed, 0);
    assert.equal(v.focus(), 'export-preview-open-columns');
    await v.escape();
    assert.equal(v.seen.closed, 1);
  } finally { await v.unmount(); }
});

test('Export… returns focus on close; refused, it stays focusable, says why and opens nothing', async () => {
  const load = async () => PREVIEW;
  const v = await mountForm(h(ExportPreviewButton, { name: 'Cap table', load, download: async () => FILES }), { modal: true });
  try {
    const open = v.by('export-open');
    assert.equal(propsOf(open)['aria-haspopup'], 'dialog');
    open.focus(); await act(async () => propsOf(open).onClick()); await v.flush();
    assert.ok(v.by('export-preview'));
    await v.escape();
    assert.ok(!v.by('export-preview'));
    assert.equal(v.doc.activeElement, open);
    await v.render(h(ExportPreviewButton, { name: 'Cap table', load, download: load, refused: 'Export is unavailable with your access.' }));
    const no = v.by('export-open');
    assert.equal(propsOf(no)['aria-disabled'], 'true');
    assert.ok(!propsOf(no).disabled);
    assert.equal(propsOf(no)['aria-describedby'], propsOf(v.by('export-open-refused')).id);
    await act(async () => propsOf(no).onClick());
    assert.ok(!v.by('export-preview'));
  } finally { await v.unmount(); }
});

test('files: both or neither, as sent, under the media types sent', async () => {
  assert.equal(checkExportFiles(FILES).length, 2);
  for (const bad of [null, {}, { files: [FILES.files[0]] }, { files: [{ ...FILES.files[0], text: 'Holder' }, FILES.files[1]] }]) assert.throws(() => checkExportFiles(bad), /incomplete/);
  const blobs = []; const names = [];
  const previous = { document: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  URL.createObjectURL = (b) => { blobs.push(b); return 'blob:x'; }; URL.revokeObjectURL = () => {};
  globalThis.document = { createElement: () => ({ click() { names.push(this.download); }, remove() {} }), body: { appendChild() {} } };
  try {
    assert.throws(() => saveExportFiles({ files: [FILES.files[0]] }));
    assert.equal(names.length, 0, 'half an answer saves nothing');
    assert.deepEqual(saveExportFiles(FILES), ['cap.csv', 'cap.manifest.txt']);
    assert.deepEqual(names, ['cap.csv', 'cap.manifest.txt']);
    assert.deepEqual(blobs.map((b) => b.type), ['text/csv; charset=utf-8', 'text/plain; charset=utf-8']);
    assert.equal(await blobs[0].text(), FILES.files[0].text);
  } finally { globalThis.document = previous.document; URL.createObjectURL = previous.create; URL.revokeObjectURL = previous.revoke; }
});

test('the words: counts never add the withheld in, and every code the Worker sends opens a state of its own', () => {
  assert.equal(rowsLine({ ...PREVIEW, withheld: { count: 0 } }), '4 holders, 3 securities');
  assert.equal(rowsLine({ ...PREVIEW, withheld: null }), '4 holders, 3 securities');
  assert.deepEqual(cellNotes(PREVIEW).map((n) => [n.name, n.empty, n.zero]), [['Options', 'Not recorded in 1 row', 'Zero in 4 rows']]);
  assert.equal(blockedReason('ready', PREVIEW), null);
  assert.match(outcome('stale', PREVIEW).text, /Nothing was downloaded/);
  assert.deepEqual(announcement('denied'), {});
  const worker = readFileSync(new URL('../../cloudflare-worker/src/services/dataExport.ts', import.meta.url), 'utf8');
  const codes = [...worker.matchAll(/code: '(export_\w+)'/g)].map((m) => m[1]);
  assert.equal(codes.length, 5);
  for (const c of codes) assert.notEqual(downloadFailure(refusal(409, c)), 'failed', `${c} has its own state`);
  assert.equal(previewFailure(refusal(500, 'x')), 'unreadable');
});

test('the client asks the two routes of each area and encodes the seal', async () => {
  const previous = globalThis.fetch; const urls = [];
  globalThis.fetch = async (u) => { urls.push(String(u)); return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}), text: async () => '{}' }; };
  const store = globalThis.localStorage; globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  try {
    await capTableRegisterApi.exportPreview(10); await capTableRegisterApi.exportDownload(10, 'a&b');
    await useOfFundsApi.forecastExportPreview(10); await useOfFundsApi.forecastExportDownload(10, 'a&b');
    assert.deepEqual(urls.map((u) => u.replace(/^.*\/api/, '')), ['/captable/register/10/export/preview', '/captable/register/10/export/download?preview=a%26b',
      '/financials/10/export/preview', '/financials/10/export/download?preview=a%26b']);
  } finally { globalThis.fetch = previous; globalThis.localStorage = store; }
});

/** The founder's real pages over a stubbed Worker. */
async function page(url, { exportable = true } = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const asked = [];
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
  const rows = (list) => ({ available: true, reason: null, rows: list });
  const record = { project_id: 3, currency: { code: 'USD' }, classes: rows([{ uid: 'c', name: 'Common', kind: 'common' }]), by_class: rows([]), instruments: rows([]), issuances: rows([]), proposals: rows([]),
    by_holder: rows([{ holder_id: 1, name: 'Sample Holder', shares: 10, options: 0, by_class: [{ class_uid: 'c', shares: 10 }] }]), outstanding: { available: true, shares: 10 }, fully_diluted: { available: true, shares: 10 },
    capabilities: { record: true, propose: true, export: exportable } };
  globalThis.fetch = async (u) => {
    asked.push(String(u));
    if (/export\/preview/.test(u)) return reply(PREVIEW);
    if (/captable\/record\/3$/.test(u)) return reply(record);
    if (/captable\/live/.test(u)) return reply({ scope: { kind: 'venture', project_id: 3 }, connected: false, holders: [], securities: [] });
    if (/financials\/3$/.test(u)) return reply({ project_id: 3, exists: false, assumptions: null, computed: null, sensitivity: null, capabilities: { edit: true } });
    if (/modules\//.test(u)) return reply({ module: { slug: 'x', name: 'x' }, card: { state: 'empty' }, records: { rows: [], cols: [], total: 0, page: 1, page_size: 25 } });
    if (/projects(\?|$)/.test(u)) return reply([{ id: 3, uid: 'p3', name: 'Sample venture' }]);
    return reply({});
  };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const make = document.createElement.bind(document);
  document.createElement = (tag) => { const n = make(tag); n.querySelector = () => null; n.querySelectorAll = () => []; n.focus = () => {}; n.children = []; return n; };
  document.getElementById = () => null;
  document.body.style = { overflow: 'auto', paddingRight: '' };
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null,
    h(Route, { path: '/raise/use-of-funds/runway/forecast', element: h(CycleRoute, { cycle: 'raise', slug: 'use-of-funds', uofSub: 'forecast' }) }),
    h(Route, { path: '/raise/:slug', element: h(CycleRoute, { cycle: 'raise' }) }), h(Route, { path: '/raise/:slug/:id', element: h(CycleRoute, { cycle: 'raise', record: true }) })))));
  const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await flush();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const by = (id) => walk(document.body).find((n) => propsOf(n)['data-testid'] === id);
  // The tool's code loads on first use, so the first page waits for it.
  const wait = async (id) => { for (let i = 0; i < 200 && !by(id); i += 1) await flush(); };
  return { asked, by, async click(id) { await wait(id); assert.ok(by(id), `no ${id}`); await act(async () => propsOf(by(id)).onClick({ preventDefault() {} })); await flush(); },
    wait, async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); } };
}

test('the Overview and Import and export pages open the preview, never a file', async () => {
  for (const [url, id] of [['/raise/cap-table?project_id=3', 'captable-export-open'], ['/raise/cap-table/import-export?project_id=3', 'captable-export-csv-go']]) {
    const v = await page(url);
    try {
      await v.click(id);
      assert.ok(v.by('export-preview-ready'), url);
      const exports = v.asked.filter((u) => /export/.test(u));
      assert.deepEqual(exports.map((u) => u.replace(/^.*\/api/, '')), ['/captable/register/3/export/preview']);
    } finally { await v.close(); }
  }
});

test('a reader the Worker allows no file, and a forecast nobody saved, get a reason in place of the preview', async () => {
  for (const [url, id, why] of [['/raise/cap-table?project_id=3', 'captable-export-open', /unavailable with your access/], ['/raise/use-of-funds/runway/forecast?project_id=3', 'uof-forecast-export', /Save the forecast first/]]) {
    const v = await page(url, { exportable: false });
    try {
      await v.wait(id);
      assert.equal(propsOf(v.by(id))['aria-disabled'], 'true');
      assert.match(textOf(v.by(`${id}-refused`)), why);
      await v.click(id);
      assert.ok(!v.by('export-preview'));
      assert.ok(!v.asked.some((u) => /export/.test(u)));
    } finally { await v.close(); }
  }
});
