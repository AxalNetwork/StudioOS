/**
 * D6702 part 2 (#6702) — the five addresses that open the partners, one partner, the catalogue, one form and the rules,
 * mounted through the real route file: the tabs, the crumb, what the address and the account pass on, and who is refused.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/formation_editor_pages_6702.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { answerFor } from './_formationEditorsFixture.mjs';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import FormationEditorPage from '../src/pages/admin/formation/FormationEditorPages.jsx';

const h = React.createElement;
const ROUTES = readFileSync('frontend/src/routes/formation.jsx', 'utf8');
/** Every editor address the route file declares, with the page it names. */
const DECLARED = [...ROUTES.matchAll(/path="([^"]+)" element=\{guard\(\['admin'\], <FormationEditorPage page="(\w+)" \/>\)\}/g)].map((m) => [m[1], m[2]]);
const PLAIN = { id: 8, uid: 'u8', email: 'plain@example.test', name: 'Sample admin', role: 'admin', is_super_admin: 0 };
const SUPER = { ...PLAIN, id: 7, uid: 'u7', is_super_admin: 1 };
const BRANCH = { ...PLAIN, branch: { code: 'fr', name: 'Sample Branch' } };
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

async function mounted(path, user = PLAIN) {
  const restore = installDocument('', { focus: true });
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const asked = [];
  globalThis.fetch = async (u) => {
    const url = String(u).split('?')[0];
    if (url.includes('/auth/me')) return response(user);
    asked.push(url.replace(/^.*\/api/, ''));
    const body = answerFor(String(u));
    return body ? response(body) : response({ error: 'not_found' }, 404);
  };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  localStorage.setItem('user', JSON.stringify(user));
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(Routes, null,
    DECLARED.map(([p, page]) => h(Route, { key: p, path: p, element: h(FormationEditorPage, { page }) })))))));
  await act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  return {
    asked, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)), all: () => text(document.body), props: (id) => props(byId(id)),
    open: () => nodes().map(props).filter((p) => p['aria-current'] === 'page' && p.href).map((p) => p.href),
    links: () => nodes().map((n) => props(n).href).filter(Boolean),
    headings: () => nodes().filter((n) => /^h1$/i.test(n.nodeName || '')).map(text),
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); localStorage.removeItem('user'); restore(); },
  };
}
const TABS = ['/admin/formation', '/admin/formation/filings', '/admin/formation/partners', '/admin/formation/catalogue', '/admin/formation/rules'];
const VISITS = [
  ['/admin/formation/partners', 'partners', 'formation-partners', '/admin/formation/partners'],
  ['/admin/formation/partners/pa', 'partner', 'formation-partner', '/admin/formation/partners'],
  ['/admin/formation/catalogue', 'catalogue', 'formation-catalogue', '/admin/formation/catalogue'],
  ['/admin/formation/catalogue/4/sg_pte', 'form', 'formation-editor', '/admin/formation/catalogue'],
  ['/admin/formation/rules', 'rules', 'formation-rules', '/admin/formation/rules'],
];

test('five addresses open to any HQ admin, each with one heading, the five tabs, its own tab open and one crumb', async () => {
  assert.deepEqual(DECLARED.map(([, page]) => page), VISITS.map(([, page]) => page));
  for (const [path, page, id, tab] of VISITS) {
    const v = await mounted(path);
    try {
      assert.ok(v.has(id), path);
      assert.equal(v.headings().length, 1, `${path}: ${v.headings()}`);
      for (const t of TABS) assert.ok(v.links().includes(t), `${path} has no tab ${t}`);
      assert.deepEqual(v.open(), [tab], path);
      const record = page === 'partner' || page === 'form';
      assert.equal(v.has('formation-shell-crumb'), !record, path);
      assert.equal(v.has('formation-crumbs'), record, path);
      assert.match(v.textOf(record ? 'formation-crumbs' : 'formation-shell-crumb'), /^Programs›Formation/, path);
    } finally { await v.close(); }
  }
});

test('the address names the partner and the form, and the version is sent as a number', async () => {
  const p = await mounted('/admin/formation/partners/pb');
  try { assert.ok(p.asked.includes('/admin/formation/partners/pb')); assert.match(p.headings()[0], /Sample Partner B/); } finally { await p.close(); }
  const f = await mounted('/admin/formation/catalogue/4/uk_ltd');
  try { assert.match(f.headings()[0], /Private limited company \(Ltd\)/); assert.ok(f.asked.includes('/admin/formation/catalogue/versions/4')); } finally { await f.close(); }
});

test('an address whose version is not a number says so and asks for no version', async () => {
  for (const version of ['draft', '0', '4.5']) {
    const v = await mounted(`/admin/formation/catalogue/${version}/uk_ltd`);
    try {
      assert.match(v.textOf('formation-no-version'), new RegExp(`No catalogue version is called “${version.replace('.', '\\.')}”`));
      assert.deepEqual(v.asked.filter((u) => u.includes('/catalogue/versions')), []);
      assert.ok(v.links().includes('/admin/formation/catalogue'));
    } finally { await v.close(); }
  }
});

test('the signed-in account decides the Super Admin controls: a plain admin reads why, a Super Admin may act', async () => {
  const plain = await mounted('/admin/formation/partners/pa', PLAIN);
  try { assert.match(plain.all(), /Super Admin only/); assert.ok(!plain.props('formation-partner-suspend').onClick); } finally { await plain.close(); }
  const sa = await mounted('/admin/formation/partners/pa', SUPER);
  try { assert.ok(sa.props('formation-partner-suspend').onClick); } finally { await sa.close(); }
  // The rules page is handed the account too: without it, Publish is refused as "Super Admin only" to everyone.
  const publish = async (user) => { const v = await mounted('/admin/formation/rules', user); try { return v.all(); } finally { await v.close(); } };
  assert.match(await publish(PLAIN), /Super Admin only/);
  assert.doesNotMatch(await publish(SUPER), /Super Admin only/);
  const readOnly = await mounted('/admin/formation/catalogue', PLAIN);
  try { assert.ok(readOnly.has('formation-catalogue-readonly')); } finally { await readOnly.close(); }
  const own = await mounted('/admin/formation/catalogue', SUPER);
  try { assert.ok(!own.has('formation-catalogue-readonly')); } finally { await own.close(); }
});

test('a branch’s admin is refused on all five and nothing is asked of the Worker', async () => {
  for (const [path] of VISITS) {
    const v = await mounted(path, BRANCH);
    try {
      assert.match(v.textOf('formation-refused'), /Formation is run from HQ/, path);
      assert.deepEqual(v.asked.filter((u) => u.includes('/admin/formation')), [], path);
    } finally { await v.close(); }
  }
});
