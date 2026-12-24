/**
 * D7005 (#7005): the public header, phone menu and footer, to boards HP-03 and HP-06.
 *
 * Rendered, not read as source: the bar's links in order with one sign-in for everyone, no release beside the logo,
 * the open phone menu's full list, the skip link's move, and the footer's four columns, words and release tag.
 * The one-line fit at each phone width is measured in a browser by `tests/visual/public_header_fit_7005.spec.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import { api } from '../src/lib/api.js';
import PublicNav, { skipToMain } from '../src/components/PublicNav.jsx';
import PublicFooter from '../src/components/PublicFooter.jsx';
import { OWNERSHIP_NOTICE } from '../src/lib/legalNotice.js';
import { builtRelease, releaseBadge } from '../src/lib/release.js';

const h = React.createElement;
const html = (el, at = '/') => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [at] }, el));
const strip = (s) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').trim();
const anchors = (s) => [...s.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [strip(m[2]), m[1]]);

test('the bar lists the doors, Network and Pricing, then one Sign in for everyone and Create account', () => {
  const nav = html(h(PublicNav));
  assert.deepEqual(anchors(nav), [
    ['Skip to main content', '#main'], ['Axal VC', '/'],
    ['Founders', '/for-founders'], ['Investors', '/for-investors'], ['Operating Partners', '/for-service-partners'], ['Advisors', '/for-advisors'],
    ['Pricing', '/pricing'], ['Sign in', '/login'], ['Create account →', '/register'],
  ]);
  assert.match(nav, /Advisors<\/a>[\s\S]*Network[\s\S]*Pricing<\/a>/, 'Pricing follows Network');
  assert.doesNotMatch(nav, /LP login|release-badge/);
  assert.match(nav, /aria-label="Axal VC home"/);
});

test('the current page is marked in the bar, Pricing included', () => {
  const nav = html(h(PublicNav), '/pricing');
  assert.match(nav, /<a [^>]*aria-current="page"[^>]*href="\/pricing"/);
  assert.equal([...nav.matchAll(/aria-current="page"/g)].length, 1);
});

async function openMenu(at, member = null) {
  const restore = installDocument('', { focus: true });
  const getMe = api.getMe;
  if (member) { localStorage.setItem('user', JSON.stringify(member)); api.getMe = async () => member; }
  document.addEventListener = () => {}; document.removeEventListener = () => {};
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [at] }, member ? h(AuthProvider, null, h(PublicNav)) : h(PublicNav))));
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const burger = () => walk(box).find((n) => props(n).className === 'ax-burger');
  await act(async () => props(burger()).onClick());
  const menu = walk(box).find((n) => props(n).id === 'ax-menu');
  return {
    menu, burger: props(burger()), menuProps: props(menu),
    rows: walk(menu).filter((n) => n.tagName === 'A').map((n) => ({ text: text(n), to: props(n).href, current: props(n)['aria-current'] })),
    async close() { await act(async () => root.unmount()); restore(); api.getMe = getMe; },
  };
}

test('the open phone menu holds the full list of HP-03, and marks the current page in words', async () => {
  const w = await openMenu('/for-founders');
  try {
    assert.deepEqual(w.rows.map((r) => [r.text, r.to]), [
      ['FoundersCurrent page', '/for-founders'], ['Investors', '/for-investors'], ['Operating Partners', '/for-service-partners'], ['Advisors', '/for-advisors'],
      ['Overview', '/resources'], ['Articles', '/articles'], ['Directory', '/directory'], ['Programs & Events', '/events'], ['Communities & Circles', '/circles'], ['Jobs', '/jobs'],
      ['Pricing', '/pricing'], ['Spin-Out Lab', '/spinout-lab'], ['Platform', '/platform'], ['About', '/about'], ['Contact', '/contact'],
      ['Sign in', '/login'], ['Already an LP? LP sign in', '/lp-portal'],
    ]);
    assert.deepEqual(w.rows.filter((r) => r.current).map((r) => r.to), ['/for-founders']);
    assert.equal(w.menuProps['aria-label'], 'Menu');
    assert.equal(w.burger['aria-controls'], 'ax-menu', 'the button names the menu it opened');
  } finally { await w.close(); }
});

test('a member\'s phone menu offers no /login, which would sign them out, and names the LP workspace', async () => {
  const w = await openMenu('/', { id: 9102, email: 'member@example.test', role: 'founder', full_name: 'Synthetic Member' });
  try {
    assert.ok(!w.rows.some((r) => r.to === '/login'));
    assert.deepEqual(w.rows.at(-1), { text: 'LP & Investor workspace', to: '/lp-portal', current: undefined });
  } finally { await w.close(); }
});

test('the skip link moves focus to the page\'s <main>, and stays a plain link where there is none', () => {
  const calls = [];
  const attrs = {};
  const main = {
    hasAttribute: (k) => k in attrs, setAttribute: (k, v) => { attrs[k] = v; },
    focus: (o) => calls.push(['focus', o.preventScroll]), scrollIntoView: () => calls.push(['scroll']),
  };
  const event = { preventDefault: () => calls.push(['prevent']) };
  skipToMain(event, { querySelector: (s) => (s === 'main' ? main : null) });
  assert.deepEqual(calls, [['prevent'], ['focus', true], ['scroll']]);
  assert.equal(attrs.tabindex, '-1', '<main> can hold focus without joining the Tab order');
  calls.length = 0; attrs.tabindex = '0';
  skipToMain(event, { querySelector: () => main });
  assert.equal(attrs.tabindex, '0', 'a page\'s own tabindex is kept');
  calls.length = 0;
  skipToMain(event, { querySelector: () => null });
  assert.deepEqual(calls, []);
});

test('the footer draws HP-06: the tagline, four columns, the release beside the legal line, both legal texts word for word', () => {
  const foot = html(h(PublicFooter));
  assert.match(foot, /Axal VC is a venture firm\. It built StudioOS, where founders turn customer interviews into a pitch and keep the quotes behind it\./);
  assert.doesNotMatch(foot, /build the rails/);
  const columns = [...foot.matchAll(/<nav aria-label="([^"]*)">([\s\S]*?)<\/nav>/g)].map((m) => [m[1], anchors(m[2]).map(([t]) => t)]);
  assert.deepEqual(columns, [
    ['For', ['Founders', 'Investors', 'Operating Partners', 'Advisors']],
    ['Network', ['Overview', 'Articles', 'Directory', 'Programs & Events', 'Communities & Circles', 'Jobs']],
    ['Product', ['Platform', 'Pricing', 'Spin-Out Lab', 'Intelligence', 'Methodology', 'Request a walkthrough']],
    ['Firm', ['About', 'Team', 'Contact', 'Territory operators', 'Influencers', 'Newsletter', 'Help']],
  ]);
  const own = foot.match(/class="ax-foot-own">([\s\S]*?)<\/div>/)[1];
  assert.ok(strip(own).startsWith(OWNERSHIP_NOTICE));
  assert.match(own, new RegExp(`data-testid="release-tag"[^>]*>${releaseBadge(builtRelease()).label}<`));
  assert.ok(strip(foot).endsWith('Disclosure: Investment in startups involves a high degree of risk and may result in the loss of your entire investment. Nothing on this site is an offer to sell securities — see Risk Disclosures.'));
});
