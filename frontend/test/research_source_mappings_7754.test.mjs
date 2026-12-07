/**
 * D7754 (#7754) — the source import console's record pages after #9424 reached main inside #9014: the lists a
 * reviewer chooses from are the Worker's (`vocabulary` on `GET /mappings` and `POST /mappings/record`), every count is
 * the Worker's or reads Not recorded (never 0, never NaN), a page past the end says so, and the Source filter's failed
 * read says Unavailable with Try again. Invented records only. The Worker's half is the last case of
 * cloudflare-worker/test/research_source_mapping_7746.test.ts. Each case names the mutations it was checked against.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_source_mappings_7754.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import StagedRecords from '../src/pages/research/imports/StagedRecords.jsx';
import { listPageState, pageLine, workerCount } from '../src/pages/research/imports/mappingModel.js';

const h = React.createElement;
const ROOT = resolve(import.meta.dirname, '..', '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const MARK = 'QXMARK7754M';

const VOCAB = {
  kinds: ['manager', 'vehicle'], decisions: ['create', 'link', 'retain_private', 'reject'], target_types: ['catalogue_fund', 'staged_record'],
  grounds: ['name_key'], reason_codes: ['out_of_scope', 'other'], outcomes: ['created', 'linked', 'retained_private', 'rejected', 'unresolved'],
  unresolved: ['no_decision', 'awaiting_promotion'], kind_decisions: { manager: ['create', 'link', 'retain_private', 'reject'], vehicle: ['retain_private', 'reject'] },
};
const row = (i) => ({ record_id: 900 + i, source_key: 'invented_funds', provider_record_id: `f-${i}`, label: `Invented Fund ${i} ${MARK}`, kind: null,
  decision: null, outcome: 'unresolved', unresolved: 'no_decision', flags: i === 1 ? ['shared_website'] : [], candidates: 1, revision: 0 });

/** Mounts the list with `fetch` answering as the Worker would; `answers` is per path. */
async function mountList(answers) {
  const restore = installDocument();
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = new URL(String(url), 'http://x.invalid').pathname;
    calls.push(String(url));
    const a = answers[path.replace(/^\/api/, '')];
    const out = typeof a === 'function' ? a() : a;
    const status = out?.status ?? 200;
    return new Response(JSON.stringify(out?.body ?? out ?? {}), { status, headers: { 'content-type': 'application/json' } });
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/research/source-imports/records'] }, h(StagedRecords))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const byId = (id) => walk(container).filter((n) => props(n)['data-testid'] === id);
  const options = (id) => byId(id)[0]?.childNodes?.filter((n) => n.tagName === 'OPTION').map((n) => props(n).value) ?? [];
  const press = async (label) => {
    const b = walk(container).find((n) => n.tagName === 'BUTTON' && text(n).trim() === label);
    if (!b) throw new Error(`no button ${label}`);
    await act(async () => { props(b).onClick?.({ preventDefault() {}, stopPropagation() {} }); });
    await settle();
  };
  return {
    calls, byId, options, press, all: () => text(container),
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = orig; restore(); },
  };
}

const REPORT = { summary: { sources: [{ source_key: 'invented_funds' }, { source_key: 'invented_rounds' }] } };

test('counts are the Worker\'s or read not recorded: a missing total, offset or figure is never 0 or NaN', () => {
  // Mutations checked: workerCount accepting a missing value as 0; pageLine defaulting a missing total to 0;
  // listPageState reading an empty page past the end as zero; BulkMapping's figures read through Number(x ?? 0).
  assert.equal(workerCount(undefined), null);
  assert.equal(workerCount(null), null);
  assert.equal(workerCount(-1), null);
  assert.equal(workerCount(1.5), null);
  assert.equal(workerCount('3'), null, 'a string is not the Worker\'s count');
  assert.equal(workerCount(0), 0);
  assert.equal(pageLine({ offset: 0, count: 0, total: undefined }), null);
  assert.equal(pageLine({ offset: undefined, count: 3, total: 3 }), null);
  assert.equal(pageLine({ offset: 100, count: 31, total: 131 }), 'Showing 101–131 of 131');
  assert.equal(pageLine({ offset: 0, count: 0, total: 0 }), 'Showing 0 of 0');
  assert.equal(listPageState({ total: 0 }, []), 'zero');
  assert.equal(listPageState({ total: 131 }, []), 'past_end');
  assert.equal(listPageState({}, []), 'unrecorded');
  assert.equal(listPageState({ total: 2 }, [row(1), row(2)]), 'rows');
  const bulk = read('frontend/src/pages/research/imports/BulkMapping.jsx');
  assert.doesNotMatch(bulk, /Number\((preview|result)\.[a-z_]+( \?\? 0)?\)/, 'no preview or result figure is coerced');
  for (const k of ['entries', 'would_change', 'unchanged', 'written']) assert.match(bulk, new RegExp(`figure\\((preview|result)\\.${k}\\)`));
  const record = read('frontend/src/pages/research/imports/SourceRecord.jsx');
  assert.doesNotMatch(record, /\.length\.toLocaleString|\(flags\.length \+ supplied\.length\)/, 'the record page counts nothing itself');
  const list = read('frontend/src/pages/research/imports/StagedRecords.jsx');
  assert.doesNotMatch(list, /total \?\? 0|\.catch\(\(\) => \{\}\)|r\.flags\.length : /, 'no count made or failure swallowed in the list');
});

test('the list offers the Worker\'s lists, prints its total, and a page past the end says so with the way back', async () => {
  // Mutations checked: filterOptions(vocab) replaced by a fixed list → the vehicle-only answer shows other kinds;
  // past_end drawn as the zero state → "0 staged records" with total 131; the first-page button not resetting the offset.
  // Page 1 of 131, then Next after records were removed elsewhere: the Worker answers offset 100 with nothing on it.
  let removed = false;
  const answers = {
    '/research-source-imports/mappings': () => (removed
      ? { records: [], total: 131, offset: 100, next_offset: null, vocabulary: VOCAB }
      : { records: [row(1)], total: 131, offset: 0, next_offset: 100, vocabulary: VOCAB }),
    '/research-source-imports/mappings/report': REPORT,
  };
  const m = await mountList(answers);
  try {
    assert.deepEqual(m.options('source-import-filter-kind'), ['', 'manager', 'vehicle', 'unclassified']);
    assert.deepEqual(m.options('source-import-filter-source'), ['', 'invented_funds', 'invented_rounds']);
    assert.match(m.all(), /Showing 1–1 of 131/);
    removed = true;
    await m.press('Next');
    assert.match(m.calls.at(-1), /\/mappings\?offset=100$/);
    assert.equal(m.byId('source-import-records-zero').length, 0, 'never "0 staged records" while the total is 131');
    assert.equal(m.byId('source-import-records-past-end').length, 1);
    assert.match(m.all(), /past the last one: 131 staged records are staged/);
    assert.match(m.all(), /Staged records · 131/);
    removed = false;
    await m.press('Go to the first page');
    assert.match(m.calls.at(-1), /\/mappings(\?offset=0)?$/);
    assert.equal(m.byId('source-import-records-past-end').length, 0);
    assert.match(m.all(), /Showing 1–1 of 131/);
    assert.match(m.all(), /Shared website/, 'the flags are the Worker\'s codes in words, not a count');
  } finally { await m.unmount(); }
});

test('a missing total reads not recorded; lists the Worker did not send are not invented', async () => {
  // Mutations checked: the title falling back to 0; vocabularyOf's absence replaced by a fixed list.
  const m = await mountList({
    '/research-source-imports/mappings': { records: [], offset: 0, next_offset: null },
    '/research-source-imports/mappings/report': REPORT,
  });
  try {
    assert.match(m.all(), /Staged records · count not recorded/);
    assert.equal(m.byId('source-import-records-unrecorded').length, 1);
    assert.equal(m.byId('source-import-records-zero').length, 0);
    assert.deepEqual(m.options('source-import-filter-kind'), [''], 'no kind is offered that the Worker did not list');
    assert.equal(m.byId('source-import-lists-missing').length, 1);
  } finally { await m.unmount(); }
});

test('the Source filter\'s failed read says Unavailable with Try again, and Try again reads it again', async () => {
  // Mutations checked: the failure swallowed again (.catch(() => {})) → no Unavailable; Try again not re-reading.
  let fail = true;
  const answers = {
    '/research-source-imports/mappings': { records: [row(1)], total: 1, offset: 0, next_offset: null, vocabulary: VOCAB },
    '/research-source-imports/mappings/report': () => (fail ? { status: 503, body: { error: 'storage_unavailable', message: 'The store could not be reached.' } } : REPORT),
  };
  const m = await mountList(answers);
  try {
    assert.equal(m.byId('source-import-sources-unavailable').length, 1);
    assert.deepEqual(m.options('source-import-filter-source'), ['']);
    const before = m.calls.filter((c) => c.includes('/report')).length;
    fail = false;
    await m.press('Try again');
    assert.equal(m.calls.filter((c) => c.includes('/report')).length, before + 1);
    assert.equal(m.byId('source-import-sources-unavailable').length, 0);
    assert.deepEqual(m.options('source-import-filter-source'), ['', 'invented_funds', 'invented_rounds']);
    assert.ok(m.calls.every((c) => !c.includes(MARK)), 'no record field in any address');
    assert.equal(localStorage.getItem('user'), null);
  } finally { await m.unmount(); }
});
