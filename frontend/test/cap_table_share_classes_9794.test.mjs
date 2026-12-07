// D9794 (#9794, RA-49 to RA-57) — the share classes and the record's currency on the Cap table: By class's
// Add a class, each row's Edit and disabled Remove, the currency line and its sheet, the empty states that open
// the same sheet (Record an issuance, Option pool's Add pool, the import's Add this class), each refusal on its
// field. History's labels for class and currency changes stay ◇ until #9795. Fixtures follow the Worker's shapes
// (services/capTableRecord.ts); every name and figure is synthetic.
import { withCapabilities } from './_cap_table_capabilities.mjs';
import './_cycleSteps.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import CycleRoute from '../src/pages/cycles/CycleRoute.jsx';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import {
  classBody, classFormFrom, classPreview, classStanding, currencyBody, currencyLine, emptyClassForm,
  issuedNote, microsFromText, pricedClasses, refusalField, textFromMicros,
} from '../src/pages/raise/captable/shareClassModel.js';
import { byClass } from '../src/pages/raise/captable/overviewModel.js';
import { preview } from '../src/pages/raise/captable/capTableImport.js';
import { recordStanding } from '../src/pages/raise/captable/capTableModel.js';

const h = React.createElement;
const read = (path) => readFileSync(path, 'utf8');
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

const COMMON = { uid: 'c1', name: 'Common', kind: 'common', authorized_shares: 10000000, price_per_share_micros: 100, liquidation_multiple_bps: 10000, participating: false, conversion_ratio: 1 };
const SEED = { uid: 'c2', name: 'Series Seed Preferred', kind: 'preferred', authorized_shares: 2000000, price_per_share_micros: 1250000, liquidation_multiple_bps: 10000, participating: false, conversion_ratio: 1 };
const POOL = { uid: 'c3', name: 'Options', kind: 'option_pool', authorized_shares: 1000000, price_per_share_micros: null, liquidation_multiple_bps: 10000, participating: false, conversion_ratio: 1 };
const RECORD = {
  project_id: 3,
  currency: { code: 'USD', source: 'default' },
  classes: { available: true, reason: null, rows: [COMMON, SEED, POOL] },
  by_holder: { available: true, reason: null, rows: [
    { holder_id: 12, name: 'Synthetic Founder', kind: 'founder', shares: 8000000, options: 0, by_class: [{ class_uid: 'c1', shares: 8000000 }] },
    { holder_id: 14, name: 'Synthetic Fund', kind: 'investor', shares: 500000, options: 0, by_class: [{ class_uid: 'c2', shares: 500000 }] },
  ] },
  by_class: { available: true, reason: null, rows: [
    { ...COMMON, issued: 8000000, options_granted: 0, options_exercised: 0, unallocated: null },
    { ...SEED, issued: 500000, options_granted: 0, options_exercised: 0, unallocated: null },
    { ...POOL, issued: 0, options_granted: 40000, options_exercised: 0, unallocated: 960000 },
  ] },
  outstanding: { available: true, reason: null, shares: 8500000, common: 8000000, preferred: 500000 },
  fully_diluted: { available: true, reason: null, shares: 9500000, outstanding: 8500000, options_granted: 40000, unallocated_pool: 960000, pool_recorded: true },
  instruments: { available: true, reason: null, rows: [] },
  issuances: { available: true, reason: null, rows: [] },
  proposals: { available: true, reason: null, rows: [] },
};
const GRANTS = { grants: [], can_change: true, levels: [] };
const OWNER = { id: 2, role: 'founder', founder_id: 20, subscription_tier: 'studio', name: 'Synthetic Founder' };
const ADMIN = { id: 9, role: 'admin', subscription_tier: 'studio', name: 'Synthetic Admin' };

function handlerFor(o = {}) {
  return (url, options = {}) => {
    const m = options.method || 'GET';
    if (/\/captable\/record\/3\/classes\/[^/]+$/.test(url) && m === 'PATCH') return o.patch ? o.patch(url, options) : response({ ...SEED, ...JSON.parse(options.body) });
    if (/\/captable\/record\/3\/classes$/.test(url) && m === 'POST') return o.created ? o.created(url, options) : response({ ...JSON.parse(options.body), uid: 'c9' }, 201);
    if (/\/captable\/record\/3\/currency$/.test(url) && m === 'PUT') return response({ code: JSON.parse(options.body).currency, source: 'set' });
    if (url.includes('/captable/equity-plan')) return response({ scope: { kind: 'venture', project_id: 3 }, pools: [], grants: [], elections: { available: true, rows: [] }, summary: {} });
    if (url.includes('/captable/record/3')) return response(withCapabilities(o.record || RECORD, o.user || OWNER, o.grants || GRANTS));
    if (url.includes('/captable/access/3/grants')) return response(o.grants || GRANTS);
    if (/\/projects\/3(\?|$)/.test(url)) return response({ id: 3, uid: 'p-3' });
    if (url.includes('/data-room/p-3')) return response({ files: [] });
    if (url.includes('/auth/me')) return response(o.user || OWNER);
    return response({});
  };
}

async function mounted(url, o = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const requests = [];
  const handle = handlerFor(o);
  globalThis.fetch = async (u, options = {}) => { requests.push([String(u), options.method || 'GET', options.body]); return handle(String(u), options); };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  localStorage.setItem('user', JSON.stringify(o.user || OWNER));
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const node = create(tag); node.querySelector = () => null; node.querySelectorAll = () => []; node.focus = () => {}; node.children = []; return node; };
  document.body.style = { overflow: 'auto', paddingRight: '' };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(Routes, null,
    h(Route, { path: '/raise/cap-table/proposal/:proposal', element: h(CycleRoute, { cycle: 'raise', slug: 'cap-table', capTableProposal: true }) }),
    h(Route, { path: '/raise/:slug', element: h(CycleRoute, { cycle: 'raise' }) }),
    h(Route, { path: '/raise/:slug/new', element: h(CycleRoute, { cycle: 'raise', adding: true }) }),
    h(Route, { path: '/raise/:slug/:id', element: h(CycleRoute, { cycle: 'raise', record: true }) }),
  )))));
  const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join(' ') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  return {
    all, by: (id) => all(id)[0], props, ids: () => nodes().map((n) => props(n)['data-testid']).filter(Boolean),
    labelled: (label) => nodes().find((n) => props(n)['aria-label'] === label),
    text: (n) => { assert.ok(n, 'no such node'); return text(n).replace(/\s+/g, ' ').trim(); },
    async press(node) { assert.ok(node, 'no such node'); await act(async () => { await props(node).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); await flush(); },
    async change(node, value) { assert.ok(node, 'no such node'); await act(async () => { props(node).onChange?.({ target: { value } }); }); await flush(); },
    posted: (re) => requests.filter(([u, m]) => re.test(u) && m !== 'GET').map(([u, , b]) => [u, b ? JSON.parse(b) : null]),
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

const failure = (status, code, extra = {}) => () => {
  const body = { error: code, code, message: 'The Worker’s sentence.', ...extra };
  return response(body, status);
};

// ─────────────────────────────────────────────────────────── the model

test('a price is kept to six decimals by string arithmetic, and a blank one is Not recorded, never 0', () => {
  assert.equal(microsFromText('1.25'), 1250000);
  assert.equal(microsFromText('0.000001'), 1);
  assert.equal(microsFromText('0.1'), 100000, '0.1 is 100000 micros, with no float rounding');
  assert.equal(microsFromText(''), null);
  assert.equal(microsFromText('1.2345678'), undefined, 'seven decimals is not a price');
  assert.equal(microsFromText('-1'), undefined);
  assert.equal(textFromMicros(1250000), '1.25');
  assert.equal(textFromMicros(100), '0.0001');
  assert.equal(textFromMicros(null), '');
});

test('Add a class: the kind first, then the fields; a blank count or price is left out of the body', () => {
  assert.equal(classBody(emptyClassForm()).field, 'kind');
  assert.equal(classBody(emptyClassForm('common')).field, 'name');
  assert.deepEqual(classBody({ ...emptyClassForm('common'), name: ' Common ' }).body, { kind: 'common', name: 'Common' });
  assert.deepEqual(classBody({ ...emptyClassForm('preferred'), name: 'Series A', authorized: '1,000,000', price: '2.5', multiple: '1.5', participating: true, ratio: '1' }).body,
    { kind: 'preferred', name: 'Series A', authorized_shares: 1000000, price_per_share_micros: 2500000, liquidation_multiple_bps: 15000, participating: true, conversion_ratio: 1 });
  assert.equal(classBody({ ...emptyClassForm('common'), name: 'X', authorized: '1.5' }).field, 'authorized');
  assert.equal(classBody({ ...emptyClassForm('preferred'), name: 'X', ratio: '0' }).field, 'ratio');
  assert.equal(classBody({ ...emptyClassForm('common'), name: 'X' }, { admin: true }).field, 'reason', 'an admin gives the reason the founder reads');
  assert.equal(classBody({ ...emptyClassForm('common'), name: 'X', reason: 'too short' }, { admin: true }).field, 'reason');
  assert.equal(classBody({ ...emptyClassForm('common'), name: 'X', reason: 'Fixing the class name per the charter.' }, { admin: true }).body.reason, 'Fixing the class name per the charter.');
});

test('Edit a class sends only what changed, never its kind, and names the changed fields', () => {
  const form = classFormFrom(SEED);
  assert.equal(form.price, '1.25');
  assert.equal(classBody(form, { original: SEED }).sentence, 'Nothing has changed.');
  const out = classBody({ ...form, price: '1.5', authorized: '' }, { original: SEED });
  assert.deepEqual(out.body, { authorized_shares: null, price_per_share_micros: 1500000 });
  assert.deepEqual(out.changed, ['Authorized shares', 'Price per share']);
  assert.ok(!('kind' in out.body));
  assert.match(issuedNote({ ...SEED, issued: 500000 }), /500,000 shares are already recorded/);
  assert.match(issuedNote(SEED), /cannot be counted/, 'no count read is not 0 shares');
  assert.match(classPreview({ ...form, participating: true }, 'EUR'), /Preferred · Series Seed Preferred · 2,000,000 authorized · EUR 1.25 a share · 1×, participating/);
});

test('the currency line says whether anyone set it, and a currency change lists the priced classes', () => {
  assert.equal(currencyLine(RECORD).text, 'Currency: USD (default, not set)');
  assert.equal(currencyLine({ currency: { code: 'EUR', source: 'set' } }).text, 'Currency: EUR (set)');
  assert.equal(currencyLine({}).text, 'Currency: unavailable');
  assert.deepEqual(pricedClasses(RECORD).map((c) => c.uid), ['c1', 'c2']);
  assert.deepEqual(currencyBody('eur').body, { code: 'EUR', reason: null });
  assert.equal(currencyBody('EURO').field, 'currency');
  assert.equal(currencyBody('EUR', { admin: true, reason: 'short' }).field, 'reason');
});

test('each refusal lands on its field (RA-54)', () => {
  assert.equal(refusalField({ status: 409, data: { code: 'class_name_taken' } }), 'name');
  assert.equal(refusalField({ status: 400, data: { code: 'bad_price_per_share_micros', field: 'price_per_share_micros' } }), 'price');
  assert.equal(refusalField({ status: 400, data: { code: 'bad_currency' } }), 'currency');
  assert.equal(refusalField({ status: 400, data: { code: 'reason_required' } }), 'reason');
  assert.equal(refusalField({ status: 403, data: { code: 'owner_records' } }), null, 'a refusal of the person stays under the buttons');
  assert.equal(refusalField({ status: 404, data: { code: 'unknown_class' } }), null);
});

test('who writes: the owner and an admin on the plan; a co-founder reads; below the plan nobody writes', () => {
  const standing = (caps) => recordStanding({ status: 'ready', data: { capabilities: caps } });
  assert.equal(classStanding(standing({ record: true, propose: true, plan: true })).writes, true);
  assert.deepEqual(classStanding(standing({ record: true, correct: true, admin_reason_required: true, plan: true })), { writes: true, admin: true, plan: true });
  assert.equal(classStanding(standing({ propose: true, plan: true })).writes, false, 'a co-founder reads');
  assert.equal(classStanding(standing({ record: true, plan: false })).writes, false, 'below the plan');
});

test('By class lists the record’s classes when the counts cannot be made, and Holders is never a guessed 0', () => {
  const negative = { ...RECORD, by_class: { available: false, reason: 'negative_balance', sentence: 'A class would hold fewer than 0 shares.' }, by_holder: { available: false, reason: 'negative_balance' } };
  const v = byClass(negative);
  assert.equal(v.available, true);
  assert.equal(v.counted, false);
  assert.deepEqual(v.rows.map((r) => [r.name, r.issued, r.holders]), [['Common', 'Cannot be counted', 'Cannot be counted'], ['Series Seed Preferred', 'Cannot be counted', 'Cannot be counted'], ['Options', 'Cannot be counted', 'Cannot be counted']]);
  const noHolders = byClass({ ...RECORD, by_holder: { available: false, reason: 'unreadable' } });
  assert.deepEqual(noHolders.rows.map((r) => r.holders), ['Cannot be counted', 'Cannot be counted', 'Cannot be counted']);
  assert.deepEqual(byClass(RECORD).rows.map((r) => r.holders), ['1', '1', '0'], 'a counted class with no holder is 0');
  assert.equal(byClass({ ...negative, classes: { available: true, rows: [] } }).available, false);
});

test('the import offers Add this class for a class the record does not hold', () => {
  const parsed = { headers: ['Holder', 'Class', 'Shares', 'Date'], rows: [['Synthetic Angel', 'Series A Preferred', '1000', '2026-10-01']] };
  const [r] = preview(parsed, { holder: 0, class: 1, shares: 2, date: 3 }, RECORD);
  assert.equal(r.tone, 'red');
  assert.deepEqual(r.missingClass, { name: 'Series A Preferred', kind: null });
});

// ─────────────────────────────────────────────────────────── the page

test('By class: Add a class is the one primary, the row menu has Edit and a disabled Remove, and the currency line has Change', async () => {
  const v = await mounted('/raise/cap-table?project_id=3');
  try {
    await v.press(v.by('captable-view-class'));
    assert.equal(v.text(v.by('captable-currency-line')), 'Currency: USD (default, not set) Change');
    assert.ok(v.by('captable-class-add'));
    await v.press(v.all('captable-class-menu')[1]);
    const remove = v.by('captable-class-remove');
    assert.equal(v.props(remove).disabled, true);
    assert.equal(v.text(v.by('captable-class-remove-note')), 'A class cannot be removed yet.', 'the canvas words (RA-49)');
    await v.press(v.by('captable-class-edit'));
    assert.match(v.text(v.by('captable-class-kind-locked')), /Preferred/);
    assert.match(v.text(v.by('captable-class-issued-note')), /500,000 shares are already recorded/);
    await v.change(v.labelled('Price per share'), '1.5');
    assert.equal(v.text(v.by('captable-class-changed')), 'You are changing: Price per share.');
    await v.press(v.by('captable-class-dialog-go'));
    assert.deepEqual(v.posted(/\/classes\//).map(([u, b]) => [u.replace(/^.*\/captable/, '/captable'), b]), [['/captable/record/3/classes/c2', { price_per_share_micros: 1500000 }]]);
    assert.equal(v.by('captable-class-dialog'), undefined, 'the sheet closes on save');
  } finally { await v.close(); }
});

test('Add a class: the kind first, then the fields; a taken name sits under Name', async () => {
  const v = await mounted('/raise/cap-table?project_id=3', { created: failure(409, 'class_name_taken') });
  try {
    await v.press(v.by('captable-view-class'));
    await v.press(v.by('captable-class-add'));
    assert.equal(v.props(v.by('captable-class-dialog-go')).disabled, true, 'nothing to add before the kind');
    assert.equal(v.labelled('Name'), undefined, 'the fields follow the kind');
    await v.press(v.by('captable-class-kind-common'));
    await v.change(v.labelled('Name'), 'Common');
    await v.press(v.by('captable-class-dialog-go'));
    assert.deepEqual(v.posted(/\/classes$/).map(([, b]) => b), [{ kind: 'common', name: 'Common' }]);
    assert.equal(v.text(v.by('captable-class-name-error')), 'This venture already has a class by that name.');
    assert.equal(v.by('captable-class-dialog-refusal'), undefined, 'the refusal is on its field, not under the buttons');
  } finally { await v.close(); }
});

test('a refusal of the person stays under the buttons in the page’s words', async () => {
  const v = await mounted('/raise/cap-table?project_id=3', { created: failure(403, 'owner_records') });
  try {
    await v.press(v.by('captable-view-class'));
    await v.press(v.by('captable-class-add'));
    await v.press(v.by('captable-class-kind-common'));
    await v.change(v.labelled('Name'), 'Common B');
    await v.press(v.by('captable-class-dialog-go'));
    assert.equal(v.text(v.by('captable-class-dialog-refusal')), 'Only the owner changes the share classes. A co-founder reads them.');
  } finally { await v.close(); }
});

test('the currency sheet lists each priced class with Edit and sets the code', async () => {
  const v = await mounted('/raise/cap-table?project_id=3');
  try {
    await v.press(v.by('captable-view-class'));
    await v.press(v.by('captable-currency-change'));
    assert.equal(v.all('captable-currency-priced-row').length, 2);
    await v.change(v.labelled('Currency'), 'eur');
    await v.press(v.by('captable-currency-dialog-go'));
    assert.deepEqual(v.posted(/\/currency$/).map(([, b]) => b), [{ currency: 'EUR' }]);
  } finally { await v.close(); }
});

test('an admin’s class change carries the reason the founder reads', async () => {
  const v = await mounted('/raise/cap-table?project_id=3', { user: ADMIN });
  try {
    await v.press(v.by('captable-view-class'));
    await v.press(v.by('captable-class-add'));
    await v.press(v.by('captable-class-kind-option_pool'));
    await v.change(v.labelled('Name'), 'Plan B');
    await v.press(v.by('captable-class-dialog-go'));
    assert.equal(v.text(v.by('captable-class-reason-error')), 'The reason the founder reads is 10 to 500 characters.');
    assert.equal(v.posted(/\/classes$/).length, 0, 'nothing is sent without it');
    await v.change(v.labelled('Reason the founder will see'), 'Adding the board-approved pool.');
    await v.press(v.by('captable-class-dialog-go'));
    assert.deepEqual(v.posted(/\/classes$/).map(([, b]) => b), [{ kind: 'option_pool', name: 'Plan B', reason: 'Adding the board-approved pool.' }]);
  } finally { await v.close(); }
});

test('a co-founder reads the classes: no Add, no menu, no Change', async () => {
  const v = await mounted('/raise/cap-table?project_id=3', { grants: { ...GRANTS, can_change: false } });
  try {
    await v.press(v.by('captable-view-class'));
    assert.equal(v.by('captable-class-add'), undefined);
    assert.equal(v.by('captable-class-menu'), undefined);
    assert.equal(v.by('captable-currency-change'), undefined);
    assert.ok(v.by('captable-class-readonly'));
  } finally { await v.close(); }
});

test('Record an issuance opens the same sheet and returns with the new class chosen', async () => {
  const v = await mounted('/raise/cap-table/new?project_id=3');
  try {
    await v.press(v.by('captable-record-add-class-common'));
    assert.ok(v.by('captable-class-dialog'));
    await v.change(v.labelled('Name'), 'Common B');
    await v.press(v.by('captable-class-dialog-go'));
    assert.ok(v.by('captable-record-dialog'), 'back on Record an issuance');
    assert.equal(v.props(v.labelled('Class')).value, 'c9', 'with the new class chosen');
  } finally { await v.close(); }
});

test('the source wires the three sheets and keeps the dead ends closed', () => {
  const overview = read('frontend/src/pages/raise/captable/CapTableOverview.jsx');
  assert.match(overview, /captable-from-model-set-usd/, 'FromModel’s USD note has a way back');
  assert.match(read('frontend/src/pages/raise/captable/OptionPoolTab.jsx'), /captable-pool-add/);
  assert.match(read('frontend/src/pages/raise/captable/ImportExportTab.jsx'), /captable-sheet-add-class/);
  assert.doesNotMatch(read('frontend/src/pages/raise/captable/IssuanceDialogs.jsx'), /'No share class is recorded yet\.'/);
  // The By class table's sr-only "Actions" header is absolutely positioned. Its scroll wrapper must be its containing
  // block, or the label escapes the wrapper and the whole page scrolls sideways at 390 (measured: 779 px wide).
  const byClass = overview.slice(overview.indexOf('testId="captable-by-class"'), overview.indexOf('<span className="sr-only">Actions</span>'));
  assert.match(byClass, /<div className="relative overflow-x-auto">\s*\{classes\.counted === false/, 'the By class scroll wrapper is `relative`');
});
