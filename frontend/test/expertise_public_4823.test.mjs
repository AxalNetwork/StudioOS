/**
 * D4823 part 4 (#4823, Expertise v2 EX-01) — the overview's header links, its
 * Build → Learn line and "What's public". (`advisor_shell.test.mjs` pins the one preview banner.)
 *
 * The model, the lead and the routes are the real files; every fixture is
 * synthetic. Each test names the rule it pins.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { h, mountForm, textOf } from './_form_d695.mjs';
import ViewModeContext from '../src/contexts/ViewModeContext.js';
import ExpertiseOverview from '../src/pages/advisor/expertise/ExpertiseOverview.jsx';
import { headerActions, statusStrip, whatsPublic } from '../src/pages/advisor/expertise/overviewModel.js';

const PROFILE = { uid: 'adv-4823', display_name: 'Synthetic Advisor', is_active: true, sectors: ['Fintech'], stages: [], languages: [] };
const SERVICES = { items: [], page: { total: 5, next_offset: null }, counts: { total: 5, unpriced: 0 }, publication_counts: { draft: 2, published: 2, hidden: 1 } };
const PROOF = { items: [{ id: 1, title: 'A', published: true, attested: true }, { id: 2, title: 'B', published: false }], page: { total: 2, next_offset: null }, counts: { total: 2, attested: 1, self_stated: 1, awaiting: 0 } };
const THINKING = { items: [], page: { total: 6, next_offset: null }, counts: { total: 6, published: 1 } };
const VISIBILITY = { surfaces: [], links: { total: 1, next_offset: null }, unlinked_services: { items: [] } };
const ok = (data) => ({ state: 'ready', data, error: null, retry() {} });
const err = (code = null) => ({ state: 'error', data: null, error: 'x', code, retry() {} });
const LOADING = { state: 'loading', data: null, error: null, retry() {} };
const all = (over = {}) => ({ profile: ok(PROFILE), services: ok(SERVICES), proof: ok(PROOF), thinking: ok(THINKING), visibility: ok(VISIBILITY), ...over });
const rows = (over) => Object.fromEntries(whatsPublic(all(over)).map((r) => [r.key, r]));

test('a published claim is public, and nothing on the overview says otherwise', () => {
  const r = rows();
  assert.equal(r.proof.state, 'public');
  assert.equal(r.proof.text, '1 published claim. Every other claim is private.');
  assert.ok(!statusStrip(all()).some((c) => /no claim is on|private to you/i.test(c.value?.sub || '')));
  const none = rows({ proof: ok({ ...PROOF, items: [PROOF.items[1]] }) });
  assert.deepEqual([none.proof.state, none.proof.text], ['private', 'No claim is published.']);
});

test('a page of a longer proof list states no figure, and never says nothing is published', () => {
  const page = { total: 300, next_offset: 200 };
  assert.equal(rows({ proof: ok({ ...PROOF, page }) }).proof.text, 'The claims you published. Every other claim is private.');
  assert.equal(rows({ proof: ok({ ...PROOF, page, items: [PROOF.items[1]] }) }).proof.state, 'unavailable');
});

test('services and articles are the whole-list published counts; none is Private, and a count that did not come back is Unavailable', () => {
  const r = rows();
  assert.equal(r.services.text, '2 published services. Draft and hidden services are not shown.');
  assert.equal(r.thinking.text, '1 published article, each on its own page.');
  assert.equal(rows({ services: ok({ ...SERVICES, publication_counts: { published: 0 } }) }).services.state, 'private');
  assert.equal(rows({ thinking: ok({ counts: { published: 0 } }) }).thinking.state, 'private');
  assert.equal(rows({ services: ok({ items: [] }) }).services.state, 'unavailable');
  assert.equal(rows({ thinking: ok({ items: [] }) }).thinking.state, 'unavailable');
});

test('an unlisted or missing profile makes everything on it private, whatever is published; articles stand alone', () => {
  for (const [profile, why] of [[{ ...PROFILE, is_active: false }, /not listed/], [null, /no profile yet/]]) {
    const r = rows({ profile: ok(profile), services: err() });
    for (const key of ['profile', 'sessions', 'services', 'proof']) {
      assert.equal(r[key].state, 'private', key);
      assert.match(r[key].text, why);
    }
    assert.equal(r.thinking.state, 'public');
  }
});

test('a row whose read is in flight, failed or refused never says Public or Private', () => {
  const lost = rows({ profile: err() });
  for (const key of ['profile', 'sessions', 'services', 'proof']) assert.deepEqual([lost[key].state, lost[key].retry], ['unavailable', ['profile']], key);
  assert.equal(lost.thinking.state, 'public');
  assert.deepEqual(rows({ proof: err() }).proof.retry, ['proof']);
  assert.equal(rows({ proof: LOADING }).proof.state, 'loading');
  assert.equal(rows({ proof: err('advisor_licence_required') }).proof.state, 'refused');
});

test('the header offers Edit, and Preview only for a listed profile that was read', () => {
  assert.deepEqual(headerActions(all()), { edit: { label: 'Edit profile', to: '/expertise/profile' }, preview: { label: 'Preview public profile ↗', to: '/advisors/adv-4823' } });
  // An unlisted profile answers "not found" to everyone, so neither the header nor the strip links to it.
  const unlisted = all({ profile: ok({ ...PROFILE, is_active: false }) });
  assert.equal(headerActions(unlisted).preview, null);
  assert.equal(statusStrip(unlisted).find((c) => c.key === 'publication').value.action, null);
  assert.equal(headerActions(all({ profile: ok(null) })).edit.label, 'Create profile');
  assert.deepEqual(headerActions(all({ profile: err() })), { edit: { label: 'Edit profile', to: '/expertise/profile' }, preview: null });
  assert.equal(headerActions(all({ profile: { ...err(), data: PROFILE } })).preview, null, 'a failed read offers no link, even with an earlier answer beside it');
  assert.deepEqual(headerActions(all({ profile: err('advisor_licence_required') })), { edit: null, preview: null });
});

test('the overview draws the line, the links and What’s public, and Retry reads only that row’s source again', async () => {
  const calls = [];
  const sources = all({ proof: { ...err(), retry: () => calls.push('proof') }, services: { ...ok(SERVICES), retry: () => calls.push('services') } });
  const f = await mountForm(h(ExpertiseOverview, { sources }));
  try {
    assert.equal(textOf(f.by('expertise-flow')).replace(/\s+/g, ''), 'Build→Prove→Publish→Engage→Learn');
    assert.equal(f.props(f.by('expertise-header-edit')).href, '/expertise/profile');
    assert.equal(f.props(f.by('expertise-header-preview')).href, '/advisors/adv-4823');
    assert.match(f.props(f.by('expertise-header-preview')).className, /min-h-\[44px\]/);
    assert.match(textOf(f.by('expertise-public-services')), /Public/);
    assert.doesNotMatch(textOf(f.by('expertise-public-proof')), /Public|Private/);
    await act(async () => f.props(f.by('expertise-public-retry-proof')).onClick({}));
    assert.deepEqual(calls, ['proof']);
  } finally { await f.unmount(); }
});

test('an administrator’s preview shows none of it', async () => {
  const view = { isAdmin: true, isImpersonating: false, viewMode: 'advisor', exitPreview() {} };
  const f = await mountForm(h(ViewModeContext.Provider, { value: view }, h(ExpertiseOverview, { sources: all() })));
  try {
    for (const id of ['expertise-header', 'expertise-public']) assert.ok(!f.by(id), id);
  } finally { await f.unmount(); }
});
