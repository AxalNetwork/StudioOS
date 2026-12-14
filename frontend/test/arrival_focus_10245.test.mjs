/**
 * #10245 (D10245) — focus on arrival at a public page (D8537 G1). `useArrivalFocus` (frontend/src/hooks/useFocusRequest.js)
 * puts focus on the page's main heading or first field when the path is entered — a full load mounts the page, an
 * in-app link changes the path — without scrolling, never out of a field the person is typing in, never for a change
 * of query alone, and never when the address names a section the page renders. The browser case is public_journey.spec.js (G1).
 *
 *   · typingIn and arrivalTarget, on stub elements;
 *   · the hook mounted under a MemoryRouter, moved by navigate();
 *   · SitePage, the landing page and RegisterPage are wired to it, and /register's titles are <h1>.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/arrival_focus_10245.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { arrivalTarget, namesSection, typingIn, useArrivalFocus } from '../src/hooks/useFocusRequest.js';

const h = React.createElement;
const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

/** A stub element: its tag, its attributes, and every focus() call with the options it was given. */
function el(tagName, { attrs = {}, editable = false } = {}) {
  const attributes = new Map(Object.entries(attrs));
  return {
    tagName, isContentEditable: editable, calls: [],
    hasAttribute: (k) => attributes.has(k), getAttribute: (k) => attributes.get(k) ?? null,
    setAttribute: (k, v) => attributes.set(k, String(v)),
    focus(options) { this.calls.push(options); globalThis.document.activeElement = this; },
  };
}

test('typingIn: a field (input, select, textarea, contenteditable) is typing; <body>, nothing, a link or a heading is not', () => {
  const body = el('BODY');
  const doc = (active) => ({ body, activeElement: active });
  assert.equal(typingIn(doc(null)), false);
  assert.equal(typingIn(doc(body)), false);
  assert.equal(typingIn(null), false);
  for (const tag of ['INPUT', 'SELECT', 'TEXTAREA']) assert.equal(typingIn(doc(el(tag))), true, tag);
  assert.equal(typingIn(doc(el('DIV', { editable: true }))), true, 'contenteditable');
  for (const tag of ['A', 'BUTTON', 'H1', 'DIV']) assert.equal(typingIn(doc(el(tag))), false, tag);
});

test('arrivalTarget: the <h1>, made focusable with tabindex="-1" (an existing tabindex kept); else the first field', () => {
  const asked = [];
  const root = (found) => ({ querySelector: (sel) => { asked.push(sel); return found[sel] ?? null; } });
  const h1 = el('H1');
  assert.equal(arrivalTarget(root({ h1 })), h1);
  assert.equal(h1.getAttribute('tabindex'), '-1', 'a heading without a tabindex becomes focusable, outside the Tab order');
  const kept = el('H1', { attrs: { tabindex: '0' } });
  arrivalTarget(root({ h1: kept }));
  assert.equal(kept.getAttribute('tabindex'), '0', 'a tabindex the page set is left alone');
  const input = el('INPUT');
  asked.length = 0;
  const fields = root({});
  fields.querySelector = (sel) => { asked.push(sel); return sel === 'h1' ? null : input; };
  assert.equal(arrivalTarget(fields), input, 'no heading: the first field');
  assert.match(asked[1], /input:not\(\[type="hidden"\]\)/, 'a hidden input is not a field');
  assert.equal(arrivalTarget(null), null);
  assert.equal(arrivalTarget(root({})), null);
});

test('namesSection: only a hash naming an element on the page is a section link', () => {
  const doc = { getElementById: (id) => (id === 'plans' || id === 'a b' ? {} : null) };
  assert.equal(namesSection('#plans', doc), true);
  assert.equal(namesSection('#a%20b', doc), true, 'decoded');
  assert.equal(namesSection('#add-tokens', doc), false, 'not on the page');
  assert.equal(namesSection('', doc), false);
  assert.equal(namesSection('#', doc), false);
  assert.equal(namesSection('#%E0%A4%A', { getElementById: (id) => (id === '%E0%A4%A' ? {} : null) }), true, 'a malformed escape reads raw');
  assert.equal(namesSection('#plans', null), false);
});

/** The hook on a page; `nav.go` moves the router as an in-app link would. */
async function mount(url, target, { active = null } = {}) {
  const restore = installDocument('', { focus: true });
  if (active) document.activeElement = active;
  const nav = {};
  function Page() { nav.go = useNavigate(); useArrivalFocus(() => target); return null; }
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Page))));
  return {
    go: async (to) => { await act(async () => nav.go(to)); },
    close: async () => { await act(async () => root.unmount()); restore(); },
  };
}

test('useArrivalFocus: a full load and each in-app path focus the target once, without scrolling', async () => {
  const heading = el('H1');
  const m = await mount('/pricing?for=founder', heading);
  try {
    assert.deepEqual(heading.calls, [{ preventScroll: true }], 'arrival by a full load: focused, the page not scrolled');
    await m.go('/pricing?for=investor');
    assert.equal(heading.calls.length, 1, 'a tab on the same page (query only) is not an arrival');
    document.activeElement = document.body;
    await m.go('/register?lane=founder');
    assert.deepEqual(heading.calls, [{ preventScroll: true }, { preventScroll: true }], 'arrival by an in-app link');
    document.getElementById = (id) => (id === 'plans' ? el('SECTION') : null);
    await m.go('/for-founders#plans');
    assert.equal(heading.calls.length, 2, 'a link to a section on the page keeps its own place');
    await m.go('/pricing?for=models#add-tokens');
    assert.equal(heading.calls.length, 3, 'a hash the page does not render (a visitor\'s #add-tokens) is an arrival');
  } finally { await m.close(); }
});

test('useArrivalFocus never takes focus out of a field the person is typing in', async () => {
  const heading = el('H1');
  const field = el('INPUT');
  const m = await mount('/', heading, { active: field });
  try {
    assert.deepEqual(heading.calls, [], 'typing during a load: focus stays in the field');
    await m.go('/for-founders');
    assert.deepEqual(heading.calls, [], 'typing during an in-app move: focus stays in the field');
    document.activeElement = el('A');
    await m.go('/pricing');
    assert.deepEqual(heading.calls, [{ preventScroll: true }], 'a followed link (focus on the link) is not typing');
  } finally { await m.close(); }
});

test('the public pages and /register are wired to it, and /register\'s titles are its <h1>', () => {
  const site = src('components/site/SitePage.jsx');
  assert.match(site, /useArrivalFocus\(\(\) => arrivalTarget\(mainRef\.current\)\);/);
  assert.match(site, /<main ref=\{mainRef\}/);
  const landing = src('pages/LandingPage.jsx');
  assert.match(landing, /useArrivalFocus\(\(\) => arrivalTarget\(mainRef\.current\)\);/);
  assert.match(landing, /<main ref=\{mainRef\} className="ax-home ax-in">/);
  const register = src('pages/RegisterPage.jsx');
  assert.match(register, /useArrivalFocus\(\(\) => headingRef\.current\);/);
  assert.match(register, /<h1 ref=\{headingRef\} tabIndex=\{-1\}[^>]*data-testid="register-title"/);
  assert.match(register, /titleRef=\{headingRef\}/);
  assert.doesNotMatch(register, /<h2 ref=\{headingRef\}/);
  const role = src('components/auth/RegisterRole.jsx');
  assert.match(role, /<h1 ref=\{titleRef\}[^>]*tabIndex=\{-1\} data-testid="register-role-title"/);
  // Pricing (signed out) and the Founders page render in SitePage.
  assert.match(src('pages/PricingPage.jsx'), /<SitePage title="Pricing">/);
  assert.match(src('pages/site/DoorPage.jsx'), /<SitePage title=\{meta\.title\}/);
});
