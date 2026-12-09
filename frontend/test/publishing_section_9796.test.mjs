/**
 * #9796 (D9796): the connector page's Publishing section (PUB13 to PUB19 of
 * the Grow v2 Publishing and Corrections canvas) and the sheet's way there and
 * back. Turning a place on or off and editing its cap send the right body; a
 * cap outside 1 to 10 is refused on the field and nothing is sent; a
 * co-founder sees the refusal, not an empty list; a failed read says
 * Unavailable; "Turn on" in Publish to… keeps the draft and the way back
 * reopens the sheet on it.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/publishing_section_9796.test.mjs
 *
 * Every venture, place and account here is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import {
  CAP_ERROR, REFUSED, capBody, capOk, clampCap, companyEnabled, pickProject, returnState, reopenState, sectionState,
  todayLine, turnOffBody, turnOnBody, turnOnHref, turnedOnLine,
} from '../src/pages/account/publishingModel.js';
import PublishingSection from '../src/pages/account/PublishingSection.jsx';
import { PublishTo } from '../src/pages/cycles/publish/PublishEntry.jsx';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const P = 701;
const VENTURE = { id: P, name: 'Synthetic Venture', company_id: 11 };
const CONN = { uid: 'int-fb', provider_key: 'facebook', companies: [{ company_id: 11, enabled: 1 }] };
const FB = { key: 'facebook', name: 'Facebook' };
const place = (uid, account, enabled, daily_cap = 10) => ({ uid, provider_key: 'facebook', account, audience: 'Public', retract: 'none', enabled, daily_cap });
const DESTS = (over = {}) => ({
  can_publish: true,
  connections: [{ uid: 'int-fb', provider_key: 'facebook', destinations: [place('d-on', 'Synthetic Page One', true, 3), place('d-off', 'Synthetic Page Two', false)] }],
  ...over,
});

function stub(over = {}) {
  const calls = [];
  const api = {
    destinations: async (project) => { calls.push(['destinations', project]); if (over.fail) throw new Error('read failed'); return over.dests || DESTS(); },
    setDestination: async (uid, project, body) => {
      calls.push(['setDestination', uid, project, body]);
      if (over.refuse) throw Object.assign(new Error(REFUSED.company_not_enabled), { status: 409 });
      return { destination: { uid, ...body } };
    },
    refreshDestinations: async (uid, project) => { calls.push(['refresh', uid, project]); return { listed: 2 }; },
    // The sheet's half, for the round trip.
    createDraft: async (b) => { calls.push(['createDraft', b]); return { draft: { uid: 'draft-1' } }; },
    saveDraft: async (uid, b) => { calls.push(['saveDraft', uid, b]); return { draft: { uid } }; },
    archiveDraft: async (uid) => { calls.push(['archiveDraft', uid]); return { archived: true }; },
    draft: async (uid) => { calls.push(['draft', uid]); return { draft: { uid, body: { text: 'Kept text', named_consent: [], team_only_included: false } } }; },
    preview: async () => ({ previews: [] }),
  };
  return { api, calls };
}

function Where() { const l = useLocation(); return h('output', { 'data-testid': 'where' }, `${l.pathname}${l.search}${l.hash}`); }

async function mount(routes, url) {
  const restore = installDocument('', { focus: true });
  const mk = document.createElement.bind(document);
  document.createElement = (tag) => { const n = mk(tag); n.querySelector = () => null; n.querySelectorAll = () => []; return n; };
  document.querySelectorAll = () => [];
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  document.getElementById = (id) => walk(container).find((n) => pr(n).id === id) || null;
  const settle = async () => { for (let i = 0; i < 12; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, ...routes.map(([path, el], i) => h(Route, { key: i, path, element: h(React.Fragment, null, el, h(Where)) }))))));
  await settle();
  const need = (id) => { const n = byId(id); assert.ok(n, `no ${id}`); return n; };
  const ev = () => ({ button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, currentTarget: null, target: null });
  return {
    has: (id) => !!byId(id), text: (id) => text(id ? need(id) : container), props: (id) => pr(need(id)), node: need, settle,
    where: () => text(byId('where')),
    active: () => document.activeElement,
    async click(id) { await act(async () => { await pr(need(id)).onClick?.(ev()); }); await settle(); },
    async change(id, value) { await act(async () => { pr(need(id)).onChange({ target: { value } }); }); await settle(); },
    async close() { await act(async () => root.unmount()); restore(); },
  };
}

const section = (api, props = {}) => h(PublishingSection, { p: FB, conn: CONN, publish: api, listProjects: async () => [VENTURE], support: false, ...props });
const at = (api, props, url = '/account/connectors/facebook') => mount([['/account/connectors/:key', section(api, props)]], url);
const writes = (calls) => calls.filter((c) => c[0] === 'setDestination');

// ---------------------------------------------------------------- the model

test('the bodies each control sends, and the 1 to 10 bound', () => {
  assert.deepEqual(turnOnBody(3), { enabled: true, daily_cap: 3 });
  assert.deepEqual(turnOffBody(), { enabled: false }, 'turning off leaves the cap as it was');
  assert.deepEqual(capBody(7), { enabled: true, daily_cap: 7 });
  for (const ok of [1, 5, 10]) assert.equal(capOk(ok), true, String(ok));
  for (const bad of [0, 11, -1, 2.5, NaN, '3']) assert.equal(capOk(bad), false, String(bad));
  assert.equal(clampCap(14), 10);
  assert.equal(clampCap(0), 1);
});

test('which state the section draws', () => {
  const ready = { status: 'ready', data: DESTS() };
  const base = { projects: { status: 'ready', list: [VENTURE] }, read: ready, conn: CONN, project: VENTURE };
  assert.equal(sectionState(base), 'ready');
  assert.equal(sectionState({ ...base, read: { status: 'loading' } }), 'loading');
  assert.equal(sectionState({ ...base, read: { status: 'error' } }), 'unavailable');
  assert.equal(sectionState({ ...base, projects: { status: 'error' } }), 'unavailable');
  assert.equal(sectionState({ ...base, projects: { status: 'ready', list: [] } }), 'no_venture');
  assert.equal(sectionState({ ...base, projects: { status: 'ready', list: [] }, read: { status: 'idle' } }), 'no_venture', 'no venture is said, not a skeleton that never ends');
  assert.equal(sectionState({ ...base, read: { status: 'idle' } }), 'loading');
  assert.equal(sectionState({ ...base, conn: { uid: 'int-other' } }), 'hidden', 'a connector the read does not list has no section');
  assert.equal(sectionState({ ...base, read: { status: 'ready', data: DESTS({ can_publish: false }) } }), 'refused');
  assert.equal(sectionState({ ...base, support: true }), 'refused');
  assert.equal(sectionState({ ...base, conn: { ...CONN, companies: [{ company_id: 11, enabled: 0 }] } }), 'not_enabled');
  assert.equal(sectionState({ ...base, read: { status: 'ready', data: { can_publish: true, connections: [{ uid: 'int-fb', destinations: [] }] } } }), 'none');
  assert.equal(companyEnabled(CONN, { company_id: null }), false);
  assert.equal(pickProject([VENTURE, { id: 9 }], '9').id, 9);
  assert.equal(pickProject([VENTURE], 'nope').id, P);
});

test('who turned it on and today\'s count are said only when the Worker sends them', () => {
  assert.equal(turnedOnLine({ enabled: true, enabled_by: 'Synthetic Founder', enabled_at: '2026-11-12 09:00:00' }), 'Turned on by you · 12 Nov 2026');
  assert.equal(turnedOnLine({ enabled: true }), null);
  assert.equal(turnedOnLine({ enabled: false, enabled_by: 'x', enabled_at: '2026-11-12' }), null);
  assert.equal(todayLine({ enabled: true, daily_cap: 3, posts_today: 1 }), '1 of 3 today');
  assert.equal(todayLine({ enabled: true, daily_cap: 3 }), null, 'no count is never a zero');
});

test('PUB19: the sheet\'s Turn on address names the venture and the place', () => {
  assert.equal(turnOnHref({ providerKey: 'facebook', projectId: P, placeUid: 'd-off' }), '/account/connectors/facebook?project=701&place=d-off#publishing');
  assert.equal(turnOnHref({ providerKey: 'tiktok' }), '/account/connectors/tiktok#publishing');
  assert.deepEqual(reopenState(returnState({ to: '/grow/x', draft: 'draft-1', module: 'm' }).publishReturn), { reopenPublish: { draft: 'draft-1', module: 'm' } });
});

// ---------------------------------------------------------------- the section

test('turning a place on sends its cap; the status line says so', async () => {
  const { api, calls } = stub();
  const v = await at(api);
  assert.equal(v.props('publishing-section')['data-state'], 'ready');
  await v.click('publishing-switch-d-off');
  assert.ok(v.has('publishing-on'), 'the turn-on dialog opens');
  assert.equal(v.props('publishing-cap-input').value, '10', 'a new place starts at 10 a day');
  await v.change('publishing-cap-input', '3');
  await v.click('publishing-on-confirm');
  assert.deepEqual(writes(calls), [['setDestination', 'd-off', P, { enabled: true, daily_cap: 3 }]]);
  assert.equal(v.has('publishing-on'), false, 'the dialog closes');
  assert.match(v.text('publishing-status'), /Publishing to Synthetic Page Two is on for Synthetic Venture · up to 3 a day\./);
  assert.equal(v.props('publishing-place-d-off')['data-on'], 'on');
  await v.close();
});

test('turning a place off asks first and sends enabled false only', async () => {
  const { api, calls } = stub();
  const v = await at(api);
  await v.click('publishing-switch-d-on');
  assert.ok(v.has('publishing-off'));
  assert.equal(writes(calls).length, 0, 'nothing is sent before the confirm');
  await v.click('publishing-off-confirm');
  assert.deepEqual(writes(calls), [['setDestination', 'd-on', P, { enabled: false }]]);
  assert.match(v.text('publishing-status'), /is off for Synthetic Venture\. Drafts are kept\./);
  await v.close();
});

test('editing the cap sends the new cap and keeps the place on', async () => {
  const { api, calls } = stub();
  const v = await at(api);
  await v.click('publishing-cap-edit-d-on');
  assert.equal(v.props('publishing-cap-input').value, '3', 'the dialog starts at the place\'s cap');
  await v.change('publishing-cap-input', '4');
  await v.click('publishing-cap-save');
  assert.deepEqual(writes(calls), [['setDestination', 'd-on', P, { enabled: true, daily_cap: 4 }]]);
  await v.close();
});

test('a cap outside 1 to 10 is refused on the field and nothing is sent', async () => {
  const { api, calls } = stub();
  const v = await at(api);
  await v.click('publishing-switch-d-off');
  for (const bad of ['11', '0', '']) {
    await v.change('publishing-cap-input', bad);
    await v.click('publishing-on-confirm');
    assert.equal(v.text('publishing-cap-error'), CAP_ERROR, `"${bad}" is refused`);
    assert.equal(v.props('publishing-cap-input')['aria-invalid'], 'true');
  }
  assert.equal(writes(calls).length, 0, 'no out-of-range cap reaches the Worker');
  await v.change('publishing-cap-input', '10');
  await v.click('publishing-on-confirm');
  assert.deepEqual(writes(calls), [['setDestination', 'd-off', P, { enabled: true, daily_cap: 10 }]]);
  await v.close();
});

test('a refused write leaves the switch as it was and says why on the row', async () => {
  const { api } = stub({ refuse: true });
  const v = await at(api);
  await v.click('publishing-switch-d-off');
  await v.click('publishing-on-confirm');
  assert.equal(v.text('publishing-row-error-d-off'), `Not saved: “${REFUSED.company_not_enabled}” Synthetic Page Two is still Off.`);
  assert.equal(v.props('publishing-place-d-off')['data-on'], 'off');
  await v.close();
});

test('a co-founder sees the refusal and the places read only, not an empty list', async () => {
  const { api, calls } = stub({ dests: DESTS({ can_publish: false }) });
  const v = await at(api);
  assert.equal(v.props('publishing-section')['data-state'], 'refused');
  assert.match(v.text('publishing-refused'), new RegExp(`Refused\\. ${REFUSED.publish_not_allowed}`));
  assert.ok(v.has('publishing-place-d-on') && v.has('publishing-place-d-off'), 'both places are listed');
  assert.equal(v.props('publishing-switch-d-off')['aria-disabled'], 'true');
  await v.click('publishing-switch-d-off');
  assert.equal(v.has('publishing-on'), false, 'a read-only switch opens nothing');
  assert.equal(v.has('publishing-cap-edit-d-on'), false);
  assert.equal(writes(calls).length, 0);
  await v.close();
});

test('a support session is refused with its own sentence', async () => {
  const { api } = stub();
  const v = await at(api, { support: true });
  assert.match(v.text('publishing-refused'), new RegExp(REFUSED.support_session));
  await v.close();
});

test('a failed places read says Unavailable with Try again, never an empty list', async () => {
  const { api, calls } = stub({ fail: true });
  const v = await at(api);
  assert.equal(v.props('publishing-section')['data-state'], 'unavailable');
  assert.ok(v.has('publishing-unavailable'));
  assert.equal(v.has('publishing-places'), false);
  assert.doesNotMatch(v.text('publishing-section'), /0 places|No places/);
  const before = calls.filter((c) => c[0] === 'destinations').length;
  await v.click('publishing-retry');
  assert.equal(calls.filter((c) => c[0] === 'destinations').length, before + 1, 'Try again reads again');
  await v.close();
});

test('a connector with no places for this connection draws nothing', async () => {
  const { api } = stub();
  const v = await at(api, { conn: { ...CONN, uid: 'int-mercury' }, p: { key: 'mercury' } });
  assert.equal(v.has('publishing-section'), false);
  await v.close();
});

// ---------------------------------------------------------------- PUB19, both ways

test('PUB19: Turn on in the sheet keeps the draft, lands on the place, and the way back reopens the sheet on it', async () => {
  const { api, calls } = stub();
  const sheetDests = { can_publish: true, connections: [{ uid: 'int-fb', provider_key: 'facebook', destinations: [{ ...place('d-off', 'Synthetic Page Two', false), on: false }] }] };
  const grow = { ...api, destinations: async (p) => { calls.push(['destinations', p]); return sheetDests; } };
  const part = { state: 'ok', can_publish: true, module: 'product-improvement' };
  const v = await mount([
    ['/grow/:page', h(PublishTo, { part, projectId: P, module: 'product-improvement', api: grow, delay: 0 })],
    ['/account/connectors/:key', section(grow)],
  ], '/grow/product');
  await v.click('publish-to');
  await v.change('publish-text', 'Synthetic launch note');
  await v.click('publish-dest-d-off-turn-on');
  assert.equal(v.where(), '/account/connectors/facebook?project=701&place=d-off#publishing');
  assert.ok(calls.some((c) => c[0] === 'saveDraft' && c[1] === 'draft-1' && c[2].text === 'Synthetic launch note'), 'the draft is saved before leaving');
  assert.equal(calls.filter((c) => c[0] === 'archiveDraft').length, 0, 'the kept draft is not archived when the sheet closes');
  assert.match(v.text('publishing-from-sheet'), /From Publish to… · your draft is kept\./);
  assert.equal(v.props('publishing-place-d-off')['data-highlighted'], 'true', 'the place named in the address is marked');
  assert.equal(v.active(), v.node('publishing-switch-d-off'), 'and its switch has focus');
  assert.equal(v.has('publishing-back-to-sheet'), false, 'the way back shows once the place is on');
  await v.click('publishing-switch-d-off');
  await v.click('publishing-on-confirm');
  assert.equal(v.props('publishing-back-to-sheet').href, '/grow/product');
  const created = calls.filter((c) => c[0] === 'createDraft').length;
  await v.click('publishing-back-to-sheet');
  assert.equal(calls.filter((c) => c[0] === 'createDraft').length, created, 'no new draft is started on the way back');
  assert.equal(v.where(), '/grow/product');
  assert.ok(calls.some((c) => c[0] === 'draft' && c[1] === 'draft-1'), 'the sheet reopens on the kept draft');
  assert.equal(v.props('publish-text').value, 'Kept text');
  await v.close();
});

test('a failed draft save keeps the founder in the sheet', async () => {
  const { api, calls } = stub();
  const sheetDests = { can_publish: true, connections: [{ uid: 'int-fb', provider_key: 'facebook', destinations: [{ ...place('d-off', 'Synthetic Page Two', false), on: false }] }] };
  const grow = { ...api, destinations: async () => sheetDests, createDraft: async (b) => { calls.push(['createDraft', b]); throw new Error('down'); } };
  const v = await mount([['/grow/:page', h(PublishTo, { part: { state: 'ok', can_publish: true }, projectId: P, module: 'm', api: grow, delay: 0 })]], '/grow/product');
  await v.click('publish-to');
  await v.change('publish-text', 'Synthetic note');
  await v.click('publish-dest-d-off-turn-on');
  assert.equal(v.where(), '/grow/product');
  assert.match(v.text('publish-saved'), /^Not saved\./);
  await v.close();
});

// ---------------------------------------------------------------- source

test('the section sits under Companies on the connector page, and every light surface has its dark pair', () => {
  const page = read('frontend/src/pages/account/ConnectorPage.jsx');
  const companies = page.indexOf('<CompaniesGroup conn={conn} onChanged={onChanged} />');
  const pub = page.indexOf('<PublishingSection p={p} conn={conn} />');
  assert.ok(companies > 0 && pub > companies, 'Publishing is drawn after Companies');
  const src = read('frontend/src/pages/account/PublishingSection.jsx');
  for (const line of src.split('\n').filter((l) => /\bbg-white\b/.test(l) && !/shadow/.test(l))) assert.match(line, /dark:bg-/, line.trim().slice(0, 80));
});
