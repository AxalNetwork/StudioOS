/**
 * D9927 (#9927, item 3) — Build › Connect a tool on a phone, to BLS11 A–F of
 * `design/incoming/Build Connector Scope Page.dc.html`:
 *
 *   A  step 1: "Step 1 of 3", "GitHub for {venture}", the ladder and Link;
 *   B  step 2: the link as a bottom sheet, "Step 2 of 3";
 *   C  step 3: "Step 3 of 3", "Choose repositories";
 *   D  healthy: the last read and what GitHub feeds, item counts Not recorded (item 1 is not built);
 *   E  stop or disconnect as a bottom sheet, "Scope", "What do you want to stop?";
 *   F  a co-founder: "Who can fix this", the owner named.
 *
 * Each sheet takes focus when it opens, Escape closes it, and focus returns to
 * the control that opened it. At 1024px and up (or outside the page form) the
 * sheet is as before. Every name, company, address and repository is synthetic.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/connector_scope_phone_9927.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { PHONE_STEP, buildCatalogue, phoneSetup } from '../src/pages/account/connectorsModel.js';
import { ConnectToolView } from '../src/pages/account/ConnectToolSheet.jsx';
import { companyActionsApi } from '../src/lib/api/companyActions.js';

const h = React.createElement;
const VENTURE = 'Fixture Venture';
const COMPANIES = [{ id: 5, company_name: 'Fixture Holdings Inc.' }, { id: 9, company_name: 'Fixture Labs LLC' }];
const PROVIDERS = [
  { key: 'github', display_name: 'GitHub', status: 'live', tier: 'free', auth_type: 'oauth2', has_implementation: true, category: 'Code', feeds: ['product_roadmap', 'prototype_mvp'] },
  { key: 'hubspot', display_name: 'HubSpot', status: 'live', tier: 'free', auth_type: 'oauth2', has_implementation: true, category: 'CRM', feeds: ['operating_systems'] },
];
const GH = (config) => ({ uid: 'u-gh', provider_key: 'github', status: 'active', company_ids: [5, 9], config, last_synced_at: '2026-11-20T11:00:00Z' });
const HS = { uid: 'u-hs', provider_key: 'hubspot', status: 'active', company_ids: [5], config: {}, last_synced_at: '2026-11-20T11:00:00Z' };
const cat = (ghConfig = { project_id: 7, repositories: ['fixture/app', 'fixture/site'] }) => buildCatalogue({ providers: PROVIDERS, items: [GH(ghConfig), HS], firstParty: {} });
const OWNER = { id: 1, role: 'founder', founder_id: 11, name: 'Avery Fixture', email: 'avery@fixture.invalid' };
const MEMBER = { id: 2, role: 'founder', founder_id: 12, name: 'Blake Fixture', email: 'blake@fixture.invalid' };
const PROJECT = { id: 7, name: VENTURE, founder_id: 11, founder: { name: 'Avery Fixture' }, company_id: 5 };
const UNLINKED = { ...PROJECT, company_id: null };
const READ = { tools: { code: { systems: [{ provider: 'GitHub', owner: 'You', binding: { state: 'healthy', effective: true, last_good_read: { at: '2026-11-26 09:42:00', source: 'GitHub sync', repositories: ['fixture/app'], partial: false }, stale: null } }] } }, retry() {} };

// Node identity is compared as a boolean: an assertion message that printed a fake DOM node (with its React fiber)
// would exhaust memory instead of failing.
async function mount({ phone = true, page = true, project = PROJECT, user = OWNER, catalogue = cat(), ventureRead = null } = {}) {
  const restore = installDocument('', { focus: true });
  if (!document.documentElement?.classList) document.documentElement = { ...(document.documentElement || {}), classList: { contains: () => false } };
  // The page's width (PHONE_QUERY, max-width 1023px) and the window's key listeners, which Escape needs.
  const media = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  const listeners = [];
  globalThis.addEventListener = (type, fn) => { listeners.push([type, fn]); };
  globalThis.removeEventListener = (type, fn) => { const i = listeners.findIndex(([t, f]) => t === type && f === fn); if (i >= 0) listeners.splice(i, 1); };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  const el = h(MemoryRouter, null, h(ConnectToolView, {
    data: { status: 'ready', catalogue, companies: COMPANIES, reload() {} }, project, projectId: 7, onClose() {}, user, ventureRead,
    asPage: page ? { pageBelow: 'lg' } : undefined,
  }));
  await act(async () => { root.render(el); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  return {
    by, pr, doc: document,
    text: (n = container) => txt(n).replace(/\s+/g, ' ').trim(),
    all: (prefix) => walk(container).filter((n) => String(pr(n)['data-testid'] || '').startsWith(prefix)),
    sheets: () => walk(container).filter((n) => pr(n).role === 'dialog' && pr(n)['aria-modal'] === 'true'),
    /** Click as a person does: focus first, then the click, whose currentTarget is the control. */
    async click(id) {
      const n = by(id); if (!n) throw new Error(`Missing ${id}`);
      n.focus?.();
      await act(async () => { await pr(n).onClick?.({ currentTarget: n, preventDefault() {} }); });
      await settle();
    },
    async escape() {
      const event = { key: 'Escape', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      await act(async () => { for (const [t, fn] of [...listeners].reverse()) if (t === 'keydown') fn(event); });
      await settle();
    },
    async unmount() { await act(async () => root.unmount()); globalThis.matchMedia = media; restore(); },
  };
}

test('1. phoneSetup: which BLS11 frame, with the canvas\'s eyebrow and title', () => {
  // Mutation checked: the owner check dropped (every member gets A) → the member case is not F; feed 'no_repo'
  // read as healthy → C is D; a count appended to a feed name → the no-figure check fails.
  const ok = { state: 'ok', companyId: 5, name: 'Fixture Holdings Inc.' };
  const none = { state: 'none', companyId: null, name: null };
  const a = phoneSetup(cat(), { scope: none, projectId: 7, project: UNLINKED, user: OWNER, ventureName: VENTURE });
  assert.deepEqual([a.frame, a.eyebrow, a.title, a.why], ['A', 'Step 1 of 3', 'GitHub for Fixture Venture', 'You own Fixture Venture, so you can. This setup opens again after.']);
  assert.equal(phoneSetup(cat(), { scope: none, projectId: 7, project: UNLINKED, user: { role: 'admin' }, ventureName: VENTURE }).why,
    'Axal admins may link Fixture Venture. This setup opens again after.', 'an admin is not called the owner');
  const f = phoneSetup(cat(), { scope: none, projectId: 7, project: UNLINKED, user: MEMBER, ventureName: VENTURE });
  assert.deepEqual([f.frame, f.eyebrow, f.owner, f.why], ['F', 'Who can fix this', 'Avery Fixture, the venture’s owner', 'Only Avery Fixture (or an Axal admin) can link Fixture Venture to a company.']);
  const c = phoneSetup(cat({}), { scope: ok, projectId: 7, ventureName: VENTURE });
  assert.deepEqual([c.frame, c.eyebrow, c.title], ['C', 'Step 3 of 3', 'Choose repositories']);
  const d = phoneSetup(cat(), { scope: ok, projectId: 7, ventureName: VENTURE });
  assert.deepEqual([d.frame, d.eyebrow, d.title], ['D', 'Feeds Fixture Venture', 'GitHub for Fixture Venture']);
  assert.ok(d.feeds.length > 0 && d.feeds.every((x) => !/\d/.test(x)), 'D names modules and invents no count');
  assert.deepEqual(PHONE_STEP, { link: 'Step 1 of 3', company: 'Step 2 of 3', repositories: 'Step 3 of 3', stop: 'Scope' });
  // States no BLS11 frame draws stay with the list.
  assert.equal(phoneSetup(cat({ project_id: 99, repositories: ['fixture/other'] }), { scope: ok, projectId: 7 }), null, 'another venture\'s repositories');
  assert.equal(phoneSetup(buildCatalogue({ providers: PROVIDERS.slice(1), items: [HS], firstParty: {} }), { scope: ok, projectId: 7 }), null, 'no GitHub, no card');
  assert.equal(phoneSetup(cat(), { scope: null, projectId: 7 }), null);
});

test('2. A → B: step 1 on the page, step 2 a bottom sheet that takes focus, closes on Escape and gives focus back', async () => {
  // Mutation checked: PhoneSheet's opener not passed → focus stays in the closed sheet; LinkCompanySheet replaced by
  // the dialog on a phone → no "Step 2 of 3"; Escape listener not joined → the sheet stays open.
  const m = await mount({ project: UNLINKED });
  try {
    assert.equal(m.text(m.by('phone-setup-eyebrow')), 'Step 1 of 3');
    assert.equal(m.text(m.by('phone-setup-title')), 'GitHub for Fixture Venture');
    assert.match(m.text(m.by('phone-setup-A')), /Link Fixture Venture to a company You own Fixture Venture, so you can\. This setup opens again after\. Link to a company… Feeds nothing until it is linked\.$/);
    assert.ok(!m.by('connect-tool-link-owner'), 'the list\'s own prompt is not repeated under the card');
    assert.equal(m.sheets().length, 0);
    const trigger = m.by('connect-tool-link-company');
    await m.click('connect-tool-link-company');
    assert.equal(m.sheets().length, 1, 'the link is one bottom sheet');
    assert.ok(!m.by('link-company-dialog'), 'not the desktop dialog');
    assert.equal(m.text(m.by('link-company-step')), 'Step 2 of 3');
    assert.equal(m.text(m.by('link-company-title')), 'Link Fixture Venture to a company');
    assert.equal(m.text(m.by('link-company-note')), 'Fixture Venture then shows only under Fixture Holdings Inc.. GitHub reads nothing for it until step 3.');
    assert.equal(m.text(m.by('link-company-sheet-confirm')), 'Link to Fixture Holdings Inc.');
    assert.ok(m.sheets()[0].contains(m.doc.activeElement), 'focus moved into the sheet');
    await m.escape();
    assert.equal(m.sheets().length, 0, 'Escape closes it');
    assert.ok(m.doc.activeElement === trigger, 'focus is back on Link to a company…');
  } finally { await m.unmount(); }
});

test('2b. B writes the move and says a refusal inside the sheet', async () => {
  // Mutation checked: the refusal not set → no alert in the sheet.
  const saved = companyActionsApi.moveProject;
  const calls = [];
  companyActionsApi.moveProject = async (id, body) => { calls.push([id, body]); const e = new Error('slug_taken'); e.status = 409; throw e; };
  const m = await mount({ project: UNLINKED });
  try {
    await m.click('connect-tool-link-company');
    await m.click('link-company-sheet-confirm');
    assert.deepEqual(calls, [[7, { company_id: 5 }]]);
    assert.equal(m.pr(m.by('link-company-refusal')).role, 'alert');
    assert.equal(m.sheets().length, 1, 'a refusal keeps the sheet open');
  } finally { companyActionsApi.moveProject = saved; await m.unmount(); }
});

test('3. F: a co-founder sees who can fix it, named, and a copy link', async () => {
  // Mutation checked: F's eyebrow dropped → "Who can fix this" missing.
  const m = await mount({ project: UNLINKED, user: MEMBER });
  try {
    assert.ok(m.by('phone-setup-F'));
    assert.equal(m.text(m.by('phone-setup-title')), 'GitHub for Fixture Venture');
    assert.equal(m.text(m.by('phone-setup-eyebrow')), 'Who can fix this');
    assert.equal(m.text(m.by('phone-setup-owner')), 'Avery Fixture, the venture’s owner');
    assert.match(m.text(m.by('phone-setup-F')), /Only Avery Fixture \(or an Axal admin\) can link Fixture Venture to a company\. Copy link to this setup$/);
    assert.ok(!m.by('connect-tool-link-company'), 'no Link for someone who may not');
  } finally { await m.unmount(); }
});

test('4. C: step 3 names the venture and its company, and opens the repository choice', async () => {
  // Mutation checked: C's eyebrow from PHONE_STEP.company → "Step 2 of 3".
  const m = await mount({ catalogue: cat({}) });
  try {
    assert.equal(m.text(m.by('phone-setup-eyebrow')), 'Step 3 of 3');
    assert.equal(m.text(m.by('phone-setup-title')), 'Choose repositories');
    assert.match(m.text(m.by('phone-setup-C')), /Feeds Fixture Venture in Fixture Holdings Inc\. Choose repositories$/);
    await m.click('phone-setup-choose');
    assert.ok(!m.by('phone-setup-C'), 'the repository choice replaces the list');
    assert.match(m.text(), /Step 3 of 3 Connect GitHub /, 'the sync view (BLS11 C\'s "Connect GitHub") carries the step eyebrow');
  } finally { await m.unmount(); }
});

test('5. D: healthy names the last read and what it feeds, and invents no figure', async () => {
  // Mutation checked: a count drawn per module → a digit in the feeds list; the counts line without Not recorded →
  // the honesty check fails; the HubSpot row given a last read → the item 2 check fails.
  const m = await mount({ ventureRead: READ });
  try {
    assert.equal(m.text(m.by('phone-setup-title')), 'GitHub for Fixture Venture');
    assert.equal(m.text(m.by('phone-setup-eyebrow')), 'Feeds Fixture Venture');
    assert.equal(m.text(m.by('tool-last-read-github')), 'Last successful read of Fixture Venture: 2026-11-26 09:42:00 · GitHub sync');
    assert.doesNotMatch(m.text(m.by('phone-setup-feeds')), /\d/, 'no count beside a module');
    assert.match(m.text(m.by('phone-setup-counts')), /^Items per module: .*Not recorded/);
    assert.ok(!m.by('tool-scope-github'), 'the row does not repeat the card\'s ladder');
    assert.equal(m.all('tool-last-read').length, 1, 'one last read, GitHub\'s: none for a tool that records none (item 2)');
  } finally { await m.unmount(); }
});

test('6. E: Stop or disconnect is a sheet: Scope, then Review in it; Escape closes it and focus returns', async () => {
  // Mutation checked: StopSteps drawn inline on a phone → no dialog; the Scope eyebrow dropped → missing; the
  // opener not recorded → focus does not return to Stop or disconnect….
  const m = await mount({ ventureRead: READ });
  try {
    const trigger = m.by('phone-setup-stop');
    assert.equal(m.text(trigger), 'Stop or disconnect…');
    await m.click('phone-setup-stop');
    assert.equal(m.sheets().length, 1);
    assert.equal(m.text(m.by('tool-scope-eyebrow-github')), 'Scope');
    assert.equal(m.text(m.by('tool-scope-title-github')), 'What do you want to stop?');
    assert.equal(m.pr(m.by('tool-choose-stop-github')).checked, true, 'the scoped stop first (Q1 A)');
    assert.ok(m.sheets()[0].contains(m.doc.activeElement), 'focus moved into the sheet');
    await m.click('tool-review-github');
    assert.ok(m.doc.activeElement === m.by('tool-review-title-github'), 'Review focuses its heading, not the destructive button');
    await m.escape();
    assert.equal(m.sheets().length, 0, 'Escape closes it');
    assert.ok(m.doc.activeElement === trigger, 'focus is back on Stop or disconnect…');
    // The row's own Disconnect opens the same sheet.
    const row = m.by('tool-action-github');
    await m.click('tool-action-github');
    assert.equal(m.sheets().length, 1);
    await m.click('tool-scope-cancel-github');
    assert.equal(m.sheets().length, 0);
    assert.ok(m.doc.activeElement === row, 'Cancel gives focus back to Disconnect');
  } finally { await m.unmount(); }
});

test('7. desktop, and the dialog form on a phone, are unchanged', async () => {
  // Mutation checked: `sheets` not gated on the width → a card at 1440; not gated on the page form → a card in the dialog.
  for (const opts of [{ phone: false }, { phone: true, page: false }]) {
    const m = await mount({ ...opts, ventureRead: READ });
    try {
      assert.ok(!m.by('phone-setup-D'), 'no phone card');
      assert.ok(m.by('tool-scope-github'), 'the row keeps its ladder');
      const frames = m.sheets().length; // the Lightbox itself is a dialog outside the page form
      await m.click('tool-action-github');
      assert.equal(m.sheets().length, frames, 'no sheet opens: the steps stay inline on the row');
      assert.match(m.text(m.by('tool-scope-step-github')), /^What do you want to stop\?/);
      assert.ok(!m.by('tool-scope-eyebrow-github'));
    } finally { await m.unmount(); }
    const u = await mount({ ...opts, project: UNLINKED });
    try {
      assert.ok(!u.by('phone-setup-A'));
      assert.ok(u.by('connect-tool-link-owner'), 'the list\'s own prompt');
      await u.click('connect-tool-link-company');
      assert.ok(u.by('link-company-dialog-says'), 'the desktop link dialog');
      assert.ok(!u.by('link-company-step'));
    } finally { await u.unmount(); }
  }
});
