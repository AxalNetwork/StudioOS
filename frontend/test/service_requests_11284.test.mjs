/**
 * D11284 (#11284): a founder's booking ends in a real reference and status and a list that holds it, and the firm
 * reads who asked, for which venture, and the note. The real pages and client run here; only `fetch` is a stand-in,
 * and every value is invented. The Worker half is cloudflare-worker/test/service_request_path_11284.test.ts.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/service_requests_11284.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mount } from './_offers_dialog_dom.mjs';
import { mountContracts } from './_contracts_dom.mjs';
import { MineTab } from '../src/pages/ServiceCatalogPage.jsx';
import FounderMarketplacePage from '../src/pages/FounderMarketplacePage.jsx';
import ServiceRequests, { requestReference, requestStatus } from '../src/components/ServiceRequests.jsx';

process.env.TZ = 'America/New_York'; // a zone behind UTC, so a stamp read as local time lands on another day
const h = React.createElement;
const UID = '3f9a1c20-0000-4000-8000-000000000001';
const ROW = {
  uid: UID, status: 'pending', note: 'We launch in May.', created_at: '2027-01-01 02:30:00', quoted_price_cents: 120050,
  quoted_currency: 'USD', offering_id: 7, offering_title: 'Synthetic sprint', project_id: 4, project_name: 'Synthetic Orchard',
  requester_name: 'Person Four', owner_name: 'Synthetic Firm',
};
const OFFER = { id: 7, title: 'Synthetic sprint', category: 'legal', summary: 'A synthetic summary.', price_usd: 1200, price_cents: 120000, is_active: true, requests: { requested: 1 } };
const list = (items, over = {}) => ({ items, page: 1, page_size: 50, total: items.length, has_more: false, ...over });

async function page(element, answers, run, open = mount) {
  const calls = [], before = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) => {
    const path = String(url).replace(/^.*\/api\//, ''), method = o.method || 'GET';
    calls.push({ key: `${method} ${path}`, body: o.body ? JSON.parse(o.body) : null });
    const key = Object.keys(answers).find((k) => `${method} ${path}` === k || (k.endsWith('*') && `${method} ${path}`.startsWith(k.slice(0, -1))));
    const a = answers[key];
    return Response.json(...(typeof a === 'function' ? [a()] : a !== undefined ? [a] : [{ error: 'not_expected' }, { status: 404 }]));
  };
  const v = await open(element);
  const settle = async () => { for (let i = 0; i < 4; i += 1) await v.flush(); };
  const press = async (label) => {
    const node = v.nodes().find((n) => n.tagName === 'BUTTON' && v.textOf(n).includes(label));
    assert.ok(node, `no button: ${label}`);
    await React.act(async () => { v.props(node).onClick({ stopPropagation() {}, preventDefault() {} }); });
    await settle();
  };
  try { await settle(); await run({ v, calls, press, settle, keys: () => calls.map((c) => c.key) }); } finally { await v.unmount(); globalThis.fetch = before; }
}
const SENT = 'GET services/requests?side=sent&page=1', RECEIVED = 'GET services/requests?side=received&page=1';

test('a booking shows its reference and status, and opens the list that holds it', async () => {
  const made = { ok: true, uid: UID, status: 'pending', project_id: 4 };
  await page(h(FounderMarketplacePage, { user: { id: 4, role: 'founder' } }), {
    'GET services/offerings*': list([OFFER]), 'GET projects*': [{ id: 4, name: 'Synthetic Orchard' }], 'POST services/offerings/7/engage': made, [SENT]: list([ROW]),
  }, async ({ v, calls, press, keys }) => {
    assert.match(v.text(), /Booking a service sends the firm a request; accepting a quote\s+starts an engagement\./);
    await press('A synthetic summary.');
    await press('Book this offering');
    assert.equal(calls.find((c) => c.key.startsWith('POST')).body.project_id, 4);
    const done = v.byTestId('service-request-sent');
    assert.equal(v.props(done).role, 'status');
    assert.match(v.textOf(done), /Request sent \(#3F9A1C20\)Status: Waiting for the firm\. It is listed in the Marketplace under My requests\./);
    assert.doesNotMatch(v.text(), /undefined|Engagement created|Needs Board/);
    assert.ok(!keys().includes(SENT));
    await press('See my requests');
    assert.equal(keys().filter((k) => k === SENT).length, 1);
    assert.equal(v.byTestId('service-request-sent'), undefined, 'the offering is closed');
    assert.match(v.textOf(v.byTestId(`service-request-${UID}`)), /#3F9A1C20/, 'the same reference');
  });
});

test('My requests is the founder’s tab only', async () => {
  for (const [role, has] of [['founder', true], ['partner', false], ['admin', false]]) {
    await page(h(FounderMarketplacePage, { user: { id: 4, role } }), {
      'GET services/offerings*': list([]), [SENT]: list([]),
    }, async ({ v, keys }) => {
      assert.equal(v.text().includes('My requests'), has, role);
      assert.equal(keys().includes(SENT), has, role);
    }, (element) => mountContracts(element, '/build/marketplace?tab=requests'));
  }
});

test('the firm reads each request under its catalog, and a firm with no services is not asked', async () => {
  const user = { id: 2, role: 'partner' };
  await page(h(MineTab, { user }), { 'GET services/offerings*': list([OFFER]), [RECEIVED]: list([ROW]) }, async ({ v, keys }) => {
    assert.equal(keys().filter((k) => k === RECEIVED).length, 1);
    const text = v.textOf(v.byTestId(`service-request-${UID}`));
    for (const part of ['Synthetic sprint', 'Waiting for your firm', 'From Person Four · For Synthetic Orchard', 'We launch in May.', '$1,200.50 when requested']) assert.ok(text.includes(part), part);
  });
  await page(h(MineTab, { user }), { 'GET services/offerings*': list([]) }, async ({ v, keys }) => {
    assert.ok(!keys().includes(RECEIVED));
    assert.equal(v.byTestId('service-requests-received'), undefined);
  });
});

test('what was never recorded says so, and the date is read as UTC', async () => {
  const bare = { ...ROW, note: null, project_name: null, quoted_price_cents: null, requester_name: null, owner_name: null, created_at: null, status: 'odd' };
  await page(h(ServiceRequests, { side: 'received' }), { [RECEIVED]: list([bare]) }, async ({ v }) => {
    for (const part of ['From a founder with no name recorded', 'Venture not recorded', 'No note recorded.', 'No price was listed', 'Date not recorded', 'Status not recorded']) assert.ok(v.text().includes(part), part);
  });
  await page(h(ServiceRequests, { side: 'sent' }), { [SENT]: list([ROW]) }, async ({ v }) => {
    assert.ok(v.text().includes('To Synthetic Firm · For Synthetic Orchard') && v.text().includes('Waiting for the firm'));
    assert.ok(v.text().includes(new Date('2027-01-01T02:30:00Z').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })));
  });
  assert.equal(requestReference(null), '');
  assert.equal(requestStatus('cancelled'), 'Cancelled');
});

test('a failed read is not an empty list, and Retry reads it; an empty list says whose it is', async () => {
  let up = false;
  const answers = { get [SENT]() { return up ? list([ROW]) : undefined; } };
  await page(h(ServiceRequests, { side: 'sent' }), answers, async ({ v, press }) => {
    assert.ok(v.byTestId('service-requests-error'));
    assert.doesNotMatch(v.text(), /not booked/);
    up = true;
    await press('Retry');
    assert.ok(v.byTestId(`service-request-${UID}`));
    assert.equal(v.byTestId('service-requests-error'), undefined);
  });
  for (const [side, key, words] of [['sent', SENT, 'You have not booked a service yet.'], ['received', RECEIVED, 'No founder has requested one of your services yet.']]) {
    await page(h(ServiceRequests, { side }), { [key]: list([]) }, async ({ v }) => { assert.equal(v.textOf(v.byTestId('service-requests-empty')), words); });
  }
});

test('a longer list pages', async () => {
  await page(h(ServiceRequests, { side: 'sent' }), {
    [SENT]: list([ROW], { total: 51, has_more: true }), 'GET services/requests?side=sent&page=2': list([{ ...ROW, uid: 'second-page' }], { page: 2, total: 51 }),
  }, async ({ v, press }) => {
    await press('Next');
    assert.ok(v.byTestId('service-request-second-page'));
    assert.equal(v.byTestId(`service-request-${UID}`), undefined);
  });
});
