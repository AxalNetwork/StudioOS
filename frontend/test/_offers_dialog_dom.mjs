/**
 * The mounted Offers dialogs' harness (#4844, shared with #4836): a stub DOM with the attributes, focus and selectors
 * `Sheet` asks for, and the dialog contract every Offers sheet keeps (D1317, D685). No jsdom is installed, so this sits
 * on the repository's own synthetic document (`_contracts_dom.mjs`).
 */
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';

const h = React.createElement;
function matches(n, selector) {
  return selector.split(',').some((part) => {
    const sel = part.trim();
    const tag = /^[a-z]+/i.exec(sel)?.[0];
    if (tag && n.tagName !== tag.toUpperCase()) return false;
    const nots = [...sel.matchAll(/:not\(\[([\w-]+)(?:="([^"]*)")?\]\)/g)];
    const rest = sel.replace(/:not\([^)]*\)/g, '');
    const has = [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
    const attr = (name) => n.attrs?.get(name);
    for (const [, name, value] of has) {
      if (!n.attrs?.has(name) || (value !== undefined && attr(name) !== value)) return false;
    }
    for (const [, name, value] of nots) {
      if (n.attrs?.has(name) && (value === undefined || attr(name) === value)) return false;
    }
    return Boolean(tag || has.length);
  });
}

export async function mount(element) {
  const restoreDoc = installDocument();
  const keydown = [];
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const n = createElement(tag);
    n.attrs = new Map();
    n.setAttribute = function setAttribute(k, v) { this.attrs.set(k, String(v)); };
    n.getAttribute = function getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; };
    n.hasAttribute = function hasAttribute(k) { return this.attrs.has(k); };
    n.removeAttribute = function removeAttribute(k) { this.attrs.delete(k); };
    n.querySelectorAll = function querySelectorAll(sel) { return walk(this).slice(1).filter((c) => c.nodeType === 1 && matches(c, sel)); };
    n.querySelector = function querySelector(sel) { return this.querySelectorAll(sel)[0] || null; };
    n.focus = function focus() { document.activeElement = this; };
    n.contains = function contains(o) { for (let p = o; p; p = p.parentNode) if (p === this) return true; return false; };
    Object.defineProperty(n, 'children', { get() { return this.childNodes.filter((c) => c.nodeType === 1); } });
    Object.defineProperty(n, 'isConnected', { get() { let p = this; while (p.parentNode) p = p.parentNode; return p === document.body; } });
    return n;
  };
  document.body = document.createElement('body');
  document.body.style = { overflow: 'auto', paddingRight: '' };
  document.querySelectorAll = (sel) => document.body.querySelectorAll(sel);
  document.addEventListener = (type, fn) => { if (type === 'keydown') keydown.push(fn); };
  document.removeEventListener = (type, fn) => { const i = keydown.indexOf(fn); if (i >= 0) keydown.splice(i, 1); };
  const page = document.createElement('div');
  document.body.appendChild(page);
  const container = document.createElement('div');
  page.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/offers'] }, element)); });
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const nodes = () => walk(container);
  const byTestId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  const button = (label) => nodes().find((n) => n.tagName === 'BUTTON' && text(n).trim() === label);
  const labelled = (label) => {
    const l = nodes().find((n) => n.tagName === 'LABEL' && text(n).trim().startsWith(label));
    return l?.childNodes.find((n) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName));
  };
  const v = {
    page, nodes, props, byTestId, button, labelled,
    text: () => text(container),
    textOf: text,
    // Settles the stubbed API's promises and React's updates; no timer, no clock.
    async flush() { for (let i = 0; i < 2; i += 1) await act(async () => { for (let j = 0; j < 10; j += 1) await Promise.resolve(); }); },
    async press(label) {
      const b = button(label);
      if (!b) throw new Error(`Missing button: ${label}`);
      b.focus();
      await act(async () => { props(b).onClick?.({ stopPropagation() {}, preventDefault() {} }); });
    },
    async fill(label, value) {
      const c = labelled(label);
      if (!c) throw new Error(`Missing field: ${label}`);
      await act(async () => { props(c).onChange({ target: { value } }); });
    },
    value: (label) => props(labelled(label)).value,
    async key(key, extra = {}) {
      let prevented = false;
      await act(async () => { for (const fn of [...keydown]) fn({ key, defaultPrevented: false, preventDefault() { prevented = true; }, ...extra }); });
      return prevented;
    },
    async tab(dialog, shiftKey = false) {
      await act(async () => { props(dialog).onKeyDown({ key: 'Tab', shiftKey, preventDefault() {} }); });
    },
    async unmount() { await act(async () => root.unmount()); restoreDoc(); },
  };
  await v.flush();
  return v;
}

export const idsOf = (v, n) => String(v.props(n)['aria-describedby'] || '').split(' ').filter(Boolean);
export const nodeWithId = (v, id) => v.nodes().find((n) => v.props(n).id === id);
export const tabbables = (v, dialog) => dialog.querySelectorAll('button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])');

/** The dialog contract every moved editor keeps (D1317, D685). */
export async function assertDialog(v, testId, { title, firstField }) {
  const dialog = v.byTestId(testId);
  assert.ok(dialog, `${testId} is open`);
  const p = v.props(dialog);
  assert.equal(p.role, 'dialog');
  assert.equal(p['aria-modal'], 'true');
  const heading = nodeWithId(v, p['aria-labelledby']);
  assert.ok(heading?.tagName === 'H2', 'named by its own heading');
  assert.equal(v.textOf(heading).trim(), title, 'the accessible name is the visible title');
  assert.ok(document.activeElement === v.labelled(firstField), `focus moved to ${firstField}`);
  assert.equal(v.page.getAttribute('inert') === '' || v.nodes().some((n) => n !== dialog && n.hasAttribute?.('inert')), true, 'the page behind is inert');
  // Tab from the last control wraps to the first, Shift+Tab from the first to the last.
  const list = tabbables(v, dialog);
  list[list.length - 1].focus();
  await v.tab(dialog);
  assert.ok(document.activeElement === list[0], 'Tab stays inside the sheet');
  list[0].focus();
  await v.tab(dialog, true);
  assert.ok(document.activeElement === list[list.length - 1], 'Shift+Tab stays inside the sheet');
  return dialog;
}
