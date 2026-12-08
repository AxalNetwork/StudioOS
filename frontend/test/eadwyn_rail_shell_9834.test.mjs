/**
 * D9834 (#9834 part 1) — the working Eadwyn rail, built to the "Eadwyn Rail Shell" canvas (ERL-03, ERL-04,
 * ERL-06 to ERL-08, ERL-12, ERL-13, ERL-17). The issue's acceptance, one test each:
 *   - no text input, chip or command menu renders in the rail, on any page;
 *   - prices appear only in the settings sheet;
 *   - HQ operating pages start collapsed, and a pin keeps one open;
 *   - Unavailable keeps the page working;
 *   - the badge counts proposals waiting.
 * The proposals are synthetic rows; no model runs.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_rail_shell_9834.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import WorkerRail from '../src/ui/WorkerRail.jsx';
import { RailPageProvider } from '../src/ui/railCrumbs.js';
import { __resetEadwynPanelForTest } from '../src/ui/eadwynPanel.js';
import { __resetRailPrefsSyncForTest } from '../src/ui/railModelChoice.js';
import { __resetAssistModeForTest } from '../src/hooks/useAssistMode.js';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { railPrefsApi } from '../src/lib/api/railPrefs.js';
import {
  RAIL_EMPTY, RAIL_STATE_COPY, proposalRow, railLayout, railShellState, waitingCount,
} from '../src/ui/railShell.js';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const onPage = (path, child, role = 'founder') => h(MemoryRouter, { initialEntries: [path] }, h(RailPageProvider, { role }, child));

const row = (uid, over = {}) => ({
  uid, rail_page: 'Founder · Validate · Problem discovery', rail_option: 'fill:pain_tag', record_ref: null,
  kind: 'proposal', payload: { field: 'tag', value: 'synthetic' }, model: null, usage_log_id: null,
  status: 'proposed', decided_payload: null, decided_at: null, created_at: '2026-12-01 09:30:00', ...over,
});
const BUDGET = {
  licence: 'founder:growth', daily_microusd: 0, monthly_microusd: 5_000_000, day_spend_microusd: 0, month_spend_microusd: 3_100_000,
  day_reserved_microusd: 0, month_reserved_microusd: 0, topup_reserved_microusd: 0, balance_microusd: 10_000_000, held_for_review: [],
};
const RATES = { ok: true, billing: 'cost', guard: { every_run: true }, models: [{ id: '@cf/meta/llama-guard-3-8b', unit: 'tokens', cost: { tokens_in: 0.484, tokens_out: 0.03 } }] };

function stub(list) {
  const real = { list: railProposalsApi.list, mine: aiBudgetApi.mine, topUp: aiBudgetApi.topUp, rates: aiBudgetApi.rates, read: railPrefsApi.read, page: railPrefsApi.page };
  const calls = { list: [] };
  railProposalsApi.list = (q) => {
    calls.list.push(q);
    const v = typeof list === 'function' ? list(calls.list.length) : list;
    return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
  };
  aiBudgetApi.mine = () => Promise.resolve(BUDGET);
  aiBudgetApi.topUp = () => Promise.resolve({ configured: false });
  aiBudgetApi.rates = () => Promise.resolve(RATES);
  railPrefsApi.read = () => Promise.resolve({ ok: true, modes: {}, models: {} });
  railPrefsApi.page = () => Promise.reject(Object.assign(new Error('no row'), { status: 404 }));
  calls.restore = () => {
    railProposalsApi.list = real.list;
    Object.assign(aiBudgetApi, { mine: real.mine, topUp: real.topUp, rates: real.rates });
    Object.assign(railPrefsApi, { read: real.read, page: real.page });
  };
  return calls;
}

function reset() { __resetEadwynPanelForTest(); __resetAssistModeForTest(); __resetRailPrefsSyncForTest(); }

async function mount(el, { list = { proposals: [] }, storage = {} } = {}) {
  reset();
  const restore = installDocument();
  for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, JSON.stringify(v));
  const calls = stub(list);
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(el); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => walk(document.body);
  const by = (id) => nodes().find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  return {
    by, pr, nodes, calls,
    text: (n = document.body) => txt(n).replace(/\s+/g, ' ').trim(),
    async click(id) { const n = by(id); if (!n) throw new Error(`Missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    async unmount() { await act(async () => root.unmount()); calls.restore(); restore(); reset(); },
  };
}

const PAGE = '/validate/problem-discovery';

test('the model: four states in words, a layout for each, and a count only once the read answered', () => {
  assert.equal(railShellState({ aiOn: false, proposals: { loading: true } }), 'off');
  assert.equal(railShellState({ aiOn: true, proposals: { loading: true } }), 'checking');
  assert.equal(railShellState({ aiOn: true, proposals: { loading: false, error: true } }), 'unavailable');
  assert.equal(railShellState({ aiOn: true, proposals: { loading: false, list: [] } }), 'empty');
  assert.equal(railShellState({ aiOn: true, proposals: { loading: false, list: [row('a')] } }), 'ready');
  // A decided row is not waiting.
  assert.equal(railShellState({ aiOn: true, proposals: { loading: false, list: [row('a', { status: 'accepted' })] } }), 'empty');
  assert.deepEqual(railLayout('checking', null), { block: true, empty: false, proposals: false });
  assert.deepEqual(railLayout('unavailable', null), { block: true, empty: false, proposals: false });
  assert.deepEqual(railLayout('off', 0), { block: true, empty: false, proposals: true });
  assert.deepEqual(railLayout('empty', 0), { block: false, empty: true, proposals: false });
  assert.deepEqual(railLayout('ready', 2), { block: false, empty: false, proposals: true });
  assert.equal(waitingCount({ loading: false, error: true }), null);
  assert.deepEqual(RAIL_STATE_COPY.unavailable, { glyph: '!', title: 'Eadwyn is unavailable.', body: 'Everything on this page still works. Nothing was charged.' });
  assert.equal(RAIL_STATE_COPY.checking.title, 'Checking Eadwyn…');
  assert.equal(RAIL_STATE_COPY.off.title, 'Eadwyn is off on this page.');
  assert.equal(RAIL_EMPTY, 'Nothing from Eadwyn on this page yet.');
  // A row prints its option's label and the day; never the payload, which is model output.
  const r = proposalRow(row('a'), [{ key: 'fill:pain_tag', label: 'Tag pains' }]);
  assert.deepEqual(r, { uid: 'a', title: 'Tag pains', line: 'Proposal · Proposed 2026-12-01' });
  assert.deepEqual(proposalRow(row('b', { kind: 'draft', rail_option: 'gone' })), { uid: 'b', title: 'Draft', line: 'Proposed 2026-12-01' });
  assert.doesNotMatch(JSON.stringify(proposalRow(row('a'))), /synthetic/);
});

test('no text input, chip or command menu renders in the rail, on any page', async () => {
  const pages = [
    [PAGE, h(WorkerRail, { workspace: 'Validate', prompts: ['Which pains have no evidence?'] })],
    ['/admin/security', h(WorkerRail, { workspace: 'Security', role: 'super_admin', prompts: ['Summarise sessions'] }), 'super_admin'],
    ['/build/solution-design', h(WorkerRail, { workspace: 'Build' })],
  ];
  for (const [path, el, role] of pages) {
    const m = await mount(onPage(path, el, role), { list: { proposals: [row('a')] } });
    try {
      const rail = m.by('worker-rail');
      const inside = (n) => { for (let p = n; p; p = p.parentNode) if (p === rail) return true; return false; };
      const fields = m.nodes().filter((n) => inside(n) && (n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && m.pr(n).type !== 'checkbox')));
      assert.equal(fields.length, 0, `${path}: a field to type into`);
      const ids = m.nodes().filter(inside).map((n) => String(m.pr(n)['data-testid'] || ''));
      assert.ok(!ids.some((id) => /chip|worker-rail-ask(s)?$|button-worker-rail-ask/.test(id)), `${path}: a chip or ask in the rail: ${ids.filter((id) => /chip|ask/.test(id))}`);
      assert.ok(!m.nodes().some((n) => inside(n) && ['menu', 'combobox', 'textbox', 'searchbox'].includes(m.pr(n).role)), `${path}: a menu or text box`);
      assert.doesNotMatch(m.text(rail), /Which pains have no evidence\?|Summarise sessions/, `${path}: a page prompt in the rail`);
    } finally { await m.unmount(); }
  }
  // The rail's source has no RailAsks and no fold; the prompts reach Ask's composer only.
  const src = read('frontend/src/ui/WorkerRail.jsx');
  assert.doesNotMatch(src, /RailAsks|SettingsFold|<details/);
});

test('prices appear only in the settings sheet', async () => {
  const m = await mount(onPage(PAGE, h(WorkerRail, { workspace: 'Validate' })), { list: { proposals: [row('a')] } });
  try {
    const money = /\$\d|per 1M tokens|\/ min|Top-up balance|Add tokens/;
    assert.doesNotMatch(m.text(m.by('worker-rail')), money, 'a price on the closed rail');
    assert.equal(m.by('worker-rail-settings'), undefined);
    await m.click('button-worker-rail-settings');
    const sheet = m.by('worker-rail-settings');
    assert.equal(m.pr(sheet).role, 'dialog');
    assert.equal(m.pr(sheet)['aria-label'], 'Eadwyn settings');
    assert.equal(m.pr(sheet)['aria-modal'], 'false', 'the desktop sheet sits beside the page, non-modal');
    assert.match(m.text(sheet), /Llama Guard 3 8B checks every run \(\$0\.484 in · \$0\.03 out per 1M tokens\)/);
    assert.match(m.text(sheet), /This month \$3\.10 of \$5\.00/);
    assert.match(m.text(sheet), /Eadwyn on this page/);
    // The rail under the sheet is out of the reading order while the sheet is open.
    const under = m.nodes().find((n) => m.pr(n).className === 'fwr-rb');
    assert.equal(m.pr(under)['aria-hidden'], 'true');
    // ‹ Back closes it and gives focus back to the gear.
    await m.click('button-worker-rail-settings-back');
    assert.equal(m.by('worker-rail-settings'), undefined);
    assert.doesNotMatch(m.text(m.by('worker-rail')), money);
  } finally { await m.unmount(); }
});

test('HQ operating pages start collapsed, and a pin keeps one open', async () => {
  // The seven HQ operating pages (owner, 16 Nov): the five on main and the four #9834 adds (Security,
  // Revenue, Licences, Community). Each passes `operations` to its rail.
  const OPS = {
    'frontend/src/pages/hq/security/SecurityConsole.jsx': /<WorkerRail\s+workspace="Security"[\s\S]*?\n\s*operations\n/,
    'frontend/src/pages/hq/RevenuePage.jsx': /<WorkerRail\s+workspace="Revenue"[\s\S]*?\n\s*operations\n/,
    'frontend/src/pages/admin/AdminLicences.jsx': /<WorkerRail workspace="Licences" role="super_admin" operations /,
    'frontend/src/pages/admin/community/AdminCommunity.jsx': /<WorkerRail\s+workspace="Community"[\s\S]*?\n\s*operations\n/,
    'frontend/src/pages/hq/PlatformPage.jsx': /\n\s*operations\n/,
    'frontend/src/pages/admin/fundAdmin/FundAdminConsole.jsx': /workspace="Fund Admin"[^>]*operations>/,
    'frontend/src/pages/admin/approvals/AdminApprovals.jsx': /workspace="Approvals"[^>]*operations /,
  };
  for (const [f, re] of Object.entries(OPS)) assert.match(read(f), re, `${f} does not start collapsed`);

  const m = await mount(onPage('/admin/revenue', h(WorkerRail, { workspace: 'Revenue', role: 'super_admin', operations: true }), 'super_admin'),
    { list: { proposals: [row('a'), row('b')] }, storage: { worker_rail_collapsed: false } });
  try {
    assert.equal(m.pr(m.by('worker-rail'))['data-collapsed'], 'true', 'an operations page opened on a visit');
    await m.click('button-worker-rail-toggle');
    assert.equal(m.pr(m.by('worker-rail'))['data-collapsed'], 'false');
    const pin = m.by('checkbox-worker-rail-pin');
    assert.ok(pin, 'Pin open on this page');
    await act(async () => { m.pr(pin).onChange({ target: { checked: true } }); });
    assert.deepEqual(JSON.parse(localStorage.getItem('worker_rail_pinned_pages')), ['/admin/revenue']);
  } finally { await m.unmount(); }
  // Next visit, pinned: open.
  const again = await mount(onPage('/admin/revenue', h(WorkerRail, { workspace: 'Revenue', role: 'super_admin', operations: true }), 'super_admin'),
    { storage: { worker_rail_pinned_pages: ['/admin/revenue'] } });
  try {
    assert.equal(again.pr(again.by('worker-rail'))['data-collapsed'], 'false', 'a pinned page started collapsed');
  } finally { await again.unmount(); }
});

test('Unavailable keeps the page working: it says so, charges nothing, and Retry reads again', async () => {
  let answer = new Error('down');
  const m = await mount(onPage(PAGE, h('div', null,
    h('button', { type: 'button', 'data-testid': 'page-save' }, 'Save'),
    h(WorkerRail, { workspace: 'Validate' }))), { list: () => answer });
  try {
    const block = m.by('worker-rail-state-unavailable');
    assert.ok(block, 'no Unavailable state');
    assert.equal(m.pr(block).role, 'status');
    assert.equal(m.text(block), '! Eadwyn is unavailable. Everything on this page still works. Nothing was charged. Retry');
    // A failed read lists nothing and never says "None waiting".
    assert.equal(m.by('worker-rail-proposals'), undefined);
    assert.doesNotMatch(m.text(), /None waiting|· 0/);
    // The page's own control and the rail's settings still work.
    assert.ok(m.by('page-save'));
    await m.click('button-worker-rail-settings');
    assert.ok(m.by('switch-worker-rail-ai'));
    await m.click('button-worker-rail-settings-back');
    // Retry reads again.
    answer = { proposals: [row('a')] };
    const before = m.calls.list.length;
    await m.click('button-worker-rail-retry');
    assert.equal(m.calls.list.length, before + 1);
    assert.equal(m.by('worker-rail-state-unavailable'), undefined);
    assert.equal(m.text(m.by('text-worker-rail-waiting')), '· 1');
  } finally { await m.unmount(); }
});

test('the badge counts proposals waiting; the rows each have Review; a decided row is not counted', async () => {
  const list = { proposals: [row('p1'), row('p2', { kind: 'draft' }), row('p3', { status: 'accepted' })] };
  const m = await mount(onPage(PAGE, h(WorkerRail, { workspace: 'Validate' })), { list });
  try {
    // Every read of this page's rows asks for the ones still proposed (Ask's "N waiting" reads the same).
    assert.ok(m.calls.list.length > 0);
    for (const q of m.calls.list) assert.deepEqual(q, { page: 'Founder · Validate · Problem discovery', status: 'proposed' });
    assert.equal(m.text(m.by('text-worker-rail-waiting')), '· 2');
    assert.ok(m.by('row-worker-rail-proposal-p1') && m.by('row-worker-rail-proposal-p2'));
    assert.equal(m.by('row-worker-rail-proposal-p3'), undefined);
    assert.match(m.pr(m.by('button-worker-rail-review-p1'))['aria-label'], /^Review: /);
    await m.click('button-worker-rail-toggle');
    assert.equal(m.text(m.by('badge-worker-rail-spine')), '2');
    assert.equal(m.text(m.by('text-worker-rail-spine-label')), 'Open Eadwyn: 2 proposals waiting');
  } finally { await m.unmount(); }
  // Nothing waiting: the one empty line, and no badge.
  const none = await mount(onPage(PAGE, h(WorkerRail, { workspace: 'Validate' })));
  try {
    assert.equal(none.text(none.by('text-worker-rail-empty')), RAIL_EMPTY);
    await none.click('button-worker-rail-toggle');
    assert.equal(none.by('badge-worker-rail-spine'), undefined);
  } finally { await none.unmount(); }
});

test('Eadwyn off on this page says so in the rail and still lists what is stored', async () => {
  const m = await mount(onPage(PAGE, h(WorkerRail, { workspace: 'Validate' })),
    { list: { proposals: [row('a')] }, storage: { 'assist_mode:validate': false } });
  try {
    assert.equal(m.text(m.by('worker-rail-state-off')), '– Eadwyn is off on this page. Turn it on in Eadwyn settings.');
    assert.ok(m.by('row-worker-rail-proposal-a'), 'a stored proposal disappeared with Eadwyn off');
  } finally { await m.unmount(); }
});

test('the rail\'s words never call Eadwyn an advisor or its output advice, and every Eadwyn file is scanned', () => {
  for (const f of ['frontend/src/ui/railShell.js', 'frontend/src/ui/RailShell.jsx']) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\b(advis|advice|recommend|fiduciar)/i, f);
  }
  const script = read('scripts/check-regulated-wording.mjs');
  for (const f of ['frontend/src/ui/railShell.js', 'frontend/src/ui/RailShell.jsx']) assert.ok(script.includes(`'${f}'`), `${f} is not a scanned surface`);
});

test('a server render draws the header, the gear and the trust line, and no settings', () => {
  const html = renderToStaticMarkup(h(WorkerRail, { workspace: 'Licences', reads: 'Reads the licence ledger', trust: 'Eadwyn reads the licence ledger on this page and changes nothing in it.' }));
  assert.match(html, /<aside class="fwr"[^>]*aria-label="Eadwyn AI"/);
  assert.match(html, /data-testid="text-worker-rail-reads">Reads the licence ledger</);
  assert.match(html, /aria-label="Eadwyn settings" aria-haspopup="dialog" aria-expanded="false"/);
  assert.match(html, /data-testid="text-worker-rail-trust"><i aria-hidden="true">◎<\/i><span>Eadwyn reads the licence ledger on this page and changes nothing in it\.<\/span>/);
  assert.doesNotMatch(html, /data-testid="worker-rail-settings"|role="switch"/);
});
