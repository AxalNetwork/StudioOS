/**
 * D6106 (#6106): Distribution's old Overview body is retired. The Overview is DS1 (with GR-07's channel summary), each
 * old part is drawn on exactly one tab, and an old `#from-…` address lands on the part's tab, scrolled to and focused.
 *
 *   · the real CycleRoute mounted on each tab, over stubbed reads;
 *   · the old address replaced (never pushed), its search and hash kept, and Back leaving Distribution;
 *   · `landOnPart` on stub elements: late parts, redrawn parts, blocks loading above, and the reader's own scroll.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/distribution_retired_body_6106.test.mjs
 */
import './_cycleSteps.mjs';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { installDocument } from './_contracts_dom.mjs';
import CycleRoute from '../src/pages/cycles/CycleRoute.jsx';
import DistributionTabs from '../src/pages/cycles/distribution/DistributionTabs.jsx';
import ChannelSummary from '../src/pages/cycles/distribution/ChannelSummary.jsx';
import ChannelSources from '../src/pages/cycles/distribution/ChannelSources.jsx';
import { OverviewView } from '../src/pages/cycles/distribution/OverviewTab.jsx';
import { anchorRedirect, landOnPart, partOf, PART_TABS } from '../src/pages/cycles/distribution/distributionAnchors.js';
import { DISTRIBUTION_TABS } from '../src/pages/cycles/distribution/distributionModel.js';
import { CHANNEL_DOORS } from '../src/pages/cycles/distribution/channelsModel.js';
import { moduleToolLinks } from '../src/pages/cycles/founderToolNavigation.js';
import GrowFromBeehiiv from '../src/pages/cycles/GrowFromBeehiiv.jsx';
import growDef from '../src/pages/cycles/defs/grow.jsx';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import { RailPageProvider } from '../src/ui/railCrumbs.js';
import { __resetEadwynPanelForTest } from '../src/ui/eadwynPanel.js';

const h = React.createElement;
const founder = { id: 3, role: 'founder', name: 'Fixture founder' };
const NONE = 'Not recorded: the fixture holds none';
const MODULE = {
  module: { name: 'Distribution' },
  card: { slug: 'distribution', name: 'Distribution', state: 'ok', range: 'This month',
    series: { channels: [{ name: 'Fixture ads', cac_cents: 90000 }, { name: 'Fixture posts', cac_cents: 4000 }], funnel: [{ stage: 'Sign-up', value: 12 }, { stage: 'Paying', value: 2 }], tiktok: null },
    next: { text: 'Pause Fixture ads: CAC $900.', href: '/grow/distribution?project_id=7' } },
  records: { cols: ['Channel', 'State', 'Spend · 30 d', 'Customers', 'CAC'], total: 2, page: 1, page_size: 25, rows: [
    { id: 'ads', uid: 'ads', name: 'Fixture ads', state: 'active', spend_cents: 180000, spend_source: 'manual', customers: 2, cac_cents: 90000, cac_reason: null },
    { id: 'posts', uid: 'posts', name: 'Fixture posts', state: 'testing', spend_cents: null, spend_source: null, customers: 0, cac_cents: null, cac_reason: 'Not recorded: no spend entered this month' },
  ] },
  parts: {
    from_mercury: { state: 'not_recorded', reason: NONE, can_sync: true },
    from_facebook: { state: 'not_recorded', reason: NONE }, from_tiktok: { state: 'not_recorded', reason: NONE }, from_x: { state: 'not_recorded', reason: NONE }, from_beehiiv: { state: 'not_recorded', reason: NONE },
    publish: { state: 'ok', module: 'distribution', can_publish: true, recent: [{ uid: 'p1', provider_key: 'linkedin', destination: 'Fixture page', status: 'sent', sent_at: '2026-12-01T09:00:00Z' }] },
  },
};
const OVERVIEW = { month: '2026-12', kpis: {}, campaigns: { items: [], total: 0 }, week: { from: '2026-12-21', items: [] }, channels: { items: [] }, update_asks: { items: [] } };

/** The document the route mounts in, with the few element methods a landing uses. `scrolled` lists every id scrolled to. */
async function mount(url, { module = () => MODULE, entries = [url], status = 200, phone = false } = {}) {
  const restore = installDocument('', { focus: true });
  const before = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia, FormData: globalThis.FormData };
  const calls = [], scrolled = [], seen = [];
  const create = document.createElement;
  document.createElement = (tag) => {
    const n = create.call(document, tag), attributes = new Map();
    n.setAttribute = (k, v) => attributes.set(k, String(v));
    n.getAttribute = (k) => attributes.get(k) ?? null;
    n.hasAttribute = (k) => attributes.has(k);
    n.removeAttribute = (k) => attributes.delete(k);
    n.scrollIntoView = () => scrolled.push(attributes.get('id'));
    return n;
  };
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  document.getElementById = (id) => walk(document.body).find((n) => n.nodeType === 1 && n.getAttribute?.('id') === id) || null;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  localStorage.setItem('user', JSON.stringify(founder));
  globalThis.fetch = async (input) => {
    const path = String(input); calls.push(path);
    const isModule = /\/cycles\/grow\/modules\/distribution(\?|$)/.test(path);
    const body = path.includes('/auth/me') ? founder
      : isModule ? await module()
        : path.includes('/distribution/overview') ? OVERVIEW
          : path.includes('/grow/channels?') ? { can_write: true, members: [], connections: [], channels: [] }
            : path.includes('/grow/calendar?') ? { can_edit: true, pieces: [] }
              : path.includes('/campaigns?') ? { campaigns: [], counts: { all: 0 } }
                : path.includes('/inbox/unread') ? { state: 'ready', count: 4 }
                  : path.includes('/sequences/due') || path.includes('/due') ? { rows: [{ enrolment_uid: 'e', position: 1, state: 'due' }] } : {};
    return new Response(JSON.stringify(body), { status: isModule ? status : 200, headers: { 'content-type': 'application/json' } });
  };
  let go;
  function Probe() {
    const at = useLocation(); go = useNavigate();
    const here = `${at.pathname}${at.search}${at.hash}`;
    if (seen.at(-1) !== here) seen.push(here);
    if (!at.pathname.startsWith('/grow/distribution')) return h('p', null, 'Elsewhere');
    const tab = at.pathname.split('/')[3] || null;
    return h(CycleRoute, { cycle: 'grow', slug: 'distribution', ...(tab === 'new' ? { adding: true } : { tab }) });
  }
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: entries }, h(AuthProvider, null, h(RailPageProvider, { role: 'founder' }, h(Probe))))); });
  const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  const text = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join(' ') : n.textContent || '');
  return {
    seen, calls, scrolled, settle,
    ids: () => walk(container).filter((n) => n.nodeType === 1).map((n) => n.getAttribute('id')).filter(Boolean),
    testIds: () => walk(container).filter((n) => n.nodeType === 1).map((n) => n.getAttribute('data-testid')).filter(Boolean),
    text: () => text(container).replace(/\s+/g, ' '),
    focused: () => document.activeElement?.getAttribute?.('id'),
    go: async (to) => { await act(async () => go(to)); await settle(); },
    async close() { await act(async () => root.unmount()); globalThis.fetch = before.fetch; globalThis.matchMedia = before.matchMedia; restore(); __resetEadwynPanelForTest(); },
  };
}
const address = (tab) => `/grow/distribution${tab === 'overview' ? '' : `/${tab}`}?project_id=7`;

/** Every part of the old body, by what it draws, and the one tab that holds it now. */
const HOMES = {
  'cycle-part-mercury-distribution': 'channels', 'cycle-part-facebook-distribution': 'channels', 'cycle-part-x-distribution': 'channels', 'cycle-part-tiktok-distribution': 'channels',
  'channels-glance': 'channels', 'published-from-here': 'channels',
  'cycle-part-beehiiv-distribution': 'newsletter', 'cycle-part-notion': 'calendar',
  'sequence-needs-you': 'campaigns', 'overview-channel-summary': 'overview',
  'publish-to': 'overview',
};

test('each old part is drawn on exactly one tab, and the Overview keeps none of the old body', async () => {
  const drawn = {};
  for (const { key } of DISTRIBUTION_TABS) {
    const m = await mount(address(key));
    try {
      const got = m.testIds();
      for (const part of Object.keys(HOMES)) {
        const n = got.filter((id) => id === part).length;
        assert.ok(n <= 1, `${part} is drawn ${n} times on ${key}`);
        if (n) (drawn[part] ||= []).push(key);
      }
      if (key === 'overview') {
        assert.ok(got.includes('distribution-overview'), 'DS1 is drawn');
        for (const id of ['cycle-module', 'phone-module', 'cycle-module-chart', 'cycle-module-tool', 'cycle-records']) assert.equal(got.includes(id), false, `${id} is the old body`);
        assert.equal((m.text().match(/This week/g) || []).length, 1, 'one This week, DS1’s own');
        assert.doesNotMatch(m.text(), /reply threads wait|step is due/, 'the Needs-you rows are on Campaigns');
      }
      if (key === 'campaigns') assert.match(m.text(), /4 reply threads wait/);
    } finally { await m.close(); }
  }
  assert.deepEqual(drawn, Object.fromEntries(Object.entries(HOMES).map(([part, tab]) => [part, [tab]])));
  assert.equal(growDef.parts.distribution, undefined, 'the module entry draws no part of its own');
});

test('the old tool doors are the Channels doors: the same addresses, so none is lost', () => {
  const doors = moduleToolLinks('grow', 'distribution', { role: 'founder', subscription_tier: 'studio' }, '?project_id=7').map((d) => d.href.split('?')[0]);
  assert.ok(doors.length > 0, 'the old body had doors');
  for (const href of doors) assert.ok(CHANNEL_DOORS.some((d) => d.href === href), href);
});

test('an old address on the Overview is replaced by the part’s tab, once, with its search and hash, and Back leaves', async () => {
  assert.deepEqual(Object.keys(PART_TABS).sort(), ['from-beehiiv', 'from-facebook', 'from-mercury', 'from-notion', 'from-tiktok', 'from-x']);
  for (const [part, tab] of Object.entries(PART_TABS)) {
    const m = await mount(`/grow/distribution?project_id=7&utm=x#${part}`, { entries: ['/elsewhere'] });
    try {
      await m.go(`/grow/distribution?project_id=7&utm=x#${part}`);
      assert.deepEqual(m.seen, ['/elsewhere', `/grow/distribution?project_id=7&utm=x#${part}`, `/grow/distribution/${tab}?project_id=7&utm=x#${part}`], 'one redirect, no loop');
      assert.equal(m.ids().filter((id) => id === part).length, 1, `${part} is on ${tab}`);
      assert.ok(m.scrolled.includes(part), `${part} is scrolled to`);
      assert.equal(m.focused(), part, `${part} has focus`);
      assert.equal(m.calls.filter((path) => /\/cycles\/grow\/modules\/distribution(\?|$)/.test(path)).length, 1, 'the redirect does not ask for the module twice');
      await m.go(-1);
      assert.equal(m.seen.at(-1), '/elsewhere', 'Back leaves Distribution in one press');
    } finally { await m.close(); }
  }
});

test('only a moved part’s own hash on the Overview redirects', () => {
  assert.deepEqual(anchorRedirect('overview', { search: '?project_id=7', hash: '#from-mercury' }), { pathname: '/grow/distribution/channels', search: '?project_id=7', hash: '#from-mercury' });
  for (const tab of ['channels', 'newsletter', 'calendar']) assert.equal(anchorRedirect(tab, { hash: '#from-mercury' }), null, tab);
  for (const hash of ['', '#', '#overview', '#constructor', '#toString', '#from-nowhere']) { assert.equal(partOf(hash), null, hash); assert.equal(anchorRedirect('overview', { hash }), null, hash); }
});

/** Stub document and window: observers fire when told, timers run when told. */
function stage() {
  const elements = new Map(), log = [], listeners = new Map(), timers = [];
  let mutate = null, watching = true;
  const el = (id, { busy = false } = {}) => {
    const at = new Map(busy ? [['aria-busy', 'true']] : []);
    const n = { getAttribute: (k) => at.get(k) ?? null, hasAttribute: (k) => at.has(k), setAttribute: (k, v) => at.set(k, v), removeAttribute: (k) => at.delete(k), focus: (o) => log.push(['focus', id, o?.preventScroll]), scrollIntoView: () => log.push(['scroll', id]) };
    elements.set(id, n); return n;
  };
  class MutationObserver { constructor(cb) { mutate = cb; } observe() {} disconnect() { watching = false; } }
  const win = { MutationObserver, setTimeout: (fn, ms) => timers.push([fn, ms]), clearTimeout() {}, addEventListener: (n, fn) => listeners.set(n, fn), removeEventListener: (n) => listeners.delete(n) };
  return { doc: { body: {}, getElementById: (id) => elements.get(id) || null }, win, el, log, timers, listeners, change: () => mutate?.(), get watching() { return watching; } };
}

test('landOnPart waits for a late part, follows it while blocks load above, and lands again when it is redrawn', () => {
  const s = stage();
  landOnPart('from-mercury', { doc: s.doc, win: s.win, settle: 3000 });
  assert.deepEqual(s.log, []); assert.equal(s.watching, true, 'still waiting');
  const waiting = s.el('from-mercury', { busy: true }); s.change();
  assert.deepEqual(s.log, [['focus', 'from-mercury', true], ['scroll', 'from-mercury']]);
  assert.equal(waiting.getAttribute('tabindex'), '-1');
  assert.equal(s.timers.length, 0, 'the hold does not start on a loading part');
  s.change();
  assert.equal(s.log.filter(([k]) => k === 'focus').length, 1, 'the same part is focused once');
  assert.equal(s.log.filter(([k]) => k === 'scroll').length, 2, 'and kept in place');
  s.el('from-mercury'); s.change();
  assert.equal(s.log.filter(([k]) => k === 'focus').length, 2, 'the redrawn part is focused');
  assert.equal(s.timers.length, 1); assert.equal(s.timers[0][1], 3000);
  s.timers[0][0](); assert.equal(s.watching, false, 'the hold ends'); const n = s.log.length;
  s.change(); assert.equal(s.log.length, n, 'and nothing moves afterwards');
});

test('the reader’s own scroll, tap or key ends the landing at once', () => {
  for (const gesture of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    const s = stage(); landOnPart('from-notion', { doc: s.doc, win: s.win });
    assert.ok(s.listeners.has(gesture), gesture);
    s.listeners.get(gesture)(); s.el('from-notion'); s.change();
    assert.deepEqual(s.log, [], gesture); assert.equal(s.watching, false); assert.equal(s.listeners.size, 0, 'no listener is left');
  }
});

const markup = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const words = (out) => out.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rows = (over = {}) => ({ card: { range: 'This month' }, records: { total: 1, rows: [{ id: 'a', cells: { channel: 'Fixture', state: { text: 'Active', tone: 'positive' }, spend: null, customers: 0, cac: { text: 'Not recorded: no spend entered this month', tone: 'muted' }, ...over } }] } });

test('GR-07: sign-ups, spend and CAC with no store say Not recorded; a counted zero stays zero; no $0', () => {
  const out = markup(h(ChannelSummary, { status: 'ready', module: rows(), search: '?project_id=7' }));
  assert.match(words(out), /Channel State Sign-ups Customers Spend CAC Period/);
  assert.match(words(out), /Fixture Active Not recorded 0 Not recorded Not recorded no spend entered this month This month/);
  assert.doesNotMatch(words(out.split('<tbody>')[1].split('</tbody>')[0]), /\$0/);
  assert.match(words(markup(h(ChannelSummary, { status: 'ready', module: rows({ spend: '$1,800 · typed', cac: '$900' }) }))), /\$1,800 · typed \$900/);
  const more = rows(); more.records.total = 30;
  assert.match(words(markup(h(ChannelSummary, { status: 'ready', module: more }))), /Showing 1 of 30 channels/);
});

test('GR-07 tells loading, refused, unreadable and empty apart', () => {
  const say = (props) => words(markup(h(ChannelSummary, props)));
  assert.match(say({ status: 'loading' }), /Loading channels/);
  assert.match(say({ status: 'refused', message: 'Fixture refusal.' }), /Fixture refusal/);
  for (const props of [{ status: 'unreadable' }, { status: 'ready', module: { records: { state: 'unreadable', rows: [] } } }, { status: 'ready', module: {} }]) {
    assert.match(say(props), /Unreadable .*not a claim that there are none.*Try again/); assert.doesNotMatch(say(props), /No channels recorded/);
  }
  assert.match(say({ status: 'ready', module: { records: { rows: [], total: 0 } } }), /No channels recorded yet/);
});

test('on Channels, a module read that waits, is refused or fails keeps every anchor and claims nothing', () => {
  for (const [status, said] of [['loading', /Loading From Mercury/], ['refused', /Fixture refusal/], ['unreadable', /From Mercury could not be read/]]) {
    const out = markup(h(ChannelSources, { projectId: 7, status, message: 'Fixture refusal.' }));
    for (const id of ['from-mercury', 'from-facebook', 'from-x', 'from-tiktok']) assert.equal(out.split(`id="${id}"`).length, 2, `${id} while ${status}`);
    assert.match(words(out), said);
    if (status === 'refused') assert.equal(words(out).split('Fixture refusal').length, 6, 'the chart and each of the four parts say why');
    assert.doesNotMatch(words(out), /\$0|\b0\b/);
  }
  const ready = markup(h(ChannelSources, { projectId: 7, status: 'ready', module: { card: { state: 'empty', reason: 'No channels yet.', next: { text: 'Add channel', href: '/grow/distribution?project_id=7&add=1' } } } }));
  assert.equal((words(ready).match(/Add channel/g) || []).length, 1, 'the empty step is drawn once');
});

test('a failed module read leaves DS1 and the channel table standing', async () => {
  for (const tab of ['overview', 'channels']) {
    const m = await mount(address(tab), { status: 500 });
    try {
      assert.ok(m.testIds().includes(tab === 'overview' ? 'distribution-overview' : 'channels-glance'));
      assert.match(m.text(), tab === 'overview' ? /Active campaigns.*Channel summary.*Unreadable/ : /No channels recorded yet.*could not be read/);
    } finally { await m.close(); }
  }
});

test('the Add channel address is drawn over Channels, not over the old module page', async () => {
  const m = await mount('/grow/distribution/new?project_id=7');
  try {
    const got = m.testIds();
    assert.ok(got.includes('distribution-shell') && got.includes('channels-glance'), 'Channels is under the form');
    assert.equal(got.includes('cycle-module'), false);
  } finally { await m.close(); }
  const phone = await mount('/grow/distribution/new?project_id=7', { phone: true });
  try { assert.ok(phone.testIds().includes('cycle-form-page'), 'on a phone the form is the page'); assert.equal(phone.testIds().includes('distribution-shell'), false); } finally { await phone.close(); }
});

test('DS1: every monthly figure names its month; spend is over the campaigns’ own dates, with its bar', () => {
  const kpis = { leads: { value: 4, sources: ['connector'] }, spend_vs_budget: { value: 61000, budget_cents: 100000, sources: ['manual'] } };
  const card = (data, key) => words(markup(h(OverviewView, { data: { ...OVERVIEW, ...data }, today: '2026-12-22' })).split(`data-testid="overview-kpi-${key}"`)[1].split('</section>')[0]);
  assert.match(card({ kpis }, 'leads'), /This month · Dec 2026/);
  assert.match(card({ kpis }, 'spend_vs_budget'), /of \$1,000 budget .*Active campaigns, their own dates/);
  assert.doesNotMatch(card({ kpis }, 'spend_vs_budget'), /This month/);
  assert.doesNotMatch(card({ kpis, month: null }, 'leads'), /This month ·/, 'an unknown month is not guessed');
  const full = (budget) => markup(h(OverviewView, { data: { ...OVERVIEW, kpis: { spend_vs_budget: { value: 61000, budget_cents: budget, sources: ['manual'] } } }, today: '2026-12-22' }));
  assert.match(full(100000), /aria-valuenow="61"/);
  for (const budget of [null, 0]) assert.doesNotMatch(full(budget), /progressbar/, String(budget));
  assert.doesNotMatch(card({ kpis: { spend_vs_budget: { value: 61000, budget_cents: 0, sources: ['manual'] } } }, 'spend_vs_budget'), /Not recorded/, 'a recorded $0 budget has no bar and is not called missing');
});

test('the header keeps Reporting and a page’s extra actions in one group, apart from Ask, which has the title’s row on a phone', () => {
  const head = (more) => markup(h(DistributionTabs, { more, search: '?project_id=7' }));
  const group = (more) => head(more).match(/<div class="ds-header-more">(.*?)<\/div>/)?.[1] || '';
  assert.match(group(h('button', null, 'Publish to…')), /Reporting<\/a><button>Publish to…<\/button>$/);
  assert.match(group(null), /Reporting<\/a>$/);
  const css = readFileSync(new URL('../src/pages/cycles/distribution/distribution.css', import.meta.url), 'utf8');
  assert.match(css, /@media\(max-width:639px\)\{\.distribution-shell \.ds-header-actions>\.ds-header-more\{grid-column:1\/-1;grid-row:3\}/);
  assert.match(css, /\.distribution-frame \[data-testid=cycle-form-page\]\{padding:14px 22px 18px\}/, 'the phone form page, which has no shell, has a gutter');
  assert.match(css, /\.ds-tabs>a\{flex:none\}/, 'a tab scrolls, never shrinks under the next one');
});

test('the Beehiiv part on Revenue and traction links to the part’s own tab, not to the retired body', () => {
  const part = { state: 'ok', can_sync: true, link: { publication_name: 'Fixture', connected: true }, figures: [], posts: [] };
  assert.match(markup(h(GrowFromBeehiiv, { slug: 'revenue-and-traction', part, projectId: 7, reload() {} })), /href="\/grow\/distribution\/newsletter\?project_id=7#from-beehiiv"/);
});
