// D9829 part 2 (#9829, CMP20 to CMP24) — Portfolio › Archived: a member's archived companies and a founder's own
// ventures in trash, each restored through one confirm. The real page on a stubbed Worker that keeps its own state, so a
// restore, the reload after it and the counts are the page's. Every name and figure is made up.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/archived_restore_9829.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { actTurn } from './_waitUntil.mjs';
import CompaniesProjects from '../src/pages/account/companies/CompaniesProjects.jsx';
import ArchivedRail from '../src/pages/account/companies/ArchivedRail.jsx';
import { timeoutError } from '../src/lib/api.js';
import { ActiveCompanyContext } from '../src/contexts/ActiveCompanyContext.js';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import { LIFECYCLE, TAB_PATHS, companyUidFor, tabsFor } from '../src/pages/account/companies/companiesModel.js';
import {
  DISCARD_STORE, archivedCount, daysLeft, proposalLine, restoreOutcome, soonVentures, trashedVentures,
} from '../src/pages/account/companies/archivedModel.js';

const h = React.createElement;
const ok = (value) => ({ available: true, value });
const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const iso = (days) => new Date(Date.now() + days * 86_400_000).toISOString(); // clock-ok: relative
const company = (uid, name, over = {}) => ({ uid, company_name: name, my_role: 'owner', is_primary_admin: true, archived_at: null, member_count: ok(1), cycles_active: ok([]), last_opened: ok(null), counts: { projects: ok(0) }, ...over });
const venture = (id, name, left, company_id = null) => ({ id, name, company_id, deleted_at: iso(left - 30), expires_at: iso(left) });
const KNOWN = [{ id: 7, uid: 'c7', company_name: 'Harbor Ledger' }];

/** The Worker's own rules, on two founders' ventures: only the caller's are ever listed or restored. */
function world(over = {}) {
  const w = {
    companies: [company('c7', 'Harbor Ledger'), company('c8', 'Bluefern Labs', { archived_at: '2026-10-03 09:00:00' }), company('c9', 'Orbit Works', { archived_at: '2026-10-04 09:00:00', is_primary_admin: false, my_role: 'member' })],
    trash: [venture(41, 'Field Kit', 5.5, 7), venture(42, 'Tide Notes', 13.5)], theirs: [venture(90, 'Someone Else’s', 3)],
    live: [{ id: 1, name: 'Ledger app', my_seat: 'owner', company_uid: 'c7', company_name: 'Harbor Ledger', member_count: ok(1), cycles_active: ok([]) }],
    answer: null, fail: {}, seen: [], ...over,
  };
  w.handle = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase(); const path = new URL(url, 'http://x').pathname;
    w.seen.push(`${method} ${path}`);
    if (w.fail[path]) return w.fail[path]();
    if (path === '/api/account/companies') return res({ companies: w.companies });
    if (path === '/api/account/projects') return res({ projects: w.live });
    if (path === '/api/projects/trash') return res({ items: w.trash, count: w.trash.length });
    if (path === '/api/account/invitations') return res({ company: ok([]), project: ok([]) });
    if (path === '/api/company/memberships') return res(KNOWN);
    let m = /^\/api\/projects\/(\d+)\/restore$/.exec(path);
    if (m && method === 'POST') {
      if (w.answer) { const a = w.answer; w.answer = null; return a(); }
      const v = w.trash.find((x) => x.id === Number(m[1]));
      if (!v) return res({ ok: true, already_restored: true });
      w.trash = w.trash.filter((x) => x !== v);
      w.live = [...w.live, { id: v.id, name: v.name, my_seat: 'owner', company_uid: null, member_count: ok(1), cycles_active: ok([]) }];
      return res({ ok: true });
    }
    m = /^\/api\/company\/(\w+)\/restore$/.exec(path);
    if (m && method === 'POST') { w.companies = w.companies.map((c) => (c.uid === m[1] ? { ...c, archived_at: null } : c)); return res({ ok: true }); }
    return res({});
  };
  return w;
}
const refusal = (code, message, status = 409) => () => res({ code, message, detail: message, error: code }, status);

function Where() { const l = useLocation(); return h('i', { 'data-testid': 'where', 'data-path': l.pathname }); }
async function mount(w, { role = 'founder', url = TAB_PATHS.archived, stored = {}, licences } = {}) {
  const restore = installDocument('', { focus: true });
  localStorage.setItem('user', JSON.stringify({ id: 2, role, name: 'Sam Example', ...(licences ? { licences } : {}) }));
  for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, v);
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  globalThis.fetch = async (u, init) => w.handle(String(u), init);
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  const rail = [];
  const onRail = (r) => rail.push(r); // one identity, as SettingsPage's setState is
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  document.getElementById = (id) => walk(document.body).find((n) => props(n)?.id === id) || null;
  // The one `closest` the page asks for, read from the props React set.
  const make = document.createElement;
  document.createElement = (tag) => { const n = make.call(document, tag); n.closest = () => { let x = n; while (x && props(x)?.role !== 'dialog') x = x.parentNode; return x; }; return n; };
  const settle = async () => { for (let i = 0; i < 8; i += 1) await actTurn(); };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null,
    h(ActiveCompanyContext.Provider, { value: { company: { id: 7, uid: 'c7' }, setCompany() {}, companies: KNOWN, setCompanies() {} } },
      h(Where), h(Link, { to: TAB_PATHS.companies, 'data-testid': 'go-companies' }, 'go'), h(Link, { to: '/account/following', 'data-testid': 'go-following' }, 'go'),
      h(Routes, null, h(Route, { path: '/account/portfolio/:tab?', element: h(CompaniesProjects, { role, onRail }) }), h(Route, { path: '*', element: null })))))));
  await settle();
  const byId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  return {
    rail, has: (id) => Boolean(byId(id)), of: (id) => { const n = byId(id); assert.ok(n, `no ${id}`); return text(n); },
    prop: (id, k) => props(byId(id))?.[k], page: () => text(document.body), focused: () => props(document.activeElement)?.id, focusedRole: () => props(document.activeElement)?.role,
    fire: async (id, name, arg) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props(n)[name](arg); }); await settle(); },
    click(id) { return this.fire(id, 'onClick'); },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

test('the address, the tab for every profile, and the words that used to say it was not built', () => {
  assert.equal(TAB_PATHS.archived, '/account/portfolio/archived');
  assert.equal(companyUidFor('/account/portfolio/archived'), null, 'never read as a company');
  for (const p of ['founder', 'partner', 'investor', 'advisor', 'explorer', 'admin', 'hq']) assert.equal(tabsFor(p).at(-1), 'archived', p);
  assert.deepEqual(LIFECYCLE.trash('Field Kit', '5 Dec 2026').body, ['It is hidden at once and deleted for good after 30 days.', 'You can restore it from Archived until 5 Dec 2026.']);
  assert.match(LIFECYCLE.archive('Bluefern Labs').body.at(-1), /^Any member can see it under Archived; the primary admin can restore it\.$/);
});

test('both groups, who may restore a company, and the days-left warning in words', async () => {
  const w = world(); const p = await mount(w);
  try {
    assert.equal(p.of('archived-companies-count'), '2');
    assert.ok(p.has('archived-company-restore-c8'));
    assert.equal(p.has('archived-company-restore-c9'), false);
    assert.match(p.of('archived-company-c9'), /The primary admin can restore it\./);
    assert.equal(p.has('archived-company-c7'), false, 'an active company is not here');
    assert.equal(p.of('archived-ventures-count'), '2');
    assert.match(p.of('archived-venture-41'), /Under Harbor Ledger.*Moved to trash .* · deleted for good on /);
    assert.match(p.of('archived-venture-42'), /On its own/);
    assert.equal(p.of('archived-left-41'), '▲ 6 days left');
    assert.equal(p.of('archived-left-42'), '14 days left');
    assert.match(p.of('companies-tab-archived'), /Archived4/);
    assert.doesNotMatch(p.page(), /Someone Else/, 'another founder’s venture never appears');
  } finally { await p.close(); }
});

test('a venture restore asks once, moves both counts, offers Open it, and focuses its group', async () => {
  const w = world(); const p = await mount(w);
  try {
    await p.click('archived-venture-restore-41');
    assert.match(p.of('restore-venture-dialog'), /Restore Field Kit\?.*It comes back under Harbor Ledger, with its team, work, files and data room\./);
    assert.equal(w.seen.some((x) => x.startsWith('POST')), false, 'nothing is written before Restore is pressed');
    await p.click('restore-venture-confirm');
    assert.deepEqual(w.seen.filter((x) => x.startsWith('POST')), ['POST /api/projects/41/restore']);
    assert.equal(p.has('restore-venture-dialog'), false);
    assert.equal(p.has('archived-venture-41'), false);
    assert.match(p.of('companies-tab-archived'), /Archived3/);
    assert.match(p.of('companies-tab-projects'), /Projects2/);
    assert.match(p.of('companies-done'), /Field Kit is back in Projects\. Open it/);
    assert.equal(p.prop('companies-done-link', 'to') ?? p.prop('companies-done-link', 'href'), '/account/portfolio/projects/41');
    assert.equal(p.focused(), 'archived-ventures');
  } finally { await p.close(); }
});

test('a company restore keeps its own confirm, and the company leaves the list', async () => {
  const w = world(); const p = await mount(w);
  try {
    await p.click('archived-company-restore-c8');
    assert.match(p.of('restore-dialog'), /It comes back to the switcher for every member/);
    await p.click('restore-dialog-confirm');
    assert.equal(p.has('archived-company-c8'), false);
    assert.match(p.of('companies-done'), /Bluefern Labs is back in your switcher\. Open it/);
  } finally { await p.close(); }
});

test('each refusal says its own thing in the dialog, and only what is gone leaves the list', async () => {
  const cases = [
    ['restore_plan_full', /was not restored\. Your plan has no room for another venture, and you have 1\. Move one to trash or upgrade/, 'full', 0],
    ['restore_expired', /Field Kit passed its 30 days on .*It cannot be restored\./, 'gone', 1],
    ['project_not_found', /no longer in your trash/, 'gone', 1],
    ['restore_unavailable', /Refresh the list and try again\./, 'refused', 0],
  ];
  for (const [code, words, , rereads] of cases) {
    const w = world({ answer: refusal(code, 'The venture could not be restored. Refresh the list and try again.', code === 'project_not_found' ? 404 : 409) });
    const p = await mount(w);
    try {
      await p.click('archived-venture-restore-41');
      await p.click('restore-venture-confirm');
      assert.match(p.of('restore-venture-answer'), words, code);
      assert.equal(p.prop('restore-venture-answer', 'role'), 'alert');
      assert.equal(p.has('restore-venture-confirm'), false, `${code}: no second Restore`);
      assert.equal(p.has('restore-venture-plans'), code === 'restore_plan_full');
      const reads = w.seen.filter((x) => x === 'GET /api/projects/trash').length;
      await p.click('restore-venture-cancel');
      assert.equal(w.seen.filter((x) => x === 'GET /api/projects/trash').length - reads, rereads, code);
      assert.equal(p.has('companies-done'), false, `${code}: nothing is said to be restored`);
    } finally { await p.close(); }
  }
});

test('already restored is not an error, and an answer that never came is safe to try again', async () => {
  const w = world({ answer: () => res({ ok: true, already_restored: true }) }); const p = await mount(w);
  try {
    await p.click('archived-venture-restore-41');
    await p.click('restore-venture-confirm');
    assert.match(p.of('restore-venture-answer'), /already restored, maybe in another tab/);
    assert.equal(p.prop('restore-venture-answer', 'role'), 'status');
  } finally { await p.close(); }
  // The restore lands and its answer is lost: the page must not say nothing was restored.
  const lost = world(); const q = await mount(lost);
  try {
    lost.answer = () => { lost.trash = lost.trash.filter((v) => v.id !== 41); throw new TypeError('Failed to fetch'); };
    await q.click('archived-venture-restore-41');
    await q.click('restore-venture-confirm');
    assert.match(q.of('restore-venture-answer'), /may or may not be restored\. Trying again is safe\./);
    assert.equal(q.of('restore-venture-confirm'), 'Try again');
    await q.click('restore-venture-confirm');
    assert.match(q.of('restore-venture-answer'), /already restored/);
    await q.click('restore-venture-cancel');
    assert.equal(q.has('archived-venture-41'), false);
  } finally { await q.close(); }
});

test('one failed read never empties the other group, and a waiting one never says 0', async () => {
  const w = world({ fail: { '/api/projects/trash': () => res({ code: 'x' }, 503) } }); const p = await mount(w);
  try {
    assert.ok(p.has('archived-company-c8'));
    assert.match(p.of('archived-ventures'), /could not be read/);
    assert.equal(p.has('archived-ventures-count'), false);
    assert.equal(p.prop('archived-ventures', 'aria-busy'), undefined);
    assert.match(p.of('companies-tab-archived'), /—/);
  } finally { await p.close(); }
  const slow = world({ fail: { '/api/projects/trash': () => new Promise(() => {}) } }); const q = await mount(slow);
  try {
    assert.ok(q.has('archived-company-c8'));
    assert.ok(q.has('archived-ventures-loading'));
    assert.equal(q.prop('archived-ventures', 'aria-busy'), true);
    assert.equal(q.has('archived-ventures-count'), false);
  } finally { await q.close(); }
  const noCompanies = world({ fail: { '/api/account/companies': () => res({ code: 'companies_unreadable' }, 503) } }); const r = await mount(noCompanies);
  try {
    assert.match(r.of('archived-companies'), /could not be read/);
    assert.ok(r.has('archived-venture-41'));
  } finally { await r.close(); }
});

test('nothing archived, a founder with no founder record, and a profile with no trash of its own', async () => {
  const p = await mount(world({ companies: [company('c7', 'Harbor Ledger')], trash: [] }));
  try { assert.match(p.of('archived-none'), /Nothing archived\..*Back to Projects/); } finally { await p.close(); }
  const q = await mount(world({ fail: { '/api/projects/trash': refusal('project_trash_founder_required', 'Only a founder.', 403) } }));
  try { assert.match(q.of('archived-ventures'), /No ventures in trash\./); assert.equal(q.of('archived-ventures-count'), '0'); } finally { await q.close(); }
  const w = world(); const r = await mount(w, { role: 'investor' });
  try {
    assert.ok(r.has('archived-company-c8'));
    assert.equal(r.has('archived-ventures'), false);
    assert.equal(w.seen.includes('GET /api/projects/trash'), false, 'the trash is not even asked for');
  } finally { await r.close(); }
});

test('the proposal: Accept opens the confirm and restores nothing, Edit narrows it, Discard hides it for the day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
  const w = world({ trash: [venture(41, 'Field Kit', 5.5, 7), venture(42, 'Tide Notes', 13.5), venture(43, 'Salt Map', 2.5), venture(44, 'Old Reef', -0.5)] }); const p = await mount(w);
  try {
    assert.match(p.of('archived-proposal'), /2 ventures are deleted for good within 7 days, Salt Map first, in 3 days/);
    assert.equal(p.rail.at(-1).proposal, proposalLine([{ name: 'Salt Map', left: 3 }, {}]));
    await p.click('archived-proposal-accept');
    assert.match(p.of('restore-venture-dialog'), /Restore Salt Map\?/);
    assert.equal(w.seen.some((x) => x.startsWith('POST')), false);
    await p.click('restore-venture-confirm');
    assert.match(p.of('restore-venture-dialog'), /Restore Field Kit\?/, 'the next one, its own confirm');
    await p.click('restore-venture-cancel');
    assert.deepEqual(w.seen.filter((x) => x.startsWith('POST')), ['POST /api/projects/43/restore']);
    await p.click('archived-proposal-edit');
    await p.fire('archived-proposal-pick-41', 'onChange', {});
    assert.equal(p.prop('archived-proposal-review', 'disabled'), true);
    await p.click('archived-proposal-back');
    await p.click('archived-proposal-discard');
    assert.equal(p.has('archived-proposal'), false);
    assert.equal(p.rail.at(-1).proposal, null);
    assert.equal(localStorage.getItem(DISCARD_STORE), '2026-12-23');
  } finally { await p.close(); }
  const q = await mount(world(), { stored: { [DISCARD_STORE]: '2020-1-1' } });
  try { assert.ok(q.has('archived-proposal'), 'another day’s Discard no longer hides it'); } finally { await q.close(); }
});

test('the rules on their own: days, order, counts and answers', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  assert.deepEqual(['2026-12-05T09:00:00Z', '2026-11-29T18:00:00Z', '2026-11-29T12:00:00Z', null, 'x'].map((d) => daysLeft(d, now)), [6, 1, 0, null, null]);
  const rows = trashedVentures({ items: [{ id: 1, name: 'A', company_id: 3, deleted_at: null, expires_at: null }, { id: 2, name: ' ', company_id: null, deleted_at: '2026-10-01', expires_at: '2026-10-31T00:00:00Z' }] }, { now });
  assert.deepEqual(rows.map((r) => [r.name, r.place, r.leftLine, r.soon]), [['A', 'Under a company', null, false], ['Not recorded', 'On its own', 'Past its 30 days', true]]);
  assert.deepEqual(soonVentures(rows), [], 'one past its day cannot be restored, so it is not proposed');
  assert.equal(proposalLine([]), null);
  assert.equal(proposalLine([{ name: 'A', left: 1 }]), 'A is deleted for good in less than a day. Restore it?');
  const ready = { status: 'ready', data: { companies: [] } };
  assert.deepEqual(archivedCount(ready, { status: 'loading', data: null }, true), { kind: 'load' });
  assert.deepEqual(archivedCount(ready, { status: 'loading', data: null }, false), { kind: 'num', value: '0' });
  assert.match(restoreOutcome({ name: 'A' }, { error: { code: 'restore_plan_full' } }).line, /another venture\. Move/, 'no count when the projects read failed');
});

test('the rail names its reads, sends Review to the proposal, and collapses with its count', async () => {
  const restore = installDocument('', { focus: true });
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byId = (id) => walk(box).find((n) => props(n)?.['data-testid'] === id);
  const said = () => walk(box).map((n) => (n.childNodes?.length ? '' : n.textContent || '')).join('');
  let focused = 0;
  document.getElementById = (id) => (id === 'archived-proposal' ? { focus: () => { focused += 1; } } : null);
  try {
    await act(async () => root.render(h(ArchivedRail, { proposal: 'A is deleted for good in 3 days. Restore it?' })));
    assert.match(said(), /Reads the dates on your archived companies.*Proposals waiting · 1.*restores nothing/);
    await act(async () => props(byId('archived-rail-review')).onClick());
    assert.equal(focused, 1);
    await act(async () => props(byId('archived-rail-toggle')).onClick());
    assert.ok(byId('badge-worker-rail-spine'));
    assert.equal(byId('archived-rail-review'), undefined);
    await act(async () => props(byId('archived-rail-toggle')).onClick());
    await act(async () => root.render(h(ArchivedRail, { proposal: null })));
    assert.match(said(), /Nothing from Eadwyn on this page yet\./);
  } finally { await act(async () => root.unmount()); restore(); }
});

test('a restore the client gave up waiting for is unknown, never "not restored"', async () => {
  const slow = timeoutError('/projects/41/restore', 30_000, 'POST');
  const out = restoreOutcome({ name: 'Field Kit' }, { error: slow });
  assert.equal(out.outcome, 'unknown');
  assert.doesNotMatch(out.line, /was not restored/);
});

test('after a refusal, focus is on the dialog', async () => {
  const w = world({ answer: refusal('restore_plan_full', 'Full.') }); const p = await mount(w);
  try {
    await p.click('archived-venture-restore-41');
    await p.click('restore-venture-confirm');
    assert.ok(p.has('restore-venture-answer'));
    assert.equal(p.focusedRole(), 'dialog');
  } finally { await p.close(); }
});

test('leaving the tab, or the whole page, takes the rail away', async () => {
  for (const [link, path] of [['go-companies', TAB_PATHS.companies], ['go-following', '/account/following']]) {
    const p = await mount(world());
    try {
      assert.ok(p.rail.at(-1).proposal);
      await p.fire(link, 'onClick', { button: 0, preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false });
      assert.equal(p.prop('where', 'data-path'), path);
      assert.equal(p.rail.at(-1), null, path);
    } finally { await p.close(); }
  }
});

test('a partner who also holds the founder licence sees their own ventures in trash; one who does not is never asked', async () => {
  const w = world(); const p = await mount(w, { role: 'partner', licences: ['partner', 'founder'] });
  try { assert.ok(p.has('archived-venture-restore-41')); assert.match(p.of('companies-tab-archived'), /Archived4/); } finally { await p.close(); }
  const v = world(); const q = await mount(v, { role: 'partner', licences: ['partner'] });
  try { assert.equal(q.has('archived-ventures'), false); assert.equal(v.seen.includes('GET /api/projects/trash'), false); } finally { await q.close(); }
});

test('a company already back is taken off the list, and a restore with no clear answer reads the lists again on close', async () => {
  const path = '/api/company/c8/restore';
  const back = (w) => { w.companies = w.companies.map((c) => (c.uid === 'c8' ? { ...c, archived_at: null } : c)); };
  const w = world(); const p = await mount(w);
  try {
    w.fail[path] = () => { back(w); return refusal('not_archived', 'This company is not archived')(); };
    await p.click('archived-company-restore-c8');
    await p.click('restore-dialog-confirm');
    assert.equal(p.has('restore-dialog'), false);
    assert.equal(p.has('archived-company-c8'), false);
  } finally { await p.close(); }
  const lost = world(); const q = await mount(lost);
  try {
    lost.fail[path] = () => { back(lost); throw new TypeError('Failed to fetch'); };
    await q.click('archived-company-restore-c8');
    await q.click('restore-dialog-confirm');
    assert.ok(q.has('restore-dialog-refusal'));
    await q.click('restore-dialog-cancel');
    assert.equal(q.has('archived-company-c8'), false);
  } finally { await q.close(); }
});

test('no two blocks of the tab share a React key', async () => {
  const said = []; const was = console.error; console.error = (...a) => said.push(a.map(String).join(' '));
  try {
    const p = await mount(world());
    try { await p.click('archived-proposal-accept'); assert.ok(p.has('restore-venture-dialog')); } finally { await p.close(); }
  } finally { console.error = was; }
  assert.deepEqual(said.filter((m) => /same key/.test(m)), []);
});
