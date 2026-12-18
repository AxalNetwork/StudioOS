/**
 * D9785 (#9785) — HQ › Platform › Incidents, boards PL-17 to PL-20 of
 * `design/incoming/Platform v2 Capacity and Incidents Page.dc.html`.
 *
 *   · Publish and update go through the two-step check: the global StepUpModal, reached through `request()`'s 403
 *     `step_up_required`. A cancelled check publishes nothing and keeps every field.
 *   · An Admin who is not a Super Admin never sees Publish: the route is `hqOnly`, and a refused read draws the
 *     refusal with no Publish.
 *   · The preview matches `StatusPage.jsx`'s rendering, and the service rows follow the Worker's rule.
 *   · No edit or withdraw control exists (Q3 A), in the page or in the client.
 *   · A failed admin read shows Unreadable, never an empty list; Detected and Published are never added together.
 *
 * Synthetic titles and bracketed text only. Every read and write is a local stub; nothing leaves the process.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_incidents_console_9785.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import IncidentsConsole from '../src/pages/hq/IncidentsConsole.jsx';
import { platformIncidentsApi } from '../src/lib/api/platformIncidents.js';
import {
  draftSeverity, previewRows, publishCheck, publishedCount, reopens, updateCheck, writeFailure,
} from '../src/pages/hq/incidentsModel.js';

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const raw = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const NOW = Date.parse('2026-11-29T14:40:00Z');

/* ── sample payloads, shaped as the Worker sends them ─────────────────── */

const upd = (id, status, body, at) => ({ id, status, body, created_at: at, created_by: { id: 7, name: '[Ana Ruiz]' } });
const inc = (o) => ({ affected_services: [], resolved_at: null, created_by: { id: 7, name: '[Ana Ruiz]' }, updates: [], ...o });
const LIST = {
  window_days: 90,
  incidents: [
    inc({ id: 3, title: '[Sign-in emails delayed]', severity: 'major', status: 'identified', affected_services: ['Sign-in sessions'], created_at: '2026-11-28 16:40:00',
      updates: [upd(31, 'investigating', '[Some sign-in emails are late.]', '2026-11-28 16:40:00'), upd(32, 'identified', '[We found the cause.]', '2026-11-28 18:05:00')] }),
    inc({ id: 2, title: '[Slow dashboards]', severity: 'minor', status: 'investigating', created_at: '2026-11-27 09:14:00', created_by: null }),
    inc({ id: 1, title: '[Search results incomplete]', severity: 'minor', status: 'resolved', affected_services: ['Search'], created_at: '2026-11-12 10:02:00', resolved_at: '2026-11-12 13:20:00',
      updates: [upd(11, 'resolved', '[Search is complete again.]', '2026-11-12 13:20:00')] }),
  ],
};
const SUMMARY = {
  health: {
    state: 'degraded',
    detected: [
      { key: 'k1', kind: 'webhook', severity: 'critical', title: 'The [payment] webhook refused 12 deliveries in a row', since: '2026-11-29T13:40:00Z', remediation: { surface: { href: '/admin/platform/payments', label: 'Webhooks' } } },
      { key: 'k2', kind: 'dlq', severity: 'medium', title: '12 dead letters are waiting', since: '2026-11-29T13:58:00Z' },
    ],
    unknown: [], not_detected: [], published: { available: true, count: 2, window_days: 7 },
  },
};
const SERVICES = { services: [{ name: 'API and database', status: 'operational' }, { name: 'Sign-in sessions', status: 'degraded' }, { name: 'Search', status: 'operational' }] };

/* ── the harness: a stub fetch, the real `request()`, a router ─────────── */

async function mount({ routes = [] } = {}) {
  const restoreDoc = installDocument('', { focus: true });
  const listeners = new Map();
  const prevDispatch = globalThis.dispatchEvent;
  globalThis.addEventListener = (t, fn) => { listeners.set(t, [...(listeners.get(t) || []), fn]); };
  globalThis.removeEventListener = (t, fn) => { listeners.set(t, (listeners.get(t) || []).filter((f) => f !== fn)); };
  globalThis.dispatchEvent = (ev) => { for (const fn of listeners.get(ev.type) || []) fn(ev); return true; };
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, o = {}) => {
    const path = String(u); const method = o.method || 'GET'; const body = o.body ? JSON.parse(o.body) : null;
    calls.push({ path, method, body });
    for (const [re, answer] of routes) if (re.test(`${method} ${path}`)) return answer(path, body, calls);
    return json({ detail: 'no stub' }, 500);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/admin/platform/incidents'] }, h(IncidentsConsole, { now: NOW }))));
  await settle();
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
  return {
    calls, by, all, nodes, props, settle, listeners, text: (n) => text(n ?? document.body),
    press: async (n) => { assert.ok(n, 'no such node'); await act(async () => { await props(n).onClick?.({ preventDefault() {}, currentTarget: n }); }); await settle(); },
    change: async (n, value) => { assert.ok(n, 'no such node'); await act(async () => { props(n).onChange?.({ target: { value } }); }); await settle(); },
    async unmount() {
      await act(async () => root.unmount());
      globalThis.fetch = previous; globalThis.dispatchEvent = prevDispatch; restoreDoc();
    },
  };
}

const R_LIST = [/GET \/api\/admin\/platform\/incidents$/, () => json(LIST)];
const R_SUMMARY = [/GET \/api\/admin\/platform\/summary$/, () => json(SUMMARY)];
const R_SERVICES = [/GET \/api\/public\/status$/, () => json(SERVICES)];
const PUBLISH = /POST \/api\/public\/status\/incidents$/;
const UPDATE = /POST \/api\/public\/status\/incidents\/(\d+)\/updates$/;

/* ── reads and states ──────────────────────────────────────────────────── */

test('Detected and Published are drawn apart: severity words, open first, resolved behind its disclosure, the 7-day count', async () => {
  const m = await mount({ routes: [R_LIST, R_SUMMARY] });
  try {
    const rows = m.all('inc-detected-row');
    assert.deepEqual(rows.map((r) => m.props(r)['data-severity']), ['Critical', 'Medium']);
    assert.equal(m.all('inc-detected-eadwyn').length, 1, 'Draft with Eadwyn sits on the Critical row only');
    assert.equal(m.props(m.by('inc-detected-eadwyn'))['aria-disabled'], 'true', 'Eadwyn is ◇ until #5130: never a working control');
    assert.match(m.text(m.by('inc-count')), /^2 published in the last 7 days, entered by hand$/);
    assert.deepEqual(m.all('inc-card').map((c) => m.props(c)['data-id']), [3, 2], 'only open incidents before the disclosure');
    assert.match(m.text(m.by('inc-resolved-toggle')), /Resolved, last 90 days \(1\)/);
    await m.press(m.by('inc-resolved-toggle'));
    assert.deepEqual(m.all('inc-card').map((c) => m.props(c)['data-id']), [3, 2, 1]);
    assert.ok(m.by('inc-card-no-update'), 'a card with no update says No update posted yet');
    assert.match(m.text(m.all('inc-card')[1]), /by Not recorded/, 'a missing publisher is Not recorded, never blank');
    assert.match(m.text(m.all('inc-card')[0]), /by \[Ana Ruiz\]/);
    const status = m.by('inc-view-status');
    assert.equal(m.props(status).href, '/status');
    assert.equal(m.props(status).target, '_blank');
    assert.match(m.text(status), /opens in a new tab/);
  } finally { await m.unmount(); }
});

test('a failed admin read is Unreadable with Try again, never an empty list; Detected and Publish stay', async () => {
  let fail = true;
  const m = await mount({ routes: [[/GET \/api\/admin\/platform\/incidents$/, () => (fail
    ? json({ detail: 'The published incidents could not be read. This is not an empty list; try again.', code: 'incidents_unreadable' }, 503)
    : json(LIST))], R_SUMMARY] });
  try {
    assert.ok(m.by('inc-unreadable'));
    assert.ok(m.by('inc-count-unreadable'), 'the count says it is not 0');
    assert.equal(m.by('inc-empty'), undefined, 'never the empty state');
    assert.equal(m.all('inc-card').length, 0);
    assert.ok(m.by('inc-publish'), 'Publish stays available');
    assert.equal(m.all('inc-detected-row').length, 2, 'Detected still shows');
    fail = false;
    const retry = m.nodes().find((n) => n.tagName === 'BUTTON' && m.text(n) === 'Try again' && m.by('inc-unreadable').contains(n));
    await m.press(retry);
    assert.equal(m.all('inc-card').length, 2);
  } finally { await m.unmount(); }
});

test('an empty published list says what it does not mean; a failed detected read is not "nothing detected"', async () => {
  const m = await mount({ routes: [[/GET \/api\/admin\/platform\/incidents$/, () => json({ window_days: 90, incidents: [] })], [/GET \/api\/admin\/platform\/summary$/, () => json({ detail: 'down' }, 500)]] });
  try {
    assert.match(m.text(m.by('inc-empty')), /No incident has been published in the last 90 days\..*says nothing about whether anything went wrong/);
    assert.ok(m.by('inc-detected-unreadable'));
    assert.equal(m.by('inc-detected-none'), undefined);
    assert.match(m.text(m.by('inc-count')), /^0 published/, 'a read that answered empty is a real 0');
  } finally { await m.unmount(); }
});

test('an Admin who is not a Super Admin never sees Publish; a branch says HQ only', async () => {
  for (const [detail, kind] of [['Super Admin only', 'admin'], ['HQ only', 'branch']]) {
    const m = await mount({ routes: [[/GET \/api\/admin\/platform\/incidents$/, () => json({ detail }, 403)], R_SUMMARY] });
    try {
      assert.ok(m.by('inc-refused'), kind);
      assert.equal(m.by('inc-publish'), undefined, `${kind}: no Publish`);
      assert.equal(m.all('inc-detected-row').length, 0, `${kind}: nothing else drawn`);
      assert.match(m.text(m.by('inc-refused')), kind === 'branch' ? /HQ only/ : /for HQ Super Admins/);
    } finally { await m.unmount(); }
  }
  const route = raw('frontend/src/routes/hqIncidents.jsx');
  assert.match(route, /path="\/admin\/platform\/incidents" element=\{guard\(\['admin'\], hqOnly\(<IncidentsConsole \/>\)\)\}/, 'the route is hqOnly');
});

/* ── publish ───────────────────────────────────────────────────────────── */

test('publish goes through the two-step check and is retried once it passes; a Critical draft marks its services Outage', async () => {
  let n = 0;
  const m = await mount({ routes: [R_LIST, R_SUMMARY, R_SERVICES, [PUBLISH, () => { n += 1; return n === 1 ? json({ detail: 'Step-up required', code: 'step_up_required' }, 403) : json({ ok: true, id: 4 }); }]] });
  try {
    let asked = 0;
    m.listeners.set('studioos:step_up_required', [(ev) => { asked += 1; ev.detail.ack = true; setTimeout(() => ev.detail.done(true), 0); }]);
    await m.press(m.by('inc-detected-draft'));
    assert.ok(m.by('inc-publish-sheet'));
    assert.match(m.text(m.by('inc-publish-from')), /The \[payment\] webhook refused/);
    assert.equal(m.props(m.by('inc-publish-title')).value, '', 'the internal title is never copied into public wording');
    assert.equal(m.props(m.by('inc-publish-severity-critical'))['aria-checked'], true, 'Critical drafts to Critical');
    await m.press(m.by('inc-publish-review'));
    assert.match(m.text(m.by('inc-publish-sheet')), /Give the incident a title\./, 'no title, no confirm');
    assert.equal(m.by('inc-publish-confirm'), undefined);
    await m.change(m.by('inc-publish-title'), '[Checkout confirmations delayed]');
    const tick = m.nodes().find((x) => x.tagName === 'INPUT' && x.type === 'checkbox' && m.text(x.parentNode).includes('API and database'));
    await act(async () => { m.props(tick).onChange({ target: { checked: true } }); }); await m.settle();
    assert.match(m.text(m.by('inc-preview-rows')), /API and database\s*Operational → Outage/);
    await m.press(m.by('inc-publish-review'));
    assert.match(m.text(m.by('inc-publish-confirm')), /It cannot be edited or withdrawn; a correction is a new update\./);
    assert.match(m.text(m.by('inc-confirm-changes')), /API and database → Outage/);
    assert.equal(m.calls.filter((c) => PUBLISH.test(`${c.method} ${c.path}`)).length, 0, 'nothing is sent before Publish');
    await m.press(m.by('inc-publish-confirm-go'));
    assert.equal(asked, 1, 'the step-up was asked for');
    const sent = m.calls.filter((c) => PUBLISH.test(`${c.method} ${c.path}`));
    assert.equal(sent.length, 2, 'the refused write and its one retry');
    assert.deepEqual(sent[1].body, { title: '[Checkout confirmations delayed]', severity: 'critical', status: 'investigating', affected_services: ['API and database'] });
    assert.equal(m.by('inc-publish-sheet'), undefined);
    assert.match(m.text(m.by('inc-toast')), /Published\. API and database now shows Outage on the status page\./);
  } finally { await m.unmount(); }
});

test('a cancelled two-step check publishes nothing and keeps every field; a 500 says nothing is on the status page', async () => {
  let answer = () => json({ detail: 'Step-up required', code: 'step_up_required' }, 403);
  const m = await mount({ routes: [R_LIST, R_SUMMARY, R_SERVICES, [PUBLISH, () => answer()]] });
  try {
    m.listeners.set('studioos:step_up_required', [(ev) => { ev.detail.ack = true; setTimeout(() => ev.detail.done(false), 0); }]);
    await m.press(m.by('inc-publish'));
    await m.change(m.by('inc-publish-title'), '[Slow uploads]');
    await m.change(m.by('inc-publish-update'), '[Uploads are slower than usual.]');
    await m.press(m.by('inc-publish-review'));
    await m.press(m.by('inc-publish-confirm-go'));
    assert.match(m.text(m.by('inc-publish-banner')), /Not published\. The two-step check was not completed\./);
    assert.equal(m.props(m.by('inc-publish-title')).value, '[Slow uploads]');
    assert.equal(m.props(m.by('inc-publish-update')).value, '[Uploads are slower than usual.]');
    answer = () => json({ detail: 'boom' }, 500);
    await m.press(m.by('inc-publish-review'));
    await m.press(m.by('inc-publish-confirm-go'));
    assert.match(m.text(m.by('inc-publish-banner')), /Not published\. Nothing is on the status page\.Every field is kept\./);
    assert.ok(m.by('inc-publish-sheet'), 'the sheet stays open');
    answer = () => json({ detail: 'Super Admin only' }, 403);
    await m.press(m.by('inc-publish-review'));
    await m.press(m.by('inc-publish-confirm-go'));
    assert.match(m.text(m.by('inc-publish-banner')), /Publishing to the status page is for HQ Super Admins\./);
  } finally { await m.unmount(); }
});

/* ── update and resolve ────────────────────────────────────────────────── */

test('an update goes through the step-up; a non-resolved status on a resolved incident warns it reopens; a missing text is refused', async () => {
  let n = 0;
  const m = await mount({ routes: [R_LIST, R_SUMMARY, [UPDATE, () => { n += 1; return n === 1 ? json({ detail: 'Step-up required', code: 'step_up_required' }, 403) : json({ ok: true }); }]] });
  try {
    let asked = 0;
    m.listeners.set('studioos:step_up_required', [(ev) => { asked += 1; ev.detail.ack = true; setTimeout(() => ev.detail.done(true), 0); }]);
    await m.press(m.by('inc-resolved-toggle'));
    const resolved = m.all('inc-card').find((c) => m.props(c)['data-status'] === 'resolved');
    await m.press(m.all('inc-card-update')[m.all('inc-card').indexOf(resolved)]);
    assert.equal(m.by('inc-update-reopen'), undefined, 'Resolved on a resolved incident does not warn');
    await m.press(m.by('inc-update-status-investigating'));
    assert.match(m.text(m.by('inc-update-reopen')), /reopens this incident in public.*Search shows Degraded on \/status/);
    await m.press(m.by('inc-update-post'));
    assert.match(m.text(m.by('inc-update-sheet')), /Write the update\. It is what the public reads\./);
    assert.equal(m.calls.filter((c) => UPDATE.test(`${c.method} ${c.path}`)).length, 0);
    await m.change(m.by('inc-update-text'), '[Some searches are incomplete again.]');
    await m.press(m.by('inc-update-post'));
    assert.equal(asked, 1);
    const sent = m.calls.filter((c) => UPDATE.test(`${c.method} ${c.path}`));
    assert.equal(sent.length, 2);
    assert.match(sent[1].path, /\/incidents\/1\/updates$/);
    assert.deepEqual(sent[1].body, { status: 'investigating', body: '[Some searches are incomplete again.]' });
    assert.match(m.text(m.by('inc-toast')), /Update posted/);
  } finally { await m.unmount(); }
});

test('resolving says the services return to their probed state; a 404 and a refusal keep the sheet with their sentence', async () => {
  let answer = () => json({ detail: 'No published incident has that id. Nothing was written.', code: 'incident_not_found' }, 404);
  const m = await mount({ routes: [R_LIST, R_SUMMARY, [UPDATE, () => answer()]] });
  try {
    await m.press(m.all('inc-card-update')[0]);
    await m.press(m.by('inc-update-status-resolved'));
    assert.ok(m.by('inc-update-resolve-note'));
    assert.match(m.text(m.by('inc-update-post')), /Resolve incident/);
    await m.change(m.by('inc-update-text'), '[Sign-in emails arrive on time again.]');
    await m.press(m.by('inc-update-post'));
    assert.match(m.text(m.by('inc-update-banner')), /Not resolved\. This incident is no longer listed\./);
    answer = () => json({ detail: 'Super Admin only' }, 403);
    await m.press(m.by('inc-update-post'));
    assert.match(m.text(m.by('inc-update-banner')), /Not resolved\. Resolving is for HQ Super Admins\./);
    assert.equal(m.props(m.by('inc-update-text')).value, '[Sign-in emails arrive on time again.]');
  } finally { await m.unmount(); }
});

/* ── no edit or withdraw (Q3 A) ────────────────────────────────────────── */

test('no edit or withdraw control exists, in the page or the client (Q3 A)', async () => {
  const m = await mount({ routes: [R_LIST, R_SUMMARY] });
  try {
    await m.press(m.by('inc-resolved-toggle'));
    const labels = m.nodes().filter((n) => n.tagName === 'BUTTON' || n.tagName === 'A').map((n) => m.text(n));
    assert.ok(labels.length > 5);
    for (const l of labels) assert.doesNotMatch(l, /\b(edit|withdraw|delete|remove|unpublish)\b/i, l);
  } finally { await m.unmount(); }
  assert.deepEqual(Object.keys(platformIncidentsApi).sort(), ['detected', 'list', 'publish', 'services', 'update']);
  assert.doesNotMatch(raw('frontend/src/lib/api/platformIncidents.js'), /method: '(PUT|PATCH|DELETE)'/);
});

/* ── the preview is StatusPage's card ─────────────────────────────────── */

test("the preview draws the incident as StatusPage.jsx does: its severity pills, its Status line, its update list", () => {
  const status = raw('frontend/src/pages/StatusPage.jsx');
  const page = raw('frontend/src/pages/hq/IncidentsConsole.jsx');
  for (const [k, cls] of [['minor', 'bg-amber-100 text-amber-800'], ['major', 'bg-orange-100 text-orange-800'], ['critical', 'bg-red-100 text-red-800']]) {
    assert.match(status, new RegExp(`${k}:\\s+\\{ label: '${k[0].toUpperCase()}${k.slice(1)}',\\s+color: '${cls}'`), `StatusPage ${k}`);
    assert.match(page, new RegExp(`${k}: '${cls}'`), `preview ${k}`);
  }
  assert.match(status, /Status: <span className="font-medium capitalize">/);
  assert.match(page, /Status: <span className="font-medium capitalize">\{form\.status\}<\/span>/);
  assert.match(status, /className="border-l-2 border-gray-200 pl-4 space-y-3/);
  assert.match(page, /className="space-y-3 border-l-2 border-gray-200 pl-4/);
  assert.match(status, /down:\s+\{ label: 'Outage'/, 'the public word for down is Outage');
});

/* ── the rules ─────────────────────────────────────────────────────────── */

test('the rules: severity mapping, the service rows, the count floor, the checks, the failures', () => {
  assert.deepEqual(['Critical', 'High', 'Medium', 'Low', undefined].map(draftSeverity), ['critical', 'major', 'minor', 'minor', 'minor']);

  const svc = SERVICES.services.concat({ name: 'File storage', status: 'down' });
  assert.deepEqual(previewRows(svc, ['Search'], 'minor'), [{ name: 'Search', from: 'Operational', to: 'Degraded' }]);
  assert.deepEqual(previewRows(svc, ['Search'], 'critical'), [{ name: 'Search', from: 'Operational', to: 'Outage' }]);
  assert.deepEqual(previewRows(svc, [], 'major').map((r) => r.name), ['API and database', 'Sign-in sessions', 'Search', 'File storage'], 'none ticked: every service');
  assert.equal(previewRows(svc, ['File storage'], 'minor')[0].to, 'Outage', 'a service already down stays Outage');
  assert.deepEqual(previewRows(svc, ['Search'], 'critical', 'resolved'), [], 'a resolved incident changes nothing');

  const at = (d) => ({ created_at: new Date(NOW - d * 86_400_000).toISOString() });
  assert.deepEqual(publishedCount([at(1), at(6.9), at(8)], NOW), { count: 2, atLeast: false });
  assert.deepEqual(publishedCount(Array.from({ length: 50 }, () => at(2)), NOW), { count: 50, atLeast: true }, 'a full read inside the window is a floor');
  assert.deepEqual(publishedCount([at(1), at(2)], NOW), { count: 2, atLeast: false }, 'a short read is the whole count, even when all of it is inside the window');
  assert.equal(publishedCount(null, NOW), null);

  assert.deepEqual(publishCheck({ title: '  ', update: '' }), { title: 'Give the incident a title.' });
  assert.deepEqual(publishCheck({ title: 'x', update: 'a'.repeat(4001) }), { update: 'Keep the update to 4,000 characters.' });
  assert.deepEqual(publishCheck({ title: 'x', update: 'a'.repeat(4000) }), {});
  assert.deepEqual(updateCheck({ text: ' ' }), { text: 'Write the update. It is what the public reads.' });
  assert.equal(reopens({ status: 'resolved' }, 'monitoring'), true);
  assert.equal(reopens({ status: 'resolved' }, 'resolved'), false);
  assert.equal(reopens({ status: 'monitoring' }, 'investigating'), false);

  assert.equal(writeFailure({ status: 403, code: 'step_up_required' }, 'publish').kind, 'step_up');
  assert.equal(writeFailure({ status: 403 }, 'update').text, 'Not posted. Posting to the status page is for HQ Super Admins.');
  assert.equal(writeFailure({ status: 404 }, 'resolve').kind, 'gone');
  assert.equal(writeFailure({ status: 500 }, 'publish').text, 'Not published. Nothing is on the status page.');
});
