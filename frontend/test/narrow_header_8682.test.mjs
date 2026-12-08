/**
 * #8682 (D8682): the narrow header's words and rows, for six roles, without a
 * browser. The browser half (fit at 320, 360 and 390, 44px targets, open and
 * dismiss, focus return) is `frontend/tests/e2e/narrow_header_8682.spec.js`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/narrow_header_8682.test.mjs
 *
 * Every account here is invented, with `.invalid` addresses.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ActiveCompanyContext } from '../src/contexts/ActiveCompanyContext.js';
import { HeaderForWidth, loadNarrowHeader } from '../src/ui/phone/PhoneHeader.jsx';
import { NarrowHeader } from '../src/ui/phone/NarrowHeader.jsx';
import { initialsOf } from '../src/ui/phone/AccountSheet.jsx';
import { waitUntil } from './_waitUntil.mjs';
import { mountContracts } from './_contracts_dom.mjs';
import { useDrawerDialog } from '../src/ui/phone/useDrawerDialog.js';
import {
  accountLabel, accountMenuRows, bellLabel, contextLine, releaseFooter, releaseWord, roleLine, shortcutsFor, shortcutsLabel,
} from '../src/ui/phone/narrowHeaderModel.js';

const h = React.createElement;
const render = (el) => renderToStaticMarkup(h(MemoryRouter, null, h(ActiveCompanyContext.Provider, { value: { company: null } }, el)));
const LONG = 'Synthetic Avery Chen-Abernathy Valdés-Okonkwo';
const users = {
  super_admin: { id: 1, name: LONG, email: 'sa@example.invalid', role: 'admin', is_super_admin: 1 },
  admin: { id: 2, name: 'Synthetic Admin', email: 'ad@example.invalid', role: 'admin' },
  founder: { id: 3, name: 'Synthetic Founder', email: 'fo@example.invalid', role: 'founder' },
  investor: { id: 4, name: 'Synthetic Investor', email: 'iv@example.invalid', role: 'investor' },
  advisor: { id: 5, name: 'Dr. Synthetic Advisor', email: 'av@example.invalid', role: 'advisor' },
  partner: { id: 6, name: 'Synthetic Partner', email: 'op@example.invalid', role: 'partner' },
};
const labels = (u, path) => accountMenuRows(u, path).map((r) => r.label);

test('the account rows are main\'s, by held licence, for each of the six roles (AMN51)', () => {
  const staff = ['Account', 'Usage', 'Connectors', 'Trust Center', 'Portfolio', 'Billing', 'Perks', 'Calendar', 'Events', 'Learning', 'Help Center', 'Pricing'];
  assert.deepEqual(labels(users.super_admin), staff);
  assert.deepEqual(labels(users.admin), staff);
  assert.deepEqual(labels(users.founder), ['Your profile', 'Account', 'Usage', 'Connectors', 'Trust Center', 'Portfolio', 'Licences', 'Billing', 'Perks', 'Calendar', 'Events', 'Learning', 'Help Center', 'Pricing']);
  assert.deepEqual(labels(users.investor), ['Account', 'Usage', 'Connectors', 'Trust Center', 'Companies', 'Portfolio', 'Licences', 'Billing', 'Calendar', 'Events', 'Learning', 'Help Center', 'Pricing']);
  assert.deepEqual(labels(users.advisor), ['Account', 'Usage', 'Connectors', 'Trust Center', 'Portfolio', 'Licences', 'Billing', 'Calendar', 'Events', 'Learning', 'Help Center', 'Pricing']);
  assert.deepEqual(labels(users.partner), ['Account', 'Usage', 'Connectors', 'Trust Center', 'Portfolio', 'Licences', 'Billing', 'Perks', 'Calendar', 'Events', 'Learning', 'Help Center', 'Pricing']);
  // Held licences, not the primary role alone (D4473).
  assert.ok(labels({ ...users.advisor, licences: ['advisor', 'investor'] }).includes('Companies'));
});

test('the account rows match App.jsx\'s UserDropdown, so the two menus never drift', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const start = app.indexOf('function UserDropdown(');
  const body = app.slice(start, app.indexOf('\nfunction ', start + 10));
  for (const r of accountMenuRows(users.founder)) assert.ok(body.includes(`to="${r.to}"`), `UserDropdown has ${r.to}`);
  for (const r of accountMenuRows(users.investor)) assert.ok(body.includes(`to="${r.to}"`), `UserDropdown has ${r.to}`);
});

test('Calendar and Events are Current on their own addresses only', () => {
  const current = (path) => accountMenuRows(users.investor, path).filter((r) => r.current).map((r) => r.label);
  assert.deepEqual(current('/calendar/week'), ['Calendar']);
  assert.deepEqual(current('/my/events'), ['Events']);
  assert.deepEqual(current('/account'), []);
});

test('initials and the account label: name, email only, long name, acting as, loading (AMN60, AMN80)', () => {
  assert.equal(initialsOf(users.advisor), 'DS');
  assert.equal(initialsOf({ email: 'lena@example.invalid' }), 'L');
  assert.equal(initialsOf(users.super_admin), 'SA');
  assert.equal(accountLabel(users.super_admin), `Account menu, ${LONG}`);
  assert.equal(accountLabel({ email: 'lena@example.invalid' }), 'Account menu, lena@example.invalid');
  assert.equal(accountLabel(users.investor, { actingAs: 'Synthetic Investor' }), 'Account menu, acting as Synthetic Investor');
  assert.equal(accountLabel(null), 'Account menu, loading');
});

test('the bell says an unread count it could not read, and never shows it as none (AMN60)', () => {
  assert.equal(bellLabel(0), 'Notifications');
  assert.equal(bellLabel(3), 'Notifications, 3 unread');
  assert.equal(bellLabel(99), 'Notifications, 99 unread');
  assert.equal(bellLabel(140), 'Notifications, more than 99 unread');
  assert.equal(bellLabel(null), 'Notifications, unread count unavailable');
});

test('Shortcuts hold the header\'s secondary doors per role (Q1 A)', () => {
  const keys = (role) => shortcutsFor(role).map((s) => s.label);
  assert.deepEqual(keys('admin'), ['Email', 'Wellness', 'Refer & Earn']);
  for (const role of ['investor', 'advisor', 'partner']) assert.deepEqual(keys(role), ['Email', 'Refer & Earn']);
  assert.equal(shortcutsLabel(shortcutsFor('admin')), 'Shortcuts: Email, Wellness, Refer & Earn');
  for (const s of shortcutsFor('admin')) assert.ok(!/envelope|contract/i.test(s.label), 'no page action in Shortcuts');
});

test('the row shows the stage word; the full tag is in the account menu footer (Q2 A)', () => {
  assert.equal(releaseWord('v0.9.3-alpha').word, 'alpha');
  assert.equal(releaseWord('v0.9.3-beta').word, 'beta');
  assert.equal(releaseWord('v1.0.0'), null, 'a stable release shows no word');
  assert.equal(releaseWord('').word, 'alpha', 'a build with no release shows the stage');
  assert.equal(releaseFooter('v0.9.3-alpha'), 'Release v0.9.3-alpha');
});

test('viewing a role and acting as a person are said differently (AMN43)', () => {
  const preview = contextLine({ previewing: 'Investor' });
  assert.equal(preview.tone, 'preview');
  assert.match(preview.text, /^Previewing the Investor shell\..*nothing here acts as an investor\. These are your own account settings\.$/);
  const acting = contextLine({ actingAs: 'Synthetic Investor', operator: LONG, previewing: 'Investor' });
  assert.equal(acting.tone, 'acting', 'acting as wins over a preview');
  assert.match(acting.text, new RegExp(`^Acting as Synthetic Investor\\. Support session by ${LONG}\\.`));
  assert.equal(contextLine({}), null);
});

test('the role line names the role and a suspended branch, never "active" (AMN60)', () => {
  assert.equal(roleLine(users.super_admin, { superAdmin: true }), 'Super Admin');
  assert.equal(roleLine(users.partner), 'Operating partner');
  assert.equal(roleLine(users.admin, { branch: { name: 'Synthetic France', territories: ['FR'], status: 'suspended' } }), 'Admin · Synthetic France · FR · BRANCH · SUSPENDED');
  assert.equal(roleLine(users.admin, { branch: { code: 'fr', status: 'active' } }), 'Admin · fr · BRANCH');
});

test('below 1024px every non-founder role gets the narrow header; a founder the band; desktop the shell\'s', async () => {
  const today = h('header', { 'data-testid': 'today' });
  const at = (founder, phone, narrow) => render(h(HeaderForWidth, { founder, phone, narrow, user: users.investor }, today));
  const narrow = { activeRole: 'investor', drawerOpen: false, onOpenDrawer() {} };
  // The narrow header is its own chunk (#4573): until it loads, its 56px row stands empty, never the desktop header.
  const first = at(false, true, narrow);
  assert.match(first, /data-testid="narrow-header-pending"/);
  assert.doesNotMatch(first, /data-testid="today"|data-testid="narrow-header"/);
  await loadNarrowHeader();
  // The preload and React.lazy hold separate promises. Observe the boundary
  // resolving instead of assuming one event-loop turn has settled both.
  await waitUntil(() => /data-testid="narrow-header"/.test(at(false, true, narrow)), {
    label: 'the lazy narrow header to resolve',
    describe: () => at(false, true, narrow),
  });
  assert.match(at(false, true, narrow), /data-testid="narrow-header"/);
  assert.doesNotMatch(at(false, true, narrow), /data-testid="today"/);
  assert.match(at(true, true, narrow), /data-testid="phone-header"/);
  assert.match(at(false, false, narrow), /data-testid="today"/);
  assert.match(at(false, true, null), /data-testid="today"/, 'a caller that passes no narrow props keeps its header');
});

test('the narrow header: four jobs, 44px targets, names in full, the stage word', () => {
  const html = render(h(NarrowHeader, { user: users.super_admin, activeRole: 'admin', superAdmin: true, release: 'v0.9.3-alpha', drawerOpen: false, onOpenDrawer() {} }));
  assert.match(html, /aria-label="Open workspace menu" aria-expanded="false" aria-controls="workspace-menu"/);
  assert.match(html, /aria-label="Shortcuts: Email, Wellness, Refer &amp; Earn"/);
  // The name is read from a hidden span, never an aria-label that leaves out the initials it shows (WCAG 2.5.3).
  assert.match(html, new RegExp(`data-testid="narrow-account-label">Account menu, ${LONG}</span>`));
  assert.doesNotMatch(html, /aria-label="Account menu/);
  assert.match(html, />SA</);
  assert.match(html, />alpha</);
  assert.doesNotMatch(html, new RegExp(`>${LONG}<`), 'the name is not in the row');
  const targets = html.match(/class="relative inline-flex h-11 w-11 shrink-0/g) || [];
  assert.equal(targets.length, 3, '☰, ⋯ and the account are 44px targets (the bell is lazy)');
  assert.match(html, /focus-visible:outline-2/);
  // A role without Wellness, and the acting-as ring.
  const iv = render(h(NarrowHeader, { user: users.investor, activeRole: 'investor', actingAs: 'Synthetic Investor', onOpenDrawer() {} }));
  assert.match(iv, /aria-label="Shortcuts: Email, Refer &amp; Earn"/);
  assert.match(iv, /data-testid="narrow-account-label">Account menu, acting as Synthetic Investor<\/span>/);
  assert.match(iv, /ring-amber-500/);
});

test('every light surface the header draws has its dark pair', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/ui/phone/NarrowHeader.jsx', import.meta.url), 'utf8');
  // Each class string (a quoted run, joined across `+` continuations) that uses a light class also carries its dark pair.
  const strings = src.replace(/'\s*\+\s*'/g, '').match(/(["'`])(?:(?!\1)[^\\]|\\.)*\1/g) || [];
  for (const light of ['bg-white', 'text-gray-900', 'border-gray-200', 'text-gray-600']) {
    for (const str of strings.filter((x) => new RegExp(`(^|[\\s"'\`])${light}\\b`).test(x))) {
      assert.match(str, new RegExp(`dark:${light.split('-')[0]}-`), `${light} without a dark pair: ${str.slice(0, 90)}`);
    }
  }
});

test('the mounted workspace drawer makes only its closed phone state inert', async () => {
  function Harness() {
    const [open, setOpen] = React.useState(false);
    const [phone, setPhone] = React.useState(true);
    const drawer = useDrawerDialog({ open, phone, onClose: () => setOpen(false) });
    const bound = React.useRef(new WeakSet());
    const ref = React.useCallback((node) => {
      drawer.ref.current = node;
      if (!node || bound.current.has(node)) return;
      bound.current.add(node);
      // The shared contracts DOM intentionally discards attributes. Supply generic DOM attribute
      // storage here; the real-browser matrix separately proves native inert and focus behavior.
      const attributes = new Map();
      node.setAttribute = (name, value) => attributes.set(name, String(value));
      node.removeAttribute = (name) => attributes.delete(name);
      node.getAttribute = (name) => attributes.get(name) ?? null;
      node.hasAttribute = (name) => attributes.has(name);
    }, [drawer.ref]);
    return h(React.Fragment, null,
      h('button', { onClick: () => setOpen(true) }, 'Open drawer'),
      h('button', { onClick: () => setPhone(false) }, 'Desktop sidebar'),
      h('aside', { ...drawer, ref, 'data-testid': 'mounted-workspace' }, h('button', { 'aria-label': 'Close menu', onClick: () => setOpen(false) }, 'Close drawer')));
  }
  const m = await mountContracts(h(Harness), '/studio');
  const node = () => m.nodes().find((n) => m.props(n)?.['data-testid'] === 'mounted-workspace');
  try {
    assert.equal(m.props(node())['data-workspace-drawer'], 'closed');
    assert.equal(node().hasAttribute('inert'), true);
    await m.click('Open drawer');
    assert.equal(m.props(node())['data-workspace-drawer'], 'open');
    assert.equal(node().hasAttribute('inert'), false);
    await m.click('Close drawer');
    assert.equal(node().hasAttribute('inert'), true);
    await m.click('Desktop sidebar');
    assert.equal(m.props(node())['data-workspace-drawer'], 'sidebar');
    assert.equal(node().hasAttribute('inert'), false);
  } finally { await m.unmount(); }
});
