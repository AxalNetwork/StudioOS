// #9571 (D7078-p2) — Team › Settings: a saved review backlog stop or daily run limit can be put back to
// the platform default. The control shows only for a saved number and only to someone who may save; it is
// an edit like any other (Save sends null for that field alone, Discard undoes it). Fixtures name no real
// person; no test reads the clock.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/agent_capacity_reset_9571.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { PLATFORM_DEFAULT, canUseDefault, capacityBody, capacityForm, useDefaultLabel } from '../src/pages/team/capacityModel.js';
import EngineControl from '../src/pages/team/EngineControl.jsx';

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function mount(element, routes) {
  const restore = installDocument();
  try { window.localStorage.setItem('token', 'synthetic'); } catch { /* no storage */ }
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, o = {}) => {
    const url = String(u); const method = o.method || 'GET'; const body = o.body ? JSON.parse(o.body) : null;
    calls.push({ url, method, body });
    for (const [re, answer] of routes) if (re.test(`${method} ${url}`)) return answer(url, body);
    return json({ detail: 'Not found' }, 404);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => root.render(h(MemoryRouter, null, element)));
  await settle();
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
  return {
    calls, props, by: (id) => all(id)[0], text: (n) => text(n ?? document.body),
    press: async (n) => { assert.ok(n, 'no such node'); await act(async () => { await props(n).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
}

// An engine read with both limits saved: backlog 12, daily 40.
const ENGINE = (capacity = {}) => ({
  engine: 'on', halted: false, scope_paused: false, max_parallel_runs: 2, autonomy: 'manual',
  capacity: {
    mode: 'fixed', elastic_max_runs: null, lanes_per_agent: 1, review_backlog_max: 12, daily_runs_per_agent: 40,
    offered: { elastic_max_runs: 40, lanes_per_agent: 4, per_run_microusd: 2_000_000 },
    in_force: { parallel_runs: 2, lanes_per_agent: 1, review_backlog: 12, daily_runs_per_agent: 40 },
    ...capacity,
  },
  live: { runs_now: 0, next_blocked: null, agents: [] },
});

test('the model: the control is offered only for a saved number to someone who may save, and sends null for that field alone', () => {
  assert.deepEqual(PLATFORM_DEFAULT, { backlog: 5, daily: 20 });
  assert.equal(useDefaultLabel('backlog'), 'Use the platform default (5)');
  assert.equal(useDefaultLabel('daily'), 'Use the platform default (20)');
  const saved = capacityForm(ENGINE());
  assert.equal(canUseDefault('backlog', saved), true);
  assert.equal(canUseDefault('daily', saved), true);
  assert.equal(canUseDefault('backlog', saved, true), false, 'read only: no control');
  assert.equal(canUseDefault('backlog', { ...saved, backlog: null }), false, 'already the default: no control');
  assert.equal(canUseDefault('fixed', saved), false, 'only the two limits');
  const offered = { elastic: 40, subAgents: 3, perRun: 2_000_000 };
  assert.deepEqual(capacityBody({ ...saved, backlog: null }, saved, offered), { ok: true, body: { review_backlog_max: null } });
  assert.deepEqual(capacityBody({ ...saved, daily: null }, saved, offered), { ok: true, body: { daily_runs_per_agent: null } });
});

test('EngineControl: "Use the platform default" is an edit; Save sends null; Discard undoes it; a reader sees none', async () => {
  let engine = ENGINE();
  const m = await mount(h(EngineControl, { scope: 'project', id: 7, canManage: true }), [
    [/^GET .*\/engine$/, () => json(engine)],
    [/^PUT .*\/engine$/, (_u, b) => json((engine = ENGINE({ review_backlog_max: b.review_backlog_max })))],
  ]);
  try {
    assert.equal(m.text(m.by('engine-backlog-default')), 'Use the platform default (5)');
    assert.equal(m.text(m.by('engine-daily-default')), 'Use the platform default (20)');
    await m.press(m.by('engine-daily-default'));
    assert.ok(m.by('engine-unsaved'), 'an unsaved change');
    assert.equal(m.text(m.by('engine-daily-value')), '20', 'the stepper shows the default it stands for');
    assert.equal(Boolean(m.by('engine-daily-default')), false, 'no control once it is the default');
    await m.press(m.by('engine-discard'));
    assert.equal(m.text(m.by('engine-daily-value')), '40', 'Discard undoes it');
    assert.equal(m.calls.filter((c) => c.method === 'PUT').length, 0, 'nothing written before Save');
    await m.press(m.by('engine-backlog-default'));
    await m.press(m.by('engine-save'));
    assert.deepEqual(m.calls.filter((c) => c.method === 'PUT').map((c) => c.body), [{ review_backlog_max: null }], 'one PUT, that field alone');
    assert.equal(Boolean(m.by('engine-backlog-default')), false, 'saved as the default: no control');
    assert.ok(m.by('engine-daily-default'), 'the other limit keeps its own');
  } finally { await m.unmount(); }
  const ro = await mount(h(EngineControl, { scope: 'project', id: 7 }), [[/^GET .*\/engine$/, () => json(ENGINE())]]);
  try { assert.equal(Boolean(ro.by('engine-backlog-default') || ro.by('engine-daily-default')), false, 'a reader gets no control'); } finally { await ro.unmount(); }
});
