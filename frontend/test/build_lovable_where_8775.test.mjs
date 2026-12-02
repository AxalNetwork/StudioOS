/**
 * D8775 part 4 (#8775, BLV06, BLV07, BLV23) — the Lovable dialog says where
 * the work is (in Axal VC, leaving on Open, in Lovable) and keeps Prepared
 * and Sent apart, each with what certifies it. Prepared is not recorded;
 * Sent is the founder's press; Returned and Tested are not this dialog's,
 * and a link never makes either. #8773's check wording stays: nothing here
 * certifies that a prompt holds no names. Every route is stood in for, and
 * every name is made up.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/build_lovable_where_8775.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { BuildInLovableDialog } from '../src/pages/cycles/lovable/BuildInLovable.jsx';
import { LATER_STAGES, WHERE, WHERE_PHONE, briefStages, whereNow } from '../src/pages/cycles/lovable/lovableModel.js';

const h = React.createElement;
const PROTO = { kind: 'prototype', id: '5' };
const PROMPT = ['Build a clickable prototype of Fieldnote.', '', 'Must-haves:', '- Intake form: Finish on a phone in under ten minutes.'].join('\n');
const OK = { ok: true, line: 'No personal data found', findings: [], advisories: [], checked_at: '2026-11-30T09:14:00.000Z' };
const EMAIL = { ok: false, line: 'This prompt contains an email address, in line 5. Remove it to continue.', findings: [{ kind: 'email', words: 'an email address', lines: [5] }], advisories: [], checked_at: '2026-11-30T09:15:00.000Z' };
const draftOf = (extra = {}) => ({ record: PROTO, prompt: PROMPT, prompt_chars: PROMPT.length, max: 4000, check: OK, last_opened_at: null,
  tests: { code: null, claim: 'Fieldnote', title: 'Prototype / MVP · 1 must-have', target: null }, venture_name: 'Fieldnote', venture_label: 'Fieldnote', venture_lines: [1], alias: null, support_session: false, ...extra });

function fakeApi(answers = {}) {
  const calls = [];
  const step = (name) => async (arg) => {
    calls.push([name, arg]);
    const a = answers[name];
    const v = typeof a === 'function' ? a(arg) : a;
    if (v instanceof Error) throw v;
    return v;
  };
  const one = { draft: step('draft'), check: step('check'), launch: step('launch'), launches: step('launches') };
  return { calls, api: { validate: one, build: one } };
}
const fakeTab = () => { const tab = { closed: false, opener: 'page', location: { href: '' }, close() { tab.closed = true; } }; return tab; };

async function mount(node) {
  const restore = installDocument();
  const container = document.createElement('div');
  const root = createRoot(container);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  const settle = async (ms = 0) => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
  await act(async () => root.render(h(MemoryRouter, null, node)));
  await settle();
  return {
    has: (id) => !!byId(id), text: (id) => text(id ? byId(id) : container), props: (id) => props(byId(id)), settle,
    async click(id) { const p = props(byId(id)); assert.ok(p.onClick, `no ${id}`); await act(async () => { await p.onClick({ preventDefault() {} }); }); await settle(); },
    async type(id, value) { const p = props(byId(id)); await act(async () => { p.onChange({ target: { value } }); }); },
    async close() { await act(async () => root.unmount()); restore(); },
  };
}
const dialog = (api, more = {}) => h(BuildInLovableDialog, { cycle: 'build', projectId: 5, record: PROTO, api, onClose() {}, openTab: fakeTab, ...more });

test('the model: three places, the work in Axal VC until opened, Prepared and Sent each with its own certifier', () => {
  assert.deepEqual(WHERE.map((w) => [w.place, w.title]), [['In Axal VC', 'Now · in Axal VC'], ['Leaves Axal VC', 'On Open in Lovable ↗'], ['Outside Axal VC', 'In Lovable']]);
  assert.match(WHERE[0].line, /Nothing is recorded yet\./);
  assert.match(WHERE[1].line, /records when you opened it and keeps a copy of the text/);
  assert.match(WHERE[2].line, /does not see it until you link it/);
  assert.match(WHERE_PHONE, /only when you press Open in Lovable ↗/);
  assert.deepEqual([whereNow({}), whereNow({ opened: false }), whereNow({ opened: true })], [0, 0, 2]);

  const [notPrepared, notSent] = briefStages({ prepared: false, lastOpenedAt: null });
  assert.deepEqual([notPrepared.value, notPrepared.state, notSent.value, notSent.state], ['Not yet', 'not_yet', 'Not yet', 'not_yet']);
  const [prepared, stillNotSent] = briefStages({ prepared: true, checkedAt: OK.checked_at, lastOpenedAt: null });
  assert.equal(prepared.value, 'Prepared');
  assert.match(prepared.source, /at 09:14 UTC.*Not recorded: Axal VC keeps nothing until you press Open\./);
  assert.equal(stillNotSent.state, 'not_yet', 'a prepared brief is not a sent one');
  const [, earlier] = briefStages({ prepared: true, lastOpenedAt: '2026-11-20 10:00:00' });
  assert.equal(earlier.value, 'Not yet for this text', 'an earlier press is not this text');
  assert.match(earlier.source, /opened in Lovable on 2026-11-20/);
  const [, sent] = briefStages({ prepared: true, opened: true, openedAt: '2026-11-30 09:16:00', lastOpenedAt: null });
  assert.deepEqual([sent.value, sent.state], ['Sent 2026-11-30 · your press', 'done']);
  const [, sentNoDay] = briefStages({ prepared: true, opened: true, openedAt: null, lastOpenedAt: '2026-11-20 10:00:00' });
  assert.equal(sentNoDay.value, 'Sent · your press', 'a press without its date is still Sent, never an earlier day');
  const [, unknown] = briefStages({ prepared: true });
  assert.deepEqual([unknown.value, unknown.state], ['Not recorded', 'unrecorded'], 'a read without last_opened_at is Not recorded, never Not yet');
  for (const t of Object.values(LATER_STAGES)) assert.match(t, /A link alone never/);
  const words = [...WHERE.map((w) => w.line), WHERE_PHONE, ...Object.values(LATER_STAGES), prepared.source, sent.source].join(' ');
  assert.doesNotMatch(words, /passed|no names|No names|is safe/, '#8773: nothing certifies that no names are present');
});

test('BLV06 and BLV23: the strip in the dialog, in Axal VC through Prepare and Review, in Lovable once opened; Prepared is not Sent', async () => {
  const { api, calls } = fakeApi({ draft: draftOf(), launch: { url: 'https://lovable.dev/#prompt=x', handoff: { uid: 'h1', opened_at: '2026-11-30 09:16:00' } } });
  const v = await mount(dialog(api));
  try {
    assert.equal(v.props('lovable-where')['aria-label'], 'Where the work is');
    assert.equal(v.props('lovable-where')['data-on'], 'in');
    assert.equal(v.props('lovable-where-in')['aria-current'], 'step');
    assert.equal(v.props('lovable-where-lv')['aria-current'], undefined);
    assert.match(v.text('lovable-where-lv'), /On Open in Lovable ↗/);
    assert.equal(v.text('lovable-where-phone'), `■ Now: In Axal VC${WHERE_PHONE}`);
    assert.match(v.props('lovable-where-phone').className, /sm:hidden/, 'the phone keeps one line');
    assert.equal(v.props('lovable-stage-prepared')['data-state'], 'done');
    assert.equal(v.props('lovable-stage-sent')['data-state'], 'not_yet', 'prepared, not sent');
    assert.match(v.text('lovable-stage-prepared-source'), /Not recorded/);
    assert.equal(v.text('lovable-stages-later'), LATER_STAGES.build);
    await v.click('lovable-review-go');
    assert.equal(v.props('lovable-where')['data-on'], 'in', 'Review is still in Axal VC');
    assert.equal(v.props('lovable-stage-sent')['data-state'], 'not_yet');
    assert.ok(!calls.some(([k]) => k === 'launch'), 'reviewing records nothing');
    await v.click('lovable-open');
    assert.equal(v.props('lovable-where')['data-on'], 'out');
    assert.equal(v.props('lovable-where-out')['aria-current'], 'step');
    assert.equal(v.props('lovable-stage-sent')['data-state'], 'done');
    assert.equal(v.text('lovable-stage-sent-value'), '↗ Sent 2026-11-30 · your press');
    assert.doesNotMatch(v.text('lovable-dialog'), /passed|No names/);
  } finally { await v.close(); }
});

test('a refused check leaves the brief not prepared; an earlier press is not this text; a draft without the press field says Not recorded', async () => {
  const { api } = fakeApi({ draft: draftOf({ last_opened_at: '2026-11-20 10:00:00' }), check: () => ({ check: EMAIL }) });
  const v = await mount(dialog(api));
  try {
    assert.equal(v.text('lovable-stage-sent-value'), '… Not yet for this text');
    await v.type('lovable-prompt', `${PROMPT}\nWrite to someone at name@example.test.`);
    await v.settle(120);
    assert.equal(v.props('lovable-check')['data-state'], 'refused');
    assert.equal(v.props('lovable-stage-prepared')['data-state'], 'not_yet', 'a refused text is not prepared');
  } finally { await v.close(); }
  const draft = draftOf();
  delete draft.last_opened_at;
  const u = fakeApi({ draft });
  const w = await mount(dialog(u.api, { cycle: 'validate' }));
  try {
    assert.equal(w.props('lovable-stage-sent')['data-state'], 'unrecorded');
    assert.equal(w.text('lovable-stage-sent-value'), '? Not recorded');
    assert.equal(w.text('lovable-stages-later'), LATER_STAGES.validate);
  } finally { await w.close(); }
});

test('a draft that cannot be read draws no stages, and the strip still says the work is in Axal VC', async () => {
  const { api } = fakeApi({ draft: new Error('The prompt could not be drafted just now.') });
  const v = await mount(dialog(api));
  try {
    assert.ok(v.has('lovable-unreadable'));
    assert.ok(!v.has('lovable-stages'), 'no stage is claimed from a failed read');
    assert.equal(v.props('lovable-where')['data-on'], 'in');
  } finally { await v.close(); }
});
