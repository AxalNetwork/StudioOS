// D10823 (#10823): the card's last event in words, a title only when recorded, and MK7d's sheet: paused step, activity, Book a demo.
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import { ProspectCard } from '../src/pages/cycles/distribution/ProspectsTab.jsx';
import ProspectSheet from '../src/pages/cycles/distribution/ProspectSheet.jsx';
import { companyLine, prospectActivity, prospectStatusLine, sequenceLine } from '../src/pages/cycles/distribution/prospectsModel.js';

const h = React.createElement;
const flat = (el) => renderToStaticMarkup(h(MemoryRouter, null, el)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const now = new Date('2026-12-20T00:00:00Z');
const row = { uid: 'c1', name: 'Synthetic prospect', company: 'Synthetic company', title: null, source: 'import', status: 'contacted', utm: null };

test('a title is drawn only when one is recorded', () => {
  assert.equal(companyLine(row), 'Synthetic company');
  assert.equal(companyLine({ ...row, title: 'VP Ops' }), 'Synthetic company · VP Ops');
  assert.equal(companyLine({ title: null }), 'Company not recorded');
  assert.doesNotMatch(flat(h(ProspectCard, { row })), /title/i);
});

test('the card ends on the newest recorded event, in words', () => {
  const step_sent = { step: 1, at: '2026-12-07T23:30:00.000Z' };
  assert.equal(prospectStatusLine({ ...row, step_sent }, now), 'Step 1 sent 7 Dec');
  assert.equal(prospectStatusLine({ ...row, step_sent, replied_at: '2026-12-09 10:00:00' }, now), 'Replied 9 Dec');
  assert.equal(prospectStatusLine({ ...row, step_sent: { step: 2, at: '2026-12-10T10:00:00Z' }, replied_at: '2026-12-09 10:00:00' }, now), 'Step 2 sent 10 Dec');
  assert.equal(prospectStatusLine(row, now), 'Contacted');
});

test('the sequence line names the step it stopped at, or why it waits', () => {
  assert.equal(sequenceLine({ state: 'stopped_replied', step: 2 }), 'Paused at step 2 · they replied');
  assert.equal(sequenceLine({ state: 'stopped_optout', step: 1 }), 'Stopped at step 1 · they opted out');
  assert.equal(sequenceLine({ state: 'due', step: 1 }), 'Step 1 is due');
  assert.equal(sequenceLine({ state: 'held', step: 2, reason: 'Due after 08:00 their time' }), 'Step 2 · Due after 08:00 their time');
  assert.equal(sequenceLine({ state: 'done', step: 3 }), 'Every step was sent');
});

test('activity is oldest first, and an unreadable date is said, not dropped', () => {
  assert.deepEqual(prospectActivity({ created_at: '2026-12-01 09:00:00', steps_sent: [{ step: 1, at: '2026-12-07T10:00:00Z' }], replies: [{ direction: 'inbound', created_at: '2026-12-09 10:00:00' }] }),
    [{ day: '1 Dec', text: 'Added' }, { day: '7 Dec', text: 'Sequence step 1 sent' }, { day: '9 Dec', text: 'Replied' }]);
  assert.deepEqual(prospectActivity({ created_at: null }), [{ day: 'Date not recorded', text: 'Added' }]);
});

test('the sheet: paused step, Book a demo beside Move to, and a failed sequence read is not "none"', async () => {
  const old = globalThis.matchMedia; globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const detail = { ...row, status: 'replied', email: 'private@example.test', consents: [], replies: [], tasks: [], steps_sent: [] };
  const open = async (over, canWrite = true) => {
    const api = { detail: async () => ({ ...detail, ...over }) };
    const ui = await mountContracts(h(ProspectSheet, { uid: 'c1', projectId: 7, api, canWrite, onClose() {} })); await ui.flush();
    const said = (n) => n.childNodes.map((x) => x.textContent).join('') || n.textContent;
    const text = ui.text(), link = ui.nodes().find((n) => n.tagName === 'A' && said(n) === 'Book a demo');
    const href = ui.props(link).href, move = ui.nodes().find((n) => n.tagName === 'BUTTON' && said(n) === 'Move to Qualified');
    const off = ui.props(move).disabled; await ui.unmount(); return { text, href, off };
  };
  try {
    const paused = await open({ sequences: [{ uid: 's', name: 'Ops leads outreach', state: 'stopped_replied', step: 2 }] });
    assert.match(paused.text, /Paused at step 2 · they replied/); assert.match(paused.text, /Replied/); assert.doesNotMatch(paused.text, /Title/);
    assert.equal(paused.href, '/calendar?new=1&with=c1'); assert.equal(paused.off, false);
    const none = await open({ sequences: [] }, false);
    assert.match(none.text, /Not enrolled in a sequence/); assert.equal(none.off, true);
    for (const sequences of [null, undefined]) { const r = await open({ sequences }); assert.match(r.text, /Unreadable: their sequence could not be read/); assert.doesNotMatch(r.text, /Not enrolled/); }
  } finally { globalThis.matchMedia = old; }
});
