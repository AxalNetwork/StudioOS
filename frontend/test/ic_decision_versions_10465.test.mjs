/**
 * D10465 (#10465): an amended decision shows its versions in order, each with its date, outcome, and who amended it
 * and why; the amend sheet cannot be submitted without a reason. Mounted with synthetic API data, and through the pure
 * helpers the sheet uses.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/ic_decision_versions_10465.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { api, dd } from '../src/lib/api';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import Detail from '../src/pages/ICDecisionPage.jsx';
import { amendBody, amendRefusal, versionRows } from '../src/pages/icDecisionModel.js';
import { mountForm, propsOf, textOf } from './_form_d695.mjs';

const h = React.createElement;
const V1 = {
  uid: 'v-one', version: 1, status: 'closed', decision: 'invest', outcome: 'open', decided_at: '2026-11-14T10:00:00Z',
  opened_at: '2026-11-05T09:00:00Z', amended_by: null, reason: null, closed_at: '2026-12-02T09:30:00Z',
  meeting: { uid: 'm1', title: 'Synthetic IC', start_at: '2026-11-10T14:00:00Z' },
  ballots: [{ user_id: 7, user_name: 'Synthetic author', vote: 'yes', rationale: 'Synthetic yes' }],
  tally: { yes: 1, no: 0, abstain: 0, recused: 0 },
};
const V2 = {
  uid: 'v-two', version: 2, status: 'current', decision: 'defer', outcome: null, decided_at: null,
  opened_at: '2026-12-02T09:30:00Z', amended_by: { id: 7, name: 'Synthetic author' },
  reason: 'A synthetic dispute was disclosed; we defer until counsel reports.', closed_at: null, meeting: null, ballots: null, tally: null,
};
const record = (over = {}) => ({
  id: 11, uid: 'synthetic-record', title: 'Synthetic investment', created_by: 7, status: 'voting', decision: 'defer',
  memo: 'Saved memo', terms: null, votes: [], conditions: [], tally: { yes: 0, no: 0, abstain: 0, recused: 0 },
  roster: { available: false, members: [] },
  // Served newest first on purpose: the page orders them.
  versions: { available: true, current_version: 2, rows: [V2, V1] },
  meeting: { available: true, source: 'deal', meeting: null, later_meetings: [], may_link: false, reason: 'No IC meeting is linked to this decision’s deal.' },
  ...over,
});

async function setup(row) {
  const originals = { ...api }, oldDD = dd.listCases, oldStorage = globalThis.localStorage, oldFetch = globalThis.fetch;
  const user = { id: 7, role: 'investor', name: 'Synthetic author' };
  globalThis.localStorage = { getItem: (k) => (k === 'user' ? JSON.stringify(user) : null), setItem() {}, removeItem() {} };
  globalThis.fetch = async () => new Response('{}', { headers: { 'content-type': 'application/json' } });
  const calls = [];
  Object.assign(api, {
    getMe: async () => user, icGet: async () => structuredClone(row), icCommitRoom: async () => ({ current: null }),
    icUpdate: async (uid, body) => { calls.push(['update', uid, body]); return row; }, icVote: async () => {},
  });
  dd.listCases = async () => ({ items: [] });
  const el = h(Routes, null, h(Route, { path: '/', element: h(Navigate, { to: '/deals/commit/synthetic-record' }) }), h(Route, { path: '/deals/commit/:uid', element: h(Detail) }));
  function Session() { localStorage.setItem('user', JSON.stringify(user)); return h(AuthProvider, null, el); }
  const ui = await mountForm(h(Session), { modal: true });
  await ui.flush();
  return {
    ...ui, calls,
    async close() { await ui.unmount(); Object.assign(api, originals); dd.listCases = oldDD; globalThis.localStorage = oldStorage; globalThis.fetch = oldFetch; },
    submitButton: () => ui.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Amend decision' && propsOf(n).type === 'submit'),
    async submitAmend() {
      let form = this.submitButton();
      while (form && form.tagName !== 'FORM') form = form.parentNode;
      assert.ok(form, 'the amend sheet is a form');
      await act(async () => propsOf(form).onSubmit({ preventDefault() {} }));
      await ui.flush();
    },
    async pick(decision) {
      const radio = ui.nodes().find((n) => n.tagName === 'INPUT' && propsOf(n).name === 'ic-amend-decision' && propsOf(n).value === decision);
      assert.ok(radio, decision);
      assert.equal(propsOf(radio).disabled, false, `${decision} may be picked`);
      await act(async () => propsOf(radio).onChange({ target: { value: decision } }));
    },
    async reason(text) {
      const area = ui.nodes().find((n) => n.tagName === 'TEXTAREA' && propsOf(n).id === 'ic-amend-reason');
      assert.ok(area, 'the reason field');
      await act(async () => propsOf(area).onChange({ target: { value: text } }));
    },
  };
}

test('an amended decision lists its versions oldest first, with date, outcome, who amended and why', async () => {
  const ui = await setup(record());
  try {
    const list = ui.nodes().find((n) => propsOf(n)['data-testid'] === 'ic-versions');
    assert.ok(list, 'the revision history is drawn');
    const items = list.childNodes.filter((n) => n.tagName === 'LI').map(textOf);
    assert.equal(items.length, 2);
    assert.match(items[0], /^v1Closed/);
    assert.match(items[0], /Invest/);
    assert.match(items[0], /Decided 14 Nov 2026/);
    assert.match(items[0], /Outcome: Open/);
    assert.match(items[0], /Ballots: Invest 1/);
    assert.match(items[0], /Meeting: Synthetic IC · 10 Nov 2026/);
    assert.match(items[1], /^v2Current · Awaiting review/);
    assert.match(items[1], /Defer/);
    assert.match(items[1], /Opened 2 Dec 2026/);
    assert.match(items[1], /Outcome: None yet/);
    assert.match(items[1], /Amended by: Synthetic author · 2 Dec 2026/);
    assert.match(items[1], /Reason: A synthetic dispute was disclosed/);
    assert.match(ui.text(), /Proposed decision: defer/, 'an undecided version is not read as decided');
  } finally { await ui.close(); }
});

test('a decision never amended draws no history; one that cannot be read says so', async () => {
  let ui = await setup(record({ versions: { available: true, current_version: 1, rows: [] } }));
  try { assert.ok(!ui.nodes().some((n) => propsOf(n)['data-testid'] === 'ic-versions')); assert.doesNotMatch(ui.text(), /Revision history/); }
  finally { await ui.close(); }
  ui = await setup(record({ versions: { available: false, reason: 'The revision history could not be read. Nothing is known either way.' } }));
  try { assert.match(ui.text(), /Revision history.*could not be read/s); } finally { await ui.close(); }
});

test('the amend sheet cannot be submitted without a reason, and sends the decision with it', async () => {
  const ui = await setup(record({ status: 'decided', decision: 'invest', decided_at: '2026-11-14T10:00:00Z', versions: { available: true, current_version: 1, rows: [] } }));
  try {
    assert.ok(!ui.nodes().some((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'pass'), 'a decided record offers no overwrite');
    await ui.click('Amend decision…');
    assert.ok(ui.nodes().some((n) => propsOf(n).role === 'dialog'), 'the sheet is a dialog');
    const same = ui.nodes().find((n) => n.tagName === 'INPUT' && propsOf(n).name === 'ic-amend-decision' && propsOf(n).value === 'invest');
    assert.equal(propsOf(same).disabled, true, 'the current decision is not a choice');
    assert.equal(propsOf(ui.submitButton())['aria-disabled'], true);
    await ui.pick('pass');
    assert.equal(propsOf(ui.submitButton())['aria-disabled'], true, 'a decision alone is not enough');
    assert.match(ui.text(), /Write the reason to amend\./);
    await ui.submitAmend();
    await ui.reason('   ');
    await ui.submitAmend();
    assert.deepEqual(ui.calls, [], 'nothing is sent without a reason');
    await ui.reason('Synthetic reason for the change');
    assert.equal(propsOf(ui.submitButton())['aria-disabled'], false);
    await ui.submitAmend();
    assert.deepEqual(ui.calls, [['update', 'synthetic-record', { decision: 'pass', reason: 'Synthetic reason for the change' }]]);
    assert.match(ui.text(), /Version 2 opened\. Version 1 is closed/);
  } finally { await ui.close(); }
});

test('a refused amendment keeps the reason and says why', async () => {
  const ui = await setup(record({ status: 'decided', decision: 'invest', versions: { available: true, current_version: 1, rows: [] } }));
  try {
    api.icUpdate = async () => { throw Object.assign(new Error('Worker words'), { status: 400, code: 'amendment_reason_required' }); };
    await ui.click('Amend decision…');
    await ui.pick('defer');
    await ui.reason('Kept reason');
    await ui.submitAmend();
    assert.match(ui.text(), /An amendment needs a reason\. Nothing was changed\./);
    assert.equal(propsOf(ui.nodes().find((n) => propsOf(n).id === 'ic-amend-reason')).value, 'Kept reason');
  } finally { await ui.close(); }
});

test('the helpers: a reason and a different decision are both required; versions are ordered', () => {
  assert.equal(amendBody('invest', 'pass', ''), null);
  assert.equal(amendBody('invest', 'pass', '  \n '), null);
  assert.equal(amendBody('invest', 'invest', 'A reason'), null);
  assert.equal(amendBody('invest', 'maybe', 'A reason'), null);
  assert.equal(amendBody('invest', null, 'A reason'), null);
  assert.deepEqual(amendBody('invest', 'pass', '  A reason '), { decision: 'pass', reason: 'A reason' });
  assert.deepEqual(versionRows({ available: true, rows: [{ version: 3 }, { version: 1 }, { version: 2 }] }).map((v) => v.version), [1, 2, 3]);
  assert.equal(versionRows({ available: false }), null);
  assert.equal(amendRefusal({ code: 'meeting_already_linked', message: 'x' }), 'This decision already has the meeting it was taken in. A stored meeting is not replaced.');
  assert.equal(amendRefusal({ message: 'Worker words' }), 'Worker words');
});
