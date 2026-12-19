/**
 * D10463 (#10463): two proposed-terms lines with the same label (two tranches) both survive saving and reopening, in
 * the order written. Through the Open a decision sheet and the Edit proposed terms sheet, mounted with synthetic API
 * data, and through the pure helpers both sheets and the read share.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/ic_decision_terms_duplicates_10463.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { api, dd } from '../src/lib/api';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import Detail from '../src/pages/ICDecisionPage.jsx';
import { ICDecisionsList } from '../src/pages/ICDecisionsPage.jsx';
import { termLines, termsPayload } from '../src/pages/icDecisionModel.js';
import { mountForm, propsOf, textOf } from './_form_d695.mjs';

const h = React.createElement;
const TRANCHES = [{ label: 'Tranche', value: 'EUR 250k at close' }, { label: 'Tranche', value: 'EUR 250k on milestone' }];
const record = (terms) => ({ id: 11, uid: 'synthetic-record', title: 'Synthetic investment', created_by: 7, status: 'voting', memo: 'Saved memo', terms,
  votes: [], conditions: [], tally: { yes: 0, no: 0, abstain: 0, recused: 0 }, roster: { available: false, members: [] } });

async function setup({ terms = null, list = false } = {}) {
  const originals = { ...api }, oldDD = dd.listCases, oldStorage = globalThis.localStorage, oldFetch = globalThis.fetch;
  const user = { id: 7, role: 'investor', name: 'Synthetic author' };
  globalThis.localStorage = { getItem: (k) => (k === 'user' ? JSON.stringify(user) : null), setItem() {}, removeItem() {} };
  globalThis.fetch = async () => new Response('{}', { headers: { 'content-type': 'application/json' } });
  const row = record(terms), calls = [];
  // The Worker stores `terms` as JSON and returns it parsed (routes/ic.ts): a JSON round trip is the saved shape.
  Object.assign(api, {
    getMe: async () => user, icGet: async () => structuredClone(row), icCommitRoom: async () => ({ current: null }),
    icUpdate: async (uid, body) => { calls.push(['update', uid, body]); Object.assign(row, JSON.parse(JSON.stringify(body))); },
    icVote: async () => {}, listProjects: async () => [{ id: 21, name: 'Synthetic venture' }], listDeals: async () => [{ id: 31, title: 'Synthetic deal' }],
    icCreate: async (body) => { calls.push(['create', body]); return { uid: 'new-synthetic' }; },
  });
  dd.listCases = async () => ({ items: [] });
  const el = list ? h(ICDecisionsList, { items: [] })
    : h(Routes, null, h(Route, { path: '/', element: h(Navigate, { to: '/deals/commit/synthetic-record' }) }), h(Route, { path: '/deals/commit/:uid', element: h(Detail) }));
  function Session() { localStorage.setItem('user', JSON.stringify(user)); return h(AuthProvider, null, el); }
  const ui = await mountForm(h(Session), { modal: true });
  await ui.flush();
  const input = (label) => { const node = ui.nodes().find((n) => n.tagName === 'INPUT' && propsOf(n)['aria-label'] === label); assert.ok(node, label); return node; };
  return {
    ...ui, row, calls, input,
    async close() { await ui.unmount(); Object.assign(api, originals); dd.listCases = oldDD; globalThis.localStorage = oldStorage; globalThis.fetch = oldFetch; },
    async type(label, value) { await act(async () => propsOf(input(label)).onChange({ target: { value } })); },
    async lines(rows) {
      for (const [i, row] of rows.entries()) {
        await ui.click('Add a line');
        await this.type(`Term ${i + 1}`, row.label);
        await this.type(`Value ${i + 1}`, row.value);
      }
    },
    // Submits the form that holds Save terms (the page has other forms; the harness's submit() takes the first).
    async saveTerms() {
      let form = ui.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Save terms');
      assert.ok(form, 'Save terms');
      while (form && form.tagName !== 'FORM') form = form.parentNode;
      assert.ok(form, 'its form');
      await act(async () => propsOf(form).onSubmit({ preventDefault() {} }));
      await ui.flush();
    },
    // The Proposed terms list only (the page has another <dl> for status and votes).
    shown() {
      return ui.nodes().filter((n) => (n.tagName === 'DT' || n.tagName === 'DD') && n.parentNode?.tagName === 'DL'
        && propsOf(n.parentNode).className === 'my-3 grid grid-cols-2 gap-2').map(textOf);
    },
  };
}

test('the helpers keep repeated labels in order, drop blank labels, send null for none, and read both shapes', () => {
  const rows = [TRANCHES[0], { label: '   ', value: 'dropped' }, { label: ' Tranche ', value: TRANCHES[1].value }];
  assert.deepEqual(termsPayload(rows), TRANCHES);
  for (const none of [[], [{ label: '', value: 'x' }], null, undefined]) assert.equal(termsPayload(none), null);
  // The list shape (new) and the object shape (every record before D10463), each in stored order.
  assert.deepEqual(termLines(TRANCHES), TRANCHES);
  assert.deepEqual(termLines({ Instrument: 'SAFE', Cap: 8000000, Note: null }), [{ label: 'Instrument', value: 'SAFE' }, { label: 'Cap', value: '8000000' }, { label: 'Note', value: '' }]);
  for (const none of [null, undefined, {}, [], 'text', 5]) assert.deepEqual(termLines(none), []);
  assert.deepEqual(termLines([null, { label: '', value: 'x' }, { label: 'Kept', value: 1 }]), [{ label: 'Kept', value: '1' }]);
  // An unchanged save round-trips: reading the payload gives the rows, and saving them again gives the same payload.
  assert.deepEqual(termsPayload(termLines(termsPayload(rows))), TRANCHES);
});

test('Open a decision sends both lines with the same label, in order; a blank-label line is dropped', async () => {
  const ui = await setup({ list: true });
  try {
    await ui.click('Open a decision');
    await ui.flush();
    const nodes = ui.nodes();
    await act(async () => propsOf(nodes.find((n) => n.tagName === 'INPUT' && propsOf(n).required)).onChange({ target: { value: 'Synthetic committee' } }));
    const selects = nodes.filter((n) => n.tagName === 'SELECT');
    await act(async () => propsOf(selects[1]).onChange({ target: { value: '31' } }));
    await act(async () => propsOf(selects[2]).onChange({ target: { value: '21' } }));
    await ui.lines([TRANCHES[0], { label: '  ', value: 'no label' }, TRANCHES[1]]);
    await ui.submit();
    await ui.flush();
    const created = ui.calls.find(([kind]) => kind === 'create');
    assert.ok(created, 'the sheet posted');
    assert.deepEqual(created[1].terms, TRANCHES);
  } finally { await ui.close(); }
});

test('Open a decision with no line left sends null, never an empty list', async () => {
  const ui = await setup({ list: true });
  try {
    await ui.click('Open a decision');
    await ui.flush();
    const nodes = ui.nodes();
    await act(async () => propsOf(nodes.find((n) => n.tagName === 'INPUT' && propsOf(n).required)).onChange({ target: { value: 'Synthetic committee' } }));
    const selects = nodes.filter((n) => n.tagName === 'SELECT');
    await act(async () => propsOf(selects[1]).onChange({ target: { value: '31' } }));
    await act(async () => propsOf(selects[2]).onChange({ target: { value: '21' } }));
    await ui.lines([{ label: '', value: 'only a value' }]);
    await ui.submit();
    await ui.flush();
    assert.equal(ui.calls.find(([kind]) => kind === 'create')[1].terms, null);
  } finally { await ui.close(); }
});

test('Edit terms saves both tranches in order, both are shown after the read, and an unchanged save sends the same lines', async () => {
  const ui = await setup({ terms: { Instrument: 'SAFE' } });
  try {
    assert.deepEqual(ui.shown(), ['Instrument', 'SAFE']);
    await ui.click('Edit terms');
    await ui.flush();
    // Line 1 is the stored Instrument; two tranches follow it.
    for (const [i, row] of TRANCHES.entries()) {
      await ui.click('Add a line');
      await ui.type(`Term ${i + 2}`, row.label);
      await ui.type(`Value ${i + 2}`, row.value);
    }
    await ui.saveTerms();
    const saved = [{ label: 'Instrument', value: 'SAFE' }, ...TRANCHES];
    assert.deepEqual(ui.calls.at(-1), ['update', 'synthetic-record', { terms: saved }]);
    assert.deepEqual(ui.shown(), saved.flatMap((t) => [t.label, t.value]));
    // Reopen and save without a change: the same lines, the same order, nothing merged.
    await ui.click('Edit terms');
    await ui.flush();
    assert.deepEqual([1, 2, 3].map((n) => propsOf(ui.input(`Term ${n}`)).value), ['Instrument', 'Tranche', 'Tranche']);
    await ui.saveTerms();
    assert.deepEqual(ui.calls.at(-1), ['update', 'synthetic-record', { terms: saved }]);
  } finally { await ui.close(); }
});

test('an object-shaped record still shows every line; removing every line saves null and reads Not recorded', async () => {
  const ui = await setup({ terms: { Instrument: 'SAFE', Cap: 8000000, 'Pro rata': 'yes' } });
  try {
    assert.deepEqual(ui.shown(), ['Instrument', 'SAFE', 'Cap', '8000000', 'Pro rata', 'yes']);
    await ui.click('Edit terms');
    await ui.flush();
    for (let i = 3; i >= 1; i--) await ui.click(`Remove line ${i}`);
    await ui.saveTerms();
    assert.deepEqual(ui.calls.at(-1), ['update', 'synthetic-record', { terms: null }]);
    assert.deepEqual(ui.shown(), []);
    assert.match(ui.text(), /Proposed terms[\s\S]*Not recorded/);
  } finally { await ui.close(); }
});
