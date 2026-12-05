/**
 * D9822 (#9822) — HQ › Integration keys › Requested tools (PL-24 to PL-28).
 *
 *   · Older requests pages without duplicates, even when a request sent between two reads shifts the offset, and a
 *     short page ends the list ("That is every request.").
 *   · The spelling grouping is a view over the rows on screen: its groups add up to the rows shown, Accept, Edit and
 *     Discard change only the view, and nothing is written (every call the section makes is recorded).
 *   · A failed requests read stays in its own section: Provider keys and GitHub sync still render.
 *   · Loading, empty, refused and unreadable read in the section's own words.
 *
 * Synthetic requests only: bracketed tools, invented ids.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_requested_tools_9822.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import RequestedToolsSection from '../src/pages/hq/RequestedToolsSection.jsx';
import IntegrationKeysPage from '../src/pages/hq/IntegrationKeysPage.jsx';
import {
  PAGE_SIZE, catalogueKey, editableSpellings, families, fold, groupRows, groupedLines, isLastPage, mergePage, proposal,
  sentAgo, sentAt,
} from '../src/pages/hq/requestedToolsModel.js';

const h = React.createElement;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NOW = Date.parse('2026-11-29T13:42:00Z');

/** A synthetic request. `id` doubles as its age: a larger id is newer. */
const req = (id, tool, use = `[Use for request ${id}]`) => ({
  id, user_id: 1000 + id, company_id: 50 + (id % 7), tool, use,
  created_at: new Date(NOW - (400 - id) * 3600_000).toISOString().replace('T', ' ').slice(0, 19),
});
/** Newest first, as the Worker orders them. */
const span = (hi, lo, tool = (id) => `[Tool ${id}]`) => Array.from({ length: hi - lo + 1 }, (_, i) => req(hi - i, tool(hi - i)));

/* ------------------------------------------------------------------ *
 * The model
 * ------------------------------------------------------------------ */

test('mergePage keeps the first copy of each id, in the order read; a page under 50 ends the list', () => {
  const one = span(300, 251);
  const two = [...span(253, 251), ...span(250, 204)]; // three repeats: three requests arrived between the reads
  const { rows, added } = mergePage(one, two);
  assert.equal(rows.length, 97);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'no id twice');
  assert.deepEqual(added.map((r) => r.id), span(250, 204).map((r) => r.id));
  assert.deepEqual(rows.slice(0, 50), one, 'the shown rows keep their place');
  assert.deepEqual(mergePage(rows, two).added, [], 'a page read twice adds nothing');
  assert.equal(PAGE_SIZE, 50);
  assert.equal(isLastPage(span(300, 251)), false, 'a full page may have more behind it');
  assert.equal(isLastPage(span(300, 252)), true);
  assert.equal(isLastPage([]), true);
  assert.equal(isLastPage(undefined), true);
});

test('spellings fold by case, spaces and punctuation, and a longer name joins the one it extends', () => {
  assert.equal(fold('[Sample CRM]'), 'samplecrm');
  assert.equal(fold('[samplecrm]'), 'samplecrm');
  const rows = [req(5, '[Sample CRM]'), req(4, '[samplecrm]'), req(3, '[Sample CRM Pro]'), req(2, '[Sam]'), req(1, '[Samples]')];
  const root = families(rows);
  assert.equal(root.get('samplecrmpro'), 'samplecrm');
  assert.equal(root.get('sam'), 'sam', 'a stem under four letters gathers nothing');
  assert.equal(root.get('samples'), 'samples');
  const numbered = families([req(3, '[Tool 10]'), req(2, '[Tool 1]'), req(1, '[Tool 1 Plus]')]);
  assert.equal(numbered.get('tool10'), 'tool10', '"Tool 10" is not "Tool 1" extended');
  assert.equal(numbered.get('tool1plus'), 'tool1', '"Tool 1 Plus" is');
});

test('catalogueKey links a tool the catalogue lists, by its name or its key; nothing else', () => {
  const cat = [{ key: 'sample_calendar', display_name: '[Sample Calendar]' }, { key: 'samplepay' }];
  assert.equal(catalogueKey('[sample calendar]', cat), 'sample_calendar');
  assert.equal(catalogueKey('[Sample-Pay]', cat), 'samplepay');
  assert.equal(catalogueKey('[Sample CRM]', cat), null);
  assert.equal(catalogueKey('[Sample Calendar]', null), null, 'no catalogue read, no link');
});

test('sent times print in UTC from D1\'s stamp; a missing one is not a time', () => {
  assert.equal(sentAt('2026-11-29 10:42:00'), '29 Nov 2026, 10:42 UTC');
  assert.equal(sentAgo('2026-11-29 10:42:00', NOW), '3 hours ago');
  assert.equal(sentAgo('2026-11-27 13:42:00', NOW), '2 days ago');
  assert.equal(sentAt(null), null);
  assert.equal(sentAt('not a date'), null);
});

/* The PL-28 fixture: 50 rows, [Sample CRM] under three spellings (9), then five tools seen more than once and 23 once. */
const PL28 = (() => {
  const tools = [
    ...Array(5).fill('[Sample CRM]'), ...Array(2).fill('[samplecrm]'), ...Array(2).fill('[Sample CRM Pro]'),
    ...Array(6).fill('[Sample Payroll]'), ...Array(4).fill('[Sample Calendar]'), ...Array(3).fill('[Sample e-signature]'),
    ...Array(3).fill('[Sample Analytics]'), ...Array(2).fill('[Sample Accounting]'),
    ...Array.from({ length: 23 }, (_, i) => `[Other tool ${String.fromCharCode(65 + i)}]`),
  ];
  return tools.map((t, i) => req(500 - i, t));
})();

test('PL-28: the groups add up to the rows shown, and Edit moves a spelling to its own group', () => {
  assert.equal(PL28.length, 50);
  const groups = groupRows(PL28);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), PL28.length, 'every row in exactly one group');
  assert.deepEqual(groups[0], {
    fold: 'samplecrm', count: 9, label: '[Sample CRM]',
    spellings: [{ tool: '[Sample CRM]', count: 5 }, { tool: '[samplecrm]', count: 2 }, { tool: '[Sample CRM Pro]', count: 2 }],
  });
  const lines = groupedLines(groups);
  assert.deepEqual(lines.map((l) => [l.label, l.count]), [
    ['[Sample CRM]', 9], ['[Sample Payroll]', 6], ['[Sample Calendar]', 4], ['[Sample Analytics]', 3],
    ['[Sample e-signature]', 3], ['[Sample Accounting]', 2], ['23 other tools, named once each', 23],
  ]);
  assert.equal(lines.reduce((n, l) => n + l.count, 0), 50, 'the lines add up to 50, the once-each line included');

  const edited = groupRows(PL28, new Set(['samplecrmpro']));
  assert.deepEqual(edited.slice(0, 2).map((g) => [g.label, g.count]), [['[Sample CRM]', 7], ['[Sample Payroll]', 6]]);
  assert.equal(edited.find((g) => g.fold === 'samplecrmpro').count, 2, '[Sample CRM Pro] on its own');
  assert.equal(edited.reduce((n, g) => n + g.count, 0), 50, 'still 50 after Edit');

  assert.deepEqual(editableSpellings(PL28).map((s) => [s.tool, s.count, s.family]), [['[samplecrm]', 2, '[Sample CRM]'], ['[Sample CRM Pro]', 2, '[Sample CRM]']]);
  const p = proposal(PL28);
  assert.equal(p.text, 'On this page, 9 of 50 requests name [Sample CRM] under three spellings ([Sample CRM], [samplecrm], [Sample CRM Pro]). Group them?');
  assert.equal(p.status, 'proposed');
  assert.equal(proposal(span(10, 1)), null, 'no tool spelled two ways, no proposal');
  // Two tools spelled more than one way: the proposal names the one with more requests, and counts the other.
  const two = [req(9, '[Sample Payroll]'), req(8, '[samplepayroll]'), req(7, '[Sample HR]'), req(6, '[sample-hr]'), req(5, '[Sample HR]'), req(4, '[Other]')];
  assert.equal(proposal(two).text, 'On this page, 3 of 6 requests name [Sample HR] under two spellings ([Sample HR], [sample-hr]). Group them? 1 other tool is spelled more than one way too.');
});

/* ------------------------------------------------------------------ *
 * The section, rendered
 * ------------------------------------------------------------------ */

const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const all = (id) => walk(document.body).filter((n) => props(n)?.['data-testid'] === id);
const one = (id) => all(id)[0];
const buttons = (label) => walk(document.body).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label);
const click = async (n) => { assert.ok(n, 'nothing to click'); await act(async () => { props(n).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); };
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); };

/** A stub read that records every call it gets; it has no method that writes. */
function stubApi(pages, { available = [] } = {}) {
  const calls = [];
  const api = {
    requests: async (page) => {
      calls.push(['requests', page]);
      const p = pages[page];
      if (p instanceof Error) throw p;
      return { ok: true, items: p ?? [], page, page_size: 50 };
    },
    available: async () => { calls.push(['available']); return { items: available }; },
  };
  return { api: new Proxy(api, { get: (t, k) => { if (!(k in t) && typeof k === 'string' && k !== 'then') calls.push(['unexpected', k]); return t[k]; } }), calls };
}

async function mount(api) {
  const restore = installDocument();
  // Any request outside the stub is a failure of this test, a write most of all.
  const fetches = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { fetches.push([String(url), init?.method || 'GET']); throw new Error('no network in this test'); };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const r = createRoot(container);
  await act(async () => { r.render(h(MemoryRouter, null, h(RequestedToolsSection, { api, now: NOW }))); });
  await settle();
  return { fetches, done: async () => { await act(async () => r.unmount()); globalThis.fetch = prevFetch; restore(); } };
}

const fail = (status) => Object.assign(new Error('synthetic failure'), { status });
const shownIds = () => all('requested-tool-row').map((n) => props(n)['data-id']);

test('Older requests: the next page is appended without a repeated row, and a short page ends the list', async () => {
  const p1 = span(300, 251);
  const p2 = [...span(253, 251), ...span(250, 204)]; // three requests arrived after page 1 was read
  const p3 = span(203, 190);
  const { api, calls } = stubApi({ 1: p1, 2: p2, 3: p3 });
  const m = await mount(api);
  try {
    assert.deepEqual(shownIds(), p1.map((r) => r.id));
    assert.ok(one('requested-tools-older'), 'a full page offers Older requests');
    assert.equal(one('requested-tools-end'), undefined);

    await click(one('requested-tools-older')); await settle();
    assert.equal(shownIds().length, 97);
    assert.equal(new Set(shownIds()).size, 97, 'no request twice');
    assert.deepEqual(shownIds().slice(50, 53), [250, 249, 248], 'the new rows start where page 1 stopped');

    await click(one('requested-tools-older')); await settle();
    const ids = shownIds();
    assert.equal(ids.length, 111);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, [...ids].sort((a, b) => b - a), 'still newest first');
    assert.equal(textOf(one('requested-tools-end')), 'That is every request.');
    assert.equal(one('requested-tools-older'), undefined, 'Older requests goes away at the end');
    assert.deepEqual(calls.filter((c) => c[0] === 'requests').map((c) => c[1]), [1, 2, 3]);
    assert.deepEqual(m.fetches, []);
  } finally { await m.done(); }
});

test('Older requests: a full page followed by an empty one ends the list; a failed page keeps the rows shown', async () => {
  const { api } = stubApi({ 1: span(300, 251), 2: fail(500) });
  const m = await mount(api);
  try {
    await click(one('requested-tools-older')); await settle();
    assert.equal(shownIds().length, 50, 'the rows above are unchanged');
    assert.match(textOf(one('requested-tools-older-failed')), /could not be read/);
    assert.ok(one('requested-tools-older'), 'Try again is the same button');
  } finally { await m.done(); }
  const { api: api2 } = stubApi({ 1: span(300, 251), 2: [] });
  const m2 = await mount(api2);
  try {
    await click(one('requested-tools-older')); await settle();
    assert.equal(shownIds().length, 50);
    assert.ok(one('requested-tools-end'));
  } finally { await m2.done(); }
});

test('PL-28: Accept shows groups that add up to the rows shown, and nothing is written', async () => {
  const { api, calls } = stubApi({ 1: PL28 }, { available: [{ key: 'sample_calendar', display_name: '[Sample Calendar]' }] });
  const m = await mount(api);
  try {
    assert.match(textOf(one('requested-tools-proposal')), /On this page, 9 of 50 requests name \[Sample CRM\] under three spellings/);
    const links = all('requested-tool-catalogue');
    assert.equal(links.length, 4, 'each [Sample Calendar] row links to its connector page, and no other row does');
    assert.ok(links.every((a) => props(a).href === '/account/connectors/sample_calendar'), props(links[0])?.href);
    await click(buttons('Accept')[0]); await settle();
    const groups = all('requested-tools-group');
    const counts = groups.map((g) => props(g)['data-count']);
    assert.deepEqual(counts, [9, 6, 4, 3, 3, 2, 23]);
    assert.equal(counts.reduce((a, b) => a + b, 0), shownIds().length || 50, 'the groups add up to the rows on screen');
    assert.equal(textOf(one('requested-tools-sum')), 'Groups add up to 50: 9 + 6 + 4 + 3 + 3 + 2 + 23.');
    assert.ok(textOf(groups[2]).includes('In the catalogue →'), 'a catalogued tool links to its connector page');
    // Show the plain list: the rows are back, unchanged.
    await click(buttons('Show the plain list')[0]); await settle();
    assert.equal(shownIds().length, 50);
    assert.deepEqual(calls.map((c) => c[0]).sort(), ['available', 'requests'], 'one read of each; no write, no other call');
    assert.deepEqual(m.fetches, [], 'no request left the stub');
  } finally { await m.done(); }
});

test('PL-28: Edit moves [Sample CRM Pro] to its own group; Back returns to the proposal; nothing is written', async () => {
  const { api, calls } = stubApi({ 1: PL28 });
  const m = await mount(api);
  try {
    await click(buttons('Edit')[0]); await settle();
    assert.ok(one('requested-tools-edit'));
    const box = one('requested-tools-edit-samplecrmpro');
    await act(async () => { props(box).onChange({ target: box }); });
    assert.match(textOf(one('requested-tools-edit')), /\[Sample CRM Pro\]2 · own group/);
    await click(buttons('Back')[0]); await settle();
    assert.ok(one('requested-tools-proposal'), 'Back shows the proposal again');
    await click(buttons('Edit')[0]); await settle();
    await click(buttons('Accept')[0]); await settle();
    const counts = all('requested-tools-group').map((g) => [textOf(g).split(/\d/)[0].replace(' In the catalogue →', ''), props(g)['data-count']]);
    assert.deepEqual(counts.slice(0, 2), [['[Sample CRM]', 7], ['[Sample Payroll]', 6]]);
    assert.ok(counts.some(([l, n]) => l === '[Sample CRM Pro]' && n === 2), '[Sample CRM Pro] on its own');
    assert.equal(counts.reduce((a, [, n]) => a + n, 0), 50);
    assert.deepEqual(calls.filter((c) => c[0] !== 'available'), [['requests', 1]]);
    assert.deepEqual(m.fetches, []);
  } finally { await m.done(); }
});

test('PL-28: Discard keeps the plain list and says nothing was grouped or saved', async () => {
  const { api, calls } = stubApi({ 1: PL28 });
  const m = await mount(api);
  try {
    await click(buttons('Discard')[0]); await settle();
    assert.equal(textOf(one('requested-tools-discarded')), 'Kept the plain list. Nothing was grouped or saved.');
    assert.equal(one('requested-tools-proposal'), undefined);
    assert.equal(all('requested-tools-group').length, 0);
    assert.equal(shownIds().length, 50);
    assert.deepEqual(calls.filter((c) => c[0] !== 'available'), [['requests', 1]]);
    assert.deepEqual(m.fetches, []);
  } finally { await m.done(); }
});

test('PL-25: empty, refused and unreadable read in their own words; a failure is never "no requests"', async () => {
  let m = await mount(stubApi({ 1: [] }).api);
  try {
    assert.match(textOf(one('requested-tools-empty')), /No member has requested a tool yet\./);
    assert.equal(one('requested-tools-older'), undefined);
  } finally { await m.done(); }

  m = await mount(stubApi({ 1: fail(403) }).api);
  try {
    assert.match(textOf(one('requested-tools-refused')), /Only HQ Super Admins can read tool requests\./);
    assert.equal(one('requested-tools-empty'), undefined);
  } finally { await m.done(); }

  const flaky = stubApi({ 1: fail(500) });
  m = await mount(flaky.api);
  try {
    const box = one('requested-tools-unreadable');
    assert.match(textOf(box), /The keys above still work\./);
    assert.equal(one('requested-tools-empty'), undefined, 'never "No member has requested a tool yet."');
  } finally { await m.done(); }
});

test('PL-25: loading says the keys above are already shown', async () => {
  const restore = installDocument();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const r = createRoot(container);
  const never = { requests: () => new Promise(() => {}), available: () => new Promise(() => {}) };
  await act(async () => { r.render(h(MemoryRouter, null, h(RequestedToolsSection, { api: never }))); });
  try {
    assert.match(textOf(one('requested-tools-loading')), /Reading requested tools… The keys above are already shown\./);
  } finally { await act(async () => r.unmount()); restore(); }
});

test('the page: Requested tools sits below GitHub sync, in its own section, so a failed read never reaches the keys', () => {
  const page = readFileSync(resolve(root, 'frontend/src/pages/hq/IntegrationKeysPage.jsx'), 'utf8');
  const keys = page.indexOf('<IntegrationKeysPanel />');
  const sync = page.indexOf('<GithubSyncPanel />');
  const asked = page.indexOf('<RequestedToolsSection />');
  assert.ok(keys > 0 && sync > keys && asked > sync, 'keys, then GitHub sync, then Requested tools');
  const section = readFileSync(resolve(root, 'frontend/src/pages/hq/RequestedToolsSection.jsx'), 'utf8');
  assert.match(section, /id="requested-tools"/);
  assert.doesNotMatch(section, /method:\s*'(POST|PUT|PATCH|DELETE)'/, 'the section writes nothing');
  const api = readFileSync(resolve(root, 'frontend/src/lib/api/connectors.js'), 'utf8');
  assert.match(api, /requests: \(page = 1\) => request\(`\/connectors\/requests\$\{qs\(\{ page \}\)\}`\)/);
});

/** Render the whole page with every read answered, the requests read by `requests` ({ status, body }). */
async function renderPage(requests) {
  const restore = installDocument();
  const prevFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    seen.push([u, init?.method || 'GET']);
    const hit = u.includes('/connectors/requests') ? requests : { status: 200, body: {} };
    return { ok: hit.status < 400, status: hit.status, headers: { get: () => 'application/json' }, json: async () => hit.body, text: async () => JSON.stringify(hit.body), clone() { return this; } };
  };
  const c = document.createElement('div');
  document.body.appendChild(c);
  const r = createRoot(c);
  await act(async () => { r.render(h(MemoryRouter, { initialEntries: ['/admin/integration-keys'] }, h(IntegrationKeysPage))); });
  for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((res) => setTimeout(res, 2)); });
  // The keys and GitHub sync sections: every element they draw, by test id, with whether it is disabled.
  const under = (id) => walk(one(id) || { childNodes: [] }).map((n) => [props(n)?.['data-testid'], props(n)?.disabled ?? null]).filter(([t]) => t);
  const snapshot = { keys: under('hq-integration-keys-section'), github: under('hq-github-sync-section') };
  const state = ['requested-tools-unreadable', 'requested-tools-refused', 'requested-tools-empty'].filter((id) => one(id));
  const writeTest = one('github-write-test');
  const out = { snapshot, state, seen, writeTestDisabled: writeTest ? !!props(writeTest).disabled : null };
  await act(async () => r.unmount());
  globalThis.fetch = prevFetch;
  restore();
  return out;
}

test('the page: a failed or refused requests read leaves Provider keys and GitHub sync exactly as they are', async () => {
  const fine = await renderPage({ status: 200, body: { ok: true, items: [], page: 1, page_size: 50 } });
  assert.deepEqual(fine.state, ['requested-tools-empty']);
  assert.ok(fine.snapshot.keys.length > 1 && fine.snapshot.github.length > 1, 'both sections drew their consoles');

  for (const [status, state] of [[500, 'requested-tools-unreadable'], [403, 'requested-tools-refused']]) {
    const broken = await renderPage({ status, body: { error: status === 403 ? 'forbidden' : 'internal' } });
    assert.deepEqual(broken.state, [state], `${status}: the failure is drawn in Requested tools`);
    assert.deepEqual(broken.snapshot, fine.snapshot, `${status}: the keys and GitHub sync sections are unchanged`);
    assert.equal(broken.writeTestDisabled, fine.writeTestDisabled, `${status}: GitHub sync's write test is as usable as before`);
    assert.notEqual(broken.writeTestDisabled, null, 'the write test is drawn');
    assert.ok(broken.seen.some(([u]) => u.includes('/admin/integration-keys')) && broken.seen.some(([u]) => u.includes('/admin/github')), 'the keys sections made their own reads');
    assert.deepEqual(broken.seen.filter(([, m]) => m !== 'GET'), [], 'nothing was written');
  }
});
