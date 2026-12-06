// D4535 part 3 (#4535; canvas D4137-p5, SA25 to SA31): HQ › AI agents › Operations › Workflow runs, the Super Admin
// read of skill workflow runs and one run as a timeline. Read only: nothing here starts, cancels or decides a run.
//
// What is held:
//   - the client reads only the two GET routes and pages by cursor;
//   - the address opens the list or one run; Runs stays current there;
//   - every state is a word and a glyph; a node with no row says why it has not started;
//   - an attempt with no usage row reads Not recorded, never $0.00; node and run totals are Not recorded (#4536);
//   - the brief never reads as complete: a failed node is named, and before assembly there is no decision;
//   - a cancelled or stopped run assembles no brief; Cancel run stays disabled;
//   - an empty list, a failed read (Try again) and a refused read are three different things.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_workflow_runs_4535.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { installDocument, mountContracts } from './_contracts_dom.mjs';
import { adminWorkflowRunsApi } from '../src/lib/api/adminWorkflowRuns.js';
import { viewFor } from '../src/pages/hq/aiAgents/aiAgentsModel.js';
import { WorkflowRunDetail, WorkflowRunList } from '../src/pages/hq/aiAgents/WorkflowRuns.jsx';
import { RUN_STATUS, NODE_STATE, attemptTimes, briefState, budgetLine, countsLine, money, whyNot } from '../src/pages/hq/aiAgents/workflowRunModel.js';

const h = React.createElement;
const find = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
const UID = 'a'.repeat(32);
const node = (key, title, state, extra = {}) => ({
  key, title, depends_on: [], skill: { uid: key, slug: `${key}-skill`, name: title, version: 1 }, role_key: 'cfo', agent: { uid: 'a', name: 'Sample agent' },
  requested_model: null, approval: 'none', policy: { timeout_ms: 300000, max_retries: 1, attempts_allowed: 2, failure: { on_failure: 'continue_when_safe', then: null }, has_fallback: false },
  state, reason: null, readiness: null, output: state === 'not_started' ? null : { recorded: false, evidence_refs: 0 }, attempts: [], ...extra,
});
const DETAIL = {
  run: { uid: UID, status: 'running', workflow: { slug: 'startup-assessment', name: 'Startup Assessment', version: 1, definition_hash: 'f'.repeat(64) },
    scope: { kind: 'company', company_name: 'Sample venture', project_name: null }, started_by: { uid: 'u', name: 'Sample admin' }, started_at: '2026-11-27 09:12:00', ended_at: null, cancel_requested_at: null },
  budget: { max_total_cost_cents: 1200, max_total_attempts: 8, max_concurrency: 3, approval_expiry_hours: 168, max_run_ms: 3600000 },
  levels: [['market_research', 'financial_analysis'], ['product_assessment']],
  nodes: [
    node('market_research', 'Market research', 'succeeded', { attempts: [{ uid: 'r1', attempt: 1, status: 'done', refusal: null, model: 'model-a', charged_microusd: 410000, started_at: 's', ended_at: 'e' }] }),
    node('financial_analysis', 'Financial analysis', 'failed', { reason: 'read_unavailable', attempts: [
      { uid: 'r2', attempt: 1, status: 'failed', refusal: 'read_unavailable', model: null, charged_microusd: null, started_at: 's', ended_at: 'e' },
      { uid: 'r3', attempt: 2, status: 'failed', refusal: 'read_unavailable', model: null, charged_microusd: null, started_at: 's', ended_at: 'e' }] }),
    node('product_assessment', 'Product assessment', 'not_started', { depends_on: ['market_research'], readiness: { key: 'product_assessment', status: 'waiting', reason: 'dependencies' } }),
  ],
  attempts_unreadable: false,
  brief: { assembled: false, proposal_uid: null, notice: 'A proposal for human review.', approval: 'required', sections: [{ key: 'financials', title: 'Financials', required: true, sources: ['financial_analysis'] }] },
  cost_totals: null,
};

async function withApi(impl, body) {
  const real = { ...adminWorkflowRunsApi };
  Object.assign(adminWorkflowRunsApi, impl);
  try { return await body(); } finally { Object.assign(adminWorkflowRunsApi, real); }
}

test('the client reads only the two GET routes and pages by cursor', async () => {
  const seen = [];
  const undo = installDocument();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push([init?.method ?? 'GET', String(url)]); return new Response('{"runs":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  try {
    await adminWorkflowRunsApi.workflowRuns();
    await adminWorkflowRunsApi.workflowRuns({ cursor: '42' });
    await adminWorkflowRunsApi.workflowRun(UID);
  } finally { globalThis.fetch = realFetch; undo(); }
  assert.deepEqual(seen.map(([m, u]) => [m, u.replace(/^.*\/api/, '')]), [
    ['GET', '/admin/ai-agents/workflow-runs'], ['GET', '/admin/ai-agents/workflow-runs?cursor=42'], ['GET', `/admin/ai-agents/workflow-runs/${UID}`],
  ]);
  assert.deepEqual(Object.keys(adminWorkflowRunsApi).sort(), ['workflowRun', 'workflowRuns'], 'no start, cancel or decide method');
});

test('the address opens the list or one run', () => {
  assert.deepEqual(viewFor('/hq/ai-agents/operations/workflow-runs'), { tab: 'operations', sub: 'workflow-runs', run: null });
  assert.deepEqual(viewFor(`/hq/ai-agents/operations/workflow-runs/${UID}`), { tab: 'operations', sub: 'workflow-runs', run: UID });
  assert.equal(viewFor('/hq/ai-agents/operations').sub, 'runs');
});

test('every state is a word and a glyph; money and counts never invent a zero', () => {
  for (const s of [...Object.values(RUN_STATUS), ...Object.values(NODE_STATE)]) { assert.ok(s.word); assert.ok(s.glyph); }
  assert.equal(Object.keys(RUN_STATUS).length, 8);
  assert.equal(money(null), null);
  assert.equal(money(410000), '$0.41');
  assert.equal(budgetLine(DETAIL.budget), 'Budget: up to $12.00 · 8 attempts · 3 at a time · decisions expire after 7 days');
  assert.equal(countsLine({ not_started: 2, pending: 1, succeeded: 1, failed: 0 }), '1 succeeded · 3 not started');
  assert.equal(countsLine(null), 'Not recorded');
  const titles = { market_research: 'Market research' };
  assert.equal(whyNot(DETAIL.nodes[2], titles), 'Waits for Market research');
  assert.equal(whyNot({ ...DETAIL.nodes[2], readiness: { status: 'unrunnable', reason: 'run_cancelled' } }), 'Will not start: the run was cancelled');
  assert.equal(whyNot({ ...DETAIL.nodes[2], readiness: { status: 'runnable', reason: null } }), 'Ready to start · runs are not switched on yet');
  // Mutation checked: dropping the not_started test gives a node that ran a "why not" line.
  assert.equal(whyNot({ ...DETAIL.nodes[0], readiness: { key: 'market_research', status: 'done', reason: 'succeeded' } }), null, 'a node that ran needs no reason');
});

test('the brief never reads as complete, and a stopped or cancelled run assembles none', () => {
  const b = briefState(DETAIL);
  assert.equal(b.kind, 'waiting');
  assert.equal(b.title, 'Brief not assembled yet · waits on 1 assessment');
  assert.deepEqual(b.failed, ['Financial analysis']);
  assert.equal(briefState({ ...DETAIL, run: { ...DETAIL.run, status: 'cancelled' } }).kind, 'none');
  assert.equal(briefState({ ...DETAIL, brief: { ...DETAIL.brief, assembled: true } }).kind, 'assembled');
});

test('the run draws its nodes by level, why one has not started, the failure in words and Not recorded costs', async () => {
  await withApi({ workflowRun: async () => DETAIL }, async () => {
    const ui = await mountContracts(h(WorkflowRunDetail, { uid: UID }), `/hq/ai-agents/operations/workflow-runs/${UID}`);
    try {
      await ui.flush();
      assert.equal(find(ui, 'workflow-level').length, 2);
      assert.deepEqual(find(ui, 'workflow-node').map((n) => ui.props(n)['data-state']), ['succeeded', 'failed', 'not_started']);
      const text = ui.text();
      assert.match(text, /Running/);
      assert.match(text, /Budget: up to \$12\.00/);
      assert.match(text, /The ceiling this plan allows, not spend\./);
      assert.match(text, /Run cost: Not recorded · waits on cost by version \(#4536\)/);
      assert.match(text, /\$0\.41 charged for this attempt/);
      assert.match(text, /Last attempt’s cost: Not recorded/);
      assert.doesNotMatch(text, /\$0\.00/);
      assert.match(text, /A read the skill needs was unavailable.*read_unavailable/s);
      assert.match(text, /Attempt 2 of 2/);
      assert.match(text, /Waits for Market research/);
      assert.match(text, /Financial analysis failed: the brief will mark its sections missing\./);
      assert.match(text, /No Accept, Edit or Discard until it is assembled\./);
      const labels = ui.nodes().filter((n) => n.tagName === 'BUTTON').map((n) => (n.textContent || '').trim());
      assert.ok(!labels.some((l) => /^(Accept|Edit|Discard|Retry|Start)/.test(l)), `no decision or dispatch button: ${labels.join(' | ')}`);
      const cancel = find(ui, 'workflow-cancel')[0];
      assert.equal(ui.props(cancel).disabled, true, 'dispatch and cancel stay off');
      await ui.click('Financial analysis');
      assert.equal(find(ui, 'workflow-attempt').length, 2);
      assert.match(ui.text(), /Model: Not recorded · Charged: Not recorded/);
      assert.match(ui.text(), /Node cost: Not recorded/);
    } finally { await ui.unmount(); }
  });
});

test('an attempt shows a start only when one was recorded, never its admission time as one', async () => {
  // Mutation checked: draw `a.started_at ?? a.admitted_at` as the start → the "→" line here.
  assert.equal(attemptTimes({ admitted_at: '2026-11-27 09:20:00', started_at: null, ended_at: null }), 'Admitted 2026-11-27 09:20:00 · start not recorded · not ended');
  assert.equal(attemptTimes({ admitted_at: null, started_at: null, ended_at: '2026-11-27 09:21:00' }), 'Admitted Not recorded · start not recorded · ended 2026-11-27 09:21:00');
  assert.equal(attemptTimes({ admitted_at: '2026-11-27 09:12:00', started_at: '2026-11-27 09:12:08', ended_at: null }), '2026-11-27 09:12:08 → not ended');
  const fa = DETAIL.nodes.find((n) => n.key === 'financial_analysis');
  const queued = { uid: 'r4', attempt: 2, status: 'admitted', refusal: null, model: null, charged_microusd: null, admitted_at: '2026-11-27 09:20:00', started_at: null, ended_at: null };
  const detail = { ...DETAIL, nodes: DETAIL.nodes.map((n) => (n === fa ? { ...n, state: 'running', attempts: [fa.attempts[0], queued] } : n)) };
  await withApi({ workflowRun: async () => detail }, async () => {
    const ui = await mountContracts(h(WorkflowRunDetail, { uid: UID }), `/hq/ai-agents/operations/workflow-runs/${UID}`);
    try {
      await ui.flush();
      await ui.click('Financial analysis');
      const lines = find(ui, 'workflow-attempt-times').map((n) => (n.textContent || '').trim());
      assert.deepEqual(lines, ['s → e', 'Admitted 2026-11-27 09:20:00 · start not recorded · not ended']);
    } finally { await ui.unmount(); }
  });
});

test('an empty list, a failed read and a refused read are three different things', async () => {
  await withApi({ workflowRuns: async () => ({ runs: [], next_cursor: null }) }, async () => {
    const ui = await mountContracts(h(WorkflowRunList), '/hq/ai-agents/operations/workflow-runs');
    try { await ui.flush(); assert.equal(find(ui, 'workflow-runs-empty').length, 1); assert.equal(ui.nodes().filter((n) => n.tagName === 'BUTTON').length, 0, 'no Start button'); }
    finally { await ui.unmount(); }
  });
  let calls = 0;
  await withApi({ workflowRuns: async () => { calls += 1; throw Object.assign(new Error('x'), { status: 500 }); } }, async () => {
    const ui = await mountContracts(h(WorkflowRunList), '/hq/ai-agents/operations/workflow-runs');
    try {
      await ui.flush();
      assert.equal(find(ui, 'workflow-runs-unreadable').length, 1);
      assert.equal(find(ui, 'workflow-runs-empty').length, 0, 'a failed read is not "no runs"');
      await ui.click('Try again');
      await ui.flush();
      assert.equal(calls, 2);
    } finally { await ui.unmount(); }
  });
  await withApi({ workflowRuns: async () => { throw Object.assign(new Error('x'), { status: 403 }); } }, async () => {
    const ui = await mountContracts(h(WorkflowRunList), '/hq/ai-agents/operations/workflow-runs');
    try { await ui.flush(); assert.match(ui.text(), /Only a Super Admin can open workflow runs\./); }
    finally { await ui.unmount(); }
  });
});

test('the list names each run’s workflow, scope, starter and node counts', async () => {
  const runs = [{ uid: UID, status: 'partial', workflow: { slug: 'startup-assessment', name: 'Startup Assessment', version: 1 }, scope: { kind: 'project', company_name: 'Sample co', project_name: 'Pilot' },
    started_by: { uid: 'u', name: 'Sample admin' }, started_at: '2026-11-27', ended_at: null, cancel_requested_at: null, nodes: { not_started: 0, succeeded: 3, failed: 1 }, plan_unreadable: false }];
  await withApi({ workflowRuns: async () => ({ runs, next_cursor: '9' }) }, async () => {
    const ui = await mountContracts(h(WorkflowRunList), '/hq/ai-agents/operations/workflow-runs');
    try {
      await ui.flush();
      assert.match(ui.text(), /Partial.*Startup Assessment · v1.*Project · Pilot \(Sample co\).*Sample admin.*3 succeeded · 1 failed/s);
      assert.match(ui.text(), /Older runs/);
    } finally { await ui.unmount(); }
  });
});
