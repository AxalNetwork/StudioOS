/**
 * D9177 (#9177) — public pages read in a member's stored dark theme: each one forces the light theme
 * while it is open (`useForcedLightTheme`, as SitePage and Login do) and gives the theme back on leaving.
 *
 * Part 1 (#9437) covered /demo. Part 2, after #8850 merged, adds /status, /esign/:token and
 * /changelog. Each page fetches on mount; `fetch` never settles here, so each renders its loading state.
 * The four routes join the shared real-CI dark axe pass only after #9156 (which owns it) merges.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/public_forced_light_9177.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import DemoPage from '../src/pages/DemoPage.jsx';
import StatusPage from '../src/pages/StatusPage.jsx';
import ESignPage from '../src/pages/ESignPage.jsx';
import ChangelogPage from '../src/pages/ChangelogPage.jsx';

const PAGES = [
  ['/demo', DemoPage, 'frontend/src/components/site/SitePage.jsx'], // D7010: /demo renders inside SitePage
  ['/status', StatusPage, 'frontend/src/pages/StatusPage.jsx'],
  ['/esign/tok_synthetic', ESignPage, 'frontend/src/pages/ESignPage.jsx'],
  ['/changelog', ChangelogPage, 'frontend/src/pages/ChangelogPage.jsx'],
];

/** `_contracts_dom.mjs`'s document, with <html> classes and data attributes, and a <head> for page meta. */
async function mountDark(Page, url) {
  const restore = installDocument();
  const classes = new Set(['dark']);
  const html = document.documentElement;
  html.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) };
  html.dataset = { theme: 'dark' };
  const make = document.createElement.bind(document);
  document.createElement = (tag) => { const n = make(tag); n.remove = function remove() { this.parentNode?.removeChild(this); }; return n; };
  document.head = document.createElement('head');
  document.head.querySelector = () => null;
  document.head.querySelectorAll = () => [];
  document.querySelector = () => null;
  document.querySelectorAll = () => [];
  localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: 'dark' }));
  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {}); // a read that never settles: the page stays loading
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(MemoryRouter, { initialEntries: [url] }, React.createElement(Page))); });
  return { classes, html, async unmount() { await act(async () => root.unmount()); globalThis.fetch = savedFetch; restore(); } };
}

for (const [url, Page, file] of PAGES) {
  test(`${url} forces the light theme over a stored dark one, and gives it back on leaving`, async () => {
    // Mutation checked: the useForcedLightTheme() call removed from each of the four pages → `dark` stays on <html>.
    const m = await mountDark(Page, url);
    try {
      assert.equal(m.classes.has('dark'), false, 'no .dark while the page is open');
      assert.equal(m.html.dataset.theme, 'light');
      assert.equal(m.html.dataset.axalForcedTheme, 'light');
    } finally {
      const { classes, html } = m;
      await m.unmount();
      assert.equal(classes.has('dark'), true, 'the reader’s dark theme is back after leaving');
      assert.equal(html.dataset.theme, 'dark');
    }
    assert.match(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), /useForcedLightTheme\(\);/);
  });
}
