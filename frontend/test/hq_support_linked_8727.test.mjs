/**
 * D8727 part 3 — one escalation's address on Support. HQ home's rows link to
 * `/admin/hq-support?tab=queue&escalation=<uid>`, and Support opens that
 * escalation's decision sheet once its board has been read.
 *
 * The cases: the linked escalation is on the board (its sheet opens, closing it
 * drops the uid from the address and returns focus to its row); it is not on a
 * complete board (answered since); it is not on a board cut to its oldest rows
 * (answered or further down: both said); the link is on another workspace; the
 * board could not be read (the queue's own Unreadable speaks, no second note);
 * refreshing that unreadable board recovers and opens the linked sheet.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_support_linked_8727.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { installAppDom } from './_appDom.mjs';
import { mutationCheck } from './_form_d695.mjs';
import { api } from '../src/lib/api.js';
import HqSupportPage from '../src/pages/hq/HqSupportPage.jsx';

const h = React.createElement;
const MODEL = 'pages/hq/support/supportWorkspaceModel.js';
const read = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const reactProps = (node) => Object.entries(node).find(([key]) => key.startsWith('__reactProps$'))[1];

const OPEN = ['First case', 'Last case'].map((subject, index) => ({
  subject, uid: `case-${index}`, branch_code: 'fr', kind: 'other', sla: 'ok', age_hours: 10 - index,
}));

function stub(t, escalations) {
  const empty = { count: 0, items: [] };
  const answer = async () => {
    if (escalations instanceof Error) throw escalations;
    return {
      read_at: '2026-11-12T10:00:00Z',
      escalations: typeof escalations === 'function' ? escalations() : escalations,
      tickets: { available: true, complete: true, open: 0, buckets: { hq_held: empty, admin_product: empty } },
      branch_tickets: { lines: [] },
      recent_decisions: { available: true, items: [] },
    };
  };
  t.mock.method(api, 'hqSupportLocal', answer);
  t.mock.method(api, 'hqSupport', answer);
}

const board = (items, extra = {}) => ({
  available: true, complete: true, count: items.length, bands: { ok: items.length, past: 0, due_soon: 0 }, items: [...items], ...extra,
});

async function mount(t, url, escalations) {
  const { document, restore } = installAppDom();
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  stub(t, escalations);
  const where = { search: null };
  function Probe() { where.search = useLocation().search; return null; }
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(HqSupportPage), h(Probe))));
  const find = (id) => document.querySelector(`[data-testid="hq-support-${id}"]`);
  return { document, find, where };
}

test('a linked escalation on the board opens its sheet; closing it drops the uid and returns focus to its row', async (t) => {
  const { document, find, where } = await mount(t, '/admin/hq-support?tab=queue&escalation=case-1', board(OPEN));
  const sheet = find('sheet');
  assert.ok(sheet, 'the linked escalation did not open');
  assert.match(sheet.textContent, /Last case/);
  assert.doesNotMatch(sheet.textContent, /First case/);
  assert.equal(document.activeElement, find('sheet-outcome-answered'), 'the sheet takes focus like a Review click');
  assert.equal(find('linked-missing'), null);
  await act(async () => {
    for (const handleKey of document._listeners.get('keydown')) handleKey({ key: 'Escape', preventDefault() {} });
  });
  assert.equal(find('sheet'), null);
  assert.equal(where.search, '?tab=queue', 'the escalation stayed in the address after its sheet closed');
  const reviews = document.querySelectorAll('[data-testid="hq-support-review"]');
  assert.equal(document.activeElement, reviews[1], 'focus went back to the linked row\'s Review');
});

test('a linked escalation missing from a complete board says it may have been answered, and opens nothing', async (t) => {
  const { find } = await mount(t, '/admin/hq-support?escalation=gone', board(OPEN));
  assert.equal(find('sheet'), null);
  const note = find('linked-missing');
  assert.ok(note);
  assert.equal(reactProps(note).role, 'status');
  assert.match(note.textContent, /no longer open on HQ’s board\. It may have been answered since\./);
});

test('a linked escalation missing from a cut board says it may be answered or further down', async (t) => {
  const { find } = await mount(t, '/admin/hq-support?tab=queue&escalation=gone', board(OPEN, { count: 30 }));
  assert.equal(find('sheet'), null);
  assert.match(find('linked-missing').textContent, /not among the 2 oldest listed here\. It may have been answered since, or be further down the board\./);
});

test('the uid is read on the Queue only: another workspace opens no sheet', async (t) => {
  const { find } = await mount(t, '/admin/hq-support?tab=branches&escalation=case-1', board(OPEN));
  assert.equal(find('sheet'), null);
  assert.equal(find('linked-missing'), null);
});

test('an unreadable board adds no second note: the queue already says it could not be read', async (t) => {
  const { find } = await mount(t, '/admin/hq-support?tab=queue&escalation=case-1', { available: false, reason: 'HQ’s escalation board could not be read.' });
  assert.equal(find('sheet'), null);
  assert.equal(find('linked-missing'), null);
});

test('the linked escalation opens after Refresh recovers an unreadable board', async (t) => {
  let escalations = { available: false, reason: 'HQ’s escalation board could not be read.' };
  const { document, find, where } = await mount(t, '/admin/hq-support?tab=queue&escalation=case-1', () => escalations);
  assert.equal(find('sheet'), null);
  assert.equal(find('linked-missing'), null);
  assert.equal(where.search, '?tab=queue&escalation=case-1');

  escalations = board(OPEN);
  await act(async () => reactProps(find('refresh')).onClick());

  const sheet = find('sheet');
  assert.ok(sheet, 'a failed read consumed the link before the board recovered');
  assert.match(sheet.textContent, /Last case/);
  assert.equal(document.activeElement, find('sheet-outcome-answered'));
  assert.equal(find('linked-missing'), null);
});

async function verifyModel(m) {
  assert.equal(m.escalationHref('a b/c'), '/admin/hq-support?tab=queue&escalation=a%20b%2Fc');
  assert.equal(m.escalationHref(null), '/admin/hq-support');
  assert.deepEqual(m.linkedEscalation(board(OPEN), null), { state: 'none' });
  assert.deepEqual(m.linkedEscalation(null, 'case-0'), { state: 'waiting' });
  assert.deepEqual(m.linkedEscalation({ available: false }, 'case-0'), { state: 'unreadable' });
  assert.equal(m.linkedEscalation(board(OPEN), 'case-1').item, OPEN[1]);
  assert.match(m.linkedEscalation(board(OPEN), 'x').text, /no longer open/);
  assert.match(m.linkedEscalation(board(OPEN, { count: 3 }), 'x').text, /not among the 2 oldest/);
  assert.match(m.linkedEscalation(board(OPEN, { complete: false }), 'x').text, /not among the 2 oldest/);
}

test('the model: the address encodes its uid, and each read resolves to one state', async () => {
  await mutationCheck(read(MODEL), MODEL, verifyModel, [
    ['encodeURIComponent(uid)}`', 'uid}`'],
    ["if (!escalations) return { state: 'waiting' };", "if (!escalations) return { state: 'unreadable' };"],
    ["if (!escalations.available) return { state: 'unreadable' };", ''],
    ['escalations.complete === false || ', ''],
    ['(count !== null && count > items.length)', 'false'],
    ["if (!uid) return { state: 'none' };", ''],
  ]);
});

const PAGE = 'pages/hq/HqSupportPage.jsx';
test('the page: the link is read on the Queue only, opens once, and is dropped on close', () => {
  const src = read(PAGE);
  assert.match(src, /const linkedUid = workspace === 'queue' \? params\.get\('escalation'\) : null;/);
  assert.match(src, /linkedDone\.current === linkedUid/);
  assert.match(src, /next\.delete\('escalation'\);\s*\n\s*setParams\(next, \{ replace: true \}\);/);
});
