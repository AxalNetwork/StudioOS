/**
 * D7011 (#7011): the Network hub, the Directory, Circles and Jobs, in each
 * state of their lists (canvas `design/incoming/public-site-network-lists/`,
 * WS-01, WS-02, WS-03, WS-06).
 *
 *   - loaded, empty, unavailable and loading are four different things on
 *     every list: one never draws another's words, box or action;
 *   - empty offers one next step; unavailable offers Try again, is announced,
 *     and never says the list is empty;
 *   - no pill, search or filter is drawn until the list is known to have rows;
 *   - a search or filter that finds nothing keeps the words typed and offers
 *     Clear filters;
 *   - a directory listing is a name, a company and a specialization, a blank
 *     one "Not recorded", and "verified" is on none of these pages;
 *   - a listing opened signed out is the name and Members only.
 *
 * Mounted on a stubbed `fetch`; every name is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/network_list_states_7011.test.mjs
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { ResourcesBody, HUB_LEDE } from '../src/pages/site/ResourcesPage.jsx';
import PublicDirectoryPage, { DIRECTORY_LEDE } from '../src/pages/PublicDirectoryPage.jsx';
import CirclesPage from '../src/pages/CirclesPage.jsx';
import PublicJobsPage from '../src/pages/jobs/PublicJobsPage.jsx';
import PublicPartnerProfilePage from '../src/pages/PublicPartnerProfilePage.jsx';
import { PillGroup } from '../src/components/site/ListStates.jsx';
import { MAX_SPECIALIZATION_PILLS, specializationOf, specializationOptions } from '../src/lib/siteResources.js';

const h = React.createElement;
const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const never = () => new Promise(() => {});

async function mount({ page, path, route = path, api, answer }) {
  const restore = installDocument('', { focus: true });
  const html = document.documentElement;
  html.classList = { contains: () => false, add() {}, remove() {}, toggle() {} };
  html.dataset = {};
  const make = document.createElement;
  document.createElement = (tag) => Object.assign(make(tag), { remove() { this.parentNode?.removeChild(this); } });
  document.head = document.createElement('head');
  document.head.querySelector = () => null;
  document.head.querySelectorAll = () => [];
  const previous = { matchMedia: globalThis.matchMedia, error: console.error, fetch: globalThis.fetch };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  console.error = () => {};
  const calls = [];
  const state = { answer };
  globalThis.fetch = async (u) => {
    const url = new URL(String(u), 'http://x');
    if (url.pathname !== api) return json({});
    calls.push(Object.fromEntries(url.searchParams));
    return state.answer(url);
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  // The pages' timers are mocked: `wait(ms)` moves the clock, and nothing sleeps. Jobs reads after a 0 ms timer.
  mock.timers.enable({ apis: ['setTimeout'] });
  const wait = async (ms) => {
    await act(async () => { mock.timers.tick(ms); });
    for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); });
  };
  const settle = () => wait(0);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: route, element: h(page) })))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const main = () => walk(container).find((n) => n.tagName === 'MAIN') || container;
  const body = () => walk(main()).find((n) => String(props(n).className || '').split(' ').includes('ax-nl')) || main();
  const all = (pred) => walk(body()).filter(pred);
  return {
    calls,
    wait,
    set answer(fn) { state.answer = fn; },
    text: () => textOf(body()),
    states: () => all((n) => props(n)['data-list-state']).map((n) => props(n)['data-list-state']),
    state: (name) => props(all((n) => props(n)['data-list-state'] === name)[0]),
    links: () => all((n) => n.tagName === 'A').map((n) => [textOf(n), props(n).href]),
    buttons: () => all((n) => n.tagName === 'BUTTON').map(textOf),
    pills: () => all((n) => props(n).className === 'ax-nl-pill').map(textOf),
    tools: () => all((n) => ['INPUT', 'SELECT'].includes(n.tagName) || props(n).className === 'ax-nl-pill').length,
    input: () => props(all((n) => n.tagName === 'INPUT' && props(n).type === 'search')[0]),
    async type(value, { enter = false } = {}) {
      const box = () => props(all((n) => n.tagName === 'INPUT' && props(n).type === 'search')[0]);
      await act(async () => { box().onChange({ target: { value } }); });
      if (enter) await act(async () => { box().onKeyDown({ key: 'Enter' }); });
      await settle();
    },
    async click(label) {
      const btn = all((n) => n.tagName === 'BUTTON' && textOf(n) === label)[0];
      assert.ok(btn, `no ${label} button in ${textOf(body()).slice(0, 300)}`);
      await act(async () => { props(btn).onClick(); });
      await settle();
    },
    async unmount() {
      await act(async () => root.unmount());
      mock.timers.reset();
      globalThis.fetch = previous.fetch; globalThis.matchMedia = previous.matchMedia; console.error = previous.error;
      restore();
    },
  };
}

const PARTNERS = [
  { slug: 'a', name: 'Alder Example', company: 'Alder Co', headline: 'Legal · formation', kyb_verified: true, featured: true, categories: ['x-category'] },
  { slug: 'b', name: 'Birch Example', company: null, headline: 'Finance' },
  { slug: 'c', name: 'Cedar Example', company: 'Cedar Co', headline: null },
];
const PAGES = [
  {
    name: 'Directory', page: PublicDirectoryPage, path: '/directory', api: '/api/public/partners',
    some: { partners: PARTNERS, total: 3 }, none: { partners: [], total: 0 }, row: 'Alder Example',
    emptyLine: 'No one is listed in the directory yet.', loadingLine: 'Loading directory…',
    actions: [['List your services →', '/register?lane=partner'], ['Ask about the directory', '/contact?topic=directory']],
  },
  {
    name: 'Circles', page: CirclesPage, path: '/circles', api: '/api/public/circles',
    some: { circles: [{ id: 1, name: 'Fern Circle Example', type: 'founder', theme: 'First sale', access: 'public', region: 'Lisbon' }] }, none: { circles: [] }, row: 'Fern Circle Example',
    emptyLine: 'No circles are published yet.', loadingLine: 'Loading circles…',
    actions: [['Register interest in a circle →', '/contact?topic=circle']],
  },
  {
    name: 'Jobs', page: PublicJobsPage, path: '/jobs', api: '/api/public/jobs',
    some: { jobs: [{ id: 1, slug: 'r', title: 'Hazel Role Example', startup_name: 'Hazel Co', employment_type: 'contract' }], total: 1 }, none: { jobs: [], total: 0 }, row: 'Hazel Role Example',
    emptyLine: 'No roles are open right now.', loadingLine: 'Loading roles…',
    actions: [['Sign in to post a role →', '/login?next=%2Fjobs%2Fnew']],
  },
];

for (const p of PAGES) {
  test(`${p.name}: loaded draws the rows and the tools, and no state box`, async () => {
    const m = await mount({ ...p, answer: () => json(p.some) });
    try {
      assert.ok(m.text().includes(p.row));
      assert.deepEqual(m.states(), []);
      assert.ok(m.tools() > 0, 'a list with rows can be searched');
    } finally { await m.unmount(); }
  });

  test(`${p.name}: empty says so once, offers one next step, and draws no tool`, async () => {
    const m = await mount({ ...p, answer: () => json(p.none) });
    try {
      assert.deepEqual(m.states(), ['empty']);
      assert.ok(m.text().includes(`– ${p.emptyLine}`));
      assert.deepEqual(m.links(), p.actions, 'the next step is the first link on the page');
      assert.equal(m.tools(), 0, 'no pill, search or filter on an empty list');
      assert.deepEqual(m.buttons(), []);
      assert.doesNotMatch(m.text(), /Unavailable|Loading/);
    } finally { await m.unmount(); }
  });

  for (const [why, answer] of [['a 503', () => json({ error: 'unreadable' }, 503)], ['a network failure', () => { throw new TypeError('down'); }], ['a reply with no list', () => json({ nope: true })]]) {
    test(`${p.name}: ${why} is Unavailable with Try again, never empty`, async () => {
      const m = await mount({ ...p, answer });
      try {
        assert.deepEqual(m.states(), ['unavailable']);
        assert.equal(m.state('unavailable').role, 'alert', 'the failure is announced');
        assert.ok(m.text().includes('Unavailable. We could not load this list.'));
        assert.ok(!m.text().includes(p.emptyLine), 'a failed read does not claim the list is empty');
        assert.deepEqual(m.links(), []);
        assert.equal(m.tools(), 0);
        assert.deepEqual(m.buttons(), ['Try again']);
        const before = m.calls.length;
        m.answer = () => json(p.some);
        await m.click('Try again');
        assert.equal(m.calls.length, before + 1, 'Try again reads the list again');
        assert.ok(m.text().includes(p.row));
        assert.deepEqual(m.states(), []);
      } finally { await m.unmount(); }
    });
  }

  test(`${p.name}: loading names the list, is busy, and claims nothing`, async () => {
    const m = await mount({ ...p, answer: never });
    try {
      assert.deepEqual(m.states(), ['loading']);
      assert.equal(m.state('loading')['aria-busy'], 'true');
      assert.ok(m.text().includes(p.loadingLine));
      assert.ok(!m.text().includes(p.emptyLine));
      assert.doesNotMatch(m.text(), /Unavailable/);
      assert.equal(m.tools(), 0, 'no tool before the list is known to have rows');
    } finally { await m.unmount(); }
  });
}

const HUB = [
  ['members', 'Directory', 'No one is listed in the directory yet.', 'Loading directory…', [{ slug: 'a', name: 'Row Example', company: 'C', headline: 'S' }]],
  ['jobs', 'Jobs', 'No roles are open right now.', 'Loading roles…', [{ id: 1, slug: 'r', title: 'Row Example' }]],
  ['events', 'Programs &amp; events', 'No events are scheduled right now.', 'Loading events…', [{ id: 1, slug: 'e', title: 'Row Example' }]],
  ['circles', 'Communities &amp; circles', 'No circles are published yet.', 'Loading circles…', [{ id: 1, name: 'Row Example' }]],
  ['articles', 'Articles', 'No articles are published yet.', 'Loading articles…', [{ id: 1, slug: 'x', title: 'Row Example' }]],
];
const OPEN = { status: 'ok', cohort: { open: true, name: 'December 2026', startLabel: 'December 1, 2026', deadlineLabel: 'November 24, 2026', places: 12 } };
const hubHtml = (props) => renderToStaticMarkup(h(MemoryRouter, null, h(ResourcesBody, { members: [], events: [], articles: [], sectors: [], circles: [], jobs: [], cohort: OPEN, ...props })));

for (const [key, title, none, loading, rows] of HUB) {
  test(`hub ${key}: loaded, empty, unavailable and loading are four different things`, () => {
    // The list under test is the only one that is not empty, so a box in the page is its box.
    const others = (state) => (state === 'empty' ? 5 : 4);
    const n = (html, state) => html.split(`data-list-state="${state}"`).length - 1;
    const shows = (html) => [html.includes('Row Example'), html.includes(none), html.includes('Unavailable. We could not load this list.'), html.includes(loading)];
    const views = {
      loaded: [hubHtml({ [key]: rows }), [true, false, false, false]],
      empty: [hubHtml({ [key]: [] }), [false, true, false, false]],
      unavailable: [hubHtml({ [key]: { state: 'unavailable', items: null, retry() {} } }), [false, false, true, false]],
      loading: [hubHtml({ [key]: null }), [false, false, false, true]],
    };
    for (const [state, [html, want]] of Object.entries(views)) {
      assert.deepEqual(shows(html), want, `${key} ${state}: [rows, empty line, unavailable line, loading line]`);
      assert.match(html, new RegExp(`<h2 id="ax-hub-${key}"[^>]*>${title}</h2>`), `${key} ${state}: the section keeps its heading`);
      assert.equal(n(html, 'empty'), others(state), `${key} ${state}: quiet lines`);
      assert.equal(n(html, 'unavailable'), state === 'unavailable' ? 1 : 0);
      assert.equal(html.includes('Try again'), state === 'unavailable', `${key} ${state}: only a failed read offers Try again`);
    }
  });
}

test('hub: the open cohort is drawn from its record, blank and unreadable facts say so, and a failed read claims nothing', () => {
  const text = (cohort) => hubHtml({ cohort }).replace(/<[^>]+>/g, '');
  assert.match(text(OPEN), /The December 2026 cohort\s*Starts December 1, 2026 · applications close November 24, 2026 · 12 places/);
  assert.ok(hubHtml({}).includes('href="/spinout-lab/apply"'));
  const blank = text({ status: 'ok', cohort: { open: true, name: 'December 2026', startLabel: null, deadlineLabel: null, places: null } });
  assert.equal(blank.split('Not recorded').length - 1, 3, 'start, deadline and places');
  assert.match(text({ status: 'ok', cohort: { ...OPEN.cohort, places: null, placesUnreadable: true } }), /places unavailable/);
  const failed = text({ status: 'error', retry() {} });
  assert.match(failed, /Unavailable\. We could not load the cohort dates\. This is not a statement that applications are closed\./);
  assert.doesNotMatch(failed, /Applications are closed\.|applications open/);
});

test('Directory: a card is a name, a company and a specialization, and a blank one is Not recorded', async () => {
  const m = await mount({ ...PAGES[0], answer: () => json(PAGES[0].some) });
  try {
    const t = m.text();
    assert.match(t, /Alder ExampleAlder CoLegal · formationBirch Example.*?Not recordedFinanceCedar ExampleCedar Co.*?Not recorded$/s);
    assert.doesNotMatch(t, /Featured|x-category|Operating partner(?!s)|\b3 listed/, 'no badge, category, type or count');
    assert.deepEqual(m.pills(), ['All', 'Legal', 'Finance']);
    await m.click('Finance');
    assert.ok(m.text().includes('Birch Example') && !m.text().includes('Alder Example'), 'a pill narrows the rows');
    assert.equal(m.calls.length, 1, 'without another read');
  } finally { await m.unmount(); }
});

test('Directory: typing searches after a pause, and a search with no match keeps the words and clears', async () => {
  const m = await mount({ ...PAGES[0], answer: (url) => json(url.searchParams.get('q') ? PAGES[0].none : PAGES[0].some) });
  try {
    await m.click('Legal');
    await m.type('zzz');
    await m.wait(299);
    assert.equal(m.calls.length, 1, 'not on each keystroke');
    await m.wait(1);
    assert.deepEqual(m.calls[1], { q: 'zzz' });
    assert.deepEqual(m.states(), ['no-match']);
    assert.ok(m.text().includes('No listing matches “zzz”.'));
    assert.match(m.text(), /Try fewer or different words/, 'it says how to widen the results');
    assert.ok(!m.text().includes('No one is listed'), 'a search with no match is not an empty directory');
    assert.equal(m.input().value, 'zzz', 'the words typed stay');
    await m.click('Clear filters');
    assert.equal(m.input().value, '');
    assert.deepEqual(m.calls[2], {});
    assert.ok(m.text().includes('Alder Example') && m.text().includes('Birch Example'), 'the pill is cleared too');
  } finally { await m.unmount(); }
});

test('Circles and Jobs: a filter with no match keeps the words, is not the empty list, and clears', async () => {
  for (const [p, line] of [[PAGES[1], 'No circles match these filters.'], [PAGES[2], 'No roles match these filters.']]) {
    const m = await mount({ ...p, answer: (url) => json(url.searchParams.get('q') ? p.none : p.some) });
    try {
      await m.type('zzz');
      await m.wait(300);
      assert.deepEqual(m.states(), ['no-match'], p.name);
      assert.ok(m.text().includes(line));
      assert.ok(!m.text().includes(p.emptyLine), `${p.name}: rows exist, so the list is not empty`);
      assert.equal(m.input().value, 'zzz');
      await m.click('Clear filters');
      assert.equal(m.input().value, '');
      assert.ok(m.text().includes(p.row));
    } finally { await m.unmount(); }
  }
});

test('the pills are the specializations the rows carry, most common first, and only when they narrow', () => {
  assert.equal(specializationOf({ headline: 'Legal · company formation' }), 'legal');
  assert.equal(specializationOf({ headline: '  ' }), null);
  const of = (...hs) => specializationOptions(hs.map((headline) => ({ headline }))).map((o) => o.label);
  assert.deepEqual(of('Finance', 'Legal, contracts', 'legal / tax', null), ['All', 'Legal', 'Finance']);
  assert.deepEqual(of('Legal', 'Legal · tax'), ['All'], 'one that every row carries narrows nothing');
  assert.deepEqual(of(), ['All']);
  assert.equal(of(...Array.from({ length: 20 }, (_, i) => `Kind ${i}`)).length, MAX_SPECIALIZATION_PILLS + 1);
});

test('the pill row is one Tab stop, on the chosen pill', () => {
  const html = renderToStaticMarkup(h(PillGroup, { label: 'Kind', value: 'b', onChange() {}, options: [{ value: '', label: 'All' }, { value: 'b', label: 'B' }] }));
  assert.match(html, /role="group" aria-label="Kind"/);
  assert.match(html, /tabindex="-1" aria-pressed="false"[^>]*>All</);
  assert.match(html, /tabindex="0" aria-pressed="true"[^>]*>B</);
});

test('the ledes are the canvas\'s, and "verified" is on none of these pages', () => {
  assert.equal(HUB_LEDE, 'Articles, programmes, the directory, circles and open roles.');
  assert.equal(DIRECTORY_LEDE, 'Operating partners are approved by Axal VC before they are listed. Members see full profiles.');
  for (const f of ['pages/site/ResourcesPage.jsx', 'pages/PublicDirectoryPage.jsx', 'pages/CirclesPage.jsx', 'pages/jobs/PublicJobsPage.jsx', 'components/site/ListStates.jsx']) {
    assert.doesNotMatch(src(f), /verified/i, f);
  }
});

test('a listing opened signed out is the name, Members only and the two ways in; a full one draws no such panel', async () => {
  const at = { page: PublicPartnerProfilePage, path: '/partners/alder', route: '/partners/:slug', api: '/api/public/p/alder' };
  const m = await mount({ ...at, answer: () => json({ name: 'Alder Example', members_only: true }) });
  try {
    assert.match(m.text(), /Alder Example.*Members only · Sign in or create an account to see the full profile\./s);
    const links = m.links();
    assert.ok(links.some(([t, to]) => t === 'Sign in' && to === '/login?next=%2Fpartners%2Falder'), 'sign-in returns to the listing');
    assert.ok(links.some(([t, to]) => t === 'Create account →' && to === '/register'));
    assert.doesNotMatch(m.text(), /No reviews yet|About|Request (an )?intro/i, 'nothing else about the partner is claimed');
  } finally { await m.unmount(); }
  const full = await mount({ ...at, answer: () => json({ slug: 'alder', name: 'Alder Example', company: 'Alder Co' }) });
  try { assert.doesNotMatch(full.text(), /Members only/); } finally { await full.unmount(); }
});
