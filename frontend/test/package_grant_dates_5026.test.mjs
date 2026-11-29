/** #5026 3B (owner answer 2026-11-29): the offer review and the offer refusal say that a kept grant's end date is extended in Program Grants first. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { LicencePackageOffers } from '../src/pages/admin/licences/LicencePackageOffers.jsx';
import { grantDatesPrograms, refusalConflicts, GRANT_DATES_NOTE } from '../src/pages/admin/licences/packageOfferModel.js';
const h = React.createElement;
// Immutable synthetic contract dates for a next-term offer.
const offered = { uid: 'offer-a', package_name: 'Synthetic Core', package_version: 3, package_key: 'core_network', currency: 'EUR', recommended_annual_fee_cents: 500000, state: 'offered', revision: 4, programs: [{ program_key: 'venture_building', terms: {} }], starts_on: '2028-01-01', ends_on: '2028-12-31' };
const draft = { ...offered, uid: 'offer-b', state: 'draft', revision: 1 };
const datesConflict = { program_key: 'venture_building', code: 'grant_dates_conflict', message: 'The existing grant does not record coverage for the whole package term. Review its dates in Program Grants.' };
const otherConflict = { program_key: 'talent_learning', code: 'grant_terms_conflict', message: 'Existing terms differ (capacity_cap). Resolve them explicitly in Program Grants.' };
const reviewed = (conflicts) => ({ offer: offered, review_hash: 'h', price: { accepted_annual_fee_cents: 500000 }, conflicts, legal: {}, grants: [], branch_sync: '', accepted_program_allocation: '' });
const store = () => { const m = new Map(); return { getItem: k => m.get(k), setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const fake = (extra = {}) => ({ list: async () => ({ items: [offered, draft] }), pricing: async () => ({ packages: [] }), history: async () => ({ items: [] }), ...extra });
async function mount(api) { const m = await mountContracts(h(LicencePackageOffers, { licenceUid: 'licence-a', actorId: 7, api, storage: store() }), '/admin/licences/licence-a/packages/offers', { id: 7, role: 'admin', is_super_admin: 1 }); await m.flush(); await m.flush(); return m; }
const note = m => m.nodes().find(n => m.props(n)?.['data-testid'] === 'grant-dates-note');
const links = m => m.nodes().filter(n => n.tagName === 'A').map(n => m.props(n).href || n.getAttribute?.('href'));

test('only grant_dates_conflict names a program, once each; a refusal without conflicts names none', () => {
  assert.deepEqual(grantDatesPrograms([datesConflict, otherConflict, { ...datesConflict }, { code: 'grant_dates_conflict', program_key: '' }]), ['venture_building']);
  assert.deepEqual(grantDatesPrograms(null), []);
  assert.deepEqual(refusalConflicts({ status: 409, data: { conflicts: [datesConflict] } }), [datesConflict]);
  assert.deepEqual(refusalConflicts({ status: 409, data: { conflicts: 'x' } }), []);
  assert.deepEqual(refusalConflicts(new Error('lost')), []);
  assert.match(GRANT_DATES_NOTE, /Extend each grant’s end date in Program Grants first/);
  assert.match(GRANT_DATES_NOTE, /never changes grant dates/);
});

test('the acceptance review explains the end-date step and links to the licence in Program Grants', async () => {
  const m = await mount(fake({ review: async () => reviewed([datesConflict, otherConflict]) }));
  try {
    await m.click('Review Synthetic Core offer'); await m.click('Read consequences');
    assert.ok(note(m), 'the grant dates note is shown');
    assert.match(m.text(), /Grant end dates to extend: venture building/);
    assert.doesNotMatch(m.text(), /Grant end dates to extend: [^.]*talent learning/);
    assert.match(m.text(), /refused until each kept grant covers the whole package term/);
    assert.ok(m.text().includes('Open Program Grants for this licence'));
    assert.ok(links(m).includes('/admin/licences/programs/studio/licence-a'), JSON.stringify(links(m)));
  } finally { await m.unmount(); }
});

test('other conflicts alone draw no end-date note', async () => {
  const m = await mount(fake({ review: async () => reviewed([otherConflict]) }));
  try { await m.click('Review Synthetic Core offer'); await m.click('Read consequences'); assert.equal(note(m), undefined); assert.match(m.text(), /Existing terms differ/); }
  finally { await m.unmount(); }
});

test('a package_delivery_conflict refusal on Offer names the grant to extend; reopening clears it', async () => {
  const refusal = Object.assign(new Error('Resolve the listed program grants or create an offer from a revised package version.'), { status: 409, code: 'package_delivery_conflict', data: { error: 'package_delivery_conflict', conflicts: [datesConflict] } });
  let posts = 0;
  const m = await mount(fake({ offer: async () => { posts++; throw refusal; } }));
  try {
    await m.click('Offer Synthetic Core'); await m.fill('Reason (10', 'Next term offer for this licence'); await m.click('Confirm offer');
    assert.equal(posts, 1);
    assert.match(m.text(), /Resolve the listed program grants/);
    assert.match(m.text(), /Grant end dates to extend: venture building/);
    await m.click('Cancel');
    assert.match(m.text(), /Grant end dates to extend: venture building/, 'the page keeps the explanation after the sheet closes');
    await m.click('History for Synthetic Core');
    assert.equal(note(m), undefined, 'opening another action clears the earlier refusal');
  } finally { await m.unmount(); }
});

test('a refusal with other conflicts, or a lost response, draws no end-date note', async () => {
  const m = await mount(fake({ offer: async () => { throw Object.assign(new Error('Refused'), { status: 409, data: { conflicts: [otherConflict] } }); } }));
  try { await m.click('Offer Synthetic Core'); await m.fill('Reason (10', 'Next term offer for this licence'); await m.click('Confirm offer'); assert.equal(note(m), undefined); }
  finally { await m.unmount(); }
  const lost = await mount(fake({ offer: async () => { throw Object.assign(new Error('lost'), { data: { conflicts: [datesConflict] } }); } }));
  try { await lost.click('Offer Synthetic Core'); await lost.fill('Reason (10', 'Next term offer for this licence'); await lost.click('Confirm offer'); assert.equal(note(lost), undefined); }
  finally { await lost.unmount(); }
});
