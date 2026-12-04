import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { CapacityBoard } from '../src/pages/hq/aiAgents/HqAiAgentsComputePage.jsx';
import computeRoutes from '../src/routes/hqAiAgentsCompute.jsx';

const markup = (data) => renderToStaticMarkup(React.createElement(MemoryRouter, null,
  React.createElement(CapacityBoard, { data, retry() {}, refreshing: false })));
const policy = { paused: true, agents_cap: 1000, live_agents_cap: null, ai_spend_cap_cents: null, compute_spend_cap_cents: 0 };
const summary = { held: 0, effective_cap: 0, waiting: 0, reconciling: 0, limits: { per_tenant_running: 1, per_tenant_waiting: 10, max_waiting: 100 },
  providers: [{ provider: 'cloudflare', cap: null, admitted: 0, reconciling: 0, waiting: 0, regions: [], region_count: 0 }],
  tenant_count: 0, tenants: [], queue_count: 0, queue: [] };

test('the direct Compute route composes the admin and HQ guards', () => {
  const hq = Symbol('hq');
  const guarded = Symbol('guarded');
  const route = computeRoutes({
    hqOnly: (view) => { assert.ok(view.type); return hq; },
    guard: (roles, view) => { assert.deepEqual(roles, ['admin']); assert.equal(view, hq); return guarded; },
  });
  assert.equal(route.props.path, '/hq/ai-agents/operations/compute');
  assert.equal(route.props.element, guarded);
});

test('a missing coordinator preserves known registry and policy values without claiming an empty queue', () => {
  const page = markup({ registered_agents: 1000, coordinator: null, policy });
  assert.match(page, /Registered agents hold no capacity/);
  assert.match(page, />1000</);
  assert.match(page, /AI agents policy pause: Paused/);
  assert.match(page, /Admission coordinator could not be read/);
  assert.doesNotMatch(page, /No runs are waiting/);
});

test('empty admission, no cap, and unknown physical observations are different states', () => {
  const page = markup({ registered_agents: 0, coordinator: summary, policy });
  assert.match(page, /No runs are waiting or reconciling/);
  assert.match(page, /No cap set/);
  assert.match(page, /\$0\.00/);
  assert.match(page, /Actual running containers unavailable/);
  assert.match(page, /Health unavailable/);
});

test('a reconciling item points to the exact lease without pretending provider termination is known', () => {
  const page = markup({ registered_agents: 31, policy, coordinator: { ...summary, held: 1, reconciling: 1, queue_count: 1,
    queue: [{ run_uid: 'run:fixture', tenant_id: 1, provider: 'cloudflare', region: 'weur', state: 'reconciling', reserve_microusd: 0 }] } });
  assert.match(page, /\/hq\/ai-agents\/operations\/compute\?lease=run%3Afixture/);
  assert.match(page, /Holding capacity pending provider confirmation/);
});

test('a failed policy or registry read has different wording from a missing policy record', () => {
  const failed = markup({ registered_agents: null, coordinator: summary, policy: null, policy_readable: false });
  const empty = markup({ registered_agents: 0, coordinator: summary, policy: null, policy_readable: true });
  assert.match(failed, /Registered agents<\/h3><p[^>]*>Unavailable<\/p>/);
  assert.match(failed, /AI agents policy pause: Unavailable/);
  assert.match(empty, /AI agents policy pause: Not recorded/);
});
