// D9797 (#9797, GR-51 to GR-57) — correcting a sent update as its next version: the sheet's body (only what
// changed, KPI values as the update keeps them, the reason and the version it was opened on), saving that sends
// nothing, Send the correction over the existing send with its counts, the refusals that keep the edit, the
// version history read alone, and a reader's "Corrected" view with Metrics as sent. Every name and figure is
// synthetic; fixtures follow routes/portfolio_updates.ts and services/updateLifecycle.ts.
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { renderedText } from './_renderedText.mjs';
import SentUpdatePage, { SentUpdateView } from '../src/pages/founder/SentUpdatePage.jsx';
import {
  CHANGED_WORDS, SHARE_DENIED, correctionBody, correctionForm, refusalOf, sendOutcome, versionItems, wasLine,
} from '../src/pages/founder/correctionModel.js';

const h = React.createElement;
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

const DETAIL = {
  id: 7, uid: 'u-7', project_id: 3, title: 'Update · July 2026', body: 'July was our best month yet.', period: 'Jul 2026',
  kpis: { customers: 196, mrr: 18400 }, figures: [{ key: 'mrr', label: 'MRR' }, { key: 'customers', label: 'Customers' }],
  status: 'submitted', version: 1, published_at: '2026-08-12T09:00:00Z',
};
const V1 = { uid: 'v1', version: 1, title: 'Update · July 2026', published_at: '2026-08-12T09:00:00Z', correction_reason: null, published_by: { user_id: 2, name: 'Synthetic Founder' } };
const V2 = { uid: 'v2', version: 2, title: 'Update · July 2026', published_at: '2026-08-18T09:00:00Z', correction_reason: 'Customers were 192 after a refund', published_by: { user_id: 2, name: 'Synthetic Founder' } };
const PAGE = {
  uid: 'u-7', title: 'Update · July 2026', sent_at: '2026-08-12T09:00:00Z', sent_to: { investors: 4, team: 2, network: 0 },
  metrics: [{ key: 'mrr', label: 'MRR', value: 18400, unit: 'usd', source: 'Stripe', as_of: '2026-07-31' }],
  recipients: [{ audience: 'investor', label: 'Synthetic Angel', opened_at: '2026-08-13T09:00:00Z' }], asks: [], reminders_readable: true,
};
const READER_PAGE = { ...PAGE, recipients: undefined };

// ─────────────────────────────────────────────────────────── the model

test('a correction sends only what changed, the KPI values as the update keeps them, and the version it was opened on', () => {
  const form = { ...correctionForm(DETAIL), kpis: { customers: '192', mrr: '18,400' }, reason: '  Customers were 192 after a refund  ' };
  const out = correctionBody(form, DETAIL);
  assert.equal(out.ok, true);
  assert.deepEqual(out.body, { kpis: { customers: 192, mrr: 18400 }, correction_reason: 'Customers were 192 after a refund', expected_version: 1 });
  const blank = correctionBody({ ...correctionForm(DETAIL), kpis: { customers: '', mrr: '18400' } }, DETAIL);
  assert.deepEqual(blank.body.kpis, { mrr: 18400 }, 'a blank KPI is left out, so it reads Not recorded, never 0');
  const titled = correctionBody({ ...correctionForm(DETAIL), title: 'July update, corrected' }, DETAIL);
  assert.deepEqual(titled.body, { title: 'July update, corrected', expected_version: 1 }, 'an untouched KPI map is not sent');
});

test('the refusals that keep a correction from being sent: a long reason, a word for a number, nothing changed', () => {
  const long = correctionBody({ ...correctionForm(DETAIL), kpis: { customers: '192', mrr: '18400' }, reason: 'x'.repeat(291) }, DETAIL);
  assert.equal(long.ok, false);
  assert.equal(long.errors.correction_reason, 'A correction reason is at most 280 characters. Shorten it by 11.');
  const word = correctionBody({ ...correctionForm(DETAIL), kpis: { customers: 'about 190', mrr: '18400' } }, DETAIL);
  assert.equal(word.errors['kpi:customers'], 'Enter a number, or leave it blank for Not recorded.');
  assert.equal(correctionBody(correctionForm(DETAIL), DETAIL).errors.form, 'Nothing changed. Change a field to save version 2.');
  assert.equal(wasLine('customers', { kpis: { customers: '192' } }, DETAIL), 'Was 196 in version 1');
  assert.equal(wasLine('mrr', { kpis: { mrr: '18,400' } }, DETAIL), null, 'an unchanged value says nothing');
});

test('the history lists newest first, says who and why, and never leaves a gap blank', () => {
  const items = versionItems([V1, { ...V2, correction_reason: null, published_by: { user_id: 9, name: null } }], 2);
  assert.deepEqual(items.map((v) => [v.version, v.current, v.why, v.by]), [
    [2, true, 'No reason given', 'A former member'],
    [1, false, 'first sent', 'Synthetic Founder'],
  ]);
  assert.equal(items[0].date, '18 Aug 2026');
});

test('Send the correction reports the counts it was given, and never a count it was not', () => {
  assert.equal(sendOutcome({ version: 2, delivered: 5, not_delivered: 1 }), 'Version 2 sent · 5 delivered · 1 not delivered');
  assert.match(sendOutcome({ version: 2 }), /counts were not returned/);
  assert.deepEqual(refusalOf({ status: 409, code: 'changed_since_open' }), { at: 'form', text: CHANGED_WORDS, conflict: true });
  assert.equal(refusalOf({ status: 403, code: 'share_not_allowed' }).text, SHARE_DENIED);
  assert.deepEqual(refusalOf({ status: 400, field: 'audience', message: 'Nobody is in the audience you chose yet' }), { at: 'audience', text: 'Nobody is in the audience you chose yet' });
});

// ─────────────────────────────────────────────────────────── the page, drawn

const draw = (data, correction) => renderedText(renderToStaticMarkup(h(MemoryRouter, null, h(SentUpdateView, { data, correction }))));

test('a reader of a corrected update sees Corrected, the KPI values of version 2 and Metrics as sent; no Correct', () => {
  const text = draw(READER_PAGE, { detail: { ...DETAIL, version: 2, kpis: { customers: 192, mrr: 18400 } }, versions: { state: 'ready', items: [V1, V2] }, onCorrect: () => {} });
  assert.match(text, /Update · July 2026\s*↻ Corrected/);
  assert.match(text, /Version 2 · 18 Aug 2026 · by Synthetic Founder · reason ‘Customers were 192 after a refund’/);
  assert.match(text, /Corrected in version 2\s*Customers\s*192 · KPI value\s*MRR\s*18,400 · KPI value/);
  assert.match(text, /Metrics as sent/);
  assert.match(text, /Metrics as sent in version 1\. These stay as sent\./);
  assert.match(text, /◇ What changed/);
  assert.match(text, /◇ See version 1/);
  assert.doesNotMatch(text, /Correct this update/);
});

test('the history is read alone: Unavailable leaves the update reading; only version 1 says there are no corrections', () => {
  const down = draw(PAGE, { detail: DETAIL, versions: { state: 'unavailable', items: [] }, onCorrect: () => {} });
  assert.match(down, /Unavailable\. The version history could not be loaded\. The update above is unchanged\./);
  assert.match(down, /MRR/, 'the update still reads');
  assert.match(down, /Correct this update/);
  const one = draw(PAGE, { detail: DETAIL, versions: { state: 'ready', items: [V1] }, onCorrect: () => {} });
  assert.match(one, /No corrections\. Version 1 is what readers have\./);
  assert.doesNotMatch(one, /Corrected/);
  assert.match(draw(PAGE, { detail: DETAIL, versions: { state: 'loading' } }), /Loading versions/);
});

// ─────────────────────────────────────────────────────────── the page, used

async function mounted(o = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const requests = [];
  let detail = { ...DETAIL };
  let versions = [V1];
  globalThis.fetch = async (u, options = {}) => {
    const url = String(u);
    const m = options.method || 'GET';
    requests.push([url, m, options.body]);
    if (/\/portfolio-updates\/u-7$/.test(url) && m === 'PUT') {
      if (o.put) return o.put(url, options);
      const body = JSON.parse(options.body);
      detail = { ...detail, ...(body.kpis ? { kpis: body.kpis } : {}), version: detail.version + 1 };
      versions = [...versions, { ...V2, correction_reason: body.correction_reason ?? null }];
      return response(detail);
    }
    if (/\/portfolio-updates\/u-7\/send$/.test(url)) return o.send ? o.send(url, options) : response({ uid: 'u-7', version: detail.version, recipients: 6, delivered: 5, not_delivered: 1, states: {} });
    if (/\/portfolio-updates\/u-7\/versions$/.test(url)) return o.versionsDown ? response({ detail: 'Internal error' }, 500) : response({ uid: 'u-7', version: detail.version, items: versions });
    if (/\/portfolio-updates\/u-7\/page$/.test(url)) return response(PAGE);
    if (/\/portfolio-updates\/u-7$/.test(url)) return response(detail);
    return response({});
  };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const node = create(tag); node.querySelector = () => null; node.querySelectorAll = () => []; node.focus = () => {}; node.children = []; return node; };
  document.body.style = { overflow: 'auto', paddingRight: '' };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/updates/u-7'] }, h(Routes, null, h(Route, { path: '/updates/:uid', element: h(SentUpdatePage) })))));
  const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join(' ') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  return {
    by, props,
    text: (n) => { assert.ok(n, 'no such node'); return text(n).replace(/\s+/g, ' ').trim(); },
    async press(id) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => { await props(n).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); await flush(); },
    async pressTwice(id) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => { const e = { preventDefault() {}, stopPropagation() {} }; await Promise.all([props(n).onClick?.(e), props(n).onClick?.(e)]); }); await flush(); },
    async change(id, value) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => { props(n).onChange?.({ target: { value } }); }); await flush(); },
    sent: (re) => requests.filter(([u, m]) => re.test(u) && m !== 'GET').map(([u, m, b]) => [m, b ? JSON.parse(b) : null]),
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

test('saving writes version 2 and sends nothing; Send the correction sends once and says what it reached', async () => {
  const v = await mounted();
  try {
    await v.press('sent-correct');
    assert.ok(v.by('correct-sheet'), 'the sheet opens');
    assert.match(v.text(v.by('correct-stay')), /These stay as sent: Share an update’s metrics, highlights, lowlights, asks and audience\./);
    await v.change('correct-kpi-customers', '192');
    assert.equal(v.text(v.by('correct-was-customers')), 'Was 196 in version 1');
    await v.change('correct-reason', 'Customers were 192 after a refund');
    await v.press('correct-save');
    assert.deepEqual(v.sent(/portfolio-updates\/u-7$/), [['PUT', { kpis: { customers: 192, mrr: 18400 }, correction_reason: 'Customers were 192 after a refund', expected_version: 1 }]]);
    assert.deepEqual(v.sent(/\/send$/), [], 'saving sends nothing');
    assert.equal(v.by('correct-sheet'), undefined, 'the sheet closes on save');
    assert.equal(v.text(v.by('sent-correction-saved')), 'Version 2 saved. Nothing was sent.');
    assert.match(v.text(v.by('sent-correction-send')), /Send version 2 to the people version 1 was sent to\?.*Nothing is sent until you press Send the correction\./);
    assert.match(v.text(v.by('sent-corrected')), /Corrected/);
    await v.pressTwice('sent-correction-press');
    assert.equal(v.sent(/\/send$/).length, 1, 'a double press sends once');
    assert.equal(v.by('sent-correction-press'), undefined, 'nothing left to press once it is sent');
    assert.equal(v.text(v.by('sent-correction-result')), 'Version 2 sent · 5 delivered · 1 not delivered');
  } finally { await v.close(); }
});

test('an empty audience is refused in the Worker’s words and Send stays offered', async () => {
  const v = await mounted({ send: () => response({ detail: 'Nobody is in the audience you chose yet', field: 'audience' }, 400) });
  try {
    await v.press('sent-correct');
    await v.change('correct-kpi-customers', '192');
    await v.press('correct-save');
    await v.press('sent-correction-press');
    assert.equal(v.text(v.by('sent-correction-refused')), 'Nobody is in the audience you chose yet');
    assert.ok(v.by('sent-correction-press'), 'Send the correction is still offered');
  } finally { await v.close(); }
});

test('a version that landed first is a conflict in main’s words, and the edit is kept', async () => {
  const v = await mounted({ put: () => response({ detail: CHANGED_WORDS, code: 'changed_since_open' }, 409) });
  try {
    await v.press('sent-correct');
    await v.change('correct-kpi-customers', '192');
    await v.change('correct-reason', 'Customers were 192 after a refund');
    await v.press('correct-save');
    const refusal = v.text(v.by('correct-refusal'));
    assert.match(refusal, /This update changed since you opened it\. Reload it and try again\./);
    assert.match(refusal, /Your edit is kept here\./);
    assert.equal(v.props(v.by('correct-kpi-customers')).value, '192');
    assert.equal(v.props(v.by('correct-reason')).value, 'Customers were 192 after a refund');
    assert.ok(v.by('correct-review'));
    assert.deepEqual(v.sent(/\/send$/), []);
  } finally { await v.close(); }
});

test('a seat that may no longer share updates is told on the page, and Correct is no longer offered', async () => {
  const v = await mounted({ put: () => response({ detail: SHARE_DENIED, code: 'share_not_allowed' }, 403) });
  try {
    await v.press('sent-correct');
    await v.change('correct-kpi-customers', '192');
    await v.press('correct-save');
    assert.equal(v.text(v.by('sent-correct-denied')), SHARE_DENIED);
    assert.equal(v.by('sent-correct'), undefined);
    assert.equal(v.by('correct-sheet'), undefined);
  } finally { await v.close(); }
});

test('a history that cannot be read is Unavailable and the update still reads, with Correct offered', async () => {
  const v = await mounted({ versionsDown: true });
  try {
    assert.match(v.text(v.by('sent-versions-unavailable')), /The version history could not be loaded\. The update above is unchanged\./);
    assert.ok(v.by('sent-update-author'), 'the update reads');
    assert.ok(v.by('sent-correct'));
  } finally { await v.close(); }
});

test('the sheet keeps its fields inset: ui/Sheet.jsx adds no body padding of its own', () => {
  // A browser pass at 1440 and 390 found every field flush against the sheet's edges.
  const sheet = readFileSync('frontend/src/pages/founder/CorrectionSheet.jsx', 'utf8');
  const body = sheet.slice(sheet.indexOf('testId="correct-sheet"'), sheet.indexOf('<Field id={id(\'title\')}'));
  assert.match(body, /<div className="px-5 py-4" data-testid="correct-sheet-body">/);
});
