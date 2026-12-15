/**
 * #10389 (D10389) — the public jobs page reaches every published posting. The
 * feed answers `total`; the page shows the count from it, offers "Show more
 * roles" while fewer rows are shown than `total`, asks for the next page with
 * `offset`, and starts again from the first page when the search or a filter
 * changes. Only the newest request may change the list: a slow answer for an
 * earlier filter, or a "Show more" sent before the filter changed, is dropped.
 * Every role and company here is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/public_jobs_paging_10389.test.mjs
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import PublicJobsPage, { JOBS_PAGE_SIZE, appendPage, rolesCountLine } from '../src/pages/jobs/PublicJobsPage.jsx';

const h = React.createElement;
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

const role = (n, extra = {}) => ({ id: n, slug: `role-${n}`, title: `Role ${n}`, startup_name: 'Quill Works', employment_type: 'full_time', seniority: 'mid', remote: false, ...extra });
/** 21 postings, newest first, as the Worker orders them. */
const ALL = Array.from({ length: 21 }, (_, i) => role(21 - i));

/** The feed as the Worker answers it: filter by employment type, then page. */
function feed(url) {
  const u = new URL(url, 'http://t');
  const type = u.searchParams.get('employment_type');
  const rows = type ? ALL.filter((j) => (j.id % 2 ? 'contract' : 'full_time') === type) : ALL;
  const limit = Number(u.searchParams.get('limit') || 20);
  const offset = Number(u.searchParams.get('offset') || 0);
  return { jobs: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
}

async function mounted({ answer = (url) => response(feed(url)) } = {}) {
  const restore = installDocument();
  // SitePage forces the light theme on <html> and writes the page's meta tags into <head>.
  const classes = new Set();
  document.documentElement.dataset = {};
  document.documentElement.classList = { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) };
  const head = document.createElement('head');
  const append = head.appendChild.bind(head);
  document.head = Object.assign(head, { querySelector: () => null, appendChild: (el) => Object.assign(append(el), { remove: () => head.removeChild(el) }) });
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const requests = [];
  globalThis.fetch = async (u, options = {}) => { requests.push(String(u)); return answer(String(u), options); };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  mock.timers.enable({ apis: ['setTimeout'] });
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, null, h(PublicJobsPage))));
  // The page waits on a timer before it reads (300 ms while a search is typed,
  // none otherwise). That timer is mocked (D5614), so each turn steps past it
  // and then lets the stubbed fetch and React's scheduler run.
  const flush = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { mock.timers.tick(300); await new Promise((r) => setImmediate(r)); }); };
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  const rows = () => nodes().filter((n) => n.tagName === 'H2' && /^Role \d+$/.test(text(n))).map(text);
  return {
    requests, rows, flush,
    text: () => text(container),
    has: (id) => Boolean(byId(id)),
    textOf: (id) => text(byId(id)),
    /** Presses Show more without waiting for its answer. */
    async pressMore() {
      const n = byId('jobs-show-more'); assert.ok(n, 'no Show more control');
      await act(async () => { props(n).onClick({ preventDefault() {}, stopPropagation() {} }); });
    },
    async showMore() {
      const n = byId('jobs-show-more'); assert.ok(n, 'no Show more control');
      await act(async () => { props(n).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await flush();
    },
    /** Presses a job-type pill by its label ("Contract"). */
    async pill(label) {
      const n = nodes().find((x) => x.tagName === 'BUTTON' && text(x).trim() === label);
      assert.ok(n, `no ${label} pill`);
      await act(async () => { props(n).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await flush();
    },
    async close() { await act(async () => root.unmount()); mock.timers.reset(); Object.assign(globalThis, previous); restore(); },
  };
}
const offsetOf = (url) => Number(new URL(url, 'http://t').searchParams.get('offset'));
const feedRequests = (v) => v.requests.filter((u) => u.includes('/public/jobs?'));

test('the count line and the page step read from the feed, not from the rows loaded', () => {
  assert.equal(JOBS_PAGE_SIZE, 20);
  assert.equal(rolesCountLine(21), '21 open roles');
  assert.equal(rolesCountLine(1), '1 open role');
  assert.equal(rolesCountLine(undefined), '', 'no total, no invented count');
  assert.deepEqual(appendPage([role(3), role(2)], [role(2), role(1)]).map((j) => j.id), [3, 2, 1], 'a posting that moved between pages shows once');
});

test('with 21 postings: the count says 21, Show more asks for offset=20, shows the 21st, then goes', async () => {
  const v = await mounted();
  try {
    assert.equal(v.rows().length, 20);
    assert.equal(v.textOf('jobs-count'), '21 open roles');
    assert.ok(v.has('jobs-show-more'), 'no control to reach the 21st posting');
    await v.showMore();
    const reqs = feedRequests(v);
    assert.equal(reqs.length, 2, 'no second request');
    assert.equal(offsetOf(reqs[1]), 20);
    assert.ok(v.rows().includes('Role 1'), 'the 21st posting is not shown');
    assert.equal(v.rows().length, 21);
    assert.ok(!v.has('jobs-show-more'), 'the control stays once every posting is shown');
    assert.equal(v.textOf('jobs-count'), '21 open roles');
  } finally { await v.close(); }
});

test('changing a filter resets to the first page', async () => {
  const v = await mounted();
  try {
    await v.showMore();
    assert.equal(v.rows().length, 21);
    await v.pill('Contract');
    const last = feedRequests(v).at(-1);
    assert.equal(offsetOf(last), 0, 'a filter change asked for a later page');
    assert.match(last, /employment_type=contract/);
    assert.equal(v.rows().length, 11);
    assert.equal(v.textOf('jobs-count'), '11 open roles');
    assert.ok(!v.has('jobs-show-more'));
  } finally { await v.close(); }
});

test('a slow Show more answered after a filter change does not overwrite the newer list', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const v = await mounted({
    answer: (url) => (offsetOf(url) === 20 ? held.then(() => response(feed(url))) : response(feed(url))),
  });
  try {
    // Show more goes out and hangs; the visitor picks Contract meanwhile.
    await v.pressMore();
    assert.equal(offsetOf(feedRequests(v).at(-1)), 20, 'Show more did not go out');
    await v.pill('Contract');
    assert.equal(v.rows().length, 11);
    release();
    await v.flush();
    assert.equal(v.rows().length, 11, 'the earlier page was appended to the newer list');
    assert.ok(!v.rows().includes('Role 2'), 'a full-time role from the earlier page is shown under Contract');
    assert.equal(v.textOf('jobs-count'), '11 open roles', 'the earlier answer replaced the count');
  } finally { await v.close(); }
});

test('a failed Show more keeps the rows shown and offers it again', async () => {
  let fail = true;
  const v = await mounted({
    answer: (url) => (offsetOf(url) === 20 && fail ? response({ error: 'bad_request' }, 400) : response(feed(url))),
  });
  try {
    await v.showMore();
    assert.equal(v.rows().length, 20, 'the loaded rows were lost');
    assert.match(v.text(), /Could not load more roles\. Try again\./);
    assert.ok(v.has('jobs-show-more'), 'no way to try again');
    fail = false;
    await v.showMore();
    assert.equal(v.rows().length, 21);
  } finally { await v.close(); }
});
