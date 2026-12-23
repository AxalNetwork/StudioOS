/**
 * D9832 (#9832) — Research › Overview for the advisor and the operating
 * partner (RS-23 to RS-28; D8822 Q1-Q4 all A).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_overview_9832.test.mjs
 *
 * Each card reads only what its licence reads (RSV-H); one failed card leaves
 * the others loaded; a failed count is never 0; the partner sees no Companies
 * and makes no grants or open-items read; each destination opens its zone in
 * the right state; nothing on the page writes. Sample content only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import AdvisorPartnerOverview from '../src/pages/research/AdvisorPartnerOverview.jsx';
import {
  ASK_HISTORY_HREF, ASK_SAVED_HREF, LIBRARY_UPLOAD_HREF, OVERVIEW_READS, askOutcome, askViewFrom, clientPrepHref,
  clientPrepProjectFrom, clientsCard, companiesCard, continueCard, libraryCard, libraryUploadFrom, openCounts,
  readingsAbsence, readingsCard, savedCard, storedReadings,
} from '../src/pages/research/advisorPartnerOverviewRead.js';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');

// ── Sample answers, in the shapes the Worker sends ──────────────────────────
const GRANTS = {
  items: [
    { grant_uid: 'g-1', project_uid: 'p-tern', project_name: '[Tern Freight]', scope_project: true, scope_data_room: false, scope_sessions: false, expires_at: null, created_at: '2026-11-18 10:00:00' },
    { grant_uid: 'g-2', project_uid: 'p-atlas', project_name: '[Atlas Orchard]', scope_project: true, scope_data_room: true, scope_sessions: true, expires_at: '2027-01-12T00:00:00Z', created_at: '2026-10-03 09:00:00' },
  ],
};
const COUNTS = { clients: [{ project: 'p-tern', open: 2 }, { project: 'p-atlas', open: 0 }], total: 2 };
const ASK_ALL = { items: [{ uid: 'a-9', question: 'Which cold-chain operators publish energy costs?', reason: 'answered', created_at: '2026-11-26 17:12:00' }], totals: { asked: 12 } };
const ASK_SAVED = { items: [{ uid: 'a-3', question: 'What churn did retainers show?', created_at: '2026-11-24 09:00:00' }], totals: { saved: 7 } };
const DOCS = {
  items: [
    { uid: 'd-1', title: 'Nordic energy costs.pdf', source: 'own', index_state: 'indexed', in_ask: true, created_at: '2026-11-25 08:00:00' },
    { uid: 'd-2', title: 'Pitch deck.pdf', source: 'client', source_label: 'From [Tern Freight]', index_state: 'indexed', in_ask: false, read_only: true, created_at: '2026-11-17 08:00:00' },
  ],
  answerable: 1, not_answerable: 1, indexed: 2, not_indexed: 0, from_clients: 1,
};
const READINGS = {
  items: [
    { uid: 'r-1', offering_uid: 'o-1', metric: 'Board-readiness review', range_low_cents: 450000, range_high_cents: 700000, comparable_count: 9, ran_at: '2026-11-20' },
    { uid: null, offering_uid: 'o-2', metric: 'Pricing teardown', range_low_cents: null, range_high_cents: null, comparable_count: null, ran_at: null },
  ],
};
const READINGS_SUMMARY = { summary: { readings: 5 } };
const COMPANIES = { analyses: [{ id: 7, title: 'Orchard robotics landscape', status: 'complete', updated_at: '2026-11-26', subject_uid: 's-1', subject_name: '[Verdant Rows]', subject_state: 'listed' }], subject_names: 'ok' };

const ok = (body, status = 200) => ({
  ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body), clone() { return this; },
});

/** Answers per address; `over` replaces one address's answer. */
function handler(over = {}) {
  const table = [
    ['/advisor-grants/shared/list', () => ok(GRANTS)],
    ['/research/brief-notes/open-counts', () => ok(COUNTS)],
    ['/research/ask/sessions?scope=all', () => ok(ASK_ALL)],
    ['/research/ask/sessions?scope=saved', () => ok(ASK_SAVED)],
    ['/research/documents', () => ok(DOCS)],
    ['/research/market-readings/summary', () => ok(READINGS_SUMMARY)],
    ['/research/market-readings', () => ok(READINGS)],
    ['/competitors', () => ok(COMPANIES)],
  ];
  return (url) => {
    for (const [key] of Object.entries(over)) if (url.includes(key)) return over[key](url);
    for (const [key, answer] of table) if (url.includes(key)) return answer(url);
    return ok({});
  };
}

async function mounted(el, { handle = handler(), at = '/research' } = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const requests = [];
  let current = handle;
  globalThis.fetch = async (u, options = {}) => { requests.push({ url: String(u), method: options.method || 'GET' }); return current(String(u), options); };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [at] }, el)));
  const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const byId = (id) => all(id)[0];
  return {
    requests,
    answer: (next) => { current = next; },
    has: (id) => Boolean(byId(id)),
    textOf: (id) => text(byId(id)),
    all: (id) => all(id).map(text),
    href: (id) => props(byId(id)).href,
    text: () => text(container),
    async retryIn(id) {
      const card = byId(id); assert.ok(card, `no ${id}`);
      const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
      const button = walk(card).find((n) => n.tagName === 'BUTTON' && /Retry/.test(text(n)));
      assert.ok(button, `no Retry in ${id}`);
      await act(async () => { props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await flush();
    },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}
const reqTo = (v, part) => v.requests.filter((q) => q.url.includes(part));
const fail = (status, body) => () => ok(body, status);

// ── The read model ──────────────────────────────────────────────────────────

test('D9832 RSV-H: the partner reads neither grants, open-item counts nor companies', () => {
  assert.ok(OVERVIEW_READS.advisor.includes('grants') && OVERVIEW_READS.advisor.includes('counts') && OVERVIEW_READS.advisor.includes('companies'));
  for (const k of ['grants', 'counts', 'companies']) assert.ok(!OVERVIEW_READS.partner.includes(k), k);
});

test('D9832 Continue: Answered, No passage to cite and Ask could not run stay three different words', () => {
  assert.equal(askOutcome('answered').word, 'Answered');
  assert.equal(askOutcome('no_source').word, 'No passage to cite');
  for (const r of ['model_unavailable', 'retrieval_unavailable']) {
    assert.equal(askOutcome(r).word, 'Ask could not run', r);
    assert.match(askOutcome(r).why, /not “no passage found”/, r);
  }
  assert.equal(askOutcome(undefined).word, 'Not recorded');
  assert.equal(continueCard({ items: [] }).state, 'empty');
  assert.equal(continueCard(ASK_ALL).question, ASK_ALL.items[0].question);
});

test('D9832 Saved answers: the all-time total from the scope aggregate, three most recently asked; a missing total is not 0', () => {
  const s = savedCard(ASK_SAVED);
  assert.equal(s.total, 7);
  assert.equal(s.items.length, 1);
  assert.equal(savedCard({ items: [], totals: { saved: 0 } }).state, 'empty');
  assert.equal(savedCard({ items: ASK_SAVED.items }).total, null, 'an unread total became a number');
});

test('D9832 Clients: one row per grant with three scopes; a lapsed licence is Refused, not an empty list', () => {
  const c = clientsCard(GRANTS);
  assert.equal(c.rows.length, 2);
  assert.deepEqual(c.rows[0].scopes.map((s) => s.open), [true, false, false]);
  assert.equal(c.rows[0].withheld, true);
  assert.equal(c.rows[1].withheld, false);
  assert.equal(clientsCard({ items: [], detail: 'Only an advisor holds client grants' }).state, 'lapsed');
  assert.equal(clientsCard({ items: [] }).state, 'empty');
});

test('D9832 open items (#9885): a 503 body is unreadable, never zero; a client not counted is null, never 0', () => {
  const err = { error: 'brief_note_counts_unavailable', message: 'Open items could not be read just now.' };
  assert.equal(openCounts(err).state, 'unreadable');
  const k = openCounts(COUNTS);
  assert.equal(k.total, 2);
  assert.equal(k.of('p-atlas'), 0, 'a measured zero is a value');
  assert.equal(k.of('p-unknown'), null);
});

test('D9832 Library: answerable is in_ask (D4610); a client file is From the venture and never in Ask', () => {
  const l = libraryCard({ ...DOCS, items: [...DOCS.items, { uid: 'd-3', source: 'client', title: 'x', in_ask: true, created_at: '2026-11-01' }] });
  assert.equal(l.answerable, 1);
  assert.equal(l.docs[0].uid, 'd-1', 'newest first');
  const client = l.docs.find((d) => d.uid === 'd-2');
  assert.equal(client.from, 'From [Tern Freight]');
  assert.equal(client.inAsk, false);
  assert.equal(l.docs.find((d) => d.uid === 'd-3').inAsk, false, 'a client file was counted into Ask');
});

test('D9832 Market readings: a catalogued line with none says No reading yet; the stored count is its own read', () => {
  const r = readingsCard(READINGS);
  assert.equal(r.rows.length, 1);
  assert.equal(r.noReading.metric, 'Pricing teardown');
  assert.deepEqual(storedReadings(READINGS_SUMMARY), { state: 'ready', n: 5 });
  assert.equal(storedReadings({}).state, 'unreadable');
});

test('D9832 Companies: an unreadable subject name says so and the analysis still lists', () => {
  const c = companiesCard({ analyses: [{ id: 1, title: 'A', status: 'running', subject_uid: 's', subject_state: 'unreadable' }] });
  assert.equal(c.rows[0].subject.unreadable, true);
  assert.equal(c.rows[0].status, 'Running');
});

test('#10895 Companies: a withdrawn, removed or held subject was recorded, and only a missing one says none', () => {
  const of = (over) => companiesCard({ analyses: [{ id: 1, title: 'A', status: 'complete', subject_uid: 's', subject_name: null, ...over }] }).rows[0].subject;
  assert.deepEqual(of({ subject_state: 'withdrawn' }), { gone: 'Subject withdrawn from the directory' });
  assert.deepEqual(of({ subject_state: 'removed' }), { gone: 'Subject no longer in the directory' });
  assert.deepEqual(of({ subject_state: 'held', subject_name: '[Verdant Rows]' }), { name: '[Verdant Rows]' });
  assert.deepEqual(of({ subject_state: 'listed' }), { unreadable: true }, 'a recorded subject with no name is not "none recorded"');
  assert.equal(of({ subject_uid: null, subject_state: null }), null);
});

test('#10895 Market readings: only a measured 0 means none; a stored reading or an unread count never does', () => {
  assert.deepEqual(readingsAbsence({ state: 'ready', n: 0 }), { state: 'none' });
  assert.deepEqual(readingsAbsence({ state: 'ready', n: 2 }), { state: 'retired', n: 2 });
  assert.deepEqual(readingsAbsence({ state: 'loading' }), { state: 'loading' });
  assert.deepEqual(readingsAbsence({ state: 'unreadable' }), { state: 'unreadable' });
  assert.deepEqual(readingsAbsence(undefined), { state: 'unreadable' });
});

test('D9832 destinations: the agreed parameters, and nothing else, are read', () => {
  assert.equal(clientPrepHref('p-tern'), '/research/client-prep?project=p-tern');
  assert.equal(ASK_SAVED_HREF, '/research/ask?view=saved');
  assert.equal(ASK_HISTORY_HREF, '/research/ask?view=all', 'Continue claims a thread it cannot verify');
  assert.equal(LIBRARY_UPLOAD_HREF, '/research/library?upload=1');
  assert.equal(askViewFrom('?view=saved'), 'saved');
  assert.equal(askViewFrom('?view=nonsense'), null);
  assert.equal(clientPrepProjectFrom('?project=p-tern'), 'p-tern');
  assert.equal(clientPrepProjectFrom("?project=p'1"), null);
  assert.equal(libraryUploadFrom('?upload=1'), true);
  assert.equal(libraryUploadFrom('?upload=0'), false);
});

// ── Mounted ─────────────────────────────────────────────────────────────────

test('D9832 RS-23 advisor: every card loads from its own read; nothing is written', async () => {
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'advisor' }));
  try {
    assert.match(v.textOf('overview-continue-question'), /cold-chain operators/);
    assert.equal(v.textOf('overview-continue-outcome'), '✓Answered');
    assert.equal(v.textOf('overview-clients-count'), '2');
    assert.equal(v.all('overview-client-row').length, 2);
    assert.equal(v.textOf('overview-open-items-total'), '2');
    assert.deepEqual(v.all('overview-client-open'), ['2 open items', '0 open items']);
    assert.ok(v.has('overview-client-withheld'));
    assert.equal(v.textOf('overview-saved-total'), '7');
    assert.match(v.textOf('overview-library-counts'), /1 answerable in Ask · 1 not answerable \(1 of them from clients\)/);
    assert.match(v.textOf('overview-library-from'), /From \[Tern Freight\]/);
    assert.match(v.textOf('overview-readings-stored'), /5 readings stored/);
    assert.match(v.textOf('overview-reading-none'), /Pricing teardown[\s\S]*No reading yet/);
    assert.ok(v.has('overview-card-companies'));
    assert.equal(v.requests.filter((q) => q.method !== 'GET').length, 0, 'the overview wrote something');
    assert.equal(v.href('overview-continue-link'), ASK_HISTORY_HREF);
    assert.equal(v.href('overview-saved-link'), ASK_SAVED_HREF);
    assert.equal(v.href('overview-client-draft'), '/research/client-prep?project=p-tern', 'the newest grant drafts its brief on Client prep');
    assert.ok(!/My Research/.test(v.text()), 'Q2 A: no My Research card');
  } finally { await v.close(); }
});

test('D9832 RS-24 partner: no grants or counts read, no Companies card, the honest empty client card', async () => {
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'partner' }));
  try {
    assert.equal(reqTo(v, '/advisor-grants').length, 0, 'the partner read advisor grants');
    assert.equal(reqTo(v, '/brief-notes/open-counts').length, 0, 'the partner read open-item counts');
    assert.equal(reqTo(v, '/competitors').length, 0);
    assert.ok(!v.has('overview-card-companies'));
    assert.match(v.textOf('overview-clients-partner'), /Nothing here requests one/);
    assert.match(v.textOf('overview-library-counts'), /1 answerable in Ask/);
    assert.ok(!/from clients/.test(v.textOf('overview-library-counts')));
  } finally { await v.close(); }
});

test('D9832 RS-26 C: the client list fails alone, says it is not a sign of no client, and Retry keeps the other cards', async () => {
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'advisor' }), { handle: handler({ '/advisor-grants/shared/list': fail(500, { detail: 'boom' }) }) });
  try {
    assert.match(v.textOf('overview-card-clients'), /Your client list could not be read\.[\s\S]*This is not a sign that no client opened their record\./);
    assert.ok(!v.has('overview-clients-empty'), 'a failed read was drawn as no clients');
    assert.equal(reqTo(v, '/brief-notes/open-counts').length, 0, 'counts were read with no grants to count');
    assert.match(v.textOf('overview-continue-question'), /cold-chain/);
    assert.equal(v.textOf('overview-saved-total'), '7');
    const before = v.requests.length;
    v.answer(handler());
    await v.retryIn('overview-card-clients');
    assert.equal(v.textOf('overview-clients-count'), '2');
    const again = v.requests.slice(before).map((q) => q.url);
    assert.ok(again.some((u) => u.includes('/advisor-grants/shared/list')));
    assert.ok(!again.some((u) => u.includes('/research/documents') || u.includes('/ask/sessions')), 'Retry re-read the other cards');
  } finally { await v.close(); }
});

test('D9832 #9885: a 503 count is Unavailable beside the loaded grants, never 0, and its Retry keeps the grants', async () => {
  const body = { error: 'brief_note_counts_unavailable', message: 'Open items could not be read just now. Nothing was counted; try again shortly.' };
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'advisor' }), { handle: handler({ '/research/brief-notes/open-counts': fail(503, body) }) });
  try {
    assert.equal(v.all('overview-client-row').length, 2, 'the grants left with the count');
    assert.ok(!v.has('overview-open-items-total'), 'a failed count drew a total');
    assert.match(v.textOf('overview-open-items'), /Open items could not be counted/);
    assert.ok(!/\b0 open items\b/.test(v.text()), 'a failed count became zero');
    const before = v.requests.length;
    v.answer(handler());
    await v.retryIn('overview-open-items');
    assert.equal(v.textOf('overview-open-items-total'), '2');
    assert.ok(!v.requests.slice(before).some((q) => q.url.includes('/advisor-grants')), 'Retry on the count re-read the grants');
  } finally { await v.close(); }
});

test('D9832 RS-26: a lapsed Advisor licence is Refused; an ended Ask is never No passage', async () => {
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'advisor' }), {
    handle: handler({
      '/advisor-grants/shared/list': () => ok({ items: [], detail: 'Only an advisor holds client grants' }),
      '/research/ask/sessions?scope=all': () => ok({ items: [{ uid: 'x', question: 'Q?', reason: 'model_unavailable', created_at: '2026-11-26 09:20:00' }] }),
    }),
  });
  try {
    assert.match(v.textOf('overview-clients-lapsed'), /Client prep needs an active Advisor licence\./);
    assert.ok(!v.has('overview-clients-empty'));
    assert.equal(v.textOf('overview-continue-outcome'), '▲Ask could not run');
  } finally { await v.close(); }
});

test('D9832 RS-25: empty stores say so in a sentence, and a measured zero saved is not a failure', async () => {
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'advisor' }), {
    handle: handler({
      '/advisor-grants/shared/list': () => ok({ items: [] }),
      '/research/ask/sessions?scope=all': () => ok({ items: [] }),
      '/research/ask/sessions?scope=saved': () => ok({ items: [], totals: { saved: 0 } }),
      '/research/documents': () => ok({ items: [], answerable: 0, not_answerable: 0 }),
      '/research/market-readings/summary': () => ok({ summary: { readings: 0 } }),
      '/research/market-readings': () => ok({ items: [] }),
      '/competitors': () => ok({ analyses: [] }),
    }),
  });
  try {
    for (const id of ['overview-continue-empty', 'overview-clients-empty', 'overview-saved-empty', 'overview-library-empty', 'overview-readings-empty', 'overview-companies-empty']) {
      assert.ok(v.has(id), id);
    }
    assert.ok(!/Unavailable/.test(v.text()), 'an empty store read as a failure');
  } finally { await v.close(); }
});

test('#10895 mounted: readings on archived lines are counted, and a subject that left the directory is said to have left', async () => {
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'advisor' }), {
    handle: handler({
      '/research/market-readings/summary': () => ok({ summary: { readings: 2 } }),
      '/research/market-readings': () => ok({ items: [] }),
      '/competitors': () => ok({ analyses: [{ id: 1, title: '[Landscape]', status: 'complete', updated_at: '2026-12-01', subject_uid: 's', subject_name: null, subject_state: 'removed' }] }),
    }),
  });
  try {
    assert.equal(v.textOf('overview-readings-retired'), '2 readings are stored, on service lines that are no longer active. No current service line has one.');
    assert.ok(!v.has('overview-readings-empty'));
    assert.match(v.textOf('overview-company'), /Subject no longer in the directory/);
    assert.ok(!/No subject recorded/.test(v.text()));
  } finally { await v.close(); }
});

test('#10895 mounted: an empty list with a failed count claims nothing, and Retry reads the count alone', async () => {
  const empty = { '/research/market-readings': () => ok({ items: [] }) };
  const v = await mounted(h(AdvisorPartnerOverview, { role: 'partner' }), {
    handle: handler({ '/research/market-readings/summary': fail(503, { error: 'down' }), ...empty }),
  });
  try {
    assert.match(v.textOf('overview-card-readings'), /This is not a sign that you recorded none/);
    assert.ok(!v.has('overview-readings-empty'));
    const lists = () => v.requests.filter((q) => /market-readings$/.test(q.url)).length;
    const before = lists();
    v.answer(handler({ '/research/market-readings/summary': () => ok({ summary: { readings: 1 } }), ...empty }));
    await v.retryIn('overview-card-readings');
    assert.match(v.textOf('overview-readings-retired'), /^1 reading is stored/);
    assert.equal(lists(), before);
  } finally { await v.close(); }
});

// ── The mount and the destinations ─────────────────────────────────────────

test('D9832 mount: the advisor and partner root renders the Overview, Add a document is the primary, Ask is 48px on a phone', () => {
  const ws = codeOnly(read('frontend/src/workspaces/ResearchWorkspace.jsx'));
  assert.match(ws, /if \(OVERVIEW_ROLES\.has\(role\)\) return <AdvisorPartnerOverview role=\{role\} \/>;/);
  assert.match(ws, /export const OVERVIEW_ROLES = new Set\(\['advisor', 'partner'\]\);/);
  assert.match(ws, /label: 'Add a document', to: LIBRARY_UPLOAD_HREF, accent: role/);
  assert.match(ws, /max-sm:\[&_button\]:min-h-\[48px\]/);
  assert.match(ws, /<ProfileHeaderAsk role=\{role\} \/>/, 'the shared header Ask, once');
  assert.match(ws, /zoneRow=\{OVERVIEW_ROLES\.has\(role\) \? RESEARCH_ROW : null\}/);
  assert.doesNotMatch(ws, /<BucketBoard/, 'the library board is no longer the advisor and partner root');
});

test('D9832 destinations: Ask opens the named view, Client prep the named client, Library focuses its upload', () => {
  const ask = codeOnly(read('frontend/src/pages/research/AskZone.jsx'));
  assert.match(ask, /const arrivedView = askViewFrom\(useLocation\(\)\.search\);/);
  assert.match(ask, /useState\(arrivedView \|\| 'session'\)/);
  const prep = codeOnly(read('frontend/src/pages/research/ClientPrepZone.jsx'));
  assert.match(prep, /const wanted = clientPrepProjectFrom\(useLocation\(\)\.search\);/);
  assert.match(prep, /useState\(wanted\)/);
  const lib = codeOnly(read('frontend/src/pages/research/LibraryZone.jsx'));
  assert.match(lib, /const uploadWanted = libraryUploadFrom\(params\);/);
  assert.match(lib, /fileRef\.current\.focus\?\.\(\)/);
  assert.doesNotMatch(lib.slice(lib.indexOf('uploadWanted')), /^\s*if \(!uploadWanted[^\n]*\n[^\n]*\.click\(\)/m, 'the picker is opened without a press');
});

test('D9832 board: the library summary counts answerable, and the footnote no longer says client files are never here', () => {
  const board = codeOnly(read('frontend/src/workspaces/boards/research.js'));
  assert.match(board, /count\(d\?\.answerable, 'answerable'/);
  assert.doesNotMatch(board, /count\(d\?\.indexed/);
  assert.doesNotMatch(read('frontend/src/workspaces/boards/research.js'), /never copied here'/);
});

test('D9832 destinations, mounted: /research/ask?view=saved reads the Saved scope first; ?view=all the history', async () => {
  const { default: AskZone } = await import('../src/pages/research/AskZone.jsx');
  for (const [at, scope] of [['/research/ask?view=saved', 'scope=saved'], ['/research/ask?view=all', 'scope=all'], ['/research/ask', 'scope=session']]) {
    const v = await mounted(h(AskZone, { role: 'advisor', zoneActions: () => [], zoneFilters: () => [] }), { at });
    try {
      const first = reqTo(v, '/research/ask/sessions')[0];
      assert.ok(first, `${at}: no history read`);
      assert.ok(first.url.includes(scope), `${at} read ${first.url}`);
      assert.equal(v.requests.filter((q) => q.method !== 'GET').length, 0, `${at}: arriving wrote something`);
    } finally { await v.close(); }
  }
});

test('D9832 destinations, mounted: /research/client-prep?project= opens that client, not the newest grant', async () => {
  const { default: ClientPrepZone } = await import('../src/pages/research/ClientPrepZone.jsx');
  const v = await mounted(h(ClientPrepZone, { role: 'advisor', zoneActions: () => [], zoneFilters: () => [] }), { at: '/research/client-prep?project=p-atlas' });
  try {
    const briefs = reqTo(v, '/advisor-grants/shared/').filter((q) => q.url.endsWith('/brief'));
    assert.ok(briefs.length >= 1, 'no brief read');
    assert.ok(briefs.every((q) => q.url.includes('/shared/p-atlas/brief')), briefs.map((q) => q.url).join(', '));
  } finally { await v.close(); }
  const w = await mounted(h(ClientPrepZone, { role: 'advisor', zoneActions: () => [], zoneFilters: () => [] }), { at: '/research/client-prep' });
  try {
    assert.ok(reqTo(w, '/shared/p-tern/brief').length >= 1, 'without a parameter the newest grant opens');
  } finally { await w.close(); }
});
