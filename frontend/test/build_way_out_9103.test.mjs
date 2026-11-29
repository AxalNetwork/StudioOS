/**
 * #9103 (D9103) — the way out of Build (BD29 of the Build v2 Not Drawn canvas:
 * BUX29, BUX29B, BUX29C; BUX34G on a phone). The model: both conditions met,
 * each one open, an unread fact is Unavailable, a refused read is Refused, the
 * filed fact from the module read's `facts.entity`, the choice-to-stage map
 * and Stay in Build sending nothing. The component, mounted: Set stage writes
 * `{ stage: 'raise' }` once and lands on /raise with the From Build note, a
 * failed save keeps the choice, a 403 shows Refused, and a read-only viewer
 * gets no write control.
 *
 * Every name, date and count below is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/build_way_out_9103.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { actTurn } from './_waitUntil.mjs';
import BuildWayOut from '../src/pages/cycles/BuildWayOut.jsx';
import FromBuildNote from '../src/pages/cycles/FromBuildNote.jsx';
import {
  STAGE_CHOICES, changeLine, companyCondition, eadwynProposal, fromBuildNote, handoffState, mustHavesCondition, primaryLabel,
  saveFailure, stageForChoice, wayOutView,
} from '../src/pages/cycles/buildWayOutModel.js';

const h = React.createElement;
const Q = '?project_id=7';
const overview = (value, state = 'ok') => ({ figures: [{ key: 'must_haves_done', label: 'Must-haves done', value, state, module: 'prototype-mvp' }] });
const steps = (paid, packet, filed) => [
  { key: 'paid', label: 'Order paid', date: paid }, { key: 'packet_ready', label: 'Packet ready', date: packet }, { key: 'filed', label: 'Filed with state', date: filed },
];
const entity = (extra = {}) => ({ state: 'ok', has_company: true, formed_on: { value: null, source: null, reason: 'Not filed with the state yet.' }, order: null, ...extra });
const moduleRead = (e) => ({ status: 'ready', data: { facts: { entity: e } } });
const FILED = moduleRead(entity({ formed_on: { value: '2026-12-02', source: 'x', reason: null }, order: { status: 'filed', steps: steps('2026-11-01', '2026-11-20', '2026-12-02') } }));
const NOT_FILED = moduleRead(entity({ order: { status: 'packet_ready', steps: steps('2026-11-01', '2026-11-20', null) } }));
const LIFE = { project_id: 7, stage: 'build', stored: true, stages: [{ id: 'build', label: 'Build' }, { id: 'raise', label: 'Raise' }, { id: 'grow', label: 'Grow' }], signals: { latest_mrr: null }, checklist: [], suggestions: [] };
const life = (data = LIFE) => ({ status: 'ready', data });

/* ---------------- model ---------------- */

test('both conditions met: done, with the must-haves and the filed day from the module read', () => {
  const v = wayOutView({ overview: overview([7, 7]), company: FILED, lifecycle: life(), search: Q });
  assert.equal(v.state, 'done');
  assert.equal(v.must.value, '7 of 7');
  assert.equal(v.company.value, 'Filed with the state on 2 Dec 2026');
});

test('the filed fact: formed_on alone, or order.status filed alone, each counts; neither is open', () => {
  assert.equal(companyCondition(moduleRead(entity({ formed_on: { value: '2026-12-02' } }))).state, 'met');
  assert.equal(companyCondition(moduleRead(entity({ order: { status: 'filed', steps: steps('a', 'b', '2026-12-03') } }))).state, 'met');
  assert.equal(companyCondition(moduleRead(entity({ order: { status: 'filed', steps: steps('a', 'b', '2026-12-03') } }))).day, '3 Dec 2026');
  assert.equal(companyCondition(NOT_FILED).state, 'open');
});

test('must-haves open (6 of 7): the card names it and links Prototype / MVP; no choice is offered', () => {
  const v = wayOutView({ overview: overview([6, 7]), company: FILED, lifecycle: life(), search: Q });
  assert.equal(v.state, 'open');
  assert.equal(v.openItem.key, 'must-haves');
  assert.deepEqual(v.action, { label: 'Open must-haves', href: '/build/prototype-mvp?project_id=7' });
});

test('company not filed (BUX29B): the step count and the open step come from facts.entity.order.steps', () => {
  const v = wayOutView({ overview: overview([7, 7]), company: NOT_FILED, lifecycle: life(), search: Q });
  assert.equal(v.state, 'open');
  assert.equal(v.headline, 'Form the company to finish Build');
  assert.equal(v.openItem.value, '2 of 3 formation steps done');
  assert.equal(v.openItem.next, 'Next: file with the state');
  assert.deepEqual(v.action, { label: 'Complete “File with the state”', href: '/build/company-creation?project_id=7' });
});

test('both open: hidden, so the overview\'s Next card keeps the lead', () => {
  assert.equal(wayOutView({ overview: overview([2, 7]), company: NOT_FILED, lifecycle: life() }).state, 'hidden');
});

test('an unread fact is Unavailable, never met or open', () => {
  assert.equal(wayOutView({ overview: overview(null, 'unreadable'), company: FILED, lifecycle: life() }).state, 'unavailable');
  assert.equal(wayOutView({ overview: overview([7, 7], 'unreadable'), company: FILED, lifecycle: life() }).state, 'unavailable', 'the figure\'s state wins over any value');
  assert.equal(wayOutView({ overview: overview([7, 7]), company: { status: 'unreadable' }, lifecycle: life() }).state, 'unavailable');
  assert.equal(wayOutView({ overview: overview([7, 7]), company: moduleRead({ state: 'unreadable' }), lifecycle: life() }).state, 'unavailable');
  assert.equal(mustHavesCondition({ figures: [] }).state, 'unavailable');
});

test('a refused module read is Refused and the card does not claim Build is done', () => {
  const v = wayOutView({ overview: overview([7, 7]), company: { status: 'refused' }, lifecycle: life() });
  assert.equal(v.state, 'refused');
  assert.equal(v.company.state, 'refused');
  assert.equal(eadwynProposal(v), null);
});

test('no must-haves marked: one action, Add a must-have', () => {
  const v = wayOutView({ overview: overview(null, 'not_recorded'), company: FILED, lifecycle: life(), search: Q });
  assert.equal(v.state, 'empty');
  assert.deepEqual(v.action, { label: 'Add a must-have', href: '/build/prototype-mvp?project_id=7' });
});

test('choices map to stages: Raise → raise, Grow → grow, Stay in Build → none; the primary follows the choice', () => {
  assert.deepEqual(STAGE_CHOICES.map((c) => c.label), ['Go to Raise', 'Go to Grow', 'Stay in Build']);
  assert.equal(stageForChoice('raise'), 'raise');
  assert.equal(stageForChoice('grow'), 'grow');
  assert.equal(stageForChoice('build'), null);
  assert.equal(primaryLabel('raise'), 'Set stage to Raise');
  assert.equal(primaryLabel('grow'), 'Set stage to Grow');
  assert.equal(changeLine(wayOutView({ overview: overview([7, 7]), company: FILED, lifecycle: life() }), 'raise'), 'Your stage changes from Build to Raise. Build stays readable.');
});

test('Eadwyn proposes Raise and cites its three records, each from its own read', () => {
  const p = eadwynProposal(wayOutView({ overview: overview([7, 7]), company: FILED, lifecycle: life() }));
  assert.equal(p.choice, 'raise');
  assert.deepEqual(p.cites.map((c) => c.value), ['7 of 7 must-haves Done', 'Filed with the state 2 Dec 2026', 'MRR · Not recorded']);
  assert.equal(eadwynProposal(wayOutView({ overview: overview([7, 7]), company: FILED, lifecycle: life({ ...LIFE, signals: { latest_mrr: 900 } }) })), null);
});

test('the handoff note comes from router state only, and only for Raise', () => {
  assert.equal(fromBuildNote(null), null);
  assert.equal(fromBuildNote(handoffState('grow', new Date('2026-12-04T10:00:00Z'))), null);
  assert.equal(fromBuildNote(handoffState('raise', new Date('2026-12-04T10:00:00Z'))).text, 'Your stage is now Raise (set 4 Dec 2026). Build stays readable under Build › Overview.');
  assert.equal(saveFailure({ status: 403 }).state, 'refused');
  assert.deepEqual(saveFailure({ status: 400, message: 'stage must be one of: idea' }), { state: 'failed', text: 'stage must be one of: idea' });
});

/* ---------------- mounted ---------------- */

const response = (body, status = 200) => ({
  ok: status < 400, status, type: 'basic', redirected: false, statusText: status < 400 ? 'OK' : 'Bad Request',
  headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
  json: async () => body, text: async () => JSON.stringify(body),
});

function RaiseProbe() {
  return h('div', { 'data-testid': 'raise-page' }, h(FromBuildNote));
}

async function mounted({ props = {}, company = () => response({ facts: FILED.data.facts }), put = () => response({ ...LIFE, stage: 'raise' }) } = {}) {
  const restore = installDocument();
  const previous = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (u, opts = {}) => {
    const url = String(u);
    if (url.includes('/client-error')) return response({});
    requests.push({ url, method: opts.method || 'GET', body: opts.body || null });
    if (url.includes('/cycles/build/modules/company-creation')) return company();
    if (url.includes('/progress/lifecycle/7')) return (opts.method === 'PUT' ? put : () => response(LIFE))();
    return response({}, 404);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const app = h(MemoryRouter, { initialEntries: [`/build${Q}`] }, h(Routes, null,
    h(Route, { path: '/build', element: h(BuildWayOut, { overview: overview([7, 7]), projectId: 7, search: Q, ...props }) }),
    h(Route, { path: '/raise', element: h(RaiseProbe) })));
  await act(async () => root.render(app));
  const flush = async () => { for (let i = 0; i < 30; i += 1) await actTurn(); };
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => nodes().find((n) => propsOf(n)['data-testid'] === id);
  return {
    requests, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)), attr: (id, k) => propsOf(byId(id))[k],
    writes: () => requests.filter((r) => r.method !== 'GET'),
    click: async (id) => { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { propsOf(n).onClick({ preventDefault() {} }); }); await flush(); },
    choose: async (id) => {
      const label = byId(`way-out-choice-${id}`); assert.ok(label, `no choice ${id}`);
      const input = (label.childNodes || []).find((n) => n.tagName === 'INPUT');
      await act(async () => { propsOf(input).onChange({ target: { value: id } }); }); await flush();
    },
    async close() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
}

test('mounted BUX29: Go to Raise checked, Set stage to Raise writes { stage: "raise" } once and lands on /raise with From Build', async () => {
  const r = await mounted();
  try {
    assert.equal(r.attr('way-out', 'data-state'), 'done');
    assert.equal(r.attr('way-out-choice-raise', 'data-checked'), 'true');
    assert.equal(r.textOf('way-out-set'), 'Set stage to Raise');
    assert.ok(r.has('way-out-proposal'));
    assert.equal(r.writes().length, 0, 'reading writes nothing');
    await r.click('way-out-set');
    assert.deepEqual(r.writes().map((w) => [w.method, w.url, JSON.parse(w.body)]), [['PUT', '/api/progress/lifecycle/7', { stage: 'raise' }]]);
    assert.ok(r.has('raise-page'), 'landed on /raise');
    assert.match(r.textOf('raise-from-build'), /^✓From BuildYour stage is now Raise \(set \d{1,2} \w{3} \d{4}\)\./);
  } finally { await r.close(); }
});

test('mounted: Eadwyn\'s Accept selects Raise and saves nothing; Stay in Build sends no request', async () => {
  const r = await mounted();
  try {
    await r.choose('grow');
    assert.equal(r.textOf('way-out-set'), 'Set stage to Grow');
    await r.click('way-out-accept');
    assert.equal(r.attr('way-out-choice-raise', 'data-checked'), 'true');
    assert.ok(r.has('way-out-accepted'));
    await r.choose('build');
    assert.equal(r.textOf('way-out-set'), 'Stay in Build');
    await r.click('way-out-set');
    assert.equal(r.writes().length, 0, 'no write from Accept or Stay in Build');
    assert.ok(r.has('way-out-notice'));
  } finally { await r.close(); }
});

test('mounted: a failed save shows the Worker\'s detail and keeps the choice; a 403 shows Refused', async () => {
  const r = await mounted({ put: () => response({ detail: 'stage must be one of: idea, validate' }, 400) });
  try {
    await r.choose('grow');
    await r.click('way-out-set');
    assert.deepEqual(r.writes().map((w) => JSON.parse(w.body)), [{ stage: 'grow' }], 'Go to Grow writes grow');
    assert.match(r.textOf('way-out-failed'), /stage must be one of: idea, validate/);
    assert.equal(r.attr('way-out-choice-grow', 'data-checked'), 'true', 'the choice is kept');
    assert.equal(r.has('raise-page'), false);
  } finally { await r.close(); }
  const r2 = await mounted({ put: () => response({ detail: 'Forbidden' }, 403) });
  try {
    await r2.click('way-out-set');
    assert.ok(r2.has('way-out-refused'));
  } finally { await r2.close(); }
});

test('mounted read-only (admin preview): the card and the current stage, no Set stage and no proposal', async () => {
  const r = await mounted({ props: { readOnly: true } });
  try {
    assert.equal(r.attr('way-out', 'data-state'), 'done');
    assert.equal(r.has('way-out-set'), false);
    assert.equal(r.has('way-out-proposal'), false);
    assert.ok(r.has('way-out-read-only'));
    assert.equal(r.attr('way-out-choice-build', 'data-checked'), 'true', 'the current stage, Build, is shown');
  } finally { await r.close(); }
});

test('mounted refused (partner): no module read is sent, the company condition is Refused, no write control', async () => {
  const r = await mounted({ props: { readOnly: true, refused: true } });
  try {
    assert.equal(r.requests.some((q) => q.url.includes('/modules/company-creation')), false);
    assert.equal(r.attr('way-out', 'data-state'), 'refused');
    assert.equal(r.attr('way-out-condition-company', 'data-state'), 'refused');
    assert.equal(r.has('way-out-set'), false);
    assert.equal(r.has('way-out-action'), false);
  } finally { await r.close(); }
});

test('mounted: a 403 from the module read shows Refused for any role; a 500 shows Unavailable with Try again', async () => {
  const r = await mounted({ company: () => response({ detail: 'Forbidden' }, 403) });
  try { assert.equal(r.attr('way-out-condition-company', 'data-state'), 'refused'); } finally { await r.close(); }
  const r2 = await mounted({ company: () => response({ detail: 'boom' }, 500) });
  try {
    assert.equal(r2.attr('way-out', 'data-state'), 'unavailable');
    assert.ok(r2.has('way-out-retry-company'));
    assert.equal(r2.has('way-out-set'), false);
  } finally { await r2.close(); }
});

test('mounted phone (BUX34G): full-width choices; Go to Raise asks once, then writes', async () => {
  const r = await mounted({ props: { phone: true } });
  try {
    assert.ok(r.has('way-out-phone-choices'));
    assert.match(r.attr('way-out-choice-raise', 'className'), /w-full/);
    assert.match(r.attr('way-out-choice-raise', 'className'), /min-h-\[52px\]/);
    await r.click('way-out-choice-raise');
    assert.equal(r.writes().length, 0, 'tapping a choice only asks');
    assert.match(r.textOf('way-out-confirm'), /Set your stage to Raise\?/);
    await r.click('way-out-set');
    assert.equal(r.writes().length, 1);
    assert.ok(r.has('raise-page'));
  } finally { await r.close(); }
});

test('mounted BUX29C: the note reads the router state once and clears it, so a reload of /raise shows no note', async () => {
  const restore = installDocument();
  const seen = [];
  function Probe() { const loc = useLocation(); seen.push(loc.state); return h(FromBuildNote); }
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    const entry = { pathname: '/raise', search: Q, state: handoffState('raise', new Date('2026-12-04T10:00:00Z')) };
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [entry] }, h(Probe))));
    await actTurn();
    assert.equal(seen.at(-1), null, 'the history entry no longer carries fromBuild');
    const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
    assert.match(text(container), /From BuildYour stage is now Raise \(set 4 Dec 2026\)/, 'still shown on this visit');
    await act(async () => root.render(h(MemoryRouter, { key: 'reload', initialEntries: [{ pathname: '/raise', search: Q, state: null }] }, h(Probe))));
    assert.doesNotMatch(text(container), /From Build/, 'a reload, with the cleared state, shows nothing');
  } finally { await act(async () => root.unmount()); restore(); }
});

test('wiring: the overview mounts the card, Raise draws the note, and the Eadwyn copy is on the wording check', () => {
  const src = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  assert.match(src('frontend/src/pages/cycles/BuildOverview.jsx'), /<BuildWayOut [^>]*refused=\{raw\?\.plan\?\.state === 'restricted'\}/);
  assert.equal((src('frontend/src/pages/cycles/RaiseOverview.jsx').match(/<FromBuildNote/g) || []).length, 2, 'desktop and phone');
  assert.match(src('scripts/check-regulated-wording.mjs'), /frontend\/src\/pages\/cycles\/buildWayOutModel\.js/);
});
