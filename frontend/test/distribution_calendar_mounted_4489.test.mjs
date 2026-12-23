/** D4489 — mounted shared read and calendar route integration. */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PostPreview from '../src/pages/cycles/distribution/PostPreview.jsx';
import { mountContracts } from './_contracts_dom.mjs';
import CalendarTab from '../src/pages/cycles/distribution/CalendarTab.jsx';
import PieceSheet from '../src/pages/cycles/distribution/PieceSheet.jsx';
import { ProposalCard } from '../src/pages/cycles/distribution/WaitingForYou.jsx';
import { cycleRouteText } from './_cycleBands.mjs'; // D5615: CycleRoute.jsx and its cycle entries in defs/
const h = React.createElement;

test('Repurpose is a writer-only Calendar action when AI is on', () => {
  const props = {
    piece: { uid: 'plan', title: 'Launch', status: 'planned', planned_on: '2026-11-10', channel_uid: 'linkedin' },
    projectId: 7, channels: [{ uid: 'linkedin' }, { uid: 'x', name: 'X thread' }],
    destinations: [], canEdit: true,
  };
  assert.match(renderToStaticMarkup(h(PieceSheet, props)), />Repurpose<\/button>/);
  assert.doesNotMatch(renderToStaticMarkup(h(PieceSheet, { ...props, canEdit: false })), />Repurpose<\/button>/);
  assert.doesNotMatch(renderToStaticMarkup(h(PieceSheet, { ...props, aiOff: true })), />Repurpose<\/button>/);
});

test('Repurpose post proposals name the channel and offer individual decisions', () => {
  const html = renderToStaticMarkup(h(ProposalCard, {
    proposal: { uid: 'proposal', payload: { kind: 'post', piece_uid: 'plan', text: 'Draft copy' } },
    channelName: 'X thread',
  }));
  assert.match(html, /Repurpose · X thread · draft/);
  for (const label of ['Accept', 'Edit', 'Discard']) assert.ok(html.includes(`>${label}</button>`));
  assert.doesNotMatch(html, /Fill/);
});
// D6106 (#6106): the old body's week list is retired. DS1's This week draws the plans; the Calendar draws every status it
// listed, over the same read, with the same failure words. These three tests held that list and now hold those two.
async function calendar(pieces) {
  const before = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const calls = [];
  const m = await mountContracts(h(CalendarTab, { projectId: 7, api: { pieces: async (...args) => { calls.push(args); return pieces(); } } }));
  await m.flush();
  return { m, calls, close: async () => { await m.unmount(); globalThis.fetch = before; } };
}
test('the Calendar reads whole Monday-Sunday weeks and names every status the old week list named', async () => {
  const day = '2026-11-18';
  mock.timers.enable({ apis: ['Date'], now: new Date(`${day}T12:00:00Z`) });
  const LABELS = { idea: 'Idea', planned: 'Planned', scheduled: 'Scheduled', published: 'Published', dropped: 'Dropped' }, statuses = Object.keys(LABELS);
  const { m, calls, close } = await calendar(() => ({ can_edit: true, pieces: statuses.map((status) => ({ uid: status, title: `Piece ${status}`, planned_on: day, status })) }));
  try {
    assert.equal(calls[0][0], 7);
    const { from, to } = calls[0][1]; assert.equal(new Date(from).getUTCDay(), 1); assert.equal(new Date(to).getUTCDay(), 0);
    assert.ok(from <= day && day <= to, 'this week is in the range');
    const more = m.nodes().find((n) => n.tagName === 'BUTTON' && /^\+\d+ more$/.test(m.props(n).children?.join?.('') ?? ''));
    if (more) await React.act(async () => m.props(more).onClick());
    for (const status of statuses) { assert.match(m.text(), new RegExp(`Piece ${status}`)); assert.match(m.text(), new RegExp(LABELS[status])); }
  } finally { await close(); mock.timers.reset(); }
});
test('a failed calendar read is Unreadable with retry, never empty or a raw server error', async () => {
  let fail = true;
  const { m, close } = await calendar(() => { if (fail) throw new Error('private server detail'); return { pieces: [] }; });
  try { assert.match(m.text(), /Unreadable: the calendar could not be read/); assert.doesNotMatch(m.text(), /private server detail|Nothing planned/); fail = false; await m.click('Try again'); await m.flush(); assert.match(m.text(), /Nothing planned this month/); } finally { await close(); }
});
test('Calendar is a real tab and no module entry draws a week list of its own', () => {
  const s = cycleRouteText();
  assert.match(s, /distributionTab === 'calendar'.*<CalendarTab projectId=\{projectId\}/);
  assert.doesNotMatch(s, /<CalendarWeek|<ContentCalendar/);
});

test('preview renders local raster URLs and leaves URL/HTML payloads out of image sources', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://axal.example' } });
  try {
    const image = 'blob:https://axal.example/01234567-89ab-cdef-0123-456789abcdef';
    const local = renderToStaticMarkup(h(PostPreview, { image, text: '<script>alert(1)</script>' }));
    assert.ok(local.includes(`src="${image}"`));
    // Asserts the markup escapes a <script>; it writes none.
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
    assert.ok(local.includes('&lt;script&gt;')); assert.ok(!local.includes('<script>'));
    for (const image of ['javascript:alert(1)', '<img src=x onerror=alert(1)>', 'https://remote.example/image.png']) {
      const html = renderToStaticMarkup(h(PostPreview, { image }));
      assert.ok(!html.includes('<img')); assert.match(html, /Image not recorded/);
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'location', original); else delete globalThis.location;
  }
});
